import React from 'react';
import { AlertTriangle, BookOpen, BookmarkCheck, Lightbulb } from 'lucide-react';
import type { CalloutVariant } from '../types/foundation';

export interface CalloutBlockProps {
  variant?: CalloutVariant;
  title?: string;
  body?: string;
  className?: string;
}

interface VariantMeta {
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  containerClass: string;
  badgeClass: string;
  iconClass: string;
}

const VARIANT_META: Record<CalloutVariant, VariantMeta> = {
  tip: {
    label: 'Tip',
    Icon: Lightbulb,
    containerClass: 'bg-[var(--accent-soft)] border-[var(--accent-border)] border-l-4',
    badgeClass: 'text-[var(--accent-text)]',
    iconClass: 'text-[var(--accent-text)]',
  },
  warning: {
    label: 'Warning',
    Icon: AlertTriangle,
    containerClass: 'bg-[var(--warning-bg)] border-[var(--warning-border)] border-l-4',
    badgeClass: 'text-[var(--warning-text)]',
    iconClass: 'text-[var(--warning-text)]',
  },
  story: {
    label: 'Story',
    Icon: BookOpen,
    containerClass: 'bg-[var(--bg-surface-muted)] border-[var(--chart-2)] border-l-4',
    badgeClass: 'text-[var(--chart-2)]',
    iconClass: 'text-[var(--chart-2)]',
  },
  remember: {
    label: 'Remember',
    Icon: BookmarkCheck,
    containerClass: 'bg-[var(--bg-surface-muted)] border-[var(--chart-3)] border-l-4',
    badgeClass: 'text-[var(--chart-3)]',
    iconClass: 'text-[var(--chart-3)]',
  },
};

export function CalloutBlock({ variant = 'tip', title, body, className = '' }: CalloutBlockProps) {
  const safeVariant: CalloutVariant =
    variant === 'tip' || variant === 'warning' || variant === 'story' || variant === 'remember'
      ? variant
      : 'tip';
  const meta = VARIANT_META[safeVariant];
  const Icon = meta.Icon;

  const paragraphs = (body || '')
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <aside
      aria-label={`${meta.label}${title ? `: ${title}` : ''}`}
      className={`rounded-xl border p-5 space-y-2.5 ${meta.containerClass} ${className}`.trim()}
    >
      <div className="flex items-center gap-2">
        <Icon className={`w-4 h-4 shrink-0 ${meta.iconClass}`} aria-hidden="true" />
        <span className={`text-xs font-mono font-semibold uppercase tracking-wider ${meta.badgeClass}`}>
          {meta.label}
        </span>
      </div>

      {title && (
        <h3 className="font-display text-base font-bold text-[var(--text-primary)] leading-snug">
          {title}
        </h3>
      )}

      {paragraphs.length > 0 && (
        <div className="space-y-2 text-sm text-[var(--text-secondary)] leading-relaxed">
          {paragraphs.map((para, pIdx) => {
            const lines = para.split(/\r?\n/);
            return (
              <p key={pIdx}>
                {lines.map((line, lIdx) => (
                  <React.Fragment key={lIdx}>
                    {line}
                    {lIdx < lines.length - 1 && <br />}
                  </React.Fragment>
                ))}
              </p>
            );
          })}
        </div>
      )}
    </aside>
  );
}
