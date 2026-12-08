// /admin: how the business is doing, and what needs you today.
import { Link } from 'react-router-dom';
import { Card, CardHead, Page, PageHeader, Stat } from '../../components/kit';
import { PlatformAdminService } from '../../services/platformAdmin.service';
import { daysUntil, formatDate, formatMoney, formatMoneyMinor, formatNumber, formatRelative } from '../../utils/format';
import { useAuth } from '../../contexts/AuthContext';
import { LoadState, StatusPill, useLoad } from './adminUi';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export default function AdminOverview() {
  const { profile } = useAuth();
  const overview = useLoad(() => PlatformAdminService.getOverview(), [], 'load the overview');
  const activity = useLoad(() => PlatformAdminService.getActivityTotals(), [], 'load the totals');
  const businesses = useLoad(() => PlatformAdminService.listBusinesses({ limit: 200 }), [], 'load businesses');
  const payments = useLoad(() => PlatformAdminService.listCommercialTransactions({ limit: 6 }), [], 'load payments');

  const o = overview.data;
  const all = (businesses.data ?? []).filter((b) => !b.isSandbox);
  const trialsEnding = all
    .filter((b) => b.entitlementStatus === 'trialing' && b.trialEndsAt && (daysUntil(b.trialEndsAt) ?? 99) <= 7 && (daysUntil(b.trialEndsAt) ?? -1) >= 0)
    .sort((a, b) => (a.trialEndsAt ?? '').localeCompare(b.trialEndsAt ?? ''));
  const newest = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);

  return (
    <Page>
      <PageHeader eyebrow="Overview" title={`${greeting()}${profile?.firstName ? `, ${profile.firstName}` : ''}`} subtitle="How TrackOja is doing, and what needs you today." />

      <p className="label-mono m-0 mb-2">On TrackOja so far</p>
      <LoadState loading={activity.loading && !activity.data} error={activity.error} onRetry={activity.reload} />
      {activity.data && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="People using it" value={formatNumber(activity.data.people)} hint={`${formatNumber(activity.data.peopleSelling30d)} sold something this month`} />
          <Stat label="Sales processed" value={formatNumber(activity.data.salesCount)} hint={`${formatNumber(activity.data.salesCount30d)} in the last 30 days`} />
          <Stat label="Products listed" value={formatNumber(activity.data.products)} />
          <Stat label="Money processed" value={formatMoney(activity.data.moneyProcessed)} hint={`${formatMoney(activity.data.moneyProcessed30d)} in the last 30 days`} />
        </div>
      )}

      <p className="label-mono m-0 mb-2 mt-6">Your business</p>
      <LoadState loading={overview.loading && !o} error={overview.error} onRetry={overview.reload} />
      {o && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Businesses" value={formatNumber(o.totalBusinesses)} hint={`${formatNumber(o.trialingSubscriptions)} on trial`} />
          <Stat label="Paying" value={formatNumber(o.activeSubscriptions)} tone="success" />
          <Stat label="Money in · 30 days" value={formatMoney(o.revenue30d)} />
          <Stat label="Payment late" value={formatNumber(o.pastDueSubscriptions)} tone={o.pastDueSubscriptions > 0 ? 'warn' : undefined} hint={o.failedPayments30d > 0 ? `${formatNumber(o.failedPayments30d)} failed payments this month` : undefined} />
        </div>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHead title="Trials ending this week" hint="Worth a call or a message before they lapse" action={<Link to="/admin/businesses?status=trial&sort=ending" className="text-[13px] font-medium">All trials</Link>} />
          <LoadState loading={businesses.loading && !businesses.data} error={businesses.error} onRetry={businesses.reload} />
          {businesses.data && (trialsEnding.length === 0
            ? <p className="m-0 text-[13px] text-ink-3">No trials end in the next 7 days.</p>
            : <ul className="m-0 list-none divide-y divide-line p-0">
                {trialsEnding.slice(0, 6).map((b) => {
                  const d = daysUntil(b.trialEndsAt) ?? 0;
                  return (
                    <li key={b.orgId}><Link to={`/admin/businesses/${b.orgId}`} className="flex items-center justify-between gap-3 py-2.5 text-inherit no-underline hover:text-brand-ink">
                      <span className="min-w-0"><span className="block truncate text-[14px] text-ink">{b.name}</span><span className="block truncate text-[12.5px] text-ink-3">{b.ownerEmail ?? 'No owner email'}</span></span>
                      <span className={d <= 2 ? 'shrink-0 text-[13px] font-medium text-warn-ink' : 'shrink-0 text-[13px] text-ink-2'}>{d <= 0 ? 'Ends today' : d === 1 ? 'Ends tomorrow' : `${d} days left`}</span>
                    </Link></li>
                  );
                })}
              </ul>)}
        </Card>

        <Card>
          <CardHead title="Latest payments" action={<Link to="/admin/billing" className="text-[13px] font-medium">All payments</Link>} />
          <LoadState loading={payments.loading && !payments.data} error={payments.error} onRetry={payments.reload} />
          {payments.data && (payments.data.length === 0
            ? <p className="m-0 text-[13px] text-ink-3">No payments yet.</p>
            : <ul className="m-0 list-none divide-y divide-line p-0">
                {payments.data.map((t) => (
                  <li key={t.reference}><Link to={`/admin/businesses/${t.orgId}`} className="flex items-center justify-between gap-3 py-2.5 text-inherit no-underline hover:text-brand-ink">
                    <span className="min-w-0"><span className="block truncate text-[14px] text-ink">{t.businessName}</span><span className="block truncate text-[12.5px] text-ink-3">{t.planName ?? 'Plan'} · {formatRelative(t.paidAt ?? t.createdAt)}</span></span>
                    <span className="flex shrink-0 items-center gap-2"><span className="text-[14px] tabular-nums text-ink">{formatMoneyMinor(t.amountMinor, t.currency)}</span><StatusPill status={t.status} /></span>
                  </Link></li>
                ))}
              </ul>)}
        </Card>
      </div>

      <Card className="mt-4">
        <CardHead title="New businesses" action={<Link to="/admin/businesses" className="text-[13px] font-medium">All businesses</Link>} />
        {businesses.data && (newest.length === 0
          ? <p className="m-0 text-[13px] text-ink-3">No businesses yet.</p>
          : <ul className="m-0 list-none divide-y divide-line p-0">
              {newest.map((b) => (
                <li key={b.orgId}><Link to={`/admin/businesses/${b.orgId}`} className="flex items-center justify-between gap-3 py-2.5 text-inherit no-underline hover:text-brand-ink">
                  <span className="min-w-0"><span className="block truncate text-[14px] text-ink">{b.name}</span><span className="block truncate text-[12.5px] text-ink-3">Joined {formatDate(b.createdAt)} · {b.planName ?? 'No plan'}</span></span>
                  <StatusPill status={b.entitlementStatus} />
                </Link></li>
              ))}
            </ul>)}
      </Card>
    </Page>
  );
}
