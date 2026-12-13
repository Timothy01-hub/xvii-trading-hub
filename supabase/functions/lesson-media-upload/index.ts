import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { createCloudflareDirectUpload, getCorsHeaders, getVideoProviderSettings } from '../_shared/videoProvider.ts';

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
    } = await userClient.auth.getUser();
    if (!user) {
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

    const [{ data: isDev }, { data: canCreate }, { data: canEdit }] = await Promise.all([
      admin.rpc('is_developer'),
      admin.rpc('has_permission', { p_user_id: account.id, p_perm_code: 'lessons.create' }),
      admin.rpc('has_permission', { p_user_id: account.id, p_perm_code: 'lessons.edit' }),
    ]);

    if (!isDev && !canCreate && !canEdit) {
      return new Response(JSON.stringify({ error: 'Permission denied for lesson media uploads.' }), {
        status: 403,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const { mediaType, filename, mimeType, sizeBytes } = (await req.json()) as {
      mediaType: 'video' | 'pdf' | 'image';
      filename: string;
      mimeType: string;
      sizeBytes: number;
    };

    const allowedMimes: Record<string, string[]> = {
      video: ['video/mp4', 'video/webm'],
      pdf: ['application/pdf'],
      image: ['image/jpeg', 'image/png', 'image/webp'],
    };

    if (!allowedMimes[mediaType]?.includes(mimeType)) {
      return new Response(JSON.stringify({ error: 'Unsupported file type for upload.' }), {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const maxBytes = mediaType === 'video' ? 200 * 1024 * 1024 : mediaType === 'pdf' ? 25 * 1024 * 1024 : 8 * 1024 * 1024;
    if (!sizeBytes || sizeBytes > maxBytes) {
      return new Response(JSON.stringify({ error: 'File size out of allowed limits.' }), {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    const cfg = getVideoProviderSettings();
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storageKey = `${mediaType}/${Date.now()}-${safeName}`;

    if (mediaType === 'video' && cfg.provider === 'cloudflare_stream' && cfg.cloudflareReady) {
      const cf = await createCloudflareDirectUpload({
        accountId: cfg.cloudflareAccountId,
        apiToken: cfg.cloudflareApiToken,
      });
      return new Response(
        JSON.stringify({
          provider: 'cloudflare_stream',
          uploadUrl: cf.uploadUrl,
          externalUid: cf.externalUid,
          storageKey,
        }),
        { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } }
      );
    }

    const { data: signedUpload, error: upErr } = await admin.storage
      .from(cfg.lessonsBucket)
      .createSignedUploadUrl(storageKey);

    if (upErr || !signedUpload) {
      return new Response(JSON.stringify({ error: 'Unable to prepare private storage upload.' }), {
        status: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        provider: 'supabase_storage',
        uploadUrl: signedUpload.signedUrl,
        token: signedUpload.token,
        storageKey,
      }),
      { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Upload setup failed.' }), {
      status: 500,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }
});
