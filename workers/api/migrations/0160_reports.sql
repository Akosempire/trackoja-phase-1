-- Reports area: sales reports, expenses, tailoring jobs, material quotes and the
-- daily email.
--
-- Triggers: in Postgres these tables (expenses, tailoring_jobs, material_quotes
-- and their related tailoring_*, material_quote_* and digest_log tables) had only
-- two triggers each, both already covered elsewhere:
--   handle_updated_at                 -> 0004_core.sql (*_updated_at)
--   block_writes_while_impersonating  -> guardWrite() in the Worker and query.ts
-- so there is nothing more to port here. The audit rows, job numbers, status
-- history and booking deposit that Postgres wrote inside the functions are
-- written by the Worker code in src/rpc/reports/*, in the same batch.
--
-- Indexes the reports lean on: every sales report filters a store's sales by
-- status and a created_at range, and the daily email counts sales voided in a day.
CREATE INDEX IF NOT EXISTS "idx_sales_store_status_created" ON "sales" (store_id, status, created_at);
CREATE INDEX IF NOT EXISTS "idx_sales_store_voided_at" ON "sales" (store_id, voided_at) WHERE voided_at IS NOT NULL;
