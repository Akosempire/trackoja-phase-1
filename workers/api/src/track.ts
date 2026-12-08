// POST /track: the app reports a step of the sign-up journey, or an error a
// new owner saw. Anyone can call it (visitors aren't signed in yet), so it only
// takes known step names, short text, and a few events per visitor a minute.
import type { D1Database } from './db';
import type { Auth } from './auth/service';
import { bearer, CORS, json, readJson } from './http';

/** The journey, in order. The admin funnel shows these. */
export const SIGNUP_STEPS = [
  'landing', 'signup_page', 'signup_sent', 'google_started', 'code_page', 'email_confirmed',
  'onboarding', 'business_type', 'business_created', 'plan_page', 'trial_started', 'payment_started', 'paid', 'dashboard',
] as const;
export type SignupStep = (typeof SIGNUP_STEPS)[number];

const PER_MINUTE = 30;
const clip = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const validEmail = (v: string | null) => (v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v.toLowerCase() : null);

export function deviceOf(userAgent: string | null): string {
  const ua = userAgent ?? '';
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Mobi|Android|iPhone/i.test(ua)) return 'phone';
  return ua ? 'computer' : 'unknown';
}

export async function handleTrack(req: Request, db: D1Database, auth: Auth, now: () => number = Date.now): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Not found' }, 404);
  const body = await readJson(req);
  const step = clip(body.step, 40);
  const visitor = clip(body.visitor, 64);
  if (!step || !(SIGNUP_STEPS as readonly string[]).includes(step) || !visitor || !/^[A-Za-z0-9_-]{8,64}$/.test(visitor)) {
    return json({ ok: false }, 400);
  }
  const kind = body.kind === 'error' ? 'error' : 'step';
  const since = new Date(now() - 60_000).toISOString();
  const recent = await db.prepare('SELECT count(*) AS n FROM signup_events WHERE visitor_id = ? AND created_at > ?').bind(visitor, since).first<{ n: number }>();
  if ((recent?.n ?? 0) >= PER_MINUTE) return json({ ok: true });

  const me = await auth.userFromToken(bearer(req)).catch(() => null);
  const email = me?.user.email ?? validEmail(clip(body.email, 200));
  await db.prepare('INSERT INTO signup_events (id, visitor_id, user_id, email, step, kind, detail, path, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), visitor, me?.user.id ?? null, email, step, kind, clip(body.detail, 300), clip(body.path, 120),
      deviceOf(req.headers.get('User-Agent')), new Date(now()).toISOString())
    .run();
  return json({ ok: true });
}
