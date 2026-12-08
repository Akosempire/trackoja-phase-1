// /admin/businesses: every shop on TrackOja, searchable, one row each.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card, Page, PageHeader, cn, inputClass } from '../../components/kit';
import { PlatformAdminService } from '../../services/platformAdmin.service';
import { formatDate, formatNumber } from '../../utils/format';
import { LoadState, StatusPill, useLoad } from './adminUi';

const FILTERS = [
  { id: '', label: 'All' },
  { id: 'trialing', label: 'On trial' },
  { id: 'active', label: 'Paying' },
  { id: 'past_due', label: 'Payment late' },
  { id: 'suspended', label: 'Suspended' },
] as const;

export default function AdminBusinesses() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const [typed, setTyped] = useState(params.get('q') ?? '');
  const [search, setSearch] = useState(typed);
  useEffect(() => { const t = window.setTimeout(() => setSearch(typed.trim()), 300); return () => window.clearTimeout(t); }, [typed]);

  const list = useLoad(() => PlatformAdminService.listBusinesses({ search: search || undefined, status: status || undefined, limit: 200 }), [search, status], 'load businesses');
  const rows = (list.data ?? []).filter((b) => !b.isSandbox);

  const setStatus = (id: string) => { const next = new URLSearchParams(params); if (id) next.set('status', id); else next.delete('status'); setParams(next, { replace: true }); };

  return (
    <Page width="wide">
      <PageHeader eyebrow="Businesses" title="Every shop on TrackOja" subtitle={list.data ? `${formatNumber(rows.length)} shown` : undefined} />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <input type="search" className={cn(inputClass, 'h-10 sm:max-w-[320px]')} placeholder="Search by name or owner email" aria-label="Search businesses" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <div className="flex gap-1 overflow-x-auto rounded-md bg-tray p-0.5 [scrollbar-width:none]" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button key={f.id || 'all'} type="button" aria-pressed={status === f.id} onClick={() => setStatus(f.id)}
              className={cn('h-8 shrink-0 rounded px-3 text-[13px]', status === f.id ? 'bg-surface font-medium text-ink shadow-[0_0_0_1px_var(--color-line)]' : 'text-ink-2 hover:text-ink')}>{f.label}</button>
          ))}
        </div>
      </div>

      <LoadState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      {list.data && (rows.length === 0
        ? <p className="m-0 rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">No businesses match. Change the search or the filter.</p>
        : (
          <Card padded={false} className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-[13.5px]">
                <thead>
                  <tr className="border-b border-line">
                    {['Business', 'Plan', 'Status', 'Users', 'Branches', 'Joined'].map((h) => <th key={h} scope="col" className="label-mono px-4 py-2.5 font-medium">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((b) => (
                    <tr key={b.orgId} className="border-b border-line last:border-0 hover:bg-subtle">
                      <td className="px-4 py-2.5">
                        <Link to={`/admin/businesses/${b.orgId}`} className="block text-ink no-underline hover:text-brand-ink">{b.name}</Link>
                        <span className="block text-[12.5px] text-ink-3">{b.ownerEmail ?? 'No owner email'}</span>
                      </td>
                      <td className="px-4 py-2.5 text-ink-2">{b.planName ?? '—'}</td>
                      <td className="px-4 py-2.5"><StatusPill status={b.entitlementStatus} /></td>
                      <td className="px-4 py-2.5 tabular-nums text-ink-2">{formatNumber(b.seatUsed)}{b.agreedUserLimit != null && ` of ${formatNumber(b.agreedUserLimit)}`}</td>
                      <td className="px-4 py-2.5 tabular-nums text-ink-2">{formatNumber(b.storeCount)}</td>
                      <td className="px-4 py-2.5 text-ink-2">{formatDate(b.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ))}
    </Page>
  );
}
