/**
 * edhrecService.ts
 *
 * Fetches exact real-world Commander themes (`taglinks`) and top synergy cards
 * directly from EDHREC's public JSON endpoints (`https://json.edhrec.com/pages/commanders/...`),
 * with a deterministic fallback derived from the Commander's oracle text and the
 * Precon's actual 100 cards for brand-new commanders not yet indexed by EDHREC.
 *
 * IMPORTANT: Never filters out or hides cards based on our point system!
 */

import { EngineCardInput } from '../engine/cardValueEngine';

export interface CommanderThemeTag {
  label: string;       // e.g. "Cascade", "Vampires", "+1/+1 Counters"
  slug?: string;       // EDHREC theme slug (e.g. "cascade") when backed by EDHREC
  deckCount?: number;  // Number of real EDHREC decks in this theme
  scryfallQuery?: string; // Fallback Scryfall query when EDHREC isn't available yet
}

export interface CommanderEdhrecOverview {
  commanderSlug: string;
  source: 'edhrec' | 'deck-fallback';
  themes: CommanderThemeTag[];
  highSynergyNames: string[];
  topCardNames: string[];
}

const overviewCache = new Map<string, CommanderEdhrecOverview>();
const themeCardCache = new Map<string, string[]>();

/**
 * Converts one or two partner commanders into EDHREC's canonical URL slug
 */
export function toEdhrecCommanderSlug(commanders: string[]): string {
  const slugifyOne = (raw: string) =>
    raw
      .split(' // ')[0]
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/['’,."!?]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

  const slugs = commanders.map(slugifyOne).filter(Boolean);
  if (slugs.length === 0) return '';
  if (slugs.length === 1) return slugs[0];
  return [...slugs].sort().join('-');
}

function collectCardNamesFromEdhrecJson(
  json: any,
  excludeSet: Set<string>,
  preferHighSynergy = false
): { highSynergy: string[]; top: string[]; allRanked: string[] } {
  const cardlists: any[] = json?.container?.json_dict?.cardlists || [];
  const highSynergy: string[] = [];
  const top: string[] = [];
  const allRanked: string[] = [];
  const seenAll = new Set<string>();

  for (const list of cardlists) {
    const tag = String(list?.tag || '').toLowerCase();
    const views: any[] = Array.isArray(list?.cardviews) ? list.cardviews : [];

    // Sort views inside each section by synergy descending when requested
    const ordered = preferHighSynergy
      ? [...views].sort((a, b) => (Number(b?.synergy) || 0) - (Number(a?.synergy) || 0))
      : views;

    for (const cv of ordered) {
      const name = String(cv?.name || '').trim();
      if (!name) continue;
      const lower = name.toLowerCase().split(' // ')[0].trim();
      if (excludeSet.has(lower)) continue;

      if ((tag === 'highsynergycards' || tag === 'highliftcards') && highSynergy.length < 24) {
        if (!highSynergy.some((n) => n.toLowerCase() === name.toLowerCase())) {
          highSynergy.push(name);
        }
      }
      if ((tag === 'topcards' || tag === 'newcards') && top.length < 24) {
        if (!top.some((n) => n.toLowerCase() === name.toLowerCase())) {
          top.push(name);
        }
      }
      if (tag !== 'lands' && !seenAll.has(lower) && allRanked.length < 36) {
        seenAll.add(lower);
        allRanked.push(name);
      }
    }
  }

  return { highSynergy, top, allRanked };
}

/**
 * Deterministic fallback for brand-new commanders not yet indexed on EDHREC:
 * inspects actual creature subtypes & concrete mechanics present in the 100 precon cards.
 */
export function buildFallbackThemesFromCards(
  cards: { card?: EngineCardInput; count: number }[]
): CommanderThemeTag[] {
  const subtypeCounts = new Map<string, number>();
  const IGNORED_SUBTYPES = new Set([
    'legendary',
    'creature',
    'artifact',
    'enchantment',
    'instant',
    'sorcery',
    'planeswalker',
    'land',
    'basic',
    'snow',
    'token',
    'equipment',
    'aura',
  ]);

  let tokens = 0;
  let counters = 0;
  let artifacts = 0;
  let enchantments = 0;
  let graveyard = 0;
  let spells = 0;
  let lifegain = 0;

  for (const { card, count } of cards) {
    if (!card) continue;
    const tl = card.type_line || '';
    const tlLower = tl.toLowerCase();
    const ot = (card.oracle_text || '').toLowerCase();

    if (tlLower.includes('creature') && tl.includes('—')) {
      const rightSide = tl.split('—')[1] || '';
      for (const sub of rightSide.trim().split(/\s+/)) {
        const clean = sub.replace(/[^A-Za-z]/g, '');
        if (clean.length >= 3 && !IGNORED_SUBTYPES.has(clean.toLowerCase())) {
          subtypeCounts.set(clean, (subtypeCounts.get(clean) || 0) + count);
        }
      }
    }

    if (!tlLower.includes('land')) {
      if (tlLower.includes('artifact')) artifacts += count;
      if (tlLower.includes('enchantment')) enchantments += count;
      if (tlLower.includes('instant') || tlLower.includes('sorcery')) spells += count;
    }

    if (ot.includes('token')) tokens += count;
    if (ot.includes('+1/+1 counter')) counters += count;
    if (ot.includes('graveyard')) graveyard += count;
    if (ot.includes('gain') && ot.includes('life')) lifegain += count;
  }

  const tags: CommanderThemeTag[] = [];

  // Dominant tribal creature type (>= 9 creatures sharing a subtype is a real tribe!)
  const sortedTribes = Array.from(subtypeCounts.entries()).sort((a, b) => b[1] - a[1]);
  if (sortedTribes[0] && sortedTribes[0][1] >= 9) {
    const tribe = sortedTribes[0][0];
    tags.push({
      label: `${tribe}s (${sortedTribes[0][1]} i decket)`,
      scryfallQuery: `t:${tribe.toLowerCase()} or o:${tribe.toLowerCase()}`,
    });
  }

  if (counters >= 8) {
    tags.push({
      label: '+1/+1 Counters',
      scryfallQuery: 'o:"+1/+1 counter" or o:proliferate',
    });
  }
  if (tokens >= 10) {
    tags.push({
      label: 'Tokens',
      scryfallQuery: 'o:"create" o:"token"',
    });
  }
  if (artifacts >= 14) {
    tags.push({
      label: 'Artifact-synergi',
      scryfallQuery: 'o:artifact (t:creature or t:artifact or t:enchantment)',
    });
  }
  if (enchantments >= 12) {
    tags.push({
      label: 'Enchantment-synergi',
      scryfallQuery: 'o:enchantment or t:enchantment',
    });
  }
  if (graveyard >= 10) {
    tags.push({
      label: 'Graveyard',
      scryfallQuery: 'o:"from your graveyard"',
    });
  }
  if (spells >= 18) {
    tags.push({
      label: 'Spellslinger',
      scryfallQuery: 'o:"instant or sorcery"',
    });
  }
  if (lifegain >= 8) {
    tags.push({
      label: 'Lifegain',
      scryfallQuery: 'o:"whenever you gain life" or o:lifelink',
    });
  }

  return tags.slice(0, 6);
}

/**
 * Fetches official EDHREC themes + high-synergy cards for the given commander(s),
 * falling back cleanly to deterministic deck analysis if EDHREC returns 404.
 */
export async function fetchCommanderThemesAndSynergy(
  commanders: string[],
  existingPreconCardNames: string[],
  resolvedDeckCards: { card?: EngineCardInput; count: number }[] = []
): Promise<CommanderEdhrecOverview> {
  const excludeSet = new Set(
    [...commanders, ...existingPreconCardNames].map((n) =>
      n.toLowerCase().split(' // ')[0].trim()
    )
  );

  // Try combined slug first (for partner commanders), then primary commander alone
  const candidateSlugs = Array.from(
    new Set(
      [
        toEdhrecCommanderSlug(commanders),
        commanders[0] ? toEdhrecCommanderSlug([commanders[0]]) : '',
      ].filter(Boolean)
    )
  );

  for (const slug of candidateSlugs) {
    const cacheKey = `${slug}::${existingPreconCardNames.length}`;
    const cached = overviewCache.get(cacheKey);
    if (cached) return cached;

    try {
      const res = await fetch(
        `https://json.edhrec.com/pages/commanders/${slug}.json`
      );
      if (res.ok) {
        const json = await res.json();
        const rawTags: any[] = json?.panels?.taglinks || [];
        const themes: CommanderThemeTag[] = rawTags
          .filter((t) => t && t.slug && t.value && (Number(t.count) || 0) >= 5)
          .slice(0, 7)
          .map((t) => ({
            label: String(t.value),
            slug: String(t.slug),
            deckCount: Number(t.count) || undefined,
          }));

        const { highSynergy, top, allRanked } = collectCardNamesFromEdhrecJson(
          json,
          excludeSet,
          true
        );

        const overview: CommanderEdhrecOverview = {
          commanderSlug: slug,
          source: 'edhrec',
          themes,
          highSynergyNames:
            highSynergy.length > 0 ? highSynergy : allRanked.slice(0, 20),
          topCardNames: top.length > 0 ? top : allRanked.slice(0, 20),
        };
        overviewCache.set(cacheKey, overview);
        return overview;
      }
    } catch {
      // Fall through to deterministic deck fallback
    }
  }

  return {
    commanderSlug: candidateSlugs[0] || '',
    source: 'deck-fallback',
    themes: buildFallbackThemesFromCards(resolvedDeckCards),
    highSynergyNames: [],
    topCardNames: [],
  };
}

/**
 * Fetches top synergy card names (NOT already in the precon!) for a specific EDHREC commander + theme slug
 */
export async function fetchEdhrecThemeCardNames(
  commanderSlug: string,
  themeSlug: string,
  existingPreconCardNames: string[]
): Promise<string[]> {
  const key = `${commanderSlug}/${themeSlug}`;
  const excludeSet = new Set(
    existingPreconCardNames.map((n) => n.toLowerCase().split(' // ')[0].trim())
  );

  const cached = themeCardCache.get(key);
  if (cached) {
    return cached.filter(
      (n) => !excludeSet.has(n.toLowerCase().split(' // ')[0].trim())
    );
  }

  try {
    const res = await fetch(
      `https://json.edhrec.com/pages/commanders/${commanderSlug}/${themeSlug}.json`
    );
    if (!res.ok) return [];
    const json = await res.json();
    const { highSynergy, top, allRanked } = collectCardNamesFromEdhrecJson(
      json,
      new Set(),
      true
    );
    const merged = Array.from(new Set([...highSynergy, ...top, ...allRanked]));
    themeCardCache.set(key, merged);
    return merged
      .filter((n) => !excludeSet.has(n.toLowerCase().split(' // ')[0].trim()))
      .slice(0, 24);
  } catch {
    return [];
  }
}
