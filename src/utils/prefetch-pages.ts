/**
 * After the app has loaded, quietly download the other screens one by one so
 * opening them later is instant. Skipped on data-saver and slow (2G) networks,
 * and stops if the tab is hidden. Same files the router loads, so nothing is
 * downloaded twice.
 */
const pages = import.meta.glob(['../pages/**/*.tsx', '!../pages/landing/**', '!../pages/auth/**', '!../pages/legal/**', '!../pages/admin/**']);

// the screens people open most, fetched first
const FIRST = ['sales/CheckoutPage', 'inventory/ProductsPage', 'sales/SalesHistoryPage', 'customers/CustomersListPage', 'inventory/ProductFormPage',
  'sales/ReceiptPage', 'inventory/restock/RestockHubPage', 'inventory/restock/ReceiveStockPage', 'reports/ReportsPage', 'till/TillPage',
  'customers/WhoOwesPage', 'expenses/ExpensesPage', 'staff/StaffPage', 'SettingsPage', 'MorePage', 'inventory/StockLotsPage'];
const AT_ONCE = 3;

let started = false;
export function prefetchPages(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? '')) return;
  const rank = (path: string) => { const i = FIRST.findIndex((f) => path.endsWith(`/${f}.tsx`)); return i < 0 ? FIRST.length : i; };
  const queue = Object.entries(pages).sort(([a], [b]) => rank(a) - rank(b)).map(([, load]) => load);
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  const idle = (fn: () => void) => (ric ? ric(fn, { timeout: 3000 }) : window.setTimeout(fn, 400));
  let running = 0;
  const next = () => {
    while (running < AT_ONCE && queue.length && document.visibilityState !== 'hidden') {
      const load = queue.shift()!;
      running += 1;
      load().catch(() => undefined).finally(() => { running -= 1; idle(next); });
    }
  };
  // carry on when the person comes back to the tab
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') idle(next); });
  window.setTimeout(() => idle(next), 1500);
}
