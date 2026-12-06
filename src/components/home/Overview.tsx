// Overview over a period you choose: total sales, number of sales and the
// average sale, each with its line through the period and the change against
// the period before. Loads on its own, so the rest of the home screen isn't held up.
import { useEffect, useState } from 'react';
import { ReportService, type SaleTime } from '../../services/report.service';
import { formatMoney, formatNumber } from '../../utils/format';
import { percentChange } from '../../utils/hourly';
import { cn } from '../kit';
import { AreaChart } from './AreaChart';
import { MoneyFigure } from './MoneyFigure';

export type Period = '7d' | '30d' | 'month';
export const PERIODS: { value: Period; label: string }[] = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
];

/** Whole local days for a period, ending today, and the same length before it */
export function periodRange(period: Period, now = new Date()): { days: Date[]; from: Date; to: Date; prevFrom: Date } {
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

const dayLabel = (d: Date) => d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' });

function Change({ now, before }: { now: number; before: number }) {
  const pct = percentChange(now, before);
  if (pct === null) return <span className="text-[12px] text-ink-3">Nothing the period before</span>;
  if (pct === 0) return <span className="text-[12px] text-ink-3">Same as the period before</span>;
  const up = pct > 0;
  return (
    <span className="text-[12px]">
      <span className={cn('font-semibold tabular-nums', up ? 'text-success' : 'text-danger')}><span aria-hidden="true">{up ? '▲' : '▼'} </span><span className="sr-only">{up ? 'Up' : 'Down'} </span>{Math.abs(pct)}%</span>
      <span className="text-ink-3"> vs the period before</span>
    </span>
  );
}

export function Overview({ storeId }: { storeId: string }) {
  const [period, setPeriod] = useState<Period>('7d');
  const [data, setData] = useState<{ now: SaleTime[]; before: SaleTime[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const range = periodRange(period);

  useEffect(() => {
    let live = true;
    setData(null); setFailed(false);
    const r = periodRange(period);
    Promise.all([
      ReportService.getSaleTimes(storeId, r.from.toISOString(), r.to.toISOString()),
      ReportService.getSaleTimes(storeId, r.prevFrom.toISOString(), r.from.toISOString()),
    ]).then(([now, before]) => { if (live) setData({ now, before }); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [storeId, period]);

  const series = byDay(data?.now ?? null, range.days);
  const total = series.amount.reduce((a, b) => a + b, 0);
  const count = series.count.reduce((a, b) => a + b, 0);
  const beforeTotal = (data?.before ?? []).reduce((a, s) => a + s.total, 0);
  const beforeCount = data?.before.length ?? 0;
  const average = series.amount.map((a, i) => (series.count[i] ? a / series.count[i] : 0));
  const labels = range.days.map(dayLabel);
  const axis = [labels[0], labels[Math.floor((labels.length - 1) / 2)], labels[labels.length - 1]];
  const capped = (data?.now.length ?? 0) >= 5000;

  const card = (title: string, figure: React.ReactNode, change: React.ReactNode, values: number[], format: (n: number) => string) => (
    <div className="flex min-w-0 flex-col rounded-xl border border-line bg-surface p-5 shadow-card">
      <p className="m-0 text-[13px] font-medium text-ink-2">{title}</p>
      <p className="m-0 mt-2">{figure}</p>
      <div className="mt-1 min-h-[18px]">{data && change}</div>
      <div className="mt-4">
        {data ? <AreaChart values={values} labels={labels} axis={axis} format={format} height={90} ariaLabel={`${title} for each day, ${PERIODS.find((p) => p.value === period)!.label.toLowerCase()}`} />
          : <div className="h-[90px] animate-pulse rounded-lg bg-tray" aria-hidden="true" />}
      </div>
    </div>
  );

  return (
    <section className="home-overview min-w-0" aria-labelledby="overview-title">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 id="overview-title" className="m-0 mr-auto text-[17px] font-semibold text-ink">Overview</h2>
        <label className="sr-only" htmlFor="overview-period">Period</label>
        <select id="overview-period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}
          className="h-9 rounded-lg border border-line bg-surface px-3 text-[13px] font-medium text-ink">
          {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        <span className="hidden h-9 items-center rounded-lg border border-line bg-surface px-3 text-[13px] text-ink-2 sm:inline-flex">{dayLabel(range.days[0])} to {dayLabel(range.days[range.days.length - 1])}</span>
      </div>
      {failed ? <p className="m-0 rounded-xl border border-line bg-surface p-5 text-sm text-ink-3">The overview couldn't load. It will try again when you change the period.</p> : (
        <div className="grid gap-3 md:grid-cols-3 lg:gap-4">
          {card('Sales', <MoneyFigure value={total} size="md" />, <Change now={total} before={beforeTotal} />, series.amount, formatMoney)}
          {card('Number of sales', <span className="text-[26px] leading-none tabular-nums text-ink">{formatNumber(count)}</span>, <Change now={count} before={beforeCount} />, series.count, (n) => formatNumber(n))}
          {card('Average sale', <MoneyFigure value={count ? Math.round(total / count) : 0} size="md" />, <Change now={count ? total / count : 0} before={beforeCount ? beforeTotal / beforeCount : 0} />, average, (n) => formatMoney(Math.round(n)))}
        </div>
      )}
      {capped && <p className="m-0 mt-2 text-[12px] text-ink-3">Busy period: these charts use the first 5,000 sales. Reports has the full totals.</p>}
    </section>
  );
}
