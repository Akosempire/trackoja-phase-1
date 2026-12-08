import { useEffect, useState, useSyncExternalStore } from 'react';
import { pendingUpdate, subscribeToUpdate } from '../utils/app-update-state';
import { Button } from './ui/Button';
import { BrandMark } from './BrandMark';
import { APP_NAME } from '../config/brand';

/** If the page still hasn't reloaded by then, reload it ourselves */
const RELOAD_AFTER_MS = 8_000;

/**
 * A small card that floats at the bottom of the screen when a new version is
 * ready. It doesn't cover the page header, and "Later" hides it until the next
 * visit. While updating it shows the moving logo and how far along it is; the
 * page reloads by itself at the end.
 */
export function AppUpdateBanner() {
  const update = useSyncExternalStore(subscribeToUpdate, pendingUpdate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [later, setLater] = useState(false);
  const [percent, setPercent] = useState(0);

  // the download and restart can't report real progress, so it eases towards 95% and the reload finishes it
  useEffect(() => {
    if (!busy) return;
    setPercent(3);
    const tick = window.setInterval(() => setPercent((p) => Math.min(95, p + Math.max(0.4, (95 - p) * 0.07))), 120);
    // the new version is already downloaded, so a plain reload always picks it up
    const giveUp = window.setTimeout(() => window.location.reload(), RELOAD_AFTER_MS);
    return () => { window.clearInterval(tick); window.clearTimeout(giveUp); };
  }, [busy]);

  if (!update || later) return null;

  const run = async () => {
    setBusy(true);
    setError(false);
    // on success the page reloads, so busy stays on until then
    try { await update(); } catch { if (navigator.onLine === false) { setBusy(false); setError(true); } else window.location.reload(); }
  };

  const shown = Math.round(percent);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[90] flex justify-center p-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:justify-end sm:p-5" role="status" aria-live="polite">
      <div className="app-update-card pointer-events-auto flex w-full max-w-[420px] items-start gap-3 rounded-2xl border border-line bg-surface p-4 shadow-pop">
        <span className="relative grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft">
          <BrandMark className="size-6" moving={busy} />
          {!error && !busy && <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-surface bg-brand" />}
        </span>
        <div className="min-w-0 flex-1">
          {busy ? (
            <>
              <p className="m-0 flex items-baseline justify-between gap-3 text-[14px] font-semibold text-ink">
                <span>Updating {APP_NAME}…</span>
                <span className="tabular-nums text-[13px] font-medium text-ink-2">{shown}%</span>
              </p>
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-tray" role="progressbar" aria-label="Update progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={shown}>
                <div className="h-full rounded-full bg-brand transition-[width] duration-150 ease-out" style={{ width: `${shown}%` }} />
              </div>
              <p className="m-0 mt-2 text-[12.5px] leading-5 text-ink-3">The page reloads by itself when it’s done.</p>
            </>
          ) : (
            <>
              <p className="m-0 text-[14px] font-semibold text-ink">{error ? 'The update didn’t load' : `A new version of ${APP_NAME} is ready`}</p>
              <p className="m-0 mt-0.5 text-[13px] leading-5 text-ink-2">
                {error ? 'Check your connection, then try again.' : 'Save anything you’re in the middle of, then update. It takes a few seconds.'}
              </p>
              <div className="mt-3 flex gap-2">
                <Button className="btn-sm" onClick={run}>{error ? 'Try again' : 'Update now'}</Button>
                <Button className="btn-sm" variant="ghost" onClick={() => setLater(true)}>Later</Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
