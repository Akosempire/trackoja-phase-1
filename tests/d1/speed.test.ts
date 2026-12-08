// The speed report: the app sends how long its requests took to /speed, and
// the admin console's Speed page reads them back by place, network and call.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { handleSpeed } from '../../workers/api/src/speed';
import { percentile } from '../../workers/api/src/rpc/platform-admin/speed';
import type { Auth } from '../../workers/api/src/auth/service';

type R = Record<string, any>;
const NOW = Date.parse('2026-12-08T12:00:00Z');
const as = (userId: string | null) => ({ userFromToken: async () => (userId ? { user: { id: userId } } : null) }) as unknown as Auth;
const post = (body: unknown, cf?: Record<string, string>) => {
  const req = new Request('https://api.trackoja.cv/speed', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Mobile' }, body: JSON.stringify(body) });
  if (cf) Object.defineProperty(req, 'cf', { value: cf });
  return req;
};

describe('/speed', () => {
  it('saves names and times with the place, country, network and device', async () => {
    const w = makeWorld();
    const owner = w.user('Ada');
    const res = await handleSpeed(post({ net: '4g', samples: [{ kind: 'request', name: 'rpc:list_low_stock', ms: 412.6, ok: true }, { kind: 'open', name: 'app', ms: 1800 }] }, { colo: 'DUR', country: 'NG' }), w.db, as(owner), () => NOW);
    expect(res.status).toBe(200);
    expect(w.rows<R>('SELECT kind, name, ms, ok, colo, country, net, device FROM speed_samples ORDER BY id')).toEqual([
      { kind: 'request', name: 'rpc:list_low_stock', ms: 413, ok: 1, colo: 'DUR', country: 'NG', net: '4g', device: 'phone' },
      { kind: 'open', name: 'app', ms: 1800, ok: 1, colo: 'DUR', country: 'NG', net: '4g', device: 'phone' },
    ]);
  });

  it('needs a signed-in person, drops odd names and times, and limits batches a minute', async () => {
    const w = makeWorld();
    expect((await handleSpeed(post({ samples: [{ name: 'rpc:x', ms: 1 }] }), w.db, as(null), () => NOW)).status).toBe(401);
    const owner = w.user('Ada');
    await handleSpeed(post({ samples: [{ name: "x'; drop table", ms: 5 }, { name: 'rpc:ok', ms: -1 }, { name: 'rpc:ok', ms: 'soon' }, { name: 'rpc:ok', ms: 999999 }] }), w.db, as(owner), () => NOW);
    expect(w.get<R>('SELECT count(*) AS n FROM speed_samples').n).toBe(0);
    for (let i = 0; i < 6; i++) await handleSpeed(post({ samples: [{ name: 'rpc:ok', ms: 100 }] }), w.db, as(owner), () => NOW + i);
    expect(w.get<R>('SELECT count(*) AS n FROM speed_samples').n).toBe(4);
  });
});

describe('get_platform_speed', () => {
  it('gives typical and slow times overall, by place and by call', async () => {
    const w = makeWorld();
    const owner = w.user('Ada');
    const boss = w.user('Boss', { platformAdmin: true, superAdmin: true });
    const samples = Array.from({ length: 10 }, (_, i) => ({ name: 'rpc:list_low_stock', ms: (i + 1) * 100 }));
    await handleSpeed(post({ samples }, { colo: 'DUR', country: 'NG' }), w.db, as(owner), () => NOW - 3_600_000);
    const r = await w.rpc<R>(boss, 'get_platform_speed', { p_days: 7 });
    expect(r.requests).toEqual({ count: 10, typical_ms: 500, slow_ms: 900 });
    expect(r.by_colo).toEqual([{ key: 'DUR', count: 10, typical_ms: 500, slow_ms: 900 }]);
    expect(r.slowest[0]).toMatchObject({ key: 'rpc:list_low_stock', count: 10 });
    expect(r.people).toBe(1);
    await expect(w.rpc(owner, 'get_platform_speed', {})).rejects.toThrow();
  });

  it('works out percentiles', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
  });
});
