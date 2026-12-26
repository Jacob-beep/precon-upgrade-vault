/**
 * proxyPrintService.ts
 *
 * Generates a print-ready High-Resolution Proxy Sheet (A4 / Letter compatible)
 * using Scryfall's lossless 745x1040 PNG card images (`png` / `large`).
 *
 * - Exact standard Magic card dimensions: 63mm x 88mm (9 cards per A4 page in a 3x3 grid)
 * - Optional subtle cut-lines / gap toggle and DFC back-face inclusion
 * - Derives Scryfall PNG URL even for legacy cached cards whose `normal` JPG URL was stored earlier!
 */

import { EngineCardInput } from '../engine/cardValueEngine';

export interface ProxyCardRequest {
  card: EngineCardInput;
  count: number;
}

/**
 * Upgrades a Scryfall `/normal/` or `/large/` JPG URL to Scryfall's lossless `/png/` 745x1040 print image!
 */
export function getHighResScryfallPng(card: EngineCardInput): string {
  if (card.highres_image_url) return card.highres_image_url;
  const url = card.image_url || '';
  if (url.includes('cards.scryfall.io/normal/')) {
    return url
      .replace('cards.scryfall.io/normal/', 'cards.scryfall.io/png/')
      .replace(/\.jpg(\?.*)?$/, '.png$1');
  }
  return url;
}

export interface ProxyTokenImage {
  name: string;
  src: string;
}

/**
 * Automatically finds all unique official MTG tokens created by the given cards
 * via Scryfall's `/cards/collection` (`all_parts` where `component === 'token'`)
 * and resolves their lossless 745x1040 PNG artwork!
 */
export async function fetchTokensForCards(
  cards: EngineCardInput[]
): Promise<ProxyTokenImage[]> {
  if (cards.length === 0) return [];

  const uniqueNames = Array.from(
    new Set(cards.map((c) => c.name.split(' // ')[0].trim()).filter(Boolean))
  );

  const tokenIds = new Map<string, string>(); // tokenId -> name

  for (let i = 0; i < uniqueNames.length; i += 75) {
    const chunk = uniqueNames.slice(i, i + 75);
    try {
      const res = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifiers: chunk.map((name) => ({ name })),
        }),
      });
      if (!res.ok) continue;
      const json = await res.json();
      for (const sc of json.data || []) {
        if (!Array.isArray(sc.all_parts)) continue;
        for (const part of sc.all_parts) {
          if (part.component === 'token' && part.id) {
            if (!tokenIds.has(part.id)) {
              tokenIds.set(part.id, part.name || 'Token');
            }
          }
        }
      }
    } catch {
      // ignore network glitches on token lookup
    }
  }

  if (tokenIds.size === 0) return [];

  const ids = Array.from(tokenIds.keys());
  const tokens: ProxyTokenImage[] = [];

  for (let i = 0; i < ids.length; i += 75) {
    const chunk = ids.slice(i, i + 75);
    try {
      const res = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifiers: chunk.map((id) => ({ id })),
        }),
      });
      if (!res.ok) continue;
      const json = await res.json();
      for (const sc of json.data || []) {
        const uris = sc.image_uris || sc.card_faces?.[0]?.image_uris;
        const src = uris?.png || uris?.large || uris?.normal;
        if (src) {
          tokens.push({
            name: `${sc.name} (Token)`,
            src,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  return tokens.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Opens a dedicated, print-ready A4 Proxy Studio window with 3x3 63x88mm High-Res PNG cards
 * + optional auto-detected official Tokens!
 */
export function openHighResProxyPrintWindow(
  items: ProxyCardRequest[],
  deckTitle: string,
  includeBackFaces = true,
  tokens: ProxyTokenImage[] = []
) {
  const expandedImages: { name: string; src: string }[] = [];

  for (const { card, count } of items) {
    const frontSrc = getHighResScryfallPng(card);
    if (!frontSrc) continue;
    for (let i = 0; i < count; i++) {
      expandedImages.push({ name: card.name, src: frontSrc });
      if (includeBackFaces && card.back_highres_image_url) {
        expandedImages.push({
          name: `${card.name} (Bagside)`,
          src: card.back_highres_image_url,
        });
      }
    }
  }

  if (expandedImages.length === 0) {
    alert('Ingen kortbilleder klar til proxy-print endnu.');
    return;
  }

  const allWithTokens = [
    ...expandedImages.map((img) => ({ ...img, isToken: false })),
    ...tokens.map((t) => ({ name: t.name, src: t.src, isToken: true })),
  ];

  // Group into pages of 9 cards (3x3 grid fits A4 210x297mm and Letter 215.9x279.4mm cleanly at 63x88mm -> 189x264mm)
  const pages: { name: string; src: string; isToken: boolean }[][] = [];
  for (let i = 0; i < allWithTokens.length; i += 9) {
    pages.push(allWithTokens.slice(i, i + 9));
  }

  const win = window.open('', '_blank');
  if (!win) {
    alert('Tillad pop-up vinduer i din browser for at åbne Proxy Print-arket.');
    return;
  }

  const safeTitle = deckTitle.replace(/[<>&"]/g, '');

  const html = `<!DOCTYPE html>
<html lang="da">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>High-Res Proxies — ${safeTitle}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #181513;
      color: #e7e2dc;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 24px;
      background: #211d1a;
      border-bottom: 1px solid #332c27;
    }
    .toolbar h1 { font-size: 15px; font-weight: 600; color: #f3efe9; }
    .toolbar p { font-size: 12px; color: #a89e93; margin-top: 2px; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; font-size: 12px; }
    .btn {
      background: #c6a36e;
      color: #181513;
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-weight: 700;
      font-size: 13px;
      cursor: pointer;
    }
    .btn:hover { filter: brightness(1.08); }
    select, label { color: #d6cec5; font-size: 12px; }
    select {
      background: #161311;
      border: 1px solid #3a322c;
      border-radius: 6px;
      padding: 5px 8px;
    }

    .sheets-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 24px;
      padding: 24px 12px 48px;
    }
    .sheet {
      width: 210mm;
      min-height: 297mm;
      background: #ffffff;
      padding: 12mm 10mm;
      box-shadow: 0 12px 36px rgba(0,0,0,0.45);
      display: flex;
      align-items: flex-start;
      justify-content: center;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, var(--card-w, 63mm));
      grid-auto-rows: var(--card-h, 88mm);
      gap: var(--card-gap, 0.4mm);
      background: #ffffff;
    }
    .cell {
      width: var(--card-w, 63mm);
      height: var(--card-h, 88mm);
      position: relative;
      overflow: hidden;
      outline: 0.2mm dashed #cbd5e1;
      background: #000;
    }
    .cell img {
      width: 100%;
      height: 100%;
      object-fit: fill;
      display: block;
      image-rendering: high-quality;
    }

    @media (max-width: 820px) {
      .sheet {
        width: 100%;
        min-height: auto;
        padding: 12px;
      }
      .grid {
        width: 100%;
        grid-template-columns: repeat(3, 1fr);
        grid-auto-rows: auto;
      }
      .cell {
        width: 100%;
        height: auto;
        aspect-ratio: 63 / 88;
      }
    }

    @page {
      size: A4 portrait;
      margin: 0;
    }
    @media print {
      body { background: #ffffff; }
      .toolbar { display: none !important; }
      .sheets-wrap { padding: 0; gap: 0; }
      .sheet {
        width: 210mm;
        height: 297mm;
        min-height: 297mm;
        padding: 14mm 10mm;
        box-shadow: none;
        page-break-after: always;
        break-after: page;
      }
      .sheet:last-child {
        page-break-after: auto;
        break-after: auto;
      }
      .grid {
        grid-template-columns: repeat(3, var(--card-w, 63mm)) !important;
        grid-auto-rows: var(--card-h, 88mm) !important;
      }
      .cell {
        width: var(--card-w, 63mm) !important;
        height: var(--card-h, 88mm) !important;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div>
      <h1>🖨️ High-Res Proxy Print — ${safeTitle}</h1>
      <p>${expandedImages.length} kort${tokens.length > 0 ? ` + ${tokens.length} automatisk fundne tokens` : ''} (${pages.length} A4-side${pages.length > 1 ? 'r' : ''}) · Scryfall 745×1040 PNG · Husk <strong>100% skalering</strong>!</p>
    </div>
    <div class="controls">
      <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" title="Valgfrit: Søg efter 600-800 DPI community-scans på MPCFill (falder automatisk tilbage til Scryfall 300 DPI hvis kortet ikke findes)">
        <input type="checkbox" id="toggleMpcFill" onchange="toggleMpcFill()" />
        <span>Brug MPCFill (600–800 DPI)</span>
        <span id="mpcStatus" style="color:#c6a36e;font-size:11px;"></span>
      </label>
      ${
        tokens.length > 0
          ? `<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
        <input type="checkbox" id="toggleTokens" checked onchange="toggleTokenVisibility()" />
        Inkludér tokens (${tokens.length})
      </label>`
          : ''
      }
      <label>
        Størrelse:
        <select id="sizePreset" onchange="applyPreset()">
          <option value="63,88">63 × 88 mm (100% Ægte MTG)</option>
          <option value="62,87">62 × 87 mm (Nem at skubbe foran kort i sleeve)</option>
        </select>
      </label>
      <label>
        Mellemrum:
        <select id="gapPreset" onchange="applyPreset()">
          <option value="0mm">0 mm (Kant-mod-kant, færrest klip)</option>
          <option value="0.5mm" selected>0.5 mm (Tynd skærelinje)</option>
          <option value="1.5mm">1.5 mm (Luft imellem)</option>
        </select>
      </label>
      <button class="btn" onclick="window.print()">Udskriv / Gem som PDF</button>
    </div>
  </div>

  <div class="sheets-wrap">
    ${pages
      .map(
        (pageCards) => `
      <div class="sheet">
        <div class="grid">
          ${pageCards
            .map(
              (c) => `
            <div class="cell${c.isToken ? ' token-cell' : ''}">
              <img
                src="${c.src}"
                data-scryfall="${c.src}"
                data-cardname="${c.name.replace(/"/g, '&quot;')}"
                data-istoken="${c.isToken ? '1' : '0'}"
                onerror="if (this.src !== this.dataset.scryfall) this.src = this.dataset.scryfall;"
                alt="${c.name.replace(/"/g, '')}"
              />
            </div>`
            )
            .join('')}
        </div>
      </div>`
      )
      .join('')}
  </div>

  <script>
    function applyPreset() {
      const [w, h] = document.getElementById('sizePreset').value.split(',');
      const gap = document.getElementById('gapPreset').value;
      document.documentElement.style.setProperty('--card-w', w + 'mm');
      document.documentElement.style.setProperty('--card-h', h + 'mm');
      document.documentElement.style.setProperty('--card-gap', gap);
    }
    function toggleTokenVisibility() {
      const el = document.getElementById('toggleTokens');
      const show = el ? el.checked : true;
      document.querySelectorAll('.token-cell').forEach((cell) => {
        cell.style.display = show ? '' : 'none';
      });
      document.querySelectorAll('.sheet').forEach((sheet) => {
        const anyVisible = Array.from(sheet.querySelectorAll('.cell')).some(
          (c) => c.style.display !== 'none'
        );
        sheet.style.display = anyVisible ? '' : 'none';
      });
    }

    let mpcCache = null;
    async function toggleMpcFill() {
      const cb = document.getElementById('toggleMpcFill');
      const status = document.getElementById('mpcStatus');
      const imgs = Array.from(document.querySelectorAll('.cell img[data-istoken="0"]'));

      if (!cb || !cb.checked) {
        imgs.forEach((img) => { img.src = img.dataset.scryfall; });
        if (status) status.textContent = '';
        return;
      }

      if (mpcCache) {
        let hit = 0;
        imgs.forEach((img) => {
          const key = (img.dataset.cardname || '').toLowerCase();
          if (mpcCache[key]?.url) {
            img.src = mpcCache[key].url;
            hit++;
          }
        });
        if (status) status.textContent = '(' + hit + '/' + imgs.length + ' fundet)';
        return;
      }

      if (status) status.textContent = '(Søger...)';
      try {
        const names = Array.from(new Set(imgs.map((img) => img.dataset.cardname).filter(Boolean)));
        const res = await fetch('https://wfrddmvvfgsdekauijpd.supabase.co/functions/v1/mpcfill-proxy', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'apikey': 'sb_publishable_U41pGVyfrAfQxsFr6PJLSQ_PELdGGCR'
          },
          body: JSON.stringify({ cards: names })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        mpcCache = data.results || {};
        let hit = 0;
        imgs.forEach((img) => {
          const key = (img.dataset.cardname || '').toLowerCase();
          if (mpcCache[key]?.url) {
            img.src = mpcCache[key].url;
            hit++;
          }
        });
        if (status) {
          status.textContent = hit > 0
            ? '(' + hit + '/' + imgs.length + ' opgraderet)'
            : '(Ingen fundet — bruger Scryfall 300 DPI)';
        }
      } catch (err) {
        if (status) status.textContent = '(Ikke tilgængelig endnu — bruger Scryfall 300 DPI)';
      }
    }
    applyPreset();
  </script>
</body>
</html>`;

  win.document.open();
  win.document.write(html);
  win.document.close();
}
