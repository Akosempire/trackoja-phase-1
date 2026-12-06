// Today's sales: the big number and the day's shape, hour by hour, with
// yesterday dashed behind it. Hover or touch the chart to read any hour.
import { formatMoney, formatNumber } from '../../utils/format';
import { chartHours, hourLabel, hourRange, shortNaira, type HourBucket } from '../../utils/hourly';
import { cn } from '../kit';
import { AreaChart } from './AreaChart';
import { MoneyFigure } from './MoneyFigure';

interface Props {
  revenue: number;
  count: number;
  before: { revenue: number; count: number } | null;
  hourlyToday: HourBucket[] | null;
  hourlyYesterday: HourBucket[] | null;
  nowHour: number;
  updatedLabel: string;
  refreshing: boolean;
  onRefresh: () => void;
  emptyHint?: string;
}

export function SalesHero({ revenue, count, before, hourlyToday, hourlyYesterday, nowHour, updatedLabel, refreshing, onRefresh, emptyHint }: Props) {
  const diff = before ? revenue - before.revenue : null;
  const hours = hourlyToday ? chartHours(hourlyToday, hourlyYesterday ?? [], nowHour) : [];
  const values = hours.map((h) => hourlyToday![h].amount);
  const compare = hourlyYesterday ? hours.map((h) => hourlyYesterday[h].amount) : null;
  const last = hours.indexOf(nowHour);

  return (
    <section className="hd-metrics home-hero flex min-w-0 flex-col rounded-xl border border-line bg-surface p-5 shadow-card sm:p-6" aria-label="Sales today">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 text-[13px] font-medium text-ink-2">Sales today</p>
          <p className="m-0 mt-2"><MoneyFigure value={revenue} /></p>
          <p className="m-0 mt-2 text-[13px] text-ink-2">
            {count === 0
              ? (before && before.count > 0 ? `No sales yet today · ${formatMoney(before.revenue)} by this time yesterday` : 'No sales yet today')
              : <>
                  {formatNumber(count)} sale{count === 1 ? '' : 's'}
                  {diff !== null && diff !== 0 && <> · <span className={cn('font-semibold', diff > 0 ? 'text-success' : 'text-danger')}>{diff > 0 ? '▲' : '▼'} {formatMoney(Math.abs(diff))}</span> {diff > 0 ? 'more' : 'less'} than this time yesterday</>}
                  {diff === 0 && ' · same as this time yesterday'}
                </>}
          </p>
        </div>
        <button type="button" onClick={onRefresh} disabled={refreshing}
          className="-mr-1.5 shrink-0 rounded-md border-0 bg-transparent px-1.5 py-1 text-[12px] text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-60">
          {refreshing ? 'Updating...' : updatedLabel}
        </button>
      </div>
      {hours.length > 1 && count > 0 ? (
        <div className="mt-5">
          <AreaChart values={values} compare={compare} lastIndex={last >= 0 ? last : undefined}
            labels={hours.map(hourRange)} axis={[hourLabel(hours[0]), hourLabel(hours[Math.floor(hours.length / 2)]), hourLabel(hours[hours.length - 1])]}
            format={formatMoney} ariaLabel={`Sales by hour today, highest ${shortNaira(Math.max(...values))} in an hour`} height={210} />
          <p className="m-0 mt-2 flex gap-4 text-[11px] text-ink-3" aria-hidden="true">
            <span className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-3 rounded bg-brand" />Today</span>
            {compare && <span className="flex items-center gap-1.5"><span className="inline-block w-3 border-t border-dashed border-ink-3" />Yesterday</span>}
          </p>
        </div>
      ) : emptyHint ? <p className="m-0 mt-4 text-[13px] text-ink-3">{emptyHint}</p> : null}
    </section>
  );
}
