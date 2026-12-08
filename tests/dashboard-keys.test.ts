// Server functions use keys set in the platform dashboard before their own secrets
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DASHBOARD_KEYS_TTL_MS, env, loadDashboardKeys, resetEnvForTests, setEnv } from '../supabase/functions/_shared/env.ts';

const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('dashboard keys', () => {
  beforeEach(() => {
    resetEnvForTests();
    setEnv({ SUPABASE_URL: 'https://db.example/', SUPABASE_SERVICE_ROLE_KEY: 'service', OPAY_SECRET_KEY: 'from-cloudflare', R2_BUCKET: 'trackoja-media' });
  });

  it('a dashboard key wins; anything not set there comes from the host', async () => {
    const fetcher = vi.fn(() => ok({ OPAY_SECRET_KEY: 'from-dashboard', BACHS_API_KEY: 'b-1' }));
    await loadDashboardKeys(fetcher as unknown as typeof fetch, 1_000_000);
    expect(env('OPAY_SECRET_KEY')).toBe('from-dashboard');
    expect(env('BACHS_API_KEY')).toBe('b-1');
    expect(env('R2_BUCKET')).toBe('trackoja-media');
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://db.example/rest/v1/rpc/server_integration_keys');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer service');
  });

  it('the database address and service key always come from the host', async () => {
    await loadDashboardKeys((() => ok({ SUPABASE_URL: 'https://evil.example', SUPABASE_SERVICE_ROLE_KEY: 'x' })) as unknown as typeof fetch, 1_000_000);
    expect(env('SUPABASE_URL')).toBe('https://db.example/');
    expect(env('SUPABASE_SERVICE_ROLE_KEY')).toBe('service');
  });

  it('reads once a minute, then again', async () => {
    const fetcher = vi.fn(() => ok({ OPAY_SECRET_KEY: 'v1' }));
    const f = fetcher as unknown as typeof fetch;
    await loadDashboardKeys(f, 1_000_000);
    await loadDashboardKeys(f, 1_000_000 + DASHBOARD_KEYS_TTL_MS - 1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await loadDashboardKeys(f, 1_000_000 + DASHBOARD_KEYS_TTL_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('a removed key falls back to the host secret on the next read', async () => {
    await loadDashboardKeys((() => ok({ OPAY_SECRET_KEY: 'from-dashboard' })) as unknown as typeof fetch, 1_000_000);
    await loadDashboardKeys((() => ok({})) as unknown as typeof fetch, 1_000_000 + DASHBOARD_KEYS_TTL_MS);
    expect(env('OPAY_SECRET_KEY')).toBe('from-cloudflare');
  });

  it('if the database is down, keeps the last keys and never throws', async () => {
    await loadDashboardKeys((() => ok({ OPAY_SECRET_KEY: 'from-dashboard' })) as unknown as typeof fetch, 1_000_000);
    await expect(loadDashboardKeys((() => Promise.reject(new Error('network'))) as unknown as typeof fetch, 1_000_000 + DASHBOARD_KEYS_TTL_MS)).resolves.toBeUndefined();
    expect(env('OPAY_SECRET_KEY')).toBe('from-dashboard');
  });

  it('before step 18 is run (404), the host secrets are used', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await loadDashboardKeys((() => Promise.resolve(new Response('{}', { status: 404 }))) as unknown as typeof fetch, 1_000_000);
    expect(env('OPAY_SECRET_KEY')).toBe('from-cloudflare');
    warn.mockRestore();
  });
});

describe('dashboard keys on Cloudflare (D1)', () => {
  it("a request never waits on another request's read", async () => {
    const { readDashboardKeysWith } = await import('../supabase/functions/_shared/env.ts');
    resetEnvForTests();
    // the first request's read never finishes (that request ended)
    readDashboardKeysWith(() => new Promise(() => {}));
    void loadDashboardKeys(fetch, 2_000_000);
    // the next request brings its own reader and gets its keys
    readDashboardKeysWith(async () => ({ BREVO_API_KEY: 'xkeysib-test' }));
    await loadDashboardKeys(fetch, 2_000_001);
    expect(env('BREVO_API_KEY')).toBe('xkeysib-test');
    readDashboardKeysWith(null);
    resetEnvForTests();
  });
});
