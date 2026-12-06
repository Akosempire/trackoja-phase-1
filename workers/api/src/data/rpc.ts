// Named calls (supabase.rpc) on D1. Each Postgres function the app calls is
// rewritten here as it moves; until then the call answers "not moved yet".
import type { Access } from './access';

type Args = Record<string, unknown>;
export type RpcHandler = (a: Access, args: Args) => Promise<unknown>;

export class RpcError extends Error {
  constructor(message: string, public status = 400, public code = 'P0001') { super(message); }
}

export const RPCS: Record<string, RpcHandler> = {};

export function registerRpcs(handlers: Record<string, RpcHandler>) { Object.assign(RPCS, handlers); }

export async function runRpc(a: Access, name: string, args: Args): Promise<unknown> {
  const handler = RPCS[name];
  if (!handler) throw new RpcError(`Could not find the function public.${name} on Cloudflare yet`, 404, 'PGRST202');
  return handler(a, args);
}
