import { useEffect, useMemo, useState } from 'react';
import { Eye, Search, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { ImpersonationTarget, UserProfile } from '../../types/foundation';

interface ImpersonationPanelProps {
  onImpersonated: (user: UserProfile) => void;
}

type RoleFilter = 'all' | 'admin' | 'staff' | 'member';

export function ImpersonationPanel({ onImpersonated }: ImpersonationPanelProps) {
  const [targets, setTargets] = useState<ImpersonationTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [query, setQuery] = useState('');

  const loadTargets = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ targets: ImpersonationTarget[] }>('/api/dev/impersonate/targets');
      setTargets(res.targets);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load accounts for View As.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTargets();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return targets.filter((t) => {
      if (roleFilter !== 'all' && t.roleSlug !== roleFilter) return false;
      if (!q) return true;
      return (
        t.fullName.toLowerCase().includes(q) ||
        t.googleEmail.toLowerCase().includes(q) ||
        t.roleName.toLowerCase().includes(q) ||
        (t.planName && t.planName.toLowerCase().includes(q))
      );
    });
  }, [targets, roleFilter, query]);

  const handleStart = async (target: ImpersonationTarget) => {
    setBusyId(target.id);
    setError(null);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/dev/impersonate/start', {
        method: 'POST',
        body: { targetUserId: target.id },
      });
      onImpersonated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start View As session.');
    } finally {
      setBusyId(null);
    }
  };

  const describeStatus = (t: ImpersonationTarget) => {
    if (t.roleSlug === 'member') {
      const parts: string[] = [];
      parts.push(t.kycStatus === 'approved' ? 'KYC approved' : `KYC ${t.kycStatus.replace('_', ' ')}`);
      if (t.subscriptionStatus) {
        parts.push(`${t.planName || 'Plan'} (${t.subscriptionStatus})`);
      } else if (t.membershipStatus) {
        parts.push(`Trial/Membership: ${t.membershipStatus}`);
      }
      return parts.join(' · ');
    }
    return `${t.permissionsCount} permission(s) assigned`;
  };

  return (
    <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Eye className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 className="text-base font-semibold text-[var(--text-primary)]">View As (Impersonate)</h3>
          </div>
          <p className="text-sm text-[var(--text-secondary)]">
            Preview the exact Admin, Staff, or Member experience under their real permissions, KYC state, and plan.
          </p>
        </div>

        <button
          type="button"
          onClick={loadTargets}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[40px] shrink-0 hover:bg-[var(--bg-canvas)] disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, email, or plan..."
            className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] min-h-[44px]"
          />
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'admin', label: 'Admins' },
              { id: 'staff', label: 'Staff' },
              { id: 'member', label: 'Members' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setRoleFilter(f.id)}
              className={`px-3 py-2 rounded-lg text-xs font-semibold min-h-[44px] shrink-0 border transition-colors ${
                roleFilter === f.id
                  ? 'bg-[var(--accent-primary)] border-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs">
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-[var(--text-muted)] py-4">Loading active accounts...</p>
      ) : filtered.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)] py-4">
          {targets.length === 0
            ? 'No active Admin, Staff, or Member accounts exist yet.'
            : 'No accounts match your filter.'}
        </p>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
          {filtered.slice(0, 20).map((target) => (
            <div
              key={target.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-[var(--bg-canvas)]"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                    {target.fullName}
                  </span>
                  <span className="text-[11px] font-mono font-medium text-[var(--text-muted)]">
                    {target.roleName}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] truncate">{target.googleEmail}</p>
                <p className="text-[11px] font-mono text-[var(--text-muted)]">{describeStatus(target)}</p>
              </div>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => handleStart(target)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px] shrink-0 hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>{busyId === target.id ? 'Opening...' : 'View As'}</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {filtered.length > 20 && (
        <p className="text-[11px] text-[var(--text-muted)]">
          Showing first 20 of {filtered.length} matching accounts. Narrow your search to find a specific account.
        </p>
      )}
    </section>
  );
}
