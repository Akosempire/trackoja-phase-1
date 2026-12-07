// Helpers shared by the selling calls, rewritten from the Postgres internals
// (_person_name, _member_has_permission, _pin_match, _pin_wrong,
// _record_approval, _consume_approval, _apply_inventory_movement_internal,
// allocate_lots_for_product, sell_lot_quantity). Other areas may import
// addMovement and allocateLots to move stock the same way selling does.
import { Access, RpcError, Tx, all, guardWrite, nowIso, one, type Row } from '../kit';
import { hashPin, needsRehash, verifyPin } from './pinhash';

export const fail = (message: string) => new RpcError(message, 400, 'P0001');

export function requireAuth(a: Access): string {
  if (!a.userId) throw fail('Authentication required');
  return a.userId;
}

/** Runs a batch that writes business tables (refused in a read-only support session) */
export async function runGuarded(a: Access, tx: Tx) {
  await guardWrite(a);
  return tx.run();
}

/** _person_name: "First Last", else the email name, else 'Staff member' */
export async function personName(a: Access, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const u = await one<{ first_name: string | null; last_name: string | null; email: string | null }>(a.db, 'SELECT first_name, last_name, email FROM users WHERE id = ?', [userId]);
  if (!u) return null;
  const full = [u.first_name, u.last_name].filter((x) => x != null).join(' ').trim();
  return full || (u.email ? u.email.split('@')[0] : '') || 'Staff member';
}

/** _member_has_permission: the member's own role, ignoring any acting cashier */
export async function memberHasPermission(a: Access, userId: string, storeId: string, permission: string): Promise<boolean> {
  return Boolean(await one(a.db, `SELECT 1 AS ok FROM store_members sm JOIN role_permissions rp ON rp.role_id = sm.role_id
    JOIN permissions p ON p.id = rp.permission_id WHERE sm.user_id = ? AND sm.store_id = ? AND sm.status = 'active' AND p.name = ?`, [userId, storeId, permission]));
}

export async function isActiveMember(a: Access, storeId: string | null, userId: string | null): Promise<boolean> {
  if (!storeId || !userId) return false;
  return Boolean(await one(a.db, "SELECT 1 AS ok FROM store_members WHERE store_id = ? AND user_id = ? AND status = 'active'", [storeId, userId]));
}

/**
 * Access for an approved action: it runs as the approving manager with their
 * own role, never as a cashier acting on their account (trackoja.approved_as).
 */
export class ApprovedAccess extends Access {
  override actingMember(): Promise<string | null> { return Promise.resolve(null); }
}

// ---------- PINs ----------
// The app sends PINs as text; a number is read as its digits, as PostgREST
// passed a JSON number to the text argument.
export const pinOk = (pin: unknown) => (typeof pin === 'string' || typeof pin === 'number') && /^[0-9]{4,6}$/.test(String(pin));

/**
 * _pin_match: whose PIN this is in the store. A wrong PIN is counted at once
 * (in Postgres it survived because the call returned instead of raising), and
 * five in a row lock PIN entry for five minutes. A right PIN gives back the
 * statements that clear the count; the caller adds them to its own batch so
 * they only happen if the rest of the call does.
 */
export async function pinMatch(a: Access, storeId: string, pin: unknown): Promise<{ userId: string; onSuccess: (tx: Tx) => void } | null> {
  const account = requireAuth(a);
  const now = Date.now();
  const att = await one<{ locked_until: string | null }>(a.db, 'SELECT locked_until FROM pin_attempts WHERE store_id = ? AND account_id = ?', [storeId, account]);
  if (att?.locked_until && Date.parse(att.locked_until) > now) {
    const mins = Math.max(1, Math.ceil((Date.parse(att.locked_until) - now) / 60_000));
    throw fail(`Too many wrong PINs. Try again in ${mins} minute(s)`);
  }
  let match: { user_id: string; pin_hash: string } | null = null;
  if (pinOk(pin)) {
    const pins = await all<{ user_id: string; pin_hash: string }>(a.db, `SELECT p.user_id, p.pin_hash FROM staff_pins p
      JOIN store_members m ON m.store_id = p.store_id AND m.user_id = p.user_id AND m.status = 'active' WHERE p.store_id = ?`, [storeId]);
    for (const p of pins) if (await verifyPin(String(pin), p.pin_hash)) { match = p; break; }
  }
  if (match) {
    const m = match;
    const rehash = needsRehash(m.pin_hash) ? await hashPin(String(pin)) : null;
    return {
      userId: m.user_id,
      onSuccess: (tx) => {
        tx.sql('DELETE FROM pin_attempts WHERE store_id = ? AND account_id = ?', storeId, account);
        // a PIN copied from Postgres (bcrypt) is stored again in the new format
        if (rehash) tx.sql('UPDATE staff_pins SET pin_hash = ? WHERE store_id = ? AND user_id = ? AND pin_hash = ?', rehash, storeId, m.user_id, m.pin_hash);
      },
    };
  }
  const tx = new Tx(a.db, account);
  tx.sql(`INSERT INTO pin_attempts (store_id, account_id, failures) VALUES (?, ?, 1)
    ON CONFLICT (store_id, account_id) DO UPDATE SET failures = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failures + 1 END, locked_until = NULL`, storeId, account);
  tx.sql('UPDATE pin_attempts SET locked_until = ? WHERE store_id = ? AND account_id = ? AND failures >= 5', nowIso(now + 5 * 60_000), storeId, account);
  await tx.run();
  return null;
}

/** _pin_wrong: what to tell someone after a wrong PIN */
export async function pinWrong(a: Access, storeId: string): Promise<string> {
  const att = await one<{ failures: number; locked_until: string | null }>(a.db, 'SELECT failures, locked_until FROM pin_attempts WHERE store_id = ? AND account_id = ?', [storeId, a.userId]);
  if (!att) return 'That PIN is not right';
  if (att.locked_until && Date.parse(att.locked_until) > Date.now()) return 'Too many wrong PINs. PIN entry is locked for 5 minutes';
  return `That PIN is not right. ${5 - Number(att.failures)} tries left`;
}

// ---------- manager approvals ----------
/** _record_approval: adds the approval and its audit row to the batch; returns its id */
export async function recordApproval(a: Access, tx: Tx, storeId: string, action: string, approver: string, context: unknown, usedFor: string | null, expiresAt?: string): Promise<string> {
  const id = crypto.randomUUID();
  const acting = await a.effectiveUserId(storeId);
  // COALESCE(p_context, '{}'): whatever JSON was sent, or an empty object
  const ctx = context ?? {};
  const now = nowIso();
  tx.insert('manager_approvals', {
    id, store_id: storeId, account_id: a.userId, acting_user_id: acting, approver_id: approver, action, context: ctx,
    created_at: now, expires_at: expiresAt ?? nowIso(Date.parse(now) + 120_000), used_at: usedFor ? now : null, used_for: usedFor,
  });
  const details = { action, acting_user: acting, acting_name: await personName(a, acting), approver, approver_name: await personName(a, approver), context: ctx };
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
    SELECT ?, s.org_id, s.id, 'MANAGER_OVERRIDE', 'manager_approval', ?, ?, ? FROM stores s WHERE s.id = ?`, a.userId, id, action, JSON.stringify(details), storeId);
  return id;
}

/**
 * _consume_approval: the newest unused, unexpired approval this account got
 * for `action`. Returns the approver, and marks it used in the batch (failing
 * the batch with `message` if someone used it in the meantime).
 */
export async function consumeApproval(a: Access, tx: Tx, storeId: string, action: string, approvalId: string | null, usedFor: string | null, message: string): Promise<string | null> {
  const row = await one<{ id: string; approver_id: string }>(a.db, `SELECT id, approver_id FROM manager_approvals
    WHERE store_id = ? AND account_id = ? AND action = ? AND used_at IS NULL AND expires_at > ? AND (? IS NULL OR id = ?)
    ORDER BY created_at DESC LIMIT 1`, [storeId, a.userId, action, nowIso(), approvalId, approvalId]);
  if (!row) return null;
  tx.sql('UPDATE manager_approvals SET used_at = ?, used_for = ? WHERE id = ? AND used_at IS NULL', nowIso(), usedFor, row.id);
  tx.assertChanged(message);
  return row.approver_id;
}

// ---------- stock ----------
export interface Movement {
  storeId: string; productId: string; type: string; quantity: number;
  reason?: string | null; sourceType?: string | null; sourceId?: string | null; createdBy: string;
}

/**
 * _apply_inventory_movement_internal as batch statements: checks the product
 * is in the store and that stock stays at zero or above (unless the store
 * allows negative stock) at the moment of writing, records the movement with
 * the levels before and after, and moves the product's stock.
 */
export function addMovement(tx: Tx, m: Movement) {
  if (m.quantity === 0) throw fail('Movement quantity cannot be zero');
  tx.assert('Product not found in store', 'EXISTS (SELECT 1 FROM products WHERE id = ? AND store_id = ?)', m.productId, m.storeId);
  tx.assert('Insufficient stock: movement would reduce stock below zero',
    '(SELECT stock_qty + ? FROM products WHERE id = ?) >= 0 OR COALESCE((SELECT allow_negative_stock FROM store_settings WHERE store_id = ?), 0) = 1',
    m.quantity, m.productId, m.storeId);
  tx.sql(`INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity, quantity_before, quantity_after, reason, source_type, source_id, created_by)
    SELECT ?, id, ?, ?, stock_qty, stock_qty + ?, ?, ?, ?, ? FROM products WHERE id = ?`,
  m.storeId, m.type, m.quantity, m.quantity, m.reason ?? null, m.sourceType ?? null, m.sourceId ?? null, m.createdBy, m.productId);
  tx.sql('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?', m.quantity, m.productId);
}

interface LotRow { id: string; store_id: string; product_id: string; variant_id: string | null; lot_type: string; identifier: string | null; unit_of_measure: string; qty_available: number; status: string; expiry_date: string | null }
export interface LotLine { id: string; product_id: string | null; quantity: number; variant_id: string | null }

const fmtNum = (n: number) => String(Number(n.toFixed(6)));

/**
 * allocate_lots_for_sale's work for the given sale lines: takes identified
 * stock (rolls, batches, serial numbers) oldest expiry first, marks each line
 * with its first lot, and resets the product stock to what its lots hold
 * (recompute_product_stock_from_lots), recording a movement when that moved
 * it. With requireFull, a line the lots can't cover fails the call; without,
 * the rest stays ordinary stock. Returns how many lines had lots.
 */
export async function allocateLots(a: Access, tx: Tx, saleId: string, lines: LotLine[], requireFull: boolean, actor: string | null): Promise<number> {
  const today = nowIso().slice(0, 10);
  const lotsByProduct = new Map<string, LotRow[]>();
  const left = new Map<string, number>();
  let count = 0;
  for (const line of lines) {
    if (!line.product_id) continue;
    if (!lotsByProduct.has(line.product_id)) {
      const lots = await all<LotRow>(a.db, 'SELECT * FROM stock_lots WHERE product_id = ? ORDER BY expiry_date IS NULL, expiry_date, lot_seq', [line.product_id]);
      lotsByProduct.set(line.product_id, lots);
      for (const l of lots) left.set(l.id, Number(l.qty_available));
    }
    const lots = lotsByProduct.get(line.product_id)!;
    if (lots.length === 0) continue;
    if (!(line.quantity > 0)) throw fail('Quantity to allocate must be greater than zero');
    let remaining = Number(line.quantity);
    let first = true;
    let firstLotBy: string | null = null;
    for (const lot of lots) {
      if (remaining <= 0) break;
      const avail = left.get(lot.id)!;
      if (line.variant_id != null && lot.variant_id !== line.variant_id) continue;
      if (lot.status !== 'available' || avail <= 0 || (lot.expiry_date != null && lot.expiry_date.slice(0, 10) < today)) continue;
      const take = Math.min(avail, remaining);
      // sell_lot_quantity's checks
      if (lot.lot_type === 'serial' && take !== 1) throw fail(`A serialized unit cannot be split (asked for ${fmtNum(take)})`);
      const kind = lot.lot_type === 'roll' ? 'roll' : lot.lot_type === 'batch' ? 'batch' : 'item';
      tx.assert(`Only ${fmtNum(avail)} ${lot.unit_of_measure} left on this ${kind}, cannot sell ${fmtNum(take)}`,
        "EXISTS (SELECT 1 FROM stock_lots WHERE id = ? AND status = 'available' AND qty_available >= ?)", lot.id, take);
      const now = nowIso();
      tx.sql("UPDATE stock_lots SET qty_available = qty_available - ?, status = CASE WHEN qty_available - ? = 0 THEN 'depleted' ELSE status END, updated_at = ? WHERE id = ?", take, take, now, lot.id);
      if (lot.variant_id) tx.sql('UPDATE product_variants SET stock_qty = MAX(stock_qty - ?, 0), updated_at = ? WHERE id = ?', take, now, lot.variant_id);
      if (first) {
        firstLotBy = String((lot as unknown as Row).created_by);
        tx.sql('UPDATE sale_items SET lot_id = ?, lot_identifier = ?, unit_of_measure = COALESCE(unit_of_measure, ?) WHERE id = ? AND lot_id IS NULL', lot.id, lot.identifier, lot.unit_of_measure, line.id);
        first = false;
      }
      left.set(lot.id, avail - take);
      remaining -= take;
    }
    // The product holds what its lots hold; a movement only when that changed
    // it. Done once per line: Postgres did it after every lot, so a line taken
    // from two lots failed there (a 'sale' movement going up broke a check).
    if (!first) {
      const now = nowIso();
      const product = line.product_id;
      tx.sql(`INSERT INTO inventory_movements (store_id, product_id, quantity, quantity_before, quantity_after, movement_type, source_type, source_id, created_by, reason)
        SELECT p.store_id, p.id, l.total - p.stock_qty, p.stock_qty, l.total, 'sale', 'sale', ?, ?, 'Allocated to sale'
        FROM products p, (SELECT COALESCE(SUM(qty_available), 0) AS total FROM stock_lots WHERE product_id = ?) l
        WHERE p.id = ? AND l.total <> p.stock_qty`, saleId, actor ?? firstLotBy, product, product);
      tx.sql('UPDATE products SET stock_qty = (SELECT COALESCE(SUM(qty_available), 0) FROM stock_lots WHERE product_id = ?), updated_at = ? WHERE id = ?', product, now, product);
    }
    if (remaining > 0 && requireFull) throw fail(`Only ${fmtNum(line.quantity - remaining)} of ${fmtNum(line.quantity)} could be allocated from stock for this product`);
    count++;
  }
  return count;
}
