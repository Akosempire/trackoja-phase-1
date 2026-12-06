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
3. **Selling**: products, packs and cartons, `create_sale` (with the once-only
   offline sale id), voids, refunds, tills, customers and credit.
4. **Stock**: receiving, lots, counts, transfers, suppliers and wholesalers.
5. **Team and settings**: businesses, stores, roles and permissions, invites, devices.
6. **Money**: plans, subscriptions, Paystack, OPay, Moniepoint.
7. **Platform dashboard, Usetally, daily email, scheduled jobs.**
8. **Copy the data**: export from Supabase, import to D1, check every count and total.
9. **Switch**: freeze Supabase (read-only), final copy, point the app at D1.
   Passwords can't be copied out of Supabase, so everyone gets an email code
   to set a new password the first time they sign in.
10. **Close Supabase** after a few quiet weeks.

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
