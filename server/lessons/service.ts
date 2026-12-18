import { db, uid } from '../db.ts';
import { logActivity, logErrorToDb } from '../security.ts';
import { enqueueNotificationsForUsers, resolveAudienceUserIds } from '../notifications/service.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';

export interface EffectiveEntitlement {
  planSlug: string | null;
  planName: string;
  isActive: boolean;
  isExpiredOrBlocked: boolean;
  accountInactive: boolean;
  featureFlags: Record<string, boolean | number | string>;
}

/**
 * Resolves the user's current plan entitlement from subscriptions & 30-day free trial.
 * Mirrors SQL public.has_active_learning_membership() so API & RLS stay 100% consistent.
 */
export function resolveUserLearningEntitlement(userId: string, roleSlug: string, permissions: string[]): EffectiveEntitlement {
  if (
    roleSlug === 'developer' ||
    permissions.includes('lessons.create') ||
    permissions.includes('lessons.edit') ||
    permissions.includes('lessons.publish')
  ) {
    return {
      planSlug: 'premium',
      planName: 'Staff / Content Access',
      isActive: true,
      isExpiredOrBlocked: false,
      accountInactive: false,
      featureFlags: { lessons_full: true, lessons_preview: true },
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
      accountInactive: true,
      featureFlags: {},
    };
  }

  if (!areSubscriptionsEnforced()) {
    return {
      planSlug: 'premium',
      planName: 'Open Access',
      isActive: true,
      isExpiredOrBlocked: false,
      accountInactive: false,
      featureFlags: { lessons_full: true, lessons_preview: true },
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
    | {
        status: string;
        end_date: string;
        grace_end_date: string | null;
        slug: string;
        name: string;
        feature_flags: string;
      }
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
        accountInactive: false,
        featureFlags: JSON.parse(String(sub.feature_flags || '{}')),
      };
    }
    return {
      planSlug: null,
      planName: sub.name,
      isActive: false,
      isExpiredOrBlocked: true,
      accountInactive: false,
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
      accountInactive: false,
      featureFlags: JSON.parse(String(mem.feature_flags || '{}')),
    };
  }

  return {
    planSlug: null,
    planName: mem?.name || 'Expired',
    isActive: false,
    isExpiredOrBlocked: true,
    accountInactive: false,
    featureFlags: {},
  };
}

/**
 * Checks whether a member can access a specific lesson inside a course.
 * Rules:
 *  - Editors/Developers always have access
 *  - Deleted or unpublished lessons/courses are unavailable to members
 *  - Suspended, inactive, or deleted accounts remain locked out of all lessons
 *  - Lessons marked Free Preview (is_free_preview) stay open to active accounts even if their trial or subscription has expired
 *  - Paid lessons (and first-lesson free trial previews) require an active trial/subscription or subscriptions enforcement off
 *  - Paid plans (standard, premium, etc.) grant access if plan slug is in course.allowed_plan_slugs OR featureFlags.lessons_full === true
 */
export function checkLessonAccess(params: {
  userId: string;
  roleSlug: string;
  permissions: string[];
  courseAllowedPlanSlugs: string[];
  lessonIsFreePreview: boolean;
  isFirstLessonOfCourse: boolean;
  courseStatus: string;
  lessonStatus: string;
  isDeleted: boolean;
}): { allowed: boolean; lockReason: string | null } {
  const isStaffEditor =
    params.roleSlug === 'developer' ||
    params.permissions.includes('lessons.create') ||
    params.permissions.includes('lessons.edit') ||
    params.permissions.includes('lessons.publish');

  if (isStaffEditor) {
    return { allowed: true, lockReason: null };
  }

  if (params.isDeleted || params.courseStatus !== 'published' || params.lessonStatus !== 'published') {
    return { allowed: false, lockReason: 'This lesson is currently unavailable.' };
  }

  const ent = resolveUserLearningEntitlement(params.userId, params.roleSlug, params.permissions);
  if (ent.accountInactive) {
    return {
      allowed: false,
      lockReason: 'Your trial or subscription has expired. Renew a plan to restore full lesson access (your progress is saved).',
    };
  }

  if (!areSubscriptionsEnforced()) {
    return { allowed: true, lockReason: null };
  }

  // Developer explicitly marked Free Preview (stays open for active accounts even when trial/subscription expired)
  if (params.lessonIsFreePreview) {
    return { allowed: true, lockReason: null };
  }

  if (ent.isExpiredOrBlocked || !ent.planSlug) {
    return {
      allowed: false,
      lockReason: 'Your trial or subscription has expired. Renew a plan to restore full lesson access (your progress is saved).',
    };
  }

  // Free Trial gets selected free lessons & the first lesson of each published course
  if (ent.planSlug === 'free_trial') {
    if (params.isFirstLessonOfCourse) {
      return { allowed: true, lockReason: null };
    }
    return {
      allowed: false,
      lockReason: 'Upgrade to Standard or Premium to unlock this lesson and full course materials.',
    };
  }

  // Paid plan check against course allowed plans & plan feature flags
  const planAllowed =
    params.courseAllowedPlanSlugs.includes(ent.planSlug) ||
    (ent.featureFlags.lessons_full === true && params.courseAllowedPlanSlugs.includes('standard'));

  if (!planAllowed) {
    return {
      allowed: false,
      lockReason: `Upgrade your membership plan to unlock this track (requires ${params.courseAllowedPlanSlugs.join(' or ')}).`,
    };
  }

  return { allowed: true, lockReason: null };
}

export interface LessonTutorBlock {
  id?: string;
  type: 'rich_text' | 'image' | 'video' | 'pdf' | 'external_link' | 'quiz' | 'callout' | 'candle_chart' | string;
  title?: string;
  body?: string;
  variant?: string;
  caption?: string;
  description?: string;
  chart?: {
    steps?: Array<{
      text?: string;
      revealCandles?: number;
      show?: string[];
    }>;
  };
}

export interface LessonTutorSource {
  lessonId: string;
  courseId: string;
  lessonTitle: string;
  moduleTitle: string;
  courseTitle: string;
  courseLevel: string;
  blocks: LessonTutorBlock[];
  allowed: boolean;
  lockReason: string | null;
}

export function checkLessonAccessByLessonId(params: {
  lessonId: string;
  userId: string;
  roleSlug: string;
  permissions: string[];
}): { found: false } | { found: true; courseId: string; allowed: boolean; lockReason: string | null } {
  const lesson = db
    .prepare(
      `SELECT l.id, l.course_id, l.is_free_preview, l.status, l.deleted_at,
              m.deleted_at as mod_deleted,
              c.status as course_status, c.allowed_plan_slugs, c.deleted_at as course_deleted
       FROM lessons l
       JOIN course_modules m ON m.id = l.module_id
       JOIN courses c ON c.id = l.course_id
       WHERE l.id = ? LIMIT 1`
    )
    .get(params.lessonId) as Record<string, unknown> | undefined;

  if (!lesson || lesson.deleted_at || lesson.mod_deleted || lesson.course_deleted) {
    return { found: false };
  }

  const orderedLessons = db
    .prepare(
      `SELECT l.id
       FROM lessons l
       JOIN course_modules m ON m.id = l.module_id
       WHERE l.course_id = ? AND l.deleted_at IS NULL AND m.deleted_at IS NULL
         AND l.status = 'published'
       ORDER BY m.sort_order ASC, l.sort_order ASC`
    )
    .all(String(lesson.course_id)) as Array<{ id: string }>;

  const isFirstLesson = orderedLessons.findIndex((ol) => ol.id === params.lessonId) === 0;
  let allowedPlans = ['standard', 'premium'];
  try {
    if (typeof lesson.allowed_plan_slugs === 'string') {
      allowedPlans = JSON.parse(lesson.allowed_plan_slugs) as string[];
    }
  } catch {
    allowedPlans = ['standard', 'premium'];
  }

  const access = checkLessonAccess({
    userId: params.userId,
    roleSlug: params.roleSlug,
    permissions: params.permissions,
    courseAllowedPlanSlugs: allowedPlans,
    lessonIsFreePreview: Boolean(lesson.is_free_preview),
    isFirstLessonOfCourse: isFirstLesson,
    courseStatus: String(lesson.course_status),
    lessonStatus: String(lesson.status),
    isDeleted: false,
  });

  return {
    found: true,
    courseId: String(lesson.course_id),
    allowed: access.allowed,
    lockReason: access.lockReason,
  };
}

/**
 * Loads a lesson and runs the exact same access check as GET /lessons/play/:id
 * without modifying the existing player route.
 */
export function loadLessonForTutorAccessCheck(params: {
  lessonId: string;
  userId: string;
  roleSlug: string;
  permissions: string[];
}): LessonTutorSource | null {
  const lesson = db
    .prepare(
      `SELECT l.id, l.course_id, l.title, l.blocks, l.is_free_preview, l.status, l.deleted_at,
              m.title as module_title, m.deleted_at as mod_deleted,
              c.title as course_title, c.level as course_level, c.status as course_status,
              c.allowed_plan_slugs, c.deleted_at as course_deleted
       FROM lessons l
       JOIN course_modules m ON m.id = l.module_id
       JOIN courses c ON c.id = l.course_id
       WHERE l.id = ? LIMIT 1`
    )
    .get(params.lessonId) as Record<string, unknown> | undefined;

  if (!lesson || lesson.deleted_at || lesson.mod_deleted || lesson.course_deleted) {
    return null;
  }

  const access = checkLessonAccessByLessonId(params);
  if (!access.found) {
    return null;
  }

  let blocks: LessonTutorBlock[] = [];
  try {
    if (typeof lesson.blocks === 'string') {
      const parsed = JSON.parse(lesson.blocks);
      if (Array.isArray(parsed)) blocks = parsed as LessonTutorBlock[];
    }
  } catch {
    blocks = [];
  }

  return {
    lessonId: String(lesson.id),
    courseId: String(lesson.course_id),
    lessonTitle: String(lesson.title || ''),
    moduleTitle: String(lesson.module_title || ''),
    courseTitle: String(lesson.course_title || ''),
    courseLevel: String(lesson.course_level || 'Beginner'),
    blocks,
    allowed: access.allowed,
    lockReason: access.lockReason,
  };
}

/**
 * Promote any scheduled courses whose scheduled_at timestamp has passed.
 */
export function publishDueScheduledCourses(): void {
  try {
    const due = db
      .prepare(
        `SELECT id, title, allowed_plan_slugs FROM courses
         WHERE status = 'scheduled' AND deleted_at IS NULL AND scheduled_at IS NOT NULL AND datetime(scheduled_at) <= datetime('now')`
      )
      .all() as Array<{ id: string; title: string; allowed_plan_slugs: string }>;

    if (due.length === 0) return;

    db.prepare(`
      UPDATE courses
      SET status = 'published', published_at = COALESCE(published_at, datetime('now')), updated_at = datetime('now')
      WHERE status = 'scheduled' AND deleted_at IS NULL AND scheduled_at IS NOT NULL AND datetime(scheduled_at) <= datetime('now')
    `).run();

    for (const c of due) {
      const plans = JSON.parse(String(c.allowed_plan_slugs || '["standard","premium"]')) as string[];
      const aud = resolveAudienceUserIds({ targetPlans: plans });
      enqueueNotificationsForUsers({
        userIds: aud.userIds,
        category: 'lessons',
        title: `New Course Published: ${c.title}`,
        body: 'A new forex course is now live in your learning library.',
        deepLinkTab: 'lessons',
        deepLinkId: c.id,
        metadata: { courseId: c.id },
      });
    }
  } catch (err) {
    logErrorToDb('lessons.scheduler', 'warn', 'Failed promoting scheduled courses', String(err), {});
  }
}

export function computeLearningStreakDays(userId: string): number {
  const rows = db
    .prepare(
      `SELECT DISTINCT DATE(last_accessed_at) as study_day
       FROM lesson_progress
       WHERE user_id = ?
       ORDER BY study_day DESC
       LIMIT 60`
    )
    .all(userId) as Array<{ study_day: string }>;

  if (rows.length === 0) return 0;

  const daySet = new Set(rows.map((r) => r.study_day));
  const today = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  // Streak is active if studied today or yesterday
  const cursor = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  if (!daySet.has(fmt(cursor))) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    if (!daySet.has(fmt(cursor))) return 0;
  }

  let streak = 0;
  while (daySet.has(fmt(cursor))) {
    streak += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}

export function maybeIssueCourseCertificate(userId: string, courseId: string): { issuedNow: boolean; certificateNumber?: string } {
  const existing = db
    .prepare(`SELECT certificate_number FROM course_certificates WHERE user_id = ? AND course_id = ? LIMIT 1`)
    .get(userId, courseId) as { certificate_number: string } | undefined;

  if (existing) {
    return { issuedNow: false, certificateNumber: existing.certificate_number };
  }

  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM lessons l JOIN course_modules m ON m.id = l.module_id
          WHERE l.course_id = ? AND l.status = 'published' AND l.deleted_at IS NULL AND m.deleted_at IS NULL) as total_lessons,
         (SELECT COUNT(*) FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id
          WHERE lp.user_id = ? AND lp.course_id = ? AND lp.is_completed = 1 AND l.deleted_at IS NULL AND l.status = 'published') as completed_lessons`
    )
    .get(courseId, userId, courseId) as { total_lessons: number; completed_lessons: number };

  if (counts.total_lessons > 0 && counts.completed_lessons >= counts.total_lessons) {
    const user = db.prepare(`SELECT full_name FROM user_accounts WHERE id = ? LIMIT 1`).get(userId) as
      | { full_name: string }
      | undefined;
    const course = db.prepare(`SELECT title FROM courses WHERE id = ? LIMIT 1`).get(courseId) as
      | { title: string }
      | undefined;

    if (!user || !course) return { issuedNow: false };

    const certNumber = `XVII-CERT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${uid().slice(0, 6).toUpperCase()}`;
    db.prepare(`
      INSERT OR IGNORE INTO course_certificates (id, certificate_number, user_id, course_id, member_name, course_title)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(uid(), certNumber, userId, courseId, user.full_name, course.title);

    logActivity(userId, 'course_certificate_issued', 'lessons', { courseId, certNumber });
    return { issuedNow: true, certificateNumber: certNumber };
  }

  return { issuedNow: false };
}

export function writeLessonAuditLog(params: {
  actorUserId: string;
  action: string;
  previousState?: unknown;
  newState?: unknown;
  reason: string;
  ipAddress?: string;
}): void {
  try {
    db.prepare(`
      INSERT INTO role_permission_audit_log (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
    `).run(
      uid(),
      params.actorUserId,
      params.action,
      params.previousState !== undefined ? JSON.stringify(params.previousState) : null,
      params.newState !== undefined ? JSON.stringify(params.newState) : null,
      params.reason,
      params.ipAddress || null
    );
  } catch (err) {
    logErrorToDb('lessons.audit', 'warn', 'Failed writing lesson audit log', String(err), { action: params.action });
  }
}
