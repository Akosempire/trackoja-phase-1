// Platform dashboard on D1: platform admins and their permissions, developer
// mode, read-only support sessions, support notes, settings, notification
// templates, keys for outside services and the dashboard's reads. Key cases
// ported from supabase/tests/integration_keys.test.mjs.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { runQuery } from '../../workers/api/src/data/query';
import { serverIntegrationKeys, setKeysEncryptionKey } from '../../workers/api/src/rpc/platform-admin';

type R = Record<string, any>;

/** A platform owner on the roster, the way grant_platform_admin leaves one */
function platformOwner(w: World, name = 'Boss') {
  const uid = w.user(name, { platformAdmin: true, superAdmin: true });
  w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'super_admin', 'active')", uid);
  return uid;
}
const audits = (w: World, action: string) => w.rows<R>('SELECT * FROM audit_logs WHERE action = ? ORDER BY created_at', action);
const reject = (p: Promise<unknown>, msg: RegExp | string) => expect(p).rejects.toThrow(msg);

describe('platform admins', () => {
  it('grants a level with its baseline permissions, flags and an audit row', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const ife = w.user('Ife');
    const row = await w.rpc<R>(boss, 'grant_platform_admin', { p_user_id: ife, p_level: 'support', p_note: 'Helps shops' });
    expect(row).toMatchObject({ user_id: ife, level: 'support', status: 'active', note: 'Helps shops', granted_by: boss, revoked_at: null });
    expect(w.rows<R>('SELECT permission_key FROM platform_admin_permissions WHERE user_id = ? ORDER BY permission_key', ife).map((r) => r.permission_key))
      .toEqual(['platform:support', 'platform:view']);
    expect(w.get<R>('SELECT is_platform_admin, is_platform_super_admin FROM users WHERE id = ?', ife)).toEqual({ is_platform_admin: 1, is_platform_super_admin: 0 });
    const [log] = audits(w, 'PLATFORM_ADMIN_GRANTED');
    expect(log).toMatchObject({ actor_id: boss, resource_type: 'platform_admin', resource_id: ife, org_id: null });
    expect(JSON.parse(log.changes)).toEqual({ previous: null, new: { level: 'support' } });
    expect(JSON.parse(log.details)).toEqual({ note: 'Helps shops', baseline_permissions: ['platform:view', 'platform:support'] });

    const mine = await w.rpc<R[]>(ife, 'get_my_platform_permissions');
    expect(mine).toEqual([{ is_platform_admin: true, is_super_admin: false, developer_mode: false, permissions: ['platform:support', 'platform:view'] }]);
  });

  it('a super admin gets no permission rows but holds every permission', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const tunde = w.user('Tunde');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: tunde, p_level: 'super_admin' });
    expect(w.get<R>('SELECT count(*) AS n FROM platform_admin_permissions WHERE user_id = ?', tunde).n).toBe(0);
    const [me] = await w.rpc<R[]>(tunde, 'get_my_platform_permissions');
    expect(me.is_super_admin).toBe(true);
    expect(me.permissions).toHaveLength(w.get<R>('SELECT count(*) AS n FROM platform_permissions').n);
  });

  it('refuses bad grants with the Postgres messages', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const ife = w.user('Ife');
    const { owner } = w.business();
    await reject(w.rpc(owner, 'grant_platform_admin', { p_user_id: ife, p_level: 'support' }), 'Permission denied: platform super admin required');
    await reject(w.rpc(null, 'grant_platform_admin', { p_user_id: ife, p_level: 'support' }), 'Permission denied: platform super admin required');
    await reject(w.rpc(boss, 'grant_platform_admin', { p_level: 'support' }), 'Target user is required');
    await reject(w.rpc(boss, 'grant_platform_admin', { p_user_id: ife, p_level: 'king' }), 'Invalid platform level: king');
    await reject(w.rpc(boss, 'grant_platform_admin', { p_user_id: ife }), 'Invalid platform level: (none)');
    await reject(w.rpc(boss, 'grant_platform_admin', { p_user_id: 'nobody', p_level: 'support' }), 'Unknown user: nobody');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: ife, p_level: 'support' });
    await reject(w.rpc(boss, 'grant_platform_admin', { p_user_id: ife, p_level: 'admin' }), 'That user is already an active platform admin; change their level instead');
  });

  it('revokes access, developer mode and sessions, and can grant again on the same row', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const dev = w.user('Dev');
    const first = await w.rpc<R>(boss, 'grant_platform_admin', { p_user_id: dev, p_level: 'developer', p_note: 'First' });
    await w.rpc(boss, 'grant_developer_mode', { p_user_id: dev, p_reason: 'Checking the Paystack webhook' });
    await w.rpc(dev, 'start_developer_session');

    await reject(w.rpc(boss, 'revoke_platform_admin', { p_user_id: dev, p_reason: 'no' }), 'A reason is required to revoke platform access');
    await reject(w.rpc(boss, 'revoke_platform_admin', { p_user_id: dev }), 'A reason is required to revoke platform access');
    await reject(w.rpc(boss, 'revoke_platform_admin', { p_user_id: boss, p_reason: 'Leaving now' }), 'You cannot revoke your own platform access');
    const row = await w.rpc<R>(boss, 'revoke_platform_admin', { p_user_id: dev, p_reason: '  Left the team  ' });
    expect(row).toMatchObject({ status: 'revoked', level: 'developer' });
    expect(row.revoked_at).toBeTruthy();
    expect(w.get<R>('SELECT count(*) AS n FROM platform_admin_permissions WHERE user_id = ?', dev).n).toBe(0);
    expect(w.get<R>('SELECT status, revoked_by FROM developer_access_grants WHERE user_id = ?', dev)).toEqual({ status: 'revoked', revoked_by: boss });
    expect(w.get<R>('SELECT status FROM developer_sessions WHERE user_id = ?', dev).status).toBe('ended');
    expect(w.get<R>('SELECT is_platform_admin, is_platform_super_admin FROM users WHERE id = ?', dev)).toEqual({ is_platform_admin: 0, is_platform_super_admin: 0 });
    expect(JSON.parse(audits(w, 'PLATFORM_ADMIN_REVOKED')[0].details)).toEqual({ reason: 'Left the team', developer_access_revoked: true });
    await reject(w.rpc(boss, 'revoke_platform_admin', { p_user_id: dev, p_reason: 'Left the team' }), 'Target user is not a platform admin');

    // granting again brings the same row back, keeping the old note when none is given
    const again = await w.rpc<R>(boss, 'grant_platform_admin', { p_user_id: dev, p_level: 'support' });
    expect(again).toMatchObject({ id: first.id, level: 'support', status: 'active', note: 'First', revoked_at: null });
  });

  it('changes a level, reseeds the baseline, and guards the last owner', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const ife = w.user('Ife');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: ife, p_level: 'support' });
    const row = await w.rpc<R>(boss, 'set_platform_admin_level', { p_user_id: ife, p_level: 'finance_operator', p_note: 'Moved to finance' });
    expect(row).toMatchObject({ level: 'finance_operator', note: 'Moved to finance' });
    expect(w.rows<R>('SELECT permission_key FROM platform_admin_permissions WHERE user_id = ? ORDER BY permission_key', ife).map((r) => r.permission_key))
      .toEqual(['platform:manage_plans', 'platform:manage_subscriptions', 'platform:view', 'platform:view_payments']);
    expect(JSON.parse(audits(w, 'PLATFORM_ADMIN_LEVEL_CHANGED')[0].changes)).toEqual({ previous: { level: 'support' }, new: { level: 'finance_operator' } });

    await reject(w.rpc(boss, 'set_platform_admin_level', { p_user_id: boss, p_level: 'admin' }), 'This is the only platform owner; promote another account before changing this one');
    await reject(w.rpc(boss, 'set_platform_admin_level', { p_user_id: w.user('Nobody'), p_level: 'admin' }), 'Target user is not a platform admin');
    // promote Ife to owner: now the first owner may step down
    await w.rpc(boss, 'set_platform_admin_level', { p_user_id: ife, p_level: 'super_admin' });
    expect(w.get<R>('SELECT count(*) AS n FROM platform_admin_permissions WHERE user_id = ?', ife).n).toBe(0);
    expect(w.get<R>('SELECT is_platform_super_admin FROM users WHERE id = ?', ife).is_platform_super_admin).toBe(1);
    await w.rpc(boss, 'set_platform_admin_level', { p_user_id: boss, p_level: 'admin' });
    // Ife is now the only owner
    await reject(w.rpc(ife, 'set_platform_admin_level', { p_user_id: ife, p_level: 'admin' }), 'This is the only platform owner; promote another account before changing this one');
  });

  it('refuses to revoke the only owner', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    // a legacy-flag owner can act, but is not on the roster as an owner
    const legacy = w.user('Legacy', { platformAdmin: true, superAdmin: true });
    await reject(w.rpc(legacy, 'revoke_platform_admin', { p_user_id: boss, p_reason: 'Testing it' }), 'This is the only platform owner; promote another account before revoking it');
  });

  it('sets single permissions, with the Postgres refusals', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const ife = w.user('Ife');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: ife, p_level: 'support' });
    expect(await w.rpc(boss, 'set_platform_admin_permission', { p_user_id: ife, p_permission_key: 'platform:view_audit', p_granted: true }))
      .toEqual({ user_id: ife, permission: 'platform:view_audit', granted: true });
    expect(w.get<R>("SELECT count(*) AS n FROM platform_admin_permissions WHERE user_id = ? AND permission_key = 'platform:view_audit'", ife).n).toBe(1);
    expect(audits(w, 'PLATFORM_PERMISSION_GRANTED')).toHaveLength(1);
    await w.rpc(boss, 'set_platform_admin_permission', { p_user_id: ife, p_permission_key: 'platform:view_audit', p_granted: false });
    expect(w.get<R>("SELECT count(*) AS n FROM platform_admin_permissions WHERE user_id = ? AND permission_key = 'platform:view_audit'", ife).n).toBe(0);
    expect(audits(w, 'PLATFORM_PERMISSION_REVOKED')).toHaveLength(1);

    await reject(w.rpc(ife, 'set_platform_admin_permission', { p_user_id: ife, p_permission_key: 'platform:view', p_granted: true }), 'Permission denied: platform:manage_users required');
    // manage_users without being an owner is still not enough
    w.run("INSERT INTO platform_admin_permissions (user_id, permission_key) VALUES (?, 'platform:manage_users')", ife);
    await reject(w.rpc(ife, 'set_platform_admin_permission', { p_user_id: ife, p_permission_key: 'platform:view', p_granted: true }), 'Permission denied: platform super admin required');
    await reject(w.rpc(boss, 'set_platform_admin_permission', { p_user_id: boss, p_permission_key: 'platform:manage_users', p_granted: false }), 'You cannot remove your own ability to manage platform users');
    await reject(w.rpc(boss, 'set_platform_admin_permission', { p_user_id: w.user('Nobody'), p_permission_key: 'platform:view', p_granted: true }), 'Target user is not a platform admin');
    await reject(w.rpc(boss, 'set_platform_admin_permission', { p_user_id: boss, p_permission_key: 'platform:view', p_granted: true }), 'Super admins hold every permission and cannot be edited individually');
    await reject(w.rpc(boss, 'set_platform_admin_permission', { p_user_id: ife, p_permission_key: 'platform:fly', p_granted: true }), 'Unknown permission: platform:fly');
  });

  it('lists admin accounts in both shapes', async () => {
    const w = makeWorld();
    const boss = platformOwner(w, 'Boss');
    const ife = w.user('Ife');
    const zed = w.user('Zed');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: ife, p_level: 'support', p_note: 'Desk' });
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: zed, p_level: 'admin' });
    await w.rpc(boss, 'revoke_platform_admin', { p_user_id: zed, p_reason: 'Left the team' });

    const v1 = await w.rpc<R[]>(boss, 'list_platform_admin_accounts');
    expect(v1.map((r) => r.level)).toEqual(['admin', 'super_admin', 'support']);
    expect(v1.find((r) => r.user_id === ife)).toMatchObject({ status: 'active', permissions: ['platform:support', 'platform:view'], developer_mode: false });
    expect(Object.keys(v1[0]).sort()).toEqual(['developer_mode', 'email', 'granted_at', 'level', 'permissions', 'status', 'user_id']);

    const v2 = await w.rpc<R[]>(boss, 'list_platform_admin_accounts_v2');
    expect(v2.map((r) => r.user_id)).toEqual([boss, ife, zed]);
    const bossEmail = w.get<R>('SELECT email FROM users WHERE id = ?', boss).email;
    expect(v2[1]).toMatchObject({ full_name: 'Ife', level: 'support', permissions: ['platform:support', 'platform:view'], permission_count: 2, granted_by_email: bossEmail, note: 'Desk', revoked_at: null });
    expect(v2[2]).toMatchObject({ status: 'revoked', permissions: [], permission_count: 0 });
    expect(v2[0].permission_count).toBe(w.get<R>('SELECT count(*) AS n FROM platform_permissions').n);

    await reject(w.rpc(ife, 'list_platform_admin_accounts'), 'Permission denied: platform:manage_users required');
    await reject(w.rpc(ife, 'list_platform_admin_accounts_v2'), 'Permission denied: platform:manage_users required');
    await reject(w.rpc(null, 'list_platform_admin_accounts_v2'), 'Authentication required');
  });

  it('keeps read access for an older flag-only platform admin', async () => {
    const w = makeWorld();
    const old = w.user('Old', { platformAdmin: true });
    const [me] = await w.rpc<R[]>(old, 'get_my_platform_permissions');
    expect(me).toEqual({ is_platform_admin: true, is_super_admin: false, developer_mode: false, permissions: ['platform:manage_businesses', 'platform:support', 'platform:view'] });
    await reject(w.rpc(null, 'get_my_platform_permissions'), 'Authentication required');
  });
});

describe('developer mode', () => {
  it('grants, opens a session and revokes, the way Postgres did', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const dev = w.user('Dev');
    await reject(w.rpc(boss, 'grant_developer_mode', { p_user_id: dev, p_reason: 'Checking the webhook' }), `Developer mode may only be granted to an existing active platform admin (user ${dev})`);
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: dev, p_level: 'support' });
    await reject(w.rpc(boss, 'grant_developer_mode', { p_user_id: dev, p_reason: 'short' }), 'A reason of at least 10 characters is required to grant developer mode');
    await reject(w.rpc(boss, 'grant_developer_mode', { p_user_id: dev, p_reason: 'Checking the webhook', p_valid_days: 0 }), 'Developer mode validity must be between 1 and 3650 days');
    await reject(w.rpc(boss, 'grant_developer_mode', { p_reason: 'Checking the webhook' }), 'Target user is required');
    await reject(w.rpc(dev, 'grant_developer_mode', { p_user_id: dev, p_reason: 'Checking the webhook' }), 'Permission denied: platform super admin required');
    await reject(w.rpc(null, 'grant_developer_mode', { p_user_id: dev, p_reason: 'Checking the webhook' }), 'Authentication required');

    const before = Date.now();
    const grant = await w.rpc<R>(boss, 'grant_developer_mode', { p_user_id: dev, p_reason: '  Checking the webhook  ', p_valid_days: 7 });
    expect(grant).toMatchObject({ user_id: dev, status: 'active', granted_by: boss, reason: 'Checking the webhook' });
    const days = (Date.parse(grant.expires_at) - before) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
    expect(w.get<R>("SELECT count(*) AS n FROM platform_admin_permissions WHERE user_id = ? AND permission_key = 'developer:access'", dev).n).toBe(1);
    expect(JSON.parse(audits(w, 'DEVELOPER_MODE_GRANTED')[0].details)).toMatchObject({ grant_id: grant.id, valid_days: 7, target_admin_level: 'support', sandbox_only_overrides: true });

    // a second grant replaces the first
    const second = await w.rpc<R>(boss, 'grant_developer_mode', { p_user_id: dev, p_reason: 'Another look at payments' });
    expect(w.get<R>('SELECT status, reason FROM developer_access_grants WHERE id = ?', grant.id)).toEqual({ status: 'revoked', reason: 'Superseded by a new grant: Another look at payments' });

    const [status] = await w.rpc<R[]>(dev, 'get_my_developer_status');
    expect(status).toMatchObject({ is_platform_admin: true, is_super_admin: false, developer_mode: true, granted_at: second.granted_at, expires_at: second.expires_at, active_session_id: null });

    const s1 = await w.rpc<R>(dev, 'start_developer_session');
    expect(s1).toMatchObject({ user_id: dev, status: 'active', metadata: { opened_by: 'start_developer_session', overrides: 'sandbox_only' } });
    const s2 = await w.rpc<R>(dev, 'start_developer_session');
    expect(w.get<R>('SELECT status FROM developer_sessions WHERE id = ?', s1.id).status).toBe('ended');
    expect((await w.rpc<R[]>(dev, 'get_my_developer_status'))[0].active_session_id).toBe(s2.id);
    expect(await w.rpc(dev, 'end_developer_session')).toBeNull();
    expect(w.get<R>('SELECT status FROM developer_sessions WHERE id = ?', s2.id).status).toBe('ended');
    await w.rpc(dev, 'start_developer_session');

    await reject(w.rpc(boss, 'revoke_developer_mode', { p_user_id: dev, p_reason: '   ' }), 'A reason is required to revoke developer mode');
    const revoked = await w.rpc<R>(boss, 'revoke_developer_mode', { p_user_id: dev, p_reason: 'Done' });
    expect(revoked).toMatchObject({ id: second.id, status: 'revoked', revoked_by: boss, reason: 'Done' });
    expect(w.get<R>("SELECT count(*) AS n FROM developer_sessions WHERE user_id = ? AND status = 'active'", dev).n).toBe(0);
    expect(w.get<R>("SELECT count(*) AS n FROM platform_admin_permissions WHERE user_id = ? AND permission_key = 'developer:access'", dev).n).toBe(0);
    expect(audits(w, 'DEVELOPER_MODE_REVOKED')).toHaveLength(1);
    await reject(w.rpc(boss, 'revoke_developer_mode', { p_user_id: dev, p_reason: 'Done' }), `No active developer grant for user ${dev}`);
    await reject(w.rpc(dev, 'start_developer_session'), 'Developer mode not granted');

    const grants = await w.rpc<R[]>(boss, 'list_developer_grants');
    expect(grants).toHaveLength(2);
    expect(grants[0]).toMatchObject({ user_id: dev, status: 'revoked', level: 'support' });
    expect(Object.keys(grants[0]).sort()).toEqual(['email', 'expires_at', 'granted_at', 'granted_by_email', 'level', 'reason', 'revoked_at', 'status', 'user_id']);
    await reject(w.rpc(dev, 'list_developer_grants'), 'Permission denied: platform super admin required');
  });

  it('an expired grant is not developer mode', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const dev = w.user('Dev');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: dev, p_level: 'developer' });
    await w.rpc(boss, 'grant_developer_mode', { p_user_id: dev, p_reason: 'Checking the webhook' });
    w.run("UPDATE developer_access_grants SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?", dev);
    expect((await w.rpc<R[]>(dev, 'get_my_developer_status'))[0].developer_mode).toBe(false);
    await reject(w.rpc(dev, 'get_developer_diagnostics', { p_org_id: 'x' }), 'Developer mode not granted');
  });

  it('diagnostics are redacted: masked emails, counts only, no payloads', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const { owner, org } = w.business();
    w.run("UPDATE users SET email = 'adaeze@shopmail.com' WHERE id = ?", owner);
    w.run("INSERT INTO audit_logs (actor_id, org_id, action, resource_type, status, details) VALUES (?, ?, 'SALE_FAILED', 'sale', 'failed', '{\"secret\":\"x\"}')", owner, org);
    w.run("INSERT INTO feature_flags (key, enabled, scope) VALUES ('new_till', 1, 'platform')");
    await w.rpc(boss, 'grant_developer_mode', { p_user_id: boss, p_reason: 'Looking at diagnostics' });
    await reject(w.rpc(boss, 'get_developer_diagnostics', {}), 'Organization is required');
    await reject(w.rpc(boss, 'get_developer_diagnostics', { p_org_id: 'nope' }), 'Organization not found: nope');
    const d = await w.rpc<R>(boss, 'get_developer_diagnostics', { p_org_id: org });
    expect(d.redacted).toBe(true);
    expect(d.org).toMatchObject({ id: org, name: 'Ada Stores', is_sandbox: false, billing_status: 'active', owner_email: 'a***@s***.com' });
    expect(d.override_policy).toMatchObject({ sandbox_only: true, override_allowed: false, act_as_customer: false });
    expect(d.entitlements).toEqual([expect.objectContaining({ product_key: 'trackoja', status: 'active', is_sandbox: false })]);
    expect(d.subscription).toEqual({ status: null, plan_name: null, current_period_end: null, trial_end: null });
    expect(d.payment_events).toEqual({ pending: 0, success: 0, failed: 0 });
    expect(d.feature_flags).toContainEqual({ key: 'new_till', description: null, enabled: true, scope: 'platform', is_sandbox: false });
    expect(d.feature_flags.map((f: R) => f.key)).toEqual([...d.feature_flags.map((f: R) => f.key)].sort());
    expect(d.recent_errors).toEqual([expect.objectContaining({ action: 'SALE_FAILED', status: 'failed', actor_email: 'a***@s***.com' })]);
    expect(JSON.stringify(d)).not.toContain('adaeze');
    expect(JSON.stringify(d)).not.toContain('secret":"x');
    expect(d.excluded).toContain('payment_provider_payloads');
  });
});

describe('read-only support sessions (impersonation)', () => {
  it('starts one session at a time, blocks business writes, and ends it', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const { owner, org, store } = w.business();
    await reject(w.rpc(boss, 'start_impersonation', { p_org_id: org, p_reason: 'short' }), 'A reason of at least 10 characters is required to start impersonation');
    await reject(w.rpc(boss, 'start_impersonation', { p_reason: 'Customer asked for help' }), 'Organization is required');
    await reject(w.rpc(boss, 'start_impersonation', { p_org_id: 'nope', p_reason: 'Customer asked for help' }), 'Organization not found: nope');
    await reject(w.rpc(owner, 'start_impersonation', { p_org_id: org, p_reason: 'Customer asked for help' }), 'Permission denied: platform:impersonate required');

    const s = await w.rpc<R>(boss, 'start_impersonation', { p_org_id: org, p_reason: '  Customer asked for help  ', p_minutes: 500 });
    expect(s).toMatchObject({ admin_user_id: boss, target_org_id: org, target_user_id: owner, mode: 'read_only', reason: 'Customer asked for help', status: 'active' });
    expect(Date.parse(s.expires_at) - Date.parse(s.started_at)).toBe(60 * 60_000); // capped at an hour
    expect(JSON.parse(audits(w, 'IMPERSONATION_STARTED')[0].details)).toMatchObject({ session_id: s.id, minutes: 60, mode: 'read_only' });
    await reject(w.rpc(boss, 'start_impersonation', { p_org_id: org, p_reason: 'Customer asked for help' }), 'You already have an active impersonation session; end it first');

    const [active] = await w.rpc<R[]>(boss, 'get_active_impersonation');
    expect(active).toMatchObject({ session_id: s.id, org_id: org, org_name: 'Ada Stores', reason: 'Customer asked for help' });
    expect(active.seconds_remaining).toBeGreaterThan(3590);
    expect(active.seconds_remaining).toBeLessThanOrEqual(3600);

    // the session is read-only for business data
    w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", store, boss, w.roleId('owner'));
    await expect(runQuery(w.access(boss), { table: 'products', action: 'insert', values: { store_id: store, name: 'Milo', selling_price: 100, created_by: boss } } as never)).rejects.toThrow('Impersonation is read-only');

    const ended = await w.rpc<R>(boss, 'end_impersonation', {});
    expect(ended).toMatchObject({ id: s.id, status: 'ended', ended_reason: 'Ended by the impersonating admin' });
    expect(audits(w, 'IMPERSONATION_ENDED')[0]).toMatchObject({ org_id: org, resource_name: 'Ended by the impersonating admin' });
    expect(await w.rpc(boss, 'get_active_impersonation')).toEqual([]);
    await reject(w.rpc(boss, 'end_impersonation', {}), 'No impersonation session found to end');
    await reject(w.rpc(boss, 'end_impersonation', { p_session_id: s.id }), `Impersonation session ${s.id} is not active`);
  });

  it('only the admin (or another platform admin) ends a session; sandboxes need developer mode', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const support = w.user('Support');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: support, p_level: 'support' });
    const { owner, org } = w.business();
    const s = await w.rpc<R>(boss, 'start_impersonation', { p_org_id: org, p_reason: 'Customer asked for help', p_minutes: 0 });
    expect(Date.parse(s.expires_at) - Date.parse(s.started_at)).toBe(60_000); // at least a minute
    await reject(w.rpc(owner, 'end_impersonation', { p_session_id: s.id }), 'No impersonation session found to end');
    await reject(w.rpc(null, 'end_impersonation', {}), 'Authentication required');
    expect((await w.rpc<R>(support, 'end_impersonation', { p_session_id: s.id })).status).toBe('ended');

    const sandbox = w.business('Test Shop', 'Tess');
    w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', sandbox.org);
    await reject(w.rpc(boss, 'start_impersonation', { p_org_id: sandbox.org, p_reason: 'Customer asked for help' }), 'Sandbox businesses are reached through developer mode, not impersonation');
    await w.rpc(boss, 'grant_developer_mode', { p_user_id: boss, p_reason: 'Testing the sandbox' });
    expect((await w.rpc<R>(boss, 'start_impersonation', { p_org_id: sandbox.org, p_reason: 'Customer asked for help' })).status).toBe('active');
  });

  it('an expired session is not shown as active', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const { org } = w.business();
    const s = await w.rpc<R>(boss, 'start_impersonation', { p_org_id: org, p_reason: 'Customer asked for help' });
    w.run("UPDATE impersonation_sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", s.id);
    expect(await w.rpc(boss, 'get_active_impersonation')).toEqual([]);
    await reject(w.rpc(null, 'get_active_impersonation'), 'Authentication required');
  });
});

describe('support notes', () => {
  it('adds notes and lists them to support staff and the business owner only', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const { owner, org, store } = w.business();
    const cashier = w.staff(store, 'cashier');
    const stranger = w.business('Bola Ventures', 'Bola').owner;
    await reject(w.rpc(owner, 'add_support_note', { p_org_id: org, p_body: 'Hi' }), 'Permission denied: platform:support required');
    await reject(w.rpc(boss, 'add_support_note', { p_body: 'Hi' }), 'A business is required');
    await reject(w.rpc(boss, 'add_support_note', { p_org_id: org, p_body: '   ' }), 'A support note body is required');
    await reject(w.rpc(boss, 'add_support_note', { p_org_id: org, p_body: 'Hi', p_note_type: 'gossip' }), 'Unsupported note type: gossip');
    await reject(w.rpc(boss, 'add_support_note', { p_org_id: 'nope', p_body: 'Hi' }), 'Unknown business: nope');
    await reject(w.rpc(boss, 'add_support_note', { p_org_id: org, p_body: 'Hi', p_product_key: 'pizza' }), 'Unknown product: pizza');

    const note = await w.rpc<R>(boss, 'add_support_note', { p_org_id: org, p_body: '  Called about receipts  ', p_note_type: ' contact ', p_product_key: 'trackoja' });
    expect(note).toMatchObject({ org_id: org, admin_user_id: boss, note_type: 'contact', body: 'Called about receipts', is_sandbox: false, metadata: { product_key: 'trackoja' } });
    expect(note.product_id).toBeTruthy();
    const [log] = audits(w, 'SUPPORT_NOTE_ADDED');
    expect(log).toMatchObject({ org_id: org, resource_id: note.id, resource_name: 'contact' });
    expect(JSON.parse(log.details)).toEqual({ note_type: 'contact', product_key: 'trackoja', body_length: 21, is_sandbox: false });
    expect(log.details).not.toContain('receipts');
    await w.rpc(boss, 'add_support_note', { p_org_id: org, p_body: 'Second', p_note_type: null });

    const list = await w.rpc<R[]>(boss, 'list_support_notes', { p_org_id: org });
    expect(list).toHaveLength(2);
    expect(list.find((n) => n.id === note.id)).toEqual({
      id: note.id, note_type: 'contact', body: 'Called about receipts', admin_email: w.get<R>('SELECT email FROM users WHERE id = ?', boss).email,
      product_key: 'trackoja', is_sandbox: false, created_at: note.created_at,
    });
    expect(await w.rpc<R[]>(owner, 'list_support_notes', { p_org_id: org, p_limit: 1 })).toHaveLength(1);
    expect(await w.rpc<R[]>(cashier, 'list_support_notes', { p_org_id: org })).toHaveLength(2); // a member of the business
    await reject(w.rpc(stranger, 'list_support_notes', { p_org_id: org }), 'Permission denied: platform:support required');
    await reject(w.rpc(boss, 'list_support_notes', {}), 'A business is required');
  });
});

describe('platform settings', () => {
  it('updates a declared setting with type and shape checks, and audits the old value', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const row = await w.rpc<R>(boss, 'set_platform_setting', { p_key: ' billing.trial_days ', p_value: 21 });
    expect(row).toMatchObject({ key: 'billing.trial_days', value: 21, category: 'payments', updated_by: boss });
    const [log] = audits(w, 'PLATFORM_SETTING_UPDATED');
    expect(log).toMatchObject({ resource_name: 'billing.trial_days', resource_id: null });
    expect(JSON.parse(log.changes)).toEqual({ previous: 14, new: 21 });
    expect(JSON.parse(log.details)).toEqual({ category: 'payments' });

    await reject(w.rpc(boss, 'set_platform_setting', { p_key: '', p_value: 1 }), 'A setting key is required');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'billing.trial_days' }), 'A setting value is required for billing.trial_days');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'paystack.secret', p_value: 'x' }), 'Setting "paystack.secret" looks like a credential');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'billing.currency', p_value: 'my api_key' }), 'The value for "billing.currency" looks like a credential');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'made.up', p_value: 1 }), 'Unknown setting: made.up. Settings are declared by migration before they can be updated');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'billing.trial_days', p_value: '21' }), 'Setting "billing.trial_days" holds a number value and cannot be replaced with a string value');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'products.trackoja.tiers_public', p_value: { a: 1 } }), 'holds a array value and cannot be replaced with a object value');
    expect((await w.rpc<R>(boss, 'set_platform_setting', { p_key: 'products.trackoja.tiers_public', p_value: ['starter'] })).value).toEqual(['starter']);

    // objects keep their shape
    w.run("INSERT INTO platform_settings (key, value, category) VALUES ('notifications.daily', '{\"hour\":7,\"on\":true}', 'notifications')");
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'notifications.daily', p_value: { hour: 8, zone: 'x', extra: 1 } }), 'Setting "notifications.daily" does not define: extra, zone. Add the option by migration first');
    expect((await w.rpc<R>(boss, 'set_platform_setting', { p_key: 'notifications.daily', p_value: { hour: 8 } })).value).toEqual({ hour: 8 });
  });

  it('the billing switches only take values the app understands (validate_billing_settings)', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'billing.payment_system', p_value: 'SOMETIMES' }), 'Choose DISABLED, TEST or LIVE');
    expect((await w.rpc<R>(boss, 'set_platform_setting', { p_key: 'billing.payment_system', p_value: 'TEST' })).value).toBe('TEST');
    expect(w.get<R>("SELECT value FROM platform_settings WHERE key = 'billing.payment_system'").value).toBe('"TEST"');
    expect((await w.access(boss).billing()).payment_system).toBe('TEST');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'billing.default_trial_days', p_value: 400 }), 'Trial duration must be from 1 to 365 days');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'billing.default_trial_days', p_value: 7.5 }), 'Trial duration must be a whole number of days');
    await reject(w.rpc(boss, 'set_platform_setting', { p_key: 'billing.default_trial_days', p_value: -3 }), 'Trial duration must be a whole number of days');
    expect((await w.rpc<R>(boss, 'set_platform_setting', { p_key: 'billing.default_trial_days', p_value: 30 })).value).toBe(30);
    // straight SQL goes through the same trigger
    expect(() => w.run("UPDATE platform_settings SET value = '\"yes\"' WHERE key = 'billing.trial_enabled'")).toThrow('Trial availability must be true or false');
    expect(() => w.run("UPDATE platform_settings SET value = '0' WHERE key = 'billing.default_trial_days'")).toThrow('Trial duration must be from 1 to 365 days');
    w.run("UPDATE platform_settings SET value = 'false' WHERE key = 'billing.trial_enabled'");
  });

  it('needs manage_settings to change and view to list', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const support = w.user('Support');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: support, p_level: 'support' });
    const { owner } = w.business();
    await reject(w.rpc(support, 'set_platform_setting', { p_key: 'billing.trial_days', p_value: 3 }), 'Permission denied: platform:manage_settings required');
    const list = await w.rpc<R[]>(support, 'list_platform_settings');
    expect(list.map((s) => `${s.category}/${s.key}`)).toEqual([...list.map((s) => `${s.category}/${s.key}`)].sort());
    expect(list.find((s) => s.key === 'billing.currency')).toEqual(expect.objectContaining({ value: 'NGN', category: 'payments' }));
    expect(Object.keys(list[0]).sort()).toEqual(['category', 'description', 'key', 'updated_at', 'value']);
    await reject(w.rpc(owner, 'list_platform_settings'), 'Permission denied: platform:view required');
  });
});

describe('notification templates', () => {
  it('creates and updates by key, audits without the body, and lists', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const t = await w.rpc<R>(boss, 'upsert_notification_template', { p_key: ' trial_ending ', p_name: 'Trial ending', p_channel: ' EMAIL ', p_subject: '  ', p_body: 'Your trial ends soon' });
    expect(t).toMatchObject({ key: 'trial_ending', name: 'Trial ending', channel: 'email', subject: null, body: 'Your trial ends soon', status: 'active', updated_by: boss });
    const t2 = await w.rpc<R>(boss, 'upsert_notification_template', { p_key: 'trial_ending', p_name: 'Trial ends', p_channel: 'sms', p_subject: 'Heads up', p_body: 'Ends tomorrow', p_status: 'Inactive' });
    expect(t2).toMatchObject({ id: t.id, name: 'Trial ends', channel: 'sms', subject: 'Heads up', status: 'inactive' });
    const logs = audits(w, 'NOTIFICATION_TEMPLATE_SAVED');
    expect(logs.map((l) => JSON.parse(l.details))).toEqual([{ created: true }, { created: false }]);
    expect(logs[1]).toMatchObject({ resource_id: t.id, resource_name: 'trial_ending' });
    expect(JSON.parse(logs[1].changes)).toEqual({
      previous: { name: 'Trial ending', channel: 'email', subject: null, status: 'active' },
      new: { name: 'Trial ends', channel: 'sms', subject: 'Heads up', status: 'inactive' },
    });
    expect(logs.map((l) => l.changes + l.details).join('')).not.toContain('Ends tomorrow');

    await reject(w.rpc(boss, 'upsert_notification_template', { p_key: '', p_name: 'x', p_channel: 'email', p_body: 'b' }), 'A template key is required');
    await reject(w.rpc(boss, 'upsert_notification_template', { p_key: 'k', p_name: ' ', p_channel: 'email', p_body: 'b' }), 'A template name is required');
    await reject(w.rpc(boss, 'upsert_notification_template', { p_key: 'k', p_name: 'x', p_channel: 'pigeon', p_body: 'b' }), 'Unsupported channel: pigeon. Use email, sms, or in_app');
    await reject(w.rpc(boss, 'upsert_notification_template', { p_key: 'k', p_name: 'x', p_body: 'b' }), 'Unsupported channel: <NULL>. Use email, sms, or in_app');
    await reject(w.rpc(boss, 'upsert_notification_template', { p_key: 'k', p_name: 'x', p_channel: 'email', p_body: 'b', p_status: 'paused' }), 'Unsupported status: paused. Use active or inactive');
    await reject(w.rpc(boss, 'upsert_notification_template', { p_key: 'k', p_name: 'x', p_channel: 'email', p_body: '' }), 'A template body is required for k');

    await w.rpc(boss, 'upsert_notification_template', { p_key: 'welcome', p_name: 'Welcome', p_channel: 'email', p_body: 'Hello' });
    const list = await w.rpc<R[]>(boss, 'list_notification_templates');
    expect(list.map((r) => `${r.channel}/${r.key}`)).toEqual(['email/welcome', 'sms/trial_ending']);
    expect(Object.keys(list[0]).sort()).toEqual(['body', 'channel', 'id', 'key', 'name', 'status', 'subject', 'updated_at']);

    const support = w.user('Support');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: support, p_level: 'support' });
    await reject(w.rpc(support, 'upsert_notification_template', { p_key: 'k', p_name: 'x', p_channel: 'email', p_body: 'b' }), 'Permission denied: platform:manage_settings required');
    expect(await w.rpc<R[]>(support, 'list_notification_templates')).toHaveLength(2);
  });
});

describe('keys for outside services', () => {
  beforeEach(() => setKeysEncryptionKey('test-encryption-key-for-d1'));

  it('the owner sets a key; the dashboard sees only the last four characters', async () => {
    const w = makeWorld();
    const boss = w.user('Boss', { superAdmin: true });
    const r = await w.rpc<R>(boss, 'platform_set_integration_key', { p_name: 'paystack_secret_key_test', p_value: '  sk_test_abcdefgh1234  ' });
    expect(r).toMatchObject({ name: 'PAYSTACK_SECRET_KEY_TEST', hint: '1234' });
    expect(r.updatedAt).toBeTruthy();
    const list = await w.rpc<R[]>(boss, 'platform_integration_keys');
    expect(list).toEqual([{ name: 'PAYSTACK_SECRET_KEY_TEST', hint: '1234', updatedAt: r.updatedAt, updatedBy: 'Boss' }]);
    expect(JSON.stringify(list)).not.toContain('abcdefgh');
    // the stored value is encrypted too
    expect(JSON.stringify(w.rows('SELECT * FROM integration_key_secrets'))).not.toContain('abcdefgh');
  });

  it('the server reads the value; short values show no hint', async () => {
    const w = makeWorld();
    const boss = w.user('Boss', { superAdmin: true });
    await w.rpc(boss, 'platform_set_integration_key', { p_name: 'PAYSTACK_SECRET_KEY_TEST', p_value: 'sk_test_abcdefgh1234' });
    await w.rpc(boss, 'platform_set_integration_key', { p_name: 'MONIEPOINT_AMOUNT_UNIT', p_value: 'kobo' });
    const keys = await serverIntegrationKeys(w.db);
    expect(keys).toEqual({ MONIEPOINT_AMOUNT_UNIT: 'kobo', PAYSTACK_SECRET_KEY_TEST: 'sk_test_abcdefgh1234' });
    const list = await w.rpc<R[]>(boss, 'platform_integration_keys');
    expect(list.find((k) => k.name === 'MONIEPOINT_AMOUNT_UNIT')!.hint).toBeNull();
  });

  it('replacing a key keeps one stored value; removing it logs set,set,removed', async () => {
    const w = makeWorld();
    const boss = w.user('Boss', { superAdmin: true });
    await w.rpc(boss, 'platform_set_integration_key', { p_name: 'OPAY_SECRET_KEY', p_value: 'OPAYPRV-first-value-0001' });
    await w.rpc(boss, 'platform_set_integration_key', { p_name: 'OPAY_SECRET_KEY', p_value: 'OPAYPRV-second-value-0002' });
    expect((await serverIntegrationKeys(w.db)).OPAY_SECRET_KEY).toBe('OPAYPRV-second-value-0002');
    expect(w.get<R>("SELECT count(*) AS n FROM integration_key_secrets WHERE name = 'OPAY_SECRET_KEY'").n).toBe(1);
    expect(await w.rpc(boss, 'platform_remove_integration_key', { p_name: 'opay_secret_key' })).toBeNull();
    expect((await serverIntegrationKeys(w.db)).OPAY_SECRET_KEY).toBeUndefined();
    expect(w.get<R>("SELECT count(*) AS n FROM integration_key_secrets WHERE name = 'OPAY_SECRET_KEY'").n).toBe(0);
    // removing what isn't there changes and logs nothing
    await w.rpc(boss, 'platform_remove_integration_key', { p_name: 'OPAY_SECRET_KEY' });
    expect(w.rows<R>("SELECT action FROM integration_key_events WHERE name = 'OPAY_SECRET_KEY' ORDER BY id").map((r) => r.action).join(',')).toBe('set,set,removed');
  });

  it('only a platform owner can change keys; integrations staff may list them', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const { owner } = w.business();
    const dev = w.user('Dev');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: dev, p_level: 'developer' });
    await reject(w.rpc(owner, 'platform_set_integration_key', { p_name: 'OPAY_SECRET_KEY', p_value: 'stolen-value-123456' }), 'Only a platform owner can change keys');
    await reject(w.rpc(dev, 'platform_set_integration_key', { p_name: 'OPAY_SECRET_KEY', p_value: 'stolen-value-123456' }), 'Only a platform owner can change keys');
    await reject(w.rpc(owner, 'platform_remove_integration_key', { p_name: 'PAYSTACK_SECRET_KEY_TEST' }), 'Only a platform owner can change keys');
    await reject(w.rpc(owner, 'platform_integration_keys'), 'Platform integrations permission required');
    await reject(w.rpc(null, 'platform_integration_keys'), 'Platform integrations permission required');
    expect(await w.rpc(dev, 'platform_integration_keys')).toEqual([]);
  });

  it('the app can never read the keys tables directly', async () => {
    const w = makeWorld();
    const boss = w.user('Boss', { superAdmin: true });
    await expect(runQuery(w.access(boss), { table: 'integration_keys', action: 'select' } as never)).rejects.toThrow(/permission denied/);
    await expect(runQuery(w.access(boss), { table: 'integration_key_secrets', action: 'select' } as never)).rejects.toThrow();
  });

  it('the bootstrap keys and bad names are refused', async () => {
    const w = makeWorld();
    const boss = w.user('Boss', { superAdmin: true });
    const set = (name: string, value: string) => w.rpc(boss, 'platform_set_integration_key', { p_name: name, p_value: value });
    await reject(set('SUPABASE_SERVICE_ROLE_KEY', 'eyJhbGciOiJIUzI1NiJ9.x.y'), 'SUPABASE_SERVICE_ROLE_KEY stays in Cloudflare: the server needs it to read these keys');
    await reject(set('supabase_url', 'https://x.supabase.co'), /stays in Cloudflare/);
    for (const name of ['AUTH_JWT_SECRET', 'AUTH_CODE_PEPPER', 'KEYS_ENCRYPTION_KEY']) await reject(set(name, 'some-long-value-123456'), `${name} stays in Cloudflare`);
    await reject(set('my key!', 'value-1234567890'), 'Key names use capital letters, numbers and _, like PAYSTACK_SECRET_KEY_LIVE');
    await reject(set('BACHS_API_KEY', '   '), 'Enter the key');
    await reject(set('BACHS_API_KEY', 'x'.repeat(8193)), 'That key is too long');
    await reject(w.rpc(boss, 'platform_remove_integration_key', { p_name: 'SUPABASE_URL' }), /stays in Cloudflare/);
  });

  it('any new service key can be added by name', async () => {
    const w = makeWorld();
    const boss = w.user('Boss', { superAdmin: true });
    await w.rpc(boss, 'platform_set_integration_key', { p_name: 'BACHS_API_KEY', p_value: 'bachs_live_000000009999' });
    expect((await serverIntegrationKeys(w.db)).BACHS_API_KEY).toBe('bachs_live_000000009999');
  });

  it('without KEYS_ENCRYPTION_KEY nothing is saved, and another key reads nothing', async () => {
    const w = makeWorld();
    const boss = w.user('Boss', { superAdmin: true });
    await w.rpc(boss, 'platform_set_integration_key', { p_name: 'BREVO_API_KEY', p_value: 'xkeysib-0000000000001234' });
    setKeysEncryptionKey('a-different-key');
    expect(await serverIntegrationKeys(w.db)).toEqual({});
    setKeysEncryptionKey(null);
    expect(await serverIntegrationKeys(w.db)).toEqual({});
    await reject(w.rpc(boss, 'platform_set_integration_key', { p_name: 'BREVO_API_KEY', p_value: 'xkeysib-0000000000005678' }), 'KEYS_ENCRYPTION_KEY');
    expect(w.get<R>("SELECT hint FROM integration_keys WHERE name = 'BREVO_API_KEY'").hint).toBe('1234');
  });
});

describe('dashboard reads', () => {
  it('lists platform users with search, product filter, role, entitlements and seat limit', async () => {
    const w = makeWorld();
    const boss = platformOwner(w, 'Boss');
    const { owner, org, store } = w.business();
    const cashier = w.staff(store, 'cashier', 'Bayo');
    w.run("UPDATE organization_products SET agreed_user_limit = 5 WHERE org_id = ?", org);
    w.run("UPDATE users SET last_name = 'Okafor' WHERE id = ?", owner);

    const all = await w.rpc<R[]>(boss, 'list_platform_users', {});
    expect(all.map((u) => u.user_id).sort()).toEqual([boss, owner, cashier].sort());
    const ada = all.find((u) => u.user_id === owner)!;
    expect(ada).toMatchObject({
      full_name: 'Ada Okafor', is_platform_admin: false, platform_level: null, developer_mode: false, org_id: org, org_name: 'Ada Stores',
      is_sandbox: false, store_role: 'owner', entitled_products: ['trackoja'], seat_limit: 5, last_login_at: null,
    });
    expect(Object.keys(ada).sort()).toEqual(['created_at', 'developer_mode', 'email', 'entitled_products', 'full_name', 'is_platform_admin', 'is_sandbox',
      'last_login_at', 'org_id', 'org_name', 'platform_level', 'seat_limit', 'store_role', 'user_id']);
    expect(all.find((u) => u.user_id === cashier)!.store_role).toBe('cashier');
    expect(all.find((u) => u.user_id === boss)).toMatchObject({ is_platform_admin: true, platform_level: 'super_admin', org_id: null, entitled_products: [], seat_limit: null });

    expect((await w.rpc<R[]>(boss, 'list_platform_users', { p_search: 'OKAF' })).map((u) => u.user_id)).toEqual([owner]);
    expect(await w.rpc<R[]>(boss, 'list_platform_users', { p_limit: 1 })).toHaveLength(1);
    // the product filter keeps platform admins and businesses with that product
    const filtered = await w.rpc<R[]>(boss, 'list_platform_users', { p_product_key: 'trackoja' });
    expect(filtered).toHaveLength(3);
    // an ended plan is no longer an entitlement
    w.run("UPDATE organization_products SET expires_at = '2020-01-01T00:00:00.000Z' WHERE org_id = ?", org);
    expect((await w.rpc<R[]>(boss, 'list_platform_users', { p_search: 'Okafor' }))[0]).toMatchObject({ entitled_products: [], seat_limit: null });
    await reject(w.rpc(owner, 'list_platform_users', {}), 'Permission denied: platform:manage_users required');
  });

  it('the audit trail: filters, redaction, totals, and who may read it', async () => {
    const w = makeWorld();
    const boss = platformOwner(w);
    const { owner, org } = w.business();
    w.run("INSERT INTO audit_logs (actor_id, org_id, action, resource_type, status, details, created_at) VALUES (?, ?, 'SALE_CREATED', 'sale', 'success', ?, '2026-12-01T10:00:00.000Z')",
      owner, org, JSON.stringify({ amount: 500, nested: { api_key: 'sk_live_1', Authorization: 'Bearer x' }, list: [{ password: 'p' }] }));
    w.run("INSERT INTO audit_logs (actor_id, org_id, action, resource_type, status, created_at) VALUES (?, ?, 'SALE_VOIDED', 'sale', 'failed', '2026-12-02T10:00:00.000Z')", owner, org);
    w.run("INSERT INTO audit_logs (actor_id, action, resource_type, created_at) VALUES (?, 'PLAN_CHANGED', 'plan', '2026-12-03T10:00:00.000Z')", boss);

    const page = await w.rpc<R[]>(boss, 'list_platform_audit_logs', { p_limit: 2 });
    expect(page.map((r) => r.action)).toEqual(['PLAN_CHANGED', 'SALE_VOIDED']);
    expect(page[0].total_count).toBe(3);
    expect(Object.keys(page[0]).sort()).toEqual(['action', 'actor_email', 'changes', 'created_at', 'details', 'id', 'org_id', 'org_name', 'resource_id', 'resource_name', 'resource_type', 'status', 'total_count']);
    const sale = await w.rpc<R[]>(boss, 'list_platform_audit_logs', { p_action: ' sale_cr ', p_org_id: org });
    expect(sale).toHaveLength(1);
    expect(sale[0]).toMatchObject({ org_name: 'Ada Stores', total_count: 1 });
    expect(sale[0].details).toEqual({ amount: 500, nested: { api_key: '***redacted***', Authorization: '***redacted***' }, list: [{ password: '***redacted***' }] });
    expect((await w.rpc<R[]>(boss, 'list_platform_audit_logs', { p_status: 'failed' })).map((r) => r.action)).toEqual(['SALE_VOIDED']);
    expect((await w.rpc<R[]>(boss, 'list_platform_audit_logs', { p_actor_id: boss, p_resource_type: 'plan' })).map((r) => r.action)).toEqual(['PLAN_CHANGED']);
    expect((await w.rpc<R[]>(boss, 'list_platform_audit_logs', { p_from: '2026-12-01T12:00:00+01:00', p_to: '2026-12-02T23:00:00Z' })).map((r) => r.action)).toEqual(['SALE_VOIDED']);
    expect((await w.rpc<R[]>(boss, 'list_platform_audit_logs', { p_offset: 2 })).map((r) => r.action)).toEqual(['SALE_CREATED']);

    // support staff may read it too; a shop owner may not
    const support = w.user('Support');
    await w.rpc(boss, 'grant_platform_admin', { p_user_id: support, p_level: 'support' });
    expect((await w.rpc<R[]>(support, 'list_platform_audit_logs', {})).length).toBeGreaterThan(0);
    await reject(w.rpc(owner, 'list_platform_audit_logs', {}), 'Permission denied: platform:view_audit required');
    await reject(w.rpc(null, 'list_platform_audit_logs', {}), 'Authentication required');

    const errors = await w.rpc<R[]>(boss, 'list_platform_recent_errors', {});
    expect(errors.map((e) => e.action)).toEqual(['SALE_VOIDED']);
    expect(Object.keys(errors[0]).sort()).toEqual(['action', 'actor_email', 'created_at', 'id', 'org_id', 'org_name', 'resource_name', 'resource_type', 'status']);
    await reject(w.rpc(owner, 'list_platform_recent_errors', {}), 'Permission denied: platform admin required');
  });

  it('health, overview and usage numbers', async () => {
    const now = Date.parse('2026-12-06T12:00:00.000Z');
    const w = makeWorld({ now });
    const boss = platformOwner(w);
    const { owner, org, store } = w.business();
    const sandbox = w.business('Test Shop', 'Tess');
    w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', sandbox.org);
    w.run("UPDATE organizations SET billing_status = 'past_due' WHERE id = ?", org);
    w.run("INSERT INTO audit_logs (action, resource_type, status, created_at) VALUES ('X', 'x', 'failed', '2026-12-06T08:00:00.000Z'), ('Y', 'y', 'failed', '2026-12-01T08:00:00.000Z')");
    const plan = w.get<R>('SELECT id FROM subscription_plans LIMIT 1')?.id;
    if (plan) {
      w.run(`INSERT INTO subscription_transactions (org_id, plan_id, reference, amount, status, created_by, created_at) VALUES
        (?, ?, 'r1', 15000, 'success', ?, '2026-12-05T10:00:00.000Z'), (?, ?, 'r2', 9000, 'failed', ?, '2026-12-06T10:00:00.000Z'),
        (?, ?, 'r3', 7000, 'success', ?, '2026-10-01T10:00:00.000Z')`, org, plan, owner, org, plan, owner, org, plan, owner);
    }
    const [health] = await w.rpc<R[]>(boss, 'get_platform_system_health');
    expect(health).toEqual({ failed_audit_events_24h: 1, failed_transactions_24h: plan ? 1 : 0, past_due_organizations: 1, suspended_organizations: 0 });

    const [overview] = await w.rpc<R[]>(boss, 'get_platform_overview');
    expect(overview).toMatchObject({ total_organizations: 2, total_stores: 2, active_stores: 2, past_due_organizations: 1 });
    expect(overview.total_users).toBe(w.get<R>('SELECT count(*) AS n FROM users').n);

    const [v2] = await w.rpc<R[]>(boss, 'get_platform_overview_v2', {});
    expect(v2).toMatchObject({ total_businesses: 1, active_subscriptions: 1, trialing_subscriptions: 0, past_due_subscriptions: 0, sandbox_businesses: 1 });
    if (plan) expect(v2).toMatchObject({ failed_payments_30d: 1, revenue_30d: 15000 });
    expect(Object.keys(v2).sort()).toEqual(['active_subscriptions', 'expiring_within_30d', 'failed_payments_30d', 'past_due_subscriptions', 'revenue_30d', 'sandbox_businesses', 'total_businesses', 'trialing_subscriptions']);
    w.run("UPDATE organization_products SET expires_at = '2026-12-20T00:00:00.000Z' WHERE org_id = ?", org);
    expect((await w.rpc<R[]>(boss, 'get_platform_overview_v2', { p_product_key: 'trackoja' }))[0].expiring_within_30d).toBe(1);
    await reject(w.rpc(boss, 'get_platform_overview_v2', { p_product_key: 'pizza' }), 'Unknown product: pizza');
    await reject(w.rpc(owner, 'get_platform_overview_v2', {}), 'Permission denied: platform:view required');
    await reject(w.rpc(owner, 'get_platform_overview'), 'Permission denied: platform admin required');
    await reject(w.rpc(owner, 'get_platform_system_health'), 'Permission denied: platform admin required');
    await reject(w.rpc(null, 'get_platform_overview'), 'Authentication required');

    // everything shops have done: test businesses and voided sales don't count; refunds come off
    w.product(store, owner, { name: 'Indomie' }); w.product(store, owner, { name: 'Milo' }); w.product(sandbox.store, sandbox.owner, { name: 'Test item' });
    w.run(`INSERT INTO sales (id, store_id, sale_number, status, subtotal, total, refunded_amount, created_by, created_at) VALUES
      ('sa1', ?, '1', 'completed', 10000, 10000, 2000, ?, '2026-12-05T10:00:00.000Z'), ('sa2', ?, '2', 'completed', 5000, 5000, 0, ?, '2026-09-01T10:00:00.000Z'),
      ('sa3', ?, '3', 'voided', 9000, 9000, 0, ?, '2026-12-05T11:00:00.000Z'), ('sa4', ?, '1', 'completed', 7000, 7000, 0, ?, '2026-12-05T10:00:00.000Z')`,
      store, owner, store, owner, store, owner, sandbox.store, sandbox.owner);
    const [totals] = await w.rpc<R[]>(boss, 'get_platform_activity_totals');
    expect(totals).toEqual({ people: 1, people_selling_30d: 1, sales_count: 2, sales_count_30d: 1, money_processed: 13000, money_processed_30d: 8000, products: 2 });
    await reject(w.rpc(owner, 'get_platform_activity_totals'), 'Permission denied: platform:view required');

    // per business: the same sales, plus the last sale, last sign-in and a phone for the owner
    w.run("UPDATE users SET last_login_at = '2026-12-06T08:00:00.000Z' WHERE id = ?", owner);
    w.run("UPDATE stores SET phone = '0803 123 4567' WHERE id = ?", store);
    const [one1] = await w.rpc<R[]>(boss, 'get_platform_business_activity', { p_org_id: org });
    expect(one1).toEqual({ org_id: org, sales_count: 2, sales_count_30d: 1, money_processed: 13000, money_processed_30d: 8000, products: 2,
      last_sale_at: '2026-12-05T10:00:00.000Z', last_seen_at: '2026-12-06T08:00:00.000Z', owner_phone: '0803 123 4567' });
    const everyone = await w.rpc<R[]>(boss, 'get_platform_business_activity', {});
    expect(everyone.find((r) => r.org_id === sandbox.org)).toMatchObject({ sales_count: 1, money_processed: 7000, products: 1 });
    await reject(w.rpc(owner, 'get_platform_business_activity', {}), 'Permission denied: platform:view required');

    // a Lagos day: 30 days back from 6 December includes 7 November, not 6 November
    w.run("INSERT INTO usage_daily (user_id, store_id, day, area, seconds) VALUES (?, ?, '2026-12-06', 'sell', 120), (?, ?, '2026-11-07', 'stock', 60), (?, ?, '2026-11-06', 'stock', 30)",
      owner, store, owner, store, owner, store);
    const usage = await w.rpc<R[]>(boss, 'get_platform_usage', {});
    expect(usage.map((u) => u.day).sort()).toEqual(['2026-11-07', '2026-12-06']);
    expect(usage.find((u) => u.day === '2026-12-06')).toEqual({ user_id: owner, store_id: store, store: 'Ada Stores main', business: 'Ada Stores', day: '2026-12-06', area: 'sell', seconds: 120 });
    expect(await w.rpc<R[]>(boss, 'get_platform_usage', { p_days: 1 })).toHaveLength(1);
    await reject(w.rpc(owner, 'get_platform_usage', {}), 'Permission denied: platform:view required');
  });
});
