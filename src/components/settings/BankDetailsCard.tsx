import { useEffect, useId, useState } from 'react';
import { useToast } from '../ui/Toast';
import { Card, btn, cn, inputClass } from '../kit';
import { StoreService } from '../../services/store.service';
import { forgetShopPayTo } from '../RemindButton';
import { errorDetail } from '../../utils/errors';

const BANKS = ['Access Bank', 'Fidelity Bank', 'First Bank', 'FCMB', 'GTBank', 'Kuda', 'Moniepoint', 'OPay', 'PalmPay', 'Polaris Bank', 'Stanbic IBTC', 'Sterling Bank', 'UBA', 'Union Bank', 'Wema Bank', 'Zenith Bank'];

/** Settings → Bank account. Added to WhatsApp reminders and receipts that still have something to pay. */
export function BankDetailsCard({ storeId, canUpdate }: { storeId: string; canUpdate: boolean }) {
  const toast = useToast();
  const id = useId();
  const [saved, setSaved] = useState<{ name: string; number: string; accountName: string } | null | undefined>(undefined);
  const [form, setForm] = useState({ name: '', number: '', accountName: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    StoreService.getStoreSettings(storeId)
      .then((s) => {
        const v = { name: s.bankName ?? '', number: s.bankAccountNumber ?? '', accountName: s.bankAccountName ?? '' };
        setSaved(v); setForm(v);
      })
      .catch(() => { setSaved(null); });
  }, [storeId]);
  if (saved === undefined) return null;

  const digits = form.number.replace(/\D/g, '');
  const filled = [form.name.trim(), digits, form.accountName.trim()].filter(Boolean).length;
  const problem = filled > 0 && filled < 3 ? 'Enter the bank, the account number and the account name.'
    : digits && digits.length !== 10 ? 'An account number has 10 digits.' : null;
  const dirty = !saved || form.name.trim() !== saved.name || digits !== saved.number || form.accountName.trim() !== saved.accountName;

  const save = async (clear = false) => {
    setSaving(true);
    const next = clear ? { name: '', number: '', accountName: '' } : { name: form.name.trim(), number: digits, accountName: form.accountName.trim() };
    try {
      await StoreService.setBankDetails(storeId, next);
      forgetShopPayTo(storeId);
      setSaved(next); setForm(next);
      toast.success(clear ? 'Bank account removed' : 'Bank account saved', { description: clear ? undefined : 'It now shows on WhatsApp reminders and receipts with a balance.' });
    } catch (e) { toast.error('Not saved', { description: errorDetail(e) }); }
    finally { setSaving(false); }
  };

  return (
    <Card aria-labelledby={`${id}-title`}>
      <div className="card-head mb-4">
        <h2 id={`${id}-title`} className="m-0 text-[14px] font-medium text-ink">Bank account for customer payments</h2>
        <p className="m-0 mt-0.5 text-[13px] text-ink-3">Added to WhatsApp reminders and to receipts that still have something to pay, so customers can pay you by transfer.</p>
      </div>
      <form className="grid gap-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); if (!problem && dirty) void save(); }}>
        <label className="block"><span className="label-mono">Bank</span>
          <input className={cn(inputClass, 'mt-1.5 h-11')} list={`${id}-banks`} autoComplete="off" placeholder="GTBank" value={form.name} disabled={!canUpdate || saving} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <datalist id={`${id}-banks`}>{BANKS.map((b) => <option key={b} value={b} />)}</datalist>
        </label>
        <label className="block"><span className="label-mono">Account number</span>
          <input className={cn(inputClass, 'mt-1.5 h-11 font-mono tracking-wide')} inputMode="numeric" autoComplete="off" maxLength={13} placeholder="0123456789" value={form.number} disabled={!canUpdate || saving} onChange={(e) => setForm({ ...form, number: e.target.value })} />
        </label>
        <label className="block"><span className="label-mono">Account name</span>
          <input className={cn(inputClass, 'mt-1.5 h-11')} autoComplete="off" placeholder="As your bank shows it" value={form.accountName} disabled={!canUpdate || saving} onChange={(e) => setForm({ ...form, accountName: e.target.value })} />
        </label>
        {problem && <p className="m-0 text-[13px] text-danger sm:col-span-3" role="alert">{problem}</p>}
        {canUpdate && (
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <button type="submit" className={cn(btn('primary'), 'min-h-[44px]')} disabled={!dirty || Boolean(problem) || filled === 0 || saving}>{saving ? 'Saving…' : 'Save bank account'}</button>
            {saved?.number && <button type="button" className={cn(btn('ghost'), 'min-h-[44px]')} disabled={saving} onClick={() => void save(true)}>Remove</button>}
          </div>
        )}
      </form>
      {saved?.number && (
        <div className="mt-4 rounded-lg border border-line px-3 py-2.5 text-[13px] text-ink-2">
          <span className="label-mono block">Customers see</span>
          <span className="block font-medium text-ink">Pay by transfer</span>
          {saved.name} · {saved.number}<br />{saved.accountName}
        </div>
      )}
    </Card>
  );
}
