-- Billing area: subscriptions, subscription payments, invoices and receipts.
-- SQLite forms of the Postgres triggers on subscriptions and
-- subscription_transactions (billing_invoices, billing_invoice_lines and
-- billing_receipts had none; updated_at is done in 0004_core.sql).
--
-- The acting user is (SELECT v FROM _ctx WHERE k = 'uid'). Paystack's server
-- functions write with no acting user (the service role), and their writes must
-- still get the audit rows, invoice and receipt, so the UPDATE triggers here run
-- for every write. Copying old rows in only INSERTs, so it never fires them.

-- ---------- helper view (prefixed _billing_ so it never clashes) ----------

-- billing.payment_system as plain text ('DISABLED', 'TEST' or 'LIVE'). The value
-- is JSON text such as '"LIVE"'; a value that is not valid JSON is read as it is.
CREATE VIEW IF NOT EXISTS _billing_mode AS
  SELECT COALESCE(
    (SELECT CASE WHEN json_valid(ps.value) THEN json_extract(ps.value, '$') ELSE ps.value END
       FROM platform_settings ps WHERE ps.key = 'billing.payment_system'),
    'DISABLED') AS mode;

-- ---------- subscriptions ----------

-- handle_subscription_status_audit: every status change leaves an audit row,
-- in the name of the business owner
CREATE TRIGGER IF NOT EXISTS billing_subscription_status_audit AFTER UPDATE OF status ON subscriptions FOR EACH ROW
WHEN OLD.status IS NOT NEW.status
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, action, resource_type, resource_id, changes)
  VALUES ((SELECT owner_id FROM organizations WHERE id = NEW.org_id), NEW.org_id, 'SUBSCRIPTION_' || UPPER(NEW.status), 'subscription', NEW.id,
    json_object('from_status', OLD.status, 'to_status', NEW.status, 'plan_id', NEW.plan_id));
END;

-- ---------- subscription_transactions ----------

-- guard_subscription_payment_creation: no online payment while billing is
-- DISABLED; in TEST only a developer with an active grant, for a sandbox
-- business. Only checked when someone is acting, so copying old payments in is
-- never refused. One trigger, so the checks run in Postgres's order.
CREATE TRIGGER IF NOT EXISTS billing_txn_guard BEFORE INSERT ON subscription_transactions FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL AND (SELECT mode FROM _billing_mode) IN ('DISABLED', 'TEST')
BEGIN
  SELECT RAISE(ABORT, 'Online subscription payments are not available yet. Start a free trial')
  WHERE (SELECT mode FROM _billing_mode) = 'DISABLED';

  -- require_platform_permission('developer:access'): a platform admin on the
  -- roster has it when active and either super admin or granted it by name; the
  -- older is_platform_admin flag alone never includes it
  SELECT RAISE(ABORT, 'Permission denied: developer:access required')
  WHERE NOT EXISTS (
    SELECT 1 FROM platform_admins pa
    WHERE pa.user_id = (SELECT v FROM _ctx WHERE k = 'uid') AND pa.status = 'active'
      AND (pa.level = 'super_admin' OR EXISTS (
        SELECT 1 FROM platform_admin_permissions pp WHERE pp.user_id = pa.user_id AND pp.permission_key = 'developer:access')));

  -- developer_mode_enabled(auth.uid()): an active developer grant
  SELECT RAISE(ABORT, 'An active developer grant is required for test payments')
  WHERE NOT EXISTS (
    SELECT 1 FROM developer_access_grants g
    WHERE g.user_id = (SELECT v FROM _ctx WHERE k = 'uid') AND g.status = 'active'
      AND (g.expires_at IS NULL OR g.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));

  SELECT RAISE(ABORT, 'Test payments require a sandbox business')
  WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id = NEW.org_id AND is_sandbox = 1);
END;

-- TEST: the payment is marked as test data. Postgres changed NEW; SQLite can't,
-- so the row is corrected just after it is written (status is untouched, so the
-- status triggers below don't fire).
CREATE TRIGGER IF NOT EXISTS billing_txn_guard_test_mark AFTER INSERT ON subscription_transactions FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL AND (SELECT mode FROM _billing_mode) = 'TEST'
BEGIN
  UPDATE subscription_transactions SET is_test_data = 1, payment_mode = 'test' WHERE id = NEW.id;
END;

-- handle_subscription_transaction_status_audit: a payment that succeeds or
-- fails leaves an audit row, in the name of the business owner
CREATE TRIGGER IF NOT EXISTS billing_txn_status_audit AFTER UPDATE OF status ON subscription_transactions FOR EACH ROW
WHEN OLD.status IS NOT NEW.status AND NEW.status IN ('success', 'failed')
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, action, resource_type, resource_id, changes)
  VALUES ((SELECT owner_id FROM organizations WHERE id = NEW.org_id), NEW.org_id,
    CASE NEW.status WHEN 'success' THEN 'PAYMENT_SUCCEEDED' ELSE 'PAYMENT_FAILED' END,
    'subscription_transaction', NEW.id,
    json_object('from_status', OLD.status, 'to_status', NEW.status, 'reference', NEW.reference, 'amount', NEW.amount));
END;

-- on_verified_subscription_payment: when a plan-version payment first succeeds,
-- record the plan version on the subscription and entitlement, issue the paid
-- invoice with its lines, issue the receipt, and finish onboarding.
-- Numbers are INV-/RCT- + the UTC year and month + the first 10 characters of
-- the payment id, as in Postgres.
CREATE TRIGGER IF NOT EXISTS billing_txn_verified_payment AFTER UPDATE OF status ON subscription_transactions FOR EACH ROW
WHEN NEW.status = 'success' AND OLD.status IS NOT 'success' AND NEW.plan_version_id IS NOT NULL
BEGIN
  UPDATE subscriptions SET plan_version_id = NEW.plan_version_id WHERE id = NEW.subscription_id;

  UPDATE organization_products
  SET plan_version_id = NEW.plan_version_id,
      metadata = json_set(COALESCE(metadata, '{}'), '$.is_test_data', json(CASE WHEN NEW.is_test_data THEN 'true' ELSE 'false' END), '$.payment_reference', NEW.reference)
  WHERE org_id = NEW.org_id AND product_id = (SELECT product_id FROM product_plan_versions WHERE id = NEW.plan_version_id);

  -- ON CONFLICT (transaction_id) DO UPDATE SET paid_at: refresh an existing invoice, else issue one
  UPDATE billing_invoices SET paid_at = NEW.paid_at WHERE transaction_id = NEW.id;
  INSERT INTO billing_invoices (invoice_number, org_id, product_id, plan_version_id, transaction_id, billing_email,
    currency, subtotal_minor, total_minor, status, is_test_data, paid_at, metadata)
  SELECT 'INV-' || strftime('%Y%m', 'now') || '-' || upper(substr(replace(NEW.id, '-', ''), 1, 10)),
    NEW.org_id, v.product_id, NEW.plan_version_id, NEW.id, (SELECT billing_email FROM organizations WHERE id = NEW.org_id),
    NEW.currency, NEW.amount_minor, NEW.amount_minor, 'paid', NEW.is_test_data, NEW.paid_at,
    json_object('payment_mode', NEW.payment_mode, 'environment', NEW.environment, 'reference', NEW.reference)
  FROM (SELECT (SELECT product_id FROM product_plan_versions WHERE id = NEW.plan_version_id) AS product_id) v
  WHERE NOT EXISTS (SELECT 1 FROM billing_invoices WHERE transaction_id = NEW.id);

  INSERT INTO billing_invoice_lines (invoice_id, line_type, description, unit_amount_minor, total_amount_minor)
  SELECT i.id, 'subscription', (SELECT display_name || ' - ' || billing_cycle FROM product_plan_versions WHERE id = NEW.plan_version_id),
    NEW.recurring_amount_minor, NEW.recurring_amount_minor
  FROM billing_invoices i WHERE i.transaction_id = NEW.id;

  INSERT INTO billing_invoice_lines (invoice_id, line_type, description, unit_amount_minor, total_amount_minor)
  SELECT i.id, 'setup_fee', 'Setup fee', NEW.setup_fee_amount_minor, NEW.setup_fee_amount_minor
  FROM billing_invoices i WHERE i.transaction_id = NEW.id AND NEW.setup_fee_amount_minor > 0;

  -- ON CONFLICT (transaction_id) DO NOTHING
  INSERT INTO billing_receipts (receipt_number, invoice_id, transaction_id, org_id, amount_minor, currency,
    payment_mode, provider_reference, is_test_data, paid_at)
  SELECT 'RCT-' || strftime('%Y%m', 'now') || '-' || upper(substr(replace(NEW.id, '-', ''), 1, 10)),
    i.id, NEW.id, NEW.org_id, NEW.amount_minor, NEW.currency, NEW.payment_mode,
    COALESCE(NEW.provider_reference, NEW.gateway_reference), NEW.is_test_data, NEW.paid_at
  FROM billing_invoices i WHERE i.transaction_id = NEW.id
    AND NOT EXISTS (SELECT 1 FROM billing_receipts WHERE transaction_id = NEW.id);

  UPDATE onboarding_progress SET state = 'onboarding_completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), checkout_reference = NEW.reference
  WHERE user_id = NEW.created_by AND product_id = (SELECT product_id FROM product_plan_versions WHERE id = NEW.plan_version_id);
END;
