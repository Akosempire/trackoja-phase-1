// Identified stock (batches, rolls, serial numbers, bulk lots), the stock
// ledger and the stock valuation, rewritten from receive_stock_lot,
// adjust_stock_lot, sweep_expired_lots, get_stock_lot_costs,
// apply_inventory_movement and get_inventory_valuation.
import { Access, Tx, all, lagosDate, num, one, str, uuid, type Args, type Row } from '../kit';
import { LOT_TOTAL, clean, fail, moveStock, pgTrim, requireAuth, runGuarded } from './common';

const fmtQty = (n: number) => String(n);
/** A date argument as Postgres's date type keeps it: 'YYYY-MM-DD' */
const dateArg = (v: string | null) => (v == null ? null : /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : v);

export interface NewLot {
  storeId: string; productId: string; variantId?: string | null; lotType: string; identifier: string | null; unit: string;
  quantity: number; actor: string; costPerUnit?: number | null; sellingPricePerUnit?: number | null; expiryDate?: string | null;
  supplierId?: string | null; notes?: unknown; sourceType?: string; sourceId?: string | null;
}

/**
 * receive_stock_lot's writes, added to a batch: the lot, the variant's stock,
 * the ledger row and the product's stock from its lots. Returns the lot id.
 * Shared with receive_purchase, so a delivery and its lots save together.
 */
export function addLot(tx: Tx, l: NewLot): string {
  const lotId = uuid();
  tx.sql(`INSERT INTO stock_lots (id, store_id, product_id, variant_id, lot_type, identifier, unit_of_measure, qty_received, qty_available,
      cost_per_unit, selling_price_per_unit, expiry_date, supplier_id, status, created_by, attributes, lot_seq)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?, ?, COALESCE(MAX(lot_seq), 0) + 1 FROM stock_lots`,
  lotId, l.storeId, l.productId, l.variantId ?? null, l.lotType, l.identifier, l.unit, l.quantity, l.quantity, l.costPerUnit ?? null, l.sellingPricePerUnit ?? null,
  l.expiryDate ?? null, l.supplierId ?? null, l.actor, JSON.stringify({ received_notes: l.notes ?? null }));
  if (l.variantId) tx.sql("UPDATE product_variants SET stock_qty = stock_qty + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND product_id = ?", l.quantity, l.variantId, l.productId);
  tx.sql(`INSERT INTO inventory_movements (store_id, product_id, quantity, quantity_before, quantity_after, movement_type, source_type, source_id, created_by, reason)
    SELECT ?, id, ?, COALESCE(stock_qty, 0), ${LOT_TOTAL}, 'replenishment', ?, ?, ?, ? FROM products WHERE id = ?`,
  l.storeId, l.quantity, l.productId, l.sourceType ?? 'stock_lot', l.sourceId ?? lotId, l.actor, `Received ${fmtQty(l.quantity)} ${l.unit}${l.identifier == null ? '' : ` · ${l.identifier}`}`, l.productId);
  tx.sql(`UPDATE products SET stock_qty = ${LOT_TOTAL}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, l.productId, l.productId);
  return lotId;
}

export async function receiveStockLot(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'inventory:adjust'))) throw fail('Permission denied: inventory:adjust required');
  const lotType = str(args, 'p_lot_type');
  if (!lotType || !['batch', 'roll', 'serial', 'bulk'].includes(lotType)) throw fail(`Unknown stock type: ${lotType ?? ''}`);
  const quantity = num(args, 'p_quantity');
  if (quantity == null || quantity <= 0) throw fail('Quantity to receive must be greater than zero');
  if (lotType === 'serial' && quantity !== 1) throw fail(`A serialized unit is received one at a time (got ${fmtQty(quantity)})`);
  const rawId = args.p_identifier == null ? null : String(args.p_identifier);
  const blankId = rawId == null || pgTrim(rawId).length === 0;
  if ((lotType === 'batch' || lotType === 'roll') && blankId) throw fail(`A ${lotType} needs an identifier (batch number or roll number)`);
  if (lotType === 'serial' && blankId) throw fail('A serialized unit needs a serial number or IMEI');

  const productId = str(args, 'p_product_id');
  // fall back to the product's own unit, so fabric kept in metres isn't received in pieces
  const product = await one<{ unit: string | null }>(a.db, 'SELECT unit FROM products WHERE id = ? AND store_id = ?', [productId, storeId]);
  if (!product) throw fail('Product not found in this store');
  const unitArg = args.p_unit_of_measure == null ? '' : pgTrim(String(args.p_unit_of_measure));
  const unit = unitArg || pgTrim(product.unit ?? '') || 'piece';
  const identifier = blankId ? null : pgTrim(rawId!);
  const variantId = str(args, 'p_variant_id');
  // Postgres took any variant id (even another business's) and raised its
  // stock; here the variant must belong to this product
  if (variantId && !(await one(a.db, 'SELECT 1 AS ok FROM product_variants WHERE id = ? AND product_id = ?', [variantId, productId]))) {
    throw fail('That size or colour is not part of this product');
  }
  const tx = new Tx(a.db, actor);
  const lotId = addLot(tx, {
    storeId: storeId!, productId: productId!, variantId, lotType, identifier, unit, quantity, actor,
    costPerUnit: num(args, 'p_cost_per_unit'), sellingPricePerUnit: num(args, 'p_selling_price_per_unit'),
    expiryDate: dateArg(str(args, 'p_expiry_date')), supplierId: str(args, 'p_supplier_id'), notes: args.p_notes ?? null,
  });
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM stock_lots WHERE id = ?', [lotId], 'stock_lots'))!;
}

export async function adjustStockLot(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const reason = args.p_reason == null ? null : String(args.p_reason);
  if (reason == null || pgTrim(reason).length < 3) throw fail('A reason is required when adjusting stock');
  const status = str(args, 'p_new_status');
  if (!status || !['available', 'quarantined', 'expired', 'written_off'].includes(status)) throw fail(`Invalid stock status: ${status ?? ''}`);
  const lotId = str(args, 'p_lot_id');
  const lot = lotId ? await one<{ id: string; store_id: string; product_id: string; variant_id: string | null }>(a.db, 'SELECT id, store_id, product_id, variant_id FROM stock_lots WHERE id = ?', [lotId]) : null;
  if (!lot) throw fail('Stock lot not found');
  if (!(await a.can(lot.store_id, 'inventory:adjust'))) throw fail('Permission denied: inventory:adjust required');

  const tx = new Tx(a.db, actor);
  tx.sql(`UPDATE stock_lots SET status = ?, qty_available = CASE WHEN ? = 'available' THEN qty_received ELSE 0 END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, status, status, lot.id);
  if (lot.variant_id) {
    tx.sql(`UPDATE product_variants SET stock_qty = (SELECT COALESCE(SUM(qty_available), 0) FROM stock_lots WHERE variant_id = ? AND status = 'available'),
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, lot.variant_id, lot.variant_id);
  }
  // a ledger row only when the product's stock really moved
  tx.sql(`INSERT INTO inventory_movements (store_id, product_id, quantity, quantity_before, quantity_after, movement_type, source_type, source_id, created_by, reason)
    SELECT ?, p.id, l.total - COALESCE(p.stock_qty, 0), COALESCE(p.stock_qty, 0), l.total, 'adjustment', 'stock_lot', ?, ?, ?
    FROM products p, (SELECT ${LOT_TOTAL} AS total) l WHERE p.id = ? AND l.total <> COALESCE(p.stock_qty, 0)`,
  lot.store_id, lot.id, actor, `${status.replace(/_/g, ' ').toUpperCase()}: ${reason}`, lot.product_id, lot.product_id);
  tx.sql(`UPDATE products SET stock_qty = ${LOT_TOTAL}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`, lot.product_id, lot.product_id);
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM stock_lots WHERE id = ?', [lot.id], 'stock_lots'))!;
}

/**
 * Marks available lots past their expiry date as expired. As in Postgres it
 * needs no permission (it only records what is already true) and with no
 * store it sweeps every store. "Today" is the Lagos calendar day.
 */
export async function sweepExpiredLots(a: Access, args: Args): Promise<number> {
  const storeId = str(args, 'p_store_id');
  const today = lagosDate();
  const where = "status = 'available' AND expiry_date IS NOT NULL AND substr(expiry_date, 1, 10) < ? AND (? IS NULL OR store_id = ?)";
  const due = await one<{ n: number }>(a.db, `SELECT count(*) AS n FROM stock_lots WHERE ${where}`, [today, storeId, storeId]);
  if (!due || Number(due.n) === 0) return 0;
  const tx = new Tx(a.db, a.userId);
  tx.sql(`UPDATE stock_lots SET status = 'expired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${where}`, today, storeId, storeId);
  const [r] = await runGuarded(a, tx);
  return Number(r?.meta?.changes ?? 0);
}

/** Lot costs, for people with cost:view; an empty list for everyone else */
export async function getStockLotCosts(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'cost:view'))) return [];
  return all(a.db, 'SELECT id AS lot_id, cost_per_unit FROM stock_lots WHERE store_id = ?', [storeId]);
}

export async function applyInventoryMovement(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'inventory:adjust'))) throw fail('Permission denied: inventory:adjust required');
  const type = str(args, 'p_movement_type');
  const reason = args.p_reason == null ? null : String(args.p_reason);
  if (type === 'adjustment' && (reason == null || pgTrim(reason).length === 0)) throw fail('A reason is required for adjustment movements');
  const quantity = num(args, 'p_quantity', true)!;
  const id = uuid();
  const tx = new Tx(a.db, actor);
  moveStock(tx, { id, storeId: storeId!, productId: str(args, 'p_product_id') ?? '', type: type ?? '', quantity, reason, sourceType: str(args, 'p_source_type'), sourceId: str(args, 'p_source_id'), createdBy: actor });
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM inventory_movements WHERE id = ?', [id], 'inventory_movements'))!;
}

/** One row: how many tracked products, their stock, its value at cost and at selling price, and how many are low */
export async function getInventoryValuation(a: Access, args: Args): Promise<Row[]> {
  requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'reports:view'))) throw fail('Permission denied: reports:view required');
  const r = (await one<Row>(a.db, `SELECT COUNT(*) AS product_count, COALESCE(SUM(stock_qty), 0) AS total_stock_qty,
      COALESCE(SUM(stock_qty * cost_price), 0) AS total_cost_value, COALESCE(SUM(stock_qty * selling_price), 0) AS total_retail_value,
      COALESCE(SUM(CASE WHEN stock_qty <= reorder_level THEN 1 ELSE 0 END), 0) AS low_stock_count
    FROM products WHERE store_id = ? AND track_inventory = 1 AND status = 'active'`, [storeId]))!;
  return [{
    product_count: Number(r.product_count), total_stock_qty: clean(Number(r.total_stock_qty)), total_cost_value: clean(Number(r.total_cost_value)),
    total_retail_value: clean(Number(r.total_retail_value)), low_stock_count: Number(r.low_stock_count),
  }];
}
