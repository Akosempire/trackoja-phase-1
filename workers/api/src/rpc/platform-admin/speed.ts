// The admin console's Speed page: how long requests take for real shops, from
// speed_samples (see src/speed.ts). Typical (median) and slow (90th percentile)
// times, overall and by where Cloudflare answered, country, network and call.
import type { RpcHandler } from '../../data/rpc';
import { all, num, type Args } from '../kit';
import { clockMs, requirePlatformPermission } from './common';

const DAY = 86_400_000;

type Sample = { kind: string; name: string; ms: number; ok: number; colo: string | null; country: string | null; net: string | null; device: string | null; created_at: string; user_id: string };

/** The value below which `p` of the sorted numbers fall */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i];
}

function summary(ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  return { count: s.length, typical_ms: percentile(s, 0.5), slow_ms: percentile(s, 0.9) };
}

function groupBy(rows: Sample[], key: (r: Sample) => string | null, min = 1) {
  const m = new Map<string, number[]>();
  for (const r of rows) { const k = key(r) ?? 'Unknown'; const list = m.get(k) ?? []; list.push(r.ms); m.set(k, list); }
  return [...m.entries()].filter(([, v]) => v.length >= min).map(([k, v]) => ({ key: k, ...summary(v) }));
}

export const speedRpcs: Record<string, RpcHandler> = {
  /** p_days: 1, 7 or 30 (default 7) */
  async get_platform_speed(a, args: Args) {
    await requirePlatformPermission(a, 'platform:view');
    const days = Math.min(30, Math.max(1, Math.trunc(num(args, 'p_days') ?? 7)));
    const since = new Date(clockMs(a) - days * DAY).toISOString();
    const rows = await all<Sample>(a.db, `SELECT kind, name, ms, ok, colo, country, net, device, created_at, user_id FROM speed_samples
      WHERE created_at >= ? ORDER BY created_at DESC LIMIT 100000`, [since]);
    const requests = rows.filter((r) => r.kind === 'request');
    const opens = rows.filter((r) => r.kind === 'open');
    const byDay = new Map<string, number[]>();
    for (const r of requests) { const d = r.created_at.slice(0, 10); const l = byDay.get(d) ?? []; l.push(r.ms); byDay.set(d, l); }
    const sortDesc = (x: { count: number }, y: { count: number }) => y.count - x.count;
    return {
      days,
      people: new Set(rows.map((r) => r.user_id)).size,
      requests: summary(requests.map((r) => r.ms)),
      failed: requests.filter((r) => !r.ok).length,
      opens: summary(opens.map((r) => r.ms)),
      by_day: [...byDay.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([day, v]) => ({ day, ...summary(v) })),
      by_colo: groupBy(requests, (r) => r.colo).sort(sortDesc).slice(0, 12),
      by_country: groupBy(requests, (r) => r.country).sort(sortDesc).slice(0, 12),
      by_net: groupBy(requests, (r) => r.net).sort(sortDesc),
      by_device: groupBy(requests, (r) => r.device).sort(sortDesc),
      slowest: groupBy(requests, (r) => r.name, 5).sort((x, y) => (y.typical_ms ?? 0) - (x.typical_ms ?? 0)).slice(0, 12),
    };
  },
};
