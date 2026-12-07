// Shared helpers for the platform commerce calls (products, plans, businesses,
// payments, adjustments, activation keys, sandbox businesses). Rewritten from
// the Postgres helpers require_platform_permission, developer_mode_enabled,
// assert_sandbox_override and create_audit_log.
import { Access, RpcError, Tx, one, type Args } from '../kit';

/** The request clock (tests can fix it); Access keeps it private */
export function clockMs(a: Access): number {
  const fn = (a as unknown as { now?: () => number }).now;
  return typeof fn === 'function' ? fn() : Date.now();
}
export const nowOf = (a: Access) => new Date(clockMs(a)).toISOString();

/** A Postgres RAISE EXCEPTION */
export const fail = (message: string): never => { throw new RpcError(message, 400, 'P0001'); };

/** How RAISE prints a % parameter: NULL shows as <NULL> */
export const pgFmt = (v: unknown) => (v == null ? '<NULL>' : String(v));

/** Postgres btrim()/trim(): strips spaces only */
export const pgTrim = (v: string) => v.replace(/^ +| +$/g, '');

/** Postgres length(): characters, not UTF-16 units */
export const pgLength = (v: string) => [...v].length;

/** A text argument; `fallback` only when the app left it out (the Postgres DEFAULT) */
export function text(args: Args, key: string, fallback: string | null = null): string | null {
  const v = args[key];
  if (v === undefined) return fallback;
  return v == null ? null : String(v);
}

/** An integer argument, the way Postgres cast it (bad input raises) */
export function int(args: Args, key: string, fallback: number | null = null): number | null {
  const v = args[key];
  if (v === undefined) return fallback;
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new RpcError(`invalid input syntax for type integer: "${String(v)}"`, 400, '22P02');
  return n;
}

/** A numeric argument */
export function numeric(args: Args, key: string, fallback: number | null = null): number | null {
  const v = args[key];
  if (v === undefined) return fallback;
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new RpcError(`invalid input syntax for type numeric: "${String(v)}"`, 400, '22P02');
  return n;
}

/** A boolean argument; null stays null */
export function boolArg(args: Args, key: string, fallback: boolean | null): boolean | null {
  const v = args[key];
  if (v === undefined) return fallback;
  if (v == null) return null;
  return v === true || v === 'true' || v === 1 || v === 't';
}

/** A JSON argument (jsonb): an object or array as sent, or JSON text */
export function jsonArg(args: Args, key: string): unknown {
  const v = args[key];
  if (v == null) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { throw new RpcError('invalid input syntax for type json', 400, '22P02'); } }
  return v;
}

/** A timestamptz argument as an ISO UTC string, so it compares with stored times */
export function timestamp(args: Args, key: string): string | null {
  const v = args[key];
  if (v == null || v === '') return null;
  const ms = Date.parse(String(v));
  if (Number.isNaN(ms)) throw new RpcError(`invalid input syntax for type timestamp with time zone: "${String(v)}"`, 400, '22007');
  return new Date(ms).toISOString();
}

/** A uuid argument (Postgres refused anything else before the function ran) */
export function uuidArg(args: Args, key: string): string | null {
  const v = args[key];
  if (v == null) return null;
  return String(v);
}

/** How Postgres prints a timestamptz in a message: '2027-01-01 00:00:00+00' */
export function pgTimestamp(iso: string | null | undefined): string {
  if (iso == null) return '<NULL>';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return String(iso);
  const s = new Date(ms).toISOString();
  const frac = s.slice(20, 23).replace(/0+$/, '');
  return `${s.slice(0, 10)} ${s.slice(11, 19)}${frac ? `.${frac}` : ''}+00`;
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

/** The older check some calls kept: signed in and a platform admin */
export async function requirePlatformAdmin(a: Access): Promise<string> {
  const uid = needUser(a);
  if (!(await a.isPlatformAdmin())) fail('Permission denied: platform admin required');
  return uid;
}

/** developer_mode_enabled(auth.uid()): an active developer grant plus developer:access */
export async function developerMode(a: Access): Promise<boolean> {
  if (!a.userId) return false;
  const grant = await one(a.db, "SELECT 1 AS ok FROM developer_access_grants WHERE user_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)", [a.userId, nowOf(a)]);
  return Boolean(grant) && (await a.platformCan('developer:access'));
}

/** create_audit_log(...): adds the audit row to the batch */
export function audit(tx: Tx, row: {
  actor: string | null; org?: string | null; store?: string | null; action: string; resourceType: string;
  resourceId?: string | null; resourceName?: string | null; changes?: unknown; details?: unknown;
}) {
  tx.insert('audit_logs', {
    actor_id: row.actor, org_id: row.org ?? null, store_id: row.store ?? null, action: row.action,
    resource_type: row.resourceType, resource_id: row.resourceId ?? null, resource_name: row.resourceName ?? null,
    changes: row.changes == null ? null : row.changes, details: row.details == null ? null : row.details,
  });
}

/** A JSON column that may still be text */
export function parseJson(v: unknown): unknown {
  if (typeof v !== 'string') return v ?? null;
  try { return JSON.parse(v); } catch { return v; }
}

/** SQLite 0/1 (or null) to a boolean (or null) */
export const asBool = (v: unknown) => (v == null ? null : v === 1 || v === true || v === '1');
/** A NUMERIC/count column as a number (or null) */
export const asNum = (v: unknown) => (v == null ? null : Number(v));
