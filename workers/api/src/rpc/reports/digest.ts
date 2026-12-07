// The daily email: daily_digest_data and record_digest_sent. Only TrackOja's
// own server code calls these (Postgres granted them to the service role).
// Each store's day is its own time zone's calendar day (Africa/Lagos unless the
// store says otherwise, or names a zone that does not exist).
import type { RpcHandler } from '../../data/rpc';
import { Tx, all, one, type Row } from '../kit';
import { addDays, clockMs, dateArg, intArg, qty, validZone, zonedDate, zonedMidnight } from './common';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const dailyDigestData: RpcHandler = async (a, args) => {
  const askedDay = dateArg(args.p_day, 'p_day');
  const nowMs = clockMs(a);
  const out: Row[] = [];
  const stores = await all<{ id: string; name: string; currency: string; tz: string; org_id: string }>(a.db, `SELECT st.id, st.name,
      COALESCE(NULLIF(st.currency, ''), 'NGN') AS currency, COALESCE(NULLIF(st.timezone, ''), 'Africa/Lagos') AS tz, st.org_id
    FROM stores st LEFT JOIN store_settings ss ON ss.store_id = st.id JOIN organizations o ON o.id = st.org_id
    WHERE st.status = 'active' AND COALESCE(ss.daily_email, 1) = 1 AND COALESCE(o.is_sandbox, 0) = 0`);

  for (const s of stores) {
    const tz = validZone(s.tz) ? s.tz : 'Africa/Lagos';
    // Yesterday in the store's time zone, unless a day was asked for
    const day = askedDay ?? addDays(zonedDate(nowMs, tz), -1);
    if (await one(a.db, 'SELECT 1 AS ok FROM digest_log WHERE store_id = ? AND day = ?', [s.id, day])) continue;
    const from = zonedMidnight(day, tz);
    const to = zonedMidnight(addDays(day, 1), tz);

    const sales = await one<{ count: number; total: number; voided: number }>(a.db, `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total,
        (SELECT COUNT(*) FROM sales v WHERE v.store_id = ?1 AND v.status = 'voided' AND v.voided_at >= ?2 AND v.voided_at < ?3) AS voided
      FROM sales x WHERE x.store_id = ?1 AND x.status = 'completed' AND x.created_at >= ?2 AND x.created_at < ?3`, [s.id, from, to]);
    // Money taken by method; change given back comes out of cash
    const pays = await all<{ method: string; amount: number }>(a.db, `SELECT method, amount FROM (
        SELECT sp.method, SUM(sp.amount) - CASE WHEN sp.method = 'cash' THEN COALESCE((SELECT SUM(change_due) FROM sales c
            WHERE c.store_id = ?1 AND c.status = 'completed' AND c.created_at >= ?2 AND c.created_at < ?3), 0) ELSE 0 END AS amount
        FROM sale_payments sp JOIN sales x ON x.id = sp.sale_id
        WHERE x.store_id = ?1 AND x.status = 'completed' AND x.created_at >= ?2 AND x.created_at < ?3 AND sp.verification_status <> 'rejected'
        GROUP BY sp.method) p
      WHERE amount > 0 ORDER BY amount DESC`, [s.id, from, to]);
    const low = await all<{ name: string; stock: number; reorder: number; unit: string | null }>(a.db, `SELECT name, stock_qty AS stock, reorder_level AS reorder, unit
      FROM products WHERE store_id = ? AND status = 'active' AND track_inventory = 1 AND reorder_level > 0 AND stock_qty <= reorder_level
      ORDER BY stock_qty, name LIMIT 25`, [s.id]);

    const count = Number(sales?.count ?? 0);
    if (count === 0 && low.length === 0) continue;

    // The business owner, and the store's active owners and managers
    const people = await all<{ email: string | null; first_name: string | null; last_name: string | null }>(a.db, `SELECT u.email, u.first_name, u.last_name FROM users u
      WHERE COALESCE(u.status, 'active') = 'active' AND (
        u.id = (SELECT owner_id FROM organizations WHERE id = ?)
        OR u.id IN (SELECT m.user_id FROM store_members m JOIN roles r ON r.id = m.role_id
                    WHERE m.store_id = ? AND m.status = 'active' AND r.name IN ('owner', 'manager')))`, [s.org_id, s.id]);
    const seen = new Set<string>();
    const recipients: { email: string; name: string | null }[] = [];
    for (const p of people) {
      if (!p.email || !EMAIL.test(p.email)) continue;
      // concat_ws skipped missing parts; a blank name became NULL
      const name = [p.first_name, p.last_name].filter((x) => x != null).join(' ').replace(/^ +| +$/g, '') || null;
      const key = JSON.stringify([p.email, name]);
      if (seen.has(key)) continue;
      seen.add(key);
      recipients.push({ email: p.email, name });
    }
    if (recipients.length === 0) continue;
    recipients.sort((x, y) => (x.email < y.email ? -1 : x.email > y.email ? 1 : 0));

    out.push({
      store_id: s.id, store: s.name, currency: s.currency, day,
      sales: { count, total: qty(Number(sales?.total ?? 0)), voided: Number(sales?.voided ?? 0) },
      payments: pays.map((p) => ({ method: p.method, amount: qty(Number(p.amount)) })),
      low_stock: low.map((l) => ({ name: l.name, stock: Number(l.stock), reorder: Number(l.reorder), unit: l.unit })),
      recipients,
    });
  }
  return out;
};

export const recordDigestSent: RpcHandler = async (a, args) => {
  const sent = Math.max(intArg(args, 'p_sent') ?? 0, 0);
  const tx = new Tx(a.db, a.userId);
  tx.sql('INSERT INTO digest_log (store_id, day, sent_to) VALUES (?, ?, ?) ON CONFLICT (store_id, day) DO NOTHING',
    args.p_store_id == null ? null : String(args.p_store_id), dateArg(args.p_day, 'p_day'), sent);
  await tx.run();
  return null;
};
