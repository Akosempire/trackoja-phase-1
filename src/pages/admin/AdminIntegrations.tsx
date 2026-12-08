// /admin/integrations: the outside services TrackOja uses. One card for how
// shops pay you, then one row per service with its keys behind "Manage". Key
// values go to the server and are never shown again, here or anywhere.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardHead, Page, PageHeader, Pill, cn, inputClass } from '../../components/kit';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { useBillingAvailability } from '../../hooks/useBillingAvailability';
import { supabase } from '../../config/supabase';
import { ADMIN_INTEGRATIONS, BACHS_WEBHOOK_URL, PAYMENT_SETTINGS, type AdminIntegration } from '../../config/adminIntegrations';
import { IntegrationKeysService, isKeysNotSetUp, type IntegrationKeyStatus } from '../../services/integrationKeys.service';
import { errorDetail, errorMessage } from '../../utils/errors';
import { formatDate } from '../../utils/format';
import { LoadState } from './adminUi';
import { PlatformAdminService } from '../../services/platformAdmin.service';

interface GatewayStatus { gateway?: 'paystack' | 'bachs'; available: boolean; mode?: 'live' | 'test' | 'mock'; reason?: string }
type Saved = Map<string, IntegrationKeyStatus>;

function readiness(i: AdminIntegration, saved: Saved): { tone: 'success' | 'warn' | 'neutral'; label: string } {
  const have = i.required.filter((k) => saved.has(k)).length;
  if (have === i.required.length) return { tone: 'success', label: 'Ready' };
  if (have > 0 || i.keys.some((k) => saved.has(k.name))) return { tone: 'warn', label: 'Keys missing' };
  return { tone: 'neutral', label: 'Not set up here' };
}

/** Segmented choice in the dashboard's style */
function Choice<T extends string>({ value, options, onPick, busy, label }: { value: T | null; options: { id: T; label: string }[]; onPick: (v: T) => void; busy: boolean; label: string }) {
  return (
    <div className="inline-flex rounded-md bg-tray p-0.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" disabled={busy} aria-pressed={value === o.id} onClick={() => value !== o.id && onPick(o.id)}
          className={cn('h-8 rounded px-3 text-[13px] disabled:opacity-60', value === o.id ? 'bg-surface font-medium text-ink shadow-[0_0_0_1px_var(--color-line)]' : 'text-ink-2 hover:text-ink')}>{o.label}</button>
      ))}
    </div>
  );
}

export default function AdminIntegrations() {
  const toast = useToast();
  const confirm = useConfirm();
  const { billing, reload: reloadBilling } = useBillingAvailability();
  const [keys, setKeys] = useState<IntegrationKeyStatus[] | null>(null);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [keysLoading, setKeysLoading] = useState(true);
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);
  const [gatewayChecked, setGatewayChecked] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [open, setOpen] = useState<AdminIntegration | null>(null);
  const [copied, setCopied] = useState(false);
  const [moniepoint, setMoniepoint] = useState<Record<string, number | string | null> | null>(null);
  useEffect(() => { void supabase.rpc('platform_moniepoint_health').then(({ data, error }) => { if (!error && data) setMoniepoint(data as Record<string, number | string | null>); }); }, []);

  const loadKeys = useCallback(async () => {
    setKeysLoading(true); setKeysError(null);
    try { setKeys(await IntegrationKeysService.list()); }
    catch (cause) { setKeysError(isKeysNotSetUp(cause) ? 'Saving keys from the dashboard isn’t switched on in the database yet.' : errorMessage(cause, 'load the keys')); }
    finally { setKeysLoading(false); }
  }, []);
  const loadGateway = useCallback(async () => {
    try { const { data, error } = await supabase.functions.invoke('payments-config'); setGateway(error || !data ? null : (data as GatewayStatus)); }
    catch { setGateway(null); } finally { setGatewayChecked(true); }
  }, []);
  useEffect(() => { void loadKeys(); void loadGateway(); }, [loadKeys, loadGateway]);

  const saved: Saved = useMemo(() => new Map((keys ?? []).map((k) => [k.name, k])), [keys]);
  const company = gateway?.gateway ?? (gateway ? 'bachs' : null);
  const realMoney = gateway ? gateway.mode === 'live' : null;

  const setSetting = async (name: string, value: string, done: string, warning?: string) => {
    if (warning && !(await confirm({ title: 'Change how shops pay?', consequence: warning, confirmLabel: 'Change it' }))) return;
    setSwitching(true);
    try { await IntegrationKeysService.set(name, value); toast.success(done, { description: 'It reaches the server within a minute.' }); await loadKeys(); window.setTimeout(() => void loadGateway(), 60_000); }
    catch (cause) { toast.error('Not changed', { description: errorDetail(cause) }); }
    finally { setSwitching(false); }
  };

  /** The switch shops' Pay buttons follow: on (LIVE) or off (free trial only) */
  const online = billing ? billing.paymentSystem === 'LIVE' : null;
  const setOnline = async (on: boolean) => {
    if (on && gateway && !gateway.available) { toast.error('Not switched on', { description: `The payment company isn’t ready yet: ${gateway.reason ?? 'a key is missing.'}` }); return; }
    if (!(await confirm(on
      ? { title: 'Let shops pay online?', consequence: `Shops see Pay buttons on the plan and billing pages and pay through ${company === 'paystack' ? 'Paystack' : 'Bachs'}${realMoney ? ', with real money' : ' in test mode'}.`, confirmLabel: 'Turn on' }
      : { title: 'Stop online payments?', consequence: 'Shops can only start a free trial until you turn payments back on. Payments already made stay.', confirmLabel: 'Turn off', danger: true }))) return;
    setSwitching(true);
    try { await PlatformAdminService.setSetting('billing.payment_system', on ? 'LIVE' : 'DISABLED'); await reloadBilling(); toast.success(on ? 'Online payments on' : 'Online payments off'); }
    catch (cause) { toast.error('Not changed', { description: errorDetail(cause) }); }
    finally { setSwitching(false); }
  };

  const payLine = !gatewayChecked ? 'Checking…'
    : !gateway ? 'Couldn’t reach the payment server to check.'
    : !gateway.available ? `Not ready: ${gateway.reason ?? 'a key is missing.'}`
    : gateway.mode === 'live' ? `Shops pay through ${company === 'paystack' ? 'Paystack' : 'Bachs'}, with real money.`
    : gateway.mode === 'mock' ? 'Pretend payments: no money moves.'
    : `${company === 'paystack' ? 'Paystack' : 'Bachs'} in test mode: no real money moves.`;

  const main = ADMIN_INTEGRATIONS.filter((i) => !i.minor);
  const other = ADMIN_INTEGRATIONS.filter((i) => i.minor);
  const row = (i: AdminIntegration) => {
    const r = readiness(i, saved);
    return (
      <li key={i.id} className="flex items-center gap-4 border-b border-line px-5 py-3.5 last:border-0">
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium text-ink">{i.name}</span>
          <span className="block text-[13px] text-ink-3">{i.forWhat}</span>
          {i.id === 'moniepoint' && moniepoint && (
            <span className="block text-[12.5px] text-ink-2">
              {Number(moniepoint.liveConnections ?? 0)} shops connected · {Number(moniepoint.liveTransactionsToday ?? 0)} payments today
              {Number(moniepoint.liveFailedToday ?? 0) > 0 && <span className="text-warn-ink"> · {Number(moniepoint.liveFailedToday)} failed</span>}
              {Number(moniepoint.liveNeedsReconciliation ?? 0) > 0 && <span className="text-warn-ink"> · {Number(moniepoint.liveNeedsReconciliation)} to check</span>}
            </span>
          )}
        </span>
        {keys && <Pill tone={r.tone}>{r.label}</Pill>}
        <Button variant="outline" className="btn-sm" onClick={() => setOpen(i)}>Manage</Button>
      </li>
    );
  };

  return (
    <Page>
      <PageHeader eyebrow="Integrations" title="Services TrackOja uses" subtitle="Payments, email, photos and the rest. Keys you save go to the server and are never shown again." />

      <Card>
        <CardHead title="How shops pay you" action={<Button variant="ghost" className="btn-sm" onClick={() => { setGatewayChecked(false); void loadGateway(); }}>Check again</Button>} />
        <p className={cn('m-0 flex items-center gap-2 text-[15px]', gateway && !gateway.available ? 'text-warn-ink' : 'text-ink')}>
          <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', !gateway ? 'bg-line-strong' : !gateway.available ? 'bg-warn' : gateway.mode === 'live' ? 'bg-success' : 'bg-brand')} />{payLine}
        </p>
        {online === false && (
          <p className="m-0 mt-2 text-[13px] text-ink-2">Online payment is <strong className="font-medium text-ink">off</strong>, so shops only see “Start free trial”. Turn it on below to show the Pay buttons.</p>
        )}
        <div className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-3">
          <div>
            <p className="label-mono m-0 mb-1.5">Online payment</p>
            <Choice label="Online payment" value={online === null ? null : online ? 'on' : 'off'} busy={switching}
              options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]} onPick={(v) => void setOnline(v === 'on')} />
          </div>
          <div>
            <p className="label-mono m-0 mb-1.5">Payment company</p>
            <Choice label="Payment company" value={company} busy={switching} options={[{ id: 'bachs', label: 'Bachs' }, { id: 'paystack', label: 'Paystack' }]}
              onPick={(v) => void setSetting(PAYMENT_SETTINGS.company, v, `Payments now go through ${v === 'bachs' ? 'Bachs' : 'Paystack'}`, 'Anyone halfway through paying with the other company can still finish, but their payment is only confirmed by that company. Switch when no one is paying.')} />
          </div>
          <div>
            <p className="label-mono m-0 mb-1.5">Money</p>
            <Choice label="Real or test money" value={realMoney === null ? null : realMoney ? 'production' : 'staging'} busy={switching}
              options={[{ id: 'production', label: 'Real money' }, { id: 'staging', label: 'Test only' }]}
              onPick={(v) => void setSetting(PAYMENT_SETTINGS.mode, v, v === 'production' ? 'Real payments on' : 'Test payments on', v === 'production' ? 'Shops will be charged real money from now on.' : 'Shops can’t pay real money until you switch back.')} />
          </div>
        </div>
        {company !== 'paystack' && (
          <div className="mt-4 border-t border-line pt-4">
            <p className="label-mono m-0 mb-1.5">Bachs webhook address</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-tray px-2.5 py-2 font-mono text-[12.5px] text-ink">{BACHS_WEBHOOK_URL}</code>
              <Button variant="outline" className="btn-sm" onClick={() => { void navigator.clipboard?.writeText(BACHS_WEBHOOK_URL).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }); }}>{copied ? 'Copied' : 'Copy'}</Button>
            </div>
            <p className="m-0 mt-1.5 text-[12.5px] text-ink-3">Paste it in Bachs under Webhooks, for checkout.completed and checkout.expired.</p>
          </div>
        )}
        {billing && <p className="m-0 mt-4 border-t border-line pt-4 text-[13px] text-ink-2">New shops get {billing.trialEnabled ? `a ${billing.trialDays}-day free trial` : 'no free trial'}.</p>}
      </Card>

      <div className="mt-4"><LoadState loading={keysLoading && !keys} error={keysError} onRetry={loadKeys} /></div>

      <Card className="mt-4" padded={false}>
        <div className="p-5 pb-0"><CardHead title="Services" hint="“Not set up here” can still mean it works: the key may be saved straight on the server." /></div>
        <ul className="m-0 list-none border-t border-line p-0">{main.map(row)}</ul>
      </Card>
      <Card className="mt-4" padded={false}>
        <div className="p-5 pb-0"><CardHead title="Other" /></div>
        <ul className="m-0 list-none border-t border-line p-0">{other.map(row)}</ul>
      </Card>

      {open && <KeysDialog integration={open} saved={saved} onClose={() => setOpen(null)} onChanged={loadKeys} />}
    </Page>
  );
}

function KeysDialog({ integration, saved, onClose, onChanged }: { integration: AdminIntegration; saved: Saved; onClose: () => void; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (name: string, warning?: string) => {
    if (!value.trim()) return;
    if (warning && saved.has(name) && !(await confirm({ title: 'Replace this key?', consequence: warning, confirmLabel: 'Replace key', danger: true }))) return;
    setBusy(true);
    try { await IntegrationKeysService.set(name, value.trim()); toast.success('Key saved', { description: 'It reaches the server within a minute.' }); setEditing(null); setValue(''); await onChanged(); }
    catch (cause) { toast.error('Key not saved', { description: errorDetail(cause) }); } finally { setBusy(false); }
  };
  const remove = async (name: string, label: string, warning?: string) => {
    if (!(await confirm({ title: `Remove the ${label.toLowerCase()}?`, consequence: warning ?? 'The server falls back to a key saved directly on it, if there is one. If not, this service stops working.', confirmLabel: 'Remove key', danger: true }))) return;
    try { await IntegrationKeysService.remove(name); toast.success('Key removed'); await onChanged(); }
    catch (cause) { toast.error('Key not removed', { description: errorDetail(cause) }); }
  };

  return (
    <Dialog open onClose={() => !busy && onClose()} title={integration.name} description={`${integration.forWhat}.${integration.where ? ` Keys are in ${integration.where}.` : ''}`} wide
      footer={<Button variant="ghost" onClick={onClose}>Done</Button>}>
      <ul className="m-0 list-none p-0">
        {integration.keys.map((k) => {
          const s = saved.get(k.name);
          const needed = integration.required.includes(k.name);
          return (
            <li key={k.name} className="border-b border-line py-3 last:border-0">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-[14px] text-ink">{k.label}{!needed && <span className="ml-1.5 text-[12px] text-ink-3">optional</span>}</span>
                  <span className={cn('block text-[12.5px]', s ? 'text-success-ink' : needed ? 'text-warn-ink' : 'text-ink-3')}>
                    {s ? `Saved${s.hint ? ` · ends ${s.hint}` : ''} · ${formatDate(s.updatedAt)}` : 'Not saved here'}
                  </span>
                  {k.hint && <span className="block text-[12.5px] text-ink-3">{k.hint}</span>}
                </span>
                {editing !== k.name && (
                  <span className="flex shrink-0 gap-1.5">
                    <Button variant="outline" className="btn-sm" onClick={() => { setEditing(k.name); setValue(''); }}>{s ? 'Replace' : 'Add'}</Button>
                    {s && <Button variant="ghost" className="btn-sm !text-danger" onClick={() => void remove(k.name, k.label, k.warning)}>Remove</Button>}
                  </span>
                )}
              </div>
              {editing === k.name && (
                <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void save(k.name, k.warning); }}>
                  <input className={cn(inputClass, 'flex-1 font-mono')} type={k.plain ? 'text' : 'password'} autoComplete="off" spellCheck={false} autoFocus
                    aria-label={k.label} placeholder={k.plain ? 'Value' : 'Paste the key'} value={value} onChange={(e) => setValue(e.target.value)} />
                  <Button type="submit" className="btn-sm" loading={busy} disabled={!value.trim()}>Save</Button>
                  <Button type="button" variant="ghost" className="btn-sm" onClick={() => { setEditing(null); setValue(''); }}>Cancel</Button>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
