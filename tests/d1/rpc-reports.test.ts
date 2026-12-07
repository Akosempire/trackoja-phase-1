// Reports area on D1: the sales reports, expenses, tailoring jobs and the daily
// email, with the cases from supabase/tests (roles, account) that touch them.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { serviceRpcs } from '../../workers/api/src/rpc/reports';

type R = Record<string, unknown>;
// 6 Dec 2026, 10:00 in Lagos (09:00 UTC)
const NOW = Date.parse('2026-12-06T09:00:00.000Z');
const cash = (amount: number) => [{ method: 'cash', amount, verificationStatus: 'verified' }];

/** D1 runs one batch at a time; the test shim needs the same for calls sent together */
function serializeBatches(w: ReturnType<typeof makeWorld>) {
  const batch = w.db.batch.bind(w.db);
  let chain: Promise<unknown> = Promise.resolve();
  w.db.batch = ((list: Parameters<typeof batch>[0]) => {
    const next = chain.then(() => batch(list));
    chain = next.catch(() => undefined);
    return next;
  }) as typeof batch;
}

function setup() {
  const w = makeWorld({ now: NOW });
  serializeBatches(w);
  const biz = w.business();
  // create_onboarding_business gives new stores the Lagos time zone
  w.run("UPDATE stores SET timezone = 'Africa/Lagos' WHERE id = ?", biz.store);
  const sell = (items: unknown[], payments: number | unknown[], extra: R = {}) =>
    w.rpc<R>(biz.owner, 'create_sale', { p_store_id: biz.store, p_items: items, p_payments: Array.isArray(payments) ? payments : cash(payments), ...extra });
  /** Moves a sale to a moment in time (create_sale stamps the real clock) */
  const at = (saleId: unknown, iso: string) => w.run('UPDATE sales SET created_at = ? WHERE id = ?', iso, saleId);
  return { w, ...biz, sell, at };
}

describe('sales reports', () => {
  async function day(t: ReturnType<typeof setup>) {
    const fanta = t.w.product(t.store, t.owner, { name: 'Fanta 50cl', sku: 'FAN', price: 500, cost: 380, stock: 100 });
    const rice = t.w.product(t.store, t.owner, { name: 'Rice 5kg', sku: 'RICE', price: 9000, cost: 7500, stock: 20 });
    // Three sales on 6 Dec in Lagos, one of them just after midnight Lagos time (23:30 UTC on the 5th)
    const s1 = await t.sell([{ productId: fanta, quantity: 4 }], 2000);
    t.at(s1.id, '2026-12-05T23:30:00.000Z');
    const s2 = await t.sell([{ productId: rice, quantity: 1 }, { productId: fanta, quantity: 2 }], [{ method: 'transfer', amount: 10000, verificationStatus: 'verified' }]);
    t.at(s2.id, '2026-12-06T08:00:00.000Z');
    const s3 = await t.sell([{ productId: fanta, quantity: 1 }], 1000); // change 500
    t.at(s3.id, '2026-12-06T08:30:00.000Z');
    // One sale late on 5 Dec Lagos time (22:59 UTC), outside the day
    const s4 = await t.sell([{ productId: rice, quantity: 2 }], 18000);
    t.at(s4.id, '2026-12-05T22:59:00.000Z');
    // One sale voided on the day
    const s5 = await t.sell([{ productId: fanta, quantity: 10 }], 5000);
    t.at(s5.id, '2026-12-06T08:45:00.000Z');
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: s5.id, p_reason: 'wrong item' });
    return { fanta, rice };
  }
  // The Lagos day 6 Dec 2026 as the app sends it
  const range = { p_date_from: '2026-12-06T00:00:00+01:00', p_date_to: '2026-12-07T00:00:00+01:00' };

  it('a summary counts completed sales in the Lagos day, and voids separately', async () => {
    const t = setup();
    await day(t);
    const r = await t.w.rpc<R[]>(t.owner, 'get_sales_summary', { p_store_id: t.store, ...range });
    expect(r).toEqual([{ total_revenue: 12500, discount_total: 0, tax_total: 0, transaction_count: 3, voided_count: 1, average_sale: 4166.67 }]);
    // a UTC-midnight range would have picked up the 22:59 UTC sale and dropped none of the others
    const utc = await t.w.rpc<R[]>(t.owner, 'get_sales_summary', { p_store_id: t.store, p_date_from: '2026-12-05T23:00:00.000Z', p_date_to: '2026-12-06T23:00:00.000Z' });
    expect(utc[0].total_revenue).toBe(12500);
    // bare dates are Lagos days too, as in the Africa/Lagos database
    const bare = await t.w.rpc<R[]>(t.owner, 'get_sales_summary', { p_store_id: t.store, p_date_from: '2026-12-06', p_date_to: '2026-12-07' });
    expect(bare[0].transaction_count).toBe(3);
  });

  it('an empty range gives zeros, not nulls', async () => {
    const t = setup();
    const r = await t.w.rpc<R[]>(t.owner, 'get_sales_summary', { p_store_id: t.store, ...range });
    expect(r).toEqual([{ total_revenue: 0, discount_total: 0, tax_total: 0, transaction_count: 0, voided_count: 0, average_sale: 0 }]);
    expect(await t.w.rpc(t.owner, 'get_sales_profit_summary', { p_store_id: t.store, ...range })).toEqual([{ gross_profit: 0 }]);
    expect(await t.w.rpc(t.owner, 'get_top_products', { p_store_id: t.store, ...range })).toEqual([]);
    expect(await t.w.rpc(t.owner, 'get_sales_by_payment_method', { p_store_id: t.store, ...range })).toEqual([]);
  });

  it('payment methods, top products and profit agree with the sales', async () => {
    const t = setup();
    const { fanta, rice } = await day(t);
    const pays = await t.w.rpc<R[]>(t.owner, 'get_sales_by_payment_method', { p_store_id: t.store, ...range });
    // payments as recorded (cash includes the 1000 handed over for a 500 sale)
    expect(pays).toEqual([{ method: 'transfer', amount: 10000, transaction_count: 1 }, { method: 'cash', amount: 3000, transaction_count: 2 }]);
    const top = await t.w.rpc<R[]>(t.owner, 'get_top_products', { p_store_id: t.store, ...range });
    expect(top).toEqual([
      { product_id: rice, product_name: 'Rice 5kg', sku: 'RICE', quantity_sold: 1, revenue: 9000 },
      { product_id: fanta, product_name: 'Fanta 50cl', sku: 'FAN', quantity_sold: 7, revenue: 3500 },
    ]);
    expect(await t.w.rpc<R[]>(t.owner, 'get_top_products', { p_store_id: t.store, ...range, p_limit: 1 })).toHaveLength(1);
    // (9000 - 7500) + 7 x (500 - 380)
    expect(await t.w.rpc(t.owner, 'get_sales_profit_summary', { p_store_id: t.store, ...range })).toEqual([{ gross_profit: 1500 + 7 * 120 }]);
  });

  it('discounts come off revenue and profit', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 1000, cost: 600, stock: 10 });
    // the app sends a line discount on the line and in the sale's discount total
    const s = await t.sell([{ productId: p, quantity: 2, discountAmount: 150 }], 1850, { p_discount_total: 150 });
    t.at(s.id, '2026-12-06T10:00:00.000Z');
    const sum = await t.w.rpc<R[]>(t.owner, 'get_sales_summary', { p_store_id: t.store, ...range });
    expect(sum[0]).toMatchObject({ total_revenue: 1850, discount_total: 150 });
    expect(await t.w.rpc(t.owner, 'get_sales_profit_summary', { p_store_id: t.store, ...range })).toEqual([{ gross_profit: 2000 - 150 - 1200 }]);
  });

  it('needs reports:view, with the Postgres messages', async () => {
    const t = setup();
    const cashier = t.w.staff(t.store, 'cashier');
    const manager = t.w.staff(t.store, 'manager');
    for (const name of ['get_sales_summary', 'get_sales_by_payment_method', 'get_top_products', 'get_sales_profit_summary']) {
      await expect(t.w.rpc(null, name, { p_store_id: t.store, ...range })).rejects.toThrow('Authentication required');
      await expect(t.w.rpc(cashier, name, { p_store_id: t.store, ...range })).rejects.toThrow('Permission denied: reports:view required');
      await expect(t.w.rpc(manager, name, { p_store_id: t.store, ...range })).resolves.toBeDefined();
    }
    // another business's owner sees nothing of this store
    const other = t.w.business('Kemi Mart', 'Kemi');
    await expect(t.w.rpc(other.owner, 'get_sales_summary', { p_store_id: t.store, ...range })).rejects.toThrow('Permission denied: reports:view required');
  });

  it("an owner with a cashier switched in can't read reports (roles test)", async () => {
    const t = setup();
    const cashier = t.w.staff(t.store, 'cashier');
    t.w.run("INSERT INTO till_acting_cashiers (account_id, store_id, cashier_id, set_at, expires_at) VALUES (?, ?, ?, '2026-12-06T08:00:00.000Z', '2099-01-01T00:00:00.000Z')", t.owner, t.store, cashier);
    await expect(t.w.rpc(t.owner, 'get_sales_summary', { p_store_id: t.store, ...range })).rejects.toThrow('Permission denied: reports:view required');
  });
});

describe('expenses', () => {
  it('records an expense, trimmed and rounded, dated today in Lagos, with an audit row', async () => {
    const t = setup();
    const e = await t.w.rpc<R>(t.owner, 'create_expense', { p_store_id: t.store, p_description: '  Diesel for generator ', p_amount: 12500.456, p_category: ' utilities ', p_payment_method: 'cash' });
    expect(e).toMatchObject({ description: 'Diesel for generator', amount: 12500.46, category: 'utilities', spent_on: '2026-12-06', payment_method: 'cash', recorded_by: t.owner, currency: 'NGN', store_id: t.store });
    const log = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'EXPENSE_RECORDED'");
    expect(log.resource_id).toBe(e.id);
    expect(JSON.parse(String(log.details))).toEqual({ amount: 12500.46, category: 'utilities', spent_on: '2026-12-06' });
    // blank category is 'other'
    const other = await t.w.rpc<R>(t.owner, 'create_expense', { p_store_id: t.store, p_description: 'Bags', p_amount: 300, p_category: '  ' });
    expect(other.category).toBe('other');
  });

  it('"today" is the Lagos day: 23:30 UTC on the 5th is already the 6th', async () => {
    const w = makeWorld({ now: Date.parse('2026-12-05T23:30:00.000Z') });
    const b = w.business();
    const e = await w.rpc<R>(b.owner, 'create_expense', { p_store_id: b.store, p_description: 'Fuel', p_amount: 100 });
    expect(e.spent_on).toBe('2026-12-06');
    await expect(w.rpc(b.owner, 'create_expense', { p_store_id: b.store, p_description: 'Fuel', p_amount: 100, p_spent_on: '2026-12-07' })).rejects.toThrow('An expense cannot be dated in the future');
  });

  it('refuses bad input with the Postgres messages', async () => {
    const t = setup();
    const base = { p_store_id: t.store, p_description: 'Rent', p_amount: 1000 };
    await expect(t.w.rpc(null, 'create_expense', base)).rejects.toThrow('Authentication required');
    await expect(t.w.rpc(t.owner, 'create_expense', { ...base, p_description: '   ' })).rejects.toThrow('Describe what the expense was for');
    await expect(t.w.rpc(t.owner, 'create_expense', { ...base, p_amount: 0 })).rejects.toThrow('An expense amount must be greater than zero');
    await expect(t.w.rpc(t.owner, 'create_expense', { ...base, p_amount: null })).rejects.toThrow('An expense amount must be greater than zero');
    await expect(t.w.rpc(t.owner, 'create_expense', { ...base, p_spent_on: '2026-12-07' })).rejects.toThrow('An expense cannot be dated in the future');
    await expect(t.w.rpc(t.owner, 'create_expense', { ...base, p_payment_method: 'bitcoin' })).rejects.toThrow('Unknown payment method: bitcoin');
    const other = t.w.business('Kemi Mart', 'Kemi');
    t.w.run("INSERT INTO suppliers (id, store_id, name, created_by) VALUES ('sup_k', ?, 'Kemi supplier', ?)", other.store, other.owner);
    await expect(t.w.rpc(t.owner, 'create_expense', { ...base, p_supplier_id: 'sup_k' })).rejects.toThrow('That supplier belongs to a different store');
    const cashier = t.w.staff(t.store, 'cashier');
    await expect(t.w.rpc(cashier, 'create_expense', base)).rejects.toThrow('Permission denied: expense:create required');
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM expenses').n).toBe(0);
  });

  it('lists and summarises by Lagos date, with supplier and recorder', async () => {
    const t = setup();
    t.w.run("INSERT INTO suppliers (id, store_id, name, created_by) VALUES ('sup_a', ?, 'Dangote depot', ?)", t.store, t.owner);
    const manager = t.w.staff(t.store, 'manager');
    await t.w.rpc(t.owner, 'create_expense', { p_store_id: t.store, p_description: 'Rent', p_amount: 6000, p_category: 'rent', p_spent_on: '2026-12-01' });
    await t.w.rpc(manager, 'create_expense', { p_store_id: t.store, p_description: 'Stock run', p_amount: 3000, p_category: 'stock', p_spent_on: '2026-12-05', p_supplier_id: 'sup_a', p_reference: 'INV-9' });
    await t.w.rpc(t.owner, 'create_expense', { p_store_id: t.store, p_description: 'Water', p_amount: 1000, p_category: 'utilities' });
    await t.w.rpc(t.owner, 'create_expense', { p_store_id: t.store, p_description: 'Old', p_amount: 999, p_category: 'rent', p_spent_on: '2026-11-30' });

    const list = await t.w.rpc<R[]>(manager, 'list_expenses', { p_store_id: t.store, p_from: '2026-12-01', p_to: '2026-12-06' });
    expect(list.map((e) => e.description)).toEqual(['Water', 'Stock run', 'Rent']);
    expect(Object.keys(list[0]).sort()).toEqual(['amount', 'category', 'created_at', 'currency', 'description', 'id', 'payment_method', 'recorded_by_email', 'reference', 'spent_on', 'supplier_id', 'supplier_name'].sort());
    expect(list[1]).toMatchObject({ supplier_id: 'sup_a', supplier_name: 'Dangote depot', reference: 'INV-9', amount: 3000, spent_on: '2026-12-05' });
    expect(list[1].recorded_by_email).toMatch(/^manager_/);
    expect(await t.w.rpc<R[]>(t.owner, 'list_expenses', { p_store_id: t.store, p_category: 'rent' })).toHaveLength(2);
    expect(await t.w.rpc<R[]>(t.owner, 'list_expenses', { p_store_id: t.store, p_limit: 1 })).toHaveLength(1);

    const summary = await t.w.rpc<R[]>(t.owner, 'expense_summary', { p_store_id: t.store, p_from: '2026-12-01', p_to: '2026-12-06' });
    expect(summary).toEqual([
      { category: 'rent', total: 6000, entry_count: 1, share: 60 },
      { category: 'stock', total: 3000, entry_count: 1, share: 30 },
      { category: 'utilities', total: 1000, entry_count: 1, share: 10 },
    ]);
    const all = await t.w.rpc<R[]>(t.owner, 'expense_summary', { p_store_id: t.store });
    expect(all[0]).toEqual({ category: 'rent', total: 6999, entry_count: 2, share: 63.6 });
    expect(await t.w.rpc(t.owner, 'expense_summary', { p_store_id: t.store, p_from: '2027-01-01' })).toEqual([]);

    const cashier = t.w.staff(t.store, 'cashier');
    await expect(t.w.rpc(cashier, 'list_expenses', { p_store_id: t.store })).rejects.toThrow('Permission denied: expense:view required');
    await expect(t.w.rpc(cashier, 'expense_summary', { p_store_id: t.store })).rejects.toThrow('Permission denied: expense:view required');
  });

  it('only the owner deletes an expense; the audit row outlives it', async () => {
    const t = setup();
    const manager = t.w.staff(t.store, 'manager');
    const e = await t.w.rpc<R>(t.owner, 'create_expense', { p_store_id: t.store, p_description: 'Rent', p_amount: 6000 });
    await expect(t.w.rpc(t.owner, 'delete_expense', { p_expense_id: 'nope' })).rejects.toThrow('Expense not found');
    await expect(t.w.rpc(manager, 'delete_expense', { p_expense_id: e.id })).rejects.toThrow('Permission denied: expense:delete required');
    expect(await t.w.rpc(t.owner, 'delete_expense', { p_expense_id: e.id })).toBeNull();
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM expenses').n).toBe(0);
    const log = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'EXPENSE_DELETED'");
    expect(log.resource_id).toBe(e.id);
    expect(JSON.parse(String(log.details))).toEqual({ amount: 6000, description: 'Rent', spent_on: '2026-12-06' });
  });

  it('a read-only support session cannot record or delete', async () => {
    const t = setup();
    const e = await t.w.rpc<R>(t.owner, 'create_expense', { p_store_id: t.store, p_description: 'Rent', p_amount: 6000 });
    t.w.run("INSERT INTO impersonation_sessions (admin_user_id, target_org_id, reason, status, expires_at) VALUES (?, ?, 'help', 'active', '2099-01-01T00:00:00.000Z')", t.owner, t.org);
    await expect(t.w.rpc(t.owner, 'create_expense', { p_store_id: t.store, p_description: 'Rent', p_amount: 6000 })).rejects.toThrow('Impersonation is read-only');
    await expect(t.w.rpc(t.owner, 'delete_expense', { p_expense_id: e.id })).rejects.toThrow('Impersonation is read-only');
    await expect(t.w.rpc(t.owner, 'create_tailoring_job', { p_store_id: t.store, p_garment_type: 'Agbada' })).rejects.toThrow('Impersonation is read-only');
  });
});

describe('tailoring jobs', () => {
  const job = (t: ReturnType<typeof setup>, extra: R = {}, who = t.owner) =>
    t.w.rpc<R>(who, 'create_tailoring_job', { p_store_id: t.store, p_garment_type: ' Agbada ', p_price: 50000, p_deposit: 20000, p_due_date: '2026-12-10', ...extra });

  it('books a job: numbered per store, deposit as a payment, history, measurements and audit', async () => {
    const t = setup();
    const j1 = await job(t, { p_customer_name: 'Tunde', p_measurements: { chest: '42', sleeve: '25' }, p_measurement_notes: 'loose fit' });
    expect(j1).toMatchObject({ job_number: 1, garment_type: 'Agbada', status: 'received', price: 50000, deposit: 20000, quantity: 1, fabric_supplied_by: 'business', due_date: '2026-12-10', customer_name: 'Tunde', reference_images: [] });
    const j2 = await job(t, { p_deposit: 0 });
    expect(j2.job_number).toBe(2);
    // another store counts from 1
    const other = t.w.business('Kemi Tailors', 'Kemi');
    const k1 = await t.w.rpc<R>(other.owner, 'create_tailoring_job', { p_store_id: other.store, p_garment_type: 'Buba' });
    expect(k1).toMatchObject({ job_number: 1, price: 0, deposit: 0 });

    const pay = t.w.rows<R>('SELECT * FROM tailoring_job_payments WHERE job_id = ?', j1.id);
    expect(pay).toHaveLength(1);
    expect(pay[0]).toMatchObject({ amount: 20000, method: 'cash', reference: 'Deposit at booking', received_by: t.owner });
    expect(t.w.rows('SELECT * FROM tailoring_job_payments WHERE job_id = ?', j2.id)).toHaveLength(0);
    const m = t.w.get<R>('SELECT * FROM tailoring_job_measurements WHERE job_id = ?', j1.id);
    expect(JSON.parse(String(m.values))).toEqual({ chest: '42', sleeve: '25' });
    expect(m).toMatchObject({ notes: 'loose fit', measured_on: '2026-12-06', taken_by: t.owner });
    expect(t.w.get<R>('SELECT * FROM tailoring_job_status_history WHERE job_id = ?', j1.id)).toMatchObject({ from_status: null, to_status: 'received', reason: 'Job created' });
    const log = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'TAILORING_JOB_CREATED' AND resource_id = ?", j1.id);
    expect(JSON.parse(String(log.details))).toEqual({ job_number: 1, garment: 'Agbada', price: 50000, deposit: 20000 });
  });

  it('job numbers stay unique when two are booked at once', async () => {
    const t = setup();
    const jobs = await Promise.all([job(t), job(t), job(t), job(t)]);
    expect(jobs.map((j) => j.job_number).sort()).toEqual([1, 2, 3, 4]);
  });

  it('refuses bad bookings with the Postgres messages', async () => {
    const t = setup();
    await expect(t.w.rpc(null, 'create_tailoring_job', { p_store_id: t.store, p_garment_type: 'x' })).rejects.toThrow('Authentication required');
    await expect(job(t, { p_garment_type: '  ' })).rejects.toThrow('Say what is being made');
    await expect(job(t, { p_price: -1 })).rejects.toThrow('Price and deposit cannot be negative');
    await expect(job(t, { p_deposit: 60000 })).rejects.toThrow('A deposit cannot be more than the agreed price');
    await expect(job(t, { p_fabric_supplied_by: 'tailor' })).rejects.toThrow('Fabric is either supplied by the business or the client');
    const other = t.w.business('Kemi Mart', 'Kemi');
    t.w.run("INSERT INTO customers (id, store_id, name, created_by) VALUES ('cus_k', ?, 'Kemi client', ?)", other.store, other.owner);
    await expect(job(t, { p_customer_id: 'cus_k' })).rejects.toThrow('That client belongs to a different store');
    const cashier = t.w.staff(t.store, 'cashier');
    await expect(job(t, {}, cashier)).rejects.toThrow('Permission denied: job:create required');
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM tailoring_jobs').n).toBe(0);
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM tailoring_job_counters').n).toBe(0);
  });

  it('moves through the allowed steps; backwards needs a reason; delivery is stamped', async () => {
    const t = setup();
    const j = await job(t);
    const id = j.id;
    const move = (to: string, reason?: string) => t.w.rpc<R>(t.owner, 'update_job_status', { p_job_id: id, p_new_status: to, p_reason: reason ?? null });
    await expect(move('received')).rejects.toThrow('This job is already received');
    await expect(move('ready_for_pickup')).rejects.toThrow('A job cannot go from received to ready for pickup');
    expect((await move('in_progress')).status).toBe('in_progress');
    await expect(move('received')).rejects.toThrow('Moving a job back to received needs a reason');
    await expect(move('received', 'no')).rejects.toThrow('Moving a job back to received needs a reason');
    expect((await move('received', 'fabric not in')).status).toBe('received');
    await move('in_progress');
    await move('ready_for_fitting');
    const pickup = await move('ready_for_pickup');
    expect(pickup.delivered_at).toBeNull();
    const done = await move('delivered');
    expect(done).toMatchObject({ status: 'delivered', delivered_at: '2026-12-06T09:00:00.000Z' });
    const hist = t.w.rows<R>('SELECT from_status, to_status, reason FROM tailoring_job_status_history WHERE job_id = ? ORDER BY rowid', id);
    expect(hist.map((h) => `${h.from_status}>${h.to_status}`)).toEqual(['null>received', 'received>in_progress', 'in_progress>received', 'received>in_progress', 'in_progress>ready_for_fitting', 'ready_for_fitting>ready_for_pickup', 'ready_for_pickup>delivered']);
    expect(hist[2].reason).toBe('fabric not in');
    expect(t.w.get<{ n: number }>("SELECT count(*) AS n FROM audit_logs WHERE action = 'TAILORING_JOB_STATUS_CHANGED'").n).toBe(6);

    await expect(t.w.rpc(t.owner, 'update_job_status', { p_job_id: 'nope', p_new_status: 'in_progress' })).rejects.toThrow('Job not found');
    const cashier = t.w.staff(t.store, 'cashier');
    await expect(t.w.rpc(cashier, 'update_job_status', { p_job_id: id, p_new_status: 'cancelled', p_reason: 'test' })).rejects.toThrow('Permission denied: job:update required');
  });

  it('takes payments up to the balance, never over, and not on a cancelled job', async () => {
    const t = setup();
    const j = await job(t);
    const pay = (amount: unknown, extra: R = {}) => t.w.rpc<R>(t.owner, 'record_job_payment', { p_job_id: j.id, p_amount: amount, ...extra });
    const p = await pay(10000, { p_method: 'transfer', p_reference: 'TRF-1' });
    expect(p).toMatchObject({ job_id: j.id, amount: 10000, method: 'transfer', reference: 'TRF-1', received_by: t.owner });
    await expect(pay(20000.5)).rejects.toThrow('That is more than the outstanding balance of 20000.00');
    await expect(pay(0)).rejects.toThrow('A payment must be greater than zero');
    await expect(pay(10, { p_method: 'barter' })).rejects.toThrow('Unknown payment method: barter');
    expect((await pay(20000)).method).toBe('cash');
    await expect(pay(1)).rejects.toThrow('That is more than the outstanding balance of 0.00');
    await expect(t.w.rpc(t.owner, 'record_job_payment', { p_job_id: 'nope', p_amount: 1 })).rejects.toThrow('Job not found');
    const cashier = t.w.staff(t.store, 'cashier');
    await expect(t.w.rpc(cashier, 'record_job_payment', { p_job_id: j.id, p_amount: 1 })).rejects.toThrow('Permission denied: job:create required');

    const j2 = await job(t, { p_deposit: 0 });
    await t.w.rpc(t.owner, 'update_job_status', { p_job_id: j2.id, p_new_status: 'cancelled', p_reason: 'client left' });
    await expect(t.w.rpc(t.owner, 'record_job_payment', { p_job_id: j2.id, p_amount: 100 })).rejects.toThrow('This job was cancelled');
  });

  it('two payments sent together cannot overpay', async () => {
    const t = setup();
    const j = await job(t, { p_price: 10000, p_deposit: 0 });
    const out = await Promise.allSettled([6000, 6000].map((amount) => t.w.rpc(t.owner, 'record_job_payment', { p_job_id: j.id, p_amount: amount })));
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(t.w.get<{ s: number }>('SELECT SUM(amount) AS s FROM tailoring_job_payments WHERE job_id = ?', j.id).s).toBe(6000);
  });

  it('schedules fittings', async () => {
    const t = setup();
    const j = await job(t);
    const f = await t.w.rpc<R>(t.owner, 'schedule_fitting', { p_job_id: j.id, p_scheduled_at: '2026-12-08T14:00:00+01:00', p_notes: 'bring shoes' });
    expect(f).toMatchObject({ job_id: j.id, scheduled_at: '2026-12-08T13:00:00.000Z', notes: 'bring shoes', completed_at: null, created_by: t.owner });
    await expect(t.w.rpc(t.owner, 'schedule_fitting', { p_job_id: j.id, p_scheduled_at: null })).rejects.toThrow('A fitting needs a date and time');
    await expect(t.w.rpc(t.owner, 'schedule_fitting', { p_job_id: 'nope', p_scheduled_at: '2026-12-08T14:00:00Z' })).rejects.toThrow('Job not found');
    const cashier = t.w.staff(t.store, 'cashier');
    await expect(t.w.rpc(cashier, 'schedule_fitting', { p_job_id: j.id, p_scheduled_at: '2026-12-08T14:00:00Z' })).rejects.toThrow('Permission denied: job:update required');
  });

  it('lists jobs with paid, balance, days to go and the next fitting; summarises the board', async () => {
    const t = setup();
    const a = await job(t, { p_garment_type: 'Agbada', p_due_date: '2026-12-10' });
    const b = await job(t, { p_garment_type: 'Kaftan', p_price: 30000, p_deposit: 0, p_due_date: '2026-12-01' });
    const c = await job(t, { p_garment_type: 'Buba', p_price: 8000, p_deposit: 8000, p_due_date: null });
    const d = await job(t, { p_garment_type: 'Wrapper', p_price: 5000, p_deposit: 5000, p_due_date: '2026-12-20' });
    const manager = t.w.staff(t.store, 'manager');
    t.w.run('UPDATE users SET email = ? WHERE id = ?', 'tailor@shop.test', manager);
    t.w.run('UPDATE tailoring_jobs SET assigned_to = ? WHERE id = ?', manager, a.id);
    await t.w.rpc(t.owner, 'schedule_fitting', { p_job_id: a.id, p_scheduled_at: '2026-12-09T10:00:00Z' });
    await t.w.rpc(t.owner, 'schedule_fitting', { p_job_id: a.id, p_scheduled_at: '2026-12-08T10:00:00Z' });
    await t.w.rpc(t.owner, 'schedule_fitting', { p_job_id: b.id, p_scheduled_at: '2026-12-30T10:00:00Z' });
    for (const s of ['in_progress', 'ready_for_fitting', 'ready_for_pickup']) await t.w.rpc(t.owner, 'update_job_status', { p_job_id: c.id, p_new_status: s });
    for (const s of ['in_progress', 'ready_for_fitting', 'ready_for_pickup', 'delivered']) await t.w.rpc(t.owner, 'update_job_status', { p_job_id: d.id, p_new_status: s });

    const list = await t.w.rpc<R[]>(manager, 'list_tailoring_jobs', { p_store_id: t.store });
    // due date first (overdue on top), no date last; delivered jobs hidden
    expect(list.map((j) => j.garment_type)).toEqual(['Kaftan', 'Agbada', 'Buba']);
    expect(list[1]).toEqual({
      id: a.id, job_number: 1, garment_type: 'Agbada', quantity: 1, customer_id: null, customer_name: null, status: 'received',
      price: 50000, paid: 20000, balance: 30000, due_date: '2026-12-10', days_until_due: 4, assigned_to: manager, assigned_email: 'tailor@shop.test',
      next_fitting_at: '2026-12-08T10:00:00.000Z', created_at: expect.any(String),
    });
    expect(list[0]).toMatchObject({ days_until_due: -5, balance: 30000, paid: 0 });
    expect(list[2]).toMatchObject({ due_date: null, days_until_due: null, balance: 0, next_fitting_at: null });
    expect(await t.w.rpc<R[]>(t.owner, 'list_tailoring_jobs', { p_store_id: t.store, p_open_only: false })).toHaveLength(4);
    expect((await t.w.rpc<R[]>(t.owner, 'list_tailoring_jobs', { p_store_id: t.store, p_status: 'ready_for_pickup' })).map((j) => j.id)).toEqual([c.id]);
    expect((await t.w.rpc<R[]>(t.owner, 'list_tailoring_jobs', { p_store_id: t.store, p_due_within_days: 4 })).map((j) => j.id)).toEqual([b.id, a.id]);
    expect(await t.w.rpc<R[]>(t.owner, 'list_tailoring_jobs', { p_store_id: t.store, p_limit: 1 })).toHaveLength(1);

    const summary = await t.w.rpc<R[]>(t.owner, 'tailoring_job_summary', { p_store_id: t.store });
    expect(summary).toEqual([{ jobs_due_soon: 1, jobs_overdue: 1, upcoming_fittings: 2, awaiting_pickup: 1, outstanding_balances: 60000, open_jobs: 3 }]);

    const cashier = t.w.staff(t.store, 'cashier');
    await expect(t.w.rpc(cashier, 'list_tailoring_jobs', { p_store_id: t.store })).rejects.toThrow('Permission denied: job:view required');
    await expect(t.w.rpc(cashier, 'tailoring_job_summary', { p_store_id: t.store })).rejects.toThrow('Permission denied: job:view required');
  });
});

describe('daily email', () => {
  const svc = (w: ReturnType<typeof makeWorld>, name: string, args: R) => serviceRpcs[name](w.access(null), args) as Promise<R[]>;

  it('lists low stock for opted-in stores, once a day (account test)', async () => {
    const t = setup();
    const other = t.w.business('Kemi Mart', 'Kemi');
    t.w.run("UPDATE users SET first_name = 'Ada', last_name = NULL WHERE id = ?", t.owner);
    t.w.run("INSERT INTO products (id, store_id, name, sku, selling_price, stock_qty, reorder_level, unit, created_by) VALUES ('rice', ?, 'Rice 5kg', 'R5', 9000, 2, 5, 'bag', ?)", t.store, t.owner);
    let rows = await svc(t.w, 'daily_digest_data', { p_day: null });
    const mine = rows.find((r) => r.store_id === t.store)!;
    expect(mine).toBeTruthy();
    expect(mine.day).toBe('2026-12-05');
    expect(mine.low_stock).toEqual([{ name: 'Rice 5kg', stock: 2, reorder: 5, unit: 'bag' }]);
    expect((mine.recipients as R[])).toEqual([{ email: expect.stringMatching(/^ada_/), name: 'Ada' }]);
    expect(rows.some((r) => r.store_id === other.store)).toBe(false);
    expect(await svc(t.w, 'record_digest_sent', { p_store_id: t.store, p_day: '2026-12-05', p_sent: 1 })).toBeNull();
    // a second record for the same day is ignored
    await svc(t.w, 'record_digest_sent', { p_store_id: t.store, p_day: '2026-12-05', p_sent: 5 });
    expect(t.w.get<R>('SELECT sent_to FROM digest_log WHERE store_id = ?', t.store).sent_to).toBe(1);
    rows = await svc(t.w, 'daily_digest_data', { p_day: null });
    expect(rows.some((r) => r.store_id === t.store)).toBe(false);
    // turned off: no email
    t.w.run('UPDATE store_settings SET daily_email = 0 WHERE store_id = ?', t.store);
    expect((await svc(t.w, 'daily_digest_data', { p_day: '2026-12-04' })).some((r) => r.store_id === t.store)).toBe(false);
  });

  it("yesterday's Lagos-day sales, voids and money by method (change out of cash); owners and managers only", async () => {
    const t = setup();
    const manager = t.w.staff(t.store, 'manager');
    t.w.staff(t.store, 'cashier');
    t.w.run("UPDATE users SET first_name = 'Bola', last_name = 'Ade' WHERE id = ?", manager);
    const p = t.w.product(t.store, t.owner, { price: 1000, stock: 100 });
    const s1 = await t.sell([{ productId: p, quantity: 3 }], 5000); // 2000 change
    t.at(s1.id, '2026-12-04T23:15:00.000Z'); // 5 Dec 00:15 Lagos
    const s2 = await t.sell([{ productId: p, quantity: 2 }], [{ method: 'transfer', amount: 2000, verificationStatus: 'verified' }]);
    t.at(s2.id, '2026-12-05T12:00:00.000Z');
    const s3 = await t.sell([{ productId: p, quantity: 1 }], [{ method: 'card', amount: 1000, verificationStatus: 'rejected' }]);
    t.at(s3.id, '2026-12-05T13:00:00.000Z');
    t.w.run("UPDATE sale_payments SET verification_status = 'rejected' WHERE sale_id = ?", s3.id);
    const late = await t.sell([{ productId: p, quantity: 9 }], 9000);
    t.at(late.id, '2026-12-05T23:10:00.000Z'); // 6 Dec Lagos: not in the 5th
    const v = await t.sell([{ productId: p, quantity: 1 }], 1000);
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: v.id, p_reason: 'test' });
    t.w.run("UPDATE sales SET voided_at = '2026-12-05T15:00:00.000Z' WHERE id = ?", v.id);

    const rows = await svc(t.w, 'daily_digest_data', { p_day: null });
    const mine = rows.find((r) => r.store_id === t.store)!;
    expect(mine).toMatchObject({ store: 'Ada Stores main', currency: 'NGN', day: '2026-12-05', sales: { count: 3, total: 6000, voided: 1 }, low_stock: [] });
    // cash 5000 - 2000 change = 3000; transfer 2000; the rejected card is left out
    expect(mine.payments).toEqual([{ method: 'cash', amount: 3000 }, { method: 'transfer', amount: 2000 }]);
    const names = (mine.recipients as R[]).map((r) => r.name).sort();
    expect(names).toEqual(['Ada', 'Bola Ade']);
  });

  it('a store in another time zone uses its own day', async () => {
    const t = setup();
    t.w.run("UPDATE stores SET timezone = 'America/New_York' WHERE id = ?", t.store);
    const p = t.w.product(t.store, t.owner, { price: 1000, stock: 100 });
    const s = await t.sell([{ productId: p, quantity: 1 }], 1000);
    t.at(s.id, '2026-12-05T04:00:00.000Z'); // 4 Dec 23:00 in New York
    // now = 6 Dec 04:00 New York, so yesterday is 5 Dec there: the sale falls on the 4th
    expect((await svc(t.w, 'daily_digest_data', { p_day: null })).some((r) => r.store_id === t.store)).toBe(false);
    const r = (await svc(t.w, 'daily_digest_data', { p_day: '2026-12-04' })).find((x) => x.store_id === t.store)!;
    expect(r.sales).toEqual({ count: 1, total: 1000, voided: 0 });
    // an unknown zone falls back to Lagos
    t.w.run("UPDATE stores SET timezone = 'Mars/Olympus' WHERE id = ?", t.store);
    t.at(s.id, '2026-12-05T10:00:00.000Z');
    expect((await svc(t.w, 'daily_digest_data', { p_day: null })).find((x) => x.store_id === t.store)?.day).toBe('2026-12-05');
  });

  it('sandbox businesses and stores with no one to email are skipped', async () => {
    const t = setup();
    t.w.run("INSERT INTO products (id, store_id, name, sku, selling_price, stock_qty, reorder_level, created_by) VALUES ('low', ?, 'Low', 'L', 100, 0, 5, ?)", t.store, t.owner);
    t.w.run('UPDATE users SET email = ? WHERE id = ?', 'not-an-email', t.owner);
    expect(await svc(t.w, 'daily_digest_data', {})).toEqual([]);
    t.w.run('UPDATE users SET email = ? WHERE id = ?', 'ada@shop.test', t.owner);
    expect(await svc(t.w, 'daily_digest_data', {})).toHaveLength(1);
    t.w.run('UPDATE organizations SET is_sandbox = 1 WHERE id = ?', t.org);
    expect(await svc(t.w, 'daily_digest_data', {})).toEqual([]);
  });

  it('app users cannot call the service-only functions', async () => {
    const t = setup();
    await expect(t.w.rpc(t.owner, 'daily_digest_data', { p_day: null })).rejects.toThrow('permission denied for function daily_digest_data');
    await expect(t.w.rpc(t.owner, 'record_digest_sent', { p_store_id: t.store, p_day: '2026-12-05', p_sent: 1 })).rejects.toThrow('permission denied for function record_digest_sent');
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM digest_log').n).toBe(0);
  });
});
