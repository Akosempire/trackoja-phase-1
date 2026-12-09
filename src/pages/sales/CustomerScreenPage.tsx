// /customer-screen: what the customer sees while the cashier rings up the
// sale, on a second screen. Everything comes from the till on this device
// (src/utils/customerDisplay.ts); this page loads no shop data itself, so it
// needs no sign-in and can never show more than the till sends.
import { useEffect, useState } from 'react';
import { APP_NAME } from '../../config/brand';
import { formatMoney } from '../../utils/format';
import { listenToTill, type DisplayState } from '../../utils/customerDisplay';
import { quantityOf } from '../../utils/units';

export default function CustomerScreenPage() {
  const [state, setState] = useState<DisplayState | null>(null);

  useEffect(() => listenToTill(setState), []);

  // keep the screen on while it faces customers
  useEffect(() => {
    let lock: { release(): Promise<void> } | null = null;
    const ask = () => {
      const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
      wl?.request('screen').then((l) => { lock = l; }).catch(() => undefined);
    };
    ask();
    const again = () => { if (document.visibilityState === 'visible') ask(); };
    document.addEventListener('visibilitychange', again);
    return () => { document.removeEventListener('visibilitychange', again); void lock?.release().catch(() => undefined); };
  }, []);

  useEffect(() => { document.title = state && state.kind !== 'idle' ? `${formatMoney(state.total)} · ${APP_NAME}` : APP_NAME; }, [state]);

  return (
    <main className="flex min-h-dvh flex-col bg-canvas text-ink">
      {!state && <Centre title="Customer screen" body="Waiting for the till. Keep the Sell screen open on this device." />}
      {state?.kind === 'idle' && <Centre title={`Welcome to ${state.store}`} body="Your items show here as they're added." />}
      {state?.kind === 'cart' && (state.lines.length === 0
        ? <Centre title={`Welcome to ${state.store}`} body="Your items show here as they're added." />
        : <Cart state={state} />)}
      {state?.kind === 'paid' && (
        <Centre title="Paid. Thank you." body={state.change > 0 ? `Your change: ${formatMoney(state.change)}` : `Thank you for shopping at ${state.store}.`} tone="success" />
      )}
      <p className="m-0 px-6 pb-4 text-center text-[12px] text-ink-3">{APP_NAME}</p>
    </main>
  );
}

function Centre({ title, body, tone }: { title: string; body: string; tone?: 'success' }) {
  return (
    <section className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      {tone === 'success' && <span aria-hidden="true" className="mb-2 inline-flex size-20 items-center justify-center rounded-full bg-success-soft text-[40px] text-success-ink">✓</span>}
      <h1 className="m-0 font-serif text-[clamp(32px,5vw,56px)] font-normal leading-tight tracking-[-0.5px]">{title}</h1>
      <p className="m-0 max-w-xl text-[clamp(16px,2vw,22px)] text-ink-2">{body}</p>
    </section>
  );
}

function Cart({ state }: { state: Extract<DisplayState, { kind: 'cart' }> }) {
  const transfer = state.method === 'transfer' && state.payTo;
  return (
    <section className="grid flex-1 gap-6 p-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,420px)] lg:p-10">
      <div className="flex min-h-0 flex-col rounded-2xl border border-line bg-surface">
        <h1 className="m-0 border-b border-line px-6 py-4 text-[15px] font-medium text-ink-2">{state.store}</h1>
        <ol className="m-0 flex-1 list-none divide-y divide-line overflow-y-auto p-0" aria-label="Items">
          {state.lines.map((l, i) => (
            <li key={i} className="flex items-baseline justify-between gap-4 px-6 py-3.5 text-[clamp(16px,1.6vw,20px)]">
              <span className="min-w-0">
                <span className="block truncate font-medium text-ink">{l.name}</span>
                <span className="block text-[0.8em] text-ink-3">{quantityOf(l.quantity, l.unit)}</span>
              </span>
              <span className="shrink-0 tabular-nums">{formatMoney(l.total)}</span>
            </li>
          ))}
        </ol>
      </div>
      <aside className="flex flex-col gap-4">
        <div className="rounded-2xl border border-line bg-surface p-6">
          {(state.discount > 0 || state.tax > 0) && (
            <dl className="m-0 mb-4 grid gap-1.5 text-[15px] text-ink-2">
              <div className="flex justify-between"><dt>Subtotal</dt><dd className="m-0 tabular-nums">{formatMoney(state.subtotal)}</dd></div>
              {state.discount > 0 && <div className="flex justify-between"><dt>Discount</dt><dd className="m-0 tabular-nums">−{formatMoney(state.discount)}</dd></div>}
              {state.tax > 0 && <div className="flex justify-between"><dt>Tax</dt><dd className="m-0 tabular-nums">{formatMoney(state.tax)}</dd></div>}
            </dl>
          )}
          <p className="m-0 text-[14px] font-medium uppercase tracking-wide text-ink-3">Total</p>
          <p className="m-0 font-serif text-[clamp(44px,6vw,72px)] leading-none tabular-nums" aria-live="polite">{formatMoney(state.total)}</p>
        </div>
        {transfer && state.payTo && (
          <div className="rounded-2xl border border-brand/30 bg-brand-soft p-6">
            <p className="m-0 text-[14px] font-medium uppercase tracking-wide text-brand-ink">Pay by transfer</p>
            <p className="m-0 mt-3 text-[18px] text-ink">{state.payTo.bank}</p>
            <p className="m-0 mt-1 font-mono text-[clamp(28px,3.5vw,40px)] font-semibold tracking-wider tabular-nums text-ink">{state.payTo.number}</p>
            <p className="m-0 mt-1 text-[18px] text-ink-2">{state.payTo.name}</p>
            <p className="m-0 mt-4 text-[14px] text-ink-3">Show the cashier your transfer when it's done.</p>
          </div>
        )}
      </aside>
    </section>
  );
}
