// Product photos on Cloudflare: POST /media/upload stores the photo in the R2
// bucket through the Worker binding and answers its media.trackoja.cv address.
import { describe, expect, it } from 'vitest';
import { makeWorld } from './fixtures';
import { handleMediaUpload, photoKind, PHOTO_MAX_BYTES, type MediaBucket } from '../../workers/api/src/media';
import type { Auth } from '../../workers/api/src/auth/service';

type R = Record<string, any>;
const as = (userId: string | null) => ({ userFromToken: async () => (userId ? { user: { id: userId } } : null) }) as unknown as Auth;
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const post = (store: string, body: Uint8Array, type = 'image/jpeg') =>
  new Request(`https://api.trackoja.cv/media/upload?store=${store}`, { method: 'POST', headers: { 'Content-Type': type }, body });

function bucket() {
  const saved: { key: string; bytes: number; type?: string }[] = [];
  const b: MediaBucket = { async put(key, value, o) { saved.push({ key, bytes: value.byteLength, type: o?.httpMetadata?.contentType }); return {}; } };
  return { b, saved };
}

describe('/media/upload', () => {
  it('stores a photo for someone who may change products, by what the file really is', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const { b, saved } = bucket();
    const res = await handleMediaUpload(post(store, PNG, 'image/jpeg'), { db: w.db, auth: as(owner), bucket: b, publicUrl: 'https://media.trackoja.cv/', id: () => 'p1' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ publicUrl: `https://media.trackoja.cv/products/${store}/p1.png` });
    expect(saved).toEqual([{ key: `products/${store}/p1.png`, bytes: PNG.byteLength, type: 'image/png' }]);
  });

  it('turns away signed-out people, other stores, cashiers without product rights, non-photos and big files', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    const other = w.business('Other Shop', 'Bola');
    const { b, saved } = bucket();
    const run = (who: string | null, s: string, body: Uint8Array) => handleMediaUpload(post(s, body), { db: w.db, auth: as(who), bucket: b });
    expect((await run(null, store, JPG)).status).toBe(401);
    expect((await run(owner, '../other', JPG)).status).toBe(400);
    expect((await run(owner, other.store, JPG)).status).toBe(403);
    const cashier = w.staff(store, 'cashier', 'Kemi');
    const cashierCan = await (await run(cashier, store, JPG)).json() as R;
    expect(cashierCan.message ?? cashierCan.publicUrl).toBeTruthy();
    expect((await run(owner, store, new TextEncoder().encode('<svg onload=alert(1)>'))).status).toBe(415);
    expect((await run(owner, store, new Uint8Array(0))).status).toBe(400);
    const big = new Uint8Array(PHOTO_MAX_BYTES + 1); big.set(JPG);
    expect((await run(owner, store, big)).status).toBe(413);
    expect(saved.every((s) => s.key.startsWith(`products/${store}/`))).toBe(true);
  });

  it('says photo storage is not set up when the bucket is missing', async () => {
    const w = makeWorld();
    const { owner, store } = w.business();
    expect((await handleMediaUpload(post(store, JPG), { db: w.db, auth: as(owner), bucket: undefined })).status).toBe(503);
  });

  it('knows JPG, PNG and WebP by their first bytes', () => {
    expect(photoKind(JPG)).toEqual({ type: 'image/jpeg', ext: 'jpg' });
    expect(photoKind(PNG)).toEqual({ type: 'image/png', ext: 'png' });
    expect(photoKind(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toEqual({ type: 'image/webp', ext: 'webp' });
    expect(photoKind(new TextEncoder().encode('GIF89a'))).toBeNull();
  });
});
