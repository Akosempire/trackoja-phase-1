// Helpers shared by the devices, POS payment and Usetally calls.
import { RpcError, Tx, fromDb, type Row } from '../kit';
import type { D1Result } from '../../db';
import type { RpcHandler } from '../../data/rpc';

export { fail, requireAuth } from '../selling/common';

/**
 * A marker for "someone else changed this row between our read and our write".
 * Added with tx.assertChanged(RACED); a call that sees it reads the row again
 * and answers from what is there now, the way Postgres's row lock made the
 * second caller wait and then see the first caller's result.
 */
export const RACED = '__devices_raced__';
export const raced = (err: unknown) => err instanceof RpcError && err.message === RACED;

/** Rows a RETURNING statement gave back, converted for `table` */
export function returned(result: D1Result | undefined, table: string): Row[] {
  return ((result?.results ?? []) as Row[]).map((r) => fromDb(table, { ...r }));
}

/** Runs the batch; true when it ran, false when a RACED assert stopped it */
export async function runUnlessRaced(tx: Tx): Promise<boolean> {
  try { await tx.run(); return true; } catch (err) { if (raced(err)) return false; throw err; }
}

/** Postgres refused calls a role had no EXECUTE grant on with this */
export const notGranted = (name: string): RpcHandler => async () => {
  throw new RpcError(`permission denied for function ${name}`, 403, '42501');
};

/** Calls that checked auth.role() = 'service_role' refused everyone else with this */
export const serviceOnly: RpcHandler = async () => { throw new RpcError('Service role required', 403, 'P0001'); };

/** A text argument cut to `n` characters, as left(text, n) did */
export const left = (v: string | null, n: number) => (v == null ? null : v.slice(0, n));

/** Numbers equal, or both missing (IS NOT DISTINCT FROM) */
export const sameNum = (x: number | null, y: number | null) => (x == null || y == null ? x == null && y == null : Math.abs(x - y) < 1e-9);
