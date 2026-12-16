import { db, uid } from '../db.ts';
import { logActivity, logErrorToDb } from '../security.ts';
import {
  enqueueNotificationsForUsers,
  forwardSignalToWebhooks,
  getSignalsSettings,
  processNotificationQueueWithRetries,
  resolveAudienceUserIds,
} from '../notifications/service.ts';
import { broadcastRealtimeEvent } from '../notifications/realtime.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';

export interface SignalEntitlement {
  planSlug: string | null;
  planName: string;
  isActive: boolean;
  isExpiredOrBlocked: boolean;
  isTrial: boolean;
  featureFlags: Record<string, boolean | number | string>;
}

export function resolveMemberSignalEntitlement(
  userId: string,
  roleSlug: string,
  permissions: string[]
): SignalEntitlement {
  if (roleSlug === 'developer' || permissions.includes('signals.release') || permissions.includes('signals.audit')) {
    return {
      planSlug: 'premium',
      planName: 'Signals Desk Access',
      isActive: true,
      isExpiredOrBlocked: false,
      isTrial: false,
      featureFlags: { signals_realtime: true },
    };
  }

  const ua = db.prepare(`SELECT account_status FROM user_accounts WHERE id = ? LIMIT 1`).get(userId) as
    | { account_status: string }
    | undefined;
  if (!ua || ua.account_status !== 'active') {
    return {
      planSlug: null,
      planName: 'Account Inactive',
      isActive: false,
      isExpiredOrBlocked: true,
      isTrial: false,
      featureFlags: {},
    };
  }

  if (!areSubscriptionsEnforced()) {
    return {
      planSlug: 'premium',
      planName: 'Open Access',
      isActive: true,
      isExpiredOrBlocked: false,
      isTrial: false,
      featureFlags: { signals_realtime: true },
    };
  }

  const now = Date.now();
  const sub = db
    .prepare(
      `SELECT s.status, s.end_date, s.grace_end_date, pl.slug, pl.name, pl.feature_flags
       FROM subscriptions s
       JOIN plans pl ON pl.id = s.plan_id
       WHERE s.user_id = ? LIMIT 1`
    )
    .get(userId) as
    | { status: string; end_date: string; grace_end_date: string | null; slug: string; name: string; feature_flags: string }
    | undefined;

  if (sub) {
    const endMs = new Date(sub.end_date).getTime();
    const graceMs = sub.grace_end_date ? new Date(sub.grace_end_date).getTime() : endMs;
    if ((sub.status === 'active' && endMs >= now) || (sub.status === 'grace' && graceMs >= now)) {
      return {
        planSlug: sub.slug,
        planName: sub.name,
        isActive: true,
        isExpiredOrBlocked: false,
        isTrial: sub.slug === 'free_trial',
        featureFlags: JSON.parse(String(sub.feature_flags || '{}')),
      };
    }
    return {
      planSlug: null,
      planName: sub.name,
      isActive: false,
      isExpiredOrBlocked: true,
      isTrial: false,
      featureFlags: {},
    };
  }

  const mem = db
    .prepare(
      `SELECT m.status, m.trial_end_at, mt.slug, mt.name, mt.feature_flags
       FROM memberships m
       JOIN membership_tiers mt ON mt.id = m.tier_id
       WHERE m.user_id = ? LIMIT 1`
    )
    .get(userId) as
    | { status: string; trial_end_at: string; slug: string; name: string; feature_flags: string }
    | undefined;

  if (mem && mem.status === 'trialing' && new Date(mem.trial_end_at).getTime() >= now) {
    return {
      planSlug: 'free_trial',
      planName: mem.name,
      isActive: true,
      isExpiredOrBlocked: false,
      isTrial: true,
      featureFlags: JSON.parse(String(mem.feature_flags || '{}')),
    };
  }

  return {
    planSlug: null,
    planName: mem?.name || 'Expired',
    isActive: false,
    isExpiredOrBlocked: true,
    isTrial: false,
    featureFlags: {},
  };
}

export function getSignalsDisclaimer(): {
  version: string;
  title: string;
  riskWarning: string;
  content: string;
  isDraftForLegalReview: boolean;
} {
  const row = db
    .prepare(
      `SELECT version, title, risk_warning, content, is_draft_for_legal_review
       FROM legal_documents
       WHERE doc_type = 'signals_disclaimer' AND is_current = 1
       LIMIT 1`
    )
    .get() as Record<string, unknown> | undefined;

  if (!row) {
    return {
      version: '1.0-draft',
      title: 'Trade Signals Risk Disclaimer (Draft for Legal Review)',
      riskWarning:
        'RISK WARNING: Trading forex carries a high risk of loss, signals are educational and are not personalised financial advice, past results do not guarantee future results.',
      content: 'Trading foreign exchange carries high risk of loss. Signals are strictly educational.',
      isDraftForLegalReview: true,
    };
  }

  return {
    version: String(row.version),
    title: String(row.title),
    riskWarning: String(row.risk_warning),
    content: String(row.content),
    isDraftForLegalReview: Boolean(row.is_draft_for_legal_review),
  };
}

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try {
    if (typeof raw === 'string') return JSON.parse(raw) as T;
    if (raw && typeof raw === 'object') return raw as T;
    return fallback;
  } catch {
    return fallback;
  }
}

export function buildFormattedSignal(params: {
  row: Record<string, unknown>;
  viewerAccountSizeUsd: number;
  isTrial: boolean;
  isPrivilegedStaff: boolean;
  trialSettings: ReturnType<typeof getSignalsSettings>;
  disclaimerWarning: string;
}) {
  const { row, viewerAccountSizeUsd, isTrial, isPrivilegedStaff, trialSettings, disclaimerWarning } = params;
  const sigId = String(row.id);

  const bands = db
    .prepare(`SELECT account_size_usd, suggested_lots FROM signal_lot_size_bands WHERE signal_id = ? ORDER BY account_size_usd ASC`)
    .all(sigId) as Array<{ account_size_usd: number; suggested_lots: number }>;

  const updates = db
    .prepare(
      `SELECT su.id, su.update_type, su.message, su.new_stop_loss, su.partial_close_percent, su.pips_delta, su.created_at,
              ua.full_name as author_name
       FROM signal_updates su
       LEFT JOIN user_accounts ua ON ua.id = su.created_by
       WHERE su.signal_id = ?
       ORDER BY su.created_at ASC`
    )
    .all(sigId) as Array<Record<string, unknown>>;

  // Pick closest matching lot band for member's profile account size
  let suggestedLotForMember: { accountSizeUsd: number; lots: number; label: string } | null = null;
  if (bands.length > 0) {
    let best = bands[0];
    let bestDiff = Math.abs(bands[0].account_size_usd - viewerAccountSizeUsd);
    for (const b of bands) {
      const diff = Math.abs(b.account_size_usd - viewerAccountSizeUsd);
      if (diff < bestDiff) {
        best = b;
        bestDiff = diff;
      }
    }
    suggestedLotForMember = {
      accountSizeUsd: Number(best.account_size_usd),
      lots: Number(best.suggested_lots),
      label: `Suggested lot size (${best.account_size_usd} USD band — not financial advice)`,
    };
  }

  const releasedMs = row.released_at ? new Date(String(row.released_at)).getTime() : Date.now();
  const delayMs = trialSettings.trialDelayMinutes * 60_000;
  const delayRemainingSeconds =
    isTrial && !isPrivilegedStaff && trialSettings.trialDelayMinutes > 0 && String(row.status) === 'active'
      ? Math.max(0, Math.ceil((releasedMs + delayMs - Date.now()) / 1000))
      : 0;
  const isDelayedForTrial = delayRemainingSeconds > 0;
  const hideLotsForTrial = isTrial && !isPrivilegedStaff && trialSettings.trialHideLotSizes;

  return {
    id: sigId,
    pair: String(row.pair),
    direction: String(row.direction) as 'BUY' | 'SELL',
    orderType: String(row.order_type) as 'market' | 'limit' | 'stop',
    entryPrice: isDelayedForTrial ? 'Delayed on Free Trial' : String(row.entry_price),
    entryZone: isDelayedForTrial ? 'Upgrade to Standard or Premium for instant levels' : String(row.entry_zone || ''),
    stopLoss: isDelayedForTrial ? '—' : String(row.stop_loss),
    tp1: isDelayedForTrial ? '—' : String(row.tp1),
    tp2: isDelayedForTrial ? null : row.tp2 ? String(row.tp2) : null,
    tp3: isDelayedForTrial ? null : row.tp3 ? String(row.tp3) : null,
    riskPercent: Number(row.risk_percent ?? 1),
    timeframe: String(row.timeframe || 'H1'),
    analysisNotes: isDelayedForTrial
      ? `Free Trial members view live signal setups after a ${trialSettings.trialDelayMinutes}-minute delay.`
      : String(row.analysis_notes || ''),
    chartImageUrl: isDelayedForTrial ? '' : String(row.chart_image_url || ''),
    expiryAt: row.expiry_at ? String(row.expiry_at) : null,
    targetPlans: safeJsonParse<string[]>(row.target_plans, ['free_trial', 'standard', 'premium']),
    targetStatus: String(row.target_status || 'active_only'),
    targetCustomGroup: String(row.target_custom_group || 'all'),
    status: String(row.status),
    scheduledAt: row.scheduled_at ? String(row.scheduled_at) : null,
    releasedAt: row.released_at ? String(row.released_at) : null,
    cancelWindowEndsAt: row.cancel_window_ends_at ? String(row.cancel_window_ends_at) : null,
    outcomePips: row.outcome_pips !== null && row.outcome_pips !== undefined ? Number(row.outcome_pips) : null,
    outcomeRMultiple:
      row.outcome_r_multiple !== null && row.outcome_r_multiple !== undefined ? Number(row.outcome_r_multiple) : null,
    outcomeResult: row.outcome_result ? (String(row.outcome_result) as 'win' | 'loss' | 'breakeven') : null,
    closedAt: row.closed_at ? String(row.closed_at) : null,
    isDelayedForTrial,
    trialDelayRemainingSeconds: delayRemainingSeconds,
    trialLotsHidden: hideLotsForTrial,
    suggestedLotForMember: hideLotsForTrial || isDelayedForTrial ? null : suggestedLotForMember,
    lotSizeBands:
      hideLotsForTrial || isDelayedForTrial
        ? []
        : bands.map((b) => ({ accountSizeUsd: Number(b.account_size_usd), suggestedLots: Number(b.suggested_lots) })),
    updates: isDelayedForTrial
      ? []
      : updates.map((u) => ({
          id: String(u.id),
          updateType: String(u.update_type),
          message: String(u.message),
          newStopLoss: u.new_stop_loss ? String(u.new_stop_loss) : null,
          partialClosePercent:
            u.partial_close_percent !== null && u.partial_close_percent !== undefined ? Number(u.partial_close_percent) : null,
          pipsDelta: u.pips_delta !== null && u.pips_delta !== undefined ? Number(u.pips_delta) : null,
          authorName: u.author_name ? String(u.author_name) : 'Trading Desk',
          createdAt: String(u.created_at),
        })),
    riskNotice: disclaimerWarning,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function releaseSignalById(params: {
  signalId: string;
  actorUserId: string;
  idempotencyKey: string;
  ipAddress: string;
}): {
  alreadyReleased: boolean;
  signal: Record<string, unknown>;
  recipientCount: number;
  testModeActive: boolean;
  cancelWindowEndsAt: string;
  serverNow: string;
} {
  // Idempotent protection against double-taps / retries
  const existingIdem = db
    .prepare(`SELECT * FROM signals WHERE release_idempotency_key = ? LIMIT 1`)
    .get(params.idempotencyKey) as Record<string, unknown> | undefined;

  if (existingIdem) {
    const plans = safeJsonParse<string[]>(existingIdem.target_plans, ['free_trial', 'standard', 'premium']);
    const aud = resolveAudienceUserIds({
      targetPlans: plans,
      targetCustomGroup: String(existingIdem.target_custom_group || 'all'),
    });
    return {
      alreadyReleased: true,
      signal: existingIdem,
      recipientCount: aud.userIds.length,
      testModeActive: aud.testModeActive,
      cancelWindowEndsAt: String(existingIdem.cancel_window_ends_at || new Date().toISOString()),
      serverNow: new Date().toISOString(),
    };
  }

  const row = db
    .prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(params.signalId) as Record<string, unknown> | undefined;

  if (!row) {
    throw new Error('Signal not found.');
  }
  if (row.status !== 'draft' && row.status !== 'scheduled') {
    throw new Error('This signal has already been released.');
  }

  const settings = getSignalsSettings();
  const now = new Date();
  const nowIso = now.toISOString();
  const cancelEndsAt = new Date(now.getTime() + settings.cancelWindowSeconds * 1000).toISOString();

  db.prepare(
    `UPDATE signals
     SET status = 'active',
         released_at = ?,
         cancel_window_ends_at = ?,
         fanout_dispatched = 0,
         released_by = ?,
         release_idempotency_key = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(nowIso, cancelEndsAt, params.actorUserId, params.idempotencyKey, nowIso, params.signalId);

  const updatedRow = db.prepare(`SELECT * FROM signals WHERE id = ? LIMIT 1`).get(params.signalId) as Record<string, unknown>;
  const targetPlans = safeJsonParse<string[]>(updatedRow.target_plans, ['free_trial', 'standard', 'premium']);
  const audience = resolveAudienceUserIds({
    targetPlans,
    targetCustomGroup: String(updatedRow.target_custom_group || 'all'),
  });

  db.prepare(
    `INSERT INTO role_permission_audit_log (id, actor_user_id, action, previous_state, new_state, reason, ip_address)
     VALUES (?, ?, 'signal_released', ?, ?, ?, ?)`
  ).run(
    uid(),
    params.actorUserId,
    JSON.stringify({ status: row.status }),
    JSON.stringify({
      signalId: params.signalId,
      pair: updatedRow.pair,
      direction: updatedRow.direction,
      recipientCount: audience.userIds.length,
      testModeActive: audience.testModeActive,
      cancelEndsAt,
    }),
    `Released ${String(updatedRow.pair)} ${String(updatedRow.direction)} (${audience.userIds.length} recipient(s))`,
    params.ipAddress
  );

  logActivity(params.actorUserId, 'signal_released', 'signals', {
    signalId: params.signalId,
    pair: updatedRow.pair,
    direction: updatedRow.direction,
    recipientCount: audience.userIds.length,
  });

  // Publish instantly in-app via SSE; external push fan-out triggers right after the 10-second cancel window
  broadcastRealtimeEvent({
    type: 'signal_released',
    targetPlans,
    payload: {
      signalId: params.signalId,
      pair: updatedRow.pair,
      direction: updatedRow.direction,
      orderType: updatedRow.order_type,
      releasedAt: nowIso,
      cancelWindowEndsAt: cancelEndsAt,
    },
  });

  if (settings.cancelWindowSeconds === 0) {
    dispatchSignalFanoutAfterWindow(params.signalId);
  }

  return {
    alreadyReleased: false,
    signal: updatedRow,
    recipientCount: audience.userIds.length,
    testModeActive: audience.testModeActive,
    cancelWindowEndsAt: cancelEndsAt,
    serverNow: nowIso,
  };
}

export function dispatchSignalFanoutAfterWindow(signalId: string): void {
  const sig = db
    .prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(signalId) as Record<string, unknown> | undefined;

  if (!sig || Number(sig.fanout_dispatched) === 1 || sig.status === 'cancelled') {
    return;
  }

  db.prepare(`UPDATE signals SET fanout_dispatched = 1, updated_at = datetime('now') WHERE id = ?`).run(signalId);

  const plans = safeJsonParse<string[]>(sig.target_plans, ['free_trial', 'standard', 'premium']);
  const audience = resolveAudienceUserIds({
    targetPlans: plans,
    targetCustomGroup: String(sig.target_custom_group || 'all'),
  });

  enqueueNotificationsForUsers({
    userIds: audience.userIds,
    category: 'signals',
    title: `New Signal: ${String(sig.pair)} ${String(sig.direction)}`,
    body: `${String(sig.order_type).toUpperCase()} @ ${String(sig.entry_price)} · SL ${String(sig.stop_loss)} · TP1 ${String(sig.tp1)}`,
    deepLinkTab: 'signals',
    deepLinkId: signalId,
    isCritical: true,
    createdBy: sig.released_by ? String(sig.released_by) : null,
    metadata: { signalId, pair: sig.pair, direction: sig.direction },
  });

  forwardSignalToWebhooks('signal.released', {
    signalId,
    pair: sig.pair,
    direction: sig.direction,
    orderType: sig.order_type,
    entryPrice: sig.entry_price,
    stopLoss: sig.stop_loss,
    tp1: sig.tp1,
    tp2: sig.tp2,
    tp3: sig.tp3,
    releasedAt: sig.released_at,
  }).catch(() => {});
}

export function runSignalsBackgroundJobs(): {
  releasedScheduledSignals: number;
  dispatchedCancelWindows: number;
  expiredSignals: number;
  firedScheduledAlerts: number;
} {
  const nowIso = new Date().toISOString();
  let releasedScheduledSignals = 0;
  let dispatchedCancelWindows = 0;
  let expiredSignals = 0;
  let firedScheduledAlerts = 0;

  try {
    // 1. Release scheduled signals whose scheduled_at <= now
    const dueSignals = db
      .prepare(`SELECT id, created_by FROM signals WHERE status = 'scheduled' AND deleted_at IS NULL AND scheduled_at <= ?`)
      .all(nowIso) as Array<{ id: string; created_by: string | null }>;

    for (const s of dueSignals) {
      try {
        releaseSignalById({
          signalId: s.id,
          actorUserId: s.created_by || 'system-scheduler',
          idempotencyKey: `sched-${s.id}`,
          ipAddress: '127.0.0.1',
        });
        releasedScheduledSignals += 1;
      } catch (err) {
        logErrorToDb('scheduler.signal_release', 'warn', String(err), null, { signalId: s.id });
      }
    }

    // 2. Dispatch queued push fan-out for active signals whose 10s cancel window has closed
    const readyForFanout = db
      .prepare(
        `SELECT id FROM signals
         WHERE status = 'active' AND deleted_at IS NULL AND fanout_dispatched = 0
           AND (cancel_window_ends_at IS NULL OR cancel_window_ends_at <= ?)`
      )
      .all(nowIso) as Array<{ id: string }>;

    for (const s of readyForFanout) {
      dispatchSignalFanoutAfterWindow(s.id);
      dispatchedCancelWindows += 1;
    }

    // 3. Expire active signals past validity expiry_at
    const expRes = db
      .prepare(
        `UPDATE signals SET status = 'expired', closed_at = COALESCE(closed_at, ?), updated_at = ?
         WHERE status IN ('active', 'partially_closed') AND deleted_at IS NULL AND expiry_at IS NOT NULL AND expiry_at <= ?`
      )
      .run(nowIso, nowIso, nowIso);
    expiredSignals = Number(expRes.changes || 0);
    if (expiredSignals > 0) {
      broadcastRealtimeEvent({ type: 'signal_updated', payload: { expiredCount: expiredSignals } });
    }

    // 4. Fire scheduled "Get on the charts" alerts whose scheduled_for <= now
    const dueAlerts = db
      .prepare(`SELECT * FROM chart_alerts WHERE status = 'scheduled' AND scheduled_for <= ?`)
      .all(nowIso) as Array<Record<string, unknown>>;

    for (const a of dueAlerts) {
      db.prepare(`UPDATE chart_alerts SET status = 'active', fired_at = ?, updated_at = ? WHERE id = ?`).run(
        nowIso,
        nowIso,
        String(a.id)
      );
      const plans = safeJsonParse<string[]>(a.target_plans, ['free_trial', 'standard', 'premium']);
      const aud = resolveAudienceUserIds({ targetPlans: plans, targetCustomGroup: String(a.target_custom_group || 'all') });
      enqueueNotificationsForUsers({
        userIds: aud.userIds,
        category: 'chart_alerts',
        title: `Get on the Charts${a.pair ? ` · ${String(a.pair)}` : ''}`,
        body: String(a.message),
        deepLinkTab: 'signals',
        deepLinkId: String(a.id),
        isCritical: true,
        createdBy: a.created_by ? String(a.created_by) : null,
        metadata: { chartAlertId: a.id, pair: a.pair },
      });
      broadcastRealtimeEvent({
        type: 'chart_alert_updated',
        targetPlans: plans,
        payload: { chartAlertId: a.id, status: 'active', pair: a.pair },
      });
      firedScheduledAlerts += 1;
    }

    // 5. Retry any queued/failed push deliveries
    processNotificationQueueWithRetries(50).catch(() => {});
  } catch (err) {
    logErrorToDb('scheduler.signals_jobs', 'warn', String(err), null, {});
  }

  return { releasedScheduledSignals, dispatchedCancelWindows, expiredSignals, firedScheduledAlerts };
}
