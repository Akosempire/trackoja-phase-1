// Scheduled jobs that ran in Postgres (pg_cron) before the move to D1.
//
//   purge_due_businesses: a business whose owner deleted it is kept for 30
//   days, then removed for good. Its name and who asked go to business_deletions.
//   Rewritten from public.purge_due_businesses(); service role only.
import type { D1Database } from '../db';
import type { RpcHandler } from '../data/rpc';
import { type Access, all, nowIso } from './kit';

/** The tables a business's stores own, children before parents */
const STORE_TABLES = ['refunds', 'inventory_movements', 'stock_lots', 'product_variants', 'purchases', 'products', 'product_categories',
  'expenses', 'customers', 'suppliers', 'devices', 'tailoring_jobs', 'material_quotes'];

export async function purgeDueBusinesses(db: D1Database, now = Date.now()): Promise<number> {
  const due = await all<{ id: string; name: string; deletion_requested_by: string | null; deletion_requested_at: string | null }>(db,
    'SELECT id, name, deletion_requested_by, deletion_requested_at FROM organizations WHERE deletion_due_at IS NOT NULL AND deletion_due_at <= ? ORDER BY deletion_due_at LIMIT 50',
    [nowIso(now)]);
  let n = 0;
  for (const o of due) {
    const stores = '(SELECT id FROM stores WHERE org_id = ?)';
    const salesOf = `(SELECT id FROM sales WHERE store_id IN ${stores})`;
    try {
      // one batch: all of it goes, or none of it
      await db.batch([
        db.prepare('INSERT INTO business_deletions (org_id, name, requested_by, requested_at) VALUES (?, ?, ?, ?) ON CONFLICT (org_id) DO NOTHING')
          .bind(o.id, o.name, o.deletion_requested_by, o.deletion_requested_at),
        db.prepare(`DELETE FROM merchant_payment_attempts WHERE org_id = ? OR store_id IN ${stores}`).bind(o.id, o.id),
        db.prepare(`DELETE FROM sale_payments WHERE sale_id IN ${salesOf}`).bind(o.id),
        db.prepare(`DELETE FROM sale_items WHERE sale_id IN ${salesOf}`).bind(o.id),
        ...['refunds'].map((t) => db.prepare(`DELETE FROM ${t} WHERE store_id IN ${stores}`).bind(o.id)),
        db.prepare(`DELETE FROM sales WHERE store_id IN ${stores}`).bind(o.id),
        ...STORE_TABLES.filter((t) => t !== 'refunds').map((t) => db.prepare(`DELETE FROM ${t} WHERE store_id IN ${stores}`).bind(o.id)),
        db.prepare(`UPDATE users SET current_org_id = NULL, current_store_id = NULL WHERE current_org_id = ? OR current_store_id IN ${stores}`).bind(o.id, o.id),
        db.prepare('DELETE FROM organizations WHERE id = ?').bind(o.id),
      ]);
      n++;
    } catch (err) {
      console.warn(`business ${o.id} was not purged: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return n;
}

export const serviceRpcs: Record<string, RpcHandler> = {
  purge_due_businesses: (a: Access) => purgeDueBusinesses(a.db, a.nowMs()),
};
