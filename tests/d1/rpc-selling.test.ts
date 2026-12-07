// create_sale, allocate_lots_for_sale, void_sale and process_refund on D1:
// the cases from supabase/tests (cartons, packs, sale_once, wholesalers,
// variants, roles, till) that touch selling.
import { describe, expect, it } from 'vitest';
import { makeWorld, type World } from './fixtures';

type Sale = { id: string; sale_number: string; total: number; status: string; approved_by: string | null; cashier_id: string | null; till_session_id: string | null; amount_paid: number; change_due: number };
const cash = (amount: number) => [{ method: 'cash', amount, verificationStatus: 'verified' }];

/** D1 runs one batch at a time; the test shim needs the same for sales sent together */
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
  const biz = w.business();
  const sell = (items: unknown[], amount: number | unknown[], extra: Record<string, unknown> = {}, who = biz.owner) =>
    w.rpc<Sale>(who, 'create_sale', { p_store_id: biz.store, p_items: items, p_payments: Array.isArray(amount) ? amount : cash(amount), ...extra });
  const stock = (id: string, table = 'products') => Number(w.get<{ stock_qty: number }>(`SELECT stock_qty FROM ${table} WHERE id = ?`, id).stock_qty);
  const line = (saleId: string) => w.get<Record<string, unknown>>('SELECT * FROM sale_items WHERE sale_id = ?', saleId);
  return { w, ...biz, sell, stock, line };
}

describe('create_sale: pieces, packs and cartons', () => {
  function fanta(t: ReturnType<typeof setup>) {
    return t.w.product(t.store, t.owner, { name: 'Fanta 50cl', price: 500, stock: 96, packSize: 12, cartonSize: 4 });
  }

  it('a pack is 12 bottles at the bottle price, a carton 4 packs', async () => {
    const t = setup();
    const p = fanta(t);
    const pack = await t.sell([{ productId: p, quantity: 1, unit: 'pack' }], 6000);
    const l = t.line(pack.id);
    expect(l.line_total).toBe(6000); expect(l.quantity).toBe(12); expect(l.pack_name).toBe('Pack'); expect(l.pack_size).toBe(12);
    expect(t.stock(p)).toBe(84);
    const carton = await t.sell([{ productId: p, quantity: 1, unit: 'carton' }], 24000);
    const c = t.line(carton.id);
    expect(c.line_total).toBe(24000); expect(c.quantity).toBe(48); expect(c.pack_qty).toBe(1); expect(c.pack_name).toBe('Carton');
    expect(c.pack_size).toBe(48); expect(c.pack_price).toBe(24000); expect(c.unit_price).toBe(500);
    expect(t.stock(p)).toBe(36);
  });

  it('a lower pack or carton price is a bulk discount; the carton follows the pack unless it has its own', async () => {
    const t = setup();
    const p = fanta(t);
    t.w.run('UPDATE products SET pack_price = 5700, stock_qty = 200 WHERE id = ?', p);
    expect(t.line((await t.sell([{ productId: p, quantity: 2, unit: 'pack' }], 11400)).id).line_total).toBe(11400);
    expect(t.line((await t.sell([{ productId: p, quantity: 1, unit: 'carton' }], 22800)).id).line_total).toBe(22800);
    t.w.run('UPDATE products SET carton_price = 22000 WHERE id = ?', p);
    expect(t.line((await t.sell([{ productId: p, quantity: 1, unit: 'carton' }], 22000)).id).line_total).toBe(22000);
    expect(t.stock(p)).toBe(200 - 24 - 48 - 48);
  });

  it('one sale mixes a carton, a pack and loose bottles from one stock', async () => {
    const t = setup();
    const p = fanta(t);
    t.w.run('UPDATE products SET stock_qty = 100 WHERE id = ?', p);
    const s = await t.sell([{ productId: p, quantity: 1, unit: 'carton' }, { productId: p, quantity: 1, unit: 'pack' }, { productId: p, quantity: 3 }], 31500);
    expect(s.total).toBe(31500);
    expect(t.stock(p)).toBe(100 - 48 - 12 - 3);
  });

  it("can't sell a carton when fewer bottles are left, and nothing changes", async () => {
    const t = setup();
    const p = fanta(t);
    t.w.run('UPDATE products SET stock_qty = 40 WHERE id = ?', p);
    await expect(t.sell([{ productId: p, quantity: 1, unit: 'carton' }], 24000)).rejects.toThrow(/stock/i);
    expect(t.stock(p)).toBe(40);
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM sales').n).toBe(0);
  });

  it('voiding a carton sale puts all 48 bottles back', async () => {
    const t = setup();
    const p = fanta(t);
    t.w.run('UPDATE products SET stock_qty = 100 WHERE id = ?', p);
    const s = await t.sell([{ productId: p, quantity: 1, unit: 'carton' }], 24000);
    expect(t.stock(p)).toBe(52);
    const v = await t.w.rpc<Sale>(t.owner, 'void_sale', { p_sale_id: s.id, p_reason: 'Wrong customer' });
    expect(v.status).toBe('voided');
    expect(t.stock(p)).toBe(100);
  });

  it('a product without a pack or carton is only sold by the piece', async () => {
    const t = setup();
    const biscuit = t.w.product(t.store, t.owner, { name: 'Biscuit', price: 100, packSize: 10 });
    const loose = t.w.product(t.store, t.owner, { name: 'Sugar cube', price: 100 });
    await expect(t.sell([{ productId: biscuit, quantity: 1, unit: 'carton' }], 1000)).rejects.toThrow("Biscuit isn't sold by the carton");
    await expect(t.sell([{ productId: loose, quantity: 1, unit: 'pack' }], 100)).rejects.toThrow("Sugar cube isn't sold by the pack");
  });

  it('a carton needs a pack; removing the pack removes the carton', async () => {
    const t = setup();
    const p = fanta(t);
    const bad = t.w.product(t.store, t.owner, { name: 'No pack', cartonSize: 4 });
    expect(t.w.get<{ carton_size: number | null }>('SELECT carton_size FROM products WHERE id = ?', bad).carton_size).toBeNull();
    t.w.run('UPDATE products SET pack_size = NULL WHERE id = ?', p);
    const r = t.w.get<Record<string, unknown>>('SELECT carton_size, carton_name, carton_price FROM products WHERE id = ?', p);
    expect(r).toEqual({ carton_size: null, carton_name: null, carton_price: null });
  });

  it('a pack (named Carton) of 24 for a wholesaler, and pieces from the same stock', async () => {
    const t = setup();
    const indomie = t.w.product(t.store, t.owner, { name: 'Indomie 70g', price: 250, stock: 72, packName: 'Carton', packSize: 24, packPrice: 5400 });
    const w = t.line((await t.sell([{ productId: indomie, quantity: 2, unit: 'pack' }], 10800)).id);
    expect(w).toMatchObject({ quantity: 48, pack_qty: 2, pack_name: 'Carton', pack_size: 24, pack_price: 5400, line_total: 10800 });
    const r = t.line((await t.sell([{ productId: indomie, quantity: 5 }], 1250)).id);
    expect(r).toMatchObject({ quantity: 5, pack_qty: null, line_total: 1250 });
    expect(t.stock(indomie)).toBe(19);
    t.w.run('UPDATE products SET pack_price = NULL, stock_qty = 100 WHERE id = ?', indomie);
    expect(t.line((await t.sell([{ productId: indomie, quantity: 1, unit: 'pack' }], 6000)).id).line_total).toBe(24 * 250);
  });
});

describe('create_sale: the basics', () => {
  it('returns the sale row Postgres returned, numbered per store, with payments and a movement', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 500, stock: 10 });
    const s = await t.sell([{ productId: p, quantity: 2 }], 1500);
    expect(s).toMatchObject({ sale_number: '1', status: 'completed', total: 1000, amount_paid: 1500, change_due: 500, cashier_id: t.owner, till_session_id: null });
    expect((await t.sell([{ productId: p, quantity: 1 }], 500)).sale_number).toBe('2');
    const mv = t.w.get<Record<string, unknown>>("SELECT * FROM inventory_movements WHERE source_id = ? AND movement_type = 'sale'", s.id);
    expect(mv).toMatchObject({ quantity: -2, quantity_before: 10, quantity_after: 8, created_by: t.owner, acting_user_id: t.owner, source_type: 'sale' });
    const audit = t.w.get<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'SALE_CREATED' AND resource_id = ?", s.id);
    expect(JSON.parse(audit.details)).toEqual({ sale_number: '1', total: 1000, item_count: 1 });
  });

  it('refuses bad input with the Postgres messages', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 500 });
    await expect(t.sell([], 100)).rejects.toThrow('A sale must have at least one item');
    await expect(t.sell([{ productId: p, quantity: 1 }], [])).rejects.toThrow('A sale must have at least one payment');
    await expect(t.sell([{ productId: p, quantity: 0 }], 500)).rejects.toThrow('Item quantity must be greater than zero');
    await expect(t.sell([{ productId: 'nope', quantity: 1 }], 500)).rejects.toThrow('Product not found in store');
    await expect(t.sell([{ productId: p, quantity: 1 }], 400)).rejects.toThrow('Amount paid is less than the sale total');
    await expect(t.sell([{ productId: p, quantity: 1 }], [{ method: 'cash', amount: 0 }])).rejects.toThrow('Payment amount must be greater than zero');
    await expect(t.sell([{ productId: p, quantity: 1 }], [{ method: 'credit', amount: 500 }])).rejects.toThrow('A customer is required to use the credit payment method');
    await expect(t.sell([{ productId: p, quantity: 1 }], 500, { p_discount_total: 600 })).rejects.toThrow('Sale total cannot be negative');
    await expect(t.w.rpc(null, 'create_sale', { p_store_id: t.store })).rejects.toThrow('Authentication required');
    const officer = t.w.staff(t.store, 'inventory_officer');
    await expect(t.sell([{ productId: p, quantity: 1 }], 500, {}, officer)).rejects.toThrow('Permission denied: sales:create required');
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM sales').n).toBe(0);
  });

  it('stock may go below zero only when the store allows it; untracked products never move', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 100, stock: 1 });
    const service = t.w.product(t.store, t.owner, { name: 'Delivery', price: 1000, stock: 0, trackInventory: false });
    await expect(t.sell([{ productId: p, quantity: 2 }], 200)).rejects.toThrow('Insufficient stock: movement would reduce stock below zero');
    await t.sell([{ productId: service, quantity: 3 }], 3000);
    expect(t.stock(service)).toBe(0);
    t.w.run('UPDATE store_settings SET allow_negative_stock = 1 WHERE store_id = ?', t.store);
    await t.sell([{ productId: p, quantity: 3 }], 300);
    expect(t.stock(p)).toBe(-2);
  });

  it('stock is re-checked when the sale is written (another sale took it meanwhile)', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 100, stock: 5 });
    // two sales read the same 5 in stock; the D1 batches run one after the other
    const [a, b] = await Promise.allSettled([t.sell([{ productId: p, quantity: 4 }], 400), t.sell([{ productId: p, quantity: 4 }], 400)]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect(t.stock(p)).toBe(1);
  });

  it('requires a customer when the store says so; customers must be in the store and active', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 100 });
    t.w.run('UPDATE store_settings SET require_customer_for_sale = 1 WHERE store_id = ?', t.store);
    await expect(t.sell([{ productId: p, quantity: 1 }], 100)).rejects.toThrow('A customer is required for this sale');
    await expect(t.sell([{ productId: p, quantity: 1 }], 100, { p_customer_id: 'x' })).rejects.toThrow('Customer not found in store');
    t.w.run("INSERT INTO customers (id, store_id, name, is_active, created_by) VALUES ('c1', ?, 'Gone', 0, ?)", t.store, t.owner);
    await expect(t.sell([{ productId: p, quantity: 1 }], 100, { p_customer_id: 'c1' })).rejects.toThrow('Customer is inactive');
  });

  it('a credit sale adds to the balance within the limit, earns points, and a void takes both back', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 1000, stock: 50 });
    t.w.run('UPDATE store_settings SET loyalty_enabled = 1, loyalty_earn_rate = 0.01 WHERE store_id = ?', t.store);
    t.w.run("INSERT INTO customers (id, store_id, name, credit_limit, balance, loyalty_points, created_by) VALUES ('c1', ?, 'Mama Nkechi', 10000, 2000, 5, ?)", t.store, t.owner);
    await expect(t.sell([{ productId: p, quantity: 9 }], [{ method: 'credit', amount: 9000 }], { p_customer_id: 'c1' })).rejects.toThrow('Sale would exceed customer credit limit');
    const s = await t.sell([{ productId: p, quantity: 5 }], [{ method: 'credit', amount: 3000 }, { method: 'cash', amount: 2000 }], { p_customer_id: 'c1' });
    expect(t.w.get('SELECT balance, loyalty_points FROM customers WHERE id = ?', 'c1')).toEqual({ balance: 5000, loyalty_points: 55 });
    expect(t.w.get('SELECT type, amount, balance_before, balance_after FROM customer_credit_transactions')).toEqual({ type: 'sale_credit', amount: 3000, balance_before: 2000, balance_after: 5000 });
    expect(t.w.get('SELECT type, points, points_before, points_after FROM customer_loyalty_transactions')).toEqual({ type: 'earn', points: 50, points_before: 5, points_after: 55 });
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: s.id, p_reason: 'Wrong customer' });
    expect(t.w.get('SELECT balance, loyalty_points FROM customers WHERE id = ?', 'c1')).toEqual({ balance: 2000, loyalty_points: 5 });
    expect(t.w.rows("SELECT type, amount, balance_before, balance_after FROM customer_credit_transactions WHERE type = 'sale_void'")).toEqual([{ type: 'sale_void', amount: -3000, balance_before: 5000, balance_after: 2000 }]);
    expect(t.w.get("SELECT points, points_before, points_after FROM customer_loyalty_transactions WHERE type = 'void'")).toEqual({ points: -50, points_before: 55, points_after: 5 });
  });

  it('pending payments are recorded as pending; tax is added per line', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 1000 });
    t.w.run('UPDATE products SET tax_rate = 7.5 WHERE id = ?', p);
    const s = await t.sell([{ productId: p, quantity: 2, discountAmount: 200 }], [{ method: 'transfer', amount: 2135, reference: 'TRF1', verificationStatus: 'pending' }]);
    expect(t.line(s.id)).toMatchObject({ tax_amount: 135, discount_amount: 200, line_total: 1935 });
    // as in Postgres, a line discount lowers the line total and the tax but not the sale total
    expect(t.w.get('SELECT subtotal, tax_total, total FROM sales WHERE id = ?', s.id)).toEqual({ subtotal: 2000, tax_total: 135, total: 2135 });
    expect(t.w.get('SELECT method, verification_status, reference FROM sale_payments WHERE sale_id = ?', s.id)).toEqual({ method: 'transfer', verification_status: 'pending', reference: 'TRF1' });
  });
});

describe('create_sale: once per offline sale id (sale_once)', () => {
  it('the same sale sent twice is recorded once, and stock goes down once', async () => {
    const t = setup();
    const soap = t.w.product(t.store, t.owner, { name: 'Dettol Soap', price: 900, stock: 20 });
    const id = crypto.randomUUID();
    const first = await t.sell([{ productId: soap, quantity: 1 }], 900, { p_client_sale_id: id });
    const again = await t.sell([{ productId: soap, quantity: 1 }], 900, { p_client_sale_id: id });
    expect(again.id).toBe(first.id);
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM sales').n).toBe(1);
    expect(t.stock(soap)).toBe(19);
    // two different ids are two sales; no id still works
    await t.sell([{ productId: soap, quantity: 1 }], 900, { p_client_sale_id: crypto.randomUUID() });
    await t.sell([{ productId: soap, quantity: 1 }], 900);
    expect(t.stock(soap)).toBe(17);
  });

  it('the same id arriving twice at the same moment is still one sale', async () => {
    const t = setup();
    const soap = t.w.product(t.store, t.owner, { price: 900, stock: 20 });
    const id = crypto.randomUUID();
    const [a, b] = await Promise.all([t.sell([{ productId: soap, quantity: 1 }], 900, { p_client_sale_id: id }), t.sell([{ productId: soap, quantity: 1 }], 900, { p_client_sale_id: id })]);
    expect(a.id).toBe(b.id);
    expect(t.stock(soap)).toBe(19);
  });

  it('the same id in another branch is a different sale', async () => {
    const t = setup();
    const other = t.w.business('Second Shop', 'Ngozi');
    const p1 = t.w.product(t.store, t.owner, { price: 900 });
    const p2 = t.w.product(other.store, other.owner, { price: 900 });
    const id = crypto.randomUUID();
    await t.sell([{ productId: p1, quantity: 1 }], 900, { p_client_sale_id: id });
    const s = await t.w.rpc<Sale & { store_id: string }>(other.owner, 'create_sale', { p_store_id: other.store, p_items: [{ productId: p2, quantity: 1 }], p_payments: cash(900), p_client_sale_id: id });
    expect(s.store_id).toBe(other.store);
  });
});

describe('create_sale: lots', () => {
  function addLot(t: ReturnType<typeof setup>, product: string, qty: number, opts: { identifier?: string; seq?: number; expiry?: string; type?: string; variant?: string } = {}) {
    const id = t.w.id('lot');
    t.w.run(`INSERT INTO stock_lots (id, store_id, product_id, variant_id, lot_type, identifier, unit_of_measure, qty_received, qty_available, expiry_date, created_by, lot_seq)
      VALUES (?, ?, ?, ?, ?, ?, 'metre', ?, ?, ?, ?, ?)`, id, t.store, product, opts.variant ?? null, opts.type ?? 'roll', opts.identifier ?? id, qty, qty, opts.expiry ?? null, t.owner, opts.seq ?? 1);
    return id;
  }

  it('lot stock is taken in the same step as the sale, and the line carries the roll', async () => {
    const t = setup();
    const fabric = t.w.product(t.store, t.owner, { name: 'Ankara', price: 2000, stock: 30 });
    const roll = addLot(t, fabric, 30, { identifier: 'ROLL-1' });
    const s = await t.sell([{ productId: fabric, quantity: 4 }], 8000, { p_client_sale_id: crypto.randomUUID() });
    expect(t.line(s.id)).toMatchObject({ lot_id: roll, lot_identifier: 'ROLL-1', unit_of_measure: 'metre' });
    expect(t.w.get<{ qty_available: number }>('SELECT qty_available FROM stock_lots WHERE id = ?', roll).qty_available).toBe(26);
    expect(t.stock(fabric)).toBe(26);
    // the product level didn't move again, so only the sale's own movement
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM inventory_movements WHERE source_id = ?', s.id).n).toBe(1);
  });

  it('takes the soonest expiry first, across lots; a short lot never blocks the sale', async () => {
    const t = setup();
    const drug = t.w.product(t.store, t.owner, { name: 'Paracetamol', price: 100, stock: 10 });
    const later = addLot(t, drug, 6, { type: 'batch', identifier: 'B-LATE', expiry: '2099-01-01', seq: 1 });
    const sooner = addLot(t, drug, 4, { type: 'batch', identifier: 'B-SOON', expiry: '2098-01-01', seq: 2 });
    const s = await t.sell([{ productId: drug, quantity: 7 }], 700);
    expect(t.line(s.id).lot_id).toBe(sooner);
    expect(t.w.get('SELECT status, qty_available FROM stock_lots WHERE id = ?', sooner)).toEqual({ status: 'depleted', qty_available: 0 });
    expect(t.w.get<{ qty_available: number }>('SELECT qty_available FROM stock_lots WHERE id = ?', later).qty_available).toBe(3);
    expect(t.stock(drug)).toBe(3);
  });

  it('allocate_lots_for_sale takes lots for lines saved without them, and can require all of it', async () => {
    const t = setup();
    const fabric = t.w.product(t.store, t.owner, { name: 'Lace', price: 1000, stock: 10 });
    const s = await t.sell([{ productId: fabric, quantity: 5 }], 5000);
    const roll = addLot(t, fabric, 3, { identifier: 'R-1' });
    await expect(t.w.rpc(t.owner, 'allocate_lots_for_sale', { p_sale_id: s.id })).rejects.toThrow('Only 3 of 5 could be allocated from stock for this product');
    expect(await t.w.rpc(t.owner, 'allocate_lots_for_sale', { p_sale_id: s.id, p_require_full: false })).toBe(1);
    expect(t.line(s.id).lot_id).toBe(roll);
    expect(await t.w.rpc(t.owner, 'allocate_lots_for_sale', { p_sale_id: s.id })).toBe(0);
    await expect(t.w.rpc(t.owner, 'allocate_lots_for_sale', { p_sale_id: 'nope' })).rejects.toThrow('Sale not found');
    const officer = t.w.staff(t.store, 'inventory_officer');
    await expect(t.w.rpc(officer, 'allocate_lots_for_sale', { p_sale_id: s.id })).rejects.toThrow('Permission denied: sales:create required');
  });
});

describe('create_sale: wholesale (wholesalers.test)', () => {
  async function ws() {
    const t = setup();
    const manager = t.w.staff(t.store, 'manager', 'Musa');
    const cashier = t.w.staff(t.store, 'cashier', 'Bayo');
    await t.w.rpc(t.owner, 'set_staff_pin', { p_store_id: t.store, p_user_id: manager, p_pin: '5502' });
    const indomie = t.w.product(t.store, t.owner, { name: 'Indomie 70g', price: 250, stock: 500, packName: 'Carton', packSize: 24, packPrice: 5400 });
    const sugar = t.w.product(t.store, t.owner, { name: 'St Louis sugar', price: 1200, stock: 200 });
    t.w.run('UPDATE products SET wholesale_price = 1050 WHERE id = ?', sugar);
    t.w.run("INSERT INTO customers (id, store_id, name, is_wholesaler, created_by) VALUES ('chidi', ?, 'Chidi Stores', 1, ?)", t.store, t.owner);
    t.w.run("INSERT INTO customers (id, store_id, name, created_by) VALUES ('walkin', ?, 'Random buyer', ?)", t.store, t.owner);
    return { ...t, manager, cashier, indomie, sugar };
  }

  it('wholesale by the piece: the wholesale price, else the carton price shared out', async () => {
    const t = await ws();
    const s = await t.sell([{ productId: t.indomie, quantity: 7, price: 'wholesale' }, { productId: t.sugar, quantity: 3, price: 'wholesale' }], 7 * 225 + 3 * 1050, { p_customer_id: 'chidi' }, t.cashier);
    expect(s.total).toBe(1575 + 3150);
    const l = t.w.get<Record<string, unknown>>('SELECT * FROM sale_items WHERE sale_id = ? AND product_id = ?', s.id, t.indomie);
    expect(l).toMatchObject({ unit_price: 225, price_tier: 'wholesale', pack_qty: null });
    const loose = t.w.product(t.store, t.owner, { name: 'Sugar cube', price: 100 });
    await expect(t.sell([{ productId: loose, quantity: 1, price: 'wholesale' }], 100)).rejects.toThrow('Sugar cube has no wholesale price');
  });

  it("a cashier can't give wholesale prices to anyone else; a manager's PIN allows one sale", async () => {
    const t = await ws();
    const msg = "Wholesale prices need a wholesale customer or a manager's approval";
    await expect(t.sell([{ productId: t.sugar, quantity: 6, price: 'wholesale' }], 6300, { p_customer_id: 'walkin' }, t.cashier)).rejects.toThrow(msg);
    await expect(t.sell([{ productId: t.sugar, quantity: 6, price: 'wholesale' }], 6300, {}, t.cashier)).rejects.toThrow(msg);
    expect(await t.sell([{ productId: t.sugar, quantity: 6 }, { productId: t.indomie, quantity: 1, unit: 'pack' }], 7200 + 5400, { p_customer_id: 'walkin' }, t.cashier)).toBeTruthy();
    const ok = await t.w.rpc<{ ok: boolean }>(t.cashier, 'request_manager_override', { p_store_id: t.store, p_action: 'wholesale', p_pin: '5502' });
    expect(ok.ok).toBe(true);
    const s = await t.sell([{ productId: t.sugar, quantity: 10, price: 'wholesale' }], 10500, { p_customer_id: 'walkin' }, t.cashier);
    expect(s.approved_by).toBe(t.manager);
    await expect(t.sell([{ productId: t.sugar, quantity: 2, price: 'wholesale' }], 2100, { p_customer_id: 'walkin' }, t.cashier)).rejects.toThrow(msg);
    // managers and owners don't need a PIN
    expect(await t.sell([{ productId: t.sugar, quantity: 4, price: 'wholesale' }], 4200, {}, t.manager)).toBeTruthy();
    expect(await t.sell([{ productId: t.indomie, quantity: 6, price: 'wholesale' }], 1350, { p_customer_id: 'walkin' })).toBeTruthy();
  });

  it('a failed sale does not use up the approval', async () => {
    const t = await ws();
    await t.w.rpc(t.cashier, 'request_manager_override', { p_store_id: t.store, p_action: 'wholesale', p_pin: '5502' });
    await expect(t.sell([{ productId: t.sugar, quantity: 10, price: 'wholesale' }], 100, {}, t.cashier)).rejects.toThrow('Amount paid is less than the sale total');
    expect(t.w.get<{ used_at: string | null }>('SELECT used_at FROM manager_approvals').used_at).toBeNull();
  });
});

describe('create_sale: discount limit (roles.test)', () => {
  it('discounts above the branch limit need an approval; managers do not', async () => {
    const t = setup();
    const manager = t.w.staff(t.store, 'manager', 'Musa');
    const cashier = t.w.staff(t.store, 'cashier', 'Bayo');
    await t.w.rpc(t.owner, 'set_staff_pin', { p_store_id: t.store, p_user_id: manager, p_pin: '5502' });
    const milk = t.w.product(t.store, t.owner, { name: 'Peak Milk', price: 3200, stock: 100 });
    t.w.run('UPDATE store_settings SET discount_limit_percent = 10 WHERE store_id = ?', t.store);
    await expect(t.sell([{ productId: milk, quantity: 1 }], 3200, { p_discount_total: 640 }, cashier)).rejects.toThrow('A discount above 10 percent needs a manager PIN');
    expect(await t.sell([{ productId: milk, quantity: 1 }], 3200, { p_discount_total: 320 }, cashier)).toBeTruthy();
    // line discounts count too
    await expect(t.sell([{ productId: milk, quantity: 1, discountAmount: 400 }], 3200, { p_discount_total: 0 }, cashier)).rejects.toThrow(/above 10 percent/);
    const ok = await t.w.rpc<{ approval_id: string }>(cashier, 'request_manager_override', { p_store_id: t.store, p_action: 'discount', p_pin: '5502' });
    const s = await t.sell([{ productId: milk, quantity: 1 }], 3200, { p_discount_total: 640 }, cashier);
    expect(s.approved_by).toBe(manager);
    expect(t.w.get<{ used_at: string | null; used_for: string }>('SELECT used_at, used_for FROM manager_approvals WHERE id = ?', ok.approval_id)).toMatchObject({ used_for: s.id });
    expect(await t.sell([{ productId: milk, quantity: 1 }], 3200, { p_discount_total: 1600 }, manager)).toBeTruthy();
  });
});

describe('create_sale: variants (variants.test)', () => {
  function shirt(t: ReturnType<typeof setup>) {
    const p = t.w.product(t.store, t.owner, { name: 'Ankara shirt', sku: 'ANK-1', price: 10000, stock: 10 });
    const v = (id: string, size: string, colour: string, stock: number, price: number | null, sku: string) =>
      t.w.run("INSERT INTO product_variants (id, store_id, product_id, sku, size, colour, selling_price, stock_qty, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)", id, t.store, p, sku, size, colour, price, stock, t.owner);
    v('mr', 'M', 'Red', 5, null, 'ANK-M-RED'); v('lr', 'L', 'Red', 3, 12000, 'ANK-L-RED'); v('mb', 'M', 'Blue', 2, null, 'ANK-M-BLU');
    return p;
  }

  it('selling a variant charges its price, names the line and lowers both stocks', async () => {
    const t = setup();
    const p = shirt(t);
    const s = await t.sell([{ productId: p, variantId: 'lr', quantity: 2 }], 24000);
    expect(t.line(s.id)).toMatchObject({ product_name: 'Ankara shirt – L / Red', sku: 'ANK-L-RED', unit_price: 12000, variant_id: 'lr' });
    expect(s.total).toBe(24000);
    expect(t.stock('lr', 'product_variants')).toBe(1);
    expect(t.stock(p)).toBe(8);
    const s2 = await t.sell([{ productId: p, variantId: 'mr', quantity: 1 }], 10000);
    expect(t.line(s2.id)).toMatchObject({ product_name: 'Ankara shirt – M / Red', unit_price: 10000 });
  });

  it("you can't sell more of a variant than it has, or another product's variant", async () => {
    const t = setup();
    const p = shirt(t);
    const belt = t.w.product(t.store, t.owner, { name: 'Belt', price: 3000 });
    await expect(t.sell([{ productId: p, variantId: 'mb', quantity: 3 }], 30000)).rejects.toThrow('Insufficient stock for Ankara shirt (M / Blue)');
    await expect(t.sell([{ productId: p, variantId: 'mb', quantity: 2 }, { productId: p, variantId: 'mb', quantity: 1 }], 30000)).rejects.toThrow('Insufficient stock for Ankara shirt (M / Blue)');
    await expect(t.sell([{ productId: belt, variantId: 'mb', quantity: 1 }], 3000)).rejects.toThrow('That size or colour of Belt is no longer available');
  });

  it('voiding gives the variant its stock back; so does a refund', async () => {
    const t = setup();
    const p = shirt(t);
    const s = await t.sell([{ productId: p, variantId: 'mb', quantity: 2 }], 20000);
    expect(t.stock('mb', 'product_variants')).toBe(0);
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: s.id, p_reason: 'wrong size' });
    expect(t.stock('mb', 'product_variants')).toBe(2);
    const s2 = await t.sell([{ productId: p, variantId: 'mb', quantity: 2 }], 20000);
    const item = t.line(s2.id).id;
    await t.w.rpc(t.owner, 'process_refund', { p_sale_id: s2.id, p_amount: 10000, p_reason: 'returned one', p_method: 'cash', p_items: [{ saleItemId: item, quantity: 1 }] });
    expect(t.stock('mb', 'product_variants')).toBe(1);
  });
});

describe('void_sale and process_refund', () => {
  async function sold(t: ReturnType<typeof setup>, qty = 2) {
    const p = t.w.product(t.store, t.owner, { price: 1000, stock: 10 });
    const s = await t.sell([{ productId: p, quantity: qty }], qty * 1000);
    return { p, s };
  }

  it('void checks: permission, status, refunds, reason', async () => {
    const t = setup();
    const { s } = await sold(t);
    const cashier = t.w.staff(t.store, 'cashier');
    await expect(t.w.rpc(cashier, 'void_sale', { p_sale_id: s.id, p_reason: 'x' })).rejects.toThrow('Permission denied: sales:void required');
    await expect(t.w.rpc(t.owner, 'void_sale', { p_sale_id: 'nope', p_reason: 'x' })).rejects.toThrow('Sale not found');
    await expect(t.w.rpc(t.owner, 'void_sale', { p_sale_id: s.id, p_reason: '  ' })).rejects.toThrow('A reason is required to void a sale');
    await t.w.rpc(t.owner, 'process_refund', { p_sale_id: s.id, p_amount: 100, p_reason: 'dent', p_method: 'cash' });
    await expect(t.w.rpc(t.owner, 'void_sale', { p_sale_id: s.id, p_reason: 'x' })).rejects.toThrow('Cannot void a sale that has refunds; process or reverse the remaining balance first');
    const { s: s2 } = await sold(t);
    const v = await t.w.rpc<Sale & { voided_by: string; void_reason: string }>(t.owner, 'void_sale', { p_sale_id: s2.id, p_reason: 'rang twice' });
    expect(v).toMatchObject({ status: 'voided', voided_by: t.owner, void_reason: 'rang twice' });
    await expect(t.w.rpc(t.owner, 'void_sale', { p_sale_id: s2.id, p_reason: 'x' })).rejects.toThrow('Only completed sales can be voided');
    const mv = t.w.get<Record<string, unknown>>("SELECT * FROM inventory_movements WHERE source_type = 'sale_void'");
    expect(mv).toMatchObject({ movement_type: 'return', quantity: 2, reason: 'rang twice', source_id: s2.id });
    const audit = t.w.get<{ actor_id: string; changes: string; details: string }>("SELECT actor_id, changes, details FROM audit_logs WHERE action = 'SALE_VOIDED'");
    expect(audit.actor_id).toBe(t.owner);
    expect(JSON.parse(audit.details)).toEqual({ sale_number: '2', void_reason: 'rang twice' });
  });

  it('refund checks and the returned row', async () => {
    const t = setup();
    const { p, s } = await sold(t, 3);
    const item = t.line(s.id).id as string;
    const cashier = t.w.staff(t.store, 'cashier');
    const call = (args: Record<string, unknown>, who = t.owner) => t.w.rpc<Record<string, unknown>>(who, 'process_refund', { p_sale_id: s.id, p_amount: 1000, p_reason: 'broken', p_method: 'cash', ...args });
    await expect(call({}, cashier)).rejects.toThrow('Permission denied: sales:refund required');
    await expect(call({ p_amount: 0 })).rejects.toThrow('Refund amount must be greater than zero');
    await expect(call({ p_reason: '' })).rejects.toThrow('A reason is required to process a refund');
    await expect(call({ p_method: 'bitcoin' })).rejects.toThrow('Invalid refund method');
    await expect(call({ p_amount: 3001 })).rejects.toThrow('Refund amount exceeds the remaining refundable balance');
    await expect(call({ p_items: [{ saleItemId: item, quantity: 0 }] })).rejects.toThrow('Refund item quantity must be greater than zero');
    await expect(call({ p_items: [{ saleItemId: 'nope', quantity: 1 }] })).rejects.toThrow('Sale item not found on this sale');
    await expect(call({ p_items: [{ saleItemId: item, quantity: 4 }] })).rejects.toThrow('Refund quantity exceeds the remaining returnable quantity for Fanta 50cl');
    const r = await call({ p_items: [{ saleItemId: item, quantity: 1 }] });
    expect(r).toMatchObject({ sale_id: s.id, store_id: t.store, amount: 1000, reason: 'broken', method: 'cash', items: [{ saleItemId: item, quantity: 1 }], created_by: t.owner, cashier_id: t.owner, till_session_id: null, approved_by: null });
    expect(t.stock(p)).toBe(8);
    expect(t.w.get('SELECT refunded_quantity FROM sale_items WHERE id = ?', item)).toEqual({ refunded_quantity: 1 });
    expect(t.w.get('SELECT refunded_amount FROM sales WHERE id = ?', s.id)).toEqual({ refunded_amount: 1000 });
    await expect(call({ p_items: [{ saleItemId: item, quantity: 1 }, { saleItemId: item, quantity: 2 }] })).rejects.toThrow(/remaining returnable quantity/);
    await call({ p_amount: 2000 });
    await expect(call({ p_amount: 1 })).rejects.toThrow('Refund amount exceeds the remaining refundable balance');
    const audit = t.w.get<{ resource_name: string; details: string }>("SELECT resource_name, details FROM audit_logs WHERE action = 'REFUND_PROCESSED' AND resource_id = ?", r.id);
    expect(audit.resource_name).toBe('1');
    expect(JSON.parse(audit.details)).toEqual({ sale_id: s.id, amount: 1000, method: 'cash', reason: 'broken' });
  });

  it('a refund to credit lowers the balance; loyalty points go back in proportion', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 1000, stock: 50 });
    t.w.run('UPDATE store_settings SET loyalty_enabled = 1, loyalty_earn_rate = 0.01 WHERE store_id = ?', t.store);
    t.w.run("INSERT INTO customers (id, store_id, name, credit_limit, created_by) VALUES ('c1', ?, 'Ada', 100000, ?)", t.store, t.owner);
    const s = await t.sell([{ productId: p, quantity: 10 }], [{ method: 'credit', amount: 10000 }], { p_customer_id: 'c1' });
    expect(t.w.get('SELECT balance, loyalty_points FROM customers')).toEqual({ balance: 10000, loyalty_points: 100 });
    await t.w.rpc(t.owner, 'process_refund', { p_sale_id: s.id, p_amount: 2500, p_reason: 'short', p_method: 'credit' });
    expect(t.w.get('SELECT balance, loyalty_points FROM customers')).toEqual({ balance: 7500, loyalty_points: 75 });
    expect(t.w.get("SELECT amount, notes, source_type FROM customer_credit_transactions WHERE type = 'sale_void'")).toEqual({ amount: -2500, notes: 'short', source_type: 'sale_refund' });
  });

  it('a voided sale cannot be refunded', async () => {
    const t = setup();
    const { s } = await sold(t);
    await t.w.rpc(t.owner, 'void_sale', { p_sale_id: s.id, p_reason: 'x' });
    await expect(t.w.rpc(t.owner, 'process_refund', { p_sale_id: s.id, p_amount: 1, p_reason: 'r', p_method: 'cash' })).rejects.toThrow('Only completed sales can be refunded');
  });
});

describe('till tagging', () => {
  function openTill(w: World, store: string, by: string) {
    const id = w.id('till');
    w.run("INSERT INTO till_sessions (id, store_id, status, opened_by, opening_float) VALUES (?, ?, 'open', ?, 0)", id, store, by);
    return id;
  }

  it('a store that requires an open till refuses sales without one; sales and refunds join the open till', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { price: 3200, stock: 100 });
    const cashier = t.w.staff(t.store, 'cashier');
    t.w.run('UPDATE store_settings SET require_open_till = 1 WHERE store_id = ?', t.store);
    await expect(t.sell([{ productId: p, quantity: 1 }], 3200, {}, cashier)).rejects.toThrow('Open the till before selling (Till → Open till)');
    const till = openTill(t.w, t.store, cashier);
    const s = await t.sell([{ productId: p, quantity: 2 }], 10000, {}, cashier);
    expect(s.till_session_id).toBe(till);
    expect(s.cashier_id).toBe(cashier);
    // the owner has no till of their own: the store's only open one
    const r = await t.w.rpc<{ till_session_id: string; cashier_id: string }>(t.owner, 'process_refund', { p_sale_id: s.id, p_amount: 1000, p_reason: 'Damaged tin', p_method: 'cash' });
    expect(r.till_session_id).toBe(till);
    expect(r.cashier_id).toBe(t.owner);
  });
});
