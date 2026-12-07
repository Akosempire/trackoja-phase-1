// Bachs as the subscription payment company: config rules, amounts, webhook signatures
import { afterEach, describe, expect, it } from 'vitest';
import { setEnv } from '../supabase/functions/_shared/env';
import { billingGateway, publicPaymentConfig, redactSecrets, resolvePaymentConfig, secretKeyForMode } from '../supabase/functions/_shared/payments';
import { hmacHex, majorAmount, verifyBachsSignature, withReference, isPaid, bachsBaseUrl } from '../supabase/functions/_shared/bachs';
import { gatewayStatusText } from '../src/components/platform/IntegrationsSection';

afterEach(() => setEnv({}));

describe('choosing the payment company', () => {
  it('is Bachs unless BILLING_GATEWAY says paystack', () => {
    setEnv({});
    expect(billingGateway()).toBe('bachs');
    setEnv({ BILLING_GATEWAY: ' Paystack ' });
    expect(billingGateway()).toBe('paystack');
    setEnv({ BILLING_GATEWAY: 'bachs' });
    expect(billingGateway()).toBe('bachs');
  });

  it('production uses only the Bachs live key', () => {
    setEnv({ BILLING_GATEWAY: 'bachs', PAYMENTS_ENVIRONMENT: 'production', BACHS_SECRET_KEY_SANDBOX: 'sk_sandbox_abc' });
    const missing = resolvePaymentConfig();
    expect(missing.available).toBe(false);
    if (!missing.available) expect(missing.reason).toMatch(/BACHS_SECRET_KEY_LIVE/);

    setEnv({ BILLING_GATEWAY: 'bachs', PAYMENTS_ENVIRONMENT: 'production', BACHS_SECRET_KEY_LIVE: 'sk_live_xyz' });
    const live = resolvePaymentConfig();
    expect(live).toMatchObject({ available: true, mode: 'live', gateway: 'bachs', secretKey: 'sk_live_xyz' });
  });

  it('rehearsals use the sandbox key and refuse a live one', () => {
    setEnv({ BILLING_GATEWAY: 'bachs', PAYMENTS_ENVIRONMENT: 'staging', BACHS_SECRET_KEY_SANDBOX: 'sk_sandbox_abc' });
    expect(resolvePaymentConfig()).toMatchObject({ available: true, mode: 'test', secretKey: 'sk_sandbox_abc' });
    expect(secretKeyForMode('test')).toBe('sk_sandbox_abc');

    setEnv({ BILLING_GATEWAY: 'bachs', PAYMENTS_ENVIRONMENT: 'staging', BACHS_SECRET_KEY_LIVE: 'sk_live_xyz' });
    expect(resolvePaymentConfig().available).toBe(false);
  });

  it('a Paystack test key is not a Bachs sandbox key', () => {
    setEnv({ BILLING_GATEWAY: 'bachs', PAYMENTS_ENVIRONMENT: 'development', BACHS_SECRET_KEY_SANDBOX: 'sk_test_abc' });
    const config = resolvePaymentConfig();
    expect(config.available).toBe(false);
    expect(config.notices.join(' ')).toMatch(/sk_sandbox_/);
  });

  it('what the browser sees names the company and never a key', () => {
    setEnv({ BILLING_GATEWAY: 'bachs', PAYMENTS_ENVIRONMENT: 'production', BACHS_SECRET_KEY_LIVE: 'sk_live_xyz' });
    const shown = JSON.stringify(publicPaymentConfig(resolvePaymentConfig()));
    expect(shown).toContain('"gateway":"bachs"');
    expect(shown).not.toContain('sk_live_xyz');
    expect(redactSecrets('bad key sk_sandbox_abc123')).toBe('bad key sk_sandbox_[redacted]');
  });

  it('platform settings label the company and mode', () => {
    expect(gatewayStatusText({ gateway: 'bachs', available: true, mode: 'test' })).toBe('Bachs · sandbox');
    expect(gatewayStatusText({ gateway: 'paystack', available: true, mode: 'live' })).toBe('Paystack · live');
    expect(gatewayStatusText({ available: false })).toBe('Bachs · not ready');
  });
});

describe('Bachs checkout details', () => {
  it('sends naira as a two-decimal string', () => {
    expect(majorAmount({ amount_minor: 950000 })).toBe('9500.00');
    expect(majorAmount({ amount: '12000' })).toBe('12000.00');
    expect(() => majorAmount({ amount: 0 })).toThrow();
  });

  it('returns to the billing page with the reference', () => {
    expect(withReference('https://trackoja.cv/billing?tab=plan', 'SUB-1')).toBe('https://trackoja.cv/billing?tab=plan&reference=SUB-1');
  });

  it('uses the sandbox address outside live mode', () => {
    expect(bachsBaseUrl('live')).toBe('https://api.bachs.io');
    expect(bachsBaseUrl('test')).toBe('https://sandbox-api.bachs.io');
  });

  it('only a completed, paid checkout counts', () => {
    expect(isPaid({ status: 'completed', payment_status: 'paid' })).toBe(true);
    expect(isPaid({ status: 'completed', payment_status: 'no_payment_required' })).toBe(false);
    expect(isPaid({ status: 'open', payment_status: 'paid' })).toBe(false);
  });
});

describe('Bachs webhook signatures', () => {
  const secret = 'whsec_test_secret';
  const body = '{"id":"evt_1","type":"checkout.completed","data":{}}';
  const now = 1_800_000_000;

  it('accepts the V2 header, including a rotated second signature', async () => {
    const sig = await hmacHex(secret, `${now}.${body}`);
    const headers = new Headers({ 'X-Bachs-Signature-V2': `t=${now},v1=${'0'.repeat(64)},v1=${sig}` });
    expect(await verifyBachsSignature(body, headers, secret, now)).toEqual({ ok: true });
  });

  it('falls back to the V1 headers', async () => {
    const sig = await hmacHex(secret, `${now}.${body}`);
    const headers = new Headers({ 'X-Bachs-Signature': sig, 'X-Bachs-Timestamp': String(now) });
    expect(await verifyBachsSignature(body, headers, secret, now + 10)).toEqual({ ok: true });
  });

  it('refuses a changed body, a wrong secret, an old signature or none', async () => {
    const sig = await hmacHex(secret, `${now}.${body}`);
    const headers = new Headers({ 'X-Bachs-Signature-V2': `t=${now},v1=${sig}` });
    expect(await verifyBachsSignature(body + ' ', headers, secret, now)).toEqual({ ok: false, reason: 'mismatch' });
    expect(await verifyBachsSignature(body, headers, 'other', now)).toEqual({ ok: false, reason: 'mismatch' });
    expect(await verifyBachsSignature(body, headers, secret, now + 301)).toEqual({ ok: false, reason: 'stale' });
    expect(await verifyBachsSignature(body, new Headers(), secret, now)).toEqual({ ok: false, reason: 'missing' });
  });
});
