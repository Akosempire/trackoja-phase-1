// The last few sales, newest first: who, how much, when.
import { Link } from 'react-router-dom';
import type { Sale } from '../../types';
import { formatMoney } from '../../utils/format';

function when(iso: string) {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit' });
  return today ? time : `${d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}, ${time}`;
}

export function RecentSales({ sales }: { sales: Sale[] }) {
  return (
    <section className="home-recent min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card" aria-labelledby="recent-sales-title">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="recent-sales-title" className="m-0 text-[15px] font-semibold text-ink">Recent sales</h2>
        <Link to="/sales/history" className="tap text-[13px] font-semibold text-brand-ink no-underline">See all</Link>
      </div>
      {sales.length === 0 ? <p className="m-0 text-sm text-ink-3">No sales yet.</p> : (
        <ul className="m-0 -mx-1 list-none p-0">
          {sales.slice(0, 4).map((s) => {
            const name = s.customerName?.trim() || 'Walk-in customer';
            return (
              <li key={s.id}>
                <Link to={`/sales/${s.id}`} className="flex min-h-14 items-center gap-3 rounded-lg px-1 py-2 text-inherit no-underline hover:bg-subtle">
                  <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-tray text-[13px] font-semibold text-ink-2" aria-hidden="true">{name[0].toUpperCase()}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-ink">{name}</span>
                    <span className="block truncate text-xs text-ink-3">{s.saleNumber} · {when(s.createdAt)}</span>
                  </span>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-success">{formatMoney(s.total)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
