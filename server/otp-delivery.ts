/*
 * Delivery of one-time verification codes.
 * 1) SMS through Africa's Talking (same secret names as the KHI app: AT_USERNAME, AT_API_KEY, optional AT_SENDER_ID, AT_SANDBOX).
 * 2) If SMS is not configured, fails, or the account has no credit, the same code is emailed to the member
 *    via Resend (RESEND_API_KEY + EMAIL_FROM) or the Gmail relay webhook (NOTIFY_WEBHOOK + NOTIFY_WEBHOOK_SECRET), as KHI does.
 * Uses fetch only (Workers runtime). Never logs the code.
 */
export type OtpChannel = 'sms' | 'email';
export interface OtpDeliveryResult {
  ok: boolean;
  channel?: OtpChannel;
  smsTried: boolean;
  smsFailed?: string;
  maskedEmail?: string;
}

type Env = Record<string, string | undefined>;

const SMS_OK_STATUS = /^(Success|Sent|Queued|Processed)$/i;

export function maskEmailAddress(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '';
  return `${local.slice(0, 1)}***@${domain}`;
}

export async function sendOtpSms(env: Env, phone: string, code: string): Promise<{ ok: boolean; reason?: string }> {
  if (!env.AT_USERNAME || !env.AT_API_KEY) return { ok: false, reason: 'sms_not_configured' };
  try {
    const base = env.AT_SANDBOX === 'true' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
    const params = new URLSearchParams({
      username: env.AT_USERNAME,
      to: phone,
      message: `XVII Trading Hub code: ${code}. Expires in 10 min.`,
    });
    if (env.AT_SENDER_ID) params.set('from', env.AT_SENDER_ID);
    const r = await fetch(base + '/version1/messaging', {
      method: 'POST',
      headers: { apiKey: env.AT_API_KEY, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const txt = await r.text().catch(() => '');
    let j: any = null;
    try { j = txt ? JSON.parse(txt) : null; } catch { /* non-JSON */ }
    const recs: any[] = Array.isArray(j?.SMSMessageData?.Recipients) ? j.SMSMessageData.Recipients : [];
    if (!recs.length) return { ok: false, reason: `sms_http_${r.status}` };
    const good = recs.some((x) => r.ok && (x.statusCode === 100 || x.statusCode === 101 || x.statusCode === 102 || SMS_OK_STATUS.test(String(x.status || ''))));
    return good ? { ok: true } : { ok: false, reason: String(recs[0]?.status || 'sms_rejected').slice(0, 60) };
  } catch {
    return { ok: false, reason: 'sms_network_error' };
  }
}

export async function sendOtpEmail(env: Env, toEmail: string, code: string): Promise<boolean> {
  if (!toEmail || !(env.RESEND_API_KEY || env.NOTIFY_WEBHOOK)) return false;
  const subject = 'XVII Trading Hub verification code';
  const text = `Your XVII Trading Hub verification code is: ${code}\nIt expires in 10 minutes. If you did not ask for it, ignore this email.`;
  try {
    const r = env.RESEND_API_KEY
      ? await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env.EMAIL_FROM || 'XVII Trading Hub <no-reply@xvii-trading-hub.timothymuzumbwe.workers.dev>', to: [toEmail], subject, text }),
        })
      : await fetch(env.NOTIFY_WEBHOOK as string, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to: toEmail, subject, text, secret: env.NOTIFY_WEBHOOK_SECRET || undefined }),
        });
    let ok = !!r?.ok;
    if (ok && !env.RESEND_API_KEY) {
      // Apps Script relays answer 200 with a text verdict
      const t = String(await r.text().catch(() => '')).trim().toLowerCase();
      if (/^(forbidden|bad recipient|error)/.test(t)) ok = false;
    }
    return ok;
  } catch {
    return false;
  }
}

/** SMS first, then email fallback. `email` may be empty (then there is no fallback). */
export async function deliverOtp(env: Env, phone: string, email: string, code: string): Promise<OtpDeliveryResult> {
  const sms = await sendOtpSms(env, phone, code);
  if (sms.ok) return { ok: true, channel: 'sms', smsTried: true };
  const sent = await sendOtpEmail(env, email, code);
  if (sent) return { ok: true, channel: 'email', smsTried: true, smsFailed: sms.reason, maskedEmail: maskEmailAddress(email) };
  return { ok: false, smsTried: true, smsFailed: sms.reason };
}

/** Email only (skips SMS). `email` must be non-empty. */
export async function deliverOtpByEmail(env: Env, email: string, code: string): Promise<OtpDeliveryResult> {
  const sent = await sendOtpEmail(env, email, code);
  if (sent) return { ok: true, channel: 'email', smsTried: false, maskedEmail: maskEmailAddress(email) };
  return { ok: false, smsTried: false };
}
