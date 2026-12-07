// Suppliers and paying them, rewritten from create_supplier, list_suppliers
// and record_supplier_payment.
import { Access, Tx, all, lagosDate, money, num, one, str, uuid, type Args, type Row } from '../kit';
import { clean, fail, fmtMoney, pgTrim, requireAuth, runGuarded } from './common';

export async function createSupplier(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'supplier:create'))) throw fail('Permission denied: supplier:create required');
  const name = args.p_name == null ? '' : pgTrim(String(args.p_name));
  if (name.length === 0) throw fail('A supplier needs a name');
  const taken = `You already have a supplier called ${name}`;
  // case-insensitive, so a duplicate is reported clearly
  if (await one(a.db, 'SELECT 1 AS ok FROM suppliers WHERE store_id = ? AND lower(name) = lower(?)', [storeId, name])) throw fail(taken);
  const id = uuid();
  const tx = new Tx(a.db, actor);
  // checked again at write time, for two people adding the same supplier at once
  tx.assert(taken, 'NOT EXISTS (SELECT 1 FROM suppliers WHERE store_id = ? AND lower(name) = lower(?))', storeId, name);
  tx.insert('suppliers', {
    id, store_id: storeId, name, contact_name: args.p_contact_name ?? null, phone: args.p_phone ?? null, email: args.p_email ?? null,
    address: args.p_address ?? null, payment_terms: args.p_payment_terms ?? null, notes: args.p_notes ?? null, created_by: actor,
  });
  tx.insert('audit_logs', { actor_id: actor, store_id: storeId, action: 'SUPPLIER_ADDED', resource_type: 'supplier', resource_id: id, status: 'success', details: { name } });
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM suppliers WHERE id = ?', [id], 'suppliers'))!;
}

export async function listSuppliers(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'supplier:view'))) throw fail('Permission denied: supplier:view required');
  const includeInactive = args.p_include_inactive === true || args.p_include_inactive === 'true';
  const rows = await all<Row>(a.db, `SELECT s.id, s.name, s.contact_name, s.phone, s.email, s.address, s.payment_terms, s.status,
      COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.supplier_id = s.id), 0) AS expense_total, s.created_at
    FROM suppliers s WHERE s.store_id = ? AND (? OR s.status = 'active') ORDER BY s.name`, [storeId, includeInactive ? 1 : 0]);
  return rows.map((r) => ({ ...r, expense_total: clean(Number(r.expense_total)) }));
}

/**
 * Pays a supplier: the amount clears their unpaid deliveries oldest first (or
 * just the one delivery given). Returns what is still owed.
 */
export async function recordSupplierPayment(a: Access, args: Args): Promise<number> {
  const actor = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'purchase:create'))) throw fail('Permission denied: purchase:create required');
  const amount = num(args, 'p_amount') ?? 0;
  let left = money(amount);
  if (left <= 0) throw fail('Enter an amount above zero');
  const today = lagosDate();
  const paidOn = str(args, 'p_paid_on')?.slice(0, 10) ?? today;
  if (paidOn > today) throw fail('A payment cannot be dated in the future');
  const method = args.p_payment_method === undefined ? 'transfer' : str(args, 'p_payment_method');
  if (method != null && !['cash', 'transfer', 'card', 'other'].includes(method)) throw fail('Unknown payment method');
  const supplierId = str(args, 'p_supplier_id');
  if (!supplierId || !(await one(a.db, 'SELECT 1 AS ok FROM suppliers WHERE id = ? AND store_id = ?', [supplierId, storeId]))) throw fail('Supplier not found in this store');
  const purchaseId = str(args, 'p_purchase_id');

  const owedRow = await one<{ owed: number }>(a.db, `SELECT COALESCE(SUM(total - amount_paid), 0) AS owed FROM purchases
    WHERE store_id = ? AND supplier_id = ? AND (? IS NULL OR id = ?)`, [storeId, supplierId, purchaseId, purchaseId]);
  const owed = clean(Number(owedRow?.owed ?? 0));
  const tooMuch = `That is more than you owe (${fmtMoney(owed)})`;
  if (left > owed) throw fail(tooMuch);

  const due = await all<{ id: string; due: number }>(a.db, `SELECT id, total - amount_paid AS due FROM purchases
    WHERE store_id = ? AND supplier_id = ? AND total > amount_paid AND (? IS NULL OR id = ?) ORDER BY purchased_on, created_at`, [storeId, supplierId, purchaseId, purchaseId]);
  const reference = args.p_reference == null ? null : pgTrim(String(args.p_reference)) || null;
  const notes = args.p_notes == null ? null : pgTrim(String(args.p_notes)) || null;
  const tx = new Tx(a.db, actor);
  for (const p of due) {
    if (left <= 0) break;
    const part = clean(Math.min(left, Number(p.due)));
    // still owed at write time (another payment may have landed meanwhile)
    tx.assert(tooMuch, 'EXISTS (SELECT 1 FROM purchases WHERE id = ? AND total - amount_paid >= ? - 0.000001)', p.id, part);
    tx.sql('UPDATE purchases SET amount_paid = MIN(total, amount_paid + ?) WHERE id = ?', part, p.id);
    tx.insert('supplier_payments', { store_id: storeId, supplier_id: supplierId, purchase_id: p.id, amount: part, paid_on: paidOn, payment_method: method, reference, notes, recorded_by: actor });
    left = clean(left - part);
  }
  tx.insert('audit_logs', { actor_id: actor, store_id: storeId, action: 'SUPPLIER_PAID', resource_type: 'supplier', resource_id: supplierId, status: 'success', details: { amount } });
  await runGuarded(a, tx);
  return clean(owed - amount);
}
