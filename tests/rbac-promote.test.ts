// RBAC member-to-staff promotion tests. Run: npm test (node:test via tsx).
// Uses a throwaway SQLite DB in a temp dir; never touches production or Supabase.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xvii-rbac-promote-test-'));
process.chdir(tmp);
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

let server: Server;
let base = '';
let dbRef: any;
const users: Record<string, { id: string; token: string; phone: string; email: string }> = {};

before(async () => {
  const { db, initDatabase, uid } = await import('../server/db.ts');
  dbRef = db;
  initDatabase();
  const { generateSessionToken, sha256 } = await import('../server/security.ts');
  const { createFoundationRouter } = await import('../server/routes.ts');
  const express = (await import('express')).default;

  const permRows = db.prepare(`SELECT id, code FROM permissions`).all() as Array<{ id: string; code: string }>;
  const permMap = new Map(permRows.map((p) => [p.code, p.id]));

  let seq = 10;
  const mk = (key: string, role: string, perms: string[], name: string, status = 'active') => {
    seq += 1;
    const id = uid();
    const phone = `+26097${String(seq).padStart(7, '0')}`;
    const email = `${key}@example.test`;
    db.prepare(
      `INSERT INTO user_accounts (id, role_id, full_name, phone_number, google_email, nrc_number, password_hash, account_status)
       VALUES (?, ?, ?, ?, ?, ?, 'salt:hash', ?)`
    ).run(id, `role-${role}`, name, phone, email, `1000${seq}/10/1`, status);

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
       VALUES (?, ?, ?, 'fp', 'test', '127.0.0.1', 'allowed', ?)`
    ).run(uid(), id, sha256(token), new Date(Date.now() + 86_400_000).toISOString());

    users[key] = { id, token, phone, email };
    return id;
  };

  mk('dev', 'developer', [], 'Primary Developer');
  mk('adminManage', 'admin', ['staff.manage', 'kyc.review'], 'Managing Admin');
  mk('adminNoManage', 'admin', ['kyc.review'], 'Limited Admin');
  mk('staffWithManage', 'staff', ['staff.manage'], 'Staff Account');
  mk('memberOne', 'member', [], 'Chanda Mulenga');
  mk('memberTwo', 'member', [], 'Bwalya Phiri');
  mk('memberSuspended', 'member', [], 'Suspended Member', 'suspended');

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

async function call(userKey: string, method: string, p: string, body?: unknown) {
  const r = await fetch(base + p, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${users[userKey].token}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
}

test('member cannot list promotable members or promote anyone', async () => {
  const listRes = await call('memberOne', 'GET', '/rbac/promotable-members');
  assert.equal(listRes.status, 403);

  const promoteRes = await call('memberOne', 'POST', `/rbac/members/${users.memberTwo.id}/make-staff`, {
    permissionCodes: [],
  });
  assert.equal(promoteRes.status, 403);
});

test('admin without staff.manage is refused on both routes', async () => {
  const listRes = await call('adminNoManage', 'GET', '/rbac/promotable-members');
  assert.equal(listRes.status, 403);

  const promoteRes = await call('adminNoManage', 'POST', `/rbac/members/${users.memberTwo.id}/make-staff`, {
    permissionCodes: ['kyc.review'],
  });
  assert.equal(promoteRes.status, 403);
});

test('staff with staff.manage is refused because only developer/admin may promote', async () => {
  const listRes = await call('staffWithManage', 'GET', '/rbac/promotable-members');
  assert.equal(listRes.status, 403);

  const promoteRes = await call('staffWithManage', 'POST', `/rbac/members/${users.memberTwo.id}/make-staff`, {});
  assert.equal(promoteRes.status, 403);
});

test('admin cannot grant permissions they do not hold', async () => {
  const res = await call('adminManage', 'POST', `/rbac/members/${users.memberTwo.id}/make-staff`, {
    permissionCodes: ['kyc.review', 'signals.release'],
  });
  assert.equal(res.status, 403);

  const row = dbRef
    .prepare(`SELECT r.slug FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE ua.id = ?`)
    .get(users.memberTwo.id) as { slug: string };
  assert.equal(row.slug, 'member');
});

test('non-member or inactive targets and self-promotion are refused', async () => {
  const onAdmin = await call('dev', 'POST', `/rbac/members/${users.adminNoManage.id}/make-staff`, {});
  assert.equal(onAdmin.status, 400);

  const onStaff = await call('dev', 'POST', `/rbac/members/${users.staffWithManage.id}/make-staff`, {});
  assert.equal(onStaff.status, 400);

  const onDev = await call('adminManage', 'POST', `/rbac/members/${users.dev.id}/make-staff`, {});
  assert.equal(onDev.status, 400);

  const onSelf = await call('dev', 'POST', `/rbac/members/${users.dev.id}/make-staff`, {});
  assert.equal(onSelf.status, 400);

  const onSuspended = await call('dev', 'POST', `/rbac/members/${users.memberSuspended.id}/make-staff`, {});
  assert.equal(onSuspended.status, 400);

  const onMissing = await call('dev', 'POST', '/rbac/members/nonexistent-id/make-staff', {});
  assert.equal(onMissing.status, 404);
});

test('promotable-members returns only active members without sensitive fields and supports search', async () => {
  const res = await call('adminManage', 'GET', '/rbac/promotable-members?search=Chanda');
  assert.equal(res.status, 200);
  assert.equal(res.json.members.length, 1);
  const m = res.json.members[0];
  assert.equal(m.id, users.memberOne.id);
  assert.equal(m.fullName, 'Chanda Mulenga');
  assert.equal(m.nrcNumber, undefined);
  assert.equal(m.passwordHash, undefined);
  assert.equal(m.password_hash, undefined);

  const allRes = await call('adminManage', 'GET', '/rbac/promotable-members');
  assert.equal(allRes.status, 200);
  const ids = allRes.json.members.map((x: any) => x.id);
  assert.ok(!ids.includes(users.memberSuspended.id));
  assert.ok(!ids.includes(users.staffWithManage.id));
});

test('successful promotion updates role, created_by, overrides, and writes audit log', async () => {
  const promoteRes = await call('adminManage', 'POST', `/rbac/members/${users.memberOne.id}/make-staff`, {
    permissionCodes: ['kyc.review'],
  });
  assert.equal(promoteRes.status, 200);
  assert.equal(promoteRes.json.id, users.memberOne.id);
  assert.deepEqual(promoteRes.json.permissions, ['kyc.review']);

  const acc = dbRef
    .prepare(
      `SELECT ua.role_id, ua.created_by, ua.phone_number, ua.google_email, ua.password_hash
       FROM user_accounts ua WHERE ua.id = ?`
    )
    .get(users.memberOne.id) as any;
  assert.equal(acc.role_id, 'role-staff');
  assert.equal(acc.created_by, users.adminManage.id);
  assert.equal(acc.phone_number, users.memberOne.phone);
  assert.equal(acc.google_email, users.memberOne.email);
  assert.equal(acc.password_hash, 'salt:hash');

  const audit = dbRef
    .prepare(
      `SELECT actor_user_id, target_user_id, action, previous_state, new_state, reason
       FROM role_permission_audit_log WHERE target_user_id = ? AND action = 'promote_member_to_staff'`
    )
    .get(users.memberOne.id) as any;
  assert.ok(audit);
  assert.equal(audit.actor_user_id, users.adminManage.id);
  assert.equal(audit.reason, 'Promoted existing member to Staff');
  assert.deepEqual(JSON.parse(audit.previous_state), { role: 'member' });
  assert.deepEqual(JSON.parse(audit.new_state), { role: 'staff', permissions: ['kyc.review'] });

  // No longer listed as promotable member; now appears in managing Admin's staff list
  const afterList = await call('adminManage', 'GET', '/rbac/promotable-members');
  assert.ok(!afterList.json.members.some((x: any) => x.id === users.memberOne.id));

  const usersRes = await call('adminManage', 'GET', '/rbac/users');
  const promotedInTeam = usersRes.json.users.find((x: any) => x.id === users.memberOne.id);
  assert.ok(promotedInTeam);
  assert.equal(promotedInTeam.roleSlug, 'staff');
  assert.deepEqual(promotedInTeam.permissions, ['kyc.review']);
});

test('developer can promote a member with default empty permissions', async () => {
  const promoteRes = await call('dev', 'POST', `/rbac/members/${users.memberTwo.id}/make-staff`, {});
  assert.equal(promoteRes.status, 200);
  assert.deepEqual(promoteRes.json.permissions, []);

  const acc = dbRef
    .prepare(`SELECT role_id, created_by FROM user_accounts WHERE id = ?`)
    .get(users.memberTwo.id) as { role_id: string; created_by: string };
  assert.equal(acc.role_id, 'role-staff');
  assert.equal(acc.created_by, users.dev.id);
});
