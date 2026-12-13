import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { getCorsHeaders } from '../_shared/push.ts';

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders();
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const cronSecret = Deno.env.get('CRON_JOB_SECRET');
    if (cronSecret && req.headers.get('x-cron-secret') !== cronSecret) {
      return new Response(JSON.stringify({ error: 'Unauthorized cron trigger.' }), {
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const nowIso = new Date().toISOString();

    const { data: dueSignals } = await admin
      .from('signals')
      .select('id, pair, direction')
      .eq('status', 'scheduled')
      .lte('scheduled_at', nowIso)
      .is('deleted_at', null);

    let releasedSignals = 0;
    for (const s of dueSignals || []) {
      await admin
        .from('signals')
        .update({ status: 'active', released_at: nowIso, updated_at: nowIso })
        .eq('id', s.id);
      releasedSignals += 1;
    }

    const { data: expiredSignals } = await admin
      .from('signals')
      .update({ status: 'expired', updated_at: nowIso })
      .eq('status', 'active')
      .lte('expiry_at', nowIso)
      .select('id');

    const { data: dueAlerts } = await admin
      .from('chart_alerts')
      .update({ status: 'active', fired_at: nowIso, updated_at: nowIso })
      .eq('status', 'scheduled')
      .lte('scheduled_for', nowIso)
      .select('id');

    return new Response(
      JSON.stringify({
        ok: true,
        releasedSignals,
        expiredSignals: (expiredSignals || []).length,
        firedAlerts: (dueAlerts || []).length,
        serverNow: nowIso,
      }),
      { headers: { ...cors, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Scheduler error.' }), {
      status: 500,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }
});
