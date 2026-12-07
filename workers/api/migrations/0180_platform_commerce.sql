-- Platform commerce: products, plans, plan versions, activation keys,
-- subscription adjustments and sandbox businesses.
-- The SQLite form of the Postgres triggers on these tables. The updated_at
-- triggers are in 0004_core.sql; the organizations triggers (new subscription,
-- new entitlement, row guard) belong to the team area (0110_team.sql).

-- ---------- product_plan_versions: refuse_plan_version_mutation ----------
-- A plan version is what a customer bought. It can never be deleted, and the
-- only change allowed is retiring it: status to 'retired' with an
-- effective_until, every other column unchanged.
-- Only checked when someone is acting (as the billing payment guard in
-- 0140_billing.sql is), so copying plan versions over from Supabase, and
-- maintenance run with no signed-in user, are never refused. Every named call
-- runs its writes with the acting user set.

CREATE TRIGGER IF NOT EXISTS commerce_plan_version_no_delete BEFORE DELETE ON product_plan_versions FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'Plan versions are immutable and cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS commerce_plan_version_no_update BEFORE UPDATE ON product_plan_versions FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL AND NOT (
  (NEW.status IS NOT OLD.status OR NEW.effective_until IS NOT OLD.effective_until)
  AND NEW.status = 'retired' AND NEW.effective_until IS NOT NULL
  AND NEW.id IS OLD.id AND NEW.plan_id IS OLD.plan_id AND NEW.product_id IS OLD.product_id
  AND NEW.version IS OLD.version AND NEW.plan_key IS OLD.plan_key AND NEW.display_name IS OLD.display_name
  AND NEW.description IS OLD.description AND NEW.billing_cycle IS OLD.billing_cycle
  AND NEW.amount_minor IS OLD.amount_minor AND NEW.setup_fee_minor IS OLD.setup_fee_minor
  AND NEW.currency IS OLD.currency AND NEW.trial_enabled IS OLD.trial_enabled AND NEW.trial_days IS OLD.trial_days
  AND NEW.features IS OLD.features AND NEW.limits IS OLD.limits AND NEW.entitlements IS OLD.entitlements
  AND NEW.activation_policy IS OLD.activation_policy AND NEW.effective_from IS OLD.effective_from
  AND NEW.metadata IS OLD.metadata AND NEW.created_by IS OLD.created_by AND NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'Plan versions are immutable; publish a new version');
END;

-- ---------- product_plans: snapshot_published_plan ----------
-- snapshot_product_plan_version: whenever a published, active, public plan is
-- written, each billing cycle that has a price gets a current version that
-- matches the plan. When the current version still matches, nothing happens;
-- when it differs, it is retired and the next version number is written.
-- Postgres fired on INSERT and on UPDATE OF the columns below; so does this.
-- The same statements run for 'monthly' (monthly_price) and 'annual'
-- (annual_price), once on insert and once on update: SQLite has no loops or
-- shared trigger functions.

CREATE TRIGGER IF NOT EXISTS commerce_plan_snapshot_insert AFTER INSERT ON product_plans FOR EACH ROW
WHEN NEW.published_at IS NOT NULL AND NEW.status = 'active' AND NEW.is_public = 1
BEGIN
  -- monthly: retire the current version when it no longer matches
  UPDATE product_plan_versions SET status = 'retired', effective_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE NEW.monthly_price IS NOT NULL AND plan_id = NEW.id AND billing_cycle = 'monthly' AND status = 'active' AND effective_until IS NULL
    AND NOT (amount_minor = CAST(round(NEW.monthly_price * 100) AS INTEGER)
      AND setup_fee_minor = CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER)
      AND display_name = NEW.name AND description IS NEW.description
      AND json(features) = json(COALESCE(NEW.features, '[]'))
      AND json(limits) = json_object('users', NEW.user_limit, 'stores', NEW.store_limit));
  INSERT INTO product_plan_versions (plan_id, product_id, version, plan_key, display_name, description,
    billing_cycle, amount_minor, setup_fee_minor, currency, features, limits, entitlements, activation_policy,
    effective_from, metadata, created_by)
  SELECT NEW.id, NEW.product_id,
    (SELECT COALESCE(MAX(version), 0) + 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'monthly'),
    NEW.key, NEW.name, NEW.description, 'monthly',
    CAST(round(NEW.monthly_price * 100) AS INTEGER), CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER),
    upper(NEW.currency), json(COALESCE(NEW.features, '[]')),
    json_object('users', NEW.user_limit, 'stores', NEW.store_limit),
    json_object('features', json(COALESCE(NEW.features, '[]'))),
    COALESCE((SELECT access_settings FROM platform_products WHERE id = NEW.product_id), '{}'),
    COALESCE(NEW.effective_from, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    json_object('source_plan_updated_at', NEW.updated_at),
    (SELECT v FROM _ctx WHERE k = 'uid')
  WHERE NEW.monthly_price IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'monthly' AND status = 'active' AND effective_until IS NULL);

  -- annual
  UPDATE product_plan_versions SET status = 'retired', effective_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE NEW.annual_price IS NOT NULL AND plan_id = NEW.id AND billing_cycle = 'annual' AND status = 'active' AND effective_until IS NULL
    AND NOT (amount_minor = CAST(round(NEW.annual_price * 100) AS INTEGER)
      AND setup_fee_minor = CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER)
      AND display_name = NEW.name AND description IS NEW.description
      AND json(features) = json(COALESCE(NEW.features, '[]'))
      AND json(limits) = json_object('users', NEW.user_limit, 'stores', NEW.store_limit));
  INSERT INTO product_plan_versions (plan_id, product_id, version, plan_key, display_name, description,
    billing_cycle, amount_minor, setup_fee_minor, currency, features, limits, entitlements, activation_policy,
    effective_from, metadata, created_by)
  SELECT NEW.id, NEW.product_id,
    (SELECT COALESCE(MAX(version), 0) + 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'annual'),
    NEW.key, NEW.name, NEW.description, 'annual',
    CAST(round(NEW.annual_price * 100) AS INTEGER), CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER),
    upper(NEW.currency), json(COALESCE(NEW.features, '[]')),
    json_object('users', NEW.user_limit, 'stores', NEW.store_limit),
    json_object('features', json(COALESCE(NEW.features, '[]'))),
    COALESCE((SELECT access_settings FROM platform_products WHERE id = NEW.product_id), '{}'),
    COALESCE(NEW.effective_from, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    json_object('source_plan_updated_at', NEW.updated_at),
    (SELECT v FROM _ctx WHERE k = 'uid')
  WHERE NEW.annual_price IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'annual' AND status = 'active' AND effective_until IS NULL);
END;

CREATE TRIGGER IF NOT EXISTS commerce_plan_snapshot_update
AFTER UPDATE OF name, description, monthly_price, annual_price, setup_fee, currency, user_limit, store_limit, features, status, is_public, published_at, effective_from
ON product_plans FOR EACH ROW
WHEN NEW.published_at IS NOT NULL AND NEW.status = 'active' AND NEW.is_public = 1
BEGIN
  -- monthly
  UPDATE product_plan_versions SET status = 'retired', effective_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE NEW.monthly_price IS NOT NULL AND plan_id = NEW.id AND billing_cycle = 'monthly' AND status = 'active' AND effective_until IS NULL
    AND NOT (amount_minor = CAST(round(NEW.monthly_price * 100) AS INTEGER)
      AND setup_fee_minor = CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER)
      AND display_name = NEW.name AND description IS NEW.description
      AND json(features) = json(COALESCE(NEW.features, '[]'))
      AND json(limits) = json_object('users', NEW.user_limit, 'stores', NEW.store_limit));
  INSERT INTO product_plan_versions (plan_id, product_id, version, plan_key, display_name, description,
    billing_cycle, amount_minor, setup_fee_minor, currency, features, limits, entitlements, activation_policy,
    effective_from, metadata, created_by)
  SELECT NEW.id, NEW.product_id,
    (SELECT COALESCE(MAX(version), 0) + 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'monthly'),
    NEW.key, NEW.name, NEW.description, 'monthly',
    CAST(round(NEW.monthly_price * 100) AS INTEGER), CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER),
    upper(NEW.currency), json(COALESCE(NEW.features, '[]')),
    json_object('users', NEW.user_limit, 'stores', NEW.store_limit),
    json_object('features', json(COALESCE(NEW.features, '[]'))),
    COALESCE((SELECT access_settings FROM platform_products WHERE id = NEW.product_id), '{}'),
    COALESCE(NEW.effective_from, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    json_object('source_plan_updated_at', NEW.updated_at),
    (SELECT v FROM _ctx WHERE k = 'uid')
  WHERE NEW.monthly_price IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'monthly' AND status = 'active' AND effective_until IS NULL);

  -- annual
  UPDATE product_plan_versions SET status = 'retired', effective_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE NEW.annual_price IS NOT NULL AND plan_id = NEW.id AND billing_cycle = 'annual' AND status = 'active' AND effective_until IS NULL
    AND NOT (amount_minor = CAST(round(NEW.annual_price * 100) AS INTEGER)
      AND setup_fee_minor = CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER)
      AND display_name = NEW.name AND description IS NEW.description
      AND json(features) = json(COALESCE(NEW.features, '[]'))
      AND json(limits) = json_object('users', NEW.user_limit, 'stores', NEW.store_limit));
  INSERT INTO product_plan_versions (plan_id, product_id, version, plan_key, display_name, description,
    billing_cycle, amount_minor, setup_fee_minor, currency, features, limits, entitlements, activation_policy,
    effective_from, metadata, created_by)
  SELECT NEW.id, NEW.product_id,
    (SELECT COALESCE(MAX(version), 0) + 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'annual'),
    NEW.key, NEW.name, NEW.description, 'annual',
    CAST(round(NEW.annual_price * 100) AS INTEGER), CAST(round(COALESCE(NEW.setup_fee, 0) * 100) AS INTEGER),
    upper(NEW.currency), json(COALESCE(NEW.features, '[]')),
    json_object('users', NEW.user_limit, 'stores', NEW.store_limit),
    json_object('features', json(COALESCE(NEW.features, '[]'))),
    COALESCE((SELECT access_settings FROM platform_products WHERE id = NEW.product_id), '{}'),
    COALESCE(NEW.effective_from, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    json_object('source_plan_updated_at', NEW.updated_at),
    (SELECT v FROM _ctx WHERE k = 'uid')
  WHERE NEW.annual_price IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM product_plan_versions WHERE plan_id = NEW.id AND billing_cycle = 'annual' AND status = 'active' AND effective_until IS NULL);
END;
