import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Eye,
  Filter,
  Lock,
  ShieldAlert,
  TrendingUp,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  SignalRecord,
  SignalsPerformanceResponse,
  UserProfile,
} from '../../types/foundation';

interface MemberSignalsPanelProps {
  user: UserProfile;
  onUserUpdated: (u: UserProfile) => void;
  onNavigate?: (tab: string) => void;
  refreshSignalNonce: number;
}

const ACCOUNT_SIZE_PRESETS = [100, 500, 1000, 5000];

const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  partially_closed: 'Partially Closed',
  tp_hit: 'TP Hit',
  sl_hit: 'SL Hit',
  closed_manually: 'Closed Manually',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

export function MemberSignalsPanel({
  user,
  onUserUpdated,
  onNavigate,
  refreshSignalNonce,
}: MemberSignalsPanelProps) {
  const [subTab, setSubTab] = useState<'active' | 'closed' | 'performance'>('active');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [acknowledged, setAcknowledged] = useState(true);
  const [disclaimer, setDisclaimer] = useState<{
    version: string;
    title: string;
    riskWarning: string;
    content: string;
    isDraftForLegalReview: boolean;
  } | null>(null);
  const [ackChecked, setAckChecked] = useState(false);
  const [ackSubmitting, setAckSubmitting] = useState(false);

  const [blocked, setBlocked] = useState(false);
  const [blockReason, setBlockReason] = useState('');
  const [watermarkText, setWatermarkText] = useState('');
  const [accountSizeUsd, setAccountSizeUsd] = useState(user.accountSizeUsd || 500);
  const [savingSize, setSavingSize] = useState(false);

  const [activeSignals, setActiveSignals] = useState<SignalRecord[]>([]);
  const [closedSignals, setClosedSignals] = useState<SignalRecord[]>([]);
  const [weeklyLimitReached, setWeeklyLimitReached] = useState(false);
  const [trialWeeklyLimit, setTrialWeeklyLimit] = useState(3);
  const [selectedSignal, setSelectedSignal] = useState<SignalRecord | null>(null);

  const [perfData, setPerfData] = useState<SignalsPerformanceResponse | null>(null);
  const [perfPair, setPerfPair] = useState('ALL');
  const [perfFrom, setPerfFrom] = useState('');
  const [perfTo, setPerfTo] = useState('');

  const loadSignalsFeed = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const boot = await apiFetch<{
        acknowledged: boolean;
        disclaimer: {
          version: string;
          title: string;
          riskWarning: string;
          content: string;
          isDraftForLegalReview: boolean;
        };
        accountSizeUsd: number;
        watermarkText: string;
        entitlement: { isExpiredOrBlocked: boolean };
      }>('/api/signals/bootstrap');

      setAcknowledged(boot.acknowledged);
      setDisclaimer(boot.disclaimer);
      setAccountSizeUsd(boot.accountSizeUsd);
      setWatermarkText(boot.watermarkText);

      if (boot.entitlement.isExpiredOrBlocked) {
        setBlocked(true);
        setBlockReason('Your membership or 30-day Free Trial has expired. Renew your plan to regain signals access.');
        setActiveSignals([]);
        setClosedSignals([]);
        return;
      }

      if (!boot.acknowledged) {
        return;
      }

      const feed = await apiFetch<{
        blocked: boolean;
        reason?: string;
        watermarkText: string;
        accountSizeUsd: number;
        weeklyLimitReached?: boolean;
        trialWeeklyLimit?: number;
        active: SignalRecord[];
        closed: SignalRecord[];
      }>('/api/signals/feed');

      if (feed.blocked) {
        setBlocked(true);
        setBlockReason(feed.reason || 'Active membership required.');
        setActiveSignals([]);
        setClosedSignals([]);
        return;
      }

      setBlocked(false);
      setWatermarkText(feed.watermarkText);
      setAccountSizeUsd(feed.accountSizeUsd);
      setWeeklyLimitReached(Boolean(feed.weeklyLimitReached));
      setTrialWeeklyLimit(Number(feed.trialWeeklyLimit || 3));
      setActiveSignals(feed.active);
      setClosedSignals(feed.closed);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load trade signals right now. Please retry.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPerformance = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (perfPair && perfPair !== 'ALL') params.set('pair', perfPair);
      if (perfFrom) params.set('from', perfFrom);
      if (perfTo) params.set('to', perfTo);
      const res = await apiFetch<SignalsPerformanceResponse>(`/api/signals/performance?${params.toString()}`);
      setPerfData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load signal performance history.');
    }
  }, [perfPair, perfFrom, perfTo]);

  useEffect(() => {
    loadSignalsFeed();
  }, [loadSignalsFeed, refreshSignalNonce]);

  useEffect(() => {
    if (subTab === 'performance' && !blocked && acknowledged) {
      loadPerformance();
    }
  }, [subTab, blocked, acknowledged, loadPerformance]);

  const handleAcceptAcknowledgement = async () => {
    if (!ackChecked) return;
    setAckSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/signals/acknowledge', {
        method: 'POST',
        body: { accepted: true },
      });
      setAcknowledged(true);
      await loadSignalsFeed();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save acknowledgement.');
    } finally {
      setAckSubmitting(false);
    }
  };

  const handleChangeAccountSize = async (usd: number) => {
    setSavingSize(true);
    setMessage(null);
    try {
      const res = await apiFetch<{ accountSizeUsd: number }>('/api/profile/account-size', {
        method: 'PUT',
        body: { accountSizeUsd: usd },
      });
      setAccountSizeUsd(res.accountSizeUsd);
      onUserUpdated({ ...user, accountSizeUsd: res.accountSizeUsd });
      setMessage(`Account size updated to $${res.accountSizeUsd.toLocaleString()} USD — suggested lots recalculated.`);
      await loadSignalsFeed();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update account size.');
    } finally {
      setSavingSize(false);
    }
  };

  const openDetailModal = async (sig: SignalRecord) => {
    setSelectedSignal(sig);
    try {
      const detail = await apiFetch<{ signal: SignalRecord }>(`/api/signals/${sig.id}`);
      setSelectedSignal(detail.signal);
    } catch {
      // Keep card preview if background fetch fails
    }
  };

  const subscriptionsEnforced = user.subscriptionsEnforced !== false;

  if (loading && activeSignals.length === 0 && !blocked && acknowledged) {
    return (
      <div className="p-8 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center text-sm text-[var(--text-muted)]">
        Loading trade signals feed...
      </div>
    );
  }

  if (blocked && subscriptionsEnforced) {
    return (
      <div className="max-w-2xl mx-auto bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 sm:p-8 space-y-4">
        <div className="w-11 h-11 rounded-lg bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center">
          <Lock className="w-5 h-5" />
        </div>
        <h2 className="font-display text-xl font-bold text-[var(--text-primary)]">Signals Access Locked</h2>
        <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{blockReason}</p>
        <button
          type="button"
          onClick={() => onNavigate?.('pricing')}
          className="px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
        >
          Renew or Upgrade Plan
        </button>
      </div>
    );
  }

  if (!acknowledged && disclaimer) {
    return (
      <div className="max-w-2xl mx-auto bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 sm:p-8 space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-[var(--text-primary)]">{disclaimer.title}</h2>
            <p className="text-xs font-mono text-[var(--text-muted)] mt-0.5">
              v{disclaimer.version} {disclaimer.isDraftForLegalReview ? '· Draft for Legal Review' : ''}
            </p>
          </div>
        </div>

        <div className="p-4 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-xs leading-relaxed font-medium">
          {disclaimer.riskWarning}
        </div>

        <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] whitespace-pre-line leading-relaxed max-h-60 overflow-y-auto">
          {disclaimer.content}
        </div>

        <label className="flex items-start gap-3 text-xs text-[var(--text-primary)] cursor-pointer">
          <input
            type="checkbox"
            checked={ackChecked}
            onChange={(e) => setAckChecked(e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-emerald-600 shrink-0"
          />
          <span>
            I acknowledge that forex trading carries high risk of loss, all signals are strictly educational (not personalised financial advice), and past performance does not guarantee future results.
          </span>
        </label>

        {error && <p className="text-xs text-[var(--danger-text)]">{error}</p>}

        <button
          type="button"
          disabled={!ackChecked || ackSubmitting}
          onClick={handleAcceptAcknowledgement}
          className="px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold disabled:opacity-50 min-h-[44px]"
        >
          {ackSubmitting ? 'Saving Acceptance...' : 'Accept & View Trade Signals'}
        </button>
      </div>
    );
  }

  const displayedSignals = subTab === 'active' ? activeSignals : closedSignals;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Trade Signals & Track Record</h2>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Real-time setups, server-verified execution updates, and transparent outcome history.
          </p>
        </div>

        {/* Account Size USD Selector for Tailored Suggested Lot Size */}
        <div className="flex flex-wrap items-center gap-2 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl px-3.5 py-2">
          <span className="text-xs text-[var(--text-muted)]">My Account Size:</span>
          {ACCOUNT_SIZE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={savingSize}
              onClick={() => handleChangeAccountSize(preset)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold transition-colors min-h-[34px] ${
                accountSizeUsd === preset
                  ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                  : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              ${preset.toLocaleString()}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={loadSignalsFeed} className="text-xs font-semibold underline shrink-0">
            Retry
          </button>
        </div>
      )}
      {message && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm">
          {message}
        </div>
      )}

      {weeklyLimitReached && subscriptionsEnforced && (
        <div className="p-4 rounded-xl bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs leading-relaxed">
            <strong>Free Trial Weekly Limit Reached:</strong> You are seeing up to {trialWeeklyLimit} signal(s) per week on Free Trial. Upgrade to Standard or Premium for unlimited real-time signals and suggested lot sizes.
          </p>
          <button
            type="button"
            onClick={() => onNavigate?.('pricing')}
            className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold shrink-0 min-h-[40px]"
          >
            Upgrade Plan
          </button>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] overflow-x-auto">
        {(
          [
            { id: 'active', label: `Active Signals (${activeSignals.length})`, icon: Activity },
            { id: 'closed', label: `Closed History (${closedSignals.length})`, icon: CheckCircle2 },
            { id: 'performance', label: 'Performance & Stats', icon: TrendingUp },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const isCurrent = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`pb-3 inline-flex items-center gap-2 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
                isCurrent
                  ? 'border-[var(--accent-primary)] text-[var(--accent-text)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* FEED: ACTIVE OR CLOSED */}
      {(subTab === 'active' || subTab === 'closed') && (
        displayedSignals.length === 0 ? (
          <div className="p-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center space-y-2">
            <Activity className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
            <p className="text-sm font-medium text-[var(--text-primary)]">
              {subTab === 'active' ? 'No active trade signals at the moment' : 'No closed signals recorded yet'}
            </p>
            <p className="text-xs text-[var(--text-muted)]">
              New setups released by the trading desk appear here instantaneously.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {displayedSignals.map((sig) => (
              <SignalCard
                key={sig.id}
                signal={sig}
                watermarkText={watermarkText}
                onOpenDetail={() => openDetailModal(sig)}
              />
            ))}
          </div>
        )
      )}

      {/* PERFORMANCE & TRACK RECORD */}
      {subTab === 'performance' && perfData && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              <p className="text-xs text-[var(--text-muted)]">Win Rate</p>
              <p className="text-2xl font-mono font-bold text-[var(--accent-text)] tabular-nums mt-1">
                {perfData.summary.winRatePercent}%
              </p>
              <p className="text-xs text-[var(--text-muted)] font-mono mt-1">
                {perfData.summary.wins}W · {perfData.summary.losses}L · {perfData.summary.breakevens}BE
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              <p className="text-xs text-[var(--text-muted)]">Net Total Pips</p>
              <p
                className={`text-2xl font-mono font-bold tabular-nums mt-1 ${
                  perfData.summary.totalPips >= 0 ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'
                }`}
              >
                {perfData.summary.totalPips >= 0 ? '+' : ''}
                {perfData.summary.totalPips}
              </p>
              <p className="text-xs text-[var(--text-muted)] mt-1">Verified closed setups</p>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              <p className="text-xs text-[var(--text-muted)]">Average Risk / Reward</p>
              <p className="text-2xl font-mono font-bold text-[var(--text-primary)] tabular-nums mt-1">
                {perfData.summary.avgRMultiple}R
              </p>
              <p className="text-xs text-[var(--text-muted)] mt-1">Across closed positions</p>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              <p className="text-xs text-[var(--text-muted)]">Closed Signals</p>
              <p className="text-2xl font-mono font-bold text-[var(--text-primary)] tabular-nums mt-1">
                {perfData.summary.totalClosed}
              </p>
              <p className="text-xs text-[var(--text-muted)] mt-1">Audit-locked record</p>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1 min-w-[140px]">
              <label className="block text-xs text-[var(--text-muted)] mb-1">Pair / Instrument</label>
              <select
                value={perfPair}
                onChange={(e) => setPerfPair(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono text-[var(--text-primary)]"
              >
                <option value="ALL">All Pairs</option>
                {perfData.pairs.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[var(--text-muted)] mb-1">From Date</label>
              <input
                type="date"
                value={perfFrom}
                onChange={(e) => setPerfFrom(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs text-[var(--text-muted)] mb-1">To Date</label>
              <input
                type="date"
                value={perfTo}
                onChange={(e) => setPerfTo(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setPerfPair('ALL');
                setPerfFrom('');
                setPerfTo('');
              }}
              className="h-10 px-4 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] inline-flex items-center gap-1.5"
            >
              <Filter className="w-3.5 h-3.5" /> Reset
            </button>
          </div>

          {/* Desktop Table / Mobile Cards */}
          <div className="hidden md:block rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <th className="py-3 px-4">Pair</th>
                  <th className="py-3 px-4">Side</th>
                  <th className="py-3 px-4">Entry / SL / TP1</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Outcome</th>
                  <th className="py-3 px-4">Closed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] text-xs">
                {perfData.history.map((h) => (
                  <tr key={h.id} className="hover:bg-[var(--bg-surface-muted)]/60">
                    <td className="py-3 px-4 font-mono font-semibold text-[var(--text-primary)]">
                      {h.pair} · {h.timeframe}
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold">
                      <span className={h.direction === 'BUY' ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'}>
                        {h.direction} ({h.orderType})
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-[var(--text-secondary)]">
                      {h.entryPrice} / {h.stopLoss} / {h.tp1}
                    </td>
                    <td className="py-3 px-4 text-[var(--text-secondary)]">{STATUS_LABELS[h.status] || h.status}</td>
                    <td className="py-3 px-4 font-mono tabular-nums font-semibold">
                      {h.outcomePips !== null ? (
                        <span className={h.outcomePips >= 0 ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'}>
                          {h.outcomePips >= 0 ? '+' : ''}
                          {h.outcomePips} pips {h.outcomeRMultiple !== null ? `(${h.outcomeRMultiple}R)` : ''}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-[var(--text-muted)]">
                      {h.closedAt ? new Date(h.closedAt).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="md:hidden space-y-3">
            {perfData.history.map((h) => (
              <div key={h.id} className="p-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1.5">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="font-bold text-[var(--text-primary)]">
                    {h.pair} · {h.direction}
                  </span>
                  <span
                    className={`font-semibold tabular-nums ${
                      (h.outcomePips ?? 0) >= 0 ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'
                    }`}
                  >
                    {h.outcomePips !== null ? `${h.outcomePips >= 0 ? '+' : ''}${h.outcomePips} pips` : STATUS_LABELS[h.status]}
                  </span>
                </div>
                <p className="text-xs font-mono text-[var(--text-muted)] tabular-nums">
                  Entry {h.entryPrice} · SL {h.stopLoss} · TP1 {h.tp1}
                </p>
              </div>
            ))}
          </div>

          <p className="text-xs text-[var(--text-muted)] leading-relaxed">{perfData.disclaimer}</p>
        </div>
      )}

      {/* SIGNAL DETAIL MODAL */}
      {selectedSignal && (
        <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="max-w-xl w-full max-h-[90vh] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-5 sm:p-6 space-y-4 relative">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-mono text-[var(--text-muted)]">
                  {selectedSignal.timeframe} · {selectedSignal.orderType.toUpperCase()} · Risk {selectedSignal.riskPercent}%
                </p>
                <h3 className="text-lg font-bold text-[var(--text-primary)] mt-0.5">
                  {selectedSignal.pair}{' '}
                  <span className={selectedSignal.direction === 'BUY' ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'}>
                    {selectedSignal.direction}
                  </span>
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSignal(null)}
                aria-label="Close detail"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <WatermarkBox watermarkText={watermarkText}>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs font-mono tabular-nums">
                <div className="p-3 rounded-lg bg-[var(--bg-surface-muted)]">
                  <p className="text-[11px] text-[var(--text-muted)]">Entry</p>
                  <p className="font-bold text-[var(--text-primary)] mt-0.5">{selectedSignal.entryPrice}</p>
                  {selectedSignal.entryZone && (
                    <p className="text-[10px] text-[var(--text-muted)] mt-0.5">Zone: {selectedSignal.entryZone}</p>
                  )}
                </div>
                <div className="p-3 rounded-lg bg-[var(--danger-bg)]/50">
                  <p className="text-[11px] text-[var(--danger-text)]">Stop Loss</p>
                  <p className="font-bold text-[var(--danger-text)] mt-0.5">{selectedSignal.stopLoss}</p>
                </div>
                <div className="p-3 rounded-lg bg-[var(--accent-soft)]">
                  <p className="text-[11px] text-[var(--accent-text)]">Take Profit 1</p>
                  <p className="font-bold text-[var(--accent-text)] mt-0.5">{selectedSignal.tp1}</p>
                </div>
                {selectedSignal.tp2 && (
                  <div className="p-3 rounded-lg bg-[var(--bg-surface-muted)]">
                    <p className="text-[11px] text-[var(--text-muted)]">Take Profit 2</p>
                    <p className="font-bold text-[var(--text-primary)] mt-0.5">{selectedSignal.tp2}</p>
                  </div>
                )}
                {selectedSignal.tp3 && (
                  <div className="p-3 rounded-lg bg-[var(--bg-surface-muted)]">
                    <p className="text-[11px] text-[var(--text-muted)]">Take Profit 3</p>
                    <p className="font-bold text-[var(--text-primary)] mt-0.5">{selectedSignal.tp3}</p>
                  </div>
                )}
              </div>

              {selectedSignal.lotSizeBands.length > 0 && (
                <div className="mt-3 p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <p className="text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
                    Suggested Lot Sizes by Account Balance (Educational Suggestion — Not Financial Advice)
                  </p>
                  <div className="grid grid-cols-4 gap-2 text-xs font-mono tabular-nums">
                    {selectedSignal.lotSizeBands.map((b) => (
                      <div key={b.accountSizeUsd} className="p-2 rounded bg-[var(--bg-surface-muted)] text-center">
                        <p className="text-[10px] text-[var(--text-muted)]">${b.accountSizeUsd}</p>
                        <p className="font-bold text-[var(--text-primary)]">{b.suggestedLots}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedSignal.chartImageUrl && (
                <div className="mt-3 relative rounded-lg overflow-hidden border border-[var(--border-subtle)] select-none">
                  <img
                    src={selectedSignal.chartImageUrl}
                    alt={`${selectedSignal.pair} chart setup`}
                    className="w-full max-h-64 object-cover pointer-events-none"
                    draggable={false}
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 flex items-center justify-center rotate-[-16deg] text-xs font-mono font-bold text-slate-900/25 dark:text-white/25 tracking-widest"
                  >
                    {watermarkText}
                  </div>
                </div>
              )}
            </WatermarkBox>

            {selectedSignal.analysisNotes && (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[var(--text-primary)]">Desk Analysis Notes</p>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed whitespace-pre-line">
                  {selectedSignal.analysisNotes}
                </p>
              </div>
            )}

            <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
              <p className="text-xs font-semibold text-[var(--text-primary)]">
                Live Signal Updates ({selectedSignal.updates.length})
              </p>
              {selectedSignal.updates.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)]">No updates posted yet.</p>
              ) : (
                <div className="space-y-2">
                  {selectedSignal.updates.map((u) => (
                    <div key={u.id} className="p-3 rounded-lg bg-[var(--bg-surface-muted)] text-xs space-y-1">
                      <div className="flex items-center justify-between font-mono text-[11px] text-[var(--text-muted)]">
                        <span className="uppercase font-semibold text-[var(--text-primary)]">
                          {u.updateType.replace('_', ' ')}
                        </span>
                        <span>{new Date(u.createdAt).toLocaleString()}</span>
                      </div>
                      <p className="text-[var(--text-secondary)]">{u.message}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-3 rounded-lg bg-[var(--warning-bg)]/60 border border-[var(--warning-border)] text-[11px] text-[var(--warning-text)] leading-relaxed">
              {selectedSignal.riskNotice}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function WatermarkBox({ watermarkText, children }: { watermarkText: string; children: React.ReactNode }) {
  return (
    <div className="relative overflow-hidden select-none">
      {children}
      {watermarkText && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-1 right-2 text-[10px] font-mono tracking-wider text-[var(--text-muted)] opacity-35"
        >
          {watermarkText}
        </div>
      )}
    </div>
  );
}

function SignalCard({
  signal,
  watermarkText,
  onOpenDetail,
}: {
  signal: SignalRecord;
  watermarkText: string;
  onOpenDetail: () => void;
}) {
  const isBuy = signal.direction === 'BUY';

  return (
    <article className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-5 space-y-4">
      <WatermarkBox watermarkText={watermarkText}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-mono text-[var(--text-muted)]">
              <span>{signal.timeframe}</span>
              <span aria-hidden="true">·</span>
              <span className="uppercase">{signal.orderType}</span>
              <span aria-hidden="true">·</span>
              <span>Risk {signal.riskPercent}%</span>
            </div>
            <div className="flex items-center gap-2 mt-1">
              <h3 className="text-lg font-bold text-[var(--text-primary)]">{signal.pair}</h3>
              <span
                className={`inline-flex items-center gap-1 text-xs font-mono font-bold ${
                  isBuy ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'
                }`}
              >
                {isBuy ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
                {signal.direction}
              </span>
            </div>
          </div>

          <div className="text-right">
            <span className="text-xs font-mono font-semibold text-[var(--text-primary)]">
              {STATUS_LABELS[signal.status] || signal.status}
            </span>
            {signal.releasedAt && (
              <p className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                {new Date(signal.releasedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </p>
            )}
          </div>
        </div>

        {signal.isDelayedForTrial ? (
          <div className="mt-4 p-4 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-xs flex items-center gap-2.5">
            <Clock className="w-4 h-4 shrink-0" />
            <span>
              Free Trial delay active — entry & targets unlock in{' '}
              <strong className="font-mono tabular-nums">{Math.ceil(signal.trialDelayRemainingSeconds / 60)} min</strong>.
            </span>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-3 gap-2.5 text-xs font-mono tabular-nums">
            <div className="p-2.5 rounded-lg bg-[var(--bg-surface-muted)]">
              <p className="text-[11px] text-[var(--text-muted)]">Entry</p>
              <p className="font-bold text-[var(--text-primary)] mt-0.5">{signal.entryPrice}</p>
            </div>
            <div className="p-2.5 rounded-lg bg-[var(--danger-bg)]/50">
              <p className="text-[11px] text-[var(--danger-text)]">Stop Loss</p>
              <p className="font-bold text-[var(--danger-text)] mt-0.5">{signal.stopLoss}</p>
            </div>
            <div className="p-2.5 rounded-lg bg-[var(--accent-soft)]">
              <p className="text-[11px] text-[var(--accent-text)]">TP1 / TP2</p>
              <p className="font-bold text-[var(--accent-text)] mt-0.5">
                {signal.tp1}
                {signal.tp2 ? ` · ${signal.tp2}` : ''}
              </p>
            </div>
          </div>
        )}

        {signal.suggestedLotForMember ? (
          <p className="mt-3 text-xs font-mono text-[var(--text-secondary)]">
            Suggested Lot: <strong className="text-[var(--text-primary)]">{signal.suggestedLotForMember.lots}</strong> ·{' '}
            <span className="text-[var(--text-muted)]">{signal.suggestedLotForMember.label}</span>
          </p>
        ) : signal.trialLotsHidden ? (
          <p className="mt-3 text-xs text-[var(--text-muted)]">
            Suggested lot sizes are hidden on Free Trial — upgrade to Standard or Premium to view.
          </p>
        ) : null}
      </WatermarkBox>

      {signal.updates.length > 0 && (
        <div className="p-3 rounded-lg bg-[var(--bg-surface-muted)] text-xs">
          <p className="font-semibold text-[var(--text-primary)]">
            Latest Update ({signal.updates[signal.updates.length - 1].updateType.replace('_', ' ')}):
          </p>
          <p className="text-[var(--text-secondary)] mt-0.5">{signal.updates[signal.updates.length - 1].message}</p>
        </div>
      )}

      {signal.outcomePips !== null && (
        <div className="text-xs font-mono font-semibold tabular-nums">
          Result:{' '}
          <span className={signal.outcomePips >= 0 ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'}>
            {signal.outcomePips >= 0 ? '+' : ''}
            {signal.outcomePips} pips {signal.outcomeRMultiple !== null ? `(${signal.outcomeRMultiple}R)` : ''}
          </span>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)]">
        <p className="text-[11px] text-[var(--text-muted)] line-clamp-2 flex-1">{signal.riskNotice}</p>
        <button
          type="button"
          onClick={onOpenDetail}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] shrink-0 min-h-[38px]"
        >
          <Eye className="w-3.5 h-3.5" />
          Details
        </button>
      </div>
    </article>
  );
}
