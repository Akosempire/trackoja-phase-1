// Server functions on Cloudflare: supabase-js calls are sent to the Worker's host.
import { describe, it, expect, vi } from 'vitest';

describe('functions host', () => {
  it('moves <supabase>/functions/v1/<name> to the Worker and leaves everything else alone', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    const { toFunctionsHost } = await import('../src/config/supabase');
    const host = 'https://api.trackoja.cv';
    expect(toFunctionsHost('https://abc.supabase.co/functions/v1/media-upload-url', host)).toBe('https://api.trackoja.cv/media-upload-url');
    expect(toFunctionsHost('https://abc.supabase.co/rest/v1/products?select=*', host)).toBe('https://abc.supabase.co/rest/v1/products?select=*');
    expect(toFunctionsHost('https://abc.supabase.co/functions/v1/paystack-verify', undefined)).toBe('https://abc.supabase.co/functions/v1/paystack-verify');
  });
});
