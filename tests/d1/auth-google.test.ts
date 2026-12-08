// Continue with Google on Cloudflare: off to Google with PKCE, back with a
// one-time code, swapped for a session. Google itself is faked.
import { describe, expect, it } from 'vitest';
import { testD1 } from './d1-shim';
import { createAuth, HANDOFF_SEC } from '../../workers/api/src/auth/service';
import { handleAuth } from '../../workers/api/src/auth/routes';

const CB = 'https://api.trackoja.cv/auth/v1/callback';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

function setup(claims: Record<string, unknown> = {}, keys: { clientId?: string; clientSecret?: string } = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'GOCSPX-test' }) {
  const db = testD1();
  let t = Date.parse('2026-12-08T10:00:00Z');
  const calls: { body: URLSearchParams }[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    const body = new URLSearchParams(String(init.body));
    calls.push({ body });
    const id = { iss: 'https://accounts.google.com', aud: 'cid.apps.googleusercontent.com', email: 'Ada@Gmail.com', email_verified: true, given_name: 'Ada', family_name: 'Obi', exp: Math.floor(t / 1000) + 3600, ...claims };
    return new Response(JSON.stringify({ id_token: `${b64({ alg: 'RS256' })}.${b64(id)}.sig` }), { status: 200 });
  }) as typeof fetch;
  const auth = createAuth({ db, jwtSecret: 'test-secret-test-secret-test-secret', codePepper: 'p', mail: async () => {}, now: () => t, google: () => keys, appUrl: 'https://trackoja.cv', fetcher });
  /** Start, come back from Google, and return where the app is sent */
  const roundTrip = async (redirectTo = 'https://www.trackoja.cv/auth/callback') => {
    const to = new URL(await auth.googleStart({ redirectTo, callbackUrl: CB }));
    return { to, back: await auth.googleFinish({ code: 'google-code', state: to.searchParams.get('state'), callbackUrl: CB }) };
  };
  return { db, auth, calls, roundTrip, tick: (ms: number) => { t += ms; } };
}

describe('Continue with Google', () => {
  it('sends the browser to Google with PKCE and a state, then creates the account and signs in', async () => {
    const s = setup();
    const { to, back } = await s.roundTrip();
    expect(to.origin + to.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(to.searchParams.get('client_id')).toBe('cid.apps.googleusercontent.com');
    expect(to.searchParams.get('redirect_uri')).toBe(CB);
    expect(to.searchParams.get('code_challenge_method')).toBe('S256');
    expect(to.searchParams.get('scope')).toBe('openid email profile');
    expect(s.calls[0].body.get('code_verifier')).toBeTruthy();
    expect(s.calls[0].body.get('client_secret')).toBe('GOCSPX-test');

    expect(back).toMatch(/^https:\/\/www\.trackoja\.cv\/auth\/callback\?code=/);
    const session = await s.auth.googleSession({ code: new URL(back).searchParams.get('code')! });
    expect(session.user.email).toBe('ada@gmail.com');
    expect(session.user.email_confirmed_at).toBeTruthy();
    expect(session.user.app_metadata).toEqual({ provider: 'google' });
    const profile = s.db.raw.prepare('SELECT first_name, last_name, email_verified_at FROM users WHERE id = ?').get(session.user.id) as Record<string, string>;
    expect(profile).toMatchObject({ first_name: 'Ada', last_name: 'Obi' });
    expect(profile.email_verified_at).toBeTruthy();
    // the one-time code works once
    await expect(s.auth.googleSession({ code: new URL(back).searchParams.get('code')! })).rejects.toThrow(/expired/);
  });

  it('signs an existing account in, and an unconfirmed one loses the password nobody proved', async () => {
    const s = setup();
    await s.auth.signUp({ email: 'ada@gmail.com', password: 'someone else set this' });
    const { back } = await s.roundTrip();
    const session = await s.auth.googleSession({ code: new URL(back).searchParams.get('code')! });
    expect(s.db.raw.prepare('SELECT count(*) AS n FROM auth_users').get()).toEqual({ n: 1 });
    expect((s.db.raw.prepare('SELECT password_hash FROM auth_users WHERE id = ?').get(session.user.id) as { password_hash: string | null }).password_hash).toBeNull();
    await expect(s.auth.signInWithPassword({ email: 'ada@gmail.com', password: 'someone else set this' })).rejects.toThrow();
  });

  it('only returns to the app, and turns away bad states, wrong audiences and unverified emails', async () => {
    const s = setup();
    const { back } = await s.roundTrip('https://evil.example/auth/callback');
    expect(back).toMatch(/^https:\/\/trackoja\.cv\/auth\/callback\?code=/);
    expect(await s.auth.googleFinish({ code: 'x', state: 'made-up', callbackUrl: CB })).toMatch(/#error=bad_oauth_state/);

    expect((await setup({ aud: 'someone-else' }).roundTrip()).back).toMatch(/#error=google_failed/);
    expect((await setup({ email_verified: false }).roundTrip()).back).toMatch(/#error=email_not_verified/);
    expect((await setup({ iss: 'https://evil.example' }).roundTrip()).back).toMatch(/#error=google_failed/);
  });

  it('a state is used once and expires; the code expires too', async () => {
    const s = setup();
    const to = new URL(await s.auth.googleStart({ redirectTo: null, callbackUrl: CB }));
    s.tick(11 * 60_000);
    expect(await s.auth.googleFinish({ code: 'c', state: to.searchParams.get('state'), callbackUrl: CB })).toMatch(/#error=bad_oauth_state/);
    const { back } = await s.roundTrip();
    s.tick((HANDOFF_SEC + 1) * 1000);
    await expect(s.auth.googleSession({ code: new URL(back).searchParams.get('code')! })).rejects.toThrow(/expired/);
  });

  it('says so when the keys are not saved, and the routes redirect', async () => {
    const off = setup({}, {});
    expect(await off.auth.googleStart({ redirectTo: 'https://trackoja.cv/auth/callback', callbackUrl: CB })).toMatch(/#error=provider_disabled/);
    const s = setup();
    const res = await handleAuth(new Request('https://api.trackoja.cv/auth/v1/authorize?provider=google&redirect_to=https%3A%2F%2Ftrackoja.cv%2Fauth%2Fcallback'), 'authorize', s.auth);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toMatch(/^https:\/\/accounts\.google\.com\//);
    const cancelled = await handleAuth(new Request(`https://api.trackoja.cv/auth/v1/callback?error=access_denied&state=${new URL(res.headers.get('Location')!).searchParams.get('state')}`), 'callback', s.auth);
    expect(cancelled.headers.get('Location')).toMatch(/^https:\/\/trackoja\.cv\/auth\/callback#error=access_denied/);
  });
});
