import { Buffer } from 'node:buffer';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { db, uid } from '../db.ts';
import { broadcastRealtimeEvent, subscribeRealtimeEvents } from '../notifications/realtime.ts';
import { enqueueNotificationsForUsers } from '../notifications/service.ts';
import { extractClientContext, logActivity, logErrorToDb } from '../security.ts';
import { sanitizeText } from '../validators.ts';
import {
  createChatAttachmentSignedUrl,
  createSignedChatAttachmentToken,
  evaluateMessageSafety,
  scanAndStorePrivateChatImage,
  validateChatDisplayName,
  verifySignedChatAttachmentToken,
} from './filter.ts';
import {
  canUserAccessRoom,
  escalateRepeatOffenderToDeveloper,
  getActiveChatBanOrMute,
  generateJitsiRoomName,
  canJoinLiveVideoRooms,
  LIVE_CLASSES_PAID_ONLY_MESSAGE,
  rulesVersionAccepted,
  getChatSettings,
  getCommunityRules,
  paidLiveProviderEnabled,
  getEffectiveChatMemberPlan,
  logChatActivity,
  resolveLiveStreamDescriptor,
  runChatRetentionCleanup,
} from './service.ts';
import { areSubscriptionsEnforced } from '../subscription-switch.ts';

export interface AuthedChatRequest extends Request {
  authUser?: {
    id: string;
    sessionId: string;
    roleSlug: string;
    roleName: string;
    permissions: string[];
  };
}

export interface ChatRouterDeps {
  requireAuth: (req: AuthedChatRequest, res: Response, next: NextFunction) => void;
  requirePermission: (code: string) => (req: AuthedChatRequest, res: Response, next: NextFunction) => void;
  requireDeveloper: (req: AuthedChatRequest, res: Response, next: NextFunction) => void;
}

function communityRulesRow() {
  const r = getCommunityRules();
  return {
    version: r.version,
    title: r.title,
    risk_warning: r.riskWarning,
    content: r.content,
    is_draft_for_legal_review: r.isDraftForLegalReview ? 1 : 0,
    updated_at: null,
  };
}

const PER_USER_BURST_CACHE = new Map<string, number[]>();
const ONLINE_PRESENCE = new Map<string, { userId: string; displayName: string; roleSlug: string; lastSeenMs: number }>();

function touchPresence(userId: string): void {
  const ua = db
    .prepare(
      `SELECT ua.full_name, ua.chat_display_name, r.slug as role_slug
       FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE ua.id = ? LIMIT 1`
    )
    .get(userId) as { full_name: string; chat_display_name: string | null; role_slug: string } | undefined;
  if (!ua) return;
  ONLINE_PRESENCE.set(userId, {
    userId,
    displayName: ua.chat_display_name || ua.full_name,
    roleSlug: ua.role_slug,
    lastSeenMs: Date.now(),
  });
}

function getOnlineUsers(): Array<{ userId: string; displayName: string; roleSlug: string }> {
  const cutoff = Date.now() - 120_000;
  const active: Array<{ userId: string; displayName: string; roleSlug: string }> = [];
  for (const [k, v] of ONLINE_PRESENCE.entries()) {
    if (v.lastSeenMs < cutoff) {
      ONLINE_PRESENCE.delete(k);
    } else {
      active.push({ userId: v.userId, displayName: v.displayName, roleSlug: v.roleSlug });
    }
  }
  return active;
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  try {
    if (typeof raw === 'string' && raw.trim()) return JSON.parse(raw) as T;
    if (raw && typeof raw === 'object') return raw as T;
    return fallback;
  } catch {
    return fallback;
  }
}

function checkChatBurstRateLimit(userId: string, maxPerMinute: number): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const stamps = (PER_USER_BURST_CACHE.get(userId) || []).filter((t) => t > windowStart);
  if (stamps.length >= maxPerMinute) {
    PER_USER_BURST_CACHE.set(userId, stamps);
    return false;
  }
  stamps.push(now);
  PER_USER_BURST_CACHE.set(userId, stamps);
  return true;
}

function hydrateMessageRow(row: Record<string, unknown>, viewerId: string, isMod: boolean) {
  const messageId = String(row.id);
  const reactionsRows = db
    .prepare(`SELECT emoji, user_id FROM chat_reactions WHERE message_id = ?`)
    .all(messageId) as Array<{ emoji: string; user_id: string }>;

  const reactionMap = new Map<string, { emoji: string; count: number; reactedByMe: boolean }>();
  for (const rr of reactionsRows) {
    const existing = reactionMap.get(rr.emoji) || { emoji: rr.emoji, count: 0, reactedByMe: false };
    existing.count += 1;
    if (rr.user_id === viewerId) existing.reactedByMe = true;
    reactionMap.set(rr.emoji, existing);
  }

  const attachments = db
    .prepare(
      `SELECT id, original_filename, mime_type, size_bytes, scan_status FROM chat_attachments WHERE message_id = ?`
    )
    .all(messageId) as Array<{
    id: string;
    original_filename: string;
    mime_type: string;
    size_bytes: number;
    scan_status: string;
  }>;

  let replyPreview: { id: string; authorName: string; body: string } | null = null;
  if (row.reply_to_message_id) {
    const rp = db
      .prepare(
        `SELECT cm.id, cm.body, cm.moderation_status, ua.full_name, ua.chat_display_name
         FROM chat_messages cm JOIN user_accounts ua ON ua.id = cm.user_id WHERE cm.id = ? LIMIT 1`
      )
      .get(String(row.reply_to_message_id)) as
      | { id: string; body: string; moderation_status: string; full_name: string; chat_display_name: string | null }
      | undefined;
    if (rp) {
      replyPreview = {
        id: rp.id,
        authorName: rp.chat_display_name || rp.full_name,
        body:
          rp.moderation_status === 'deleted_by_moderator'
            ? '[Message removed by moderator]'
            : rp.body.slice(0, 110),
      };
    }
  }

  const modStatus = String(row.moderation_status || 'visible');
  let displayBody = String(row.body || '');
  if (modStatus === 'deleted_by_moderator') {
    displayBody = '[Message removed by moderator]';
  } else if (modStatus === 'deleted_by_author') {
    displayBody = '[Message deleted by author]';
  }

  return {
    id: messageId,
    roomId: String(row.room_id),
    userId: String(row.user_id),
    authorDisplayName: String(row.chat_display_name || row.full_name || 'Member'),
    authorRoleSlug: String(row.role_slug || 'member'),
    authorRoleName: String(row.role_name || 'Member'),
    clientMessageId: row.client_message_id ? String(row.client_message_id) : null,
    parentMessageId: row.parent_message_id ? String(row.parent_message_id) : null,
    replyToMessageId: row.reply_to_message_id ? String(row.reply_to_message_id) : null,
    replyPreview,
    threadReplyCount: Number(row.thread_reply_count || 0),
    messageType: String(row.message_type || 'text'),
    body: displayBody,
    retainedOriginalBody: isMod && row.retained_original_body ? String(row.retained_original_body) : null,
    richPayload: safeParseJson<Record<string, unknown>>(row.rich_payload, {}),
    mentions: safeParseJson<string[]>(row.mentions, []),
    moderationStatus: modStatus,
    moderatorReason: row.moderator_reason ? String(row.moderator_reason) : null,
    isPinned: Boolean(row.is_pinned),
    editedAt: row.edited_at ? String(row.edited_at) : null,
    createdAt: String(row.created_at),
    reactions: Array.from(reactionMap.values()),
    attachments: attachments.map((a) => ({
      id: a.id,
      originalFilename: a.original_filename,
      mimeType: a.mime_type,
      sizeBytes: Number(a.size_bytes),
      scanStatus: a.scan_status,
      signedUrl: `/api/chat/attachments/${a.id}/view?token=${encodeURIComponent(
        createSignedChatAttachmentToken(a.id, viewerId, 600)
      )}`,
    })),
  };
}

export function createChatRouter(deps: ChatRouterDeps): Router {
  const router = Router();
  const { requireAuth, requirePermission, requireDeveloper } = deps;

  // --------------------------------------------------------------------------
  // 1. REAL-TIME SSE STREAM WITH AUTO-RECONNECT CATCH-UP (?since=)
  // --------------------------------------------------------------------------
  router.get('/chat/stream', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const since = sanitizeText(req.query.since, 60);
    touchPresence(userId);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.flushHeaders?.();
    const roleSlugForStream = req.authUser!.roleSlug;
    const permsForStream = req.authUser!.permissions;
    const isSupportViewer = roleSlugForStream === 'developer' || permsForStream.includes('chat.support');

    let missedMessages = 0;
    if (since) {
      const cnt = db
        .prepare(`SELECT COUNT(*) as cnt FROM chat_messages WHERE created_at > ? AND moderation_status = 'visible'`)
        .get(since) as { cnt: number };
      missedMessages = Number(cnt?.cnt || 0);
    }

    const sendPacket = (data: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    sendPacket({
      type: 'connected',
      serverNow: new Date().toISOString(),
      missedMessages,
      onlineUsers: getOnlineUsers(),
    });

    const unsub = subscribeRealtimeEvents((evt) => {
      if (!evt.type.startsWith('chat_') && evt.type !== 'support_message_created' && evt.type !== 'dm_message_created' && evt.type !== 'live_class_updated') {
        return;
      }
      if (evt.targetUserId && evt.targetUserId !== userId) {
        return;
      }
      const evtRoomId = typeof evt.payload?.roomId === 'string' ? evt.payload.roomId : null;
      if (evtRoomId && !canUserAccessRoom(userId, roleSlugForStream, permsForStream, evtRoomId).allowed) {
        return;
      }
      if (evt.type === 'support_message_created' && !isSupportViewer && evt.payload?.memberUserId !== userId) {
        return;
      }
      sendPacket({
        type: evt.type,
        payload: evt.payload,
        serverNow: evt.serverNow,
      });
    });

    const heartbeat = setInterval(() => {
      touchPresence(userId);
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsub();
    });
  });

  // --------------------------------------------------------------------------
  // 2. BOOTSTRAP, COMMUNITY RULES ACCEPTANCE & UNIQUE DISPLAY NAME
  // --------------------------------------------------------------------------
  router.get('/chat/bootstrap', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    touchPresence(userId);

    const ua = db
      .prepare(`SELECT chat_display_name, low_data_mode FROM user_accounts WHERE id = ? LIMIT 1`)
      .get(userId) as { chat_display_name: string | null; low_data_mode: number } | undefined;

    const rulesDoc = communityRulesRow() as Record<string, unknown> | undefined;

    const acceptance = db
      .prepare(`SELECT rules_version, accepted_at FROM chat_rules_acceptances WHERE user_id = ? LIMIT 1`)
      .get(userId) as { rules_version: string; accepted_at: string } | undefined;

    const settings = getChatSettings();
    const banState = getActiveChatBanOrMute(userId, null);
    const ent = req.authUser!.roleSlug === 'member'
      ? getEffectiveChatMemberPlan(userId)
      : { planSlug: 'staff', isActive: true, isNewMemberRestricted: false };

    const activeRulesVersion = rulesDoc ? String(rulesDoc.version) : '1.0-draft';
    const hasAcceptedRules = Boolean(acceptance && rulesVersionAccepted(acceptance.rules_version, activeRulesVersion));

    res.json({
      serverNow: new Date().toISOString(),
      displayName: ua?.chat_display_name || null,
      lowDataMode: Boolean(ua?.low_data_mode),
      hasAcceptedRules,
      acceptedAt: acceptance?.accepted_at || null,
      rulesDocument: rulesDoc
        ? {
            version: activeRulesVersion,
            title: String(rulesDoc.title),
            riskWarning: String(rulesDoc.risk_warning),
            content: String(rulesDoc.content),
            isDraftForLegalReview: Boolean(rulesDoc.is_draft_for_legal_review),
          }
        : null,
      settings,
      banState,
      entitlement: ent,
      onlineUsers: getOnlineUsers(),
    });
  });

  router.post('/chat/rules/accept', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const ctx = extractClientContext(req);
    const rulesDoc = communityRulesRow() as { version: string } | undefined;
    const version = rulesDoc?.version || '1.0-draft';

    db.prepare(
      `INSERT INTO chat_rules_acceptances (id, user_id, rules_version, ip_address, accepted_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         rules_version = excluded.rules_version,
         ip_address = excluded.ip_address,
         accepted_at = datetime('now')`
    ).run(uid(), userId, version, ctx.ip);

    logActivity(userId, 'community_rules_accepted', 'chat', { version }, ctx.ip, ctx.deviceFingerprint);
    res.json({ ok: true, rulesVersion: version, acceptedAt: new Date().toISOString() });
  });

  router.put('/chat/display-name', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const check = validateChatDisplayName(String(req.body?.displayName || ''), userId, req.authUser!.roleSlug);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }

    try {
      db.prepare(`UPDATE user_accounts SET chat_display_name = ?, updated_at = datetime('now') WHERE id = ?`).run(
        check.normalized,
        userId
      );
      touchPresence(userId);
      logActivity(userId, 'chat_display_name_updated', 'chat', { displayName: check.normalized });
      res.json({ ok: true, displayName: check.normalized });
    } catch {
      res.status(409).json({ error: 'That display name is already taken.' });
    }
  });

  router.get('/chat/mentions/suggest', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const q = sanitizeText(req.query.q, 32).toLowerCase();
    const rows = db
      .prepare(
        `SELECT ua.id, COALESCE(ua.chat_display_name, ua.full_name) as handle, r.slug as role_slug
         FROM user_accounts ua
         JOIN roles r ON r.id = ua.role_id
         WHERE ua.account_status = 'active'
           AND (LOWER(COALESCE(ua.chat_display_name, ua.full_name)) LIKE ?)
         ORDER BY r.hierarchy_level DESC, handle ASC
         LIMIT 10`
      )
      .all(`%${q}%`) as Array<{ id: string; handle: string; role_slug: string }>;

    res.json({
      suggestions: rows.map((r) => ({
        userId: r.id,
        handle: r.handle.replace(/\s+/g, '_'),
        displayName: r.handle,
        roleSlug: r.role_slug,
      })),
    });
  });

  // --------------------------------------------------------------------------
  // 3. ROOMS LIST, UNREAD COUNTS, MUTE & READ RECEIPTS
  // --------------------------------------------------------------------------
  router.get('/chat/rooms', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roleSlug = req.authUser!.roleSlug;
    const perms = req.authUser!.permissions;
    const includeArchived = req.query.includeArchived === 'true' && (roleSlug === 'developer' || perms.includes('chat.rooms.manage'));

    const allRooms = db
      .prepare(
        `SELECT cr.*, c.title as course_title, l.title as lesson_title
         FROM chat_rooms cr
         LEFT JOIN courses c ON c.id = cr.course_id
         LEFT JOIN lessons l ON l.id = cr.lesson_id
         WHERE cr.deleted_at IS NULL
           ${includeArchived ? '' : 'AND cr.is_archived = 0'}
         ORDER BY
           CASE cr.room_type
             WHEN 'announcements' THEN 1
             WHEN 'general' THEN 2
             WHEN 'signal_discussion' THEN 3
             WHEN 'premium' THEN 4
             WHEN 'lesson' THEN 5
             WHEN 'staff' THEN 6
             ELSE 7
           END, cr.name ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const visibleRooms: Array<Record<string, unknown>> = [];

    for (const rm of allRooms) {
      const access = canUserAccessRoom(userId, roleSlug, perms, String(rm.id));
      const allowedPlans = safeParseJson<string[]>(rm.allowed_plan_slugs, []);
      if (!access.allowed && roleSlug === 'member') {
        // Still skip rooms they have no access to (or staff rooms)
        if (rm.room_type === 'staff') continue;
        // Let expired/kicked see locked summary? Prompt requires expired/blocked/banned members lose access immediately
        continue;
      }
      if (!access.allowed) continue;

      const memRow = db
        .prepare(`SELECT last_read_at, is_room_muted, is_muted, muted_until FROM chat_room_members WHERE room_id = ? AND user_id = ? LIMIT 1`)
        .get(String(rm.id), userId) as
        | { last_read_at: string; is_room_muted: number; is_muted: number; muted_until: string | null }
        | undefined;

      const unreadRow = db
        .prepare(
          `SELECT COUNT(*) as cnt FROM chat_messages
           WHERE room_id = ? AND parent_message_id IS NULL AND moderation_status = 'visible'
             AND user_id <> ?
             AND created_at > ?`
        )
        .get(String(rm.id), userId, memRow?.last_read_at || '1970-01-01T00:00:00.000Z') as { cnt: number };

      const lastMsg = db
        .prepare(
          `SELECT cm.body, cm.message_type, cm.created_at, COALESCE(ua.chat_display_name, ua.full_name) as author
           FROM chat_messages cm JOIN user_accounts ua ON ua.id = cm.user_id
           WHERE cm.room_id = ? AND cm.parent_message_id IS NULL AND cm.moderation_status = 'visible'
           ORDER BY cm.created_at DESC LIMIT 1`
        )
        .get(String(rm.id)) as
        | { body: string; message_type: string; created_at: string; author: string }
        | undefined;

      visibleRooms.push({
        id: rm.id,
        slug: rm.slug,
        name: rm.name,
        description: rm.description,
        roomType: rm.room_type,
        courseId: rm.course_id,
        courseTitle: rm.course_title || null,
        lessonId: rm.lesson_id,
        lessonTitle: rm.lesson_title || null,
        allowedPlanSlugs: allowedPlans,
        membersCanPost: Boolean(rm.members_can_post),
        slowModeSeconds: Number(rm.slow_mode_seconds || 0),
        isLocked: Boolean(rm.is_locked),
        isArchived: Boolean(rm.is_archived),
        aiStudyBotEnabled: Boolean(rm.ai_study_bot_enabled),
        unreadCount: Number(unreadRow?.cnt || 0),
        isRoomMuted: Boolean(memRow?.is_room_muted),
        lastMessagePreview: lastMsg
          ? {
              author: lastMsg.author,
              body: lastMsg.body.slice(0, 80),
              createdAt: lastMsg.created_at,
            }
          : null,
      });
    }

    res.json({ rooms: visibleRooms });
  });

  router.post('/chat/rooms/:roomId/read', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roomId = String(req.params.roomId);
    const access = canUserAccessRoom(userId, req.authUser!.roleSlug, req.authUser!.permissions, roomId);
    if (!access.allowed) {
      res.status(403).json({ error: access.reason || 'Access denied.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO chat_room_members (room_id, user_id, last_read_at)
       VALUES (?, ?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET last_read_at = excluded.last_read_at`
    ).run(roomId, userId, nowIso);

    res.json({ ok: true, lastReadAt: nowIso });
  });

  router.put('/chat/rooms/:roomId/mute', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roomId = String(req.params.roomId);
    const muted = Boolean(req.body?.muted);

    db.prepare(
      `INSERT INTO chat_room_members (room_id, user_id, is_room_muted)
       VALUES (?, ?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET is_room_muted = excluded.is_room_muted`
    ).run(roomId, userId, muted ? 1 : 0);

    res.json({ ok: true, isRoomMuted: muted });
  });

  // --------------------------------------------------------------------------
  // 4. MESSAGES HISTORY, PAGINATION, SEARCH, THREADS, POST, EDIT, DELETE, PIN, REACTIONS
  // --------------------------------------------------------------------------
  router.get('/chat/rooms/:roomId/messages', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roomId = String(req.params.roomId);
    const access = canUserAccessRoom(userId, req.authUser!.roleSlug, req.authUser!.permissions, roomId);
    if (!access.allowed) {
      res.status(403).json({ error: access.reason || 'You do not have access to this room.' });
      return;
    }

    const isMod = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('chat.moderate');
    const limit = Math.min(100, Math.max(10, Number(req.query.limit || 40)));
    const before = sanitizeText(req.query.before, 60);
    const search = sanitizeText(req.query.search, 120);
    const parentId = sanitizeText(req.query.parentId, 80);

    const conditions = [`cm.room_id = ?`];
    const params: Array<string | number> = [roomId];

    if (parentId) {
      conditions.push(`cm.parent_message_id = ?`);
      params.push(parentId);
    } else {
      conditions.push(`cm.parent_message_id IS NULL`);
    }

    if (!isMod) {
      conditions.push(
        `(cm.moderation_status IN ('visible', 'deleted_by_moderator', 'deleted_by_author') OR cm.user_id = ?)`
      );
      params.push(userId);
    }

    if (before) {
      conditions.push(`cm.created_at < ?`);
      params.push(before);
    }
    if (search) {
      conditions.push(`LOWER(cm.body) LIKE ?`);
      params.push(`%${search.toLowerCase()}%`);
    }

    const rows = db
      .prepare(
        `SELECT cm.*, ua.full_name, ua.chat_display_name, r.slug as role_slug, r.name as role_name
         FROM chat_messages cm
         JOIN user_accounts ua ON ua.id = cm.user_id
         JOIN roles r ON r.id = ua.role_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY cm.created_at ${parentId ? 'ASC' : 'DESC'}
         LIMIT ?`
      )
      .all(...params, limit + 1) as Array<Record<string, unknown>>;

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    if (!parentId) sliced.reverse();

    const pinnedRows = !parentId
      ? (db
          .prepare(
            `SELECT cm.*, ua.full_name, ua.chat_display_name, r.slug as role_slug, r.name as role_name
             FROM chat_messages cm
             JOIN user_accounts ua ON ua.id = cm.user_id
             JOIN roles r ON r.id = ua.role_id
             WHERE cm.room_id = ? AND cm.is_pinned = 1 AND cm.moderation_status = 'visible'
             ORDER BY cm.pinned_at DESC LIMIT 5`
          )
          .all(roomId) as Array<Record<string, unknown>>)
      : [];

    const rulesDoc = communityRulesRow() as { risk_warning: string } | undefined;

    res.json({
      serverNow: new Date().toISOString(),
      hasMore,
      messages: sliced.map((r) => hydrateMessageRow(r, userId, isMod)),
      pinnedMessages: pinnedRows.map((r) => hydrateMessageRow(r, userId, isMod)),
      permanentSafetyNotice:
        rulesDoc?.risk_warning ||
        'SAFETY NOTICE: Staff will NEVER ask for your PIN, password, or mobile money details, and will NEVER message you first asking for money.',
    });
  });

  router.post('/chat/rooms/:roomId/typing', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roomId = String(req.params.roomId);
    touchPresence(userId);

    const ua = db
      .prepare(`SELECT COALESCE(chat_display_name, full_name) as display_name FROM user_accounts WHERE id = ? LIMIT 1`)
      .get(userId) as { display_name: string } | undefined;

    broadcastRealtimeEvent({
      type: 'chat_typing',
      payload: {
        roomId,
        userId,
        displayName: ua?.display_name || 'Member',
        isTyping: Boolean(req.body?.isTyping !== false),
      },
    });
    res.json({ ok: true });
  });

  router.post('/chat/rooms/:roomId/messages', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roleSlug = req.authUser!.roleSlug;
    const perms = req.authUser!.permissions;
    const roomId = String(req.params.roomId);

    const access = canUserAccessRoom(userId, roleSlug, perms, roomId);
    if (!access.allowed || !access.room) {
      res.status(403).json({ error: access.reason || 'Access denied.' });
      return;
    }
    const room = access.room;

    // Require community rules acceptance + unique display name for members
    if (roleSlug === 'member') {
      const ua = db
        .prepare(`SELECT chat_display_name FROM user_accounts WHERE id = ? LIMIT 1`)
        .get(userId) as { chat_display_name: string | null } | undefined;
      if (!ua?.chat_display_name) {
        res.status(403).json({ error: 'Choose your unique chat display name before posting.' });
        return;
      }

      const rulesDoc = communityRulesRow() as { version: string } | undefined;
      const acc = db
        .prepare(`SELECT rules_version FROM chat_rules_acceptances WHERE user_id = ? LIMIT 1`)
        .get(userId) as { rules_version: string } | undefined;
      if (!acc || (rulesDoc && !rulesVersionAccepted(acc.rules_version, rulesDoc.version))) {
        res.status(403).json({ error: 'Please accept the Community Rules before posting in chat rooms.' });
        return;
      }
    }

    const banState = getActiveChatBanOrMute(userId, roomId);
    if (banState.isMuted) {
      res.status(403).json({
        error: banState.mutedUntil
          ? `You are currently muted until ${new Date(banState.mutedUntil).toLocaleString()}.`
          : 'You are currently muted in chat.',
      });
      return;
    }

    const isPrivileged = roleSlug === 'developer' || roleSlug === 'admin' || roleSlug === 'staff';
    if (!isPrivileged) {
      if (Boolean(room.is_locked) || Boolean(room.is_archived)) {
        res.status(403).json({ error: 'This chat room is currently locked by moderators.' });
        return;
      }
      if (!Boolean(room.members_can_post)) {
        res.status(403).json({ error: 'This room is read-only for members.' });
        return;
      }

      // Check active live class mute_all
      const liveSession = db
        .prepare(`SELECT mute_all, slow_mode_seconds, room_locked FROM scheduled_live_classes WHERE room_id = ? AND status = 'live' LIMIT 1`)
        .get(roomId) as { mute_all: number; slow_mode_seconds: number; room_locked: number } | undefined;
      const liveMute = db
        .prepare(`SELECT 1 FROM live_class_attendance lca JOIN scheduled_live_classes slc ON slc.id = lca.live_class_id
                  WHERE slc.room_id = ? AND slc.status = 'live' AND lca.user_id = ? AND lca.is_muted = 1 LIMIT 1`)
        .get(roomId, userId);
      if (liveMute && !isPrivileged) {
        res.status(403).json({ error: 'The host has muted you in this live class.' });
        return;
      }
      if (liveSession?.room_locked || liveSession?.mute_all) {
        res.status(403).json({ error: 'Host has muted chat posting during this live session. Submit questions in the Q&A tab.' });
        return;
      }

      // Slow mode enforcement
      const effectiveSlowSec = Math.max(Number(room.slow_mode_seconds || 0), Number(liveSession?.slow_mode_seconds || 0));
      if (effectiveSlowSec > 0) {
        const lastMsg = db
          .prepare(`SELECT created_at FROM chat_messages WHERE room_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1`)
          .get(roomId, userId) as { created_at: string } | undefined;
        if (lastMsg) {
          const elapsedSec = (Date.now() - new Date(lastMsg.created_at).getTime()) / 1000;
          if (elapsedSec < effectiveSlowSec) {
            res.status(429).json({
              error: `Slow mode active: please wait ${Math.ceil(effectiveSlowSec - elapsedSec)} seconds before posting again.`,
            });
            return;
          }
        }
      }
    }

    const clientMessageId = sanitizeText(req.body?.clientMessageId, 100) || null;
    if (clientMessageId) {
      const dup = db
        .prepare(
          `SELECT cm.*, ua.full_name, ua.chat_display_name, r.slug as role_slug, r.name as role_name
           FROM chat_messages cm JOIN user_accounts ua ON ua.id = cm.user_id JOIN roles r ON r.id = ua.role_id
           WHERE cm.client_message_id = ? LIMIT 1`
        )
        .get(clientMessageId) as Record<string, unknown> | undefined;
      if (dup) {
        res.json({
          idempotentReplay: true,
          message: hydrateMessageRow(dup, userId, isPrivileged),
        });
        return;
      }
    }

    const settings = getChatSettings();
    if (!isPrivileged && !checkChatBurstRateLimit(userId, settings.rateLimitMessagesPerMinute)) {
      res.status(429).json({ error: 'You are sending messages too fast. Please wait a moment.' });
      return;
    }

    const body = sanitizeText(req.body?.body, 2000);
    const attachmentId = sanitizeText(req.body?.attachmentId, 80) || null;
    const messageType = ['text', 'image', 'signal_card', 'lesson_card'].includes(req.body?.messageType)
      ? String(req.body.messageType)
      : attachmentId
        ? 'image'
        : 'text';
    const parentMessageId = sanitizeText(req.body?.parentMessageId, 80) || null;
    if (parentMessageId) {
      const pRow = db.prepare(`SELECT room_id, parent_message_id FROM chat_messages WHERE id = ? LIMIT 1`).get(parentMessageId) as { room_id: string; parent_message_id: string | null } | undefined;
      if (!pRow || pRow.room_id !== roomId || pRow.parent_message_id) {
        res.status(400).json({ error: 'You can only reply in a thread on a main message in this room.' });
        return;
      }
    }
    const replyToMessageId = sanitizeText(req.body?.replyToMessageId, 80) || null;
    let richPayload: Record<string, unknown> = {};

    if (!body && !attachmentId && messageType === 'text') {
      res.status(400).json({ error: 'Enter a message or attach an image before sending.' });
      return;
    }

    // Duplicate message blocking (last 60s identical text)
    if (!isPrivileged && body.length > 0) {
      const recentDup = db
        .prepare(
          `SELECT id FROM chat_messages
           WHERE room_id = ? AND user_id = ? AND LOWER(body) = LOWER(?)
             AND created_at >= ? LIMIT 1`
        )
        .get(roomId, userId, body, new Date(Date.now() - 60_000).toISOString());
      if (recentDup) {
        res.status(429).json({ error: 'Duplicate message blocked. Please avoid repeating the exact same message.' });
        return;
      }
    }

    // Hydrate rich share cards (signal_card / lesson_card)
    if (messageType === 'signal_card' && req.body?.signalId) {
      const sig = db.prepare(`SELECT * FROM signals WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(String(req.body.signalId)) as
        | Record<string, unknown>
        | undefined;
      if (sig) {
        richPayload = {
          entityType: 'signal',
          signalId: sig.id,
          pair: sig.pair,
          direction: sig.direction,
          orderType: sig.order_type,
          entryPrice: sig.entry_price,
          stopLoss: sig.stop_loss,
          tp1: sig.tp1,
          timeframe: sig.timeframe,
          status: sig.status,
        };
      }
    } else if (messageType === 'lesson_card' && req.body?.lessonId) {
      const les = db
        .prepare(
          `SELECT l.id, l.title, l.summary, l.estimated_minutes, c.title as course_title, c.id as course_id
           FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ? LIMIT 1`
        )
        .get(String(req.body.lessonId)) as Record<string, unknown> | undefined;
      if (les) {
        richPayload = {
          entityType: 'lesson',
          lessonId: les.id,
          courseId: les.course_id,
          title: les.title,
          courseTitle: les.course_title,
          summary: les.summary,
          estimatedMinutes: les.estimated_minutes,
        };
      }
    }

    // Parse @mentions
    const mentionMatches = Array.from(body.matchAll(/@([a-zA-Z0-9_.-]{2,32})/g)).map((m) => m[1].toLowerCase());
    const mentionedUsers: Array<{ id: string; roleSlug: string }> = [];
    if (mentionMatches.length > 0) {
      const allUsers = db
        .prepare(
          `SELECT ua.id, COALESCE(ua.chat_display_name, ua.full_name) as handle, r.slug as role_slug
           FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE ua.account_status = 'active'`
        )
        .all() as Array<{ id: string; handle: string; role_slug: string }>;
      for (const u of allUsers) {
        const norm = u.handle.toLowerCase().replace(/\s+/g, '_');
        if (mentionMatches.includes(norm) && u.id !== userId) {
          mentionedUsers.push({ id: u.id, roleSlug: u.role_slug });
        }
      }
    }

    const ent = roleSlug === 'member' ? getEffectiveChatMemberPlan(userId) : { isNewMemberRestricted: false };
    const safety = evaluateMessageSafety({
      body,
      userId,
      roleSlug,
      hasAttachment: Boolean(attachmentId),
      mentionsStaff: mentionedUsers.some((m) => m.roleSlug !== 'member'),
      isNewMemberRestricted: ent.isNewMemberRestricted,
      newMemberDays: settings.newMemberRestrictionDays,
    });

    if (safety.action === 'block') {
      logChatActivity({ userId, roomId, eventType: 'message_blocked', metadata: { reasons: safety.reasons } });
      res.status(403).json({ error: safety.reasons[0] || 'Message blocked by community safety filter.' });
      return;
    }

    const msgId = uid();
    const nowIso = new Date().toISOString();
    const modStatus = safety.action === 'held' ? 'held' : safety.action === 'flagged' ? 'flagged' : 'visible';

    db.prepare(
      `INSERT INTO chat_messages (
         id, room_id, user_id, client_message_id, parent_message_id, reply_to_message_id,
         message_type, body, rich_payload, mentions, moderation_status, moderator_reason, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      msgId,
      roomId,
      userId,
      clientMessageId,
      parentMessageId,
      replyToMessageId,
      messageType,
      body || (attachmentId ? '[Image attachment]' : ''),
      JSON.stringify(richPayload),
      JSON.stringify(mentionedUsers.map((m) => m.id)),
      modStatus,
      safety.reasons.length > 0 ? safety.reasons.join('; ') : null,
      nowIso
    );

    if (attachmentId) {
      db.prepare(`UPDATE chat_attachments SET message_id = ?, room_id = ? WHERE id = ? AND user_id = ?`).run(
        msgId,
        roomId,
        attachmentId,
        userId
      );
    }

    if (parentMessageId) {
      if (parentMessageId) {
        const pRow = db.prepare(`SELECT room_id, parent_message_id FROM chat_messages WHERE id = ? LIMIT 1`).get(parentMessageId) as { room_id: string; parent_message_id: string | null } | undefined;
        if (!pRow || pRow.room_id !== roomId || pRow.parent_message_id) {
          res.status(400).json({ error: "You can only reply in a thread on a main message in this room." });
          return;
        }
      }
      db.prepare(`UPDATE chat_messages SET thread_reply_count = thread_reply_count + 1 WHERE id = ?`).run(parentMessageId);
    }

    if (modStatus === 'held' || modStatus === 'flagged') {
      db.prepare(
        `INSERT INTO chat_moderation_logs (id, actor_user_id, target_user_id, room_id, message_id, action, reason, metadata)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`
      ).run(
        uid(),
        userId,
        roomId,
        msgId,
        modStatus === 'held' ? 'auto_scam_hold' : 'auto_profanity_flag',
        safety.reasons.join('; '),
        JSON.stringify({ matchedRules: safety.matchedRules })
      );

      if (safety.highSeverityHit || modStatus === 'held') {
        escalateRepeatOffenderToDeveloper({
          userId,
          roomId,
          reason: safety.reasons[0] || 'Safety rule matched',
          matchedRuleCount: safety.matchedRules.length,
        });
      }
    }

    const row = db
      .prepare(
        `SELECT cm.*, ua.full_name, ua.chat_display_name, r.slug as role_slug, r.name as role_name
         FROM chat_messages cm JOIN user_accounts ua ON ua.id = cm.user_id JOIN roles r ON r.id = ua.role_id
         WHERE cm.id = ? LIMIT 1`
      )
      .get(msgId) as Record<string, unknown>;

    const hydrated = hydrateMessageRow(row, userId, isPrivileged);
    logChatActivity({ userId, roomId, eventType: 'message_sent', metadata: { moderationStatus: modStatus, messageType } });

    if (modStatus === 'visible' || modStatus === 'flagged') {
      broadcastRealtimeEvent({
        type: 'chat_message_created',
        payload: { message: hydrated, roomId, parentMessageId },
      });

      // Dispatch notifications for @mentions and direct replies
      const roomName = String(room.name || 'Community Room');
      const senderLabel = hydrated.authorDisplayName;
      if (mentionedUsers.length > 0) {
        enqueueNotificationsForUsers({
          userIds: mentionedUsers.map((m) => m.id),
          category: 'chat_mentions',
          title: `${senderLabel} mentioned you in ${roomName}`,
          body: body.slice(0, 120),
          deepLinkTab: 'chat',
          deepLinkId: roomId,
          createdBy: userId,
        });
      }

      const replyParentId = replyToMessageId || parentMessageId;
      if (replyParentId) {
        const parentRow = db.prepare(`SELECT user_id FROM chat_messages WHERE id = ? LIMIT 1`).get(replyParentId) as
          | { user_id: string }
          | undefined;
        if (parentRow && parentRow.user_id !== userId) {
          enqueueNotificationsForUsers({
            userIds: [parentRow.user_id],
            category: 'chat_replies',
            title: `New reply from ${senderLabel} in ${roomName}`,
            body: body.slice(0, 120),
            deepLinkTab: 'chat',
            deepLinkId: roomId,
            createdBy: userId,
          });
        }
      }
    }

    res.status(201).json({
      message: hydrated,
      heldForReview: modStatus === 'held',
      safetyNotice: modStatus === 'held' ? 'Your message triggered an automated safety check and is held for moderator review.' : null,
    });
  });

  router.put('/chat/messages/:id', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const msgId = String(req.params.id);
    const existing = db.prepare(`SELECT * FROM chat_messages WHERE id = ? LIMIT 1`).get(msgId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    if (String(existing.user_id) !== userId) {
      res.status(403).json({ error: 'You can only edit your own messages.' });
      return;
    }
    if (String(existing.moderation_status) !== 'visible') {
      res.status(400).json({ error: 'Removed or held messages cannot be edited.' });
      return;
    }

    const settings = getChatSettings();
    const ageMin = (Date.now() - new Date(String(existing.created_at)).getTime()) / 60_000;
    if (ageMin > settings.editDeleteWindowMinutes) {
      res.status(403).json({
        error: `Messages can only be edited within ${settings.editDeleteWindowMinutes} minutes of posting.`,
      });
      return;
    }

    const newBody = sanitizeText(req.body?.body, 2000);
    if (!newBody) {
      res.status(400).json({ error: 'Message text cannot be empty.' });
      return;
    }

    const ent = req.authUser!.roleSlug === 'member' ? getEffectiveChatMemberPlan(userId) : { isNewMemberRestricted: false };
    const safety = evaluateMessageSafety({
      body: newBody,
      userId,
      roleSlug: req.authUser!.roleSlug,
      isNewMemberRestricted: ent.isNewMemberRestricted,
      newMemberDays: settings.newMemberRestrictionDays,
    });
    if (safety.action === 'block' || safety.action === 'held') {
      res.status(403).json({ error: safety.reasons[0] || 'Edited message blocked by safety filter.' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE chat_messages SET body = ?, edited_at = ? WHERE id = ?`).run(newBody, nowIso, msgId);

    const updated = db
      .prepare(
        `SELECT cm.*, ua.full_name, ua.chat_display_name, r.slug as role_slug, r.name as role_name
         FROM chat_messages cm JOIN user_accounts ua ON ua.id = cm.user_id JOIN roles r ON r.id = ua.role_id
         WHERE cm.id = ? LIMIT 1`
      )
      .get(msgId) as Record<string, unknown>;

    const hydrated = hydrateMessageRow(updated, userId, req.authUser!.roleSlug !== 'member');
    broadcastRealtimeEvent({
      type: 'chat_message_updated',
      payload: { roomId: String(existing.room_id), message: hydrated },
    });
    res.json({ message: hydrated });
  });

  router.delete('/chat/messages/:id', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const isMod = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('chat.moderate');
    const msgId = String(req.params.id);
    const reason = sanitizeText(req.body?.reason, 300) || 'Moderator policy action';

    const existing = db.prepare(`SELECT * FROM chat_messages WHERE id = ? LIMIT 1`).get(msgId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const isAuthor = String(existing.user_id) === userId;
    const settings = getChatSettings();

    if (isMod && (!isAuthor || req.body?.asModerator)) {
      const retainUntil = new Date(Date.now() + settings.deletedEvidenceRetentionDays * 86_400_000).toISOString();
      db.prepare(
        `UPDATE chat_messages
         SET moderation_status = 'deleted_by_moderator',
             retained_original_body = COALESCE(retained_original_body, body),
             retained_until = ?,
             moderator_reason = ?,
             moderated_by = ?,
             moderated_at = datetime('now'),
             body = '[Message removed by moderator]',
             is_pinned = 0
         WHERE id = ?`
      ).run(retainUntil, reason, userId, msgId);

      db.prepare(
        `INSERT INTO chat_moderation_logs (id, actor_user_id, target_user_id, room_id, message_id, action, reason)
         VALUES (?, ?, ?, ?, ?, 'message_deleted_moderator', ?)`
      ).run(uid(), userId, String(existing.user_id), String(existing.room_id), msgId, reason);

      escalateRepeatOffenderToDeveloper({
        userId: String(existing.user_id),
        roomId: String(existing.room_id),
        reason,
        matchedRuleCount: 1,
      });

      broadcastRealtimeEvent({
        type: 'chat_message_deleted',
        payload: { roomId: String(existing.room_id), messageId: msgId, status: 'deleted_by_moderator' },
      });
      res.json({ ok: true, status: 'deleted_by_moderator' });
      return;
    }

    if (!isAuthor) {
      res.status(403).json({ error: 'You do not have permission to delete this message.' });
      return;
    }

    const ageMin = (Date.now() - new Date(String(existing.created_at)).getTime()) / 60_000;
    if (ageMin > settings.editDeleteWindowMinutes) {
      res.status(403).json({
        error: `Messages can only be deleted within ${settings.editDeleteWindowMinutes} minutes of posting.`,
      });
      return;
    }

    db.prepare(
      `UPDATE chat_messages
       SET moderation_status = 'deleted_by_author', body = '[Message deleted by author]', is_pinned = 0
       WHERE id = ?`
    ).run(msgId);

    broadcastRealtimeEvent({
      type: 'chat_message_deleted',
      payload: { roomId: String(existing.room_id), messageId: msgId, status: 'deleted_by_author' },
    });
    res.json({ ok: true, status: 'deleted_by_author' });
  });

  router.post('/chat/messages/:id/pin', requireAuth, requirePermission('chat.moderate'), (req: AuthedChatRequest, res: Response) => {
    const msgId = String(req.params.id);
    const pin = req.body?.pinned !== false;
    const existing = db.prepare(`SELECT room_id FROM chat_messages WHERE id = ? LIMIT 1`).get(msgId) as { room_id: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    db.prepare(
      `UPDATE chat_messages SET is_pinned = ?, pinned_by = ?, pinned_at = ? WHERE id = ?`
    ).run(pin ? 1 : 0, pin ? req.authUser!.id : null, pin ? new Date().toISOString() : null, msgId);

    db.prepare(
      `INSERT INTO chat_moderation_logs (id, actor_user_id, room_id, message_id, action, reason)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(uid(), req.authUser!.id, existing.room_id, msgId, pin ? 'message_pinned' : 'message_unpinned', 'Moderator pin toggle');

    broadcastRealtimeEvent({ type: 'chat_room_updated', payload: { roomId: existing.room_id } });
    res.json({ ok: true, isPinned: pin });
  });

  router.post('/chat/messages/:id/reactions', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const msgId = String(req.params.id);
    const emoji = sanitizeText(req.body?.emoji, 12);
    if (!emoji) {
      res.status(400).json({ error: 'Emoji is required.' });
      return;
    }

    const msg = db.prepare(`SELECT room_id FROM chat_messages WHERE id = ? LIMIT 1`).get(msgId) as { room_id: string } | undefined;
    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM chat_reactions WHERE message_id = ? AND user_id = ? AND emoji = ? LIMIT 1`)
      .get(msgId, userId, emoji) as { id: string } | undefined;

    if (existing) {
      db.prepare(`DELETE FROM chat_reactions WHERE id = ?`).run(existing.id);
    } else {
      db.prepare(`INSERT INTO chat_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)`).run(
        uid(),
        msgId,
        userId,
        emoji
      );
    }

    broadcastRealtimeEvent({ type: 'chat_reaction_updated', payload: { roomId: msg.room_id, messageId: msgId } });
    res.json({ ok: true, toggled: !existing });
  });

  // --------------------------------------------------------------------------
  // 5. PRIVATE IMAGE ATTACHMENTS (SAFE SCAN + SHORT-LIVED SIGNED ACCESS)
  // --------------------------------------------------------------------------
  router.post('/chat/attachments/upload', requireAuth, async (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const roleSlug = req.authUser!.roleSlug;
    const settings = getChatSettings();

    if (roleSlug === 'member') {
      const ent = getEffectiveChatMemberPlan(userId);
      if (!ent.isActive) {
        res.status(403).json({ error: 'Active membership required to upload chat images.' });
        return;
      }
      if (ent.isNewMemberRestricted) {
        res.status(403).json({
          error: `Image uploads are restricted for new members during the first ${settings.newMemberRestrictionDays} days.`,
        });
        return;
      }
    }

    const originalFilename = sanitizeText(req.body?.filename, 140) || 'image.png';
    const mimeType = sanitizeText(req.body?.mimeType, 60);
    const base64Data = typeof req.body?.base64Data === 'string' ? req.body.base64Data : '';

    const stored = await scanAndStorePrivateChatImage({
      userId,
      originalFilename,
      mimeType,
      base64Data,
      maxMb: settings.maxAttachmentMb,
    });

    if (!stored.ok) {
      res.status(400).json({ error: stored.error });
      return;
    }

    const attachmentId = uid();
    db.prepare(
      `INSERT INTO chat_attachments (id, user_id, storage_bucket, storage_path, original_filename, mime_type, size_bytes, scan_status)
       VALUES (?, ?, 'chat-attachments-private', ?, ?, ?, ?, 'clean')`
    ).run(attachmentId, userId, stored.storagePath, originalFilename, stored.mimeType, stored.sizeBytes);

    res.status(201).json({
      attachment: {
        id: attachmentId,
        originalFilename,
        mimeType,
        sizeBytes: stored.sizeBytes,
        scanStatus: 'clean',
        signedUrl: `/api/chat/attachments/${attachmentId}/view?token=${encodeURIComponent(
          createSignedChatAttachmentToken(attachmentId, userId, 600)
        )}`,
      },
    });
  });

  router.get('/chat/attachments/:id/view', async (req: Request, res: Response) => {
    const attId = String(req.params.id);
    const token = sanitizeText(req.query.token, 400);
    const check = verifySignedChatAttachmentToken(token, attId);
    if (!check.valid || !check.userId) {
      res.status(403).json({ error: 'Signed image link is invalid or expired.' });
      return;
    }

    const att = db.prepare(`SELECT * FROM chat_attachments WHERE id = ? LIMIT 1`).get(attId) as
      | Record<string, unknown>
      | undefined;
    if (!att || att.scan_status === 'blocked') {
      res.status(404).json({ error: 'Attachment unavailable.' });
      return;
    }

    const signed = await createChatAttachmentSignedUrl(String(att.storage_path), 120);
    const upstream = signed ? await fetch(signed) : null;
    if (!upstream || !upstream.ok) {
      res.status(404).json({ error: 'Attachment file not found.' });
      return;
    }
    const bytes = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', String(att.mime_type || 'application/octet-stream'));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(bytes);
  });

  // --------------------------------------------------------------------------
  // 6. REPORTS, MODERATION QUEUE, BANS/TIMEOUTS/KICKS & SCAM RULES
  // --------------------------------------------------------------------------
  router.post('/chat/messages/:id/report', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const msgId = String(req.params.id);
    const reasonCategory = ['scam', 'spam', 'harassment', 'impersonation', 'financial_advice', 'other'].includes(
      req.body?.reasonCategory
    )
      ? String(req.body.reasonCategory)
      : 'other';
    const details = sanitizeText(req.body?.details, 800);

    const msg = db.prepare(`SELECT id, room_id, user_id FROM chat_messages WHERE id = ? LIMIT 1`).get(msgId) as
      | { id: string; room_id: string; user_id: string }
      | undefined;
    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const reportId = uid();
    db.prepare(
      `INSERT INTO chat_reports (id, message_id, room_id, reported_by, reason_category, details)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(reportId, msgId, msg.room_id, userId, reasonCategory, details);

    logChatActivity({ userId, roomId: msg.room_id, eventType: 'message_reported', metadata: { reasonCategory, msgId } });
    res.status(201).json({ id: reportId, status: 'open' });
  });

  router.get('/chat/mod/queue', requireAuth, requirePermission('chat.moderate'), (_req: AuthedChatRequest, res: Response) => {
    const flaggedOrHeld = db
      .prepare(
        `SELECT cm.*, cr.name as room_name, ua.full_name, ua.chat_display_name, r.slug as role_slug, r.name as role_name
         FROM chat_messages cm
         JOIN chat_rooms cr ON cr.id = cm.room_id
         JOIN user_accounts ua ON ua.id = cm.user_id
         JOIN roles r ON r.id = ua.role_id
         WHERE cm.moderation_status IN ('held', 'flagged')
         ORDER BY cm.created_at DESC LIMIT 60`
      )
      .all() as Array<Record<string, unknown>>;

    const reports = db
      .prepare(
        `SELECT rep.*, cm.body as message_body, cm.moderation_status as message_status, cm.user_id as target_user_id,
                cr.name as room_name,
                COALESCE(ua_rep.chat_display_name, ua_rep.full_name) as reporter_name,
                COALESCE(ua_tgt.chat_display_name, ua_tgt.full_name) as target_name
         FROM chat_reports rep
         JOIN chat_messages cm ON cm.id = rep.message_id
         JOIN chat_rooms cr ON cr.id = rep.room_id
         JOIN user_accounts ua_rep ON ua_rep.id = rep.reported_by
         JOIN user_accounts ua_tgt ON ua_tgt.id = cm.user_id
         ORDER BY CASE WHEN rep.status = 'open' THEN 0 ELSE 1 END, rep.created_at DESC LIMIT 80`
      )
      .all() as Array<Record<string, unknown>>;

    const activeBans = db
      .prepare(
        `SELECT cb.*, COALESCE(ua.chat_display_name, ua.full_name) as user_name, ua.phone_number,
                cr.name as room_name
         FROM chat_bans cb
         JOIN user_accounts ua ON ua.id = cb.user_id
         LEFT JOIN chat_rooms cr ON cr.id = cb.room_id
         WHERE cb.is_active = 1
         ORDER BY cb.created_at DESC LIMIT 80`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      heldMessages: flaggedOrHeld.map((m) => ({
        ...hydrateMessageRow(m, '', true),
        roomName: String(m.room_name),
      })),
      reports: reports.map((r) => ({
        id: r.id,
        messageId: r.message_id,
        roomId: r.room_id,
        roomName: r.room_name,
        targetUserId: r.target_user_id,
        targetName: r.target_name,
        reporterName: r.reporter_name,
        messageBody: r.message_body,
        messageStatus: r.message_status,
        reasonCategory: r.reason_category,
        details: r.details,
        status: r.status,
        resolutionNotes: r.resolution_notes,
        createdAt: r.created_at,
      })),
      activeBans: activeBans.map((b) => ({
        id: b.id,
        userId: b.user_id,
        userName: b.user_name,
        phoneNumber: b.phone_number,
        roomId: b.room_id,
        roomName: b.room_name || 'All Rooms',
        banType: b.ban_type,
        reason: b.reason,
        expiresAt: b.expires_at,
        createdAt: b.created_at,
      })),
    });
  });

  router.post(
    '/chat/mod/queue/:messageId/decision',
    requireAuth,
    requirePermission('chat.moderate'),
    (req: AuthedChatRequest, res: Response) => {
      const msgId = String(req.params.messageId);
      const decision = req.body?.decision === 'approve' ? 'approve' : 'remove';
      const reason = sanitizeText(req.body?.reason, 300) || (decision === 'approve' ? 'Approved after review' : 'Removed by moderator');

      const msg = db.prepare(`SELECT * FROM chat_messages WHERE id = ? LIMIT 1`).get(msgId) as
        | Record<string, unknown>
        | undefined;
      if (!msg) {
        res.status(404).json({ error: 'Message not found.' });
        return;
      }

      if (decision === 'approve') {
        db.prepare(
          `UPDATE chat_messages SET moderation_status = 'visible', moderator_reason = ?, moderated_by = ?, moderated_at = datetime('now') WHERE id = ?`
        ).run(reason, req.authUser!.id, msgId);

        const row = db
          .prepare(
            `SELECT cm.*, ua.full_name, ua.chat_display_name, r.slug as role_slug, r.name as role_name
             FROM chat_messages cm JOIN user_accounts ua ON ua.id = cm.user_id JOIN roles r ON r.id = ua.role_id
             WHERE cm.id = ? LIMIT 1`
          )
          .get(msgId) as Record<string, unknown>;
        broadcastRealtimeEvent({
          type: 'chat_message_created',
          payload: { message: hydrateMessageRow(row, req.authUser!.id, true), roomId: String(msg.room_id) },
        });
      } else {
        const settings = getChatSettings();
        const retainUntil = new Date(Date.now() + settings.deletedEvidenceRetentionDays * 86_400_000).toISOString();
        db.prepare(
          `UPDATE chat_messages
           SET moderation_status = 'deleted_by_moderator',
               retained_original_body = COALESCE(retained_original_body, body),
               retained_until = ?,
               moderator_reason = ?,
               moderated_by = ?,
               moderated_at = datetime('now'),
               body = '[Message removed by moderator]'
           WHERE id = ?`
        ).run(retainUntil, reason, req.authUser!.id, msgId);
        broadcastRealtimeEvent({
          type: 'chat_message_deleted',
          payload: { roomId: String(msg.room_id), messageId: msgId, status: 'deleted_by_moderator' },
        });
      }

      db.prepare(
        `INSERT INTO chat_moderation_logs (id, actor_user_id, target_user_id, room_id, message_id, action, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        uid(),
        req.authUser!.id,
        String(msg.user_id),
        String(msg.room_id),
        msgId,
        decision === 'approve' ? 'queue_approved' : 'queue_removed',
        reason
      );

      res.json({ ok: true });
    }
  );

  router.post(
    '/chat/mod/reports/:reportId/handle',
    requireAuth,
    requirePermission('chat.moderate'),
    (req: AuthedChatRequest, res: Response) => {
      const reportId = String(req.params.reportId);
      const status = req.body?.status === 'actioned' ? 'actioned' : 'dismissed';
      const notes = sanitizeText(req.body?.notes, 500);
      const rep = db.prepare(`SELECT * FROM chat_reports WHERE id = ? LIMIT 1`).get(reportId) as
        | Record<string, unknown>
        | undefined;
      if (!rep) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }

      db.prepare(
        `UPDATE chat_reports SET status = ?, resolution_notes = ?, handled_by = ?, handled_at = datetime('now') WHERE id = ?`
      ).run(status, notes || null, req.authUser!.id, reportId);

      if (status === 'actioned' && req.body?.deleteMessage) {
        const settings = getChatSettings();
        const retainUntil = new Date(Date.now() + settings.deletedEvidenceRetentionDays * 86_400_000).toISOString();
        db.prepare(
          `UPDATE chat_messages
           SET moderation_status = 'deleted_by_moderator',
               retained_original_body = COALESCE(retained_original_body, body),
               retained_until = ?,
               moderator_reason = ?,
               moderated_by = ?,
               moderated_at = datetime('now'),
               body = '[Message removed by moderator]'
           WHERE id = ?`
        ).run(retainUntil, notes || 'Actioned from member report', req.authUser!.id, String(rep.message_id));
        broadcastRealtimeEvent({
          type: 'chat_message_deleted',
          payload: { roomId: String(rep.room_id), messageId: String(rep.message_id), status: 'deleted_by_moderator' },
        });
      }

      db.prepare(
        `INSERT INTO chat_moderation_logs (id, actor_user_id, room_id, message_id, action, reason)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(uid(), req.authUser!.id, String(rep.room_id), String(rep.message_id), `report_${status}`, notes || 'Handled report');

      res.json({ ok: true });
    }
  );

  router.post('/chat/mod/bans', requireAuth, requirePermission('chat.moderate'), (req: AuthedChatRequest, res: Response) => {
    const targetUserId = sanitizeText(req.body?.userId, 80);
    const roomId = sanitizeText(req.body?.roomId, 80) || null;
    const banType = ['timeout', 'kick', 'ban'].includes(req.body?.banType) ? String(req.body.banType) : 'timeout';
    const durationMinutes = Math.max(5, Math.min(525600, Number(req.body?.durationMinutes || 60)));
    const reason = sanitizeText(req.body?.reason, 300);

    if (!targetUserId || reason.length < 3) {
      res.status(400).json({ error: 'Target member and a clear moderation reason are required.' });
      return;
    }

    const expiresAt = banType === 'timeout' ? new Date(Date.now() + durationMinutes * 60_000).toISOString() : null;
    const banId = uid();
    db.prepare(
      `INSERT INTO chat_bans (id, user_id, room_id, ban_type, reason, expires_at, is_active, issued_by)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(banId, targetUserId, roomId, banType, reason, expiresAt, req.authUser!.id);

    if (banType === 'kick' && roomId) {
      db.prepare(
        `INSERT INTO chat_room_members (room_id, user_id, removed_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(room_id, user_id) DO UPDATE SET removed_at = datetime('now')`
      ).run(roomId, targetUserId);
    }

    db.prepare(
      `INSERT INTO chat_moderation_logs (id, actor_user_id, target_user_id, room_id, action, reason, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(uid(), req.authUser!.id, targetUserId, roomId, banType, reason, JSON.stringify({ durationMinutes, expiresAt }));

    escalateRepeatOffenderToDeveloper({ userId: targetUserId, roomId: roomId || 'global', reason, matchedRuleCount: 1 });
    res.status(201).json({ id: banId });
  });

  router.delete('/chat/mod/bans/:id', requireAuth, requirePermission('chat.moderate'), (req: AuthedChatRequest, res: Response) => {
    const banId = String(req.params.id);
    const ban = db.prepare(`SELECT * FROM chat_bans WHERE id = ? LIMIT 1`).get(banId) as Record<string, unknown> | undefined;
    if (!ban) {
      res.status(404).json({ error: 'Ban record not found.' });
      return;
    }
    db.prepare(`UPDATE chat_bans SET is_active = 0, revoked_by = ?, revoked_at = datetime('now') WHERE id = ?`).run(
      req.authUser!.id,
      banId
    );
    if (ban.room_id) {
      db.prepare(`UPDATE chat_room_members SET removed_at = NULL WHERE room_id = ? AND user_id = ?`).run(
        String(ban.room_id),
        String(ban.user_id)
      );
    }
    db.prepare(
      `INSERT INTO chat_moderation_logs (id, actor_user_id, target_user_id, room_id, action, reason)
       VALUES (?, ?, ?, ?, 'ban_revoked', 'Revoked by moderator')`
    ).run(uid(), req.authUser!.id, String(ban.user_id), ban.room_id ? String(ban.room_id) : null);
    res.json({ ok: true });
  });

  router.get('/chat/mod/logs', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const canSee =
      req.authUser!.roleSlug === 'developer' ||
      req.authUser!.permissions.includes('chat.moderate') ||
      req.authUser!.permissions.includes('chat.audit');
    if (!canSee) {
      res.status(403).json({ error: 'Permission required.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT l.*,
                COALESCE(ua_act.chat_display_name, ua_act.full_name, 'Auto Safety Filter') as actor_name,
                COALESCE(ua_tgt.chat_display_name, ua_tgt.full_name) as target_name,
                cr.name as room_name,
                cm.retained_original_body
         FROM chat_moderation_logs l
         LEFT JOIN user_accounts ua_act ON ua_act.id = l.actor_user_id
         LEFT JOIN user_accounts ua_tgt ON ua_tgt.id = l.target_user_id
         LEFT JOIN chat_rooms cr ON cr.id = l.room_id
         LEFT JOIN chat_messages cm ON cm.id = l.message_id
         ORDER BY l.created_at DESC LIMIT 120`
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      logs: rows.map((r) => ({
        id: r.id,
        actorName: r.actor_name,
        targetName: r.target_name || null,
        roomName: r.room_name || null,
        action: r.action,
        reason: r.reason,
        retainedEvidence: r.retained_original_body || null,
        createdAt: r.created_at,
      })),
    });
  });

  router.get('/chat/mod/scam-rules', requireAuth, requirePermission('chat.moderate'), (_req: AuthedChatRequest, res: Response) => {
    const rows = db.prepare(`SELECT * FROM chat_scam_rules ORDER BY created_at ASC`).all() as Array<Record<string, unknown>>;
    res.json({
      rules: rows.map((r) => ({
        id: r.id,
        ruleType: r.rule_type,
        pattern: r.pattern,
        action: r.action,
        severity: r.severity,
        description: r.description,
        isActive: Boolean(r.is_active),
      })),
    });
  });

  router.post('/chat/mod/scam-rules', requireAuth, requirePermission('chat.moderate'), (req: AuthedChatRequest, res: Response) => {
    const ruleType = ['keyword', 'regex', 'profanity'].includes(req.body?.ruleType) ? String(req.body.ruleType) : 'keyword';
    const pattern = sanitizeText(req.body?.pattern, 200);
    const action = ['hold', 'flag', 'block'].includes(req.body?.action) ? String(req.body.action) : 'hold';
    const severity = ['low', 'medium', 'high'].includes(req.body?.severity) ? String(req.body.severity) : 'medium';
    const description = sanitizeText(req.body?.description, 200);

    if (!pattern) {
      res.status(400).json({ error: 'Pattern or keyword is required.' });
      return;
    }
    if (ruleType !== 'keyword') {
      try {
        new RegExp(pattern, 'i');
      } catch {
        res.status(400).json({ error: 'Invalid regular expression syntax.' });
        return;
      }
    }

    const id = uid();
    db.prepare(
      `INSERT INTO chat_scam_rules (id, rule_type, pattern, action, severity, description, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, ruleType, pattern, action, severity, description, req.authUser!.id);
    logActivity(req.authUser!.id, 'chat_scam_rule_created', 'chat', { id, ruleType, pattern });
    res.status(201).json({ id });
  });

  router.put('/chat/mod/scam-rules/:id', requireAuth, requirePermission('chat.moderate'), (req: AuthedChatRequest, res: Response) => {
    const id = String(req.params.id);
    const isActive = req.body?.isActive !== false ? 1 : 0;
    const action = ['hold', 'flag', 'block'].includes(req.body?.action) ? String(req.body.action) : undefined;
    if (action) {
      db.prepare(`UPDATE chat_scam_rules SET is_active = ?, action = ?, updated_at = datetime('now') WHERE id = ?`).run(
        isActive,
        action,
        id
      );
    } else {
      db.prepare(`UPDATE chat_scam_rules SET is_active = ?, updated_at = datetime('now') WHERE id = ?`).run(isActive, id);
    }
    res.json({ ok: true });
  });

  router.delete('/chat/mod/scam-rules/:id', requireAuth, requirePermission('chat.moderate'), (req: AuthedChatRequest, res: Response) => {
    db.prepare(`DELETE FROM chat_scam_rules WHERE id = ?`).run(String(req.params.id));
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // 7. ROOM MANAGEMENT (CREATE / RENAME / ARCHIVE / DELETE / LOCK / SLOW MODE)
  // --------------------------------------------------------------------------
  router.post('/chat/admin/rooms', requireAuth, requirePermission('chat.rooms.manage'), (req: AuthedChatRequest, res: Response) => {
    const name = sanitizeText(req.body?.name, 80);
    const description = sanitizeText(req.body?.description, 300);
    const roomType = ['lesson', 'general', 'premium', 'announcements', 'staff', 'signal_discussion'].includes(req.body?.roomType)
      ? String(req.body.roomType)
      : 'general';
    const allowedPlanSlugs = Array.isArray(req.body?.allowedPlanSlugs)
      ? req.body.allowedPlanSlugs.map((s: unknown) => String(s))
      : ['free_trial', 'standard', 'premium'];
    const membersCanPost = req.body?.membersCanPost !== false ? 1 : 0;
    const courseId = sanitizeText(req.body?.courseId, 80) || null;
    const lessonId = sanitizeText(req.body?.lessonId, 80) || null;

    if (!name) {
      res.status(400).json({ error: 'Room name is required.' });
      return;
    }
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${uid().slice(0, 5)}`;
    const id = uid();
    db.prepare(
      `INSERT INTO chat_rooms (id, slug, name, description, room_type, course_id, lesson_id, allowed_plan_slugs, members_can_post, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, slug, name, description, roomType, courseId, lessonId, JSON.stringify(allowedPlanSlugs), membersCanPost, req.authUser!.id);

    logActivity(req.authUser!.id, 'chat_room_created', 'chat', { id, name, roomType });
    broadcastRealtimeEvent({ type: 'chat_room_updated', payload: { roomId: id } });
    res.status(201).json({ id, slug });
  });

  router.put('/chat/admin/rooms/:id', requireAuth, requirePermission('chat.rooms.manage'), (req: AuthedChatRequest, res: Response) => {
    const id = String(req.params.id);
    const existing = db.prepare(`SELECT * FROM chat_rooms WHERE id = ? AND deleted_at IS NULL LIMIT 1`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    const name = sanitizeText(req.body?.name, 80) || String(existing.name);
    const description = typeof req.body?.description === 'string' ? sanitizeText(req.body.description, 300) : String(existing.description);
    const allowedPlanSlugs = Array.isArray(req.body?.allowedPlanSlugs)
      ? JSON.stringify(req.body.allowedPlanSlugs.map((s: unknown) => String(s)))
      : String(existing.allowed_plan_slugs);
    const membersCanPost = req.body?.membersCanPost !== undefined ? (req.body.membersCanPost ? 1 : 0) : Number(existing.members_can_post);
    const slowModeSeconds = req.body?.slowModeSeconds !== undefined ? Math.max(0, Math.min(3600, Number(req.body.slowModeSeconds))) : Number(existing.slow_mode_seconds);
    const isLocked = req.body?.isLocked !== undefined ? (req.body.isLocked ? 1 : 0) : Number(existing.is_locked);
    const isArchived = req.body?.isArchived !== undefined ? (req.body.isArchived ? 1 : 0) : Number(existing.is_archived);
    const aiStudyBotEnabled = req.body?.aiStudyBotEnabled !== undefined ? (req.body.aiStudyBotEnabled ? 1 : 0) : Number(existing.ai_study_bot_enabled);

    db.prepare(
      `UPDATE chat_rooms
       SET name = ?, description = ?, allowed_plan_slugs = ?, members_can_post = ?,
           slow_mode_seconds = ?, is_locked = ?, is_archived = ?, ai_study_bot_enabled = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(name, description, allowedPlanSlugs, membersCanPost, slowModeSeconds, isLocked, isArchived, aiStudyBotEnabled, id);

    db.prepare(
      `INSERT INTO chat_moderation_logs (id, actor_user_id, room_id, action, reason)
       VALUES (?, ?, ?, 'room_updated', ?)`
    ).run(uid(), req.authUser!.id, id, `Locked=${isLocked}, Slow=${slowModeSeconds}s, Post=${membersCanPost}, Archived=${isArchived}`);

    broadcastRealtimeEvent({ type: 'chat_room_updated', payload: { roomId: id } });
    res.json({ ok: true });
  });

  router.delete('/chat/admin/rooms/:id', requireAuth, requirePermission('chat.rooms.manage'), (req: AuthedChatRequest, res: Response) => {
    const id = String(req.params.id);
    db.prepare(`UPDATE chat_rooms SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(id);
    logActivity(req.authUser!.id, 'chat_room_deleted', 'chat', { roomId: id });
    broadcastRealtimeEvent({ type: 'chat_room_updated', payload: { roomId: id } });
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // 8. PRIVATE 1-TO-1 SUPPORT CHAT & OPTIONAL MEMBER-TO-MEMBER DMs
  // --------------------------------------------------------------------------
  router.get('/chat/support/conversations', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const isSupport = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('chat.support');

    const rows = db
      .prepare(
        `SELECT sc.*,
                COALESCE(ua_mem.chat_display_name, ua_mem.full_name) as member_name,
                ua_mem.phone_number as member_phone,
                COALESCE(ua_stf.chat_display_name, ua_stf.full_name) as assigned_staff_name
         FROM support_conversations sc
         JOIN user_accounts ua_mem ON ua_mem.id = sc.member_user_id
         LEFT JOIN user_accounts ua_stf ON ua_stf.id = sc.assigned_staff_id
         ${isSupport ? '' : 'WHERE sc.member_user_id = ?'}
         ORDER BY CASE sc.status WHEN 'open' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, sc.last_message_at DESC
         LIMIT 100`
      )
      .all(...(isSupport ? [] : [userId])) as Array<Record<string, unknown>>;

    const staffList = isSupport
      ? (db
          .prepare(
            `SELECT ua.id, ua.full_name, r.slug as role_slug FROM user_accounts ua
             JOIN roles r ON r.id = ua.role_id
             WHERE r.slug IN ('developer', 'admin', 'staff') AND ua.account_status = 'active'`
          )
          .all() as Array<{ id: string; full_name: string; role_slug: string }>)
      : [];

    res.json({
      conversations: rows.map((r) => ({
        id: r.id,
        memberUserId: r.member_user_id,
        memberName: r.member_name,
        memberPhone: r.member_phone,
        assignedStaffId: r.assigned_staff_id || null,
        assignedStaffName: r.assigned_staff_name || null,
        subject: r.subject,
        status: r.status,
        lastMessageAt: r.last_message_at,
        createdAt: r.created_at,
      })),
      staffMembers: staffList.map((s) => ({ id: s.id, name: s.full_name, roleSlug: s.role_slug })),
    });
  });

  router.post('/chat/support/conversations', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const userId = req.authUser!.id;
    const subject = sanitizeText(req.body?.subject, 120);
    const message = sanitizeText(req.body?.message, 2000);
    if (!subject || !message) {
      res.status(400).json({ error: 'Support subject and initial message are required.' });
      return;
    }

    const convId = uid();
    const msgId = uid();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO support_conversations (id, member_user_id, subject, status, last_message_at, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`
    ).run(convId, userId, subject, nowIso, nowIso, nowIso);

    db.prepare(
      `INSERT INTO support_messages (id, conversation_id, sender_user_id, body, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(msgId, convId, userId, message, nowIso);

    // Notify staff holding chat.support
    const supportStaff = db
      .prepare(
        `SELECT DISTINCT ua.id FROM user_accounts ua
         JOIN roles r ON r.id = ua.role_id
         LEFT JOIN user_permission_overrides upo ON upo.user_id = ua.id AND upo.granted = 1
         LEFT JOIN permissions p ON p.id = upo.permission_id
         WHERE ua.account_status = 'active' AND (r.slug = 'developer' OR p.code = 'chat.support')`
      )
      .all() as Array<{ id: string }>;

    if (supportStaff.length > 0) {
      enqueueNotificationsForUsers({
        userIds: supportStaff.map((s) => s.id),
        category: 'chat_support',
        title: `New Support Ticket: ${subject}`,
        body: message.slice(0, 120),
        deepLinkTab: 'chat_cms',
        deepLinkId: convId,
        createdBy: userId,
      });
    }

    broadcastRealtimeEvent({
      type: 'support_message_created',
      payload: { conversationId: convId, messageId: msgId, memberUserId: userId },
    });

    res.status(201).json({ id: convId });
  });

  router.get('/chat/support/conversations/:id/messages', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const convId = String(req.params.id);
    const conv = db.prepare(`SELECT * FROM support_conversations WHERE id = ? LIMIT 1`).get(convId) as
      | Record<string, unknown>
      | undefined;
    if (!conv) {
      res.status(404).json({ error: 'Support conversation not found.' });
      return;
    }

    const isSupport = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('chat.support');
    if (!isSupport && String(conv.member_user_id) !== req.authUser!.id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const msgs = db
      .prepare(
        `SELECT sm.*, COALESCE(ua.chat_display_name, ua.full_name) as sender_name, r.slug as sender_role
         FROM support_messages sm
         JOIN user_accounts ua ON ua.id = sm.sender_user_id
         JOIN roles r ON r.id = ua.role_id
         WHERE sm.conversation_id = ?
         ORDER BY sm.created_at ASC`
      )
      .all(convId) as Array<Record<string, unknown>>;

    res.json({
      messages: msgs.map((m) => ({
        id: m.id,
        conversationId: m.conversation_id,
        senderUserId: m.sender_user_id,
        senderName: m.sender_name,
        senderRole: m.sender_role,
        body: m.body,
        createdAt: m.created_at,
      })),
    });
  });

  router.post('/chat/support/conversations/:id/messages', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const convId = String(req.params.id);
    const conv = db.prepare(`SELECT * FROM support_conversations WHERE id = ? LIMIT 1`).get(convId) as
      | Record<string, unknown>
      | undefined;
    if (!conv) {
      res.status(404).json({ error: 'Support conversation not found.' });
      return;
    }

    const isSupport = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('chat.support');
    if (!isSupport && String(conv.member_user_id) !== req.authUser!.id) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const body = sanitizeText(req.body?.body, 2000);
    const clientMessageId = sanitizeText(req.body?.clientMessageId, 100) || null;
    if (!body) {
      res.status(400).json({ error: 'Reply cannot be empty.' });
      return;
    }

    if (clientMessageId) {
      const dup = db.prepare(`SELECT id FROM support_messages WHERE client_message_id = ? LIMIT 1`).get(clientMessageId);
      if (dup) {
        res.json({ idempotentReplay: true, id: (dup as { id: string }).id });
        return;
      }
    }

    const msgId = uid();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO support_messages (id, conversation_id, sender_user_id, client_message_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(msgId, convId, req.authUser!.id, clientMessageId, body, nowIso);

    const nextStatus = isSupport && conv.status === 'open' ? 'pending' : isSupport ? String(conv.status) : 'open';
    db.prepare(
      `UPDATE support_conversations SET last_message_at = ?, status = ?, assigned_staff_id = COALESCE(assigned_staff_id, ?), updated_at = ? WHERE id = ?`
    ).run(nowIso, nextStatus, isSupport ? req.authUser!.id : null, nowIso, convId);

    if (isSupport) {
      enqueueNotificationsForUsers({
        userIds: [String(conv.member_user_id)],
        category: 'chat_support',
        title: `Support Reply: ${String(conv.subject)}`,
        body: body.slice(0, 120),
        deepLinkTab: 'chat',
        deepLinkId: convId,
        createdBy: req.authUser!.id,
      });
    }

    broadcastRealtimeEvent({
      type: 'support_message_created',
      payload: { conversationId: convId, messageId: msgId, memberUserId: String(conv.member_user_id) },
    });

    res.status(201).json({ id: msgId, createdAt: nowIso });
  });

  router.put('/chat/support/conversations/:id', requireAuth, requirePermission('chat.support'), (req: AuthedChatRequest, res: Response) => {
    const convId = String(req.params.id);
    const status = ['open', 'pending', 'resolved'].includes(req.body?.status) ? String(req.body.status) : undefined;
    const assignedStaffId = req.body?.assignedStaffId !== undefined ? sanitizeText(req.body.assignedStaffId, 80) || null : undefined;

    const conv = db.prepare(`SELECT * FROM support_conversations WHERE id = ? LIMIT 1`).get(convId) as
      | Record<string, unknown>
      | undefined;
    if (!conv) {
      res.status(404).json({ error: 'Support conversation not found.' });
      return;
    }

    db.prepare(
      `UPDATE support_conversations
       SET status = ?, assigned_staff_id = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      status || String(conv.status),
      assignedStaffId !== undefined ? assignedStaffId : ((conv.assigned_staff_id as string | null) ?? null),
      convId
    );

    logActivity(req.authUser!.id, 'support_conversation_updated', 'chat', { convId, status, assignedStaffId });
    res.json({ ok: true });
  });

  // Member-to-Member DMs (Strictly OFF by default unless Developer switches chat_settings.dm_enabled ON)
  router.get('/chat/dm/conversations', requireAuth, (req: AuthedChatRequest, res: Response) => {
    if (req.authUser!.roleSlug === 'member' && !getEffectiveChatMemberPlan(req.authUser!.id).isActive) {
      res.status(403).json({ error: 'An active membership is required for private messages.' });
      return;
    }
    const settings = getChatSettings();
    if (!settings.dmEnabled) {
      res.status(403).json({
        error: 'Member-to-member private messages are disabled by platform policy to prevent off-platform scams.',
        dmEnabled: false,
      });
      return;
    }

    const userId = req.authUser!.id;
    const partners = db
      .prepare(
        `SELECT DISTINCT
           CASE WHEN sender_user_id = ? THEN recipient_user_id ELSE sender_user_id END as partner_id
         FROM direct_messages
         WHERE sender_user_id = ? OR recipient_user_id = ?`
      )
      .all(userId, userId, userId) as Array<{ partner_id: string }>;

    const contacts = db
      .prepare(
        `SELECT ua.id, COALESCE(ua.chat_display_name, ua.full_name) as display_name, r.slug as role_slug
         FROM user_accounts ua JOIN roles r ON r.id = ua.role_id
         WHERE ua.account_status = 'active' AND ua.id <> ?
         ORDER BY display_name ASC LIMIT 50`
      )
      .all(userId) as Array<{ id: string; display_name: string; role_slug: string }>;

    res.json({
      dmEnabled: true,
      partnerIds: partners.map((p) => p.partner_id),
      contacts: contacts.map((c) => ({ id: c.id, displayName: c.display_name, roleSlug: c.role_slug })),
    });
  });

  router.get('/chat/dm/with/:userId', requireAuth, (req: AuthedChatRequest, res: Response) => {
    if (req.authUser!.roleSlug === 'member' && !getEffectiveChatMemberPlan(req.authUser!.id).isActive) {
      res.status(403).json({ error: 'An active membership is required for private messages.' });
      return;
    }
    const settings = getChatSettings();
    if (!settings.dmEnabled) {
      res.status(403).json({ error: 'Member-to-member private messages are disabled.' });
      return;
    }
    const me = req.authUser!.id;
    const other = String(req.params.userId);
    const msgs = db
      .prepare(
        `SELECT * FROM direct_messages
         WHERE ((sender_user_id = ? AND recipient_user_id = ?) OR (sender_user_id = ? AND recipient_user_id = ?))
           AND moderation_status = 'visible'
         ORDER BY created_at ASC LIMIT 100`
      )
      .all(me, other, other, me) as Array<Record<string, unknown>>;

    res.json({
      messages: msgs.map((m) => ({
        id: m.id,
        senderUserId: m.sender_user_id,
        recipientUserId: m.recipient_user_id,
        body: m.body,
        createdAt: m.created_at,
      })),
    });
  });

  router.post('/chat/dm/with/:userId', requireAuth, (req: AuthedChatRequest, res: Response) => {
    if (req.authUser!.roleSlug === 'member' && !getEffectiveChatMemberPlan(req.authUser!.id).isActive) {
      res.status(403).json({ error: 'An active membership is required for private messages.' });
      return;
    }
    const settings = getChatSettings();
    if (!settings.dmEnabled) {
      res.status(403).json({ error: 'Member-to-member private messages are disabled.' });
      return;
    }
    const me = req.authUser!.id;
    const other = String(req.params.userId);
    const target = db.prepare("SELECT r.slug as role_slug FROM user_accounts ua JOIN roles r ON r.id = ua.role_id WHERE ua.id = ? AND ua.account_status = 'active' LIMIT 1").get(other) as { role_slug: string } | undefined;
    if (!target || other === me) {
      res.status(404).json({ error: 'Recipient not found.' });
      return;
    }
    const body = sanitizeText(req.body?.body, 1500);
    if (!body) {
      res.status(400).json({ error: 'Message text is required.' });
      return;
    }

    const ent = req.authUser!.roleSlug === 'member' ? getEffectiveChatMemberPlan(me) : { isNewMemberRestricted: false };
    const safety = evaluateMessageSafety({
      body,
      userId: me,
      roleSlug: req.authUser!.roleSlug,
      isNewMemberRestricted: ent.isNewMemberRestricted,
      newMemberDays: settings.newMemberRestrictionDays,
    });
    if (safety.action === 'block' || safety.action === 'held') {
      res.status(403).json({ error: safety.reasons[0] || 'Message blocked by anti-scam filter.' });
      return;
    }

    const id = uid();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO direct_messages (id, sender_user_id, recipient_user_id, client_message_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, me, other, sanitizeText(req.body?.clientMessageId, 100) || null, body, nowIso);

    broadcastRealtimeEvent({
      type: 'dm_message_created',
      targetUserId: other,
      payload: { id, senderUserId: me, body, createdAt: nowIso },
    });

    res.status(201).json({ id, createdAt: nowIso });
  });

  // --------------------------------------------------------------------------
  // 9. LIVE CLASSES & Q&A SESSIONS (CONNECTING PROMPT 3 scheduled_live_classes)
  // --------------------------------------------------------------------------
  router.get('/chat/live-classes', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const isHost = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('chat.live_classes');
    const ent = req.authUser!.roleSlug === 'member'
      ? getEffectiveChatMemberPlan(req.authUser!.id)
      : { planSlug: 'premium', isActive: true };
    const canJoinPaid = canJoinLiveVideoRooms(req.authUser!.id, req.authUser!.roleSlug, req.authUser!.permissions);

    const rows = db
      .prepare(
        `SELECT slc.*,
                COALESCE(ua.chat_display_name, ua.full_name, 'XVII Host') as host_name,
                c.title as course_title,
                cr.name as room_name,
                (SELECT COUNT(*) FROM live_class_attendance lca WHERE lca.live_class_id = slc.id) as attendance_count
         FROM scheduled_live_classes slc
         LEFT JOIN user_accounts ua ON ua.id = slc.host_user_id
         LEFT JOIN courses c ON c.id = slc.course_id
         LEFT JOIN chat_rooms cr ON cr.id = slc.room_id
         ORDER BY CASE slc.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, slc.starts_at ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const visible = rows.filter((r) => {
      if (isHost) return true;
      if (!ent.isActive && !canJoinPaid) return false;
      if (!areSubscriptionsEnforced()) return true;
      const plans = safeParseJson<string[]>(r.allowed_plan_slugs, ['free_trial', 'standard', 'premium']);
      return plans.includes(ent.planSlug);
    });

    res.json({
      liveClassesLocked: !canJoinPaid,
      liveClassesLockMessage: canJoinPaid ? null : LIVE_CLASSES_PAID_ONLY_MESSAGE,
      upgradeTab: canJoinPaid ? null : 'pricing',
      liveClasses: visible.map((r) => ({
        id: r.id,
        courseId: r.course_id,
        courseTitle: r.course_title || null,
        lessonId: r.lesson_id,
        roomId: r.room_id,
        roomName: r.room_name || null,
        hostUserId: r.host_user_id,
        hostName: r.host_name,
        title: r.title,
        description: r.description,
        startsAt: r.starts_at,
        durationMinutes: Number(r.duration_minutes || 60),
        timezone: String(r.timezone || 'Africa/Lusaka'),
        allowedPlanSlugs: safeParseJson<string[]>(r.allowed_plan_slugs, []),
        status: r.status,
        stream: resolveLiveStreamDescriptor(r, { revealJoinUrl: canJoinPaid, hostAlways: isHost }),
        canJoin: canJoinPaid,
        isHost,
        qaMode: Boolean(r.qa_mode),
        slowModeSeconds: Number(r.slow_mode_seconds || 0),
        muteAll: Boolean(r.mute_all),
        roomLocked: Boolean(r.room_locked),
        replayLessonId: r.replay_lesson_id || null,
        replayUrl: String(r.replay_url || ''),
        attendanceCount: Number(r.attendance_count || 0),
        endedAt: r.ended_at || null,
      })),
    });
  });

  router.post('/chat/live-classes', requireAuth, requirePermission('chat.live_classes'), (req: AuthedChatRequest, res: Response) => {
    const title = sanitizeText(req.body?.title, 140);
    const description = sanitizeText(req.body?.description, 600);
    const startsAt = sanitizeText(req.body?.startsAt, 60);
    const durationMinutes = Math.max(10, Math.min(480, Number(req.body?.durationMinutes || 60)));
    const timezone = sanitizeText(req.body?.timezone, 60) || 'Africa/Lusaka';
    const roomId = sanitizeText(req.body?.roomId, 80) || null;
    const courseId = sanitizeText(req.body?.courseId, 80) || null;
    const allowedPlanSlugs = Array.isArray(req.body?.allowedPlanSlugs)
      ? req.body.allowedPlanSlugs.map((s: unknown) => String(s))
      : ['free_trial', 'standard', 'premium'];
    const externalStreamUrl = sanitizeText(req.body?.externalStreamUrl, 500);
    const requestedProvider = String(req.body?.streamProvider || 'jitsi');
    const streamProvider =
      requestedProvider === 'cloudflare_stream_live' && paidLiveProviderEnabled()
        ? 'cloudflare_stream_live'
        : requestedProvider === 'external_link' && /^https:\/\//.test(externalStreamUrl)
          ? 'external_link'
          : 'jitsi';
    if (startsAt && Number.isNaN(new Date(startsAt).getTime())) {
      res.status(400).json({ error: 'Scheduled date/time is not valid.' });
      return;
    }

    if (!title || !startsAt) {
      res.status(400).json({ error: 'Title and scheduled date/time are required.' });
      return;
    }

    const id = uid();
    db.prepare(
      `INSERT INTO scheduled_live_classes (
         id, course_id, room_id, host_user_id, title, description, starts_at, duration_minutes,
         allowed_plan_slugs, status, timezone, stream_provider, external_stream_url, qa_mode, jitsi_room
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, 1, ?)`
    ).run(
      id,
      courseId,
      roomId,
      req.authUser!.id,
      title,
      description,
      new Date(startsAt).toISOString(),
      durationMinutes,
      JSON.stringify(allowedPlanSlugs),
      timezone,
      streamProvider,
      externalStreamUrl,
      streamProvider === 'jitsi' ? generateJitsiRoomName(title) : null
    );

    logActivity(req.authUser!.id, 'live_class_scheduled', 'chat', { id, title, startsAt });
    broadcastRealtimeEvent({ type: 'live_class_updated', payload: { liveClassId: id } });
    res.status(201).json({ id });
  });

  router.put('/chat/live-classes/:id', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const id = String(req.params.id);
    const hostCheck = db.prepare(`SELECT host_user_id FROM scheduled_live_classes WHERE id = ? LIMIT 1`).get(id) as { host_user_id: string } | undefined;
    const mePut = req.authUser!;
    if (!(mePut.roleSlug === 'developer' || mePut.roleSlug === 'admin' || mePut.permissions.includes('chat.live_classes') || hostCheck?.host_user_id === mePut.id)) {
      res.status(403).json({ error: 'Only the host of this class or an admin can change it.' });
      return;
    }
    const existing = db.prepare(`SELECT * FROM scheduled_live_classes WHERE id = ? LIMIT 1`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Live class session not found.' });
      return;
    }

    const status = ['scheduled', 'live', 'completed', 'cancelled'].includes(req.body?.status)
      ? String(req.body.status)
      : String(existing.status);
    const qaMode = req.body?.qaMode !== undefined ? (req.body.qaMode ? 1 : 0) : Number(existing.qa_mode);
    const slowModeSeconds =
      req.body?.slowModeSeconds !== undefined ? Math.max(0, Math.min(600, Number(req.body.slowModeSeconds))) : Number(existing.slow_mode_seconds);
    const muteAll = req.body?.muteAll !== undefined ? (req.body.muteAll ? 1 : 0) : Number(existing.mute_all);
    const roomLocked = req.body?.roomLocked !== undefined ? (req.body.roomLocked ? 1 : 0) : Number(existing.room_locked);
    const externalStreamUrl =
      typeof req.body?.externalStreamUrl === 'string'
        ? sanitizeText(req.body.externalStreamUrl, 500)
        : String(existing.external_stream_url || '');
    const endedAt = status === 'completed' ? new Date().toISOString() : ((existing.ended_at as string | null) || null);

    db.prepare(
      `UPDATE scheduled_live_classes
       SET status = ?, qa_mode = ?, slow_mode_seconds = ?, mute_all = ?, room_locked = ?, external_stream_url = ?, ended_at = ?
       WHERE id = ?`
    ).run(status, qaMode, slowModeSeconds, muteAll, roomLocked, externalStreamUrl, endedAt, id);

    if (existing.room_id) {
      db.prepare(`UPDATE chat_rooms SET is_locked = ?, slow_mode_seconds = ?, updated_at = datetime('now') WHERE id = ?`).run(
        roomLocked,
        slowModeSeconds,
        String(existing.room_id)
      );
    }

    logActivity(req.authUser!.id, 'live_class_host_controls_updated', 'chat', {
      id,
      status,
      qaMode,
      slowModeSeconds,
      muteAll,
      roomLocked,
    });
    broadcastRealtimeEvent({ type: 'live_class_updated', payload: { liveClassId: id, status } });
    res.json({ ok: true });
  });

  router.get('/chat/live-classes/:id/attendance', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const hostRow = db.prepare(`SELECT host_user_id FROM scheduled_live_classes WHERE id = ? LIMIT 1`).get(String(req.params.id)) as { host_user_id: string } | undefined;
    const canSeeAtt = req.authUser!.roleSlug === 'developer' || req.authUser!.roleSlug === 'admin' || req.authUser!.permissions.includes('chat.live_classes') || hostRow?.host_user_id === req.authUser!.id;
    if (!canSeeAtt) {
      res.status(403).json({ error: 'Only the host or an admin can view attendance.' });
      return;
    }
    const rows = db
      .prepare(
        `SELECT lca.user_id, lca.joined_at, lca.last_seen_at, lca.is_muted, lca.removed_at, COALESCE(ua.chat_display_name, ua.full_name) as name, r.slug as role_slug
         FROM live_class_attendance lca JOIN user_accounts ua ON ua.id = lca.user_id JOIN roles r ON r.id = ua.role_id
         WHERE lca.live_class_id = ? ORDER BY lca.joined_at ASC`
      )
      .all(String(req.params.id)) as Array<Record<string, unknown>>;
    res.json({
      attendance: rows.map((a) => ({ userId: a.user_id, name: a.name, roleSlug: a.role_slug, joinedAt: a.joined_at, lastSeenAt: a.last_seen_at, isMuted: Boolean(a.is_muted), isRemoved: Boolean(a.removed_at) })),
    });
  });

  // Host controls: mute / unmute / remove / restore one participant (class host, admin or developer only)
  router.post('/chat/live-classes/:id/participants/:userId', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const id = String(req.params.id);
    const targetUserId = String(req.params.userId);
    const live = db.prepare(`SELECT id, host_user_id, room_id FROM scheduled_live_classes WHERE id = ? LIMIT 1`).get(id) as
      | { id: string; host_user_id: string; room_id: string | null }
      | undefined;
    if (!live) {
      res.status(404).json({ error: 'Live class not found.' });
      return;
    }
    const me = req.authUser!;
    if (!(me.roleSlug === 'developer' || me.roleSlug === 'admin' || live.host_user_id === me.id)) {
      res.status(403).json({ error: 'Only the host of this class or an admin can manage participants.' });
      return;
    }
    const action = String(req.body?.action || '');
    if (!['mute', 'unmute', 'remove', 'restore'].includes(action)) {
      res.status(400).json({ error: 'Action must be mute, unmute, remove or restore.' });
      return;
    }
    if (targetUserId === live.host_user_id) {
      res.status(400).json({ error: 'The host cannot be muted or removed.' });
      return;
    }
    const attended = db.prepare(`SELECT 1 FROM live_class_attendance WHERE live_class_id = ? AND user_id = ? LIMIT 1`).get(id, targetUserId);
    if (!attended) {
      res.status(404).json({ error: 'That member has not joined this class.' });
      return;
    }
    if (action === 'mute' || action === 'unmute') {
      db.prepare(`UPDATE live_class_attendance SET is_muted = ? WHERE live_class_id = ? AND user_id = ?`).run(action === 'mute' ? 1 : 0, id, targetUserId);
    } else {
      db.prepare(`UPDATE live_class_attendance SET removed_at = ? WHERE live_class_id = ? AND user_id = ?`).run(action === 'remove' ? new Date().toISOString() : null, id, targetUserId);
      if (live.room_id) {
        db.prepare(
          `INSERT INTO chat_room_members (room_id, user_id, removed_at) VALUES (?, ?, ?)
           ON CONFLICT(room_id, user_id) DO UPDATE SET removed_at = excluded.removed_at`
        ).run(live.room_id, targetUserId, action === 'remove' ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null);
      }
    }
    logActivity(me.id, 'live_class_participant_' + action, 'chat', { liveClassId: id, targetUserId });
    broadcastRealtimeEvent({ type: 'live_class_updated', payload: { liveClassId: id } });
    res.json({ ok: true, action });
  });

  router.post('/chat/live-classes/:id/join', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const id = String(req.params.id);
    const userId = req.authUser!.id;
    const liveRow = db.prepare(`SELECT * FROM scheduled_live_classes WHERE id = ? LIMIT 1`).get(id) as Record<string, unknown> | undefined;
    if (!liveRow) {
      res.status(404).json({ error: 'Live class not found.' });
      return;
    }
    const isHostJoin = req.authUser!.roleSlug === 'developer' || req.authUser!.permissions.includes('chat.live_classes');
    if (!canJoinLiveVideoRooms(userId, req.authUser!.roleSlug, req.authUser!.permissions)) {
      res.status(403).json({ error: LIVE_CLASSES_PAID_ONLY_MESSAGE, liveClassesLocked: true, upgradeTab: 'pricing' });
      return;
    }
    if (req.authUser!.roleSlug === 'member') {
      const entJ = getEffectiveChatMemberPlan(userId);
      const plansJ = safeParseJson<string[]>(liveRow.allowed_plan_slugs, []);
      if (!entJ.isActive || (areSubscriptionsEnforced() && plansJ.length > 0 && !plansJ.includes(entJ.planSlug))) {
        res.status(403).json({ error: 'Your plan does not include this live class.' });
        return;
      }
      if (getActiveChatBanOrMute(userId, null).isBanned) {
        res.status(403).json({ error: 'You cannot join live classes while banned from community chat.' });
        return;
      }
    }
    const removedRow = db.prepare(`SELECT removed_at FROM live_class_attendance WHERE live_class_id = ? AND user_id = ? LIMIT 1`).get(id, userId) as { removed_at: string | null } | undefined;
    if (removedRow?.removed_at && !isHostJoin && req.authUser!.roleSlug !== 'admin') {
      res.status(403).json({ error: 'You were removed from this live class by the host.' });
      return;
    }
    const streamJ = resolveLiveStreamDescriptor(liveRow, { revealJoinUrl: true, hostAlways: isHostJoin });
    if (!streamJ.joinUrl) {
      res.status(409).json({ error: 'This class opens 15 minutes before the start time.', joinOpensAt: streamJ.joinOpensAt });
      return;
    }
    db.prepare(
      `INSERT INTO live_class_attendance (live_class_id, user_id, joined_at, last_seen_at)
       VALUES (?, ?, datetime('now'), datetime('now'))
       ON CONFLICT(live_class_id, user_id) DO UPDATE SET last_seen_at = datetime('now')`
    ).run(id, userId);

    const cnt = db.prepare(`SELECT COUNT(*) as cnt FROM live_class_attendance WHERE live_class_id = ?`).get(id) as {
      cnt: number;
    };
    res.json({ ok: true, attendanceCount: cnt.cnt, joinUrl: streamJ.joinUrl, provider: streamJ.provider });
  });

  router.get('/chat/live-classes/:id/questions', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const id = String(req.params.id);
    const viewerId = req.authUser!.id;
    const rows = db
      .prepare(
        `SELECT q.*, COALESCE(ua.chat_display_name, ua.full_name) as author_name, r.slug as author_role,
                (SELECT COUNT(*) FROM live_class_question_upvotes u WHERE u.question_id = q.id) as upvotes,
                EXISTS(SELECT 1 FROM live_class_question_upvotes u2 WHERE u2.question_id = q.id AND u2.user_id = ?) as upvoted_by_me
         FROM live_class_questions q
         JOIN user_accounts ua ON ua.id = q.user_id
         JOIN roles r ON r.id = ua.role_id
         WHERE q.live_class_id = ?
         ORDER BY q.is_pinned DESC, q.is_answered ASC, upvotes DESC, q.created_at ASC`
      )
      .all(viewerId, id) as Array<Record<string, unknown>>;

    res.json({
      questions: rows.map((q) => ({
        id: q.id,
        liveClassId: q.live_class_id,
        userId: q.user_id,
        authorName: q.author_name,
        authorRole: q.author_role,
        questionText: q.question_text,
        isPinned: Boolean(q.is_pinned),
        isAnswered: Boolean(q.is_answered),
        upvotes: Number(q.upvotes || 0),
        upvotedByMe: Boolean(q.upvoted_by_me),
        createdAt: q.created_at,
      })),
    });
  });

  router.post('/chat/live-classes/:id/questions', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const liveClassId = String(req.params.id);
    const text = sanitizeText(req.body?.questionText, 600);
    if (text.length < 4) {
      res.status(400).json({ error: 'Please write a clear question (at least 4 characters).' });
      return;
    }
    const partState = db.prepare(`SELECT is_muted, removed_at FROM live_class_attendance WHERE live_class_id = ? AND user_id = ? LIMIT 1`).get(liveClassId, req.authUser!.id) as { is_muted: number; removed_at: string | null } | undefined;
    if (partState?.removed_at || partState?.is_muted) {
      res.status(403).json({ error: partState.removed_at ? 'You were removed from this live class by the host.' : 'The host has muted you in this live class.' });
      return;
    }

    const qid = uid();
    db.prepare(`INSERT INTO live_class_questions (id, live_class_id, user_id, question_text) VALUES (?, ?, ?, ?)`).run(
      qid,
      liveClassId,
      req.authUser!.id,
      text
    );
    broadcastRealtimeEvent({ type: 'live_class_updated', payload: { liveClassId } });
    res.status(201).json({ id: qid });
  });

  router.post('/chat/live-classes/questions/:qid/upvote', requireAuth, (req: AuthedChatRequest, res: Response) => {
    const qid = String(req.params.qid);
    const userId = req.authUser!.id;
    const exists = db
      .prepare(`SELECT 1 FROM live_class_question_upvotes WHERE question_id = ? AND user_id = ?`)
      .get(qid, userId);

    if (exists) {
      db.prepare(`DELETE FROM live_class_question_upvotes WHERE question_id = ? AND user_id = ?`).run(qid, userId);
    } else {
      db.prepare(`INSERT INTO live_class_question_upvotes (question_id, user_id) VALUES (?, ?)`).run(qid, userId);
    }

    const q = db.prepare(`SELECT live_class_id FROM live_class_questions WHERE id = ? LIMIT 1`).get(qid) as
      | { live_class_id: string }
      | undefined;
    if (q) broadcastRealtimeEvent({ type: 'live_class_updated', payload: { liveClassId: q.live_class_id } });
    res.json({ ok: true, upvoted: !exists });
  });

  router.put(
    '/chat/live-classes/questions/:qid',
    requireAuth,
    requirePermission('chat.live_classes'),
    (req: AuthedChatRequest, res: Response) => {
      const qid = String(req.params.qid);
      const q = db.prepare(`SELECT * FROM live_class_questions WHERE id = ? LIMIT 1`).get(qid) as
        | Record<string, unknown>
        | undefined;
      if (!q) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }

      const isPinned = req.body?.isPinned !== undefined ? (req.body.isPinned ? 1 : 0) : Number(q.is_pinned);
      const isAnswered = req.body?.isAnswered !== undefined ? (req.body.isAnswered ? 1 : 0) : Number(q.is_answered);

      db.prepare(
        `UPDATE live_class_questions
         SET is_pinned = ?, is_answered = ?, answered_by = ?, answered_at = ?
         WHERE id = ?`
      ).run(isPinned, isAnswered, isAnswered ? req.authUser!.id : null, isAnswered ? new Date().toISOString() : null, qid);

      broadcastRealtimeEvent({ type: 'live_class_updated', payload: { liveClassId: String(q.live_class_id) } });
      res.json({ ok: true });
    }
  );

  router.post(
    '/chat/live-classes/:id/attach-replay',
    requireAuth,
    requirePermission('chat.live_classes'),
    (req: AuthedChatRequest, res: Response) => {
      const id = String(req.params.id);
      const lessonId = sanitizeText(req.body?.lessonId, 80);
      const replayUrl = sanitizeText(req.body?.replayUrl, 500);
      if (!lessonId || !replayUrl) {
        res.status(400).json({ error: 'Select a target lesson and provide the replay URL.' });
        return;
      }

      const lesson = db.prepare(`SELECT id, title, blocks FROM lessons WHERE id = ? LIMIT 1`).get(lessonId) as
        | { id: string; title: string; blocks: string }
        | undefined;
      if (!lesson) {
        res.status(404).json({ error: 'Target lesson not found.' });
        return;
      }

      const live = db.prepare(`SELECT title FROM scheduled_live_classes WHERE id = ? LIMIT 1`).get(id) as
        | { title: string }
        | undefined;
      if (!live) {
        res.status(404).json({ error: 'Live session not found.' });
        return;
      }

      const blocks = safeParseJson<Array<Record<string, unknown>>>(lesson.blocks, []);
      blocks.push({
        id: `replay-${id}`,
        type: 'external_link',
        title: `Live Class Replay: ${live.title}`,
        url: replayUrl,
        description: 'Recorded live session attached from Community Live Classes.',
      });

      db.prepare(`UPDATE lessons SET blocks = ?, updated_at = datetime('now') WHERE id = ?`).run(
        JSON.stringify(blocks),
        lessonId
      );
      db.prepare(`UPDATE scheduled_live_classes SET replay_lesson_id = ?, replay_url = ?, status = 'completed' WHERE id = ?`).run(
        lessonId,
        replayUrl,
        id
      );

      logActivity(req.authUser!.id, 'live_class_replay_attached', 'chat', { liveClassId: id, lessonId, replayUrl });
      broadcastRealtimeEvent({ type: 'live_class_updated', payload: { liveClassId: id } });
      res.json({ ok: true, lessonTitle: lesson.title });
    }
  );

  // --------------------------------------------------------------------------
  // 10. DEVELOPER CHAT HEALTH MONITOR, SETTINGS & RETENTION CLEANUP
  // --------------------------------------------------------------------------
  router.get('/chat/dev/health', requireAuth, requireDeveloper, (_req: AuthedChatRequest, res: Response) => {
    const settings = getChatSettings();
    const totalMessages = (db.prepare(`SELECT COUNT(*) as cnt FROM chat_messages`).get() as { cnt: number }).cnt;
    const heldCount = (
      db.prepare(`SELECT COUNT(*) as cnt FROM chat_messages WHERE moderation_status = 'held'`).get() as { cnt: number }
    ).cnt;
    const openReports = (
      db.prepare(`SELECT COUNT(*) as cnt FROM chat_reports WHERE status = 'open'`).get() as { cnt: number }
    ).cnt;
    const activeBans = (
      db.prepare(`SELECT COUNT(*) as cnt FROM chat_bans WHERE is_active = 1`).get() as { cnt: number }
    ).cnt;
    const recentChatErrors = db
      .prepare(`SELECT id, module, severity, message, created_at FROM error_logs WHERE module LIKE 'chat%' ORDER BY created_at DESC LIMIT 20`)
      .all();

    const perRoomStats = db
      .prepare(
        `SELECT cr.id, cr.name, cr.room_type, COUNT(cm.id) as message_count
         FROM chat_rooms cr LEFT JOIN chat_messages cm ON cm.room_id = cr.id
         WHERE cr.deleted_at IS NULL GROUP BY cr.id ORDER BY message_count DESC`
      )
      .all();

    const lessonsList = db
      .prepare(`SELECT id, title FROM lessons WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 40`)
      .all();

    res.json({
      settings,
      metrics: {
        onlineUsersCount: getOnlineUsers().length,
        totalMessages,
        heldCount,
        openReports,
        activeBans,
      },
      perRoomStats,
      recentChatErrors,
      lessonsList,
    });
  });

  router.put('/chat/dev/settings', requireAuth, requireDeveloper, (req: AuthedChatRequest, res: Response) => {
    const cur = getChatSettings();
    const body = req.body || {};

    const dmEnabled = body.dmEnabled !== undefined ? (body.dmEnabled ? 1 : 0) : cur.dmEnabled ? 1 : 0;
    const aiStudyBotEnabled = body.aiStudyBotEnabled !== undefined ? (body.aiStudyBotEnabled ? 1 : 0) : cur.aiStudyBotEnabled ? 1 : 0;
    const editDeleteWindowMinutes = Math.max(1, Math.min(1440, Number(body.editDeleteWindowMinutes ?? cur.editDeleteWindowMinutes)));
    const newMemberRestrictionDays = Math.max(0, Math.min(90, Number(body.newMemberRestrictionDays ?? cur.newMemberRestrictionDays)));
    const chatRetentionDays = Math.max(7, Math.min(3650, Number(body.chatRetentionDays ?? cur.chatRetentionDays)));
    const deletedEvidenceRetentionDays = Math.max(
      7,
      Math.min(3650, Number(body.deletedEvidenceRetentionDays ?? cur.deletedEvidenceRetentionDays))
    );
    const rateLimitMessagesPerMinute = Math.max(1, Math.min(120, Number(body.rateLimitMessagesPerMinute ?? cur.rateLimitMessagesPerMinute)));
    const maxAttachmentMb = Math.max(1, Math.min(25, Number(body.maxAttachmentMb ?? cur.maxAttachmentMb)));
    const testModeDeveloperOnly =
      body.testModeDeveloperOnly !== undefined ? (body.testModeDeveloperOnly ? 1 : 0) : cur.testModeDeveloperOnly ? 1 : 0;

    db.prepare(
      `INSERT INTO chat_settings (
         key, dm_enabled, ai_study_bot_enabled, edit_delete_window_minutes,
         new_member_restriction_days, chat_retention_days, deleted_evidence_retention_days,
         rate_limit_messages_per_minute, max_attachment_mb, test_mode_developer_only, updated_by, updated_at
       ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         dm_enabled = excluded.dm_enabled,
         ai_study_bot_enabled = excluded.ai_study_bot_enabled,
         edit_delete_window_minutes = excluded.edit_delete_window_minutes,
         new_member_restriction_days = excluded.new_member_restriction_days,
         chat_retention_days = excluded.chat_retention_days,
         deleted_evidence_retention_days = excluded.deleted_evidence_retention_days,
         rate_limit_messages_per_minute = excluded.rate_limit_messages_per_minute,
         max_attachment_mb = excluded.max_attachment_mb,
         test_mode_developer_only = excluded.test_mode_developer_only,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(
      dmEnabled,
      aiStudyBotEnabled,
      editDeleteWindowMinutes,
      newMemberRestrictionDays,
      chatRetentionDays,
      deletedEvidenceRetentionDays,
      rateLimitMessagesPerMinute,
      maxAttachmentMb,
      testModeDeveloperOnly,
      req.authUser!.id
    );

    logActivity(req.authUser!.id, 'chat_settings_updated', 'chat', { dmEnabled, chatRetentionDays, newMemberRestrictionDays });
    res.json({ settings: getChatSettings() });
  });

  router.post('/chat/dev/retention-cleanup', requireAuth, requireDeveloper, (req: AuthedChatRequest, res: Response) => {
    const result = runChatRetentionCleanup();
    logActivity(req.authUser!.id, 'chat_retention_cleanup_manual', 'chat', result);
    res.json({ ok: true, ...result });
  });

  // Error boundary catch for chat router
  router.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    logErrorToDb('chat.router', 'error', err.message, err.stack || null, { path: req.originalUrl });
    res.status(500).json({ error: 'Community chat encountered a temporary issue. Other modules remain unaffected.' });
  });

  return router;
}
