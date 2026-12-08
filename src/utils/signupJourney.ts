// The sign-up journey, reported to our own server (never to an ad network) so
// the admin console can show where new owners get to and where they get stuck.
// Only runs on the Cloudflare backend. Never throws and never slows a screen.
import { BACKEND, supabase } from '../config/supabase';

export type JourneyStep =
  | 'landing' | 'signup_page' | 'signup_sent' | 'google_started' | 'code_page' | 'email_confirmed'
  | 'onboarding' | 'business_type' | 'business_created' | 'plan_page' | 'trial_started' | 'payment_started' | 'paid' | 'dashboard';

const API = ((import.meta.env.VITE_FUNCTIONS_URL as string | undefined) ?? 'https://api.trackoja.cv').replace(/\/+$/, '');
const VISITOR_KEY = 'tk_visitor';
const SENT_KEY = 'tk_journey_sent';

function store(kind: 'local' | 'session'): Storage | null {
  try { return kind === 'local' ? window.localStorage : window.sessionStorage; } catch { return null; }
}

/** A random id for this browser, so steps before sign-in join up */
export function visitorId(): string {
  const s = store('local');
  let id = s?.getItem(VISITOR_KEY) ?? null;
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    id = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
    try { s?.setItem(VISITOR_KEY, id); } catch { /* private window: a new id each visit */ }
  }
  return id;
}

async function send(body: Record<string, unknown>): Promise<void> {
  if (BACKEND !== 'cloudflare' || typeof window === 'undefined') return;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
    await fetch(`${API}/track`, { method: 'POST', headers, keepalive: true, body: JSON.stringify({ visitor: visitorId(), path: window.location.pathname, ...body }) });
  } catch { /* reporting must never get in the way */ }
}

/**
 * A step reached. `once` steps (like opening a page) are sent once per browser
 * tab session, so refreshing doesn't count twice. `email` is only for the
 * sign-up form, before there's an account to read it from.
 */
export function trackStep(step: JourneyStep, opts: { once?: boolean; email?: string } = {}): void {
  if (opts.once) {
    const s = store('session');
    const sent = new Set((s?.getItem(SENT_KEY) ?? '').split(',').filter(Boolean));
    if (sent.has(step)) return;
    sent.add(step);
    try { s?.setItem(SENT_KEY, [...sent].join(',')); } catch { /* fine */ }
  }
  void send({ step, email: opts.email });
}

/** An error a new owner saw at this step, in the words the screen showed them */
export function trackProblem(step: JourneyStep, message: string, opts: { email?: string } = {}): void {
  void send({ step, kind: 'error', detail: message.slice(0, 300), email: opts.email });
}
