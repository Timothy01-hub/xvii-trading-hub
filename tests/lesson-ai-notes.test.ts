// Private per-lesson AI tutor teaching notes tests.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-ai-notes-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;

const users: Record<string, { id: string; token: string }> = {};
const ids = {
  courseId: 'course-ai-notes-test',
  moduleId: 'mod-ai-notes-test',
  lessonWithNotesId: 'lesson-ai-notes-1',
  lessonWithoutNotesId: 'lesson-ai-notes-2',
  deletedLessonId: 'lesson-ai-notes-deleted',
};

const PRIVATE_MARKER_OBJECTIVE = 'FAKE_OBJECTIVE_SECRET_MARKER_ALPHA';
const PRIVATE_MARKER_TEACHING = 'FAKE_TEACHING_NOTE_SECRET_MARKER_BETA';
const PRIVATE_MARKER_TERMS = 'FAKE_TERMS_SECRET_MARKER_GAMMA';
const PRIVATE_MARKER_MISTAKES = 'FAKE_MISTAKES_SECRET_MARKER_DELTA';

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  dbRef = db;
  initDatabase();

  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
  const permMap = new Map(permRows.map((p) => [p.code, p.id]));

  let seq = 400;
  const mk = (key: string, role: string, perms: string[], name: string) => {
    seq += 1;
    const id = uid();
    const phone = `+26097${String(seq).padStart(7, '0')}`;
    const email = `${key}@ai-notes-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', 'active')`
    ).run(id, `role-${role}`, name, phone, email, `4000${seq}/10/1`);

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
  mk('editorStaff', 'staff', ['lessons.edit'], 'Curriculum Editor');
  mk('noEditStaff', 'staff', ['lessons.create', 'lessons.publish', 'lessons.analytics'], 'Staff Without Edit');
  const memberId = mk('paidMember', 'member', [], 'Paid Active Member');

  const futureIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, 'tier-premium', 'active', datetime('now'), ?)`
  ).run(uid(), memberId, futureIso);
  db.prepare(
    `INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date)
     VALUES (?, ?, 'plan-premium', 'active', datetime('now'), ?)`
  ).run(uid(), memberId, futureIso);

  db.prepare(
    `INSERT INTO courses (id, category_id, slug, title, description, level, estimated_duration_minutes, status, published_at, allowed_plan_slugs, sort_order)
     VALUES (?, 'cat-forex-trading', 'ai-notes-test-course', 'Placeholder Test Course', 'Placeholder description', 'Beginner', 30, 'published', datetime('now'), '["free_trial","standard","premium"]', 98)`
  ).run(ids.courseId);

  db.prepare(
    `INSERT INTO course_modules (id, course_id, title, description, sort_order)
     VALUES (?, ?, 'Placeholder Module', 'Placeholder module desc', 1)`
  ).run(ids.moduleId, ids.courseId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'placeholder-lesson-1', 'Placeholder Lesson 1', 'Placeholder summary 1', 10, '[{"id":"b1","type":"rich_text","title":"Intro","body":"Placeholder public body."}]', 1, 1, 'published', 1)`
  ).run(ids.lessonWithNotesId, ids.courseId, ids.moduleId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'placeholder-lesson-2', 'Placeholder Lesson 2', 'Placeholder summary 2', 10, '[]', 0, 1, 'published', 2)`
  ).run(ids.lessonWithoutNotesId, ids.courseId, ids.moduleId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, status, deleted_at, sort_order)
     VALUES (?, ?, ?, 'placeholder-lesson-del', 'Deleted Lesson', 'Deleted', 5, '[]', 'draft', datetime('now'), 3)`
  ).run(ids.deletedLessonId, ids.courseId, ids.moduleId);

  const app = express();
  app.use(express.json());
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

test('unauthenticated callers, members, and staff without lessons.edit receive 401/403 on both routes', async () => {
  const unauthGet = await call(null, 'GET', `/lessons/${ids.lessonWithNotesId}/ai-notes`);
  assert.equal(unauthGet.status, 401);

  const unauthPut = await call(null, 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, { objectives: 'abc' });
  assert.equal(unauthPut.status, 401);

  for (const userKey of ['paidMember', 'noEditStaff']) {
    const getRes = await call(userKey, 'GET', `/lessons/${ids.lessonWithNotesId}/ai-notes`);
    assert.equal(getRes.status, 403, `${userKey} must get 403 on GET ai-notes`);

    const putRes = await call(userKey, 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, {
      objectives: 'Unauthorized attempt',
      teachingNotes: 'Should fail',
    });
    assert.equal(putRes.status, 403, `${userKey} must get 403 on PUT ai-notes`);
  }
});

test('missing or deleted lesson returns 404 and over-limit inputs return 400', async () => {
  const missingGet = await call('editorStaff', 'GET', '/lessons/nonexistent-lesson-id/ai-notes');
  assert.equal(missingGet.status, 404);

  const deletedPut = await call('editorStaff', 'PUT', `/lessons/${ids.deletedLessonId}/ai-notes`, {
    objectives: 'Should fail',
  });
  assert.equal(deletedPut.status, 404);

  const badType = await call('editorStaff', 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, {
    objectives: 12345,
  });
  assert.equal(badType.status, 400);

  const tooLongObjectives = await call('editorStaff', 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, {
    objectives: 'x'.repeat(2001),
  });
  assert.equal(tooLongObjectives.status, 400);

  const tooLongTeaching = await call('editorStaff', 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, {
    teachingNotes: 'x'.repeat(20001),
  });
  assert.equal(tooLongTeaching.status, 400);

  const tooLongTerms = await call('editorStaff', 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, {
    keyTerms: 'x'.repeat(4001),
  });
  assert.equal(tooLongTerms.status, 400);

  const tooLongMistakes = await call('editorStaff', 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, {
    commonMistakes: 'x'.repeat(4001),
  });
  assert.equal(tooLongMistakes.status, 400);
});

test('authorized editor can read defaults, save notes with punctuation/newlines, and logs only sizes', async () => {
  const initial = await call('editorStaff', 'GET', `/lessons/${ids.lessonWithNotesId}/ai-notes`);
  assert.equal(initial.status, 200);
  const initialJson = parseJson(initial.text);
  assert.equal(initialJson.objectives, '');
  assert.equal(initialJson.teachingNotes, '');
  assert.equal(initialJson.keyTerms, '');
  assert.equal(initialJson.commonMistakes, '');
  assert.equal(initialJson.updatedAt, null);

  const objectivesInput = `  ${PRIVATE_MARKER_OBJECTIVE}: Explain "A" & 'B' — step 1.\nStep 2 (100% placeholder)!  `;
  const teachingInput = `\n${PRIVATE_MARKER_TEACHING}\nLine 2 with punctuation: 1.5%, <tag>, & quotes.\n`;
  const keyTermsInput = `  ${PRIVATE_MARKER_TERMS}: Term-1; Term-2.  `;
  const mistakesInput = `  ${PRIVATE_MARKER_MISTAKES}\n- Placeholder mistake one\n- Placeholder mistake two  `;

  const saveRes = await call('editorStaff', 'PUT', `/lessons/${ids.lessonWithNotesId}/ai-notes`, {
    objectives: objectivesInput,
    teachingNotes: teachingInput,
    keyTerms: keyTermsInput,
    commonMistakes: mistakesInput,
  });
  assert.equal(saveRes.status, 200);
  const savedJson = parseJson(saveRes.text);
  assert.equal(savedJson.ok, true);
  assert.equal(savedJson.hasAiNotes, true);
  assert.equal(savedJson.objectives, objectivesInput.trim());
  assert.equal(savedJson.teachingNotes, teachingInput.trim());
  assert.equal(savedJson.keyTerms, keyTermsInput.trim());
  assert.equal(savedJson.commonMistakes, mistakesInput.trim());

  // Developer can also read saved notes back verbatim
  const devRead = await call('dev', 'GET', `/lessons/${ids.lessonWithNotesId}/ai-notes`);
  assert.equal(devRead.status, 200);
  const devJson = parseJson(devRead.text);
  assert.equal(devJson.objectives, objectivesInput.trim());
  assert.equal(devJson.teachingNotes, teachingInput.trim());
  assert.equal(devJson.keyTerms, keyTermsInput.trim());
  assert.equal(devJson.commonMistakes, mistakesInput.trim());

  // Audit & activity logs store sizes only, NEVER the note text
  const audit = dbRef
    .prepare(
      `SELECT actor_user_id, new_state, reason FROM role_permission_audit_log
       WHERE action = 'lesson_ai_notes_updated' ORDER BY created_at DESC LIMIT 1`
    )
    .get() as { actor_user_id: string; new_state: string; reason: string };
  assert.ok(audit);
  assert.equal(audit.actor_user_id, users.editorStaff.id);
  const parsedAudit = JSON.parse(audit.new_state);
  assert.equal(parsedAudit.lessonId, ids.lessonWithNotesId);
  assert.equal(parsedAudit.objectivesChars, objectivesInput.trim().length);
  assert.equal(parsedAudit.teachingNotesChars, teachingInput.trim().length);
  assert.equal(parsedAudit.keyTermsChars, keyTermsInput.trim().length);
  assert.equal(parsedAudit.commonMistakesChars, mistakesInput.trim().length);

  const activity = dbRef
    .prepare(
      `SELECT user_id, metadata FROM user_activity_logs
       WHERE action = 'lesson_ai_notes_updated' ORDER BY created_at DESC LIMIT 1`
    )
    .get() as { user_id: string; metadata: string };
  assert.ok(activity);
  assert.equal(activity.user_id, users.editorStaff.id);

  for (const secret of [
    PRIVATE_MARKER_OBJECTIVE,
    PRIVATE_MARKER_TEACHING,
    PRIVATE_MARKER_TERMS,
    PRIVATE_MARKER_MISTAKES,
  ]) {
    assert.ok(!audit.new_state.includes(secret), 'audit log must never contain note text');
    assert.ok(!audit.reason.includes(secret), 'audit reason must never contain note text');
    assert.ok(!activity.metadata.includes(secret), 'activity log must never contain note text');
  }

  // Admin course builder returns only boolean hasAiNotes indicator, never note text
  const adminCourse = await call('editorStaff', 'GET', `/lessons/admin/courses/${ids.courseId}`);
  assert.equal(adminCourse.status, 200);
  const adminCourseJson = parseJson(adminCourse.text);
  const adminLessons = adminCourseJson.modules[0].lessons;
  const l1 = adminLessons.find((l: any) => l.id === ids.lessonWithNotesId);
  const l2 = adminLessons.find((l: any) => l.id === ids.lessonWithoutNotesId);
  assert.equal(l1.hasAiNotes, true);
  assert.equal(l2.hasAiNotes, false);
  for (const secret of [
    PRIVATE_MARKER_OBJECTIVE,
    PRIVATE_MARKER_TEACHING,
    PRIVATE_MARKER_TERMS,
    PRIVATE_MARKER_MISTAKES,
  ]) {
    assert.ok(!adminCourse.text.includes(secret), 'admin course payload must not embed full note text');
  }
});

test('no member-facing route ever returns private AI tutor notes or embeds them in custom_fields/versions', async () => {
  const memberRoutes = [
    '/lessons/home',
    '/lessons/catalogue',
    `/lessons/courses/${ids.courseId}`,
    `/lessons/play/${ids.lessonWithNotesId}`,
  ];

  for (const route of memberRoutes) {
    const res = await call('paidMember', 'GET', route);
    assert.equal(res.status, 200, `${route} should succeed for active paid member`);
    for (const secret of [
      PRIVATE_MARKER_OBJECTIVE,
      PRIVATE_MARKER_TEACHING,
      PRIVATE_MARKER_TERMS,
      PRIVATE_MARKER_MISTAKES,
    ]) {
      assert.ok(!res.text.includes(secret), `member route ${route} leaked private note text`);
    }
    assert.ok(!res.text.includes('aiNotes'), `member route ${route} must not include aiNotes field`);
    assert.ok(!res.text.includes('hasAiNotes'), `member route ${route} must not include hasAiNotes field`);
  }

  const lessonRow = dbRef
    .prepare(`SELECT custom_fields FROM lessons WHERE id = ?`)
    .get(ids.lessonWithNotesId) as { custom_fields: string };
  assert.equal(lessonRow.custom_fields, '{}');

  const verCount = dbRef
    .prepare(`SELECT COUNT(*) as cnt FROM lesson_versions WHERE lesson_id = ?`)
    .get(ids.lessonWithNotesId) as { cnt: number };
  assert.equal(verCount.cnt, 0);
});
