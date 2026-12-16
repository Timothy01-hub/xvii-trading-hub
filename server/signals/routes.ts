import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import { db, uid } from '../db.ts';
import { extractClientContext, logActivity, logErrorToDb, recordAttackAndMaybeBlock } from '../security.ts';
import { sanitizeText } from '../validators.ts';
import { getVapidStatus } from '../notifications/channels.ts';
import { broadcastRealtimeEvent, subscribeRealtimeEvents } from '../notifications/realtime.ts';
import {
  enqueueNotificationsForUsers,
  forwardSignalToWebhooks,
  getSignalsSettings,
  getUserNotificationPreferences,
  logSignalEngagement,
  processNotificationQueueWithRetries,
  resolveAudienceUserIds,
} from '../notifications/service.ts';
import {
  buildFormattedSignal,
  getSignalsDisclaimer,
  releaseSignalById,
  resolveMemberSignalEntitlement,
  safeJsonParse,
} from './service.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';

export interface AuthedSignalsRequest extends Request {
  authUser?: {
    id: string;
    sessionId: string;
    roleSlug: string;
    roleName: string;
    permissions: string[];
  };
}

interface RouterMiddlewareDeps {
  requireAuth: (req: AuthedSignalsRequest, res: Response, next: NextFunction) => void;
  requirePermission: (code: string) => (req: AuthedSignalsRequest, res: Response, next: NextFunction) => void;
  requireAnyPermission: (codes: string[]) => (req: AuthedSignalsRequest, res: Response, next: NextFunction) => void;
  checkIdempotency: (req: AuthedSignalsRequest, res: Response, next: NextFunction) => void;
}

function getMemberWatermarkAndProfile(userId: string): {
  fullName: string;
  accountSizeUsd: number;
  watermarkText: string;
} {
  const row = db
    .prepare(`SELECT full_name, account_size_usd FROM user_accounts WHERE id = ? LIMIT 1`)
    .get(userId) as { full_name: string; account_size_usd: number } | undefined;

  const fullName = row?.full_name || 'Verified Member';
  const shortId = userId.slice(0, 8).toUpperCase();
  return {
    fullName,
    accountSizeUsd: Number(row?.account_size_usd || 500),
    watermarkText: `${fullName} · ID:${shortId}`,
  };
}

function isSafeChartImageUrl(raw: string): boolean {
  if (!raw) return true;
  return (
    raw.startsWith('/') ||
    /^https:\/\//i.test(raw) ||
    /^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(raw)
  );
}

export function createSignalsRouter(deps: RouterMiddlewareDeps) {
  const router = express.Router();
  const { requireAuth, requirePermission, requireAnyPermission, checkIdempotency } = deps;

  // ==========================================================================
  // 1. REAL-TIME SSE STREAM (With Auto-Reconnect & Missed-Event Catch-Up)
  // ==========================================================================
  router.get('/signals/stream', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roleSlug = req.authUser!.roleSlug;
    const perms = req.authUser!.permissions;
    const entitlement = resolveMemberSignalEntitlement(userId, roleSlug, perms);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const since = sanitizeText(req.query.since, 50);
    const nowIso = new Date().toISOString();

    const sendPacket = (event: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    // Send missed notifications/signals/alerts since reconnect cursor
    let missedNotificationsCount = 0;
    let missedSignalsCount = 0;
    let missedAlertsCount = 0;

    if (since) {
      const nRow = db
        .prepare(`SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND created_at > ?`)
        .get(userId, since) as { cnt: number };
      missedNotificationsCount = Number(nRow?.cnt || 0);

      if (!entitlement.isExpiredOrBlocked) {
        const sRow = db
          .prepare(`SELECT COUNT(*) as cnt FROM signals WHERE deleted_at IS NULL AND updated_at > ? AND status NOT IN ('draft','scheduled')`)
          .get(since) as { cnt: number };
        missedSignalsCount = Number(sRow?.cnt || 0);

        const aRow = db
          .prepare(`SELECT COUNT(*) as cnt FROM chart_alerts WHERE updated_at > ? AND status IN ('active','cancelled')`)
          .get(since) as { cnt: number };
        missedAlertsCount = Number(aRow?.cnt || 0);
      }
    }

    sendPacket({
      type: 'connected',
      serverNow: nowIso,
      missedCatchUp: {
        notifications: missedNotificationsCount,
        signals: missedSignalsCount,
        alerts: missedAlertsCount,
      },
    });

    const unsubscribe = subscribeRealtimeEvents((evt) => {
      if (evt.targetUserId && evt.targetUserId !== userId) return;
      if (areSubscriptionsEnforced() && evt.targetPlans && evt.targetPlans.length > 0 && entitlement.planSlug) {
        if (
          roleSlug === 'member' &&
          !evt.targetPlans.includes(entitlement.planSlug)
        ) {
          return;
        }
      }
      if (
        (evt.type === 'signal_released' || evt.type === 'signal_updated' || evt.type === 'chart_alert_updated') &&
        entitlement.isExpiredOrBlocked
      ) {
        return;
      }
      sendPacket(evt as unknown as Record<string, unknown>);
    });

    const heartbeat = setInterval(() => {
      res.write(`: keepalive ${new Date().toISOString()}\n\n`);
    }, 20_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // ==========================================================================
  // 2. MEMBER SIGNALS BOOTSTRAP, ACKNOWLEDGEMENT, LIVE FEED, DETAIL & PERFORMANCE
  // ==========================================================================
  router.get('/signals/bootstrap', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const entitlement = resolveMemberSignalEntitlement(userId, req.authUser!.roleSlug, req.authUser!.permissions);
    const ack = db
      .prepare(`SELECT disclaimer_version, accepted_at FROM signal_acknowledgements WHERE user_id = ? LIMIT 1`)
      .get(userId) as { disclaimer_version: string; accepted_at: string } | undefined;

    const profile = getMemberWatermarkAndProfile(userId);
    const disclaimer = getSignalsDisclaimer();
    const settings = getSignalsSettings();

    res.json({
      serverNow: new Date().toISOString(),
      entitlement,
      acknowledged: Boolean(ack) || req.authUser!.roleSlug !== 'member',
      acknowledgementAt: ack?.accepted_at || null,
      acceptedVersion: ack?.disclaimer_version || null,
      disclaimer,
      accountSizeUsd: profile.accountSizeUsd,
      watermarkText: profile.watermarkText,
      trialRules: {
        delayMinutes: settings.trialDelayMinutes,
        weeklyLimit: settings.trialWeeklyLimit,
        hideLotSizes: settings.trialHideLotSizes,
      },
    });
  });

  router.post('/signals/acknowledge', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const ctx = extractClientContext(req);
    const userId = req.authUser!.id;
    const disclaimer = getSignalsDisclaimer();

    if (req.body?.accepted !== true) {
      res.status(400).json({ error: 'Please confirm that you understand signals are educational and high risk.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO signal_acknowledgements (id, user_id, disclaimer_version, ip_address, accepted_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         disclaimer_version = excluded.disclaimer_version,
         ip_address = excluded.ip_address,
         accepted_at = excluded.accepted_at`
    ).run(uid(), userId, disclaimer.version, ctx.ip, nowIso);

    logSignalEngagement({ userId, eventType: 'signals_disclaimer_accepted', metadata: { version: disclaimer.version } });
    res.json({ ok: true, acceptedAt: nowIso, version: disclaimer.version });
  });

  router.get('/signals/feed', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roleSlug = req.authUser!.roleSlug;
    const perms = req.authUser!.permissions;
    const isPrivileged = roleSlug !== 'member' || perms.includes('signals.release') || perms.includes('signals.audit');
    const entitlement = resolveMemberSignalEntitlement(userId, roleSlug, perms);

    if (entitlement.isExpiredOrBlocked) {
      res.json({
        blocked: true,
        reason: 'Your membership or Free Trial has expired. Renew your plan to access trade signals.',
        serverNow: new Date().toISOString(),
        active: [],
        closed: [],
        entitlement,
      });
      return;
    }

    const ack = db
      .prepare(`SELECT id FROM signal_acknowledgements WHERE user_id = ? LIMIT 1`)
      .get(userId) as { id: string } | undefined;

    if (roleSlug === 'member' && !ack) {
      res.status(403).json({
        requiresAcknowledgement: true,
        error: 'Please accept the Signals Risk Acknowledgement before viewing live trade setups.',
      });
      return;
    }

    const profile = getMemberWatermarkAndProfile(userId);
    const settings = getSignalsSettings();
    const disclaimer = getSignalsDisclaimer();

    const rows = db
      .prepare(
        `SELECT * FROM signals
         WHERE deleted_at IS NULL AND status NOT IN ('draft', 'scheduled')
         ORDER BY COALESCE(released_at, created_at) DESC
         LIMIT 120`
      )
      .all() as Array<Record<string, unknown>>;

    const visibleRows = rows.filter((r) => {
      if (isPrivileged) return true;
      const plans = safeJsonParse<string[]>(r.target_plans, ['free_trial', 'standard', 'premium']);
      if (areSubscriptionsEnforced() && entitlement.planSlug && !plans.includes(entitlement.planSlug)) return false;
      const group = String(r.target_custom_group || 'all');
      if (group === 'large_accounts' && profile.accountSizeUsd < 1000) return false;
      if (group === 'micro_accounts' && profile.accountSizeUsd > 500) return false;
      return true;
    });

    // Enforce Free Trial weekly signal cap on active/recent signals (without crashing)
    let limitedRows = visibleRows;
    let weeklyLimitReached = false;
    if (entitlement.isTrial && !isPrivileged && settings.trialWeeklyLimit > 0) {
      const oneWeekAgo = Date.now() - 7 * 86_400_000;
      let weekCount = 0;
      limitedRows = visibleRows.filter((r) => {
        const rel = r.released_at ? new Date(String(r.released_at)).getTime() : 0;
        if (rel >= oneWeekAgo) {
          weekCount += 1;
          if (weekCount > settings.trialWeeklyLimit) {
            weeklyLimitReached = true;
            return false;
          }
        }
        return true;
      });
    }

    const formatted = limitedRows.map((row) =>
      buildFormattedSignal({
        row,
        viewerAccountSizeUsd: profile.accountSizeUsd,
        isTrial: entitlement.isTrial,
        isPrivilegedStaff: isPrivileged,
        trialSettings: settings,
        disclaimerWarning: disclaimer.riskWarning,
      })
    );

    const activeStatuses = new Set(['active', 'partially_closed']);
    res.json({
      blocked: false,
      serverNow: new Date().toISOString(),
      watermarkText: profile.watermarkText,
      accountSizeUsd: profile.accountSizeUsd,
      entitlement,
      weeklyLimitReached,
      trialWeeklyLimit: settings.trialWeeklyLimit,
      active: formatted.filter((s) => activeStatuses.has(s.status)),
      closed: formatted.filter((s) => !activeStatuses.has(s.status)),
    });
  });

  router.get('/signals/performance', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const entitlement = resolveMemberSignalEntitlement(userId, req.authUser!.roleSlug, req.authUser!.permissions);

    if (entitlement.isExpiredOrBlocked) {
      res.status(403).json({ error: 'Active membership required to inspect track record performance.' });
      return;
    }

    const pairFilter = sanitizeText(req.query.pair, 24).toUpperCase();
    const fromDate = sanitizeText(req.query.from, 20);
    const toDate = sanitizeText(req.query.to, 20);

    const closedStatuses = `('tp_hit', 'sl_hit', 'closed_manually', 'cancelled', 'expired')`;
    const conditions = [`deleted_at IS NULL`, `status IN ${closedStatuses}`];
    const params: string[] = [];

    if (pairFilter && pairFilter !== 'ALL') {
      conditions.push(`UPPER(pair) = ?`);
      params.push(pairFilter);
    }
    if (fromDate) {
      conditions.push(`date(COALESCE(closed_at, released_at, created_at)) >= date(?)`);
      params.push(fromDate);
    }
    if (toDate) {
      conditions.push(`date(COALESCE(closed_at, released_at, created_at)) <= date(?)`);
      params.push(toDate);
    }

    const rows = db
      .prepare(
        `SELECT id, pair, direction, order_type, entry_price, stop_loss, tp1, status,
                outcome_pips, outcome_r_multiple, outcome_result, released_at, closed_at, timeframe
         FROM signals
         WHERE ${conditions.join(' AND ')}
         ORDER BY COALESCE(closed_at, released_at, created_at) DESC
         LIMIT 250`
      )
      .all(...params) as Array<Record<string, unknown>>;

    let wins = 0;
    let losses = 0;
    let breakevens = 0;
    let totalPips = 0;
    let totalRR = 0;
    let rrCount = 0;

    for (const r of rows) {
      if (r.outcome_result === 'win') wins += 1;
      else if (r.outcome_result === 'loss') losses += 1;
      else if (r.outcome_result === 'breakeven') breakevens += 1;

      if (r.outcome_pips !== null && r.outcome_pips !== undefined) {
        totalPips += Number(r.outcome_pips);
      }
      if (r.outcome_r_multiple !== null && r.outcome_r_multiple !== undefined) {
        totalRR += Number(r.outcome_r_multiple);
        rrCount += 1;
      }
    }

    const decided = wins + losses;
    const winRatePercent = decided > 0 ? Math.round((wins / decided) * 1000) / 10 : 0;
    const avgRMultiple = rrCount > 0 ? Math.round((totalRR / rrCount) * 100) / 100 : 0;

    const pairsRows = db
      .prepare(`SELECT DISTINCT pair FROM signals WHERE deleted_at IS NULL ORDER BY pair ASC`)
      .all() as Array<{ pair: string }>;

    res.json({
      serverNow: new Date().toISOString(),
      disclaimer: getSignalsDisclaimer().riskWarning,
      pairs: pairsRows.map((p) => p.pair),
      summary: {
        totalClosed: rows.length,
        wins,
        losses,
        breakevens,
        winRatePercent,
        totalPips: Math.round(totalPips * 10) / 10,
        avgRMultiple,
      },
      history: rows.map((r) => ({
        id: String(r.id),
        pair: String(r.pair),
        direction: String(r.direction),
        orderType: String(r.order_type),
        entryPrice: String(r.entry_price),
        stopLoss: String(r.stop_loss),
        tp1: String(r.tp1),
        timeframe: String(r.timeframe || 'H1'),
        status: String(r.status),
        outcomePips: r.outcome_pips !== null && r.outcome_pips !== undefined ? Number(r.outcome_pips) : null,
        outcomeRMultiple:
          r.outcome_r_multiple !== null && r.outcome_r_multiple !== undefined ? Number(r.outcome_r_multiple) : null,
        outcomeResult: r.outcome_result ? String(r.outcome_result) : null,
        releasedAt: r.released_at ? String(r.released_at) : null,
        closedAt: r.closed_at ? String(r.closed_at) : null,
      })),
    });
  });

  // ==========================================================================
  // 3. "GET ON THE CHARTS" ALERTS & "I'M READY" CONFIRMATIONS (Before :id routes)
  // ==========================================================================
  router.get('/signals/chart-alerts/active', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const entitlement = resolveMemberSignalEntitlement(userId, req.authUser!.roleSlug, req.authUser!.permissions);
    if (entitlement.isExpiredOrBlocked) {
      res.json({ alert: null, serverNow: new Date().toISOString() });
      return;
    }

    const alerts = db
      .prepare(
        `SELECT * FROM chart_alerts
         WHERE status IN ('active', 'cancelled')
         ORDER BY created_at DESC
         LIMIT 5`
      )
      .all() as Array<Record<string, unknown>>;

    const recentActive = alerts.find((a) => {
      if (req.authUser!.roleSlug === 'member' && entitlement.planSlug) {
        const plans = safeJsonParse<string[]>(a.target_plans, ['free_trial', 'standard', 'premium']);
        if (!plans.includes(entitlement.planSlug)) return false;
      }
      // Show active alerts or cancellations made in the last 10 minutes
      if (a.status === 'cancelled' && a.cancelled_at) {
        return Date.now() - new Date(String(a.cancelled_at)).getTime() <= 10 * 60_000;
      }
      return a.status === 'active';
    });

    if (!recentActive) {
      res.json({ alert: null, serverNow: new Date().toISOString() });
      return;
    }

    const confRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM chart_alert_confirmations WHERE chart_alert_id = ?`)
      .get(String(recentActive.id)) as { cnt: number };
    const myConf = db
      .prepare(`SELECT confirmed_at FROM chart_alert_confirmations WHERE chart_alert_id = ? AND user_id = ? LIMIT 1`)
      .get(String(recentActive.id), userId) as { confirmed_at: string } | undefined;

    res.json({
      serverNow: new Date().toISOString(),
      alert: {
        id: String(recentActive.id),
        message: String(recentActive.message),
        pair: String(recentActive.pair || ''),
        scheduledFor: String(recentActive.scheduled_for),
        timezone: String(recentActive.timezone || 'Africa/Lusaka'),
        fireMode: String(recentActive.fire_mode),
        status: String(recentActive.status),
        cancelReason: recentActive.cancel_reason ? String(recentActive.cancel_reason) : null,
        readyCount: Number(confRow?.cnt || 0),
        confirmedByMe: Boolean(myConf),
        confirmedAt: myConf?.confirmed_at || null,
        createdAt: String(recentActive.created_at),
      },
    });
  });

  router.post('/signals/chart-alerts/:id/ready', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const alertId = String(req.params.id);
    const entitlement = resolveMemberSignalEntitlement(userId, req.authUser!.roleSlug, req.authUser!.permissions);
    if (entitlement.isExpiredOrBlocked) {
      res.status(403).json({ error: 'Active membership required.' });
      return;
    }

    const alert = db
      .prepare(`SELECT id, status FROM chart_alerts WHERE id = ? LIMIT 1`)
      .get(alertId) as { id: string; status: string } | undefined;
    if (!alert || alert.status !== 'active') {
      res.status(404).json({ error: 'This chart alert is no longer active.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO chart_alert_confirmations (id, chart_alert_id, user_id, confirmed_at)
       VALUES (?, ?, ?, ?)`
    ).run(uid(), alertId, userId, nowIso);

    const confRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM chart_alert_confirmations WHERE chart_alert_id = ?`)
      .get(alertId) as { cnt: number };

    logSignalEngagement({ userId, chartAlertId: alertId, eventType: 'chart_alert_ready' });
    broadcastRealtimeEvent({
      type: 'chart_alert_updated',
      payload: { chartAlertId: alertId, readyCount: Number(confRow?.cnt || 0) },
    });

    res.json({ ok: true, confirmedAt: nowIso, readyCount: Number(confRow?.cnt || 0) });
  });

  // ==========================================================================
  // 4. NOTIFICATIONS CENTER, PREFERENCES & MULTI-DEVICE WEB PUSH
  // ==========================================================================
  router.get('/notifications', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const rows = db
      .prepare(
        `SELECT id, category, title, body, deep_link_tab, deep_link_id, is_critical, is_read, read_at, metadata, created_at
         FROM notifications
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 80`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const unreadRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND is_read = 0`)
      .get(userId) as { cnt: number };

    const devices = db
      .prepare(
        `SELECT id, device_label, platform, is_active, fail_count, last_success_at, last_error, created_at
         FROM push_subscriptions
         WHERE user_id = ?
         ORDER BY created_at DESC`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const prefs = getUserNotificationPreferences(userId);
    const settings = getSignalsSettings();
    const vapid = getVapidStatus(settings.vapidSubject);

    res.json({
      serverNow: new Date().toISOString(),
      unreadCount: Number(unreadRow?.cnt || 0),
      notifications: rows.map((r) => ({
        id: String(r.id),
        category: String(r.category),
        title: String(r.title),
        body: String(r.body),
        deepLinkTab: String(r.deep_link_tab || 'signals'),
        deepLinkId: r.deep_link_id ? String(r.deep_link_id) : null,
        isCritical: Boolean(r.is_critical),
        isRead: Boolean(r.is_read),
        readAt: r.read_at ? String(r.read_at) : null,
        metadata: safeJsonParse<Record<string, unknown>>(r.metadata, {}),
        createdAt: String(r.created_at),
      })),
      preferences: prefs,
      devices: devices.map((d) => ({
        id: String(d.id),
        deviceLabel: String(d.device_label),
        platform: String(d.platform),
        isActive: Boolean(d.is_active),
        failCount: Number(d.fail_count || 0),
        lastSuccessAt: d.last_success_at ? String(d.last_success_at) : null,
        lastError: d.last_error ? String(d.last_error) : null,
        createdAt: String(d.created_at),
      })),
      vapid: {
        configured: vapid.configured,
        publicKey: vapid.publicKey,
      },
      testModeDeveloperOnly: settings.testModeDeveloperOnly,
    });
  });

  router.post('/notifications/read-all', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE user_id = ? AND is_read = 0`).run(
      nowIso,
      req.authUser!.id
    );
    res.json({ ok: true });
  });

  router.post('/notifications/:id/open', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const notifId = String(req.params.id);
    const userId = req.authUser!.id;
    const nowIso = new Date().toISOString();

    db.prepare(`UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?`).run(
      nowIso,
      notifId,
      userId
    );
    db.prepare(
      `UPDATE notification_deliveries
       SET status = 'opened', opened_at = COALESCE(opened_at, ?), updated_at = ?
       WHERE notification_id = ? AND user_id = ?`
    ).run(nowIso, nowIso, notifId, userId);

    logSignalEngagement({ userId, eventType: 'notification_opened', metadata: { notificationId: notifId } });
    res.json({ ok: true });
  });

  router.put('/notifications/preferences', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const body = req.body || {};
    const timeRegex = /^\d{2}:\d{2}$/;
    const quietStart = typeof body.quietHoursStart === 'string' && timeRegex.test(body.quietHoursStart) ? body.quietHoursStart : '22:00';
    const quietEnd = typeof body.quietHoursEnd === 'string' && timeRegex.test(body.quietHoursEnd) ? body.quietHoursEnd : '06:00';

    db.prepare(
      `INSERT INTO notification_preferences (
         user_id, signals_enabled, signal_updates_enabled, chart_alerts_enabled,
         lessons_enabled, announcements_enabled, billing_enabled, sound_enabled,
         quiet_hours_enabled, quiet_hours_start, quiet_hours_end,
         bypass_quiet_for_signals, bypass_quiet_for_alerts, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         signals_enabled = excluded.signals_enabled,
         signal_updates_enabled = excluded.signal_updates_enabled,
         chart_alerts_enabled = excluded.chart_alerts_enabled,
         lessons_enabled = excluded.lessons_enabled,
         announcements_enabled = excluded.announcements_enabled,
         billing_enabled = excluded.billing_enabled,
         sound_enabled = excluded.sound_enabled,
         quiet_hours_enabled = excluded.quiet_hours_enabled,
         quiet_hours_start = excluded.quiet_hours_start,
         quiet_hours_end = excluded.quiet_hours_end,
         bypass_quiet_for_signals = excluded.bypass_quiet_for_signals,
         bypass_quiet_for_alerts = excluded.bypass_quiet_for_alerts,
         updated_at = datetime('now')`
    ).run(
      userId,
      body.signalsEnabled !== false ? 1 : 0,
      body.signalUpdatesEnabled !== false ? 1 : 0,
      body.chartAlertsEnabled !== false ? 1 : 0,
      body.lessonsEnabled !== false ? 1 : 0,
      body.announcementsEnabled !== false ? 1 : 0,
      body.billingEnabled !== false ? 1 : 0,
      body.soundEnabled !== false ? 1 : 0,
      body.quietHoursEnabled ? 1 : 0,
      quietStart,
      quietEnd,
      body.bypassQuietForSignals !== false ? 1 : 0,
      body.bypassQuietForAlerts !== false ? 1 : 0
    );

    res.json({ preferences: getUserNotificationPreferences(userId) });
  });

  router.post('/notifications/push-subscribe', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const sub = req.body?.subscription || {};
    const endpoint = sanitizeText(sub.endpoint, 1000);
    const p256dh = sanitizeText(sub?.keys?.p256dh, 500);
    const auth = sanitizeText(sub?.keys?.auth, 500);
    const deviceLabel = sanitizeText(req.body?.deviceLabel, 80) || 'Browser Device';
    const platform = ['web', 'android', 'ios', 'desktop'].includes(req.body?.platform) ? String(req.body.platform) : 'web';
    const ua = sanitizeText(req.headers['user-agent'], 250);

    if (!endpoint || !/^https:\/\//i.test(endpoint) || !p256dh || !auth) {
      res.status(400).json({ error: 'Valid HTTPS Web Push subscription endpoint and keys are required.' });
      return;
    }

    const id = uid();
    db.prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, device_label, platform, user_agent, is_active, fail_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, datetime('now'))
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         device_label = excluded.device_label,
         platform = excluded.platform,
         user_agent = excluded.user_agent,
         is_active = 1,
         fail_count = 0,
         last_error = NULL,
         updated_at = datetime('now')`
    ).run(id, userId, endpoint, p256dh, auth, deviceLabel, platform, ua);

    logActivity(userId, 'push_device_registered', 'notifications', { deviceLabel, platform });
    res.status(201).json({ ok: true });
  });

  router.delete('/notifications/devices/:id', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    db.prepare(`DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?`).run(
      String(req.params.id),
      req.authUser!.id
    );
    res.json({ ok: true });
  });

  router.post('/notifications/test-self', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const outcome = enqueueNotificationsForUsers({
      userIds: [userId],
      category: 'announcements',
      title: 'XVII Trading Hub Notification Test',
      body: 'In-app & Web Push delivery pipeline check completed successfully.',
      deepLinkTab: 'signals',
      isCritical: false,
      createdBy: userId,
    });
    res.json({ ok: true, ...outcome });
  });

  // ==========================================================================
  // 5. ADMIN / STAFF RELEASE DESK (signals.release)
  // ==========================================================================
  router.get(
    '/signals/admin/overview',
    requireAuth,
    requireAnyPermission(['signals.release', 'signals.audit']),
    (_req: AuthedSignalsRequest, res: Response) => {
      const settings = getSignalsSettings();
      const pairs = db
        .prepare(`SELECT id, symbol, category, pip_decimal_places, is_active FROM signal_pairs ORDER BY sort_order ASC, symbol ASC`)
        .all() as Array<Record<string, unknown>>;
      const templates = db
        .prepare(`SELECT * FROM signal_templates ORDER BY created_at DESC`)
        .all() as Array<Record<string, unknown>>;

      const signalsRows = db
        .prepare(`SELECT * FROM signals WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 120`)
        .all() as Array<Record<string, unknown>>;

      const alertsRows = db
        .prepare(
          `SELECT ca.*,
                  (SELECT COUNT(*) FROM chart_alert_confirmations c WHERE c.chart_alert_id = ca.id) as ready_count
           FROM chart_alerts ca
           ORDER BY ca.created_at DESC LIMIT 30`
        )
        .all() as Array<Record<string, unknown>>;

      const disclaimer = getSignalsDisclaimer();
      const audienceStats = resolveAudienceUserIds({
        targetPlans: ['free_trial', 'standard', 'premium'],
      });

      const formattedSignals = signalsRows.map((row) =>
        buildFormattedSignal({
          row,
          viewerAccountSizeUsd: 500,
          isTrial: false,
          isPrivilegedStaff: true,
          trialSettings: settings,
          disclaimerWarning: disclaimer.riskWarning,
        })
      );

      res.json({
        serverNow: new Date().toISOString(),
        testModeDeveloperOnly: settings.testModeDeveloperOnly,
        cancelWindowSeconds: settings.cancelWindowSeconds,
        audienceStats,
        pairs: pairs.map((p) => ({
          id: String(p.id),
          symbol: String(p.symbol),
          category: String(p.category),
          pipDecimalPlaces: Number(p.pip_decimal_places),
          isActive: Boolean(p.is_active),
        })),
        templates: templates.map((t) => ({
          id: String(t.id),
          name: String(t.name),
          pair: String(t.pair),
          direction: String(t.direction),
          orderType: String(t.order_type),
          timeframe: String(t.timeframe),
          riskPercent: Number(t.risk_percent),
          analysisNotes: String(t.analysis_notes || ''),
          lotBands: safeJsonParse<Record<string, number>>(t.lot_bands, { '100': 0.01, '500': 0.05, '1000': 0.1, '5000': 0.5 }),
        })),
        signals: formattedSignals,
        chartAlerts: alertsRows.map((a) => ({
          id: String(a.id),
          message: String(a.message),
          pair: String(a.pair || ''),
          scheduledFor: String(a.scheduled_for),
          timezone: String(a.timezone || 'Africa/Lusaka'),
          fireMode: String(a.fire_mode),
          targetPlans: safeJsonParse<string[]>(a.target_plans, ['free_trial', 'standard', 'premium']),
          status: String(a.status),
          readyCount: Number(a.ready_count || 0),
          cancelReason: a.cancel_reason ? String(a.cancel_reason) : null,
          createdAt: String(a.created_at),
        })),
      });
    }
  );

  router.post(
    '/signals/admin/pairs',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const symbol = sanitizeText(req.body?.symbol, 24).toUpperCase();
      const category = ['forex', 'metals', 'indices', 'crypto'].includes(req.body?.category)
        ? String(req.body.category)
        : 'forex';
      const pipDecimalPlaces = Math.min(5, Math.max(0, Math.round(Number(req.body?.pipDecimalPlaces ?? 4))));
      if (!symbol) {
        res.status(400).json({ error: 'Currency pair or instrument symbol is required.' });
        return;
      }
      const id = uid();
      db.prepare(
        `INSERT INTO signal_pairs (id, symbol, category, pip_decimal_places, sort_order)
         VALUES (?, ?, ?, ?, 99)
         ON CONFLICT(symbol) DO UPDATE SET category = excluded.category, pip_decimal_places = excluded.pip_decimal_places, is_active = 1`
      ).run(id, symbol, category, pipDecimalPlaces);
      res.status(201).json({ id, symbol });
    }
  );

  router.delete(
    '/signals/admin/pairs/:id',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      db.prepare(`DELETE FROM signal_pairs WHERE id = ?`).run(String(req.params.id));
      res.json({ ok: true });
    }
  );

  router.post(
    '/signals/admin/templates',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const name = sanitizeText(req.body?.name, 80);
      const pair = sanitizeText(req.body?.pair, 24).toUpperCase();
      const direction = req.body?.direction === 'SELL' ? 'SELL' : 'BUY';
      const orderType = ['market', 'limit', 'stop'].includes(req.body?.orderType) ? String(req.body.orderType) : 'market';
      const timeframe = sanitizeText(req.body?.timeframe || 'H1', 16);
      const riskPercent = Math.max(0.1, Math.min(25, Number(req.body?.riskPercent ?? 1)));
      const analysisNotes = sanitizeText(req.body?.analysisNotes, 1000);
      const lotBands = req.body?.lotBands && typeof req.body.lotBands === 'object' ? req.body.lotBands : { '100': 0.01, '500': 0.05, '1000': 0.1, '5000': 0.5 };

      if (!name || !pair) {
        res.status(400).json({ error: 'Template name and pair are required.' });
        return;
      }

      const id = uid();
      db.prepare(
        `INSERT INTO signal_templates (id, name, pair, direction, order_type, timeframe, risk_percent, analysis_notes, lot_bands, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET
           pair = excluded.pair, direction = excluded.direction, order_type = excluded.order_type,
           timeframe = excluded.timeframe, risk_percent = excluded.risk_percent,
           analysis_notes = excluded.analysis_notes, lot_bands = excluded.lot_bands, updated_at = datetime('now')`
      ).run(id, name, pair, direction, orderType, timeframe, riskPercent, analysisNotes, JSON.stringify(lotBands), req.authUser!.id);
      res.status(201).json({ id, name });
    }
  );

  router.post(
    '/signals/admin/signals',
    requireAuth,
    requirePermission('signals.release'),
    checkIdempotency,
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const b = req.body || {};
      const pair = sanitizeText(b.pair, 24).toUpperCase();
      const direction = b.direction === 'SELL' ? 'SELL' : b.direction === 'BUY' ? 'BUY' : null;
      const orderType = ['market', 'limit', 'stop'].includes(b.orderType) ? String(b.orderType) : 'market';
      const entryPrice = sanitizeText(b.entryPrice, 40);
      const entryZone = sanitizeText(b.entryZone, 60);
      const stopLoss = sanitizeText(b.stopLoss, 40);
      const tp1 = sanitizeText(b.tp1, 40);
      const tp2 = sanitizeText(b.tp2, 40) || null;
      const tp3 = sanitizeText(b.tp3, 40) || null;
      const riskPercent = Math.max(0.1, Math.min(25, Number(b.riskPercent ?? 1)));
      const timeframe = sanitizeText(b.timeframe || 'H1', 16) || 'H1';
      const analysisNotes = sanitizeText(b.analysisNotes, 1200);
      const chartImageUrl = sanitizeText(b.chartImageUrl, 80000);
      const expiryAt = b.expiryAt ? sanitizeText(b.expiryAt, 40) : null;
      const targetPlans = Array.isArray(b.targetPlans) && b.targetPlans.length > 0
        ? b.targetPlans.map((p: unknown) => sanitizeText(p, 30)).filter(Boolean)
        : ['free_trial', 'standard', 'premium'];
      const targetCustomGroup = ['all', 'large_accounts', 'micro_accounts'].includes(b.targetCustomGroup)
        ? String(b.targetCustomGroup)
        : 'all';
      const saveAsStatus = b.scheduledAt ? 'scheduled' : 'draft';
      const scheduledAt = b.scheduledAt ? new Date(String(b.scheduledAt)).toISOString() : null;

      if (!pair || !direction || !entryPrice || !stopLoss || !tp1) {
        res.status(400).json({ error: 'Pair, direction, entry price, stop loss, and TP1 are required.' });
        return;
      }
      if (!isSafeChartImageUrl(chartImageUrl)) {
        res.status(400).json({ error: 'Chart screenshot URL must be an HTTPS URL, local path, or PNG/JPEG/WebP image.' });
        return;
      }

      const sigId = uid();
      db.prepare(
        `INSERT INTO signals (
           id, pair, direction, order_type, entry_price, entry_zone, stop_loss, tp1, tp2, tp3,
           risk_percent, timeframe, analysis_notes, chart_image_url, expiry_at,
           target_plans, target_custom_group, status, scheduled_at, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        sigId,
        pair,
        direction,
        orderType,
        entryPrice,
        entryZone,
        stopLoss,
        tp1,
        tp2,
        tp3,
        riskPercent,
        timeframe,
        analysisNotes,
        chartImageUrl,
        expiryAt,
        JSON.stringify(targetPlans),
        targetCustomGroup,
        saveAsStatus,
        scheduledAt,
        req.authUser!.id
      );

      const lotBandsInput = b.lotSizeBands && typeof b.lotSizeBands === 'object' ? b.lotSizeBands : { '100': 0.01, '500': 0.05, '1000': 0.1, '5000': 0.5 };
      const insertBand = db.prepare(
        `INSERT INTO signal_lot_size_bands (id, signal_id, account_size_usd, suggested_lots) VALUES (?, ?, ?, ?)`
      );
      for (const [sizeKey, lotVal] of Object.entries(lotBandsInput as Record<string, unknown>)) {
        const usd = Math.max(50, Math.round(Number(sizeKey)));
        const lots = Math.max(0.01, Math.round(Number(lotVal) * 100) / 100);
        if (Number.isFinite(usd) && Number.isFinite(lots)) {
          insertBand.run(uid(), sigId, usd, lots);
        }
      }

      db.prepare(
        `INSERT INTO role_permission_audit_log (id, actor_user_id, action, new_state, reason, ip_address)
         VALUES (?, ?, 'signal_created', ?, ?, ?)`
      ).run(
        uid(),
        req.authUser!.id,
        JSON.stringify({ signalId: sigId, pair, direction, status: saveAsStatus }),
        `Created ${saveAsStatus} signal for ${pair}`,
        ctx.ip
      );

      res.status(201).json({ id: sigId, status: saveAsStatus });
    }
  );

  // Trust & Integrity Rule: ONLY draft or scheduled signals may be edited cleanly; released signals are immutable
  router.put(
    '/signals/admin/signals/:id',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const sigId = String(req.params.id);
      const existing = db.prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(sigId) as
        | Record<string, unknown>
        | undefined;

      if (!existing) {
        res.status(404).json({ error: 'Signal not found.' });
        return;
      }
      if (existing.status !== 'draft' && existing.status !== 'scheduled') {
        recordAttackAndMaybeBlock({
          ipAddress: ctx.ip,
          deviceFingerprint: ctx.deviceFingerprint,
          userAgent: ctx.userAgent,
          endpoint: req.originalUrl,
          method: req.method,
          ruleTriggered: 'signal_silent_edit_blocked',
          severity: 'medium',
          payloadSummary: { actorId: req.authUser!.id, signalId: sigId, status: existing.status },
          alertTitle: `Blocked attempt to silently edit released signal ${String(existing.pair)}`,
        });
        res.status(403).json({
          error: 'Released signals can never be silently edited. Post a visible Signal Update instead so member history stays trustworthy.',
        });
        return;
      }

      const b = req.body || {};
      const pair = sanitizeText(b.pair ?? existing.pair, 24).toUpperCase();
      const direction = b.direction === 'SELL' ? 'SELL' : b.direction === 'BUY' ? 'BUY' : String(existing.direction);
      const orderType = ['market', 'limit', 'stop'].includes(b.orderType) ? String(b.orderType) : String(existing.order_type);
      const entryPrice = sanitizeText(b.entryPrice ?? existing.entry_price, 40);
      const entryZone = sanitizeText(b.entryZone ?? existing.entry_zone, 60);
      const stopLoss = sanitizeText(b.stopLoss ?? existing.stop_loss, 40);
      const tp1 = sanitizeText(b.tp1 ?? existing.tp1, 40);
      const tp2 = b.tp2 !== undefined ? sanitizeText(b.tp2, 40) || null : existing.tp2;
      const tp3 = b.tp3 !== undefined ? sanitizeText(b.tp3, 40) || null : existing.tp3;
      const riskPercent = Math.max(0.1, Math.min(25, Number(b.riskPercent ?? existing.risk_percent)));
      const timeframe = sanitizeText(b.timeframe ?? existing.timeframe, 16);
      const analysisNotes = sanitizeText(b.analysisNotes ?? existing.analysis_notes, 1200);
      const scheduledAt = b.scheduledAt ? new Date(String(b.scheduledAt)).toISOString() : null;
      const status = scheduledAt ? 'scheduled' : 'draft';
      const targetPlans = Array.isArray(b.targetPlans)
        ? b.targetPlans
        : safeJsonParse<string[]>(existing.target_plans, ['free_trial', 'standard', 'premium']);

      db.prepare(
        `UPDATE signals
         SET pair = ?, direction = ?, order_type = ?, entry_price = ?, entry_zone = ?, stop_loss = ?,
             tp1 = ?, tp2 = ?, tp3 = ?, risk_percent = ?, timeframe = ?, analysis_notes = ?,
             target_plans = ?, scheduled_at = ?, status = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        pair,
        direction,
        orderType,
        entryPrice,
        entryZone,
        stopLoss,
        tp1,
        tp2 ? String(tp2) : null,
        tp3 ? String(tp3) : null,
        riskPercent,
        timeframe,
        analysisNotes,
        JSON.stringify(targetPlans),
        scheduledAt,
        status,
        sigId
      );

      if (b.lotSizeBands && typeof b.lotSizeBands === 'object') {
        db.prepare(`DELETE FROM signal_lot_size_bands WHERE signal_id = ?`).run(sigId);
        const ins = db.prepare(
          `INSERT INTO signal_lot_size_bands (id, signal_id, account_size_usd, suggested_lots) VALUES (?, ?, ?, ?)`
        );
        for (const [k, v] of Object.entries(b.lotSizeBands as Record<string, unknown>)) {
          ins.run(uid(), sigId, Math.max(50, Math.round(Number(k))), Math.max(0.01, Math.round(Number(v) * 100) / 100));
        }
      }

      res.json({ ok: true, status });
    }
  );

  router.post(
    '/signals/admin/signals/:id/release-preview',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const sig = db.prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(String(req.params.id)) as
        | Record<string, unknown>
        | undefined;
      if (!sig) {
        res.status(404).json({ error: 'Signal not found.' });
        return;
      }

      const plans = safeJsonParse<string[]>(sig.target_plans, ['free_trial', 'standard', 'premium']);
      const aud = resolveAudienceUserIds({
        targetPlans: plans,
        targetCustomGroup: String(sig.target_custom_group || 'all'),
      });
      const settings = getSignalsSettings();

      res.json({
        signalId: String(sig.id),
        recipientCount: aud.userIds.length,
        testModeActive: aud.testModeActive,
        breakdown: aud.breakdown,
        cancelWindowSeconds: settings.cancelWindowSeconds,
      });
    }
  );

  router.post(
    '/signals/admin/signals/:id/release',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const idemKey = sanitizeText(req.header('x-idempotency-key') || req.body?.idempotencyKey, 120) || `rel-${req.params.id}-${uid()}`;
      try {
        const result = releaseSignalById({
          signalId: String(req.params.id),
          actorUserId: req.authUser!.id,
          idempotencyKey: idemKey,
          ipAddress: ctx.ip,
        });
        res.json({
          ok: true,
          alreadyReleased: result.alreadyReleased,
          recipientCount: result.recipientCount,
          testModeActive: result.testModeActive,
          cancelWindowEndsAt: result.cancelWindowEndsAt,
          serverNow: result.serverNow,
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to release signal.' });
      }
    }
  );

  router.post(
    '/signals/admin/signals/:id/cancel-window',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const sigId = String(req.params.id);
      const sig = db.prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(sigId) as
        | Record<string, unknown>
        | undefined;

      if (!sig) {
        res.status(404).json({ error: 'Signal not found.' });
        return;
      }
      if (!sig.cancel_window_ends_at || new Date(String(sig.cancel_window_ends_at)).getTime() < Date.now()) {
        res.status(409).json({
          error: 'The 10-second cancel window has ended and notifications have queued. Post a visible Cancel update instead.',
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const reason = sanitizeText(req.body?.reason, 300) || 'Cancelled within 10-second verification window.';
      db.prepare(
        `UPDATE signals SET status = 'cancelled', fanout_dispatched = 1, closed_at = ?, updated_at = ? WHERE id = ?`
      ).run(nowIso, nowIso, sigId);

      db.prepare(
        `INSERT INTO signal_updates (id, signal_id, update_type, message, created_by)
         VALUES (?, ?, 'cancel', ?, ?)`
      ).run(uid(), sigId, reason, req.authUser!.id);

      db.prepare(
        `INSERT INTO role_permission_audit_log (id, actor_user_id, action, new_state, reason, ip_address)
         VALUES (?, ?, 'signal_cancelled_in_window', ?, ?, ?)`
      ).run(uid(), req.authUser!.id, JSON.stringify({ signalId: sigId }), reason, ctx.ip);

      broadcastRealtimeEvent({
        type: 'signal_updated',
        payload: { signalId: sigId, status: 'cancelled' },
      });

      res.json({ ok: true, status: 'cancelled' });
    }
  );

  router.post(
    '/signals/admin/signals/:id/updates',
    requireAuth,
    requirePermission('signals.release'),
    checkIdempotency,
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const sigId = String(req.params.id);
      const sig = db.prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(sigId) as
        | Record<string, unknown>
        | undefined;

      if (!sig) {
        res.status(404).json({ error: 'Signal not found.' });
        return;
      }
      if (sig.status === 'draft' || sig.status === 'scheduled') {
        res.status(400).json({ error: 'Release the signal first before posting live updates.' });
        return;
      }

      const b = req.body || {};
      const updateType = ['move_sl', 'breakeven', 'partial_close', 'close_now', 'cancel'].includes(b.updateType)
        ? (String(b.updateType) as 'move_sl' | 'breakeven' | 'partial_close' | 'close_now' | 'cancel')
        : null;
      const message = sanitizeText(b.message, 500);

      if (!updateType || !message) {
        res.status(400).json({ error: 'Update type and clear member message are required.' });
        return;
      }

      const newStopLoss = b.newStopLoss ? sanitizeText(b.newStopLoss, 40) : null;
      const partialClosePercent = b.partialClosePercent ? Math.min(99, Math.max(1, Math.round(Number(b.partialClosePercent)))) : null;
      const pipsDelta = b.pipsDelta !== undefined && b.pipsDelta !== '' ? Number(b.pipsDelta) : null;

      let nextStatus = String(sig.status);
      let nextSl = String(sig.stop_loss);
      const nowIso = new Date().toISOString();
      let closedAt = sig.closed_at ? String(sig.closed_at) : null;
      let outcomePips = sig.outcome_pips !== null && sig.outcome_pips !== undefined ? Number(sig.outcome_pips) : null;
      let outcomeR =
        sig.outcome_r_multiple !== null && sig.outcome_r_multiple !== undefined ? Number(sig.outcome_r_multiple) : null;
      let outcomeResult = sig.outcome_result ? String(sig.outcome_result) : null;

      if (updateType === 'move_sl' && newStopLoss) {
        nextSl = newStopLoss;
      } else if (updateType === 'breakeven') {
        nextSl = newStopLoss || String(sig.entry_price);
      } else if (updateType === 'partial_close') {
        nextStatus = 'partially_closed';
      } else if (updateType === 'cancel') {
        nextStatus = 'cancelled';
        closedAt = nowIso;
        outcomeResult = 'breakeven';
        outcomePips = 0;
        outcomeR = 0;
      } else if (updateType === 'close_now') {
        nextStatus = ['tp_hit', 'sl_hit', 'closed_manually'].includes(b.finalStatus)
          ? String(b.finalStatus)
          : 'closed_manually';
        closedAt = nowIso;
        if (b.outcomePips !== undefined && b.outcomePips !== '') outcomePips = Number(b.outcomePips);
        if (b.outcomeRMultiple !== undefined && b.outcomeRMultiple !== '') outcomeR = Number(b.outcomeRMultiple);
        if (['win', 'loss', 'breakeven'].includes(b.outcomeResult)) {
          outcomeResult = String(b.outcomeResult);
        } else if (outcomePips !== null) {
          outcomeResult = outcomePips > 0 ? 'win' : outcomePips < 0 ? 'loss' : 'breakeven';
        }
      }

      const updateId = uid();
      db.prepare(
        `INSERT INTO signal_updates (id, signal_id, update_type, message, new_stop_loss, partial_close_percent, pips_delta, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(updateId, sigId, updateType, message, newStopLoss, partialClosePercent, pipsDelta, req.authUser!.id);

      db.prepare(
        `UPDATE signals
         SET status = ?, stop_loss = ?, outcome_pips = ?, outcome_r_multiple = ?, outcome_result = ?, closed_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextStatus, nextSl, outcomePips, outcomeR, outcomeResult, closedAt, nowIso, sigId);

      db.prepare(
        `INSERT INTO role_permission_audit_log (id, actor_user_id, action, previous_state, new_state, reason, ip_address)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        uid(),
        req.authUser!.id,
        `signal_update_${updateType}`,
        JSON.stringify({ status: sig.status, stopLoss: sig.stop_loss }),
        JSON.stringify({ status: nextStatus, stopLoss: nextSl, outcomePips, outcomeResult }),
        message,
        ctx.ip
      );

      const plans = safeJsonParse<string[]>(sig.target_plans, ['free_trial', 'standard', 'premium']);
      const aud = resolveAudienceUserIds({
        targetPlans: plans,
        targetCustomGroup: String(sig.target_custom_group || 'all'),
      });

      const titleMap: Record<string, string> = {
        move_sl: `SL Updated: ${String(sig.pair)}`,
        breakeven: `Breakeven Secured: ${String(sig.pair)}`,
        partial_close: `Partial Close: ${String(sig.pair)}`,
        close_now: `Signal Closed: ${String(sig.pair)}`,
        cancel: `Signal Cancelled: ${String(sig.pair)}`,
      };

      enqueueNotificationsForUsers({
        userIds: aud.userIds,
        category: 'signal_updates',
        title: titleMap[updateType] || `Signal Update: ${String(sig.pair)}`,
        body: message,
        deepLinkTab: 'signals',
        deepLinkId: sigId,
        isCritical: updateType === 'close_now' || updateType === 'cancel',
        createdBy: req.authUser!.id,
        metadata: { signalId: sigId, updateType },
      });

      broadcastRealtimeEvent({
        type: 'signal_updated',
        targetPlans: plans,
        payload: { signalId: sigId, updateType, status: nextStatus },
      });

      forwardSignalToWebhooks(`signal.${updateType}`, {
        signalId: sigId,
        pair: sig.pair,
        updateType,
        message,
        newStopLoss: nextSl,
        status: nextStatus,
        outcomePips,
        outcomeResult,
      }).catch(() => {});

      res.status(201).json({ ok: true, status: nextStatus, stopLoss: nextSl });
    }
  );

  // Soft delete only with mandatory reason logged to audit log
  router.delete(
    '/signals/admin/signals/:id',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const sigId = String(req.params.id);
      const reason = sanitizeText(req.body?.reason, 300);
      if (reason.length < 5) {
        res.status(400).json({ error: 'Provide a clear audit reason (minimum 5 characters) to soft-delete a signal.' });
        return;
      }

      const sig = db.prepare(`SELECT id, pair, status FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(sigId) as
        | { id: string; pair: string; status: string }
        | undefined;
      if (!sig) {
        res.status(404).json({ error: 'Signal not found.' });
        return;
      }

      db.prepare(
        `UPDATE signals SET deleted_at = datetime('now'), deleted_by = ?, delete_reason = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(req.authUser!.id, reason, sigId);

      db.prepare(
        `INSERT INTO role_permission_audit_log (id, actor_user_id, action, previous_state, new_state, reason, ip_address)
         VALUES (?, ?, 'signal_soft_deleted', ?, ?, ?, ?)`
      ).run(uid(), req.authUser!.id, JSON.stringify({ status: sig.status, pair: sig.pair }), JSON.stringify({ deleted: true }), reason, ctx.ip);

      broadcastRealtimeEvent({ type: 'signal_updated', payload: { signalId: sigId, deleted: true } });
      res.json({ ok: true });
    }
  );

  // ==========================================================================
  // 6. ADMIN CHART ALERTS BROADCASTER & GENERAL ANNOUNCEMENTS
  // ==========================================================================
  router.post(
    '/signals/admin/chart-alerts',
    requireAuth,
    requirePermission('signals.release'),
    checkIdempotency,
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const b = req.body || {};
      const message = sanitizeText(b.message, 400);
      const pair = sanitizeText(b.pair, 24).toUpperCase();
      const fireMode = b.fireMode === 'scheduled' ? 'scheduled' : 'now';
      const timezone = sanitizeText(b.timezone || 'Africa/Lusaka', 40) || 'Africa/Lusaka';
      const targetPlans = Array.isArray(b.targetPlans) && b.targetPlans.length > 0
        ? b.targetPlans.map((p: unknown) => sanitizeText(p, 30)).filter(Boolean)
        : ['free_trial', 'standard', 'premium'];

      if (!message) {
        res.status(400).json({ error: 'Alert message is required.' });
        return;
      }

      const now = new Date();
      let scheduledForIso = new Date(now.getTime() + 15 * 60_000).toISOString();
      if (b.scheduledFor) {
        const parsed = new Date(String(b.scheduledFor));
        if (!Number.isNaN(parsed.getTime())) {
          scheduledForIso = parsed.toISOString();
        }
      }

      const status = fireMode === 'scheduled' && new Date(scheduledForIso).getTime() > now.getTime() ? 'scheduled' : 'active';
      const firedAt = status === 'active' ? now.toISOString() : null;
      const alertId = uid();

      db.prepare(
        `INSERT INTO chart_alerts (id, message, pair, scheduled_for, timezone, fire_mode, target_plans, status, fired_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(alertId, message, pair, scheduledForIso, timezone, fireMode, JSON.stringify(targetPlans), status, firedAt, req.authUser!.id);

      db.prepare(
        `INSERT INTO role_permission_audit_log (id, actor_user_id, action, new_state, reason, ip_address)
         VALUES (?, ?, 'chart_alert_created', ?, ?, ?)`
      ).run(uid(), req.authUser!.id, JSON.stringify({ alertId, pair, status, scheduledForIso }), message, ctx.ip);

      if (status === 'active') {
        const aud = resolveAudienceUserIds({ targetPlans });
        enqueueNotificationsForUsers({
          userIds: aud.userIds,
          category: 'chart_alerts',
          title: `Get on the Charts${pair ? ` · ${pair}` : ''}`,
          body: message,
          deepLinkTab: 'signals',
          deepLinkId: alertId,
          isCritical: true,
          createdBy: req.authUser!.id,
          metadata: { chartAlertId: alertId, pair },
        });
        broadcastRealtimeEvent({
          type: 'chart_alert_updated',
          targetPlans,
          payload: { chartAlertId: alertId, status: 'active', pair },
        });
      }

      res.status(201).json({ id: alertId, status });
    }
  );

  router.put(
    '/signals/admin/chart-alerts/:id',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const alertId = String(req.params.id);
      const existing = db.prepare(`SELECT * FROM chart_alerts WHERE id = ? LIMIT 1`).get(alertId) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Chart alert not found.' });
        return;
      }
      if (existing.status !== 'scheduled') {
        res.status(409).json({ error: 'Only scheduled chart alerts can be edited before firing.' });
        return;
      }

      const message = sanitizeText(req.body?.message ?? existing.message, 400);
      const pair = sanitizeText(req.body?.pair ?? existing.pair, 24).toUpperCase();
      const scheduledFor = req.body?.scheduledFor ? new Date(String(req.body.scheduledFor)).toISOString() : String(existing.scheduled_for);

      db.prepare(
        `UPDATE chart_alerts SET message = ?, pair = ?, scheduled_for = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(message, pair, scheduledFor, alertId);
      res.json({ ok: true });
    }
  );

  router.post(
    '/signals/admin/chart-alerts/:id/cancel',
    requireAuth,
    requirePermission('signals.release'),
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const alertId = String(req.params.id);
      const existing = db.prepare(`SELECT * FROM chart_alerts WHERE id = ? LIMIT 1`).get(alertId) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Chart alert not found.' });
        return;
      }

      const reason = sanitizeText(req.body?.reason, 300) || 'Stand down — setup cancelled by trading desk.';
      const wasActive = existing.status === 'active';
      const nowIso = new Date().toISOString();

      db.prepare(
        `UPDATE chart_alerts SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ?`
      ).run(nowIso, reason, nowIso, alertId);

      db.prepare(
        `INSERT INTO role_permission_audit_log (id, actor_user_id, action, new_state, reason, ip_address)
         VALUES (?, ?, 'chart_alert_cancelled', ?, ?, ?)`
      ).run(uid(), req.authUser!.id, JSON.stringify({ alertId, wasActive }), reason, ctx.ip);

      if (wasActive) {
        const plans = safeJsonParse<string[]>(existing.target_plans, ['free_trial', 'standard', 'premium']);
        const aud = resolveAudienceUserIds({ targetPlans: plans });
        enqueueNotificationsForUsers({
          userIds: aud.userIds,
          category: 'chart_alerts',
          title: `Chart Alert Cancelled${existing.pair ? ` · ${String(existing.pair)}` : ''}`,
          body: reason,
          deepLinkTab: 'signals',
          deepLinkId: alertId,
          isCritical: false,
          createdBy: req.authUser!.id,
        });
        broadcastRealtimeEvent({
          type: 'chart_alert_updated',
          targetPlans: plans,
          payload: { chartAlertId: alertId, status: 'cancelled' },
        });
      }

      res.json({ ok: true });
    }
  );

  router.post(
    '/signals/admin/announcements',
    requireAuth,
    requirePermission('signals.release'),
    checkIdempotency,
    (req: AuthedSignalsRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const title = sanitizeText(req.body?.title, 120);
      const body = sanitizeText(req.body?.body, 600);
      const targetPlans = Array.isArray(req.body?.targetPlans) && req.body.targetPlans.length > 0
        ? req.body.targetPlans.map((p: unknown) => sanitizeText(p, 30))
        : ['free_trial', 'standard', 'premium'];

      if (!title || !body) {
        res.status(400).json({ error: 'Announcement title and message are required.' });
        return;
      }

      const aud = resolveAudienceUserIds({ targetPlans });
      const resEnqueue = enqueueNotificationsForUsers({
        userIds: aud.userIds,
        category: 'announcements',
        title,
        body,
        deepLinkTab: 'overview',
        isCritical: false,
        createdBy: req.authUser!.id,
      });

      logActivity(req.authUser!.id, 'announcement_broadcast', 'notifications', {
        title,
        recipients: resEnqueue.createdCount,
        ip: ctx.ip,
      });

      res.status(201).json({ ok: true, ...resEnqueue, testModeActive: aud.testModeActive });
    }
  );

  // ==========================================================================
  // 7. DEVELOPER QUEUE MONITOR, RETRIES, CHANNELS, WEBHOOKS & SIGNALS AUDIT
  // ==========================================================================
  router.get(
    '/signals/dev/monitor',
    requireAuth,
    requirePermission('signals.audit'),
    (_req: AuthedSignalsRequest, res: Response) => {
      const settings = getSignalsSettings();
      const vapid = getVapidStatus(settings.vapidSubject);

      const countsRows = db
        .prepare(`SELECT status, COUNT(*) as cnt FROM notification_deliveries GROUP BY status`)
        .all() as Array<{ status: string; cnt: number }>;
      const deliverySummary: Record<string, number> = { queued: 0, sent: 0, delivered: 0, opened: 0, failed: 0, skipped: 0 };
      for (const r of countsRows) {
        deliverySummary[r.status] = Number(r.cnt);
      }

      const recentDeliveries = db
        .prepare(
          `SELECT nd.id, nd.channel, nd.status, nd.attempts, nd.max_attempts, nd.provider_status_code,
                  nd.error_message, nd.sent_at, nd.opened_at, nd.created_at,
                  n.category, n.title, ua.full_name as user_name, ua.role_id
           FROM notification_deliveries nd
           JOIN notifications n ON n.id = nd.notification_id
           JOIN user_accounts ua ON ua.id = nd.user_id
           ORDER BY nd.created_at DESC
           LIMIT 100`
        )
        .all() as Array<Record<string, unknown>>;

      const channels = db
        .prepare(`SELECT code, name, is_enabled, is_implemented, cost_warning, updated_at FROM notification_channels`)
        .all() as Array<Record<string, unknown>>;

      const webhooks = db
        .prepare(`SELECT id, name, platform, target_url, is_enabled, created_at FROM signal_forwarding_webhooks ORDER BY created_at DESC`)
        .all() as Array<Record<string, unknown>>;

      const auditRows = db
        .prepare(
          `SELECT l.id, l.action, l.previous_state, l.new_state, l.reason, l.ip_address, l.created_at,
                  ua.full_name as actor_name
           FROM role_permission_audit_log l
           LEFT JOIN user_accounts ua ON ua.id = l.actor_user_id
           WHERE l.action LIKE 'signal%' OR l.action LIKE 'chart_alert%' OR l.action LIKE 'signals_%'
           ORDER BY l.created_at DESC
           LIMIT 120`
        )
        .all() as Array<Record<string, unknown>>;

      const activeSubsCount = (
        db.prepare(`SELECT COUNT(*) as cnt FROM push_subscriptions WHERE is_active = 1`).get() as { cnt: number }
      ).cnt;

      res.json({
        settings,
        vapid: {
          configured: vapid.configured,
          publicKeyPreview: vapid.publicKey ? `${vapid.publicKey.slice(0, 14)}...` : null,
          hasPrivateKey: vapid.hasPrivateKey,
          subject: vapid.subject,
        },
        activePushSubscriptions: Number(activeSubsCount || 0),
        deliverySummary,
        deliveries: recentDeliveries.map((d) => ({
          id: String(d.id),
          channel: String(d.channel),
          status: String(d.status),
          attempts: Number(d.attempts || 0),
          maxAttempts: Number(d.max_attempts || 3),
          providerStatusCode: d.provider_status_code !== null ? Number(d.provider_status_code) : null,
          errorMessage: d.error_message ? String(d.error_message) : null,
          category: String(d.category),
          title: String(d.title),
          userName: String(d.user_name),
          sentAt: d.sent_at ? String(d.sent_at) : null,
          openedAt: d.opened_at ? String(d.opened_at) : null,
          createdAt: String(d.created_at),
        })),
        channels: channels.map((c) => ({
          code: String(c.code),
          name: String(c.name),
          isEnabled: Boolean(c.is_enabled),
          isImplemented: Boolean(c.is_implemented),
          costWarning: String(c.cost_warning || ''),
          updatedAt: String(c.updated_at),
        })),
        webhooks: webhooks.map((w) => ({
          id: String(w.id),
          name: String(w.name),
          platform: String(w.platform),
          targetUrl: String(w.target_url || ''),
          isEnabled: Boolean(w.is_enabled),
          createdAt: String(w.created_at),
        })),
        auditLogs: auditRows.map((a) => ({
          id: String(a.id),
          actorName: a.actor_name ? String(a.actor_name) : 'System Scheduler',
          action: String(a.action),
          previousState: a.previous_state ? String(a.previous_state) : null,
          newState: a.new_state ? String(a.new_state) : null,
          reason: a.reason ? String(a.reason) : null,
          ipAddress: a.ip_address ? String(a.ip_address) : null,
          createdAt: String(a.created_at),
        })),
      });
    }
  );

  router.post(
    '/signals/dev/deliveries/retry-all',
    requireAuth,
    requirePermission('signals.audit'),
    async (req: AuthedSignalsRequest, res: Response) => {
      if (req.authUser!.roleSlug !== 'developer') {
        res.status(403).json({ error: 'Only the Developer can manually flush notification retries.' });
        return;
      }
      db.prepare(
        `UPDATE notification_deliveries
         SET status = 'queued', next_retry_at = NULL, attempts = 0, updated_at = datetime('now')
         WHERE status = 'failed'`
      ).run();
      const outcome = await processNotificationQueueWithRetries(100);
      res.json({ ok: true, ...outcome });
    }
  );

  router.put('/signals/dev/settings', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can update signals & trial delivery rules.' });
      return;
    }
    const ctx = extractClientContext(req);
    const b = req.body || {};
    const trialDelayMinutes = Math.max(0, Math.min(1440, Math.round(Number(b.trialDelayMinutes ?? 15))));
    const trialWeeklyLimit = Math.max(0, Math.min(500, Math.round(Number(b.trialWeeklyLimit ?? 3))));
    const trialHideLotSizes = Boolean(b.trialHideLotSizes);
    const cancelWindowSeconds = Math.max(0, Math.min(60, Math.round(Number(b.cancelWindowSeconds ?? 10))));
    const smsFallbackEnabled = Boolean(b.smsFallbackEnabled);
    const testModeDeveloperOnly = Boolean(b.testModeDeveloperOnly);
    const vapidSubject = sanitizeText(b.vapidSubject || 'mailto:ops@xviitrading.zm', 120) || 'mailto:ops@xviitrading.zm';

    db.prepare(
      `INSERT INTO signals_settings (
         key, trial_delay_minutes, trial_weekly_limit, trial_hide_lot_sizes,
         cancel_window_seconds, sms_fallback_enabled, test_mode_developer_only, vapid_subject, updated_by, updated_at
       ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         trial_delay_minutes = excluded.trial_delay_minutes,
         trial_weekly_limit = excluded.trial_weekly_limit,
         trial_hide_lot_sizes = excluded.trial_hide_lot_sizes,
         cancel_window_seconds = excluded.cancel_window_seconds,
         sms_fallback_enabled = excluded.sms_fallback_enabled,
         test_mode_developer_only = excluded.test_mode_developer_only,
         vapid_subject = excluded.vapid_subject,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(
      trialDelayMinutes,
      trialWeeklyLimit,
      trialHideLotSizes ? 1 : 0,
      cancelWindowSeconds,
      smsFallbackEnabled ? 1 : 0,
      testModeDeveloperOnly ? 1 : 0,
      vapidSubject,
      req.authUser!.id
    );

    db.prepare(
      `UPDATE notification_channels SET is_enabled = ?, updated_by = ?, updated_at = datetime('now') WHERE code = 'sms_fallback'`
    ).run(smsFallbackEnabled ? 1 : 0, req.authUser!.id);

    db.prepare(
      `INSERT INTO role_permission_audit_log (id, actor_user_id, action, new_state, reason, ip_address)
       VALUES (?, ?, 'signals_settings_updated', ?, 'Developer updated signal trial & channel rules', ?)`
    ).run(
      uid(),
      req.authUser!.id,
      JSON.stringify({ trialDelayMinutes, trialWeeklyLimit, trialHideLotSizes, smsFallbackEnabled, testModeDeveloperOnly }),
      ctx.ip
    );

    res.json({ settings: getSignalsSettings() });
  });

  router.put('/signals/dev/channels/:code', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can update notification channel settings.' });
      return;
    }
    const code = sanitizeText(req.params.code, 30);
    const isEnabled = Boolean(req.body?.isEnabled);
    db.prepare(`UPDATE notification_channels SET is_enabled = ?, updated_by = ?, updated_at = datetime('now') WHERE code = ?`).run(
      isEnabled ? 1 : 0,
      req.authUser!.id,
      code
    );
    if (code === 'sms_fallback') {
      db.prepare(`UPDATE signals_settings SET sms_fallback_enabled = ?, updated_at = datetime('now') WHERE key = 'default'`).run(
        isEnabled ? 1 : 0
      );
    }
    res.json({ ok: true });
  });

  router.post('/signals/dev/webhooks', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can configure signal forwarding webhooks.' });
      return;
    }
    const name = sanitizeText(req.body?.name, 80);
    const platform = ['telegram', 'whatsapp', 'discord', 'custom_webhook'].includes(req.body?.platform)
      ? String(req.body.platform)
      : 'custom_webhook';
    const targetUrl = sanitizeText(req.body?.targetUrl, 300);
    const isEnabled = Boolean(req.body?.isEnabled);
    if (!name) {
      res.status(400).json({ error: 'Webhook label is required.' });
      return;
    }
    if (targetUrl && !/^https:\/\//i.test(targetUrl)) {
      res.status(400).json({ error: 'Webhook forwarding target URL must use HTTPS.' });
      return;
    }
    const id = uid();
    db.prepare(
      `INSERT INTO signal_forwarding_webhooks (id, name, platform, target_url, is_enabled, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, name, platform, targetUrl, isEnabled ? 1 : 0, req.authUser!.id);
    res.status(201).json({ id });
  });

  router.delete('/signals/dev/webhooks/:id', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can remove forwarding webhooks.' });
      return;
    }
    db.prepare(`DELETE FROM signal_forwarding_webhooks WHERE id = ?`).run(String(req.params.id));
    res.json({ ok: true });
  });

  // ==========================================================================
  // 8. PARAMETERIZED SINGLE SIGNAL DETAIL (Kept after specific routes)
  // ==========================================================================
  router.get('/signals/:id', requireAuth, (req: AuthedSignalsRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roleSlug = req.authUser!.roleSlug;
    const perms = req.authUser!.permissions;
    const isPrivileged = roleSlug !== 'member' || perms.includes('signals.release') || perms.includes('signals.audit');
    const entitlement = resolveMemberSignalEntitlement(userId, roleSlug, perms);

    if (entitlement.isExpiredOrBlocked) {
      res.status(403).json({ error: 'Active membership required to view this signal.' });
      return;
    }

    const ack = db.prepare(`SELECT id FROM signal_acknowledgements WHERE user_id = ? LIMIT 1`).get(userId);
    if (roleSlug === 'member' && !ack) {
      res.status(403).json({ error: 'Please accept the Signals Risk Acknowledgement first.' });
      return;
    }

    const row = db.prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(String(req.params.id)) as
      | Record<string, unknown>
      | undefined;

    if (!row || (!isPrivileged && (row.status === 'draft' || row.status === 'scheduled'))) {
      res.status(404).json({ error: 'Signal not found.' });
      return;
    }

    const profile = getMemberWatermarkAndProfile(userId);
    const settings = getSignalsSettings();
    const disclaimer = getSignalsDisclaimer();

    logSignalEngagement({ userId, signalId: String(row.id), eventType: 'signal_opened' });

    res.json({
      serverNow: new Date().toISOString(),
      watermarkText: profile.watermarkText,
      signal: buildFormattedSignal({
        row,
        viewerAccountSizeUsd: profile.accountSizeUsd,
        isTrial: entitlement.isTrial,
        isPrivilegedStaff: isPrivileged,
        trialSettings: settings,
        disclaimerWarning: disclaimer.riskWarning,
      }),
    });
  });

  return router;
}
