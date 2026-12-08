// POST /media/upload?store=<id>: a product photo, straight from the browser to
// the trackoja-media R2 bucket through the Worker's own binding (no R2 access
// keys anywhere). Signed-in people who may add or change products in that
// store; JPG, PNG or WebP up to 5 MB, checked by the file's own first bytes.
// Answers { publicUrl } on media.trackoja.cv (the bucket's custom domain).
import type { D1Database } from './db';
import type { Auth } from './auth/service';
import { Access } from './data/access';
import { bearer, CORS, json } from './http';
/** Same limit the app checks before sending */
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/** The bits of an R2 bucket binding this route uses */
export interface MediaBucket {
  put(key: string, value: ArrayBuffer, options?: { httpMetadata?: { contentType?: string; cacheControl?: string } }): Promise<unknown>;
}

/** A store id safe to put in a file path (real ones are UUIDs) */
const STORE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What the file really is, from its first bytes (not what the browser says) */
export function photoKind(bytes: Uint8Array): { type: string; ext: string } | null {
  const at = (i: number, ...b: number[]) => b.every((v, j) => bytes[i + j] === v);
  if (at(0, 0xff, 0xd8, 0xff)) return { type: 'image/jpeg', ext: 'jpg' };
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { type: 'image/png', ext: 'png' };
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return { type: 'image/webp', ext: 'webp' };
  return null;
}

export async function handleMediaUpload(req: Request, opts: { db: D1Database; auth: Auth; bucket: MediaBucket | undefined; publicUrl?: string; id?: () => string }): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Not found' }, 404);
  if (!opts.bucket) return json({ message: 'Photo storage is not set up yet.' }, 503);
  const me = await opts.auth.userFromToken(bearer(req)).catch(() => null);
  if (!me) return json({ message: 'You were signed out. Sign in again to continue.' }, 401);

  const store = new URL(req.url).searchParams.get('store') ?? '';
  if (!STORE_ID.test(store)) return json({ message: 'Choose a store first.' }, 400);
  const declared = Number(req.headers.get('Content-Length') ?? '0');
  if (declared > PHOTO_MAX_BYTES) return json({ message: 'The photo must be 5 MB or smaller.' }, 413);

  const a = new Access(opts.db, me.user.id);
  const allowed = (await a.can(store, 'product:update')) || (await a.can(store, 'product:create'));
  if (!allowed) return json({ message: "You can't change products in this store." }, 403);

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength === 0) return json({ message: 'The photo is empty.' }, 400);
  if (bytes.byteLength > PHOTO_MAX_BYTES) return json({ message: 'The photo must be 5 MB or smaller.' }, 413);
  const kind = photoKind(bytes);
  if (!kind) return json({ message: 'Use a JPG, PNG or WebP photo.' }, 415);

  const key = `products/${store}/${(opts.id ?? (() => crypto.randomUUID()))()}.${kind.ext}`;
  await opts.bucket.put(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, {
    httpMetadata: { contentType: kind.type, cacheControl: 'public, max-age=31536000, immutable' },
  });
  const base = (opts.publicUrl || 'https://media.trackoja.cv').replace(/\/+$/, '');
  return json({ publicUrl: `${base}/${key}` });
}
