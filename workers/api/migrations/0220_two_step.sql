-- Two-step sign-in with an authenticator app (TOTP), for the admin console.
-- A session confirmed with a code is 'aal2' (as Supabase called it); platform
-- admin rights only count in such a session.
-- Lost phone? Delete the person's row here and they set it up again:
--   npx wrangler d1 execute trackoja --remote --command "DELETE FROM auth_factors WHERE user_id = (SELECT id FROM auth_users WHERE lower(email) = 'name@example.com')"

CREATE TABLE IF NOT EXISTS auth_factors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  friendly_name TEXT,
  secret TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'verified')),
  last_used_step INTEGER,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS auth_factors_user ON auth_factors (user_id);

ALTER TABLE auth_sessions ADD COLUMN aal TEXT NOT NULL DEFAULT 'aal1';
