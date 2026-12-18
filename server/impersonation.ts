import { db, uid } from './db.ts';
import { getUserRoleAndPermissions } from './security.ts';

export const IMPERSONATION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface ActiveImpersonation {
  active: true;
  actorUserId: string;
  actorName: string;
  targetUserId: string;
  targetRoleSlug: string;
  targetRoleName: string;
  targetPermissions: string[];
  startedAt: string;
  expiresAt: string;
}

export interface ImpersonationSummary {
  active: true;
  actorUserId: string;
  actorName: string;
  startedAt: string;
  expiresAt: string;
}

export interface ImpersonationTarget {
  id: string;
  fullName: string;
  googleEmail: string;
  roleSlug: 'admin' | 'staff' | 'member';
  roleName: string;
  accountStatus: string;
  hasConsent: boolean;
  kycStatus: 'not_started' | 'pending' | 'approved' | 'rejected';
  membershipStatus: string | null;
  subscriptionStatus: string | null;
  planName: string | null;
  permissionsCount: number;
  permissions: string[];
}

export function ensureImpersonationTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS developer_impersonations (
      session_id TEXT PRIMARY KEY REFERENCES user_sessions(id) ON DELETE CASCADE,
      actor_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      target_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);
}

function clearImpersonationRow(sessionId: string): void {
  ensureImpersonationTable();
  db.prepare(`DELETE FROM developer_impersonations WHERE session_id = ?`).run(sessionId);
}

/**
 * Returns the active impersonation for a given session ONLY when:
 * - the real session owner is a Developer,
 * - the row has not expired, and
 * - the target account still exists, is active, and is not a Developer.
 * Automatically deletes stale or invalid rows and falls back to the real Developer.
 */
export function getActiveImpersonation(sessionId: string, realUserId: string): ActiveImpersonation | null {
  ensureImpersonationTable();
  const row = db
    .prepare(
      `SELECT di.session_id, di.actor_user_id, di.target_user_id, di.started_at, di.expires_at,
              actor.full_name AS actor_name,
              target.account_status AS target_status
       FROM developer_impersonations di
       JOIN user_accounts actor ON actor.id = di.actor_user_id
       LEFT JOIN user_accounts target ON target.id = di.target_user_id
       WHERE di.session_id = ?
       LIMIT 1`
    )
    .get(sessionId) as
    | {
        session_id: string;
        actor_user_id: string;
        target_user_id: string;
        started_at: string;
        expires_at: string;
        actor_name: string;
        target_status: string | null;
      }
    | undefined;

  if (!row) return null;

  const nowIso = new Date().toISOString();
  if (row.actor_user_id !== realUserId || row.expires_at <= nowIso || row.target_status !== 'active') {
    clearImpersonationRow(sessionId);
    return null;
  }

  const realRole = getUserRoleAndPermissions(realUserId);
  if (realRole.roleSlug !== 'developer') {
    clearImpersonationRow(sessionId);
    return null;
  }

  const targetRole = getUserRoleAndPermissions(row.target_user_id);
  if (!targetRole.roleSlug || targetRole.roleSlug === 'developer') {
    clearImpersonationRow(sessionId);
    return null;
  }

  return {
    active: true,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name,
    targetUserId: row.target_user_id,
    targetRoleSlug: targetRole.roleSlug,
    targetRoleName: targetRole.roleName,
    targetPermissions: targetRole.permissions,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
  };
}

export function startImpersonation(params: {
  sessionId: string;
  actorUserId: string;
  targetUserId: string;
  ipAddress: string;
  reason?: string;
}): { ok: true; impersonation: ActiveImpersonation } | { ok: false; status: number; error: string } {
  ensureImpersonationTable();
  const { sessionId, actorUserId, targetUserId, ipAddress } = params;

  const actorRole = getUserRoleAndPermissions(actorUserId);
  if (actorRole.roleSlug !== 'developer') {
    return { ok: false, status: 403, error: 'Only the Developer can use View As.' };
  }

  const trimmedTargetId = targetUserId.trim();
  if (!trimmedTargetId) {
    return { ok: false, status: 400, error: 'Please select an account to view as.' };
  }

  if (trimmedTargetId === actorUserId) {
    return { ok: false, status: 400, error: 'You are already viewing as your own Developer account.' };
  }

  const target = db
    .prepare(
      `SELECT ua.id, ua.full_name, ua.account_status, r.slug AS role_slug, r.name AS role_name
       FROM user_accounts ua
       JOIN roles r ON r.id = ua.role_id
       WHERE ua.id = ?
       LIMIT 1`
    )
    .get(trimmedTargetId) as
    | { id: string; full_name: string; account_status: string; role_slug: string; role_name: string }
    | undefined;

  if (!target) {
    return { ok: false, status: 404, error: 'Selected account was not found.' };
  }

  if (target.role_slug === 'developer') {
    return { ok: false, status: 403, error: 'Viewing as another Developer account is not allowed.' };
  }

  if (target.account_status !== 'active') {
    return {
      ok: false,
      status: 400,
      error: `Cannot view as a ${target.account_status} account. Select an active account instead.`,
    };
  }

  const previous = db
    .prepare(`SELECT target_user_id FROM developer_impersonations WHERE session_id = ? LIMIT 1`)
    .get(sessionId) as { target_user_id: string } | undefined;

  const startedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + IMPERSONATION_TTL_MS).toISOString();

  db.prepare(
    `INSERT INTO developer_impersonations (session_id, actor_user_id, target_user_id, started_at, expires_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET
       actor_user_id = excluded.actor_user_id,
       target_user_id = excluded.target_user_id,
       started_at = excluded.started_at,
       expires_at = excluded.expires_at`
  ).run(sessionId, actorUserId, target.id, startedAt, expiresAt);

  db.prepare(
    `INSERT INTO role_permission_audit_log
       (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    uid(),
    actorUserId,
    target.id,
    'developer_impersonation_started',
    previous ? JSON.stringify({ targetUserId: previous.target_user_id }) : null,
    JSON.stringify({ targetUserId: target.id, roleSlug: target.role_slug, expiresAt }),
    params.reason?.trim().slice(0, 240) || 'Developer View As preview',
    ipAddress || null
  );

  const active = getActiveImpersonation(sessionId, actorUserId);
  if (!active) {
    return { ok: false, status: 500, error: 'Unable to start View As session.' };
  }

  return { ok: true, impersonation: active };
}

export function stopImpersonation(params: {
  sessionId: string;
  actorUserId: string;
  ipAddress: string;
}): { stopped: boolean } {
  ensureImpersonationTable();
  const { sessionId, actorUserId, ipAddress } = params;

  const existing = db
    .prepare(`SELECT target_user_id, started_at FROM developer_impersonations WHERE session_id = ? LIMIT 1`)
    .get(sessionId) as { target_user_id: string; started_at: string } | undefined;

  if (!existing) {
    return { stopped: false };
  }

  clearImpersonationRow(sessionId);

  db.prepare(
    `INSERT INTO role_permission_audit_log
       (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    uid(),
    actorUserId,
    existing.target_user_id,
    'developer_impersonation_stopped',
    JSON.stringify({ targetUserId: existing.target_user_id, startedAt: existing.started_at }),
    JSON.stringify({ active: false }),
    'Developer exited View As preview',
    ipAddress || null
  );

  return { stopped: true };
}

export function clearSessionImpersonation(sessionId: string): void {
  clearImpersonationRow(sessionId);
}

/**
 * Safe summary list of non-developer accounts for the Developer's View As picker.
 * Deliberately excludes password hashes, NRC numbers, phone numbers, and session tokens.
 */
export function listImpersonationTargets(): ImpersonationTarget[] {
  const rows = db
    .prepare(
      `SELECT ua.id, ua.full_name, ua.google_email, ua.account_status,
              r.slug AS role_slug, r.name AS role_name,
              (SELECT 1 FROM kyc_consents kc WHERE kc.user_id = ua.id LIMIT 1) AS has_consent,
              (SELECT ks.status FROM kyc_submissions ks WHERE ks.user_id = ua.id LIMIT 1) AS kyc_status,
              (SELECT m.status FROM memberships m WHERE m.user_id = ua.id LIMIT 1) AS membership_status,
              (SELECT s.status FROM subscriptions s WHERE s.user_id = ua.id LIMIT 1) AS subscription_status,
              (SELECT pl.name FROM subscriptions s JOIN plans pl ON pl.id = s.plan_id WHERE s.user_id = ua.id LIMIT 1) AS plan_name
       FROM user_accounts ua
       JOIN roles r ON r.id = ua.role_id
       WHERE r.slug IN ('admin', 'staff', 'member')
         AND ua.account_status = 'active'
       ORDER BY r.hierarchy_level DESC, ua.created_at DESC`
    )
    .all() as Array<{
    id: string;
    full_name: string;
    google_email: string;
    account_status: string;
    role_slug: 'admin' | 'staff' | 'member';
    role_name: string;
    has_consent: number | null;
    kyc_status: 'pending' | 'approved' | 'rejected' | null;
    membership_status: string | null;
    subscription_status: string | null;
    plan_name: string | null;
  }>;

  return rows.map((row) => {
    const { permissions } = getUserRoleAndPermissions(row.id);
    return {
      id: row.id,
      fullName: row.full_name,
      googleEmail: row.google_email,
      roleSlug: row.role_slug,
      roleName: row.role_name,
      accountStatus: row.account_status,
      hasConsent: Boolean(row.has_consent),
      kycStatus: row.kyc_status ?? 'not_started',
      membershipStatus: row.membership_status ?? null,
      subscriptionStatus: row.subscription_status ?? null,
      planName: row.plan_name ?? null,
      permissionsCount: permissions.length,
      permissions,
    };
  });
}
