const fs = require('fs');

const IGNORED_PRODUCER_IDS = new Set([
  7, 4, 3, 6, 17, 77, 60, 79, 325, 110, 505, 1111, 227, 87, 547, 2742, 2617, 249,
]);
const IGNORED_REQUIREMENT_IDS = new Set([28]);
const DISQUALIFYING_PREREQ_REGEXES = [
  /(creatures you control|creature that) can tap to produce/i,
  /you have a way to give (.+) (lifelink|indestructible|deathtouch|vigilance|persist|undying|trample|double strike|defender)\./i,
];

async function buildCombos() {
  const all = [];
  let offset = 0;
  const limit = 100;

  while (true) {
    // Fetch 4 pages in parallel for speed
    const pages = await Promise.all(
      [0, 1, 2, 3].map(async (k) => {
        const off = offset + k * limit;
        const url = `https://backend.commanderspellbook.com/variants/?q=cards%3D2&limit=${limit}&offset=${off}`;
        const r = await fetch(url);
        if (!r.ok) return [];
        const d = await r.json();
        return d.results || [];
      })
    );

    let gotAny = false;
    for (const results of pages) {
      if (results.length > 0) gotAny = true;
      for (const variant of results) {
        if (!variant || !Array.isArray(variant.uses)) continue;

        let pieceCount = variant.uses.reduce(
          (sum, u) => sum + (Number(u.quantity) || 1),
          0
        );
        const requires = Array.isArray(variant.requires) ? variant.requires : [];
        let validReq = requires.length === 0;
        for (const r of requires) {
          const qty = Number(r.quantity) || 1;
          pieceCount += qty;
          const tmplId = r.template?.id;
          if (tmplId && !IGNORED_REQUIREMENT_IDS.has(tmplId)) validReq = true;
          if (pieceCount < 3) validReq = false;
        }
        if (pieceCount >= 3 || !validReq) continue;

        const producesArr = Array.isArray(variant.produces) ? variant.produces : [];
        const meaningfulFeatures = producesArr
          .map((p) => p.feature || p)
          .filter((f) => f && !IGNORED_PRODUCER_IDS.has(Number(f.id)));
        if (meaningfulFeatures.length === 0) continue;

        const prereqText = variant.notablePrerequisites || '';
        const prereqLines = prereqText.split('\n').filter(Boolean);
        if (
          prereqLines.some((line) =>
            DISQUALIFYING_PREREQ_REGEXES.some((rx) => rx.test(line))
          )
        ) {
          continue;
        }

        const cards = variant.uses.map((u) => u.card?.name).filter(Boolean);
        if (cards.length !== 2) continue;

        all.push({
          i: String(variant.id),
          c: cards,
          p: meaningfulFeatures.slice(0, 2).map((f) => f.name).filter(Boolean),
        });
      }
    }

    if (!gotAny || pages[3].length < limit) break;
    offset += 4 * limit;
  }

  const outPath = 'c:/Users/hesse/Documents/Google Antigravity/precon-upgrade-app/public/two_card_combos.json';
  fs.writeFileSync(outPath, JSON.stringify(all));
  console.log(`Saved ${all.length} qualifying 2-card combos (${fs.statSync(outPath).size} bytes)`);
}

buildCombos().catch(console.error);
