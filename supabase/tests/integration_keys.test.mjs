// Keys for outside services, set from the platform dashboard and kept in Vault.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const pool = new pg.Pool();
const one = async (sql, p = []) => (await pool.query(sql, p)).rows[0];
async function as(role, userId, sql, p = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    if (userId) await c.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    const r = await c.query(sql, p);
    await c.query('commit');
    return r;
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}
const owner = (u, sql, p) => as('authenticated', u, sql, p);

let boss, shopkeeper;
const set = (u, name, value) => owner(u, 'select public.platform_set_integration_key($1, $2) j', [name, value]).then((r) => r.rows[0].j);
const serverKeys = () => as('service_role', null, 'select public.server_integration_keys() j').then((r) => r.rows[0].j);

test.before(async () => {
  const s = Date.now();
  boss = (await one('insert into auth.users(email) values ($1) returning id', [`boss-${s}@a.test`])).id;
  shopkeeper = (await one('insert into auth.users(email) values ($1) returning id', [`shop-${s}@a.test`])).id;
  await pool.query('update public.users set is_platform_super_admin = true where id = $1', [boss]);
});
test.after(() => pool.end());

test('the owner sets a key; the dashboard sees only the last four characters', async () => {
  const r = await set(boss, 'paystack_secret_key_test', '  sk_test_abcdefgh1234  ');
  assert.equal(r.name, 'PAYSTACK_SECRET_KEY_TEST');
  assert.equal(r.hint, '1234');
  const list = (await owner(boss, 'select public.platform_integration_keys() j')).rows[0].j;
  const row = list.find((k) => k.name === 'PAYSTACK_SECRET_KEY_TEST');
  assert.equal(row.hint, '1234');
  assert.equal(JSON.stringify(list).includes('abcdefgh'), false, 'the value never reaches the browser');
});

test('the server reads the value; short values show no hint', async () => {
  await set(boss, 'MONIEPOINT_AMOUNT_UNIT', 'kobo');
  const keys = await serverKeys();
  assert.equal(keys.PAYSTACK_SECRET_KEY_TEST, 'sk_test_abcdefgh1234');
  assert.equal(keys.MONIEPOINT_AMOUNT_UNIT, 'kobo');
  const list = (await owner(boss, 'select public.platform_integration_keys() j')).rows[0].j;
  assert.equal(list.find((k) => k.name === 'MONIEPOINT_AMOUNT_UNIT').hint, null);
});

test('replacing a key keeps one Vault entry', async () => {
  await set(boss, 'OPAY_SECRET_KEY', 'OPAYPRV-first-value-0001');
  await set(boss, 'OPAY_SECRET_KEY', 'OPAYPRV-second-value-0002');
  assert.equal((await serverKeys()).OPAY_SECRET_KEY, 'OPAYPRV-second-value-0002');
  const n = await one("select count(*)::int n from vault.secrets where name = 'trackoja_key:OPAY_SECRET_KEY'");
  assert.equal(n.n, 1);
});

test('removing a key deletes it from Vault and the server falls back', async () => {
  await owner(boss, "select public.platform_remove_integration_key('OPAY_SECRET_KEY')");
  assert.equal((await serverKeys()).OPAY_SECRET_KEY, undefined);
  const n = await one("select count(*)::int n from vault.secrets where name = 'trackoja_key:OPAY_SECRET_KEY'");
  assert.equal(n.n, 0);
  const ev = await one("select string_agg(action, ',' order by id) a from public.integration_key_events where name = 'OPAY_SECRET_KEY'");
  assert.equal(ev.a, 'set,set,removed');
});

test('only a platform owner can change keys', async () => {
  await assert.rejects(set(shopkeeper, 'OPAY_SECRET_KEY', 'stolen-value-123456'), /Only a platform owner/);
  await assert.rejects(owner(shopkeeper, "select public.platform_remove_integration_key('PAYSTACK_SECRET_KEY_TEST')"), /Only a platform owner/);
  await assert.rejects(owner(shopkeeper, 'select public.platform_integration_keys()'), /permission required/);
});

test('signed-in users and the public can never read values or the tables', async () => {
  await assert.rejects(owner(boss, 'select public.server_integration_keys()'), /permission denied/);
  await assert.rejects(as('anon', null, 'select public.server_integration_keys()'), /permission denied/);
  await assert.rejects(owner(boss, 'select * from public.integration_keys'), /permission denied/);
  await assert.rejects(owner(boss, 'select * from vault.secrets'), /permission denied/);
});

test('the bootstrap keys and bad names are refused', async () => {
  await assert.rejects(set(boss, 'SUPABASE_SERVICE_ROLE_KEY', 'eyJhbGciOiJIUzI1NiJ9.x.y'), /stays in Cloudflare/);
  await assert.rejects(set(boss, 'supabase_url', 'https://x.supabase.co'), /stays in Cloudflare/);
  await assert.rejects(set(boss, 'my key!', 'value-1234567890'), /capital letters/);
  await assert.rejects(set(boss, 'BACHS_API_KEY', '   '), /Enter the key/);
});

test('any new service key can be added by name', async () => {
  await set(boss, 'BACHS_API_KEY', 'bachs_live_000000009999');
  assert.equal((await serverKeys()).BACHS_API_KEY, 'bachs_live_000000009999');
});
