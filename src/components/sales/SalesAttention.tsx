// What needs the cashier or manager at the top of Sales: offline sales the
// server refused, offline sales not sent yet, and payments to check. Only
// shows what applies; nothing at all on a normal day.
import { useEffect, useState } from 'react';
import { Link } from '../../routes/nav';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/Confirm';
import { Card, Pill, btn } from '../kit';
import { OfflineSalesService, type PendingSale, type RefusedSale } from '../../services/offlineSales.service';
import { SaleService } from '../../services/sale.service';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { formatMoney } from '../../utils/format';

export function SalesAttention({ storeId, canVerifyPayments }: { storeId: string; canVerifyPayments: boolean }) {
  const askConfirm = useConfirm();
  const online = useOnlineStatus();
  const [refused, setRefused] = useState<RefusedSale[]>([]);
  const [unsent, setUnsent] = useState<PendingSale[]>([]);
  const [toCheck, setToCheck] = useState<{ count: number; total: number }>({ count: 0, total: 0 });
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    const refresh = () => { setUnsent(OfflineSalesService.getPendingSales(storeId)); setRefused(OfflineSalesService.getRefusedSales(storeId)); };
    refresh();
    return OfflineSalesService.subscribe(refresh);
  }, [storeId]);

  useEffect(() => {
    if (!canVerifyPayments) return;
    let live = true;
    // a failed lookup just shows nothing here
    Promise.resolve().then(() => SaleService.getPendingPayments(storeId))
      .then((rows) => { if (live) setToCheck({ count: rows.length, total: rows.reduce((s, r) => s + Number(r.amount ?? 0), 0) }); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [storeId, canVerifyPayments]);

  const sendNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try { await OfflineSalesService.flushPendingSales(storeId); } finally { setSyncing(false); }
  };
  const remove = async (sale: RefusedSale) => {
    if (!(await askConfirm({ title: 'Remove this sale?', consequence: `It won't be recorded, and its ${formatMoney(sale.total)} won't show in your sales or stock.`, confirmLabel: 'Remove sale', danger: true }))) return;
    OfflineSalesService.removeRefusedSale(sale.id);
  };

  return (
    <>
      {toCheck.count > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn/30 bg-warn-soft px-4 py-3 lg:mb-6" role="status">
          <p className="m-0 text-[13.5px] text-ink">
            <span className="font-medium">{toCheck.count} {toCheck.count === 1 ? 'payment' : 'payments'} to check</span>
            <span className="text-ink-2"> · {formatMoney(toCheck.total)} not confirmed against your bank or POS yet</span>
          </p>
          <Link className={btn('outline', 'sm')} to="/payments">Check payments</Link>
        </div>
      )}

      {refused.length > 0 && (
        <Card className="mb-4 lg:mb-6" padded={false} aria-labelledby="refused-title">
          <div className="px-4 pt-4 sm:px-5 [&>.card-head]:mb-0">
            <div className="card-head">
              <h2 id="refused-title" className="m-0 text-[14px] font-medium text-ink">Sales to check</h2>
              <p className="m-0 mt-0.5 text-[13px] text-ink-3">Made offline, but not recorded. Fix the reason, then send again.</p>
            </div>
          </div>
          <ul className="m-0 list-none divide-y divide-line p-0">
            {refused.map((sale) => (
              <li key={sale.id} className="px-4 py-3 sm:px-5">
                <span className="block text-sm font-medium text-ink">{sale.itemCount} item{sale.itemCount === 1 ? '' : 's'} · {formatMoney(sale.total)}</span>
                <span className="block text-xs text-ink-3">Made {new Date(sale.createdAt).toLocaleString()}</span>
                <span className="mt-1 block text-[13px] text-danger">{sale.reason}</span>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button variant="outline" className="btn-sm" onClick={() => { OfflineSalesService.retryRefusedSale(sale.id); void sendNow(); }}>Send again</Button>
                  <Button variant="ghost" className="btn-sm" onClick={() => void remove(sale)}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {unsent.length > 0 && (
        <Card className="mb-4 lg:mb-6" padded={false} aria-labelledby="unsent-title">
          <div className="px-4 pt-4 sm:px-5 [&>.card-head]:mb-0">
            <div className="card-head flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 id="unsent-title" className="m-0 text-[14px] font-medium text-ink">Sales not sent yet</h2>
                <p className="m-0 mt-0.5 text-[13px] text-ink-3">{online ? 'Saved while you were offline. Send them now to add them to your records.' : "They'll send by themselves when you're back online."}</p>
              </div>
              {online && <Button variant="outline" className="btn-sm" onClick={() => void sendNow()} loading={syncing}>Send now</Button>}
            </div>
          </div>
          <ul className="m-0 list-none divide-y divide-line p-0">
            {unsent.map((sale) => (
              <li key={sale.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-ink">{sale.itemCount} item{sale.itemCount === 1 ? '' : 's'}</span>
                  <span className="block truncate text-xs text-ink-3">Saved offline · {new Date(sale.createdAt).toLocaleString()}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <Pill tone="warn">Not sent</Pill>
                  <span className="text-sm font-semibold tabular-nums text-ink">{formatMoney(sale.total)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
