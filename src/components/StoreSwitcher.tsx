import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { StoreService } from '../services/store.service';
import { StoreContextManager } from '../utils/store-context';
import type { Store } from '../types';
import { CheckIcon, StoreIcon, UnfoldIcon } from './icons';
import { cn } from './kit';

// The branch you're working in, at the top of the side nav. With more than one
// branch it opens a list to switch. Switching updates the user's
// current_store_id (which drives the STORE_SWITCHED audit log entry) and the
// local StoreContextManager state used for store-scoped queries.
export function StoreSwitcher({ compact = false, crumb = false }: { compact?: boolean; crumb?: boolean }) {
  const { user, profile, refreshProfile } = useAuth();
  const [stores, setStores] = useState<Store[]>([]);
  const [switching, setSwitching] = useState(false);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!user) return;
    const load = () => StoreService.getUserStores(user.id)
      .then(setStores)
      .catch((err) => console.error('Load stores error:', err));
    void load();
    // a branch added in Settings shows here straight away
    window.addEventListener('trackoja:stores', load);
    return () => window.removeEventListener('trackoja:stores', load);
  }, [user]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const choose = async (storeId: string) => {
    setOpen(false);
    if (!user || !profile || storeId === profile.currentStoreId) return;
    const nextStore = stores.find((s) => s.id === storeId);
    if (!nextStore) return;
    setSwitching(true);
    try {
      await StoreService.setCurrentStore(user.id, storeId);
      StoreContextManager.switchStore(nextStore, user.id);
      await refreshProfile();
    } catch (err) {
      console.error('Switch store error:', err);
    } finally {
      setSwitching(false);
    }
  };

  if (stores.length === 0) return null;
  const current = stores.find((s) => s.id === profile?.currentStoreId) ?? stores[0];
  const many = stores.length > 1;

  // In the top bar: a breadcrumb that opens the branch list
  if (crumb) {
    return (
      <div ref={box} className="relative min-w-0">
        <button type="button" onClick={() => many && setOpen(!open)} disabled={switching || !many}
          aria-haspopup={many ? 'listbox' : undefined} aria-expanded={many ? open : undefined}
          aria-label={many ? `Branch: ${current.name}. Switch branch` : `Branch: ${current.name}`}
          className={cn('inline-flex h-[30px] max-w-[220px] items-center gap-1.5 rounded-md px-1.5 text-[13px] text-ink disabled:opacity-100', many && 'hover:bg-hover')}>
          <StoreIcon width={14} height={14} className="shrink-0 text-ink-3" />
          <span className="min-w-0 truncate">{switching ? 'Switching...' : current.name}</span>
          {many && <UnfoldIcon width={13} height={13} className="shrink-0 text-ink-3" />}
        </button>
        {open && (
          <ul role="listbox" aria-label="Branches" className="absolute left-0 top-full z-50 mt-1 max-h-72 w-60 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-pop">
            {stores.map((s) => {
              const selected = s.id === current.id;
              return (
                <li key={s.id} role="option" aria-selected={selected}>
                  <button type="button" onClick={() => choose(s.id)}
                    className={cn('flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px]', selected ? 'text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink')}>
                    <span className="min-w-0 flex-1 truncate">{s.name}</span>
                    {selected && <CheckIcon width={14} height={14} className="text-brand-ink" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  }

  // One branch: just say where you are. There's nothing to switch to.
  if (!many) {
    return (
      <div className={cn('flex items-center gap-2.5', compact ? 'size-10 justify-center' : 'min-h-10 px-1')} title={compact ? current.name : undefined} aria-label={`Branch: ${current.name}`}>
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-tray text-ink-2"><StoreIcon width={16} height={16} /></span>
        {!compact && <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink">{current.name}</span>}
      </div>
    );
  }

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => many && setOpen(!open)}
        disabled={switching}
        aria-haspopup={many ? 'listbox' : undefined}
        aria-expanded={many ? open : undefined}
        aria-label={many ? `Branch: ${current.name}. Switch branch` : `Branch: ${current.name}`}
        title={compact ? current.name : undefined}
        className={cn('flex w-full items-center gap-2.5 rounded-lg border border-line bg-surface text-left shadow-card transition-colors',
          compact ? 'size-10 justify-center p-0' : 'min-h-12 px-2.5 py-1.5', many ? 'hover:bg-subtle' : 'cursor-default')}
      >
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-tray text-ink-2"><StoreIcon width={16} height={16} /></span>
        {!compact && (
          <>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-[13px] font-semibold text-ink">{switching ? 'Switching...' : current.name}</span>
              <span className="block truncate text-[11px] text-ink-3">Switch branch · {stores.length}</span>
            </span>
            {many && <UnfoldIcon width={16} height={16} className="shrink-0 text-ink-3" />}
          </>
        )}
      </button>
      {open && (
        <ul role="listbox" aria-label="Branches" className={cn('absolute z-50 mt-1 max-h-72 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-lg', compact ? 'left-0 w-56' : 'left-0 right-0')}>
          {stores.map((s) => {
            const selected = s.id === current.id;
            return (
              <li key={s.id} role="option" aria-selected={selected}>
                <button type="button" onClick={() => choose(s.id)}
                  className={cn('flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px]', selected ? 'font-semibold text-ink' : 'text-ink-2 hover:bg-subtle hover:text-ink')}>
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  {selected && <CheckIcon width={15} height={15} className="text-brand-ink" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
