// The stock calls on D1: lots, the stock ledger, counts, transfers, variants,
// barcodes, suppliers and the stock valuation. Cases from
// supabase/tests/stock.test.mjs, variants.test.mjs, packs, roles and
// sale_once that touch these calls.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';

type R = Record<string, unknown>;

function setup() {
  const w = makeWorld();
  const biz = w.business();
  const stock = (id: string, table = 'products') => Number(w.get<{ stock_qty: number }>(`SELECT stock_qty FROM ${table} WHERE id = ?`, id).stock_qty);
  const err = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } throw new Error('expected a failure'); };
  return { w, ...biz, stock, err };
}

/** A second branch of the same business, with the owner as its owner */
function branch(t: ReturnType<typeof setup>, name = 'Ada Yaba') {
  const id = t.w.id('store');
  t.w.run('INSERT INTO stores (id, org_id, name, slug, created_by) VALUES (?, ?, ?, ?, ?)', id, t.org, name, `${id}-slug`, t.owner);
  t.w.run('INSERT INTO store_settings (store_id, require_open_till) VALUES (?, 0)', id);
  t.w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", id, t.owner, t.w.roleId('owner'));
  return id;
}

describe('apply_inventory_movement', () => {
  it('moves stock through the ledger and returns the movement', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 10 });
    const m = await t.w.rpc<R>(t.owner, 'apply_inventory_movement', { p_store_id: t.store, p_product_id: p, p_movement_type: 'replenishment', p_quantity: 24, p_reason: 'Delivery', p_source_type: null, p_source_id: null });
    expect(t.stock(p)).toBe(34);
    expect(m).toMatchObject({ product_id: p, movement_type: 'replenishment', quantity: 24, quantity_before: 10, quantity_after: 34, reason: 'Delivery', created_by: t.owner });
    expect(typeof m.id).toBe('string');
    // the selling area's trigger fills in who did it, and logs a stock change
    expect(t.w.get<R>('SELECT acting_user_id FROM inventory_movements WHERE id = ?', m.id).acting_user_id).toBe(t.owner);
    expect(t.w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'STOCK_ADJUSTED' AND resource_id = ?", m.id).n).toBe(1);
  });

  it('an inventory officer may adjust with a reason; a cashier may not', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 2 });
    const officer = t.w.staff(t.store, 'inventory_officer');
    const cashier = t.w.staff(t.store, 'cashier');
    await t.w.rpc(officer, 'apply_inventory_movement', { p_store_id: t.store, p_product_id: p, p_movement_type: 'adjustment', p_quantity: 5, p_reason: 'Found in store' });
    expect(t.stock(p)).toBe(7);
    expect(await t.err(t.w.rpc(cashier, 'apply_inventory_movement', { p_store_id: t.store, p_product_id: p, p_movement_type: 'adjustment', p_quantity: 5, p_reason: 'x' }))).toBe('Permission denied: inventory:adjust required');
    expect(await t.err(t.w.rpc(null, 'apply_inventory_movement', { p_store_id: t.store, p_product_id: p, p_movement_type: 'adjustment', p_quantity: 5, p_reason: 'x' }))).toBe('Authentication required');
  });

  it('refuses adjustments without a reason, zero, stock below zero and other stores\' products', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 3 });
    const other = t.w.business('Bo Stores', 'Bo');
    const theirs = t.w.product(other.store, other.owner, { stock: 3 });
    const call = (extra: R) => t.w.rpc(t.owner, 'apply_inventory_movement', { p_store_id: t.store, p_product_id: p, p_movement_type: 'adjustment', p_quantity: -1, p_reason: 'Damaged', ...extra });
    expect(await t.err(call({ p_reason: '  ' }))).toBe('A reason is required for adjustment movements');
    expect(await t.err(call({ p_quantity: 0 }))).toBe('Movement quantity cannot be zero');
    expect(await t.err(call({ p_quantity: -4 }))).toBe('Insufficient stock: movement would reduce stock below zero');
    expect(await t.err(call({ p_product_id: theirs }))).toBe('Product not found in store');
    // a sale must lower stock: the ledger's own check
    expect(await t.err(call({ p_movement_type: 'sale', p_quantity: 1 }))).toBe('That value is not allowed.');
    expect(t.stock(p)).toBe(3);
    t.w.run('UPDATE store_settings SET allow_negative_stock = 1 WHERE store_id = ?', t.store);
    await call({ p_quantity: -4 });
    expect(t.stock(p)).toBe(-1);
  });
});

describe('stock lots', () => {
  it('receives a roll in the product\'s unit, raising stock through the ledger', async () => {
    const t = setup();
    const fabric = t.w.product(t.store, t.owner, { name: 'Ankara', stock: 0 });
    t.w.run("UPDATE products SET unit = 'metre' WHERE id = ?", fabric);
    const lot = await t.w.rpc<R>(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: fabric, p_lot_type: 'roll', p_quantity: 30, p_identifier: ' ROLL-1 ', p_cost_per_unit: 1200, p_expiry_date: '2027-03-01', p_notes: 'From Kano' });
    expect(lot).toMatchObject({ lot_type: 'roll', identifier: 'ROLL-1', unit_of_measure: 'metre', qty_received: 30, qty_available: 30, cost_per_unit: 1200, status: 'available', expiry_date: '2027-03-01', attributes: { received_notes: 'From Kano' } });
    expect(t.stock(fabric)).toBe(30);
    const mv = t.w.get<R>("SELECT * FROM inventory_movements WHERE source_type = 'stock_lot' AND source_id = ?", lot.id);
    expect(mv).toMatchObject({ movement_type: 'replenishment', quantity: 30, quantity_before: 0, quantity_after: 30, reason: 'Received 30 metre · ROLL-1' });
    // a second roll gets the next place in line
    const lot2 = await t.w.rpc<R>(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: fabric, p_lot_type: 'bulk', p_quantity: 2.5 });
    expect(Number(lot2.lot_seq)).toBeGreaterThan(Number(lot.lot_seq));
    expect(lot2.unit_of_measure).toBe('metre');
    expect(t.stock(fabric)).toBe(32.5);
  });

  it('a sale takes from the roll it came from (sale_once)', async () => {
    const t = setup();
    const fabric = t.w.product(t.store, t.owner, { name: 'Ankara', stock: 0, price: 2000 });
    const roll = await t.w.rpc<R>(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: fabric, p_lot_type: 'roll', p_quantity: 30, p_identifier: 'ROLL-1' });
    const sale = await t.w.rpc<R>(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: fabric, quantity: 4 }], p_payments: [{ method: 'cash', amount: 8000, verificationStatus: 'verified' }] });
    expect(t.w.get<R>('SELECT lot_id FROM sale_items WHERE sale_id = ?', sale.id).lot_id).toBe(roll.id);
    expect(t.w.get<R>('SELECT qty_available FROM stock_lots WHERE id = ?', roll.id).qty_available).toBe(26);
  });

  it('checks the stock type, quantity and identifier, and who is receiving', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 0 });
    const cashier = t.w.staff(t.store, 'cashier');
    const call = (extra: R, who = t.owner) => t.w.rpc(who, 'receive_stock_lot', { p_store_id: t.store, p_product_id: p, p_lot_type: 'batch', p_quantity: 5, p_identifier: 'B1', ...extra });
    expect(await t.err(call({ p_lot_type: 'crate' }))).toBe('Unknown stock type: crate');
    expect(await t.err(call({ p_quantity: 0 }))).toBe('Quantity to receive must be greater than zero');
    expect(await t.err(call({ p_lot_type: 'serial', p_quantity: 2 }))).toBe('A serialized unit is received one at a time (got 2)');
    expect(await t.err(call({ p_identifier: ' ' }))).toBe('A batch needs an identifier (batch number or roll number)');
    expect(await t.err(call({ p_lot_type: 'serial', p_quantity: 1, p_identifier: null }))).toBe('A serialized unit needs a serial number or IMEI');
    expect(await t.err(call({}, cashier))).toBe('Permission denied: inventory:adjust required');
    expect(await t.err(call({}, null))).toBe('Authentication required');
    const other = t.w.business('Bo Stores', 'Bo');
    expect(await t.err(call({ p_product_id: t.w.product(other.store, other.owner) }))).toBe('Product not found in this store');
    await call({});
    expect(await t.err(call({}))).toBe('duplicate key value violates unique constraint');
    expect(t.stock(p)).toBe(5);
  });

  it('writing off a lot takes its stock out through the ledger; making it available puts it back', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 0 });
    const lot = await t.w.rpc<R>(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: p, p_lot_type: 'batch', p_quantity: 12, p_identifier: 'B7' });
    expect(await t.err(t.w.rpc(t.owner, 'adjust_stock_lot', { p_lot_id: lot.id, p_new_status: 'written_off', p_reason: 'no' }))).toBe('A reason is required when adjusting stock');
    expect(await t.err(t.w.rpc(t.owner, 'adjust_stock_lot', { p_lot_id: lot.id, p_new_status: 'depleted', p_reason: 'damaged' }))).toBe('Invalid stock status: depleted');
    expect(await t.err(t.w.rpc(t.owner, 'adjust_stock_lot', { p_lot_id: 'nope', p_new_status: 'expired', p_reason: 'damaged' }))).toBe('Stock lot not found');
    expect(await t.err(t.w.rpc(t.w.staff(t.store, 'cashier'), 'adjust_stock_lot', { p_lot_id: lot.id, p_new_status: 'expired', p_reason: 'damaged' }))).toBe('Permission denied: inventory:adjust required');
    const off = await t.w.rpc<R>(t.owner, 'adjust_stock_lot', { p_lot_id: lot.id, p_new_status: 'written_off', p_reason: 'Water damage' });
    expect(off).toMatchObject({ status: 'written_off', qty_available: 0 });
    expect(t.stock(p)).toBe(0);
    const mv = t.w.get<R>("SELECT * FROM inventory_movements WHERE movement_type = 'adjustment' AND source_id = ?", lot.id);
    expect(mv).toMatchObject({ quantity: -12, quantity_before: 12, quantity_after: 0, reason: 'WRITTEN OFF: Water damage' });
    // quarantining an empty lot changes nothing, so no ledger row
    await t.w.rpc(t.owner, 'adjust_stock_lot', { p_lot_id: lot.id, p_new_status: 'quarantined', p_reason: 'Checking' });
    expect(t.w.get<R>('SELECT count(*) AS n FROM inventory_movements WHERE source_id = ?', lot.id).n).toBe(2);
    await t.w.rpc(t.owner, 'adjust_stock_lot', { p_lot_id: lot.id, p_new_status: 'available', p_reason: 'All fine' });
    expect(t.stock(p)).toBe(12);
  });

  it('a variant lot keeps the variant\'s stock in step', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 0 });
    t.w.run("INSERT INTO product_variants (id, store_id, product_id, size, stock_qty, created_by) VALUES ('v1', ?, ?, 'M', 0, ?)", t.store, p, t.owner);
    const lot = await t.w.rpc<R>(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: p, p_lot_type: 'bulk', p_quantity: 6, p_variant_id: 'v1' });
    expect(t.stock('v1', 'product_variants')).toBe(6);
    await t.w.rpc(t.owner, 'adjust_stock_lot', { p_lot_id: lot.id, p_new_status: 'quarantined', p_reason: 'Checking' });
    expect(t.stock('v1', 'product_variants')).toBe(0);
  });

  it('refuses a variant that belongs to another product, leaving that variant alone', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 0 });
    const other = t.w.business('Bo Stores', 'Bo');
    const theirs = t.w.product(other.store, other.owner, { stock: 0 });
    t.w.run("INSERT INTO product_variants (id, store_id, product_id, size, stock_qty, created_by) VALUES ('vx', ?, ?, 'M', 2, ?)", other.store, theirs, other.owner);
    expect(await t.err(t.w.rpc(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: p, p_lot_type: 'bulk', p_quantity: 6, p_variant_id: 'vx' })))
      .toBe('That size or colour is not part of this product');
    expect(t.stock('vx', 'product_variants')).toBe(2);
    expect(t.stock(p)).toBe(0);
  });

  it('sweeps lots past their expiry date in the store asked for', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 0 });
    const old = await t.w.rpc<R>(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: p, p_lot_type: 'batch', p_quantity: 3, p_identifier: 'OLD', p_expiry_date: '2020-01-01' });
    await t.w.rpc(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: p, p_lot_type: 'batch', p_quantity: 3, p_identifier: 'NEW', p_expiry_date: '2099-01-01' });
    const other = t.w.business('Bo Stores', 'Bo');
    const theirs = t.w.product(other.store, other.owner, { stock: 0 });
    await t.w.rpc(other.owner, 'receive_stock_lot', { p_store_id: other.store, p_product_id: theirs, p_lot_type: 'batch', p_quantity: 1, p_identifier: 'X', p_expiry_date: '2020-01-01' });
    expect(await t.w.rpc(t.owner, 'sweep_expired_lots', { p_store_id: t.store })).toBe(1);
    expect(t.w.get<R>('SELECT status FROM stock_lots WHERE id = ?', old.id).status).toBe('expired');
    expect(await t.w.rpc(t.owner, 'sweep_expired_lots', { p_store_id: t.store })).toBe(0);
    // with no store, every store (as in Postgres)
    expect(await t.w.rpc(null, 'sweep_expired_lots', {})).toBe(1);
  });

  it('lot costs only for people who may see costs', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 0 });
    const lot = await t.w.rpc<R>(t.owner, 'receive_stock_lot', { p_store_id: t.store, p_product_id: p, p_lot_type: 'bulk', p_quantity: 3, p_cost_per_unit: 450 });
    expect(await t.w.rpc(t.owner, 'get_stock_lot_costs', { p_store_id: t.store })).toEqual([{ lot_id: lot.id, cost_per_unit: 450 }]);
    expect(await t.w.rpc(t.w.staff(t.store, 'cashier'), 'get_stock_lot_costs', { p_store_id: t.store })).toEqual([]);
  });
});

describe('stock counts', () => {
  function count(t: ReturnType<typeof setup>, lines: Array<[string, number, number]>) {
    const id = t.w.id('count');
    t.w.run('INSERT INTO stock_counts (id, store_id, started_by) VALUES (?, ?, ?)', id, t.store, t.owner);
    for (const [p, expected, cost] of lines) t.w.run('INSERT INTO stock_count_lines (count_id, product_id, expected_qty, unit_cost) VALUES (?, ?, ?, ?)', id, p, expected, cost);
    return id;
  }

  it('applies counted minus expected, keeping sales made meanwhile', async () => {
    const t = setup();
    const rice = t.w.product(t.store, t.owner, { name: 'Rice 5kg', stock: 20, cost: 7500 });
    const milk = t.w.product(t.store, t.owner, { name: 'Peak Milk', stock: 6, cost: 300 });
    const c = count(t, [[rice, 20, 7500], [milk, 6, 300]]);
    await t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: rice, p_counted: 17 });
    await t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: milk, p_counted: 6 });
    expect(t.w.get<R>('SELECT counted_at FROM stock_count_lines WHERE count_id = ? AND product_id = ?', c, rice).counted_at).toBeTruthy();
    // a sale of 1 while counting
    await t.w.rpc(t.owner, 'apply_inventory_movement', { p_store_id: t.store, p_product_id: rice, p_movement_type: 'sale', p_quantity: -1, p_reason: 'test sale' });
    const r = await t.w.rpc<R>(t.owner, 'apply_stock_count', { p_count_id: c });
    expect(r).toEqual({ changed: 1, value_change: -22500 });
    expect(t.stock(rice)).toBe(16);
    expect(t.stock(milk)).toBe(6);
    const row = t.w.get<R>('SELECT status, finished_by, finished_at FROM stock_counts WHERE id = ?', c);
    expect(row.status).toBe('applied'); expect(row.finished_by).toBe(t.owner); expect(row.finished_at).toBeTruthy();
    const log = t.w.get<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'STOCK_COUNT_APPLIED' AND resource_id = ?", c);
    expect(JSON.parse(log.details)).toEqual({ products_changed: 1, value_change: -22500 });
    expect(await t.err(t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: rice, p_counted: 1 }))).toBe('This stock count is finished');
    expect(await t.err(t.w.rpc(t.owner, 'apply_stock_count', { p_count_id: c }))).toBe('This stock count is finished');
  });

  it('checks the count, the product and the number; hides counts from people who cannot adjust stock', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 5 });
    const notIn = t.w.product(t.store, t.owner, { stock: 5 });
    const c = count(t, [[p, 5, 100]]);
    const cashier = t.w.staff(t.store, 'cashier');
    expect(await t.err(t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: p, p_counted: -1 }))).toBe('A count cannot be negative');
    expect(await t.err(t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: notIn, p_counted: 1 }))).toBe('That product is not part of this count');
    expect(await t.err(t.w.rpc(cashier, 'set_stock_count_line', { p_count_id: c, p_product_id: p, p_counted: 1 }))).toBe('Stock count not found');
    expect(await t.err(t.w.rpc(cashier, 'apply_stock_count', { p_count_id: c }))).toBe('Stock count not found');
    expect(await t.err(t.w.rpc(cashier, 'cancel_stock_count', { p_count_id: c }))).toBe('Stock count not found');
    expect(await t.err(t.w.rpc(t.owner, 'apply_stock_count', { p_count_id: 'nope' }))).toBe('Stock count not found');
    // clearing a count
    await t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: p, p_counted: 3 });
    expect(await t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: p, p_counted: null })).toBeNull();
    expect(t.w.get<R>('SELECT counted_qty, counted_at FROM stock_count_lines WHERE count_id = ?', c)).toEqual({ counted_qty: null, counted_at: null });
    // nothing counted: nothing changes
    expect(await t.w.rpc(t.owner, 'apply_stock_count', { p_count_id: c })).toEqual({ changed: 0, value_change: 0 });
  });

  it('a count that would take stock below zero fails whole', async () => {
    const t = setup();
    const a = t.w.product(t.store, t.owner, { stock: 4 });
    const b = t.w.product(t.store, t.owner, { stock: 4 });
    const c = count(t, [[a, 4, 10], [b, 4, 10]]);
    await t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: a, p_counted: 6 });
    await t.w.rpc(t.owner, 'set_stock_count_line', { p_count_id: c, p_product_id: b, p_counted: 0 });
    t.w.run('UPDATE products SET stock_qty = 2 WHERE id = ?', b); // sold meanwhile
    expect(await t.err(t.w.rpc(t.owner, 'apply_stock_count', { p_count_id: c }))).toBe('Insufficient stock: movement would reduce stock below zero');
    expect(t.stock(a)).toBe(4);
    expect(t.w.get<R>('SELECT status FROM stock_counts WHERE id = ?', c).status).toBe('open');
  });

  it('cancelling closes an open count only', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 4 });
    const c = count(t, [[p, 4, 10]]);
    expect(await t.w.rpc(t.owner, 'cancel_stock_count', { p_count_id: c })).toBeNull();
    expect(t.w.get<R>('SELECT status, finished_by FROM stock_counts WHERE id = ?', c)).toEqual({ status: 'cancelled', finished_by: t.owner });
    await t.w.rpc(t.owner, 'cancel_stock_count', { p_count_id: c });
    expect(await t.err(t.w.rpc(t.owner, 'apply_stock_count', { p_count_id: c }))).toBe('This stock count is finished');
  });

  it('unit costs only for people who may see costs', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 4 });
    const c = count(t, [[p, 4, 380]]);
    expect(await t.w.rpc(t.owner, 'get_stock_count_costs', { p_count_id: c })).toEqual([{ product_id: p, unit_cost: 380 }]);
    expect(await t.w.rpc(t.w.staff(t.store, 'cashier'), 'get_stock_count_costs', { p_count_id: c })).toEqual([]);
    expect(await t.w.rpc(t.owner, 'get_stock_count_costs', { p_count_id: 'nope' })).toEqual([]);
  });
});

describe('stock transfers', () => {
  /** What send_stock_transfer leaves: stock out of the sender, lines on the way */
  function send(t: ReturnType<typeof setup>, to: string, lines: Array<{ product: string; qty: number }>) {
    const id = t.w.id('transfer');
    t.w.run('INSERT INTO stock_transfers (id, org_id, from_store_id, to_store_id, sent_by) VALUES (?, ?, ?, ?, ?)', id, t.org, t.store, to, t.owner);
    const ids: string[] = [];
    for (const l of lines) {
      const p = t.w.get<R>('SELECT * FROM products WHERE id = ?', l.product);
      const lineId = t.w.id('line');
      ids.push(lineId);
      t.w.run('INSERT INTO stock_transfer_lines (id, transfer_id, from_product_id, product_name, sku, unit, unit_cost, quantity_sent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', lineId, id, l.product, p.name, p.sku, p.unit, p.cost_price, l.qty);
      t.w.run('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?', l.qty, l.product);
    }
    return { id, lines: ids };
  }

  it('arrives at the branch in a new product made from the sender\'s, by SKU', async () => {
    const t = setup();
    const yaba = branch(t);
    const rice = t.w.product(t.store, t.owner, { name: 'Rice 5kg', sku: 'RICE5', price: 9000, cost: 7500, stock: 20 });
    t.w.run("UPDATE products SET barcode = '6151', reorder_level = 4 WHERE id = ?", rice);
    const tr = send(t, yaba, [{ product: rice, qty: 5 }]);
    expect(t.stock(rice)).toBe(15);
    const r = await t.w.rpc<R>(t.owner, 'receive_stock_transfer', { p_transfer_id: tr.id, p_lines: [{ lineId: tr.lines[0], quantityReceived: 4 }] });
    expect(r).toMatchObject({ id: tr.id, status: 'received', received_by: t.owner });
    const dest = t.w.get<R>("SELECT * FROM products WHERE store_id = ? AND sku = 'RICE5'", yaba);
    expect(dest).toMatchObject({ stock_qty: 4, cost_price: 7500, selling_price: 9000, barcode: '6151', reorder_level: 4, track_inventory: 1, created_by: t.owner });
    expect(t.w.get<R>('SELECT quantity_received, to_product_id FROM stock_transfer_lines WHERE id = ?', tr.lines[0])).toEqual({ quantity_received: 4, to_product_id: dest.id });
    const mv = t.w.get<R>("SELECT * FROM inventory_movements WHERE product_id = ? AND movement_type = 'transfer_in'", dest.id);
    expect(mv).toMatchObject({ quantity: 4, reason: 'From Ada Stores main', source_type: 'stock_transfer', source_id: tr.id });
    expect(t.w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'STOCK_TRANSFER_RECEIVED' AND resource_id = ?", tr.id).n).toBe(1);
    expect(await t.err(t.w.rpc(t.owner, 'receive_stock_transfer', { p_transfer_id: tr.id }))).toBe('This transfer was already received');
  });

  it('a line left out arrives in full, into the product the branch already has', async () => {
    const t = setup();
    const yaba = branch(t);
    const milk = t.w.product(t.store, t.owner, { name: 'Peak Milk', sku: 'MILK', stock: 10 });
    const theirs = t.w.product(yaba, t.owner, { name: 'Peak Milk tin', sku: 'MILK', stock: 1 });
    const tr = send(t, yaba, [{ product: milk, qty: 3 }]);
    await t.w.rpc(t.owner, 'receive_stock_transfer', { p_transfer_id: tr.id });
    expect(t.stock(theirs)).toBe(4);
  });

  it('checks quantities and who may receive', async () => {
    const t = setup();
    const yaba = branch(t);
    const milk = t.w.product(t.store, t.owner, { name: 'Peak Milk', sku: 'MILK', stock: 10 });
    const tr = send(t, yaba, [{ product: milk, qty: 3 }]);
    const cashier = t.w.staff(yaba, 'cashier');
    const other = t.w.business('Bo Stores', 'Bo');
    expect(await t.err(t.w.rpc(t.owner, 'receive_stock_transfer', { p_transfer_id: tr.id, p_lines: [{ lineId: tr.lines[0], quantityReceived: 4 }] }))).toBe('You cannot receive more Peak Milk than was sent');
    expect(await t.err(t.w.rpc(t.owner, 'receive_stock_transfer', { p_transfer_id: tr.id, p_lines: [{ lineId: tr.lines[0], quantityReceived: -1 }] }))).toBe('A received quantity cannot be negative');
    expect(await t.err(t.w.rpc(cashier, 'receive_stock_transfer', { p_transfer_id: tr.id }))).toBe('Transfer not found');
    expect(await t.err(t.w.rpc(other.owner, 'receive_stock_transfer', { p_transfer_id: tr.id }))).toBe('Transfer not found');
    expect(await t.err(t.w.rpc(null, 'receive_stock_transfer', { p_transfer_id: tr.id }))).toBe('Transfer not found');
    // nothing arrived: the line is recorded, no stock moves
    await t.w.rpc(t.owner, 'receive_stock_transfer', { p_transfer_id: tr.id, p_lines: [{ lineId: tr.lines[0], quantityReceived: 0 }] });
    const dest = t.w.get<R>("SELECT id, stock_qty FROM products WHERE store_id = ? AND sku = 'MILK'", yaba);
    expect(dest.stock_qty).toBe(0);
    expect(t.w.get<R>('SELECT count(*) AS n FROM inventory_movements WHERE product_id = ?', dest.id).n).toBe(0);
  });

  it('cancelling a transfer on the way puts the stock back', async () => {
    const t = setup();
    const yaba = branch(t);
    const milk = t.w.product(t.store, t.owner, { name: 'Peak Milk', sku: 'MILK', stock: 10 });
    const tr = send(t, yaba, [{ product: milk, qty: 2 }]);
    expect(t.stock(milk)).toBe(8);
    const other = t.w.business('Bo Stores', 'Bo');
    expect(await t.err(t.w.rpc(other.owner, 'cancel_stock_transfer', { p_transfer_id: tr.id }))).toBe('Transfer not found');
    const r = await t.w.rpc<R>(t.owner, 'cancel_stock_transfer', { p_transfer_id: tr.id });
    expect(r).toMatchObject({ status: 'cancelled', received_by: t.owner });
    expect(t.stock(milk)).toBe(10);
    expect(t.w.get<R>("SELECT reason FROM inventory_movements WHERE product_id = ? AND movement_type = 'transfer_in'", milk).reason).toBe('Transfer cancelled');
    expect(await t.err(t.w.rpc(t.owner, 'cancel_stock_transfer', { p_transfer_id: tr.id }))).toBe('Only a transfer that is still on the way can be cancelled');
    expect(await t.err(t.w.rpc(t.owner, 'receive_stock_transfer', { p_transfer_id: tr.id }))).toBe('This transfer was already cancelled');
  });
});

describe('save_product_variants', () => {
  const options = [{ name: 'Size', values: ['M', 'L'] }, { name: 'Colour', values: ['Red', 'Blue'] }];
  const variant = (t: ReturnType<typeof setup>, p: string, size: string, colour: string) =>
    t.w.get<R>('SELECT * FROM product_variants WHERE product_id = ? AND size IS ? AND colour IS ?', p, size, colour);

  it('sets each variant and makes the product stock their total, through the ledger', async () => {
    const t = setup();
    const shirt = t.w.product(t.store, t.owner, { name: 'Ankara shirt', sku: 'ANK-1', price: 10000, stock: 0 });
    const r = await t.w.rpc(t.owner, 'save_product_variants', { p_product_id: shirt, p_options: options, p_variants: [
      { size: 'M', colour: 'Red', sku: 'ANK-M-RED', barcode: '8000001', stock: 5 },
      { size: 'L', colour: 'Red', sku: 'ANK-L-RED', stock: 3, price: 12000 },
      { size: 'M', colour: 'Blue', sku: 'ANK-M-BLU', stock: 2 },
    ] });
    expect(r).toEqual({ variants: 3 });
    expect(t.stock(shirt)).toBe(10);
    const mv = t.w.get<R>('SELECT quantity, movement_type, reason FROM inventory_movements WHERE product_id = ?', shirt);
    expect(mv).toEqual({ quantity: 10, movement_type: 'adjustment', reason: 'Stock set by size/colour' });
    expect(JSON.parse(String(t.w.get<R>('SELECT variant_options FROM products WHERE id = ?', shirt).variant_options)).map((o: R) => o.name)).toEqual(['Size', 'Colour']);
    expect(variant(t, shirt, 'L', 'Red')).toMatchObject({ selling_price: 12000, stock_qty: 3, status: 'active', sku: 'ANK-L-RED' });

    // selling a variant uses it (the selling area's work)
    const lr = variant(t, shirt, 'L', 'Red');
    await t.w.rpc(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: shirt, variantId: lr.id, quantity: 2 }], p_payments: [{ method: 'cash', amount: 24000, verificationStatus: 'verified' }] });
    expect(t.stock(String(lr.id), 'product_variants')).toBe(1);
    expect(t.stock(shirt)).toBe(8);

    // removing one archives it, and the product follows
    const mr = variant(t, shirt, 'M', 'Red');
    await t.w.rpc(t.owner, 'save_product_variants', { p_product_id: shirt, p_options: [{ name: 'Size', values: ['M'] }, { name: 'Colour', values: ['Red'] }],
      p_variants: [{ size: 'M', colour: 'Red', sku: 'ANK-M-RED', barcode: '8000001', stock: mr.stock_qty }] });
    expect(variant(t, shirt, 'L', 'Red')).toMatchObject({ status: 'archived', stock_qty: 0 });
    expect(variant(t, shirt, 'M', 'Red').id).toBe(mr.id);
    expect(t.stock(shirt)).toBe(5);

    // no variants: options cleared, stock left alone
    expect(await t.w.rpc(t.owner, 'save_product_variants', { p_product_id: shirt, p_options: options, p_variants: [] })).toEqual({ variants: 0 });
    expect(t.w.get<R>('SELECT variant_options FROM products WHERE id = ?', shirt).variant_options).toBe('[]');
    expect(t.stock(shirt)).toBe(5);
  });

  it('checks options, variants, prices, stock, SKUs, barcodes and permission', async () => {
    const t = setup();
    const shirt = t.w.product(t.store, t.owner, { name: 'Ankara shirt', sku: 'ANK-1', stock: 0 });
    const belt = t.w.product(t.store, t.owner, { name: 'Belt', sku: 'BLT-1', stock: 0 });
    t.w.run("UPDATE products SET barcode = '999' WHERE id = ?", belt);
    const other = t.w.business('Bo Stores', 'Bo');
    const save = (variants: unknown, opts: unknown = [], who = t.owner) => t.w.rpc(who, 'save_product_variants', { p_product_id: shirt, p_options: opts, p_variants: variants });
    expect(await t.err(save([], [{}, {}, {}]))).toBe('A product can have up to two options, such as Size and Colour');
    expect(await t.err(save(Array.from({ length: 201 }, (_, i) => ({ size: String(i) }))))).toBe('A product can have up to 200 variants');
    expect(await t.err(save([{ size: ' ', colour: '' }]))).toBe('Each variant needs a size or colour');
    expect(await t.err(save([{ size: 'M', price: -1 }]))).toBe('Price cannot be negative');
    expect(await t.err(save([{ size: 'M', stock: -1 }]))).toBe('Stock cannot be negative');
    expect(await t.err(save([{ size: 'M', sku: 'BLT-1' }]))).toBe('SKU BLT-1 is already used by another product');
    expect(await t.err(save([{ size: 'M', barcode: '999' }]))).toBe('Barcode 999 is already used by a product');
    expect(await t.err(save([], [], other.owner))).toBe('Permission denied: product:update required');
    expect(await t.err(save([], [], t.w.staff(t.store, 'cashier')))).toBe('Permission denied: product:update required');
    expect(await t.err(t.w.rpc(t.owner, 'save_product_variants', { p_product_id: 'nope', p_options: [], p_variants: [] }))).toBe('Product not found');
    expect(await t.err(t.w.rpc(null, 'save_product_variants', { p_product_id: shirt }))).toBe('Authentication required');
    expect(t.w.get<R>('SELECT count(*) AS n FROM product_variants').n).toBe(0);
  });

  it('a product that does not track stock keeps its stock figure', async () => {
    const t = setup();
    const svc = t.w.product(t.store, t.owner, { name: 'Tailoring', stock: 0, trackInventory: false });
    await t.w.rpc(t.owner, 'save_product_variants', { p_product_id: svc, p_options: [{ name: 'Size', values: ['M'] }], p_variants: [{ size: 'M', stock: 4 }] });
    expect(t.stock(svc)).toBe(0);
    expect(t.w.get<R>('SELECT count(*) AS n FROM inventory_movements WHERE product_id = ?', svc).n).toBe(0);
  });
});

describe('long lists', () => {
  it('saves 150 variants and labels 120 products in one call each (one bound list, not one parameter each)', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { stock: 0 });
    const many = Array.from({ length: 150 }, (_, i) => ({ size: `S${i}`, stock: 1 }));
    expect(await t.w.rpc(t.owner, 'save_product_variants', { p_product_id: p, p_options: [{ name: 'Size', values: ['S0'] }], p_variants: many })).toEqual({ variants: 150 });
    expect(t.stock(p)).toBe(150);
    expect(await t.w.rpc(t.owner, 'save_product_variants', { p_product_id: p, p_options: [{ name: 'Size', values: ['S0'] }], p_variants: many.slice(0, 120) })).toEqual({ variants: 120 });
    expect(t.w.get<R>("SELECT count(*) AS n FROM product_variants WHERE product_id = ? AND status = 'archived'", p).n).toBe(30);
    expect(t.stock(p)).toBe(120);
    const ids = Array.from({ length: 120 }, (_, i) => t.w.product(t.store, t.owner, { sku: `L-${i}`, stock: 0 }));
    const rows = await t.w.rpc<Array<{ id: string; barcode: string }>>(t.owner, 'ensure_product_barcodes', { p_product_ids: ids });
    expect(rows).toHaveLength(120);
    expect(t.w.get<R>("SELECT count(*) AS n FROM products WHERE barcode LIKE 'L-%'").n).toBe(120);
  });
});

describe('ensure_product_barcodes', () => {
  it('gives a product without a barcode its SKU, kept after', async () => {
    const t = setup();
    const belt = t.w.product(t.store, t.owner, { name: 'Belt', sku: 'BLT-1' });
    expect(await t.w.rpc(t.owner, 'ensure_product_barcodes', { p_product_ids: [belt] })).toEqual([{ id: belt, barcode: 'BLT-1' }]);
    expect(t.w.get<R>('SELECT barcode FROM products WHERE id = ?', belt).barcode).toBe('BLT-1');
    t.w.run("UPDATE products SET sku = 'CHANGED' WHERE id = ?", belt);
    expect(await t.w.rpc(t.owner, 'ensure_product_barcodes', { p_product_ids: [belt] })).toEqual([{ id: belt, barcode: 'BLT-1' }]);
  });

  it('falls back to the number Postgres made from the product id when the SKU will not do', async () => {
    const t = setup();
    // hashtext('0b7c5d6e-1234-4abc-8def-1234567890ab') is 1990613852 in Postgres
    t.w.run(`INSERT INTO products (id, store_id, name, sku, selling_price, created_by) VALUES ('0b7c5d6e-1234-4abc-8def-1234567890ab', ?, 'Garri', 'GÀRRI', 100, ?)`, t.store, t.owner);
    const a = t.w.product(t.store, t.owner, { name: 'A', sku: 'SAME' });
    const b = t.w.product(t.store, t.owner, { name: 'B', sku: 'B-1' });
    t.w.run("UPDATE products SET barcode = 'B-1' WHERE id = ?", a); // someone else uses b's SKU as a barcode
    const rows = await t.w.rpc<Array<{ id: string; barcode: string }>>(t.owner, 'ensure_product_barcodes', { p_product_ids: ['0b7c5d6e-1234-4abc-8def-1234567890ab', b] });
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.barcode]));
    expect(byId['0b7c5d6e-1234-4abc-8def-1234567890ab']).toBe('201990613852');
    expect(byId[b]).toMatch(/^2\d{11}$/);
  });

  it('needs product:update in each product\'s store', async () => {
    const t = setup();
    const belt = t.w.product(t.store, t.owner, { sku: 'BLT-1' });
    expect(await t.err(t.w.rpc(t.w.staff(t.store, 'cashier'), 'ensure_product_barcodes', { p_product_ids: [belt] }))).toBe('Permission denied: product:update required');
    expect(await t.err(t.w.rpc(null, 'ensure_product_barcodes', { p_product_ids: [belt] }))).toBe('Authentication required');
    expect(await t.w.rpc(t.owner, 'ensure_product_barcodes', { p_product_ids: [] })).toEqual([]);
  });
});

describe('suppliers', () => {
  it('adds a supplier once per name, any case, and lists them with what was spent', async () => {
    const t = setup();
    const s = await t.w.rpc<R>(t.owner, 'create_supplier', { p_store_id: t.store, p_name: '  Dangote Foods ', p_contact_name: 'Musa', p_phone: '0803', p_email: null, p_address: null, p_payment_terms: '30 days', p_notes: null });
    expect(s).toMatchObject({ name: 'Dangote Foods', contact_name: 'Musa', phone: '0803', payment_terms: '30 days', status: 'active', created_by: t.owner, store_id: t.store });
    expect(t.w.get<R>("SELECT details FROM audit_logs WHERE action = 'SUPPLIER_ADDED' AND resource_id = ?", s.id).details).toBe('{"name":"Dangote Foods"}');
    expect(await t.err(t.w.rpc(t.owner, 'create_supplier', { p_store_id: t.store, p_name: 'dangote foods' }))).toBe('You already have a supplier called dangote foods');
    expect(await t.err(t.w.rpc(t.owner, 'create_supplier', { p_store_id: t.store, p_name: '  ' }))).toBe('A supplier needs a name');
    expect(await t.err(t.w.rpc(t.w.staff(t.store, 'cashier'), 'create_supplier', { p_store_id: t.store, p_name: 'X' }))).toBe('Permission denied: supplier:create required');
    expect(await t.err(t.w.rpc(null, 'create_supplier', { p_store_id: t.store, p_name: 'X' }))).toBe('Authentication required');

    const b = await t.w.rpc<R>(t.owner, 'create_supplier', { p_store_id: t.store, p_name: 'Bua Sugar' });
    t.w.run("UPDATE suppliers SET status = 'inactive' WHERE id = ?", b.id);
    t.w.run("INSERT INTO expenses (store_id, description, category, amount, supplier_id, recorded_by) VALUES (?, 'Rice', 'stock', 1500, ?, ?)", t.store, s.id, t.owner);
    t.w.run("INSERT INTO expenses (store_id, description, category, amount, supplier_id, recorded_by) VALUES (?, 'Sugar', 'stock', 250.5, ?, ?)", t.store, s.id, t.owner);
    const list = await t.w.rpc<R[]>(t.owner, 'list_suppliers', { p_store_id: t.store });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: s.id, name: 'Dangote Foods', contact_name: 'Musa', phone: '0803', email: null, address: null, payment_terms: '30 days', status: 'active', expense_total: 1750.5 });
    expect(Object.keys(list[0]).sort()).toEqual(['address', 'contact_name', 'created_at', 'email', 'expense_total', 'id', 'name', 'payment_terms', 'phone', 'status']);
    const all = await t.w.rpc<R[]>(t.owner, 'list_suppliers', { p_store_id: t.store, p_include_inactive: true });
    expect(all.map((r) => r.name)).toEqual(['Bua Sugar', 'Dangote Foods']);
    expect(all[0].expense_total).toBe(0);
    expect(await t.err(t.w.rpc(t.w.staff(t.store, 'cashier'), 'list_suppliers', { p_store_id: t.store }))).toBe('Permission denied: supplier:view required');
  });

  it('payments clear the oldest deliveries first, never more than owed', async () => {
    const t = setup();
    const s = await t.w.rpc<R>(t.owner, 'create_supplier', { p_store_id: t.store, p_name: 'Dangote Foods' });
    const p1 = t.w.id('purchase');
    const p2 = t.w.id('purchase');
    t.w.run("INSERT INTO purchases (id, store_id, supplier_id, purchased_on, total, amount_paid, payment_method, recorded_by) VALUES (?, ?, ?, '2026-11-01', 87680, 50000, 'transfer', ?)", p1, t.store, s.id, t.owner);
    t.w.run("INSERT INTO purchases (id, store_id, supplier_id, purchased_on, total, amount_paid, payment_method, recorded_by) VALUES (?, ?, ?, '2026-11-20', 300, 0, 'credit', ?)", p2, t.store, s.id, t.owner);
    const pay = (extra: R, who = t.owner) => t.w.rpc(who, 'record_supplier_payment', { p_store_id: t.store, p_supplier_id: s.id, p_amount: 30000, ...extra });
    expect(await t.err(pay({ p_amount: 999999 }))).toBe('That is more than you owe (37,980.00)');
    expect(await t.err(pay({ p_amount: 0 }))).toBe('Enter an amount above zero');
    expect(await t.err(pay({ p_paid_on: '2999-01-01' }))).toBe('A payment cannot be dated in the future');
    expect(await t.err(pay({ p_payment_method: 'credit' }))).toBe('Unknown payment method');
    expect(await t.err(pay({ p_supplier_id: 'nope' }))).toBe('Supplier not found in this store');
    expect(await t.err(pay({}, t.w.staff(t.store, 'cashier')))).toBe('Permission denied: purchase:create required');
    expect(await t.err(pay({}, null))).toBe('Authentication required');

    expect(await pay({ p_payment_method: 'cash', p_reference: ' REF-1 ', p_notes: ' ' })).toBe(7980);
    expect(t.w.get<R>('SELECT amount_paid FROM purchases WHERE id = ?', p1).amount_paid).toBe(80000);
    const sp = t.w.rows<R>('SELECT purchase_id, amount, payment_method, reference, notes, paid_on, recorded_by FROM supplier_payments');
    expect(sp).toEqual([{ purchase_id: p1, amount: 30000, payment_method: 'cash', reference: 'REF-1', notes: null, paid_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), recorded_by: t.owner }]);
    // spills over from the oldest to the next; defaults to transfer
    expect(await pay({ p_amount: 7800, p_paid_on: '2026-12-01' })).toBe(180);
    expect(t.w.get<R>('SELECT amount_paid FROM purchases WHERE id = ?', p1).amount_paid).toBe(87680);
    expect(t.w.get<R>('SELECT amount_paid FROM purchases WHERE id = ?', p2).amount_paid).toBe(120);
    expect(t.w.rows<R>("SELECT amount, payment_method FROM supplier_payments WHERE paid_on = '2026-12-01' ORDER BY amount")).toEqual([{ amount: 120, payment_method: 'transfer' }, { amount: 7680, payment_method: 'transfer' }]);
    // just one delivery
    expect(await t.err(pay({ p_amount: 200, p_purchase_id: p2 }))).toBe('That is more than you owe (180.00)');
    expect(await pay({ p_amount: 180, p_purchase_id: p2 })).toBe(0);
    expect(t.w.get<R>("SELECT count(*) AS n FROM audit_logs WHERE action = 'SUPPLIER_PAID' AND resource_id = ?", s.id).n).toBe(3);
  });
});

describe('get_inventory_valuation', () => {
  it('values tracked active stock at cost and selling price, and counts low stock', async () => {
    const t = setup();
    const rice = t.w.product(t.store, t.owner, { name: 'Rice', price: 9000, cost: 7000, stock: 10 });
    t.w.run('UPDATE products SET reorder_level = 10 WHERE id = ?', rice);
    t.w.product(t.store, t.owner, { name: 'Milk', price: 400, cost: 300, stock: 2.5 });
    t.w.product(t.store, t.owner, { name: 'Service', price: 100, cost: 0, stock: 50, trackInventory: false });
    const gone = t.w.product(t.store, t.owner, { name: 'Old', price: 100, cost: 50, stock: 50 });
    t.w.run("UPDATE products SET status = 'archived' WHERE id = ?", gone);
    expect(await t.w.rpc(t.owner, 'get_inventory_valuation', { p_store_id: t.store })).toEqual([
      { product_count: 2, total_stock_qty: 12.5, total_cost_value: 70750, total_retail_value: 91000, low_stock_count: 1 },
    ]);
    expect(await t.err(t.w.rpc(t.w.staff(t.store, 'inventory_officer'), 'get_inventory_valuation', { p_store_id: t.store }))).toBe('Permission denied: reports:view required');
    expect(await t.err(t.w.rpc(null, 'get_inventory_valuation', { p_store_id: t.store }))).toBe('Authentication required');
    const empty = t.w.business('Bo Stores', 'Bo');
    expect(await t.w.rpc(empty.owner, 'get_inventory_valuation', { p_store_id: empty.store })).toEqual([
      { product_count: 0, total_stock_qty: 0, total_cost_value: 0, total_retail_value: 0, low_stock_count: 0 },
    ]);
  });
});

describe('read-only support sessions', () => {
  it('a platform admin acting as support cannot move stock or add suppliers', async () => {
    const t = setup();
    const admin = t.w.user('Support', { platformAdmin: true });
    t.w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", t.store, admin, t.w.roleId('owner'));
    t.w.run("INSERT INTO impersonation_sessions (admin_user_id, target_org_id, status, expires_at, reason) VALUES (?, ?, 'active', '2999-01-01T00:00:00.000Z', 'help')", admin, t.org);
    const p = t.w.product(t.store, t.owner, { stock: 5 });
    expect(await t.err(t.w.rpc(admin, 'apply_inventory_movement', { p_store_id: t.store, p_product_id: p, p_movement_type: 'replenishment', p_quantity: 1 }))).toBe('Impersonation is read-only');
    expect(await t.err(t.w.rpc(admin, 'create_supplier', { p_store_id: t.store, p_name: 'X' }))).toBe('Impersonation is read-only');
    expect(t.stock(p)).toBe(5);
  });

  it('closing a count or transfer that moves no stock is allowed, as in Postgres', async () => {
    const t = setup();
    const yaba = branch(t);
    const admin = t.w.user('Support', { platformAdmin: true });
    for (const s of [t.store, yaba]) t.w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", s, admin, t.w.roleId('owner'));
    t.w.run("INSERT INTO impersonation_sessions (admin_user_id, target_org_id, status, expires_at, reason) VALUES (?, ?, 'active', '2999-01-01T00:00:00.000Z', 'help')", admin, t.org);
    const p = t.w.product(t.store, t.owner, { stock: 5, sku: 'P1' });
    t.w.product(yaba, t.owner, { stock: 0, sku: 'P1' });
    // a count with nothing different applies; one with a difference does not
    const c1 = t.w.id('count');
    t.w.run('INSERT INTO stock_counts (id, store_id, started_by) VALUES (?, ?, ?)', c1, t.store, t.owner);
    t.w.run('INSERT INTO stock_count_lines (count_id, product_id, expected_qty, counted_qty, unit_cost) VALUES (?, ?, 5, 5, 0)', c1, p);
    expect(await t.w.rpc(admin, 'apply_stock_count', { p_count_id: c1 })).toEqual({ changed: 0, value_change: 0 });
    const c2 = t.w.id('count');
    t.w.run('INSERT INTO stock_counts (id, store_id, started_by) VALUES (?, ?, ?)', c2, t.store, t.owner);
    t.w.run('INSERT INTO stock_count_lines (count_id, product_id, expected_qty, counted_qty, unit_cost) VALUES (?, ?, 5, 4, 0)', c2, p);
    expect(await t.err(t.w.rpc(admin, 'apply_stock_count', { p_count_id: c2 }))).toBe('Impersonation is read-only');
    expect(t.w.get<R>('SELECT status FROM stock_counts WHERE id = ?', c2).status).toBe('open');
    // a transfer where nothing arrived, into a product the branch has
    const tr = t.w.id('transfer');
    t.w.run('INSERT INTO stock_transfers (id, org_id, from_store_id, to_store_id, sent_by) VALUES (?, ?, ?, ?, ?)', tr, t.org, t.store, yaba, t.owner);
    const line = t.w.id('line');
    t.w.run("INSERT INTO stock_transfer_lines (id, transfer_id, from_product_id, product_name, sku, quantity_sent) VALUES (?, ?, ?, 'P', 'P1', 1)", line, tr, p);
    expect(await t.err(t.w.rpc(admin, 'receive_stock_transfer', { p_transfer_id: tr }))).toBe('Impersonation is read-only');
    expect(await t.w.rpc<R>(admin, 'receive_stock_transfer', { p_transfer_id: tr, p_lines: [{ lineId: line, quantityReceived: 0 }] })).toMatchObject({ status: 'received' });
    expect(t.stock(p)).toBe(5);
  });
});
