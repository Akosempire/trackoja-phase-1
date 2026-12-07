// The selling triggers in migrations/0100_selling.sql: audit rows, the price
// guard on changes straight from the app, the carton clean-up, and who moved
// stock.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { runQuery } from '../../workers/api/src/data/query';

function setup() {
  const w = makeWorld();
  const biz = w.business('Trigger Shop', 'Ada');
  const update = (who: string, table: string, id: string, values: Record<string, unknown>) =>
    runQuery(w.access(who), { table, action: 'update', values, filters: [{ column: 'id', op: 'eq', value: id }], returning: true });
  const audits = (action: string) => w.rows<{ actor_id: string | null; resource_id: string; resource_name: string; changes: string | null; details: string | null }>('SELECT * FROM audit_logs WHERE action = ? ORDER BY created_at, rowid', action);
  return { w, ...biz, update, audits };
}

describe('product triggers', () => {
  it('creating, changing and deleting a product leaves audit rows with the whole row', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { name: 'Milo', price: 1500, packSize: 12 });
    const created = t.audits('PRODUCT_CREATED');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actor_id: t.owner, resource_id: p, resource_name: 'Milo' });
    const row = JSON.parse(created[0].details!);
    expect(row).toMatchObject({ id: p, name: 'Milo', selling_price: 1500, track_inventory: true, is_favourite: false, pack_size: 12, attributes: {} });

    await t.update(t.owner, 'products', p, { name: 'Milo 400g' });
    const updated = t.audits('PRODUCT_UPDATED');
    expect(updated).toHaveLength(1); // the updated_at stamp doesn't log a second change
    expect(updated[0].actor_id).toBe(t.owner);
    const ch = JSON.parse(updated[0].changes!);
    expect(ch.before.name).toBe('Milo'); expect(ch.after.name).toBe('Milo 400g');
    expect(ch.after).not.toHaveProperty('updated_at');

    await runQuery(t.w.access(t.owner), { table: 'products', action: 'delete', filters: [{ column: 'id', op: 'eq', value: p }] });
    const deleted = t.audits('PRODUCT_DELETED');
    expect(deleted[0]).toMatchObject({ actor_id: t.owner, resource_id: p, resource_name: 'Milo 400g' });
  });

  it('only people with price:edit change prices from the app; other columns are fine', async () => {
    const t = setup();
    const officer = t.w.staff(t.store, 'inventory_officer');
    const manager = t.w.staff(t.store, 'manager');
    const p = t.w.product(t.store, t.owner, { price: 3200 });
    await expect(t.update(officer, 'products', p, { selling_price: 1 })).rejects.toThrow('Only an owner or manager can change prices');
    const named = await t.update(officer, 'products', p, { name: 'Peak Milk 400g' });
    expect((named.data as unknown[]).length).toBe(1);
    await t.update(manager, 'products', p, { selling_price: 3300, wholesale_price: 3000 });
    expect(t.w.get('SELECT selling_price, wholesale_price FROM products WHERE id = ?', p)).toEqual({ selling_price: 3300, wholesale_price: 3000 });
    // TrackOja's own code (not straight from the app) isn't stopped
    t.w.run('UPDATE products SET selling_price = 10 WHERE id = ?', p);
    expect(t.w.get('SELECT selling_price FROM products WHERE id = ?', p)).toEqual({ selling_price: 10 });
  });

  it('with a cashier acting on the owner\'s account, the price guard uses the cashier\'s role', async () => {
    const t = setup();
    const cashier = t.w.staff(t.store, 'cashier');
    const p = t.w.product(t.store, t.owner, { price: 3200 });
    t.w.run("INSERT INTO till_acting_cashiers (store_id, account_id, cashier_id, expires_at) VALUES (?, ?, ?, '2999-01-01T00:00:00.000Z')", t.store, t.owner, cashier);
    // the cashier can't update products at all, so the rule refuses first; the trigger is the second line
    t.w.run("INSERT OR REPLACE INTO _ctx (k, v) VALUES ('uid', ?), ('direct', '1')", t.owner);
    expect(() => t.w.run('UPDATE products SET cost_price = 1 WHERE id = ?', p)).toThrow('Only an owner or manager can change prices');
    t.w.run('DELETE FROM _ctx');
  });

  it('a carton needs a pack: removing the pack clears the carton without a price-guard error or a second audit row', async () => {
    const t = setup();
    const officer = t.w.staff(t.store, 'inventory_officer');
    const p = t.w.product(t.store, t.owner, { price: 500, packSize: 12, cartonSize: 4, cartonPrice: 22000 });
    expect(t.w.get('SELECT carton_size, carton_price FROM products WHERE id = ?', p)).toEqual({ carton_size: 4, carton_price: 22000 });
    await t.update(officer, 'products', p, { pack_size: null });
    expect(t.w.get('SELECT carton_size, carton_name, carton_price FROM products WHERE id = ?', p)).toEqual({ carton_size: null, carton_name: null, carton_price: null });
    expect(t.audits('PRODUCT_UPDATED')).toHaveLength(1);
    // a carton name or price with no carton size is cleared too
    t.w.run("UPDATE products SET pack_size = 12, carton_size = NULL, carton_name = 'Box' WHERE id = ?", p);
    expect(t.w.get('SELECT carton_name FROM products WHERE id = ?', p)).toEqual({ carton_name: null });
  });
});

describe('category triggers', () => {
  it('creating, changing and deleting a category leaves audit rows', async () => {
    const t = setup();
    t.w.run("INSERT INTO product_categories (id, store_id, name, created_by) VALUES ('cat1', ?, 'Drinks', ?)", t.store, t.owner);
    expect(t.audits('CATEGORY_CREATED')[0]).toMatchObject({ actor_id: t.owner, resource_id: 'cat1', resource_name: 'Drinks' });
    await t.update(t.owner, 'product_categories', 'cat1', { name: 'Soft drinks' });
    const up = t.audits('CATEGORY_UPDATED');
    expect(up).toHaveLength(1);
    expect(JSON.parse(up[0].changes!)).toMatchObject({ before: { name: 'Drinks' }, after: { name: 'Soft drinks' } });
    await runQuery(t.w.access(t.owner), { table: 'product_categories', action: 'delete', filters: [{ column: 'id', op: 'eq', value: 'cat1' }] });
    expect(t.audits('CATEGORY_DELETED')[0]).toMatchObject({ actor_id: t.owner, resource_name: 'Soft drinks' });
  });
});

describe('inventory movement triggers', () => {
  it('adjustments and deliveries are audited; sales and returns are not', async () => {
    const t = setup();
    const p = t.w.product(t.store, t.owner, { name: 'Rice 5kg', stock: 10 });
    t.w.run(`INSERT INTO inventory_movements (id, store_id, product_id, movement_type, quantity, quantity_before, quantity_after, reason, created_by)
      VALUES ('m1', ?, ?, 'adjustment', -2, 10, 8, 'Spoilt', ?), ('m2', ?, ?, 'sale', -1, 8, 7, NULL, ?)`, t.store, p, t.owner, t.store, p, t.owner);
    const a = t.audits('STOCK_ADJUSTED');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor_id: t.owner, resource_id: 'm1', resource_name: 'Rice 5kg' });
    expect(JSON.parse(a[0].changes!)).toEqual({ movement_type: 'adjustment', quantity: -2, quantity_before: 10, quantity_after: 8 });
    expect(JSON.parse(a[0].details!)).toEqual({ product_id: p, reason: 'Spoilt', source_type: null });
    // nobody signed in (a scheduled job): no acting user is filled in
    expect(t.w.get("SELECT acting_user_id FROM inventory_movements WHERE id = 'm1'")).toEqual({ acting_user_id: null });
  });

  it('the acting user is the cashier on a shared account, unless the action was approved by PIN', async () => {
    const t = setup();
    const cashier = t.w.staff(t.store, 'cashier');
    const p = t.w.product(t.store, t.owner, { stock: 10 });
    t.w.run("INSERT INTO till_acting_cashiers (store_id, account_id, cashier_id, expires_at) VALUES (?, ?, ?, '2999-01-01T00:00:00.000Z')", t.store, t.owner, cashier);
    const insert = (id: string) => t.w.run(`INSERT INTO inventory_movements (id, store_id, product_id, movement_type, quantity, quantity_before, quantity_after, created_by) VALUES (?, ?, ?, 'return', 1, 10, 11, ?)`, id, t.store, p, t.owner);
    t.w.run("INSERT OR REPLACE INTO _ctx (k, v) VALUES ('uid', ?)", t.owner);
    insert('a1');
    t.w.run("INSERT OR REPLACE INTO _ctx (k, v) VALUES ('approved_as', ?)", t.owner);
    insert('a2');
    t.w.run('DELETE FROM _ctx');
    expect(t.w.get("SELECT acting_user_id FROM inventory_movements WHERE id = 'a1'")).toEqual({ acting_user_id: cashier });
    expect(t.w.get("SELECT acting_user_id FROM inventory_movements WHERE id = 'a2'")).toEqual({ acting_user_id: t.owner });
  });
});
