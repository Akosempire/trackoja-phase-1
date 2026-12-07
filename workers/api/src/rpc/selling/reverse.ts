// Voids and refunds, with or without a manager's PIN, rewritten from
// void_sale, process_refund, void_sale_with_pin, process_refund_with_pin,
// _void_as and _refund_as.
import { Access, Tx, json, num, nowIso, one, str, uuid, type Args, type Row } from '../kit';
import { ApprovedAccess, addMovement, fail, isActiveMember, memberHasPermission, personName, pinMatch, pinWrong, recordApproval, requireAuth, runGuarded } from './common';
import { readSale } from './sale';

interface Sale { id: string; store_id: string; status: string; refunded_amount: number; total: number; customer_id: string | null; loyalty_points_earned: number; sale_number: string }

/** void_sale's checks and writes, added to `tx` (acting as `a.userId`) */
async function planVoid(a: Access, tx: Tx, saleId: string | null, reason: string | null): Promise<Sale> {
  const uid = requireAuth(a);
  const sale = saleId ? await one<Sale>(a.db, 'SELECT * FROM sales WHERE id = ?', [saleId]) : null;
  if (!sale) throw fail('Sale not found');
  if (!(await a.can(sale.store_id, 'sales:void'))) throw fail('Permission denied: sales:void required');
  if (sale.status !== 'completed') throw fail('Only completed sales can be voided');
  if (Number(sale.refunded_amount) > 0) throw fail('Cannot void a sale that has refunds; process or reverse the remaining balance first');
  if (reason == null || reason.trim().length === 0) throw fail('A reason is required to void a sale');

  // marked voided first, so a second void at the same moment changes nothing
  tx.update('sales', { status: 'voided', voided_at: nowIso(), voided_by: uid, void_reason: reason }, "id = ? AND status = 'completed' AND refunded_amount = 0", sale.id);
  tx.assertChanged('Only completed sales can be voided');

  // every tracked line goes back to stock (variants: the variant_stock_on_void trigger)
  const lines = (await a.db.prepare(`SELECT si.product_id, si.quantity FROM sale_items si JOIN products p ON p.id = si.product_id
    WHERE si.sale_id = ? AND si.product_id IS NOT NULL AND p.track_inventory = 1 ORDER BY si.created_at, si.id`).bind(sale.id).all<{ product_id: string; quantity: number }>()).results;
  for (const l of lines) addMovement(tx, { storeId: sale.store_id, productId: l.product_id, type: 'return', quantity: Number(l.quantity), reason, sourceType: 'sale_void', sourceId: sale.id, createdBy: uid });

  // credit given and loyalty points earned are taken back
  if (sale.customer_id) {
    const credit = Number((await one<{ s: number }>(a.db, "SELECT COALESCE(SUM(amount), 0) AS s FROM sale_payments WHERE sale_id = ? AND method = 'credit'", [sale.id]))?.s ?? 0);
    const earned = Number(sale.loyalty_points_earned ?? 0);
    if (credit > 0 || earned > 0) {
      if (credit > 0) {
        tx.sql(`INSERT INTO customer_credit_transactions (store_id, customer_id, type, amount, balance_before, balance_after, source_type, source_id, created_by)
          SELECT ?, id, 'sale_void', ?, balance, balance - ?, 'sale_void', ?, ? FROM customers WHERE id = ?`, sale.store_id, -credit, credit, sale.id, uid, sale.customer_id);
      }
      if (earned > 0) {
        tx.sql(`INSERT INTO customer_loyalty_transactions (store_id, customer_id, type, points, points_before, points_after, source_type, source_id, created_by)
          SELECT ?, id, 'void', MAX(0, loyalty_points - ?) - loyalty_points, loyalty_points, MAX(0, loyalty_points - ?), 'sale_void', ?, ? FROM customers WHERE id = ?`,
        sale.store_id, earned, earned, sale.id, uid, sale.customer_id);
      }
      tx.sql('UPDATE customers SET balance = balance - ?, loyalty_points = MAX(0, loyalty_points - ?) WHERE id = ?', credit, earned, sale.customer_id);
    }
  }
  return sale;
}

interface RefundItem { saleItemId?: unknown; quantity?: unknown }

/** process_refund's checks and writes, added to `tx`; returns the new refund's id */
async function planRefund(a: Access, tx: Tx, args: Args): Promise<{ id: string; sale: Sale }> {
  const uid = requireAuth(a);
  const saleId = str(args, 'p_sale_id');
  const sale = saleId ? await one<Sale>(a.db, 'SELECT * FROM sales WHERE id = ?', [saleId]) : null;
  if (!sale) throw fail('Sale not found');
  if (!(await a.can(sale.store_id, 'sales:refund'))) throw fail('Permission denied: sales:refund required');
  if (sale.status !== 'completed') throw fail('Only completed sales can be refunded');
  const amount = num(args, 'p_amount');
  if (amount == null || amount <= 0) throw fail('Refund amount must be greater than zero');
  const reason = str(args, 'p_reason');
  if (reason == null || reason.trim().length === 0) throw fail('A reason is required to process a refund');
  const method = str(args, 'p_method');
  if (!method || !['cash', 'card', 'transfer', 'other', 'credit'].includes(method)) throw fail('Invalid refund method');
  const overMsg = 'Refund amount exceeds the remaining refundable balance';
  if (amount > Number(sale.total) - Number(sale.refunded_amount) + 1e-9) throw fail(overMsg);

  const items = json<RefundItem[] | null>(args, 'p_items', null);
  if (items != null) {
    // jsonb_array_elements refused anything but a list
    if (!Array.isArray(items)) throw fail(`cannot extract elements from ${typeof items === 'object' ? 'an object' : 'a scalar'}`);
    const returned = new Map<string, number>();
    for (const raw of items) {
      const item: RefundItem = raw && typeof raw === 'object' ? raw : {};
      const qty = item.quantity == null || item.quantity === '' ? null : Number(item.quantity);
      if (qty == null || Number.isNaN(qty) || qty <= 0) throw fail('Refund item quantity must be greater than zero');
      const line = await one<{ id: string; product_id: string | null; product_name: string; quantity: number; refunded_quantity: number }>(a.db,
        'SELECT id, product_id, product_name, quantity, refunded_quantity FROM sale_items WHERE id = ? AND sale_id = ?', [String(item.saleItemId ?? ''), sale.id]);
      if (!line) throw fail('Sale item not found on this sale');
      const already = Number(line.refunded_quantity) + (returned.get(line.id) ?? 0);
      const msg = `Refund quantity exceeds the remaining returnable quantity for ${line.product_name}`;
      if (qty > Number(line.quantity) - already + 1e-9) throw fail(msg);
      returned.set(line.id, (returned.get(line.id) ?? 0) + qty);
      // variants get their stock back through the variant_stock_on_refund trigger
      tx.sql('UPDATE sale_items SET refunded_quantity = refunded_quantity + ? WHERE id = ?', qty, line.id);
      tx.assert(msg, '(SELECT refunded_quantity <= quantity FROM sale_items WHERE id = ?)', line.id);
      if (line.product_id && (await one(a.db, 'SELECT 1 AS ok FROM products WHERE id = ? AND track_inventory = 1', [line.product_id]))) {
        addMovement(tx, { storeId: sale.store_id, productId: line.product_id, type: 'return', quantity: qty, reason, sourceType: 'sale_refund', sourceId: sale.id, createdBy: uid });
      }
    }
  }

  // refund to a credit account lowers what the customer owes; a share of the
  // loyalty points the sale earned goes back
  if (sale.customer_id) {
    if (method === 'credit') {
      tx.sql(`INSERT INTO customer_credit_transactions (store_id, customer_id, type, amount, balance_before, balance_after, source_type, source_id, notes, created_by)
        SELECT ?, id, 'sale_void', ?, balance, balance - ?, 'sale_refund', ?, ?, ? FROM customers WHERE id = ?`, sale.store_id, -amount, amount, sale.id, reason, uid, sale.customer_id);
      tx.sql('UPDATE customers SET balance = balance - ? WHERE id = ?', amount, sale.customer_id);
    }
    const earned = Number(sale.loyalty_points_earned ?? 0);
    if (earned > 0 && Number(sale.total) > 0) {
      const share = Math.floor((earned * amount) / Number(sale.total) + 1e-9);
      if (share > 0) {
        tx.sql(`INSERT INTO customer_loyalty_transactions (store_id, customer_id, type, points, points_before, points_after, source_type, source_id, notes, created_by)
          SELECT ?, id, 'void', -MIN(loyalty_points, ?), loyalty_points, loyalty_points - MIN(loyalty_points, ?), 'sale_refund', ?, ?, ? FROM customers WHERE id = ? AND MIN(loyalty_points, ?) > 0`,
        sale.store_id, share, share, sale.id, reason, uid, sale.customer_id, share);
        tx.sql('UPDATE customers SET loyalty_points = loyalty_points - MIN(loyalty_points, ?) WHERE id = ?', share, sale.customer_id);
      }
    }
  }

  const id = uuid();
  tx.insert('refunds', { id, store_id: sale.store_id, sale_id: sale.id, amount, reason, method, items: items ?? null, created_by: uid });
  tx.sql('UPDATE sales SET refunded_amount = refunded_amount + ? WHERE id = ?', amount, sale.id);
  // re-checked as written: another refund at the same moment can't take it past the total
  tx.assert(overMsg, "(SELECT status = 'completed' AND refunded_amount <= total + 0.000001 FROM sales WHERE id = ?)", sale.id);
  return { id, sale };
}

const readRefund = (a: Access, id: string) => one<Row>(a.db, 'SELECT * FROM refunds WHERE id = ?', [id], 'refunds');

export async function voidSale(a: Access, args: Args): Promise<Row> {
  const tx = new Tx(a.db, a.userId);
  const sale = await planVoid(a, tx, str(args, 'p_sale_id'), str(args, 'p_reason'));
  await runGuarded(a, tx);
  return (await readSale(a, sale.id))!;
}

export async function processRefund(a: Access, args: Args): Promise<Row> {
  const tx = new Tx(a.db, a.userId);
  const { id } = await planRefund(a, tx, args);
  await runGuarded(a, tx);
  return (await readRefund(a, id))!;
}

/**
 * _run_as_manager: whose PIN it is, and that they may do `permission`
 * themselves. null (after counting the wrong PIN) when nobody's.
 */
async function managerByPin(a: Access, storeId: string, pin: unknown, permission: string) {
  const m = await pinMatch(a, storeId, pin);
  if (!m) return null;
  if (!(await memberHasPermission(a, m.userId, storeId, permission))) throw fail('That PIN belongs to someone who cannot approve this');
  return m;
}

/** The batch for an approved action: it runs as the manager with their own role */
function managerTx(a: Access, mgr: string) {
  return { as: new ApprovedAccess(a.db, mgr), tx: new Tx(a.db, mgr).ctx('approved_as', mgr) };
}

export async function voidSaleWithPin(a: Access, args: Args): Promise<Row> {
  const saleId = str(args, 'p_sale_id');
  const reason = str(args, 'p_reason');
  const store = saleId ? (await one<{ store_id: string }>(a.db, 'SELECT store_id FROM sales WHERE id = ?', [saleId]))?.store_id ?? null : null;
  if (!store || !(await isActiveMember(a, store, a.userId))) throw fail('Sale not found');
  const m = await managerByPin(a, store, args.p_pin, 'sales:void');
  if (!m) return { ok: false, error: await pinWrong(a, store) };
  const { as, tx } = managerTx(a, m.userId);
  m.onSuccess(tx);
  await recordApproval(a, tx, store, 'void', m.userId, { sale_id: saleId, reason }, saleId);
  const sale = await planVoid(as, tx, saleId, reason);
  tx.sql('UPDATE sales SET approved_by = ? WHERE id = ?', m.userId, sale.id);
  await runGuarded(a, tx);
  return { ok: true, approved_by: await personName(a, m.userId), sale_id: sale.id };
}

export async function processRefundWithPin(a: Access, args: Args): Promise<Row> {
  const saleId = str(args, 'p_sale_id');
  const store = saleId ? (await one<{ store_id: string }>(a.db, 'SELECT store_id FROM sales WHERE id = ?', [saleId]))?.store_id ?? null : null;
  if (!store || !(await isActiveMember(a, store, a.userId))) throw fail('Sale not found');
  const m = await managerByPin(a, store, args.p_pin, 'sales:refund');
  if (!m) return { ok: false, error: await pinWrong(a, store) };
  const { as, tx } = managerTx(a, m.userId);
  m.onSuccess(tx);
  await recordApproval(a, tx, store, 'refund', m.userId, { sale_id: saleId, amount: args.p_amount == null ? null : Number(args.p_amount), reason: str(args, 'p_reason') }, saleId);
  const { id } = await planRefund(as, tx, args);
  tx.sql('UPDATE refunds SET approved_by = ? WHERE id = ?', m.userId, id);
  await runGuarded(a, tx);
  return { ok: true, approved_by: await personName(a, m.userId), refund_id: id };
}
