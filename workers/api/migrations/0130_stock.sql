-- Stock: the Postgres triggers on purchases, suppliers, stock_counts,
-- stock_count_lines, stock_transfers and stock_transfer_lines.
--
-- In Postgres these tables only had handle_updated_at (purchases, suppliers:
-- 0004_core.sql does it) and block_writes_while_impersonating (purchases,
-- suppliers: guardWrite in the Worker and query.ts do it). The stock counts and
-- transfers tables had none. So there is nothing to port; the inventory
-- movement, lot and variant triggers belong to selling (0100_selling.sql).
--
-- Indexes for lookups the stock calls make that Postgres answered from its
-- own indexes or a sequential scan of a small table.

-- record_supplier_payment: a supplier's unpaid deliveries, oldest first
CREATE INDEX IF NOT EXISTS "idx_purchases_store_supplier_date" ON "purchases" (store_id, supplier_id, purchased_on, created_at);

-- save_product_variants and ensure_product_barcodes: is this barcode used in the store?
CREATE INDEX IF NOT EXISTS "idx_products_store_barcode" ON "products" (store_id, barcode) WHERE barcode IS NOT NULL;
