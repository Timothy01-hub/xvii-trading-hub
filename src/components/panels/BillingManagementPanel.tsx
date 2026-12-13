import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  Layers,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Tag,
  Webhook,
  XCircle,
} from 'lucide-react';
import { apiFetch, createIdempotencyKey, downloadAuthenticatedCsv } from '../../lib/api';
import type {
  AdminSubscriptionView,
  BillingPeriod,
  PaymentEventLog,
  PaymentRecord,
  PaymentSettings,
  PlanRecord,
  PromoCodeRecord,
  ReconciliationLog,
  RefundRecord,
  RevenueSummary,
  UserProfile,
} from '../../types/foundation';

interface BillingManagementPanelProps {
  currentUser: UserProfile;
  section: 'plans' | 'payments' | 'revenue';
}

export function BillingManagementPanel({ currentUser, section }: BillingManagementPanelProps) {
  const isDev = currentUser.roleSlug === 'developer';
  const canManagePlans = isDev || currentUser.permissions.includes('plans.manage') || currentUser.permissions.includes('tiers.manage');
  const canReadPayments = isDev || currentUser.permissions.includes('payments.read');
  const canManagePayments = isDev || currentUser.permissions.includes('payments.manage');
  const canManageRefunds = isDev || currentUser.permissions.includes('refunds.manage');

  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<AdminSubscriptionView[]>([]);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [revenue, setRevenue] = useState<RevenueSummary | null>(null);
  const [promos, setPromos] = useState<PromoCodeRecord[]>([]);
  const [settings, setSettings] = useState<PaymentSettings | null>(null);
  const [events, setEvents] = useState<PaymentEventLog[]>([]);
  const [reconciliations, setReconciliations] = useState<ReconciliationLog[]>([]);

  // Filters for payments console
  const [statusFilter, setStatusFilter] = useState('all');
  const [methodFilter, setMethodFilter] = useState('all');
  const [planFilter, setPlanFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [paymentsSubTab, setPaymentsSubTab] = useState<'transactions' | 'subscriptions' | 'refunds'>('transactions');

  // Plan editor state
  const [editingPlan, setEditingPlan] = useState<PlanRecord | null>(null);
  const [editFlagsJson, setEditFlagsJson] = useState('{}');
  const [editPlanReason, setEditPlanReason] = useState('');
  const [newPlan, setNewPlan] = useState({
    name: '',
    slug: '',
    description: '',
    price: '500',
    billingPeriod: 'quarterly' as 'monthly' | 'quarterly' | 'yearly',
    sortOrder: '4',
    featureFlagsJson: '{\n  "lessons": true,\n  "signals": true,\n  "chat": true\n}',
    reason: '',
  });

  // Manual subscription override modal/panel
  const [manualSubTarget, setManualSubTarget] = useState<AdminSubscriptionView | null>(null);
  const [manualPlanId, setManualPlanId] = useState('plan-standard');
  const [manualDays, setManualDays] = useState('30');
  const [manualReason, setManualReason] = useState('');

  // Refund decision modal/panel
  const [refundTarget, setRefundTarget] = useState<RefundRecord | null>(null);
  const [refundDecisionNote, setRefundDecisionNote] = useState('');

  // Developer promo form
  const [newPromo, setNewPromo] = useState({
    code: '',
    description: '',
    discountType: 'percent' as 'percent' | 'fixed_zmw',
    discountValue: '15',
    maxUses: '50',
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
  });

  // Developer expandable payload inspection
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [revenueSubTab, setRevenueSubTab] = useState<'analytics' | 'settings' | 'promos' | 'logs'>('analytics');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const plansRes = await apiFetch<{ plans: PlanRecord[] }>('/api/plans?includeInactive=1');
      setPlans(plansRes.plans);

      if (section === 'payments') {
        const qs = new URLSearchParams();
        if (statusFilter !== 'all') qs.set('status', statusFilter);
        if (methodFilter !== 'all') qs.set('method', methodFilter);
        if (planFilter !== 'all') qs.set('planId', planFilter);
        if (fromDate) qs.set('from', fromDate);
        if (toDate) qs.set('to', toDate);
        if (searchQ.trim()) qs.set('q', searchQ.trim());

        const requests: Array<Promise<void>> = [];
        if (canReadPayments) {
          requests.push(
            apiFetch<{ payments: PaymentRecord[] }>(`/api/admin/payments?${qs.toString()}`).then((r) =>
              setPayments(r.payments)
            )
          );
          requests.push(
            apiFetch<{ subscriptions: AdminSubscriptionView[] }>('/api/admin/subscriptions').then((r) =>
              setSubscriptions(r.subscriptions)
            )
          );
        }
        if (canReadPayments || canManageRefunds) {
          requests.push(
            apiFetch<{ refunds: RefundRecord[] }>('/api/admin/refunds').then((r) => setRefunds(r.refunds))
          );
        }
        await Promise.all(requests);
      }

      if (section === 'revenue' && isDev) {
        const [revRes, setRes, promoRes, logsRes] = await Promise.all([
          apiFetch<RevenueSummary>('/api/developer/revenue'),
          apiFetch<{ settings: PaymentSettings }>('/api/payments/settings'),
          apiFetch<{ promos: PromoCodeRecord[] }>('/api/developer/promos'),
          apiFetch<{ events: PaymentEventLog[]; reconciliations: ReconciliationLog[] }>('/api/developer/payment-events'),
        ]);
        setRevenue(revRes);
        setSettings(setRes.settings);
        setPromos(promoRes.promos);
        setEvents(logsRes.events);
        setReconciliations(logsRes.reconciliations);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load billing data.');
    }
  }, [
    section,
    statusFilter,
    methodFilter,
    planFilter,
    fromDate,
    toDate,
    searchQ,
    canReadPayments,
    canManageRefunds,
    isDev,
  ]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // ---------------------------------------------------------------------------
  // HANDLERS
  // ---------------------------------------------------------------------------
  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    let parsedFlags: Record<string, unknown> = {};
    try {
      parsedFlags = JSON.parse(newPlan.featureFlagsJson || '{}');
    } catch {
      setError('Feature flags must be valid JSON.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/plans', {
        method: 'POST',
        idempotencyKey: createIdempotencyKey(),
        body: {
          name: newPlan.name.trim(),
          slug: newPlan.slug.trim(),
          description: newPlan.description.trim(),
          price: Number(newPlan.price),
          currency: 'ZMW',
          billingPeriod: newPlan.billingPeriod,
          sortOrder: Number(newPlan.sortOrder),
          featureFlags: parsedFlags,
          reason: newPlan.reason.trim() || `Created plan ${newPlan.name}`,
        },
      });
      setNewPlan({
        name: '',
        slug: '',
        description: '',
        price: '500',
        billingPeriod: 'quarterly',
        sortOrder: '4',
        featureFlagsJson: '{\n  "lessons": true,\n  "signals": true,\n  "chat": true\n}',
        reason: '',
      });
      setMessage('Membership plan created and logged in audit trail.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEditedPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlan) return;
    setError(null);
    setMessage(null);
    let parsedFlags: Record<string, unknown> = {};
    try {
      parsedFlags = JSON.parse(editFlagsJson || '{}');
    } catch {
      setError('Feature flags must be valid JSON.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/api/plans/${editingPlan.id}`, {
        method: 'PUT',
        body: {
          name: editingPlan.name,
          description: editingPlan.description,
          price: Number(editingPlan.price),
          currency: editingPlan.currency,
          billingPeriod: editingPlan.billingPeriod,
          isActive: editingPlan.isActive,
          sortOrder: Number(editingPlan.sortOrder),
          featureFlags: parsedFlags,
          reason: editPlanReason.trim() || `Updated ${editingPlan.name} plan settings`,
        },
      });
      setEditingPlan(null);
      setEditPlanReason('');
      setMessage('Plan updated and written to audit log.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save plan changes.');
    } finally {
      setBusy(false);
    }
  };

  const handleManualSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualSubTarget) return;
    setError(null);
    setMessage(null);
    if (manualReason.trim().length < 5) {
      setError('A mandatory audit reason (minimum 5 characters) is required for manual activation or extension.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/admin/subscriptions/manual', {
        method: 'POST',
        idempotencyKey: createIdempotencyKey(),
        body: {
          userId: manualSubTarget.userId,
          planId: manualPlanId,
          days: Number(manualDays),
          reason: manualReason.trim(),
        },
      });
      setManualSubTarget(null);
      setManualReason('');
      setMessage(`Updated subscription for ${manualSubTarget.fullName} and recorded audit entry.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply manual subscription change.');
    } finally {
      setBusy(false);
    }
  };

  const handleRefundDecision = async (decision: 'approve' | 'reject') => {
    if (!refundTarget) return;
    setError(null);
    setMessage(null);
    if (refundDecisionNote.trim().length < 5) {
      setError('A mandatory audit reason (minimum 5 characters) is required before approving or rejecting a refund.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ status: string; message?: string }>(`/api/admin/refunds/${refundTarget.id}/handle`, {
        method: 'POST',
        idempotencyKey: createIdempotencyKey(),
        body: { decision, adminNotes: refundDecisionNote.trim() },
      });
      setRefundTarget(null);
      setRefundDecisionNote('');
      setMessage(`Refund marked ${res.status}.${res.message ? ` ${res.message}` : ''}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process refund decision.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ settings: PaymentSettings }>('/api/payments/settings', {
        method: 'PUT',
        body: {
          activeProvider: settings.activeProvider,
          aggregatorName: settings.aggregatorName,
          bankCardEnabled: settings.bankCardEnabled,
          gracePeriodDays: Number(settings.gracePeriodDays),
          taxRatePercent: Number(settings.taxRatePercent),
          platformFeeZmw: Number(settings.platformFeeZmw),
          reconcileAfterMinutes: Number(settings.reconcileAfterMinutes),
        },
      });
      setSettings((prev) => (prev ? { ...prev, ...res.settings } : res.settings));
      setMessage('Payment provider and billing rules saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save payment settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMockDown = async () => {
    if (!settings) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ mockProviderSimulatedDown: boolean }>('/api/developer/mock-provider-status', {
        method: 'POST',
        body: { down: !settings.mockProviderSimulatedDown },
      });
      setSettings({ ...settings, mockProviderSimulatedDown: res.mockProviderSimulatedDown });
      setMessage(
        res.mockProviderSimulatedDown
          ? 'Sandbox outage enabled: new checkouts will fail gracefully with a friendly message.'
          : 'Sandbox provider restored to healthy state.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle sandbox outage.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunReconcile = async (forceImmediate: boolean) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ checked: number; recovered: number; expiredOrFailed: number }>(
        '/api/developer/jobs/reconcile',
        {
          method: 'POST',
          body: { forceImmediate },
        }
      );
      setMessage(
        `Reconciliation finished: ${res.checked} checked · ${res.recovered} activated/recovered · ${res.expiredOrFailed} closed.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reconciliation job failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunDailyCheck = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{
        movedToGrace: number;
        movedToExpired: number;
        remindersCreated: number;
      }>('/api/developer/jobs/daily-check', { method: 'POST' });
      setMessage(
        `Daily subscription job finished: ${res.movedToGrace} moved to grace · ${res.movedToExpired} expired · ${res.remindersCreated} renewal reminders queued.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Daily check failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePromo = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await apiFetch('/api/developer/promos', {
        method: 'POST',
        idempotencyKey: createIdempotencyKey(),
        body: {
          code: newPromo.code.trim().toUpperCase(),
          description: newPromo.description.trim(),
          discountType: newPromo.discountType,
          discountValue: Number(newPromo.discountValue),
          maxUses: Number(newPromo.maxUses),
          expiresAt: `${newPromo.expiresAt}T23:59:59.000Z`,
        },
      });
      setNewPromo({
        code: '',
        description: '',
        discountType: 'percent',
        discountValue: '15',
        maxUses: '50',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
      });
      setMessage('Promo code created and logged.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create promo code.');
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePromo = async (promo: PromoCodeRecord) => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/developer/promos/${promo.id}`, {
        method: 'PUT',
        body: { isActive: !promo.isActive },
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle promo.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    setError(null);
    try {
      await downloadAuthenticatedCsv(
        '/api/developer/payments/export.csv',
        `xvii-payments-${new Date().toISOString().slice(0, 10)}.csv`
      );
      setMessage('Payments CSV exported.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export CSV.');
    }
  };

  const paidPlans = plans.filter((p) => p.billingPeriod !== 'trial');
  const pendingRefundsCount = refunds.filter((r) => r.status === 'requested').length;

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm">
          {message}
        </div>
      )}

      {/* ===================================================================== */}
      {/* SECTION: PLANS & PRICING MANAGEMENT                                   */}
      {/* ===================================================================== */}
      {section === 'plans' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Membership Plans & Feature Flags</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Create, price in ZMW, edit billing periods, and activate or deactivate plans without code changes. Every change is audit logged.
            </p>
          </div>

          {!canManagePlans ? (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 text-sm text-[var(--text-secondary)]">
              Requires <span className="font-mono">plans.manage</span> or <span className="font-mono">tiers.manage</span> permission.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 space-y-4">
                {plans.map((p) => (
                  <div
                    key={p.id}
                    className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 text-xs font-mono text-[var(--text-muted)]">
                          <span>{p.slug}</span>
                          <span>·</span>
                          <span className="uppercase">{p.billingPeriod}</span>
                          <span>·</span>
                          <span className={p.isActive ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'}>
                            {p.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <h3 className="text-base font-bold text-[var(--text-primary)] mt-0.5">{p.name}</h3>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-lg font-bold font-mono tabular-nums text-[var(--text-primary)]">
                          {p.currency} {p.price.toFixed(2)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPlan({ ...p });
                            setEditFlagsJson(JSON.stringify(p.featureFlags, null, 2));
                            setEditPlanReason('');
                          }}
                          className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[36px]"
                        >
                          Edit Plan
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)]">{p.description}</p>
                    <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono text-[var(--text-muted)]">
                      {Object.entries(p.featureFlags).map(([k, v]) => (
                        <span key={k}>
                          {k}: <strong className="text-[var(--text-primary)]">{String(v)}</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}

                {editingPlan && (
                  <form
                    onSubmit={handleSaveEditedPlan}
                    className="bg-[var(--bg-surface)] border border-[var(--accent-primary)] rounded-xl p-5 space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold text-[var(--text-primary)]">Edit Plan · {editingPlan.slug}</h3>
                      <button
                        type="button"
                        onClick={() => setEditingPlan(null)}
                        className="text-xs text-[var(--text-muted)] underline"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">Plan Name</label>
                        <input
                          type="text"
                          required
                          value={editingPlan.name}
                          onChange={(e) => setEditingPlan({ ...editingPlan, name: e.target.value })}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">Price (ZMW)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={editingPlan.price}
                          onChange={(e) => setEditingPlan({ ...editingPlan, price: Number(e.target.value) })}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">Billing Period</label>
                        <select
                          value={editingPlan.billingPeriod}
                          disabled={editingPlan.billingPeriod === 'trial'}
                          onChange={(e) =>
                            setEditingPlan({ ...editingPlan, billingPeriod: e.target.value as BillingPeriod })
                          }
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                        >
                          {editingPlan.billingPeriod === 'trial' && <option value="trial">Trial (30 Days)</option>}
                          <option value="monthly">Monthly</option>
                          <option value="quarterly">Quarterly</option>
                          <option value="yearly">Yearly</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--text-secondary)] mb-1">Description</label>
                      <input
                        type="text"
                        required
                        value={editingPlan.description}
                        onChange={(e) => setEditingPlan({ ...editingPlan, description: e.target.value })}
                        className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--text-secondary)] mb-1">Feature Flags (JSON)</label>
                      <textarea
                        rows={4}
                        value={editFlagsJson}
                        onChange={(e) => setEditFlagsJson(e.target.value)}
                        className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                      <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          checked={editingPlan.isActive}
                          onChange={(e) => setEditingPlan({ ...editingPlan, isActive: e.target.checked })}
                          className="accent-[var(--accent-primary)] w-4 h-4"
                        />
                        Plan Active for Checkout
                      </label>
                      <input
                        type="text"
                        value={editPlanReason}
                        onChange={(e) => setEditPlanReason(e.target.value)}
                        placeholder="Audit reason for edit (optional)"
                        className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                    >
                      Save Plan Changes
                    </button>
                  </form>
                )}
              </div>

              <form
                onSubmit={handleCreatePlan}
                className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4 self-start"
              >
                <div className="flex items-center gap-2">
                  <Plus className="w-4 h-4 text-[var(--accent-text)]" />
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">Create New Plan</h3>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Name</label>
                    <input
                      type="text"
                      required
                      value={newPlan.name}
                      onChange={(e) => setNewPlan({ ...newPlan, name: e.target.value })}
                      placeholder="Pro Quarterly"
                      className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Slug</label>
                    <input
                      type="text"
                      required
                      value={newPlan.slug}
                      onChange={(e) => setNewPlan({ ...newPlan, slug: e.target.value })}
                      placeholder="pro_quarterly"
                      className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Price (ZMW)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={newPlan.price}
                      onChange={(e) => setNewPlan({ ...newPlan, price: e.target.value })}
                      className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Billing Period</label>
                    <select
                      value={newPlan.billingPeriod}
                      onChange={(e) =>
                        setNewPlan({ ...newPlan, billingPeriod: e.target.value as 'monthly' | 'quarterly' | 'yearly' })
                      }
                      className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                    >
                      <option value="monthly">Monthly</option>
                      <option value="quarterly">Quarterly</option>
                      <option value="yearly">Yearly</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">Description</label>
                  <textarea
                    rows={2}
                    required
                    value={newPlan.description}
                    onChange={(e) => setNewPlan({ ...newPlan, description: e.target.value })}
                    placeholder="Full access for 3 months at a discounted ZMW rate."
                    className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">Feature Flags (JSON)</label>
                  <textarea
                    rows={3}
                    value={newPlan.featureFlagsJson}
                    onChange={(e) => setNewPlan({ ...newPlan, featureFlagsJson: e.target.value })}
                    className="w-full p-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-10 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)]"
                >
                  Create Plan
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* SECTION: PAYMENTS, SUBSCRIPTIONS & REFUNDS (ADMIN/STAFF/DEVELOPER)    */}
      {/* ===================================================================== */}
      {section === 'payments' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
                Payments, Subscriptions & Refunds
              </h2>
              <p className="text-sm text-[var(--text-secondary)] mt-1">
                Filter transactions, handle pending/failed checkouts, extend memberships with audit reasons, and resolve refund requests.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={loadData}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[40px]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
              {isDev && (
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)] min-h-[40px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-3">
            <button
              type="button"
              onClick={() => setPaymentsSubTab('transactions')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                paymentsSubTab === 'transactions'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
              }`}
            >
              Transactions ({payments.length})
            </button>
            <button
              type="button"
              onClick={() => setPaymentsSubTab('subscriptions')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                paymentsSubTab === 'subscriptions'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
              }`}
            >
              Member Subscriptions ({subscriptions.length})
            </button>
            <button
              type="button"
              onClick={() => setPaymentsSubTab('refunds')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                paymentsSubTab === 'refunds'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
              }`}
            >
              Refund Requests ({pendingRefundsCount} open)
            </button>
          </div>

          {/* TRANSACTIONS */}
          {paymentsSubTab === 'transactions' && (
            !canReadPayments ? (
              <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 text-sm text-[var(--text-secondary)]">
                Requires <span className="font-mono">payments.read</span> permission.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                  <input
                    type="text"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="Ref, member, phone..."
                    className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                  />
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                  >
                    <option value="all">All Statuses</option>
                    <option value="pending">Pending</option>
                    <option value="succeeded">Succeeded</option>
                    <option value="failed">Failed</option>
                    <option value="cancelled">Cancelled</option>
                    <option value="expired">Expired</option>
                    <option value="refunded">Refunded</option>
                  </select>
                  <select
                    value={methodFilter}
                    onChange={(e) => setMethodFilter(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                  >
                    <option value="all">All Methods</option>
                    <option value="airtel_money">Airtel Money</option>
                    <option value="mtn_money">MTN Money</option>
                  </select>
                  <select
                    value={planFilter}
                    onChange={(e) => setPlanFilter(e.target.value)}
                    className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                  >
                    <option value="all">All Plans</option>
                    {paidPlans.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {pl.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    aria-label="Filter from date"
                    className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                  />
                  <input
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    aria-label="Filter to date"
                    className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono"
                  />
                </div>

                <div className="flex flex-wrap gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setStatusFilter('pending')}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]"
                  >
                    Show Pending Only
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('failed')}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]"
                  >
                    Show Failed Only
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStatusFilter('all');
                      setMethodFilter('all');
                      setPlanFilter('all');
                      setFromDate('');
                      setToDate('');
                      setSearchQ('');
                    }}
                    className="px-3 py-1.5 rounded-lg text-[var(--accent-text)] underline"
                  >
                    Reset Filters
                  </button>
                </div>

                <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
                  {payments.length === 0 ? (
                    <p className="p-8 text-center text-sm text-[var(--text-muted)]">No payments match the active filters.</p>
                  ) : (
                    <>
                      <div className="hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[var(--bg-surface-muted)] border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                            <tr>
                              <th className="py-3 px-4 font-medium">Reference</th>
                              <th className="py-3 px-4 font-medium">Member</th>
                              <th className="py-3 px-4 font-medium">Plan</th>
                              <th className="py-3 px-4 font-medium">Method / Phone</th>
                              <th className="py-3 px-4 font-medium text-right">Amount</th>
                              <th className="py-3 px-4 font-medium">Status</th>
                              <th className="py-3 px-4 font-medium">Date</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)]">
                            {payments.map((p) => (
                              <tr key={p.id} className="hover:bg-[var(--bg-surface-muted)]">
                                <td className="py-3 px-4 font-mono text-[var(--text-primary)]">{p.reference}</td>
                                <td className="py-3 px-4">
                                  <p className="font-medium text-[var(--text-primary)]">{p.userName || p.userId}</p>
                                  <p className="text-[var(--text-muted)]">{p.userEmail}</p>
                                </td>
                                <td className="py-3 px-4 text-[var(--text-primary)]">{p.planName}</td>
                                <td className="py-3 px-4 text-[var(--text-secondary)]">
                                  {p.method === 'airtel_money' ? 'Airtel Money' : p.method === 'mtn_money' ? 'MTN Money' : 'Card'} ·{' '}
                                  <span className="font-mono">{p.phoneNumber}</span>
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--text-primary)]">
                                  {p.currency} {p.totalAmountZmw.toFixed(2)}
                                </td>
                                <td className="py-3 px-4">
                                  <span className="capitalize font-medium text-[var(--text-primary)]">{p.status}</span>
                                  {p.failureReason && (
                                    <p className="text-[11px] text-[var(--danger-text)] max-w-[200px] truncate">
                                      {p.failureReason}
                                    </p>
                                  )}
                                </td>
                                <td className="py-3 px-4 font-mono text-[var(--text-muted)]">
                                  {new Date(p.createdAt).toLocaleString()}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="md:hidden divide-y divide-[var(--border-subtle)]">
                        {payments.map((p) => (
                          <div key={p.id} className="p-4 space-y-1.5 text-xs">
                            <div className="flex justify-between font-medium text-[var(--text-primary)]">
                              <span>{p.userName || p.reference}</span>
                              <span className="font-mono tabular-nums">
                                {p.currency} {p.totalAmountZmw.toFixed(2)}
                              </span>
                            </div>
                            <p className="font-mono text-[var(--text-muted)]">
                              {p.reference} · {p.planName} · {p.status.toUpperCase()}
                            </p>
                            {p.failureReason && <p className="text-[var(--danger-text)]">{p.failureReason}</p>}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          )}

          {/* SUBSCRIPTIONS & MANUAL OVERRIDE */}
          {paymentsSubTab === 'subscriptions' && (
            <div className="space-y-4">
              {manualSubTarget && (
                <form
                  onSubmit={handleManualSubscription}
                  className="bg-[var(--bg-surface)] border border-[var(--accent-primary)] rounded-xl p-5 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-[var(--text-primary)]">
                      Manual Activate / Extend · {manualSubTarget.fullName}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setManualSubTarget(null)}
                      className="text-xs text-[var(--text-muted)] underline"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs text-[var(--text-secondary)] mb-1">Target Plan</label>
                      <select
                        value={manualPlanId}
                        onChange={(e) => setManualPlanId(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                      >
                        {paidPlans.map((pl) => (
                          <option key={pl.id} value={pl.id}>
                            {pl.name} ({pl.currency} {pl.price})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--text-secondary)] mb-1">Days to Add (1–365)</label>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        required
                        value={manualDays}
                        onChange={(e) => setManualDays(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--text-secondary)] mb-1">Mandatory Audit Reason</label>
                      <input
                        type="text"
                        required
                        minLength={5}
                        value={manualReason}
                        onChange={(e) => setManualReason(e.target.value)}
                        placeholder="e.g. Verified bank deposit slip #441"
                        className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                  >
                    Confirm & Write Audit Log
                  </button>
                </form>
              )}

              <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl divide-y divide-[var(--border-subtle)]">
                {subscriptions.length === 0 ? (
                  <p className="p-8 text-center text-sm text-[var(--text-muted)]">No member subscriptions recorded yet.</p>
                ) : (
                  subscriptions.map((s) => (
                    <div key={s.userId} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">
                          {s.fullName}{' '}
                          <span className="text-xs font-mono font-normal text-[var(--text-muted)]">· {s.phoneNumber}</span>
                        </p>
                        <p className="text-xs text-[var(--text-secondary)]">
                          Plan: <strong>{s.planName}</strong> · Status:{' '}
                          <span className="capitalize font-mono font-medium text-[var(--text-primary)]">{s.status}</span>
                          {s.endDate && ` · Ends ${new Date(s.endDate).toLocaleDateString()}`}
                          {s.graceEndDate && ` · Grace until ${new Date(s.graceEndDate).toLocaleDateString()}`}
                        </p>
                        {s.manualNote && (
                          <p className="text-xs text-[var(--text-muted)]">Manual note: {s.manualNote}</p>
                        )}
                      </div>
                      {canManagePayments && (
                        <button
                          type="button"
                          onClick={() => {
                            setManualSubTarget(s);
                            if (paidPlans.some((p) => p.id === s.planId)) setManualPlanId(s.planId);
                            setManualReason('');
                          }}
                          className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] self-start sm:self-center min-h-[40px]"
                        >
                          Manual Activate / Extend
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* REFUND REQUESTS */}
          {paymentsSubTab === 'refunds' && (
            <div className="space-y-4">
              {refundTarget && (
                <div className="bg-[var(--bg-surface)] border border-[var(--accent-primary)] rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-[var(--text-primary)]">
                      Handle Refund · {refundTarget.paymentReference} ({refundTarget.currency}{' '}
                      {refundTarget.amountZmw.toFixed(2)})
                    </h3>
                    <button
                      type="button"
                      onClick={() => setRefundTarget(null)}
                      className="text-xs text-[var(--text-muted)] underline"
                    >
                      Cancel
                    </button>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">Member reason: {refundTarget.reason}</p>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Mandatory Audit Note</label>
                    <input
                      type="text"
                      value={refundDecisionNote}
                      onChange={(e) => setRefundDecisionNote(e.target.value)}
                      placeholder="State justification for refund approval or rejection (min 5 chars)"
                      className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRefundDecision('approve')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Approve & Process Refund
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRefundDecision('reject')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[var(--danger-border)] text-[var(--danger-text)] text-xs font-semibold min-h-[40px]"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Reject Refund
                    </button>
                  </div>
                </div>
              )}

              <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl divide-y divide-[var(--border-subtle)]">
                {refunds.length === 0 ? (
                  <p className="p-8 text-center text-sm text-[var(--text-muted)]">No refund requests submitted yet.</p>
                ) : (
                  refunds.map((rf) => (
                    <div key={rf.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-[var(--text-primary)]">
                          {rf.userName || rf.userId} ·{' '}
                          <span className="font-mono">
                            {rf.currency} {rf.amountZmw.toFixed(2)}
                          </span>
                        </p>
                        <p className="text-xs font-mono text-[var(--text-muted)]">
                          Ref {rf.paymentReference} · Status: {rf.status.toUpperCase()}
                          {rf.providerRefundRef && ` · Refund Ref ${rf.providerRefundRef}`}
                        </p>
                        <p className="text-xs text-[var(--text-secondary)]">{rf.reason}</p>
                        {rf.adminNotes && <p className="text-xs text-[var(--text-muted)]">Audit note: {rf.adminNotes}</p>}
                      </div>
                      {rf.status === 'requested' && canManageRefunds && (
                        <button
                          type="button"
                          onClick={() => {
                            setRefundTarget(rf);
                            setRefundDecisionNote('');
                          }}
                          className="px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium self-start sm:self-center min-h-[40px]"
                        >
                          Review Refund
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* SECTION: DEVELOPER REVENUE, SETTINGS, PROMOS & WEBHOOK/RECONCILE LOGS */}
      {/* ===================================================================== */}
      {section === 'revenue' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
              Revenue, Provider Settings & Webhook Logs
            </h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Full ZMW revenue analytics, mobile money aggregator adapter switching, promo codes, and reconciliation monitoring.
            </p>
          </div>

          {!isDev ? (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 text-sm text-[var(--text-secondary)]">
              Restricted to the Developer (Super Admin) role.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-3">
                {(
                  [
                    { id: 'analytics', label: 'Revenue & Charts', icon: BarChart3 },
                    { id: 'settings', label: 'Provider & Jobs', icon: Settings2 },
                    { id: 'promos', label: 'Promo Codes', icon: Tag },
                    { id: 'logs', label: 'Webhooks & Reconciliation', icon: Webhook },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setRevenueSubTab(t.id)}
                      className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                        revenueSubTab === t.id
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {/* ANALYTICS */}
              {revenueSubTab === 'analytics' && revenue && (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5">
                      <p className="text-xs text-[var(--text-muted)]">Today</p>
                      <p className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)] mt-1">
                        ZMW {revenue.totals.dailyZmw.toFixed(2)}
                      </p>
                    </div>
                    <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5">
                      <p className="text-xs text-[var(--text-muted)]">Last 7 Days</p>
                      <p className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)] mt-1">
                        ZMW {revenue.totals.weeklyZmw.toFixed(2)}
                      </p>
                    </div>
                    <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5">
                      <p className="text-xs text-[var(--text-muted)]">Last 30 Days</p>
                      <p className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)] mt-1">
                        ZMW {revenue.totals.monthlyZmw.toFixed(2)}
                      </p>
                    </div>
                    <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5">
                      <p className="text-xs text-[var(--text-muted)]">All-Time Succeeded</p>
                      <p className="text-2xl font-bold font-mono tabular-nums text-[var(--accent-text)] mt-1">
                        ZMW {revenue.totals.allTimeZmw.toFixed(2)}
                      </p>
                      <p className="text-[11px] font-mono text-[var(--text-muted)] mt-1">
                        {revenue.totals.succeededCount} paid · {revenue.totals.pendingCount} pending ·{' '}
                        {revenue.totals.failedCount} failed
                      </p>
                    </div>
                  </div>

                  {/* 14-day SVG Bar Chart */}
                  <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">14-Day Daily Revenue (ZMW)</h3>
                      <span className="text-xs font-mono text-[var(--text-muted)]">
                        Refunded: ZMW {revenue.totals.refundedZmw.toFixed(2)}
                      </span>
                    </div>
                    {revenue.dailySeries.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)] py-8 text-center">
                        No completed payments in the last 14 days yet. Complete a sandbox checkout to visualize daily revenue.
                      </p>
                    ) : (
                      <div className="w-full overflow-x-auto">
                        <svg
                          viewBox={`0 0 ${Math.max(360, revenue.dailySeries.length * 52)} 160`}
                          className="w-full h-44"
                          role="img"
                          aria-label="14-day daily ZMW revenue bar chart"
                        >
                          <line x1="0" y1="128" x2="100%" y2="128" stroke="var(--chart-grid)" strokeWidth="1" />
                          <line x1="0" y1="68" x2="100%" y2="68" stroke="var(--chart-grid)" strokeDasharray="3 3" strokeWidth="1" />
                          {(() => {
                            const maxVal = Math.max(1, ...revenue.dailySeries.map((d) => d.totalZmw));
                            return revenue.dailySeries.map((d, idx) => {
                              const barH = Math.max(6, Math.round((d.totalZmw / maxVal) * 100));
                              const x = idx * 52 + 12;
                              const y = 128 - barH;
                              return (
                                <g key={d.day}>
                                  <rect x={x} y={y} width="28" height={barH} rx="4" fill="var(--chart-1)" />
                                  <text
                                    x={x + 14}
                                    y={Math.max(12, y - 5)}
                                    textAnchor="middle"
                                    fontSize="9"
                                    fill="var(--text-secondary)"
                                  >
                                    {d.totalZmw.toFixed(0)}
                                  </text>
                                  <text x={x + 14} y="146" textAnchor="middle" fontSize="9" fill="var(--text-muted)">
                                    {d.day.slice(5)}
                                  </text>
                                </g>
                              );
                            });
                          })()}
                        </svg>
                      </div>
                    )}
                  </section>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">Revenue by Membership Plan</h3>
                      <div className="space-y-3">
                        {revenue.byPlan.map((bp) => {
                          const maxPlan = Math.max(1, ...revenue.byPlan.map((x) => x.totalZmw));
                          const pct = Math.round((bp.totalZmw / maxPlan) * 100);
                          return (
                            <div key={bp.label} className="space-y-1">
                              <div className="flex justify-between text-xs">
                                <span className="font-medium text-[var(--text-primary)]">
                                  {bp.label} ({bp.txCount})
                                </span>
                                <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                                  ZMW {bp.totalZmw.toFixed(2)}
                                </span>
                              </div>
                              <div className="h-2 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                                <div
                                  className="h-full rounded-full"
                                  style={{ width: `${pct}%`, backgroundColor: 'var(--chart-1)' }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>

                    <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">Revenue by Payment Method</h3>
                      {revenue.byMethod.length === 0 ? (
                        <p className="text-xs text-[var(--text-muted)]">No completed transactions recorded yet.</p>
                      ) : (
                        <div className="space-y-3">
                          {revenue.byMethod.map((bm) => {
                            const maxM = Math.max(1, ...revenue.byMethod.map((x) => x.totalZmw));
                            const pct = Math.round((bm.totalZmw / maxM) * 100);
                            const colorVar = bm.method === 'airtel_money' ? 'var(--chart-2)' : 'var(--chart-3)';
                            return (
                              <div key={bm.method} className="space-y-1">
                                <div className="flex justify-between text-xs">
                                  <span className="font-medium text-[var(--text-primary)]">
                                    {bm.method === 'airtel_money'
                                      ? 'Airtel Money'
                                      : bm.method === 'mtn_money'
                                        ? 'MTN Mobile Money'
                                        : bm.method}{' '}
                                    ({bm.txCount})
                                  </span>
                                  <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                                    ZMW {bm.totalZmw.toFixed(2)}
                                  </span>
                                </div>
                                <div className="h-2 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                                  <div
                                    className="h-full rounded-full"
                                    style={{ width: `${pct}%`, backgroundColor: colorVar }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  </div>
                </div>
              )}

              {/* PROVIDER SETTINGS & BACKGROUND JOBS */}
              {revenueSubTab === 'settings' && settings && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <form
                    onSubmit={handleSaveSettings}
                    className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5"
                  >
                    <div className="flex items-center gap-2">
                      <Settings2 className="w-4 h-4 text-[var(--accent-text)]" />
                      <h3 className="text-base font-semibold text-[var(--text-primary)]">
                        Payment Provider & Billing Rules
                      </h3>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">Active Provider Mode</label>
                        <select
                          value={settings.activeProvider}
                          onChange={(e) =>
                            setSettings({ ...settings, activeProvider: e.target.value as 'mock' | 'aggregator' })
                          }
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                        >
                          <option value="mock">Sandbox / Mock Adapter (Full Local Testing)</option>
                          <option value="aggregator">Live Zambia Mobile Money Aggregator</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">Aggregator Label</label>
                        <input
                          type="text"
                          value={settings.aggregatorName}
                          onChange={(e) => setSettings({ ...settings, aggregatorName: e.target.value })}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">Grace Period Days</label>
                        <input
                          type="number"
                          min={0}
                          max={30}
                          value={settings.gracePeriodDays}
                          onChange={(e) => setSettings({ ...settings, gracePeriodDays: Number(e.target.value) })}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">
                          Reconcile Pending After (Mins)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={settings.reconcileAfterMinutes}
                          onChange={(e) =>
                            setSettings({ ...settings, reconcileAfterMinutes: Number(e.target.value) })
                          }
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">Tax % Placeholder</label>
                        <input
                          type="number"
                          step="0.01"
                          min={0}
                          max={50}
                          value={settings.taxRatePercent}
                          onChange={(e) => setSettings({ ...settings, taxRatePercent: Number(e.target.value) })}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--text-secondary)] mb-1">
                          Flat Platform Fee (ZMW)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min={0}
                          value={settings.platformFeeZmw}
                          onChange={(e) => setSettings({ ...settings, platformFeeZmw: Number(e.target.value) })}
                          className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                        />
                      </div>
                    </div>

                    <label className="flex items-center gap-2.5 text-xs text-[var(--text-secondary)] pt-1">
                      <input
                        type="checkbox"
                        checked={settings.bankCardEnabled}
                        onChange={(e) => setSettings({ ...settings, bankCardEnabled: e.target.checked })}
                        className="w-4 h-4 accent-[var(--accent-primary)]"
                      />
                      Enable Bank Card option in Checkout (keep off while card payments remain "Coming Soon")
                    </label>

                    <button
                      type="submit"
                      disabled={busy}
                      className="px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[42px]"
                    >
                      Save Provider Settings
                    </button>
                  </form>

                  <div className="lg:col-span-5 space-y-4">
                    <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                      <h4 className="text-sm font-semibold text-[var(--text-primary)]">Environment Secret Readiness</h4>
                      <p className="text-xs text-[var(--text-muted)]">
                        Secrets are read strictly server-side from environment variables (values are never exposed to the browser).
                      </p>
                      <div className="space-y-1.5 text-xs font-mono">
                        {[
                          { label: 'PAYMENT_AGGREGATOR_NAME', ok: settings.envConfigured?.hasAggregatorName },
                          { label: 'PAYMENT_API_BASE_URL', ok: settings.envConfigured?.hasBaseUrl },
                          { label: 'PAYMENT_API_KEY', ok: settings.envConfigured?.hasApiKey },
                          { label: 'PAYMENT_API_SECRET', ok: settings.envConfigured?.hasApiSecret },
                          { label: 'PAYMENT_WEBHOOK_SECRET', ok: settings.envConfigured?.hasWebhookSecret },
                        ].map((row) => (
                          <div key={row.label} className="flex items-center justify-between">
                            <span className="text-[var(--text-secondary)]">{row.label}</span>
                            <span className={row.ok ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'}>
                              {row.ok ? 'Configured' : 'Not Set'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>

                    <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                      <div className="flex items-center gap-2">
                        <Activity className="w-4 h-4 text-[var(--accent-text)]" />
                        <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                          Jobs & Outage Resilience Controls
                        </h4>
                      </div>
                      <div className="flex flex-col gap-2.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRunReconcile(true)}
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium min-h-[42px]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Run Reconciliation Job Now (Include Fresh Pending)
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleRunDailyCheck}
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[42px]"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Run Daily Subscription & Reminder Job
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleToggleMockDown}
                          className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border text-xs font-medium min-h-[42px] ${
                            settings.mockProviderSimulatedDown
                              ? 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger-text)]'
                              : 'border-[var(--border-strong)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {settings.mockProviderSimulatedDown
                            ? 'Simulated Provider Outage: ON (Click to Restore)'
                            : 'Simulate Provider Outage (Test Friendly Fallback)'}
                        </button>
                      </div>
                    </section>
                  </div>
                </div>
              )}

              {/* PROMO CODES */}
              {revenueSubTab === 'promos' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl divide-y divide-[var(--border-subtle)]">
                    {promos.length === 0 ? (
                      <p className="p-8 text-center text-sm text-[var(--text-muted)]">No promo codes created yet.</p>
                    ) : (
                      promos.map((pr) => (
                        <div key={pr.id} className="p-4 flex items-center justify-between gap-3">
                          <div>
                            <p className="text-sm font-mono font-bold text-[var(--text-primary)]">
                              {pr.code}{' '}
                              <span className="font-sans font-normal text-xs text-[var(--text-secondary)]">
                                · {pr.discountType === 'percent' ? `${pr.discountValue}% off` : `ZMW ${pr.discountValue} off`}
                              </span>
                            </p>
                            <p className="text-xs text-[var(--text-muted)]">
                              {pr.description || 'No description'} · Used {pr.timesUsed}/{pr.maxUses} · Expires{' '}
                              {new Date(pr.expiresAt).toLocaleDateString()}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleTogglePromo(pr)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                              pr.isActive
                                ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                                : 'bg-[var(--bg-surface-muted)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                            }`}
                          >
                            {pr.isActive ? 'Active' : 'Disabled'}
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  <form
                    onSubmit={handleCreatePromo}
                    className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3.5 self-start"
                  >
                    <div className="flex items-center gap-2">
                      <Tag className="w-4 h-4 text-[var(--accent-text)]" />
                      <h3 className="text-base font-semibold text-[var(--text-primary)]">Create Promo Code</h3>
                    </div>
                    <input
                      type="text"
                      required
                      value={newPromo.code}
                      onChange={(e) => setNewPromo({ ...newPromo, code: e.target.value.toUpperCase() })}
                      placeholder="LUSAKA20"
                      className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs uppercase"
                    />
                    <input
                      type="text"
                      value={newPromo.description}
                      onChange={(e) => setNewPromo({ ...newPromo, description: e.target.value })}
                      placeholder="Launch discount (20% off)"
                      className="w-full h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <select
                        value={newPromo.discountType}
                        onChange={(e) =>
                          setNewPromo({ ...newPromo, discountType: e.target.value as 'percent' | 'fixed_zmw' })
                        }
                        className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs"
                      >
                        <option value="percent">Percent (%)</option>
                        <option value="fixed_zmw">Fixed (ZMW)</option>
                      </select>
                      <input
                        type="number"
                        step="0.01"
                        min="1"
                        required
                        value={newPromo.discountValue}
                        onChange={(e) => setNewPromo({ ...newPromo, discountValue: e.target.value })}
                        placeholder="Value"
                        className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                      />
                      <input
                        type="number"
                        min="1"
                        required
                        value={newPromo.maxUses}
                        onChange={(e) => setNewPromo({ ...newPromo, maxUses: e.target.value })}
                        placeholder="Usage limit"
                        className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                      />
                      <input
                        type="date"
                        required
                        value={newPromo.expiresAt}
                        onChange={(e) => setNewPromo({ ...newPromo, expiresAt: e.target.value })}
                        className="h-10 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full h-10 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold"
                    >
                      Save Promo Code
                    </button>
                  </form>
                </div>
              )}

              {/* WEBHOOK EVENTS & RECONCILIATION LOGS */}
              {revenueSubTab === 'logs' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">Webhook Event Log</h3>
                      <Layers className="w-4 h-4 text-[var(--text-muted)]" />
                    </div>
                    {events.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)] py-6 text-center">No incoming webhooks logged yet.</p>
                    ) : (
                      <div className="divide-y divide-[var(--border-subtle)] max-h-[460px] overflow-y-auto">
                        {events.map((ev) => (
                          <div key={ev.id} className="py-3 space-y-1.5 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-[var(--text-primary)]">
                                {ev.reference || 'no-ref'} · {ev.eventType}
                              </span>
                              <span className={ev.signatureValid ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'}>
                                {ev.signatureValid ? 'HMAC Valid' : 'Invalid Signature'}
                              </span>
                            </div>
                            <p className="font-mono text-[var(--text-muted)]">
                              Result: {ev.processingResult} · {new Date(ev.receivedAt).toLocaleString()}
                            </p>
                            <button
                              type="button"
                              onClick={() => setExpandedEventId(expandedEventId === ev.id ? null : ev.id)}
                              className="text-[var(--accent-text)] underline"
                            >
                              {expandedEventId === ev.id ? 'Hide Raw Payload' : 'Inspect Raw Payload'}
                            </button>
                            {expandedEventId === ev.id && (
                              <pre className="p-2.5 rounded-lg bg-[var(--bg-surface-muted)] text-[11px] font-mono overflow-x-auto text-[var(--text-secondary)]">
                                {ev.rawPayload}
                              </pre>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">Reconciliation Log</h3>
                      <RotateCcw className="w-4 h-4 text-[var(--text-muted)]" />
                    </div>
                    {reconciliations.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)] py-6 text-center">
                        No stuck pending payments have required reconciliation yet.
                      </p>
                    ) : (
                      <div className="divide-y divide-[var(--border-subtle)] max-h-[460px] overflow-y-auto">
                        {reconciliations.map((rec) => (
                          <div key={rec.id} className="py-3 space-y-1 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="font-mono font-semibold text-[var(--text-primary)]">{rec.reference}</span>
                              <span className="font-mono text-[var(--accent-text)]">
                                {rec.previousStatus} → {rec.resolvedStatus}
                              </span>
                            </div>
                            <p className="text-[var(--text-secondary)]">{rec.details}</p>
                            <p className="font-mono text-[var(--text-muted)]">
                              {rec.providerName} · {new Date(rec.checkedAt).toLocaleString()}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
