// Developer-only course package validator, dry-run planner, and transactional draft importer.
// Zero file-system writes; pure validation helpers reuse validateLessonBlocksForSave and stripHtmlTags.

import crypto from 'node:crypto';
import { sanitizeText } from '../validators.ts';
import { stripHtmlTags, validateLessonBlocksForSave } from './candle-chart.ts';

export const IMPORT_FORMAT = 'xvii-course-import';
export const IMPORT_VERSION = 1;
export const MAX_PACKAGE_BYTES = 2 * 1024 * 1024;
export const MAX_MODULES_PER_COURSE = 12;
export const MAX_LESSONS_PER_COURSE = 60;
export const ALLOWED_IMPORT_LEVELS = ['Beginner', 'Intermediate', 'Advanced'] as const;
export const ALLOWED_IMPORT_BLOCK_TYPES = ['rich_text', 'callout', 'candle_chart', 'external_link'] as const;

export type ImportMode = 'create_only' | 'update_drafts';
export type CourseLevel = (typeof ALLOWED_IMPORT_LEVELS)[number];

export interface ImportAiNotes {
  objectives: string;
  teachingNotes: string;
  keyTerms: string;
  commonMistakes: string;
}

export interface NormalizedImportLesson {
  key: string;
  title: string;
  summary: string;
  estimatedMinutes: number;
  isFreePreview: boolean;
  blocks: Array<Record<string, unknown>>;
  aiNotes?: ImportAiNotes;
}

export interface NormalizedImportModule {
  key: string;
  title: string;
  description: string;
  lessons: NormalizedImportLesson[];
}

export interface NormalizedImportCourse {
  key: string;
  title: string;
  description: string;
  level: CourseLevel;
  categorySlug: string;
  estimatedDurationMinutes: number;
  tags: string[];
  language: string;
  freeForEveryone: boolean;
}

export interface NormalizedCoursePackage {
  format: typeof IMPORT_FORMAT;
  version: typeof IMPORT_VERSION;
  course: NormalizedImportCourse;
  modules: NormalizedImportModule[];
}

export interface ExistingImportState {
  availableCategorySlugs: string[];
  categoryIdBySlug: Record<string, string>;
  existingCourse: {
    id: string;
    title: string;
    status: string;
    maxModuleSortOrder: number;
  } | null;
  modulesByTitle: Record<
    string,
    {
      id: string;
      title: string;
      maxLessonSortOrder: number;
    }
  >;
  lessonsByImportKey: Record<
    string,
    {
      id: string;
      moduleId: string;
      title: string;
      status: string;
      currentVersion: number;
      isImported: boolean;
    }
  >;
}

export type ImportAction = 'create' | 'skip_existing' | 'update_draft';

export interface PlannedLessonItem {
  moduleKey: string;
  moduleTitle: string;
  lessonKey: string;
  title: string;
  action: ImportAction;
  existingLessonId?: string;
  message?: string;
}

export interface ImportPlanSummary {
  modules: number;
  lessons: number;
  charts: number;
  callouts: number;
  richTextBlocks: number;
  aiNotes: number;
  newItems: number;
  skipped: number;
  updatedDrafts: number;
}

export interface ImportPlanResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  categoryId: string | null;
  courseAction: 'create' | 'skip_existing';
  moduleActions: Array<{
    moduleKey: string;
    title: string;
    action: 'create' | 'skip_existing';
    existingModuleId?: string;
  }>;
  lessons: PlannedLessonItem[];
  summary: ImportPlanSummary;
  categories: string[];
}

export interface ImportDbLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    get: (...params: Array<string | number | null>) => unknown;
    all: (...params: Array<string | number | null>) => unknown[];
    run: (...params: Array<string | number | null>) => { changes?: number | bigint; lastInsertRowid?: number | bigint };
  };
  transaction?: <T>(fn: () => T) => T;
}

const VALID_KEY_RE = /^[A-Za-z0-9-]{1,80}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function cleanField(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return stripHtmlTags(sanitizeText(raw, 25_000));
}

function slugifyTitle(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || `item-${crypto.randomUUID().slice(0, 6)}`
  );
}

function isValidHttpsUrl(raw: string): boolean {
  if (!/^https:\/\/[^\s]+$/i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function utf8ByteLength(text: string): number {
  if (typeof Buffer !== 'undefined') {
    return Buffer.byteLength(text, 'utf8');
  }
  return new TextEncoder().encode(text).length;
}

export function validatePackage(
  rawInput: unknown
): { ok: true; package: NormalizedCoursePackage } | { ok: false; errors: string[] } {
  const errors: string[] = [];

  let parsed: unknown = rawInput;
  if (typeof rawInput === 'string') {
    if (utf8ByteLength(rawInput) > MAX_PACKAGE_BYTES) {
      return { ok: false, errors: ['package: Package JSON exceeds maximum size of 2 MB.'] };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      return { ok: false, errors: ['package: Invalid JSON syntax.'] };
    }
  } else {
    try {
      const serialized = JSON.stringify(rawInput);
      if (typeof serialized !== 'string' || utf8ByteLength(serialized) > MAX_PACKAGE_BYTES) {
        return { ok: false, errors: ['package: Package JSON exceeds maximum size of 2 MB.'] };
      }
    } catch {
      return { ok: false, errors: ['package: Package must be serializable JSON.'] };
    }
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ['package: Top-level JSON value must be an object.'] };
  }

  if (parsed.format !== IMPORT_FORMAT) {
    errors.push(`format: Must be "${IMPORT_FORMAT}".`);
  }
  if (parsed.version !== IMPORT_VERSION) {
    errors.push(`version: Must be ${IMPORT_VERSION}.`);
  }

  const seenKeys = new Set<string>();
  const validateKey = (rawKey: unknown, path: string): string => {
    if (typeof rawKey !== 'string') {
      errors.push(`${path}: key must be a non-empty string (letters, digits, hyphens, max 80 chars).`);
      return '';
    }
    const trimmed = rawKey.trim();
    if (!VALID_KEY_RE.test(trimmed)) {
      errors.push(`${path}: key "${trimmed.slice(0, 32)}" may only contain letters, digits, and hyphens (1-80 chars).`);
      return '';
    }
    if (seenKeys.has(trimmed)) {
      errors.push(`${path}: Duplicate key "${trimmed}". Keys must be unique within the package.`);
      return trimmed;
    }
    seenKeys.add(trimmed);
    return trimmed;
  };

  // Validate course
  let normalizedCourse: NormalizedImportCourse | null = null;
  if (!isPlainObject(parsed.course)) {
    errors.push('course: Course object is required.');
  } else {
    const c = parsed.course;
    const courseKey = validateKey(c.key, 'course.key');

    const title = typeof c.title === 'string' ? cleanField(c.title) : '';
    if (typeof c.title !== 'string' || title.length < 1 || title.length > 140) {
      errors.push('course.title: Required plain text between 1 and 140 characters.');
    }

    const description = typeof c.description === 'string' ? cleanField(c.description) : '';
    if (typeof c.description !== 'string' || description.length < 1 || description.length > 1000) {
      errors.push('course.description: Required plain text between 1 and 1,000 characters.');
    }

    const levelRaw = typeof c.level === 'string' ? c.level.trim() : '';
    if (!ALLOWED_IMPORT_LEVELS.includes(levelRaw as CourseLevel)) {
      errors.push('course.level: Must be Beginner, Intermediate, or Advanced.');
    }

    const categorySlug = typeof c.categorySlug === 'string' ? cleanField(c.categorySlug).toLowerCase() : '';
    if (!categorySlug || categorySlug.length > 80) {
      errors.push('course.categorySlug: Existing category slug is required (1-80 chars).');
    }

    let estimatedDurationMinutes = 30;
    if (c.estimatedDurationMinutes !== undefined && c.estimatedDurationMinutes !== null) {
      if (
        typeof c.estimatedDurationMinutes !== 'number' ||
        !Number.isInteger(c.estimatedDurationMinutes) ||
        c.estimatedDurationMinutes < 1 ||
        c.estimatedDurationMinutes > 2000
      ) {
        errors.push('course.estimatedDurationMinutes: Must be an integer between 1 and 2000.');
      } else {
        estimatedDurationMinutes = c.estimatedDurationMinutes;
      }
    }

    const tags: string[] = [];
    if (c.tags !== undefined && c.tags !== null) {
      if (!Array.isArray(c.tags)) {
        errors.push('course.tags: Must be an array of short text tags.');
      } else {
        if (c.tags.length > 20) {
          errors.push('course.tags: Cannot exceed 20 tags.');
        }
        c.tags.forEach((rawTag, tIdx) => {
          if (typeof rawTag !== 'string') {
            errors.push(`course.tags[${tIdx}]: Tag must be a string.`);
            return;
          }
          const cleanTag = cleanField(rawTag);
          if (cleanTag.length < 1 || cleanTag.length > 40) {
            errors.push(`course.tags[${tIdx}]: Tag must be 1 to 40 characters.`);
          } else {
            tags.push(cleanTag);
          }
        });
      }
    }

    let language = 'English';
    if (c.language !== undefined && c.language !== null) {
      if (typeof c.language !== 'string') {
        errors.push('course.language: Must be a plain text string.');
      } else {
        const cleanLang = cleanField(c.language);
        if (cleanLang.length < 1 || cleanLang.length > 40) {
          errors.push('course.language: Must be 1 to 40 characters.');
        } else {
          language = cleanLang;
        }
      }
    }

    let freeForEveryone = false;
    if (c.freeForEveryone !== undefined && c.freeForEveryone !== null) {
      if (typeof c.freeForEveryone !== 'boolean') {
        errors.push('course.freeForEveryone: Must be true or false.');
      } else {
        freeForEveryone = c.freeForEveryone;
      }
    }

    normalizedCourse = {
      key: courseKey,
      title,
      description,
      level: (ALLOWED_IMPORT_LEVELS.includes(levelRaw as CourseLevel) ? levelRaw : 'Beginner') as CourseLevel,
      categorySlug,
      estimatedDurationMinutes,
      tags,
      language,
      freeForEveryone,
    };
  }

  // Validate modules & lessons
  const normalizedModules: NormalizedImportModule[] = [];
  if (!Array.isArray(parsed.modules) || parsed.modules.length === 0) {
    errors.push('modules: Must be a non-empty array with 1 to 12 modules.');
  } else {
    if (parsed.modules.length > MAX_MODULES_PER_COURSE) {
      errors.push(`modules: Cannot exceed ${MAX_MODULES_PER_COURSE} modules per course.`);
    }

    const seenModuleTitles = new Set<string>();
    let totalLessons = 0;

    for (let mIdx = 0; mIdx < parsed.modules.length; mIdx += 1) {
      const mRaw = parsed.modules[mIdx];
      const mPath = `modules[${mIdx}]`;
      if (!isPlainObject(mRaw)) {
        errors.push(`${mPath}: Module must be an object.`);
        continue;
      }

      const modKey = validateKey(mRaw.key, `${mPath}.key`);
      const modTitle = typeof mRaw.title === 'string' ? cleanField(mRaw.title) : '';
      if (typeof mRaw.title !== 'string' || modTitle.length < 1 || modTitle.length > 140) {
        errors.push(`${mPath}.title: Required plain text between 1 and 140 characters.`);
      } else if (seenModuleTitles.has(modTitle)) {
        errors.push(`${mPath}.title: Duplicate module title "${modTitle}" inside package.`);
      } else {
        seenModuleTitles.add(modTitle);
      }

      let modDesc = '';
      if (mRaw.description !== undefined && mRaw.description !== null) {
        if (typeof mRaw.description !== 'string') {
          errors.push(`${mPath}.description: Must be plain text.`);
        } else {
          modDesc = cleanField(mRaw.description);
          if (modDesc.length > 400) {
            errors.push(`${mPath}.description: Cannot exceed 400 characters.`);
          }
        }
      }

      const normalizedLessons: NormalizedImportLesson[] = [];
      if (!Array.isArray(mRaw.lessons)) {
        errors.push(`${mPath}.lessons: Must be an array of lessons.`);
      } else {
        for (let lIdx = 0; lIdx < mRaw.lessons.length; lIdx += 1) {
          totalLessons += 1;
          const lRaw = mRaw.lessons[lIdx];
          const lPath = `${mPath}.lessons[${lIdx}]`;
          if (!isPlainObject(lRaw)) {
            errors.push(`${lPath}: Lesson must be an object.`);
            continue;
          }

          const lessonKey = validateKey(lRaw.key, `${lPath}.key`);
          const lessonTitle = typeof lRaw.title === 'string' ? cleanField(lRaw.title) : '';
          if (typeof lRaw.title !== 'string' || lessonTitle.length < 1 || lessonTitle.length > 140) {
            errors.push(`${lPath}.title: Required plain text between 1 and 140 characters.`);
          }

          let summary = '';
          if (lRaw.summary !== undefined && lRaw.summary !== null) {
            if (typeof lRaw.summary !== 'string') {
              errors.push(`${lPath}.summary: Must be plain text.`);
            } else {
              summary = cleanField(lRaw.summary);
              if (summary.length > 400) {
                errors.push(`${lPath}.summary: Cannot exceed 400 characters.`);
              }
            }
          }

          let estimatedMinutes = 10;
          if (lRaw.estimatedMinutes !== undefined && lRaw.estimatedMinutes !== null) {
            if (
              typeof lRaw.estimatedMinutes !== 'number' ||
              !Number.isInteger(lRaw.estimatedMinutes) ||
              lRaw.estimatedMinutes < 1 ||
              lRaw.estimatedMinutes > 240
            ) {
              errors.push(`${lPath}.estimatedMinutes: Must be an integer between 1 and 240.`);
            } else {
              estimatedMinutes = lRaw.estimatedMinutes;
            }
          }

          let isFreePreview = false;
          if (lRaw.isFreePreview !== undefined && lRaw.isFreePreview !== null) {
            if (typeof lRaw.isFreePreview !== 'boolean') {
              errors.push(`${lPath}.isFreePreview: Must be true or false.`);
            } else {
              isFreePreview = lRaw.isFreePreview;
            }
          }

          // Validate blocks
          const normalizedBlocks: Array<Record<string, unknown>> = [];
          if (!Array.isArray(lRaw.blocks)) {
            errors.push(`${lPath}.blocks: Must be an array of content blocks.`);
          } else {
            if (lRaw.blocks.length > 100) {
              errors.push(`${lPath}.blocks: Cannot exceed 100 blocks per lesson.`);
            }
            for (let bIdx = 0; bIdx < lRaw.blocks.length; bIdx += 1) {
              const bRaw = lRaw.blocks[bIdx];
              const bPath = `${lPath}.blocks[${bIdx}]`;
              if (!isPlainObject(bRaw)) {
                errors.push(`${bPath}: Block must be an object.`);
                continue;
              }

              const bType = typeof bRaw.type === 'string' ? bRaw.type.trim() : '';
              if (!ALLOWED_IMPORT_BLOCK_TYPES.includes(bType as (typeof ALLOWED_IMPORT_BLOCK_TYPES)[number])) {
                errors.push(
                  `${bPath}: Block type "${bType || 'missing'}" is not allowed (only rich_text, callout, candle_chart, external_link).`
                );
                continue;
              }

              let blockId = typeof bRaw.id === 'string' ? cleanField(bRaw.id).slice(0, 80) : '';
              if (!blockId) {
                blockId = `imp-${crypto.randomUUID().slice(0, 12)}`;
              }

              if (bType === 'rich_text') {
                let bTitle = '';
                if (bRaw.title !== undefined && bRaw.title !== null) {
                  if (typeof bRaw.title !== 'string') {
                    errors.push(`${bPath}.title: Must be plain text.`);
                  } else {
                    bTitle = cleanField(bRaw.title);
                    if (bTitle.length > 140) {
                      errors.push(`${bPath}.title: Cannot exceed 140 characters.`);
                    }
                  }
                }
                const body = typeof bRaw.body === 'string' ? stripHtmlTags(sanitizeText(bRaw.body, 20_000)) : '';
                if (typeof bRaw.body !== 'string' || body.length < 1 || body.length > 15_000) {
                  errors.push(`${bPath}.body: Required plain text between 1 and 15,000 characters.`);
                } else {
                  normalizedBlocks.push({
                    id: blockId,
                    type: 'rich_text',
                    ...(bTitle ? { title: bTitle } : {}),
                    body,
                  });
                }
              } else if (bType === 'external_link') {
                let bTitle = '';
                if (bRaw.title !== undefined && bRaw.title !== null) {
                  if (typeof bRaw.title !== 'string') {
                    errors.push(`${bPath}.title: Must be plain text.`);
                  } else {
                    bTitle = cleanField(bRaw.title);
                    if (bTitle.length > 140) {
                      errors.push(`${bPath}.title: Cannot exceed 140 characters.`);
                    }
                  }
                }
                const rawUrl = typeof bRaw.url === 'string' ? bRaw.url.trim() : '';
                if (!rawUrl || rawUrl.length > 500 || !isValidHttpsUrl(rawUrl)) {
                  errors.push(`${bPath}.url: Must be a valid https:// URL (1-500 characters).`);
                }
                let bDesc = '';
                if (bRaw.description !== undefined && bRaw.description !== null) {
                  if (typeof bRaw.description !== 'string') {
                    errors.push(`${bPath}.description: Must be plain text.`);
                  } else {
                    bDesc = cleanField(bRaw.description);
                    if (bDesc.length > 400) {
                      errors.push(`${bPath}.description: Cannot exceed 400 characters.`);
                    }
                  }
                }
                normalizedBlocks.push({
                  id: blockId,
                  type: 'external_link',
                  ...(bTitle ? { title: bTitle } : {}),
                  url: rawUrl,
                  ...(bDesc ? { description: bDesc } : {}),
                });
              } else {
                // Delegate callout & candle_chart validation directly to validateLessonBlocksForSave
                const candidate = { ...bRaw, id: blockId };
                const res = validateLessonBlocksForSave([candidate]);
                if (res.ok === false) {
                  errors.push(`${bPath}: ${res.error}`);
                } else {
                  normalizedBlocks.push(res.blocks[0]);
                }
              }
            }
          }

          // Validate optional private aiNotes
          let normalizedAiNotes: ImportAiNotes | undefined;
          if (lRaw.aiNotes !== undefined && lRaw.aiNotes !== null) {
            if (!isPlainObject(lRaw.aiNotes)) {
              errors.push(`${lPath}.aiNotes: Must be an object.`);
            } else {
              const specs: Array<{ key: keyof ImportAiNotes; label: string; max: number }> = [
                { key: 'objectives', label: 'Learning objectives', max: 2000 },
                { key: 'teachingNotes', label: 'Teaching notes', max: 20000 },
                { key: 'keyTerms', label: 'Key terms', max: 4000 },
                { key: 'commonMistakes', label: 'Common mistakes', max: 4000 },
              ];
              const notesOut: ImportAiNotes = {
                objectives: '',
                teachingNotes: '',
                keyTerms: '',
                commonMistakes: '',
              };
              for (const spec of specs) {
                const rawVal = lRaw.aiNotes[spec.key];
                if (rawVal === undefined || rawVal === null) continue;
                if (typeof rawVal !== 'string') {
                  errors.push(`${lPath}.aiNotes.${spec.key}: ${spec.label} must be text.`);
                  continue;
                }
                const cleaned = stripHtmlTags(rawVal);
                if (cleaned.length > spec.max) {
                  errors.push(
                    `${lPath}.aiNotes.${spec.key}: ${spec.label} cannot exceed ${spec.max.toLocaleString()} characters.`
                  );
                } else {
                  notesOut[spec.key] = cleaned;
                }
              }
              if (
                notesOut.objectives ||
                notesOut.teachingNotes ||
                notesOut.keyTerms ||
                notesOut.commonMistakes
              ) {
                normalizedAiNotes = notesOut;
              }
            }
          }

          normalizedLessons.push({
            key: lessonKey,
            title: lessonTitle,
            summary,
            estimatedMinutes,
            isFreePreview,
            blocks: normalizedBlocks,
            ...(normalizedAiNotes ? { aiNotes: normalizedAiNotes } : {}),
          });
        }
      }

      normalizedModules.push({
        key: modKey,
        title: modTitle,
        description: modDesc,
        lessons: normalizedLessons,
      });
    }

    if (totalLessons === 0) {
      errors.push('modules: Package must contain at least 1 lesson.');
    } else if (totalLessons > MAX_LESSONS_PER_COURSE) {
      errors.push(`modules: Package cannot exceed ${MAX_LESSONS_PER_COURSE} lessons in total (found ${totalLessons}).`);
    }
  }

  if (errors.length > 0 || !normalizedCourse) {
    return { ok: false, errors: errors.slice(0, 100) };
  }

  return {
    ok: true,
    package: {
      format: IMPORT_FORMAT,
      version: IMPORT_VERSION,
      course: normalizedCourse,
      modules: normalizedModules,
    },
  };
}

export function buildPlan(
  pkg: NormalizedCoursePackage,
  existingState: ExistingImportState,
  mode: ImportMode = 'create_only'
): ImportPlanResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const categoryId = existingState.categoryIdBySlug[pkg.course.categorySlug] || null;
  if (!categoryId) {
    errors.push(
      `course.categorySlug: Unknown category "${pkg.course.categorySlug}". Available categories: ${existingState.availableCategorySlugs.join(', ')}.`
    );
  }

  const courseAction: 'create' | 'skip_existing' = existingState.existingCourse ? 'skip_existing' : 'create';
  if (existingState.existingCourse && existingState.existingCourse.status !== 'draft') {
    warnings.push(
      `Existing course "${existingState.existingCourse.title}" has status "${existingState.existingCourse.status}" and will not be overwritten.`
    );
  }

  const moduleActions: ImportPlanResult['moduleActions'] = [];
  const lessons: PlannedLessonItem[] = [];

  let charts = 0;
  let callouts = 0;
  let richTextBlocks = 0;
  let aiNotesCount = 0;
  let newItems = courseAction === 'create' ? 1 : 0;
  let skipped = courseAction === 'skip_existing' ? 1 : 0;
  let updatedDrafts = 0;

  for (const mod of pkg.modules) {
    const existingMod = existingState.modulesByTitle[mod.title];
    const modAction: 'create' | 'skip_existing' = existingMod ? 'skip_existing' : 'create';
    if (modAction === 'create') {
      newItems += 1;
    } else {
      skipped += 1;
    }
    moduleActions.push({
      moduleKey: mod.key,
      title: mod.title,
      action: modAction,
      ...(existingMod ? { existingModuleId: existingMod.id } : {}),
    });

    for (const lesson of mod.lessons) {
      for (const blk of lesson.blocks) {
        if (blk.type === 'candle_chart') charts += 1;
        else if (blk.type === 'callout') callouts += 1;
        else if (blk.type === 'rich_text') richTextBlocks += 1;
      }
      if (lesson.aiNotes) {
        aiNotesCount += 1;
      }

      const existingLesson = existingState.lessonsByImportKey[lesson.key];
      if (!existingLesson) {
        newItems += 1;
        lessons.push({
          moduleKey: mod.key,
          moduleTitle: mod.title,
          lessonKey: lesson.key,
          title: lesson.title,
          action: 'create',
          message: 'New draft lesson',
        });
      } else if (existingLesson.status !== 'draft') {
        skipped += 1;
        lessons.push({
          moduleKey: mod.key,
          moduleTitle: mod.title,
          lessonKey: lesson.key,
          title: lesson.title,
          action: 'skip_existing',
          existingLessonId: existingLesson.id,
          message: 'skipped: already published',
        });
      } else if (mode === 'update_drafts' && existingLesson.isImported) {
        updatedDrafts += 1;
        lessons.push({
          moduleKey: mod.key,
          moduleTitle: mod.title,
          lessonKey: lesson.key,
          title: lesson.title,
          action: 'update_draft',
          existingLessonId: existingLesson.id,
          message: `Update draft (v${existingLesson.currentVersion} -> v${existingLesson.currentVersion + 1})`,
        });
      } else {
        skipped += 1;
        lessons.push({
          moduleKey: mod.key,
          moduleTitle: mod.title,
          lessonKey: lesson.key,
          title: lesson.title,
          action: 'skip_existing',
          existingLessonId: existingLesson.id,
          message: 'Existing draft kept unchanged',
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    categoryId,
    courseAction,
    moduleActions,
    lessons,
    summary: {
      modules: pkg.modules.length,
      lessons: lessons.length,
      charts,
      callouts,
      richTextBlocks,
      aiNotes: aiNotesCount,
      newItems,
      skipped,
      updatedDrafts,
    },
    categories: existingState.availableCategorySlugs,
  };
}

function safeParseObject(raw: unknown): Record<string, unknown> {
  try {
    if (typeof raw !== 'string') return {};
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function loadExistingImportState(db: ImportDbLike, courseKey: string): ExistingImportState {
  const catRows = db
    .prepare(`SELECT id, slug FROM lesson_categories WHERE is_active = 1 ORDER BY sort_order ASC, name ASC`)
    .all() as Array<{ id: string; slug: string }>;

  const availableCategorySlugs: string[] = [];
  const categoryIdBySlug: Record<string, string> = {};
  for (const row of catRows) {
    const slug = String(row.slug);
    availableCategorySlugs.push(slug);
    categoryIdBySlug[slug] = String(row.id);
  }

  const courseRow = db
    .prepare(
      `SELECT id, title, status
       FROM courses
       WHERE deleted_at IS NULL
         AND json_valid(custom_fields) = 1
         AND json_extract(custom_fields, '$.importKey') = ?
       LIMIT 1`
    )
    .get(courseKey) as { id: string; title: string; status: string } | undefined;

  if (!courseRow) {
    return {
      availableCategorySlugs,
      categoryIdBySlug,
      existingCourse: null,
      modulesByTitle: {},
      lessonsByImportKey: {},
    };
  }

  const courseId = String(courseRow.id);
  const maxModRow = db
    .prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM course_modules WHERE course_id = ? AND deleted_at IS NULL`)
    .get(courseId) as { m: number };

  const moduleRows = db
    .prepare(`SELECT id, title, sort_order FROM course_modules WHERE course_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC`)
    .all(courseId) as Array<{ id: string; title: string; sort_order: number }>;

  const lessonRows = db
    .prepare(
      `SELECT id, module_id, title, status, current_version, sort_order, custom_fields
       FROM lessons
       WHERE course_id = ? AND deleted_at IS NULL`
    )
    .all(courseId) as Array<{
    id: string;
    module_id: string;
    title: string;
    status: string;
    current_version: number;
    sort_order: number;
    custom_fields: string;
  }>;

  const maxSortByMod: Record<string, number> = {};
  const lessonsByImportKey: ExistingImportState['lessonsByImportKey'] = {};

  for (const l of lessonRows) {
    const mId = String(l.module_id);
    maxSortByMod[mId] = Math.max(maxSortByMod[mId] || 0, Number(l.sort_order || 0));
    const cf = safeParseObject(l.custom_fields);
    const importKey = typeof cf.importKey === 'string' ? cf.importKey.trim() : '';
    if (importKey) {
      lessonsByImportKey[importKey] = {
        id: String(l.id),
        moduleId: mId,
        title: String(l.title),
        status: String(l.status),
        currentVersion: Number(l.current_version || 1),
        isImported: true,
      };
    }
  }

  const modulesByTitle: ExistingImportState['modulesByTitle'] = {};
  for (const m of moduleRows) {
    const mId = String(m.id);
    modulesByTitle[String(m.title)] = {
      id: mId,
      title: String(m.title),
      maxLessonSortOrder: maxSortByMod[mId] || 0,
    };
  }

  return {
    availableCategorySlugs,
    categoryIdBySlug,
    existingCourse: {
      id: courseId,
      title: String(courseRow.title),
      status: String(courseRow.status),
      maxModuleSortOrder: Number(maxModRow?.m || 0),
    },
    modulesByTitle,
    lessonsByImportKey,
  };
}

function runInTransaction<T>(db: ImportDbLike, fn: () => T): T {
  if (typeof db.transaction === 'function') {
    return db.transaction(fn);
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
      // ignore rollback failure
    }
    throw err;
  }
}

export interface ApplyCourseImportOutput {
  ok: boolean;
  errors: string[];
  categories?: string[];
  courseId?: string;
  courseAction?: 'create' | 'skip_existing';
  summary?: ImportPlanSummary;
  lessons?: PlannedLessonItem[];
}

export function applyCourseImport(params: {
  db: ImportDbLike;
  rawPackage: unknown;
  mode: ImportMode;
  actorUserId: string;
  uidFn: () => string;
}): ApplyCourseImportOutput {
  const validated = validatePackage(params.rawPackage);
  if (validated.ok === false) {
    return { ok: false, errors: validated.errors };
  }
  const pkg = validated.package;

  return runInTransaction(params.db, () => {
    const existingState = loadExistingImportState(params.db, pkg.course.key);
    const plan = buildPlan(pkg, existingState, params.mode);
    if (!plan.ok || !plan.categoryId) {
      return { ok: false, errors: plan.errors, categories: plan.categories };
    }

    const nowIso = new Date().toISOString();
    let courseId: string;
    let nextModuleSort = 1;

    if (plan.courseAction === 'create') {
      courseId = params.uidFn();
      const courseSlug = `${slugifyTitle(pkg.course.title)}-${courseId.slice(0, 5)}`;
      const maxCourseSortRow = params.db
        .prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM courses WHERE deleted_at IS NULL`)
        .get() as { m: number };
      const courseSortOrder = Number(maxCourseSortRow?.m || 0) + 1;

      params.db
        .prepare(
          `INSERT INTO courses (
             id, category_id, slug, title, description, level, estimated_duration_minutes,
             language, tags, status, allowed_plan_slugs, custom_fields, is_trading_related,
             sort_order, created_by, updated_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, 1, ?, ?, ?)`
        )
        .run(
          courseId,
          plan.categoryId,
          courseSlug,
          pkg.course.title,
          pkg.course.description,
          pkg.course.level,
          pkg.course.estimatedDurationMinutes,
          pkg.course.language,
          JSON.stringify(pkg.course.tags),
          JSON.stringify(['standard', 'premium']),
          JSON.stringify({
            importKey: pkg.course.key,
            importedAt: nowIso,
            freeForEveryone: pkg.course.freeForEveryone,
          }),
          courseSortOrder,
          params.actorUserId,
          params.actorUserId
        );
    } else {
      courseId = existingState.existingCourse!.id;
      nextModuleSort = existingState.existingCourse!.maxModuleSortOrder + 1;
    }

    const insertModuleStmt = params.db.prepare(
      `INSERT INTO course_modules (id, course_id, title, description, sort_order) VALUES (?, ?, ?, ?, ?)`
    );
    const insertLessonStmt = params.db.prepare(
      `INSERT INTO lessons (
         id, course_id, module_id, slug, title, summary, estimated_minutes, blocks,
         is_free_preview, is_trading_related, status, custom_fields, sort_order, current_version,
         created_by, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'draft', ?, ?, 1, ?, ?)`
    );
    const updateDraftLessonStmt = params.db.prepare(
      `UPDATE lessons
       SET title = ?, summary = ?, estimated_minutes = ?, blocks = ?,
           is_free_preview = ?, current_version = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ? AND status = 'draft'`
    );
    const insertVersionStmt = params.db.prepare(
      `INSERT INTO lesson_versions (
         id, lesson_id, version_number, title, summary, blocks, is_free_preview,
         is_trading_related, custom_fields, change_note, edited_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    );
    const upsertAiNotesStmt = params.db.prepare(
      `INSERT INTO lesson_ai_notes (
         lesson_id, objectives, teaching_notes, key_terms, common_mistakes, updated_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(lesson_id) DO UPDATE SET
         objectives = excluded.objectives,
         teaching_notes = excluded.teaching_notes,
         key_terms = excluded.key_terms,
         common_mistakes = excluded.common_mistakes,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    );

    const moduleIdByKey: Record<string, string> = {};
    const nextLessonSortByModuleId: Record<string, number> = {};

    pkg.modules.forEach((mod, mIdx) => {
      const mPlan = plan.moduleActions[mIdx];
      if (mPlan.action === 'create') {
        const modId = params.uidFn();
        insertModuleStmt.run(modId, courseId, mod.title, mod.description, nextModuleSort);
        nextModuleSort += 1;
        moduleIdByKey[mod.key] = modId;
        nextLessonSortByModuleId[modId] = 1;
      } else {
        const modId = mPlan.existingModuleId!;
        moduleIdByKey[mod.key] = modId;
        nextLessonSortByModuleId[modId] = (existingState.modulesByTitle[mod.title]?.maxLessonSortOrder || 0) + 1;
      }

      for (const lesson of mod.lessons) {
        const existingLesson = existingState.lessonsByImportKey[lesson.key];
        const blocksStr = JSON.stringify(lesson.blocks);
        const lessonCfStr = JSON.stringify({ importKey: lesson.key });
        const freePreviewFlag = pkg.course.freeForEveryone || lesson.isFreePreview ? 1 : 0;

        if (!existingLesson) {
          const targetModuleId = moduleIdByKey[mod.key];
          const lessonId = params.uidFn();
          const lessonSlug = `${slugifyTitle(lesson.title)}-${lessonId.slice(0, 5)}`;
          const sortOrder = nextLessonSortByModuleId[targetModuleId] || 1;
          nextLessonSortByModuleId[targetModuleId] = sortOrder + 1;

          insertLessonStmt.run(
            lessonId,
            courseId,
            targetModuleId,
            lessonSlug,
            lesson.title,
            lesson.summary,
            lesson.estimatedMinutes,
            blocksStr,
            freePreviewFlag,
            lessonCfStr,
            sortOrder,
            params.actorUserId,
            params.actorUserId
          );

          insertVersionStmt.run(
            params.uidFn(),
            lessonId,
            1,
            lesson.title,
            lesson.summary,
            blocksStr,
            freePreviewFlag,
            lessonCfStr,
            'Imported draft v1',
            params.actorUserId
          );

          if (lesson.aiNotes) {
            upsertAiNotesStmt.run(
              lessonId,
              lesson.aiNotes.objectives,
              lesson.aiNotes.teachingNotes,
              lesson.aiNotes.keyTerms,
              lesson.aiNotes.commonMistakes,
              params.actorUserId,
              nowIso
            );
          }
        } else if (
          params.mode === 'update_drafts' &&
          existingLesson.status === 'draft' &&
          existingLesson.isImported
        ) {
          const nextVersion = existingLesson.currentVersion + 1;
          const upd = updateDraftLessonStmt.run(
            lesson.title,
            lesson.summary,
            lesson.estimatedMinutes,
            blocksStr,
            freePreviewFlag,
            nextVersion,
            params.actorUserId,
            existingLesson.id
          );
          if ((upd.changes ?? 0) === 0) {
            throw new Error(`Unable to update lesson "${lesson.title}" because it is no longer a draft.`);
          }

          insertVersionStmt.run(
            params.uidFn(),
            existingLesson.id,
            nextVersion,
            lesson.title,
            lesson.summary,
            blocksStr,
            freePreviewFlag,
            lessonCfStr,
            `Updated from course package import (v${nextVersion})`,
            params.actorUserId
          );

          if (lesson.aiNotes) {
            upsertAiNotesStmt.run(
              existingLesson.id,
              lesson.aiNotes.objectives,
              lesson.aiNotes.teachingNotes,
              lesson.aiNotes.keyTerms,
              lesson.aiNotes.commonMistakes,
              params.actorUserId,
              nowIso
            );
          }
        }
      }
    });

    return {
      ok: true,
      errors: [],
      courseId,
      courseAction: plan.courseAction,
      summary: plan.summary,
      lessons: plan.lessons,
    };
  });
}
