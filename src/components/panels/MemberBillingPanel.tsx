import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  RefreshCw,
  RotateCcw,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { apiFetch, clientValidators, createIdempotencyKey, openPaymentStatusStream } from '../../lib/api';
import { ReceiptPrintModal } from '../ReceiptPrintModal';
import type {
  CheckoutPreview,
  PaymentMethodType,
  PaymentRecord,
  PaymentSettings,
  PlanRecord,
  ReceiptRecord,
  RefundRecord,
  RenewalNotificationRecord,
  UserProfile,
} from '../../types/foundation';

interface MemberBillingPanelProps {
  user: UserProfile;
  section: 'pricing' | 'history';
  onUserUpdated: (u: UserProfile) => void;
  onOpenLegal: (type: 'terms' | 'privacy' | 'refund') => void;
}

export function MemberBillingPanel({ user, section, onUserUpdated, onOpenLegal }: MemberBillingPanelProps) {
  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [settings, setSettings] = useState<PaymentSettings | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [receipts, setReceipts] = useState<ReceiptRecord[]>([]);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [notifications, setNotifications] = useState<RenewalNotificationRecord[]>([]);

  const [selectedPlan, setSelectedPlan] = useState<PlanRecord | null>(null);
  const [method, setMethod] = useState<PaymentMethodType>('airtel_money');
  const [phoneInput, setPhoneInput] = useState(user.phoneNumber || '');
  const [promoInput, setPromoInput] = useState('');
  const [preview, setPreview] = useState<CheckoutPreview | null>(null);
  const [acceptedPolicy, setAcceptedPolicy] = useState(false);

  const [activePayment, setActivePayment] = useState<PaymentRecord | null>(null);
  const [activeReceipt, setActiveReceipt] = useState<ReceiptRecord | null>(null);
  const [countdownSec, setCountdownSec] = useState(300);

  const [viewingReceipt, setViewingReceipt] = useState<ReceiptRecord | null>(null);
  const [refundPaymentId, setRefundPaymentId] = useState<string | null>(null);
  const [refundReason, setRefundReason] = useState('');

  const [enforced, setEnforced] = useState<boolean>(user.subscriptionsEnforced !== false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [plansRes, settingsRes, myRes, statusRes] = await Promise.all([
        apiFetch<{ plans: PlanRecord[] }>('/api/plans'),
        apiFetch<{ settings: PaymentSettings }>('/api/payments/settings'),
        apiFetch<{
          payments: PaymentRecord[];
          receipts: ReceiptRecord[];
          refunds: RefundRecord[];
          notifications: RenewalNotificationRecord[];
        }>('/api/payments/my'),
        apiFetch<{ enforced: boolean }>('/api/app/subscription-status'),
      ]);
      setPlans(plansRes.plans);
      setSettings(settingsRes.settings);
      setPayments(myRes.payments);
      setReceipts(myRes.receipts);
      setRefunds(myRes.refunds);
      setNotifications(myRes.notifications);
      setEnforced(statusRes.enforced);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load plans and payment history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Fetch server checkout preview whenever selectedPlan or promo changes
  const refreshPreview = useCallback(async (planId: string, promoCode: string) => {
    try {
      const res = await apiFetch<CheckoutPreview>('/api/payments/preview', {
        method: 'POST',
        body: { planId, promoCode },
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to compute plan pricing.');
    }
  }, []);

  const handleSelectPlan = async (plan: PlanRecord) => {
    if (!enforced) return;
    setError(null);
    setMessage(null);
    setActivePayment(null);
    setActiveReceipt(null);
    setSelectedPlan(plan);
    setAcceptedPolicy(false);
    // Auto-select Airtel or MTN matching user's phone prefix if possible
    const cleanPhone = (user.phoneNumber || '').replace(/[\s\-()]/g, '');
    if (cleanPhone.includes('96') || cleanPhone.includes('76')) setMethod('mtn_money');
    else setMethod('airtel_money');
    await refreshPreview(plan.id, promoInput);
  };

  // Live SSE + countdown + fallback polling while waiting on pending payment
  useEffect(() => {
    if (!activePayment || activePayment.status !== 'pending') return;

    const timer = setInterval(() => {
      const left = Math.max(0, Math.floor((new Date(activePayment.expiresAt).getTime() - Date.now()) / 1000));
      setCountdownSec(left);
    }, 1000);

    const refreshStatus = async () => {
      try {
        const res = await apiFetch<{ payment: PaymentRecord; receipt: ReceiptRecord | null; user?: UserProfile }>(
          `/api/payments/${activePayment.id}/status`
        );
        setActivePayment((prev) => (prev ? { ...prev, ...res.payment } : res.payment));
        if (res.receipt) setActiveReceipt(res.receipt);
        if (res.user) onUserUpdated(res.user);
        if (res.payment.status !== 'pending') {
          await loadData();
        }
      } catch {
        // silent poll retry
      }
    };

    const closeStream = openPaymentStatusStream(activePayment.id, () => {
      refreshStatus();
    });

    const fallbackPoll = setInterval(refreshStatus, 4000);

    return () => {
      clearInterval(timer);
      clearInterval(fallbackPoll);
      closeStream();
    };
  }, [activePayment?.id, activePayment?.status, activePayment?.expiresAt, loadData, onUserUpdated]);

  const handleInitiatePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPlan) return;
    setError(null);
    setMessage(null);

    if (method === 'bank_card') {
      setError('Bank card payments are coming soon. Please choose Airtel Money or MTN Mobile Money.');
      return;
    }

    const phoneErr = clientValidators.validateMobileMoney(phoneInput, method);
    if (phoneErr) {
      setError(phoneErr);
      return;
    }

    if (!acceptedPolicy) {
      setError('Please read and accept the Refund and Cancellation Policy to continue.');
      return;
    }

    setBusy(true);
    try {
      const res = await apiFetch<{ payment: PaymentRecord }>('/api/payments/initiate', {
        method: 'POST',
        idempotencyKey: createIdempotencyKey(),
        body: {
          planId: selectedPlan.id,
          method,
          phoneNumber: phoneInput.trim(),
          promoCode: promoInput.trim(),
          acceptedRefundPolicy: true,
        },
      });
      setActivePayment(res.payment);
      setCountdownSec(Math.max(60, Math.floor((new Date(res.payment.expiresAt).getTime() - Date.now()) / 1000)));
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start mobile money checkout.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelPayment = async () => {
    if (!activePayment) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/payments/${activePayment.id}/cancel`, { method: 'POST' });
      setActivePayment({ ...activePayment, status: 'cancelled', failureReason: 'Cancelled by member.' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel payment.');
    } finally {
      setBusy(false);
    }
  };

  const handleMockSimulate = async (outcome: 'approve' | 'fail' | 'leave_pending_success') => {
    if (!activePayment) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ message?: string }>('/api/payments/mock-simulate', {
        method: 'POST',
        body: { paymentId: activePayment.id, outcome },
      });
      if (res.message) setMessage(res.message);
      const statusRes = await apiFetch<{ payment: PaymentRecord; receipt: ReceiptRecord | null; user?: UserProfile }>(
        `/api/payments/${activePayment.id}/status`
      );
      setActivePayment((prev) => (prev ? { ...prev, ...statusRes.payment } : statusRes.payment));
      if (statusRes.receipt) setActiveReceipt(statusRes.receipt);
      if (statusRes.user) onUserUpdated(statusRes.user);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sandbox simulation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDismissReminder = async (id: string) => {
    try {
      await apiFetch(`/api/payments/my/notifications/${id}/dismiss`, { method: 'POST' });
      setNotifications((prev) => prev.filter((n) => n.id !== id));
    } catch {
      // ignore
    }
  };

  const handleSubmitRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundPaymentId) return;
    setError(null);
    setMessage(null);
    if (refundReason.trim().length < 10) {
      setError('Please describe your refund reason (at least 10 characters).');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/refunds', {
        method: 'POST',
        body: { paymentId: refundPaymentId, reason: refundReason.trim() },
      });
      setRefundPaymentId(null);
      setRefundReason('');
      setMessage('Your refund request has been submitted for Admin review.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit refund request.');
    } finally {
      setBusy(false);
    }
  };

  const formatCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const sub = user.subscription;

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm">
          {message}
        </div>
      )}

      {!enforced && (
        <div className="p-3.5 rounded-xl bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-sm text-[var(--text-secondary)]">
          All features are currently open to everyone.
        </div>
      )}

      {/* Renewal Notification Records */}
      {enforced && notifications.length > 0 && (
        <div className="space-y-2">
          {notifications.map((n) => (
            <div
              key={n.id}
              className="bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3">
                <Bell className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold">{n.title}</p>
                  <p className="text-xs mt-0.5">{n.message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleDismissReminder(n.id)}
                className="text-xs font-medium underline self-start sm:self-center shrink-0 min-h-[36px] px-2"
              >
                Dismiss
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Current Subscription / Free Trial Summary */}
      <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <CalendarClock className="w-4 h-4 text-[var(--accent-text)]" />
            <span>Current Membership Plan</span>
            <span aria-hidden="true">·</span>
            <span className="capitalize font-medium text-[var(--text-primary)]">
              {sub ? sub.status : user.membership?.status || 'trialing'}
            </span>
          </div>
          <h3 className="text-lg font-bold text-[var(--text-primary)]">
            {sub ? sub.planName : user.membership?.tierName || 'Free Trial (30 Days)'}
          </h3>
          <p className="text-xs text-[var(--text-secondary)] font-mono tabular-nums">
            {sub
              ? `Valid until ${new Date(sub.endDate).toLocaleDateString()} (${sub.daysRemaining} days remaining)${
                  sub.status === 'grace' ? ` · Grace period ends ${new Date(sub.graceEndDate || sub.endDate).toLocaleDateString()}` : ''
                }`
              : `Trial ends ${
                  user.membership ? new Date(user.membership.trialEndAt).toLocaleDateString() : '—'
                } (${user.membership?.daysRemaining ?? 30} days remaining)`}
          </p>
        </div>
        <div className="text-xs text-[var(--text-muted)]">
          Mobile money plans never auto-renew. Renewing early adds onto your remaining days.
        </div>
      </section>

      {section === 'pricing' && (
        <div className="space-y-6">
          {/* Waiting / Live Outcome View */}
          {activePayment && (
            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5">
              {activePayment.status === 'pending' && (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className="w-11 h-11 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
                        <Smartphone className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                          Check your phone and approve the payment
                        </h3>
                        <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                          Approve the ZMW {activePayment.totalAmountZmw.toFixed(2)} prompt sent to{' '}
                          <span className="font-mono font-semibold text-[var(--text-primary)]">
                            {activePayment.phoneNumber}
                          </span>
                          . Never share your mobile money PIN with anyone.
                        </p>
                      </div>
                    </div>
                    <div className="text-left sm:text-right shrink-0">
                      <p className="text-xs text-[var(--text-muted)]">Prompt expires in</p>
                      <p className="text-2xl font-mono font-bold tabular-nums text-[var(--text-primary)]">
                        {formatCountdown(countdownSec)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[var(--border-subtle)] text-xs text-[var(--text-muted)] font-mono">
                    <span>
                      Ref: {activePayment.reference} · {activePayment.planName} · {activePayment.providerName}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleCancelPayment}
                      className="px-4 py-2 rounded-lg border border-[var(--danger-border)] text-[var(--danger-text)] font-sans font-medium hover:bg-[var(--danger-bg)] min-h-[40px]"
                    >
                      Cancel Payment
                    </button>
                  </div>

                  {activePayment.isMockSandbox && (
                    <div className="p-4 rounded-xl bg-[var(--bg-surface-muted)] border border-[var(--border-strong)] space-y-3">
                      <div>
                        <p className="text-xs font-semibold text-[var(--text-primary)]">
                          Sandbox Mobile Money Handset Simulator
                        </p>
                        <p className="text-xs text-[var(--text-muted)] mt-0.5">
                          Simulates the mobile money provider sending an HMAC-signed webhook to verify activation, failure, or dropped-webhook reconciliation.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleMockSimulate('approve')}
                          className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)] min-h-[44px]"
                        >
                          Approve on Phone (Signed Webhook)
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleMockSimulate('fail')}
                          className="px-4 py-2.5 rounded-lg border border-[var(--danger-border)] text-[var(--danger-text)] text-xs font-medium hover:bg-[var(--danger-bg)] min-h-[44px]"
                        >
                          Simulate Decline / Failed
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleMockSimulate('leave_pending_success')}
                          className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-medium hover:bg-[var(--bg-surface)] min-h-[44px]"
                        >
                          Simulate Missed Webhook (For Reconciliation)
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {activePayment.status === 'succeeded' && (
                <div className="space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="w-11 h-11 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
                      <CheckCircle2 className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                        Payment Confirmed & Membership Active
                      </h3>
                      <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                        {activePayment.planName} is active through{' '}
                        <span className="font-mono font-semibold text-[var(--text-primary)]">
                          {new Date(activeReceipt?.periodEnd || activePayment.projectedEndDate).toLocaleDateString()}
                        </span>
                        . Reference: <span className="font-mono">{activePayment.reference}</span>
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {activeReceipt && (
                      <button
                        type="button"
                        onClick={() => setViewingReceipt(activeReceipt)}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] min-h-[44px]"
                      >
                        <FileText className="w-4 h-4" />
                        View & Print PDF Receipt
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActivePayment(null);
                        setSelectedPlan(null);
                      }}
                      className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
                    >
                      Back to Plans
                    </button>
                  </div>
                </div>
              )}

              {(activePayment.status === 'failed' ||
                activePayment.status === 'cancelled' ||
                activePayment.status === 'expired') && (
                <div className="space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="w-11 h-11 rounded-lg bg-[var(--danger-bg)] text-[var(--danger-text)] flex items-center justify-center shrink-0">
                      <XCircle className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)] capitalize">
                        Payment {activePayment.status}
                      </h3>
                      <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                        {activePayment.failureReason || 'The mobile money payment was not completed.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => setActivePayment(null)}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] min-h-[44px]"
                    >
                      <RotateCcw className="w-4 h-4" />
                      Try Again
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Plan Selection Grid */}
          {!activePayment && (
            <>
              <div>
                <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Membership Plans</h2>
                <p className="text-sm text-[var(--text-secondary)] mt-1">
                  Pay securely in Zambian Kwacha (ZMW) via Airtel Money or MTN Mobile Money. Early renewals add onto your remaining days.
                </p>
              </div>

              {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="h-64 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl animate-pulse" />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {plans.map((p) => {
                    const isSelected = selectedPlan?.id === p.id;
                    const isTrial = p.billingPeriod === 'trial';
                    return (
                      <div
                        key={p.id}
                        className={`bg-[var(--bg-surface)] border rounded-xl p-6 flex flex-col justify-between space-y-5 transition-colors ${
                          isSelected ? 'border-[var(--accent-primary)]' : 'border-[var(--border-subtle)]'
                        }`}
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                            <span className="font-mono uppercase">{p.billingPeriod}</span>
                            {isTrial && <span>One-time per NRC</span>}
                          </div>
                          <div>
                            <h3 className="text-lg font-bold text-[var(--text-primary)]">{p.name}</h3>
                            <p className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)] mt-1.5">
                              {p.currency} {p.price.toFixed(2)}
                              {!isTrial && (
                                <span className="text-xs font-sans font-normal text-[var(--text-muted)]">
                                  {' '}
                                  / {p.billingPeriod}
                                </span>
                              )}
                            </p>
                          </div>
                          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{p.description}</p>

                          <div className="pt-3 border-t border-[var(--border-subtle)] space-y-1.5 text-xs">
                            {Object.entries(p.featureFlags).map(([flag, val]) => (
                              <div key={flag} className="flex items-center justify-between text-[var(--text-muted)]">
                                <span className="font-mono">{flag}</span>
                                <span className="font-mono font-medium text-[var(--text-primary)]">{String(val)}</span>
                              </div>
                            ))}
                          </div>
                        </div>

                        {isTrial ? (
                          <div className="pt-2 text-xs text-[var(--text-muted)] font-medium">
                            Automatically granted once on KYC verification
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={!enforced}
                            onClick={() => handleSelectPlan(p)}
                            className={`w-full py-2.5 px-4 rounded-lg text-sm font-medium min-h-[44px] transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                              isSelected && enforced
                                ? 'bg-[var(--accent-primary)] text-[var(--text-on-accent)]'
                                : 'border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]'
                            }`}
                          >
                            {!enforced ? 'Payments Paused' : isSelected ? 'Selected for Checkout' : `Choose ${p.name}`}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Checkout Form */}
              {enforced && selectedPlan && preview && (
                <form
                  onSubmit={handleInitiatePayment}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-6"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-[var(--border-subtle)]">
                    <div>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                        Checkout · {selectedPlan.name}
                      </h3>
                      <p className="text-xs text-[var(--text-muted)]">
                        Verify your payment method, mobile money number, and billing summary before confirming.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPlan(null);
                        setPreview(null);
                      }}
                      className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] underline self-start"
                    >
                      Change Plan
                    </button>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    <div className="lg:col-span-7 space-y-5">
                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">
                          Payment Method (Zambia)
                        </label>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <button
                            type="button"
                            onClick={() => setMethod('airtel_money')}
                            className={`p-3.5 rounded-xl border text-left transition-colors min-h-[56px] ${
                              method === 'airtel_money'
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
                            }`}
                          >
                            <p className="text-sm font-semibold text-[var(--text-primary)]">Airtel Money</p>
                            <p className="text-xs text-[var(--text-muted)]">097 / 077 / 057</p>
                          </button>

                          <button
                            type="button"
                            onClick={() => setMethod('mtn_money')}
                            className={`p-3.5 rounded-xl border text-left transition-colors min-h-[56px] ${
                              method === 'mtn_money'
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
                            }`}
                          >
                            <p className="text-sm font-semibold text-[var(--text-primary)]">MTN Money</p>
                            <p className="text-xs text-[var(--text-muted)]">096 / 076 / 056</p>
                          </button>

                          <button
                            type="button"
                            disabled={!settings?.bankCardEnabled}
                            onClick={() => settings?.bankCardEnabled && setMethod('bank_card')}
                            className={`p-3.5 rounded-xl border text-left min-h-[56px] ${
                              settings?.bankCardEnabled
                                ? method === 'bank_card'
                                  ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]'
                                  : 'border-[var(--border-strong)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] opacity-60 cursor-not-allowed'
                            }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <CreditCard className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                              <p className="text-sm font-semibold text-[var(--text-primary)]">Bank Card</p>
                            </div>
                            <p className="text-xs text-[var(--text-muted)]">
                              {settings?.bankCardEnabled ? 'Visa / Mastercard' : 'Coming Soon'}
                            </p>
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                          Mobile Money Number
                        </label>
                        <input
                          type="tel"
                          required
                          value={phoneInput}
                          onChange={(e) => setPhoneInput(e.target.value)}
                          placeholder="+260 97 123 4567"
                          className="w-full h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-sm"
                        />
                        <p className="text-xs text-[var(--text-muted)] mt-1">
                          Prefilled from your verified profile. We send a USSD approval prompt directly to this number.
                        </p>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                          Promo / Discount Code (Optional)
                        </label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={promoInput}
                            onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                            placeholder="PROMO20"
                            className="flex-1 h-11 px-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono text-sm uppercase"
                          />
                          <button
                            type="button"
                            onClick={() => refreshPreview(selectedPlan.id, promoInput)}
                            className="px-4 h-11 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs font-medium text-[var(--text-primary)] hover:opacity-90"
                          >
                            Apply
                          </button>
                        </div>
                        {preview.promoError && (
                          <p className="text-xs text-[var(--danger-text)] mt-1">{preview.promoError}</p>
                        )}
                        {preview.promoApplied && (
                          <p className="text-xs text-[var(--accent-text)] mt-1">
                            Applied {preview.promoApplied.code}: {preview.promoApplied.description}
                          </p>
                        )}
                      </div>

                      <label className="flex items-start gap-3 text-xs text-[var(--text-secondary)] cursor-pointer select-none pt-1">
                        <input
                          type="checkbox"
                          checked={acceptedPolicy}
                          onChange={(e) => setAcceptedPolicy(e.target.checked)}
                          className="mt-0.5 w-4 h-4 accent-[var(--accent-primary)]"
                        />
                        <span>
                          I confirm the ZMW total and expiry date and accept the{' '}
                          <button
                            type="button"
                            onClick={() => onOpenLegal('refund')}
                            className="text-[var(--accent-text)] font-medium underline"
                          >
                            Refund and Cancellation Policy (v{preview.refundPolicyVersion})
                          </button>
                          .
                        </span>
                      </label>
                    </div>

                    {/* Transparent ZMW Summary */}
                    <div className="lg:col-span-5 bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] rounded-xl p-5 flex flex-col justify-between space-y-5">
                      <div className="space-y-3">
                        <h4 className="text-sm font-semibold text-[var(--text-primary)]">Payment Summary</h4>
                        <div className="space-y-2 text-xs">
                          <div className="flex justify-between text-[var(--text-secondary)]">
                            <span>
                              {preview.planName} ({preview.billingPeriod})
                            </span>
                            <span className="font-mono tabular-nums text-[var(--text-primary)]">
                              {preview.currency} {preview.baseAmountZmw.toFixed(2)}
                            </span>
                          </div>
                          {preview.discountAmountZmw > 0 && (
                            <div className="flex justify-between text-[var(--accent-text)]">
                              <span>Discount</span>
                              <span className="font-mono tabular-nums">
                                - {preview.currency} {preview.discountAmountZmw.toFixed(2)}
                              </span>
                            </div>
                          )}
                          {preview.taxAmountZmw > 0 && (
                            <div className="flex justify-between text-[var(--text-secondary)]">
                              <span>Tax ({preview.taxRatePercent}%)</span>
                              <span className="font-mono tabular-nums">
                                {preview.currency} {preview.taxAmountZmw.toFixed(2)}
                              </span>
                            </div>
                          )}
                          {preview.feeAmountZmw > 0 && (
                            <div className="flex justify-between text-[var(--text-secondary)]">
                              <span>Platform Fee</span>
                              <span className="font-mono tabular-nums">
                                {preview.currency} {preview.feeAmountZmw.toFixed(2)}
                              </span>
                            </div>
                          )}
                        </div>

                        <div className="pt-3 border-t border-[var(--border-strong)] flex items-baseline justify-between">
                          <span className="text-sm font-semibold text-[var(--text-primary)]">Total Payable</span>
                          <span className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
                            {preview.currency} {preview.totalAmountZmw.toFixed(2)}
                          </span>
                        </div>

                        <div className="pt-2 text-xs text-[var(--text-secondary)] space-y-1">
                          <p>
                            Billing Period:{' '}
                            <span className="font-medium capitalize text-[var(--text-primary)]">
                              {preview.billingPeriod}
                            </span>
                          </p>
                          <p>
                            New Expiry Date:{' '}
                            <span className="font-mono font-medium text-[var(--text-primary)]">
                              {new Date(preview.projectedEndDate).toLocaleDateString()}
                            </span>
                          </p>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full py-3 px-4 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] min-h-[48px] transition-colors"
                      >
                        {busy
                          ? 'Sending Phone Prompt...'
                          : `Confirm & Pay ${preview.currency} ${preview.totalAmountZmw.toFixed(2)}`}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      )}

      {section === 'history' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
                Payment History & Receipts
              </h2>
              <p className="text-sm text-[var(--text-secondary)] mt-1">
                Inspect every mobile money transaction, print official PDF receipts, or submit a refund request.
              </p>
            </div>
            <button
              type="button"
              onClick={loadData}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] self-start min-h-[40px]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>

          {payments.length === 0 ? (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-8 text-center text-sm text-[var(--text-muted)]">
              You have not initiated any ZMW payments yet. Open Pricing to view Standard and Premium plans.
            </div>
          ) : (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] bg-[var(--bg-surface-muted)]">
                    <tr>
                      <th className="py-3 px-4 font-medium">Reference</th>
                      <th className="py-3 px-4 font-medium">Plan</th>
                      <th className="py-3 px-4 font-medium">Method</th>
                      <th className="py-3 px-4 font-medium text-right">Amount</th>
                      <th className="py-3 px-4 font-medium">Status</th>
                      <th className="py-3 px-4 font-medium">Date</th>
                      <th className="py-3 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {payments.map((p) => {
                      const receipt = receipts.find((r) => r.paymentId === p.id);
                      const existingRefund = refunds.find((rf) => rf.paymentId === p.id);
                      return (
                        <tr key={p.id} className="hover:bg-[var(--bg-surface-muted)]">
                          <td className="py-3 px-4 font-mono text-[var(--text-primary)]">{p.reference}</td>
                          <td className="py-3 px-4 text-[var(--text-primary)]">{p.planName}</td>
                          <td className="py-3 px-4 text-[var(--text-secondary)]">
                            {p.method === 'airtel_money' ? 'Airtel Money' : p.method === 'mtn_money' ? 'MTN Money' : 'Card'}{' '}
                            · <span className="font-mono">{p.phoneNumber}</span>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-right text-[var(--text-primary)]">
                            {p.currency} {p.totalAmountZmw.toFixed(2)}
                          </td>
                          <td className="py-3 px-4 capitalize font-medium text-[var(--text-primary)]">{p.status}</td>
                          <td className="py-3 px-4 font-mono text-[var(--text-muted)]">
                            {new Date(p.createdAt).toLocaleDateString()}
                          </td>
                          <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
                            {receipt && (
                              <button
                                type="button"
                                onClick={() => setViewingReceipt(receipt)}
                                className="text-[var(--accent-text)] font-medium hover:underline"
                              >
                                Receipt (PDF)
                              </button>
                            )}
                            {p.status === 'succeeded' && !existingRefund && (
                              <button
                                type="button"
                                onClick={() => setRefundPaymentId(p.id)}
                                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline"
                              >
                                Request Refund
                              </button>
                            )}
                            {existingRefund && (
                              <span className="font-mono text-[var(--text-muted)]">
                                Refund: {existingRefund.status}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Tap Cards */}
              <div className="md:hidden divide-y divide-[var(--border-subtle)]">
                {payments.map((p) => {
                  const receipt = receipts.find((r) => r.paymentId === p.id);
                  const existingRefund = refunds.find((rf) => rf.paymentId === p.id);
                  return (
                    <div key={p.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-[var(--text-primary)]">{p.planName}</p>
                          <p className="text-xs font-mono text-[var(--text-muted)]">
                            {p.reference} · {new Date(p.createdAt).toLocaleDateString()}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm font-bold font-mono tabular-nums text-[var(--text-primary)]">
                            {p.currency} {p.totalAmountZmw.toFixed(2)}
                          </p>
                          <p className="text-xs capitalize font-medium text-[var(--text-secondary)]">{p.status}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {receipt && (
                          <button
                            type="button"
                            onClick={() => setViewingReceipt(receipt)}
                            className="px-3 py-2 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-medium min-h-[40px]"
                          >
                            View Receipt (PDF)
                          </button>
                        )}
                        {p.status === 'succeeded' && !existingRefund && (
                          <button
                            type="button"
                            onClick={() => setRefundPaymentId(p.id)}
                            className="px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] min-h-[40px]"
                          >
                            Request Refund
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Inline Refund Request Drawer */}
          {refundPaymentId && (
            <form
              onSubmit={handleSubmitRefund}
              className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4 max-w-xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Submit Refund Request</h3>
                <button
                  type="button"
                  onClick={() => onOpenLegal('refund')}
                  className="text-xs text-[var(--accent-text)] underline"
                >
                  View Refund Policy
                </button>
              </div>
              <textarea
                rows={3}
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Explain your refund request (e.g. duplicate mobile money debit)..."
                className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm"
              />
              <div className="flex gap-2.5">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium min-h-[44px]"
                >
                  {busy ? 'Submitting...' : 'Submit Request'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRefundPaymentId(null);
                    setRefundReason('');
                  }}
                  className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] min-h-[44px]"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Refund Requests Status */}
          {refunds.length > 0 && (
            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[var(--text-muted)]" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">Your Refund Requests</h3>
              </div>
              <div className="divide-y divide-[var(--border-subtle)] text-xs">
                {refunds.map((rf) => (
                  <div key={rf.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <div>
                      <p className="font-mono text-[var(--text-primary)]">
                        {rf.paymentReference} · {rf.currency} {rf.amountZmw.toFixed(2)}
                      </p>
                      <p className="text-[var(--text-secondary)]">{rf.reason}</p>
                      {rf.adminNotes && <p className="text-[var(--text-muted)]">Admin note: {rf.adminNotes}</p>}
                    </div>
                    <span className="font-mono font-medium capitalize text-[var(--text-primary)]">{rf.status}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <ReceiptPrintModal receipt={viewingReceipt} user={user} onClose={() => setViewingReceipt(null)} />
    </div>
  );
}
