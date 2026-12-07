// Shared tools for the named calls (rpc) rewritten from Postgres functions.
//
// D1 has no transactions you can hold open while code runs. So each call:
//   1. reads what it needs (one(), all()),
//   2. works out every change in TypeScript,
//   3. writes them all in ONE batch (new Tx(db) ... await tx.run()), which D1
//      applies all-or-nothing. Checks that must hold at write time (enough
//      stock, a till still open) go in the same batch with tx.assert(), so a
//      sale made at the same moment elsewhere can't slip past them.
// Automatic follow-on writes (audit rows, stock movements) are SQLite triggers
// in workers/api/migrations, so every path that writes a table gets them.
import type { D1Database, D1PreparedStatement, D1Result } from '../db';
import { Access } from '../data/access';
import { fromDb, toDb } from '../data/query';
import { RpcError } from '../data/rpc';

export { Access, RpcError, fromDb, toDb };
export type Row = Record<string, unknown>;
export type Args = Record<string, unknown>;

export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();
export const uuid = () => crypto.randomUUID();

/** The calendar day in Lagos (UTC+1, no summer time) for a timestamp: 'YYYY-MM-DD' */
export function lagosDate(iso: string | number = Date.now()): string {
  const ms = typeof iso === 'number' ? iso : Date.parse(iso);
  return new Date(ms + 3_600_000).toISOString().slice(0, 10);
}
/** [start, end) of a Lagos calendar day as UTC ISO strings */
export function lagosDayRange(day: string): [string, string] {
  const start = Date.parse(`${day}T00:00:00.000Z`) - 3_600_000;
  return [new Date(start).toISOString(), new Date(start + 86_400_000).toISOString()];
}

/** First row (converted for `table` when given), or null */
export async function one<T = Row>(db: D1Database, sql: string, params: unknown[] = [], table?: string): Promise<T | null> {
  const r = await db.prepare(sql).bind(...params).first<Row>();
  return (r && table ? fromDb(table, r) : r) as T | null;
}
/** All rows (converted for `table` when given) */
export async function all<T = Row>(db: D1Database, sql: string, params: unknown[] = [], table?: string): Promise<T[]> {
  const { results } = await db.prepare(sql).bind(...params).all<Row>();
  return (table ? results.map((r) => fromDb(table, r)) : results) as T[];
}

export function requireUser(a: Access): string {
  if (!a.userId) throw new RpcError('Not authenticated', 401, '28000');
  return a.userId;
}
export async function requirePermission(a: Access, storeId: string | null | undefined, permission: string, message = 'You do not have permission to do this'): Promise<void> {
  requireUser(a);
  if (!(await a.can(storeId, permission))) throw new RpcError(message, 403, '42501');
}

/** Tables Postgres locked during a read-only support session (block_writes_while_impersonating) */
export const SUPPORT_READ_ONLY_TABLES = new Set(['customers', 'devices', 'expenses', 'inventory_movements', 'material_quotes', 'organization_members', 'organizations',
  'product_categories', 'product_variants', 'products', 'purchases', 'refunds', 'sale_items', 'sale_payments', 'sales', 'stock_lots', 'store_members', 'stores', 'suppliers', 'tailoring_jobs']);

/** Call before writing any of SUPPORT_READ_ONLY_TABLES as the signed-in user */
export async function guardWrite(a: Access): Promise<void> {
  if (await a.isImpersonating()) throw new RpcError('Impersonation is read-only', 403, 'P0001');
}

// argument helpers: Postgres raised on bad input; these do the same
export function str(args: Args, key: string, required = false): string | null {
  const v = args[key];
  if (v == null || v === '') { if (required) throw new RpcError(`${key} is required`, 400, '22004'); return null; }
  return String(v);
}
export function num(args: Args, key: string, required = false): number | null {
  const v = args[key];
  if (v == null || v === '') { if (required) throw new RpcError(`${key} is required`, 400, '22004'); return null; }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new RpcError(`${key} must be a number`, 400, '22P02');
  return n;
}
export function bool(args: Args, key: string, fallback = false): boolean {
  const v = args[key];
  return v == null ? fallback : v === true || v === 'true' || v === 1;
}
export function json<T = unknown>(args: Args, key: string, fallback: T): T {
  const v = args[key];
  if (v == null) return fallback;
  if (typeof v === 'string') { try { return JSON.parse(v) as T; } catch { throw new RpcError(`${key} must be JSON`, 400, '22P02'); } }
  return v as T;
}

/** Money to 2 places, the way Postgres NUMERIC(12,2) rounds */
export const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** A SQLite error from a batch, in the app's words */
export function sqlError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const msg = raw.replace(/^D1_ERROR:\s*/i, '').replace(/^Error:\s*/, '').replace(/:\s*SQLITE_[A-Z_]+.*$/s, '').trim();
  if (/UNIQUE constraint failed/i.test(msg)) return new RpcError('duplicate key value violates unique constraint', 409, '23505');
  if (/FOREIGN KEY constraint failed/i.test(msg)) return new RpcError('This is still used elsewhere, or what it points to no longer exists.', 409, '23503');
  if (/NOT NULL constraint failed/i.test(msg)) return new RpcError(`${msg.replace(/^.*\./, '').replace(/_/g, ' ')} is required`, 400, '23502');
  if (/CHECK constraint failed/i.test(msg)) return new RpcError('That value is not allowed.', 400, '23514');
  // RAISE(ABORT, '...') from _assert or a trigger: the message is ours
  return new RpcError(msg || 'Something went wrong. Try again.', 400, 'P0001');
}

/**
 * All the writes of one call, applied together. Statements run in order; if any
 * fails (including a tx.assert), none of them happen.
 */
export class Tx {
  private statements: D1PreparedStatement[] = [];
  private context: Record<string, string> = {};
  /** `userId` is who is acting: triggers read it as (SELECT v FROM _ctx WHERE k = 'uid') */
  constructor(readonly db: D1Database, userId?: string | null) { if (userId) this.context.uid = userId; }
  get size() { return this.statements.length; }

  /** Another value for triggers to read from _ctx during this batch */
  ctx(key: string, value: string | null) { if (value == null) delete this.context[key]; else this.context[key] = value; return this; }

  sql(sql: string, ...params: unknown[]) { this.statements.push(this.db.prepare(sql).bind(...params)); return this; }

  insert(table: string, row: Row, opts: { orIgnore?: boolean } = {}) {
    const cols = Object.keys(row).filter((c) => row[c] !== undefined);
    return this.sql(`INSERT${opts.orIgnore ? ' OR IGNORE' : ''} INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      ...cols.map((c) => toDb(table, c, row[c])));
  }

  update(table: string, set: Row, where: string, ...whereParams: unknown[]) {
    const cols = Object.keys(set).filter((c) => set[c] !== undefined);
    return this.sql(`UPDATE "${table}" SET ${cols.map((c) => `"${c}" = ?`).join(', ')} WHERE ${where}`, ...cols.map((c) => toDb(table, c, set[c])), ...whereParams);
  }

  /** Stop the whole batch with `message` unless `condition` (SQL) is true at that moment */
  assert(message: string, condition: string, ...params: unknown[]) {
    return this.sql(`INSERT INTO _assert (msg) SELECT ? WHERE NOT (${condition})`, message, ...params);
  }

  /** Stop the whole batch with `message` if the previous statement changed no rows */
  assertChanged(message: string) {
    return this.sql('INSERT INTO _assert (msg) SELECT ? WHERE changes() = 0', message);
  }

  /** Runs everything; results line up with the statements you added */
  async run(): Promise<D1Result[]> {
    if (this.statements.length === 0) return [];
    const keys = Object.keys(this.context);
    const head = keys.map((k) => this.db.prepare('INSERT OR REPLACE INTO _ctx (k, v) VALUES (?, ?)').bind(k, this.context[k]));
    const tail = keys.length ? [this.db.prepare('DELETE FROM _ctx')] : [];
    try {
      const results = await this.db.batch([...head, ...this.statements, ...tail]);
      return results.slice(head.length, head.length + this.statements.length);
    } catch (err) { throw sqlError(err); }
  }
}
