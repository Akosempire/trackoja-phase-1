// Businesses and totals on the platform dashboard: list_platform_organizations,
// get_platform_business, list_product_businesses, get_platform_inventory_overview,
// get_platform_revenue_summary, get_platform_revenue_by_plan.
import type { RpcHandler } from '../../data/rpc';
import { all, one, type Row } from '../kit';
import { asBool, asNum, int, requirePlatformAdmin, requirePlatformPermission, text, timestamp } from './common';

const listPlatformOrganizations: RpcHandler = async (a) => {
  await requirePlatformAdmin(a);
  const rows = await all<Row>(a.db, `SELECT o.id AS org_id, o.name, o.slug, u.email AS owner_email, o.billing_status,
      sp.name AS plan_name, s.status AS subscription_status,
      (SELECT COUNT(*) FROM stores st WHERE st.org_id = o.id) AS store_count,
      o.created_at, COALESCE(o.business_category, 'general_retail') AS business_category
    FROM organizations o
    LEFT JOIN users u ON u.id = o.owner_id
    LEFT JOIN subscriptions s ON s.org_id = o.id
    LEFT JOIN subscription_plans sp ON sp.id = s.plan_id
    ORDER BY o.created_at DESC`);
  return rows.map((r) => ({ ...r, store_count: Number(r.store_count) }));
};

const getPlatformBusiness: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:manage_businesses');
  const orgId = text(args, 'p_org_id');
  const org = await one<Row>(a.db, `SELECT o.id, o.name, o.slug, o.billing_status, o.billing_email,
      COALESCE(o.business_category, 'general_retail') AS business_category, o.is_sandbox, o.trial_ends_at,
      u.email AS owner_email, NULLIF(trim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '') AS owner_name, o.created_at
    FROM organizations o LEFT JOIN users u ON u.id = o.owner_id WHERE o.id = ?`, [orgId]);
  const products = await all<Row>(a.db, `SELECT op.id, op.trial_started_at, pr.key AS product_key, pr.name AS product_name,
      pp.key AS plan_key, pp.name AS plan_name, op.status, op.source, op.agreed_user_limit, op.agreed_monthly_price, op.currency,
      op.trial_ends_at, op.expires_at, op.is_sandbox
    FROM organization_products op JOIN platform_products pr ON pr.id = op.product_id LEFT JOIN product_plans pp ON pp.id = op.plan_id
    WHERE op.org_id = ? ORDER BY pr.sort_order`, [orgId]);
  const stores = await all<Row>(a.db, 'SELECT id, name, status FROM stores WHERE org_id = ? ORDER BY created_at', [orgId]);
  const staff = await all<Row>(a.db, `SELECT sm.user_id, su.email, r.name AS role, sm.status, s.name AS store_name
    FROM store_members sm JOIN stores s ON s.id = sm.store_id LEFT JOIN roles r ON r.id = sm.role_id LEFT JOIN users su ON su.id = sm.user_id
    WHERE s.org_id = ? ORDER BY sm.created_at`, [orgId]);
  const seats = await one<{ n: number }>(a.db, `SELECT COUNT(DISTINCT sm.user_id) AS n FROM store_members sm JOIN stores s ON s.id = sm.store_id
    WHERE s.org_id = ? AND sm.status = 'active' AND sm.user_id IS NOT NULL`, [orgId]);
  const payments = await all<Row>(a.db, `SELECT reference, amount, currency, status, created_at, paid_at, is_sandbox
    FROM subscription_transactions WHERE org_id = ? ORDER BY created_at DESC LIMIT 20`, [orgId]);
  const notes = await all<Row>(a.db, `SELECT n.id, n.note_type, n.body, au.email AS admin_email, n.created_at
    FROM (SELECT * FROM platform_support_notes WHERE org_id = ? ORDER BY created_at DESC LIMIT 20) n
    LEFT JOIN users au ON au.id = n.admin_user_id ORDER BY n.created_at DESC`, [orgId]);
  const adjustments = await all<Row>(a.db, `SELECT id, adjustment_type, reason, created_at
    FROM subscription_adjustments WHERE org_id = ? ORDER BY created_at DESC LIMIT 20`, [orgId]);

  // Postgres built each list with jsonb_agg: an empty list is []
  return {
    organization: org ? { ...org, is_sandbox: asBool(org.is_sandbox) } : null,
    products: products.map((p) => ({ ...p, agreed_monthly_price: asNum(p.agreed_monthly_price), is_sandbox: asBool(p.is_sandbox) })),
    stores,
    staff,
    seat_used: Number(seats?.n ?? 0),
    payments: payments.map((p) => ({ ...p, amount: asNum(p.amount), is_sandbox: asBool(p.is_sandbox) })),
    support_notes: notes,
    adjustments,
  };
};

const listProductBusinesses: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:manage_businesses');
  const productKey = text(args, 'p_product_key');
  const search = text(args, 'p_search');
  const status = text(args, 'p_status');
  const limit = int(args, 'p_limit', 100) ?? 100;
  const offset = int(args, 'p_offset', 0) ?? 0;
  // SQLite LIKE ignores ASCII case, like ILIKE
  const rows = await all<Row>(a.db, `SELECT o.id AS org_id, o.name, o.slug, u.email AS owner_email,
      COALESCE(o.business_category, 'general_retail') AS business_category, o.billing_status, o.is_sandbox,
      pr.key AS product_key, pr.name AS product_name, pp.key AS plan_key, pp.name AS plan_name, op.status AS entitlement_status,
      op.agreed_user_limit,
      (SELECT COUNT(DISTINCT sm.user_id) FROM store_members sm JOIN stores s ON s.id = sm.store_id
        WHERE s.org_id = o.id AND sm.status = 'active' AND sm.user_id IS NOT NULL) AS seat_used,
      op.expires_at, op.trial_ends_at,
      (SELECT COUNT(*) FROM stores s WHERE s.org_id = o.id) AS store_count, o.created_at
    FROM organizations o
    JOIN organization_products op ON op.org_id = o.id
    JOIN platform_products pr ON pr.id = op.product_id
    LEFT JOIN product_plans pp ON pp.id = op.plan_id
    LEFT JOIN users u ON u.id = o.owner_id
    WHERE (? IS NULL OR pr.key = ?) AND (? IS NULL OR op.status = ?)
      AND (? IS NULL OR o.name LIKE '%' || ? || '%' OR u.email LIKE '%' || ? || '%' OR o.slug LIKE '%' || ? || '%')
    ORDER BY o.created_at DESC
    LIMIT ? OFFSET ?`, [productKey, productKey, status, status, search, search, search, search, limit, offset]);
  return rows.map((r) => ({ ...r, is_sandbox: asBool(r.is_sandbox), seat_used: Number(r.seat_used), store_count: Number(r.store_count) }));
};

const getPlatformInventoryOverview: RpcHandler = async (a) => {
  await requirePlatformAdmin(a);
  const r = await one<Row>(a.db, `SELECT
      (SELECT COUNT(*) FROM products WHERE status != 'archived') AS total_products,
      (SELECT COUNT(*) FROM store_members WHERE status = 'active') AS total_staff,
      (SELECT COALESCE(SUM(stock_qty * cost_price), 0) FROM products WHERE status = 'active' AND track_inventory) AS inventory_value_cost,
      (SELECT COALESCE(SUM(stock_qty * selling_price), 0) FROM products WHERE status = 'active' AND track_inventory) AS inventory_value_retail`);
  // RETURNS TABLE: one row
  return [{
    total_products: Number(r!.total_products), total_staff: Number(r!.total_staff),
    inventory_value_cost: Number(r!.inventory_value_cost), inventory_value_retail: Number(r!.inventory_value_retail),
  }];
};

/** Postgres compared `created_at >= NULL`, which matches nothing */
function range(args: Record<string, unknown>): [string | null, string | null] {
  return [timestamp(args, 'p_date_from'), timestamp(args, 'p_date_to')];
}

const getPlatformRevenueSummary: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:view');
  const [from, to] = range(args);
  const r = await one<Row>(a.db, `SELECT
      COALESCE(SUM(CASE WHEN t.status = 'success' THEN t.amount END), 0) AS total_revenue,
      COUNT(*) AS transaction_count,
      COUNT(CASE WHEN t.status = 'success' THEN 1 END) AS successful_count,
      COUNT(CASE WHEN t.status = 'failed' THEN 1 END) AS failed_count
    FROM subscription_transactions t
    WHERE t.is_sandbox = 0 AND t.created_at >= ? AND t.created_at < ?`, [from, to]);
  return [{
    total_revenue: Number(r!.total_revenue), transaction_count: Number(r!.transaction_count),
    successful_count: Number(r!.successful_count), failed_count: Number(r!.failed_count),
  }];
};

const getPlatformRevenueByPlan: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:view');
  const [from, to] = range(args);
  const rows = await all<Row>(a.db, `SELECT sp.id AS plan_id, sp.name AS plan_name, COALESCE(SUM(t.amount), 0) AS revenue, COUNT(*) AS transaction_count
    FROM subscription_transactions t JOIN subscription_plans sp ON sp.id = t.plan_id
    WHERE t.status = 'success' AND t.is_sandbox = 0 AND t.created_at >= ? AND t.created_at < ?
    GROUP BY sp.id, sp.name ORDER BY SUM(t.amount) DESC`, [from, to]);
  return rows.map((r) => ({ ...r, revenue: Number(r.revenue), transaction_count: Number(r.transaction_count) }));
};

export const businessRpcs: Record<string, RpcHandler> = {
  list_platform_organizations: listPlatformOrganizations,
  get_platform_business: getPlatformBusiness,
  list_product_businesses: listProductBusinesses,
  get_platform_inventory_overview: getPlatformInventoryOverview,
  get_platform_revenue_summary: getPlatformRevenueSummary,
  get_platform_revenue_by_plan: getPlatformRevenueByPlan,
};
