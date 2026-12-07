// Usetally on D1: completed sales are queued once per link (and voids follow),
// stock from Usetally invoices is applied once, the outbox is leased and its
// results recorded, links are saved and revoked, and app users see the status
// but never the key. Cases from supabase/tests/usetally.test.mjs, plus the
// pack and carton lines from cartons.test.mjs and packs.test.mjs.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { serviceRpcs } from '../../workers/api/src/rpc/devices';

type R = Record<string, any>;
const hash = (n: number) => n.toString(16).padStart(64, '0');

function setup() {
  const w = makeWorld();
  const biz = w.business('Shop Ltd', 'Ada');
  const manager = w.staff(biz.store, 'manager', 'Kemi');
  const cashier = w.staff(biz.store, 'cashier', 'Bayo');
  const milk = w.product(biz.store, biz.owner, { name: 'Peak Milk Tin 400g', sku: 'FD-012', price: 3200, stock: 100 });
  const bread = w.product(biz.store, biz.owner, { name: 'Agege Bread', sku: 'BK-001', price: 1200, stock: 50 });
  const svc = w.access(null);
  let n = 0;
  const link = (store = biz.store, business = 'biz-1') => serviceRpcs.usetally_save_link(svc, {
    p_store_id: store, p_business_id: business, p_business_name: 'Shop Ltd', p_business_currency: 'ngn', p_key_hash: hash(++n), p_key_enc: `enc-${n}`, p_key_hint: 'abcd', p_actor: biz.owner,
  });
  const sell = (items: unknown[], payments: unknown[], extra: R = {}) => w.rpc<R>(biz.owner, 'create_sale', {
    p_store_id: biz.store, p_items: items, p_payments: payments, p_customer_name: extra.name ?? null, p_customer_phone: extra.phone ?? null, p_discount_total: extra.discount ?? 0,
  }).then((s) => s.id as string);
  const cash = (amount: number) => [{ method: 'cash', amount, verificationStatus: 'verified' }];
  const outbox = (saleId: string) => w.rows<R>('SELECT * FROM usetally_outbox WHERE sale_id = ? ORDER BY kind', saleId).map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
  return { w, ...biz, manager, cashier, milk, bread, svc, link, sell, cash, outbox };
}

describe('the Usetally outbox triggers', () => {
  it('no link, nothing queued', async () => {
    const t = setup();
    const id = await t.sell([{ productId: t.milk, quantity: 1 }], t.cash(3200));
    expect(t.outbox(id)).toHaveLength(0);
  });

  it('a linked store queues each completed sale once, in kobo', async () => {
    const t = setup();
    await t.link();
    const id = await t.sell([{ productId: t.milk, quantity: 2 }, { productId: t.bread, quantity: 3 }], t.cash(11000), { name: 'Mrs Bisi', phone: '08031112222' });
    const rows = t.outbox(id);
    expect(rows).toHaveLength(1);
    const p = rows[0].payload;
    expect(p).toMatchObject({ id, currency: 'NGN', total_minor: 1000000, subtotal_minor: 1000000, discount_minor: 0, tax_minor: 0, change_minor: 100000,
      store: { id: t.store, name: 'Shop Ltd main' }, cashier: 'Ada', customer: { name: 'Mrs Bisi', phone: '08031112222', email: '' } });
    expect(p.number).toBe(t.w.get<R>('SELECT sale_number FROM sales WHERE id = ?', id).sale_number);
    expect(p.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(p.items).toEqual([
      { product_id: t.milk, name: 'Peak Milk Tin 400g', sku: 'FD-012', quantity: 2, unit_price_minor: 320000, discount_minor: 0, tax_minor: 0, line_total_minor: 640000 },
      { product_id: t.bread, name: 'Agege Bread', sku: 'BK-001', quantity: 3, unit_price_minor: 120000, discount_minor: 0, tax_minor: 0, line_total_minor: 360000 },
    ]);
    const paid = p.payments.reduce((s: number, x: R) => s + x.amount_minor, 0);
    expect(paid - (p.change_minor ?? 0)).toBe(1000000);
    expect(p.payments).toEqual([{ method: 'cash', amount_minor: 1100000, reference: '' }]);
    expect(rows[0]).toMatchObject({ store_id: t.store, kind: 'sale', status: 'pending', attempts: 0 });
  });

  it('a walk-in sale has no customer; a saved customer is sent with their details', async () => {
    const t = setup();
    await t.link();
    const walkIn = await t.sell([{ productId: t.milk, quantity: 1 }], t.cash(3200));
    expect(t.outbox(walkIn)[0].payload.customer).toBeNull();
    const phoneOnly = await t.sell([{ productId: t.milk, quantity: 1 }], t.cash(3200), { phone: '0809' });
    expect(t.outbox(phoneOnly)[0].payload.customer).toEqual({ name: 'Walk-in customer', phone: '0809', email: '' });
  });

  it('voiding a queued sale queues a void', async () => {
    const t = setup();
    await t.link();
    const id = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: id, p_reason: 'customer changed mind' });
    const rows = t.outbox(id);
    expect(rows.map((r) => r.kind)).toEqual(['sale', 'void']);
    expect(rows[1].payload).toEqual({ reason: 'customer changed mind' });
  });

  it('voiding a sale that was never queued queues nothing', async () => {
    const t = setup();
    const id = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    await t.link();
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: id, p_reason: 'oops' });
    expect(t.outbox(id)).toHaveLength(0);
  });

  it('a POS sale is queued when its payment completes it, with the payment', async () => {
    const t = setup();
    await t.link();
    const sale = await t.w.rpc<R>(t.owner, 'create_pending_pos_sale', { p_store_id: t.store, p_items: [{ productId: t.milk, quantity: 1 }], p_checkout_key: 'k-1' });
    expect(t.outbox(sale.id)).toHaveLength(0);
    t.w.run("INSERT INTO sale_payments (sale_id, method, amount, reference, provider) VALUES (?, 'card', 3200, 'MP-1', 'moniepoint')", sale.id);
    t.w.run("UPDATE sales SET status = 'completed', amount_paid = total WHERE id = ?", sale.id);
    const p = t.outbox(sale.id)[0].payload;
    expect(p.payments).toEqual([{ method: 'card', amount_minor: 320000, reference: 'MP-1' }]);
    expect(p.total_minor).toBe(320000);
  });

  it('rejected payments are left out; once a send was tried the payload stays as it was', async () => {
    const t = setup();
    await t.link();
    const id = await t.sell([{ productId: t.milk, quantity: 1 }], [{ method: 'transfer', amount: 3200, verificationStatus: 'pending', reference: 'TR-1' }]);
    expect(t.outbox(id)[0].payload.payments).toEqual([{ method: 'transfer', amount_minor: 320000, reference: 'TR-1' }]);
    const p = await serviceRpcs.usetally_sale_payload(t.svc, { p_sale_id: id }) as R;
    t.w.run("UPDATE sale_payments SET verification_status = 'rejected' WHERE sale_id = ?", id);
    expect((await serviceRpcs.usetally_sale_payload(t.svc, { p_sale_id: id }) as R).payments).toEqual([]);
    expect(t.outbox(id)[0].payload).toEqual(p);
  });
});

describe('usetally_sale_payload', () => {
  it('a carton line goes as cartons at the carton price (cartons.test.mjs)', async () => {
    const t = setup();
    const fanta = t.w.product(t.store, t.owner, { name: 'Fanta 50cl', price: 500, stock: 100, packSize: 12, packPrice: 6000, cartonSize: 4, cartonPrice: 24000 });
    const id = await t.sell([{ productId: fanta, quantity: 1, unit: 'carton' }], t.cash(24000));
    const p = await serviceRpcs.usetally_sale_payload(t.svc, { p_sale_id: id }) as R;
    expect(p.items[0].name).toBe('Fanta 50cl (Carton of 48)');
    expect(p.items[0].unit_price_minor).toBe(2400000);
  });

  it('a pack line goes as packs at the pack price (packs.test.mjs)', async () => {
    const t = setup();
    const indomie = t.w.product(t.store, t.owner, { name: 'Indomie 70g', price: 250, stock: 200, packName: 'Carton', packSize: 24, packPrice: 5400 });
    const id = await t.sell([{ productId: indomie, quantity: 2, unit: 'pack' }], t.cash(10800));
    const p = await serviceRpcs.usetally_sale_payload(t.svc, { p_sale_id: id }) as R;
    expect(p.items[0].name).toBe('Indomie 70g (Carton of 24)');
    expect(Number(p.items[0].quantity)).toBe(2);
    expect(p.items[0].unit_price_minor).toBe(540000);
    expect(p.items[0].line_total_minor).toBe(1080000);
  });

  it('an unknown sale is refused; the app cannot call it', async () => {
    const t = setup();
    await expect(serviceRpcs.usetally_sale_payload(t.svc, { p_sale_id: 'nope' })).rejects.toThrow('Sale not found');
    await expect(t.w.rpc(t.owner, 'usetally_sale_payload', { p_sale_id: 'nope' })).rejects.toThrow('permission denied for function usetally_sale_payload');
  });
});

describe('get_usetally_link_status', () => {
  it('app users can read the status but never the key', async () => {
    const t = setup();
    expect(await t.w.rpc(t.owner, 'get_usetally_link_status', { p_store_id: t.store })).toEqual({
      status: 'none', business_name: null, business_currency: null, store_currency: 'NGN', key_hint: null, connected_at: null, revoked_at: null,
      last_sync_at: null, last_error: null, pending: 0, failed: 0, sent: 0,
    });
    await t.link();
    await t.sell([{ productId: t.milk, quantity: 1 }], t.cash(3200));
    const s = await t.w.rpc<R>(t.manager, 'get_usetally_link_status', { p_store_id: t.store });
    expect(s).toMatchObject({ status: 'active', business_name: 'Shop Ltd', business_currency: 'NGN', key_hint: 'abcd', pending: 1, failed: 0, sent: 0 });
    expect(s.key_hash).toBeUndefined();
    expect(s.key_enc).toBeUndefined();
    await expect(t.w.rpc(t.cashier, 'get_usetally_link_status', { p_store_id: t.store })).rejects.toThrow('Permission denied: store:update required');
    await expect(t.w.rpc(null, 'get_usetally_link_status', { p_store_id: t.store })).rejects.toThrow('Permission denied: store:update required');
    // and the links table itself is closed to direct reads; saving a link is server-only
    await expect(t.w.rpc(t.owner, 'usetally_save_link', { p_store_id: t.store })).rejects.toThrow('permission denied for function usetally_save_link');
  });
});

describe('usetally_save_link and usetally_revoke_link', () => {
  it('saves a link with an audit row; linking another branch to the same business revokes the first', async () => {
    const t = setup();
    expect(await t.link()).toBeNull();
    const audit = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'USETALLY_CONNECTED'");
    expect(audit).toMatchObject({ actor_id: t.owner, org_id: t.org, store_id: t.store, resource_type: 'usetally_link', resource_name: 'Shop Ltd' });
    expect(JSON.parse(audit.details)).toEqual({ business_id: 'biz-1', currency: 'NGN' });

    const branch = 'store_b';
    t.w.run("INSERT INTO stores (id, org_id, name, slug, created_by) VALUES (?, ?, 'Branch B', 'branch-b', ?)", branch, t.org, t.owner);
    await t.link(branch);
    expect(t.w.get<R>('SELECT status, last_error FROM usetally_links WHERE store_id = ?', t.store)).toEqual({ status: 'revoked', last_error: 'Replaced by a link from another branch' });
    // linking again reconnects the same row
    await t.link();
    const again = t.w.get<R>('SELECT * FROM usetally_links WHERE store_id = ?', t.store);
    expect(again).toMatchObject({ status: 'active', revoked_at: null, last_error: null, last_sync_at: null });
    expect(t.w.get<R>('SELECT count(*) AS n FROM usetally_links').n).toBe(2);
    await expect(serviceRpcs.usetally_save_link(t.svc, { p_store_id: 'nope', p_business_id: 'b' })).rejects.toThrow('Store not found');
  });

  it('disconnecting stops new sales being queued; a deliberate disconnect fails what was waiting', async () => {
    const t = setup();
    await t.link();
    const queued = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    expect(await serviceRpcs.usetally_revoke_link(t.svc, { p_store_id: t.store, p_actor: t.owner, p_reason: 'Disconnected in TrackOja Settings', p_fail_pending: true })).toBe(true);
    expect(t.outbox(queued)[0]).toMatchObject({ status: 'failed', last_error: 'Not sent: Usetally was disconnected' });
    const audit = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'USETALLY_DISCONNECTED'");
    expect(audit).toMatchObject({ actor_id: t.owner, store_id: t.store, org_id: t.org, resource_name: 'Shop Ltd' });
    expect(JSON.parse(audit.details)).toEqual({ reason: 'Disconnected in TrackOja Settings' });
    const id = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    expect(t.outbox(id)).toHaveLength(0);
    expect(await serviceRpcs.usetally_revoke_link(t.svc, { p_store_id: t.store, p_actor: null, p_reason: 'test' })).toBe(false);
    expect(t.w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'USETALLY_DISCONNECTED'").n).toBe(1);
  });

  it('revoking without failing leaves queued sales pending', async () => {
    const t = setup();
    await t.link();
    const id = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    expect(await serviceRpcs.usetally_revoke_link(t.svc, { p_store_id: t.store, p_actor: null, p_reason: 'test' })).toBe(true);
    expect(t.outbox(id)[0].status).toBe('pending');
  });
});

describe('the outbox: claim, record, retry', () => {
  it('claiming leases rows so two runs never send the same sale', async () => {
    const t = setup();
    await t.link();
    const id = await t.sell([{ productId: t.bread, quantity: 2 }], [{ method: 'transfer', amount: 2400, verificationStatus: 'verified' }]);
    const first = await serviceRpcs.usetally_claim_outbox(t.svc, { p_store_id: t.store, p_limit: 50 }) as R[];
    const second = await serviceRpcs.usetally_claim_outbox(t.svc, { p_store_id: t.store, p_limit: 50 }) as R[];
    expect(first.length).toBeGreaterThanOrEqual(1);
    expect(second.filter((x) => first.some((f) => f.id === x.id))).toHaveLength(0);
    expect(Object.keys(first[0]).sort()).toEqual(['attempts', 'created_at', 'id', 'key_enc', 'kind', 'payload', 'sale_id', 'store_id']);
    expect(first[0]).toMatchObject({ sale_id: id, kind: 'sale', attempts: 0, key_enc: 'enc-1', store_id: t.store });
    expect(first[0].payload.id).toBe(id);
    const row = t.w.get<R>("SELECT id FROM usetally_outbox WHERE sale_id = ? AND kind = 'sale'", id);
    expect(await serviceRpcs.usetally_record_outbox_result(t.svc, { p_id: row.id, p_outcome: 'sent', p_remote_document_id: 'doc-1' })).toBeNull();
    expect(t.w.get<R>('SELECT status, attempts, remote_document_id, sent_at FROM usetally_outbox WHERE id = ?', row.id)).toMatchObject({ status: 'sent', attempts: 1, remote_document_id: 'doc-1' });
    expect(t.w.get<R>('SELECT last_sync_at FROM usetally_links WHERE store_id = ?', t.store).last_sync_at).not.toBeNull();
  });

  it('a void waits for its sale; other stores and revoked links are left alone; the limit holds', async () => {
    const t = setup();
    await t.link();
    const a = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    const b = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: a, p_reason: 'x' });
    const one = await serviceRpcs.usetally_claim_outbox(t.svc, { p_store_id: null, p_limit: 1 }) as R[];
    expect(one).toHaveLength(1);
    const rest = await serviceRpcs.usetally_claim_outbox(t.svc, { p_limit: 50 }) as R[];
    // the void of `a` waits while a's sale row is still pending
    expect([...one, ...rest].map((r) => `${r.sale_id === a ? 'a' : 'b'}:${r.kind}`).sort()).toEqual(['a:sale', 'b:sale']);
    const saleRow = [...one, ...rest].find((r) => r.sale_id === a)!;
    await serviceRpcs.usetally_record_outbox_result(t.svc, { p_id: saleRow.id, p_outcome: 'sent' });
    const voids = await serviceRpcs.usetally_claim_outbox(t.svc, { p_limit: 50 }) as R[];
    expect(voids.map((r) => r.kind)).toEqual(['void']);
    expect(voids[0].payload).toEqual({ reason: 'x' });
    expect(b).toBeTruthy();
    expect(await serviceRpcs.usetally_claim_outbox(t.svc, { p_store_id: 'other' })).toEqual([]);
  });

  it('records failures, retries and a rejected key', async () => {
    const t = setup();
    await t.link();
    const id = await t.sell([{ productId: t.bread, quantity: 1 }], t.cash(1200));
    const row = t.w.get<R>('SELECT id FROM usetally_outbox WHERE sale_id = ?', id).id;
    await serviceRpcs.usetally_record_outbox_result(t.svc, { p_id: row, p_outcome: 'retry', p_error: 'timeout', p_retry_at: '2030-01-01T00:00:00+01:00' });
    expect(t.w.get<R>('SELECT status, attempts, last_error, next_attempt_at FROM usetally_outbox WHERE id = ?', row)).toEqual({ status: 'pending', attempts: 1, last_error: 'timeout', next_attempt_at: '2029-12-31T23:00:00.000Z' });
    expect(t.w.get<R>('SELECT last_error FROM usetally_links WHERE store_id = ?', t.store).last_error).toBe('timeout');
    await serviceRpcs.usetally_record_outbox_result(t.svc, { p_id: row, p_outcome: 'failed', p_error: 'E'.repeat(600) });
    const failed = t.w.get<R>('SELECT status, attempts, last_error FROM usetally_outbox WHERE id = ?', row);
    expect([failed.status, failed.attempts, failed.last_error.length]).toEqual(['failed', 2, 500]);
    expect(t.w.get<R>('SELECT last_error FROM usetally_links WHERE store_id = ?', t.store).last_error).toHaveLength(300);

    expect(await serviceRpcs.usetally_retry_failed(t.svc, { p_store_id: t.store })).toBe(1);
    expect(t.w.get<R>('SELECT status, attempts, last_error FROM usetally_outbox WHERE id = ?', row)).toEqual({ status: 'pending', attempts: 0, last_error: null });
    expect(await serviceRpcs.usetally_retry_failed(t.svc, { p_store_id: t.store })).toBe(0);

    await serviceRpcs.usetally_record_outbox_result(t.svc, { p_id: row, p_outcome: 'revoked' });
    expect(t.w.get<R>('SELECT status, last_error FROM usetally_outbox WHERE id = ?', row)).toEqual({ status: 'pending', last_error: 'Usetally rejected the link key' });
    expect(t.w.get<R>('SELECT status, last_error FROM usetally_links WHERE store_id = ?', t.store)).toEqual({ status: 'revoked', last_error: 'Usetally rejected the link key (401). Connect again.' });
    expect(t.w.get<R>("SELECT actor_id FROM audit_logs WHERE action = 'USETALLY_DISCONNECTED'").actor_id).toBeNull();

    await expect(serviceRpcs.usetally_record_outbox_result(t.svc, { p_id: row, p_outcome: 'lost' })).rejects.toThrow('Unknown outbox outcome: lost');
    expect(await serviceRpcs.usetally_record_outbox_result(t.svc, { p_id: 'nope', p_outcome: 'lost' })).toBeNull();
    for (const name of ['usetally_claim_outbox', 'usetally_record_outbox_result', 'usetally_retry_failed', 'usetally_revoke_link', 'usetally_apply_stock']) {
      await expect(t.w.rpc(t.owner, name, { p_store_id: t.store })).rejects.toThrow(`permission denied for function ${name}`);
    }
  });
});

describe('usetally_apply_stock', () => {
  it('stock from a paid Usetally invoice is applied once', async () => {
    const t = setup();
    await t.link();
    const lines = [{ product_id: t.milk, quantity: 3 }];
    const a = await serviceRpcs.usetally_apply_stock(t.svc, { p_store_id: t.store, p_document_id: 'doc-42', p_number: 'INV-0042', p_lines: lines });
    const b = await serviceRpcs.usetally_apply_stock(t.svc, { p_store_id: t.store, p_document_id: 'doc-42', p_number: 'INV-0042', p_lines: lines });
    expect(a).toEqual({ applied: true, skipped: [] });
    expect(b).toEqual({ applied: false, reason: 'already applied' });
    expect(t.w.get<R>('SELECT stock_qty FROM products WHERE id = ?', t.milk).stock_qty).toBe(97);
    const mv = t.w.get<R>("SELECT * FROM inventory_movements WHERE source_type = 'usetally_invoice'");
    expect(mv).toMatchObject({ movement_type: 'sale', quantity: -3, quantity_before: 100, quantity_after: 97, reason: 'Usetally invoice INV-0042', source_id: 'doc-42', created_by: t.owner });
    const audit = t.w.get<R>("SELECT * FROM audit_logs WHERE action = 'USETALLY_STOCK_APPLIED'");
    expect(audit).toMatchObject({ actor_id: null, org_id: t.org, store_id: t.store, resource_id: 'doc-42', resource_name: 'INV-0042' });
    expect(JSON.parse(audit.details)).toEqual({ applied: [{ product_id: t.milk, quantity: 3 }], skipped: [] });
    expect(JSON.parse(t.w.get<R>("SELECT lines FROM usetally_stock_applied WHERE document_id = 'doc-42'").lines)).toEqual(lines);
  });

  it('sums lines per product, skips what it cannot apply, and may go below zero', async () => {
    const t = setup();
    const untracked = t.w.product(t.store, t.owner, { name: 'Service', trackInventory: false });
    const r = await serviceRpcs.usetally_apply_stock(t.svc, {
      p_store_id: t.store, p_document_id: 'doc-7', p_number: '  ', p_lines: [
        { product_id: t.bread, quantity: 40 }, { product_id: t.bread, quantity: 20 }, { product_id: untracked, quantity: 1 },
        { product_id: 'ghost', quantity: 1 }, { product_id: t.milk, quantity: 0 },
      ],
    }) as R;
    expect(r.applied).toBe(true);
    expect(r.skipped).toEqual(expect.arrayContaining([
      { product_id: untracked, reason: 'stock not tracked' }, { product_id: 'ghost', reason: 'not found' }, { product_id: t.milk, reason: 'invalid quantity' },
    ]));
    expect(r.skipped).toHaveLength(3);
    expect(t.w.get<R>('SELECT stock_qty FROM products WHERE id = ?', t.bread).stock_qty).toBe(-10);
    // no link: the store's creator is recorded; no invoice number: the document id
    expect(t.w.get<R>("SELECT created_by, reason FROM inventory_movements WHERE source_id = 'doc-7'")).toEqual({ created_by: t.owner, reason: 'Usetally invoice doc-7' });
    await expect(serviceRpcs.usetally_apply_stock(t.svc, { p_store_id: t.store, p_document_id: 'doc-8', p_lines: { product_id: t.milk } })).rejects.toThrow('lines must be an array');
  });
});
