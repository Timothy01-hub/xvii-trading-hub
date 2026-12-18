import { useState } from 'react';
import { Eye, ArrowLeftRight, LogOut, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { ImpersonationTarget, UserProfile } from '../types/foundation';

interface ImpersonationBannerProps {
  user: UserProfile;
  onUserSwitched: (nextUser: UserProfile) => void;
}

export function ImpersonationBanner({ user, onUserSwitched }: ImpersonationBannerProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [targets, setTargets] = useState<ImpersonationTarget[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);

  if (!user.impersonation?.active) return null;

  const expiresTime = new Date(user.impersonation.expiresAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  const handleExit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/dev/impersonate/stop', {
        method: 'POST',
      });
      setPickerOpen(false);
      onUserSwitched(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to return to Developer account.');
    } finally {
      setBusy(false);
    }
  };

  const openSwitcher = async () => {
    setPickerOpen(true);
    setError(null);
    setLoadingTargets(true);
    try {
      const res = await apiFetch<{ targets: ImpersonationTarget[] }>('/api/dev/impersonate/targets');
      setTargets(res.targets);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load accounts.');
    } finally {
      setLoadingTargets(false);
    }
  };

  const handleSwitch = async (targetUserId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/dev/impersonate/start', {
        method: 'POST',
        body: { targetUserId },
      });
      setPickerOpen(false);
      onUserSwitched(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div
        role="region"
        aria-label="View As mode active"
        className="sticky top-0 z-50 w-full bg-[var(--warning-bg)] border-b border-[var(--warning-border)] text-[var(--warning-text)] px-4 py-2.5"
      >
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <Eye className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold leading-snug truncate">
                Viewing as {user.fullName} ({user.roleName})
              </p>
              <p className="text-[11px] opacity-90 leading-snug">
                Exact permissions and plan active · Auto-ends at {expiresTime}
                {user.roleSlug === 'member' && user.membership
                  ? ` · ${user.membership.tierName} (${user.membership.status})`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={openSwitcher}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--warning-border)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-semibold min-h-[38px] hover:opacity-90 disabled:opacity-50"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>Switch</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleExit}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] text-xs font-semibold min-h-[38px] hover:opacity-90 disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{busy ? 'Returning...' : 'Return to Developer'}</span>
            </button>
          </div>
        </div>
        {error && (
          <p className="max-w-7xl mx-auto mt-1.5 text-xs font-medium text-[var(--danger-text)]">{error}</p>
        )}
      </div>

      {pickerOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="switch-view-as-title"
        >
          <div className="bg-[var(--bg-surface)] w-full max-w-lg rounded-xl border border-[var(--border-subtle)] overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
              <h3 id="switch-view-as-title" className="font-display text-base font-bold text-[var(--text-primary)]">
                Switch View As Account
              </h3>
              <button
                type="button"
                aria-label="Close switcher"
                onClick={() => setPickerOpen(false)}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 max-h-[60vh] overflow-y-auto space-y-2">
              {loadingTargets ? (
                <p className="text-xs text-[var(--text-muted)] py-6 text-center">Loading accounts...</p>
              ) : targets.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] py-6 text-center">No active accounts available.</p>
              ) : (
                targets.map((target) => {
                  const isCurrent = target.id === user.id;
                  return (
                    <div
                      key={target.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
                          {target.fullName}
                        </p>
                        <p className="text-xs text-[var(--text-muted)] truncate">
                          {target.roleName} · {target.googleEmail}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busy || isCurrent}
                        onClick={() => handleSwitch(target.id)}
                        className="px-3 py-2 rounded-lg text-xs font-semibold min-h-[38px] shrink-0 bg-[var(--accent-primary)] text-[var(--text-on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                      >
                        {isCurrent ? 'Current' : 'View As'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
