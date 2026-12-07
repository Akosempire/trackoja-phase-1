// Branch transfers, rewritten from receive_stock_transfer and
// cancel_stock_transfer. (Sending a transfer is send_stock_transfer, not part
// of this module.)
import { Access, Tx, all, json, nowIso, one, str, uuid, type Args, type Row } from '../kit';
import { fail, moveStock, runGuarded } from './common';

interface Transfer { id: string; from_store_id: string; to_store_id: string; status: string }
interface Line { id: string; from_product_id: string | null; product_name: string; sku: string; unit: string; unit_cost: number; quantity_sent: number }

async function loadTransfer(a: Access, args: Args): Promise<Transfer | null> {
  const id = str(args, 'p_transfer_id');
  return id ? one<Transfer>(a.db, 'SELECT id, from_store_id, to_store_id, status FROM stock_transfers WHERE id = ?', [id]) : null;
}

/**
 * Takes in a transfer at the receiving branch: each line arrives in the
 * product with the same SKU there, or a new product made from the sender's.
 * A line left out of p_lines arrives in full.
 */
export async function receiveStockTransfer(a: Access, args: Args): Promise<Row> {
  const t = await loadTransfer(a, args);
  if (!t || !a.userId || !(await a.can(t.to_store_id, 'inventory:adjust'))) throw fail('Transfer not found');
  if (t.status !== 'in_transit') throw fail(`This transfer was already ${t.status.replace(/_/g, ' ')}`);
  const actor = a.userId;
  const fromName = (await one<{ name: string }>(a.db, 'SELECT name FROM stores WHERE id = ?', [t.from_store_id]))?.name ?? null;
  const sent = json<Array<Record<string, unknown>>>(args, 'p_lines', []);
  const given = Array.isArray(sent) ? sent : [];
  const lines = await all<Line>(a.db, 'SELECT * FROM stock_transfer_lines WHERE transfer_id = ? ORDER BY product_name', [t.id]);

  const tx = new Tx(a.db, actor);
  // first, so a second receive or a cancel at the same moment stops here
  tx.sql("UPDATE stock_transfers SET status = 'received', received_by = ?, received_at = ? WHERE id = ? AND status = 'in_transit'", actor, nowIso(), t.id);
  tx.sql("INSERT INTO _assert (msg) SELECT 'This transfer was already ' || replace(status, '_', ' ') FROM stock_transfers WHERE id = ? AND changes() = 0", t.id);
  const madeBySku = new Map<string, string>();
  // a support session may only close a transfer that moves no stock and makes
  // no product (Postgres blocked writes to products and the ledger, not transfers)
  let touchesStock = false;
  for (const line of lines) {
    const match = given.find((x) => x && String(x.lineId) === line.id);
    const raw = match?.quantityReceived;
    const got = raw == null || raw === '' ? Number(line.quantity_sent) : Number(raw);
    if (!Number.isFinite(got)) throw fail('invalid input syntax for type numeric');
    if (got < 0) throw fail('A received quantity cannot be negative');
    if (got > Number(line.quantity_sent)) throw fail(`You cannot receive more ${line.product_name} than was sent`);

    // the same product in this branch (by SKU), or a new one from the sender's
    let dest = madeBySku.get(line.sku) ?? (await one<{ id: string }>(a.db, 'SELECT id FROM products WHERE store_id = ? AND sku = ?', [t.to_store_id, line.sku]))?.id;
    if (!dest) {
      dest = uuid();
      madeBySku.set(line.sku, dest);
      touchesStock = true;
      const src = line.from_product_id ? await one<Row>(a.db, 'SELECT * FROM products WHERE id = ?', [line.from_product_id]) : null;
      tx.insert('products', {
        id: dest, store_id: t.to_store_id, name: line.product_name, sku: line.sku, barcode: src?.barcode ?? null, description: src?.description ?? null,
        unit: line.unit, cost_price: line.unit_cost, selling_price: src?.selling_price ?? 0, tax_rate: src?.tax_rate ?? 0, track_inventory: true, stock_qty: 0,
        reorder_level: src?.reorder_level ?? 0, image_url: src?.image_url ?? null, status: 'active', created_by: actor,
      });
    }
    if (got > 0) {
      touchesStock = true;
      moveStock(tx, { storeId: t.to_store_id, productId: dest, type: 'transfer_in', quantity: got, reason: `From ${fromName ?? 'another branch'}`, sourceType: 'stock_transfer', sourceId: t.id, createdBy: actor });
    }
    tx.sql('UPDATE stock_transfer_lines SET quantity_received = ?, to_product_id = ? WHERE id = ?', got, dest, line.id);
  }
  tx.insert('audit_logs', {
    actor_id: actor, store_id: t.to_store_id, action: 'STOCK_TRANSFER_RECEIVED', resource_type: 'stock_transfer', resource_id: t.id, status: 'success',
    details: { from_store_id: t.from_store_id },
  });
  if (touchesStock) await runGuarded(a, tx); else await tx.run();
  return (await one<Row>(a.db, 'SELECT * FROM stock_transfers WHERE id = ?', [t.id], 'stock_transfers'))!;
}

/** Calls back a transfer still on the way: the sending branch gets its stock back */
export async function cancelStockTransfer(a: Access, args: Args): Promise<Row> {
  const t = await loadTransfer(a, args);
  if (!t || !a.userId || !(await a.can(t.from_store_id, 'inventory:adjust'))) throw fail('Transfer not found');
  if (t.status !== 'in_transit') throw fail('Only a transfer that is still on the way can be cancelled');
  const actor = a.userId;
  const lines = await all<Line>(a.db, 'SELECT * FROM stock_transfer_lines WHERE transfer_id = ?', [t.id]);
  const tx = new Tx(a.db, actor);
  tx.sql("UPDATE stock_transfers SET status = 'cancelled', received_by = ?, received_at = ? WHERE id = ? AND status = 'in_transit'", actor, nowIso(), t.id);
  tx.assertChanged('Only a transfer that is still on the way can be cancelled');
  let moved = false;
  for (const line of lines) {
    if (!line.from_product_id) continue;
    moved = true;
    moveStock(tx, { storeId: t.from_store_id, productId: line.from_product_id, type: 'transfer_in', quantity: Number(line.quantity_sent), reason: 'Transfer cancelled', sourceType: 'stock_transfer', sourceId: t.id, createdBy: actor });
  }
  // as in Postgres, a support session is only stopped when stock would move
  if (moved) await runGuarded(a, tx); else await tx.run();
  return (await one<Row>(a.db, 'SELECT * FROM stock_transfers WHERE id = ?', [t.id], 'stock_transfers'))!;
}
