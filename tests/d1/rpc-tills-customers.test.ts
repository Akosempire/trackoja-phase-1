// Customer credit and loyalty, the customer triggers (migrations/0120_tills.sql)
// and the branch settings switches, on D1. Wholesaler cases from
// supabase/tests/wholesalers.test.mjs.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { runQuery } from '../../workers/api/src/data/query';
import { Tx } from '../../workers/api/src/rpc/kit';

type R = Record<string, any>;
const direct = (w: World, userId: string, spec: R) => runQuery(w.access(userId), spec as never);

/** D1 runs one batch at a time; the test shim needs the same for calls sent together */
function serializeBatches(w: World) {
  const batch = w.db.batch.bind(w.db);
  let chain: Promise<unknown> = Promise.resolve();
  w.db.batch = ((list: Parameters<typeof batch>[0]) => {
    const next = chain.then(() => batch(list));
    chain = next.catch(() => undefined);
    return next;
  }) as typeof batch;
}

function setup() {
  const w = makeWorld();
  serializeBatches(w);
  const biz = w.business('Oja Stores', 'Ada');
  const manager = w.staff(biz.store, 'manager', 'Kemi');
  const cashier = w.staff(biz.store, 'cashier', 'Bayo');
  const outsider = w.business('Other Shop', 'Chi').owner;
  const customer = (name = 'Chidi Stores', extra: { balance?: number; points?: number; phone?: string | null; active?: boolean } = {}) => {
    const id = w.id('customer');
    w.run('INSERT INTO customers (id, store_id, name, phone, balance, loyalty_points, is_active, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, biz.store, name, extra.phone ?? null, extra.balance ?? 0, extra.points ?? 0, extra.active ?? true, biz.owner);
    return id;
  };
  const audits = (action: string) => w.rows<R>('SELECT * FROM audit_logs WHERE action = ? ORDER BY rowid', action);
  return { w, ...biz, manager, cashier, outsider, customer, audits };
}

describe('adjust_customer_credit', () => {
  it('a payment lowers the balance, an adjustment moves it either way; both are logged', async () => {
    const t = setup();
    const c = t.customer('Chidi', { balance: 5000 });
    const after = await t.w.rpc<R>(t.manager, 'adjust_customer_credit', { p_customer_id: c, p_amount: 1200.5, p_type: 'payment', p_notes: 'Cash at the door' });
    expect(after).toMatchObject({ id: c, store_id: t.store, name: 'Chidi', balance: 3799.5, is_active: true, is_wholesaler: false });
    const up = await t.w.rpc<R>(t.owner, 'adjust_customer_credit', { p_customer_id: c, p_amount: 200, p_type: 'adjustment' });
    expect(up.balance).toBe(3999.5);
    const down = await t.w.rpc<R>(t.owner, 'adjust_customer_credit', { p_customer_id: c, p_amount: -999.5, p_type: 'adjustment', p_notes: null });
    expect(down.balance).toBe(3000);
    const ledger = t.w.rows<R>('SELECT type, amount, balance_before, balance_after, source_type, notes, created_by FROM customer_credit_transactions WHERE customer_id = ? ORDER BY rowid', c);
    expect(ledger).toEqual([
      { type: 'payment', amount: -1200.5, balance_before: 5000, balance_after: 3799.5, source_type: 'manual', notes: 'Cash at the door', created_by: t.manager },
      { type: 'adjustment', amount: 200, balance_before: 3799.5, balance_after: 3999.5, source_type: 'manual', notes: null, created_by: t.owner },
      { type: 'adjustment', amount: -999.5, balance_before: 3999.5, balance_after: 3000, source_type: 'manual', notes: null, created_by: t.owner },
    ]);
    const logs = t.audits('CUSTOMER_CREDIT_ADJUSTED');
    expect(logs).toHaveLength(3);
    expect(logs[0]).toMatchObject({ actor_id: t.manager, store_id: t.store, resource_type: 'customer', resource_id: c, resource_name: 'Chidi' });
    expect(JSON.parse(logs[0].details)).toEqual({ type: 'payment', amount: -1200.5, balance_before: 5000, balance_after: 3799.5, notes: 'Cash at the door' });
    // the balance change is also a customer update, as in Postgres
    expect(t.audits('CUSTOMER_UPDATED')).toHaveLength(3);
  });

  it('checks the type, the customer, the permission and the amount, in that order', async () => {
    const t = setup();
    const c = t.customer();
    const call = (who: string | null, args: R) => t.w.rpc(who, 'adjust_customer_credit', { p_customer_id: c, p_amount: 100, p_type: 'payment', ...args });
    await expect(call(null, {})).rejects.toThrow('Authentication required');
    await expect(call(t.owner, { p_type: 'sale_credit' })).rejects.toThrow('Invalid credit transaction type');
    await expect(call(t.owner, { p_customer_id: 'missing' })).rejects.toThrow('Customer not found');
    await expect(call(t.cashier, {})).rejects.toThrow('Permission denied: customer:manage_credit required');
    await expect(call(t.outsider, {})).rejects.toThrow('Permission denied: customer:manage_credit required');
    for (const bad of [0, -5, null]) await expect(call(t.owner, { p_amount: bad })).rejects.toThrow('Payment amount must be greater than zero');
    for (const bad of [0, null]) await expect(call(t.owner, { p_type: 'adjustment', p_amount: bad })).rejects.toThrow('Adjustment amount cannot be zero');
    expect(t.w.get<R>('SELECT count(*) AS c FROM customer_credit_transactions').c).toBe(0);
  });

  it('payments recorded at the same moment both count', async () => {
    const t = setup();
    const c = t.customer('Chidi', { balance: 1000 });
    await Promise.all([1, 2, 3].map(() => t.w.rpc(t.owner, 'adjust_customer_credit', { p_customer_id: c, p_amount: 100, p_type: 'payment' })));
    expect(t.w.get<R>('SELECT balance FROM customers WHERE id = ?', c).balance).toBe(700);
    expect(t.w.rows<R>('SELECT balance_after FROM customer_credit_transactions ORDER BY rowid').map((r) => r.balance_after)).toEqual([900, 800, 700]);
  });

  it('is refused in a read-only support session', async () => {
    const t = setup();
    const c = t.customer();
    const admin = t.w.user('Support', { platformAdmin: true });
    t.w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", t.store, admin, t.w.roleId('manager'));
    t.w.run("INSERT INTO impersonation_sessions (admin_user_id, target_user_id, target_org_id, reason, status, expires_at) VALUES (?, ?, ?, 'help', 'active', '2099-01-01T00:00:00.000Z')", admin, t.owner, t.org);
    await expect(t.w.rpc(admin, 'adjust_customer_credit', { p_customer_id: c, p_amount: 100, p_type: 'payment' })).rejects.toThrow('Impersonation is read-only');
    await expect(t.w.rpc(admin, 'adjust_customer_loyalty', { p_customer_id: c, p_points: 5, p_type: 'adjustment' })).rejects.toThrow('Impersonation is read-only');
  });
});

describe('adjust_customer_loyalty', () => {
  it('redeems and adjusts points, logging each change', async () => {
    const t = setup();
    const c = t.customer('Chidi', { points: 50 });
    expect((await t.w.rpc<R>(t.manager, 'adjust_customer_loyalty', { p_customer_id: c, p_points: -20, p_type: 'redeem', p_notes: 'Free drink' })).loyalty_points).toBe(30);
    expect((await t.w.rpc<R>(t.owner, 'adjust_customer_loyalty', { p_customer_id: c, p_points: 15, p_type: 'adjustment' })).loyalty_points).toBe(45);
    expect(t.w.rows<R>('SELECT type, points, points_before, points_after, source_type, notes FROM customer_loyalty_transactions ORDER BY rowid')).toEqual([
      { type: 'redeem', points: -20, points_before: 50, points_after: 30, source_type: 'manual', notes: 'Free drink' },
      { type: 'adjustment', points: 15, points_before: 30, points_after: 45, source_type: 'manual', notes: null },
    ]);
    const logs = t.audits('CUSTOMER_LOYALTY_ADJUSTED');
    expect(logs).toHaveLength(2);
    expect(JSON.parse(logs[0].details)).toEqual({ type: 'redeem', points: -20, points_before: 50, points_after: 30, notes: 'Free drink' });
    expect(logs[0]).toMatchObject({ actor_id: t.manager, resource_name: 'Chidi' });
  });

  it('refuses bad input, strangers and overdrawing', async () => {
    const t = setup();
    const c = t.customer('Chidi', { points: 10 });
    const call = (who: string | null, args: R) => t.w.rpc(who, 'adjust_customer_loyalty', { p_customer_id: c, p_points: -5, p_type: 'redeem', ...args });
    await expect(call(null, {})).rejects.toThrow('Authentication required');
    await expect(call(t.owner, { p_type: 'earn' })).rejects.toThrow('Invalid loyalty transaction type');
    for (const bad of [0, null]) await expect(call(t.owner, { p_points: bad })).rejects.toThrow('Points delta cannot be zero');
    await expect(call(t.owner, { p_points: 1.5 })).rejects.toThrow('invalid input syntax for type integer');
    await expect(call(t.owner, { p_points: 5 })).rejects.toThrow('Redemptions must use a negative points delta');
    await expect(call(t.owner, { p_customer_id: 'missing' })).rejects.toThrow('Customer not found');
    await expect(call(t.cashier, {})).rejects.toThrow('Permission denied: customer:manage_credit required');
    await expect(call(t.owner, { p_points: -11 })).rejects.toThrow('Insufficient loyalty points balance');
    await expect(call(t.owner, { p_points: -11, p_type: 'adjustment' })).rejects.toThrow('Insufficient loyalty points balance');
    expect(t.w.get<R>('SELECT loyalty_points FROM customers WHERE id = ?', c).loyalty_points).toBe(10);
  });

  it('two redemptions at once cannot take more points than there are', async () => {
    const t = setup();
    const c = t.customer('Chidi', { points: 10 });
    // both calls read 10 points before either writes
    const results = await Promise.allSettled([1, 2].map(() => t.w.rpc(t.owner, 'adjust_customer_loyalty', { p_customer_id: c, p_points: -8, p_type: 'redeem' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason.message).toBe('Insufficient loyalty points balance');
    expect(t.w.get<R>('SELECT loyalty_points FROM customers WHERE id = ?', c).loyalty_points).toBe(2);
  });

  it('a customer deleted between the read and the write is "Customer not found", with nothing written', async () => {
    const t = setup();
    const c = t.customer('Chidi', { points: 10, balance: 500 });
    const batch = t.w.db.batch.bind(t.w.db);
    // delete the customer just before each call's batch runs
    t.w.db.batch = ((list: Parameters<typeof batch>[0]) => {
      t.w.run('DELETE FROM customers WHERE id = ?', c);
      return batch(list);
    }) as typeof batch;
    await expect(t.w.rpc(t.owner, 'adjust_customer_loyalty', { p_customer_id: c, p_points: -5, p_type: 'redeem' })).rejects.toThrow('Customer not found');
    t.w.run('INSERT INTO customers (id, store_id, name, balance, created_by) VALUES (?, ?, ?, 500, ?)', c, t.store, 'Chidi', t.owner);
    await expect(t.w.rpc(t.owner, 'adjust_customer_credit', { p_customer_id: c, p_amount: 100, p_type: 'payment' })).rejects.toThrow('Customer not found');
    t.w.db.batch = batch;
    expect(t.w.get<R>('SELECT count(*) AS c FROM customer_credit_transactions').c).toBe(0);
    expect(t.w.get<R>('SELECT count(*) AS c FROM customer_loyalty_transactions').c).toBe(0);
  });
});

describe('get_customer_balances_summary', () => {
  it('adds up active customers only, as a one-row table', async () => {
    const t = setup();
    t.customer('A', { balance: 1500.25, points: 10 });
    t.customer('B', { balance: 0, points: 5 });
    t.customer('C', { balance: -200, points: 0 });
    t.customer('Gone', { balance: 9999, points: 99, active: false });
    expect(await t.w.rpc(t.manager, 'get_customer_balances_summary', { p_store_id: t.store }))
      .toEqual([{ total_receivables: 1300.25, customers_with_balance: 1, total_loyalty_points: 15 }]);
    const empty = t.w.business('Empty');
    expect(await t.w.rpc(empty.owner, 'get_customer_balances_summary', { p_store_id: empty.store }))
      .toEqual([{ total_receivables: 0, customers_with_balance: 0, total_loyalty_points: 0 }]);
  });

  it('needs reports:view', async () => {
    const t = setup();
    await expect(t.w.rpc(null, 'get_customer_balances_summary', { p_store_id: t.store })).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.cashier, 'get_customer_balances_summary', { p_store_id: t.store })).rejects.toThrow('Permission denied: reports:view required');
    await expect(t.w.rpc(t.outsider, 'get_customer_balances_summary', { p_store_id: t.store })).rejects.toThrow('Permission denied: reports:view required');
  });
});

describe('log_credit_reminder', () => {
  it('logs who sent a reminder, on which channel, and the balance then', async () => {
    const t = setup();
    const c = t.customer('Chidi', { balance: 4500 });
    expect(await t.w.rpc(t.cashier, 'log_credit_reminder', { p_customer_id: c, p_channel: 'whatsapp' })).toBeNull();
    await t.w.rpc(t.owner, 'log_credit_reminder', { p_customer_id: c });
    await t.w.rpc(t.owner, 'log_credit_reminder', { p_customer_id: c, p_channel: 'x'.repeat(30) });
    const logs = t.audits('CREDIT_REMINDER_SENT');
    expect(logs[0]).toMatchObject({ actor_id: t.cashier, org_id: t.org, store_id: t.store, resource_type: 'customer', resource_id: c, resource_name: 'Chidi' });
    expect(JSON.parse(logs[0].details)).toEqual({ channel: 'whatsapp', balance: 4500 });
    expect(JSON.parse(logs[1].details).channel).toBe('whatsapp');
    expect(JSON.parse(logs[2].details).channel).toBe('x'.repeat(20));
  });

  it('only for customers of your own branches', async () => {
    const t = setup();
    const c = t.customer();
    await expect(t.w.rpc(null, 'log_credit_reminder', { p_customer_id: c })).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.outsider, 'log_credit_reminder', { p_customer_id: c })).rejects.toThrow('Customer not found');
    await expect(t.w.rpc(t.owner, 'log_credit_reminder', { p_customer_id: 'missing' })).rejects.toThrow('Customer not found');
  });
});

describe('customer triggers', () => {
  it('only an owner or manager marks a customer as a wholesaler (wholesalers.test.mjs)', async () => {
    const t = setup();
    const chidi = t.customer('Chidi Stores', { phone: '08030000000' });
    const update = (who: string, values: R) => direct(t.w, who, { table: 'customers', action: 'update', values, filters: [{ column: 'id', op: 'eq', value: chidi }] });
    // the cashier can't edit customers at all here, or is refused: either way it stays off
    await update(t.cashier, { is_wholesaler: true }).catch((e: Error) => expect(e.message).toMatch(/owner or manager|permission/));
    expect(t.w.get<R>('SELECT is_wholesaler FROM customers WHERE id = ?', chidi).is_wholesaler).toBe(0);
    await expect(direct(t.w, t.cashier, { table: 'customers', action: 'insert', values: { store_id: t.store, name: 'Fake wholesaler', is_wholesaler: true, created_by: t.cashier } }))
      .rejects.toThrow('Only an owner or manager can mark a customer as a wholesaler');
    await update(t.manager, { is_wholesaler: true });
    expect(t.w.get<R>('SELECT is_wholesaler FROM customers WHERE id = ?', chidi).is_wholesaler).toBe(1);
    // a cashier may still add an ordinary customer
    await direct(t.w, t.cashier, { table: 'customers', action: 'insert', values: { store_id: t.store, name: 'Walk-in', created_by: t.cashier } });
  });

  it('the guard also covers TrackOja code acting for someone, and a cashier acting on a manager\'s account', async () => {
    const t = setup();
    const c = t.customer();
    await expect(new Tx(t.w.db, t.cashier).sql('UPDATE customers SET is_wholesaler = 1 WHERE id = ?', c).run())
      .rejects.toThrow('Only an owner or manager can mark a customer as a wholesaler');
    // a shared phone signed in as the manager, with Bayo identified: Bayo's role counts
    t.w.run("INSERT INTO till_acting_cashiers (store_id, account_id, cashier_id, expires_at) VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')", t.store, t.manager, t.cashier);
    await expect(new Tx(t.w.db, t.manager).sql('UPDATE customers SET is_wholesaler = 1 WHERE id = ?', c).run())
      .rejects.toThrow('Only an owner or manager can mark a customer as a wholesaler');
    // other changes from a cashier are not affected, and system copies (no acting user) pass
    await new Tx(t.w.db, t.cashier).sql("UPDATE customers SET notes = 'pays on Friday' WHERE id = ?", c).run();
    await new Tx(t.w.db).sql('UPDATE customers SET is_wholesaler = 1 WHERE id = ?', c).run();
  });

  it('a business whose trial ended can\'t mark wholesalers', async () => {
    const t = setup();
    const c = t.customer();
    t.w.run("UPDATE organization_products SET source = 'trial', status = 'trialing', trial_started_at = '2026-01-01T00:00:00.000Z', trial_ends_at = '2026-01-15T00:00:00.000Z' WHERE org_id = ?", t.org);
    t.w.run("INSERT OR REPLACE INTO platform_settings (key, value) VALUES ('billing.payment_system', '\"LIVE\"')");
    await expect(new Tx(t.w.db, t.owner).sql('UPDATE customers SET is_wholesaler = 1 WHERE id = ?', c).run())
      .rejects.toThrow('Only an owner or manager can mark a customer as a wholesaler');
  });

  it('created, updated and deleted customers are logged once each', async () => {
    const t = setup();
    const r = await direct(t.w, t.cashier, { table: 'customers', action: 'insert', values: { store_id: t.store, name: 'Ngozi', phone: '0803', created_by: t.cashier }, returning: true });
    const id = (r.data as R[])[0].id;
    const created = t.audits('CUSTOMER_CREATED');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actor_id: t.cashier, org_id: t.org, store_id: t.store, resource_id: id, resource_name: 'Ngozi' });
    expect(JSON.parse(created[0].details)).toMatchObject({ id, name: 'Ngozi', phone: '0803', balance: 0, loyalty_points: 0, is_active: true, is_wholesaler: false, created_by: t.cashier });

    await direct(t.w, t.manager, { table: 'customers', action: 'update', values: { name: 'Ngozi A.' }, filters: [{ column: 'id', op: 'eq', value: id }] });
    const updated = t.audits('CUSTOMER_UPDATED');
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ actor_id: t.manager, resource_name: 'Ngozi A.' });
    const changes = JSON.parse(updated[0].changes);
    expect(changes.before.name).toBe('Ngozi');
    expect(changes.after.name).toBe('Ngozi A.');
    expect(changes.after).not.toHaveProperty('updated_at');
    expect(changes.after.is_active).toBe(true);

    await direct(t.w, t.owner, { table: 'customers', action: 'delete', filters: [{ column: 'id', op: 'eq', value: id }] });
    const deleted = t.audits('CUSTOMER_DELETED');
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ actor_id: t.owner, store_id: t.store, resource_id: id, resource_name: 'Ngozi A.' });
    expect(JSON.parse(deleted[0].details).name).toBe('Ngozi A.');
  });

  it('copies with no acting user make no audit rows; deleting a branch with customers still works', async () => {
    const t = setup();
    const before = t.w.get<R>('SELECT count(*) AS c FROM audit_logs').c;
    t.customer('Imported', { balance: 100 });
    t.w.run("UPDATE customers SET name = 'Imported 2'");
    expect(t.w.get<R>('SELECT count(*) AS c FROM audit_logs').c).toBe(before);
    const other = t.w.business('Gone Shop');
    t.w.run("INSERT INTO customers (store_id, name, created_by) VALUES (?, 'Last', ?)", other.store, other.owner);
    await new Tx(t.w.db, other.owner).sql('DELETE FROM stores WHERE id = ?', other.store).run();
    expect(t.w.get<R>("SELECT count(*) AS c FROM customers WHERE name = 'Last'").c).toBe(0);
  });

  it('a sale on credit is not a credit adjustment: only payment and adjustment rows are logged, as the Postgres WHEN clause had it', async () => {
    const t = setup();
    const c = t.customer('Chidi');
    t.w.run('UPDATE customers SET credit_limit = 100000 WHERE id = ?', c);
    const milk = t.w.product(t.store, t.owner, { price: 3200, stock: 10 });
    await t.w.rpc(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: milk, quantity: 1 }], p_payments: [{ method: 'credit', amount: 3200 }], p_customer_id: c });
    expect(t.w.get<R>("SELECT count(*) AS c FROM customer_credit_transactions WHERE type = 'sale_credit'").c).toBe(1);
    expect(t.audits('CUSTOMER_CREDIT_ADJUSTED')).toHaveLength(0);
    // ledger rows of other types written by TrackOja code are skipped too
    await new Tx(t.w.db, t.owner).sql(`INSERT INTO customer_credit_transactions (store_id, customer_id, type, amount, balance_before, balance_after, source_type, created_by)
      VALUES (?, ?, 'sale_void', -100, 3200, 3100, 'sale_refund', ?)`, t.store, c, t.owner).run();
    await new Tx(t.w.db, t.owner).sql(`INSERT INTO customer_loyalty_transactions (store_id, customer_id, type, points, points_before, points_after, source_type, created_by)
      VALUES (?, ?, 'earn', 5, 0, 5, 'sale', ?)`, t.store, c, t.owner).run();
    expect(t.audits('CUSTOMER_CREDIT_ADJUSTED')).toHaveLength(0);
    expect(t.audits('CUSTOMER_LOYALTY_ADJUSTED')).toHaveLength(0);
    // a payment is logged
    await t.w.rpc(t.owner, 'adjust_customer_credit', { p_customer_id: c, p_amount: 100, p_type: 'payment' });
    expect(t.audits('CUSTOMER_CREDIT_ADJUSTED')).toHaveLength(1);
  });
});

describe('branch settings', () => {
  it('set_bank_details: owner or manager, all three parts or none, 10-digit account', async () => {
    const t = setup();
    const read = () => t.w.get<R>('SELECT bank_name, bank_account_number, bank_account_name FROM store_settings WHERE store_id = ?', t.store);
    expect(await t.w.rpc(t.manager, 'set_bank_details', { p_store_id: t.store, p_bank_name: ' GTBank ', p_account_number: '012 345 6789', p_account_name: 'Ada Supermarket' })).toBeNull();
    expect(read()).toEqual({ bank_name: 'GTBank', bank_account_number: '0123456789', bank_account_name: 'Ada Supermarket' });
    await expect(t.w.rpc(t.owner, 'set_bank_details', { p_store_id: t.store, p_bank_name: 'GTBank', p_account_number: '12345', p_account_name: 'Ada' })).rejects.toThrow('An account number has 10 digits');
    await expect(t.w.rpc(t.owner, 'set_bank_details', { p_store_id: t.store, p_bank_name: 'GTBank', p_account_number: '0123456789', p_account_name: '' })).rejects.toThrow('Enter the bank, the account number and the account name');
    await expect(t.w.rpc(t.cashier, 'set_bank_details', { p_store_id: t.store, p_bank_name: 'X', p_account_number: '0123456789', p_account_name: 'Y' })).rejects.toThrow('Only an owner or manager can change this');
    await t.w.rpc(t.owner, 'set_bank_details', { p_store_id: t.store, p_bank_name: null, p_account_number: null, p_account_name: null });
    expect(read()).toEqual({ bank_name: null, bank_account_number: null, bank_account_name: null });
  });

  it('set_discount_limit: owner or manager, 0 to 100 or none', async () => {
    const t = setup();
    expect(await t.w.rpc(t.manager, 'set_discount_limit', { p_store_id: t.store, p_percent: 15 })).toBeNull();
    expect(t.w.get<R>('SELECT discount_limit_percent FROM store_settings WHERE store_id = ?', t.store).discount_limit_percent).toBe(15);
    await t.w.rpc(t.owner, 'set_discount_limit', { p_store_id: t.store, p_percent: null });
    expect(t.w.get<R>('SELECT discount_limit_percent FROM store_settings WHERE store_id = ?', t.store).discount_limit_percent).toBeNull();
    for (const bad of [-1, 101]) await expect(t.w.rpc(t.owner, 'set_discount_limit', { p_store_id: t.store, p_percent: bad })).rejects.toThrow('Enter a percentage from 0 to 100');
    for (const who of [t.cashier, t.outsider, null]) await expect(t.w.rpc(who, 'set_discount_limit', { p_store_id: t.store, p_percent: 10 })).rejects.toThrow('Only an owner or manager can change this');
  });

  it('set_auto_print_receipt: returns what was set; null means off', async () => {
    const t = setup();
    expect(await t.w.rpc(t.owner, 'set_auto_print_receipt', { p_store_id: t.store, p_on: false })).toBe(false);
    expect(t.w.get<R>('SELECT auto_print_receipt FROM store_settings WHERE store_id = ?', t.store).auto_print_receipt).toBe(0);
    expect(await t.w.rpc(t.manager, 'set_auto_print_receipt', { p_store_id: t.store, p_on: true })).toBe(true);
    expect(await t.w.rpc(t.manager, 'set_auto_print_receipt', { p_store_id: t.store, p_on: null })).toBe(false);
    await expect(t.w.rpc(t.cashier, 'set_auto_print_receipt', { p_store_id: t.store, p_on: true })).rejects.toThrow('Only an owner or manager can change this');
  });

  it('set_daily_email and get_daily_email', async () => {
    const t = setup();
    expect(await t.w.rpc(t.cashier, 'get_daily_email', { p_store_id: t.store })).toBe(true);
    expect(await t.w.rpc(t.owner, 'set_daily_email', { p_store_id: t.store, p_on: false })).toBe(false);
    expect(await t.w.rpc(t.owner, 'get_daily_email', { p_store_id: t.store })).toBe(false);
    // null means on
    expect(await t.w.rpc(t.manager, 'set_daily_email', { p_store_id: t.store, p_on: null })).toBe(true);
    expect(await t.w.rpc(t.owner, 'get_daily_email', { p_store_id: t.store })).toBe(true);
    await expect(t.w.rpc(t.cashier, 'set_daily_email', { p_store_id: t.store, p_on: false })).rejects.toThrow('Only an owner or manager can change this');
    // not a member: nothing
    expect(await t.w.rpc(t.outsider, 'get_daily_email', { p_store_id: t.store })).toBeNull();
    expect(await t.w.rpc(null, 'get_daily_email', { p_store_id: t.store })).toBeNull();
    // a branch without settings: on, and setting it adds them
    t.w.run('DELETE FROM store_settings WHERE store_id = ?', t.store);
    expect(await t.w.rpc(t.owner, 'get_daily_email', { p_store_id: t.store })).toBe(true);
    await t.w.rpc(t.owner, 'set_daily_email', { p_store_id: t.store, p_on: false });
    expect(t.w.get<R>('SELECT daily_email, require_open_till FROM store_settings WHERE store_id = ?', t.store)).toEqual({ daily_email: 0, require_open_till: 1 });
  });
});
