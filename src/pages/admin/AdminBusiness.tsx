// /admin/businesses/:orgId: one shop. How they're doing, where their access
// stands (and the few things you can change), their team, and your notes.
// Each fact appears once.
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Avatar, Card, CardHead, Page, Stat, btn, cn, inputClass } from '../../components/kit';
import { ArrowLeftIcon } from '../../components/icons';
import { Button } from '../../components/ui/Button';
import { useConfirm } from '../../components/ui/Confirm';
import { supabase } from '../../config/supabase';
import { useToast } from '../../components/ui/Toast';
import { PlatformAdminService } from '../../services/platformAdmin.service';
import { formatDate, formatMoney, formatNumber, formatRelative, humaniseToken } from '../../utils/format';
import { whatsappLink } from '../../utils/whatsapp';
import { errorDetail } from '../../utils/errors';
import { AccessPill, LoadState, StatusPill, accessOf, since, useLoad } from './adminUi';

type Row = Record<string, unknown>;
const s = (r: Row | null | undefined, k: string) => (r && r[k] != null && r[k] !== '' ? String(r[k]) : null);
const n = (r: Row | null | undefined, k: string) => (r && r[k] != null ? Number(r[k]) : null);
const sentence = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

const CHANGE_LABEL: Record<string, string> = {
  extend_expiry: 'Access extended', extend_trial: 'Trial extended', change_plan: 'Plan changed', change_user_limit: 'User limit changed',
  suspend: 'Suspended', reinstate: 'Reinstated', cancel: 'Cancelled', grant_access: 'Access given',
};
/** An account change in plain words: "Added 7 days", "Access extended: Founding" */
function changeText(type: string, reason: string | null) {
  const why = (reason ?? '').replace(/\s*from the admin console\.?$/i, '').trim();
  if (/^(added|plan changed|suspended|reinstated)/i.test(why)) return why;
  const label = CHANGE_LABEL[type] ?? sentence(humaniseToken(type));
  return why ? `${label}: ${why}` : label;
}
const AUTO_NOTE = /^Subscription adjustment \(([a-z_]+)\):\s*(.*)$/s;
const BORING_KINDS = new Set(['', 'general_retail', 'other', 'general']);

interface HistoryItem { id: string; text: string; by: string | null; at: string | null; change: boolean }

export default function AdminBusiness() {
  const { orgId = '' } = useParams();
  const toast = useToast();
  const confirm = useConfirm();
  const detail = useLoad(() => PlatformAdminService.getBusiness(orgId), [orgId], 'load this business');
  const activity = useLoad(() => PlatformAdminService.getBusinessActivity(orgId).then((r) => r[0] ?? null).catch(() => null), [orgId], 'load activity');
  const plans = useLoad(() => PlatformAdminService.listPlans('trackoja'), [], 'load plans');
  const [planKey, setPlanKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [noting, setNoting] = useState(false);

  const d = detail.data;
  const act = activity.data;
  const org = d?.organization ?? null;
  const entitlement = (d?.products ?? []).find((p) => s(p, 'product_key') === 'trackoja') ?? d?.products[0] ?? null;
  const name = s(org, 'name') ?? 'Business';
  const status = s(entitlement, 'status');
  const trial = status === 'trialing';
  const access = accessOf(status, s(entitlement, 'trial_ends_at'), s(entitlement, 'expires_at'));
  const endsAt = s(entitlement, trial ? 'trial_ends_at' : 'expires_at');
  const currentPlan = s(entitlement, 'plan_key') ?? '';
  const ownerEmail = s(org, 'owner_email');
  const ownerName = s(org, 'owner_name');
  const showOwnerName = ownerName && ownerName.toLowerCase() !== name.toLowerCase();
  const kind = s(org, 'business_category') ?? '';
  const branches = d?.stores.length ?? 0;
  const limit = n(entitlement, 'agreed_user_limit');
  const billingEmail = d?.billingEmail && d.billingEmail.trim().toLowerCase() !== (ownerEmail ?? '').toLowerCase() ? d.billingEmail.trim() : null;

  const history = useMemo<HistoryItem[]>(() => {
    if (!d) return [];
    const items: HistoryItem[] = [];
    const autoAt: { type: string; at: number }[] = [];
    for (const x of d.supportNotes) {
      const body = s(x, 'body') ?? '';
      const auto = AUTO_NOTE.exec(body);
      if (auto) autoAt.push({ type: auto[1], at: new Date(s(x, 'created_at') ?? 0).getTime() });
      items.push({ id: `n${s(x, 'id')}`, text: auto ? changeText(auto[1], auto[2]) : body, by: s(x, 'admin_email'), at: s(x, 'created_at'), change: Boolean(auto) });
    }
    for (const a of d.adjustments) {
      const type = s(a, 'adjustment_type') ?? '';
      const at = new Date(s(a, 'created_at') ?? 0).getTime();
      // the same change is often written as a note too: show it once
      if (autoAt.some((x) => x.type === type && Math.abs(x.at - at) < 120_000)) continue;
      items.push({ id: `a${s(a, 'id')}`, text: changeText(type, s(a, 'reason')), by: null, at: s(a, 'created_at'), change: true });
    }
    return items.sort((x, y) => (y.at ?? '').localeCompare(x.at ?? ''));
  }, [d]);

  /** Run one account change, then reload */
  const run = async (key: string, task: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await task(); toast.success(done); await detail.reload(); }
    catch (cause) { toast.error('Not saved', { description: errorDetail(cause) }); }
    finally { setBusy(null); }
  };
  const addDays = (days: number) => run(`+${days}`, async () => {
    if (trial && s(entitlement, 'id')) {
      const { error } = await supabase.rpc('extend_product_trial', { p_entitlement_id: s(entitlement, 'id'), p_days: days, p_reason: `Added ${days} days from the admin console` });
      if (error) throw error;
      return;
    }
    const from = endsAt && new Date(endsAt).getTime() > Date.now() ? new Date(endsAt) : new Date();
    await PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'extend_expiry', productKey: s(entitlement, 'product_key'), newExpiresAt: new Date(from.getTime() + days * 86_400_000).toISOString(), reason: `Added ${days} days from the admin console` });
  }, `${days} days added`);
  const changePlan = () => planKey && run('plan', () => PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'change_plan', productKey: s(entitlement, 'product_key'), newPlanKey: planKey, reason: 'Plan changed from the admin console' }), 'Plan changed').then(() => setPlanKey(null));
  const suspend = async () => {
    if (!(await confirm({ title: `Suspend ${name}?`, consequence: 'Their team can’t use TrackOja until you reinstate them. Their data stays.', confirmLabel: 'Suspend', danger: true }))) return;
    await run('suspend', () => PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'suspend', productKey: s(entitlement, 'product_key'), reason: 'Suspended from the admin console' }), 'Business suspended');
  };
  const reinstate = () => run('reinstate', () => PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'reinstate', productKey: s(entitlement, 'product_key'), reason: 'Reinstated from the admin console' }), 'Business reinstated');

  const addNote = async () => {
    if (!note.trim()) return;
    setNoting(true);
    try { await PlatformAdminService.addSupportNote({ orgId, body: note.trim() }); setNote(''); toast.success('Note added'); await detail.reload(); }
    catch (cause) { toast.error('Note not added', { description: errorDetail(cause) }); } finally { setNoting(false); }
  };

  const accessLine = access.key === 'suspended' ? 'Suspended. Their team can’t use TrackOja.'
    : access.key === 'trial' ? `On trial${access.detail ? ` · ${access.detail.toLowerCase()}` : ''}`
    : access.detail ?? access.label;
  const phone = act?.ownerPhone ?? null;
  const hello = `Hello${ownerName ? ` ${ownerName.split(/\s+/)[0]}` : ''}, this is TrackOja.`;

  return (
    <Page>
      <Link to="/admin/businesses" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-ink-2 no-underline hover:text-ink"><ArrowLeftIcon width={15} height={15} aria-hidden="true" /> Businesses</Link>
      <LoadState loading={detail.loading && !d} error={detail.error} onRetry={detail.reload} />
      {d && (
        <>
          {/* who they are, and how to reach them */}
          <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center sm:gap-4">
            <Avatar name={name} className="mt-1 size-10 text-[12px] sm:mt-0 sm:size-12 sm:text-[13px]" />
            <div className="min-w-0 flex-1">
              <h1 className="page-title m-0 truncate font-serif text-[30px] font-normal leading-9 tracking-[-0.01em] text-ink sm:text-[36px] sm:leading-[44px]">{name}</h1>
              <p className="m-0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-2">
                <AccessPill access={access} />
                <span>{s(entitlement, 'plan_name') ?? 'No plan'}</span>
                <span aria-hidden="true" className="text-ink-3">·</span>
                <span>Joined {formatDate(s(org, 'created_at'))}</span>
                {!BORING_KINDS.has(kind) && <><span aria-hidden="true" className="text-ink-3">·</span><span>{sentence(humaniseToken(kind))}</span></>}
                {s(org, 'is_sandbox') === 'true' && <><span aria-hidden="true" className="text-ink-3">·</span><span>Test business</span></>}
              </p>
            </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {phone && <a className={btn('outline', 'sm')} href={whatsappLink(phone, hello)} target="_blank" rel="noreferrer">WhatsApp</a>}
              {phone && <a className={btn('outline', 'sm')} href={`tel:${phone.replace(/\s+/g, '')}`}>Call</a>}
              {ownerEmail && <a className={btn('outline', 'sm')} href={`mailto:${ownerEmail}`}>Email</a>}
            </div>
          </header>

          {/* are they actually using it */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Sales this month" value={act ? formatNumber(act.salesCount30d) : '—'} hint={act ? `${formatNumber(act.salesCount)} all time` : undefined} />
            <Stat label="Money this month" value={act ? formatMoney(act.moneyProcessed30d) : '—'} hint={act ? `${formatMoney(act.moneyProcessed)} all time` : undefined} />
            <Stat label="Products" value={act ? formatNumber(act.products) : '—'} hint={branches > 1 ? `Across ${formatNumber(branches)} branches` : undefined} />
            <Stat label="Last sale" value={act?.lastSaleAt ? sentence(since(act.lastSaleAt, '')) : 'None yet'} hint={act ? `Last signed in ${since(act.lastSeenAt, 'never')}` : undefined} />
          </div>

          <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <div className="grid gap-4">
              <Card>
                <CardHead title="Access" hint={endsAt && access.key !== 'suspended' ? `${trial ? 'Trial' : 'Paid'} until ${formatDate(endsAt)}` : undefined} />
                <p className={cn('m-0 text-[17px] font-medium', access.tone === 'danger' ? 'text-danger' : access.tone === 'warn' ? 'text-warn-ink' : 'text-ink')}>{sentence(accessLine)}</p>

                {access.key !== 'suspended' && (
                  <div className="mt-4">
                    <p className="label-mono m-0 mb-2">Give more time</p>
                    <div className="grid grid-cols-3 gap-2 sm:flex">
                      {[7, 14, 30].map((days) => <Button key={days} variant="outline" className="btn-sm" loading={busy === `+${days}`} disabled={busy !== null} onClick={() => void addDays(days)}>+{days} days</Button>)}
                    </div>
                  </div>
                )}

                <div className="mt-4 border-t border-line pt-4">
                  <label className="label-mono mb-2 block" htmlFor="admin-plan">Plan</label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <select id="admin-plan" className={cn(inputClass, 'sm:max-w-[240px]')} value={planKey ?? currentPlan} onChange={(e) => setPlanKey(e.target.value === currentPlan ? null : e.target.value)}>
                      {(plans.data ?? []).filter((p) => p.status === 'active' || p.key === currentPlan).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                    </select>
                    {planKey && <Button className="btn-sm" loading={busy === 'plan'} onClick={() => void changePlan()}>Change plan</Button>}
                  </div>
                  <p className="m-0 mt-2 text-[12.5px] text-ink-3">
                    {formatNumber(d.seatUsed)}{limit != null && limit > 0 ? ` of ${formatNumber(limit)}` : ''} users{billingEmail ? ` · Invoices go to ${billingEmail}` : ''}
                  </p>
                </div>

                <div className="mt-4 border-t border-line pt-4">
                  <p className="label-mono m-0 mb-2">Payments</p>
                  {d.payments.length === 0 ? <p className="m-0 text-[13px] text-ink-3">No payments yet.</p> : (
                    <ul className="m-0 list-none divide-y divide-line p-0">
                      {d.payments.slice(0, 5).map((p, i) => (
                        <li key={s(p, 'reference') ?? i} className="flex items-center justify-between gap-3 py-2">
                          <span className="min-w-0">
                            <span className="block text-[14px] tabular-nums text-ink">{formatMoney(n(p, 'amount'), s(p, 'currency') ?? 'NGN')}</span>
                            <span className="block text-[12.5px] text-ink-3">{formatDate(s(p, 'paid_at') ?? s(p, 'created_at'))}</span>
                          </span>
                          <StatusPill status={s(p, 'status')} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="mt-4 flex justify-end border-t border-line pt-3">
                  {access.key === 'suspended'
                    ? <Button className="btn-sm" loading={busy === 'reinstate'} onClick={() => void reinstate()}>Reinstate</Button>
                    : <Button variant="ghost" className="btn-sm !text-danger" loading={busy === 'suspend'} onClick={() => void suspend()}>Suspend business</Button>}
                </div>
              </Card>

              <Card padded={false}>
                <div className="px-5 pt-5"><CardHead title="Team" hint={`${formatNumber(d.staff.length)} ${d.staff.length === 1 ? 'person' : 'people'}${branches > 1 ? ` · ${formatNumber(branches)} branches` : ''}`} /></div>
                {d.staff.length === 0 ? <p className="m-0 px-5 pb-5 text-[13px] text-ink-3">No one yet.</p> : (
                  <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
                    {d.staff.map((m, i) => {
                      const email = s(m, 'email') ?? 'No email';
                      const isOwner = email === ownerEmail;
                      const who = isOwner && showOwnerName ? ownerName! : email;
                      const memberStatus = s(m, 'status');
                      return (
                        <li key={`${s(m, 'user_id')}-${i}`} className="flex items-center gap-3 px-5 py-3">
                          <Avatar name={who} className="size-8 text-[10.5px]" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[14px] text-ink">{who}</span>
                            <span className="block truncate text-[12.5px] text-ink-3">
                              {[sentence(s(m, 'role') ?? 'member'), isOwner && showOwnerName ? email : null, branches > 1 ? s(m, 'store_name') : null].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                          {memberStatus && memberStatus !== 'active' && <StatusPill status={memberStatus} />}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            </div>

            <Card>
              <CardHead title="Notes" hint="Only admins see these" />
              <textarea className={cn(inputClass, 'h-auto min-h-[84px] py-2')} placeholder="Called the owner about renewing. Pays on Friday." value={note} onChange={(e) => setNote(e.target.value)} aria-label="New note" />
              <div className="mt-2 flex justify-end"><Button className="btn-sm" loading={noting} disabled={!note.trim()} onClick={addNote}>Add note</Button></div>
              {history.length === 0
                ? <p className="m-0 mt-4 text-[13px] text-ink-3">No notes or account changes yet.</p>
                : (
                  <ol className="m-0 mt-4 list-none border-t border-line p-0">
                    {history.map((h) => (
                      <li key={h.id} className="relative border-b border-line py-3 pl-5 last:border-0">
                        <span aria-hidden="true" className={cn('absolute left-0 top-[19px] size-2 rounded-full', h.change ? 'bg-brand' : 'bg-ink-3')} />
                        <p className={cn('m-0 whitespace-pre-wrap text-[14px]', h.change ? 'text-ink-2' : 'text-ink')}>{h.text}</p>
                        <p className="m-0 mt-0.5 text-[12px] text-ink-3">{[h.change ? 'Account change' : null, h.by, formatRelative(h.at)].filter(Boolean).join(' · ')}</p>
                      </li>
                    ))}
                  </ol>
                )}
            </Card>
          </div>
        </>
      )}
    </Page>
  );
}
