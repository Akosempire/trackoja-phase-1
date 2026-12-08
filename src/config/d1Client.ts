// The app's database client for TrackOja on Cloudflare (D1 + the Worker at
// api.trackoja.cv). It answers the same calls the app makes to supabase-js —
// auth, from(), rpc(), functions.invoke() — so services don't change when the
// backend switches. Turned on with VITE_BACKEND=cloudflare.

type Row = Record<string, unknown>;
export interface ClientError { message: string; code?: string; status?: number; details?: string | null; hint?: string | null }
export interface Result<T = unknown> { data: T; error: ClientError | null; count?: number | null; status?: number }

export interface D1Session {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  expires_in: number;
  token_type: 'bearer';
  user: { id: string; email: string; email_confirmed_at: string | null; user_metadata: Row; created_at: string };
}
type AuthEvent = 'INITIAL_SESSION' | 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED' | 'PASSWORD_RECOVERY';
type Listener = (event: AuthEvent, session: D1Session | null) => void;

const STORAGE_KEY = 'trackoja.d1.session';
/** Refresh this long before the access token runs out */
const REFRESH_MARGIN_SEC = 60;

function storage(): Storage | null { try { return window.localStorage; } catch { return null; } }

/** Something that wants to know how long each data request took (the speed report) */
type RequestObserver = (name: string, ms: number, ok: boolean) => void;
let observer: RequestObserver | null = null;
export function observeRequests(fn: RequestObserver | null): void { observer = fn; }
/** A short name for a request: rpc:<name> or query:<table>:<action>, never its content */
function requestName(path: string, payload: unknown): string {
  const rpc = path.match(/^\/rest\/v1\/rpc\/(.+)$/);
  if (rpc) return `rpc:${decodeURIComponent(rpc[1])}`;
  const p = (payload && typeof payload === 'object' ? payload : {}) as Row;
  return `query:${String(p.table ?? '?')}:${String(p.action ?? 'select')}`;
}

export function createD1Client(apiUrl: string, fetcher: typeof fetch = (...a) => fetch(...a)) {
  const base = apiUrl.replace(/\/+$/, '');
  let session: D1Session | null = null;
  try { const raw = storage()?.getItem(STORAGE_KEY); session = raw ? JSON.parse(raw) as D1Session : null; } catch { session = null; }
  const listeners = new Set<Listener>();
  let refreshing: Promise<D1Session | null> | null = null;

  function save(next: D1Session | null, event?: AuthEvent) {
    session = next;
    try { if (next) storage()?.setItem(STORAGE_KEY, JSON.stringify(next)); else storage()?.removeItem(STORAGE_KEY); } catch { /* private mode */ }
    if (event) for (const l of listeners) { try { l(event, next); } catch { /* listener's own problem */ } }
  }

  async function send(path: string, init: RequestInit & { auth?: boolean } = {}): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Client-Info': 'trackoja-phase-1/1.0.0', ...(init.headers as Record<string, string> | undefined) };
    if (init.auth !== false) { const s = await currentSession(); if (s) headers.Authorization = `Bearer ${s.access_token}`; }
    const res = await fetcher(`${base}${path}`, { ...init, headers });
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (res.status === 401 && init.auth !== false && session) save(null, 'SIGNED_OUT');
    return { status: res.status, body };
  }

  function toError(status: number, body: unknown): ClientError {
    const b = (body && typeof body === 'object' ? body : {}) as Row;
    return { message: String(b.message ?? b.msg ?? b.error ?? `Request failed (${status})`), code: (b.code ?? b.error_code) as string | undefined, status, details: (b.details as string) ?? null, hint: (b.hint as string) ?? null };
  }

  async function currentSession(): Promise<D1Session | null> {
    if (!session) return null;
    if (session.expires_at - REFRESH_MARGIN_SEC > Date.now() / 1000) return session;
    if (!refreshing) {
      refreshing = (async () => {
        try {
          const { status, body } = await send('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: JSON.stringify({ refresh_token: session?.refresh_token }) });
          if (status !== 200) { save(null, 'SIGNED_OUT'); return null; }
          save(body as D1Session, 'TOKEN_REFRESHED');
          return session;
        } catch { return session; } finally { refreshing = null; }
      })();
    }
    return refreshing;
  }

  const authCall = async <T>(path: string, body: unknown, method = 'POST', withAuth = false): Promise<Result<T>> => {
    try {
      const r = await send(`/auth/v1/${path}`, { method, auth: withAuth, body: body === undefined ? undefined : JSON.stringify(body) });
      if (r.status >= 400) return { data: null as T, error: toError(r.status, r.body) };
      return { data: r.body as T, error: null };
    } catch (err) { return { data: null as T, error: { message: err instanceof Error ? err.message : 'Network error' } }; }
  };

  const auth = {
    async signUp(p: { email: string; password: string; options?: { data?: Row } }) {
      const r = await authCall<{ user: D1Session['user']; session: D1Session | null }>('signup', { email: p.email, password: p.password, data: p.options?.data });
      if (r.data?.session) save(r.data.session, 'SIGNED_IN');
      return { data: r.data ?? { user: null, session: null }, error: r.error };
    },
    async signInWithPassword(p: { email: string; password: string }) {
      const r = await authCall<D1Session>('token?grant_type=password', p);
      if (r.error) return { data: { user: null, session: null }, error: r.error };
      save(r.data, 'SIGNED_IN');
      return { data: { user: r.data.user, session: r.data }, error: null };
    },
    async signOut() {
      if (session) await authCall('logout', undefined, 'POST', true);
      save(null, 'SIGNED_OUT');
      return { error: null };
    },
    async getSession() { return { data: { session: await currentSession() }, error: null }; },
    async getUser() {
      if (!session) return { data: { user: null }, error: null };
      const r = await authCall<D1Session['user']>('user', undefined, 'GET', true);
      return { data: { user: r.data ?? null }, error: r.error };
    },
    onAuthStateChange(cb: Listener) {
      listeners.add(cb);
      queueMicrotask(() => cb('INITIAL_SESSION', session));
      return { data: { subscription: { unsubscribe: () => listeners.delete(cb) } } };
    },
    /** Sends a six-digit code (no link) */
    async resetPasswordForEmail(email: string, _opts?: unknown) {
      const r = await authCall('recover', { email });
      return { data: {}, error: r.error };
    },
    async updateUser(p: { password?: string }) {
      const r = await authCall<{ user: D1Session['user'] }>('user', p, 'PUT', true);
      if (!r.error && session) save({ ...session, user: r.data.user }, 'USER_UPDATED');
      return { data: { user: r.data?.user ?? null }, error: r.error };
    },
    async verifyOtp(p: { email: string; token: string; type: 'signup' | 'recovery' | 'email' }) {
      const r = await authCall<{ user: D1Session['user']; session: D1Session }>('verify', p);
      if (r.error) return { data: { user: null, session: null }, error: r.error };
      save(r.data.session, p.type === 'recovery' ? 'PASSWORD_RECOVERY' : 'SIGNED_IN');
      return { data: r.data, error: null };
    },
    /** Continue with Google: the Worker sends the browser to Google and back to redirectTo with ?code= */
    async signInWithOAuth(p: { provider: 'google'; options?: { redirectTo?: string; queryParams?: Row } }) {
      const q = new URLSearchParams({ provider: p.provider, redirect_to: p.options?.redirectTo ?? `${window.location.origin}/auth/callback` });
      const url = `${base}/auth/v1/authorize?${q.toString()}`;
      window.location.assign(url);
      return { data: { provider: p.provider, url }, error: null };
    },
    /** Swap the one-time ?code= from Google sign-in for a session */
    async exchangeCodeForSession(code: string) {
      const r = await authCall<D1Session>('token?grant_type=google', { code });
      if (r.error) return { data: { user: null, session: null }, error: r.error };
      save(r.data, 'SIGNED_IN');
      return { data: { user: r.data.user, session: r.data }, error: null };
    },
    /** Two-step sign-in with an authenticator app, shaped like supabase-js auth.mfa */
    mfa: {
      async getAuthenticatorAssuranceLevel() {
        const s = await currentSession();
        let level: 'aal1' | 'aal2' | null = null;
        try { if (s) level = JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).aal === 'aal2' ? 'aal2' : 'aal1'; } catch { level = s ? 'aal1' : null; }
        return { data: { currentLevel: level, nextLevel: level, currentAuthenticationMethods: [] }, error: null };
      },
      async listFactors() {
        const r = await authCall<{ all: Row[]; totp: Row[] }>('factors', undefined, 'GET', true);
        return { data: r.data ?? { all: [], totp: [] }, error: r.error };
      },
      async enroll(p: { factorType: 'totp'; friendlyName?: string }) {
        const r = await authCall<{ id: string; type: string; friendly_name: string; totp: { secret: string; uri: string } }>('factors', { factor_type: p.factorType, friendly_name: p.friendlyName }, 'POST', true);
        if (r.error) return { data: null, error: r.error };
        // the QR code is drawn here, so the secret never goes to another service
        const { toString } = await import('qrcode');
        const svg = await toString(r.data.totp.uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        return { data: { ...r.data, totp: { ...r.data.totp, qr_code: `data:image/svg+xml;utf-8,${encodeURIComponent(svg)}` } }, error: null };
      },
      async unenroll(p: { factorId: string }) {
        const r = await authCall(`factors?id=${encodeURIComponent(p.factorId)}`, undefined, 'DELETE', true);
        return { data: r.error ? null : { id: p.factorId }, error: r.error };
      },
      async challengeAndVerify(p: { factorId: string; code: string }) {
        const r = await authCall<Pick<D1Session, 'access_token' | 'expires_at' | 'expires_in' | 'token_type' | 'user'>>('mfaverify', { factor_id: p.factorId, code: p.code }, 'POST', true);
        if (r.error || !session) return { data: null, error: r.error ?? { message: 'You were signed out. Sign in again to continue.' } };
        // same refresh token; the new access token says this session is two-step
        save({ ...session, ...r.data }, 'TOKEN_REFRESHED');
        return { data: r.data, error: null };
      },
    },
    async resend(p: { type: 'signup'; email: string; options?: unknown }) {
      const r = await authCall('resend', { email: p.email, type: p.type });
      return { data: {}, error: r.error };
    },
  };

  async function call<T>(path: string, payload: unknown): Promise<Result<T>> {
    const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const done = (ok: boolean) => {
      if (!observer) return;
      try { observer(requestName(path, payload), (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started, ok); } catch { /* never in the way */ }
    };
    try {
      const r = await send(path, { method: 'POST', body: JSON.stringify(payload) });
      done(r.status < 500);
      if (r.status >= 400) return { data: null as T, error: toError(r.status, r.body), status: r.status };
      const b = (r.body ?? {}) as { data?: T; count?: number | null };
      return { data: (b.data ?? null) as T, count: b.count ?? null, error: null, status: r.status };
    } catch (err) {
      done(false);
      return { data: null as T, error: { message: err instanceof Error ? err.message : 'Failed to fetch' } };
    }
  }

  function from(table: string) { return new QueryBuilder(table, (spec) => call('/rest/v1/query', spec)); }

  async function rpc<T = unknown>(name: string, args: Row = {}): Promise<Result<T>> {
    return call<T>(`/rest/v1/rpc/${encodeURIComponent(name)}`, args);
  }

  const functions = {
    async invoke<T = unknown>(name: string, opts: { body?: unknown; headers?: Record<string, string>; method?: string } = {}): Promise<{ data: T | null; error: ClientError | null }> {
      try {
        const r = await send(`/${name}`, { method: opts.method ?? 'POST', headers: opts.headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
        if (r.status >= 400) return { data: null, error: toError(r.status, r.body) };
        return { data: r.body as T, error: null };
      } catch (err) { return { data: null, error: { message: err instanceof Error ? err.message : 'Failed to send a request to the Edge Function' } }; }
    },
  };

  const storageApi = {
    from(_bucket: string) {
      const unsupported = { message: 'Photos upload through media-upload-url on Cloudflare.' };
      return {
        async upload(_path: string, _file: unknown, _opts?: unknown) { return { data: null, error: unsupported }; },
        getPublicUrl(path: string) { return { data: { publicUrl: path } }; },
      };
    },
  };

  return { auth, from, rpc, functions, storage: storageApi, _session: () => session };
}

type Spec = Record<string, unknown> & { filters: Row[]; or: string[]; order: Row[] };

/** Records the chain (.select().eq().order()...) and sends it as one query when awaited */
export class QueryBuilder implements PromiseLike<Result> {
  private spec: Spec;
  constructor(table: string, private readonly exec: (spec: Spec) => Promise<Result>) {
    this.spec = { table, action: 'select', filters: [], or: [], order: [] };
  }
  select(columns = '*', opts: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean } = {}) {
    if (this.spec.action === 'select') this.spec.select = columns; else { this.spec.returning = true; this.spec.select = columns; }
    if (opts.count) this.spec.count = 'exact';
    if (opts.head) this.spec.head = true;
    return this;
  }
  insert(values: Row | Row[]) { this.spec.action = 'insert'; this.spec.values = values; return this; }
  upsert(values: Row | Row[], opts: { onConflict?: string } = {}) { this.spec.action = 'insert'; this.spec.values = values; this.spec.upsert = true; if (opts.onConflict) this.spec.onConflict = opts.onConflict; return this; }
  update(values: Row) { this.spec.action = 'update'; this.spec.values = values; return this; }
  delete() { this.spec.action = 'delete'; return this; }
  private f(column: string, op: string, value: unknown, negate = false) { this.spec.filters.push({ column, op, value, ...(negate ? { negate } : {}) }); return this; }
  eq(c: string, v: unknown) { return this.f(c, 'eq', v); }
  neq(c: string, v: unknown) { return this.f(c, 'neq', v); }
  gt(c: string, v: unknown) { return this.f(c, 'gt', v); }
  gte(c: string, v: unknown) { return this.f(c, 'gte', v); }
  lt(c: string, v: unknown) { return this.f(c, 'lt', v); }
  lte(c: string, v: unknown) { return this.f(c, 'lte', v); }
  like(c: string, v: string) { return this.f(c, 'like', v); }
  ilike(c: string, v: string) { return this.f(c, 'ilike', v); }
  in(c: string, v: unknown[]) { return this.f(c, 'in', v); }
  is(c: string, v: unknown) { return this.f(c, 'is', v); }
  not(c: string, op: string, v: unknown) { return this.f(c, op, v, true); }
  filter(c: string, op: string, v: unknown) { return this.f(c, op, op === 'in' && typeof v === 'string' ? v : v); }
  match(obj: Row) { for (const [k, v] of Object.entries(obj)) this.eq(k, v); return this; }
  or(expr: string) { this.spec.or.push(expr); return this; }
  order(column: string, opts: { ascending?: boolean; nullsFirst?: boolean; foreignTable?: string; referencedTable?: string } = {}) {
    this.spec.order.push({ column, ascending: opts.ascending, nullsFirst: opts.nullsFirst, foreignTable: opts.foreignTable ?? opts.referencedTable });
    return this;
  }
  limit(n: number) { this.spec.limit = n; return this; }
  range(from: number, to: number) { this.spec.offset = from; this.spec.limit = to - from + 1; return this; }
  single() { this.spec.single = 'one'; return this; }
  maybeSingle() { this.spec.single = 'maybe'; return this; }
  abortSignal(_s: AbortSignal) { return this; }
  throwOnError() { return this; }
  then<A = Result, B = never>(ok?: ((r: Result) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return this.exec(this.spec).then(ok, fail);
  }
}
