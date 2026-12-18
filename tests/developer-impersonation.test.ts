// Developer View As (impersonation) security & behavior tests.
// Run: npm test (node:test via tsx). Uses a throwaway SQLite DB in a temp dir.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-impersonation-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;
let uidRef: () => string;

const users: Record<string, { id: string; token: string; sessionId: string }> = {};

async function api(
  method: string,
  urlPath: string,
  token: string,
  body?: Record<string, unknown>
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      'Idempotency-Key': `imp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  dbRef = db;
  uidRef = uid;
  initDatabase();

  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  const futureIso = new Date(Date.now() + 20 * 86_400_000).toISOString();
  const pastIso = new Date(Date.now() - 5 * 86_400_000).toISOString();

  let seq = 100;
  const mkUser = (
    key: string,
    role: 'developer' | 'admin' | 'staff' | 'member',
    name: string,
    accountStatus: 'active' | 'suspended' | 'deleted' = 'active'
  ) => {
    seq += 1;
    const id = uid();
    const sessionId = uid();
    const phone = `+26096${String(seq).padStart(7, '0')}`;
    const email = `${key}@impersonation-test.invalid`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash-secret', ?)`
    ).run(id, `role-${role}`, name, phone, email, `8800${seq}/10/1`, accountStatus);

    const token = generateSessionToken();
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-test', 'test-agent', '127.0.0.1', 'allowed', ?)`
    ).run(sessionId, id, sha256(token), futureIso);

    users[key] = { id, token, sessionId };
    return id;
  };

  mkUser('dev', 'developer', 'Primary Developer');
  mkUser('otherDev', 'developer', 'Secondary Developer');
  const adminId = mkUser('admin', 'admin', 'KYC Admin');
  mkUser('staff', 'staff', 'Support Staff');
  const memberId = mkUser('member', 'member', 'Expired Member');
  mkUser('suspendedMember', 'member', 'Suspended Member', 'suspended');
  mkUser('deletedMember', 'member', 'Deleted Member', 'deleted');

  // Grant admin ONLY kyc.review override (not security.read or developer controls)
  const kycPerm = db.prepare(`SELECT id FROM permissions WHERE code = 'kyc.review' LIMIT 1`).get() as {
    id: string;
  };
  db.prepare(
    `INSERT INTO user_permission_overrides (id, user_id, permission_id, granted, assigned_by)
     VALUES (?, ?, ?, 1, ?)`
  ).run(uid(), adminId, kycPerm.id, users.dev.id);

  // Give member an approved KYC and expired trial
  const consentId = uid();
  db.prepare(
    `INSERT INTO kyc_consents (id, user_id, consent_text_version, accepted_kyc_collection, accepted_location_collection, ip_address)
     VALUES (?, ?, '1.0', 1, 1, '127.0.0.1')`
  ).run(consentId, memberId);
  db.prepare(
    `INSERT INTO kyc_submissions (id, user_id, consent_id, full_name, nrc_number, nrc_front_path, nrc_back_path, selfie_path, status)
     VALUES (?, ?, ?, 'Expired Member', '880105/10/1', 'test/front.png', 'test/back.png', 'test/selfie.png', 'approved')`
  ).run(uid(), memberId, consentId);
  const trialTier = db.prepare(`SELECT id FROM membership_tiers WHERE slug = 'free_trial' LIMIT 1`).get() as {
    id: string;
  };
  db.prepare(
    `INSERT INTO memberships (id, user_id, tier_id, status, trial_start_at, trial_end_at)
     VALUES (?, ?, ?, 'expired', ?, ?)`
  ).run(uid(), memberId, trialTier.id, pastIso, pastIso);

  const app = express();
  app.use(express.json());
  app.use('/api', createFoundationRouter());

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      base = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('non-developers are denied on all View As endpoints and logged', async () => {
  for (const key of ['admin', 'staff', 'member']) {
    const t = users[key].token;
    const list = await api('GET', '/api/dev/impersonate/targets', t);
    assert.equal(list.status, 403, `${key} should get 403 on targets`);

    const start = await api('POST', '/api/dev/impersonate/start', t, { targetUserId: users.member.id });
    assert.equal(start.status, 403, `${key} should get 403 on start`);

    const stop = await api('POST', '/api/dev/impersonate/stop', t);
    assert.equal(stop.status, 403, `${key} should get 403 on stop`);
  }

  const attacks = dbRef
    .prepare(`SELECT COUNT(*) AS cnt FROM attack_logs WHERE rule_triggered = 'privilege_escalation'`)
    .get() as { cnt: number };
  assert.ok(attacks.cnt >= 9, 'expected privilege_escalation attack logs for denied attempts');
});

test('developer target list excludes developers, inactive accounts, and sensitive fields', async () => {
  const res = await api('GET', '/api/dev/impersonate/targets', users.dev.token);
  assert.equal(res.status, 200);
  const ids = res.data.targets.map((t: any) => t.id);

  assert.ok(ids.includes(users.admin.id));
  assert.ok(ids.includes(users.staff.id));
  assert.ok(ids.includes(users.member.id));
  assert.ok(!ids.includes(users.dev.id));
  assert.ok(!ids.includes(users.otherDev.id));
  assert.ok(!ids.includes(users.suspendedMember.id));
  assert.ok(!ids.includes(users.deletedMember.id));

  for (const t of res.data.targets) {
    assert.equal('passwordHash' in t, false);
    assert.equal('password_hash' in t, false);
    assert.equal('nrcNumber' in t, false);
    assert.equal('nrc_number' in t, false);
    assert.equal('phoneNumber' in t, false);
    assert.equal('phone_number' in t, false);
    assert.equal('token_hash' in t, false);
  }
});

test('developer cannot impersonate self, another developer, missing, suspended, or deleted users', async () => {
  const selfRes = await api('POST', '/api/dev/impersonate/start', users.dev.token, { targetUserId: users.dev.id });
  assert.equal(selfRes.status, 400);

  const otherDevRes = await api('POST', '/api/dev/impersonate/start', users.dev.token, { targetUserId: users.otherDev.id });
  assert.equal(otherDevRes.status, 403);

  const missingRes = await api('POST', '/api/dev/impersonate/start', users.dev.token, { targetUserId: 'does-not-exist' });
  assert.equal(missingRes.status, 404);

  const suspendedRes = await api('POST', '/api/dev/impersonate/start', users.dev.token, { targetUserId: users.suspendedMember.id });
  assert.equal(suspendedRes.status, 400);

  const deletedRes = await api('POST', '/api/dev/impersonate/start', users.dev.token, { targetUserId: users.deletedMember.id });
  assert.equal(deletedRes.status, 400);
});

test('developer can impersonate member, switch to admin, enforce scoped permissions, and exit cleanly', async () => {
  // Start impersonating expired member
  const startMember = await api('POST', '/api/dev/impersonate/start', users.dev.token, {
    targetUserId: users.member.id,
  });
  assert.equal(startMember.status, 200);
  assert.equal(startMember.data.user.id, users.member.id);
  assert.equal(startMember.data.user.roleSlug, 'member');
  assert.equal(startMember.data.user.impersonation?.active, true);
  assert.equal(startMember.data.user.impersonation?.actorUserId, users.dev.id);
  assert.equal(startMember.data.user.membership?.status, 'expired');

  // /auth/me reflects impersonated member
  const meMember = await api('GET', '/api/auth/me', users.dev.token);
  assert.equal(meMember.status, 200);
  assert.equal(meMember.data.user.id, users.member.id);
  assert.equal(meMember.data.user.impersonation?.active, true);

  // While impersonating a member, Developer-only routes return 403
  const devSwitch = await api('PUT', '/api/dev/subscription-switch', users.dev.token, { enforced: false });
  assert.equal(devSwitch.status, 403);
  const createAdmin = await api('POST', '/api/rbac/admins', users.dev.token, {});
  assert.equal(createAdmin.status, 403);

  // location/check while impersonating does not corrupt the Developer session
  const loc = await api('POST', '/api/location/check', users.dev.token, { permissionRefused: true });
  assert.equal(loc.status, 200);
  const devSess = dbRef
    .prepare(`SELECT last_location_status FROM user_sessions WHERE id = ?`)
    .get(users.dev.sessionId) as { last_location_status: string };
  assert.equal(devSess.last_location_status, 'allowed');

  // Switch directly from member to scoped admin
  const startAdmin = await api('POST', '/api/dev/impersonate/start', users.dev.token, {
    targetUserId: users.admin.id,
  });
  assert.equal(startAdmin.status, 200);
  assert.equal(startAdmin.data.user.id, users.admin.id);
  assert.equal(startAdmin.data.user.roleSlug, 'admin');
  assert.equal(startAdmin.data.user.impersonation?.active, true);

  // Admin can access kyc.review route
  const kyc = await api('GET', '/api/kyc/submissions', users.dev.token);
  assert.equal(kyc.status, 200);

  // Admin cannot access security.read route they don't have
  const sec = await api('GET', '/api/security/overview', users.dev.token);
  assert.equal(sec.status, 403);

  // Exit View As -> restores Developer session
  const stopRes = await api('POST', '/api/dev/impersonate/stop', users.dev.token);
  assert.equal(stopRes.status, 200);
  assert.equal(stopRes.data.user.id, users.dev.id);
  assert.equal(stopRes.data.user.roleSlug, 'developer');
  assert.equal(stopRes.data.user.impersonation, null);

  const meDev = await api('GET', '/api/auth/me', users.dev.token);
  assert.equal(meDev.status, 200);
  assert.equal(meDev.data.user.id, users.dev.id);
  assert.equal(meDev.data.user.impersonation, null);

  // Audit logs recorded with real developer as actor
  const startLogs = dbRef
    .prepare(
      `SELECT COUNT(*) AS cnt FROM role_permission_audit_log
       WHERE action = 'developer_impersonation_started' AND actor_user_id = ?`
    )
    .get(users.dev.id) as { cnt: number };
  const stopLogs = dbRef
    .prepare(
      `SELECT COUNT(*) AS cnt FROM role_permission_audit_log
       WHERE action = 'developer_impersonation_stopped' AND actor_user_id = ?`
    )
    .get(users.dev.id) as { cnt: number };
  assert.equal(startLogs.cnt, 2);
  assert.equal(stopLogs.cnt, 1);
});

test('expired impersonation row automatically cleans up and falls back to Developer', async () => {
  const start = await api('POST', '/api/dev/impersonate/start', users.dev.token, {
    targetUserId: users.member.id,
  });
  assert.equal(start.status, 200);

  const expiredAt = new Date(Date.now() - 60_000).toISOString();
  dbRef
    .prepare(`UPDATE developer_impersonations SET expires_at = ? WHERE session_id = ?`)
    .run(expiredAt, users.dev.sessionId);

  const me = await api('GET', '/api/auth/me', users.dev.token);
  assert.equal(me.status, 200);
  assert.equal(me.data.user.id, users.dev.id);
  assert.equal(me.data.user.roleSlug, 'developer');
  assert.equal(me.data.user.impersonation, null);

  const leftover = dbRef
    .prepare(`SELECT COUNT(*) AS cnt FROM developer_impersonations WHERE session_id = ?`)
    .get(users.dev.sessionId) as { cnt: number };
  assert.equal(leftover.cnt, 0);
});

test('logout clears active impersonation row and revokes session', async () => {
  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const tempToken = generateSessionToken();
  const tempSessionId = uidRef();
  dbRef
    .prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, device_fingerprint, user_agent, ip_address, last_location_status, expires_at)
       VALUES (?, ?, ?, 'fp-tmp', 'test-agent', '127.0.0.1', 'allowed', ?)`
    )
    .run(tempSessionId, users.dev.id, sha256(tempToken), new Date(Date.now() + 3600_000).toISOString());

  const start = await api('POST', '/api/dev/impersonate/start', tempToken, {
    targetUserId: users.member.id,
  });
  assert.equal(start.status, 200);

  const logout = await api('POST', '/api/auth/logout', tempToken);
  assert.equal(logout.status, 200);

  const leftover = dbRef
    .prepare(`SELECT COUNT(*) AS cnt FROM developer_impersonations WHERE session_id = ?`)
    .get(tempSessionId) as { cnt: number };
  assert.equal(leftover.cnt, 0);

  const afterLogout = await api('GET', '/api/auth/me', tempToken);
  assert.equal(afterLogout.status, 401);
});
