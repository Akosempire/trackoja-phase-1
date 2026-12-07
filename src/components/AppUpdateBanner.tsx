import { useState, useSyncExternalStore } from 'react';
import { pendingUpdate, subscribeToUpdate } from '../utils/app-update-state';
import { Button } from './ui/Button';
import { BrandMark } from './BrandMark';
import { APP_NAME } from '../config/brand';

/**
 * A small card that floats at the bottom of the screen when a new version is
 * ready. It doesn't cover the page header, and "Later" hides it until the next
 * visit.
 */
export function AppUpdateBanner() {
  const update = useSyncExternalStore(subscribeToUpdate, pendingUpdate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [later, setLater] = useState(false);
  if (!update || later) return null;

  const run = async () => {
    setBusy(true);
    setError(false);
    try { await update(); } catch { setError(true); } finally { setBusy(false); }
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[90] flex justify-center p-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:justify-end sm:p-5" role="status" aria-live="polite">
      <div className="app-update-card pointer-events-auto flex w-full max-w-[420px] items-start gap-3 rounded-2xl border border-line bg-surface p-4 shadow-pop">
        <span className="relative grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft">
          <BrandMark className="size-6" />
          {!error && <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-surface bg-brand" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[14px] font-semibold text-ink">{error ? 'The update didn’t load' : `A new version of ${APP_NAME} is ready`}</p>
          <p className="m-0 mt-0.5 text-[13px] leading-5 text-ink-2">
            {error ? 'Check your connection, then try again.' : 'Save anything you’re in the middle of, then update. It takes a few seconds.'}
          </p>
          <div className="mt-3 flex gap-2">
            <Button className="btn-sm" loading={busy} onClick={run}>{error ? 'Try again' : 'Update now'}</Button>
            <Button className="btn-sm" variant="ghost" disabled={busy} onClick={() => setLater(true)}>Later</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
