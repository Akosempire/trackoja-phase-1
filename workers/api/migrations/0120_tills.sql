-- Tills area: customers and their credit and loyalty ledgers.
-- SQLite forms of the Postgres triggers on customers (guard_customer_wholesaler
-- and the created, updated and deleted audit rows), customer_credit_transactions
-- and customer_loyalty_transactions (the adjusted audit rows).
-- till_sessions, till_cash_movements, till_acting_cashiers and store_settings
-- had no triggers besides updated_at (0004_core.sql) and the support-session
-- block (guardWrite and query.ts), so there is nothing for them here.
--
-- The audit rows only run when someone is acting (_ctx 'uid' is set: TrackOja's
-- own code or a direct write from the app). A write with no acting user is a
-- system copy (data import, test setup), as in 0110_team.sql, and copying
-- existing customers in doesn't make a second set of audit rows.

-- ---------- customers ----------

-- guard_customer_wholesaler: only someone with price:edit in the branch marks a
-- customer as a wholesaler. user_has_permission(auth.uid(), ...) counts the
-- cashier acting on a shared till account, and is false in a business whose
-- trial ended without payment.
CREATE TRIGGER IF NOT EXISTS "tills_customers_wholesaler_insert" BEFORE INSERT ON "customers" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
  AND NEW.is_wholesaler
  AND NOT (
    EXISTS (
      SELECT 1 FROM store_members sm JOIN role_permissions rp ON rp.role_id = sm.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE sm.store_id = NEW.store_id AND sm.status = 'active' AND p.name = 'price:edit'
        AND sm.user_id = COALESCE(
          (SELECT a.cashier_id FROM till_acting_cashiers a JOIN stores s1 ON s1.id = a.store_id JOIN stores s2 ON s2.id = NEW.store_id AND s2.org_id = s1.org_id
           WHERE a.account_id = (SELECT v FROM _ctx WHERE k = 'uid') AND a.cashier_id <> a.account_id
           ORDER BY a.set_at DESC LIMIT 1),
          (SELECT v FROM _ctx WHERE k = 'uid')))
    AND NOT EXISTS (
      SELECT 1 FROM stores s JOIN organization_products op ON op.org_id = s.org_id JOIN platform_products pp ON pp.id = op.product_id AND pp.key = 'trackoja'
      WHERE s.id = NEW.store_id AND op.source = 'trial' AND op.trial_started_at IS NOT NULL
        AND NOT (
          (op.status = 'active' AND (op.expires_at IS NULL OR op.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
          OR (op.status = 'trialing' AND op.trial_ends_at IS NOT NULL
              AND (op.trial_ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                   OR COALESCE((SELECT CASE WHEN json_valid(ps.value) THEN json_extract(ps.value, '$') ELSE ps.value END FROM platform_settings ps WHERE ps.key = 'billing.payment_system'), 'DISABLED') <> 'LIVE'))))
  )
BEGIN
  SELECT RAISE(ABORT, 'Only an owner or manager can mark a customer as a wholesaler');
END;

CREATE TRIGGER IF NOT EXISTS "tills_customers_wholesaler_update" BEFORE UPDATE OF is_wholesaler ON "customers" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
  AND NEW.is_wholesaler IS NOT OLD.is_wholesaler
  AND NOT (
    EXISTS (
      SELECT 1 FROM store_members sm JOIN role_permissions rp ON rp.role_id = sm.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE sm.store_id = NEW.store_id AND sm.status = 'active' AND p.name = 'price:edit'
        AND sm.user_id = COALESCE(
          (SELECT a.cashier_id FROM till_acting_cashiers a JOIN stores s1 ON s1.id = a.store_id JOIN stores s2 ON s2.id = NEW.store_id AND s2.org_id = s1.org_id
           WHERE a.account_id = (SELECT v FROM _ctx WHERE k = 'uid') AND a.cashier_id <> a.account_id
           ORDER BY a.set_at DESC LIMIT 1),
          (SELECT v FROM _ctx WHERE k = 'uid')))
    AND NOT EXISTS (
      SELECT 1 FROM stores s JOIN organization_products op ON op.org_id = s.org_id JOIN platform_products pp ON pp.id = op.product_id AND pp.key = 'trackoja'
      WHERE s.id = NEW.store_id AND op.source = 'trial' AND op.trial_started_at IS NOT NULL
        AND NOT (
          (op.status = 'active' AND (op.expires_at IS NULL OR op.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
          OR (op.status = 'trialing' AND op.trial_ends_at IS NOT NULL
              AND (op.trial_ends_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                   OR COALESCE((SELECT CASE WHEN json_valid(ps.value) THEN json_extract(ps.value, '$') ELSE ps.value END FROM platform_settings ps WHERE ps.key = 'billing.payment_system'), 'DISABLED') <> 'LIVE'))))
  )
BEGIN
  SELECT RAISE(ABORT, 'Only an owner or manager can mark a customer as a wholesaler');
END;

-- handle_customer_created_audit: the whole new row, by whoever created it
CREATE TRIGGER IF NOT EXISTS "tills_customers_created_audit" AFTER INSERT ON "customers" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'CUSTOMER_CREATED', 'customer', NEW.id, NEW.name,
    json_object('id', NEW.id, 'store_id', NEW.store_id, 'name', NEW.name, 'phone', NEW.phone, 'email', NEW.email, 'address', NEW.address, 'notes', NEW.notes,
      'credit_limit', NEW.credit_limit, 'balance', NEW.balance, 'loyalty_points', NEW.loyalty_points,
      'is_active', json(CASE WHEN NEW.is_active IS NULL THEN 'null' WHEN NEW.is_active THEN 'true' ELSE 'false' END),
      'created_by', NEW.created_by, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at,
      'is_wholesaler', json(CASE WHEN NEW.is_wholesaler IS NULL THEN 'null' WHEN NEW.is_wholesaler THEN 'true' ELSE 'false' END)));
END;

-- handle_customer_updated_audit: the row before and after, without updated_at.
-- The updated_at stamp from 0004_core.sql is a second UPDATE of the row; it
-- changes nothing else, so it is skipped here (Postgres set updated_at before
-- the row was written and logged once).
CREATE TRIGGER IF NOT EXISTS "tills_customers_updated_audit" AFTER UPDATE ON "customers" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
  AND NOT (NEW.updated_at IS NOT OLD.updated_at
    AND NEW.id IS OLD.id AND NEW.store_id IS OLD.store_id AND NEW.name IS OLD.name AND NEW.phone IS OLD.phone AND NEW.email IS OLD.email
    AND NEW.address IS OLD.address AND NEW.notes IS OLD.notes AND NEW.credit_limit IS OLD.credit_limit AND NEW.balance IS OLD.balance
    AND NEW.loyalty_points IS OLD.loyalty_points AND NEW.is_active IS OLD.is_active AND NEW.created_by IS OLD.created_by
    AND NEW.created_at IS OLD.created_at AND NEW.is_wholesaler IS OLD.is_wholesaler)
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes)
  VALUES ((SELECT v FROM _ctx WHERE k = 'uid'), (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'CUSTOMER_UPDATED', 'customer', NEW.id, NEW.name,
    json_object(
      'before', json_object('id', OLD.id, 'store_id', OLD.store_id, 'name', OLD.name, 'phone', OLD.phone, 'email', OLD.email, 'address', OLD.address, 'notes', OLD.notes,
        'credit_limit', OLD.credit_limit, 'balance', OLD.balance, 'loyalty_points', OLD.loyalty_points,
        'is_active', json(CASE WHEN OLD.is_active IS NULL THEN 'null' WHEN OLD.is_active THEN 'true' ELSE 'false' END),
        'created_by', OLD.created_by, 'created_at', OLD.created_at,
        'is_wholesaler', json(CASE WHEN OLD.is_wholesaler IS NULL THEN 'null' WHEN OLD.is_wholesaler THEN 'true' ELSE 'false' END)),
      'after', json_object('id', NEW.id, 'store_id', NEW.store_id, 'name', NEW.name, 'phone', NEW.phone, 'email', NEW.email, 'address', NEW.address, 'notes', NEW.notes,
        'credit_limit', NEW.credit_limit, 'balance', NEW.balance, 'loyalty_points', NEW.loyalty_points,
        'is_active', json(CASE WHEN NEW.is_active IS NULL THEN 'null' WHEN NEW.is_active THEN 'true' ELSE 'false' END),
        'created_by', NEW.created_by, 'created_at', NEW.created_at,
        'is_wholesaler', json(CASE WHEN NEW.is_wholesaler IS NULL THEN 'null' WHEN NEW.is_wholesaler THEN 'true' ELSE 'false' END))));
END;

-- handle_customer_deleted_audit: the whole old row. When the customer goes
-- because its branch is being deleted, the branch is already gone, so the
-- audit row keeps no branch or business rather than stopping the delete.
CREATE TRIGGER IF NOT EXISTS "tills_customers_deleted_audit" AFTER DELETE ON "customers" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES ((SELECT v FROM _ctx WHERE k = 'uid'), (SELECT org_id FROM stores WHERE id = OLD.store_id), (SELECT id FROM stores WHERE id = OLD.store_id),
    'CUSTOMER_DELETED', 'customer', OLD.id, OLD.name,
    json_object('id', OLD.id, 'store_id', OLD.store_id, 'name', OLD.name, 'phone', OLD.phone, 'email', OLD.email, 'address', OLD.address, 'notes', OLD.notes,
      'credit_limit', OLD.credit_limit, 'balance', OLD.balance, 'loyalty_points', OLD.loyalty_points,
      'is_active', json(CASE WHEN OLD.is_active IS NULL THEN 'null' WHEN OLD.is_active THEN 'true' ELSE 'false' END),
      'created_by', OLD.created_by, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at,
      'is_wholesaler', json(CASE WHEN OLD.is_wholesaler IS NULL THEN 'null' WHEN OLD.is_wholesaler THEN 'true' ELSE 'false' END)));
END;

-- ---------- customer_credit_transactions ----------

-- handle_customer_credit_adjusted_audit: payments and adjustments only, as the
-- Postgres trigger's WHEN clause had it (sale_credit and sale_void rows are not
-- logged here)
CREATE TRIGGER IF NOT EXISTS "tills_credit_adjusted_audit" AFTER INSERT ON "customer_credit_transactions" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL AND NEW.type IN ('payment', 'adjustment')
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'CUSTOMER_CREDIT_ADJUSTED', 'customer', NEW.customer_id,
    (SELECT name FROM customers WHERE id = NEW.customer_id),
    json_object('type', NEW.type, 'amount', NEW.amount, 'balance_before', NEW.balance_before, 'balance_after', NEW.balance_after, 'notes', NEW.notes));
END;

-- ---------- customer_loyalty_transactions ----------

-- handle_customer_loyalty_adjusted_audit: redemptions and adjustments only, as
-- the Postgres trigger's WHEN clause had it (earn and void rows are not logged)
CREATE TRIGGER IF NOT EXISTS "tills_loyalty_adjusted_audit" AFTER INSERT ON "customer_loyalty_transactions" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL AND NEW.type IN ('redeem', 'adjustment')
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'CUSTOMER_LOYALTY_ADJUSTED', 'customer', NEW.customer_id,
    (SELECT name FROM customers WHERE id = NEW.customer_id),
    json_object('type', NEW.type, 'points', NEW.points, 'points_before', NEW.points_before, 'points_after', NEW.points_after, 'notes', NEW.notes));
END;
