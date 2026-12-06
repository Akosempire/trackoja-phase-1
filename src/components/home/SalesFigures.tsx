// Today's figures: one large sales panel, then the supporting numbers, each
// compared with the same time yesterday. Quiet panels, as the design system
// asks: the only strong colour on the home screen is the sell button. Icons are
// neutral; colour is kept for meaning (up is green, down is red, with an arrow
// and words so it never relies on colour alone).
import type { ReactNode } from 'react';
import { formatMoney, formatNumber } from '../../utils/format';
import { percentChange } from '../../utils/hourly';
import { cn } from '../kit';
import { AverageIcon, CashIcon, HistoryIcon, RefundIcon, TrendIcon } from '../icons';
import { Sparkline } from './Sparkline';

export interface Figures {
  revenue: number;
  count: number;
  cash: number | null;
  refunds: number | null;
  /** the same stretch of yesterday; null when it couldn't load */
  before: { revenue: number; count: number; cash: number | null } | null;
  /** running totals by hour, for the little line */
  runningToday: number[];
  runningYesterday: number[];
  runningCountToday: number[];
  runningCountYesterday: number[];
}

/** "▲ 17% vs yesterday", green or red, with words for screen readers */
function Change({ now, before }: { now: number; before: number | null | undefined }) {
  if (before == null || (now === 0 && before === 0)) return null;
  const pct = percentChange(now, before);
  if (now === before || pct === 0) return <span className="text-[12px] text-ink-3">Same as yesterday</span>;
  if (pct === null) return now > 0 ? <span className="text-[12px] text-ink-3">None this time yesterday</span> : null;
  const up = pct > 0;
  return (
    <span className={cn('text-[12px] font-semibold tabular-nums', up ? 'text-success' : 'text-danger')}>
      <span aria-hidden="true">{up ? '▲' : '▼'} </span>
      <span className="sr-only">{up ? 'Up' : 'Down'} </span>{Math.abs(pct)}%
      {/* on a computer the tiles are narrow: the arrow and percent are enough */}
      <span className="font-normal text-ink-3 lg:sr-only 2xl:not-sr-only"> vs yesterday</span>
    </span>
  );
}

function Panel({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return <div className={cn('flex min-w-0 flex-col rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5', className)} aria-label={label}>{children}</div>;
}

function Head({ label, icon }: { label: string; icon: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <p className="m-0 text-[13px] font-medium text-ink-2">{label}</p>
      <span className="text-ink-3" aria-hidden="true">{icon}</span>
    </div>
  );
}

function Tile({ label, icon, value, children }: { label: string; icon: ReactNode; value: string; children?: ReactNode }) {
  return (
    <Panel>
      <Head label={label} icon={icon} />
      <p className="m-0 mt-2 truncate text-[22px] font-semibold leading-7 tabular-nums text-ink">{value}</p>
      <div className="mt-1 min-h-[18px]">{children}</div>
    </Panel>
  );
}

export function SalesFigures({ f, updatedLabel, onRefresh, refreshing }: { f: Figures; updatedLabel: string; onRefresh: () => void; refreshing: boolean }) {
  const average = f.count > 0 ? f.revenue / f.count : 0;
  const beforeAverage = f.before && f.before.count > 0 ? f.before.revenue / f.before.count : f.before ? 0 : null;
  const diff = f.before ? f.revenue - f.before.revenue : null;
  const icon = (I: typeof TrendIcon) => <I width={18} height={18} />;

  return (
    <section className="hd-metrics home-figures grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Today's figures">
      <Panel className="col-span-2 lg:col-span-4 lg:flex-row lg:items-stretch lg:gap-8">
        <div className="flex min-w-0 flex-col lg:w-[46%] lg:shrink-0">
        <div className="flex items-center justify-between gap-3">
          <p className="m-0 text-[13px] font-medium text-ink-2">Sales today</p>
          <button type="button" onClick={onRefresh} disabled={refreshing}
            className="-mr-1.5 rounded-md border-0 bg-transparent px-1.5 py-1 text-[12px] text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-60">
            {refreshing ? 'Updating...' : updatedLabel}
          </button>
        </div>
        <p className="m-0 mt-2 text-[32px] font-semibold leading-none tabular-nums text-ink sm:text-[36px]">{formatMoney(f.revenue)}</p>
        <p className="m-0 mt-2 min-h-5 text-[13px] text-ink-2">
          {f.count === 0 ? (f.before && f.before.count > 0 ? `No sales yet today · ${formatMoney(f.before.revenue)} by this time yesterday` : 'No sales yet today')
            : diff === null ? `${formatNumber(f.count)} sale${f.count === 1 ? '' : 's'} so far`
              : diff === 0 ? 'Same as this time yesterday'
                : <><span className={cn('font-semibold', diff > 0 ? 'text-success' : 'text-danger')}>{diff > 0 ? '▲' : '▼'} {formatMoney(Math.abs(diff))}</span> {diff > 0 ? 'more' : 'less'} than this time yesterday</>}
        </p>
        </div>
        <div className="mt-auto pt-4 lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:justify-end lg:pt-0">
          <Sparkline today={f.runningToday} yesterday={f.runningYesterday} height={48} />
          <p className="m-0 mt-1.5 flex gap-4 text-[11px] text-ink-3" aria-hidden="true">
            <span className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-3 rounded bg-brand" />Today</span>
            <span className="flex items-center gap-1.5"><span className="inline-block w-3 border-t border-dashed border-ink-3" />Yesterday</span>
          </p>
        </div>
      </Panel>
      <Tile label="Sales" icon={icon(HistoryIcon)} value={formatNumber(f.count)}>
        <Change now={f.count} before={f.before?.count} />
      </Tile>
      <Tile label="Average sale" icon={icon(AverageIcon)} value={formatMoney(Math.round(average))}>
        <Change now={average} before={beforeAverage} />
      </Tile>
      <Tile label="Cash taken" icon={icon(CashIcon)} value={f.cash === null ? '—' : formatMoney(f.cash)}>
        {f.cash !== null && <Change now={f.cash} before={f.before?.cash} />}
      </Tile>
      <Tile label="Refunds" icon={icon(RefundIcon)} value={f.refunds === null ? '—' : formatNumber(f.refunds)}>
        {f.refunds !== null && <span className="text-[12px] text-ink-3">{f.refunds === 0 ? 'None today' : 'Today'}</span>}
      </Tile>
    </section>
  );
}
