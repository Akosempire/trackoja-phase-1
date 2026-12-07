// Products and plans on the platform dashboard: upsert_platform_product,
// list_platform_products, upsert_product_plan, publish_product_plan,
// list_product_plans, list_plan_revisions.
// Publishing a plan writes its plan versions through the snapshot trigger in
// migrations/0180_platform_commerce.sql, as Postgres did.
import type { RpcHandler } from '../../data/rpc';
import { Tx, all, fromDb, one, uuid, type Row } from '../kit';
import {
  audit, boolArg, fail, int, jsonArg, nowOf, numeric, parseJson, pgFmt, pgTrim, requirePlatformPermission, text, timestamp,
} from './common';

// ---------- products ----------

const upsertPlatformProduct: RpcHandler = async (a, args) => {
  const actor = await requirePlatformPermission(a, 'platform:manage_products');
  const key = text(args, 'p_key');
  const status = text(args, 'p_status', 'active');
  const visibility = text(args, 'p_visibility', 'public');
  if (key == null || pgTrim(key).length === 0) fail('Product key is required');
  // a NULL status or visibility passed these checks in Postgres and then hit NOT NULL
  if (status != null && !['active', 'inactive', 'internal'].includes(status)) fail(`Invalid product status: ${status}`);
  if (visibility != null && !['public', 'private', 'hidden'].includes(visibility)) fail(`Invalid product visibility: ${visibility}`);
  const accessSettings = jsonArg(args, 'p_access_settings');
  const sortOrder = int(args, 'p_sort_order');
  const k = pgTrim(key!);
  const now = nowOf(a);

  const tx = new Tx(a.db, actor);
  tx.sql(`INSERT INTO platform_products (id, key, name, tagline, description, status, visibility, onboarding_note, access_settings, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '{}'), COALESCE(?, 0))
    ON CONFLICT (key) DO UPDATE SET
      name = excluded.name, tagline = excluded.tagline, description = excluded.description, status = excluded.status,
      visibility = excluded.visibility, onboarding_note = excluded.onboarding_note,
      access_settings = COALESCE(?, platform_products.access_settings),
      sort_order = COALESCE(?, platform_products.sort_order), updated_at = ?`,
  uuid(), k, text(args, 'p_name'), text(args, 'p_tagline'), text(args, 'p_description'), status, visibility, text(args, 'p_onboarding_note'),
  accessSettings == null ? null : JSON.stringify(accessSettings), sortOrder,
  accessSettings == null ? null : JSON.stringify(accessSettings), sortOrder, now);
  tx.sql(`INSERT INTO audit_logs (actor_id, resource_type, resource_id, action, status, details)
    SELECT ?, 'platform_product', id, 'PRODUCT_SAVED', 'success', json_object('key', key, 'status', status, 'visibility', visibility)
    FROM platform_products WHERE key = ?`, actor, k);
  await tx.run();
  return one(a.db, 'SELECT * FROM platform_products WHERE key = ?', [k], 'platform_products');
};

const listPlatformProducts: RpcHandler = async (a) => {
  await requirePlatformPermission(a, 'platform:view');
  const rows = await all<Row>(a.db, `SELECT p.id, p.key, p.name, p.tagline, p.description, p.status, p.visibility,
      p.features, p.onboarding_note, p.access_settings,
      (SELECT COUNT(*) FROM product_plans pp WHERE pp.product_id = p.id) AS plan_count,
      (SELECT COUNT(*) FROM organization_products op WHERE op.product_id = p.id AND op.status IN ('active', 'pending', 'trialing')) AS business_count,
      p.sort_order, p.updated_at
    FROM platform_products p ORDER BY p.sort_order, p.name`);
  return rows.map((r) => fromDb('platform_products', r));
};

// ---------- plans ----------

/** The plan fields an edit journals (upsert_product_plan's previous/new values) */
const PLAN_EDIT_SQL = `json_object('name', name, 'monthly_price', monthly_price, 'annual_price', annual_price,
  'user_limit', user_limit, 'status', status, 'features', json(features), 'billing_cycle', billing_cycle,
  'setup_fee', setup_fee, 'trial_days', trial_days, 'store_limit', store_limit)`;

function planEditValues(p: Row): Row {
  return {
    name: p.name, monthly_price: p.monthly_price, annual_price: p.annual_price, user_limit: p.user_limit, status: p.status,
    features: parseJson(p.features), billing_cycle: p.billing_cycle, setup_fee: p.setup_fee, trial_days: p.trial_days, store_limit: p.store_limit,
  };
}

const upsertProductPlan: RpcHandler = async (a, args) => {
  const actor = await requirePlatformPermission(a, 'platform:manage_plans');
  const status = text(args, 'p_status', 'active');
  const monthly = numeric(args, 'p_monthly_price');
  const annual = numeric(args, 'p_annual_price');
  const userLimit = int(args, 'p_user_limit');
  const setupFee = numeric(args, 'p_setup_fee');
  const trialDays = int(args, 'p_trial_days', 0);
  const storeLimit = int(args, 'p_store_limit');
  const rawCycle = text(args, 'p_billing_cycle', 'monthly');
  const cycle = pgTrim(rawCycle == null || rawCycle === '' ? 'monthly' : rawCycle).toLowerCase();

  if (status != null && !['active', 'inactive', 'draft', 'retired'].includes(status)) fail(`Invalid plan status: ${status}`);
  if (monthly != null && monthly < 0) fail('Monthly price cannot be negative');
  if (annual != null && annual < 0) fail('Annual price cannot be negative');
  if (userLimit != null && userLimit !== -1 && userLimit < 1) fail('User limit must be positive, -1 for unlimited, or NULL for custom');
  if (setupFee != null && setupFee < 0) fail('Setup fee cannot be negative');
  if (trialDays != null && trialDays < 0) fail('Trial days cannot be negative');
  if (storeLimit != null && storeLimit !== -1 && storeLimit < 1) fail('Store limit must be positive, -1 for unlimited, or NULL for custom');
  if (!['monthly', 'annual', 'custom'].includes(cycle)) fail(`Invalid billing cycle: ${pgFmt(rawCycle)}`);

  const productKey = text(args, 'p_product_key');
  const planKey = text(args, 'p_plan_key');
  const product = await one<Row>(a.db, 'SELECT id FROM platform_products WHERE key = ?', [productKey]);
  if (!product) fail(`Unknown product: ${pgFmt(productKey)}`);
  const productId = String(product!.id);
  const existing = await one<Row>(a.db, 'SELECT * FROM product_plans WHERE product_id = ? AND key = ?', [productId, planKey]);
  const previous = existing ? planEditValues(existing) : null;

  const features = jsonArg(args, 'p_features');
  const featuresText = features == null ? null : JSON.stringify(features);
  const isDefault = boolArg(args, 'p_is_default', false);
  const isPublic = boolArg(args, 'p_is_public', true);
  const sortOrder = int(args, 'p_sort_order');
  const note = text(args, 'p_note');
  const now = nowOf(a);
  const planId = existing ? String(existing.id) : uuid();
  const values = [text(args, 'p_name'), text(args, 'p_description'), monthly, annual, userLimit];

  const tx = new Tx(a.db, actor);
  if (isDefault) tx.sql('UPDATE product_plans SET is_default = 0 WHERE product_id = ? AND is_default = 1 AND key <> ?', productId, planKey);
  // published_at and effective_from are left alone: a new plan starts as a
  // draft and an existing plan keeps its publication state
  const flag = (v: boolean | null) => (v == null ? null : v ? 1 : 0);
  if (existing) {
    tx.sql(`UPDATE product_plans SET name = ?, description = ?, monthly_price = ?, annual_price = ?, user_limit = ?,
        features = COALESCE(?, features), onboarding_note = ?, status = ?, is_default = ?, is_public = ?,
        sort_order = COALESCE(?, sort_order), billing_cycle = ?, setup_fee = ?, trial_days = ?, store_limit = ?, updated_at = ?
      WHERE id = ?`, ...values, featuresText, text(args, 'p_onboarding_note'), status, flag(isDefault), flag(isPublic),
    sortOrder, cycle, setupFee, trialDays ?? 0, storeLimit, now, planId);
  } else {
    tx.sql(`INSERT INTO product_plans (id, product_id, key, name, description, monthly_price, annual_price, user_limit,
        features, onboarding_note, status, is_default, is_public, sort_order, created_by, billing_cycle, setup_fee, trial_days, store_limit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '[]'), ?, ?, ?, ?, COALESCE(?, 0), ?, ?, ?, ?, ?)`,
    planId, productId, planKey, ...values, featuresText, text(args, 'p_onboarding_note'), status, flag(isDefault), flag(isPublic),
    sortOrder, actor, cycle, setupFee, trialDays ?? 0, storeLimit);
  }
  // the journal row: publication is journaled by publish_product_plan, not here
  tx.sql(`INSERT INTO product_plan_revisions (plan_id, product_id, changed_by, change_type, previous_values, new_values, note)
    SELECT id, product_id, ?, ?, ?, ${PLAN_EDIT_SQL}, ? FROM product_plans WHERE id = ?`,
  actor, existing ? 'updated' : 'created', previous == null ? null : JSON.stringify(previous), note, planId);
  audit(tx, {
    actor, action: existing ? 'PLAN_UPDATED' : 'PLAN_CREATED', resourceType: 'product_plan', resourceId: planId,
    details: { product_key: productKey, plan_key: planKey, billing_cycle: cycle, previous, note },
  });
  await tx.run();
  return one(a.db, 'SELECT * FROM product_plans WHERE id = ?', [planId], 'product_plans');
};

/** The publication fields publish_product_plan journals */
const PUBLISH_SQL = `json_object('status', status, 'is_public', json(CASE WHEN is_public THEN 'true' ELSE 'false' END),
  'published_at', published_at, 'effective_from', effective_from, 'monthly_price', monthly_price,
  'annual_price', annual_price, 'setup_fee', setup_fee, 'trial_days', trial_days)`;

const publishProductPlan: RpcHandler = async (a, args) => {
  const actor = await requirePlatformPermission(a, 'platform:manage_plans');
  const productKey = text(args, 'p_product_key');
  const planKey = text(args, 'p_plan_key');
  if (productKey == null || pgTrim(productKey) === '') fail(`Unknown product: ${productKey ?? '(none)'}`);
  const product = await one<Row>(a.db, 'SELECT id, key FROM platform_products WHERE key = ?', [pgTrim(productKey!)]);
  if (!product) fail(`Unknown product: ${productKey}`);
  const existing = await one<Row>(a.db, 'SELECT * FROM product_plans WHERE product_id = ? AND key = ?', [product!.id, planKey]);
  if (!existing) fail(`Unknown plan ${pgFmt(planKey)} for product ${product!.key}`);

  // "In the past" means a whole calendar day (UTC, as Supabase ran), not an instant
  const effective = timestamp(args, 'p_effective_from');
  const now = nowOf(a);
  if (effective != null && effective < `${now.slice(0, 10)}T00:00:00.000Z`) fail('The effective date cannot be in the past');

  const previous = {
    status: existing!.status, is_public: Boolean(existing!.is_public), published_at: existing!.published_at,
    effective_from: existing!.effective_from, monthly_price: existing!.monthly_price, annual_price: existing!.annual_price,
    setup_fee: existing!.setup_fee, trial_days: existing!.trial_days,
  };
  const planId = String(existing!.id);
  const note = text(args, 'p_note');

  const tx = new Tx(a.db, actor);
  tx.sql(`UPDATE product_plans SET status = 'active', published_at = COALESCE(published_at, ?), effective_from = COALESCE(?, ?), updated_at = ?
    WHERE id = ?`, now, effective, now, now, planId);
  tx.assertChanged(`Unknown plan ${pgFmt(planKey)} for product ${product!.key}`);
  tx.sql(`INSERT INTO product_plan_revisions (plan_id, product_id, changed_by, change_type, previous_values, new_values, note)
    SELECT id, ?, ?, 'published', ?, ${PUBLISH_SQL}, ? FROM product_plans WHERE id = ?`,
  product!.id, actor, JSON.stringify(previous), note, planId);
  // platform-scoped: no single business, so org_id stays NULL
  tx.sql(`INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
    SELECT ?, NULL, NULL, 'PLAN_PUBLISHED', 'product_plan', id, ? || '/' || key,
      json_object('previous', json(?), 'new', json_object('status', status, 'is_public', json(CASE WHEN is_public THEN 'true' ELSE 'false' END),
        'published_at', published_at, 'effective_from', effective_from)),
      json_object('product_key', ?, 'plan_key', key, 'plan_name', name, 'note', ?, 'already_published', json(?))
    FROM product_plans WHERE id = ?`,
  actor, product!.key, JSON.stringify(previous), product!.key, note, existing!.published_at != null ? 'true' : 'false', planId);
  await tx.run();
  return one(a.db, 'SELECT * FROM product_plans WHERE id = ?', [planId], 'product_plans');
};

const listProductPlans: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:view');
  const productKey = text(args, 'p_product_key');
  const rows = await all<Row>(a.db, `SELECT pp.id, pp.product_id, pr.key AS product_key, pr.name AS product_name, pp.key, pp.name, pp.description,
      pp.monthly_price, pp.annual_price, pp.currency, pp.user_limit, pp.features, pp.onboarding_note, pp.status,
      pp.is_default, pp.is_public, pp.sort_order,
      (SELECT COUNT(*) FROM organization_products op WHERE op.plan_id = pp.id AND op.status IN ('active', 'pending', 'trialing')) AS subscriber_count,
      pp.updated_at, pp.billing_cycle, pp.setup_fee, pp.trial_days, pp.store_limit, pp.published_at, pp.effective_from
    FROM product_plans pp JOIN platform_products pr ON pr.id = pp.product_id
    WHERE ? IS NULL OR pr.key = ?
    ORDER BY pr.sort_order, pp.sort_order, pp.name`, [productKey, productKey]);
  return rows.map((r) => fromDb('product_plans', r));
};

const listPlanRevisions: RpcHandler = async (a, args) => {
  await requirePlatformPermission(a, 'platform:view');
  const limit = int(args, 'p_limit', 50);
  const rows = await all<Row>(a.db, `SELECT r.id, r.change_type, r.previous_values, r.new_values, r.note, u.email AS changed_by_email, r.created_at
    FROM product_plan_revisions r LEFT JOIN users u ON u.id = r.changed_by
    WHERE r.plan_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`, [text(args, 'p_plan_id'), limit ?? 50]);
  return rows.map((r) => fromDb('product_plan_revisions', r));
};

export const catalogRpcs: Record<string, RpcHandler> = {
  upsert_platform_product: upsertPlatformProduct,
  list_platform_products: listPlatformProducts,
  upsert_product_plan: upsertProductPlan,
  publish_product_plan: publishProductPlan,
  list_product_plans: listProductPlans,
  list_plan_revisions: listPlanRevisions,
};
