import { X, AlertTriangle } from 'lucide-react';
import type { LegalDocument } from '../types/foundation';

interface LegalModalProps {
  document: LegalDocument | null;
  onClose: () => void;
}

export function LegalModal({ document, onClose }: LegalModalProps) {
  if (!document) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-modal-title"
    >
      <div className="bg-[var(--bg-surface)] w-full sm:max-w-2xl rounded-t-2xl sm:rounded-xl border border-[var(--border-subtle)] max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)] gap-4">
          <div className="min-w-0">
            <h2 id="legal-modal-title" className="text-base font-semibold text-[var(--text-primary)] truncate">
              {document.title}
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5 font-mono">
              Version {document.version}
              {document.isDraftForLegalReview ? ' · Draft for Legal Review' : ' · Published'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close document"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          <div className="p-4 rounded-lg bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] text-sm leading-relaxed flex items-start gap-3">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <p>{document.riskWarning}</p>
          </div>

          <div className="text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap">{document.content}</div>
        </div>

        <div className="px-6 py-4 border-t border-[var(--border-subtle)] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] transition-colors min-h-[44px]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
