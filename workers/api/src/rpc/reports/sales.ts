// The sales reports: get_sales_summary, get_sales_by_payment_method,
// get_top_products and get_sales_profit_summary. All four read completed sales
// whose created_at falls in [p_date_from, p_date_to); the app sends the start
// of the Lagos day (or range) as the "from" value.
import type { RpcHandler } from '../../data/rpc';
import { Access, all, money, one, type Args } from '../kit';
import { fail, intArg, qty, timestampArg } from './common';

/** The checks every report made first, with the same messages */
async function reportRange(a: Access, args: Args): Promise<{ store: string | null; from: string | null; to: string | null }> {
  if (!a.userId) throw fail('Authentication required');
  const store = args.p_store_id == null ? null : String(args.p_store_id);
  if (!(await a.can(store, 'reports:view'))) throw fail('Permission denied: reports:view required');
  return { store, from: timestampArg(args.p_date_from, 'p_date_from'), to: timestampArg(args.p_date_to, 'p_date_to') };
}

// A NULL bound in Postgres made "created_at >= NULL" unknown, so nothing matched.
const RANGE = 's.store_id = ? AND s.created_at >= ? AND s.created_at < ?';

export const getSalesSummary: RpcHandler = async (a, args) => {
  const { store, from, to } = await reportRange(a, args);
  const r = await one<{ revenue: number | null; discount: number | null; tax: number | null; done: number; voided: number }>(a.db, `SELECT
      SUM(CASE WHEN s.status = 'completed' THEN s.total END) AS revenue,
      SUM(CASE WHEN s.status = 'completed' THEN s.discount_total END) AS discount,
      SUM(CASE WHEN s.status = 'completed' THEN s.tax_total END) AS tax,
      COUNT(CASE WHEN s.status = 'completed' THEN 1 END) AS done,
      COUNT(CASE WHEN s.status = 'voided' THEN 1 END) AS voided
    FROM sales s WHERE ${RANGE}`, [store, from, to]);
    const done = Number(r?.done ?? 0);
  return [{
    total_revenue: qty(Number(r?.revenue ?? 0)),
    discount_total: qty(Number(r?.discount ?? 0)),
    tax_total: qty(Number(r?.tax ?? 0)),
    transaction_count: done,
    voided_count: Number(r?.voided ?? 0),
    average_sale: done > 0 ? money(Number(r?.revenue ?? 0) / done) : 0,
  }];
};

export const getSalesByPaymentMethod: RpcHandler = async (a, args) => {
  const { store, from, to } = await reportRange(a, args);
  const rows = await all<{ method: string; amount: number; transaction_count: number }>(a.db, `SELECT sp.method, SUM(sp.amount) AS amount, COUNT(*) AS transaction_count
    FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
    WHERE ${RANGE} AND s.status = 'completed'
    GROUP BY sp.method ORDER BY SUM(sp.amount) DESC`, [store, from, to]);
  return rows.map((r) => ({ method: r.method, amount: qty(Number(r.amount)), transaction_count: Number(r.transaction_count) }));
};

export const getTopProducts: RpcHandler = async (a, args) => {
  const { store, from, to } = await reportRange(a, args);
  // p_limit defaults to 10; an explicit NULL meant no limit (LIMIT NULL)
  const limit = args.p_limit === undefined ? 10 : intArg(args, 'p_limit');
  const rows = await all<{ product_id: string | null; product_name: string; sku: string | null; quantity_sold: number; revenue: number }>(a.db, `SELECT si.product_id, si.product_name, si.sku,
      SUM(si.quantity) AS quantity_sold, SUM(si.line_total) AS revenue
    FROM sale_items si JOIN sales s ON s.id = si.sale_id
    WHERE ${RANGE} AND s.status = 'completed'
    GROUP BY si.product_id, si.product_name, si.sku
    ORDER BY SUM(si.line_total) DESC
    LIMIT ?`, [store, from, to, limit == null ? -1 : limit]);
  return rows.map((r) => ({ product_id: r.product_id, product_name: r.product_name, sku: r.sku, quantity_sold: qty(Number(r.quantity_sold)), revenue: qty(Number(r.revenue)) }));
};

export const getSalesProfitSummary: RpcHandler = async (a, args) => {
  const { store, from, to } = await reportRange(a, args);
  // Revenue before tax, less the product's cost price today (not at the time of sale)
  const r = await one<{ gp: number | null }>(a.db, `SELECT SUM((si.quantity * si.unit_price - si.discount_amount) - (si.quantity * COALESCE(p.cost_price, 0))) AS gp
    FROM sale_items si JOIN sales s ON s.id = si.sale_id LEFT JOIN products p ON p.id = si.product_id
    WHERE ${RANGE} AND s.status = 'completed'`, [store, from, to]);
  return [{ gross_profit: qty(Number(r?.gp ?? 0)) }];
};
