// Detail and form pages open in a side drawer on computers; Back steps back
import { describe, expect, it } from 'vitest';
import { isDrawerPath } from '../src/routes/nav';
import { pageName } from '../src/components/RouteBackBar';

describe('pages that open in the drawer', () => {
  it('detail and form pages do', () => {
    for (const p of ['/inventory/products/new', '/inventory/products/abc', '/customers/new', '/customers/c1', '/customers/c1/edit', '/sales/s1',
      '/inventory/suppliers/x', '/inventory/purchases/x', '/inventory/transfers/x', '/devices/d1', '/till/t1', '/payments/transactions/a1', '/support/messages/m1']) {
      expect(isDrawerPath(p), p).toBe(true);
    }
  });

  it('lists and hubs that look similar don\'t', () => {
    for (const p of ['/inventory/products', '/inventory/products/bulk-import', '/customers', '/customers/owing', '/sales/history', '/sales/checkout', '/till/history', '/sales']) {
      expect(isDrawerPath(p), p).toBe(false);
    }
  });
});

describe('Back names the page you came from', () => {
  it('in plain words', () => {
    expect(pageName('/inventory/receive')).toBe('receive stock');
    expect(pageName('/sales/history?day=today')).toBe('sales history');
    expect(pageName('/customers/c1')).toBe('customer');
    expect(pageName('/somewhere/odd')).toBeNull();
  });
});
