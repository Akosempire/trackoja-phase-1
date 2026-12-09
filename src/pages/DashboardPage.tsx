import { activityTypes, businessActivity, stockState, stockQuantity } from '../utils/business-activity';
import { routeModule } from '../utils/merchant-experience';
import { JobService, type JobSummary } from '../services/job.service';
import { TrialStatus } from '../components/TrialStatus';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type SVGProps } from 'react';
import { Link } from '../routes/nav';
import { useAuth } from '../contexts/AuthContext';
import { useBusinessContext } from '../contexts/BusinessContext';
import { usePermissions } from '../hooks/usePermissions';
import { StoreService } from '../services/store.service';
import { ReportService } from '../services/report.service';
import { ProductService } from '../services/product.service';
import { AuditService } from '../services/audit.service';
import { SaleService } from '../services/sale.service';
import { CustomerService } from '../services/customer.service';
import { Button } from '../components/ui/Button';
import { PageLoader } from '../components/ui/PageLoader';
import { readScreen, saveScreen } from '../utils/screenCache';
import { StateBlock } from '../components/ui/StateBlock';
import { getBusinessExperience, type DashboardMetric } from '../config/businessExperience';
import { isResolvableMetric } from '../config/dashboardMetrics';
import type { AuditLog, Product, Sale, SalesSummary, Store, TopProduct } from '../types';

type PaymentMethodSummary = Awaited<ReturnType<typeof ReportService.getSalesByPaymentMethod>>[number];
import { formatMoney, formatNumber } from '../utils/format';
import { Card, CardHead, Page, Stat, btn, cn } from '../components/kit';
import { AddProductIcon, AlertIcon, CashIcon, ChevronRightIcon, CustomersIcon, ExpiryIcon, HistoryIcon, KitchenIcon, ProductsIcon, ReceiveIcon, ReportsIcon, RestockIcon, SalesIcon, ScanIcon, StockIcon, StoreIcon, TrendIcon } from '../components/icons';
import { Tile } from '../components/home/Tile';
import { errorMessage } from '../utils/errors';
import { byHour } from '../utils/hourly';
import { SalesPanel } from '../components/home/SalesPanel';
import { MoneyIn } from '../components/home/MoneyIn';
import { RecentSales } from '../components/home/RecentSales';
import type { SaleTime } from '../services/report.service';

type Icon = ComponentType<SVGProps<SVGSVGElement> & { width?: number; height?: number }>;

import { greetingForNow } from '../utils/greeting';

function daysUntil(dateish: string | undefined): number | null {
  if (!dateish) return null;
  const then = new Date(dateish);
  if (Number.isNaN(then.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  then.setHours(0, 0, 0, 0);
  return Math.round((then.getTime() - today.getTime()) / 86_400_000);
}

/** "Up ₦4,500 on this time yesterday" — or nothing when there's no fair comparison */
export function comparedWithYesterday(today: number, yesterday: number | null): { text: string; tone: 'up' | 'down' | 'same' } | null {
  if (yesterday === null) return null;
  if (today === 0 && yesterday === 0) return null;
  const diff = today - yesterday;
  if (Math.abs(diff) < 0.005) return { text: 'Same as this time yesterday', tone: 'same' };
  return { text: `${diff > 0 ? 'Up' : 'Down'} ${formatMoney(Math.abs(diff))} on this time yesterday`, tone: diff > 0 ? 'up' : 'down' };
}


interface MetricContext {
  jobs: JobSummary | null;
  summary: SalesSummary | null;
  products: Product[] | null;
  lowStock: Product[] | null;
  kitchenOrders: Sale[] | null;
  refundCount: number | null;
  customerCount: number | null;
}
interface ResolvedMetric { metric: DashboardMetric; value: string; sub?: string; count: number }

function resolveMetric(metric: DashboardMetric, ctx: MetricContext): ResolvedMetric | null {
  if (!isResolvableMetric(metric.key)) return null;
  const expiringWithin = (days: number) => (ctx.products ?? []).filter((p) => {
    const left = daysUntil(p.attributes?.expiryDate);
    return left !== null && left >= 0 && left <= days;
  });
  const jobKeys: Record<string, keyof JobSummary> = {
    jobs_due_soon: 'jobsDueSoon', jobs_overdue: 'jobsOverdue', upcoming_fittings: 'upcomingFittings',
    awaiting_pickup: 'awaitingPickup', outstanding_balances: 'outstandingBalances', open_jobs: 'openJobs',
  };
  const n = (count: number, value = String(count), sub?: string): ResolvedMetric => ({ metric, value, sub, count });
  if (jobKeys[metric.key]) {
    if (!ctx.jobs) return null;
    const v = ctx.jobs[jobKeys[metric.key]];
    return n(v, metric.key === 'outstanding_balances' ? formatMoney(v) : String(v), metric.period);
  }
  switch (metric.key) {
    case 'sales_today': return ctx.summary ? n(ctx.summary.transactionCount, formatMoney(ctx.summary.totalRevenue)) : null;
    case 'transactions_today': return ctx.summary ? n(ctx.summary.transactionCount) : null;
    case 'low_stock': return ctx.lowStock ? n(ctx.lowStock.filter((p) => p.stockQty > 0 && p.stockQty <= p.reorderLevel).length) : null;
    case 'unavailable_items': return ctx.products ? n(ctx.products.filter((p) => p.trackInventory && p.stockQty <= 0).length) : null;
    case 'open_orders': return ctx.kitchenOrders ? n(ctx.kitchenOrders.filter((o) => o.orderStatus === 'new').length) : null;
    case 'preparing': return ctx.kitchenOrders ? n(ctx.kitchenOrders.filter((o) => o.orderStatus === 'preparing').length) : null;
    case 'ready': return ctx.kitchenOrders ? n(ctx.kitchenOrders.filter((o) => o.orderStatus === 'ready').length) : null;
    case 'near_expiry': case 'expiring': return ctx.products ? n(expiringWithin(90).length) : null;
    case 'expired': return ctx.products ? n(ctx.products.filter((p) => { const left = daysUntil(p.attributes?.expiryDate); return left !== null && left < 0; }).length) : null;
    case 'clients': return ctx.customerCount === null ? null : n(ctx.customerCount);
    case 'returns': return ctx.refundCount === null ? null : n(ctx.refundCount);
    default: return null;
  }
}

interface QuickAction { label: string; to: string; icon: Icon }
interface AttentionItem { key: string; title: string; body: string; to: string; tone: 'warn' | 'danger' }

/** Each kind of problem keeps its own icon and colour, like the payment methods */
function attentionLook(item: AttentionItem): { icon: Icon; colour: string } {
  switch (item.key) {
    case 'out': return { icon: StockIcon, colour: 'var(--color-danger)' };
    case 'low': return { icon: RestockIcon, colour: 'var(--color-warning)' };
    case 'cat': return { icon: ProductsIcon, colour: 'var(--color-pay-pos)' };
    case 'cust': return { icon: CustomersIcon, colour: 'var(--color-pay-cash)' };
    case 'expired': case 'near_expiry': case 'expiring': return { icon: ExpiryIcon, colour: item.tone === 'danger' ? 'var(--color-danger)' : 'var(--color-warning)' };
    default: return { icon: AlertIcon, colour: item.tone === 'danger' ? 'var(--color-danger)' : 'var(--color-pay-transfer)' };
  }
}

function actionIcon(route: string): Icon {
  if (route.startsWith('/inventory/receive')) return ReceiveIcon;
  if (route.startsWith('/inventory/products/new')) return AddProductIcon;
  if (route.startsWith('/inventory')) return ProductsIcon;
  if (route.startsWith('/customers')) return CustomersIcon;
  if (route.startsWith('/kitchen')) return KitchenIcon;
  if (route.startsWith('/reports')) return ReportsIcon;
  if (route.startsWith('/sales/history') || route === '/sales') return HistoryIcon;
  return ScanIcon;
}

/**
 * The last numbers each store's Overview showed. Coming back to the Overview
 * shows them at once and refreshes quietly, instead of a loader every time.
 * Kept for this visit only (utils/screenCache), per person, store and permission set.
 */
interface DashboardSnapshot {
  store: Store | null; jobs: JobSummary | null; summary: SalesSummary | null; yesterday: SalesSummary | null;
  methods: PaymentMethodSummary[] | null; timesToday: SaleTime[] | null; timesYesterday: SaleTime[] | null;
  products: Product[] | null; lowStock: Product[] | null; kitchenOrders: Sale[] | null; refundCount: number | null;
  customerCount: number | null; topProducts: TopProduct[] | null; recentSales: Sale[] | null; activity: AuditLog[] | null;
  partialFailures: number; updatedAt: Date;
}

/** Pages the side nav already links to: on a computer their shortcuts would repeat it */
const IN_SIDE_NAV = ['/customers', '/sales/history', '/reports', '/kitchen'];

export default function DashboardPage() {
  const { profile } = useAuth();
  const { category, modules } = useBusinessContext();
  const experience = getBusinessExperience(category, modules);
  const enabled = modules ?? experience.defaultModules;
  const { hasPermission, loading: permissionsLoading } = usePermissions();
  const canReadReports = hasPermission('reports:view');
  const canReadInventory = enabled.includes('inventory') && hasPermission('inventory:view');
  const canReadSales = enabled.includes('sales') && hasPermission('sales:view');
  const canReadCustomers = enabled.includes('customers') && hasPermission('customer:view');
  const canReadJobs = enabled.includes('tailoring') && hasPermission('job:view');
  const storeId = profile?.currentStoreId;
  const dashboardRequest = useRef(0);
  const snapshotKey = `${profile?.id ?? ''}:${storeId ?? ''}:${[canReadReports, canReadInventory, canReadSales, canReadCustomers, canReadJobs].map(Number).join('')}:${category ?? ''}`;
  const seed = readScreen<DashboardSnapshot>(`dashboard:${snapshotKey}`);

  const [jobs, setJobs] = useState<JobSummary | null>(seed?.jobs ?? null);
  const [store, setStore] = useState<Store | null>(seed?.store ?? null);
  const [summary, setSummary] = useState<SalesSummary | null>(seed?.summary ?? null);
  const [yesterday, setYesterday] = useState<SalesSummary | null>(seed?.yesterday ?? null);
  const [methods, setMethods] = useState<PaymentMethodSummary[] | null>(seed?.methods ?? null);
  const [timesToday, setTimesToday] = useState<SaleTime[] | null>(seed?.timesToday ?? null);
  const [timesYesterday, setTimesYesterday] = useState<SaleTime[] | null>(seed?.timesYesterday ?? null);
  const [products, setProducts] = useState<Product[] | null>(seed?.products ?? null);
  const [lowStock, setLowStock] = useState<Product[] | null>(seed?.lowStock ?? null);
  const [kitchenOrders, setKitchenOrders] = useState<Sale[] | null>(seed?.kitchenOrders ?? null);
  const [refundCount, setRefundCount] = useState<number | null>(seed?.refundCount ?? null);
  const [customerCount, setCustomerCount] = useState<number | null>(seed?.customerCount ?? null);
  const [topProducts, setTopProducts] = useState<TopProduct[] | null>(seed?.topProducts ?? null);
  const [recentSales, setRecentSales] = useState<Sale[] | null>(seed?.recentSales ?? null);
  const [activity, setActivity] = useState<AuditLog[] | null>(seed?.activity ?? null);
  const [loading, setLoading] = useState(!seed);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(seed?.updatedAt ?? null);
  const [error, setError] = useState<string | null>(null);
  const [partialFailures, setPartialFailures] = useState(seed?.partialFailures ?? 0);

  const loadDashboard = useCallback(async (quiet = false) => {
    if (permissionsLoading) return;
    if (!storeId) {
      setLoading(false);
      setError('Choose a store to see its dashboard.');
      return;
    }
    const request = ++dashboardRequest.current;
    const now = new Date();
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    // the same stretch of yesterday, so a morning isn't compared with a whole day
    const yesterdayStart = new Date(todayStart.getTime() - 86_400_000);
    const yesterdaySameTime = new Date(now.getTime() - 86_400_000);

    if (quiet) setRefreshing(true);
    else {
      setLoading(true);
      setStore(null); setJobs(null); setSummary(null); setYesterday(null); setMethods(null); setTimesToday(null); setTimesYesterday(null); setProducts(null); setLowStock(null);
      setKitchenOrders(null); setRefundCount(null); setCustomerCount(null); setTopProducts(null); setRecentSales(null); setActivity(null);
    }
    setError(null);
    setPartialFailures(0);

    try {
      let failed = 0;
      const optional = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => { failed += 1; return null; });
      const permittedActivityTypes = activityTypes((permission) => hasPermission(permission) && (
        permission.startsWith('inventory') ? canReadInventory
          : permission.startsWith('sales') ? canReadSales
            : permission.startsWith('customer') ? canReadCustomers
              : canReadJobs
      ));
      const from = todayStart.toISOString();
      const to = now.toISOString();
      const [storeRow, sales, before, byMethod, saleTimes, saleTimesBefore, allProducts, , logs, orders, refundRows, customers, jobSummary, top, recent] = await Promise.all([
        StoreService.getStore(storeId),
        canReadReports ? optional(ReportService.getSalesSummary(storeId, from, to)) : Promise.resolve(null),
        canReadReports ? ReportService.getSalesSummary(storeId, yesterdayStart.toISOString(), yesterdaySameTime.toISOString()).catch(() => null) : Promise.resolve(null),
        canReadReports ? ReportService.getSalesByPaymentMethod(storeId, from, to).catch(() => null) : Promise.resolve(null),
        canReadReports ? ReportService.getSaleTimes(storeId, from, to).catch(() => null) : Promise.resolve(null),
        // the whole of yesterday, drawn faintly behind today's bars
        canReadReports ? ReportService.getSaleTimes(storeId, yesterdayStart.toISOString(), todayStart.toISOString()).catch(() => null) : Promise.resolve(null),
        canReadInventory ? optional(ProductService.getProducts(storeId)) : Promise.resolve(null),
        // low stock is worked out from the same product list below (one request instead of two)
        Promise.resolve(null),
        optional(AuditService.getStoreAuditLogs(storeId, 8, 0, permittedActivityTypes)),
        category === 'restaurant' && canReadSales ? optional(SaleService.getKitchenOrders(storeId)) : Promise.resolve(null),
        canReadSales ? optional(SaleService.getRefundCount(storeId, from, to)) : Promise.resolve(null),
        canReadCustomers ? optional(CustomerService.getCustomers(storeId)) : Promise.resolve(null),
        canReadJobs ? optional(JobService.summary(storeId)) : Promise.resolve(null),
        canReadReports ? optional(ReportService.getTopProducts(storeId, from, to, 3)) : Promise.resolve(null),
        canReadSales ? SaleService.getSales(storeId, { status: 'completed', limit: 4 }).catch(() => null) : Promise.resolve(null),
      ]);
      if (request !== dashboardRequest.current) return;
      const low = allProducts ? allProducts.filter((p) => p.status === 'active' && p.trackInventory && p.stockQty <= p.reorderLevel) : null;
      setStore(storeRow);
      setJobs(jobSummary);
      setSummary(sales);
      setYesterday(before);
      setMethods(byMethod);
      setTimesToday(saleTimes);
      setTimesYesterday(saleTimesBefore);
      setProducts(allProducts);
      setLowStock(low?.filter((p) => p.trackInventory && stockState(p)).sort((a, b) => a.stockQty - b.stockQty) ?? null);
      setActivity(logs === null ? null : businessActivity(logs, permittedActivityTypes));
      setKitchenOrders(orders);
      setRefundCount(refundRows);
      setCustomerCount(customers?.length ?? null);
      setTopProducts(top);
      setRecentSales(recent);
      setPartialFailures(failed);
      const at = new Date();
      setUpdatedAt(at);
      saveScreen<DashboardSnapshot>(`dashboard:${snapshotKey}`, {
        store: storeRow, jobs: jobSummary, summary: sales, yesterday: before, methods: byMethod, timesToday: saleTimes,
        timesYesterday: saleTimesBefore, products: allProducts,
        lowStock: low?.filter((p) => p.trackInventory && stockState(p)).sort((a, b) => a.stockQty - b.stockQty) ?? null,
        kitchenOrders: orders, refundCount: refundRows, customerCount: customers?.length ?? null, topProducts: top, recentSales: recent,
        activity: logs === null ? null : businessActivity(logs, permittedActivityTypes), partialFailures: failed, updatedAt: at,
      });
    } catch (err) {
      if (request === dashboardRequest.current) setError(errorMessage(err, 'load your dashboard'));
    } finally {
      if (request === dashboardRequest.current) { setLoading(false); setRefreshing(false); }
    }
  }, [storeId, permissionsLoading, canReadReports, canReadInventory, canReadSales, canReadCustomers, canReadJobs, category, snapshotKey]);

  // with last time's numbers on screen, refresh without the loader
  useEffect(() => { void loadDashboard(Boolean(readScreen(`dashboard:${snapshotKey}`))); }, [loadDashboard, snapshotKey]);

  const canUseAction = (route: string) => {
    if (permissionsLoading || (routeModule(route) && !enabled.includes(routeModule(route)!))) return false;
    if (route === '/jobs') return hasPermission('job:create');
    if (route.startsWith('/sales') && route !== '/sales/checkout') return canReadSales;
    if (route === '/sales/checkout') return hasPermission('sales:create');
    if (route === '/inventory/products/new') return hasPermission('product:create');
    if (route === '/inventory/receive') return canReadInventory && hasPermission('purchase:view');
    if (route === '/kitchen') return canReadSales;
    if (route.startsWith('/inventory')) return canReadInventory;
    if (route === '/customers/new') return hasPermission('customer:create');
    if (route.startsWith('/customers')) return canReadCustomers;
    if (route.startsWith('/jobs')) return route.includes('new=1') ? hasPermission('job:create') : canReadJobs;
    if (route === '/reports') return canReadReports;
    if (route === '/settings') return hasPermission('store:update');
    return true;
  };

  const resolved = useMemo(() => {
    const ctx: MetricContext = { jobs, summary, products, lowStock, kitchenOrders, refundCount, customerCount };
    return experience.dashboard.filter((m) => m.implemented).map((m) => resolveMetric(m, ctx)).filter((e): e is ResolvedMetric => e !== null);
  }, [experience, jobs, summary, products, lowStock, kitchenOrders, refundCount, customerCount]);

  if ((loading || permissionsLoading) && !seed) return <PageLoader />;

  const t = experience.terminology;
  const primary = experience.primaryAction.implemented && canUseAction(experience.primaryAction.route)
    ? { label: experience.primaryAction.label, to: experience.primaryAction.route === '/jobs' ? '/jobs?new=1' : experience.primaryAction.route }
    : null;

  // Up to four one-tap shortcuts: this business type's own first, then common ones
  const quick: QuickAction[] = [];
  const offer = (label: string, to: string) => {
    if (quick.length >= 4 || quick.some((q) => q.to === to) || to === primary?.to || !canUseAction(to)) return;
    quick.push({ label, to, icon: actionIcon(to) });
  };
  experience.secondaryActions.filter((a) => a.implemented).forEach((a) => offer(a.label, a.route));
  offer('Receive stock', '/inventory/receive');
  offer(`${t.customer}s`, '/customers');
  offer('Sales history', '/sales/history');
  offer('Reports', '/reports');

  // Things to act on, most urgent first. Each issue appears once, with its fix one tap away.
  const outOfStock = lowStock?.filter((p) => p.stockQty <= 0) ?? [];
  const runningLow = lowStock?.filter((p) => p.stockQty > 0) ?? [];
  const names = (list: Product[]) => list.slice(0, 2).map((p) => p.name).join(', ') + (list.length > 2 ? ` and ${list.length - 2} more` : '');
  const uncategorized = products?.filter((p) => !p.categoryId).length ?? null;
  const urgentMetricKeys = new Set(['jobs_overdue', 'expired', 'open_orders', 'ready', 'near_expiry', 'expiring', 'awaiting_pickup', 'jobs_due_soon']);
  const attention: AttentionItem[] = [
    canReadInventory && outOfStock.length > 0
      ? { key: 'out', title: `${formatNumber(outOfStock.length)} out of stock`, body: names(outOfStock), to: '/inventory/low-stock', tone: 'danger' as const } : null,
    canReadInventory && runningLow.length > 0
      ? { key: 'low', title: `${formatNumber(runningLow.length)} running low`, body: runningLow.slice(0, 2).map((p) => `${p.name} (${stockQuantity(p.stockQty, p.unit)} left)`).join(', ') + (runningLow.length > 2 ? ` and ${runningLow.length - 2} more` : ''), to: '/inventory/low-stock', tone: 'warn' as const } : null,
    ...resolved.filter((r) => urgentMetricKeys.has(r.metric.key) && r.count > 0).map((r) => {
      const link = r.metric.linkTo && (r.metric.linkTo.startsWith('/jobs') ? canReadJobs : canUseAction(r.metric.linkTo)) ? r.metric.linkTo : null;
      return link ? { key: r.metric.key, title: `${r.metric.label}: ${r.value}`, body: r.sub ?? 'Open to see which ones', to: link, tone: (r.metric.tone === 'danger' || r.metric.key === 'expired' || r.metric.key === 'jobs_overdue' ? 'danger' : 'warn') as 'danger' | 'warn' } : null;
    }),
    canReadInventory && uncategorized !== null && uncategorized > 0
      ? { key: 'cat', title: `${uncategorized} ${t.lineItem.toLowerCase()}${uncategorized === 1 ? '' : 's'} without a category`, body: 'Categories make checkout and reports easier to scan.', to: '/inventory/categories', tone: 'warn' as const } : null,
    canReadCustomers && customerCount === 0 && canUseAction('/customers/new')
      ? { key: 'cust', title: `No ${t.customer.toLowerCase()} records yet`, body: `Add ${t.customer.toLowerCase()}s to track repeat buyers and what they owe.`, to: '/customers/new', tone: 'warn' as const } : null,
  ].filter((x): x is AttentionItem => Boolean(x));

  // Business-type figures that aren't problems: shown small, once
  const glanceKeys = new Set(['sales_today', 'transactions_today', 'low_stock', 'unavailable_items', ...urgentMetricKeys]);
  const glance = resolved.filter((r) => !glanceKeys.has(r.metric.key) && !(r.metric.key === 'clients' && customerCount === 0));

  const hasAvailableData = activity !== null || jobs !== null || summary !== null || products !== null || customerCount !== null || kitchenOrders !== null;
  const nowHour = new Date().getHours();
  const hourlyToday = byHour(timesToday);
  const hourlyYesterday = byHour(timesYesterday);
  // bars are measured against the best seller, so they compare the products with each other
  const topTotal = Math.max(0, ...(topProducts ?? []).slice(0, 3).map((p) => p.revenue));

  return (
    <Page className="dash home lg:pt-6!">
      <TrialStatus />

      {/* who and where, the main actions, and today at a glance; money in on a dotted panel beside it */}
      <section className="mb-8 grid min-w-0 gap-8 lg:mb-10 lg:grid-cols-2 lg:gap-12">
        <div className="min-w-0">
          <p className="m-0 truncate font-mono text-[13px] text-ink-2">{store?.name ?? experience.displayName} · {new Date().toLocaleDateString('en-NG', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          <h1 className="m-0 mt-2 text-balance font-serif text-[30px] font-normal leading-[36px] tracking-[-0.01em] text-ink sm:text-[48px] sm:leading-[54px]">{greetingForNow(profile?.firstName)}</h1>
          {(primary || quick.length > 0) && (
            <nav className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" aria-label="Quick actions">
              {primary && (
                <Link to={primary.to} className={cn(btn('primary', 'md'), 'home-primary gap-2 max-sm:w-full')}>
                  <SalesIcon width={16} height={16} aria-hidden="true" />{primary.label}
                </Link>
              )}
              {quick.length > 0 && (
                <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:flex sm:flex-wrap">
                  {quick.map(({ label, to, icon: I }) => (
                    <li key={to} className={cn('min-w-0', IN_SIDE_NAV.some((r) => to.startsWith(r)) && 'lg:hidden')}>
                      <Link to={to} className={cn(btn('outline', 'md'), 'w-full justify-start gap-2 whitespace-normal px-3 leading-tight max-sm:text-[13px] sm:justify-center')}>
                        <I width={15} height={15} className="shrink-0 text-ink-3" aria-hidden="true" />
                        <span className="min-w-0">{label}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </nav>
          )}
          <div className="mt-6 grid grid-cols-2 gap-x-3 gap-y-4 sm:mt-8 sm:gap-x-7 sm:gap-y-5">
            <Tile icon={StoreIcon} label="Store" value={store?.name ?? experience.displayName} />
            {summary && <Tile icon={SalesIcon} label="Sales made" value={`${formatNumber(summary.transactionCount)} today`} to={canReadSales ? '/sales/history' : undefined} />}
            {methods && <Tile icon={CashIcon} label="Cash taken" value={formatMoney(methods.find((m) => m.method === 'cash')?.amount ?? 0)} to={hasPermission('sales:create') ? '/till' : undefined} />}
            {recentSales && recentSales[0] && <Tile icon={HistoryIcon} label="Last sale" value={`${formatMoney(recentSales[0].total)} · ${new Date(recentSales[0].createdAt).toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit' })}`} to={`/sales/${recentSales[0].id}`} />}
            {topProducts && topProducts[0] && <Tile icon={TrendIcon} label="Selling best" value={topProducts[0].productName} />}
            <Tile icon={AlertIcon} label="Needs attention" tone={attention.length ? 'warn' : 'ok'} value={attention.length ? `${attention.length} to look at` : 'Nothing right now'} to={attention.length ? attention[0].to : undefined} />
          </div>
        </div>
        {canReadReports && methods && (
          <div className="dotfield-sm relative flex items-center justify-center sm:min-h-[300px] sm:rounded-lg sm:border sm:border-line sm:p-8">
            <div className="w-full sm:max-w-sm"><MoneyIn methods={methods} canTill={hasPermission('sales:create')} /></div>
          </div>
        )}
      </section>

      {partialFailures > 0 && !error && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-warn-soft px-4 py-2.5 text-[13px] text-warn-ink" role="status">
          <span>{partialFailures} part{partialFailures === 1 ? '' : 's'} of the dashboard could not load. Those figures are hidden.</span>
          <Button variant="ghost" className="btn-sm" onClick={() => loadDashboard(true)}>Try again</Button>
        </div>
      )}

      {error ? (
        <Card>
          <StateBlock variant="error" title="Could not load the dashboard" body={error}
            actions={<Button variant="outline" className="btn-sm" onClick={() => loadDashboard()}>Try again</Button>} />
        </Card>
      ) : !hasAvailableData ? (
        <Card>
          <StateBlock variant="unavailable" title="Dashboard data unavailable"
            body="There's nothing on the dashboard for your role, or it didn't load. Try again."
            actions={partialFailures > 0 && <Button variant="outline" className="btn-sm" onClick={() => loadDashboard()}>Try again</Button>} />
        </Card>
      ) : (
        // phone: one column, most useful first. Computer: today's sales beside the
        // money and what needs doing; the overview across; then best sellers and recent sales.
        <div className="grid min-w-0 gap-4 lg:grid-cols-5 lg:items-stretch">
          {canReadReports && summary && storeId && (
            <div className="min-w-0 lg:col-span-3">
              <SalesPanel
                storeId={storeId}
                today={{
                  revenue: summary.totalRevenue,
                  count: summary.transactionCount,
                  refunds: refundCount,
                  before: yesterday ? { revenue: yesterday.totalRevenue, count: yesterday.transactionCount } : null,
                  hourly: timesToday ? hourlyToday : null,
                  hourlyYesterday: timesYesterday ? hourlyYesterday : null,
                }}
                nowHour={nowHour}
                updatedLabel={updatedAt ? `Updated ${updatedAt.toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit' })}` : 'Refresh'}
                refreshing={refreshing}
                onRefresh={() => loadDashboard(true)}
                emptyHint={primary ? experience.emptyStates.dashboard : undefined}
              />
            </div>
          )}
          <div className={cn('flex min-w-0 flex-col gap-4', canReadReports && summary ? 'lg:col-span-2' : 'lg:col-span-5')}>
            <Card className="home-attention min-w-0 lg:flex-1" aria-label="Needs attention">
              <CardHead title="Needs attention" />
              {attention.length === 0 ? (
                <p className="m-0 flex items-center gap-2 text-sm text-ink-2"><span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />Nothing needs you right now.</p>
              ) : (
                <ul className="m-0 -mx-1 list-none p-0">
                  {attention.slice(0, 5).map((item) => { const look = attentionLook(item); const ItemIcon = look.icon; return (
                    <li key={item.key}>
                      <Link to={item.to} className="flex min-h-12 items-center gap-3 rounded-lg px-1 py-2.5 text-inherit no-underline hover:bg-subtle">
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ color: look.colour, background: `color-mix(in srgb, ${look.colour} 12%, transparent)` }} aria-hidden="true"><ItemIcon width={16} height={16} /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-ink">{item.title}</span>
                          <span className="block truncate text-xs text-ink-3">{item.body}</span>
                        </span>
                        <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3" aria-hidden="true" />
                      </Link>
                    </li>
                  ); })}
                </ul>
              )}
            </Card>
          </div>
            {canReadReports && topProducts && topProducts.length > 0 && (
              <Card className="min-w-0 lg:col-span-3 lg:h-full">
                <CardHead title="Selling best today" action={<Link className="tap text-[13px] font-semibold text-brand-ink no-underline" to="/reports">See reports</Link>} />
                <ol className="m-0 list-none space-y-3 p-0">
                  {topProducts.slice(0, 3).map((p, index) => {
                    const width = topTotal > 0 ? (p.revenue / topTotal) * 100 : 0;
                    return (
                      <li key={p.productId ?? p.productName}>
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="min-w-0 truncate text-ink"><span className="mr-2 text-ink-3 tabular-nums">{index + 1}</span>{p.productName}</span>
                          <span className="shrink-0 text-right">
                            <span className="block font-semibold tabular-nums text-ink">{formatMoney(p.revenue)}</span>
                            {p.quantitySold > 0 && <span className="block text-[11px] text-ink-3 tabular-nums">{formatNumber(p.quantitySold)} sold</span>}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-tray" aria-hidden="true"><span className="block h-full rounded-full bg-brand" style={{ width: `${Math.max(2, width)}%` }} /></div>
                      </li>
                    );
                  })}
                </ol>
              </Card>
            )}
          {canReadSales && recentSales && <div className="min-w-0 lg:col-span-2 [&>section]:h-full"><RecentSales sales={recentSales} /></div>}
            {glance.length > 0 && (
              <section aria-label={`${experience.displayName} figures`} className="grid min-w-0 grid-cols-2 gap-3 lg:col-span-5 lg:grid-cols-4">
                {glance.map(({ metric, value, sub }) => {
                  const link = metric.linkTo && (metric.linkTo.startsWith('/jobs') ? canReadJobs : canUseAction(metric.linkTo)) ? metric.linkTo : null;
                  const tile = <Stat label={metric.label} value={value} hint={sub} />;
                  return link
                    ? <Link key={metric.key} to={link} className="text-inherit no-underline" aria-label={`${metric.label}: ${value}. Open details`}>{tile}</Link>
                    : <div key={metric.key}>{tile}</div>;
                })}
              </section>
            )}
        </div>
      )}
    </Page>
  );
}
