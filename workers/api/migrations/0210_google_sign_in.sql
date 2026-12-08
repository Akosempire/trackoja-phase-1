-- Continue with Google on Cloudflare.
-- auth_oauth_states: one row per trip to Google (the state and PKCE verifier), used once.
-- auth_handoffs: a one-time code the app swaps for a session after Google sends the person back,
-- so tokens never travel in the page address. Both are stored hashed and expire in minutes.

CREATE TABLE IF NOT EXISTS auth_oauth_states (
  id TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  redirect_to TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_oauth_states_state ON auth_oauth_states (state_hash);

CREATE TABLE IF NOT EXISTS auth_handoffs (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_handoffs_code ON auth_handoffs (code_hash);
