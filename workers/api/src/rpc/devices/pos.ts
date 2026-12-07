// Moniepoint POS checkout, rewritten from Postgres: the pending sale and the
// payment attempt (called by the merchant-moniepoint server function as the
// signed-in person), then the server-only steps that claim, record and settle
// an attempt (called with the service role), and abandon_payment_attempt for
// the Paystack checkout.
import { Access, RpcError, Tx, json, money, nowIso, num, one, all, str, uuid, type Args, type Row } from '../kit';
import { addMovement, allocateLots } from '../selling';
import { readSale } from '../selling/sale';
import { runGuarded } from '../selling/common';
import type { LotLine } from '../selling/common';
import { RACED, fail, left, returned, sameNum } from './common';

const ACTIVE_ATTEMPT = ['created', 'sending', 'pending', 'unresolved', 'reconciliation_required'];
const ORDER_TYPES = ['standard', 'dine_in', 'takeaway', 'delivery'];

const readAttempt = (a: Access, id: string | null) =>
  (id ? one<Row>(a.db, 'SELECT * FROM merchant_payment_attempts WHERE id = ?', [id], 'merchant_payment_attempts') : Promise.resolve(null));

/** A numeric argument the way a NUMERIC cast read it: refused when it isn't a number */
function numeric(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  if (typeof v === 'boolean' || (typeof v === 'string' && v.trim() === '') || !Number.isFinite(n)) {
    throw new RpcError(`invalid input syntax for type numeric: "${String(v)}"`, 400, '22P02');
  }
  return n;
}

/** The business has a paid (active, unexpired) TrackOja plan */
async function hasActivePlan(a: Access, orgId: string): Promise<boolean> {
  return Boolean(await one(a.db, `SELECT 1 AS ok FROM organization_products op JOIN platform_products pp ON pp.id = op.product_id
    WHERE op.org_id = ? AND pp.key = 'trackoja' AND op.status = 'active' AND (op.expires_at IS NULL OR op.expires_at > ?)`, [orgId, nowIso()]));
}

interface PosItem { productId: string | null; quantity: number | null; discount: number }

/**
 * create_pending_pos_sale: the basket saved as a sale waiting for its POS
 * payment. No stock moves and no payment is recorded until the terminal
 * confirms (settle_pos_payment_attempt). The same checkout key gives back the
 * same sale, as long as the basket is the same.
 *
 * This is not create_sale: that call completes the sale, takes the stock and
 * records the payments in one go, and prices packs, cartons, variants and
 * wholesale lines, none of which a pending POS sale does (Postgres kept them
 * apart too). It shares the sale number counter, the sale read-back and the
 * read-only support guard with the selling code.
 */
export async function createPendingPosSale(a: Access, args: Args, retried = false): Promise<Row> {
  const uid = a.userId;
  const storeId = str(args, 'p_store_id');
  if (!uid || !(await a.can(storeId, 'sales:create'))) throw fail('Permission denied: sales:create required');
  const store = storeId!;
  const checkoutKey = str(args, 'p_checkout_key');
  if (!checkoutKey) throw fail('Checkout key is required');
  const rawItems = json<unknown>(args, 'p_items', null);
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 100) throw fail('A checkout needs 1 to 100 items');
  const field = (item: unknown, key: string) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const v = (item as Row)[key];
    return v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v);
  };
  // COUNT(DISTINCT productId) skipped lines with no product, so those fail here too
  const ids = new Set(rawItems.map((i) => field(i, 'productId')).filter((x) => x != null));
  if (ids.size !== rawItems.length) throw fail('A checkout cannot repeat the same product');
  const discountTotal = args.p_discount_total === undefined ? 0 : num(args, 'p_discount_total');
  if (discountTotal == null || discountTotal < 0) throw fail('Discount cannot be negative');
  const orderType = args.p_order_type === undefined ? 'standard' : str(args, 'p_order_type');
  if (!orderType || !ORDER_TYPES.includes(orderType)) throw fail('Invalid order type');
  const customerId = str(args, 'p_customer_id');
  const tableRaw = str(args, 'p_table_number');
  const table = orderType === 'dine_in' && tableRaw != null && tableRaw.trim() !== '' ? tableRaw.trim().slice(0, 80) : null;

  const st = await one<{ id: string; org_id: string; status: string; currency: string }>(a.db, 'SELECT id, org_id, status, currency FROM stores WHERE id = ?', [store]);
  if (!st || st.status !== 'active' || st.currency !== 'NGN') throw fail('This business cannot accept NGN POS payments');
  if (!(await hasActivePlan(a, st.org_id))) throw fail('An active TrackOja subscription is required for POS checkout');

  // the line-by-line reading, as the Postgres loop cast each field
  const items: PosItem[] = rawItems.map((i) => ({ productId: field(i, 'productId'), quantity: numeric(field(i, 'quantity')), discount: numeric(field(i, 'discountAmount')) ?? 0 }));

  const existing = await one<Row>(a.db, 'SELECT * FROM sales WHERE store_id = ? AND checkout_key = ?', [store, checkoutKey], 'sales');
  if (existing) {
    if (existing.created_by !== uid) throw fail('Checkout key belongs to another user');
    const lines = await all<{ product_id: string; quantity: number; discount_amount: number }>(a.db, 'SELECT product_id, quantity, discount_amount FROM sale_items WHERE sale_id = ?', [existing.id]);
    const itemDiscounts = items.reduce((s, i) => s + i.discount, 0);
    const same = existing.status === 'pending_payment'
      && (existing.customer_id ?? null) === customerId
      && (existing.order_type ?? null) === orderType
      && (existing.table_number ?? null) === table
      && sameNum(Number(existing.discount_total), discountTotal + itemDiscounts)
      && lines.length === items.length
      && items.every((i) => lines.some((l) => l.product_id === i.productId && sameNum(Number(l.quantity), i.quantity) && sameNum(Number(l.discount_amount), i.discount)));
    if (!same) throw fail('Checkout key belongs to a different pending basket');
    return existing;
  }

  const settings = await one<{ require_customer_for_sale: number | null; allow_negative_stock: number | null }>(a.db,
    'SELECT require_customer_for_sale, allow_negative_stock FROM store_settings WHERE store_id = ?', [store]);
  if (settings?.require_customer_for_sale && !customerId) throw fail('A customer is required for this sale');
  let customer: { name: string | null; phone: string | null } | null = null;
  if (customerId) {
    customer = await one(a.db, 'SELECT name, phone FROM customers WHERE id = ? AND store_id = ? AND is_active = 1', [customerId, store]);
    if (!customer) throw fail('Customer not found in this store');
  }

  const saleId = uuid();
  const tx = new Tx(a.db, uid);
  // the next sale number for the store, taken inside the batch so it stays unique (as create_sale does)
  tx.sql('INSERT INTO store_sale_counters (store_id, last_number) VALUES (?, 1) ON CONFLICT (store_id) DO UPDATE SET last_number = last_number + 1', store);
  tx.sql(`INSERT INTO sales (id, store_id, sale_number, status, checkout_key, customer_id, customer_name, customer_phone, order_type, table_number, created_by)
    SELECT ?, ?, CAST(last_number AS TEXT), 'pending_payment', ?, ?, ?, ?, ?, ?, ? FROM store_sale_counters WHERE store_id = ?`,
  saleId, store, checkoutKey, customerId, customer?.name ?? null, customer?.phone ?? null, orderType, table, uid, store);

  let subtotal = 0, itemDiscounts = 0, taxTotal = 0;
  for (const item of items) {
    if (item.productId == null || item.quantity == null) throw fail('Each item needs a product and quantity');
    if (item.quantity <= 0 || item.discount < 0) throw fail('Invalid item quantity or discount');
    const p = await one<{ id: string; name: string; sku: string | null; selling_price: number; tax_rate: number | null; track_inventory: number; stock_qty: number }>(a.db,
      "SELECT id, name, sku, selling_price, tax_rate, track_inventory, stock_qty FROM products WHERE id = ? AND store_id = ? AND status = 'active'", [item.productId, store]);
    if (!p) throw fail('An item is unavailable in this store');
    if (p.track_inventory && Number(p.stock_qty) < item.quantity && !settings?.allow_negative_stock) throw fail(`Insufficient stock for ${p.name}`);
    const lineSubtotal = money(item.quantity * Number(p.selling_price));
    if (item.discount > lineSubtotal) throw fail('Item discount exceeds its price');
    const rate = Number(p.tax_rate ?? 0);
    const tax = money(((lineSubtotal - item.discount) * rate) / 100);
    tx.insert('sale_items', {
      sale_id: saleId, product_id: p.id, product_name: p.name, sku: p.sku, quantity: item.quantity, unit_price: Number(p.selling_price),
      tax_rate: rate, tax_amount: tax, discount_amount: item.discount, line_total: money(lineSubtotal - item.discount + tax),
    });
    subtotal += lineSubtotal;
    itemDiscounts += item.discount;
    taxTotal += tax;
  }
  if (discountTotal > money(subtotal - itemDiscounts)) throw fail('Discount exceeds the sale subtotal');
  const total = money(subtotal - itemDiscounts - discountTotal + taxTotal);
  if (total <= 0) throw fail('Sale total must be greater than zero');
  tx.update('sales', { subtotal: money(subtotal), discount_total: money(discountTotal + itemDiscounts), tax_total: money(taxTotal), total }, 'id = ?', saleId);

  try {
    await runGuarded(a, tx);
  } catch (err) {
    // two tabs sent the same checkout key at once: compare with the one that won
    if (!retried && err instanceof RpcError && err.code === '23505') return createPendingPosSale(a, args, true);
    throw err;
  }
  return (await readSale(a, saleId))!;
}

/**
 * create_pos_payment_attempt: a payment request for a pending sale on one of
 * the branch's Moniepoint terminals. The same request key (or any attempt
 * still open for the sale) gives back the same attempt.
 */
export async function createPosPaymentAttempt(a: Access, args: Args, retried = false): Promise<Row> {
  const uid = a.userId;
  const requestKey = str(args, 'p_request_key');
  if (!uid || !requestKey) throw fail('Authentication and request key required');
  const method = args.p_payment_method === undefined ? 'any' : str(args, 'p_payment_method');
  if (!method || !['card', 'transfer', 'any'].includes(method)) throw fail('Invalid POS payment method');
  const env = args.p_environment === undefined ? 'live' : str(args, 'p_environment');
  if (!env || !['sandbox', 'live'].includes(env)) throw fail('Invalid payment environment');
  const saleId = str(args, 'p_sale_id');
  const sale = saleId ? await one<{ id: string; store_id: string; created_by: string; status: string; total: number }>(a.db, 'SELECT id, store_id, created_by, status, total FROM sales WHERE id = ?', [saleId]) : null;
  if (!sale || !(await a.can(sale.store_id, 'sales:create'))) throw fail('Sale not found or permission denied');
  if (sale.created_by !== uid && !(await a.can(sale.store_id, 'sales:refund'))) throw fail('This pending sale belongs to another cashier');
  if (sale.status !== 'pending_payment' || !(Number(sale.total) > 0)) throw fail('Sale is not awaiting a POS payment');
  const open = await one<Row>(a.db, `SELECT * FROM merchant_payment_attempts WHERE sale_id = ? AND status IN (${ACTIVE_ATTEMPT.map(() => '?').join(', ')})`,
    [sale.id, ...ACTIVE_ATTEMPT], 'merchant_payment_attempts');
  if (open) return open;

  const st = (await one<{ org_id: string }>(a.db, 'SELECT org_id FROM stores WHERE id = ?', [sale.store_id]))!;
  const org = await one<{ is_sandbox: number | null }>(a.db, 'SELECT is_sandbox FROM organizations WHERE id = ?', [st.org_id]);
  if (!(await hasActivePlan(a, st.org_id))) throw fail('An active TrackOja subscription is required for POS checkout');
  // (p_environment = 'sandbox') IS DISTINCT FROM is_sandbox: a missing flag never matches
  if (org?.is_sandbox == null || (env === 'sandbox') !== Boolean(org.is_sandbox)) throw fail('Sandbox payments are restricted to sandbox businesses');
  const terminalId = str(args, 'p_terminal_id');
  const t = terminalId ? await one<{ id: string; store_id: string; type: string; provider: string | null; status: string; serial_number: string | null; register_id: string | null }>(a.db,
    'SELECT id, store_id, type, provider, status, serial_number, register_id FROM devices WHERE id = ?', [terminalId]) : null;
  if (!t || t.store_id !== sale.store_id || t.type !== 'payment_terminal' || t.provider !== 'moniepoint' || t.status !== 'active' || t.serial_number == null) {
    throw fail('Choose an active Moniepoint terminal in this branch');
  }
  const conn = await one<{ erp_enabled_confirmed_at: string | null }>(a.db, `SELECT erp_enabled_confirmed_at FROM merchant_provider_connections
    WHERE org_id = ? AND provider = 'moniepoint' AND environment = ? AND status IN ('configured', 'connected')`, [st.org_id, env]);
  if (!conn || conn.erp_enabled_confirmed_at == null) throw fail('Moniepoint POS needs a configured connection and ERP integration');
  if (!(await one(a.db, "SELECT 1 AS ok FROM merchant_payment_providers WHERE key = 'moniepoint' AND active = 1 AND supports_push = 1 AND supports_status = 1"))) {
    throw fail('Moniepoint POS is not available on this platform');
  }
  const byKey = await one<Row>(a.db, 'SELECT * FROM merchant_payment_attempts WHERE org_id = ? AND request_key = ?', [st.org_id, requestKey], 'merchant_payment_attempts');
  if (byKey) {
    if (byKey.sale_id !== sale.id) throw fail('Request key belongs to another sale');
    return byKey;
  }

  const id = uuid();
  const reference = `TRKOJA-${sale.id.replace(/-/g, '')}-${uuid().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  const tx = new Tx(a.db, uid);
  tx.insert('merchant_payment_attempts', {
    id, org_id: st.org_id, store_id: sale.store_id, sale_id: sale.id, terminal_id: t.id, terminal_serial: t.serial_number, register_id: t.register_id,
    provider: 'moniepoint', payment_method: method, expected_amount: Number(sale.total), currency: 'NGN', merchant_reference: reference,
    request_key: requestKey, environment: env, initiated_by: uid,
  });
  try {
    await tx.run();
  } catch (err) {
    // the same request (or another one for this sale) was saved at the same moment
    if (!retried && err instanceof RpcError && err.code === '23505') return createPosPaymentAttempt(a, args, true);
    throw err;
  }
  return (await readAttempt(a, id))!;
}

// ---------- server only (service role) ----------

/** claim_pos_payment_send: take a new attempt for sending, once; null when someone else did */
export async function claimPosPaymentSend(a: Access, args: Args): Promise<Row | null> {
  const amount = num(args, 'p_provider_amount');
  if (amount == null || amount <= 0) throw fail('Invalid provider amount');
  const tx = new Tx(a.db);
  tx.sql("UPDATE merchant_payment_attempts SET status = 'sending', provider_amount = ? WHERE id = ? AND status = 'created' RETURNING *", Math.trunc(amount), str(args, 'p_attempt_id'));
  return returned((await tx.run())[0], 'merchant_payment_attempts')[0] ?? null;
}

/** claim_pos_status_check: at most one status check every 5 seconds per attempt */
export async function claimPosStatusCheck(a: Access, args: Args): Promise<boolean> {
  const now = Date.now();
  const tx = new Tx(a.db);
  tx.sql(`UPDATE merchant_payment_attempts SET last_checked_at = ? WHERE id = ? AND status <> 'successful'
    AND (last_checked_at IS NULL OR last_checked_at < ?) RETURNING id`, nowIso(now), str(args, 'p_attempt_id'), nowIso(now - 5000));
  return ((await tx.run())[0]?.results ?? []).length > 0;
}

/** record_pos_send_result: what happened when the request went to the terminal */
export async function recordPosSendResult(a: Access, args: Args): Promise<Row | null> {
  const status = str(args, 'p_status');
  if (!status || !['pending', 'unresolved', 'failed'].includes(status)) throw fail('Invalid send result');
  const tx = new Tx(a.db);
  tx.sql(`UPDATE merchant_payment_attempts SET status = ?, sent_at = CASE WHEN ? = 'pending' THEN ? ELSE sent_at END, failure_code = ?
    WHERE id = ? AND status = 'sending' RETURNING *`, status, status, nowIso(), left(str(args, 'p_failure_code'), 80), str(args, 'p_attempt_id'));
  return returned((await tx.run())[0], 'merchant_payment_attempts')[0] ?? null;
}

/** An update that falls back to the attempt as it is when it changed nothing */
async function updateOrRead(a: Access, id: string | null, sql: string, ...params: unknown[]): Promise<Row | null> {
  const tx = new Tx(a.db);
  tx.sql(`${sql} RETURNING *`, ...params);
  return returned((await tx.run())[0], 'merchant_payment_attempts')[0] ?? (await readAttempt(a, id));
}

/** record_pos_status_unavailable: Moniepoint couldn't say; the attempt stays open as unresolved */
export async function recordPosStatusUnavailable(a: Access, args: Args): Promise<Row | null> {
  const id = str(args, 'p_attempt_id');
  return updateOrRead(a, id, "UPDATE merchant_payment_attempts SET status = 'unresolved', failure_code = 'STATUS_UNAVAILABLE' WHERE id = ? AND status IN ('sending', 'pending', 'unresolved')", id);
}

/** record_pos_reconciliation_error: settling failed outright; someone has to check it by hand */
export async function recordPosReconciliationError(a: Access, args: Args): Promise<Row | null> {
  const id = str(args, 'p_attempt_id');
  return updateOrRead(a, id, "UPDATE merchant_payment_attempts SET status = 'reconciliation_required', failure_code = 'SETTLEMENT_RPC_FAILED' WHERE id = ? AND status <> 'successful'", id);
}

/**
 * settle_pos_payment_attempt: Moniepoint's status for an attempt. Anything
 * that doesn't match what was sent goes to reconciliation; an approved
 * payment completes the sale (stock, lots, payment, loyalty, journal) in one
 * batch. If that batch fails the customer may already have paid, so the
 * attempt is kept for review with an audit row instead of an error.
 */
export async function settlePosPaymentAttempt(a: Access, args: Args): Promise<Row> {
  const id = str(args, 'p_attempt_id');
  const attempt = await readAttempt(a, id);
  if (!attempt) throw fail('Payment attempt not found');
  if (attempt.status === 'successful') return attempt;
  const attemptId = String(attempt.id);
  const processing = str(args, 'p_processing_status');
  const actual = num(args, 'p_actual_amount');
  const requestAmount = num(args, 'p_request_amount');
  const providerRef = str(args, 'p_provider_reference');
  const approved = args.p_approved == null ? null : args.p_approved === true || args.p_approved === 'true';
  const now = nowIso();

  // What Moniepoint said is kept whatever happens next
  const providerUpdate = (tx: Tx) => tx.sql(`UPDATE merchant_payment_attempts SET last_checked_at = ?, provider_processing_status = substr(?, 1, 80), provider_response_code = substr(?, 1, 80),
      provider_reference = CASE WHEN ? = 'PROCESSED' AND NULLIF(?, '') IS NOT NULL THEN substr(?, 1, 160) ELSE provider_reference END,
      actual_amount = CASE WHEN ? = 'PROCESSED' AND ? > 0 AND provider_amount > 0 THEN ROUND(? * 1.0 * expected_amount / provider_amount, 2) ELSE actual_amount END
    WHERE id = ? AND status <> 'successful'`,
  now, processing, str(args, 'p_response_code'), processing, providerRef, providerRef, processing, actual, actual, attemptId);

  /** The provider update plus one status change, never over a settled attempt */
  const finish = async (set: string, ...params: unknown[]) => {
    const tx = new Tx(a.db);
    providerUpdate(tx);
    if (set) tx.sql(`UPDATE merchant_payment_attempts SET ${set} WHERE id = ? AND status <> 'successful'`, ...params, attemptId);
    await tx.run();
    return (await readAttempt(a, attemptId))!;
  };
  const review = (code: string) => finish("status = 'reconciliation_required', failure_code = ?", code);

  if (str(args, 'p_merchant_reference') !== attempt.merchant_reference || str(args, 'p_terminal_serial') !== attempt.terminal_serial
    || !sameNum(requestAmount, attempt.provider_amount == null ? null : Number(attempt.provider_amount))) {
    return review('PROVIDER_IDENTITY_MISMATCH');
  }
  if (processing === 'PENDING') {
    if (['created', 'sending', 'pending', 'unresolved'].includes(String(attempt.status))) {
      return finish("status = 'pending', failure_code = NULL");
    }
    return finish('');
  }
  if (processing === 'CANCELLED') {
    return (actual ?? 0) > 0
      ? finish("status = 'reconciliation_required', completed_at = NULL, failure_code = 'CANCELLED_WITH_AMOUNT'")
      : finish("status = 'cancelled', completed_at = ?, failure_code = 'PROVIDER_CANCELLED'", now);
  }
  if (processing !== 'PROCESSED' || approved == null) return finish("status = 'unresolved', failure_code = 'STATUS_NOT_DECISIVE'");
  if (!approved) return finish("status = 'failed', completed_at = ?, failure_code = 'PROVIDER_DECLINED'", now);
  if (!sameNum(actual, attempt.provider_amount == null ? null : Number(attempt.provider_amount)) || !providerRef) return review('AMOUNT_OR_REFERENCE_MISMATCH');

  const sale = (await one<Row>(a.db, 'SELECT * FROM sales WHERE id = ?', [attempt.sale_id]))!;
  const other = await one(a.db, `SELECT 1 AS ok FROM merchant_payment_attempts WHERE sale_id = ? AND id <> ?
    AND status IN ('sending', 'pending', 'unresolved', 'successful', 'reconciliation_required')`, [sale.id, attemptId]);
  if (sale.status !== 'pending_payment' || other) return review('SALE_HAS_ANOTHER_PAYMENT');
  const method = args.p_actual_payment_method === 'CARD_PURCHASE' ? 'card' : args.p_actual_payment_method === 'POS_TRANSFER' ? 'transfer' : null;
  if (!method) return review('UNKNOWN_PAYMENT_METHOD');

  try {
    const tx = new Tx(a.db);
    providerUpdate(tx);
    const saleId = String(sale.id);
    const storeId = String(sale.store_id);
    if (await one(a.db, `SELECT 1 AS ok FROM sale_items si LEFT JOIN products p ON p.id = si.product_id AND p.store_id = ?
      WHERE si.sale_id = ? AND p.id IS NULL`, [storeId, saleId])) throw fail('A sale item no longer has a matching product');
    const lines = await all<{ product_id: string; quantity: number; track_inventory: number }>(a.db, `SELECT si.product_id, si.quantity, p.track_inventory
      FROM sale_items si JOIN products p ON p.id = si.product_id WHERE si.sale_id = ? ORDER BY si.id`, [saleId]);
    for (const l of lines) {
      if (l.track_inventory) addMovement(tx, { storeId, productId: l.product_id, type: 'sale', quantity: -Number(l.quantity), sourceType: 'sale', sourceId: saleId, createdBy: String(sale.created_by) });
    }
    const lotLines = await all<LotLine>(a.db, `SELECT si.id, si.product_id, si.quantity, si.variant_id FROM sale_items si
      WHERE si.sale_id = ? AND si.lot_id IS NULL AND EXISTS (SELECT 1 FROM stock_lots sl WHERE sl.product_id = si.product_id)
      ORDER BY si.created_at, si.id`, [saleId]);
    await allocateLots(a, tx, saleId, lotLines, true, null);

    const paymentId = uuid();
    const expected = Number(attempt.expected_amount);
    tx.insert('sale_payments', {
      id: paymentId, sale_id: saleId, method, amount: expected, reference: providerRef, verification_status: 'verified',
      verified_by: null, verified_at: now, provider: 'moniepoint', merchant_attempt_id: attemptId,
    });

    let points = 0;
    const settings = await one<{ loyalty_enabled: number | null; loyalty_earn_rate: number | null }>(a.db, 'SELECT loyalty_enabled, loyalty_earn_rate FROM store_settings WHERE store_id = ?', [storeId]);
    if (sale.customer_id && settings?.loyalty_enabled && Number(settings.loyalty_earn_rate ?? 0) > 0) {
      points = Math.floor(Number(sale.total) * Number(settings.loyalty_earn_rate) + 1e-9);
      if (points > 0) {
        tx.sql(`INSERT INTO customer_loyalty_transactions (store_id, customer_id, type, points, points_before, points_after, source_type, source_id, created_by)
          SELECT ?, id, 'earn', ?, loyalty_points, loyalty_points + ?, 'sale', ?, ? FROM customers WHERE id = ?`, storeId, points, points, saleId, sale.created_by, sale.customer_id);
        tx.sql('UPDATE customers SET loyalty_points = loyalty_points + ? WHERE id = ?', points, sale.customer_id);
      }
    }
    tx.sql(`UPDATE sales SET status = 'completed', amount_paid = total, change_due = 0, loyalty_points_earned = ?,
      order_status = CASE WHEN order_type <> 'standard' THEN 'new' ELSE order_status END WHERE id = ? AND status = 'pending_payment'`, points, saleId);
    // another settle completed the sale between our read and this write
    tx.assertChanged(RACED);
    const clearing = method === 'card' ? 'card_clearing' : 'transfer_clearing';
    const taxTotal = Number(sale.tax_total ?? 0);
    if (expected > taxTotal) {
      tx.insert('merchant_journal_entries', { org_id: attempt.org_id, store_id: attempt.store_id, sale_id: saleId, attempt_id: attemptId, debit_account: clearing, credit_account: 'sales_revenue', amount: money(expected - taxTotal), currency: 'NGN' });
    }
    if (taxTotal > 0) {
      tx.insert('merchant_journal_entries', { org_id: attempt.org_id, store_id: attempt.store_id, sale_id: saleId, attempt_id: attemptId, debit_account: clearing, credit_account: 'tax_payable', amount: taxTotal, currency: 'NGN' });
    }
    tx.sql(`UPDATE merchant_payment_attempts SET status = 'successful', actual_amount = expected_amount, actual_payment_method = ?, provider_reference = substr(?, 1, 160),
      sale_payment_id = ?, completed_at = ?, failure_code = NULL WHERE id = ? AND status <> 'successful'`, method, providerRef, paymentId, now, attemptId);
    tx.assertChanged(RACED);
    await tx.run();
  } catch (err) {
    const latest = await readAttempt(a, attemptId);
    // another status check settled it while this one was working: nothing to review
    if (latest?.status === 'successful') return latest;
    // The provider may already have taken the customer's money. Keep the
    // failure for an authorised reviewer, without showing SQL to anyone.
    const tx = new Tx(a.db);
    providerUpdate(tx);
    tx.sql("UPDATE merchant_payment_attempts SET status = 'reconciliation_required', failure_code = 'FINALIZATION_FAILED' WHERE id = ? AND status <> 'successful'", attemptId);
    tx.insert('audit_logs', {
      actor_id: null, org_id: attempt.org_id, store_id: attempt.store_id, action: 'PAYMENT_RECONCILIATION_REQUIRED', resource_type: 'merchant_payment_attempt',
      resource_id: attemptId, details: { code: 'FINALIZATION_FAILED', sale_id: sale.id },
    });
    await tx.run();
  }
  return (await readAttempt(a, attemptId))!;
}

/**
 * abandon_payment_attempt (server only): a Paystack checkout that could not be
 * started. Gives back the transaction, or null when the reference is unknown.
 */
export async function abandonPaymentAttempt(a: Access, args: Args): Promise<Row | null> {
  const reference = str(args, 'p_reference');
  const tx = new Tx(a.db);
  tx.sql(`UPDATE subscription_transactions SET status = 'abandoned', failure_reason = COALESCE(NULLIF(trim(?), ''), 'Checkout could not be started'), updated_at = ?
    WHERE reference = ? AND status = 'pending' RETURNING *`, args.p_reason == null ? null : String(args.p_reason), nowIso(), reference);
  return returned((await tx.run())[0], 'subscription_transactions')[0]
    ?? (await one<Row>(a.db, 'SELECT * FROM subscription_transactions WHERE reference = ?', [reference], 'subscription_transactions'));
}
