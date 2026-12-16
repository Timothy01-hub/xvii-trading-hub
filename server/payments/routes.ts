import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import express from 'express';
import { db, uid } from '../db.ts';
import {
  checkRateLimit,
  extractClientContext,
  logActivity,
  logErrorToDb,
  recordAttackAndMaybeBlock,
} from '../security.ts';
import {
  sanitizePromoCode,
  sanitizeText,
  validateZambianMobileMoney,
} from '../validators.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';
import {
  getPaymentProviderAdapter,
  isMockProviderDown,
  ProviderUnavailableError,
  setMockProviderDown,
  setMockTransactionStatus,
  signWebhookPayload,
  type PaymentMethodType,
} from './provider.ts';
import {
  applySuccessfulPayment,
  calculateCheckoutAmounts,
  computeProjectedEndDate,
  detectPaymentSuspiciousActivity,
  emitPaymentUpdate,
  generatePaymentReference,
  getPaymentSettings,
  roundZmw,
  runDailySubscriptionCheckJob,
  runReconciliationJob,
  subscribePaymentUpdates,
} from './service.ts';

export interface AuthedPaymentRequest extends Request {
  authUser?: {
    id: string;
    sessionId: string;
    roleSlug: string;
    roleName: string;
    permissions: string[];
  };
}

interface PaymentRouterDeps {
  requireAuth: RequestHandler;
  requirePermission: (permCode: string) => RequestHandler;
  requireAnyPermission: (permCodes: string[]) => RequestHandler;
  checkIdempotency: RequestHandler;
  hydrateUserProfile: (userId: string, sessionId?: string) => Record<string, unknown> | null;
}

function writePaymentAuditLog(params: {
  actorUserId: string;
  targetUserId?: string | null;
  action: string;
  previousState?: unknown;
  newState?: unknown;
  reason: string;
  ipAddress?: string;
}): void {
  try {
    db.prepare(`
      INSERT INTO role_permission_audit_log (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uid(),
      params.actorUserId,
      params.targetUserId ?? null,
      params.action,
      params.previousState !== undefined ? JSON.stringify(params.previousState) : null,
      params.newState !== undefined ? JSON.stringify(params.newState) : null,
      params.reason,
      params.ipAddress || null
    );
  } catch (err) {
    logErrorToDb('payments.audit', 'warn', 'Failed to write payment audit log', String(err), {
      action: params.action,
    });
  }
}

function escapeCsvCell(val: unknown): string {
  let str = val === null || val === undefined ? '' : String(val);
  // Prevent CSV formula injection in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function processIncomingWebhook(
  headers: Record<string, string | string[] | undefined>,
  rawBody: string
): { statusCode: number; body: Record<string, unknown> } {
  const settings = getPaymentSettings();
  const adapter = getPaymentProviderAdapter(settings.activeProvider, settings.aggregatorName);
  const verified = adapter.verifyAndParseWebhook(headers, rawBody);

  let paymentRow:
    | {
        id: string;
        reference: string;
        total_amount_zmw: number;
        currency: string;
        status: string;
        provider_name: string;
      }
    | undefined;

  if (verified.reference) {
    paymentRow = db
      .prepare(
        `SELECT id, reference, total_amount_zmw, currency, status, provider_name FROM payments WHERE reference = ? LIMIT 1`
      )
      .get(verified.reference) as typeof paymentRow;
  } else if (verified.providerReference) {
    paymentRow = db
      .prepare(
        `SELECT id, reference, total_amount_zmw, currency, status, provider_name FROM payments WHERE provider_reference = ? LIMIT 1`
      )
      .get(verified.providerReference) as typeof paymentRow;
  }

  if (!verified.signatureValid) {
    db.prepare(`
      INSERT INTO payment_events (id, payment_id, reference, provider_name, event_type, signature_valid, raw_payload, processing_result)
      VALUES (?, ?, ?, ?, ?, 0, ?, 'rejected_invalid_signature')
    `).run(uid(), paymentRow?.id || null, verified.reference || null, adapter.displayName, verified.eventType, rawBody.slice(0, 8000));

    recordAttackAndMaybeBlock({
      ipAddress: 'webhook',
      deviceFingerprint: 'webhook',
      userAgent: 'webhook-caller',
      endpoint: '/api/webhooks/payments',
      method: 'POST',
      ruleTriggered: 'invalid_webhook_signature',
      severity: 'high',
      payloadSummary: { reference: verified.reference, eventType: verified.eventType },
      alertTitle: `Unsigned or invalid payment webhook rejected (${verified.reference || 'unknown'})`,
    });

    return { statusCode: 401, body: { error: 'Invalid webhook signature.' } };
  }

  if (!paymentRow) {
    db.prepare(`
      INSERT INTO payment_events (id, payment_id, reference, provider_name, event_type, signature_valid, raw_payload, processing_result)
      VALUES (?, NULL, ?, ?, ?, 1, ?, 'ignored_unknown_reference')
    `).run(uid(), verified.reference || null, adapter.displayName, verified.eventType, rawBody.slice(0, 8000));
    return { statusCode: 404, body: { error: 'Payment reference not found.' } };
  }

  if (verified.status === 'succeeded') {
    if (
      Math.abs(verified.amountZmw - paymentRow.total_amount_zmw) > 0.01 ||
      verified.currency !== paymentRow.currency
    ) {
      db.prepare(`
        INSERT INTO payment_events (id, payment_id, reference, provider_name, event_type, signature_valid, raw_payload, processing_result)
        VALUES (?, ?, ?, ?, ?, 1, ?, 'rejected_amount_or_currency_mismatch')
      `).run(uid(), paymentRow.id, paymentRow.reference, adapter.displayName, verified.eventType, rawBody.slice(0, 8000));

      logErrorToDb(
        'payments.webhook',
        'error',
        'Webhook paid amount or currency did not match expected pending payment',
        null,
        {
          reference: paymentRow.reference,
          expectedAmount: paymentRow.total_amount_zmw,
          receivedAmount: verified.amountZmw,
          expectedCurrency: paymentRow.currency,
          receivedCurrency: verified.currency,
        }
      );

      return { statusCode: 400, body: { error: 'Paid amount or currency mismatch.' } };
    }

    const activation = applySuccessfulPayment({ paymentId: paymentRow.id, source: 'webhook' });
    const resultTag = activation.alreadyProcessed ? 'duplicate_idempotent_noop' : 'activated_subscription';

    db.prepare(`
      INSERT INTO payment_events (id, payment_id, reference, provider_name, event_type, signature_valid, raw_payload, processing_result)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `).run(uid(), paymentRow.id, paymentRow.reference, adapter.displayName, verified.eventType, rawBody.slice(0, 8000), resultTag);

    return {
      statusCode: 200,
      body: {
        ok: true,
        alreadyProcessed: activation.alreadyProcessed,
        receiptNumber: activation.receiptNumber,
      },
    };
  }

  // Failed, cancelled, or expired webhook
  if (paymentRow.status === 'pending') {
    const mappedStatus =
      verified.status === 'cancelled' ? 'cancelled' : verified.status === 'expired' ? 'expired' : 'failed';
    const reason =
      verified.reason ||
      (mappedStatus === 'cancelled'
        ? 'Payment request was cancelled before confirmation.'
        : mappedStatus === 'expired'
          ? 'Payment prompt timed out before approval.'
          : 'Mobile money transaction was declined.');

    db.prepare(`
      UPDATE payments SET status = ?, failure_reason = ?, processed_webhook_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ? AND status = 'pending'
    `).run(mappedStatus, reason, paymentRow.id);

    emitPaymentUpdate(paymentRow.id, {
      paymentId: paymentRow.id,
      reference: paymentRow.reference,
      status: mappedStatus,
      failureReason: reason,
    });

    db.prepare(`
      INSERT INTO payment_events (id, payment_id, reference, provider_name, event_type, signature_valid, raw_payload, processing_result)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `).run(uid(), paymentRow.id, paymentRow.reference, adapter.displayName, verified.eventType, rawBody.slice(0, 8000), `marked_${mappedStatus}`);

    return { statusCode: 200, body: { ok: true, status: mappedStatus } };
  }

  db.prepare(`
    INSERT INTO payment_events (id, payment_id, reference, provider_name, event_type, signature_valid, raw_payload, processing_result)
    VALUES (?, ?, ?, ?, ?, 1, ?, 'ignored_terminal_status')
  `).run(uid(), paymentRow.id, paymentRow.reference, adapter.displayName, verified.eventType, rawBody.slice(0, 8000));

  return { statusCode: 200, body: { ok: true, alreadyProcessed: true } };
}

export function createPaymentRouter(deps: PaymentRouterDeps): Router {
  const router = express.Router();
  const { requireAuth, requirePermission, requireAnyPermission, checkIdempotency, hydrateUserProfile } = deps;

  // --------------------------------------------------------------------------
  // PLANS (Public active read; Developer / plans.manage / tiers.manage write)
  // --------------------------------------------------------------------------
  router.get('/plans', (req: AuthedPaymentRequest, res: Response) => {
    const includeInactive = req.query.includeInactive === '1';
    const rows = db
      .prepare(
        includeInactive
          ? `SELECT * FROM plans ORDER BY sort_order ASC, price ASC`
          : `SELECT * FROM plans WHERE is_active = 1 ORDER BY sort_order ASC, price ASC`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      plans: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        price: Number(r.price),
        currency: r.currency,
        billingPeriod: r.billing_period,
        featureFlags: JSON.parse(String(r.feature_flags || '{}')),
        isActive: Boolean(r.is_active),
        sortOrder: Number(r.sort_order),
        updatedAt: r.updated_at,
      })),
    });
  });

  router.post(
    '/plans',
    requireAuth,
    requireAnyPermission(['plans.manage', 'tiers.manage']),
    checkIdempotency,
    (req: AuthedPaymentRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const name = sanitizeText(req.body?.name, 80);
      const slug = sanitizeText(req.body?.slug, 48)
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '_');
      const description = sanitizeText(req.body?.description, 400);
      const price = Number(req.body?.price);
      const currency = sanitizeText(req.body?.currency || 'ZMW', 8).toUpperCase() || 'ZMW';
      const billingPeriod = ['monthly', 'quarterly', 'yearly'].includes(req.body?.billingPeriod)
        ? req.body.billingPeriod
        : null;
      const sortOrder = Number.isFinite(Number(req.body?.sortOrder)) ? Number(req.body.sortOrder) : 10;
      const isActive = req.body?.isActive !== false;
      const featureFlags =
        req.body?.featureFlags && typeof req.body.featureFlags === 'object' ? req.body.featureFlags : {};

      if (!name || !slug || !description || Number.isNaN(price) || price < 0 || !billingPeriod) {
        res.status(400).json({ error: 'Provide a valid plan name, slug, description, ZMW price, and billing period.' });
        return;
      }

      const id = uid();
      try {
        db.prepare(`
          INSERT INTO plans (id, slug, name, description, price, currency, billing_period, feature_flags, is_active, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, slug, name, description, roundZmw(price), currency, billingPeriod, JSON.stringify(featureFlags), isActive ? 1 : 0, sortOrder);

        writePaymentAuditLog({
          actorUserId: req.authUser!.id,
          action: 'plan_created',
          newState: { id, slug, name, price, currency, billingPeriod, isActive },
          reason: sanitizeText(req.body?.reason, 300) || `Created plan ${name}`,
          ipAddress: ctx.ip,
        });

        res.status(201).json({ id });
      } catch {
        res.status(409).json({ error: 'A plan with that slug already exists.' });
      }
    }
  );

  router.put(
    '/plans/:id',
    requireAuth,
    requireAnyPermission(['plans.manage', 'tiers.manage']),
    (req: AuthedPaymentRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const existing = db.prepare(`SELECT * FROM plans WHERE id = ? LIMIT 1`).get(req.params.id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Plan not found.' });
        return;
      }

      const name = sanitizeText(req.body?.name ?? existing.name, 80);
      const description = sanitizeText(req.body?.description ?? existing.description, 400);
      const price = Number(req.body?.price ?? existing.price);
      const currency = sanitizeText(req.body?.currency ?? existing.currency, 8).toUpperCase() || 'ZMW';
      const billingPeriod = ['trial', 'monthly', 'quarterly', 'yearly'].includes(req.body?.billingPeriod)
        ? req.body.billingPeriod
        : String(existing.billing_period);
      const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : Boolean(existing.is_active);
      const sortOrder = Number.isFinite(Number(req.body?.sortOrder)) ? Number(req.body.sortOrder) : Number(existing.sort_order);
      const featureFlags =
        req.body?.featureFlags && typeof req.body.featureFlags === 'object'
          ? req.body.featureFlags
          : JSON.parse(String(existing.feature_flags || '{}'));

      if (!name || !description || Number.isNaN(price) || price < 0) {
        res.status(400).json({ error: 'Invalid plan price or details.' });
        return;
      }

      db.prepare(`
        UPDATE plans
        SET name = ?, description = ?, price = ?, currency = ?, billing_period = ?, feature_flags = ?, is_active = ?, sort_order = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(name, description, roundZmw(price), currency, billingPeriod, JSON.stringify(featureFlags), isActive ? 1 : 0, sortOrder, String(existing.id));

      // Keep Prompt 1 membership_tiers synced if slug matches
      if (['free_trial', 'standard', 'premium'].includes(String(existing.slug))) {
        db.prepare(`
          UPDATE membership_tiers
          SET name = ?, description = ?, monthly_fee_zmw = ?, feature_flags = ?, is_active = ?, updated_at = datetime('now')
          WHERE slug = ?
        `).run(name, description, roundZmw(price), JSON.stringify(featureFlags), isActive ? 1 : 0, String(existing.slug));
      }

      writePaymentAuditLog({
        actorUserId: req.authUser!.id,
        action: 'plan_updated',
        previousState: { name: existing.name, price: existing.price, isActive: Boolean(existing.is_active), billingPeriod: existing.billing_period },
        newState: { name, price: roundZmw(price), isActive, billingPeriod },
        reason: sanitizeText(req.body?.reason, 300) || `Updated plan ${name}`,
        ipAddress: ctx.ip,
      });

      res.json({ ok: true });
    }
  );

  // --------------------------------------------------------------------------
  // PAYMENT SETTINGS (Read safe settings; Developer updates provider/card/tax/grace)
  // --------------------------------------------------------------------------
  router.get('/payments/settings', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const settings = getPaymentSettings();
    const isDev = req.authUser!.roleSlug === 'developer';
    res.json({
      settings: {
        activeProvider: settings.activeProvider,
        aggregatorName: settings.aggregatorName,
        bankCardEnabled: settings.bankCardEnabled,
        gracePeriodDays: settings.gracePeriodDays,
        taxRatePercent: settings.taxRatePercent,
        platformFeeZmw: settings.platformFeeZmw,
        reconcileAfterMinutes: settings.reconcileAfterMinutes,
        updatedAt: settings.updatedAt,
        mockProviderSimulatedDown: isDev ? isMockProviderDown() : undefined,
        envConfigured: isDev ? settings.envConfigured : undefined,
      },
    });
  });

  router.put('/payments/settings', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can update payment provider settings.' });
      return;
    }

    const prev = getPaymentSettings();
    const activeProvider = req.body?.activeProvider === 'aggregator' ? 'aggregator' : 'mock';
    const aggregatorName = sanitizeText(req.body?.aggregatorName || prev.aggregatorName, 80) || 'ZamPay Sandbox (Mock)';
    const bankCardEnabled = Boolean(req.body?.bankCardEnabled);
    const gracePeriodDays = Math.min(30, Math.max(0, Math.round(Number(req.body?.gracePeriodDays ?? prev.gracePeriodDays))));
    const taxRatePercent = Math.min(50, Math.max(0, roundZmw(Number(req.body?.taxRatePercent ?? prev.taxRatePercent))));
    const platformFeeZmw = Math.max(0, roundZmw(Number(req.body?.platformFeeZmw ?? prev.platformFeeZmw)));
    const reconcileAfterMinutes = Math.min(60, Math.max(1, Math.round(Number(req.body?.reconcileAfterMinutes ?? prev.reconcileAfterMinutes))));

    db.prepare(`
      UPDATE payment_settings
      SET active_provider = ?, aggregator_name = ?, bank_card_enabled = ?, grace_period_days = ?,
          tax_rate_percent = ?, platform_fee_zmw = ?, reconcile_after_minutes = ?,
          updated_by = ?, updated_at = datetime('now')
      WHERE key = 'default'
    `).run(
      activeProvider,
      aggregatorName,
      bankCardEnabled ? 1 : 0,
      gracePeriodDays,
      taxRatePercent,
      platformFeeZmw,
      reconcileAfterMinutes,
      req.authUser!.id
    );

    writePaymentAuditLog({
      actorUserId: req.authUser!.id,
      action: 'payment_settings_updated',
      previousState: {
        activeProvider: prev.activeProvider,
        bankCardEnabled: prev.bankCardEnabled,
        gracePeriodDays: prev.gracePeriodDays,
        taxRatePercent: prev.taxRatePercent,
        platformFeeZmw: prev.platformFeeZmw,
      },
      newState: { activeProvider, bankCardEnabled, gracePeriodDays, taxRatePercent, platformFeeZmw },
      reason: 'Updated payment provider & billing settings',
      ipAddress: ctx.ip,
    });

    res.json({ settings: getPaymentSettings() });
  });

  // --------------------------------------------------------------------------
  // PROMO VALIDATION & CHECKOUT PREVIEW + INITIATE + LIVE STATUS + CANCEL
  // --------------------------------------------------------------------------
  router.post('/payments/preview', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const planId = sanitizeText(req.body?.planId, 80);
    const promoInput = sanitizePromoCode(req.body?.promoCode);

    const plan = db.prepare(`SELECT * FROM plans WHERE id = ? AND is_active = 1 LIMIT 1`).get(planId) as
      | {
          id: string;
          slug: string;
          name: string;
          price: number;
          currency: string;
          billing_period: 'trial' | 'monthly' | 'quarterly' | 'yearly';
        }
      | undefined;

    if (!plan || plan.billing_period === 'trial') {
      res.status(400).json({ error: 'Select an active paid plan to preview checkout.' });
      return;
    }

    interface PromoDbRow {
      id: string;
      code: string;
      description: string;
      discount_type: 'percent' | 'fixed_zmw';
      discount_value: number;
      max_uses: number;
      times_used: number;
      expires_at: string;
      is_active: number;
    }

    let promo: PromoDbRow | null = null;
    let promoError: string | null = null;

    if (promoInput) {
      const row = db
        .prepare(`SELECT * FROM promo_codes WHERE UPPER(code) = ? LIMIT 1`)
        .get(promoInput) as PromoDbRow | undefined;
      if (!row || !row.is_active) {
        promoError = 'Promo code not found or inactive.';
      } else if (new Date(row.expires_at).getTime() < Date.now()) {
        promoError = 'This promo code has expired.';
      } else if (row.times_used >= row.max_uses) {
        promoError = 'This promo code has reached its usage limit.';
      } else {
        promo = row;
      }
    }

    const settings = getPaymentSettings();
    const amounts = calculateCheckoutAmounts({ basePriceZmw: Number(plan.price), promo, settings });
    const period = computeProjectedEndDate(req.authUser!.id, plan.billing_period);
    const refundDoc = db
      .prepare(`SELECT version, title, risk_warning FROM legal_documents WHERE doc_type = 'refund' AND is_current = 1 LIMIT 1`)
      .get() as { version: string; title: string; risk_warning: string } | undefined;

    res.json({
      planId: plan.id,
      planName: plan.name,
      currency: plan.currency,
      billingPeriod: plan.billing_period,
      ...amounts,
      promoApplied: promo ? { code: promo.code, description: promo.description } : null,
      promoError,
      projectedStartDate: period.startDateIso,
      projectedEndDate: period.endDateIso,
      refundPolicyVersion: refundDoc?.version || '1.0-draft',
      taxRatePercent: settings.taxRatePercent,
    });
  });

  router.post('/payments/initiate', requireAuth, checkIdempotency, async (req: AuthedPaymentRequest, res: Response) => {
    if (!areSubscriptionsEnforced()) {
      res.status(409).json({
        error: 'Subscriptions are currently switched off. All features are open.',
      });
      return;
    }

    const ctx = extractClientContext(req);
    const userId = req.authUser!.id;

    // Rate limit checkout initiation per user (max 6 attempts per 10 mins)
    if (!checkRateLimit(`pay-init:${userId}`, 6, 10 * 60_000)) {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'payment_rate_limit',
        severity: 'medium',
        payloadSummary: { userId },
        alertTitle: `Payment attempt rate limit exceeded by user ${userId}`,
      });
      res.status(429).json({ error: 'Too many payment attempts. Please wait a few minutes before trying again.' });
      return;
    }

    const planId = sanitizeText(req.body?.planId, 80);
    const method = req.body?.method as PaymentMethodType;
    const rawPhone = sanitizeText(req.body?.phoneNumber, 30);
    const promoInput = sanitizePromoCode(req.body?.promoCode);
    const acceptedRefundPolicy = req.body?.acceptedRefundPolicy === true;

    if (!acceptedRefundPolicy) {
      res.status(400).json({ error: 'Please read and accept the Refund and Cancellation Policy before paying.' });
      return;
    }

    const settings = getPaymentSettings();

    if (method === 'bank_card') {
      if (!settings.bankCardEnabled) {
        res.status(400).json({ error: 'Bank card payments are coming soon. Please choose Airtel Money or MTN Mobile Money.' });
        return;
      }
      res.status(400).json({ error: 'Bank card processing adapter is not wired yet. Please use mobile money.' });
      return;
    }

    if (method !== 'airtel_money' && method !== 'mtn_money') {
      res.status(400).json({ error: 'Choose Airtel Money or MTN Mobile Money.' });
      return;
    }

    const phoneValidation = validateZambianMobileMoney(rawPhone, method);
    if (!phoneValidation.valid) {
      res.status(400).json({ error: phoneValidation.error });
      return;
    }

    const plan = db.prepare(`SELECT * FROM plans WHERE id = ? AND is_active = 1 LIMIT 1`).get(planId) as
      | {
          id: string;
          slug: string;
          name: string;
          price: number;
          currency: string;
          billing_period: 'trial' | 'monthly' | 'quarterly' | 'yearly';
        }
      | undefined;

    if (!plan || plan.billing_period === 'trial') {
      res.status(400).json({ error: 'Selected plan is unavailable or cannot be purchased directly.' });
      return;
    }

    interface PromoRow {
      id: string;
      code: string;
      discount_type: 'percent' | 'fixed_zmw';
      discount_value: number;
      max_uses: number;
      times_used: number;
      expires_at: string;
      is_active: number;
    }
    let promoRow: PromoRow | null = null;

    if (promoInput) {
      const found = db
        .prepare(`SELECT * FROM promo_codes WHERE UPPER(code) = ? LIMIT 1`)
        .get(promoInput) as PromoRow | undefined;
      if (!found || !found.is_active || new Date(found.expires_at).getTime() < Date.now() || found.times_used >= found.max_uses) {
        res.status(400).json({ error: 'The promo code entered is invalid, expired, or used up.' });
        return;
      }
      promoRow = found;
    }

    // Check suspicious patterns (non-blocking security log)
    detectPaymentSuspiciousActivity({
      userId,
      phoneNumber: phoneValidation.normalized,
      ip: ctx.ip,
      deviceFingerprint: ctx.deviceFingerprint,
      userAgent: ctx.userAgent,
    });

    const userRow = db
      .prepare(`SELECT full_name, google_email FROM user_accounts WHERE id = ? LIMIT 1`)
      .get(userId) as { full_name: string; google_email: string } | undefined;

    const refundDoc = db
      .prepare(`SELECT version FROM legal_documents WHERE doc_type = 'refund' AND is_current = 1 LIMIT 1`)
      .get() as { version: string } | undefined;

    const amounts = calculateCheckoutAmounts({ basePriceZmw: Number(plan.price), promo: promoRow, settings });
    const period = computeProjectedEndDate(userId, plan.billing_period);

    const paymentId = uid();
    const reference = generatePaymentReference();
    const expiresAtIso = new Date(Date.now() + 5 * 60_000).toISOString();
    const adapter = getPaymentProviderAdapter(settings.activeProvider, settings.aggregatorName);

    db.prepare(`
      INSERT INTO payments (
        id, reference, user_id, plan_id, promo_code_id, provider_name, payment_method, phone_number,
        base_amount_zmw, discount_amount_zmw, tax_amount_zmw, fee_amount_zmw, total_amount_zmw, currency,
        status, refund_policy_version, projected_end_date, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(
      paymentId,
      reference,
      userId,
      plan.id,
      promoRow?.id || null,
      adapter.displayName,
      method,
      phoneValidation.normalized,
      amounts.baseAmountZmw,
      amounts.discountAmountZmw,
      amounts.taxAmountZmw,
      amounts.feeAmountZmw,
      amounts.totalAmountZmw,
      plan.currency,
      refundDoc?.version || '1.0-draft',
      period.endDateIso,
      expiresAtIso
    );

    try {
      const appUrl = process.env.APP_URL || 'http://localhost:3000';
      const initResult = await adapter.initiatePayment({
        reference,
        amountZmw: amounts.totalAmountZmw,
        currency: plan.currency,
        method,
        phoneNumber: phoneValidation.normalized,
        customerEmail: userRow?.google_email || '',
        customerName: userRow?.full_name || 'Member',
        planName: plan.name,
        callbackUrl: `${appUrl.replace(/\/$/, '')}/api/webhooks/payments`,
      });

      db.prepare(`UPDATE payments SET provider_reference = ?, updated_at = datetime('now') WHERE id = ?`).run(
        initResult.providerReference,
        paymentId
      );

      logActivity(
        userId,
        'payment_initiated',
        'payments',
        { paymentId, reference, method, amountZmw: amounts.totalAmountZmw, provider: adapter.displayName },
        ctx.ip,
        ctx.deviceFingerprint
      );

      res.status(201).json({
        payment: {
          id: paymentId,
          reference,
          providerReference: initResult.providerReference,
          providerName: adapter.displayName,
          isMockSandbox: settings.activeProvider === 'mock',
          method,
          phoneNumber: phoneValidation.normalized,
          planName: plan.name,
          billingPeriod: plan.billing_period,
          ...amounts,
          currency: plan.currency,
          status: 'pending',
          projectedEndDate: period.endDateIso,
          expiresAt: expiresAtIso,
          instructions: initResult.instructions,
        },
      });
    } catch (err) {
      const friendlyMsg =
        err instanceof ProviderUnavailableError
          ? err.message
          : 'Mobile money gateway is temporarily unavailable. Your existing membership access has not changed.';

      db.prepare(
        `UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(friendlyMsg, paymentId);

      logErrorToDb(
        'payments.initiate',
        'error',
        err instanceof Error ? err.message : 'Payment initiation failed',
        err instanceof Error ? err.stack || null : null,
        { provider: adapter.displayName, reference, method, amountZmw: amounts.totalAmountZmw },
        userId
      );

      res.status(503).json({
        error: friendlyMsg,
        reference,
      });
    }
  });

  router.get('/payments/:id/status', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const payment = db
      .prepare(
        `SELECT p.*, pl.name as plan_name, pl.billing_period
         FROM payments p JOIN plans pl ON pl.id = p.plan_id
         WHERE p.id = ? LIMIT 1`
      )
      .get(req.params.id) as Record<string, unknown> | undefined;

    if (!payment) {
      res.status(404).json({ error: 'Payment not found.' });
      return;
    }

    const canViewAll = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('payments.read');
    if (payment.user_id !== req.authUser!.id && !canViewAll) {
      res.status(403).json({ error: 'You cannot inspect another member’s payment.' });
      return;
    }

    const receipt = db.prepare(`SELECT * FROM receipts WHERE payment_id = ? LIMIT 1`).get(String(payment.id)) as
      | Record<string, unknown>
      | undefined;

    res.json({
      payment: mapPaymentRow(payment),
      receipt: receipt ? mapReceiptRow(receipt) : null,
      user: payment.user_id === req.authUser!.id ? hydrateUserProfile(req.authUser!.id, req.authUser!.sessionId) : undefined,
    });
  });

  // Live SSE payment status stream (authenticated via Bearer header in fetch streaming)
  router.get('/payments/:id/stream', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const payment = db
      .prepare(`SELECT id, user_id, reference, status, failure_reason FROM payments WHERE id = ? LIMIT 1`)
      .get(req.params.id) as { id: string; user_id: string; reference: string; status: string; failure_reason: string | null } | undefined;

    if (!payment || (payment.user_id !== req.authUser!.id && req.authUser!.roleSlug !== 'developer')) {
      res.status(404).json({ error: 'Payment stream unavailable.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent({
      paymentId: payment.id,
      reference: payment.reference,
      status: payment.status,
      failureReason: payment.failure_reason,
    });

    const unsubscribe = subscribePaymentUpdates(payment.id, (payload) => {
      sendEvent(payload);
    });

    const heartbeat = setInterval(() => {
      res.write(`: heartbeat\n\n`);
    }, 15_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  });

  router.post('/payments/:id/cancel', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const payment = db
      .prepare(`SELECT id, user_id, reference, provider_reference, status FROM payments WHERE id = ? LIMIT 1`)
      .get(req.params.id) as
      | { id: string; user_id: string; reference: string; provider_reference: string | null; status: string }
      | undefined;

    if (!payment || payment.user_id !== req.authUser!.id) {
      res.status(404).json({ error: 'Payment not found.' });
      return;
    }
    if (payment.status !== 'pending') {
      res.status(400).json({ error: `Cannot cancel payment in '${payment.status}' status.` });
      return;
    }

    db.prepare(
      `UPDATE payments SET status = 'cancelled', failure_reason = 'Cancelled by member.', updated_at = datetime('now') WHERE id = ?`
    ).run(payment.id);

    if (payment.provider_reference) {
      setMockTransactionStatus(payment.provider_reference, 'cancelled', 'Cancelled by member.');
    }

    emitPaymentUpdate(payment.id, {
      paymentId: payment.id,
      reference: payment.reference,
      status: 'cancelled',
      failureReason: 'Cancelled by member.',
    });

    logActivity(req.authUser!.id, 'payment_cancelled', 'payments', { paymentId: payment.id, reference: payment.reference });
    res.json({ ok: true, status: 'cancelled' });
  });

  // Sandbox phone prompt trigger — signs & dispatches an authentic webhook on the server (only in mock mode)
  router.post('/payments/mock-simulate', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const settings = getPaymentSettings();
    if (settings.activeProvider !== 'mock') {
      res.status(403).json({ error: 'Sandbox simulation is only available when Mock Provider is active.' });
      return;
    }

    const paymentId = sanitizeText(req.body?.paymentId, 80);
    const outcome = req.body?.outcome;
    if (!['approve', 'fail', 'leave_pending_success'].includes(outcome)) {
      res.status(400).json({ error: 'Invalid sandbox simulation outcome.' });
      return;
    }

    const payment = db
      .prepare(`SELECT id, user_id, reference, provider_reference, total_amount_zmw, currency, status FROM payments WHERE id = ? LIMIT 1`)
      .get(paymentId) as
      | {
          id: string;
          user_id: string;
          reference: string;
          provider_reference: string | null;
          total_amount_zmw: number;
          currency: string;
          status: string;
        }
      | undefined;

    if (!payment || (payment.user_id !== req.authUser!.id && req.authUser!.roleSlug !== 'developer')) {
      res.status(404).json({ error: 'Payment not found.' });
      return;
    }

    if (outcome === 'leave_pending_success') {
      // Simulates a missed webhook where provider succeeded on handset, ready to test Reconciliation Job
      if (payment.provider_reference) {
        setMockTransactionStatus(
          payment.provider_reference,
          'succeeded',
          'Approved on phone (webhook simulated dropped for reconciliation test)'
        );
      }
      res.json({
        ok: true,
        message: 'Provider marked approved without sending webhook. Run Reconciliation Job to recover.',
      });
      return;
    }

    const status = outcome === 'approve' ? 'succeeded' : 'failed';
    if (payment.provider_reference) {
      setMockTransactionStatus(
        payment.provider_reference,
        status,
        outcome === 'approve' ? 'Confirmed via simulated USSD PIN' : 'Customer declined or insufficient mobile money funds'
      );
    }

    const payloadObj = {
      eventType: outcome === 'approve' ? 'payment.succeeded' : 'payment.failed',
      reference: payment.reference,
      providerReference: payment.provider_reference,
      status,
      amountZmw: payment.total_amount_zmw,
      currency: payment.currency,
      reason: outcome === 'fail' ? 'Insufficient mobile money balance or PIN rejected (Sandbox).' : undefined,
    };
    const rawBody = JSON.stringify(payloadObj);
    const signature = signWebhookPayload(rawBody);

    const result = processIncomingWebhook({ 'x-payment-signature': signature }, rawBody);
    res.status(result.statusCode).json(result.body);
  });

  // --------------------------------------------------------------------------
  // EXTERNAL PAYMENT WEBHOOK (Signature verified + idempotent + logged)
  // --------------------------------------------------------------------------
  router.post('/webhooks/payments', (req: Request, res: Response) => {
    try {
      const rawBody =
        typeof req.body === 'string'
          ? req.body
          : Buffer.isBuffer(req.body)
            ? req.body.toString('utf8')
            : JSON.stringify(req.body || {});
      const result = processIncomingWebhook(req.headers, rawBody);
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      logErrorToDb('payments.webhook', 'error', 'Unhandled webhook error', String(err), {});
      res.status(500).json({ error: 'Webhook processing error.' });
    }
  });

  // --------------------------------------------------------------------------
  // MEMBER: HISTORY, RECEIPTS, RENEWAL REMINDERS, REFUND REQUESTS
  // --------------------------------------------------------------------------
  router.get('/payments/my', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const userId = req.authUser!.id;
    const payments = db
      .prepare(
        `SELECT p.*, pl.name as plan_name, pl.billing_period
         FROM payments p JOIN plans pl ON pl.id = p.plan_id
         WHERE p.user_id = ? ORDER BY p.created_at DESC LIMIT 100`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const receipts = db
      .prepare(`SELECT * FROM receipts WHERE user_id = ? ORDER BY issued_at DESC LIMIT 100`)
      .all(userId) as Array<Record<string, unknown>>;

    const refunds = db
      .prepare(
        `SELECT r.*, p.reference as payment_reference
         FROM refunds r JOIN payments p ON p.id = r.payment_id
         WHERE r.user_id = ? ORDER BY r.created_at DESC`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const notifications = db
      .prepare(
        `SELECT id, reminder_type, title, message, channel_status, due_date, created_at
         FROM renewal_notifications
         WHERE user_id = ? AND channel_status <> 'dismissed'
         ORDER BY created_at DESC LIMIT 10`
      )
      .all(userId) as Array<Record<string, unknown>>;

    res.json({
      payments: payments.map(mapPaymentRow),
      receipts: receipts.map(mapReceiptRow),
      refunds: refunds.map(mapRefundRow),
      notifications: notifications.map((n) => ({
        id: n.id,
        reminderType: n.reminder_type,
        title: n.title,
        message: n.message,
        channelStatus: n.channel_status,
        dueDate: n.due_date,
        createdAt: n.created_at,
      })),
    });
  });

  router.post('/payments/my/notifications/:id/dismiss', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    db.prepare(`UPDATE renewal_notifications SET channel_status = 'dismissed' WHERE id = ? AND user_id = ?`).run(
      req.params.id,
      req.authUser!.id
    );
    res.json({ ok: true });
  });

  router.post('/refunds', requireAuth, checkIdempotency, (req: AuthedPaymentRequest, res: Response) => {
    const paymentId = sanitizeText(req.body?.paymentId, 80);
    const reason = sanitizeText(req.body?.reason, 600);
    if (reason.length < 10) {
      res.status(400).json({ error: 'Please explain why you are requesting a refund (minimum 10 characters).' });
      return;
    }

    const payment = db
      .prepare(`SELECT id, user_id, total_amount_zmw, currency, status FROM payments WHERE id = ? LIMIT 1`)
      .get(paymentId) as
      | { id: string; user_id: string; total_amount_zmw: number; currency: string; status: string }
      | undefined;

    if (!payment || payment.user_id !== req.authUser!.id) {
      res.status(404).json({ error: 'Payment record not found.' });
      return;
    }
    if (payment.status !== 'succeeded') {
      res.status(400).json({ error: 'Only completed payments are eligible for a refund request.' });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM refunds WHERE payment_id = ? AND status IN ('requested', 'approved', 'processed') LIMIT 1`)
      .get(payment.id);
    if (existing) {
      res.status(409).json({ error: 'A refund request for this payment already exists.' });
      return;
    }

    const refundId = uid();
    db.prepare(`
      INSERT INTO refunds (id, payment_id, user_id, amount_zmw, currency, reason, status)
      VALUES (?, ?, ?, ?, ?, ?, 'requested')
    `).run(refundId, payment.id, req.authUser!.id, payment.total_amount_zmw, payment.currency, reason);

    logActivity(req.authUser!.id, 'refund_requested', 'payments', { refundId, paymentId: payment.id });
    res.status(201).json({ id: refundId, status: 'requested' });
  });

  // --------------------------------------------------------------------------
  // ADMIN & STAFF (Permission-Based): PAYMENTS, SUBSCRIPTIONS, MANUAL CONTROL, REFUNDS
  // --------------------------------------------------------------------------
  router.get('/admin/payments', requireAuth, requirePermission('payments.read'), (req: AuthedPaymentRequest, res: Response) => {
    const status = sanitizeText(req.query.status, 30);
    const method = sanitizeText(req.query.method, 30);
    const planId = sanitizeText(req.query.planId, 80);
    const from = sanitizeText(req.query.from, 30);
    const to = sanitizeText(req.query.to, 30);
    const q = sanitizeText(req.query.q, 80).toLowerCase();

    const clauses: string[] = ['1=1'];
    const params: Array<string | number> = [];

    if (status && status !== 'all') {
      clauses.push('p.status = ?');
      params.push(status);
    }
    if (method && method !== 'all') {
      clauses.push('p.payment_method = ?');
      params.push(method);
    }
    if (planId && planId !== 'all') {
      clauses.push('p.plan_id = ?');
      params.push(planId);
    }
    if (from) {
      clauses.push('DATE(p.created_at) >= DATE(?)');
      params.push(from);
    }
    if (to) {
      clauses.push('DATE(p.created_at) <= DATE(?)');
      params.push(to);
    }
    if (q) {
      clauses.push('(LOWER(p.reference) LIKE ? OR LOWER(ua.full_name) LIKE ? OR LOWER(COALESCE(p.phone_number, \'\')) LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }

    const rows = db
      .prepare(
        `SELECT p.*, pl.name as plan_name, pl.billing_period,
                ua.full_name as user_name, ua.google_email as user_email
         FROM payments p
         JOIN plans pl ON pl.id = p.plan_id
         JOIN user_accounts ua ON ua.id = p.user_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY p.created_at DESC LIMIT 200`
      )
      .all(...params) as Array<Record<string, unknown>>;

    res.json({
      payments: rows.map((r) => ({
        ...mapPaymentRow(r),
        userName: r.user_name,
        userEmail: r.user_email,
      })),
    });
  });

  router.get(
    '/admin/subscriptions',
    requireAuth,
    requireAnyPermission(['payments.read', 'users.read']),
    (_req: AuthedPaymentRequest, res: Response) => {
      const rows = db
        .prepare(
          `SELECT ua.id as user_id, ua.full_name, ua.phone_number, ua.google_email,
                  s.id as sub_id, s.status as sub_status, s.start_date, s.end_date, s.grace_end_date, s.manual_note,
                  pl.id as plan_id, pl.name as plan_name, pl.billing_period,
                  m.status as trial_status, m.trial_end_at
           FROM user_accounts ua
           JOIN roles r ON r.id = ua.role_id
           LEFT JOIN subscriptions s ON s.user_id = ua.id
           LEFT JOIN plans pl ON pl.id = s.plan_id
           LEFT JOIN memberships m ON m.user_id = ua.id
           WHERE r.slug = 'member'
           ORDER BY COALESCE(s.updated_at, ua.created_at) DESC LIMIT 200`
        )
        .all() as Array<Record<string, unknown>>;

      res.json({
        subscriptions: rows.map((r) => ({
          userId: r.user_id,
          fullName: r.full_name,
          phoneNumber: r.phone_number,
          googleEmail: r.google_email,
          subscriptionId: r.sub_id || null,
          status: r.sub_status || r.trial_status || 'trialing',
          planId: r.plan_id || 'plan-free-trial',
          planName: r.plan_name || 'Free Trial (30 Days)',
          billingPeriod: r.billing_period || 'trial',
          startDate: r.start_date || null,
          endDate: r.end_date || r.trial_end_at || null,
          graceEndDate: r.grace_end_date || null,
          manualNote: r.manual_note || null,
        })),
      });
    }
  );

  router.post(
    '/admin/subscriptions/manual',
    requireAuth,
    requirePermission('payments.manage'),
    checkIdempotency,
    (req: AuthedPaymentRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const targetUserId = sanitizeText(req.body?.userId, 80);
      const planId = sanitizeText(req.body?.planId, 80);
      const days = Math.min(365, Math.max(1, Math.round(Number(req.body?.days || 30))));
      const reason = sanitizeText(req.body?.reason, 400);

      if (!targetUserId || !planId || reason.length < 5) {
        res.status(400).json({ error: 'Member, target plan, days (1-365), and a mandatory audit reason (min 5 chars) are required.' });
        return;
      }

      const targetUser = db.prepare(`SELECT id, full_name FROM user_accounts WHERE id = ? LIMIT 1`).get(targetUserId) as
        | { id: string; full_name: string }
        | undefined;
      const plan = db.prepare(`SELECT id, slug, name FROM plans WHERE id = ? LIMIT 1`).get(planId) as
        | { id: string; slug: string; name: string }
        | undefined;

      if (!targetUser || !plan) {
        res.status(404).json({ error: 'Member or plan not found.' });
        return;
      }

      const existingSub = db
        .prepare(`SELECT id, plan_id, status, end_date FROM subscriptions WHERE user_id = ? LIMIT 1`)
        .get(targetUserId) as { id: string; plan_id: string; status: string; end_date: string } | undefined;

      const now = new Date();
      const baseDate =
        existingSub && (existingSub.status === 'active' || existingSub.status === 'grace') && new Date(existingSub.end_date) > now
          ? new Date(existingSub.end_date)
          : now;
      const newEnd = new Date(baseDate.getTime() + days * 86_400_000).toISOString();

      if (existingSub) {
        db.prepare(`
          UPDATE subscriptions
          SET plan_id = ?, status = 'active', end_date = ?, grace_end_date = NULL, manual_note = ?, updated_at = datetime('now')
          WHERE user_id = ?
        `).run(plan.id, newEnd, reason, targetUserId);
      } else {
        db.prepare(`
          INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date, manual_note)
          VALUES (?, ?, ?, 'active', ?, ?, ?)
        `).run(uid(), targetUserId, plan.id, now.toISOString(), newEnd, reason);
      }

      const tierSlug = plan.slug.includes('premium') ? 'tier-premium' : 'tier-standard';
      db.prepare(`
        UPDATE memberships SET tier_id = ?, status = 'active', paid_until_at = ?, updated_at = datetime('now') WHERE user_id = ?
      `).run(tierSlug, newEnd, targetUserId);

      writePaymentAuditLog({
        actorUserId: req.authUser!.id,
        targetUserId,
        action: existingSub ? 'manual_subscription_extended' : 'manual_subscription_activated',
        previousState: existingSub ? { planId: existingSub.plan_id, status: existingSub.status, endDate: existingSub.end_date } : null,
        newState: { planId: plan.id, planName: plan.name, status: 'active', endDate: newEnd, addedDays: days },
        reason,
        ipAddress: ctx.ip,
      });

      res.json({ ok: true, endDate: newEnd });
    }
  );

  router.get(
    '/admin/refunds',
    requireAuth,
    requireAnyPermission(['refunds.manage', 'payments.read']),
    (_req: AuthedPaymentRequest, res: Response) => {
      const rows = db
        .prepare(
          `SELECT r.*, p.reference as payment_reference, p.payment_method, p.phone_number,
                  ua.full_name as user_name, ua.google_email as user_email
           FROM refunds r
           JOIN payments p ON p.id = r.payment_id
           JOIN user_accounts ua ON ua.id = r.user_id
           ORDER BY CASE r.status WHEN 'requested' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 150`
        )
        .all() as Array<Record<string, unknown>>;

      res.json({
        refunds: rows.map((r) => ({
          ...mapRefundRow(r),
          userName: r.user_name,
          userEmail: r.user_email,
          paymentMethod: r.payment_method,
          phoneNumber: r.phone_number,
        })),
      });
    }
  );

  router.post(
    '/admin/refunds/:id/handle',
    requireAuth,
    requirePermission('refunds.manage'),
    checkIdempotency,
    async (req: AuthedPaymentRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : null;
      const adminNotes = sanitizeText(req.body?.adminNotes, 500);

      if (!decision || adminNotes.length < 5) {
        res.status(400).json({ error: 'Select approve or reject and enter a mandatory audit reason (min 5 chars).' });
        return;
      }

      const refundRow = db
        .prepare(
          `SELECT r.*, p.reference, p.provider_reference, p.phone_number
           FROM refunds r JOIN payments p ON p.id = r.payment_id
           WHERE r.id = ? LIMIT 1`
        )
        .get(req.params.id) as
        | {
            id: string;
            payment_id: string;
            user_id: string;
            amount_zmw: number;
            currency: string;
            status: string;
            reference: string;
            provider_reference: string | null;
            phone_number: string | null;
          }
        | undefined;

      if (!refundRow) {
        res.status(404).json({ error: 'Refund request not found.' });
        return;
      }
      if (refundRow.status !== 'requested') {
        res.status(400).json({ error: `Refund request has already been ${refundRow.status}.` });
        return;
      }

      if (decision === 'reject') {
        db.prepare(`
          UPDATE refunds SET status = 'rejected', admin_notes = ?, handled_by = ?, handled_at = datetime('now') WHERE id = ?
        `).run(adminNotes, req.authUser!.id, refundRow.id);

        writePaymentAuditLog({
          actorUserId: req.authUser!.id,
          targetUserId: refundRow.user_id,
          action: 'refund_rejected',
          previousState: { status: 'requested', amountZmw: refundRow.amount_zmw },
          newState: { status: 'rejected' },
          reason: adminNotes,
          ipAddress: ctx.ip,
        });

        res.json({ ok: true, status: 'rejected' });
        return;
      }

      const settings = getPaymentSettings();
      const adapter = getPaymentProviderAdapter(settings.activeProvider, settings.aggregatorName);
      const result = await adapter.refund({
        reference: refundRow.reference,
        providerReference: refundRow.provider_reference,
        amountZmw: Number(refundRow.amount_zmw),
        currency: refundRow.currency,
        phoneNumber: refundRow.phone_number,
        reason: adminNotes,
      });

      const finalStatus = result.status === 'processed' ? 'processed' : 'failed';
      db.prepare(`
        UPDATE refunds
        SET status = ?, provider_refund_ref = ?, admin_notes = ?, handled_by = ?, handled_at = datetime('now')
        WHERE id = ?
      `).run(finalStatus, result.refundReference || null, `${adminNotes} (${result.message})`, req.authUser!.id, refundRow.id);

      if (finalStatus === 'processed') {
        db.prepare(`UPDATE payments SET status = 'refunded', updated_at = datetime('now') WHERE id = ?`).run(
          refundRow.payment_id
        );
      }

      writePaymentAuditLog({
        actorUserId: req.authUser!.id,
        targetUserId: refundRow.user_id,
        action: 'refund_processed',
        previousState: { status: 'requested', amountZmw: refundRow.amount_zmw },
        newState: { status: finalStatus, providerRefundRef: result.refundReference },
        reason: adminNotes,
        ipAddress: ctx.ip,
      });

      res.json({ ok: true, status: finalStatus, message: result.message });
    }
  );

  // --------------------------------------------------------------------------
  // DEVELOPER ONLY: REVENUE ANALYTICS, PROMO CODES, LOGS, CSV EXPORT & JOBS
  // --------------------------------------------------------------------------
  router.get('/developer/revenue', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can access the Revenue Dashboard.' });
      return;
    }

    const totals = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'succeeded' AND DATE(created_at) = DATE('now') THEN total_amount_zmw ELSE 0 END), 0) as daily_zmw,
           COALESCE(SUM(CASE WHEN status = 'succeeded' AND created_at >= datetime('now', '-7 days') THEN total_amount_zmw ELSE 0 END), 0) as weekly_zmw,
           COALESCE(SUM(CASE WHEN status = 'succeeded' AND created_at >= datetime('now', '-30 days') THEN total_amount_zmw ELSE 0 END), 0) as monthly_zmw,
           COALESCE(SUM(CASE WHEN status = 'succeeded' THEN total_amount_zmw ELSE 0 END), 0) as all_time_zmw,
           COALESCE(SUM(CASE WHEN status = 'refunded' THEN total_amount_zmw ELSE 0 END), 0) as refunded_zmw,
           COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count,
           COUNT(CASE WHEN status IN ('failed', 'expired') THEN 1 END) as failed_count,
           COUNT(CASE WHEN status = 'succeeded' THEN 1 END) as succeeded_count
         FROM payments`
      )
      .get() as Record<string, number>;

    const byPlan = db
      .prepare(
        `SELECT pl.name as label, COUNT(p.id) as tx_count, COALESCE(SUM(p.total_amount_zmw), 0) as total_zmw
         FROM plans pl
         LEFT JOIN payments p ON p.plan_id = pl.id AND p.status = 'succeeded'
         WHERE pl.billing_period <> 'trial'
         GROUP BY pl.id
         ORDER BY total_zmw DESC`
      )
      .all() as Array<{ label: string; tx_count: number; total_zmw: number }>;

    const byMethod = db
      .prepare(
        `SELECT payment_method as method, COUNT(*) as tx_count, COALESCE(SUM(total_amount_zmw), 0) as total_zmw
         FROM payments WHERE status = 'succeeded'
         GROUP BY payment_method`
      )
      .all() as Array<{ method: string; tx_count: number; total_zmw: number }>;

    const dailySeries = db
      .prepare(
        `SELECT DATE(created_at) as day, COALESCE(SUM(total_amount_zmw), 0) as total_zmw, COUNT(*) as tx_count
         FROM payments
         WHERE status = 'succeeded' AND created_at >= datetime('now', '-14 days')
         GROUP BY DATE(created_at)
         ORDER BY day ASC`
      )
      .all() as Array<{ day: string; total_zmw: number; tx_count: number }>;

    res.json({
      totals: {
        dailyZmw: Number(totals.daily_zmw || 0),
        weeklyZmw: Number(totals.weekly_zmw || 0),
        monthlyZmw: Number(totals.monthly_zmw || 0),
        allTimeZmw: Number(totals.all_time_zmw || 0),
        refundedZmw: Number(totals.refunded_zmw || 0),
        pendingCount: Number(totals.pending_count || 0),
        failedCount: Number(totals.failed_count || 0),
        succeededCount: Number(totals.succeeded_count || 0),
      },
      byPlan: byPlan.map((b) => ({ label: b.label, txCount: Number(b.tx_count), totalZmw: Number(b.total_zmw) })),
      byMethod: byMethod.map((m) => ({ method: m.method, txCount: Number(m.tx_count), totalZmw: Number(m.total_zmw) })),
      dailySeries: dailySeries.map((d) => ({ day: d.day, totalZmw: Number(d.total_zmw), txCount: Number(d.tx_count) })),
    });
  });

  router.get('/developer/payments/export.csv', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can export financial CSV reports.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT p.reference, p.created_at, ua.full_name, ua.google_email, p.phone_number,
                pl.name as plan_name, p.payment_method, p.base_amount_zmw, p.discount_amount_zmw,
                p.tax_amount_zmw, p.fee_amount_zmw, p.total_amount_zmw, p.currency, p.status, p.provider_name
         FROM payments p
         JOIN user_accounts ua ON ua.id = p.user_id
         JOIN plans pl ON pl.id = p.plan_id
         ORDER BY p.created_at DESC LIMIT 2000`
      )
      .all() as Array<Record<string, unknown>>;

    const headers = [
      'Reference',
      'Date',
      'Member',
      'Email',
      'MobileMoneyNumber',
      'Plan',
      'Method',
      'BaseZMW',
      'DiscountZMW',
      'TaxZMW',
      'FeeZMW',
      'TotalZMW',
      'Currency',
      'Status',
      'Provider',
    ];
    const lines = [headers.join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.reference,
          r.created_at,
          r.full_name,
          r.google_email,
          r.phone_number,
          r.plan_name,
          r.payment_method,
          r.base_amount_zmw,
          r.discount_amount_zmw,
          r.tax_amount_zmw,
          r.fee_amount_zmw,
          r.total_amount_zmw,
          r.currency,
          r.status,
          r.provider_name,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="xvii-payments-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(lines.join('\n'));
  });

  router.get('/developer/payment-events', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can inspect webhook and reconciliation logs.' });
      return;
    }

    const events = db
      .prepare(`SELECT * FROM payment_events ORDER BY received_at DESC LIMIT 100`)
      .all() as Array<Record<string, unknown>>;
    const reconciliations = db
      .prepare(`SELECT * FROM reconciliation_logs ORDER BY checked_at DESC LIMIT 100`)
      .all() as Array<Record<string, unknown>>;

    res.json({
      events: events.map((e) => ({
        id: e.id,
        paymentId: e.payment_id,
        reference: e.reference,
        providerName: e.provider_name,
        eventType: e.event_type,
        signatureValid: Boolean(e.signature_valid),
        rawPayload: e.raw_payload,
        processingResult: e.processing_result,
        receivedAt: e.received_at,
      })),
      reconciliations: reconciliations.map((r) => ({
        id: r.id,
        paymentId: r.payment_id,
        reference: r.reference,
        providerName: r.provider_name,
        previousStatus: r.previous_status,
        resolvedStatus: r.resolved_status,
        details: r.details,
        checkedAt: r.checked_at,
      })),
    });
  });

  router.get('/developer/promos', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can manage promo codes.' });
      return;
    }
    const rows = db.prepare(`SELECT * FROM promo_codes ORDER BY created_at DESC`).all() as Array<Record<string, unknown>>;
    res.json({
      promos: rows.map((p) => ({
        id: p.id,
        code: p.code,
        description: p.description,
        discountType: p.discount_type,
        discountValue: Number(p.discount_value),
        maxUses: Number(p.max_uses),
        timesUsed: Number(p.times_used),
        expiresAt: p.expires_at,
        isActive: Boolean(p.is_active),
        createdAt: p.created_at,
      })),
    });
  });

  router.post('/developer/promos', requireAuth, checkIdempotency, (req: AuthedPaymentRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can create promo codes.' });
      return;
    }

    const code = sanitizePromoCode(req.body?.code);
    const description = sanitizeText(req.body?.description, 200);
    const discountType = req.body?.discountType === 'fixed_zmw' ? 'fixed_zmw' : 'percent';
    const discountValue = roundZmw(Number(req.body?.discountValue));
    const maxUses = Math.max(1, Math.round(Number(req.body?.maxUses || 100)));
    const expiresAt = sanitizeText(req.body?.expiresAt, 40);

    if (!code || Number.isNaN(discountValue) || discountValue <= 0 || !expiresAt || Number.isNaN(new Date(expiresAt).getTime())) {
      res.status(400).json({ error: 'Provide a valid code, positive discount value, usage limit, and expiry date.' });
      return;
    }
    if (discountType === 'percent' && discountValue > 100) {
      res.status(400).json({ error: 'Percentage discount cannot exceed 100%.' });
      return;
    }

    const id = uid();
    try {
      db.prepare(`
        INSERT INTO promo_codes (id, code, description, discount_type, discount_value, max_uses, expires_at, is_active, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(id, code, description, discountType, discountValue, maxUses, new Date(expiresAt).toISOString(), req.authUser!.id);

      writePaymentAuditLog({
        actorUserId: req.authUser!.id,
        action: 'promo_created',
        newState: { code, discountType, discountValue, maxUses, expiresAt },
        reason: `Created promo code ${code}`,
        ipAddress: ctx.ip,
      });

      res.status(201).json({ id, code });
    } catch {
      res.status(409).json({ error: 'A promo code with that name already exists.' });
    }
  });

  router.put('/developer/promos/:id', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can update promo codes.' });
      return;
    }
    const isActive = Boolean(req.body?.isActive);
    db.prepare(`UPDATE promo_codes SET is_active = ?, updated_at = datetime('now') WHERE id = ?`).run(
      isActive ? 1 : 0,
      req.params.id
    );
    writePaymentAuditLog({
      actorUserId: req.authUser!.id,
      action: 'promo_toggled',
      newState: { promoId: req.params.id, isActive },
      reason: `Set promo code active=${isActive}`,
      ipAddress: ctx.ip,
    });
    res.json({ ok: true });
  });

  router.post('/developer/mock-provider-status', requireAuth, (req: AuthedPaymentRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can toggle sandbox outage simulation.' });
      return;
    }
    const down = Boolean(req.body?.down);
    setMockProviderDown(down);
    res.json({ mockProviderSimulatedDown: isMockProviderDown() });
  });

  // Scheduled Job triggers (callable by Developer UI or external Cron with CRON_JOB_SECRET)
  router.post('/developer/jobs/reconcile', async (req: AuthedPaymentRequest, res: Response, next: NextFunction) => {
    const cronSecret = process.env.CRON_JOB_SECRET;
    const providedCron = req.header('x-cron-secret');
    if (cronSecret && providedCron && cronSecret === providedCron) {
      const summary = await runReconciliationJob({ forceImmediate: Boolean(req.body?.forceImmediate) });
      res.json({ ok: true, ...summary });
      return;
    }
    requireAuth(req, res, async () => {
      if (req.authUser!.roleSlug !== 'developer') {
        res.status(403).json({ error: 'Only the Developer can manually run payment reconciliation.' });
        return;
      }
      try {
        const summary = await runReconciliationJob({ forceImmediate: Boolean(req.body?.forceImmediate) });
        res.json({ ok: true, ...summary });
      } catch (err) {
        next(err);
      }
    });
  });

  router.post('/developer/jobs/daily-check', (req: AuthedPaymentRequest, res: Response, next: NextFunction) => {
    const cronSecret = process.env.CRON_JOB_SECRET;
    const providedCron = req.header('x-cron-secret');
    if (cronSecret && providedCron && providedCron === cronSecret) {
      const summary = runDailySubscriptionCheckJob();
      res.json({ ok: true, ...summary });
      return;
    }
    requireAuth(req, res, () => {
      if (req.authUser!.roleSlug !== 'developer') {
        res.status(403).json({ error: 'Only the Developer can manually run daily subscription checks.' });
        return;
      }
      try {
        const summary = runDailySubscriptionCheckJob();
        res.json({ ok: true, ...summary });
      } catch (err) {
        next(err);
      }
    });
  });

  return router;
}

function mapPaymentRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    reference: r.reference,
    providerReference: r.provider_reference,
    userId: r.user_id,
    planId: r.plan_id,
    planName: r.plan_name,
    billingPeriod: r.billing_period,
    providerName: r.provider_name,
    method: r.payment_method,
    phoneNumber: r.phone_number,
    baseAmountZmw: Number(r.base_amount_zmw),
    discountAmountZmw: Number(r.discount_amount_zmw),
    taxAmountZmw: Number(r.tax_amount_zmw),
    feeAmountZmw: Number(r.fee_amount_zmw),
    totalAmountZmw: Number(r.total_amount_zmw),
    currency: r.currency,
    status: r.status,
    failureReason: r.failure_reason,
    refundPolicyVersion: r.refund_policy_version,
    projectedEndDate: r.projected_end_date,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapReceiptRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    receiptNumber: r.receipt_number,
    paymentId: r.payment_id,
    userId: r.user_id,
    planName: r.plan_name,
    billingPeriod: r.billing_period,
    paymentMethod: r.payment_method,
    phoneNumber: r.phone_number,
    subtotalZmw: Number(r.subtotal_zmw),
    discountZmw: Number(r.discount_zmw),
    taxZmw: Number(r.tax_zmw),
    feeZmw: Number(r.fee_zmw),
    totalZmw: Number(r.total_zmw),
    currency: r.currency,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    issuedAt: r.issued_at,
  };
}

function mapRefundRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    paymentId: r.payment_id,
    paymentReference: r.payment_reference,
    userId: r.user_id,
    amountZmw: Number(r.amount_zmw),
    currency: r.currency,
    reason: r.reason,
    status: r.status,
    providerRefundRef: r.provider_refund_ref,
    adminNotes: r.admin_notes,
    handledAt: r.handled_at,
    createdAt: r.created_at,
  };
}
