// /admin/businesses: every shop on TrackOja. One clean row each: who they are,
// their plan, where their access stands, and whether they're actually selling.
// Rows stack into a compact list on phones.
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Avatar, Card, Page, PageHeader, cn, inputClass } from '../../components/kit';
import { ChevronRightIcon, SearchIcon } from '../../components/icons';
import { PlatformAdminService, type BusinessActivity, type ProductBusiness } from '../../services/platformAdmin.service';
import { formatDate, formatMoney, formatNumber } from '../../utils/format';
import { AccessPill, LoadState, accessOf, since, useLoad, type Access, type AccessKey } from './adminUi';

const FILTERS: { id: '' | AccessKey; label: string }[] = [
  { id: '', label: 'All' },
  { id: 'trial', label: 'On trial' },
  { id: 'trial_ended', label: 'Trial ended' },
  { id: 'paying', label: 'Paying' },
  { id: 'late', label: 'Payment late' },
  { id: 'expired', label: 'Expired' },
  { id: 'suspended', label: 'Suspended' },
];

const SORTS = [
  { id: 'newest', label: 'Newest' },
  { id: 'active', label: 'Last active' },
  { id: 'ending', label: 'Ending soon' },
  { id: 'name', label: 'Name A to Z' },
] as const;
type SortId = (typeof SORTS)[number]['id'];

interface Row { b: ProductBusiness; access: Access; act: BusinessActivity | null }

const COLS = 'lg:grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.3fr)_16px]';

export default function AdminBusinesses() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? '') as '' | AccessKey;
  const sort = (SORTS.some((s) => s.id === params.get('sort')) ? params.get('sort') : 'newest') as SortId;
  const [typed, setTyped] = useState(params.get('q') ?? '');
  const [search, setSearch] = useState(typed.trim().toLowerCase());
  useEffect(() => { const t = window.setTimeout(() => setSearch(typed.trim().toLowerCase()), 200); return () => window.clearTimeout(t); }, [typed]);

  const list = useLoad(() => PlatformAdminService.listBusinesses({ limit: 500 }), [], 'load businesses');
  // activity is extra: if it can't load, the list still shows
  const activity = useLoad(() => PlatformAdminService.getBusinessActivity().catch(() => [] as BusinessActivity[]), [], 'load activity');

  const all = useMemo<Row[]>(() => {
    const byOrg = new Map((activity.data ?? []).map((a) => [a.orgId, a]));
    return (list.data ?? []).filter((b) => !b.isSandbox).map((b) => ({ b, access: accessOf(b.entitlementStatus, b.trialEndsAt, b.expiresAt), act: byOrg.get(b.orgId) ?? null }));
  }, [list.data, activity.data]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { '': all.length };
    for (const r of all) c[r.access.key] = (c[r.access.key] ?? 0) + 1;
    return c;
  }, [all]);

  const rows = useMemo(() => {
    const found = all.filter((r) => (!status || r.access.key === status)
      && (!search || [r.b.name, r.b.ownerEmail, r.b.planName].some((v) => v?.toLowerCase().includes(search))));
    const time = (v: string | null | undefined) => (v ? new Date(v).getTime() : 0);
    return found.sort((x, y) => {
      if (sort === 'name') return x.b.name.localeCompare(y.b.name);
      if (sort === 'active') return Math.max(time(y.act?.lastSaleAt), time(y.act?.lastSeenAt)) - Math.max(time(x.act?.lastSaleAt), time(x.act?.lastSeenAt));
      if (sort === 'ending') return (x.access.daysLeft ?? 1e9) - (y.access.daysLeft ?? 1e9);
      return y.b.createdAt.localeCompare(x.b.createdAt);
    });
  }, [all, status, search, sort]);

  const setParam = (key: string, value: string) => { const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); setParams(next, { replace: true }); };
  const summary = list.data
    ? [`${formatNumber(all.length)} businesses`, counts.trial && `${formatNumber(counts.trial)} on trial`, counts.paying && `${formatNumber(counts.paying)} paying`, counts.trial_ended && `${formatNumber(counts.trial_ended)} trials ended`].filter(Boolean).join(' · ')
    : undefined;

  return (
    <Page width="wide">
      <PageHeader eyebrow="Businesses" title="Every shop on TrackOja" subtitle={summary} />

      <div className="mb-3 flex items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-[360px]">
          <SearchIcon width={16} height={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
          <input type="search" className={cn(inputClass, 'pl-9')} placeholder="Search businesses" aria-label="Search businesses" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </div>
        <label className="flex shrink-0 items-center gap-2 text-[13px] text-ink-2 sm:ml-auto">
          <span className="sr-only sm:not-sr-only">Sort</span>
          <select className={cn(inputClass, '!w-[132px] sm:!w-auto')} value={sort} onChange={(e) => setParam('sort', e.target.value === 'newest' ? '' : e.target.value)}>
            {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      </div>

      <div className="-mx-5 mb-4 flex gap-1.5 overflow-x-auto px-5 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label="Filter by access">
        {FILTERS.filter((f) => !f.id || counts[f.id] || status === f.id).map((f) => {
          const on = status === f.id;
          return (
            <button key={f.id || 'all'} type="button" aria-pressed={on} onClick={() => setParam('status', f.id)}
              className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors',
                on ? 'border-ink bg-ink font-medium text-surface' : 'border-line-strong bg-surface text-ink-2 hover:border-ink-3/50 hover:text-ink')}>
              {f.label}
              {list.data && <span className={cn('tabular-nums', on ? 'text-surface/70' : 'text-ink-3')}>{formatNumber(counts[f.id] ?? 0)}</span>}
            </button>
          );
        })}
      </div>

      <LoadState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      {list.data && (rows.length === 0
        ? <p className="m-0 rounded-lg border border-dashed border-line-strong px-4 py-10 text-center text-[13px] text-ink-3">No businesses match. Change the search or the filter.</p>
        : (
          <Card padded={false} className="overflow-hidden">
            <div className={cn('hidden gap-4 border-b border-line bg-subtle px-5 py-2.5 lg:grid', COLS)} aria-hidden="true">
              {['Business', 'Plan', 'Access', 'Activity', ''].map((h, i) => <span key={i} className="label-mono">{h}</span>)}
            </div>
            <ul className="m-0 list-none divide-y divide-line p-0">
              {rows.map((r) => <BusinessRow key={r.b.orgId} row={r} activityReady={activity.data != null} />)}
            </ul>
          </Card>
        ))}
    </Page>
  );
}

function BusinessRow({ row: { b, access, act }, activityReady }: { row: Row; activityReady: boolean }) {
  const users = `${formatNumber(b.seatUsed)}${b.agreedUserLimit != null && b.agreedUserLimit > 0 ? ` of ${formatNumber(b.agreedUserLimit)}` : ''} ${b.seatUsed === 1 && !b.agreedUserLimit ? 'user' : 'users'}`;
  const lastSale = act ? since(act.lastSaleAt, 'No sales yet') : activityReady ? 'No sales yet' : '…';
  const salesHint = act && act.salesCount30d > 0 ? `${formatNumber(act.salesCount30d)} sales · ${formatMoney(act.moneyProcessed30d)} this month` : `Joined ${formatDate(b.createdAt)}`;
  const quiet = !act?.lastSaleAt;

  return (
    <li>
      <Link to={`/admin/businesses/${b.orgId}`} className={cn('grid grid-cols-[auto_minmax(0,1fr)_16px] items-center gap-x-3 px-4 py-3.5 text-inherit no-underline transition-colors hover:bg-subtle sm:px-5 lg:gap-x-4', COLS)}>
        {/* business: on phones this cell also carries the plan, access and last sale */}
        <span className="contents lg:flex lg:min-w-0 lg:items-center lg:gap-3">
          <Avatar name={b.name} />
          <span className="min-w-0">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[14px] font-medium text-ink">{b.name}</span>
              <span className="shrink-0 lg:hidden"><AccessPill access={access} /></span>
            </span>
            <span className="hidden truncate text-[12.5px] text-ink-3 sm:block">{b.ownerEmail ?? 'No owner email'}</span>
            <span className="mt-0.5 block truncate text-[12.5px] text-ink-2 lg:hidden">
              {[b.planName ?? 'No plan', access.detail && access.detail[0].toLowerCase() + access.detail.slice(1)].filter(Boolean).join(' · ')}
            </span>
            <span className={cn('block truncate text-[12.5px] lg:hidden', quiet ? 'text-ink-3' : 'text-ink-2')}>{quiet ? 'No sales yet' : `Last sale ${lastSale}`}</span>
          </span>
        </span>

        <span className="hidden min-w-0 lg:block">
          <span className="block truncate text-[13.5px] text-ink">{b.planName ?? 'No plan'}</span>
          <span className="block truncate text-[12.5px] text-ink-3">{users}{b.storeCount > 1 ? ` · ${formatNumber(b.storeCount)} branches` : ''}</span>
        </span>

        <span className="hidden min-w-0 lg:block">
          <AccessPill access={access} />
          {access.detail && <span className={cn('mt-1 block truncate text-[12.5px]', access.key === 'trial' && (access.daysLeft ?? 99) <= 3 ? 'font-medium text-warn-ink' : 'text-ink-3')}>{access.detail}</span>}
        </span>

        <span className="hidden min-w-0 lg:block">
          <span className={cn('block truncate text-[13.5px]', quiet ? 'text-ink-3' : 'text-ink')}>{quiet ? lastSale : `Last sale ${lastSale}`}</span>
          <span className="block truncate text-[12.5px] text-ink-3">{salesHint}</span>
        </span>

        <ChevronRightIcon width={16} height={16} className="text-ink-3" aria-hidden="true" />
      </Link>
    </li>
  );
}
