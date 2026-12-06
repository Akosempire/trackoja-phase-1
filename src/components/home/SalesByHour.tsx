// Today's sales hour by hour, with yesterday faint behind. Tap a bar for its numbers.
import { useState } from 'react';
import { formatMoney, formatNumber } from '../../utils/format';
import { chartHours, hourLabel, hourRange, shortNaira, type HourBucket } from '../../utils/hourly';
import { Card, CardHead, cn } from '../kit';

export function SalesByHour({ today, yesterday, nowHour, capped }: { today: HourBucket[]; yesterday: HourBucket[] | null; nowHour: number; capped?: boolean }) {
  const hours = chartHours(today, yesterday ?? [], nowHour);
  const [picked, setPicked] = useState<number>(() => {
    // start on the busiest hour so far, or the current hour
    const best = today.filter((b) => b.hour <= nowHour).reduce((a, b) => (b.amount > a.amount ? b : a), today[nowHour]);
    return best.amount > 0 ? best.hour : nowHour;
  });
  const max = Math.max(1, ...hours.map((h) => Math.max(today[h].amount, yesterday?.[h].amount ?? 0)));
  const p = today[picked];
  const y = yesterday?.[picked];
  const future = picked > nowHour;

  return (
    <Card className="home-hourly min-w-0">
      <CardHead title="Sales by hour" hint={
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-brand" aria-hidden="true" />Today</span>
          {yesterday && <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-tray ring-1 ring-inset ring-line-strong" aria-hidden="true" />Yesterday</span>}
        </span>
      } />
      <div className="mb-3 min-h-[40px]" aria-live="polite">
        <p className="m-0 text-[12px] text-ink-3">{hourRange(picked)}</p>
        <p className="m-0 text-[15px] text-ink">
          {future ? <span className="text-ink-3">Not yet</span> : <><span className="font-semibold tabular-nums">{formatMoney(p.amount)}</span> <span className="text-ink-2">· {formatNumber(p.count)} sale{p.count === 1 ? '' : 's'}</span></>}
          {y && <span className="text-[13px] text-ink-3"> · yesterday {formatMoney(y.amount)}</span>}
        </p>
      </div>
      <div className="relative">
        <span className="absolute right-0 top-0 -translate-y-1/2 bg-surface pl-1 text-[11px] tabular-nums text-ink-3">{shortNaira(max)}</span>
        <div className="border-t border-dashed border-line" aria-hidden="true" />
        <div className="flex h-32 items-end gap-[2px] pt-1" role="group" aria-label="Sales for each hour of today">
          {hours.map((h) => {
            const t = today[h].amount;
            const yv = yesterday?.[h].amount ?? 0;
            const active = h === picked;
            return (
              <button key={h} type="button" onClick={() => setPicked(h)}
                aria-label={`${hourRange(h)}: ${h > nowHour ? 'not yet' : formatMoney(t)}${yesterday ? `, yesterday ${formatMoney(yv)}` : ''}`}
                aria-pressed={active}
                className={cn('relative flex h-full min-w-0 flex-1 items-end justify-center rounded-t-[4px] border-0 bg-transparent p-0', active && 'bg-subtle')}>
                {yesterday && yv > 0 && <span className="absolute bottom-0 left-0 right-0 rounded-t-[4px] bg-tray ring-1 ring-inset ring-line" style={{ height: `${(yv / max) * 100}%` }} />}
                {t > 0 && <span className={cn('relative w-[60%] rounded-t-[4px]', active ? 'bg-brand' : 'bg-brand/80')} style={{ height: `${Math.max(3, (t / max) * 100)}%` }} />}
                {h === nowHour && <span className="absolute -bottom-1 h-1 w-1 rounded-full bg-brand" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex border-t border-line pt-1 text-[11px] text-ink-3" aria-hidden="true">
          {hours.map((h, i) => <span key={h} className="min-w-0 flex-1 text-center">{i % 3 === 0 ? hourLabel(h) : ''}</span>)}
        </div>
      </div>
      {capped && <p className="m-0 mt-2 text-[12px] text-ink-3">Showing the first 5,000 sales of the day.</p>}
    </Card>
  );
}
