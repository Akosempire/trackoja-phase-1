// The one sales section on the home screen: total sales for the chosen period
// with its chart, then the supporting figures as small boxes underneath, all
// for the same period and each compared with the period before. Today is drawn
// hour by hour (against yesterday); longer periods day by day.
import { useEffect, useState } from 'react';
import { ReportService, type SaleTime } from '../../services/report.service';
import { SaleService } from '../../services/sale.service';
import { formatMoney, formatNumber } from '../../utils/format';
import { chartHours, hourLabel, hourRange, percentChange, type HourBucket } from '../../utils/hourly';
import { PERIODS, byDay, dayLabel, periodRange, type Period } from '../../utils/periods';
import { cn } from '../kit';
import { AreaChart } from './AreaChart';
import { MoneyFigure } from './MoneyFigure';

interface Today {
  revenue: number;
  count: number;
  refunds: number | null;
  before: { revenue: number; count: number } | null;
  hourly: HourBucket[] | null;
  hourlyYesterday: HourBucket[] | null;
}

interface Props {
  storeId: string;
  today: Today;
  nowHour: number;
  updatedLabel: string;
  refreshing: boolean;
  onRefresh: () => void;
  emptyHint?: string;
}

interface Longer { now: SaleTime[]; before: SaleTime[]; refunds: number | null; refundsBefore: number | null }

/** "▲ 17%" in green or red, with words for screen readers */
function Change({ now, before }: { now: number; before: number | null | undefined }) {
  if (before == null || (now === 0 && before === 0)) return <span className="text-[12px] text-ink-3">&nbsp;</span>;
  const pct = percentChange(now, before);
  if (pct === null) return <span className="text-[12px] text-ink-3">New this period</span>;
  if (pct === 0) return <span className="text-[12px] text-ink-3">No change</span>;
  const up = pct > 0;
  return (
    <span className={cn('text-[12px] font-semibold tabular-nums', up ? 'text-success' : 'text-danger')}>
      <span aria-hidden="true">{up ? '▲' : '▼'} </span><span className="sr-only">{up ? 'Up' : 'Down'} </span>{Math.abs(pct)}%
    </span>
  );
}

/** A small box under the sales chart; all boxes share one height and padding */
export function Box({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-line bg-surface p-3 shadow-card min-[400px]:p-3.5 sm:p-5">
      <p className="label-mono m-0 min-h-8 sm:min-h-0">{label}</p>
      <p className="m-0 mt-1.5 truncate text-[16px] font-medium leading-7 tracking-[-0.02em] tabular-nums text-ink min-[400px]:text-[19px] sm:mt-2.5 sm:text-[24px] sm:leading-8">{value}</p>
      <div className="mt-1 h-[18px]">{children}</div>
    </div>
  );
}

export function SalesPanel({ storeId, today, nowHour, updatedLabel, refreshing, onRefresh, emptyHint }: Props) {
  const [period, setPeriod] = useState<Period>('today');
  const [longer, setLonger] = useState<Longer | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (period === 'today') return;
    let live = true;
    setLonger(null); setFailed(false);
    const r = periodRange(period);
    const [from, to, prev] = [r.from.toISOString(), r.to.toISOString(), r.prevFrom.toISOString()];
    Promise.all([
      ReportService.getSaleTimes(storeId, from, to),
      ReportService.getSaleTimes(storeId, prev, from),
      SaleService.getRefundCount(storeId, from, to).catch(() => null),
      SaleService.getRefundCount(storeId, prev, from).catch(() => null),
    ]).then(([now, before, refunds, refundsBefore]) => { if (live) setLonger({ now, before, refunds, refundsBefore }); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [storeId, period]);

  // the figures for whichever period is chosen
  let revenue = 0; let count = 0; let refunds: number | null = null;
  let before: { revenue: number; count: number; refunds: number | null } | null = null;
  let chart: { values: number[]; compare: number[] | null; labels: string[]; axis: string[]; last?: number } | null = null;
  const loading = period !== 'today' && !longer && !failed;

  if (period === 'today') {
    revenue = today.revenue; count = today.count; refunds = today.refunds;
    before = today.before ? { ...today.before, refunds: null } : null;
    if (today.hourly && today.count > 0) {
      const hours = chartHours(today.hourly, today.hourlyYesterday ?? [], nowHour);
      chart = {
        values: hours.map((h) => today.hourly![h].amount),
        compare: today.hourlyYesterday ? hours.map((h) => today.hourlyYesterday![h].amount) : null,
        labels: hours.map(hourRange),
        axis: [hourLabel(hours[0]), hourLabel(hours[Math.floor(hours.length / 2)]), hourLabel(hours[hours.length - 1])],
        last: hours.indexOf(nowHour) >= 0 ? hours.indexOf(nowHour) : undefined,
      };
    }
  } else if (longer) {
    const r = periodRange(period);
    const series = byDay(longer.now, r.days);
    revenue = series.amount.reduce((a, b) => a + b, 0);
    count = series.count.reduce((a, b) => a + b, 0);
    refunds = longer.refunds;
    before = { revenue: longer.before.reduce((a, s) => a + s.total, 0), count: longer.before.length, refunds: longer.refundsBefore };
    const labels = r.days.map(dayLabel);
    chart = { values: series.amount, compare: null, labels, axis: [labels[0], labels[Math.floor((labels.length - 1) / 2)], labels[labels.length - 1]] };
  }

  const average = count ? revenue / count : 0;
  const beforeAverage = before ? (before.count ? before.revenue / before.count : 0) : null;
  const diff = before ? revenue - before.revenue : null;
  const compareWords = period === 'today' ? 'this time yesterday' : 'the period before';
  const periodLabel = PERIODS.find((p) => p.value === period)!.label;
  const range = period === 'today' ? null : periodRange(period);

  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-full">
      <section className="hd-metrics home-hero flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-surface p-5 shadow-card" aria-label={`Sales, ${periodLabel.toLowerCase()}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="label-mono m-0">Sales {period === 'today' ? 'today' : `· ${dayLabel(range!.days[0])} to ${dayLabel(range!.days[range!.days.length - 1])}`}</p>
            <p className="m-0 mt-2">{loading ? <span className="inline-block h-10 w-48 animate-pulse rounded-md bg-tray" aria-label="Loading" /> : <MoneyFigure value={revenue} />}</p>
            <p className="m-0 mt-2 min-h-5 text-[13px] text-ink-2">
              {failed ? "These figures couldn't load. Choose the period again to retry."
                : loading ? ' '
                  : count === 0 ? (period === 'today' && before && before.count > 0 ? `No sales yet today · ${formatMoney(before.revenue)} by this time yesterday` : `No sales ${period === 'today' ? 'yet today' : 'in this period'}`)
                    : diff === null || diff === 0 ? `${formatNumber(count)} sale${count === 1 ? '' : 's'}${diff === 0 ? ` · same as ${compareWords}` : ''}`
                      : <><span className={cn('font-semibold', diff > 0 ? 'text-success' : 'text-danger')}>{diff > 0 ? '▲' : '▼'} {formatMoney(Math.abs(diff))}</span> {diff > 0 ? 'more' : 'less'} than {compareWords}</>}
            </p>
          </div>
          <div className="flex w-full flex-col items-stretch gap-1 sm:w-auto sm:items-end">
            <div className="grid grid-cols-4 rounded-md bg-tray p-0.5 sm:inline-flex" role="radiogroup" aria-label="Period">
              {PERIODS.map((p) => (
                <button key={p.value} type="button" role="radio" aria-checked={period === p.value} onClick={() => setPeriod(p.value)}
                  className={cn('h-9 whitespace-nowrap rounded-md px-2 text-[12px] font-semibold sm:h-8 sm:px-2.5', period === p.value ? 'bg-surface text-ink shadow-card' : 'text-ink-2 hover:text-ink')}>
                  {p.value === 'today' ? 'Today' : p.value === '7d' ? '7 days' : p.value === '30d' ? '30 days' : 'Month'}
                </button>
              ))}
            </div>
            {period === 'today' && (
              <button type="button" onClick={onRefresh} disabled={refreshing}
                className="rounded-md border-0 bg-transparent px-1.5 py-0.5 text-[12px] text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-60">
                {refreshing ? 'Updating...' : updatedLabel}
              </button>
            )}
          </div>
        </div>
        <div className="mt-auto pt-5">
          {chart ? (
            <>
              <AreaChart values={chart.values} compare={chart.compare} labels={chart.labels} axis={chart.axis} lastIndex={chart.last}
                format={formatMoney} height={190} ariaLabel={`Sales ${period === 'today' ? 'by hour today' : `by day, ${periodLabel.toLowerCase()}`}`} />
              {chart.compare && (
                <p className="m-0 mt-2 flex gap-4 text-[11px] text-ink-3" aria-hidden="true">
                  <span className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-3 rounded bg-brand" />Today</span>
                  <span className="flex items-center gap-1.5"><span className="inline-block w-3 border-t border-dashed border-ink-3" />Yesterday</span>
                </p>
              )}
            </>
          ) : loading ? <div className="h-[190px] animate-pulse rounded-lg bg-tray" aria-hidden="true" />
            : emptyHint && count === 0 ? <p className="m-0 text-[13px] text-ink-3">{emptyHint}</p> : null}
        </div>
      </section>

      <div className="grid grid-cols-3 gap-3 sm:gap-4" aria-label={`Figures, ${periodLabel.toLowerCase()}`}>
        <Box label="Sales made" value={loading ? '—' : formatNumber(count)}>{!loading && <Change now={count} before={before?.count} />}</Box>
        <Box label="Average sale" value={loading ? '—' : formatMoney(Math.round(average))}>{!loading && <Change now={average} before={beforeAverage} />}</Box>
        <Box label="Refunds" value={loading || refunds === null ? '—' : formatNumber(refunds)}>{!loading && refunds !== null && <span className="text-[12px] text-ink-3">{before?.refunds != null ? `${formatNumber(before.refunds)} before` : refunds === 0 ? 'None' : periodLabel}</span>}</Box>
      </div>
    </div>
  );
}
