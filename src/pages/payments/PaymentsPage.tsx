import { useSearchParams } from 'react-router-dom';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { useCallback, useEffect, useState } from 'react';
import { Link, useRefreshOnDrawerClose } from '../../routes/nav';
import { useBusinessContext } from '../../contexts/BusinessContext';
import { recordSaleAction } from '../../utils/business-language';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { SaleService } from '../../services/sale.service';
import { Button } from '../../components/ui/Button';
import { PageLoader } from '../../components/ui/PageLoader';
import { SectionState, StateBlock } from '../../components/ui/StateBlock';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { useToast } from '../../components/ui/Toast';
import { Card, CardHead, Page, PageHeader, Pill, btn, cn, inputClass } from '../../components/kit';
import { DownloadIcon, SearchIcon } from '../../components/icons';
import { formatDateTime, formatMoney } from '../../utils/format';
import { MerchantPaymentService, type MerchantAttempt } from '../../services/merchantPayment.service';
import type { PendingSalePayment, RecentRefund } from '../../types';
import { errorMessage, errorDetail } from '../../utils/errors';

/** The status tabs and which payment states each one shows */
type StatusTab = 'all' | 'check' | 'paid' | 'failed';
const STATUS_TABS: Record<Exclude<StatusTab, 'all'>, string[]> = {
  check: ['sending', 'pending', 'unresolved', 'reconciliation_required'],
  paid: ['successful'],
  failed: ['failed', 'cancelled'],
};

export default function PaymentsPage() {
  const { profile } = useAuth();
  const { category } = useBusinessContext();
  const { loading: permsLoading, hasPermission } = usePermissions();
  const storeId = profile?.currentStoreId;
  const toast = useToast();
  const canReview = hasPermission('sales:refund');

  const [pending, setPending] = useState<PendingSalePayment[]>([]);
  const [refunds, setRefunds] = useState<RecentRefund[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [attempts, setAttempts] = useState<MerchantAttempt[]>([]);
  const [attemptSearch, setAttemptSearch] = useState('');
  // one row of tabs instead of a status dropdown and a panel of filters; search covers the rest
  const [params, setParams] = useSearchParams();
  const attemptStatus: StatusTab = (['check', 'paid', 'failed'] as const).find((t) => t === params.get('show')) ?? 'all';
  const setAttemptStatus = (v: StatusTab) => { const next = new URLSearchParams(params); if (v === 'all') next.delete('show'); else next.set('show', v); setParams(next, { replace: true }); };
  const [attemptError, setAttemptError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!storeId) {
      setLoading(false);
      setError('Choose a store to see its payments.');
      return;
    }
    setLoading(true);
    setError(null);
    setPending([]);
    setRefunds([]);
    setAttempts([]);
    setAttemptError(null);
    try {
      const [pendingData, refundsData, attemptData] = await Promise.all([
        canReview ? SaleService.getPendingPayments(storeId) : Promise.resolve([]),
        canReview ? SaleService.getRecentRefunds(storeId) : Promise.resolve([]),
        MerchantPaymentService.attempts(storeId).catch((cause) => {
          setAttemptError(errorMessage(cause, 'load POS payments'));
          return [];
        }),
      ]);
      setPending(pendingData);
      setRefunds(refundsData);
      setAttempts(attemptData);
    } catch (err) {
      setError(errorMessage(err, 'load payments'));
    } finally {
      setLoading(false);
    }
  }, [storeId, canReview]);
  useRefreshOnDrawerClose(load);

  useEffect(() => {
    void load();
  }, [load]);

  const handleVerify = async (paymentId: string, status: 'verified' | 'rejected') => {
    setActingId(paymentId);
    setError(null);
    try {
      await SaleService.verifySalePayment(paymentId, status);
      toast.success(status === 'verified' ? 'Payment verified' : 'Payment rejected');
      await load();
    } catch (err: unknown) {
      toast.error('Payment update failed', { description: (err as Error)?.message });
    } finally {
      setActingId(null);
    }
  };

  const checkAttempt = async (attemptId: string) => {
    setActingId(attemptId);
    try {
      const result = await MerchantPaymentService.check(attemptId);
      toast.info(result.attempt.status === 'successful' ? 'Payment verified' :
        result.message ?? `Payment status: ${result.attempt.status.replaceAll('_', ' ')}`);
      await load();
    } catch (cause) {
      toast.error("Couldn't check the payment", { description: errorDetail(cause) });
    } finally { setActingId(null); }
  };

  const filteredAttempts = attempts.filter((attempt) => {
    if (attemptStatus !== 'all' && !STATUS_TABS[attemptStatus].includes(attempt.status)) return false;
    const query = attemptSearch.trim().toLowerCase();
    return !query || [attempt.merchantReference, attempt.providerReference, attempt.terminalLastFour,
      attempt.saleId, attempt.saleNumber, attempt.customerName, attempt.initiatorName,
      attempt.actualPaymentMethod ?? attempt.paymentMethod]
      .some((value) => String(value ?? '').toLowerCase().includes(query));
  });

  const exportVisible = () => {
    const fields = ['TrackOja reference', 'Provider reference', 'Sale', 'Customer', 'Cashier', 'Terminal',
      'Amount NGN', 'Method', 'Status', 'Provider status', 'Created'];
    const quote = (value: unknown) => {
      const raw = String(value ?? '');
      const safe = /^[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replaceAll('"', '""')}"`;
    };
    const rows = filteredAttempts.map((attempt) => [attempt.merchantReference, attempt.providerReference,
      attempt.saleNumber, attempt.customerName, attempt.initiatorName, attempt.terminalLastFour,
      attempt.expectedAmount, attempt.actualPaymentMethod ?? attempt.paymentMethod,
      attempt.status, attempt.providerStatus, attempt.initiatedAt]);
    const csv = [fields, ...rows].map((row) => row.map(quote).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'trackoja-moniepoint-visible-transactions.csv'; link.click();
    URL.revokeObjectURL(url);
  };

  if (permsLoading) return <PageLoader />;

  const reviewable = ['sending', 'pending', 'unresolved', 'reconciliation_required'];
  const needsReconciliation = attempts.filter((attempt) => ['unresolved', 'reconciliation_required'].includes(attempt.status)).length;
  const methodLabel = (method: string) => method === 'any' ? 'Card or transfer' : method.replaceAll('_', ' ').replace(/^\w/, (c) => c.toUpperCase());
  const toCheck = attempts.filter((a) => STATUS_TABS.check.includes(a.status)).length;
  const cols = 'md:grid-cols-[minmax(0,1.6fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.8fr)_120px]';

  return (
    <Page>
      <PageHeader
        title="Customer payments"
        subtitle="POS payment requests, payments to check, and refunds"
        actions={<>
          <Link className={btn('outline')} to="/settings/payments/moniepoint">POS settings</Link>
        </>}
      />

      <SectionState loading={loading} error={error} onRetry={load}>
        <div className="flex flex-col gap-4 lg:gap-6">
          {canReview && needsReconciliation > 0 && (
            <section className="flex flex-col gap-3 rounded-xl bg-warn-soft px-4 py-3.5 text-warn-ink sm:flex-row sm:items-center sm:justify-between sm:px-5" aria-label="POS payments to check">
              <div className="min-w-0">
                <h2 className="m-0 text-sm font-semibold">{needsReconciliation === 1 ? 'A POS payment needs checking' : `${needsReconciliation} POS payments need checking`}</h2>
                <p className="m-0 mt-0.5 text-[13px]">
                  We don't know yet if the customer paid. Don't take the money again until you've checked.
                </p>
                <p className="m-0 mt-1 text-xs">Use Check status below. If Moniepoint shows the customer paid but the sale is still waiting, contact support with both payment references.</p>
              </div>
              <Button variant="outline" className="btn-sm shrink-0 self-start sm:self-center" onClick={() => { setAttemptStatus('check'); document.getElementById('pos-transactions-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>Review</Button>
            </section>
          )}

          <Card padded={false} aria-labelledby="pos-transactions-title">
            <div className="px-4 pt-4 sm:px-5 sm:pt-5">
              <CardHead title={<span id="pos-transactions-title">Moniepoint POS payments</span>}
                hint="The last 100 requests in this store. A sale only completes when Moniepoint confirms the payment."
                action={canReview && filteredAttempts.length > 0
                  ? <Button variant="outline" className="btn-sm shrink-0" onClick={exportVisible} aria-label="Download these payments"><DownloadIcon width={15} height={15} />Export</Button>
                  : undefined} />
              <div className="flex flex-col gap-3 sm:flex-row">
                <div className="min-w-0 flex-1">
                  <label className="sr-only" htmlFor="payment-search">Search reference, terminal, or sale</label>
                  <div className="relative">
                    <SearchIcon width={17} height={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
                    <input id="payment-search" type="search" className={cn(inputClass, 'pl-9')} aria-label="Search payments"
                      placeholder="Search reference, terminal, or sale" value={attemptSearch} onChange={(event) => setAttemptSearch(event.target.value)} />
                  </div>
                </div>
              </div>
              <div className="mt-3">
                <SegmentedControl label="Status" value={attemptStatus} onChange={setAttemptStatus}
                  options={[{ value: 'all', label: 'All' }, { value: 'check', label: toCheck ? `To check · ${toCheck}` : 'To check' }, { value: 'paid', label: 'Paid' }, { value: 'failed', label: 'Failed' }]} />
              </div>
            </div>

            <div className="mt-4">
              {attemptError ? <div className="px-4 pb-4 sm:px-5"><StateBlock variant="error" title="POS transactions unavailable" body={attemptError}
                actions={<Button variant="outline" className="btn-sm" onClick={load}>Try again</Button>} /></div> :
              attempts.length === 0 ? <div className="px-4 pb-4 sm:px-5"><StateBlock title="No POS payments yet"
                body="Payments you send to a Moniepoint terminal from the sell screen show here."
                actions={hasPermission('sales:create') ? <Link className={btn('primary', 'sm')} to="/sales/checkout">{recordSaleAction(category)}</Link> : undefined} /></div> :
              filteredAttempts.length === 0 ? <div className="px-4 pb-4 sm:px-5"><StateBlock title="No matching transactions" body="Try a different reference or status." /></div> :
              <>
                <div className={cn('hidden gap-4 border-y border-line bg-subtle px-5 py-2.5 text-xs font-semibold uppercase tracking-[.06em] text-ink-3 md:grid', cols)} aria-hidden="true">
                  <span>Reference</span><span>Sale</span><span>Status</span><span className="text-right">Amount</span><span />
                </div>
                <ul className="m-0 list-none divide-y divide-line border-t border-line p-0 md:border-t-0" aria-label="POS payment requests">
                  {filteredAttempts.map((attempt) => (
                    <li key={attempt.id} className={cn('grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-3 sm:px-5', cols)}>
                      <div className="min-w-0">
                        <Link className="block truncate font-mono text-[13px] font-medium text-ink no-underline hover:text-brand-ink hover:underline" to={`/payments/transactions/${attempt.id}`}>{attempt.merchantReference}</Link>
                        <p className="m-0 mt-0.5 truncate text-xs text-ink-3">
                          {attempt.providerReference ? <>Moniepoint ref: <span className="font-mono">{attempt.providerReference}</span></> : 'No Moniepoint reference yet'}
                          {attempt.environment === 'sandbox' && <> · <span className="font-semibold text-warn-ink">Test mode</span></>}
                        </p>
                      </div>
                      <div className="col-start-1 row-start-2 min-w-0 md:col-auto md:row-auto">
                        <p className="m-0 truncate text-[13px] text-ink-2">
                          {attempt.saleNumber ? <>Sale <span className="tabular-nums">#{attempt.saleNumber}</span></> : '—'}
                          {attempt.customerName && ` · ${attempt.customerName}`}
                        </p>
                        <p className="m-0 mt-0.5 truncate text-xs text-ink-3">
                          {methodLabel(attempt.actualPaymentMethod ?? attempt.paymentMethod)} · {formatDateTime(attempt.initiatedAt)}
                        </p>
                      </div>
                      <div className="col-start-2 row-start-2 flex justify-end md:col-auto md:row-auto md:justify-start"><StatusBadge status={attempt.status} dot /></div>
                      <div className="col-start-2 row-start-1 text-right text-sm font-semibold tabular-nums text-ink md:col-auto md:row-auto">{formatMoney(attempt.expectedAmount)}</div>
                      <div className={cn('col-span-2 md:col-span-1 md:flex md:justify-end', !reviewable.includes(attempt.status) && 'hidden')}>
                        {reviewable.includes(attempt.status)
                          ? <Button variant="outline" className="btn-sm mt-1 w-full md:mt-0 md:w-auto" loading={actingId === attempt.id} onClick={() => checkAttempt(attempt.id)}>Check status</Button>
                          : <Link className={btn('ghost', 'sm')} to={`/payments/transactions/${attempt.id}`}>View</Link>}
                      </div>
                    </li>
                  ))}
                </ul>
              </>}
            </div>
          </Card>

          {canReview && (
            <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
              <Card padded={false} className="overflow-hidden" aria-labelledby="pending-payments-title">
                <div className="px-4 pb-3 pt-4 sm:px-5 sm:pt-5">
                  <h2 id="pending-payments-title" className="m-0 text-[14px] font-medium text-ink">Payments to check</h2>
                  <p className="m-0 mt-0.5 text-[13px] text-ink-3">Transfers and POS payments to confirm against your bank or POS alert</p>
                </div>
                {pending.length === 0 ? (
                  <div className="px-4 pb-4 sm:px-5"><StateBlock compact title="All payments checked" body="Payments you need to confirm show here." /></div>
                ) : (
                  <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
                    {pending.map((payment) => (
                      <li key={payment.id} className="px-4 py-3 sm:px-5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <Link to={`/sales/${payment.saleId}`} className="text-sm font-medium text-ink no-underline hover:underline">
                              Sale #{payment.saleNumber}
                            </Link>
                            <p className="m-0 mt-0.5 truncate text-xs text-ink-3">
                              {methodLabel(payment.method)} · {formatDateTime(payment.createdAt)}
                            </p>
                            {payment.reference && <p className="m-0 mt-0.5 truncate text-xs text-ink-2">Ref: <span className="font-mono">{payment.reference}</span></p>}
                          </div>
                          <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">{formatMoney(payment.amount)}</span>
                        </div>
                        <div className="mt-2.5 flex gap-2">
                          <Button
                            variant="outline"
                            className="btn-sm"
                            loading={actingId === payment.id}
                            onClick={() => handleVerify(payment.id, 'verified')}
                          >
                            Confirm
                          </Button>
                          <Button
                            variant="ghost"
                            className="btn-sm"
                            loading={actingId === payment.id}
                            onClick={() => handleVerify(payment.id, 'rejected')}
                          >
                            Reject
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card padded={false} className="overflow-hidden" aria-labelledby="recent-refunds-title">
                <div className="px-4 pb-3 pt-4 sm:px-5 sm:pt-5">
                  <h2 id="recent-refunds-title" className="m-0 text-[14px] font-medium text-ink">Recent refunds</h2>
                  <p className="m-0 mt-0.5 text-[13px] text-ink-3">Each refund and the sale it came from</p>
                </div>
                {refunds.length === 0 ? (
                  <div className="px-4 pb-4 sm:px-5"><StateBlock compact title="No refunds yet" body="Refunds show here." /></div>
                ) : (
                  <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
                    {refunds.map((refund) => (
                      <li key={refund.id}>
                        <Link to={`/sales/${refund.saleId}`} className="flex items-start justify-between gap-3 px-4 py-3 text-inherit no-underline transition-colors hover:bg-subtle sm:px-5">
                          <span className="min-w-0">
                            <span className="block text-sm font-medium text-ink">Sale #{refund.saleNumber}</span>
                            <span className="block truncate text-xs text-ink-2">{refund.reason}</span>
                            <span className="block truncate text-xs text-ink-3">
                              {formatDateTime(refund.createdAt)}
                              {refund.createdByEmail && ` · ${refund.createdByEmail}`}
                            </span>
                          </span>
                          <span className="flex shrink-0 flex-col items-end gap-1">
                            <span className="text-sm font-semibold tabular-nums text-ink">{formatMoney(refund.amount)}</span>
                            <Pill>{methodLabel(refund.method)}</Pill>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          )}
        </div>
      </SectionState>
    </Page>
  );
}
