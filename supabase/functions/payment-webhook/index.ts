// Supabase Edge Function: payment-webhook
// Verifies HMAC-SHA256 webhook signature, enforces idempotency & amount/currency matching,
// logs every incoming event to payment_events, activates/extends subscription, and creates receipt.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { hmacSha256Hex, timingSafeEqualHex } from '../_shared/paymentProvider.ts';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
  }

  const rawBody = await req.text();
  const webhookSecret = Deno.env.get('PAYMENT_WEBHOOK_SECRET') || '';
  const providedSig = req.headers.get('x-payment-signature') || req.headers.get('x-webhook-signature') || '';
  const expectedSig = webhookSecret ? await hmacSha256Hex(webhookSecret, rawBody) : '';
  const signatureValid = Boolean(webhookSecret) && timingSafeEqualHex(providedSig, expectedSig);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    parsed = { raw: rawBody };
  }

  const reference = String(parsed.reference || '');

  if (!signatureValid) {
    await admin.from('payment_events').insert({
      reference: reference || null,
      provider_name: 'webhook',
      event_type: String(parsed.eventType || 'unknown'),
      signature_valid: false,
      raw_payload: parsed,
      processing_result: 'rejected_invalid_signature',
    });
    return new Response(JSON.stringify({ error: 'Invalid webhook signature' }), { status: 401 });
  }

  const { data: payment } = await admin
    .from('payments')
    .select('*, plans(name, billing_period)')
    .eq('reference', reference)
    .single();

  if (!payment) {
    await admin.from('payment_events').insert({
      reference,
      provider_name: 'webhook',
      event_type: String(parsed.eventType || 'unknown'),
      signature_valid: true,
      raw_payload: parsed,
      processing_result: 'ignored_unknown_reference',
    });
    return new Response(JSON.stringify({ error: 'Payment not found' }), { status: 404 });
  }

  const status = String(parsed.status || '').toLowerCase();
  if (status === 'succeeded' || status === 'successful' || status === 'completed') {
    const paidAmount = Number(parsed.amountZmw ?? parsed.amount ?? 0);
    const paidCurrency = String(parsed.currency || 'ZMW').toUpperCase();

    if (Math.abs(paidAmount - Number(payment.total_amount_zmw)) > 0.01 || paidCurrency !== payment.currency) {
      await admin.from('payment_events').insert({
        payment_id: payment.id,
        reference,
        provider_name: payment.provider_name,
        event_type: String(parsed.eventType || 'payment.succeeded'),
        signature_valid: true,
        raw_payload: parsed,
        processing_result: 'rejected_amount_or_currency_mismatch',
      });
      return new Response(JSON.stringify({ error: 'Amount or currency mismatch' }), { status: 400 });
    }

    // Idempotent conditional update
    const { data: updatedRows } = await admin
      .from('payments')
      .update({ status: 'succeeded', processed_webhook_at: new Date().toISOString() })
      .eq('id', payment.id)
      .neq('status', 'succeeded')
      .select('id');

    if (!updatedRows || updatedRows.length === 0) {
      await admin.from('payment_events').insert({
        payment_id: payment.id,
        reference,
        provider_name: payment.provider_name,
        event_type: String(parsed.eventType || 'payment.succeeded'),
        signature_valid: true,
        raw_payload: parsed,
        processing_result: 'duplicate_idempotent_noop',
      });
      return new Response(JSON.stringify({ ok: true, alreadyProcessed: true }), { status: 200 });
    }

    // Activate or extend subscription
    const { data: existingSub } = await admin
      .from('subscriptions')
      .select('id, status, end_date')
      .eq('user_id', payment.user_id)
      .maybeSingle();

    const baseDate =
      existingSub && (existingSub.status === 'active' || existingSub.status === 'grace') && new Date(existingSub.end_date) > new Date()
        ? new Date(existingSub.end_date)
        : new Date();
    const billingPeriod = payment.plans?.billing_period || 'monthly';
    const days = billingPeriod === 'yearly' ? 365 : billingPeriod === 'quarterly' ? 90 : 30;
    const newEnd = new Date(baseDate.getTime() + days * 86_400_000).toISOString();

    await admin.from('subscriptions').upsert(
      {
        user_id: payment.user_id,
        plan_id: payment.plan_id,
        status: 'active',
        start_date: existingSub ? undefined : new Date().toISOString(),
        end_date: newEnd,
        grace_end_date: null,
        last_payment_id: payment.id,
      },
      { onConflict: 'user_id' }
    );

    const receiptNumber = `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    await admin.from('receipts').insert({
      receipt_number: receiptNumber,
      payment_id: payment.id,
      user_id: payment.user_id,
      plan_name: payment.plans?.name || 'Membership',
      billing_period: billingPeriod,
      payment_method: payment.payment_method,
      phone_number: payment.phone_number,
      subtotal_zmw: payment.base_amount_zmw,
      discount_zmw: payment.discount_amount_zmw,
      tax_zmw: payment.tax_amount_zmw,
      fee_zmw: payment.fee_amount_zmw,
      total_zmw: payment.total_amount_zmw,
      currency: payment.currency,
      period_start: new Date().toISOString(),
      period_end: newEnd,
    });

    await admin.from('payment_events').insert({
      payment_id: payment.id,
      reference,
      provider_name: payment.provider_name,
      event_type: String(parsed.eventType || 'payment.succeeded'),
      signature_valid: true,
      raw_payload: parsed,
      processing_result: 'activated_subscription',
    });

    return new Response(JSON.stringify({ ok: true, receiptNumber }), { status: 200 });
  }

  // Non-success webhook
  await admin
    .from('payments')
    .update({ status: status === 'cancelled' ? 'cancelled' : 'failed', failure_reason: String(parsed.reason || 'Payment declined') })
    .eq('id', payment.id)
    .eq('status', 'pending');

  await admin.from('payment_events').insert({
    payment_id: payment.id,
    reference,
    provider_name: payment.provider_name,
    event_type: String(parsed.eventType || `payment.${status}`),
    signature_valid: true,
    raw_payload: parsed,
    processing_result: `marked_${status}`,
  });

  return new Response(JSON.stringify({ ok: true }), { status: 200 });
});
