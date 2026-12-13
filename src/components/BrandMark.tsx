import { useState } from 'react';
import { useBranding } from '../lib/branding';

interface BrandMarkProps {
  compact?: boolean;
}

export function BrandMark({ compact = false }: BrandMarkProps) {
  const { branding } = useBranding();
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="flex items-center gap-2.5 min-w-0">
      {!imgFailed && branding.logoUrl ? (
        <img
          src={branding.logoUrl}
          alt={branding.appShortName}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-8 h-8 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]"
        />
      ) : (
        <div
          aria-hidden="true"
          className="w-8 h-8 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] flex items-center justify-center font-display font-bold text-xs shrink-0"
        >
          XVII
        </div>
      )}
      <span
        className={`font-display font-bold tracking-tight text-[var(--text-primary)] truncate ${
          compact ? 'text-sm' : 'text-sm sm:text-base'
        }`}
        title={branding.appName}
      >
        {branding.appName}
      </span>
    </div>
  );
}
