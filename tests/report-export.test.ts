import { describe, expect, it } from 'vitest';
import { dateOnlyRange, reportSheets, storeWorth, totalOwedToSuppliers } from '../src/utils/reportExport';

const product = (over: Record<string, unknown>) => ({
  id: 'p', name: 'Milk', sku: 'M1', unit: 'tin', costPrice: 100, sellingPrice: 150, stockQty: 10, reorderLevel: 2,
  trackInventory: true, categoryId: 'c1', status: 'active', ...over,
}) as never;

describe('store worth', () => {
  it('adds stock at cost and what customers owe, minus what you owe suppliers', () => {
    const w = storeWorth({ stockAtCost: 1000, stockAtPrice: 1500, owedToYou: 300, youOwe: 200 });
    expect(w.profitInStock).toBe(500);
    expect(w.worth).toBe(1100);
  });

  it('counts only unpaid supplier amounts and ignores unknown ones', () => {
    expect(totalOwedToSuppliers([{ owed: 50 }, { owed: null }, { owed: -5 }, { owed: 20 }])).toBe(70);
  });
});

describe('export report sheets', () => {
  const base = { storeName: 'Ada', periodLabel: '1–9 Dec 2026' };

  it('includes only the parts chosen', () => {
    const sheets = reportSheets({ ...base, expenses: [] }, { parts: ['expenses'], canSeeCost: true });
    expect(sheets.map((s) => s.name)).toEqual(['Expenses']);
  });

  it('works out stock worth per product and a total, filtered by category and low stock', () => {
    const stock = [product({ id: 'a' }), product({ id: 'b', name: 'Rice', categoryId: 'c2', stockQty: 1 }), product({ id: 'c', name: 'Soap', stockQty: 1 })];
    const [sheet] = reportSheets({ ...base, stock }, { parts: ['stock'], canSeeCost: true, categoryId: 'c1', stockFilter: 'low' });
    expect(sheet.rows.map((r) => r.Product)).toEqual(['Soap', 'Total']);
    expect(sheet.rows[0]['Worth at cost']).toBe(100);
    expect(sheet.rows[1]['Profit waiting']).toBe(50);
  });

  it('leaves out cost figures for staff who cannot see cost', () => {
    const [sheet] = reportSheets({ ...base, stock: [product({})] }, { parts: ['stock'], canSeeCost: false });
    expect(sheet.rows[0]).not.toHaveProperty('Cost price');
    expect(sheet.rows[0]).not.toHaveProperty('Worth at cost');
    expect(sheet.rows[0]['Worth at selling price']).toBe(1500);
  });

  it('lists only customers who owe, biggest first, unless asked for all', () => {
    const customers = [
      { id: '1', name: 'A', balance: 0, creditLimit: 0, loyaltyPoints: 0 },
      { id: '2', name: 'B', balance: 500, creditLimit: 1000, loyaltyPoints: 3 },
      { id: '3', name: 'C', balance: 900, creditLimit: 1000, loyaltyPoints: 0 },
    ] as never;
    expect(reportSheets({ ...base, customers }, { parts: ['customers'], canSeeCost: true })[0].rows.map((r) => r.Customer)).toEqual(['C', 'B']);
    expect(reportSheets({ ...base, customers }, { parts: ['customers'], canSeeCost: true, onlyOwing: false })[0].rows).toHaveLength(3);
  });

  it('puts profit after expenses in the summary', () => {
    const expenses = [{ amount: 300 }, { amount: 200 }] as never;
    const [sheet] = reportSheets({ ...base, revenue: 5000, salesCount: 4, profit: 1500, expenses }, { parts: ['summary'], canSeeCost: true });
    expect(sheet.rows.find((r) => r.Item === 'Profit after expenses')?.Value).toBe(1000);
  });
});

describe('date-only range', () => {
  it('turns a [from, to) range into inclusive calendar dates', () => {
    const from = new Date(2026, 11, 1).toISOString();
    const to = new Date(2026, 11, 10).toISOString();
    expect(dateOnlyRange({ from, to })).toEqual({ from: '2026-12-01', to: '2026-12-09' });
  });
});
