import { BusinessActivity } from '../components/BusinessActivity';
import { activityTypes, businessActivity, stockState, stockQuantity } from '../utils/business-activity';
import { routeModule } from '../utils/merchant-experience';
import { JobService, type JobSummary } from '../services/job.service';
import { TrialStatus } from '../components/TrialStatus';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type SVGProps } from 'react';
import { Link } from 'react-router-dom';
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
import { StateBlock } from '../components/ui/StateBlock';
import { Disclosure } from '../components/ui/Disclosure';
import { getBusinessExperience, type DashboardMetric } from '../config/businessExperience';
import { isResolvableMetric } from '../config/dashboardMetrics';
import type { AuditLog, Product, Sale, SalesSummary, Store, TopProduct } from '../types';

type PaymentMethodSummary = Awaited<ReturnType<typeof ReportService.getSalesByPaymentMethod>>[number];
import { formatMoney, formatNumber } from '../utils/format';
import { Card, CardHead, Page, Stat, btn, cn } from '../components/kit';
import { AlertIcon, ChevronRightIcon, CustomersIcon, KitchenIcon, ProductsIcon, ReportsIcon, SalesIcon, ScanIcon } from '../components/icons';
import { errorMessage } from '../utils/errors';
import { byHour, chartHours, runningTotal } from '../utils/hourly';
import { SalesFigures } from '../components/home/SalesFigures';
import { SalesByHour } from '../components/home/SalesByHour';
import type { SaleTime } from '../services/report.service';

type Icon = ComponentType<SVGProps<SVGSVGElement> & { width?: number; height?: number }>;

export function greetingForNow(name?: string, now = new Date()) {
  const hour = now.getHours();
  const time = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return `${time}${name ? `, ${name}` : ''}`;
}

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

function actionIcon(route: string): Icon {
  if (route.startsWith('/inventory/receive')) return ProductsIcon;
  if (route.startsWith('/inventory')) return ProductsIcon;
  if (route.startsWith('/customers')) return CustomersIcon;
  if (route.startsWith('/kitchen')) return KitchenIcon;
  if (route.startsWith('/reports')) return ReportsIcon;
  if (route.startsWith('/sales/history') || route === '/sales') return SalesIcon;
  return ScanIcon;
}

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

  const [jobs, setJobs] = useState<JobSummary | null>(null);
  const [store, setStore] = useState<Store | null>(null);
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [yesterday, setYesterday] = useState<SalesSummary | null>(null);
  const [methods, setMethods] = useState<PaymentMethodSummary[] | null>(null);
  const [methodsBefore, setMethodsBefore] = useState<PaymentMethodSummary[] | null>(null);
  const [timesToday, setTimesToday] = useState<SaleTime[] | null>(null);
  const [timesYesterday, setTimesYesterday] = useState<SaleTime[] | null>(null);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [lowStock, setLowStock] = useState<Product[] | null>(null);
  const [kitchenOrders, setKitchenOrders] = useState<Sale[] | null>(null);
  const [refundCount, setRefundCount] = useState<number | null>(null);
  const [customerCount, setCustomerCount] = useState<number | null>(null);
  const [topProducts, setTopProducts] = useState<TopProduct[] | null>(null);
  const [activity, setActivity] = useState<AuditLog[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [partialFailures, setPartialFailures] = useState(0);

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
      setStore(null); setJobs(null); setSummary(null); setYesterday(null); setMethods(null); setMethodsBefore(null); setTimesToday(null); setTimesYesterday(null); setProducts(null); setLowStock(null);
      setKitchenOrders(null); setRefundCount(null); setCustomerCount(null); setTopProducts(null); setActivity(null);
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
      const [storeRow, sales, before, byMethod, byMethodBefore, saleTimes, saleTimesBefore, allProducts, low, logs, orders, refundRows, customers, jobSummary, top] = await Promise.all([
        StoreService.getStore(storeId),
        canReadReports ? optional(ReportService.getSalesSummary(storeId, from, to)) : Promise.resolve(null),
        canReadReports ? ReportService.getSalesSummary(storeId, yesterdayStart.toISOString(), yesterdaySameTime.toISOString()).catch(() => null) : Promise.resolve(null),
        canReadReports ? ReportService.getSalesByPaymentMethod(storeId, from, to).catch(() => null) : Promise.resolve(null),
        canReadReports ? ReportService.getSalesByPaymentMethod(storeId, yesterdayStart.toISOString(), yesterdaySameTime.toISOString()).catch(() => null) : Promise.resolve(null),
        canReadReports ? ReportService.getSaleTimes(storeId, from, to).catch(() => null) : Promise.resolve(null),
        // the whole of yesterday, drawn faintly behind today's bars
        canReadReports ? ReportService.getSaleTimes(storeId, yesterdayStart.toISOString(), todayStart.toISOString()).catch(() => null) : Promise.resolve(null),
        canReadInventory ? optional(ProductService.getProducts(storeId)) : Promise.resolve(null),
        canReadInventory ? optional(ProductService.getProducts(storeId, { status: 'active', lowStockOnly: true })) : Promise.resolve(null),
        optional(AuditService.getStoreAuditLogs(storeId, 8, 0, permittedActivityTypes)),
        category === 'restaurant' && canReadSales ? optional(SaleService.getKitchenOrders(storeId)) : Promise.resolve(null),
        canReadSales ? optional(SaleService.getRefundCount(storeId, from, to)) : Promise.resolve(null),
        canReadCustomers ? optional(CustomerService.getCustomers(storeId)) : Promise.resolve(null),
        canReadJobs ? optional(JobService.summary(storeId)) : Promise.resolve(null),
        canReadReports ? optional(ReportService.getTopProducts(storeId, from, to, 3)) : Promise.resolve(null),
      ]);
      if (request !== dashboardRequest.current) return;
      setStore(storeRow);
      setJobs(jobSummary);
      setSummary(sales);
      setYesterday(before);
      setMethods(byMethod);
      setMethodsBefore(byMethodBefore);
      setTimesToday(saleTimes);
      setTimesYesterday(saleTimesBefore);
      setProducts(allProducts);
      setLowStock(low?.filter((p) => p.trackInventory && stockState(p)).sort((a, b) => a.stockQty - b.stockQty) ?? null);
      setActivity(logs === null ? null : businessActivity(logs, permittedActivityTypes));
      setKitchenOrders(orders);
      setRefundCount(refundRows);
      setCustomerCount(customers?.length ?? null);
      setTopProducts(top);
      setPartialFailures(failed);
      setUpdatedAt(new Date());
    } catch (err) {
      if (request === dashboardRequest.current) setError(errorMessage(err, 'load your dashboard'));
    } finally {
      if (request === dashboardRequest.current) { setLoading(false); setRefreshing(false); }
    }
  }, [storeId, permissionsLoading, canReadReports, canReadInventory, canReadSales, canReadCustomers, canReadJobs, category]);

  useEffect(() => { void loadDashboard(); }, [loadDashboard]);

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

  if (loading || permissionsLoading) return <PageLoader />;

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
  // the little lines start when trading starts, not at midnight
  const firstHour = Math.min(nowHour, chartHours(hourlyToday, hourlyYesterday, nowHour)[0]);
  const topTotal = summary?.totalRevenue ?? 0;

  return (
    <Page className="dash home">
      <TrialStatus />

      <header className="mb-4">
        <p className="m-0 truncate text-[13px] font-medium text-ink-3">{store?.name ?? experience.displayName}</p>
        <h1 className="m-0 mt-0.5 text-[22px] font-semibold leading-tight text-ink sm:text-[26px]">{greetingForNow(profile?.firstName)}</h1>
      </header>

      {(primary || quick.length > 0) && (
        <nav className="mb-4 lg:mb-6 lg:flex lg:items-stretch lg:gap-3" aria-label="Quick actions">
          {primary && (
            <Link to={primary.to} className={cn(btn('primary', 'lg'), 'home-primary min-h-14 w-full gap-2 rounded-xl text-[17px] shadow-card lg:h-auto lg:w-72 lg:shrink-0')}>
              <SalesIcon width={20} height={20} aria-hidden="true" />{primary.label}
            </Link>
          )}
          {quick.length > 0 && (
            <ul className={cn('m-0 grid list-none gap-2 p-0 lg:flex-1', primary && 'mt-2 lg:mt-0', quick.length >= 4 ? 'grid-cols-4' : quick.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}>
              {quick.map(({ label, to, icon: I }) => (
                <li key={to} className="min-w-0">
                  <Link to={to} className="flex h-full min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl border border-line bg-surface px-1 py-2 text-center text-[12px] font-medium leading-tight text-ink no-underline hover:bg-subtle">
                    <span className="grid h-8 w-8 place-items-center rounded-full bg-brand-soft text-brand-ink"><I width={17} height={17} aria-hidden="true" /></span>
                    <span className="line-clamp-2 break-words">{label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </nav>
      )}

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
        <div className="grid items-start gap-4 lg:grid-cols-5 lg:gap-6">
            {canReadReports && summary && (
              <div className="flex min-w-0 flex-col gap-4 lg:col-span-3 lg:row-start-1 lg:gap-6">
                <SalesFigures
                  f={{
                    revenue: summary.totalRevenue,
                    count: summary.transactionCount,
                    cash: methods ? methods.filter((m) => m.method === 'cash').reduce((a, m) => a + m.amount, 0) : null,
                    refunds: refundCount,
                    before: yesterday ? { revenue: yesterday.totalRevenue, count: yesterday.transactionCount, cash: methodsBefore ? methodsBefore.filter((m) => m.method === 'cash').reduce((a, m) => a + m.amount, 0) : null } : null,
                    runningToday: runningTotal(hourlyToday).slice(firstHour, nowHour + 1),
                    runningYesterday: runningTotal(hourlyYesterday).slice(firstHour, nowHour + 1),
                    runningCountToday: runningTotal(hourlyToday, 'count').slice(firstHour, nowHour + 1),
                    runningCountYesterday: runningTotal(hourlyYesterday, 'count').slice(firstHour, nowHour + 1),
                  }}
                  updatedLabel={updatedAt ? `Updated ${updatedAt.toLocaleTimeString('en-NG', { hour: 'numeric', minute: '2-digit' })}` : 'Refresh'}
                  onRefresh={() => loadDashboard(true)}
                  refreshing={refreshing}
                />
                {timesToday && summary.transactionCount > 0 && (
                  <SalesByHour today={hourlyToday} yesterday={timesYesterday ? hourlyYesterday : null} nowHour={nowHour} capped={timesToday.length >= 5000} />
                )}
                {summary.transactionCount === 0 && primary && (
                  <p className="m-0 -mt-1 text-[13px] text-ink-3">{experience.emptyStates.dashboard}</p>
                )}
              </div>
            )}

            <Card className="home-attention min-w-0 lg:col-span-2 lg:col-start-4 lg:row-start-1" aria-label="Needs attention">
              <CardHead title="Needs attention" />
              {attention.length === 0 ? (
                <p className="m-0 flex items-center gap-2 text-sm text-ink-2"><span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />Nothing needs you right now.</p>
              ) : (
                <ul className="m-0 -mx-1 list-none p-0">
                  {attention.slice(0, 5).map((item) => (
                    <li key={item.key}>
                      <Link to={item.to} className="flex min-h-12 items-center gap-3 rounded-lg px-1 py-2.5 text-inherit no-underline hover:bg-subtle">
                        <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-full', item.tone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn-ink')}>
                          <AlertIcon width={16} height={16} aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-ink">{item.title}</span>
                          <span className="block truncate text-xs text-ink-3">{item.body}</span>
                        </span>
                        <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3" aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {canReadReports && topProducts && topProducts.length > 0 && (
              <Card className="min-w-0 lg:col-span-3">
                <CardHead title="Selling best today" action={<Link className="tap text-[13px] font-semibold text-brand-ink no-underline" to="/reports">See reports</Link>} />
                <ol className="m-0 list-none space-y-3 p-0">
                  {topProducts.slice(0, 3).map((p, index) => {
                    const width = topTotal > 0 ? (p.revenue / topTotal) * 100 : 0;
                    return (
                      <li key={p.productId ?? p.productName}>
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="min-w-0 truncate text-ink"><span className="mr-2 text-ink-3 tabular-nums">{index + 1}</span>{p.productName}</span>
                          <span className="shrink-0 font-semibold tabular-nums text-ink">{formatMoney(p.revenue)}</span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-tray" aria-hidden="true"><span className="block h-full rounded-full bg-brand" style={{ width: `${Math.max(2, width)}%` }} /></div>
                      </li>
                    );
                  })}
                </ol>
              </Card>
            )}

            {glance.length > 0 && (
              <section aria-label={`${experience.displayName} figures`} className="grid min-w-0 grid-cols-2 gap-3 lg:col-span-3">
                {glance.map(({ metric, value, sub }) => {
                  const link = metric.linkTo && (metric.linkTo.startsWith('/jobs') ? canReadJobs : canUseAction(metric.linkTo)) ? metric.linkTo : null;
                  const tile = <Stat label={metric.label} value={value} hint={sub} />;
                  return link
                    ? <Link key={metric.key} to={link} className="text-inherit no-underline" aria-label={`${metric.label}: ${value}. Open details`}>{tile}</Link>
                    : <div key={metric.key}>{tile}</div>;
                })}
              </section>
            )}


            {activity !== null && activity.length > 0 && (
              <div className="min-w-0 lg:col-span-2 lg:col-start-4 lg:row-start-2">
                <Disclosure summary="Recent activity">
                  <BusinessActivity logs={activity.slice(0, 5)} actorId={profile?.id} actorName={profile?.firstName} />
                  <Link className={btn('ghost', 'sm')} to="/activity">See all activity</Link>
                </Disclosure>
              </div>
            )}
        </div>
      )}
    </Page>
  );
}
