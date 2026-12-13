// Supabase Edge Function: reconcile-payments
// Scheduled job checking payments stuck in pending > reconcile_after_minutes and querying provider status.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { queryProviderStatus } from '../_shared/paymentProvider.ts';

Deno.serve(async (req: Request) => {
  const cronSecret = Deno.env.get('CRON_JOB_SECRET');
  if (cronSecret && req.headers.get('x-cron-secret') !== cronSecret) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: settings } = await admin.from('payment_settings').select('*').eq('key', 'default').single();

  const minutes = Number(settings?.reconcile_after_minutes || 3);
  const cutoff = new Date(Date.now() - minutes * 60_000).toISOString();

  const { data: pending } = await admin
    .from('payments')
    .select('*')
    .eq('status', 'pending')
    .lte('created_at', cutoff)
    .limit(50);

  let checked = 0;
  for (const p of pending || []) {
    checked += 1;
    try {
      const statusRes = await queryProviderStatus({
        activeProvider: settings?.active_provider === 'aggregator' ? 'aggregator' : 'mock',
        aggregatorName: settings?.aggregator_name || 'ZamPay Sandbox',
        providerReference: p.provider_reference || p.reference,
        expectedAmountZmw: Number(p.total_amount_zmw),
      });

      if (statusRes.status === 'pending' && new Date(p.expires_at) < new Date()) {
        await admin.from('payments').update({ status: 'expired', failure_reason: 'Timed out waiting for handset approval.' }).eq('id', p.id);
        await admin.from('reconciliation_logs').insert({
          payment_id: p.id,
          reference: p.reference,
          provider_name: p.provider_name,
          previous_status: 'pending',
          resolved_status: 'expired',
          details: 'Expired after timeout window.',
        });
      }
    } catch (err) {
      await admin.from('error_logs').insert({
        module: 'edge.reconcile-payments',
        severity: 'warn',
        message: String(err),
        context: { reference: p.reference },
      });
    }
  }

  return new Response(JSON.stringify({ ok: true, checked }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
});
