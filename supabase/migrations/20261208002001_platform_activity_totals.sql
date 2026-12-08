-- Everything shops have done on TrackOja, for the admin console's Overview:
-- people on a team, people who sold in the last 30 days, completed sales, money
-- taken (refunds come off) and active products. Test businesses don't count.
-- The same call on Cloudflare: workers/api/src/rpc/platform-admin/dashboard.ts.

CREATE OR REPLACE FUNCTION public.get_platform_activity_totals()
RETURNS TABLE (
  people BIGINT,
  people_selling_30d BIGINT,
  sales_count BIGINT,
  sales_count_30d BIGINT,
  money_processed NUMERIC,
  money_processed_30d NUMERIC,
  products BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_since TIMESTAMPTZ := now() - interval '30 days';
BEGIN
  IF NOT public.platform_user_has_permission(auth.uid(), 'platform:view') THEN
    RAISE EXCEPTION 'Permission denied: platform:view required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH real_stores AS (
    SELECT st.id FROM public.stores st JOIN public.organizations o ON o.id = st.org_id WHERE NOT COALESCE(o.is_sandbox, false)
  ), sold AS (
    SELECT s.* FROM public.sales s WHERE s.store_id IN (SELECT id FROM real_stores) AND s.status = 'completed'
  )
  SELECT
    (SELECT COUNT(DISTINCT sm.user_id) FROM public.store_members sm WHERE sm.store_id IN (SELECT id FROM real_stores) AND sm.status = 'active' AND sm.user_id IS NOT NULL),
    (SELECT COUNT(DISTINCT COALESCE(sold.cashier_id, sold.created_by)) FROM sold WHERE sold.created_at >= v_since),
    (SELECT COUNT(*) FROM sold),
    (SELECT COUNT(*) FROM sold WHERE sold.created_at >= v_since),
    (SELECT COALESCE(SUM(sold.total - COALESCE(sold.refunded_amount, 0)), 0) FROM sold),
    (SELECT COALESCE(SUM(sold.total - COALESCE(sold.refunded_amount, 0)), 0) FROM sold WHERE sold.created_at >= v_since),
    (SELECT COUNT(*) FROM public.products p WHERE p.store_id IN (SELECT id FROM real_stores) AND p.status = 'active');
END;
$$;

REVOKE ALL ON FUNCTION public.get_platform_activity_totals() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_activity_totals() TO authenticated;
