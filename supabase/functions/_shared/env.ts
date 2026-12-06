// Settings and secrets for the server functions, wherever they run.
// On Supabase Edge they come from Deno.env; on Cloudflare Workers the router
// (workers/api) hands its env in with setEnv() before calling a function.
type Env = Record<string, unknown>;
let workerEnv: Env | null = null;

/** Called by the Cloudflare Worker router with its env bindings */
export function setEnv(env: Env) { workerEnv = env; }

/** A secret or setting by name, or undefined when it isn't set */
export function env(name: string): string | undefined {
  if (workerEnv) {
    const value = workerEnv[name];
    return typeof value === 'string' ? value : undefined;
  }
  // deno-lint-ignore no-explicit-any
  const deno = (globalThis as any).Deno;
  return deno?.env?.get(name) ?? undefined;
}

/** Start serving when running on Supabase Edge (Deno); a no-op on Workers */
export function serveOnDeno(handler: (req: Request) => Promise<Response> | Response) {
  // deno-lint-ignore no-explicit-any
  const deno = (globalThis as any).Deno;
  if (deno?.serve && !workerEnv) deno.serve(handler);
}
