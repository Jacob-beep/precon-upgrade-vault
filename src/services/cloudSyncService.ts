/**
 * cloudSyncService.ts
 *
 * Lightweight Player Login (Username + 4-digit PIN) with:
 *  - Local multi-account storage out-of-the-box
 *  - Instant REST Cloud Sync when a free Supabase URL + Anon Key is configured
 *    (either baked into env `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` or pasted in UI).
 *
 * PIN is hashed client-side via SHA-256 before ever leaving the browser.
 */

export interface UserSession {
  username: string;
  pinHash: string;
}

export interface CloudConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

const SESSION_KEY = 'precon_vault_user_session_v1';
const CLOUD_CFG_KEY = 'precon_vault_cloud_cfg_v1';
const LOCAL_USERS_KEY = 'precon_vault_local_users_v1';

// Built-in default Supabase Cloud for Precon Upgrade Vault!
const DEFAULT_SUPABASE_URL = 'https://wfrddmvvfgsdekauijpd.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_U41pGVyfrAfQxsFr6PJLSQ_PELdGGCR';

export function getEnvOrSavedCloudConfig(): CloudConfig | null {
  const envUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const envKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (envUrl && envKey) {
    return { supabaseUrl: envUrl.replace(/\/$/, ''), supabaseAnonKey: envKey.trim() };
  }
  try {
    const raw = localStorage.getItem(CLOUD_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.supabaseUrl && parsed.supabaseAnonKey) {
        return {
          supabaseUrl: String(parsed.supabaseUrl).replace(/\/$/, ''),
          supabaseAnonKey: String(parsed.supabaseAnonKey).trim(),
        };
      }
    }
  } catch {
    // ignore
  }
  return {
    supabaseUrl: DEFAULT_SUPABASE_URL,
    supabaseAnonKey: DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  };
}

export function saveCloudConfig(cfg: CloudConfig | null) {
  try {
    if (!cfg || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
      localStorage.removeItem(CLOUD_CFG_KEY);
    } else {
      localStorage.setItem(
        CLOUD_CFG_KEY,
        JSON.stringify({
          supabaseUrl: cfg.supabaseUrl.replace(/\/$/, ''),
          supabaseAnonKey: cfg.supabaseAnonKey.trim(),
        })
      );
    }
  } catch {
    // ignore
  }
}

export async function hashPin(username: string, pin: string): Promise<string> {
  const normalized = `${username.trim().toLowerCase()}::${pin.trim()}::precon_vault_v1`;
  const data = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function getSavedSession(): UserSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

function supabaseHeaders(anonKey: string, extra?: Record<string, string>) {
  return {
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

/**
 * Login or Register a user with Username + PIN.
 * - If Supabase Cloud is configured: verifies PIN against `vault_users` table (or auto-registers if new username!).
 * - Also mirrors in local browser account map for offline reliability.
 */
export async function loginOrRegisterPlayer(
  usernameRaw: string,
  pinRaw: string
): Promise<{ session: UserSession; isNewUser: boolean; cloudActive: boolean }> {
  const username = usernameRaw.trim();
  if (username.length < 2) {
    throw new Error('Brugernavn skal være mindst 2 tegn.');
  }
  if (pinRaw.trim().length < 4) {
    throw new Error('PIN / kode skal være mindst 4 tegn.');
  }

  const pinHash = await hashPin(username, pinRaw);
  const lowerUser = username.toLowerCase();
  const cloud = getEnvOrSavedCloudConfig();

  if (cloud) {
    const url = `${cloud.supabaseUrl}/rest/v1/vault_users?username_lower=eq.${encodeURIComponent(
      lowerUser
    )}&select=username,pin_hash`;
    const res = await fetch(url, {
      headers: supabaseHeaders(cloud.supabaseAnonKey),
    });

    if (!res.ok) {
      throw new Error(
        `Cloud-forbindelse fejlede (${res.status}). Tjek at Supabase SQL-tabellerne er oprettet.`
      );
    }

    const rows = await res.json();
    let isNewUser = false;

    if (Array.isArray(rows) && rows.length > 0) {
      if (rows[0].pin_hash !== pinHash) {
        throw new Error('Forkert PIN-kode for dette brugernavn!');
      }
    } else {
      // Register new user in cloud
      isNewUser = true;
      const createRes = await fetch(`${cloud.supabaseUrl}/rest/v1/vault_users`, {
        method: 'POST',
        headers: supabaseHeaders(cloud.supabaseAnonKey, {
          Prefer: 'return=representation',
        }),
        body: JSON.stringify({
          username_lower: lowerUser,
          username: username,
          pin_hash: pinHash,
        }),
      });
      if (!createRes.ok) {
        throw new Error('Kunne ikke oprette bruger i skyen.');
      }
    }

    const session: UserSession = { username: rows?.[0]?.username || username, pinHash };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    return { session, isNewUser, cloudActive: true };
  }

  // Local multi-user fallback when Cloud isn't connected yet
  const rawUsers = localStorage.getItem(LOCAL_USERS_KEY);
  const localUsers: Record<string, { username: string; pinHash: string }> = rawUsers
    ? JSON.parse(rawUsers)
    : {};

  let isNewUser = false;
  if (localUsers[lowerUser]) {
    if (localUsers[lowerUser].pinHash !== pinHash) {
      throw new Error('Forkert PIN-kode for denne lokale profil!');
    }
  } else {
    isNewUser = true;
    localUsers[lowerUser] = { username, pinHash };
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(localUsers));
  }

  const session: UserSession = {
    username: localUsers[lowerUser].username,
    pinHash,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return { session, isNewUser, cloudActive: false };
}

/**
 * Fetches saved decks for the logged-in user (plus shared league decks if requested) from Supabase Cloud
 */
export async function fetchCloudDecks(
  session: UserSession
): Promise<{ myDecks: any[]; leagueDecks: any[] } | null> {
  const cloud = getEnvOrSavedCloudConfig();
  if (!cloud) return null;

  const lowerUser = session.username.toLowerCase();

  // Fetch user's own decks + any shared league decks
  const url = `${cloud.supabaseUrl}/rest/v1/vault_decks?or=(owner_lower.eq.${encodeURIComponent(
    lowerUser
  )},is_shared.eq.true)&order=updated_at.desc`;

  const res = await fetch(url, {
    headers: supabaseHeaders(cloud.supabaseAnonKey),
  });
  if (!res.ok) return null;

  const rows: any[] = await res.json();
  const myDecks: any[] = [];
  const leagueDecks: any[] = [];

  for (const r of rows) {
    const payload = {
      ...(r.deck_data || {}),
      id: r.id,
      player: r.owner_name,
      isShared: Boolean(r.is_shared),
      updatedAt: r.updated_at || r.deck_data?.updatedAt,
    };
    if (r.owner_lower === lowerUser) {
      myDecks.push(payload);
    } else if (r.is_shared) {
      leagueDecks.push(payload);
    }
  }

  return { myDecks, leagueDecks };
}

/**
 * Upserts a saved deck build to Supabase Cloud.
 * Never overwrites another player's deck: checks existing row ownership first!
 */
export async function upsertCloudDeck(
  session: UserSession,
  build: any,
  isShared = true
): Promise<boolean> {
  const cloud = getEnvOrSavedCloudConfig();
  if (!cloud) return false;

  const lowerUser = session.username.toLowerCase();

  // Safety check: verify no other owner already owns this deck ID
  const checkUrl = `${cloud.supabaseUrl}/rest/v1/vault_decks?id=eq.${encodeURIComponent(
    build.id
  )}&select=owner_lower,pin_hash`;
  const checkRes = await fetch(checkUrl, {
    headers: supabaseHeaders(cloud.supabaseAnonKey),
  });
  if (checkRes.ok) {
    const existing = await checkRes.json();
    if (
      Array.isArray(existing) &&
      existing.length > 0 &&
      (existing[0].owner_lower !== lowerUser ||
        existing[0].pin_hash !== session.pinHash)
    ) {
      // Refuse to overwrite another player's deck!
      return false;
    }
  }

  const res = await fetch(`${cloud.supabaseUrl}/rest/v1/vault_decks`, {
    method: 'POST',
    headers: supabaseHeaders(cloud.supabaseAnonKey, {
      Prefer: 'resolution=merge-duplicates',
    }),
    body: JSON.stringify({
      id: build.id,
      owner_lower: session.username.toLowerCase(),
      owner_name: session.username,
      pin_hash: session.pinHash,
      is_shared: isShared,
      updated_at: build.updatedAt,
      deck_data: build,
    }),
  });

  return res.ok;
}

/**
 * Deletes a saved deck build from Supabase Cloud
 */
export async function deleteCloudDeck(
  session: UserSession,
  deckId: string
): Promise<boolean> {
  const cloud = getEnvOrSavedCloudConfig();
  if (!cloud) return false;

  const url = `${cloud.supabaseUrl}/rest/v1/vault_decks?id=eq.${encodeURIComponent(
    deckId
  )}&pin_hash=eq.${encodeURIComponent(session.pinHash)}`;

  const res = await fetch(url, {
    method: 'DELETE',
    headers: supabaseHeaders(cloud.supabaseAnonKey),
  });
  return res.ok;
}

export const SUPABASE_SETUP_SQL = `-- Kør dette én gang i Supabase -> SQL Editor:
create table if not exists public.vault_users (
  username_lower text primary key,
  username text not null,
  pin_hash text not null,
  created_at timestamptz default now()
);

create table if not exists public.vault_decks (
  id text primary key,
  owner_lower text not null references public.vault_users(username_lower) on delete cascade,
  owner_name text not null,
  pin_hash text not null,
  is_shared boolean default true,
  updated_at timestamptz default now(),
  deck_data jsonb not null
);

alter table public.vault_users enable row level security;
alter table public.vault_decks enable row level security;

create policy "Public read/insert users" on public.vault_users for all using (true) with check (true);
create policy "Public access decks" on public.vault_decks for all using (true) with check (true);`;
