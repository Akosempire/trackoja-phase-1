// Customer credit and loyalty: adjust_customer_credit, adjust_customer_loyalty,
// get_customer_balances_summary and log_credit_reminder. The audit rows for
// credit and loyalty changes come from the triggers in migrations/0120_tills.sql.
import { Access, Tx, guardWrite, money, num, one, str, type Args, type Row } from '../kit';
import { fail } from './session';

const readCustomer = (a: Access, id: string | null) =>
  id ? one<Row>(a.db, 'SELECT * FROM customers WHERE id = ?', [id], 'customers') : Promise.resolve(null);

function requireAuthenticated(a: Access): string {
  if (!a.userId) throw fail('Authentication required');
  return a.userId;
}

// ---------- adjust_customer_credit ----------
export async function adjustCustomerCredit(a: Access, args: Args): Promise<Row | null> {
  const uid = requireAuthenticated(a);
  const type = args.p_type;
  if (type !== 'payment' && type !== 'adjustment') throw fail('Invalid credit transaction type');
  const customerId = str(args, 'p_customer_id');
  const c = await readCustomer(a, customerId);
  if (!c) throw fail('Customer not found');
  if (!(await a.can(String(c.store_id), 'customer:manage_credit'))) throw fail('Permission denied: customer:manage_credit required');
  const amount = num(args, 'p_amount');
  let delta: number;
  if (type === 'payment') {
    if (amount == null || amount <= 0) throw fail('Payment amount must be greater than zero');
    delta = -money(amount);
  } else {
    if (amount == null || amount === 0) throw fail('Adjustment amount cannot be zero');
    delta = money(amount);
  }
  await guardWrite(a);
  const tx = new Tx(a.db, uid);
  // before and after come from the balance at write time, so two payments
  // recorded at once both count (Postgres locked the row instead)
  tx.sql(`INSERT INTO customer_credit_transactions (store_id, customer_id, type, amount, balance_before, balance_after, source_type, notes, created_by)
    SELECT store_id, id, ?, ?, balance, round(balance + ?, 2), 'manual', ?, ? FROM customers WHERE id = ?`, type, delta, delta, str(args, 'p_notes'), uid, customerId);
  // the customer may have been deleted since it was read
  tx.assertChanged('Customer not found');
  tx.sql('UPDATE customers SET balance = round(balance + ?, 2) WHERE id = ?', delta, customerId);
  await tx.run();
  return readCustomer(a, customerId);
}

// ---------- adjust_customer_loyalty ----------
export async function adjustCustomerLoyalty(a: Access, args: Args): Promise<Row | null> {
  const uid = requireAuthenticated(a);
  const type = args.p_type;
  if (type !== 'redeem' && type !== 'adjustment') throw fail('Invalid loyalty transaction type');
  const points = num(args, 'p_points');
  if (points != null && !Number.isInteger(points)) throw fail(`invalid input syntax for type integer: "${String(args.p_points)}"`);
  if (points == null || points === 0) throw fail('Points delta cannot be zero');
  if (type === 'redeem' && points > 0) throw fail('Redemptions must use a negative points delta');
  const customerId = str(args, 'p_customer_id');
  const c = await readCustomer(a, customerId);
  if (!c) throw fail('Customer not found');
  if (!(await a.can(String(c.store_id), 'customer:manage_credit'))) throw fail('Permission denied: customer:manage_credit required');
  if (Number(c.loyalty_points) + points < 0) throw fail('Insufficient loyalty points balance');
  await guardWrite(a);
  const tx = new Tx(a.db, uid);
  // checked again at write time, in case points were redeemed meanwhile
  tx.assert('Insufficient loyalty points balance', 'NOT EXISTS (SELECT 1 FROM customers WHERE id = ? AND loyalty_points + ? < 0)', customerId, points);
  tx.sql(`INSERT INTO customer_loyalty_transactions (store_id, customer_id, type, points, points_before, points_after, source_type, notes, created_by)
    SELECT store_id, id, ?, ?, loyalty_points, loyalty_points + ?, 'manual', ?, ? FROM customers WHERE id = ?`, type, points, points, str(args, 'p_notes'), uid, customerId);
  tx.assertChanged('Customer not found');
  tx.sql('UPDATE customers SET loyalty_points = loyalty_points + ? WHERE id = ?', points, customerId);
  await tx.run();
  return readCustomer(a, customerId);
}

// ---------- get_customer_balances_summary ----------
// Postgres returned a one-row table, so the app gets an array of one row.
export async function getCustomerBalancesSummary(a: Access, args: Args): Promise<Row[]> {
  requireAuthenticated(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'reports:view'))) throw fail('Permission denied: reports:view required');
  const r = await one<{ total_receivables: number; customers_with_balance: number; total_loyalty_points: number }>(a.db, `SELECT
      COALESCE(sum(balance), 0) AS total_receivables,
      count(CASE WHEN balance > 0 THEN 1 END) AS customers_with_balance,
      COALESCE(sum(loyalty_points), 0) AS total_loyalty_points
    FROM customers WHERE store_id = ? AND is_active = 1`, [storeId]);
  return [{
    total_receivables: money(Number(r?.total_receivables ?? 0)),
    customers_with_balance: Number(r?.customers_with_balance ?? 0),
    total_loyalty_points: Number(r?.total_loyalty_points ?? 0),
  }];
}

// ---------- log_credit_reminder ----------
export async function logCreditReminder(a: Access, args: Args): Promise<null> {
  const uid = requireAuthenticated(a);
  const c = await readCustomer(a, str(args, 'p_customer_id'));
  if (!c || !(await a.activeStoreIds()).includes(String(c.store_id))) throw fail('Customer not found');
  const channel = Array.from(args.p_channel == null ? 'whatsapp' : String(args.p_channel)).slice(0, 20).join('');
  await new Tx(a.db, uid).sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
    SELECT ?, org_id, ?, 'CREDIT_REMINDER_SENT', 'customer', ?, ?, json_object('channel', ?, 'balance', ?) FROM stores WHERE id = ?`,
  uid, c.store_id, c.id, c.name, channel, Number(c.balance), c.store_id).run();
  return null;
}
