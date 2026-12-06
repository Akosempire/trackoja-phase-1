// config/supabase.ts
// Supabase client configuration for TrackOja Phase 1

import { createClient } from '@supabase/supabase-js';
import { createD1Client } from './d1Client';

/** 'cloudflare' runs on D1 through the Worker; anything else stays on Supabase */
export const BACKEND = (import.meta.env.VITE_BACKEND as string | undefined) === 'cloudflare' ? 'cloudflare' : 'supabase';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? 'https://not-used.supabase.co';
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? 'not-used';

if (BACKEND === 'supabase' && (!import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_ANON_KEY)) {
  throw new Error('Missing Supabase environment variables');
}

// Server functions run on Cloudflare Workers (workers/api) when
// VITE_FUNCTIONS_URL is set, e.g. https://api.trackoja.cv. supabase-js still
// calls <supabase>/functions/v1/<name>; this sends those calls to the Worker
// instead, with the same headers (the signed-in user's token included).
const functionsUrl = (import.meta.env.VITE_FUNCTIONS_URL as string | undefined)?.replace(/\/+$/, '');
const supabaseFunctions = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/`;
export function toFunctionsHost(url: string, host: string | undefined = functionsUrl): string {
  return host && url.startsWith(supabaseFunctions) ? `${host}/${url.slice(supabaseFunctions.length)}` : url;
}
const routedFetch: typeof fetch = (input, init) => {
  if (!functionsUrl) return fetch(input, init);
  if (typeof input === 'string') return fetch(toFunctionsHost(input), init);
  if (input instanceof URL) return fetch(toFunctionsHost(input.toString()), init);
  const moved = toFunctionsHost(input.url);
  return fetch(moved === input.url ? input : new Request(moved, input), init);
};

const supabaseClient = () => createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  global: {
    fetch: routedFetch,
    headers: {
      'X-Client-Info': 'trackoja-phase-1/1.0.0',
    },
  },
});

// On Cloudflare the D1 client answers the same calls (auth, from, rpc, functions),
// so it's typed as the supabase-js client the services already use.
export const supabase = BACKEND === 'cloudflare'
  ? createD1Client(functionsUrl ?? 'https://api.trackoja.cv') as unknown as ReturnType<typeof supabaseClient>
  : supabaseClient();

// Export type for use in components
export type SupabaseClient = typeof supabase;
