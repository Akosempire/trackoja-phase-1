// Team area on D1: onboarding a business, invitations, permissions, where the
// app sends you after sign-in, deleting a business or an account, data export
// and time in the app. Cases ported from supabase/tests/account.test.mjs,
// roles.test.mjs and self_promotion.test.mjs.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { runQuery } from '../../workers/api/src/data/query';
import { runRpc } from '../../workers/api/src/data/rpc';
import { Access } from '../../workers/api/src/data/access';

type R = Record<string, any>;

/** A business made the real way, through create_onboarding_business */
async function onboard(w: World, name = 'Ada Stores', store = 'Main branch') {
  const owner = w.user(name.split(' ')[0]);
  const r = await w.rpc<R>(owner, 'create_onboarding_business', { p_business_name: name, p_store_name: store, p_business_category: 'general_retail' });
  return { owner, org: r.org_id as string, store: r.store_id as string, result: r };
}
/** What the Postgres tests do after onboarding: switch the plan on */
function activate(w: World, org: string, limit: number | null = null) {
  w.run("UPDATE organizations SET billing_status = 'active' WHERE id = ?", org);
  w.run("UPDATE organization_products SET status = 'active', expires_at = NULL, agreed_user_limit = ? WHERE org_id = ?", limit, org);
}
const direct = (w: World, userId: string, spec: R) => runQuery(w.access(userId), spec as never);

describe('create_onboarding_business', () => {
  it('creates the business, branch, owner role, settings and the pending plan rows', async () => {
    const w = makeWorld();
    const { owner, org, store, result } = await onboard(w);
    expect(result).toEqual({ org_id: org, store_id: store, state: 'business_profile_completed', resumed: false });
    const o = w.get<R>('SELECT * FROM organizations WHERE id = ?', org);
    expect(o).toMatchObject({ name: 'Ada Stores', owner_id: owner, billing_status: 'suspended', trial_ends_at: null, timezone: 'Africa/Lagos', business_category: 'general_retail' });
    expect(o.slug).toMatch(/^ada-stores-[0-9a-f]{12}$/);
    expect(w.get<R>('SELECT role, accepted_at FROM organization_members WHERE org_id = ? AND user_id = ?', org, owner).role).toBe('owner');
    const s = w.get<R>('SELECT * FROM stores WHERE id = ?', store);
    expect(s).toMatchObject({ org_id: org, name: 'Main branch', status: 'active', timezone: 'Africa/Lagos', currency: 'NGN', created_by: owner });
    expect(s.slug).toMatch(/^main-branch-[0-9a-f]{8}$/);
    const m = w.get<R>('SELECT * FROM store_members WHERE store_id = ? AND user_id = ?', store, owner);
    expect(m.role_id).toBe(w.roleId('owner'));
    expect(m.status).toBe('active');
    expect(m.accepted_at).toBeTruthy();
    expect(w.get<R>('SELECT require_open_till FROM store_settings WHERE store_id = ?', store).require_open_till).toBe(1);
    expect(w.get<R>('SELECT current_org_id, current_store_id FROM users WHERE id = ?', owner)).toEqual({ current_org_id: org, current_store_id: store });
    // the entitlement trigger's row wins over the function's own 'payment' insert
    const op = w.get<R>("SELECT op.*, pp.key AS plan_key FROM organization_products op LEFT JOIN product_plans pp ON pp.id = op.plan_id WHERE op.org_id = ?", org);
    expect(op).toMatchObject({ status: 'pending', source: 'trial', currency: 'NGN', trial_ends_at: null });
    expect(JSON.parse(op.metadata)).toEqual({ auto: 'new_organization', product_key: 'trackoja' });
    const defaultPlan = w.get<R>("SELECT id FROM product_plans WHERE is_default = 1 AND status = 'active'");
    expect(op.plan_id).toBe(defaultPlan?.id ?? null);
    const sub = w.get<R>('SELECT s.status, s.trial_end, p.name FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE s.org_id = ?', org);
    expect(sub).toMatchObject({ status: 'trialing', trial_end: null, name: 'Starter' });
    expect(w.get<R>('SELECT org_id, store_id, state FROM onboarding_progress WHERE user_id = ?', owner)).toEqual({ org_id: org, store_id: store, state: 'business_profile_completed' });
    expect(w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'STORE_CREATED' AND store_id = ?", store).n).toBe(1);
  });

  it('resumes instead of making a second business', async () => {
    const w = makeWorld();
    const { owner, org, store } = await onboard(w);
    const again = await w.rpc<R>(owner, 'create_onboarding_business', { p_business_name: 'Other', p_store_name: 'Other branch', p_business_category: 'general_retail' });
    expect(again).toEqual({ org_id: org, store_id: store, state: 'business_profile_completed', resumed: true });
    expect(w.get<R>('SELECT count(*) AS n FROM organizations WHERE owner_id = ?', owner).n).toBe(1);
  });

  it('a second call that loses the race returns the first business', async () => {
    const w = makeWorld();
    const first = await onboard(w);
    // a second user whose call is overtaken: just before its batch runs, the
    // onboarding row is filled in, as a call made at the same moment would do
    const bo = w.user('Bo');
    await w.rpc(bo, 'get_my_onboarding', {});
    const racing: typeof w.db = {
      ...w.db,
      prepare: (sql: string) => w.db.prepare(sql),
      batch: async (list) => {
        if (list.length > 3) w.run('UPDATE onboarding_progress SET org_id = ?, store_id = ? WHERE user_id = ?', first.org, first.store, bo);
        return w.db.batch(list);
      },
    };
    const r = await runRpc(new Access(racing, bo), 'create_onboarding_business', { p_business_name: 'Bo Mart', p_store_name: 'Main', p_business_category: 'general_retail' }) as R;
    expect(r).toEqual({ org_id: first.org, store_id: first.store, state: 'account_ready', resumed: true });
    expect(w.get<R>('SELECT count(*) AS n FROM organizations WHERE owner_id = ?', bo).n).toBe(0);
  });

  it('checks the names, the product and sign-in', async () => {
    const w = makeWorld();
    const u = w.user('Ada');
    await expect(w.rpc(u, 'create_onboarding_business', { p_business_name: ' A ', p_store_name: 'Main', p_business_category: 'x' })).rejects.toThrow('Business and store names are required');
    await expect(w.rpc(u, 'create_onboarding_business', { p_business_name: 'Ada', p_store_name: 'Main', p_business_category: 'x', p_product_key: 'nope' })).rejects.toThrow('Unknown product');
    await expect(w.rpc(null, 'create_onboarding_business', { p_business_name: 'Ada', p_store_name: 'Main', p_business_category: 'x' })).rejects.toThrow('permission denied for function create_onboarding_business');
  });

  it('leaves a business the rest of the app works with once the plan is on', async () => {
    const w = makeWorld();
    const { owner, org, store } = await onboard(w);
    expect(await w.access(owner).can(store, 'product:create')).toBe(true);
    activate(w, org);
    const entry = await w.rpc<R>(owner, 'resolve_my_trackoja_entry');
    expect(entry).toMatchObject({ kind: 'existing_user', destination: '/dashboard', has_access: true, role: 'owner', is_invited_user: false, current_store_id: store });
  });
});

describe('get_my_onboarding', () => {
  it('creates the row once and returns it', async () => {
    const w = makeWorld();
    const u = w.user('Ada');
    const r = await w.rpc<R>(u, 'get_my_onboarding', { p_product_key: 'trackoja' });
    expect(r).toMatchObject({ user_id: u, state: 'account_ready', org_id: null, metadata: {} });
    const again = await w.rpc<R>(u, 'get_my_onboarding', {});
    expect(again.id).toBe(r.id);
    await expect(w.rpc(u, 'get_my_onboarding', { p_product_key: 'nope' })).rejects.toThrow('Unknown product');
    await expect(w.rpc(null, 'get_my_onboarding', {})).rejects.toThrow('permission denied for function get_my_onboarding');
  });
});

describe('accept_pending_invitations', () => {
  it('turns invitations for my email into active memberships', async () => {
    const w = makeWorld();
    const { owner, org, store } = w.business();
    const kemi = w.user('Kemi');
    const email = w.get<R>('SELECT email FROM users WHERE id = ?', kemi).email;
    const invite = w.id('member');
    w.run("INSERT INTO store_members (id, store_id, role_id, status, invited_email, invited_by) VALUES (?, ?, ?, 'invited', ?, ?)", invite, store, w.roleId('cashier'), email.toUpperCase(), owner);
    const rows = await w.rpc<R[]>(kemi, 'accept_pending_invitations');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: invite, user_id: kemi, status: 'active', store_id: store });
    expect(rows[0].accepted_at).toBeTruthy();
    expect(w.get<R>('SELECT role FROM organization_members WHERE org_id = ? AND user_id = ?', org, kemi).role).toBe('member');
    expect(w.get<R>('SELECT current_org_id, current_store_id FROM users WHERE id = ?', kemi)).toEqual({ current_org_id: org, current_store_id: store });
    expect(w.get<R>("SELECT actor_id FROM audit_logs WHERE action = 'STAFF_ACCEPTED' AND resource_id = ?", invite).actor_id).toBe(kemi);
    expect(await w.access(kemi).can(store, 'sales:create')).toBe(true);
    expect(await w.rpc(kemi, 'accept_pending_invitations')).toEqual([]);
    await expect(w.rpc(null, 'accept_pending_invitations')).rejects.toThrow('Authentication required');
  });
});

describe('get_my_permissions and user_has_permission', () => {
  it('lists the role and permissions; a cashier acting on the owner account gets the cashier\'s', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const cashier = w.staff(store, 'cashier', 'Bayo');
    const mine = await w.rpc<R>(owner, 'get_my_permissions', { p_store_id: store });
    expect(mine.role.name).toBe('owner');
    expect(mine.role.created_at).toBeUndefined();
    expect(mine.role.is_system).toBe(true);
    expect(mine.acting).toBeNull();
    expect(mine.permissions.some((p: R) => p.name === 'reports:view')).toBe(true);
    expect(Object.keys(mine.permissions[0]).sort()).toEqual(['action', 'category', 'description', 'id', 'name', 'resource']);
    const names = mine.permissions.map((p: R) => p.name);
    expect([...names].sort()).toEqual(names);

    w.run("INSERT INTO till_acting_cashiers (store_id, account_id, cashier_id, expires_at) VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')", store, owner, cashier);
    const acting = await w.rpc<R>(owner, 'get_my_permissions', { p_store_id: store });
    expect(acting.role.name).toBe('cashier');
    expect(acting.acting).toEqual({ user_id: cashier, name: 'Bayo' });
    expect(acting.permissions.some((p: R) => p.name === 'reports:view')).toBe(false);
    expect(await w.rpc(owner, 'user_has_permission', { p_user_id: owner, p_store_id: store, p_permission_name: 'reports:view' })).toBe(false);
    expect(await w.rpc(owner, 'user_has_permission', { p_user_id: owner, p_store_id: store, p_permission_name: 'sales:create' })).toBe(true);

    const outsider = w.user('Out');
    const none = await w.rpc<R>(outsider, 'get_my_permissions', { p_store_id: store });
    expect(none).toEqual({ role: null, acting: null, permissions: [] });
  });

  it('each role gets exactly its capabilities (roles.test.mjs)', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const manager = w.staff(store, 'manager');
    const cashier = w.staff(store, 'cashier');
    const officer = w.staff(store, 'inventory_officer');
    const can = (who: string, perm: string) => w.rpc<boolean>(owner, 'user_has_permission', { p_user_id: who, p_store_id: store, p_permission_name: perm });
    expect(await can(cashier, 'sales:create')).toBe(true);
    for (const p of ['reports:view', 'cost:view', 'inventory:adjust', 'product:update', 'member:manage', 'settings:update', 'sales:void']) expect(await can(cashier, p)).toBe(false);
    expect(await can(officer, 'inventory:adjust')).toBe(true);
    expect(await can(officer, 'purchase:create')).toBe(true);
    for (const p of ['sales:create', 'reports:view', 'member:manage', 'settings:update', 'price:edit']) expect(await can(officer, p)).toBe(false);
    for (const p of ['sales:override', 'cost:view', 'price:edit', 'sales:view_all', 'reports:view']) expect(await can(manager, p)).toBe(true);
    expect(await can(manager, 'store:delete')).toBe(false);
  });
});

describe('entry: resolve, list and select workspaces', () => {
  it('new user, onboarding in progress, platform admin', async () => {
    const w = makeWorld();
    const u = w.user('New');
    expect(await w.rpc<R>(u, 'resolve_my_trackoja_entry')).toMatchObject({ kind: 'new_user', destination: '/onboarding', organization_count: 0, onboarding_state: 'account_ready', has_access: false, is_invited_user: false });
    await w.rpc(u, 'get_my_onboarding', {});
    expect(await w.rpc<R>(u, 'resolve_my_trackoja_entry')).toMatchObject({ kind: 'onboarding_in_progress', merchant_kind: 'onboarding_in_progress' });
    const admin = w.user('Admin', { platformAdmin: true });
    expect(await w.rpc<R>(admin, 'resolve_my_trackoja_entry')).toMatchObject({ kind: 'platform_admin', destination: '/platform', merchant_kind: 'new_user' });
    await expect(w.rpc(null, 'resolve_my_trackoja_entry')).rejects.toThrow('permission denied for function resolve_my_trackoja_entry');
  });

  it('owner without a plan goes to onboarding, then billing; staff are restricted', async () => {
    const w = makeWorld();
    const { owner, org, store } = await onboard(w);
    expect(await w.rpc<R>(owner, 'resolve_my_trackoja_entry')).toMatchObject({ kind: 'onboarding_in_progress', destination: '/onboarding', role: 'owner', entitlement_status: 'pending', current_org_id: org, current_store_id: store, organization_count: 1 });
    w.run("UPDATE onboarding_progress SET state = 'onboarding_completed' WHERE user_id = ?", owner);
    expect(await w.rpc<R>(owner, 'resolve_my_trackoja_entry')).toMatchObject({ kind: 'billing_action_required', destination: '/billing' });
    activate(w, org);
    const cashier = w.staff(store, 'cashier');
    w.run("UPDATE organization_products SET status = 'expired' WHERE org_id = ?", org);
    w.run("UPDATE organizations SET billing_status = 'suspended' WHERE id = ?", org);
    expect(await w.rpc<R>(cashier, 'resolve_my_trackoja_entry')).toMatchObject({ kind: 'access_restricted', role: 'member', is_invited_user: true });
  });

  it('two businesses: choose one, then go there', async () => {
    const w = makeWorld();
    const a = await onboard(w, 'Zed Mart');
    activate(w, a.org);
    const other = await onboard(w, 'Bola Stores');
    activate(w, other.org);
    w.run("INSERT INTO organization_members (org_id, user_id, role) VALUES (?, ?, 'member')", a.org, other.owner);
    w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", a.store, other.owner, w.roleId('manager'));
    w.run('UPDATE users SET current_org_id = NULL WHERE id = ?', other.owner);
    expect(await w.rpc<R>(other.owner, 'resolve_my_trackoja_entry')).toEqual({
      kind: 'workspace_selection_required', destination: '/workspace', merchant_kind: 'workspace_selection_required', merchant_destination: '/workspace',
      has_access: false, current_org_id: null, current_store_id: null, organization_count: 2, is_invited_user: false,
    });
    const list = await w.rpc<R[]>(other.owner, 'list_my_trackoja_workspaces');
    expect(list).toEqual([
      { org_id: other.org, org_name: 'Bola Stores', role: 'owner', store_id: other.store, store_name: 'Main branch', has_access: true },
      { org_id: a.org, org_name: 'Zed Mart', role: 'member', store_id: a.store, store_name: 'Main branch', has_access: true },
    ]);
    const picked = await w.rpc<R>(other.owner, 'select_my_trackoja_workspace', { p_org_id: a.org });
    expect(picked).toMatchObject({ kind: 'invited_user', destination: '/dashboard', current_org_id: a.org, current_store_id: a.store, role: 'member', is_invited_user: true });
    await expect(w.rpc(a.owner, 'select_my_trackoja_workspace', { p_org_id: other.org })).rejects.toThrow('You do not belong to this business');
    await expect(w.rpc(null, 'list_my_trackoja_workspaces')).rejects.toThrow('permission denied for function list_my_trackoja_workspaces');
  });

  it('switching branch is audited', async () => {
    const w = makeWorld();
    const { owner, org, store } = await onboard(w);
    activate(w, org);
    const second = w.id('store');
    w.run('INSERT INTO stores (id, org_id, name, slug, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', second, org, 'Yaba', 'yaba', owner, '2027-01-01T00:00:00.000Z');
    await direct(w, owner, { table: 'users', action: 'update', values: { current_store_id: second }, filters: [{ column: 'id', op: 'eq', value: owner }] });
    const log = w.get<R>("SELECT changes FROM audit_logs WHERE action = 'STORE_SWITCHED' AND actor_id = ?", owner);
    expect(JSON.parse(log.changes)).toEqual({ from_store_id: store, to_store_id: second });
    // the owner may use any branch, so resolve keeps it
    expect((await w.rpc<R>(owner, 'resolve_my_trackoja_entry')).current_store_id).toBe(second);
  });
});

describe('deleting a business (account.test.mjs)', () => {
  it('owner only, typed name, 30 days, can cancel', async () => {
    const w = makeWorld();
    const shop = await onboard(w, 'Ada Stores');
    const other = await onboard(w, 'Kemi Mart');
    await expect(w.rpc(other.owner, 'request_business_deletion', { p_org_id: shop.org, p_confirm_name: 'Ada Stores' })).rejects.toThrow(/owner/);
    await expect(w.rpc(other.owner, 'request_business_deletion', { p_org_id: shop.org, p_confirm_name: 'Ada Stores' })).rejects.toThrow('Only the business owner can delete it');
    await expect(w.rpc(shop.owner, 'request_business_deletion', { p_org_id: shop.org, p_confirm_name: 'Ada Store' })).rejects.toThrow('Type the business name exactly to confirm');
    const due = await w.rpc<string>(shop.owner, 'request_business_deletion', { p_org_id: shop.org, p_confirm_name: ' ada stores ' });
    expect(Date.parse(due) - Date.now()).toBeGreaterThan(29 * 86_400_000);
    // asking again keeps the first date and logs once
    expect(await w.rpc(shop.owner, 'request_business_deletion', { p_org_id: shop.org, p_confirm_name: 'Ada Stores' })).toBe(due);
    expect(w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'BUSINESS_DELETION_SCHEDULED' AND org_id = ?", shop.org).n).toBe(1);
    const info = await w.rpc<R>(shop.owner, 'get_business_deletion', { p_org_id: shop.org });
    expect(info).toMatchObject({ owner: true, name: 'Ada Stores', due_at: due });
    expect(info.requested_at).toBeTruthy();
    expect(await w.rpc(other.owner, 'get_business_deletion', { p_org_id: shop.org })).toBeNull();
    await expect(w.rpc(other.owner, 'cancel_business_deletion', { p_org_id: shop.org })).rejects.toThrow('Only the business owner can cancel this');
    expect(await w.rpc(shop.owner, 'cancel_business_deletion', { p_org_id: shop.org })).toBeNull();
    expect(w.get<R>('SELECT deletion_due_at, deletion_requested_by FROM organizations WHERE id = ?', shop.org)).toEqual({ deletion_due_at: null, deletion_requested_by: null });
    expect(w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'BUSINESS_DELETION_CANCELLED' AND org_id = ?", shop.org).n).toBe(1);
  });

  it('a member sees the deletion but is not the owner; an acting cashier turns owner actions off', async () => {
    const w = makeWorld();
    const { owner, org, store } = w.business();
    const cashier = w.staff(store, 'cashier');
    expect(await w.rpc<R>(cashier, 'get_business_deletion', { p_org_id: org })).toMatchObject({ owner: false, due_at: null });
    w.run("INSERT INTO till_acting_cashiers (store_id, account_id, cashier_id, expires_at) VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')", store, owner, cashier);
    expect((await w.rpc<R>(owner, 'get_business_deletion', { p_org_id: org })).owner).toBe(false);
    await expect(w.rpc(owner, 'request_business_deletion', { p_org_id: org, p_confirm_name: 'Ada Stores' })).rejects.toThrow('Only the business owner can delete it');
  });
});

describe('export_store_data', () => {
  it('only owners and managers download a store\'s data', async () => {
    const w = makeWorld();
    const shop = w.business('Ada Stores');
    const other = w.business('Kemi Mart', 'Kemi');
    const manager = w.staff(shop.store, 'manager');
    const cashier = w.staff(shop.store, 'cashier');
    w.product(shop.store, shop.owner, { name: 'Rice 5kg', price: 9000, cost: 7000 });
    const data = await w.rpc<R>(shop.owner, 'export_store_data', { p_store_id: shop.store });
    expect(data.store.id).toBe(shop.store);
    expect(data.products).toHaveLength(1);
    expect(data.products[0]).toMatchObject({ name: 'Rice 5kg', cost_price: 7000, track_inventory: true });
    for (const k of ['categories', 'variants', 'customers', 'suppliers', 'sales', 'sale_items', 'sale_payments', 'refunds', 'expenses', 'purchases', 'stock_movements']) expect(Array.isArray(data[k])).toBe(true);
    expect(typeof data.exported_at).toBe('string');
    await w.rpc(manager, 'export_store_data', { p_store_id: shop.store });
    await expect(w.rpc(other.owner, 'export_store_data', { p_store_id: shop.store })).rejects.toThrow(/owner or manager/);
    await expect(w.rpc(cashier, 'export_store_data', { p_store_id: shop.store })).rejects.toThrow("Only an owner or manager can download this store's data");
    expect(w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'DATA_EXPORTED' AND store_id = ?", shop.store).n).toBe(2);
  });
});

describe('usage_add (account.test.mjs)', () => {
  it('members only, capped, admins not counted', async () => {
    const w = makeWorld();
    const shop = w.business('Ada Stores');
    const other = w.business('Kemi Mart', 'Kemi');
    const admin = w.user('Admin', { superAdmin: true });
    w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'super_admin', 'active')", admin);
    w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", shop.store, admin, w.roleId('manager'));
    const add = (u: string, store: string, area: string, s: unknown) => w.rpc(u, 'usage_add', { p_store_id: store, p_area: area, p_seconds: s });
    expect(await add(shop.owner, shop.store, '/sales/checkout', 60)).toBeNull();
    await add(shop.owner, shop.store, '/sales/checkout', 9999);
    await add(shop.owner, shop.store, '/<bad>', 60);
    await add(shop.owner, other.store, '/dashboard', 60);
    await add(admin, shop.store, '/dashboard', 60);
    await add(shop.owner, shop.store, '/dashboard', 0);
    await expect(add(null as unknown as string, shop.store, '/dashboard', 60)).rejects.toThrow('permission denied for function usage_add');
    const rows = w.rows<R>('SELECT area, seconds FROM usage_daily WHERE store_id IN (?, ?)', shop.store, other.store);
    expect(rows.map((r) => [r.area, r.seconds])).toEqual([['/sales/checkout', 360]]);
  });

  it('stops at 16 hours a day', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const day = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
    w.run("INSERT INTO usage_daily (user_id, store_id, day, area, seconds) VALUES (?, ?, ?, '/x', 57500)", owner, store, day);
    await w.rpc(owner, 'usage_add', { p_store_id: store, p_area: '/y', p_seconds: 300 });
    await w.rpc(owner, 'usage_add', { p_store_id: store, p_area: '/y', p_seconds: 300 });
    expect(w.get<R>("SELECT seconds FROM usage_daily WHERE area = '/y'").seconds).toBe(100);
  });
});

describe('prepare_account_deletion (account.test.mjs)', () => {
  it('refused for an owner, scrubs a staff member', async () => {
    const w = makeWorld();
    const shop = await onboard(w, 'Ada Stores');
    await expect(w.rpc(shop.owner, 'prepare_account_deletion')).rejects.toThrow('You own Ada Stores. Delete the business first (or hand it to someone else), then delete your account.');
    activate(w, shop.org);
    const staff = w.staff(shop.store, 'cashier');
    await w.rpc(staff, 'usage_add', { p_store_id: shop.store, p_area: '/sales', p_seconds: 30 });
    expect(await w.rpc(staff, 'prepare_account_deletion')).toEqual({ user_id: staff });
    const u = w.get<R>('SELECT email, first_name, status, current_org_id FROM users WHERE id = ?', staff);
    expect(u.email).toMatch(/@deleted\.invalid$/);
    expect(u).toMatchObject({ status: 'inactive', first_name: null, current_org_id: null });
    expect(w.get<R>('SELECT count(*) AS n FROM store_members WHERE user_id = ?', staff).n).toBe(0);
    expect(w.get<R>('SELECT count(*) AS n FROM organization_members WHERE user_id = ?', staff).n).toBe(0);
    expect(w.get<R>('SELECT count(*) AS n FROM usage_daily WHERE user_id = ?', staff).n).toBe(0);
    expect(w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'ACCOUNT_DELETED' AND actor_id = ?", staff).n).toBe(1);
    // once the business is scheduled for deletion the owner may go
    await w.rpc(shop.owner, 'request_business_deletion', { p_org_id: shop.org, p_confirm_name: 'Ada Stores' });
    expect(await w.rpc(shop.owner, 'prepare_account_deletion')).toEqual({ user_id: shop.owner });
    await expect(w.rpc(null, 'prepare_account_deletion')).rejects.toThrow('permission denied for function prepare_account_deletion');
  });
});

describe('impersonation is read-only', () => {
  it('blocks writes in a support session', async () => {
    const w = makeWorld();
    const { org } = w.business();
    const admin = w.user('Admin', { superAdmin: true });
    w.run("INSERT INTO organization_members (org_id, user_id, role) VALUES (?, ?, 'owner')", org, admin);
    w.run("INSERT INTO impersonation_sessions (admin_user_id, target_org_id, status, expires_at, target_user_id, reason) SELECT ?, id, 'active', '2099-01-01T00:00:00.000Z', owner_id, 'help' FROM organizations WHERE id = ?", admin, org);
    await expect(w.rpc(admin, 'request_business_deletion', { p_org_id: org, p_confirm_name: 'Ada Stores' })).rejects.toThrow('Impersonation is read-only');
  });
});

describe('review fixes', () => {
  it('calls Postgres kept from anon are refused without a session; the two anon calls still answer', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    for (const name of ['get_my_permissions', 'get_business_deletion', 'export_store_data', 'usage_add', 'select_my_trackoja_workspace', 'request_business_deletion', 'cancel_business_deletion']) {
      await expect(w.rpc(null, name, { p_store_id: store })).rejects.toThrow(`permission denied for function ${name}`);
    }
    expect(await w.rpc(null, 'user_has_permission', { p_user_id: owner, p_store_id: store, p_permission_name: 'store:update' })).toBe(true);
    await expect(w.rpc(null, 'accept_pending_invitations')).rejects.toThrow('Authentication required');
  });

  it('keeps an empty category as sent, and a null product key is an unknown product', async () => {
    const w = makeWorld();
    const u = w.user('Ada');
    await expect(w.rpc(u, 'get_my_onboarding', { p_product_key: null })).rejects.toThrow('Unknown product');
    await expect(w.rpc(u, 'create_onboarding_business', { p_business_name: 'Ada', p_store_name: 'Main', p_business_category: '', p_product_key: null })).rejects.toThrow('Unknown product');
    const r = await w.rpc<R>(u, 'create_onboarding_business', { p_business_name: '  Ada Mart  ', p_store_name: 'Main', p_business_category: '', p_billing_email: '  ' });
    const o = w.get<R>('SELECT name, business_category, billing_email FROM organizations WHERE id = ?', r.org_id);
    expect(o).toEqual({ name: 'Ada Mart', business_category: '', billing_email: null });
  });

  it('the typed business name is trimmed of spaces only, as Postgres trim() did', async () => {
    const w = makeWorld();
    const { owner, org } = w.business('Ada Stores');
    await expect(w.rpc(owner, 'request_business_deletion', { p_org_id: org, p_confirm_name: 'Ada Stores\t' })).rejects.toThrow('Type the business name exactly to confirm');
    expect(await w.rpc(owner, 'request_business_deletion', { p_org_id: org, p_confirm_name: '  ada stores ' })).toBeTruthy();
  });

  it('a payment system setting that is not JSON does not stop staff changes from the app', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const cashier = w.staff(store, 'cashier');
    w.run("UPDATE platform_settings SET value = 'LIVE' WHERE key = 'billing.payment_system'");
    // a trial that has ended, so the lock check has to read the setting
    w.run("UPDATE organization_products SET source = 'trial', status = 'trialing', trial_started_at = '2026-01-01T00:00:00.000Z', trial_ends_at = '2026-01-15T00:00:00.000Z' WHERE org_id = (SELECT org_id FROM stores WHERE id = ?)", store);
    await direct(w, owner, { table: 'store_members', action: 'update', values: { role_id: w.roleId('manager') }, filters: [{ column: 'store_id', op: 'eq', value: store }, { column: 'user_id', op: 'eq', value: cashier }] });
    expect(w.get<R>('SELECT role_id FROM store_members WHERE store_id = ? AND user_id = ?', store, cashier).role_id).toBe(w.roleId('manager'));
  });
});
