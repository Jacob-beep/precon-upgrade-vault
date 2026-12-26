/**
 * scryfallClient.ts
 *
 * Browser-safe Scryfall & Archidekt client with persistent localStorage caching.
 * Crucially uses `cheapest:usd` + `unique=prints` so cards like Sol Ring get their
 * TRUE lowest paper USD price (~$1.17) instead of a $148.88 Masterpiece print!
 */

import { EngineCardInput } from '../engine/cardValueEngine';

const CACHE_KEY = 'precon_vault_card_cache_v1';

interface CachedCardMap {
  [lowerName: string]: EngineCardInput;
}

let memoryCache: CachedCardMap | null = null;

function loadCache(): CachedCardMap {
  if (memoryCache) return memoryCache;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    memoryCache = raw ? JSON.parse(raw) : {};
  } catch {
    memoryCache = {};
  }
  return memoryCache!;
}

function saveCache() {
  if (!memoryCache) return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(memoryCache));
  } catch {
    // Ignore quota errors
  }
}

function normalizeScryfallCard(raw: any): EngineCardInput {
  const image_url =
    raw.image_uris?.normal ||
    raw.card_faces?.[0]?.image_uris?.normal ||
    raw.image_uris?.small ||
    '';

  const highres_image_url =
    raw.image_uris?.png ||
    raw.image_uris?.large ||
    raw.card_faces?.[0]?.image_uris?.png ||
    raw.card_faces?.[0]?.image_uris?.large ||
    image_url;

  const back_highres_image_url =
    raw.card_faces?.[1]?.image_uris?.png ||
    raw.card_faces?.[1]?.image_uris?.large ||
    raw.card_faces?.[1]?.image_uris?.normal ||
    undefined;

  const oracle_text =
    raw.oracle_text ||
    (Array.isArray(raw.card_faces)
      ? raw.card_faces.map((f: any) => f.oracle_text || '').join('\n')
      : '');

  const usdRaw =
    raw.prices?.usd ??
    raw.prices?.usd_foil ??
    raw.prices?.usd_etched ??
    '0';

  return {
    id: raw.id,
    name: raw.name,
    cmc: Number(raw.cmc) || 0,
    mana_cost: raw.mana_cost || raw.card_faces?.[0]?.mana_cost || '',
    type_line: raw.type_line || '',
    oracle_text,
    colors: raw.colors || raw.card_faces?.[0]?.colors || [],
    color_identity: raw.color_identity || [],
    produced_mana: raw.produced_mana || [],
    layout: raw.layout || 'normal',
    reserved: Boolean(raw.reserved),
    edhrec_rank: typeof raw.edhrec_rank === 'number' ? raw.edhrec_rank : null,
    lowest_usd: parseFloat(usdRaw) || 0,
    game_changer: Boolean(raw.game_changer),
    image_url,
    highres_image_url,
    back_highres_image_url,
    set_name: raw.set_name || '',
  };
}

function storeCardInCache(card: EngineCardInput) {
  const cache = loadCache();
  const fullLower = card.name.toLowerCase();
  const frontLower = fullLower.split(' // ')[0].trim();

  const existing = cache[fullLower];
  if (existing && existing.lowest_usd > 0 && card.lowest_usd > existing.lowest_usd) {
    // Keep the cheaper USD print if we already found a lower price
    card = { ...card, lowest_usd: existing.lowest_usd };
  }

  cache[fullLower] = card;
  if (frontLower !== fullLower) {
    cache[frontLower] = card;
  }
}

export function getCachedCard(name: string): EngineCardInput | undefined {
  const cache = loadCache();
  const key = name.trim().toLowerCase();
  return cache[key] || cache[key.split(' // ')[0].trim()];
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Search cards live for the Upgrade Shop (returns cheapest paper USD print per card)
 */
export async function searchScryfallCards(
  query: string,
  colorIdentityFilter?: string[]
): Promise<EngineCardInput[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  let q = `(${trimmed}) game:paper -is:digital -is:funny f:commander cheapest:usd`;
  if (colorIdentityFilter && colorIdentityFilter.length > 0) {
    q += ` id<=${colorIdentityFilter.join('')}`;
  }

  const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
    q
  )}&unique=cards&order=edhrec`;

  const res = await fetch(url);
  if (!res.ok) {
    if (res.status === 404) return [];
    throw new Error(`Scryfall søgefejl (${res.status})`);
  }

  const data = await res.json();
  const list: EngineCardInput[] = (data.data || []).slice(0, 28).map(normalizeScryfallCard);

  // Remember in cache
  for (const c of list) {
    storeCardInCache(c);
  }
  saveCache();
  return list;
}

/**
 * Batch-resolves exact card names with TRUE lowest USD prices via Scryfall `cheapest:usd` search chunks
 */
export async function resolveCardsByNames(
  names: string[],
  onProgress?: (loaded: number, total: number) => void
): Promise<Map<string, EngineCardInput>> {
  const uniqueNames = Array.from(
    new Set(names.map((n) => n.trim()).filter(Boolean))
  );
  const result = new Map<string, EngineCardInput>();
  const missing: string[] = [];

  for (const name of uniqueNames) {
    const cached = getCachedCard(name);
    if (cached) {
      result.set(name.toLowerCase(), cached);
    } else {
      missing.push(name);
    }
  }

  onProgress?.(uniqueNames.length - missing.length, uniqueNames.length);

  // Batch in groups of 22 names per Scryfall `cheapest:usd` query (keeps URL well under 2KB limit)
  const CHUNK_SIZE = 22;
  let processed = uniqueNames.length - missing.length;

  for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
    const chunk = missing.slice(i, i + CHUNK_SIZE);
    const orClause = chunk
      .map((n) => `!"${n.split(' // ')[0].replace(/"/g, '')}"`)
      .join(' OR ');
    const q = `(${orClause}) game:paper -is:digital cheapest:usd`;
    const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
      q
    )}&unique=prints`;

    try {
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        for (const raw of data.data || []) {
          const card = normalizeScryfallCard(raw);
          storeCardInCache(card);
        }
      }
    } catch {
      // Fallback handled below
    }

    // Check if any card in chunk is still missing (e.g. split card or special punctuation) -> fallback to /cards/named
    for (const name of chunk) {
      let found = getCachedCard(name);
      if (!found) {
        try {
          await delay(65);
          const namedRes = await fetch(
            `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(name)}`
          );
          if (namedRes.ok) {
            const raw = await namedRes.json();
            // Fetch cheapest print for this oracle_id if price seems high
            let card = normalizeScryfallCard(raw);
            if (card.lowest_usd > 3 && raw.oracle_id) {
              const cheapRes = await fetch(
                `https://api.scryfall.com/cards/search?q=oracleid:${raw.oracle_id}+game:paper+cheapest:usd&unique=prints`
              );
              if (cheapRes.ok) {
                const cheapData = await cheapRes.json();
                if (cheapData.data?.[0]) {
                  card = normalizeScryfallCard(cheapData.data[0]);
                }
              }
            }
            storeCardInCache(card);
            found = card;
          }
        } catch {
          // ignore
        }
      }
      if (found) {
        result.set(name.toLowerCase(), found);
      }
    }

    saveCache();
    processed += chunk.length;
    onProgress?.(Math.min(processed, uniqueNames.length), uniqueNames.length);

    if (i + CHUNK_SIZE < missing.length) {
      await delay(85); // Respect Scryfall 10 req/sec guideline
    }
  }

  return result;
}

export interface ParsedDeckEntry {
  name: string;
  count: number;
  isCommander?: boolean;
}

/**
 * Parses standard MTG Arena / Moxfield / Archidekt text decklists
 */
export function parseDecklistText(raw: string): ParsedDeckEntry[] {
  const lines = raw.split(/\r?\n/);
  const map = new Map<string, ParsedDeckEntry>();
  let inSideboard = false;
  let inCommanderSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      inCommanderSection = false;
      continue;
    }
    if (/^(sideboard|maybeboard|considering)/i.test(line)) {
      inSideboard = true;
      continue;
    }
    if (/^commander:?$/i.test(line)) {
      inCommanderSection = true;
      inSideboard = false;
      continue;
    }
    if (/^(deck|mainboard|creatures?|instants?|sorceries|artifacts?|enchantments?|lands?|planeswalkers?):?$/i.test(line)) {
      inSideboard = false;
      inCommanderSection = false;
      continue;
    }
    if (line.startsWith('//') || line.startsWith('#')) continue;
    if (inSideboard) continue;

    const isCmdTag = /\[commander.*\]|\*cmdr\*/i.test(line);
    if (/\[(maybeboard|sideboard|considering)\]/i.test(line)) continue;

    // Strip set codes "(LCC) 123", tags "[Commander]", foil markers "*F*"
    let cleaned = line
      .replace(/\[.*?\]/g, '')
      .replace(/\*[A-Za-z]+\*/g, '')
      .replace(/\([A-Za-z0-9]{2,6}\)\s*\d*[A-Za-z★]*/g, '')
      .trim();

    const match = cleaned.match(/^(\d+)x?\s+(.+)$/i);
    let count = 1;
    let name = cleaned;
    if (match) {
      count = parseInt(match[1], 10) || 1;
      name = match[2].trim();
    }

    if (!name) continue;
    const key = name.toLowerCase();
    const prev = map.get(key);
    if (prev) {
      prev.count += count;
      if (isCmdTag || inCommanderSection) prev.isCommander = true;
    } else {
      map.set(key, {
        name,
        count,
        isCommander: isCmdTag || inCommanderSection,
      });
    }
  }

  return Array.from(map.values());
}

/**
 * Fetches an Archidekt deck by URL or numeric ID (uses Vite dev proxy first, then public CORS fallback)
 */
export async function fetchArchidektDeck(urlOrId: string): Promise<{
  name: string;
  entries: ParsedDeckEntry[];
}> {
  const idMatch = urlOrId.match(/decks\/(\d+)/) || urlOrId.trim().match(/^(\d+)$/);
  if (!idMatch) {
    throw new Error('Ugyldigt Archidekt-link eller deck-ID');
  }
  const deckId = idMatch[1];

  let data: any = null;

  // 1. Try local Vite proxy (/archidekt-api/decks/:id/)
  try {
    const res = await fetch(`/archidekt-api/decks/${deckId}/`);
    if (res.ok && res.headers.get('content-type')?.includes('json')) {
      data = await res.json();
    }
  } catch {
    // fallback
  }

  // 2. Direct / Multi-fallback CORS proxies for static GitHub Pages deployment
  if (!data) {
    const target = `https://archidekt.com/api/decks/${deckId}/`;
    const candidates = [
      target,
      `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
      `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
    ];
    for (const url of candidates) {
      try {
        const resp = await fetch(url);
        if (resp.ok) {
          const parsed = await resp.json();
          if (parsed && Array.isArray(parsed.cards)) {
            data = parsed;
            break;
          }
        }
      } catch {
        // try next fallback
      }
    }
  }

  if (!data || !Array.isArray(data.cards)) {
    throw new Error('Kunne ikke hente decket fra Archidekt (tjek at det er Public).');
  }

  const EXCLUDED = new Set(['Maybeboard', 'Sideboard', 'Considering', 'Acquire']);
  const entries: ParsedDeckEntry[] = [];

  for (const c of data.cards) {
    const cats: string[] = c.categories || [];
    if (cats.some((cat) => EXCLUDED.has(cat))) continue;
    const cardName = c.card?.oracleCard?.name;
    if (!cardName) continue;
    entries.push({
      name: cardName,
      count: Number(c.quantity) || 1,
      isCommander: cats.includes('Commander'),
    });
  }

  return {
    name: data.name || `Archidekt #${deckId}`,
    entries,
  };
}
