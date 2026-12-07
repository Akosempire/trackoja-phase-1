// Till sessions: open with a float, move cash in and out, close by counting the
// drawer. Rewritten from till_open, till_close, till_current, till_history,
// till_report, till_cash_move, till_set_required and their helpers
// (_till_numbers, _till_can_manage, _till_acting_cashier, _person_name).
//
// Sales and refunds are tagged to the open till by the selling triggers
// (migrations/0100_selling.sql); the numbers here add up what they recorded.
import { Access, RpcError, Tx, all, money, nowIso, num, one, str, uuid, type Args, type Row } from '../kit';
import { personName } from '../selling';

export const fail = (message: string) => new RpcError(message, 400, 'P0001');

/** Postgres trim(): spaces only, not other whitespace */
export const pgTrim = (s: string) => s.replace(/^ +| +$/g, '');
/** Postgres left(s, n): counts characters, not UTF-16 units */
export const pgLeft = (s: string, n: number) => Array.from(s).slice(0, n).join('');

interface Session {
  id: string; store_id: string; status: 'open' | 'closed'; opened_by: string; opened_cashier_id: string | null;
  opening_float: number; opened_at: string; closed_at: string | null; closed_by: string | null; closed_cashier_id: string | null;
  counted_cash: number | null; expected_cash: number | null; difference: number | null; notes: string | null; report: Row | null;
}

const readSession = (a: Access, id: string | null) =>
  id ? one<Session>(a.db, 'SELECT * FROM till_sessions WHERE id = ?', [id], 'till_sessions') : Promise.resolve(null);

/** _till_acting_cashier: the cashier this account is acting as in the store, if any */
async function actingCashier(a: Access, storeId: string, account: string): Promise<string | null> {
  const r = await one<{ cashier_id: string }>(a.db, 'SELECT cashier_id FROM till_acting_cashiers WHERE store_id = ? AND account_id = ?', [storeId, account]);
  return r?.cashier_id ?? null;
}

/** _till_can_manage: the person who opened it, or a manager of the branch */
async function canManage(a: Access, s: Session): Promise<boolean> {
  if (!a.userId) return false;
  return s.opened_by === a.userId || (await a.can(s.store_id, 'store:update'));
}

const n = (v: unknown) => money(Number(v ?? 0));
const nOrNull = (v: unknown) => (v == null ? null : Number(v));

/** _till_numbers: everything the till screen and the Z report show, or null */
export async function tillNumbers(a: Access, sessionId: string): Promise<Row | null> {
  const s = await readSession(a, sessionId);
  if (!s) return null;
  const db = a.db;
  const [sales, voids, cash, methods, refunds, moves, cashiers] = await Promise.all([
    one<Row>(db, `SELECT count(*) AS c, COALESCE(sum(total), 0) AS gross, COALESCE(sum(discount_total), 0) AS disc,
      COALESCE(sum(tax_total), 0) AS tax, COALESCE(sum(change_due), 0) AS change FROM sales WHERE till_session_id = ? AND status = 'completed'`, [s.id]),
    one<Row>(db, "SELECT count(*) AS c, COALESCE(sum(total), 0) AS t FROM sales WHERE till_session_id = ? AND status = 'voided'", [s.id]),
    one<Row>(db, `SELECT COALESCE(sum(p.amount), 0) AS t FROM sale_payments p JOIN sales x ON x.id = p.sale_id
      WHERE x.till_session_id = ? AND x.status = 'completed' AND p.method = 'cash' AND p.verification_status <> 'rejected'`, [s.id]),
    all<{ method: string; total: number }>(db, `SELECT p.method, sum(p.amount) AS total FROM sale_payments p JOIN sales x ON x.id = p.sale_id
      WHERE x.till_session_id = ? AND x.status = 'completed' AND p.verification_status <> 'rejected' GROUP BY p.method`, [s.id]),
    one<Row>(db, `SELECT count(*) AS c, COALESCE(sum(amount), 0) AS t, COALESCE(sum(CASE WHEN method = 'cash' THEN amount END), 0) AS cash
      FROM refunds WHERE till_session_id = ?`, [s.id]),
    all<{ kind: string; amount: number; reason: string; created_at: string; who: string | null }>(db,
      'SELECT kind, amount, reason, created_at, COALESCE(cashier_id, created_by) AS who FROM till_cash_movements WHERE session_id = ? ORDER BY created_at, rowid', [s.id]),
    all<{ cashier_id: string | null; c: number; t: number }>(db,
      "SELECT cashier_id, count(*) AS c, sum(total) AS t FROM sales WHERE till_session_id = ? AND status = 'completed' GROUP BY cashier_id ORDER BY t DESC", [s.id]),
  ]);
  const byMethod: Row = {};
  for (const m of methods) byMethod[m.method] = n(m.total);
  let cashIn = 0, cashOut = 0;
  const movements: Row[] = [];
  for (const m of moves) {
    if (m.kind === 'in') cashIn += Number(m.amount); else cashOut += Number(m.amount);
    movements.push({ kind: m.kind, amount: n(m.amount), reason: m.reason, at: m.created_at, by: await personName(a, m.who) });
  }
  const people: Row[] = [];
  for (const c of cashiers) people.push({ name: await personName(a, c.cashier_id), sales: Number(c.c), total: n(c.t) });
  const opening = n(s.opening_float);
  const cashTaken = n(cash?.t), change = n(sales?.change), refundCash = n(refunds?.cash);
  return {
    session_id: s.id, store_id: s.store_id, status: s.status,
    opened_at: s.opened_at, closed_at: s.closed_at,
    opened_by: await personName(a, s.opened_cashier_id ?? s.opened_by),
    closed_by: s.closed_by != null ? await personName(a, s.closed_cashier_id ?? s.closed_by) : null,
    opening_float: opening,
    sales_count: Number(sales?.c ?? 0), sales_total: n(sales?.gross), discounts: n(sales?.disc), tax: n(sales?.tax),
    by_method: byMethod, cash_taken: cashTaken, change_given: change,
    voids_count: Number(voids?.c ?? 0), voids_total: n(voids?.t),
    refunds_count: Number(refunds?.c ?? 0), refunds_total: n(refunds?.t), refunds_cash: refundCash,
    cash_in: money(cashIn), cash_out: money(cashOut), movements, cashiers: people,
    expected_cash: money(opening + cashTaken - change + cashIn - cashOut - refundCash),
    counted_cash: nOrNull(s.counted_cash), difference: nOrNull(s.difference), notes: s.notes,
  };
}

/**
 * One value that changes whenever anything the till numbers add up changes.
 * till_close checks it again inside its batch, so a sale, refund or cash
 * movement that lands while the drawer is being closed is never left out of
 * the stored report (Postgres locked the session row instead).
 */
const FINGERPRINT_SQL = `SELECT
  (SELECT count(*) || ':' || total(total) || ':' || total(change_due) || ':' || total(discount_total) || ':' || total(tax_total) || ':' || COALESCE(group_concat(DISTINCT COALESCE(cashier_id, '-')), '')
     FROM sales WHERE till_session_id = ? AND status = 'completed') || '|' ||
  (SELECT count(*) || ':' || total(total) FROM sales WHERE till_session_id = ? AND status = 'voided') || '|' ||
  (SELECT count(*) || ':' || total(p.amount) || ':' || total(CASE WHEN p.method = 'cash' THEN p.amount END) FROM sale_payments p JOIN sales x ON x.id = p.sale_id
     WHERE x.till_session_id = ? AND x.status = 'completed' AND p.verification_status <> 'rejected') || '|' ||
  (SELECT count(*) || ':' || total(amount) || ':' || total(CASE WHEN method = 'cash' THEN amount END) FROM refunds WHERE till_session_id = ?) || '|' ||
  (SELECT count(*) || ':' || total(amount) FROM till_cash_movements WHERE session_id = ?)`;
/** the session id once for each ? in FINGERPRINT_SQL */
const fingerprintParams = (sessionId: string) => Array<string>(5).fill(sessionId);

async function fingerprint(a: Access, sessionId: string): Promise<string> {
  return String((await one<{ fp: string }>(a.db, `${FINGERPRINT_SQL} AS fp`, fingerprintParams(sessionId)))?.fp ?? '');
}

function requireAuthenticated(a: Access): string {
  if (!a.userId) throw fail('Authentication required');
  return a.userId;
}

// ---------- till_open ----------
export async function tillOpen(a: Access, args: Args): Promise<Row | null> {
  const uid = requireAuthenticated(a);
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'sales:create'))) throw fail('You do not have permission to use the till in this branch');
  const float = num(args, 'p_opening_float');
  if (float == null || float < 0 || float > 100_000_000) throw fail('Enter the cash in the drawer (0 or more)');
  const store = storeId as string;
  const open = "SELECT 1 FROM till_sessions WHERE store_id = ? AND opened_by = ? AND status = 'open'";
  if (await one(a.db, open, [store, uid])) throw fail('Your till is already open');
  const id = uuid();
  const tx = new Tx(a.db, uid);
  // checked again at write time: two taps on "Open till" must not open two
  tx.assert('Your till is already open', `NOT EXISTS (${open})`, store, uid);
  tx.sql(`INSERT INTO till_sessions (id, store_id, opened_by, opened_cashier_id, opening_float, opened_at)
    VALUES (?, ?, ?, (SELECT cashier_id FROM till_acting_cashiers WHERE store_id = ? AND account_id = ?), ?, ?)`, id, store, uid, store, uid, money(float), nowIso());
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, details)
    SELECT ?, org_id, ?, 'TILL_OPENED', 'till_session', ?, json_object('opening_float', ?) FROM stores WHERE id = ?`, uid, store, id, float, store);
  await tx.run();
  return tillNumbers(a, id);
}

// ---------- till_close ----------
export async function tillClose(a: Access, args: Args): Promise<Row | null> {
  const sessionId = str(args, 'p_session_id');
  for (let attempt = 0; ; attempt++) {
    const s = await readSession(a, sessionId);
    if (!s || !(await canManage(a, s))) throw fail('Till not found');
    if (s.status !== 'open') throw fail('This till is already closed');
    const counted = num(args, 'p_counted_cash');
    if (counted == null || counted < 0 || counted > 100_000_000) throw fail('Enter the cash you counted');
    const uid = a.userId as string;
    const notesIn = str(args, 'p_notes');
    const notes = pgLeft(pgTrim(notesIn ?? ''), 1000) || null;

    const before = await fingerprint(a, s.id);
    const numbers = await tillNumbers(a, s.id);
    if (!numbers || before !== (await fingerprint(a, s.id))) { if (attempt < 3) continue; throw fail('The till changed while it was being closed. Try again.'); }
    const expected = Number(numbers.expected_cash);
    const countedR = money(counted);
    const difference = money(countedR - expected);
    const closedCashier = await actingCashier(a, s.store_id, uid);
    const closedAt = nowIso();
    // the stored Z report is the numbers as they stand once closed
    const report: Row = {
      ...numbers, status: 'closed', closed_at: closedAt, closed_by: await personName(a, closedCashier ?? uid),
      counted_cash: countedR, difference, notes,
    };

    const tx = new Tx(a.db, uid);
    tx.assert('This till is already closed', "EXISTS (SELECT 1 FROM till_sessions WHERE id = ? AND status = 'open')", s.id);
    tx.assert('The till changed while it was being closed. Try again.', `(${FINGERPRINT_SQL}) IS ?`, ...fingerprintParams(s.id), before);
    tx.update('till_sessions', {
      status: 'closed', closed_at: closedAt, closed_by: uid, closed_cashier_id: closedCashier,
      counted_cash: countedR, expected_cash: expected, difference, notes, report,
    }, "id = ? AND status = 'open'", s.id);
    tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, details)
      SELECT ?, org_id, ?, 'TILL_CLOSED', 'till_session', ?, json_object('expected_cash', ?, 'counted_cash', ?, 'difference', ?) FROM stores WHERE id = ?`,
    uid, s.store_id, s.id, expected, counted, difference, s.store_id);
    try {
      await tx.run();
    } catch (err) {
      // something landed on the till between reading and writing: add it up again
      if (err instanceof RpcError && err.message.startsWith('The till changed') && attempt < 3) continue;
      throw err;
    }
    return report;
  }
}

// ---------- till_current ----------
export async function tillCurrent(a: Access, args: Args): Promise<Row | null> {
  const storeId = str(args, 'p_store_id');
  if (!a.userId || !(await a.can(storeId, 'sales:create'))) return null;
  const r = await one<{ id: string }>(a.db, "SELECT id FROM till_sessions WHERE store_id = ? AND opened_by = ? AND status = 'open'", [storeId, a.userId]);
  return r ? tillNumbers(a, r.id) : null;
}

// ---------- till_history ----------
export async function tillHistory(a: Access, args: Args): Promise<Row[]> {
  const storeId = str(args, 'p_store_id');
  if (!a.userId || !storeId) return [];
  const limit = Math.min(Math.max(Math.trunc(num(args, 'p_limit') ?? 50), 1), 200);
  const everyone = await a.can(storeId, 'reports:view');
  const rows = await all<Session>(a.db, `SELECT * FROM till_sessions WHERE store_id = ? ${everyone ? '' : 'AND opened_by = ?'}
    ORDER BY opened_at DESC LIMIT ?`, everyone ? [storeId, limit] : [storeId, a.userId, limit], 'till_sessions');
  const out: Row[] = [];
  for (const s of rows) {
    let salesTotal: unknown = s.report && typeof s.report === 'object' ? (s.report as Row).sales_total : null;
    if (salesTotal == null) {
      salesTotal = (await one<{ t: number }>(a.db, "SELECT COALESCE(sum(total), 0) AS t FROM sales WHERE till_session_id = ? AND status = 'completed'", [s.id]))?.t;
    }
    out.push({
      id: s.id, status: s.status, opened_at: s.opened_at, closed_at: s.closed_at,
      opened_by: await personName(a, s.opened_cashier_id ?? s.opened_by),
      opening_float: n(s.opening_float), expected_cash: nOrNull(s.expected_cash), counted_cash: nOrNull(s.counted_cash), difference: nOrNull(s.difference),
      sales_total: n(salesTotal),
    });
  }
  return out;
}

// ---------- till_report ----------
export async function tillReport(a: Access, args: Args): Promise<Row | null> {
  const s = await readSession(a, str(args, 'p_session_id'));
  if (!s || !a.userId || !(s.opened_by === a.userId || (await a.can(s.store_id, 'reports:view')))) throw fail('Till not found');
  if (s.status === 'closed' && s.report != null) return s.report;
  return tillNumbers(a, s.id);
}

// ---------- till_cash_move ----------
export async function tillCashMove(a: Access, args: Args): Promise<Row | null> {
  const s = await readSession(a, str(args, 'p_session_id'));
  if (!s || !(await canManage(a, s))) throw fail('Till not found');
  if (s.status !== 'open') throw fail('This till is already closed');
  const kind = args.p_kind;
  if (kind !== 'in' && kind !== 'out') throw fail('Choose money in or money out');
  const amount = num(args, 'p_amount');
  if (amount == null || amount <= 0 || amount > 100_000_000) throw fail('Enter an amount greater than 0');
  const reason = pgTrim(args.p_reason == null ? '' : String(args.p_reason));
  if (Array.from(reason).length < 2) throw fail('Add a short reason');
  const uid = a.userId as string;
  const tx = new Tx(a.db, uid);
  // the till may have been closed since it was read
  tx.assert('This till is already closed', "EXISTS (SELECT 1 FROM till_sessions WHERE id = ? AND status = 'open')", s.id);
  tx.sql(`INSERT INTO till_cash_movements (id, session_id, store_id, kind, amount, reason, created_by, cashier_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT cashier_id FROM till_acting_cashiers WHERE store_id = ? AND account_id = ?), ?)`,
  uuid(), s.id, s.store_id, kind, money(amount), pgLeft(reason, 200), uid, s.store_id, uid, nowIso());
  await tx.run();
  return tillNumbers(a, s.id);
}

// ---------- till_set_required ----------
export async function tillSetRequired(a: Access, args: Args): Promise<null> {
  const storeId = str(args, 'p_store_id');
  if (!(await a.can(storeId, 'store:update'))) throw fail('Only a manager can change this');
  const required = args.p_required == null ? false : args.p_required === true || args.p_required === 'true' || args.p_required === 1;
  await new Tx(a.db, a.userId).sql(`INSERT INTO store_settings (store_id, require_open_till) VALUES (?, ?)
    ON CONFLICT (store_id) DO UPDATE SET require_open_till = excluded.require_open_till`, storeId, required ? 1 : 0).run();
  return null;
}
