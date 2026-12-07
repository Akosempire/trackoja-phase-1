# Moving TrackOja off Supabase, onto Cloudflare D1

Decided 6 Dec 2026: everything moves to Cloudflare. The database becomes D1,
sign-in moves to the Worker (email + password, six-digit codes by email through
Brevo), and existing businesses are copied over. Supabase stays read-only for a
few weeks after the switch as a backup, then it's closed.

## What has to move

| Part | Today (Supabase) | On Cloudflare |
| --- | --- | --- |
| Tables | 97 Postgres tables | 97 D1 tables, generated (`workers/api/migrations/0002_schema.sql`) |
| Business rules | 315 database functions (selling, stock, voids, packs, cartons, tills, billing…) | TypeScript in the Worker, one module per area |
| Automatic steps | 81 triggers (stock movements, timestamps, audit rows, price guards) | Called inside the same Worker code, in one D1 batch |
| Who sees what | 129 row security policies | Checked by the Worker for every read and write |
| App calls | 144 named calls + direct reads of 30 tables | The same calls, sent to `api.trackoja.cv` |
| Sign-in | Supabase Auth | `/auth/v1/*` on the Worker, Brevo codes |
| Keys from the dashboard | Supabase Vault | D1, encrypted with a key kept in Cloudflare |
| Scheduled jobs | pg_cron (daily jobs, Usetally sync) | Worker cron triggers |
| Photos | R2 | R2 (no change) |

SQLite has no stored procedures, so the database functions can't be copied as
they are. Each one is rewritten and tested against the same cases the Postgres
tests cover (`supabase/tests`), so behaviour stays the same.

## Order of work

Each stage ships behind the current app; nothing changes for shops until the switch.

1. **Foundations** (done): D1 schema generator, sign-in with Brevo codes, test
   database on `node:sqlite`. D1 database `trackoja` created (Western Europe);
   its tables are applied on every Worker deploy.
2. **Data API** (done): `src/config/d1Client.ts` answers the app's `auth`,
   `from`, `rpc` and `functions` calls through the Worker (`/auth/v1`,
   `/rest/v1/query`, `/rest/v1/rpc/<name>`). `workers/api/src/data/rules.ts`
   replaces the row security policies for the 30 tables the app reads directly;
   every other table is closed except through named calls. Switch the app over
   with `VITE_BACKEND=cloudflare` (only once every stage below is done).
3. **Named calls** (done): all 150 calls the app makes (selling, packs and
   cartons, voids, refunds, tills, customers, stock, team, settings, devices,
   billing, reports, platform) are rewritten in `workers/api/src/rpc/` and tested
   in `tests/d1/`.
4. **Server functions** (done): the same files in `supabase/functions/` run on
   D1. `_shared/db.ts` hands them a D1 client (`workers/api/src/server-client.ts`)
   when the Worker has `BACKEND=cloudflare`; otherwise supabase-js as today.
5. **Dashboard keys** (done): kept in D1, encrypted with the Worker secret
   `KEYS_ENCRYPTION_KEY`. The copy below brings the current ones across.
6. **Scheduled jobs** (done): Worker cron triggers (`wrangler.toml`) do what
   pg_cron did: Usetally sync every minute, Moniepoint check-up every 5 minutes,
   business clean-up and the end-of-day email at 06:00 UTC. They only run once
   `BACKEND=cloudflare`.
7. **Copy the data** (script ready, needs you): `scripts/d1/copy-from-supabase.mjs`.
8. **Switch** (needs you): below.
9. **Close Supabase** after a few quiet weeks.

## The switch, step by step

Pick a quiet hour (late evening). Nothing here deletes anything in Supabase.

1. **Worker secrets** (Cloudflare → Workers & Pages → trackoja-api → Settings →
   Variables and secrets, type Secret): `AUTH_JWT_SECRET`, `AUTH_CODE_PEPPER` and
   `KEYS_ENCRYPTION_KEY`, each a long random value from your password manager.
2. **Brevo** must be able to send (`BREVO_API_KEY`, `BREVO_SENDER_EMAIL` in the
   platform dashboard): everyone's first sign-in sends a code.
3. **Tables**: `cd workers\api` then `npx wrangler d1 migrations apply trackoja --remote`.
4. **Freeze Supabase**: set Payment system to Off in the platform dashboard and
   tell shops you're upgrading for 30 minutes.
5. **Copy**: from the project folder, with the Supabase connection string
   (Supabase → Connect → Session pooler) and the same `KEYS_ENCRYPTION_KEY`:
   `node scripts/d1/copy-from-supabase.mjs export`, then run `d1-copy\load.cmd`.
6. **Check**: `node scripts/d1/copy-from-supabase.mjs check` must say everything
   matches. If not, stop here: the live site is still on Supabase.
7. **Switch the API**: add the Worker variable `BACKEND` = `cloudflare`, then
   `npx wrangler deploy`.
8. **Switch the app**: in Cloudflare Pages → trackoja → Settings → Environment
   variables (Production), add `VITE_BACKEND` = `cloudflare`, then redeploy.
9. **Try it**: sign in (you'll get a code), make a sale, check the till and a report.
10. **If something is wrong**: remove `VITE_BACKEND` and `BACKEND` and redeploy.
    You're back on Supabase, which still has everything up to the freeze.

## Setting up (needs you)

- **D1 database**: Cloudflare → Workers & Pages → D1 → Create → name `trackoja`
  (free: 5 GB, 5 million reads a day). Then add its ID to `workers/api/wrangler.toml`.
- **Worker secrets** (Cloudflare → trackoja-api → Settings → Variables, type Secret):
  `AUTH_JWT_SECRET` and `AUTH_CODE_PEPPER`, each a long random value you generate
  (for example from your password manager). Never reuse them elsewhere.
- **Brevo**: an API key, and a verified sender such as `no-reply@trackoja.cv`.
  Verifying the domain means adding Brevo's DNS records in Cloudflare (ask first).
  Then set `BREVO_API_KEY` and `BREVO_SENDER_EMAIL` in Platform → Integrations → Keys.

## Things that change for people

- Password reset becomes a six-digit code instead of a link.
- Everyone sets a new password once, at the switch.
- Sign-up confirmation is a code (it already is).
