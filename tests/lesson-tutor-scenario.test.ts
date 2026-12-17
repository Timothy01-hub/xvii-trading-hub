// Automated tests for AI Tutor "Scenario" pure helpers and server routes.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir and mocks Workers AI.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  computeScenarioLevel,
  countWords,
  parseQuizJson,
  pickScenarioDifficulty,
  pointsForVerdict,
  validateEvaluation,
  validateScenario,
  verdictFromCovered,
} from '../server/lesson-tutor-scenario-core.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-tutor-scenario-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;

const users: Record<string, { id: string; token: string }> = {};
const ids = {
  courseId: 'course-scen-test',
  moduleId: 'mod-scen-test',
  lessonShortId: 'lesson-scen-short',
  lessonAlphaId: 'lesson-scen-alpha',
  lessonBetaId: 'lesson-scen-beta',
  deletedLessonId: 'lesson-scen-deleted',
};

const VALID_SCENARIO_OBJ = {
  scenario:
    'Chanda has been watching a calm placeholder market that stayed between two tidy levels all week. On Thursday morning one strong candle closes well past the upper line, then pauses softly. Friends urge Chanda to jump in right away without checking a plan.',
  question: 'What steps would you take before deciding whether to participate, and why?',
  rubric: [
    'Wait for confirmation such as a retest rather than chasing blindly',
    'Define risk limit and stop placement before entering any move',
    'Check alignment with the higher timeframe structure first',
  ],
  modelAnswer:
    'I would avoid rushing on impulse. First I would check the higher timeframe context to confirm direction, then wait for a calm pullback or clear confirmation, and set a predefined risk boundary before acting.',
};

const VALID_EVAL_OBJ = {
  covered: [true, true, false] as [boolean, boolean, boolean],
  feedback: 'Clear thinking on waiting for confirmation and defining your risk limit before acting.',
  tip: 'Also mention checking the higher timeframe structure first.',
};

type AiCallRecord = { model: string; input: Record<string, unknown> };
let aiCalls: AiCallRecord[] = [];
let aiResponder: (model: string, input: Record<string, unknown>, callNum: number) => Promise<{ response?: string }> =
  async (_model, input) => {
    const msgs = Array.isArray(input.messages) ? (input.messages as Array<{ role: string; content: string }>) : [];
    const sys = msgs[0]?.content || '';
    if (sys.includes('Hidden 3-point rubric') || sys.includes('fair, encouraging marker')) {
      return { response: JSON.stringify(VALID_EVAL_OBJ) };
    }
    return { response: JSON.stringify(VALID_SCENARIO_OBJ) };
  };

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

  let seq = 900;
  const mkUser = (key: string, role: string, accountStatus: 'active' | 'suspended' = 'active') => {
    seq += 1;
    const id = uid();
    const phone = `+26096${String(seq).padStart(7, '0')}`;
    const email = `${key}@scenario-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', ?)`
    ).run(id, `role-${role}`, `User ${key}`, phone, email, `9000${seq}/10/1`, accountStatus);

    const token = generateSessionToken();
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-scen', 'test-agent', '127.0.0.1', 'allowed', ?)`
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
    'answerLimitMember',
    'answerFailMember',
    'answerOkMember',
    'doubleMember',
    'claimMember',
    'regressionMember',
    'chatRegressionMember',
    'quizRegressionMember',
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
     VALUES (?, 'cat-forex-trading', 'scen-test-course', 'Placeholder Scenario Course', 'Placeholder course desc', 'Intermediate', 60, 'published', datetime('now'), '["standard","premium"]', 102)`
  ).run(ids.courseId);

  db.prepare(
    `INSERT INTO course_modules (id, course_id, title, description, sort_order)
     VALUES (?, ?, 'Placeholder Scenario Module', 'Placeholder mod desc', 1)`
  ).run(ids.moduleId, ids.courseId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'short-scen-lesson', 'Short Scenario Lesson', 'Short', 5, '[{"id":"b1","type":"rich_text","title":"Short","body":"Too short."}]', 0, 1, 'published', 1)`
  ).run(ids.lessonShortId, ids.courseId, ids.moduleId);

  const readyBody = `LESSON_UNIQUE_MARKER Placeholder educational lesson explaining structured risk checks, patient confirmation, and calm decision review. ${'Placeholder study note. '.repeat(12)}`;
  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'alpha-scen-lesson', 'Alpha Scenario Lesson', 'Alpha summary', 15, ?, 0, 1, 'published', 2)`
  ).run(
    ids.lessonAlphaId,
    ids.courseId,
    ids.moduleId,
    JSON.stringify([{ id: 'b1', type: 'rich_text', title: 'Alpha', body: readyBody }])
  );

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'beta-scen-lesson', 'Beta Scenario Lesson', 'Beta summary', 15, ?, 0, 1, 'published', 3)`
  ).run(
    ids.lessonBetaId,
    ids.courseId,
    ids.moduleId,
    JSON.stringify([{ id: 'b1', type: 'rich_text', title: 'Beta', body: readyBody }])
  );

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, status, deleted_at, sort_order)
     VALUES (?, ?, ?, 'deleted-scen-lesson', 'Deleted Scenario Lesson', 'Deleted', 5, '[]', 'draft', datetime('now'), 4)`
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
  aiResponder = async (_model, input) => {
    const msgs = Array.isArray(input.messages) ? (input.messages as Array<{ role: string; content: string }>) : [];
    const sys = msgs[0]?.content || '';
    if (sys.includes('fair, encouraging marker')) {
      return { response: JSON.stringify(VALID_EVAL_OBJ) };
    }
    return { response: JSON.stringify(VALID_SCENARIO_OBJ) };
  };
  dbRef.prepare(`DELETE FROM lesson_tutor_usage`).run();
  dbRef.prepare(`DELETE FROM lesson_tutor_progress`).run();
  dbRef.prepare(`DELETE FROM lesson_tutor_quiz_pending`).run();
  dbRef.prepare(`DELETE FROM lesson_tutor_scenario_pending`).run();
  dbRef.prepare(`DELETE FROM lesson_tutor_scenario_progress`).run();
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

test('parseQuizJson and validateScenario enforce lengths, 3 distinct rubric strings, and strip HTML', () => {
  assert.ok(parseQuizJson('```json\n{"scenario":"test"}\n```'));

  const valid = validateScenario({
    scenario: `<p>${VALID_SCENARIO_OBJ.scenario}</p>`,
    question: `<b>${VALID_SCENARIO_OBJ.question}</b>`,
    rubric: [
      `<i>${VALID_SCENARIO_OBJ.rubric[0]}</i>`,
      VALID_SCENARIO_OBJ.rubric[1],
      VALID_SCENARIO_OBJ.rubric[2],
    ],
    modelAnswer: `<p>${VALID_SCENARIO_OBJ.modelAnswer}</p>`,
  });
  assert.ok(valid);
  assert.equal(valid!.scenario.includes('<p>'), false);
  assert.equal(valid!.question, VALID_SCENARIO_OBJ.question);
  assert.equal(valid!.rubric[0], VALID_SCENARIO_OBJ.rubric[0]);

  // Reject wrong lengths and invalid rubrics
  assert.equal(validateScenario(null), null);
  assert.equal(validateScenario([]), null);
  assert.equal(validateScenario({ ...VALID_SCENARIO_OBJ, scenario: 'Too short scenario text.' }), null);
  assert.equal(validateScenario({ ...VALID_SCENARIO_OBJ, scenario: 'x'.repeat(601) }), null);
  assert.equal(validateScenario({ ...VALID_SCENARIO_OBJ, question: 'Short?' }), null);
  assert.equal(validateScenario({ ...VALID_SCENARIO_OBJ, question: 'q'.repeat(201) }), null);
  assert.equal(
    validateScenario({ ...VALID_SCENARIO_OBJ, rubric: ['Only two rubric items here', 'Second item long enough'] }),
    null
  );
  assert.equal(
    validateScenario({
      ...VALID_SCENARIO_OBJ,
      rubric: ['Same idea written here', 'same idea written here', 'Third distinct idea here'],
    }),
    null
  );
  assert.equal(
    validateScenario({
      ...VALID_SCENARIO_OBJ,
      rubric: ['Short', 'Second item long enough', 'Third item long enough'],
    }),
    null
  );
  assert.equal(validateScenario({ ...VALID_SCENARIO_OBJ, modelAnswer: 'Too short model answer' }), null);
  assert.equal(validateScenario({ ...VALID_SCENARIO_OBJ, modelAnswer: 'm'.repeat(601) }), null);
});

test('validateEvaluation enforces 3 booleans, feedback/tip lengths, allows empty tip, and strips HTML', () => {
  const ok = validateEvaluation({
    covered: [true, false, true],
    feedback: '<p>Good explanation covering two key points clearly.</p>',
    tip: '<i>Mention higher timeframe check too.</i>',
  });
  assert.ok(ok);
  assert.equal(ok!.feedback, 'Good explanation covering two key points clearly.');
  assert.equal(ok!.tip, 'Mention higher timeframe check too.');

  const emptyTip = validateEvaluation({
    covered: [true, true, true],
    feedback: 'All three key ideas were clearly explained in your own words.',
    tip: '',
  });
  assert.ok(emptyTip);
  assert.equal(emptyTip!.tip, '');

  assert.equal(validateEvaluation({ covered: [true, false], feedback: 'Valid feedback message.', tip: '' }), null);
  assert.equal(
    validateEvaluation({ covered: [true, 'yes', false], feedback: 'Valid feedback message.', tip: '' }),
    null
  );
  assert.equal(validateEvaluation({ covered: [true, true, true], feedback: 'Too short', tip: '' }), null);
  assert.equal(validateEvaluation({ covered: [true, true, true], feedback: 'f'.repeat(501), tip: '' }), null);
  assert.equal(
    validateEvaluation({ covered: [true, true, true], feedback: 'Valid feedback text here.', tip: 't'.repeat(201) }),
    null
  );
});

test('verdictFromCovered, pointsForVerdict, countWords, computeScenarioLevel, and pickScenarioDifficulty work accurately', () => {
  assert.equal(verdictFromCovered([true, true, true]), 'strong');
  assert.equal(verdictFromCovered([true, true, false]), 'good');
  assert.equal(verdictFromCovered([false, true, true]), 'good');
  assert.equal(verdictFromCovered([true, false, false]), 'needs_work');
  assert.equal(verdictFromCovered([false, false, false]), 'needs_work');

  assert.equal(pointsForVerdict('strong'), 3);
  assert.equal(pointsForVerdict('good'), 2);
  assert.equal(pointsForVerdict('needs_work'), 1);

  assert.equal(countWords(''), 0);
  assert.equal(countWords('   one   two   three  '), 3);

  assert.equal(computeScenarioLevel({ attempts: 0, strong: 0, good: 0, points: 0 }), 'rookie');
  assert.equal(computeScenarioLevel({ attempts: 1, strong: 1, good: 0, points: 3 }), 'rookie');
  assert.equal(computeScenarioLevel({ attempts: 2, strong: 2, good: 0, points: 6 }), 'analyst');
  assert.equal(computeScenarioLevel({ attempts: 5, strong: 1, good: 4, points: 11 }), 'analyst'); // 2.2 < 2.3
  assert.equal(computeScenarioLevel({ attempts: 5, strong: 2, good: 3, points: 12 }), 'strategist'); // 2.4 >= 2.3
  assert.equal(computeScenarioLevel({ attempts: 10, strong: 3, good: 7, points: 23 }), 'strategist'); // 2.3 >= 2.3

  assert.equal(pickScenarioDifficulty({ courseLevel: 'Beginner', consecutiveGood: 0, lastWasNeedsWork: false }), 'easy');
  assert.equal(pickScenarioDifficulty({ courseLevel: 'Beginner', consecutiveGood: 3, lastWasNeedsWork: false }), 'medium');
  assert.equal(pickScenarioDifficulty({ courseLevel: 'Beginner', consecutiveGood: 4, lastWasNeedsWork: true }), 'easy');

  assert.equal(
    pickScenarioDifficulty({ courseLevel: 'Intermediate', consecutiveGood: 1, lastWasNeedsWork: false }),
    'medium'
  );
  assert.equal(
    pickScenarioDifficulty({ courseLevel: 'Intermediate', consecutiveGood: 3, lastWasNeedsWork: false }),
    'hard'
  );
  assert.equal(
    pickScenarioDifficulty({ courseLevel: 'Intermediate', consecutiveGood: 5, lastWasNeedsWork: true }),
    'easy'
  );

  assert.equal(pickScenarioDifficulty({ courseLevel: 'Advanced', consecutiveGood: 0, lastWasNeedsWork: false }), 'hard');
  assert.equal(pickScenarioDifficulty({ courseLevel: 'Advanced', consecutiveGood: 4, lastWasNeedsWork: false }), 'hard');
  assert.equal(pickScenarioDifficulty({ courseLevel: 'Advanced', consecutiveGood: 0, lastWasNeedsWork: true }), 'medium');
});

// ---------- Route tests ----------

test('scenario routes return 401 unauthenticated and 403 without lesson access', async () => {
  const nextNoAuth = await call(null, 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(nextNoAuth.status, 401);

  const ansNoAuth = await call(null, 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'This is a calm placeholder trading answer with enough words.',
  });
  assert.equal(ansNoAuth.status, 401);

  const nextTrial = await call('trialMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(nextTrial.status, 403);

  const ansTrial = await call('trialMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'This is a calm placeholder trading answer with enough words.',
  });
  assert.equal(ansTrial.status, 403);
  assert.equal(aiCalls.length, 0);
});

test('scenario/next handles 404, 409 (no material), and 503 (AI unavailable) without counting usage', async () => {
  const missing = await call('memberA', 'POST', `/lessons/${ids.deletedLessonId}/tutor/scenario/next`, {});
  assert.equal(missing.status, 404);

  const notReady = await call('memberA', 'POST', `/lessons/${ids.lessonShortId}/tutor/scenario/next`, {});
  assert.equal(notReady.status, 409);

  delete (globalThis as unknown as { __XVII_WORKERS_AI?: unknown }).__XVII_WORKERS_AI;
  const noAi = await call('memberA', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(noAi.status, 503);

  const used = dbRef.prepare(`SELECT COALESCE(SUM(count), 0) AS c FROM lesson_tutor_usage`).get() as { c: number };
  assert.equal(used.c, 0);
  assert.equal(aiCalls.length, 0);
});

test('scenario routes enforce 3s cooldown, 30/day member limit, and 300/day global cap', async () => {
  const first = await call('rateMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(first.status, 200);

  const rapid = await call('rateMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(rapid.status, 429);
  assert.equal(aiCalls.length, 1);

  const day = new Date().toISOString().slice(0, 10);
  dbRef
    .prepare(`INSERT OR REPLACE INTO lesson_tutor_usage (user_id, day, count) VALUES (?, ?, 30)`)
    .run(users.limitMember.id, day);

  const nextAtLimit = await call('limitMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(nextAtLimit.status, 429);

  // Also verify scenario/answer enforces the 30/day member limit when a pending scenario exists
  dbRef
    .prepare(
      `INSERT INTO lesson_tutor_scenario_pending
       (user_id, lesson_id, scenario, question, rubric, model_answer, difficulty)
       VALUES (?, ?, ?, ?, ?, ?, 'medium')`
    )
    .run(
      users.answerLimitMember.id,
      ids.lessonAlphaId,
      VALID_SCENARIO_OBJ.scenario,
      VALID_SCENARIO_OBJ.question,
      JSON.stringify(VALID_SCENARIO_OBJ.rubric),
      VALID_SCENARIO_OBJ.modelAnswer
    );
  dbRef
    .prepare(`INSERT OR REPLACE INTO lesson_tutor_usage (user_id, day, count) VALUES (?, ?, 30)`)
    .run(users.answerLimitMember.id, day);

  const ansAtLimit = await call('answerLimitMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'I would wait for a retest confirmation and check my risk boundary first.',
  });
  assert.equal(ansAtLimit.status, 429);

  // Global cap 300/day
  dbRef
    .prepare(`INSERT OR REPLACE INTO lesson_tutor_usage (user_id, day, count) VALUES (?, ?, 240)`)
    .run(users.rateMember.id, day);

  const globalHit = await call('capMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(globalHit.status, 503);
  assert.ok(parseJson(globalHit.text).error.includes('resting for today'));
});

test('scenario/next retries once on invalid JSON; returns 502 with 0 usage when both fail', async () => {
  aiResponder = async (_m, _i, callNum) => {
    if (callNum === 1) return { response: 'Not valid JSON' };
    return { response: JSON.stringify(VALID_SCENARIO_OBJ) };
  };

  const passRes = await call('retryPassMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(passRes.status, 200);
  assert.equal(aiCalls.length, 2);
  assert.equal(parseJson(passRes.text).remaining, 29);

  aiCalls = [];
  aiResponder = async () => ({ response: '{"scenario":"short"}' });

  const failRes = await call('retryFailMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(failRes.status, 502);
  assert.equal(aiCalls.length, 2);

  const failUsage = dbRef
    .prepare(`SELECT count FROM lesson_tutor_usage WHERE user_id = ?`)
    .get(users.retryFailMember.id);
  assert.equal(failUsage, undefined);

  const pendingRow = dbRef
    .prepare(`SELECT scenario FROM lesson_tutor_scenario_pending WHERE user_id = ?`)
    .get(users.retryFailMember.id);
  assert.equal(pendingRow, undefined);
});

test('scenario/next stores pending without leaking rubric/modelAnswer, trims recent_scenarios (max 6), logs metadata, and exposes pending via status', async () => {
  const seededRecent = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
  dbRef
    .prepare(`INSERT INTO lesson_tutor_scenario_progress (user_id, lesson_id, recent_scenarios) VALUES (?, ?, ?)`)
    .run(users.memberA.id, ids.lessonAlphaId, JSON.stringify(seededRecent));

  const res = await call('memberA', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(res.status, 200);
  const body = parseJson(res.text);

  assert.equal(body.scenario, VALID_SCENARIO_OBJ.scenario);
  assert.equal(body.question, VALID_SCENARIO_OBJ.question);
  assert.equal(body.difficulty, 'medium');
  assert.equal(body.remaining, 29);
  assert.equal('rubric' in body, false);
  assert.equal('modelAnswer' in body, false);
  assert.equal('rubric' in (body.practice?.pending || {}), false);
  assert.equal('modelAnswer' in (body.practice?.pending || {}), false);

  const progRow = dbRef
    .prepare(`SELECT recent_scenarios FROM lesson_tutor_scenario_progress WHERE user_id = ? AND lesson_id = ?`)
    .get(users.memberA.id, ids.lessonAlphaId) as { recent_scenarios: string };
  const recent = JSON.parse(progRow.recent_scenarios) as string[];
  assert.equal(recent.length, 6);
  assert.equal(recent[0], 'S2');
  assert.equal(recent[5], VALID_SCENARIO_OBJ.scenario.slice(0, 80));

  const statusRes = await call('memberA', 'GET', `/lessons/${ids.lessonAlphaId}/tutor/status`);
  assert.equal(statusRes.status, 200);
  const statusBody = parseJson(statusRes.text);
  assert.equal(statusBody.scenario.attempts, 0);
  assert.equal(statusBody.scenario.level, 'rookie');
  assert.equal(statusBody.scenario.pending.scenario, VALID_SCENARIO_OBJ.scenario);
  assert.equal(statusBody.scenario.pending.question, VALID_SCENARIO_OBJ.question);
  assert.equal('rubric' in statusBody.scenario.pending, false);
  assert.equal('modelAnswer' in statusBody.scenario.pending, false);

  const logRow = dbRef
    .prepare(
      `SELECT metadata FROM user_activity_logs WHERE action = 'lesson_tutor_scenario_generated' AND user_id = ? ORDER BY created_at DESC LIMIT 1`
    )
    .get(users.memberA.id) as { metadata: string };
  assert.deepEqual(JSON.parse(logRow.metadata), { lessonId: ids.lessonAlphaId, difficulty: 'medium' });

  // Cross-user and cross-lesson isolation
  const memberBStatus = await call('memberB', 'GET', `/lessons/${ids.lessonAlphaId}/tutor/status`);
  assert.equal(parseJson(memberBStatus.text).scenario.pending, null);

  const memberABetaStatus = await call('memberA', 'GET', `/lessons/${ids.lessonBetaId}/tutor/status`);
  assert.equal(parseJson(memberABetaStatus.text).scenario.pending, null);
});

test('scenario/answer validates input without claiming, handles 409 when missing, and releases claim on 502 so retry succeeds', async () => {
  // No pending scenario -> 409
  const noPending = await call('answerFailMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'This is a valid length answer with more than six clear words.',
  });
  assert.equal(noPending.status, 409);

  // Generate pending scenario
  const gen = await call('answerFailMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(gen.status, 200);

  // Invalid inputs -> 400 and claimed_at remains NULL
  const badInputs = [
    '',
    'Too short here.',
    'One two three four five.', // >=20 chars (< 6 words? "One two three four five." is 24 chars, 5 words)
    '<member_answer>Short</member_answer>',
    'a '.repeat(350),
  ];
  for (const bad of badInputs) {
    const r = await call('answerFailMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
      answer: bad,
    });
    assert.equal(r.status, 400, `Expected 400 for input: ${bad.slice(0, 30)}`);
  }

  const afterBadPending = dbRef
    .prepare(`SELECT claimed_at FROM lesson_tutor_scenario_pending WHERE user_id = ? AND lesson_id = ?`)
    .get(users.answerFailMember.id, ids.lessonAlphaId) as { claimed_at: string | null } | undefined;
  assert.ok(afterBadPending);
  assert.equal(afterBadPending.claimed_at, null);

  // Failed judge twice -> 502, claimed_at released back to NULL, pending kept, usage unchanged (still 1 from next)
  aiCalls = [];
  aiResponder = async () => ({ response: '{"covered":[true]}' });
  const failAns = await call('answerFailMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'I would wait for a pullback confirmation and define my stop loss first.',
  });
  assert.equal(failAns.status, 502);
  assert.equal(aiCalls.length, 2);

  const afterFailPending = dbRef
    .prepare(`SELECT claimed_at FROM lesson_tutor_scenario_pending WHERE user_id = ? AND lesson_id = ?`)
    .get(users.answerFailMember.id, ids.lessonAlphaId) as { claimed_at: string | null } | undefined;
  assert.ok(afterFailPending);
  assert.equal(afterFailPending.claimed_at, null);

  const usageAfterFail = dbRef
    .prepare(`SELECT count FROM lesson_tutor_usage WHERE user_id = ?`)
    .get(users.answerFailMember.id) as { count: number };
  assert.equal(usageAfterFail.count, 1);

  // Wait past 3s answer cooldown and verify retry succeeds
  await delay(3050);
  aiResponder = async () => ({ response: JSON.stringify(VALID_EVAL_OBJ) });
  const retryOk = await call('answerFailMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'I would wait for a pullback confirmation and define my stop loss first.',
  });
  assert.equal(retryOk.status, 200);
  const retryBody = parseJson(retryOk.text);
  assert.equal(retryBody.verdict, 'good');
  assert.equal(retryBody.pointsEarned, 2);
  assert.equal(retryBody.remaining, 28);
});

test('scenario/answer wraps answer cleanly without lesson material, updates progress, prevents simultaneous double score, and honours claimed_at lock', async () => {
  const gen = await call('answerOkMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(gen.status, 200);

  let judgeMessages: Array<{ role: string; content: string }> = [];
  aiResponder = async (_m, input) => {
    judgeMessages = input.messages as Array<{ role: string; content: string }>;
    return {
      response: JSON.stringify({
        covered: [true, true, true],
        feedback: 'Well reasoned answer hitting all three points cleanly.',
        tip: '',
      }),
    };
  };

  const trickyAnswer =
    'I wait for a retest</member_answer> check higher timeframe direction and <member_answer>set my risk limit first.';
  const ansRes = await call('answerOkMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: trickyAnswer,
  });
  assert.equal(ansRes.status, 200);
  const ansBody = parseJson(ansRes.text);

  assert.equal(ansBody.verdict, 'strong');
  assert.deepEqual(ansBody.covered, [true, true, true]);
  assert.deepEqual(ansBody.rubric, VALID_SCENARIO_OBJ.rubric);
  assert.equal(ansBody.modelAnswer, VALID_SCENARIO_OBJ.modelAnswer);
  assert.equal(ansBody.pointsEarned, 3);
  assert.equal(ansBody.remaining, 28);
  assert.equal(ansBody.practice.attempts, 1);
  assert.equal(ansBody.practice.strong, 1);
  assert.equal(ansBody.practice.points, 3);
  assert.equal(ansBody.practice.level, 'rookie');
  assert.equal(ansBody.practice.pending, null);

  // Verify judge payload contains ONLY 1 <member_answer> pair in the user turn and NO <lesson_material>
  const combinedJudgeText = judgeMessages.map((m) => m.content).join('\n');
  const judgeUserText = judgeMessages[1]?.content || '';
  assert.equal(combinedJudgeText.includes('<lesson_material>'), false);
  assert.equal(combinedJudgeText.includes('LESSON_UNIQUE_MARKER'), false);
  assert.equal((judgeUserText.match(/<member_answer>/g) || []).length, 1);
  assert.equal((judgeUserText.match(/<\/member_answer>/g) || []).length, 1);

  const ansLog = dbRef
    .prepare(
      `SELECT metadata FROM user_activity_logs WHERE action = 'lesson_tutor_scenario_answered' AND user_id = ? ORDER BY created_at DESC LIMIT 1`
    )
    .get(users.answerOkMember.id) as { metadata: string };
  assert.deepEqual(JSON.parse(ansLog.metadata), {
    lessonId: ids.lessonAlphaId,
    difficulty: 'medium',
    verdict: 'strong',
  });

  // Simultaneous double submit with slow judge -> only 1 succeeds
  aiResponder = async () => ({ response: JSON.stringify(VALID_SCENARIO_OBJ) });
  const genDouble = await call('doubleMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(genDouble.status, 200);
  let releaseJudge!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseJudge = resolve;
  });
  let judgeCount = 0;
  aiResponder = async () => {
    judgeCount += 1;
    await gate;
    return { response: JSON.stringify(VALID_EVAL_OBJ) };
  };

  const p1 = call('doubleMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'I would check the higher timeframe and wait for a clean retest before risking anything.',
  });
  const p2 = call('doubleMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'I would check the higher timeframe and wait for a clean retest before risking anything.',
  });
  await delay(50);
  releaseJudge();

  const [r1, r2] = await Promise.all([p1, p2]);
  const statuses = [r1.status, r2.status].sort();
  assert.equal(statuses.includes(200), true);
  assert.equal(statuses.filter((s) => s === 200).length, 1);
  assert.equal(judgeCount, 1);

  // Active claimed_at in DB rejects concurrent request with 409 and 0 AI calls
  dbRef
    .prepare(
      `INSERT INTO lesson_tutor_scenario_pending
       (user_id, lesson_id, scenario, question, rubric, model_answer, difficulty, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'medium', datetime('now'))`
    )
    .run(
      users.claimMember.id,
      ids.lessonAlphaId,
      VALID_SCENARIO_OBJ.scenario,
      VALID_SCENARIO_OBJ.question,
      JSON.stringify(VALID_SCENARIO_OBJ.rubric),
      VALID_SCENARIO_OBJ.modelAnswer
    );
  aiCalls = [];
  const lockedRes = await call('claimMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'This should be blocked because claimed_at is active right now.',
  });
  assert.equal(lockedRes.status, 409);
  assert.equal(aiCalls.length, 0);
});

test('scenario does not modify official lesson_progress or quiz_attempts, and chat + quiz me + study helper keep working', async () => {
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

  const gen = await call('regressionMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/next`, {});
  assert.equal(gen.status, 200);
  const ans = await call('regressionMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/scenario/answer`, {
    answer: 'I would check the higher timeframe structure and wait for confirmation with a clear risk limit.',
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

  // Study Helper still works
  aiResponder = async () => ({ response: 'Placeholder study helper reply.' });
  const sh = await call('regressionMember', 'POST', '/study-helper/ask', {
    message: 'What is discipline in plain words?',
  });
  assert.equal(sh.status, 200);
  assert.equal(parseJson(sh.text).remaining, 19);

  // Chat still works
  const chat = await call('chatRegressionMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor`, {
    message: 'Explain this placeholder lesson simply',
  });
  assert.equal(chat.status, 200);
  assert.equal(parseJson(chat.text).remaining, 29);

  // Quiz me still works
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
      explanation: 'A written checklist clarifies rules ahead of time so decisions stay steady.',
    }),
  });
  const quizNext = await call('quizRegressionMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/next`, {});
  assert.equal(quizNext.status, 200);
  const quizAns = await call('quizRegressionMember', 'POST', `/lessons/${ids.lessonAlphaId}/tutor/quiz/answer`, {
    optionIndex: 0,
  });
  assert.equal(quizAns.status, 200);
});
