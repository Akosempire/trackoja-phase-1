// Staff PINs, switching the cashier on a shared device, and manager
// approvals, rewritten from set_staff_pin, clear_staff_pin, staff_pin_status,
// identify_cashier, current_cashier, clear_cashier and request_manager_override.
import { Access, Tx, all, json, nowIso, one, str, type Args, type Row } from '../kit';
import { consumeApproval, fail, isActiveMember, memberHasPermission, personName, pinMatch, pinOk, pinWrong, recordApproval, requireAuth } from './common';
import { hashPin, verifyPin } from './pinhash';

const OBVIOUS = new Set(['0000', '1111', '1234', '000000', '123456', '111111', '12345']);
const OVERRIDE_ACTIONS = ['void', 'refund', 'discount', 'price_override', 'remove_after_payment', 'open_drawer', 'exit_register', 'wholesale', 'add_product'];
/** _override_permission */
const overridePermission = (action: string) => (action === 'void' ? 'sales:void' : action === 'refund' ? 'sales:refund' : action === 'add_product' ? 'product:create' : 'sales:override');

async function roleName(a: Access, storeId: string, userId: string, activeOnly: boolean): Promise<string | null> {
  const r = await one<{ name: string }>(a.db, `SELECT r.name FROM store_members m JOIN roles r ON r.id = m.role_id
    WHERE m.store_id = ? AND m.user_id = ?${activeOnly ? " AND m.status = 'active'" : ''}`, [storeId, userId]);
  return r?.name ?? null;
}

/** Removes this account's acting cashier in every branch of the store's business (optionally keeping one branch) */
function clearActing(tx: Tx, account: string, storeId: string, exceptStore: boolean) {
  tx.sql(`DELETE FROM till_acting_cashiers WHERE account_id = ? AND store_id IN (
      SELECT s1.id FROM stores s1 JOIN stores s2 ON s2.org_id = s1.org_id WHERE s2.id = ?)${exceptStore ? ' AND store_id <> ?' : ''}`,
  ...(exceptStore ? [account, storeId, storeId] : [account, storeId]));
}

export async function setStaffPin(a: Access, args: Args): Promise<null> {
  const storeId = str(args, 'p_store_id');
  const userId = str(args, 'p_user_id');
  const pin = args.p_pin;
  if (!(await a.can(storeId, 'store:update'))) throw fail('Only an owner or manager can set PINs');
  if (!pinOk(pin)) throw fail('A PIN is 4 to 6 digits');
  if (OBVIOUS.has(String(pin))) throw fail('Choose a less obvious PIN');
  if (!(await isActiveMember(a, storeId, userId))) throw fail('This person is not active in this branch');
  const others = await all<{ pin_hash: string }>(a.db, 'SELECT pin_hash FROM staff_pins WHERE store_id = ? AND user_id <> ?', [storeId, userId]);
  for (const o of others) if (await verifyPin(String(pin), o.pin_hash)) throw fail('Someone else in this branch already uses that PIN. Choose another');
  const tx = new Tx(a.db, a.userId);
  tx.sql(`INSERT INTO staff_pins (store_id, user_id, pin_hash, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT (store_id, user_id) DO UPDATE SET pin_hash = excluded.pin_hash, updated_by = excluded.updated_by, updated_at = ?`,
  storeId, userId, await hashPin(String(pin)), a.userId, nowIso());
  await tx.run();
  return null;
}

export async function clearStaffPin(a: Access, args: Args): Promise<null> {
  const storeId = str(args, 'p_store_id');
  const userId = str(args, 'p_user_id');
  if (!(await a.can(storeId, 'store:update'))) throw fail('Only an owner or manager can remove PINs');
  const tx = new Tx(a.db, a.userId);
  tx.sql('DELETE FROM staff_pins WHERE store_id = ? AND user_id = ?', storeId, userId);
  tx.sql('DELETE FROM till_acting_cashiers WHERE store_id = ? AND cashier_id = ?', storeId, userId);
  await tx.run();
  a.reset();
  return null;
}

/** Who has a PIN (user ids), for owners and managers; nobody can read the PINs */
export async function staffPinStatus(a: Access, args: Args): Promise<string[]> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'store:update'))) return [];
  return (await all<{ user_id: string }>(a.db, 'SELECT user_id FROM staff_pins WHERE store_id = ?', [storeId])).map((r) => r.user_id);
}

export async function identifyCashier(a: Access, args: Args): Promise<Row> {
  const storeId = str(args, 'p_store_id');
  if (!a.userId || !(await isActiveMember(a, storeId, a.userId))) throw fail('You cannot sell in this branch');
  const store = storeId!;
  const m = await pinMatch(a, store, args.p_pin);
  if (!m) return { ok: false, error: await pinWrong(a, store) };
  const account = a.userId;
  const name = await personName(a, m.userId);
  const tx = new Tx(a.db, account);
  m.onSuccess(tx);
  // one acting member per account per business
  clearActing(tx, account, store, true);
  const now = nowIso();
  tx.sql(`INSERT INTO till_acting_cashiers (store_id, account_id, cashier_id, set_at, expires_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (store_id, account_id) DO UPDATE SET cashier_id = excluded.cashier_id, set_at = excluded.set_at, expires_at = excluded.expires_at`,
  store, account, m.userId, now, nowIso(Date.parse(now) + 100 * 365.25 * 86_400_000));
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_name, details)
    SELECT ?, s.org_id, s.id, 'CASHIER_SWITCHED', 'store_member', ?, ? FROM stores s WHERE s.id = ?`, account, name, JSON.stringify({ account, acting_user: m.userId }), store);
  await tx.run();
  a.reset();
  return { ok: true, user_id: m.userId, name, role: await roleName(a, store, m.userId, false) };
}

export async function currentCashier(a: Access, args: Args): Promise<Row | null> {
  const storeId = str(args, 'p_store_id');
  if (!a.userId || !storeId) return null;
  const row = await one<{ cashier_id: string; expires_at: string }>(a.db, 'SELECT cashier_id, expires_at FROM till_acting_cashiers WHERE store_id = ? AND account_id = ?', [storeId, a.userId]);
  if (!row) return null;
  return { user_id: row.cashier_id, name: await personName(a, row.cashier_id), expires_at: row.expires_at, role: await roleName(a, storeId, row.cashier_id, true) };
}

/** Back to the signed-in account: a cashier acting needs a manager's approval first */
export async function clearCashier(a: Access, args: Args): Promise<null> {
  const storeId = str(args, 'p_store_id');
  const acting = storeId ? await a.actingMember(storeId) : null;
  const account = requireAuth(a);
  const tx = new Tx(a.db, account);
  if (acting && !(await memberHasPermission(a, acting, storeId!, 'sales:override'))) {
    const msg = 'A manager or the owner needs to approve this with their PIN';
    if (!(await consumeApproval(a, tx, storeId!, 'exit_register', str(args, 'p_approval_id'), null, msg))) throw fail(msg);
  }
  if (storeId) clearActing(tx, account, storeId, false);
  await tx.run();
  a.reset();
  return null;
}

export async function requestManagerOverride(a: Access, args: Args): Promise<Row> {
  const storeId = str(args, 'p_store_id');
  if (!a.userId || !(await isActiveMember(a, storeId, a.userId))) throw fail('You cannot work in this branch');
  const store = storeId!;
  const action = str(args, 'p_action') ?? '';
  if (!OVERRIDE_ACTIONS.includes(action)) throw fail('Unknown action');
  const m = await pinMatch(a, store, args.p_pin);
  // returned, not raised, so the wrong-PIN count stays
  if (!m) return { ok: false, error: await pinWrong(a, store) };
  const tx = new Tx(a.db, a.userId);
  m.onSuccess(tx);
  if (!(await memberHasPermission(a, m.userId, store, overridePermission(action)))) {
    await tx.run();
    return { ok: false, error: 'That PIN belongs to someone who cannot approve this. Ask a manager or the owner' };
  }
  const expiresAt = nowIso(Date.now() + 120_000);
  const id = await recordApproval(a, tx, store, action, m.userId, json(args, 'p_context', {}), null, expiresAt);
  await tx.run();
  return { ok: true, approval_id: id, approver_name: await personName(a, m.userId), expires_at: expiresAt };
}
