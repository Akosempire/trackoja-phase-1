// create_sale and allocate_lots_for_sale, rewritten from Postgres.
import { Access, RpcError, Tx, json, money, num, one, str, uuid, type Args, type Row } from '../kit';
import { addMovement, allocateLots, consumeApproval, fail, requireAuth, runGuarded, type LotLine } from './common';

interface Product {
  id: string; store_id: string; name: string; sku: string | null; selling_price: number; tax_rate: number; track_inventory: number; stock_qty: number;
  pack_name: string | null; pack_size: number | null; pack_price: number | null; carton_name: string | null; carton_size: number | null; carton_price: number | null; wholesale_price: number | null;
}
interface Variant { id: string; size: string | null; colour: string | null; sku: string | null; selling_price: number | null; stock_qty: number }
interface Settings { allow_negative_stock: number | null; require_customer_for_sale: number | null; loyalty_enabled: number | null; loyalty_earn_rate: number | null; discount_limit_percent: number | null }
interface Customer { id: string; balance: number; credit_limit: number; loyalty_points: number; is_active: number; is_wholesaler: number }

/** variant_label: "L / Red" */
export function variantLabel(size: string | null, colour: string | null): string | null {
  const parts = [size, colour].map((x) => (x == null ? '' : x.trim())).filter((x) => x !== '');
  return parts.length ? parts.join(' / ') : null;
}

const numOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v));
const ROUND2 = (n: number) => Math.round((n + Math.sign(n) * Number.EPSILON) * 100) / 100;

export async function readSale(a: Access, id: string): Promise<Row | null> {
  return one(a.db, 'SELECT * FROM sales WHERE id = ?', [id], 'sales');
}

/**
 * The checkout. Every check runs on what was read; the batch then re-checks
 * stock, the credit limit and approvals at the moment of writing, so a sale
 * made at the same time elsewhere can't push stock below zero.
 */
export async function createSale(a: Access, args: Args): Promise<Row> {
  const uid = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'sales:create'))) throw fail('Permission denied: sales:create required');
  const store = storeId!;
  const items = json<Row[] | null>(args, 'p_items', null);
  const payments = json<Row[] | null>(args, 'p_payments', null);
  // jsonb_array_length refused anything but a list
  const notList = (v: unknown) => fail(`cannot get array length of ${typeof v === 'object' ? 'a non-array' : 'a scalar'}`);
  if (items != null && !Array.isArray(items)) throw notList(items);
  if (!items || items.length === 0) throw fail('A sale must have at least one item');
  if (payments != null && !Array.isArray(payments)) throw notList(payments);
  if (!payments || payments.length === 0) throw fail('A sale must have at least one payment');

  // Sent before (a retry after a dropped connection, or an offline sale synced
  // again): hand back the sale saved the first time, and change nothing.
  const clientSaleId = str(args, 'p_client_sale_id');
  if (clientSaleId) {
    const existing = await one(a.db, 'SELECT * FROM sales WHERE store_id = ? AND client_sale_id = ?', [store, clientSaleId], 'sales');
    if (existing) return existing;
  }

  const settings = await one<Settings>(a.db, 'SELECT * FROM store_settings WHERE store_id = ?', [store]);
  const allowNegative = Boolean(settings?.allow_negative_stock);
  const customerId = str(args, 'p_customer_id');
  if (settings?.require_customer_for_sale && !customerId) throw fail('A customer is required for this sale');
  let customer: Customer | null = null;
  if (customerId) {
    customer = await one<Customer>(a.db, 'SELECT * FROM customers WHERE id = ? AND store_id = ?', [customerId, store]);
    if (!customer) throw fail('Customer not found in store');
    if (!customer.is_active) throw fail('Customer is inactive');
  }

  const saleId = uuid();
  const tx = new Tx(a.db, uid);
  // the next sale number for the store, taken inside the batch so it stays unique
  tx.sql('INSERT INTO store_sale_counters (store_id, last_number) VALUES (?, 1) ON CONFLICT (store_id) DO UPDATE SET last_number = last_number + 1', store);
  tx.sql(`INSERT INTO sales (id, store_id, sale_number, status, customer_name, customer_phone, notes, created_by, client_sale_id)
    SELECT ?, ?, CAST(last_number AS TEXT), 'completed', ?, ?, ?, ?, ? FROM store_sale_counters WHERE store_id = ?`,
  saleId, store, str(args, 'p_customer_name'), str(args, 'p_customer_phone'), str(args, 'p_notes'), uid, clientSaleId, store);

  const products = new Map<string, Product>();
  const variants = new Map<string, Variant>();
  // stock as earlier lines of this sale leave it (Postgres re-read each row)
  const stockLeft = new Map<string, number>();
  const variantLeft = new Map<string, number>();
  const lotLines: LotLine[] = [];
  let subtotal = 0, taxTotal = 0, anyWholesale = false, lineDiscounts = 0;

  for (const raw of items) {
    // a null or non-object line reads as empty, as v_item->>'quantity' did
    const item: Row = raw && typeof raw === 'object' ? raw : {};
    let quantity = numOrNull(item.quantity);
    const discount = numOrNull(item.discountAmount) ?? 0;
    const unit = item.unit == null ? '' : String(item.unit);
    if (quantity == null || Number.isNaN(quantity) || quantity <= 0) throw fail('Item quantity must be greater than zero');

    const productId = item.productId == null ? '' : String(item.productId);
    let product = products.get(productId);
    if (!product) {
      product = (await one<Product>(a.db, 'SELECT * FROM products WHERE id = ? AND store_id = ?', [productId, store])) ?? undefined;
      if (!product) throw fail('Product not found in store');
      products.set(productId, product);
      stockLeft.set(productId, Number(product.stock_qty));
    }
    const tracked = Boolean(product.track_inventory);

    let variant: Variant | null = null;
    let price = Number(product.selling_price);
    let name = product.name;
    let sku = product.sku;
    const variantId = item.variantId == null || item.variantId === '' ? null : String(item.variantId);
    if (variantId) {
      variant = variants.get(variantId) ?? (await one<Variant>(a.db, "SELECT * FROM product_variants WHERE id = ? AND product_id = ? AND status = 'active'", [variantId, product.id]));
      if (!variant) throw fail(`That size or colour of ${product.name} is no longer available`);
      if (!variants.has(variantId)) { variants.set(variantId, variant); variantLeft.set(variantId, Number(variant.stock_qty)); }
      if (tracked && variantLeft.get(variantId)! < quantity && !allowNegative) throw fail(`Insufficient stock for ${product.name} (${variantLabel(variant.size, variant.colour) ?? ''})`);
      price = variant.selling_price != null ? Number(variant.selling_price) : Number(product.selling_price);
      name = `${product.name} – ${variantLabel(variant.size, variant.colour) ?? ''}`.slice(0, 300);
      sku = variant.sku ?? product.sku;
    }

    // Wholesale by the piece: the wholesale price, else the pack price shared
    // out per piece. Pack and carton lines keep their own price.
    let tier: string | null = null;
    if (item.price === 'wholesale' && unit !== 'pack' && unit !== 'carton') {
      const packSize = Number(product.pack_size ?? 0);
      const wholesale = product.wholesale_price != null ? Number(product.wholesale_price)
        : packSize > 1 ? ROUND2((product.pack_price != null ? Number(product.pack_price) : packSize * price) / packSize) : null;
      if (wholesale == null) throw fail(`${product.name} has no wholesale price`);
      price = wholesale;
      tier = 'wholesale';
      anyWholesale = true;
    }

    // By the pack or the carton: stock still counts pieces. The line keeps how
    // many packs or cartons at what price; quantity is the pieces it takes.
    let packQty: number | null = null, packPrice = 0, packPieces = 0, packName = '';
    let lineSubtotal: number;
    if (unit === 'pack' || unit === 'carton') {
      const packSize = Number(product.pack_size ?? 0);
      if (packSize <= 1) throw fail(`${product.name} isn't sold by the pack`);
      packPrice = product.pack_price != null ? Number(product.pack_price) : packSize * price;
      packPieces = packSize;
      packName = product.pack_name ? product.pack_name : 'Pack';
      if (unit === 'carton') {
        const cartonSize = Number(product.carton_size ?? 0);
        if (cartonSize <= 1) throw fail(`${product.name} isn't sold by the carton`);
        packPrice = product.carton_price != null ? Number(product.carton_price) : cartonSize * packPrice;
        packPieces = cartonSize * packSize;
        packName = product.carton_name ? product.carton_name : 'Carton';
      }
      packQty = quantity;
      quantity = packQty * packPieces;
      if (variant && tracked && variantLeft.get(variant.id)! < quantity && !allowNegative) throw fail(`Insufficient stock for ${product.name} (${variantLabel(variant.size, variant.colour) ?? ''})`);
      lineSubtotal = packQty * packPrice;
      price = ROUND2(packPrice / packPieces);
    } else {
      lineSubtotal = quantity * price;
    }
    const taxRate = Number(product.tax_rate ?? 0);
    const taxAmount = ROUND2(((lineSubtotal - discount) * taxRate) / 100);
    const lineTotal = lineSubtotal - discount + taxAmount;

    const lineId = uuid();
    tx.insert('sale_items', {
      id: lineId, sale_id: saleId, product_id: product.id, product_name: name, sku, quantity, unit_price: price, tax_rate: taxRate,
      tax_amount: taxAmount, discount_amount: discount, line_total: money(lineTotal), variant_id: variant?.id ?? null,
      pack_qty: packQty, pack_name: packQty != null ? packName : null, pack_size: packQty != null ? packPieces : null,
      pack_price: packQty != null ? packPrice : null, price_tier: tier,
    });
    lotLines.push({ id: lineId, product_id: product.id, quantity, variant_id: variant?.id ?? null });
    subtotal += lineSubtotal;
    taxTotal += taxAmount;
    lineDiscounts += discount;

    if (tracked) {
      // checked here in line order (as Postgres raised), and again when written
      const after = stockLeft.get(product.id)! - quantity;
      if (after < 0 && !allowNegative) throw fail('Insufficient stock: movement would reduce stock below zero');
      stockLeft.set(product.id, after);
      addMovement(tx, { storeId: store, productId: product.id, type: 'sale', quantity: -quantity, sourceType: 'sale', sourceId: saleId, createdBy: uid });
      if (variant) {
        variantLeft.set(variant.id, variantLeft.get(variant.id)! - quantity);
        if (!allowNegative) tx.assert(`Insufficient stock for ${product.name} (${variantLabel(variant.size, variant.colour) ?? ''})`, '(SELECT stock_qty FROM product_variants WHERE id = ?) >= ?', variant.id, quantity);
        tx.sql('UPDATE product_variants SET stock_qty = stock_qty - ? WHERE id = ?', quantity, variant.id);
      }
    }
  }

  // Wholesale prices are for wholesalers: a customer saved as one, a manager's
  // approval (their PIN), or staff who may approve it themselves.
  let wholesaleBy: string | null = null;
  const wholesaleMsg = "Wholesale prices need a wholesale customer or a manager's approval";
  if (anyWholesale && !customer?.is_wholesaler && !(await a.can(store, 'sales:override'))) {
    wholesaleBy = await consumeApproval(a, tx, store, 'wholesale', null, saleId, wholesaleMsg);
    if (!wholesaleBy) throw fail(wholesaleMsg);
  }

  const discountTotal = num(args, 'p_discount_total') ?? 0;
  const total = subtotal - discountTotal + taxTotal;
  if (money(total) < 0) throw fail('Sale total cannot be negative');

  let amountPaid = 0, credit = 0;
  for (const rawPayment of payments) {
    const p: Row = rawPayment && typeof rawPayment === 'object' ? rawPayment : {};
    const amount = Number(p.amount);
    if (!(amount > 0)) throw fail('Payment amount must be greater than zero');
    if (p.method === 'credit') {
      if (!customerId) throw fail('A customer is required to use the credit payment method');
      credit += amount;
    }
    tx.insert('sale_payments', {
      sale_id: saleId, method: p.method == null ? null : String(p.method), amount, reference: p.reference == null ? null : String(p.reference),
      verification_status: p.verificationStatus === 'pending' ? 'pending' : 'verified',
    });
    amountPaid += amount;
  }
  if (money(amountPaid) < money(total)) throw fail('Amount paid is less than the sale total');
  const creditMsg = 'Sale would exceed customer credit limit';
  if (credit > 0 && Number(customer!.balance) + credit > Number(customer!.credit_limit)) throw fail(creditMsg);

  let points = 0;
  if (customerId && settings?.loyalty_enabled && Number(settings.loyalty_earn_rate ?? 0) > 0) points = Math.floor(total * Number(settings.loyalty_earn_rate) + 1e-9);

  // enforce_discount_limit (a trigger on sales in Postgres): a discount above
  // the branch limit needs sales:override or a manager's approval
  let discountBy: string | null = null;
  const limit = settings?.discount_limit_percent;
  if (limit != null && subtotal > 0) {
    const pct = ((discountTotal + lineDiscounts) * 100) / subtotal;
    if (pct > Number(limit) + 0.005 && !(await a.can(store, 'sales:override'))) {
      const msg = `A discount above ${Math.round(Number(limit))} percent needs a manager PIN`;
      discountBy = await consumeApproval(a, tx, store, 'discount', null, saleId, msg);
      if (!discountBy) throw fail(msg);
    }
  }

  tx.update('sales', {
    subtotal: money(subtotal), discount_total: discountTotal, tax_total: money(taxTotal), total: money(total), amount_paid: money(amountPaid),
    change_due: money(amountPaid - total), customer_id: customerId, loyalty_points_earned: points,
  }, 'id = ?', saleId);
  if (discountBy ?? wholesaleBy) tx.sql('UPDATE sales SET approved_by = ? WHERE id = ?', discountBy ?? wholesaleBy, saleId);

  if (customerId) {
    if (credit > 0) {
      tx.assert(creditMsg, '(SELECT balance + ? <= credit_limit FROM customers WHERE id = ?)', credit, customerId);
      tx.sql(`INSERT INTO customer_credit_transactions (store_id, customer_id, type, amount, balance_before, balance_after, source_type, source_id, created_by)
        SELECT ?, id, 'sale_credit', ?, balance, balance + ?, 'sale', ?, ? FROM customers WHERE id = ?`, store, credit, credit, saleId, uid, customerId);
    }
    if (points > 0) {
      tx.sql(`INSERT INTO customer_loyalty_transactions (store_id, customer_id, type, points, points_before, points_after, source_type, source_id, created_by)
        SELECT ?, id, 'earn', ?, loyalty_points, loyalty_points + ?, 'sale', ?, ? FROM customers WHERE id = ?`, store, points, points, saleId, uid, customerId);
    }
    if (credit > 0 || points > 0) tx.sql('UPDATE customers SET balance = balance + ?, loyalty_points = loyalty_points + ? WHERE id = ?', credit, points, customerId);
  }

  // Identified stock (rolls, batches, serials) is taken in the same step;
  // whatever the lots can't cover stays ordinary stock.
  await allocateLots(a, tx, saleId, lotLines, false, uid);

  try {
    await runGuarded(a, tx);
  } catch (err) {
    // the same offline sale arrived twice at the same moment: the first one won
    if (clientSaleId && err instanceof RpcError && err.code === '23505') {
      const existing = await one(a.db, 'SELECT * FROM sales WHERE store_id = ? AND client_sale_id = ?', [store, clientSaleId], 'sales');
      if (existing) return existing;
    }
    throw err;
  }
  return (await readSale(a, saleId))!;
}

/** allocate_lots_for_sale: for lines saved before lots were taken with the sale */
export async function allocateLotsForSale(a: Access, args: Args): Promise<number> {
  const saleId = str(args, 'p_sale_id');
  const requireFull = args.p_require_full == null ? true : args.p_require_full === true || args.p_require_full === 'true';
  const sale = saleId ? await one<{ store_id: string }>(a.db, 'SELECT store_id FROM sales WHERE id = ?', [saleId]) : null;
  if (!sale) throw fail('Sale not found');
  if (a.userId && !(await a.can(sale.store_id, 'sales:create'))) throw fail('Permission denied: sales:create required');
  const lines = (await a.db.prepare(`SELECT si.id, si.product_id, si.quantity, si.variant_id FROM sale_items si
    WHERE si.sale_id = ? AND si.lot_id IS NULL AND EXISTS (SELECT 1 FROM stock_lots sl WHERE sl.product_id = si.product_id)
    ORDER BY si.created_at, si.id`).bind(saleId).all<LotLine>()).results;
  const tx = new Tx(a.db, a.userId);
  const count = await allocateLots(a, tx, saleId!, lines, requireFull, a.userId);
  if (tx.size) await runGuarded(a, tx);
  return count;
}
