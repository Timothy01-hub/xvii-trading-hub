import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { db, getSupabaseAdmin, IS_CLOUDFLARE_WORKER } from '../db.ts';

// ---------------------------------------------------------------------------
// Chat moderation filter + private attachment helpers (Worker-safe: no fs, no randomness at load).
// ---------------------------------------------------------------------------

export const CHAT_ATTACHMENTS_BUCKET = process.env.SUPABASE_CHAT_BUCKET || 'chat-attachments-private';

const PROFANITY = [
  'fuck', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'pussy', 'cunt', 'motherfucker', 'nigga', 'nigger', 'whore', 'slut',
  // common Zambian (Nyanja/Bemba) insults
  'kanyoko', 'nyoko', 'mbuzi', 'chipuba', 'chikala', 'matako',
];

const DEFAULT_SCAM_PHRASES = [
  'send me your pin', 'your pin', 'mobile money pin', 'momo pin', 'airtel money pin', 'otp code', 'send the otp',
  'double your money', 'guaranteed profit', 'guaranteed returns', '100% profit', 'account manager', 'investment manager',
  'send money to', 'whatsapp me', 'inbox me', 'dm me for', 'telegram me', 'recovery expert', 'withdrawal fee',
];

const LINK_RE = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|io|me|xyz|top|biz|info|co|zm|link|click|app|site)(\/\S*)?\b/i;
const INVITE_RE = /(wa\.me|chat\.whatsapp\.com|t\.me|telegram\.me|bit\.ly|tinyurl\.com)/i;
// Zambian & international phone numbers (e.g. 0977 123 456, +260 97 1234567, 260961234567)
const PHONE_CANDIDATE_RE = /\+?\d[\d\s()-]{7,}\d/g;

function looksLikePhone(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 13) return false;
  return candidate.trim().startsWith('+') || /^0[79]\d{8}$/.test(digits) || /^260[79]\d{8}$/.test(digits) || /^[79][5-7]\d{7}$/.test(digits);
}
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;

export interface SafetyInput {
  body: string;
  userId: string;
  roleSlug: string;
  hasAttachment?: boolean;
  mentionsStaff?: boolean;
  isNewMemberRestricted?: boolean;
  newMemberDays?: number;
}

export interface SafetyResult {
  action: 'allow' | 'flagged' | 'held' | 'block';
  reasons: string[];
  matchedRules: string[];
  highSeverityHit: boolean;
  maskedBody: string;
}

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/[^a-z\s]/g, '');
}

export function containsProfanity(text: string): string | null {
  const norm = normalizeForMatch(text);
  const words = norm.split(/\s+/);
  for (const p of PROFANITY) {
    if (words.includes(p) || words.some((w) => w.startsWith(p) && p.length >= 4)) return p;
  }
  return null;
}

export function containsLink(text: string): boolean {
  return LINK_RE.test(text) || INVITE_RE.test(text);
}

export function containsPhoneNumber(text: string): boolean {
  return (text.match(PHONE_CANDIDATE_RE) || []).some(looksLikePhone);
}

interface ScamRuleRow { id: string; rule_type: string; pattern: string; action: string; severity: string; description: string | null }

function loadActiveRules(): ScamRuleRow[] {
  try {
    return db.prepare('SELECT id, rule_type, pattern, action, severity, description FROM chat_scam_rules WHERE is_active = 1').all() as unknown as ScamRuleRow[];
  } catch {
    return [];
  }
}

const RANK = { allow: 0, flagged: 1, held: 2, block: 3 } as const;

export function evaluateMessageSafety(input: SafetyInput): SafetyResult {
  const body = String(input.body || '');
  const lower = body.toLowerCase();
  const isStaff = input.roleSlug !== 'member';
  const reasons: string[] = [];
  const matched: string[] = [];
  let action: SafetyResult['action'] = 'allow';
  let high = false;
  const bump = (a: SafetyResult['action'], reason: string, rule: string, severity = 'medium') => {
    if (RANK[a] > RANK[action]) action = a;
    reasons.push(reason);
    matched.push(rule);
    if (severity === 'high') high = true;
  };

  if (!isStaff) {
    if (containsLink(body)) {
      bump(INVITE_RE.test(body) ? 'block' : 'held', 'Links are not allowed in community chat (anti-scam rule). Share lessons or signals with the share buttons instead.', 'builtin:link', INVITE_RE.test(body) ? 'high' : 'medium');
    }
    if (containsPhoneNumber(body)) {
      bump('block', 'Phone numbers cannot be posted in chat. Staff will never ask you to call or send money.', 'builtin:phone', 'high');
    }
    if (EMAIL_RE.test(body)) {
      bump('block', 'Email addresses cannot be posted in chat.', 'builtin:email');
    }
    for (const phrase of DEFAULT_SCAM_PHRASES) {
      if (lower.includes(phrase)) {
        bump('held', 'Message held: it matched a known scam phrase and a moderator will review it.', 'builtin:scam:' + phrase, 'high');
        break;
      }
    }
    if (input.isNewMemberRestricted && input.hasAttachment) {
      bump('block', 'New members cannot post images during the first ' + (input.newMemberDays ?? 7) + ' days.', 'builtin:new_member_image');
    }
  }

  const prof = containsProfanity(body);
  if (prof) bump(isStaff ? 'flagged' : 'flagged', 'Message flagged for inappropriate language.', 'builtin:profanity');

  for (const r of loadActiveRules()) {
    let hit = false;
    try {
      hit = r.rule_type === 'keyword' ? lower.includes(r.pattern.toLowerCase()) : new RegExp(r.pattern, 'i').test(body);
    } catch {
      hit = false;
    }
    if (!hit) continue;
    if (isStaff && r.action !== 'block') continue;
    const a = r.action === 'block' ? 'block' : r.action === 'flag' ? 'flagged' : 'held';
    bump(a, r.description || 'Message matched a community safety rule.', 'rule:' + r.id, r.severity);
  }

  return { action, reasons, matchedRules: matched, highSeverityHit: high, maskedBody: maskSensitive(body) };
}

export function maskSensitive(text: string): string {
  return text.replace(PHONE_CANDIDATE_RE, (m) => (looksLikePhone(m) ? '[number removed]' : m));
}

const RESERVED_NAMES = ['admin', 'administrator', 'developer', 'staff', 'support', 'moderator', 'mod', 'xvii', 'official', 'helpdesk', 'mentor'];

export function validateChatDisplayName(raw: string, userId: string, roleSlug: string): { ok: true; normalized: string } | { ok: false; error: string } {
  const name = String(raw || '').trim().replace(/\s+/g, '_');
  if (!/^[A-Za-z0-9_.-]{3,24}$/.test(name)) {
    return { ok: false, error: 'Display name must be 3–24 characters: letters, numbers, _ . or -' };
  }
  const lower = name.toLowerCase();
  if (roleSlug === 'member' && RESERVED_NAMES.some((r) => lower.includes(r))) {
    return { ok: false, error: 'That name could be mistaken for staff. Please choose another.' };
  }
  if (containsProfanity(name.replace(/[_.-]/g, ' '))) return { ok: false, error: 'Please choose a respectful display name.' };
  if (/\d{7,}/.test(name)) return { ok: false, error: 'Display names cannot contain phone numbers.' };
  const taken = db
    .prepare('SELECT id FROM user_accounts WHERE LOWER(chat_display_name) = ? AND id <> ? LIMIT 1')
    .get(lower, userId);
  if (taken) return { ok: false, error: 'That display name is already taken.' };
  return { ok: true, normalized: name };
}

// ---------------------------------------------------------------------------
// Short-lived signed attachment tokens
// ---------------------------------------------------------------------------
let lazySecret: string | null = null;
function chatSecret(): string {
  if (process.env.CHAT_URL_SIGNING_SECRET) return process.env.CHAT_URL_SIGNING_SECRET;
  if (process.env.SESSION_SIGNING_SECRET) return process.env.SESSION_SIGNING_SECRET + ':chat';
  return (lazySecret ??= crypto.randomBytes(32).toString('hex'));
}

export function createSignedChatAttachmentToken(attachmentId: string, userId: string, ttlSeconds = 600): string {
  const payload = Buffer.from(JSON.stringify({ a: attachmentId, u: userId, exp: Math.floor(Date.now() / 1000) + ttlSeconds }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', chatSecret()).update(payload).digest('base64url');
  return payload + '.' + sig;
}

export function verifySignedChatAttachmentToken(token: string, attachmentId: string): { valid: boolean; userId?: string } {
  try {
    const [payload, sig] = String(token || '').split('.');
    if (!payload || !sig) return { valid: false };
    const expected = crypto.createHmac('sha256', chatSecret()).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false };
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { a: string; u: string; exp: number };
    if (p.a !== attachmentId || p.exp < Math.floor(Date.now() / 1000)) return { valid: false };
    return { valid: true, userId: p.u };
  } catch {
    return { valid: false };
  }
}

// ---------------------------------------------------------------------------
// Image scan (magic bytes) + upload to the PRIVATE Supabase Storage bucket
// ---------------------------------------------------------------------------
const ALLOWED_IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

export function sniffImageMime(buf: Uint8Array): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
  return null;
}

export async function scanAndStorePrivateChatImage(params: {
  userId: string;
  originalFilename: string;
  mimeType: string;
  base64Data: string;
  maxMb: number;
}): Promise<{ ok: true; storagePath: string; sizeBytes: number; mimeType: string } | { ok: false; error: string }> {
  const raw = String(params.base64Data || '').replace(/^data:[^;]+;base64,/, '');
  if (!raw) return { ok: false, error: 'No image data received.' };
  let buf: Buffer;
  try {
    buf = Buffer.from(raw, 'base64');
  } catch {
    return { ok: false, error: 'Image data is not valid.' };
  }
  if (buf.length > params.maxMb * 1024 * 1024) return { ok: false, error: 'Image is larger than ' + params.maxMb + ' MB.' };
  const sniffed = sniffImageMime(buf);
  if (!sniffed || !ALLOWED_IMAGE_TYPES[sniffed]) return { ok: false, error: 'Only PNG, JPEG, WebP or GIF images are allowed.' };
  if (params.mimeType && params.mimeType !== sniffed) return { ok: false, error: 'File type does not match its content.' };

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return { ok: false, error: IS_CLOUDFLARE_WORKER ? 'Image uploads are unavailable right now (storage not configured).' : 'Image uploads need SUPABASE_SERVICE_ROLE_KEY in development.' };
  }
  const key = params.userId + '/' + Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.' + ALLOWED_IMAGE_TYPES[sniffed];
  const { error } = await supabase.storage.from(CHAT_ATTACHMENTS_BUCKET).upload(key, buf, { contentType: sniffed, upsert: false });
  if (error) return { ok: false, error: 'Image upload failed. Please try again.' };
  return { ok: true, storagePath: key, sizeBytes: buf.length, mimeType: sniffed };
}

export async function createChatAttachmentSignedUrl(storagePath: string, ttlSeconds = 120): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  const { data } = await supabase.storage.from(CHAT_ATTACHMENTS_BUCKET).createSignedUrl(storagePath, ttlSeconds);
  return data?.signedUrl || null;
}

export async function deleteChatAttachmentObjects(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const supabase = getSupabaseAdmin();
  if (!supabase) return;
  await supabase.storage.from(CHAT_ATTACHMENTS_BUCKET).remove(paths);
}
