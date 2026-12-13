import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { getCorsHeaders } from '../_shared/push.ts';

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders();
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const authHeader = req.headers.get('Authorization');

    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Authentication required.' }), {
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await userClient.auth.getUser();

    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Invalid session.' }), {
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const { data: account } = await admin.from('user_accounts').select('id').eq('auth_user_id', user.id).single();
    if (!account) {
      return new Response(JSON.stringify({ error: 'Account not found.' }), {
        status: 404,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const { data: canRelease } = await admin.rpc('has_permission', {
      p_account_id: account.id,
      p_perm_code: 'signals.release',
    });

    if (!canRelease) {
      return new Response(JSON.stringify({ error: 'Release Signals permission is required.' }), {
        status: 403,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const body = (await req.json()) as { signalId?: string; idempotencyKey?: string };
    if (!body.signalId) {
      return new Response(JSON.stringify({ error: 'signalId is required.' }), {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const idemKey = req.headers.get('x-idempotency-key') || body.idempotencyKey || crypto.randomUUID();
    const { data: existingIdem } = await admin
      .from('signals')
      .select('*')
      .eq('release_idempotency_key', idemKey)
      .maybeSingle();

    if (existingIdem) {
      return new Response(JSON.stringify({ signal: existingIdem, deduplicated: true }), {
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const { data: settings } = await admin.from('signals_settings').select('cancel_window_seconds').eq('key', 'default').single();
    const cancelSeconds = Number(settings?.cancel_window_seconds ?? 10);
    const now = new Date();
    const cancelEndsAt = new Date(now.getTime() + cancelSeconds * 1000).toISOString();

    const { data: updated, error: updErr } = await admin
      .from('signals')
      .update({
        status: 'active',
        released_at: now.toISOString(),
        cancel_window_ends_at: cancelEndsAt,
        released_by: account.id,
        release_idempotency_key: idemKey,
        updated_at: now.toISOString(),
      })
      .eq('id', body.signalId)
      .in('status', ['draft', 'scheduled'])
      .select('*')
      .single();

    if (updErr || !updated) {
      return new Response(JSON.stringify({ error: 'Signal is already released or unavailable.' }), {
        status: 409,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    await admin.from('role_permission_audit_log').insert({
      actor_user_id: account.id,
      action: 'signal_released',
      new_state: { signalId: updated.id, pair: updated.pair, direction: updated.direction, cancelEndsAt },
      reason: `Signal ${updated.pair} (${updated.direction}) released`,
    });

    return new Response(JSON.stringify({ signal: updated, cancelWindowEndsAt: cancelEndsAt, serverNow: now.toISOString() }), {
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Unable to release signal.' }), {
      status: 500,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }
});
