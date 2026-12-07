// Sizes and colours, and label barcodes, rewritten from save_product_variants
// and ensure_product_barcodes.
import { Access, Tx, all, json, one, uuid, type Args } from '../kit';
import { fail, hashtext, pgTrim, requireAuth, runGuarded } from './common';

/** NULLIF(left(trim(COALESCE(x, '')), n), '') */
const field = (v: unknown, n: number) => { const s = pgTrim(v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, n); return s === '' ? null : s; };
/** NULLIF(x, '')::NUMERIC */
function numeric(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || (typeof v === 'string' && v.trim() === '')) throw fail(`invalid input syntax for type numeric: "${String(v)}"`);
  return n;
}

/**
 * Replaces a product's variants with the list sent: each size/colour pair is
 * added or updated, the rest archived, and the product's stock becomes the
 * variants' total through the stock ledger.
 */
export async function saveProductVariants(a: Access, args: Args): Promise<{ variants: number }> {
  const actor = requireAuth(a);
  const productId = args.p_product_id == null ? null : String(args.p_product_id);
  const product = productId ? await one<{ id: string; store_id: string; track_inventory: number }>(a.db, 'SELECT id, store_id, track_inventory FROM products WHERE id = ?', [productId]) : null;
  if (!product) throw fail('Product not found');
  if (!(await a.can(product.store_id, 'product:update'))) throw fail('Permission denied: product:update required');
  const options = json<unknown>(args, 'p_options', []) ?? [];
  if (!Array.isArray(options) || options.length > 2) throw fail('A product can have up to two options, such as Size and Colour');
  const variants = json<unknown>(args, 'p_variants', []) ?? [];
  if (!Array.isArray(variants) || variants.length > 200) throw fail('A product can have up to 200 variants');

  const existing = await all<{ id: string; size: string | null; colour: string | null }>(a.db, 'SELECT id, size, colour FROM product_variants WHERE product_id = ?', [product.id]);
  const byKey = new Map(existing.map((v) => [`${v.size ?? ''}\u0000${v.colour ?? ''}`, v.id]));
  const keep = new Set<string>();
  const tx = new Tx(a.db, actor);
  let count = 0;
  for (const raw of variants) {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const size = field(item.size, 40);
    const colour = field(item.colour, 40);
    if (size == null && colour == null) throw fail('Each variant needs a size or colour');
    const sku = field(item.sku, 64);
    const barcode = field(item.barcode, 64);
    const price = numeric(item.price);
    const stock = numeric(item.stock) ?? 0;
    if (price != null && price < 0) throw fail('Price cannot be negative');
    if (stock < 0) throw fail('Stock cannot be negative');
    if (sku != null && await one(a.db, 'SELECT 1 AS ok FROM products WHERE store_id = ? AND sku = ? AND id <> ?', [product.store_id, sku, product.id])) {
      throw fail(`SKU ${sku} is already used by another product`);
    }
    if (barcode != null && await one(a.db, 'SELECT 1 AS ok FROM products WHERE store_id = ? AND barcode = ?', [product.store_id, barcode])) {
      throw fail(`Barcode ${barcode} is already used by a product`);
    }
    const key = `${size ?? ''}\u0000${colour ?? ''}`;
    let id = byKey.get(key);
    if (!id) {
      id = uuid();
      byKey.set(key, id);
      tx.insert('product_variants', { id, store_id: product.store_id, product_id: product.id, sku, barcode, size, colour, selling_price: price, stock_qty: stock, status: 'active', created_by: actor });
    } else {
      tx.sql("UPDATE product_variants SET sku = ?, barcode = ?, selling_price = ?, stock_qty = ?, status = 'active' WHERE id = ?", sku, barcode, price, stock, id);
    }
    keep.add(id);
    count++;
  }
  const kept = [...keep];
  // one bound list (D1 allows at most 100 parameters in a statement)
  tx.sql("UPDATE product_variants SET status = 'archived', stock_qty = 0 WHERE product_id = ? AND status <> 'archived' AND id NOT IN (SELECT value FROM json_each(?))", product.id, JSON.stringify(kept));
  tx.sql('UPDATE products SET variant_options = ? WHERE id = ?', JSON.stringify(count === 0 ? [] : options), product.id);
  // the product total follows the variants, through the ledger (worked out at
  // write time, so a sale made meanwhile is counted)
  if (count > 0 && product.track_inventory) {
    const total = "(SELECT COALESCE(SUM(stock_qty), 0) FROM product_variants WHERE product_id = ? AND status = 'active')";
    tx.sql(`INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity, quantity_before, quantity_after, reason, source_type, source_id, created_by)
      SELECT p.store_id, p.id, 'adjustment', v.total - p.stock_qty, p.stock_qty, v.total, 'Stock set by size/colour', 'product_variants', p.id, ?
      FROM products p, (SELECT ${total} AS total) v WHERE p.id = ? AND v.total <> p.stock_qty`, actor, product.id, product.id);
    tx.sql(`UPDATE products SET stock_qty = ${total} WHERE id = ?`, product.id, product.id);
  }
  await runGuarded(a, tx);
  return { variants: count };
}

const BARCODE_SAFE = /^[ -~]{1,40}$/;
const numberCode = (productId: string) => `2${String(Math.abs(hashtext(productId)) % 100000000000).padStart(11, '0')}`;

/**
 * Gives each product without a barcode one for its label: its SKU when that
 * prints in Code 128 and no one else in the store uses it, else a number made
 * from the product id (the same number Postgres made).
 */
export async function ensureProductBarcodes(a: Access, args: Args): Promise<Array<{ id: string; barcode: string }>> {
  const actor = requireAuth(a);
  const ids = json<unknown>(args, 'p_product_ids', []);
  const list = (Array.isArray(ids) ? ids : []).filter((x) => x != null).map(String);
  if (list.length === 0) return [];
  const products = await all<{ id: string; store_id: string; sku: string | null; barcode: string | null }>(a.db,
    'SELECT id, store_id, sku, barcode FROM products WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(list)]);
  const out: Array<{ id: string; barcode: string }> = [];
  const given = new Map<string, string>(); // codes handed out earlier in this call: store -> id by code
  const tx = new Tx(a.db, actor);
  for (const p of products) {
    if (!(await a.can(p.store_id, 'product:update'))) throw fail('Permission denied: product:update required');
    let code = p.barcode == null ? null : pgTrim(p.barcode) || null;
    if (code == null) {
      code = p.sku != null && BARCODE_SAFE.test(p.sku) ? p.sku : numberCode(p.id);
      const takenNow = [...given.entries()].some(([k, id]) => k === `${p.store_id}\u0000${code}` && id !== p.id);
      const taken = takenNow
        || await one(a.db, 'SELECT 1 AS ok FROM products WHERE store_id = ? AND barcode = ? AND id <> ?', [p.store_id, code, p.id])
        || await one(a.db, 'SELECT 1 AS ok FROM product_variants WHERE store_id = ? AND barcode = ?', [p.store_id, code]);
      if (taken) code = numberCode(p.id);
      given.set(`${p.store_id}\u0000${code}`, p.id);
      tx.sql('UPDATE products SET barcode = ? WHERE id = ?', code, p.id);
    }
    out.push({ id: p.id, barcode: code });
  }
  if (tx.size) await runGuarded(a, tx);
  return out;
}

