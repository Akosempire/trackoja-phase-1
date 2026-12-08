// How fast the app is for this shop, reported to our own server (never to an
// outside service) so the admin console's Speed page shows real numbers by
// network and place. Only the name of each call and how long it took; never
// what was in it. Batched about once a minute, and when the tab is left.
// Never throws and never slows a screen.
import { BACKEND, supabase } from '../config/supabase';
import { observeRequests } from '../config/d1Client';

const API = ((import.meta.env.VITE_FUNCTIONS_URL as string | undefined) ?? 'https://api.trackoja.cv').replace(/\/+$/, '');
const MAX_BATCH = 120;
const KEEP = 400;
type Sample = { kind: 'request' | 'open'; name: string; ms: number; ok: boolean };

const queue: Sample[] = [];
let started = false;
let opened = false;

function net(): string | undefined {
  return (navigator as Navigator & { connection?: { effectiveType?: string } }).connection?.effectiveType;
}

async function flush(): Promise<void> {
  if (queue.length === 0) return;
  const batch = queue.splice(0, MAX_BATCH);
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    await fetch(`${API}/speed`, {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ net: net(), samples: batch.map((s) => ({ ...s, ms: Math.round(s.ms) })) }),
    });
  } catch { /* reporting must never get in the way */ }
}

/** Start timing requests (once, after sign-in). */
export function startSpeedReport(): void {
  if (started || BACKEND !== 'cloudflare' || typeof window === 'undefined') return;
  started = true;
  observeRequests((name, ms, ok) => {
    queue.push({ kind: 'request', name, ms, ok });
    if (queue.length > KEEP) queue.splice(0, queue.length - KEEP);
  });
  window.setInterval(() => { void flush(); }, 60_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flush(); });
}

/** How long the app took to open, from the page load to the first screen with the menu. Once per visit. */
export function noteAppOpened(): void {
  if (opened || BACKEND !== 'cloudflare' || typeof performance === 'undefined') return;
  opened = true;
  queue.push({ kind: 'open', name: 'app', ms: performance.now(), ok: true });
}
