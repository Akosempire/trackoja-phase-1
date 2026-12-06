// How today's money came in: one bar split by payment method, then cash.
import { Link } from 'react-router-dom';
import { formatMoney } from '../../utils/format';
import { MoneyFigure } from './MoneyFigure';

import { paymentColour as colour, paymentLabel as label } from '../../utils/payment-methods';

export function MoneyIn({ methods, canTill }: { methods: { method: string; amount: number }[]; canTill: boolean }) {
  const rows = [...methods].filter((m) => m.amount > 0).sort((a, b) => b.amount - a.amount);
  const total = rows.reduce((a, m) => a + m.amount, 0);
  const cash = rows.find((m) => m.method === 'cash')?.amount ?? 0;
  return (
    <section className="home-money min-w-0 rounded-xl border border-line bg-surface p-5 shadow-card" aria-label="Money in today">
      <p className="m-0 text-[13px] font-medium text-ink-2">Money in today</p>
      <p className="m-0 mt-2"><MoneyFigure value={total} size="md" /></p>
      {total > 0 && (
        <>
          <div className="mt-4 flex h-2 gap-[2px] overflow-hidden rounded-full" aria-hidden="true">
            {rows.map((m) => <span key={m.method} className="h-full first:rounded-l-full last:rounded-r-full" style={{ width: `${(m.amount / total) * 100}%`, background: colour(m.method) }} />)}
          </div>
          <ul className="m-0 mt-3 list-none space-y-1.5 p-0 text-[13px]">
            {rows.map((m) => (
              <li key={m.method} className="flex items-center gap-2">
                <span className="size-2 shrink-0 rounded-full" style={{ background: colour(m.method) }} aria-hidden="true" />
                <span className="flex-1 text-ink-2">{label(m.method)}</span>
                <span className="tabular-nums text-ink">{formatMoney(m.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3">
        <div className="min-w-0">
          <p className="m-0 text-[12px] text-ink-3">Cash taken</p>
          <p className="m-0 text-[15px] tabular-nums text-ink">{formatMoney(cash)}</p>
        </div>
        {canTill && <Link to="/till" className="shrink-0 rounded-full bg-tray px-3.5 py-1.5 text-[13px] font-medium text-ink no-underline hover:bg-hover">Open till</Link>}
      </div>
    </section>
  );
}
