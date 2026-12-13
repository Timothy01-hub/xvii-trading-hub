// Supabase Edge Function: daily-subscription-check
// Moves expired subscriptions -> grace period -> expired, and queues 7d, 3d, 1d, and 0d renewal reminders.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async (req: Request) => {
  const cronSecret = Deno.env.get('CRON_JOB_SECRET');
  if (cronSecret && req.headers.get('x-cron-secret') !== cronSecret) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: settings } = await admin.from('payment_settings').select('grace_period_days').eq('key', 'default').single();
  const graceDays = Number(settings?.grace_period_days ?? 3);
  const now = new Date();
  const nowIso = now.toISOString();

  let movedToGrace = 0;
  let movedToExpired = 0;
  let remindersCreated = 0;

  const { data: expiring } = await admin.from('subscriptions').select('id, user_id, end_date').eq('status', 'active').lt('end_date', nowIso);
  for (const sub of expiring || []) {
    const graceEnd = new Date(new Date(sub.end_date).getTime() + graceDays * 86_400_000).toISOString();
    await admin.from('subscriptions').update({ status: 'grace', grace_end_date: graceEnd }).eq('id', sub.id);
    movedToGrace += 1;
  }

  const { data: expiredGrace } = await admin.from('subscriptions').select('id, user_id').eq('status', 'grace').lt('grace_end_date', nowIso);
  for (const sub of expiredGrace || []) {
    await admin.from('subscriptions').update({ status: 'expired' }).eq('id', sub.id);
    await admin.from('memberships').update({ status: 'expired' }).eq('user_id', sub.user_id);
    movedToExpired += 1;
  }

  const { data: activeSubs } = await admin.from('subscriptions').select('id, user_id, end_date, plans(name)').in('status', ['active', 'grace']);
  for (const sub of activeSubs || []) {
    const daysLeft = Math.ceil((new Date(sub.end_date).getTime() - now.getTime()) / 86_400_000);
    const dueDate = sub.end_date.slice(0, 10);
    const reminderType =
      daysLeft <= 0 ? 'expiry_day' : daysLeft === 1 ? '1_day' : daysLeft <= 3 ? '3_days' : daysLeft <= 7 ? '7_days' : null;
    if (reminderType) {
      const planName = (sub as { plans?: { name?: string } }).plans?.name || 'Membership';
      const { error } = await admin.from('renewal_notifications').insert({
        user_id: sub.user_id,
        subscription_id: sub.id,
        reminder_type: reminderType,
        title: daysLeft <= 0 ? `Your ${planName} plan expires today` : `${daysLeft} day(s) remaining on ${planName}`,
        message: 'Mobile money plans do not auto-renew. Renew manually anytime to add onto your remaining time.',
        due_date: dueDate,
      });
      if (!error) remindersCreated += 1;
    }
  }

  return new Response(JSON.stringify({ ok: true, movedToGrace, movedToExpired, remindersCreated }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
});
