import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  ShoppingBag,
  Sparkles,
  Plus,
  Minus,
  Trash2,
  GitCompare,
  Layers,
  SlidersHorizontal,
  Share2,
  Copy,
  Check,
  AlertTriangle,
  Info,
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Trophy,
  Coins,
  Zap,
  Infinity as InfinityIcon,
  ExternalLink,
  Save,
  FolderOpen,
  Download,
  Upload,
  FilePlus2,
  CheckCircle2,
  UserCheck,
  LogOut,
  Cloud,
  LayoutGrid,
  List,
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
  { label: 'Stramt (35 pt)', value: 35, desc: '~2 bomber eller 8-12 synergi-kort' },
  { label: 'Standard (60 pt)', value: 60, desc: '~3 bomber eller 12-18 solide upgrades' },
  { label: 'Generøst (100 pt)', value: 100, desc: '~4-5 bomber eller 25-30 upgrades' },
  { label: 'Stort (150 pt)', value: 150, desc: 'Tungt opgraderet precon' },
];

const QUICK_SEARCH_PRESETS = [
  { label: '⚡ Sol Ring & Rocks', query: '"Sol Ring" OR "Arcane Signet" OR "Fellwar Stone" OR "Talisman of"' },
  { label: '🗡️ Billig Removal', query: '"Swords to Plowshares" OR "Path to Exile" OR "Beast Within" OR "Chaos Warp" OR "Infernal Grasp" OR "Counterspell"' },
  { label: '🌿 Ramp Staples', query: '"Nature\'s Lore" OR "Three Visits" OR "Farseek" OR "Cultivate" OR "Kodama\'s Reach" OR "Birds of Paradise"' },
  { label: '🏆 Game Changers', query: 'is:gamechanger' },
  { label: '🔥 Permanent Fast Mana', query: '"Ancient Tomb" OR "Mana Vault" OR "Chrome Mox" OR "Mox Diamond" OR "Mox Opal" OR "Mox Amber" OR "Grim Monolith" OR "Gaea\'s Cradle"' },
  { label: '🗺️ Fetch & Duals', query: '"Command Tower" OR "Exotic Orchard" OR "Fabled Passage" OR "Flooded Strand" OR "Misty Rainforest" OR "Hallowed Fountain"' },
  { label: '💎 Budget Perler (<$2)', query: 'usd<2 edhrec<1500 -t:basic' },
];

const TAG_TONE_CLASSES: Record<string, string> = {
  gold: 'bg-amber-500/15 text-amber-300 border-amber-400/30',
  purple: 'bg-purple-500/15 text-purple-300 border-purple-400/30',
  cyan: 'bg-cyan-500/15 text-cyan-300 border-cyan-400/30',
  rose: 'bg-rose-500/15 text-rose-300 border-rose-400/30',
  emerald: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30',
  slate: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
};

const STORAGE_KEY = 'precon_upgrade_vault_state_v2';
const SAVED_BUILDS_KEY = 'precon_upgrade_vault_saved_builds_v1';

export default function App() {
  const [activeTab, setActiveTab] = useState<
    'shop' | 'precon' | 'full100' | 'saved' | 'diff' | 'engine'
  >('shop');

  // Saved Decks Library & Player Account state
  const [savedBuilds, setSavedBuilds] = useState<SavedDeckBuild[]>([]);
  const [leagueBuilds, setLeagueBuilds] = useState<SavedDeckBuild[]>([]);
  const [activeBuildId, setActiveBuildId] = useState<string | null>(null);
  const [saveModalName, setSaveModalName] = useState<string>('');
  const [savePlayerName, setSavePlayerName] = useState<string>('');
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  // Player Login (Username + PIN) & Optional Cloud Sync
  const [userSession, setUserSession] = useState<UserSession | null>(() =>
    getSavedSession()
  );
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginUsernameInput, setLoginUsernameInput] = useState('');
  const [loginPinInput, setLoginPinInput] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [showCloudSetup, setShowCloudSetup] = useState(false);
  const [cloudUrlInput, setCloudUrlInput] = useState(
    () => getEnvOrSavedCloudConfig()?.supabaseUrl || ''
  );
  const [cloudKeyInput, setCloudKeyInput] = useState(
    () => getEnvOrSavedCloudConfig()?.supabaseAnonKey || ''
  );

  // Finished 100-Card Deck View state
  const [fullDeckViewMode, setFullDeckViewMode] = useState<'categories' | 'gallery'>(
    'categories'
  );
  const [fullDeckFilter, setFullDeckFilter] = useState<'all' | 'upgrades' | 'precon'>(
    'all'
  );
  const [fullDeckLoadProgress, setFullDeckLoadProgress] = useState<{
    loaded: number;
    total: number;
  } | null>(null);

  const [precons, setPrecons] = useState<PreconDefinition[]>([]);
  const [preconSearch, setPreconSearch] = useState('');

  const [selectedPreconTitle, setSelectedPreconTitle] = useState<string>(
    'Ingen specifik precon valgt (Fri Shop)'
  );
  const [selectedPreconSet, setSelectedPreconSet] = useState<string>('Start altid på 0.0 pt');
  const [basePreconEntries, setBasePreconEntries] = useState<ParsedDeckEntry[]>([]);
  const [customPreconInput, setCustomPreconInput] = useState('');
  const [customPreconUrl, setCustomPreconUrl] = useState('');

  const [budgetLimit, setBudgetLimit] = useState<number>(60);
  const [maxSwapsLimit, setMaxSwapsLimit] = useState<number>(0);
  const [engineConfig, setEngineConfig] = useState<EngineConfig>(DEFAULT_ENGINE_CONFIG);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [cuts, setCuts] = useState<Record<string, number>>({});

  // Live 2-Card Infinite Combo Detection (Commander Spellbook + edhpowerlevel `Ee` filter)
  const [detectedCombos, setDetectedCombos] = useState<{
    newUpgradeCombos: DetectedTwoCardCombo[];
    preconNativeCombos: DetectedTwoCardCombo[];
  }>({ newUpgradeCombos: [], preconNativeCombos: [] });
  const [isCheckingCombos, setIsCheckingCombos] = useState(false);

  const [shopQuery, setShopQuery] = useState('');
  const [shopResults, setShopResults] = useState<EngineCardInput[]>([]);
  const [isSearchingShop, setIsSearchingShop] = useState(false);
  const [shopError, setShopError] = useState<string | null>(null);
  const [filterByCommanderColors, setFilterByCommanderColors] = useState(false);
  const [expandedCardName, setExpandedCardName] = useState<string | null>(null);

  const [upgradedInput, setUpgradedInput] = useState('');
  const [upgradedArchidektUrl, setUpgradedArchidektUrl] = useState('');
  const [isRunningDiff, setIsRunningDiff] = useState(false);
  const [diffProgress, setDiffProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [diffMessage, setDiffMessage] = useState<string | null>(null);

  const [resolvedPreconCards, setResolvedPreconCards] = useState<Map<string, EngineCardInput>>(
    new Map()
  );
  const [isResolvingPreconPL, setIsResolvingPreconPL] = useState(false);

  const [copiedType, setCopiedType] = useState<'list' | 'share' | 'full100' | null>(null);

  // Load Saved Builds library from localStorage (scoped per logged-in player if logged in) + Cloud Sync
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
          // Merge any local-only decks up to the cloud so nothing saved earlier is lost!
          const cloudIds = new Set(cloudRes.myDecks.map((d: any) => d.id));
          let localList: SavedDeckBuild[] = [];
          try {
            const rawLocal = localStorage.getItem(activeBuildsStorageKey);
            const rawAnon = localStorage.getItem(SAVED_BUILDS_KEY);
            const a = rawLocal ? JSON.parse(rawLocal) : [];
            const b = rawAnon ? JSON.parse(rawAnon) : [];
            localList = [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])];
          } catch {
            // ignore
          }
          const unsynced = localList.filter(
            (d) =>
              d &&
              d.id &&
              !cloudIds.has(d.id) &&
              (!d.player || d.player.toLowerCase() === userSession.username.toLowerCase())
          );
          for (const d of unsynced) {
            await upsertCloudDeck(userSession, { ...d, player: userSession.username }, true);
          }
          const mergedMyDecks = [
            ...cloudRes.myDecks,
            ...unsynced.map((d) => ({ ...d, player: userSession.username })),
          ];
          setSavedBuilds(mergedMyDecks);
          localStorage.setItem(activeBuildsStorageKey, JSON.stringify(mergedMyDecks));
        }
      });
    } else {
      // Even when not logged in yet, show shared league decks from the cloud!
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

  // 1. Load precons.json + saved state (or shared URL hash)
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
          // Match official precon automatically if title matches!
          fetch(`${import.meta.env.BASE_URL}precons.json`)
            .then((r) => r.json())
            .then((allP: PreconDefinition[]) => {
              const matched = allP.find(
                (p) => p.name.toLowerCase() === String(decoded.title).toLowerCase()
              );
              if (matched) {
                const merged = new Map<string, ParsedDeckEntry>();
                for (const name of matched.commanders) {
                  merged.set(name.toLowerCase(), { name, count: 1, isCommander: true });
                }
                for (const c of matched.cards) {
                  const k = c.name.toLowerCase();
                  const prev = merged.get(k);
                  if (prev) prev.count += c.count;
                  else merged.set(k, { name: c.name, count: c.count, isCommander: false });
                }
                setBasePreconEntries(Array.from(merged.values()));
                setSelectedPreconSet(
                  `${matched.set} (${matched.date.slice(0, 4)}) • 0.0 pt baseline`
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
              const found = map.get(String(name).toLowerCase()) || getCachedCard(name);
              if (found) loadedCart.push({ card: found, count: Number(cnt) || 1 });
            }
            setCart(loadedCart);
          });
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
        if (parsed.budgetLimit) setBudgetLimit(parsed.budgetLimit);
        if (typeof parsed.maxSwapsLimit === 'number') setMaxSwapsLimit(parsed.maxSwapsLimit);
        if (parsed.selectedPreconTitle) setSelectedPreconTitle(parsed.selectedPreconTitle);
        if (parsed.selectedPreconSet) setSelectedPreconSet(parsed.selectedPreconSet);
        if (Array.isArray(parsed.basePreconEntries)) setBasePreconEntries(parsed.basePreconEntries);
        if (Array.isArray(parsed.cart)) setCart(parsed.cart);
        if (parsed.cuts) setCuts(parsed.cuts);
        if (parsed.engineConfig)
          setEngineConfig({ ...DEFAULT_ENGINE_CONFIG, ...parsed.engineConfig });
        if (parsed.activeBuildId) setActiveBuildId(parsed.activeBuildId);
        if (parsed.saveModalName) setSaveModalName(parsed.saveModalName);
        if (parsed.savePlayerName) setSavePlayerName(parsed.savePlayerName);
      }
    } catch {
      // ignore
    }
  }, []);

  // Persist to localStorage
  useEffect(() => {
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

  // Initial showcase search
  useEffect(() => {
    handleShopSearch(
      '"Sol Ring" OR "Swords to Plowshares" OR "Arcane Signet" OR "Ancient Tomb" OR "Counterspell" OR "Rhystic Study" OR "Cultivate" OR "Cyclonic Rift"'
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live debounced 2-Card Infinite Combo check via Commander Spellbook whenever Cart or Precon changes!
  useEffect(() => {
    if (cart.length === 0) {
      setDetectedCombos({ newUpgradeCombos: [], preconNativeCombos: [] });
      setIsCheckingCombos(false);
      return;
    }

    setIsCheckingCombos(true);
    const timer = setTimeout(async () => {
      try {
        const res = await detectTwoCardCombos(
          basePreconEntries,
          cuts,
          cart.map((c) => ({ name: c.card.name, count: c.count }))
        );
        setDetectedCombos(res);
      } finally {
        setIsCheckingCombos(false);
      }
    }, 550);

    return () => clearTimeout(timer);
  }, [cart, basePreconEntries, cuts]);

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
        resolvedPreconCards.get(cmd.name.toLowerCase()) || getCachedCard(cmd.name);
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

  // Extra combo surcharge if `includeBracketTax` is active and new 2-card combos are formed
  const newComboSurcharge = useMemo(() => {
    if (!engineConfig.includeBracketTax || engineConfig.twoCardComboTax <= 0) return 0;
    return (
      Math.round(
        detectedCombos.newUpgradeCombos.length * engineConfig.twoCardComboTax * 10
      ) / 10
    );
  }, [detectedCombos.newUpgradeCombos.length, engineConfig]);

  // Extra-turn chaining detection in Cart (Dec 2026 EDHPowerLevel update!)
  const hasExtraTurnChainingInCart = useMemo(() => {
    const hasExtraTurn = evaluatedCart.some((i) => i.valuation.isExtraTurn);
    const hasRecurringTurn = evaluatedCart.some((i) => i.valuation.isRecurringExtraTurn);
    const hasCopy = evaluatedCart.some((i) => i.valuation.canCopySorcery);
    const hasRecur = evaluatedCart.some((i) => i.valuation.canRecurSorcery);
    return (hasExtraTurn && hasCopy) || (hasRecurringTurn && hasRecur);
  }, [evaluatedCart]);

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

  const totalUsdAdded = useMemo(
    () =>
      cart.reduce((acc, item) => acc + (item.card.lowest_usd || 0) * item.count, 0),
    [cart]
  );

  const gameChangersInCart = useMemo(
    () => evaluatedCart.filter((i) => i.valuation.isGameChanger).length,
    [evaluatedCart]
  );

  const pfmInCart = useMemo(
    () => evaluatedCart.filter((i) => i.valuation.isPermanentFastMana).length,
    [evaluatedCart]
  );

  const remainingPoints = Math.round((budgetLimit - totalPointsUsed) * 10) / 10;
  const isOverBudget = remainingPoints < 0;
  const isOverSwapCap = maxSwapsLimit > 0 && totalCardsAdded > maxSwapsLimit;
  const budgetPct = Math.min(
    100,
    Math.max(0, (totalPointsUsed / Math.max(1, budgetLimit)) * 100)
  );

  const beforeAfterSummary = useMemo(() => {
    if (basePreconEntries.length === 0 || resolvedPreconCards.size === 0) return null;

    const beforeList: {
      card: EngineCardInput;
      count: number;
      isCommander?: boolean;
    }[] = [];
    for (const entry of basePreconEntries) {
      const card =
        resolvedPreconCards.get(entry.name.toLowerCase()) || getCachedCard(entry.name);
      if (card) {
        beforeList.push({
          card,
          count: entry.count,
          isCommander: entry.isCommander,
        });
      }
    }
    if (beforeList.length < 50) return null;

    const afterList: {
      card: EngineCardInput;
      count: number;
      isCommander?: boolean;
    }[] = [];
    for (const entry of basePreconEntries) {
      const card =
        resolvedPreconCards.get(entry.name.toLowerCase()) || getCachedCard(entry.name);
      const cutCount = cuts[entry.name] || 0;
      const netCount = Math.max(0, entry.count - cutCount);
      if (card && netCount > 0) {
        afterList.push({
          card,
          count: netCount,
          isCommander: entry.isCommander,
        });
      }
    }
    for (const item of cart) {
      afterList.push({ card: item.card, count: item.count, isCommander: false });
    }

    return {
      before: evaluateFullDeck(beforeList, engineConfig),
      after: evaluateFullDeck(afterList, engineConfig),
    };
  }, [basePreconEntries, resolvedPreconCards, cuts, cart, engineConfig]);

  async function handleShopSearch(overrideQuery?: string) {
    const q = (overrideQuery ?? shopQuery).trim();
    if (!q) return;
    setIsSearchingShop(true);
    setShopError(null);
    try {
      const results = await searchScryfallCards(
        q,
        filterByCommanderColors && commanderColorIdentity.length > 0
          ? commanderColorIdentity
          : undefined
      );
      setShopResults(results);
    } catch (err: any) {
      setShopError(err.message || 'Kunne ikke søge i Scryfall');
    } finally {
      setIsSearchingShop(false);
    }
  }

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
  }

  function selectOfficialPrecon(p: PreconDefinition) {
    const merged = new Map<string, ParsedDeckEntry>();
    for (const name of p.commanders) {
      merged.set(name.toLowerCase(), { name, count: 1, isCommander: true });
    }
    for (const c of p.cards) {
      const key = c.name.toLowerCase();
      const prev = merged.get(key);
      if (prev) {
        prev.count += c.count;
      } else {
        merged.set(key, { name: c.name, count: c.count, isCommander: false });
      }
    }
    const entries = Array.from(merged.values());
    setBasePreconEntries(entries);
    setSelectedPreconTitle(p.name);
    setSelectedPreconSet(`${p.set} (${p.date.slice(0, 4)}) • 0.0 pt baseline`);
    setCuts({});
    setResolvedPreconCards(new Map());

    if (p.commanders.length > 0) {
      resolveCardsByNames(p.commanders).then((map) => setResolvedPreconCards(map));
    }
  }

  async function handleLoadCustomPrecon(fromArchidekt = false) {
    try {
      if (fromArchidekt && customPreconUrl.trim()) {
        const { name, entries } = await fetchArchidektDeck(customPreconUrl.trim());
        setBasePreconEntries(entries);
        setSelectedPreconTitle(name);
        setSelectedPreconSet('Archidekt Start-Precon • 0.0 pt baseline');
        setCuts({});
        setCustomPreconUrl('');
      } else if (customPreconInput.trim()) {
        const entries = parseDecklistText(customPreconInput);
        if (entries.length === 0) return;
        setBasePreconEntries(entries);
        setSelectedPreconTitle(
          `Brugerdefineret Precon (${entries.reduce((a, b) => a + b.count, 0)} kort)`
        );
        setSelectedPreconSet('Tekst-import • 0.0 pt baseline');
        setCuts({});
        setCustomPreconInput('');
      }
    } catch (err: any) {
      alert(err.message || 'Kunne ikke indlæse precon');
    }
  }

  async function handleAnalyzeFullPreconPL() {
    if (basePreconEntries.length === 0) return;
    setIsResolvingPreconPL(true);
    try {
      const names = basePreconEntries.map((e) => e.name);
      const map = await resolveCardsByNames(names);
      setResolvedPreconCards(map);
    } finally {
      setIsResolvingPreconPL(false);
    }
  }

  async function handleRunAutoDiff(useArchidekt: boolean) {
    if (basePreconEntries.length === 0) {
      setDiffMessage(
        '⚠️ Vælg eller indsæt først din Start-Precon under fanen "1. Vælg Start-Precon (0 pt)"!'
      );
      return;
    }

    setIsRunningDiff(true);
    setDiffMessage(null);
    setDiffProgress(null);

    try {
      let upgradedEntries: ParsedDeckEntry[] = [];
      let sourceLabel = 'Indsat deckliste';

      if (useArchidekt) {
        if (!upgradedArchidektUrl.trim()) {
          throw new Error('Indsæt et Archidekt URL eller Deck ID først.');
        }
        const fetched = await fetchArchidektDeck(upgradedArchidektUrl.trim());
        upgradedEntries = fetched.entries;
        sourceLabel = fetched.name;
      } else {
        if (!upgradedInput.trim()) {
          throw new Error('Indsæt din opgraderede deckliste i tekstfeltet først.');
        }
        upgradedEntries = parseDecklistText(upgradedInput);
      }

      const baseMap = new Map<string, { originalName: string; count: number }>();
      for (const b of basePreconEntries) {
        const key = b.name.toLowerCase().split(' // ')[0].trim();
        const prev = baseMap.get(key);
        baseMap.set(key, {
          originalName: b.name,
          count: (prev?.count || 0) + b.count,
        });
      }

      const upgMap = new Map<string, { originalName: string; count: number }>();
      for (const u of upgradedEntries) {
        const key = u.name.toLowerCase().split(' // ')[0].trim();
        const prev = upgMap.get(key);
        upgMap.set(key, {
          originalName: u.name,
          count: (prev?.count || 0) + u.count,
        });
      }

      const addedList: { name: string; count: number }[] = [];
      for (const [key, uVal] of upgMap.entries()) {
        const baseCount = baseMap.get(key)?.count || 0;
        if (uVal.count > baseCount) {
          addedList.push({ name: uVal.originalName, count: uVal.count - baseCount });
        }
      }

      const newCuts: Record<string, number> = {};
      for (const b of basePreconEntries) {
        const key = b.name.toLowerCase().split(' // ')[0].trim();
        const upgCount = upgMap.get(key)?.count || 0;
        if (b.count > upgCount) {
          newCuts[b.name] = b.count - upgCount;
        }
      }

      const resolvedMap = await resolveCardsByNames(
        addedList.map((a) => a.name),
        (loaded, total) => setDiffProgress({ loaded, total })
      );

      const newCart: CartItem[] = [];
      for (const item of addedList) {
        const card =
          resolvedMap.get(item.name.toLowerCase()) || getCachedCard(item.name);
        if (card) {
          newCart.push({ card, count: item.count });
        }
      }

      setCart(newCart);
      setCuts(newCuts);
      const addedTotal = newCart.reduce((a, b) => a + b.count, 0);
      const cutTotal = Object.values(newCuts).reduce((a, b) => a + b, 0);
      setDiffMessage(
        `✅ Diff fuldført for "${sourceLabel}": Fandt ${addedTotal} nye upgrade-kort (+${cutTotal} kort taget ud af preconen)!`
      );
    } catch (err: any) {
      setDiffMessage(`❌ ${err.message || 'Fejl under sammenligning'}`);
    } finally {
      setIsRunningDiff(false);
      setDiffProgress(null);
    }
  }

  function handleCopyUpgrades() {
    const lines: string[] = [
      `// Precon Upgrade Budget: ${totalPointsUsed.toFixed(1)} / ${budgetLimit} pt (${totalCardsAdded} nye kort)`,
      `// Start-Precon (0 pt): ${selectedPreconTitle}`,
      '',
      '// === TILFØJEDE UPGRADES ===',
      ...evaluatedCart.map(
        (i) =>
          `${i.count} ${i.card.name} // ${i.linePoints.toFixed(1)} pt ($${i.card.lowest_usd.toFixed(2)})`
      ),
    ];

    if (newComboSurcharge > 0) {
      lines.push(
        `// +${newComboSurcharge.toFixed(1)} pt 2-korts Infinite Combo-tillæg (${detectedCombos.newUpgradeCombos.length} combo)`
      );
    }

    const cutEntries = Object.entries(cuts).filter(([, cnt]) => (cnt as number) > 0);
    if (cutEntries.length > 0) {
      lines.push('', '// === KORT TAGET UD AF PRECON ===');
      for (const [name, cnt] of cutEntries) {
        lines.push(`-${cnt} ${name}`);
      }
    }

    navigator.clipboard.writeText(lines.join('\n'));
    setCopiedType('list');
    setTimeout(() => setCopiedType(null), 2200);
  }

  function handleShareUrl() {
    // Only include non-zero cuts to keep URL compact
    const activeCuts: Record<string, number> = {};
    for (const [k, v] of Object.entries(cuts)) {
      if ((v as number) > 0) activeCuts[k] = v as number;
    }
    const payload = {
      budget: budgetLimit,
      title: selectedPreconTitle,
      buildName: saveModalName || undefined,
      player: savePlayerName || undefined,
      upgrades: cart.map((c) => [c.count, c.card.name]),
      cuts: Object.keys(activeCuts).length > 0 ? activeCuts : undefined,
    };
    const encoded = btoa(encodeURIComponent(JSON.stringify(payload)));
    const url = `${window.location.origin}${window.location.pathname}?share=${encoded}`;
    navigator.clipboard.writeText(url);
    setCopiedType('share');
    setTimeout(() => setCopiedType(null), 2500);
  }

  function handleCopyFull100Decklist() {
    const lines: string[] = [];
    for (const entry of basePreconEntries) {
      const cutQty = cuts[entry.name] || 0;
      const net = entry.count - cutQty;
      if (net > 0) {
        lines.push(`${net} ${entry.name}${entry.isCommander ? ' [Commander]' : ''}`);
      }
    }
    for (const item of cart) {
      lines.push(`${item.count} ${item.card.name}`);
    }
    navigator.clipboard.writeText(lines.join('\n'));
    setCopiedType('full100');
    setTimeout(() => setCopiedType(null), 2300);
  }

  // === SAVED DECKS LIBRARY ACTIONS ===
  function handleSaveBuild(asNew = false) {
    const fallbackName =
      selectedPreconTitle !== 'Ingen specifik precon valgt (Fri Shop)'
        ? `${selectedPreconTitle} (${totalPointsUsed.toFixed(0)}/${budgetLimit} pt)`
        : `Upgrade Build #${savedBuilds.length + 1}`;
    const finalName = saveModalName.trim() || fallbackName;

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
      player: savePlayerName.trim() || undefined,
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

    let next: SavedDeckBuild[];
    if (existingIdx > -1) {
      next = [...savedBuilds];
      next[existingIdx] = record;
    } else {
      next = [record, ...savedBuilds];
    }

    persistBuilds(next);
    setActiveBuildId(id);
    setSaveModalName(finalName);

    // Also sync to Cloud if logged in & cloud is configured!
    if (userSession) {
      upsertCloudDeck(userSession, record, true).then((ok) => {
        if (ok) {
          setSaveFeedback(`☁️ Gemt i skyen: "${finalName}"!`);
          setTimeout(() => setSaveFeedback(null), 2600);
        }
      });
    }

    setSaveFeedback(
      existingIdx > -1 ? `✅ Opdaterede "${finalName}"!` : `💾 Gemte nyt deck "${finalName}"!`
    );
    setTimeout(() => setSaveFeedback(null), 2600);
  }

  function handleLoadSavedBuild(build: SavedDeckBuild) {
    setActiveBuildId(build.id);
    setSaveModalName(build.name);
    setSavePlayerName(build.player || '');
    setBudgetLimit(build.budgetLimit);
    setMaxSwapsLimit(build.maxSwapsLimit || 0);
    setSelectedPreconTitle(build.selectedPreconTitle);
    setSelectedPreconSet(build.selectedPreconSet);
    setBasePreconEntries(build.basePreconEntries || []);
    setCart(build.cart || []);
    setCuts(build.cuts || {});
    setEngineConfig({ ...DEFAULT_ENGINE_CONFIG, ...(build.engineConfig || {}) });
    setResolvedPreconCards(new Map());
    setSaveFeedback(`📂 Indlæste "${build.name}"`);
    setTimeout(() => setSaveFeedback(null), 2200);
  }

  function handleStartFreshDeck() {
    setActiveBuildId(null);
    setSaveModalName('');
    setBasePreconEntries([]);
    setSelectedPreconTitle('Ingen specifik precon valgt (Fri Shop)');
    setSelectedPreconSet('Start altid på 0.0 pt');
    setCart([]);
    setCuts({});
    setResolvedPreconCards(new Map());
    setActiveTab('precon');
  }

  function handleDeleteSavedBuild(id: string) {
    const next = savedBuilds.filter((b) => b.id !== id);
    persistBuilds(next);
    if (userSession) {
      deleteCloudDeck(userSession, id);
    }
    if (activeBuildId === id) {
      setActiveBuildId(null);
    }
  }

  async function handlePlayerLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    setIsLoggingIn(true);
    try {
      const { session, isNewUser, cloudActive } = await loginOrRegisterPlayer(
        loginUsernameInput,
        loginPinInput
      );
      setUserSession(session);
      setSavePlayerName(session.username);
      setShowLoginModal(false);
      setLoginPinInput('');
      setSaveFeedback(
        isNewUser
          ? `🎉 Profil "${session.username}" oprettet${cloudActive ? ' i skyen' : ''}!`
          : `👋 Velkommen tilbage, ${session.username}!`
      );
      setTimeout(() => setSaveFeedback(null), 3000);
    } catch (err: any) {
      setLoginError(err.message || 'Kunne ikke logge ind');
    } finally {
      setIsLoggingIn(false);
    }
  }

  function handleLogout() {
    clearSession();
    setUserSession(null);
  }

  // Automatically resolve card metadata (types, CMC, images) when opening the Finished 100-Card Deck tab!
  useEffect(() => {
    if (activeTab !== 'full100' || basePreconEntries.length === 0) return;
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
  }, [activeTab, basePreconEntries]);

  // Assembled Finished 100-Card Deck (Base Precon MINUS Cuts PLUS Added Upgrades!)
  const assembledFullDeck = useMemo(() => {
    interface AssembledEntry {
      name: string;
      count: number;
      isCommander: boolean;
      isUpgrade: boolean;
      pointsCost: number;
      card?: EngineCardInput;
      category: string;
    }

    function categorize(typeLine: string, isCmd: boolean): string {
      if (isCmd) return '👑 Commander';
      const tl = (typeLine || '').split(' // ')[0].toLowerCase();
      if (tl.includes('land')) return '🗺️ Lands';
      if (tl.includes('creature')) return '🐉 Creatures';
      if (tl.includes('planeswalker')) return '✨ Planeswalkers';
      if (tl.includes('instant')) return '⚡ Instants';
      if (tl.includes('sorcery')) return '🔥 Sorceries';
      if (tl.includes('artifact')) return '⚙️ Artifacts';
      if (tl.includes('enchantment')) return '🔮 Enchantments';
      if (tl.includes('battle')) return '⚔️ Battles';
      return '📜 Andre Kort';
    }

    const map = new Map<string, AssembledEntry>();

    // 1. Add surviving Precon cards (cuts are completely removed!)
    for (const entry of basePreconEntries) {
      const cutQty = cuts[entry.name] || 0;
      const surviving = entry.count - cutQty;
      if (surviving <= 0) continue; // Removed cards are GONE!

      const card =
        resolvedPreconCards.get(entry.name.toLowerCase()) ||
        getCachedCard(entry.name);
      const key = entry.name.toLowerCase();
      map.set(key, {
        name: entry.name,
        count: surviving,
        isCommander: Boolean(entry.isCommander),
        isUpgrade: false,
        pointsCost: 0,
        card,
        category: categorize(card?.type_line || '', Boolean(entry.isCommander)),
      });
    }

    // 2. Add newly purchased Upgrade cards!
    for (const item of evaluatedCart) {
      const key = item.card.name.toLowerCase();
      const existing = map.get(key);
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
          category: categorize(item.card.type_line, false),
        });
      }
    }

    const allCards = Array.from(map.values()).sort((a, b) => {
      if (a.isCommander !== b.isCommander) return a.isCommander ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const totalCount = allCards.reduce((acc, c) => acc + c.count, 0);

    const CATEGORY_ORDER = [
      '👑 Commander',
      '🐉 Creatures',
      '✨ Planeswalkers',
      '⚡ Instants',
      '🔥 Sorceries',
      '⚙️ Artifacts',
      '🔮 Enchantments',
      '⚔️ Battles',
      '📜 Andre Kort',
      '🗺️ Lands',
    ];

    const filteredCards = allCards.filter((c) => {
      if (fullDeckFilter === 'upgrades') return c.isUpgrade;
      if (fullDeckFilter === 'precon') return !c.isUpgrade;
      return true;
    });

    const groups = CATEGORY_ORDER.map((cat) => {
      const items = filteredCards.filter((c) => c.category === cat);
      const count = items.reduce((acc, c) => acc + c.count, 0);
      return { category: cat, items, count };
    }).filter((g) => g.items.length > 0);

    return { allCards, filteredCards, groups, totalCount };
  }, [basePreconEntries, cuts, evaluatedCart, resolvedPreconCards, fullDeckFilter]);

  function handleExportBuildsJson() {
    const blob = new Blob([JSON.stringify(savedBuilds, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `precon-upgrade-decks-${new Date().toISOString().slice(0, 10)}.json`;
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
          const combined = Array.from(mergedMap.values()).sort((a, b) =>
            (b.updatedAt || '').localeCompare(a.updatedAt || '')
          );
          persistBuilds(combined);
          setSaveFeedback(`✅ Importerede ${parsed.length} gemte decks!`);
          setTimeout(() => setSaveFeedback(null), 2800);
        }
      } catch {
        alert('Ugyldig JSON-backupfil');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const filteredPrecons = useMemo(() => {
    const q = preconSearch.trim().toLowerCase();
    if (!q) return precons.slice(0, 48);
    return precons
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.set.toLowerCase().includes(q) ||
          p.commanders.some((c) => c.toLowerCase().includes(q))
      )
      .slice(0, 60);
  }, [precons, preconSearch]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 text-slate-100">
      {/* Top Sticky Budget Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-xl">
        <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 text-slate-950 shadow-lg shadow-amber-500/20">
                <Coins className="h-6 w-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-lg font-extrabold tracking-tight text-white sm:text-xl">
                    Precon Upgrade Vault
                  </h1>
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                    Precon = 0 pt
                  </span>
                  <span className="hidden rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-300 sm:inline-block">
                    Dec 2026 Live Engine
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  Aktiv base:{' '}
                  <button
                    onClick={() => setActiveTab('precon')}
                    className="font-semibold text-amber-300 underline decoration-amber-500/40 underline-offset-2 hover:text-amber-200"
                  >
                    {selectedPreconTitle}
                  </button>{' '}
                  <span className="text-slate-500">({selectedPreconSet})</span>
                </p>
              </div>
            </div>

            {/* Live Budget Meter */}
            <div className="flex flex-1 flex-col gap-1.5 lg:max-w-xl">
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-semibold uppercase tracking-wider text-slate-400">
                  Upgrade Point-Budget
                </span>
                <div className="flex items-center gap-3">
                  {maxSwapsLimit > 0 && (
                    <span
                      className={`font-mono text-xs font-bold ${
                        isOverSwapCap ? 'text-rose-400' : 'text-slate-300'
                      }`}
                    >
                      Swaps: {totalCardsAdded}/{maxSwapsLimit}
                    </span>
                  )}
                  <span className="font-mono text-sm font-black">
                    <span
                      className={
                        isOverBudget
                          ? 'text-rose-400'
                          : budgetPct > 85
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                      }
                    >
                      {totalPointsUsed.toFixed(1)}
                    </span>
                    <span className="text-slate-500"> / </span>
                    <span className="text-white">{budgetLimit} pt</span>
                    <span
                      className={`ml-2 text-xs font-semibold ${
                        isOverBudget ? 'text-rose-400' : 'text-slate-400'
                      }`}
                    >
                      (
                      {isOverBudget
                        ? `${Math.abs(remainingPoints).toFixed(1)} over!`
                        : `${remainingPoints.toFixed(1)} tilbage`}
                      )
                    </span>
                  </span>
                </div>
              </div>

              <div className="h-3 w-full overflow-hidden rounded-full bg-slate-800/90 p-0.5 ring-1 ring-slate-700/60">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isOverBudget
                      ? 'bg-gradient-to-r from-rose-600 to-red-500'
                      : budgetPct > 85
                      ? 'bg-gradient-to-r from-amber-500 to-orange-400'
                      : 'bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400'
                  }`}
                  style={{ width: `${budgetPct}%` }}
                />
              </div>
            </div>

            {/* Quick Budget Selector + Player Login */}
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-semibold text-slate-400">Budget:</label>
              <input
                type="number"
                min={5}
                max={1000}
                step={5}
                value={budgetLimit}
                onChange={(e) => setBudgetLimit(Math.max(1, Number(e.target.value) || 0))}
                className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-center font-mono text-sm font-bold text-amber-300 focus:border-amber-500 focus:outline-none"
              />
              <button
                onClick={handleShareUrl}
                title="Kopiér delbart link til din kammerat"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-amber-500/50 hover:bg-slate-800"
              >
                {copiedType === 'share' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    Link kopieret!
                  </>
                ) : (
                  <>
                    <Share2 className="h-3.5 w-3.5 text-amber-400" />
                    Del link
                  </>
                )}
              </button>

              {userSession ? (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-bold text-emerald-300">
                  <UserCheck className="h-3.5 w-3.5" />
                  <span>{userSession.username}</span>
                  {getEnvOrSavedCloudConfig() && (
                    <span title="Cloud-Sync aktiv">
                      <Cloud className="h-3.5 w-3.5 text-cyan-300" />
                    </span>
                  )}
                  <button
                    onClick={handleLogout}
                    title="Log ud"
                    className="ml-1 text-slate-400 hover:text-rose-300"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setShowLoginModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 transition hover:bg-cyan-500/25"
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  Log ind
                </button>
              )}
            </div>
          </div>

          {/* Navigation Tabs */}
          <nav className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-800/70 pt-2.5">
            {[
              {
                id: 'shop',
                label: '🛒 Upgrade Shop',
                icon: ShoppingBag,
                badge: totalCardsAdded > 0 ? `${totalCardsAdded}` : undefined,
              },
              {
                id: 'precon',
                label: '📦 1. Vælg Start-Precon (0 pt)',
                icon: Layers,
                badge: basePreconEntries.length > 0 ? 'Aktiv' : undefined,
              },
              {
                id: 'full100',
                label: '🃏 Mit Færdige Deck (100 kort)',
                icon: LayoutGrid,
                badge:
                  assembledFullDeck.totalCount > 0
                    ? `${assembledFullDeck.totalCount}`
                    : undefined,
              },
              {
                id: 'saved',
                label: '💾 Mine Gemte Decks',
                icon: FolderOpen,
                badge: savedBuilds.length > 0 ? `${savedBuilds.length}` : undefined,
              },
              { id: 'diff', label: '🔄 Auto-Scan Opgraderet Deck', icon: GitCompare },
              { id: 'engine', label: '⚙️ Motor & Point-Regler', icon: SlidersHorizontal },
            ].map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as any)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    active
                      ? 'bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20'
                      : 'bg-slate-900/70 text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.badge && (
                    <span
                      className={`rounded-full px-1.5 py-0.2 text-[10px] font-extrabold ${
                        active
                          ? 'bg-slate-950/20 text-slate-950'
                          : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Layout */}
      <main className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12">
        {/* LEFT COLUMN */}
        <section className="space-y-6 lg:col-span-8">
          {/* TAB 1: UPGRADE SHOP */}
          {activeTab === 'shop' && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 shadow-xl">
                <div className="flex flex-col gap-3 sm:flex-row">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={shopQuery}
                      onChange={(e) => setShopQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && handleShopSearch()}
                      placeholder='Søg på kortnavn eller Scryfall-filter (f.eks. "Rhystic Study", "t:dinosaur cmc<=3", "o:proliferate")...'
                      className="w-full rounded-xl border border-slate-700 bg-slate-950/80 py-2.5 pr-4 pl-10 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <button
                    onClick={() => handleShopSearch()}
                    disabled={isSearchingShop}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-2.5 text-sm font-extrabold text-slate-950 shadow-lg shadow-amber-500/20 transition hover:brightness-110 disabled:opacity-50"
                  >
                    <Search className="h-4 w-4" />
                    {isSearchingShop ? 'Søger...' : 'Søg Kort'}
                  </button>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] font-semibold text-slate-500">
                    Hurtig-kategorier:
                  </span>
                  {QUICK_SEARCH_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      onClick={() => {
                        setShopQuery(preset.query);
                        handleShopSearch(preset.query);
                      }}
                      className="rounded-full border border-slate-700/80 bg-slate-800/60 px-2.5 py-1 text-[11px] font-semibold text-slate-300 transition hover:border-amber-500/50 hover:text-amber-200"
                    >
                      {preset.label}
                    </button>
                  ))}

                  {commanderColorIdentity.length > 0 && (
                    <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={filterByCommanderColors}
                        onChange={(e) => setFilterByCommanderColors(e.target.checked)}
                        className="rounded border-slate-600 accent-amber-500"
                      />
                      Kun Commander-farver ({commanderColorIdentity.join('')})
                    </label>
                  )}
                </div>
              </div>

              {shopError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">
                  ⚠️ {shopError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {shopResults.map((card) => {
                  const val = evaluateCardValue(card, engineConfig, false);
                  const inPrecon =
                    preconCountMap.get(card.name.toLowerCase()) ||
                    preconCountMap.get(card.name.toLowerCase().split(' // ')[0].trim()) ||
                    0;
                  const inCart =
                    cart.find(
                      (c) => c.card.name.toLowerCase() === card.name.toLowerCase()
                    )?.count || 0;
                  const wouldExceed =
                    !inCart && totalPointsUsed + val.points > budgetLimit;
                  const isExpanded = expandedCardName === card.name;

                  return (
                    <ShopCardTile
                      key={card.id || card.name}
                      card={card}
                      valuation={val}
                      inPreconCount={inPrecon}
                      inCartCount={inCart}
                      wouldExceed={wouldExceed}
                      isExpanded={isExpanded}
                      onToggleExpand={() =>
                        setExpandedCardName(isExpanded ? null : card.name)
                      }
                      onAdd={() => addCardToCart(card, 1)}
                      onRemove={() => updateCartCount(card.name, -1)}
                    />
                  );
                })}
              </div>

              {!isSearchingShop && shopResults.length === 0 && (
                <div className="rounded-2xl border border-slate-800/70 bg-slate-900/40 p-10 text-center text-slate-400">
                  Ingen kort fundet. Prøv et andet søgeord eller vælg en hurtig-kategori ovenfor!
                </div>
              )}
            </div>
          )}

          {/* TAB 2: CHOOSE BASE PRECON (ALWAYS 0 PT) */}
          {activeTab === 'precon' && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4">
                <div className="flex items-start gap-3">
                  <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                  <div className="text-xs leading-relaxed text-slate-300">
                    <strong className="text-emerald-300">
                      Regel #1: Enhver Precon starter på 0.0 point!
                    </strong>{' '}
                    Når du vælger din officielle Commander Precon herunder, registreres alle dens 100 originale kort som gratis (
                    <code className="text-emerald-300">0 pt</code>), og vores live{' '}
                    <strong>Commander Spellbook Combo-detektor</strong> tjekker automatisk, om de upgrades du køber i shoppen danner nye 2-korts infinite combos med kortene i preconen!
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h2 className="text-base font-bold text-white">
                      Vælg blandt {precons.length} officielle Commander Precons
                    </h2>
                    <p className="text-xs text-slate-400">
                      Søg på precon-navn, commander eller sæt (f.eks. &quot;Pantlaza&quot;, &quot;Fallout&quot;, &quot;Bloomburrow&quot;, &quot;Warhammer&quot;)
                    </p>
                  </div>
                  <input
                    type="text"
                    value={preconSearch}
                    onChange={(e) => setPreconSearch(e.target.value)}
                    placeholder="Filtrér precons..."
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none sm:w-72"
                  />
                </div>

                <div className="mt-4 grid max-h-80 grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2">
                  {filteredPrecons.map((p) => {
                    const isSelected = selectedPreconTitle === p.name;
                    return (
                      <button
                        key={p.id}
                        onClick={() => selectOfficialPrecon(p)}
                        className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                          isSelected
                            ? 'border-amber-500 bg-amber-500/15'
                            : 'border-slate-800 bg-slate-950/60 hover:border-slate-600 hover:bg-slate-900'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="font-bold text-white">{p.name}</span>
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
                            {p.date.slice(0, 4)}
                          </span>
                        </div>
                        <span className="mt-0.5 text-xs text-amber-300/90">
                          👑 {p.commanders.join(' & ') || 'Commander Deck'}
                        </span>
                        <span className="mt-0.5 text-[11px] text-slate-500">{p.set}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <h3 className="text-sm font-bold text-white">
                  Eller indlæs en Precon fra Archidekt / Tekstliste
                </h3>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={customPreconUrl}
                    onChange={(e) => setCustomPreconUrl(e.target.value)}
                    placeholder="https://archidekt.com/decks/12345678/..."
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    onClick={() => handleLoadCustomPrecon(true)}
                    className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/25"
                  >
                    Hent Precon fra Archidekt
                  </button>
                </div>

                <textarea
                  value={customPreconInput}
                  onChange={(e) => setCustomPreconInput(e.target.value)}
                  rows={4}
                  placeholder={
                    'Indsæt evt. 100-korts startliste her:\n1 Pantlaza, Sun-Favored [Commander]\n1 Sol Ring\n1 Arcane Signet...'
                  }
                  className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-200 placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                />
                {customPreconInput.trim() && (
                  <button
                    onClick={() => handleLoadCustomPrecon(false)}
                    className="mt-2 rounded-xl bg-amber-500 px-4 py-2 text-xs font-extrabold text-slate-950"
                  >
                    Gem som 0-points Start-Precon
                  </button>
                )}
              </div>

              {basePreconEntries.length > 0 && (
                <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-white">
                        Kort i {selectedPreconTitle} (Klik for at markere Cuts: {totalCardsCut} taget ud / {totalCardsAdded} sat ind)
                      </h3>
                      <p className="text-xs text-slate-400">
                        Nuværende deckstørrelse:{' '}
                        <strong
                          className={
                            basePreconEntries.reduce((a, b) => a + b.count, 0) -
                              totalCardsCut +
                              totalCardsAdded ===
                            100
                              ? 'text-emerald-400'
                              : 'text-amber-300'
                          }
                        >
                          {basePreconEntries.reduce((a, b) => a + b.count, 0) -
                            totalCardsCut +
                            totalCardsAdded}{' '}
                          kort
                        </strong>
                      </p>
                    </div>
                    <button
                      onClick={handleAnalyzeFullPreconPL}
                      disabled={isResolvingPreconPL}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50"
                    >
                      <Trophy className="h-3.5 w-3.5" />
                      {isResolvingPreconPL
                        ? 'Beregner hele deckets PL...'
                        : 'Vis Før/Efter EDHPowerLevel (1–10)'}
                    </button>
                  </div>

                  <div className="mt-4 grid max-h-96 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                    {basePreconEntries.map((entry) => {
                      const cutQty = cuts[entry.name] || 0;
                      const isCut = cutQty > 0;
                      return (
                        <div
                          key={entry.name}
                          onClick={() => {
                            if (entry.isCommander) return;
                            setCuts((prev) => {
                              const curr = prev[entry.name] || 0;
                              const next = curr >= entry.count ? 0 : curr + 1;
                              return { ...prev, [entry.name]: next };
                            });
                          }}
                          className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-1.5 text-xs transition ${
                            entry.isCommander
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                              : isCut
                              ? 'border-rose-500/40 bg-rose-950/30 text-rose-300 line-through opacity-75'
                              : 'border-slate-800 bg-slate-950/50 text-slate-200 hover:border-slate-700'
                          }`}
                        >
                          <span className="truncate">
                            <span className="mr-1.5 font-mono text-slate-500">
                              {entry.count}x
                            </span>
                            {entry.isCommander && '👑 '}
                            {entry.name}
                          </span>
                          <span className="ml-2 shrink-0 font-mono text-[11px]">
                            {isCut ? `-${cutQty} CUT` : '0 pt'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: FINISHED 100-CARD DECK VIEW (PRECON MINUS CUTS + UPGRADES) */}
          {activeTab === 'full100' && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-extrabold text-white">
                        🃏 Dit Færdige Opgraderede Deck
                      </h2>
                      <span
                        className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-black ${
                          assembledFullDeck.totalCount === 100
                            ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : 'border border-amber-500/40 bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {assembledFullDeck.totalCount} / 100 kort
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      Her er det færdige deck: Alle kort du har skåret fra (<strong>{totalCardsCut} cuts</strong>) er helt fjernet, og dine tilføjede opgraderinger (<strong>✨ {totalCardsAdded} nye kort</strong>) er flettet ind!
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={handleCopyFull100Decklist}
                      disabled={assembledFullDeck.totalCount === 0}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-extrabold text-slate-950 shadow-md shadow-amber-500/20 hover:brightness-110 disabled:opacity-40"
                    >
                      {copiedType === 'full100' ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          Kopieret 100-korts liste!
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Kopiér Hele Decklisten
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Balance Warning if not 100 cards */}
                {basePreconEntries.length > 0 && assembledFullDeck.totalCount !== 100 && (
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                    <span>
                      ⚖️ Decket har lige nu <strong>{assembledFullDeck.totalCount} kort</strong>{' '}
                      ({assembledFullDeck.totalCount > 100
                        ? `du mangler at skære ${assembledFullDeck.totalCount - 100} kort fra preconen`
                        : `du har skåret ${100 - assembledFullDeck.totalCount} kort mere fra, end du har tilføjet`}).
                    </span>
                    <button
                      onClick={() => setActiveTab('precon')}
                      className="shrink-0 rounded-lg bg-amber-500/20 px-2.5 py-1 font-bold text-amber-300 hover:bg-amber-500/30"
                    >
                      Tilpas Cuts →
                    </button>
                  </div>
                )}

                {fullDeckLoadProgress && (
                  <div className="mt-3 text-xs text-cyan-300">
                    Henter korttyper og kortbilleder fra Scryfall ({fullDeckLoadProgress.loaded}/
                    {fullDeckLoadProgress.total})...
                  </div>
                )}

                {/* Filter & View Mode Toolbar */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { id: 'all', label: `Alle kort (${assembledFullDeck.totalCount})` },
                      { id: 'upgrades', label: `✨ Kun nye upgrades (${totalCardsAdded})` },
                      {
                        id: 'precon',
                        label: `📦 Bevarede precon-kort (${Math.max(0, assembledFullDeck.totalCount - totalCardsAdded)})`,
                      },
                    ].map((f) => (
                      <button
                        key={f.id}
                        onClick={() => setFullDeckFilter(f.id as any)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                          fullDeckFilter === f.id
                            ? 'bg-slate-700 text-white'
                            : 'bg-slate-950/60 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1">
                    <button
                      onClick={() => setFullDeckViewMode('categories')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold ${
                        fullDeckViewMode === 'categories'
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <List className="h-3.5 w-3.5" />
                      Kategorier
                    </button>
                    <button
                      onClick={() => setFullDeckViewMode('gallery')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold ${
                        fullDeckViewMode === 'gallery'
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                      Kort-Galleri
                    </button>
                  </div>
                </div>
              </div>

              {assembledFullDeck.totalCount === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-400">
                  Vælg først en Start-Precon under{' '}
                  <button
                    onClick={() => setActiveTab('precon')}
                    className="font-bold text-amber-300 underline"
                  >
                    📦 1. Vælg Start-Precon (0 pt)
                  </button>{' '}
                  for at se hele dit færdige 100-korts deck!
                </div>
              ) : fullDeckViewMode === 'categories' ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {assembledFullDeck.groups.map((grp) => (
                    <div
                      key={grp.category}
                      className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4"
                    >
                      <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                        <h3 className="text-sm font-extrabold text-white">
                          {grp.category}
                        </h3>
                        <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-xs font-bold text-slate-300">
                          {grp.count}
                        </span>
                      </div>
                      <ul className="mt-2.5 space-y-1.5">
                        {grp.items.map((item) => (
                          <li
                            key={item.name}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              item.isUpgrade
                                ? 'border-amber-500/40 bg-amber-500/10 text-amber-100'
                                : 'border-slate-800/70 bg-slate-950/40 text-slate-200'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="font-mono text-[11px] text-slate-400">
                                {item.count}x
                              </span>
                              <span className="truncate font-semibold">
                                {item.isUpgrade && (
                                  <span
                                    className="mr-1 text-amber-400"
                                    title="Nyt tilføjet upgrade-kort"
                                  >
                                    ✨
                                  </span>
                                )}
                                {item.name}
                              </span>
                            </div>
                            <span
                              className={`shrink-0 font-mono text-[11px] font-bold ${
                                item.isUpgrade ? 'text-amber-300' : 'text-emerald-400/80'
                              }`}
                            >
                              {item.isUpgrade
                                ? `${item.pointsCost.toFixed(1)} pt`
                                : '0 pt'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                  {assembledFullDeck.filteredCards.map((item) => (
                    <div
                      key={item.name}
                      className={`relative overflow-hidden rounded-xl border p-1.5 ${
                        item.isUpgrade
                          ? 'border-amber-500 bg-amber-500/10 shadow-md shadow-amber-500/15'
                          : 'border-slate-800 bg-slate-900/60'
                      }`}
                    >
                      {item.card?.image_url ? (
                        <img
                          src={item.card.image_url}
                          alt={item.name}
                          loading="lazy"
                          className="w-full rounded-lg"
                        />
                      ) : (
                        <div className="flex aspect-[2.5/3.5] items-center justify-center rounded-lg bg-slate-950 p-2 text-center text-xs font-bold text-slate-300">
                          {item.name}
                        </div>
                      )}
                      <div className="mt-1.5 flex items-center justify-between px-1 text-[11px]">
                        <span className="truncate font-bold text-white">
                          {item.count > 1 ? `${item.count}x ` : ''}
                          {item.name}
                        </span>
                        <span
                          className={`ml-1 shrink-0 font-mono font-bold ${
                            item.isUpgrade ? 'text-amber-300' : 'text-emerald-400'
                          }`}
                        >
                          {item.isUpgrade ? `✨ ${item.pointsCost.toFixed(1)}` : '0 pt'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB: SAVED DECKS LIBRARY */}
          {activeTab === 'saved' && (
            <div className="space-y-5">
              {/* Save Current Build Form */}
              <div className="rounded-2xl border border-amber-500/30 bg-slate-900/80 p-5 shadow-xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-white">
                      💾 Gem dit nuværende Precon-Build
                    </h2>
                    <p className="text-xs text-slate-400">
                      Aktiv precon: <strong className="text-amber-300">{selectedPreconTitle}</strong> •{' '}
                      <strong>{totalPointsUsed.toFixed(1)} / {budgetLimit} pt</strong> ({totalCardsAdded} nye kort, {totalCardsCut} cuts)
                    </p>
                  </div>
                  <button
                    onClick={handleStartFreshDeck}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    Start helt nyt deck
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className="text-[11px] font-bold uppercase text-slate-400">
                      Navn på deck / version
                    </label>
                    <input
                      type="text"
                      value={saveModalName}
                      onChange={(e) => setSaveModalName(e.target.value)}
                      placeholder={`F.eks. "${
                        selectedPreconTitle !== 'Ingen specifik precon valgt (Fri Shop)'
                          ? selectedPreconTitle
                          : 'Dino Precon'
                      } - 60pt Synergi"`}
                      className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400">
                      Spiller (valgfrit)
                    </label>
                    <input
                      type="text"
                      value={savePlayerName}
                      onChange={(e) => setSavePlayerName(e.target.value)}
                      placeholder="F.eks. Jacob"
                      className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2.5">
                  <button
                    onClick={() => handleSaveBuild(false)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2 text-xs font-extrabold text-slate-950 shadow-lg shadow-amber-500/20 hover:brightness-110"
                  >
                    <Save className="h-4 w-4" />
                    {activeBuildId ? 'Gem ændringer på aktivt deck' : 'Gem i Mine Decks'}
                  </button>

                  {activeBuildId && (
                    <button
                      onClick={() => handleSaveBuild(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/25"
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      Gem som ny kopi
                    </button>
                  )}

                  {saveFeedback && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      {saveFeedback}
                    </span>
                  )}
                </div>
              </div>

              {/* Saved Builds List + JSON Backup Export/Import */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold text-white">
                      📚 Dine Gemte Precon-Decks ({savedBuilds.length})
                    </h3>
                    <p className="text-xs text-slate-400">
                      Gemmes lokalt i din browser. Brug Backup-eksport hvis du vil gemme en fil på PC&apos;en eller sende hele din mappe til din kammerat.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {savedBuilds.length > 0 && (
                      <button
                        onClick={handleExportBuildsJson}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Eksportér Backup (.json)
                      </button>
                    )}
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-amber-500/50 hover:text-amber-300">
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

                {savedBuilds.length === 0 ? (
                  <div className="mt-4 rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
                    Du har ingen gemte decks i mappen endnu. Vælg en precon, køb et par upgrades og tryk på <strong>&quot;Gem i Mine Decks&quot;</strong> ovenfor (eller på Hurtig-Gem knappen i din kurv til højre)!
                  </div>
                ) : (
                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {savedBuilds.map((b) => {
                      const isCurrent = b.id === activeBuildId;
                      const upgCount = (b.cart || []).reduce((acc, c) => acc + c.count, 0);
                      const cutCount = Object.values(b.cuts || {}).reduce(
                        (acc: number, n: number) => acc + n,
                        0
                      );
                      return (
                        <div
                          key={b.id}
                          className={`flex flex-col justify-between rounded-xl border p-4 transition ${
                            isCurrent
                              ? 'border-amber-500 bg-amber-500/10 shadow-lg shadow-amber-500/10'
                              : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                          }`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-extrabold text-white">{b.name}</span>
                                  {isCurrent && (
                                    <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-black text-slate-950">
                                      AKTIV
                                    </span>
                                  )}
                                </div>
                                {b.player && (
                                  <span className="text-[11px] font-semibold text-cyan-300">
                                    👤 {b.player}
                                  </span>
                                )}
                              </div>
                              <span className="shrink-0 rounded-lg bg-slate-900 px-2 py-1 font-mono text-xs font-black text-amber-300">
                                {(b.pointsUsedSnapshot ?? 0).toFixed(1)} / {b.budgetLimit} pt
                              </span>
                            </div>

                            <div className="mt-2 text-xs text-slate-400">
                              📦 Base: <span className="text-slate-200">{b.selectedPreconTitle}</span>
                            </div>
                            <div className="mt-1 text-[11px] text-slate-500">
                              +{upgCount} nye kort • -{cutCount} cuts • Gemt{' '}
                              {new Date(b.updatedAt).toLocaleDateString('da-DK', {
                                day: '2-digit',
                                month: 'short',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </div>
                          </div>

                          <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
                            <button
                              onClick={() => handleLoadSavedBuild(b)}
                              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:brightness-110"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                              Indlæs Deck
                            </button>
                            <button
                              onClick={() => handleDeleteSavedBuild(b.id)}
                              title="Slet gemt deck"
                              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Shared League Decks (when Cloud Sync is connected) */}
              {leagueBuilds.length > 0 && (
                <div className="rounded-2xl border border-cyan-500/30 bg-slate-900/70 p-5">
                  <h3 className="text-base font-bold text-cyan-300">
                    🏆 Kammeraternes Gemte Liga-Decks ({leagueBuilds.length})
                  </h3>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {leagueBuilds.map((b) => (
                      <div
                        key={b.id}
                        className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-4"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-extrabold text-white">{b.name}</div>
                              <div className="text-[11px] font-semibold text-cyan-300">
                                👤 {b.player || 'Spiller'}
                              </div>
                            </div>
                            <span className="rounded-lg bg-slate-900 px-2 py-1 font-mono text-xs font-black text-amber-300">
                              {(b.pointsUsedSnapshot ?? 0).toFixed(1)} / {b.budgetLimit} pt
                            </span>
                          </div>
                          <div className="mt-2 text-xs text-slate-400">
                            📦 Base: <span className="text-slate-200">{b.selectedPreconTitle}</span>
                          </div>
                        </div>
                        <button
                          onClick={() => handleLoadSavedBuild(b)}
                          className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/20"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          Åbn & Se Deck
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Cloud Sync Setup Card */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cloud className="h-4 w-4 text-cyan-400" />
                    <h3 className="text-sm font-bold text-white">
                      ☁️ Cloud-Login på tværs af PC & Mobil (Valgfrit Supabase-link)
                    </h3>
                  </div>
                  <button
                    onClick={() => setShowCloudSetup(!showCloudSetup)}
                    className="text-xs font-semibold text-cyan-300 underline"
                  >
                    {showCloudSetup ? 'Skjul opsætning' : 'Forbind Cloud-database'}
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {getEnvOrSavedCloudConfig()
                    ? '✅ Cloud-database er forbundet! Når du logger ind med dit Brugernavn + PIN, synkroniseres dine decks i skyen.'
                    : 'Lige nu gemmer dit Brugernavn + PIN dine decks i denne browser. Vil I dele en gratis sky-database på tværs af alle enheder, kan I indsætte et gratis Supabase Project URL + Anon Key her.'}
                </p>

                {showCloudSetup && (
                  <div className="mt-3 space-y-3 border-t border-slate-800 pt-3 text-xs">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={cloudUrlInput}
                        onChange={(e) => setCloudUrlInput(e.target.value)}
                        placeholder="Supabase Project URL (https://xyz.supabase.co)"
                        className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                      />
                      <input
                        type="text"
                        value={cloudKeyInput}
                        onChange={(e) => setCloudKeyInput(e.target.value)}
                        placeholder="Supabase Public Anon Key"
                        className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => {
                          saveCloudConfig({
                            supabaseUrl: cloudUrlInput,
                            supabaseAnonKey: cloudKeyInput,
                          });
                          setSaveFeedback('☁️ Cloud-forbindelse gemt!');
                          setTimeout(() => setSaveFeedback(null), 2500);
                        }}
                        className="rounded-lg bg-cyan-500 px-3.5 py-1.5 font-bold text-slate-950"
                      >
                        Gem Cloud-forbindelse
                      </button>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
                          setSaveFeedback('📋 SQL-tabelscript kopieret!');
                          setTimeout(() => setSaveFeedback(null), 2500);
                        }}
                        className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200"
                      >
                        Kopiér SQL til Supabase
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: AUTO-DIFF SCANNER */}
          {activeTab === 'diff' && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <div className="flex items-start gap-3">
                  <ArrowRightLeft className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                  <div>
                    <h2 className="text-base font-bold text-white">
                      Auto-Scan dit opgraderede Archidekt-deck mod din 0-points Precon
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">
                      Indsæt et Archidekt-link eller en 100-korts liste her — så sammenligner appen automatisk med din valgte Start-Precon (
                      <strong>{selectedPreconTitle}</strong>), finder <em>kun</em> de nyindsatte kort, scanner for nye 2-korts combos og udregner præcis dit brugte point-budget!
                    </p>
                  </div>
                </div>

                <div className="mt-5">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Mulighed 1: Hent opgraderet deck direkte fra Archidekt URL
                  </label>
                  <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={upgradedArchidektUrl}
                      onChange={(e) => setUpgradedArchidektUrl(e.target.value)}
                      placeholder="https://archidekt.com/decks/15465930/belakor_precon_10_upgrades..."
                      className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
                    />
                    <button
                      onClick={() => handleRunAutoDiff(true)}
                      disabled={isRunningDiff}
                      className="rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-2.5 text-xs font-extrabold text-slate-950 shadow-lg shadow-amber-500/20 hover:brightness-110 disabled:opacity-50"
                    >
                      {isRunningDiff ? 'Scanner...' : 'Scan Archidekt Upgrades'}
                    </button>
                  </div>
                </div>

                <div className="mt-5">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Mulighed 2: Indsæt fuld 100-korts opgraderet deckliste (Tekst)
                  </label>
                  <textarea
                    value={upgradedInput}
                    onChange={(e) => setUpgradedInput(e.target.value)}
                    rows={8}
                    placeholder={'1 Commander Name\n1 Swords to Plowshares\n1 Rhystic Study\n...'}
                    className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-200 placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    onClick={() => handleRunAutoDiff(false)}
                    disabled={isRunningDiff}
                    className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-5 py-2.5 text-xs font-extrabold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    {isRunningDiff
                      ? 'Scanner kortpriser...'
                      : 'Find & Beregn Upgrades fra Tekstliste'}
                  </button>
                </div>

                {diffProgress && (
                  <div className="mt-4 text-xs text-cyan-300">
                    Henter laveste USD-priser & EDHREC-data fra Scryfall ({diffProgress.loaded}/
                    {diffProgress.total} kort)...
                  </div>
                )}

                {diffMessage && (
                  <div className="mt-4 rounded-xl border border-slate-700 bg-slate-950/80 p-3.5 text-xs text-slate-200">
                    {diffMessage}
                  </div>
                )}
              </div>

              {/* Shared League Decks (when Cloud Sync is connected) */}
              {leagueBuilds.length > 0 && (
                <div className="rounded-2xl border border-cyan-500/30 bg-slate-900/70 p-5">
                  <h3 className="text-base font-bold text-cyan-300">
                    🏆 Kammeraternes Gemte Liga-Decks ({leagueBuilds.length})
                  </h3>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {leagueBuilds.map((b) => (
                      <div
                        key={b.id}
                        className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-4"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-extrabold text-white">{b.name}</div>
                              <div className="text-[11px] font-semibold text-cyan-300">
                                👤 {b.player || 'Spiller'}
                              </div>
                            </div>
                            <span className="rounded-lg bg-slate-900 px-2 py-1 font-mono text-xs font-black text-amber-300">
                              {(b.pointsUsedSnapshot ?? 0).toFixed(1)} / {b.budgetLimit} pt
                            </span>
                          </div>
                          <div className="mt-2 text-xs text-slate-400">
                            📦 Base: <span className="text-slate-200">{b.selectedPreconTitle}</span>
                          </div>
                        </div>
                        <button
                          onClick={() => handleLoadSavedBuild(b)}
                          className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/20"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          Åbn & Se Deck
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Cloud Sync Setup Card */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cloud className="h-4 w-4 text-cyan-400" />
                    <h3 className="text-sm font-bold text-white">
                      ☁️ Cloud-Login på tværs af PC & Mobil (Valgfrit Supabase-link)
                    </h3>
                  </div>
                  <button
                    onClick={() => setShowCloudSetup(!showCloudSetup)}
                    className="text-xs font-semibold text-cyan-300 underline"
                  >
                    {showCloudSetup ? 'Skjul opsætning' : 'Forbind Cloud-database'}
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {getEnvOrSavedCloudConfig()
                    ? '✅ Cloud-database er forbundet! Når du logger ind med dit Brugernavn + PIN, synkroniseres dine decks i skyen.'
                    : 'Lige nu gemmer dit Brugernavn + PIN dine decks i denne browser. Vil I dele en gratis sky-database på tværs af alle enheder, kan I indsætte et gratis Supabase Project URL + Anon Key her.'}
                </p>

                {showCloudSetup && (
                  <div className="mt-3 space-y-3 border-t border-slate-800 pt-3 text-xs">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={cloudUrlInput}
                        onChange={(e) => setCloudUrlInput(e.target.value)}
                        placeholder="Supabase Project URL (https://xyz.supabase.co)"
                        className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                      />
                      <input
                        type="text"
                        value={cloudKeyInput}
                        onChange={(e) => setCloudKeyInput(e.target.value)}
                        placeholder="Supabase Public Anon Key"
                        className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => {
                          saveCloudConfig({
                            supabaseUrl: cloudUrlInput,
                            supabaseAnonKey: cloudKeyInput,
                          });
                          setSaveFeedback('☁️ Cloud-forbindelse gemt!');
                          setTimeout(() => setSaveFeedback(null), 2500);
                        }}
                        className="rounded-lg bg-cyan-500 px-3.5 py-1.5 font-bold text-slate-950"
                      >
                        Gem Cloud-forbindelse
                      </button>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
                          setSaveFeedback('📋 SQL-tabelscript kopieret!');
                          setTimeout(() => setSaveFeedback(null), 2500);
                        }}
                        className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200"
                      >
                        Kopiér SQL til Supabase
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: ENGINE & BUDGET RULES */}
          {activeTab === 'engine' && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <h2 className="text-base font-bold text-white">
                  Vælg jeres Upgrade-Budget & Liga-rammer
                </h2>
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {BUDGET_PRESETS.map((p) => (
                    <button
                      key={p.value}
                      onClick={() => setBudgetLimit(p.value)}
                      className={`rounded-xl border p-3.5 text-left transition ${
                        budgetLimit === p.value
                          ? 'border-amber-500 bg-amber-500/15'
                          : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-bold text-white">{p.label}</div>
                      <div className="mt-0.5 text-xs text-slate-400">{p.desc}</div>
                    </button>
                  ))}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-slate-800 pt-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-400">
                      Valgfrit loft på antal skiftede kort (0 = intet loft, kun point styrer)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={99}
                      value={maxSwapsLimit}
                      onChange={(e) =>
                        setMaxSwapsLimit(Math.max(0, Number(e.target.value) || 0))
                      }
                      className="mt-1 w-32 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-white"
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-white">
                      EDHPowerLevel Kortværdi-Motor (Dec 2026 Live Sync)
                    </h2>
                    <p className="text-xs text-slate-400">
                      Opdateret med alle 84 live-overrides, Permanent Fast Mana, Stax Spell-Tax MLD og Commander Spellbook 2-Card Combos!
                    </p>
                  </div>
                  <button
                    onClick={() => setEngineConfig(DEFAULT_ENGINE_CONFIG)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Nulstil
                  </button>
                </div>

                <div className="mt-4 space-y-3 text-xs">
                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <input
                      type="checkbox"
                      checked={engineConfig.includeEfficiency}
                      onChange={(e) =>
                        setEngineConfig({
                          ...engineConfig,
                          includeEfficiency: e.target.checked,
                        })
                      }
                      className="mt-0.5 accent-amber-500"
                    />
                    <div>
                      <div className="font-bold text-white">
                        Mana-Effektivitet / CMC-Skalering (×0.65 til ×1.10)
                      </div>
                      <div className="text-slate-400">
                        Billige spells (0–2 mana) ganges op til ×1.10, mens tunge 6+ mana kort nedskaleres til ×0.65 (1.75–6.0 CMC kurven).
                      </div>
                    </div>
                  </label>

                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <input
                      type="checkbox"
                      checked={engineConfig.includeOverrides}
                      onChange={(e) =>
                        setEngineConfig({
                          ...engineConfig,
                          includeOverrides: e.target.checked,
                        })
                      }
                      className="mt-0.5 accent-amber-500"
                    />
                    <div>
                      <div className="font-bold text-white">
                        Alle 84 Live EDHPowerLevel Kort-Overrides (inkl. Animar, Kaalia, Kenessos & Sol Ring ×8)
                      </div>
                      <div className="text-slate-400">
                        37 CMC-overrides (gratis spells → CMC 0, Cyclonic Rift → 5), 20 commander-multiplikatorer, 17 5c fetch-lande, 6 pris-multiplikatorer og 4 MLD-multiplikatorer.
                      </div>
                    </div>
                  </label>

                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <input
                      type="checkbox"
                      checked={engineConfig.includeBracketTax}
                      onChange={(e) =>
                        setEngineConfig({
                          ...engineConfig,
                          includeBracketTax: e.target.checked,
                        })
                      }
                      className="mt-0.5 accent-amber-500"
                    />
                    <div className="flex-1">
                      <div className="font-bold text-white">
                        Dec 2026 Bracket-Tillæg (Permanent Fast Mana, Game Changers, Tax-MLD, Extra Turns & 2-Card Combos)
                      </div>
                      <div className="text-slate-400">
                        Skelner nu mellem de 12 <em>Permanent Fast Mana</em>-kort (0 tilladt i B1–B3!), øvrige 47 Game Changers, Stax Spell-Tax MLD og nye 2-korts infinite combos.
                      </div>

                      {engineConfig.includeBracketTax && (
                        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                          <div>
                            <span className="text-[11px] text-rose-300">
                              ⚡ Permanent Fast Mana (+pt)
                            </span>
                            <input
                              type="number"
                              step={0.5}
                              value={engineConfig.permanentFastManaTax}
                              onChange={(e) =>
                                setEngineConfig({
                                  ...engineConfig,
                                  permanentFastManaTax: Number(e.target.value) || 0,
                                })
                              }
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                            />
                          </div>
                          <div>
                            <span className="text-[11px] text-amber-300">
                              🏆 Game Changer (+pt)
                            </span>
                            <input
                              type="number"
                              step={0.5}
                              value={engineConfig.gameChangerTax}
                              onChange={(e) =>
                                setEngineConfig({
                                  ...engineConfig,
                                  gameChangerTax: Number(e.target.value) || 0,
                                })
                              }
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                            />
                          </div>
                          <div>
                            <span className="text-[11px] text-purple-300">
                              🔗 Ny 2-Korts Combo (+pt)
                            </span>
                            <input
                              type="number"
                              step={0.5}
                              value={engineConfig.twoCardComboTax}
                              onChange={(e) =>
                                setEngineConfig({
                                  ...engineConfig,
                                  twoCardComboTax: Number(e.target.value) || 0,
                                })
                              }
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                            />
                          </div>
                          <div>
                            <span className="text-[11px] text-rose-300">
                              💥 MLD / Tax / Extra Turn (+pt)
                            </span>
                            <input
                              type="number"
                              step={0.5}
                              value={engineConfig.mldExtraTurnTax}
                              onChange={(e) =>
                                setEngineConfig({
                                  ...engineConfig,
                                  mldExtraTurnTax: Number(e.target.value) || 0,
                                })
                              }
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                            />
                          </div>
                          <div>
                            <span className="text-[11px] text-cyan-300">
                              🔎 Tutor (+pt)
                            </span>
                            <input
                              type="number"
                              step={0.5}
                              value={engineConfig.tutorTax}
                              onChange={(e) =>
                                setEngineConfig({
                                  ...engineConfig,
                                  tutorTax: Number(e.target.value) || 0,
                                })
                              }
                              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </label>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* RIGHT COLUMN: PERSISTENT UPGRADE SHOPPING CART */}
        <aside className="lg:col-span-4">
          <div className="sticky top-32 rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingBag className="h-5 w-5 text-amber-400" />
                <div>
                  <h2 className="text-base font-extrabold text-white">
                    Din Upgrade-Kurv
                  </h2>
                  {activeBuildId && saveModalName && (
                    <div className="text-[11px] font-semibold text-emerald-400">
                      💾 Aktivt: {saveModalName}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleSaveBuild(false)}
                  title="Hurtig-gem dette build i Mine Gemte Decks"
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25"
                >
                  <Save className="h-3.5 w-3.5" />
                  Gem
                </button>
                {cart.length > 0 && (
                  <button
                    onClick={() => {
                      setCart([]);
                      setCuts({});
                    }}
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Tøm
                  </button>
                )}
              </div>
            </div>

            {saveFeedback && (
              <div className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300">
                {saveFeedback}
              </div>
            )}

            {/* Summary KPIs */}
            <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-center">
              <div>
                <div className="text-[10px] font-bold uppercase text-slate-500">Brugt</div>
                <div
                  className={`font-mono text-base font-black ${
                    isOverBudget ? 'text-rose-400' : 'text-amber-300'
                  }`}
                >
                  {totalPointsUsed.toFixed(1)} pt
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase text-slate-500">Nye Kort</div>
                <div className="font-mono text-base font-black text-white">
                  {totalCardsAdded}
                  {totalCardsCut > 0 && (
                    <span className="text-xs font-normal text-slate-400">
                      {' '}
                      (-{totalCardsCut})
                    </span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase text-slate-500">Rå USD</div>
                <div className="font-mono text-base font-black text-emerald-400">
                  ${totalUsdAdded.toFixed(2)}
                </div>
              </div>
            </div>

            {/* Dec 2026 Warnings: Permanent Fast Mana, Game Changers, Extra Turn Chaining & 2-Card Combos! */}
            {pfmInCart > 0 && (
              <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-200">
                <Zap className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>
                  <strong>{pfmInCart} Permanent Fast Mana</strong> i kurven (0 tilladt i Bracket 1–3!)
                </span>
              </div>
            )}

            {gameChangersInCart > 0 && (
              <div className="mt-2 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
                <Trophy className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  Indeholder <strong>{gameChangersInCart}</strong> WotC Game Changer
                  {gameChangersInCart > 1 ? 's' : ''} (maks 3 i B3)
                </span>
              </div>
            )}

            {hasExtraTurnChainingInCart && (
              <div className="mt-2 flex items-center gap-2 rounded-lg border border-purple-500/40 bg-purple-500/15 px-3 py-1.5 text-xs text-purple-200">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-purple-300" />
                <span>
                  <strong>Extra Turn Chaining:</strong> Du har kombineret Extra Turn med Copy/Recursion!
                </span>
              </div>
            )}

            {isCheckingCombos && (
              <div className="mt-2 text-[11px] text-slate-400">
                🔍 Tjekker Commander Spellbook for 2-korts combos...
              </div>
            )}

            {detectedCombos.newUpgradeCombos.length > 0 && (
              <div className="mt-2.5 rounded-xl border border-purple-500/50 bg-purple-950/35 p-3 text-xs text-purple-100">
                <div className="flex items-center justify-between font-bold text-purple-300">
                  <span className="inline-flex items-center gap-1.5">
                    <InfinityIcon className="h-4 w-4" />
                    {detectedCombos.newUpgradeCombos.length} Ny 2-Korts Infinite Combo!
                  </span>
                  {newComboSurcharge > 0 && (
                    <span className="rounded bg-purple-500/30 px-1.5 py-0.5 font-mono text-[11px]">
                      +{newComboSurcharge.toFixed(1)} pt
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-purple-200/80">
                  Dine upgrades låser en 2-korts combo op (0 tilladt i Bracket 1–3):
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {detectedCombos.newUpgradeCombos.map((c) => (
                    <li
                      key={c.id}
                      className="rounded-lg border border-purple-500/30 bg-slate-950/60 p-2"
                    >
                      <a
                        href={c.spellbookUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold text-white hover:text-amber-300"
                      >
                        {c.cards.join(' + ')}
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                      <div className="mt-0.5 text-[10px] text-purple-300">
                        → {c.produces.slice(0, 2).join(', ')}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {isOverBudget && (
              <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                Du er {Math.abs(remainingPoints).toFixed(1)} point over jeres budget på{' '}
                {budgetLimit} pt!
              </div>
            )}

            {beforeAfterSummary && (
              <div className="mt-3 rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-3 text-xs">
                <div className="font-bold text-cyan-300">
                  📊 Fuld 100-korts EDHPowerLevel Simulering
                </div>
                <div className="mt-1.5 flex items-center justify-between font-mono">
                  <span className="text-slate-400">
                    Start-Precon:{' '}
                    <strong className="text-white">
                      PL {beforeAfterSummary.before.powerLevel.toFixed(2)}
                    </strong>{' '}
                    ({beforeAfterSummary.before.score} score)
                  </span>
                  <span className="font-bold text-cyan-300">
                    → PL {beforeAfterSummary.after.powerLevel.toFixed(2)}
                  </span>
                </div>
              </div>
            )}

            {/* Cart Items List */}
            <div className="mt-4 max-h-[380px] space-y-2 overflow-y-auto pr-1">
              {evaluatedCart.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                  Din precon starter på{' '}
                  <strong className="text-emerald-400">0.0 point</strong>.
                  <br />
                  Tilføj upgrades fra shoppen til venstre — vælg f.eks. 3 dyre bomber (~20 pt) eller 20+ billige synergi-kort (~3 pt)!
                </div>
              ) : (
                evaluatedCart.map(({ card, count, valuation, linePoints }) => (
                  <div
                    key={card.name}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5"
                  >
                    {card.image_url && (
                      <img
                        src={card.image_url}
                        alt={card.name}
                        className="h-12 w-9 shrink-0 rounded object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-white">
                        {card.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                        <span className="font-mono font-bold text-amber-300">
                          {linePoints.toFixed(1)} pt
                        </span>
                        <span>•</span>
                        <span>${card.lowest_usd.toFixed(2)}</span>
                        {valuation.isPermanentFastMana ? (
                          <span className="text-rose-400" title="Permanent Fast Mana">
                            ⚡
                          </span>
                        ) : (
                          valuation.isGameChanger && (
                            <span className="text-amber-400" title="Game Changer">
                              🏆
                            </span>
                          )
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => updateCartCount(card.name, -1)}
                        className="rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-rose-500/50 hover:text-rose-300"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-5 text-center font-mono text-xs font-bold">
                        {count}
                      </span>
                      <button
                        onClick={() => addCardToCart(card, 1)}
                        className="rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {cart.length > 0 && (
              <div className="mt-4 flex flex-col gap-2 border-t border-slate-800 pt-3">
                <button
                  onClick={handleCopyUpgrades}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-500 py-2.5 text-xs font-extrabold text-slate-950 shadow-lg shadow-amber-500/20 hover:brightness-110"
                >
                  {copiedType === 'list' ? (
                    <>
                      <Check className="h-4 w-4" />
                      Kopieret Upgrades + Cuts!
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      Kopiér Upgrade-Liste (+Cuts)
                    </>
                  )}
                </button>
                {basePreconEntries.length > 0 && (
                  <button
                    onClick={handleCopyFull100Decklist}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 py-2 text-xs font-bold text-slate-200 hover:border-amber-500/50 hover:text-amber-200"
                  >
                    {copiedType === 'full100' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        Hele 100-korts listen kopieret!
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Kopiér Fuld 100-Korts Deckliste (til Archidekt/Moxfield)
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        </aside>
      </main>

      {/* Player Login Modal (Simple Username + PIN!) */}
      {showLoginModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-white">
                👤 Spiller-Login / Opret Profil
              </h2>
              <button
                onClick={() => setShowLoginModal(false)}
                className="text-xs font-bold text-slate-400 hover:text-white"
              >
                ✕ Luk
              </button>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">
              Skriv dit spillernavn og en selvvalgt 4+ cifret PIN-kode. Hvis brugernavnet ikke findes endnu, oprettes din profil automatisk, så dine gemte decks knyttes til dit login!
            </p>

            <form onSubmit={handlePlayerLoginSubmit} className="mt-4 space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-300">
                  Spillernavn / Brugernavn
                </label>
                <input
                  type="text"
                  required
                  value={loginUsernameInput}
                  onChange={(e) => setLoginUsernameInput(e.target.value)}
                  placeholder="F.eks. Jacob"
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-amber-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300">
                  PIN-kode / Kodeord (mindst 4 tegn)
                </label>
                <input
                  type="password"
                  required
                  value={loginPinInput}
                  onChange={(e) => setLoginPinInput(e.target.value)}
                  placeholder="••••"
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              {loginError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/15 p-2.5 text-xs text-rose-200">
                  ⚠️ {loginError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowLoginModal(false)}
                  className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-bold text-slate-300 hover:bg-slate-800"
                >
                  Annuller
                </button>
                <button
                  type="submit"
                  disabled={isLoggingIn}
                  className="rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-2 text-xs font-extrabold text-slate-950 shadow-lg shadow-amber-500/20 hover:brightness-110 disabled:opacity-50"
                >
                  {isLoggingIn ? 'Logger ind...' : 'Log ind / Opret'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function ShopCardTile({
  card,
  valuation,
  inPreconCount,
  inCartCount,
  wouldExceed,
  isExpanded,
  onToggleExpand,
  onAdd,
  onRemove,
}: {
  card: EngineCardInput;
  valuation: CardValuationBreakdown;
  inPreconCount: number;
  inCartCount: number;
  wouldExceed: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onAdd: () => void;
  onRemove: () => void;
}) {
  const tierColor =
    valuation.points >= 18
      ? 'from-rose-500 to-amber-500 text-slate-950'
      : valuation.points >= 10
      ? 'from-amber-400 to-yellow-500 text-slate-950'
      : valuation.points >= 5
      ? 'from-cyan-400 to-blue-500 text-slate-950'
      : 'from-emerald-400 to-teal-500 text-slate-950';

  return (
    <div
      className={`flex flex-col justify-between rounded-2xl border p-3.5 transition ${
        inCartCount > 0
          ? 'border-amber-500/70 bg-amber-500/5 shadow-lg shadow-amber-500/10'
          : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
      }`}
    >
      <div className="flex gap-3.5">
        <div className="relative w-24 shrink-0">
          {card.image_url ? (
            <img
              src={card.image_url}
              alt={card.name}
              loading="lazy"
              className="w-24 rounded-lg shadow-md"
            />
          ) : (
            <div className="flex h-32 w-24 items-center justify-center rounded-lg bg-slate-800 text-center text-[10px] text-slate-400">
              {card.name}
            </div>
          )}
          <div
            className={`absolute -top-2 -left-2 rounded-lg bg-gradient-to-r px-2 py-0.5 font-mono text-xs font-black shadow-md ${tierColor}`}
          >
            {valuation.points.toFixed(1)} pt
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-between">
          <div>
            <div className="flex items-start justify-between gap-1">
              <h3
                className="truncate text-sm font-extrabold text-white"
                title={card.name}
              >
                {card.name}
              </h3>
            </div>
            <p className="truncate text-[11px] text-slate-400">{card.type_line}</p>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-slate-300">
              <span title="Laveste Scryfall USD-pris">
                💵 ${valuation.lowestUsd.toFixed(2)}
              </span>
              <span title="EDHREC Popularitets-rang">
                📈 #{card.edhrec_rank ?? '—'}
              </span>
              {!valuation.isLand && (
                <span title="Mana-effektivitetsfaktor">
                  ⚡ ×{valuation.efficiencyMultiplier.toFixed(2)}
                </span>
              )}
            </div>

            <div className="mt-2 flex flex-wrap gap-1">
              {inPreconCount > 0 && (
                <span className="rounded-md border border-emerald-400/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                  ✓ Allerede i Precon (0 pt)
                </span>
              )}
              {valuation.tags.map((t) => (
                <span
                  key={t.label}
                  title={t.detail}
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    TAG_TONE_CLASSES[t.tone] || TAG_TONE_CLASSES.slate
                  }`}
                >
                  {t.label}
                </span>
              ))}
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              onClick={onToggleExpand}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-slate-200"
            >
              <Info className="h-3.5 w-3.5" />
              Formel
              {isExpanded ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>

            {inCartCount > 0 ? (
              <div className="flex items-center gap-1.5">
                <button
                  onClick={onRemove}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-bold text-rose-300 hover:bg-slate-700"
                >
                  Fjern
                </button>
                <span className="rounded-lg bg-amber-500/20 px-2.5 py-1 font-mono text-xs font-extrabold text-amber-300">
                  I kurv ({inCartCount})
                </span>
              </div>
            ) : (
              <button
                onClick={onAdd}
                disabled={inPreconCount > 0 && !valuation.isBasicLand}
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                  inPreconCount > 0 && !valuation.isBasicLand
                    ? 'cursor-not-allowed bg-slate-800 text-slate-500'
                    : wouldExceed
                    ? 'border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                    : 'bg-amber-500 text-slate-950 hover:brightness-110'
                }`}
              >
                <Plus className="h-3.5 w-3.5" />
                {inPreconCount > 0 && !valuation.isBasicLand
                  ? 'Sidder i Precon'
                  : `Køb (${valuation.points.toFixed(1)} pt)`}
              </button>
            )}
          </div>
        </div>
      </div>

      {isExpanded && (
        <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/90 p-3 text-[11px] text-slate-300">
          <div className="grid grid-cols-2 gap-y-1 font-mono">
            <span className="text-slate-400">Pris-score (0–12.5):</span>
            <span className="text-right">
              +{valuation.priceScore.toFixed(2)}{' '}
              <span className="text-slate-500">
                (${valuation.effectiveUsd.toFixed(2)})
              </span>
            </span>

            <span className="text-slate-400">Popularitet (0–7.5):</span>
            <span className="text-right">+{valuation.popularityScore.toFixed(2)}</span>

            <span className="text-slate-400">Rå Impact (inkl. type):</span>
            <span className="text-right font-semibold text-white">
              {valuation.rawImpact.toFixed(2)}
            </span>

            <span className="text-slate-400">
              CMC-Effektivitet (CMC {valuation.effectiveCmc}):
            </span>
            <span className="text-right text-cyan-300">
              ×{valuation.efficiencyMultiplier.toFixed(3)}
            </span>

            {valuation.bonusPoints > 0 && (
              <>
                <span className="text-slate-400">Bracket / Fixing tillæg:</span>
                <span className="text-right text-amber-300">
                  +{valuation.bonusPoints.toFixed(1)}
                </span>
              </>
            )}

            <span className="border-t border-slate-800 pt-1 font-sans font-bold text-amber-300">
              Samlet Kort-Pris:
            </span>
            <span className="border-t border-slate-800 pt-1 text-right font-bold text-amber-300">
              {valuation.points.toFixed(1)} pt
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
