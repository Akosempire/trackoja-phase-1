// The database client for the server functions. On Supabase (and on the Worker
// until the switch) it's supabase-js. Once the Worker runs with
// BACKEND=cloudflare it hands out a client that talks to D1 instead
// (workers/api/src/server-client.ts), with the same calls, so no function changes.
import { createClient as createSupabaseClient } from 'npm:@supabase/supabase-js@2';

type Options = { global?: { headers?: Record<string, string> } } & Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type Factory = (opts: { authorization?: string }) => any;

let factory: Factory | null = null;

/** The Worker sets this when it runs on D1; null goes back to Supabase */
export function useServerDatabase(next: Factory | null) { factory = next; }

/** True when the functions are talking to D1 */
export const onCloudflareDatabase = () => factory !== null;

// deno-lint-ignore no-explicit-any
export function createClient(url: string, key: string, options?: Options): any {
  if (!factory) return createSupabaseClient(url, key, options as never);
  const headers = options?.global?.headers ?? {};
  const authorization = headers.Authorization ?? headers.authorization;
  return factory({ authorization });
}
