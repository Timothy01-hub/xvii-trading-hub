import { Printer, X } from 'lucide-react';
import { useBranding } from '../lib/branding';
import type { ReceiptRecord, UserProfile } from '../types/foundation';

interface ReceiptPrintModalProps {
  receipt: ReceiptRecord | null;
  user: UserProfile;
  onClose: () => void;
}

export function ReceiptPrintModal({ receipt, user, onClose }: ReceiptPrintModalProps) {
  const { branding } = useBranding();

  if (!receipt) return null;

  const methodLabel =
    receipt.paymentMethod === 'airtel_money'
      ? 'Airtel Money (Zambia)'
      : receipt.paymentMethod === 'mtn_money'
        ? 'MTN Mobile Money (Zambia)'
        : 'Bank Card';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div
        data-print-receipt="true"
        className="bg-[var(--bg-surface)] text-[var(--text-primary)] w-full sm:max-w-xl rounded-t-2xl sm:rounded-xl border border-[var(--border-subtle)] max-h-[92vh] flex flex-col"
      >
        <div
          data-no-print="true"
          className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-4"
        >
          <div>
            <h2 id="receipt-modal-title" className="text-base font-semibold text-[var(--text-primary)]">
              Official Payment Receipt
            </h2>
            <p className="text-xs font-mono text-[var(--text-muted)]">
              {receipt.receiptNumber} · Issued {new Date(receipt.issuedAt).toLocaleString()}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-[var(--border-subtle)]">
            <div className="space-y-1">
              <p className="font-display text-lg font-bold text-[var(--text-primary)]">{branding.appName}</p>
              <p className="text-xs text-[var(--text-muted)]">
                {branding.appShortName} · Zambia Educational Trading Platform
              </p>
            </div>
            <div className="sm:text-right space-y-0.5 font-mono text-xs">
              <p className="text-[var(--text-muted)]">Receipt No.</p>
              <p className="font-semibold text-[var(--text-primary)]">{receipt.receiptNumber}</p>
              <p className="text-[var(--text-muted)]">{new Date(receipt.issuedAt).toLocaleDateString()}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div className="space-y-1">
              <p className="font-medium text-[var(--text-muted)]">Billed To</p>
              <p className="text-sm font-semibold text-[var(--text-primary)]">{user.fullName}</p>
              <p className="text-[var(--text-secondary)]">{user.googleEmail}</p>
              <p className="font-mono text-[var(--text-secondary)]">{receipt.phoneNumber || user.phoneNumber}</p>
            </div>
            <div className="space-y-1 sm:text-right">
              <p className="font-medium text-[var(--text-muted)]">Payment Details</p>
              <p className="text-sm font-semibold text-[var(--text-primary)]">{methodLabel}</p>
              <p className="text-[var(--text-secondary)] capitalize">Billing: {receipt.billingPeriod}</p>
              <p className="font-mono text-[var(--text-secondary)]">Currency: {receipt.currency}</p>
            </div>
          </div>

          <div className="border-t border-b border-[var(--border-subtle)] py-4 space-y-2.5 text-sm">
            <div className="flex items-center justify-between">
              <span className="font-medium text-[var(--text-primary)]">
                {receipt.planName} ({receipt.billingPeriod})
              </span>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                {receipt.currency} {receipt.subtotalZmw.toFixed(2)}
              </span>
            </div>
            {receipt.discountZmw > 0 && (
              <div className="flex items-center justify-between text-xs text-[var(--accent-text)]">
                <span>Promo Discount</span>
                <span className="font-mono tabular-nums">
                  - {receipt.currency} {receipt.discountZmw.toFixed(2)}
                </span>
              </div>
            )}
            {receipt.taxZmw > 0 && (
              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>Tax</span>
                <span className="font-mono tabular-nums">
                  {receipt.currency} {receipt.taxZmw.toFixed(2)}
                </span>
              </div>
            )}
            {receipt.feeZmw > 0 && (
              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>Platform Fee</span>
                <span className="font-mono tabular-nums">
                  {receipt.currency} {receipt.feeZmw.toFixed(2)}
                </span>
              </div>
            )}
            <div className="pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between font-semibold">
              <span className="text-[var(--text-primary)]">Total Paid</span>
              <span className="text-lg font-mono tabular-nums text-[var(--text-primary)]">
                {receipt.currency} {receipt.totalZmw.toFixed(2)}
              </span>
            </div>
          </div>

          <div className="space-y-1 text-xs text-[var(--text-secondary)]">
            <p>
              Coverage Period:{' '}
              <span className="font-mono text-[var(--text-primary)]">
                {new Date(receipt.periodStart).toLocaleDateString()} —{' '}
                {new Date(receipt.periodEnd).toLocaleDateString()}
              </span>
            </p>
            <p className="text-[var(--text-muted)]">
              Educational digital membership only. Mobile money subscriptions do not auto-renew.
            </p>
          </div>
        </div>

        <div
          data-no-print="true"
          className="px-6 py-4 border-t border-[var(--border-subtle)] flex flex-col-reverse sm:flex-row justify-end gap-2.5"
        >
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] min-h-[44px]"
          >
            <Printer className="w-4 h-4" />
            Print / Save as PDF
          </button>
        </div>
      </div>
    </div>
  );
}
