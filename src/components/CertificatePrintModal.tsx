import { Award, Printer, X } from 'lucide-react';
import { useBranding } from '../lib/branding';
import type { CourseCertificateRecord } from '../types/foundation';

interface CertificatePrintModalProps {
  certificate: CourseCertificateRecord | null;
  onClose: () => void;
}

export function CertificatePrintModal({ certificate, onClose }: CertificatePrintModalProps) {
  const { branding } = useBranding();

  if (!certificate) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cert-modal-title"
    >
      <div className="bg-[var(--bg-surface)] w-full max-w-2xl rounded-xl border border-[var(--border-subtle)] overflow-hidden">
        <div
          data-no-print="true"
          className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-4"
        >
          <div className="flex items-center gap-2">
            <Award className="w-5 h-5 text-[var(--accent-text)]" />
            <h2 id="cert-modal-title" className="text-base font-semibold text-[var(--text-primary)]">
              Certificate of Completion
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[40px]"
            >
              <Printer className="w-4 h-4" />
              Download / Print PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close certificate"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-muted)]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div data-print-certificate="true" className="p-8 sm:p-10 bg-[var(--bg-surface)]">
          <div className="border-2 border-[var(--border-strong)] rounded-xl p-6 sm:p-8 text-center space-y-6">
            <div className="space-y-1">
              <p className="text-xs font-mono uppercase tracking-widest text-[var(--accent-text)]">
                {branding.appName}
              </p>
              <h3 className="font-display text-2xl sm:text-3xl font-bold text-[var(--text-primary)]">
                Certificate of Completion
              </h3>
            </div>

            <div className="space-y-2 py-2">
              <p className="text-xs uppercase tracking-wider text-[var(--text-muted)]">This certifies that</p>
              <p className="font-display text-xl sm:text-2xl font-bold text-[var(--text-primary)]">
                {certificate.memberName}
              </p>
              <p className="text-sm text-[var(--text-secondary)]">
                has successfully completed all lessons and required assessments for
              </p>
              <p className="font-display text-lg font-semibold text-[var(--accent-text)] pt-1">
                {certificate.courseTitle}
              </p>
            </div>

            <div className="pt-4 border-t border-[var(--border-subtle)] grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-[var(--text-muted)]">
              <div>
                <p className="uppercase tracking-wider">Date Issued</p>
                <p className="font-mono font-semibold text-[var(--text-primary)] mt-1">
                  {new Date(certificate.issuedAt).toLocaleDateString()}
                </p>
              </div>
              <div>
                <p className="uppercase tracking-wider">Certificate ID</p>
                <p className="font-mono font-semibold text-[var(--text-primary)] mt-1">
                  {certificate.certificateNumber}
                </p>
              </div>
            </div>

            <p className="text-[11px] text-[var(--text-muted)]">
              Educational trading curriculum completion record · Not financial advice.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
