// The app's Cloudflare client against the Worker's handlers, end to end
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { testD1 } from './d1-shim';
import { createAuth } from '../../workers/api/src/auth/service';
import { handleAuth } from '../../workers/api/src/auth/routes';
import { handleData } from '../../workers/api/src/data/routes';
import { registerRpcs } from '../../workers/api/src/data/rpc';
import { createD1Client } from '../../src/config/d1Client';

function world() {
  const db = testD1();
  const mail: string[] = [];
  const auth = createAuth({ db, jwtSecret: 'x'.repeat(40), codePepper: 'p', mail: async (m) => { mail.push(m.text); } });
  const fetcher = (async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    const path = new URL(url).pathname;
    const a = path.match(/^\/auth\/v1\/([a-z]+)/);
    if (a) return handleAuth(req, a[1], auth);
    const d = path.match(/^\/rest\/v1\/(.+)$/);
    if (d) return handleData(req, d[1], db, auth);
    return new Response('{"error":"Not found"}', { status: 404 });
  }) as unknown as typeof fetch;
  localStorage.clear();
  const client = createD1Client('https://api.trackoja.cv', fetcher);
  const code = () => mail.at(-1)!.match(/\b(\d{6})\b/)![1];
  return { db, client, code };
}

describe('Cloudflare client', () => {
  it('signs up, confirms, signs in and reads its own profile like supabase-js', async () => {
    const { client, code } = world();
    const events: string[] = [];
    client.auth.onAuthStateChange((e) => events.push(e));
    const up = await client.auth.signUp({ email: 'ada@shop.ng', password: 'correct horse', options: { data: { first_name: 'Ada' } } });
    expect(up.error).toBeNull();
    expect(up.data.session).toBeNull();
    const bad = await client.auth.signInWithPassword({ email: 'ada@shop.ng', password: 'correct horse' });
    expect(bad.error?.message).toBe('Email not confirmed');
    const v = await client.auth.verifyOtp({ email: 'ada@shop.ng', token: code(), type: 'signup' });
    expect(v.error).toBeNull();
    const me = (await client.auth.getSession()).data.session!.user;
    const { data, error } = await client.from('users').select('id, first_name').eq('id', me.id).single();
    expect(error).toBeNull();
    expect(data).toEqual({ id: me.id, first_name: 'Ada' });
    await client.from('users').update({ last_login_at: new Date().toISOString() }).eq('id', me.id);
    await client.auth.signOut();
    expect((await client.auth.getSession()).data.session).toBeNull();
    expect(events).toEqual(expect.arrayContaining(['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT']));
  });

  it('returns errors the way the services expect: { data, error }', async () => {
    const { client, code } = world();
    await client.auth.signUp({ email: 'b@shop.ng', password: 'correct horse' });
    await client.auth.verifyOtp({ email: 'b@shop.ng', token: code(), type: 'signup' });
    const r = await client.from('platform_admins').select('*');
    expect(r.data).toBeNull();
    expect(r.error?.message).toMatch(/permission denied/);
    const missing = await client.rpc('not_moved_yet', {});
    expect(missing.error?.message).toMatch(/Could not find the function/);
  });

  it('runs moved named calls', async () => {
    const { client, code } = world();
    registerRpcs({ echo_me: async (a, args) => ({ me: a.userId, n: args.n }) });
    await client.auth.signUp({ email: 'c@shop.ng', password: 'correct horse' });
    await client.auth.verifyOtp({ email: 'c@shop.ng', token: code(), type: 'signup' });
    const r = await client.rpc('echo_me', { n: 3 });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ n: 3 });
  });

  it('a password reset is a code, then the new password', async () => {
    const { client, code } = world();
    await client.auth.signUp({ email: 'd@shop.ng', password: 'correct horse' });
    await client.auth.verifyOtp({ email: 'd@shop.ng', token: code(), type: 'signup' });
    await client.auth.signOut();
    await client.auth.resetPasswordForEmail('d@shop.ng');
    expect((await client.auth.verifyOtp({ email: 'd@shop.ng', token: code(), type: 'recovery' })).error).toBeNull();
    expect((await client.auth.updateUser({ password: 'brand new pass' })).error).toBeNull();
    await client.auth.signOut();
    expect((await client.auth.signInWithPassword({ email: 'd@shop.ng', password: 'brand new pass' })).error).toBeNull();
  });
});
