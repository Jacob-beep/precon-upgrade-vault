import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Plus,
  Minus,
  Trash2,
  Share2,
  Copy,
  Check,
  RotateCcw,
  Save,
  FolderOpen,
  Download,
  Upload,
  FilePlus2,
  UserCheck,
  LogOut,
  Cloud,
  LayoutGrid,
  List,
  Settings,
  ShieldCheck,
  Printer,
  PieChart,
  X,
  ArrowRight,
  ExternalLink,
} from 'lucide-react';
import {
  CardValuationBreakdown,
  DEFAULT_ENGINE_CONFIG,
  EngineCardInput,
  EngineConfig,
  evaluateCardValue,
  evaluateFullDeck,
} from './engine/cardValueEngine';
import {
  fetchArchidektDeck,
  getCachedCard,
  ParsedDeckEntry,
  parseDecklistText,
  resolveCardsByNames,
  searchScryfallCards,
} from './services/scryfallClient';
import {
  DetectedTwoCardCombo,
  detectTwoCardCombos,
} from './services/comboDetector';
import {
  clearSession,
  deleteCloudDeck,
  fetchCloudDecks,
  getEnvOrSavedCloudConfig,
  getSavedSession,
  loginOrRegisterPlayer,
  saveCloudConfig,
  SUPABASE_SETUP_SQL,
  upsertCloudDeck,
  UserSession,
} from './services/cloudSyncService';
import {
  fetchTokensForCards,
  getHighResScryfallPng,
  openHighResProxyPrintWindow,
} from './services/proxyPrintService';
import {
  CommanderEdhrecOverview,
  CommanderThemeTag,
  fetchCommanderThemesAndSynergy,
  fetchEdhrecThemeCardNames,
} from './services/edhrecService';
import { buildDeepUpgradeAnalysis } from './services/deepDeckAnalysis';

interface PreconDefinition {
  id: string;
  name: string;
  set: string;
  date: string;
  commanders: string[];
  cards: { count: number; name: string }[];
}

interface CartItem {
  card: EngineCardInput;
  count: number;
}

interface SavedDeckBuild {
  id: string;
  name: string;
  player?: string;
  updatedAt: string;
  budgetLimit: number;
  maxSwapsLimit: number;
  selectedPreconTitle: string;
  selectedPreconSet: string;
  basePreconEntries: ParsedDeckEntry[];
  cart: CartItem[];
  cuts: Record<string, number>;
  engineConfig: EngineConfig;
  pointsUsedSnapshot: number;
}

const BUDGET_PRESETS = [
  { label: 'Stramt (35 pt)', value: 35, desc: '~2 bomber eller 8–12 synergi-kort' },
  { label: 'Standard (60 pt)', value: 60, desc: '~3 bomber eller 12–18 upgrades' },
  { label: 'Generøst (100 pt)', value: 100, desc: '~4–5 bomber eller 25–30 upgrades' },
  { label: 'Stort (150 pt)', value: 150, desc: 'Tungt opgraderet precon' },
];

const QUICK_SEARCH_PRESETS = [
  { label: 'Mana Rocks', query: '"Sol Ring" OR "Arcane Signet" OR "Fellwar Stone" OR "Talisman of"' },
  { label: 'Removal', query: '"Swords to Plowshares" OR "Path to Exile" OR "Beast Within" OR "Chaos Warp" OR "Infernal Grasp" OR "Counterspell"' },
  { label: 'Ramp', query: '"Nature\'s Lore" OR "Three Visits" OR "Farseek" OR "Cultivate" OR "Kodama\'s Reach" OR "Birds of Paradise"' },
  { label: 'Lande', query: '"Command Tower" OR "Exotic Orchard" OR "Fabled Passage" OR "Flooded Strand" OR "Misty Rainforest" OR "Hallowed Fountain"' },
  { label: 'Budget (<$2)', query: 'usd<2 edhrec<1500 -t:basic' },
  { label: 'Game Changers', query: 'is:gamechanger' },
];

const STORAGE_KEY = 'precon_upgrade_vault_state_v2';
const SAVED_BUILDS_KEY = 'precon_upgrade_vault_saved_builds_v1';

function stripStalePointsSuffix(title: string): string {
  return (title || '')
    .replace(/\s*\(\d+(?:\.\d+)?\s*\/\s*\d+\s*pt\)/gi, '')
    .trim();
}

function sameCardName(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const na = a.toLowerCase().trim();
  const nb = b.toLowerCase().trim();
  if (na === nb) return true;
  return na.split(' // ')[0].trim() === nb.split(' // ')[0].trim();
}

function getCommanderArtUrl(name?: string): string | null {
  if (!name) return null;
  const clean = name.split(' // ')[0].trim();
  if (!clean) return null;
  return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(
    clean
  )}&format=image&version=art_crop`;
}

function getBuildCommanderName(b: SavedDeckBuild): string | undefined {
  const cmd = (b.basePreconEntries || []).find((e) => e.isCommander);
  return cmd?.name;
}

function buildPreconStrategySummary(
  precon: PreconDefinition,
  resolved: Map<string, EngineCardInput>
) {
  let lands = 0;
  let creatures = 0;
  let instants = 0;
  let sorceries = 0;
  let artifacts = 0;
  let enchantments = 0;
  let planeswalkers = 0;
  let cmcSum = 0;
  let cmcCount = 0;

  let rampSignals = 0;
  let drawSignals = 0;
  let removalSignals = 0;
  let graveyardSignals = 0;
  let tokenSignals = 0;
  let counterSignals = 0;
  let burnSignals = 0;

  for (const entry of precon.cards) {
    const c =
      resolved.get(entry.name.toLowerCase()) || getCachedCard(entry.name);
    if (!c) continue;
    const tl = (c.type_line || '').toLowerCase();
    const ot = (c.oracle_text || '').toLowerCase();

    if (tl.includes('land')) lands += entry.count;
    else {
      cmcSum += (c.cmc || 0) * entry.count;
      cmcCount += entry.count;
      if (tl.includes('creature')) creatures += entry.count;
      else if (tl.includes('instant')) instants += entry.count;
      else if (tl.includes('sorcery')) sorceries += entry.count;
      else if (tl.includes('artifact')) artifacts += entry.count;
      else if (tl.includes('enchantment')) enchantments += entry.count;
      else if (tl.includes('planeswalker')) planeswalkers += entry.count;
    }

    if (ot.includes('add {') || ot.includes('search your library for a') && ot.includes('land')) {
      if (!tl.includes('land')) rampSignals += entry.count;
    }
    if (ot.includes('draw a card') || ot.includes('draw two') || ot.includes('draw x') || ot.includes('draw cards')) {
      drawSignals += entry.count;
    }
    if (ot.includes('destroy target') || ot.includes('exile target') || ot.includes('counter target') || ot.includes('destroy all')) {
      removalSignals += entry.count;
    }
    if (ot.includes('graveyard') || ot.includes('return target') && ot.includes('from your graveyard')) {
      graveyardSignals += entry.count;
    }
    if (ot.includes('create a') || ot.includes('token')) {
      tokenSignals += entry.count;
    }
    if (ot.includes('+1/+1 counter')) {
      counterSignals += entry.count;
    }
    if (ot.includes('deals') && ot.includes('damage')) {
      burnSignals += entry.count;
    }
  }

  const avgCmc = cmcCount > 0 ? cmcSum / cmcCount : 0;
  const spells = instants + sorceries;
  const nonCreaturePerms = artifacts + enchantments + planeswalkers;

  const themes: string[] = [];
  if (creatures >= 28) themes.push('tungt creature-fokus');
  if (artifacts >= 14) themes.push('artifact-synergi');
  if (enchantments >= 12) themes.push('enchantment-synergi');
  if (spells >= 18) themes.push('spell-slinging / interaktion');
  if (tokenSignals >= 10) themes.push('token-produktion');
  if (graveyardSignals >= 10) themes.push('graveyard-value');
  if (counterSignals >= 8) themes.push('+1/+1 counters');
  if (burnSignals >= 8) themes.push('direkte skade / aggression');

  const summary =
    cmcCount === 0
      ? `Indlæser kortdata for at beregne en fuld analyse af "${precon.name}"...`
      : `Et ${precon.set}-deck ledet af ${precon.commanders.join(' & ') || 'din commander'} med en gennemsnitlig mana-pris på ${avgCmc.toFixed(2)} og ${lands} lands. Decket læner sig primært op ad ${
          themes.length > 0 ? themes.slice(0, 3).join(', ') : 'en balanceret midrange-spillestil'
        }.`;

  const directions: { title: string; detail: string }[] = [];

  if (avgCmc >= 3.4) {
    directions.push({
      title: 'Hurtigere start & lavere mana-kurve',
      detail: 'Skær de tungeste top-end kort fra og gå mod mere tempo, billigere ramp og et mere ensartet tidligt spil.',
    });
  }
  if (rampSignals < 9) {
    directions.push({
      title: 'Stærkere mana-base & acceleration',
      detail: 'Fokusér på at stabilisere farverne og få commander hurtigere på bordet i de første ture.',
    });
  }
  if (removalSignals < 9) {
    directions.push({
      title: 'Mere interaktion & kontrol',
      detail: 'Giv decket flere svar på modstandernes trusler og board wipes, så du kan styre tempoet ved bordet.',
    });
  }
  if (drawSignals < 9) {
    directions.push({
      title: 'Bedre korttræk & value-motor',
      detail: 'Byg en mere driftssikker motor, der holder hånden fuld og forhindrer decket i at løbe tør for gas.',
    });
  }
  if (tokenSignals >= 10 || creatures >= 30) {
    directions.push({
      title: 'Go-wide / aggressiv board-kontrol',
      detail: 'Skru op for antallet af trusler på bordet og find klare finishers, der kan afgøre spillet hurtigt.',
    });
  }
  if (graveyardSignals >= 10) {
    directions.push({
      title: 'Rekursion & graveyard-engine',
      detail: 'Udnyt gravpladsen som en ekstra hånd, så modstandernes removal ikke stopper din plan.',
    });
  }
  if (spells >= 18) {
    directions.push({
      title: 'Spell-tempo & reaktivt spil',
      detail: 'Hold mana åben i modstandernes ture og straf deres spil, før du selv lukker kampen.',
    });
  }
  if (directions.length < 3) {
    directions.push({
      title: 'Skarpere fokus omkring commander',
      detail: 'Fjern de spredte side-temaer fra preconen og ret alle kort mod én tydelig spilplan.',
    });
  }

  return {
    loaded: cmcCount > 0,
    lands,
    creatures,
    spells,
    nonCreaturePerms,
    avgCmc,
    summary,
    directions: directions.slice(0, 4),
  };
}

export default function App() {
  // Always start calmly at Step 1 ("1. Vælg Deck"), unless opening a shared link!
  const [step, setStep] = useState<'decks' | 'build' | 'full'>('decks');

  // Track if we are strictly VIEWING a friend's league deck (read-only!)
  const [viewingFriendOwner, setViewingFriendOwner] = useState<string | null>(null);

  // Saved Decks & Player Login
  const [savedBuilds, setSavedBuilds] = useState<SavedDeckBuild[]>([]);
  const [leagueBuilds, setLeagueBuilds] = useState<SavedDeckBuild[]>([]);
  const [activeBuildId, setActiveBuildId] = useState<string | null>(null);
  const [saveModalName, setSaveModalName] = useState<string>('');
  const [savePlayerName, setSavePlayerName] = useState<string>('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [userSession, setUserSession] = useState<UserSession | null>(() =>
    getSavedSession()
  );
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginUsernameInput, setLoginUsernameInput] = useState('');
  const [loginPinInput, setLoginPinInput] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Quiet Settings / Tools Modal (hides Auto-Scan, Engine Sliders & Cloud SQL out of daily view!)
  const [showToolsModal, setShowToolsModal] = useState(false);
  const [toolsTab, setToolsTab] = useState<'rules' | 'autoscan' | 'backup'>('rules');
  const [cloudUrlInput, setCloudUrlInput] = useState(
    () => getEnvOrSavedCloudConfig()?.supabaseUrl || ''
  );
  const [cloudKeyInput, setCloudKeyInput] = useState(
    () => getEnvOrSavedCloudConfig()?.supabaseAnonKey || ''
  );

  // Precons Catalog & Custom Import on Step 1
  const [precons, setPrecons] = useState<PreconDefinition[]>([]);
  const [preconSearch, setPreconSearch] = useState('');
  const [showCustomImportOnStep1, setShowCustomImportOnStep1] = useState(false);
  const [customPreconInput, setCustomPreconInput] = useState('');
  const [customPreconUrl, setCustomPreconUrl] = useState('');

  // Active Deck State
  const [selectedPreconTitle, setSelectedPreconTitle] = useState<string>(
    'Ingen precon valgt endnu'
  );
  const [selectedPreconSet, setSelectedPreconSet] = useState<string>('0 pt base');
  const [basePreconEntries, setBasePreconEntries] = useState<ParsedDeckEntry[]>([]);
  const [budgetLimit, setBudgetLimit] = useState<number>(60);
  const [maxSwapsLimit, setMaxSwapsLimit] = useState<number>(0);
  const [engineConfig, setEngineConfig] = useState<EngineConfig>(DEFAULT_ENGINE_CONFIG);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [cuts, setCuts] = useState<Record<string, number>>({});

  const [shopError, setShopError] = useState<string | null>(null);
  const [filterByCommanderColors, setFilterByCommanderColors] = useState(true);
  const [inspectedCard, setInspectedCard] = useState<EngineCardInput | null>(null);
  const [showBackFaceInModal, setShowBackFaceInModal] = useState(false);
  const [showCutCardsPanel, setShowCutCardsPanel] = useState(false);

  // Live 2-Card Combos
  const [detectedCombos, setDetectedCombos] = useState<{
    newUpgradeCombos: DetectedTwoCardCombo[];
    preconNativeCombos: DetectedTwoCardCombo[];
  }>({ newUpgradeCombos: [], preconNativeCombos: [] });

  // Auto-Diff state (inside Tools modal)
  const [upgradedInput, setUpgradedInput] = useState('');
  const [upgradedArchidektUrl, setUpgradedArchidektUrl] = useState('');
  const [isRunningDiff, setIsRunningDiff] = useState(false);
  const [diffMessage, setDiffMessage] = useState<string | null>(null);

  // Step 3: Finished Deck, Stats & High-Res Proxy Print
  const [resolvedPreconCards, setResolvedPreconCards] = useState<
    Map<string, EngineCardInput>
  >(new Map());
  const [fullDeckScope, setFullDeckScope] = useState<'all' | 'upgrades'>('all');
  const [fullDeckViewMode, setFullDeckViewMode] = useState<'categories' | 'gallery'>(
    'categories'
  );
  const [showStatsPanel, setShowStatsPanel] = useState(true);
  const [showDeckCheckPanel, setShowDeckCheckPanel] = useState(false);
  const [previewPrecon, setPreviewPrecon] = useState<PreconDefinition | null>(
    null
  );
  const [previewPreconCards, setPreviewPreconCards] = useState<
    Map<string, EngineCardInput>
  >(new Map());
  const [isLoadingPreviewPrecon, setIsLoadingPreviewPrecon] = useState(false);
  const [fullDeckSort, setFullDeckSort] = useState<
    'new' | 'points' | 'cmc' | 'name'
  >('new');
  const [fullDeckGroup, setFullDeckGroup] = useState<
    'none' | 'type' | 'cmc' | 'origin'
  >('type');
  const [inlineSearchQuery, setInlineSearchQuery] = useState('');
  const [inlineSearchResults, setInlineSearchResults] = useState<EngineCardInput[]>([]);
  const [inlineSearchLabel, setInlineSearchLabel] = useState<string | null>(null);
  const [isInlineSearching, setIsInlineSearching] = useState(false);
  const [commanderEdhrec, setCommanderEdhrec] =
    useState<CommanderEdhrecOverview | null>(null);
  const [previewEdhrec, setPreviewEdhrec] =
    useState<CommanderEdhrecOverview | null>(null);
  const [pendingApprovalNames, setPendingApprovalNames] = useState<Set<string>>(
    () => new Set()
  );
  const [fullDeckLoadProgress, setFullDeckLoadProgress] = useState<{
    loaded: number;
    total: number;
  } | null>(null);
  const [isPreparingProxies, setIsPreparingProxies] = useState(false);
  const [copiedType, setCopiedType] = useState<
    'upgrades' | 'full100' | 'share' | null
  >(null);

  function notify(msg: string) {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2800);
  }

  // Scoped Saved Builds key per user
  const activeBuildsStorageKey = userSession
    ? `${SAVED_BUILDS_KEY}_${userSession.username.toLowerCase()}`
    : SAVED_BUILDS_KEY;

  useEffect(() => {
    try {
      const rawBuilds = localStorage.getItem(activeBuildsStorageKey);
      if (rawBuilds) {
        const parsed = JSON.parse(rawBuilds);
        if (Array.isArray(parsed)) setSavedBuilds(parsed);
      } else {
        setSavedBuilds([]);
      }
    } catch {
      setSavedBuilds([]);
    }

    if (userSession) {
      setSavePlayerName(userSession.username);
      fetchCloudDecks(userSession).then(async (cloudRes) => {
        if (cloudRes) {
          setLeagueBuilds(cloudRes.leagueDecks);
          const cloudIds = new Set(cloudRes.myDecks.map((d: any) => d.id));
          let localList: SavedDeckBuild[] = [];
          try {
            const rawLocal = localStorage.getItem(activeBuildsStorageKey);
            const rawAnon = localStorage.getItem(SAVED_BUILDS_KEY);
            const a = rawLocal ? JSON.parse(rawLocal) : [];
            const b = rawAnon ? JSON.parse(rawAnon) : [];
            localList = [
              ...(Array.isArray(a) ? a : []),
              ...(Array.isArray(b) ? b : []),
            ];
          } catch {
            // ignore
          }
          const unsynced = localList.filter(
            (d) =>
              d &&
              d.id &&
              !cloudIds.has(d.id) &&
              (!d.player ||
                d.player.toLowerCase() === userSession.username.toLowerCase())
          );
          for (const d of unsynced) {
            await upsertCloudDeck(
              userSession,
              { ...d, player: userSession.username },
              true
            );
          }
          const mergedMyDecks = [
            ...cloudRes.myDecks,
            ...unsynced.map((d) => ({ ...d, player: userSession.username })),
          ];
          setSavedBuilds(mergedMyDecks);
          localStorage.setItem(
            activeBuildsStorageKey,
            JSON.stringify(mergedMyDecks)
          );
        }
      });
    } else {
      fetchCloudDecks({ username: '__guest__', pinHash: '' }).then((cloudRes) => {
        if (cloudRes) setLeagueBuilds(cloudRes.leagueDecks);
      });
    }
  }, [activeBuildsStorageKey, userSession]);

  function persistBuilds(nextBuilds: SavedDeckBuild[]) {
    setSavedBuilds(nextBuilds);
    try {
      localStorage.setItem(activeBuildsStorageKey, JSON.stringify(nextBuilds));
    } catch {
      // ignore
    }
  }

  // Initial load of Precons + URL Share / localStorage restore
  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}precons.json`)
      .then((r) => r.json())
      .then((data: PreconDefinition[]) => setPrecons(data))
      .catch(() => console.warn('Kunne ikke indlæse precons.json'));

    const params = new URLSearchParams(window.location.search);
    const shared = params.get('share');
    if (shared) {
      try {
        const decoded = JSON.parse(decodeURIComponent(atob(shared)));
        if (decoded.budget) setBudgetLimit(Number(decoded.budget));
        if (decoded.buildName) setSaveModalName(String(decoded.buildName));
        if (decoded.player) setSavePlayerName(String(decoded.player));
        if (decoded.title) {
          setSelectedPreconTitle(decoded.title);
          fetch(`${import.meta.env.BASE_URL}precons.json`)
            .then((r) => r.json())
            .then((allP: PreconDefinition[]) => {
              const matched = allP.find(
                (p) =>
                  p.name.toLowerCase() === String(decoded.title).toLowerCase()
              );
              if (matched) {
                const merged = new Map<string, ParsedDeckEntry>();
                for (const name of matched.commanders) {
                  merged.set(name.toLowerCase(), {
                    name,
                    count: 1,
                    isCommander: true,
                  });
                }
                for (const c of matched.cards) {
                  const k = c.name.toLowerCase();
                  const prev = merged.get(k);
                  if (prev) prev.count += c.count;
                  else
                    merged.set(k, {
                      name: c.name,
                      count: c.count,
                      isCommander: false,
                    });
                }
                setBasePreconEntries(Array.from(merged.values()));
                setSelectedPreconSet(
                  `${matched.set} (${matched.date.slice(0, 4)})`
                );
              }
            })
            .catch(() => {});
        }
        if (decoded.cuts && typeof decoded.cuts === 'object') {
          setCuts(decoded.cuts);
        }
        if (Array.isArray(decoded.upgrades) && decoded.upgrades.length > 0) {
          const names = decoded.upgrades.map((u: any) => u[1]);
          resolveCardsByNames(names).then((map) => {
            const loadedCart: CartItem[] = [];
            for (const [cnt, name] of decoded.upgrades) {
              const found =
                map.get(String(name).toLowerCase()) || getCachedCard(name);
              if (found) loadedCart.push({ card: found, count: Number(cnt) || 1 });
            }
            setCart(loadedCart);
            setStep('full');
          });
        } else {
          setStep('full');
        }
        return;
      } catch {
        // ignore invalid share hash
      }
    }

    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        // Auto-purge stale "(Kopi fra ...)" draft left over in localStorage from viewing a friend's deck earlier!
        if (
          !parsed.activeBuildId &&
          typeof parsed.saveModalName === 'string' &&
          parsed.saveModalName.includes('(Kopi fra ')
        ) {
          localStorage.removeItem(STORAGE_KEY);
        } else {
          if (parsed.budgetLimit) setBudgetLimit(parsed.budgetLimit);
          if (typeof parsed.maxSwapsLimit === 'number')
            setMaxSwapsLimit(parsed.maxSwapsLimit);
          if (parsed.selectedPreconTitle)
            setSelectedPreconTitle(parsed.selectedPreconTitle);
          if (parsed.selectedPreconSet)
            setSelectedPreconSet(parsed.selectedPreconSet);
          if (Array.isArray(parsed.basePreconEntries))
            setBasePreconEntries(parsed.basePreconEntries);
          if (Array.isArray(parsed.cart)) setCart(parsed.cart);
          if (parsed.cuts) setCuts(parsed.cuts);
          if (parsed.engineConfig)
            setEngineConfig({ ...DEFAULT_ENGINE_CONFIG, ...parsed.engineConfig });
          if (parsed.activeBuildId) setActiveBuildId(parsed.activeBuildId);
          if (parsed.saveModalName)
            setSaveModalName(stripStalePointsSuffix(parsed.saveModalName));
          if (parsed.savePlayerName) setSavePlayerName(parsed.savePlayerName);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  // Persist working state (NEVER persist a friend's read-only deck as our own working session!)
  useEffect(() => {
    if (viewingFriendOwner) return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          budgetLimit,
          maxSwapsLimit,
          selectedPreconTitle,
          selectedPreconSet,
          basePreconEntries,
          cart,
          cuts,
          engineConfig,
          activeBuildId,
          saveModalName,
          savePlayerName,
        })
      );
    } catch {
      // ignore
    }
  }, [
    viewingFriendOwner,
    budgetLimit,
    maxSwapsLimit,
    selectedPreconTitle,
    selectedPreconSet,
    basePreconEntries,
    cart,
    cuts,
    engineConfig,
    activeBuildId,
    saveModalName,
    savePlayerName,
  ]);

  // Automatically load official EDHREC themes + synergy cards for the active deck's commander(s)
  useEffect(() => {
    const cmdNames = basePreconEntries
      .filter((e) => e.isCommander)
      .map((e) => e.name);
    if (cmdNames.length === 0) {
      setCommanderEdhrec(null);
      return;
    }
    let cancelled = false;
    const resolvedList = basePreconEntries.map((e) => ({
      count: e.count,
      card:
        resolvedPreconCards.get(e.name.toLowerCase()) || getCachedCard(e.name),
    }));
    fetchCommanderThemesAndSynergy(
      cmdNames,
      basePreconEntries.map((e) => e.name),
      resolvedList
    ).then((res) => {
      if (!cancelled) setCommanderEdhrec(res);
    });
    return () => {
      cancelled = true;
    };
  }, [basePreconEntries, resolvedPreconCards]);

  // Instant client-side 2-card combo check
  useEffect(() => {
    if (cart.length === 0) {
      setDetectedCombos({ newUpgradeCombos: [], preconNativeCombos: [] });
      return;
    }
    detectTwoCardCombos(
      basePreconEntries,
      cuts,
      cart.map((c) => ({ name: c.card.name, count: c.count }))
    ).then(setDetectedCombos);
  }, [cart, basePreconEntries, cuts]);

  // Resolve full 100-card metadata automatically when user visits Step 2 or Step 3
  useEffect(() => {
    if ((step !== 'full' && step !== 'build') || basePreconEntries.length === 0) return;
    const missingNames = basePreconEntries
      .map((e) => e.name)
      .filter(
        (name) =>
          !resolvedPreconCards.has(name.toLowerCase()) && !getCachedCard(name)
      );

    if (missingNames.length === 0) return;

    let cancelled = false;
    resolveCardsByNames(missingNames, (loaded, total) => {
      if (!cancelled) setFullDeckLoadProgress({ loaded, total });
    }).then((map) => {
      if (!cancelled) {
        setResolvedPreconCards((prev) => {
          const merged = new Map(prev);
          map.forEach((v, k) => merged.set(k, v));
          return merged;
        });
        setFullDeckLoadProgress(null);
      }
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, basePreconEntries]);

  // Derived Maps & Totals
  const preconCountMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const entry of basePreconEntries) {
      const key = entry.name.toLowerCase();
      m.set(key, (m.get(key) || 0) + entry.count);
      const front = key.split(' // ')[0].trim();
      if (front !== key) m.set(front, (m.get(front) || 0) + entry.count);
    }
    return m;
  }, [basePreconEntries]);

  const commanderColorIdentity = useMemo(() => {
    const cmdEntries = basePreconEntries.filter((e) => e.isCommander);
    const colors = new Set<string>();
    for (const cmd of cmdEntries) {
      const cached =
        resolvedPreconCards.get(cmd.name.toLowerCase()) ||
        getCachedCard(cmd.name);
      if (cached?.color_identity) {
        cached.color_identity.forEach((c) => colors.add(c));
      }
    }
    return Array.from(colors);
  }, [basePreconEntries, resolvedPreconCards]);

  const evaluatedCart = useMemo(() => {
    return cart
      .map((item) => {
        const valuation = evaluateCardValue(item.card, engineConfig, false);
        return {
          ...item,
          valuation,
          linePoints: Math.round(valuation.points * item.count * 10) / 10,
        };
      })
      .sort((a, b) => b.valuation.points - a.valuation.points);
  }, [cart, engineConfig]);

  const newComboSurcharge = useMemo(() => {
    if (!engineConfig.includeBracketTax || engineConfig.twoCardComboTax <= 0)
      return 0;
    return (
      Math.round(
        detectedCombos.newUpgradeCombos.length *
          engineConfig.twoCardComboTax *
          10
      ) / 10
    );
  }, [detectedCombos.newUpgradeCombos.length, engineConfig]);

  const totalPointsUsed = useMemo(() => {
    const cardSum = evaluatedCart.reduce((acc, item) => acc + item.linePoints, 0);
    return Math.round((cardSum + newComboSurcharge) * 10) / 10;
  }, [evaluatedCart, newComboSurcharge]);

  const totalCardsAdded = useMemo(
    () => cart.reduce((acc, item) => acc + item.count, 0),
    [cart]
  );

  const totalCardsCut = useMemo(
    () => Object.values(cuts).reduce((acc: number, n: number) => acc + n, 0),
    [cuts]
  );

  const baseCardCount = useMemo(
    () => basePreconEntries.reduce((acc, e) => acc + e.count, 0),
    [basePreconEntries]
  );

  const currentDeckCount =
    baseCardCount > 0 ? baseCardCount - totalCardsCut + totalCardsAdded : totalCardsAdded;

  const remainingPoints = Math.round((budgetLimit - totalPointsUsed) * 10) / 10;
  const isOverBudget = remainingPoints < 0;
  const budgetPct = Math.min(
    100,
    Math.max(0, (totalPointsUsed / Math.max(1, budgetLimit)) * 100)
  );

  // Assembled Finished Deck + Impact Statistics for Step 3
  const assembledFullDeck = useMemo(() => {
    interface AssembledEntry {
      name: string;
      count: number;
      isCommander: boolean;
      isUpgrade: boolean;
      pointsCost: number;
      card?: EngineCardInput;
      category: string;
      broadGroup: 'Creatures' | 'Spells' | 'Artifacts & Ench.' | 'Lands';
    }

    function categorize(
      typeLine: string,
      isCmd: boolean
    ): {
      cat: string;
      broad: 'Creatures' | 'Spells' | 'Artifacts & Ench.' | 'Lands';
    } {
      const tl = (typeLine || '').split(' // ')[0].toLowerCase();
      if (isCmd) return { cat: 'Commander', broad: 'Creatures' };
      if (tl.includes('land')) return { cat: 'Lands', broad: 'Lands' };
      if (tl.includes('creature')) return { cat: 'Creatures', broad: 'Creatures' };
      if (tl.includes('instant')) return { cat: 'Instants', broad: 'Spells' };
      if (tl.includes('sorcery')) return { cat: 'Sorceries', broad: 'Spells' };
      if (tl.includes('planeswalker'))
        return { cat: 'Planeswalkers', broad: 'Spells' };
      if (tl.includes('artifact'))
        return { cat: 'Artifacts', broad: 'Artifacts & Ench.' };
      if (tl.includes('enchantment'))
        return { cat: 'Enchantments', broad: 'Artifacts & Ench.' };
      return { cat: 'Andre kort', broad: 'Spells' };
    }

    const map = new Map<string, AssembledEntry>();

    // Surviving Precon cards (cuts removed!)
    for (const entry of basePreconEntries) {
      const cutQty = cuts[entry.name] || 0;
      const surviving = entry.count - cutQty;
      if (surviving <= 0) continue;

      const card =
        resolvedPreconCards.get(entry.name.toLowerCase()) ||
        getCachedCard(entry.name);
      const { cat, broad } = categorize(
        card?.type_line || '',
        Boolean(entry.isCommander)
      );
      map.set(entry.name.toLowerCase(), {
        name: entry.name,
        count: surviving,
        isCommander: Boolean(entry.isCommander),
        isUpgrade: false,
        pointsCost: 0,
        card,
        category: cat,
        broadGroup: broad,
      });
    }

    // Newly added Upgrade cards
    for (const item of evaluatedCart) {
      const key = item.card.name.toLowerCase();
      const existing = map.get(key);
      const { cat, broad } = categorize(item.card.type_line, false);
      if (existing) {
        existing.count += item.count;
        existing.isUpgrade = true;
        existing.pointsCost += item.linePoints;
        existing.card = item.card;
      } else {
        map.set(key, {
          name: item.card.name,
          count: item.count,
          isCommander: false,
          isUpgrade: true,
          pointsCost: item.linePoints,
          card: item.card,
          category: cat,
          broadGroup: broad,
        });
      }
    }

    const allCards = Array.from(map.values()).sort((a, b) => {
      if (a.isCommander !== b.isCommander) return a.isCommander ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const sortFn = (a: (typeof allCards)[number], b: (typeof allCards)[number]) => {
      if (fullDeckSort === 'new') {
        if (a.isUpgrade !== b.isUpgrade) return a.isUpgrade ? -1 : 1;
        if (a.isCommander !== b.isCommander) return a.isCommander ? -1 : 1;
        return a.name.localeCompare(b.name);
      }
      if (fullDeckSort === 'points') {
        if (b.pointsCost !== a.pointsCost) return b.pointsCost - a.pointsCost;
        return a.name.localeCompare(b.name);
      }
      if (fullDeckSort === 'cmc') {
        const cmcA = a.card?.cmc ?? (a.category === 'Lands' ? 99 : 0);
        const cmcB = b.card?.cmc ?? (b.category === 'Lands' ? 99 : 0);
        if (cmcA !== cmcB) return cmcA - cmcB;
        return a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    };

    const totalCount = allCards.reduce((acc, c) => acc + c.count, 0);
    const visibleCards = (
      fullDeckScope === 'upgrades'
        ? allCards.filter((c) => c.isUpgrade)
        : allCards
    ).sort(sortFn);

    const CATEGORY_ORDER = [
      'Commander',
      'Creatures',
      'Instants',
      'Sorceries',
      'Artifacts',
      'Enchantments',
      'Planeswalkers',
      'Andre kort',
      'Lands',
    ];

    const CMC_ORDER = ['0–1 Mana', '2 Mana', '3 Mana', '4 Mana', '5 Mana', '6+ Mana', 'Lands'];
    const getCmcBucket = (c: (typeof allCards)[number]) => {
      if (c.category === 'Lands') return 'Lands';
      const cmc = Math.floor(c.card?.cmc ?? 0);
      if (cmc <= 1) return '0–1 Mana';
      if (cmc === 2) return '2 Mana';
      if (cmc === 3) return '3 Mana';
      if (cmc === 4) return '4 Mana';
      if (cmc === 5) return '5 Mana';
      return '6+ Mana';
    };

    const groups =
      fullDeckGroup === 'none'
        ? [
            {
              category: 'Alle kort',
              items: visibleCards,
              count: visibleCards.reduce((acc, c) => acc + c.count, 0),
            },
          ]
        : fullDeckGroup === 'cmc'
        ? CMC_ORDER.map((bucket) => {
            const items = visibleCards.filter((c) => getCmcBucket(c) === bucket);
            const count = items.reduce((acc, c) => acc + c.count, 0);
            return { category: bucket, items, count };
          }).filter((g) => g.items.length > 0)
        : fullDeckGroup === 'origin'
        ? [
            {
              category: 'Nye opgraderinger',
              items: visibleCards.filter((c) => c.isUpgrade),
              count: visibleCards
                .filter((c) => c.isUpgrade)
                .reduce((acc, c) => acc + c.count, 0),
            },
            {
              category: 'Originale precon-kort',
              items: visibleCards.filter((c) => !c.isUpgrade),
              count: visibleCards
                .filter((c) => !c.isUpgrade)
                .reduce((acc, c) => acc + c.count, 0),
            },
          ].filter((g) => g.items.length > 0)
        : CATEGORY_ORDER.map((cat) => {
            const items = visibleCards.filter((c) => c.category === cat);
            const count = items.reduce((acc, c) => acc + c.count, 0);
            return { category: cat, items, count };
          }).filter((g) => g.items.length > 0);

    // Broad type breakdown for Pie/Donut Chart
    const broadCounts = {
      Creatures: 0,
      Spells: 0,
      'Artifacts & Ench.': 0,
      Lands: 0,
    };
    let upgradeImpactSum = 0;
    let retainedImpactSum = 0;
    let upgradeUsdSum = 0;
    let totalUsdSum = 0;

    for (const c of allCards) {
      broadCounts[c.broadGroup] += c.count;
      if (c.card) {
        const unitUsd = Number(c.card.lowest_usd) || 0;
        totalUsdSum += unitUsd * c.count;
        if (c.isUpgrade) {
          // Only count newly added copies toward upgrade USD
          const cartItem = evaluatedCart.find((i) =>
            sameCardName(i.card.name, c.name)
          );
          upgradeUsdSum += unitUsd * (cartItem ? cartItem.count : c.count);
        }
        const v = evaluateCardValue(c.card, engineConfig, c.isCommander);
        const imp = (v.isBasicLand ? 2 : v.rawImpact) * c.count;
        if (c.isUpgrade) upgradeImpactSum += imp;
        else retainedImpactSum += imp;
      }
    }

    return {
      allCards,
      visibleCards,
      groups,
      totalCount,
      broadCounts,
      upgradeImpactSum: Math.round(upgradeImpactSum * 10) / 10,
      retainedImpactSum: Math.round(retainedImpactSum * 10) / 10,
      upgradeUsd: Math.round(upgradeUsdSum * 100) / 100,
      totalUsd: Math.round(totalUsdSum * 100) / 100,
    };
  }, [
    basePreconEntries,
    cuts,
    evaluatedCart,
    resolvedPreconCards,
    fullDeckScope,
    fullDeckSort,
    fullDeckGroup,
    engineConfig,
  ]);

  // Before vs After 100-Card Deck Engine Summary (automatically ready when cards are resolved on Step 3)
  const beforeAfterSummary = useMemo(() => {
    if (basePreconEntries.length === 0) return null;
    const beforeList: {
      card: EngineCardInput;
      count: number;
      isCommander?: boolean;
    }[] = [];
    for (const entry of basePreconEntries) {
      const card =
        resolvedPreconCards.get(entry.name.toLowerCase()) ||
        getCachedCard(entry.name);
      if (card) {
        beforeList.push({
          card,
          count: entry.count,
          isCommander: entry.isCommander,
        });
      }
    }
    if (beforeList.length < 60) return null;

    const afterList: {
      card: EngineCardInput;
      count: number;
      isCommander?: boolean;
    }[] = [];
    for (const entry of basePreconEntries) {
      const card =
        resolvedPreconCards.get(entry.name.toLowerCase()) ||
        getCachedCard(entry.name);
      const net = entry.count - (cuts[entry.name] || 0);
      if (card && net > 0) {
        afterList.push({ card, count: net, isCommander: entry.isCommander });
      }
    }
    for (const item of cart) {
      afterList.push({ card: item.card, count: item.count, isCommander: false });
    }

    let beforeUsd = 0;
    for (const b of beforeList) {
      beforeUsd += (Number(b.card.lowest_usd) || 0) * b.count;
    }
    let afterUsd = 0;
    for (const a of afterList) {
      afterUsd += (Number(a.card.lowest_usd) || 0) * a.count;
    }

    return {
      before: evaluateFullDeck(beforeList, engineConfig),
      after: evaluateFullDeck(afterList, engineConfig),
      beforeCards: beforeList,
      afterCards: afterList,
      beforeUsd: Math.round(beforeUsd * 100) / 100,
      afterUsd: Math.round(afterUsd * 100) / 100,
    };
  }, [basePreconEntries, resolvedPreconCards, cuts, cart, engineConfig]);

  // === ACTIONS ===

  function addCardToCart(card: EngineCardInput, qty = 1) {
    setCart((prev) => {
      const idx = prev.findIndex(
        (i) => i.card.name.toLowerCase() === card.name.toLowerCase()
      );
      if (idx > -1) {
        const isBasic = card.type_line.toLowerCase().includes('basic land');
        const nextCount = isBasic ? prev[idx].count + qty : 1;
        const copy = [...prev];
        copy[idx] = { ...copy[idx], count: nextCount };
        return copy;
      }
      return [...prev, { card, count: qty }];
    });
  }

  function updateCartCount(cardName: string, delta: number) {
    setCart((prev) =>
      prev
        .map((item) =>
          item.card.name === cardName
            ? { ...item, count: item.count + delta }
            : item
        )
        .filter((item) => item.count > 0)
    );
    if (delta < 0) {
      setPendingApprovalNames((prev) => {
        const next = new Set(prev);
        next.delete(cardName.toLowerCase());
        return next;
      });
    }
  }

  async function handleInlineDeckSearch(
    e?: React.FormEvent,
    overrideQuery?: string,
    label?: string
  ) {
    if (e) e.preventDefault();
    const q = (overrideQuery ?? inlineSearchQuery).trim();
    if (!q) return;
    setIsInlineSearching(true);
    setShopError(null);
    setInlineSearchLabel(label || null);
    try {
      const results = await searchScryfallCards(
        q,
        filterByCommanderColors && commanderColorIdentity.length > 0
          ? commanderColorIdentity
          : undefined
      );
      setInlineSearchResults(results.slice(0, 18));
    } catch (err: any) {
      setShopError(err?.message || 'Kunne ikke søge i Scryfall');
      setInlineSearchResults([]);
    } finally {
      setIsInlineSearching(false);
    }
  }

  async function handleSelectCommanderTheme(tag: CommanderThemeTag | 'high-synergy') {
    if (!commanderEdhrec) return;
    setIsInlineSearching(true);
    setShopError(null);

    try {
      if (tag === 'high-synergy') {
        setInlineSearchLabel('EDHREC: Højeste Synergi til din commander');
        const names =
          commanderEdhrec.highSynergyNames.length > 0
            ? commanderEdhrec.highSynergyNames.slice(0, 18)
            : commanderEdhrec.topCardNames.slice(0, 18);
        const map = await resolveCardsByNames(names);
        const cards: EngineCardInput[] = [];
        for (const n of names) {
          const c = map.get(n.toLowerCase()) || getCachedCard(n);
          if (c) cards.push(c);
        }
        setInlineSearchResults(cards);
        return;
      }

      setInlineSearchLabel(`Tema: ${tag.label}`);
      if (tag.slug && commanderEdhrec.commanderSlug && commanderEdhrec.source === 'edhrec') {
        const names = await fetchEdhrecThemeCardNames(
          commanderEdhrec.commanderSlug,
          tag.slug,
          basePreconEntries.map((e) => e.name)
        );
        if (names.length > 0) {
          const slice = names.slice(0, 18);
          const map = await resolveCardsByNames(slice);
          const cards: EngineCardInput[] = [];
          for (const n of slice) {
            const c = map.get(n.toLowerCase()) || getCachedCard(n);
            if (c) cards.push(c);
          }
          setInlineSearchResults(cards);
          return;
        }
      }

      // Fallback Scryfall query for brand-new commanders not yet indexed on EDHREC
      const fallbackQ = tag.scryfallQuery || `o:"${tag.label}"`;
      const results = await searchScryfallCards(
        fallbackQ,
        commanderColorIdentity.length > 0 ? commanderColorIdentity : undefined
      );
      setInlineSearchResults(results.slice(0, 18));
    } catch (err: any) {
      setShopError(err?.message || 'Kunne ikke hente tema-forslag');
      setInlineSearchResults([]);
    } finally {
      setIsInlineSearching(false);
    }
  }

  function addPendingCardToDeck(card: EngineCardInput) {
    addCardToCart(card, 1);
    setPendingApprovalNames((prev) => {
      const next = new Set(prev);
      next.add(card.name.toLowerCase());
      return next;
    });
    setInlineSearchQuery('');
    setInlineSearchResults([]);
    notify(`"${card.name}" tilføjet — afventer godkendelse i sin gruppe`);
  }

  function approvePendingCard(cardName: string) {
    setPendingApprovalNames((prev) => {
      const next = new Set(prev);
      next.delete(cardName.toLowerCase());
      return next;
    });
    notify(`"${cardName}" godkendt i decket`);
  }

  function approveAllPendingCards() {
    const cnt = pendingApprovalNames.size;
    setPendingApprovalNames(new Set());
    notify(`${cnt} kort godkendt i decket`);
  }

  function togglePreconCut(cardName: string, maxCount: number, isCommander?: boolean) {
    if (isCommander) return;
    setCuts((prev) => {
      const curr = prev[cardName] || 0;
      const next = curr >= maxCount ? 0 : curr + 1;
      return { ...prev, [cardName]: next };
    });
  }

  function selectOfficialPrecon(p: PreconDefinition) {
    const merged = new Map<string, ParsedDeckEntry>();
    for (const name of p.commanders) {
      merged.set(name.toLowerCase(), { name, count: 1, isCommander: true });
    }
    for (const c of p.cards) {
      const key = c.name.toLowerCase();
      const prev = merged.get(key);
      if (prev) prev.count += c.count;
      else merged.set(key, { name: c.name, count: c.count, isCommander: false });
    }
    setViewingFriendOwner(null);
    setActiveBuildId(null);
    setSaveModalName('');
    setBasePreconEntries(Array.from(merged.values()));
    setSelectedPreconTitle(p.name);
    setSelectedPreconSet(`${p.set} (${p.date.slice(0, 4)})`);
    setCart([]);
    setCuts({});
    setResolvedPreconCards(new Map());

    if (p.commanders.length > 0) {
      resolveCardsByNames(p.commanders).then((map) => setResolvedPreconCards(map));
    }
    setStep('full');
  }

  async function handleLoadCustomPrecon(fromArchidekt = false) {
    try {
      if (fromArchidekt && customPreconUrl.trim()) {
        const { name, entries } = await fetchArchidektDeck(customPreconUrl.trim());
        setActiveBuildId(null);
        setSaveModalName('');
        setBasePreconEntries(entries);
        setSelectedPreconTitle(name);
        setSelectedPreconSet('Archidekt Start-Precon');
        setCart([]);
        setCuts({});
        setCustomPreconUrl('');
        setStep('full');
      } else if (customPreconInput.trim()) {
        const entries = parseDecklistText(customPreconInput);
        if (entries.length === 0) return;
        setActiveBuildId(null);
        setSaveModalName('');
        setBasePreconEntries(entries);
        setSelectedPreconTitle(
          `Egen Precon (${entries.reduce((a, b) => a + b.count, 0)} kort)`
        );
        setSelectedPreconSet('Tekst-import');
        setCart([]);
        setCuts({});
        setCustomPreconInput('');
        setStep('full');
      }
    } catch (err: any) {
      alert(err.message || 'Kunne ikke indlæse precon');
    }
  }

  function handleSaveBuild(asNew = false, customName?: string) {
    if (viewingFriendOwner) return; // Read-only friend deck cannot be saved directly
    const fallbackName =
      selectedPreconTitle !== 'Ingen precon valgt endnu'
        ? selectedPreconTitle
        : `Upgrade Deck #${savedBuilds.length + 1}`;
    const finalName = stripStalePointsSuffix((customName ?? saveModalName).trim()) || fallbackName;

    const existingIdx =
      !asNew && activeBuildId
        ? savedBuilds.findIndex((b) => b.id === activeBuildId)
        : -1;

    const id =
      existingIdx > -1
        ? savedBuilds[existingIdx].id
        : `build_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const record: SavedDeckBuild = {
      id,
      name: finalName,
      player: userSession?.username || savePlayerName.trim() || undefined,
      updatedAt: new Date().toISOString(),
      budgetLimit,
      maxSwapsLimit,
      selectedPreconTitle,
      selectedPreconSet,
      basePreconEntries,
      cart,
      cuts,
      engineConfig,
      pointsUsedSnapshot: totalPointsUsed,
    };

    const next =
      existingIdx > -1
        ? savedBuilds.map((b, i) => (i === existingIdx ? record : b))
        : [record, ...savedBuilds];

    persistBuilds(next);
    setActiveBuildId(id);
    setSaveModalName(finalName);

    if (userSession) {
      upsertCloudDeck(userSession, record, true).then((ok) => {
        if (ok) notify(`Gemt i skyen: "${finalName}"`);
      });
    } else {
      notify(`Gemt lokalt: "${finalName}"`);
    }
  }

  function restoreOwnWorkingSessionFromStorage() {
    setViewingFriendOwner(null);
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        setBudgetLimit(parsed.budgetLimit || 60);
        setMaxSwapsLimit(parsed.maxSwapsLimit || 0);
        setSelectedPreconTitle(parsed.selectedPreconTitle || 'Ingen precon valgt endnu');
        setSelectedPreconSet(parsed.selectedPreconSet || '0 pt base');
        setBasePreconEntries(Array.isArray(parsed.basePreconEntries) ? parsed.basePreconEntries : []);
        setCart(Array.isArray(parsed.cart) ? parsed.cart : []);
        setCuts(parsed.cuts || {});
        setActiveBuildId(parsed.activeBuildId || null);
        setSaveModalName(parsed.saveModalName || '');
        setResolvedPreconCards(new Map());
        return;
      }
    } catch {
      // ignore
    }
    setBasePreconEntries([]);
    setSelectedPreconTitle('Ingen precon valgt endnu');
    setSelectedPreconSet('0 pt base');
    setCart([]);
    setCuts({});
    setActiveBuildId(null);
    setSaveModalName('');
  }

  function openPreconPreview(p: PreconDefinition) {
    setPreviewPrecon(p);
    setPreviewPreconCards(new Map());
    setPreviewEdhrec(null);
    fetchCommanderThemesAndSynergy(
      p.commanders,
      p.cards.map((c) => c.name),
      p.cards.map((c) => ({ count: c.count, card: getCachedCard(c.name) }))
    ).then(setPreviewEdhrec);
    const missing = p.cards
      .map((c) => c.name)
      .filter((n) => !getCachedCard(n));
    if (missing.length === 0) {
      const m = new Map<string, EngineCardInput>();
      p.cards.forEach((c) => {
        const cached = getCachedCard(c.name);
        if (cached) m.set(c.name.toLowerCase(), cached);
      });
      setPreviewPreconCards(m);
      return;
    }
    setIsLoadingPreviewPrecon(true);
    resolveCardsByNames(missing).then((fetched) => {
      const m = new Map<string, EngineCardInput>();
      p.cards.forEach((c) => {
        const val =
          fetched.get(c.name.toLowerCase()) || getCachedCard(c.name);
        if (val) m.set(c.name.toLowerCase(), val);
      });
      setPreviewPreconCards(m);
      setIsLoadingPreviewPrecon(false);
      fetchCommanderThemesAndSynergy(
        p.commanders,
        p.cards.map((c) => c.name),
        p.cards.map((c) => ({
          count: c.count,
          card: m.get(c.name.toLowerCase()) || getCachedCard(c.name),
        }))
      ).then(setPreviewEdhrec);
    });
  }

  function handleNavigateToStep(nextStep: 'decks' | 'build' | 'full') {
    if (viewingFriendOwner && nextStep === 'decks') {
      restoreOwnWorkingSessionFromStorage();
      setStep('decks');
      return;
    }
    if (viewingFriendOwner && nextStep === 'build') {
      // Block accidental edit tab when viewing friend's deck!
      return;
    }
    setStep(nextStep);
  }

  function handleCloneFriendDeckToMine() {
    const owner = viewingFriendOwner || 'liga';
    setViewingFriendOwner(null);
    setActiveBuildId(null);
    setSaveModalName(`${stripStalePointsSuffix(saveModalName || selectedPreconTitle)} (Kopi fra ${owner})`);
    setStep('full');
    notify('Oprettede din egen kopi — du kan nu frit tilpasse og gemme den!');
  }

  function handleLoadSavedBuild(
    build: SavedDeckBuild,
    targetStep: 'build' | 'full' = 'build',
    isForeignLeagueDeck = false
  ) {
    const isMine =
      !isForeignLeagueDeck &&
      (!build.player ||
        (Boolean(userSession) &&
          build.player.toLowerCase() === userSession!.username.toLowerCase()));

    setViewingFriendOwner(isMine ? null : build.player || 'Kammerat');
    setActiveBuildId(isMine ? build.id : null);
    setSaveModalName(stripStalePointsSuffix(build.name));
    setSavePlayerName(userSession?.username || '');
    setBudgetLimit(build.budgetLimit);
    setMaxSwapsLimit(build.maxSwapsLimit || 0);
    setSelectedPreconTitle(build.selectedPreconTitle);
    setSelectedPreconSet(build.selectedPreconSet);
    setBasePreconEntries(build.basePreconEntries || []);
    setCart(build.cart || []);
    setCuts(build.cuts || {});
    setEngineConfig({ ...DEFAULT_ENGINE_CONFIG, ...(build.engineConfig || {}) });
    setResolvedPreconCards(new Map());
    setStep('full');
  }

  function handleDeleteSavedBuild(id: string) {
    const next = savedBuilds.filter((b) => b.id !== id);
    persistBuilds(next);
    if (userSession) deleteCloudDeck(userSession, id);
    if (activeBuildId === id) setActiveBuildId(null);
  }

  async function handlePlayerLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    setIsLoggingIn(true);
    try {
      const { session, isNewUser } = await loginOrRegisterPlayer(
        loginUsernameInput,
        loginPinInput
      );
      if (
        viewingFriendOwner &&
        viewingFriendOwner.toLowerCase() === session.username.toLowerCase()
      ) {
        setViewingFriendOwner(null);
      }
      setUserSession(session);
      setSavePlayerName(session.username);
      setShowLoginModal(false);
      setLoginPinInput('');
      notify(
        isNewUser
          ? `Profil "${session.username}" oprettet i skyen`
          : `Logget ind som ${session.username}`
      );
    } catch (err: any) {
      setLoginError(err.message || 'Kunne ikke logge ind');
    } finally {
      setIsLoggingIn(false);
    }
  }

  function handleCopyNewCardsOnly() {
    const lines = evaluatedCart.map((i) => `${i.count} ${i.card.name}`);
    navigator.clipboard.writeText(lines.join('\n'));
    setCopiedType('upgrades');
    setTimeout(() => setCopiedType(null), 2200);
  }

  function handleCopyFull100Decklist() {
    const lines: string[] = [];
    for (const entry of basePreconEntries) {
      const net = entry.count - (cuts[entry.name] || 0);
      if (net > 0) {
        lines.push(`${net} ${entry.name}${entry.isCommander ? ' [Commander]' : ''}`);
      }
    }
    for (const item of cart) {
      lines.push(`${item.count} ${item.card.name}`);
    }
    navigator.clipboard.writeText(lines.join('\n'));
    setCopiedType('full100');
    setTimeout(() => setCopiedType(null), 2200);
  }

  function handleShareUrl() {
    const activeCuts: Record<string, number> = {};
    for (const [k, v] of Object.entries(cuts)) {
      if ((v as number) > 0) activeCuts[k] = v as number;
    }
    const payload = {
      budget: budgetLimit,
      title: selectedPreconTitle,
      buildName: saveModalName || undefined,
      player: userSession?.username || savePlayerName || undefined,
      upgrades: cart.map((c) => [c.count, c.card.name]),
      cuts: Object.keys(activeCuts).length > 0 ? activeCuts : undefined,
    };
    const encoded = btoa(encodeURIComponent(JSON.stringify(payload)));
    const url = `${window.location.origin}${window.location.pathname}?share=${encoded}`;
    navigator.clipboard.writeText(url);
    setCopiedType('share');
    setTimeout(() => setCopiedType(null), 2400);
  }

  /**
   * Print High-Res Proxies: Either ONLY newly added Upgrade cards, or the ENTIRE 100-card deck!
   */
  async function handlePrintProxies(onlyNewUpgrades: boolean) {
    if (onlyNewUpgrades) {
      if (cart.length === 0) {
        alert('Du har ikke tilføjet nogen nye upgrade-kort endnu.');
        return;
      }
      setIsPreparingProxies(true);
      try {
        const tokens = await fetchTokensForCards(cart.map((c) => c.card));
        openHighResProxyPrintWindow(
          cart.map((c) => ({ card: c.card, count: c.count })),
          `${selectedPreconTitle} — Nye Upgrades`,
          true,
          tokens
        );
      } finally {
        setIsPreparingProxies(false);
      }
      return;
    }

    // Full deck proxies: make sure all surviving precon cards are resolved first
    setIsPreparingProxies(true);
    try {
      const survivingEntries = basePreconEntries
        .map((e) => ({ ...e, net: e.count - (cuts[e.name] || 0) }))
        .filter((e) => e.net > 0);

      const namesToResolve = survivingEntries
        .map((e) => e.name)
        .filter((n) => !resolvedPreconCards.has(n.toLowerCase()) && !getCachedCard(n));

      let latestMap = resolvedPreconCards;
      if (namesToResolve.length > 0) {
        const fetched = await resolveCardsByNames(namesToResolve);
        latestMap = new Map(resolvedPreconCards);
        fetched.forEach((v, k) => latestMap.set(k, v));
        setResolvedPreconCards(latestMap);
      }

      const proxyItems: { card: EngineCardInput; count: number }[] = [];
      for (const e of survivingEntries) {
        const c = latestMap.get(e.name.toLowerCase()) || getCachedCard(e.name);
        if (c) proxyItems.push({ card: c, count: e.net });
      }
      for (const item of cart) {
        proxyItems.push({ card: item.card, count: item.count });
      }

      const tokens = await fetchTokensForCards(proxyItems.map((p) => p.card));
      openHighResProxyPrintWindow(
        proxyItems,
        `${selectedPreconTitle} — Fuld Deck Proxy`,
        true,
        tokens
      );
    } finally {
      setIsPreparingProxies(false);
    }
  }

  async function handleRunAutoDiff(useArchidekt: boolean) {
    if (basePreconEntries.length === 0) {
      setDiffMessage('Vælg først din Start-Precon på Trin 1.');
      return;
    }
    setIsRunningDiff(true);
    setDiffMessage(null);
    try {
      let upgradedEntries: ParsedDeckEntry[] = [];
      let sourceLabel = 'Indsat liste';
      if (useArchidekt) {
        const fetched = await fetchArchidektDeck(upgradedArchidektUrl.trim());
        upgradedEntries = fetched.entries;
        sourceLabel = fetched.name;
      } else {
        upgradedEntries = parseDecklistText(upgradedInput);
      }

      const baseMap = new Map<string, { originalName: string; count: number }>();
      for (const b of basePreconEntries) {
        const k = b.name.toLowerCase().split(' // ')[0].trim();
        baseMap.set(k, {
          originalName: b.name,
          count: (baseMap.get(k)?.count || 0) + b.count,
        });
      }
      const upgMap = new Map<string, { originalName: string; count: number }>();
      for (const u of upgradedEntries) {
        const k = u.name.toLowerCase().split(' // ')[0].trim();
        upgMap.set(k, {
          originalName: u.name,
          count: (upgMap.get(k)?.count || 0) + u.count,
        });
      }

      const addedList: { name: string; count: number }[] = [];
      for (const [k, uVal] of upgMap.entries()) {
        const baseCnt = baseMap.get(k)?.count || 0;
        if (uVal.count > baseCnt) {
          addedList.push({ name: uVal.originalName, count: uVal.count - baseCnt });
        }
      }

      const newCuts: Record<string, number> = {};
      for (const b of basePreconEntries) {
        const k = b.name.toLowerCase().split(' // ')[0].trim();
        const upgCnt = upgMap.get(k)?.count || 0;
        if (b.count > upgCnt) newCuts[b.name] = b.count - upgCnt;
      }

      const resolvedMap = await resolveCardsByNames(addedList.map((a) => a.name));
      const newCart: CartItem[] = [];
      for (const item of addedList) {
        const card =
          resolvedMap.get(item.name.toLowerCase()) || getCachedCard(item.name);
        if (card) newCart.push({ card, count: item.count });
      }

      setCart(newCart);
      setCuts(newCuts);
      setDiffMessage(
        `Fandt ${newCart.reduce((a, b) => a + b.count, 0)} nye kort fra "${sourceLabel}".`
      );
      setShowToolsModal(false);
      setStep('full');
    } catch (err: any) {
      setDiffMessage(err.message || 'Fejl ved scan');
    } finally {
      setIsRunningDiff(false);
    }
  }

  function handleExportBuildsJson() {
    const blob = new Blob([JSON.stringify(savedBuilds, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `precon-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleImportBuildsJson(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (Array.isArray(parsed)) {
          const mergedMap = new Map<string, SavedDeckBuild>();
          for (const b of savedBuilds) mergedMap.set(b.id, b);
          for (const b of parsed) {
            if (b && b.id && b.name) mergedMap.set(b.id, b);
          }
          persistBuilds(Array.from(mergedMap.values()));
          notify(`Importerede ${parsed.length} decks`);
        }
      } catch {
        alert('Ugyldig JSON-fil');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const filteredPrecons = useMemo(() => {
    const q = preconSearch.trim().toLowerCase();
    if (!q) return precons.slice(0, 36);
    return precons
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.set.toLowerCase().includes(q) ||
          p.commanders.some((c) => c.toLowerCase().includes(q))
      )
      .slice(0, 60);
  }, [precons, preconSearch]);

  // Inspected card valuation for Progressive Disclosure Modal
  const inspectedValuation = useMemo(
    () => (inspectedCard ? evaluateCardValue(inspectedCard, engineConfig, false) : null),
    [inspectedCard, engineConfig]
  );

  return (
    <div className="min-h-screen bg-[#181513] pb-20 text-[#e7e2dc] lg:pb-10">
      {/* CALM MINIMAL HEADER */}
      <header className="sticky top-0 z-30 border-b border-[#2c2622] bg-[#1e1a17]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          {/* Brand + Active Deck (only show deck subtitle when actively inside Step 2 or 3!) */}
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              onClick={() => handleNavigateToStep('decks')}
              className="text-sm font-semibold tracking-tight text-[#f3efe9] hover:text-[#e7cba0]"
            >
              Precon Vault
            </button>
            {step !== 'decks' && basePreconEntries.length > 0 && (
              <>
                <span className="text-[#4a4039]">/</span>
                <span className="max-w-[160px] truncate text-xs text-[#b5aa9e] sm:max-w-[240px]">
                  {viewingFriendOwner
                    ? `${viewingFriendOwner}: ${stripStalePointsSuffix(saveModalName || selectedPreconTitle)}`
                    : stripStalePointsSuffix(saveModalName || selectedPreconTitle)}
                </span>
              </>
            )}
          </div>

          {/* 3 Calm Steps Navigation */}
          <nav className="order-3 flex w-full items-center justify-center gap-1 rounded-lg border border-[#2c2622] bg-[#151210] p-1 text-xs sm:order-2 sm:w-auto">
            {(viewingFriendOwner
              ? [
                  { id: 'decks', label: '← Tilbage til Decks' },
                  {
                    id: 'full',
                    label: `${viewingFriendOwner}s Deck (${currentDeckCount})`,
                  },
                ]
              : [
                  { id: 'decks', label: 'Decks' },
                  {
                    id: 'full',
                    label: `Mit Deck${
                      currentDeckCount > 0 ? ` (${currentDeckCount})` : ''
                    }`,
                    disabled: basePreconEntries.length === 0 && cart.length === 0,
                  },
                ]
            ).map((t: any) => (
              <button
                key={t.id}
                disabled={Boolean(t.disabled)}
                onClick={() => !t.disabled && handleNavigateToStep(t.id as any)}
                className={`flex-1 rounded-md px-3 py-1.5 font-medium whitespace-nowrap transition sm:flex-initial sm:px-4 ${
                  step === t.id
                    ? 'bg-[#2e2722] text-[#f3efe9] shadow-xs'
                    : t.disabled
                    ? 'cursor-not-allowed text-[#575049]'
                    : 'text-[#8c8278] hover:text-[#d6cec5]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>

          {/* Quiet Right Actions: Save (only on Step 2 & 3 for your own deck!), Login, Gear */}
          <div className="order-2 flex items-center gap-2 text-xs sm:order-3">
            {step !== 'decks' &&
              !viewingFriendOwner &&
              (basePreconEntries.length > 0 || cart.length > 0) && (
                <button
                  onClick={() => handleSaveBuild(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a322c] bg-[#26201c] px-2.5 py-1.5 font-medium text-[#e7cba0] hover:bg-[#302823]"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Gem</span>
                </button>
              )}

            {userSession ? (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#332c26] bg-[#221d1a] px-2.5 py-1.5 text-[#d6cec5]">
                <Cloud className="h-3.5 w-3.5 text-[#c6a36e]" />
                <span className="max-w-[90px] truncate font-medium">
                  {userSession.username}
                </span>
                <button
                  onClick={() => {
                    clearSession();
                    setUserSession(null);
                  }}
                  title="Log ud"
                  className="ml-0.5 text-[#8c8278] hover:text-[#e7e2dc]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => setShowLoginModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#332c26] bg-[#221d1a] px-2.5 py-1.5 font-medium text-[#d6cec5] hover:border-[#4d4239]"
              >
                <UserCheck className="h-3.5 w-3.5 text-[#c6a36e]" />
                <span>Log ind</span>
              </button>
            )}

            <button
              onClick={() => setShowToolsModal(true)}
              title="Indstillinger, Budget & Auto-Scan"
              className="rounded-lg border border-[#2c2622] bg-[#221d1a] p-1.5 text-[#9c9186] hover:border-[#453b33] hover:text-[#f3efe9]"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* SUBTLE STATUS STRIP (Only shown on Step 2 & 3 so Step 1 stays ultra calm!) */}
        {step !== 'decks' && (
          <div className="border-t border-[#26201c] bg-[#1a1614]">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2 text-xs sm:px-6">
              <div className="flex flex-1 items-center gap-3 sm:max-w-md">
                <span className="text-[#8c8278]">Budget</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#2a2420]">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      isOverBudget ? 'bg-[#c96b5b]' : 'bg-[#c6a36e]'
                    }`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
                <button
                  onClick={() => {
                    setToolsTab('rules');
                    setShowToolsModal(true);
                  }}
                  className={`font-mono font-medium whitespace-nowrap ${
                    isOverBudget ? 'text-[#e08677]' : 'text-[#e7cba0]'
                  }`}
                  title="Klik for at ændre point-budget"
                >
                  {totalPointsUsed.toFixed(1)} / {budgetLimit} pt
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-[#9c9186]">
                {totalCardsAdded > 0 && (
                  <span title="Anslået laveste Scryfall-pris på dine tilføjede kort">
                    Nye kort:{' '}
                    <strong className="font-mono text-[#e7cba0]">
                      ${assembledFullDeck.upgradeUsd.toFixed(2)}
                    </strong>{' '}
                    <span className="text-[11px] text-[#786e65]">
                      (~{Math.round(assembledFullDeck.upgradeUsd * 6.9)} kr.)
                    </span>
                  </span>
                )}
                {assembledFullDeck.totalUsd > 0 && (
                  <span title="Samlet anslået laveste Scryfall-pris på hele decket">
                    Deck:{' '}
                    <strong className="font-mono text-[#d6cec5]">
                      ${assembledFullDeck.totalUsd.toFixed(2)}
                    </strong>
                  </span>
                )}
                <span>
                  Kort:{' '}
                  <strong
                    className={`font-mono ${
                      currentDeckCount === 100
                        ? 'text-[#b7cfa3]'
                        : 'text-[#e7e2dc]'
                    }`}
                  >
                    {currentDeckCount} / 100
                  </strong>
                </span>
                <button
                  onClick={handleShareUrl}
                  className="inline-flex items-center gap-1 text-[#b5aa9e] hover:text-[#f3efe9]"
                >
                  {copiedType === 'share' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#b7cfa3]" />
                      Link kopieret
                    </>
                  ) : (
                    <>
                      <Share2 className="h-3.5 w-3.5" />
                      Del
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Quiet Toast Feedback */}
      {toastMessage && (
        <div className="fixed right-4 bottom-20 z-50 rounded-xl border border-[#4a3e33] bg-[#241e1a] px-4 py-2.5 text-xs font-medium text-[#f3efe9] shadow-xl lg:bottom-6">
          {toastMessage}
        </div>
      )}

      {/* MAIN CONTAINER */}
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {/* =========================================================
            STEP 1: VÆLG DECK (SAVED DECKS + LEAGUE + NEW PRECON)
           ========================================================= */}
        {step === 'decks' && (
          <div className="space-y-8">
            {/* Active Working Session Resume Banner (ONLY shown for your OWN deck, never a friend's!) */}
            {!viewingFriendOwner &&
              !saveModalName.includes('(Kopi fra ') &&
              (basePreconEntries.length > 0 || cart.length > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#463a2e] bg-[#221d19] p-4">
                  <div>
                    <div className="text-xs text-[#9c9186]">Dit igangværende deck</div>
                    <div className="mt-0.5 text-sm font-semibold text-[#f3efe9]">
                      {stripStalePointsSuffix(saveModalName || selectedPreconTitle)}
                    </div>
                    <div className="mt-0.5 text-xs text-[#b5aa9e]">
                      {totalPointsUsed.toFixed(1)} / {budgetLimit} pt · +{totalCardsAdded} nye kort · {currentDeckCount} kort i alt
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setStep('full')}
                      className="rounded-lg bg-[#c6a36e] px-4 py-2 text-xs font-semibold text-[#181513] hover:bg-[#d4b37f]"
                    >
                      Åbn Mit Deck →
                    </button>
                    <button
                      onClick={() => {
                        localStorage.removeItem(STORAGE_KEY);
                        restoreOwnWorkingSessionFromStorage();
                      }}
                      title="Luk kladde"
                      className="rounded-lg p-2 text-[#8c8278] hover:text-[#e7e2dc]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}

            {/* Saved Decks Section */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[#f3efe9]">
                    Dine Gemte Decks
                  </h2>
                  <p className="text-xs text-[#8c8278]">
                    {userSession
                      ? `Synkroniseret i skyen på profilen "${userSession.username}".`
                      : 'Log ind øverst til højre for at hente og gemme dine decks på tværs af PC og mobil.'}
                  </p>
                </div>
              </div>

              {savedBuilds.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#2f2924] bg-[#1c1815] p-6 text-center text-xs text-[#8c8278]">
                  Du har ingen gemte decks endnu. Vælg en officiel Start-Precon herunder for at begynde fra 0.0 pt.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {savedBuilds.map((b) => {
                    const upgCnt = (b.cart || []).reduce((s, c) => s + c.count, 0);
                    const cutCnt = Object.values(b.cuts || {}).reduce(
                      (s: number, n: number) => s + n,
                      0
                    );
                    const cmdArt = getCommanderArtUrl(getBuildCommanderName(b));
                    const pct = Math.min(
                      100,
                      Math.round(((b.pointsUsedSnapshot ?? 0) / Math.max(1, b.budgetLimit)) * 100)
                    );
                    return (
                      <div
                        key={b.id}
                        className="group flex flex-col justify-between overflow-hidden rounded-2xl border border-[#2e2823] bg-[#1e1a17] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#8c7048] hover:shadow-xl hover:shadow-black/50"
                      >
                        <div>
                          <div className="relative h-40 w-full overflow-hidden bg-[#151210]">
                            {cmdArt && (
                              <img
                                src={cmdArt}
                                alt=""
                                loading="lazy"
                                className="h-full w-full object-cover object-top transition duration-500 group-hover:scale-105"
                              />
                            )}
                            <div className="absolute inset-0 bg-gradient-to-t from-[#1e1a17] via-[#1e1a17]/20 to-transparent" />
                            <span className="absolute top-3 right-3 rounded-full border border-[#4a3e32] bg-[#151210]/85 px-2.5 py-0.5 font-mono text-xs font-medium text-[#e7cba0] backdrop-blur-xs">
                              {(b.pointsUsedSnapshot ?? 0).toFixed(1)} / {b.budgetLimit} pt
                            </span>
                          </div>
                          <div className="px-4 pt-1">
                            <h3 className="truncate text-sm font-semibold text-[#f3efe9]">
                              {stripStalePointsSuffix(b.name)}
                            </h3>
                            <p className="mt-0.5 truncate text-xs text-[#c6a36e]">
                              {b.selectedPreconTitle}
                            </p>
                            <p className="mt-1 text-[11px] text-[#786e65]">
                              +{upgCnt} nye kort · -{cutCnt} taget ud
                            </p>
                            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#2a2420]">
                              <div
                                className="h-full rounded-full bg-[#c6a36e] transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        </div>

                        <div className="mt-4 flex items-center gap-2 border-t border-[#27221e] px-4 py-3">
                          <button
                            onClick={() => handleLoadSavedBuild(b, 'full')}
                            className="flex-1 rounded-lg bg-[#2c2520] py-1.5 text-xs font-medium text-[#f3efe9] hover:bg-[#382f29]"
                          >
                            Åbn & opgradér
                          </button>
                          <button
                            onClick={() => handleDeleteSavedBuild(b.id)}
                            title="Slet"
                            className="rounded-lg p-1.5 text-[#786e65] hover:text-[#d6897c]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Shared Friends / League Decks (if any in Cloud) */}
            {leagueBuilds.length > 0 && (
              <section className="space-y-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#b5aa9e]">
                    Kammeraternes Liga-Decks ({leagueBuilds.length})
                  </h2>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {leagueBuilds.map((b) => {
                    const cmdArt = getCommanderArtUrl(getBuildCommanderName(b));
                    const pct = Math.min(
                      100,
                      Math.round(((b.pointsUsedSnapshot ?? 0) / Math.max(1, b.budgetLimit)) * 100)
                    );
                    return (
                      <div
                        key={b.id}
                        onClick={() => handleLoadSavedBuild(b, 'full', true)}
                        className="group cursor-pointer overflow-hidden rounded-2xl border border-[#2a2420] bg-[#1e1a17] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#8c7048] hover:shadow-xl hover:shadow-black/50"
                      >
                        <div className="relative h-40 w-full overflow-hidden bg-[#151210]">
                          {cmdArt && (
                            <img
                              src={cmdArt}
                              alt=""
                              loading="lazy"
                              className="h-full w-full object-cover object-top transition duration-500 group-hover:scale-105"
                            />
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-[#1e1a17] via-[#1e1a17]/20 to-transparent" />
                          <span className="absolute top-3 right-3 rounded-full border border-[#4a3e32] bg-[#151210]/85 px-2.5 py-0.5 font-mono text-xs font-medium text-[#e7cba0] backdrop-blur-xs">
                            {(b.pointsUsedSnapshot ?? 0).toFixed(1)} / {b.budgetLimit} pt
                          </span>
                        </div>
                        <div className="px-4 pt-1 pb-4">
                          <div className="truncate text-sm font-semibold text-[#f3efe9]">
                            {stripStalePointsSuffix(b.name)}
                          </div>
                          <div className="mt-0.5 text-xs text-[#c6a36e]">
                            {b.player || 'Spiller'} · Base: {b.selectedPreconTitle}
                          </div>
                          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#2a2420]">
                            <div
                              className="h-full rounded-full bg-[#c6a36e]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Start New Precon (0 pt Baseline) */}
            <section className="space-y-4 border-t border-[#27221e] pt-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 className="text-base font-semibold text-[#f3efe9]">
                    Start fra en officiel Commander Precon (0.0 pt)
                  </h2>
                  <p className="text-xs text-[#8c8278]">
                    Alle preconens 100 originale kort starter på 0 point. Kun nye kort du tilføjer bruger af dit budget ({budgetLimit} pt).
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() =>
                      setShowCustomImportOnStep1(!showCustomImportOnStep1)
                    }
                    className="rounded-lg border border-[#332c26] bg-[#1e1a17] px-3 py-2 text-xs text-[#b5aa9e] hover:text-[#f3efe9]"
                  >
                    {showCustomImportOnStep1
                      ? 'Skjul egen liste'
                      : 'Indsæt egen liste / Archidekt'}
                  </button>
                </div>
              </div>

              {showCustomImportOnStep1 && (
                <div className="rounded-xl border border-[#332c26] bg-[#1e1a17] p-4 space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={customPreconUrl}
                      onChange={(e) => setCustomPreconUrl(e.target.value)}
                      placeholder="Archidekt URL til start-precon..."
                      className="flex-1 rounded-lg border border-[#332c26] bg-[#151210] px-3 py-2 text-xs text-[#f3efe9] placeholder-[#786e65] focus:border-[#c6a36e] focus:outline-none"
                    />
                    <button
                      onClick={() => handleLoadCustomPrecon(true)}
                      className="rounded-lg bg-[#c6a36e] px-4 py-2 text-xs font-semibold text-[#181513]"
                    >
                      Hent fra Archidekt
                    </button>
                  </div>
                  <textarea
                    value={customPreconInput}
                    onChange={(e) => setCustomPreconInput(e.target.value)}
                    rows={3}
                    placeholder="Eller indsæt 100-korts tekstliste her..."
                    className="w-full rounded-lg border border-[#332c26] bg-[#151210] p-3 font-mono text-xs text-[#e7e2dc] placeholder-[#786e65] focus:border-[#c6a36e] focus:outline-none"
                  />
                  {customPreconInput.trim() && (
                    <button
                      onClick={() => handleLoadCustomPrecon(false)}
                      className="rounded-lg bg-[#c6a36e] px-4 py-2 text-xs font-semibold text-[#181513]"
                    >
                      Start med denne liste (0 pt)
                    </button>
                  )}
                </div>
              )}

              {/* Precon Search Bar */}
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#786e65]" />
                <input
                  type="text"
                  value={preconSearch}
                  onChange={(e) => setPreconSearch(e.target.value)}
                  placeholder='Søg blandt 186 officielle precons (f.eks. "Blood Rites", "Pantlaza", "Fallout", "Bloomburrow")...'
                  className="w-full rounded-xl border border-[#302924] bg-[#1e1a17] py-2.5 pr-4 pl-10 text-xs text-[#f3efe9] placeholder-[#786e65] focus:border-[#c6a36e] focus:outline-none sm:text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {filteredPrecons.map((p) => {
                  const cmdArt = getCommanderArtUrl(p.commanders[0]);
                  return (
                    <button
                      key={p.id}
                      onClick={() => openPreconPreview(p)}
                      className="group overflow-hidden rounded-2xl border border-[#2a2420] bg-[#1e1a17] text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-[#8c7048] hover:shadow-xl hover:shadow-black/50"
                    >
                      <div className="relative h-36 w-full overflow-hidden bg-[#151210]">
                        {cmdArt && (
                          <img
                            src={cmdArt}
                            alt={p.commanders[0] || p.name}
                            loading="lazy"
                            className="h-full w-full object-cover object-top transition duration-500 group-hover:scale-105"
                          />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-[#1e1a17] via-[#1e1a17]/15 to-transparent" />
                        <span className="absolute top-2.5 right-2.5 rounded-full bg-[#151210]/80 px-2 py-0.5 font-mono text-[11px] text-[#d6cec5] backdrop-blur-xs">
                          {p.date.slice(0, 4)}
                        </span>
                      </div>
                      <div className="px-4 pt-1 pb-3.5">
                        <div className="truncate text-sm font-semibold text-[#f3efe9]">
                          {p.name}
                        </div>
                        <div className="mt-0.5 truncate text-xs text-[#c6a36e]">
                          {p.commanders.join(' & ') || 'Commander'}
                        </div>
                        <div className="mt-1 truncate text-[11px] text-[#786e65]">
                          {p.set}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {/* =========================================================
            MIT DECK: UNIFIED DECKBUILDER, STATS & HIGH-RES PROXIES
           ========================================================= */}
        {(step === 'full' || step === 'build') && (
          <div className="space-y-6">
            {/* Top Action & Scope Bar */}
            <div className="flex flex-col gap-4 rounded-xl border border-[#2c2622] bg-[#1e1a17] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-[#f3efe9] sm:text-lg">
                      {stripStalePointsSuffix(saveModalName || selectedPreconTitle)}
                    </h2>
                    {viewingFriendOwner && (
                      <span className="rounded-md border border-[#4a3e32] bg-[#26201b] px-2 py-0.5 text-[11px] font-medium text-[#e7cba0]">
                        Skrivebeskyttet · {viewingFriendOwner}s deck
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-[#9c9186]">
                    {assembledFullDeck.totalCount} kort i alt · {totalCardsAdded} nye kort tilføjet ({totalPointsUsed.toFixed(1)} / {budgetLimit} pt
                    {totalCardsAdded > 0
                      ? ` · $${assembledFullDeck.upgradeUsd.toFixed(2)} / ~${Math.round(assembledFullDeck.upgradeUsd * 6.9)} kr.`
                      : ''}
                    ) · {totalCardsCut} kort taget ud
                    {assembledFullDeck.totalUsd > 0 && (
                      <span className="ml-1.5 text-[#b5aa9e]">
                        · Samlet deck: ${assembledFullDeck.totalUsd.toFixed(2)} (~{Math.round(assembledFullDeck.totalUsd * 6.9)} kr.)
                      </span>
                    )}
                    {assembledFullDeck.totalCount !== 100 && basePreconEntries.length > 0 && (
                      <span className="ml-2 text-[#e09f7d]">
                        ({assembledFullDeck.totalCount > 100
                          ? `mangler at tage ${assembledFullDeck.totalCount - 100} kort ud for at ramme 100`
                          : `mangler ${100 - assembledFullDeck.totalCount} kort for at ramme 100`})
                      </span>
                    )}
                  </p>
                </div>

                {/* Primary Export & High-Res Proxy Buttons */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {viewingFriendOwner && (
                    <button
                      onClick={handleCloneFriendDeckToMine}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#4a3e32] bg-[#26201c] px-3 py-2 font-medium text-[#e7cba0] hover:border-[#c6a36e]"
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      Lav min egen kopi
                    </button>
                  )}
                  <button
                    onClick={() => handlePrintProxies(true)}
                    disabled={cart.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#c6a36e] px-3.5 py-2 font-semibold text-[#181513] transition hover:bg-[#d4b37f] disabled:opacity-40"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Print Proxies (Kun nye kort)
                  </button>

                  <button
                    onClick={() => handlePrintProxies(false)}
                    disabled={
                      assembledFullDeck.totalCount === 0 || isPreparingProxies
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a322c] bg-[#26201c] px-3 py-2 font-medium text-[#e7e2dc] hover:border-[#52463d] disabled:opacity-40"
                  >
                    <Printer className="h-3.5 w-3.5 text-[#c6a36e]" />
                    {isPreparingProxies
                      ? 'Klargør 100 kort...'
                      : 'Proxies (Hele decket)'}
                  </button>

                  <button
                    onClick={
                      fullDeckScope === 'upgrades'
                        ? handleCopyNewCardsOnly
                        : handleCopyFull100Decklist
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#332c26] bg-[#181513] px-3 py-2 font-medium text-[#d6cec5] hover:border-[#4a4038]"
                  >
                    {copiedType === 'upgrades' || copiedType === 'full100' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#b7cfa3]" />
                        Kopieret!
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        {fullDeckScope === 'upgrades'
                          ? `Kopiér kun nye (${totalCardsAdded})`
                          : `Kopiér alle (${assembledFullDeck.totalCount})`}
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Quiet Toolbar: Scope (Hele Decket vs Kun Nye Kort) + Stats Toggle + View Mode */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#27221e] pt-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#151210] p-1">
                  <button
                    onClick={() => setFullDeckScope('all')}
                    className={`rounded-md px-3 py-1.5 font-medium transition ${
                      fullDeckScope === 'all'
                        ? 'bg-[#2e2722] text-[#f3efe9]'
                        : 'text-[#8c8278] hover:text-[#d6cec5]'
                    }`}
                  >
                    Hele decket ({assembledFullDeck.totalCount})
                  </button>
                  <button
                    onClick={() => setFullDeckScope('upgrades')}
                    className={`rounded-md px-3 py-1.5 font-medium transition ${
                      fullDeckScope === 'upgrades'
                        ? 'bg-[#2e2722] text-[#e7cba0]'
                        : 'text-[#8c8278] hover:text-[#d6cec5]'
                    }`}
                  >
                    Kun nye kort ({totalCardsAdded})
                  </button>
                  {totalCardsCut > 0 && (
                    <button
                      onClick={() => setShowCutCardsPanel(!showCutCardsPanel)}
                      className={`rounded-md px-3 py-1.5 font-medium transition ${
                        showCutCardsPanel
                          ? 'bg-[#3a2520] text-[#e09f94]'
                          : 'text-[#b58b82] hover:text-[#e09f94]'
                      }`}
                    >
                      Taget ud ({totalCardsCut})
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={fullDeckSort}
                    onChange={(e) => setFullDeckSort(e.target.value as any)}
                    aria-label="Sortér kort"
                    className="rounded-lg border border-[#2c2622] bg-[#181513] px-2.5 py-1.5 text-xs font-medium text-[#d6cec5] outline-none hover:border-[#4a3e32] focus:border-[#c6a36e]"
                  >
                    <option value="new">Sortér: Nye først</option>
                    <option value="points">Sortér: Point (højest)</option>
                    <option value="cmc">Sortér: Mana (lavest)</option>
                    <option value="name">Sortér: Navn (A–Å)</option>
                  </select>

                  <select
                    value={fullDeckGroup}
                    onChange={(e) => setFullDeckGroup(e.target.value as any)}
                    aria-label="Gruppér kort"
                    className="rounded-lg border border-[#2c2622] bg-[#181513] px-2.5 py-1.5 text-xs font-medium text-[#d6cec5] outline-none hover:border-[#4a3e32] focus:border-[#c6a36e]"
                  >
                    <option value="type">Gruppér: Korttype</option>
                    <option value="cmc">Gruppér: Mana-kurve</option>
                    <option value="origin">Gruppér: Nye vs. Precon</option>
                    <option value="none">Gruppér: Ingen</option>
                  </select>

                  <button
                    onClick={() => setShowDeckCheckPanel(!showDeckCheckPanel)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium transition ${
                      showDeckCheckPanel
                        ? 'border-[#4a3e32] bg-[#26201b] text-[#e7cba0]'
                        : 'border-[#2c2622] bg-[#181513] text-[#9c9186]'
                    }`}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Deck-Tjek
                  </button>

                  <button
                    onClick={() => setShowStatsPanel(!showStatsPanel)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium transition ${
                      showStatsPanel
                        ? 'border-[#4a3e32] bg-[#26201b] text-[#e7cba0]'
                        : 'border-[#2c2622] bg-[#181513] text-[#9c9186]'
                    }`}
                  >
                    <PieChart className="h-3.5 w-3.5" />
                    Deck- & Impact-Statistik
                  </button>

                  <div className="flex items-center gap-1 rounded-lg bg-[#151210] p-1">
                    <button
                      onClick={() => setFullDeckViewMode('categories')}
                      className={`rounded-md px-2.5 py-1 ${
                        fullDeckViewMode === 'categories'
                          ? 'bg-[#2e2722] text-[#f3efe9]'
                          : 'text-[#8c8278]'
                      }`}
                      title="Liste grupperet efter korttype"
                    >
                      <List className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => setFullDeckViewMode('gallery')}
                      className={`rounded-md px-2.5 py-1 ${
                        fullDeckViewMode === 'gallery'
                          ? 'bg-[#2e2722] text-[#f3efe9]'
                          : 'text-[#8c8278]'
                      }`}
                      title="Visuelt kort-galleri"
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {fullDeckLoadProgress && (
                <div className="text-xs text-[#c6a36e]">
                  Indlæser korttyper og billeder ({fullDeckLoadProgress.loaded}/
                  {fullDeckLoadProgress.total})...
                </div>
              )}

              {/* Subtle 2-Card Combo Notice on Mit Deck (whenever new upgrades introduce a 2-card combo) */}
              {detectedCombos.newUpgradeCombos.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#4a3b2c] bg-[#241d17] px-3.5 py-2 text-xs text-[#e7cba0]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">
                      2-korts combo fundet ({detectedCombos.newUpgradeCombos.length}):
                    </span>
                    {detectedCombos.newUpgradeCombos.map((c) => (
                      <a
                        key={c.id}
                        href={c.spellbookUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded bg-[#181513] px-2 py-0.5 text-[11px] text-[#d6cec5] hover:text-[#f3efe9]"
                      >
                        <span>{c.cards.join(' + ')}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ))}
                  </div>
                  {newComboSurcharge > 0 && (
                    <span className="font-mono font-semibold">
                      +{newComboSurcharge.toFixed(1)} pt tillæg
                    </span>
                  )}
                </div>
              )}

              {/* Collapsible Cut Precon Cards Panel (to view and undo removed cards!) */}
              {showCutCardsPanel && totalCardsCut > 0 && (
                <div className="space-y-2 rounded-xl border border-[#47312b] bg-[#1a1513] p-3.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#e09f94]">
                      Kort taget ud fra Start-Precon ({totalCardsCut})
                    </span>
                    <button
                      onClick={() => setShowCutCardsPanel(false)}
                      className="text-[#8c8278] hover:text-[#f3efe9]"
                    >
                      Skjul
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                    {Object.entries(cuts)
                      .filter(([, n]) => (n as number) > 0)
                      .sort(([a], [b]) => a.localeCompare(b))
                      .map(([name, cutQty]) => {
                        const entry = basePreconEntries.find((e) =>
                          sameCardName(e.name, name)
                        );
                        const cached =
                          resolvedPreconCards.get(name.toLowerCase()) ||
                          getCachedCard(name);
                        return (
                          <div
                            key={name}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[#573a32] bg-[#241917] px-3 py-1.5 text-[#d6a99e]"
                          >
                            <button
                              onClick={() => cached && setInspectedCard(cached)}
                              className="min-w-0 flex-1 truncate text-left line-through hover:text-[#f3efe9]"
                            >
                              {cutQty > 1 ? `${cutQty}× ` : ''}
                              {name}
                            </button>
                            {!viewingFriendOwner && (
                              <button
                                onClick={() =>
                                  togglePreconCut(
                                    entry?.name || name,
                                    entry?.count || (cutQty as number),
                                    Boolean(entry?.isCommander)
                                  )
                                }
                                className="shrink-0 rounded bg-[#2e201d] px-2 py-0.5 text-[11px] font-medium text-[#e7cba0] hover:bg-[#3d2925]"
                              >
                                Fortryd
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>

            {/* CALM DECK-TJEK, UPGRADE DIAGNOSIS & DEEP RULE 0 ANALYSIS PANEL */}
            {showDeckCheckPanel && assembledFullDeck.totalCount > 0 && (
              <DeckHealthCheckPanel
                cards={assembledFullDeck.allCards}
                beforeCards={beforeAfterSummary?.beforeCards || null}
                engineConfig={engineConfig}
                detectedCombos={detectedCombos}
                commanderNames={basePreconEntries
                  .filter((e) => e.isCommander)
                  .map((e) => e.name)}
                themes={
                  commanderEdhrec?.themes.map((t) => t.label) || []
                }
                newCardsAddedCount={totalCardsAdded}
                pointsUsed={totalPointsUsed}
                budgetLimit={budgetLimit}
              />
            )}

            {/* CALM VISUAL IMPACT & PIE/DONUT STATISTICS PANEL */}
            {showStatsPanel && assembledFullDeck.totalCount > 0 && (
              <DeckImpactStatsCard
                totalCards={assembledFullDeck.totalCount}
                newCardsCount={totalCardsAdded}
                upgradeImpact={assembledFullDeck.upgradeImpactSum}
                retainedImpact={assembledFullDeck.retainedImpactSum}
                upgradeUsd={assembledFullDeck.upgradeUsd}
                totalUsd={assembledFullDeck.totalUsd}
                allCards={assembledFullDeck.allCards}
                broadCounts={assembledFullDeck.broadCounts}
                beforeAfter={beforeAfterSummary}
              />
            )}

            {/* Inline Search & Add directly into Full Deck (with quick filters, color filter & approval workflow) */}
            {!viewingFriendOwner && basePreconEntries.length > 0 && (
              <div className="space-y-2.5 rounded-xl border border-[#2c2622] bg-[#1e1a17] p-3.5">
                <form
                  onSubmit={(e) => handleInlineDeckSearch(e)}
                  className="flex flex-wrap items-center gap-2"
                >
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#786e65]" />
                    <input
                      type="text"
                      value={inlineSearchQuery}
                      onChange={(e) => setInlineSearchQuery(e.target.value)}
                      placeholder='Søg og tilføj nye kort direkte til decket (f.eks. "Cultivate", "t:elf", "o:draw")...'
                      className="w-full rounded-lg border border-[#302924] bg-[#151210] py-2 pr-3 pl-9 text-xs text-[#f3efe9] placeholder-[#786e65] focus:border-[#c6a36e] focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isInlineSearching}
                    className="rounded-lg bg-[#c6a36e] px-3.5 py-2 text-xs font-semibold text-[#181513] hover:bg-[#d4b37f] disabled:opacity-60"
                  >
                    {isInlineSearching ? 'Søger...' : 'Søg'}
                  </button>
                  {inlineSearchResults.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setInlineSearchResults([]);
                        setInlineSearchQuery('');
                        setInlineSearchLabel(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#332c26] bg-[#181513] px-2.5 py-2 text-xs text-[#9c9186] hover:text-[#f3efe9]"
                    >
                      <X className="h-3.5 w-3.5" />
                      Luk
                    </button>
                  )}
                  {pendingApprovalNames.size > 0 && (
                    <button
                      type="button"
                      onClick={approveAllPendingCards}
                      className="rounded-lg border border-[#6e5a40] bg-[#2a231c] px-3 py-2 text-xs font-medium text-[#e7cba0] hover:bg-[#362c22]"
                    >
                      Godkend alle ({pendingApprovalNames.size})
                    </button>
                  )}
                </form>

                {/* Commander-Specific Theme & Synergy Tags (Official EDHREC + Deterministic Deck Fallback) */}
                {commanderEdhrec &&
                  (commanderEdhrec.themes.length > 0 ||
                    commanderEdhrec.highSynergyNames.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#2a241f] bg-[#181513] px-2.5 py-2 text-xs">
                      <span className="mr-1 text-[11px] font-medium text-[#c6a36e]">
                        Deckets temaer:
                      </span>
                      {commanderEdhrec.highSynergyNames.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleSelectCommanderTheme('high-synergy')}
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                            inlineSearchLabel?.startsWith('EDHREC:')
                              ? 'border-[#c6a36e] bg-[#2c241b] text-[#f3efe9]'
                              : 'border-[#4a3e32] bg-[#241e18] text-[#e7cba0] hover:border-[#c6a36e]'
                          }`}
                        >
                          ★ Højeste Synergi
                        </button>
                      )}
                      {commanderEdhrec.themes.map((t) => {
                        const active = inlineSearchLabel === `Tema: ${t.label}`;
                        return (
                          <button
                            key={t.label}
                            type="button"
                            onClick={() => handleSelectCommanderTheme(t)}
                            className={`rounded-md border px-2.5 py-1 text-[11px] transition ${
                              active
                                ? 'border-[#c6a36e] bg-[#2c241b] font-medium text-[#f3efe9]'
                                : 'border-[#332c26] bg-[#1e1a17] text-[#d6cec5] hover:border-[#5e4e3e] hover:text-[#f3efe9]'
                            }`}
                          >
                            {t.label}
                            {t.deckCount ? (
                              <span className="ml-1 font-mono text-[10px] text-[#8c8278]">
                                ({t.deckCount})
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}

                {/* Quick Search Chips + Commander Color Identity Filter */}
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {QUICK_SEARCH_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setInlineSearchQuery(preset.query);
                        handleInlineDeckSearch(
                          undefined,
                          preset.query,
                          `Filter: ${preset.label}`
                        );
                      }}
                      className="rounded-lg border border-[#2c2622] bg-[#181513] px-2.5 py-1 text-[11px] text-[#a89e93] transition hover:border-[#453b33] hover:text-[#f3efe9]"
                    >
                      {preset.label}
                    </button>
                  ))}

                  {commanderColorIdentity.length > 0 && (
                    <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#a89e93]">
                      <input
                        type="checkbox"
                        checked={filterByCommanderColors}
                        onChange={(e) =>
                          setFilterByCommanderColors(e.target.checked)
                        }
                        className="accent-[#c6a36e]"
                      />
                      Kun {commanderColorIdentity.join('')}
                    </label>
                  )}
                </div>

                {shopError && (
                  <div className="rounded-lg border border-[#573a32] bg-[#241917] px-3 py-2 text-xs text-[#e09f94]">
                    {shopError}
                  </div>
                )}

                {inlineSearchResults.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {inlineSearchLabel && (
                      <div className="text-[11px] text-[#b5aa9e]">
                        Viser forslag for <strong className="text-[#e7cba0]">{inlineSearchLabel}</strong> — klik på et kort for at læse det og tilføje:
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                      {inlineSearchResults.map((card) => {
                        const val = evaluateCardValue(card, engineConfig, false);
                        const alreadyInPrecon = basePreconEntries.some((e) =>
                          sameCardName(e.name, card.name)
                        );
                        return (
                          <button
                            key={card.name}
                            type="button"
                            onClick={() => setInspectedCard(card)}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[#2e2823] bg-[#181513] px-3 py-2 text-left text-xs transition hover:border-[#c6a36e] hover:bg-[#221d18]"
                          >
                            <span className="truncate font-medium text-[#f3efe9]">
                              {card.name}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-[#e7cba0]">
                              {alreadyInPrecon && !val.isBasicLand
                                ? 'I precon (0 pt)'
                                : `${val.points.toFixed(1)} pt · Vis`}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Decklist Display (Either Clean Categories or Visual Gallery) */}
            {assembledFullDeck.visibleCards.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#2f2924] p-10 text-center text-xs text-[#8c8278]">
                {fullDeckScope === 'upgrades'
                  ? 'Du har ikke tilføjet nogen nye upgrade-kort endnu.'
                  : 'Vælg først et deck på Trin 1.'}
              </div>
            ) : fullDeckViewMode === 'categories' ? (
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
                {assembledFullDeck.groups.map((grp) => (
                  <div
                    key={grp.category}
                    className="rounded-xl border border-[#2a2420] bg-[#1e1a17] p-4"
                  >
                    <div className="flex items-center justify-between border-b border-[#27221e] pb-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#a89e93]">
                        {grp.category}
                      </h3>
                      <span className="font-mono text-xs text-[#786e65]">
                        {grp.count}
                      </span>
                    </div>
                    <ul className="mt-2.5 space-y-1 text-xs">
                      {grp.items.map((item) => {
                        const isPending =
                          item.isUpgrade &&
                          pendingApprovalNames.has(item.name.toLowerCase());
                        return (
                          <li
                            key={item.name}
                            onClick={() => item.card && setInspectedCard(item.card)}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 transition hover:bg-[#26201c] ${
                              isPending
                                ? 'border border-[#8c7048]/60 bg-[#2a2219] text-[#f3efe9]'
                                : item.isUpgrade
                                ? 'text-[#f3efe9]'
                                : 'text-[#b5aa9e]'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2 truncate">
                              {item.isUpgrade && (
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    isPending
                                      ? 'bg-amber-400'
                                      : 'bg-[#c6a36e]'
                                  }`}
                                  title={
                                    isPending
                                      ? 'Tilføjelse — afventer godkendelse'
                                      : 'Nyt kort tilføjet'
                                  }
                                />
                              )}
                              <span className="font-mono text-[11px] text-[#786e65]">
                                {item.count}
                              </span>
                              <span className="truncate">{item.name}</span>
                            </span>
                            {isPending && !viewingFriendOwner ? (
                              <span
                                className="flex shrink-0 items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  onClick={() => approvePendingCard(item.name)}
                                  className="rounded bg-[#c6a36e] px-1.5 py-0.5 text-[10px] font-semibold text-[#181513] hover:bg-[#d4b37f]"
                                >
                                  Godkend
                                </button>
                                <button
                                  onClick={() => updateCartCount(item.name, -1)}
                                  className="rounded border border-[#573a32] px-1.5 py-0.5 text-[10px] text-[#e09f94] hover:bg-[#3a2520]"
                                >
                                  Fjern
                                </button>
                              </span>
                            ) : (
                              <span
                                className="flex shrink-0 items-center gap-1.5"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span
                                  className={`font-mono text-[11px] ${
                                    item.isUpgrade
                                      ? 'text-[#e7cba0]'
                                      : 'text-[#6e655d]'
                                  }`}
                                >
                                  {item.isUpgrade
                                    ? `${item.pointsCost.toFixed(1)} pt`
                                    : '0 pt'}
                                </span>
                                {!viewingFriendOwner &&
                                  (item.isUpgrade ? (
                                    <button
                                      onClick={() =>
                                        updateCartCount(item.name, -1)
                                      }
                                      className="rounded border border-[#573a32] px-1.5 py-0.5 text-[10px] text-[#e09f94] hover:bg-[#3a2520]"
                                    >
                                      Fjern
                                    </button>
                                  ) : (
                                    !item.isCommander && (
                                      <button
                                        onClick={() => {
                                          const baseEntry =
                                            basePreconEntries.find((e) =>
                                              sameCardName(e.name, item.name)
                                            );
                                          if (baseEntry) {
                                            togglePreconCut(
                                              baseEntry.name,
                                              baseEntry.count,
                                              baseEntry.isCommander
                                            );
                                          }
                                        }}
                                        className="rounded px-1.5 py-0.5 text-[10px] text-[#8c8278] hover:bg-[#2c2520] hover:text-[#f3efe9]"
                                      >
                                        Tag ud
                                      </button>
                                    )
                                  ))}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-6">
                {assembledFullDeck.groups.map((grp) => (
                  <div key={grp.category} className="space-y-3">
                    {fullDeckGroup !== 'none' && (
                      <div className="flex items-center justify-between border-b border-[#2a2420] pb-1.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#b5aa9e]">
                          {grp.category}
                        </h3>
                        <span className="font-mono text-xs text-[#786e65]">
                          {grp.count} kort
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                      {grp.items.map((item) => (
                        <div
                          key={item.name}
                          onClick={() => item.card && setInspectedCard(item.card)}
                          className={`group relative flex cursor-pointer flex-col rounded-xl border p-2.5 transition-all duration-200 ease-out hover:z-10 hover:-translate-y-0.5 hover:scale-[1.04] hover:border-[#8c7048] hover:shadow-xl hover:shadow-black/60 ${
                            item.isUpgrade
                              ? 'border-[#8c7048] bg-[#241f1b]'
                              : 'border-[#2a2420] bg-[#1e1a17]'
                          }`}
                        >
                          <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
                            <span className="truncate text-sm font-semibold text-[#f3efe9]">
                              {item.count > 1 ? `${item.count}× ` : ''}
                              {item.name}
                            </span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-xs font-medium ${
                                item.isUpgrade
                                  ? 'bg-[#c6a36e]/15 text-[#e7cba0]'
                                  : 'bg-[#2a2420] text-[#9c9186]'
                              }`}
                            >
                              {item.isUpgrade
                                ? `${item.pointsCost.toFixed(1)} pt`
                                : '0 pt'}
                            </span>
                          </div>
                          {item.card?.image_url || item.card?.highres_image_url ? (
                            <img
                              src={
                                item.card.image_url ||
                                getHighResScryfallPng(item.card)
                              }
                              alt={item.name}
                              loading="lazy"
                              decoding="async"
                              className="aspect-[2.5/3.5] w-full rounded-[12px] object-contain"
                            />
                          ) : (
                            <div className="flex aspect-[2.5/3.5] items-center justify-center rounded-lg bg-[#141210] p-2 text-center text-xs text-[#8c8278]">
                              {item.name}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* =========================================================
          PRECON PREVIEW MODAL: ARTWORK + ANALYSE + STRATEGI + DECKLISTE
         ========================================================= */}
      {previewPrecon && (() => {
        const analysis = buildPreconStrategySummary(
          previewPrecon,
          previewPreconCards
        );
        const cmdArt = getCommanderArtUrl(previewPrecon.commanders[0]);
        const sortedCards = [...previewPrecon.cards].sort((a, b) => {
          const aCmd = previewPrecon.commanders.some((c) =>
            sameCardName(c, a.name)
          );
          const bCmd = previewPrecon.commanders.some((c) =>
            sameCardName(c, b.name)
          );
          if (aCmd !== bCmd) return aCmd ? -1 : 1;
          return a.name.localeCompare(b.name);
        });

        return (
          <div
            onClick={() => setPreviewPrecon(null)}
            className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-black/80 p-4 backdrop-blur-xs"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="my-auto flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#3a322c] bg-[#1e1a17] shadow-2xl"
            >
              {/* Lush Commander Art Header */}
              <div className="relative h-44 shrink-0 overflow-hidden bg-[#151210]">
                {cmdArt && (
                  <img
                    src={cmdArt}
                    alt={previewPrecon.commanders[0] || previewPrecon.name}
                    className="h-full w-full object-cover object-top"
                  />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-[#1e1a17] via-[#1e1a17]/40 to-transparent" />
                <button
                  onClick={() => setPreviewPrecon(null)}
                  className="absolute top-3 right-3 rounded-lg bg-black/60 p-1.5 text-[#d6cec5] hover:bg-black/80 hover:text-white"
                  aria-label="Luk"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="absolute inset-x-0 bottom-0 px-6 pb-4">
                  <div className="text-xs font-medium text-[#e7cba0]">
                    {previewPrecon.set} · {previewPrecon.date.slice(0, 4)}
                  </div>
                  <h2 className="text-xl font-bold text-[#f3efe9] sm:text-2xl">
                    {previewPrecon.name}
                  </h2>
                  <p className="text-xs text-[#b5aa9e]">
                    Commander: {previewPrecon.commanders.join(' & ') || 'Ukendt'}
                  </p>
                </div>
              </div>

              {/* Scrollable Body: Analyse, Strategier & Deckliste */}
              <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
                {/* 1. Analyse & Forklaring */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#e7cba0]">
                      Hvad decket går ud på
                    </h3>
                    {isLoadingPreviewPrecon && (
                      <span className="text-[11px] text-[#8c8278]">
                        Analyserer kort...
                      </span>
                    )}
                  </div>
                  <p className="text-sm leading-relaxed text-[#d6cec5]">
                    {analysis.summary}
                  </p>
                  {previewEdhrec && previewEdhrec.themes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="mr-1 text-[11px] font-medium text-[#c6a36e]">
                        Populære temaer:
                      </span>
                      {previewEdhrec.themes.map((t) => (
                        <span
                          key={t.label}
                          className="rounded-md border border-[#332c26] bg-[#181513] px-2.5 py-0.5 text-[11px] text-[#e7e2dc]"
                        >
                          {t.label}
                          {t.deckCount ? (
                            <span className="ml-1 font-mono text-[10px] text-[#8c8278]">
                              ({t.deckCount})
                            </span>
                          ) : null}
                        </span>
                      ))}
                    </div>
                  )}
                  {analysis.loaded && (
                    <div className="grid grid-cols-2 gap-2 pt-2 sm:grid-cols-5">
                      {[
                        { label: 'Gns. Mana', value: analysis.avgCmc.toFixed(2) },
                        { label: 'Creatures', value: analysis.creatures },
                        { label: 'Spells', value: analysis.spells },
                        { label: 'Art./Ench.', value: analysis.nonCreaturePerms },
                        { label: 'Lands', value: analysis.lands },
                      ].map((stat) => (
                        <div
                          key={stat.label}
                          className="rounded-lg border border-[#2c2622] bg-[#181513] px-3 py-2 text-center"
                        >
                          <div className="font-mono text-sm font-semibold text-[#f3efe9]">
                            {stat.value}
                          </div>
                          <div className="text-[10px] text-[#8c8278]">
                            {stat.label}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 2. Mulige upgrade-retninger (strategier, ikke specifikke kort) */}
                {analysis.loaded && (
                  <div className="space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#e7cba0]">
                      Mulige upgrade-retninger
                    </h3>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {analysis.directions.map((dir) => (
                        <div
                          key={dir.title}
                          className="rounded-xl border border-[#2e2823] bg-[#181513] p-3.5"
                        >
                          <div className="text-xs font-semibold text-[#f3efe9]">
                            {dir.title}
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-[#9c9186]">
                            {dir.detail}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 3. Fuld 100-korts deckliste */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#e7cba0]">
                      Deckliste ({previewPrecon.cards.reduce((s, c) => s + c.count, 0)} kort)
                    </h3>
                    <span className="text-[11px] text-[#786e65]">
                      Klik på et kort for at se det i stor kvalitet
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1 rounded-xl border border-[#2c2622] bg-[#181513] p-3 text-xs sm:grid-cols-2 md:grid-cols-3">
                    {sortedCards.map((entry) => {
                      const isCmd = previewPrecon.commanders.some(
                        (c) => c.toLowerCase() === entry.name.toLowerCase()
                      );
                      const cached =
                        previewPreconCards.get(entry.name.toLowerCase()) ||
                        getCachedCard(entry.name);
                      return (
                        <button
                          key={entry.name}
                          onClick={() => cached && setInspectedCard(cached)}
                          className={`flex items-center gap-2 rounded-md px-2 py-1 text-left transition ${
                            cached
                              ? 'cursor-pointer hover:bg-[#26201c]'
                              : 'cursor-default'
                          } ${isCmd ? 'font-semibold text-[#e7cba0]' : 'text-[#b5aa9e]'}`}
                        >
                          <span className="w-4 shrink-0 font-mono text-[11px] text-[#6e655d]">
                            {entry.count}
                          </span>
                          <span className="truncate">{entry.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Sticky Footer Actions */}
              <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#2c2622] bg-[#1a1614] px-6 py-4">
                <button
                  onClick={() => setPreviewPrecon(null)}
                  className="rounded-lg border border-[#332c26] px-4 py-2 text-xs font-medium text-[#b5aa9e] hover:text-[#f3efe9]"
                >
                  Tilbage
                </button>
                <button
                  onClick={() => {
                    const chosen = previewPrecon;
                    setPreviewPrecon(null);
                    selectOfficialPrecon(chosen);
                  }}
                  className="rounded-lg bg-[#c6a36e] px-5 py-2 text-xs font-semibold text-[#181513] hover:bg-[#d4b37f]"
                >
                  Start opgradering (0.0 pt) →
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* =========================================================
          PROGRESSIVE DISCLOSURE MODAL: LARGE HIGH-RES PNG CARD SHOWCASE!
         ========================================================= */}
      {inspectedCard && inspectedValuation && (
        <div
          onClick={() => {
            setInspectedCard(null);
            setShowBackFaceInModal(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/85 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="my-auto flex w-full max-w-3xl flex-col items-center gap-6 rounded-2xl border border-[#3a322c] bg-[#211c19] p-5 shadow-2xl md:flex-row md:items-start md:p-6"
          >
            {/* Crystal-Clear Large 745x1040 Scryfall PNG Card */}
            <div className="flex flex-col items-center gap-2.5 shrink-0">
              {(inspectedCard.image_url || inspectedCard.highres_image_url) && (
                <img
                  key={`${inspectedCard.name}-${showBackFaceInModal ? 'back' : 'front'}`}
                  src={
                    showBackFaceInModal && inspectedCard.back_highres_image_url
                      ? inspectedCard.back_highres_image_url
                      : getHighResScryfallPng(inspectedCard)
                  }
                  onError={(e) => {
                    if (
                      !showBackFaceInModal &&
                      inspectedCard.image_url &&
                      e.currentTarget.src !== inspectedCard.image_url
                    ) {
                      e.currentTarget.src = inspectedCard.image_url;
                    }
                  }}
                  alt={inspectedCard.name}
                  className="w-[310px] sm:w-[372px] max-w-full rounded-[16px] shadow-2xl ring-1 ring-black/40"
                />
              )}
              {inspectedCard.back_highres_image_url && (
                <button
                  onClick={() => setShowBackFaceInModal(!showBackFaceInModal)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#3a322c] bg-[#181513] px-3 py-1.5 text-xs font-medium text-[#e7cba0] hover:border-[#c6a36e]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Vend kort ({showBackFaceInModal ? 'Vis forside' : 'Vis bagside'})
                </button>
              )}
            </div>

            {/* Right / Bottom: Calm Valuation & Card Breakdown */}
            <div className="flex w-full min-w-0 flex-1 flex-col justify-between self-stretch">
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-[#f3efe9] sm:text-lg">
                      {inspectedCard.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-[#9c9186]">
                      {inspectedCard.type_line}
                      {inspectedCard.set_name ? ` · ${inspectedCard.set_name}` : ''}
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      setInspectedCard(null);
                      setShowBackFaceInModal(false);
                    }}
                    className="rounded-lg p-1.5 text-[#8c8278] hover:bg-[#2c2520] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Point Breakdown */}
                <div className="mt-4 rounded-xl border border-[#2f2823] bg-[#181513] p-4 font-mono text-xs space-y-2 text-[#b5aa9e]">
                  <div className="flex justify-between">
                    <span>Laveste pris (${inspectedValuation.lowestUsd.toFixed(2)}):</span>
                    <span>+{inspectedValuation.priceScore.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Popularitet (#{inspectedCard.edhrec_rank ?? '—'}):</span>
                    <span>+{inspectedValuation.popularityScore.toFixed(2)}</span>
                  </div>
                  {!inspectedValuation.isLand && (
                    <div className="flex justify-between">
                      <span>Mana-hastighed (CMC {inspectedValuation.effectiveCmc}):</span>
                      <span>×{inspectedValuation.efficiencyMultiplier.toFixed(2)}</span>
                    </div>
                  )}
                  {inspectedValuation.bonusPoints > 0 && (
                    <div className="flex justify-between text-[#e7cba0]">
                      <span>Bracket / Fixing tillæg:</span>
                      <span>+{inspectedValuation.bonusPoints.toFixed(1)}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-[#2a2420] pt-2 text-sm font-semibold text-[#e7cba0]">
                    <span>
                      {(preconCountMap.get(inspectedCard.name.toLowerCase()) || 0) > 0 &&
                      !inspectedValuation.isBasicLand
                        ? 'I Start-Precon:'
                        : 'Upgrade-pris:'}
                    </span>
                    <span>
                      {(preconCountMap.get(inspectedCard.name.toLowerCase()) || 0) > 0 &&
                      !inspectedValuation.isBasicLand
                        ? '0.0 pt (Normalt ' + inspectedValuation.points.toFixed(1) + ' pt)'
                        : `${inspectedValuation.points.toFixed(1)} pt`}
                    </span>
                  </div>
                </div>

                {inspectedValuation.tags.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {inspectedValuation.tags.map((t) => (
                      <span
                        key={t.label}
                        title={t.detail}
                        className="rounded-md border border-[#362f29] bg-[#181513] px-2.5 py-1 text-[11px] text-[#b5aa9e]"
                      >
                        {t.label}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Action Button directly inside High-Res Card Modal when editing own deck! */}
              {!viewingFriendOwner && (
                <div className="mt-5 flex items-center justify-between gap-2 border-t border-[#2c2622] pt-4 text-xs">
                  {(() => {
                    const baseEntry = basePreconEntries.find((e) =>
                      sameCardName(e.name, inspectedCard.name)
                    );
                    const isInPrecon =
                      Boolean(baseEntry) && !inspectedValuation.isBasicLand;
                    const isCut = baseEntry
                      ? (cuts[baseEntry.name] || 0) >= baseEntry.count
                      : false;
                    const isInCart = cart.some((c) =>
                      sameCardName(c.card.name, inspectedCard.name)
                    );

                    if (isInPrecon && baseEntry) {
                      return (
                        <>
                          <span className="text-[#8c8278]">
                            {baseEntry.isCommander
                              ? 'Din Commander (0 pt)'
                              : isCut
                              ? 'Taget ud af decket'
                              : 'I din Start-Precon (0 pt)'}
                          </span>
                          {!baseEntry.isCommander && (
                            <button
                              onClick={() => {
                                togglePreconCut(
                                  baseEntry.name,
                                  baseEntry.count,
                                  baseEntry.isCommander
                                );
                                setInspectedCard(null);
                              }}
                              className={`rounded-lg px-4 py-2 font-medium ${
                                isCut
                                  ? 'bg-[#c6a36e] font-semibold text-[#181513] hover:bg-[#d4b37f]'
                                  : 'border border-[#573a32] bg-[#241917] text-[#e09f94] hover:bg-[#3a2520]'
                              }`}
                            >
                              {isCut ? 'Læg tilbage i decket' : 'Tag ud af decket'}
                            </button>
                          )}
                        </>
                      );
                    }

                    if (isInCart) {
                      return (
                        <>
                          <span className="text-[#8c8278]">
                            Tilføjet som opgradering
                          </span>
                          <button
                            onClick={() => {
                              updateCartCount(inspectedCard.name, -1);
                              setInspectedCard(null);
                            }}
                            className="rounded-lg border border-[#573a32] bg-[#241917] px-4 py-2 font-medium text-[#e09f94] hover:bg-[#3a2520]"
                          >
                            Fjern fra deck
                          </button>
                        </>
                      );
                    }

                    return (
                      <>
                        <span className="text-[#8c8278]">
                          Nyt upgrade-kort
                        </span>
                        <button
                          onClick={() => {
                            addPendingCardToDeck(inspectedCard);
                            setInspectedCard(null);
                          }}
                          className="rounded-lg bg-[#c6a36e] px-4 py-2 font-semibold text-[#181513] hover:bg-[#d4b37f]"
                        >
                          + Tilføj til deck ({inspectedValuation.points.toFixed(1)} pt)
                        </button>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =========================================================
          TOOLS & SETTINGS MODAL (GEAR ICON — OUT OF DAILY SIGHT)
         ========================================================= */}
      {showToolsModal && (
        <div
          onClick={() => setShowToolsModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#3a322c] bg-[#211c19] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#f3efe9]">
                Indstillinger & Værktøjer
              </h2>
              <button
                onClick={() => setShowToolsModal(false)}
                className="text-[#9c9186] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#161311] p-1 text-xs">
              {[
                { id: 'rules', label: 'Budget & Regler' },
                { id: 'autoscan', label: 'Auto-Scan Deck' },
                { id: 'backup', label: 'Navn & Backup' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setToolsTab(t.id as any)}
                  className={`rounded-md py-1.5 font-medium ${
                    toolsTab === t.id
                      ? 'bg-[#2e2722] text-[#f3efe9]'
                      : 'text-[#8c8278]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {toolsTab === 'rules' && (
              <div className="space-y-4 text-xs">
                <div>
                  <label className="font-medium text-[#b5aa9e]">
                    Upgrade Point-Budget
                  </label>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {BUDGET_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        onClick={() => setBudgetLimit(p.value)}
                        className={`rounded-lg border p-2.5 text-left ${
                          budgetLimit === p.value
                            ? 'border-[#c6a36e] bg-[#2b241d]'
                            : 'border-[#2f2823] bg-[#181513]'
                        }`}
                      >
                        <div className="font-semibold text-[#f3efe9]">
                          {p.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#8c8278]">
                          {p.desc}
                        </div>
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 flex items-center gap-3">
                    <span className="text-[#9c9186]">Brugerdefineret budget:</span>
                    <input
                      type="number"
                      value={budgetLimit}
                      onChange={(e) =>
                        setBudgetLimit(Math.max(1, Number(e.target.value) || 0))
                      }
                      className="w-24 rounded-lg border border-[#332c26] bg-[#151210] px-3 py-1.5 font-mono text-[#e7cba0]"
                    />
                  </div>
                </div>

                <div className="space-y-2 border-t border-[#2c2622] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#b5aa9e]">
                      Motor-parametre
                    </span>
                    <button
                      onClick={() => setEngineConfig(DEFAULT_ENGINE_CONFIG)}
                      className="inline-flex items-center gap-1 text-[#9c9186] hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" /> Nulstil
                    </button>
                  </div>

                  <label className="flex items-center justify-between rounded-lg bg-[#181513] px-3 py-2">
                    <span>Mana-effektivitet (×0.65 – ×1.10)</span>
                    <input
                      type="checkbox"
                      checked={engineConfig.includeEfficiency}
                      onChange={(e) =>
                        setEngineConfig({
                          ...engineConfig,
                          includeEfficiency: e.target.checked,
                        })
                      }
                      className="accent-[#c6a36e]"
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-lg bg-[#181513] px-3 py-2">
                    <span>84 EDHPowerLevel kort-overrides</span>
                    <input
                      type="checkbox"
                      checked={engineConfig.includeOverrides}
                      onChange={(e) =>
                        setEngineConfig({
                          ...engineConfig,
                          includeOverrides: e.target.checked,
                        })
                      }
                      className="accent-[#c6a36e]"
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-lg bg-[#181513] px-3 py-2">
                    <span>Bracket-tillæg (Fast Mana, Game Changers, Combos)</span>
                    <input
                      type="checkbox"
                      checked={engineConfig.includeBracketTax}
                      onChange={(e) =>
                        setEngineConfig({
                          ...engineConfig,
                          includeBracketTax: e.target.checked,
                        })
                      }
                      className="accent-[#c6a36e]"
                    />
                  </label>
                </div>
              </div>
            )}

            {toolsTab === 'autoscan' && (
              <div className="space-y-3 text-xs">
                <p className="text-[#9c9186]">
                  Sammenlign et færdigbygget Archidekt-deck eller en tekstliste mod din valgte Start-Precon ({selectedPreconTitle}) og træk automatisk alle nye kort ind.
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={upgradedArchidektUrl}
                    onChange={(e) => setUpgradedArchidektUrl(e.target.value)}
                    placeholder="https://archidekt.com/decks/..."
                    className="flex-1 rounded-lg border border-[#332c26] bg-[#151210] px-3 py-2 text-[#f3efe9]"
                  />
                  <button
                    onClick={() => handleRunAutoDiff(true)}
                    disabled={isRunningDiff}
                    className="rounded-lg bg-[#c6a36e] px-3.5 py-2 font-semibold text-[#181513]"
                  >
                    Scan URL
                  </button>
                </div>
                <textarea
                  value={upgradedInput}
                  onChange={(e) => setUpgradedInput(e.target.value)}
                  rows={5}
                  placeholder="Eller indsæt opgraderet 100-korts liste her..."
                  className="w-full rounded-lg border border-[#332c26] bg-[#151210] p-3 font-mono text-[#e7e2dc]"
                />
                {upgradedInput.trim() && (
                  <button
                    onClick={() => handleRunAutoDiff(false)}
                    disabled={isRunningDiff}
                    className="rounded-lg bg-[#c6a36e] px-4 py-2 font-semibold text-[#181513]"
                  >
                    Scan Tekstliste
                  </button>
                )}
                {diffMessage && (
                  <div className="rounded-lg bg-[#181513] p-2.5 text-[#e7cba0]">
                    {diffMessage}
                  </div>
                )}
              </div>
            )}

            {toolsTab === 'backup' && (
              <div className="space-y-4 text-xs">
                <div>
                  <label className="font-medium text-[#b5aa9e]">
                    Navngiv aktivt deck
                  </label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      type="text"
                      value={saveModalName}
                      onChange={(e) => setSaveModalName(e.target.value)}
                      placeholder={selectedPreconTitle}
                      className="flex-1 rounded-lg border border-[#332c26] bg-[#151210] px-3 py-2 text-[#f3efe9]"
                    />
                    <button
                      onClick={() => handleSaveBuild(false)}
                      className="rounded-lg bg-[#c6a36e] px-3.5 py-2 font-semibold text-[#181513]"
                    >
                      Gem
                    </button>
                    {activeBuildId && (
                      <button
                        onClick={() => handleSaveBuild(true)}
                        title="Gem som ny kopi"
                        className="rounded-lg border border-[#3a322c] px-3 py-2 text-[#d6cec5]"
                      >
                        <FilePlus2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 border-t border-[#2c2622] pt-3">
                  <button
                    onClick={handleExportBuildsJson}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#332c26] bg-[#181513] px-3 py-2 text-[#d6cec5]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Eksportér Backup (.json)
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#332c26] bg-[#181513] px-3 py-2 text-[#d6cec5]">
                    <Upload className="h-3.5 w-3.5" />
                    Importér (.json)
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={handleImportBuildsJson}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =========================================================
          PLAYER LOGIN MODAL
         ========================================================= */}
      {showLoginModal && (
        <div
          onClick={() => setShowLoginModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-[#3a322c] bg-[#211c19] p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#f3efe9]">
                Log ind / Opret profil
              </h2>
              <button
                onClick={() => setShowLoginModal(false)}
                className="text-[#8c8278] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-[#9c9186]">
              Brug dit navn og en 4+ cifret PIN-kode for at gemme dine decks i skyen.
            </p>
            <form onSubmit={handlePlayerLoginSubmit} className="mt-4 space-y-3">
              <input
                type="text"
                required
                value={loginUsernameInput}
                onChange={(e) => setLoginUsernameInput(e.target.value)}
                placeholder="Spillernavn (f.eks. Jacob)"
                className="w-full rounded-xl border border-[#332c26] bg-[#151210] px-3.5 py-2.5 text-sm text-[#f3efe9] focus:border-[#c6a36e] focus:outline-none"
              />
              <input
                type="password"
                required
                value={loginPinInput}
                onChange={(e) => setLoginPinInput(e.target.value)}
                placeholder="PIN-kode (mindst 4 tegn)"
                className="w-full rounded-xl border border-[#332c26] bg-[#151210] px-3.5 py-2.5 text-sm text-[#f3efe9] focus:border-[#c6a36e] focus:outline-none"
              />
              {loginError && (
                <div className="text-xs text-[#e08677]">{loginError}</div>
              )}
              <button
                type="submit"
                disabled={isLoggingIn}
                className="w-full rounded-xl bg-[#c6a36e] py-2.5 text-xs font-semibold text-[#181513] hover:bg-[#d4b37f] disabled:opacity-50"
              >
                {isLoggingIn ? 'Logger ind...' : 'Log ind'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function countDeckPillars(
  items: { card?: EngineCardInput; count: number }[]
): { ramp: number; draw: number; removal: number } {
  let ramp = 0;
  let draw = 0;
  let removal = 0;
  for (const { card: c, count } of items) {
    if (!c) continue;
    const tl = (c.type_line || '').toLowerCase();
    if (tl.includes('land')) continue;
    const ot = (c.oracle_text || '').toLowerCase();

    if (
      ot.includes('add {') ||
      (ot.includes('search your library for') && ot.includes('land')) ||
      ot.includes('treasure token')
    ) {
      ramp += count;
    }
    if (
      ot.includes('draw a card') ||
      ot.includes('draw two') ||
      ot.includes('draw three') ||
      ot.includes('draw x') ||
      ot.includes('draw cards') ||
      (ot.includes('exile the top') && ot.includes('you may play'))
    ) {
      draw += count;
    }
    if (
      ot.includes('destroy all') ||
      ot.includes('exile all') ||
      ot.includes('all creatures get -') ||
      ot.includes('each player sacrifices') ||
      ot.includes('destroy target') ||
      ot.includes('exile target') ||
      ot.includes('counter target') ||
      (ot.includes('return target') && ot.includes("owner's hand"))
    ) {
      removal += count;
    }
  }
  return { ramp, draw, removal };
}

/**
 * Calm SVG Donut / Pie Chart + Pricing + edhpowerlevel.com-inspired Charts Panel
 * Row 1:
 *  1) Donut Chart of Upgrade Impact Share + Price of New Upgrades (USD & ~DKK)
 *  2) Donut Chart of Card Type composition (Creatures, Spells, Artifacts/Ench, Lands)
 *  3) Before -> After Power Level, Deck Score, Avg CMC, Total Mana Value & Full Deck Price
 * Row 2 (3 edhpowerlevel.com-style charts in Varm Espresso):
 *  4) Mana Curve Stacked Bar Chart (0..6+) with Precon vs New Upgrades + Tipping Point badge
 *  5) Color Balance: Mana Pip Demand vs Land/Rock Production (W/U/B/R/G)
 *  6) Strength & Flow Profile (Before vs After bars for Efficiency %, Ramp, Draw & Removal)
 */
function DeckImpactStatsCard({
  totalCards,
  newCardsCount,
  upgradeImpact,
  retainedImpact,
  upgradeUsd,
  totalUsd,
  allCards,
  broadCounts,
  beforeAfter,
}: {
  totalCards: number;
  newCardsCount: number;
  upgradeImpact: number;
  retainedImpact: number;
  upgradeUsd: number;
  totalUsd: number;
  allCards: {
    name: string;
    count: number;
    isUpgrade: boolean;
    category: string;
    card?: EngineCardInput;
  }[];
  broadCounts: {
    Creatures: number;
    Spells: number;
    'Artifacts & Ench.': number;
    Lands: number;
  };
  beforeAfter: {
    before: ReturnType<typeof evaluateFullDeck>;
    after: ReturnType<typeof evaluateFullDeck>;
    beforeCards: { card: EngineCardInput; count: number }[];
    afterCards: { card: EngineCardInput; count: number }[];
    beforeUsd: number;
    afterUsd: number;
  } | null;
}) {
  const totalImp = Math.max(1, upgradeImpact + retainedImpact);
  const upgImpSharePct = Math.round((upgradeImpact / totalImp) * 100);
  const newCardsSharePct = Math.round(
    (newCardsCount / Math.max(1, totalCards)) * 100
  );

  // SVG Donut helper (r = 15.9155 => circumference = 100!)
  const typeSlices = [
    { label: 'Creatures', count: broadCounts.Creatures, color: '#c6a36e' },
    { label: 'Spells', count: broadCounts.Spells, color: '#8f9e8b' },
    {
      label: 'Artifacts/Ench.',
      count: broadCounts['Artifacts & Ench.'],
      color: '#a3826c',
    },
    { label: 'Lands', count: broadCounts.Lands, color: '#594e45' },
  ];

  let cumulativePct = 0;
  const donutSegments = typeSlices.map((s) => {
    const pct = (s.count / Math.max(1, totalCards)) * 100;
    const offset = 25 - cumulativePct;
    cumulativePct += pct;
    return { ...s, pct, offset };
  });

  const plDelta = beforeAfter
    ? beforeAfter.after.powerLevel - beforeAfter.before.powerLevel
    : 0;
  const scoreDelta = beforeAfter
    ? beforeAfter.after.score - beforeAfter.before.score
    : 0;
  const usdDelta = beforeAfter
    ? beforeAfter.afterUsd - beforeAfter.beforeUsd
    : 0;

  // --- CHART 1: MANA CURVE (0, 1, 2, 3, 4, 5, 6+) ---
  const curveLabels = ['0', '1', '2', '3', '4', '5', '6+'];
  const curveBase = [0, 0, 0, 0, 0, 0, 0];
  const curveNew = [0, 0, 0, 0, 0, 0, 0];

  for (const item of allCards) {
    const c = item.card;
    if (!c) continue;
    if ((c.type_line || '').toLowerCase().includes('land')) continue;
    const bucket = Math.min(6, Math.max(0, Math.floor(c.cmc || 0)));
    if (item.isUpgrade) curveNew[bucket] += item.count;
    else curveBase[bucket] += item.count;
  }
  const maxCurveBar = Math.max(
    1,
    ...curveLabels.map((_, idx) => curveBase[idx] + curveNew[idx])
  );
  const tippingBucket = beforeAfter
    ? Math.min(6, Math.max(0, Math.round(beforeAfter.after.tippingPoint)))
    : -1;

  // --- CHART 2: COLOR BALANCE (MANA PIPS DEMAND VS MANA PRODUCTION) ---
  const COLOR_META: {
    code: 'W' | 'U' | 'B' | 'R' | 'G';
    name: string;
    barColor: string;
  }[] = [
    { code: 'W', name: 'Hvid (W)', barColor: '#e6dec8' },
    { code: 'U', name: 'Blå (U)', barColor: '#7ea6c2' },
    { code: 'B', name: 'Sort (B)', barColor: '#9c89a8' },
    { code: 'R', name: 'Rød (R)', barColor: '#c97b6b' },
    { code: 'G', name: 'Grøn (G)', barColor: '#88ad82' },
  ];
  const pipDemand: Record<'W' | 'U' | 'B' | 'R' | 'G', number> = {
    W: 0,
    U: 0,
    B: 0,
    R: 0,
    G: 0,
  };
  const manaProd: Record<'W' | 'U' | 'B' | 'R' | 'G', number> = {
    W: 0,
    U: 0,
    B: 0,
    R: 0,
    G: 0,
  };

  for (const item of allCards) {
    const c = item.card;
    if (!c) continue;
    const tl = (c.type_line || '').toLowerCase();
    const isLand = tl.includes('land');

    // Count casting cost pips on spells
    if (!isLand && c.mana_cost) {
      const symbols = c.mana_cost.match(/\{[^}]+\}/g) || [];
      for (const sym of symbols) {
        const inner = sym.slice(1, -1).toUpperCase();
        const matched = (['W', 'U', 'B', 'R', 'G'] as const).filter((col) =>
          inner.includes(col)
        );
        if (matched.length === 1) {
          pipDemand[matched[0]] += item.count;
        } else if (matched.length > 1) {
          // Hybrid pip: split weight evenly
          for (const col of matched) {
            pipDemand[col] += (0.5 * item.count);
          }
        }
      }
    }

    // Count mana production from lands & non-land mana producers (rocks/dorks)
    const ot = (c.oracle_text || '').toLowerCase();
    const prodSet = new Set<'W' | 'U' | 'B' | 'R' | 'G'>();
    if (Array.isArray(c.produced_mana)) {
      for (const pm of c.produced_mana) {
        const up = String(pm).toUpperCase();
        if (up === 'W' || up === 'U' || up === 'B' || up === 'R' || up === 'G') {
          prodSet.add(up);
        }
      }
    }
    if (prodSet.size === 0 && (isLand || ot.includes('add '))) {
      if (tl.includes('plains') || ot.includes('{w}')) prodSet.add('W');
      if (tl.includes('island') || ot.includes('{u}')) prodSet.add('U');
      if (tl.includes('swamp') || ot.includes('{b}')) prodSet.add('B');
      if (tl.includes('mountain') || ot.includes('{r}')) prodSet.add('R');
      if (tl.includes('forest') || ot.includes('{g}')) prodSet.add('G');
      if (ot.includes('one mana of any color') || ot.includes('mana of any color')) {
        (['W', 'U', 'B', 'R', 'G'] as const).forEach((col) => {
          if ((c.color_identity || []).includes(col) || isLand) prodSet.add(col);
        });
      }
    }
    // Weight lands at 1.0 and non-land mana rocks/dorks at 0.5
    const weight = isLand ? 1 : 0.5;
    prodSet.forEach((col) => {
      manaProd[col] += item.count * weight;
    });
  }

  const totalPipSum = Object.values(pipDemand).reduce((a, b) => a + b, 0);
  const totalProdSum = Object.values(manaProd).reduce((a, b) => a + b, 0);
  const activeColors = COLOR_META.filter(
    (m) => pipDemand[m.code] > 0 || manaProd[m.code] > 0
  );

  // --- CHART 3: STRENGTH & FLOW PROFILE (BEFORE VS AFTER BARS) ---
  const beforePillars = beforeAfter
    ? countDeckPillars(beforeAfter.beforeCards)
    : null;
  const afterPillars = countDeckPillars(allCards);

  const profileRows = [
    {
      label: 'Mana Efficiency',
      beforeVal: beforeAfter ? Math.round(beforeAfter.before.efficiency * 10) : null,
      afterVal: beforeAfter ? Math.round(beforeAfter.after.efficiency * 10) : 0,
      maxVal: 100,
      suffix: '%',
    },
    {
      label: 'Ramp (Mana)',
      beforeVal: beforePillars ? beforePillars.ramp : null,
      afterVal: afterPillars.ramp,
      maxVal: 16,
      suffix: '',
    },
    {
      label: 'Korttræk (Draw)',
      beforeVal: beforePillars ? beforePillars.draw : null,
      afterVal: afterPillars.draw,
      maxVal: 16,
      suffix: '',
    },
    {
      label: 'Svar & Removal',
      beforeVal: beforePillars ? beforePillars.removal : null,
      afterVal: afterPillars.removal,
      maxVal: 16,
      suffix: '',
    },
  ];

  return (
    <div className="space-y-4 rounded-xl border border-[#2c2622] bg-[#1e1a17] p-5">
      {/* ROW 1: Impact + Pricing, Composition Donut, Before -> After Metrics */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* 1. Upgrade Impact Share Donut + Added Cards Price */}
        <div className="flex items-center gap-4">
          <div className="relative h-20 w-20 shrink-0">
            <svg viewBox="0 0 36 36" className="h-20 w-20">
              <circle
                cx="18"
                cy="18"
                r="15.9155"
                fill="none"
                stroke="#332c26"
                strokeWidth="3.8"
              />
              <circle
                cx="18"
                cy="18"
                r="15.9155"
                fill="none"
                stroke="#c6a36e"
                strokeWidth="3.8"
                strokeDasharray={`${upgImpSharePct} ${100 - upgImpSharePct}`}
                strokeDashoffset="25"
                strokeLinecap="round"
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="font-mono text-xs font-bold text-[#e7cba0]">
                {upgImpSharePct}%
              </span>
            </div>
          </div>
          <div className="text-xs">
            <div className="font-semibold text-[#f3efe9]">
              De nye korts Impact & Pris
            </div>
            <p className="mt-1 leading-relaxed text-[#9c9186]">
              Dine <strong>{newCardsCount} nye kort</strong> ({newCardsSharePct}% af decket) leverer{' '}
              <strong className="text-[#e7cba0]">{upgImpSharePct}%</strong> af deckets samlede kortstyrke.
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span className="rounded bg-[#161311] px-2 py-0.5 text-[#e7cba0]">
                Nye kort: ${upgradeUsd.toFixed(2)} (~{Math.round(upgradeUsd * 6.9)} kr.)
              </span>
            </div>
          </div>
        </div>

        {/* 2. Deck Composition Pie/Donut */}
        <div className="flex items-center gap-4 border-t border-[#27221e] pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-4">
          <div className="relative h-20 w-20 shrink-0">
            <svg viewBox="0 0 36 36" className="h-20 w-20">
              {donutSegments.map((seg) => (
                <circle
                  key={seg.label}
                  cx="18"
                  cy="18"
                  r="15.9155"
                  fill="none"
                  stroke={seg.color}
                  strokeWidth="3.8"
                  strokeDasharray={`${seg.pct} ${100 - seg.pct}`}
                  strokeDashoffset={seg.offset}
                />
              ))}
            </svg>
            <div className="absolute inset-0 flex items-center justify-center font-mono text-[11px] text-[#d6cec5]">
              {totalCards}
            </div>
          </div>
          <div className="flex-1 space-y-1 text-xs">
            <div className="font-semibold text-[#f3efe9]">Kortfordeling</div>
            {typeSlices.map((s) => (
              <div
                key={s.label}
                className="flex items-center justify-between text-[11px] text-[#a89e93]"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  {s.label}
                </span>
                <span className="font-mono text-[#e7e2dc]">{s.count}</span>
              </div>
            ))}
          </div>
        </div>

        {/* 3. Before -> After Power Level, Mana Curve & Full Deck Price */}
        <div className="flex flex-col justify-center space-y-1.5 border-t border-[#27221e] pt-4 text-xs md:border-t-0 md:border-l md:pt-0 md:pl-4">
          <div className="font-semibold text-[#f3efe9]">
            Før → Efter Opgradering
          </div>
          {beforeAfter ? (
            <>
              <div className="flex items-baseline justify-between">
                <span className="text-[#9c9186]">Power Level:</span>
                <span className="font-mono">
                  <span className="text-[#9c9186]">
                    {beforeAfter.before.powerLevel.toFixed(2)}
                  </span>{' '}
                  →{' '}
                  <strong className="text-[#e7cba0]">
                    {beforeAfter.after.powerLevel.toFixed(2)}
                  </strong>{' '}
                  <span
                    className={
                      plDelta >= 0 ? 'text-[#b7cfa3]' : 'text-[#d6a99e]'
                    }
                  >
                    ({plDelta >= 0 ? '+' : ''}
                    {plDelta.toFixed(2)})
                  </span>
                </span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-[#9c9186]">Samlet Deck-Score:</span>
                <span className="font-mono">
                  <span className="text-[#9c9186]">
                    {beforeAfter.before.score.toFixed(0)}
                  </span>{' '}
                  →{' '}
                  <strong className="text-[#f3efe9]">
                    {beforeAfter.after.score.toFixed(0)}
                  </strong>{' '}
                  <span className="text-[#b7cfa3]">
                    ({scoreDelta >= 0 ? '+' : ''}
                    {scoreDelta.toFixed(0)})
                  </span>
                </span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-[#9c9186]">Gns. Mana / Total MV:</span>
                <span className="font-mono text-[#d6cec5]">
                  {beforeAfter.before.avgCmc.toFixed(2)} →{' '}
                  <strong>{beforeAfter.after.avgCmc.toFixed(2)}</strong>
                  <span className="ml-1.5 text-[11px] text-[#8c8278]">
                    (MV {beforeAfter.after.totalManaValue})
                  </span>
                </span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="text-[#9c9186]">Samlet Deck-Pris:</span>
                <span className="font-mono text-[#d6cec5]">
                  <span className="text-[#9c9186]">
                    ${beforeAfter.beforeUsd.toFixed(0)}
                  </span>{' '}
                  →{' '}
                  <strong className="text-[#e7cba0]">
                    ${beforeAfter.afterUsd.toFixed(2)}
                  </strong>{' '}
                  <span className="text-[11px] text-[#8c8278]">
                    (~{Math.round(beforeAfter.afterUsd * 6.9)} kr.
                    {usdDelta !== 0
                      ? `, ${usdDelta >= 0 ? '+' : ''}$${usdDelta.toFixed(1)}`
                      : ''}
                    )
                  </span>
                </span>
              </div>
            </>
          ) : (
            <>
              {totalUsd > 0 && (
                <div className="flex items-baseline justify-between">
                  <span className="text-[#9c9186]">Samlet Deck-Pris:</span>
                  <span className="font-mono text-[#e7cba0]">
                    ${totalUsd.toFixed(2)} (~{Math.round(totalUsd * 6.9)} kr.)
                  </span>
                </div>
              )}
              <p className="text-[11px] text-[#8c8278]">
                Henter preconens kortdata for at beregne Før → Efter grafer...
              </p>
            </>
          )}
        </div>
      </div>

      {/* ROW 2: 3 EDHPOWERLEVEL-INSPIRED CHARTS (MANA CURVE, COLOR BALANCE, FLOW PROFILE) */}
      <div className="grid grid-cols-1 gap-4 border-t border-[#27221e] pt-4 md:grid-cols-3">
        {/* CHART 1: MANA CURVE + TIPPING POINT */}
        <div className="flex flex-col justify-between rounded-lg border border-[#28221e] bg-[#181513] p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#f3efe9]">
              Mana-Kurve & Tipping Point
            </span>
            {tippingBucket >= 0 && (
              <span
                className="rounded bg-[#26201a] px-1.5 py-0.5 font-mono text-[10px] text-[#e7cba0]"
                title="Det mana-trin hvor 65% af deckets samlede kortstyrke er online (edhpowerlevel.com)"
              >
                65% ved {tippingBucket >= 6 ? '6+' : tippingBucket} mana
              </span>
            )}
          </div>

          <div className="mt-3 flex h-28 items-end justify-between gap-2 px-1">
            {curveLabels.map((lbl, idx) => {
              const baseCnt = curveBase[idx];
              const newCnt = curveNew[idx];
              const sum = baseCnt + newCnt;
              const basePct = (baseCnt / maxCurveBar) * 100;
              const newPct = (newCnt / maxCurveBar) * 100;
              const isTipping = idx === tippingBucket;

              return (
                <div
                  key={lbl}
                  className="flex h-full flex-1 flex-col items-center justify-end"
                >
                  <span className="mb-1 font-mono text-[10px] text-[#9c9186]">
                    {sum > 0 ? sum : ''}
                  </span>
                  <div className="flex h-20 w-full max-w-[24px] flex-col justify-end overflow-hidden rounded-t bg-[#221d19]">
                    {newCnt > 0 && (
                      <div
                        style={{ height: `${newPct}%` }}
                        className="w-full bg-[#c6a36e] transition-all"
                        title={`${newCnt} nye kort ved ${lbl} mana`}
                      />
                    )}
                    {baseCnt > 0 && (
                      <div
                        style={{ height: `${basePct}%` }}
                        className={`w-full transition-all ${
                          isTipping ? 'bg-[#7d6954]' : 'bg-[#594e45]'
                        }`}
                        title={`${baseCnt} precon-kort ved ${lbl} mana`}
                      />
                    )}
                  </div>
                  <span
                    className={`mt-1 font-mono text-[10px] ${
                      isTipping
                        ? 'font-bold text-[#e7cba0]'
                        : 'text-[#8c8278]'
                    }`}
                  >
                    {lbl}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="mt-2 flex items-center justify-between text-[10px] text-[#8c8278]">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-xs bg-[#594e45]" />
              Precon
              <span className="ml-1.5 inline-block h-2 w-2 rounded-xs bg-[#c6a36e]" />
              Nye kort
            </span>
            <span>Uden lands</span>
          </div>
        </div>

        {/* CHART 2: COLOR BALANCE (DEMAND VS PRODUCTION) */}
        <div className="flex flex-col justify-between rounded-lg border border-[#28221e] bg-[#181513] p-3.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#f3efe9]">
              Farvebalance (Behov vs. Kilder)
            </span>
          </div>

          {activeColors.length === 0 ? (
            <div className="py-8 text-center text-[11px] text-[#786e65]">
              Farveløst deck (eller indlæser symboler...)
            </div>
          ) : (
            <div className="my-2 space-y-2.5">
              {activeColors.map((col) => {
                const demPct =
                  totalPipSum > 0
                    ? Math.round((pipDemand[col.code] / totalPipSum) * 100)
                    : 0;
                const prodPct =
                  totalProdSum > 0
                    ? Math.round((manaProd[col.code] / totalProdSum) * 100)
                    : 0;
                const diff = prodPct - demPct;

                return (
                  <div key={col.code} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="flex items-center gap-1.5 font-medium text-[#d6cec5]">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: col.barColor }}
                        />
                        {col.name}
                      </span>
                      <span className="font-mono text-[10px] text-[#9c9186]">
                        Behov {demPct}% · Kilder {prodPct}%
                        {Math.abs(diff) >= 12 && (
                          <span
                            className={`ml-1 ${
                              diff < 0 ? 'text-[#e09f7d]' : 'text-[#b7cfa3]'
                            }`}
                          >
                            ({diff > 0 ? `+${diff}%` : `${diff}%`})
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="space-y-0.5">
                      <div
                        className="h-1.5 w-full overflow-hidden rounded-full bg-[#241f1b]"
                        title={`Mana-symboler på kort: ${demPct}%`}
                      >
                        <div
                          className="h-full rounded-full opacity-90"
                          style={{
                            width: `${demPct}%`,
                            backgroundColor: col.barColor,
                          }}
                        />
                      </div>
                      <div
                        className="h-1 w-full overflow-hidden rounded-full bg-[#241f1b]"
                        title={`Mana-kilder (lands & rocks): ${prodPct}%`}
                      >
                        <div
                          className="h-full rounded-full opacity-50"
                          style={{
                            width: `${prodPct}%`,
                            backgroundColor: col.barColor,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="text-[10px] text-[#8c8278]">
            Øverste streg = kortenes symboler · Nederste = lands/rocks
          </div>
        </div>

        {/* CHART 3: STRENGTH & FLOW PROFILE (BEFORE -> AFTER BARS) */}
        <div className="flex flex-col justify-between rounded-lg border border-[#28221e] bg-[#181513] p-3.5 text-xs">
          <div className="font-semibold text-[#f3efe9]">
            Styrke- & Flow-Profil (Før → Nu)
          </div>

          <div className="my-2 space-y-2.5">
            {profileRows.map((row) => {
              const beforePct =
                row.beforeVal !== null
                  ? Math.min(100, Math.round((row.beforeVal / row.maxVal) * 100))
                  : 0;
              const afterPct = Math.min(
                100,
                Math.round((row.afterVal / row.maxVal) * 100)
              );

              return (
                <div key={row.label} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#d6cec5]">{row.label}</span>
                    <span className="font-mono text-[11px]">
                      {row.beforeVal !== null && row.beforeVal !== row.afterVal ? (
                        <>
                          <span className="text-[#8c8278]">
                            {row.beforeVal}
                            {row.suffix}
                          </span>{' '}
                          →{' '}
                          <strong className="text-[#e7cba0]">
                            {row.afterVal}
                            {row.suffix}
                          </strong>
                        </>
                      ) : (
                        <strong className="text-[#e7e2dc]">
                          {row.afterVal}
                          {row.suffix}
                        </strong>
                      )}
                    </span>
                  </div>
                  <div className="relative h-2 w-full overflow-hidden rounded-full bg-[#241f1b]">
                    {row.beforeVal !== null && (
                      <div
                        className="absolute inset-y-0 left-0 rounded-full bg-[#594e45]"
                        style={{ width: `${beforePct}%` }}
                      />
                    )}
                    <div
                      className="relative h-full rounded-full bg-[#c6a36e]/85 transition-all"
                      style={{ width: `${afterPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="text-[10px] text-[#8c8278]">
            Sammenligner dit nuværende deck med original-preconen
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Calm 2-Tab EDH Health Check + Deep Before/After Upgrade Analysis & Rule 0 Panel ("Deck-Tjek")
 * Inspired by DeckDisclosurePanel, DeckAdvancedStats & DeckReports.
 */
function DeckHealthCheckPanel({
  cards,
  beforeCards,
  engineConfig,
  detectedCombos,
  commanderNames,
  themes,
  newCardsAddedCount,
  pointsUsed,
  budgetLimit,
}: {
  cards: {
    name: string;
    count: number;
    isCommander?: boolean;
    card?: EngineCardInput;
    category: string;
  }[];
  beforeCards: {
    card: EngineCardInput;
    count: number;
    isCommander?: boolean;
  }[] | null;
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
}) {
  const [tab, setTab] = useState<'flow' | 'deep'>('flow');
  const [copiedPitch, setCopiedPitch] = useState(false);

  const deep = useMemo(
    () =>
      buildDeepUpgradeAnalysis({
        afterItems: cards,
        beforeItems: beforeCards,
        engineConfig,
        detectedCombos,
        commanderNames,
        themes,
        newCardsAddedCount,
        pointsUsed,
        budgetLimit,
      }),
    [
      cards,
      beforeCards,
      engineConfig,
      detectedCombos,
      commanderNames,
      themes,
      newCardsAddedCount,
      pointsUsed,
      budgetLimit,
    ]
  );

  const { after, before } = deep;

  if (after.resolvedCards < 40) {
    return (
      <div className="rounded-xl border border-[#2c2622] bg-[#1e1a17] p-4 text-xs text-[#9c9186]">
        Analyserer korttekst for at tjekke Flow, Roller, Commander Bracket og dine opgraderinger...
      </div>
    );
  }

  type Status = 'ok' | 'warn' | 'low';
  const formatDelta = (nowVal: number, oldVal?: number) => {
    if (oldVal === undefined) return '';
    const d = nowVal - oldVal;
    if (d === 0) return '';
    return d > 0 ? ` (+${d})` : ` (${d})`;
  };

  const pillars: {
    label: string;
    value: string;
    delta: string;
    target: string;
    status: Status;
  }[] = [
    {
      label: 'Lands',
      value: `${after.lands}`,
      delta: formatDelta(after.lands, before?.lands),
      target: 'Precon: 36–39',
      status:
        after.lands >= 36 && after.lands <= 39
          ? 'ok'
          : after.lands >= 34 && after.lands <= 41
          ? 'warn'
          : 'low',
    },
    {
      label: 'Ramp (Mana)',
      value: `${after.ramp}`,
      delta: formatDelta(after.ramp, before?.ramp),
      target: 'Precon: 8–12',
      status: after.ramp >= 8 ? 'ok' : after.ramp >= 6 ? 'warn' : 'low',
    },
    {
      label: 'Korttræk (Draw)',
      value: `${after.draw}`,
      delta: formatDelta(after.draw, before?.draw),
      target: 'Precon: 8–12',
      status: after.draw >= 8 ? 'ok' : after.draw >= 6 ? 'warn' : 'low',
    },
    {
      label: 'Svar & Removal',
      value: `${after.removal} (${after.boardWipes} wipes)`,
      delta: formatDelta(after.removal, before?.removal),
      target: 'Precon: 8–12',
      status: after.removal >= 8 ? 'ok' : after.removal >= 6 ? 'warn' : 'low',
    },
    {
      label: 'Gns. Mana (CMC)',
      value: after.avgCmc.toFixed(2),
      delta:
        before && Math.abs(after.avgCmc - before.avgCmc) >= 0.01
          ? ` (${after.avgCmc - before.avgCmc > 0 ? '+' : ''}${(
              after.avgCmc - before.avgCmc
            ).toFixed(2)})`
          : '',
      target: 'Roligt flow: < 3.6',
      status: after.avgCmc <= 3.6 ? 'ok' : after.avgCmc <= 3.9 ? 'warn' : 'low',
    },
  ];

  const dotClass = (s: Status) =>
    s === 'ok'
      ? 'bg-emerald-400'
      : s === 'warn'
      ? 'bg-amber-400'
      : 'bg-rose-400';

  const deepMetrics = [
    {
      label: 'Value Engines',
      now: `${after.engines}`,
      delta: formatDelta(after.engines, before?.engines),
      hint: 'Løbende værdi hver tur',
    },
    {
      label: 'Beskyttelse',
      now: `${after.protection}`,
      delta: formatDelta(after.protection, before?.protection),
      hint: 'Hexproof / Ward / Indestr.',
    },
    {
      label: 'Recovery (Graveyard)',
      now: `${after.recoveryRating} (${after.recursion})`,
      delta: formatDelta(after.recursion, before?.recursion),
      hint: 'Evne til at rejse sig efter wipes',
    },
    {
      label: 'Tapped Lands',
      now: `${after.tappedLands}`,
      delta: formatDelta(after.tappedLands, before?.tappedLands),
      hint: 'Lande der kommer ind tapped',
    },
    {
      label: 'Tutors',
      now: `${after.tutors}`,
      delta: formatDelta(after.tutors, before?.tutors),
      hint: 'Søger specifikke kort frem',
    },
    {
      label: 'Salt-niveau',
      now: `${after.saltLabel} (${after.saltScore}/100)`,
      delta: formatDelta(after.saltScore, before?.saltScore),
      hint:
        after.saltDrivers.length > 0
          ? after.saltDrivers.slice(0, 2).join(', ')
          : 'Fair & behageligt at møde',
    },
  ];

  return (
    <div className="space-y-4 rounded-xl border border-[#2c2622] bg-[#1e1a17] p-5">
      {/* Header + 2 Quiet Sub-Tabs + Live Bracket Badge */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#27221e] pb-3.5">
        <div className="flex items-center gap-1 rounded-lg bg-[#151210] p-1 text-xs">
          <button
            type="button"
            onClick={() => setTab('flow')}
            className={`rounded-md px-3 py-1.5 font-medium transition ${
              tab === 'flow'
                ? 'bg-[#2e2722] text-[#f3efe9]'
                : 'text-[#8c8278] hover:text-[#d6cec5]'
            }`}
          >
            1. Flow & Dine Opgraderinger
          </button>
          <button
            type="button"
            onClick={() => setTab('deep')}
            className={`rounded-md px-3 py-1.5 font-medium transition ${
              tab === 'deep'
                ? 'bg-[#2e2722] text-[#e7cba0]'
                : 'text-[#8c8278] hover:text-[#d6cec5]'
            }`}
          >
            2. Dyb Analyse, Bracket & Rule 0
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="rounded-lg border border-[#3d332a] bg-[#181513] px-2.5 py-1 font-medium text-[#e7cba0]">
            {before && before.bracket !== after.bracket
              ? `Bracket ${before.bracket} → Bracket ${after.bracket} · ${after.bracketName}`
              : `Bracket ${after.bracket} · ${after.bracketName}`}
          </span>
          <span className="hidden text-[11px] text-[#8c8278] sm:inline">
            Forventet spil: {after.expectedTurns}
          </span>
        </div>
      </div>

      {tab === 'flow' ? (
        <div className="space-y-4">
          {/* Upgrade Diagnosis Banner (What your specific swaps changed!) */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[#e7cba0]">
              Effekten af dine opgraderinger (Før → Nu)
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {deep.upgradeDiagnosis.map((diag, i) => (
                <div
                  key={i}
                  className={`rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${
                    diag.tone === 'warn'
                      ? 'border-[#573a32] bg-[#241917] text-[#e5b8ad]'
                      : diag.tone === 'good'
                      ? 'border-[#333d2e] bg-[#191e17] text-[#cce0be]'
                      : 'border-[#2c2622] bg-[#181513] text-[#b5aa9e]'
                  }`}
                >
                  {diag.text}
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 pt-1 md:grid-cols-2">
            {/* Left: 5 Precon Flow Pillars with Before -> Now delta */}
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-[#f3efe9]">
                Deck-Flow & Balance (Precon-niveau)
              </div>
              <div className="space-y-2 text-xs">
                {pillars.map((p) => (
                  <div
                    key={p.label}
                    className="flex items-center justify-between rounded-lg border border-[#28221e] bg-[#181513] px-3 py-2"
                  >
                    <span className="flex items-center gap-2 text-[#d6cec5]">
                      <span
                        className={`h-2 w-2 rounded-full ${dotClass(p.status)}`}
                      />
                      {p.label}
                    </span>
                    <span className="flex items-center gap-2.5">
                      <span className="text-[11px] text-[#786e65]">
                        {p.target}
                      </span>
                      <span className="font-mono font-semibold text-[#f3efe9]">
                        {p.value}
                        {p.delta && (
                          <span className="ml-1 text-[11px] text-[#c6a36e]">
                            {p.delta}
                          </span>
                        )}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Right: Low-Hanging Fruit */}
            <div className="space-y-2.5 border-t border-[#27221e] pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-5">
              <div className="text-xs font-semibold text-[#e7cba0]">
                Lavthængende frugter (uden power-creep)
              </div>
              <ul className="space-y-2 text-xs leading-relaxed text-[#b5aa9e]">
                {deep.lowHangingFruits.map((tip, idx) => (
                  <li
                    key={idx}
                    className="rounded-lg border border-[#2a2420] bg-[#181513] px-3 py-2"
                  >
                    {tip}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-5 text-xs">
          {/* 1. Commander Bracket Official Criteria Check */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#f3efe9]">
                Commander Bracket & Liga-Kriterier
              </span>
              <span className="text-[11px] text-[#9c9186]">
                {after.bracketReason}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              <div className="rounded-lg border border-[#2a2420] bg-[#181513] p-3">
                <div className="text-[11px] text-[#8c8278]">Game Changers</div>
                <div
                  className={`mt-1 font-mono text-sm font-semibold ${
                    after.gameChangers.length === 0
                      ? 'text-[#b7cfa3]'
                      : 'text-[#e7cba0]'
                  }`}
                >
                  {after.gameChangers.length} stk
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[#786e65]">
                  {after.gameChangers.length > 0
                    ? after.gameChangers.join(', ')
                    : '0 (B1–B2 OK · B3 maks 3)'}
                </div>
              </div>

              <div className="rounded-lg border border-[#2a2420] bg-[#181513] p-3">
                <div className="text-[11px] text-[#8c8278]">Perm. Fast Mana</div>
                <div
                  className={`mt-1 font-mono text-sm font-semibold ${
                    after.fastMana.length === 0
                      ? 'text-[#b7cfa3]'
                      : 'text-[#e09f94]'
                  }`}
                >
                  {after.fastMana.length} stk
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[#786e65]">
                  {after.fastMana.length > 0
                    ? `${after.fastMana.join(', ')} (B4+)`
                    : '0 (B1–B3 kræver 0)'}
                </div>
              </div>

              <div className="rounded-lg border border-[#2a2420] bg-[#181513] p-3">
                <div className="text-[11px] text-[#8c8278]">2-Korts Combos</div>
                <div
                  className={`mt-1 font-mono text-sm font-semibold ${
                    after.twoCardComboCount === 0
                      ? 'text-[#b7cfa3]'
                      : 'text-[#e09f94]'
                  }`}
                >
                  {after.twoCardComboCount} stk
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[#786e65]">
                  {after.twoCardComboCount === 0
                    ? '0 (B1–B3 kræver 0)'
                    : 'Sender deck i B4+'}
                </div>
              </div>

              <div className="rounded-lg border border-[#2a2420] bg-[#181513] p-3">
                <div className="text-[11px] text-[#8c8278]">Mass Land Denial</div>
                <div
                  className={`mt-1 font-mono text-sm font-semibold ${
                    after.mldCards.length === 0
                      ? 'text-[#b7cfa3]'
                      : 'text-[#e09f94]'
                  }`}
                >
                  {after.mldCards.length === 0 ? 'Nej' : 'Ja'}
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[#786e65]">
                  {after.mldCards.length > 0
                    ? `${after.mldCards.join(', ')} (B5)`
                    : 'Nej (B1–B4 kræver 0)'}
                </div>
              </div>

              <div className="rounded-lg border border-[#2a2420] bg-[#181513] p-3">
                <div className="text-[11px] text-[#8c8278]">Extra-Turn Chains</div>
                <div
                  className={`mt-1 font-mono text-sm font-semibold ${
                    !after.hasExtraTurnChaining
                      ? 'text-[#b7cfa3]'
                      : 'text-[#e09f94]'
                  }`}
                >
                  {after.hasExtraTurnChaining ? 'Muligt' : 'Nej'}
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[#786e65]">
                  {after.extraTurnCards.length > 0
                    ? after.extraTurnCards.join(', ')
                    : 'Nej (B1–B3 kræver 0)'}
                </div>
              </div>
            </div>
          </div>

          {/* 2. Deep Engine, Resilience & Salt Grid (Before -> Now) */}
          <div className="space-y-2.5">
            <div className="font-semibold text-[#f3efe9]">
              Motor, Modstandsdygtighed & Spiloplevelse (Før → Nu)
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {deepMetrics.map((m) => (
                <div
                  key={m.label}
                  className="rounded-lg border border-[#2a2420] bg-[#181513] p-3"
                >
                  <div className="text-[11px] text-[#9c9186]">{m.label}</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-[#f3efe9]">
                    {m.now}
                    {m.delta && (
                      <span className="ml-1.5 text-xs text-[#c6a36e]">
                        {m.delta}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-[#786e65]">
                    {m.hint}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 3. Rule 0 Pregame Pitch (with 1-click Copy) */}
          <div className="rounded-xl border border-[#3a3129] bg-[#181513] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#e7cba0]">
                Rule 0 Præsentation (hvad modstanderne kan forvente)
              </span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(deep.ruleZeroPitch);
                  setCopiedPitch(true);
                  setTimeout(() => setCopiedPitch(false), 2000);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#3a322c] bg-[#241f1b] px-2.5 py-1 text-[11px] text-[#d6cec5] hover:border-[#c6a36e] hover:text-[#f3efe9]"
              >
                {copiedPitch ? (
                  <>
                    <Check className="h-3 w-3 text-[#b7cfa3]" />
                    Kopieret
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Kopiér tekst
                  </>
                )}
              </button>
            </div>
            <p className="mt-2 leading-relaxed text-[#d6cec5] italic">
              {deep.ruleZeroPitch}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
