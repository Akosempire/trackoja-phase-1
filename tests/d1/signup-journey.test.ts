// The sign-up journey: the app reports steps and errors to /track, and the
// admin console's Sign-ups page reads them back as a funnel.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { handleTrack, deviceOf } from '../../workers/api/src/track';
import type { Auth } from '../../workers/api/src/auth/service';

type R = Record<string, any>;
const NOW = Date.parse('2026-12-08T12:00:00Z');
const noAuth = { userFromToken: async () => null } as unknown as Auth;
const post = (body: unknown, ua = 'Mozilla/5.0 (iPhone)') => new Request('https://api.trackoja.cv/track', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': ua }, body: JSON.stringify(body),
});

describe('/track', () => {
  it('saves a known step for a visitor, with the device', async () => {
    const w = makeWorld();
    const res = await handleTrack(post({ step: 'signup_page', visitor: 'visitor-aaaa1111', path: '/signup' }), w.db, noAuth, () => NOW);
    expect(res.status).toBe(200);
    expect(w.get<R>('SELECT step, kind, device, path, user_id FROM signup_events')).toEqual({ step: 'signup_page', kind: 'step', device: 'phone', path: '/signup', user_id: null });
  });

  it('turns away unknown steps and bad visitor ids, and keeps only a valid email', async () => {
    const w = makeWorld();
    expect((await handleTrack(post({ step: 'drop_tables', visitor: 'visitor-aaaa1111' }), w.db, noAuth, () => NOW)).status).toBe(400);
    expect((await handleTrack(post({ step: 'signup_page', visitor: 'x' }), w.db, noAuth, () => NOW)).status).toBe(400);
    await handleTrack(post({ step: 'signup_sent', visitor: 'visitor-aaaa1111', email: 'not an email' }), w.db, noAuth, () => NOW);
    await handleTrack(post({ step: 'signup_sent', visitor: 'visitor-aaaa1111', email: 'Ada@Shop.ng' }), w.db, noAuth, () => NOW);
    expect(w.rows<R>('SELECT email FROM signup_events ORDER BY rowid').map((r) => r.email)).toEqual([null, 'ada@shop.ng']);
  });

  it('stops counting a visitor who sends too much in a minute', async () => {
    const w = makeWorld();
    for (let i = 0; i < 35; i++) await handleTrack(post({ step: 'landing', visitor: 'visitor-flood1234' }), w.db, noAuth, () => NOW);
    expect(w.get<R>('SELECT count(*) AS n FROM signup_events').n).toBe(30);
  });

  it('tells phones, tablets and computers apart', () => {
    expect(deviceOf('Mozilla/5.0 (Linux; Android 14) Mobile')).toBe('phone');
    expect(deviceOf('Mozilla/5.0 (iPad; CPU OS 17)')).toBe('tablet');
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0)')).toBe('computer');
  });
});

describe('the admin Sign-ups page', () => {
  const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
  function seed(w: ReturnType<typeof makeWorld>) {
    const ev = (visitor: string, step: string, minAgo: number, extra: { user?: string; email?: string; kind?: string; detail?: string } = {}) =>
      w.run('INSERT INTO signup_events (id, visitor_id, user_id, email, step, kind, detail, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        w.id('ev'), visitor, extra.user ?? null, extra.email ?? null, step, extra.kind ?? 'step', extra.detail ?? null, 'phone', at(minAgo));
    // Ada: all the way, with one wrong code on the way
    ev('va', 'landing', 120); ev('va', 'signup_page', 118); ev('va', 'signup_sent', 115, { email: 'ada@shop.ng' });
    ev('va', 'code_page', 115); ev('va', 'code_page', 112, { kind: 'error', detail: 'That code has expired or is wrong. Ask for a new one.' });
    ev('va', 'email_confirmed', 110, { user: 'u_ada' }); ev('va', 'onboarding', 109, { user: 'u_ada' }); ev('va', 'business_type', 108, { user: 'u_ada' });
    ev('va', 'business_created', 105, { user: 'u_ada' }); ev('va', 'plan_page', 104, { user: 'u_ada' }); ev('va', 'trial_started', 103, { user: 'u_ada' });
    ev('va', 'dashboard', 100, { user: 'u_ada' });
    // Bola: sent the form, never confirmed, and the email failed
    ev('vb', 'signup_page', 60); ev('vb', 'signup_sent', 59, { email: 'bola@shop.ng' });
    ev('vb', 'signup_sent', 59, { kind: 'error', detail: "Couldn't send the email. Try again in a minute.", email: 'bola@shop.ng' });
    // a visitor who only looked
    ev('vc', 'landing', 30);
    // someone from long ago is outside the period
    ev('vold', 'signup_page', 60 * 24 * 40);
  }

  it('counts each stage, finds the errors and lists who stopped where', async () => {
    const w = makeWorld({ now: NOW });
    const boss = w.user('Boss', { platformAdmin: true, superAdmin: true });
    w.run("INSERT INTO platform_admins (user_id, level, status) VALUES (?, 'super_admin', 'active')", boss);
    seed(w);
    const r = await w.rpc<R>(boss, 'get_platform_signup_journey', { p_days: 30 });
    const stage = (key: string) => r.stages.find((s: R) => s.key === key).people;
    expect(stage('visited')).toBe(3);
    expect(stage('signup_page')).toBe(2);
    expect(stage('signup_sent')).toBe(2);
    expect(stage('confirmed')).toBe(1);
    expect(stage('dashboard')).toBe(1);
    expect(r.median_minutes_to_dashboard).toBe(15);
    expect(r.errors.map((e: R) => [e.stage, e.message, e.people])).toEqual(expect.arrayContaining([
      ['Sent the sign-up form', 'That code has expired or is wrong. Ask for a new one.', 1],
      ['Sent the sign-up form', "Couldn't send the email. Try again in a minute.", 1],
    ]));
    const bola = r.people.find((p: R) => p.email === 'bola@shop.ng');
    expect(bola).toMatchObject({ finished: false, reached: 'Sent the sign-up form', stuck_at: 'Confirmed their email', error_count: 1 });
    expect(r.people.find((p: R) => p.email === 'ada@shop.ng')).toMatchObject({ finished: true, stuck_at: null });
  });

  it('is for platform admins only', async () => {
    const w = makeWorld({ now: NOW });
    const shopOwner = w.user('Ife');
    await expect(w.rpc(shopOwner, 'get_platform_signup_journey', { p_days: 30 })).rejects.toThrow(/denied|permission/i);
  });
});
