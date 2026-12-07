-- Devices, POS payments (Moniepoint, OPay) and Usetally: the Postgres triggers
-- on devices, device_transactions, merchant_payment_attempts,
-- merchant_provider_connections, the Moniepoint reversal guard on sales and
-- refunds, and the Usetally outbox triggers on sales, as SQLite triggers.
-- (device_sessions, merchant_provider_events, merchant_registers and the
-- usetally_* tables only had handle_updated_at, which 0004_core.sql covers, and
-- block_writes_while_impersonating, which the Worker covers.)
--
-- Who is acting: (SELECT v FROM _ctx WHERE k = 'uid'), Postgres's auth.uid().

-- ---------- devices ----------

-- handle_device_registered_audit: the whole new row goes in the details
CREATE TRIGGER IF NOT EXISTS "devices_registered_audit" AFTER INSERT ON "devices" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'DEVICE_REGISTERED', 'device', NEW.id, NEW.name,
    json_object('id', NEW.id, 'store_id', NEW.store_id, 'name', NEW.name, 'type', NEW.type, 'provider', NEW.provider,
      'serial_number', NEW.serial_number, 'status', NEW.status, 'model', NEW.model, 'firmware_version', NEW.firmware_version,
      'connectivity', NEW.connectivity, 'battery_level', NEW.battery_level, 'last_seen_at', NEW.last_seen_at,
      'metadata', json(COALESCE(NEW.metadata, '{}')), 'created_by', NEW.created_by, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at,
      'register_id', NEW.register_id, 'is_default_payment_terminal', json(CASE WHEN NEW.is_default_payment_terminal THEN 'true' ELSE 'false' END),
      'provider_verified_at', NEW.provider_verified_at));
END;

-- handle_device_status_changed_audit
CREATE TRIGGER IF NOT EXISTS "devices_status_changed_audit" AFTER UPDATE ON "devices" FOR EACH ROW
WHEN OLD.status IS NOT NEW.status
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes)
  VALUES ((SELECT v FROM _ctx WHERE k = 'uid'), (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'DEVICE_STATUS_CHANGED', 'device', NEW.id, NEW.name,
    json_object('before', OLD.status, 'after', NEW.status));
END;

-- ---------- device_transactions ----------

-- handle_device_transaction_recorded_audit
CREATE TRIGGER IF NOT EXISTS "device_transactions_recorded_audit" AFTER INSERT ON "device_transactions" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'DEVICE_TRANSACTION_RECORDED', 'device_transaction', NEW.id,
    (SELECT name FROM devices WHERE id = NEW.device_id),
    json_object('transaction_type', NEW.transaction_type, 'amount', NEW.amount, 'status', NEW.status),
    json_object('device_id', NEW.device_id, 'sale_id', NEW.sale_id));
END;

-- handle_device_transaction_status_changed_audit: the person acting, else who recorded it
CREATE TRIGGER IF NOT EXISTS "device_transactions_status_changed_audit" AFTER UPDATE ON "device_transactions" FOR EACH ROW
WHEN OLD.status IS NOT NEW.status
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
  VALUES (COALESCE((SELECT v FROM _ctx WHERE k = 'uid'), NEW.created_by), (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id,
    'DEVICE_TRANSACTION_STATUS_CHANGED', 'device_transaction', NEW.id, (SELECT name FROM devices WHERE id = NEW.device_id),
    json_object('before', OLD.status, 'after', NEW.status),
    json_object('transaction_type', NEW.transaction_type, 'external_ref', NEW.external_ref));
END;

-- ---------- merchant_payment_attempts ----------

-- audit_merchant_payment_attempt: on insert (by whoever started it) and on each status change (no actor)
CREATE TRIGGER IF NOT EXISTS "merchant_payment_attempts_created_audit" AFTER INSERT ON "merchant_payment_attempts" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.initiated_by, NEW.org_id, NEW.store_id,
    CASE NEW.status WHEN 'created' THEN 'PAYMENT_INITIATED' WHEN 'pending' THEN 'PAYMENT_REQUEST_SENT' WHEN 'successful' THEN 'PAYMENT_CONFIRMED'
      WHEN 'failed' THEN 'PAYMENT_FAILED' WHEN 'cancelled' THEN 'PAYMENT_CANCELLED' ELSE 'PAYMENT_' || upper(NEW.status) END,
    'merchant_payment_attempt', NEW.id, NEW.merchant_reference,
    json_object('provider', NEW.provider, 'sale_id', NEW.sale_id, 'terminal_id', NEW.terminal_id, 'status', NEW.status,
      'amount', NEW.expected_amount, 'environment', NEW.environment));
END;

CREATE TRIGGER IF NOT EXISTS "merchant_payment_attempts_status_audit" AFTER UPDATE OF status ON "merchant_payment_attempts" FOR EACH ROW
WHEN OLD.status IS NOT NEW.status
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NULL, NEW.org_id, NEW.store_id,
    CASE NEW.status WHEN 'created' THEN 'PAYMENT_INITIATED' WHEN 'pending' THEN 'PAYMENT_REQUEST_SENT' WHEN 'successful' THEN 'PAYMENT_CONFIRMED'
      WHEN 'failed' THEN 'PAYMENT_FAILED' WHEN 'cancelled' THEN 'PAYMENT_CANCELLED' ELSE 'PAYMENT_' || upper(NEW.status) END,
    'merchant_payment_attempt', NEW.id, NEW.merchant_reference,
    json_object('provider', NEW.provider, 'sale_id', NEW.sale_id, 'terminal_id', NEW.terminal_id, 'status', NEW.status,
      'amount', NEW.expected_amount, 'environment', NEW.environment));
END;

-- ---------- merchant_provider_connections ----------

-- audit_merchant_provider_connection: on insert, and whenever status or the credential is written
CREATE TRIGGER IF NOT EXISTS "merchant_provider_connections_created_audit" AFTER INSERT ON "merchant_provider_connections" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.updated_by, NEW.org_id, CASE WHEN NEW.status = 'disconnected' THEN 'MONIEPOINT_DISCONNECTED' ELSE 'MONIEPOINT_CONFIGURED' END,
    'merchant_provider_connection', NEW.id, NEW.provider,
    json_object('environment', NEW.environment, 'status', NEW.status, 'auth_mode', NEW.auth_mode));
END;

CREATE TRIGGER IF NOT EXISTS "merchant_provider_connections_changed_audit" AFTER UPDATE OF status, credential_ciphertext ON "merchant_provider_connections" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.updated_by, NEW.org_id, CASE WHEN NEW.status = 'disconnected' THEN 'MONIEPOINT_DISCONNECTED' ELSE 'MONIEPOINT_CONFIGURED' END,
    'merchant_provider_connection', NEW.id, NEW.provider,
    json_object('environment', NEW.environment, 'status', NEW.status, 'auth_mode', NEW.auth_mode));
END;

-- ---------- Moniepoint reversal guard (guard_moniepoint_sale_reversal) ----------

-- A sale paid on a Moniepoint terminal can't be voided or refunded inside TrackOja:
-- the money has to be returned on Moniepoint's side first.
CREATE TRIGGER IF NOT EXISTS "sales_guard_moniepoint_void" BEFORE UPDATE OF status ON "sales" FOR EACH ROW
WHEN OLD.status = 'completed' AND NEW.status = 'voided'
  AND EXISTS (SELECT 1 FROM sale_payments WHERE sale_id = OLD.id AND provider = 'moniepoint')
BEGIN
  SELECT RAISE(ABORT, 'A paid Moniepoint sale cannot be voided without payment reconciliation');
END;

CREATE TRIGGER IF NOT EXISTS "refunds_guard_moniepoint" BEFORE INSERT ON "refunds" FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM sale_payments WHERE sale_id = NEW.sale_id AND provider = 'moniepoint')
BEGIN
  SELECT RAISE(ABORT, 'Moniepoint refunds must be confirmed outside TrackOja before they can be recorded');
END;

-- ---------- Usetally ----------

-- usetally_sale_payload: what Usetally gets for a sale, amounts in kobo. One
-- place for the shape: the triggers below and the usetally_sale_payload call
-- both read it from here.
CREATE VIEW IF NOT EXISTS "usetally_sale_payloads" AS
SELECT s.id AS sale_id, json_object(
  'id', s.id,
  'number', s.sale_number,
  'created_at', strftime('%Y-%m-%dT%H:%M:%SZ', COALESCE(s.created_at, 'now')),
  'currency', COALESCE(NULLIF(st.currency, ''), 'NGN'),
  'store', json_object('id', st.id, 'name', st.name),
  'cashier', COALESCE((SELECT NULLIF(trim(COALESCE(u.first_name, '') || CASE WHEN u.first_name IS NOT NULL AND u.last_name IS NOT NULL THEN ' ' ELSE '' END || COALESCE(u.last_name, '')), '')
    FROM users u WHERE u.id = s.created_by), 'Staff member'),
  'customer', json(COALESCE(
    (SELECT json_object('name', c.name, 'phone', COALESCE(c.phone, ''), 'email', COALESCE(c.email, '')) FROM customers c WHERE c.id = s.customer_id),
    CASE WHEN NULLIF(trim(s.customer_name), '') IS NOT NULL OR NULLIF(trim(s.customer_phone), '') IS NOT NULL
      THEN json_object('name', COALESCE(NULLIF(trim(s.customer_name), ''), 'Walk-in customer'), 'phone', COALESCE(s.customer_phone, ''), 'email', '') END)),
  'items', json((SELECT COALESCE(json_group_array(json(x.item)), '[]') FROM (
    SELECT json_object(
      'product_id', si.product_id,
      'name', CASE WHEN si.pack_qty IS NOT NULL THEN si.product_name || ' (' || si.pack_name || ' of '
        || CASE WHEN si.pack_size = CAST(si.pack_size AS INTEGER) THEN CAST(CAST(si.pack_size AS INTEGER) AS TEXT) ELSE CAST(si.pack_size AS TEXT) END || ')' ELSE si.product_name END,
      'sku', COALESCE(si.sku, ''),
      'quantity', CASE WHEN COALESCE(si.pack_qty, si.quantity) = CAST(COALESCE(si.pack_qty, si.quantity) AS INTEGER)
        THEN CAST(COALESCE(si.pack_qty, si.quantity) AS INTEGER) ELSE COALESCE(si.pack_qty, si.quantity) END,
      'unit_price_minor', CAST(round(COALESCE(si.pack_price, si.unit_price, 0) * 100) AS INTEGER),
      'discount_minor', CAST(round(COALESCE(si.discount_amount, 0) * 100) AS INTEGER),
      'tax_minor', CAST(round(COALESCE(si.tax_amount, 0) * 100) AS INTEGER),
      'line_total_minor', CAST(round(COALESCE(si.line_total, 0) * 100) AS INTEGER)) AS item
    FROM sale_items si WHERE si.sale_id = s.id ORDER BY si.created_at, si.rowid) x)),
  'subtotal_minor', CAST(round(COALESCE(s.subtotal, 0) * 100) AS INTEGER),
  'discount_minor', CAST(round(COALESCE(s.discount_total, 0) * 100) AS INTEGER),
  'tax_minor', CAST(round(COALESCE(s.tax_total, 0) * 100) AS INTEGER),
  'total_minor', CAST(round(COALESCE(s.total, 0) * 100) AS INTEGER),
  -- Rejected payments never happened; pending (unverified) transfers are sent
  -- as recorded, which is how TrackOja's own sales totals treat them.
  'payments', json((SELECT COALESCE(json_group_array(json(x.payment)), '[]') FROM (
    SELECT json_object(
      'method', CASE WHEN sp.method IN ('cash', 'card', 'transfer', 'credit') THEN sp.method ELSE 'other' END,
      'amount_minor', CAST(round(COALESCE(sp.amount, 0) * 100) AS INTEGER),
      'reference', COALESCE(sp.reference, '')) AS payment
    FROM sale_payments sp WHERE sp.sale_id = s.id AND sp.verification_status <> 'rejected' ORDER BY sp.created_at, sp.rowid) x)),
  'change_minor', CAST(round(COALESCE(s.change_due, 0) * 100) AS INTEGER)
) AS payload
FROM sales s LEFT JOIN stores st ON st.id = s.store_id;

-- usetally_enqueue_sale_change. Postgres ran this at commit (a deferred
-- trigger), when the sale's lines, payments and totals were all saved. SQLite
-- has no deferred triggers, so the sale is queued as soon as it is completed
-- and the "refresh" triggers below rebuild its payload as the rest of the same
-- checkout is written (lines, payments, totals). Once a send has been tried
-- (attempts > 0) or the row has left 'pending', the payload stays as it is.
CREATE TRIGGER IF NOT EXISTS "sales_usetally_enqueue_insert" AFTER INSERT ON "sales" FOR EACH ROW
WHEN NEW.status IN ('completed', 'voided')
  AND EXISTS (SELECT 1 FROM usetally_links WHERE store_id = NEW.store_id AND status = 'active')
BEGIN
  INSERT OR IGNORE INTO usetally_outbox (store_id, sale_id, kind, payload)
  SELECT NEW.store_id, NEW.id, 'sale', p.payload FROM usetally_sale_payloads p
  WHERE p.sale_id = NEW.id AND NEW.status = 'completed';
  -- only a sale that was queued for Usetally needs a void there
  INSERT OR IGNORE INTO usetally_outbox (store_id, sale_id, kind, payload)
  SELECT NEW.store_id, NEW.id, 'void', json_object('reason', COALESCE(NULLIF(trim(NEW.void_reason), ''), 'Voided in TrackOja'))
  WHERE NEW.status = 'voided' AND EXISTS (SELECT 1 FROM usetally_outbox WHERE sale_id = NEW.id AND kind = 'sale');
END;

CREATE TRIGGER IF NOT EXISTS "sales_usetally_enqueue_status" AFTER UPDATE OF status ON "sales" FOR EACH ROW
WHEN OLD.status IS NOT NEW.status AND NEW.status IN ('completed', 'voided')
  AND EXISTS (SELECT 1 FROM usetally_links WHERE store_id = NEW.store_id AND status = 'active')
BEGIN
  INSERT OR IGNORE INTO usetally_outbox (store_id, sale_id, kind, payload)
  SELECT NEW.store_id, NEW.id, 'sale', p.payload FROM usetally_sale_payloads p
  WHERE p.sale_id = NEW.id AND NEW.status = 'completed';
  INSERT OR IGNORE INTO usetally_outbox (store_id, sale_id, kind, payload)
  SELECT NEW.store_id, NEW.id, 'void', json_object('reason', COALESCE(NULLIF(trim(NEW.void_reason), ''), 'Voided in TrackOja'))
  WHERE NEW.status = 'voided' AND EXISTS (SELECT 1 FROM usetally_outbox WHERE sale_id = NEW.id AND kind = 'sale');
END;

-- Refresh a queued, not yet tried sale's payload when its totals, lines or payments are written
CREATE TRIGGER IF NOT EXISTS "sales_usetally_refresh" AFTER UPDATE ON "sales" FOR EACH ROW
WHEN NEW.status = 'completed'
  AND EXISTS (SELECT 1 FROM usetally_outbox WHERE sale_id = NEW.id AND kind = 'sale' AND status = 'pending' AND attempts = 0)
BEGIN
  UPDATE usetally_outbox SET payload = (SELECT payload FROM usetally_sale_payloads WHERE sale_id = NEW.id)
  WHERE sale_id = NEW.id AND kind = 'sale' AND status = 'pending' AND attempts = 0;
END;

CREATE TRIGGER IF NOT EXISTS "sale_items_usetally_refresh" AFTER INSERT ON "sale_items" FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM usetally_outbox WHERE sale_id = NEW.sale_id AND kind = 'sale' AND status = 'pending' AND attempts = 0)
BEGIN
  UPDATE usetally_outbox SET payload = (SELECT payload FROM usetally_sale_payloads WHERE sale_id = NEW.sale_id)
  WHERE sale_id = NEW.sale_id AND kind = 'sale' AND status = 'pending' AND attempts = 0;
END;

CREATE TRIGGER IF NOT EXISTS "sale_payments_usetally_refresh" AFTER INSERT ON "sale_payments" FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM usetally_outbox WHERE sale_id = NEW.sale_id AND kind = 'sale' AND status = 'pending' AND attempts = 0)
BEGIN
  UPDATE usetally_outbox SET payload = (SELECT payload FROM usetally_sale_payloads WHERE sale_id = NEW.sale_id)
  WHERE sale_id = NEW.sale_id AND kind = 'sale' AND status = 'pending' AND attempts = 0;
END;
