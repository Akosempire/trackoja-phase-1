// /admin/support: helping a shop. Find the business, read what's been noted
// about it, add a note. Messages shop owners send from the app ("Message the
// team") arrive in the Usetally inbox, not here.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card, CardHead, Page, PageHeader, cn, inputClass } from '../../components/kit';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../components/ui/Toast';
import { PlatformAdminService } from '../../services/platformAdmin.service';
import { formatRelative } from '../../utils/format';
import { errorDetail } from '../../utils/errors';
import { LoadState, StatusPill, useLoad } from './adminUi';

export default function AdminSupport() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const orgId = params.get('business') ?? '';
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => { const t = window.setTimeout(() => setSearch(typed.trim()), 300); return () => window.clearTimeout(t); }, [typed]);

  const businesses = useLoad(() => PlatformAdminService.listBusinesses({ search: search || undefined, limit: 40 }), [search], 'load businesses');
  const notes = useLoad(() => (orgId ? PlatformAdminService.listSupportNotes(orgId, 100) : Promise.resolve([])), [orgId], 'load notes');
  const chosen = (businesses.data ?? []).find((b) => b.orgId === orgId);
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);

  const choose = (id: string) => { const next = new URLSearchParams(params); next.set('business', id); setParams(next, { replace: true }); };
  const add = async () => {
    setSaving(true);
    try { await PlatformAdminService.addSupportNote({ orgId, body: body.trim() }); setBody(''); toast.success('Note added'); await notes.reload(); }
    catch (cause) { toast.error('Note not added', { description: errorDetail(cause) }); } finally { setSaving(false); }
  };

  return (
    <Page width="wide">
      <PageHeader eyebrow="Support" title="Help a shop" subtitle="Find the business, see what's been noted, add what you did." />
      <p className="m-0 mb-5 rounded-lg border border-line bg-surface px-4 py-3 text-[13px] leading-5 text-ink-2">
        Messages shop owners send from the app arrive in your <a href="https://usetally.cc" target="_blank" rel="noreferrer">Usetally inbox</a>. Reply there; they see it in the app and by email.
      </p>

      <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <Card padded={false} className="overflow-hidden">
          <div className="border-b border-line p-3"><input type="search" className={cn(inputClass, 'h-10')} placeholder="Search by name or owner email" aria-label="Search businesses" value={typed} onChange={(e) => setTyped(e.target.value)} /></div>
          <div className="p-3"><LoadState loading={businesses.loading && !businesses.data} error={businesses.error} onRetry={businesses.reload} /></div>
          <ul className="m-0 max-h-[60dvh] list-none overflow-y-auto p-0">
            {(businesses.data ?? []).filter((b) => !b.isSandbox).map((b) => (
              <li key={b.orgId}>
                <button type="button" onClick={() => choose(b.orgId)} aria-pressed={b.orgId === orgId}
                  className={cn('flex w-full items-center justify-between gap-2 border-b border-line px-4 py-2.5 text-left last:border-0', b.orgId === orgId ? 'bg-brand-soft' : 'hover:bg-subtle')}>
                  <span className="min-w-0"><span className="block truncate text-[14px] text-ink">{b.name}</span><span className="block truncate text-[12.5px] text-ink-3">{b.ownerEmail ?? 'No owner email'}</span></span>
                  <StatusPill status={b.entitlementStatus} />
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          {!orgId ? <p className="m-0 py-10 text-center text-[13px] text-ink-3">Choose a business on the left.</p> : (
            <>
              <CardHead title={chosen?.name ?? 'Notes'} hint="Only admins see these notes." action={<Link to={`/admin/businesses/${orgId}`} className="text-[13px] font-medium">Open business</Link>} />
              <div className="flex flex-col gap-2 sm:flex-row">
                <textarea className={cn(inputClass, 'h-auto min-h-[72px] flex-1 py-2')} placeholder="Owner couldn't print receipts. Paired the printer again; working." value={body} onChange={(e) => setBody(e.target.value)} aria-label="New note" />
                <Button className="sm:self-end" loading={saving} disabled={!body.trim()} onClick={add}>Add note</Button>
              </div>
              <div className="mt-2"><LoadState loading={notes.loading && !notes.data} error={notes.error} onRetry={notes.reload} /></div>
              {notes.data && (notes.data.length === 0
                ? <p className="m-0 mt-4 text-[13px] text-ink-3">No notes yet.</p>
                : notes.data.map((n) => (
                  <div key={n.id} className="mt-3 border-t border-line pt-3">
                    <p className="m-0 whitespace-pre-wrap text-[14px] text-ink">{n.body}</p>
                    <p className="m-0 mt-1 text-[12px] text-ink-3">{n.adminEmail ?? 'Admin'} · {formatRelative(n.createdAt)}</p>
                  </div>
                )))}
            </>
          )}
        </Card>
      </div>
    </Page>
  );
}
