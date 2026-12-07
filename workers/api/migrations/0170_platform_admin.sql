-- Platform dashboard area: platform settings, admins, developer mode, support
-- sessions and notes, notification templates and keys for outside services.
-- updated_at triggers are in 0004_core.sql. The other Postgres triggers on these
-- tables were updated_at only, apart from validate_billing_settings below.

-- validate_billing_settings: the billing switches only take values the app understands.
-- A bare LIVE (not JSON) is let through for the payment switch: Postgres stored jsonb
-- so it never arose there, and the other D1 readers already accept it.
CREATE TRIGGER IF NOT EXISTS platform_billing_settings_insert BEFORE INSERT ON platform_settings FOR EACH ROW
WHEN NEW.key IN ('billing.payment_system', 'billing.trial_enabled', 'billing.default_trial_days')
BEGIN
  SELECT CASE
    WHEN NEW.key = 'billing.payment_system'
      AND COALESCE(CASE WHEN json_valid(NEW.value) THEN json(NEW.value) END, '"' || NEW.value || '"') NOT IN ('"DISABLED"', '"TEST"', '"LIVE"')
      THEN RAISE(ABORT, 'Choose DISABLED, TEST or LIVE')
    WHEN NEW.key = 'billing.trial_enabled'
      AND COALESCE(CASE WHEN json_valid(NEW.value) THEN json_type(NEW.value) END, '') NOT IN ('true', 'false')
      THEN RAISE(ABORT, 'Trial availability must be true or false')
    WHEN NEW.key = 'billing.default_trial_days'
      AND (COALESCE(CASE WHEN json_valid(NEW.value) THEN json_type(NEW.value) END, '') <> 'integer'
        OR (CASE WHEN json_valid(NEW.value) THEN json(NEW.value) END) GLOB '*[^0-9]*')
      THEN RAISE(ABORT, 'Trial duration must be a whole number of days')
    WHEN NEW.key = 'billing.default_trial_days' AND CAST(json(NEW.value) AS INTEGER) NOT BETWEEN 1 AND 365
      THEN RAISE(ABORT, 'Trial duration must be from 1 to 365 days')
  END;
END;

CREATE TRIGGER IF NOT EXISTS platform_billing_settings_update BEFORE UPDATE ON platform_settings FOR EACH ROW
WHEN NEW.key IN ('billing.payment_system', 'billing.trial_enabled', 'billing.default_trial_days')
BEGIN
  SELECT CASE
    WHEN NEW.key = 'billing.payment_system'
      AND COALESCE(CASE WHEN json_valid(NEW.value) THEN json(NEW.value) END, '"' || NEW.value || '"') NOT IN ('"DISABLED"', '"TEST"', '"LIVE"')
      THEN RAISE(ABORT, 'Choose DISABLED, TEST or LIVE')
    WHEN NEW.key = 'billing.trial_enabled'
      AND COALESCE(CASE WHEN json_valid(NEW.value) THEN json_type(NEW.value) END, '') NOT IN ('true', 'false')
      THEN RAISE(ABORT, 'Trial availability must be true or false')
    WHEN NEW.key = 'billing.default_trial_days'
      AND (COALESCE(CASE WHEN json_valid(NEW.value) THEN json_type(NEW.value) END, '') <> 'integer'
        OR (CASE WHEN json_valid(NEW.value) THEN json(NEW.value) END) GLOB '*[^0-9]*')
      THEN RAISE(ABORT, 'Trial duration must be a whole number of days')
    WHEN NEW.key = 'billing.default_trial_days' AND CAST(json(NEW.value) AS INTEGER) NOT BETWEEN 1 AND 365
      THEN RAISE(ABORT, 'Trial duration must be from 1 to 365 days')
  END;
END;

-- Values of the keys for outside services (Postgres kept them in Supabase Vault).
-- ciphertext is 'v1:<iv>:<data>', AES-GCM under a key made from the Worker secret
-- KEYS_ENCRYPTION_KEY; only the Worker can read it (serverIntegrationKeys). No
-- direct read or write from the app reaches this table.
CREATE TABLE IF NOT EXISTS integration_key_secrets (
  name TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
