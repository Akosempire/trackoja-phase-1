-- Platform admin needs two-step sign-in (an authenticator app code).
--
-- Every platform screen and RPC checks is_platform_admin() or
-- platform_user_has_permission(). From now on, when someone checks their OWN
-- access, the answer is "no" unless their session was confirmed with an
-- authenticator code (Supabase sets the token's aal claim to 'aal2'). A stolen
-- password on its own opens no platform data, whatever screen is used.
--
-- Checks made for someone else (internal functions passing another user's id)
-- and calls with no signed-in user (service role, cron) are unchanged.
--
-- Lost phone? In the Supabase dashboard: Authentication, Users, the admin's
-- row, "MFA factors", delete the factor. They set it up again on next visit.
--
-- To undo: re-run the two function bodies from 20260927000089 and
-- 20260926000067 (they are copied below without the new first check).

CREATE OR REPLACE FUNCTION public.platform_session_is_two_step(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  -- only the caller's own check needs the code; auth.uid() is null for internal calls
  SELECT p_user_id IS DISTINCT FROM auth.uid()
      OR auth.uid() IS NULL
      OR COALESCE(auth.jwt() ->> 'aal', 'aal1') = 'aal2';
$$;

REVOKE ALL ON FUNCTION public.platform_session_is_two_step(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_session_is_two_step(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_platform_admin(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_legacy BOOLEAN;
  v_roster BOOLEAN;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF NOT public.platform_session_is_two_step(p_user_id) THEN
    RETURN FALSE;
  END IF;

  SELECT u.is_platform_admin INTO v_legacy
  FROM public.users u
  WHERE u.id = p_user_id;

  IF COALESCE(v_legacy, FALSE) THEN
    RETURN TRUE;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = p_user_id
      AND pa.status = 'active'
  ) INTO v_roster;

  RETURN COALESCE(v_roster, FALSE);
END;
$$;

CREATE OR REPLACE FUNCTION public.platform_user_has_permission(p_user_id UUID, p_permission_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_level TEXT;
  v_status TEXT;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF NOT public.platform_session_is_two_step(p_user_id) THEN
    RETURN FALSE;
  END IF;

  SELECT pa.level, pa.status INTO v_level, v_status
  FROM public.platform_admins pa
  WHERE pa.user_id = p_user_id
  LIMIT 1;

  -- Explicit admin record governs when present.
  IF v_status IS NOT NULL THEN
    IF v_status <> 'active' THEN
      RETURN FALSE;
    END IF;
    IF v_level = 'super_admin' THEN
      RETURN TRUE;
    END IF;
    RETURN EXISTS (
      SELECT 1 FROM public.platform_admin_permissions pap
      WHERE pap.user_id = p_user_id AND pap.permission_key = p_permission_key
    );
  END IF;

  -- Fall back to the legacy flag so existing platform admins keep read access.
  IF public.is_platform_admin(p_user_id) THEN
    RETURN p_permission_key IN ('platform:view', 'platform:support', 'platform:manage_businesses');
  END IF;

  RETURN FALSE;
END;
$$;
