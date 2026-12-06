# What SQLite doesn't enforce

Generated with 0002_schema.sql. The data API checks these instead.

- integration_keys: check `integration_keys_name_check` `CHECK ((name ~ '^[A-Z][A-Z0-9_]{1,63}$'::text))` enforced by the API
- merchant_payment_attempts: check `merchant_payment_attempts_merchant_reference_check` `CHECK ((merchant_reference ~ '^TRKOJA-[A-Fa-f0-9]{32}-[A-Fa-f0-9]{12}$'::text))` enforced by the API
- usage_daily: check `usage_daily_area_check` `CHECK ((area ~ '^/[a-z0-9/:_-]{0,79}$'::text))` enforced by the API
