// Stock counts, rewritten from set_stock_count_line, apply_stock_count,
// cancel_stock_count and get_stock_count_costs.
import { Access, Tx, all, money, nowIso, num, one, str, type Args, type Row } from '../kit';
import { clean, fail, moveStock, runGuarded } from './common';

interface Count { id: string; store_id: string; status: string }

/** The count, when the user may adjust stock in its store; 'Stock count not found' otherwise */
async function loadCount(a: Access, args: Args): Promise<Count> {
  const id = str(args, 'p_count_id');
  const count = id ? await one<Count>(a.db, 'SELECT id, store_id, status FROM stock_counts WHERE id = ?', [id]) : null;
  if (!count || !(await a.can(count.store_id, 'inventory:adjust'))) throw fail('Stock count not found');
  return count;
}

export async function setStockCountLine(a: Access, args: Args): Promise<null> {
  const count = await loadCount(a, args);
  if (count.status !== 'open') throw fail('This stock count is finished');
  const counted = num(args, 'p_counted');
  if (counted != null && counted < 0) throw fail('A count cannot be negative');
  const tx = new Tx(a.db, a.userId);
  // still open when written (someone may have applied it meanwhile)
  tx.assert('This stock count is finished', "EXISTS (SELECT 1 FROM stock_counts WHERE id = ? AND status = 'open')", count.id);
  tx.sql('UPDATE stock_count_lines SET counted_qty = ?, counted_at = ? WHERE count_id = ? AND product_id = ?',
    counted, counted == null ? null : nowIso(), count.id, str(args, 'p_product_id'));
  tx.assertChanged('That product is not part of this count');
  await tx.run();
  return null;
}

/**
 * Moves each counted product by counted minus expected (so sales made while
 * counting are kept), marks the count applied and logs it.
 */
export async function applyStockCount(a: Access, args: Args): Promise<{ changed: number; value_change: number }> {
  const count = await loadCount(a, args);
  if (count.status !== 'open') throw fail('This stock count is finished');
  const actor = a.userId!;
  const lines = await all<{ product_id: string; expected_qty: number; counted_qty: number; unit_cost: number }>(a.db,
    `SELECT l.product_id, l.expected_qty, l.counted_qty, l.unit_cost FROM stock_count_lines l JOIN products p ON p.id = l.product_id
     WHERE l.count_id = ? AND l.counted_qty IS NOT NULL AND l.counted_qty <> l.expected_qty`, [count.id]);
  const tx = new Tx(a.db, actor);
  // first, so a second apply at the same moment stops before moving any stock
  tx.sql("UPDATE stock_counts SET status = 'applied', finished_by = ?, finished_at = ? WHERE id = ? AND status = 'open'", actor, nowIso(), count.id);
  tx.assertChanged('This stock count is finished');
  // the lines read above are still the lines at write time (a count typed in
  // at that moment would otherwise be missed)
  tx.assert('The count changed while it was being applied. Try again.',
    `(SELECT COUNT(*) FROM stock_count_lines WHERE count_id = ? AND counted_qty IS NOT NULL AND counted_qty <> expected_qty) = ?
     AND NOT EXISTS (SELECT 1 FROM json_each(?) j LEFT JOIN stock_count_lines l ON l.count_id = ? AND l.product_id = json_extract(j.value, '$[0]')
       WHERE l.counted_qty IS NOT json_extract(j.value, '$[1]'))`,
    count.id, lines.length, JSON.stringify(lines.map((l) => [l.product_id, Number(l.counted_qty)])), count.id);
  let value = 0;
  for (const l of lines) {
    const diff = clean(Number(l.counted_qty) - Number(l.expected_qty));
    moveStock(tx, { storeId: count.store_id, productId: l.product_id, type: 'adjustment', quantity: diff, reason: 'Stock count', sourceType: 'stock_count', sourceId: count.id, createdBy: actor });
    value = clean(value + money(diff * Number(l.unit_cost)));
  }
  tx.insert('audit_logs', {
    actor_id: actor, store_id: count.store_id, action: 'STOCK_COUNT_APPLIED', resource_type: 'stock_count', resource_id: count.id, status: 'success',
    details: { products_changed: lines.length, value_change: value },
  });
  // Postgres only blocked a support session's writes to products and the
  // ledger; a count with nothing to change just closes, as it did there
  if (lines.length) await runGuarded(a, tx); else await tx.run();
  return { changed: lines.length, value_change: value };
}

export async function cancelStockCount(a: Access, args: Args): Promise<null> {
  const count = await loadCount(a, args);
  const tx = new Tx(a.db, a.userId);
  tx.sql("UPDATE stock_counts SET status = 'cancelled', finished_by = ?, finished_at = ? WHERE id = ? AND status = 'open'", a.userId, nowIso(), count.id);
  await tx.run();
  return null;
}

/** Unit costs on a count, for people with cost:view; an empty list for everyone else */
export async function getStockCountCosts(a: Access, args: Args): Promise<Row[]> {
  const id = str(args, 'p_count_id');
  const count = id ? await one<{ store_id: string }>(a.db, 'SELECT store_id FROM stock_counts WHERE id = ?', [id]) : null;
  if (!count || !(await a.can(count.store_id, 'cost:view'))) return [];
  return all(a.db, 'SELECT product_id, unit_cost FROM stock_count_lines WHERE count_id = ?', [id]);
}
