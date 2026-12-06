// Edge Function: bachs-webhook
//
// Bachs calls https://api.trackoja.cv/bachs-webhook when a checkout is paid or
// expires. Set that address, and copy its signing secret into the platform
// dashboard (BACHS_WEBHOOK_SECRET_LIVE / _SANDBOX), in the Bachs dashboard.
//
// The mode comes from which secret verified the signature, never from the body.
// Bachs delivers at least once, so settle_verified_payment must stay idempotent:
// a second checkout.completed for a settled reference changes nothing.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { redactSecrets, resolvePaymentConfig } from '../_shared/payments.ts';
import { isPaid, verifyBachsSignature, webhookSecretForMode } from '../_shared/bachs.ts';
import { env, serveOnDeno } from '../_shared/env.ts';

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const rawBody = await req.text();
  const adminClient = createClient(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!);

  const record = async (fields: Record<string, unknown>) => {
    try {
      await adminClient.from('webhook_events').insert({ provider: 'bachs', ...fields });
    } catch (error) {
      console.error('webhook_events insert failed', redactSecrets((error as Error).message));
    }
  };

  const config = resolvePaymentConfig('bachs');
  // Production only trusts the live secret; rehearsals try sandbox first.
  const order: ('live' | 'test')[] = config.environment === 'production' ? ['live'] : ['test', 'live'];
  const candidates = order
    .map((mode) => ({ mode, secret: webhookSecretForMode(mode) }))
    .filter((c): c is { mode: 'live' | 'test'; secret: string } => Boolean(c.secret));

  if (candidates.length === 0) {
    await record({ signature_valid: false, http_status: 500, outcome: 'not_configured', detail: 'No Bachs webhook secret is set in the platform dashboard.' });
    return json({ error: 'Payments are not configured on this server' }, 500);
  }

  let matchedMode: 'live' | 'test' | null = null;
  let lastReason = 'mismatch';
  for (const candidate of candidates) {
    const check = await verifyBachsSignature(rawBody, req.headers, candidate.secret);
    if (check.ok) { matchedMode = candidate.mode; break; }
    lastReason = check.reason;
  }

  if (!matchedMode) {
    const detail = lastReason === 'missing'
      ? 'The request carried no Bachs signature headers.'
      : lastReason === 'stale'
        ? 'The signature is more than 5 minutes old, so it was refused.'
        : 'No configured secret produced this signature. Either the wrong secret is set, or this is not from Bachs.';
    await record({ signature_valid: false, http_status: 401, outcome: lastReason === 'missing' ? 'missing_signature' : 'bad_signature', detail });
    return json({ error: 'Invalid signature' }, 401);
  }

  let payload: { id?: string; type?: string; data?: Record<string, unknown> };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    await record({ signature_valid: true, http_status: 400, outcome: 'invalid_json', detail: 'The signature verified but the body was not JSON.' });
    return json({ error: 'Invalid JSON' }, 400);
  }

  const event = payload.type ?? null;
  const data = payload.data ?? {};
  const reference = typeof data.reference === 'string' && data.reference !== '' ? data.reference : null;
  const base = { event, reference, signature_valid: true, http_status: 200, payload: { event_id: payload.id ?? null, ...data } };
  const done = () => new Date().toISOString();

  if (!reference || (event !== 'checkout.completed' && event !== 'checkout.expired')) {
    await record({ ...base, outcome: 'ignored', detail: reference ? 'This event type does not settle a payment.' : 'This event carried no reference.', processed_at: done() });
    return json({ received: true, ignored: true });
  }

  try {
    if (event === 'checkout.expired') {
      const { error } = await adminClient.rpc('abandon_payment_attempt', { p_reference: reference, p_reason: 'The Bachs checkout expired before it was paid.' });
      await record({ ...base, outcome: error ? 'failed_to_record' : 'expired', detail: error ? redactSecrets(error.message) : 'Checkout expired unpaid.', processed_at: done() });
      return json({ received: true, expired: true });
    }

    if (!isPaid({ status: String(data.status ?? ''), payment_status: String(data.payment_status ?? '') })) {
      await record({ ...base, outcome: 'ignored', detail: `Checkout completed with payment status ${String(data.payment_status ?? 'unknown')}, so no access was granted.`, processed_at: done() });
      return json({ received: true, settled: false });
    }

    const gatewayAmount = Number(data.amount);
    const gatewayCurrency = typeof data.currency === 'string' ? data.currency : '';
    if (!Number.isFinite(gatewayAmount) || gatewayCurrency === '') {
      await record({ ...base, outcome: 'unverifiable_payload', detail: 'checkout.completed arrived without a usable amount or currency, so it could not be checked.', processed_at: done() });
      return json({ received: true, settled: false });
    }

    const { data: settleResult, error } = await adminClient.rpc('settle_verified_payment', {
      p_reference: reference,
      p_gateway_data: { ...data, gateway: 'bachs', event_id: payload.id ?? null },
      p_paid_at: typeof data.completed_at === 'string' ? data.completed_at : done(),
      p_payment_mode: matchedMode,
      p_environment: config.environment,
      p_gateway_amount: gatewayAmount,
      p_gateway_currency: gatewayCurrency,
      p_gateway_reference: typeof data.checkout_id === 'string' ? data.checkout_id : null,
      p_settled_by: 'webhook',
    });

    const refusal = error
      ? redactSecrets(error.message)
      : (settleResult as { refused?: boolean; reason?: string } | null)?.refused
        ? String((settleResult as { reason?: string }).reason ?? 'The payment did not match the pending attempt.')
        : null;

    await record({ ...base, outcome: refusal ? 'refused' : 'settled', detail: refusal ?? `Settled in ${matchedMode} mode.`, processed_at: done() });
    return json({ received: true, settled: !refusal, mode: matchedMode, refused: Boolean(refusal) });
  } catch (error) {
    const detail = redactSecrets((error as Error).message);
    await record({ ...base, outcome: 'error', detail, processed_at: done() });
    console.error('bachs-webhook error', detail);
    // 200 so Bachs doesn't retry an error that will repeat; the event is logged for the platform.
    return json({ received: true, error: detail });
  }
}

serveOnDeno(handler);
