/**
 * cardValueEngine.ts
 *
 * Full single-card & deck valuation engine built on ALL live parameters of edhpowerlevel.com
 * (synced with the December 14, 2026 Commander Brackets Beta Update):
 *  1. Lowest USD Market Price Curve (0 - 12.5) with Reserved List x0.2 & Price Overrides (Sol Ring x8, etc.)
 *  2. EDHREC Popularity Curve (0 - 7.5)
 *  3. Land Discount (x0.6), Basic Land rule (FREE = 0 pt in upgrade shop, 2 impact in full deck engine)
 *  4. All 84 Live Hardcoded Card Overrides (37 CMC overrides, 17 Producer/Fetch overrides, 20 Commander multipliers, 6 Price multipliers, 4 MLD Impact multipliers)
 *  5. Mana Efficiency Factor (0.65 - 1.10) based on effective CMC (1.75 floor to 6.0 ceiling)
 *  6. Mana Fixing / 5-Color Producer Bonus for Fetch Lands
 *  7. December 2026 Bracket Classifiers:
 *     - Permanent Fast Mana (PFM) Game Changers (12 cards, 0 allowed in Brackets 1-3!)
 *     - All 59 WotC Game Changers categorized (fastmana, advantage, tutor, disruption, combo)
 *     - Mass Land Denial + Stax Spell-Tax regex ("spells cost {N} more to cast")
 *     - Extra Turns + Recurring Extra Turns + Spell Copy / Graveyard Recursion chaining detectors
 */

export interface EngineCardInput {
  id?: string;
  name: string;
  cmc: number;
  mana_cost?: string;
  type_line: string;
  oracle_text?: string;
  colors?: string[];
  color_identity?: string[];
  produced_mana?: string[];
  layout?: string;
  reserved?: boolean;
  edhrec_rank?: number | null;
  lowest_usd: number;
  game_changer?: boolean;
  image_url?: string;
  highres_image_url?: string;
  back_highres_image_url?: string;
  set_name?: string;
}

export interface EngineConfig {
  includeEfficiency: boolean;
  includeOverrides: boolean;
  includeBracketTax: boolean;
  permanentFastManaTax: number; // default +10 pt (0 allowed in B1-B3!)
  gameChangerTax: number;       // default +6 pt (for non-PFM Game Changers)
  mldExtraTurnTax: number;      // default +5 pt
  tutorTax: number;             // default +2 pt (optional info/consistency tax)
  fetchProducerBonus: number;   // default +1.5 pt
  twoCardComboTax: number;      // default +8 pt warning/surcharge indicator
  basicsAreFree: boolean;       // default true
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  includeEfficiency: true,
  includeOverrides: true,
  includeBracketTax: true,
  permanentFastManaTax: 10,
  gameChangerTax: 6,
  mldExtraTurnTax: 5,
  tutorTax: 2,
  fetchProducerBonus: 1.5,
  twoCardComboTax: 8,
  basicsAreFree: true,
};

// Exact curves & factors from live edhpowerlevel.com
export const ENGINE_FACTORS = {
  land: 0.6,
  reserved: 0.2,
  favorPrice: 0.25,
  powerCurve: [0, 250, 320, 350, 380, 420, 470, 560, 760, 890, 1000],
  popCurve: [0, 8500, 13600, 17100, 19800, 21900, 23700, 25300, 26200, 26700, 27000],
  priceCurve: [0, 0.5, 1.5, 3.5, 6, 10, 15, 25, 40, 65, 100],
  bracketCurve: [0, 4.7, 6.7, 7.7, 9.25, 10],
  cmcFloor: 1.75,
  cmcCeiling: 6.0,
  efficiencyLimits: [0.65, 1.1] as const,
};

export interface CardOverrideDef {
  name: string;
  producer?: string[];
  commanderImpact?: number;
  impact?: number;
  price?: number;
  cmc?: number;
}

// All 84 LIVE hardcoded card overrides from edhpowerlevel.com (`Sa` array, Dec 2026)
export const EDHPOWERLEVEL_OVERRIDES: CardOverrideDef[] = [
  // 17 Fetch / Fixing Lands (producer overrides)
  { name: 'Arid Mesa', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Bloodstained Mire', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Flooded Strand', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Marsh Flats', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Misty Rainforest', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Polluted Delta', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Scalding Tarn', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Verdant Catacombs', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Windswept Heath', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Wooded Foothills', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Terramorphic Expanse', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Evolving Wilds', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Ash Barrens', producer: ['W', 'R', 'G', 'U', 'B', 'C'] },
  { name: 'Prismatic Vista', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Fabled Passage', producer: ['W', 'R', 'G', 'U', 'B'] },
  { name: 'Krosan Verge', producer: ['W', 'R', 'G', 'U', 'B', 'C'] },
  { name: 'Myriad Landscape', producer: ['W', 'R', 'G', 'U', 'B', 'C'] },

  // 20 High-Power Commanders (Updated live Dec 2026 commanderImpact values!)
  { name: 'Vivi Ornitier', commanderImpact: 3 },
  { name: 'Korvold, Fae-Cursed King', commanderImpact: 3 },
  { name: 'Chulane, Teller of Tales', commanderImpact: 3 },
  { name: "Yuriko, the Tiger's Shadow", commanderImpact: 3 },
  { name: "Shirei, Shizo's Caretaker", commanderImpact: 2.5 },
  { name: 'Animar, Soul of Elements', commanderImpact: 3 },
  { name: 'Orvar, the All-Form', commanderImpact: 3 },
  { name: 'Magda, Brazen Outlaw', commanderImpact: 3.5 },
  { name: "Tergrid, God of Fright // Tergrid's Lantern", commanderImpact: 2.5 },
  { name: 'Winota, Joiner of Forces', commanderImpact: 3 },
  { name: 'Kenessos, Priest of Thassa', commanderImpact: 3 },
  { name: 'Kaalia of the Vast', commanderImpact: 3 },
  { name: 'Sisay, Weatherlight Captain', commanderImpact: 4 },
  { name: 'Urza, Lord High Artificer', commanderImpact: 3 },
  { name: 'Kinnan, Bonder Prodigy', commanderImpact: 4 },
  { name: 'Yedora, Grave Gardener', commanderImpact: 2 },
  { name: "Kraum, Ludevic's Opus", commanderImpact: 2 },
  { name: 'Thrasios, Triton Hero', commanderImpact: 3.5 },
  { name: 'Tymna the Weaver', commanderImpact: 2 },
  { name: 'Vial Smasher the Fierce', commanderImpact: 2 },

  // 4 Mass Land Destruction (impact multipliers)
  { name: 'Cataclysm', impact: 1.7 },
  { name: 'Jokulhaups', impact: 1.7 },
  { name: 'Boom // Bust', impact: 1.7 },
  { name: 'Armageddon', impact: 1.4 },

  // 6 Price Multipliers (including Sol Ring x8!)
  { name: 'Mystic Remora', price: 2 },
  { name: 'Rest in Peace', price: 2.5 },
  { name: 'The One Ring', price: 0.8 },
  { name: 'Sylvan Library', price: 0.6 },
  { name: 'Ragavan, Nimble Pilferer', price: 0.4 },
  { name: 'Sol Ring', price: 8 },

  // 37 Effective CMC Overrides (Free spells, delve, overload, evoke, discounts)
  { name: 'Fierce Guardianship', cmc: 0 },
  { name: 'Deflecting Swat', cmc: 0 },
  { name: 'Deadly Rollick', cmc: 0 },
  { name: 'Flawless Maneuver', cmc: 0 },
  { name: 'Obscuring Haze', cmc: 0 },
  { name: 'Flare of Denial', cmc: 0 },
  { name: 'Flare of Fortitude', cmc: 0 },
  { name: 'Flare of Duplication', cmc: 0 },
  { name: 'Flare of Malice', cmc: 0 },
  { name: 'Flare of Cultivation', cmc: 0 },
  { name: 'Endurance', cmc: 0 },
  { name: 'Solitude', cmc: 0 },
  { name: 'Grief', cmc: 0 },
  { name: 'Subtlety', cmc: 0 },
  { name: 'Fury', cmc: 0 },
  { name: 'Force of Vigor', cmc: 0 },
  { name: 'Force of Negation', cmc: 0 },
  { name: 'Force of Despair', cmc: 0 },
  { name: 'Force of Virtue', cmc: 0 },
  { name: 'Force of Rage', cmc: 0 },
  { name: 'Force of Will', cmc: 0 },
  { name: 'Misdirection', cmc: 0 },
  { name: 'Submerge', cmc: 0 },
  { name: 'Snuff Out', cmc: 0 },
  { name: 'Daze', cmc: 0 },
  { name: 'Foil', cmc: 0 },
  { name: 'Gush', cmc: 0 },
  { name: 'Shriekmaw', cmc: 2 },
  { name: 'Blasphemous Act', cmc: 3 },
  { name: 'The Great Henge', cmc: 5 },
  { name: 'Vandalblast', cmc: 3 },
  { name: 'Cyclonic Rift', cmc: 5 },
  { name: 'Everflowing Chalice', cmc: 2 },
  { name: 'Dig Through Time', cmc: 4 },
  { name: 'Temporal Trespass', cmc: 7 },
  { name: 'Treasure Cruise', cmc: 3 },
  { name: 'Emrakul, the Promised End', cmc: 7 },
];

const OVERRIDE_MAP = new Map<string, CardOverrideDef>(
  EDHPOWERLEVEL_OVERRIDES.map((o) => [o.name.toLowerCase(), o])
);

export const BASIC_LAND_NAMES = new Set([
  'mountain',
  'forest',
  'island',
  'swamp',
  'plains',
  'wastes',
  'snow-covered mountain',
  'snow-covered forest',
  'snow-covered island',
  'snow-covered swamp',
  'snow-covered plains',
  'snow-covered wastes',
]);

export type GameChangerCategory =
  | 'fastmana'
  | 'advantage'
  | 'tutor'
  | 'disruption'
  | 'combo';

// Exact 59 WotC Game Changers & their December 2026 EDHPowerLevel category
export const GAME_CHANGER_CATEGORIES: Record<string, GameChangerCategory> = {
  // 12 Permanent Fast Mana (PFM) — Banned in Brackets 1-3!
  'ancient tomb': 'fastmana',
  'chrome mox': 'fastmana',
  "gaea's cradle": 'fastmana',
  'gemstone caverns': 'fastmana',
  'grim monolith': 'fastmana',
  "lion's eye diamond": 'fastmana',
  'mana vault': 'fastmana',
  "mishra's workshop": 'fastmana',
  'mox amber': 'fastmana',
  'mox diamond': 'fastmana',
  'mox opal': 'fastmana',
  "serra's sanctum": 'fastmana',

  // Advantage
  "bolas's citadel": 'advantage',
  'field of the dead': 'advantage',
  'griselbrand': 'advantage',
  "jeska's will": 'advantage',
  'mana drain': 'advantage',
  'necropotence': 'advantage',
  'rhystic study': 'advantage',
  'seedborn muse': 'advantage',
  'smothering tithe': 'advantage',
  'sylvan primordial': 'advantage',
  'the one ring': 'advantage',

  // Tutor
  'crop rotation': 'tutor',
  'demonic consultation': 'tutor',
  'demonic tutor': 'tutor',
  'enlightened tutor': 'tutor',
  'entomb': 'tutor',
  'gamble': 'tutor',
  'gifts ungiven': 'tutor',
  'imperial seal': 'tutor',
  'intuition': 'tutor',
  'mystical tutor': 'tutor',
  'natural order': 'tutor',
  'survival of the fittest': 'tutor',
  'tainted pact': 'tutor',
  'vampiric tutor': 'tutor',
  'worldly tutor': 'tutor',

  // Disruption
  'aura shards': 'disruption',
  'braids, cabal minion': 'disruption',
  'cyclonic rift': 'disruption',
  'drannith magistrate': 'disruption',
  'farewell': 'disruption',
  'fierce guardianship': 'disruption',
  'force of will': 'disruption',
  'glacial chasm': 'disruption',
  'grand arbiter augustin iv': 'disruption',
  'humility': 'disruption',
  'narset, parter of veils': 'disruption',
  'notion thief': 'disruption',
  'opposition agent': 'disruption',
  'orcish bowmasters': 'disruption',
  "teferi's protection": 'disruption',
  'tergrid, god of fright': 'disruption',
  "tergrid, god of fright // tergrid's lantern": 'disruption',
  'the tabernacle at pendrell vale': 'disruption',

  // Combo
  'ad nauseam': 'combo',
  'displacer kitten': 'combo',
  "thassa's oracle": 'combo',
  'underworld breach': 'combo',
};

// Exact MLD & Extra Turns lists & regexes from live edhpowerlevel.com (Dec 2026)
const MASS_LAND_DENIAL_LIST = new Set([
  'vorinclex, voice of hunger',
  'hall of gemstone',
  'contamination',
  'cataclysm',
  'dimensional breach',
  'epicenter',
  'global ruin',
  'hokori, dust drinker',
  "razia's purification",
  'rising waters',
  'soulscour',
  'sunder',
  'apocalypse',
  'bearer of the heavens',
  'conversion',
  'glaciers',
  'pox',
  'death cloud',
  'tangle wire',
  'restore balance',
  'realm razer',
  'spreading algae',
  'numot, the devastator',
  'mana breach',
  'kudzu',
  'demonic hordes',
  "urza's sylex",
  'infernal darkness',
  'trinisphere',
  'worldfire',
  'worldslayer',
  'gilt-leaf archdruid',
  'worldpurge',
  'stasis',
  'armageddon',
  'jokulhaups',
  'boom // bust',
  'winter orb',
  'static orb',
  'blood moon',
  'magus of the moon',
  'back to basics',
  'ruination',
]);

const MLD_WHITELIST = new Set(['charitable levy']);

// Restricted extra turns (immediately Bracket 3+ minimum)
const RESTRICTED_EXTRA_TURNS_LIST = new Set([
  'time stretch',
  'nexus of fate',
  'timestream navigator',
  'sage of hours',
  'lighthouse chronologist',
  'time sieve',
  'magosi, the waterveil',
  'magistrates scepter',
  "magistrate's scepter",
  'ichormoon gauntlet',
  'teferi, master of time',
  'beacon of tomorrows',
  'expropriate',
]);

// Recurring extra turns (don't exile themselves -> can be chained with graveyard recursion!)
export const RECURRING_EXTRA_TURNS_LIST = new Set([
  'time warp',
  'temporal manipulation',
  'walk the aeons',
  'capture of jingzhou',
]);

const EXTRA_TURN_REGEX =
  /(take an extra turn|target player takes an extra turn|target player takes \w* extra turns)/i;

// Exact live Dec 2026 MLD regex — INCLUDES Stax Spell-Tax effects ("spells cost {1} more to cast")!
const MLD_AND_TAX_REGEX =
  /(^(noncreature|creature|red|white|blue|black|green) spells|^spells your opponents cast) cost \{\d\} more to cast|each player sacrifices \w* (lands|land for each)|destroy all (lands|islands|mountains|forests|swamps|plains)|destroy all (\w*, )*and lands|untap (only|more than) \w* (land|permanent|nonbasic)|(islands|mountains|forests|swamps|plains|\w* lands) don't untap|nonbasic lands are (mountains|islands)/im;

const SPELL_TAX_ONLY_REGEX =
  /(^(noncreature|creature|red|white|blue|black|green) spells|^spells your opponents cast) cost \{\d\} more to cast/im;

// Exact live Dec 2026 Extra-Turn Chaining Copy & Graveyard Recursion regexes
export const SPELL_COPY_CHAIN_REGEX =
  /(copy.*(sorcery|target) spell|sorcery spell.*into your hand instead of into your graveyard|(you|player|next) casts?.*(sorcery|second|a) spell(?!.*that targets).*(copy|player copies) (it|that spell)|sorcery spells?.*(have|has) (storm|rebound))/i;

export const GRAVEYARD_RECUR_CHAIN_REGEX =
  /\b(target|of|sorcery|nonland) cards?.*(from|in) your graveyard( to your hand| on top of your library|\..*you may cast.*copy| gains flashback)\b/i;

const TUTOR_REGEX =
  /search your library for (an*|up to \w*) (creature |artifact |enchantment |aura |equipment |planeswalker |instant |sorcery |permanent |\w* creature |\w* permanent)*(or \w* )*card/i;

/**
 * Exact `de` curve interpolation function from edhpowerlevel.com
 */
export function mapToCurve(value: number, curve: number[], scale = 1): number {
  if (value <= curve[0]) return 0;
  if (value >= curve[curve.length - 1]) return (curve.length - 1) * scale;
  const stops = curve.map((max, idx) => ({ stop: idx * scale, max }));
  for (let i = 0; i < stops.length - 1; i++) {
    if (value < stops[i + 1].max && value >= stops[i].max) {
      return Number(
        stops[i].stop +
          ((value - stops[i].max) / (stops[i + 1].max - stops[i].max)) * scale
      );
    }
  }
  return 0;
}

export interface CardValuationBreakdown {
  points: number;
  rawImpact: number;
  priceScore: number;
  popularityScore: number;
  effectiveUsd: number;
  lowestUsd: number;
  originalCmc: number;
  effectiveCmc: number;
  efficiencyMultiplier: number;
  bonusPoints: number;
  tags: {
    label: string;
    detail: string;
    tone: 'gold' | 'purple' | 'cyan' | 'rose' | 'emerald' | 'slate';
  }[];
  isBasicLand: boolean;
  isLand: boolean;
  isGameChanger: boolean;
  isPermanentFastMana: boolean;
  gameChangerCategory?: GameChangerCategory;
  isMld: boolean;
  isSpellTaxMld: boolean;
  isExtraTurn: boolean;
  isRecurringExtraTurn: boolean;
  canCopySorcery: boolean;
  canRecurSorcery: boolean;
  isTutor: boolean;
  is5cProducer: boolean;
}

/**
 * Evaluates a single card using ALL live edhpowerlevel.com parameters (Dec 2026)
 */
export function evaluateCardValue(
  card: EngineCardInput,
  config: EngineConfig = DEFAULT_ENGINE_CONFIG,
  isCommander = false
): CardValuationBreakdown {
  const lowerName = card.name.toLowerCase();
  const frontName = lowerName.split(' // ')[0].trim();
  const override = config.includeOverrides
    ? OVERRIDE_MAP.get(lowerName) || OVERRIDE_MAP.get(frontName)
    : undefined;

  const isBasicLand =
    BASIC_LAND_NAMES.has(lowerName) ||
    BASIC_LAND_NAMES.has(frontName) ||
    card.type_line.toLowerCase().includes('basic land');

  const frontType = (card.type_line || '').split(' // ')[0];
  const isLand =
    isBasicLand ||
    frontType.toLowerCase().includes('land') ||
    card.layout === 'modal_dfc';

  const tags: CardValuationBreakdown['tags'] = [];

  if (isBasicLand) {
    tags.push({
      label: 'Basic Land',
      detail: config.basicsAreFree
        ? 'Gratis manabase-justering (0 pt)'
        : 'Fast basis-værdi (2.0 pt)',
      tone: 'emerald',
    });
    return {
      points: config.basicsAreFree ? 0 : 2,
      rawImpact: 2,
      priceScore: 0,
      popularityScore: 0,
      effectiveUsd: card.lowest_usd || 0,
      lowestUsd: card.lowest_usd || 0,
      originalCmc: 0,
      effectiveCmc: 0,
      efficiencyMultiplier: 1,
      bonusPoints: 0,
      tags,
      isBasicLand: true,
      isLand: true,
      isGameChanger: false,
      isPermanentFastMana: false,
      isMld: false,
      isSpellTaxMld: false,
      isExtraTurn: false,
      isRecurringExtraTurn: false,
      canCopySorcery: false,
      canRecurSorcery: false,
      isTutor: false,
      is5cProducer: false,
    };
  }

  // 1. Effective Price (Lowest USD + Price Override + Reserved List x0.2)
  const lowestUsd = Math.max(0, Number(card.lowest_usd) || 0);
  let effectiveUsd = lowestUsd;

  if (override?.price !== undefined) {
    effectiveUsd = effectiveUsd * override.price;
    tags.push({
      label: `Pris-override ×${override.price}`,
      detail: `EDHPowerLevel justerer prisen fra $${lowestUsd.toFixed(2)} til $${effectiveUsd.toFixed(2)}`,
      tone: 'cyan',
    });
  }

  if (card.reserved) {
    effectiveUsd = effectiveUsd * ENGINE_FACTORS.reserved;
    tags.push({
      label: 'Reserved List ×0.2',
      detail: 'Samlerpris nedjusteret til 20%, så alder ikke oppuster styrken',
      tone: 'slate',
    });
  }

  // 2. Price Score (0 - 12.5) & Popularity Score (0 - 7.5)
  const priceScore = mapToCurve(
    effectiveUsd,
    ENGINE_FACTORS.priceCurve,
    1 + ENGINE_FACTORS.favorPrice
  );

  const rank =
    card.edhrec_rank && card.edhrec_rank > 0
      ? Math.min(27000, card.edhrec_rank)
      : 27000;
  const invertedRank = ENGINE_FACTORS.popCurve[10] - rank;
  const popularityScore = mapToCurve(
    invertedRank,
    ENGINE_FACTORS.popCurve,
    1 - ENGINE_FACTORS.favorPrice
  );

  let rawImpact = priceScore + popularityScore;

  // 3. Impact & Commander Multipliers + Land 0.6x factor
  if (override?.impact !== undefined) {
    rawImpact = rawImpact * override.impact;
    tags.push({
      label: `Impact ×${override.impact}`,
      detail: 'Hardcoded MLD impact-multiplikator i motoren',
      tone: 'rose',
    });
  }

  if (isCommander && override?.commanderImpact !== undefined) {
    rawImpact = rawImpact * override.commanderImpact;
    tags.push({
      label: `Commander ×${override.commanderImpact}`,
      detail: 'Top-tier commander multiplikator (Dec 2026 live-værdi)',
      tone: 'purple',
    });
  }

  if (isLand) {
    rawImpact = rawImpact * ENGINE_FACTORS.land;
    tags.push({
      label: 'Land ×0.6',
      detail: 'Lande vægtes med 0.6× i rå impact',
      tone: 'emerald',
    });
  }

  // 4. Effective CMC & Mana Efficiency Factor (0.65 - 1.10)
  const originalCmc = Number(card.cmc) || 0;
  let effectiveCmc = isLand ? 0 : originalCmc;

  if (!isLand && override?.cmc !== undefined) {
    effectiveCmc = override.cmc;
    tags.push({
      label: `Effektiv CMC ${originalCmc} → ${effectiveCmc}`,
      detail:
        effectiveCmc < originalCmc
          ? 'Gratis/rabatteret kast hæver kortets mana-effektivitet'
          : 'Overload/X-cost vurderes efter sin reelle spilmæssige mana-pris',
      tone: effectiveCmc < originalCmc ? 'cyan' : 'slate',
    });
  }

  let efficiencyMultiplier = 1.0;
  if (config.includeEfficiency && !isLand) {
    const clampedCmc = Math.max(
      ENGINE_FACTORS.cmcFloor,
      Math.min(ENGINE_FACTORS.cmcCeiling, effectiveCmc)
    );
    const effRaw =
      (ENGINE_FACTORS.cmcCeiling - clampedCmc) /
      (ENGINE_FACTORS.cmcCeiling - ENGINE_FACTORS.cmcFloor);
    efficiencyMultiplier = 0.65 + 0.45 * effRaw;
  }

  // 5. Live Dec 2026 Classifiers: Game Changers, Permanent Fast Mana, Tax-MLD, Extra Turn Chaining, Tutors
  const oracle = (card.oracle_text || '').toLowerCase();

  const gameChangerCategory =
    GAME_CHANGER_CATEGORIES[lowerName] || GAME_CHANGER_CATEGORIES[frontName];
  const isPermanentFastMana = gameChangerCategory === 'fastmana';
  const isGameChanger = Boolean(card.game_changer) || Boolean(gameChangerCategory);

  const isSpellTaxMld =
    !MLD_WHITELIST.has(lowerName) && SPELL_TAX_ONLY_REGEX.test(oracle);
  const isMld =
    !MLD_WHITELIST.has(lowerName) &&
    (MASS_LAND_DENIAL_LIST.has(lowerName) ||
      MASS_LAND_DENIAL_LIST.has(frontName) ||
      MLD_AND_TAX_REGEX.test(oracle));

  const isRecurringExtraTurn =
    RECURRING_EXTRA_TURNS_LIST.has(lowerName) ||
    RECURRING_EXTRA_TURNS_LIST.has(frontName);
  const isExtraTurn =
    isRecurringExtraTurn ||
    RESTRICTED_EXTRA_TURNS_LIST.has(lowerName) ||
    RESTRICTED_EXTRA_TURNS_LIST.has(frontName) ||
    EXTRA_TURN_REGEX.test(oracle);

  const canCopySorcery = SPELL_COPY_CHAIN_REGEX.test(oracle);
  const canRecurSorcery = GRAVEYARD_RECUR_CHAIN_REGEX.test(oracle);

  const isLandTutorOnly =
    isLand ||
    /search your library for a (basic |plains|island|swamp|mountain|forest)/i.test(
      oracle
    );
  const isTutor = !isLandTutorOnly && TUTOR_REGEX.test(oracle);

  const is5cProducer = Boolean(
    override?.producer && override.producer.length >= 5
  );

  let bonusPoints = 0;

  if (is5cProducer && config.includeOverrides) {
    bonusPoints += config.fetchProducerBonus;
    tags.push({
      label: '5-Farvet Fixing',
      detail: `Motoren tæller dette fetch-land som kilde til alle 5 farver (+${config.fetchProducerBonus} pt)`,
      tone: 'emerald',
    });
  }

  if (config.includeBracketTax) {
    if (isPermanentFastMana) {
      bonusPoints += config.permanentFastManaTax;
      tags.push({
        label: '⚡ Permanent Fast Mana',
        detail: `Dec 2026 Game Changer-kategori: 0 tilladt i Bracket 1–3! (+${config.permanentFastManaTax} pt)`,
        tone: 'rose',
      });
    } else if (isGameChanger) {
      bonusPoints += config.gameChangerTax;
      const catLabel = gameChangerCategory
        ? ` (${gameChangerCategory})`
        : '';
      tags.push({
        label: `🏆 Game Changer${catLabel}`,
        detail: `Officielt WotC Game Changer-kort (+${config.gameChangerTax} pt)`,
        tone: 'gold',
      });
    }

    if (isMld) {
      bonusPoints += config.mldExtraTurnTax;
      tags.push({
        label: isSpellTaxMld ? '🔒 Stax Tax (MLD)' : '💥 Mass Land Denial',
        detail: isSpellTaxMld
          ? `EDHPowerLevel klassificerer spell-tax effekter som MLD (+${config.mldExtraTurnTax} pt)`
          : `Lande-lås / MLD — kun tilladt i Bracket 5! (+${config.mldExtraTurnTax} pt)`,
        tone: 'rose',
      });
    }

    if (isExtraTurn) {
      bonusPoints += config.mldExtraTurnTax;
      tags.push({
        label: isRecurringExtraTurn ? '⏳ Extra Turn (Chaining-risiko)' : '⏳ Extra Turn',
        detail: isRecurringExtraTurn
          ? `Exiler ikke sig selv — kan loopes med graveyard recursion! (+${config.mldExtraTurnTax} pt)`
          : `Ekstra tur detekteret af motoren (+${config.mldExtraTurnTax} pt)`,
        tone: 'purple',
      });
    }

    if (isTutor && !isGameChanger) {
      bonusPoints += config.tutorTax;
      tags.push({
        label: '🔎 Tutor',
        detail: `Biblioteks-søgning øger konsistens (+${config.tutorTax} pt)`,
        tone: 'cyan',
      });
    }
  } else {
    if (isPermanentFastMana) {
      tags.push({
        label: '⚡ Permanent Fast Mana',
        detail: 'Dec 2026 Game Changer: 0 tilladt i Bracket 1–3',
        tone: 'rose',
      });
    } else if (isGameChanger) {
      tags.push({
        label: '🏆 Game Changer',
        detail: 'Officielt WotC Game Changer-kort',
        tone: 'gold',
      });
    }
    if (isMld) {
      tags.push({
        label: isSpellTaxMld ? '🔒 Stax Tax (MLD)' : '💥 Mass Land Denial',
        detail: 'MLD / Tax detekteret af motoren',
        tone: 'rose',
      });
    }
    if (isExtraTurn) {
      tags.push({
        label: '⏳ Extra Turn',
        detail: 'Ekstra tur detekteret af motoren',
        tone: 'purple',
      });
    }
    if (isTutor) {
      tags.push({
        label: '🔎 Tutor',
        detail: 'Tutor detekteret af motoren',
        tone: 'cyan',
      });
    }
  }

  const rawPoints = rawImpact * efficiencyMultiplier + bonusPoints;
  const points = Math.round(rawPoints * 10) / 10;

  return {
    points,
    rawImpact: Math.round(rawImpact * 100) / 100,
    priceScore: Math.round(priceScore * 100) / 100,
    popularityScore: Math.round(popularityScore * 100) / 100,
    effectiveUsd: Math.round(effectiveUsd * 100) / 100,
    lowestUsd: Math.round(lowestUsd * 100) / 100,
    originalCmc,
    effectiveCmc,
    efficiencyMultiplier: Math.round(efficiencyMultiplier * 1000) / 1000,
    bonusPoints: Math.round(bonusPoints * 10) / 10,
    tags,
    isBasicLand,
    isLand,
    isGameChanger,
    isPermanentFastMana,
    gameChangerCategory,
    isMld,
    isSpellTaxMld,
    isExtraTurn,
    isRecurringExtraTurn,
    canCopySorcery,
    canRecurSorcery,
    isTutor,
    is5cProducer,
  };
}

export interface FullDeckEngineSummary {
  powerLevel: number;
  score: number;
  totalImpact: number;
  efficiency: number;
  avgCmc: number;
  totalManaValue: number;
  tippingPoint: number;
  gameChangerCount: number;
  permanentFastManaCount: number;
}

export function evaluateFullDeck(
  entries: { card: EngineCardInput; count: number; isCommander?: boolean }[],
  config: EngineConfig = DEFAULT_ENGINE_CONFIG
): FullDeckEngineSummary {
  if (entries.length === 0) {
    return {
      powerLevel: 1,
      score: 0,
      totalImpact: 0,
      efficiency: 0,
      totalManaValue: 0,
      avgCmc: 0,
      tippingPoint: 0,
      gameChangerCount: 0,
      permanentFastManaCount: 0,
    };
  }

  let totalImpact = 0;
  let nonLandImpact = 0;
  let nonLandCmcSum = 0;
  let nonLandCount = 0;
  let gameChangerCount = 0;
  let permanentFastManaCount = 0;
  const cmcBuckets: Record<number, number> = {};

  for (const { card, count, isCommander } of entries) {
    if (count <= 0) continue;
    const v = evaluateCardValue(card, config, isCommander);
    const unitImpact = v.isBasicLand ? 2 : v.rawImpact;
    const stackImpact = unitImpact * count;
    totalImpact += stackImpact;

    if (v.isGameChanger) gameChangerCount += count;
    if (v.isPermanentFastMana) permanentFastManaCount += count;

    if (!v.isLand) {
      nonLandImpact += stackImpact;
      nonLandCmcSum += v.effectiveCmc * count;
      nonLandCount += count;
      const cmcKey = Math.max(0, Math.round(v.effectiveCmc));
      cmcBuckets[cmcKey] = (cmcBuckets[cmcKey] || 0) + stackImpact;
    }
  }

  const avgCmc = nonLandCount > 0 ? Number((nonLandCmcSum / nonLandCount).toFixed(2)) : 0;

  const targetImpact = nonLandImpact * 0.65;
  const sortedCmcs = Object.keys(cmcBuckets)
    .map(Number)
    .sort((a, b) => a - b);
  let acc = 0;
  let tippingPoint = 0;
  for (const cmc of sortedCmcs) {
    acc += cmcBuckets[cmc];
    if (acc >= targetImpact) {
      tippingPoint = cmc;
      break;
    }
  }

  const midpoint = (avgCmc + tippingPoint) / 2;
  const clampedQ = Math.max(
    ENGINE_FACTORS.cmcFloor,
    Math.min(ENGINE_FACTORS.cmcCeiling, midpoint)
  );
  const effRaw =
    (ENGINE_FACTORS.cmcCeiling - clampedQ) /
    (ENGINE_FACTORS.cmcCeiling - ENGINE_FACTORS.cmcFloor);
  const effFactor = 0.65 + 0.45 * effRaw;
  const score = totalImpact * effFactor;
  const powerLevel = Math.min(10, Math.max(1, mapToCurve(score, ENGINE_FACTORS.powerCurve)));

  return {
    powerLevel: Math.round(powerLevel * 100) / 100,
    score: Math.round(score * 10) / 10,
    totalImpact: Math.round(totalImpact * 10) / 10,
    efficiency: Math.round(effRaw * 1000) / 100,
    avgCmc,
    totalManaValue: Math.round(nonLandCmcSum),
    tippingPoint,
    gameChangerCount,
    permanentFastManaCount,
  };
}
