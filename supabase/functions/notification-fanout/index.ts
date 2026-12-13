import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { getCorsHeaders, sendWebPushViaEdge } from '../_shared/push.ts';

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders();
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const cronSecret = Deno.env.get('CRON_JOB_SECRET');
    if (cronSecret && req.headers.get('x-cron-secret') !== cronSecret) {
      return new Response(JSON.stringify({ error: 'Unauthorized fanout trigger.' }), {
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const nowIso = new Date().toISOString();

    const { data: queue } = await admin
      .from('notification_deliveries')
      .select('id, notification_id, user_id, subscription_id, attempts, max_attempts')
      .eq('channel', 'web_push')
      .in('status', ['queued', 'failed'])
      .or(`next_retry_at.is.null,next_retry_at.lte.${nowIso}`)
      .limit(50);

    let sent = 0;
    let failed = 0;

    for (const item of queue || []) {
      if (item.attempts >= item.max_attempts) continue;
      const { data: notif } = await admin.from('notifications').select('title, body, category, deep_link_tab, deep_link_id').eq('id', item.notification_id).single();
      const { data: sub } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth, is_active').eq('id', item.subscription_id).single();

      if (!notif || !sub || !sub.is_active) {
        await admin.from('notification_deliveries').update({ status: 'skipped', updated_at: nowIso }).eq('id', item.id);
        continue;
      }

      const res = await sendWebPushViaEdge({
        subscription: sub,
        payload: {
          title: 'XVII Trading Hub',
          body: `${notif.title}: ${notif.body}`,
          category: notif.category,
          deepLinkTab: notif.deep_link_tab,
          deepLinkId: notif.deep_link_id,
          notificationId: item.notification_id,
        },
      });

      if (res.ok) {
        await admin
          .from('notification_deliveries')
          .update({ status: 'sent', attempts: item.attempts + 1, sent_at: nowIso, updated_at: nowIso })
          .eq('id', item.id);
        await admin.from('push_subscriptions').update({ last_success_at: nowIso, fail_count: 0 }).eq('id', sub.id);
        sent += 1;
      } else {
        if (res.statusCode === 404 || res.statusCode === 410) {
          await admin.from('push_subscriptions').update({ is_active: false, last_error: res.error || 'Subscription expired' }).eq('id', sub.id);
        }
        const nextAttempts = item.attempts + 1;
        const backoffSeconds = Math.pow(2, nextAttempts) * 30;
        const nextRetryAt = new Date(Date.now() + backoffSeconds * 1000).toISOString();
        await admin
          .from('notification_deliveries')
          .update({
            status: 'failed',
            attempts: nextAttempts,
            next_retry_at: nextAttempts < item.max_attempts ? nextRetryAt : null,
            provider_status_code: res.statusCode,
            error_message: res.error || 'Delivery failed',
            updated_at: nowIso,
          })
          .eq('id', item.id);
        failed += 1;
      }
    }

    return new Response(JSON.stringify({ ok: true, processed: (queue || []).length, sent, failed }), {
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Fanout error.' }), {
      status: 500,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }
});
