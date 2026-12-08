import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { StoreService } from '../../services/store.service';
import { StoreContextManager } from '../../utils/store-context';
import type { Store } from '../../types';
import { Card, CardHead, Pill, inputClass } from '../kit';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { useToast } from '../ui/Toast';
import { errorMessage } from '../../utils/errors';

/**
 * The business's stores, for the owner: see them, switch to one, and add
 * another (the plan's store limit is checked by the server).
 */
export function BranchesCard() {
  const toast = useToast();
  const { user, profile, refreshProfile } = useAuth();
  const [branches, setBranches] = useState<Store[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user || !profile?.currentOrgId) return;
    const all = await StoreService.getUserStores(user.id).catch(() => [] as Store[]);
    setBranches(all.filter((s) => s.orgId === profile.currentOrgId).sort((x, y) => x.createdAt.localeCompare(y.createdAt)));
  }, [user, profile?.currentOrgId]);
  useEffect(() => { void load(); }, [load]);

  const open = () => { setName(''); setAddress(''); setPhone(''); setProblem(null); setAdding(true); };

  const add = async (e?: FormEvent) => {
    e?.preventDefault();
    if (name.trim().length < 2) { setProblem('Enter a store name.'); return; }
    setBusy(true);
    setProblem(null);
    try {
      const branch = await StoreService.addBranch({ name: name.trim(), address: address.trim(), phone: phone.trim() });
      setAdding(false);
      setBranches((all) => [...(all ?? []), branch]);
      toast.success('Store added', { description: `${branch.name} is ready. Switch to it here or from the store menu at the top.` });
      void load();
    } catch (cause) {
      setProblem(errorMessage(cause, 'add the store'));
    } finally { setBusy(false); }
  };

  const switchTo = async (branch: Store) => {
    if (!user) return;
    try {
      await StoreService.setCurrentStore(user.id, branch.id);
      StoreContextManager.switchStore(branch, user.id);
      await refreshProfile();
      toast.success(`Now working in ${branch.name}`);
    } catch (cause) {
      toast.error("Store didn't switch", { description: errorMessage(cause, 'switch store') });
    }
  };

  return (
    <Card aria-labelledby="stores-title">
      <CardHead title={<span id="stores-title">Stores</span>} hint="Each store has its own stock, till and sales"
        action={<Button className="btn-sm" variant="outline" onClick={open}>Add store</Button>} />
      {branches === null ? (
        <p className="m-0 text-[13px] text-ink-3">Loading stores…</p>
      ) : (
        <ul className="m-0 list-none divide-y divide-line p-0">
          {branches.map((b) => {
            const current = b.id === profile?.currentStoreId;
            return (
              <li key={b.id} className="flex items-center justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium text-ink">{b.name}</span>
                  {b.address && <span className="block truncate text-[12.5px] text-ink-3">{b.address}</span>}
                </span>
                {current ? <Pill tone="brand">You're here</Pill> : <Button className="btn-sm" variant="ghost" onClick={() => void switchTo(b)}>Switch</Button>}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={adding} onClose={() => setAdding(false)} title="Add store"
        description="It starts with no products or stock. Move stock to it with Transfers."
        footer={<><Button variant="ghost" onClick={() => setAdding(false)} disabled={busy}>Cancel</Button><Button onClick={() => void add()} loading={busy}>Add store</Button></>}>
        <form onSubmit={add} className="grid gap-3.5">
          {problem && <p className="m-0 rounded-md bg-danger-soft px-3 py-2 text-[13px] text-danger" role="alert">{problem}</p>}
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">Store name
            <input className={inputClass} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ikeja shop" data-autofocus />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink"><span>Address <span className="font-normal text-ink-3">(optional)</span></span>
            <input className={inputClass} value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink"><span>Phone <span className="font-normal text-ink-3">(optional)</span></span>
            <input className={inputClass} value={phone} inputMode="tel" onChange={(e) => setPhone(e.target.value)} />
          </label>
          <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
        </form>
      </Dialog>
    </Card>
  );
}
