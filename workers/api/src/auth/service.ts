// Sign-in on D1: email + password, a six-digit email code to confirm the
// account or reset the password (sent with Brevo), short access tokens (JWT)
// and rotating refresh tokens. Replaces Supabase Auth; the request and reply
// shapes follow Supabase's so the app's sign-in screens keep working.
import { type D1Database, nowIso, uuid } from '../db';
import { AuthError, codeEmail, type Mailer } from './brevo';
import { equalStrings, hashPassword, jwtPayload, pkceChallenge, randomToken, sha256, signJwt, sixDigitCode, totpSecret, verifyJwt, verifyPassword, verifyTotp, type AccessClaims } from './crypto';

export const ACCESS_TTL_SEC = 60 * 60; // 1 hour
export const REFRESH_TTL_DAYS = 30;
export const CODE_TTL_MIN = 10;
export const CODE_MAX_ATTEMPTS = 5;
export const CODES_PER_HOUR = 5;
export const MIN_PASSWORD = 8;
export const SIGN_IN_MAX_FAILURES = 10;
export const SIGN_IN_LOCK_MIN = 15;
/** How long a trip to Google may take, and how long the app has to collect its session afterwards */
export const OAUTH_STATE_MIN = 10;
export const HANDOFF_SEC = 120;
/** Wrong authenticator codes allowed before a pause */
export const FACTOR_MAX_FAILURES = 5;
export const FACTOR_LOCK_MIN = 15;

export interface AuthDeps {
  db: D1Database;
  jwtSecret: string;
  /** Mixed into code hashes, so a copy of the database can't be used to guess codes */
  codePepper: string;
  mail: Mailer;
  now?: () => number;
  /** Google sign-in keys, read when needed so keys saved in the dashboard work at once */
  google?: () => { clientId?: string; clientSecret?: string };
  /** The app's address (APP_URL): Google sign-in only sends people back here */
  appUrl?: string;
  fetcher?: typeof fetch;
}

type Row = Record<string, unknown>;

interface UserRow { id: string; email: string; password_hash: string | null; email_confirmed_at: string | null; user_meta: string; created_at: string; banned_until: string | null; last_sign_in_at: string | null; failed_sign_ins?: number; locked_until?: string | null }

export interface PublicUser { id: string; email: string; email_confirmed_at: string | null; user_metadata: Record<string, unknown>; created_at: string; last_sign_in_at: string | null; role: 'authenticated'; aud: 'authenticated' }
export interface Session { access_token: string; refresh_token: string; token_type: 'bearer'; expires_in: number; expires_at: number; user: PublicUser & { app_metadata?: Record<string, unknown> } }

const normEmail = (e: unknown) => String(e ?? '').trim().toLowerCase();
const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

function publicUser(u: UserRow): PublicUser {
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(u.user_meta || '{}'); } catch { /* keep empty */ }
  return { id: u.id, email: u.email, email_confirmed_at: u.email_confirmed_at, user_metadata: meta, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at, role: 'authenticated', aud: 'authenticated' };
}

/**
 * Sessions checked in the last 20 seconds, per Worker instance: saves the session
 * trip on most clicks. Holds plain values only (never a pending promise). Sign-out,
 * a password change and a ban clear the entries here; another instance may still
 * accept a just-revoked session for up to 20 seconds.
 */
const SESSION_CACHE = new Map<string, { user: PublicUser; until: number }>();
const SESSION_CACHE_MS = 20_000;
const SESSION_CACHE_MAX = 2000;
export function forgetSessions(match: (key: string) => boolean = () => true) {
  for (const key of [...SESSION_CACHE.keys()]) if (match(key)) SESSION_CACHE.delete(key);
}
/** Forget every cached session of one person (sign out everywhere, ban, password change) */
export const forgetUserSessions = (userId: string, keepSid?: string) =>
  forgetSessions((key) => key.endsWith(`:${userId}`) && (keepSid == null || !key.startsWith(`${keepSid}:`)));

export function createAuth(deps: AuthDeps) {
  const { db } = deps;
  const now = () => (deps.now ? deps.now() : Date.now());
  const codeHash = (email: string, purpose: string, code: string) => sha256(`${deps.codePepper}:${purpose}:${email}:${code}`);
  const userByEmail = (email: string) => db.prepare('SELECT * FROM auth_users WHERE lower(email) = ?').bind(email).first<UserRow>();
  const userById = (id: string) => db.prepare('SELECT * FROM auth_users WHERE id = ?').bind(id).first<UserRow>();

  async function issueSession(u: UserRow, userAgent?: string | null): Promise<Session> {
    const sid = uuid();
    const refresh = randomToken();
    const t = now();
    await db.prepare('INSERT INTO auth_sessions (id, user_id, refresh_hash, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(sid, u.id, await sha256(refresh), userAgent?.slice(0, 300) ?? null, nowIso(t), nowIso(t + REFRESH_TTL_DAYS * 86_400_000)).run();
    return sessionFor(u, sid, refresh);
  }

  async function sessionFor(u: UserRow, sid: string, refresh: string, aal: 'aal1' | 'aal2' = 'aal1'): Promise<Session> {
    const iat = Math.floor(now() / 1000);
    const claims: AccessClaims = { sub: u.id, email: u.email, sid, role: 'authenticated', iat, exp: iat + ACCESS_TTL_SEC, aal };
    return { access_token: await signJwt(claims, deps.jwtSecret), refresh_token: refresh, token_type: 'bearer', expires_in: ACCESS_TTL_SEC, expires_at: claims.exp, user: publicUser(u) };
  }

  async function sendCode(email: string, purpose: 'signup' | 'recovery') {
    const since = nowIso(now() - 3_600_000);
    const recent = await db.prepare('SELECT count(*) AS n FROM auth_codes WHERE lower(email) = ? AND purpose = ? AND created_at > ?').bind(email, purpose, since).first<{ n: number }>();
    if ((recent?.n ?? 0) >= CODES_PER_HOUR) throw new AuthError('over_email_send_rate_limit', 'Too many codes sent. Wait an hour, then try again.', 429);
    const code = sixDigitCode();
    // only the newest code works
    await db.prepare('UPDATE auth_codes SET used_at = ? WHERE lower(email) = ? AND purpose = ? AND used_at IS NULL').bind(nowIso(now()), email, purpose).run();
    await db.prepare('INSERT INTO auth_codes (id, email, purpose, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(uuid(), email, purpose, await codeHash(email, purpose, code), nowIso(now() + CODE_TTL_MIN * 60_000), nowIso(now())).run();
    await deps.mail({ to: email, ...codeEmail(code, purpose, email, deps.appUrl ? deps.appUrl.replace('://trackoja.cv', '://www.trackoja.cv') : undefined) });
  }

  /** Checks a code and uses it up. Wrong codes count toward the limit. */
  async function useCode(email: string, purpose: 'signup' | 'recovery', code: string): Promise<void> {
    const row = await db.prepare('SELECT * FROM auth_codes WHERE lower(email) = ? AND purpose = ? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1')
      .bind(email, purpose).first<{ id: string; code_hash: string; attempts: number; expires_at: string }>();
    const bad = new AuthError('otp_expired', 'That code has expired or is wrong. Ask for a new one.', 400);
    if (!row || row.expires_at <= nowIso(now()) || row.attempts >= CODE_MAX_ATTEMPTS) throw bad;
    if (!equalStrings(await codeHash(email, purpose, String(code ?? '').trim()), row.code_hash)) {
      await db.prepare('UPDATE auth_codes SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run();
      throw bad;
    }
    await db.prepare('UPDATE auth_codes SET used_at = ? WHERE id = ?').bind(nowIso(now()), row.id).run();
  }

  function checkPassword(password: unknown): string {
    const p = String(password ?? '');
    if (p.length < MIN_PASSWORD) throw new AuthError('weak_password', `Password must be at least ${MIN_PASSWORD} characters.`, 422);
    if (p.length > 200) throw new AuthError('weak_password', 'That password is too long.', 422);
    return p;
  }

  async function markSignedIn(u: UserRow) {
    const t = nowIso(now());
    await db.prepare('UPDATE auth_users SET last_sign_in_at = ? WHERE id = ?').bind(t, u.id).run();
    u.last_sign_in_at = t;
    // what Supabase's on_auth_user_login trigger did: a LOGIN audit row when the user has a business
    const profile = await db.prepare('SELECT current_org_id FROM users WHERE id = ?').bind(u.id).first<{ current_org_id: string | null }>();
    if (profile?.current_org_id) {
      await db.prepare("INSERT INTO audit_logs (id, actor_id, org_id, action, resource_type, resource_id, created_at) VALUES (?, ?, ?, 'LOGIN', 'auth_session', ?, ?)")
        .bind(uuid(), u.id, profile.current_org_id, u.id, t).run();
    }
  }

  // ---- Continue with Google (authorization code + PKCE)
  const appOrigin = (() => { try { return new URL(deps.appUrl ?? 'https://trackoja.cv').origin; } catch { return 'https://trackoja.cv'; } })();
  const allowedOrigins = new Set([appOrigin, appOrigin.replace('://www.', '://'), appOrigin.replace('://', '://www.')]);
  /** Only back to the app's own /auth/callback */
  function safeReturn(raw: unknown): string {
    try {
      const u = new URL(String(raw ?? ''));
      if (allowedOrigins.has(u.origin) && u.pathname.replace(/\/+$/, '') === '/auth/callback') return `${u.origin}/auth/callback`;
    } catch { /* fall through */ }
    return `${appOrigin}/auth/callback`;
  }
  const withError = (to: string, code: string, message: string) => `${to}#error=${encodeURIComponent(code)}&error_code=${encodeURIComponent(code)}&error_description=${encodeURIComponent(message)}`;
  function googleKeys() {
    const k = deps.google?.() ?? {};
    if (!k.clientId || !k.clientSecret) throw new AuthError('provider_disabled', 'Google sign-in is not set up yet. Use your email instead.', 400);
    return { clientId: k.clientId, clientSecret: k.clientSecret };
  }

  return {
    /** Where to send the browser to start Google sign-in */
    async googleStart(p: { redirectTo?: unknown; callbackUrl: string }): Promise<string> {
      const back = safeReturn(p.redirectTo);
      let keys: { clientId: string };
      try { keys = googleKeys(); } catch (err) { return withError(back, 'provider_disabled', (err as Error).message); }
      const state = randomToken();
      const verifier = randomToken(48);
      await db.prepare('INSERT INTO auth_oauth_states (id, state_hash, verifier, redirect_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(uuid(), await sha256(state), verifier, back, nowIso(now()), nowIso(now() + OAUTH_STATE_MIN * 60_000)).run();
      const q = new URLSearchParams({
        client_id: keys.clientId, redirect_uri: p.callbackUrl, response_type: 'code', scope: 'openid email profile',
        state, code_challenge: await pkceChallenge(verifier), code_challenge_method: 'S256', prompt: 'select_account',
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${q.toString()}`;
    },

    /** Google sent the person back: check it, find or create the account, and return to the app with a one-time code */
    async googleFinish(p: { code?: string | null; state?: string | null; error?: string | null; callbackUrl: string }): Promise<string> {
      const row = p.state
        ? await db.prepare('SELECT * FROM auth_oauth_states WHERE state_hash = ?').bind(await sha256(p.state)).first<{ id: string; verifier: string; redirect_to: string; expires_at: string; used_at: string | null }>()
        : null;
      const back = row?.redirect_to ?? `${appOrigin}/auth/callback`;
      if (!row || row.used_at || row.expires_at <= nowIso(now())) return withError(back, 'bad_oauth_state', 'That Google sign-in took too long. Try again.');
      await db.prepare('UPDATE auth_oauth_states SET used_at = ? WHERE id = ?').bind(nowIso(now()), row.id).run();
      if (p.error || !p.code) return withError(back, 'access_denied', 'Google sign-in was cancelled.');
      try {
        const keys = googleKeys();
        const res = await (deps.fetcher ?? fetch)('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code: p.code, client_id: keys.clientId, client_secret: keys.clientSecret, redirect_uri: p.callbackUrl, grant_type: 'authorization_code', code_verifier: row.verifier }).toString(),
        });
        const body = await res.json().catch(() => ({})) as { id_token?: string };
        if (!res.ok || !body.id_token) { console.error('google token exchange failed', res.status); return withError(back, 'google_failed', 'Google didn’t confirm your account. Try again.'); }
        // fetched straight from Google over HTTPS with our secret, so its claims can be trusted; still check who it is for
        const c = jwtPayload(body.id_token) ?? {};
        const email = normEmail(c.email);
        const fresh = typeof c.exp === 'number' && c.exp * 1000 > now();
        if (c.aud !== keys.clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(String(c.iss)) || !fresh || !validEmail(email)) {
          return withError(back, 'google_failed', 'Google didn’t confirm your account. Try again.');
        }
        if (c.email_verified !== true && c.email_verified !== 'true') return withError(back, 'email_not_verified', 'Confirm your email with Google first, or sign up with your email.');

        const t = nowIso(now());
        let u = await userByEmail(email);
        if (!u) {
          const id = uuid();
          const first = typeof c.given_name === 'string' ? c.given_name : typeof c.name === 'string' ? c.name.split(' ')[0] : null;
          const last = typeof c.family_name === 'string' ? c.family_name : null;
          await db.batch([
            db.prepare('INSERT INTO auth_users (id, email, password_hash, email_confirmed_at, user_meta, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?)')
              .bind(id, email, t, JSON.stringify({ first_name: first, last_name: last, provider: 'google' }), t, t),
            db.prepare("INSERT INTO users (id, email, first_name, last_name, email_verified_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?) ON CONFLICT (id) DO NOTHING")
              .bind(id, email, first, last, t, t, t),
          ]);
          u = (await userById(id))!;
        } else if (!u.email_confirmed_at) {
          // never confirmed: whoever set that password never proved the email, so it stops working
          await db.batch([
            db.prepare('UPDATE auth_users SET email_confirmed_at = ?, password_hash = NULL, updated_at = ? WHERE id = ?').bind(t, t, u.id),
            db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL').bind(t, u.id),
          ]);
          u.email_confirmed_at = t;
        }
        if (u.banned_until && u.banned_until > t) return withError(back, 'user_banned', 'This account is blocked. Contact TrackOja support.');
        const handoff = randomToken();
        await db.prepare('INSERT INTO auth_handoffs (id, code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
          .bind(uuid(), await sha256(handoff), u.id, t, nowIso(now() + HANDOFF_SEC * 1000)).run();
        return `${back}?code=${encodeURIComponent(handoff)}`;
      } catch (err) {
        if (err instanceof AuthError) return withError(back, err.code, err.message);
        console.error('google sign-in failed', err);
        return withError(back, 'google_failed', 'Google sign-in didn’t work. Try again.');
      }
    },

    /** Swap the one-time code from googleFinish for a session */
    async googleSession(body: { code?: string }, userAgent?: string | null): Promise<Session> {
      const bad = new AuthError('bad_code', 'That sign-in link has expired. Try Continue with Google again.', 400);
      const code = String(body.code ?? '');
      if (!code) throw bad;
      const h = await db.prepare('SELECT * FROM auth_handoffs WHERE code_hash = ?').bind(await sha256(code)).first<{ id: string; user_id: string; expires_at: string; used_at: string | null }>();
      if (!h || h.used_at || h.expires_at <= nowIso(now())) throw bad;
      const used = await db.prepare('UPDATE auth_handoffs SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(nowIso(now()), h.id).run();
      if ((used.meta?.changes ?? 1) === 0) throw bad;
      const u = await userById(h.user_id);
      if (!u || (u.banned_until && u.banned_until > nowIso(now()))) throw bad;
      await markSignedIn(u);
      const session = await issueSession(u, userAgent);
      return { ...session, user: { ...session.user, app_metadata: { provider: 'google' } } };
    },

    async signUp(body: { email?: string; password?: string; data?: Record<string, unknown> }) {
      const email = normEmail(body.email);
      if (!validEmail(email)) throw new AuthError('validation_failed', 'Enter a valid email address.', 422);
      const password = checkPassword(body.password);
      const existing = await userByEmail(email);
      if (existing?.email_confirmed_at) throw new AuthError('user_already_exists', 'An account with this email already exists. Sign in instead.', 422);
      const meta = { first_name: body.data?.first_name ?? null, last_name: body.data?.last_name ?? null };
      let user: UserRow;
      if (existing) {
        // signed up before but never confirmed: take the new password and send a fresh code
        await db.prepare('UPDATE auth_users SET password_hash = ?, user_meta = ?, updated_at = ? WHERE id = ?').bind(await hashPassword(password), JSON.stringify(meta), nowIso(now()), existing.id).run();
        user = (await userById(existing.id))!;
      } else {
        const id = uuid();
        const t = nowIso(now());
        // the auth user and the app profile (what handle_new_auth_user did) in one go
        await db.batch([
          db.prepare('INSERT INTO auth_users (id, email, password_hash, user_meta, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, email, await hashPassword(password), JSON.stringify(meta), t, t),
          db.prepare("INSERT INTO users (id, email, first_name, last_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?) ON CONFLICT (id) DO NOTHING")
            .bind(id, email, meta.first_name, meta.last_name, t, t),
        ]);
        user = (await userById(id))!;
      }
      await sendCode(email, 'signup');
      return { user: publicUser(user), session: null };
    },

    async signInWithPassword(body: { email?: string; password?: string }, userAgent?: string | null) {
      const email = normEmail(body.email);
      const u = await userByEmail(email);
      // same message and similar time whether or not the account exists
      // copied over from Supabase: no password here yet, so email a code to set one
      if (u && !u.password_hash) {
        await sendCode(email, 'recovery');
        throw new AuthError('password_reset_required', 'TrackOja has moved to a faster system. We emailed you a code: enter it to set a new password.', 400);
      }
      if (u?.locked_until && u.locked_until > nowIso(now())) {
        throw new AuthError('over_request_rate_limit', `Too many wrong passwords. Wait ${SIGN_IN_LOCK_MIN} minutes, or reset your password.`, 429);
      }
      const ok = await verifyPassword(String(body.password ?? ''), u?.password_hash ?? 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAA');
      if (u && !ok) {
        const failures = (u.failed_sign_ins ?? 0) + 1;
        const lock = failures >= SIGN_IN_MAX_FAILURES;
        await db.prepare('UPDATE auth_users SET failed_sign_ins = ?, locked_until = ? WHERE id = ?')
          .bind(lock ? 0 : failures, lock ? nowIso(now() + SIGN_IN_LOCK_MIN * 60_000) : null, u.id).run();
      }
      if (!u || !ok) throw new AuthError('invalid_credentials', 'Invalid login credentials', 400);
      if (u.failed_sign_ins || u.locked_until) await db.prepare('UPDATE auth_users SET failed_sign_ins = 0, locked_until = NULL WHERE id = ?').bind(u.id).run();
      if (!u.email_confirmed_at) throw new AuthError('email_not_confirmed', 'Email not confirmed', 400);
      if (u.banned_until && u.banned_until > nowIso(now())) throw new AuthError('user_banned', 'This account is blocked. Contact TrackOja support.', 403);
      await markSignedIn(u);
      return issueSession(u, userAgent);
    },

    async refresh(body: { refresh_token?: string }) {
      const token = String(body.refresh_token ?? '');
      const s = await db.prepare('SELECT * FROM auth_sessions WHERE refresh_hash = ?').bind(await sha256(token)).first<{ id: string; user_id: string; expires_at: string; revoked_at: string | null; aal?: string | null }>();
      if (!s || s.revoked_at || s.expires_at <= nowIso(now())) throw new AuthError('refresh_token_not_found', 'You were signed out. Sign in again to continue.', 401);
      const u = await userById(s.user_id);
      if (!u || (u.banned_until && u.banned_until > nowIso(now()))) throw new AuthError('refresh_token_not_found', 'You were signed out. Sign in again to continue.', 401);
      const next = randomToken();
      // rotate: the old refresh token stops working
      const r = await db.prepare('UPDATE auth_sessions SET refresh_hash = ?, refreshed_at = ? WHERE id = ? AND refresh_hash = ?').bind(await sha256(next), nowIso(now()), s.id, await sha256(token)).run();
      if ((r.meta?.changes ?? 1) === 0) throw new AuthError('refresh_token_not_found', 'You were signed out. Sign in again to continue.', 401);
      return sessionFor(u, s.id, next, s.aal === 'aal2' ? 'aal2' : 'aal1');
    },

    /** The signed-in user from an access token, or null. Also checks the session wasn't signed out. */
    async userFromToken(accessToken: string | null | undefined): Promise<{ user: PublicUser; claims: AccessClaims } | null> {
      if (!accessToken) return null;
      const claims = await verifyJwt(accessToken, deps.jwtSecret, Math.floor(now() / 1000));
      if (!claims) return null;
      // a session checked in the last few seconds is still good (saves a trip on most clicks)
      const key = `${claims.sid}:${claims.sub}`;
      const hit = SESSION_CACHE.get(key);
      if (hit && hit.until > now()) return { user: hit.user, claims };
      // the session and the person in one trip to the database (this runs on every request)
      const u = await db.prepare(`SELECT u.*, s.revoked_at AS session_revoked_at FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
        WHERE s.id = ? AND s.user_id = ?`).bind(claims.sid, claims.sub).first<UserRow & { session_revoked_at: string | null }>();
      if (!u || u.session_revoked_at) { SESSION_CACHE.delete(key); return null; }
      if (u.banned_until && u.banned_until > nowIso(now())) { SESSION_CACHE.delete(key); return null; }
      const user = publicUser(u);
      if (SESSION_CACHE.size >= SESSION_CACHE_MAX) SESSION_CACHE.delete(SESSION_CACHE.keys().next().value as string);
      SESSION_CACHE.set(key, { user, until: now() + SESSION_CACHE_MS });
      return { user, claims };
    },

    // ---- Two-step sign-in: an authenticator app code (shaped like Supabase's auth.mfa)

    /** This person's authenticator apps (never the secret) */
    async listFactors(claims: AccessClaims) {
      const { results } = await db.prepare('SELECT id, friendly_name, status, created_at, updated_at FROM auth_factors WHERE user_id = ? ORDER BY created_at').bind(claims.sub).all<Row>();
      const all = results.map((f) => ({ id: f.id, friendly_name: f.friendly_name, factor_type: 'totp', status: f.status, created_at: f.created_at, updated_at: f.updated_at }));
      return { all, totp: all.filter((f) => f.status === 'verified') };
    },

    /** Start adding an authenticator app: the secret to scan, shown once */
    async enrollTotp(claims: AccessClaims, body: { friendly_name?: string }) {
      const verified = await db.prepare("SELECT 1 AS ok FROM auth_factors WHERE user_id = ? AND status = 'verified'").bind(claims.sub).first();
      // adding a second app needs the first one's code
      if (verified && claims.aal !== 'aal2') throw new AuthError('insufficient_aal', 'Enter a code from your authenticator app first.', 403);
      await db.prepare("DELETE FROM auth_factors WHERE user_id = ? AND status = 'unverified'").bind(claims.sub).run();
      const id = uuid();
      const secret = totpSecret();
      const name = String(body.friendly_name ?? '').slice(0, 100) || 'Authenticator app';
      await db.prepare('INSERT INTO auth_factors (id, user_id, friendly_name, secret, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, claims.sub, name, secret, nowIso(now()), nowIso(now())).run();
      const uri = `otpauth://totp/${encodeURIComponent(`TrackOja:${claims.email}`)}?secret=${secret}&issuer=TrackOja&algorithm=SHA1&digits=6&period=30`;
      return { id, type: 'totp', friendly_name: name, totp: { secret, uri } };
    },

    /** Remove an authenticator app. A confirmed one can only go from a two-step session. */
    async unenrollFactor(claims: AccessClaims, body: { factor_id?: string }) {
      const f = await db.prepare('SELECT status FROM auth_factors WHERE id = ? AND user_id = ?').bind(String(body.factor_id ?? ''), claims.sub).first<{ status: string }>();
      if (!f) throw new AuthError('mfa_factor_not_found', 'That authenticator app isn’t set up any more.', 404);
      if (f.status === 'verified' && claims.aal !== 'aal2') throw new AuthError('insufficient_aal', 'Enter a code from your authenticator app first.', 403);
      await db.prepare('DELETE FROM auth_factors WHERE id = ?').bind(String(body.factor_id)).run();
      return { id: body.factor_id };
    },

    /** Check a code. Right: the app is confirmed and this session becomes two-step (a new access token). */
    async verifyFactor(claims: AccessClaims, body: { factor_id?: string; code?: string }) {
      const f = await db.prepare('SELECT * FROM auth_factors WHERE id = ? AND user_id = ?').bind(String(body.factor_id ?? ''), claims.sub)
        .first<{ id: string; secret: string; status: string; last_used_step: number | null; failed_attempts: number; locked_until: string | null }>();
      if (!f) throw new AuthError('mfa_factor_not_found', 'That authenticator app isn’t set up any more.', 404);
      if (f.locked_until && f.locked_until > nowIso(now())) throw new AuthError('over_request_rate_limit', `Too many wrong codes. Wait ${FACTOR_LOCK_MIN} minutes, then try again.`, 429);
      const step = await verifyTotp(f.secret, String(body.code ?? ''), now(), f.last_used_step);
      if (step == null) {
        const failures = f.failed_attempts + 1;
        const lock = failures >= FACTOR_MAX_FAILURES;
        await db.prepare('UPDATE auth_factors SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?')
          .bind(lock ? 0 : failures, lock ? nowIso(now() + FACTOR_LOCK_MIN * 60_000) : null, nowIso(now()), f.id).run();
        throw new AuthError('mfa_verification_failed', 'That code didn’t match. Codes change every 30 seconds, so use the one showing now.', 422);
      }
      const t = nowIso(now());
      await db.batch([
        db.prepare("UPDATE auth_factors SET status = 'verified', last_used_step = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?").bind(step, t, f.id),
        db.prepare("UPDATE auth_sessions SET aal = 'aal2' WHERE id = ?").bind(claims.sid),
      ]);
      const u = (await userById(claims.sub))!;
      const iat = Math.floor(now() / 1000);
      const next: AccessClaims = { ...claims, iat, exp: iat + ACCESS_TTL_SEC, aal: 'aal2' };
      return { access_token: await signJwt(next, deps.jwtSecret), token_type: 'bearer' as const, expires_in: ACCESS_TTL_SEC, expires_at: next.exp, user: publicUser(u) };
    },

    async signOut(claims: AccessClaims) {
      forgetSessions((key) => key.startsWith(`${claims.sid}:`));
      await db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ?').bind(nowIso(now()), claims.sid).run();
    },

    /** Change the password (signed in, e.g. after a recovery code). Other sessions are signed out. */
    async updatePassword(claims: AccessClaims, body: { password?: string }) {
      const password = checkPassword(body.password);
      const t = nowIso(now());
      await db.batch([
        db.prepare('UPDATE auth_users SET password_hash = ?, updated_at = ?, failed_sign_ins = 0, locked_until = NULL WHERE id = ?').bind(await hashPassword(password), t, claims.sub),
        db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL').bind(t, claims.sub, claims.sid),
      ]);
      forgetUserSessions(claims.sub, claims.sid);
      return { user: publicUser((await userById(claims.sub))!) };
    },

    async verifyOtp(body: { email?: string; token?: string; type?: string }, userAgent?: string | null) {
      const email = normEmail(body.email);
      const type = body.type === 'recovery' ? 'recovery' : body.type === 'signup' || body.type === 'email' ? 'signup' : null;
      if (!type) throw new AuthError('validation_failed', 'Unknown code type.', 422);
      await useCode(email, type, String(body.token ?? ''));
      const u = await userByEmail(email);
      if (!u) throw new AuthError('otp_expired', 'That code has expired or is wrong. Ask for a new one.', 400);
      if (!u.email_confirmed_at) {
        const t = nowIso(now());
        // a recovery code also proves the email is theirs
        await db.batch([
          db.prepare('UPDATE auth_users SET email_confirmed_at = ?, updated_at = ? WHERE id = ?').bind(t, t, u.id),
          db.prepare('UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL').bind(t, u.id),
        ]);
        u.email_confirmed_at = t;
      }
      await markSignedIn(u);
      const session = await issueSession(u, userAgent);
      return { user: session.user, session };
    },

    async resend(body: { email?: string; type?: string }) {
      const email = normEmail(body.email);
      const u = await userByEmail(email);
      // say nothing about whether the account exists
      if (u && !u.email_confirmed_at) await sendCode(email, 'signup');
      return {};
    },

    async recover(body: { email?: string }) {
      const email = normEmail(body.email);
      if (!validEmail(email)) throw new AuthError('validation_failed', 'Enter a valid email address.', 422);
      const u = await userByEmail(email);
      if (u) await sendCode(email, 'recovery');
      return {};
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;
