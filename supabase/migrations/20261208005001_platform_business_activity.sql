-- What each business has done on TrackOja, for the admin console's business
-- list and business page: completed sales (all time and last 30 days), money
-- taken (refunds come off), active products, the last sale, when someone on the
-- team last signed in, and a phone number to reach the owner.
-- Pass an org id for one business, or NULL for all of them.
-- The same call on Cloudflare: workers/api/src/rpc/platform-admin/dashboard.ts.

CREATE OR REPLACE FUNCTION public.get_platform_business_activity(p_org_id UUID DEFAULT NULL)
RETURNS TABLE (
  org_id UUID,
  sales_count BIGINT,
  sales_count_30d BIGINT,
  money_processed NUMERIC,
  money_processed_30d NUMERIC,
  products BIGINT,
  last_sale_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  owner_phone TEXT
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
  SELECT
    o.id,
    COALESCE(sa.n, 0),
    COALESCE(sa.n30, 0),
    COALESCE(sa.money, 0),
    COALESCE(sa.money30, 0),
    COALESCE(pr.n, 0),
    sa.last_at,
    seen.last_at,
    COALESCE(
      NULLIF(trim(ou.phone), ''),
      (SELECT NULLIF(trim(st.phone), '') FROM public.stores st WHERE st.org_id = o.id AND NULLIF(trim(st.phone), '') IS NOT NULL ORDER BY st.created_at LIMIT 1)
    )
  FROM public.organizations o
  LEFT JOIN public.users ou ON ou.id = o.owner_id
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*) AS n,
      COUNT(*) FILTER (WHERE s.created_at >= v_since) AS n30,
      SUM(s.total - COALESCE(s.refunded_amount, 0)) AS money,
      SUM(s.total - COALESCE(s.refunded_amount, 0)) FILTER (WHERE s.created_at >= v_since) AS money30,
      MAX(s.created_at) AS last_at
    FROM public.sales s
    JOIN public.stores st ON st.id = s.store_id
    WHERE st.org_id = o.id AND s.status = 'completed'
  ) sa ON true
  LEFT JOIN LATERAL (
    SELECT COUNT(*) AS n
    FROM public.products p
    JOIN public.stores st ON st.id = p.store_id
    WHERE st.org_id = o.id AND p.status = 'active'
  ) pr ON true
  LEFT JOIN LATERAL (
    SELECT MAX(COALESCE(au.last_sign_in_at, u.last_login_at)) AS last_at
    FROM public.store_members sm
    JOIN public.stores st ON st.id = sm.store_id
    LEFT JOIN public.users u ON u.id = sm.user_id
    LEFT JOIN auth.users au ON au.id = sm.user_id
    WHERE st.org_id = o.id AND sm.user_id IS NOT NULL
  ) seen ON true
  WHERE p_org_id IS NULL OR o.id = p_org_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_platform_business_activity(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_business_activity(UUID) TO authenticated;
