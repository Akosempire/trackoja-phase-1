/**
 * Store worth and the "Export report" Excel file.
 * Pure functions: the dialog fetches the data, these shape it.
 */
import type { Customer, PaymentMethodBreakdown, Product, TopProduct } from '../types';
import type { Expense } from '../services/expense.service';
import type { SupplierBalance } from '../services/restock.service';

export interface StoreWorth {
  stockAtCost: number;
  stockAtPrice: number;
  /** what the stock would make if it all sold at today's prices */
  profitInStock: number;
  owedToYou: number;
  youOwe: number;
  /** stock at cost + what customers owe you − what you owe suppliers (cash and bank aren't counted) */
  worth: number;
}

export function storeWorth(input: { stockAtCost: number; stockAtPrice: number; owedToYou: number; youOwe: number }): StoreWorth {
  const n = (v: number) => (Number.isFinite(v) ? v : 0);
  const stockAtCost = n(input.stockAtCost), stockAtPrice = n(input.stockAtPrice), owedToYou = Math.max(0, n(input.owedToYou)), youOwe = Math.max(0, n(input.youOwe));
  return { stockAtCost, stockAtPrice, profitInStock: stockAtPrice - stockAtCost, owedToYou, youOwe, worth: stockAtCost + owedToYou - youOwe };
}

/** Sum of what you still owe suppliers. Unknown amounts (no permission) count as 0. */
export const totalOwedToSuppliers = (suppliers: Pick<SupplierBalance, 'owed'>[]) =>
  suppliers.reduce((sum, s) => sum + Math.max(0, s.owed ?? 0), 0);

export type ReportPart = 'summary' | 'payments' | 'products' | 'stock' | 'customers' | 'suppliers' | 'expenses';

export const REPORT_PARTS: { value: ReportPart; label: string; hint: string; needsCost?: boolean }[] = [
  { value: 'summary', label: 'Summary', hint: 'Sales, profit, expenses and what the store is worth' },
  { value: 'payments', label: 'Sales by payment method', hint: 'Cash, transfer, POS and the rest' },
  { value: 'products', label: 'Products sold', hint: 'How many of each sold and the money they made' },
  { value: 'stock', label: 'Stock and its worth', hint: 'Each product, how many you have and what they are worth', needsCost: true },
  { value: 'customers', label: 'Who owes you', hint: 'Customers with unpaid credit' },
  { value: 'suppliers', label: 'Suppliers you owe', hint: 'What is still unpaid on deliveries' },
  { value: 'expenses', label: 'Expenses', hint: 'Every expense in the period' },
];

export interface ReportData {
  storeName: string;
  periodLabel: string;
  revenue?: number;
  salesCount?: number;
  profit?: number | null;
  expenses?: Expense[];
  payments?: PaymentMethodBreakdown[];
  products?: TopProduct[];
  stock?: Product[];
  customers?: Customer[];
  suppliers?: SupplierBalance[];
  worth?: StoreWorth | null;
}

export interface ReportOptions {
  parts: ReportPart[];
  canSeeCost: boolean;
  /** stock: only this category (id), or all */
  categoryId?: string;
  categoryName?: (id: string | undefined) => string;
  stockFilter?: 'all' | 'inStock' | 'low';
  /** customers: only the ones who owe (default) or everyone */
  onlyOwing?: boolean;
  paymentLabel?: (method: string) => string;
}

type Row = Record<string, string | number>;
export interface Sheet { name: string; rows: Row[] }

const money = (v: number) => Math.round(v * 100) / 100;

export function reportSheets(data: ReportData, opts: ReportOptions): Sheet[] {
  const want = new Set(opts.parts);
  const sheets: Sheet[] = [];
  const expenseTotal = (data.expenses ?? []).reduce((s, e) => s + e.amount, 0);

  if (want.has('summary')) {
    const rows: Row[] = [
      { Item: 'Store', Value: data.storeName },
      { Item: 'Period', Value: data.periodLabel },
    ];
    if (data.revenue !== undefined) rows.push({ Item: 'Sales (money taken)', Value: money(data.revenue) });
    if (data.salesCount !== undefined) rows.push({ Item: 'Number of sales', Value: data.salesCount });
    if (opts.canSeeCost && data.profit != null) {
      rows.push({ Item: 'Profit on sales (before expenses)', Value: money(data.profit) });
      if (data.expenses) {
        rows.push({ Item: 'Expenses', Value: money(expenseTotal) });
        rows.push({ Item: 'Profit after expenses', Value: money(data.profit - expenseTotal) });
      }
    } else if (data.expenses) {
      rows.push({ Item: 'Expenses', Value: money(expenseTotal) });
    }
    const w = data.worth;
    if (w) {
      rows.push({ Item: '', Value: '' }, { Item: 'Right now', Value: '' });
      if (opts.canSeeCost) rows.push({ Item: 'Stock at cost price', Value: money(w.stockAtCost) });
      rows.push({ Item: 'Stock at selling price', Value: money(w.stockAtPrice) });
      if (opts.canSeeCost) rows.push({ Item: 'Profit waiting in stock', Value: money(w.profitInStock) });
      rows.push({ Item: 'Customers owe you', Value: money(w.owedToYou) });
      rows.push({ Item: 'You owe suppliers', Value: money(w.youOwe) });
      if (opts.canSeeCost) rows.push({ Item: 'What your store is worth', Value: money(w.worth) });
    }
    sheets.push({ name: 'Summary', rows });
  }

  if (want.has('payments') && data.payments) {
    const label = opts.paymentLabel ?? ((m: string) => m);
    sheets.push({ name: 'Payment methods', rows: data.payments.map((p) => ({ 'Payment method': label(p.method), Sales: p.transactionCount, Amount: money(p.amount) })) });
  }

  if (want.has('products') && data.products) {
    sheets.push({ name: 'Products sold', rows: data.products.map((p) => ({ Product: p.productName, SKU: p.sku ?? '', 'Quantity sold': p.quantitySold, 'Money taken': money(p.revenue) })) });
  }

  if (want.has('stock') && data.stock) {
    let items = data.stock.filter((p) => p.trackInventory);
    if (opts.categoryId) items = items.filter((p) => p.categoryId === opts.categoryId);
    if (opts.stockFilter === 'inStock') items = items.filter((p) => p.stockQty > 0);
    if (opts.stockFilter === 'low') items = items.filter((p) => p.stockQty <= p.reorderLevel);
    const rows: Row[] = items.map((p) => {
      const qty = Math.max(0, p.stockQty);
      const row: Row = { Product: p.name, SKU: p.sku ?? '', Category: opts.categoryName?.(p.categoryId) ?? '', Unit: p.unit, 'In stock': p.stockQty };
      if (opts.canSeeCost) row['Cost price'] = money(p.costPrice);
      row['Selling price'] = money(p.sellingPrice);
      if (opts.canSeeCost) row['Worth at cost'] = money(qty * p.costPrice);
      row['Worth at selling price'] = money(qty * p.sellingPrice);
      if (opts.canSeeCost) row['Profit waiting'] = money(qty * (p.sellingPrice - p.costPrice));
      return row;
    });
    if (rows.length) {
      const total: Row = { Product: 'Total', SKU: '', Category: '', Unit: '', 'In stock': '' };
      for (const key of ['Cost price', 'Selling price']) if (key in rows[0]) total[key] = '';
      for (const key of ['Worth at cost', 'Worth at selling price', 'Profit waiting']) {
        if (key in rows[0]) total[key] = money(rows.reduce((s, r) => s + Number(r[key] || 0), 0));
      }
      rows.push(total);
    }
    sheets.push({ name: 'Stock', rows });
  }

  if (want.has('customers') && data.customers) {
    const list = (opts.onlyOwing === false ? data.customers : data.customers.filter((c) => c.balance > 0))
      .slice().sort((a, b) => b.balance - a.balance);
    sheets.push({ name: 'Who owes you', rows: list.map((c) => ({ Customer: c.name, Phone: c.phone ?? '', Owes: money(Math.max(0, c.balance)), 'Credit limit': money(c.creditLimit), 'Loyalty points': c.loyaltyPoints })) });
  }

  if (want.has('suppliers') && data.suppliers) {
    const list = data.suppliers.filter((s) => (s.owed ?? 0) > 0).sort((a, b) => (b.owed ?? 0) - (a.owed ?? 0));
    sheets.push({ name: 'Suppliers you owe', rows: list.map((s) => ({ Supplier: s.name, Phone: s.phone ?? '', 'You owe': money(s.owed ?? 0), 'Bought in total': money(s.purchasedTotal ?? 0), Paid: money(s.paidTotal ?? 0), 'Last delivery': s.lastPurchaseOn ?? '' })) });
  }

  if (want.has('expenses') && data.expenses) {
    const label = opts.paymentLabel ?? ((m: string) => m);
    const words = (v: string) => (v ? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ') : '');
    sheets.push({ name: 'Expenses', rows: data.expenses.map((e) => ({ Date: e.spentOn, What: e.description, Category: words(e.category), Amount: money(e.amount), 'Paid by': e.paymentMethod ? label(e.paymentMethod) : '', Supplier: e.supplierName ?? '' })) });
  }

  return sheets;
}

export function reportFileName(storeName: string, date = new Date()): string {
  const slug = storeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'store';
  return `trackoja-report-${slug}-${date.toISOString().slice(0, 10)}.xlsx`;
}

/** Local calendar dates (YYYY-MM-DD) for a [from, to) timestamp range, for date-only queries like expenses. */
export function dateOnlyRange(range: { from: string; to: string }): { from: string; to: string } {
  const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { from: day(new Date(range.from)), to: day(new Date(new Date(range.to).getTime() - 1)) };
}
