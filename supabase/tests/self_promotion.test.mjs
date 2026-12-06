// Signed-in users can't promote themselves or switch their own billing
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const pool = new pg.Pool();
const one = async (sql, p = []) => (await pool.query(sql, p)).rows[0];
async function as(userId, sql, p = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    const r = await c.query(sql, p);
    await c.query('commit');
    return r;
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}

let me, org;
test.before(async () => {
  me = (await one('insert into auth.users(email) values ($1) returning id', [`self-${Date.now()}@a.test`])).id;
  org = (await as(me, "insert into public.organizations (name, slug, owner_id, billing_status) values ('Mine', $1, $2, 'suspended') returning id", [`mine-${Date.now()}`, me])).rows[0].id;
});
test.after(() => pool.end());

test('a user cannot make themselves a platform admin or owner', async () => {
  await assert.rejects(as(me, 'update public.users set is_platform_admin = true where id = $1', [me]), /only change your name/);
  await assert.rejects(as(me, 'update public.users set is_platform_super_admin = true where id = $1', [me]), /only change your name/);
  const r = await one('select is_platform_admin, is_platform_super_admin from public.users where id = $1', [me]);
  assert.deepEqual(r, { is_platform_admin: false, is_platform_super_admin: false });
});

test('nor change their email, status or verification', async () => {
  await assert.rejects(as(me, "update public.users set email = 'boss@trackoja.cv' where id = $1", [me]));
  await assert.rejects(as(me, "update public.users set status = 'active', email_verified_at = now() where id = $1", [me]));
});

test('ordinary profile changes still work', async () => {
  await as(me, "update public.users set first_name = 'Ada', phone = '0803', current_org_id = $2, last_login_at = now() where id = $1", [me, org]);
  assert.equal((await one('select first_name from public.users where id = $1', [me])).first_name, 'Ada');
});

test('an owner cannot switch their own billing, sandbox, trial or plan', async () => {
  for (const set of ["billing_status = 'active'", 'is_sandbox = true', "trial_ends_at = now() + interval '1 year'", 'owner_id = null']) {
    await assert.rejects(as(me, `update public.organizations set ${set} where id = $1`, [org]), /only be changed by TrackOja/, set);
  }
  await as(me, "update public.organizations set name = 'Ada Stores', timezone = 'Africa/Lagos', billing_email = 'a@b.c' where id = $1", [org]);
  assert.equal((await one('select name from public.organizations where id = $1', [org])).name, 'Ada Stores');
});

test('a new business made by the app starts with no billing perks', async () => {
  const r = (await as(me, "insert into public.organizations (name, slug, owner_id, billing_status, is_sandbox) values ('Two', $1, $2, 'active', true) returning billing_status, is_sandbox", [`two-${Date.now()}`, me])).rows[0];
  assert.deepEqual(r, { billing_status: 'suspended', is_sandbox: false });
});

test("TrackOja's own server functions are not blocked", async () => {
  await pool.query('update public.organizations set billing_status = $2 where id = $1', [org, 'active']);
  await pool.query('update public.users set is_platform_admin = false where id = $1', [me]);
});
