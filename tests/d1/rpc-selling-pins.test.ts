// Staff PINs, the cashier on a shared device, manager approvals, voids and
// refunds by PIN, and the smaller selling calls, on D1 (till.test, roles.test).
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';

type Pin = { ok: boolean; error?: string; user_id?: string; name?: string; role?: string; approval_id?: string; approver_name?: string; approved_by?: string; expires_at?: string; sale_id?: string; refund_id?: string };
const cash = (amount: number) => [{ method: 'cash', amount, verificationStatus: 'verified' }];

function setup() {
  const w = makeWorld();
  const { owner, store, org } = w.business('Roles Shop', 'Ada');
  const manager = w.staff(store, 'manager', 'Musa');
  const cashier = w.staff(store, 'cashier', 'Bayo');
  const officer = w.staff(store, 'inventory_officer', 'Ife');
  const milk = w.product(store, owner, { name: 'Peak Milk', price: 3200, cost: 2500, stock: 1000 });
  const sell = (who: string, qty = 1) => w.rpc<{ id: string; cashier_id: string; created_by: string }>(who, 'create_sale', { p_store_id: store, p_items: [{ productId: milk, quantity: qty }], p_payments: cash(3200 * qty) });
  const setPin = (user: string, pin: string, by = owner) => w.rpc(by, 'set_staff_pin', { p_store_id: store, p_user_id: user, p_pin: pin });
  const pinRpc = (who: string, name: string, args: Record<string, unknown>) => w.rpc<Pin>(who, name, { p_store_id: store, ...args });
  return { w, owner, store, org, manager, cashier, officer, milk, sell, setPin, pinRpc };
}

async function withPins() {
  const t = setup();
  await t.setPin(t.owner, '7391');
  await t.setPin(t.manager, '5502');
  await t.setPin(t.cashier, '4829');
  await t.setPin(t.officer, '6614');
  return t;
}

describe('staff PINs', () => {
  it('only managers set them, obvious or badly formed PINs are refused, and nobody can read them', async () => {
    const t = setup();
    await expect(t.setPin(t.cashier, '4829', t.cashier)).rejects.toThrow('Only an owner or manager can set PINs');
    await expect(t.setPin(t.cashier, '1234')).rejects.toThrow('Choose a less obvious PIN');
    await expect(t.setPin(t.cashier, '12a4')).rejects.toThrow('A PIN is 4 to 6 digits');
    await expect(t.setPin(t.cashier, '1234567')).rejects.toThrow('A PIN is 4 to 6 digits');
    const stranger = t.w.user('Stranger');
    await expect(t.setPin(stranger, '4829')).rejects.toThrow('This person is not active in this branch');
    await t.setPin(t.cashier, '4829');
    await t.setPin(t.owner, '7391');
    await expect(t.setPin(t.cashier, '7391')).rejects.toThrow('Someone else in this branch already uses that PIN. Choose another');
    // changing your own PIN to the same one is fine
    await t.setPin(t.cashier, '4829');
    const stored = t.w.get<{ pin_hash: string }>('SELECT pin_hash FROM staff_pins WHERE user_id = ?', t.cashier).pin_hash;
    expect(stored).toMatch(/^pbkdf2-sha256\$\d+\$/);
    expect(stored).not.toContain('4829');
    await expect(t.w.rpc(t.owner, '__query_staff_pins')).rejects.toThrow();
    expect(new Set(await t.w.rpc<string[]>(t.owner, 'staff_pin_status', { p_store_id: t.store }))).toEqual(new Set([t.cashier, t.owner]));
    expect(await t.w.rpc(t.cashier, 'staff_pin_status', { p_store_id: t.store })).toEqual([]);
  });

  it('clear_staff_pin removes the PIN and ends that person acting on any device', async () => {
    const t = await withPins();
    await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '4829' });
    await expect(t.w.rpc(t.cashier, 'clear_staff_pin', { p_store_id: t.store, p_user_id: t.cashier })).rejects.toThrow('Only an owner or manager can remove PINs');
    // the owner's device has Bayo (a cashier) acting, so a second owner-side account does it
    await t.w.rpc(t.manager, 'clear_staff_pin', { p_store_id: t.store, p_user_id: t.cashier });
    expect(t.w.get('SELECT count(*) AS n FROM staff_pins WHERE user_id = ?', t.cashier)).toEqual({ n: 0 });
    expect(await t.w.rpc(t.owner, 'current_cashier', { p_store_id: t.store })).toBeNull();
  });

  it('a PIN copied from Postgres (bcrypt) still works, and is stored again as PBKDF2', async () => {
    const t = setup();
    // crypt('4829', gen_salt('bf', 8)) from the Postgres reference database
    t.w.run('INSERT INTO staff_pins (store_id, user_id, pin_hash) VALUES (?, ?, ?)', t.store, t.cashier, '$2a$08$Hu/8m4QVpWxxIuwrfNSCT.EEsiAlaYuPMoxpf7l9Anso2U4kK9Guy');
    const wrong = await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '4828' });
    expect(wrong.ok).toBe(false);
    const who = await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '4829' });
    expect(who).toMatchObject({ ok: true, user_id: t.cashier });
    expect(t.w.get<{ pin_hash: string }>('SELECT pin_hash FROM staff_pins WHERE user_id = ?', t.cashier).pin_hash).toMatch(/^pbkdf2-sha256\$/);
    // (the owner's device now has Bayo acting, so the manager sets it)
    await expect(t.setPin(t.manager, '4829', t.manager)).rejects.toThrow(/already uses/);
  });
});

describe('identify_cashier, current_cashier, clear_cashier', () => {
  it("the owner's account on a shared phone: Bayo identifies, the sale is his, and he acts with a cashier's permissions", async () => {
    const t = await withPins();
    const who = await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '4829' });
    expect(who).toEqual({ ok: true, user_id: t.cashier, name: 'Bayo', role: 'cashier' });
    expect(await t.w.rpc(t.owner, 'current_cashier', { p_store_id: t.store })).toMatchObject({ user_id: t.cashier, name: 'Bayo', role: 'cashier' });
    const s = await t.sell(t.owner);
    expect(s.cashier_id).toBe(t.cashier);
    expect(s.created_by).toBe(t.owner);
    // stock movements name who really sold
    expect(t.w.get('SELECT created_by, acting_user_id FROM inventory_movements WHERE source_id = ?', s.id)).toEqual({ created_by: t.owner, acting_user_id: t.cashier });
    await expect(t.w.rpc(t.owner, 'void_sale', { p_sale_id: s.id, p_reason: 'x' })).rejects.toThrow('Permission denied: sales:void required');
    expect(await t.w.rpc(t.owner, 'get_product_costs', { p_store_id: t.store })).toEqual([]);
    const log = t.w.get<{ resource_name: string; details: string }>("SELECT resource_name, details FROM audit_logs WHERE action = 'CASHIER_SWITCHED'");
    expect(log.resource_name).toBe('Bayo');
    expect(JSON.parse(log.details)).toEqual({ account: t.owner, acting_user: t.cashier });
  });

  it('going back to the owner needs a manager PIN; approvals are single-use and expire', async () => {
    const t = await withPins();
    await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '4829' });
    const msg = 'A manager or the owner needs to approve this with their PIN';
    await expect(t.w.rpc(t.owner, 'clear_cashier', { p_store_id: t.store })).rejects.toThrow(msg);
    const wrong = await t.pinRpc(t.owner, 'request_manager_override', { p_action: 'exit_register', p_pin: '0001' });
    expect(wrong).toEqual({ ok: false, error: 'That PIN is not right. 4 tries left' });
    const notMgr = await t.pinRpc(t.owner, 'request_manager_override', { p_action: 'exit_register', p_pin: '6614' });
    expect(notMgr).toEqual({ ok: false, error: 'That PIN belongs to someone who cannot approve this. Ask a manager or the owner' });
    const ok = await t.pinRpc(t.owner, 'request_manager_override', { p_action: 'exit_register', p_pin: '5502', p_context: { why: 'end of shift' } });
    expect(ok).toMatchObject({ ok: true, approver_name: 'Musa' });
    expect(Date.parse(ok.expires_at!)).toBeGreaterThan(Date.now() + 60_000);
    await t.w.rpc(t.owner, 'clear_cashier', { p_store_id: t.store, p_approval_id: ok.approval_id });
    expect(await t.w.rpc(t.owner, 'current_cashier', { p_store_id: t.store })).toBeNull();
    expect(await t.w.access(t.owner).can(t.store, 'reports:view')).toBe(true);
    // used once
    await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '4829' });
    await expect(t.w.rpc(t.owner, 'clear_cashier', { p_store_id: t.store, p_approval_id: ok.approval_id })).rejects.toThrow(msg);
    // expired
    const late = await t.pinRpc(t.owner, 'request_manager_override', { p_action: 'exit_register', p_pin: '5502' });
    t.w.run("UPDATE manager_approvals SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", late.approval_id);
    await expect(t.w.rpc(t.owner, 'clear_cashier', { p_store_id: t.store, p_approval_id: late.approval_id })).rejects.toThrow(msg);
    // the audit names both people
    const log = t.w.get<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'MANAGER_OVERRIDE' AND resource_id = ?", ok.approval_id);
    expect(JSON.parse(log.details)).toMatchObject({ action: 'exit_register', acting_name: 'Bayo', approver_name: 'Musa', acting_user: t.cashier, approver: t.manager, context: { why: 'end of shift' } });
  });

  it('a manager acting can go back without approval; outsiders and unknown actions are refused', async () => {
    const t = await withPins();
    await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '5502' });
    await t.w.rpc(t.owner, 'clear_cashier', { p_store_id: t.store });
    expect(await t.w.rpc(t.owner, 'current_cashier', { p_store_id: t.store })).toBeNull();
    const outsider = t.w.user('Chi');
    await expect(t.pinRpc(outsider, 'identify_cashier', { p_pin: '4829' })).rejects.toThrow('You cannot sell in this branch');
    await expect(t.pinRpc(outsider, 'request_manager_override', { p_action: 'void', p_pin: '5502' })).rejects.toThrow('You cannot work in this branch');
    await expect(t.pinRpc(t.cashier, 'request_manager_override', { p_action: 'dance', p_pin: '5502' })).rejects.toThrow('Unknown action');
  });

  it('5 wrong PINs lock PIN entry for that account', async () => {
    const t = await withPins();
    for (let i = 0; i < 4; i++) expect((await t.pinRpc(t.cashier, 'identify_cashier', { p_pin: '9999' })).ok).toBe(false);
    const fifth = await t.pinRpc(t.cashier, 'identify_cashier', { p_pin: '9999' });
    expect(fifth.error).toBe('Too many wrong PINs. PIN entry is locked for 5 minutes');
    await expect(t.pinRpc(t.cashier, 'identify_cashier', { p_pin: '4829' })).rejects.toThrow(/^Too many wrong PINs. Try again in 5 minute\(s\)$/);
    // a right PIN after fewer failures clears the count
    t.w.run('DELETE FROM pin_attempts');
    await t.pinRpc(t.cashier, 'identify_cashier', { p_pin: '9999' });
    await t.pinRpc(t.cashier, 'identify_cashier', { p_pin: '4829' });
    expect(t.w.get('SELECT count(*) AS n FROM pin_attempts')).toEqual({ n: 0 });
  });
});

describe('voids and refunds with a PIN', () => {
  it("a manager's PIN approves a void the cashier can't do, as that manager", async () => {
    const t = await withPins();
    const s = await t.sell(t.cashier);
    await expect(t.w.rpc(t.cashier, 'void_sale', { p_sale_id: s.id, p_reason: 'x' })).rejects.toThrow();
    await expect(t.w.rpc(t.cashier, 'void_sale_with_pin', { p_sale_id: s.id, p_reason: 'wrong item', p_pin: '4829' })).rejects.toThrow('That PIN belongs to someone who cannot approve this');
    const ok = await t.w.rpc<Pin>(t.cashier, 'void_sale_with_pin', { p_sale_id: s.id, p_reason: 'wrong item', p_pin: '7391' });
    expect(ok).toEqual({ ok: true, approved_by: 'Ada', sale_id: s.id });
    expect(t.w.get('SELECT status, voided_by, approved_by, cashier_id FROM sales WHERE id = ?', s.id)).toEqual({ status: 'voided', voided_by: t.owner, approved_by: t.owner, cashier_id: t.cashier });
    const appr = t.w.get<Record<string, unknown>>("SELECT * FROM manager_approvals WHERE action = 'void'");
    expect(appr).toMatchObject({ account_id: t.cashier, acting_user_id: t.cashier, approver_id: t.owner, used_for: s.id });
    expect(appr.used_at).toBeTruthy();
    const wrong = await t.w.rpc<Pin>(t.cashier, 'process_refund_with_pin', { p_sale_id: (await t.sell(t.cashier)).id, p_amount: 100, p_reason: 'goodwill', p_method: 'cash', p_items: null, p_pin: '0000' });
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toMatch(/^That PIN is not right/);
  });

  it("with Bayo acting on the owner's device, the PIN void runs with the manager's own role", async () => {
    const t = await withPins();
    await t.pinRpc(t.owner, 'identify_cashier', { p_pin: '4829' });
    const s = await t.sell(t.owner);
    const ok = await t.w.rpc<Pin>(t.owner, 'void_sale_with_pin', { p_sale_id: s.id, p_reason: 'customer left', p_pin: '5502' });
    expect(ok.ok).toBe(true);
    expect(t.w.get('SELECT voided_by, approved_by, cashier_id FROM sales WHERE id = ?', s.id)).toEqual({ voided_by: t.manager, approved_by: t.manager, cashier_id: t.cashier });
    expect(t.w.get("SELECT acting_user_id FROM inventory_movements WHERE source_type = 'sale_void'")).toEqual({ acting_user_id: t.manager });
  });

  it('a refund by PIN is made as the manager and names them', async () => {
    const t = await withPins();
    const s = await t.sell(t.cashier, 2);
    const item = t.w.get<{ id: string }>('SELECT id FROM sale_items WHERE sale_id = ?', s.id).id;
    const ok = await t.w.rpc<Pin>(t.cashier, 'process_refund_with_pin', { p_sale_id: s.id, p_amount: 3200, p_reason: 'spoilt', p_method: 'cash', p_items: [{ saleItemId: item, quantity: 1 }], p_pin: '5502' });
    expect(ok).toMatchObject({ ok: true, approved_by: 'Musa' });
    expect(t.w.get('SELECT created_by, approved_by, cashier_id, amount FROM refunds WHERE id = ?', ok.refund_id)).toEqual({ created_by: t.manager, approved_by: t.manager, cashier_id: t.manager, amount: 3200 });
    const ctx = JSON.parse(t.w.get<{ context: string }>("SELECT context FROM manager_approvals WHERE action = 'refund'").context);
    expect(ctx).toEqual({ sale_id: s.id, amount: 3200, reason: 'spoilt' });
    // a refund that fails rolls back the approval too
    await expect(t.w.rpc(t.cashier, 'process_refund_with_pin', { p_sale_id: s.id, p_amount: 99999, p_reason: 'x', p_method: 'cash', p_pin: '5502' })).rejects.toThrow('Refund amount exceeds the remaining refundable balance');
    expect(t.w.get("SELECT count(*) AS n FROM manager_approvals WHERE action = 'refund'")).toEqual({ n: 1 });
  });

  it('someone outside the branch is told the sale does not exist', async () => {
    const t = await withPins();
    const s = await t.sell(t.cashier);
    const outsider = t.w.user('Chi');
    await expect(t.w.rpc(outsider, 'void_sale_with_pin', { p_sale_id: s.id, p_reason: 'x', p_pin: '5502' })).rejects.toThrow('Sale not found');
    await expect(t.w.rpc(outsider, 'process_refund_with_pin', { p_sale_id: s.id, p_amount: 1, p_reason: 'x', p_method: 'cash', p_pin: '5502' })).rejects.toThrow('Sale not found');
  });
});

describe('payments, lists, names, pins and costs', () => {
  it('verify_sale_payment and list_pending_sale_payments', async () => {
    const t = setup();
    const s = await t.w.rpc<{ id: string; sale_number: string }>(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: t.milk, quantity: 1 }], p_payments: [{ method: 'transfer', amount: 3200, reference: 'T1', verificationStatus: 'pending' }] });
    const pending = await t.w.rpc<Record<string, unknown>[]>(t.manager, 'list_pending_sale_payments', { p_store_id: t.store });
    expect(pending).toHaveLength(1);
    expect(Object.keys(pending[0]).sort()).toEqual(['amount', 'created_at', 'id', 'method', 'reference', 'sale_id', 'sale_number']);
    expect(pending[0]).toMatchObject({ sale_id: s.id, sale_number: s.sale_number, method: 'transfer', amount: 3200, reference: 'T1' });
    await expect(t.w.rpc(t.cashier, 'list_pending_sale_payments', { p_store_id: t.store })).rejects.toThrow('Permission denied: sales:refund required');
    const id = pending[0].id as string;
    await expect(t.w.rpc(t.cashier, 'verify_sale_payment', { p_payment_id: id, p_status: 'verified' })).rejects.toThrow('Permission denied: sales:refund required');
    await expect(t.w.rpc(t.manager, 'verify_sale_payment', { p_payment_id: id, p_status: 'maybe' })).rejects.toThrow('Invalid verification status');
    await expect(t.w.rpc(t.manager, 'verify_sale_payment', { p_payment_id: 'nope', p_status: 'verified' })).rejects.toThrow('Payment not found');
    const v = await t.w.rpc<Record<string, unknown>>(t.manager, 'verify_sale_payment', { p_payment_id: id, p_status: 'verified' });
    expect(v).toMatchObject({ id, verification_status: 'verified', verified_by: t.manager });
    expect(v.verified_at).toBeTruthy();
    await expect(t.w.rpc(t.manager, 'verify_sale_payment', { p_payment_id: id, p_status: 'rejected' })).rejects.toThrow('Payment has already been verified');
    const log = t.w.get<{ actor_id: string; resource_name: string; changes: string; details: string }>("SELECT actor_id, resource_name, changes, details FROM audit_logs WHERE action = 'PAYMENT_VERIFIED'");
    expect(log).toMatchObject({ actor_id: t.manager, resource_name: s.sale_number });
    expect(JSON.parse(log.changes)).toEqual({ before: { verification_status: 'pending' }, after: { verification_status: 'verified' } });
    expect(JSON.parse(log.details)).toEqual({ method: 'transfer', amount: 3200 });
    expect(await t.w.rpc(t.manager, 'list_pending_sale_payments', { p_store_id: t.store })).toEqual([]);
  });

  it('list_recent_refunds: newest first, with who made them, limited', async () => {
    const t = setup();
    const s = await t.sell(t.owner, 3);
    for (const amount of [100, 200, 300]) await t.w.rpc(t.owner, 'process_refund', { p_sale_id: s.id, p_amount: amount, p_reason: `r${amount}`, p_method: 'cash' });
    const rows = await t.w.rpc<Record<string, unknown>[]>(t.owner, 'list_recent_refunds', { p_store_id: t.store, p_limit: 2 });
    expect(rows).toHaveLength(2);
    expect(Object.keys(rows[0]).sort()).toEqual(['amount', 'created_at', 'created_by_email', 'id', 'method', 'reason', 'sale_id', 'sale_number']);
    expect(rows[0].created_by_email).toMatch(/@shop\.test$/);
    expect((await t.w.rpc<unknown[]>(t.owner, 'list_recent_refunds', { p_store_id: t.store })).length).toBe(3);
    await expect(t.w.rpc(t.cashier, 'list_recent_refunds', { p_store_id: t.store })).rejects.toThrow('Permission denied: sales:refund required');
  });

  it('sale_cashier_name', async () => {
    const t = setup();
    const s = await t.sell(t.cashier);
    expect(await t.w.rpc(t.owner, 'sale_cashier_name', { p_sale_id: s.id })).toBe('Bayo');
    t.w.run('UPDATE users SET first_name = NULL WHERE id = ?', t.cashier);
    expect(await t.w.rpc(t.owner, 'sale_cashier_name', { p_sale_id: s.id })).toBe('Staff member');
    await expect(t.w.rpc(t.officer, 'sale_cashier_name', { p_sale_id: s.id })).rejects.toThrow('Sale not found or permission denied');
    await expect(t.w.rpc(t.owner, 'sale_cashier_name', { p_sale_id: 'nope' })).rejects.toThrow('Sale not found or permission denied');
  });

  it('set_product_favourite: owners and managers pin products', async () => {
    const t = setup();
    expect(await t.w.rpc(t.manager, 'set_product_favourite', { p_product_id: t.milk, p_favourite: true })).toBe(true);
    expect(t.w.get('SELECT is_favourite FROM products WHERE id = ?', t.milk)).toEqual({ is_favourite: 1 });
    expect(await t.w.rpc(t.owner, 'set_product_favourite', { p_product_id: t.milk, p_favourite: null })).toBe(false);
    await expect(t.w.rpc(t.cashier, 'set_product_favourite', { p_product_id: t.milk, p_favourite: true })).rejects.toThrow('Only an owner or manager can pin products');
    await expect(t.w.rpc(t.owner, 'set_product_favourite', { p_product_id: 'nope', p_favourite: true })).rejects.toThrow('Only an owner or manager can pin products');
  });

  it('get_product_costs: cost:view only', async () => {
    const t = setup();
    expect(await t.w.rpc(t.officer, 'get_product_costs', { p_store_id: t.store })).toEqual([{ product_id: t.milk, cost_price: 2500 }]);
    expect(await t.w.rpc(t.manager, 'get_product_costs', { p_store_id: t.store })).toHaveLength(1);
    expect(await t.w.rpc(t.cashier, 'get_product_costs', { p_store_id: t.store })).toEqual([]);
  });

  it('a support session (impersonation) cannot sell or pin', async () => {
    const t = setup();
    t.w.run("INSERT INTO impersonation_sessions (admin_user_id, target_user_id, target_org_id, status, expires_at, reason) VALUES (?, ?, ?, 'active', '2999-01-01T00:00:00.000Z', 'help')", t.owner, t.cashier, t.org);
    await expect(t.sell(t.owner)).rejects.toThrow('Impersonation is read-only');
    await expect(t.w.rpc(t.owner, 'set_product_favourite', { p_product_id: t.milk, p_favourite: true })).rejects.toThrow('Impersonation is read-only');
  });
});
