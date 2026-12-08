// What a screen showed last time, so opening it again shows the same thing at
// once while fresh data loads quietly. Kept in memory and also on this device
// (IndexedDB, like the till's product list), so reopening the app later starts
// from the last-known lists too.
//
// It belongs to one signed-in person: cleared on sign-out (auth.service), when a
// different person signs in on the device (AuthContext), and when a cashier
// switches in with their PIN (cashier.service). Anything older than 3 days is
// dropped when the app opens. Losing it only means loading from the server.
import { deviceKv } from './kv-store';

const KEY = 'screens';
const MAX_AGE_MS = 3 * 86_400_000;
const SAVE_AFTER_MS = 1000;

type Saved = { owner: string; savedAt: number; entries: [string, unknown][] };

const store = new Map<string, unknown>();
let owner: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

export function readScreen<T>(key: string): T | null { return (store.get(key) as T | undefined) ?? null; }

export function saveScreen<T>(key: string, value: T): void {
  store.set(key, value);
  schedule();
}

/** Everything gone: memory and the copy on this device */
export function forgetScreens(): void {
  store.clear();
  if (timer) { clearTimeout(timer); timer = null; }
  void deviceKv().del(KEY).catch(() => undefined);
}

/**
 * The person signed in now. When it is someone else than the saved lists
 * belong to, they're dropped before anything shows.
 */
export function setScreensOwner(userId: string | null): void {
  if (userId && owner && owner !== userId) forgetScreens();
  owner = userId;
  if (userId && store.size) schedule();
}

function schedule() {
  if (!owner || typeof window === 'undefined') return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (!owner) return;
    const saved: Saved = { owner, savedAt: Date.now(), entries: [...store.entries()] };
    void deviceKv().set(KEY, saved).catch(() => undefined);
  }, SAVE_AFTER_MS);
}

/**
 * Read the lists saved on this device into memory. Called once before the app
 * draws (main.tsx), so the first screen can use them. Never throws.
 */
export async function loadSavedScreens(now = Date.now()): Promise<void> {
  try {
    const saved = await deviceKv().get<Saved>(KEY);
    if (!saved || !Array.isArray(saved.entries) || typeof saved.owner !== 'string') return;
    if (now - Number(saved.savedAt) > MAX_AGE_MS) { void deviceKv().del(KEY).catch(() => undefined); return; }
    owner = owner ?? saved.owner;
    if (owner !== saved.owner) return;
    for (const [k, v] of saved.entries) if (!store.has(k)) store.set(k, v);
  } catch { /* start without them */ }
}
