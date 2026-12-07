// Moniepoint POS checkout on D1: create_pending_pos_sale and
// create_pos_payment_attempt (as the signed-in person), then the server-only
// claim, record and settle steps, the payment audit triggers and the
// Moniepoint reversal guard; and abandon_payment_attempt.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';
import { serviceRpcs } from '../../workers/api/src/rpc/devices';

type R = Record<string, any>;

function addDevice(w: World, store: string, by: string, d: { type?: string; provider?: string | null; serial?: string | null } = {}) {
  const id = w.id('device');
  w.run("INSERT INTO devices (id, store_id, name, type, provider, serial_number, status, created_by) VALUES (?, ?, 'Terminal', ?, ?, ?, 'active', ?)",
    id, store, d.type ?? 'payment_terminal', d.provider === undefined ? 'moniepoint' : d.provider, d.serial === undefined ? `SN-${id}` : d.serial, by);
  return id;
}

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
  const biz = w.business('POS Shop', 'Ada');
  const cashier = w.staff(biz.store, 'cashier', 'Bayo');
  const manager = w.staff(biz.store, 'manager', 'Kemi');
  const outsider = w.business('Other Shop', 'Chi').owner;
  const terminal = addDevice(w, biz.store, biz.owner, { serial: 'P260001' });
  w.run(`INSERT INTO merchant_provider_connections (org_id, provider, environment, auth_mode, credential_ciphertext, credential_iv, status, erp_enabled_confirmed_at, created_by, updated_by)
    VALUES (?, 'moniepoint', 'live', 'client', 'c', 'iv', 'configured', '2026-12-01T00:00:00.000Z', ?, ?)`, biz.org, biz.owner, biz.owner);
  const milk = w.product(biz.store, biz.owner, { name: 'Peak Milk', price: 3200, stock: 10 });
  const bread = w.product(biz.store, biz.owner, { name: 'Agege Bread', price: 1200, stock: 50 });
  const svc = w.access(null);
  let keys = 0;
  const key = () => `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}`;
  const pending = (who: string, items: unknown[], extra: R = {}) =>
    w.rpc<R>(who, 'create_pending_pos_sale', { p_store_id: biz.store, p_items: items, p_checkout_key: extra.key ?? key(), ...extra.args });
  const attempt = (who: string, saleId: string, extra: R = {}) =>
    w.rpc<R>(who, 'create_pos_payment_attempt', { p_sale_id: saleId, p_terminal_id: terminal, p_request_key: key(), ...extra });
  /** a pending sale with an attempt that has been sent to the terminal */
  async function sent(items: unknown[] = [{ productId: milk, quantity: 2 }]) {
    const sale = await pending(cashier, items);
    const a = await attempt(cashier, sale.id);
    const amount = Math.round(Number(sale.total) * 100);
    await serviceRpcs.claim_pos_payment_send(svc, { p_attempt_id: a.id, p_provider_amount: amount });
    await serviceRpcs.record_pos_send_result(svc, { p_attempt_id: a.id, p_status: 'pending' });
    return { sale, attempt: a, amount };
  }
  const status = (a: R, amount: number, extra: R = {}) => ({
    p_attempt_id: a.id, p_merchant_reference: a.merchant_reference, p_terminal_serial: 'P260001', p_request_amount: amount, p_actual_amount: amount,
    p_processing_status: 'PROCESSED', p_response_code: '00', p_provider_reference: `MP-${a.id}`, p_actual_payment_method: 'CARD_PURCHASE', p_approved: true, ...extra,
  });
  const settle = (args: R) => serviceRpcs.settle_pos_payment_attempt(svc, args) as Promise<R>;
  return { w, ...biz, cashier, manager, outsider, terminal, milk, bread, svc, key, pending, attempt, sent, status, settle };
}

const stock = (t: ReturnType<typeof setup>, id: string) => Number(t.w.get<R>('SELECT stock_qty FROM products WHERE id = ?', id).stock_qty);

describe('create_pending_pos_sale', () => {
  it('saves the basket as a pending sale without moving stock; the same key gives it back', async () => {
    const t = setup();
    t.w.run('UPDATE products SET tax_rate = 7.5 WHERE id = ?', t.bread);
    const key = t.key();
    const items = [{ productId: t.milk, quantity: 2, discountAmount: 400 }, { productId: t.bread, quantity: 1 }];
    const s = await t.pending(t.cashier, items, { key, args: { p_discount_total: 100 } });
    expect(s).toMatchObject({ store_id: t.store, sale_number: '1', status: 'pending_payment', checkout_key: key, created_by: t.cashier, cashier_id: t.cashier,
      subtotal: 7600, discount_total: 500, tax_total: 90, total: 7190, amount_paid: 0, order_type: 'standard', table_number: null });
    const lines = t.w.rows<R>('SELECT product_id, product_name, quantity, unit_price, tax_rate, tax_amount, discount_amount, line_total FROM sale_items WHERE sale_id = ? ORDER BY product_name', s.id);
    expect(lines).toEqual([
      { product_id: t.bread, product_name: 'Agege Bread', quantity: 1, unit_price: 1200, tax_rate: 7.5, tax_amount: 90, discount_amount: 0, line_total: 1290 },
      { product_id: t.milk, product_name: 'Peak Milk', quantity: 2, unit_price: 3200, tax_rate: 0, tax_amount: 0, discount_amount: 400, line_total: 6000 },
    ]);
    expect(stock(t, t.milk)).toBe(10);
    expect(t.w.get<R>('SELECT count(*) AS n FROM sale_payments').n).toBe(0);

    const again = await t.pending(t.cashier, [...items].reverse(), { key, args: { p_discount_total: 100 } });
    expect(again.id).toBe(s.id);
    await expect(t.pending(t.cashier, [{ productId: t.milk, quantity: 3 }], { key })).rejects.toThrow('Checkout key belongs to a different pending basket');
    await expect(t.pending(t.cashier, items, { key, args: { p_discount_total: 0 } })).rejects.toThrow('Checkout key belongs to a different pending basket');
    await expect(t.pending(t.manager, items, { key, args: { p_discount_total: 100 } })).rejects.toThrow('Checkout key belongs to another user');
    const next = await t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }]);
    expect(next.sale_number).toBe('2');
  });

  it('two tabs sending the same checkout key at once get one sale', async () => {
    const t = setup();
    const key = t.key();
    const items = [{ productId: t.milk, quantity: 1 }];
    const [a, b] = await Promise.all([t.pending(t.cashier, items, { key }), t.pending(t.cashier, items, { key })]);
    expect(a.id).toBe(b.id);
    expect(t.w.get<R>('SELECT count(*) AS n FROM sales').n).toBe(1);
  });

  it('keeps a table number only for dine-in, and takes the customer details', async () => {
    const t = setup();
    t.w.run("INSERT INTO customers (id, store_id, name, phone, created_by) VALUES ('cust_1', ?, 'Mrs Bisi', '0803', ?)", t.store, t.owner);
    const dine = await t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }], { args: { p_order_type: 'dine_in', p_table_number: '  T4  ', p_customer_id: 'cust_1' } });
    expect(dine).toMatchObject({ order_type: 'dine_in', table_number: 'T4', customer_id: 'cust_1', customer_name: 'Mrs Bisi', customer_phone: '0803' });
    const take = await t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }], { args: { p_order_type: 'takeaway', p_table_number: 'T4' } });
    expect(take.table_number).toBeNull();
  });

  it('refuses what Postgres refused, with the same words', async () => {
    const t = setup();
    const m = [{ productId: t.milk, quantity: 1 }];
    await expect(t.pending(t.w.business('X').owner, m)).rejects.toThrow('Permission denied: sales:create required');
    await expect(t.w.rpc(null, 'create_pending_pos_sale', { p_store_id: t.store, p_items: m, p_checkout_key: t.key() })).rejects.toThrow('Permission denied: sales:create required');
    await expect(t.w.rpc(t.cashier, 'create_pending_pos_sale', { p_store_id: t.store, p_items: m })).rejects.toThrow('Checkout key is required');
    await expect(t.pending(t.cashier, [])).rejects.toThrow('A checkout needs 1 to 100 items');
    await expect(t.pending(t.cashier, Array.from({ length: 101 }, () => ({ productId: t.milk, quantity: 1 })))).rejects.toThrow('A checkout needs 1 to 100 items');
    await expect(t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }, { productId: t.milk, quantity: 2 }])).rejects.toThrow('A checkout cannot repeat the same product');
    await expect(t.pending(t.cashier, [{ quantity: 1 }])).rejects.toThrow('A checkout cannot repeat the same product');
    await expect(t.pending(t.cashier, m, { args: { p_discount_total: -1 } })).rejects.toThrow('Discount cannot be negative');
    await expect(t.pending(t.cashier, m, { args: { p_order_type: 'drive_through' } })).rejects.toThrow('Invalid order type');
    await expect(t.pending(t.cashier, [{ productId: t.milk }])).rejects.toThrow('Each item needs a product and quantity');
    await expect(t.pending(t.cashier, [{ productId: t.milk, quantity: 0 }])).rejects.toThrow('Invalid item quantity or discount');
    await expect(t.pending(t.cashier, [{ productId: t.milk, quantity: 1, discountAmount: -5 }])).rejects.toThrow('Invalid item quantity or discount');
    await expect(t.pending(t.cashier, [{ productId: 'nope', quantity: 1 }])).rejects.toThrow('An item is unavailable in this store');
    await expect(t.pending(t.cashier, [{ productId: t.milk, quantity: 11 }])).rejects.toThrow('Insufficient stock for Peak Milk');
    await expect(t.pending(t.cashier, [{ productId: t.milk, quantity: 1, discountAmount: 3201 }])).rejects.toThrow('Item discount exceeds its price');
    await expect(t.pending(t.cashier, m, { args: { p_discount_total: 3201 } })).rejects.toThrow('Discount exceeds the sale subtotal');
    await expect(t.pending(t.cashier, m, { args: { p_discount_total: 3200 } })).rejects.toThrow('Sale total must be greater than zero');
    await expect(t.pending(t.cashier, m, { args: { p_customer_id: 'nope' } })).rejects.toThrow('Customer not found in this store');
    t.w.run('UPDATE store_settings SET require_customer_for_sale = 1 WHERE store_id = ?', t.store);
    await expect(t.pending(t.cashier, m)).rejects.toThrow('A customer is required for this sale');
    t.w.run('UPDATE store_settings SET require_customer_for_sale = 0, allow_negative_stock = 1 WHERE store_id = ?', t.store);
    expect((await t.pending(t.cashier, [{ productId: t.milk, quantity: 11 }])).total).toBe(35200);
    t.w.run("UPDATE stores SET currency = 'USD' WHERE id = ?", t.store);
    await expect(t.pending(t.cashier, m)).rejects.toThrow('This business cannot accept NGN POS payments');
    t.w.run("UPDATE stores SET currency = 'NGN' WHERE id = ?", t.store);
    t.w.run("UPDATE organization_products SET expires_at = '2020-01-01T00:00:00.000Z' WHERE org_id = ?", t.org);
    await expect(t.pending(t.cashier, m)).rejects.toThrow('An active TrackOja subscription is required for POS checkout');
  });

  it('needs an open till when the branch requires one', async () => {
    const t = setup();
    t.w.run('UPDATE store_settings SET require_open_till = 1 WHERE store_id = ?', t.store);
    await expect(t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }])).rejects.toThrow(/Open the till/);
  });
});

describe('create_pos_payment_attempt', () => {
  it('creates one attempt per sale and request key, and audits it', async () => {
    const t = setup();
    const sale = await t.pending(t.cashier, [{ productId: t.milk, quantity: 2 }]);
    const key = t.key();
    const a = await t.w.rpc<R>(t.cashier, 'create_pos_payment_attempt', { p_sale_id: sale.id, p_terminal_id: t.terminal, p_request_key: key });
    expect(a).toMatchObject({ org_id: t.org, store_id: t.store, sale_id: sale.id, terminal_id: t.terminal, terminal_serial: 'P260001', provider: 'moniepoint',
      payment_method: 'any', expected_amount: 6400, currency: 'NGN', request_key: key, environment: 'live', status: 'created', initiated_by: t.cashier, provider_amount: null });
    expect(a.merchant_reference).toMatch(new RegExp(`^TRKOJA-${sale.id.replace(/-/g, '')}-[0-9A-F]{12}$`));
    const audit = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'PAYMENT_INITIATED'");
    expect(audit).toMatchObject({ actor_id: t.cashier, resource_id: a.id, resource_name: a.merchant_reference });
    expect(JSON.parse(audit.details)).toEqual({ provider: 'moniepoint', sale_id: sale.id, terminal_id: t.terminal, status: 'created', amount: 6400, environment: 'live' });
    // the open attempt comes back for any request key
    expect((await t.attempt(t.cashier, sale.id)).id).toBe(a.id);
  });

  it('a request key used for another sale is refused', async () => {
    const t = setup();
    const s1 = await t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }]);
    const s2 = await t.pending(t.cashier, [{ productId: t.bread, quantity: 1 }]);
    const key = t.key();
    const a = await t.attempt(t.cashier, s1.id, { p_request_key: key });
    t.w.run("UPDATE merchant_payment_attempts SET status = 'failed' WHERE id = ?", a.id);
    expect((await t.attempt(t.cashier, s1.id, { p_request_key: key })).id).toBe(a.id);
    await expect(t.attempt(t.cashier, s2.id, { p_request_key: key })).rejects.toThrow('Request key belongs to another sale');
  });

  it('refuses what Postgres refused', async () => {
    const t = setup();
    const sale = await t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }]);
    await expect(t.w.rpc(null, 'create_pos_payment_attempt', { p_sale_id: sale.id, p_terminal_id: t.terminal, p_request_key: t.key() })).rejects.toThrow('Authentication and request key required');
    await expect(t.w.rpc(t.cashier, 'create_pos_payment_attempt', { p_sale_id: sale.id, p_terminal_id: t.terminal })).rejects.toThrow('Authentication and request key required');
    await expect(t.attempt(t.cashier, sale.id, { p_payment_method: 'cash' })).rejects.toThrow('Invalid POS payment method');
    await expect(t.attempt(t.cashier, sale.id, { p_environment: 'test' })).rejects.toThrow('Invalid payment environment');
    await expect(t.attempt(t.cashier, 'nope')).rejects.toThrow('Sale not found or permission denied');
    await expect(t.attempt(t.outsider, sale.id)).rejects.toThrow('Sale not found or permission denied');
    const other = t.w.staff(t.store, 'cashier', 'Ngozi');
    await expect(t.attempt(other, sale.id)).rejects.toThrow('This pending sale belongs to another cashier');
    await expect(t.attempt(t.cashier, sale.id, { p_environment: 'sandbox' })).rejects.toThrow('Sandbox payments are restricted to sandbox businesses');
    const printer = addDevice(t.w, t.store, t.owner, { type: 'printer', provider: null, serial: null });
    await expect(t.attempt(t.cashier, sale.id, { p_terminal_id: printer })).rejects.toThrow('Choose an active Moniepoint terminal in this branch');
    const noSerial = addDevice(t.w, t.store, t.owner, { serial: null });
    await expect(t.attempt(t.cashier, sale.id, { p_terminal_id: noSerial })).rejects.toThrow('Choose an active Moniepoint terminal in this branch');
    t.w.run('UPDATE merchant_provider_connections SET erp_enabled_confirmed_at = NULL');
    await expect(t.attempt(t.cashier, sale.id)).rejects.toThrow('Moniepoint POS needs a configured connection and ERP integration');
    t.w.run("UPDATE merchant_provider_connections SET erp_enabled_confirmed_at = '2026-12-01T00:00:00.000Z'");
    t.w.run("UPDATE merchant_payment_providers SET active = 0 WHERE key = 'moniepoint'");
    await expect(t.attempt(t.cashier, sale.id)).rejects.toThrow('Moniepoint POS is not available on this platform');
    t.w.run("UPDATE merchant_payment_providers SET active = 1 WHERE key = 'moniepoint'");
    t.w.run("UPDATE organization_products SET status = 'expired' WHERE org_id = ?", t.org);
    await expect(t.attempt(t.cashier, sale.id)).rejects.toThrow('An active TrackOja subscription is required for POS checkout');
    t.w.run("UPDATE organization_products SET status = 'active' WHERE org_id = ?", t.org);
    // a manager (sales:refund) may take over another cashier's pending sale
    expect((await t.attempt(t.manager, sale.id)).status).toBe('created');
    const done = await t.w.rpc<R>(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: t.bread, quantity: 1 }], p_payments: [{ method: 'cash', amount: 1200 }] });
    await expect(t.attempt(t.owner, done.id)).rejects.toThrow('Sale is not awaiting a POS payment');
  });
});

describe('server-only POS steps', () => {
  it('the app gets the Postgres refusal for every server-only call', async () => {
    const t = setup();
    for (const name of ['claim_pos_payment_send', 'claim_pos_status_check', 'record_pos_send_result', 'record_pos_status_unavailable', 'record_pos_reconciliation_error', 'settle_pos_payment_attempt']) {
      await expect(t.w.rpc(t.owner, name, { p_attempt_id: 'x' })).rejects.toThrow('Service role required');
    }
    await expect(t.w.rpc(t.owner, 'abandon_payment_attempt', { p_reference: 'x' })).rejects.toThrow('permission denied for function abandon_payment_attempt');
  });

  it('claims a send once, records the result, and spaces status checks five seconds apart', async () => {
    const t = setup();
    const sale = await t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }]);
    const a = await t.attempt(t.cashier, sale.id);
    await expect(serviceRpcs.claim_pos_payment_send(t.svc, { p_attempt_id: a.id, p_provider_amount: 0 })).rejects.toThrow('Invalid provider amount');
    const claimed = await serviceRpcs.claim_pos_payment_send(t.svc, { p_attempt_id: a.id, p_provider_amount: 320000 }) as R;
    expect(claimed).toMatchObject({ id: a.id, status: 'sending', provider_amount: 320000 });
    expect(await serviceRpcs.claim_pos_payment_send(t.svc, { p_attempt_id: a.id, p_provider_amount: 320000 })).toBeNull();

    await expect(serviceRpcs.record_pos_send_result(t.svc, { p_attempt_id: a.id, p_status: 'successful' })).rejects.toThrow('Invalid send result');
    const sent = await serviceRpcs.record_pos_send_result(t.svc, { p_attempt_id: a.id, p_status: 'pending', p_failure_code: null }) as R;
    expect(sent).toMatchObject({ status: 'pending', failure_code: null });
    expect(sent.sent_at).not.toBeNull();
    expect(await serviceRpcs.record_pos_send_result(t.svc, { p_attempt_id: a.id, p_status: 'failed' })).toBeNull();
    expect(t.w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'PAYMENT_REQUEST_SENT' AND actor_id IS NULL").n).toBe(1);

    expect(await serviceRpcs.claim_pos_status_check(t.svc, { p_attempt_id: a.id })).toBe(true);
    expect(await serviceRpcs.claim_pos_status_check(t.svc, { p_attempt_id: a.id })).toBe(false);
    t.w.run("UPDATE merchant_payment_attempts SET last_checked_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", a.id);
    expect(await serviceRpcs.claim_pos_status_check(t.svc, { p_attempt_id: a.id })).toBe(true);

    const unresolved = await serviceRpcs.record_pos_status_unavailable(t.svc, { p_attempt_id: a.id }) as R;
    expect(unresolved).toMatchObject({ status: 'unresolved', failure_code: 'STATUS_UNAVAILABLE' });
    const review = await serviceRpcs.record_pos_reconciliation_error(t.svc, { p_attempt_id: a.id }) as R;
    expect(review).toMatchObject({ status: 'reconciliation_required', failure_code: 'SETTLEMENT_RPC_FAILED' });
    // no longer open: the attempt comes back as it is
    expect(await serviceRpcs.record_pos_status_unavailable(t.svc, { p_attempt_id: a.id })).toMatchObject({ status: 'reconciliation_required' });
    expect(await serviceRpcs.record_pos_status_unavailable(t.svc, { p_attempt_id: 'nope' })).toBeNull();
  });

  it('a send that failed outright records why, cut to 80 characters', async () => {
    const t = setup();
    const sale = await t.pending(t.cashier, [{ productId: t.milk, quantity: 1 }]);
    const a = await t.attempt(t.cashier, sale.id);
    await serviceRpcs.claim_pos_payment_send(t.svc, { p_attempt_id: a.id, p_provider_amount: 320000 });
    const r = await serviceRpcs.record_pos_send_result(t.svc, { p_attempt_id: a.id, p_status: 'failed', p_failure_code: 'X'.repeat(100) }) as R;
    expect(r).toMatchObject({ status: 'failed', sent_at: null });
    expect(r.failure_code).toHaveLength(80);
  });
});

describe('settle_pos_payment_attempt', () => {
  it('an approved payment completes the sale: stock, payment, loyalty, journal, audit', async () => {
    const t = setup();
    t.w.run("INSERT INTO customers (id, store_id, name, created_by) VALUES ('cust_1', ?, 'Mrs Bisi', ?)", t.store, t.owner);
    t.w.run('UPDATE store_settings SET loyalty_enabled = 1, loyalty_earn_rate = 0.01 WHERE store_id = ?', t.store);
    t.w.run('UPDATE products SET tax_rate = 7.5 WHERE id = ?', t.milk);
    const sale = await t.pending(t.cashier, [{ productId: t.milk, quantity: 2 }], { args: { p_customer_id: 'cust_1', p_order_type: 'takeaway' } });
    expect(sale.total).toBe(6880);
    const a = await t.attempt(t.cashier, sale.id);
    await serviceRpcs.claim_pos_payment_send(t.svc, { p_attempt_id: a.id, p_provider_amount: 688000 });
    await serviceRpcs.record_pos_send_result(t.svc, { p_attempt_id: a.id, p_status: 'pending' });

    const r = await t.settle(t.status(a, 688000, { p_actual_payment_method: 'POS_TRANSFER' }));
    expect(r).toMatchObject({ status: 'successful', actual_amount: 6880, actual_payment_method: 'transfer', provider_reference: `MP-${a.id}`,
      provider_processing_status: 'PROCESSED', provider_response_code: '00', failure_code: null });
    expect(r.completed_at).not.toBeNull();
    const s = t.w.get<R>('SELECT * FROM sales WHERE id = ?', sale.id);
    expect(s).toMatchObject({ status: 'completed', amount_paid: 6880, change_due: 0, loyalty_points_earned: 68, order_status: 'new' });
    expect(stock(t, t.milk)).toBe(8);
    const mv = t.w.get<R>("SELECT * FROM inventory_movements WHERE source_id = ? AND movement_type = 'sale'", sale.id);
    expect(mv).toMatchObject({ quantity: -2, quantity_before: 10, quantity_after: 8, created_by: t.cashier, source_type: 'sale' });
    const pay = t.w.get<R>('SELECT * FROM sale_payments WHERE sale_id = ?', sale.id);
    expect(pay).toMatchObject({ id: r.sale_payment_id, method: 'transfer', amount: 6880, reference: `MP-${a.id}`, verification_status: 'verified', verified_by: null, provider: 'moniepoint', merchant_attempt_id: a.id });
    expect(t.w.get<R>("SELECT loyalty_points FROM customers WHERE id = 'cust_1'").loyalty_points).toBe(68);
    expect(t.w.get<R>("SELECT * FROM customer_loyalty_transactions WHERE source_id = ?", sale.id)).toMatchObject({ type: 'earn', points: 68, points_before: 0, points_after: 68 });
    expect(t.w.rows<R>('SELECT debit_account, credit_account, amount FROM merchant_journal_entries WHERE attempt_id = ? ORDER BY credit_account', a.id)).toEqual([
      { debit_account: 'transfer_clearing', credit_account: 'sales_revenue', amount: 6400 },
      { debit_account: 'transfer_clearing', credit_account: 'tax_payable', amount: 480 },
    ]);
    expect(t.w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'PAYMENT_CONFIRMED' AND resource_id = ?", a.id).n).toBe(1);
    expect(t.w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'SALE_CREATED' AND resource_id = ?", sale.id).n).toBe(1);

    // a second status check changes nothing
    expect((await t.settle(t.status(a, 688000))).status).toBe('successful');
    expect(stock(t, t.milk)).toBe(8);
    await expect(t.settle({ p_attempt_id: 'nope' })).rejects.toThrow('Payment attempt not found');
  });

  it('two status checks settling at once complete the sale once', async () => {
    const t = setup();
    const { sale, attempt, amount } = await t.sent();
    const [x, y] = await Promise.all([t.settle(t.status(attempt, amount)), t.settle(t.status(attempt, amount))]);
    expect([x.status, y.status]).toEqual(['successful', 'successful']);
    expect(stock(t, t.milk)).toBe(8);
    expect(t.w.get<R>('SELECT count(*) AS n FROM sale_payments WHERE sale_id = ?', sale.id).n).toBe(1);
  });

  it('a paid Moniepoint sale cannot be voided or refunded in TrackOja', async () => {
    const t = setup();
    const { sale, attempt, amount } = await t.sent();
    await t.settle(t.status(attempt, amount));
    await expect(t.w.rpc(t.owner, 'void_sale', { p_sale_id: sale.id, p_reason: 'Wrong item' })).rejects.toThrow('A paid Moniepoint sale cannot be voided without payment reconciliation');
    await expect(t.w.rpc(t.owner, 'process_refund', { p_sale_id: sale.id, p_amount: 100, p_reason: 'Damaged', p_method: 'cash' }))
      .rejects.toThrow('Moniepoint refunds must be confirmed outside TrackOja before they can be recorded');
    expect(t.w.get<R>('SELECT status FROM sales WHERE id = ?', sale.id).status).toBe('completed');
  });

  it('anything that does not match what was sent goes to review', async () => {
    const t = setup();
    const cases: [R, string, string | null][] = [
      [{ p_terminal_serial: 'OTHER' }, 'reconciliation_required', 'PROVIDER_IDENTITY_MISMATCH'],
      [{ p_processing_status: 'PENDING' }, 'pending', null],
      [{ p_processing_status: 'CANCELLED', p_actual_amount: 0 }, 'cancelled', 'PROVIDER_CANCELLED'],
      [{ p_processing_status: 'CANCELLED' }, 'reconciliation_required', 'CANCELLED_WITH_AMOUNT'],
      [{ p_processing_status: 'FAILED' }, 'unresolved', 'STATUS_NOT_DECISIVE'],
      [{ p_approved: null }, 'unresolved', 'STATUS_NOT_DECISIVE'],
      [{ p_approved: false }, 'failed', 'PROVIDER_DECLINED'],
      [{ p_actual_amount: 1 }, 'reconciliation_required', 'AMOUNT_OR_REFERENCE_MISMATCH'],
      [{ p_provider_reference: '' }, 'reconciliation_required', 'AMOUNT_OR_REFERENCE_MISMATCH'],
      [{ p_actual_payment_method: 'USSD' }, 'reconciliation_required', 'UNKNOWN_PAYMENT_METHOD'],
    ];
    for (const [extra, status, code] of cases) {
      const { attempt, amount } = await t.sent([{ productId: t.bread, quantity: 1 }]);
      const r = await t.settle(t.status(attempt, amount, extra));
      expect([extra, r.status, r.failure_code]).toEqual([extra, status, code]);
      expect(r.last_checked_at).not.toBeNull();
    }
    expect(stock(t, t.bread)).toBe(50);
    expect(t.w.get<R>('SELECT count(*) AS n FROM sale_payments').n).toBe(0);
  });

  it('a sale that is no longer pending goes to review', async () => {
    const t = setup();
    const { sale, attempt, amount } = await t.sent();
    t.w.run("UPDATE sales SET status = 'voided' WHERE id = ?", sale.id);
    expect(await t.settle(t.status(attempt, amount))).toMatchObject({ status: 'reconciliation_required', failure_code: 'SALE_HAS_ANOTHER_PAYMENT' });
  });

  it('when completing the sale fails, the attempt is kept for review with an audit row', async () => {
    const t = setup();
    const { sale, attempt, amount } = await t.sent([{ productId: t.milk, quantity: 2 }]);
    t.w.run('UPDATE products SET stock_qty = 1 WHERE id = ?', t.milk);
    const r = await t.settle(t.status(attempt, amount));
    expect(r).toMatchObject({ status: 'reconciliation_required', failure_code: 'FINALIZATION_FAILED', provider_processing_status: 'PROCESSED', provider_reference: `MP-${attempt.id}` });
    expect(t.w.get<R>('SELECT status FROM sales WHERE id = ?', sale.id).status).toBe('pending_payment');
    expect(t.w.get<R>('SELECT count(*) AS n FROM sale_payments').n).toBe(0);
    const audit = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'PAYMENT_RECONCILIATION_REQUIRED' AND details LIKE '%FINALIZATION_FAILED%'");
    expect(audit).toMatchObject({ actor_id: null, org_id: t.org, store_id: t.store, resource_id: attempt.id });
    expect(JSON.parse(audit.details)).toEqual({ code: 'FINALIZATION_FAILED', sale_id: sale.id });
  });

  it('takes identified stock (lots) with the sale', async () => {
    const t = setup();
    t.w.run(`INSERT INTO stock_lots (id, store_id, product_id, lot_type, identifier, qty_received, qty_available, created_by, lot_seq)
      VALUES ('lot_1', ?, ?, 'batch', 'B-1', 10, 10, ?, 1)`, t.store, t.milk, t.owner);
    const { sale, attempt, amount } = await t.sent([{ productId: t.milk, quantity: 3 }]);
    expect((await t.settle(t.status(attempt, amount))).status).toBe('successful');
    expect(t.w.get<R>("SELECT qty_available FROM stock_lots WHERE id = 'lot_1'").qty_available).toBe(7);
    expect(t.w.get<R>('SELECT lot_id FROM sale_items WHERE sale_id = ?', sale.id).lot_id).toBe('lot_1');
    expect(stock(t, t.milk)).toBe(7);
  });
});

describe('abandon_payment_attempt (server only)', () => {
  it('marks a pending Paystack checkout abandoned once; unknown references give null', async () => {
    const t = setup();
    const plan = t.w.get<R>("SELECT id FROM subscription_plans WHERE name = 'Starter'").id;
    t.w.run("INSERT INTO subscription_transactions (id, org_id, plan_id, reference, amount, created_by) VALUES ('st_1', ?, ?, 'REF-1', 5000, ?)", t.org, plan, t.owner);
    const r = await serviceRpcs.abandon_payment_attempt(t.svc, { p_reference: 'REF-1', p_reason: '  ' }) as R;
    expect(r).toMatchObject({ id: 'st_1', status: 'abandoned', failure_reason: 'Checkout could not be started', amount: 5000 });
    const again = await serviceRpcs.abandon_payment_attempt(t.svc, { p_reference: 'REF-1', p_reason: 'Other' }) as R;
    expect(again).toMatchObject({ status: 'abandoned', failure_reason: 'Checkout could not be started' });
    expect(await serviceRpcs.abandon_payment_attempt(t.svc, { p_reference: 'NOPE', p_reason: 'x' })).toBeNull();
  });
});
