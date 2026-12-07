// Billing area on D1: plans, trials, checkout, Paystack settlement, invoices
// and receipts. There were no Postgres tests for billing (supabase/tests), so
// these cases follow the Postgres functions and triggers line by line.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { serviceRpcs, minorUnits } from '../../workers/api/src/rpc/billing';
import { Access } from '../../workers/api/src/data/access';
import { runRpc } from '../../workers/api/src/data/rpc';

type R = Record<string, any>;

const STARTER_MONTHLY = 'c0d82d34-01bb-4330-bfa0-710de11741a6';
const STANDARD_MONTHLY = '09e74509-a626-4046-b1d7-fe70fcdf1f66';
const STANDARD_ANNUAL = '8462d328-b598-43d9-9b50-530dfac9b1c6';
const STANDARD_PLAN = 'a192fb52-9bc4-4e80-8e42-3a7764b703ed';
const LEGACY_STARTER = '590b544d-6056-42f3-8c5a-5173b4ee495f';
const LEGACY_FREE = '66d7870e-9ef5-4cce-b9cf-ea2441900985';
const TRACKOJA = '40c067f9-159a-4dca-94b2-434110fa3877';

const setting = (w: World, key: string, value: unknown) =>
  w.run('INSERT OR REPLACE INTO platform_settings (key, value, category) VALUES (?, ?, ?)', key, JSON.stringify(value), 'payments');
const live = (w: World) => setting(w, 'billing.payment_system', 'LIVE');
/** A Paystack server call, as the service role */
const service = <T = R>(w: World, name: string, args: R) => serviceRpcs[name](w.access(null), args) as Promise<T>;
/** A business that has not chosen a plan yet: its entitlement is pending */
function pendingBusiness(w: World) {
  const b = w.business();
  w.run("UPDATE organization_products SET status = 'pending', source = 'trial' WHERE org_id = ?", b.org);
  w.run("UPDATE organizations SET billing_status = 'suspended' WHERE id = ?", b.org);
  return b;
}
/** Open a checkout, stamp it like paystack-initialize, and return the payment */
async function openCheckout(w: World, owner: string, version = STANDARD_MONTHLY, mode = 'live') {
  const start = await w.rpc<R>(owner, 'start_plan_version_checkout', { p_plan_version_id: version });
  await service(w, 'record_payment_attempt', {
    p_reference: start.reference, p_payment_mode: mode, p_environment: 'production',
    p_expected_amount: start.preview.amount_due_minor / 100, p_expected_currency: 'NGN',
  });
  return start;
}
/**
 * A caller whose first write is overtaken: `before` runs to the end just
 * before that write reaches the database, as another request would.
 */
function racing(w: World, userId: string | null, before: () => Promise<unknown>, asService = false) {
  let fired = false;
  const db = {
    prepare: w.db.prepare,
    async batch(list: unknown[]) {
      if (!fired) { fired = true; await before(); }
      return w.db.batch(list as never);
    },
  } as unknown as typeof w.db;
  const a = new Access(db, userId);
  return {
    rpc: (name: string, args: R) => runRpc(a, name, args) as Promise<R>,
    call: (name: string, args: R) => (asService ? serviceRpcs[name](a, args) : runRpc(a, name, args)) as Promise<R>,
  };
}
function settleArgs(start: R, extra: R = {}) {
  return {
    p_reference: start.reference,
    p_gateway_data: { id: 991, status: 'success', org_id: start.preview.org_id, metadata: { plan_version_id: start.preview.plan_version_id } },
    p_paid_at: '2026-12-06T10:00:00.000Z', p_payment_mode: 'live', p_environment: 'production',
    p_gateway_amount: start.preview.amount_due_minor / 100, p_gateway_currency: 'NGN', p_gateway_reference: '991', p_settled_by: 'callback',
    ...extra,
  };
}

describe('get_billing_availability', () => {
  it('reads the platform settings, for anyone', async () => {
    const w = makeWorld();
    expect(await w.rpc(null, 'get_billing_availability')).toEqual({ payment_system: 'DISABLED', trial_enabled: true, trial_days: 14 });
    live(w);
    setting(w, 'billing.trial_enabled', false);
    setting(w, 'billing.default_trial_days', 30);
    expect(await w.rpc(null, 'get_billing_availability')).toEqual({ payment_system: 'LIVE', trial_enabled: false, trial_days: 30 });
  });
  it('falls back when the settings are missing', async () => {
    const w = makeWorld();
    w.run("DELETE FROM platform_settings WHERE key LIKE 'billing.%'");
    expect(await w.rpc(null, 'get_billing_availability')).toEqual({ payment_system: 'DISABLED', trial_enabled: false, trial_days: 0 });
  });
  it('reads the settings as Postgres cast them', async () => {
    const w = makeWorld();
    // rows written before the settings guard existed can still hold these values
    for (const t of ['platform_billing_settings_insert', 'platform_billing_settings_update']) w.run(`DROP TRIGGER IF EXISTS ${t}`);
    // only JSON true turns trials on
    setting(w, 'billing.trial_enabled', 'true');
    expect((await w.rpc<R>(null, 'get_billing_availability')).trial_enabled).toBe(false);
    // (value::text)::integer: a quoted or fractional number is an error, not a guess
    setting(w, 'billing.default_trial_days', '14');
    await expect(w.rpc(null, 'get_billing_availability')).rejects.toThrow('invalid input syntax for type integer: ""14""');
    w.run("UPDATE platform_settings SET value = '7.5' WHERE key = 'billing.default_trial_days'");
    await expect(w.rpc(null, 'get_billing_availability')).rejects.toThrow('invalid input syntax for type integer: "7.5"');
  });
});

describe('list_published_plan_versions', () => {
  it('lists active public versions in display order, with JSON fields parsed', async () => {
    const w = makeWorld();
    const rows = await w.rpc<R[]>(null, 'list_published_plan_versions', {});
    expect(rows.map((r) => `${r.plan_key}/${r.billing_cycle}`)).toEqual([
      'starter/annual', 'starter/monthly', 'standard/annual', 'standard/monthly', 'premium/annual', 'premium/monthly']);
    const starter = rows[1];
    expect(starter).toMatchObject({
      plan_version_id: STARTER_MONTHLY, version: 1, product_key: 'trackoja', product_name: 'TrackOja', display_name: 'Starter',
      amount_minor: 500000, setup_fee_minor: 0, currency: 'NGN', is_default: true, sort_order: 1, limits: { users: 2, stores: null },
    });
    expect(Array.isArray(starter.features)).toBe(true);
    expect(starter.activation_policy.self_serve).toBe(true);
    expect(rows[2].is_default).toBe(false);
  });
  it('hides retired versions, unpublished plans, future versions and unknown products', async () => {
    const w = makeWorld();
    w.run("UPDATE product_plan_versions SET effective_until = '2026-01-01T00:00:00.000Z' WHERE id = ?", STANDARD_ANNUAL);
    w.run("UPDATE product_plan_versions SET effective_from = '2999-01-01T00:00:00.000Z' WHERE id = ?", STANDARD_MONTHLY);
    w.run("UPDATE product_plans SET published_at = NULL WHERE key = 'premium'");
    const rows = await w.rpc<R[]>(null, 'list_published_plan_versions', { p_product_key: 'trackoja' });
    expect(rows.map((r) => r.plan_key)).toEqual(['starter', 'starter']);
    expect(await w.rpc(null, 'list_published_plan_versions', { p_product_key: 'nope' })).toEqual([]);
  });
});

describe('get_my_entitlement', () => {
  it('returns the business plan and real usage', async () => {
    const w = makeWorld();
    const b = w.business();
    w.staff(b.store, 'cashier');
    w.run("UPDATE organization_products SET plan_id = ?, agreed_monthly_price = 22500, agreed_user_limit = 5 WHERE org_id = ?", STANDARD_PLAN, b.org);
    const rows = await w.rpc<R[]>(b.owner, 'get_my_entitlement', {});
    expect(rows).toEqual([{
      org_id: b.org, org_name: 'Ada Stores', product_key: 'trackoja', product_name: 'TrackOja', plan_id: STANDARD_PLAN, plan_key: 'standard',
      plan_name: 'Standard', status: 'active', source: 'manual', agreed_monthly_price: 22500, agreed_annual_price: null, agreed_user_limit: 5,
      agreed_store_limit: null, billing_cycle: 'monthly', currency: 'NGN', trial_ends_at: null, activated_at: null, expires_at: null,
      cancelled_at: null, seats_used: 2, stores_used: 1, days_remaining: null,
    }]);
  });
  it('counts whole days left, floored', async () => {
    const now = Date.parse('2026-12-06T12:00:00.000Z');
    const w = makeWorld({ now });
    const b = w.business();
    w.run("UPDATE organization_products SET expires_at = '2026-12-07T00:00:00.000Z', metadata = '{\"billing_cycle\":\"annual\"}' WHERE org_id = ?", b.org);
    let [row] = await w.rpc<R[]>(b.owner, 'get_my_entitlement', {});
    expect(row.days_remaining).toBe(0);
    expect(row.billing_cycle).toBe('annual');
    w.run("UPDATE organization_products SET expires_at = '2026-12-06T00:00:00.000Z' WHERE org_id = ?", b.org);
    [row] = await w.rpc<R[]>(b.owner, 'get_my_entitlement', {});
    expect(row.days_remaining).toBe(-1);
    w.run("UPDATE organization_products SET expires_at = NULL, trial_ends_at = '2026-12-20T12:00:00.000Z' WHERE org_id = ?", b.org);
    [row] = await w.rpc<R[]>(b.owner, 'get_my_entitlement', {});
    expect(row.days_remaining).toBe(14);
  });
  it('is empty with no entitlement, and refuses bad callers and products', async () => {
    const w = makeWorld();
    const b = w.business();
    await expect(w.rpc(null, 'get_my_entitlement', {})).rejects.toThrow('permission denied for function get_my_entitlement');
    await expect(w.rpc(b.owner, 'get_my_entitlement', { p_product_key: 'nope' })).rejects.toThrow('Unknown product: nope');
    await expect(w.rpc(b.owner, 'get_my_entitlement', { p_product_key: null })).rejects.toThrow('Unknown product: (none)');
    await expect(w.rpc(b.owner, 'get_my_entitlement', { p_product_key: ' ' })).rejects.toThrow(/^Unknown product:  $/);
    const loner = w.user('Loner');
    await expect(w.rpc(loner, 'get_my_entitlement', {})).rejects.toThrow('No business is linked to your account');
    w.run('DELETE FROM organization_products WHERE org_id = ?', b.org);
    expect(await w.rpc(b.owner, 'get_my_entitlement', {})).toEqual([]);
  });
});

describe('get_my_commercial_access', () => {
  it('answers access, onboarding state and test flag', async () => {
    const w = makeWorld();
    const b = w.business();
    expect(await w.rpc(b.owner, 'get_my_commercial_access', {})).toEqual({
      org_id: b.org, onboarding_state: 'account_ready', entitlement_status: 'active', has_access: true, is_test_data: false });
    w.run("UPDATE organization_products SET status = 'expired', metadata = '{\"is_test_data\":true}' WHERE org_id = ?", b.org);
    w.run("INSERT INTO onboarding_progress (user_id, product_id, org_id, state) VALUES (?, ?, ?, 'payment_pending')", b.owner, TRACKOJA, b.org);
    expect(await w.rpc(b.owner, 'get_my_commercial_access', {})).toEqual({
      org_id: b.org, onboarding_state: 'payment_pending', entitlement_status: 'expired', has_access: false, is_test_data: true });
  });
  it('treats a trial past its end as live only while payments are not LIVE', async () => {
    const w = makeWorld();
    const b = w.business();
    w.run("UPDATE organization_products SET status = 'trialing', source = 'trial', trial_ends_at = '2020-01-01T00:00:00.000Z' WHERE org_id = ?", b.org);
    expect((await w.rpc<R>(b.owner, 'get_my_commercial_access', {})).has_access).toBe(true);
    live(w);
    expect((await w.rpc<R>(b.owner, 'get_my_commercial_access', {})).has_access).toBe(false);
  });
  it('needs a signed-in user, and copes with no business', async () => {
    const w = makeWorld();
    await expect(w.rpc(null, 'get_my_commercial_access', {})).rejects.toThrow('permission denied for function get_my_commercial_access');
    const u = w.user('Nobody');
    expect(await w.rpc(u, 'get_my_commercial_access', {})).toEqual({
      org_id: null, onboarding_state: 'account_ready', entitlement_status: null, has_access: false, is_test_data: false });
  });
});

describe('get_checkout_preview', () => {
  it('prices the first purchase with its setup fee, and later ones without', async () => {
    const now = Date.parse('2026-01-31T09:00:00.000Z');
    const w = makeWorld({ now });
    const b = pendingBusiness(w);
    w.run("UPDATE organizations SET billing_email = 'ada@shop.test' WHERE id = ?", b.org);
    w.run('UPDATE product_plan_versions SET setup_fee_minor = 1000050 WHERE id = ?', STANDARD_MONTHLY);
    const p = await w.rpc<R>(b.owner, 'get_checkout_preview', { p_plan_version_id: STANDARD_MONTHLY });
    expect(p).toEqual({
      org_id: b.org, plan_version_id: STANDARD_MONTHLY, plan_id: STANDARD_PLAN, version: 1, plan_name: 'Standard', billing_cycle: 'monthly',
      recurring_amount_minor: 2250000, setup_fee_minor: 1000050, amount_due_minor: 3250050, currency: 'NGN', trial_supported: false, trial_days: 0,
      // 31 January + 1 month is the last day of February, as in Postgres
      next_billing_date: '2026-02-28T09:00:00.000Z', billing_email: 'ada@shop.test', is_first_purchase: true,
    });
    const annual = await w.rpc<R>(b.owner, 'get_checkout_preview', { p_plan_version_id: STANDARD_ANNUAL });
    expect(annual.next_billing_date).toBe('2027-01-31T09:00:00.000Z');
    live(w);
    const start = await openCheckout(w, b.owner);
    await service(w, 'settle_verified_payment', settleArgs(start));
    const again = await w.rpc<R>(b.owner, 'get_checkout_preview', { p_plan_version_id: STANDARD_MONTHLY });
    expect(again).toMatchObject({ setup_fee_minor: 0, amount_due_minor: 2250000, is_first_purchase: false });
  });
  it('has no next billing date for a free version', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    w.run('UPDATE product_plan_versions SET amount_minor = 0 WHERE id = ?', STARTER_MONTHLY);
    expect((await w.rpc<R>(b.owner, 'get_checkout_preview', { p_plan_version_id: STARTER_MONTHLY })).next_billing_date).toBeNull();
  });
  it('refuses non-owners, people with no business and unavailable versions', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    const manager = w.staff(b.store, 'manager');
    await expect(w.rpc(null, 'get_checkout_preview', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('permission denied for function get_checkout_preview');
    await expect(w.rpc(null, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('permission denied for function start_plan_version_checkout');
    await expect(w.rpc(manager, 'get_checkout_preview', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('Only the business owner can start checkout');
    await expect(w.rpc(w.user('New'), 'get_checkout_preview', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('Create your business before choosing a plan');
    await expect(w.rpc(b.owner, 'get_checkout_preview', { p_plan_version_id: 'nope' })).rejects.toThrow('This plan version is not available');
    w.run("UPDATE product_plan_versions SET status = 'retired' WHERE id = ?", STANDARD_MONTHLY);
    await expect(w.rpc(b.owner, 'get_checkout_preview', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('This plan version is not available');
  });
  it('falls back to the business from onboarding when none is selected', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    w.run('UPDATE users SET current_org_id = NULL WHERE id = ?', b.owner);
    w.run("INSERT INTO onboarding_progress (user_id, product_id, org_id) VALUES (?, ?, ?)", b.owner, TRACKOJA, b.org);
    expect((await w.rpc<R>(b.owner, 'get_checkout_preview', { p_plan_version_id: STANDARD_MONTHLY })).org_id).toBe(b.org);
  });
});

describe('start_plan_version_checkout', () => {
  it('records a pending payment, the legacy plan mirror and onboarding progress', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    w.run('UPDATE product_plan_versions SET setup_fee_minor = 99 WHERE id = ?', STANDARD_MONTHLY);
    const r = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY });
    expect(r.reference).toMatch(/^TKO-[0-9A-F]{36}$/);
    expect(r.preview).toMatchObject({ amount_due_minor: 2250099, setup_fee_minor: 99 });
    const t = w.get<R>('SELECT * FROM subscription_transactions WHERE id = ?', r.id);
    expect(t).toMatchObject({
      org_id: b.org, reference: r.reference, amount: 22500.99, amount_minor: 2250099, recurring_amount_minor: 2250000, setup_fee_amount_minor: 99,
      currency: 'NGN', status: 'pending', created_by: b.owner, billing_cycle: 'monthly', product_plan_id: STANDARD_PLAN, plan_version_id: STANDARD_MONTHLY,
      is_test_data: 0, payment_mode: null,
    });
    const legacy = w.get<R>('SELECT * FROM subscription_plans WHERE id = ?', t.plan_id);
    expect(legacy).toMatchObject({ name: 'Standard', price: 22500, billing_interval: 'monthly', trial_days: 0, status: 'active' });
    expect(JSON.parse(legacy.feature_set)).toEqual({ plan_version_id: STANDARD_MONTHLY });
    expect(w.get<R>('SELECT state, checkout_reference, selected_plan_version_id FROM onboarding_progress WHERE user_id = ?', b.owner))
      .toEqual({ state: 'payment_pending', checkout_reference: r.reference, selected_plan_version_id: STANDARD_MONTHLY });

    // A second checkout reuses the legacy row and moves onboarding to the new reference
    const r2 = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_ANNUAL });
    expect(w.get<R>("SELECT COUNT(*) AS n FROM subscription_plans WHERE name = 'Standard'").n).toBe(1);
    expect(w.get<R>('SELECT checkout_reference, selected_plan_version_id FROM onboarding_progress WHERE user_id = ?', b.owner))
      .toEqual({ checkout_reference: r2.reference, selected_plan_version_id: STANDARD_ANNUAL });
    // Starter matches the seeded legacy row by name
    const r3 = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STARTER_MONTHLY });
    expect(w.get<R>('SELECT plan_id FROM subscription_transactions WHERE id = ?', r3.id).plan_id).toBe(LEGACY_STARTER);
  });
  it('is refused while online payments are disabled', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    await expect(w.rpc(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY }))
      .rejects.toThrow('Online subscription payments are not available yet. Start a free trial');
    expect(w.get<R>('SELECT COUNT(*) AS n FROM subscription_transactions').n).toBe(0);
    expect(w.get<R>('SELECT COUNT(*) AS n FROM onboarding_progress').n).toBe(0);
  });
  it('in TEST mode needs a developer with a grant and a sandbox business', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    setting(w, 'billing.payment_system', 'TEST');
    const args = { p_plan_version_id: STANDARD_MONTHLY };
    await expect(w.rpc(b.owner, 'start_plan_version_checkout', args)).rejects.toThrow('Permission denied: developer:access required');
    w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'developer', 'active')", b.owner);
    await expect(w.rpc(b.owner, 'start_plan_version_checkout', args)).rejects.toThrow('Permission denied: developer:access required');
    w.run("INSERT INTO platform_admin_permissions (user_id, permission_key) VALUES (?, 'developer:access')", b.owner);
    await expect(w.rpc(b.owner, 'start_plan_version_checkout', args)).rejects.toThrow('An active developer grant is required for test payments');
    w.run("INSERT INTO developer_access_grants (user_id, status, granted_by, expires_at) VALUES (?, 'active', ?, '2020-01-01T00:00:00.000Z')", b.owner, b.owner);
    await expect(w.rpc(b.owner, 'start_plan_version_checkout', args)).rejects.toThrow('An active developer grant is required for test payments');
    w.run('UPDATE developer_access_grants SET expires_at = NULL WHERE user_id = ?', b.owner);
    await expect(w.rpc(b.owner, 'start_plan_version_checkout', args)).rejects.toThrow('Test payments require a sandbox business');
    w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', b.org);
    const r = await w.rpc<R>(b.owner, 'start_plan_version_checkout', args);
    expect(w.get<R>('SELECT payment_mode, is_test_data FROM subscription_transactions WHERE id = ?', r.id)).toEqual({ payment_mode: 'test', is_test_data: 1 });
  });
  it('lets a super admin through in TEST without a named permission', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    setting(w, 'billing.payment_system', 'TEST');
    w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'super_admin', 'active')", b.owner);
    w.run("INSERT INTO developer_access_grants (user_id, status, granted_by) VALUES (?, 'active', ?)", b.owner, b.owner);
    w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', b.org);
    await expect(w.rpc(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY })).resolves.toBeTruthy();
  });
  it('checks like the preview does', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const cashier = w.staff(b.store, 'cashier');
    await expect(w.rpc(cashier, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('Only the business owner can start checkout');
  });
});

describe('initiate_subscription_checkout', () => {
  it('records a pending payment for a legacy plan and returns the whole row', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const t = await w.rpc<R>(b.owner, 'initiate_subscription_checkout', { p_org_id: b.org, p_plan_id: LEGACY_STARTER });
    expect(t).toMatchObject({ org_id: b.org, plan_id: LEGACY_STARTER, amount: 5000, currency: 'NGN', status: 'pending', created_by: b.owner,
      is_sandbox: false, is_test_data: false, subscription_id: null, plan_version_id: null, setup_fee_amount_minor: 0, paystack_data: null });
    expect(t.reference).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(t.id).toBeTruthy();
  });
  it('refuses unknown businesses, non-owners and inactive plans', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const manager = w.staff(b.store, 'manager');
    await expect(w.rpc(null, 'initiate_subscription_checkout', { p_org_id: b.org, p_plan_id: LEGACY_STARTER })).rejects.toThrow('Authentication required');
    await expect(w.rpc(b.owner, 'initiate_subscription_checkout', { p_org_id: 'nope', p_plan_id: LEGACY_STARTER })).rejects.toThrow('Organization not found');
    await expect(w.rpc(manager, 'initiate_subscription_checkout', { p_org_id: b.org, p_plan_id: LEGACY_STARTER })).rejects.toThrow('Only the organization owner can manage billing');
    await expect(w.rpc(b.owner, 'initiate_subscription_checkout', { p_org_id: b.org, p_plan_id: LEGACY_FREE })).rejects.toThrow('Plan not found or inactive');
    setting(w, 'billing.payment_system', 'DISABLED');
    await expect(w.rpc(b.owner, 'initiate_subscription_checkout', { p_org_id: b.org, p_plan_id: LEGACY_STARTER }))
      .rejects.toThrow('Online subscription payments are not available yet. Start a free trial');
  });
});

describe('start_product_trial', () => {
  it('starts the trial on the chosen plan and keeps the older columns in step', async () => {
    const now = Date.parse('2026-12-10T08:00:00.000Z');
    const w = makeWorld({ now });
    const b = pendingBusiness(w);
    w.run("INSERT INTO subscriptions (org_id, plan_id, status) VALUES (?, ?, 'trialing')", b.org, LEGACY_STARTER);
    w.run("INSERT INTO onboarding_progress (user_id, product_id, org_id, state, checkout_reference) VALUES (?, ?, ?, 'plan_selected', 'X')", b.owner, TRACKOJA, b.org);
    const r = await w.rpc<R>(b.owner, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY });
    const end = '2026-12-24T08:00:00.000Z';
    expect(r).toEqual({ plan_name: 'Standard', trial_ends_at: end, trial_days: 14, resumed: false });
    const op = w.get<R>('SELECT * FROM organization_products WHERE org_id = ?', b.org);
    expect(op).toMatchObject({ plan_id: STANDARD_PLAN, status: 'trialing', source: 'trial', agreed_monthly_price: 22500, agreed_annual_price: 225000,
      agreed_user_limit: 5, currency: 'NGN', trial_started_at: '2026-12-10T08:00:00.000Z', trial_ends_at: end, trial_activated_by: b.owner,
      activated_at: '2026-12-10T08:00:00.000Z', expires_at: end });
    const meta = JSON.parse(op.metadata);
    expect(meta).toMatchObject({ plan_version_id: STANDARD_MONTHLY, billing_cycle: 'monthly', trial_days: 14, trial_plan_name: 'Standard', limits: { users: 5, stores: null } });
    expect(Array.isArray(meta.features)).toBe(true);
    expect(w.get<R>('SELECT billing_status, trial_ends_at FROM organizations WHERE id = ?', b.org)).toEqual({ billing_status: 'trial', trial_ends_at: end });
    const sub = w.get<R>('SELECT * FROM subscriptions WHERE org_id = ?', b.org);
    expect(sub).toMatchObject({ status: 'trialing', trial_end: end, current_period_end: end });
    expect(JSON.parse(sub.metadata)).toEqual({ trial_plan_version_id: STANDARD_MONTHLY });
    expect(w.get<R>('SELECT state, checkout_reference, selected_plan_version_id, completed_at FROM onboarding_progress WHERE user_id = ?', b.owner))
      .toEqual({ state: 'onboarding_completed', checkout_reference: null, selected_plan_version_id: STANDARD_MONTHLY, completed_at: '2026-12-10T08:00:00.000Z' });
    const audit = w.get<R>("SELECT * FROM audit_logs WHERE action = 'PRODUCT_TRIAL_STARTED'");
    expect(audit).toMatchObject({ actor_id: b.owner, org_id: b.org, store_id: null, resource_type: 'organization_product', resource_id: op.id, resource_name: 'Standard', changes: null });
    expect(JSON.parse(audit.details)).toEqual({ plan_version_id: STANDARD_MONTHLY, trial_ends_at: end });

    // A second tap resumes the same trial
    expect(await w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STARTER_MONTHLY })).toEqual({ plan_name: 'Standard', trial_ends_at: end, trial_days: 14, resumed: true });
    // An ended trial can't be started again
    w.run("UPDATE organization_products SET status = 'expired' WHERE org_id = ?", b.org);
    await expect(w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY }))
      .rejects.toThrow('This business has already used its trial. Contact support for assistance');
  });
  it('creates the entitlement when the business has none, priced from the plan for an annual version', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    w.run('DELETE FROM organization_products WHERE org_id = ?', b.org);
    w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', b.org);
    await w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STANDARD_ANNUAL });
    expect(w.get<R>('SELECT status, agreed_monthly_price, agreed_annual_price, is_sandbox FROM organization_products WHERE org_id = ?', b.org))
      .toEqual({ status: 'trialing', agreed_monthly_price: 22500, agreed_annual_price: 225000, is_sandbox: 1 });
  });
  it('refuses when trials are off, for non-owners and for unavailable plans', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    const manager = w.staff(b.store, 'manager');
    await expect(w.rpc(null, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('permission denied for function start_product_trial');
    await expect(w.rpc(manager, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('Only the business owner can start a trial');
    await expect(w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: 'nope' })).rejects.toThrow('This plan is not available for a trial');
    w.run("UPDATE product_plans SET is_public = 0 WHERE id = ?", STANDARD_PLAN);
    await expect(w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY })).rejects.toThrow('This plan is not available for a trial');
    setting(w, 'billing.trial_enabled', false);
    await expect(w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STARTER_MONTHLY })).rejects.toThrow('Free trials are currently unavailable');
  });
  it('never replaces a paid plan or payment history, and checks the seat count', async () => {
    const w = makeWorld();
    const paid = w.business();
    await expect(w.rpc(paid.owner, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY }))
      .rejects.toThrow('An existing subscription cannot be replaced by a free trial');

    const b = pendingBusiness(w);
    w.staff(b.store, 'cashier');
    w.staff(b.store, 'manager');
    await expect(w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STARTER_MONTHLY }))
      .rejects.toThrow('This plan has fewer seats than your current team. Choose a larger plan');
    w.run("INSERT INTO subscription_transactions (org_id, plan_id, reference, amount, status, created_by) VALUES (?, ?, 'old', 5000, 'success', ?)", b.org, LEGACY_STARTER, b.owner);
    await expect(w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY }))
      .rejects.toThrow('This business already has a payment history. Contact support to change its plan');
  });
  it('reads the seat limit as a whole number, as Postgres cast it', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    w.run(`UPDATE product_plan_versions SET limits = json_set(limits, '$.users', 2.5) WHERE id = ?`, STANDARD_MONTHLY);
    await expect(w.rpc(b.owner, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY }))
      .rejects.toThrow('invalid input syntax for type integer: "2.5"');
    // A whole number written as text is fine
    w.run(`UPDATE product_plan_versions SET limits = json_set(limits, '$.users', '40') WHERE id = ?`, STANDARD_MONTHLY);
    expect((await w.rpc<R>(b.owner, 'start_product_trial', { p_plan_version_id: STANDARD_MONTHLY })).resumed).toBe(false);
    expect(w.get<R>('SELECT agreed_user_limit FROM organization_products WHERE org_id = ?', b.org).agreed_user_limit).toBe(40);
  });
  it('starts one trial when two taps arrive together', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    const args = { p_plan_version_id: STANDARD_MONTHLY };
    // The second tap finishes between the first tap's checks and its write
    const first = await racing(w, b.owner, () => w.rpc(b.owner, 'start_product_trial', args)).rpc('start_product_trial', args);
    expect(first.resumed).toBe(true);
    expect(w.get<R>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'PRODUCT_TRIAL_STARTED'").n).toBe(1);
  });
});

describe('Paystack server calls', () => {
  it('are refused to app users and to anonymous callers', async () => {
    const w = makeWorld();
    const b = w.business();
    for (const name of ['mark_subscription_transaction_failed', 'record_payment_attempt', 'settle_verified_payment']) {
      await expect(w.rpc(b.owner, name, { p_reference: 'x' })).rejects.toThrow(`permission denied for function ${name}`);
      await expect(w.rpc(null, name, { p_reference: 'x' })).rejects.toThrow(`permission denied for function ${name}`);
    }
  });
});

describe('record_payment_attempt', () => {
  it('stamps the mode, environment and expected amount', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY });
    const t = await service(w, 'record_payment_attempt', {
      p_reference: start.reference, p_payment_mode: 'mock', p_environment: 'development', p_expected_amount: 22500, p_expected_currency: 'NGN', p_gateway_reference: 'gw1' });
    expect(t).toMatchObject({ payment_mode: 'mock', environment: 'development', expected_amount: 22500, expected_currency: 'NGN', gateway_reference: 'gw1', is_test_data: true });
    // The same mode again is fine and keeps the gateway reference
    const t2 = await service(w, 'record_payment_attempt', {
      p_reference: start.reference, p_payment_mode: 'mock', p_environment: 'development', p_expected_amount: 22500, p_expected_currency: 'NGN' });
    expect(t2.gateway_reference).toBe('gw1');
    await expect(service(w, 'record_payment_attempt', {
      p_reference: start.reference, p_payment_mode: 'live', p_environment: 'production', p_expected_amount: 22500, p_expected_currency: 'NGN' }))
      .rejects.toThrow(`Transaction ${start.reference} was started in mock mode and cannot be re-initialized as live`);
  });
  it('stores the expected amount rounded to the kobo, like numeric(14,2)', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY });
    const args = { p_reference: start.reference, p_payment_mode: 'live', p_environment: 'production', p_expected_currency: 'NGN' };
    expect((await service<R>(w, 'record_payment_attempt', { ...args, p_expected_amount: 225.005 })).expected_amount).toBe(225.01);
    expect((await service<R>(w, 'record_payment_attempt', { ...args, p_expected_amount: '0.004' })).expected_amount).toBe(0);
    expect((await service<R>(w, 'record_payment_attempt', { ...args, p_expected_amount: null })).expected_amount).toBeNull();
    await expect(service(w, 'record_payment_attempt', { ...args, p_expected_amount: 1e12 })).rejects.toThrow('numeric field overflow');
    // A bad amount fails before anything else is looked at, as the cast did in Postgres
    await expect(service(w, 'record_payment_attempt', { ...args, p_reference: 'nope', p_payment_mode: 'cash', p_expected_amount: 'abc' }))
      .rejects.toThrow('invalid input syntax for type numeric: "abc"');
  });
  it('refuses bad modes, environments, unknown and finished payments', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const base = { p_reference: 'nope', p_payment_mode: 'live', p_environment: 'production', p_expected_amount: 1, p_expected_currency: 'NGN' };
    await expect(service(w, 'record_payment_attempt', { ...base, p_payment_mode: 'cash' })).rejects.toThrow('Unsupported payment mode: cash');
    await expect(service(w, 'record_payment_attempt', { ...base, p_payment_mode: null })).rejects.toThrow('Unsupported payment mode: (none)');
    await expect(service(w, 'record_payment_attempt', { ...base, p_environment: 'qa' })).rejects.toThrow('Unsupported environment: qa');
    await expect(service(w, 'record_payment_attempt', base)).rejects.toThrow('Transaction not found for reference nope');
    const start = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY });
    await service(w, 'mark_subscription_transaction_failed', { p_reference: start.reference, p_paystack_data: { status: 'failed' } });
    await expect(service(w, 'record_payment_attempt', { ...base, p_reference: start.reference }))
      .rejects.toThrow(`Transaction ${start.reference} is already failed and cannot be initialized again`);
  });
});

describe('mark_subscription_transaction_failed', () => {
  it('fails a pending payment once, with an audit row, and leaves others alone', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY });
    const t = await service(w, 'mark_subscription_transaction_failed', { p_reference: start.reference, p_paystack_data: { status: 'reversed' } });
    expect(t).toMatchObject({ status: 'failed', paystack_data: { status: 'reversed' } });
    const audit = w.get<R>("SELECT * FROM audit_logs WHERE action = 'PAYMENT_FAILED'");
    expect(audit).toMatchObject({ actor_id: b.owner, org_id: b.org, resource_type: 'subscription_transaction', resource_id: start.id });
    expect(JSON.parse(audit.changes)).toEqual({ from_status: 'pending', to_status: 'failed', reference: start.reference, amount: 22500 });
    const again = await service(w, 'mark_subscription_transaction_failed', { p_reference: start.reference, p_paystack_data: { status: 'other' } });
    expect(again.paystack_data).toEqual({ status: 'reversed' });
    expect(w.get<R>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'PAYMENT_FAILED'").n).toBe(1);
    await expect(service(w, 'mark_subscription_transaction_failed', { p_reference: 'nope', p_paystack_data: {} })).rejects.toThrow('Transaction not found for reference nope');
  });
});

describe('settle_verified_payment', () => {
  it('activates the plan, issues the invoice and receipt, and is idempotent', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    w.run("UPDATE organizations SET billing_email = 'ada@shop.test' WHERE id = ?", b.org);
    w.run('UPDATE product_plan_versions SET setup_fee_minor = 500000 WHERE id = ?', STANDARD_MONTHLY);
    const start = await openCheckout(w, b.owner);
    expect(start.preview.amount_due_minor).toBe(2750000);
    const r = await service(w, 'settle_verified_payment', settleArgs(start));
    const sub = w.get<R>('SELECT * FROM subscriptions WHERE org_id = ?', b.org);
    expect(r).toEqual({ settled: true, already_settled: false, refused: false, reason: null, subscription_id: sub.id, status: 'success', payment_mode: 'live', is_test_data: false });

    const t = w.get<R>('SELECT * FROM subscription_transactions WHERE id = ?', start.id);
    expect(t).toMatchObject({ status: 'success', subscription_id: sub.id, paid_at: '2026-12-06T10:00:00.000Z', settled_by: 'callback', gateway_reference: '991',
      provider_reference: '991', failure_reason: null });
    expect(t.verified_at).toBeTruthy();
    expect(JSON.parse(t.verification_data).id).toBe(991);
    expect(sub).toMatchObject({ status: 'active', plan_id: t.plan_id, plan_version_id: STANDARD_MONTHLY, trial_end: null, cancel_at_period_end: 0,
      start_date: '2026-12-06T10:00:00.000Z' });
    expect(JSON.parse(sub.metadata)).toMatchObject({ created_by: 'activate_subscription', reference: start.reference });
    expect(w.get<R>('SELECT billing_status, subscription_plan_id, trial_ends_at FROM organizations WHERE id = ?', b.org))
      .toEqual({ billing_status: 'active', subscription_plan_id: t.plan_id, trial_ends_at: null });
    const op = w.get<R>('SELECT * FROM organization_products WHERE org_id = ?', b.org);
    expect(op).toMatchObject({ status: 'active', source: 'payment', plan_id: STANDARD_PLAN, agreed_monthly_price: 22500, agreed_annual_price: 225000,
      agreed_user_limit: 5, trial_ends_at: null, cancelled_at: null, expires_at: sub.current_period_end, plan_version_id: STANDARD_MONTHLY });
    expect(JSON.parse(op.metadata)).toEqual({
      // kept from before (the fixture's metadata is empty), then the trigger's and activate_subscription's keys
      is_test_data: false, payment_reference: start.reference, reference: start.reference, legacy_plan: 'Standard', billing_interval: 'monthly',
      billing_cycle: 'monthly', payment_mode: 'live', settled_by: 'callback', subscription_id: sub.id, activated_by: 'activate_subscription',
    });

    const inv = w.get<R>('SELECT * FROM billing_invoices WHERE transaction_id = ?', start.id);
    const suffix = start.id.replace(/-/g, '').slice(0, 10).toUpperCase();
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    expect(inv).toMatchObject({ invoice_number: `INV-${ym}-${suffix}`, org_id: b.org, product_id: TRACKOJA, plan_version_id: STANDARD_MONTHLY,
      billing_email: 'ada@shop.test', currency: 'NGN', subtotal_minor: 2750000, total_minor: 2750000, status: 'paid', is_test_data: 0, paid_at: '2026-12-06T10:00:00.000Z' });
    expect(JSON.parse(inv.metadata)).toEqual({ payment_mode: 'live', environment: 'production', reference: start.reference });
    expect(w.rows<R>('SELECT line_type, description, quantity, unit_amount_minor, total_amount_minor FROM billing_invoice_lines WHERE invoice_id = ? ORDER BY line_type DESC', inv.id)).toEqual([
      { line_type: 'subscription', description: 'Standard - monthly', quantity: 1, unit_amount_minor: 2250000, total_amount_minor: 2250000 },
      { line_type: 'setup_fee', description: 'Setup fee', quantity: 1, unit_amount_minor: 500000, total_amount_minor: 500000 },
    ]);
    const rc = w.get<R>('SELECT * FROM billing_receipts WHERE transaction_id = ?', start.id);
    expect(rc).toMatchObject({ receipt_number: `RCT-${ym}-${suffix}`, invoice_id: inv.id, amount_minor: 2750000, payment_mode: 'live', provider_reference: '991', is_test_data: 0 });
    expect(w.get<R>('SELECT state, checkout_reference FROM onboarding_progress WHERE user_id = ?', b.owner)).toEqual({ state: 'onboarding_completed', checkout_reference: start.reference });
    const audit = w.get<R>("SELECT * FROM audit_logs WHERE action = 'PAYMENT_SUCCEEDED'");
    expect(JSON.parse(audit.changes)).toEqual({ from_status: 'pending', to_status: 'success', reference: start.reference, amount: 27500 });

    // A webhook arriving after the callback changes nothing
    const again = await service(w, 'settle_verified_payment', settleArgs(start, { p_settled_by: 'webhook' }));
    expect(again).toEqual({ settled: true, already_settled: true, refused: false, reason: null, subscription_id: sub.id, status: 'success', payment_mode: 'live', is_test_data: false });
    expect(w.get<R>('SELECT COUNT(*) AS n FROM billing_invoices').n).toBe(1);
    expect(w.get<R>('SELECT COUNT(*) AS n FROM billing_invoice_lines').n).toBe(2);
    expect(w.get<R>('SELECT settled_by FROM subscription_transactions WHERE id = ?', start.id).settled_by).toBe('callback');
  });
  it('updates an existing subscription and audits its status change', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    w.run("INSERT INTO subscriptions (org_id, plan_id, status, trial_end) VALUES (?, ?, 'trialing', '2026-12-01T00:00:00.000Z')", b.org, LEGACY_STARTER);
    const subId = w.get<R>('SELECT id FROM subscriptions WHERE org_id = ?', b.org).id;
    const start = await openCheckout(w, b.owner, STANDARD_ANNUAL);
    const r = await service(w, 'settle_verified_payment', settleArgs(start));
    expect(r.subscription_id).toBe(subId);
    const sub = w.get<R>('SELECT * FROM subscriptions WHERE id = ?', subId);
    expect(sub).toMatchObject({ status: 'active', trial_end: null, plan_version_id: STANDARD_ANNUAL });
    expect(Date.parse(sub.current_period_end) - Date.parse(sub.current_period_start)).toBeGreaterThan(364 * 86_400_000);
    const audit = w.get<R>("SELECT * FROM audit_logs WHERE action = 'SUBSCRIPTION_ACTIVE'");
    expect(audit).toMatchObject({ actor_id: b.owner, org_id: b.org, resource_type: 'subscription', resource_id: subId });
    expect(JSON.parse(audit.changes)).toMatchObject({ from_status: 'trialing', to_status: 'active' });
    expect(w.rows('SELECT 1 FROM billing_invoice_lines').length).toBe(1);
  });
  it('marks a test or mock settlement as test data everywhere', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await openCheckout(w, b.owner, STANDARD_MONTHLY, 'mock');
    const r = await service(w, 'settle_verified_payment', settleArgs(start, { p_payment_mode: 'mock', p_settled_by: 'mock' }));
    expect(r).toMatchObject({ settled: true, payment_mode: 'mock', is_test_data: true });
    expect(w.get<R>('SELECT is_test_data, payment_mode FROM billing_receipts').is_test_data).toBe(1);
    expect(JSON.parse(w.get<R>('SELECT metadata FROM organization_products WHERE org_id = ?', b.org).metadata)).toMatchObject({ is_test_data: true, payment_mode: 'mock' });
  });
  it('refuses a payment that does not match, records why, and never activates', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await openCheckout(w, b.owner);
    const r = await service<R>(w, 'settle_verified_payment', settleArgs(start, {
      p_payment_mode: 'test', p_environment: 'staging', p_gateway_amount: 225, p_gateway_currency: 'usd',
      p_gateway_data: { org_id: 'other', metadata: { plan_version_id: STANDARD_ANNUAL } } }));
    const mismatches = [
      'mode is live but settlement is test',
      'environment is production but settlement is staging',
      'expected 2250000 minor units but gateway reports 22500',
      'expected NGN but gateway reports usd',
      'gateway business does not match the pending attempt',
      'gateway plan version does not match the pending attempt',
    ];
    expect(r).toEqual({ settled: false, already_settled: false, refused: true, reason: mismatches.join('; '), mismatches, subscription_id: null,
      status: 'failed', payment_mode: 'live', is_test_data: false });
    const t = w.get<R>('SELECT status, failure_reason, verification_data FROM subscription_transactions WHERE id = ?', start.id);
    expect(t.status).toBe('failed');
    expect(t.failure_reason).toBe(mismatches.join('; '));
    expect(JSON.parse(t.verification_data)).toEqual({ org_id: 'other', metadata: { plan_version_id: STANDARD_ANNUAL } });
    expect(w.get<R>('SELECT COUNT(*) AS n FROM billing_invoices').n).toBe(0);
    expect(w.get<R>('SELECT status FROM organization_products WHERE org_id = ?', b.org).status).toBe('pending');
    // A refused attempt is never reconsidered
    await expect(service(w, 'settle_verified_payment', settleArgs(start))).rejects.toThrow(`Transaction ${start.reference} is failed and cannot be settled`);
  });
  it('refuses an attempt that was never initialized, or with nothing to compare', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await w.rpc<R>(b.owner, 'start_plan_version_checkout', { p_plan_version_id: STANDARD_MONTHLY });
    const r = await service<R>(w, 'settle_verified_payment', settleArgs(start, { p_gateway_amount: null, p_gateway_currency: null, p_gateway_data: null }));
    expect(r.mismatches).toEqual([
      'the attempt was never initialized against a gateway',
      'environment is  but settlement is production',
      'expected 2250000 minor units but gateway reports nothing',
      'expected NGN but gateway reports nothing',
      'gateway business does not match the pending attempt',
      'gateway plan version does not match the pending attempt',
    ]);
    expect(JSON.parse(w.get<R>('SELECT verification_data FROM subscription_transactions WHERE id = ?', start.id).verification_data)).toEqual({});
  });
  it('reads the business from the gateway metadata, and the currency without case or spaces', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await openCheckout(w, b.owner);
    const r = await service<R>(w, 'settle_verified_payment', settleArgs(start, {
      p_gateway_currency: ' ngn ', p_gateway_data: { metadata: { org_id: b.org, plan_version_id: STANDARD_MONTHLY } } }));
    expect(r.settled).toBe(true);
  });
  it('compares the amount to the kobo, rounding halves like Postgres NUMERIC', async () => {
    expect(minorUnits(225.005)).toBe(22501);
    expect(minorUnits(0.285)).toBe(29);
    expect(minorUnits(1.005)).toBe(101);
    expect(minorUnits(-1.005)).toBe(-101);
    expect(minorUnits('22500.004')).toBe(2250000);
    expect(minorUnits(1e2)).toBe(10000);
    expect(minorUnits('1.5e-2')).toBe(2);
    expect(minorUnits(null)).toBeNull();
    expect(() => minorUnits('abc')).toThrow('invalid input syntax for type numeric: "abc"');

    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    w.run('UPDATE product_plan_versions SET amount_minor = 22501 WHERE id = ?', STANDARD_MONTHLY);
    const start = await openCheckout(w, b.owner);
    // 225.005 naira is 22500.5 kobo, which Postgres rounds up to 22501
    expect((await service<R>(w, 'settle_verified_payment', settleArgs(start, { p_gateway_amount: 225.005 }))).settled).toBe(true);
  });
  it('refuses unknown settlement paths and references', async () => {
    const w = makeWorld();
    await expect(service(w, 'settle_verified_payment', { p_reference: 'x', p_settled_by: 'cron' })).rejects.toThrow('Unknown settlement path: cron');
    await expect(service(w, 'settle_verified_payment', { p_reference: 'x', p_settled_by: null })).rejects.toThrow('Unknown settlement path: (none)');
    await expect(service(w, 'settle_verified_payment', { p_reference: 'x' })).rejects.toThrow('Transaction not found for reference x');
    // The amount and paid-at arguments are cast before anything else, as in Postgres
    await expect(service(w, 'settle_verified_payment', { p_reference: 'x', p_gateway_amount: 'abc' })).rejects.toThrow('invalid input syntax for type numeric: "abc"');
    await expect(service(w, 'settle_verified_payment', { p_reference: 'x', p_paid_at: 'soon' }))
      .rejects.toThrow('invalid input syntax for type timestamp with time zone: "soon"');
  });
  it('settles once when the webhook and the callback arrive together', async () => {
    const w = makeWorld();
    const b = pendingBusiness(w);
    live(w);
    const start = await openCheckout(w, b.owner);
    // The webhook settles between the callback's checks and its write
    const other = service<R>(w, 'settle_verified_payment', settleArgs(start, { p_settled_by: 'webhook' }));
    let webhook: R | null = null;
    const callback = await racing(w, null, async () => { webhook = await other; }, true)
      .call('settle_verified_payment', settleArgs(start, { p_settled_by: 'callback' }));
    expect(webhook!).toMatchObject({ settled: true, already_settled: false });
    expect(callback).toMatchObject({ settled: true, already_settled: true });
    expect(w.get<R>('SELECT settled_by FROM subscription_transactions WHERE id = ?', start.id).settled_by).toBe('webhook');
    expect(w.get<R>('SELECT COUNT(*) AS n FROM billing_receipts').n).toBe(1);
    expect(w.get<R>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'PAYMENT_SUCCEEDED'").n).toBe(1);
  });
});

describe('billing documents', () => {
  async function paidBusiness(w: World) {
    const b = pendingBusiness(w);
    live(w);
    w.run('UPDATE product_plan_versions SET setup_fee_minor = 100 WHERE id = ?', STANDARD_MONTHLY);
    const start = await openCheckout(w, b.owner);
    await service(w, 'settle_verified_payment', settleArgs(start));
    const inv = w.get<R>('SELECT * FROM billing_invoices WHERE transaction_id = ?', start.id);
    const rc = w.get<R>('SELECT * FROM billing_receipts WHERE transaction_id = ?', start.id);
    return { ...b, start, inv, rc };
  }

  it('lists this business documents, newest first, within the limit', async () => {
    const w = makeWorld();
    const p = await paidBusiness(w);
    const rows = await w.rpc<R[]>(p.owner, 'list_my_billing_documents', {});
    expect(rows).toEqual([{
      invoice_id: p.inv.id, invoice_number: p.inv.invoice_number, receipt_id: p.rc.id, receipt_number: p.rc.receipt_number, plan_name: 'Standard',
      billing_cycle: 'monthly', total_minor: 2250100, currency: 'NGN', status: 'paid', is_test_data: false, issued_at: p.inv.issued_at,
      paid_at: '2026-12-06T10:00:00.000Z', reference: p.start.reference, billing_email: null,
    }]);
    // A second paid invoice, issued later
    const second = await openCheckout(w, p.owner, STANDARD_ANNUAL);
    await service(w, 'settle_verified_payment', settleArgs(second));
    w.run("UPDATE billing_invoices SET issued_at = '2030-01-01T00:00:00.000Z' WHERE transaction_id = ?", second.id);
    const both = await w.rpc<R[]>(p.owner, 'list_my_billing_documents', { p_limit: 50 });
    expect(both.map((r) => r.reference)).toEqual([second.reference, p.start.reference]);
    expect(await w.rpc<R[]>(p.owner, 'list_my_billing_documents', { p_limit: 0 })).toHaveLength(1);
    expect(await w.rpc<R[]>(p.owner, 'list_my_billing_documents', { p_limit: null })).toHaveLength(1);
    // Members see them too; other businesses see nothing; anonymous callers are refused
    const manager = w.staff(p.store, 'manager');
    expect(await w.rpc<R[]>(manager, 'list_my_billing_documents', {})).toHaveLength(2);
    expect(await w.rpc(w.business('Other', 'Bola').owner, 'list_my_billing_documents', {})).toEqual([]);
    await expect(w.rpc(null, 'list_my_billing_documents', {})).rejects.toThrow('permission denied for function list_my_billing_documents');
  });

  it('opens one document by invoice or receipt number', async () => {
    const w = makeWorld();
    const p = await paidBusiness(w);
    const doc = await w.rpc<R>(p.owner, 'get_my_billing_document', { p_document_number: p.inv.invoice_number });
    expect(doc).toEqual({
      invoice_number: p.inv.invoice_number, status: 'paid', is_test_data: false, issued_at: p.inv.issued_at, paid_at: '2026-12-06T10:00:00.000Z',
      currency: 'NGN', subtotal_minor: 2250100, total_minor: 2250100, billing_email: null, business_name: 'Ada Stores', plan_name: 'Standard',
      billing_cycle: 'monthly', reference: p.start.reference,
      lines: [
        { line_type: 'subscription', description: 'Standard - monthly', quantity: 1, unit_amount_minor: 2250000, total_amount_minor: 2250000 },
        { line_type: 'setup_fee', description: 'Setup fee', quantity: 1, unit_amount_minor: 100, total_amount_minor: 100 },
      ],
      receipt: { receipt_number: p.rc.receipt_number, amount_minor: 2250100, currency: 'NGN', payment_mode: 'live', provider_reference: '991', is_test_data: false, paid_at: '2026-12-06T10:00:00.000Z' },
    });
    expect(await w.rpc(p.owner, 'get_my_billing_document', { p_document_number: p.rc.receipt_number })).toEqual(doc);
  });

  it('answers null for unknown numbers and for another business, the same way', async () => {
    const w = makeWorld();
    const p = await paidBusiness(w);
    const other = w.business('Other', 'Bola');
    expect(await w.rpc(other.owner, 'get_my_billing_document', { p_document_number: p.inv.invoice_number })).toBeNull();
    expect(await w.rpc(other.owner, 'get_my_billing_document', { p_document_number: p.rc.receipt_number })).toBeNull();
    expect(await w.rpc(p.owner, 'get_my_billing_document', { p_document_number: 'INV-NOPE' })).toBeNull();
    expect(await w.rpc(p.owner, 'get_my_billing_document', { p_document_number: '  ' })).toBeNull();
    await expect(w.rpc(null, 'get_my_billing_document', { p_document_number: p.inv.invoice_number })).rejects.toThrow('permission denied for function get_my_billing_document');
  });

  it('lets a platform admin read it, without the business name they are not a member of', async () => {
    const w = makeWorld();
    const p = await paidBusiness(w);
    const admin = w.user('Admin', { platformAdmin: true });
    const doc = await w.rpc<R>(admin, 'get_my_billing_document', { p_document_number: p.inv.invoice_number });
    expect(doc.invoice_number).toBe(p.inv.invoice_number);
    expect(doc.business_name).toBeNull();
    expect(doc.receipt.receipt_number).toBe(p.rc.receipt_number);
  });

  it('falls back to the payment reference only for the owner', async () => {
    const w = makeWorld();
    const p = await paidBusiness(w);
    w.run("UPDATE billing_invoices SET metadata = '{}' WHERE id = ?", p.inv.id);
    const manager = w.staff(p.store, 'manager');
    expect((await w.rpc<R>(p.owner, 'get_my_billing_document', { p_document_number: p.inv.invoice_number })).reference).toBe(p.start.reference);
    expect((await w.rpc<R>(manager, 'get_my_billing_document', { p_document_number: p.inv.invoice_number })).reference).toBeNull();
  });
});
