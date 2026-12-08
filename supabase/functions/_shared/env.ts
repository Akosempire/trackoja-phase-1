// Settings and secrets for the server functions, wherever they run.
// On Supabase Edge they come from Deno.env; on Cloudflare Workers the router
// (workers/api) hands its env in with setEnv() before calling a function.
//
// Keys set in the platform dashboard (Integrations → Keys) are kept in Supabase
// Vault and loaded with loadDashboardKeys(). They win over the same name set in
// Cloudflare or Supabase secrets. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
// always come from the host: they are needed to read the dashboard keys.
type Env = Record<string, unknown>;
let workerEnv: Env | null = null;
let dashboard: Record<string, string> = {};
let loadedAt = 0;
let loading: Promise<void> | null = null;

/** How long dashboard keys are kept before they're read again */
export const DASHBOARD_KEYS_TTL_MS = 60_000;
const BOOTSTRAP = new Set(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);

/** Called by the Cloudflare Worker router with its env bindings */
export function setEnv(env: Env) { workerEnv = env; }

/** A setting from the host only (Worker env or Deno.env) */
function hostEnv(name: string): string | undefined {
  if (workerEnv) {
    const value = workerEnv[name];
    return typeof value === 'string' ? value : undefined;
  }
  // deno-lint-ignore no-explicit-any
  const deno = (globalThis as any).Deno;
  return deno?.env?.get(name) ?? undefined;
}

/** A secret or setting by name, or undefined when it isn't set */
export function env(name: string): string | undefined {
  if (!BOOTSTRAP.has(name) && dashboard[name]) return dashboard[name];
  return hostEnv(name);
}

/**
 * Reads the dashboard keys (cached for a minute). Never throws: if the database
 * can't be reached, the last keys read (or the host's own secrets) are used.
 */
export function loadDashboardKeys(fetcher: typeof fetch = fetch, now = Date.now()): Promise<void> {
  if (now - loadedAt < DASHBOARD_KEYS_TTL_MS) return Promise.resolve();
  if (keysReader) {
    // Cloudflare: each request reads for itself. A read started by another
    // request is never shared, since it can't settle once that request ends.
    const read = keysReader;
    return (async () => {
      try {
        const data = await read();
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(data)) if (typeof v === 'string' && v !== '') next[k] = v;
        dashboard = next;
      } catch (err) {
        console.warn('dashboard keys not loaded', err instanceof Error ? err.message : 'unknown error');
      } finally {
        loadedAt = now;
      }
    })();
  }
  if (loading) return loading;
  const url = hostEnv('SUPABASE_URL');
  const service = hostEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !service) return Promise.resolve();
  loading = (async () => {
    try {
      const res = await fetcher(`${url.replace(/\/+$/, '')}/rest/v1/rpc/server_integration_keys`, {
        method: 'POST',
        headers: { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          const next: Record<string, string> = {};
          for (const [k, v] of Object.entries(data)) if (typeof v === 'string' && v !== '') next[k] = v;
          dashboard = next;
        }
        loadedAt = now;
      } else {
        // not set up yet (step 18 not run) or a bad key: try again next minute
        loadedAt = now;
        console.warn(`dashboard keys not loaded (${res.status})`);
      }
    } catch (err) {
      console.warn('dashboard keys not loaded', err instanceof Error ? err.message : 'unknown error');
    } finally {
      loading = null;
    }
  })();
  return loading;
}

let keysReader: (() => Promise<Record<string, string>>) | null = null;
/** On Cloudflare the keys come from D1 (encrypted there), not Supabase Vault */
export function readDashboardKeysWith(reader: (() => Promise<Record<string, string>>) | null) {
  // a new reader comes with every request (it holds that request's database);
  // only switching between D1 and Supabase starts the cache again
  if ((reader == null) !== (keysReader == null)) loadedAt = 0;
  keysReader = reader;
}

/** For tests: forget everything loaded */
export function resetEnvForTests() { workerEnv = null; dashboard = {}; loadedAt = 0; loading = null; keysReader = null; }

/** Start serving when running on Supabase Edge (Deno); a no-op on Workers */
export function serveOnDeno(handler: (req: Request) => Promise<Response> | Response) {
  // deno-lint-ignore no-explicit-any
  const deno = (globalThis as any).Deno;
  if (deno?.serve && !workerEnv) {
    deno.serve(async (req: Request) => { await loadDashboardKeys(); return handler(req); });
  }
}
