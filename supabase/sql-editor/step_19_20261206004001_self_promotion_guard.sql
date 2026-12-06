-- Security fix: signed-in users could change protected columns on their own
-- rows straight through the public API.
--
-- * users: anyone could set is_platform_admin / is_platform_super_admin on
--   themselves and become a platform owner. Also email, status, verification.
-- * organizations: an owner could set billing_status, is_sandbox (test-mode
--   payments), trial dates or the plan on their own business without paying.
--
-- Direct changes from the app (roles authenticated/anon) may now only touch the
-- ordinary columns. The app's own server functions (SECURITY DEFINER, run as
-- the owner role) and the service role are unaffected.

CREATE OR REPLACE FUNCTION public.guard_user_row()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.is_platform_admin := FALSE;
    NEW.is_platform_super_admin := FALSE;
    NEW.status := 'active';
    NEW.email_verified_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at
     OR NEW.is_platform_admin IS DISTINCT FROM OLD.is_platform_admin
     OR NEW.is_platform_super_admin IS DISTINCT FROM OLD.is_platform_super_admin
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'You can only change your name, phone, photo and current business';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_user_row ON public.users;
CREATE TRIGGER guard_user_row BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_row();

CREATE OR REPLACE FUNCTION public.guard_organization_row()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.billing_status := 'suspended';  -- what the app sends; real access comes from the plan
    NEW.is_sandbox := FALSE;
    NEW.trial_ends_at := NULL;
    NEW.subscription_plan_id := NULL;
    NEW.deletion_requested_at := NULL;
    NEW.deletion_due_at := NULL;
    NEW.deletion_requested_by := NULL;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
     OR NEW.billing_status IS DISTINCT FROM OLD.billing_status
     OR NEW.is_sandbox IS DISTINCT FROM OLD.is_sandbox
     OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
     OR NEW.subscription_plan_id IS DISTINCT FROM OLD.subscription_plan_id
     OR NEW.deletion_requested_at IS DISTINCT FROM OLD.deletion_requested_at
     OR NEW.deletion_due_at IS DISTINCT FROM OLD.deletion_due_at
     OR NEW.deletion_requested_by IS DISTINCT FROM OLD.deletion_requested_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Billing, plan and ownership can only be changed by TrackOja';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_organization_row ON public.organizations;
CREATE TRIGGER guard_organization_row BEFORE INSERT OR UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.guard_organization_row();
