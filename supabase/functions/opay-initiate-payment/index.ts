// Edge Function: opay-initiate-payment
// Starts an OPay payment request on a registered OPay terminal (a `devices`
// row with provider = 'opay'). The SPA calls this with a deviceId and amount;
// it records a `payment_request` device_transactions row (via
// record_device_transaction) and returns the OPay reference to track.
//
// A missing secret is a configuration error. Never return a mock checkout
// from a merchant payment endpoint.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { env, serveOnDeno } from '../_shared/env.ts';

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Missing authorization header' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const { deviceId, amount, currency, saleId, salePaymentId, sessionId } = await req.json();
    if (!deviceId || typeof deviceId !== 'string') {
      return new Response(JSON.stringify({ error: 'deviceId is required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    if (typeof amount !== 'number' || amount <= 0) {
      return new Response(JSON.stringify({ error: 'amount must be a positive number' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabaseUrl = env('SUPABASE_URL')!;
    const anonKey = env('SUPABASE_ANON_KEY')!;
    const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY')!;
    const opaySecretKey = env('OPAY_SECRET_KEY');

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) {
      return new Response(JSON.stringify({ error: 'Invalid session' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    if (!opaySecretKey) {
      return new Response(JSON.stringify({ error: 'OPay payments are not configured' }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: device, error: deviceError } = await adminClient
      .from('devices')
      .select('id, store_id, provider, status')
      .eq('id', deviceId)
      .single();

    if (deviceError || !device) {
      return new Response(JSON.stringify({ error: 'Device not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    if (device.provider !== 'opay') {
      return new Response(JSON.stringify({ error: 'Device is not an OPay terminal' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    if (device.status !== 'active') {
      return new Response(JSON.stringify({ error: 'Device is not active' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const access = await userClient.rpc('user_has_permission', {
      p_user_id: userData.user.id, p_store_id: device.store_id, p_permission_name: 'devices:view',
    });
    if (access.error || !access.data) {
      return new Response(JSON.stringify({ error: 'Device access denied' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const store = await adminClient.from('stores').select('org_id').eq('id', device.store_id).single();
    const org = store.data ? await adminClient.from('organizations').select('is_sandbox').eq('id', store.data.org_id).single() : null;
    if (!org?.data?.is_sandbox) {
      return new Response(JSON.stringify({ error: 'The legacy OPay sandbox checkout is restricted to sandbox businesses' }), {
        status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const txnCurrency = typeof currency === 'string' && currency ? currency : 'NGN';
    const reference = `OPAY-${crypto.randomUUID()}`;
    const opayResponse = await fetch('https://sandboxapi.opaycheckout.com/api/v1/international/cashier/create', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opaySecretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        reference,
        amount: { total: Math.round(amount * 100), currency: txnCurrency },
      }),
    });
    const opayResult = await opayResponse.json();
    if (!opayResponse.ok) {
      console.error('OPay refused the payment request', String(opayResult?.message ?? opayResponse.status).slice(0, 200));
      return new Response(JSON.stringify({ error: 'OPay could not start the payment. Try again.' }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const checkoutUrl: string | undefined = opayResult.data?.cashierUrl;

    const { data: transaction, error: rpcError } = await userClient.rpc('record_device_transaction', {
      p_device_id: deviceId,
      p_transaction_type: 'payment_request',
      p_amount: amount,
      p_currency: txnCurrency,
      p_session_id: sessionId ?? null,
      p_sale_id: saleId ?? null,
      p_sale_payment_id: salePaymentId ?? null,
      p_refund_id: null,
      p_external_ref: reference,
      p_metadata: { opay: { mock: false } },
    });

    if (rpcError) {
      return new Response(JSON.stringify({ error: rpcError.message }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({ transaction, reference, checkoutUrl }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('opay-initiate-payment failed', (error as Error).message);
    return new Response(JSON.stringify({ error: 'Could not start the payment. Try again.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

serveOnDeno(handler);
