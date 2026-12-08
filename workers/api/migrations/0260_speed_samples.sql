-- How fast the app is for real shops: each row is one request the app made
-- (or the time to open the app), with where Cloudflare answered it (colo), the
-- country and the network type. For the admin console's Speed page. Signed-in
-- people only; no request content. Rows older than 30 days are removed daily.

CREATE TABLE IF NOT EXISTS speed_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('request', 'open')),
  name TEXT NOT NULL,
  ms INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  colo TEXT,
  country TEXT,
  net TEXT,
  device TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS speed_samples_created ON speed_samples (created_at);
