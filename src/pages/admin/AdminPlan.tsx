// /admin/billing/plans/:planKey: one plan. Its name and prices, what it
// includes, and the shops on it. Saving keeps it to yourself; publishing puts it
// on the website and at checkout.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Card, CardHead, Page, PageHeader, cn, inputClass } from '../../components/kit';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../components/ui/Toast';
import { PlatformAdminService, type ProductPlan } from '../../services/platformAdmin.service';
import { formatDate, formatNumber } from '../../utils/format';
import { errorDetail } from '../../utils/errors';
import { LoadState, StatusPill, useLoad } from './adminUi';

const PRODUCT = 'trackoja';
type Feature = ProductPlan['features'][number];
const naira = (v: string) => (v.trim() === '' ? null : Math.max(0, Number(v.replace(/[^\d.]/g, ''))));
const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'feature';

export default function AdminPlan() {
  const { planKey = '' } = useParams();
  const toast = useToast();
  const plans = useLoad(() => PlatformAdminService.listPlans(PRODUCT), [], 'load the plan');
  const shops = useLoad(() => PlatformAdminService.listBusinesses({ productKey: PRODUCT, limit: 500 }), [], 'load shops');
  const plan = plans.data?.find((p) => p.key === planKey) ?? null;

  const [form, setForm] = useState({ name: '', description: '', monthly: '', annual: '', users: '' });
  const [features, setFeatures] = useState<Feature[]>([]);
  const [newFeature, setNewFeature] = useState('');
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!plan) return;
    setForm({ name: plan.name, description: plan.description ?? '', monthly: plan.monthlyPrice?.toString() ?? '', annual: plan.annualPrice?.toString() ?? '', users: plan.userLimit?.toString() ?? '' });
    setFeatures(plan.features ?? []);
    setDirty(false);
  }, [plan]);

  const edit = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setDirty(true); };
  const editFeatures = (next: Feature[]) => { setFeatures(next); setDirty(true); };
  const addFeature = () => {
    const label = newFeature.trim();
    if (!label) return;
    let key = slug(label);
    while (features.some((f) => f.key === key)) key = `${key}_2`;
    editFeatures([...features, { key, label }]);
    setNewFeature('');
  };
  const move = (i: number, by: number) => {
    const next = [...features];
    const [f] = next.splice(i, 1);
    next.splice(Math.max(0, Math.min(next.length, i + by)), 0, f);
    editFeatures(next);
  };

  const save = async () => {
    if (!plan) return;
    setSaving(true);
    try {
      await PlatformAdminService.savePlan({
        productKey: PRODUCT, planKey: plan.key, name: form.name.trim(), description: form.description.trim() || null,
        monthlyPrice: naira(form.monthly), annualPrice: naira(form.annual), userLimit: form.users.trim() ? Math.max(1, Math.floor(Number(form.users))) : null,
        features: features.filter((f) => f.label.trim()).map((f) => ({ ...f, label: f.label.trim() })),
        // what this page doesn't show is sent back unchanged
        onboardingNote: plan.onboardingNote, billingCycle: plan.billingCycle, setupFee: plan.setupFee, trialDays: plan.trialDays,
        storeLimit: plan.storeLimit, status: plan.status, isDefault: plan.isDefault, isPublic: plan.isPublic, sortOrder: plan.sortOrder,
        note: 'Edited in the admin console',
      });
      toast.success('Plan saved', { description: 'Publish it when you want the website to show it.' });
      await plans.reload();
    } catch (cause) { toast.error('Plan not saved', { description: errorDetail(cause) }); } finally { setSaving(false); }
  };
  const publish = async () => {
    if (!plan) return;
    setPublishing(true);
    try { await PlatformAdminService.publishPlan({ productKey: PRODUCT, planKey: plan.key, note: 'Published from the admin console' }); toast.success(`${plan.name} is on the website`); await plans.reload(); }
    catch (cause) { toast.error('Not published', { description: errorDetail(cause) }); } finally { setPublishing(false); }
  };

  const onPlan = (shops.data ?? []).filter((b) => b.planKey === planKey && !b.isSandbox);
  const unpublished = plan && (plan.publishedAt === null || (plan.publishedAt && plan.updatedAt && plan.updatedAt > plan.publishedAt));

  return (
    <Page>
      <Link to="/admin/billing" className="mb-3 inline-flex text-[13px] text-ink-2 no-underline hover:text-ink">← Billing and plans</Link>
      <LoadState loading={plans.loading && !plans.data} error={plans.error} onRetry={plans.reload} />
      {plans.data && !plan && <p className="m-0 text-[14px] text-ink-2">This plan doesn't exist. <Link to="/admin/billing">Back to plans</Link></p>}
      {plan && (
        <>
          <PageHeader eyebrow="Plan" title={plan.name}
            subtitle={<span className="inline-flex flex-wrap items-center gap-2"><StatusPill status={plan.status} />{unpublished ? <span className="text-warn-ink">Changes not on the website yet</span> : <span>On the website since {formatDate(plan.publishedAt ?? null)}</span>}</span>}
            actions={<>
              <Button variant="outline" loading={saving} disabled={!dirty || !form.name.trim()} onClick={save}>Save</Button>
              <Button loading={publishing} disabled={dirty || !unpublished} onClick={publish} title={dirty ? 'Save first' : undefined}>Publish</Button>
            </>} />

          <Card>
            <CardHead title="Name and price" hint="Prices are in naira. Shops already on the plan keep what they agreed until they renew." />
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block"><span className="label-mono">Name</span><input className={cn(inputClass, 'mt-1.5')} value={form.name} onChange={(e) => edit({ name: e.target.value })} /></label>
              <label className="block"><span className="label-mono">Users</span><input inputMode="numeric" className={cn(inputClass, 'mt-1.5')} placeholder="Empty for any number" value={form.users} onChange={(e) => edit({ users: e.target.value })} /></label>
              <label className="block sm:col-span-2"><span className="label-mono">Who it's for</span><input className={cn(inputClass, 'mt-1.5')} value={form.description} onChange={(e) => edit({ description: e.target.value })} /></label>
              <label className="block"><span className="label-mono">Monthly price</span><input inputMode="numeric" className={cn(inputClass, 'mt-1.5')} placeholder="Empty for custom pricing" value={form.monthly} onChange={(e) => edit({ monthly: e.target.value })} /></label>
              <label className="block"><span className="label-mono">Yearly price</span><input inputMode="numeric" className={cn(inputClass, 'mt-1.5')} placeholder="Empty for no yearly price" value={form.annual} onChange={(e) => edit({ annual: e.target.value })} /></label>
            </div>
          </Card>

          <Card className="mt-4">
            <CardHead title="What's included" hint="Shown as ticks on the website's price cards, in this order." />
            <ul className="m-0 list-none p-0">
              {features.map((f, i) => (
                <li key={f.key} className="flex items-center gap-2 border-b border-line py-2 last:border-0">
                  <span className="text-success-ink" aria-hidden="true">✓</span>
                  <input className={cn(inputClass, 'flex-1')} aria-label={`Feature ${i + 1}`} value={f.label} onChange={(e) => editFeatures(features.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                  <button type="button" className="inline-flex size-9 items-center justify-center rounded-md text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${f.label} up`}>↑</button>
                  <button type="button" className="inline-flex size-9 items-center justify-center rounded-md text-ink-3 hover:bg-hover hover:text-ink disabled:opacity-30" disabled={i === features.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${f.label} down`}>↓</button>
                  <button type="button" className="inline-flex h-9 items-center rounded-md px-2 text-[13px] text-danger hover:bg-danger-soft" onClick={() => editFeatures(features.filter((_, j) => j !== i))}>Remove</button>
                </li>
              ))}
            </ul>
            <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); addFeature(); }}>
              <input className={cn(inputClass, 'flex-1')} placeholder="Add something this plan includes, like Expense tracking" aria-label="New feature" value={newFeature} onChange={(e) => setNewFeature(e.target.value)} />
              <Button type="submit" variant="outline" disabled={!newFeature.trim()}>Add</Button>
            </form>
          </Card>

          <Card className="mt-4" padded={false}>
            <div className="p-5 pb-0"><CardHead title="Shops on this plan" hint={shops.data ? `${formatNumber(onPlan.length)} ${onPlan.length === 1 ? 'shop' : 'shops'}` : undefined} /></div>
            <div className="px-5"><LoadState loading={shops.loading && !shops.data} error={shops.error} onRetry={shops.reload} /></div>
            {shops.data && (onPlan.length === 0
              ? <p className="m-0 px-5 pb-5 text-[13px] text-ink-3">No shops on this plan yet.</p>
              : <ul className="m-0 list-none border-t border-line p-0">
                  {onPlan.map((b) => (
                    <li key={b.orgId}><Link to={`/admin/businesses/${b.orgId}`} className="flex items-center justify-between gap-3 border-b border-line px-5 py-2.5 text-inherit no-underline last:border-0 hover:bg-subtle">
                      <span className="min-w-0"><span className="block truncate text-[14px] text-ink">{b.name}</span><span className="block truncate text-[12.5px] text-ink-3">{b.ownerEmail ?? 'No owner email'} · {formatNumber(b.seatUsed)} users</span></span>
                      <StatusPill status={b.entitlementStatus} />
                    </Link></li>
                  ))}
                </ul>)}
          </Card>
        </>
      )}
    </Page>
  );
}
