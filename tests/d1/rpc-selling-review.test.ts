// Edge cases found when checking the selling port line by line against the
// Postgres functions: odd input shapes, PINs sent as numbers, list limits and
// the product-created audit after the carton clean-up.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { runQuery } from '../../workers/api/src/data/query';

const cash = (amount: number) => [{ method: 'cash', amount, verificationStatus: 'verified' }];

function setup() {
  const w = makeWorld();
  const biz = w.business('Review Shop', 'Ada');
  const manager = w.staff(biz.store, 'manager', 'Musa');
  const cashier = w.staff(biz.store, 'cashier', 'Bayo');
  const milk = w.product(biz.store, biz.owner, { name: 'Peak Milk', price: 1000, stock: 50 });
  const sell = (qty = 1) => w.rpc<{ id: string }>(biz.owner, 'create_sale', { p_store_id: biz.store, p_items: [{ productId: milk, quantity: qty }], p_payments: cash(1000 * qty) });
  return { w, ...biz, manager, cashier, milk, sell };
}

describe('create_sale: input shapes', () => {
  it('a list is required for items and payments, as jsonb_array_length did', async () => {
    const t = setup();
    const call = (items: unknown, payments: unknown) => t.w.rpc(t.owner, 'create_sale', { p_store_id: t.store, p_items: items, p_payments: payments });
    await expect(call({ productId: t.milk, quantity: 1 }, cash(1000))).rejects.toThrow('cannot get array length of a non-array');
    await expect(call([{ productId: t.milk, quantity: 1 }], 5)).rejects.toThrow('cannot get array length of a scalar');
    await expect(call([], cash(1000))).rejects.toThrow('A sale must have at least one item');
    await expect(call([{ productId: t.milk, quantity: 1 }], [])).rejects.toThrow('A sale must have at least one payment');
  });

  it('an empty line or payment gets the Postgres message, not a crash', async () => {
    const t = setup();
    await expect(t.w.rpc(t.owner, 'create_sale', { p_store_id: t.store, p_items: [null], p_payments: cash(1000) })).rejects.toThrow('Item quantity must be greater than zero');
    await expect(t.w.rpc(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: t.milk, quantity: 1 }], p_payments: [null] })).rejects.toThrow('Payment amount must be greater than zero');
    expect(t.w.get<{ n: number }>('SELECT count(*) AS n FROM sales').n).toBe(0);
    expect(t.w.get<{ stock_qty: number }>('SELECT stock_qty FROM products WHERE id = ?', t.milk).stock_qty).toBe(50);
  });

  it('a product from another business is not found, and nothing is written', async () => {
    const t = setup();
    const other = t.w.business('Other Shop', 'Obi');
    const theirs = t.w.product(other.store, other.owner, { name: 'Their milk', stock: 10 });
    await expect(t.w.rpc(t.owner, 'create_sale', { p_store_id: t.store, p_items: [{ productId: theirs, quantity: 1 }], p_payments: cash(500) })).rejects.toThrow('Product not found in store');
    await expect(t.w.rpc(t.owner, 'create_sale', { p_store_id: other.store, p_items: [{ productId: theirs, quantity: 1 }], p_payments: cash(500) })).rejects.toThrow('Permission denied: sales:create required');
    expect(t.w.get<{ stock_qty: number }>('SELECT stock_qty FROM products WHERE id = ?', theirs).stock_qty).toBe(10);
  });
});

describe('process_refund: input shapes', () => {
  it('p_items must be a list; an empty line is a bad quantity', async () => {
    const t = setup();
    const s = await t.sell(2);
    const refund = (items: unknown) => t.w.rpc(t.owner, 'process_refund', { p_sale_id: s.id, p_amount: 100, p_reason: 'r', p_method: 'cash', p_items: items });
    await expect(refund({ saleItemId: 'x', quantity: 1 })).rejects.toThrow('cannot extract elements from an object');
    await expect(refund(3)).rejects.toThrow('cannot extract elements from a scalar');
    await expect(refund([null])).rejects.toThrow('Refund item quantity must be greater than zero');
    expect(t.w.get<{ refunded_amount: number }>('SELECT refunded_amount FROM sales WHERE id = ?', s.id).refunded_amount).toBe(0);
    // an empty list refunds money only
    await refund([]);
    expect(t.w.get<{ refunded_amount: number }>('SELECT refunded_amount FROM sales WHERE id = ?', s.id).refunded_amount).toBe(100);
  });
});

describe('PINs sent as numbers', () => {
  it('set_staff_pin and identify_cashier read a number as its digits', async () => {
    const t = setup();
    await t.w.rpc(t.owner, 'set_staff_pin', { p_store_id: t.store, p_user_id: t.cashier, p_pin: 4829 });
    await expect(t.w.rpc(t.owner, 'set_staff_pin', { p_store_id: t.store, p_user_id: t.manager, p_pin: 48.5 })).rejects.toThrow('A PIN is 4 to 6 digits');
    await expect(t.w.rpc(t.owner, 'set_staff_pin', { p_store_id: t.store, p_user_id: t.manager, p_pin: { pin: '5502' } })).rejects.toThrow('A PIN is 4 to 6 digits');
    // after this the owner's account acts as Bayo, with a cashier's permissions
    const who = await t.w.rpc<{ ok: boolean; user_id: string }>(t.owner, 'identify_cashier', { p_store_id: t.store, p_pin: 4829 });
    expect(who).toMatchObject({ ok: true, user_id: t.cashier });
  });
});

describe('request_manager_override context', () => {
  it('keeps whatever JSON was sent, and {} when none', async () => {
    const t = setup();
    await t.w.rpc(t.owner, 'set_staff_pin', { p_store_id: t.store, p_user_id: t.manager, p_pin: '5502' });
    const a = await t.w.rpc<{ approval_id: string }>(t.cashier, 'request_manager_override', { p_store_id: t.store, p_action: 'discount', p_pin: '5502', p_context: ['line', 2] });
    const b = await t.w.rpc<{ approval_id: string }>(t.cashier, 'request_manager_override', { p_store_id: t.store, p_action: 'discount', p_pin: '5502', p_context: null });
    const ctx = (id: string) => JSON.parse(t.w.get<{ context: string }>('SELECT context FROM manager_approvals WHERE id = ?', id).context);
    expect(ctx(a.approval_id)).toEqual(['line', 2]);
    expect(ctx(b.approval_id)).toEqual({});
  });
});

describe('list_recent_refunds limits', () => {
  it('null means no limit, a negative limit is refused', async () => {
    const t = setup();
    const s = await t.sell(1);
    for (const amount of [100, 200, 300]) await t.w.rpc(t.owner, 'process_refund', { p_sale_id: s.id, p_amount: amount, p_reason: 'r', p_method: 'cash' });
    expect(await t.w.rpc<unknown[]>(t.owner, 'list_recent_refunds', { p_store_id: t.store, p_limit: null })).toHaveLength(3);
    expect(await t.w.rpc<unknown[]>(t.owner, 'list_recent_refunds', { p_store_id: t.store, p_limit: 0 })).toHaveLength(0);
    await expect(t.w.rpc(t.owner, 'list_recent_refunds', { p_store_id: t.store, p_limit: -1 })).rejects.toThrow('LIMIT must not be negative');
  });
});

describe('product created audit after the carton clean-up', () => {
  it('a product added from the app with a carton but no pack is logged without the carton', async () => {
    const t = setup();
    const r = await runQuery(t.w.access(t.owner), { table: 'products', action: 'insert', values: { store_id: t.store, name: 'Loose rice', sku: 'RICE', selling_price: 900, carton_name: 'Bag', carton_size: 10, carton_price: 8000, created_by: t.owner }, returning: true, single: 'one' });
    const id = (r.data as { id: string }).id;
    expect(t.w.get('SELECT carton_name, carton_size, carton_price FROM products WHERE id = ?', id)).toEqual({ carton_name: null, carton_size: null, carton_price: null });
    const details = JSON.parse(t.w.get<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'PRODUCT_CREATED' AND resource_id = ?", id).details);
    expect(details).toMatchObject({ name: 'Loose rice', carton_name: null, carton_size: null, carton_price: null });
    // with a pack, the carton stays and is logged
    const p = t.w.product(t.store, t.owner, { name: 'Fanta', packSize: 12, cartonSize: 4, cartonPrice: 22000 });
    const d2 = JSON.parse(t.w.get<{ details: string }>("SELECT details FROM audit_logs WHERE action = 'PRODUCT_CREATED' AND resource_id = ?", p).details);
    expect(d2).toMatchObject({ carton_name: 'Carton', carton_size: 4, carton_price: 22000 });
  });
});
