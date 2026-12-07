#!/usr/bin/env bash
# Starts the throwaway local Postgres (cloud workspace only) and makes sure the
# tk_test database exists with every migration. Safe to run again.
export PGHOST=/tmp PGPORT=54322 PGUSER=postgres
pg_isready -q || { su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata -o '-p 54322 -k /tmp' -l /tmp/pgdata/log start" >/dev/null 2>&1; for i in 1 2 3 4 5 6 7 8 9 10; do pg_isready -q && break; sleep 1; done; }
psql -Atqc "select 1 from pg_database where datname='tk_ref'" -d postgres | grep -q 1 || {
  psql -q -d postgres -c "create database tk_ref" && psql -q -X -d tk_ref -f "$(dirname "$0")/../../supabase/tests/00_supabase_shim.sql" >/dev/null &&
  for f in "$(dirname "$0")"/../../supabase/migrations/*.sql; do PGOPTIONS="-c client_min_messages=warning" psql -q -X -v ON_ERROR_STOP=1 -d tk_ref -f "$f" >/dev/null || echo "migration failed: $f"; done; }
echo "Postgres up. Reference database (read the old functions here): psql -d tk_ref"
