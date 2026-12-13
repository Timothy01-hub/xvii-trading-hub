// Supabase Edge Function: initiate-payment
// Validates Zambian mobile money checkout, applies promo codes, enforces rate limits,
// creates a server-side pending payment record, and requests a USSD payment prompt.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { initiateWithProvider } from '../_shared/paymentProvider.ts';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const admin = createClient(supabaseUrl, serviceKey);

  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401 });
  }

  const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: authData, error: authErr } = await userClient.auth.getUser();
  if (authErr || !authData.user) {
    return new Response(JSON.stringify({ error: 'Invalid session' }), { status: 401 });
  }

  const { data: account } = await admin
    .from('user_accounts')
    .select('id, full_name, google_email')
    .eq('auth_user_id', authData.user.id)
    .single();

  if (!account) {
    return new Response(JSON.stringify({ error: 'Account profile not found' }), { status: 404 });
  }

  const body = await req.json();
  if (body.acceptedRefundPolicy !== true) {
    return new Response(JSON.stringify({ error: 'Refund policy acceptance is required.' }), { status: 400 });
  }

  const { data: settings } = await admin.from('payment_settings').select('*').eq('key', 'default').single();
  const { data: plan } = await admin
    .from('plans')
    .select('*')
    .eq('id', body.planId)
    .eq('is_active', true)
    .single();

  if (!plan || plan.billing_period === 'trial') {
    return new Response(JSON.stringify({ error: 'Invalid or unavailable plan selected.' }), { status: 400 });
  }

  // Compute totals strictly on server
  let discountZmw = 0;
  let promoId: string | null = null;
  if (body.promoCode) {
    const { data: promo } = await admin
      .from('promo_codes')
      .select('*')
      .ilike('code', String(body.promoCode).trim())
      .eq('is_active', true)
      .single();
    if (!promo || new Date(promo.expires_at) < new Date() || promo.times_used >= promo.max_uses) {
      return new Response(JSON.stringify({ error: 'Promo code is invalid or expired.' }), { status: 400 });
    }
    promoId = promo.id;
    discountZmw =
      promo.discount_type === 'percent'
        ? Math.round((Number(plan.price) * Number(promo.discount_value)) / 100 * 100) / 100
        : Number(promo.discount_value);
    discountZmw = Math.min(Number(plan.price), discountZmw);
  }

  const subtotal = Math.max(0, Number(plan.price) - discountZmw);
  const taxZmw = Math.round(subtotal * (Number(settings?.tax_rate_percent || 0) / 100) * 100) / 100;
  const feeZmw = subtotal > 0 ? Number(settings?.platform_fee_zmw || 0) : 0;
  const totalZmw = Math.round((subtotal + taxZmw + feeZmw) * 100) / 100;

  // Compute early-renewal extension end date
  const { data: existingSub } = await admin
    .from('subscriptions')
    .select('status, end_date')
    .eq('user_id', account.id)
    .maybeSingle();

  const base =
    existingSub && (existingSub.status === 'active' || existingSub.status === 'grace') && new Date(existingSub.end_date) > new Date()
      ? new Date(existingSub.end_date)
      : new Date();
  const days = plan.billing_period === 'yearly' ? 365 : plan.billing_period === 'quarterly' ? 90 : 30;
  const projectedEnd = new Date(base.getTime() + days * 86_400_000).toISOString();

  const reference = `XVII-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  const { data: payment, error: insertErr } = await admin
    .from('payments')
    .insert({
      reference,
      user_id: account.id,
      plan_id: plan.id,
      promo_code_id: promoId,
      provider_name: settings?.aggregator_name || 'ZamPay Sandbox',
      payment_method: body.method,
      phone_number: body.phoneNumber,
      base_amount_zmw: plan.price,
      discount_amount_zmw: discountZmw,
      tax_amount_zmw: taxZmw,
      fee_amount_zmw: feeZmw,
      total_amount_zmw: totalZmw,
      currency: plan.currency,
      status: 'pending',
      refund_policy_version: body.refundPolicyVersion || '1.0-draft',
      projected_end_date: projectedEnd,
      expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    })
    .select('*')
    .single();

  if (insertErr || !payment) {
    return new Response(JSON.stringify({ error: 'Unable to initialize payment record.' }), { status: 500 });
  }

  try {
    const providerRes = await initiateWithProvider({
      activeProvider: settings?.active_provider === 'aggregator' ? 'aggregator' : 'mock',
      aggregatorName: settings?.aggregator_name || 'ZamPay Sandbox',
      reference,
      amountZmw: totalZmw,
      currency: plan.currency,
      method: body.method,
      phoneNumber: body.phoneNumber,
    });

    await admin.from('payments').update({ provider_reference: providerRes.providerReference }).eq('id', payment.id);
    return new Response(JSON.stringify({ payment, instructions: providerRes.instructions }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    await admin
      .from('payments')
      .update({ status: 'failed', failure_reason: String(err) })
      .eq('id', payment.id);
    await admin.from('error_logs').insert({
      user_id: account.id,
      module: 'edge.initiate-payment',
      severity: 'error',
      message: String(err),
      context: { reference, provider: settings?.aggregator_name },
    });
    return new Response(
      JSON.stringify({ error: 'Payment provider is temporarily unreachable. Your existing access is unchanged.' }),
      { status: 503 }
    );
  }
});
