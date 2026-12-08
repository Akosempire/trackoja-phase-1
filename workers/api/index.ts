// TrackOja API on Cloudflare Workers: every server function, one Worker.
//
// The functions are the same files Supabase Edge runs (supabase/functions);
// this router picks one by the first part of the path and hands it the Worker's
// secrets. Both URL shapes work, so callers only change the host:
//   https://api.trackoja.cv/bachs-webhook
//   https://api.trackoja.cv/functions/v1/checkout-start   (what the app's functions.invoke calls)
//
// The database and logins stay on Supabase; functions reach them with
// SUPABASE_URL and the keys set as Worker secrets (see README.md here), or keys
// set in the platform dashboard, which win over Worker secrets.
import { env as setting, loadDashboardKeys, readDashboardKeysWith, setEnv } from '../../supabase/functions/_shared/env.ts';
import { useServerDatabase } from '../../supabase/functions/_shared/db.ts';
import { createServerClient } from './src/server-client.ts';
import { serverIntegrationKeys, setKeysEncryptionKey } from './src/rpc/platform-admin/keys.ts';
import { purgeDueBusinesses } from './src/rpc/jobs.ts';
import { createAuth } from './src/auth/service.ts';
import { handleAuth } from './src/auth/routes.ts';
import { brevoMailer } from './src/auth/brevo.ts';
import { json } from './src/http.ts';
import { handleData } from './src/data/routes.ts';
import { handleTrack } from './src/track.ts';
import { handleSpeed } from './src/speed.ts';
import { handleMediaUpload, type MediaBucket } from './src/media.ts';
import { useMailer } from './src/mail.ts';
import type { D1Database } from './src/db.ts';
import { handler as dailyDigest } from '../../supabase/functions/daily-digest/index.ts';
import { handler as deleteAccount } from '../../supabase/functions/delete-account/index.ts';
import { handler as logLogout } from '../../supabase/functions/log-logout/index.ts';
import { handler as mediaUploadUrl } from '../../supabase/functions/media-upload-url/index.ts';
import { handler as merchantMoniepoint } from '../../supabase/functions/merchant-moniepoint/index.ts';
import { handler as merchantPosReconcile } from '../../supabase/functions/merchant-pos-reconcile/index.ts';
import { handler as opayInitiatePayment } from '../../supabase/functions/opay-initiate-payment/index.ts';
import { handler as bachsWebhook } from '../../supabase/functions/bachs-webhook/index.ts';
import { handler as opayWebhook } from '../../supabase/functions/opay-webhook/index.ts';
import { handler as paymentsConfig } from '../../supabase/functions/payments-config/index.ts';
import { handler as checkoutStart } from '../../supabase/functions/checkout-start/index.ts';
import { handler as checkoutVerify } from '../../supabase/functions/checkout-verify/index.ts';
import { handler as supportMessages } from '../../supabase/functions/support-messages/index.ts';
import { handler as usetallyCatalog } from '../../supabase/functions/usetally-catalog/index.ts';
import { handler as usetallyConnect } from '../../supabase/functions/usetally-connect/index.ts';
import { handler as usetallyDisconnect } from '../../supabase/functions/usetally-disconnect/index.ts';
import { handler as usetallyStock } from '../../supabase/functions/usetally-stock/index.ts';
import { handler as usetallySync } from '../../supabase/functions/usetally-sync/index.ts';

type Handler = (req: Request) => Promise<Response>;

/** Headers every API reply carries: never cached, never sniffed as HTML, never framed */
export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

export function secured(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}
const ROUTES: Record<string, Handler> = {
  'daily-digest': dailyDigest,
  'delete-account': deleteAccount,
  'log-logout': logLogout,
  'media-upload-url': mediaUploadUrl,
  'merchant-moniepoint': merchantMoniepoint,
  'merchant-pos-reconcile': merchantPosReconcile,
  'opay-initiate-payment': opayInitiatePayment,
  'bachs-webhook': bachsWebhook,
  'opay-webhook': opayWebhook,
  'payments-config': paymentsConfig,
  'checkout-start': checkoutStart,
  'checkout-verify': checkoutVerify,
  'support-messages': supportMessages,
  'usetally-catalog': usetallyCatalog,
  'usetally-connect': usetallyConnect,
  'usetally-disconnect': usetallyDisconnect,
  'usetally-stock': usetallyStock,
  'usetally-sync': usetallySync,
};

/** Continue with Google: keys from the dashboard (or Cloudflare), and the app to send people back to */
function googleDeps() {
  return { google: () => ({ clientId: setting('GOOGLE_CLIENT_ID'), clientSecret: setting('GOOGLE_CLIENT_SECRET') }), appUrl: setting('APP_URL') ?? 'https://trackoja.cv' };
}

/** The function name from /name or /functions/v1/name */
export function routeName(pathname: string): string {
  return pathname.replace(/^\/+/, '').replace(/^functions\/v1\//, '').split('/')[0] ?? '';
}

/**
 * BACKEND=cloudflare (a Worker variable) switches the server functions and the
 * dashboard keys from Supabase to D1. Until then everything stays on Supabase.
 */
export function useBackend(env: Record<string, unknown>) {
  const db = env.DB as D1Database | undefined;
  const jwtSecret = env.AUTH_JWT_SECRET as string | undefined;
  const codePepper = env.AUTH_CODE_PEPPER as string | undefined;
  setKeysEncryptionKey(env.KEYS_ENCRYPTION_KEY as string | undefined);
  if (env.BACKEND !== 'cloudflare' || !db || !jwtSecret || !codePepper) {
    useServerDatabase(null);
    readDashboardKeysWith(null);
    return null;
  }
  // the mail settings are read when a code is sent, so keys saved a minute ago work
  const auth = createAuth({ db, jwtSecret, codePepper, mail: (m) => brevoMailer(setting('BREVO_API_KEY'), setting('BREVO_SENDER_EMAIL'))(m), ...googleDeps() });
  useServerDatabase(({ authorization }) => createServerClient(db, auth, { authorization }));
  // staff invitations and other emails sent from named calls
  useMailer((m) => brevoMailer(setting('BREVO_API_KEY'), setting('BREVO_SENDER_EMAIL'))(m), setting('APP_URL') ?? 'https://trackoja.cv');
  readDashboardKeysWith(() => serverIntegrationKeys(db));
  return { db, auth };
}

/** Calls one of the functions the way a scheduler would, with its token */
async function runJob(name: string, tokenName: string, body: unknown = { source: 'cron' }): Promise<void> {
  const token = setting(tokenName);
  if (!token) { console.warn(`${name} skipped: ${tokenName} is not set`); return; }
  const res = await ROUTES[name](new Request(`https://api.trackoja.cv/${name}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
  if (!res.ok) console.warn(`${name} answered ${res.status}`);
}

/** What pg_cron did, on Cloudflare: see [triggers] in wrangler.toml */
export async function scheduled(cron: string, env: Record<string, unknown>): Promise<void> {
  setEnv(env);
  const backend = useBackend(env);
  // while the database is still Supabase, pg_cron keeps doing these
  if (!backend) return;
  await loadDashboardKeys();
  if (cron === '0 6 * * *') {
    // 06:00 UTC (7am in Lagos), as pg_cron did: remove businesses past their 30 days, then send the end-of-day emails
    await purgeDueBusinesses(backend.db);
    // the sign-up journey is kept for 180 days
    await backend.db.prepare('DELETE FROM signup_events WHERE created_at < ?').bind(new Date(Date.now() - 180 * 86_400_000).toISOString()).run();
    // speed reports are kept for 30 days
    await backend.db.prepare('DELETE FROM speed_samples WHERE created_at < ?').bind(new Date(Date.now() - 30 * 86_400_000).toISOString()).run();
    await runJob('daily-digest', 'DIGEST_TOKEN');
  } else if (cron === '*/5 * * * *') {
    await runJob('merchant-pos-reconcile', 'MONIEPOINT_RECONCILE_TOKEN');
  } else {
    await runJob('usetally-sync', 'USETALLY_SYNC_TOKEN');
  }
}

export default {
  async fetch(req: Request, env: Record<string, unknown>): Promise<Response> {
    return secured(await route(req, env));
  },
  async scheduled(event: { cron: string }, env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(scheduled(event.cron, env).catch((err) => console.error('scheduled job failed', err)));
  },
};

async function route(req: Request, env: Record<string, unknown>): Promise<Response> {
    setEnv(env);
    useBackend(env);
    const pathname = new URL(req.url).pathname;
    // Sign-in on D1 (replaces Supabase Auth). Off until the D1 database is bound.
    const authPath = pathname.match(/^\/auth\/v1\/([a-z]+)\/?$/);
    const dataPath = pathname.match(/^\/rest\/v1\/(query|rpc\/[a-z0-9_]+)\/?$/);
    const trackPath = /^\/track\/?$/.test(pathname);
    const speedPath = /^\/speed\/?$/.test(pathname);
    const mediaPath = /^\/media\/upload\/?$/.test(pathname);
    if (authPath || dataPath || trackPath || speedPath || mediaPath) {
      const db = env.DB as D1Database | undefined;
      const jwtSecret = env.AUTH_JWT_SECRET as string | undefined;
      const codePepper = env.AUTH_CODE_PEPPER as string | undefined;
      if (!db || !jwtSecret || !codePepper) return json({ error: 'not_set_up', message: "TrackOja on Cloudflare isn't set up yet." }, 503);
      await loadDashboardKeys();
      const auth = createAuth({ db, jwtSecret, codePepper, mail: brevoMailer(setting('BREVO_API_KEY'), setting('BREVO_SENDER_EMAIL')), ...googleDeps() });
      if (trackPath) return handleTrack(req, db, auth);
      if (speedPath) return handleSpeed(req, db, auth);
      if (mediaPath) return handleMediaUpload(req, { db, auth, bucket: env.MEDIA as MediaBucket | undefined, publicUrl: setting('R2_PUBLIC_URL') });
      return authPath ? handleAuth(req, authPath[1], auth) : handleData(req, dataPath![1], db, auth);
    }
    const name = routeName(pathname);
    const handler = ROUTES[name];
    if (!handler) {
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    try {
      await loadDashboardKeys();
      return await handler(req);
    } catch (err) {
      console.error(`${name} failed`, err);
      return new Response(JSON.stringify({ error: 'Something went wrong. Try again.' }), {
        status: 500, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }
}
