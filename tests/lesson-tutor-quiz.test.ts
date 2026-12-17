// Automated tests for AI Tutor "Quiz me" pure helpers and server routes.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir and mocks Workers AI.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  computeMastery,
  parseQuizJson,
  pickDifficulty,
  shuffleOptions,
  validateQuiz,
  type ValidatedTutorQuiz,
} from '../server/lesson-tutor-quiz-core.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-tutor-quiz-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;

const users: Record<string, { id: string; token: string }> = {};
const ids = {
  courseId: 'course-quiz-test',
  moduleId: 'mod-quiz-test',
  lessonShortId: 'lesson-quiz-short',
  lessonAlphaId: 'lesson-quiz-alpha',
  lessonBetaId: 'lesson-quiz-beta',
  deletedLessonId: 'lesson-quiz-deleted',
};

type AiCallRecord = { model: string; input: Record<string, unknown> };
let aiCalls: AiCallRecord[] = [];
let aiResponder: (model: string, input: Record<string, unknown>, callNum: number) => Promise<{ response?: string }> =
  async () => ({
    response: JSON.stringify({
      question: 'Why does a written placeholder checklist help a learner stay disciplined?',
      options: [
        'It defines clear rules before any hypothetical scenario begins',
        'It guarantees zero losing outcomes on every market move',
        'It removes the need to check timeframe alignment',
        'It automatically doubles position size after losses',
      ],
      correctIndex: 0,
      explanation:
        'A written checklist clarifies rules ahead of time so decisions stay steady rather than impulsive.',
    }),
  });

function installMockAi() {
  (globalThis as unknown as { __XVII_WORKERS_AI?: unknown }).__XVII_WORKERS_AI = {
    run: async (model: string, input: Record<string, unknown>) => {
      aiCalls.push({ model, input });
      return aiResponder(model, input, aiCalls.length);
    },
  };
}

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  dbRef = db;
  initDatabase();

  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  let seq = 800;
  const mkUser = (key: string, role: string, accountStatus: 'active' | 'suspended' = 'active') => {
    seq += 1;
    const id = uid();
    const phone = `+26097${String(seq).padStart(7, '0')}`;
    const email = `${key}@quiz-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', ?)`
    ).run(id, `role-${role}`, `User ${key}`, phone, email, `8000${seq}/10/1`, accountStatus);

    const token = generateSessionToken();
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-quiz', 'test-agent', '127.0.0.1', 'allowed', ?)`
    ).run(uid(), id, sha256(token), new Date(Date.now() + 86_400_000).toISOString());

    users[key] = { id, token };
    return id;
  };

  const futureIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const givePaidPremium = (userId: string) => {
    db.prepare(
      `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
       VALUES (?, ?, 'tier-premium', 'active', datetime('now'), ?)`
    ).run(uid(), userId, futureIso);
    db.prepare(
      `INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date)
       VALUES (?, ?, 'plan-premium', 'active', datetime('now'), ?)`
    ).run(uid(), userId, futureIso);
  };

  for (const key of [
    'memberA',
    'memberB',
    'retryPassMember',
    'retryFailMember',
    'rateMember',
    'limitMember',
    'capMember',
    'answerUser1',
    'answerUser2',
    'regressionMember',
  ]) {
    givePaidPremium(mkUser(key, 'member', 'active'));
  }

  const trialId = mkUser('trialMember', 'member', 'active');
  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, 'tier-free-trial', 'trialing', datetime('now'), ?)`
  ).run(uid(), trialId, futureIso);

  db.prepare(
    `INSERT INTO courses (id, category_id, slug, title, description, level, estimated_duration_minutes, status, published_at, allowed_plan_slugs, sort_order)
     VALUES (?, 'cat-forex-trading', 'quiz-test-course', 'Placeholder Quiz Course', 'Placeholder course desc', 'Intermediate', 60, 'published', datetime('now'), '["standard","premium"]', 101)`
  ).run(ids.courseId);

  db.prepare(
    `INSERT INTO course_modules (id, course_id, title, description, sort_order)
     VALUES (?, ?, 'Placeholder Quiz Module', 'Placeholder mod desc', 1)`
  ).run(ids.moduleId, ids.courseId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'short-quiz-lesson', 'Short Placeholder Lesson', 'Short', 5, '[{"id":"b1","type":"rich_text","title":"Short","body":"Too short."}]', 0, 1, 'published', 1)`
  ).run(ids.lessonShortId, ids.courseId, ids.moduleId);

  const readyBody = `Placeholder educational lesson explaining structured risk planning, written checklists, and calm decision review. ${'Placeholder study text. '.repeat(12)}`;
  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'alpha-quiz-lesson', 'Alpha Placeholder Lesson', 'Alpha summary', 15, ?, 0, 1, 'published', 2)`
  ).run(ids.lessonAlphaId, ids.courseId, ids.moduleId, JSON.stringify([{ id: 'b1', type: 'rich_text', title: 'Alpha', body: readyBody }]));

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'beta-quiz-lesson', 'Beta Placeholder Lesson', 'Beta summary', 15, ?, 0, 1, 'published', 3)`
  ).run(ids.lessonBetaId, ids.courseId, ids.moduleId, JSON.stringify([{ id: 'b1', type: 'rich_text', title: 'Beta', body: readyBody }]));

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, status, deleted_at, sort_order)
     VALUES (?, ?, ?, 'deleted-quiz-lesson', 'Deleted Quiz Lesson', 'Deleted', 5, '[]', 'draft', datetime('now'), 4)`
  ).run(ids.deletedLessonId, ids.courseId, ids.moduleId);

  installMockAi();

  const app = express();
  app.use(express.json());
  app.use('/api', createFoundationRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

beforeEach(() => {
  aiCalls = [];
  installMockAi();
  aiResponder = async () => ({
    response: JSON.stringify({
      question: 'Why does a written placeholder checklist help a learner stay disciplined?',
      options: [
        'It defines clear rules before any hypothetical scenario begins',
        'It guarantees zero losing outcomes on every market move',
        'It removes the need to check timeframe alignment',
        'It automatically doubles position size after losses',
      ],
      correctIndex: 0,
      explanation:
        'A written checklist clarifies rules ahead of time so decisions stay steady rather than impulsive.',
    }),
  });
  dbRef.prepare(`DELETE FROM lesson_tutor_usage`).run();
  dbRef.prepare(`DELETE FROM lesson_tutor_progress`).run();
  dbRef.prepare(`DELETE FROM lesson_tutor_quiz_pending`).run();
  dbRef.prepare(`DELETE FROM study_helper_usage`).run();
  dbRef.prepare(`DELETE FROM feature_switches WHERE key = 'subscriptions_enforced'`).run();
});

after(() => {
  delete (globalThis as unknown as { __XVII_WORKERS_AI?: unknown }).__XVII_WORKERS_AI;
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

// ---------- Pure helper unit tests ----------

test('parseQuizJson parses raw JSON, code fences, and text around a JSON object', () => {
  assert.equal(parseQuizJson(''), null);
  assert.equal(parseQuizJson('no json here'), null);

  const fenced = 'Here you go:\n```json\n{"question":"What is risk management?","correctIndex":1}\n```\nGood luck!';
  assert.deepEqual(parseQuizJson(fenced), {
    question: 'What is risk management?',
    correctIndex: 1,
  });

  const embedded = 'Sure! {"question":"Brace {inside} string test","options":["A","B","C","D"],"correctIndex":0,"explanation":"Works properly."} Done.';
  const parsed = parseQuizJson(embedded) as Record<string, unknown>;
  assert.equal(parsed.question, 'Brace {inside} string test');
  assert.equal(parsed.correctIndex, 0);
});

test('validateQuiz enforces field rules, distinct options, and strips HTML', () => {
  const valid = validateQuiz({
    question: '<b>What</b> does a placeholder checklist prevent?',
    options: ['Impulsive trades', '<i>Market hours</i>', 'Chart colours', 'Time zones'],
    correctIndex: 0,
    explanation: '<p>Writing rules before acting keeps decisions structured and calm.</p>',
  });
  assert.ok(valid);
  assert.equal(valid!.question, 'What does a placeholder checklist prevent?');
  assert.equal(valid!.options[1], 'Market hours');

  assert.equal(
    validateQuiz({ question: 'Too short', options: ['a', 'b', 'c', 'd'], correctIndex: 0, explanation: 'Valid explanation text.' }),
    null
  );
  assert.equal(
    validateQuiz({
      question: 'Duplicate option check question?',
      options: ['Same choice', 'same choice', 'Third', 'Fourth'],
      correctIndex: 0,
      explanation: 'Valid explanation text.',
    }),
    null
  );
  assert.equal(
    validateQuiz({
      question: 'Invalid index check question?',
      options: ['One', 'Two', 'Three', 'Four'],
      correctIndex: 4,
      explanation: 'Valid explanation text.',
    }),
    null
  );
  assert.equal(
    validateQuiz({
      question: 'Short explanation check question?',
      options: ['One', 'Two', 'Three', 'Four'],
      correctIndex: 1,
      explanation: 'Short',
    }),
    null
  );
});

test('shuffleOptions keeps correct answer matched to correctIndex across all positions', () => {
  const quiz: ValidatedTutorQuiz = {
    question: 'Which placeholder statement represents disciplined review?',
    options: ['CORRECT_CHOICE', 'WRONG_A', 'WRONG_B', 'WRONG_C'],
    correctIndex: 0,
    explanation: 'The correct choice reflects structured preparation before acting.',
  };

  const seenIndices = new Set<number>();
  for (let i = 0; i < 200; i += 1) {
    const shuffled = shuffleOptions(quiz);
    assert.equal(shuffled.options.length, 4);
    assert.equal(shuffled.options[shuffled.correctIndex], 'CORRECT_CHOICE');
    assert.deepEqual([...shuffled.options].sort(), [...quiz.options].sort());
    seenIndices.add(shuffled.correctIndex);
  }
  assert.equal(seenIndices.size, 4, 'All 4 option indices should appear across shuffles');
});

test('computeMastery and pickDifficulty follow exact thresholds', () => {
  assert.equal(computeMastery({ asked: 0, correct: 0, bestStreak: 0 }), 'getting_started');
  assert.equal(computeMastery({ asked: 2, correct: 2, bestStreak: 2 }), 'getting_started');
  assert.equal(computeMastery({ asked: 3, correct: 1, bestStreak: 1 }), 'practising');
  assert.equal(computeMastery({ asked: 5, correct: 3, bestStreak: 2 }), 'practising'); // 60% < 70%
  assert.equal(computeMastery({ asked: 5, correct: 4, bestStreak: 3 }), 'confident'); // 80% >= 70%
  assert.equal(computeMastery({ asked: 8, correct: 7, bestStreak: 3 }), 'confident'); // streak < 4
  assert.equal(computeMastery({ asked: 8, correct: 7, bestStreak: 4 }), 'mastered'); // 87.5% >= 85% and streak 4

  assert.equal(pickDifficulty({ courseLevel: 'Beginner', currentStreak: 0, lastWasIncorrect: false }), 'easy');
  assert.equal(pickDifficulty({ courseLevel: 'Beginner', currentStreak: 3, lastWasIncorrect: false }), 'medium');
  assert.equal(pickDifficulty({ courseLevel: 'Beginner', currentStreak: 0, lastWasIncorrect: true }), 'easy');

  assert.equal(pickDifficulty({ courseLevel: 'Intermediate', currentStreak: 1, lastWasIncorrect: false }), 'medium');
  assert.equal(pickDifficulty({ courseLevel: 'Intermediate', currentStreak: 4, lastWasIncorrect: false }), 'hard');
  assert.equal(pickDifficulty({ courseLevel: 'Intermediate', currentStreak: 5, lastWasIncorrect: true }), 'easy');

  assert.equal(pickDifficulty({ courseLevel: 'Advanced', currentStreak: 0, lastWasIncorrect: false }), 'hard');
  assert.equal(pickDifficulty({ courseLevel: 'Advanced', currentStreak: 5, lastWasIncorrect: false }), 'hard');
  assert.equal(pickDifficulty({ courseLevel: 'Advanced', currentStreak: 0, lastWasIncorrect: true }), 'medium');
});

// ---------- Route tests ----------

test('quiz routes return 401 unauthenticated and 403 without lesson access', async () => {
  const nextNoAuth = await call(null, 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(nextNoAuth.status, 401);

  const ansNoAuth = await call(null, 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, { optionIndex: 0 });
  assert.equal(ansNoAuth.status, 401);

  const nextTrial = await call('trialMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(nextTrial.status, 403);

  const ansTrial = await call('trialMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, { optionIndex: 0 });
  assert.equal(ansTrial.status, 403);
  assert.equal(aiCalls.length, 0);
});

test('quiz/next handles 404, 409 (no material), and 503 (AI unavailable) without counting usage', async () => {
  const missing = await call('memberA', 'POST', `/lessons/${ids.deletedLessonId}/tutor/quiz/next`, {});
  assert.equal(missing.status, 404);

  const notReady = await call('memberA', 'POST', `/lessons/${ids.lessonShortId}/tutor/quiz/next`, {});
  assert.equal(notReady.status, 409);

  delete (globalThis as unknown as { __XVII_WORKERS_AI?: unknown }).__XVII_WORKERS_AI;
  const noAi = await call('memberA', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(noAi.status, 503);

  const used = dbRef.prepare(`SELECT COALESCE(SUM(count), 0) AS c FROM lesson_tutor_usage`).get() as { c: number };
  assert.equal(used.c, 0);
  assert.equal(aiCalls.length, 0);
});

test('quiz/next enforces 3s cooldown, 30/day member limit, and 300/day global cap', async () => {
  const first = await call('rateMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(first.status, 200);

  const rapid = await call('rateMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(rapid.status, 429);
  assert.equal(aiCalls.length, 1);

  const day = new Date().toISOString().slice(0, 10);
  dbRef
    .prepare(`INSERT OR REPLACE INTO lesson_tutor_usage (user_id, day, count) VALUES (?, ?, 30)`)
    .run(users.limitMember.id, day);

  const atLimit = await call('limitMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(atLimit.status, 429);

  dbRef
    .prepare(`INSERT OR REPLACE INTO lesson_tutor_usage (user_id, day, count) VALUES (?, ?, 270)`)
    .run(users.rateMember.id, day);

  const globalHit = await call('capMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(globalHit.status, 503);
  assert.ok(parseJson(globalHit.text).error.includes('resting for today'));
});

test('quiz/next retries once on bad output; succeeds on valid 2nd try, or returns 502 with 0 usage when both fail', async () => {
  aiResponder = async (_m, _i, callNum) => {
    if (callNum === 1) {
      return { response: 'Sorry, not JSON!' };
    }
    return {
      response: JSON.stringify({
        question: 'What happens when a learner skips checklist confirmation?',
        options: [
          'Decisions become reactive instead of structured',
          'Charts turn off automatically',
          'All spreads drop to zero',
          'Account leverage resets to one',
        ],
        correctIndex: 0,
        explanation: 'Skipping rules invites emotional choices rather than structured risk checks.',
      }),
    };
  };

  const passRes = await call('retryPassMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(passRes.status, 200);
  assert.equal(aiCalls.length, 2);
  const passBody = parseJson(passRes.text);
  assert.equal(passBody.remaining, 29);

  // Now fail both attempts
  aiCalls = [];
  aiResponder = async () => ({ response: '{"question":"short"}' });

  const failRes = await call('retryFailMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(failRes.status, 502);
  assert.equal(aiCalls.length, 2);

  const failUsage = dbRef
    .prepare(`SELECT count FROM lesson_tutor_usage WHERE user_id = ?`)
    .get(users.retryFailMember.id) as { count: number } | undefined;
  assert.equal(failUsage, undefined);

  const pendingRow = dbRef
    .prepare(`SELECT question FROM lesson_tutor_quiz_pending WHERE user_id = ?`)
    .get(users.retryFailMember.id);
  assert.equal(pendingRow, undefined);
});

test('quiz/next stores pending question, updates recent_questions (max 8), hides secrets, logs metadata only, and exposes pending via status', async () => {
  // Seed 8 existing recent questions to verify max-8 trimming
  const seededRecent = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8'];
  dbRef
    .prepare(
      `INSERT INTO lesson_tutor_progress (user_id, lesson_id, recent_questions) VALUES (?, ?, ?)`
    )
    .run(users.memberA.id, ids.lessonAlphaId, JSON.stringify(seededRecent));

  const res = await call('memberA', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(res.status, 200);
  const body = parseJson(res.text);

  assert.equal(body.question, 'Why does a written placeholder checklist help a learner stay disciplined?');
  assert.equal(Array.isArray(body.options), true);
  assert.equal(body.options.length, 4);
  assert.equal(body.difficulty, 'medium');
  assert.equal(body.remaining, 29);
  assert.equal('correctIndex' in body, false);
  assert.equal('explanation' in body, false);
  assert.equal('correctIndex' in (body.practice?.pending || {}), false);
  assert.equal('explanation' in (body.practice?.pending || {}), false);

  // Recent questions trimmed to 8, oldest dropped
  const progRow = dbRef
    .prepare(`SELECT recent_questions FROM lesson_tutor_progress WHERE user_id = ? AND lesson_id = ?`)
    .get(users.memberA.id, ids.lessonAlphaId) as { recent_questions: string };
  const recent = JSON.parse(progRow.recent_questions) as string[];
  assert.equal(recent.length, 8);
  assert.equal(recent[0], 'Q2');
  assert.equal(recent[7], body.question);

  // GET /status returns practice + pending without leaking answer
  const statusRes = await call('memberA', 'GET', `/lessons/${ids.lessonAlphaId}/tutor/status`);
  assert.equal(statusRes.status, 200);
  const statusBody = parseJson(statusRes.text);
  assert.equal(statusBody.practice.pending.question, body.question);
  assert.deepEqual(statusBody.practice.pending.options, body.options);
  assert.equal('correctIndex' in statusBody.practice.pending, false);
  assert.equal('explanation' in statusBody.practice.pending, false);

  // Activity log contains lessonId + difficulty only
  const logRow = dbRef
    .prepare(
      `SELECT metadata FROM user_activity_logs WHERE action = 'lesson_tutor_quiz_generated' AND user_id = ? ORDER BY created_at DESC LIMIT 1`
    )
    .get(users.memberA.id) as { metadata: string };
  const meta = JSON.parse(logRow.metadata);
  assert.deepEqual(meta, { lessonId: ids.lessonAlphaId, difficulty: 'medium' });
});

test('quiz/answer validates input, scores on server without AI or usage cost, updates streaks/mastery, blocks double-submit, and isolates users & lessons', async () => {
  // Invalid optionIndex -> 400
  for (const badIndex of [-1, 4, 1.5, '0', null]) {
    const badRes = await call('answerUser1', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
      optionIndex: badIndex,
    });
    assert.equal(badRes.status, 400);
  }

  // No pending question -> 409
  const noPending = await call('answerUser1', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: 0,
  });
  assert.equal(noPending.status, 409);

  // Generate a real question for answerUser1 on lessonAlphaId
  const genRes = await call('answerUser1', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(genRes.status, 200);

  // Cross-user isolation: answerUser2 has NO pending question on lessonAlphaId
  const crossUser = await call('answerUser2', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: 0,
  });
  assert.equal(crossUser.status, 409);

  // Per-lesson isolation: answerUser1 has NO pending question on lessonBetaId
  const crossLesson = await call('answerUser1', 'POST', `/lessons/${ids.lessonBetaId}/tutor/quiz/answer`, {
    optionIndex: 0,
  });
  assert.equal(crossLesson.status, 409);

  // Inspect DB to know exact shuffled correct index for assertion
  const pendingRow = dbRef
    .prepare(`SELECT correct_index, explanation FROM lesson_tutor_quiz_pending WHERE user_id = ? AND lesson_id = ?`)
    .get(users.answerUser1.id, ids.lessonAlphaId) as { correct_index: number; explanation: string };
  assert.ok(pendingRow);

  const aiCallsBeforeAnswer = aiCalls.length;
  const usageBeforeAnswer = (
    dbRef
      .prepare(`SELECT count FROM lesson_tutor_usage WHERE user_id = ?`)
      .get(users.answerUser1.id) as { count: number }
  ).count;

  // Correct answer
  const correctRes = await call('answerUser1', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: pendingRow.correct_index,
  });
  assert.equal(correctRes.status, 200);
  const correctBody = parseJson(correctRes.text);
  assert.equal(correctBody.correct, true);
  assert.equal(correctBody.correctIndex, pendingRow.correct_index);
  assert.equal(correctBody.explanation, pendingRow.explanation);
  assert.equal(correctBody.practice.asked, 1);
  assert.equal(correctBody.practice.correct, 1);
  assert.equal(correctBody.practice.currentStreak, 1);
  assert.equal(correctBody.practice.bestStreak, 1);
  assert.equal(correctBody.practice.mastery, 'getting_started');
  assert.equal(correctBody.practice.pending, null);

  // Answer makes NO AI call and does NOT increment daily usage
  assert.equal(aiCalls.length, aiCallsBeforeAnswer);
  const usageAfterAnswer = (
    dbRef
      .prepare(`SELECT count FROM lesson_tutor_usage WHERE user_id = ?`)
      .get(users.answerUser1.id) as { count: number }
  ).count;
  assert.equal(usageAfterAnswer, usageBeforeAnswer);

  // Double-answer to the same question immediately returns 409 and does NOT double count
  const doubleSubmit = await call('answerUser1', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: pendingRow.correct_index,
  });
  assert.equal(doubleSubmit.status, 409);

  // Activity log for answered event
  const ansLog = dbRef
    .prepare(
      `SELECT metadata FROM user_activity_logs WHERE action = 'lesson_tutor_quiz_answered' AND user_id = ? ORDER BY created_at DESC LIMIT 1`
    )
    .get(users.answerUser1.id) as { metadata: string };
  assert.deepEqual(JSON.parse(ansLog.metadata), {
    lessonId: ids.lessonAlphaId,
    difficulty: 'medium',
    correct: true,
  });

  // Seed 2nd pending question for answerUser2, answer after 1s check using separate seeded pending on answerUser2
  dbRef
    .prepare(
      `INSERT OR REPLACE INTO lesson_tutor_progress
       (user_id, lesson_id, asked, correct, current_streak, best_streak, last_was_incorrect, recent_questions)
       VALUES (?, ?, 4, 4, 4, 4, 0, '[]')`
    )
    .run(users.answerUser2.id, ids.lessonAlphaId);
  dbRef
    .prepare(
      `INSERT INTO lesson_tutor_quiz_pending
       (user_id, lesson_id, question, options, correct_index, explanation)
       VALUES (?, ?, 'Sample seeded question?', '["Opt A","Opt B","Opt C","Opt D"]', 2, 'Opt C is right because of placeholder rule.')`
    )
    .run(users.answerUser2.id, ids.lessonAlphaId);

  const wrongRes = await call('answerUser2', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: 0,
  });
  assert.equal(wrongRes.status, 200);
  const wrongBody = parseJson(wrongRes.text);
  assert.equal(wrongBody.correct, false);
  assert.equal(wrongBody.correctIndex, 2);
  assert.equal(wrongBody.practice.asked, 5);
  assert.equal(wrongBody.practice.correct, 4);
  assert.equal(wrongBody.practice.currentStreak, 0);
  assert.equal(wrongBody.practice.bestStreak, 4);
  assert.equal(wrongBody.practice.mastery, 'confident');

  // Seed another pending immediately to verify 1-second answer rate limit -> 429
  dbRef
    .prepare(
      `INSERT INTO lesson_tutor_quiz_pending
       (user_id, lesson_id, question, options, correct_index, explanation)
       VALUES (?, ?, 'Second rapid question?', '["Opt A","Opt B","Opt C","Opt D"]', 1, 'Opt B is right because of placeholder rule.')`
    )
    .run(users.answerUser2.id, ids.lessonAlphaId);

  const tooFastAnswer = await call('answerUser2', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: 1,
  });
  assert.equal(tooFastAnswer.status, 429);

  // Per-lesson isolation: answerUser2's Beta lesson progress is still untouched (0/0)
  const betaStatus = await call('answerUser2', 'GET', `/lessons/${ids.lessonBetaId}/tutor/status`);
  const betaBody = parseJson(betaStatus.text);
  assert.equal(betaBody.practice.asked, 0);
  assert.equal(betaBody.practice.correct, 0);
  assert.equal(betaBody.practice.pending, null);
});

test('tutor quiz does not modify official lesson_progress or quiz_attempts, and chat + study helper keep working', async () => {
  const beforeProgress = (
    dbRef.prepare(`SELECT COUNT(*) AS c FROM lesson_progress WHERE user_id = ?`).get(users.regressionMember.id) as {
      c: number;
    }
  ).c;
  const beforeAttempts = (
    dbRef.prepare(`SELECT COUNT(*) AS c FROM quiz_attempts WHERE user_id = ?`).get(users.regressionMember.id) as {
      c: number;
    }
  ).c;

  // Generate and answer one practice quiz question
  const gen = await call('regressionMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(gen.status, 200);
  const ans = await call('regressionMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: 0,
  });
  assert.equal(ans.status, 200);

  const afterProgress = (
    dbRef.prepare(`SELECT COUNT(*) AS c FROM lesson_progress WHERE user_id = ?`).get(users.regressionMember.id) as {
      c: number;
    }
  ).c;
  const afterAttempts = (
    dbRef.prepare(`SELECT COUNT(*) AS c FROM quiz_attempts WHERE user_id = ?`).get(users.regressionMember.id) as {
      c: number;
    }
  ).c;
  assert.equal(afterProgress, beforeProgress);
  assert.equal(afterAttempts, beforeAttempts);

  // Existing Study Helper keeps working
  aiResponder = async () => ({ response: 'Placeholder study helper reply.' });
  const sh = await call('regressionMember', 'POST', '/study-helper/ask', {
    message: 'What is discipline in plain words?',
  });
  assert.equal(sh.status, 200);
  assert.equal(parseJson(sh.text).remaining, 19);

  // Wait >0ms? Note regressionMember used 1 lesson_tutor call in quiz/next above (3s cooldown), so use memberB for chat test
  const chat = await call('memberB', 'POST', `/lessons/${ids.lessonAlphaId}/tutor`, {
    message: 'Explain this placeholder lesson simply',
  });
  assert.equal(chat.status, 200);
  assert.equal(parseJson(chat.text).remaining, 29);
});
