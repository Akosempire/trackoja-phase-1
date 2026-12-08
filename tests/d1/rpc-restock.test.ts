// Restock on D1: suppliers with balances, deliveries, stock counts, branch
// transfers and low stock (ported from 20261030002001_restock_counts_transfers.sql).
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';

type R = Record<string, any>;

function setup() {
  const w = makeWorld();
  const { owner, store, org } = w.business('Restock Shop', 'Ada');
  const rice = w.product(store, owner, { name: 'Rice 5kg', price: 9000, cost: 7000, stock: 4 });
  w.run('UPDATE products SET reorder_level = 10 WHERE id = ?', rice);
  const oil = w.product(store, owner, { name: 'Oil 1L', price: 2500, cost: 2000, stock: 50 });
  return { w, owner, store, org, rice, oil };
}

describe('suppliers and deliveries', () => {
  it('receives a delivery: stock up, average cost, part paid, an expense, and the supplier owed the rest', async () => {
    const t = setup();
    const sup = await t.w.rpc<R>(t.owner, 'create_supplier', { p_store_id: t.store, p_name: 'Mama Put Foods' });
    const p = await t.w.rpc<R>(t.owner, 'receive_purchase', {
      p_store_id: t.store, p_supplier_id: sup.id, p_items: [{ productId: t.rice, quantity: 6, unitCost: 8000 }], p_amount_paid: 20000, p_reference: 'INV-9',
    });
    expect(p).toMatchObject({ total: 48000, amount_paid: 20000, reference: 'INV-9' });
    expect(p.expense_id).toBeTruthy();
    const rice = t.w.get<R>('SELECT stock_qty, cost_price FROM products WHERE id = ?', t.rice);
    // (4 × 7000 + 6 × 8000) / 10
    expect(rice).toEqual({ stock_qty: 10, cost_price: 7600 });
    expect(t.w.get<R>("SELECT amount, category FROM expenses WHERE id = ?", p.expense_id)).toEqual({ amount: 48000, category: 'stock' });

    const balances = await t.w.rpc<R[]>(t.owner, 'list_supplier_balances', { p_store_id: t.store });
    expect(balances[0]).toMatchObject({ name: 'Mama Put Foods', purchase_count: 1, purchased_total: 48000, paid_total: 20000, owed: 28000 });
    const history = await t.w.rpc<R[]>(t.owner, 'list_purchase_history', { p_store_id: t.store });
    expect(history[0]).toMatchObject({ reference: 'INV-9', owed: 28000, line_count: 1, supplier_name: 'Mama Put Foods' });
    const detail = await t.w.rpc<R>(t.owner, 'get_purchase_detail', { p_purchase_id: p.id });
    expect(detail.purchase).toMatchObject({ owed: 28000, supplier_name: 'Mama Put Foods' });
    expect(detail.items[0]).toMatchObject({ name: 'Rice 5kg', quantity: 6, unit_cost: 8000, line_total: 48000 });
    expect(detail.payments[0]).toMatchObject({ amount: 20000, notes: 'Paid on delivery' });
  });

  it('refuses an empty delivery, a future date and a product from elsewhere', async () => {
    const t = setup();
    await expect(t.w.rpc(t.owner, 'receive_purchase', { p_store_id: t.store, p_items: [] })).rejects.toThrow('Add at least one product');
    await expect(t.w.rpc(t.owner, 'receive_purchase', { p_store_id: t.store, p_items: [{ productId: t.rice, quantity: 1, unitCost: 1 }], p_purchased_on: '2999-01-01' }))
      .rejects.toThrow('A purchase cannot be dated in the future');
    await expect(t.w.rpc(t.owner, 'receive_purchase', { p_store_id: t.store, p_items: [{ productId: 'nope', quantity: 1, unitCost: 1 }] }))
      .rejects.toThrow('A product on this delivery is not in this store');
  });

  it('updates a supplier and keeps fields left empty', async () => {
    const t = setup();
    const sup = await t.w.rpc<R>(t.owner, 'create_supplier', { p_store_id: t.store, p_name: 'Dangote', p_phone: '0803' });
    const up = await t.w.rpc<R>(t.owner, 'update_supplier', { p_supplier_id: sup.id, p_name: 'Dangote Ltd', p_status: 'inactive' });
    expect(up).toMatchObject({ name: 'Dangote Ltd', phone: '0803', status: 'inactive' });
  });
});

describe('stock counts, transfers and low stock', () => {
  it('starts one count per branch with every plain product', async () => {
    const t = setup();
    const c = await t.w.rpc<R>(t.owner, 'start_stock_count', { p_store_id: t.store });
    expect(c).toMatchObject({ status: 'open', scope_label: 'All products' });
    expect(t.w.get<R>('SELECT count(*) AS n FROM stock_count_lines WHERE count_id = ?', c.id).n).toBe(2);
    await expect(t.w.rpc(t.owner, 'start_stock_count', { p_store_id: t.store })).rejects.toThrow('A stock count is already open');
  });

  it('sends stock to another branch and lists it both ways', async () => {
    const t = setup();
    const branch = t.w.id('store');
    t.w.run("INSERT INTO stores (id, org_id, name, slug, created_by) VALUES (?, ?, 'Ikeja', ?, ?)", branch, t.org, `${branch}-slug`, t.owner);
    t.w.run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", branch, t.owner, t.w.roleId('owner'));
    expect(await t.w.rpc<R[]>(t.owner, 'list_transfer_branches', { p_store_id: t.store })).toEqual([{ id: branch, name: 'Ikeja' }]);
    const sent = await t.w.rpc<R>(t.owner, 'send_stock_transfer', { p_from_store_id: t.store, p_to_store_id: branch, p_lines: [{ productId: t.oil, quantity: 5 }] });
    expect(sent.status).toBe('in_transit');
    expect(t.w.get<R>('SELECT stock_qty FROM products WHERE id = ?', t.oil).stock_qty).toBe(45);
    const out = await t.w.rpc<R[]>(t.owner, 'list_stock_transfers', { p_store_id: t.store });
    expect(out[0]).toMatchObject({ direction: 'out', other_branch: 'Ikeja', units_sent: 5, value: 10000 });
    const inn = await t.w.rpc<R[]>(t.owner, 'list_stock_transfers', { p_store_id: branch });
    expect(inn[0]).toMatchObject({ direction: 'in' });
    const detail = await t.w.rpc<R>(t.owner, 'get_stock_transfer', { p_transfer_id: sent.id });
    expect(detail.transfer).toMatchObject({ to_name: 'Ikeja' });
    expect(detail.lines[0]).toMatchObject({ product_name: 'Oil 1L', quantity_sent: 5 });
  });

  it('lists low stock with a suggested order', async () => {
    const t = setup();
    const low = await t.w.rpc<R[]>(t.owner, 'list_low_stock', { p_store_id: t.store });
    expect(low).toEqual([expect.objectContaining({ name: 'Rice 5kg', stock_qty: 4, reorder_level: 10, suggested_qty: 16, last_unit_cost: 7000 })]);
  });
});
