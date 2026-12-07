-- Selling: the Postgres triggers on sales, sale_items, sale_payments, refunds,
-- products, product_categories and inventory_movements, as SQLite triggers.
-- (stock_lots and product_variants only had handle_updated_at and
-- block_writes_while_impersonating, which 0004_core.sql and the Worker cover.)
--
-- SQLite can't change NEW in a BEFORE trigger, so where Postgres filled in a
-- column before the insert (till_tag_sale, tag_movement_actor,
-- products_clear_carton) an AFTER trigger updates the row it just wrote.
-- Who is acting: (SELECT v FROM _ctx WHERE k = 'uid'); a change straight from
-- the app has (SELECT v FROM _ctx WHERE k = 'direct') = '1'; an action a
-- manager approved by PIN runs with (SELECT v FROM _ctx WHERE k = 'approved_as').
--
-- Not here, done in the Worker instead:
--   enforce_discount_limit (sales): create_sale checks the limit and takes the
--   manager's approval itself (rpc/selling/sale.ts). Any other path that sets a
--   sale's subtotal or discount_total must do the same check.

-- ---------- sales ----------

-- till_tag_sale: refuse a sale when the store requires an open till and none is open
CREATE TRIGGER IF NOT EXISTS "sales_till_required" BEFORE INSERT ON "sales" FOR EACH ROW
WHEN NEW.till_session_id IS NULL AND NEW.status IN ('completed', 'pending_payment')
  AND COALESCE((SELECT require_open_till FROM store_settings WHERE store_id = NEW.store_id), 0) = 1
  AND COALESCE(
    (SELECT id FROM till_sessions WHERE store_id = NEW.store_id AND status = 'open' AND opened_by = NEW.created_by LIMIT 1),
    (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM till_sessions WHERE store_id = NEW.store_id AND status = 'open')) IS NULL
BEGIN
  SELECT RAISE(ABORT, 'Open the till before selling (Till → Open till)');
END;

-- till_tag_sale: the sale belongs to the open till (the seller's own, else the
-- store's only one) and to the cashier acting on the account
CREATE TRIGGER IF NOT EXISTS "sales_till_tag" AFTER INSERT ON "sales" FOR EACH ROW
WHEN NEW.till_session_id IS NULL OR NEW.cashier_id IS NULL
BEGIN
  UPDATE "sales" SET
    till_session_id = COALESCE(NEW.till_session_id,
      (SELECT id FROM till_sessions WHERE store_id = NEW.store_id AND status = 'open' AND opened_by = NEW.created_by LIMIT 1),
      (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM till_sessions WHERE store_id = NEW.store_id AND status = 'open')),
    cashier_id = COALESCE(NEW.cashier_id,
      (SELECT cashier_id FROM till_acting_cashiers WHERE store_id = NEW.store_id AND account_id = NEW.created_by),
      NEW.created_by)
  WHERE id = NEW.id;
END;

-- handle_sale_created_audit: once the sale is paid (create_sale fills the totals after the lines)
CREATE TRIGGER IF NOT EXISTS "sales_created_audit" AFTER UPDATE ON "sales" FOR EACH ROW
WHEN OLD.amount_paid = 0 AND NEW.amount_paid > 0 AND NEW.status = 'completed'
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'SALE_CREATED', 'sale', NEW.id, NEW.sale_number,
    json_object('sale_number', NEW.sale_number, 'total', NEW.total, 'item_count', (SELECT count(*) FROM sale_items WHERE sale_id = NEW.id)));
END;

-- handle_sale_voided_audit
CREATE TRIGGER IF NOT EXISTS "sales_voided_audit" AFTER UPDATE ON "sales" FOR EACH ROW
WHEN OLD.status = 'completed' AND NEW.status = 'voided'
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
  VALUES (NEW.voided_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'SALE_VOIDED', 'sale', NEW.id, NEW.sale_number,
    json_object('before', json_object('status', OLD.status), 'after', json_object('status', NEW.status)),
    json_object('sale_number', NEW.sale_number, 'void_reason', NEW.void_reason));
END;

-- variant_stock_on_void: each tracked line's variant gets its pieces back.
-- (Postgres's UPDATE ... FROM counted only one line when two lines had the
-- same variant; this adds them all.)
CREATE TRIGGER IF NOT EXISTS "sales_variant_stock_on_void" AFTER UPDATE OF status ON "sales" FOR EACH ROW
WHEN OLD.status = 'completed' AND NEW.status = 'voided'
BEGIN
  UPDATE product_variants SET stock_qty = stock_qty + (
    SELECT SUM(si.quantity) FROM sale_items si JOIN products p ON p.id = si.product_id
    WHERE si.sale_id = NEW.id AND si.variant_id = product_variants.id AND p.track_inventory = 1)
  WHERE id IN (SELECT si.variant_id FROM sale_items si JOIN products p ON p.id = si.product_id
    WHERE si.sale_id = NEW.id AND si.variant_id IS NOT NULL AND p.track_inventory = 1);
END;

-- ---------- sale_items ----------

-- variant_stock_on_refund: refunded pieces of a tracked product go back to the variant
CREATE TRIGGER IF NOT EXISTS "sale_items_variant_stock_on_refund" AFTER UPDATE OF refunded_quantity ON "sale_items" FOR EACH ROW
WHEN NEW.variant_id IS NOT NULL AND NEW.refunded_quantity > OLD.refunded_quantity
BEGIN
  UPDATE product_variants SET stock_qty = stock_qty + (NEW.refunded_quantity - OLD.refunded_quantity)
  WHERE id = NEW.variant_id AND EXISTS (SELECT 1 FROM products WHERE id = NEW.product_id AND track_inventory = 1);
END;

-- ---------- sale_payments ----------

-- handle_payment_verified_audit
CREATE TRIGGER IF NOT EXISTS "sale_payments_verified_audit" AFTER UPDATE ON "sale_payments" FOR EACH ROW
WHEN OLD.verification_status = 'pending' AND NEW.verification_status IN ('verified', 'rejected')
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
  SELECT NEW.verified_by, st.org_id, s.store_id, 'PAYMENT_VERIFIED', 'sale_payment', NEW.id, s.sale_number,
    json_object('before', json_object('verification_status', OLD.verification_status), 'after', json_object('verification_status', NEW.verification_status)),
    json_object('method', NEW.method, 'amount', NEW.amount)
  FROM (SELECT NEW.sale_id AS id) x LEFT JOIN sales s ON s.id = x.id LEFT JOIN stores st ON st.id = s.store_id;
END;

-- ---------- refunds ----------

-- handle_refund_processed_audit
CREATE TRIGGER IF NOT EXISTS "refunds_processed_audit" AFTER INSERT ON "refunds" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'REFUND_PROCESSED', 'refund', NEW.id,
    (SELECT sale_number FROM sales WHERE id = NEW.sale_id),
    json_object('sale_id', NEW.sale_id, 'amount', NEW.amount, 'method', NEW.method, 'reason', NEW.reason));
END;

-- till_tag_refund
CREATE TRIGGER IF NOT EXISTS "refunds_till_tag" AFTER INSERT ON "refunds" FOR EACH ROW
WHEN NEW.till_session_id IS NULL OR NEW.cashier_id IS NULL
BEGIN
  UPDATE "refunds" SET
    till_session_id = COALESCE(NEW.till_session_id,
      (SELECT id FROM till_sessions WHERE store_id = NEW.store_id AND status = 'open' AND opened_by = NEW.created_by LIMIT 1),
      (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM till_sessions WHERE store_id = NEW.store_id AND status = 'open')),
    cashier_id = COALESCE(NEW.cashier_id,
      (SELECT cashier_id FROM till_acting_cashiers WHERE store_id = NEW.store_id AND account_id = NEW.created_by),
      NEW.created_by)
  WHERE id = NEW.id;
END;

-- ---------- products ----------

-- handle_product_created_audit. The carton columns show what products_clear_carton
-- (below, run after the insert here) leaves, as Postgres cleaned them before the row was saved.
CREATE TRIGGER IF NOT EXISTS "products_created_audit" AFTER INSERT ON "products" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'PRODUCT_CREATED', 'product', NEW.id, NEW.name, json_object('id', NEW.id, 'store_id', NEW.store_id, 'category_id', NEW.category_id, 'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode, 'description', NEW.description, 'unit', NEW.unit, 'cost_price', NEW.cost_price, 'selling_price', NEW.selling_price, 'tax_rate', NEW.tax_rate, 'track_inventory', json(CASE WHEN NEW.track_inventory IS NULL THEN 'null' WHEN NEW.track_inventory THEN 'true' ELSE 'false' END), 'stock_qty', NEW.stock_qty, 'reorder_level', NEW.reorder_level, 'image_url', NEW.image_url, 'status', NEW.status, 'created_by', NEW.created_by, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at, 'attributes', json(NEW.attributes), 'variant_options', json(NEW.variant_options), 'is_favourite', json(CASE WHEN NEW.is_favourite IS NULL THEN 'null' WHEN NEW.is_favourite THEN 'true' ELSE 'false' END), 'pack_name', NEW.pack_name, 'pack_size', NEW.pack_size, 'pack_price', NEW.pack_price, 'wholesale_price', NEW.wholesale_price, 'carton_name', CASE WHEN (CASE WHEN NEW.pack_size IS NULL OR NEW.pack_size <= 1 THEN NULL ELSE NEW.carton_size END) IS NULL THEN NULL ELSE NEW.carton_name END, 'carton_size', CASE WHEN NEW.pack_size IS NULL OR NEW.pack_size <= 1 THEN NULL ELSE NEW.carton_size END, 'carton_price', CASE WHEN (CASE WHEN NEW.pack_size IS NULL OR NEW.pack_size <= 1 THEN NULL ELSE NEW.carton_size END) IS NULL THEN NULL ELSE NEW.carton_price END));
END;

-- handle_product_updated_audit. Postgres compared whole rows; here any column
-- but updated_at, so 0004's updated_at stamp and the carton clean-up below
-- (marked in _ctx as 'fixup') don't log a second change.
CREATE TRIGGER IF NOT EXISTS "products_updated_audit" AFTER UPDATE ON "products" FOR EACH ROW
WHEN (OLD.id IS NOT NEW.id OR OLD.store_id IS NOT NEW.store_id OR OLD.category_id IS NOT NEW.category_id OR OLD.name IS NOT NEW.name OR OLD.sku IS NOT NEW.sku OR OLD.barcode IS NOT NEW.barcode OR OLD.description IS NOT NEW.description OR OLD.unit IS NOT NEW.unit OR OLD.cost_price IS NOT NEW.cost_price OR OLD.selling_price IS NOT NEW.selling_price OR OLD.tax_rate IS NOT NEW.tax_rate OR OLD.track_inventory IS NOT NEW.track_inventory OR OLD.stock_qty IS NOT NEW.stock_qty OR OLD.reorder_level IS NOT NEW.reorder_level OR OLD.image_url IS NOT NEW.image_url OR OLD.status IS NOT NEW.status OR OLD.created_by IS NOT NEW.created_by OR OLD.created_at IS NOT NEW.created_at OR OLD.attributes IS NOT NEW.attributes OR OLD.variant_options IS NOT NEW.variant_options OR OLD.is_favourite IS NOT NEW.is_favourite OR OLD.pack_name IS NOT NEW.pack_name OR OLD.pack_size IS NOT NEW.pack_size OR OLD.pack_price IS NOT NEW.pack_price OR OLD.wholesale_price IS NOT NEW.wholesale_price OR OLD.carton_name IS NOT NEW.carton_name OR OLD.carton_size IS NOT NEW.carton_size OR OLD.carton_price IS NOT NEW.carton_price) AND NOT EXISTS (SELECT 1 FROM _ctx WHERE k = 'fixup')
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes)
  VALUES ((SELECT v FROM _ctx WHERE k = 'uid'), (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'PRODUCT_UPDATED', 'product', NEW.id, NEW.name,
    json_object('before', json_object('id', OLD.id, 'store_id', OLD.store_id, 'category_id', OLD.category_id, 'name', OLD.name, 'sku', OLD.sku, 'barcode', OLD.barcode, 'description', OLD.description, 'unit', OLD.unit, 'cost_price', OLD.cost_price, 'selling_price', OLD.selling_price, 'tax_rate', OLD.tax_rate, 'track_inventory', json(CASE WHEN OLD.track_inventory IS NULL THEN 'null' WHEN OLD.track_inventory THEN 'true' ELSE 'false' END), 'stock_qty', OLD.stock_qty, 'reorder_level', OLD.reorder_level, 'image_url', OLD.image_url, 'status', OLD.status, 'created_by', OLD.created_by, 'created_at', OLD.created_at, 'attributes', json(OLD.attributes), 'variant_options', json(OLD.variant_options), 'is_favourite', json(CASE WHEN OLD.is_favourite IS NULL THEN 'null' WHEN OLD.is_favourite THEN 'true' ELSE 'false' END), 'pack_name', OLD.pack_name, 'pack_size', OLD.pack_size, 'pack_price', OLD.pack_price, 'wholesale_price', OLD.wholesale_price, 'carton_name', OLD.carton_name, 'carton_size', OLD.carton_size, 'carton_price', OLD.carton_price), 'after', json_object('id', NEW.id, 'store_id', NEW.store_id, 'category_id', NEW.category_id, 'name', NEW.name, 'sku', NEW.sku, 'barcode', NEW.barcode, 'description', NEW.description, 'unit', NEW.unit, 'cost_price', NEW.cost_price, 'selling_price', NEW.selling_price, 'tax_rate', NEW.tax_rate, 'track_inventory', json(CASE WHEN NEW.track_inventory IS NULL THEN 'null' WHEN NEW.track_inventory THEN 'true' ELSE 'false' END), 'stock_qty', NEW.stock_qty, 'reorder_level', NEW.reorder_level, 'image_url', NEW.image_url, 'status', NEW.status, 'created_by', NEW.created_by, 'created_at', NEW.created_at, 'attributes', json(NEW.attributes), 'variant_options', json(NEW.variant_options), 'is_favourite', json(CASE WHEN NEW.is_favourite IS NULL THEN 'null' WHEN NEW.is_favourite THEN 'true' ELSE 'false' END), 'pack_name', NEW.pack_name, 'pack_size', NEW.pack_size, 'pack_price', NEW.pack_price, 'wholesale_price', NEW.wholesale_price, 'carton_name', NEW.carton_name, 'carton_size', NEW.carton_size, 'carton_price', NEW.carton_price)));
END;

-- handle_product_deleted_audit
CREATE TRIGGER IF NOT EXISTS "products_deleted_audit" AFTER DELETE ON "products" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES ((SELECT v FROM _ctx WHERE k = 'uid'), (SELECT org_id FROM stores WHERE id = OLD.store_id), OLD.store_id, 'PRODUCT_DELETED', 'product', OLD.id, OLD.name, json_object('id', OLD.id, 'store_id', OLD.store_id, 'category_id', OLD.category_id, 'name', OLD.name, 'sku', OLD.sku, 'barcode', OLD.barcode, 'description', OLD.description, 'unit', OLD.unit, 'cost_price', OLD.cost_price, 'selling_price', OLD.selling_price, 'tax_rate', OLD.tax_rate, 'track_inventory', json(CASE WHEN OLD.track_inventory IS NULL THEN 'null' WHEN OLD.track_inventory THEN 'true' ELSE 'false' END), 'stock_qty', OLD.stock_qty, 'reorder_level', OLD.reorder_level, 'image_url', OLD.image_url, 'status', OLD.status, 'created_by', OLD.created_by, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'attributes', json(OLD.attributes), 'variant_options', json(OLD.variant_options), 'is_favourite', json(CASE WHEN OLD.is_favourite IS NULL THEN 'null' WHEN OLD.is_favourite THEN 'true' ELSE 'false' END), 'pack_name', OLD.pack_name, 'pack_size', OLD.pack_size, 'pack_price', OLD.pack_price, 'wholesale_price', OLD.wholesale_price, 'carton_name', OLD.carton_name, 'carton_size', OLD.carton_size, 'carton_price', OLD.carton_price));
END;

-- guard_price_edit: from the app, only people with price:edit change prices
-- (TrackOja's own server code may, as in Postgres)
CREATE TRIGGER IF NOT EXISTS "products_guard_price_edit" BEFORE UPDATE OF selling_price, cost_price, pack_price, carton_price, wholesale_price ON "products" FOR EACH ROW
WHEN (SELECT v FROM _ctx WHERE k = 'direct') = '1'
  AND NOT EXISTS (SELECT 1 FROM _ctx WHERE k = 'fixup')
  AND (NEW.selling_price IS NOT OLD.selling_price OR NEW.cost_price IS NOT OLD.cost_price OR NEW.pack_price IS NOT OLD.pack_price
       OR NEW.carton_price IS NOT OLD.carton_price OR NEW.wholesale_price IS NOT OLD.wholesale_price)
  AND NOT EXISTS (
    SELECT 1 FROM store_members sm JOIN role_permissions rp ON rp.role_id = sm.role_id JOIN permissions p ON p.id = rp.permission_id
    WHERE sm.store_id = NEW.store_id AND sm.status = 'active' AND p.name = 'price:edit'
      AND sm.user_id = COALESCE(
        (SELECT a.cashier_id FROM till_acting_cashiers a JOIN stores s1 ON s1.id = a.store_id JOIN stores s2 ON s2.id = NEW.store_id AND s2.org_id = s1.org_id
         WHERE a.account_id = (SELECT v FROM _ctx WHERE k = 'uid') AND a.cashier_id <> a.account_id
           AND a.account_id IS NOT (SELECT v FROM _ctx WHERE k = 'approved_as')
         ORDER BY a.set_at DESC LIMIT 1),
        (SELECT v FROM _ctx WHERE k = 'uid')))
BEGIN
  SELECT RAISE(ABORT, 'Only an owner or manager can change prices');
END;

-- products_clear_carton: a carton needs a pack, and a carton name or price needs a carton size
CREATE TRIGGER IF NOT EXISTS "products_clear_carton_insert" AFTER INSERT ON "products" FOR EACH ROW
WHEN ((NEW.pack_size IS NULL OR NEW.pack_size <= 1) AND (NEW.carton_size IS NOT NULL OR NEW.carton_name IS NOT NULL OR NEW.carton_price IS NOT NULL))
  OR (NEW.carton_size IS NULL AND (NEW.carton_name IS NOT NULL OR NEW.carton_price IS NOT NULL))
BEGIN
  INSERT OR REPLACE INTO _ctx (k, v) VALUES ('fixup', '1');
  UPDATE "products" SET carton_size = CASE WHEN NEW.pack_size IS NULL OR NEW.pack_size <= 1 THEN NULL ELSE carton_size END, carton_name = NULL, carton_price = NULL WHERE id = NEW.id;
  DELETE FROM _ctx WHERE k = 'fixup';
END;

CREATE TRIGGER IF NOT EXISTS "products_clear_carton_update" AFTER UPDATE OF pack_size, carton_size ON "products" FOR EACH ROW
WHEN ((NEW.pack_size IS NULL OR NEW.pack_size <= 1) AND (NEW.carton_size IS NOT NULL OR NEW.carton_name IS NOT NULL OR NEW.carton_price IS NOT NULL))
  OR (NEW.carton_size IS NULL AND (NEW.carton_name IS NOT NULL OR NEW.carton_price IS NOT NULL))
BEGIN
  INSERT OR REPLACE INTO _ctx (k, v) VALUES ('fixup', '1');
  UPDATE "products" SET carton_size = CASE WHEN NEW.pack_size IS NULL OR NEW.pack_size <= 1 THEN NULL ELSE carton_size END, carton_name = NULL, carton_price = NULL WHERE id = NEW.id;
  DELETE FROM _ctx WHERE k = 'fixup';
END;

-- ---------- product_categories ----------

-- handle_category_created_audit
CREATE TRIGGER IF NOT EXISTS "product_categories_created_audit" AFTER INSERT ON "product_categories" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'CATEGORY_CREATED', 'product_category', NEW.id, NEW.name, json_object('id', NEW.id, 'store_id', NEW.store_id, 'name', NEW.name, 'description', NEW.description, 'parent_category_id', NEW.parent_category_id, 'status', NEW.status, 'created_by', NEW.created_by, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at));
END;

-- handle_category_updated_audit (any column but updated_at, as for products)
CREATE TRIGGER IF NOT EXISTS "product_categories_updated_audit" AFTER UPDATE ON "product_categories" FOR EACH ROW
WHEN OLD.id IS NOT NEW.id OR OLD.store_id IS NOT NEW.store_id OR OLD.name IS NOT NEW.name OR OLD.description IS NOT NEW.description OR OLD.parent_category_id IS NOT NEW.parent_category_id OR OLD.status IS NOT NEW.status OR OLD.created_by IS NOT NEW.created_by OR OLD.created_at IS NOT NEW.created_at
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes)
  VALUES ((SELECT v FROM _ctx WHERE k = 'uid'), (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'CATEGORY_UPDATED', 'product_category', NEW.id, NEW.name,
    json_object('before', json_object('id', OLD.id, 'store_id', OLD.store_id, 'name', OLD.name, 'description', OLD.description, 'parent_category_id', OLD.parent_category_id, 'status', OLD.status, 'created_by', OLD.created_by, 'created_at', OLD.created_at), 'after', json_object('id', NEW.id, 'store_id', NEW.store_id, 'name', NEW.name, 'description', NEW.description, 'parent_category_id', NEW.parent_category_id, 'status', NEW.status, 'created_by', NEW.created_by, 'created_at', NEW.created_at)));
END;

-- handle_category_deleted_audit
CREATE TRIGGER IF NOT EXISTS "product_categories_deleted_audit" AFTER DELETE ON "product_categories" FOR EACH ROW
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, details)
  VALUES ((SELECT v FROM _ctx WHERE k = 'uid'), (SELECT org_id FROM stores WHERE id = OLD.store_id), OLD.store_id, 'CATEGORY_DELETED', 'product_category', OLD.id, OLD.name, json_object('id', OLD.id, 'store_id', OLD.store_id, 'name', OLD.name, 'description', OLD.description, 'parent_category_id', OLD.parent_category_id, 'status', OLD.status, 'created_by', OLD.created_by, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at));
END;

-- ---------- inventory_movements ----------

-- tag_movement_actor: who really moved the stock (the cashier acting on a
-- shared account, else the signed-in person)
CREATE TRIGGER IF NOT EXISTS "inventory_movements_tag_actor" AFTER INSERT ON "inventory_movements" FOR EACH ROW
WHEN NEW.acting_user_id IS NULL AND (SELECT v FROM _ctx WHERE k = 'uid') IS NOT NULL
BEGIN
  UPDATE "inventory_movements" SET acting_user_id = COALESCE(
    (SELECT a.cashier_id FROM till_acting_cashiers a JOIN stores s1 ON s1.id = a.store_id JOIN stores s2 ON s2.id = NEW.store_id AND s2.org_id = s1.org_id
     WHERE a.account_id = (SELECT v FROM _ctx WHERE k = 'uid') AND a.cashier_id <> a.account_id
       AND a.account_id IS NOT (SELECT v FROM _ctx WHERE k = 'approved_as')
     ORDER BY a.set_at DESC LIMIT 1),
    (SELECT v FROM _ctx WHERE k = 'uid'))
  WHERE id = NEW.id;
END;

-- handle_stock_adjusted_audit
CREATE TRIGGER IF NOT EXISTS "inventory_movements_adjusted_audit" AFTER INSERT ON "inventory_movements" FOR EACH ROW
WHEN NEW.movement_type IN ('adjustment', 'replenishment', 'transfer_in', 'transfer_out')
BEGIN
  INSERT INTO audit_logs (actor_id, org_id, store_id, action, resource_type, resource_id, resource_name, changes, details)
  VALUES (NEW.created_by, (SELECT org_id FROM stores WHERE id = NEW.store_id), NEW.store_id, 'STOCK_ADJUSTED', 'inventory_movement', NEW.id,
    (SELECT name FROM products WHERE id = NEW.product_id),
    json_object('movement_type', NEW.movement_type, 'quantity', NEW.quantity, 'quantity_before', NEW.quantity_before, 'quantity_after', NEW.quantity_after),
    json_object('product_id', NEW.product_id, 'reason', NEW.reason, 'source_type', NEW.source_type));
END;
