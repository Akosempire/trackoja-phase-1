// POST /speed: the app reports how long its requests took (and how long the app
// took to open), in batches. Signed-in people only, at most a few batches a
// minute each, names and numbers only. Cloudflare adds where it answered
// (colo) and the country. Read by the admin console's Speed page.
import type { D1Database } from './db';
import type { Auth } from './auth/service';
import { bearer, CORS, json, readJson } from './http';
import { deviceOf } from './track';

const MAX_SAMPLES = 120;
const BATCHES_PER_MINUTE = 4;
const NAME_RE = /^[a-z0-9_:./-]{1,80}$/i;

export async function handleSpeed(req: Request, db: D1Database, auth: Auth, now: () => number = Date.now): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Not found' }, 404);
  const me = await auth.userFromToken(bearer(req)).catch(() => null);
  if (!me) return json({ ok: false }, 401);
  const body = await readJson(req);
  const list = Array.isArray(body.samples) ? body.samples.slice(0, MAX_SAMPLES) : [];
  const samples = list
    .map((s: Record<string, unknown>) => ({
      kind: s?.kind === 'open' ? 'open' : 'request',
      name: typeof s?.name === 'string' && NAME_RE.test(s.name) ? s.name : null,
      ms: Math.round(Number(s?.ms)),
      ok: s?.ok === false ? 0 : 1,
    }))
    .filter((s: { name: string | null; ms: number }): s is { kind: string; name: string; ms: number; ok: number } => s.name != null && Number.isFinite(s.ms) && s.ms >= 0 && s.ms < 120_000);
  if (samples.length === 0) return json({ ok: true });

  const at = new Date(now()).toISOString();
  const since = new Date(now() - 60_000).toISOString();
  const recent = await db.prepare('SELECT count(DISTINCT created_at) AS n FROM speed_samples WHERE user_id = ? AND created_at > ?').bind(me.user.id, since).first<{ n: number }>();
  if ((recent?.n ?? 0) >= BATCHES_PER_MINUTE) return json({ ok: true });

  const cf = (req as Request & { cf?: { colo?: string; country?: string } }).cf;
  const colo = typeof cf?.colo === 'string' ? cf.colo.slice(0, 8) : null;
  const country = typeof cf?.country === 'string' ? cf.country.slice(0, 4) : null;
  const net = typeof body.net === 'string' && /^[a-z0-9-]{1,12}$/i.test(body.net) ? body.net : null;
  const device = deviceOf(req.headers.get('User-Agent'));
  await db.batch(samples.map((s: { kind: string; name: string; ms: number; ok: number }) =>
    db.prepare('INSERT INTO speed_samples (user_id, kind, name, ms, ok, colo, country, net, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(me.user.id, s.kind, s.name, s.ms, s.ok, colo, country, net, device, at)));
  return json({ ok: true });
}
