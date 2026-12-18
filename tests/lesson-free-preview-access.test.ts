// Free Preview lesson access for expired members + lock enforcement tests.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-free-preview-access-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;
let uidRef: () => string;
let LESSONS_MEDIA_ROOT_REF = '';

let resolveUserLearningEntitlementFn: typeof import('../server/lessons/service.ts').resolveUserLearningEntitlement;
let checkLessonAccessFn: typeof import('../server/lessons/service.ts').checkLessonAccess;
let loadLessonForTutorAccessCheckFn: typeof import('../server/lessons/service.ts').loadLessonForTutorAccessCheck;
let setSubscriptionsEnforcedFn: typeof import('../server/subscription-switch.ts').setSubscriptionsEnforced;
let signMediaAccessTokenFn: typeof import('../server/lessons/videoProvider.ts').signMediaAccessToken;

const users: Record<string, { id: string; token: string }> = {};

const ids = {
  categoryId: '',
  beginnerCourseId: '',
  beginnerModuleId: '',
  freeLesson1Id: '',
  paidLesson2Id: '',
  draftFreeLessonId: '',
  freeQuizId: '',
  paidQuizId: '',
  freeMediaAssetId: '',
  paidMediaAssetId: '',
  trialCourseId: '',
  trialModuleId: '',
  trialFirstLessonId: '',
  trialSecondLessonId: '',
  draftCourseId: '',
  draftCourseModuleId: '',
  draftCourseFreeLessonId: '',
};

const EXPIRED_LOCK_MSG =
  'Your trial or subscription has expired. Renew a plan to restore full lesson access (your progress is saved).';

before(async () => {
  const { db, initDatabase, uid, LESSONS_MEDIA_ROOT } = await import('../server/db.ts');
  dbRef = db;
  uidRef = uid;
  LESSONS_MEDIA_ROOT_REF = LESSONS_MEDIA_ROOT;
  initDatabase();

  const service = await import('../server/lessons/service.ts');
  resolveUserLearningEntitlementFn = service.resolveUserLearningEntitlement;
  checkLessonAccessFn = service.checkLessonAccess;
  loadLessonForTutorAccessCheckFn = service.loadLessonForTutorAccessCheck;

  const subSwitch = await import('../server/subscription-switch.ts');
  setSubscriptionsEnforcedFn = subSwitch.setSubscriptionsEnforced;

  const videoProvider = await import('../server/lessons/videoProvider.ts');
  signMediaAccessTokenFn = videoProvider.signMediaAccessToken;

  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  const trialTier = db.prepare(`SELECT id FROM membership_tiers WHERE slug = 'free_trial' LIMIT 1`).get() as {
    id: string;
  };
  const pastIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const futureIso = new Date(Date.now() + 20 * 86_400_000).toISOString();

  let seq = 900;
  const mkUser = (key: string, role: string, name: string, accountStatus: 'active' | 'suspended' | 'deleted' = 'active') => {
    seq += 1;
    const id = uid();
    const phone = `+26097${String(seq).padStart(7, '0')}`;
    const email = `${key}@free-preview-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', ?)`
    ).run(id, `role-${role}`, name, phone, email, `9000${seq}/10/1`, accountStatus);

    const token = generateSessionToken();
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-test', 'test-agent', '127.0.0.1', 'allowed', ?)`
    ).run(uid(), id, sha256(token), futureIso);

    users[key] = { id, token };
    return id;
  };

  const devId = mkUser('dev', 'developer', 'Dev User');
  const expiredSubId = mkUser('expiredSub', 'member', 'Expired Sub Member');
  const expiredTrialId = mkUser('expiredTrial', 'member', 'Expired Trial Member');
  const activeTrialId = mkUser('activeTrial', 'member', 'Active Trial Member');
  const activePaidId = mkUser('activePaid', 'member', 'Active Paid Member');
  mkUser('suspendedMember', 'member', 'Suspended Member', 'suspended');
  mkUser('deletedMember', 'member', 'Deleted Member', 'deleted');

  db.prepare(
    `INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date)
     VALUES (?, ?, 'plan-standard', 'expired', ?, ?)`
  ).run(uid(), expiredSubId, pastIso, pastIso);

  db.prepare(
    `INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date)
     VALUES (?, ?, 'plan-standard', 'active', ?, ?)`
  ).run(uid(), activePaidId, pastIso, futureIso);

  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, ?, 'expired', ?, ?)`
  ).run(uid(), expiredTrialId, trialTier.id, pastIso, pastIso);

  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, ?, 'trialing', ?, ?)`
  ).run(uid(), activeTrialId, trialTier.id, pastIso, futureIso);

  // Create placeholder category & courses
  const cat = db.prepare(`SELECT id FROM lesson_categories LIMIT 1`).get() as { id: string } | undefined;
  if (cat) {
    ids.categoryId = cat.id;
  } else {
    ids.categoryId = uid();
    db.prepare(`INSERT INTO lesson_categories (id, slug, name, description, sort_order) VALUES (?, 'test-cat', 'Placeholder Cat', 'Test', 1)`).run(
      ids.categoryId
    );
  }

  // Course 1: Published Beginner course with 1 Free Preview + 1 Paid + 1 Draft Free Preview
  ids.beginnerCourseId = uid();
  ids.beginnerModuleId = uid();
  ids.freeLesson1Id = uid();
  ids.paidLesson2Id = uid();
  ids.draftFreeLessonId = uid();

  db.prepare(
    `INSERT INTO courses (id, category_id, slug, title, description, level, estimated_duration_minutes, allowed_plan_slugs, status, sort_order, created_by)
     VALUES (?, ?, 'placeholder-beginner-free', 'Placeholder Beginner Course', 'Placeholder course description.', 'Beginner', 30, '["standard","premium"]', 'published', 1, ?)`
  ).run(ids.beginnerCourseId, ids.categoryId, devId);

  db.prepare(
    `INSERT INTO course_modules (id, course_id, title, description, sort_order)
     VALUES (?, ?, 'Placeholder Module 1', 'Module desc', 1)`
  ).run(ids.beginnerModuleId, ids.beginnerCourseId);

  // Prepare private local media files for both free & paid lessons
  fs.mkdirSync(path.join(LESSONS_MEDIA_ROOT, 'image'), { recursive: true });
  const freeImgKey = 'image/free-preview-placeholder.png';
  const paidImgKey = 'image/paid-lesson-placeholder.png';
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  fs.writeFileSync(path.join(LESSONS_MEDIA_ROOT, freeImgKey), pngHeader);
  fs.writeFileSync(path.join(LESSONS_MEDIA_ROOT, paidImgKey), pngHeader);

  ids.freeMediaAssetId = uid();
  ids.paidMediaAssetId = uid();

  const freeBlocks = JSON.stringify([
    { id: 'b1', type: 'rich_text', title: 'Intro', body: 'Placeholder free preview body.' },
    { id: 'b2', type: 'image', title: 'Chart', assetId: ids.freeMediaAssetId },
  ]);
  const paidBlocks = JSON.stringify([
    { id: 'b3', type: 'rich_text', title: 'Paid Section', body: 'Placeholder paid lesson body.' },
    { id: 'b4', type: 'image', title: 'Paid Chart', assetId: ids.paidMediaAssetId },
  ]);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order, created_by)
     VALUES (?, ?, ?, 'free-lesson-1', 'Placeholder Free Lesson', 'Free preview summary', 10, ?, 1, 1, 'published', 1, ?)`
  ).run(ids.freeLesson1Id, ids.beginnerCourseId, ids.beginnerModuleId, freeBlocks, devId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order, created_by)
     VALUES (?, ?, ?, 'paid-lesson-2', 'Placeholder Paid Lesson', 'Paid summary', 15, ?, 0, 1, 'published', 2, ?)`
  ).run(ids.paidLesson2Id, ids.beginnerCourseId, ids.beginnerModuleId, paidBlocks, devId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order, created_by)
     VALUES (?, ?, ?, 'draft-free-lesson', 'Placeholder Draft Free Lesson', 'Draft summary', 10, ?, 1, 0, 'draft', 3, ?)`
  ).run(ids.draftFreeLessonId, ids.beginnerCourseId, ids.beginnerModuleId, freeBlocks, devId);

  db.prepare(
    `INSERT INTO lesson_media_assets (id, course_id, lesson_id, media_type, provider, storage_key, external_uid, original_filename, mime_type, size_bytes, uploaded_by)
     VALUES (?, ?, ?, 'image', 'local_private', ?, NULL, 'free-preview.png', 'image/png', ?, ?)`
  ).run(ids.freeMediaAssetId, ids.beginnerCourseId, ids.freeLesson1Id, freeImgKey, pngHeader.length, devId);

  db.prepare(
    `INSERT INTO lesson_media_assets (id, course_id, lesson_id, media_type, provider, storage_key, external_uid, original_filename, mime_type, size_bytes, uploaded_by)
     VALUES (?, ?, ?, 'image', 'local_private', ?, NULL, 'paid-only.png', 'image/png', ?, ?)`
  ).run(ids.paidMediaAssetId, ids.beginnerCourseId, ids.paidLesson2Id, paidImgKey, pngHeader.length, devId);

  // Quizzes for free and paid lessons
  ids.freeQuizId = uid();
  ids.paidQuizId = uid();
  db.prepare(`INSERT INTO quizzes (id, lesson_id, title, pass_mark_percent) VALUES (?, ?, 'Free Preview Quiz', 50)`).run(
    ids.freeQuizId,
    ids.freeLesson1Id
  );
  db.prepare(
    `INSERT INTO quiz_questions (id, quiz_id, question_type, prompt, options, correct_answers, explanation, sort_order)
     VALUES (?, ?, 'multiple_choice', 'Pick A', '["A","B"]', '["A"]', 'A is correct', 1)`
  ).run(uid(), ids.freeQuizId);

  db.prepare(`INSERT INTO quizzes (id, lesson_id, title, pass_mark_percent) VALUES (?, ?, 'Paid Quiz', 50)`).run(
    ids.paidQuizId,
    ids.paidLesson2Id
  );
  db.prepare(
    `INSERT INTO quiz_questions (id, quiz_id, question_type, prompt, options, correct_answers, explanation, sort_order)
     VALUES (?, ?, 'multiple_choice', 'Pick B', '["A","B"]', '["B"]', 'B is correct', 1)`
  ).run(uid(), ids.paidQuizId);

  // Course 2: First lesson is NOT is_free_preview (tests active trial vs expired on isFirstLessonOfCourse)
  ids.trialCourseId = uid();
  ids.trialModuleId = uid();
  ids.trialFirstLessonId = uid();
  ids.trialSecondLessonId = uid();

  db.prepare(
    `INSERT INTO courses (id, category_id, slug, title, description, level, estimated_duration_minutes, allowed_plan_slugs, status, sort_order, created_by)
     VALUES (?, ?, 'placeholder-paid-track', 'Placeholder Paid Track', 'Paid track description.', 'Intermediate', 40, '["standard","premium"]', 'published', 2, ?)`
  ).run(ids.trialCourseId, ids.categoryId, devId);
  db.prepare(`INSERT INTO course_modules (id, course_id, title, sort_order) VALUES (?, ?, 'Paid Module', 1)`).run(
    ids.trialModuleId,
    ids.trialCourseId
  );
  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, status, sort_order, created_by)
     VALUES (?, ?, ?, 'paid-first-lesson', 'Paid First Lesson', 'First paid summary', 10, '[{"id":"x1","type":"rich_text","body":"Paid 1"}]', 0, 'published', 1, ?)`
  ).run(ids.trialFirstLessonId, ids.trialCourseId, ids.trialModuleId, devId);
  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, status, sort_order, created_by)
     VALUES (?, ?, ?, 'paid-second-lesson', 'Paid Second Lesson', 'Second paid summary', 10, '[{"id":"x2","type":"rich_text","body":"Paid 2"}]', 0, 'published', 2, ?)`
  ).run(ids.trialSecondLessonId, ids.trialCourseId, ids.trialModuleId, devId);

  // Course 3: Draft course with a published free preview lesson
  ids.draftCourseId = uid();
  ids.draftCourseModuleId = uid();
  ids.draftCourseFreeLessonId = uid();
  db.prepare(
    `INSERT INTO courses (id, category_id, slug, title, description, level, estimated_duration_minutes, allowed_plan_slugs, status, sort_order, created_by)
     VALUES (?, ?, 'placeholder-draft-course', 'Placeholder Draft Course', 'Unpublished draft course.', 'Beginner', 20, '["standard"]', 'draft', 3, ?)`
  ).run(ids.draftCourseId, ids.categoryId, devId);
  db.prepare(`INSERT INTO course_modules (id, course_id, title, sort_order) VALUES (?, ?, 'Draft Mod', 1)`).run(
    ids.draftCourseModuleId,
    ids.draftCourseId
  );
  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, status, sort_order, created_by)
     VALUES (?, ?, ?, 'draft-course-free-lesson', 'Lesson in Draft Course', 'Summary', 10, '[{"id":"x3","type":"rich_text","body":"Hidden"}]', 1, 'published', 1, ?)`
  ).run(ids.draftCourseFreeLessonId, ids.draftCourseId, ids.draftCourseModuleId, devId);

  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', createFoundationRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(userKey: string | null, method: string, p: string, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (userKey) headers.authorization = `Bearer ${users[userKey].token}`;
  const r = await fetch(base + p, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, text: await r.text() };
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

test('resolveUserLearningEntitlement sets accountInactive true ONLY for inactive/suspended/deleted/missing accounts', () => {
  const expSubEnt = resolveUserLearningEntitlementFn(users.expiredSub.id, 'member', []);
  assert.equal(expSubEnt.isExpiredOrBlocked, true);
  assert.equal(expSubEnt.accountInactive, false);

  const expTrialEnt = resolveUserLearningEntitlementFn(users.expiredTrial.id, 'member', []);
  assert.equal(expTrialEnt.isExpiredOrBlocked, true);
  assert.equal(expTrialEnt.accountInactive, false);

  const actTrialEnt = resolveUserLearningEntitlementFn(users.activeTrial.id, 'member', []);
  assert.equal(actTrialEnt.isExpiredOrBlocked, false);
  assert.equal(actTrialEnt.accountInactive, false);

  const actPaidEnt = resolveUserLearningEntitlementFn(users.activePaid.id, 'member', []);
  assert.equal(actPaidEnt.isExpiredOrBlocked, false);
  assert.equal(actPaidEnt.accountInactive, false);

  const suspEnt = resolveUserLearningEntitlementFn(users.suspendedMember.id, 'member', []);
  assert.equal(suspEnt.isExpiredOrBlocked, true);
  assert.equal(suspEnt.accountInactive, true);

  const delEnt = resolveUserLearningEntitlementFn(users.deletedMember.id, 'member', []);
  assert.equal(delEnt.isExpiredOrBlocked, true);
  assert.equal(delEnt.accountInactive, true);

  const missingEnt = resolveUserLearningEntitlementFn('non-existent-user', 'member', []);
  assert.equal(missingEnt.isExpiredOrBlocked, true);
  assert.equal(missingEnt.accountInactive, true);
});

test('Expired subscription and expired trial members can access Free Preview lessons end-to-end, while paid lessons stay locked', async () => {
  for (const userKey of ['expiredSub', 'expiredTrial'] as const) {
    // 1. Catalogue listing marks course with free preview as hasPreviewAccess: true, and paid-only track as false
    const catRes = await call(userKey, 'GET', '/lessons/catalogue');
    assert.equal(catRes.status, 200);
    const catBody = parseJson(catRes.text);
    assert.equal(catBody.entitlement.isExpiredOrBlocked, true);
    assert.equal(catBody.entitlement.accountInactive, false);

    const beginnerCard = catBody.courses.find((c: any) => c.id === ids.beginnerCourseId);
    const paidTrackCard = catBody.courses.find((c: any) => c.id === ids.trialCourseId);
    assert.equal(beginnerCard.hasPreviewAccess, true);
    assert.equal(beginnerCard.hasFullAccess, false);
    assert.equal(paidTrackCard.hasPreviewAccess, false);

    // 2. Course syllabus marks free preview open and paid lesson locked with the exact expired lock message
    const courseRes = await call(userKey, 'GET', `/lessons/courses/${ids.beginnerCourseId}`);
    assert.equal(courseRes.status, 200);
    const lessonsList = parseJson(courseRes.text).modules[0].lessons;
    const freeRow = lessonsList.find((l: any) => l.id === ids.freeLesson1Id);
    const paidRow = lessonsList.find((l: any) => l.id === ids.paidLesson2Id);
    assert.equal(freeRow.hasAccess, true);
    assert.equal(freeRow.lockReason, null);
    assert.equal(paidRow.hasAccess, false);
    assert.equal(paidRow.lockReason, EXPIRED_LOCK_MSG);

    // First lesson of a paid-only track (NOT is_free_preview) stays locked for expired members
    const paidTrackRes = await call(userKey, 'GET', `/lessons/courses/${ids.trialCourseId}`);
    assert.equal(paidTrackRes.status, 200);
    const paidFirst = parseJson(paidTrackRes.text).modules[0].lessons[0];
    assert.equal(paidFirst.hasAccess, false);
    assert.equal(paidFirst.lockReason, EXPIRED_LOCK_MSG);

    // 3. Opening Free Preview lesson player succeeds & issues signed media URL
    const playFree = await call(userKey, 'GET', `/lessons/play/${ids.freeLesson1Id}`);
    assert.equal(playFree.status, 200);
    const freePayload = parseJson(playFree.text);
    const imgBlock = freePayload.lesson.blocks.find((b: any) => b.type === 'image');
    assert.ok(imgBlock?.signedUrl?.startsWith('/api/lessons/media/stream/'));

    // Signed media stream on Free Preview lesson succeeds
    const token = imgBlock.signedUrl.replace('/api/lessons/media/stream/', '');
    const mediaFree = await call(userKey, 'GET', `/lessons/media/stream/${token}`);
    assert.equal(mediaFree.status, 200);

    // 4. Progress, bookmark, note, quiz, AI Tutor succeed on Free Preview lesson
    const progFree = await call(userKey, 'POST', `/lessons/${ids.freeLesson1Id}/progress`, {
      isCompleted: true,
      lastPositionSeconds: 45,
    });
    assert.equal(progFree.status, 200);
    assert.equal(parseJson(progFree.text).isCompleted, true);

    const bmFree = await call(userKey, 'POST', `/lessons/${ids.freeLesson1Id}/bookmark`);
    assert.equal(bmFree.status, 200);
    assert.equal(typeof parseJson(bmFree.text).isBookmarked, 'boolean');

    const noteFree = await call(userKey, 'PUT', `/lessons/${ids.freeLesson1Id}/note`, {
      content: 'Placeholder study note from expired member.',
    });
    assert.equal(noteFree.status, 200);

    const quizFree = await call(userKey, 'POST', `/lessons/quizzes/${ids.freeQuizId}/submit`, {
      answers: {},
    });
    assert.equal(quizFree.status, 200);
    assert.equal(parseJson(quizFree.text).totalQuestions, 1);

    const tutorStatusFree = await call(userKey, 'GET', `/lessons/${ids.freeLesson1Id}/tutor/status`);
    assert.equal(tutorStatusFree.status, 200);

    const tutorQuizFree = await call(userKey, 'POST', `/lessons/${ids.freeLesson1Id}/tutor/quiz/next`);
    assert.notEqual(tutorQuizFree.status, 403);

    // 5. Paid lesson remains locked across play, progress, bookmark, note, quiz, AI Tutor, and media stream
    const playPaid = await call(userKey, 'GET', `/lessons/play/${ids.paidLesson2Id}`);
    assert.equal(playPaid.status, 403);
    assert.equal(parseJson(playPaid.text).error, EXPIRED_LOCK_MSG);

    const progPaid = await call(userKey, 'POST', `/lessons/${ids.paidLesson2Id}/progress`, { isCompleted: true });
    assert.equal(progPaid.status, 403);

    const bmPaid = await call(userKey, 'POST', `/lessons/${ids.paidLesson2Id}/bookmark`);
    assert.equal(bmPaid.status, 403);

    const notePaid = await call(userKey, 'PUT', `/lessons/${ids.paidLesson2Id}/note`, { content: 'Blocked note' });
    assert.equal(notePaid.status, 403);

    const quizPaid = await call(userKey, 'POST', `/lessons/quizzes/${ids.paidQuizId}/submit`, { answers: {} });
    assert.equal(quizPaid.status, 403);

    const tutorPaid = await call(userKey, 'GET', `/lessons/${ids.paidLesson2Id}/tutor/status`);
    assert.equal(tutorPaid.status, 403);

    const tutorQuizPaid = await call(userKey, 'POST', `/lessons/${ids.paidLesson2Id}/tutor/quiz/next`);
    assert.equal(tutorQuizPaid.status, 403);

    const paidMediaToken = signMediaAccessTokenFn({
      assetId: ids.paidMediaAssetId,
      userId: users[userKey].id,
      ttlSeconds: 180,
    }).token;
    const mediaPaid = await call(null, 'GET', `/lessons/media/stream/${paidMediaToken}`);
    assert.equal(mediaPaid.status, 403);
  }
});

test('Suspended, deleted, and missing accounts stay locked out even on Free Preview lessons', async () => {
  for (const userKey of ['suspendedMember', 'deletedMember'] as const) {
    const access = checkLessonAccessFn({
      userId: users[userKey].id,
      roleSlug: 'member',
      permissions: [],
      courseAllowedPlanSlugs: ['standard', 'premium'],
      lessonIsFreePreview: true,
      isFirstLessonOfCourse: true,
      courseStatus: 'published',
      lessonStatus: 'published',
      isDeleted: false,
    });
    assert.equal(access.allowed, false);

    const tutorSource = loadLessonForTutorAccessCheckFn({
      lessonId: ids.freeLesson1Id,
      userId: users[userKey].id,
      roleSlug: 'member',
      permissions: [],
    });
    assert.equal(tutorSource?.allowed, false);

    // Even if a member already received a 180s media token before suspension, streaming is blocked
    const token = signMediaAccessTokenFn({
      assetId: ids.freeMediaAssetId,
      userId: users[userKey].id,
      ttlSeconds: 180,
    }).token;
    const streamRes = await call(null, 'GET', `/lessons/media/stream/${token}`);
    assert.equal(streamRes.status, 403);

    // HTTP session middleware also rejects non-active user accounts
    const playRes = await call(userKey, 'GET', `/lessons/play/${ids.freeLesson1Id}`);
    assert.ok(playRes.status === 401 || playRes.status === 403);
  }
});

test('Draft lessons and draft courses remain locked for expired and active members even when is_free_preview is true', async () => {
  for (const userKey of ['expiredSub', 'activePaid'] as const) {
    const draftLessonPlay = await call(userKey, 'GET', `/lessons/play/${ids.draftFreeLessonId}`);
    assert.equal(draftLessonPlay.status, 403);

    const draftCourseLessonPlay = await call(userKey, 'GET', `/lessons/play/${ids.draftCourseFreeLessonId}`);
    assert.equal(draftCourseLessonPlay.status, 403);
  }

  // Developer still accesses drafts
  const devDraftPlay = await call('dev', 'GET', `/lessons/play/${ids.draftFreeLessonId}`);
  assert.equal(devDraftPlay.status, 200);
});

test('Active free_trial first-lesson rule, active paid access, and subscriptions OFF mode keep exact existing behavior', async () => {
  // Active Free Trial gets first lesson of paid track even without is_free_preview, but not the second paid lesson
  const trialFirst = await call('activeTrial', 'GET', `/lessons/play/${ids.trialFirstLessonId}`);
  assert.equal(trialFirst.status, 200);
  const trialSecond = await call('activeTrial', 'GET', `/lessons/play/${ids.trialSecondLessonId}`);
  assert.equal(trialSecond.status, 403);
  assert.equal(
    parseJson(trialSecond.text).error,
    'Upgrade to Standard or Premium to unlock this lesson and full course materials.'
  );

  // Active Standard member gets full access to published lessons
  const paidPlay = await call('activePaid', 'GET', `/lessons/play/${ids.paidLesson2Id}`);
  assert.equal(paidPlay.status, 200);

  // When Subscriptions switch is OFF, active expired members get full published access, while suspended stays locked
  setSubscriptionsEnforcedFn({ enforced: false, actorUserId: users.dev.id });
  try {
    const openPaidPlay = await call('expiredSub', 'GET', `/lessons/play/${ids.paidLesson2Id}`);
    assert.equal(openPaidPlay.status, 200);

    const suspStillLocked = checkLessonAccessFn({
      userId: users.suspendedMember.id,
      roleSlug: 'member',
      permissions: [],
      courseAllowedPlanSlugs: ['standard'],
      lessonIsFreePreview: true,
      isFirstLessonOfCourse: true,
      courseStatus: 'published',
      lessonStatus: 'published',
      isDeleted: false,
    });
    assert.equal(suspStillLocked.allowed, false);
  } finally {
    setSubscriptionsEnforcedFn({ enforced: true, actorUserId: users.dev.id });
  }
});
