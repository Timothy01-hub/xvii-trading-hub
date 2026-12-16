import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  Flag,
  Hash,
  Headphones,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Pin,
  Send,
  ShieldAlert,
  ThumbsUp,
  Trash2,
  Users,
  Video,
} from 'lucide-react';
import { apiFetch, openRealtimeStream } from '../../lib/api';
import { DeveloperChatSettingsView, DirectMessagesView, RoomAdminView } from './ChatExtras';
import type { UserProfile } from '../../types/foundation';

interface Props {
  currentUser: UserProfile;
  mode: 'member' | 'staff';
  onNavigate?: (tab: string) => void;
}

interface Room {
  id: string;
  name: string;
  description: string;
  roomType: string;
  unreadCount: number;
  isLocked: boolean;
  membersCanPost: boolean;
  slowModeSeconds: number;
}
interface ChatMessage {
  id: string;
  roomId: string;
  userId: string;
  authorDisplayName: string;
  authorRoleSlug: string;
  authorRoleName: string;
  body: string;
  moderationStatus: string;
  isPinned: boolean;
  editedAt: string | null;
  createdAt: string;
  replyPreview: { id: string; authorName: string; body: string } | null;
  threadReplyCount?: number;
  reactions: Array<{ emoji: string; count: number; reactedByMe: boolean }>;
  attachments: Array<{ id: string; originalFilename: string; signedUrl: string }>;
}
interface Bootstrap {
  displayName: string | null;
  hasAcceptedRules: boolean;
  rulesDocument: { version: string; title: string; riskWarning: string; content: string } | null;
  banState: { isBanned: boolean; isMuted: boolean; mutedUntil: string | null; reason: string | null };
  entitlement: { planSlug: string; isActive: boolean; isNewMemberRestricted: boolean };
  onlineUsers: Array<{ userId: string; displayName: string; roleSlug: string }>;
  settings: { maxAttachmentMb: number; editDeleteWindowMinutes: number };
}
interface LiveClass {
  id: string;
  title: string;
  description: string;
  hostName: string;
  hostUserId?: string;
  startsAt: string;
  durationMinutes: number;
  status: string;
  attendanceCount: number;
  replayUrl: string;
  isHost?: boolean;
  stream: { provider: string; joinUrl: string | null; joinOpensAt: string | null; note: string };
}
interface Question {
  id: string;
  authorName: string;
  questionText: string;
  isPinned: boolean;
  isAnswered: boolean;
  upvotes: number;
  upvotedByMe: boolean;
}

const card = 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl';
const input =
  'w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated,var(--bg-surface))] border border-[var(--border-subtle)] text-sm text-[var(--text-primary)]';
const btn = 'px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[36px] disabled:opacity-50';
const ghost = 'px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]';
const lusaka = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Lusaka', dateStyle: 'medium', timeStyle: 'short' }) + ' CAT';
const newClientId = () => (crypto.randomUUID ? crypto.randomUUID() : 'c' + Date.now() + Math.random().toString(36).slice(2));

function ErrorBar({ error, onClose }: { error: string; onClose: () => void }) {
  if (!error) return null;
  return (
    <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm flex justify-between gap-3">
      <span>{error}</span>
      <button type="button" onClick={onClose} className="text-xs underline">
        Dismiss
      </button>
    </div>
  );
}

export function CommunityChatPanel({ currentUser, mode, onNavigate }: Props) {
  const isDev = currentUser.roleSlug === 'developer';
  const has = (p: string) => isDev || currentUser.permissions.includes(p);
  const canModerate = has('chat.moderate');
  const canManageRooms = has('chat.rooms.manage');
  const canHost = has('chat.live_classes');
  const isSupport = has('chat.support');
  const tabs = [
    { id: 'rooms', label: 'Rooms', icon: Hash },
    { id: 'live', label: 'Live Classes', icon: Video },
    { id: 'dm', label: 'Messages', icon: MessageSquare },
    { id: 'support', label: mode === 'member' ? 'Support' : 'Support Inbox', icon: Headphones },
    ...(canModerate ? [{ id: 'mod', label: 'Moderation', icon: ShieldAlert }] : []),
    ...(canManageRooms ? [{ id: 'roomadmin', label: 'Room Admin', icon: Users }] : []),
    ...(isDev ? [{ id: 'devset', label: 'Chat Settings', icon: Lock }] : []),
  ];
  const [tab, setTab] = useState('rooms');
  const [liveNonce, setLiveNonce] = useState(0);
  const [roomNonce, setRoomNonce] = useState(0);
  const [lastEvent, setLastEvent] = useState<{ type: string; payload?: Record<string, unknown> } | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const close = openRealtimeStream(
      '/api/chat/stream',
      (evt) => {
        if (evt.type === 'live_class_updated') setLiveNonce((n) => n + 1);
        if (evt.type === 'chat_room_updated') setRoomNonce((n) => n + 1);
        setLastEvent({ type: evt.type, payload: evt.payload });
      },
      setConnected
    );
    return close;
  }, []);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
            {mode === 'member' ? 'Community & Live Classes' : 'Chat, Support & Live Classes'}
          </h2>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Moderated community rooms, mentor-led live classes and private support.
          </p>
        </div>
        <span className={'text-xs font-mono ' + (connected ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]')}>
          {connected ? '● live' : '○ reconnecting (auto-refresh every 20s)'}
        </span>
      </div>
      <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] overflow-x-auto">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={
                'pb-3 inline-flex items-center gap-2 text-sm font-semibold border-b-2 whitespace-nowrap ' +
                (tab === t.id ? 'border-[var(--accent-primary)] text-[var(--accent-text)]' : 'border-transparent text-[var(--text-muted)]')
              }
            >
              <Icon className="w-4 h-4" /> {t.label}
            </button>
          );
        })}
      </div>
      {tab === 'rooms' && <RoomsView currentUser={currentUser} mode={mode} canModerate={canModerate} lastEvent={lastEvent} roomNonce={roomNonce} />}
      {tab === 'live' && <LiveClassesView canHost={canHost} currentUser={currentUser} nonce={liveNonce} onNavigate={onNavigate} />}
      {tab === 'dm' && <DirectMessagesView currentUserId={currentUser.id} lastEvent={lastEvent} />}
      {tab === 'support' && <SupportView isSupport={isSupport && mode === 'staff'} lastEvent={lastEvent} />}
      {tab === 'mod' && canModerate && <ModerationView />}
      {tab === 'roomadmin' && canManageRooms && <RoomAdminView roomNonce={roomNonce} />}
      {tab === 'devset' && isDev && <DeveloperChatSettingsView />}
    </div>
  );
}

// ---------------------------------------------------------------------------
function RoomsView({
  currentUser,
  canModerate,
  lastEvent,
  roomNonce,
  mode,
}: {
  currentUser: UserProfile;
  mode: 'member' | 'staff';
  canModerate: boolean;
  lastEvent: { type: string; payload?: Record<string, unknown> } | null;
  roomNonce: number;
}) {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomId, setRoomId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pinned, setPinned] = useState<ChatMessage[]>([]);
  const [notice, setNotice] = useState('');
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  const [toast, setToast] = useState('');
  const linkRef = useRef<{ room: string; post: string } | null>(
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('room')
      ? { room: new URLSearchParams(window.location.search).get('room') || '', post: new URLSearchParams(window.location.search).get('post') || '' }
      : null
  );
  const [threadId, setThreadId] = useState('');
  const [threadReplies, setThreadReplies] = useState<ChatMessage[]>([]);
  const [threadText, setThreadText] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [sending, setSending] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadBoot = useCallback(async () => {
    try {
      setBoot(await apiFetch<Bootstrap>('/api/chat/bootstrap'));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  const loadRooms = useCallback(async () => {
    try {
      const r = await apiFetch<{ rooms: Room[] }>('/api/chat/rooms');
      setRooms(r.rooms);
      const want = linkRef.current?.room;
      if (want && !r.rooms.some((x) => x.id === want)) {
        linkRef.current = null;
        setError('That shared room is not available to your account.');
      }
      setRoomId((cur) => (want && r.rooms.some((x) => x.id === want) ? want : cur || r.rooms[0]?.id || ''));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    const link = linkRef.current;
    if (!link || !link.post || roomId !== link.room || messages.length === 0) return;
    const el = document.getElementById('msg-' + link.post);
    linkRef.current = null;
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('ring-2', 'ring-[var(--accent-primary)]', 'rounded-lg');
      setTimeout(() => el.classList.remove('ring-2', 'ring-[var(--accent-primary)]', 'rounded-lg'), 4000);
    } else {
      setInfo('The shared post is not in the latest messages of this room.');
    }
  }, [messages, roomId]);

  const loadMessages = useCallback(async () => {
    if (!roomId) return;
    try {
      const r = await apiFetch<{ messages: ChatMessage[]; pinnedMessages: ChatMessage[]; permanentSafetyNotice: string }>(
        '/api/chat/rooms/' + roomId + '/messages?limit=60'
      );
      setMessages(r.messages);
      setPinned(r.pinnedMessages);
      setNotice(r.permanentSafetyNotice);
      apiFetch('/api/chat/rooms/' + roomId + '/read', { method: 'POST' }).catch(() => {});
    } catch (e) {
      setError((e as Error).message);
    }
  }, [roomId]);

  useEffect(() => {
    loadBoot();
    loadRooms();
  }, [loadBoot, loadRooms, roomNonce]);
  useEffect(() => {
    loadMessages();
    const t = window.setInterval(loadMessages, 20_000); // polling fallback if SSE drops
    return () => window.clearInterval(t);
  }, [loadMessages]);
  useEffect(() => {
    if (!lastEvent) return;
    const rid = lastEvent.payload?.roomId;
    if (lastEvent.type.startsWith('chat_message') || lastEvent.type === 'chat_reaction_updated') {
      if (rid === roomId) loadMessages();
      else loadRooms();
    }
  }, [lastEvent]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const isMember = currentUser.roleSlug === 'member';
  const needsName = isMember && boot && !boot.displayName;
  const needsRules = isMember && boot && !boot.hasAcceptedRules;
  const room = rooms.find((r) => r.id === roomId);

  const loadThread = useCallback(async () => {
    if (!roomId || !threadId) return;
    try {
      setThreadReplies((await apiFetch<{ messages: ChatMessage[] }>('/api/chat/rooms/' + roomId + '/messages?parentId=' + threadId + '&limit=100')).messages);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [roomId, threadId]);
  useEffect(() => {
    void loadThread();
  }, [loadThread, lastEvent]);
  useEffect(() => {
    setThreadId('');
  }, [roomId]);
  const sendThreadReply = async () => {
    if (!threadId || !threadText.trim()) return;
    try {
      await apiFetch('/api/chat/rooms/' + roomId + '/messages', { method: 'POST', body: { body: threadText.trim(), clientMessageId: newClientId(), parentMessageId: threadId } });
      setThreadText('');
      await loadThread();
      await loadMessages();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const threadRoot = messages.find((m) => m.id === threadId);

  const send = async (attachmentId?: string) => {
    if (!roomId || (!text.trim() && !attachmentId)) return;
    setSending(true);
    setError('');
    try {
      const r = await apiFetch<{ heldForReview: boolean; safetyNotice: string | null }>('/api/chat/rooms/' + roomId + '/messages', {
        method: 'POST',
        body: { body: text.trim(), clientMessageId: newClientId(), replyToMessageId: replyTo?.id, attachmentId },
      });
      setText('');
      setReplyTo(null);
      if (r.heldForReview) setInfo(r.safetyNotice || 'Held for moderator review.');
      loadMessages();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const upload = async (file: File) => {
    const maxMb = boot?.settings.maxAttachmentMb || 5;
    if (file.size > maxMb * 1024 * 1024) {
      setError('Image is larger than ' + maxMb + ' MB.');
      return;
    }
    const base64Data = await new Promise<string>((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.onerror = () => rej(new Error('Could not read file'));
      fr.readAsDataURL(file);
    });
    try {
      const r = await apiFetch<{ attachment: { id: string } }>('/api/chat/attachments/upload', {
        method: 'POST',
        body: { filename: file.name, mimeType: file.type, base64Data },
      });
      await send(r.attachment.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      loadMessages();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (currentUser.subscriptionsEnforced !== false && boot && isMember && !boot.entitlement.isActive) {
    return (
      <div className={card + ' p-8 text-center space-y-2'}>
        <Lock className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
        <p className="text-sm font-medium text-[var(--text-primary)]">Community chat needs an active membership.</p>
        <p className="text-xs text-[var(--text-muted)]">Renew from Pricing & Checkout to rejoin the rooms and live classes.</p>
      </div>
    );
  }

  return (
    <>
    <div className="space-y-4">
      <ErrorBar error={error} onClose={() => setError('')} />
      {info && (
        <div className="p-3 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm flex justify-between">
          <span>{info}</span>
          <button type="button" className="text-xs underline" onClick={() => setInfo('')}>
            OK
          </button>
        </div>
      )}
      {needsRules && boot?.rulesDocument && (
        <section className={card + ' p-5 space-y-3'}>
          <h3 className="text-base font-semibold text-[var(--text-primary)]">{boot.rulesDocument.title}</h3>
          <p className="text-xs text-[var(--warning-text)]">{boot.rulesDocument.riskWarning}</p>
          <pre className="whitespace-pre-wrap text-xs text-[var(--text-secondary)] font-sans">{boot.rulesDocument.content}</pre>
          <button type="button" className={btn} onClick={() => act(async () => { await apiFetch('/api/chat/rules/accept', { method: 'POST' }); await loadBoot(); })}>
            I accept the Community Rules
          </button>
        </section>
      )}
      {needsName && (
        <section className={card + ' p-5 space-y-2'}>
          <h3 className="text-base font-semibold text-[var(--text-primary)]">Choose your chat name</h3>
          <p className="text-xs text-[var(--text-muted)]">3–24 letters, numbers, _ . or -. Your phone number is never shown.</p>
          <div className="flex gap-2">
            <input className={input} value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} placeholder="e.g. lusaka_trader" />
            <button type="button" className={btn} onClick={() => act(async () => { await apiFetch('/api/chat/display-name', { method: 'PUT', body: { displayName: nameDraft } }); await loadBoot(); })}>
              Save
            </button>
          </div>
        </section>
      )}
      {boot?.banState.isMuted && (
        <div className="p-3 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-sm">
          You are {boot.banState.isBanned ? 'banned' : 'muted'}
          {boot.banState.mutedUntil ? ' until ' + lusaka(boot.banState.mutedUntil) : ''}. {boot.banState.reason || ''}
        </div>
      )}

      <div className={"grid grid-cols-1 gap-4 " + (threadId ? "lg:grid-cols-[240px_1fr_320px]" : "lg:grid-cols-[240px_1fr]")}>
        <aside className={card + ' p-2 space-y-1 h-fit'}>
          {rooms.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRoomId(r.id)}
              className={
                'w-full text-left px-3 py-2 rounded-lg text-sm flex items-center justify-between gap-2 ' +
                (r.id === roomId ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'text-[var(--text-secondary)]')
              }
            >
              <span className="truncate inline-flex items-center gap-1.5">
                {r.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Hash className="w-3.5 h-3.5" />} {r.name}
              </span>
              {r.unreadCount > 0 && (
                <span className="text-[10px] font-mono px-1.5 rounded-full bg-[var(--accent-primary)] text-[var(--text-on-accent)]">{r.unreadCount}</span>
              )}
            </button>
          ))}
          {boot && (
            <p className="px-3 pt-2 text-[11px] text-[var(--text-muted)] inline-flex items-center gap-1">
              <Users className="w-3 h-3" /> {boot.onlineUsers.length} online
            </p>
          )}
        </aside>

        <section className={card + ' flex flex-col min-h-[480px]'}>
          <div className="px-4 py-3 border-b border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-[var(--text-primary)]">{room?.name || 'Select a room'}</p>
              {room && (
                <button type="button" className={ghost} onClick={() => setShareTarget({ kind: 'room', roomId: room.id, roomName: room.name, title: '#' + room.name, text: room.description || 'Community chat room on XVII Trading Hub', url: shareLink(mode, room.id) })}>
                  Share room
                </button>
              )}
            </div>
            <p className="text-xs text-[var(--text-muted)]">{room?.description}</p>
            {notice && <p className="mt-1 text-[11px] text-[var(--warning-text)]">{notice}</p>}
          </div>
          {pinned.length > 0 && (
            <div className="px-4 py-2 border-b border-[var(--border-subtle)] space-y-1">
              {pinned.map((p) => (
                <p key={p.id} className="text-xs text-[var(--text-secondary)] inline-flex gap-1.5">
                  <Pin className="w-3 h-3 mt-0.5" /> <b>{p.authorDisplayName}:</b> {p.body}
                </p>
              ))}
            </div>
          )}
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 max-h-[60vh]">
            {messages.length === 0 && <p className="text-xs text-[var(--text-muted)]">No messages yet. Say hello!</p>}
            {messages.map((m) => {
              const mine = m.userId === currentUser.id;
              const staff = m.authorRoleSlug !== 'member';
              const removed = m.moderationStatus.startsWith('deleted');
              return (
                <div key={m.id} id={"msg-" + m.id} className="group">
                  <div className="flex items-baseline gap-2">
                    <span className="text-sm font-semibold text-[var(--text-primary)]">{m.authorDisplayName}</span>
                    {staff && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold">
                        {m.authorRoleName} ✓
                      </span>
                    )}
                    <span className="text-[10px] text-[var(--text-muted)]">{lusaka(m.createdAt)}</span>
                    {m.moderationStatus === 'held' && <span className="text-[10px] text-[var(--warning-text)]">held for review</span>}
                    {m.editedAt && <span className="text-[10px] text-[var(--text-muted)]">(edited)</span>}
                  </div>
                  {m.replyPreview && (
                    <p className="text-[11px] text-[var(--text-muted)] border-l-2 border-[var(--border-subtle)] pl-2 my-0.5">
                      ↪ {m.replyPreview.authorName}: {m.replyPreview.body}
                    </p>
                  )}
                  <p className={'text-sm whitespace-pre-wrap break-words ' + (removed ? 'italic text-[var(--text-muted)]' : 'text-[var(--text-secondary)]')}>
                    {m.body}
                  </p>
                  {m.attachments.map((a) => (
                    <img key={a.id} src={a.signedUrl} alt={a.originalFilename} loading="lazy" className="mt-1 max-h-64 rounded-lg border border-[var(--border-subtle)]" />
                  ))}
                  {!removed && (
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      {m.reactions.map((r) => (
                        <button
                          key={r.emoji}
                          type="button"
                          onClick={() => act(() => apiFetch('/api/chat/messages/' + m.id + '/reactions', { method: 'POST', body: { emoji: r.emoji } }))}
                          className={ghost + (r.reactedByMe ? ' border-[var(--accent-primary)]' : '')}
                        >
                          {r.emoji} {r.count}
                        </button>
                      ))}
                      <span className="hidden group-hover:inline-flex gap-1.5">
                        {['👍', '🔥', '📈'].map((e) => (
                          <button key={e} type="button" className={ghost} onClick={() => act(() => apiFetch('/api/chat/messages/' + m.id + '/reactions', { method: 'POST', body: { emoji: e } }))}>
                            {e}
                          </button>
                        ))}
                        <button type="button" className={ghost} onClick={() => setReplyTo(m)}>
                          Reply
                        </button>
                        {!mine && (
                          <button
                            type="button"
                            className={ghost}
                            title="Report"
                            onClick={() => {
                              const reason = window.prompt('Report reason: scam, spam, harassment, impersonation, financial_advice or other', 'scam');
                              if (reason) act(async () => { await apiFetch('/api/chat/messages/' + m.id + '/report', { method: 'POST', body: { reasonCategory: reason.trim(), details: '' } }); setInfo('Thanks, moderators will review this message.'); });
                            }}
                          >
                            <Flag className="w-3 h-3" />
                          </button>
                        )}
                        {(mine || canModerate) && (
                          <button
                            type="button"
                            className={ghost}
                            title="Delete"
                            onClick={() => {
                              const reason = mine ? 'Deleted by author' : window.prompt('Reason for removal', 'Breaks community rules');
                              if (reason) act(() => apiFetch('/api/chat/messages/' + m.id, { method: 'DELETE', body: { reason, asModerator: !mine } }));
                            }}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                        {canModerate && (
                          <button type="button" className={ghost} title="Pin" onClick={() => act(() => apiFetch('/api/chat/messages/' + m.id + '/pin', { method: 'POST', body: { pinned: !m.isPinned } }))}>
                            <Pin className="w-3 h-3" />
                          </button>
                        )}
                        {canModerate && !mine && (
                          <button
                            type="button"
                            className={ghost}
                            onClick={() => {
                              const reason = window.prompt('Mute ' + m.authorDisplayName + ' for 60 minutes. Reason:', 'Spamming');
                              if (reason) act(() => apiFetch('/api/chat/mod/bans', { method: 'POST', body: { userId: m.userId, banType: 'timeout', durationMinutes: 60, reason } }));
                            }}
                          >
                            Mute 1h
                          </button>
                        )}
                      </span>
                    </div>
                  )}
                  {!removed && (
                    <button type="button" className="mt-1 text-[11px] font-semibold text-[var(--accent-text)] hover:underline" onClick={() => setThreadId(m.id)}>
                      <MessageSquare className="w-3 h-3 inline mr-1" />
                      {m.threadReplyCount ? m.threadReplyCount + (m.threadReplyCount === 1 ? ' reply' : ' replies') : 'Reply in thread'}
                    </button>
                  )}
                  {!removed && (
                    <button type="button" className="mt-1 ml-3 text-[11px] text-[var(--text-muted)] hover:underline" onClick={() => setShareTarget({ kind: 'post', roomId, roomName: room?.name || 'Room', title: 'Post by ' + m.authorDisplayName + ' in #' + (room?.name || 'room'), text: m.body.slice(0, 160), url: shareLink(mode, roomId, m.id) })}>
                      Share
                    </button>
                  )}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
          <div className="border-t border-[var(--border-subtle)] p-3 space-y-2">
            {replyTo && (
              <p className="text-xs text-[var(--text-muted)]">
                Replying to {replyTo.authorDisplayName}{' '}
                <button type="button" className="underline" onClick={() => setReplyTo(null)}>
                  cancel
                </button>
              </p>
            )}
            <div className="flex gap-2">
              <input
                className={input}
                value={text}
                maxLength={2000}
                disabled={!room || Boolean(needsName) || Boolean(needsRules)}
                placeholder={room && !room.membersCanPost && isMember ? 'Read-only room' : 'Write a message… (no links or phone numbers)'}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
              <button type="button" className={ghost} title="Attach image" disabled={!room} onClick={() => fileRef.current?.click()}>
                <ImageIcon className="w-4 h-4" />
              </button>
              <button type="button" className={btn} disabled={sending || !text.trim()} onClick={() => send()}>
                <Send className="w-4 h-4" />
              </button>
            </div>
          </div>
        </section>
        {threadId && (
          <aside className={card + ' flex flex-col w-full lg:w-full max-h-[70vh]'} aria-label="Thread">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] p-3">
              <p className="text-sm font-bold text-[var(--text-primary)]">Thread</p>
              <button type="button" className={ghost} onClick={() => setThreadId('')}>Close</button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {threadRoot && (
                <div className="pb-2 border-b border-[var(--border-subtle)]">
                  <p className="text-sm font-semibold text-[var(--text-primary)]">{threadRoot.authorDisplayName} <span className="text-[10px] font-normal text-[var(--text-muted)]">{lusaka(threadRoot.createdAt)}</span></p>
                  <p className="text-sm whitespace-pre-wrap break-words text-[var(--text-secondary)]">{threadRoot.body}</p>
                </div>
              )}
              {threadReplies.length === 0 && <p className="text-xs text-[var(--text-muted)]">No replies yet. Start the thread.</p>}
              {threadReplies.map((t) => (
                <div key={t.id}>
                  <p className="text-xs font-semibold text-[var(--text-primary)]">{t.authorDisplayName} <span className="text-[10px] font-normal text-[var(--text-muted)]">{lusaka(t.createdAt)}</span></p>
                  <p className="text-sm whitespace-pre-wrap break-words text-[var(--text-secondary)]">{t.moderationStatus.startsWith('deleted') ? '[message removed]' : t.body}</p>
                </div>
              ))}
            </div>
            <div className="border-t border-[var(--border-subtle)] p-3 flex gap-2">
              <input className={input} value={threadText} maxLength={2000} placeholder="Reply in thread…" onChange={(e) => setThreadText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendThreadReply(); } }} />
              <button type="button" className={btn} disabled={!threadText.trim()} onClick={() => void sendThreadReply()}><Send className="w-4 h-4" /></button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
      {shareTarget && <ShareSheet target={shareTarget} onClose={() => setShareTarget(null)} onToast={(t) => { setToast(t); setTimeout(() => setToast(''), 2500); }} />}
      {toast && <div role="status" className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-3 py-2 rounded-lg bg-[var(--text-primary)] text-[var(--bg-surface,#fff)] text-xs shadow-lg">{toast}</div>}
    </>
  );
}


// ---------------------------------------------------------------------------
function LiveClassesView({ canHost, currentUser, nonce, onNavigate }: { canHost: boolean; currentUser: UserProfile; nonce: number; onNavigate?: (tab: string) => void }) {
  const [lockedMsg, setLockedMsg] = useState('');
  const [classes, setClasses] = useState<LiveClass[]>([]);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [attendance, setAttendance] = useState<Array<{ userId: string; name: string; joinedAt: string; isMuted?: boolean; isRemoved?: boolean }>>([]);
  const [q, setQ] = useState('');
  const me = currentUser;
  const openClass = classes.find((c) => c.id === openId);
  const openManage = canHost || me?.roleSlug === 'admin' || Boolean(openClass && me?.id && openClass.hostUserId === me.id);
  const canManage = (lc: LiveClass) => canHost || me?.roleSlug === 'admin' || Boolean(me?.id && lc.hostUserId === me.id);
  const [form, setForm] = useState({ title: '', description: '', startsAt: '', durationMinutes: 60, plans: 'free_trial,standard,premium', externalStreamUrl: '' });

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ liveClasses: LiveClass[]; liveClassesLocked?: boolean; liveClassesLockMessage?: string | null }>('/api/chat/live-classes');
      setClasses(r.liveClasses);
      setLockedMsg(
        currentUser.subscriptionsEnforced !== false && r.liveClassesLocked
          ? r.liveClassesLockMessage || 'Live classes are for paying members.'
          : ''
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  const loadDetail = useCallback(async () => {
    if (!openId) return;
    try {
      setQuestions((await apiFetch<{ questions: Question[] }>('/api/chat/live-classes/' + openId + '/questions')).questions);
      if (openManage) setAttendance((await apiFetch<{ attendance: Array<{ userId: string; name: string; joinedAt: string }> }>('/api/chat/live-classes/' + openId + '/attendance')).attendance);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [openId, openManage]);
  useEffect(() => {
    load();
    loadDetail();
  }, [load, loadDetail, nonce]);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
      await loadDetail();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const join = (lc: LiveClass) =>
    run(async () => {
      const r = await apiFetch<{ joinUrl: string }>('/api/chat/live-classes/' + lc.id + '/join', { method: 'POST' });
      window.open(r.joinUrl, '_blank', 'noopener,noreferrer');
      setOpenId(lc.id);
    });

  return (
    <div className="space-y-4">
      <ErrorBar error={error} onClose={() => setError('')} />
      <p className="text-xs text-[var(--text-muted)]">
        Classes run in free Jitsi Meet rooms that open in a new tab. Times are Lusaka time (CAT). Join opens 15 minutes before the start.
      </p>
      {lockedMsg && (
        <div className="p-3.5 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2"><Lock className="w-4 h-4" /> {lockedMsg}</span>
          {onNavigate && (
            <button type="button" className={btn} onClick={() => onNavigate('pricing')}>
              View plans & subscribe
            </button>
          )}
        </div>
      )}
      {canHost && (
        <section className={card + ' p-4 space-y-2'}>
          <h3 className="text-sm font-semibold text-[var(--text-primary)] inline-flex items-center gap-2">
            <CalendarClock className="w-4 h-4" /> Schedule a live class
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input className={input} placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            <input className={input} type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} />
            <input className={input} type="number" min={10} max={480} value={form.durationMinutes} onChange={(e) => setForm({ ...form, durationMinutes: Number(e.target.value) })} />
            <input className={input} placeholder="Plans (comma separated)" value={form.plans} onChange={(e) => setForm({ ...form, plans: e.target.value })} />
            <input className={input + ' sm:col-span-2'} placeholder="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <input className={input + ' sm:col-span-2'} placeholder="Optional: your own https:// meeting link (leave empty for a free Jitsi room)" value={form.externalStreamUrl} onChange={(e) => setForm({ ...form, externalStreamUrl: e.target.value })} />
          </div>
          <button
            type="button"
            className={btn}
            disabled={!form.title || !form.startsAt}
            onClick={() =>
              run(async () => {
                await apiFetch('/api/chat/live-classes', {
                  method: 'POST',
                  body: {
                    title: form.title,
                    description: form.description,
                    startsAt: new Date(form.startsAt).toISOString(),
                    durationMinutes: form.durationMinutes,
                    timezone: 'Africa/Lusaka',
                    allowedPlanSlugs: form.plans.split(',').map((s) => s.trim()).filter(Boolean),
                    streamProvider: form.externalStreamUrl ? 'external_link' : 'jitsi',
                    externalStreamUrl: form.externalStreamUrl,
                  },
                });
                setForm({ ...form, title: '', description: '', startsAt: '', externalStreamUrl: '' });
              })
            }
          >
            Schedule
          </button>
        </section>
      )}
      {classes.length === 0 && <div className={card + ' p-8 text-center text-sm text-[var(--text-muted)]'}>No live classes scheduled yet.</div>}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {classes.map((lc) => (
          <section key={lc.id} className={card + ' p-4 space-y-2'}>
            <div className="flex justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-[var(--text-primary)]">{lc.title}</p>
                <p className="text-xs text-[var(--text-muted)]">
                  {lusaka(lc.startsAt)} · {lc.durationMinutes} min · Host {lc.hostName}
                </p>
              </div>
              <span className={'text-[10px] h-fit px-2 py-0.5 rounded-full font-semibold ' + (lc.status === 'live' ? 'bg-[var(--danger-bg)] text-[var(--danger-text)]' : 'bg-[var(--accent-soft)] text-[var(--accent-text)]')}>
                {lc.status.toUpperCase()}
              </span>
            </div>
            {lc.description && <p className="text-xs text-[var(--text-secondary)]">{lc.description}</p>}
            <div className="flex flex-wrap gap-2">
              {lc.stream.joinUrl ? (
                <button type="button" className={btn} onClick={() => join(lc)}>
                  <Video className="w-3.5 h-3.5 inline mr-1" /> Join class
                </button>
              ) : lc.status === 'scheduled' && lc.stream.joinOpensAt ? (
                <span className="text-xs text-[var(--text-muted)]">Join opens {lusaka(lc.stream.joinOpensAt)}</span>
              ) : null}
              {lc.replayUrl && (
                <a className={ghost} href={lc.replayUrl} target="_blank" rel="noopener noreferrer">
                  Watch recording
                </a>
              )}
              <button type="button" className={ghost} onClick={() => setOpenId(openId === lc.id ? '' : lc.id)}>
                <MessageSquare className="w-3 h-3 inline" /> Q&A
              </button>
              {canManage(lc) && lc.status === 'scheduled' && (
                <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/live-classes/' + lc.id, { method: 'PUT', body: { status: 'live' } }))}>
                  Go live
                </button>
              )}
              {canManage(lc) && lc.status === 'live' && (
                <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/live-classes/' + lc.id, { method: 'PUT', body: { status: 'completed' } }))}>
                  End class
                </button>
              )}
              {canManage(lc) && lc.status === 'scheduled' && (
                <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/live-classes/' + lc.id, { method: 'PUT', body: { status: 'cancelled' } }))}>
                  Cancel
                </button>
              )}
              {canHost && (lc.status === 'completed' || lc.status === 'live') && (
                <button
                  type="button"
                  className={ghost}
                  onClick={() => {
                    const replayUrl = window.prompt('Recording link (e.g. unlisted YouTube or Google Drive link):');
                    if (!replayUrl) return;
                    const lessonId = window.prompt('Lesson ID to attach the recording to (from Lessons & Builder):');
                    if (lessonId) run(() => apiFetch('/api/chat/live-classes/' + lc.id + '/attach-replay', { method: 'POST', body: { lessonId, replayUrl } }));
                  }}
                >
                  Attach recording
                </button>
              )}
            </div>
            {canHost && <p className="text-[11px] text-[var(--text-muted)]">{lc.attendanceCount} attended · {lc.stream.note}</p>}
            {openId === lc.id && (
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                <div className="flex gap-2">
                  <input className={input} placeholder="Ask the host a question" value={q} onChange={(e) => setQ(e.target.value)} />
                  <button type="button" className={btn} disabled={q.trim().length < 4} onClick={() => run(async () => { await apiFetch('/api/chat/live-classes/' + lc.id + '/questions', { method: 'POST', body: { questionText: q } }); setQ(''); })}>
                    Ask
                  </button>
                </div>
                {questions.map((qq) => (
                  <div key={qq.id} className="flex items-start justify-between gap-2 text-xs">
                    <p className={qq.isAnswered ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-secondary)]'}>
                      {qq.isPinned && '📌 '}
                      <b>{qq.authorName}:</b> {qq.questionText}
                    </p>
                    <span className="flex gap-1 shrink-0">
                      <button type="button" className={ghost + (qq.upvotedByMe ? ' border-[var(--accent-primary)]' : '')} onClick={() => run(() => apiFetch('/api/chat/live-classes/questions/' + qq.id + '/upvote', { method: 'POST' }))}>
                        <ThumbsUp className="w-3 h-3 inline" /> {qq.upvotes}
                      </button>
                      {canHost && (
                        <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/live-classes/questions/' + qq.id, { method: 'PUT', body: { isAnswered: !qq.isAnswered } }))}>
                          {qq.isAnswered ? 'Reopen' : 'Answered'}
                        </button>
                      )}
                    </span>
                  </div>
                ))}
                {canManage(lc) && attendance.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-[11px] font-semibold text-[var(--text-muted)]">Participants ({attendance.length})</p>
                    {attendance.map((a) => (
                      <div key={a.userId} className="flex items-center justify-between gap-2 text-xs">
                        <span className={a.isRemoved ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-secondary)]'}>
                          {a.name}{a.isMuted && !a.isRemoved ? ' (muted)' : ''}{a.isRemoved ? ' (removed)' : ''}
                        </span>
                        {a.userId !== lc.hostUserId && (
                          <span className="flex gap-1 shrink-0">
                            {!a.isRemoved && (
                              <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/live-classes/' + lc.id + '/participants/' + a.userId, { method: 'POST', body: { action: a.isMuted ? 'unmute' : 'mute' } }))}>
                                {a.isMuted ? 'Unmute' : 'Mute'}
                              </button>
                            )}
                            <button type="button" className={ghost} onClick={() => { if (a.isRemoved || confirm('Remove ' + a.name + ' from this class?')) run(() => apiFetch('/api/chat/live-classes/' + lc.id + '/participants/' + a.userId, { method: 'POST', body: { action: a.isRemoved ? 'restore' : 'remove' } })); }}>
                              {a.isRemoved ? 'Restore' : 'Remove'}
                            </button>
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
interface SupportConv {
  id: string;
  memberName: string;
  subject: string;
  status: string;
  lastMessageAt: string;
  assignedStaffName: string | null;
}
function SupportView({ isSupport, lastEvent }: { isSupport: boolean; lastEvent: { type: string; payload?: Record<string, unknown> } | null }) {
  const [convs, setConvs] = useState<SupportConv[]>([]);
  const [openId, setOpenId] = useState('');
  const [msgs, setMsgs] = useState<Array<{ id: string; senderName: string; senderRole: string; body: string; createdAt: string }>>([]);
  const [reply, setReply] = useState('');
  const [subject, setSubject] = useState('');
  const [first, setFirst] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setConvs((await apiFetch<{ conversations: SupportConv[] }>('/api/chat/support/conversations')).conversations);
      if (openId) setMsgs((await apiFetch<{ messages: typeof msgs }>('/api/chat/support/conversations/' + openId + '/messages')).messages);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [openId]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (lastEvent?.type === 'support_message_created') load();
  }, [lastEvent]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="space-y-4">
      <ErrorBar error={error} onClose={() => setError('')} />
      <p className="text-xs text-[var(--warning-text)]">Staff will never ask for your PIN, password or mobile money details.</p>
      {!isSupport && (
        <section className={card + ' p-4 space-y-2'}>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Start a private support chat</h3>
          <input className={input} placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <textarea className={input} rows={3} placeholder="How can we help?" value={first} onChange={(e) => setFirst(e.target.value)} />
          <button type="button" className={btn} disabled={!subject || !first} onClick={() => run(async () => { const r = await apiFetch<{ id: string }>('/api/chat/support/conversations', { method: 'POST', body: { subject, message: first } }); setSubject(''); setFirst(''); setOpenId(r.id); })}>
            Send
          </button>
        </section>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4">
        <aside className={card + ' p-2 space-y-1 h-fit'}>
          {convs.length === 0 && <p className="p-3 text-xs text-[var(--text-muted)]">No conversations yet.</p>}
          {convs.map((c) => (
            <button key={c.id} type="button" onClick={() => setOpenId(c.id)} className={'w-full text-left px-3 py-2 rounded-lg text-xs ' + (c.id === openId ? 'bg-[var(--accent-soft)]' : '')}>
              <p className="font-semibold text-[var(--text-primary)] truncate">{c.subject}</p>
              <p className="text-[var(--text-muted)]">
                {isSupport ? c.memberName + ' · ' : ''}
                {c.status} · {lusaka(c.lastMessageAt)}
              </p>
            </button>
          ))}
        </aside>
        {openId && (
          <section className={card + ' p-4 space-y-3'}>
            <div className="space-y-2 max-h-[50vh] overflow-y-auto">
              {msgs.map((m) => (
                <div key={m.id} className="text-sm">
                  <span className="font-semibold text-[var(--text-primary)]">{m.senderName}</span>
                  {m.senderRole !== 'member' && <span className="ml-1 text-[10px] text-[var(--accent-text)]">XVII team ✓</span>}
                  <span className="ml-2 text-[10px] text-[var(--text-muted)]">{lusaka(m.createdAt)}</span>
                  <p className="text-[var(--text-secondary)] whitespace-pre-wrap">{m.body}</p>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <input className={input} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply…" />
              <button type="button" className={btn} disabled={!reply.trim()} onClick={() => run(async () => { await apiFetch('/api/chat/support/conversations/' + openId + '/messages', { method: 'POST', body: { body: reply, clientMessageId: newClientId() } }); setReply(''); })}>
                <Send className="w-4 h-4" />
              </button>
              {isSupport && (
                <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/support/conversations/' + openId, { method: 'PUT', body: { status: 'resolved' } }))}>
                  Resolve
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
interface ModQueue {
  heldMessages: Array<ChatMessage & { roomName: string; moderatorReason: string | null }>;
  reports: Array<{ id: string; roomName: string; targetName: string; reporterName: string; messageBody: string; reasonCategory: string; status: string; createdAt: string }>;
  activeBans: Array<{ id: string; userName: string; roomName: string; banType: string; reason: string; expiresAt: string | null }>;
}
function ModerationView() {
  const [queue, setQueue] = useState<ModQueue | null>(null);
  const [rules, setRules] = useState<Array<{ id: string; ruleType: string; pattern: string; action: string; isActive: boolean }>>([]);
  const [pattern, setPattern] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setQueue(await apiFetch<ModQueue>('/api/chat/mod/queue'));
      setRules((await apiFetch<{ rules: typeof rules }>('/api/chat/mod/scam-rules')).rules);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (!queue) return <ErrorBar error={error} onClose={() => setError('')} />;
  return (
    <div className="space-y-5">
      <ErrorBar error={error} onClose={() => setError('')} />
      <section className={card + ' p-4 space-y-2'}>
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Held & flagged messages ({queue.heldMessages.length})</h3>
        {queue.heldMessages.map((m) => (
          <div key={m.id} className="flex justify-between gap-3 text-xs border-t border-[var(--border-subtle)] pt-2">
            <p className="text-[var(--text-secondary)]">
              <b>{m.authorDisplayName}</b> in {m.roomName}: {m.body}
              <br />
              <span className="text-[var(--warning-text)]">{m.moderatorReason}</span>
            </p>
            <span className="flex gap-1 shrink-0">
              <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/mod/queue/' + m.id + '/decision', { method: 'POST', body: { decision: 'approve' } }))}>
                Approve
              </button>
              <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/mod/queue/' + m.id + '/decision', { method: 'POST', body: { decision: 'remove' } }))}>
                Remove
              </button>
            </span>
          </div>
        ))}
      </section>
      <section className={card + ' p-4 space-y-2'}>
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Member reports</h3>
        {queue.reports.map((r) => (
          <div key={r.id} className="flex justify-between gap-3 text-xs border-t border-[var(--border-subtle)] pt-2">
            <p className="text-[var(--text-secondary)]">
              [{r.reasonCategory}] {r.reporterName} reported <b>{r.targetName}</b> in {r.roomName}: “{r.messageBody}” · {r.status}
            </p>
            {r.status === 'open' && (
              <span className="flex gap-1 shrink-0">
                <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/mod/reports/' + r.id + '/handle', { method: 'POST', body: { status: 'actioned', deleteMessage: true, notes: 'Removed after report' } }))}>
                  Remove msg
                </button>
                <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/mod/reports/' + r.id + '/handle', { method: 'POST', body: { status: 'dismissed' } }))}>
                  Dismiss
                </button>
              </span>
            )}
          </div>
        ))}
      </section>
      <section className={card + ' p-4 space-y-2'}>
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Active mutes & bans</h3>
        {queue.activeBans.map((b) => (
          <div key={b.id} className="flex justify-between text-xs border-t border-[var(--border-subtle)] pt-2">
            <p className="text-[var(--text-secondary)]">
              {b.userName} · {b.banType} · {b.roomName} · {b.reason}
              {b.expiresAt ? ' · until ' + lusaka(b.expiresAt) : ''}
            </p>
            <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/mod/bans/' + b.id, { method: 'DELETE' }))}>
              Lift
            </button>
          </div>
        ))}
      </section>
      <section className={card + ' p-4 space-y-2'}>
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Scam keyword rules</h3>
        <div className="flex gap-2">
          <input className={input} placeholder="Keyword to hold for review, e.g. 'forex account manager'" value={pattern} onChange={(e) => setPattern(e.target.value)} />
          <button type="button" className={btn} disabled={!pattern} onClick={() => run(async () => { await apiFetch('/api/chat/mod/scam-rules', { method: 'POST', body: { ruleType: 'keyword', pattern, action: 'hold', severity: 'high', description: 'Held: matched scam keyword' } }); setPattern(''); })}>
            Add
          </button>
        </div>
        {rules.map((r) => (
          <div key={r.id} className="flex justify-between text-xs">
            <span className="text-[var(--text-secondary)]">
              {r.pattern} → {r.action} {r.isActive ? '' : '(off)'}
            </span>
            <button type="button" className={ghost} onClick={() => run(() => apiFetch('/api/chat/mod/scam-rules/' + r.id, { method: 'PUT', body: { isActive: !r.isActive } }))}>
              {r.isActive ? 'Disable' : 'Enable'}
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Share cards
// ---------------------------------------------------------------------------
interface ShareTarget { kind: 'post' | 'room'; roomId: string; roomName: string; title: string; text: string; url: string }

function shareLink(mode: 'member' | 'staff', roomId: string, postId?: string) {
  const u = new URL(window.location.origin + window.location.pathname);
  u.searchParams.set('tab', mode === 'staff' ? 'chat_cms' : 'chat');
  u.searchParams.set('room', roomId);
  if (postId) u.searchParams.set('post', postId);
  return u.toString();
}

function ShareSheet({ target, onClose, onToast }: { target: ShareTarget; onClose: () => void; onToast: (t: string) => void }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(target.url);
      onToast('Link copied');
    } catch {
      onToast('Could not copy. Select the link and copy it manually.');
    }
  };
  const share = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: target.title, text: target.text, url: target.url });
        onClose();
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    }
    await copy();
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label="Share">
      <div className={card + ' w-full max-w-sm p-4 space-y-3'} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-sm font-bold text-[var(--text-primary)]">Share {target.kind}</p>
          <button type="button" className={ghost} onClick={onClose}>Close</button>
        </div>
        <div className="rounded-xl border border-[var(--border-subtle)] overflow-hidden">
          <div className="px-3 py-2 bg-[var(--accent-soft)] text-[var(--accent-text)] text-[11px] font-semibold">XVII Trading Hub · Community · #{target.roomName}</div>
          <div className="p-3 space-y-1">
            <p className="text-sm font-semibold text-[var(--text-primary)]">{target.title}</p>
            <p className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap break-words line-clamp-4">{target.text}</p>
          </div>
        </div>
        <input className={input} readOnly value={target.url} onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
        <p className="text-[11px] text-[var(--text-muted)]">Only signed-in members who can access this room will see it.</p>
        <div className="flex gap-2 justify-end">
          <button type="button" className={ghost} onClick={() => void copy()}>Copy link</button>
          <button type="button" className={btn} onClick={() => void share()}>Share</button>
        </div>
      </div>
    </div>
  );
}
