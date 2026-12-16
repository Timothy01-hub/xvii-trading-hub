import crypto from 'node:crypto';
import { db, uid } from '../db.ts';
import { logActivity, logErrorToDb, recordAttackAndMaybeBlock } from '../security.ts';
import {
  getPaymentProviderAdapter,
  isMockProviderDown,
  registerMockTransaction,
  type PaymentMethodType,
} from './provider.ts';
import { enqueueNotificationsForUsers } from '../notifications/service.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';

export interface PaymentSettingsRow {
  activeProvider: 'mock' | 'aggregator';
  aggregatorName: string;
  bankCardEnabled: boolean;
  gracePeriodDays: number;
  taxRatePercent: number;
  platformFeeZmw: number;
  reconcileAfterMinutes: number;
  updatedAt: string;
  envConfigured: {
    hasAggregatorName: boolean;
    hasBaseUrl: boolean;
    hasApiKey: boolean;
    hasApiSecret: boolean;
    hasWebhookSecret: boolean;
  };
}

type PaymentListener = (payload: Record<string, unknown>) => void;
const sseListeners = new Map<string, Set<PaymentListener>>();

export function subscribePaymentUpdates(paymentId: string, listener: PaymentListener): () => void {
  let set = sseListeners.get(paymentId);
  if (!set) {
    set = new Set();
    sseListeners.set(paymentId, set);
  }
  set.add(listener);
  return () => {
    const current = sseListeners.get(paymentId);
    if (current) {
      current.delete(listener);
      if (current.size === 0) sseListeners.delete(paymentId);
    }
  };
}

export function emitPaymentUpdate(paymentId: string, payload: Record<string, unknown>): void {
  const listeners = sseListeners.get(paymentId);
  if (!listeners) return;
  for (const fn of listeners) {
    try {
      fn(payload);
    } catch {
      // ignore closed stream listeners
    }
  }
}

export function getPaymentSettings(): PaymentSettingsRow {
  const row = db
    .prepare(
      `SELECT active_provider, aggregator_name, bank_card_enabled, grace_period_days,
              tax_rate_percent, platform_fee_zmw, reconcile_after_minutes, updated_at
       FROM payment_settings WHERE key = 'default' LIMIT 1`
    )
    .get() as
    | {
        active_provider: 'mock' | 'aggregator';
        aggregator_name: string;
        bank_card_enabled: number;
        grace_period_days: number;
        tax_rate_percent: number;
        platform_fee_zmw: number;
        reconcile_after_minutes: number;
        updated_at: string;
      }
    | undefined;

  return {
    activeProvider: row?.active_provider === 'aggregator' ? 'aggregator' : 'mock',
    aggregatorName: row?.aggregator_name || 'ZamPay Sandbox (Mock)',
    bankCardEnabled: Boolean(row?.bank_card_enabled),
    gracePeriodDays: Number(row?.grace_period_days ?? 3),
    taxRatePercent: Number(row?.tax_rate_percent ?? 0),
    platformFeeZmw: Number(row?.platform_fee_zmw ?? 0),
    reconcileAfterMinutes: Number(row?.reconcile_after_minutes ?? 3),
    updatedAt: row?.updated_at || new Date().toISOString(),
    envConfigured: {
      hasAggregatorName: Boolean(process.env.PAYMENT_AGGREGATOR_NAME),
      hasBaseUrl: Boolean(process.env.PAYMENT_API_BASE_URL),
      hasApiKey: Boolean(process.env.PAYMENT_API_KEY),
      hasApiSecret: Boolean(process.env.PAYMENT_API_SECRET),
      hasWebhookSecret: Boolean(process.env.PAYMENT_WEBHOOK_SECRET),
    },
  };
}

export function computeProjectedEndDate(
  userId: string,
  billingPeriod: 'trial' | 'monthly' | 'quarterly' | 'yearly'
): { startDateIso: string; endDateIso: string } {
  const now = new Date();
  const existingSub = db
    .prepare(`SELECT status, end_date FROM subscriptions WHERE user_id = ? LIMIT 1`)
    .get(userId) as { status: string; end_date: string } | undefined;

  let base = now;
  if (
    existingSub &&
    (existingSub.status === 'active' || existingSub.status === 'grace') &&
    new Date(existingSub.end_date).getTime() > now.getTime()
  ) {
    // Renewing early adds onto remaining time, not replaces it
    base = new Date(existingSub.end_date);
  }

  const next = new Date(base.getTime());
  if (billingPeriod === 'trial') {
    next.setUTCDate(next.getUTCDate() + 30);
  } else if (billingPeriod === 'monthly') {
    next.setUTCDate(next.getUTCDate() + 30);
  } else if (billingPeriod === 'quarterly') {
    next.setUTCDate(next.getUTCDate() + 90);
  } else if (billingPeriod === 'yearly') {
    next.setUTCDate(next.getUTCDate() + 365);
  }

  return {
    startDateIso: now.toISOString(),
    endDateIso: next.toISOString(),
  };
}

export function calculateCheckoutAmounts(params: {
  basePriceZmw: number;
  promo?: {
    id: string;
    code: string;
    discount_type: 'percent' | 'fixed_zmw';
    discount_value: number;
  } | null;
  settings: PaymentSettingsRow;
}) {
  const baseAmountZmw = roundZmw(params.basePriceZmw);
  let discountAmountZmw = 0;

  if (params.promo) {
    if (params.promo.discount_type === 'percent') {
      discountAmountZmw = roundZmw((baseAmountZmw * params.promo.discount_value) / 100);
    } else {
      discountAmountZmw = roundZmw(params.promo.discount_value);
    }
    discountAmountZmw = Math.min(baseAmountZmw, Math.max(0, discountAmountZmw));
  }

  const discountedSubtotal = Math.max(0, roundZmw(baseAmountZmw - discountAmountZmw));
  const taxAmountZmw = roundZmw((discountedSubtotal * params.settings.taxRatePercent) / 100);
  const feeAmountZmw = discountedSubtotal > 0 ? roundZmw(params.settings.platformFeeZmw) : 0;
  const totalAmountZmw = roundZmw(discountedSubtotal + taxAmountZmw + feeAmountZmw);

  return {
    baseAmountZmw,
    discountAmountZmw,
    taxAmountZmw,
    feeAmountZmw,
    totalAmountZmw,
  };
}

export function roundZmw(n: number): number {
  return Math.round(n * 100) / 100;
}

export function generatePaymentReference(): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `XVII-${stamp}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function generateReceiptNumber(): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `RCP-${stamp}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function mapPlanSlugToTierId(planSlug: string): string {
  if (planSlug.includes('premium')) return 'tier-premium';
  if (planSlug.includes('standard')) return 'tier-standard';
  const tierRow = db
    .prepare(`SELECT id FROM membership_tiers WHERE slug = ? LIMIT 1`)
    .get(planSlug) as { id: string } | undefined;
  return tierRow?.id || 'tier-standard';
}

export function applySuccessfulPayment(params: {
  paymentId: string;
  source: 'webhook' | 'reconciliation';
}): { alreadyProcessed: boolean; receiptNumber?: string; endDate?: string } {
  const payment = db
    .prepare(
      `SELECT p.*, pl.name as plan_name, pl.slug as plan_slug, pl.billing_period
       FROM payments p
       JOIN plans pl ON pl.id = p.plan_id
       WHERE p.id = ? LIMIT 1`
    )
    .get(params.paymentId) as
    | {
        id: string;
        reference: string;
        user_id: string;
        plan_id: string;
        promo_code_id: string | null;
        payment_method: PaymentMethodType;
        phone_number: string | null;
        base_amount_zmw: number;
        discount_amount_zmw: number;
        tax_amount_zmw: number;
        fee_amount_zmw: number;
        total_amount_zmw: number;
        currency: string;
        status: string;
        plan_name: string;
        plan_slug: string;
        billing_period: 'trial' | 'monthly' | 'quarterly' | 'yearly';
      }
    | undefined;

  if (!payment) {
    throw new Error('Payment record not found.');
  }

  // Idempotency guard: if already succeeded, do not activate/extend membership twice
  if (payment.status === 'succeeded') {
    const existingReceipt = db
      .prepare(`SELECT receipt_number FROM receipts WHERE payment_id = ? LIMIT 1`)
      .get(payment.id) as { receipt_number: string } | undefined;
    return { alreadyProcessed: true, receiptNumber: existingReceipt?.receipt_number };
  }

  if (payment.status !== 'pending' && payment.status !== 'expired' && payment.status !== 'failed') {
    return { alreadyProcessed: true };
  }

  // Atomic conditional update so concurrent webhook + reconciliation cannot double-apply
  const updateRes = db
    .prepare(
      `UPDATE payments
       SET status = 'succeeded', processed_webhook_at = COALESCE(processed_webhook_at, datetime('now')), updated_at = datetime('now')
       WHERE id = ? AND status <> 'succeeded'`
    )
    .run(payment.id);

  if (updateRes.changes === 0) {
    return { alreadyProcessed: true };
  }

  // Recompute period from current subscription state at confirmation time (early renewal adds to remaining time)
  const { startDateIso, endDateIso } = computeProjectedEndDate(payment.user_id, payment.billing_period);

  const existingSub = db
    .prepare(`SELECT id, start_date FROM subscriptions WHERE user_id = ? LIMIT 1`)
    .get(payment.user_id) as { id: string; start_date: string } | undefined;

  if (existingSub) {
    db.prepare(
      `UPDATE subscriptions
       SET plan_id = ?, status = 'active', end_date = ?, grace_end_date = NULL, last_payment_id = ?, updated_at = datetime('now')
       WHERE user_id = ?`
    ).run(payment.plan_id, endDateIso, payment.id, payment.user_id);
  } else {
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date, last_payment_id)
       VALUES (?, ?, ?, 'active', ?, ?, ?)`
    ).run(uid(), payment.user_id, payment.plan_id, startDateIso, endDateIso, payment.id);
  }

  // Synchronize Prompt 1 memberships table so existing access locks unlock cleanly
  const tierId = mapPlanSlugToTierId(payment.plan_slug);
  db.prepare(
    `UPDATE memberships
     SET tier_id = ?, status = 'active', paid_until_at = ?, updated_at = datetime('now')
     WHERE user_id = ?`
  ).run(tierId, endDateIso, payment.user_id);

  // Increment promo code usage atomically if applied
  if (payment.promo_code_id) {
    db.prepare(`UPDATE promo_codes SET times_used = times_used + 1, updated_at = datetime('now') WHERE id = ?`).run(
      payment.promo_code_id
    );
  }

  // Generate receipt (idempotent via UNIQUE payment_id)
  const receiptNumber = generateReceiptNumber();
  db.prepare(
    `INSERT OR IGNORE INTO receipts (
       id, receipt_number, payment_id, user_id, plan_name, billing_period, payment_method,
       phone_number, subtotal_zmw, discount_zmw, tax_zmw, fee_zmw, total_zmw, currency, period_start, period_end
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    uid(),
    receiptNumber,
    payment.id,
    payment.user_id,
    payment.plan_name,
    payment.billing_period,
    payment.payment_method,
    payment.phone_number,
    payment.base_amount_zmw,
    payment.discount_amount_zmw,
    payment.tax_amount_zmw,
    payment.fee_amount_zmw,
    payment.total_amount_zmw,
    payment.currency,
    startDateIso,
    endDateIso
  );

  logActivity(payment.user_id, 'payment_succeeded', 'payments', {
    paymentId: payment.id,
    reference: payment.reference,
    amountZmw: payment.total_amount_zmw,
    source: params.source,
    endDate: endDateIso,
  });

  emitPaymentUpdate(payment.id, {
    paymentId: payment.id,
    reference: payment.reference,
    status: 'succeeded',
    receiptNumber,
    endDate: endDateIso,
  });

  return { alreadyProcessed: false, receiptNumber, endDate: endDateIso };
}

export function detectPaymentSuspiciousActivity(params: {
  userId: string;
  phoneNumber: string;
  ip: string;
  deviceFingerprint: string;
  userAgent: string;
}): void {
  try {
    // 1. Check many failed attempts in last 30 mins
    const recentFailures = db
      .prepare(
        `SELECT COUNT(*) as cnt FROM payments
         WHERE user_id = ? AND status IN ('failed', 'expired') AND created_at >= datetime('now', '-30 minutes')`
      )
      .get(params.userId) as { cnt: number };

    if (recentFailures.cnt >= 4) {
      recordAttackAndMaybeBlock({
        ipAddress: params.ip,
        deviceFingerprint: params.deviceFingerprint,
        userAgent: params.userAgent,
        endpoint: '/api/payments/initiate',
        method: 'POST',
        ruleTriggered: 'payment_repeated_failures',
        severity: 'high',
        payloadSummary: { userId: params.userId, recentFailures: recentFailures.cnt },
        alertTitle: `Repeated failed payment attempts for user ${params.userId}`,
      });
    }

    // 2. Check many different mobile money numbers used in 24h
    const distinctPhones = db
      .prepare(
        `SELECT COUNT(DISTINCT phone_number) as cnt FROM payments
         WHERE user_id = ? AND phone_number IS NOT NULL AND created_at >= datetime('now', '-24 hours')`
      )
      .get(params.userId) as { cnt: number };

    if (distinctPhones.cnt >= 3) {
      recordAttackAndMaybeBlock({
        ipAddress: params.ip,
        deviceFingerprint: params.deviceFingerprint,
        userAgent: params.userAgent,
        endpoint: '/api/payments/initiate',
        method: 'POST',
        ruleTriggered: 'payment_multiple_numbers',
        severity: 'high',
        payloadSummary: { userId: params.userId, distinctNumbers24h: distinctPhones.cnt, latestPhone: params.phoneNumber },
        alertTitle: `Multiple mobile money numbers used by account ${params.userId}`,
      });
    }
  } catch {
    // Anomaly tracking must never crash checkout
  }
}

export async function runReconciliationJob(options: { forceImmediate?: boolean } = {}): Promise<{
  checked: number;
  resolvedSucceeded: number;
  resolvedFailed: number;
}> {
  const settings = getPaymentSettings();
  const cutoffIso = options.forceImmediate
    ? new Date(Date.now() + 1000).toISOString()
    : new Date(Date.now() - settings.reconcileAfterMinutes * 60_000).toISOString();

  const stuck = db
    .prepare(
      `SELECT id, reference, provider_reference, provider_name, total_amount_zmw, currency, status, expires_at
       FROM payments
       WHERE status = 'pending' AND created_at <= ?
       ORDER BY created_at ASC LIMIT 50`
    )
    .all(cutoffIso) as Array<{
    id: string;
    reference: string;
    provider_reference: string | null;
    provider_name: string;
    total_amount_zmw: number;
    currency: string;
    status: string;
    expires_at: string;
  }>;

  let resolvedSucceeded = 0;
  let resolvedFailed = 0;
  const adapter = getPaymentProviderAdapter(settings.activeProvider, settings.aggregatorName);

  for (const p of stuck) {
    try {
      if (p.provider_reference && settings.activeProvider === 'mock') {
        registerMockTransaction(p.provider_reference, p.reference, p.total_amount_zmw, p.currency);
      }

      if (settings.activeProvider === 'mock' && isMockProviderDown()) {
        db.prepare(
          `INSERT INTO reconciliation_logs (id, payment_id, reference, provider_name, previous_status, resolved_status, details)
           VALUES (?, ?, ?, ?, 'pending', 'pending', ?)`
        ).run(uid(), p.id, p.reference, p.provider_name, 'Provider unreachable during reconciliation; will retry.');
        continue;
      }

      const check = p.provider_reference
        ? await adapter.checkStatus(p.provider_reference, p.reference, p.total_amount_zmw)
        : null;

      if (check && check.status === 'succeeded') {
        if (Math.abs(check.amountZmw - p.total_amount_zmw) > 0.01 || check.currency !== p.currency) {
          db.prepare(
            `UPDATE payments SET status = 'failed', failure_reason = 'Reconciliation amount/currency mismatch.', updated_at = datetime('now') WHERE id = ?`
          ).run(p.id);
          db.prepare(
            `INSERT INTO reconciliation_logs (id, payment_id, reference, provider_name, previous_status, resolved_status, details)
             VALUES (?, ?, ?, ?, 'pending', 'failed', ?)`
          ).run(uid(), p.id, p.reference, p.provider_name, `Amount/currency mismatch (${check.amountZmw} ${check.currency})`);
          resolvedFailed += 1;
        } else {
          applySuccessfulPayment({ paymentId: p.id, source: 'reconciliation' });
          db.prepare(
            `INSERT INTO reconciliation_logs (id, payment_id, reference, provider_name, previous_status, resolved_status, details)
             VALUES (?, ?, ?, ?, 'pending', 'succeeded', ?)`
          ).run(uid(), p.id, p.reference, p.provider_name, 'Confirmed via scheduled reconciliation query.');
          resolvedSucceeded += 1;
        }
      } else if (check && (check.status === 'failed' || check.status === 'cancelled' || check.status === 'expired')) {
        db.prepare(
          `UPDATE payments SET status = ?, failure_reason = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(check.status, check.providerMessage || `Payment ${check.status}`, p.id);
        db.prepare(
          `INSERT INTO reconciliation_logs (id, payment_id, reference, provider_name, previous_status, resolved_status, details)
           VALUES (?, ?, ?, ?, 'pending', ?, ?)`
        ).run(uid(), p.id, p.reference, p.provider_name, check.status, check.providerMessage);
        emitPaymentUpdate(p.id, {
          paymentId: p.id,
          reference: p.reference,
          status: check.status,
          failureReason: check.providerMessage,
        });
        resolvedFailed += 1;
      } else if (new Date(p.expires_at).getTime() < Date.now()) {
        db.prepare(
          `UPDATE payments SET status = 'expired', failure_reason = 'Payment prompt timed out without approval.', updated_at = datetime('now') WHERE id = ?`
        ).run(p.id);
        db.prepare(
          `INSERT INTO reconciliation_logs (id, payment_id, reference, provider_name, previous_status, resolved_status, details)
           VALUES (?, ?, ?, ?, 'pending', 'expired', ?)`
        ).run(uid(), p.id, p.reference, p.provider_name, 'Marked expired after checkout window elapsed.');
        emitPaymentUpdate(p.id, {
          paymentId: p.id,
          reference: p.reference,
          status: 'expired',
          failureReason: 'Payment prompt timed out without approval.',
        });
        resolvedFailed += 1;
      }
    } catch (err) {
      logErrorToDb(
        'payments.reconcile',
        'warn',
        err instanceof Error ? err.message : 'Reconciliation check failed',
        err instanceof Error ? err.stack || null : null,
        { reference: p.reference, provider: p.provider_name }
      );
    }
  }

  return { checked: stuck.length, resolvedSucceeded, resolvedFailed };
}

export function runDailySubscriptionCheckJob(): {
  movedToGrace: number;
  movedToExpired: number;
  remindersCreated: number;
} {
  if (!areSubscriptionsEnforced()) {
    return { movedToGrace: 0, movedToExpired: 0, remindersCreated: 0 };
  }

  const settings = getPaymentSettings();
  const now = new Date();
  const nowIso = now.toISOString();

  let movedToGrace = 0;
  let movedToExpired = 0;
  let remindersCreated = 0;

  // 1. Move active subscriptions whose end_date has passed into grace period
  const expiringActive = db
    .prepare(
      `SELECT id, user_id, end_date FROM subscriptions
       WHERE status = 'active' AND end_date < ?`
    )
    .all(nowIso) as Array<{ id: string; user_id: string; end_date: string }>;

  for (const sub of expiringActive) {
    const graceEnd = new Date(new Date(sub.end_date).getTime() + settings.gracePeriodDays * 86_400_000).toISOString();
    if (settings.gracePeriodDays <= 0 || graceEnd < nowIso) {
      db.prepare(
        `UPDATE subscriptions SET status = 'expired', grace_end_date = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(graceEnd, sub.id);
      db.prepare(`UPDATE memberships SET status = 'expired', updated_at = datetime('now') WHERE user_id = ?`).run(
        sub.user_id
      );
      movedToExpired += 1;
    } else {
      db.prepare(
        `UPDATE subscriptions SET status = 'grace', grace_end_date = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(graceEnd, sub.id);
      movedToGrace += 1;
    }
  }

  // 2. Move grace subscriptions whose grace_end_date has passed to expired
  const expiredGrace = db
    .prepare(
      `SELECT id, user_id FROM subscriptions
       WHERE status = 'grace' AND grace_end_date IS NOT NULL AND grace_end_date < ?`
    )
    .all(nowIso) as Array<{ id: string; user_id: string }>;

  for (const sub of expiredGrace) {
    db.prepare(`UPDATE subscriptions SET status = 'expired', updated_at = datetime('now') WHERE id = ?`).run(sub.id);
    db.prepare(`UPDATE memberships SET status = 'expired', updated_at = datetime('now') WHERE user_id = ?`).run(
      sub.user_id
    );
    movedToExpired += 1;
  }

  // 3. Create renewal reminder records (7d, 3d, 1d before expiry, and expiry_day)
  const activeSubs = db
    .prepare(
      `SELECT s.id, s.user_id, s.end_date, pl.name as plan_name
       FROM subscriptions s
       JOIN plans pl ON pl.id = s.plan_id
       WHERE s.status IN ('active', 'grace')`
    )
    .all() as Array<{ id: string; user_id: string; end_date: string; plan_name: string }>;

  const insertReminder = db.prepare(`
    INSERT OR IGNORE INTO renewal_notifications (id, user_id, subscription_id, reminder_type, title, message, channel_status, due_date)
    VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)
  `);

  for (const sub of activeSubs) {
    const msLeft = new Date(sub.end_date).getTime() - now.getTime();
    const daysLeft = Math.ceil(msLeft / 86_400_000);
    const dueDate = sub.end_date.slice(0, 10);

    let reminderType: '7_days' | '3_days' | '1_day' | 'expiry_day' | null = null;
    let title = '';
    let message = '';

    if (daysLeft <= 0) {
      reminderType = 'expiry_day';
      title = `Your ${sub.plan_name} plan expires today`;
      message = `Renew via Airtel Money or MTN Mobile Money to keep uninterrupted access (${settings.gracePeriodDays}-day grace period applies).`;
    } else if (daysLeft === 1) {
      reminderType = '1_day';
      title = `1 day remaining on ${sub.plan_name}`;
      message = `Mobile money plans do not auto-renew. Renew before tomorrow to avoid entering grace period.`;
    } else if (daysLeft <= 3) {
      reminderType = '3_days';
      title = `${daysLeft} days left on ${sub.plan_name}`;
      message = `Renew early anytime — your new billing period is added onto your remaining time.`;
    } else if (daysLeft <= 7) {
      reminderType = '7_days';
      title = `${daysLeft} days left on ${sub.plan_name}`;
      message = `Your ${sub.plan_name} access renews manually via mobile money on ${dueDate}.`;
    }

    if (reminderType) {
      const res = insertReminder.run(uid(), sub.user_id, sub.id, reminderType, title, message, dueDate);
      if (res.changes > 0) {
        remindersCreated += 1;
        enqueueNotificationsForUsers({
          userIds: [sub.user_id],
          category: 'billing',
          title,
          body: message,
          deepLinkTab: 'pricing',
          deepLinkId: sub.id,
          isCritical: reminderType === 'expiry_day' || reminderType === '1_day',
          metadata: { reminderType, dueDate },
        });
      }
    }
  }

  return { movedToGrace, movedToExpired, remindersCreated };
}
