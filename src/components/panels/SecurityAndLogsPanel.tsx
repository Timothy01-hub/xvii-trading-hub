import { useCallback, useEffect, useState } from 'react';
import { ShieldAlert, Ban, FileSearch, Bug, Layers } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  AttackLogEntry,
  AuditLogEntry,
  BlocklistEntry,
  ErrorLogEntry,
  MembershipTier,
  SecurityAlertEntry,
} from '../../types/foundation';

interface SecurityAndLogsPanelProps {
  mode: 'security' | 'audit' | 'errors' | 'tiers';
}

export function SecurityAndLogsPanel({ mode }: SecurityAndLogsPanelProps) {
  const [attacks, setAttacks] = useState<AttackLogEntry[]>([]);
  const [blocklist, setBlocklist] = useState<BlocklistEntry[]>([]);
  const [alerts, setAlerts] = useState<SecurityAlertEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [errors, setErrors] = useState<ErrorLogEntry[]>([]);
  const [tiers, setTiers] = useState<MembershipTier[]>([]);

  const [blockType, setBlockType] = useState<'ip' | 'device_fingerprint' | 'phone' | 'email'>('ip');
  const [blockValue, setBlockValue] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setErrMsg(null);
    try {
      if (mode === 'security') {
        const res = await apiFetch<{
          attacks: AttackLogEntry[];
          blocklist: BlocklistEntry[];
          alerts: SecurityAlertEntry[];
        }>('/api/security/overview');
        setAttacks(res.attacks);
        setBlocklist(res.blocklist);
        setAlerts(res.alerts);
      } else if (mode === 'audit') {
        const res = await apiFetch<{ auditLogs: AuditLogEntry[] }>('/api/rbac/audit-logs');
        setAuditLogs(res.auditLogs);
      } else if (mode === 'errors') {
        const res = await apiFetch<{ errors: ErrorLogEntry[] }>('/api/errors');
        setErrors(res.errors);
      } else if (mode === 'tiers') {
        const res = await apiFetch<{ tiers: MembershipTier[] }>('/api/tiers');
        setTiers(res.tiers);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to load records.');
    }
  }, [mode]);

  useEffect(() => {
    load();
  }, [load]);

  const addBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch('/api/security/blocklist', {
        method: 'POST',
        body: { blockType, blockValue: blockValue.trim(), reason: blockReason.trim() },
      });
      setBlockValue('');
      setBlockReason('');
      setStatusMsg('Entry added to blocklist.');
      await load();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to add block.');
    }
  };

  const removeBlock = async (id: string) => {
    await apiFetch(`/api/security/blocklist/${id}`, { method: 'DELETE' });
    await load();
  };

  const acknowledgeAlert = async (id: string) => {
    await apiFetch(`/api/security/alerts/${id}/acknowledge`, { method: 'POST', body: { status: 'resolved' } });
    await load();
  };

  const saveTierFee = async (tier: MembershipTier, fee: number) => {
    setErrMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/api/tiers/${tier.slug}`, {
        method: 'PUT',
        body: {
          monthlyFeeZmw: fee,
          description: tier.description,
          featureFlags: tier.featureFlags,
          isActive: tier.isActive,
        },
      });
      setStatusMsg(`${tier.name} updated.`);
      await load();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to save tier.');
    }
  };

  return (
    <div className="space-y-6">
      {errMsg && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
          {errMsg}
        </div>
      )}
      {statusMsg && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm">
          {statusMsg}
        </div>
      )}

      {mode === 'security' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Security Log & Blocklist</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Passive detection, decoy route logging, anomaly alerts, and multi-factor blocklists. Detect, log, block, and alert only.
            </p>
          </div>

          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[var(--danger-text)]" />
              <h3 className="text-base font-semibold text-[var(--text-primary)]">Security Alerts</h3>
            </div>
            {alerts.length === 0 ? (
              <p className="text-sm text-[var(--text-muted)]">No security alerts triggered.</p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {alerts.map((al) => (
                  <div key={al.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-[var(--text-primary)]">{al.title}</p>
                      <p className="text-xs font-mono text-[var(--text-muted)]">
                        Severity: {al.severity.toUpperCase()} · IP: {al.sourceIp || 'n/a'} · {al.status} · {al.createdAt}
                      </p>
                    </div>
                    {al.status !== 'resolved' && (
                      <button
                        type="button"
                        onClick={() => acknowledgeAlert(al.id)}
                        className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] self-start sm:self-center"
                      >
                        Mark Resolved
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Ban className="w-4 h-4 text-[var(--text-secondary)]" />
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Active Blocklist</h3>
              </div>

              <form onSubmit={addBlock} className="space-y-2.5 pb-4 border-b border-[var(--border-subtle)]">
                <select
                  value={blockType}
                  onChange={(e) => setBlockType(e.target.value as typeof blockType)}
                  className="w-full h-9 px-3 rounded-lg border border-[var(--border-strong)] text-xs bg-[var(--bg-surface)] text-[var(--text-primary)]"
                >
                  <option value="ip">IP Address</option>
                  <option value="device_fingerprint">Device Fingerprint</option>
                  <option value="phone">Phone Number</option>
                  <option value="email">Email Address</option>
                </select>
                <input
                  type="text"
                  required
                  value={blockValue}
                  onChange={(e) => setBlockValue(e.target.value)}
                  placeholder="Value to block"
                  className="w-full h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                />
                <input
                  type="text"
                  required
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  placeholder="Reason"
                  className="w-full h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                />
                <button
                  type="submit"
                  className="w-full h-9 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)]"
                >
                  Add to Blocklist
                </button>
              </form>

              <div className="divide-y divide-[var(--border-subtle)] max-h-80 overflow-y-auto">
                {blocklist.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)] py-3">Blocklist is currently empty.</p>
                ) : (
                  blocklist.map((b) => (
                    <div key={b.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-mono font-medium text-[var(--text-primary)] truncate">
                          [{b.blockType}] {b.blockValue}
                        </p>
                        <p className="text-xs text-[var(--text-muted)] truncate">{b.reason}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeBlock(b.id)}
                        className="text-xs text-[var(--danger-text)] hover:underline shrink-0"
                      >
                        Unblock
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">Attack & Decoy Trap Log</h3>
              {attacks.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">
                  No decoy probes, duplicate-trial attempts, or rate-limit breaches logged yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Rule</th>
                        <th className="py-2 pr-3 font-medium">Endpoint</th>
                        <th className="py-2 pr-3 font-medium">IP / Fingerprint</th>
                        <th className="py-2 font-medium text-right">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
                      {attacks.map((a) => (
                        <tr key={a.id} className="hover:bg-[var(--bg-surface-muted)]">
                          <td className="py-2.5 pr-3 text-[var(--text-primary)]">
                            {a.ruleTriggered} · {a.severity}
                          </td>
                          <td className="py-2.5 pr-3 text-[var(--text-secondary)]">
                            {a.method} {a.endpoint}
                          </td>
                          <td className="py-2.5 pr-3 text-[var(--text-secondary)]">
                            {a.ipAddress} / {a.deviceFingerprint?.slice(0, 12)}
                          </td>
                          <td className="py-2.5 text-[var(--text-muted)] text-right whitespace-nowrap">{a.createdAt}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {mode === 'audit' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Role & Permission Audit Log</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Immutable record of who granted, revoked, or created Admin and Staff permissions and when.
            </p>
          </div>

          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6">
            {auditLogs.length === 0 ? (
              <div className="py-8 text-center text-sm text-[var(--text-muted)] flex flex-col items-center gap-2">
                <FileSearch className="w-5 h-5" />
                No permission changes recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {auditLogs.map((log) => (
                  <div key={log.id} className="py-3.5 space-y-1">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                      <p className="text-sm font-medium text-[var(--text-primary)]">
                        {log.actorName || 'System'} ({log.actorRole || 'system'}) → {log.action} on{' '}
                        {log.targetName || 'Account'}
                      </p>
                      <span className="text-xs font-mono text-[var(--text-muted)]">{log.createdAt}</span>
                    </div>
                    {log.reason && <p className="text-xs text-[var(--text-secondary)]">{log.reason}</p>}
                    <p className="text-xs font-mono text-[var(--text-muted)] break-all">
                      New: {log.newState || '—'} {log.previousState ? `· Previous: ${log.previousState}` : ''}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {mode === 'errors' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Developer Error Dashboard</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Full stack traces and module contexts captured from isolated client boundaries and backend routes.
            </p>
          </div>

          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6">
            {errors.length === 0 ? (
              <div className="py-8 text-center text-sm text-[var(--text-muted)] flex flex-col items-center gap-2">
                <Bug className="w-5 h-5" />
                Zero application errors recorded.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {errors.map((e) => (
                  <div key={e.id} className="py-4 space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        [{e.severity.toUpperCase()}] {e.module}: {e.message}
                      </span>
                      <span className="text-xs font-mono text-[var(--text-muted)]">{e.createdAt}</span>
                    </div>
                    <p className="text-xs text-[var(--text-muted)] font-mono">
                      User: {e.userName || 'Guest'} · Context: {e.context}
                    </p>
                    {e.stackTrace && (
                      <pre className="p-3 rounded-lg bg-[var(--bg-code)] text-slate-200 text-[11px] font-mono overflow-x-auto">
                        {e.stackTrace}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {mode === 'tiers' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Membership Tiers & Feature Flags</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Editable pricing in Zambian Kwacha (ZMW) and JSON feature flags prepared for future payments, lessons, and signals.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {tiers.map((t) => (
              <TierCard key={t.id} tier={t} onSave={saveTierFee} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TierCard({
  tier,
  onSave,
}: {
  tier: MembershipTier;
  onSave: (tier: MembershipTier, fee: number) => Promise<void>;
}) {
  const [fee, setFee] = useState(String(tier.monthlyFeeZmw));
  const [saving, setSaving] = useState(false);

  return (
    <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 flex flex-col justify-between space-y-5">
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-[var(--accent-text)]">
          <Layers className="w-4 h-4" />
          <span className="text-xs font-mono uppercase">{tier.slug}</span>
        </div>
        <h3 className="text-lg font-semibold text-[var(--text-primary)]">{tier.name}</h3>
        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{tier.description}</p>
        <div className="pt-2 space-y-1 text-xs font-mono text-[var(--text-muted)]">
          {Object.entries(tier.featureFlags).map(([k, v]) => (
            <div key={k} className="flex justify-between">
              <span>{k}</span>
              <span className="text-[var(--text-primary)]">{String(v)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2.5">
        <label className="block text-xs font-medium text-[var(--text-secondary)]">Monthly Fee (ZMW)</label>
        <div className="flex gap-2">
          <input
            type="number"
            min={0}
            step="1"
            value={fee}
            onChange={(e) => setFee(e.target.value)}
            className="flex-1 h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm font-mono"
          />
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              await onSave(tier, Number(fee));
              setSaving(false);
            }}
            className="px-4 h-10 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)]"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
