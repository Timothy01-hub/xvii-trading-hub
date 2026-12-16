import crypto from 'node:crypto';
import { db } from '../db.ts';
import { logActivity, logErrorToDb } from '../security.ts';
import { enqueueNotificationsForUsers } from '../notifications/service.ts';
import { resolveMemberSignalEntitlement } from '../signals/service.ts';
import { deleteChatAttachmentObjects } from './filter.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';

export interface ChatSettings {
  dmEnabled: boolean;
  aiStudyBotEnabled: boolean;
  editDeleteWindowMinutes: number;
  newMemberRestrictionDays: number;
  chatRetentionDays: number;
  deletedEvidenceRetentionDays: number;
  rateLimitMessagesPerMinute: number;
  maxAttachmentMb: number;
  testModeDeveloperOnly: boolean;
}

export function getChatSettings(): ChatSettings {
  const row = db.prepare("SELECT * FROM chat_settings WHERE key = 'default' LIMIT 1").get() as Record<string, unknown> | undefined;
  const n = (k: string, d: number) => (row && row[k] !== undefined && row[k] !== null ? Number(row[k]) : d);
  return {
    dmEnabled: Boolean(n('dm_enabled', 1)),
    aiStudyBotEnabled: Boolean(n('ai_study_bot_enabled', 0)),
    editDeleteWindowMinutes: n('edit_delete_window_minutes', 15),
    newMemberRestrictionDays: n('new_member_restriction_days', 3),
    chatRetentionDays: n('chat_retention_days', 365),
    deletedEvidenceRetentionDays: n('deleted_evidence_retention_days', 90),
    rateLimitMessagesPerMinute: n('rate_limit_messages_per_minute', 12),
    maxAttachmentMb: n('max_attachment_mb', 5),
    testModeDeveloperOnly: Boolean(n('test_mode_developer_only', 0)),
  };
}

export const COMMUNITY_RULES = {
  version: '1.0',
  title: 'XVII Community Rules',
  riskWarning:
    'SAFETY NOTICE: Staff will NEVER ask for your PIN, password, OTP or mobile money details, and will NEVER message you first asking for money. Trading forex carries a high risk of loss; nothing in chat is financial advice.',
  content: [
    '1. Be respectful. No insults, harassment, hate speech or bad language.',
    '2. No links, phone numbers, email addresses or invitations to WhatsApp/Telegram groups. Use the in-app share buttons for lessons and signals.',
    '3. No selling, account management offers, "guaranteed profit" schemes or requests for money.',
    '4. Do not impersonate staff. Staff names carry an official badge.',
    '5. Report suspicious messages with the Report button. Moderators may hide messages, mute, time out or ban members.',
    '6. Discussion is educational only and is not financial advice.',
  ].join('\n'),
  isDraftForLegalReview: false,
};

export function getCommunityRules() {
  return COMMUNITY_RULES;
}

export interface ChatEntitlement {
  planSlug: string;
  isActive: boolean;
  isNewMemberRestricted: boolean;
}

export function getEffectiveChatMemberPlan(userId: string): ChatEntitlement {
  const ent = resolveMemberSignalEntitlement(userId, 'member', []);
  const settings = getChatSettings();
  const ua = db.prepare('SELECT created_at FROM user_accounts WHERE id = ? LIMIT 1').get(userId) as { created_at: string } | undefined;
  const createdMs = ua ? new Date(String(ua.created_at).replace(' ', 'T') + (String(ua.created_at).includes('Z') ? '' : 'Z')).getTime() : Date.now();
  const ageDays = (Date.now() - createdMs) / 86_400_000;
  return {
    planSlug: ent.planSlug || 'expired',
    isActive: ent.isActive,
    isNewMemberRestricted: settings.newMemberRestrictionDays > 0 && ageDays < settings.newMemberRestrictionDays,
  };
}

export interface BanState {
  isBanned: boolean;
  isMuted: boolean;
  mutedUntil: string | null;
  banType: string | null;
  reason: string | null;
}

export function getActiveChatBanOrMute(userId: string, roomId: string | null): BanState {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare(
      "SELECT ban_type, reason, expires_at, room_id FROM chat_bans WHERE user_id = ? AND is_active = 1 AND (expires_at IS NULL OR expires_at > ?) AND (room_id IS NULL OR room_id = ?) ORDER BY created_at DESC"
    )
    .all(userId, nowIso, roomId || '') as Array<{ ban_type: string; reason: string; expires_at: string | null; room_id: string | null }>;
  const ban = rows.find((r) => r.ban_type === 'ban' || (r.ban_type === 'kick' && r.room_id));
  const mute = rows.find((r) => r.ban_type === 'timeout');
  return {
    isBanned: Boolean(ban),
    isMuted: Boolean(ban || mute),
    mutedUntil: mute?.expires_at || null,
    banType: ban?.ban_type || mute?.ban_type || null,
    reason: ban?.reason || mute?.reason || null,
  };
}

function parseJsonArray(raw: unknown): string[] {
  try {
    const v = JSON.parse(String(raw || '[]'));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function canUserAccessRoom(
  userId: string,
  roleSlug: string,
  permissions: string[],
  roomId: string
): { allowed: boolean; reason?: string; room?: Record<string, unknown> } {
  const room = db.prepare('SELECT * FROM chat_rooms WHERE id = ? AND deleted_at IS NULL LIMIT 1').get(roomId) as Record<string, unknown> | undefined;
  if (!room) return { allowed: false, reason: 'Chat room not found.' };
  const settings = getChatSettings();
  if (settings.testModeDeveloperOnly && roleSlug !== 'developer') {
    return { allowed: false, reason: 'Community chat is in developer test mode.' };
  }
  if (roleSlug !== 'member') return { allowed: true, room };
  if (room.room_type === 'staff') return { allowed: false, reason: 'Staff-only room.' };
  const ban = getActiveChatBanOrMute(userId, roomId);
  if (ban.isBanned) return { allowed: false, reason: 'You have been removed from this room by a moderator.' };
  const mem = db.prepare('SELECT removed_at FROM chat_room_members WHERE room_id = ? AND user_id = ? LIMIT 1').get(roomId, userId) as { removed_at: string | null } | undefined;
  if (mem?.removed_at) return { allowed: false, reason: 'You have been removed from this room by a moderator.' };
  const ent = getEffectiveChatMemberPlan(userId);
  if (!ent.isActive) return { allowed: false, reason: 'An active membership is required for community chat.' };
  if (areSubscriptionsEnforced()) {
    const plans = parseJsonArray(room.allowed_plan_slugs);
    if (plans.length > 0 && !plans.includes(ent.planSlug)) {
      return { allowed: false, reason: 'This room is for ' + plans.join(' / ') + ' members.' };
    }
  }
  void permissions;
  return { allowed: true, room };
}

export function logChatActivity(params: { userId: string; roomId?: string | null; eventType: string; metadata?: Record<string, unknown> }): void {
  try {
    logActivity(params.userId, 'chat_' + params.eventType, 'chat', { roomId: params.roomId || null, ...(params.metadata || {}) });
  } catch {
    // never break chat on logging
  }
}

export function escalateRepeatOffenderToDeveloper(params: { userId: string; roomId: string; reason: string; matchedRuleCount: number }): void {
  try {
    const sinceIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const cnt = db
      .prepare("SELECT COUNT(*) as cnt FROM chat_moderation_logs WHERE target_user_id = ? AND created_at > ? AND action <> 'escalated_to_developer'")
      .get(params.userId, sinceIso) as { cnt: number };
    if (Number(cnt?.cnt || 0) < 3) return;
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
    const recent = db
      .prepare("SELECT id FROM chat_moderation_logs WHERE target_user_id = ? AND action = 'escalated_to_developer' AND created_at > ? LIMIT 1")
      .get(params.userId, dayAgo);
    if (recent) return;
    db.prepare(
      "INSERT INTO chat_moderation_logs (id, actor_user_id, target_user_id, room_id, action, reason, metadata) VALUES (?, NULL, ?, ?, 'escalated_to_developer', ?, ?)"
    ).run(crypto.randomUUID(), params.userId, params.roomId === 'global' ? null : params.roomId, params.reason, JSON.stringify({ incidents7d: cnt.cnt }));
    const devs = db
      .prepare("SELECT ua.id FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE r.slug = 'developer' AND ua.account_status = 'active'")
      .all() as Array<{ id: string }>;
    const who = db.prepare('SELECT COALESCE(chat_display_name, full_name) as n FROM user_accounts WHERE id = ?').get(params.userId) as { n: string } | undefined;
    if (devs.length) {
      enqueueNotificationsForUsers({
        userIds: devs.map((d) => d.id),
        category: 'chat_support',
        title: 'Repeat chat offender: ' + (who?.n || 'member'),
        body: cnt.cnt + ' moderation incidents in 7 days. Latest: ' + params.reason.slice(0, 80),
        deepLinkTab: 'chat_cms',
        skipPushFanout: true,
      });
    }
  } catch (err) {
    logErrorToDb('chat.escalate', 'warn', String(err), null, { userId: params.userId });
  }
}

// ---------------------------------------------------------------------------
// Live classes: $0 provider = Jitsi Meet (meet.jit.si). Paid providers stay behind a switch that is OFF.
// ---------------------------------------------------------------------------
export function jitsiDomain(): string {
  return (process.env.JITSI_DOMAIN || 'meet.jit.si').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

export function paidLiveProviderEnabled(): boolean {
  return process.env.LIVE_CLASS_PAID_PROVIDER_ENABLED === 'true';
}

export function generateJitsiRoomName(title: string): string {
  const slug = String(title || 'class').replace(/[^A-Za-z0-9]+/g, '').slice(0, 24) || 'Class';
  return 'XVII-' + slug + '-' + crypto.randomBytes(8).toString('hex');
}

export function resolveLiveStreamDescriptor(row: Record<string, unknown>, opts: { revealJoinUrl?: boolean; hostAlways?: boolean } = {}) {
  const provider = String(row.stream_provider || 'jitsi');
  const status = String(row.status || 'scheduled');
  const startsMs = new Date(String(row.starts_at || '')).getTime();
  const opensSoon = Number.isFinite(startsMs) && startsMs - Date.now() <= 15 * 60_000;
  const reveal = opts.hostAlways === true || (opts.revealJoinUrl === true && (status === 'live' || (status === 'scheduled' && opensSoon)));
  let joinUrl: string | null = null;
  if (provider === 'jitsi' && row.jitsi_room) {
    joinUrl = 'https://' + jitsiDomain() + '/' + encodeURIComponent(String(row.jitsi_room));
  } else if (row.external_stream_url) {
    joinUrl = String(row.external_stream_url);
  }
  return {
    provider,
    joinUrl: reveal && status !== 'cancelled' && status !== 'completed' ? joinUrl : null,
    joinOpensAt: Number.isFinite(startsMs) ? new Date(startsMs - 15 * 60_000).toISOString() : null,
    opensInNewTab: true,
    note:
      provider === 'jitsi'
        ? 'Free Jitsi Meet room. The host signs in on Jitsi to start the meeting; members join from the link.'
        : provider === 'cloudflare_stream_live'
          ? 'Cloudflare Stream Live (paid provider, disabled unless LIVE_CLASS_PAID_PROVIDER_ENABLED=true).'
          : 'External meeting link provided by the host.',
  };
}

// ---------------------------------------------------------------------------
// Retention cleanup (runs from the scheduler and the developer console)
// ---------------------------------------------------------------------------
export function runChatRetentionCleanup(): {
  deletedMessages: number;
  purgedEvidence: number;
  expiredTimeouts: number;
  orphanAttachments: number;
} {
  const s = getChatSettings();
  const nowIso = new Date().toISOString();
  const cutoff = new Date(Date.now() - s.chatRetentionDays * 86_400_000).toISOString();
  const oldIds = db.prepare('SELECT id FROM chat_messages WHERE created_at < ? AND is_pinned = 0 LIMIT 2000').all(cutoff) as Array<{ id: string }>;
  const paths: string[] = [];
  for (const m of oldIds) {
    for (const a of db.prepare('SELECT storage_path FROM chat_attachments WHERE message_id = ?').all(m.id) as Array<{ storage_path: string }>) paths.push(a.storage_path);
    db.prepare('DELETE FROM chat_attachments WHERE message_id = ?').run(m.id);
    db.prepare('DELETE FROM chat_reactions WHERE message_id = ?').run(m.id);
    db.prepare('DELETE FROM chat_reports WHERE message_id = ?').run(m.id);
    db.prepare('UPDATE chat_moderation_logs SET message_id = NULL WHERE message_id = ?').run(m.id);
    db.prepare('UPDATE chat_messages SET reply_to_message_id = NULL WHERE reply_to_message_id = ?').run(m.id);
    db.prepare('DELETE FROM chat_messages WHERE id = ?').run(m.id);
  }
  const purged = db
    .prepare('UPDATE chat_messages SET retained_original_body = NULL, retained_until = NULL WHERE retained_until IS NOT NULL AND retained_until < ?')
    .run(nowIso);
  const expired = db.prepare("UPDATE chat_bans SET is_active = 0 WHERE is_active = 1 AND expires_at IS NOT NULL AND expires_at < ?").run(nowIso);
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const orphans = db.prepare('SELECT id, storage_path FROM chat_attachments WHERE message_id IS NULL AND created_at < ?').all(dayAgo) as Array<{ id: string; storage_path: string }>;
  for (const o of orphans) {
    paths.push(o.storage_path);
    db.prepare('DELETE FROM chat_attachments WHERE id = ?').run(o.id);
  }
  if (paths.length) {
    deleteChatAttachmentObjects(paths).catch((err) => logErrorToDb('chat.retention', 'warn', String(err), null, { count: paths.length }));
  }
  return {
    deletedMessages: oldIds.length,
    purgedEvidence: Number(purged.changes || 0),
    expiredTimeouts: Number(expired.changes || 0),
    orphanAttachments: orphans.length,
  };
}

/** Community rules 1.0 is the final version of 1.0-draft; acceptances of the draft still count. */
export function rulesVersionAccepted(accepted: string, current: string): boolean {
  return accepted === current || (current === '1.0' && accepted === '1.0-draft');
}

export const LIVE_CLASSES_PAID_ONLY_MESSAGE = 'Live classes are for paying members. Subscribe to a paid plan to join live video classes.';

/** Video rooms: only members with an active PAID subscription (not trial/free/expired), hosts (chat.live_classes) and the developer. */
export function canJoinLiveVideoRooms(userId: string, roleSlug: string, permissions: string[]): boolean {
  if (roleSlug === 'developer' || permissions.includes('chat.live_classes')) return true;
  if (roleSlug !== 'member') return false;
  const ua = db.prepare('SELECT account_status FROM user_accounts WHERE id = ? LIMIT 1').get(userId) as { account_status: string } | undefined;
  if (!ua || ua.account_status !== 'active') return false;
  if (!areSubscriptionsEnforced()) return true;
  const ent = resolveMemberSignalEntitlement(userId, 'member', []);
  if (!ent.isActive || ent.isTrial || !ent.planSlug || ent.planSlug === 'free_trial') return false;
  const plan = db.prepare('SELECT price, billing_period FROM plans WHERE slug = ? LIMIT 1').get(ent.planSlug) as { price: number; billing_period: string } | undefined;
  return Boolean(plan && Number(plan.price) > 0 && plan.billing_period !== 'trial');
}
