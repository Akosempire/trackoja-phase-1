# Moving TrackOja to Cloudflare

Everything moves to Cloudflare except the database and logins, which stay on
Supabase (Postgres). Nothing is switched off until the Cloudflare side works,
so each step can be undone.

| Part | Before | After |
| --- | --- | --- |
| App (the screens) | VPS with Caddy, Vercel | Cloudflare Pages |
| Domain trackoja.cv | Pxxl DNS | Cloudflare DNS |
| Product photos | R2 | R2 (no change) |
| Server functions (18) | Supabase Edge | One Cloudflare Worker, `api.trackoja.cv` |
| Database, logins | Supabase | Supabase (no change) |

The functions are the same files in `supabase/functions`. They run on both, so
Supabase Edge keeps working as the fallback until you remove it.

## 1. Domain

trackoja.cv must show **Active** in Cloudflare (nameservers `clyde` and
`kehlani`). Pages and the Worker need it for their addresses.

## 2. App on Cloudflare Pages

Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git →
`Akosempire/trackoja-phase-1`.

- Production branch: `master`
- Build command: `npm run build`
- Build output directory: `dist`
- Environment variables (Production and Preview):
  - `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`: the same values as in `.env.production`
  - `VITE_FUNCTIONS_URL` = `https://api.trackoja.cv` (leave it out until step 4 works)
  - `NODE_VERSION` = `20`

After the first build, open the `*.pages.dev` address and sign in to check it.
Then Custom domains → add `trackoja.cv` and `www.trackoja.cv`. Cloudflare
replaces the old A record (`193.181.212.65`, the VPS) for you.

`public/_redirects` sends every route to the app, and `public/_headers` keeps
`index.html` and `sw.js` fresh, so a release reaches phones straight away.
Pages builds on every push, so `dist/` no longer needs committing.

## 3. Worker secrets

Only two must be set in Cloudflare: `SUPABASE_SERVICE_ROLE_KEY` (and
`SUPABASE_URL`, already in `wrangler.toml`). The server needs them to read the
rest.

Every other key can be set from the platform dashboard: **Platform →
Integrations → Keys** (platform owners only, after running step 18 in the
Supabase SQL editor). Values are kept in Supabase Vault and never shown again.
A key set there wins over the same name set in Cloudflare and reaches the
server within a minute. Removing it falls back to Cloudflare.

To set them in Cloudflare instead, from this folder (`workers/api`), once: `npm install`, then `npx wrangler login`.
Set each secret that's set on Supabase today (Supabase → Edge Functions →
Secrets). Copy them from there; they are never written in this repo.

```
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put R2_ACCOUNT_ID
npx wrangler secret put R2_BUCKET
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
npx wrangler secret put R2_PUBLIC_URL
npx wrangler secret put PAYMENTS_ENVIRONMENT
npx wrangler secret put PAYSTACK_SECRET_KEY_LIVE
npx wrangler secret put PAYSTACK_SECRET_KEY_TEST
npx wrangler secret put OPAY_SECRET_KEY
npx wrangler secret put MONIEPOINT_CREDENTIAL_ENCRYPTION_KEY
npx wrangler secret put MONIEPOINT_RECONCILE_TOKEN
npx wrangler secret put MONIEPOINT_AMOUNT_UNIT
npx wrangler secret put MONIEPOINT_APPROVED_CODES
npx wrangler secret put MONIEPOINT_DECLINED_CODES
npx wrangler secret put USETALLY_URL
npx wrangler secret put USETALLY_LINK_SECRET
npx wrangler secret put USETALLY_SUPPORT_SECRET
npx wrangler secret put USETALLY_SYNC_TOKEN
npx wrangler secret put DIGEST_TOKEN
```

Skip any that isn't set on Supabase. `SUPABASE_URL` and `APP_URL` are already
in `wrangler.toml`.

## 4. Deploy the Worker

```
npx wrangler deploy
```

It answers at `https://api.trackoja.cv`. Check it:
`https://api.trackoja.cv/nope` should say `{"error":"Not found"}`.

Then set `VITE_FUNCTIONS_URL = https://api.trackoja.cv` in Pages (step 2) and
redeploy Pages. The app's function calls now go to the Worker.

## 5. Point the outside world at the Worker

- **Paystack** dashboard → Settings → API keys & webhooks → Webhook URL:
  `https://api.trackoja.cv/paystack-webhook`
- **OPay** merchant dashboard → webhook URL: `https://api.trackoja.cv/opay-webhook`
- **Moniepoint** (if a reconcile job calls it): `https://api.trackoja.cv/merchant-pos-reconcile`
- **Scheduled jobs in the database** (Usetally sync, daily email) read the
  address from the Vault. In the Supabase SQL editor:

  ```sql
  update vault.secrets set secret = 'https://api.trackoja.cv'
  where name = 'usetally_project_url';
  ```

  They call `<that address>/functions/v1/<name>`, which the Worker accepts.

## 6. Switch off the old hosting

After a few days with no problems:

- turn off the VPS (193.181.212.65) and the Vercel projects
- delete the Supabase Edge Functions (Supabase → Edge Functions)

To go back at any step: remove `VITE_FUNCTIONS_URL` from Pages and set the
webhooks and Vault address back to `https://wgcolmnlieefqvtzfvjt.supabase.co/functions/v1/...`.

## Cost

Pages: free. Workers: free up to 100,000 requests a day, then $5 a month for
10 million. R2: free up to 10 GB. Supabase: your current plan.

## Notes for developers

- `index.ts` routes `/name` and `/functions/v1/name` to `supabase/functions/name`.
- Functions read secrets with `env()` from `_shared/env.ts`, which reads
  `Deno.env` on Supabase and the Worker's env on Cloudflare.
- Supabase checked the login token before a function ran (`verify_jwt`). Every
  function that needs a signed-in user checks it itself with `auth.getUser()`,
  so the Worker needs no gateway.
- Check the bundle without deploying: `npm run check`.
