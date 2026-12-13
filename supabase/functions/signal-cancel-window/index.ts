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

    const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Invalid session.' }), {
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const { data: account } = await admin.from('user_accounts').select('id').eq('auth_user_id', user.id).single();
    const { data: canRelease } = account
      ? await admin.rpc('has_permission', { p_account_id: account.id, p_perm_code: 'signals.release' })
      : { data: false };

    if (!canRelease) {
      return new Response(JSON.stringify({ error: 'Permission signals.release required.' }), {
        status: 403,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const { signalId, reason } = (await req.json()) as { signalId?: string; reason?: string };
    const { data: sig } = await admin.from('signals').select('*').eq('id', signalId).single();

    if (!sig) {
      return new Response(JSON.stringify({ error: 'Signal not found.' }), {
        status: 404,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const now = new Date();
    if (!sig.cancel_window_ends_at || new Date(sig.cancel_window_ends_at).getTime() < now.getTime()) {
      return new Response(
        JSON.stringify({
          error: 'The 10-second pre-push cancel window has elapsed. Post a visible Cancel update instead.',
        }),
        { status: 409, headers: { ...cors, 'Content-Type': 'application/json' } }
      );
    }

    await admin
      .from('signals')
      .update({ status: 'cancelled', closed_at: now.toISOString(), updated_at: now.toISOString() })
      .eq('id', sig.id);

    await admin.from('signal_updates').insert({
      signal_id: sig.id,
      update_type: 'cancel',
      message: reason || 'Cancelled within 10-second release verification window.',
      created_by: account!.id,
    });

    await admin.from('role_permission_audit_log').insert({
      actor_user_id: account!.id,
      action: 'signal_cancelled_in_window',
      new_state: { signalId: sig.id },
      reason: reason || 'Cancelled inside 10s release window',
    });

    return new Response(JSON.stringify({ ok: true, status: 'cancelled' }), {
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Cancel window failed.' }), {
      status: 500,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }
});
