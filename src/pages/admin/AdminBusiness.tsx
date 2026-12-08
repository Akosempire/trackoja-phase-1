// /admin/businesses/:orgId: one shop. Who they are, their plan, their people,
// their payments, your notes, and the few things you can change.
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Card, CardHead, Page, PageHeader, cn, inputClass } from '../../components/kit';
import { Button } from '../../components/ui/Button';
import { useConfirm } from '../../components/ui/Confirm';
import { supabase } from '../../config/supabase';
import { useToast } from '../../components/ui/Toast';
import { PlatformAdminService } from '../../services/platformAdmin.service';
import { daysUntil, formatDate, formatDateTime, formatMoney, formatNumber, formatRelative, humaniseToken } from '../../utils/format';
import { errorDetail } from '../../utils/errors';
import { LoadState, StatusPill, useLoad } from './adminUi';

type Row = Record<string, unknown>;
const s = (r: Row | null | undefined, k: string) => (r && r[k] != null && r[k] !== '' ? String(r[k]) : null);
const n = (r: Row | null | undefined, k: string) => (r && r[k] != null ? Number(r[k]) : null);

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0"><dt className="label-mono">{label}</dt><dd className="m-0 mt-1 truncate text-[14px] text-ink">{children}</dd></div>;
}

export default function AdminBusiness() {
  const { orgId = '' } = useParams();
  const toast = useToast();
  const detail = useLoad(() => PlatformAdminService.getBusiness(orgId), [orgId], 'load this business');
  const plans = useLoad(() => PlatformAdminService.listPlans('trackoja'), [], 'load plans');
  const [planKey, setPlanKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [noting, setNoting] = useState(false);
  const confirm = useConfirm();

  const d = detail.data;
  const org = d?.organization ?? null;
  const entitlement = (d?.products ?? []).find((p) => s(p, 'product_key') === 'trackoja') ?? d?.products[0] ?? null;
  const name = s(org, 'name') ?? 'Business';
  const status = s(entitlement, 'status');
  const trial = status === 'trialing';
  const endsAt = s(entitlement, trial ? 'trial_ends_at' : 'expires_at');
  const left = daysUntil(endsAt);
  const currentPlan = s(entitlement, 'plan_key') ?? '';

  /** Run one account change, then reload */
  const act = async (key: string, run: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await run(); toast.success(done); await detail.reload(); }
    catch (cause) { toast.error('Not saved', { description: errorDetail(cause) }); }
    finally { setBusy(null); }
  };
  const addDays = (days: number) => act(`+${days}`, async () => {
    if (trial && s(entitlement, 'id')) {
      const { error } = await supabase.rpc('extend_product_trial', { p_entitlement_id: s(entitlement, 'id'), p_days: days, p_reason: `Added ${days} days from the admin console` });
      if (error) throw error;
      return;
    }
    const from = endsAt && new Date(endsAt).getTime() > Date.now() ? new Date(endsAt) : new Date();
    await PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'extend_expiry', productKey: s(entitlement, 'product_key'), newExpiresAt: new Date(from.getTime() + days * 86_400_000).toISOString(), reason: `Added ${days} days from the admin console` });
  }, `${days} days added`);
  const changePlan = () => planKey && act('plan', () => PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'change_plan', productKey: s(entitlement, 'product_key'), newPlanKey: planKey, reason: 'Plan changed from the admin console' }), 'Plan changed').then(() => setPlanKey(null));
  const suspend = async () => {
    if (!(await confirm({ title: `Suspend ${name}?`, consequence: 'Their team can\u2019t use TrackOja until you reinstate them. Their data stays.', confirmLabel: 'Suspend', danger: true }))) return;
    await act('suspend', () => PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'suspend', productKey: s(entitlement, 'product_key'), reason: 'Suspended from the admin console' }), 'Business suspended');
  };
  const reinstate = () => act('reinstate', () => PlatformAdminService.recordAdjustment({ orgId, adjustmentType: 'reinstate', productKey: s(entitlement, 'product_key'), reason: 'Reinstated from the admin console' }), 'Business reinstated');

  const addNote = async () => {
    if (!note.trim()) return;
    setNoting(true);
    try { await PlatformAdminService.addSupportNote({ orgId, body: note.trim() }); setNote(''); toast.success('Note added'); await detail.reload(); }
    catch (cause) { toast.error('Note not added', { description: errorDetail(cause) }); } finally { setNoting(false); }
  };

  return (
    <Page>
      <Link to="/admin/businesses" className="mb-3 inline-flex text-[13px] text-ink-2 no-underline hover:text-ink">← Businesses</Link>
      <LoadState loading={detail.loading && !d} error={detail.error} onRetry={detail.reload} />
      {d && (
        <>
          <PageHeader eyebrow={s(org, 'is_sandbox') === 'true' ? 'Test business' : 'Business'} title={name}
            subtitle={<span className="inline-flex flex-wrap items-center gap-2">{s(entitlement, 'plan_name') ?? 'No plan'} <StatusPill status={status} /></span>} />

          <Card>
            <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              <Fact label="Owner">{s(org, 'owner_name') ?? s(org, 'owner_email') ?? '—'}</Fact>
              <Fact label="Owner email">{s(org, 'owner_email') ? <a href={`mailto:${s(org, 'owner_email')}`}>{s(org, 'owner_email')}</a> : '—'}</Fact>
              <Fact label="Joined">{formatDate(s(org, 'created_at'))}</Fact>
              <Fact label="Users">{formatNumber(d.seatUsed)}{n(entitlement, 'agreed_user_limit') != null && ` of ${formatNumber(n(entitlement, 'agreed_user_limit'))}`}</Fact>
              <Fact label="Branches">{formatNumber(d.stores.length)}</Fact>
              <Fact label="Kind of shop">{humaniseToken(s(org, 'business_category') ?? '') || '—'}</Fact>
              <Fact label="Billing email">{d.billingEmail ?? '—'}</Fact>
            </dl>
          </Card>

          <Card className="mt-4">
            <CardHead title="Access" />
            <p className="m-0 text-[15px] text-ink">
              {status === 'suspended' ? 'Suspended. Their team can\u2019t use TrackOja.'
                : `${trial ? 'On trial' : 'Paid'} until ${formatDate(endsAt) || 'no date set'}`}
              {status !== 'suspended' && left != null && <span className={cn('ml-2 text-[13px]', left <= 3 ? 'text-warn-ink' : 'text-ink-3')}>{left < 0 ? `ended ${-left} days ago` : left === 0 ? 'ends today' : `${left} days left`}</span>}
            </p>
            {status !== 'suspended' && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span className="mr-1 text-[13px] text-ink-2">Add time</span>
                {[7, 14, 30].map((days) => <Button key={days} variant="outline" className="btn-sm" loading={busy === `+${days}`} disabled={busy !== null} onClick={() => void addDays(days)}>+{days} days</Button>)}
              </div>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
              <span className="mr-1 text-[13px] text-ink-2">Plan</span>
              <select className={cn(inputClass, '!w-auto min-w-[160px]')} aria-label="Plan" value={planKey ?? currentPlan} onChange={(e) => setPlanKey(e.target.value === currentPlan ? null : e.target.value)}>
                {(plans.data ?? []).filter((p) => p.status === 'active' || p.key === currentPlan).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
              </select>
              {planKey && <Button className="btn-sm" loading={busy === 'plan'} onClick={() => void changePlan()}>Change plan</Button>}
              <span className="flex-1" />
              {status === 'suspended'
                ? <Button className="btn-sm" loading={busy === 'reinstate'} onClick={() => void reinstate()}>Reinstate</Button>
                : <Button variant="ghost" className="btn-sm !text-danger" loading={busy === 'suspend'} onClick={() => void suspend()}>Suspend business</Button>}
            </div>
          </Card>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHead title="People" hint={`${formatNumber(d.staff.length)} on the team`} />
              {d.staff.length === 0 ? <p className="m-0 text-[13px] text-ink-3">No one yet.</p> : (
                <ul className="m-0 list-none divide-y divide-line p-0">
                  {d.staff.map((m, i) => (
                    <li key={`${s(m, 'user_id')}-${i}`} className="flex items-center justify-between gap-3 py-2">
                      <span className="min-w-0"><span className="block truncate text-[14px] text-ink">{s(m, 'email') ?? 'No email'}</span><span className="block truncate text-[12.5px] text-ink-3">{s(m, 'role') ?? 'Member'}{s(m, 'store_name') ? ` · ${s(m, 'store_name')}` : ''}</span></span>
                      <StatusPill status={s(m, 'status')} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card>
              <CardHead title="Payments" />
              {d.payments.length === 0 ? <p className="m-0 text-[13px] text-ink-3">No payments yet.</p> : (
                <ul className="m-0 list-none divide-y divide-line p-0">
                  {d.payments.slice(0, 8).map((p) => (
                    <li key={s(p, 'reference') ?? Math.random()} className="flex items-center justify-between gap-3 py-2">
                      <span className="min-w-0"><span className="block text-[14px] tabular-nums text-ink">{formatMoney(n(p, 'amount'), s(p, 'currency') ?? 'NGN')}</span><span className="block truncate font-mono text-[11.5px] text-ink-3">{s(p, 'reference')} · {formatDateTime(s(p, 'paid_at') ?? s(p, 'created_at'))}</span></span>
                      <StatusPill status={s(p, 'status')} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card className="mt-4">
            <CardHead title="Notes" hint="Only admins see these. Calls, promises, anything to remember." />
            <div className="flex flex-col gap-2 sm:flex-row">
              <textarea className={cn(inputClass, 'h-auto min-h-[72px] flex-1 py-2')} placeholder="Called the owner about renewing. Pays on Friday." value={note} onChange={(e) => setNote(e.target.value)} aria-label="New note" />
              <Button className="sm:self-end" loading={noting} disabled={!note.trim()} onClick={addNote}>Add note</Button>
            </div>
            {[...d.supportNotes, ...d.adjustments.map((a) => ({ ...a, body: `${humaniseToken(s(a, 'adjustment_type') ?? '')}: ${s(a, 'reason') ?? ''}`, note_type: 'change' }))]
              .sort((a, b) => (s(b, 'created_at') ?? '').localeCompare(s(a, 'created_at') ?? ''))
              .map((x, i) => (
                <div key={`${s(x, 'id')}-${i}`} className="mt-3 border-t border-line pt-3">
                  <p className="m-0 whitespace-pre-wrap text-[14px] text-ink">{s(x, 'body')}</p>
                  <p className="m-0 mt-1 text-[12px] text-ink-3">{s(x, 'note_type') === 'change' ? 'Account change' : s(x, 'admin_email') ?? 'Admin'} · {formatRelative(s(x, 'created_at'))}</p>
                </div>
              ))}
          </Card>
        </>
      )}

    </Page>
  );
}
