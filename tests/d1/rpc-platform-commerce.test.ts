// Platform commerce on D1: products, plans and plan versions, businesses,
// commercial transactions, subscription adjustments, trials, activation keys
// and sandbox businesses. There were no Postgres tests for these functions
// (supabase/tests), so these cases follow the Postgres functions line by line.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { activationKeyHash } from '../../workers/api/src/rpc/platform-commerce';

type R = Record<string, any>;

const TRACKOJA = '40c067f9-159a-4dca-94b2-434110fa3877';
const STANDARD_PLAN = 'a192fb52-9bc4-4e80-8e42-3a7764b703ed';
const LEGACY_STARTER = '590b544d-6056-42f3-8c5a-5173b4ee495f';

/** A platform super admin: holds every platform permission */
function superAdmin(w: World, name = 'Root') {
  const u = w.user(name);
  w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'super_admin', 'active')", u);
  return u;
}
/** A platform admin holding only the named permissions */
function adminWith(w: World, ...permissions: string[]) {
  const u = w.user('Staff');
  w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'admin', 'active')", u);
  for (const p of permissions) w.run('INSERT INTO platform_admin_permissions (user_id, permission_key) VALUES (?, ?)', u, p);
  return u;
}
/** Developer mode: developer:access plus an active grant */
function developer(w: World) {
  const u = adminWith(w, 'developer:access', 'platform:manage_activation');
  w.run("INSERT INTO developer_access_grants (user_id, status, granted_by) VALUES (?, 'active', ?)", u, u);
  return u;
}
const versions = (w: World, planId: string) =>
  w.rows<R>('SELECT * FROM product_plan_versions WHERE plan_id = ? ORDER BY billing_cycle, version', planId);
const currentVersion = (w: World, planId: string, cycle: string) =>
  w.get<R>("SELECT * FROM product_plan_versions WHERE plan_id = ? AND billing_cycle = ? AND status = 'active' AND effective_until IS NULL", planId, cycle);

describe('permissions', () => {
  it('refuses callers without the platform permission each call needs', async () => {
    const w = makeWorld();
    const b = w.business();
    const viewer = adminWith(w, 'platform:view');
    await expect(w.rpc(null, 'list_platform_products')).rejects.toThrow('Authentication required');
    await expect(w.rpc(b.owner, 'list_platform_products')).rejects.toThrow('Permission denied: platform:view required');
    await expect(w.rpc(viewer, 'upsert_platform_product', { p_key: 'x', p_name: 'X' })).rejects.toThrow('Permission denied: platform:manage_products required');
    await expect(w.rpc(viewer, 'upsert_product_plan', { p_product_key: 'trackoja', p_plan_key: 'x', p_name: 'X' })).rejects.toThrow('Permission denied: platform:manage_plans required');
    await expect(w.rpc(viewer, 'publish_product_plan', { p_product_key: 'trackoja', p_plan_key: 'x' })).rejects.toThrow('Permission denied: platform:manage_plans required');
    await expect(w.rpc(viewer, 'get_platform_business', { p_org_id: b.org })).rejects.toThrow('Permission denied: platform:manage_businesses required');
    await expect(w.rpc(viewer, 'list_product_businesses')).rejects.toThrow('Permission denied: platform:manage_businesses required');
    await expect(w.rpc(viewer, 'list_platform_commercial_transactions')).rejects.toThrow('Permission denied: platform:view_payments required');
    await expect(w.rpc(viewer, 'get_platform_commercial_transaction', { p_reference: 'x' })).rejects.toThrow('Permission denied: platform:view_payments required');
    await expect(w.rpc(viewer, 'record_subscription_adjustment', { p_org_id: b.org, p_adjustment_type: 'suspend' })).rejects.toThrow('Permission denied: platform:manage_payments required');
    await expect(w.rpc(viewer, 'list_subscription_adjustments')).rejects.toThrow('Permission denied: platform:manage_payments required');
    await expect(w.rpc(viewer, 'extend_product_trial', { p_entitlement_id: 'x', p_days: 5, p_reason: 'long enough reason' })).rejects.toThrow('Permission denied: platform:manage_payments required');
    await expect(w.rpc(viewer, 'issue_activation_key', { p_product_key: 'trackoja' })).rejects.toThrow('Permission denied: platform:manage_activation required');
    await expect(w.rpc(viewer, 'revoke_activation_key', { p_key_id: 'x', p_reason: '' })).rejects.toThrow('Permission denied: platform:manage_activation required');
    await expect(w.rpc(viewer, 'list_activation_keys')).rejects.toThrow('Permission denied: platform:manage_activation required');
    await expect(w.rpc(viewer, 'create_sandbox_business', { p_name: 'Test' })).rejects.toThrow('Developer mode not granted');
    await expect(w.rpc(viewer, 'list_sandbox_businesses')).rejects.toThrow('Developer mode not granted');
    await expect(w.rpc(null, 'create_sandbox_business', { p_name: 'Test' })).rejects.toThrow('Authentication required');
    // view-level calls work for a viewer
    expect(await w.rpc<R[]>(viewer, 'list_product_plans')).not.toHaveLength(0);
    expect(await w.rpc<R[]>(viewer, 'get_platform_revenue_summary', { p_date_from: '2026-01-01', p_date_to: '2027-01-01' })).toHaveLength(1);
  });

  it('keeps the older platform admin flag check for the organisation list and inventory overview', async () => {
    const w = makeWorld();
    const b = w.business();
    await expect(w.rpc(null, 'list_platform_organizations')).rejects.toThrow('Authentication required');
    await expect(w.rpc(b.owner, 'list_platform_organizations')).rejects.toThrow('Permission denied: platform admin required');
    await expect(w.rpc(b.owner, 'get_platform_inventory_overview')).rejects.toThrow('Permission denied: platform admin required');
    const legacy = w.user('Legacy', { platformAdmin: true });
    expect(await w.rpc<R[]>(legacy, 'list_platform_organizations')).toHaveLength(1);
    // the legacy flag alone carries platform:view and platform:manage_businesses, not plans
    expect(await w.rpc<R[]>(legacy, 'list_product_businesses')).toHaveLength(1);
    await expect(w.rpc(legacy, 'upsert_product_plan', { p_product_key: 'trackoja', p_plan_key: 'x', p_name: 'X' })).rejects.toThrow('Permission denied: platform:manage_plans required');
  });
});

describe('products', () => {
  it('creates and updates a product, keeping settings and order when left out', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const made = await w.rpc<R>(root, 'upsert_platform_product', {
      p_key: '  tailor  ', p_name: 'Tailor', p_tagline: 'Sew', p_access_settings: { self_serve: true }, p_sort_order: 5,
    });
    expect(made).toMatchObject({ key: 'tailor', name: 'Tailor', status: 'active', visibility: 'public', access_settings: { self_serve: true }, sort_order: 5, features: [] });
    const again = await w.rpc<R>(root, 'upsert_platform_product', { p_key: 'tailor', p_name: 'Tailoring', p_status: 'internal', p_visibility: 'hidden', p_access_settings: null });
    expect(again).toMatchObject({ id: made.id, name: 'Tailoring', tagline: null, status: 'internal', visibility: 'hidden', access_settings: { self_serve: true }, sort_order: 5 });
    const logs = w.rows<R>("SELECT * FROM audit_logs WHERE action = 'PRODUCT_SAVED' AND resource_id = ?", made.id);
    expect(logs).toHaveLength(2);
    expect(JSON.parse(logs[1].details)).toEqual({ key: 'tailor', status: 'internal', visibility: 'hidden' });

    const list = await w.rpc<R[]>(root, 'list_platform_products');
    expect(list.map((p) => p.key)).toEqual(['trackoja', 'tailor']);
    const tj = list[0];
    expect(tj.plan_count).toBe(5);
    expect(tj.features.length).toBeGreaterThan(0);
    expect(tj.access_settings).toMatchObject({ trial_days: 14 });
  });

  it('checks the key, status and visibility', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    await expect(w.rpc(root, 'upsert_platform_product', { p_key: '  ', p_name: 'X' })).rejects.toThrow('Product key is required');
    await expect(w.rpc(root, 'upsert_platform_product', { p_key: 'x', p_name: 'X', p_status: 'gone' })).rejects.toThrow('Invalid product status: gone');
    await expect(w.rpc(root, 'upsert_platform_product', { p_key: 'x', p_name: 'X', p_visibility: 'secret' })).rejects.toThrow('Invalid product visibility: secret');
  });
});

describe('plans and plan versions', () => {
  it('creates a draft plan with a created revision and no versions', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const plan = await w.rpc<R>(root, 'upsert_product_plan', {
      p_product_key: 'trackoja', p_plan_key: 'growth', p_name: 'Growth', p_monthly_price: 30000, p_annual_price: 300000,
      p_user_limit: 8, p_features: [{ key: 'sales', label: 'Sales' }], p_note: 'new tier',
    });
    expect(plan).toMatchObject({ key: 'growth', status: 'active', is_default: false, is_public: true, published_at: null, billing_cycle: 'monthly', trial_days: 0, created_by: root });
    expect(versions(w, plan.id)).toHaveLength(0);
    const revs = await w.rpc<R[]>(root, 'list_plan_revisions', { p_plan_id: plan.id });
    expect(revs).toHaveLength(1);
    expect(revs[0]).toMatchObject({ change_type: 'created', previous_values: null, note: 'new tier', changed_by_email: expect.stringContaining('@') });
    expect(revs[0].new_values).toMatchObject({ name: 'Growth', monthly_price: 30000, user_limit: 8, features: [{ key: 'sales', label: 'Sales' }], billing_cycle: 'monthly' });
    expect(w.get<R>("SELECT * FROM audit_logs WHERE action = 'PLAN_CREATED'").resource_id).toBe(plan.id);
  });

  it('publishes a plan: versions for each priced cycle, a published revision and an audit row', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const plan = await w.rpc<R>(root, 'upsert_product_plan', {
      p_product_key: 'trackoja', p_plan_key: 'growth', p_name: 'Growth', p_monthly_price: 30000.5, p_annual_price: null, p_user_limit: 8, p_setup_fee: 1000,
    });
    const published = await w.rpc<R>(root, 'publish_product_plan', { p_product_key: ' trackoja ', p_plan_key: 'growth', p_note: 'go live' });
    expect(published.status).toBe('active');
    expect(published.published_at).not.toBeNull();
    expect(published.effective_from).not.toBeNull();
    const vs = versions(w, plan.id);
    expect(vs).toHaveLength(1); // no annual price, no annual version
    expect(vs[0]).toMatchObject({ billing_cycle: 'monthly', version: 1, amount_minor: 3000050, setup_fee_minor: 100000, currency: 'NGN', display_name: 'Growth', created_by: root });
    expect(JSON.parse(vs[0].limits)).toEqual({ users: 8, stores: null });
    expect(JSON.parse(vs[0].activation_policy)).toMatchObject({ trial_days: 14 });
    const revs = await w.rpc<R[]>(root, 'list_plan_revisions', { p_plan_id: plan.id });
    expect(revs[0]).toMatchObject({ change_type: 'published', note: 'go live' });
    expect(revs[0].previous_values).toMatchObject({ status: 'active', is_public: true, published_at: null });
    expect(revs[0].new_values.is_public).toBe(true);
    const log = w.get<R>("SELECT * FROM audit_logs WHERE action = 'PLAN_PUBLISHED'");
    expect(log.org_id).toBeNull();
    expect(log.resource_name).toBe('trackoja/growth');
    expect(JSON.parse(log.details)).toMatchObject({ product_key: 'trackoja', plan_key: 'growth', plan_name: 'Growth', note: 'go live', already_published: false });
    expect(JSON.parse(log.changes).new.status).toBe('active');

    // publishing again keeps the first published_at and adds no version
    const again = await w.rpc<R>(root, 'publish_product_plan', { p_product_key: 'trackoja', p_plan_key: 'growth' });
    expect(again.published_at).toBe(published.published_at);
    expect(versions(w, plan.id)).toHaveLength(1);
    const second = w.rows<R>("SELECT details FROM audit_logs WHERE action = 'PLAN_PUBLISHED'");
    expect(JSON.parse(second[1].details).already_published).toBe(true);
  });

  it('editing a published plan retires the changed version and writes the next one', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const before = currentVersion(w, STANDARD_PLAN, 'monthly');
    // same terms: nothing new
    await w.rpc(root, 'upsert_product_plan', {
      p_product_key: 'trackoja', p_plan_key: 'standard', p_name: 'Standard', p_description: 'For a single shop getting its sales, stock, and customers into one place.',
      p_monthly_price: 22500, p_annual_price: 225000, p_user_limit: 5, p_sort_order: 2,
    });
    expect(currentVersion(w, STANDARD_PLAN, 'monthly').id).toBe(before.id);
    // a new monthly price: monthly moves to version 2, annual stays
    const edited = await w.rpc<R>(root, 'upsert_product_plan', {
      p_product_key: 'trackoja', p_plan_key: 'standard', p_name: 'Standard', p_description: 'For a single shop getting its sales, stock, and customers into one place.',
      p_monthly_price: 25000, p_annual_price: 225000, p_user_limit: 5, p_note: 'price rise',
    });
    expect(edited.published_at).not.toBeNull(); // publication state kept
    expect(edited.sort_order).toBe(2); // kept when left out
    const now = currentVersion(w, STANDARD_PLAN, 'monthly');
    expect(now).toMatchObject({ version: 2, amount_minor: 2500000 });
    const old = w.get<R>('SELECT * FROM product_plan_versions WHERE id = ?', before.id);
    expect(old.status).toBe('retired');
    expect(old.effective_until).not.toBeNull();
    expect(currentVersion(w, STANDARD_PLAN, 'annual').version).toBe(1);
    const revs = await w.rpc<R[]>(root, 'list_plan_revisions', { p_plan_id: STANDARD_PLAN, p_limit: 1 });
    expect(revs).toHaveLength(1);
    expect(revs[0]).toMatchObject({ change_type: 'updated', note: 'price rise' });
    expect(revs[0].previous_values.monthly_price).toBe(22500);
    expect(revs[0].new_values.monthly_price).toBe(25000);
  });

  it('a default plan takes the default from the others', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    await w.rpc(root, 'upsert_product_plan', { p_product_key: 'trackoja', p_plan_key: 'growth', p_name: 'Growth', p_is_default: true });
    const defaults = w.rows<R>("SELECT key FROM product_plans WHERE product_id = ? AND is_default = 1", TRACKOJA);
    expect(defaults.map((d) => d.key)).toEqual(['growth']);
  });

  it('checks every plan field with the Postgres messages', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const base = { p_product_key: 'trackoja', p_plan_key: 'x', p_name: 'X' };
    const cases: [R, string][] = [
      [{ p_status: 'gone' }, 'Invalid plan status: gone'],
      [{ p_monthly_price: -1 }, 'Monthly price cannot be negative'],
      [{ p_annual_price: -1 }, 'Annual price cannot be negative'],
      [{ p_user_limit: 0 }, 'User limit must be positive, -1 for unlimited, or NULL for custom'],
      [{ p_setup_fee: -5 }, 'Setup fee cannot be negative'],
      [{ p_trial_days: -1 }, 'Trial days cannot be negative'],
      [{ p_store_limit: -2 }, 'Store limit must be positive, -1 for unlimited, or NULL for custom'],
      [{ p_billing_cycle: 'weekly' }, 'Invalid billing cycle: weekly'],
      [{ p_product_key: 'nope' }, 'Unknown product: nope'],
    ];
    for (const [extra, msg] of cases) await expect(w.rpc(root, 'upsert_product_plan', { ...base, ...extra })).rejects.toThrow(msg);
    // the cycle is trimmed and lower-cased; an empty one means monthly
    expect((await w.rpc<R>(root, 'upsert_product_plan', { ...base, p_billing_cycle: ' Annual ' })).billing_cycle).toBe('annual');
    expect((await w.rpc<R>(root, 'upsert_product_plan', { ...base, p_plan_key: 'y', p_billing_cycle: '' })).billing_cycle).toBe('monthly');
    expect((await w.rpc<R>(root, 'upsert_product_plan', { ...base, p_plan_key: 'z', p_user_limit: -1, p_store_limit: -1 })).user_limit).toBe(-1);
  });

  it('publish checks the product, the plan and the effective date', async () => {
    const w = makeWorld({ now: Date.parse('2026-12-06T10:00:00.000Z') });
    const root = superAdmin(w);
    await expect(w.rpc(root, 'publish_product_plan', { p_product_key: null, p_plan_key: 'x' })).rejects.toThrow('Unknown product: (none)');
    await expect(w.rpc(root, 'publish_product_plan', { p_product_key: 'nope', p_plan_key: 'x' })).rejects.toThrow('Unknown product: nope');
    await expect(w.rpc(root, 'publish_product_plan', { p_product_key: 'trackoja', p_plan_key: 'x' })).rejects.toThrow('Unknown plan x for product trackoja');
    await expect(w.rpc(root, 'publish_product_plan', { p_product_key: 'trackoja', p_plan_key: 'custom', p_effective_from: '2026-12-05T23:59:00Z' }))
      .rejects.toThrow('The effective date cannot be in the past');
    // earlier the same day is a correction, not backdating
    const ok = await w.rpc<R>(root, 'publish_product_plan', { p_product_key: 'trackoja', p_plan_key: 'custom', p_effective_from: '2026-12-06T08:00:00Z' });
    expect(ok.effective_from).toBe('2026-12-06T08:00:00.000Z');
    // custom has no prices, so no versions
    expect(versions(w, ok.id)).toHaveLength(0);
  });

  it('lists plans for one product with subscriber counts', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = w.business();
    w.run('UPDATE organization_products SET plan_id = ? WHERE org_id = ?', STANDARD_PLAN, b.org);
    const plans = await w.rpc<R[]>(root, 'list_product_plans', { p_product_key: 'trackoja' });
    expect(plans.map((p) => p.key)).toEqual(['starter', 'standard', 'premium', 'custom', 'premium_90k']);
    const standard = plans.find((p) => p.key === 'standard')!;
    expect(standard).toMatchObject({ product_key: 'trackoja', product_name: 'TrackOja', monthly_price: 22500, is_public: true, is_default: false, subscriber_count: 1 });
    expect(Array.isArray(standard.features)).toBe(true);
    expect(await w.rpc<R[]>(root, 'list_product_plans', { p_product_key: 'none' })).toEqual([]);
  });
});

describe('plan version triggers', () => {
  it('refuses deleting a plan version and any change but retirement', () => {
    const w = makeWorld();
    const v = currentVersion(w, STANDARD_PLAN, 'monthly');
    // with nobody acting (copying data over) the guard stays out of the way
    w.run('UPDATE product_plan_versions SET trial_days = 0 WHERE id = ?', v.id);
    // someone acting, as every named call is
    w.run("INSERT INTO _ctx (k, v) VALUES ('uid', 'someone')");
    expect(() => w.run('DELETE FROM product_plan_versions WHERE id = ?', v.id)).toThrow('Plan versions are immutable and cannot be deleted');
    expect(() => w.run('UPDATE product_plan_versions SET amount_minor = 1 WHERE id = ?', v.id)).toThrow('Plan versions are immutable; publish a new version');
    expect(() => w.run("UPDATE product_plan_versions SET status = 'retired' WHERE id = ?", v.id)).toThrow('Plan versions are immutable; publish a new version');
    expect(() => w.run("UPDATE product_plan_versions SET status = 'retired', effective_until = '2027-01-01T00:00:00.000Z', amount_minor = 1 WHERE id = ?", v.id))
      .toThrow('Plan versions are immutable; publish a new version');
    w.run("UPDATE product_plan_versions SET status = 'retired', effective_until = '2027-01-01T00:00:00.000Z' WHERE id = ?", v.id);
    expect(w.get<R>('SELECT status FROM product_plan_versions WHERE id = ?', v.id).status).toBe('retired');
    w.run('DELETE FROM _ctx');
  });

  it('an unpublished, private or inactive plan gets no versions', () => {
    const w = makeWorld();
    const id = w.id('plan');
    w.run("INSERT INTO product_plans (id, product_id, key, name, monthly_price, status, is_public, published_at) VALUES (?, ?, 'p1', 'P1', 100, 'active', 0, '2026-01-01T00:00:00.000Z')", id, TRACKOJA);
    expect(versions(w, id)).toHaveLength(0);
    w.run("UPDATE product_plans SET is_public = 1, status = 'draft' WHERE id = ?", id);
    expect(versions(w, id)).toHaveLength(0);
    w.run("UPDATE product_plans SET status = 'active' WHERE id = ?", id);
    expect(versions(w, id).map((v) => [v.billing_cycle, v.amount_minor])).toEqual([['monthly', 10000]]);
  });
});

describe('businesses', () => {
  it('lists organisations with owner, plan and store count', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = w.business('Ada Stores');
    w.run("INSERT INTO subscriptions (org_id, plan_id, status) VALUES (?, ?, 'active')", b.org, LEGACY_STARTER);
    const [org] = await w.rpc<R[]>(root, 'list_platform_organizations');
    expect(org).toMatchObject({ org_id: b.org, name: 'Ada Stores', plan_name: 'Starter', subscription_status: 'active', store_count: 1, business_category: 'general_retail', billing_status: 'active' });
    expect(org.owner_email).toContain('@shop.test');
  });

  it('gets one business with products, stores, staff, seats, payments, notes and adjustments', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = w.business();
    w.staff(b.store, 'cashier');
    w.run("UPDATE users SET first_name = 'Ada', last_name = 'Obi' WHERE id = ?", b.owner);
    w.run("INSERT INTO subscription_transactions (org_id, plan_id, created_by, reference, amount, currency, status) VALUES (?, ?, ?, 'ref-1', 5000, 'NGN', 'success')", b.org, LEGACY_STARTER, b.owner);
    const out = await w.rpc<R>(root, 'get_platform_business', { p_org_id: b.org });
    expect(out.organization).toMatchObject({ id: b.org, owner_name: 'Ada Obi', is_sandbox: false, business_category: 'general_retail', billing_email: null });
    expect(out.products).toHaveLength(1);
    expect(out.products[0]).toMatchObject({ product_key: 'trackoja', status: 'active', source: 'manual', is_sandbox: false });
    expect(out.stores).toHaveLength(1);
    expect(out.staff.map((s: R) => s.role).sort()).toEqual(['cashier', 'owner']);
    expect(out.seat_used).toBe(2);
    expect(out.payments).toEqual([expect.objectContaining({ reference: 'ref-1', amount: 5000, is_sandbox: false })]);
    expect(out.support_notes).toEqual([]);
    expect(out.adjustments).toEqual([]);
    const none = await w.rpc<R>(root, 'get_platform_business', { p_org_id: 'nope' });
    expect(none).toMatchObject({ organization: null, products: [], stores: [], seat_used: 0 });
  });

  it('lists product businesses with filters, search and paging', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const a1 = w.business('Ada Stores');
    w.business('Bola Mart', 'Bola');
    expect(await w.rpc<R[]>(root, 'list_product_businesses')).toHaveLength(2);
    const found = await w.rpc<R[]>(root, 'list_product_businesses', { p_search: 'ADA' });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ org_id: a1.org, product_key: 'trackoja', entitlement_status: 'active', seat_used: 1, store_count: 1, is_sandbox: false });
    expect(await w.rpc<R[]>(root, 'list_product_businesses', { p_status: 'trialing' })).toHaveLength(0);
    expect(await w.rpc<R[]>(root, 'list_product_businesses', { p_product_key: 'other' })).toHaveLength(0);
    expect(await w.rpc<R[]>(root, 'list_product_businesses', { p_limit: 1, p_offset: 1 })).toHaveLength(1);
  });

  it('totals inventory across every business', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = w.business();
    w.product(b.store, b.owner, { stock: 10, cost: 100, price: 150 });
    w.product(b.store, b.owner, { stock: 5, cost: 10, price: 20, trackInventory: false });
    const [row] = await w.rpc<R[]>(root, 'get_platform_inventory_overview');
    expect(row).toEqual({ total_products: 2, total_staff: 1, inventory_value_cost: 1000, inventory_value_retail: 1500 });
  });
});

describe('revenue', () => {
  it('sums live payments in the range, by status and by legacy plan', async () => {
    const w = makeWorld();
    const root = adminWith(w, 'platform:view');
    const b = w.business();
    const pay = (ref: string, amount: number, status: string, at: string, sandbox = 0) =>
      w.run('INSERT INTO subscription_transactions (org_id, plan_id, created_by, reference, amount, currency, status, created_at, is_sandbox) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        b.org, LEGACY_STARTER, b.owner, ref, amount, 'NGN', status, at, sandbox);
    pay('a', 5000, 'success', '2026-11-02T10:00:00.000Z');
    pay('b', 7000, 'success', '2026-11-03T10:00:00.000Z');
    pay('c', 9000, 'failed', '2026-11-04T10:00:00.000Z');
    pay('d', 1000, 'success', '2026-11-05T10:00:00.000Z', 1); // sandbox: never counted
    pay('e', 1000, 'success', '2026-12-01T00:00:00.000Z'); // the end is exclusive
    const range = { p_date_from: '2026-11-01T00:00:00Z', p_date_to: '2026-12-01T00:00:00Z' };
    expect(await w.rpc(root, 'get_platform_revenue_summary', range)).toEqual([{ total_revenue: 12000, transaction_count: 3, successful_count: 2, failed_count: 1 }]);
    expect(await w.rpc(root, 'get_platform_revenue_by_plan', range)).toEqual([{ plan_id: LEGACY_STARTER, plan_name: 'Starter', revenue: 12000, transaction_count: 2 }]);
    expect(await w.rpc(root, 'get_platform_revenue_summary', { p_date_from: null, p_date_to: null })).toEqual([{ total_revenue: 0, transaction_count: 0, successful_count: 0, failed_count: 0 }]);
  });
});

describe('commercial transactions', () => {
  function seed(w: World) {
    const b = w.business('Ada Stores');
    const v = currentVersion(w, STANDARD_PLAN, 'monthly');
    const id = w.id('txn');
    w.run(`INSERT INTO subscription_transactions (id, org_id, plan_id, created_by, reference, amount, currency, status, product_id, plan_version_id, billing_cycle, amount_minor,
        payment_mode, environment, is_test_data, settled_by, verified_at, paid_at, created_at, updated_at, verification_data, gateway_reference)
      VALUES (?, ?, ?, ?, 'TOJ-1', 22500, 'NGN', 'success', ?, ?, 'monthly', 2250000, 'live', 'production', 0, 'webhook',
        '2026-11-02T10:05:00.000Z', '2026-11-02T10:04:00.000Z', '2026-11-02T10:00:00.000Z', '2026-11-02T10:01:00.000Z', '{"status":"success"}', 'GW-9')`,
    id, b.org, LEGACY_STARTER, b.owner, TRACKOJA, v.id);
    w.run("INSERT INTO webhook_events (provider, event, reference, signature_valid, outcome, detail, received_at) VALUES ('paystack', 'charge.success', 'TOJ-1', 0, 'ignored', 'bad sig', '2026-11-02T10:06:00.000Z')");
    w.run("INSERT INTO audit_logs (action, resource_type, resource_id, created_at) VALUES ('PAYMENT_SUCCESS', 'subscription_transaction', ?, '2026-11-02T10:07:00.000Z')", id);
    w.run("INSERT INTO subscription_transactions (org_id, plan_id, created_by, reference, amount, currency, status, created_at, failure_reason) VALUES (?, ?, ?, 'TOJ-2', 5000, 'NGN', 'failed', '2026-11-03T10:00:00.000Z', 'Card declined')", b.org, LEGACY_STARTER, b.owner);
    return { b, id, v };
  }

  it('lists transactions newest first with filters and search', async () => {
    const w = makeWorld();
    const root = adminWith(w, 'platform:view_payments');
    const { b, v } = seed(w);
    const rows = await w.rpc<R[]>(root, 'list_platform_commercial_transactions');
    expect(rows.map((r) => r.reference)).toEqual(['TOJ-2', 'TOJ-1']);
    const one = rows[1];
    expect(one).toMatchObject({
      org_id: b.org, business_name: 'Ada Stores', business_is_sandbox: false, product_name: 'TrackOja', plan_name: 'Standard', plan_key: 'standard',
      plan_version: 1, plan_version_id: v.id, amount_minor: 2250000, is_test_data: false, audit_event_count: 1, webhook_event_count: 1,
      entitlement_status: 'active',
    });
    // no product or plan version on an old payment: still TrackOja, with the legacy plan name
    expect(rows[0]).toMatchObject({ product_name: 'TrackOja', plan_name: 'Starter', plan_key: null, payment_mode: null });
    expect((await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_status: 'failed' })).map((r) => r.reference)).toEqual(['TOJ-2']);
    expect((await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_status: 'all', p_payment_mode: 'uninitialized' })).map((r) => r.reference)).toEqual(['TOJ-2']);
    expect((await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_environment: 'production' })).map((r) => r.reference)).toEqual(['TOJ-1']);
    expect((await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_search: ' gw-9 ' })).map((r) => r.reference)).toEqual(['TOJ-1']);
    expect((await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_from: '2026-11-03T00:00:00Z' })).map((r) => r.reference)).toEqual(['TOJ-2']);
    expect((await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_test_only: true }))).toHaveLength(0);
    expect((await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_limit: 0 }))).toHaveLength(1);
  });

  it('gets one transaction with its timeline and the refund stated as unavailable', async () => {
    const w = makeWorld();
    const root = adminWith(w, 'platform:view_payments');
    const { b, v } = seed(w);
    const d = await w.rpc<R>(root, 'get_platform_commercial_transaction', { p_reference: 'TOJ-1' });
    expect(d).toMatchObject({
      reference: 'TOJ-1', status: 'success', amountMinor: 2250000, amount: 22500, isTestData: false, settledBy: 'webhook',
      verificationData: { status: 'success' }, business: { id: b.org, name: 'Ada Stores', isSandbox: false, billingStatus: 'active' },
      product: { id: TRACKOJA, key: 'trackoja', name: 'TrackOja' },
      plan: { versionId: v.id, planKey: 'standard', version: 1, amountMinor: 2250000, billingCycle: 'monthly' },
      legacyPlanName: 'Starter', invoice: null, receipt: null, subscriptionEffect: null,
      refund: { state: 'not_implemented', refundable: false },
    });
    expect(d.timeline.map((e: R) => e.kind)).toEqual(['checkout_opened', 'initialized', 'verified', 'paid', 'webhook', 'audit']);
    expect(d.timeline[1].label).toBe('Initialized against the gateway in live mode');
    expect(d.timeline[2].label).toBe('Settlement verified (webhook)');
    expect(d.timeline[4]).toMatchObject({ label: 'Webhook charge.success: ignored (signature INVALID)', detail: 'bad sig' });
    expect(d.timeline[5]).toMatchObject({ label: 'PAYMENT_SUCCESS', detail: 'subscription_transaction' });
    const failed = await w.rpc<R>(root, 'get_platform_commercial_transaction', { p_reference: 'TOJ-2' });
    expect(failed.timeline.map((e: R) => [e.kind, e.label])).toEqual([['checkout_opened', 'Checkout opened'], ['failed', 'Card declined']]);
    await expect(w.rpc(root, 'get_platform_commercial_transaction', { p_reference: 'nope' })).rejects.toThrow('Transaction not found for reference nope');
  });

  it('includes the invoice with its lines, the receipt and the subscription it moved', async () => {
    const w = makeWorld();
    const root = adminWith(w, 'platform:view_payments');
    const { b, id, v } = seed(w);
    w.run("INSERT INTO subscriptions (org_id, plan_id, status, current_period_start, current_period_end, cancel_at_period_end) VALUES (?, ?, 'active', '2026-11-02T10:05:00.000Z', '2026-12-02T10:05:00.000Z', 0)", b.org, LEGACY_STARTER);
    const inv = w.id('inv');
    w.run("INSERT INTO billing_invoices (id, invoice_number, org_id, product_id, plan_version_id, transaction_id, currency, subtotal_minor, total_minor, status, issued_at, paid_at) VALUES (?, 'INV-1', ?, ?, ?, ?, 'NGN', 2250000, 2250000, 'paid', '2026-11-02T10:05:00.000Z', '2026-11-02T10:05:00.000Z')", inv, b.org, TRACKOJA, v.id, id);
    w.run("INSERT INTO billing_invoice_lines (invoice_id, line_type, description, unit_amount_minor, total_amount_minor) VALUES (?, 'subscription', 'Standard - monthly', 2250000, 2250000)", inv);
    w.run("INSERT INTO billing_receipts (receipt_number, invoice_id, transaction_id, org_id, amount_minor, currency, payment_mode, paid_at) VALUES ('RCT-1', ?, ?, ?, 2250000, 'NGN', 'live', '2026-11-02T10:05:00.000Z')", inv, id, b.org);
    const d = await w.rpc<R>(root, 'get_platform_commercial_transaction', { p_reference: 'TOJ-1' });
    expect(d.invoice).toMatchObject({ number: 'INV-1', status: 'paid', totalMinor: 2250000, isTestData: false, lines: [{ type: 'subscription', description: 'Standard - monthly', unitAmountMinor: 2250000, totalAmountMinor: 2250000 }] });
    expect(d.receipt).toMatchObject({ number: 'RCT-1', amountMinor: 2250000, paymentMode: 'live', isTestData: false });
    expect(d.subscriptionEffect).toMatchObject({ status: 'active', cancelAtPeriodEnd: false, entitlementStatus: 'active', currentPeriodEnd: '2026-12-02T10:05:00.000Z' });
    const [row] = await w.rpc<R[]>(root, 'list_platform_commercial_transactions', { p_search: 'rct-1' });
    expect(row).toMatchObject({ reference: 'TOJ-1', invoice_number: 'INV-1', receipt_number: 'RCT-1', subscription_status: 'active' });
  });
});

describe('subscription adjustments', () => {
  const adjust = (w: World, u: string, args: R) => w.rpc<R>(u, 'record_subscription_adjustment', { p_reason: 'Customer called in', ...args });

  it('checks the business, reason, type and the values each type needs', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = w.business();
    const cases: [R, string][] = [
      [{ p_org_id: null, p_adjustment_type: 'suspend' }, 'A business is required'],
      [{ p_org_id: b.org, p_adjustment_type: 'suspend', p_reason: ' abc ' }, 'A reason of at least 5 characters is required for every subscription adjustment'],
      [{ p_org_id: b.org, p_adjustment_type: 'refund' }, 'Unsupported adjustment type: refund'],
      [{ p_org_id: 'nope', p_adjustment_type: 'suspend' }, 'Unknown business: nope'],
      [{ p_org_id: b.org, p_adjustment_type: 'suspend', p_product_key: 'other' }, 'Unknown product: other'],
      [{ p_org_id: b.org, p_adjustment_type: 'change_plan', p_new_plan_key: 'gold' }, 'Unknown plan gold for product trackoja'],
      [{ p_org_id: b.org, p_adjustment_type: 'change_plan' }, 'A new plan key is required for a change_plan adjustment'],
      [{ p_org_id: b.org, p_adjustment_type: 'extend_expiry' }, 'A new expiry date is required for a extend_expiry adjustment'],
      [{ p_org_id: b.org, p_adjustment_type: 'manual_activation' }, 'An expiry date is required for a manual activation'],
      [{ p_org_id: b.org, p_adjustment_type: 'seat_change', p_new_user_limit: 0 }, 'A seat limit of -1 (unlimited) or a positive number is required for a seat change'],
      [{ p_org_id: b.org, p_adjustment_type: 'manual_price' }, 'A plan key or a seat limit is required to record a manual price change'],
    ];
    for (const [args, msg] of cases) await expect(adjust(w, root, args)).rejects.toThrow(msg);

    // a plan from another product
    await w.rpc(root, 'upsert_platform_product', { p_key: 'tailor', p_name: 'Tailor' });
    await w.rpc(root, 'upsert_product_plan', { p_product_key: 'tailor', p_plan_key: 'gold', p_name: 'Gold' });
    await expect(adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'change_plan', p_new_plan_key: 'gold' }))
      .rejects.toThrow('Plan gold belongs to a different product and cannot be applied to trackoja');
    // no subscription to that product yet
    await expect(adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'suspend', p_product_key: 'tailor' }))
      .rejects.toThrow('This business has no subscription to tailor to adjust');
    // two products: the key is required
    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'manual_activation', p_product_key: 'tailor', p_new_expires_at: '2027-06-01T00:00:00Z' });
    await expect(adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'suspend' }))
      .rejects.toThrow('This business subscribes to more than one product; a product key is required');
    // none at all
    const empty = w.business('Empty');
    w.run('DELETE FROM organization_products WHERE org_id = ?', empty.org);
    await expect(adjust(w, root, { p_org_id: empty.org, p_adjustment_type: 'suspend' }))
      .rejects.toThrow('This business has no product subscription yet; supply a product key to record a manual activation');
  });

  it('extends expiry: later only, writes the adjustment, a support note and an audit row', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = w.business();
    w.run("UPDATE organization_products SET expires_at = '2027-01-01T00:00:00.000Z', status = 'expired' WHERE org_id = ?", b.org);
    await expect(adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'extend_expiry', p_new_expires_at: '2026-12-31T00:00:00Z' }))
      .rejects.toThrow('The new expiry (2026-12-31 00:00:00+00) must be later than the current expiry (2027-01-01 00:00:00+00)');
    const adj = await adjust(w, root, { p_org_id: b.org, p_adjustment_type: ' Extend_Expiry ', p_new_expires_at: '2027-03-01T00:00:00Z' });
    expect(adj).toMatchObject({ org_id: b.org, product_id: TRACKOJA, adjustment_type: 'extend_expiry', reason: 'Customer called in', performed_by: root, is_sandbox: false });
    expect(adj.previous_values).toMatchObject({ status: 'expired', expires_at: '2027-01-01T00:00:00.000Z', source: 'manual', plan_key: null });
    expect(adj.new_values).toMatchObject({ status: 'active', expires_at: '2027-03-01T00:00:00.000Z' });
    const note = w.get<R>('SELECT * FROM platform_support_notes WHERE org_id = ?', b.org);
    expect(note).toMatchObject({ note_type: 'pricing_change', body: 'Subscription adjustment (extend_expiry): Customer called in', admin_user_id: root });
    expect(JSON.parse(note.metadata)).toEqual({ subscription_adjustment_id: adj.id, adjustment_type: 'extend_expiry' });
    const log = w.get<R>("SELECT * FROM audit_logs WHERE action = 'SUBSCRIPTION_ADJUSTED'");
    expect(log).toMatchObject({ org_id: b.org, resource_type: 'organization_product', resource_name: 'trackoja', resource_id: adj.organization_product_id });
    expect(JSON.parse(log.changes)).toEqual({ previous: adj.previous_values, new: adj.new_values });
    expect(JSON.parse(log.details)).toEqual({ adjustment_id: adj.id, adjustment_type: 'extend_expiry', reason: 'Customer called in', is_sandbox: false });

    const listed = await w.rpc<R[]>(root, 'list_subscription_adjustments', { p_org_id: b.org });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: adj.id, org_name: 'Ada Stores', performed_by_email: expect.stringContaining('@'), is_sandbox: false });
    expect(listed[0].new_values.status).toBe('active');
    const biz = await w.rpc<R>(root, 'get_platform_business', { p_org_id: b.org });
    expect(biz.adjustments).toHaveLength(1);
    expect(biz.support_notes[0].note_type).toBe('pricing_change');
  });

  it('changes plan, prices and seats; suspends, reinstates, cancels and reactivates', async () => {
    const w = makeWorld({ now: Date.parse('2026-12-06T10:00:00.000Z') });
    const root = superAdmin(w);
    const b = w.business();
    const op = () => w.get<R>('SELECT * FROM organization_products WHERE org_id = ?', b.org);

    const changed = await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'upgrade', p_new_plan_key: 'standard' });
    expect(op()).toMatchObject({ plan_id: STANDARD_PLAN, agreed_monthly_price: 22500, agreed_annual_price: 225000, agreed_user_limit: 5, status: 'active' });
    expect(changed.new_values).toMatchObject({ plan_key: 'standard', agreed_user_limit: 5 });

    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'seat_change', p_new_user_limit: -1 });
    expect(op().agreed_user_limit).toBe(-1);
    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'manual_price', p_new_user_limit: 3 });
    expect(op()).toMatchObject({ agreed_user_limit: 3, plan_id: STANDARD_PLAN, agreed_monthly_price: 22500 });

    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'suspend' });
    expect(op().status).toBe('suspended');
    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'reinstate' });
    expect(op()).toMatchObject({ status: 'active', cancelled_at: null });
    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'cancel' });
    expect(op()).toMatchObject({ status: 'cancelled', cancelled_at: '2026-12-06T10:00:00.000Z' });

    w.run("UPDATE organization_products SET expires_at = '2026-12-01T00:00:00.000Z' WHERE org_id = ?", b.org);
    await expect(adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'reactivate' })).rejects.toThrow('A new expiry date is required to reactivate an expired subscription');
    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'reactivate', p_new_expires_at: '2027-12-01T00:00:00Z' });
    expect(op()).toMatchObject({ status: 'active', cancelled_at: null, expires_at: '2027-12-01T00:00:00.000Z' });

    await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'shorten_expiry', p_new_expires_at: '2026-12-05T00:00:00Z' });
    expect(op()).toMatchObject({ status: 'expired', expires_at: '2026-12-05T00:00:00.000Z' });

    const notes = w.rows<R>('SELECT note_type FROM platform_support_notes WHERE org_id = ? ORDER BY rowid', b.org).map((n) => n.note_type);
    expect(notes).toEqual(['pricing_change', 'pricing_change', 'pricing_change', 'suspension', 'reinstatement', 'support_action', 'reinstatement', 'pricing_change']);
    expect(await w.rpc<R[]>(root, 'list_subscription_adjustments', { p_limit: 2 })).toHaveLength(2);
  });

  it('manual activation creates an entitlement the business never held', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = w.business();
    w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', b.org);
    await w.rpc(root, 'upsert_platform_product', { p_key: 'tailor', p_name: 'Tailor' });
    await w.rpc(root, 'upsert_product_plan', { p_product_key: 'tailor', p_plan_key: 'gold', p_name: 'Gold', p_monthly_price: 900, p_user_limit: 4 });
    const adj = await adjust(w, root, { p_org_id: b.org, p_adjustment_type: 'manual_activation', p_product_key: 'tailor', p_new_plan_key: 'gold', p_new_expires_at: '2027-06-01T00:00:00Z' });
    expect(adj.previous_values).toEqual({ existed: false });
    expect(adj.is_sandbox).toBe(true);
    const ent = w.get<R>('SELECT * FROM organization_products WHERE id = ?', adj.organization_product_id);
    expect(ent).toMatchObject({ status: 'active', source: 'manual', agreed_monthly_price: 900, agreed_user_limit: 4, is_sandbox: 1, expires_at: '2027-06-01T00:00:00.000Z' });
    expect(JSON.parse(ent.metadata)).toEqual({ recorded_by_adjustment_type: 'manual_activation', reason: 'Customer called in' });
    expect(w.get<R>('SELECT note_type FROM platform_support_notes WHERE org_id = ?', b.org).note_type).toBe('manual_activation');
  });
});

describe('extend_product_trial', () => {
  function trialBusiness(w: World) {
    const b = w.business();
    w.run("UPDATE organization_products SET status = 'trialing', source = 'trial', trial_started_at = '2026-11-20T00:00:00.000Z', trial_ends_at = '2026-12-04T00:00:00.000Z', expires_at = '2026-12-04T00:00:00.000Z' WHERE org_id = ?", b.org);
    w.run("UPDATE organizations SET billing_status = 'trial', trial_ends_at = '2026-12-04T00:00:00.000Z' WHERE id = ?", b.org);
    w.run("INSERT INTO subscriptions (org_id, plan_id, status, trial_end, current_period_end) VALUES (?, ?, 'trialing', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z')", b.org, LEGACY_STARTER);
    const ent = w.get<{ id: string }>('SELECT id FROM organization_products WHERE org_id = ?', b.org).id;
    return { ...b, ent };
  }

  it('extends from now when the trial has ended, and moves the business and subscription with it', async () => {
    const w = makeWorld({ now: Date.parse('2026-12-06T10:00:00.000Z') });
    const root = superAdmin(w);
    const b = trialBusiness(w);
    w.run("UPDATE organization_products SET status = 'expired' WHERE id = ?", b.ent);
    expect(await w.rpc(root, 'extend_product_trial', { p_entitlement_id: b.ent, p_days: 7, p_reason: '  Asked for more time  ' })).toBeNull();
    const end = '2026-12-13T10:00:00.000Z';
    expect(w.get<R>('SELECT status, trial_ends_at, expires_at FROM organization_products WHERE id = ?', b.ent)).toEqual({ status: 'trialing', trial_ends_at: end, expires_at: end });
    expect(w.get<R>('SELECT trial_ends_at FROM organizations WHERE id = ?', b.org).trial_ends_at).toBe(end);
    expect(w.get<R>('SELECT trial_end, current_period_end FROM subscriptions WHERE org_id = ?', b.org)).toEqual({ trial_end: end, current_period_end: end });
    const log = w.get<R>("SELECT * FROM audit_logs WHERE action = 'PRODUCT_TRIAL_EXTENDED'");
    expect(log).toMatchObject({ org_id: b.org, resource_id: b.ent, actor_id: root });
    expect(JSON.parse(log.changes)).toEqual({ previous_end: '2026-12-04T00:00:00.000Z', new_end: end });
    expect(JSON.parse(log.details)).toEqual({ reason: 'Asked for more time' });
  });

  it('extends from the current end when it is still ahead', async () => {
    const w = makeWorld({ now: Date.parse('2026-12-01T10:00:00.000Z') });
    const root = superAdmin(w);
    const b = trialBusiness(w);
    await w.rpc(root, 'extend_product_trial', { p_entitlement_id: b.ent, p_days: 3, p_reason: 'Waiting on a transfer' });
    expect(w.get<R>('SELECT trial_ends_at FROM organization_products WHERE id = ?', b.ent).trial_ends_at).toBe('2026-12-07T00:00:00.000Z');
  });

  it('refuses bad input and anything that is not a trial', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const b = trialBusiness(w);
    const msg = 'Provide 1–365 days and a reason of at least 10 characters';
    await expect(w.rpc(root, 'extend_product_trial', { p_entitlement_id: b.ent, p_days: 0, p_reason: 'long enough reason' })).rejects.toThrow(msg);
    await expect(w.rpc(root, 'extend_product_trial', { p_entitlement_id: b.ent, p_days: 366, p_reason: 'long enough reason' })).rejects.toThrow(msg);
    await expect(w.rpc(root, 'extend_product_trial', { p_entitlement_id: b.ent, p_days: 5, p_reason: ' short ' })).rejects.toThrow(msg);
    await expect(w.rpc(root, 'extend_product_trial', { p_entitlement_id: 'nope', p_days: 5, p_reason: 'long enough reason' })).rejects.toThrow('Only a trial can be extended');
    w.run("UPDATE organization_products SET status = 'active' WHERE id = ?", b.ent);
    await expect(w.rpc(root, 'extend_product_trial', { p_entitlement_id: b.ent, p_days: 5, p_reason: 'long enough reason' })).rejects.toThrow('Only a trial can be extended');
  });
});

describe('activation keys', () => {
  it('issues a key: returns the code once and stores only its hash', async () => {
    const w = makeWorld({ now: Date.parse('2026-12-06T10:00:00.000Z') });
    const root = superAdmin(w);
    const b = w.business();
    const key = await w.rpc<R>(root, 'issue_activation_key', { p_product_key: ' trackoja ', p_plan_key: 'standard', p_org_id: b.org, p_valid_days: 30, p_payment_reference: 'BANK-1' });
    expect(key.key_code).toMatch(/^TOJA-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(key).toMatchObject({
      status: 'issued', plan_id: STANDARD_PLAN, org_id: b.org, user_limit: 5, currency: 'NGN', payment_reference: 'BANK-1', issued_by: root, is_sandbox: false,
      valid_from: '2026-12-06T10:00:00.000Z', valid_until: '2027-01-05T10:00:00.000Z',
    });
    const stored = w.get<R>('SELECT * FROM activation_keys WHERE id = ?', key.id);
    expect(stored.key_code).toBe(await activationKeyHash(key.key_code));
    expect(stored.key_code).not.toContain(key.key_code.slice(5, 9));
    expect(await activationKeyHash(` ${key.key_code.toLowerCase()} `)).toBe(stored.key_code);
    expect(JSON.parse(stored.metadata)).toEqual({ issued_product_key: 'trackoja', issued_plan_key: 'standard', key_last4: key.key_code.slice(-4) });
    // the code never reaches the event or the audit trail
    const event = w.get<R>('SELECT * FROM activation_key_events WHERE key_id = ?', key.id);
    expect(event).toMatchObject({ event_type: 'issued', note: 'Activation key issued', actor_id: root });
    expect(JSON.parse(event.metadata)).toEqual({ product_key: 'trackoja', plan_key: 'standard', valid_days: 30 });
    const log = w.get<R>("SELECT * FROM audit_logs WHERE action = 'ACTIVATION_KEY_ISSUED'");
    expect(log.resource_name).toBe(`••••-••••-${key.key_code.slice(-4)}`);
    expect(JSON.stringify(log)).not.toContain(key.key_code);
    expect(JSON.parse(log.details)).toMatchObject({ valid_days: 30, user_limit: 5, is_sandbox: false, bound_org_id: b.org });

    const [listed] = await w.rpc<R[]>(root, 'list_activation_keys', { p_product_key: 'trackoja', p_status: ' issued ' });
    expect(listed).toMatchObject({ id: key.id, key_code_masked: `••••-••••-${key.key_code.slice(-4)}`, product_key: 'trackoja', plan_name: 'Standard', org_name: 'Ada Stores', is_sandbox: false });
    expect(listed).not.toHaveProperty('key_code');
    expect(await w.rpc<R[]>(root, 'list_activation_keys', { p_status: 'revoked' })).toEqual([]);
  });

  it('checks product, plan, validity, binding and sandbox rules', async () => {
    const w = makeWorld();
    const root = adminWith(w, 'platform:manage_activation');
    const b = w.business();
    await expect(w.rpc(root, 'issue_activation_key', { p_product_key: ' ' })).rejects.toThrow('A product key is required to issue an activation key');
    await expect(w.rpc(root, 'issue_activation_key', { p_product_key: 'trackoja', p_valid_days: 0 })).rejects.toThrow('Validity must be between 1 and 3650 days');
    await expect(w.rpc(root, 'issue_activation_key', { p_product_key: 'trackoja', p_valid_days: 3651 })).rejects.toThrow('Validity must be between 1 and 3650 days');
    await expect(w.rpc(root, 'issue_activation_key', { p_product_key: 'trackoja', p_is_sandbox: true })).rejects.toThrow('Developer mode is required to issue sandbox activation keys');
    await expect(w.rpc(root, 'issue_activation_key', { p_product_key: 'nope' })).rejects.toThrow('Unknown product: nope');
    await expect(w.rpc(root, 'issue_activation_key', { p_product_key: 'trackoja', p_plan_key: 'gold' })).rejects.toThrow('Unknown plan gold for product trackoja');
    await expect(w.rpc(root, 'issue_activation_key', { p_product_key: 'trackoja', p_org_id: 'nope' })).rejects.toThrow('Unknown business: nope');
    const dev = developer(w);
    await expect(w.rpc(dev, 'issue_activation_key', { p_product_key: 'trackoja', p_org_id: b.org, p_is_sandbox: true }))
      .rejects.toThrow('A sandbox key can only be bound to a sandbox business, and a live key only to a live business');
    const sandboxKey = await w.rpc<R>(dev, 'issue_activation_key', { p_product_key: 'trackoja', p_is_sandbox: true });
    expect(sandboxKey).toMatchObject({ is_sandbox: true, plan_id: null, user_limit: null, valid_until: expect.any(String) });
  });

  it('revokes a key, needing a reason once it has been redeemed', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const key = await w.rpc<R>(root, 'issue_activation_key', { p_product_key: 'trackoja' });
    await expect(w.rpc(root, 'revoke_activation_key', { p_key_id: null, p_reason: '' })).rejects.toThrow('An activation key id is required');
    await expect(w.rpc(root, 'revoke_activation_key', { p_key_id: 'nope', p_reason: '' })).rejects.toThrow('Unknown activation key: nope');
    w.run("UPDATE activation_keys SET status = 'redeemed' WHERE id = ?", key.id);
    await expect(w.rpc(root, 'revoke_activation_key', { p_key_id: key.id, p_reason: '   ' }))
      .rejects.toThrow('A reason is required to revoke an activation key that has already been redeemed');
    const revoked = await w.rpc<R>(root, 'revoke_activation_key', { p_key_id: key.id, p_reason: ' Paid by mistake ' });
    expect(revoked).toMatchObject({ status: 'revoked', revoked_by: root, revoke_reason: 'Paid by mistake' });
    expect(revoked.key_code).not.toBe(key.key_code); // the stored hash, never the code
    const event = w.get<R>("SELECT * FROM activation_key_events WHERE key_id = ? AND event_type = 'revoked'", key.id);
    expect(event.note).toBe('Paid by mistake');
    expect(JSON.parse(event.metadata)).toEqual({ previous_status: 'redeemed' });
    const log = w.get<R>("SELECT * FROM audit_logs WHERE action = 'ACTIVATION_KEY_REVOKED'");
    expect(log.resource_name).toBe(`••••-••••-${key.key_code.slice(-4)}`);
    expect(JSON.parse(log.changes)).toEqual({ previous_status: 'redeemed', new_status: 'revoked' });
    await expect(w.rpc(root, 'revoke_activation_key', { p_key_id: key.id, p_reason: 'again' })).rejects.toThrow('That activation key is already revoked');

    // an unredeemed key needs no reason
    const other = await w.rpc<R>(root, 'issue_activation_key', { p_product_key: 'trackoja' });
    const r2 = await w.rpc<R>(root, 'revoke_activation_key', { p_key_id: other.id, p_reason: '' });
    expect(r2.revoke_reason).toBeNull();
    expect(w.get<R>("SELECT note FROM activation_key_events WHERE key_id = ? AND event_type = 'revoked'", other.id).note).toBe('Activation key revoked');
  });

  it('a key revoked by someone else at the same moment is not revoked twice', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    const key = await w.rpc<R>(root, 'issue_activation_key', { p_product_key: 'trackoja' });
    // the other revoke lands between this call's read and its write
    let fired = false;
    const db = {
      prepare: w.db.prepare,
      async batch(list: unknown[]) {
        if (!fired) { fired = true; w.run("UPDATE activation_keys SET status = 'revoked' WHERE id = ?", key.id); }
        return w.db.batch(list as never);
      },
    } as unknown as typeof w.db;
    const { Access } = await import('../../workers/api/src/data/access');
    const { runRpc } = await import('../../workers/api/src/data/rpc');
    await expect(runRpc(new Access(db, root), 'revoke_activation_key', { p_key_id: key.id, p_reason: '' })).rejects.toThrow('That activation key is already revoked');
    expect(w.rows("SELECT * FROM activation_key_events WHERE key_id = ? AND event_type = 'revoked'", key.id)).toHaveLength(0);
  });

  it('a key copied over from Supabase in clear still lists with its last four', async () => {
    const w = makeWorld();
    const root = superAdmin(w);
    w.run("INSERT INTO activation_keys (key_code, product_id, issued_by) VALUES ('TOJA-AAAA-BBBB-CCCC', ?, ?)", TRACKOJA, root);
    const [row] = await w.rpc<R[]>(root, 'list_activation_keys');
    expect(row.key_code_masked).toBe('••••-••••-CCCC');
  });
});

describe('sandbox businesses', () => {
  it('creates a marked sandbox business owned by the developer, with an active entitlement', async () => {
    const w = makeWorld();
    const dev = developer(w);
    const org = await w.rpc<R>(dev, 'create_sandbox_business', { p_name: '  Test Shop ', p_owner_email: ' qa@test.dev ' });
    expect(org).toMatchObject({ name: '[SANDBOX] Test Shop', owner_id: dev, billing_email: 'qa@test.dev', billing_status: 'trial', trial_ends_at: null, is_sandbox: true });
    expect(org.slug).toMatch(/^sandbox-test-shop-[0-9a-f]{8}$/);
    const ent = w.get<R>('SELECT * FROM organization_products WHERE org_id = ?', org.id);
    expect(ent).toMatchObject({ product_id: TRACKOJA, status: 'active', source: 'manual', agreed_monthly_price: 0, agreed_user_limit: 2, currency: 'NGN', expires_at: null, is_sandbox: 1 });
    expect(ent.activated_at).not.toBeNull();
    // the pending row from the new-business trigger, merged with the sandbox marker
    expect(JSON.parse(ent.metadata)).toEqual({ auto: 'new_organization', product_key: 'trackoja', plan_key: 'starter', sandbox: true });
    expect(w.get<R>('SELECT status FROM subscriptions WHERE org_id = ?', org.id).status).toBe('trialing');
    const log = w.get<R>("SELECT * FROM audit_logs WHERE action = 'SANDBOX_BUSINESS_CREATED'");
    expect(log).toMatchObject({ org_id: org.id, resource_id: org.id, resource_name: '[SANDBOX] Test Shop', actor_id: dev });
    expect(JSON.parse(log.details)).toMatchObject({ is_sandbox: true, entitlement_product_key: 'trackoja', entitlement_plan_key: 'starter', created_through: 'developer_mode' });

    // already marked: not marked twice
    const again = await w.rpc<R>(dev, 'create_sandbox_business', { p_name: '[SANDBOX] Second' });
    expect(again.name).toBe('[SANDBOX] Second');
    expect(again.billing_email).toBeNull();

    const list = await w.rpc<R[]>(dev, 'list_sandbox_businesses');
    expect(list.map((r) => r.name).sort()).toEqual(['[SANDBOX] Second', '[SANDBOX] Test Shop']);
    expect(list[0]).toHaveProperty('owner_email');
  });

  it('needs a name, developer mode and the sandbox setting', async () => {
    const w = makeWorld();
    const dev = developer(w);
    await expect(w.rpc(dev, 'create_sandbox_business', { p_name: '  ' })).rejects.toThrow('A sandbox business name is required');
    w.run("INSERT OR REPLACE INTO platform_settings (key, value, category) VALUES ('developer.sandbox_required', 'false', 'developer')");
    await expect(w.rpc(dev, 'create_sandbox_business', { p_name: 'X' }))
      .rejects.toThrow('Developer overrides are disabled: the platform setting developer.sandbox_required is not true');
    expect(w.get<R>("SELECT count(*) AS n FROM organizations WHERE is_sandbox = 1").n).toBe(0);
    // an expired grant is not developer mode
    w.run("UPDATE developer_access_grants SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?", dev);
    await expect(w.rpc(dev, 'list_sandbox_businesses')).rejects.toThrow('Developer mode not granted');
  });

  it('is refused during a read-only support session', async () => {
    const w = makeWorld();
    const dev = developer(w);
    const b = w.business();
    w.run("INSERT INTO impersonation_sessions (admin_user_id, target_org_id, mode, reason, status, expires_at) VALUES (?, ?, 'read_only', 'help', 'active', '2099-01-01T00:00:00.000Z')", dev, b.org);
    await expect(w.rpc(dev, 'create_sandbox_business', { p_name: 'X' })).rejects.toThrow('Impersonation is read-only');
  });
});
