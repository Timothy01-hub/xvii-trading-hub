import fs from 'node:fs';
import path from 'node:path';
import type { Request, RequestHandler, Response, Router } from 'express';
import express from 'express';
import { db, LESSONS_MEDIA_ROOT, uid } from '../db.ts';
import {
  extractClientContext,
  getUserRoleAndPermissions,
  logActivity,
  logErrorToDb,
} from '../security.ts';
import { sanitizeText } from '../validators.ts';
import {
  getActiveVideoProviderConfig,
  issueSignedMediaAccess,
  type MediaType,
  storePrivateLessonMedia,
  validateAndDecodeBase64Media,
  verifyMediaAccessToken,
} from './videoProvider.ts';
import {
  checkLessonAccess,
  checkLessonAccessByLessonId,
  computeLearningStreakDays,
  maybeIssueCourseCertificate,
  publishDueScheduledCourses,
  resolveUserLearningEntitlement,
  writeLessonAuditLog,
} from './service.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';
import { enqueueNotificationsForUsers, resolveAudienceUserIds } from '../notifications/service.ts';
import {
  type CalloutVariant,
  type CandleChartSpec,
  validateLessonBlocksForSave,
} from './candle-chart.ts';
import {
  applyCourseImport,
  buildPlan,
  type ImportMode,
  loadExistingImportState,
  MAX_PACKAGE_BYTES,
  validatePackage,
} from './import.ts';

export interface AuthedLessonRequest extends Request {
  authUser?: {
    id: string;
    sessionId: string;
    roleSlug: string;
    roleName: string;
    permissions: string[];
  };
}

interface LessonRouterDeps {
  requireAuth: RequestHandler;
  requirePermission: (permCode: string) => RequestHandler;
  requireAnyPermission: (permCodes: string[]) => RequestHandler;
  checkIdempotency: RequestHandler;
}

interface LessonBlock {
  id: string;
  type: 'rich_text' | 'image' | 'video' | 'pdf' | 'external_link' | 'quiz' | 'callout' | 'candle_chart';
  title?: string;
  body?: string;
  url?: string;
  description?: string;
  assetId?: string;
  quizId?: string;
  caption?: string;
  alt?: string;
  variant?: CalloutVariant;
  chart?: CandleChartSpec;
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || `item-${uid().slice(0, 6)}`
  );
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try {
    if (typeof raw !== 'string') return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function createLessonsRouter(deps: LessonRouterDeps): Router {
  const router = express.Router();
  const { requireAuth, requirePermission, requireAnyPermission, checkIdempotency } = deps;
  const lastImportApplyByUser = new Map<string, number>();

  const requireDeveloperOnly: RequestHandler = (req: AuthedLessonRequest, res: Response, next) => {
    if (req.authUser?.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can import course packages.' });
      return;
    }
    next();
  };

  const enforceImportSizeLimit: RequestHandler = (req: Request, res: Response, next) => {
    const contentLength = Number(req.header('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_PACKAGE_BYTES) {
      res.status(413).json({ error: 'Course package exceeds maximum size of 2 MB.' });
      return;
    }
    try {
      const bodyStr = req.body === undefined ? '' : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (Buffer.byteLength(bodyStr, 'utf8') > MAX_PACKAGE_BYTES) {
        res.status(413).json({ error: 'Course package exceeds maximum size of 2 MB.' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Invalid course package JSON payload.' });
      return;
    }
    next();
  };

  // --------------------------------------------------------------------------
  // CATEGORIES (Read authenticated; Create/Edit with lessons.create/edit)
  // --------------------------------------------------------------------------
  router.get('/lessons/categories', requireAuth, (_req: AuthedLessonRequest, res: Response) => {
    const rows = db
      .prepare(`SELECT id, slug, name, description, sort_order, is_active FROM lesson_categories WHERE is_active = 1 ORDER BY sort_order ASC, name ASC`)
      .all() as Array<Record<string, unknown>>;
    res.json({
      categories: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        sortOrder: Number(r.sort_order),
        isActive: Boolean(r.is_active),
      })),
    });
  });

  router.post(
    '/lessons/categories',
    requireAuth,
    requireAnyPermission(['lessons.create', 'lessons.edit']),
    checkIdempotency,
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const name = sanitizeText(req.body?.name, 80);
      const description = sanitizeText(req.body?.description, 240);
      if (name.length < 2) {
        res.status(400).json({ error: 'Category name must be at least 2 characters.' });
        return;
      }
      const slug = slugify(req.body?.slug || name);
      const id = uid();
      try {
        const maxSort = db.prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM lesson_categories`).get() as { m: number };
        db.prepare(`
          INSERT INTO lesson_categories (id, slug, name, description, sort_order, created_by)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(id, slug, name, description, Number(maxSort.m) + 1, req.authUser!.id);

        writeLessonAuditLog({
          actorUserId: req.authUser!.id,
          action: 'lesson_category_created',
          newState: { id, slug, name },
          reason: `Created category ${name}`,
          ipAddress: ctx.ip,
        });

        res.status(201).json({ id, slug, name });
      } catch {
        res.status(409).json({ error: 'A category with this name already exists.' });
      }
    }
  );

  // --------------------------------------------------------------------------
  // MEMBER HOME CARDS: CONTINUE LEARNING, RECOMMENDED NEXT, STREAK & RECENT
  // --------------------------------------------------------------------------
  router.get('/lessons/home', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    publishDueScheduledCourses();
    const userId = req.authUser!.id;
    const ent = resolveUserLearningEntitlement(userId, req.authUser!.roleSlug, req.authUser!.permissions);
    const streakDays = computeLearningStreakDays(userId);

    // Continue Learning: most recently accessed incomplete lesson
    const continueRow = db
      .prepare(
        `SELECT lp.lesson_id, lp.course_id, lp.last_position_seconds, lp.last_accessed_at,
                l.title as lesson_title, l.estimated_minutes, l.is_free_preview, l.sort_order as lesson_sort,
                m.sort_order as mod_sort,
                c.title as course_title, c.level, c.allowed_plan_slugs, c.status as course_status
         FROM lesson_progress lp
         JOIN lessons l ON l.id = lp.lesson_id
         JOIN course_modules m ON m.id = l.module_id
         JOIN courses c ON c.id = lp.course_id
         WHERE lp.user_id = ? AND lp.is_completed = 0
           AND l.deleted_at IS NULL AND m.deleted_at IS NULL AND c.deleted_at IS NULL AND c.status = 'published'
         ORDER BY lp.last_accessed_at DESC
         LIMIT 1`
      )
      .get(userId) as Record<string, unknown> | undefined;

    // Rule-based Recommended Next Lesson: first uncompleted accessible lesson in any published course
    const publishedCourses = db
      .prepare(
        `SELECT c.id, c.title, c.level, c.allowed_plan_slugs, c.status
         FROM courses c
         WHERE c.status = 'published' AND c.deleted_at IS NULL
         ORDER BY c.sort_order ASC, c.created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    let recommendedNext: Record<string, unknown> | null = null;
    for (const c of publishedCourses) {
      const allowedPlans = safeJsonParse<string[]>(c.allowed_plan_slugs, ['standard', 'premium']);
      const lessons = db
        .prepare(
          `SELECT l.id, l.title, l.summary, l.estimated_minutes, l.is_free_preview, l.status,
                  m.title as module_title,
                  COALESCE(lp.is_completed, 0) as is_completed
           FROM lessons l
           JOIN course_modules m ON m.id = l.module_id
           LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = ?
           WHERE l.course_id = ? AND l.deleted_at IS NULL AND m.deleted_at IS NULL AND l.status = 'published'
           ORDER BY m.sort_order ASC, l.sort_order ASC`
        )
        .all(userId, String(c.id)) as Array<Record<string, unknown>>;

      const nextUnfinished = lessons.find((l) => Number(l.is_completed) === 0);
      if (nextUnfinished) {
        const idx = lessons.indexOf(nextUnfinished);
        const access = checkLessonAccess({
          userId,
          roleSlug: req.authUser!.roleSlug,
          permissions: req.authUser!.permissions,
          courseAllowedPlanSlugs: allowedPlans,
          lessonIsFreePreview: Boolean(nextUnfinished.is_free_preview),
          isFirstLessonOfCourse: idx === 0,
          courseStatus: String(c.status),
          lessonStatus: String(nextUnfinished.status),
          isDeleted: false,
        });
        recommendedNext = {
          lessonId: nextUnfinished.id,
          lessonTitle: nextUnfinished.title,
          moduleTitle: nextUnfinished.module_title,
          courseId: c.id,
          courseTitle: c.title,
          level: c.level,
          estimatedMinutes: Number(nextUnfinished.estimated_minutes),
          isFreePreview: Boolean(nextUnfinished.is_free_preview),
          hasAccess: access.allowed,
        };
        break;
      }
    }

    const recentActivity = db
      .prepare(
        `SELECT lp.lesson_id, lp.course_id, lp.is_completed, lp.last_accessed_at,
                l.title as lesson_title, c.title as course_title
         FROM lesson_progress lp
         JOIN lessons l ON l.id = lp.lesson_id
         JOIN courses c ON c.id = lp.course_id
         WHERE lp.user_id = ? AND l.deleted_at IS NULL AND c.deleted_at IS NULL
         ORDER BY lp.last_accessed_at DESC
         LIMIT 5`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const bookmarks = db
      .prepare(
        `SELECT lb.lesson_id, l.title as lesson_title, l.course_id, c.title as course_title, lb.created_at
         FROM lesson_bookmarks lb
         JOIN lessons l ON l.id = lb.lesson_id
         JOIN courses c ON c.id = l.course_id
         WHERE lb.user_id = ? AND l.deleted_at IS NULL AND c.deleted_at IS NULL
         ORDER BY lb.created_at DESC LIMIT 8`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const certificates = db
      .prepare(
        `SELECT id, certificate_number, course_id, member_name, course_title, issued_at
         FROM course_certificates WHERE user_id = ? ORDER BY issued_at DESC`
      )
      .all(userId) as Array<Record<string, unknown>>;

    const completedStats = db
      .prepare(`SELECT COUNT(*) as completed_count FROM lesson_progress WHERE user_id = ? AND is_completed = 1`)
      .get(userId) as { completed_count: number };

    res.json({
      entitlement: ent,
      streakDays,
      completedLessonsCount: Number(completedStats.completed_count || 0),
      continueLearning: continueRow
        ? {
            lessonId: continueRow.lesson_id,
            lessonTitle: continueRow.lesson_title,
            courseId: continueRow.course_id,
            courseTitle: continueRow.course_title,
            level: continueRow.level,
            lastPositionSeconds: Number(continueRow.last_position_seconds || 0),
            lastAccessedAt: continueRow.last_accessed_at,
          }
        : null,
      recommendedNext,
      recentActivity: recentActivity.map((r) => ({
        lessonId: r.lesson_id,
        lessonTitle: r.lesson_title,
        courseId: r.course_id,
        courseTitle: r.course_title,
        isCompleted: Boolean(r.is_completed),
        lastAccessedAt: r.last_accessed_at,
      })),
      bookmarks: bookmarks.map((b) => ({
        lessonId: b.lesson_id,
        lessonTitle: b.lesson_title,
        courseId: b.course_id,
        courseTitle: b.course_title,
        createdAt: b.created_at,
      })),
      certificates: certificates.map((cert) => ({
        id: cert.id,
        certificateNumber: cert.certificate_number,
        courseId: cert.course_id,
        memberName: cert.member_name,
        courseTitle: cert.course_title,
        issuedAt: cert.issued_at,
      })),
    });
  });

  // --------------------------------------------------------------------------
  // COURSE CATALOGUE (Search, Filters, Sorting, Clear Locked/Upgrade State)
  // --------------------------------------------------------------------------
  router.get('/lessons/catalogue', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    publishDueScheduledCourses();
    const userId = req.authUser!.id;
    const ent = resolveUserLearningEntitlement(userId, req.authUser!.roleSlug, req.authUser!.permissions);

    const q = sanitizeText(req.query.q, 80).toLowerCase();
    const categoryId = sanitizeText(req.query.category, 80);
    const level = sanitizeText(req.query.level, 30);
    const accessFilter = sanitizeText(req.query.access, 30); // all | free | premium
    const sortBy = sanitizeText(req.query.sort, 30) || 'order'; // order | newest | title | duration

    if (q) {
      logActivity(userId, 'course_search', 'lessons', { query: q, categoryId, level, accessFilter });
    }

    const clauses = [`c.status = 'published'`, `c.deleted_at IS NULL`];
    const params: Array<string | number> = [];

    if (categoryId && categoryId !== 'all') {
      clauses.push(`(c.category_id = ? OR cat.slug = ?)`);
      params.push(categoryId, categoryId);
    }
    if (level && level !== 'all') {
      clauses.push(`c.level = ?`);
      params.push(level);
    }
    if (q) {
      clauses.push(`(LOWER(c.title) LIKE ? OR LOWER(c.description) LIKE ? OR LOWER(c.tags) LIKE ?)`);
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }

    let orderSql = `c.sort_order ASC, c.created_at DESC`;
    if (sortBy === 'newest') orderSql = `COALESCE(c.published_at, c.created_at) DESC`;
    else if (sortBy === 'title') orderSql = `c.title ASC`;
    else if (sortBy === 'duration') orderSql = `c.estimated_duration_minutes ASC`;

    const courses = db
      .prepare(
        `SELECT c.*, cat.name as category_name, cat.slug as category_slug
         FROM courses c
         JOIN lesson_categories cat ON cat.id = c.category_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY ${orderSql}`
      )
      .all(...params) as Array<Record<string, unknown>>;

    const mapped = courses
      .map((c) => {
        const allowedPlans = safeJsonParse<string[]>(c.allowed_plan_slugs, ['standard', 'premium']);
        const lessons = db
          .prepare(
            `SELECT l.id, l.is_free_preview, l.status,
                    COALESCE(lp.is_completed, 0) as is_completed
             FROM lessons l
             JOIN course_modules m ON m.id = l.module_id
             LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = ?
             WHERE l.course_id = ? AND l.status = 'published' AND l.deleted_at IS NULL AND m.deleted_at IS NULL`
          )
          .all(userId, String(c.id)) as Array<{
          id: string;
          is_free_preview: number;
          status: string;
          is_completed: number;
        }>;

        const totalLessons = lessons.length;
        const completedLessons = lessons.filter((l) => Number(l.is_completed) === 1).length;
        const freePreviewCount = lessons.filter((l) => Number(l.is_free_preview) === 1).length;
        const progressPercent = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;

        // Does user have full course access or only preview/locked?
        const hasFullAccess =
          req.authUser!.roleSlug === 'developer' ||
          req.authUser!.permissions.includes('lessons.edit') ||
          (!ent.isExpiredOrBlocked &&
            (!areSubscriptionsEnforced() ||
              (ent.planSlug !== null &&
                ent.planSlug !== 'free_trial' &&
                (allowedPlans.includes(ent.planSlug) ||
                  (ent.featureFlags.lessons_full === true && allowedPlans.includes('standard'))))));

        const hasAnyPreview =
          !ent.accountInactive &&
          (freePreviewCount > 0 || (!ent.isExpiredOrBlocked && ent.planSlug === 'free_trial' && totalLessons > 0));
        const isFreeTierCourse = allowedPlans.includes('free_trial');

        return {
          id: c.id,
          slug: c.slug,
          categoryId: c.category_id,
          categoryName: c.category_name,
          categorySlug: c.category_slug,
          title: c.title,
          description: c.description,
          coverImageUrl: c.cover_image_url,
          level: c.level,
          estimatedDurationMinutes: Number(c.estimated_duration_minutes),
          language: c.language,
          tags: safeJsonParse<string[]>(c.tags, []),
          allowedPlanSlugs: allowedPlans,
          isTradingRelated: Boolean(c.is_trading_related),
          totalLessons,
          completedLessons,
          progressPercent,
          freePreviewCount,
          hasFullAccess,
          hasPreviewAccess: hasAnyPreview,
          isFreeAvailable: isFreeTierCourse || freePreviewCount > 0,
          publishedAt: c.published_at || c.created_at,
        };
      })
      .filter((c) => {
        if (accessFilter === 'free') return c.isFreeAvailable;
        if (accessFilter === 'premium') return !c.allowedPlanSlugs.includes('free_trial') || c.allowedPlanSlugs.includes('premium');
        return true;
      });

    res.json({ courses: mapped, entitlement: ent });
  });

  // --------------------------------------------------------------------------
  // COURSE SYLLABUS & PROGRESS DETAIL
  // --------------------------------------------------------------------------
  router.get('/lessons/courses/:id', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    publishDueScheduledCourses();
    const userId = req.authUser!.id;
    const isEditor =
      req.authUser!.roleSlug === 'developer' ||
      req.authUser!.permissions.includes('lessons.create') ||
      req.authUser!.permissions.includes('lessons.edit');

    const course = db
      .prepare(
        `SELECT c.*, cat.name as category_name
         FROM courses c
         JOIN lesson_categories cat ON cat.id = c.category_id
         WHERE (c.id = ? OR c.slug = ?) AND c.deleted_at IS NULL LIMIT 1`
      )
      .get(req.params.id, req.params.id) as Record<string, unknown> | undefined;

    if (!course || (!isEditor && course.status !== 'published')) {
      res.status(404).json({ error: 'Course not found.' });
      return;
    }

    const allowedPlans = safeJsonParse<string[]>(course.allowed_plan_slugs, ['standard', 'premium']);
    const ent = resolveUserLearningEntitlement(userId, req.authUser!.roleSlug, req.authUser!.permissions);

    const modules = db
      .prepare(
        `SELECT id, title, description, sort_order
         FROM course_modules
         WHERE course_id = ? AND deleted_at IS NULL
         ORDER BY sort_order ASC, created_at ASC`
      )
      .all(String(course.id)) as Array<Record<string, unknown>>;

    const allCourseLessons = db
      .prepare(
        `SELECT l.id, l.module_id, l.slug, l.title, l.summary, l.estimated_minutes,
                l.is_free_preview, l.is_trading_related, l.status, l.sort_order,
                COALESCE(lp.is_completed, 0) as is_completed,
                COALESCE(lp.last_position_seconds, 0) as last_position_seconds,
                CASE WHEN lb.id IS NOT NULL THEN 1 ELSE 0 END as is_bookmarked
         FROM lessons l
         JOIN course_modules m ON m.id = l.module_id
         LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = ?
         LEFT JOIN lesson_bookmarks lb ON lb.lesson_id = l.id AND lb.user_id = ?
         WHERE l.course_id = ? AND l.deleted_at IS NULL AND m.deleted_at IS NULL
           ${isEditor ? '' : `AND l.status = 'published'`}
         ORDER BY m.sort_order ASC, l.sort_order ASC`
      )
      .all(userId, userId, String(course.id)) as Array<Record<string, unknown>>;

    let firstLessonId: string | null = allCourseLessons[0] ? String(allCourseLessons[0].id) : null;

    const mappedModules = modules.map((m) => {
      const modLessons = allCourseLessons
        .filter((l) => l.module_id === m.id)
        .map((l) => {
          const access = checkLessonAccess({
            userId,
            roleSlug: req.authUser!.roleSlug,
            permissions: req.authUser!.permissions,
            courseAllowedPlanSlugs: allowedPlans,
            lessonIsFreePreview: Boolean(l.is_free_preview),
            isFirstLessonOfCourse: String(l.id) === firstLessonId,
            courseStatus: String(course.status),
            lessonStatus: String(l.status),
            isDeleted: false,
          });
          return {
            id: l.id,
            moduleId: l.module_id,
            slug: l.slug,
            title: l.title,
            summary: l.summary,
            estimatedMinutes: Number(l.estimated_minutes),
            isFreePreview: Boolean(l.is_free_preview),
            isTradingRelated: Boolean(l.is_trading_related),
            status: l.status,
            sortOrder: Number(l.sort_order),
            isCompleted: Boolean(l.is_completed),
            lastPositionSeconds: Number(l.last_position_seconds),
            isBookmarked: Boolean(l.is_bookmarked),
            hasAccess: access.allowed,
            lockReason: access.lockReason,
          };
        });
      return {
        id: m.id,
        title: m.title,
        description: m.description,
        sortOrder: Number(m.sort_order),
        lessons: modLessons,
      };
    });

    const totalLessons = allCourseLessons.length;
    const completedLessons = allCourseLessons.filter((l) => Number(l.is_completed) === 1).length;
    const progressPercent = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;

    const cert = db
      .prepare(`SELECT id, certificate_number, member_name, course_title, issued_at FROM course_certificates WHERE user_id = ? AND course_id = ? LIMIT 1`)
      .get(userId, String(course.id)) as Record<string, unknown> | undefined;

    res.json({
      course: {
        id: course.id,
        slug: course.slug,
        categoryId: course.category_id,
        categoryName: course.category_name,
        title: course.title,
        description: course.description,
        coverImageUrl: course.cover_image_url,
        level: course.level,
        estimatedDurationMinutes: Number(course.estimated_duration_minutes),
        language: course.language,
        tags: safeJsonParse<string[]>(course.tags, []),
        status: course.status,
        allowedPlanSlugs: allowedPlans,
        customFields: safeJsonParse<Record<string, unknown>>(course.custom_fields, {}),
        isTradingRelated: Boolean(course.is_trading_related),
        totalLessons,
        completedLessons,
        progressPercent,
      },
      modules: mappedModules,
      certificate: cert
        ? {
            id: cert.id,
            certificateNumber: cert.certificate_number,
            courseId: course.id,
            memberName: cert.member_name,
            courseTitle: cert.course_title,
            issuedAt: cert.issued_at,
          }
        : null,
      entitlement: ent,
    });
  });

  // --------------------------------------------------------------------------
  // LESSON PLAYER (Entitlement Checked + Signed Media URLs + Quiz + Notes)
  // --------------------------------------------------------------------------
  router.get('/lessons/play/:id', requireAuth, async (req: AuthedLessonRequest, res: Response) => {
    const userId = req.authUser!.id;
    const lessonId = String(req.params.id);

    try {
      const lesson = db
        .prepare(
          `SELECT l.*, m.title as module_title, m.sort_order as mod_sort, m.deleted_at as mod_deleted,
                  c.title as course_title, c.status as course_status, c.allowed_plan_slugs, c.deleted_at as course_deleted
           FROM lessons l
           JOIN course_modules m ON m.id = l.module_id
           JOIN courses c ON c.id = l.course_id
           WHERE l.id = ? LIMIT 1`
        )
        .get(lessonId) as Record<string, unknown> | undefined;

      if (!lesson || lesson.deleted_at || lesson.mod_deleted || lesson.course_deleted) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }

      const orderedLessons = db
        .prepare(
          `SELECT l.id, l.title
           FROM lessons l
           JOIN course_modules m ON m.id = l.module_id
           WHERE l.course_id = ? AND l.deleted_at IS NULL AND m.deleted_at IS NULL
             AND l.status = 'published'
           ORDER BY m.sort_order ASC, l.sort_order ASC`
        )
        .all(String(lesson.course_id)) as Array<{ id: string; title: string }>;

      const currentIdx = orderedLessons.findIndex((ol) => ol.id === lessonId);
      const isFirstLesson = currentIdx === 0;
      const allowedPlans = safeJsonParse<string[]>(lesson.allowed_plan_slugs, ['standard', 'premium']);

      const access = checkLessonAccess({
        userId,
        roleSlug: req.authUser!.roleSlug,
        permissions: req.authUser!.permissions,
        courseAllowedPlanSlugs: allowedPlans,
        lessonIsFreePreview: Boolean(lesson.is_free_preview),
        isFirstLessonOfCourse: isFirstLesson,
        courseStatus: String(lesson.course_status),
        lessonStatus: String(lesson.status),
        isDeleted: false,
      });

      if (!access.allowed) {
        res.status(403).json({
          locked: true,
          error: access.lockReason || 'Upgrade your membership plan to unlock this lesson.',
          courseId: lesson.course_id,
          courseTitle: lesson.course_title,
          allowedPlanSlugs: allowedPlans,
        });
        return;
      }

      const userRow = db
        .prepare(`SELECT full_name, low_data_mode FROM user_accounts WHERE id = ? LIMIT 1`)
        .get(userId) as { full_name: string; low_data_mode: number } | undefined;

      // Resolve private media assets with short-lived signed URLs
      const rawBlocks = safeJsonParse<LessonBlock[]>(lesson.blocks, []);
      const hydratedBlocks = await Promise.all(
        rawBlocks.map(async (b) => {
          if ((b.type === 'video' || b.type === 'pdf' || b.type === 'image') && b.assetId) {
            const asset = db
              .prepare(`SELECT * FROM lesson_media_assets WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
              .get(b.assetId) as Record<string, unknown> | undefined;
            if (!asset) {
              return { ...b, mediaError: 'Media file is unavailable or was removed.' };
            }
            const signed = await issueSignedMediaAccess({
              assetId: String(asset.id),
              provider: asset.provider as 'cloudflare_stream' | 'supabase_storage' | 'local_private',
              mediaType: asset.media_type as MediaType,
              storageKey: String(asset.storage_key),
              externalUid: asset.external_uid ? String(asset.external_uid) : null,
              userId,
              userName: userRow?.full_name || 'Member',
              preferredQuality: userRow?.low_data_mode ? '360p' : '480p',
            });
            return {
              ...b,
              signedUrl: signed.signedUrl,
              expiresAt: signed.expiresAt,
              qualities: signed.qualities,
              watermarkText: signed.watermarkText,
              originalFilename: String(asset.original_filename),
              sizeBytes: Number(asset.size_bytes),
            };
          }
          return b;
        })
      );

      // Record view & upsert lesson_progress
      db.prepare(`
        INSERT INTO lesson_progress (id, user_id, course_id, lesson_id, view_count, last_accessed_at)
        VALUES (?, ?, ?, ?, 1, datetime('now'))
        ON CONFLICT(user_id, lesson_id) DO UPDATE SET
          view_count = view_count + 1,
          last_accessed_at = datetime('now')
      `).run(uid(), userId, String(lesson.course_id), lessonId);

      logActivity(userId, 'lesson_view', 'lessons', {
        courseId: lesson.course_id,
        lessonId,
        title: lesson.title,
      });

      const progressRow = db
        .prepare(`SELECT is_completed, last_position_seconds, time_spent_seconds FROM lesson_progress WHERE user_id = ? AND lesson_id = ? LIMIT 1`)
        .get(userId, lessonId) as { is_completed: number; last_position_seconds: number; time_spent_seconds: number } | undefined;

      const bookmarkRow = db
        .prepare(`SELECT id FROM lesson_bookmarks WHERE user_id = ? AND lesson_id = ? LIMIT 1`)
        .get(userId, lessonId);

      const noteRow = db
        .prepare(`SELECT content, updated_at FROM lesson_notes WHERE user_id = ? AND lesson_id = ? LIMIT 1`)
        .get(userId, lessonId) as { content: string; updated_at: string } | undefined;

      // Quiz + questions (never expose correct answers prior to submission)
      const quizRow = db
        .prepare(`SELECT * FROM quizzes WHERE lesson_id = ? AND deleted_at IS NULL LIMIT 1`)
        .get(lessonId) as Record<string, unknown> | undefined;

      let quizPayload: Record<string, unknown> | null = null;
      if (quizRow) {
        const questions = db
          .prepare(`SELECT id, question_type, prompt, options, sort_order FROM quiz_questions WHERE quiz_id = ? ORDER BY sort_order ASC`)
          .all(String(quizRow.id)) as Array<Record<string, unknown>>;

        const attempts = db
          .prepare(
            `SELECT id, score_percent, correct_count, total_questions, passed, attempt_number, submitted_at
             FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? ORDER BY attempt_number DESC`
          )
          .all(String(quizRow.id), userId) as Array<Record<string, unknown>>;

        quizPayload = {
          id: quizRow.id,
          title: quizRow.title,
          passMarkPercent: Number(quizRow.pass_mark_percent),
          maxAttempts: quizRow.max_attempts !== null ? Number(quizRow.max_attempts) : null,
          questions: questions.map((qq) => ({
            id: qq.id,
            questionType: qq.question_type,
            prompt: qq.prompt,
            options: safeJsonParse<string[]>(qq.options, []),
            sortOrder: Number(qq.sort_order),
          })),
          attempts: attempts.map((a) => ({
            id: a.id,
            scorePercent: Number(a.score_percent),
            correctCount: Number(a.correct_count),
            totalQuestions: Number(a.total_questions),
            passed: Boolean(a.passed),
            attemptNumber: Number(a.attempt_number),
            submittedAt: a.submitted_at,
          })),
        };
      }

      // Editable versioned trading risk disclaimer
      let tradingDisclaimer: { version: string; riskWarning: string; isDraft: boolean } | null = null;
      if (lesson.is_trading_related) {
        const doc = db
          .prepare(`SELECT version, risk_warning, is_draft_for_legal_review FROM legal_documents WHERE doc_type = 'trading_disclaimer' AND is_current = 1 LIMIT 1`)
          .get() as { version: string; risk_warning: string; is_draft_for_legal_review: number } | undefined;
        if (doc) {
          tradingDisclaimer = {
            version: doc.version,
            riskWarning: doc.risk_warning,
            isDraft: Boolean(doc.is_draft_for_legal_review),
          };
        }
      }

      res.json({
        lesson: {
          id: lesson.id,
          courseId: lesson.course_id,
          courseTitle: lesson.course_title,
          moduleId: lesson.module_id,
          moduleTitle: lesson.module_title,
          title: lesson.title,
          summary: lesson.summary,
          estimatedMinutes: Number(lesson.estimated_minutes),
          isFreePreview: Boolean(lesson.is_free_preview),
          isTradingRelated: Boolean(lesson.is_trading_related),
          currentVersion: Number(lesson.current_version),
          customFields: safeJsonParse<Record<string, unknown>>(lesson.custom_fields, {}),
          blocks: hydratedBlocks,
        },
        progress: {
          isCompleted: Boolean(progressRow?.is_completed),
          lastPositionSeconds: Number(progressRow?.last_position_seconds || 0),
          timeSpentSeconds: Number(progressRow?.time_spent_seconds || 0),
        },
        isBookmarked: Boolean(bookmarkRow),
        note: noteRow ? { content: noteRow.content, updatedAt: noteRow.updated_at } : { content: '', updatedAt: null },
        quiz: quizPayload,
        tradingDisclaimer,
        navigation: {
          prevLesson: currentIdx > 0 ? orderedLessons[currentIdx - 1] : null,
          nextLesson: currentIdx >= 0 && currentIdx < orderedLessons.length - 1 ? orderedLessons[currentIdx + 1] : null,
        },
      });
    } catch (err) {
      logErrorToDb(
        'lessons.play',
        'error',
        err instanceof Error ? err.message : 'Failed loading lesson player',
        err instanceof Error ? err.stack || null : null,
        { lessonId },
        userId
      );
      res.status(500).json({ error: 'Unable to load this lesson right now. Please retry.' });
    }
  });

  // --------------------------------------------------------------------------
  // SIGNED PRIVATE MEDIA STREAMING (Short-lived HMAC token + Range support)
  // --------------------------------------------------------------------------
  router.get('/lessons/media/stream/:token', (req: Request, res: Response) => {
    const parsed = verifyMediaAccessToken(String(req.params.token));
    if (!parsed) {
      res.status(403).json({ error: 'Media link expired. Refresh the lesson to obtain a new link.' });
      return;
    }

    const asset = db
      .prepare(`SELECT * FROM lesson_media_assets WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
      .get(parsed.assetId) as
      | {
          id: string;
          course_id: string | null;
          lesson_id: string | null;
          media_type: MediaType;
          storage_key: string;
          original_filename: string;
          mime_type: string;
        }
      | undefined;

    if (!asset) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }

    const { roleSlug, permissions } = getUserRoleAndPermissions(parsed.userId);
    const ent = resolveUserLearningEntitlement(parsed.userId, roleSlug, permissions);
    if (ent.accountInactive) {
      res.status(403).json({ error: 'Account inactive or suspended. Access denied.' });
      return;
    }

    if (asset.lesson_id) {
      const access = checkLessonAccessByLessonId({
        lessonId: asset.lesson_id,
        userId: parsed.userId,
        roleSlug,
        permissions,
      });
      if (!access.found) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({ error: access.lockReason || 'Upgrade your membership plan to unlock this media.' });
        return;
      }
    } else if (asset.course_id) {
      const candidateLessons = db
        .prepare(`SELECT id, blocks FROM lessons WHERE course_id = ? AND deleted_at IS NULL AND blocks LIKE ?`)
        .all(asset.course_id, `%${asset.id}%`) as Array<{ id: string; blocks: string }>;
      const matching = candidateLessons.filter((l) =>
        safeJsonParse<Array<{ assetId?: string }>>(l.blocks, []).some((b) => b?.assetId === asset.id)
      );
      if (matching.length > 0) {
        const anyAllowed = matching.some((l) => {
          const chk = checkLessonAccessByLessonId({
            lessonId: l.id,
            userId: parsed.userId,
            roleSlug,
            permissions,
          });
          return chk.found && chk.allowed;
        });
        if (!anyAllowed) {
          res.status(403).json({ error: 'Your trial or subscription has expired. Renew a plan to unlock this media.' });
          return;
        }
      }
    }

    const fullPath = path.resolve(LESSONS_MEDIA_ROOT, asset.storage_key);
    if (!fullPath.startsWith(LESSONS_MEDIA_ROOT + path.sep) || !fs.existsSync(fullPath)) {
      logErrorToDb(
        'lessons.media',
        'error',
        'Private lesson media file missing from disk',
        null,
        { assetId: asset.id, lessonId: asset.lesson_id, courseId: asset.course_id },
        parsed.userId
      );
      res.status(404).json({ error: 'Lesson media file could not be located.' });
      return;
    }

    const stat = fs.statSync(fullPath);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Content-Disposition', `inline; filename="${asset.original_filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const range = req.headers.range;
    if (range && asset.media_type === 'video') {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10) || 0;
      const end = parts[1] ? Math.min(stat.size - 1, parseInt(parts[1], 10)) : stat.size - 1;
      if (start >= stat.size || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', end - start + 1);
      res.setHeader('Content-Type', asset.mime_type);
      fs.createReadStream(fullPath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', stat.size);
    res.setHeader('Content-Type', asset.mime_type);
    res.setHeader('Accept-Ranges', 'bytes');
    fs.createReadStream(fullPath).pipe(res);
  });

  // --------------------------------------------------------------------------
  // PROGRESS, BOOKMARKS, AUTOSAVED NOTES, QUIZZES & CONTENT REPORTS
  // --------------------------------------------------------------------------
  router.post('/lessons/:id/progress', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    const userId = req.authUser!.id;
    const lessonId = String(req.params.id);

    try {
      const access = checkLessonAccessByLessonId({
        lessonId,
        userId,
        roleSlug: req.authUser!.roleSlug,
        permissions: req.authUser!.permissions,
      });
      if (!access.found) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({
          locked: true,
          error: access.lockReason || 'Upgrade your membership plan to unlock this lesson.',
        });
        return;
      }
      const lesson = { id: lessonId, course_id: access.courseId };

      const markCompleted = req.body?.isCompleted;
      const positionSeconds = Number.isFinite(Number(req.body?.lastPositionSeconds))
        ? Math.max(0, Math.round(Number(req.body.lastPositionSeconds)))
        : undefined;
      const addTimeSeconds = Number.isFinite(Number(req.body?.addTimeSeconds))
        ? Math.min(300, Math.max(0, Math.round(Number(req.body.addTimeSeconds))))
        : 0;

      const existing = db
        .prepare(`SELECT id, is_completed, last_position_seconds, time_spent_seconds FROM lesson_progress WHERE user_id = ? AND lesson_id = ? LIMIT 1`)
        .get(userId, lessonId) as
        | { id: string; is_completed: number; last_position_seconds: number; time_spent_seconds: number }
        | undefined;

      const nextCompleted = markCompleted !== undefined ? (markCompleted ? 1 : 0) : existing?.is_completed ?? 0;
      const nextPos = positionSeconds !== undefined ? positionSeconds : existing?.last_position_seconds ?? 0;

      if (existing) {
        db.prepare(`
          UPDATE lesson_progress
          SET is_completed = ?,
              completed_at = CASE WHEN ? = 1 AND completed_at IS NULL THEN datetime('now') WHEN ? = 0 THEN NULL ELSE completed_at END,
              last_position_seconds = ?,
              time_spent_seconds = time_spent_seconds + ?,
              last_accessed_at = datetime('now')
          WHERE id = ?
        `).run(nextCompleted, nextCompleted, nextCompleted, nextPos, addTimeSeconds, existing.id);
      } else {
        db.prepare(`
          INSERT INTO lesson_progress (id, user_id, course_id, lesson_id, is_completed, completed_at, last_position_seconds, time_spent_seconds)
          VALUES (?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END, ?, ?)
        `).run(uid(), userId, lesson.course_id, lessonId, nextCompleted, nextCompleted, nextPos, addTimeSeconds);
      }

      if (markCompleted === true) {
        logActivity(userId, 'lesson_completed', 'lessons', { courseId: lesson.course_id, lessonId });
      } else if (addTimeSeconds > 0) {
        logActivity(userId, 'lesson_time_spent', 'lessons', { courseId: lesson.course_id, lessonId, seconds: addTimeSeconds });
      }

      const certResult = nextCompleted === 1 ? maybeIssueCourseCertificate(userId, lesson.course_id) : { issuedNow: false };
      const streakDays = computeLearningStreakDays(userId);

      res.json({
        ok: true,
        isCompleted: Boolean(nextCompleted),
        lastPositionSeconds: nextPos,
        streakDays,
        certificateIssuedNow: certResult.issuedNow,
        certificateNumber: certResult.certificateNumber || null,
      });
    } catch (err) {
      logErrorToDb('lessons.progress', 'error', 'Failed updating lesson progress', String(err), { lessonId }, userId);
      res.status(500).json({ error: 'Could not save lesson progress. Please retry.' });
    }
  });

  router.post('/lessons/:id/bookmark', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    const userId = req.authUser!.id;
    const lessonId = String(req.params.id);
    const access = checkLessonAccessByLessonId({
      lessonId,
      userId,
      roleSlug: req.authUser!.roleSlug,
      permissions: req.authUser!.permissions,
    });
    if (!access.found) {
      res.status(404).json({ error: 'Lesson not found.' });
      return;
    }
    if (!access.allowed) {
      res.status(403).json({
        locked: true,
        error: access.lockReason || 'Upgrade your membership plan to unlock this lesson.',
      });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM lesson_bookmarks WHERE user_id = ? AND lesson_id = ? LIMIT 1`)
      .get(userId, lessonId) as { id: string } | undefined;

    if (existing) {
      db.prepare(`DELETE FROM lesson_bookmarks WHERE id = ?`).run(existing.id);
      res.json({ isBookmarked: false });
      return;
    }

    db.prepare(`INSERT INTO lesson_bookmarks (id, user_id, lesson_id) VALUES (?, ?, ?)`).run(uid(), userId, lessonId);
    res.json({ isBookmarked: true });
  });

  router.put('/lessons/:id/note', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    const userId = req.authUser!.id;
    const lessonId = String(req.params.id);
    const access = checkLessonAccessByLessonId({
      lessonId,
      userId,
      roleSlug: req.authUser!.roleSlug,
      permissions: req.authUser!.permissions,
    });
    if (!access.found) {
      res.status(404).json({ error: 'Lesson not found.' });
      return;
    }
    if (!access.allowed) {
      res.status(403).json({
        locked: true,
        error: access.lockReason || 'Upgrade your membership plan to unlock this lesson.',
      });
      return;
    }

    const content = typeof req.body?.content === 'string' ? req.body.content.slice(0, 10000) : '';

    db.prepare(`
      INSERT INTO lesson_notes (id, user_id, lesson_id, content, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(user_id, lesson_id) DO UPDATE SET content = excluded.content, updated_at = datetime('now')
    `).run(uid(), userId, lessonId, content);

    res.json({ ok: true, updatedAt: new Date().toISOString() });
  });

  router.post('/lessons/quizzes/:quizId/submit', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    const userId = req.authUser!.id;
    const quizId = String(req.params.quizId);

    try {
      const quiz = db
        .prepare(`SELECT q.*, l.course_id FROM quizzes q JOIN lessons l ON l.id = q.lesson_id WHERE q.id = ? AND q.deleted_at IS NULL LIMIT 1`)
        .get(quizId) as
        | { id: string; lesson_id: string; course_id: string; pass_mark_percent: number; max_attempts: number | null }
        | undefined;

      if (!quiz) {
        res.status(404).json({ error: 'Quiz not found.' });
        return;
      }

      const access = checkLessonAccessByLessonId({
        lessonId: quiz.lesson_id,
        userId,
        roleSlug: req.authUser!.roleSlug,
        permissions: req.authUser!.permissions,
      });
      if (!access.found) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }
      if (!access.allowed) {
        res.status(403).json({
          locked: true,
          error: access.lockReason || 'Upgrade your membership plan to unlock this quiz.',
        });
        return;
      }

      const prevCountRow = db
        .prepare(`SELECT COUNT(*) as cnt FROM quiz_attempts WHERE quiz_id = ? AND user_id = ?`)
        .get(quizId, userId) as { cnt: number };
      const attemptNumber = Number(prevCountRow.cnt) + 1;

      if (quiz.max_attempts !== null && Number(prevCountRow.cnt) >= quiz.max_attempts) {
        res.status(400).json({ error: `Maximum ${quiz.max_attempts} retake attempt(s) reached for this quiz.` });
        return;
      }

      const questions = db
        .prepare(`SELECT id, question_type, prompt, options, correct_answers, explanation FROM quiz_questions WHERE quiz_id = ? ORDER BY sort_order ASC`)
        .all(quizId) as Array<{
        id: string;
        question_type: string;
        prompt: string;
        options: string;
        correct_answers: string;
        explanation: string;
      }>;

      if (questions.length === 0) {
        res.status(400).json({ error: 'This quiz has no questions configured yet.' });
        return;
      }

      const submittedAnswers =
        req.body?.answers && typeof req.body.answers === 'object' ? (req.body.answers as Record<string, string[]>) : {};

      let correctCount = 0;
      const feedback = questions.map((qq) => {
        const expected = safeJsonParse<string[]>(qq.correct_answers, []).map((v) => String(v));
        const given = Array.isArray(submittedAnswers[qq.id]) ? submittedAnswers[qq.id].map((v) => String(v)) : [];
        const expectedSorted = [...expected].sort();
        const givenSorted = [...new Set(given)].sort();
        const isCorrect =
          expectedSorted.length === givenSorted.length &&
          expectedSorted.every((val, idx) => val === givenSorted[idx]);
        if (isCorrect) correctCount += 1;
        return {
          questionId: qq.id,
          isCorrect,
          givenAnswers: given,
          correctAnswers: expected,
          explanation: qq.explanation,
        };
      });

      const scorePercent = Math.round((correctCount / questions.length) * 100);
      const passed = scorePercent >= Number(quiz.pass_mark_percent);

      db.prepare(`
        INSERT INTO quiz_attempts (id, quiz_id, lesson_id, user_id, answers, score_percent, correct_count, total_questions, passed, attempt_number)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        uid(),
        quizId,
        quiz.lesson_id,
        userId,
        JSON.stringify(submittedAnswers),
        scorePercent,
        correctCount,
        questions.length,
        passed ? 1 : 0,
        attemptNumber
      );

      logActivity(userId, 'quiz_submitted', 'lessons', {
        courseId: quiz.course_id,
        lessonId: quiz.lesson_id,
        quizId,
        scorePercent,
        passed,
        attemptNumber,
      });

      // Automatically mark lesson complete on passing quiz
      let certNumber: string | null = null;
      if (passed) {
        db.prepare(`
          INSERT INTO lesson_progress (id, user_id, course_id, lesson_id, is_completed, completed_at)
          VALUES (?, ?, ?, ?, 1, datetime('now'))
          ON CONFLICT(user_id, lesson_id) DO UPDATE SET
            is_completed = 1,
            completed_at = COALESCE(completed_at, datetime('now')),
            last_accessed_at = datetime('now')
        `).run(uid(), userId, quiz.course_id, quiz.lesson_id);

        const cert = maybeIssueCourseCertificate(userId, quiz.course_id);
        certNumber = cert.certificateNumber || null;
      }

      res.json({
        scorePercent,
        correctCount,
        totalQuestions: questions.length,
        passed,
        passMarkPercent: Number(quiz.pass_mark_percent),
        attemptNumber,
        maxAttempts: quiz.max_attempts !== null ? Number(quiz.max_attempts) : null,
        feedback,
        certificateNumber: certNumber,
      });
    } catch (err) {
      logErrorToDb('lessons.quiz', 'error', 'Quiz submission failed', String(err), { quizId }, userId);
      res.status(500).json({ error: 'Unable to save your quiz attempt. Your answers remain saved locally — please retry.' });
    }
  });

  router.post('/lessons/:id/report', requireAuth, checkIdempotency, (req: AuthedLessonRequest, res: Response) => {
    const userId = req.authUser!.id;
    const lessonId = String(req.params.id);
    const reasonCategory = ['factual_error', 'broken_media', 'inappropriate', 'outdated', 'other'].includes(
      req.body?.reasonCategory
    )
      ? req.body.reasonCategory
      : 'other';
    const details = sanitizeText(req.body?.details, 600);

    if (details.length < 8) {
      res.status(400).json({ error: 'Please describe the issue (at least 8 characters).' });
      return;
    }

    const lesson = db.prepare(`SELECT id, course_id FROM lessons WHERE id = ? LIMIT 1`).get(lessonId) as
      | { id: string; course_id: string }
      | undefined;
    if (!lesson) {
      res.status(404).json({ error: 'Lesson not found.' });
      return;
    }

    const reportId = uid();
    db.prepare(`
      INSERT INTO content_reports (id, user_id, course_id, lesson_id, reason_category, details, status)
      VALUES (?, ?, ?, ?, ?, ?, 'open')
    `).run(reportId, userId, lesson.course_id, lessonId, reasonCategory, details);

    logActivity(userId, 'content_reported', 'lessons', { reportId, lessonId, reasonCategory });
    res.status(201).json({ id: reportId });
  });

  // --------------------------------------------------------------------------
  // ADMIN / STAFF / DEVELOPER: CONTENT MANAGEMENT, MEDIA, ANALYTICS & REPORTS
  // --------------------------------------------------------------------------
  router.get(
    '/lessons/admin/overview',
    requireAuth,
    requireAnyPermission(['lessons.create', 'lessons.edit', 'lessons.publish', 'lessons.delete', 'lessons.analytics', 'lessons.reports']),
    (req: AuthedLessonRequest, res: Response) => {
      publishDueScheduledCourses();
      const isDev = req.authUser!.roleSlug === 'developer';

      const courses = db
        .prepare(
          `SELECT c.*, cat.name as category_name,
                  (SELECT COUNT(*) FROM course_modules m WHERE m.course_id = c.id AND m.deleted_at IS NULL) as module_count,
                  (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id AND l.deleted_at IS NULL) as lesson_count
           FROM courses c
           JOIN lesson_categories cat ON cat.id = c.category_id
           ${isDev ? '' : 'WHERE c.deleted_at IS NULL'}
           ORDER BY c.deleted_at IS NOT NULL ASC, c.sort_order ASC, c.updated_at DESC`
        )
        .all() as Array<Record<string, unknown>>;

      const reports = db
        .prepare(
          `SELECT cr.*, ua.full_name as reporter_name, ua.phone_number as reporter_phone,
                  l.title as lesson_title, c.title as course_title
           FROM content_reports cr
           JOIN user_accounts ua ON ua.id = cr.user_id
           LEFT JOIN lessons l ON l.id = cr.lesson_id
           LEFT JOIN courses c ON c.id = cr.course_id
           ORDER BY CASE cr.status WHEN 'open' THEN 0 ELSE 1 END, cr.created_at DESC
           LIMIT 100`
        )
        .all() as Array<Record<string, unknown>>;

      const deletedLessons = isDev
        ? (db
            .prepare(
              `SELECT l.id, l.title, l.deleted_at, c.title as course_title
               FROM lessons l JOIN courses c ON c.id = l.course_id
               WHERE l.deleted_at IS NOT NULL ORDER BY l.deleted_at DESC LIMIT 50`
            )
            .all() as Array<Record<string, unknown>>)
        : [];

      res.json({
        courses: courses.map((c) => ({
          id: c.id,
          categoryId: c.category_id,
          categoryName: c.category_name,
          slug: c.slug,
          title: c.title,
          description: c.description,
          coverImageUrl: c.cover_image_url,
          level: c.level,
          estimatedDurationMinutes: Number(c.estimated_duration_minutes),
          language: c.language,
          tags: safeJsonParse<string[]>(c.tags, []),
          status: c.status,
          scheduledAt: c.scheduled_at,
          allowedPlanSlugs: safeJsonParse<string[]>(c.allowed_plan_slugs, ['standard', 'premium']),
          isTradingRelated: Boolean(c.is_trading_related),
          moduleCount: Number(c.module_count || 0),
          lessonCount: Number(c.lesson_count || 0),
          deletedAt: c.deleted_at,
          updatedAt: c.updated_at,
        })),
        reports: reports.map((r) => ({
          id: r.id,
          userId: r.user_id,
          reporterName: r.reporter_name,
          reporterPhone: r.reporter_phone,
          courseId: r.course_id,
          courseTitle: r.course_title,
          lessonId: r.lesson_id,
          lessonTitle: r.lesson_title,
          reasonCategory: r.reason_category,
          details: r.details,
          status: r.status,
          resolutionNotes: r.resolution_notes,
          createdAt: r.created_at,
        })),
        deletedLessons: deletedLessons.map((d) => ({
          id: d.id,
          title: d.title,
          courseTitle: d.course_title,
          deletedAt: d.deleted_at,
        })),
        videoProviderConfig: getActiveVideoProviderConfig(),
      });
    }
  );

  router.get(
    '/lessons/admin/courses/:id',
    requireAuth,
    requireAnyPermission(['lessons.create', 'lessons.edit', 'lessons.publish', 'lessons.analytics']),
    (req: AuthedLessonRequest, res: Response) => {
      const course = db
        .prepare(`SELECT * FROM courses WHERE id = ? LIMIT 1`)
        .get(req.params.id) as Record<string, unknown> | undefined;

      if (!course) {
        res.status(404).json({ error: 'Course not found.' });
        return;
      }

      const modules = db
        .prepare(`SELECT * FROM course_modules WHERE course_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, created_at ASC`)
        .all(String(course.id)) as Array<Record<string, unknown>>;

      const lessons = db
        .prepare(`SELECT * FROM lessons WHERE course_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, created_at ASC`)
        .all(String(course.id)) as Array<Record<string, unknown>>;

      const quizzes = db
        .prepare(
          `SELECT q.* FROM quizzes q JOIN lessons l ON l.id = q.lesson_id
           WHERE l.course_id = ? AND q.deleted_at IS NULL`
        )
        .all(String(course.id)) as Array<Record<string, unknown>>;

      const lessonIds = lessons.map((l) => String(l.id));
      const versionsByLesson = new Map<string, Array<Record<string, unknown>>>();
      const hasAiNotesSet = new Set<string>();
      for (const lid of lessonIds) {
        const vs = db
          .prepare(`SELECT id, version_number, title, change_note, created_at FROM lesson_versions WHERE lesson_id = ? ORDER BY version_number DESC LIMIT 20`)
          .all(lid) as Array<Record<string, unknown>>;
        versionsByLesson.set(
          lid,
          vs.map((v) => ({
            id: v.id,
            versionNumber: Number(v.version_number),
            title: v.title,
            changeNote: v.change_note,
            createdAt: v.created_at,
          }))
        );
        const aiRow = db
          .prepare(
            `SELECT 1 as ok FROM lesson_ai_notes
             WHERE lesson_id = ?
               AND (TRIM(objectives) != '' OR TRIM(teaching_notes) != '' OR TRIM(key_terms) != '' OR TRIM(common_mistakes) != '')
             LIMIT 1`
          )
          .get(lid) as { ok: number } | undefined;
        if (aiRow) hasAiNotesSet.add(lid);
      }

      const assets = db
        .prepare(`SELECT id, media_type, provider, original_filename, mime_type, size_bytes, created_at FROM lesson_media_assets WHERE course_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`)
        .all(String(course.id)) as Array<Record<string, unknown>>;

      res.json({
        course: {
          id: course.id,
          categoryId: course.category_id,
          slug: course.slug,
          title: course.title,
          description: course.description,
          coverImageUrl: course.cover_image_url,
          level: course.level,
          estimatedDurationMinutes: Number(course.estimated_duration_minutes),
          language: course.language,
          tags: safeJsonParse<string[]>(course.tags, []),
          status: course.status,
          scheduledAt: course.scheduled_at,
          allowedPlanSlugs: safeJsonParse<string[]>(course.allowed_plan_slugs, ['standard', 'premium']),
          customFields: safeJsonParse<Record<string, unknown>>(course.custom_fields, {}),
          isTradingRelated: Boolean(course.is_trading_related),
        },
        modules: modules.map((m) => ({
          id: m.id,
          title: m.title,
          description: m.description,
          sortOrder: Number(m.sort_order),
          lessons: lessons
            .filter((l) => l.module_id === m.id)
            .map((l) => {
              const quiz = quizzes.find((q) => q.lesson_id === l.id);
              let quizObj: Record<string, unknown> | null = null;
              if (quiz) {
                const qs = db
                  .prepare(`SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY sort_order ASC`)
                  .all(String(quiz.id)) as Array<Record<string, unknown>>;
                quizObj = {
                  id: quiz.id,
                  title: quiz.title,
                  passMarkPercent: Number(quiz.pass_mark_percent),
                  maxAttempts: quiz.max_attempts !== null ? Number(quiz.max_attempts) : null,
                  questions: qs.map((q) => ({
                    id: q.id,
                    questionType: q.question_type,
                    prompt: q.prompt,
                    options: safeJsonParse<string[]>(q.options, []),
                    correctAnswers: safeJsonParse<string[]>(q.correct_answers, []),
                    explanation: q.explanation,
                    sortOrder: Number(q.sort_order),
                  })),
                };
              }
              return {
                id: l.id,
                moduleId: l.module_id,
                slug: l.slug,
                title: l.title,
                summary: l.summary,
                estimatedMinutes: Number(l.estimated_minutes),
                blocks: safeJsonParse<LessonBlock[]>(l.blocks, []),
                isFreePreview: Boolean(l.is_free_preview),
                isTradingRelated: Boolean(l.is_trading_related),
                status: l.status,
                customFields: safeJsonParse<Record<string, unknown>>(l.custom_fields, {}),
                sortOrder: Number(l.sort_order),
                currentVersion: Number(l.current_version),
                versions: versionsByLesson.get(String(l.id)) || [],
                hasAiNotes: hasAiNotesSet.has(String(l.id)),
                quiz: quizObj,
              };
            }),
        })),
        assets: assets.map((a) => ({
          id: a.id,
          mediaType: a.media_type,
          provider: a.provider,
          originalFilename: a.original_filename,
          mimeType: a.mime_type,
          sizeBytes: Number(a.size_bytes),
          createdAt: a.created_at,
        })),
      });
    }
  );

  router.post(
    '/lessons/admin/courses',
    requireAuth,
    requirePermission('lessons.create'),
    checkIdempotency,
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const title = sanitizeText(req.body?.title, 140);
      const description = sanitizeText(req.body?.description, 1000);
      const categoryId = sanitizeText(req.body?.categoryId, 80);
      const level = ['Beginner', 'Intermediate', 'Advanced'].includes(req.body?.level) ? req.body.level : 'Beginner';
      const estimatedDurationMinutes = Math.max(1, Math.min(2000, Math.round(Number(req.body?.estimatedDurationMinutes || 30))));
      const language = sanitizeText(req.body?.language || 'English', 40) || 'English';
      const tags = Array.isArray(req.body?.tags) ? req.body.tags.map((t: unknown) => sanitizeText(t, 40)).filter(Boolean) : [];
      const allowedPlans = Array.isArray(req.body?.allowedPlanSlugs) && req.body.allowedPlanSlugs.length > 0
        ? req.body.allowedPlanSlugs.map((p: unknown) => sanitizeText(p, 40)).filter(Boolean)
        : ['standard', 'premium'];
      const isTradingRelated = req.body?.isTradingRelated !== false;

      if (!title || !description || !categoryId) {
        res.status(400).json({ error: 'Course title, description, and category are required.' });
        return;
      }

      const id = uid();
      const slug = `${slugify(title)}-${id.slice(0, 5)}`;

      db.prepare(`
        INSERT INTO courses (
          id, category_id, slug, title, description, level, estimated_duration_minutes,
          language, tags, status, allowed_plan_slugs, is_trading_related, created_by, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)
      `).run(
        id,
        categoryId,
        slug,
        title,
        description,
        level,
        estimatedDurationMinutes,
        language,
        JSON.stringify(tags),
        JSON.stringify(allowedPlans),
        isTradingRelated ? 1 : 0,
        req.authUser!.id,
        req.authUser!.id
      );

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'course_created',
        newState: { id, title, level, status: 'draft' },
        reason: `Created draft course "${title}"`,
        ipAddress: ctx.ip,
      });

      res.status(201).json({ id, slug });
    }
  );

  router.put(
    '/lessons/admin/courses/:id',
    requireAuth,
    requireAnyPermission(['lessons.edit', 'lessons.publish']),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const existing = db.prepare(`SELECT * FROM courses WHERE id = ? LIMIT 1`).get(req.params.id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Course not found.' });
        return;
      }

      const isDev = req.authUser!.roleSlug === 'developer';
      const canEdit = isDev || req.authUser!.permissions.includes('lessons.edit');
      const canPublish = isDev || req.authUser!.permissions.includes('lessons.publish');

      const requestedStatus = ['draft', 'scheduled', 'published', 'archived'].includes(req.body?.status)
        ? String(req.body.status)
        : String(existing.status);

      if (requestedStatus !== existing.status && (requestedStatus === 'published' || requestedStatus === 'scheduled' || existing.status === 'published')) {
        if (!canPublish) {
          res.status(403).json({ error: 'You hold draft/edit permissions only. Publishing requires lessons.publish permission.' });
          return;
        }
      } else if (!canEdit) {
        res.status(403).json({ error: 'Editing course content requires lessons.edit permission.' });
        return;
      }

      const title = sanitizeText(req.body?.title ?? existing.title, 140);
      const description = sanitizeText(req.body?.description ?? existing.description, 1000);
      const categoryId = sanitizeText(req.body?.categoryId ?? existing.category_id, 80);
      const coverImageUrl = sanitizeText(req.body?.coverImageUrl ?? existing.cover_image_url, 500);
      const level = ['Beginner', 'Intermediate', 'Advanced'].includes(req.body?.level)
        ? req.body.level
        : String(existing.level);
      const estimatedDurationMinutes = Math.max(
        1,
        Math.round(Number(req.body?.estimatedDurationMinutes ?? existing.estimated_duration_minutes))
      );
      const language = sanitizeText(req.body?.language ?? existing.language, 40);
      const tags = Array.isArray(req.body?.tags)
        ? req.body.tags
        : safeJsonParse<string[]>(existing.tags, []);
      const allowedPlans = Array.isArray(req.body?.allowedPlanSlugs)
        ? req.body.allowedPlanSlugs
        : safeJsonParse<string[]>(existing.allowed_plan_slugs, ['standard', 'premium']);
      const customFields =
        req.body?.customFields && typeof req.body.customFields === 'object'
          ? req.body.custom_fields || req.body.customFields
          : safeJsonParse<Record<string, unknown>>(existing.custom_fields, {});
      const isTradingRelated =
        req.body?.isTradingRelated !== undefined ? Boolean(req.body.isTradingRelated) : Boolean(existing.is_trading_related);
      const scheduledAt = req.body?.scheduledAt ? sanitizeText(req.body.scheduledAt, 40) : existing.scheduled_at;
      const publishedAt =
        requestedStatus === 'published' ? existing.published_at || new Date().toISOString() : existing.published_at;

      db.prepare(`
        UPDATE courses
        SET category_id = ?, title = ?, description = ?, cover_image_url = ?, level = ?,
            estimated_duration_minutes = ?, language = ?, tags = ?, status = ?, scheduled_at = ?,
            published_at = ?, allowed_plan_slugs = ?, custom_fields = ?, is_trading_related = ?,
            updated_by = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        categoryId,
        title,
        description,
        coverImageUrl,
        level,
        estimatedDurationMinutes,
        language,
        JSON.stringify(tags),
        requestedStatus,
        scheduledAt ? String(scheduledAt) : null,
        publishedAt ? String(publishedAt) : null,
        JSON.stringify(allowedPlans),
        JSON.stringify(customFields),
        isTradingRelated ? 1 : 0,
        req.authUser!.id,
        String(existing.id)
      );

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: requestedStatus !== existing.status ? `course_status_${requestedStatus}` : 'course_updated',
        previousState: { title: existing.title, status: existing.status },
        newState: { title, status: requestedStatus },
        reason: sanitizeText(req.body?.reason, 240) || `Updated course "${title}"`,
        ipAddress: ctx.ip,
      });

      if (requestedStatus === 'published' && existing.status !== 'published') {
        const aud = resolveAudienceUserIds({ targetPlans: allowedPlans });
        enqueueNotificationsForUsers({
          userIds: aud.userIds,
          category: 'lessons',
          title: `New Course Published: ${title}`,
          body: `${level} · ${estimatedDurationMinutes} mins — now available in Courses & Lessons.`,
          deepLinkTab: 'lessons',
          deepLinkId: String(existing.id),
          createdBy: req.authUser!.id,
          metadata: { courseId: String(existing.id) },
        });
      }

      res.json({ ok: true, status: requestedStatus });
    }
  );

  router.post(
    '/lessons/admin/courses/:id/duplicate',
    requireAuth,
    requirePermission('lessons.create'),
    checkIdempotency,
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const orig = db.prepare(`SELECT * FROM courses WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(req.params.id) as
        | Record<string, unknown>
        | undefined;
      if (!orig) {
        res.status(404).json({ error: 'Source course not found.' });
        return;
      }

      const newCourseId = uid();
      const newTitle = `${orig.title} (Copy)`;
      db.prepare(`
        INSERT INTO courses (
          id, category_id, slug, title, description, cover_image_url, level, estimated_duration_minutes,
          language, tags, status, allowed_plan_slugs, custom_fields, is_trading_related, created_by, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)
      `).run(
        newCourseId,
        String(orig.category_id),
        `${slugify(String(orig.title))}-${newCourseId.slice(0, 5)}`,
        newTitle,
        String(orig.description),
        String(orig.cover_image_url || ''),
        String(orig.level),
        Number(orig.estimated_duration_minutes),
        String(orig.language),
        String(orig.tags || '[]'),
        String(orig.allowed_plan_slugs || '["standard","premium"]'),
        String(orig.custom_fields || '{}'),
        Number(orig.is_trading_related),
        req.authUser!.id,
        req.authUser!.id
      );

      const modules = db
        .prepare(`SELECT * FROM course_modules WHERE course_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC`)
        .all(String(orig.id)) as Array<Record<string, unknown>>;

      for (const mod of modules) {
        const newModId = uid();
        db.prepare(`INSERT INTO course_modules (id, course_id, title, description, sort_order) VALUES (?, ?, ?, ?, ?)`).run(
          newModId,
          newCourseId,
          String(mod.title),
          String(mod.description || ''),
          Number(mod.sort_order)
        );
        const modLessons = db
          .prepare(`SELECT * FROM lessons WHERE module_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC`)
          .all(String(mod.id)) as Array<Record<string, unknown>>;
        for (const l of modLessons) {
          const newLessonId = uid();
          db.prepare(`
            INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, custom_fields, sort_order, created_by, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)
          `).run(
            newLessonId,
            newCourseId,
            newModId,
            `${slugify(String(l.title))}-${newLessonId.slice(0, 5)}`,
            String(l.title),
            String(l.summary || ''),
            Number(l.estimated_minutes),
            String(l.blocks || '[]'),
            Number(l.is_free_preview),
            Number(l.is_trading_related),
            String(l.custom_fields || '{}'),
            Number(l.sort_order),
            req.authUser!.id,
            req.authUser!.id
          );
        }
      }

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'course_duplicated',
        previousState: { sourceCourseId: orig.id },
        newState: { newCourseId, title: newTitle },
        reason: `Duplicated course "${orig.title}"`,
        ipAddress: ctx.ip,
      });

      res.status(201).json({ id: newCourseId });
    }
  );

  router.delete(
    '/lessons/admin/courses/:id',
    requireAuth,
    requirePermission('lessons.delete'),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const existing = db.prepare(`SELECT id, title FROM courses WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(req.params.id) as
        | { id: string; title: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Course not found.' });
        return;
      }
      db.prepare(`UPDATE courses SET deleted_at = datetime('now'), deleted_by = ?, updated_at = datetime('now') WHERE id = ?`).run(
        req.authUser!.id,
        existing.id
      );
      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'course_soft_deleted',
        previousState: { id: existing.id, title: existing.title },
        reason: sanitizeText(req.body?.reason, 240) || `Soft deleted course "${existing.title}"`,
        ipAddress: ctx.ip,
      });
      res.json({ ok: true });
    }
  );

  router.post('/lessons/admin/courses/:id/restore', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can restore soft-deleted courses.' });
      return;
    }
    db.prepare(`UPDATE courses SET deleted_at = NULL, deleted_by = NULL, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
    writeLessonAuditLog({
      actorUserId: req.authUser!.id,
      action: 'course_restored',
      newState: { id: req.params.id },
      reason: 'Restored soft-deleted course',
      ipAddress: ctx.ip,
    });
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // MODULES & REORDERING
  // --------------------------------------------------------------------------
  router.post(
    '/lessons/admin/modules',
    requireAuth,
    requireAnyPermission(['lessons.create', 'lessons.edit']),
    checkIdempotency,
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const courseId = sanitizeText(req.body?.courseId, 80);
      const title = sanitizeText(req.body?.title, 140);
      const description = sanitizeText(req.body?.description, 400);
      if (!courseId || !title) {
        res.status(400).json({ error: 'Course and module title are required.' });
        return;
      }
      const maxSort = db
        .prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM course_modules WHERE course_id = ? AND deleted_at IS NULL`)
        .get(courseId) as { m: number };
      const id = uid();
      db.prepare(`INSERT INTO course_modules (id, course_id, title, description, sort_order) VALUES (?, ?, ?, ?, ?)`).run(
        id,
        courseId,
        title,
        description,
        Number(maxSort.m) + 1
      );
      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'module_created',
        newState: { id, courseId, title },
        reason: `Added module "${title}"`,
        ipAddress: ctx.ip,
      });
      res.status(201).json({ id });
    }
  );

  router.post(
    '/lessons/admin/modules/reorder',
    requireAuth,
    requirePermission('lessons.edit'),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const orderedIds = Array.isArray(req.body?.orderedIds) ? (req.body.orderedIds as string[]) : [];
      const updateStmt = db.prepare(`UPDATE course_modules SET sort_order = ?, updated_at = datetime('now') WHERE id = ?`);
      orderedIds.forEach((modId, idx) => {
        updateStmt.run(idx + 1, sanitizeText(modId, 80));
      });
      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'modules_reordered',
        newState: { orderedIds },
        reason: 'Reordered course modules',
        ipAddress: ctx.ip,
      });
      res.json({ ok: true });
    }
  );

  // --------------------------------------------------------------------------
  // LESSONS CRUD, DRAG-AND-DROP REORDER, DUPLICATE, VERSION RESTORE, QUIZZES
  // --------------------------------------------------------------------------
  router.post(
    '/lessons/admin/lessons',
    requireAuth,
    requirePermission('lessons.create'),
    checkIdempotency,
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const courseId = sanitizeText(req.body?.courseId, 80);
      const moduleId = sanitizeText(req.body?.moduleId, 80);
      const title = sanitizeText(req.body?.title, 140);
      const summary = sanitizeText(req.body?.summary, 400);
      const estimatedMinutes = Math.max(1, Math.round(Number(req.body?.estimatedMinutes || 10)));
      const rawBlocks = req.body?.blocks === undefined ? [] : req.body.blocks;
      const blocksCheck = validateLessonBlocksForSave(rawBlocks);
      if (blocksCheck.ok === false) {
        res.status(400).json({ error: blocksCheck.error });
        return;
      }
      const blocks = blocksCheck.blocks;
      const isTradingRelated = req.body?.isTradingRelated !== false;

      if (!courseId || !moduleId || !title) {
        res.status(400).json({ error: 'Course, module, and lesson title are required.' });
        return;
      }

      const maxSort = db
        .prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM lessons WHERE module_id = ? AND deleted_at IS NULL`)
        .get(moduleId) as { m: number };
      const id = uid();
      const slug = `${slugify(title)}-${id.slice(0, 5)}`;
      const blocksStr = JSON.stringify(blocks);

      db.prepare(`
        INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order, current_version, created_by, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'draft', ?, 1, ?, ?)
      `).run(id, courseId, moduleId, slug, title, summary, estimatedMinutes, blocksStr, isTradingRelated ? 1 : 0, Number(maxSort.m) + 1, req.authUser!.id, req.authUser!.id);

      db.prepare(`
        INSERT INTO lesson_versions (id, lesson_id, version_number, title, summary, blocks, is_free_preview, is_trading_related, change_note, edited_by)
        VALUES (?, ?, 1, ?, ?, ?, 0, ?, 'Initial version', ?)
      `).run(uid(), id, title, summary, blocksStr, isTradingRelated ? 1 : 0, req.authUser!.id);

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'lesson_created',
        newState: { id, courseId, moduleId, title },
        reason: `Created draft lesson "${title}"`,
        ipAddress: ctx.ip,
      });

      res.status(201).json({ id, slug });
    }
  );

  router.put(
    '/lessons/admin/lessons/:id',
    requireAuth,
    requireAnyPermission(['lessons.edit', 'lessons.publish']),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const existing = db.prepare(`SELECT * FROM lessons WHERE id = ? LIMIT 1`).get(req.params.id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }

      const isDev = req.authUser!.roleSlug === 'developer';
      const canEdit = isDev || req.authUser!.permissions.includes('lessons.edit');
      const canPublish = isDev || req.authUser!.permissions.includes('lessons.publish');

      const requestedStatus = ['draft', 'scheduled', 'published', 'archived'].includes(req.body?.status)
        ? String(req.body.status)
        : String(existing.status);
      const requestedFreePreview =
        req.body?.isFreePreview !== undefined ? Boolean(req.body.isFreePreview) : Boolean(existing.is_free_preview);

      if (requestedFreePreview !== Boolean(existing.is_free_preview) && !isDev) {
        res.status(403).json({ error: 'Only the Developer can mark or unmark a lesson as Free Preview.' });
        return;
      }
      if (requestedStatus !== existing.status && (requestedStatus === 'published' || requestedStatus === 'scheduled') && !canPublish) {
        res.status(403).json({ error: 'Publishing lessons requires lessons.publish permission.' });
        return;
      }
      if (!canEdit && !canPublish) {
        res.status(403).json({ error: 'Missing permission to edit lessons.' });
        return;
      }

      const title = sanitizeText(req.body?.title ?? existing.title, 140);
      const summary = sanitizeText(req.body?.summary ?? existing.summary, 400);
      const estimatedMinutes = Math.max(1, Math.round(Number(req.body?.estimatedMinutes ?? existing.estimated_minutes)));
      let blocks: unknown = safeJsonParse<LessonBlock[]>(existing.blocks, []);
      if (req.body?.blocks !== undefined) {
        const blocksCheck = validateLessonBlocksForSave(req.body.blocks);
        if (blocksCheck.ok === false) {
          res.status(400).json({ error: blocksCheck.error });
          return;
        }
        blocks = blocksCheck.blocks;
      }
      const isTradingRelated =
        req.body?.isTradingRelated !== undefined ? Boolean(req.body.isTradingRelated) : Boolean(existing.is_trading_related);
      const customFields =
        req.body?.customFields && typeof req.body.customFields === 'object'
          ? req.body.customFields
          : safeJsonParse<Record<string, unknown>>(existing.custom_fields, {});
      const nextVersion = Number(existing.current_version || 1) + 1;
      const blocksStr = JSON.stringify(blocks);

      db.prepare(`
        UPDATE lessons
        SET title = ?, summary = ?, estimated_minutes = ?, blocks = ?, is_free_preview = ?,
            is_trading_related = ?, status = ?, custom_fields = ?, current_version = ?,
            updated_by = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        title,
        summary,
        estimatedMinutes,
        blocksStr,
        requestedFreePreview ? 1 : 0,
        isTradingRelated ? 1 : 0,
        requestedStatus,
        JSON.stringify(customFields),
        nextVersion,
        req.authUser!.id,
        String(existing.id)
      );

      db.prepare(`
        INSERT INTO lesson_versions (id, lesson_id, version_number, title, summary, blocks, is_free_preview, is_trading_related, custom_fields, change_note, edited_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        uid(),
        String(existing.id),
        nextVersion,
        title,
        summary,
        blocksStr,
        requestedFreePreview ? 1 : 0,
        isTradingRelated ? 1 : 0,
        JSON.stringify(customFields),
        sanitizeText(req.body?.changeNote, 200) || `Saved v${nextVersion}`,
        req.authUser!.id
      );

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'lesson_updated',
        previousState: { title: existing.title, version: existing.current_version, status: existing.status },
        newState: { title, version: nextVersion, status: requestedStatus, isFreePreview: requestedFreePreview },
        reason: sanitizeText(req.body?.changeNote, 240) || `Updated lesson "${title}" (v${nextVersion})`,
        ipAddress: ctx.ip,
      });

      res.json({ ok: true, currentVersion: nextVersion });
    }
  );

  router.post(
    '/lessons/admin/lessons/:id/duplicate',
    requireAuth,
    requirePermission('lessons.create'),
    checkIdempotency,
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const orig = db.prepare(`SELECT * FROM lessons WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(req.params.id) as
        | Record<string, unknown>
        | undefined;
      if (!orig) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }
      const id = uid();
      const newTitle = `${orig.title} (Copy)`;
      db.prepare(`
        INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, custom_fields, sort_order, current_version, created_by, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'draft', ?, ?, 1, ?, ?)
      `).run(
        id,
        String(orig.course_id),
        String(orig.module_id),
        `${slugify(String(orig.title))}-${id.slice(0, 5)}`,
        newTitle,
        String(orig.summary || ''),
        Number(orig.estimated_minutes),
        String(orig.blocks || '[]'),
        Number(orig.is_trading_related),
        String(orig.custom_fields || '{}'),
        Number(orig.sort_order) + 1,
        req.authUser!.id,
        req.authUser!.id
      );

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'lesson_duplicated',
        previousState: { sourceLessonId: orig.id },
        newState: { id, title: newTitle },
        reason: `Duplicated lesson "${orig.title}"`,
        ipAddress: ctx.ip,
      });

      res.status(201).json({ id });
    }
  );

  router.post(
    '/lessons/admin/lessons/reorder',
    requireAuth,
    requirePermission('lessons.edit'),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const moduleId = sanitizeText(req.body?.moduleId, 80);
      const orderedIds = Array.isArray(req.body?.orderedIds) ? (req.body.orderedIds as string[]) : [];
      const stmt = db.prepare(`UPDATE lessons SET module_id = ?, sort_order = ?, updated_at = datetime('now') WHERE id = ?`);
      orderedIds.forEach((lid, idx) => {
        stmt.run(moduleId, idx + 1, sanitizeText(lid, 80));
      });
      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'lessons_reordered',
        newState: { moduleId, orderedIds },
        reason: 'Reordered lessons in module',
        ipAddress: ctx.ip,
      });
      res.json({ ok: true });
    }
  );

  router.post(
    '/lessons/admin/lessons/:id/restore-version',
    requireAuth,
    requirePermission('lessons.edit'),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const lessonId = String(req.params.id);
      const versionNumber = Number(req.body?.versionNumber);
      const ver = db
        .prepare(`SELECT * FROM lesson_versions WHERE lesson_id = ? AND version_number = ? LIMIT 1`)
        .get(lessonId, versionNumber) as Record<string, unknown> | undefined;

      if (!ver) {
        res.status(404).json({ error: 'Requested lesson version not found.' });
        return;
      }

      const cur = db.prepare(`SELECT current_version FROM lessons WHERE id = ? LIMIT 1`).get(lessonId) as
        | { current_version: number }
        | undefined;
      const newVersion = Number(cur?.current_version || 1) + 1;

      db.prepare(`
        UPDATE lessons
        SET title = ?, summary = ?, blocks = ?, is_free_preview = ?, is_trading_related = ?, custom_fields = ?, current_version = ?, updated_by = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        String(ver.title),
        String(ver.summary || ''),
        String(ver.blocks || '[]'),
        Number(ver.is_free_preview),
        Number(ver.is_trading_related),
        String(ver.custom_fields || '{}'),
        newVersion,
        req.authUser!.id,
        lessonId
      );

      db.prepare(`
        INSERT INTO lesson_versions (id, lesson_id, version_number, title, summary, blocks, is_free_preview, is_trading_related, custom_fields, change_note, edited_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        uid(),
        lessonId,
        newVersion,
        String(ver.title),
        String(ver.summary || ''),
        String(ver.blocks || '[]'),
        Number(ver.is_free_preview),
        Number(ver.is_trading_related),
        String(ver.custom_fields || '{}'),
        `Restored from v${versionNumber}`,
        req.authUser!.id
      );

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'lesson_version_restored',
        newState: { lessonId, restoredFrom: versionNumber, newVersion },
        reason: `Restored lesson to v${versionNumber}`,
        ipAddress: ctx.ip,
      });

      res.json({ ok: true, currentVersion: newVersion });
    }
  );

  router.delete(
    '/lessons/admin/lessons/:id',
    requireAuth,
    requirePermission('lessons.delete'),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const existing = db.prepare(`SELECT id, title FROM lessons WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(req.params.id) as
        | { id: string; title: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }
      db.prepare(`UPDATE lessons SET deleted_at = datetime('now'), deleted_by = ?, updated_at = datetime('now') WHERE id = ?`).run(
        req.authUser!.id,
        existing.id
      );
      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'lesson_soft_deleted',
        previousState: { id: existing.id, title: existing.title },
        reason: `Soft deleted lesson "${existing.title}"`,
        ipAddress: ctx.ip,
      });
      res.json({ ok: true });
    }
  );

  router.post('/lessons/admin/lessons/:id/restore', requireAuth, (req: AuthedLessonRequest, res: Response) => {
    const ctx = extractClientContext(req);
    if (req.authUser!.roleSlug !== 'developer') {
      res.status(403).json({ error: 'Only the Developer can restore soft-deleted lessons.' });
      return;
    }
    db.prepare(`UPDATE lessons SET deleted_at = NULL, deleted_by = NULL, updated_at = datetime('now') WHERE id = ?`).run(req.params.id);
    writeLessonAuditLog({
      actorUserId: req.authUser!.id,
      action: 'lesson_restored',
      newState: { id: req.params.id },
      reason: 'Restored soft-deleted lesson',
      ipAddress: ctx.ip,
    });
    res.json({ ok: true });
  });

  // QUIZ BUILDER FOR A LESSON
  router.put(
    '/lessons/admin/lessons/:id/quiz',
    requireAuth,
    requireAnyPermission(['lessons.create', 'lessons.edit']),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const lessonId = String(req.params.id);
      const title = sanitizeText(req.body?.title, 140) || 'Lesson Quiz';
      const passMarkPercent = Math.min(100, Math.max(1, Math.round(Number(req.body?.passMarkPercent || 70))));
      const maxAttempts =
        req.body?.maxAttempts !== null && req.body?.maxAttempts !== undefined && Number(req.body.maxAttempts) > 0
          ? Math.round(Number(req.body.maxAttempts))
          : null;
      const questions = Array.isArray(req.body?.questions) ? req.body.questions : [];

      let quiz = db.prepare(`SELECT id FROM quizzes WHERE lesson_id = ? AND deleted_at IS NULL LIMIT 1`).get(lessonId) as
        | { id: string }
        | undefined;
      if (!quiz) {
        const quizId = uid();
        db.prepare(`INSERT INTO quizzes (id, lesson_id, title, pass_mark_percent, max_attempts, created_by) VALUES (?, ?, ?, ?, ?, ?)`).run(
          quizId,
          lessonId,
          title,
          passMarkPercent,
          maxAttempts,
          req.authUser!.id
        );
        quiz = { id: quizId };
      } else {
        db.prepare(`UPDATE quizzes SET title = ?, pass_mark_percent = ?, max_attempts = ?, updated_at = datetime('now') WHERE id = ?`).run(
          title,
          passMarkPercent,
          maxAttempts,
          quiz.id
        );
        db.prepare(`DELETE FROM quiz_questions WHERE quiz_id = ?`).run(quiz.id);
      }

      const insertQ = db.prepare(`
        INSERT INTO quiz_questions (id, quiz_id, question_type, prompt, options, correct_answers, explanation, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      questions.forEach((q: Record<string, unknown>, idx: number) => {
        const qType = ['multiple_choice', 'true_false', 'multiple_answer'].includes(String(q.questionType))
          ? String(q.questionType)
          : 'multiple_choice';
        const prompt = sanitizeText(q.prompt, 400);
        const options = Array.isArray(q.options) ? q.options.map((o) => sanitizeText(o, 200)).filter(Boolean) : [];
        const correctAnswers = Array.isArray(q.correctAnswers)
          ? q.correctAnswers.map((o) => sanitizeText(o, 200)).filter(Boolean)
          : [];
        const explanation = sanitizeText(q.explanation, 500);
        if (prompt && options.length >= 2 && correctAnswers.length >= 1) {
          insertQ.run(uid(), quiz!.id, qType, prompt, JSON.stringify(options), JSON.stringify(correctAnswers), explanation, idx + 1);
        }
      });

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: 'lesson_quiz_saved',
        newState: { lessonId, quizId: quiz.id, questionCount: questions.length },
        reason: `Updated quiz "${title}"`,
        ipAddress: ctx.ip,
      });

      res.json({ ok: true, quizId: quiz.id });
    }
  );

  // PRIVATE AI TUTOR TEACHING NOTES (Admin/Editor only; never exposed to members)
  router.get(
    '/lessons/:lessonId/ai-notes',
    requireAuth,
    requirePermission('lessons.edit'),
    (req: AuthedLessonRequest, res: Response) => {
      const lessonId = String(req.params.lessonId || '').trim();
      const lesson = db
        .prepare(`SELECT id FROM lessons WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
        .get(lessonId) as { id: string } | undefined;
      if (!lesson) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }

      const row = db
        .prepare(
          `SELECT objectives, teaching_notes, key_terms, common_mistakes, updated_at
           FROM lesson_ai_notes WHERE lesson_id = ? LIMIT 1`
        )
        .get(lessonId) as
        | {
            objectives: string;
            teaching_notes: string;
            key_terms: string;
            common_mistakes: string;
            updated_at: string;
          }
        | undefined;

      res.json({
        lessonId,
        objectives: row?.objectives ?? '',
        teachingNotes: row?.teaching_notes ?? '',
        keyTerms: row?.key_terms ?? '',
        commonMistakes: row?.common_mistakes ?? '',
        updatedAt: row?.updated_at ?? null,
      });
    }
  );

  router.put(
    '/lessons/:lessonId/ai-notes',
    requireAuth,
    requirePermission('lessons.edit'),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const userId = req.authUser!.id;
      const lessonId = String(req.params.lessonId || '').trim();
      const lesson = db
        .prepare(`SELECT id FROM lessons WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
        .get(lessonId) as { id: string } | undefined;
      if (!lesson) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }

      const rawFields = {
        objectives: req.body?.objectives,
        teachingNotes: req.body?.teachingNotes,
        keyTerms: req.body?.keyTerms,
        commonMistakes: req.body?.commonMistakes,
      };

      const fieldSpecs: Array<{
        key: keyof typeof rawFields;
        label: string;
        max: number;
      }> = [
        { key: 'objectives', label: 'Learning objectives', max: 2000 },
        { key: 'teachingNotes', label: 'Teaching notes', max: 20000 },
        { key: 'keyTerms', label: 'Key terms', max: 4000 },
        { key: 'commonMistakes', label: 'Common mistakes', max: 4000 },
      ];

      const normalized: Record<keyof typeof rawFields, string> = {
        objectives: '',
        teachingNotes: '',
        keyTerms: '',
        commonMistakes: '',
      };

      for (const spec of fieldSpecs) {
        const raw = rawFields[spec.key];
        if (raw !== undefined && raw !== null && typeof raw !== 'string') {
          res.status(400).json({ error: `${spec.label} must be text.` });
          return;
        }
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (trimmed.length > spec.max) {
          res.status(400).json({
            error: `${spec.label} cannot exceed ${spec.max.toLocaleString()} characters.`,
          });
          return;
        }
        normalized[spec.key] = trimmed;
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO lesson_ai_notes (lesson_id, objectives, teaching_notes, key_terms, common_mistakes, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(lesson_id) DO UPDATE SET
           objectives = excluded.objectives,
           teaching_notes = excluded.teaching_notes,
           key_terms = excluded.key_terms,
           common_mistakes = excluded.common_mistakes,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).run(
        lessonId,
        normalized.objectives,
        normalized.teachingNotes,
        normalized.keyTerms,
        normalized.commonMistakes,
        userId,
        nowIso
      );

      const fieldSizes = {
        objectivesChars: normalized.objectives.length,
        teachingNotesChars: normalized.teachingNotes.length,
        keyTermsChars: normalized.keyTerms.length,
        commonMistakesChars: normalized.commonMistakes.length,
      };

      writeLessonAuditLog({
        actorUserId: userId,
        action: 'lesson_ai_notes_updated',
        newState: { lessonId, ...fieldSizes },
        reason: `Updated private AI tutor notes for lesson ${lessonId}`,
        ipAddress: ctx.ip,
      });

      logActivity(
        userId,
        'lesson_ai_notes_updated',
        'lessons',
        { lessonId, ...fieldSizes },
        ctx.ip,
        ctx.deviceFingerprint
      );

      const hasAiNotes =
        normalized.objectives.length > 0 ||
        normalized.teachingNotes.length > 0 ||
        normalized.keyTerms.length > 0 ||
        normalized.commonMistakes.length > 0;

      res.json({
        ok: true,
        lessonId,
        objectives: normalized.objectives,
        teachingNotes: normalized.teachingNotes,
        keyTerms: normalized.keyTerms,
        commonMistakes: normalized.commonMistakes,
        updatedAt: nowIso,
        hasAiNotes,
      });
    }
  );

  // PRIVATE MEDIA UPLOAD (Video / PDF / Image with strict safety check)
  router.post(
    '/lessons/admin/media/upload',
    requireAuth,
    requireAnyPermission(['lessons.create', 'lessons.edit']),
    async (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const userId = req.authUser!.id;
      const courseId = req.body?.courseId ? sanitizeText(req.body.courseId, 80) : null;
      const lessonId = req.body?.lessonId ? sanitizeText(req.body.lessonId, 80) : null;
      const mediaType = (['video', 'pdf', 'image'].includes(req.body?.mediaType) ? req.body.mediaType : null) as MediaType | null;
      const filename = sanitizeText(req.body?.filename, 140);
      const mimeType = sanitizeText(req.body?.mimeType, 80);
      const base64DataUrl = typeof req.body?.base64DataUrl === 'string' ? req.body.base64DataUrl : '';

      if (!mediaType || !filename || !mimeType || !base64DataUrl) {
        res.status(400).json({ error: 'Select a valid video, PDF, or image file to upload.' });
        return;
      }

      const validated = validateAndDecodeBase64Media({ mediaType, filename, mimeType, base64DataUrl });
      if (validated.ok === false) {
        logErrorToDb('lessons.upload', 'warn', validated.error, null, { filename, mimeType, courseId, lessonId }, userId);
        res.status(400).json({ error: validated.error });
        return;
      }

      try {
        const stored = await storePrivateLessonMedia({
          mediaType,
          safeFilename: validated.safeFilename,
          mimeType: validated.mimeType,
          buffer: validated.buffer,
        });

        const assetId = uid();
        db.prepare(`
          INSERT INTO lesson_media_assets (id, course_id, lesson_id, media_type, provider, storage_key, external_uid, original_filename, mime_type, size_bytes, uploaded_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          assetId,
          courseId,
          lessonId,
          mediaType,
          stored.provider,
          stored.storageKey,
          stored.externalUid,
          validated.safeFilename,
          validated.mimeType,
          validated.buffer.length,
          userId
        );

        writeLessonAuditLog({
          actorUserId: userId,
          action: 'lesson_media_uploaded',
          newState: { assetId, mediaType, provider: stored.provider, filename: validated.safeFilename },
          reason: `Uploaded private ${mediaType} (${validated.safeFilename})`,
          ipAddress: ctx.ip,
        });

        res.status(201).json({
          asset: {
            id: assetId,
            mediaType,
            provider: stored.provider,
            originalFilename: validated.safeFilename,
            mimeType: validated.mimeType,
            sizeBytes: validated.buffer.length,
          },
        });
      } catch (err) {
        logErrorToDb(
          'lessons.upload',
          'error',
          err instanceof Error ? err.message : 'Private media upload failed',
          err instanceof Error ? err.stack || null : null,
          { filename, courseId, lessonId },
          userId
        );
        res.status(500).json({ error: 'Media upload failed. Please retry.' });
      }
    }
  );

  // CONTENT ANALYTICS FOR STAFF/ADMIN/DEVELOPER
  router.get(
    '/lessons/admin/analytics',
    requireAuth,
    requirePermission('lessons.analytics'),
    (_req: AuthedLessonRequest, res: Response) => {
      const lessonStats = db
        .prepare(
          `SELECT l.id as lesson_id, l.title as lesson_title, c.id as course_id, c.title as course_title,
                  COALESCE(SUM(lp.view_count), 0) as total_views,
                  COUNT(DISTINCT lp.user_id) as unique_learners,
                  SUM(CASE WHEN lp.is_completed = 1 THEN 1 ELSE 0 END) as completions,
                  ROUND(AVG(qa.score_percent), 1) as avg_quiz_score
           FROM lessons l
           JOIN courses c ON c.id = l.course_id
           LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id
           LEFT JOIN quiz_attempts qa ON qa.lesson_id = l.id
           WHERE l.deleted_at IS NULL AND c.deleted_at IS NULL
           GROUP BY l.id
           ORDER BY c.sort_order ASC, l.sort_order ASC`
        )
        .all() as Array<Record<string, unknown>>;

      res.json({
        analytics: lessonStats.map((r) => {
          const unique = Number(r.unique_learners || 0);
          const comps = Number(r.completions || 0);
          const completionRate = unique > 0 ? Math.round((comps / unique) * 100) : 0;
          const dropOffRate = unique > 0 ? Math.max(0, 100 - completionRate) : 0;
          return {
            lessonId: r.lesson_id,
            lessonTitle: r.lesson_title,
            courseId: r.course_id,
            courseTitle: r.course_title,
            totalViews: Number(r.total_views || 0),
            uniqueLearners: unique,
            completions: comps,
            completionRatePercent: completionRate,
            dropOffRatePercent: dropOffRate,
            avgQuizScorePercent: r.avg_quiz_score !== null ? Number(r.avg_quiz_score) : null,
          };
        }),
      });
    }
  );

  // CONTENT REPORTS MANAGEMENT
  router.post(
    '/lessons/admin/reports/:id/handle',
    requireAuth,
    requirePermission('lessons.reports'),
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const status = ['in_review', 'resolved', 'dismissed'].includes(req.body?.status) ? req.body.status : null;
      const resolutionNotes = sanitizeText(req.body?.resolutionNotes, 400);
      if (!status || resolutionNotes.length < 4) {
        res.status(400).json({ error: 'Select a valid status and provide a brief resolution note.' });
        return;
      }

      db.prepare(`
        UPDATE content_reports
        SET status = ?, resolution_notes = ?, handled_by = ?, handled_at = datetime('now')
        WHERE id = ?
      `).run(status, resolutionNotes, req.authUser!.id, req.params.id);

      writeLessonAuditLog({
        actorUserId: req.authUser!.id,
        action: `content_report_${status}`,
        newState: { reportId: req.params.id, status },
        reason: resolutionNotes,
        ipAddress: ctx.ip,
      });

      res.json({ ok: true });
    }
  );

  // --------------------------------------------------------------------------
  // DEVELOPER-ONLY COURSE PACKAGE IMPORTER (PREVIEW DRY-RUN & TRANSACTIONAL APPLY)
  // --------------------------------------------------------------------------
  router.post(
    '/lessons/admin/import/preview',
    requireAuth,
    requireDeveloperOnly,
    enforceImportSizeLimit,
    (req: AuthedLessonRequest, res: Response) => {
      const rawMode = req.body?.mode ?? req.query?.mode;
      if (
        rawMode !== undefined &&
        rawMode !== null &&
        rawMode !== '' &&
        rawMode !== 'create_only' &&
        rawMode !== 'update_drafts'
      ) {
        res.status(400).json({ error: 'Import mode must be "create_only" or "update_drafts".' });
        return;
      }
      const mode: ImportMode = rawMode === 'update_drafts' ? 'update_drafts' : 'create_only';
      const rawPackage =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body) && 'package' in req.body
          ? req.body.package
          : req.body;

      const emptySummary = {
        modules: 0,
        lessons: 0,
        charts: 0,
        callouts: 0,
        richTextBlocks: 0,
        aiNotes: 0,
        newItems: 0,
        skipped: 0,
        updatedDrafts: 0,
      };

      const validated = validatePackage(rawPackage);
      if (validated.ok === false) {
        res.json({
          ok: false,
          errors: validated.errors,
          warnings: [],
          summary: emptySummary,
          lessons: [],
          categories: [],
        });
        return;
      }

      const existingState = loadExistingImportState(db, validated.package.course.key);
      const plan = buildPlan(validated.package, existingState, mode);

      res.json({
        ok: plan.ok,
        errors: plan.errors,
        warnings: plan.warnings,
        summary: plan.summary,
        lessons: plan.lessons.map((l) => ({
          moduleTitle: l.moduleTitle,
          title: l.title,
          action: l.action,
          ...(l.message ? { message: l.message } : {}),
        })),
        categories: !plan.categoryId ? plan.categories : [],
      });
    }
  );

  router.post(
    '/lessons/admin/import/apply',
    requireAuth,
    requireDeveloperOnly,
    enforceImportSizeLimit,
    checkIdempotency,
    (req: AuthedLessonRequest, res: Response) => {
      const ctx = extractClientContext(req);
      const userId = req.authUser!.id;

      const rawMode = req.body?.mode ?? req.query?.mode;
      if (
        rawMode !== undefined &&
        rawMode !== null &&
        rawMode !== '' &&
        rawMode !== 'create_only' &&
        rawMode !== 'update_drafts'
      ) {
        res.status(400).json({ error: 'Import mode must be "create_only" or "update_drafts".' });
        return;
      }
      const mode: ImportMode = rawMode === 'update_drafts' ? 'update_drafts' : 'create_only';
      const rawPackage =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body) && 'package' in req.body
          ? req.body.package
          : req.body;

      const nowMs = Date.now();
      const lastAt = lastImportApplyByUser.get(userId) || 0;
      const waitMs = 10_000 - (nowMs - lastAt);
      if (waitMs > 0) {
        const waitSec = Math.max(1, Math.ceil(waitMs / 1000));
        res.status(429).json({
          error: `Please wait ${waitSec}s before running another course import.`,
          retryAfterSeconds: waitSec,
        });
        return;
      }

      try {
        const result = applyCourseImport({
          db,
          rawPackage,
          mode,
          actorUserId: userId,
          uidFn: uid,
        });

        if (!result.ok) {
          res.status(400).json({
            ok: false,
            error: result.errors[0] || 'Course package validation failed.',
            errors: result.errors,
            categories: result.categories || [],
          });
          return;
        }

        lastImportApplyByUser.set(userId, Date.now());

        const s = result.summary!;
        writeLessonAuditLog({
          actorUserId: userId,
          action: 'course_imported',
          newState: {
            courseId: result.courseId,
            courseAction: result.courseAction,
            mode,
            modules: s.modules,
            lessons: s.lessons,
            charts: s.charts,
            callouts: s.callouts,
            richTextBlocks: s.richTextBlocks,
            aiNotes: s.aiNotes,
            newItems: s.newItems,
            skipped: s.skipped,
            updatedDrafts: s.updatedDrafts,
          },
          reason: `Course package import (${mode}): ${s.newItems} new, ${s.updatedDrafts} draft updates, ${s.skipped} skipped`,
          ipAddress: ctx.ip,
        });

        logActivity(
          userId,
          'course_imported',
          'lessons',
          {
            courseId: result.courseId,
            mode,
            newItems: s.newItems,
            updatedDrafts: s.updatedDrafts,
            skipped: s.skipped,
          },
          ctx.ip,
          ctx.deviceFingerprint
        );

        res.json({
          ok: true,
          courseId: result.courseId,
          courseAction: result.courseAction,
          summary: result.summary,
          lessons: (result.lessons || []).map((l) => ({
            moduleTitle: l.moduleTitle,
            title: l.title,
            action: l.action,
            ...(l.message ? { message: l.message } : {}),
          })),
        });
      } catch (err) {
        logErrorToDb(
          'lessons.import',
          'error',
          err instanceof Error ? err.message : 'Course package import failed',
          err instanceof Error ? err.stack || null : null,
          { mode },
          userId
        );
        res.status(500).json({ error: 'Course import could not be completed. No changes were saved.' });
      }
    }
  );

  return router;
}
