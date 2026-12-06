// Today's sales hour by hour, for the home screen figures and chart.
import type { SaleTime } from '../services/report.service';

export interface HourBucket { hour: number; amount: number; count: number }

/** 24 buckets (local time) from a day's sales */
export function byHour(sales: SaleTime[] | null | undefined): HourBucket[] {
  const out = Array.from({ length: 24 }, (_, hour) => ({ hour, amount: 0, count: 0 }));
  for (const s of sales ?? []) {
    const d = new Date(s.at);
    if (Number.isNaN(d.getTime())) continue;
    const b = out[d.getHours()];
    b.amount += s.total;
    b.count += 1;
  }
  return out;
}

/** Running totals: what had been sold by the end of each hour */
export function runningTotal(buckets: HourBucket[], key: 'amount' | 'count' = 'amount'): number[] {
  let sum = 0;
  return buckets.map((b) => (sum += b[key]));
}

/**
 * Which hours to draw: from the earliest sale (today or yesterday, but not
 * later than 8am) to the later of now and yesterday's last sale (at least 6pm).
 */
export function chartHours(today: HourBucket[], yesterday: HourBucket[], nowHour: number): number[] {
  const busy = [...today, ...yesterday].filter((b) => b.count > 0).map((b) => b.hour);
  const first = Math.min(8, ...busy);
  const last = Math.max(18, nowHour, ...yesterday.filter((b) => b.count > 0).map((b) => b.hour));
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** "9am", "12pm", "3pm" */
export function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}${hour < 12 ? 'am' : 'pm'}`;
}

/** "11am–12pm" */
export function hourRange(hour: number): string {
  return `${hourLabel(hour)}–${hourLabel((hour + 1) % 24)}`;
}

/** Change against yesterday as a whole percent, or null when there's nothing to compare */
export function percentChange(today: number, yesterday: number | null | undefined): number | null {
  if (yesterday == null || yesterday === 0) return null;
  return Math.round(((today - yesterday) / yesterday) * 100);
}

/** ₦12k / ₦1.2m, for chart labels where space is tight */
export function shortNaira(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) return `₦${(n / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}m`;
  if (a >= 1_000) return `₦${(n / 1_000).toFixed(a >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return `₦${Math.round(n)}`;
}
