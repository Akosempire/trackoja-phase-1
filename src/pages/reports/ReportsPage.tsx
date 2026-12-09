import { useWorkspaceState } from '../../hooks/useWorkspaceState';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '../../routes/nav';
import { useAuth } from '../../contexts/AuthContext';
import { useBusinessContext } from '../../contexts/BusinessContext';
import { usePermissions } from '../../hooks/usePermissions';
import { ReportService } from '../../services/report.service';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { SectionState, StateBlock } from '../../components/ui/StateBlock';
import { Card, CardHead, Page, PageHeader, Stat, btn, cn } from '../../components/kit';
import { getBusinessExperience } from '../../config/businessExperience';
import {
  formatReportDateRange,
  getReportDateRange,
  REPORT_DATE_RANGE_PRESETS,
  type ReportDateRangePreset,
} from '../../utils/report-date-ranges';
import { formatMoney, formatNumber } from '../../utils/format';
import { lineItemPlural, recordSaleAction } from '../../utils/business-language';
import type {
  SalesSummary,
  PaymentMethodBreakdown,
  TopProduct,
  InventoryValuation,
  CustomerBalancesSummary,
} from '../../types';
import { errorMessage } from '../../utils/errors';
import { paymentColour, paymentLabel } from '../../utils/payment-methods';
import { ExpenseService } from '../../services/expense.service';
import { RestockService, type SupplierBalance } from '../../services/restock.service';
import { CustomerService } from '../../services/customer.service';
import { ExportReportDialog } from '../../components/reports/ExportReportDialog';
import { useStoreName } from '../../components/RemindButton';
import { dateOnlyRange, storeWorth, totalOwedToSuppliers } from '../../utils/reportExport';
import type { Customer } from '../../types';


const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** A thin horizontal meter. `value` is 0–100. */
function Meter({ value, tone = 'bg-brand', label }: { value: number; tone?: string; label?: string }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-tray" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <span className={cn('block h-full rounded-full', tone)} style={{ width: `${Math.min(100, Math.max(value > 0 ? 2 : 0, value))}%` }} />
    </div>
  );
}

export default function ReportsPage() {
  const { profile } = useAuth();
  const { category, loading: businessLoading } = useBusinessContext();
  const { hasPermission, loading: permissionsLoading } = usePermissions();
  const experience = getBusinessExperience(category);
  const storeId = profile?.currentStoreId;
  const salesRequest = useRef(0);
  const snapshotRequest = useRef(0);

  const [preset, setPreset] = useWorkspaceState<ReportDateRangePreset>('report-period', 'today');
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [grossProfit, setGrossProfit] = useState<number | null>(null);
  const [paymentBreakdown, setPaymentBreakdown] = useState<PaymentMethodBreakdown[]>([]);
  const [topProducts, setTopProducts] = useState<TopProduct[]>([]);
  const [inventoryValuation, setInventoryValuation] = useState<InventoryValuation | null>(null);
  const [customerBalances, setCustomerBalances] = useState<CustomerBalancesSummary | null>(null);
  const [expenseTotal, setExpenseTotal] = useState<number | null>(null);
  const [suppliers, setSuppliers] = useState<SupplierBalance[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const storeName = useStoreName();
  const [loadingSales, setLoadingSales] = useState(true);
  const [loadingSnapshots, setLoadingSnapshots] = useState(true);
  const [salesError, setSalesError] = useState<string | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  const range = useMemo(() => getReportDateRange(preset), [preset]);
  const rangeLabel = useMemo(() => formatReportDateRange(range), [range]);
  const itemPlural = lineItemPlural(experience.terminology.lineItem);
  const canRecordSale = !permissionsLoading && hasPermission('sales:create');
  const canAddProduct = !permissionsLoading && hasPermission('product:create');
  const canSeeCost = !permissionsLoading && hasPermission('cost:view');

  const loadSales = useCallback(async () => {
    if (!storeId) {
      setLoadingSales(false);
      setSalesError('Choose a business workspace to view its reports.');
      return;
    }
    const request = ++salesRequest.current;
    setLoadingSales(true);
    setSalesError(null);
    setSummary(null);
    setGrossProfit(null);
    setPaymentBreakdown([]);
    setTopProducts([]);
    setExpenseTotal(null);
    const days = dateOnlyRange(range);
    // expenses are their own question: if they don't load, the sales figures still stand
    ExpenseService.summary(storeId, days.from, days.to)
      .then((rows) => { if (request === salesRequest.current) setExpenseTotal(rows.reduce((sum, row) => sum + row.total, 0)); })
      .catch(() => {});
    try {
      const [nextSummary, payments, products, profit] = await Promise.all([
        ReportService.getSalesSummary(storeId, range.from, range.to),
        // each panel below the totals stands on its own; one failing doesn't blank the report
        ReportService.getSalesByPaymentMethod(storeId, range.from, range.to).catch(() => []),
        ReportService.getTopProducts(storeId, range.from, range.to, 10).catch(() => []),
        // Profit is an estimate from current cost prices; when it cannot be read the
        // rest of the report still stands, so its failure is not the page's failure.
        ReportService.getProfitSummary(storeId, range.from, range.to).catch(() => null),
      ]);
      if (request !== salesRequest.current) return;
      setSummary(nextSummary);
      setGrossProfit(typeof profit === 'number' && Number.isFinite(profit) ? profit : null);
      setPaymentBreakdown(payments);
      setTopProducts(products);
    } catch (error) {
      if (request === salesRequest.current) setSalesError(errorMessage(error, 'load sales reports'));
    } finally {
      if (request === salesRequest.current) setLoadingSales(false);
    }
  }, [range, storeId]);

  const loadSnapshots = useCallback(async () => {
    if (!storeId) {
      setLoadingSnapshots(false);
      setSnapshotError('Choose a business workspace to view its stock snapshot.');
      return;
    }
    const request = ++snapshotRequest.current;
    setLoadingSnapshots(true);
    setSnapshotError(null);
    setInventoryValuation(null);
    setCustomerBalances(null);
    try {
      const [inventory, balances, supplierList, customerList] = await Promise.all([
        ReportService.getInventoryValuation(storeId),
        ReportService.getCustomerBalancesSummary(storeId),
        // the two lists only fill "Money owed"; the worth still shows if they fail
        RestockService.suppliers(storeId, true).catch(() => []),
        CustomerService.getCustomers(storeId).catch(() => []),
      ]);
      if (request !== snapshotRequest.current) return;
      setInventoryValuation(inventory);
      setCustomerBalances(balances);
      setSuppliers(supplierList);
      setCustomers(customerList);
    } catch (error) {
      if (request === snapshotRequest.current) setSnapshotError(errorMessage(error, 'load current business snapshots'));
    } finally {
      if (request === snapshotRequest.current) setLoadingSnapshots(false);
    }
  }, [storeId]);

  useEffect(() => { void loadSales(); }, [loadSales]);
  useEffect(() => { void loadSnapshots(); }, [loadSnapshots]);

  const noCompletedSales = summary?.transactionCount === 0;
  const salesAction = canRecordSale ? (
    <Link className={btn('primary', 'sm')} to="/sales/checkout">
      {recordSaleAction(category)}
    </Link>
  ) : null;
  const inventoryAction = canAddProduct ? (
    <Link className={btn('primary', 'sm')} to="/inventory/products/new">
      Add {experience.terminology.lineItem.toLowerCase()}
    </Link>
  ) : null;

  const itemTitle = `${itemPlural[0].toUpperCase()}${itemPlural.slice(1)}`;
  const paymentTotal = paymentBreakdown.reduce((sum, payment) => sum + payment.amount, 0);
  const paymentMix = [...paymentBreakdown].sort((a, b) => b.amount - a.amount);
  const topRevenue = topProducts.reduce((max, product) => Math.max(max, product.revenue), 0);
  const margin = summary && grossProfit !== null && summary.totalRevenue > 0 ? grossProfit / summary.totalRevenue : null;
  const suppliersOwed = suppliers.filter((s) => (s.owed ?? 0) > 0).sort((a, b) => (b.owed ?? 0) - (a.owed ?? 0));
  const debtors = customers.filter((c) => c.balance > 0).sort((a, b) => b.balance - a.balance);
  const worth = inventoryValuation && customerBalances ? storeWorth({
    stockAtCost: inventoryValuation.totalCostValue, stockAtPrice: inventoryValuation.totalRetailValue,
    owedToYou: customerBalances.totalReceivables, youOwe: totalOwedToSuppliers(suppliers),
  }) : null;
  const netProfit = grossProfit !== null && expenseTotal !== null ? grossProfit - expenseTotal : null;

  return (
    <Page>
      <PageHeader title="Reports" subtitle="How your sales are going, and where things stand today"
        actions={storeId ? <button type="button" className={btn('outline')} onClick={() => setExportOpen(true)}>Export report</button> : undefined} />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between lg:mb-6">
        <SegmentedControl label="Reporting period" value={preset} options={REPORT_DATE_RANGE_PRESETS} onChange={setPreset} />
        <p className="m-0 px-1 text-[13px] text-ink-3" aria-live="polite">{rangeLabel} · Completed transactions only</p>
      </div>

      <div className="flex flex-col gap-4 lg:gap-6">
        <Card aria-labelledby="sales-summary-title">
          <CardHead title={<span id="sales-summary-title">Sales summary</span>} hint={`${rangeLabel} · voided and cancelled sales aren't counted`} />
          <SectionState loading={loadingSales || businessLoading} error={salesError} onRetry={loadSales}>
            {summary && (
              <div className="flex flex-col gap-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <div className="min-w-0 rounded-lg border border-line p-4 sm:p-5">
                    <p className="label-mono m-0">Total revenue</p>
                    <p className="m-0 mt-2 truncate text-[34px] font-normal leading-10 tracking-[-0.02em] tabular-nums text-ink">{formatMoney(summary.totalRevenue)}</p>
                    <p className="m-0 mt-1 text-xs text-ink-3">{formatNumber(summary.transactionCount)} completed transaction{summary.transactionCount === 1 ? '' : 's'}</p>
                  </div>
                  <div className="min-w-0 rounded-lg border border-line p-4 sm:p-5">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="label-mono m-0">Estimated profit</p>
                      {margin !== null && <p className="m-0 text-xs font-medium tabular-nums text-ink-2">{Math.round(margin * 100)}% margin</p>}
                    </div>
                    <p className={cn('m-0 mt-2 truncate text-[34px] font-normal leading-10 tracking-[-0.02em] tabular-nums', grossProfit === null ? 'text-ink-3' : grossProfit < 0 ? 'text-danger' : 'text-ink')}>
                      {grossProfit === null ? 'Unavailable' : formatMoney(grossProfit)}
                    </p>
                    {margin !== null && (
                      <div className="mt-2">
                        <Meter value={Math.max(0, margin * 100)} tone={margin < 0 ? 'bg-danger' : 'bg-brand'} label={`Profit is ${Math.round(margin * 100)}% of revenue`} />
                      </div>
                    )}
                    <p className="m-0 mt-2 text-xs text-ink-3">Sales minus what the products cost you, before expenses.</p>
                  </div>
                  <div className="min-w-0 rounded-lg border border-line p-4 sm:col-span-2 sm:p-5 lg:col-span-1">
                    <p className="label-mono m-0">Profit after expenses</p>
                    <p className={cn('m-0 mt-2 truncate text-[34px] font-normal leading-10 tracking-[-0.02em] tabular-nums', netProfit === null ? 'text-ink-3' : netProfit < 0 ? 'text-danger' : 'text-ink')}>
                      {netProfit === null ? 'Unavailable' : signedMoney(netProfit)}
                    </p>
                    <p className="m-0 mt-1 text-xs text-ink-3">
                      {expenseTotal === null ? 'Expenses for this period didn\'t load.' : <>Profit on sales minus {formatMoney(expenseTotal)} in <Link to="/expenses">expenses</Link>.</>}
                    </p>
                  </div>
                </div>
                <KpiGrid>
                  <Stat label="Number of sales" value={formatNumber(summary.transactionCount)} />
                  <Stat label="Average sale" value={formatMoney(summary.averageSale)} />
                  <Stat label="Discounts" value={formatMoney(summary.discountTotal)} />
                  <Stat label="Tax collected" value={formatMoney(summary.taxTotal)} />
                  <Stat label="Voided sales" value={formatNumber(summary.voidedCount)} tone={summary.voidedCount > 0 ? 'warn' : undefined} />
                </KpiGrid>
              </div>
            )}
          </SectionState>
        </Card>

        {!salesError && (
          <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
            <SectionState
              loading={loadingSales || businessLoading}
              error={salesError}
              onRetry={loadSales}
              empty={noCompletedSales}
              emptyTitle={`No completed ${category === 'restaurant' ? 'orders' : 'sales'} for this period`}
              emptyBody={`Payment and ${itemPlural} breakdowns will appear after the first completed transaction.`}
              emptyActions={salesAction}
            >
              <Card aria-labelledby="payment-method-title">
                <CardHead title={<span id="payment-method-title">Sales by payment method</span>} hint="Money taken and number of sales" />
                {paymentBreakdown.length === 0 ? (
                  <StateBlock variant="unavailable" title="Payment split unavailable" body="There were sales, but their payment methods didn't load. Try again." />
                ) : (
                  <>
                    <div className="mb-4 flex h-3 gap-0.5 overflow-hidden rounded-full bg-tray" aria-hidden="true">
                      {paymentMix.map((payment) => (
                        <span key={payment.method} className="block h-full first:rounded-l-full last:rounded-r-full"
                          style={{ width: `${Math.max(1, percent(payment.amount, paymentTotal))}%`, background: paymentColour(payment.method) }} />
                      ))}
                    </div>
                    <ul className="m-0 list-none divide-y divide-line p-0">
                      {paymentMix.map((payment) => (
                        <li key={payment.method} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                          <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: paymentColour(payment.method) }} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-ink">{paymentLabel(payment.method)}</span>
                            <span className="block text-xs text-ink-3">{formatNumber(payment.transactionCount)} transaction{payment.transactionCount === 1 ? '' : 's'}</span>
                          </span>
                          <span className="shrink-0 text-right">
                            <span className="block text-sm font-semibold tabular-nums text-ink">{formatMoney(payment.amount)}</span>
                            <span className="block text-xs tabular-nums text-ink-3">{percent(payment.amount, paymentTotal)}%</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </Card>

              <Card aria-labelledby="top-products-title">
                <CardHead title={<span id="top-products-title">{`Top ${itemPlural}`}</span>} hint="Ranked by completed sales revenue" />
                {topProducts.length === 0 ? (
                  <StateBlock variant="unavailable" title={`${itemTitle} unavailable`} body="There were sales, but the products sold didn't load. Try again." />
                ) : (
                  <ol className="m-0 list-none space-y-3.5 p-0">
                    {topProducts.map((product, index) => (
                      <li key={product.productId ?? `${product.productName}-${index}`}>
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 truncate text-sm text-ink">
                            <span className="mr-2 inline-block w-4 text-ink-3 tabular-nums">{index + 1}</span>{product.productName}
                          </span>
                          <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">{formatMoney(product.revenue)}</span>
                        </div>
                        <div className="mt-1.5 pl-6">
                          <Meter value={percent(product.revenue, topRevenue)} tone={index === 0 ? 'bg-brand' : 'bg-brand/45'} />
                          <p className="m-0 mt-1 truncate text-xs text-ink-3">{formatNumber(product.quantitySold)} sold{product.sku ? ` · ${product.sku}` : ''}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </Card>
            </SectionState>
          </div>
        )}

        <SectionState loading={loadingSnapshots || businessLoading} error={snapshotError} onRetry={loadSnapshots}>
          <div className="grid gap-4 lg:grid-cols-5 lg:gap-6">
            <Card className="lg:col-span-3" aria-labelledby="worth-title">
              <CardHead title={<span id="worth-title">What your store is worth</span>} hint="As things stand right now. The dates above don't change this." />
              {inventoryValuation && worth && (
                <>
                  {canSeeCost && (
                    <div className="mb-4 rounded-lg border border-line p-4 sm:p-5">
                      <p className="label-mono m-0">Store worth</p>
                      <p className={cn('m-0 mt-2 truncate text-[34px] font-normal leading-10 tracking-[-0.02em] tabular-nums', worth.worth < 0 ? 'text-danger' : 'text-ink')}>{signedMoney(worth.worth)}</p>
                      <p className="m-0 mt-1 text-xs text-ink-3">Stock at cost, plus what customers owe you, minus what you owe suppliers. Cash and bank money aren't counted.</p>
                    </div>
                  )}
                  <dl className="m-0 divide-y divide-line">
                    {canSeeCost && <WorthRow label="Stock at cost price" hint="What you paid for the stock you have" value={formatMoney(worth.stockAtCost)} />}
                    <WorthRow label="Stock at selling price" hint="What it brings in if it all sells at today's prices" value={formatMoney(worth.stockAtPrice)} />
                    {canSeeCost && <WorthRow label="Profit waiting in stock" hint={worth.profitInStock >= 0 ? 'Selling price minus cost, on everything in stock' : 'Stock is priced below what it cost'} value={signedMoney(worth.profitInStock)} danger={worth.profitInStock < 0} />}
                    <WorthRow label="Customers owe you" hint={`${formatNumber(customerBalances?.customersWithBalance ?? 0)} ${experience.terminology.customer.toLowerCase()}${customerBalances?.customersWithBalance === 1 ? '' : 's'} with unpaid credit`} value={`+${formatMoney(worth.owedToYou)}`} />
                    <WorthRow label="You owe suppliers" hint={`${formatNumber(suppliersOwed.length)} supplier${suppliersOwed.length === 1 ? '' : 's'} not fully paid`} value={`−${formatMoney(worth.youOwe)}`} />
                  </dl>
                  <div className="mt-4 grid grid-cols-3 divide-x divide-line rounded-lg border border-line py-3">
                    <div className="min-w-0 px-3.5">
                      <p className="label-mono m-0 truncate">{itemTitle} tracked</p>
                      <p className="m-0 mt-1 text-[17px] font-medium tabular-nums text-ink">{formatNumber(inventoryValuation.productCount)}</p>
                    </div>
                    <div className="min-w-0 px-3.5">
                      <p className="label-mono m-0 truncate">Total quantity</p>
                      <p className="m-0 mt-1 text-[17px] font-medium tabular-nums text-ink">{formatNumber(inventoryValuation.totalStockQty)}</p>
                    </div>
                    <div className="min-w-0 px-3.5">
                      <p className="label-mono m-0 truncate">Low stock</p>
                      <p className={cn('m-0 mt-1 text-[17px] font-medium tabular-nums', inventoryValuation.lowStockCount > 0 ? 'text-warn-ink' : 'text-ink')}>{formatNumber(inventoryValuation.lowStockCount)}</p>
                    </div>
                  </div>
                  {inventoryValuation.productCount === 0 && inventoryAction && (
                    <p className="m-0 mt-3 text-[13px] text-ink-3">No {itemPlural} have stock tracking on yet. {inventoryAction}</p>
                  )}
                </>
              )}
            </Card>

            <Card className="lg:col-span-2" aria-labelledby="owed-title">
              <CardHead title={<span id="owed-title">Money owed</span>} hint="Biggest amounts first" />
              <OwedList title="Who owes you" empty="Nobody owes you." to="/customers?show=owing" linkLabel="See all"
                rows={debtors.slice(0, 5).map((c) => ({ id: c.id, name: c.name, amount: c.balance, to: `/customers/${c.id}` }))} />
              <div className="mt-5">
                <OwedList title="Suppliers you owe" empty="You don't owe any supplier." to="/inventory/suppliers" linkLabel="See all"
                  rows={suppliersOwed.slice(0, 5).map((s) => ({ id: s.id, name: s.name, amount: s.owed ?? 0, to: `/inventory/suppliers/${s.id}` }))} />
              </div>
              <p className="m-0 mt-4 text-xs text-ink-3">Loyalty points not used yet: {formatNumber(customerBalances?.totalLoyaltyPoints ?? 0)}</p>
            </Card>
          </div>
        </SectionState>
      </div>

      {storeId && (
        <ExportReportDialog open={exportOpen} onClose={() => setExportOpen(false)} storeId={storeId} storeName={storeName}
          canSeeCost={canSeeCost} initialPeriod={preset} />
      )}
    </Page>
  );
}

/** Two-up on phones (the odd last tile spans the row), one row on wide screens. */
function KpiGrid({ children }: { children: React.ReactNode }) {
  return <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-5 [&>*:last-child:nth-child(odd)]:col-span-2 lg:[&>*:last-child:nth-child(odd)]:col-span-1">{children}</div>;
}

/** −₦5,000 rather than ₦-5,000 */
const signedMoney = (value: number) => (value < 0 ? `−${formatMoney(-value)}` : formatMoney(value));

function WorthRow({ label, hint, value, danger }: { label: string; hint: string; value: string; danger?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <dt className="min-w-0">
        <span className="block text-sm text-ink">{label}</span>
        <span className="block text-xs text-ink-3">{hint}</span>
      </dt>
      <dd className={cn('m-0 shrink-0 text-base font-medium tabular-nums', danger ? 'text-danger' : 'text-ink')}>{value}</dd>
    </div>
  );
}

function OwedList({ title, rows, empty, to, linkLabel }: { title: string; rows: { id: string; name: string; amount: number; to: string }[]; empty: string; to: string; linkLabel: string }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h3 className="label-mono m-0">{title}</h3>
        {rows.length > 0 && <Link className="text-[13px]" to={to}>{linkLabel}</Link>}
      </div>
      {rows.length === 0 ? (
        <p className="m-0 text-[13px] text-ink-3">{empty}</p>
      ) : (
        <ul className="m-0 list-none divide-y divide-line rounded-lg border border-line p-0">
          {rows.map((row) => (
            <li key={row.id}>
              <Link to={row.to} className="flex items-center justify-between gap-3 px-3 py-2.5 text-inherit no-underline hover:bg-subtle">
                <span className="min-w-0 truncate text-sm text-ink">{row.name}</span>
                <span className="shrink-0 text-sm font-medium tabular-nums text-ink">{formatMoney(row.amount)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
