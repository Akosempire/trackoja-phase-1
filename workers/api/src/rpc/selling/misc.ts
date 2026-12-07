// Smaller selling calls: payment checks, lists, the receipt's cashier name,
// pinned products and cost prices.
import { Access, Tx, all, num, nowIso, one, str, type Args, type Row } from '../kit';
import { fail, requireAuth, runGuarded } from './common';

export async function verifySalePayment(a: Access, args: Args): Promise<Row> {
  const uid = requireAuth(a);
  const status = str(args, 'p_status');
  if (status !== 'verified' && status !== 'rejected') throw fail('Invalid verification status');
  const paymentId = str(args, 'p_payment_id');
  const payment = paymentId ? await one<{ id: string; sale_id: string; verification_status: string }>(a.db, 'SELECT * FROM sale_payments WHERE id = ?', [paymentId]) : null;
  if (!payment) throw fail('Payment not found');
  const sale = await one<{ store_id: string }>(a.db, 'SELECT store_id FROM sales WHERE id = ?', [payment.sale_id]);
  if (!(await a.can(sale?.store_id, 'sales:refund'))) throw fail('Permission denied: sales:refund required');
  if (payment.verification_status !== 'pending') throw fail('Payment has already been verified');
  const tx = new Tx(a.db, uid);
  tx.sql("UPDATE sale_payments SET verification_status = ?, verified_by = ?, verified_at = ? WHERE id = ? AND verification_status = 'pending'", status, uid, nowIso(), payment.id);
  tx.assertChanged('Payment has already been verified');
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM sale_payments WHERE id = ?', [payment.id], 'sale_payments'))!;
}

export async function listPendingSalePayments(a: Access, args: Args): Promise<Row[]> {
  requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'sales:refund'))) throw fail('Permission denied: sales:refund required');
  return all(a.db, `SELECT sp.id, sp.sale_id, s.sale_number, sp.method, sp.amount, sp.reference, sp.created_at
    FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
    WHERE s.store_id = ? AND sp.verification_status = 'pending' ORDER BY sp.created_at DESC`, [storeId]);
}

export async function listRecentRefunds(a: Access, args: Args): Promise<Row[]> {
  requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'sales:refund'))) throw fail('Permission denied: sales:refund required');
  // left out: 50; sent as null: no limit (LIMIT NULL in Postgres); negative: refused as Postgres did
  const limit = args.p_limit === undefined ? 50 : num(args, 'p_limit');
  if (limit != null && limit < 0) throw fail('LIMIT must not be negative');
  return all(a.db, `SELECT r.id, r.sale_id, s.sale_number, r.amount, r.reason, r.method, u.email AS created_by_email, r.created_at
    FROM refunds r JOIN sales s ON s.id = r.sale_id LEFT JOIN users u ON u.id = r.created_by
    WHERE r.store_id = ? ORDER BY r.created_at DESC LIMIT ?`, [storeId, limit == null ? -1 : Math.round(limit)]);
}

/** The name printed on a receipt: who rang up the sale */
export async function saleCashierName(a: Access, args: Args): Promise<string> {
  const saleId = str(args, 'p_sale_id');
  const sale = saleId ? await one<{ store_id: string; created_by: string }>(a.db, 'SELECT store_id, created_by FROM sales WHERE id = ?', [saleId]) : null;
  if (!sale || !a.userId || !(await a.can(sale.store_id, 'sales:view'))) throw fail('Sale not found or permission denied');
  const u = await one<{ first_name: string | null; last_name: string | null }>(a.db, 'SELECT first_name, last_name FROM users WHERE id = ?', [sale.created_by]);
  const name = u ? [u.first_name, u.last_name].filter((x) => x != null).join(' ').trim() : '';
  return name || 'Staff member';
}

export async function setProductFavourite(a: Access, args: Args): Promise<boolean> {
  const productId = str(args, 'p_product_id');
  const store = productId ? (await one<{ store_id: string }>(a.db, 'SELECT store_id FROM products WHERE id = ?', [productId]))?.store_id : null;
  if (!store || !(await a.can(store, 'product:update'))) throw fail('Only an owner or manager can pin products');
  const favourite = args.p_favourite === true || args.p_favourite === 'true' || args.p_favourite === 1;
  const tx = new Tx(a.db, a.userId);
  tx.sql('UPDATE products SET is_favourite = ? WHERE id = ?', favourite ? 1 : 0, productId);
  await runGuarded(a, tx);
  return favourite;
}

/** Cost prices, for people with cost:view; an empty list for everyone else */
export async function getProductCosts(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'cost:view'))) return [];
  return all(a.db, 'SELECT id AS product_id, cost_price FROM products WHERE store_id = ?', [storeId]);
}
