-- A shop's bank account, shown at the end of WhatsApp reminders and of
-- receipts with a balance, so customers can pay by transfer. Only the owner
-- or a manager can change it; everyone on the team can read it (cashiers send
-- receipts too). The same on Cloudflare: workers/api/migrations/0200_shop_bank_details.sql.

ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS bank_name TEXT;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS bank_account_number TEXT;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS bank_account_name TEXT;

CREATE OR REPLACE FUNCTION public.set_bank_details(p_store_id UUID, p_bank_name TEXT, p_account_number TEXT, p_account_name TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_bank TEXT := NULLIF(btrim(COALESCE(p_bank_name, '')), '');
  v_number TEXT := NULLIF(regexp_replace(COALESCE(p_account_number, ''), '\D', '', 'g'), '');
  v_name TEXT := NULLIF(btrim(COALESCE(p_account_name, '')), '');
BEGIN
  IF NOT public.user_has_permission(auth.uid(), p_store_id, 'store:update') THEN RAISE EXCEPTION 'Only an owner or manager can change this'; END IF;
  -- all three, or none (none removes them)
  IF (v_bank IS NULL) <> (v_number IS NULL) OR (v_bank IS NULL) <> (v_name IS NULL) THEN
    RAISE EXCEPTION 'Enter the bank, the account number and the account name';
  END IF;
  IF v_number IS NOT NULL AND length(v_number) <> 10 THEN RAISE EXCEPTION 'An account number has 10 digits'; END IF;
  IF length(COALESCE(v_bank, '')) > 60 OR length(COALESCE(v_name, '')) > 100 THEN RAISE EXCEPTION 'That name is too long'; END IF;
  INSERT INTO public.store_settings (store_id, bank_name, bank_account_number, bank_account_name)
  VALUES (p_store_id, v_bank, v_number, v_name)
  ON CONFLICT (store_id) DO UPDATE SET bank_name = EXCLUDED.bank_name, bank_account_number = EXCLUDED.bank_account_number,
    bank_account_name = EXCLUDED.bank_account_name, updated_at = now();
END; $$;

REVOKE ALL ON FUNCTION public.set_bank_details(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_bank_details(UUID, TEXT, TEXT, TEXT) TO authenticated;
