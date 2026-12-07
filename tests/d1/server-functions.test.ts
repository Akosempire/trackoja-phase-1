// @vitest-environment node
// The server functions on D1: the same function files, with the database client
// the Worker hands them when BACKEND=cloudflare.
import { afterEach, describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { createAuth } from '../../workers/api/src/auth/service';
import { createServerClient } from '../../workers/api/src/server-client';
import { createClient, useServerDatabase } from '../../supabase/functions/_shared/db';
import { resetEnvForTests, setEnv } from '../../supabase/functions/_shared/env';
import { handler as logLogout } from '../../supabase/functions/log-logout/index';
import { handler as deleteAccount } from '../../supabase/functions/delete-account/index';
import { handler as paymentsConfig } from '../../supabase/functions/payments-config/index';
import { purgeDueBusinesses } from '../../workers/api/src/rpc/jobs';

function setup() {
  const w = makeWorld();
  const auth = createAuth({ db: w.db, jwtSecret: 'test-secret-test-secret-test-secret', codePepper: 'pepper', mail: async () => {} });
  useServerDatabase(({ authorization }) => createServerClient(w.db, auth, { authorization }));
  setEnv({ SUPABASE_URL: 'https://unused.example', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' });
  /** A real signed-in session for a user in the test world */
  async function signIn(uid: string) {
    const { email } = w.get<{ email: string }>('SELECT email FROM auth_users WHERE id = ?', uid);
    w.run("UPDATE auth_users SET password_hash = ? WHERE id = ?", await (await import('../../workers/api/src/auth/crypto')).hashPassword('correct horse'), uid);
    const s = await auth.signInWithPassword({ email, password: 'correct horse' });
    return `Bearer ${s.access_token}`;
  }
  return { w, auth, signIn };
}

afterEach(() => { useServerDatabase(null); resetEnvForTests(); });

describe('the server functions on D1', () => {
  it('server code sees every row and can write tables the app may not', async () => {
    const { w } = setup();
    const { org } = w.business();
    const admin = createClient('u', 'service');
    const ins = await admin.from('webhook_events').insert({ provider: 'bachs', event: 'checkout.completed', signature_valid: true, http_status: 200, outcome: 'settled' });
    expect(ins.error).toBeNull();
    const { data, error } = await admin.from('organizations').select('id, billing_status').eq('id', org).single();
    expect(error).toBeNull();
    expect(data).toEqual({ id: org, billing_status: 'active' });
    expect(w.get<{ n: number }>("SELECT count(*) AS n FROM webhook_events WHERE provider = 'bachs'").n).toBe(1);
  });

  it('a signed-in person gets their own rules, and unknown tokens get nothing', async () => {
    const { w, signIn } = setup();
    const { owner, store } = w.business();
    const other = w.business('Bola Stores', 'Bola');
    const header = await signIn(owner);
    const user = createClient('u', 'anon', { global: { headers: { Authorization: header } } });
    expect((await user.auth.getUser()).data.user.id).toBe(owner);
    const mine = await user.from('stores').select('id');
    expect(mine.data.map((r: { id: string }) => r.id)).toEqual([store]);
    expect((await user.from('stores').select('id').eq('id', other.store)).data).toEqual([]);
    const ok = await user.rpc('user_has_permission', { p_user_id: owner, p_store_id: store, p_permission_name: 'product:create' });
    expect(ok.data).toBe(true);
    const nobody = createClient('u', 'anon', { global: { headers: { Authorization: 'Bearer not-a-token' } } });
    expect((await nobody.auth.getUser()).data.user).toBeNull();
  });

  it('upsert updates the row that already has the same key', async () => {
    const { w } = setup();
    const { org, owner } = w.business();
    const admin = createClient('u', 'service');
    const row = { org_id: org, created_by: owner, updated_by: owner, provider: 'moniepoint', environment: 'sandbox', auth_mode: 'api_key', credential_ciphertext: 'x', credential_iv: 'y', status: 'configured' };
    const first = await admin.from('merchant_provider_connections').upsert(row, { onConflict: 'org_id,provider,environment' });
    expect(first.error?.message ?? null).toBeNull();
    expect((await admin.from('merchant_provider_connections').upsert({ ...row, status: 'connected' }, { onConflict: 'org_id,provider,environment' })).error).toBeNull();
    expect(w.rows('SELECT status FROM merchant_provider_connections WHERE org_id = ?', org)).toEqual([{ status: 'connected' }]);
  });

  it('log-logout records the sign-out for the business', async () => {
    const { w, signIn } = setup();
    const { owner, org } = w.business();
    const res = await logLogout(new Request('https://api.trackoja.cv/log-logout', { method: 'POST', headers: { Authorization: await signIn(owner) } }));
    expect(res.status).toBe(200);
    expect(w.get<{ n: number }>("SELECT count(*) AS n FROM audit_logs WHERE action = 'LOGOUT' AND org_id = ?", org).n).toBe(1);
  });

  it('payments-config answers a signed-in person and refuses everyone else', async () => {
    const { w, signIn } = setup();
    const { owner } = w.business();
    const ok = await paymentsConfig(new Request('https://api.trackoja.cv/payments-config', { method: 'POST', headers: { Authorization: await signIn(owner) } }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toHaveProperty('gateway', 'bachs');
    const no = await paymentsConfig(new Request('https://api.trackoja.cv/payments-config', { method: 'POST', headers: { Authorization: 'Bearer nope' } }));
    expect(no.status).toBe(401);
  });

  it('delete-account removes the person and closes their login', async () => {
    const { w, signIn } = setup();
    const { store } = w.business();
    const cashier = w.staff(store, 'cashier', 'Tunde');
    const header = await signIn(cashier);
    const res = await deleteAccount(new Request('https://api.trackoja.cv/delete-account', { method: 'POST', headers: { Authorization: header, 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: 'DELETE' }) }));
    expect(res.status).toBe(200);
    const login = w.get<{ email: string; banned_until: string | null }>('SELECT email, banned_until FROM auth_users WHERE id = ?', cashier);
    expect(login.email).toBe(`deleted-${cashier}@deleted.invalid`);
    expect(login.banned_until).not.toBeNull();
    expect(w.get<{ n: number }>('SELECT count(*) AS n FROM store_members WHERE user_id = ?', cashier).n).toBe(0);
  });
});

describe('daily clean-up on D1', () => {
  it('removes a business whose 30 days are up, and only that one', async () => {
    const w = makeWorld();
    const gone = w.business('Gone Stores', 'Gina');
    const kept = w.business('Kept Stores', 'Kemi');
    w.product(gone.store, gone.owner);
    w.run("UPDATE organizations SET deletion_due_at = '2026-01-01T00:00:00.000Z', deletion_requested_by = ? WHERE id = ?", gone.owner, gone.org);
    expect(await purgeDueBusinesses(w.db, Date.parse('2026-12-07T06:00:00Z'))).toBe(1);
    expect(w.get<{ n: number }>('SELECT count(*) AS n FROM organizations WHERE id = ?', gone.org).n).toBe(0);
    expect(w.get<{ n: number }>('SELECT count(*) AS n FROM products WHERE store_id = ?', gone.store).n).toBe(0);
    expect(w.get<{ n: number }>('SELECT count(*) AS n FROM business_deletions WHERE org_id = ?', gone.org).n).toBe(1);
    expect(w.get<{ n: number }>('SELECT count(*) AS n FROM organizations WHERE id = ?', kept.org).n).toBe(1);
  });
});
