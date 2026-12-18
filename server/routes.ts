import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response, Router } from 'express';
import express from 'express';
import { randomInt } from 'node:crypto';
import { deliverOtp, deliverOtpByEmail } from './otp-delivery.ts';
import { db, getSupabaseAdmin, IS_CLOUDFLARE_WORKER, KYC_STORAGE_ROOT, uid } from './db.ts';
import {
  checkRateLimit,
  evaluateIpAndLocation,
  extractClientContext,
  generateSessionToken,
  generateSignedKycToken,
  getUserRoleAndPermissions,
  hashPassword,
  isBlocked,
  logActivity,
  logErrorToDb,
  recordAttackAndMaybeBlock,
  recordFailedLoginAttempt,
  sha256,
  verifyPassword,
  verifySessionTokenFormat,
  verifySignedKycToken,
} from './security.ts';
import {
  isValidEmail,
  isValidNrc,
  isValidPassword,
  isValidPhone,
  normalizeZambianPhone,
  sanitizeText,
} from './validators.ts';
import { createPaymentRouter } from './payments/routes.ts';
import { createLessonsRouter } from './lessons/routes.ts';
import { createSignalsRouter } from './signals/routes.ts';
import { createChatRouter } from './chat/routes.ts';
import { createStudyHelperRouter } from './study-helper.ts';
import { createLessonTutorRouter } from './lesson-tutor.ts';
import {
  areSubscriptionsEnforced,
  getSubscriptionSwitchState,
  setSubscriptionsEnforced,
} from './subscription-switch.ts';
import {
  clearSessionImpersonation,
  getActiveImpersonation,
  listImpersonationTargets,
  startImpersonation,
  stopImpersonation,
  type ImpersonationSummary,
} from './impersonation.ts';

interface AuthedRequest extends Request {
  authUser?: {
    id: string;
    sessionId: string;
    roleSlug: string;
    roleName: string;
    permissions: string[];
    realUserId?: string;
    realRoleSlug?: string;
    impersonation?: ImpersonationSummary | null;
  };
}

function hydrateUserProfile(
  userId: string,
  sessionId?: string,
  impersonation: ImpersonationSummary | null = null
) {
  const user = db
    .prepare(
      `SELECT ua.id, ua.full_name, ua.phone_number, ua.google_email, ua.nrc_number,
              ua.account_status, ua.theme_preference, ua.low_data_mode, ua.account_size_usd,
              ua.created_by, ua.last_login_at, ua.created_at
       FROM user_accounts ua WHERE ua.id = ?`
    )
    .get(userId) as
    | {
        id: string;
        full_name: string;
        phone_number: string;
        google_email: string;
        nrc_number: string | null;
        account_status: string;
        theme_preference: 'light' | 'dark' | 'system';
        low_data_mode: number | null;
        account_size_usd: number | null;
        created_by: string | null;
        last_login_at: string | null;
        created_at: string;
      }
    | undefined;

  if (!user) return null;

  const { roleSlug, roleName, permissions } = getUserRoleAndPermissions(userId);
  const consent = db
    .prepare(`SELECT id FROM kyc_consents WHERE user_id = ? ORDER BY consented_at DESC LIMIT 1`)
    .get(userId) as { id: string } | undefined;

  const kyc = db
    .prepare(`SELECT status, rejection_reason FROM kyc_submissions WHERE user_id = ? LIMIT 1`)
    .get(userId) as { status: 'pending' | 'approved' | 'rejected'; rejection_reason: string | null } | undefined;

  const membershipRow = db
    .prepare(
      `SELECT m.status, m.trial_start_at, m.trial_end_at, m.paid_until_at, mt.slug as tier_slug, mt.name as tier_name
       FROM memberships m
       JOIN membership_tiers mt ON mt.id = m.tier_id
       WHERE m.user_id = ? LIMIT 1`
    )
    .get(userId) as
    | {
        status: 'trialing' | 'active' | 'expired' | 'suspended';
        trial_start_at: string;
        trial_end_at: string;
        paid_until_at: string | null;
        tier_slug: string;
        tier_name: string;
      }
    | undefined;

  const subRow = db
    .prepare(
      `SELECT s.id, s.plan_id, s.status, s.start_date, s.end_date, s.grace_end_date,
              pl.slug as plan_slug, pl.name as plan_name, pl.billing_period, pl.feature_flags
       FROM subscriptions s
       JOIN plans pl ON pl.id = s.plan_id
       WHERE s.user_id = ? LIMIT 1`
    )
    .get(userId) as
    | {
        id: string;
        plan_id: string;
        status: 'active' | 'grace' | 'expired' | 'cancelled';
        start_date: string;
        end_date: string;
        grace_end_date: string | null;
        plan_slug: string;
        plan_name: string;
        billing_period: 'trial' | 'monthly' | 'quarterly' | 'yearly';
        feature_flags: string;
      }
    | undefined;

  let subscription: Record<string, unknown> | null = null;
  if (subRow) {
    const now = Date.now();
    const endMs = new Date(subRow.end_date).getTime();
    const graceEndMs = subRow.grace_end_date ? new Date(subRow.grace_end_date).getTime() : endMs;
    const daysRemaining = Math.max(0, Math.ceil((endMs - now) / 86_400_000));
    const graceDaysRemaining =
      subRow.status === 'grace' ? Math.max(0, Math.ceil((graceEndMs - now) / 86_400_000)) : 0;

    subscription = {
      id: subRow.id,
      planId: subRow.plan_id,
      planSlug: subRow.plan_slug,
      planName: subRow.plan_name,
      billingPeriod: subRow.billing_period,
      status: subRow.status,
      startDate: subRow.start_date,
      endDate: subRow.end_date,
      graceEndDate: subRow.grace_end_date,
      daysRemaining,
      graceDaysRemaining,
      featureFlags: JSON.parse(String(subRow.feature_flags || '{}')),
    };
  }

  const enforced = areSubscriptionsEnforced();

  let membership: Record<string, unknown> | null = null;
  if (membershipRow) {
    const now = Date.now();
    const trialEndMs = new Date(membershipRow.trial_end_at).getTime();
    const paidDaysLeft = subRow ? Math.max(0, Math.ceil((new Date(subRow.end_date).getTime() - now) / 86_400_000)) : 0;
    const trialDaysLeft = Math.max(0, Math.ceil((trialEndMs - now) / 86_400_000));
    let effectiveStatus = membershipRow.status;
    let isBlockedByTrial = false;

    if (subRow && (subRow.status === 'active' || subRow.status === 'grace')) {
      effectiveStatus = 'active';
      isBlockedByTrial = false;
    } else if (subRow && (subRow.status === 'expired' || subRow.status === 'cancelled')) {
      effectiveStatus = 'expired';
      isBlockedByTrial = enforced;
    } else {
      if (enforced && effectiveStatus === 'trialing' && trialEndMs < now) {
        effectiveStatus = 'expired';
        db.prepare(`UPDATE memberships SET status = 'expired', updated_at = datetime('now') WHERE user_id = ?`).run(userId);
      }
      if (enforced && (effectiveStatus === 'expired' || effectiveStatus === 'suspended')) {
        isBlockedByTrial = true;
      }
    }

    membership = {
      tierSlug: subRow ? subRow.plan_slug : membershipRow.tier_slug,
      tierName: subRow ? subRow.plan_name : membershipRow.tier_name,
      status: effectiveStatus,
      trialStartAt: membershipRow.trial_start_at,
      trialEndAt: subRow ? subRow.end_date : membershipRow.trial_end_at,
      daysRemaining: subRow ? paidDaysLeft : trialDaysLeft,
      isBlockedByTrial,
    };
  }

  const unreadRemindersRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM renewal_notifications WHERE user_id = ? AND channel_status <> 'dismissed'`)
    .get(userId) as { cnt: number };

  let locationStatus: 'allowed' | 'blocked' | 'gps_required' | 'pending' = 'pending';
  let locationReason: string | null = null;
  let lastLocationCheckId: string | null = null;

  if (sessionId) {
    const sess = db
      .prepare(
        `SELECT last_location_status, last_location_reason, last_location_check_id FROM user_sessions WHERE id = ?`
      )
      .get(sessionId) as
      | {
          last_location_status: 'allowed' | 'blocked' | 'gps_required' | 'pending';
          last_location_reason: string | null;
          last_location_check_id: string | null;
        }
      | undefined;
    if (sess) {
      locationStatus = sess.last_location_status;
      locationReason = sess.last_location_reason;
      lastLocationCheckId = sess.last_location_check_id;
    }
  }

  return {
    id: user.id,
    roleSlug,
    roleName,
    fullName: user.full_name,
    phoneNumber: user.phone_number,
    googleEmail: user.google_email,
    nrcNumber: user.nrc_number,
    accountStatus: user.account_status,
    themePreference: user.theme_preference || 'system',
    lowDataMode: Boolean(user.low_data_mode),
    accountSizeUsd: Number(user.account_size_usd || 500),
    createdBy: user.created_by,
    lastLoginAt: user.last_login_at,
    createdAt: user.created_at,
    permissions,
    hasConsent: Boolean(consent),
    kycStatus: kyc ? kyc.status : 'not_started',
    kycRejectionReason: kyc?.rejection_reason ?? null,
    membership,
    subscription,
    subscriptionsEnforced: enforced,
    renewalRemindersCount: Number(unreadRemindersRow?.cnt || 0),
    locationStatus,
    locationReason,
    lastLocationCheckId,
    impersonation,
  };
}

function getBearerUser(req: AuthedRequest) {
  const header = req.header('authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!verifySessionTokenFormat(token)) return null;
  const tokenHash = sha256(token);
  const nowIso = new Date().toISOString();
  const sess = db
    .prepare(
      `SELECT id, user_id, expires_at, revoked_at FROM user_sessions WHERE token_hash = ? LIMIT 1`
    )
    .get(tokenHash) as { id: string; user_id: string; expires_at: string; revoked_at: string | null } | undefined;

  if (!sess || sess.revoked_at || sess.expires_at < nowIso) return null;

  const userAccount = db
    .prepare(`SELECT account_status FROM user_accounts WHERE id = ?`)
    .get(sess.user_id) as { account_status: string } | undefined;

  if (!userAccount || userAccount.account_status !== 'active') return null;

  db.prepare(`UPDATE user_sessions SET last_seen_at = datetime('now') WHERE id = ?`).run(sess.id);

  const realRole = getUserRoleAndPermissions(sess.user_id);
  if (realRole.roleSlug === 'developer') {
    const imp = getActiveImpersonation(sess.id, sess.user_id);
    if (imp) {
      return {
        id: imp.targetUserId,
        sessionId: sess.id,
        roleSlug: imp.targetRoleSlug,
        roleName: imp.targetRoleName,
        permissions: imp.targetPermissions,
        realUserId: sess.user_id,
        realRoleSlug: 'developer',
        impersonation: {
          active: true as const,
          actorUserId: imp.actorUserId,
          actorName: imp.actorName,
          startedAt: imp.startedAt,
          expiresAt: imp.expiresAt,
        },
      };
    }
  }

  return {
    id: sess.user_id,
    sessionId: sess.id,
    roleSlug: realRole.roleSlug,
    roleName: realRole.roleName,
    permissions: realRole.permissions,
    realUserId: sess.user_id,
    realRoleSlug: realRole.roleSlug,
    impersonation: null,
  };
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const auth = getBearerUser(req);
  if (!auth) {
    res.status(401).json({ error: 'Your session has expired or is invalid. Please sign in again.' });
    return;
  }
  req.authUser = auth;
  next();
}

function requirePermission(permCode: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.authUser.roleSlug === 'developer' || req.authUser.permissions.includes(permCode)) {
      next();
      return;
    }
    const ctx = extractClientContext(req);
    recordAttackAndMaybeBlock({
      ipAddress: ctx.ip,
      deviceFingerprint: ctx.deviceFingerprint,
      userAgent: ctx.userAgent,
      endpoint: req.originalUrl,
      method: req.method,
      ruleTriggered: 'privilege_escalation',
      severity: 'high',
      payloadSummary: { userId: req.authUser.id, missingPermission: permCode },
      alertTitle: `Unauthorized permission attempt (${permCode})`,
    });
    res.status(403).json({ error: 'You do not have permission to perform this action.' });
  };
}

function requireAnyPermission(permCodes: string[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (
      req.authUser.roleSlug === 'developer' ||
      permCodes.some((code) => req.authUser!.permissions.includes(code))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: 'You do not have permission to perform this action.' });
  };
}

function checkIdempotency(req: AuthedRequest, res: Response, next: NextFunction): void {
  const key = req.header('x-idempotency-key')?.trim();
  if (!key || key.length > 128) {
    next();
    return;
  }
  const existing = db
    .prepare(`SELECT status_code, response_body FROM idempotency_keys WHERE key = ? LIMIT 1`)
    .get(key) as { status_code: number; response_body: string } | undefined;
  if (existing) {
    res.status(existing.status_code).json(JSON.parse(existing.response_body));
    return;
  }

  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.statusCode >= 200 && res.statusCode < 500) {
      try {
        db.prepare(
          `INSERT OR IGNORE INTO idempotency_keys (key, user_id, endpoint, status_code, response_body) VALUES (?, ?, ?, ?, ?)`
        ).run(key, req.authUser?.id || null, req.originalUrl, res.statusCode, JSON.stringify(body));
      } catch {
        // ignore cache write issues
      }
    }
    return origJson(body);
  }) as Response['json'];

  next();
}

function decodeAndValidateImageBase64(dataUrl: string): { buffer: Buffer; ext: 'jpg' | 'png' | 'webp'; mime: string } | null {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const mime = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length < 32 || buffer.length > 5 * 1024 * 1024) return null;

  // Magic byte verification
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (mime === 'image/jpeg' && isJpeg) return { buffer, ext: 'jpg', mime };
  if (mime === 'image/png' && isPng) return { buffer, ext: 'png', mime };
  if (mime === 'image/webp' && isWebp) return { buffer, ext: 'webp', mime };
  return null;
}

export function createFoundationRouter(): Router {
  const router = express.Router();

  // Blocklist enforcement middleware (Developer sessions remain recoverable in security panel)
  router.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    const ctx = extractClientContext(req);
    const maybeAuth = getBearerUser(req);
    if (maybeAuth?.roleSlug === 'developer') {
      next();
      return;
    }

    const blockStatus = isBlocked({ ip: ctx.ip, deviceFingerprint: ctx.deviceFingerprint });
    if (blockStatus.blocked) {
      res.status(403).json({
        error: 'Access has been temporarily restricted by automated security protections.',
        code: 'SECURITY_BLOCKED',
      });
      return;
    }

    if (!checkRateLimit(`global:${ctx.ip}`, 180, 60_000)) {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'rate_limit_burst',
        severity: 'high',
        autoBlockMinutes: 15,
        alertTitle: `Rapid request burst detected from ${ctx.ip}`,
      });
      res.status(429).json({ error: 'Too many requests. Please wait a moment before trying again.' });
      return;
    }
    next();
  });

  // --------------------------------------------------------------------------
  // DECOY API ENDPOINTS (Detect, Log, Block, Alert Only)
  // --------------------------------------------------------------------------
  const decoyPaths = ['/v1/internal/root-shell', '/admin/debug-dump', '/internal/export-users'];
  for (const dp of decoyPaths) {
    router.all(dp, (req: Request, res: Response) => {
      const ctx = extractClientContext(req);
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'decoy_endpoint',
        severity: 'critical',
        payloadSummary: { query: req.query },
        autoBlockMinutes: 1440, // 24h auto-block
        alertTitle: `Decoy endpoint probed: ${req.originalUrl}`,
      });
      res.status(404).json({ error: 'Not found.' });
    });
  }

  // --------------------------------------------------------------------------
  // AUTH & FIRST-RUN DEVELOPER BOOTSTRAP
  // --------------------------------------------------------------------------
  router.get('/auth/bootstrap-status', (_req: Request, res: Response) => {
    const devExists = db
      .prepare(
        `SELECT 1 FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE r.slug = 'developer' LIMIT 1`
      )
      .get();
    res.json({
      needsDeveloperSetup: !devExists,
      developerBootstrapRequiresSecret: Boolean(process.env.DEVELOPER_BOOTSTRAP_SECRET),
    });
  });

  router.post('/auth/bootstrap-developer', checkIdempotency, (req: Request, res: Response) => {
    const ctx = extractClientContext(req);
    const devExists = db
      .prepare(
        `SELECT 1 FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE r.slug = 'developer' LIMIT 1`
      )
      .get();
    if (devExists) {
      res.status(403).json({ error: 'A Developer super-admin account has already been initialized.' });
      return;
    }

    const requiredSecret = process.env.DEVELOPER_BOOTSTRAP_SECRET;
    if (requiredSecret && req.body?.bootstrapSecret !== requiredSecret) {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'invalid_developer_bootstrap',
        severity: 'high',
        alertTitle: 'Invalid Developer bootstrap secret attempted',
      });
      res.status(403).json({ error: 'Invalid bootstrap secret.' });
      return;
    }

    const fullName = sanitizeText(req.body?.fullName, 120);
    const phone = normalizeZambianPhone(sanitizeText(req.body?.phoneNumber, 30));
    const email = sanitizeText(req.body?.googleEmail, 254).toLowerCase();
    const password = String(req.body?.password || '');

    if (!fullName || !isValidPhone(phone) || !isValidEmail(email) || !isValidPassword(password)) {
      res.status(400).json({ error: 'Please provide a valid full name, phone number, email, and 8+ character password.' });
      return;
    }

    const userId = uid();
    const sessionId = uid();
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + 12 * 3600_000).toISOString();

    try {
      db.prepare(`
        INSERT INTO user_accounts (id, role_id, full_name, phone_number, phone_verified_at, google_email, email_verified_at, password_hash, last_login_at)
        VALUES (?, 'role-developer', ?, ?, datetime('now'), ?, datetime('now'), ?, datetime('now'))
      `).run(userId, fullName, phone, email, hashPassword(password));

      db.prepare(`
        INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, last_location_reason, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, 'allowed', 'Developer console session initialized.', ?)
      `).run(sessionId, userId, sha256(token), ctx.deviceFingerprint, ctx.userAgent, ctx.ip, expiresAt);

      logActivity(userId, 'developer_bootstrap', 'auth', { email }, ctx.ip, ctx.deviceFingerprint);
      res.status(201).json({ token, user: hydrateUserProfile(userId, sessionId) });
    } catch (err) {
      logErrorToDb('auth.bootstrap', 'error', 'Developer bootstrap failed', String(err), { email }, null);
      res.status(409).json({ error: 'Phone number or email is already registered.' });
    }
  });

  router.post('/auth/request-otp', async (req: Request, res: Response) => {
    const ctx = extractClientContext(req);
    const phone = normalizeZambianPhone(sanitizeText(req.body?.phoneNumber, 30));
    const purpose = req.body?.purpose === 'login' || req.body?.purpose === 'recovery' ? req.body.purpose : 'signup';
    const preferEmail = req.body?.preferChannel === 'email' && (purpose === 'login' || purpose === 'recovery');

    if (!isValidPhone(phone)) {
      res.status(400).json({ error: 'Please enter a valid Zambian phone number (e.g. +260 97 123 4567).' });
      return;
    }

    if (!checkRateLimit(`otp:${ctx.ip}:${phone}`, 5, 10 * 60_000)) {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'otp_rate_limit',
        severity: 'high',
        payloadSummary: { phone },
        autoBlockMinutes: 15,
        alertTitle: `OTP flooding detected for ${phone}`,
      });
      res.status(429).json({ error: 'Too many OTP requests. Please wait 10 minutes before requesting another code.' });
      return;
    }

    const phoneBlocked = isBlocked({ phone });
    if (phoneBlocked.blocked) {
      res.status(403).json({ error: 'This phone number is currently restricted from requesting codes.' });
      return;
    }

    const code = String(randomInt(100000, 1000000));
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const challengeId = uid();

    db.prepare('INSERT INTO otp_challenges (id, phone_number, purpose, otp_hash, expires_at, ip_address) VALUES (?, ?, ?, ?, ?, ?)')
      .run(challengeId, phone, purpose, sha256(code), expiresAt, ctx.ip);

    logActivity(null, 'otp_requested', 'auth', { phone, purpose }, ctx.ip, ctx.deviceFingerprint);

    // Email fallback address: for sign-up it is the email typed on the form; for login/recovery only the
    // address already stored on the account is used (never an address supplied with the request).
    let fallbackEmail = '';
    if (purpose === 'signup') {
      const typed = sanitizeText(req.body?.googleEmail, 200).toLowerCase();
      if (isValidEmail(typed)) fallbackEmail = typed;
    } else {
      const row = db.prepare('SELECT google_email FROM user_accounts WHERE phone_number = ? LIMIT 1').get(phone) as { google_email: string } | undefined;
      fallbackEmail = row?.google_email || '';
    }

    const env = process.env as Record<string, string | undefined>;
    if (preferEmail) {
      if (!fallbackEmail) {
        db.prepare("UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?").run(challengeId);
        res.json({
          sent: true,
          channel: 'email',
          message: 'If this number is registered, the code has been emailed to the address on file.',
        });
        return;
      }

      const emailProviderConfigured = Boolean(env.RESEND_API_KEY || env.NOTIFY_WEBHOOK);
      if (!emailProviderConfigured && process.env.NODE_ENV !== 'production') {
        res.json({ sent: true, channel: 'preview', message: 'Verification code generated (development preview).', previewOtp: code });
        return;
      }

      let emailResult: Awaited<ReturnType<typeof deliverOtpByEmail>>;
      try {
        emailResult = await deliverOtpByEmail(env, fallbackEmail, code);
      } catch {
        emailResult = { ok: false, smsTried: false };
      }

      if (!emailResult.ok) {
        db.prepare("UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?").run(challengeId);
        logActivity(null, 'otp_delivery_failed', 'auth', { phone, purpose, preferChannel: 'email', hadEmail: true }, ctx.ip, ctx.deviceFingerprint);
        res.status(503).json({
          error: 'We could not email your verification code right now. Please try sending the code by SMS instead.',
        });
        return;
      }

      logActivity(null, 'otp_delivered', 'auth', { phone, purpose, channel: 'email', preferChannel: 'email' }, ctx.ip, ctx.deviceFingerprint);
      res.json({
        sent: true,
        channel: 'email',
        maskedEmail: emailResult.maskedEmail,
        message: 'A 6-digit verification code has been emailed to ' + emailResult.maskedEmail + '.',
      });
      return;
    }

    const providerConfigured = Boolean((env.AT_USERNAME && env.AT_API_KEY) || env.RESEND_API_KEY || env.NOTIFY_WEBHOOK);
    if (!providerConfigured && process.env.NODE_ENV !== 'production') {
      // Local development only: no gateways wired in, so show the code in the UI.
      res.json({ sent: true, channel: 'preview', message: 'Verification code generated (development preview).', previewOtp: code });
      return;
    }

    let result: Awaited<ReturnType<typeof deliverOtp>>;
    try {
      result = await deliverOtp(env, phone, fallbackEmail, code);
    } catch {
      result = { ok: false, smsTried: true, smsFailed: 'delivery_error' };
    }

    if (!result.ok) {
      // Nothing was delivered: make sure the challenge cannot be used silently.
      db.prepare("UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?").run(challengeId);
      logActivity(null, 'otp_delivery_failed', 'auth', { phone, purpose, smsFailed: result.smsFailed || null, hadEmail: Boolean(fallbackEmail) }, ctx.ip, ctx.deviceFingerprint);
      res.status(503).json({
        error: fallbackEmail
          ? 'We could not send your verification code by SMS or email right now. Please try again later.'
          : 'We could not send your verification code by SMS right now. Enter your email address and try again, or try later.',
      });
      return;
    }

    logActivity(null, 'otp_delivered', 'auth', { phone, purpose, channel: result.channel, smsFailed: result.smsFailed || null }, ctx.ip, ctx.deviceFingerprint);
    res.json({
      sent: true,
      channel: result.channel,
      maskedEmail: result.channel === 'email' ? result.maskedEmail : undefined,
      message:
        result.channel === 'sms'
          ? 'A 6-digit verification code has been sent by SMS.'
          : 'We could not send an SMS, so the 6-digit code was emailed to ' + result.maskedEmail + '.',
    });
  });

  router.post('/auth/signup', checkIdempotency, async (req: Request, res: Response) => {
    const ctx = extractClientContext(req);
    const fullName = sanitizeText(req.body?.fullName, 120);
    const phone = normalizeZambianPhone(sanitizeText(req.body?.phoneNumber, 30));
    const email = sanitizeText(req.body?.googleEmail, 254).toLowerCase();
    const password = String(req.body?.password || '');
    const otpCode = sanitizeText(req.body?.otpCode, 10);

    if (!fullName || !isValidPhone(phone) || !isValidEmail(email) || !isValidPassword(password) || !/^\d{6}$/.test(otpCode)) {
      res.status(400).json({ error: 'Please complete all fields with a valid phone, email, 6-digit OTP, and 8+ character password.' });
      return;
    }

    const blocked = isBlocked({ ip: ctx.ip, deviceFingerprint: ctx.deviceFingerprint, phone, email });
    if (blocked.blocked) {
      res.status(403).json({ error: 'Registration is blocked for these account details.' });
      return;
    }

    // Verify OTP
    const challenge = db
      .prepare(
        `SELECT id, otp_hash, attempts, expires_at FROM otp_challenges
         WHERE phone_number = ? AND purpose = 'signup' AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(phone) as { id: string; otp_hash: string; attempts: number; expires_at: string } | undefined;

    if (!challenge || challenge.expires_at < new Date().toISOString() || challenge.attempts >= 5) {
      res.status(400).json({ error: 'Your verification code has expired or is invalid. Please request a new code.' });
      return;
    }

    if (challenge.otp_hash !== sha256(otpCode)) {
      db.prepare(`UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ?`).run(challenge.id);
      res.status(400).json({ error: 'Incorrect 6-digit verification code.' });
      return;
    }

    // Duplicate trial / account check before insert
    const duplicate = db
      .prepare(`SELECT id FROM user_accounts WHERE phone_number = ? OR google_email = ? LIMIT 1`)
      .get(phone, email) as { id: string } | undefined;

    if (duplicate) {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'duplicate_trial',
        severity: 'medium',
        payloadSummary: { phone, email },
        alertTitle: `Duplicate account / second trial attempt (${phone})`,
      });
      res.status(409).json({
        error: 'An account with this phone number or Google email already exists. Each person is limited to one 30-day free trial.',
      });
      return;
    }

    const userId = uid();
    const sessionId = uid();
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + 12 * 3600_000).toISOString();
    const trialEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();

    try {
      db.prepare(`UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?`).run(challenge.id);

      db.prepare(`
        INSERT INTO user_accounts (id, role_id, full_name, phone_number, phone_verified_at, google_email, email_verified_at, password_hash, last_login_at)
        VALUES (?, 'role-member', ?, ?, datetime('now'), ?, datetime('now'), ?, datetime('now'))
      `).run(userId, fullName, phone, email, hashPassword(password));

      db.prepare(`
        INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
        VALUES (?, ?, 'tier-free-trial', 'trialing', datetime('now'), ?)
      `).run(uid(), userId, trialEnd);

      const locEval = await evaluateIpAndLocation({
        ip: ctx.ip,
        cfCountry: ctx.cfCountry,
        cfThreatScore: ctx.cfThreatScore,
      });

      const locCheckId = uid();
      db.prepare(`
        INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, last_location_reason, last_location_check_id, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sessionId,
        userId,
        sha256(token),
        ctx.deviceFingerprint,
        ctx.userAgent,
        ctx.ip,
        locEval.result === 'require_gps' ? 'gps_required' : locEval.result === 'block' ? 'blocked' : 'allowed',
        locEval.reason,
        locCheckId,
        expiresAt
      );

      db.prepare(`
        INSERT INTO location_checks (id, user_id, session_id, ip_address, ip_country, ip_risk_score, is_vpn, is_proxy, is_tor, result, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        locCheckId,
        userId,
        sessionId,
        ctx.ip,
        locEval.ipCountry,
        locEval.ipRiskScore,
        locEval.isVpn ? 1 : 0,
        locEval.isProxy ? 1 : 0,
        locEval.isTor ? 1 : 0,
        locEval.result,
        locEval.reason
      );

      logActivity(userId, 'member_signup', 'auth', { email, phone }, ctx.ip, ctx.deviceFingerprint);
      res.status(201).json({ token, user: hydrateUserProfile(userId, sessionId) });
    } catch (err) {
      logErrorToDb('auth.signup', 'error', 'Member signup failed', String(err), { phone, email }, null);
      res.status(409).json({ error: 'Unable to complete registration. Details may already be registered.' });
    }
  });

  router.post('/auth/login', async (req: Request, res: Response) => {
    const ctx = extractClientContext(req);
    const identifier = sanitizeText(req.body?.identifier, 254); // phone or email
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const otpCode = sanitizeText(req.body?.otpCode, 10);

    if (!identifier || (!password && !otpCode)) {
      res.status(400).json({ error: 'Please enter your phone number or email along with your password or OTP code.' });
      return;
    }

    if (!checkRateLimit(`login:${ctx.ip}`, 20, 10 * 60_000)) {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'login_rate_limit',
        severity: 'high',
        autoBlockMinutes: 15,
        alertTitle: `Login rate limit exceeded from ${ctx.ip}`,
      });
      res.status(429).json({ error: 'Too many login attempts. Please wait 10 minutes.' });
      return;
    }

    const normalizedPhone = normalizeZambianPhone(identifier);
    const user = db
      .prepare(
        `SELECT ua.id, ua.password_hash, ua.phone_number, ua.account_status, r.slug as role_slug
         FROM user_accounts ua
         JOIN roles r ON r.id = ua.role_id
         WHERE ua.phone_number = ? OR LOWER(ua.google_email) = LOWER(?) LIMIT 1`
      )
      .get(normalizedPhone, identifier) as
      | { id: string; password_hash: string; phone_number: string; account_status: string; role_slug: string }
      | undefined;

    let validCreds = false;
    if (user && user.account_status === 'active') {
      if (password && verifyPassword(password, user.password_hash)) {
        validCreds = true;
      } else if (otpCode && /^\d{6}$/.test(otpCode)) {
        const challenge = db
          .prepare(
            `SELECT id, otp_hash, expires_at FROM otp_challenges
             WHERE phone_number = ? AND purpose = 'login' AND consumed_at IS NULL
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(user.phone_number) as { id: string; otp_hash: string; expires_at: string } | undefined;
        if (challenge && challenge.expires_at >= new Date().toISOString() && challenge.otp_hash === sha256(otpCode)) {
          db.prepare(`UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?`).run(challenge.id);
          validCreds = true;
        }
      }
    }

    if (!validCreds || !user) {
      const anomaly = recordFailedLoginAttempt(ctx.ip, identifier);
      if (anomaly) {
        recordAttackAndMaybeBlock({
          ipAddress: ctx.ip,
          deviceFingerprint: ctx.deviceFingerprint,
          userAgent: ctx.userAgent,
          endpoint: req.originalUrl,
          method: req.method,
          ruleTriggered: 'brute_force_login',
          severity: 'high',
          payloadSummary: { identifier },
          autoBlockMinutes: 30,
          alertTitle: `Repeated failed logins detected from ${ctx.ip}`,
        });
      }
      res.status(401).json({ error: 'Invalid credentials or expired verification code.' });
      return;
    }

    const sessionId = uid();
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + 12 * 3600_000).toISOString();

    let locStatus: 'allowed' | 'blocked' | 'gps_required' = 'allowed';
    let locReason = 'Developer console access verified.';
    let locCheckId: string | null = null;

    if (user.role_slug !== 'developer') {
      const locEval = await evaluateIpAndLocation({
        ip: ctx.ip,
        cfCountry: ctx.cfCountry,
        cfThreatScore: ctx.cfThreatScore,
      });
      locStatus = locEval.result === 'require_gps' ? 'gps_required' : locEval.result === 'block' ? 'blocked' : 'allowed';
      locReason = locEval.reason;
      locCheckId = uid();

      db.prepare(`
        INSERT INTO location_checks (id, user_id, session_id, ip_address, ip_country, ip_risk_score, is_vpn, is_proxy, is_tor, result, reason)
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        locCheckId,
        user.id,
        ctx.ip,
        locEval.ipCountry,
        locEval.ipRiskScore,
        locEval.isVpn ? 1 : 0,
        locEval.isProxy ? 1 : 0,
        locEval.isTor ? 1 : 0,
        locEval.result,
        locEval.reason
      );
    }

    db.prepare(`UPDATE user_accounts SET last_login_at = datetime('now') WHERE id = ?`).run(user.id);
    db.prepare(`
      INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, last_location_reason, last_location_check_id, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sessionId, user.id, sha256(token), ctx.deviceFingerprint, ctx.userAgent, ctx.ip, locStatus, locReason, locCheckId, expiresAt);

    if (locCheckId) {
      db.prepare(`UPDATE location_checks SET session_id = ? WHERE id = ?`).run(sessionId, locCheckId);
    }

    logActivity(user.id, 'user_login', 'auth', { role: user.role_slug, locStatus }, ctx.ip, ctx.deviceFingerprint);
    res.json({ token, user: hydrateUserProfile(user.id, sessionId) });
  });

  router.post('/auth/recover', (req: Request, res: Response) => {
    const ctx = extractClientContext(req);
    const phone = normalizeZambianPhone(sanitizeText(req.body?.phoneNumber, 30));
    const otpCode = sanitizeText(req.body?.otpCode, 10);
    const newPassword = String(req.body?.newPassword || '');

    if (!isValidPhone(phone) || !/^\d{6}$/.test(otpCode) || !isValidPassword(newPassword)) {
      res.status(400).json({ error: 'Provide a valid phone number, 6-digit OTP code, and an 8+ character password.' });
      return;
    }

    const challenge = db
      .prepare(
        `SELECT id, otp_hash, expires_at FROM otp_challenges
         WHERE phone_number = ? AND purpose = 'recovery' AND consumed_at IS NULL
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(phone) as { id: string; otp_hash: string; expires_at: string } | undefined;

    if (!challenge || challenge.expires_at < new Date().toISOString() || challenge.otp_hash !== sha256(otpCode)) {
      res.status(400).json({ error: 'Recovery code is invalid or expired.' });
      return;
    }

    const user = db.prepare(`SELECT id FROM user_accounts WHERE phone_number = ? LIMIT 1`).get(phone) as { id: string } | undefined;
    if (!user) {
      res.status(404).json({ error: 'No account found for that phone number.' });
      return;
    }

    db.prepare(`UPDATE otp_challenges SET consumed_at = datetime('now') WHERE id = ?`).run(challenge.id);
    db.prepare(`UPDATE user_accounts SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(hashPassword(newPassword), user.id);
    db.prepare(`UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ?`).run(user.id);

    logActivity(user.id, 'password_recovered', 'auth', {}, ctx.ip, ctx.deviceFingerprint);
    res.json({ recovered: true, message: 'Password updated. Please sign in with your new password.' });
  });

  router.post('/auth/logout', requireAuth, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    const realActorId = req.authUser!.realUserId || req.authUser!.id;
    clearSessionImpersonation(req.authUser!.sessionId);
    db.prepare(`UPDATE user_sessions SET revoked_at = datetime('now') WHERE id = ?`).run(req.authUser!.sessionId);
    logActivity(realActorId, 'user_logout', 'auth', {}, ctx.ip, ctx.deviceFingerprint);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    const profile = hydrateUserProfile(
      req.authUser!.id,
      req.authUser!.sessionId,
      req.authUser!.impersonation ?? null
    );
    if (!profile) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    res.json({ user: profile });
  });

  // --------------------------------------------------------------------------
  // LOCATION & VPN VERIFICATION + APPEALS + COUNTRIES
  // --------------------------------------------------------------------------
  router.post('/location/check', requireAuth, async (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    const gpsLat = typeof req.body?.lat === 'number' ? req.body.lat : undefined;
    const gpsLng = typeof req.body?.lng === 'number' ? req.body.lng : undefined;
    const isMockLocation = Boolean(req.body?.isMockLocation);
    const permissionRefused = Boolean(req.body?.permissionRefused);

    if (req.authUser!.roleSlug === 'developer' || req.authUser!.realRoleSlug === 'developer') {
      res.json({
        user: hydrateUserProfile(
          req.authUser!.id,
          req.authUser!.sessionId,
          req.authUser!.impersonation ?? null
        ),
      });
      return;
    }

    if (permissionRefused) {
      const checkId = uid();
      const reason = 'Location permission was declined. Regional verification is required to protect platform compliance in Zambia.';
      db.prepare(`
        INSERT INTO location_checks (id, user_id, session_id, ip_address, result, reason)
        VALUES (?, ?, ?, ?, 'block', ?)
      `).run(checkId, req.authUser!.id, req.authUser!.sessionId, ctx.ip, reason);

      db.prepare(`
        UPDATE user_sessions SET last_location_status = 'blocked', last_location_reason = ?, last_location_check_id = ?
        WHERE id = ?
      `).run(reason, checkId, req.authUser!.sessionId);

      res.json({ user: hydrateUserProfile(req.authUser!.id, req.authUser!.sessionId) });
      return;
    }

    const prevSess = db
      .prepare(`SELECT last_known_lat, last_known_lng, last_seen_at FROM user_sessions WHERE id = ?`)
      .get(req.authUser!.sessionId) as
      | { last_known_lat: number | null; last_known_lng: number | null; last_seen_at: string | null }
      | undefined;

    const evalRes = await evaluateIpAndLocation({
      ip: ctx.ip,
      cfCountry: ctx.cfCountry,
      cfThreatScore: ctx.cfThreatScore,
      gpsLat,
      gpsLng,
      isMockLocation,
      previousLat: prevSess?.last_known_lat,
      previousLng: prevSess?.last_known_lng,
      previousSeenAt: prevSess?.last_seen_at,
    });

    const checkId = uid();
    db.prepare(`
      INSERT INTO location_checks (id, user_id, session_id, ip_address, ip_country, ip_risk_score, is_vpn, is_proxy, is_tor, gps_lat, gps_lng, gps_country, is_mock_location, result, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      checkId,
      req.authUser!.id,
      req.authUser!.sessionId,
      ctx.ip,
      evalRes.ipCountry,
      evalRes.ipRiskScore,
      evalRes.isVpn ? 1 : 0,
      evalRes.isProxy ? 1 : 0,
      evalRes.isTor ? 1 : 0,
      gpsLat ?? null,
      gpsLng ?? null,
      evalRes.gpsCountry,
      isMockLocation ? 1 : 0,
      evalRes.result,
      evalRes.reason
    );

    const status = evalRes.result === 'require_gps' ? 'gps_required' : evalRes.result === 'block' ? 'blocked' : 'allowed';
    db.prepare(`
      UPDATE user_sessions
      SET last_known_lat = COALESCE(?, last_known_lat),
          last_known_lng = COALESCE(?, last_known_lng),
          last_known_country = COALESCE(?, last_known_country),
          last_location_status = ?,
          last_location_reason = ?,
          last_location_check_id = ?
      WHERE id = ?
    `).run(
      gpsLat ?? null,
      gpsLng ?? null,
      evalRes.gpsCountry || evalRes.ipCountry,
      status,
      evalRes.reason,
      checkId,
      req.authUser!.sessionId
    );

    logActivity(
      req.authUser!.id,
      'location_check',
      'location',
      { status, ipCountry: evalRes.ipCountry, gpsCountry: evalRes.gpsCountry },
      ctx.ip,
      ctx.deviceFingerprint
    );

    res.json({ user: hydrateUserProfile(req.authUser!.id, req.authUser!.sessionId) });
  });

  router.post('/location/appeal', requireAuth, checkIdempotency, (req: AuthedRequest, res: Response) => {
    const message = sanitizeText(req.body?.message, 1000);
    if (message.length < 10) {
      res.status(400).json({ error: 'Please explain why you believe this location block was an error (minimum 10 characters).' });
      return;
    }

    const user = db
      .prepare(`SELECT google_email FROM user_accounts WHERE id = ?`)
      .get(req.authUser!.id) as { google_email: string } | undefined;
    const sess = db
      .prepare(`SELECT last_location_check_id FROM user_sessions WHERE id = ?`)
      .get(req.authUser!.sessionId) as { last_location_check_id: string | null } | undefined;

    const appealId = uid();
    db.prepare(`
      INSERT INTO location_appeals (id, user_id, location_check_id, contact_email, message)
      VALUES (?, ?, ?, ?, ?)
    `).run(appealId, req.authUser!.id, sess?.last_location_check_id || null, user?.google_email || '', message);

    logActivity(req.authUser!.id, 'location_appeal_submitted', 'location', { appealId });
    res.status(201).json({ id: appealId, status: 'open', message: 'Your appeal ticket has been submitted for Admin review.' });
  });

  router.get('/location/countries', requireAuth, (_req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(`SELECT country_code, country_name, min_lat, max_lat, min_lng, max_lng, is_enabled FROM allowed_countries ORDER BY country_name`)
      .all() as Array<{
      country_code: string;
      country_name: string;
      min_lat: number;
      max_lat: number;
      min_lng: number;
      max_lng: number;
      is_enabled: number;
    }>;

    res.json({
      countries: rows.map((r) => ({
        countryCode: r.country_code,
        countryName: r.country_name,
        minLat: r.min_lat,
        maxLat: r.max_lat,
        minLng: r.min_lng,
        maxLng: r.max_lng,
        isEnabled: Boolean(r.is_enabled),
      })),
    });
  });

  router.put('/location/countries/:code', requireAuth, requirePermission('location.manage'), (req: AuthedRequest, res: Response) => {
    const code = sanitizeText(req.params.code, 2).toUpperCase();
    const countryName = sanitizeText(req.body?.countryName, 80);
    const minLat = Number(req.body?.minLat);
    const maxLat = Number(req.body?.maxLat);
    const minLng = Number(req.body?.minLng);
    const maxLng = Number(req.body?.maxLng);
    const isEnabled = Boolean(req.body?.isEnabled);

    if (!/^[A-Z]{2}$/.test(code) || !countryName || Number.isNaN(minLat) || Number.isNaN(maxLat) || Number.isNaN(minLng) || Number.isNaN(maxLng)) {
      res.status(400).json({ error: 'Invalid country configuration values.' });
      return;
    }

    db.prepare(`
      INSERT INTO allowed_countries (country_code, country_name, min_lat, max_lat, min_lng, max_lng, is_enabled, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(country_code) DO UPDATE SET
        country_name = excluded.country_name,
        min_lat = excluded.min_lat,
        max_lat = excluded.max_lat,
        min_lng = excluded.min_lng,
        max_lng = excluded.max_lng,
        is_enabled = excluded.is_enabled,
        updated_at = datetime('now')
    `).run(code, countryName, minLat, maxLat, minLng, maxLng, isEnabled ? 1 : 0);

    logActivity(req.authUser!.id, 'allowed_country_updated', 'location', { code, isEnabled });
    res.json({ ok: true });
  });

  router.get('/location/appeals', requireAuth, requirePermission('location.manage'), (_req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(
        `SELECT la.id, la.user_id, la.contact_email, la.message, la.status, la.admin_notes, la.created_at,
                lc.ip_address, lc.ip_country, lc.reason
         FROM location_appeals la
         LEFT JOIN location_checks lc ON lc.id = la.location_check_id
         ORDER BY la.created_at DESC LIMIT 100`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      appeals: rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        contactEmail: r.contact_email,
        message: r.message,
        status: r.status,
        adminNotes: r.admin_notes,
        createdAt: r.created_at,
        ipAddress: r.ip_address,
        ipCountry: r.ip_country,
        reason: r.reason,
      })),
    });
  });

  router.post('/location/appeals/:id/review', requireAuth, requirePermission('location.manage'), (req: AuthedRequest, res: Response) => {
    const status = req.body?.status === 'approved' ? 'approved' : req.body?.status === 'rejected' ? 'rejected' : null;
    const adminNotes = sanitizeText(req.body?.adminNotes, 500);
    if (!status) {
      res.status(400).json({ error: 'Invalid appeal review decision.' });
      return;
    }

    const appeal = db.prepare(`SELECT id, user_id FROM location_appeals WHERE id = ?`).get(req.params.id) as
      | { id: string; user_id: string | null }
      | undefined;
    if (!appeal) {
      res.status(404).json({ error: 'Appeal ticket not found.' });
      return;
    }

    db.prepare(`
      UPDATE location_appeals SET status = ?, admin_notes = ?, reviewed_by = ?, reviewed_at = datetime('now')
      WHERE id = ?
    `).run(status, adminNotes || null, req.authUser!.id, appeal.id);

    if (status === 'approved' && appeal.user_id) {
      db.prepare(`
        UPDATE user_sessions
        SET last_location_status = 'allowed', last_location_reason = 'Manual location appeal approved by Admin.'
        WHERE user_id = ? AND revoked_at IS NULL
      `).run(appeal.user_id);
    }

    logActivity(req.authUser!.id, 'location_appeal_reviewed', 'location', { appealId: appeal.id, status });
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // KYC & CONSENT + PRIVATE STORAGE + SIGNED URLS
  // --------------------------------------------------------------------------
  router.post('/kyc/consent', requireAuth, checkIdempotency, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    const acceptedKyc = req.body?.acceptedKyc === true;
    const acceptedLocation = req.body?.acceptedLocation === true;
    const version = sanitizeText(req.body?.consentTextVersion, 32) || '1.0-draft';

    if (!acceptedKyc || !acceptedLocation) {
      res.status(400).json({ error: 'Explicit consent for both identity verification and location checks is required.' });
      return;
    }

    const consentId = uid();
    db.prepare(`
      INSERT INTO kyc_consents (id, user_id, consent_text_version, accepted_kyc_collection, accepted_location_collection, ip_address)
      VALUES (?, ?, ?, 1, 1, ?)
    `).run(consentId, req.authUser!.id, version, ctx.ip);

    logActivity(req.authUser!.id, 'kyc_consent_accepted', 'kyc', { version }, ctx.ip, ctx.deviceFingerprint);
    res.status(201).json({ consentId, user: hydrateUserProfile(req.authUser!.id, req.authUser!.sessionId) });
  });

  router.post('/kyc/submit', requireAuth, checkIdempotency, async (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    const consent = db
      .prepare(`SELECT id FROM kyc_consents WHERE user_id = ? ORDER BY consented_at DESC LIMIT 1`)
      .get(req.authUser!.id) as { id: string } | undefined;

    if (!consent) {
      res.status(400).json({ error: 'You must accept the KYC and location privacy consent before submitting documents.' });
      return;
    }

    const fullName = sanitizeText(req.body?.fullName, 120);
    const nrcNumber = sanitizeText(req.body?.nrcNumber, 20);
    const nrcFront = decodeAndValidateImageBase64(req.body?.nrcFrontDataUrl);
    const nrcBack = decodeAndValidateImageBase64(req.body?.nrcBackDataUrl);
    const selfie = decodeAndValidateImageBase64(req.body?.selfieDataUrl);

    if (!fullName || !isValidNrc(nrcNumber)) {
      res.status(400).json({ error: 'Enter your full legal name and a valid Zambian NRC number (format: 123456/10/1).' });
      return;
    }
    if (!nrcFront || !nrcBack || !selfie) {
      res.status(400).json({ error: 'Upload valid JPEG, PNG, or WebP images (under 5 MB each) for NRC front, NRC back, and selfie.' });
      return;
    }

    // Enforce unique NRC across all users
    const existingNrc = db
      .prepare(`SELECT user_id FROM kyc_submissions WHERE nrc_number = ? AND user_id <> ? LIMIT 1`)
      .get(nrcNumber, req.authUser!.id) as { user_id: string } | undefined;

    if (existingNrc) {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'duplicate_nrc_trial',
        severity: 'high',
        payloadSummary: { nrcNumber, attemptingUserId: req.authUser!.id },
        alertTitle: `Duplicate NRC submission blocked (${nrcNumber})`,
      });
      res.status(409).json({
        error: 'This National Registration Card (NRC) number is already linked to another account. Duplicate free trials are not permitted.',
      });
      return;
    }

    if (IS_CLOUDFLARE_WORKER && !getSupabaseAdmin()) {
      // No durable private disk on Cloudflare Workers: refuse rather than silently losing ID documents
      logErrorToDb('kyc.storage', 'error', 'Supabase Storage is not configured (SUPABASE_SERVICE_ROLE_KEY missing)', null, {}, req.authUser!.id);
      res.status(503).json({ error: 'Secure document storage is being configured. Please try again later.' });
      return;
    }

    const userFolder = path.join(KYC_STORAGE_ROOT, req.authUser!.id);
    if (!fs.existsSync(userFolder)) {
      fs.mkdirSync(userFolder, { recursive: true });
    }

    const stamp = Date.now();
    const frontPath = `${req.authUser!.id}/nrc_front_${stamp}.${nrcFront.ext}`;
    const backPath = `${req.authUser!.id}/nrc_back_${stamp}.${nrcBack.ext}`;
    const selfiePath = `${req.authUser!.id}/selfie_${stamp}.${selfie.ext}`;

    // Store in private Supabase Storage bucket if configured, otherwise private local directory
    const supabase = getSupabaseAdmin();
    if (supabase) {
      await supabase.storage.from('kyc-documents').upload(frontPath, nrcFront.buffer, { contentType: nrcFront.mime, upsert: true });
      await supabase.storage.from('kyc-documents').upload(backPath, nrcBack.buffer, { contentType: nrcBack.mime, upsert: true });
      await supabase.storage.from('kyc-documents').upload(selfiePath, selfie.buffer, { contentType: selfie.mime, upsert: true });
    } else {
      fs.writeFileSync(path.join(KYC_STORAGE_ROOT, frontPath), nrcFront.buffer);
      fs.writeFileSync(path.join(KYC_STORAGE_ROOT, backPath), nrcBack.buffer);
      fs.writeFileSync(path.join(KYC_STORAGE_ROOT, selfiePath), selfie.buffer);
    }

    db.prepare(`UPDATE user_accounts SET full_name = ?, nrc_number = ?, updated_at = datetime('now') WHERE id = ?`).run(
      fullName,
      nrcNumber,
      req.authUser!.id
    );

    db.prepare(`
      INSERT INTO kyc_submissions (id, user_id, consent_id, full_name, nrc_number, nrc_front_path, nrc_back_path, selfie_path, status, rejection_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL)
      ON CONFLICT(user_id) DO UPDATE SET
        consent_id = excluded.consent_id,
        full_name = excluded.full_name,
        nrc_number = excluded.nrc_number,
        nrc_front_path = excluded.nrc_front_path,
        nrc_back_path = excluded.nrc_back_path,
        selfie_path = excluded.selfie_path,
        status = 'pending',
        rejection_reason = NULL,
        submitted_at = datetime('now'),
        updated_at = datetime('now')
    `).run(uid(), req.authUser!.id, consent.id, fullName, nrcNumber, frontPath, backPath, selfiePath);

    logActivity(req.authUser!.id, 'kyc_submitted', 'kyc', { nrcNumber }, ctx.ip, ctx.deviceFingerprint);
    res.status(201).json({ user: hydrateUserProfile(req.authUser!.id, req.authUser!.sessionId) });
  });

  router.get('/kyc/submissions', requireAuth, requirePermission('kyc.review'), (_req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(
        `SELECT ks.id, ks.user_id, ks.full_name, ks.nrc_number, ks.status, ks.rejection_reason,
                ks.submitted_at, ks.reviewed_at, ua.phone_number, ua.google_email,
                kc.consented_at, kc.consent_text_version
         FROM kyc_submissions ks
         JOIN user_accounts ua ON ua.id = ks.user_id
         JOIN kyc_consents kc ON kc.id = ks.consent_id
         ORDER BY CASE ks.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, ks.submitted_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      submissions: rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        fullName: r.full_name,
        phoneNumber: r.phone_number,
        googleEmail: r.google_email,
        nrcNumber: r.nrc_number,
        status: r.status,
        rejectionReason: r.rejection_reason,
        submittedAt: r.submitted_at,
        reviewedAt: r.reviewed_at,
        consentedAt: r.consented_at,
        consentVersion: r.consent_text_version,
      })),
    });
  });

  router.get('/kyc/submissions/:id/signed-urls', requireAuth, requirePermission('kyc.review'), async (req: AuthedRequest, res: Response) => {
    const row = db
      .prepare(`SELECT nrc_front_path, nrc_back_path, selfie_path FROM kyc_submissions WHERE id = ?`)
      .get(req.params.id) as { nrc_front_path: string; nrc_back_path: string; selfie_path: string } | undefined;

    if (!row) {
      res.status(404).json({ error: 'KYC submission not found.' });
      return;
    }

    const supabase = getSupabaseAdmin();
    if (supabase) {
      const [front, back, selfie] = await Promise.all([
        supabase.storage.from('kyc-documents').createSignedUrl(row.nrc_front_path, 120),
        supabase.storage.from('kyc-documents').createSignedUrl(row.nrc_back_path, 120),
        supabase.storage.from('kyc-documents').createSignedUrl(row.selfie_path, 120),
      ]);
      logActivity(req.authUser!.id, 'kyc_signed_urls_viewed', 'kyc', { submissionId: req.params.id });
      res.json({
        expiresInSeconds: 120,
        nrcFrontUrl: front.data?.signedUrl || '',
        nrcBackUrl: back.data?.signedUrl || '',
        selfieUrl: selfie.data?.signedUrl || '',
      });
      return;
    }

    const frontToken = generateSignedKycToken(row.nrc_front_path, req.authUser!.id, 120);
    const backToken = generateSignedKycToken(row.nrc_back_path, req.authUser!.id, 120);
    const selfieToken = generateSignedKycToken(row.selfie_path, req.authUser!.id, 120);

    logActivity(req.authUser!.id, 'kyc_signed_urls_viewed', 'kyc', { submissionId: req.params.id });
    res.json({
      expiresInSeconds: 120,
      nrcFrontUrl: `/api/kyc/file?token=${encodeURIComponent(frontToken)}`,
      nrcBackUrl: `/api/kyc/file?token=${encodeURIComponent(backToken)}`,
      selfieUrl: `/api/kyc/file?token=${encodeURIComponent(selfieToken)}`,
    });
  });

  // Short-lived signed URL file endpoint (no public exposure)
  router.get('/kyc/file', (req: Request, res: Response) => {
    const token = String(req.query.token || '');
    const verified = verifySignedKycToken(token);
    if (!verified) {
      res.status(403).json({ error: 'Signed document link is invalid or expired.' });
      return;
    }

    const resolved = path.resolve(KYC_STORAGE_ROOT, verified.path);
    if (!resolved.startsWith(KYC_STORAGE_ROOT + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(resolved);
  });

  router.post('/kyc/submissions/:id/review', requireAuth, requirePermission('kyc.review'), (req: AuthedRequest, res: Response) => {
    const decision = req.body?.status === 'approved' ? 'approved' : req.body?.status === 'rejected' ? 'rejected' : null;
    const rejectionReason = sanitizeText(req.body?.rejectionReason, 500);

    if (!decision) {
      res.status(400).json({ error: 'Choose approved or rejected.' });
      return;
    }
    if (decision === 'rejected' && rejectionReason.length < 5) {
      res.status(400).json({ error: 'Please provide a clear rejection reason for the member.' });
      return;
    }

    const row = db.prepare(`SELECT id, user_id FROM kyc_submissions WHERE id = ?`).get(req.params.id) as
      | { id: string; user_id: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'KYC submission not found.' });
      return;
    }

    db.prepare(`
      UPDATE kyc_submissions
      SET status = ?, rejection_reason = ?, reviewed_by = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?
    `).run(decision, decision === 'rejected' ? rejectionReason : null, req.authUser!.id, row.id);

    logActivity(req.authUser!.id, 'kyc_reviewed', 'kyc', { submissionId: row.id, decision });
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // LEGAL DOCUMENTS (TERMS & PRIVACY DRAFTS) + DATA DELETION WORKFLOW
  // --------------------------------------------------------------------------
  router.get('/legal', (_req: Request, res: Response) => {
    const docs = db
      .prepare(`SELECT id, doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current, updated_at FROM legal_documents WHERE is_current = 1`)
      .all() as Array<Record<string, unknown>>;

    res.json({
      documents: docs.map((d) => ({
        id: d.id,
        docType: d.doc_type,
        version: d.version,
        title: d.title,
        riskWarning: d.risk_warning,
        content: d.content,
        isDraftForLegalReview: Boolean(d.is_draft_for_legal_review),
        isCurrent: Boolean(d.is_current),
        updatedAt: d.updated_at,
      })),
    });
  });

  router.put('/legal/:docType', requireAuth, requirePermission('legal.edit'), (req: AuthedRequest, res: Response) => {
    const docType =
      req.params.docType === 'terms'
        ? 'terms'
        : req.params.docType === 'privacy'
          ? 'privacy'
          : req.params.docType === 'refund'
            ? 'refund'
            : req.params.docType === 'trading_disclaimer'
              ? 'trading_disclaimer'
              : req.params.docType === 'signals_disclaimer'
                ? 'signals_disclaimer'
                : null;
    if (!docType) {
      res.status(400).json({ error: 'Invalid document type.' });
      return;
    }
    const version = sanitizeText(req.body?.version, 30);
    const title = sanitizeText(req.body?.title, 180);
    const riskWarning = sanitizeText(req.body?.riskWarning, 1000);
    const content = sanitizeText(req.body?.content, 10000);
    const isDraft = req.body?.isDraftForLegalReview !== false;

    if (!version || !title || !riskWarning || !content) {
      res.status(400).json({ error: 'Version, title, risk warning, and body content are required.' });
      return;
    }

    db.prepare(`UPDATE legal_documents SET is_current = 0 WHERE doc_type = ?`).run(docType);
    db.prepare(`
      INSERT INTO legal_documents (id, doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, datetime('now'))
      ON CONFLICT(doc_type, version) DO UPDATE SET
        title = excluded.title,
        risk_warning = excluded.risk_warning,
        content = excluded.content,
        is_draft_for_legal_review = excluded.is_draft_for_legal_review,
        is_current = 1,
        updated_by = excluded.updated_by,
        updated_at = datetime('now')
    `).run(uid(), docType, version, title, riskWarning, content, isDraft ? 1 : 0, req.authUser!.id);

    logActivity(req.authUser!.id, 'legal_document_updated', 'compliance', { docType, version, isDraft });
    res.json({ ok: true });
  });

  router.get('/privacy/deletion-requests', requireAuth, (req: AuthedRequest, res: Response) => {
    const canViewAll = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('privacy.deletion');
    const query = canViewAll
      ? `SELECT dr.id, dr.user_id, dr.reason, dr.status, dr.admin_notes, dr.created_at, dr.handled_at,
                ua.full_name, ua.phone_number, ua.google_email
         FROM data_deletion_requests dr JOIN user_accounts ua ON ua.id = dr.user_id
         ORDER BY dr.created_at DESC`
      : `SELECT dr.id, dr.user_id, dr.reason, dr.status, dr.admin_notes, dr.created_at, dr.handled_at,
                ua.full_name, ua.phone_number, ua.google_email
         FROM data_deletion_requests dr JOIN user_accounts ua ON ua.id = dr.user_id
         WHERE dr.user_id = ? ORDER BY dr.created_at DESC`;

    const rows = (canViewAll ? db.prepare(query).all() : db.prepare(query).all(req.authUser!.id)) as Array<
      Record<string, unknown>
    >;

    res.json({
      requests: rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        fullName: r.full_name,
        phoneNumber: r.phone_number,
        googleEmail: r.google_email,
        reason: r.reason,
        status: r.status,
        adminNotes: r.admin_notes,
        createdAt: r.created_at,
        handledAt: r.handled_at,
      })),
    });
  });

  router.post('/privacy/deletion-requests', requireAuth, checkIdempotency, (req: AuthedRequest, res: Response) => {
    const reason = sanitizeText(req.body?.reason, 1000);
    if (reason.length < 10) {
      res.status(400).json({ error: 'Please state your reason for requesting data deletion (at least 10 characters).' });
      return;
    }

    const reqId = uid();
    db.prepare(`INSERT INTO data_deletion_requests (id, user_id, reason) VALUES (?, ?, ?)`).run(reqId, req.authUser!.id, reason);
    logActivity(req.authUser!.id, 'deletion_request_submitted', 'compliance', { reqId });
    res.status(201).json({ id: reqId, status: 'pending' });
  });

  router.post('/privacy/deletion-requests/:id/handle', requireAuth, requirePermission('privacy.deletion'), (req: AuthedRequest, res: Response) => {
    const status = req.body?.status === 'completed' ? 'completed' : req.body?.status === 'rejected' ? 'rejected' : null;
    const adminNotes = sanitizeText(req.body?.adminNotes, 500);
    if (!status) {
      res.status(400).json({ error: 'Select completed or rejected.' });
      return;
    }

    const dr = db
      .prepare(`SELECT id, user_id FROM data_deletion_requests WHERE id = ?`)
      .get(req.params.id) as { id: string; user_id: string } | undefined;
    if (!dr) {
      res.status(404).json({ error: 'Deletion request not found.' });
      return;
    }

    db.prepare(`
      UPDATE data_deletion_requests
      SET status = ?, admin_notes = ?, handled_by = ?, handled_at = datetime('now')
      WHERE id = ?
    `).run(status, adminNotes || null, req.authUser!.id, dr.id);

    if (status === 'completed') {
      // Purge stored local KYC images safely and mark account deleted
      const userDir = path.resolve(KYC_STORAGE_ROOT, dr.user_id);
      if (userDir.startsWith(KYC_STORAGE_ROOT + path.sep) && fs.existsSync(userDir)) {
        fs.rmSync(userDir, { recursive: true, force: true });
      }
      db.prepare(`UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ?`).run(dr.user_id);
      db.prepare(`
        UPDATE user_accounts
        SET full_name = 'Deleted User', account_status = 'deleted', updated_at = datetime('now')
        WHERE id = ?
      `).run(dr.user_id);
    }

    logActivity(req.authUser!.id, 'deletion_request_handled', 'compliance', { requestId: dr.id, status });
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // RBAC, PERMISSIONS MANAGEMENT (DEVELOPER) & STAFF MANAGEMENT (ADMIN)
  // --------------------------------------------------------------------------
  router.get('/rbac/metadata', requireAuth, (_req: AuthedRequest, res: Response) => {
    const roles = db.prepare(`SELECT id, slug, name, hierarchy_level, description FROM roles ORDER BY hierarchy_level DESC`).all();
    const permissions = db.prepare(`SELECT id, code, module, name, description FROM permissions ORDER BY module, code`).all();
    res.json({ roles, permissions });
  });

  router.get('/rbac/users', requireAuth, (req: AuthedRequest, res: Response) => {
    const isDev = req.authUser!.roleSlug === 'developer';
    const isAdmin = req.authUser!.roleSlug === 'admin';
    const canReadUsers = req.authUser!.permissions.includes('users.read');
    const canManageStaff = req.authUser!.permissions.includes('staff.manage');

    if (!isDev && !canReadUsers && !canManageStaff) {
      res.status(403).json({ error: 'Permission required to view team or member accounts.' });
      return;
    }

    let rows: Array<Record<string, unknown>> = [];
    if (isDev) {
      rows = db
        .prepare(
          `SELECT ua.id, ua.full_name, ua.phone_number, ua.google_email, ua.nrc_number, ua.account_status, ua.created_by, ua.created_at,
                  r.slug as role_slug, r.name as role_name
           FROM user_accounts ua JOIN roles r ON r.id = ua.role_id ORDER BY r.hierarchy_level DESC, ua.created_at DESC`
        )
        .all() as Array<Record<string, unknown>>;
    } else if (isAdmin) {
      rows = db
        .prepare(
          `SELECT ua.id, ua.full_name, ua.phone_number, ua.google_email, ua.nrc_number, ua.account_status, ua.created_by, ua.created_at,
                  r.slug as role_slug, r.name as role_name
           FROM user_accounts ua JOIN roles r ON r.id = ua.role_id
           WHERE (r.slug = 'staff' AND ua.created_by = ?) OR (? = 1 AND r.slug = 'member')
           ORDER BY r.hierarchy_level DESC, ua.created_at DESC`
        )
        .all(req.authUser!.id, canReadUsers ? 1 : 0) as Array<Record<string, unknown>>;
    } else {
      rows = db
        .prepare(
          `SELECT ua.id, ua.full_name, ua.phone_number, ua.google_email, ua.nrc_number, ua.account_status, ua.created_by, ua.created_at,
                  r.slug as role_slug, r.name as role_name
           FROM user_accounts ua JOIN roles r ON r.id = ua.role_id
           WHERE r.slug = 'member' ORDER BY ua.created_at DESC`
        )
        .all() as Array<Record<string, unknown>>;
    }

    const users = rows.map((u) => {
      const { permissions } = getUserRoleAndPermissions(String(u.id));
      return {
        id: u.id,
        fullName: u.full_name,
        phoneNumber: u.phone_number,
        googleEmail: u.google_email,
        nrcNumber: u.nrc_number,
        accountStatus: u.account_status,
        createdBy: u.created_by,
        createdAt: u.created_at,
        roleSlug: u.role_slug,
        roleName: u.role_name,
        permissions,
      };
    });

    res.json({ users });
  });

  // Developer ONLY: Create Admin account with explicit permissions
  router.post('/rbac/admins', requireAuth, checkIdempotency, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'privilege_escalation',
        severity: 'critical',
        payloadSummary: { actorId: req.authUser!.id },
        alertTitle: 'Non-developer attempted to create Admin account',
      });
      res.status(403).json({ error: 'Only the Developer (super admin) can create Admin accounts.' });
      return;
    }

    const fullName = sanitizeText(req.body?.fullName, 120);
    const phone = normalizeZambianPhone(sanitizeText(req.body?.phoneNumber, 30));
    const email = sanitizeText(req.body?.googleEmail, 254).toLowerCase();
    const password = String(req.body?.password || '');
    const permissionCodes = Array.isArray(req.body?.permissionCodes)
      ? req.body.permissionCodes.map((c: unknown) => sanitizeText(c, 64))
      : [];

    if (!fullName || !isValidPhone(phone) || !isValidEmail(email) || !isValidPassword(password)) {
      res.status(400).json({ error: 'Provide valid full name, phone number, email, and 8+ character password.' });
      return;
    }

    const adminId = uid();
    try {
      db.prepare(`
        INSERT INTO user_accounts (id, role_id, created_by, full_name, phone_number, phone_verified_at, google_email, email_verified_at, password_hash)
        VALUES (?, 'role-admin', ?, ?, ?, datetime('now'), ?, datetime('now'), ?)
      `).run(adminId, req.authUser!.id, fullName, phone, email, hashPassword(password));

      const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
      const permMap = new Map(permRows.map((p) => [p.code, p.id]));
      const grantedCodes: string[] = [];

      for (const code of permissionCodes) {
        const permId = permMap.get(code);
        if (permId) {
          db.prepare(`
            INSERT INTO user_permission_overrides (id, user_id, permission_id, granted, assigned_by)
            VALUES (?, ?, ?, 1, ?)
          `).run(uid(), adminId, permId, req.authUser!.id);
          grantedCodes.push(code);
        }
      }

      db.prepare(`
        INSERT INTO role_permission_audit_log (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
        VALUES (?, ?, ?, 'create_admin', NULL, ?, 'Created Admin account via Permissions Management', ?)
      `).run(uid(), req.authUser!.id, adminId, JSON.stringify({ role: 'admin', permissions: grantedCodes }), ctx.ip);

      res.status(201).json({ id: adminId, permissions: grantedCodes });
    } catch {
      res.status(409).json({ error: 'Phone number or Google email is already registered.' });
    }
  });

  // Developer or Admin (with staff.manage): Create Staff account & delegate strictly within own permissions
  router.post('/rbac/staff', requireAuth, requirePermission('staff.manage'), checkIdempotency, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer' && req.authUser!.roleSlug !== 'admin') {
      res.status(403).json({ error: 'Only Developers or authorized Admins can create Staff accounts.' });
      return;
    }

    const fullName = sanitizeText(req.body?.fullName, 120);
    const phone = normalizeZambianPhone(sanitizeText(req.body?.phoneNumber, 30));
    const email = sanitizeText(req.body?.googleEmail, 254).toLowerCase();
    const password = String(req.body?.password || '');
    const requestedCodes: string[] = Array.isArray(req.body?.permissionCodes)
      ? req.body.permissionCodes.map((c: unknown) => sanitizeText(c, 64))
      : [];

    if (!fullName || !isValidPhone(phone) || !isValidEmail(email) || !isValidPassword(password)) {
      res.status(400).json({ error: 'Provide valid full name, phone number, email, and 8+ character password.' });
      return;
    }

    // Enforce Admin delegation ceiling
    if (req.authUser!.roleSlug === 'admin') {
      const actorSet = new Set(req.authUser!.permissions);
      const unauthorized = requestedCodes.filter((c) => !actorSet.has(c));
      if (unauthorized.length > 0) {
        recordAttackAndMaybeBlock({
          ipAddress: ctx.ip,
          deviceFingerprint: ctx.deviceFingerprint,
          userAgent: ctx.userAgent,
          endpoint: req.originalUrl,
          method: req.method,
          ruleTriggered: 'privilege_escalation',
          severity: 'high',
          payloadSummary: { actorId: req.authUser!.id, unauthorized },
          alertTitle: `Admin attempted to delegate unheld permissions (${unauthorized.join(', ')})`,
        });
        res.status(403).json({ error: 'Admins can only delegate permissions they themselves hold.' });
        return;
      }
    }

    const staffId = uid();
    try {
      db.prepare(`
        INSERT INTO user_accounts (id, role_id, created_by, full_name, phone_number, phone_verified_at, google_email, email_verified_at, password_hash)
        VALUES (?, 'role-staff', ?, ?, ?, datetime('now'), ?, datetime('now'), ?)
      `).run(staffId, req.authUser!.id, fullName, phone, email, hashPassword(password));

      const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
      const permMap = new Map(permRows.map((p) => [p.code, p.id]));
      const grantedCodes: string[] = [];

      for (const code of requestedCodes) {
        const permId = permMap.get(code);
        if (permId) {
          db.prepare(`
            INSERT INTO user_permission_overrides (id, user_id, permission_id, granted, assigned_by)
            VALUES (?, ?, ?, 1, ?)
          `).run(uid(), staffId, permId, req.authUser!.id);
          grantedCodes.push(code);
        }
      }

      db.prepare(`
        INSERT INTO role_permission_audit_log (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
        VALUES (?, ?, ?, 'create_staff', NULL, ?, 'Created Staff account via Staff Management', ?)
      `).run(uid(), req.authUser!.id, staffId, JSON.stringify({ role: 'staff', permissions: grantedCodes }), ctx.ip);

      res.status(201).json({ id: staffId, permissions: grantedCodes });
    } catch {
      res.status(409).json({ error: 'Phone number or Google email is already registered.' });
    }
  });

  function runInTxn<T>(fn: () => T): T {
    const maybeTxnDb = db as unknown as { transaction?: <R>(cb: () => R) => R };
    if (typeof maybeTxnDb.transaction === 'function') {
      return maybeTxnDb.transaction(fn);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  // Developer or Admin (with staff.manage): Search active members eligible to be promoted to Staff
  router.get('/rbac/promotable-members', requireAuth, requirePermission('staff.manage'), (req: AuthedRequest, res: Response) => {
    if (req.authUser!.roleSlug !== 'developer' && req.authUser!.roleSlug !== 'admin') {
      res.status(403).json({ error: 'Only Developers or authorized Admins can view promotable members.' });
      return;
    }

    const search = sanitizeText(req.query?.search, 120);
    const rawLimit = Number(req.query?.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.floor(rawLimit), 100) : 50;

    const escaped = search.toLowerCase().replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;

    const rows = (
      search
        ? db
            .prepare(
              `SELECT ua.id, ua.full_name, ua.phone_number, ua.google_email, ua.created_at
               FROM user_accounts ua
               JOIN roles r ON r.id = ua.role_id
               WHERE r.slug = 'member'
                 AND ua.account_status = 'active'
                 AND (
                   LOWER(ua.full_name) LIKE ? ESCAPE '\\'
                   OR LOWER(ua.phone_number) LIKE ? ESCAPE '\\'
                   OR LOWER(ua.google_email) LIKE ? ESCAPE '\\'
                 )
               ORDER BY ua.created_at DESC
               LIMIT ?`
            )
            .all(like, like, like, limit)
        : db
            .prepare(
              `SELECT ua.id, ua.full_name, ua.phone_number, ua.google_email, ua.created_at
               FROM user_accounts ua
               JOIN roles r ON r.id = ua.role_id
               WHERE r.slug = 'member' AND ua.account_status = 'active'
               ORDER BY ua.created_at DESC
               LIMIT ?`
            )
            .all(limit)
    ) as Array<{ id: string; full_name: string; phone_number: string; google_email: string; created_at: string }>;

    res.json({
      members: rows.map((u) => ({
        id: u.id,
        fullName: u.full_name,
        phoneNumber: u.phone_number,
        googleEmail: u.google_email,
        createdAt: u.created_at,
      })),
    });
  });

  // Developer or Admin (with staff.manage): Promote an existing active Member to Staff
  router.post('/rbac/members/:id/make-staff', requireAuth, requirePermission('staff.manage'), checkIdempotency, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer' && req.authUser!.roleSlug !== 'admin') {
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'privilege_escalation',
        severity: 'high',
        payloadSummary: { actorId: req.authUser!.id, targetId: req.params.id },
        alertTitle: 'Non-Developer/Admin attempted to promote a member to Staff',
      });
      res.status(403).json({ error: 'Only Developers or authorized Admins can promote members to Staff.' });
      return;
    }

    const targetId = sanitizeText(req.params.id, 128);
    if (!targetId || targetId === req.authUser!.id) {
      res.status(400).json({ error: 'You cannot promote your own account.' });
      return;
    }

    const target = db
      .prepare(
        `SELECT ua.id, ua.account_status, r.slug as role_slug
         FROM user_accounts ua
         JOIN roles r ON r.id = ua.role_id
         WHERE ua.id = ?
         LIMIT 1`
      )
      .get(targetId) as { id: string; account_status: string; role_slug: string } | undefined;

    if (!target) {
      res.status(404).json({ error: 'Member account not found.' });
      return;
    }
    if (target.role_slug !== 'member') {
      res.status(400).json({ error: 'Only existing Member accounts can be promoted to Staff.' });
      return;
    }
    if (target.account_status !== 'active') {
      res.status(400).json({ error: 'Only active Member accounts can be promoted to Staff.' });
      return;
    }

    const requestedCodes: string[] = Array.isArray(req.body?.permissionCodes)
      ? Array.from(new Set(req.body.permissionCodes.map((c: unknown) => sanitizeText(c, 64)).filter(Boolean)))
      : [];

    // Enforce Admin delegation ceiling
    if (req.authUser!.roleSlug === 'admin') {
      const actorSet = new Set(req.authUser!.permissions);
      const unauthorized = requestedCodes.filter((c) => !actorSet.has(c));
      if (unauthorized.length > 0) {
        recordAttackAndMaybeBlock({
          ipAddress: ctx.ip,
          deviceFingerprint: ctx.deviceFingerprint,
          userAgent: ctx.userAgent,
          endpoint: req.originalUrl,
          method: req.method,
          ruleTriggered: 'privilege_escalation',
          severity: 'high',
          payloadSummary: { actorId: req.authUser!.id, targetId, unauthorized },
          alertTitle: `Admin attempted to delegate unheld permissions (${unauthorized.join(', ')})`,
        });
        res.status(403).json({ error: 'Admins can only delegate permissions they themselves hold.' });
        return;
      }
    }

    const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
    const permMap = new Map(permRows.map((p) => [p.code, p.id]));
    const grantedCodes: string[] = [];

    try {
      runInTxn(() => {
        const updated = db
          .prepare(
            `UPDATE user_accounts
             SET role_id = 'role-staff', created_by = ?, updated_at = datetime('now')
             WHERE id = ? AND role_id = 'role-member' AND account_status = 'active'`
          )
          .run(req.authUser!.id, targetId);

        if (!updated.changes) {
          throw new Error('PROMOTE_TARGET_CHANGED');
        }

        db.prepare(`DELETE FROM user_permission_overrides WHERE user_id = ?`).run(targetId);

        for (const code of requestedCodes) {
          const permId = permMap.get(code);
          if (permId) {
            db.prepare(`
              INSERT INTO user_permission_overrides (id, user_id, permission_id, granted, assigned_by)
              VALUES (?, ?, ?, 1, ?)
            `).run(uid(), targetId, permId, req.authUser!.id);
            grantedCodes.push(code);
          }
        }

        db.prepare(`
          INSERT INTO role_permission_audit_log (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
          VALUES (?, ?, ?, 'promote_member_to_staff', ?, ?, 'Promoted existing member to Staff', ?)
        `).run(
          uid(),
          req.authUser!.id,
          targetId,
          JSON.stringify({ role: 'member' }),
          JSON.stringify({ role: 'staff', permissions: grantedCodes }),
          ctx.ip
        );
      });

      res.json({ id: targetId, permissions: grantedCodes });
    } catch (err) {
      if (err instanceof Error && err.message === 'PROMOTE_TARGET_CHANGED') {
        res.status(400).json({ error: 'Only active Member accounts can be promoted to Staff.' });
        return;
      }
      throw err;
    }
  });

  // Update permissions on Admin (Developer only) or Staff (Developer or creating Admin within own limits)
  router.put('/rbac/users/:id/permissions', requireAuth, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    const targetId = req.params.id;
    const requestedCodes: string[] = Array.isArray(req.body?.permissionCodes)
      ? req.body.permissionCodes.map((c: unknown) => sanitizeText(c, 64))
      : [];
    const reason = sanitizeText(req.body?.reason, 300) || 'Permission set updated';

    const target = db
      .prepare(
        `SELECT ua.id, ua.created_by, r.slug as role_slug
         FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE ua.id = ?`
      )
      .get(targetId) as { id: string; created_by: string | null; role_slug: string } | undefined;

    if (!target) {
      res.status(404).json({ error: 'Target account not found.' });
      return;
    }
    if (target.role_slug === 'developer') {
      res.status(403).json({ error: 'Developer permissions are unrestricted and cannot be downgraded.' });
      return;
    }

    const isDev = req.authUser!.roleSlug === 'developer';
    const isAdminManagingOwnStaff =
      req.authUser!.roleSlug === 'admin' &&
      req.authUser!.permissions.includes('staff.manage') &&
      target.role_slug === 'staff' &&
      target.created_by === req.authUser!.id;

    if (!isDev && !isAdminManagingOwnStaff) {
      res.status(403).json({ error: 'You are not authorized to modify permissions for this account.' });
      return;
    }

    if (!isDev) {
      const actorSet = new Set(req.authUser!.permissions);
      const unauthorized = requestedCodes.filter((c) => !actorSet.has(c));
      if (unauthorized.length > 0) {
        recordAttackAndMaybeBlock({
          ipAddress: ctx.ip,
          deviceFingerprint: ctx.deviceFingerprint,
          userAgent: ctx.userAgent,
          endpoint: req.originalUrl,
          method: req.method,
          ruleTriggered: 'privilege_escalation',
          severity: 'high',
          payloadSummary: { actorId: req.authUser!.id, targetId, unauthorized },
          alertTitle: `Privilege escalation blocked for ${req.authUser!.id}`,
        });
        res.status(403).json({ error: 'Cannot grant permissions you do not personally possess.' });
        return;
      }
    }

    const prev = getUserRoleAndPermissions(targetId).permissions;
    const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
    const permMap = new Map(permRows.map((p) => [p.code, p.id]));

    db.prepare(`DELETE FROM user_permission_overrides WHERE user_id = ?`).run(targetId);
    const finalCodes: string[] = [];
    for (const code of requestedCodes) {
      const permId = permMap.get(code);
      if (permId) {
        db.prepare(`
          INSERT INTO user_permission_overrides (id, user_id, permission_id, granted, assigned_by)
          VALUES (?, ?, ?, 1, ?)
        `).run(uid(), targetId, permId, req.authUser!.id);
        finalCodes.push(code);
      }
    }

    db.prepare(`
      INSERT INTO role_permission_audit_log (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
      VALUES (?, ?, ?, 'update_permissions', ?, ?, ?, ?)
    `).run(
      uid(),
      req.authUser!.id,
      targetId,
      JSON.stringify({ permissions: prev }),
      JSON.stringify({ permissions: finalCodes }),
      reason,
      ctx.ip
    );

    res.json({ permissions: finalCodes });
  });

  router.get('/rbac/audit-logs', requireAuth, requirePermission('audit.read'), (_req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(
        `SELECT l.id, l.action, l.previous_state, l.new_state, l.reason, l.ip_address, l.created_at,
                actor.full_name as actor_name, ar.slug as actor_role,
                target.full_name as target_name
         FROM role_permission_audit_log l
         LEFT JOIN user_accounts actor ON actor.id = l.actor_user_id
         LEFT JOIN roles ar ON ar.id = actor.role_id
         LEFT JOIN user_accounts target ON target.id = l.target_user_id
         ORDER BY l.created_at DESC LIMIT 150`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      auditLogs: rows.map((r) => ({
        id: r.id,
        actorName: r.actor_name,
        actorRole: r.actor_role,
        targetName: r.target_name,
        action: r.action,
        previousState: r.previous_state,
        newState: r.new_state,
        reason: r.reason,
        ipAddress: r.ip_address,
        createdAt: r.created_at,
      })),
    });
  });

  // --------------------------------------------------------------------------
  // MEMBERSHIP TIERS (EDITABLE FEES & FEATURE FLAGS)
  // --------------------------------------------------------------------------
  router.get('/tiers', (_req: Request, res: Response) => {
    const rows = db
      .prepare(`SELECT id, slug, name, description, monthly_fee_zmw, feature_flags, is_active FROM membership_tiers ORDER BY monthly_fee_zmw ASC`)
      .all() as Array<Record<string, unknown>>;

    res.json({
      tiers: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        monthlyFeeZmw: Number(r.monthly_fee_zmw),
        featureFlags: JSON.parse(String(r.feature_flags || '{}')),
        isActive: Boolean(r.is_active),
      })),
    });
  });

  router.put('/tiers/:slug', requireAuth, requirePermission('tiers.manage'), (req: AuthedRequest, res: Response) => {
    const slug = sanitizeText(req.params.slug, 32);
    const fee = Number(req.body?.monthlyFeeZmw);
    const description = sanitizeText(req.body?.description, 300);
    const isActive = req.body?.isActive !== false;
    const featureFlags = req.body?.featureFlags && typeof req.body.featureFlags === 'object' ? req.body.featureFlags : {};

    if (Number.isNaN(fee) || fee < 0 || !description) {
      res.status(400).json({ error: 'Invalid membership tier fee or description.' });
      return;
    }

    db.prepare(`
      UPDATE membership_tiers
      SET monthly_fee_zmw = ?, description = ?, feature_flags = ?, is_active = ?, updated_at = datetime('now')
      WHERE slug = ?
    `).run(fee, description, JSON.stringify(featureFlags), isActive ? 1 : 0, slug);

    logActivity(req.authUser!.id, 'tier_updated', 'membership', { slug, fee });
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // SECURITY LOGS, BLOCKLIST, ALERTS & ERROR DASHBOARD (DEVELOPER)
  // --------------------------------------------------------------------------
  router.get('/security/overview', requireAuth, requirePermission('security.read'), (_req: AuthedRequest, res: Response) => {
    const attacks = db
      .prepare(`SELECT id, ip_address, device_fingerprint, user_agent, endpoint, method, rule_triggered, severity, payload_summary, created_at FROM attack_logs ORDER BY created_at DESC LIMIT 100`)
      .all() as Array<Record<string, unknown>>;

    const blocklist = db
      .prepare(`SELECT id, block_type, block_value, reason, is_permanent, expires_at, created_at FROM blocklist ORDER BY created_at DESC LIMIT 100`)
      .all() as Array<Record<string, unknown>>;

    const alerts = db
      .prepare(`SELECT id, title, severity, source_ip, status, created_at FROM security_alerts ORDER BY created_at DESC LIMIT 100`)
      .all() as Array<Record<string, unknown>>;

    const activity = db
      .prepare(
        `SELECT a.id, a.action, a.module, a.metadata, a.ip_address, a.created_at, ua.full_name as user_name
         FROM user_activity_logs a LEFT JOIN user_accounts ua ON ua.id = a.user_id
         ORDER BY a.created_at DESC LIMIT 100`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      attacks: attacks.map((a) => ({
        id: a.id,
        ipAddress: a.ip_address,
        deviceFingerprint: a.device_fingerprint,
        userAgent: a.user_agent,
        endpoint: a.endpoint,
        method: a.method,
        ruleTriggered: a.rule_triggered,
        severity: a.severity,
        payloadSummary: a.payload_summary,
        createdAt: a.created_at,
      })),
      blocklist: blocklist.map((b) => ({
        id: b.id,
        blockType: b.block_type,
        blockValue: b.block_value,
        reason: b.reason,
        isPermanent: Boolean(b.is_permanent),
        expiresAt: b.expires_at,
        createdAt: b.created_at,
      })),
      alerts: alerts.map((al) => ({
        id: al.id,
        title: al.title,
        severity: al.severity,
        sourceIp: al.source_ip,
        status: al.status,
        createdAt: al.created_at,
      })),
      activity,
    });
  });

  router.post('/security/blocklist', requireAuth, requirePermission('security.manage'), (req: AuthedRequest, res: Response) => {
    const blockType = ['ip', 'device_fingerprint', 'phone', 'email'].includes(req.body?.blockType) ? req.body.blockType : null;
    const blockValue = sanitizeText(req.body?.blockValue, 254);
    const reason = sanitizeText(req.body?.reason, 300);
    if (!blockType || !blockValue || !reason) {
      res.status(400).json({ error: 'Block type, value, and reason are required.' });
      return;
    }

    db.prepare(`
      INSERT INTO blocklist (id, block_type, block_value, reason, is_permanent, created_by)
      VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT(block_type, block_value) DO UPDATE SET reason = excluded.reason, is_permanent = 1
    `).run(uid(), blockType, blockValue, reason, req.authUser!.id);

    res.status(201).json({ ok: true });
  });

  router.delete('/security/blocklist/:id', requireAuth, requirePermission('security.manage'), (req: AuthedRequest, res: Response) => {
    db.prepare(`DELETE FROM blocklist WHERE id = ?`).run(req.params.id);
    res.json({ ok: true });
  });

  router.post('/security/alerts/:id/acknowledge', requireAuth, requirePermission('security.manage'), (req: AuthedRequest, res: Response) => {
    const status = req.body?.status === 'resolved' ? 'resolved' : 'acknowledged';
    db.prepare(`UPDATE security_alerts SET status = ?, acknowledged_by = ? WHERE id = ?`).run(
      status,
      req.authUser!.id,
      req.params.id
    );
    res.json({ ok: true });
  });

  router.post('/errors/report', (req: AuthedRequest, res: Response) => {
    const auth = getBearerUser(req);
    const moduleName = sanitizeText(req.body?.module, 80) || 'frontend';
    const message = sanitizeText(req.body?.message, 1000) || 'Unexpected UI module failure';
    const stackTrace = sanitizeText(req.body?.stackTrace, 4000) || null;
    const context = req.body?.context && typeof req.body.context === 'object' ? req.body.context : {};

    logErrorToDb(moduleName, 'error', message, stackTrace, context as Record<string, unknown>, auth?.id || null);
    res.status(201).json({ logged: true });
  });

  router.get('/errors', requireAuth, requirePermission('errors.read'), (_req: AuthedRequest, res: Response) => {
    const rows = db
      .prepare(
        `SELECT e.id, e.user_id, e.module, e.severity, e.message, e.stack_trace, e.context, e.created_at,
                ua.full_name as user_name
         FROM error_logs e LEFT JOIN user_accounts ua ON ua.id = e.user_id
         ORDER BY e.created_at DESC LIMIT 150`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      errors: rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userName: r.user_name,
        module: r.module,
        severity: r.severity,
        message: r.message,
        stackTrace: r.stack_trace,
        context: r.context,
        createdAt: r.created_at,
      })),
    });
  });

  // --------------------------------------------------------------------------
  // BRANDING SETTINGS (DEVELOPER EDITABLE) & USER THEME PREFERENCE
  // --------------------------------------------------------------------------
  router.get('/settings/branding', (_req: Request, res: Response) => {
    const row = db
      .prepare(`SELECT app_name, app_short_name, logo_url, favicon_url, updated_at FROM app_settings WHERE key = 'branding' LIMIT 1`)
      .get() as
      | {
          app_name: string;
          app_short_name: string;
          logo_url: string;
          favicon_url: string;
          updated_at: string;
        }
      | undefined;

    res.json({
      branding: row
        ? {
            appName: row.app_name,
            appShortName: row.app_short_name,
            logoUrl: row.logo_url,
            faviconUrl: row.favicon_url,
            updatedAt: row.updated_at,
          }
        : {
            appName: 'XVII™ | Trading hub💱 📊📈📉',
            appShortName: 'XVII Trading Hub',
            logoUrl: '/logo-placeholder.svg',
            faviconUrl: '/favicon.svg',
          },
    });
  });

  router.put('/settings/branding', requireAuth, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can update platform branding settings.' });
      return;
    }

    const appName = sanitizeText(req.body?.appName, 120);
    const appShortName = sanitizeText(req.body?.appShortName, 40);
    const logoUrl = sanitizeText(req.body?.logoUrl, 400);
    const faviconUrl = sanitizeText(req.body?.faviconUrl, 400);

    const isSafeAssetUrl = (u: string) =>
      u.startsWith('/') || /^https:\/\//i.test(u) || /^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,/i.test(u);

    if (!appName || !appShortName || !isSafeAssetUrl(logoUrl) || !isSafeAssetUrl(faviconUrl)) {
      res.status(400).json({ error: 'Provide a valid app name, short name, and safe logo/favicon path or HTTPS URL.' });
      return;
    }

    db.prepare(`
      INSERT INTO app_settings (key, app_name, app_short_name, logo_url, favicon_url, updated_by, updated_at)
      VALUES ('branding', ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET
        app_name = excluded.app_name,
        app_short_name = excluded.app_short_name,
        logo_url = excluded.logo_url,
        favicon_url = excluded.favicon_url,
        updated_by = excluded.updated_by,
        updated_at = datetime('now')
    `).run(appName, appShortName, logoUrl, faviconUrl, req.authUser!.id);

    logActivity(req.authUser!.id, 'branding_settings_updated', 'settings', { appName, appShortName }, ctx.ip, ctx.deviceFingerprint);
    res.json({
      branding: {
        appName,
        appShortName,
        logoUrl,
        faviconUrl,
        updatedAt: new Date().toISOString(),
      },
    });
  });

  // --------------------------------------------------------------------------
  // SUBSCRIPTIONS ENFORCEMENT MASTER SWITCH (DEVELOPER ONLY TOGGLE, AUTH READ)
  // --------------------------------------------------------------------------
  router.get('/app/subscription-status', requireAuth, (req: AuthedRequest, res: Response) => {
    const state = getSubscriptionSwitchState();
    if (req.authUser!.roleSlug === 'developer') {
      res.json(state);
      return;
    }
    res.json({ enforced: state.enforced });
  });

  router.put('/dev/subscription-switch', requireAuth, checkIdempotency, (req: AuthedRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can change subscription enforcement.' });
      return;
    }

    if (typeof req.body?.enforced !== 'boolean') {
      res.status(400).json({ error: 'Provide an explicit boolean "enforced" value.' });
      return;
    }

    const result = setSubscriptionsEnforced({
      enforced: req.body.enforced,
      actorUserId: req.authUser!.id,
      ipAddress: ctx.ip,
      deviceFingerprint: ctx.deviceFingerprint,
    });

    res.json(result.current);
  });

  // --------------------------------------------------------------------------
  // DEVELOPER-ONLY VIEW AS (IMPERSONATION)
  // --------------------------------------------------------------------------
  const requireRealDeveloper = (req: AuthedRequest, res: Response, alertTitle: string): string | null => {
    const realRole = req.authUser!.realRoleSlug ?? req.authUser!.roleSlug;
    const realUserId = req.authUser!.realUserId ?? req.authUser!.id;
    if (realRole !== 'developer') {
      const ctx = extractClientContext(req);
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'privilege_escalation',
        severity: 'critical',
        payloadSummary: { actorId: req.authUser!.id, roleSlug: req.authUser!.roleSlug },
        alertTitle,
      });
      res.status(403).json({ error: 'Only the Developer can use View As.' });
      return null;
    }
    return realUserId;
  };

  router.get('/dev/impersonate/targets', requireAuth, (req: AuthedRequest, res: Response) => {
    const realUserId = requireRealDeveloper(req, res, 'Non-developer attempted to list View As targets');
    if (!realUserId) return;
    res.json({ targets: listImpersonationTargets() });
  });

  router.post('/dev/impersonate/start', requireAuth, (req: AuthedRequest, res: Response) => {
    const realUserId = requireRealDeveloper(req, res, 'Non-developer attempted to start View As session');
    if (!realUserId) return;

    const ctx = extractClientContext(req);
    const targetUserId = typeof req.body?.targetUserId === 'string' ? req.body.targetUserId : '';
    const reason = typeof req.body?.reason === 'string' ? sanitizeText(req.body.reason, 240) : undefined;

    const result = startImpersonation({
      sessionId: req.authUser!.sessionId,
      actorUserId: realUserId,
      targetUserId,
      ipAddress: ctx.ip,
      reason,
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const summary: ImpersonationSummary = {
      active: true,
      actorUserId: result.impersonation.actorUserId,
      actorName: result.impersonation.actorName,
      startedAt: result.impersonation.startedAt,
      expiresAt: result.impersonation.expiresAt,
    };

    const profile = hydrateUserProfile(result.impersonation.targetUserId, req.authUser!.sessionId, summary);
    if (!profile) {
      clearSessionImpersonation(req.authUser!.sessionId);
      res.status(404).json({ error: 'Selected account was not found.' });
      return;
    }

    res.json({ user: profile });
  });

  router.post('/dev/impersonate/stop', requireAuth, (req: AuthedRequest, res: Response) => {
    const realUserId = requireRealDeveloper(req, res, 'Non-developer attempted to stop View As session');
    if (!realUserId) return;

    const ctx = extractClientContext(req);
    stopImpersonation({
      sessionId: req.authUser!.sessionId,
      actorUserId: realUserId,
      ipAddress: ctx.ip,
    });

    const profile = hydrateUserProfile(realUserId, req.authUser!.sessionId, null);
    if (!profile) {
      res.status(404).json({ error: 'Developer account not found.' });
      return;
    }

    res.json({ user: profile });
  });

  router.put('/profile/theme', requireAuth, async (req: AuthedRequest, res: Response) => {
    const pref = req.body?.themePreference;
    if (pref !== 'light' && pref !== 'dark' && pref !== 'system') {
      res.status(400).json({ error: 'Invalid theme preference.' });
      return;
    }

    db.prepare(`UPDATE user_accounts SET theme_preference = ?, updated_at = datetime('now') WHERE id = ?`).run(
      pref,
      req.authUser!.id
    );

    // Sync to Supabase if configured (non-blocking fallback if Supabase is unreachable)
    try {
      const supabase = getSupabaseAdmin();
      if (supabase) {
        await supabase.from('user_accounts').update({ theme_preference: pref }).eq('id', req.authUser!.id);
      }
    } catch (err) {
      logErrorToDb('profile.theme', 'warn', 'Supabase theme sync failed; saved locally', String(err), { pref }, req.authUser!.id);
    }

    res.json({ themePreference: pref });
  });

  router.put('/profile/low-data-mode', requireAuth, async (req: AuthedRequest, res: Response) => {
    const enabled = Boolean(req.body?.lowDataMode);
    db.prepare(`UPDATE user_accounts SET low_data_mode = ?, updated_at = datetime('now') WHERE id = ?`).run(
      enabled ? 1 : 0,
      req.authUser!.id
    );

    try {
      const supabase = getSupabaseAdmin();
      if (supabase) {
        await supabase.from('user_accounts').update({ low_data_mode: enabled }).eq('id', req.authUser!.id);
      }
    } catch (err) {
      logErrorToDb('profile.low_data_mode', 'warn', 'Supabase low_data_mode sync failed; saved locally', String(err), { enabled }, req.authUser!.id);
    }

    res.json({ lowDataMode: enabled });
  });

  router.put('/profile/account-size', requireAuth, async (req: AuthedRequest, res: Response) => {
    const raw = Math.round(Number(req.body?.accountSizeUsd || 500));
    if (!Number.isFinite(raw) || raw < 50 || raw > 1_000_000) {
      res.status(400).json({ error: 'Choose a valid trading account size between 50 and 1,000,000 USD.' });
      return;
    }

    db.prepare(`UPDATE user_accounts SET account_size_usd = ?, updated_at = datetime('now') WHERE id = ?`).run(
      raw,
      req.authUser!.id
    );

    try {
      const supabase = getSupabaseAdmin();
      if (supabase) {
        await supabase.from('user_accounts').update({ account_size_usd: raw }).eq('id', req.authUser!.id);
      }
    } catch (err) {
      logErrorToDb('profile.account_size', 'warn', 'Supabase account_size_usd sync failed; saved locally', String(err), { raw }, req.authUser!.id);
    }

    res.json({ accountSizeUsd: raw });
  });

  // Mount Prompt 2 Payments & Membership router
  router.use(
    createPaymentRouter({
      requireAuth,
      requirePermission,
      requireAnyPermission,
      checkIdempotency,
      hydrateUserProfile,
    })
  );

  // Mount Prompt 3 Lessons & Learning router
  router.use(
    createLessonsRouter({
      requireAuth,
      requirePermission,
      requireAnyPermission,
      checkIdempotency,
    })
  );

  // Mount Prompt 4 Signals & Notifications router
  router.use(
    createSignalsRouter({
      requireAuth,
      requirePermission,
      requireAnyPermission,
      checkIdempotency,
    })
  );

  // Mount Chat, Support & Live Classes router
  router.use(
    createChatRouter({
      requireAuth,
      requirePermission,
      requireDeveloper: (req, res, next) => {
        if (req.authUser?.roleSlug === 'developer') {
          next();
          return;
        }
        res.status(403).json({ error: 'Developer access required.' });
      },
    })
  );

  // AI Study Helper & Per-Lesson AI Tutor (Workers AI)
  router.use(createStudyHelperRouter(requireAuth as any));
  router.use(createLessonTutorRouter(requireAuth as any));
  return router;
}
