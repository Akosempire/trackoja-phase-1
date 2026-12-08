-- A shop's bank account for WhatsApp reminders and receipts with a balance
-- (supabase/migrations/20261208004001_shop_bank_details.sql on Postgres).
ALTER TABLE store_settings ADD COLUMN bank_name TEXT;
ALTER TABLE store_settings ADD COLUMN bank_account_number TEXT;
ALTER TABLE store_settings ADD COLUMN bank_account_name TEXT;
