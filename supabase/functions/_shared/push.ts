export function getCorsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret, x-idempotency-key',
  };
}

export interface PushDispatchResult {
  ok: boolean;
  statusCode: number;
  error?: string;
}

/**
 * Channel abstraction for Supabase Edge Functions.
 * Supports Web Push (VAPID via npm:web-push in Deno) and reserved channel adapters (FCM / SMS / Telegram / WhatsApp).
 */
export async function sendWebPushViaEdge(params: {
  subscription: { endpoint: string; p256dh: string; auth: string };
  payload: Record<string, unknown>;
}): Promise<PushDispatchResult> {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY');
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY');
  const subject = Deno.env.get('VAPID_SUBJECT') || 'mailto:ops@xviitrading.zm';

  if (!publicKey || !privateKey) {
    return {
      ok: false,
      statusCode: 503,
      error: 'VAPID keys not configured on Edge runtime; queued for sandbox/retry.',
    };
  }

  try {
    const webpush = await import('npm:web-push@4.0.0');
    webpush.setVapidDetails(subject, publicKey, privateKey);
    await webpush.sendNotification(
      {
        endpoint: params.subscription.endpoint,
        keys: { p256dh: params.subscription.p256dh, auth: params.subscription.auth },
      },
      JSON.stringify(params.payload)
    );
    return { ok: true, statusCode: 201 };
  } catch (err: unknown) {
    const statusCode = Number((err as { statusCode?: number })?.statusCode || 500);
    const message = err instanceof Error ? err.message : 'Push dispatch error';
    return { ok: false, statusCode, error: message };
  }
}
