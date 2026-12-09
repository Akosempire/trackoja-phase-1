import { useEffect, useMemo, useState } from 'react';
import { Drawer } from '../ui/Drawer';
import { CloseIcon } from '../icons';
import { Button } from '../ui/Button';
import { SegmentedControl } from '../ui/SegmentedControl';
import { useToast } from '../ui/Toast';
import { cn, inputClass } from '../kit';
import { ReportService } from '../../services/report.service';
import { ExpenseService } from '../../services/expense.service';
import { RestockService } from '../../services/restock.service';
import { CustomerService } from '../../services/customer.service';
import { ProductService } from '../../services/product.service';
import { CategoryService } from '../../services/category.service';
import { formatReportDateRange, getReportDateRange, REPORT_DATE_RANGE_PRESETS, type ReportDateRangePreset } from '../../utils/report-date-ranges';
import { dateOnlyRange, REPORT_PARTS, reportFileName, reportSheets, storeWorth, totalOwedToSuppliers, type ReportData, type ReportPart } from '../../utils/reportExport';
import { paymentLabel } from '../../utils/payment-methods';
import { errorMessage } from '../../utils/errors';
import type { ProductCategory } from '../../types';

type Period = ReportDateRangePreset | 'custom';
const PERIODS: { value: Period; label: string }[] = [...REPORT_DATE_RANGE_PRESETS, { value: 'custom', label: 'Pick dates' }];

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** "Export report" side drawer: choose the period, what goes in, and filters, then download an Excel file. */
export function ExportReportDialog({ open, onClose, storeId, storeName, canSeeCost, initialPeriod }: {
  open: boolean; onClose: () => void; storeId: string; storeName: string; canSeeCost: boolean; initialPeriod: ReportDateRangePreset;
}) {
  const toast = useToast();
  const [period, setPeriod] = useState<Period>(initialPeriod);
  const [from, setFrom] = useState(() => todayIso().slice(0, 8) + '01');
  const [to, setTo] = useState(todayIso);
  const [parts, setParts] = useState<ReportPart[]>(() => REPORT_PARTS.map((p) => p.value));
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'inStock' | 'low'>('all');
  const [onlyOwing, setOnlyOwing] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (open) setPeriod(initialPeriod); }, [open, initialPeriod]);
  useEffect(() => {
    if (!open || categories.length) return;
    CategoryService.getCategories(storeId).then(setCategories).catch(() => setCategories([]));
  }, [open, storeId, categories.length]);

  const range = useMemo(() => {
    if (period !== 'custom') return getReportDateRange(period);
    const start = new Date(`${from}T00:00:00`);
    const end = new Date(`${to}T00:00:00`);
    end.setDate(end.getDate() + 1);
    return { from: start.toISOString(), to: end.toISOString() };
  }, [period, from, to]);
  const datesWrong = period === 'custom' && (!from || !to || from > to);
  const options = REPORT_PARTS.filter((p) => canSeeCost || !p.needsCost);
  const chosen = parts.filter((p) => options.some((o) => o.value === p));
  const has = (p: ReportPart) => chosen.includes(p);
  const toggle = (p: ReportPart) => setParts((list) => (list.includes(p) ? list.filter((x) => x !== p) : [...list, p]));

  async function download() {
    if (datesWrong || chosen.length === 0) return;
    setBusy(true);
    try {
      const needSales = has('summary');
      const needWorth = has('summary');
      const needSuppliers = has('suppliers') || needWorth;
      const needCustomers = has('customers');
      const needExpenses = has('expenses') || has('summary');
      const days = dateOnlyRange(range);
      const [summary, profit, payments, products, expenses, valuation, balances, suppliers, customers, stock] = await Promise.all([
        needSales ? ReportService.getSalesSummary(storeId, range.from, range.to) : undefined,
        needSales && canSeeCost ? ReportService.getProfitSummary(storeId, range.from, range.to).catch(() => null) : undefined,
        has('payments') ? ReportService.getSalesByPaymentMethod(storeId, range.from, range.to) : undefined,
        has('products') ? ReportService.getTopProducts(storeId, range.from, range.to, 1000) : undefined,
        needExpenses ? ExpenseService.list(storeId, { from: days.from, to: days.to, limit: 5000 }) : undefined,
        needWorth ? ReportService.getInventoryValuation(storeId) : undefined,
        needWorth ? ReportService.getCustomerBalancesSummary(storeId) : undefined,
        needSuppliers ? RestockService.suppliers(storeId, true).catch(() => []) : undefined,
        needCustomers ? CustomerService.getCustomers(storeId) : undefined,
        has('stock') ? ProductService.getProducts(storeId) : undefined,
      ]);
      const data: ReportData = {
        storeName: storeName || 'Store',
        periodLabel: formatReportDateRange(range),
        revenue: summary?.totalRevenue,
        salesCount: summary?.transactionCount,
        profit: profit ?? null,
        expenses, payments, products, stock, customers, suppliers,
        worth: valuation && balances ? storeWorth({
          stockAtCost: valuation.totalCostValue, stockAtPrice: valuation.totalRetailValue,
          owedToYou: balances.totalReceivables, youOwe: totalOwedToSuppliers(suppliers ?? []),
        }) : null,
      };
      const catName = new Map(categories.map((c) => [c.id, c.name]));
      const sheets = reportSheets(data, {
        parts: chosen, canSeeCost, categoryId: categoryId || undefined, stockFilter, onlyOwing,
        categoryName: (id) => (id ? catName.get(id) ?? '' : ''), paymentLabel,
      });
      const XLSX = await import('xlsx');
      const book = XLSX.utils.book_new();
      for (const sheet of sheets) {
        XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(sheet.rows.length ? sheet.rows : [{ Note: 'Nothing for this period' }]), sheet.name.slice(0, 31));
      }
      XLSX.writeFile(book, reportFileName(storeName || 'store'));
      toast.success('Report downloaded', { description: `${sheets.length} sheet${sheets.length === 1 ? '' : 's'} in one Excel file.` });
      onClose();
    } catch (error) {
      toast.error('Report not downloaded', { description: errorMessage(error, 'download the report') });
    } finally {
      setBusy(false);
    }
  }

  const label = 'mb-1.5 block text-[13px] font-medium text-ink-2';

  return (
    <Drawer open={open} onClose={onClose} label="Export report" side="end">
      <div className="side-sheet flex h-full min-h-0 flex-col bg-surface">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="m-0 text-[17px] font-medium text-ink">Export report</h2>
            <p className="m-0 mt-0.5 text-[13px] text-ink-3">Choose the dates and what goes in. You get one Excel file with a sheet for each part.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-hover hover:text-ink">
            <CloseIcon width={18} height={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5">
      <div className="flex flex-col gap-5">
        <div>
          <p className={label}>Dates</p>
          <div className="overflow-x-auto"><SegmentedControl label="Report dates" value={period} options={PERIODS} onChange={setPeriod} /></div>
          {period === 'custom' && (
            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className="block"><span className={label}>From</span><input type="date" className={inputClass} value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
              <label className="block"><span className={label}>To</span><input type="date" className={inputClass} value={to} min={from} max={todayIso()} onChange={(e) => setTo(e.target.value)} /></label>
            </div>
          )}
          <p className={cn('m-0 mt-2 text-[13px]', datesWrong ? 'text-danger' : 'text-ink-3')} role={datesWrong ? 'alert' : undefined}>
            {datesWrong ? 'The start date must be on or before the end date.' : `${formatReportDateRange(range)}. Stock, who owes you and suppliers are as they stand today.`}
          </p>
        </div>

        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className={label}>What goes in</legend>
          <ul className="m-0 list-none divide-y divide-line rounded-lg border border-line p-0">
            {options.map((o) => (
              <li key={o.value}>
                <label className="flex cursor-pointer items-start gap-3 px-3.5 py-3">
                  <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]" checked={has(o.value)} onChange={() => toggle(o.value)} />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink">{o.label}</span>
                    <span className="block text-[13px] text-ink-3">{o.hint}</span>
                  </span>
                </label>
                {o.value === 'stock' && has('stock') && (
                  <div className="grid gap-3 px-3.5 pb-3.5 pl-10 sm:grid-cols-2">
                    <label className="block"><span className={label}>Category</span>
                      <select className={inputClass} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                        <option value="">All categories</option>
                        {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </label>
                    <div><span className={label}>Products</span>
                      <SegmentedControl label="Which products" value={stockFilter} onChange={setStockFilter}
                        options={[{ value: 'all', label: 'All' }, { value: 'inStock', label: 'In stock' }, { value: 'low', label: 'Low stock' }]} />
                    </div>
                  </div>
                )}
                {o.value === 'customers' && has('customers') && (
                  <div className="px-3.5 pb-3.5 pl-10">
                    <SegmentedControl label="Which customers" value={onlyOwing ? 'owing' : 'all'} onChange={(v) => setOnlyOwing(v === 'owing')}
                      options={[{ value: 'owing', label: 'Only those who owe' }, { value: 'all', label: 'All customers' }]} />
                  </div>
                )}
              </li>
            ))}
          </ul>
          {chosen.length === 0 && <p className="m-0 mt-2 text-[13px] text-danger" role="alert">Tick at least one part.</p>}
        </fieldset>
      </div>
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void download()} loading={busy} disabled={datesWrong || chosen.length === 0}>Download Excel file</Button>
        </div>
      </div>
    </Drawer>
  );
}
