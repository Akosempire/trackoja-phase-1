// Periods for the home screen's sales panel: whole local days ending today,
// compared with the same number of days just before.
import type { SaleTime } from '../services/report.service';

export type Period = 'today' | '7d' | '30d' | 'month';
export const PERIODS: { value: Period; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
];

/** Whole local days for a period, ending today, and the same length before it */
export function periodRange(period: Exclude<Period, 'today'>, now = new Date()): { days: Date[]; from: Date; to: Date; prevFrom: Date } {
  const end = new Date(now); end.setHours(0, 0, 0, 0);
  const length = period === '7d' ? 7 : period === '30d' ? 30 : now.getDate();
  const from = new Date(end); from.setDate(end.getDate() - (length - 1));
  const days = Array.from({ length }, (_, i) => { const d = new Date(from); d.setDate(from.getDate() + i); return d; });
  const to = new Date(end); to.setDate(end.getDate() + 1);
  const prevFrom = new Date(from); prevFrom.setDate(from.getDate() - length);
  return { days, from, to, prevFrom };
}

/** Totals and counts for each day */
export function byDay(sales: SaleTime[] | null, days: Date[]) {
  const index = new Map(days.map((d, i) => [d.toDateString(), i]));
  const amount = days.map(() => 0); const count = days.map(() => 0);
  for (const s of sales ?? []) {
    const i = index.get(new Date(s.at).toDateString());
    if (i === undefined) continue;
    amount[i] += s.total; count[i] += 1;
  }
  return { amount, count };
}

export const dayLabel = (d: Date) => d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });
