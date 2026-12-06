// services/offlineSales.service.ts
// LocalStorage-backed queue for sales completed while offline. Each entry
// holds the exact payload CheckoutPage would have sent to SaleService.createSale,
// including its clientSaleId, so replaying a sale the server already saved
// returns that sale instead of recording it twice. flushPendingSales replays
// them once connectivity returns. A sale the server refuses (not a network
// problem) moves to "sales to check" with the reason, so it can't block the
// sales behind it.

import { SaleService } from './sale.service';
import { errorMessage } from '../utils/errors';
import type { CreateSaleRequest } from '../types';

export interface PendingSale {
  id: string;
  storeId: string;
  request: CreateSaleRequest;
  itemCount: number;
  total: number;
  createdAt: string;
}

/** A queued sale the server refused, with the reason in plain words */
export interface RefusedSale extends PendingSale { reason: string; refusedAt: string }

const STORAGE_KEY = 'tk_pending_sales';
const REFUSED_KEY = 'tk_refused_sales';
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16); }));
/** The ID the register gives a sale; it travels with every retry */
export const newClientSaleId = newId;

function readRefused(): RefusedSale[] {
  try { const raw = localStorage.getItem(REFUSED_KEY); return raw ? (JSON.parse(raw) as RefusedSale[]) : []; } catch { return []; }
}
function writeRefused(list: RefusedSale[]) {
  try { localStorage.setItem(REFUSED_KEY, JSON.stringify(list)); } catch { /* storage full: they stay on screen until reload */ }
  listeners.forEach((listener) => listener());
}
const listeners = new Set<() => void>();

function read(): PendingSale[] {
  if (memoryQueue) return memoryQueue;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PendingSale[]) : [];
  } catch {
    return [];
  }
}

// If the phone's storage refuses (full or blocked), keep the queue in memory for
// this tab rather than losing a sale.
let memoryQueue: PendingSale[] | null = null;
function write(sales: PendingSale[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sales));
    memoryQueue = null;
  } catch {
    memoryQueue = sales;
  }
  listeners.forEach((listener) => listener());
}

// One sync at a time per store: two screens syncing together would send the
// same sale twice.
const flushing = new Map<string, Promise<{ synced: number; remaining: number; refused: number }>>();

export class OfflineSalesService {
  static subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  static getPendingSales(storeId?: string): PendingSale[] {
    const sales = read();
    return storeId ? sales.filter((s) => s.storeId === storeId) : sales;
  }

  static addPendingSale(storeId: string, request: CreateSaleRequest, itemCount: number, total: number): PendingSale {
    const entry: PendingSale = {
      id: `offline_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      storeId,
      request: { ...request, clientSaleId: request.clientSaleId ?? newId() },
      itemCount,
      total,
      createdAt: new Date().toISOString(),
    };
    write([...read(), entry]);
    return entry;
  }

  static removePendingSale(id: string) {
    write(read().filter((s) => s.id !== id));
  }

  /** Attempts to submit every queued sale for a store. Stops at the first failure so order is preserved. */
  static flushPendingSales(storeId: string): Promise<{ synced: number; remaining: number; refused: number }> {
    const running = flushing.get(storeId);
    if (running) return running;
    const run = OfflineSalesService.flushOnce(storeId).finally(() => flushing.delete(storeId));
    flushing.set(storeId, run);
    return run;
  }

  /** Queued sales the server refused, newest first */
  static getRefusedSales(storeId?: string): RefusedSale[] {
    const list = readRefused();
    return (storeId ? list.filter((s) => s.storeId === storeId) : list).sort((a, b) => b.refusedAt.localeCompare(a.refusedAt));
  }

  /** Put a refused sale back in the queue (after fixing stock, say) */
  static retryRefusedSale(id: string) {
    const list = readRefused();
    const sale = list.find((s) => s.id === id);
    if (!sale) return;
    const { reason: _r, refusedAt: _t, ...pending } = sale;
    writeRefused(list.filter((s) => s.id !== id));
    write([...read(), pending]);
  }

  static removeRefusedSale(id: string) {
    writeRefused(readRefused().filter((s) => s.id !== id));
  }

  private static async flushOnce(storeId: string): Promise<{ synced: number; remaining: number; refused: number }> {
    // older queued sales have no ID yet: give them one before the first send,
    // so a retry after a dropped connection is recognised
    const all = read();
    if (all.some((s) => !s.request.clientSaleId)) write(all.map((s) => (s.request.clientSaleId ? s : { ...s, request: { ...s.request, clientSaleId: newId() } })));
    const ours = read().filter((s) => s.storeId === storeId);
    let synced = 0;
    let refused = 0;

    for (const sale of ours) {
      try {
        await SaleService.createSale(sale.storeId, sale.request);
        OfflineSalesService.removePendingSale(sale.id);
        synced++;
      } catch (err) {
        // no connection: stop and keep the order; try again later
        if (isNetworkError(err)) break;
        // the server said no: set it aside with the reason and carry on
        OfflineSalesService.removePendingSale(sale.id);
        writeRefused([...readRefused(), { ...sale, reason: errorMessage(err, 'record this sale'), refusedAt: new Date().toISOString() }]);
        refused++;
      }
    }

    return { synced, remaining: OfflineSalesService.getPendingSales(storeId).length, refused };
  }
}

/** True if the error looks like a network failure rather than a server-side rejection. */
export function isNetworkError(err: unknown): boolean {
  if (!navigator.onLine) return true;
  if (err instanceof TypeError) return true;
  const message = err instanceof Error ? err.message : String(err);
  // a gateway timeout or a server that's briefly down is "try again later", not "no"
  return /fetch|network|timeout|timed out|gateway|\b50[234]\b/i.test(message);
}
