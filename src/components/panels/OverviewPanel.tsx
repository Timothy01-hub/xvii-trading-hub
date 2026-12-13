import { useEffect, useState } from 'react';
import { Shield, Users, FileCheck2, AlertTriangle } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { UserProfile } from '../../types/foundation';

interface OverviewPanelProps {
  currentUser: UserProfile;
  onNavigate: (tab: string) => void;
}

export function OverviewPanel({ currentUser, onNavigate }: OverviewPanelProps) {
  const isDev = currentUser.roleSlug === 'developer';
  const [counts, setCounts] = useState({
    users: 0,
    pendingKyc: 0,
    openAlerts: 0,
    errors: 0,
  });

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

      <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-3">
        <h3 className="text-base font-semibold text-[var(--text-primary)]">Your Effective Permissions</h3>
        <p className="text-xs font-mono text-[var(--text-secondary)] leading-relaxed">
          {currentUser.permissions.length > 0
            ? currentUser.permissions.join(' · ')
            : 'No privileged administrative permissions assigned to this account.'}
        </p>
      </section>
    </div>
  );
}
