-- Barcode lookups from free product databases (Open Food Facts and its sister
-- sites, UPCitemdb's free trial), remembered so the same barcode isn't asked
-- for again: found answers for 30 days, "not found" for 3 days. Shared by all
-- shops: it holds only what those public databases say (name, brand, size,
-- photo address), never anything a shop typed.

CREATE TABLE IF NOT EXISTS barcode_lookups (
  barcode TEXT PRIMARY KEY,
  found INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  name TEXT,
  brand TEXT,
  quantity TEXT,
  image_url TEXT,
  fetched_by TEXT,
  fetched_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS barcode_lookups_fetched ON barcode_lookups (fetched_by, fetched_at);
