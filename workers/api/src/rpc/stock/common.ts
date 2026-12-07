// Helpers shared by the stock calls: errors, the stock ledger write
// (_apply_inventory_movement_internal), product stock from lots
// (recompute_product_stock_from_lots) and Postgres's hashtext().
import { Access, RpcError, Tx, guardWrite } from '../kit';

export const fail = (message: string) => new RpcError(message, 400, 'P0001');

export function requireAuth(a: Access): string {
  if (!a.userId) throw fail('Authentication required');
  return a.userId;
}

/** Runs a batch that writes business tables (refused in a read-only support session) */
export async function runGuarded(a: Access, tx: Tx) {
  await guardWrite(a);
  return tx.run();
}

export interface Move {
  id?: string; storeId: string; productId: string; type: string; quantity: number;
  reason?: string | null; sourceType?: string | null; sourceId?: string | null; createdBy: string;
}

/**
 * _apply_inventory_movement_internal as batch statements. The checks run at
 * write time: the product is in the store, and stock stays at zero or above
 * unless the store allows negative stock. Records the movement with the level
 * before and after, then moves the product's stock.
 */
export function moveStock(tx: Tx, m: Move) {
  if (m.quantity === 0) throw fail('Movement quantity cannot be zero');
  tx.assert('Product not found in store', 'EXISTS (SELECT 1 FROM products WHERE id = ? AND store_id = ?)', m.productId, m.storeId);
  tx.assert('Insufficient stock: movement would reduce stock below zero',
    '(SELECT stock_qty + ? FROM products WHERE id = ?) >= 0 OR COALESCE((SELECT allow_negative_stock FROM store_settings WHERE store_id = ?), 0) = 1',
    m.quantity, m.productId, m.storeId);
  tx.sql(`INSERT INTO inventory_movements (id, store_id, product_id, movement_type, quantity, quantity_before, quantity_after, reason, source_type, source_id, created_by)
    SELECT COALESCE(?, lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
      ?, id, ?, ?, stock_qty, stock_qty + ?, ?, ?, ?, ? FROM products WHERE id = ?`,
  m.id ?? null, m.storeId, m.type, m.quantity, m.quantity, m.reason ?? null, m.sourceType ?? null, m.sourceId ?? null, m.createdBy, m.productId);
  tx.sql('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?', m.quantity, m.productId);
}

/** Sum of every lot of a product, as SQL (what recompute_product_stock_from_lots sets) */
export const LOT_TOTAL = '(SELECT COALESCE(SUM(qty_available), 0) FROM stock_lots WHERE product_id = ?)';

/** Numbers the way Postgres NUMERIC prints them, without float noise */
export const clean = (n: number) => Math.round(n * 1e6) / 1e6;

/** to_char(n, 'FM999,999,999,990.00') */
export function fmtMoney(n: number): string {
  const neg = n < 0;
  const [whole, frac] = Math.abs(n).toFixed(2).split('.');
  return `${neg ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}

/** Postgres trim(): spaces only */
export const pgTrim = (s: string) => s.replace(/^ +| +$/g, '');

// ---------- hashtext(): Postgres's hash_bytes (Bob Jenkins' lookup3) ----------
const rot = (x: number, k: number) => ((x << k) | (x >>> (32 - k))) >>> 0;

/** hashtext(text) as Postgres returns it (a signed 32-bit number), so barcodes match the old system */
export function hashtext(text: string): number {
  const k = new TextEncoder().encode(text);
  let len = k.length;
  let a = (0x9e3779b9 + len + 3923095) >>> 0;
  let b = a;
  let c = a;
  const word = (i: number) => (k[i] | (k[i + 1] << 8) | (k[i + 2] << 16) | (k[i + 3] << 24)) >>> 0;
  let p = 0;
  while (len >= 12) {
    a = (a + word(p)) >>> 0; b = (b + word(p + 4)) >>> 0; c = (c + word(p + 8)) >>> 0;
    // mix(a, b, c)
    a = (a - c) >>> 0; a = (a ^ rot(c, 4)) >>> 0; c = (c + b) >>> 0;
    b = (b - a) >>> 0; b = (b ^ rot(a, 6)) >>> 0; a = (a + c) >>> 0;
    c = (c - b) >>> 0; c = (c ^ rot(b, 8)) >>> 0; b = (b + a) >>> 0;
    a = (a - c) >>> 0; a = (a ^ rot(c, 16)) >>> 0; c = (c + b) >>> 0;
    b = (b - a) >>> 0; b = (b ^ rot(a, 19)) >>> 0; a = (a + c) >>> 0;
    c = (c - b) >>> 0; c = (c ^ rot(b, 4)) >>> 0; b = (b + a) >>> 0;
    p += 12; len -= 12;
  }
  // the last 11 bytes (the lowest byte of c is left for the length)
  /* eslint-disable no-fallthrough */
  switch (len) {
    case 11: c = (c + (k[p + 10] << 24)) >>> 0;
    case 10: c = (c + (k[p + 9] << 16)) >>> 0;
    case 9: c = (c + (k[p + 8] << 8)) >>> 0;
    case 8: b = (b + (k[p + 7] << 24)) >>> 0;
    case 7: b = (b + (k[p + 6] << 16)) >>> 0;
    case 6: b = (b + (k[p + 5] << 8)) >>> 0;
    case 5: b = (b + k[p + 4]) >>> 0;
    case 4: a = (a + (k[p + 3] << 24)) >>> 0;
    case 3: a = (a + (k[p + 2] << 16)) >>> 0;
    case 2: a = (a + (k[p + 1] << 8)) >>> 0;
    case 1: a = (a + k[p]) >>> 0;
  }
  /* eslint-enable no-fallthrough */
  // final(a, b, c)
  c = (c ^ b) >>> 0; c = (c - rot(b, 14)) >>> 0;
  a = (a ^ c) >>> 0; a = (a - rot(c, 11)) >>> 0;
  b = (b ^ a) >>> 0; b = (b - rot(a, 25)) >>> 0;
  c = (c ^ b) >>> 0; c = (c - rot(b, 16)) >>> 0;
  a = (a ^ c) >>> 0; a = (a - rot(c, 4)) >>> 0;
  b = (b ^ a) >>> 0; b = (b - rot(a, 14)) >>> 0;
  c = (c ^ b) >>> 0; c = (c - rot(b, 24)) >>> 0;
  return c | 0;
}
