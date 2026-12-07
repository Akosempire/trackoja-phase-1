// Expenses: create_expense, delete_expense, list_expenses, expense_summary.
// Dates are Lagos calendar days ("today" is the Lagos date, as current_date
// was in the Africa/Lagos database).
import type { RpcHandler } from '../../data/rpc';
import { Tx, all, fromDb, guardWrite, lagosDate, money, num, one, uuid, type Row } from '../kit';
import { clockMs, dateArg, fail, given, intArg, pgTrim, qty } from './common';

const PAYMENT_METHODS = ['cash', 'transfer', 'card', 'credit', 'other'];

export const createExpense: RpcHandler = async (a, args) => {
  const actor = a.userId;
  if (!actor) throw fail('Authentication required');
  const store = args.p_store_id == null ? null : String(args.p_store_id);
  if (!(await a.can(store, 'expense:create'))) throw fail('Permission denied: expense:create required');

  const description = args.p_description == null ? null : String(args.p_description);
  if (description == null || pgTrim(description).length === 0) throw fail('Describe what the expense was for');
  const amount = num(args, 'p_amount');
  if (amount == null || amount <= 0) throw fail('An expense amount must be greater than zero');
  const today = lagosDate(clockMs(a));
  const spent = dateArg(args.p_spent_on, 'p_spent_on') ?? today;
  // An expense dated in the future would land in a period that has not happened yet
  if (spent > today) throw fail('An expense cannot be dated in the future');
  const method = args.p_payment_method == null ? null : String(args.p_payment_method);
  if (method != null && !PAYMENT_METHODS.includes(method)) throw fail(`Unknown payment method: ${method}`);

  // A supplier from another store must never be attachable
  const supplier = args.p_supplier_id == null ? null : String(args.p_supplier_id);
  if (supplier != null && !(await one(a.db, 'SELECT 1 AS ok FROM suppliers WHERE id = ? AND store_id = ?', [supplier, store]))) {
    throw fail('That supplier belongs to a different store');
  }

  // p_category defaults to 'other'; blank or NULL also becomes 'other'
  const rawCategory = given(args, 'p_category') ? args.p_category : 'other';
  const category = rawCategory == null || pgTrim(String(rawCategory)) === '' ? 'other' : pgTrim(String(rawCategory));

  await guardWrite(a);
  const id = uuid();
  const row = {
    id, store_id: store, description: pgTrim(description), category, amount: money(amount), spent_on: spent, payment_method: method,
    supplier_id: supplier, reference: args.p_reference == null ? null : String(args.p_reference), notes: args.p_notes == null ? null : String(args.p_notes), recorded_by: actor,
  };
  const tx = new Tx(a.db, actor);
  tx.insert('expenses', row);
  tx.insert('audit_logs', {
    actor_id: actor, store_id: store, action: 'EXPENSE_RECORDED', resource_type: 'expense', resource_id: id, status: 'success',
    details: { amount: row.amount, category, spent_on: spent },
  });
  await tx.run();
  return fromDb('expenses', (await one<Row>(a.db, 'SELECT * FROM expenses WHERE id = ?', [id]))!);
};

export const deleteExpense: RpcHandler = async (a, args) => {
  const id = args.p_expense_id == null ? null : String(args.p_expense_id);
  const existing = id == null ? null : await one<Row>(a.db, 'SELECT * FROM expenses WHERE id = ?', [id]);
  if (!existing) throw fail('Expense not found');
  if (!(await a.can(String(existing.store_id), 'expense:delete'))) throw fail('Permission denied: expense:delete required');

  await guardWrite(a);
  const tx = new Tx(a.db, a.userId);
  tx.sql('DELETE FROM expenses WHERE id = ?', id);
  // Recorded after the row is gone, so the audit trail outlives it
  tx.insert('audit_logs', {
    actor_id: a.userId, store_id: existing.store_id, action: 'EXPENSE_DELETED', resource_type: 'expense', resource_id: id, status: 'success',
    details: { amount: Number(existing.amount), description: existing.description, spent_on: existing.spent_on },
  });
  await tx.run();
  return null;
};

/** The shared period filter: NULL from/to means open-ended */
function period(args: Record<string, unknown>): { sql: string; params: unknown[] } {
  const from = dateArg(args.p_from, 'p_from');
  const to = dateArg(args.p_to, 'p_to');
  return { sql: '(? IS NULL OR e.spent_on >= ?) AND (? IS NULL OR e.spent_on <= ?)', params: [from, from, to, to] };
}

export const listExpenses: RpcHandler = async (a, args) => {
  const store = args.p_store_id == null ? null : String(args.p_store_id);
  if (!(await a.can(store, 'expense:view'))) throw fail('Permission denied: expense:view required');
  const p = period(args);
  const category = args.p_category == null ? null : String(args.p_category);
  const limit = intArg(args, 'p_limit') ?? 100;
  const rows = await all<Row>(a.db, `SELECT e.id, e.description, e.category, e.amount, e.currency, e.spent_on, e.payment_method, e.supplier_id,
      s.name AS supplier_name, e.reference, u.email AS recorded_by_email, e.created_at
    FROM expenses e LEFT JOIN suppliers s ON s.id = e.supplier_id LEFT JOIN users u ON u.id = e.recorded_by
    WHERE e.store_id = ? AND ${p.sql} AND (? IS NULL OR e.category = ?)
    ORDER BY e.spent_on DESC, e.created_at DESC LIMIT ?`, [store, ...p.params, category, category, limit]);
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
};

export const expenseSummary: RpcHandler = async (a, args) => {
  const store = args.p_store_id == null ? null : String(args.p_store_id);
  if (!(await a.can(store, 'expense:view'))) throw fail('Permission denied: expense:view required');
  const p = period(args);
  const rows = await all<{ category: string; total: number; entry_count: number }>(a.db, `SELECT e.category, SUM(e.amount) AS total, COUNT(*) AS entry_count
    FROM expenses e WHERE e.store_id = ? AND ${p.sql}
    GROUP BY e.category ORDER BY SUM(e.amount) DESC`, [store, ...p.params]);
  const grand = rows.reduce((sum, r) => sum + Number(r.total), 0);
  return rows.map((r) => ({
    category: r.category,
    total: qty(Number(r.total)),
    entry_count: Number(r.entry_count),
    // share of the period's spending, one decimal place (round(x * 100, 1))
    share: grand > 0 ? Math.round((Number(r.total) / grand) * 1000 + Number.EPSILON) / 10 : 0,
  }));
};
