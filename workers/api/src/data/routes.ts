// /rest/v1/query and /rest/v1/rpc/<name>: the app's database calls on D1
import type { D1Database } from '../db';
import type { Auth } from '../auth/service';
import { bearer, CORS, json, readJson } from '../http';
import { Access } from './access';
import { QueryError, runQuery, type QuerySpec } from './query';
import { registerRpcs, RpcError, runRpc } from './rpc';
import { ALL_RPCS } from '../rpc/index';

registerRpcs(ALL_RPCS);

/**
 * Calls anyone may make without signing in: the landing page shows the price
 * list and whether there's a free trial to visitors. Nothing private in either.
 */
export const PUBLIC_RPCS = new Set(['list_published_plan_versions', 'get_billing_availability']);

/** SQLite's own errors, in the words the app's errorMessage() already knows */
export function friendlySql(message: string): { message: string; code: string; status: number } | null {
  if (/UNIQUE constraint failed/i.test(message)) return { message: 'duplicate key value violates unique constraint', code: '23505', status: 409 };
  if (/FOREIGN KEY constraint failed/i.test(message)) return { message: 'This is still used elsewhere, or what it points to no longer exists.', code: '23503', status: 409 };
  if (/NOT NULL constraint failed: \w+\.(\w+)/i.test(message)) return { message: `${message.match(/\.(\w+)/)![1].replace(/_/g, ' ')} is required`, code: '23502', status: 400 };
  if (/CHECK constraint failed/i.test(message)) return { message: 'That value is not allowed.', code: '23514', status: 400 };
  const raised = message.match(/(?:SQLITE_CONSTRAINT[^:]*: )?(.+?)(?::\s*SQLITE_CONSTRAINT.*)?$/);
  if (/RAISE|SQLITE_CONSTRAINT_TRIGGER/.test(message) && raised) return { message: raised[1], code: 'P0001', status: 400 };
  return null;
}

export async function handleData(req: Request, path: string, db: D1Database, auth: Auth): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Not found' }, 404);
  const me = await auth.userFromToken(bearer(req));
  const access = new Access(db, me?.user.id ?? null);
  access.twoStep = me?.claims.aal === 'aal2';
  try {
    if (path === 'query') {
      const r = await runQuery(access, await readJson(req) as unknown as QuerySpec);
      return json({ data: r.data, count: r.count ?? null }, r.status === 204 ? 200 : r.status);
    }
    const rpc = path.match(/^rpc\/([a-z0-9_]+)$/);
    if (rpc) {
      if (!me && !PUBLIC_RPCS.has(rpc[1])) return json({ message: 'You were signed out. Sign in again to continue.', code: 'PGRST301' }, 401);
      return json({ data: await runRpc(access, rpc[1], await readJson(req)) });
    }
    return json({ message: 'Not found' }, 404);
  } catch (err) {
    if (err instanceof QueryError || err instanceof RpcError) return json({ message: err.message, code: err.code }, err.status);
    const msg = err instanceof Error ? err.message : String(err);
    const friendly = friendlySql(msg.replace(/^D1_ERROR:\s*/i, ''));
    if (friendly) return json({ message: friendly.message, code: friendly.code }, friendly.status);
    console.error('data call failed', path, msg);
    return json({ message: 'Something went wrong. Try again.', code: 'XX000' }, 500);
  }
}
