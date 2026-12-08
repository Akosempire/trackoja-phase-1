// Two-step sign-in on Cloudflare: an authenticator app code makes the session
// 'aal2', and platform admin rights only count in such a session.
import { describe, expect, it } from 'vitest';
import { testD1 } from './d1-shim';
import { createAuth, FACTOR_MAX_FAILURES } from '../../workers/api/src/auth/service';
import { handleAuth } from '../../workers/api/src/auth/routes';
import { handleData } from '../../workers/api/src/data/routes';
import { totpCode, verifyTotp, base32Encode, jwtPayload, type AccessClaims } from '../../workers/api/src/auth/crypto';

describe('authenticator codes (RFC 6238)', () => {
  const secret = base32Encode(new TextEncoder().encode('12345678901234567890'));
  it('match the published test values', async () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(await totpCode(secret, Math.floor(59 / 30))).toBe('287082');
    expect(await totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804');
  });
  it('allow one step of clock drift, and never the same code twice', async () => {
    const now = 1111111109_000;
    const step = Math.floor(now / 30_000);
    expect(await verifyTotp(secret, await totpCode(secret, step - 1), now)).toBe(step - 1);
    expect(await verifyTotp(secret, await totpCode(secret, step - 2), now)).toBeNull();
    expect(await verifyTotp(secret, await totpCode(secret, step), now, step)).toBeNull();
    expect(await verifyTotp(secret, 'abcdef', now)).toBeNull();
  });
});

function setup() {
  const db = testD1();
  const sent: string[] = [];
  let t = Date.parse('2026-12-08T10:00:00Z');
  const auth = createAuth({ db, jwtSecret: 'test-secret-test-secret-test-secret', codePepper: 'p', mail: async (m) => { sent.push(m.text); }, now: () => t });
  const signIn = async (email = 'owner@trackoja.cv') => {
    await auth.signUp({ email, password: 'correct horse' });
    const code = sent.at(-1)!.match(/\b(\d{6})\b/)![1];
    return (await auth.verifyOtp({ email, token: code, type: 'signup' })).session;
  };
  const claims = (token: string) => jwtPayload(token) as unknown as AccessClaims;
  return { db, auth, signIn, claims, now: () => t, tick: (ms: number) => { t += ms; } };
}

describe('two-step sign-in', () => {
  it('adds an authenticator app; the right code makes the session two-step, and refresh keeps it', async () => {
    const s = setup();
    const session = await s.signIn();
    expect(s.claims(session.access_token).aal).toBe('aal1');
    const added = await s.auth.enrollTotp(s.claims(session.access_token), { friendly_name: 'Phone' });
    expect(added.totp.uri).toMatch(/^otpauth:\/\/totp\/TrackOja%3Aowner%40trackoja\.cv\?secret=[A-Z2-7]{32}&issuer=TrackOja/);
    expect((await s.auth.listFactors(s.claims(session.access_token))).all).toMatchObject([{ status: 'unverified' }]);

    await expect(s.auth.verifyFactor(s.claims(session.access_token), { factor_id: added.id, code: '000000' })).rejects.toThrow(/didn’t match/);
    const code = await totpCode(added.totp.secret, Math.floor(s.now() / 30_000));
    const upgraded = await s.auth.verifyFactor(s.claims(session.access_token), { factor_id: added.id, code });
    expect(s.claims(upgraded.access_token).aal).toBe('aal2');
    expect((await s.auth.listFactors(s.claims(upgraded.access_token))).totp).toHaveLength(1);
    // the same code can't be used again
    await expect(s.auth.verifyFactor(s.claims(upgraded.access_token), { factor_id: added.id, code })).rejects.toThrow(/didn’t match/);

    const refreshed = await s.auth.refresh({ refresh_token: session.refresh_token });
    expect(s.claims(refreshed.access_token).aal).toBe('aal2');
    // a new sign-in starts at one step again
    const again = await s.auth.signInWithPassword({ email: 'owner@trackoja.cv', password: 'correct horse' });
    expect(s.claims(again.access_token).aal).toBe('aal1');
    // and can't add or remove apps without a code first
    await expect(s.auth.enrollTotp(s.claims(again.access_token), {})).rejects.toThrow(/authenticator app first/);
    await expect(s.auth.unenrollFactor(s.claims(again.access_token), { factor_id: added.id })).rejects.toThrow(/authenticator app first/);
  });

  it('pauses after too many wrong codes', async () => {
    const s = setup();
    const session = await s.signIn();
    const added = await s.auth.enrollTotp(s.claims(session.access_token), {});
    for (let i = 0; i < FACTOR_MAX_FAILURES; i++) await expect(s.auth.verifyFactor(s.claims(session.access_token), { factor_id: added.id, code: '000000' })).rejects.toThrow(/didn’t match/);
    const code = await totpCode(added.totp.secret, Math.floor(s.now() / 30_000));
    await expect(s.auth.verifyFactor(s.claims(session.access_token), { factor_id: added.id, code })).rejects.toThrow(/Too many wrong codes/);
    s.tick(16 * 60_000);
    const fresh = await totpCode(added.totp.secret, Math.floor(s.now() / 30_000));
    expect(s.claims((await s.auth.verifyFactor(s.claims(session.access_token), { factor_id: added.id, code: fresh })).access_token).aal).toBe('aal2');
  });

  it('platform admin rights only count in a two-step session', async () => {
    const s = setup();
    const session = await s.signIn();
    const uid = session.user.id;
    s.db.raw.prepare("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'super_admin', 'active')").run(uid);
    s.db.raw.prepare('UPDATE users SET is_platform_admin = 1, is_platform_super_admin = 1 WHERE id = ?').run(uid);
    const call = async (token: string) => {
      const res = await handleData(new Request('https://api.trackoja.cv/rest/v1/rpc/get_my_platform_permissions', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' }), 'rpc/get_my_platform_permissions', s.db, s.auth);
      return (await res.json() as { data: unknown }).data;
    };
    expect(await call(session.access_token)).toMatchObject([{ is_platform_admin: false }]);

    const added = await s.auth.enrollTotp(s.claims(session.access_token), {});
    const upgraded = await s.auth.verifyFactor(s.claims(session.access_token), { factor_id: added.id, code: await totpCode(added.totp.secret, Math.floor(s.now() / 30_000)) });
    expect(await call(upgraded.access_token)).toMatchObject([{ is_platform_admin: true, is_super_admin: true }]);
  });

  it('has routes shaped for the app', async () => {
    const s = setup();
    const session = await s.signIn();
    const req = (method: string, path: string, body?: unknown) => handleAuth(new Request(`https://api.trackoja.cv/auth/v1/${path}`, { method, headers: { Authorization: `Bearer ${session.access_token}` }, body: body ? JSON.stringify(body) : undefined }), path.split('?')[0], s.auth);
    const added = await (await req('POST', 'factors', { factor_type: 'totp', friendly_name: 'Phone' })).json() as { id: string };
    expect(((await (await req('GET', 'factors')).json()) as { all: unknown[] }).all).toHaveLength(1);
    expect((await req('POST', 'mfaverify', { factor_id: added.id, code: '000000' })).status).toBe(422);
    expect((await req('DELETE', `factors?id=${added.id}`)).status).toBe(200);
    expect(((await (await req('GET', 'factors')).json()) as { all: unknown[] }).all).toHaveLength(0);
  });
});
