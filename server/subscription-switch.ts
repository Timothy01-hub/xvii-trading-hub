import { db, uid } from './db.ts';
import { logActivity } from './security.ts';

export const SUBSCRIPTIONS_ENFORCED_KEY = 'subscriptions_enforced';

export interface SubscriptionSwitchState {
  enforced: boolean;
  updatedBy: string | null;
  updatedByName: string | null;
  updatedAt: string | null;
}

const CACHE_TTL_MS = 3000;
let cachedState: { state: SubscriptionSwitchState; expiresAt: number } | null = null;

function ensureFeatureSwitchesTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS feature_switches (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function clearSubscriptionSwitchCache(): void {
  cachedState = null;
}

export function getSubscriptionSwitchState(): SubscriptionSwitchState {
  const now = Date.now();
  if (cachedState && now < cachedState.expiresAt) {
    return cachedState.state;
  }

  try {
    const row = db
      .prepare(
        `SELECT fs.value, fs.updated_by, fs.updated_at, ua.full_name as updated_by_name
         FROM feature_switches fs
         LEFT JOIN user_accounts ua ON ua.id = fs.updated_by
         WHERE fs.key = ? LIMIT 1`
      )
      .get(SUBSCRIPTIONS_ENFORCED_KEY) as
      | { value: string; updated_by: string | null; updated_at: string | null; updated_by_name: string | null }
      | undefined;

    const enforced = row ? row.value !== 'false' && row.value !== '0' : true;
    const state: SubscriptionSwitchState = {
      enforced,
      updatedBy: row?.updated_by ?? null,
      updatedByName: row?.updated_by_name ?? null,
      updatedAt: row?.updated_at ?? null,
    };
    cachedState = { state, expiresAt: now + CACHE_TTL_MS };
    return state;
  } catch {
    return {
      enforced: true,
      updatedBy: null,
      updatedByName: null,
      updatedAt: null,
    };
  }
}

export function areSubscriptionsEnforced(): boolean {
  return getSubscriptionSwitchState().enforced;
}

export function setSubscriptionsEnforced(params: {
  enforced: boolean;
  actorUserId: string;
  ipAddress?: string;
  deviceFingerprint?: string;
}): { previous: SubscriptionSwitchState; current: SubscriptionSwitchState } {
  ensureFeatureSwitchesTable();
  clearSubscriptionSwitchCache();
  const previous = getSubscriptionSwitchState();
  const nowIso = new Date().toISOString();
  const valueStr = params.enforced ? 'true' : 'false';

  db.prepare(
    `INSERT INTO feature_switches (key, value, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(SUBSCRIPTIONS_ENFORCED_KEY, valueStr, params.actorUserId, nowIso);

  db.prepare(
    `INSERT INTO role_permission_audit_log (id, actor_user_id, target_user_id, action, previous_state, new_state, reason, ip_address)
     VALUES (?, ?, NULL, 'subscription_switch_updated', ?, ?, ?, ?)`
  ).run(
    uid(),
    params.actorUserId,
    JSON.stringify({ enforced: previous.enforced }),
    JSON.stringify({ enforced: params.enforced }),
    params.enforced
      ? 'Developer turned Subscriptions enforcement ON'
      : 'Developer turned Subscriptions enforcement OFF (open access mode)',
    params.ipAddress || null
  );

  logActivity(
    params.actorUserId,
    'subscription_switch_updated',
    'settings',
    { previousEnforced: previous.enforced, enforced: params.enforced },
    params.ipAddress,
    params.deviceFingerprint
  );

  clearSubscriptionSwitchCache();
  const current = getSubscriptionSwitchState();
  return { previous, current };
}
