-- Google sign-up: Google sends given_name / family_name (or one full name),
-- not first_name / last_name. Fill the profile from whichever is there, so a
-- shop owner who joins with Google isn't left nameless.

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER AS $$
DECLARE
  v_meta JSONB := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb);
  v_full TEXT := NULLIF(btrim(COALESCE(v_meta->>'full_name', v_meta->>'name', '')), '');
BEGIN
  INSERT INTO public.users (id, email, first_name, last_name, status, email_verified_at)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(v_meta->>'first_name', ''), NULLIF(v_meta->>'given_name', ''), split_part(v_full, ' ', 1)),
    COALESCE(NULLIF(v_meta->>'last_name', ''), NULLIF(v_meta->>'family_name', ''),
             NULLIF(btrim(substr(v_full, length(split_part(v_full, ' ', 1)) + 1)), '')),
    'active',
    -- Google has already checked the email address
    CASE WHEN NEW.raw_app_meta_data->>'provider' = 'google' THEN now() ELSE NULL END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;
