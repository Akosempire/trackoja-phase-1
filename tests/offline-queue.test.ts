// Offline sales queue: survives a reload (it's in storage) and two screens
// syncing at once never send the same sale twice.
import { describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
vi.mock('../src/services/sale.service', () => ({
  SaleService: { createSale: vi.fn(async (_s: string, req: { notes?: string }) => { await new Promise((r) => setTimeout(r, 20)); sent.push(req.notes ?? ''); return {}; }) },
}));

describe('offline sales queue', () => {
  it('keeps queued sales in storage and syncs each exactly once', async () => {
    const { OfflineSalesService } = await import('../src/services/offlineSales.service');
    OfflineSalesService.addPendingSale('s1', { items: [], payments: [], notes: 'a' } as never, 1, 100);
    OfflineSalesService.addPendingSale('s1', { items: [], payments: [], notes: 'b' } as never, 1, 200);
    expect(JSON.parse(localStorage.getItem('tk_pending_sales')!)).toHaveLength(2); // survives a reload
    const [x, y] = await Promise.all([OfflineSalesService.flushPendingSales('s1'), OfflineSalesService.flushPendingSales('s1')]);
    expect(sent).toEqual(['a', 'b']);
    expect(x).toEqual(y);
    expect(OfflineSalesService.getPendingSales('s1')).toHaveLength(0);
  });
});

describe('offline sales that the server refuses', () => {
  it('gives every queued sale an ID, sets refused ones aside and keeps syncing the rest', async () => {
    vi.resetModules();
    localStorage.clear();
    const calls: { notes?: string; clientSaleId?: string }[] = [];
    vi.doMock('../src/services/sale.service', () => ({
      SaleService: { createSale: vi.fn(async (_s: string, req: { notes?: string; clientSaleId?: string }) => {
        calls.push(req);
        if (req.notes === 'no stock') throw new Error('Insufficient stock for Dettol Soap');
        return {};
      }) },
    }));
    const { OfflineSalesService } = await import('../src/services/offlineSales.service');
    OfflineSalesService.addPendingSale('s2', { items: [], payments: [], notes: 'no stock' } as never, 1, 900);
    OfflineSalesService.addPendingSale('s2', { items: [], payments: [], notes: 'fine' } as never, 1, 400);
    const result = await OfflineSalesService.flushPendingSales('s2');
    expect(result).toEqual({ synced: 1, remaining: 0, refused: 1 });
    expect(calls.every((c) => typeof c.clientSaleId === 'string' && c.clientSaleId.length > 10)).toBe(true);
    const refused = OfflineSalesService.getRefusedSales('s2');
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).not.toMatch(/^Failed/);
    // sending again reuses the same ID, so a sale saved last time isn't saved twice
    const id = refused[0].request.clientSaleId;
    OfflineSalesService.retryRefusedSale(refused[0].id);
    expect(OfflineSalesService.getPendingSales('s2')[0].request.clientSaleId).toBe(id);
  });

  it('a dropped connection stops the sync and keeps the order', async () => {
    vi.resetModules();
    localStorage.clear();
    vi.doMock('../src/services/sale.service', () => ({
      SaleService: { createSale: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) },
    }));
    const { OfflineSalesService } = await import('../src/services/offlineSales.service');
    OfflineSalesService.addPendingSale('s3', { items: [], payments: [] } as never, 1, 100);
    OfflineSalesService.addPendingSale('s3', { items: [], payments: [] } as never, 1, 200);
    expect(await OfflineSalesService.flushPendingSales('s3')).toEqual({ synced: 0, remaining: 2, refused: 0 });
    expect(OfflineSalesService.getRefusedSales('s3')).toHaveLength(0);
  });
});
