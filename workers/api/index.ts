// TrackOja API on Cloudflare Workers: every server function, one Worker.
//
// The functions are the same files Supabase Edge runs (supabase/functions);
// this router picks one by the first part of the path and hands it the Worker's
// secrets. Both URL shapes work, so callers only change the host:
//   https://api.trackoja.cv/paystack-webhook
//   https://api.trackoja.cv/functions/v1/paystack-webhook   (what supabase-js and pg_cron call)
//
// The database and logins stay on Supabase; functions reach them with
// SUPABASE_URL and the keys set as Worker secrets (see README.md here), or keys
// set in the platform dashboard, which win over Worker secrets.
import { loadDashboardKeys, setEnv } from '../../supabase/functions/_shared/env.ts';
import { handler as dailyDigest } from '../../supabase/functions/daily-digest/index.ts';
import { handler as deleteAccount } from '../../supabase/functions/delete-account/index.ts';
import { handler as logLogout } from '../../supabase/functions/log-logout/index.ts';
import { handler as mediaUploadUrl } from '../../supabase/functions/media-upload-url/index.ts';
import { handler as merchantMoniepoint } from '../../supabase/functions/merchant-moniepoint/index.ts';
import { handler as merchantPosReconcile } from '../../supabase/functions/merchant-pos-reconcile/index.ts';
import { handler as opayInitiatePayment } from '../../supabase/functions/opay-initiate-payment/index.ts';
import { handler as opayWebhook } from '../../supabase/functions/opay-webhook/index.ts';
import { handler as paymentsConfig } from '../../supabase/functions/payments-config/index.ts';
import { handler as paystackInitialize } from '../../supabase/functions/paystack-initialize/index.ts';
import { handler as paystackVerify } from '../../supabase/functions/paystack-verify/index.ts';
import { handler as paystackWebhook } from '../../supabase/functions/paystack-webhook/index.ts';
import { handler as supportMessages } from '../../supabase/functions/support-messages/index.ts';
import { handler as usetallyCatalog } from '../../supabase/functions/usetally-catalog/index.ts';
import { handler as usetallyConnect } from '../../supabase/functions/usetally-connect/index.ts';
import { handler as usetallyDisconnect } from '../../supabase/functions/usetally-disconnect/index.ts';
import { handler as usetallyStock } from '../../supabase/functions/usetally-stock/index.ts';
import { handler as usetallySync } from '../../supabase/functions/usetally-sync/index.ts';

type Handler = (req: Request) => Promise<Response>;
const ROUTES: Record<string, Handler> = {
  'daily-digest': dailyDigest,
  'delete-account': deleteAccount,
  'log-logout': logLogout,
  'media-upload-url': mediaUploadUrl,
  'merchant-moniepoint': merchantMoniepoint,
  'merchant-pos-reconcile': merchantPosReconcile,
  'opay-initiate-payment': opayInitiatePayment,
  'opay-webhook': opayWebhook,
  'payments-config': paymentsConfig,
  'paystack-initialize': paystackInitialize,
  'paystack-verify': paystackVerify,
  'paystack-webhook': paystackWebhook,
  'support-messages': supportMessages,
  'usetally-catalog': usetallyCatalog,
  'usetally-connect': usetallyConnect,
  'usetally-disconnect': usetallyDisconnect,
  'usetally-stock': usetallyStock,
  'usetally-sync': usetallySync,
};

/** The function name from /name or /functions/v1/name */
export function routeName(pathname: string): string {
  return pathname.replace(/^\/+/, '').replace(/^functions\/v1\//, '').split('/')[0] ?? '';
}

export default {
  async fetch(req: Request, env: Record<string, unknown>): Promise<Response> {
    setEnv(env);
    const name = routeName(new URL(req.url).pathname);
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
  },
};
