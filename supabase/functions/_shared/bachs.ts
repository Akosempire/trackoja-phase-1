// Bachs (bachs.io): hosted checkout for businesses paying for their TrackOja plan.
//
// Used instead of Paystack when the platform dashboard sets BILLING_GATEWAY to
// bachs. The live/sandbox rules are the same as Paystack's (see payments.ts):
// production only ever uses BACHS_SECRET_KEY_LIVE, everything else uses
// BACHS_SECRET_KEY_SANDBOX.
//
// Docs: https://docs.bachs.io (checkout sessions, webhooks).

import { readEnv, redactSecrets, type PaymentMode } from './payments.ts';

export const BACHS_LIVE_API = 'https://api.bachs.io';
export const BACHS_SANDBOX_API = 'https://sandbox-api.bachs.io';

/** How old a signed webhook may be before it is refused, in seconds */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export function bachsBaseUrl(mode: PaymentMode): string {
  return mode === 'live' ? BACHS_LIVE_API : BACHS_SANDBOX_API;
}

/**
 * Bachs takes the amount as a decimal string in naira ("9500.00"), not kobo.
 * Plan prices are kept in kobo when amount_minor is set, otherwise in naira.
 */
export function majorAmount(txn: { amount?: unknown; amount_minor?: unknown }): string {
  const value = txn.amount_minor == null ? Number(txn.amount) : Number(txn.amount_minor) / 100;
  if (!Number.isFinite(value) || value <= 0) throw new Error('This checkout has no amount to charge.');
  return value.toFixed(2);
}

/** Adds ?reference= so the billing page knows which payment to check on return */
export function withReference(url: string, reference: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('reference', reference);
  return parsed.toString();
}

export interface BachsCheckoutSession {
  checkout_id: string;
  checkout_url?: string;
  status: string;
  payment_status?: string;
  amount?: string | number;
  currency?: string;
  reference?: string;
  completed_at?: string;
  [key: string]: unknown;
}

async function bachsFetch(mode: PaymentMode, secretKey: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${bachsBaseUrl(mode)}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  });
  let body: Record<string, unknown> = {};
  try { body = await response.json(); } catch { /* empty or not JSON */ }
  if (!response.ok) {
    const error = body.error as { message?: string } | string | undefined;
    const message = typeof error === 'string' ? error : error?.message ?? (body.message as string | undefined);
    throw new BachsError(redactSecrets(message ?? `Bachs answered ${response.status}.`), response.status);
  }
  return body;
}

export class BachsError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Every metadata value must be a string, and Bachs allows at most 20 pairs */
function stringMetadata(values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value == null || Object.keys(out).length >= 20) continue;
    out[key] = String(value);
  }
  return out;
}

export async function createCheckoutSession(mode: PaymentMode, secretKey: string, input: {
  amount: string;
  currency: string;
  email: string;
  name?: string | null;
  reference: string;
  successUrl: string;
  cancelUrl: string;
  metadata: Record<string, unknown>;
}): Promise<BachsCheckoutSession> {
  const body = await bachsFetch(mode, secretKey, '/v1/checkout-sessions', {
    method: 'POST',
    body: JSON.stringify({
      pricing: { currency: input.currency, amount: input.amount },
      customer: { email: input.email, ...(input.name ? { name: input.name } : {}) },
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      reference: input.reference,
      metadata: stringMetadata(input.metadata),
      expires_in_minutes: 60,
    }),
  });
  return unwrap(body);
}

export async function getCheckoutSession(mode: PaymentMode, secretKey: string, checkoutId: string): Promise<BachsCheckoutSession> {
  return unwrap(await bachsFetch(mode, secretKey, `/v1/checkout-sessions/${encodeURIComponent(checkoutId)}`));
}

/** Some responses wrap the object in { data }; accept both */
function unwrap(body: Record<string, unknown>): BachsCheckoutSession {
  const inner = (body.data && typeof body.data === 'object' ? body.data : body) as BachsCheckoutSession;
  if (!inner.checkout_id) throw new Error('Bachs answered without a checkout ID.');
  return inner;
}

/** A completed, paid checkout: the only state that grants access */
export function isPaid(session: Pick<BachsCheckoutSession, 'status' | 'payment_status'>): boolean {
  return session.status === 'completed' && session.payment_status === 'paid';
}

/** The webhook signing secret for a mode, from the platform dashboard */
export function webhookSecretForMode(mode: 'live' | 'test'): string | undefined {
  return mode === 'live' ? readEnv('BACHS_WEBHOOK_SECRET_LIVE') : readEnv('BACHS_WEBHOOK_SECRET_SANDBOX');
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}

export type SignatureCheck = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'mismatch' };

/**
 * Checks a Bachs webhook signature on the raw body.
 *
 * Prefers X-Bachs-Signature-V2 ("t=<ts>,v1=<sig>[,v1=<sig>]", any v1 may match,
 * which is how Bachs rotates secrets), and falls back to X-Bachs-Signature with
 * X-Bachs-Timestamp. The signed text is "<timestamp>.<raw body>", HMAC-SHA256, hex.
 */
export async function verifyBachsSignature(
  rawBody: string,
  headers: Headers,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<SignatureCheck> {
  let timestamp: string | null = null;
  let signatures: string[] = [];

  const v2 = headers.get('x-bachs-signature-v2');
  if (v2) {
    for (const part of v2.split(',')) {
      const [k, ...rest] = part.trim().split('=');
      const v = rest.join('=');
      if (k === 't') timestamp = v;
      else if (k === 'v1' && v) signatures.push(v);
    }
  }
  if (!timestamp || signatures.length === 0) {
    timestamp = headers.get('x-bachs-timestamp');
    const v1 = headers.get('x-bachs-signature');
    signatures = v1 ? [v1] : [];
  }
  if (!timestamp || signatures.length === 0) return { ok: false, reason: 'missing' };

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: 'stale' };

  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
  return signatures.some((s) => sameText(expected, s.trim().toLowerCase())) ? { ok: true } : { ok: false, reason: 'mismatch' };
}
