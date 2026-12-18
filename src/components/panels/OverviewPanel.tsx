import { useEffect, useState } from 'react';
import { Shield, Users, FileCheck2, AlertTriangle, Lock, Unlock } from 'lucide-react';
import { apiFetch, createIdempotencyKey } from '../../lib/api';
import type { UserProfile } from '../../types/foundation';
import { CourseImportPanel } from './CourseImportPanel';
import { ImpersonationPanel } from './ImpersonationPanel';

interface OverviewPanelProps {
  currentUser: UserProfile;
  onNavigate: (tab: string) => void;
  onUserUpdated?: (user: UserProfile) => void;
}

interface SubscriptionSwitchStatus {
  enforced: boolean;
  updatedBy?: string | null;
  updatedByName?: string | null;
  updatedAt?: string | null;
}

export function OverviewPanel({ currentUser, onNavigate, onUserUpdated }: OverviewPanelProps) {
  const isDev = currentUser.roleSlug === 'developer';
  const [counts, setCounts] = useState({
    users: 0,
    pendingKyc: 0,
    openAlerts: 0,
    errors: 0,
  });

  const [switchStatus, setSwitchStatus] = useState<SubscriptionSwitchStatus | null>(
    isDev ? { enforced: currentUser.subscriptionsEnforced !== false } : null
  );
  const [confirmTarget, setConfirmTarget] = useState<boolean | null>(null);
  const [switchBusy, setSwitchBusy] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadSummary() {
      const next = { users: 0, pendingKyc: 0, openAlerts: 0, errors: 0 };
      try {
        if (isDev || currentUser.permissions.includes('users.read') || currentUser.permissions.includes('staff.manage')) {
          const u = await apiFetch<{ users: Array<unknown> }>('/api/rbac/users');
          next.users = u.users.length;
        }
        if (isDev || currentUser.permissions.includes('kyc.review')) {
          const k = await apiFetch<{ submissions: Array<{ status: string }> }>('/api/kyc/submissions');
          next.pendingKyc = k.submissions.filter((s) => s.status === 'pending').length;
        }
        if (isDev || currentUser.permissions.includes('security.read')) {
          const s = await apiFetch<{ alerts: Array<{ status: string }> }>('/api/security/overview');
          next.openAlerts = s.alerts.filter((a) => a.status !== 'resolved').length;
        }
        if (isDev || currentUser.permissions.includes('errors.read')) {
          const e = await apiFetch<{ errors: Array<unknown> }>('/api/errors');
          next.errors = e.errors.length;
        }
        if (isDev) {
          const sw = await apiFetch<SubscriptionSwitchStatus>('/api/app/subscription-status');
          if (active) setSwitchStatus(sw);
        }
      } catch {
        // fail quietly per card
      }
      if (active) setCounts(next);
    }
    loadSummary();
    return () => {
      active = false;
    };
  }, [currentUser, isDev]);

  const handleConfirmSwitch = async () => {
    if (confirmTarget === null) return;
    setSwitchBusy(true);
    setSwitchError(null);
    setSwitchNotice(null);
    try {
      const res = await apiFetch<SubscriptionSwitchStatus>('/api/dev/subscription-switch', {
        method: 'PUT',
        idempotencyKey: createIdempotencyKey(),
        body: { enforced: confirmTarget },
      });
      setSwitchStatus(res);
      setConfirmTarget(null);
      setSwitchNotice(
        res.enforced
          ? 'Subscriptions enforcement is now ON. Normal plan and trial gating is active.'
          : 'Subscriptions enforcement is now OFF. All active members have open access and payments are paused.'
      );
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : 'Unable to update subscription enforcement.');
    } finally {
      setSwitchBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
          {currentUser.roleName} Control Console
        </h2>
        <p className="text-sm text-[var(--text-secondary)] mt-1">
          {isDev
            ? 'Unrestricted super-admin oversight across permissions, branding, KYC vault, security logs, and isolated error diagnostics.'
            : `Scoped to ${currentUser.permissions.length} assigned permission(s) enforced at both API and database RLS layers.`}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('team')}
          className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 text-left hover:border-[var(--accent-primary)] transition-colors space-y-1.5"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
            <Users className="w-4 h-4 text-[var(--accent-text)]" />
            <span>Managed Accounts</span>
          </div>
          <p className="text-2xl font-bold font-mono text-[var(--text-primary)]">{counts.users}</p>
          <p className="text-xs text-[var(--text-muted)]">View roles & delegation</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('kyc')}
          className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 text-left hover:border-[var(--accent-primary)] transition-colors space-y-1.5"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
            <FileCheck2 className="w-4 h-4 text-[var(--warning-text)]" />
            <span>Pending KYC Queue</span>
          </div>
          <p className="text-2xl font-bold font-mono text-[var(--text-primary)]">{counts.pendingKyc}</p>
          <p className="text-xs text-[var(--text-muted)]">120s signed document review</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate(isDev ? 'security' : 'location')}
          className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 text-left hover:border-[var(--accent-primary)] transition-colors space-y-1.5"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
            <Shield className="w-4 h-4 text-[var(--danger-text)]" />
            <span>Open Security Alerts</span>
          </div>
          <p className="text-2xl font-bold font-mono text-[var(--text-primary)]">{counts.openAlerts}</p>
          <p className="text-xs text-[var(--text-muted)]">Decoy traps & anomalies</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate(isDev ? 'errors' : 'settings')}
          className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 text-left hover:border-[var(--accent-primary)] transition-colors space-y-1.5"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
            <AlertTriangle className="w-4 h-4 text-[var(--text-secondary)]" />
            <span>Logged Module Errors</span>
          </div>
          <p className="text-2xl font-bold font-mono text-[var(--text-primary)]">{counts.errors}</p>
          <p className="text-xs text-[var(--text-muted)]">Isolated fault diagnostics</p>
        </button>
      </div>

      {isDev && switchStatus && (
        <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                {switchStatus.enforced ? (
                  <Lock className="w-4 h-4 text-[var(--accent-text)]" />
                ) : (
                  <Unlock className="w-4 h-4 text-[var(--warning-text)]" />
                )}
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Subscriptions enforcement</h3>
                <span
                  className={`text-xs font-mono font-semibold px-2 py-0.5 rounded-md border ${
                    switchStatus.enforced
                      ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                      : 'bg-[var(--warning-bg)] border-[var(--warning-border)] text-[var(--warning-text)]'
                  }`}
                >
                  {switchStatus.enforced ? 'ON · Paywall Active' : 'OFF · Open Access'}
                </span>
              </div>
              <p className="text-sm text-[var(--text-secondary)]">
                {switchStatus.enforced
                  ? 'Paid plan and 30-day free trial gating apply normally across lessons, signals, community chat, and live classes.'
                  : 'All signed-in active members have full open access with no paywall or trial-expiry lock. New payments are paused and existing subscription dates remain untouched.'}
              </p>
              {switchStatus.updatedAt && (
                <p className="text-xs font-mono text-[var(--text-muted)]">
                  Last changed {switchStatus.updatedByName ? `by ${switchStatus.updatedByName} ` : ''}on{' '}
                  {new Date(switchStatus.updatedAt).toLocaleString()}
                </p>
              )}
            </div>

            <button
              type="button"
              disabled={switchBusy}
              onClick={() => {
                setSwitchError(null);
                setSwitchNotice(null);
                setConfirmTarget(!switchStatus.enforced);
              }}
              className={`px-4 py-2.5 rounded-lg text-xs font-semibold min-h-[44px] shrink-0 transition-colors ${
                switchStatus.enforced
                  ? 'border border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-text)] hover:opacity-90'
                  : 'bg-[var(--accent-primary)] text-[var(--text-on-accent)] hover:bg-[var(--accent-hover)]'
              }`}
            >
              {switchStatus.enforced ? 'Turn Enforcement OFF' : 'Turn Enforcement ON'}
            </button>
          </div>

          {switchError && (
            <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs">
              {switchError}
            </div>
          )}
          {switchNotice && (
            <div className="p-3 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-xs">
              {switchNotice}
            </div>
          )}
        </section>
      )}

      {isDev && !currentUser.impersonation?.active && onUserUpdated && (
        <ImpersonationPanel onImpersonated={onUserUpdated} />
      )}

      {isDev && <CourseImportPanel onNavigate={onNavigate} />}

      <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-3">
        <h3 className="text-base font-semibold text-[var(--text-primary)]">Your Effective Permissions</h3>
        <p className="text-xs font-mono text-[var(--text-secondary)] leading-relaxed">
          {currentUser.permissions.length > 0
            ? currentUser.permissions.join(' · ')
            : 'No privileged administrative permissions assigned to this account.'}
        </p>
      </section>

      {isDev && confirmTarget !== null && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sub-switch-modal-title"
        >
          <div className="bg-[var(--bg-surface)] w-full max-w-md rounded-xl border border-[var(--border-subtle)] p-6 space-y-4">
            <h3 id="sub-switch-modal-title" className="font-display text-lg font-bold text-[var(--text-primary)]">
              {confirmTarget ? 'Turn Subscriptions Enforcement ON?' : 'Turn Subscriptions Enforcement OFF?'}
            </h3>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
              {confirmTarget
                ? 'The normal paywall returns immediately across lessons, signals, community chat, and live classes. Existing subscription, grace, and trial dates apply again, and members can initiate mobile money payments.'
                : 'Everyone with an active signed-in account gets full open access with no paywall or trial-expiry lock, and mobile money payments are paused. Suspended or blocked accounts stay blocked, and all existing subscription and trial records remain untouched.'}
            </p>
            {switchError && (
              <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs">
                {switchError}
              </div>
            )}
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={switchBusy}
                onClick={() => setConfirmTarget(null)}
                className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[40px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={switchBusy}
                onClick={handleConfirmSwitch}
                className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[40px] disabled:opacity-50"
              >
                {switchBusy
                  ? 'Saving...'
                  : confirmTarget
                    ? 'Confirm & Restore Paywall'
                    : 'Confirm & Open Full Access'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
