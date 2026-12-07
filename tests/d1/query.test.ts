// Direct table queries on D1: the access rules that replace row security
import { beforeEach, describe, expect, it } from 'vitest';
import { testD1 } from './d1-shim';
import { Access } from '../../workers/api/src/data/access';
import { parseOr, parseSelect, runQuery, type QuerySpec } from '../../workers/api/src/data/query';

let db: ReturnType<typeof testD1>;
const NOW = Date.parse('2026-12-06T12:00:00Z');
const as = (user: string | null) => new Access(db, user, () => NOW);
const run = (user: string | null, spec: QuerySpec) => runQuery(as(user), spec);
const ins = (sql: string, ...p: unknown[]) => db.raw.prepare(sql).run(...(p as never[]));

beforeEach(() => {
  db = testD1();
  for (const [id, email] of [['owner', 'o@a.ng'], ['cashier', 'c@a.ng'], ['stranger', 's@b.ng']]) {
    ins('INSERT INTO auth_users (id, email) VALUES (?, ?)', id, email);
    ins('INSERT INTO users (id, email, first_name) VALUES (?, ?, ?)', id, email, id);
  }
  ins("INSERT INTO organizations (id, name, slug, owner_id) VALUES ('org1', 'Ada Stores', 'ada', 'owner'), ('org2', 'Other', 'other', 'stranger')");
  ins("INSERT INTO organization_members (org_id, user_id) VALUES ('org1', 'owner'), ('org1', 'cashier'), ('org2', 'stranger')");
  ins("INSERT INTO stores (id, org_id, name, slug, created_by) VALUES ('s1', 'org1', 'Yaba', 'yaba', 'owner'), ('s2', 'org2', 'Ikeja', 'ikeja', 'stranger')");
  // test roles, using the seeded permission names
  ins("INSERT INTO roles (id, name, is_system) VALUES ('r_owner', 'Test owner', 1), ('r_cashier', 'Test cashier', 1)");
  const perms = ['sales:view', 'sales:view_all', 'product:create', 'product:update', 'product:delete', 'customer:view', 'inventory:view'];
  for (const p of perms) {
    ins('INSERT OR IGNORE INTO permissions (id, name, resource, action) VALUES (?, ?, ?, ?)', `p_${p}`, p, p.split(':')[0], p.split(':')[1]);
    ins("INSERT INTO role_permissions (role_id, permission_id) SELECT 'r_owner', id FROM permissions WHERE name = ?", p);
  }
  ins("INSERT INTO role_permissions (role_id, permission_id) SELECT 'r_cashier', id FROM permissions WHERE name = 'sales:view'");
  ins("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES ('s1', 'owner', 'r_owner', 'active'), ('s1', 'cashier', 'r_cashier', 'active'), ('s2', 'stranger', 'r_owner', 'active')");
  ins("INSERT INTO products (id, store_id, name, sku, selling_price, cost_price, stock_qty, created_by, is_favourite) VALUES ('pA', 's1', 'Fanta 50cl', 'FAN', 500, 380, 96, 'owner', 1), ('pB', 's1', 'Coke 50cl', 'COK', 500, 370, 0, 'owner', 0), ('pX', 's2', 'Theirs', 'X', 1, 1, 1, 'stranger', 1)");
  ins("INSERT INTO sales (id, store_id, sale_number, created_by, cashier_id, total, created_at) VALUES ('sale_today', 's1', 'S-1', 'cashier', 'cashier', 500, '2026-12-06T09:00:00.000Z'), ('sale_old', 's1', 'S-0', 'cashier', 'cashier', 1000, '2026-12-01T09:00:00.000Z'), ('sale_owner', 's1', 'S-2', 'owner', 'owner', 700, '2026-12-06T10:00:00.000Z')");
  ins("INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, unit_price, line_total) VALUES ('i1', 'sale_today', 'pA', 'Fanta 50cl', 1, 500, 500), ('i2', 'sale_old', 'pA', 'Fanta 50cl', 2, 500, 1000)");
});

describe('select parsing', () => {
  it('reads embedded and renamed relations', () => {
    const n = parseSelect('*, plan:subscription_plans(*), store_members!inner( user_id ), sale_items(id, products(name))');
    expect(n.columns).toEqual(['*']);
    expect(n.embeds.map((e) => [e.key, e.table, e.inner])).toEqual([['plan', 'subscription_plans', false], ['store_members', 'store_members', true], ['sale_items', 'sale_items', false]]);
    expect(n.embeds[2].node.embeds[0].table).toBe('products');
  });
  it('reads or-filters', () => {
    expect(parseOr('name.ilike.%fan%,sku.ilike.%fan%,id.in.(a,b)')).toEqual([
      { column: 'name', negate: false, op: 'ilike', value: '%fan%' },
      { column: 'sku', negate: false, op: 'ilike', value: '%fan%' },
      { column: 'id', negate: false, op: 'in', value: '(a,b)' },
    ]);
  });
});

describe('reading', () => {
  it('each business sees only its own products, never cost prices', async () => {
    const r = await run('owner', { table: 'products', action: 'select', order: [{ column: 'name' }] });
    expect((r.data as { id: string }[]).map((p) => p.id)).toEqual(['pB', 'pA']);
    expect(r.data).not.toContainEqual(expect.objectContaining({ cost_price: expect.anything() }));
    await expect(run('owner', { table: 'products', action: 'select', select: 'id, cost_price' })).rejects.toThrow(/permission denied/);
    expect((await run('stranger', { table: 'products', action: 'select' })).data).toHaveLength(1);
  });

  it('booleans and filters behave like Postgres', async () => {
    const r = await run('owner', { table: 'products', action: 'select', select: 'id, is_favourite', filters: [{ column: 'is_favourite', op: 'eq', value: true }] });
    expect(r.data).toEqual([{ id: 'pA', is_favourite: true }]);
    const s = await run('owner', { table: 'products', action: 'select', select: 'id', or: ['name.ilike.%coke%,sku.ilike.%coke%'] });
    expect(s.data).toEqual([{ id: 'pB' }]);
  });

  it('a cashier sees only their own sales from today; the owner sees all', async () => {
    const mine = await run('cashier', { table: 'sales', action: 'select', select: 'id' });
    expect(mine.data).toEqual([{ id: 'sale_today' }]);
    const all = await run('owner', { table: 'sales', action: 'select', select: 'id', order: [{ column: 'created_at', ascending: false }] });
    expect(all.data).toEqual([{ id: 'sale_owner' }, { id: 'sale_today' }, { id: 'sale_old' }]);
  });

  it('embeds sale items under sales, filtered by the same rules', async () => {
    const r = await run('owner', { table: 'sales', action: 'select', select: '*, sale_items(*)', filters: [{ column: 'id', op: 'eq', value: 'sale_old' }], single: 'one' });
    expect((r.data as { sale_items: unknown[] }).sale_items).toHaveLength(1);
    const items = await run('cashier', { table: 'sale_items', action: 'select', select: 'id' });
    expect(items.data).toEqual([{ id: 'i1' }]);
  });

  it('embeds a many-to-one link as an object', async () => {
    const r = await run('owner', { table: 'store_members', action: 'select', select: 'user_id, roles(name)', filters: [{ column: 'user_id', op: 'eq', value: 'cashier' }], single: 'one' });
    expect(r.data).toEqual({ user_id: 'cashier', roles: { name: 'Test cashier' } });
  });

  it('!inner drops parents with no matching child', async () => {
    const r = await run('owner', { table: 'stores', action: 'select', select: 'id, store_members!inner(user_id)', filters: [{ column: 'store_members.user_id', op: 'eq', value: 'cashier' }] });
    expect((r.data as { id: string }[]).map((s) => s.id)).toEqual(['s1']);
  });

  it('single() and maybeSingle() answer like PostgREST', async () => {
    await expect(run('owner', { table: 'products', action: 'select', filters: [{ column: 'id', op: 'eq', value: 'nope' }], single: 'one' })).rejects.toThrow(/no\) rows/);
    expect((await run('owner', { table: 'products', action: 'select', filters: [{ column: 'id', op: 'eq', value: 'nope' }], single: 'maybe' })).data).toBeNull();
  });

  it('counts with head', async () => {
    const r = await run('owner', { table: 'sales', action: 'select', select: 'id', count: 'exact', head: true });
    expect(r).toMatchObject({ data: null, count: 3 });
  });

  it('teammates can see each other; strangers cannot', async () => {
    const r = await run('cashier', { table: 'users', action: 'select', select: 'id', order: [{ column: 'id' }] });
    expect(r.data).toEqual([{ id: 'cashier' }, { id: 'owner' }]);
  });

  it('tables without a rule are closed, and signed-out users get nothing', async () => {
    await expect(run('owner', { table: 'platform_admins', action: 'select' })).rejects.toThrow(/permission denied/);
    await expect(run(null, { table: 'products', action: 'select' })).rejects.toThrow(/signed out/);
  });

  it('a business whose trial ran out is locked', async () => {
    ins("INSERT INTO organization_products (org_id, product_id, status, source, trial_started_at, trial_ends_at) SELECT 'org1', id, 'trialing', 'trial', '2026-11-01T00:00:00Z', '2026-11-15T00:00:00Z' FROM platform_products WHERE key = 'trackoja'");
    ins("INSERT OR REPLACE INTO platform_settings (key, value) VALUES ('billing.payment_system', '\"LIVE\"')");
    expect((await run('owner', { table: 'products', action: 'select' })).data).toEqual([]);
  });
});

describe('writing', () => {
  it('needs the permission for the store', async () => {
    const add = (user: string) => run(user, { table: 'products', action: 'insert', values: { store_id: 's1', name: 'Sprite', sku: 'SPR', created_by: user }, returning: true, single: 'one' });
    await expect(add('cashier')).rejects.toThrow(/row-level security/);
    const r = await add('owner');
    expect(r.data).toMatchObject({ name: 'Sprite', store_id: 's1' });
    expect(r.data).not.toHaveProperty('cost_price');
  });

  it("updates only rows you may change; others' rows are untouched", async () => {
    const r = await run('stranger', { table: 'products', action: 'update', values: { name: 'Hacked' }, filters: [{ column: 'id', op: 'eq', value: 'pA' }], returning: true });
    expect(r.data).toEqual([]);
    await run('owner', { table: 'products', action: 'update', values: { name: 'Fanta 35cl' }, filters: [{ column: 'id', op: 'eq', value: 'pA' }] });
    expect(db.raw.prepare("SELECT name FROM products WHERE id = 'pA'").get()).toEqual({ name: 'Fanta 35cl' });
  });

  it("can't move a product into another business", async () => {
    await expect(run('owner', { table: 'products', action: 'update', values: { store_id: 's2' }, filters: [{ column: 'id', op: 'eq', value: 'pA' }] })).rejects.toThrow(/row-level security/);
  });

  it('users can only change ordinary profile columns', async () => {
    await expect(run('cashier', { table: 'users', action: 'update', values: { is_platform_admin: true }, filters: [{ column: 'id', op: 'eq', value: 'cashier' }] })).rejects.toThrow(/can't change is_platform_admin/);
    await run('cashier', { table: 'users', action: 'update', values: { first_name: 'Bola' }, filters: [{ column: 'id', op: 'eq', value: 'cashier' }] });
    expect(db.raw.prepare("SELECT first_name FROM users WHERE id = 'cashier'").get()).toEqual({ first_name: 'Bola' });
  });

  it('a new business made directly gets no billing perks', async () => {
    const r = await run('cashier', { table: 'organizations', action: 'insert', values: { name: 'Mine', slug: 'mine', owner_id: 'cashier', billing_status: 'active', is_sandbox: true }, returning: true, single: 'one' });
    expect(r.data).toMatchObject({ billing_status: 'suspended', is_sandbox: false });
  });

  it('deletes need the delete permission', async () => {
    expect((await run('cashier', { table: 'products', action: 'delete', filters: [{ column: 'id', op: 'eq', value: 'pB' }], returning: true })).data).toEqual([]);
    expect((await run('owner', { table: 'products', action: 'delete', filters: [{ column: 'id', op: 'eq', value: 'pB' }], returning: true })).data).toHaveLength(1);
  });
});
