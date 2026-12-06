// Home screen sample day: sales through the day so far, and yesterday's whole day
import * as F from '../app-fixtures';
type Mock = (svc: string, key: string, value: unknown) => void;

// a typical shop: a morning rush, a quiet early afternoon, an evening rush
const SHAPE = [0, 0, 0, 0, 0, 0, 0, 1, 4, 6, 5, 4, 3, 2, 2, 3, 5, 7, 6, 4, 2, 1, 0, 0];

function day(start: Date, untilHour: number, scale: number) {
  const sales: { at: string; total: number }[] = [];
  for (let h = 0; h <= untilHour && h < 24; h++) {
    const n = Math.round(SHAPE[h] * scale);
    for (let i = 0; i < n; i++) {
      const at = new Date(start); at.setHours(h, Math.floor((i * 53) % 60), 0, 0);
      sales.push({ at: at.toISOString(), total: [1500, 2200, 3200, 4800, 900, 6500][(h + i) % 6] });
    }
  }
  return sales;
}

export default function home(mock: Mock, _f: typeof F) {
  const now = new Date();
  const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
  const yStart = new Date(todayStart.getTime() - 86_400_000);
  const today = day(todayStart, now.getHours(), 1);
  const yesterday = day(yStart, 23, 0.85);
  // the 30 days before yesterday, for the overview charts
  const history: { at: string; total: number }[] = [];
  for (let k = 2; k <= 62; k++) { const d = new Date(todayStart.getTime() - k * 86_400_000); history.push(...day(d, 23, 0.6 + ((k * 7) % 5) / 10)); }
  const within = (list: typeof today, from: string, to: string) => list.filter((s) => s.at >= from && s.at < to);
  const sum = (list: typeof today) => ({ totalRevenue: list.reduce((a, s) => a + s.total, 0), transactionCount: list.length, averageSale: 0, taxTotal: 0, discountTotal: 0, voidedCount: 0 });
  mock('ReportService', 'getSaleTimes', async (_s: string, from: string, to: string) => within([...history, ...yesterday, ...today], from, to));
  mock('ReportService', 'getSalesSummary', async (_s: string, from: string, to: string) => sum(within([...history, ...yesterday, ...today], from, to)));
  mock('ReportService', 'getSalesByPaymentMethod', async (_s: string, from: string, to: string) => {
    const total = sum(within([...history, ...yesterday, ...today], from, to)).totalRevenue;
    return [{ method: 'transfer', amount: Math.round(total * 0.55), transactionCount: 1 }, { method: 'cash', amount: Math.round(total * 0.3), transactionCount: 1 }, { method: 'pos', amount: total - Math.round(total * 0.55) - Math.round(total * 0.3), transactionCount: 1 }];
  });
  mock('SaleService', 'getRefundCount', 1);
  mock('SaleService', 'getSales', [
    { id: 's1', saleNumber: 'S-1042', customerName: 'Stella Okafor', total: 6500, createdAt: new Date(now.getTime() - 4 * 60_000).toISOString() },
    { id: 's2', saleNumber: 'S-1041', customerName: '', total: 2200, createdAt: new Date(now.getTime() - 19 * 60_000).toISOString() },
    { id: 's3', saleNumber: 'S-1040', customerName: 'Musa Bello', total: 14700, createdAt: new Date(now.getTime() - 52 * 60_000).toISOString() },
    { id: 's4', saleNumber: 'S-1039', customerName: '', total: 900, createdAt: new Date(now.getTime() - 75 * 60_000).toISOString() },
  ]);
  // side nav badges: an open till and two transfers waiting to be checked
  mock('TillService', 'current', { sessionId: 'till-1', storeId: 'fixture-store', status: 'open', openedAt: todayStart.toISOString(), closedAt: null, openedBy: 'u1', closedBy: null, openingFloat: 5000 });
  mock('SaleService', 'getPendingPayments', [{ id: 'pp1' }, { id: 'pp2' }]);
  // ?branches=1 previews a business with a single branch
  if (new URLSearchParams(location.search).get('branches') === '1') mock('StoreService', 'getUserStores', [{ id: 'fixture-store', name: 'Ikeja branch', status: 'active' }]);
}
