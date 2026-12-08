// The database client TrackOja's server functions (supabase/functions) get on
// Cloudflare. It answers the same calls they make to supabase-js — from(),
// rpc(), auth.getUser(), auth.admin — but straight against D1, in the Worker:
//
//   createClient(url, serviceKey)                       → TrackOja's own server code: every row,
//                                                         and the server-only named calls
//   createClient(url, anonKey, { global: { headers:     → the signed-in person: the same table
//     { Authorization } } })                              rules and named calls as the app
//
// The functions don't change; supabase/functions/_shared/db.ts picks this client
// when the Worker runs with BACKEND=cloudflare.
import { forgetUserSessions } from './auth/service';
import type { D1Database } from './db';
import { nowIso } from './db';
import type { Auth } from './auth/service';
import { Access } from './data/access';
import { QueryError, runQuery, type QuerySpec } from './data/query';
import { RpcError, runRpc } from './data/rpc';
import { friendlySql } from './data/routes';
import { SERVICE_RPCS } from './rpc/index';
import { QueryBuilder } from '../../../src/config/d1Client';

type Row = Record<string, unknown>;
interface ClientError { message: string; code?: string; status?: number }
interface Result<T = unknown> { data: T; error: ClientError | null; count?: number | null; status?: number }

function toError(err: unknown): ClientError {
  if (err instanceof QueryError || err instanceof RpcError) return { message: err.message, code: err.code, status: err.status };
  const msg = err instanceof Error ? err.message : String(err);
  const friendly = friendlySql(msg.replace(/^D1_ERROR:\s*/i, ''));
  if (friendly) return { message: friendly.message, code: friendly.code, status: friendly.status };
  console.error('server database call failed', msg);
  return { message: 'Something went wrong. Try again.', code: 'XX000', status: 500 };
}

/** "Bearer x" → "x" */
const tokenOf = (header: string | undefined) => (header && /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, '').trim() : null);

/** Supabase's ban_duration ("876000h", "none") as a date, or null */
function banUntil(duration: unknown, now = Date.now()): string | null | undefined {
  if (duration === undefined) return undefined;
  if (duration === 'none' || duration == null) return null;
  const m = String(duration).match(/^(\d+)h$/);
  return m ? nowIso(now + Number(m[1]) * 3_600_000) : undefined;
}

export function createServerClient(db: D1Database, auth: Auth, opts: { authorization?: string } = {}) {
  const token = tokenOf(opts.authorization);
  const me = token ? auth.userFromToken(token) : null;
  const system = !opts.authorization;
  const access = async () => {
    if (system) return Access.system(db);
    const who = await me;
    const a = new Access(db, who?.user.id ?? null);
    a.twoStep = who?.claims.aal === 'aal2';
    return a;
  };

  async function exec(spec: Row): Promise<Result> {
    try {
      const r = await runQuery(await access(), spec as unknown as QuerySpec);
      return { data: r.data, count: r.count ?? null, error: null, status: r.status };
    } catch (err) {
      return { data: null, error: toError(err) };
    }
  }

  async function rpc<T = unknown>(name: string, args: Row = {}): Promise<Result<T>> {
    try {
      const a = await access();
      const data = system && SERVICE_RPCS[name] ? await SERVICE_RPCS[name](a, args) : await runRpc(a, name, args);
      return { data: data as T, error: null };
    } catch (err) {
      return { data: null as T, error: toError(err) };
    }
  }

  return {
    from: (table: string) => new QueryBuilder(table, exec),
    rpc,
    auth: {
      async getUser() {
        const found = me ? await me : null;
        if (!found) return { data: { user: null }, error: { message: 'Invalid session', status: 401 } };
        return { data: { user: found.user }, error: null };
      },
      admin: {
        /** delete-account: closes the login (email, metadata, ban) */
        async updateUserById(id: string, attrs: Row) {
          if (!system) return { data: null, error: { message: 'Not allowed', status: 403 } };
          const sets: string[] = []; const vals: unknown[] = [];
          if (typeof attrs.email === 'string') { sets.push('email = ?'); vals.push(attrs.email); }
          if (attrs.user_metadata && typeof attrs.user_metadata === 'object') { sets.push('user_meta = ?'); vals.push(JSON.stringify(attrs.user_metadata)); }
          const ban = banUntil(attrs.ban_duration);
          if (ban !== undefined) { sets.push('banned_until = ?'); vals.push(ban); }
          if (sets.length) await db.prepare(`UPDATE auth_users SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...vals, nowIso(), id).run();
          // a ban or changed details apply on the next request
          forgetUserSessions(id);
          return { data: { user: { id } }, error: null };
        },
        /** Signs a person out everywhere ('global'), given one of their access tokens */
        async signOut(accessToken: string, _scope: 'global' | 'local' | 'others' = 'global') {
          const found = await auth.userFromToken(accessToken);
          if (found) { await db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), found.user.id).run(); forgetUserSessions(found.user.id); }
          return { error: null };
        },
      },
    },
  };
}

export type ServerClient = ReturnType<typeof createServerClient>;
