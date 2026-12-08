// Sign-in on Cloudflare D1: email + password, email codes (Brevo), tokens
import { describe, expect, it } from 'vitest';
import { testD1 } from './d1-shim';
import { createAuth, CODE_MAX_ATTEMPTS, CODES_PER_HOUR, SIGN_IN_MAX_FAILURES, SIGN_IN_LOCK_MIN } from '../../workers/api/src/auth/service';
import { handleAuth } from '../../workers/api/src/auth/routes';
import { brevoMailer, type Mail } from '../../workers/api/src/auth/brevo';
import { hashPassword, verifyPassword } from '../../workers/api/src/auth/crypto';

function setup() {
  const db = testD1();
  const sent: Mail[] = [];
  let t = Date.parse('2026-12-06T10:00:00Z');
  const auth = createAuth({ db, jwtSecret: 'test-secret-test-secret-test-secret', codePepper: 'pepper', mail: async (m) => { sent.push(m); }, now: () => t });
  const code = () => sent.at(-1)!.text.match(/\b(\d{6})\b/)![1];
  return { db, auth, sent, code, tick: (ms: number) => { t += ms; } };
}

async function confirmedUser(s: ReturnType<typeof setup>, email = 'ada@shop.ng', password = 'correct horse') {
  await s.auth.signUp({ email, password, data: { first_name: 'Ada', last_name: 'Obi' } });
  await s.auth.verifyOtp({ email, token: s.code(), type: 'signup' });
  return { email, password };
}

describe('passwords', () => {
  it('are hashed with a salt and checked', async () => {
    const h = await hashPassword('correct horse');
    expect(h).toMatch(/^pbkdf2\$100000\$/);
    expect(h).not.toBe(await hashPassword('correct horse'));
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });
});

describe('sign up and confirm', () => {
  it('creates the account and the app profile, and emails a code', async () => {
    const s = setup();
    const r = await s.auth.signUp({ email: ' Ada@Shop.ng ', password: 'correct horse', data: { first_name: 'Ada', last_name: 'Obi' } });
    expect(r.session).toBeNull();
    expect(r.user.email).toBe('ada@shop.ng');
    const profile = s.db.raw.prepare('select first_name, status from users where id = ?').get(r.user.id) as { first_name: string; status: string };
    expect(profile).toMatchObject({ first_name: 'Ada', status: 'active' });
    expect(s.sent[0].to).toBe('ada@shop.ng');
    expect(s.sent[0].subject).toMatch(/^\d{6} is your TrackOja code$/);
  });

  it("can't sign in until the email is confirmed; the code confirms and signs in", async () => {
    const s = setup();
    await s.auth.signUp({ email: 'ada@shop.ng', password: 'correct horse' });
    await expect(s.auth.signInWithPassword({ email: 'ada@shop.ng', password: 'correct horse' })).rejects.toThrow(/Email not confirmed/);
    const v = await s.auth.verifyOtp({ email: 'ada@shop.ng', token: s.code(), type: 'signup' });
    expect(v.session.access_token.split('.')).toHaveLength(3);
    expect(v.user.email_confirmed_at).toBeTruthy();
    const session = await s.auth.signInWithPassword({ email: 'ADA@shop.ng', password: 'correct horse' });
    expect(session.user.email).toBe('ada@shop.ng');
  });

  it('rejects short passwords, bad emails and a second account', async () => {
    const s = setup();
    await expect(s.auth.signUp({ email: 'ada@shop.ng', password: 'short' })).rejects.toThrow(/at least 8/);
    await expect(s.auth.signUp({ email: 'not-an-email', password: 'correct horse' })).rejects.toThrow(/valid email/);
    await confirmedUser(s);
    await expect(s.auth.signUp({ email: 'ada@shop.ng', password: 'another one' })).rejects.toThrow(/already exists/);
  });
});

describe('codes', () => {
  it('expire after 10 minutes', async () => {
    const s = setup();
    await s.auth.signUp({ email: 'ada@shop.ng', password: 'correct horse' });
    const c = s.code();
    s.tick(10 * 60_000 + 1);
    await expect(s.auth.verifyOtp({ email: 'ada@shop.ng', token: c, type: 'signup' })).rejects.toThrow(/expired or is wrong/);
  });

  it(`stop working after ${CODE_MAX_ATTEMPTS} wrong tries`, async () => {
    const s = setup();
    await s.auth.signUp({ email: 'ada@shop.ng', password: 'correct horse' });
    const c = s.code();
    const wrong = c === '000000' ? '111111' : '000000';
    for (let i = 0; i < CODE_MAX_ATTEMPTS; i++) await expect(s.auth.verifyOtp({ email: 'ada@shop.ng', token: wrong, type: 'signup' })).rejects.toThrow();
    await expect(s.auth.verifyOtp({ email: 'ada@shop.ng', token: c, type: 'signup' })).rejects.toThrow(/expired or is wrong/);
  });

  it('only the newest code works, and each works once', async () => {
    const s = setup();
    await s.auth.signUp({ email: 'ada@shop.ng', password: 'correct horse' });
    const first = s.code();
    await s.auth.resend({ email: 'ada@shop.ng', type: 'signup' });
    const second = s.code();
    if (first !== second) await expect(s.auth.verifyOtp({ email: 'ada@shop.ng', token: first, type: 'signup' })).rejects.toThrow();
    await s.auth.verifyOtp({ email: 'ada@shop.ng', token: second, type: 'signup' });
    await expect(s.auth.verifyOtp({ email: 'ada@shop.ng', token: second, type: 'signup' })).rejects.toThrow();
  });

  it(`at most ${CODES_PER_HOUR} emails an hour per address`, async () => {
    const s = setup();
    await s.auth.signUp({ email: 'ada@shop.ng', password: 'correct horse' });
    for (let i = 1; i < CODES_PER_HOUR; i++) await s.auth.resend({ email: 'ada@shop.ng' });
    await expect(s.auth.resend({ email: 'ada@shop.ng' })).rejects.toThrow(/Too many codes/);
    s.tick(3_600_001);
    await expect(s.auth.resend({ email: 'ada@shop.ng' })).resolves.toEqual({});
  });
});

describe('forgot password', () => {
  it('a recovery code signs in, then the new password replaces the old and other sessions end', async () => {
    const s = setup();
    const { email } = await confirmedUser(s);
    const phone = await s.auth.signInWithPassword({ email, password: 'correct horse' });
    await s.auth.recover({ email });
    expect(s.sent.at(-1)!.subject).toMatch(/password reset code/);
    const r = await s.auth.verifyOtp({ email, token: s.code(), type: 'recovery' });
    const me = await s.auth.userFromToken(r.session.access_token);
    await s.auth.updatePassword(me!.claims, { password: 'new password 1' });
    await expect(s.auth.signInWithPassword({ email, password: 'correct horse' })).rejects.toThrow(/Invalid login/);
    await expect(s.auth.signInWithPassword({ email, password: 'new password 1' })).resolves.toBeTruthy();
    expect(await s.auth.userFromToken(phone.access_token)).toBeNull();
  });

  it("says nothing about addresses that don't have an account", async () => {
    const s = setup();
    await expect(s.auth.recover({ email: 'nobody@shop.ng' })).resolves.toEqual({});
    expect(s.sent).toHaveLength(0);
  });
});

describe('password guessing', () => {
  it('locks sign-in for a while after too many wrong passwords, even with the right one', async () => {
    const s = setup();
    const { email, password } = await confirmedUser(s);
    for (let i = 0; i < SIGN_IN_MAX_FAILURES; i++) {
      await expect(s.auth.signInWithPassword({ email, password: 'wrong guess' })).rejects.toMatchObject({ code: 'invalid_credentials' });
    }
    await expect(s.auth.signInWithPassword({ email, password })).rejects.toMatchObject({ status: 429 });
    s.tick(SIGN_IN_LOCK_MIN * 60_000 + 1000);
    await expect(s.auth.signInWithPassword({ email, password })).resolves.toHaveProperty('access_token');
  });

  it('a right password resets the count', async () => {
    const s = setup();
    const { email, password } = await confirmedUser(s);
    for (let i = 0; i < SIGN_IN_MAX_FAILURES - 1; i++) await s.auth.signInWithPassword({ email, password: 'nope' }).catch(() => undefined);
    await s.auth.signInWithPassword({ email, password });
    await s.auth.signInWithPassword({ email, password: 'nope' }).catch(() => undefined);
    await expect(s.auth.signInWithPassword({ email, password })).resolves.toHaveProperty('access_token');
  });
});

describe('sessions', () => {
  it('a wrong password and an unknown email get the same answer', async () => {
    const s = setup();
    await confirmedUser(s);
    await expect(s.auth.signInWithPassword({ email: 'ada@shop.ng', password: 'nope nope' })).rejects.toThrow('Invalid login credentials');
    await expect(s.auth.signInWithPassword({ email: 'who@shop.ng', password: 'nope nope' })).rejects.toThrow('Invalid login credentials');
  });

  it('access tokens expire in an hour; the refresh token rotates', async () => {
    const s = setup();
    const { email, password } = await confirmedUser(s);
    const a = await s.auth.signInWithPassword({ email, password });
    s.tick(3_600_001);
    expect(await s.auth.userFromToken(a.access_token)).toBeNull();
    const b = await s.auth.refresh({ refresh_token: a.refresh_token });
    expect((await s.auth.userFromToken(b.access_token))?.user.email).toBe(email);
    await expect(s.auth.refresh({ refresh_token: a.refresh_token })).rejects.toThrow(/signed out/);
  });

  it('a session checked in the last 20 seconds is not looked up again; a revoke elsewhere counts after that', async () => {
    const s = setup();
    const { email, password } = await confirmedUser(s);
    const a = await s.auth.signInWithPassword({ email, password });
    expect((await s.auth.userFromToken(a.access_token))?.user.email).toBe(email);
    // signed out from another server instance: this one still has it for a few seconds
    s.db.raw.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = (SELECT id FROM auth_users WHERE email = ?)').run('2026-12-06T10:00:00Z', email);
    expect(await s.auth.userFromToken(a.access_token)).not.toBeNull();
    s.tick(20_001);
    expect(await s.auth.userFromToken(a.access_token)).toBeNull();
  });

  it('signing out ends the session at once', async () => {
    const s = setup();
    const { email, password } = await confirmedUser(s);
    const a = await s.auth.signInWithPassword({ email, password });
    await s.auth.signOut((await s.auth.userFromToken(a.access_token))!.claims);
    expect(await s.auth.userFromToken(a.access_token)).toBeNull();
    await expect(s.auth.refresh({ refresh_token: a.refresh_token })).rejects.toThrow();
  });

  it('a token signed with another secret is refused', async () => {
    const s = setup();
    const { email, password } = await confirmedUser(s);
    const a = await s.auth.signInWithPassword({ email, password });
    const [h, b] = a.access_token.split('.');
    expect(await s.auth.userFromToken(`${h}.${b}.forged`)).toBeNull();
  });

  it('signing in leaves a LOGIN audit row once the user has a business', async () => {
    const s = setup();
    const { email, password } = await confirmedUser(s);
    const id = (s.db.raw.prepare('select id from users where email = ?').get(email) as { id: string }).id;
    s.db.raw.prepare("insert into organizations (id, name, slug, owner_id) values ('o1', 'Ada Shop', 'ada-shop', ?)").run(id);
    s.db.raw.prepare("update users set current_org_id = 'o1' where id = ?").run(id);
    await s.auth.signInWithPassword({ email, password });
    expect(s.db.raw.prepare("select count(*) n from audit_logs where action = 'LOGIN' and actor_id = ?").get(id)).toEqual({ n: 1 });
  });
});

describe('HTTP routes', () => {
  it('speak the Supabase shapes the app expects', async () => {
    const s = setup();
    const call = (method: string, path: string, body?: unknown, token?: string) => handleAuth(new Request(`https://api.trackoja.cv/auth/v1/${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
    }), path.split('?')[0], s.auth);
    expect((await call('POST', 'signup', { email: 'ada@shop.ng', password: 'correct horse' })).status).toBe(200);
    const bad = await call('POST', 'token?grant_type=password', { email: 'ada@shop.ng', password: 'correct horse' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error_code: 'email_not_confirmed', message: 'Email not confirmed' });
    await call('POST', 'verify', { email: 'ada@shop.ng', token: s.code(), type: 'signup' });
    const ok = await (await call('POST', 'token?grant_type=password', { email: 'ada@shop.ng', password: 'correct horse' })).json();
    expect(ok).toMatchObject({ token_type: 'bearer', expires_in: 3600, user: { email: 'ada@shop.ng' } });
    expect((await (await call('GET', 'user', undefined, ok.access_token)).json()).email).toBe('ada@shop.ng');
    expect((await call('POST', 'logout', undefined, ok.access_token)).status).toBe(204);
    expect((await call('GET', 'user', undefined, ok.access_token)).status).toBe(401);
  });
});

describe('Brevo', () => {
  it('sends with the API key and the TrackOja sender', async () => {
    let req: { url: string; init: RequestInit } | null = null;
    const send = brevoMailer('xkeysib-test', 'no-reply@trackoja.cv', (async (url: string, init: RequestInit) => { req = { url, init }; return new Response('{}', { status: 201 }); }) as unknown as typeof fetch);
    await send({ to: 'ada@shop.ng', subject: 's', text: 't', html: 'h' });
    expect(req!.url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((req!.init.headers as Record<string, string>)['api-key']).toBe('xkeysib-test');
    expect(JSON.parse(String(req!.init.body))).toMatchObject({ sender: { email: 'no-reply@trackoja.cv', name: 'TrackOja' }, to: [{ email: 'ada@shop.ng' }] });
  });

  it('says plainly when email is not set up', async () => {
    await expect(brevoMailer(undefined, undefined)({ to: 'a@b.c', subject: '', text: '', html: '' })).rejects.toThrow(/not set up/);
  });
});

describe('moved over from Supabase', () => {
  it('a person with no password yet is emailed a code instead of being told the password is wrong', async () => {
    const s = setup();
    s.db.raw.prepare("INSERT INTO auth_users (id, email, email_confirmed_at) VALUES ('u_moved', 'moved@shop.ng', '2026-01-01T00:00:00.000Z')").run();
    await expect(s.auth.signInWithPassword({ email: 'moved@shop.ng', password: 'anything at all' })).rejects.toMatchObject({ code: 'password_reset_required' });
    expect(s.sent.at(-1)!.to).toBe('moved@shop.ng');
    const r = await s.auth.verifyOtp({ email: 'moved@shop.ng', token: s.code(), type: 'recovery' });
    await s.auth.updatePassword((await s.auth.userFromToken(r.session.access_token))!.claims, { password: 'new password 1' });
    await expect(s.auth.signInWithPassword({ email: 'moved@shop.ng', password: 'new password 1' })).resolves.toHaveProperty('access_token');
  });
});
