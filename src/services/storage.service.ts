// services/storage.service.ts
// Product photos. On Cloudflare the photo goes to our server (POST /media/upload),
// which checks it and stores it in the trackoja-media R2 bucket; it is shown from
// media.trackoja.cv. On the old Supabase backend: a signed R2 link from the
// media-upload-url function, or the "media" Supabase Storage bucket. Photos
// already saved keep working either way: a product stores the full public URL.

import { BACKEND, supabase } from '../config/supabase';

const API = ((import.meta.env.VITE_FUNCTIONS_URL as string | undefined) ?? 'https://api.trackoja.cv').replace(/\/+$/, '');

/** Cloudflare: send the photo to the server, which stores it and gives back its address */
async function uploadThroughServer(storeId: string, file: File): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('You were signed out. Sign in again to continue.');
  let res: Response;
  try {
    res = await fetch(`${API}/media/upload?store=${encodeURIComponent(storeId)}`, {
      method: 'POST', body: file, headers: { 'Content-Type': file.type, Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new Error("The photo didn't upload. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => null)) as { publicUrl?: string; message?: string } | null;
  if (!res.ok || !body?.publicUrl) throw new Error(body?.message || "The photo didn't upload. Try again.");
  return body.publicUrl;
}

const MEDIA_BUCKET = 'media';

export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const PRODUCT_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp';

type SignedUpload = { uploadUrl: string; publicUrl: string };

/** R2 upload link, or null when R2 isn't set up (the function answers 503 with fallback). */
async function signedUpload(storeId: string, file: File): Promise<SignedUpload | null> {
  const { data, error } = await supabase.functions.invoke('media-upload-url', {
    body: { storeId, contentType: file.type, size: file.size },
  });
  if (error) {
    const context = (error as { context?: Response }).context;
    let payload: { error?: string; fallback?: boolean } | null = null;
    try { payload = context?.json ? await context.json() : null; } catch { payload = null; }
    // not set up, or the function isn't deployed yet: keep using Supabase Storage
    if (payload?.fallback || context?.status === 404 || !context) return null;
    throw new Error(payload?.error || 'The photo could not be uploaded');
  }
  if (!data?.uploadUrl || !data?.publicUrl) return null;
  return data as SignedUpload;
}

export class StorageService {
  /**
   * Uploads a product photo and returns its public URL.
   */
  static async uploadProductImage(storeId: string, file: File): Promise<string> {
    if (!PRODUCT_IMAGE_ACCEPT.split(',').includes(file.type)) throw new Error('Use a JPG, PNG or WebP photo');
    if (file.size > PRODUCT_IMAGE_MAX_BYTES) throw new Error('The photo must be 5 MB or smaller');

    if (BACKEND === 'cloudflare') return uploadThroughServer(storeId, file);

    const signed = await signedUpload(storeId, file);
    if (signed) {
      const res = await fetch(signed.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } });
      if (!res.ok) throw new Error('The photo could not be uploaded. Try again.');
      return signed.publicUrl;
    }

    const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
    const path = `products/${storeId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, file, {
      cacheControl: '3600',
      contentType: file.type,
    });
    if (error) throw error;
    const { data } = supabase.storage.from(MEDIA_BUCKET).getPublicUrl(path);
    return data.publicUrl;
  }
}
