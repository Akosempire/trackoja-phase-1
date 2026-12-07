// A ready-made business on a fresh test D1, for the named-call (rpc) tests.
// Mirrors what create_onboarding_business leaves behind: an owner, a business
// with an active TrackOja plan, one store with settings, and staff with the
// seeded system roles (owner, manager, cashier, inventory_officer).
import { testD1 } from './d1-shim';
import { Access } from '../../workers/api/src/data/access';
import { registerRpcs, runRpc } from '../../workers/api/src/data/rpc';
import { ALL_RPCS } from '../../workers/api/src/rpc/index';

registerRpcs(ALL_RPCS);

export type World = ReturnType<typeof makeWorld>;
type Role = 'owner' | 'manager' | 'cashier' | 'inventory_officer';

export function makeWorld(opts: { now?: number } = {}) {
  const db = testD1();
  let seq = 0;
  const id = (p: string) => `${p}_${++seq}`;
  const run = (sql: string, ...p: unknown[]) => db.raw.prepare(sql).run(...(p.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v)) as never[]));
  const get = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => db.raw.prepare(sql).get(...(p as never[])) as T;
  const rows = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => db.raw.prepare(sql).all(...(p as never[])) as T[];
  const roleId = (name: Role) => get<{ id: string }>('SELECT id FROM roles WHERE name = ? AND is_system = 1', name).id;

  function user(name: string, extra: { platformAdmin?: boolean; superAdmin?: boolean } = {}) {
    const uid = id('user');
    const email = `${name.toLowerCase().replace(/\W+/g, '')}_${seq}@shop.test`;
    run('INSERT INTO auth_users (id, email, email_confirmed_at) VALUES (?, ?, ?)', uid, email, '2026-01-01T00:00:00.000Z');
    run('INSERT INTO users (id, email, first_name, is_platform_admin, is_platform_super_admin) VALUES (?, ?, ?, ?, ?)', uid, email, name, extra.platformAdmin ?? false, extra.superAdmin ?? false);
    return uid;
  }

  /** A business with an active plan and one store; returns its ids */
  function business(name = 'Ada Stores', ownerName = 'Ada') {
    const owner = user(ownerName);
    const org = id('org');
    const store = id('store');
    run('INSERT INTO organizations (id, name, slug, owner_id, billing_status) VALUES (?, ?, ?, ?, ?)', org, name, `${org}-slug`, owner, 'active');
    run('INSERT INTO organization_members (org_id, user_id) VALUES (?, ?)', org, owner);
    run("INSERT INTO organization_products (org_id, product_id, status, source) SELECT ?, id, 'active', 'manual' FROM platform_products WHERE key = 'trackoja'", org);
    run('INSERT INTO stores (id, org_id, name, slug, created_by) VALUES (?, ?, ?, ?, ?)', store, org, `${name} main`, `${store}-slug`, owner);
    run('INSERT INTO store_settings (store_id, require_open_till) VALUES (?, 0)', store);
    run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", store, owner, roleId('owner'));
    run('UPDATE users SET current_org_id = ?, current_store_id = ? WHERE id = ?', org, store, owner);
    return { owner, org, store };
  }

  /** Adds a staff member with a seeded role to a store */
  function staff(store: string, role: Role, name = role) {
    const uid = user(name);
    const org = get<{ org_id: string }>('SELECT org_id FROM stores WHERE id = ?', store).org_id;
    run('INSERT INTO organization_members (org_id, user_id) VALUES (?, ?)', org, uid);
    run("INSERT INTO store_members (store_id, user_id, role_id, status) VALUES (?, ?, ?, 'active')", store, uid, roleId(role));
    run('UPDATE users SET current_org_id = ?, current_store_id = ? WHERE id = ?', org, store, uid);
    return uid;
  }

  function product(store: string, createdBy: string, p: { name?: string; sku?: string; price?: number; cost?: number; stock?: number; packName?: string; packSize?: number; packPrice?: number; cartonSize?: number; cartonPrice?: number; trackInventory?: boolean } = {}) {
    const pid = id('product');
    run(`INSERT INTO products (id, store_id, name, sku, selling_price, cost_price, stock_qty, pack_name, pack_size, pack_price, carton_name, carton_size, carton_price, track_inventory, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, pid, store, p.name ?? 'Fanta 50cl', p.sku ?? pid, p.price ?? 500, p.cost ?? 380, p.stock ?? 100,
    p.packName ?? (p.packSize ? 'Pack' : null), p.packSize ?? null, p.packPrice ?? null, p.cartonSize ? 'Carton' : null, p.cartonSize ?? null, p.cartonPrice ?? null, p.trackInventory ?? true, createdBy);
    return pid;
  }

  const access = (userId: string | null) => new Access(db, userId, opts.now ? () => opts.now! : undefined);
  /** Call a named call as a user, like supabase.rpc() */
  const rpc = <T = unknown>(userId: string | null, name: string, args: Record<string, unknown> = {}) => runRpc(access(userId), name, args) as Promise<T>;

  return { db, run, get, rows, id, user, business, staff, product, roleId, access, rpc };
}
