/**
 * deepDeckAnalysis.ts
 *
 * Deep Before -> After Commander deck analysis & Rule 0 Disclosure engine,
 * inspired by the user's earlier DeckDisclosurePanel, DeckAdvancedStats, and DeckReports,
 * combined with our live edhpowerlevel.com card valuation flags & 2-card combo detector.
 */

import {
  EngineCardInput,
  EngineConfig,
  evaluateCardValue,
} from '../engine/cardValueEngine';
import { DetectedTwoCardCombo } from './comboDetector';

export type CommanderBracket = 1 | 2 | 3 | 4 | 5;

export interface DeepDeckSnapshot {
  totalCards: number;
  resolvedCards: number;
  avgCmc: number;
  lands: number;
  tappedLands: number;
  ramp: number;
  draw: number;
  removal: number;
  boardWipes: number;
  engines: number;
  protection: number;
  recursion: number;
  tutors: number;
  highCmc: number;
  recoveryRating: 'Lav' | 'Medium' | 'Høj';
  saltScore: number;
  saltLabel: 'Roligt' | 'Moderat' | 'Krydret';
  saltDrivers: string[];
  gameChangers: string[];
  fastMana: string[];
  mldCards: string[];
  extraTurnCards: string[];
  hasExtraTurnChaining: boolean;
  twoCardComboCount: number;
  bracket: CommanderBracket;
  bracketName: string;
  expectedTurns: string;
  bracketReason: string;
}

export interface DeepUpgradeAnalysis {
  after: DeepDeckSnapshot;
  before: DeepDeckSnapshot | null;
  upgradeDiagnosis: { tone: 'good' | 'warn' | 'info'; text: string }[];
  lowHangingFruits: string[];
  ruleZeroPitch: string;
}

const BRACKET_META: Record<
  CommanderBracket,
  { name: string; expectedTurns: string }
> = {
  1: { name: 'Exhibition (Tema)', expectedTurns: '9+ ture' },
  2: { name: 'Battlecruiser (Precon-niveau)', expectedTurns: '8+ ture' },
  3: { name: 'Clash (Tuned Casual)', expectedTurns: '~7 ture' },
  4: { name: 'High-Power', expectedTurns: '~5 ture' },
  5: { name: 'Unlimited (cEDH)', expectedTurns: 'Enhver tur' },
};

const SALTY_KEYWORDS: { pattern: RegExp; weight: number; label: string }[] = [
  { pattern: /\binfect\b|\btoxic\b|\bpoison counter/i, weight: 8, label: 'Infect / Poison' },
  { pattern: /\bannihilator\b/i, weight: 10, label: 'Annihilator' },
  { pattern: /each player discards their hand|each opponent discards/i, weight: 6, label: 'Wheels / Hand disruption' },
  { pattern: /opponents can't cast|players can't cast|can't untap more than/i, weight: 10, label: 'Stax / Lock' },
  { pattern: /gain control of target/i, weight: 5, label: 'Theft (overtager kort)' },
];

export function analyzeDeckSnapshot(
  items: { card?: EngineCardInput; count: number; isCommander?: boolean }[],
  engineConfig: EngineConfig,
  twoCardComboCount: number
): DeepDeckSnapshot {
  let totalCards = 0;
  let resolvedCards = 0;
  let cmcSum = 0;
  let nonLandCount = 0;

  let lands = 0;
  let tappedLands = 0;
  let ramp = 0;
  let draw = 0;
  let removal = 0;
  let boardWipes = 0;
  let engines = 0;
  let protection = 0;
  let recursion = 0;
  let tutors = 0;
  let highCmc = 0;
  let counterspells = 0;

  const gameChangers: string[] = [];
  const fastMana: string[] = [];
  const mldCards: string[] = [];
  const extraTurnCards: string[] = [];
  let hasRecurringExtraTurn = false;
  let canChainSorceries = false;

  let rawSalt = 0;
  const saltDriverSet = new Set<string>();

  for (const { card: c, count, isCommander } of items) {
    if (count <= 0) continue;
    totalCards += count;
    if (!c) continue;
    resolvedCards += count;

    const tl = (c.type_line || '').toLowerCase();
    const ot = (c.oracle_text || '').toLowerCase();
    const nameLower = c.name.toLowerCase();

    const val = evaluateCardValue(c, engineConfig, Boolean(isCommander));
    if (val.isGameChanger) {
      gameChangers.push(c.name);
      rawSalt += 9;
      saltDriverSet.add(`Game Changer (${c.name})`);
    }
    if (val.isPermanentFastMana) {
      fastMana.push(c.name);
      rawSalt += 6;
    }
    if (val.isMld || val.isSpellTaxMld) {
      mldCards.push(c.name);
      rawSalt += 18;
      saltDriverSet.add(`Land Denial / Tax (${c.name})`);
    }
    if (val.isExtraTurn) {
      extraTurnCards.push(c.name);
      rawSalt += 8;
      saltDriverSet.add(`Ekstra tur (${c.name})`);
      if (val.isRecurringExtraTurn) hasRecurringExtraTurn = true;
    }
    if (val.canCopySorcery || val.canRecurSorcery) {
      canChainSorceries = true;
    }
    if (val.isTutor && !tl.includes('land')) {
      tutors += count;
    }

    for (const sk of SALTY_KEYWORDS) {
      if (sk.pattern.test(ot)) {
        rawSalt += sk.weight;
        saltDriverSet.add(sk.label);
      }
    }

    if (tl.includes('land')) {
      lands += count;
      if (
        ot.includes('enters tapped') ||
        ot.includes('enters the battlefield tapped')
      ) {
        tappedLands += count;
      }
      continue;
    }

    const cmc = c.cmc || 0;
    cmcSum += cmc * count;
    nonLandCount += count;
    if (cmc >= 6) highCmc += count;

    // Ramp
    if (
      nameLower === 'sol ring' ||
      nameLower.includes('signet') ||
      nameLower.includes('talisman') ||
      (Array.isArray(c.produced_mana) && c.produced_mana.length > 0) ||
      ot.includes('add {') ||
      (ot.includes('search your library for') && ot.includes('land')) ||
      ot.includes('treasure token') ||
      ot.includes('less to cast')
    ) {
      ramp += count;
    }

    // Draw / Card Advantage
    if (
      ot.includes('draw a card') ||
      ot.includes('draw two') ||
      ot.includes('draw three') ||
      ot.includes('draw x') ||
      ot.includes('draw cards') ||
      ot.includes('draws a card') ||
      (ot.includes('exile the top') && ot.includes('you may play'))
    ) {
      draw += count;
    }

    // Removal & Board Wipes
    if (
      ot.includes('destroy all') ||
      ot.includes('exile all') ||
      ot.includes('all creatures get -') ||
      ot.includes('each player sacrifices') ||
      ot.includes("return all nonland permanents to their owners' hands")
    ) {
      boardWipes += count;
      removal += count;
    } else if (
      ot.includes('destroy target') ||
      ot.includes('exile target') ||
      ot.includes('counter target') ||
      ot.includes('deals') && ot.includes('damage to target creature') ||
      (ot.includes('return target') && ot.includes("owner's hand"))
    ) {
      removal += count;
      if (ot.includes('counter target')) counterspells += count;
    }

    // Value Engines (repeatable triggered value)
    if (
      (ot.includes('whenever ') || ot.includes('at the beginning of ')) &&
      (ot.includes('draw') ||
        ot.includes('create ') ||
        ot.includes('token') ||
        ot.includes('put a +1/+1 counter') ||
        ot.includes('return target'))
    ) {
      engines += count;
    }

    // Protection
    if (
      ot.includes('hexproof') ||
      ot.includes('indestructible') ||
      ot.includes('shroud') ||
      ot.includes('protection from') ||
      ot.includes('phases out') ||
      ot.includes('totem armor') ||
      ot.includes('umbra armor') ||
      ot.includes('ward {')
    ) {
      protection += count;
    }

    // Graveyard Recursion / Recovery
    if (
      (ot.includes('from your graveyard') &&
        (ot.includes('return ') ||
          ot.includes('cast ') ||
          ot.includes('put ') ||
          ot.includes('play '))) ||
      ot.includes('flashback') ||
      ot.includes('unearth') ||
      ot.includes('escape') ||
      ot.includes('embalm') ||
      ot.includes('eternalize')
    ) {
      recursion += count;
    }
  }

  if (counterspells >= 6) {
    rawSalt += 8;
    saltDriverSet.add(`${counterspells} Counterspells`);
  }
  if (twoCardComboCount > 0) {
    rawSalt += twoCardComboCount * 14;
    saltDriverSet.add(`${twoCardComboCount}× 2-korts combo`);
  }

  const hasExtraTurnChaining =
    hasRecurringExtraTurn ||
    extraTurnCards.length >= 2 ||
    (extraTurnCards.length >= 1 && canChainSorceries);

  if (hasExtraTurnChaining) {
    rawSalt += 15;
    saltDriverSet.add('Extra-turn chaining');
  }

  const saltScore = Math.min(100, Math.round(rawSalt));
  const saltLabel: 'Roligt' | 'Moderat' | 'Krydret' =
    saltScore < 25 ? 'Roligt' : saltScore < 55 ? 'Moderat' : 'Krydret';

  const recoveryRating: 'Lav' | 'Medium' | 'Høj' =
    recursion >= 7 ? 'Høj' : recursion >= 3 ? 'Medium' : 'Lav';

  // Latest Official WotC Commander Brackets Standard (1 Exhibition, 2 Battlecruiser, 3 Clash, 4 High-Power, 5 Unlimited)
  //  - Bracket 1-2: 0 Game Changers, 0 Permanent Fast Mana, 0 2-card combos, 0 MLD, no extra-turn chaining
  //  - Bracket 3 (Clash): 1-3 Game Changers (0 Permanent Fast Mana!), 0 2-card combos, 0 MLD, no extra-turn chaining
  //  - Bracket 4 (High-Power): <=6 Game Changers (<=3 Permanent Fast Mana), 2-card combos & extra-turn chaining allowed, 0 MLD
  //  - Bracket 5 (Unlimited): 7+ Game Changers, 4+ Permanent Fast Mana, or Mass Land Denial (MLD)
  let bracket: CommanderBracket = 2;
  let bracketReason =
    '0 Game Changers, 0 Fast Mana, ingen MLD og ingen 2-korts combos — rent Battlecruiser / Precon-niveau.';

  const gcCount = gameChangers.length;
  const fmCount = fastMana.length;
  const hasMld = mldCards.length > 0;

  if (hasMld || gcCount >= 7 || fmCount >= 4) {
    bracket = 5;
    const reasons: string[] = [];
    if (hasMld) reasons.push(`Mass Land Denial (${mldCards.join(', ')})`);
    if (gcCount >= 7) reasons.push(`${gcCount} Game Changers (7+)`);
    if (fmCount >= 4) reasons.push(`${fmCount} Permanent Fast Mana (4+)`);
    bracketReason = reasons.join(' · ');
  } else if (
    fmCount >= 1 ||
    twoCardComboCount >= 1 ||
    hasExtraTurnChaining ||
    gcCount >= 4
  ) {
    bracket = 4;
    const reasons: string[] = [];
    if (fmCount >= 1)
      reasons.push(`${fmCount}/3 Permanent Fast Mana (${fastMana.join(', ')})`);
    if (twoCardComboCount >= 1)
      reasons.push(`${twoCardComboCount}× 2-korts combo (Bracket 4+)`);
    if (hasExtraTurnChaining) reasons.push('Extra-Turn Chaining');
    if (gcCount >= 4) reasons.push(`${gcCount}/6 Game Changers`);
    bracketReason = reasons.join(' · ');
  } else if (gcCount >= 1) {
    bracket = 3;
    bracketReason = `${gcCount}/3 Game Changers uden Permanent Fast Mana eller 2-korts combos (${gameChangers.join(', ')})`;
  } else {
    bracket = 2;
    bracketReason =
      '0 Game Changers, 0 Permanent Fast Mana, ingen MLD og ingen 2-korts combos — Battlecruiser / Precon-niveau.';
  }

  return {
    totalCards,
    resolvedCards,
    avgCmc: nonLandCount > 0 ? Number((cmcSum / nonLandCount).toFixed(2)) : 0,
    lands,
    tappedLands,
    ramp,
    draw,
    removal,
    boardWipes,
    engines,
    protection,
    recursion,
    tutors,
    highCmc,
    recoveryRating,
    saltScore,
    saltLabel,
    saltDrivers: Array.from(saltDriverSet).slice(0, 4),
    gameChangers,
    fastMana,
    mldCards,
    extraTurnCards,
    hasExtraTurnChaining,
    twoCardComboCount,
    bracket,
    bracketName: BRACKET_META[bracket].name,
    expectedTurns: BRACKET_META[bracket].expectedTurns,
    bracketReason,
  };
}

export function buildDeepUpgradeAnalysis(params: {
  afterItems: { card?: EngineCardInput; count: number; isCommander?: boolean }[];
  beforeItems: { card?: EngineCardInput; count: number; isCommander?: boolean }[] | null;
  engineConfig: EngineConfig;
  detectedCombos: {
    newUpgradeCombos: DetectedTwoCardCombo[];
    preconNativeCombos: DetectedTwoCardCombo[];
  };
  commanderNames: string[];
  themes: string[];
  newCardsAddedCount: number;
  pointsUsed: number;
  budgetLimit: number;
}): DeepUpgradeAnalysis {
  const {
    afterItems,
    beforeItems,
    engineConfig,
    detectedCombos,
    commanderNames,
    themes,
    newCardsAddedCount,
    pointsUsed,
    budgetLimit,
  } = params;

  const totalCombosAfter =
    detectedCombos.newUpgradeCombos.length +
    detectedCombos.preconNativeCombos.length;
  const totalCombosBefore = detectedCombos.preconNativeCombos.length;

  const after = analyzeDeckSnapshot(afterItems, engineConfig, totalCombosAfter);
  const before =
    beforeItems && beforeItems.length >= 60
      ? analyzeDeckSnapshot(beforeItems, engineConfig, totalCombosBefore)
      : null;

  // --- 1. UPGRADE DIAGNOSIS (Before -> After concrete impact) ---
  const upgradeDiagnosis: { tone: 'good' | 'warn' | 'info'; text: string }[] = [];

  if (newCardsAddedCount === 0 && (!before || before.totalCards === after.totalCards)) {
    upgradeDiagnosis.push({
      tone: 'info',
      text: 'Du ser lige nu original-preconen uden ændringer. Når du tilføjer eller tager kort ud, analyserer vi præcis, hvordan dine opgraderinger flytter decket.',
    });
  } else if (before) {
    // Bracket shift check (crucial for a Precon League!)
    if (after.bracket === before.bracket) {
      upgradeDiagnosis.push({
        tone: 'good',
        text: `Decket bliver pænt i Bracket ${after.bracket} (${after.bracketName}) — dine ændringer forbedrer deckets egen plan uden at skubbe det op i en højere liga.`,
      });
    } else if (after.bracket > before.bracket) {
      upgradeDiagnosis.push({
        tone: 'warn',
        text: `Dine opgraderinger har løftet decket fra Bracket ${before.bracket} → Bracket ${after.bracket} (${after.bracketName}) pga. ${after.bracketReason}`,
      });
    }

    // Positive synergy & flow improvements
    const gains: string[] = [];
    const dDraw = after.draw - before.draw;
    const dRamp = after.ramp - before.ramp;
    const dRem = after.removal - before.removal;
    const dEng = after.engines - before.engines;
    const dProt = after.protection - before.protection;
    const dRec = after.recursion - before.recursion;
    const dTapped = after.tappedLands - before.tappedLands;
    const dCmc = Number((after.avgCmc - before.avgCmc).toFixed(2));

    if (dDraw > 0) gains.push(`+${dDraw} korttræk`);
    if (dRamp > 0) gains.push(`+${dRamp} ramp`);
    if (dRem > 0) gains.push(`+${dRem} svar/removal`);
    if (dEng > 0) gains.push(`+${dEng} value-engine${dEng > 1 ? 's' : ''}`);
    if (dProt > 0) gains.push(`+${dProt} beskyttelse`);
    if (dRec > 0) gains.push(`+${dRec} graveyard-recovery`);
    if (dTapped < 0) gains.push(`${dTapped} tapped lands`);
    if (dCmc <= -0.06) gains.push(`hurtigere kurve (${before.avgCmc.toFixed(2)} → ${after.avgCmc.toFixed(2)})`);

    if (gains.length > 0) {
      upgradeDiagnosis.push({
        tone: 'good',
        text: `Konkrete løft fra dine udskiftninger: ${gains.join(' · ')}.`,
      });
    }

    // Guardrail warnings if user accidentally cut core pillars too low!
    const accidentalDrops: string[] = [];
    if (after.lands < 35 && after.lands < before.lands) {
      accidentalDrops.push(`Lands er skåret ned til ${after.lands} (pas på mana-screw)`);
    }
    if (after.draw < 7 && dDraw < 0) {
      accidentalDrops.push(`Korttræk faldt til ${after.draw}`);
    }
    if (after.removal < 7 && dRem < 0) {
      accidentalDrops.push(`Removal faldt til ${after.removal}`);
    }
    if (dCmc >= 0.15 && after.avgCmc > 3.65) {
      accidentalDrops.push(`Mana-kurven er blevet tungere (${before.avgCmc.toFixed(2)} → ${after.avgCmc.toFixed(2)})`);
    }
    if (accidentalDrops.length > 0) {
      upgradeDiagnosis.push({
        tone: 'warn',
        text: `Vær opmærksom på dine cuts: ${accidentalDrops.join(' · ')}.`,
      });
    }
  }

  // --- 2. LOW-HANGING FRUIT (Precon-friendly, flow & synergy focused) ---
  const lowHangingFruits: string[] = [];
  const budgetLeft = Math.max(0, budgetLimit - pointsUsed);

  if (after.totalCards !== 100) {
    lowHangingFruits.push(
      after.totalCards > 100
        ? `Decket har ${after.totalCards} kort — tag ${after.totalCards - 100} kort ud for at ramme præcis 100.`
        : `Decket har kun ${after.totalCards} kort — der mangler ${100 - after.totalCards} kort til 100.`
    );
  }
  if (after.tappedLands >= 13) {
    lowHangingFruits.push(
      `Du har ${after.tappedLands} tapped lands — et par basic lands eller billige untapped lands giver et mere glidende tempo uden at øge power-niveauet.`
    );
  }
  if (after.highCmc >= 9) {
    lowHangingFruits.push(
      `${after.highCmc} kort koster 6+ mana — hvis et par af dem ikke støtter dit hovedtema, vil billigere synergi-kort give færre "døde" start-hænder.`
    );
  }
  if (after.draw < 8) {
    lowHangingFruits.push(
      `Kun ${after.draw} korttræk — 2–3 tematiske draw-kort sikrer, at du ikke løber tør for kort midt i spillet.`
    );
  }
  if (after.protection < 3) {
    lowHangingFruits.push(
      `Kun ${after.protection} beskyttelseskort — et par billige kort med Hexproof/Indestructible/Ward hjælper din commander med at blive på bordet.`
    );
  }
  if (after.boardWipes < 2) {
    lowHangingFruits.push(
      `Kun ${after.boardWipes} board wipe${after.boardWipes === 1 ? '' : 's'} — 2 wipes er rart som nødbremse, hvis en modstander stikker af.`
    );
  }
  if (lowHangingFruits.length === 0) {
    lowHangingFruits.push(
      `Alle grundpiller og motorer sidder rigtig flot til Precon-niveau! ${
        budgetLeft >= 5
          ? `Du har stadig ${budgetLeft.toFixed(1)} pt tilbage til sjove tema-kort.`
          : 'Decket er velbalanceret og helt klar til spillebordet.'
      }`
    );
  }

  // --- 3. RULE 0 PREGAME PITCH (Opponent-friendly Danish summary) ---
  const cmdDisplay = commanderNames.join(' & ') || 'min commander';
  const themeText =
    themes.length > 0
      ? ` med fokus på ${themes.slice(0, 2).join(' og ')}`
      : '';
  const upgradeNote =
    newCardsAddedCount > 0
      ? ` opgraderet med ${newCardsAddedCount} kort (${pointsUsed.toFixed(1)}/${budgetLimit} pt)`
      : ' som ren uændret precon';

  const headsUp: string[] = [];
  if (after.gameChangers.length > 0) {
    headsUp.push(`indeholder Game Changer (${after.gameChangers.slice(0, 2).join(', ')})`);
  } else {
    headsUp.push('ingen Game Changers');
  }
  if (totalCombosAfter > 0) {
    const comboStr = [
      ...detectedCombos.newUpgradeCombos,
      ...detectedCombos.preconNativeCombos,
    ]
      .slice(0, 1)
      .map((c) => c.cards.join(' + '))[0];
    headsUp.push(`har 2-korts combo (${comboStr})`);
  } else {
    headsUp.push('ingen 2-korts infinite combos');
  }
  if (after.mldCards.length > 0) {
    headsUp.push(`obs: land denial (${after.mldCards.join(', ')})`);
  }

  const interactionDesc =
    after.removal >= 11
      ? `har godt med modspil (${after.removal} svar)`
      : after.removal >= 7
      ? `har et fair niveau af svar (${after.removal} removal/wipes)`
      : `fokuserer mest på sin egen plan (${after.removal} svar)`;

  const ruleZeroPitch = `"Jeg spiller ${cmdDisplay}${themeText}${upgradeNote}. Det ligger i Bracket ${after.bracket} (${after.bracketName}, typisk ${after.expectedTurns}) — ${headsUp.join(', ')}, og decket ${interactionDesc}."`;

  return {
    after,
    before,
    upgradeDiagnosis,
    lowHangingFruits: lowHangingFruits.slice(0, 4),
    ruleZeroPitch,
  };
}
