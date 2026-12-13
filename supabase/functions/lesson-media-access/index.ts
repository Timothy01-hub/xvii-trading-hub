import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { getCorsHeaders, getVideoProviderSettings } from '../_shared/videoProvider.ts';

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders();
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: cors });
  }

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

    const { assetId, lessonId } = (await req.json()) as { assetId?: string; lessonId?: string };
    if (!assetId || !lessonId) {
      return new Response(JSON.stringify({ error: 'assetId and lessonId are required.' }), {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);

    const { data: account } = await admin
      .from('user_accounts')
      .select('id, full_name')
      .eq('auth_user_id', user.id)
      .single();

    if (!account) {
      return new Response(JSON.stringify({ error: 'Account not found.' }), {
        status: 404,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    // Enforce server-side entitlement using RLS helper function can_access_lesson()
    const { data: allowed, error: rpcErr } = await admin.rpc('can_access_lesson', {
      p_account_id: account.id,
      p_lesson_id: lessonId,
    });

    if (rpcErr || !allowed) {
      return new Response(
        JSON.stringify({
          error: 'An active membership or Free Preview access is required to view this lesson file.',
          locked: true,
        }),
        { status: 403, headers: { ...cors, 'Content-Type': 'application/json' } }
      );
    }

    const { data: asset } = await admin
      .from('lesson_media_assets')
      .select('id, provider, media_type, storage_key, external_uid')
      .eq('id', assetId)
      .is('deleted_at', null)
      .single();

    if (!asset) {
      return new Response(JSON.stringify({ error: 'Media asset not found.' }), {
        status: 404,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const cfg = getVideoProviderSettings();

    if (asset.provider === 'cloudflare_stream' && asset.external_uid && cfg.cloudflareReady) {
      // Uses Cloudflare Stream signed URL endpoint or subdomain playback token
      return new Response(
        JSON.stringify({
          provider: 'cloudflare_stream',
          externalUid: asset.external_uid,
          expiresAt: new Date(Date.now() + 180_000).toISOString(),
          watermarkText: `${account.full_name} · ${String(account.id).slice(0, 8)}`,
        }),
        { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } }
      );
    }

    const { data: signed, error: signErr } = await admin.storage
      .from(cfg.lessonsBucket)
      .createSignedUrl(asset.storage_key, 180);

    if (signErr || !signed?.signedUrl) {
      return new Response(JSON.stringify({ error: 'Unable to issue short-lived signed media link.' }), {
        status: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        provider: 'supabase_storage',
        signedUrl: signed.signedUrl,
        expiresAt: new Date(Date.now() + 180_000).toISOString(),
        watermarkText: `${account.full_name} · ${String(account.id).slice(0, 8)}`,
      }),
      { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Media access failed.' }), {
      status: 500,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }
});
