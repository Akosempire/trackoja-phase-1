import { useEffect, useState, type FormEvent } from 'react';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { inputClass } from '../kit';

export interface QuickAddValues { name: string; price: number; quantity: number; barcode: string }

/**
 * Add a product without leaving the sale: name, price, how many are here, and
 * the scanned barcode. When `needsApproval`, the button says so and a manager
 * or the owner approves with their PIN next.
 */
export function QuickAddDialog({ open, barcode, name: startName, needsApproval, busy, error, onClose, onSubmit }: {
  open: boolean; barcode: string; name: string; needsApproval: boolean; busy: boolean; error: string | null;
  onClose: () => void; onSubmit: (values: QuickAddValues) => void;
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(startName); setPrice(''); setQuantity('1'); setCode(barcode); setProblem(null);
  }, [open, barcode, startName]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const n = name.trim();
    const p = Number(price.replace(/,/g, ''));
    const q = Number(quantity);
    if (!n) { setProblem('Enter the product name.'); return; }
    if (!price.trim() || !Number.isFinite(p) || p < 0) { setProblem('Enter the selling price.'); return; }
    if (!Number.isInteger(q) || q < 0) { setProblem('Enter how many you have, as a whole number.'); return; }
    setProblem(null);
    onSubmit({ name: n, price: p, quantity: q, barcode: code.trim() });
  };

  const shown = problem ?? error;
  return (
    <Dialog open={open} onClose={onClose} title="Add product"
      description={needsApproval
        ? 'It goes straight onto this sale. A manager or the owner approves it with their PIN.'
        : 'It goes straight onto this sale. You can add more details later in Products.'}
      footer={<>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => submit()} loading={busy}>{needsApproval ? 'Ask for approval' : 'Add product'}</Button>
      </>}>
      <form onSubmit={submit} className="grid gap-3.5">
        {shown && <p className="m-0 rounded-md bg-danger-soft px-3 py-2 text-[13px] text-danger" role="alert">{shown}</p>}
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">Product name
          <input className={inputClass} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} data-autofocus autoComplete="off" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">Selling price (₦)
            <input className={inputClass} value={price} inputMode="decimal" placeholder="0" onChange={(e) => setPrice(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">How many you have
            <input className={inputClass} value={quantity} inputMode="numeric" onChange={(e) => setQuantity(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
        </div>
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink"><span>Barcode <span className="font-normal text-ink-3">(optional)</span></span>
          <input className={`${inputClass} font-mono`} value={code} maxLength={64} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
        </label>
        <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
