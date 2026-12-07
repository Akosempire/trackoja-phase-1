// Shared helpers for the platform dashboard calls (platform admins, developer
// mode, support sessions, settings, keys). Rewritten from the Postgres helpers
// require_platform_permission, platform_user_has_permission, developer_mode_enabled,
// platform_level_baseline, create_audit_log and redact_secret_keys.
import { Access, RpcError, Tx, all, one, type Row } from '../kit';

/** The request clock (tests can fix it); Access keeps it private */
export function clockMs(a: Access): number {
  const fn = (a as unknown as { now?: () => number }).now;
  return typeof fn === 'function' ? fn() : Date.now();
}
export const nowOf = (a: Access) => new Date(clockMs(a)).toISOString();

/** A Postgres RAISE EXCEPTION */
export const fail = (message: string): never => { throw new RpcError(message, 400, 'P0001'); };

/** plpgsql prints a NULL parameter of RAISE as <NULL> */
export const pgFmt = (v: unknown) => (v == null ? '<NULL>' : String(v));

/** Postgres btrim()/trim(): strips spaces only, not tabs or new lines */
export const pgTrim = (v: string) => v.replace(/^ +| +$/g, '');

/** Postgres length(): characters, not UTF-16 units */
export const pgLength = (v: string) => [...v].length;

/** The argument as text, or null when left out */
export function text(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  return v == null ? null : String(v);
}

export function needUser(a: Access): string {
  if (!a.userId) fail('Authentication required');
  return a.userId as string;
}

/** require_platform_permission(p): the caller must hold a platform permission */
export async function requirePlatformPermission(a: Access, permission: string): Promise<string> {
  const uid = needUser(a);
  if (!(await a.platformCan(permission))) fail(`Permission denied: ${permission} required`);
  return uid;
}

/** The checks every owner-only call starts with */
export async function requireSuperAdmin(a: Access): Promise<string> {
  if (!a.userId || !(await a.isPlatformSuperAdmin())) fail('Permission denied: platform super admin required');
  return a.userId as string;
}

/** developer_mode_enabled(auth.uid()) */
export async function myDeveloperMode(a: Access): Promise<boolean> {
  if (!a.userId) return false;
  const grant = await one(a.db, "SELECT 1 AS ok FROM developer_access_grants WHERE user_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)", [a.userId, nowOf(a)]);
  return Boolean(grant) && (await a.platformCan('developer:access'));
}

/** platform_level_baseline: the permissions a level starts with (null: no such level) */
export function levelBaseline(level: string | null): string[] | null {
  switch (level) {
    case 'super_admin': return [];
    case 'admin': return ['platform:view', 'platform:manage_businesses', 'platform:support'];
    case 'support': return ['platform:view', 'platform:support'];
    case 'finance_operator': return ['platform:view', 'platform:view_payments', 'platform:manage_subscriptions', 'platform:manage_plans'];
    case 'developer': return ['platform:view', 'platform:view_health', 'platform:manage_integrations', 'developer:access'];
    default: return null;
  }
}

// ---------- platform access for any user (not only the caller) ----------

export interface PlatformState { legacy: boolean; superFlag: boolean; level: string | null; status: string | null }

/** Everything needed to answer platform_user_has_permission / developer_mode_enabled for many users at once */
export interface PlatformMaps {
  state: (userId: string) => PlatformState;
  has: (userId: string, permission: string) => boolean;
  permissions: (userId: string) => string[];
  developerMode: (userId: string) => boolean;
}

export async function loadPlatformMaps(a: Access, userIds: string[]): Promise<PlatformMaps> {
  const ids = [...new Set(userIds)];
  const now = nowOf(a);
  const states = new Map<string, PlatformState>();
  const explicit = new Map<string, Set<string>>();
  const granted = new Set<string>();
  const keys = (await all<{ key: string }>(a.db, 'SELECT key FROM platform_permissions ORDER BY key')).map((r) => r.key);
  // in chunks: SQLite caps bound parameters per statement
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const marks = chunk.map(() => '?').join(', ');
    for (const u of await all<Row>(a.db, `SELECT u.id, u.is_platform_admin, u.is_platform_super_admin, pa.level, pa.status
      FROM users u LEFT JOIN platform_admins pa ON pa.user_id = u.id WHERE u.id IN (${marks})`, chunk)) {
      states.set(String(u.id), { legacy: Boolean(u.is_platform_admin), superFlag: Boolean(u.is_platform_super_admin), level: (u.level as string) ?? null, status: (u.status as string) ?? null });
    }
    for (const p of await all<Row>(a.db, `SELECT user_id, permission_key FROM platform_admin_permissions WHERE user_id IN (${marks})`, chunk)) {
      const k = String(p.user_id);
      if (!explicit.has(k)) explicit.set(k, new Set());
      explicit.get(k)!.add(String(p.permission_key));
    }
    for (const g of await all<Row>(a.db, `SELECT DISTINCT user_id FROM developer_access_grants WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?) AND user_id IN (${marks})`, [now, ...chunk])) {
      granted.add(String(g.user_id));
    }
  }
  const state = (u: string) => states.get(u) ?? { legacy: false, superFlag: false, level: null, status: null };
  const has = (u: string, permission: string) => {
    const s = state(u);
    if (s.status != null) {
      if (s.status !== 'active') return false;
      if (s.level === 'super_admin') return true;
      return explicit.get(u)?.has(permission) ?? false;
    }
    // no roster row: the older flag keeps read access only
    if (s.legacy) return ['platform:view', 'platform:support', 'platform:manage_businesses'].includes(permission);
    return false;
  };
  return {
    state,
    has,
    permissions: (u) => keys.filter((k) => has(u, k)),
    developerMode: (u) => granted.has(u) && has(u, 'developer:access'),
  };
}

/** The explicit permission rows of a user, sorted */
export async function explicitPermissions(a: Access, userId: string): Promise<string[]> {
  return (await all<{ permission_key: string }>(a.db, 'SELECT permission_key FROM platform_admin_permissions WHERE user_id = ? ORDER BY permission_key', [userId])).map((r) => r.permission_key);
}

// ---------- entitlements ----------

/** product_entitlement_has_access as SQL on an organization_products alias */
export async function entitlementAccessSql(a: Access, alias = 'op'): Promise<{ sql: string; params: unknown[] }> {
  const now = nowOf(a);
  const notLive = (await a.billing()).payment_system !== 'LIVE' ? 1 : 0;
  return {
    sql: `((${alias}.status = 'active' AND (${alias}.expires_at IS NULL OR ${alias}.expires_at > ?))
      OR (${alias}.status = 'trialing' AND ${alias}.source = 'trial' AND ${alias}.trial_ends_at IS NOT NULL AND (${alias}.trial_ends_at > ? OR ? = 1)))`,
    params: [now, now, notLive],
  };
}

// ---------- audit ----------

export interface AuditEntry {
  actor: string | null;
  org?: string | null;
  store?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  resourceName?: string | null;
  changes?: unknown;
  details?: unknown;
  status?: string;
}

/** create_audit_log, as part of the call's batch */
export function audit(tx: Tx, e: AuditEntry) {
  tx.insert('audit_logs', {
    actor_id: e.actor, org_id: e.org ?? null, store_id: e.store ?? null, action: e.action, resource_type: e.resourceType,
    resource_id: e.resourceId ?? null, resource_name: e.resourceName ?? null,
    changes: e.changes == null ? null : e.changes, details: e.details == null ? null : e.details, status: e.status ?? 'success',
  });
}

/** redact_secret_keys: hide values under keys that look like credentials, at any depth */
export function redactSecretKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redactSecretKeys);
  if (v && typeof v === 'object') {
    const out: Row = {};
    for (const [k, x] of Object.entries(v as Row)) out[k] = /secret|password|token|api_key|private_key|authorization|service_role/i.test(k) ? '***redacted***' : redactSecretKeys(x);
    return out;
  }
  return v;
}

/** Diagnostics mask: o***@e***.com, or o***@*** when the address has no dotted domain */
export function maskEmail(email: string | null | undefined): string | null {
  if (email == null) return null;
  const masked = email.replace(/^([^@])[^@]*@([^.@])[^.]*\.([\s\S]*)$/, '$1***@$2***.$3');
  return masked === email ? `${[...email][0] ?? ''}***@***` : masked;
}

/** Full name the way concat_ws + btrim built it, or null */
export function fullName(first: unknown, last: unknown): string | null {
  const n = pgTrim([first, last].filter((x) => x != null).map(String).join(' '));
  return n === '' ? null : n;
}

/** A timestamp argument in the stored ISO form, so text comparison works */
export function isoArg(v: unknown): string | null {
  if (v == null || v === '') return null;
  const ms = Date.parse(String(v));
  return Number.isNaN(ms) ? String(v) : new Date(ms).toISOString();
}

/** A JSON text column back to a value */
export function parseJson(v: unknown): unknown {
  if (typeof v !== 'string') return v ?? null;
  try { return JSON.parse(v); } catch { return v; }
}

export const asBool = (v: unknown) => v === 1 || v === true || v === '1';
