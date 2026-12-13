// Edge Function Video & Private Storage Helper (Deno / Supabase Edge Functions)

export function getCorsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };
}

export function getVideoProviderSettings() {
  const provider = Deno.env.get('VIDEO_PROVIDER') || 'cloudflare_stream';
  const cloudflareAccountId = Deno.env.get('CLOUDFLARE_ACCOUNT_ID') || '';
  const cloudflareApiToken = Deno.env.get('CLOUDFLARE_STREAM_API_TOKEN') || '';
  const cloudflareSigningKeyId = Deno.env.get('CLOUDFLARE_STREAM_SIGNING_KEY_ID') || '';
  const cloudflareSigningKey = Deno.env.get('CLOUDFLARE_STREAM_SIGNING_KEY') || '';
  const lessonsBucket = Deno.env.get('SUPABASE_LESSONS_BUCKET') || 'lesson-media-private';

  return {
    provider,
    cloudflareReady: Boolean(cloudflareAccountId && cloudflareApiToken),
    cloudflareSigningReady: Boolean(cloudflareSigningKeyId && cloudflareSigningKey),
    cloudflareAccountId,
    cloudflareApiToken,
    cloudflareSigningKeyId,
    cloudflareSigningKey,
    lessonsBucket,
  };
}

export async function createCloudflareDirectUpload(params: {
  accountId: string;
  apiToken: string;
  maxDurationSeconds?: number;
}) {
  const resp = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${params.accountId}/stream/direct_upload`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        maxDurationSeconds: params.maxDurationSeconds || 3600,
        requireSignedURLs: true,
      }),
    }
  );
  const data = await resp.json();
  if (!resp.ok || !data?.success) {
    throw new Error('Cloudflare Stream direct upload initiation failed.');
  }
  return {
    uploadUrl: data.result.uploadURL as string,
    externalUid: data.result.uid as string,
  };
}
