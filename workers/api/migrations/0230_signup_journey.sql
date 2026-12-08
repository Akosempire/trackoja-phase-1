-- Sign-up journey: where new owners get to and where they get stuck, for the
-- admin console's Sign-ups page. One row per step or error. A visitor is a
-- random id kept in the browser; once they sign in, the row also has their user.
-- Rows older than 180 days are removed by the daily job.

CREATE TABLE IF NOT EXISTS signup_events (
  id TEXT PRIMARY KEY,
  visitor_id TEXT NOT NULL,
  user_id TEXT,
  email TEXT,
  step TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'step' CHECK (kind IN ('step', 'error')),
  detail TEXT,
  path TEXT,
  device TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS signup_events_created ON signup_events (created_at);
CREATE INDEX IF NOT EXISTS signup_events_visitor ON signup_events (visitor_id, created_at);
CREATE INDEX IF NOT EXISTS signup_events_user ON signup_events (user_id);
