// Subscription revenue on the platform overview, laid out like the shop's sales
// panel: the period switch top right, the total, how it compares with the period
// before, a running total by day, then the split by plan.
import { useEffect, useState } from 'react';
import { PlatformService } from '../../services/platform.service';
import { PlatformAdminService } from '../../services/platformAdmin.service';
import { formatMoney, formatNumber } from '../../utils/format';
import { dayLabel, periodRange, type Period } from '../../utils/periods';
import { cn } from '../kit';
import { AreaChart } from '../home/AreaChart';
import { MoneyFigure } from '../home/MoneyFigure';

type Range = Exclude<Period, 'today'>;
const RANGES: { value: Range; label: string }[] = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'month', label: 'Month' },
];
/** plan colours, in rank order; tokens only so both themes work */
const SERIES = ['var(--color-pay-transfer)', 'var(--color-pay-pos)', 'var(--color-pay-cash)', 'var(--color-pay-card)'];
const CHART_LIMIT = 500;

interface Loaded {
  total: number;
  count: number;
  before: number | null;
  plans: { key: string; label: string; amount: number }[] | null;
  daily: number[] | null;
}

export function PlatformRevenuePanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [range, setRange] = useState<Range>('30d');
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const r = periodRange(range);

  useEffect(() => {
    let live = true;
    setData(null); setFailed(false);
    const { from, to, prevFrom, days } = periodRange(range);
    const [f, t, p] = [from.toISOString(), to.toISOString(), prevFrom.toISOString()];
    Promise.all([
      PlatformService.getRevenueSummary(f, t),
      PlatformService.getRevenueSummary(p, f).catch(() => null),
      PlatformService.getRevenueByPlan(f, t).catch(() => null),
      PlatformAdminService.listCommercialTransactions({ status: 'success', from: f, to: t, limit: CHART_LIMIT }).catch(() => null),
    ]).then(([now, before, plans, rows]) => {
      if (!live) return;
      // the chart is drawn only when the payments it is built from add up to the
      // total above it, so the two can never disagree
      let daily: number[] | null = null;
      if (rows && rows.length < CHART_LIMIT) {
        const index = new Map(days.map((d, i) => [d.toDateString(), i]));
        const sums = days.map(() => 0);
        for (const row of rows) {
          if (row.status !== 'success' || row.businessIsSandbox || row.isTestData || row.amountMinor == null) continue;
          const i = index.get(new Date(row.paidAt ?? row.createdAt).toDateString());
          if (i !== undefined) sums[i] += row.amountMinor / 100;
        }
        // drawn as a running total: subscription payments are few and far
        // between, so a day-by-day line is mostly spikes
        if (Math.abs(sums.reduce((a, b) => a + b, 0) - now.totalRevenue) < 1) { let run = 0; daily = sums.map((v) => (run += v)); }
      }
      setData({
        total: now.totalRevenue, count: now.successfulCount, before: before?.totalRevenue ?? null,
        plans: plans?.map((row) => ({ key: row.planId, label: row.planName, amount: row.revenue })).filter((row) => row.amount > 0).sort((a, b) => b.amount - a.amount) ?? null,
        daily,
      });
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [range, refreshKey, retry]);

  const diff = data && data.before !== null ? data.total - data.before : null;
  const labels = r.days.map(dayLabel);
  const planTotal = data?.plans?.reduce((a, p) => a + p.amount, 0) ?? 0;

  return (
    <section className="flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-surface p-5 shadow-card" aria-label="Subscription revenue">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 text-[13px] font-medium text-ink-2">Subscription revenue · {labels[0]} to {labels[labels.length - 1]}</p>
          <p className="m-0 mt-2">{data ? <MoneyFigure value={data.total} /> : failed ? <span className="text-[34px] leading-none text-ink-3">—</span> : <span className="inline-block h-10 w-48 animate-pulse rounded-md bg-tray" aria-label="Loading" />}</p>
          <p className="m-0 mt-2 min-h-5 text-[13px] text-ink-2">
            {failed ? <>Revenue couldn't load. <button type="button" className="border-0 bg-transparent p-0 font-semibold text-brand-ink underline" onClick={() => setRetry((n) => n + 1)}>Try again</button></>
              : !data ? ' '
                : data.count === 0 ? 'No payments in this period'
                  : <>{formatNumber(data.count)} payment{data.count === 1 ? '' : 's'}{diff !== null && diff !== 0 && <> · <span className={cn('font-semibold', diff > 0 ? 'text-success' : 'text-danger')}>{diff > 0 ? '▲' : '▼'} {formatMoney(Math.abs(diff))}</span> {diff > 0 ? 'more' : 'less'} than the period before</>}</>}
          </p>
        </div>
        <div className="inline-flex rounded-lg bg-tray p-0.5" role="radiogroup" aria-label="Period">
          {RANGES.map((p) => (
            <button key={p.value} type="button" role="radio" aria-checked={range === p.value} onClick={() => setRange(p.value)}
              className={cn('h-8 rounded-md px-2.5 text-[12px] font-semibold', range === p.value ? 'bg-surface text-ink shadow-card' : 'text-ink-2 hover:text-ink')}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-auto pt-5">
        {!data && !failed ? <div className="h-[190px] animate-pulse rounded-lg bg-tray" aria-hidden="true" />
          : data?.daily && data.count > 0 ? (
            <AreaChart values={data.daily} labels={labels} axis={[labels[0], labels[Math.floor((labels.length - 1) / 2)], labels[labels.length - 1]]}
              format={(n) => `${formatMoney(n)} so far`} height={190} ariaLabel="Subscription revenue so far, by day" />
          ) : null}

        {data?.plans && data.plans.length > 0 && planTotal > 0 && (
          <div className="mt-5 border-t border-line pt-4">
            <p className="m-0 mb-3 text-[13px] font-medium text-ink-2">By plan</p>
            <div className="flex h-2 gap-[2px] overflow-hidden rounded-full" aria-hidden="true">
              {data.plans.map((p, i) => <span key={p.key} className="h-full first:rounded-l-full last:rounded-r-full" style={{ width: `${(p.amount / planTotal) * 100}%`, background: SERIES[i % SERIES.length] }} />)}
            </div>
            <ul className="m-0 mt-3 list-none space-y-1.5 p-0 text-[13px]">
              {data.plans.map((p, i) => (
                <li key={p.key} className="flex items-center gap-2">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: SERIES[i % SERIES.length] }} aria-hidden="true" />
                  <span className="flex-1 capitalize text-ink-2">{p.label}</span>
                  <span className="tabular-nums text-ink">{formatMoney(p.amount)}</span>
                  <span className="w-10 text-right tabular-nums text-ink-3">{Math.round((p.amount / planTotal) * 100)}%</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="m-0 mt-4 text-[12px] text-ink-3">Successful payments only. Sandbox businesses are left out.</p>
      </div>
    </section>
  );
}
