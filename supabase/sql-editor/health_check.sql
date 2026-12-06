-- TrackOja database health check. Read-only: it changes nothing.
-- Paste into Supabase SQL Editor and run. Every row should say OK.

WITH expected(version, name) AS (VALUES ('20260612000001','auth_schema'),('20260612000002','organizations_schema'),('20260612000003','roles_permissions_schema'),('20260612000004','stores_schema'),('20260612000005','audit_logging_schema'),('20260612000006','rls_policies'),('20260612000007','seed_initial_data'),('20260612000008','missing_insert_policies'),('20260612000009','handle_new_user_trigger'),('20260612000010','fix_rls_recursion'),('20260612000011','audit_log_triggers'),('20260612000012','storage_buckets'),('20260613000013','products_categories_schema'),('20260613000014','inventory_rbac_seed'),('20260613000015','inventory_movements_schema'),('20260613000016','inventory_rls_policies'),('20260613000017','inventory_audit_triggers'),('20260614000018','sales_schema'),('20260614000019','sales_rbac_seed'),('20260614000020','sales_functions'),('20260614000021','sales_rls_policies'),('20260614000022','sales_audit_triggers'),('20260614000023','customers_schema'),('20260614000024','customers_rbac_seed'),('20260614000025','customers_functions'),('20260614000026','customers_rls_policies'),('20260614000027','customers_audit_triggers'),('20260614000028','reports_functions'),('20260614000029','subscriptions_schema'),('20260614000030','subscriptions_seed'),('20260614000031','subscriptions_functions'),('20260614000032','subscriptions_rls_policies'),('20260614000033','subscriptions_audit_triggers'),('20260614000034','platform_admin_schema'),('20260614000035','platform_dashboard_functions'),('20260614000036','payments_schema'),('20260614000037','payments_rbac_seed'),('20260614000038','payments_functions'),('20260614000039','payments_rls_policies'),('20260614000040','payments_audit_triggers'),('20260614000041','devices_schema'),('20260614000042','devices_rbac_seed'),('20260614000043','devices_functions'),('20260614000044','devices_rls_policies'),('20260614000045','devices_audit_triggers'),('20260614000046','devices_session_token_auth'),('20260614000047','opay_webhook_functions'),('20260614000048','devices_transaction_status_audit'),('20260614000049','fix_owner_manager_permissions'),('20260614000050','fix_create_sale_overload'),('20260614000052','drop_diag_duplicate_functions'),('20260614000053','fix_role_permissions_rls'),('20260614000054','accept_staff_invitations'),('20260614000055','store_members_nullable_user'),('20260615000056','product_images_storage'),('20260615000057','backfill_missing_user_profiles'),('20260615000058','get_sales_profit_summary'),('20260615000059','platform_inventory_overview'),('20260619000060','business_category'),('20260619000061','restaurant_orders'),('20260619000062','platform_org_business_category'),('20260926000063','platform_products_schema'),('20260926000064','platform_activation_keys_schema'),('20260926000065','platform_developer_mode_schema'),('20260926000066','platform_operations_schema'),('20260926000067','platform_admin_rbac_seed'),('20260926000068','platform_products_seed'),('20260926000069','platform_products_functions'),('20260926000071','platform_activation_support_functions'),('20260926000072','platform_developer_mode_functions'),('20260926000073','platform_my_permissions'),('20260926000074','platform_products_plan_ladder'),('20260926000075','backfill_org_product_entitlements'),('20260926000076','stock_identity_schema'),('20260926000077','stock_identity_functions'),('20260926000078','allocate_lots_to_sale'),('20260926000079','stock_lot_rotation_order'),('20260926000080','lot_movement_ledger_consistency'),('20260926000081','suppliers_expenses_schema'),('20260926000082','suppliers_expenses_functions'),('20260926000083','purchases'),('20260926000084','tailoring_jobs'),('20260926000085','tailoring_job_functions'),('20260926000086','material_quotes'),('20260926000087','material_quote_functions'),('20260927000088','audit_log_actor_nullable'),('20260927000089','platform_owner_hardening'),('20260927000090','entitlement_and_impersonation_fixes'),('20260927000091','platform_admin_management'),('20260927000092','billing_single_source'),('20260927000093','platform_role_baselines_billing'),('20260927000094','checkout_records_its_cycle'),('20260927000095','payments_fail_closed'),('20260927000096','platform_business_billing_email'),('20260928000096','commercial_lifecycle'),('20260928000097','merge_trackoja_works'),('20260928000098','onboarding_entry_resolution'),('20260928000099','platform_admin_workspace_routing'),('20260928000100','merchant_pos_foundation'),('20260928000101','merchant_pos_functions'),('20260928000102','platform_moniepoint_health'),('20260929000001','onboarding_business_creation_fix'),('20260929000002','free_trial_billing'),('20260929000003','trial_access_rules'),('20260929000004','trial_admin_reporting'),('20261001000001','refusal_must_persist'),('20261001000002','platform_transactions_view'),('20261001000003','customer_billing_document'),('20261029000001','usetally_link'),('20261030001000','till_sessions'),('20261030002001','restock_counts_transfers'),('20261030003001','product_variants'),('20261030004001','account_usage_digest'),('20261031001001','register_mode'),('20261031002001','roles_overrides_cost_privacy'),('20261109001001','packs'),('20261109002001','wholesale_price'),('20261109003001','wholesalers')),
missing_migrations AS (
  SELECT e.version || '_' || e.name AS item FROM expected e
  WHERE NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations m WHERE m.version = e.version)
    AND e.version <> '20260614000052'  -- drops temporary diagnostics only
),
no_rls AS (
  SELECT c.relname AS item FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
),
key_columns(tbl, col) AS (VALUES
  ('products','pack_size'), ('products','pack_name'), ('products','pack_price'), ('products','wholesale_price'),
  ('customers','is_wholesaler'), ('till_sessions','id'), ('product_variants','id'), ('merchant_registers','id'),
  ('merchant_provider_connections','id'), ('sales','id')
),
missing_columns AS (
  SELECT k.tbl || '.' || k.col AS item FROM key_columns k
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=k.tbl AND c.column_name=k.col)
),
key_functions(fn) AS (VALUES
  ('create_sale'), ('user_has_permission'), ('resolve_my_trackoja_entry'), ('list_my_trackoja_workspaces'),
  ('set_default_moniepoint_terminal'), ('get_usetally_link_status'), ('_apply_cost_privacy')
),
missing_functions AS (
  SELECT k.fn AS item FROM key_functions k
  WHERE NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=k.fn)
),
counts AS (
  SELECT (SELECT count(*) FROM public.organizations) AS businesses,
         (SELECT count(*) FROM public.stores) AS stores,
         (SELECT count(*) FROM public.products) AS products,
         (SELECT count(*) FROM public.sales) AS sales
)
SELECT 'All migrations recorded' AS check,
       CASE WHEN count(*) = 0 THEN 'OK' ELSE 'PROBLEM' END AS status,
       COALESCE(string_agg(item, ', '), 'All ' || (SELECT count(*) FROM expected) || ' found') AS detail
FROM missing_migrations
UNION ALL
SELECT 'Every table protected by row-level security',
       CASE WHEN count(*) = 0 THEN 'OK' ELSE 'PROBLEM' END,
       COALESCE('Not protected: ' || string_agg(item, ', '), 'All public tables protected')
FROM no_rls
UNION ALL
SELECT 'Carton, wholesale, till, variants and POS columns',
       CASE WHEN count(*) = 0 THEN 'OK' ELSE 'PROBLEM' END,
       COALESCE('Missing: ' || string_agg(item, ', '), 'All present')
FROM missing_columns
UNION ALL
SELECT 'Key database functions',
       CASE WHEN count(*) = 0 THEN 'OK' ELSE 'PROBLEM' END,
       COALESCE('Missing: ' || string_agg(item, ', '), 'All present')
FROM missing_functions
UNION ALL
SELECT 'Your data', 'OK',
       businesses || ' businesses, ' || stores || ' stores, ' || products || ' products, ' || sales || ' sales'
FROM counts;
