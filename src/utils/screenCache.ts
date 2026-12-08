// What a screen showed last time, kept in memory for this visit, so going back
// to it shows the same thing at once while fresh data loads quietly. Cleared on
// sign-out (auth.service), so the next person on the device never sees it.
const store = new Map<string, unknown>();

export function readScreen<T>(key: string): T | null { return (store.get(key) as T | undefined) ?? null; }
export function saveScreen<T>(key: string, value: T): void { store.set(key, value); }
export function forgetScreens(): void { store.clear(); }
