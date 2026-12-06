-- Step 16: pieces, packs and cartons
-- Migration 20261206001001_cartons
-- Safe to run again: if it already ran, nothing changes.

-- Pieces, packs and cartons: two sizes above the piece, one stock balance.
--
-- Stock still counts in pieces (the product's own unit). A product can have a
-- pack (12 pieces) and, above it, a carton (4 packs = 48 pieces). Every price
-- starts from the piece: a pack is pieces x the piece price and a carton is
-- packs x the pack price, unless the owner types a lower price of its own for
-- a bulk discount (pack_price, carton_price).
--
-- At the till a line is sold by the piece, the pack or the carton. A carton
-- line is saved like a pack line (pack_qty, pack_name, pack_size in pieces,
-- pack_price), so receipts, refunds, voids, reports and Usetally keep working.

DO $$
DECLARE missing TEXT := '';
BEGIN
  IF to_regclass('public.product_variants') IS NULL THEN missing := missing || ' sizes & colours (30 Oct);'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'pack_size') THEN
    missing := missing || ' cartons and pieces (9 Nov);';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'is_wholesaler') THEN
    missing := missing || ' wholesalers (9 Nov);';
  END IF;
  IF to_regprocedure('public._apply_cost_privacy()') IS NULL THEN missing := missing || ' cartons and pieces (9 Nov);'; END IF;
  IF missing <> '' THEN
    RAISE EXCEPTION 'Run these earlier TrackOja updates first:%', missing;
  END IF;
END $$;

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS carton_name TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS carton_size NUMERIC(14,3);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS carton_price NUMERIC(14,2);
COMMENT ON COLUMN public.products.carton_size IS 'How many packs are in one carton (not pieces)';
COMMENT ON COLUMN public.products.pack_price IS 'Own price for one pack (a bulk discount); empty = pack_size x selling_price';
COMMENT ON COLUMN public.products.carton_price IS 'Own price for one carton (a bulk discount); empty = carton_size x the pack price';
DO $$ BEGIN
  ALTER TABLE public.products ADD CONSTRAINT products_carton_ok CHECK (
    (carton_size IS NULL OR (carton_size > 1 AND pack_size > 1))
    AND (carton_price IS NULL OR carton_price >= 0)
    AND (carton_name IS NULL OR length(carton_name) <= 30));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Removing the pack removes the carton too (a carton is counted in packs)
CREATE OR REPLACE FUNCTION public.products_clear_carton()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.pack_size IS NULL OR NEW.pack_size <= 1 THEN
    NEW.carton_size := NULL; NEW.carton_name := NULL; NEW.carton_price := NULL;
  END IF;
  IF NEW.carton_size IS NULL THEN NEW.carton_name := NULL; NEW.carton_price := NULL; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS products_clear_carton ON public.products;
CREATE TRIGGER products_clear_carton BEFORE INSERT OR UPDATE OF pack_size, carton_size ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_clear_carton();

-- Price edits need price:edit, now for pack, carton and wholesale prices too
CREATE OR REPLACE FUNCTION public.guard_price_edit()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.selling_price IS DISTINCT FROM OLD.selling_price OR NEW.cost_price IS DISTINCT FROM OLD.cost_price
          OR NEW.pack_price IS DISTINCT FROM OLD.pack_price OR NEW.carton_price IS DISTINCT FROM OLD.carton_price
          OR NEW.wholesale_price IS DISTINCT FROM OLD.wholesale_price)
     AND NOT public.user_has_permission(auth.uid(), NEW.store_id, 'price:edit') THEN
    RAISE EXCEPTION 'Only an owner or manager can change prices';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS guard_price_edit ON public.products;
CREATE TRIGGER guard_price_edit BEFORE UPDATE OF selling_price, cost_price, pack_price, carton_price, wholesale_price ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.guard_price_edit();

-- create_sale: as in 20261109003001, plus an item "unit": "carton"
CREATE OR REPLACE FUNCTION public.create_sale(
  p_store_id UUID,
  p_items JSONB,
  p_payments JSONB,
  p_customer_name TEXT DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL,
  p_discount_total NUMERIC DEFAULT 0,
  p_notes TEXT DEFAULT NULL,
  p_customer_id UUID DEFAULT NULL
)
RETURNS public.sales
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale public.sales;
  v_sale_id UUID;
  v_sale_number BIGINT;
  v_settings public.store_settings;
  v_customer public.customers;
  v_item JSONB;
  v_payment JSONB;
  v_product public.products;
  v_variant public.product_variants;
  v_price NUMERIC;
  v_name TEXT;
  v_sku TEXT;
  v_quantity NUMERIC;
  v_discount NUMERIC;
  v_line_subtotal NUMERIC;
  v_tax_amount NUMERIC;
  v_line_total NUMERIC;
  v_subtotal NUMERIC := 0;
  v_tax_total NUMERIC := 0;
  v_amount_paid NUMERIC := 0;
  v_credit_amount NUMERIC := 0;
  v_total NUMERIC;
  v_new_balance NUMERIC;
  v_points_earned INTEGER := 0;
  v_new_points INTEGER;
  v_verification_status TEXT;
  v_pack_qty NUMERIC;
  v_pack_price NUMERIC;
  v_pack_name TEXT;
  v_pack_pieces NUMERIC;
  v_unit TEXT;
  v_tier TEXT;
  v_any_wholesale BOOLEAN := FALSE;
  v_wholesale_by UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.user_has_permission(auth.uid(), p_store_id, 'sales:create') THEN
    RAISE EXCEPTION 'Permission denied: sales:create required';
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'A sale must have at least one item';
  END IF;

  IF p_payments IS NULL OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'A sale must have at least one payment';
  END IF;

  SELECT * INTO v_settings FROM public.store_settings WHERE store_id = p_store_id;

  IF COALESCE(v_settings.require_customer_for_sale, FALSE) AND p_customer_id IS NULL THEN
    RAISE EXCEPTION 'A customer is required for this sale';
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = p_customer_id AND store_id = p_store_id
    FOR UPDATE;

    IF v_customer.id IS NULL THEN
      RAISE EXCEPTION 'Customer not found in store';
    END IF;

    IF NOT v_customer.is_active THEN
      RAISE EXCEPTION 'Customer is inactive';
    END IF;
  END IF;

  INSERT INTO public.store_sale_counters (store_id, last_number)
  VALUES (p_store_id, 1)
  ON CONFLICT (store_id) DO UPDATE SET last_number = public.store_sale_counters.last_number + 1
  RETURNING last_number INTO v_sale_number;

  INSERT INTO public.sales (store_id, sale_number, status, customer_name, customer_phone, notes, created_by)
  VALUES (p_store_id, v_sale_number::TEXT, 'completed', p_customer_name, p_customer_phone, p_notes, auth.uid())
  RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_quantity := (v_item->>'quantity')::NUMERIC;
    v_discount := COALESCE((v_item->>'discountAmount')::NUMERIC, 0);
    v_unit := COALESCE(v_item->>'unit', '');

    IF v_quantity IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION 'Item quantity must be greater than zero';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = (v_item->>'productId')::UUID AND store_id = p_store_id
    FOR UPDATE;

    IF v_product.id IS NULL THEN
      RAISE EXCEPTION 'Product not found in store';
    END IF;

    v_variant := NULL;
    v_price := v_product.selling_price;
    v_name := v_product.name;
    v_sku := v_product.sku;
    IF NULLIF(v_item->>'variantId', '') IS NOT NULL THEN
      SELECT * INTO v_variant FROM public.product_variants
      WHERE id = (v_item->>'variantId')::UUID AND product_id = v_product.id AND status = 'active'
      FOR UPDATE;
      IF v_variant.id IS NULL THEN
        RAISE EXCEPTION 'That size or colour of % is no longer available', v_product.name;
      END IF;
      IF v_product.track_inventory AND v_variant.stock_qty < v_quantity
         AND NOT COALESCE(v_settings.allow_negative_stock, FALSE) THEN
        RAISE EXCEPTION 'Insufficient stock for % (%)', v_product.name, public.variant_label(v_variant.size, v_variant.colour);
      END IF;
      v_price := COALESCE(v_variant.selling_price, v_product.selling_price);
      v_name := left(v_product.name || ' – ' || COALESCE(public.variant_label(v_variant.size, v_variant.colour), ''), 300);
      v_sku := COALESCE(v_variant.sku, v_product.sku);
    END IF;

    -- Wholesale by the piece: the product's wholesale price, else its pack
    -- price shared out per piece. Pack and carton lines have their own price.
    v_tier := NULL;
    IF v_item->>'price' = 'wholesale' AND v_unit NOT IN ('pack', 'carton') THEN
      v_price := COALESCE(v_product.wholesale_price,
        CASE WHEN v_product.pack_size > 1 THEN ROUND(COALESCE(v_product.pack_price, v_product.pack_size * v_price) / v_product.pack_size, 2) END);
      IF v_price IS NULL THEN
        RAISE EXCEPTION '% has no wholesale price', v_product.name;
      END IF;
      v_tier := 'wholesale';
      v_any_wholesale := TRUE;
    END IF;

    -- Sold by the pack (12 pieces) or the carton (4 packs): stock still counts
    -- in pieces. The line keeps how many packs or cartons at what price, and
    -- quantity is the pieces it takes.
    v_pack_qty := NULL;
    IF v_unit IN ('pack', 'carton') THEN
      IF COALESCE(v_product.pack_size, 0) <= 1 THEN
        RAISE EXCEPTION '% isn''t sold by the pack', v_product.name;
      END IF;
      v_pack_price := COALESCE(v_product.pack_price, v_product.pack_size * v_price);
      v_pack_pieces := v_product.pack_size;
      v_pack_name := COALESCE(NULLIF(v_product.pack_name, ''), 'Pack');
      IF v_unit = 'carton' THEN
        IF COALESCE(v_product.carton_size, 0) <= 1 THEN
          RAISE EXCEPTION '% isn''t sold by the carton', v_product.name;
        END IF;
        v_pack_price := COALESCE(v_product.carton_price, v_product.carton_size * v_pack_price);
        v_pack_pieces := v_product.carton_size * v_product.pack_size;
        v_pack_name := COALESCE(NULLIF(v_product.carton_name, ''), 'Carton');
      END IF;
      v_pack_qty := v_quantity;
      v_quantity := v_pack_qty * v_pack_pieces;
      IF v_variant.id IS NOT NULL AND v_product.track_inventory AND v_variant.stock_qty < v_quantity
         AND NOT COALESCE(v_settings.allow_negative_stock, FALSE) THEN
        RAISE EXCEPTION 'Insufficient stock for % (%)', v_product.name, public.variant_label(v_variant.size, v_variant.colour);
      END IF;
      v_line_subtotal := v_pack_qty * v_pack_price;
      v_price := ROUND(v_pack_price / v_pack_pieces, 2);
    ELSE
      v_line_subtotal := v_quantity * v_price;
    END IF;
    v_tax_amount := ROUND((v_line_subtotal - v_discount) * v_product.tax_rate / 100, 2);
    v_line_total := v_line_subtotal - v_discount + v_tax_amount;

    INSERT INTO public.sale_items (
      sale_id, product_id, product_name, sku, quantity, unit_price, tax_rate, tax_amount, discount_amount, line_total, variant_id,
      pack_qty, pack_name, pack_size, pack_price, price_tier
    ) VALUES (
      v_sale_id, v_product.id, v_name, v_sku, v_quantity, v_price, v_product.tax_rate,
      v_tax_amount, v_discount, v_line_total, v_variant.id,
      v_pack_qty, CASE WHEN v_pack_qty IS NOT NULL THEN v_pack_name END,
      CASE WHEN v_pack_qty IS NOT NULL THEN v_pack_pieces END,
      CASE WHEN v_pack_qty IS NOT NULL THEN v_pack_price END,
      v_tier
    );

    v_subtotal := v_subtotal + v_line_subtotal;
    v_tax_total := v_tax_total + v_tax_amount;

    IF v_product.track_inventory THEN
      PERFORM public._apply_inventory_movement_internal(
        p_store_id, v_product.id, 'sale', -v_quantity, NULL, 'sale', v_sale_id, auth.uid()
      );
      IF v_variant.id IS NOT NULL THEN
        UPDATE public.product_variants SET stock_qty = stock_qty - v_quantity WHERE id = v_variant.id;
      END IF;
    END IF;
  END LOOP;

  -- Wholesale prices are for wholesalers: a customer saved as a wholesaler, or
  -- a manager's approval (their PIN), or staff who can approve it themselves.
  IF v_any_wholesale AND NOT COALESCE(v_customer.is_wholesaler, FALSE)
     AND NOT public.user_has_permission(auth.uid(), p_store_id, 'sales:override') THEN
    v_wholesale_by := public._consume_approval(p_store_id, 'wholesale', NULL, v_sale_id);
    IF v_wholesale_by IS NULL THEN
      RAISE EXCEPTION 'Wholesale prices need a wholesale customer or a manager''s approval';
    END IF;
  END IF;

  v_total := v_subtotal - COALESCE(p_discount_total, 0) + v_tax_total;

  IF v_total < 0 THEN
    RAISE EXCEPTION 'Sale total cannot be negative';
  END IF;

  FOR v_payment IN SELECT * FROM jsonb_array_elements(p_payments)
  LOOP
    IF (v_payment->>'amount')::NUMERIC <= 0 THEN
      RAISE EXCEPTION 'Payment amount must be greater than zero';
    END IF;

    IF v_payment->>'method' = 'credit' THEN
      IF p_customer_id IS NULL THEN
        RAISE EXCEPTION 'A customer is required to use the credit payment method';
      END IF;
      v_credit_amount := v_credit_amount + (v_payment->>'amount')::NUMERIC;
    END IF;

    IF v_payment->>'verificationStatus' = 'pending' THEN
      v_verification_status := 'pending';
    ELSE
      v_verification_status := 'verified';
    END IF;

    INSERT INTO public.sale_payments (sale_id, method, amount, reference, verification_status)
    VALUES (v_sale_id, v_payment->>'method', (v_payment->>'amount')::NUMERIC, v_payment->>'reference', v_verification_status);

    v_amount_paid := v_amount_paid + (v_payment->>'amount')::NUMERIC;
  END LOOP;

  IF v_amount_paid < v_total THEN
    RAISE EXCEPTION 'Amount paid is less than the sale total';
  END IF;

  IF v_credit_amount > 0 THEN
    v_new_balance := v_customer.balance + v_credit_amount;

    IF v_new_balance > v_customer.credit_limit THEN
      RAISE EXCEPTION 'Sale would exceed customer credit limit';
    END IF;
  END IF;

  IF p_customer_id IS NOT NULL AND COALESCE(v_settings.loyalty_enabled, FALSE) AND COALESCE(v_settings.loyalty_earn_rate, 0) > 0 THEN
    v_points_earned := FLOOR(v_total * v_settings.loyalty_earn_rate)::INTEGER;
  END IF;

  UPDATE public.sales
  SET subtotal = v_subtotal,
      discount_total = COALESCE(p_discount_total, 0),
      tax_total = v_tax_total,
      total = v_total,
      amount_paid = v_amount_paid,
      change_due = v_amount_paid - v_total,
      customer_id = p_customer_id,
      loyalty_points_earned = v_points_earned,
      approved_by = COALESCE(v_wholesale_by, approved_by)
  WHERE id = v_sale_id
  RETURNING * INTO v_sale;

  IF p_customer_id IS NOT NULL THEN
    v_new_balance := v_customer.balance + v_credit_amount;
    v_new_points := v_customer.loyalty_points + v_points_earned;

    IF v_credit_amount > 0 OR v_points_earned > 0 THEN
      UPDATE public.customers SET balance = v_new_balance, loyalty_points = v_new_points WHERE id = p_customer_id;
    END IF;

    IF v_credit_amount > 0 THEN
      INSERT INTO public.customer_credit_transactions (
        store_id, customer_id, type, amount, balance_before, balance_after, source_type, source_id, created_by
      ) VALUES (
        p_store_id, p_customer_id, 'sale_credit', v_credit_amount, v_customer.balance, v_new_balance, 'sale', v_sale_id, auth.uid()
      );
    END IF;

    IF v_points_earned > 0 THEN
      INSERT INTO public.customer_loyalty_transactions (
        store_id, customer_id, type, points, points_before, points_after, source_type, source_id, created_by
      ) VALUES (
        p_store_id, p_customer_id, 'earn', v_points_earned, v_customer.loyalty_points, v_new_points, 'sale', v_sale_id, auth.uid()
      );
    END IF;
  END IF;

  RETURN v_sale;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_sale(UUID, JSONB, JSONB, TEXT, TEXT, NUMERIC, TEXT, UUID) TO authenticated;

-- new product columns readable by the app (cost columns stay private)
SELECT public._apply_cost_privacy();

DO $record$ BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261206001001', 'cartons') ON CONFLICT (version) DO NOTHING;
  END IF;
END $record$;

-- Shows a clear message in the SQL editor when this file has finished
SELECT 'Step 16 done. Pieces, packs and cartons are ready.' AS result;


-- Step 17: a sale is recorded once
-- Migration 20261206002001_sale_once
-- Run step 16 first. Safe to run again: if it already ran, nothing changes.

-- A sale is recorded once, even when the phone sends it twice.
--
-- The register gives every sale an ID the moment the cashier completes it
-- (client_sale_id). If the connection drops after the server saves the sale,
-- the phone retries, or an offline sale is synced again, create_sale finds the
-- sale it already saved and returns it instead of recording a second one, so
-- money and stock are counted once. Sales from older app versions send no ID
-- and work as before.
--
-- create_sale also takes lot stock (allocate_lots_for_sale) in the same step,
-- instead of the app calling it afterwards and hoping it works.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'carton_size') THEN
    RAISE EXCEPTION 'Run the pieces, packs and cartons update (step 16) first';
  END IF;
  IF to_regprocedure('public.allocate_lots_for_sale(uuid, boolean)') IS NULL THEN
    RAISE EXCEPTION 'Run the stock identity updates (26 Sep) first';
  END IF;
END $$;

ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS client_sale_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS sales_client_sale_id_once ON public.sales(store_id, client_sale_id) WHERE client_sale_id IS NOT NULL;
COMMENT ON COLUMN public.sales.client_sale_id IS 'ID the register gave the sale; the same ID is never recorded twice in a branch';

-- the old 8-argument version is replaced by one with p_client_sale_id at the end
DROP FUNCTION IF EXISTS public.create_sale(UUID, JSONB, JSONB, TEXT, TEXT, NUMERIC, TEXT, UUID);

CREATE OR REPLACE FUNCTION public.create_sale(
  p_store_id UUID,
  p_items JSONB,
  p_payments JSONB,
  p_customer_name TEXT DEFAULT NULL,
  p_customer_phone TEXT DEFAULT NULL,
  p_discount_total NUMERIC DEFAULT 0,
  p_notes TEXT DEFAULT NULL,
  p_customer_id UUID DEFAULT NULL,
  p_client_sale_id UUID DEFAULT NULL
)
RETURNS public.sales
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale public.sales;
  v_sale_id UUID;
  v_sale_number BIGINT;
  v_settings public.store_settings;
  v_customer public.customers;
  v_item JSONB;
  v_payment JSONB;
  v_product public.products;
  v_variant public.product_variants;
  v_price NUMERIC;
  v_name TEXT;
  v_sku TEXT;
  v_quantity NUMERIC;
  v_discount NUMERIC;
  v_line_subtotal NUMERIC;
  v_tax_amount NUMERIC;
  v_line_total NUMERIC;
  v_subtotal NUMERIC := 0;
  v_tax_total NUMERIC := 0;
  v_amount_paid NUMERIC := 0;
  v_credit_amount NUMERIC := 0;
  v_total NUMERIC;
  v_new_balance NUMERIC;
  v_points_earned INTEGER := 0;
  v_new_points INTEGER;
  v_verification_status TEXT;
  v_pack_qty NUMERIC;
  v_pack_price NUMERIC;
  v_pack_name TEXT;
  v_pack_pieces NUMERIC;
  v_unit TEXT;
  v_tier TEXT;
  v_any_wholesale BOOLEAN := FALSE;
  v_wholesale_by UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.user_has_permission(auth.uid(), p_store_id, 'sales:create') THEN
    RAISE EXCEPTION 'Permission denied: sales:create required';
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'A sale must have at least one item';
  END IF;

  IF p_payments IS NULL OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'A sale must have at least one payment';
  END IF;

  -- Sent before? (the phone retries after a dropped connection, or an offline
  -- sale is synced again): hand back the sale that was saved the first time.
  IF p_client_sale_id IS NOT NULL THEN
    SELECT * INTO v_sale FROM public.sales WHERE store_id = p_store_id AND client_sale_id = p_client_sale_id;
    IF v_sale.id IS NOT NULL THEN
      RETURN v_sale;
    END IF;
  END IF;

  SELECT * INTO v_settings FROM public.store_settings WHERE store_id = p_store_id;

  IF COALESCE(v_settings.require_customer_for_sale, FALSE) AND p_customer_id IS NULL THEN
    RAISE EXCEPTION 'A customer is required for this sale';
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = p_customer_id AND store_id = p_store_id
    FOR UPDATE;

    IF v_customer.id IS NULL THEN
      RAISE EXCEPTION 'Customer not found in store';
    END IF;

    IF NOT v_customer.is_active THEN
      RAISE EXCEPTION 'Customer is inactive';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.store_sale_counters (store_id, last_number)
    VALUES (p_store_id, 1)
    ON CONFLICT (store_id) DO UPDATE SET last_number = public.store_sale_counters.last_number + 1
    RETURNING last_number INTO v_sale_number;

    INSERT INTO public.sales (store_id, sale_number, status, customer_name, customer_phone, notes, created_by, client_sale_id)
    VALUES (p_store_id, v_sale_number::TEXT, 'completed', p_customer_name, p_customer_phone, p_notes, auth.uid(), p_client_sale_id)
    RETURNING id INTO v_sale_id;
  EXCEPTION WHEN unique_violation THEN
    -- the same sale arrived twice at the same moment: the first one won
    SELECT * INTO v_sale FROM public.sales WHERE store_id = p_store_id AND client_sale_id = p_client_sale_id;
    IF v_sale.id IS NULL THEN RAISE; END IF;
    RETURN v_sale;
  END;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_quantity := (v_item->>'quantity')::NUMERIC;
    v_discount := COALESCE((v_item->>'discountAmount')::NUMERIC, 0);
    v_unit := COALESCE(v_item->>'unit', '');

    IF v_quantity IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION 'Item quantity must be greater than zero';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = (v_item->>'productId')::UUID AND store_id = p_store_id
    FOR UPDATE;

    IF v_product.id IS NULL THEN
      RAISE EXCEPTION 'Product not found in store';
    END IF;

    v_variant := NULL;
    v_price := v_product.selling_price;
    v_name := v_product.name;
    v_sku := v_product.sku;
    IF NULLIF(v_item->>'variantId', '') IS NOT NULL THEN
      SELECT * INTO v_variant FROM public.product_variants
      WHERE id = (v_item->>'variantId')::UUID AND product_id = v_product.id AND status = 'active'
      FOR UPDATE;
      IF v_variant.id IS NULL THEN
        RAISE EXCEPTION 'That size or colour of % is no longer available', v_product.name;
      END IF;
      IF v_product.track_inventory AND v_variant.stock_qty < v_quantity
         AND NOT COALESCE(v_settings.allow_negative_stock, FALSE) THEN
        RAISE EXCEPTION 'Insufficient stock for % (%)', v_product.name, public.variant_label(v_variant.size, v_variant.colour);
      END IF;
      v_price := COALESCE(v_variant.selling_price, v_product.selling_price);
      v_name := left(v_product.name || ' – ' || COALESCE(public.variant_label(v_variant.size, v_variant.colour), ''), 300);
      v_sku := COALESCE(v_variant.sku, v_product.sku);
    END IF;

    -- Wholesale by the piece: the product's wholesale price, else its pack
    -- price shared out per piece. Pack and carton lines have their own price.
    v_tier := NULL;
    IF v_item->>'price' = 'wholesale' AND v_unit NOT IN ('pack', 'carton') THEN
      v_price := COALESCE(v_product.wholesale_price,
        CASE WHEN v_product.pack_size > 1 THEN ROUND(COALESCE(v_product.pack_price, v_product.pack_size * v_price) / v_product.pack_size, 2) END);
      IF v_price IS NULL THEN
        RAISE EXCEPTION '% has no wholesale price', v_product.name;
      END IF;
      v_tier := 'wholesale';
      v_any_wholesale := TRUE;
    END IF;

    -- Sold by the pack (12 pieces) or the carton (4 packs): stock still counts
    -- in pieces. The line keeps how many packs or cartons at what price, and
    -- quantity is the pieces it takes.
    v_pack_qty := NULL;
    IF v_unit IN ('pack', 'carton') THEN
      IF COALESCE(v_product.pack_size, 0) <= 1 THEN
        RAISE EXCEPTION '% isn''t sold by the pack', v_product.name;
      END IF;
      v_pack_price := COALESCE(v_product.pack_price, v_product.pack_size * v_price);
      v_pack_pieces := v_product.pack_size;
      v_pack_name := COALESCE(NULLIF(v_product.pack_name, ''), 'Pack');
      IF v_unit = 'carton' THEN
        IF COALESCE(v_product.carton_size, 0) <= 1 THEN
          RAISE EXCEPTION '% isn''t sold by the carton', v_product.name;
        END IF;
        v_pack_price := COALESCE(v_product.carton_price, v_product.carton_size * v_pack_price);
        v_pack_pieces := v_product.carton_size * v_product.pack_size;
        v_pack_name := COALESCE(NULLIF(v_product.carton_name, ''), 'Carton');
      END IF;
      v_pack_qty := v_quantity;
      v_quantity := v_pack_qty * v_pack_pieces;
      IF v_variant.id IS NOT NULL AND v_product.track_inventory AND v_variant.stock_qty < v_quantity
         AND NOT COALESCE(v_settings.allow_negative_stock, FALSE) THEN
        RAISE EXCEPTION 'Insufficient stock for % (%)', v_product.name, public.variant_label(v_variant.size, v_variant.colour);
      END IF;
      v_line_subtotal := v_pack_qty * v_pack_price;
      v_price := ROUND(v_pack_price / v_pack_pieces, 2);
    ELSE
      v_line_subtotal := v_quantity * v_price;
    END IF;
    v_tax_amount := ROUND((v_line_subtotal - v_discount) * v_product.tax_rate / 100, 2);
    v_line_total := v_line_subtotal - v_discount + v_tax_amount;

    INSERT INTO public.sale_items (
      sale_id, product_id, product_name, sku, quantity, unit_price, tax_rate, tax_amount, discount_amount, line_total, variant_id,
      pack_qty, pack_name, pack_size, pack_price, price_tier
    ) VALUES (
      v_sale_id, v_product.id, v_name, v_sku, v_quantity, v_price, v_product.tax_rate,
      v_tax_amount, v_discount, v_line_total, v_variant.id,
      v_pack_qty, CASE WHEN v_pack_qty IS NOT NULL THEN v_pack_name END,
      CASE WHEN v_pack_qty IS NOT NULL THEN v_pack_pieces END,
      CASE WHEN v_pack_qty IS NOT NULL THEN v_pack_price END,
      v_tier
    );

    v_subtotal := v_subtotal + v_line_subtotal;
    v_tax_total := v_tax_total + v_tax_amount;

    IF v_product.track_inventory THEN
      PERFORM public._apply_inventory_movement_internal(
        p_store_id, v_product.id, 'sale', -v_quantity, NULL, 'sale', v_sale_id, auth.uid()
      );
      IF v_variant.id IS NOT NULL THEN
        UPDATE public.product_variants SET stock_qty = stock_qty - v_quantity WHERE id = v_variant.id;
      END IF;
    END IF;
  END LOOP;

  -- Wholesale prices are for wholesalers: a customer saved as a wholesaler, or
  -- a manager's approval (their PIN), or staff who can approve it themselves.
  IF v_any_wholesale AND NOT COALESCE(v_customer.is_wholesaler, FALSE)
     AND NOT public.user_has_permission(auth.uid(), p_store_id, 'sales:override') THEN
    v_wholesale_by := public._consume_approval(p_store_id, 'wholesale', NULL, v_sale_id);
    IF v_wholesale_by IS NULL THEN
      RAISE EXCEPTION 'Wholesale prices need a wholesale customer or a manager''s approval';
    END IF;
  END IF;

  v_total := v_subtotal - COALESCE(p_discount_total, 0) + v_tax_total;

  IF v_total < 0 THEN
    RAISE EXCEPTION 'Sale total cannot be negative';
  END IF;

  FOR v_payment IN SELECT * FROM jsonb_array_elements(p_payments)
  LOOP
    IF (v_payment->>'amount')::NUMERIC <= 0 THEN
      RAISE EXCEPTION 'Payment amount must be greater than zero';
    END IF;

    IF v_payment->>'method' = 'credit' THEN
      IF p_customer_id IS NULL THEN
        RAISE EXCEPTION 'A customer is required to use the credit payment method';
      END IF;
      v_credit_amount := v_credit_amount + (v_payment->>'amount')::NUMERIC;
    END IF;

    IF v_payment->>'verificationStatus' = 'pending' THEN
      v_verification_status := 'pending';
    ELSE
      v_verification_status := 'verified';
    END IF;

    INSERT INTO public.sale_payments (sale_id, method, amount, reference, verification_status)
    VALUES (v_sale_id, v_payment->>'method', (v_payment->>'amount')::NUMERIC, v_payment->>'reference', v_verification_status);

    v_amount_paid := v_amount_paid + (v_payment->>'amount')::NUMERIC;
  END LOOP;

  IF v_amount_paid < v_total THEN
    RAISE EXCEPTION 'Amount paid is less than the sale total';
  END IF;

  IF v_credit_amount > 0 THEN
    v_new_balance := v_customer.balance + v_credit_amount;

    IF v_new_balance > v_customer.credit_limit THEN
      RAISE EXCEPTION 'Sale would exceed customer credit limit';
    END IF;
  END IF;

  IF p_customer_id IS NOT NULL AND COALESCE(v_settings.loyalty_enabled, FALSE) AND COALESCE(v_settings.loyalty_earn_rate, 0) > 0 THEN
    v_points_earned := FLOOR(v_total * v_settings.loyalty_earn_rate)::INTEGER;
  END IF;

  UPDATE public.sales
  SET subtotal = v_subtotal,
      discount_total = COALESCE(p_discount_total, 0),
      tax_total = v_tax_total,
      total = v_total,
      amount_paid = v_amount_paid,
      change_due = v_amount_paid - v_total,
      customer_id = p_customer_id,
      loyalty_points_earned = v_points_earned,
      approved_by = COALESCE(v_wholesale_by, approved_by)
  WHERE id = v_sale_id
  RETURNING * INTO v_sale;

  IF p_customer_id IS NOT NULL THEN
    v_new_balance := v_customer.balance + v_credit_amount;
    v_new_points := v_customer.loyalty_points + v_points_earned;

    IF v_credit_amount > 0 OR v_points_earned > 0 THEN
      UPDATE public.customers SET balance = v_new_balance, loyalty_points = v_new_points WHERE id = p_customer_id;
    END IF;

    IF v_credit_amount > 0 THEN
      INSERT INTO public.customer_credit_transactions (
        store_id, customer_id, type, amount, balance_before, balance_after, source_type, source_id, created_by
      ) VALUES (
        p_store_id, p_customer_id, 'sale_credit', v_credit_amount, v_customer.balance, v_new_balance, 'sale', v_sale_id, auth.uid()
      );
    END IF;

    IF v_points_earned > 0 THEN
      INSERT INTO public.customer_loyalty_transactions (
        store_id, customer_id, type, points, points_before, points_after, source_type, source_id, created_by
      ) VALUES (
        p_store_id, p_customer_id, 'earn', v_points_earned, v_customer.loyalty_points, v_new_points, 'sale', v_sale_id, auth.uid()
      );
    END IF;
  END IF;

  -- Take identified stock (fabric rolls, pharmacy batches, serial numbers) in
  -- the same step, so lot quantities can't drift from the sale. Whatever the
  -- lots can't cover stays ordinary stock, so a short lot never blocks a sale.
  PERFORM public.allocate_lots_for_sale(v_sale_id, FALSE);

  RETURN v_sale;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_sale(UUID, JSONB, JSONB, TEXT, TEXT, NUMERIC, TEXT, UUID, UUID) TO authenticated;

DO $record$ BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261206002001', 'sale_once') ON CONFLICT (version) DO NOTHING;
  END IF;
END $record$;

-- Shows a clear message in the SQL editor when this file has finished
SELECT 'Step 17 done. Each sale is now recorded once.' AS result;
