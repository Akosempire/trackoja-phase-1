// The TrackOja side of the Usetally connection (docs/USETALLY_CONNECT.md),
// rewritten from Postgres. get_usetally_link_status is for the app; the rest
// are for the usetally-* server functions and the sync job (service role).
// Sales reach the outbox through the triggers in migrations/0150_devices.sql.
import { Access, RpcError, Tx, json, nowIso, num, one, all, str, type Args, type Row } from '../kit';
import { fail, left, returned } from './common';

/** get_usetally_link_status: the branch's link and outbox counts, never the key */
export async function getUsetallyLinkStatus(a: Access, args: Args): Promise<Row> {
  const store = str(args, 'p_store_id');
  if (!a.userId || !(await a.can(store, 'store:update'))) throw fail('Permission denied: store:update required');
  const link = await one<Row>(a.db, 'SELECT * FROM usetally_links WHERE store_id = ?', [store]);
  const st = await one<{ currency: string | null }>(a.db, 'SELECT currency FROM stores WHERE id = ?', [store]);
  const counts = await one<Row>(a.db, `SELECT COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending, COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed,
    COUNT(CASE WHEN status = 'sent' THEN 1 END) AS sent FROM usetally_outbox WHERE store_id = ?`, [store]);
  return {
    status: link ? link.status : 'none',
    business_name: link?.business_name ?? null,
    business_currency: link?.business_currency ?? null,
    store_currency: st?.currency ?? 'NGN',
    key_hint: link?.key_hint ?? null,
    connected_at: link?.connected_at ?? null,
    revoked_at: link?.revoked_at ?? null,
    last_sync_at: link?.last_sync_at ?? null,
    last_error: link?.last_error ?? null,
    pending: Number(counts?.pending ?? 0),
    failed: Number(counts?.failed ?? 0),
    sent: Number(counts?.sent ?? 0),
  };
}

/** usetally_sale_payload: what Usetally gets for a sale (built by the usetally_sale_payloads view) */
export async function usetallySalePayload(a: Access, args: Args): Promise<unknown> {
  const r = await one<{ payload: string }>(a.db, 'SELECT payload FROM usetally_sale_payloads WHERE sale_id = ?', [str(args, 'p_sale_id')]);
  if (!r) throw fail('Sale not found');
  return JSON.parse(r.payload);
}

/** usetally_save_link: the branch is linked to a Usetally business (replacing any earlier link) */
export async function usetallySaveLink(a: Access, args: Args): Promise<null> {
  const store = str(args, 'p_store_id');
  const st = store ? await one<{ org_id: string }>(a.db, 'SELECT org_id FROM stores WHERE id = ?', [store]) : null;
  if (!st) throw fail('Store not found');
  const businessId = str(args, 'p_business_id');
  const businessName = str(args, 'p_business_name');
  const currency = str(args, 'p_business_currency')?.toUpperCase() ?? null;
  const actor = str(args, 'p_actor');
  const now = nowIso();
  const tx = new Tx(a.db);
  // One active link per Usetally business: Usetally revoked the other branch's
  // key when it issued this one, so stop that branch using it.
  tx.sql(`UPDATE usetally_links SET status = 'revoked', revoked_at = ?, last_error = 'Replaced by a link from another branch'
    WHERE business_id = ? AND store_id <> ? AND status = 'active'`, now, businessId, store);
  tx.sql(`INSERT INTO usetally_links (store_id, business_id, business_name, business_currency, key_hash, key_enc, key_hint, status, connected_by, connected_at, revoked_at, last_sync_at, last_error)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, NULL, NULL, NULL)
    ON CONFLICT (store_id) DO UPDATE SET business_id = excluded.business_id, business_name = excluded.business_name, business_currency = excluded.business_currency,
      key_hash = excluded.key_hash, key_enc = excluded.key_enc, key_hint = excluded.key_hint, status = 'active', connected_by = excluded.connected_by,
      connected_at = excluded.connected_at, revoked_at = NULL, last_sync_at = NULL, last_error = NULL`,
  store, businessId, businessName, currency, str(args, 'p_key_hash'), str(args, 'p_key_enc'), str(args, 'p_key_hint'), actor, now);
  tx.insert('audit_logs', {
    actor_id: actor, org_id: st.org_id, store_id: store, action: 'USETALLY_CONNECTED', resource_type: 'usetally_link', resource_name: businessName,
    details: { business_id: businessId, currency },
  });
  await tx.run();
  return null;
}

/**
 * The statements that revoke a branch's active link (usetally_revoke_link),
 * for a batch of their own or someone else's. The outbox and audit steps only
 * happen when this batch is the one that revoked it: they look for the exact
 * revoked_at this batch wrote.
 */
function addRevoke(tx: Tx, store: string | null, actor: string | null, reason: string | null, failPending: boolean) {
  const marker = nowIso();
  const why = left(reason, 300);
  tx.sql(`UPDATE usetally_links SET status = 'revoked', revoked_at = ?, last_error = ? WHERE store_id = ? AND status = 'active' RETURNING id`, marker, why, store);
  const index = tx.size - 1;
  const mine = "EXISTS (SELECT 1 FROM usetally_links WHERE store_id = ? AND status = 'revoked' AND revoked_at = ?)";
  // A deliberate disconnect stops delivery of what is still queued; "Retry
  // failed" after reconnecting sends it on purpose. A 401 leaves rows pending so
  // reconnecting resumes delivery.
  if (failPending) {
    tx.sql(`UPDATE usetally_outbox SET status = 'failed', last_error = 'Not sent: Usetally was disconnected' WHERE store_id = ? AND status = 'pending' AND ${mine}`, store, store, marker);
  }
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
    SELECT ?, s.org_id, l.store_id, 'USETALLY_DISCONNECTED', 'usetally_link', l.id, l.business_name, json_object('reason', ?)
    FROM usetally_links l JOIN stores s ON s.id = l.store_id WHERE l.store_id = ? AND l.status = 'revoked' AND l.revoked_at = ?`, actor, why, store, marker);
  return index;
}

/** usetally_revoke_link: true when there was an active link to revoke */
export async function usetallyRevokeLink(a: Access, args: Args): Promise<boolean> {
  const tx = new Tx(a.db);
  const index = addRevoke(tx, str(args, 'p_store_id'), str(args, 'p_actor'), str(args, 'p_reason'), args.p_fail_pending === true || args.p_fail_pending === 'true');
  const results = await tx.run();
  return (results[index]?.results ?? []).length > 0;
}

/**
 * usetally_claim_outbox: up to p_limit due rows of linked branches, leased for
 * two minutes so a second run at the same moment never sends them too. A void
 * waits until its sale has gone. Each row comes with its branch's key.
 */
export async function usetallyClaimOutbox(a: Access, args: Args): Promise<Row[]> {
  const store = str(args, 'p_store_id');
  const limit = Math.max(1, Math.min(num(args, 'p_limit') ?? 50, 200));
  const now = Date.now();
  const tx = new Tx(a.db);
  // one UPDATE, so picking and leasing happen together
  tx.sql(`UPDATE usetally_outbox SET next_attempt_at = ? WHERE id IN (
      SELECT o.id FROM usetally_outbox o JOIN usetally_links l ON l.store_id = o.store_id AND l.status = 'active'
      WHERE o.status = 'pending' AND o.next_attempt_at <= ? AND (? IS NULL OR o.store_id = ?)
        AND (o.kind = 'sale' OR NOT EXISTS (SELECT 1 FROM usetally_outbox s WHERE s.sale_id = o.sale_id AND s.kind = 'sale' AND s.status = 'pending'))
      ORDER BY o.created_at, o.kind LIMIT ?)
    RETURNING id, store_id, sale_id, kind, payload, attempts, created_at`, nowIso(now + 120_000), nowIso(now), store, store, Math.trunc(limit));
  const rows = returned((await tx.run())[0], 'usetally_outbox');
  if (rows.length === 0) return [];
  const stores = [...new Set(rows.map((r) => String(r.store_id)))];
  const keys = new Map((await all<{ store_id: string; key_enc: string }>(a.db, `SELECT store_id, key_enc FROM usetally_links WHERE store_id IN (${stores.map(() => '?').join(', ')})`, stores))
    .map((l) => [l.store_id, l.key_enc]));
  return rows
    .filter((r) => keys.has(String(r.store_id)))
    .sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)) || String(x.kind).localeCompare(String(y.kind)))
    .map((r) => ({ id: r.id, store_id: r.store_id, sale_id: r.sale_id, kind: r.kind, payload: r.payload, attempts: Number(r.attempts), key_enc: keys.get(String(r.store_id)), created_at: r.created_at }));
}

/** usetally_record_outbox_result: how sending one outbox row went */
export async function usetallyRecordOutboxResult(a: Access, args: Args): Promise<null> {
  const id = str(args, 'p_id');
  const row = id ? await one<{ store_id: string }>(a.db, 'SELECT store_id FROM usetally_outbox WHERE id = ?', [id]) : null;
  if (!row) return null;
  const outcome = str(args, 'p_outcome');
  const error = str(args, 'p_error');
  const now = Date.now();
  const tx = new Tx(a.db);
  if (outcome === 'sent') {
    tx.sql(`UPDATE usetally_outbox SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL, remote_document_id = COALESCE(?, remote_document_id) WHERE id = ?`,
      nowIso(now), left(str(args, 'p_remote_document_id'), 200), id);
    tx.sql("UPDATE usetally_links SET last_sync_at = ?, last_error = NULL WHERE store_id = ? AND status = 'active'", nowIso(now), row.store_id);
  } else if (outcome === 'failed') {
    tx.sql("UPDATE usetally_outbox SET status = 'failed', attempts = attempts + 1, last_error = ? WHERE id = ?", left(error, 500), id);
    tx.sql("UPDATE usetally_links SET last_error = ? WHERE store_id = ? AND status = 'active'", left(error, 300), row.store_id);
  } else if (outcome === 'retry') {
    const at = str(args, 'p_retry_at');
    const retryAt = at == null ? nowIso(now + 60_000) : new Date(at).toISOString();
    tx.sql('UPDATE usetally_outbox SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?', left(error, 500), retryAt, id);
    tx.sql("UPDATE usetally_links SET last_error = ? WHERE store_id = ? AND status = 'active'", left(error, 300), row.store_id);
  } else if (outcome === 'revoked') {
    tx.sql("UPDATE usetally_outbox SET next_attempt_at = ?, last_error = 'Usetally rejected the link key' WHERE id = ?", nowIso(now), id);
    addRevoke(tx, row.store_id, null, 'Usetally rejected the link key (401). Connect again.', false);
  } else {
    throw fail(`Unknown outbox outcome: ${outcome ?? ''}`);
  }
  await tx.run();
  return null;
}

/** usetally_retry_failed: failed rows go back in the queue; returns how many */
export async function usetallyRetryFailed(a: Access, args: Args): Promise<number> {
  const tx = new Tx(a.db);
  tx.sql("UPDATE usetally_outbox SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE store_id = ? AND status = 'failed' RETURNING id", nowIso(), str(args, 'p_store_id'));
  return ((await tx.run())[0]?.results ?? []).length;
}

/** Postgres trim_scale for the applied list: 3.000 -> 3 */
const trimScale = (n: number) => Number(n.toFixed(10));

/**
 * usetally_apply_stock: a paid Usetally invoice takes its lines out of stock,
 * once per invoice. Usetally has already sold the goods, so stock may go below
 * zero even where the branch doesn't allow it; untracked or unknown products
 * are skipped and listed.
 */
export async function usetallyApplyStock(a: Access, args: Args): Promise<Row> {
  const lines = json<unknown>(args, 'p_lines', null);
  if (!Array.isArray(lines)) throw fail('lines must be an array');
  const store = str(args, 'p_store_id');
  const doc = str(args, 'p_document_id');
  const number = str(args, 'p_number');
  const already = { applied: false, reason: 'already applied' };
  if (doc && (await one(a.db, 'SELECT 1 AS ok FROM usetally_stock_applied WHERE document_id = ?', [doc]))) return already;

  const reason = `Usetally invoice ${number != null && number.trim() !== '' ? number.trim() : doc ?? ''}`.slice(0, 200);
  const st = store ? await one<{ org_id: string; created_by: string | null; connected_by: string | null }>(a.db,
    'SELECT s.org_id, s.created_by, l.connected_by FROM stores s LEFT JOIN usetally_links l ON l.store_id = s.id WHERE s.id = ?', [store]) : null;
  const actor = st?.connected_by ?? st?.created_by ?? null;

  // one movement per product, summed, in product order
  const totals = new Map<string | null, number | null>();
  for (const l of lines) {
    const item = l && typeof l === 'object' && !Array.isArray(l) ? (l as Row) : {};
    const pid = item.product_id == null ? null : String(item.product_id);
    const q = item.quantity == null ? null : Number(item.quantity);
    if (q != null && !Number.isFinite(q)) throw new RpcError(`invalid input syntax for type numeric: "${String(item.quantity)}"`, 400, '22P02');
    const prev = totals.has(pid) ? totals.get(pid)! : null;
    totals.set(pid, q == null ? prev : (prev ?? 0) + q);
  }
  const ordered = [...totals.entries()].sort(([x], [y]) => (x == null ? 1 : y == null ? -1 : x.localeCompare(y)));

  const tx = new Tx(a.db);
  tx.insert('usetally_stock_applied', { document_id: doc, store_id: store, number, lines });
  const applied: Row[] = [];
  const skipped: Row[] = [];
  for (const [pid, quantity] of ordered) {
    if (quantity == null || quantity <= 0) { skipped.push({ product_id: pid, reason: 'invalid quantity' }); continue; }
    const p = pid ? await one<{ id: string; track_inventory: number }>(a.db, 'SELECT id, track_inventory FROM products WHERE id = ? AND store_id = ?', [pid, store]) : null;
    if (!p) { skipped.push({ product_id: pid, reason: 'not found' }); continue; }
    if (!p.track_inventory) { skipped.push({ product_id: pid, reason: 'stock not tracked' }); continue; }
    tx.sql(`INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity, quantity_before, quantity_after, reason, source_type, source_id, created_by)
      SELECT ?, id, 'sale', ?, stock_qty, stock_qty - ?, ?, 'usetally_invoice', ?, ? FROM products WHERE id = ?`, store, -quantity, quantity, reason, doc, actor, p.id);
    tx.sql('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?', quantity, p.id);
    applied.push({ product_id: p.id, quantity: trimScale(quantity) });
  }
  tx.insert('audit_logs', {
    actor_id: null, org_id: st?.org_id ?? null, store_id: store, action: 'USETALLY_STOCK_APPLIED', resource_type: 'usetally_invoice',
    resource_id: doc, resource_name: number, details: { applied, skipped },
  });
  try {
    await tx.run();
  } catch (err) {
    // the same invoice arrived twice at the same moment: the first one applied it
    if (err instanceof RpcError && err.code === '23505' && doc && (await one(a.db, 'SELECT 1 AS ok FROM usetally_stock_applied WHERE document_id = ?', [doc]))) return already;
    throw err;
  }
  return { applied: true, skipped };
}
