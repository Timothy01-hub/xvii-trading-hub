import * as webpush from 'web-push';

export interface VapidPublicStatus {
  configured: boolean;
  publicKey: string | null;
  hasPrivateKey: boolean;
  subject: string;
}

export function getVapidStatus(customSubject?: string): VapidPublicStatus {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim() || null;
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || customSubject || 'mailto:ops@xviitrading.zm').trim();
  return {
    configured: Boolean(publicKey && privateKey),
    publicKey,
    hasPrivateKey: Boolean(privateKey),
    subject,
  };
}

export interface ChannelDispatchOutcome {
  ok: boolean;
  statusCode: number;
  error?: string;
}

export async function dispatchChannelNotification(params: {
  channel: 'web_push' | 'firebase_fcm' | 'sms_fallback' | 'telegram' | 'whatsapp';
  subscription?: { endpoint: string; p256dh: string; auth: string } | null;
  phoneNumber?: string | null;
  smsFallbackEnabled: boolean;
  vapidSubject?: string;
  payload: {
    notificationId: string;
    title: string;
    body: string;
    category: string;
    deepLinkTab: string;
    deepLinkId?: string | null;
    requireInteraction?: boolean;
  };
}): Promise<ChannelDispatchOutcome> {
  if (params.channel === 'web_push') {
    const vapid = getVapidStatus(params.vapidSubject);
    if (!vapid.configured || !vapid.publicKey) {
      return {
        ok: false,
        statusCode: 503,
        error: 'VAPID keys are not configured on this server (.env). Signal remains live in-app.',
      };
    }
    if (!params.subscription) {
      return { ok: false, statusCode: 400, error: 'Missing push subscription endpoint.' };
    }

    const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
    try {
      webpush.setVapidDetails(vapid.subject, vapid.publicKey, privateKey);
      const res = await webpush.sendNotification(
        {
          endpoint: params.subscription.endpoint,
          keys: {
            p256dh: params.subscription.p256dh,
            auth: params.subscription.auth,
          },
        },
        JSON.stringify(params.payload),
        { TTL: 300 }
      );
      return { ok: true, statusCode: res.statusCode || 201 };
    } catch (err: unknown) {
      const statusCode = Number((err as { statusCode?: number })?.statusCode || 500);
      const message = err instanceof Error ? err.message : 'Web push request failed.';
      return { ok: false, statusCode, error: message };
    }
  }

  if (params.channel === 'sms_fallback') {
    const envAllowed = process.env.SMS_FALLBACK_ENABLED === 'true';
    if (!params.smsFallbackEnabled || !envAllowed) {
      return { ok: false, statusCode: 412, error: 'SMS fallback is disabled to avoid carrier charges.' };
    }
    // Reserved SMS provider hook (Twilio / Africa's Talking via server env)
    if (!process.env.SMS_API_KEY) {
      return { ok: false, statusCode: 503, error: 'SMS_API_KEY not configured on server.' };
    }
    return { ok: true, statusCode: 202 };
  }

  return {
    ok: false,
    statusCode: 501,
    error: `Channel adapter "${params.channel}" is registered as a future-ready placeholder.`,
  };
}
