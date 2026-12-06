-- Keys for outside services (Paystack, OPay, Moniepoint, Usetally, photos...),
-- set from the platform dashboard instead of the Cloudflare or Supabase console.
--
-- * The value goes into Supabase Vault (encrypted at rest). It is never sent
--   back to a browser: the dashboard only sees whether a key is set, its last
--   four characters (for long keys) and who changed it when.
-- * Only a platform super admin can set or remove a key. Operators with
--   platform:manage_integrations can see the status.
-- * The server functions read the values with server_integration_keys(), which
--   only the service role can call. A key set here wins over the same name set
--   in Cloudflare or Supabase secrets; removing it falls back to those.
-- * SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY can't be set here: the server
--   needs them to read this list, so they stay in Cloudflare.

CREATE TABLE IF NOT EXISTS public.integration_keys (
  name TEXT PRIMARY KEY CHECK (name ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  vault_id UUID NOT NULL,
  hint TEXT,
  updated_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.integration_key_events (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('set', 'removed')),
  hint TEXT,
  actor_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.integration_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_key_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.integration_keys FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.integration_key_events FROM PUBLIC, anon, authenticated;

-- Last four characters, only for keys long enough that it gives nothing away
CREATE OR REPLACE FUNCTION public._integration_key_hint(p_value TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN length(p_value) >= 12 THEN right(p_value, 4) END;
$$;
REVOKE ALL ON FUNCTION public._integration_key_hint(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._integration_key_check_name(p_name TEXT)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE v TEXT := upper(btrim(coalesce(p_name, '')));
BEGIN
  IF v !~ '^[A-Z][A-Z0-9_]{1,63}$' THEN
    RAISE EXCEPTION 'Key names use capital letters, numbers and _, like PAYSTACK_SECRET_KEY_LIVE';
  END IF;
  IF v IN ('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY') THEN
    RAISE EXCEPTION '% stays in Cloudflare: the server needs it to read these keys', v;
  END IF;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public._integration_key_check_name(TEXT) FROM PUBLIC, anon, authenticated;

-- Status of every key set here. Never the value.
CREATE OR REPLACE FUNCTION public.platform_integration_keys()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.platform_user_has_permission(auth.uid(), 'platform:manage_integrations')
    OR public.is_platform_super_admin(auth.uid())
  ) THEN
    RAISE EXCEPTION 'Platform integrations permission required';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'name', k.name,
      'hint', k.hint,
      'updatedAt', k.updated_at,
      'updatedBy', coalesce(nullif(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email)
    ) ORDER BY k.name)
    FROM public.integration_keys k
    LEFT JOIN public.users u ON u.id = k.updated_by
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.platform_integration_keys() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_integration_keys() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_set_integration_key(p_name TEXT, p_value TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name TEXT;
  v_value TEXT := btrim(coalesce(p_value, ''));
  v_vault UUID;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_platform_super_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only a platform owner can change keys';
  END IF;
  v_name := public._integration_key_check_name(p_name);
  IF v_value = '' THEN RAISE EXCEPTION 'Enter the key'; END IF;
  IF length(v_value) > 8192 THEN RAISE EXCEPTION 'That key is too long'; END IF;

  SELECT vault_id INTO v_vault FROM public.integration_keys WHERE name = v_name FOR UPDATE;
  IF v_vault IS NOT NULL AND EXISTS (SELECT 1 FROM vault.secrets WHERE id = v_vault) THEN
    PERFORM vault.update_secret(v_vault, v_value);
  ELSE
    -- reuse a leftover Vault entry under the same name (create_secret would clash)
    SELECT id INTO v_vault FROM vault.secrets WHERE name = 'trackoja_key:' || v_name;
    IF v_vault IS NOT NULL THEN
      PERFORM vault.update_secret(v_vault, v_value);
    ELSE
      v_vault := vault.create_secret(v_value, 'trackoja_key:' || v_name, 'Set from the TrackOja platform dashboard');
    END IF;
  END IF;

  INSERT INTO public.integration_keys (name, vault_id, hint, updated_by, updated_at)
  VALUES (v_name, v_vault, public._integration_key_hint(v_value), auth.uid(), now())
  ON CONFLICT (name) DO UPDATE
    SET vault_id = EXCLUDED.vault_id, hint = EXCLUDED.hint,
        updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  INSERT INTO public.integration_key_events (name, action, hint, actor_id)
  VALUES (v_name, 'set', public._integration_key_hint(v_value), auth.uid());

  RETURN jsonb_build_object('name', v_name, 'hint', public._integration_key_hint(v_value), 'updatedAt', now());
END;
$$;
REVOKE ALL ON FUNCTION public.platform_set_integration_key(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_integration_key(TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_remove_integration_key(p_name TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_name TEXT;
  v_vault UUID;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_platform_super_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only a platform owner can change keys';
  END IF;
  v_name := public._integration_key_check_name(p_name);
  DELETE FROM public.integration_keys WHERE name = v_name RETURNING vault_id INTO v_vault;
  IF v_vault IS NULL THEN RETURN; END IF;
  -- blank the value first, so it's gone even if this role may not delete Vault rows
  PERFORM vault.update_secret(v_vault, '');
  BEGIN
    DELETE FROM vault.secrets WHERE id = v_vault;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO public.integration_key_events (name, action, actor_id) VALUES (v_name, 'removed', auth.uid());
END;
$$;
REVOKE ALL ON FUNCTION public.platform_remove_integration_key(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_remove_integration_key(TEXT) TO authenticated;

-- The values, for the server functions only (Cloudflare Worker / Supabase Edge)
CREATE OR REPLACE FUNCTION public.server_integration_keys()
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_object_agg(k.name, s.decrypted_secret), '{}'::jsonb)
  FROM public.integration_keys k
  JOIN vault.decrypted_secrets s ON s.id = k.vault_id
  WHERE coalesce(s.decrypted_secret, '') <> '';
$$;
REVOKE ALL ON FUNCTION public.server_integration_keys() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.server_integration_keys() TO service_role;
