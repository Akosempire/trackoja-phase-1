// Today's figures as tiles: one big sales total, then the supporting numbers,
// each compared with the same time yesterday.
import { formatMoney, formatNumber } from '../../utils/format';
import { percentChange } from '../../utils/hourly';
import { cn } from '../kit';
import { Sparkline } from './Sparkline';

export interface Figures {
  revenue: number;
  count: number;
  cash: number | null;
  refunds: number | null;
  /** the same stretch of yesterday; null when it couldn't load */
  before: { revenue: number; count: number; cash: number | null } | null;
  /** running totals by hour, for the little lines */
  runningToday: number[];
  runningYesterday: number[];
  runningCountToday: number[];
  runningCountYesterday: number[];
}

/** ▲ 25% / ▼ 8% / same, with words for screen readers */
function Change({ now, before, invert = false }: { now: number; before: number | null | undefined; invert?: boolean }) {
  if (before == null || (now === 0 && before === 0)) return null;
  const pct = percentChange(now, before);
  if (now === before || pct === 0) return <span className="text-[12px] text-ink-3">Same as yesterday</span>;
  if (pct === null) return now > 0 ? <span className="text-[12px] text-ink-3">None this time yesterday</span> : null;
  const up = pct > 0;
  const good = invert ? !up : up;
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[12px] font-semibold tabular-nums', good ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger')}>
      <span aria-hidden="true">{up ? '▲' : '▼'}</span>
      <span className="sr-only">{up ? 'Up' : 'Down'} </span>{Math.abs(pct)}%<span className="sr-only"> on this time yesterday</span>
    </span>
  );
}

function Tile({ label, value, children, className }: { label: string; value: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-line bg-surface p-3.5 shadow-card sm:p-4', className)}>
      <p className="m-0 text-[12px] font-medium text-ink-2 sm:text-[13px]">{label}</p>
      <p className="m-0 truncate text-[20px] font-semibold leading-none tabular-nums text-ink sm:text-[22px] lg:text-[20px] xl:text-[22px]">{value}</p>
      <div className="flex min-h-5 items-center">{children}</div>
    </div>
  );
}

export function SalesFigures({ f, updatedLabel, onRefresh, refreshing }: { f: Figures; updatedLabel: string; onRefresh: () => void; refreshing: boolean }) {
  const average = f.count > 0 ? f.revenue / f.count : 0;
  const beforeAverage = f.before && f.before.count > 0 ? f.before.revenue / f.before.count : f.before ? 0 : null;
  const diff = f.before ? f.revenue - f.before.revenue : null;
  return (
    <section className="hd-metrics home-figures grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Today's figures">
      <div className="col-span-2 flex min-w-0 flex-col rounded-xl bg-brand p-4 text-white shadow-card sm:p-5 lg:row-span-2">
        <div className="flex items-start justify-between gap-3">
          <p className="m-0 text-[13px] font-medium text-white/85">Sales today</p>
          <button type="button" onClick={onRefresh} disabled={refreshing}
            className="-mr-1.5 -mt-1 rounded-md border-0 bg-transparent px-1.5 py-1 text-[12px] text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-60">
            {refreshing ? 'Updating...' : updatedLabel}
          </button>
        </div>
        <p className="m-0 mt-1 text-[34px] font-semibold leading-none tabular-nums sm:text-[40px]">{formatMoney(f.revenue)}</p>
        <p className="m-0 mt-2 min-h-5 text-[13px] text-white/90">
          {f.count === 0 ? (f.before && f.before.count > 0 ? `No sales yet today · ${formatMoney(f.before.revenue)} by this time yesterday` : 'No sales yet today')
            : diff === null ? `${formatNumber(f.count)} sale${f.count === 1 ? '' : 's'} so far`
            : diff === 0 ? 'Same as this time yesterday'
              : <>{diff > 0 ? '▲' : '▼'} {formatMoney(Math.abs(diff))} {diff > 0 ? 'more' : 'less'} than this time yesterday</>}
        </p>
        <div className="mt-auto pt-3 text-white">
          <div className="[&_polyline:last-child]:[stroke:white] [&_polyline:first-child]:[stroke:rgba(255,255,255,0.55)]">
            <Sparkline today={f.runningToday} yesterday={f.runningYesterday} height={44} />
          </div>
          <p className="m-0 mt-1 flex gap-3 text-[11px] text-white/75" aria-hidden="true">
            <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3 rounded bg-white" />Today</span>
            <span className="flex items-center gap-1"><span className="inline-block w-3 border-t border-dashed border-white/60" />Yesterday</span>
          </p>
        </div>
      </div>
      <Tile label="Sales" value={formatNumber(f.count)}>
        <Change now={f.count} before={f.before?.count} />
      </Tile>
      <Tile label="Average sale" value={formatMoney(Math.round(average))}>
        <Change now={average} before={beforeAverage} />
      </Tile>
      <Tile label="Cash taken" value={f.cash === null ? '—' : formatMoney(f.cash)}>
        {f.cash !== null && <Change now={f.cash} before={f.before?.cash} />}
      </Tile>
      <Tile label="Refunds" value={f.refunds === null ? '—' : formatNumber(f.refunds)}>
        {f.refunds !== null && <span className="text-[12px] text-ink-3">{f.refunds === 0 ? 'None today' : 'Today'}</span>}
      </Tile>
    </section>
  );
}
