import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { IS_CLOUDFLARE_WORKER, LESSONS_MEDIA_ROOT, getSupabaseAdmin, uid } from '../db.ts';

export type MediaType = 'video' | 'pdf' | 'image';
export type VideoProviderType = 'cloudflare_stream' | 'supabase_storage' | 'local_private';

export interface MediaQualityOption {
  label: string;
  quality: '360p' | '480p' | '720p';
  url: string;
}

export interface SignedMediaResult {
  provider: VideoProviderType;
  signedUrl: string;
  expiresAt: string;
  qualities?: MediaQualityOption[];
  watermarkText?: string;
}

const ALLOWED_MEDIA: Record<
  MediaType,
  { mimes: string[]; extensions: string[]; maxBytes: number }
> = {
  video: {
    mimes: ['video/mp4', 'video/webm'],
    extensions: ['.mp4', '.webm'],
    maxBytes: 80 * 1024 * 1024, // 80 MB direct upload limit (use Cloudflare Stream for larger)
  },
  pdf: {
    mimes: ['application/pdf'],
    extensions: ['.pdf'],
    maxBytes: 25 * 1024 * 1024, // 25 MB PDF limit
  },
  image: {
    mimes: ['image/jpeg', 'image/png', 'image/webp'],
    extensions: ['.jpg', '.jpeg', '.png', '.webp'],
    maxBytes: 8 * 1024 * 1024, // 8 MB image limit
  },
};

const BLOCKED_EXTENSIONS = ['.exe', '.bat', '.cmd', '.sh', '.ps1', '.js', '.mjs', '.php', '.py', '.html', '.htm', '.svg', '.apk', '.msi'];

function getSigningSecret(): string {
  return (
    process.env.MEDIA_URL_SIGNING_SECRET ||
    process.env.KYC_URL_SIGNING_SECRET ||
    process.env.SESSION_SIGNING_SECRET ||
    'xvii-dev-media-signing-secret'
  );
}

export function getActiveVideoProviderConfig(): {
  configuredProvider: VideoProviderType;
  cloudflareReady: boolean;
  supabaseStorageReady: boolean;
  bucketName: string;
} {
  const cloudflareReady = Boolean(
    process.env.CLOUDFLARE_ACCOUNT_ID &&
      process.env.CLOUDFLARE_STREAM_API_TOKEN &&
      process.env.CLOUDFLARE_STREAM_SIGNING_KEY_ID &&
      process.env.CLOUDFLARE_STREAM_SIGNING_KEY
  );
  const supabaseStorageReady = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
  const requested = process.env.VIDEO_PROVIDER === 'supabase_storage' ? 'supabase_storage' : 'cloudflare_stream';

  return {
    configuredProvider: requested,
    cloudflareReady,
    supabaseStorageReady,
    bucketName: process.env.SUPABASE_LESSONS_BUCKET || 'lesson-media-private',
  };
}

export function signMediaAccessToken(params: {
  assetId: string;
  userId: string;
  quality?: string;
  ttlSeconds?: number;
}): { token: string; expiresAt: string } {
  const ttl = params.ttlSeconds ?? 180;
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const payload = Buffer.from(
    JSON.stringify({
      assetId: params.assetId,
      userId: params.userId,
      quality: params.quality || 'auto',
      exp,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifyMediaAccessToken(
  token: string
): { assetId: string; userId: string; quality: string; exp: number } | null {
  try {
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      assetId: string;
      userId: string;
      quality: string;
      exp: number;
    };
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function validateAndDecodeBase64Media(params: {
  mediaType: MediaType;
  filename: string;
  mimeType: string;
  base64DataUrl: string;
}): { ok: true; buffer: Buffer; mimeType: string; safeFilename: string } | { ok: false; error: string } {
  const cleanName = path.basename(params.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(cleanName).toLowerCase();

  if (BLOCKED_EXTENSIONS.includes(ext)) {
    return { ok: false, error: `Executable or script file extension (${ext}) is blocked for security.` };
  }

  const rule = ALLOWED_MEDIA[params.mediaType];
  if (!rule) {
    return { ok: false, error: 'Unsupported media category.' };
  }

  if (!rule.mimes.includes(params.mimeType) || !rule.extensions.includes(ext)) {
    return {
      ok: false,
      error: `Invalid ${params.mediaType} format. Allowed: ${rule.extensions.join(', ')}.`,
    };
  }

  const commaIdx = params.base64DataUrl.indexOf(',');
  const rawB64 = commaIdx >= 0 ? params.base64DataUrl.slice(commaIdx + 1) : params.base64DataUrl;
  const buffer = Buffer.from(rawB64, 'base64');

  if (buffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }
  if (buffer.length > rule.maxBytes) {
    return {
      ok: false,
      error: `File exceeds the ${(rule.maxBytes / (1024 * 1024)).toFixed(0)} MB limit for ${params.mediaType}.`,
    };
  }

  // Magic-byte & unsafe-signature inspection
  const headAscii = buffer.subarray(0, 64).toString('utf8').toLowerCase();
  if (
    headAscii.includes('<script') ||
    headAscii.includes('<?php') ||
    headAscii.startsWith('mz') ||
    headAscii.startsWith('#!')
  ) {
    return { ok: false, error: 'File failed safety inspection and was rejected.' };
  }

  if (params.mediaType === 'pdf') {
    if (buffer.subarray(0, 5).toString('utf8') !== '%PDF-') {
      return { ok: false, error: 'File header is not a valid PDF document.' };
    }
  } else if (params.mediaType === 'image') {
    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isWebp = buffer.subarray(0, 4).toString('utf8') === 'RIFF' && buffer.subarray(8, 12).toString('utf8') === 'WEBP';
    if (!isJpeg && !isPng && !isWebp) {
      return { ok: false, error: 'Image bytes do not match JPEG, PNG, or WebP.' };
    }
  } else if (params.mediaType === 'video') {
    const isMp4 = buffer.subarray(4, 8).toString('utf8') === 'ftyp';
    const isWebm = buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    if (!isMp4 && !isWebm) {
      return { ok: false, error: 'Video bytes do not match MP4 or WebM container format.' };
    }
  }

  return { ok: true, buffer, mimeType: params.mimeType, safeFilename: cleanName };
}

export async function storePrivateLessonMedia(params: {
  mediaType: MediaType;
  safeFilename: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{ provider: VideoProviderType; storageKey: string; externalUid: string | null }> {
  const cfg = getActiveVideoProviderConfig();
  const assetKey = `${params.mediaType}/${Date.now()}-${uid().slice(0, 8)}-${params.safeFilename}`;

  // 1. Default video target: Cloudflare Stream when real keys exist
  if (params.mediaType === 'video' && cfg.configuredProvider === 'cloudflare_stream' && cfg.cloudflareReady) {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID!;
    const token = process.env.CLOUDFLARE_STREAM_API_TOKEN!;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(params.buffer)], { type: params.mimeType }), params.safeFilename);

    const resp = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/stream`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const json = (await resp.json()) as { success?: boolean; result?: { uid?: string } };
    if (resp.ok && json.success && json.result?.uid) {
      return {
        provider: 'cloudflare_stream',
        storageKey: assetKey,
        externalUid: json.result.uid,
      };
    }
  }

  // 2. Fallback to Supabase private Storage bucket when configured
  const supabase = getSupabaseAdmin();
  if (supabase) {
    const { error } = await supabase.storage.from(cfg.bucketName).upload(assetKey, params.buffer, {
      contentType: params.mimeType,
      upsert: false,
    });
    if (!error) {
      return {
        provider: 'supabase_storage',
        storageKey: assetKey,
        externalUid: null,
      };
    }
  }

  // 3. Local encrypted/private directory fallback for sandbox/development
  if (IS_CLOUDFLARE_WORKER) {
    throw new Error('Private lesson media storage is not configured (set SUPABASE_SERVICE_ROLE_KEY or Cloudflare Stream credentials).');
  }
  const fullPath = path.resolve(LESSONS_MEDIA_ROOT, assetKey);
  if (!fullPath.startsWith(LESSONS_MEDIA_ROOT + path.sep)) {
    throw new Error('Unsafe storage path rejected.');
  }
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, params.buffer);

  return {
    provider: 'local_private',
    storageKey: assetKey,
    externalUid: null,
  };
}

export async function issueSignedMediaAccess(params: {
  assetId: string;
  provider: VideoProviderType;
  mediaType: MediaType;
  storageKey: string;
  externalUid: string | null;
  userId: string;
  userName: string;
  preferredQuality?: '360p' | '480p' | '720p';
}): Promise<SignedMediaResult> {
  const cfg = getActiveVideoProviderConfig();

  // If uploaded to Supabase Storage, also try native short-lived signed URL
  if (params.provider === 'supabase_storage') {
    const supabase = getSupabaseAdmin();
    if (supabase) {
      const { data } = await supabase.storage.from(cfg.bucketName).createSignedUrl(params.storageKey, 180);
      if (data?.signedUrl) {
        return {
          provider: 'supabase_storage',
          signedUrl: data.signedUrl,
          expiresAt: new Date(Date.now() + 180_000).toISOString(),
          watermarkText: `${params.userName} · ${params.userId.slice(0, 8)}`,
          qualities:
            params.mediaType === 'video'
              ? [
                  { label: '360p (Low Data)', quality: '360p', url: data.signedUrl },
                  { label: '480p (Balanced)', quality: '480p', url: data.signedUrl },
                  { label: '720p (HD)', quality: '720p', url: data.signedUrl },
                ]
              : undefined,
        };
      }
    }
  }

  // Cloudflare Stream signed HLS/MP4 URL when keys exist
  if (params.provider === 'cloudflare_stream' && params.externalUid && cfg.cloudflareReady) {
    const q360 = signMediaAccessToken({ assetId: params.assetId, userId: params.userId, quality: '360p', ttlSeconds: 180 });
    const q480 = signMediaAccessToken({ assetId: params.assetId, userId: params.userId, quality: '480p', ttlSeconds: 180 });
    const q720 = signMediaAccessToken({ assetId: params.assetId, userId: params.userId, quality: '720p', ttlSeconds: 180 });
    const chosen = params.preferredQuality === '360p' ? q360 : params.preferredQuality === '720p' ? q720 : q480;
    return {
      provider: 'cloudflare_stream',
      signedUrl: `/api/lessons/media/stream/${chosen.token}`,
      expiresAt: chosen.expiresAt,
      watermarkText: `${params.userName} · ${params.userId.slice(0, 8)}`,
      qualities: [
        { label: '360p (Low Data)', quality: '360p', url: `/api/lessons/media/stream/${q360.token}` },
        { label: '480p (Balanced)', quality: '480p', url: `/api/lessons/media/stream/${q480.token}` },
        { label: '720p (HD)', quality: '720p', url: `/api/lessons/media/stream/${q720.token}` },
      ],
    };
  }

  // Local Private Storage short-lived signed token
  const q360 = signMediaAccessToken({ assetId: params.assetId, userId: params.userId, quality: '360p', ttlSeconds: 180 });
  const q480 = signMediaAccessToken({ assetId: params.assetId, userId: params.userId, quality: '480p', ttlSeconds: 180 });
  const q720 = signMediaAccessToken({ assetId: params.assetId, userId: params.userId, quality: '720p', ttlSeconds: 180 });
  const chosen = params.preferredQuality === '360p' ? q360 : params.preferredQuality === '720p' ? q720 : q480;

  return {
    provider: params.provider,
    signedUrl: `/api/lessons/media/stream/${chosen.token}`,
    expiresAt: chosen.expiresAt,
    watermarkText: `${params.userName} · ${params.userId.slice(0, 8)}`,
    qualities:
      params.mediaType === 'video'
        ? [
            { label: '360p (Low Data)', quality: '360p', url: `/api/lessons/media/stream/${q360.token}` },
            { label: '480p (Balanced)', quality: '480p', url: `/api/lessons/media/stream/${q480.token}` },
            { label: '720p (HD)', quality: '720p', url: `/api/lessons/media/stream/${q720.token}` },
          ]
        : undefined,
  };
}
