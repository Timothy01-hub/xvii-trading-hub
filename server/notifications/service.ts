import { db, uid } from '../db.ts';
import { logActivity, logErrorToDb } from '../security.ts';
import { dispatchChannelNotification } from './channels.ts';
import { broadcastRealtimeEvent } from './realtime.ts';

export type NotificationCategory =
  | 'signals'
  | 'signal_updates'
  | 'chart_alerts'
  | 'lessons'
  | 'announcements'
  | 'billing'
  | 'chat_mentions'
  | 'chat_replies'
  | 'chat_support';

export interface SignalsSettingsRecord {
  trialDelayMinutes: number;
  trialWeeklyLimit: number;
  trialHideLotSizes: boolean;
  cancelWindowSeconds: number;
  smsFallbackEnabled: boolean;
  testModeDeveloperOnly: boolean;
  vapidSubject: string;
  updatedAt: string;
}

export interface NotificationPreferenceRecord {
  signalsEnabled: boolean;
  signalUpdatesEnabled: boolean;
  chartAlertsEnabled: boolean;
  lessonsEnabled: boolean;
  announcementsEnabled: boolean;
  billingEnabled: boolean;
  soundEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  bypassQuietForSignals: boolean;
  bypassQuietForAlerts: boolean;
}

export function getSignalsSettings(): SignalsSettingsRecord {
  const row = db
    .prepare(`SELECT * FROM signals_settings WHERE key = 'default' LIMIT 1`)
    .get() as Record<string, unknown> | undefined;

  if (!row) {
    return {
      trialDelayMinutes: 15,
      trialWeeklyLimit: 3,
      trialHideLotSizes: true,
      cancelWindowSeconds: 10,
      smsFallbackEnabled: false,
      testModeDeveloperOnly: false,
      vapidSubject: 'mailto:ops@xviitrading.zm',
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    trialDelayMinutes: Number(row.trial_delay_minutes ?? 15),
    trialWeeklyLimit: Number(row.trial_weekly_limit ?? 3),
    trialHideLotSizes: Boolean(row.trial_hide_lot_sizes),
    cancelWindowSeconds: Number(row.cancel_window_seconds ?? 10),
    smsFallbackEnabled: Boolean(row.sms_fallback_enabled),
    testModeDeveloperOnly: Boolean(row.test_mode_developer_only),
    vapidSubject: String(row.vapid_subject || 'mailto:ops@xviitrading.zm'),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

export function getUserNotificationPreferences(userId: string): NotificationPreferenceRecord {
  const row = db
    .prepare(`SELECT * FROM notification_preferences WHERE user_id = ? LIMIT 1`)
    .get(userId) as Record<string, unknown> | undefined;

  if (!row) {
    return {
      signalsEnabled: true,
      signalUpdatesEnabled: true,
      chartAlertsEnabled: true,
      lessonsEnabled: true,
      announcementsEnabled: true,
      billingEnabled: true,
      soundEnabled: true,
      quietHoursEnabled: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '06:00',
      bypassQuietForSignals: true,
      bypassQuietForAlerts: true,
    };
  }

  return {
    signalsEnabled: Boolean(row.signals_enabled),
    signalUpdatesEnabled: Boolean(row.signal_updates_enabled),
    chartAlertsEnabled: Boolean(row.chart_alerts_enabled),
    lessonsEnabled: Boolean(row.lessons_enabled),
    announcementsEnabled: Boolean(row.announcements_enabled),
    billingEnabled: Boolean(row.billing_enabled),
    soundEnabled: Boolean(row.sound_enabled),
    quietHoursEnabled: Boolean(row.quiet_hours_enabled),
    quietHoursStart: String(row.quiet_hours_start || '22:00'),
    quietHoursEnd: String(row.quiet_hours_end || '06:00'),
    bypassQuietForSignals: Boolean(row.bypass_quiet_for_signals),
    bypassQuietForAlerts: Boolean(row.bypass_quiet_for_alerts),
  };
}

function isCategoryEnabled(prefs: NotificationPreferenceRecord, category: NotificationCategory): boolean {
  switch (category) {
    case 'signals':
      return prefs.signalsEnabled;
    case 'signal_updates':
      return prefs.signalUpdatesEnabled;
    case 'chart_alerts':
      return prefs.chartAlertsEnabled;
    case 'lessons':
      return prefs.lessonsEnabled;
    case 'announcements':
      return prefs.announcementsEnabled;
    case 'billing':
      return prefs.billingEnabled;
    case 'chat_mentions':
    case 'chat_replies':
    case 'chat_support':
      return true;
  }
}

/**
 * Checks quiet hours in Africa/Lusaka (CAT, UTC+2).
 */
export function isQuietHoursActiveForCategory(
  prefs: NotificationPreferenceRecord,
  category: NotificationCategory
): boolean {
  if (!prefs.quietHoursEnabled) return false;
  if ((category === 'signals' || category === 'signal_updates') && prefs.bypassQuietForSignals) {
    return false;
  }
  if (category === 'chart_alerts' && prefs.bypassQuietForAlerts) {
    return false;
  }

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lusaka',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value || '0');
  const m = Number(parts.find((p) => p.type === 'minute')?.value || '0');
  const nowMinutes = h * 60 + m;

  const parseHHMM = (raw: string, fallback: number) => {
    const match = /^(\d{2}):(\d{2})$/.exec(raw);
    if (!match) return fallback;
    return Number(match[1]) * 60 + Number(match[2]);
  };

  const startMin = parseHHMM(prefs.quietHoursStart, 22 * 60);
  const endMin = parseHHMM(prefs.quietHoursEnd, 6 * 60);

  if (startMin === endMin) return false;
  if (startMin < endMin) {
    return nowMinutes >= startMin && nowMinutes < endMin;
  }
  // Overnight quiet window (e.g. 22:00 -> 06:00)
  return nowMinutes >= startMin || nowMinutes < endMin;
}

/**
 * Resolves eligible active recipient user IDs for a target audience.
 * Respects Developer Test Mode (sends ONLY to Developer accounts when enabled).
 */
export function resolveAudienceUserIds(params: {
  targetPlans: string[];
  targetStatus?: 'active_only' | 'all_eligible';
  targetCustomGroup?: string;
  includeStaffAndAdmins?: boolean;
}): { userIds: string[]; testModeActive: boolean; breakdown: Record<string, number> } {
  const settings = getSignalsSettings();
  const plansSet = new Set(params.targetPlans.length > 0 ? params.targetPlans : ['free_trial', 'standard', 'premium']);
  const nowMs = Date.now();
  const breakdown: Record<string, number> = { free_trial: 0, standard: 0, premium: 0, staff_dev: 0 };

  if (settings.testModeDeveloperOnly) {
    const devs = db
      .prepare(
        `SELECT ua.id FROM user_accounts ua
         JOIN roles r ON r.id = ua.role_id
         WHERE ua.account_status = 'active' AND r.slug = 'developer'`
      )
      .all() as Array<{ id: string }>;
    breakdown.staff_dev = devs.length;
    return {
      userIds: devs.map((d) => d.id),
      testModeActive: true,
      breakdown,
    };
  }

  const users = db
    .prepare(
      `SELECT ua.id, ua.account_size_usd, r.slug as role_slug
       FROM user_accounts ua
       JOIN roles r ON r.id = ua.role_id
       WHERE ua.account_status = 'active'`
    )
    .all() as Array<{ id: string; account_size_usd: number; role_slug: string }>;

  const recipients: string[] = [];

  for (const u of users) {
    if (u.role_slug === 'developer' || (params.includeStaffAndAdmins !== false && (u.role_slug === 'admin' || u.role_slug === 'staff'))) {
      recipients.push(u.id);
      breakdown.staff_dev += 1;
      continue;
    }

    if (params.targetCustomGroup && params.targetCustomGroup !== 'all') {
      if (params.targetCustomGroup === 'large_accounts' && Number(u.account_size_usd || 500) < 1000) {
        continue;
      }
      if (params.targetCustomGroup === 'micro_accounts' && Number(u.account_size_usd || 500) > 500) {
        continue;
      }
    }

    // Determine effective membership plan (subscription overrides trial)
    const sub = db
      .prepare(
        `SELECT s.status, s.end_date, s.grace_end_date, pl.slug
         FROM subscriptions s
         JOIN plans pl ON pl.id = s.plan_id
         WHERE s.user_id = ? LIMIT 1`
      )
      .get(u.id) as { status: string; end_date: string; grace_end_date: string | null; slug: string } | undefined;

    if (sub) {
      const endMs = new Date(sub.end_date).getTime();
      const graceMs = sub.grace_end_date ? new Date(sub.grace_end_date).getTime() : endMs;
      const isSubActive = (sub.status === 'active' && endMs >= nowMs) || (sub.status === 'grace' && graceMs >= nowMs);
      if (isSubActive && plansSet.has(sub.slug)) {
        recipients.push(u.id);
        breakdown[sub.slug] = (breakdown[sub.slug] || 0) + 1;
      }
      continue;
    }

    const mem = db
      .prepare(`SELECT status, trial_end_at FROM memberships WHERE user_id = ? LIMIT 1`)
      .get(u.id) as { status: string; trial_end_at: string } | undefined;

    if (mem && mem.status === 'trialing' && new Date(mem.trial_end_at).getTime() >= nowMs && plansSet.has('free_trial')) {
      recipients.push(u.id);
      breakdown.free_trial += 1;
    }
  }

  return {
    userIds: [...new Set(recipients)],
    testModeActive: false,
    breakdown,
  };
}

/**
 * Publishes instant in-app notifications and queues asynchronous Web Push batches.
 * Never throws or blocks caller if push transport fails.
 */
export function enqueueNotificationsForUsers(params: {
  userIds: string[];
  category: NotificationCategory;
  title: string;
  body: string;
  deepLinkTab?: string;
  deepLinkId?: string | null;
  isCritical?: boolean;
  createdBy?: string | null;
  metadata?: Record<string, unknown>;
  skipPushFanout?: boolean;
}): { createdCount: number; queuedPushCount: number } {
  let createdCount = 0;
  let queuedPushCount = 0;
  const settings = getSignalsSettings();

  const insertNotif = db.prepare(`
    INSERT INTO notifications (id, user_id, category, title, body, deep_link_tab, deep_link_id, is_critical, metadata, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertDelivery = db.prepare(`
    INSERT INTO notification_deliveries (id, notification_id, user_id, channel, subscription_id, status, delivered_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const userId of params.userIds) {
    try {
      const prefs = getUserNotificationPreferences(userId);
      if (!isCategoryEnabled(prefs, params.category)) {
        continue;
      }

      const notifId = uid();
      const nowIso = new Date().toISOString();

      insertNotif.run(
        notifId,
        userId,
        // chat_* categories are stored as 'announcements' (notifications.category CHECK); the real kind is in metadata.chatCategory
        params.category.startsWith('chat_') ? 'announcements' : params.category,
        params.title,
        params.body,
        params.deepLinkTab || 'signals',
        params.deepLinkId || null,
        params.isCritical ? 1 : 0,
        JSON.stringify(params.category.startsWith('chat_') ? { ...(params.metadata || {}), chatCategory: params.category } : params.metadata || {}),
        params.createdBy || null
      );
      createdCount += 1;

      // Record instant in-app delivery
      insertDelivery.run(uid(), notifId, userId, 'in_app', null, 'delivered', nowIso);

      // Broadcast instant SSE notification banner event to open tabs
      broadcastRealtimeEvent({
        type: 'notification_created',
        targetUserId: userId,
        payload: {
          id: notifId,
          category: params.category,
          title: params.title,
          body: params.body,
          deepLinkTab: params.deepLinkTab || 'signals',
          deepLinkId: params.deepLinkId || null,
          isCritical: Boolean(params.isCritical),
          soundEnabled: prefs.soundEnabled && !isQuietHoursActiveForCategory(prefs, params.category),
          createdAt: nowIso,
        },
      });

      if (!params.skipPushFanout && !isQuietHoursActiveForCategory(prefs, params.category)) {
        const subs = db
          .prepare(`SELECT id FROM push_subscriptions WHERE user_id = ? AND is_active = 1`)
          .all(userId) as Array<{ id: string }>;

        for (const sub of subs) {
          insertDelivery.run(uid(), notifId, userId, 'web_push', sub.id, 'queued', null);
          queuedPushCount += 1;
        }

        if (params.isCritical && settings.smsFallbackEnabled) {
          insertDelivery.run(uid(), notifId, userId, 'sms_fallback', null, 'queued', null);
        }
      }
    } catch (err) {
      logErrorToDb('notifications.enqueue', 'warn', String(err), null, { userId, category: params.category }, userId);
    }
  }

  if (queuedPushCount > 0) {
    setImmediate(() => {
      processNotificationQueueWithRetries().catch((err) => {
        logErrorToDb('notifications.fanout', 'warn', String(err), null, {});
      });
    });
  }

  return { createdCount, queuedPushCount };
}

/**
 * Processes queued & retryable push deliveries in batches with exponential backoff.
 * Automatically disables expired/invalid (404 / 410) device subscriptions.
 */
export async function processNotificationQueueWithRetries(batchSize = 50): Promise<{
  processed: number;
  sent: number;
  failed: number;
}> {
  const nowIso = new Date().toISOString();
  const settings = getSignalsSettings();

  const items = db
    .prepare(
      `SELECT nd.id, nd.notification_id, nd.user_id, nd.channel, nd.subscription_id, nd.attempts, nd.max_attempts,
              n.title, n.body, n.category, n.deep_link_tab, n.deep_link_id, n.is_critical,
              ua.phone_number
       FROM notification_deliveries nd
       JOIN notifications n ON n.id = nd.notification_id
       JOIN user_accounts ua ON ua.id = nd.user_id
       WHERE nd.channel IN ('web_push', 'sms_fallback')
         AND nd.status IN ('queued', 'failed')
         AND nd.attempts < nd.max_attempts
         AND (nd.next_retry_at IS NULL OR nd.next_retry_at <= ?)
       ORDER BY nd.created_at ASC
       LIMIT ?`
    )
    .all(nowIso, batchSize) as Array<Record<string, unknown>>;

  let sent = 0;
  let failed = 0;

  for (const item of items) {
    const channel = String(item.channel) as 'web_push' | 'sms_fallback';
    const subRow = item.subscription_id
      ? (db
          .prepare(`SELECT id, endpoint, p256dh, auth, is_active FROM push_subscriptions WHERE id = ? LIMIT 1`)
          .get(String(item.subscription_id)) as
          | { id: string; endpoint: string; p256dh: string; auth: string; is_active: number }
          | undefined)
      : undefined;

    if (channel === 'web_push' && (!subRow || !subRow.is_active)) {
      db.prepare(`UPDATE notification_deliveries SET status = 'skipped', updated_at = ? WHERE id = ?`).run(
        nowIso,
        String(item.id)
      );
      continue;
    }

    const result = await dispatchChannelNotification({
      channel,
      subscription: subRow ? { endpoint: subRow.endpoint, p256dh: subRow.p256dh, auth: subRow.auth } : null,
      phoneNumber: String(item.phone_number || ''),
      smsFallbackEnabled: settings.smsFallbackEnabled,
      vapidSubject: settings.vapidSubject,
      payload: {
        notificationId: String(item.notification_id),
        title: 'XVII Trading Hub',
        body: `${String(item.title)} — ${String(item.body)}`,
        category: String(item.category),
        deepLinkTab: String(item.deep_link_tab || 'signals'),
        deepLinkId: item.deep_link_id ? String(item.deep_link_id) : null,
        requireInteraction: Boolean(item.is_critical),
      },
    });

    const nextAttempts = Number(item.attempts || 0) + 1;

    if (result.ok) {
      db.prepare(
        `UPDATE notification_deliveries
         SET status = 'sent', attempts = ?, provider_status_code = ?, sent_at = ?, error_message = NULL, updated_at = ?
         WHERE id = ?`
      ).run(nextAttempts, result.statusCode, nowIso, nowIso, String(item.id));

      if (subRow) {
        db.prepare(`UPDATE push_subscriptions SET fail_count = 0, last_success_at = ?, last_error = NULL, updated_at = ? WHERE id = ?`).run(
          nowIso,
          nowIso,
          subRow.id
        );
      }
      sent += 1;
    } else {
      // Auto-remove/deactivate expired or invalid subscriptions (HTTP 404 or 410 Gone)
      if (subRow && (result.statusCode === 404 || result.statusCode === 410)) {
        db.prepare(
          `UPDATE push_subscriptions SET is_active = 0, fail_count = fail_count + 1, last_error = ?, updated_at = ? WHERE id = ?`
        ).run(result.error || `HTTP ${result.statusCode} subscription expired`, nowIso, subRow.id);
      } else if (subRow) {
        db.prepare(
          `UPDATE push_subscriptions SET fail_count = fail_count + 1, last_error = ?, updated_at = ? WHERE id = ?`
        ).run(result.error || 'Push error', nowIso, subRow.id);
      }

      const maxAttempts = Number(item.max_attempts || 3);
      const backoffMs = Math.pow(2, nextAttempts) * 30_000;
      const nextRetryAt =
        nextAttempts < maxAttempts && result.statusCode !== 404 && result.statusCode !== 410
          ? new Date(Date.now() + backoffMs).toISOString()
          : null;

      db.prepare(
        `UPDATE notification_deliveries
         SET status = 'failed', attempts = ?, next_retry_at = ?, provider_status_code = ?, error_message = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextAttempts, nextRetryAt, result.statusCode, result.error || 'Delivery failed', nowIso, String(item.id));

      logErrorToDb('notifications.push_delivery', 'warn', result.error || 'Push delivery failed', null, {
        deliveryId: item.id,
        statusCode: result.statusCode,
        attempts: nextAttempts,
      });
      failed += 1;
    }
  }

  return { processed: items.length, sent, failed };
}

export async function forwardSignalToWebhooks(eventName: string, payload: Record<string, unknown>): Promise<void> {
  try {
    const hooks = db
      .prepare(`SELECT id, name, platform, target_url, secret_header FROM signal_forwarding_webhooks WHERE is_enabled = 1`)
      .all() as Array<{ id: string; name: string; platform: string; target_url: string; secret_header: string }>;

    for (const hook of hooks) {
      if (!hook.target_url || !/^https?:\/\//i.test(hook.target_url)) continue;
      try {
        await fetch(hook.target_url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(hook.secret_header ? { 'X-XVII-Webhook-Secret': hook.secret_header } : {}),
          },
          body: JSON.stringify({ event: eventName, platform: hook.platform, payload, sentAt: new Date().toISOString() }),
          signal: AbortSignal.timeout(5000),
        });
      } catch (err) {
        logErrorToDb('signals.webhook_forward', 'warn', String(err), null, { webhookId: hook.id, name: hook.name });
      }
    }
  } catch (err) {
    logErrorToDb('signals.webhook_forward', 'warn', String(err), null, { eventName });
  }
}

export function logSignalEngagement(params: {
  userId: string;
  eventType: string;
  signalId?: string | null;
  chartAlertId?: string | null;
  metadata?: Record<string, unknown>;
}): void {
  try {
    db.prepare(
      `INSERT INTO signal_activity_logs (id, user_id, signal_id, chart_alert_id, event_type, metadata)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      uid(),
      params.userId,
      params.signalId || null,
      params.chartAlertId || null,
      params.eventType,
      JSON.stringify(params.metadata || {})
    );
    logActivity(params.userId, params.eventType, 'signals', {
      signalId: params.signalId || null,
      chartAlertId: params.chartAlertId || null,
      ...(params.metadata || {}),
    });
  } catch {
    // Analytics failure never interrupts UX
  }
}
