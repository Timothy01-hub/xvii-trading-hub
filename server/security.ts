import crypto from 'node:crypto';
import type { Request } from 'express';
import { db, uid } from './db.ts';
// Generated lazily (Cloudflare Workers forbid random generation at module load)
const ephemeralSecrets: Record<string, string> = {};
function ephemeralSecret(name: string): string {
  return (ephemeralSecrets[name] ??= crypto.randomBytes(32).toString('hex'));
}



function getSessionSecret(): string {
  return process.env.SESSION_SIGNING_SECRET || ephemeralSecret('session');
}

function getKycSecret(): string {
  return process.env.KYC_URL_SIGNING_SECRET || ephemeralSecret('kyc');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateSessionToken(): string {
  const random = crypto.randomBytes(32).toString('hex');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(random).digest('hex');
  return `${random}.${sig}`;
}

export function verifySessionTokenFormat(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [random, sig] = parts;
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(random).digest('hex');
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function generateSignedKycToken(storagePath: string, viewerUserId: string, ttlSeconds = 120): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ path: storagePath, viewer: viewerUserId, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getKycSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySignedKycToken(token: string): { path: string; viewer: string; exp: number } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac('sha256', getKycSecret()).update(payload).digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      path: string;
      viewer: string;
      exp: number;
    };
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function extractClientContext(req: Request) {
  const trustCf = process.env.TRUST_CLOUDFLARE_PROXY === 'true';
  const cfIp = trustCf ? req.header('cf-connecting-ip') : undefined;
  const forwarded = req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = cfIp || forwarded || req.ip || req.socket.remoteAddress || '0.0.0.0';
  const cfCountry = req.header('cf-ipcountry')?.toUpperCase() || null;
  const cfThreatScore = Number(req.header('cf-threat-score') || '0');
  const userAgent = (req.header('user-agent') || 'unknown').slice(0, 300);
  const deviceFingerprint = (req.header('x-device-fingerprint') || sha256(`${ip}|${userAgent}`)).slice(0, 128);

  return { ip, cfCountry, cfThreatScore, userAgent, deviceFingerprint };
}

export function logActivity(
  userId: string | null,
  action: string,
  module: string,
  metadata: Record<string, unknown>,
  ipAddress?: string,
  deviceFingerprint?: string
): void {
  try {
    db.prepare(`
      INSERT INTO user_activity_logs (id, user_id, action, module, metadata, ip_address, device_fingerprint)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(uid(), userId, action, module, JSON.stringify(metadata), ipAddress || null, deviceFingerprint || null);
  } catch {
    // Logging must fail safely without crashing callers
  }
}

export function logErrorToDb(
  module: string,
  severity: 'warn' | 'error' | 'fatal',
  message: string,
  stackTrace: string | null,
  context: Record<string, unknown>,
  userId?: string | null
): void {
  try {
    db.prepare(`
      INSERT INTO error_logs (id, user_id, module, severity, message, stack_trace, context)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(uid(), userId || null, module, severity, message.slice(0, 1000), stackTrace?.slice(0, 4000) || null, JSON.stringify(context));
  } catch {
    // Isolate error logger failures
  }
}

export function recordAttackAndMaybeBlock(params: {
  ipAddress: string;
  deviceFingerprint: string;
  userAgent: string;
  endpoint: string;
  method: string;
  ruleTriggered: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  payloadSummary?: Record<string, unknown>;
  autoBlockMinutes?: number | null; // null = no block, 0 = permanent
  alertTitle?: string;
}): void {
  const attackId = uid();
  db.prepare(`
    INSERT INTO attack_logs (id, ip_address, device_fingerprint, user_agent, endpoint, method, rule_triggered, severity, payload_summary)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    attackId,
    params.ipAddress,
    params.deviceFingerprint,
    params.userAgent,
    params.endpoint,
    params.method,
    params.ruleTriggered,
    params.severity,
    params.payloadSummary ? JSON.stringify(params.payloadSummary) : null
  );

  if (params.autoBlockMinutes !== undefined && params.autoBlockMinutes !== null) {
    const isPerm = params.autoBlockMinutes === 0 ? 1 : 0;
    const expiresAt = isPerm ? null : new Date(Date.now() + params.autoBlockMinutes * 60_000).toISOString();
    db.prepare(`
      INSERT INTO blocklist (id, block_type, block_value, reason, is_permanent, expires_at)
      VALUES (?, 'ip', ?, ?, ?, ?)
      ON CONFLICT(block_type, block_value) DO UPDATE SET
        reason = excluded.reason,
        is_permanent = excluded.is_permanent,
        expires_at = excluded.expires_at
    `).run(uid(), params.ipAddress, `Auto-blocked: ${params.ruleTriggered}`, isPerm, expiresAt);
  }

  if (params.severity === 'high' || params.severity === 'critical') {
    db.prepare(`
      INSERT INTO security_alerts (id, title, severity, source_ip, attack_log_id, status)
      VALUES (?, ?, ?, ?, ?, 'open')
    `).run(
      uid(),
      params.alertTitle || `Security rule triggered: ${params.ruleTriggered}`,
      params.severity,
      params.ipAddress,
      attackId
    );
  }
}

export function isBlocked(params: {
  ip?: string;
  deviceFingerprint?: string;
  phone?: string;
  email?: string;
}): { blocked: boolean; reason?: string } {
  const checks: Array<[string, string | undefined]> = [
    ['ip', params.ip],
    ['device_fingerprint', params.deviceFingerprint],
    ['phone', params.phone],
    ['email', params.email?.toLowerCase()],
  ];

  const nowIso = new Date().toISOString();
  for (const [type, value] of checks) {
    if (!value) continue;
    const row = db
      .prepare(
        `SELECT reason, is_permanent, expires_at FROM blocklist WHERE block_type = ? AND block_value = ? LIMIT 1`
      )
      .get(type, value) as { reason: string; is_permanent: number; expires_at: string | null } | undefined;
    if (row) {
      if (row.is_permanent === 1 || !row.expires_at || row.expires_at > nowIso) {
        return { blocked: true, reason: row.reason };
      }
    }
  }
  return { blocked: false };
}

// In-memory sliding-window rate limiter & anomaly tracker
const requestCounters = new Map<string, number[]>();
const failedLoginCounters = new Map<string, number[]>();

export function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  const list = (requestCounters.get(bucketKey) || []).filter((ts) => ts > cutoff);
  list.push(now);
  requestCounters.set(bucketKey, list);
  return list.length <= maxRequests;
}

export function recordFailedLoginAttempt(ip: string, identifier: string): boolean {
  const key = `${ip}|${identifier.toLowerCase()}`;
  const now = Date.now();
  const cutoff = now - 10 * 60_000; // 10 minutes
  const list = (failedLoginCounters.get(key) || []).filter((ts) => ts > cutoff);
  list.push(now);
  failedLoginCounters.set(key, list);
  return list.length >= 5; // Anomaly threshold: 5 failures in 10 mins
}

export function getUserRoleAndPermissions(userId: string): { roleSlug: string; roleName: string; permissions: string[] } {
  const userRow = db
    .prepare(
      `SELECT r.id as role_id, r.slug as role_slug, r.name as role_name
       FROM user_accounts ua
       JOIN roles r ON r.id = ua.role_id
       WHERE ua.id = ?`
    )
    .get(userId) as { role_id: string; role_slug: string; role_name: string } | undefined;

  if (!userRow) {
    return { roleSlug: 'member', roleName: 'Member', permissions: [] };
  }

  if (userRow.role_slug === 'developer') {
    const allPerms = db.prepare(`SELECT code FROM permissions ORDER BY code`).all() as Array<{ code: string }>;
    return { roleSlug: 'developer', roleName: 'Developer', permissions: allPerms.map((p) => p.code) };
  }

  const basePerms = db
    .prepare(
      `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?`
    )
    .all(userRow.role_id) as Array<{ code: string }>;

  const permSet = new Set(basePerms.map((p) => p.code));

  const overrides = db
    .prepare(
      `SELECT p.code, upo.granted FROM user_permission_overrides upo JOIN permissions p ON p.id = upo.permission_id WHERE upo.user_id = ?`
    )
    .all(userId) as Array<{ code: string; granted: number }>;

  for (const ov of overrides) {
    if (ov.granted === 1) permSet.add(ov.code);
    else permSet.delete(ov.code);
  }

  return {
    roleSlug: userRow.role_slug,
    roleName: userRow.role_name,
    permissions: Array.from(permSet).sort(),
  };
}

export async function evaluateIpAndLocation(params: {
  ip: string;
  cfCountry: string | null;
  cfThreatScore: number;
  gpsLat?: number;
  gpsLng?: number;
  isMockLocation?: boolean;
  previousLat?: number | null;
  previousLng?: number | null;
  previousSeenAt?: string | null;
}): Promise<{
  ipCountry: string | null;
  ipRiskScore: number;
  isVpn: boolean;
  isProxy: boolean;
  isTor: boolean;
  gpsCountry: string | null;
  result: 'allow' | 'block' | 'require_gps';
  reason: string;
}> {
  let ipCountry = params.cfCountry;
  let ipRiskScore = params.cfThreatScore;
  let isVpn = false;
  let isProxy = false;
  let isTor = params.cfThreatScore >= 50;

  // Optional real IPQualityScore check when key is configured
  const ipqsKey = process.env.IPQUALITYSCORE_API_KEY;
  if (ipqsKey && !isPrivateOrLocalIp(params.ip)) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(
        `https://ipqualityscore.com/api/json/ip/${encodeURIComponent(ipqsKey)}/${encodeURIComponent(params.ip)}?strictness=1&allow_public_access_points=true`,
        { signal: controller.signal }
      );
      clearTimeout(timeout);
      if (resp.ok) {
        const data = (await resp.json()) as {
          success?: boolean;
          country_code?: string;
          fraud_score?: number;
          vpn?: boolean;
          proxy?: boolean;
          tor?: boolean;
        };
        if (data.success) {
          ipCountry = data.country_code || ipCountry;
          ipRiskScore = Math.max(ipRiskScore, Number(data.fraud_score || 0));
          isVpn = Boolean(data.vpn);
          isProxy = Boolean(data.proxy);
          isTor = Boolean(data.tor);
        }
      }
    } catch {
      // Fail over to GPS check if IP reputation lookup times out
    }
  }

  if (isVpn || isProxy || isTor || ipRiskScore >= 75) {
    return {
      ipCountry,
      ipRiskScore,
      isVpn,
      isProxy,
      isTor,
      gpsCountry: null,
      result: 'block',
      reason: 'A VPN, proxy, Tor exit node, or high-risk network was detected. Please disable network masking tools and retry.',
    };
  }

  if (params.isMockLocation) {
    return {
      ipCountry,
      ipRiskScore,
      isVpn,
      isProxy,
      isTor,
      gpsCountry: null,
      result: 'block',
      reason: 'Mock or emulated GPS location settings were detected on this device.',
    };
  }

  const enabledCountries = db
    .prepare(`SELECT country_code, country_name, min_lat, max_lat, min_lng, max_lng FROM allowed_countries WHERE is_enabled = 1`)
    .all() as Array<{
    country_code: string;
    country_name: string;
    min_lat: number;
    max_lat: number;
    min_lng: number;
    max_lng: number;
  }>;

  // Check GPS if provided
  if (typeof params.gpsLat === 'number' && typeof params.gpsLng === 'number') {
    // Impossible travel check against previous session point
    if (
      typeof params.previousLat === 'number' &&
      typeof params.previousLng === 'number' &&
      params.previousSeenAt
    ) {
      const hoursElapsed = Math.max(0.01, (Date.now() - new Date(params.previousSeenAt).getTime()) / 3_600_000);
      const km = haversineKm(params.previousLat, params.previousLng, params.gpsLat, params.gpsLng);
      if (km / hoursElapsed > 1200 && km > 150) {
        return {
          ipCountry,
          ipRiskScore,
          isVpn,
          isProxy,
          isTor,
          gpsCountry: null,
          result: 'block',
          reason: 'Suspicious rapid location shift detected across sessions.',
        };
      }
    }

    const matched = enabledCountries.find(
      (c) =>
        params.gpsLat! >= c.min_lat &&
        params.gpsLat! <= c.max_lat &&
        params.gpsLng! >= c.min_lng &&
        params.gpsLng! <= c.max_lng
    );

    if (!matched) {
      return {
        ipCountry,
        ipRiskScore,
        isVpn,
        isProxy,
        isTor,
        gpsCountry: 'OUTSIDE_ALLOWED',
        result: 'block',
        reason: `Your device coordinates fall outside our currently supported region (${enabledCountries.map((c) => c.country_name).join(', ') || 'Zambia'}).`,
      };
    }

    if (ipCountry && ipCountry !== 'XX' && ipCountry !== matched.country_code) {
      return {
        ipCountry,
        ipRiskScore,
        isVpn,
        isProxy,
        isTor,
        gpsCountry: matched.country_code,
        result: 'block',
        reason: `Network region (${ipCountry}) does not match device location (${matched.country_name}).`,
      };
    }

    return {
      ipCountry: ipCountry || matched.country_code,
      ipRiskScore,
      isVpn,
      isProxy,
      isTor,
      gpsCountry: matched.country_code,
      result: 'allow',
      reason: `Verified within ${matched.country_name}.`,
    };
  }

  // No GPS provided yet: evaluate IP country
  if (!ipCountry || ipCountry === 'XX' || isPrivateOrLocalIp(params.ip)) {
    return {
      ipCountry,
      ipRiskScore,
      isVpn,
      isProxy,
      isTor,
      gpsCountry: null,
      result: 'require_gps',
      reason: 'Location verification is required to confirm you are connecting from an approved country.',
    };
  }

  const allowedIpCountry = enabledCountries.find((c) => c.country_code === ipCountry);
  if (!allowedIpCountry) {
    return {
      ipCountry,
      ipRiskScore,
      isVpn,
      isProxy,
      isTor,
      gpsCountry: null,
      result: 'require_gps',
      reason: 'Your network region could not be confirmed in Zambia. Please verify using device location.',
    };
  }

  return {
    ipCountry,
    ipRiskScore,
    isVpn,
    isProxy,
    isTor,
    gpsCountry: null,
    result: 'allow',
    reason: `Network region verified (${allowedIpCountry.country_name}).`,
  };
}

function isPrivateOrLocalIp(ip: string): boolean {
  return (
    ip === '::1' ||
    ip === '127.0.0.1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    ip.startsWith('172.16.') ||
    ip.startsWith('::ffff:127.') ||
    ip === '0.0.0.0'
  );
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
