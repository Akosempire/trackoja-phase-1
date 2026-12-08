// /admin/billing: money that came in, and the plans shops can buy. A plan's new
// prices only reach the landing page and checkout once you publish them.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, CardHead, Page, PageHeader, btn, cn, inputClass } from '../../components/kit';
import { PlatformAdminService, type ProductPlan } from '../../services/platformAdmin.service';
import { formatDate, formatMoney, formatMoneyMinor, formatRelative } from '../../utils/format';
import { LoadState, StatusPill, useLoad } from './adminUi';

const PAY_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'success', label: 'Paid' },
  { id: 'pending', label: 'Waiting' },
  { id: 'failed', label: 'Failed' },
] as const;

const PRODUCT = 'trackoja';

export default function AdminBilling() {
  const [payStatus, setPayStatus] = useState<string>('all');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => { const t = window.setTimeout(() => setSearch(typed.trim()), 300); return () => window.clearTimeout(t); }, [typed]);
  const payments = useLoad(() => PlatformAdminService.listCommercialTransactions({ limit: 100, status: payStatus, search: search || undefined }), [payStatus, search], 'load payments');
  const plans = useLoad(() => PlatformAdminService.listPlans(PRODUCT), [], 'load plans');

  const unpublished = (p: ProductPlan) => p.publishedAt === null || (p.publishedAt && p.updatedAt && p.updatedAt > p.publishedAt);

  return (
    <Page width="wide">
      <PageHeader eyebrow="Billing and plans" title="Money in, and what shops pay" />

      <Card>
        <CardHead title="Plans" hint="What shops see on the website and at checkout." />
        <LoadState loading={plans.loading && !plans.data} error={plans.error} onRetry={plans.reload} />
        {plans.data && (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[...plans.data].sort((a, b) => a.sortOrder - b.sortOrder).map((p) => (
              <div key={p.key} className="flex flex-col rounded-lg border border-line p-4">
                <div className="flex items-start justify-between gap-2"><span className="text-[15px] font-medium text-ink">{p.name}</span><StatusPill status={p.status} /></div>
                <p className="m-0 mt-3 text-[20px] font-medium tabular-nums text-ink">{p.monthlyPrice != null ? formatMoney(p.monthlyPrice) : 'Custom'}<span className="text-[13px] font-normal text-ink-3">{p.monthlyPrice != null ? ' / month' : ''}</span></p>
                <p className="m-0 text-[13px] text-ink-3">{p.annualPrice != null ? `${formatMoney(p.annualPrice)} a year` : 'No yearly price'} · {p.userLimit != null ? `up to ${p.userLimit} users` : 'any number of users'}</p>
                <p className="m-0 mt-2 text-[12.5px] text-ink-3">{p.subscriberCount} {p.subscriberCount === 1 ? 'shop' : 'shops'} on it</p>
                {unpublished(p) && <p className="m-0 mt-2 rounded-md bg-warn-soft px-2 py-1.5 text-[12.5px] text-warn-ink">Changes not on the website yet</p>}
                <p className="m-0 mt-1 text-[12.5px] text-ink-3">{p.features.length} {p.features.length === 1 ? 'thing' : 'things'} included</p>
                <div className="mt-auto pt-4"><Link to={`/admin/billing/plans/${p.key}`} className={btn('outline', 'sm')}>Open plan</Link></div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="mt-4" padded={false}>
        <div className="p-5 pb-0"><CardHead title="Payments" hint="Every checkout, newest first." /></div>
        <div className="flex flex-col gap-3 px-5 pb-4 sm:flex-row sm:items-center">
          <input type="search" className={cn(inputClass, 'h-10 sm:max-w-[300px]')} placeholder="Search business or reference" aria-label="Search payments" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <div className="flex gap-1 rounded-md bg-tray p-0.5" role="group" aria-label="Filter payments">
            {PAY_FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={payStatus === f.id} onClick={() => setPayStatus(f.id)}
                className={cn('h-8 rounded px-3 text-[13px]', payStatus === f.id ? 'bg-surface font-medium text-ink shadow-[0_0_0_1px_var(--color-line)]' : 'text-ink-2 hover:text-ink')}>{f.label}</button>
            ))}
          </div>
        </div>
        <div className="px-5"><LoadState loading={payments.loading && !payments.data} error={payments.error} onRetry={payments.reload} /></div>
        {payments.data && (payments.data.length === 0
          ? <p className="m-0 px-5 pb-6 text-[13px] text-ink-3">No payments match.</p>
          : (
            <div className="overflow-x-auto border-t border-line">
              <table className="w-full min-w-[760px] border-collapse text-left text-[13.5px]">
                <thead><tr className="border-b border-line">{['Business', 'Plan', 'Amount', 'Status', 'When', 'Reference'].map((h) => <th key={h} scope="col" className="label-mono px-4 py-2.5 font-medium">{h}</th>)}</tr></thead>
                <tbody>
                  {payments.data.map((t) => (
                    <tr key={t.reference} className="border-b border-line last:border-0 hover:bg-subtle">
                      <td className="px-4 py-2.5"><Link to={`/admin/businesses/${t.orgId}`} className="text-ink no-underline hover:text-brand-ink">{t.businessName}</Link>{t.isTestData && <span className="ml-2 text-[12px] text-ink-3">test</span>}</td>
                      <td className="px-4 py-2.5 text-ink-2">{t.planName ?? '—'}{t.billingCycle ? ` · ${t.billingCycle === 'annual' ? 'yearly' : t.billingCycle}` : ''}</td>
                      <td className="px-4 py-2.5 tabular-nums text-ink">{formatMoneyMinor(t.amountMinor, t.currency)}</td>
                      <td className="px-4 py-2.5"><StatusPill status={t.status} />{t.failureReason && <span className="mt-0.5 block max-w-[220px] truncate text-[12px] text-ink-3" title={t.failureReason}>{t.failureReason}</span>}</td>
                      <td className="px-4 py-2.5 text-ink-2" title={formatDate(t.paidAt ?? t.createdAt)}>{formatRelative(t.paidAt ?? t.createdAt)}</td>
                      <td className="px-4 py-2.5 font-mono text-[12px] text-ink-3">{t.reference}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </Card>

    </Page>
  );
}
