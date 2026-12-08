# Product photos on Cloudflare R2

On Cloudflare (BACKEND=cloudflare) the app sends a product photo to the Worker
(`POST https://api.trackoja.cv/media/upload?store=<id>`). The Worker checks the
person may add or change products in that store, checks the file really is a
JPG, PNG or WebP of 5 MB or less, and writes it into the `trackoja-media` bucket
through its `MEDIA` binding (`workers/api/wrangler.toml`). No R2 access keys are
needed. People see the photo at `https://media.trackoja.cv/products/<store>/<id>.<ext>`
(the bucket's custom domain; `R2_PUBLIC_URL` overrides it).

Code: `workers/api/src/media.ts`, `src/services/storage.service.ts`.
Tests: `tests/d1/media-upload.test.ts`.

## Set up (done)

- Bucket `trackoja-media` (Western Europe), custom domain `media.trackoja.cv` active.
- Worker binding `MEDIA` → `trackoja-media` (in wrangler.toml; applied by `npx wrangler deploy`).

## Old way (Supabase backend only)

The `media-upload-url` Edge Function hands out a 10-minute signed upload link,
which needs `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. Not used on Cloudflare.
Photos saved either way keep working: a product stores the full photo address.
