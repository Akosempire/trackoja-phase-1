import { registerSW } from 'virtual:pwa-register';
import { offerAppUpdate } from './utils/app-update-state';

/** Discover updates without reloading an active form when the app resumes. */
export function registerAppWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

  // Older workers cached authenticated Supabase GET responses without partitioning
  // by account. Drop that legacy cache as the new worker takes over.
  if ('caches' in window) void caches.delete('supabase-data');

  let reg: ServiceWorkerRegistration | undefined;
  /**
   * Switch to the new version and reload. When the new version is waiting, it's
   * switched in first; when another tab already did that (or nothing is
   * waiting), a plain reload is all that's needed. Either way the page reloads,
   * so "Update now" never ends in "The update didn't load".
   */
  const applyUpdate = async () => {
    let reloaded = false;
    const reload = () => { if (!reloaded) { reloaded = true; window.location.reload(); } };
    navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
    const waiting = reg?.waiting;
    if (waiting) {
      waiting.postMessage({ type: 'SKIP_WAITING' });
      // if the switch doesn't report back quickly, reload anyway
      window.setTimeout(reload, 4000);
    } else {
      reload();
    }
  };

  registerSW({
    immediate: true,
    onNeedRefresh: () => offerAppUpdate(applyUpdate),
    onRegisteredSW: (_workerUrl, registration) => {
      reg = registration;
      if (!registration) return;
      const checkForUpdate = () => {
        if (document.visibilityState === 'visible') {
          void registration.update().catch(() => { /* Offline clients retry later. */ });
        }
      };
      window.addEventListener('focus', checkForUpdate);
      document.addEventListener('visibilitychange', checkForUpdate);
      window.setInterval(checkForUpdate, 15 * 60 * 1000);
    },
  });
}
