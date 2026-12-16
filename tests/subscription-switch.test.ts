// Developer-only "Subscriptions enforcement" master switch tests.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-sub-switch-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;
let switchMod: typeof import('../server/subscription-switch.ts');
let lessonsSvc: typeof import('../server/lessons/service.ts');
let signalsSvc: typeof import('../server/signals/service.ts');
let chatSvc: typeof import('../server/chat/service.ts');
let paymentsSvc: typeof import('../server/payments/service.ts');

const users: Record<string, { id: string; token: string }> = {};
const ids = {
  courseId: 'course-switch-test',
  moduleId: 'mod-switch-test',
  lessonId: 'lesson-switch-test',
  signalId: 'sig-switch-test',
  liveClassId: 'live-switch-test',
};

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  dbRef = db;
  initDatabase();

  switchMod = await import('../server/subscription-switch.ts');
  lessonsSvc = await import('../server/lessons/service.ts');
  signalsSvc = await import('../server/signals/service.ts');
  chatSvc = await import('../server/chat/service.ts');
  paymentsSvc = await import('../server/payments/service.ts');

  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  let seq = 200;
  const mk = (key: string, role: string, name: string, accountStatus = 'active') => {
    seq += 1;
    const id = uid();
    const phone = `+26097${String(seq).padStart(7, '0')}`;
    const email = `${key}@switch-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', ?)`
    ).run(id, `role-${role}`, name, phone, email, `2000${seq}/10/1`, accountStatus);

    const token = generateSessionToken();
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-test', 'test-agent', '127.0.0.1', 'allowed', ?)`
    ).run(uid(), id, sha256(token), new Date(Date.now() + 86_400_000).toISOString());

    users[key] = { id, token };
    return id;
  };

  mk('dev', 'developer', 'Primary Developer');
  mk('admin', 'admin', 'Platform Admin');
  mk('staff', 'staff', 'Support Staff');
  const expiredTrialId = mk('expiredTrial', 'member', 'Expired Trial Member');
  const expiredPaidId = mk('expiredPaid', 'member', 'Expired Paid Member');
  const suspendedId = mk('suspendedMember', 'member', 'Suspended Member', 'suspended');

  const pastIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const olderIso = new Date(Date.now() - 40 * 86_400_000).toISOString();

  // Expired trial member (trial ended 10 days ago)
  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, 'tier-free-trial', 'expired', ?, ?)`
  ).run(uid(), expiredTrialId, olderIso, pastIso);

  // Expired paid subscription member
  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, 'tier-standard', 'expired', ?, ?)`
  ).run(uid(), expiredPaidId, olderIso, pastIso);
  db.prepare(
    `INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date, grace_end_date)
     VALUES (?, ?, 'plan-standard', 'expired', ?, ?, ?)`
  ).run(uid(), expiredPaidId, olderIso, pastIso, pastIso);

  // Suspended member also had an expired trial
  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, 'tier-free-trial', 'expired', ?, ?)`
  ).run(uid(), suspendedId, olderIso, pastIso);

  // Signals disclaimer acknowledgement for members so /signals/feed tests paywall directly
  for (const memberId of [expiredTrialId, expiredPaidId, suspendedId]) {
    db.prepare(
      `INSERT INTO signal_acknowledgements (id, user_id, disclaimer_version, ip_address)
       VALUES (?, ?, '1.0-draft', '127.0.0.1')`
    ).run(uid(), memberId);
  }

  // Premium-only published course + non-preview lesson (index 0 & index 1; index 1 is never auto-first-lesson preview)
  db.prepare(
    `INSERT INTO courses (id, category_id, slug, title, description, level, estimated_duration_minutes, status, published_at, allowed_plan_slugs, sort_order)
     VALUES (?, 'cat-forex-trading', 'switch-test-premium', 'Institutional Liquidity Mastery', 'Premium test course', 'Advanced', 60, 'published', datetime('now'), '["premium"]', 99)`
  ).run(ids.courseId);

  db.prepare(
    `INSERT INTO course_modules (id, course_id, title, description, sort_order)
     VALUES (?, ?, 'Module 1', 'Test module', 1)`
  ).run(ids.moduleId, ids.courseId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'intro-lesson', 'Intro Lesson', 'First', 10, '[]', 0, 1, 'published', 1)`
  ).run('lesson-switch-first', ids.courseId, ids.moduleId);

  db.prepare(
    `INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
     VALUES (?, ?, ?, 'premium-locked-lesson', 'Deep Orderflow Lesson', 'Locked when enforced', 25, '[{"id":"b1","type":"rich_text","title":"Setup","body":"Protected lesson content."}]', 0, 1, 'published', 2)`
  ).run(ids.lessonId, ids.courseId, ids.moduleId);

  // Active premium signal
  db.prepare(
    `INSERT INTO signals (id, pair, direction, order_type, entry_price, stop_loss, tp1, risk_percent, timeframe, target_plans, status, released_at, created_by)
     VALUES (?, 'EUR/USD', 'BUY', 'market', '1.0850', '1.0810', '1.0930', 1.0, 'H1', '["premium"]', 'active', datetime('now'), ?)`
  ).run(ids.signalId, users.dev.id);

  // Live class currently open (starts_at = now, status = 'live', premium only)
  db.prepare(
    `INSERT INTO scheduled_live_classes (id, host_user_id, title, description, starts_at, duration_minutes, allowed_plan_slugs, status, stream_provider, jitsi_room)
     VALUES (?, ?, 'Premium Live Desk', 'Weekly live chart breakdown', ?, 60, '["premium"]', 'live', 'jitsi', 'xvii-switch-test-room')`
  ).run(ids.liveClassId, users.dev.id, new Date().toISOString());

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

async function call(userKey: string, method: string, p: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  const r = await fetch(base + p, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${users[userKey].token}`,
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

test('defaults to enforced=true when no switch row exists and enforces normal paywall', async () => {
  assert.equal(switchMod.areSubscriptionsEnforced(), true);

  const memberStatus = await call('expiredTrial', 'GET', '/app/subscription-status');
  assert.equal(memberStatus.status, 200);
  assert.deepEqual(memberStatus.json, { enforced: true });

  const devStatus = await call('dev', 'GET', '/app/subscription-status');
  assert.equal(devStatus.status, 200);
  assert.equal(devStatus.json.enforced, true);

  // Expired trial member is locked out across lessons, signals, chat, and live classes
  const lessonPlay = await call('expiredTrial', 'GET', `/lessons/play/${ids.lessonId}`);
  assert.equal(lessonPlay.status, 403);
  assert.equal(lessonPlay.json.locked, true);

  const sigFeed = await call('expiredTrial', 'GET', '/signals/feed');
  assert.equal(sigFeed.status, 200);
  assert.equal(sigFeed.json.blocked, true);

  const chatBoot = await call('expiredTrial', 'GET', '/chat/bootstrap');
  assert.equal(chatBoot.status, 200);
  assert.equal(chatBoot.json.entitlement.isActive, false);

  const liveList = await call('expiredTrial', 'GET', '/chat/live-classes');
  assert.equal(liveList.status, 200);
  assert.equal(liveList.json.liveClassesLocked, true);

  const liveJoin = await call('expiredTrial', 'POST', `/chat/live-classes/${ids.liveClassId}/join`);
  assert.equal(liveJoin.status, 403);
  assert.equal(liveJoin.json.liveClassesLocked, true);

  // Expired paid member is also locked out
  const paidLesson = await call('expiredPaid', 'GET', `/lessons/play/${ids.lessonId}`);
  assert.equal(paidLesson.status, 403);
  assert.equal(paidLesson.json.locked, true);
});

test('only developer can toggle subscription switch and payload must be boolean', async () => {
  for (const nonDev of ['expiredTrial', 'admin', 'staff']) {
    const res = await call(nonDev, 'PUT', '/dev/subscription-switch', { enforced: false });
    assert.equal(res.status, 403, `${nonDev} must receive 403`);
  }

  const badPayload = await call('dev', 'PUT', '/dev/subscription-switch', { enforced: 'off' });
  assert.equal(badPayload.status, 400);

  const missingPayload = await call('dev', 'PUT', '/dev/subscription-switch', {});
  assert.equal(missingPayload.status, 400);

  assert.equal(switchMod.areSubscriptionsEnforced(), true);
});

test('developer turning switch OFF opens all active member features, pauses payments, preserves DB rows, and keeps suspended accounts blocked', async () => {
  const toggleOff = await call(
    'dev',
    'PUT',
    '/dev/subscription-switch',
    { enforced: false },
    { 'idempotency-key': 'switch-off-1' }
  );
  assert.equal(toggleOff.status, 200);
  assert.equal(toggleOff.json.enforced, false);
  assert.equal(toggleOff.json.updatedBy, users.dev.id);
  assert.equal(switchMod.areSubscriptionsEnforced(), false);

  // Audit log entry recorded
  const audit = dbRef
    .prepare(
      `SELECT actor_user_id, action, previous_state, new_state
       FROM role_permission_audit_log
       WHERE action = 'subscription_switch_updated'
       ORDER BY created_at DESC LIMIT 1`
    )
    .get() as any;
  assert.ok(audit);
  assert.equal(audit.actor_user_id, users.dev.id);
  assert.deepEqual(JSON.parse(audit.new_state), { enforced: false });

  // /auth/me reports subscriptionsEnforced=false and does not block by trial
  const meTrial = await call('expiredTrial', 'GET', '/auth/me');
  assert.equal(meTrial.status, 200);
  assert.equal(meTrial.json.user.subscriptionsEnforced, false);
  assert.equal(meTrial.json.user.membership.isBlockedByTrial, false);

  // Snapshot existing membership & subscription rows before running daily check job
  const memBefore = dbRef
    .prepare(`SELECT status, trial_end_at FROM memberships WHERE user_id = ?`)
    .get(users.expiredTrial.id) as { status: string; trial_end_at: string };
  const subBefore = dbRef
    .prepare(`SELECT status, end_date FROM subscriptions WHERE user_id = ?`)
    .get(users.expiredPaid.id) as { status: string; end_date: string };

  const jobResult = paymentsSvc.runDailySubscriptionCheckJob();
  assert.deepEqual(jobResult, { movedToGrace: 0, movedToExpired: 0, remindersCreated: 0 });

  const memAfter = dbRef
    .prepare(`SELECT status, trial_end_at FROM memberships WHERE user_id = ?`)
    .get(users.expiredTrial.id) as { status: string; trial_end_at: string };
  const subAfter = dbRef
    .prepare(`SELECT status, end_date FROM subscriptions WHERE user_id = ?`)
    .get(users.expiredPaid.id) as { status: string; end_date: string };
  assert.deepEqual(memAfter, memBefore);
  assert.deepEqual(subAfter, subBefore);

  // Both expired-trial and expired-paid active members gain full access
  for (const memberKey of ['expiredTrial', 'expiredPaid']) {
    const catalogue = await call(memberKey, 'GET', '/lessons/catalogue');
    assert.equal(catalogue.status, 200);
    const premCourse = catalogue.json.courses.find((c: any) => c.id === ids.courseId);
    assert.ok(premCourse);
    assert.equal(premCourse.hasFullAccess, true);

    const lessonPlay = await call(memberKey, 'GET', `/lessons/play/${ids.lessonId}`);
    assert.equal(lessonPlay.status, 200);
    assert.equal(lessonPlay.json.lesson.id, ids.lessonId);

    const sigFeed = await call(memberKey, 'GET', '/signals/feed');
    assert.equal(sigFeed.status, 200);
    assert.ok(!sigFeed.json.blocked);
    assert.ok(sigFeed.json.active.some((s: any) => s.id === ids.signalId));

    const chatBoot = await call(memberKey, 'GET', '/chat/bootstrap');
    assert.equal(chatBoot.status, 200);
    assert.equal(chatBoot.json.entitlement.isActive, true);

    const liveList = await call(memberKey, 'GET', '/chat/live-classes');
    assert.equal(liveList.status, 200);
    assert.equal(liveList.json.liveClassesLocked, false);
    assert.ok(liveList.json.liveClasses.some((c: any) => c.id === ids.liveClassId && c.canJoin === true));

    const liveJoin = await call(memberKey, 'POST', `/chat/live-classes/${ids.liveClassId}/join`);
    assert.equal(liveJoin.status, 200);
    assert.equal(liveJoin.json.ok, true);
    assert.ok(String(liveJoin.json.joinUrl || '').includes('meet.jit.si'));
  }

  // Member payment initiation is paused with friendly 409 message
  const payPaused = await call(
    'expiredTrial',
    'POST',
    '/payments/initiate',
    {
      planId: 'plan-standard',
      method: 'airtel_money',
      phoneNumber: '+260971234567',
      acceptedRefundPolicy: true,
    },
    { 'idempotency-key': 'pay-while-off-1' }
  );
  assert.equal(payPaused.status, 409);
  assert.equal(payPaused.json.error, 'Subscriptions are currently switched off. All features are open.');

  // Suspended member MUST remain blocked both at HTTP auth layer and service entitlement layer
  const suspendedHttp = await call('suspendedMember', 'GET', `/lessons/play/${ids.lessonId}`);
  assert.equal(suspendedHttp.status, 401);

  const susLessonEnt = lessonsSvc.resolveUserLearningEntitlement(users.suspendedMember.id, 'member', []);
  assert.equal(susLessonEnt.isActive, false);
  assert.equal(susLessonEnt.isExpiredOrBlocked, true);

  const susLessonCheck = lessonsSvc.checkLessonAccess({
    userId: users.suspendedMember.id,
    roleSlug: 'member',
    permissions: [],
    courseAllowedPlanSlugs: ['premium'],
    lessonIsFreePreview: false,
    isFirstLessonOfCourse: false,
    courseStatus: 'published',
    lessonStatus: 'published',
    isDeleted: false,
  });
  assert.equal(susLessonCheck.allowed, false);

  const susSigEnt = signalsSvc.resolveMemberSignalEntitlement(users.suspendedMember.id, 'member', []);
  assert.equal(susSigEnt.isActive, false);
  assert.equal(susSigEnt.isExpiredOrBlocked, true);

  assert.equal(chatSvc.canJoinLiveVideoRooms(users.suspendedMember.id, 'member', []), false);
});

test('developer turning switch back ON immediately restores paywall and re-enables payments', async () => {
  const toggleOn = await call(
    'dev',
    'PUT',
    '/dev/subscription-switch',
    { enforced: true },
    { 'idempotency-key': 'switch-on-1' }
  );
  assert.equal(toggleOn.status, 200);
  assert.equal(toggleOn.json.enforced, true);
  assert.equal(switchMod.areSubscriptionsEnforced(), true);

  const lessonPlay = await call('expiredTrial', 'GET', `/lessons/play/${ids.lessonId}`);
  assert.equal(lessonPlay.status, 403);
  assert.equal(lessonPlay.json.locked, true);

  const sigFeed = await call('expiredPaid', 'GET', '/signals/feed');
  assert.equal(sigFeed.status, 200);
  assert.equal(sigFeed.json.blocked, true);

  const chatBoot = await call('expiredTrial', 'GET', '/chat/bootstrap');
  assert.equal(chatBoot.status, 200);
  assert.equal(chatBoot.json.entitlement.isActive, false);

  const liveJoin = await call('expiredPaid', 'POST', `/chat/live-classes/${ids.liveClassId}/join`);
  assert.equal(liveJoin.status, 403);
  assert.equal(liveJoin.json.liveClassesLocked, true);

  const payResumed = await call(
    'expiredTrial',
    'POST',
    '/payments/initiate',
    {
      planId: 'plan-standard',
      method: 'airtel_money',
      phoneNumber: '+260971234567',
      acceptedRefundPolicy: true,
    },
    { 'idempotency-key': 'pay-while-on-1' }
  );
  assert.equal(payResumed.status, 201);
  assert.equal(payResumed.json.payment.status, 'pending');
});
