// Platform dashboard reads: users, audit trail, recent errors, health, time in
// the app and the overview numbers. Rewritten from list_platform_users,
// list_platform_audit_logs, list_platform_recent_errors,
// get_platform_system_health, get_platform_usage, get_platform_overview and
// get_platform_overview_v2.
import type { RpcHandler } from '../../data/rpc';
import { RpcError, all, lagosDate, num, one, type Args, type Row } from '../kit';
import {
  asBool, clockMs, entitlementAccessSql, fail, fullName, isoArg, loadPlatformMaps, needUser, nowOf, parseJson, pgTrim,
  redactSecretKeys, requirePlatformPermission, text,
} from './common';

const DAY = 86_400_000;

async function requirePlatformAdmin(a: Parameters<RpcHandler>[0]) {
  needUser(a);
  if (!(await a.isPlatformAdmin())) fail('Permission denied: platform admin required');
}

export const dashboardRpcs: Record<string, RpcHandler> = {
  async list_platform_users(a, args: Args) {
    await requirePlatformPermission(a, 'platform:manage_users');
    const productKey = text(args, 'p_product_key');
    // an unknown product key filters nothing, as in Postgres
    const productId = productKey == null ? null : (await one<{ id: string }>(a.db, 'SELECT id FROM platform_products WHERE key = ?', [productKey]))?.id ?? null;
    const search = text(args, 'p_search');
    const limit = args.p_limit == null ? 100 : Math.trunc(num(args, 'p_limit')!);
    const rows = await all<Row>(a.db, `SELECT u.id AS user_id, u.email, u.first_name, u.last_name, u.is_platform_admin, pa.level AS platform_level,
        o.id AS org_id, o.name AS org_name, o.is_sandbox, u.last_login_at, u.created_at,
        (SELECT r.name FROM store_members sm JOIN roles r ON r.id = sm.role_id WHERE sm.user_id = u.id AND sm.status = 'active' ORDER BY sm.created_at LIMIT 1) AS store_role
      FROM users u LEFT JOIN platform_admins pa ON pa.user_id = u.id LEFT JOIN organizations o ON o.id = u.current_org_id
      WHERE (?1 IS NULL OR u.email LIKE '%' || ?1 || '%' OR COALESCE(u.first_name, '') LIKE '%' || ?1 || '%' OR COALESCE(u.last_name, '') LIKE '%' || ?1 || '%')
        AND (?2 IS NULL OR EXISTS (SELECT 1 FROM organization_products op WHERE op.org_id = o.id AND op.product_id = ?2) OR u.is_platform_admin = 1)
      ORDER BY u.created_at DESC LIMIT ?3`, [search, productId, limit]);

    // entitlements of the businesses on this page, with access worked out the Postgres way
    const orgIds = [...new Set(rows.map((r) => r.org_id).filter((x): x is string => x != null))];
    const products = new Map<string, Set<string>>();
    const seats = new Map<string, number | null>();
    if (orgIds.length) {
      const access = await entitlementAccessSql(a, 'op');
      for (let i = 0; i < orgIds.length; i += 80) {
        const chunk = orgIds.slice(i, i + 80);
        for (const e of await all<Row>(a.db, `SELECT op.org_id, op.product_id, pr.key, op.agreed_user_limit FROM organization_products op
          JOIN platform_products pr ON pr.id = op.product_id WHERE op.org_id IN (${chunk.map(() => '?').join(', ')}) AND ${access.sql}`, [...chunk, ...access.params])) {
          const org = String(e.org_id);
          if (!seats.has(org)) seats.set(org, null);
          if (e.agreed_user_limit != null) seats.set(org, Math.max(seats.get(org) ?? -Infinity, Number(e.agreed_user_limit)));
          if (productId == null || e.product_id === productId) {
            if (!products.has(org)) products.set(org, new Set());
            products.get(org)!.add(String(e.key));
          }
        }
      }
    }
    const maps = await loadPlatformMaps(a, rows.map((r) => String(r.user_id)));
    return rows.map((r) => {
      const org = r.org_id as string | null;
      return {
        user_id: r.user_id, email: r.email,
        // trim(first || ' ' || last), as the Postgres function built it
        full_name: pgTrim(`${r.first_name ?? ''} ${r.last_name ?? ''}`) || null,
        is_platform_admin: asBool(r.is_platform_admin), platform_level: r.platform_level ?? null,
        developer_mode: maps.developerMode(String(r.user_id)),
        org_id: org ?? null, org_name: r.org_name ?? null, is_sandbox: asBool(r.is_sandbox), store_role: r.store_role ?? null,
        entitled_products: org ? [...(products.get(org) ?? [])].sort() : [],
        seat_limit: org ? (seats.get(org) ?? null) : null,
        last_login_at: r.last_login_at ?? null, created_at: r.created_at,
      };
    });
  },

  async list_platform_audit_logs(a, args: Args) {
    // the audit trail needs its own permission; support staff keep access too
    try {
      await requirePlatformPermission(a, 'platform:view_audit');
    } catch (err) {
      if (!(await a.platformCan('platform:support'))) throw err;
    }
    const limit = Math.min(Math.max(Math.trunc(num(args, 'p_limit') ?? 50), 1), 200);
    const offset = Math.max(Math.trunc(num(args, 'p_offset') ?? 0), 0);
    const blankToNull = (v: string | null) => (v == null || pgTrim(v) === '' ? null : pgTrim(v));
    const action = blankToNull(text(args, 'p_action'));
    const rows = await all<Row>(a.db, `SELECT a.id, u.email AS actor_email, a.org_id, o.name AS org_name, a.action, a.resource_type, a.resource_id, a.resource_name,
        a.status, a.changes, a.details, a.created_at, count(*) OVER () AS total_count
      FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN organizations o ON o.id = a.org_id
      WHERE (?1 IS NULL OR a.actor_id = ?1) AND (?2 IS NULL OR a.org_id = ?2)
        AND (?3 IS NULL OR a.action LIKE '%' || ?3 || '%') AND (?4 IS NULL OR a.resource_type = ?4) AND (?5 IS NULL OR a.status = ?5)
        AND (?6 IS NULL OR a.created_at >= ?6) AND (?7 IS NULL OR a.created_at <= ?7)
      ORDER BY a.created_at DESC LIMIT ?8 OFFSET ?9`,
    [text(args, 'p_actor_id'), text(args, 'p_org_id'), action, blankToNull(text(args, 'p_resource_type')), blankToNull(text(args, 'p_status')),
      isoArg(args.p_from), isoArg(args.p_to), limit, offset]);
    return rows.map((r) => ({
      ...r,
      changes: redactSecretKeys(parseJson(r.changes)),
      details: redactSecretKeys(parseJson(r.details)),
      total_count: Number(r.total_count),
    }));
  },

  async list_platform_recent_errors(a, args: Args) {
    await requirePlatformAdmin(a);
    // LIMIT NULL in Postgres means no limit
    const limit = args.p_limit === undefined ? 20 : args.p_limit === null ? -1 : Math.trunc(num(args, 'p_limit')!);
    if (limit < -1) throw new RpcError('LIMIT must not be negative', 400, '2201W');
    return all<Row>(a.db, `SELECT a.id, a.org_id, o.name AS org_name, u.email AS actor_email, a.action, a.resource_type, a.resource_name, a.status, a.created_at
      FROM audit_logs a LEFT JOIN organizations o ON o.id = a.org_id LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.status IN ('failed', 'attempted') ORDER BY a.created_at DESC LIMIT ?`, [limit]);
  },

  async get_platform_system_health(a) {
    await requirePlatformAdmin(a);
    const since = new Date(clockMs(a) - DAY).toISOString();
    const r = await one<Row>(a.db, `SELECT
      (SELECT COUNT(*) FROM audit_logs WHERE status = 'failed' AND created_at >= ?1) AS failed_audit_events_24h,
      (SELECT COUNT(*) FROM subscription_transactions WHERE status = 'failed' AND created_at >= ?1) AS failed_transactions_24h,
      (SELECT COUNT(*) FROM organizations WHERE billing_status = 'past_due') AS past_due_organizations,
      (SELECT COUNT(*) FROM organizations WHERE billing_status = 'suspended') AS suspended_organizations`, [since]);
    return [Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, Number(v)]))];
  },

  async get_platform_usage(a, args: Args) {
    await requirePlatformPermission(a, 'platform:view');
    const days = Math.min(Math.max(Math.trunc(num(args, 'p_days') ?? 30), 1), 90);
    const today = Date.parse(`${lagosDate(clockMs(a))}T00:00:00Z`);
    const since = new Date(today - (days - 1) * DAY).toISOString().slice(0, 10);
    const rows = await all<Row>(a.db, `SELECT u.user_id, u.store_id, s.name AS store, o.name AS business, u.day, u.area, u.seconds
      FROM (SELECT * FROM usage_daily WHERE day >= ? LIMIT 100000) u
      JOIN stores s ON s.id = u.store_id JOIN organizations o ON o.id = s.org_id`, [since]);
    return rows.map((r) => ({ ...r, seconds: Number(r.seconds) }));
  },

  /** Everything shops have done on TrackOja: people, sales, products and money. Test businesses don't count. */
  async get_platform_activity_totals(a) {
    await requirePlatformPermission(a, 'platform:view');
    const since = new Date(clockMs(a) - 30 * DAY).toISOString();
    const real = (alias: string) => `JOIN stores st ON st.id = ${alias}.store_id JOIN organizations o ON o.id = st.org_id AND o.is_sandbox = 0`;
    const sold = `FROM sales s ${real('s')} WHERE s.status = 'completed'`;
    const r = await one<Row>(a.db, `SELECT
      (SELECT COUNT(DISTINCT sm.user_id) FROM store_members sm ${real('sm')} WHERE sm.status = 'active' AND sm.user_id IS NOT NULL) AS people,
      (SELECT COUNT(DISTINCT COALESCE(s.cashier_id, s.created_by)) ${sold} AND s.created_at >= ?1) AS people_selling_30d,
      (SELECT COUNT(*) ${sold}) AS sales_count,
      (SELECT COUNT(*) ${sold} AND s.created_at >= ?1) AS sales_count_30d,
      (SELECT COALESCE(SUM(s.total - COALESCE(s.refunded_amount, 0)), 0) ${sold}) AS money_processed,
      (SELECT COALESCE(SUM(s.total - COALESCE(s.refunded_amount, 0)), 0) ${sold} AND s.created_at >= ?1) AS money_processed_30d,
      (SELECT COUNT(*) FROM products p ${real('p')} WHERE p.status = 'active') AS products`, [since]);
    return [Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, Number(v)]))];
  },

  /** What each business has done: sales, money, products, last sale, last sign-in, owner's phone. One business or all. */
  async get_platform_business_activity(a, args: Args) {
    await requirePlatformPermission(a, 'platform:view');
    const since = new Date(clockMs(a) - 30 * DAY).toISOString();
    const orgId = text(args, 'p_org_id');
    const rows = await all<Row>(a.db, `SELECT o.id AS org_id,
        COALESCE(sa.n, 0) AS sales_count, COALESCE(sa.n30, 0) AS sales_count_30d,
        COALESCE(sa.money, 0) AS money_processed, COALESCE(sa.money30, 0) AS money_processed_30d,
        COALESCE(pr.n, 0) AS products, sa.last_at AS last_sale_at, seen.last_at AS last_seen_at,
        COALESCE(NULLIF(trim(ou.phone), ''),
          (SELECT NULLIF(trim(st.phone), '') FROM stores st WHERE st.org_id = o.id AND NULLIF(trim(st.phone), '') IS NOT NULL ORDER BY st.created_at LIMIT 1)) AS owner_phone
      FROM organizations o
      LEFT JOIN users ou ON ou.id = o.owner_id
      LEFT JOIN (SELECT st.org_id, COUNT(*) AS n, SUM(s.created_at >= ?1) AS n30,
          SUM(s.total - COALESCE(s.refunded_amount, 0)) AS money,
          SUM(CASE WHEN s.created_at >= ?1 THEN s.total - COALESCE(s.refunded_amount, 0) ELSE 0 END) AS money30,
          MAX(s.created_at) AS last_at
        FROM sales s JOIN stores st ON st.id = s.store_id WHERE s.status = 'completed' GROUP BY st.org_id) sa ON sa.org_id = o.id
      LEFT JOIN (SELECT st.org_id, COUNT(*) AS n FROM products p JOIN stores st ON st.id = p.store_id WHERE p.status = 'active' GROUP BY st.org_id) pr ON pr.org_id = o.id
      LEFT JOIN (SELECT st.org_id, MAX(u.last_login_at) AS last_at FROM store_members sm JOIN stores st ON st.id = sm.store_id
          JOIN users u ON u.id = sm.user_id GROUP BY st.org_id) seen ON seen.org_id = o.id
      WHERE ?2 IS NULL OR o.id = ?2`, [since, orgId]);
    const nums = ['sales_count', 'sales_count_30d', 'money_processed', 'money_processed_30d', 'products'];
    return rows.map((r) => ({ ...r, ...Object.fromEntries(nums.map((k) => [k, Number(r[k] ?? 0)])) }));
  },

  async get_platform_overview(a) {
    await requirePlatformAdmin(a);
    const since = new Date(clockMs(a) - 30 * DAY).toISOString();
    const r = await one<Row>(a.db, `SELECT
      (SELECT COUNT(*) FROM organizations) AS total_organizations,
      (SELECT COUNT(*) FROM organizations WHERE created_at >= ?) AS new_organizations_30d,
      (SELECT COUNT(*) FROM stores) AS total_stores,
      (SELECT COUNT(*) FROM stores WHERE status = 'active') AS active_stores,
      (SELECT COUNT(*) FROM users) AS total_users,
      (SELECT COUNT(*) FROM subscriptions WHERE status = 'trialing') AS trialing_subscriptions,
      (SELECT COUNT(*) FROM subscriptions WHERE status = 'active') AS active_subscriptions,
      (SELECT COUNT(*) FROM organizations WHERE billing_status = 'past_due') AS past_due_organizations`, [since]);
    return [Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, Number(v)]))];
  },

  async get_platform_overview_v2(a, args: Args) {
    await requirePlatformPermission(a, 'platform:view');
    const productKey = text(args, 'p_product_key');
    let productId: string | null = null;
    if (productKey != null) {
      productId = (await one<{ id: string }>(a.db, 'SELECT id FROM platform_products WHERE key = ?', [productKey]))?.id ?? null;
      if (productId == null) fail(`Unknown product: ${productKey}`);
    }
    const now = nowOf(a);
    const in30 = new Date(clockMs(a) + 30 * DAY).toISOString();
    const ago30 = new Date(clockMs(a) - 30 * DAY).toISOString();
    const notLive = (await a.billing()).payment_system !== 'LIVE' ? 1 : 0;
    const ent = `(SELECT op.* FROM organization_products op JOIN organizations o ON o.id = op.org_id WHERE o.is_sandbox = 0 AND (?1 IS NULL OR op.product_id = ?1))`;
    const live = `st.is_sandbox = 0 AND st.is_test_data = 0 AND COALESCE(st.payment_mode, 'live') <> 'test' AND st.created_at >= ?4 AND (?1 IS NULL OR st.product_id = ?1)`;
    // product_entitlement_has_access for a trialing row
    const trialAccess = "(op.source = 'trial' AND op.trial_ends_at IS NOT NULL AND (op.trial_ends_at > ?2 OR ?5 = 1))";
    const r = await one<Row>(a.db, `SELECT
      (SELECT COUNT(DISTINCT op.org_id) FROM ${ent} op) AS total_businesses,
      (SELECT COUNT(*) FROM ${ent} op WHERE op.status = 'active') AS active_subscriptions,
      (SELECT COUNT(*) FROM ${ent} op WHERE (op.status = 'trialing' AND ${trialAccess}) OR (op.status = 'pending' AND op.source = 'trial' AND op.trial_ends_at > ?2)) AS trialing_subscriptions,
      (SELECT COUNT(*) FROM ${ent} op WHERE op.status = 'past_due') AS past_due_subscriptions,
      (SELECT COUNT(*) FROM ${ent} op WHERE op.status IN ('active', 'pending', 'trialing') AND op.expires_at IS NOT NULL AND op.expires_at BETWEEN ?2 AND ?3) AS expiring_within_30d,
      (SELECT COUNT(*) FROM subscription_transactions st WHERE ${live} AND st.status = 'failed') AS failed_payments_30d,
      (SELECT COALESCE(SUM(st.amount), 0) FROM subscription_transactions st WHERE ${live} AND st.status = 'success') AS revenue_30d,
      (SELECT COUNT(*) FROM organizations o WHERE o.is_sandbox = 1) AS sandbox_businesses`,
    [productId, now, in30, ago30, notLive]);
    return [Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, Number(v)]))];
  },
};
