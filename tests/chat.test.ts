// Chat & live classes tests. Run: npm test (node:test via tsx, no extra packages).
// Uses a throwaway SQLite DB in a temp dir; never touches production or Supabase.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-chat-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
const users: Record<string, { id: string; roleSlug: string; permissions: string[] }> = {};

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  initDatabase();
  const express = (await import('express')).default;
  const { createChatRouter } = await import('../server/chat/routes.ts');
  const mk = (key: string, role: string, perms: string[], name: string) => {
    const id = uid();
    db.prepare(
      "INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, password_hash, account_status, created_at) VALUES (?, ?, ?, ?, ?, 'x', 'active', '2020-01-01 00:00:00')"
    ).run(id, 'role-' + role, name, '+26097' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0'), key + '@example.test');
    users[key] = { id, roleSlug: role, permissions: perms };
    return id;
  };
  const memberId = mk('member', 'member', [], 'Test Member');
  mk('expired', 'member', [], 'Expired Member');
  const paidId = mk('paid', 'member', [], 'Paid Member');
  db.prepare(`INSERT INTO subscriptions (id, user_id, plan_id, status, start_date, end_date) VALUES (?, ?, 'plan-standard', 'active', datetime('now'), ?)`).run(uid(), paidId, new Date(Date.now() + 20 * 86400000).toISOString());
  const pendId = mk('pending', 'member', [], 'Pending Payment Member');
  db.prepare(`INSERT INTO payments (id, user_id, plan_id, reference, provider_name, payment_method, base_amount_zmw, total_amount_zmw, status, refund_policy_version, projected_end_date, expires_at) VALUES (?, ?, 'plan-standard', 'TEST-PENDING', 'mock', 'mtn_money', 350, 350, 'pending', '1', datetime('now'), datetime('now', '+1 day'))`).run(uid(), pendId);
  mk('mentor', 'staff', ['chat.live_classes', 'chat.moderate'], 'Test Mentor');
  mk('dev', 'developer', [], 'Test Dev');
  db.prepare("INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at) VALUES (?, ?, 'tier-free-trial', 'trialing', datetime('now'), ?)").run(
    uid(),
    memberId,
    new Date(Date.now() + 10 * 86400000).toISOString()
  );

  const app = express();
  app.use(express.json());
  const auth = (req: any, res: any, next: any) => {
    const u = users[String(req.headers['x-test-user'] || '')];
    if (!u) return res.status(401).json({ error: 'no auth' });
    req.authUser = { id: u.id, sessionId: 's', roleSlug: u.roleSlug, roleName: u.roleSlug, permissions: u.permissions };
    next();
  };
  const perm = (code: string) => (req: any, res: any, next: any) =>
    req.authUser.roleSlug === 'developer' || req.authUser.permissions.includes(code) ? next() : res.status(403).json({ error: 'perm' });
  const dev = (req: any, res: any, next: any) => (req.authUser.roleSlug === 'developer' ? next() : res.status(403).json({ error: 'dev' }));
  app.use('/api', createChatRouter({ requireAuth: auth, requirePermission: perm, requireDeveloper: dev }));
  await new Promise<void>((r) => {
    server = app.listen(0, () => r());
  });
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api';
});

after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(user: string, method: string, p: string, body?: unknown) {
  const r = await fetch(base + p, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-user': user },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

test('filter: blocks phone numbers, links, flags profanity, allows prices', async () => {
  const { evaluateMessageSafety, containsPhoneNumber } = await import('../server/chat/filter.ts');
  const m = (body: string) => evaluateMessageSafety({ body, userId: 'x', roleSlug: 'member' }).action;
  assert.equal(m('call me on 0977 123 456'), 'block');
  assert.equal(m('+260 96 1234567 whatsapp'), 'block');
  assert.equal(m('join https://t.me/scamgroup'), 'block');
  assert.equal(m('check www.example.com'), 'held');
  assert.equal(m('send me your pin for the bonus'), 'held');
  assert.equal(m('this is shit'), 'flagged');
  assert.equal(m('EURUSD buy at 1.08500 SL 1.08200 on 2026-12-14 10:30'), 'allow');
  assert.equal(containsPhoneNumber('Gold at 2650.45 target 2700'), false);
  assert.equal(evaluateMessageSafety({ body: 'see https://xvii.example/lesson', userId: 's', roleSlug: 'staff' }).action, 'allow');
});

test('filter: signed attachment tokens and image sniffing', async () => {
  const f = await import('../server/chat/filter.ts');
  const tok = f.createSignedChatAttachmentToken('att1', 'u1', 60);
  assert.deepEqual(f.verifySignedChatAttachmentToken(tok, 'att1'), { valid: true, userId: 'u1' });
  assert.equal(f.verifySignedChatAttachmentToken(tok, 'att2').valid, false);
  assert.equal(f.verifySignedChatAttachmentToken(tok + 'x', 'att1').valid, false);
  assert.equal(f.sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/png');
  assert.equal(f.sniffImageMime(new TextEncoder().encode('<svg onload=alert(1)></svg>')), null);
  const r = await f.scanAndStorePrivateChatImage({ userId: 'u', originalFilename: 'a.svg', mimeType: 'image/svg+xml', base64Data: btoa('<svg></svg>xxxxxxxx'), maxMb: 5 });
  assert.equal(r.ok, false);
});

test('member flow: rules + display name gate, post, moderation, report', async () => {
  let r = await call('member', 'GET', '/chat/rooms');
  assert.equal(r.status, 200);
  const slugs = r.json.rooms.map((x: any) => x.slug);
  assert.ok(slugs.includes('general'));
  assert.ok(!slugs.includes('staff-room'), 'members must not see staff room');
  assert.ok(!slugs.includes('premium-desk'), 'trial member must not see premium room');

  r = await call('expired', 'GET', '/chat/rooms');
  assert.equal(r.json.rooms.length, 0, 'expired member sees no rooms');

  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'hello' });
  assert.equal(r.status, 403);
  assert.equal((await call('member', 'PUT', '/chat/display-name', { displayName: 'XVII_Admin' })).status, 400);
  assert.equal((await call('member', 'PUT', '/chat/display-name', { displayName: 'zed_trader' })).status, 200);
  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'hello' });
  assert.equal(r.status, 403, 'rules not accepted yet');
  assert.equal((await call('member', 'POST', '/chat/rules/accept')).status, 200);

  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'Hello traders 👋', clientMessageId: 'c1' });
  assert.equal(r.status, 201);
  const msgId = r.json.message.id;
  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'Hello traders 👋', clientMessageId: 'c1' });
  assert.equal(r.json.idempotentReplay, true);
  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'Hello traders 👋' });
  assert.equal(r.status, 429, 'duplicate within 60s blocked');

  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'call 0977123456' });
  assert.equal(r.status, 403);
  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'guaranteed profit, inbox me' });
  assert.equal(r.status, 201);
  assert.equal(r.json.heldForReview, true);

  assert.equal((await call('member', 'POST', '/chat/rooms/room-announcements/messages', { body: 'hi all' })).status, 403);

  r = await call('member', 'GET', '/chat/rooms/room-general/messages');
  assert.equal(r.status, 200);
  assert.ok(r.json.messages.some((m: any) => m.id === msgId));

  assert.equal((await call('member', 'POST', '/chat/messages/' + msgId + '/reactions', { emoji: '🔥' })).json.toggled, true);
  assert.equal((await call('member', 'POST', '/chat/messages/' + msgId + '/report', { reasonCategory: 'spam' })).status, 201);

  r = await call('mentor', 'GET', '/chat/mod/queue');
  assert.equal(r.status, 200);
  assert.equal(r.json.heldMessages.length, 1);
  assert.equal(r.json.reports.length, 1);
  assert.equal((await call('member', 'GET', '/chat/mod/queue')).status, 403);

  assert.equal((await call('mentor', 'POST', '/chat/mod/bans', { userId: users.member.id, banType: 'timeout', durationMinutes: 10, reason: 'cool down' })).status, 201);
  r = await call('member', 'POST', '/chat/rooms/room-general/messages', { body: 'am I muted?' });
  assert.equal(r.status, 403);
});

test('live classes: schedule with free Jitsi room, join window, attendance, Q&A', async () => {
  const startsAt = new Date(Date.now() + 5 * 60_000).toISOString();
  let r = await call('member', 'POST', '/chat/live-classes', { title: 'Risk management', startsAt });
  assert.equal(r.status, 403, 'members cannot schedule');
  r = await call('mentor', 'POST', '/chat/live-classes', { title: 'Risk management', startsAt, streamProvider: 'cloudflare_stream_live' });
  assert.equal(r.status, 201);
  const id = r.json.id;
  const later = await call('mentor', 'POST', '/chat/live-classes', { title: 'Next week', startsAt: new Date(Date.now() + 7 * 86400000).toISOString() });

  r = await call('mentor', 'GET', '/chat/live-classes');
  const lc = r.json.liveClasses.find((x: any) => x.id === id);
  assert.equal(lc.stream.provider, 'jitsi', 'paid provider stays off');
  assert.match(lc.stream.joinUrl, /^https:\/\/meet\.jit\.si\/XVII-Riskmanagement-[0-9a-f]{16}$/);

  r = await call('member', 'GET', '/chat/live-classes');
  const nextWeek = r.json.liveClasses.find((x: any) => x.id === later.json.id);
  assert.equal(nextWeek.stream.joinUrl, null, 'join link hidden until 15 min before');
  assert.equal((await call('paid', 'POST', '/chat/live-classes/' + later.json.id + '/join')).status, 409);

  let lr = await call('member', 'POST', '/chat/live-classes/' + id + '/join');
  assert.equal(lr.status, 403, 'trial member cannot join video rooms');
  assert.match(lr.json.error, /paying members/);
  assert.equal((await call('pending', 'POST', '/chat/live-classes/' + id + '/join')).status, 403, 'pending payment (no paid subscription) blocked');
  assert.equal((await call('expired', 'POST', '/chat/live-classes/' + id + '/join')).status, 403);
  lr = await call('member', 'GET', '/chat/live-classes');
  assert.equal(lr.json.liveClassesLocked, true);
  assert.equal(lr.json.liveClasses.find((x: any) => x.id === id).stream.joinUrl, null, 'trial member never sees join link');
  lr = await call('paid', 'GET', '/chat/live-classes');
  assert.equal(lr.json.liveClassesLocked, false);
  lr = await call('paid', 'POST', '/chat/live-classes/' + id + '/join');
  assert.equal(lr.status, 200, 'paid member joins');
  assert.match(lr.json.joinUrl, /meet\.jit\.si/);

  r = await call('mentor', 'GET', '/chat/live-classes/' + id + '/attendance');
  assert.equal(r.json.attendance.length, 1, 'only the paid member was recorded');

  r = await call('member', 'POST', '/chat/live-classes/' + id + '/questions', { questionText: 'How big should my lot be?' });
  assert.equal(r.status, 201);
  assert.equal((await call('member', 'POST', '/chat/live-classes/questions/' + r.json.id + '/upvote')).json.upvoted, true);
  assert.equal((await call('mentor', 'PUT', '/chat/live-classes/' + id, { status: 'live' })).status, 200);
  assert.equal((await call('mentor', 'PUT', '/chat/live-classes/' + id, { status: 'completed' })).status, 200);
});

test('support chat + developer retention cleanup', async () => {
  let r = await call('member', 'POST', '/chat/support/conversations', { subject: 'Payment', message: 'My trial shows expired' });
  assert.equal(r.status, 201);
  r = await call('dev', 'GET', '/chat/support/conversations');
  assert.equal(r.json.conversations.length, 1);
  assert.equal((await call('dev', 'POST', '/chat/dev/retention-cleanup')).status, 200);
  assert.equal((await call('member', 'GET', '/chat/bootstrap')).json.rulesDocument.version, '1.0');
  assert.equal((await call('member', 'GET', '/chat/bootstrap')).json.rulesDocument.isDraftForLegalReview, false);
  assert.equal((await call('member', 'GET', '/chat/dm/conversations')).status, 200, 'DMs on by default');
  assert.equal((await call('paid', 'POST', '/chat/dm/with/' + users.member.id, { body: 'hi, call me on 0977123456' })).status, 403, 'phone blocked in DMs');
  assert.equal((await call('paid', 'POST', '/chat/dm/with/' + users.member.id, { body: 'Nice trade on gold today' })).status, 201);
  assert.equal((await call('expired', 'GET', '/chat/dm/conversations')).status, 403, 'expired cannot DM');
  assert.equal((await call('expired', 'POST', '/chat/dm/with/' + users.member.id, { body: 'hello' })).status, 403);
});
