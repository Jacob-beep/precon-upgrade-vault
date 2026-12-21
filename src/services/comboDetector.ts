/**
 * comboDetector.ts
 *
 * Instant client-side 2-card infinite combo detector backed by `two_card_combos.json`
 * (3,228 Commander Spellbook 2-card combos pre-filtered with edhpowerlevel.com's exact `Ee` rules).
 * Works 100% offline/static on GitHub Pages with zero CORS issues and 0ms network delay!
 */

import { ParsedDeckEntry } from './scryfallClient';

interface CompactTwoCardCombo {
  i: string;      // Spellbook combo ID
  c: string[];    // [Card A, Card B]
  p: string[];    // Produced features
}

export interface DetectedTwoCardCombo {
  id: string;
  cards: string[];
  upgradeCardsInvolved: string[];
  produces: string[];
  description: string;
  manaNeeded: string;
  spellbookUrl: string;
  isNewFromUpgrades: boolean;
}

let cachedComboDb: CompactTwoCardCombo[] | null = null;

async function getComboDb(): Promise<CompactTwoCardCombo[]> {
  if (cachedComboDb) return cachedComboDb;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}two_card_combos.json`);
    if (res.ok) {
      cachedComboDb = await res.json();
      return cachedComboDb || [];
    }
  } catch {
    // ignore
  }
  return [];
}

function normName(name: string): string {
  return name.toLowerCase().split(' // ')[0].trim();
}

export async function detectTwoCardCombos(
  basePreconEntries: ParsedDeckEntry[],
  cuts: Record<string, number>,
  upgradeCart: { name: string; count: number }[]
): Promise<{
  newUpgradeCombos: DetectedTwoCardCombo[];
  preconNativeCombos: DetectedTwoCardCombo[];
}> {
  if (upgradeCart.length === 0 && basePreconEntries.length === 0) {
    return { newUpgradeCombos: [], preconNativeCombos: [] };
  }

  const db = await getComboDb();
  if (db.length === 0) {
    return { newUpgradeCombos: [], preconNativeCombos: [] };
  }

  const upgradeNameSet = new Set(upgradeCart.map((u) => normName(u.name)));
  const activeDeckSet = new Set<string>();

  for (const entry of basePreconEntries) {
    const cutQty = cuts[entry.name] || 0;
    if (entry.count - cutQty > 0) {
      activeDeckSet.add(normName(entry.name));
    }
  }
  for (const upg of upgradeCart) {
    if (upg.count > 0) {
      activeDeckSet.add(normName(upg.name));
    }
  }

  const newUpgradeCombos: DetectedTwoCardCombo[] = [];
  const preconNativeCombos: DetectedTwoCardCombo[] = [];

  for (const combo of db) {
    const [c1, c2] = combo.c;
    if (!c1 || !c2) continue;
    const n1 = normName(c1);
    const n2 = normName(c2);

    if (activeDeckSet.has(n1) && activeDeckSet.has(n2)) {
      const upgradeCardsInvolved = combo.c.filter((cardName) =>
        upgradeNameSet.has(normName(cardName))
      );
      const isNewFromUpgrades = upgradeCardsInvolved.length > 0;

      const obj: DetectedTwoCardCombo = {
        id: combo.i,
        cards: combo.c,
        upgradeCardsInvolved,
        produces: combo.p,
        description: '',
        manaNeeded: '',
        spellbookUrl: `https://commanderspellbook.com/combo/${combo.i}`,
        isNewFromUpgrades,
      };

      if (isNewFromUpgrades) {
        newUpgradeCombos.push(obj);
      } else {
        preconNativeCombos.push(obj);
      }
    }
  }

  return { newUpgradeCombos, preconNativeCombos };
}
