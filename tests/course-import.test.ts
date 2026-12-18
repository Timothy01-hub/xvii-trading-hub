// Developer-only course package importer tests.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import {
  applyCourseImport,
  validatePackage,
  MAX_PACKAGE_BYTES,
} from '../server/lessons/import.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-course-import-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;
let uidRef: () => string;

const users: Record<string, { id: string; token: string }> = {};

function makeFakeCandles(count: number) {
  const out = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const o = Number(price.toFixed(2));
    const c = Number((o + (i % 2 === 0 ? 1.2 : -0.6)).toFixed(2));
    const h = Number((Math.max(o, c) + 0.5).toFixed(2));
    const l = Number((Math.min(o, c) - 0.5).toFixed(2));
    out.push({ o, h, l, c });
    price = c;
  }
  return out;
}

function makeValidPackage(overrides?: Partial<any>) {
  const basePkg = {
    format: 'xvii-course-import',
    version: 1,
    course: {
      key: 'placeholder-course-alpha',
      title: 'Placeholder Course Alpha',
      description: 'Placeholder description for automated importer test.',
      level: 'Beginner',
      categorySlug: 'forex-trading',
      estimatedDurationMinutes: 40,
      tags: ['placeholder', 'alpha'],
      language: 'English',
      freeForEveryone: false,
      ...(overrides?.course || {}),
    },
    modules: overrides?.modules || [
      {
        key: 'placeholder-mod-1',
        title: 'Placeholder Module One',
        description: 'Module one placeholder description.',
        lessons: [
          {
            key: 'placeholder-les-1',
            title: 'Placeholder Lesson One',
            summary: 'Summary for placeholder lesson one.',
            estimatedMinutes: 12,
            isFreePreview: true,
            blocks: [
              {
                type: 'rich_text',
                title: 'Opening Notes',
                body: '## Section One\n\nPlaceholder paragraph with **bold** words.\n- Bullet A\n- Bullet B',
              },
              {
                type: 'callout',
                variant: 'tip',
                title: 'Study Tip',
                body: 'Always verify placeholder chart highs and lows before entering.',
              },
              {
                type: 'candle_chart',
                title: 'Sample Candle Progression',
                caption: 'Fake candles for testing',
                description: 'A placeholder sequence of candles moving gradually upward for test verification.',
                chart: {
                  candles: makeFakeCandles(8),
                  annotations: [
                    { id: 'lbl-1', type: 'label', candle: 2, text: 'Swing low', position: 'below' },
                    { id: 'hl-1', type: 'highlight', from: 1, to: 3 },
                  ],
                  steps: [
                    { text: 'Step 1 shows first three candles and label.', revealCandles: 3, show: ['lbl-1'] },
                    { text: 'Step 2 shows all eight candles and zone.', revealCandles: 8, show: ['lbl-1', 'hl-1'] },
                  ],
                  challenge: {
                    prompt: 'Tap candle index 2 in this placeholder test.',
                    correctCandles: [2],
                  },
                },
              },
              {
                type: 'external_link',
                title: 'Reference Glossary',
                url: 'https://example.invalid/placeholder-glossary',
                description: 'External placeholder link over HTTPS.',
              },
            ],
            aiNotes: {
              objectives: 'Understand placeholder chart flow.',
              teachingNotes: 'SECRET_IMPORTED_TUTOR_NOTE_DO_NOT_AUDIT_OR_LEAK',
              keyTerms: 'Placeholder Alpha, Placeholder Beta',
              commonMistakes: 'Forgetting risk limits in placeholder exercises.',
            },
          },
          {
            key: 'placeholder-les-2',
            title: 'Placeholder Lesson Two',
            summary: 'Second placeholder lesson summary.',
            estimatedMinutes: 8,
            isFreePreview: false,
            blocks: [
              {
                type: 'rich_text',
                body: 'Simple placeholder lesson two content.',
              },
            ],
          },
        ],
      },
    ],
  };
  return basePkg;
}

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  dbRef = db;
  uidRef = uid;
  initDatabase();

  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
  const permMap = new Map(permRows.map((p) => [p.code, p.id]));

  let seq = 700;
  const mk = (key: string, role: string, perms: string[], name: string) => {
    seq += 1;
    const id = uid();
    const phone = `+26097${String(seq).padStart(7, '0')}`;
    const email = `${key}@import-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', 'active')`
    ).run(id, `role-${role}`, name, phone, email, `7000${seq}/10/1`);

    for (const code of perms) {
      const permId = permMap.get(code);
      if (permId) {
        db.prepare(
          `INSERT INTO user_permission_overrides (id, user_id, permission_id, granted, assigned_by)
           VALUES (?, ?, ?, 1, ?)`
        ).run(uid(), id, permId, id);
      }
    }

    const token = generateSessionToken();
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-test', 'test-agent', '127.0.0.1', 'allowed', ?)`
    ).run(uid(), id, sha256(token), new Date(Date.now() + 86_400_000).toISOString());

    users[key] = { id, token };
    return id;
  };

  mk('dev', 'developer', [], 'Primary Developer');
  mk('adminWithPerms', 'admin', ['lessons.create', 'lessons.edit', 'lessons.publish', 'lessons.delete'], 'Course Admin');
  mk('staffWithCreate', 'staff', ['lessons.create'], 'Curriculum Staff');
  mk('member', 'member', [], 'Regular Member');

  const app = express();
  app.use(express.json({ limit: '18mb' }));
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

async function call(userKey: string | null, method: string, p: string, body?: unknown, extraHeaders?: Record<string, string>) {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(extraHeaders || {}) };
  if (userKey) headers.authorization = `Bearer ${users[userKey].token}`;
  const r = await fetch(base + p, {
    method,
    headers,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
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

test('validatePackage accepts valid package, strips HTML, and fills missing block ids', () => {
  const raw = makeValidPackage({
    course: {
      title: '<b>Placeholder Course</b>',
      description: '<script>alert(1)</script>Clean overview',
    },
  });
  const res = validatePackage(raw);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.package.course.title, 'Placeholder Course');
    assert.equal(res.package.course.description, 'alert(1)Clean overview');
    for (const blk of res.package.modules[0].lessons[0].blocks) {
      assert.equal(typeof blk.id, 'string');
      assert.ok((blk.id as string).length > 0);
    }
  }
});

test('validatePackage rejects invalid format/version, size, module/lesson caps, bad keys, disallowed blocks, bad chart paths, and bad URLs', () => {
  const badFormat = validatePackage({ ...makeValidPackage(), format: 'wrong', version: 2 });
  assert.equal(badFormat.ok, false);
  if (!badFormat.ok) {
    assert.ok(badFormat.errors.some((e) => e.startsWith('format:')));
    assert.ok(badFormat.errors.some((e) => e.startsWith('version:')));
  }

  const overSize = 'x'.repeat(MAX_PACKAGE_BYTES + 10);
  const tooBig = validatePackage(overSize);
  assert.equal(tooBig.ok, false);

  const thirteenMods = Array.from({ length: 13 }, (_, i) => ({
    key: `mod-${i + 1}`,
    title: `Module ${i + 1}`,
    lessons: [{ key: `les-${i + 1}`, title: `Lesson ${i + 1}`, blocks: [] }],
  }));
  const tooManyMods = validatePackage(makeValidPackage({ modules: thirteenMods }));
  assert.equal(tooManyMods.ok, false);
  if (!tooManyMods.ok) {
    assert.ok(tooManyMods.errors.some((e) => e.includes('12 modules')));
  }

  const sixtyOneLessons = [
    {
      key: 'mod-big',
      title: 'Big Module',
      lessons: Array.from({ length: 61 }, (_, i) => ({
        key: `les-big-${i + 1}`,
        title: `Lesson ${i + 1}`,
        blocks: [],
      })),
    },
  ];
  const tooManyLessons = validatePackage(makeValidPackage({ modules: sixtyOneLessons }));
  assert.equal(tooManyLessons.ok, false);
  if (!tooManyLessons.ok) {
    assert.ok(tooManyLessons.errors.some((e) => e.includes('60 lessons')));
  }

  const badKeysAndLevel = validatePackage(
    makeValidPackage({
      course: { key: 'bad key!', level: 'Expert' },
      modules: [
        {
          key: 'dup-key',
          title: 'Mod A',
          lessons: [{ key: 'dup-key', title: 'Lesson A', blocks: [] }],
        },
      ],
    })
  );
  assert.equal(badKeysAndLevel.ok, false);
  if (!badKeysAndLevel.ok) {
    assert.ok(badKeysAndLevel.errors.some((e) => e.includes('course.key')));
    assert.ok(badKeysAndLevel.errors.some((e) => e.includes('course.level')));
    assert.ok(badKeysAndLevel.errors.some((e) => e.includes('Duplicate key')));
  }

  const badBlocks = validatePackage(
    makeValidPackage({
      modules: [
        {
          key: 'mod-bad-blocks',
          title: 'Bad Blocks',
          lessons: [
            {
              key: 'les-bad-blocks',
              title: 'Bad Lesson',
              blocks: [
                { type: 'image', url: 'https://example.invalid/pic.png' },
                { type: 'video', url: 'https://example.invalid/vid.mp4' },
                { type: 'pdf', url: 'https://example.invalid/doc.pdf' },
                { type: 'quiz', quizId: 'q1' },
                {
                  type: 'candle_chart',
                  description: 'Valid chart description exceeding twenty chars.',
                  chart: { candles: [{ o: 10, h: 9, l: 8, c: 9.5 }, { o: 10, h: 11, l: 9, c: 10.5 }, { o: 10, h: 11, l: 9, c: 10 }] },
                },
                {
                  type: 'external_link',
                  title: 'Insecure Link',
                  url: 'http://example.invalid/insecure',
                },
              ],
              aiNotes: {
                objectives: 'o'.repeat(2001),
                teachingNotes: 't'.repeat(20001),
                keyTerms: 'k'.repeat(4001),
                commonMistakes: 'm'.repeat(4001),
              },
            },
          ],
        },
      ],
    })
  );
  assert.equal(badBlocks.ok, false);
  if (!badBlocks.ok) {
    assert.ok(badBlocks.errors.some((e) => e.includes('blocks[0]') && e.includes('not allowed')));
    assert.ok(badBlocks.errors.some((e) => e.includes('blocks[1]') && e.includes('not allowed')));
    assert.ok(badBlocks.errors.some((e) => e.includes('blocks[2]') && e.includes('not allowed')));
    assert.ok(badBlocks.errors.some((e) => e.includes('blocks[3]') && e.includes('not allowed')));
    assert.ok(badBlocks.errors.some((e) => e.startsWith('modules[0].lessons[0].blocks[4]:')));
    assert.ok(badBlocks.errors.some((e) => e.includes('blocks[5].url') && e.includes('https://')));
    assert.ok(badBlocks.errors.some((e) => e.includes('aiNotes.objectives')));
    assert.ok(badBlocks.errors.some((e) => e.includes('aiNotes.teachingNotes')));
    assert.ok(badBlocks.errors.some((e) => e.includes('aiNotes.keyTerms')));
    assert.ok(badBlocks.errors.some((e) => e.includes('aiNotes.commonMistakes')));
  }
});

test('permissions & payload size guard enforce Developer-only access and 413 >2 MB limit', async () => {
  const pkg = makeValidPackage();

  assert.equal((await call(null, 'POST', '/lessons/admin/import/preview', { package: pkg })).status, 401);
  assert.equal((await call(null, 'POST', '/lessons/admin/import/apply', { package: pkg })).status, 401);

  for (const key of ['member', 'staffWithCreate', 'adminWithPerms']) {
    const pRes = await call(key, 'POST', '/lessons/admin/import/preview', { package: pkg });
    assert.equal(pRes.status, 403, `${key} must receive 403 on preview`);

    const aRes = await call(key, 'POST', '/lessons/admin/import/apply', { package: pkg });
    assert.equal(aRes.status, 403, `${key} must receive 403 on apply`);
  }

  const giantBody = JSON.stringify({
    package: {
      ...pkg,
      modules: [
        {
          key: 'big-mod',
          title: 'Big Mod',
          lessons: [
            {
              key: 'big-les',
              title: 'Big Lesson',
              blocks: [
                {
                  type: 'rich_text',
                  body: 'a'.repeat(MAX_PACKAGE_BYTES + 5000),
                },
              ],
            },
          ],
        },
      ],
    },
  });

  const p413 = await call('dev', 'POST', '/lessons/admin/import/preview', giantBody);
  assert.equal(p413.status, 413);

  const a413 = await call('dev', 'POST', '/lessons/admin/import/apply', giantBody);
  assert.equal(a413.status, 413);
});

test('unknown categorySlug returns helpful available slugs and writes zero rows', async () => {
  const badCatPkg = makeValidPackage({
    course: { key: 'unknown-cat-course', categorySlug: 'no-such-category' },
  });

  const beforeCourses = (dbRef.prepare(`SELECT COUNT(*) as c FROM courses`).get() as { c: number }).c;

  const previewRes = await call('dev', 'POST', '/lessons/admin/import/preview', { package: badCatPkg });
  assert.equal(previewRes.status, 200);
  const pJson = parseJson(previewRes.text);
  assert.equal(pJson.ok, false);
  assert.ok(pJson.errors.some((e: string) => e.includes('Unknown category')));
  assert.ok(Array.isArray(pJson.categories) && pJson.categories.includes('forex-trading'));

  const applyRes = await call('dev', 'POST', '/lessons/admin/import/apply', { package: badCatPkg });
  assert.equal(applyRes.status, 400);
  const aJson = parseJson(applyRes.text);
  assert.equal(aJson.ok, false);
  assert.ok(Array.isArray(aJson.categories) && aJson.categories.includes('forex-trading'));

  const afterCourses = (dbRef.prepare(`SELECT COUNT(*) as c FROM courses`).get() as { c: number }).c;
  assert.equal(afterCourses, beforeCourses);
});

test('preview writes nothing; first apply creates draft course/modules/lessons/versions/aiNotes with audit counts only', async () => {
  const pkg = makeValidPackage();

  const beforeCourses = (dbRef.prepare(`SELECT COUNT(*) as c FROM courses`).get() as { c: number }).c;
  const previewRes = await call('dev', 'POST', '/lessons/admin/import/preview', { package: pkg, mode: 'create_only' });
  assert.equal(previewRes.status, 200);
  const pJson = parseJson(previewRes.text);
  assert.equal(pJson.ok, true);
  assert.equal(pJson.summary.modules, 1);
  assert.equal(pJson.summary.lessons, 2);
  assert.equal(pJson.summary.charts, 1);
  assert.equal(pJson.summary.callouts, 1);
  assert.equal(pJson.summary.richTextBlocks, 2);
  assert.equal(pJson.summary.aiNotes, 1);
  assert.equal(pJson.summary.newItems, 4); // 1 course + 1 mod + 2 lessons

  const afterPreviewCourses = (dbRef.prepare(`SELECT COUNT(*) as c FROM courses`).get() as { c: number }).c;
  assert.equal(afterPreviewCourses, beforeCourses);

  const idemKey = `imp-idem-${Date.now()}`;
  const applyRes = await call(
    'dev',
    'POST',
    '/lessons/admin/import/apply',
    { package: pkg, mode: 'create_only' },
    { 'X-Idempotency-Key': idemKey }
  );
  assert.equal(applyRes.status, 200);
  const aJson = parseJson(applyRes.text);
  assert.equal(aJson.ok, true);
  assert.ok(aJson.courseId);

  // Verify idempotent retry succeeds cleanly without hitting 10s rate limit
  const retryRes = await call(
    'dev',
    'POST',
    '/lessons/admin/import/apply',
    { package: pkg, mode: 'create_only' },
    { 'X-Idempotency-Key': idemKey }
  );
  assert.equal(retryRes.status, 200);
  assert.equal(parseJson(retryRes.text).courseId, aJson.courseId);

  // Verify rapid second distinct apply is rate-limited (429)
  const rateLimited = await call(
    'dev',
    'POST',
    '/lessons/admin/import/apply',
    { package: pkg, mode: 'create_only' },
    { 'X-Idempotency-Key': `imp-idem-rapid-${Date.now()}` }
  );
  assert.equal(rateLimited.status, 429);

  // Verify DB state: drafts only, version 1, sort order, aiNotes saved privately
  const courseRow = dbRef.prepare(`SELECT * FROM courses WHERE id = ?`).get(aJson.courseId) as any;
  assert.equal(courseRow.status, 'draft');
  assert.equal(JSON.parse(courseRow.custom_fields).importKey, 'placeholder-course-alpha');

  const lessons = dbRef
    .prepare(`SELECT * FROM lessons WHERE course_id = ? ORDER BY sort_order ASC`)
    .all(aJson.courseId) as Array<any>;
  assert.equal(lessons.length, 2);
  assert.equal(lessons[0].status, 'draft');
  assert.equal(lessons[0].sort_order, 1);
  assert.equal(lessons[0].current_version, 1);
  assert.equal(lessons[1].status, 'draft');
  assert.equal(lessons[1].sort_order, 2);
  assert.equal(lessons[1].current_version, 1);

  const v1 = dbRef.prepare(`SELECT * FROM lesson_versions WHERE lesson_id = ?`).all(lessons[0].id) as Array<any>;
  assert.equal(v1.length, 1);
  assert.equal(v1[0].version_number, 1);

  const aiNoteRow = dbRef.prepare(`SELECT * FROM lesson_ai_notes WHERE lesson_id = ?`).get(lessons[0].id) as any;
  assert.equal(aiNoteRow.teaching_notes, 'SECRET_IMPORTED_TUTOR_NOTE_DO_NOT_AUDIT_OR_LEAK');

  // Verify audit log contains counts only and never lesson/aiNotes text
  const audit = dbRef
    .prepare(
      `SELECT new_state, reason FROM role_permission_audit_log
       WHERE action = 'course_imported' ORDER BY created_at DESC LIMIT 1`
    )
    .get() as { new_state: string; reason: string };
  assert.ok(audit);
  const parsedAudit = JSON.parse(audit.new_state);
  assert.equal(parsedAudit.lessons, 2);
  assert.equal(parsedAudit.newItems, 4);
  assert.ok(!audit.new_state.includes('SECRET_IMPORTED_TUTOR_NOTE_DO_NOT_AUDIT_OR_LEAK'));
  assert.ok(!audit.reason.includes('SECRET_IMPORTED_TUTOR_NOTE_DO_NOT_AUDIT_OR_LEAK'));
  assert.ok(!audit.new_state.includes('Placeholder Lesson One'));
});

test('re-import create_only skips all; update_drafts updates draft & bumps version while skipping published lessons; freeForEveryone sets is_free_preview', () => {
  const pkg = makeValidPackage({
    course: { key: 'reimport-course-beta', freeForEveryone: true },
    modules: [
      {
        key: 'reimport-mod-1',
        title: 'Reimport Mod',
        lessons: [
          {
            key: 'reimport-draft-les',
            title: 'Draft Lesson Title v1',
            blocks: [{ type: 'rich_text', body: 'Draft v1 body' }],
          },
          {
            key: 'reimport-pub-les',
            title: 'Published Lesson Title v1',
            blocks: [{ type: 'rich_text', body: 'Published v1 body' }],
          },
        ],
      },
    ],
  });

  // First apply directly via applyCourseImport to bypass 10s HTTP rate-limit cleanly in unit test
  const first = applyCourseImport({
    db: dbRef,
    rawPackage: pkg,
    mode: 'create_only',
    actorUserId: users.dev.id,
    uidFn: uidRef,
  });
  assert.equal(first.ok, true);
  assert.ok(first.courseId);

  const lessons = dbRef
    .prepare(`SELECT id, title, is_free_preview, status, current_version FROM lessons WHERE course_id = ? ORDER BY sort_order ASC`)
    .all(first.courseId) as Array<any>;
  assert.equal(lessons.length, 2);
  assert.equal(lessons[0].is_free_preview, 1);
  assert.equal(lessons[1].is_free_preview, 1);

  // Publish the second lesson manually
  dbRef.prepare(`UPDATE lessons SET status = 'published' WHERE id = ?`).run(lessons[1].id);

  // Modify both in the second package
  const updatedPkg = makeValidPackage({
    course: { key: 'reimport-course-beta', freeForEveryone: true },
    modules: [
      {
        key: 'reimport-mod-1',
        title: 'Reimport Mod',
        lessons: [
          {
            key: 'reimport-draft-les',
            title: 'Draft Lesson Title v2',
            blocks: [{ type: 'rich_text', body: 'Draft v2 updated body' }],
            aiNotes: { objectives: 'Updated v2 objective' },
          },
          {
            key: 'reimport-pub-les',
            title: 'Attempt Overwrite Published',
            blocks: [{ type: 'rich_text', body: 'Should never overwrite' }],
          },
        ],
      },
    ],
  });

  // Re-import with create_only -> skips both
  const secondCreateOnly = applyCourseImport({
    db: dbRef,
    rawPackage: updatedPkg,
    mode: 'create_only',
    actorUserId: users.dev.id,
    uidFn: uidRef,
  });
  assert.equal(secondCreateOnly.ok, true);
  assert.equal(secondCreateOnly.summary?.newItems, 0);
  assert.equal(secondCreateOnly.summary?.updatedDrafts, 0);
  assert.equal(secondCreateOnly.summary?.skipped, 4); // course + mod + 2 lessons

  // Re-import with update_drafts -> updates draft (bumps version 1 -> 2), skips published
  const thirdUpdateDrafts = applyCourseImport({
    db: dbRef,
    rawPackage: updatedPkg,
    mode: 'update_drafts',
    actorUserId: users.dev.id,
    uidFn: uidRef,
  });
  assert.equal(thirdUpdateDrafts.ok, true);
  assert.equal(thirdUpdateDrafts.summary?.updatedDrafts, 1);
  const pubPlan = thirdUpdateDrafts.lessons?.find((l) => l.lessonKey === 'reimport-pub-les');
  assert.equal(pubPlan?.action, 'skip_existing');
  assert.equal(pubPlan?.message, 'skipped: already published');

  const draftAfter = dbRef.prepare(`SELECT title, current_version FROM lessons WHERE id = ?`).get(lessons[0].id) as any;
  assert.equal(draftAfter.title, 'Draft Lesson Title v2');
  assert.equal(draftAfter.current_version, 2);
  const draftVers = dbRef.prepare(`SELECT version_number FROM lesson_versions WHERE lesson_id = ? ORDER BY version_number ASC`).all(lessons[0].id) as Array<any>;
  assert.deepEqual(
    draftVers.map((v) => v.version_number),
    [1, 2]
  );

  const pubAfter = dbRef.prepare(`SELECT title, blocks, current_version FROM lessons WHERE id = ?`).get(lessons[1].id) as any;
  assert.equal(pubAfter.title, 'Published Lesson Title v1');
  assert.ok(pubAfter.blocks.includes('Published v1 body'));
  assert.equal(pubAfter.current_version, 1);
});

test('all-or-nothing transaction rolls back completely if a write fails mid-import', () => {
  const pkg = makeValidPackage({
    course: { key: 'rollback-course-gamma' },
  });

  const beforeCourses = (dbRef.prepare(`SELECT COUNT(*) as c FROM courses`).get() as { c: number }).c;
  const beforeLessons = (dbRef.prepare(`SELECT COUNT(*) as c FROM lessons`).get() as { c: number }).c;

  let calls = 0;
  assert.throws(() => {
    applyCourseImport({
      db: dbRef,
      rawPackage: pkg,
      mode: 'create_only',
      actorUserId: users.dev.id,
      uidFn: () => {
        calls += 1;
        if (calls >= 4) {
          throw new Error('Simulated mid-transaction failure');
        }
        return uidRef();
      },
    });
  }, /Simulated mid-transaction failure/);

  const afterCourses = (dbRef.prepare(`SELECT COUNT(*) as c FROM courses`).get() as { c: number }).c;
  const afterLessons = (dbRef.prepare(`SELECT COUNT(*) as c FROM lessons`).get() as { c: number }).c;
  assert.equal(afterCourses, beforeCourses);
  assert.equal(afterLessons, beforeLessons);
});

test('regression: normal manual course, module, lesson, and ai-notes routes continue working', async () => {
  const cRes = await call('adminWithPerms', 'POST', '/lessons/admin/courses', {
    title: 'Manual Regression Course',
    description: 'Normal route still works cleanly.',
    categoryId: 'cat-forex-trading',
    level: 'Beginner',
  });
  assert.equal(cRes.status, 201);
  const { id: courseId } = parseJson(cRes.text);

  const mRes = await call('adminWithPerms', 'POST', '/lessons/admin/modules', {
    courseId,
    title: 'Manual Module',
  });
  assert.equal(mRes.status, 201);
  const { id: moduleId } = parseJson(mRes.text);

  const lRes = await call('adminWithPerms', 'POST', '/lessons/admin/lessons', {
    courseId,
    moduleId,
    title: 'Manual Lesson',
    summary: 'Manual lesson summary',
    blocks: [{ id: 'm-rt-1', type: 'rich_text', body: 'Manual lesson body.' }],
  });
  assert.equal(lRes.status, 201);
  const { id: lessonId } = parseJson(lRes.text);

  const nRes = await call('adminWithPerms', 'PUT', `/lessons/${lessonId}/ai-notes`, {
    objectives: 'Manual objective',
  });
  assert.equal(nRes.status, 200);
});
