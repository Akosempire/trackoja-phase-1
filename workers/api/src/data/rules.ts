// Who may read and write each table the app queries directly — the D1 form of
// the Postgres row security policies. A table with no rule here can't be read
// or written directly; the app reaches it through a named call (rpc) instead.
import type { Access } from './access';

/** A SQL condition on the table being queried, with its parameters */
export interface Pred { sql: string; params: unknown[] }
type Row = Record<string, unknown>;

export interface Rule {
  select?: (a: Access, alias: string) => Promise<Pred>;
  insert?: (a: Access, row: Row) => Promise<boolean>;
  update?: { using: (a: Access, alias: string) => Promise<Pred>; check?: (a: Access, row: Row) => Promise<boolean>; columns?: string[] };
  delete?: (a: Access, alias: string) => Promise<Pred>;
  /** Never returned by a direct read (cost prices) */
  hidden?: string[];
  /** Forced on every direct insert, whatever the app sends */
  insertForced?: Row;
}

export const ALLOW: Pred = { sql: '1', params: [] };
export const DENY: Pred = { sql: '0', params: [] };

const col = (alias: string, c: string) => `"${alias}"."${c}"`;
export function inList(alias: string, c: string, ids: unknown[]): Pred {
  if (ids.length === 0) return DENY;
  return { sql: `${col(alias, c)} IN (${ids.map(() => '?').join(', ')})`, params: ids };
}
export function or(...preds: Pred[]): Pred {
  const live = preds.filter((p) => p.sql !== '0');
  if (live.length === 0) return DENY;
  if (live.some((p) => p.sql === '1')) return ALLOW;
  return { sql: `(${live.map((p) => p.sql).join(' OR ')})`, params: live.flatMap((p) => p.params) };
}
export function and(...preds: Pred[]): Pred {
  if (preds.some((p) => p.sql === '0')) return DENY;
  const live = preds.filter((p) => p.sql !== '1');
  if (live.length === 0) return ALLOW;
  return { sql: `(${live.map((p) => p.sql).join(' AND ')})`, params: live.flatMap((p) => p.params) };
}
const eq = (alias: string, c: string, v: unknown): Pred => (v == null ? DENY : { sql: `${col(alias, c)} = ?`, params: [v] });

/** store_id in the user's active stores where they hold `permission` */
const storePerm = (permission: string) => async (a: Access, alias: string) => inList(alias, 'store_id', await a.storesWhere(permission));
const activeStore = async (a: Access, alias: string) => inList(alias, 'store_id', await a.activeStoreIds());
const rowInStorePerm = (permission: string) => async (a: Access, row: Row) => (await a.storesWhere(permission)).includes(String(row.store_id));
const orgsOfUser = async (a: Access) => [...new Set([...(await a.orgIds()), ...(await a.ownedOrgIds())])];
async function ownedStoreIds(a: Access): Promise<string[]> {
  const owned = await a.ownedOrgIds();
  if (owned.length === 0) return [];
  const { results } = await a.db.prepare(`SELECT id FROM stores WHERE org_id IN (${owned.map(() => '?').join(', ')})`).bind(...owned).all<{ id: string }>();
  return results.map((r) => r.id);
}

const LAGOS_MS = 60 * 60 * 1000; // Africa/Lagos is UTC+1, no summer time
function lagosToday(nowMs: number): [string, string] {
  const start = Math.floor((nowMs + LAGOS_MS) / 86_400_000) * 86_400_000 - LAGOS_MS;
  return [new Date(start).toISOString(), new Date(start + 86_400_000).toISOString()];
}

/** _can_see_sale: all sales with sales:view_all, else your own sales from today */
export async function salesPred(a: Access, alias: string, nowMs = Date.now()): Promise<Pred> {
  const parts: Pred[] = [];
  const [from, to] = lagosToday(nowMs);
  for (const store of await a.activeStoreIds()) {
    if (await a.can(store, 'sales:view_all')) { parts.push(eq(alias, 'store_id', store)); continue; }
    if (await a.can(store, 'sales:view')) {
      const me = await a.effectiveUserId(store);
      parts.push({
        sql: `(${col(alias, 'store_id')} = ? AND COALESCE(${col(alias, 'cashier_id')}, ${col(alias, 'created_by')}) = ? AND ${col(alias, 'created_at')} >= ? AND ${col(alias, 'created_at')} < ?)`,
        params: [store, me, from, to],
      });
    }
  }
  return or(...parts);
}

async function inSubquery(alias: string, c: string, table: string, inner: Pred): Promise<Pred> {
  if (inner.sql === '0') return DENY;
  return { sql: `${col(alias, c)} IN (SELECT "s"."id" FROM "${table}" AS "s" WHERE ${inner.sql})`, params: inner.params };
}

export const RULES: Record<string, Rule> = {
  audit_logs: { select: async (a, t) => inList(t, 'org_id', await orgsOfUser(a)) },
  customer_credit_transactions: { select: storePerm('customer:view') },
  customer_loyalty_transactions: { select: storePerm('customer:view') },
  customers: {
    select: storePerm('customer:view'),
    insert: rowInStorePerm('customer:create'),
    update: { using: storePerm('customer:update'), check: rowInStorePerm('customer:update') },
    delete: storePerm('customer:delete'),
  },
  device_sessions: { select: storePerm('devices:view') },
  device_transactions: { select: storePerm('devices:view') },
  devices: {
    select: storePerm('devices:view'),
    insert: rowInStorePerm('devices:manage'),
    update: { using: storePerm('devices:manage'), check: rowInStorePerm('devices:manage') },
  },
  inventory_movements: { select: activeStore },
  merchant_payment_attempts: {
    async select(a, t) {
      const parts: Pred[] = [];
      for (const s of await a.storesWhere('sales:view')) {
        parts.push(await a.can(s, 'sales:refund') ? eq(t, 'store_id', s) : { sql: `(${col(t, 'store_id')} = ? AND ${col(t, 'initiated_by')} = ?)`, params: [s, a.userId] });
      }
      return or(...parts);
    },
  },
  merchant_registers: {
    select: storePerm('devices:view'),
    insert: async (a, row) => row.created_by === a.userId && (await a.can(String(row.store_id), 'devices:manage')),
    update: { using: storePerm('devices:manage'), check: async (a, row) => a.can(String(row.store_id), 'devices:manage') },
  },
  organization_members: {
    select: async (a, t) => or(eq(t, 'user_id', a.userId), inList(t, 'org_id', await a.ownedOrgIds())),
    insert: async (a, row) => row.user_id === a.userId && (await a.ownedOrgIds()).includes(String(row.org_id)),
  },
  organizations: {
    select: async (a, t) => or(inList(t, 'id', await a.orgIds()), eq(t, 'owner_id', a.userId)),
    insert: async (a, row) => row.owner_id === a.userId,
    insertForced: { billing_status: 'suspended', is_sandbox: false, trial_ends_at: null, subscription_plan_id: null, deletion_requested_at: null, deletion_due_at: null, deletion_requested_by: null },
    // billing, plan and ownership are TrackOja's to change (see the self-promotion fix)
    update: { using: async (a, t) => eq(t, 'owner_id', a.userId), check: async (a, row) => row.owner_id === a.userId, columns: ['name', 'slug', 'logo_url', 'description', 'billing_email', 'timezone', 'business_category', 'enabled_modules', 'updated_at'] },
  },
  permissions: { select: async () => ALLOW },
  product_categories: {
    select: activeStore,
    insert: rowInStorePerm('category:create'),
    update: { using: storePerm('category:update'), check: rowInStorePerm('category:update') },
    delete: storePerm('category:delete'),
  },
  product_variants: { select: storePerm('inventory:view'), hidden: ['cost_price'] },
  products: {
    select: activeStore,
    insert: rowInStorePerm('product:create'),
    update: { using: storePerm('product:update'), check: rowInStorePerm('product:update') },
    delete: storePerm('product:delete'),
    hidden: ['cost_price'],
  },
  refunds: { select: async (a, t) => and(await activeStore(a, t), await inSubquery(t, 'sale_id', 'sales', await salesPred(a, 's'))) },
  role_permissions: {
    async select(a, t) {
      const orgs = await orgsOfUser(a);
      const inner = or({ sql: '"s"."is_system" = 1', params: [] }, inList('s', 'org_id', orgs));
      return inSubquery(t, 'role_id', 'roles', inner);
    },
  },
  roles: { select: async (a, t) => or({ sql: `${col(t, 'is_system')} = 1`, params: [] }, inList(t, 'org_id', await orgsOfUser(a))) },
  sale_items: { select: async (a, t) => inSubquery(t, 'sale_id', 'sales', await salesPred(a, 's')) },
  sale_payments: { select: async (a, t) => inSubquery(t, 'sale_id', 'sales', await salesPred(a, 's')) },
  sales: { select: (a, t) => salesPred(a, t) },
  stock_count_lines: { select: async (a, t) => inSubquery(t, 'count_id', 'stock_counts', inList('s', 'store_id', await a.storesWhere('inventory:view'))), hidden: ['unit_cost'] },
  stock_counts: { select: storePerm('inventory:view') },
  stock_lots: { select: storePerm('inventory:view'), hidden: ['cost_per_unit'] },
  store_members: {
    select: async (a, t) => inList(t, 'store_id', [...new Set([...(await a.activeStoreIds()), ...(await ownedStoreIds(a))])]),
    insert: async (a, row) => [...(await a.activeStoreIds()), ...(await ownedStoreIds(a))].includes(String(row.store_id)),
    update: { using: async (a, t) => or(eq(t, 'user_id', a.userId), await activeStore(a, t)) },
  },
  store_settings: {
    select: async (a, t) => inList(t, 'store_id', [...new Set([...(await a.activeStoreIds()), ...(await ownedStoreIds(a))])]),
    insert: async (a, row) => (await ownedStoreIds(a)).includes(String(row.store_id)) || (await a.can(String(row.store_id), 'store:update')),
    update: { using: async (a, t) => or(await storePerm('store:update')(a, t), await storePerm('settings:update')(a, t)) },
  },
  stores: {
    select: async (a, t) => inList(t, 'org_id', await orgsOfUser(a)),
    insert: async (a, row) => (row.created_by === a.userId && (await a.orgIds()).includes(String(row.org_id))) || (await a.ownedOrgIds()).includes(String(row.org_id)),
    update: {
      using: async (a, t) => or(inList(t, 'id', await a.activeStoreIds()), inList(t, 'org_id', await a.ownedOrgIds())),
      check: async (a, row) => (await a.activeStoreIds()).includes(String(row.id)) || (await a.ownedOrgIds()).includes(String(row.org_id)),
    },
  },
  subscription_plans: { select: async (_a, t) => ({ sql: `${col(t, 'status')} = 'active'`, params: [] }) },
  subscription_transactions: { select: async (a, t) => inList(t, 'org_id', await a.ownedOrgIds()) },
  subscriptions: { select: async (a, t) => inList(t, 'org_id', await a.ownedOrgIds()) },
  users: {
    async select(a, t) {
      const stores = await a.activeStoreIds();
      const team: Pred = stores.length ? { sql: `${col(t, 'id')} IN (SELECT "m"."user_id" FROM "store_members" AS "m" WHERE "m"."store_id" IN (${stores.map(() => '?').join(', ')}))`, params: stores } : DENY;
      return or(eq(t, 'id', a.userId), team);
    },
    insert: async (a, row) => row.id === a.userId,
    insertForced: { is_platform_admin: false, is_platform_super_admin: false, status: 'active', email_verified_at: null },
    // name, phone, photo and current business only (see the self-promotion fix)
    update: { using: async (a, t) => eq(t, 'id', a.userId), check: async (a, row) => row.id === a.userId, columns: ['first_name', 'last_name', 'phone', 'avatar_url', 'current_org_id', 'current_store_id', 'last_login_at', 'updated_at'] },
  },
};
