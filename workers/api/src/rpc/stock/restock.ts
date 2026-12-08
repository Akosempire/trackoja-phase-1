// Restock on D1, rewritten from the Postgres functions in
// 20261030002001_restock_counts_transfers.sql (and update_supplier from
// 20260926000082): suppliers with balances, deliveries (receive_purchase,
// history, detail), starting a stock count, branch transfers and low stock.
import { Access, Tx, all, lagosDate, money, num, one, str, uuid, type Args, type Row } from '../kit';
import { clean, fail, moveStock, pgTrim, requireAuth, runGuarded } from './common';
import { addLot } from './lots';

const trimOrNull = (v: unknown) => (v == null ? null : pgTrim(String(v)) || null);
const jsonArg = (v: unknown): unknown => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v);

// ---------- suppliers ----------

/** list_supplier_balances: money columns only for purchase:view */
export async function listSupplierBalances(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'supplier:view'))) throw fail('Permission denied: supplier:view required');
  const money = await a.can(storeId, 'purchase:view');
  const includeInactive = args.p_include_inactive === true || args.p_include_inactive === 'true';
  const rows = await all<Row>(a.db, `SELECT s.id, s.name, s.contact_name, s.phone, s.email, s.address, s.payment_terms, s.notes, s.status,
      COUNT(p.id) AS purchase_count, COALESCE(SUM(p.total), 0) AS purchased_total, COALESCE(SUM(p.amount_paid), 0) AS paid_total,
      COALESCE(SUM(p.total - p.amount_paid), 0) AS owed, MAX(p.purchased_on) AS last_purchase_on
    FROM suppliers s LEFT JOIN purchases p ON p.supplier_id = s.id AND p.store_id = s.store_id
    WHERE s.store_id = ? AND (? OR s.status = 'active')
    GROUP BY s.id ORDER BY s.name`, [storeId, includeInactive ? 1 : 0]);
  return rows.map((r) => ({
    ...r, purchase_count: Number(r.purchase_count ?? 0),
    purchased_total: money ? clean(Number(r.purchased_total)) : null,
    paid_total: money ? clean(Number(r.paid_total)) : null,
    owed: money ? clean(Number(r.owed)) : null,
  }));
}

/** update_supplier: a field left null keeps its value */
export async function updateSupplier(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const id = str(args, 'p_supplier_id');
  const existing = id ? await one<{ id: string; store_id: string }>(a.db, 'SELECT id, store_id FROM suppliers WHERE id = ?', [id]) : null;
  if (!existing) throw fail('Supplier not found');
  if (!(await a.can(existing.store_id, 'supplier:update'))) throw fail('Permission denied: supplier:update required');
  const status = str(args, 'p_status');
  if (status != null && !['active', 'inactive'].includes(status)) throw fail(`Invalid supplier status: ${status}`);
  const name = args.p_name == null ? null : pgTrim(String(args.p_name));
  if (name && await one(a.db, 'SELECT 1 AS ok FROM suppliers WHERE store_id = ? AND lower(name) = lower(?) AND id <> ?', [existing.store_id, name, existing.id])) {
    throw fail(`You already have a supplier called ${name}`);
  }
  const keep = (v: unknown) => (v == null ? null : String(v));
  const tx = new Tx(a.db, actor);
  tx.sql(`UPDATE suppliers SET name = COALESCE(NULLIF(?, ''), name), contact_name = COALESCE(?, contact_name), phone = COALESCE(?, phone),
      email = COALESCE(?, email), address = COALESCE(?, address), payment_terms = COALESCE(?, payment_terms),
      status = COALESCE(?, status), notes = COALESCE(?, notes), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
  name, keep(args.p_contact_name), keep(args.p_phone), keep(args.p_email), keep(args.p_address), keep(args.p_payment_terms), status, keep(args.p_notes), existing.id);
  tx.insert('audit_logs', { actor_id: actor, store_id: existing.store_id, action: 'SUPPLIER_UPDATED', resource_type: 'supplier', resource_id: existing.id, status: 'success', details: { name } });
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM suppliers WHERE id = ?', [existing.id], 'suppliers'))!;
}

// ---------- deliveries ----------

interface ItemIn { productId: string; quantity: number; unitCost: number; lotType: string | null; identifier: string | null; expiryDate: string | null; unit: string | null }

/** weighted_cost: the new average cost from what was on hand before this line arrives */
export function weightedCost(onHand: number | null, oldCost: number | null, qty: number, unitCost: number): number {
  const have = Math.max(Number(onHand ?? 0), 0);
  if (have + qty <= 0) return money(unitCost);
  return money((have * Number(oldCost ?? 0) + qty * unitCost) / (have + qty));
}

/** receive_purchase: a delivery, its stock (plain or in batches), what was paid and the expense */
export async function receivePurchase(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'purchase:create'))) throw fail('Permission denied: purchase:create required');
  if (!(await a.can(storeId, 'inventory:adjust'))) throw fail('Permission denied: inventory:adjust required to receive stock');
  const today = lagosDate();
  const date = str(args, 'p_purchased_on')?.slice(0, 10) ?? today;
  if (date > today) throw fail('A purchase cannot be dated in the future');
  const raw = jsonArg(args.p_items);
  if (!Array.isArray(raw) || raw.length === 0) throw fail('Add at least one product');
  if (raw.length > 300) throw fail('A delivery can have at most 300 lines');
  const supplierId = str(args, 'p_supplier_id');
  if (supplierId && !(await one(a.db, 'SELECT 1 AS ok FROM suppliers WHERE id = ? AND store_id = ?', [supplierId, storeId]))) {
    throw fail('That supplier belongs to a different store');
  }
  const method = str(args, 'p_payment_method');
  if (method != null && !['cash', 'transfer', 'card', 'credit', 'other'].includes(method)) throw fail('Unknown payment method');

  const items: ItemIn[] = raw.map((r: Record<string, unknown>) => ({
    productId: String(r.productId ?? ''), quantity: Number(r.quantity), unitCost: r.unitCost == null ? 0 : Number(r.unitCost),
    lotType: trimOrNull(r.lotType), identifier: trimOrNull(r.identifier), expiryDate: trimOrNull(r.expiryDate)?.slice(0, 10) ?? null, unit: trimOrNull(r.unit),
  }));
  const ids = [...new Set(items.map((i) => i.productId))];
  const products = new Map((await all<{ id: string; name: string; unit: string | null; stock_qty: number; cost_price: number; track_inventory: number }>(a.db,
    `SELECT id, name, unit, stock_qty, cost_price, track_inventory FROM products WHERE store_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [storeId, ...ids])).map((p) => [p.id, p]));
  let total = 0;
  for (const i of items) {
    if (!products.has(i.productId)) throw fail('A product on this delivery is not in this store');
    if (!Number.isFinite(i.quantity) || i.quantity <= 0) throw fail('Every line needs a quantity above zero');
    if (!Number.isFinite(i.unitCost) || i.unitCost < 0) throw fail('A cost cannot be negative');
    if (i.lotType && i.lotType !== 'bulk') {
      if (!['batch', 'roll', 'serial'].includes(i.lotType)) throw fail(`Unknown stock type: ${i.lotType}`);
      if ((i.lotType === 'batch' || i.lotType === 'roll') && !i.identifier) throw fail(`A ${i.lotType} needs an identifier (batch number or roll number)`);
      if (i.lotType === 'serial' && !i.identifier) throw fail('A serialized unit needs a serial number or IMEI');
      if (i.lotType === 'serial' && i.quantity !== 1) throw fail(`A serialized unit is received one at a time (got ${i.quantity})`);
    }
    total = clean(total + money(i.quantity * i.unitCost));
  }
  const paidArg = num(args, 'p_amount_paid');
  const paid = Math.min(Math.max(paidArg ?? (method === 'credit' ? 0 : total), 0), total);
  if (total > 0 && !(await a.can(storeId, 'expense:create'))) throw fail('Permission denied: expense:create required');

  const id = uuid();
  const reference = trimOrNull(args.p_reference);
  const label = `Delivery ${reference ?? id.slice(0, 8).toUpperCase()}`;
  const tx = new Tx(a.db, actor);
  tx.insert('purchases', {
    id, store_id: storeId, supplier_id: supplierId, reference, purchased_on: date, total, payment_method: method,
    notes: trimOrNull(args.p_notes), recorded_by: actor, amount_paid: paid,
  });
  // cost and stock move line by line; a product on two lines averages twice, as in Postgres
  const onHand = new Map([...products.values()].map((p) => [p.id, { qty: Number(p.stock_qty), cost: Number(p.cost_price) }]));
  for (const i of items) {
    const p = products.get(i.productId)!;
    const now = onHand.get(p.id)!;
    const cost = weightedCost(now.qty, now.cost, i.quantity, i.unitCost);
    tx.sql('UPDATE products SET cost_price = ? WHERE id = ?', cost, p.id);
    let lotId: string | null = null;
    let unit = i.unit ?? p.unit;
    if (i.lotType && i.lotType !== 'bulk') {
      unit = i.unit || pgTrim(p.unit ?? '') || 'piece';
      lotId = addLot(tx, {
        storeId: storeId!, productId: p.id, lotType: i.lotType, identifier: i.identifier, unit, quantity: i.quantity, actor,
        costPerUnit: i.unitCost, expiryDate: i.expiryDate, supplierId, notes: label,
      });
    } else if (p.track_inventory) {
      moveStock(tx, { storeId: storeId!, productId: p.id, type: 'replenishment', quantity: i.quantity, reason: label, sourceType: 'purchase', sourceId: id, createdBy: actor });
    }
    onHand.set(p.id, { qty: now.qty + i.quantity, cost });
    tx.insert('purchase_items', {
      purchase_id: id, product_id: p.id, description: p.name, quantity: i.quantity, unit_cost: i.unitCost, line_total: money(i.quantity * i.unitCost),
      lot_id: lotId, lot_identifier: i.identifier, unit_of_measure: unit,
    });
  }
  if (paid > 0) {
    tx.insert('supplier_payments', {
      store_id: storeId, supplier_id: supplierId, purchase_id: id, amount: paid, paid_on: date,
      payment_method: method && ['cash', 'transfer', 'card'].includes(method) ? method : 'other', reference, notes: 'Paid on delivery', recorded_by: actor,
    });
  }
  if (total > 0) {
    const expenseId = uuid();
    tx.insert('expenses', {
      id: expenseId, store_id: storeId, description: label, category: 'stock', amount: total, spent_on: date, payment_method: method,
      supplier_id: supplierId, reference, notes: `Received against purchase ${id.slice(0, 8)}`, recorded_by: actor,
    });
    tx.insert('audit_logs', { actor_id: actor, store_id: storeId, action: 'EXPENSE_RECORDED', resource_type: 'expense', resource_id: expenseId, status: 'success', details: { amount: total, category: 'stock', spent_on: date } });
    tx.sql('UPDATE purchases SET expense_id = ? WHERE id = ?', expenseId, id);
  }
  tx.insert('audit_logs', {
    actor_id: actor, store_id: storeId, action: 'PURCHASE_RECEIVED', resource_type: 'purchase', resource_id: id, status: 'success',
    details: { total, paid, supplier_id: supplierId, lines: items.length },
  });
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM purchases WHERE id = ?', [id], 'purchases'))!;
}

/** list_purchase_history */
export async function listPurchaseHistory(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'purchase:view'))) throw fail('Permission denied: purchase:view required');
  const supplierId = str(args, 'p_supplier_id');
  const limit = Math.min(Math.trunc(num(args, 'p_limit') ?? 100), 500);
  const rows = await all<Row>(a.db, `SELECT p.id, p.reference, p.purchased_on, p.total, p.amount_paid, p.total - p.amount_paid AS owed, p.supplier_id, s.name AS supplier_name,
      (SELECT COUNT(*) FROM purchase_items pi WHERE pi.purchase_id = p.id) AS line_count,
      NULLIF(trim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '') AS recorded_by_name, p.created_at
    FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN users u ON u.id = p.recorded_by
    WHERE p.store_id = ? AND (? IS NULL OR p.supplier_id = ?)
    ORDER BY p.purchased_on DESC, p.created_at DESC LIMIT ?`, [storeId, supplierId, supplierId, limit]);
  return rows.map((r) => ({ ...r, total: Number(r.total), amount_paid: Number(r.amount_paid), owed: clean(Number(r.owed)), line_count: Number(r.line_count) }));
}

/** get_purchase_detail */
export async function getPurchaseDetail(a: Access, args: Args): Promise<Row> {
  const id = str(args, 'p_purchase_id');
  const p = id ? await one<Row>(a.db, 'SELECT * FROM purchases WHERE id = ?', [id], 'purchases') : null;
  if (!p || !(await a.can(String(p.store_id), 'purchase:view'))) throw fail('Purchase not found');
  const supplier = p.supplier_id ? await one<{ name: string }>(a.db, 'SELECT name FROM suppliers WHERE id = ?', [p.supplier_id]) : null;
  const items = await all<Row>(a.db, `SELECT pi.id, pi.product_id, COALESCE(pr.name, pi.description) AS name, pr.sku, pi.quantity, pi.unit_cost, pi.line_total,
      pi.lot_identifier, pi.unit_of_measure AS unit
    FROM purchase_items pi LEFT JOIN products pr ON pr.id = pi.product_id WHERE pi.purchase_id = ? ORDER BY pi.created_at, pi.id`, [p.id]);
  const payments = await all<Row>(a.db, `SELECT id, amount, paid_on, payment_method AS method, reference, notes FROM supplier_payments
    WHERE purchase_id = ? ORDER BY paid_on, created_at`, [p.id]);
  return {
    purchase: { ...p, owed: clean(Number(p.total) - Number(p.amount_paid)), supplier_name: supplier?.name ?? null },
    items: items.map((i) => ({ ...i, quantity: Number(i.quantity), unit_cost: Number(i.unit_cost), line_total: Number(i.line_total) })),
    payments: payments.map((x) => ({ ...x, amount: Number(x.amount) })),
  };
}

// ---------- stock counts ----------

/** start_stock_count: one open count per branch; batch-tracked products are counted lot by lot elsewhere */
export async function startStockCount(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'inventory:adjust'))) throw fail('Permission denied: inventory:adjust required');
  const open = 'A stock count is already open in this branch. Finish or cancel it first.';
  if (await one(a.db, "SELECT 1 AS ok FROM stock_counts WHERE store_id = ? AND status = 'open'", [storeId])) throw fail(open);
  const categoryId = str(args, 'p_category_id');
  let label = 'All products';
  if (categoryId) {
    const c = await one<{ name: string }>(a.db, 'SELECT name FROM product_categories WHERE id = ? AND store_id = ?', [categoryId, storeId]);
    if (!c) throw fail('Category not found in this store');
    label = c.name;
  }
  const id = uuid();
  const tx = new Tx(a.db, actor);
  tx.assert(open, "NOT EXISTS (SELECT 1 FROM stock_counts WHERE store_id = ? AND status = 'open')", storeId);
  tx.insert('stock_counts', { id, store_id: storeId, category_id: categoryId, scope_label: label, started_by: actor });
  tx.sql(`INSERT INTO stock_count_lines (count_id, product_id, expected_qty, unit_cost)
    SELECT ?, p.id, p.stock_qty, p.cost_price FROM products p
    WHERE p.store_id = ? AND p.status = 'active' AND p.track_inventory = 1 AND (? IS NULL OR p.category_id = ?)
      AND NOT EXISTS (SELECT 1 FROM stock_lots l WHERE l.product_id = p.id)`, id, storeId, categoryId, categoryId);
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM stock_counts WHERE id = ?', [id], 'stock_counts'))!;
}

// ---------- branch transfers ----------

/** list_transfer_branches: other active branches of the same business */
export async function listTransferBranches(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'inventory:adjust'))) throw fail('Permission denied: inventory:adjust required');
  return all<Row>(a.db, `SELECT s.id, s.name FROM stores s
    WHERE s.org_id = (SELECT x.org_id FROM stores x WHERE x.id = ?) AND s.id <> ? AND s.status = 'active' ORDER BY s.name`, [storeId, storeId]);
}

/** send_stock_transfer: stock leaves this branch now and arrives when the other branch receives it */
export async function sendStockTransfer(a: Access, args: Args): Promise<Row> {
  const actor = requireAuth(a);
  const from = str(args, 'p_from_store_id');
  if (!(await a.can(from, 'inventory:adjust'))) throw fail('Permission denied: inventory:adjust required');
  const to = str(args, 'p_to_store_id');
  const fromStore = await one<{ org_id: string }>(a.db, 'SELECT org_id FROM stores WHERE id = ?', [from]);
  const toStore = to && fromStore ? await one<{ name: string }>(a.db, "SELECT name FROM stores WHERE id = ? AND org_id = ? AND status = 'active' AND id <> ?", [to, fromStore.org_id, from]) : null;
  if (!toStore) throw fail('Choose another branch of this business');
  const raw = jsonArg(args.p_lines);
  if (!Array.isArray(raw) || raw.length === 0) throw fail('Add at least one product');
  if (raw.length > 300) throw fail('A transfer can have at most 300 lines');
  const lines = raw.map((r: Record<string, unknown>) => ({ productId: String(r.productId ?? ''), quantity: Number(r.quantity) }));
  const ids = [...new Set(lines.map((l) => l.productId))];
  const products = new Map((await all<{ id: string; name: string; sku: string; unit: string; cost_price: number; track_inventory: number; lots: number }>(a.db,
    `SELECT p.id, p.name, p.sku, p.unit, p.cost_price, p.track_inventory, (SELECT COUNT(*) FROM stock_lots l WHERE l.product_id = p.id) AS lots
     FROM products p WHERE p.store_id = ? AND p.id IN (${ids.map(() => '?').join(',')})`, [from, ...ids])).map((p) => [p.id, p]));

  const id = uuid();
  const tx = new Tx(a.db, actor);
  tx.insert('stock_transfers', { id, org_id: fromStore!.org_id, from_store_id: from, to_store_id: to, notes: trimOrNull(args.p_notes), sent_by: actor });
  for (const l of lines) {
    const p = products.get(l.productId);
    if (!p) throw fail('A product on this transfer is not in this branch');
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) throw fail('Every line needs a quantity above zero');
    if (!p.track_inventory) throw fail(`${p.name} does not track stock`);
    if (Number(p.lots) > 0) throw fail(`${p.name} is tracked by batch. Move batches from Stock & Batches.`);
    moveStock(tx, { storeId: from!, productId: p.id, type: 'transfer_out', quantity: -l.quantity, reason: `Sent to ${toStore.name}`, sourceType: 'stock_transfer', sourceId: id, createdBy: actor });
    tx.insert('stock_transfer_lines', { transfer_id: id, from_product_id: p.id, product_name: p.name, sku: p.sku, unit: p.unit, unit_cost: p.cost_price, quantity_sent: l.quantity });
  }
  tx.insert('audit_logs', { actor_id: actor, store_id: from, action: 'STOCK_TRANSFER_SENT', resource_type: 'stock_transfer', resource_id: id, status: 'success', details: { to_store_id: to, lines: lines.length } });
  await runGuarded(a, tx);
  return (await one<Row>(a.db, 'SELECT * FROM stock_transfers WHERE id = ?', [id], 'stock_transfers'))!;
}

/** list_stock_transfers: in and out of this branch, the ones on the way first */
export async function listStockTransfers(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'inventory:view'))) throw fail('Permission denied: inventory:view required');
  const rows = await all<Row>(a.db, `SELECT t.id, CASE WHEN t.from_store_id = ?1 THEN 'out' ELSE 'in' END AS direction, t.status,
      (SELECT s.name FROM stores s WHERE s.id = CASE WHEN t.from_store_id = ?1 THEN t.to_store_id ELSE t.from_store_id END) AS other_branch,
      COUNT(l.id) AS line_count, COALESCE(SUM(l.quantity_sent), 0) AS units_sent, SUM(l.quantity_received) AS units_received,
      COALESCE(SUM(round(l.quantity_sent * l.unit_cost, 2)), 0) AS value, t.notes, t.sent_at, t.received_at
    FROM stock_transfers t LEFT JOIN stock_transfer_lines l ON l.transfer_id = t.id
    WHERE t.from_store_id = ?1 OR t.to_store_id = ?1
    GROUP BY t.id ORDER BY (t.status = 'in_transit') DESC, t.sent_at DESC LIMIT 200`, [storeId]);
  return rows.map((r) => ({ ...r, line_count: Number(r.line_count), units_sent: Number(r.units_sent), units_received: r.units_received == null ? null : Number(r.units_received), value: Number(r.value) }));
}

/** get_stock_transfer */
export async function getStockTransfer(a: Access, args: Args): Promise<Row> {
  const id = str(args, 'p_transfer_id');
  const t = id ? await one<Row>(a.db, 'SELECT * FROM stock_transfers WHERE id = ?', [id], 'stock_transfers') : null;
  if (!t || !((await a.can(String(t.from_store_id), 'inventory:view')) || (await a.can(String(t.to_store_id), 'inventory:view')))) throw fail('Transfer not found');
  const names = new Map((await all<{ id: string; name: string }>(a.db, 'SELECT id, name FROM stores WHERE id IN (?, ?)', [t.from_store_id, t.to_store_id])).map((s) => [s.id, s.name]));
  const lines = await all<Row>(a.db, 'SELECT * FROM stock_transfer_lines WHERE transfer_id = ? ORDER BY product_name', [t.id], 'stock_transfer_lines');
  return { transfer: { ...t, from_name: names.get(String(t.from_store_id)) ?? null, to_name: names.get(String(t.to_store_id)) ?? null }, lines };
}

// ---------- low stock ----------

/** list_low_stock: at or below the reorder level, most urgent first, with the last delivery's supplier and cost */
export async function listLowStock(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'inventory:view'))) throw fail('Permission denied: inventory:view required');
  const rows = await all<Row>(a.db, `SELECT p.id AS product_id, p.name, p.sku, p.unit, p.stock_qty, p.reorder_level, p.cost_price,
      (SELECT pi.unit_cost FROM purchase_items pi JOIN purchases pu ON pu.id = pi.purchase_id WHERE pi.product_id = p.id ORDER BY pu.purchased_on DESC, pu.created_at DESC LIMIT 1) AS last_unit_cost,
      (SELECT pu.supplier_id FROM purchase_items pi JOIN purchases pu ON pu.id = pi.purchase_id WHERE pi.product_id = p.id ORDER BY pu.purchased_on DESC, pu.created_at DESC LIMIT 1) AS supplier_id,
      (SELECT pu.purchased_on FROM purchase_items pi JOIN purchases pu ON pu.id = pi.purchase_id WHERE pi.product_id = p.id ORDER BY pu.purchased_on DESC, pu.created_at DESC LIMIT 1) AS last_purchased_on
    FROM products p
    WHERE p.store_id = ? AND p.status = 'active' AND p.track_inventory = 1 AND p.reorder_level > 0 AND p.stock_qty <= p.reorder_level
    ORDER BY (p.stock_qty * 1.0 / p.reorder_level) ASC, p.name`, [storeId]);
  const supplierIds = [...new Set(rows.map((r) => r.supplier_id).filter((x): x is string => typeof x === 'string'))];
  const suppliers = supplierIds.length
    ? new Map((await all<{ id: string; name: string }>(a.db, `SELECT id, name FROM suppliers WHERE id IN (${supplierIds.map(() => '?').join(',')})`, supplierIds)).map((s) => [s.id, s.name]))
    : new Map<string, string>();
  return rows.map((r) => {
    const stock = Number(r.stock_qty); const reorder = Number(r.reorder_level);
    return {
      product_id: r.product_id, name: r.name, sku: r.sku, unit: r.unit, stock_qty: stock, reorder_level: reorder,
      suggested_qty: Math.max(Math.ceil(reorder * 2 - stock), 1),
      last_unit_cost: Number(r.last_unit_cost ?? r.cost_price ?? 0), supplier_id: r.supplier_id ?? null,
      supplier_name: r.supplier_id ? suppliers.get(String(r.supplier_id)) ?? null : null, last_purchased_on: r.last_purchased_on ?? null,
    };
  });
}
