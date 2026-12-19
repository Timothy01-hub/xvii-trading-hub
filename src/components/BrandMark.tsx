import { useState } from 'react';
import { useBranding } from '../lib/branding';

interface BrandMarkProps {
  compact?: boolean;
}

export function BrandMark({ compact = false }: BrandMarkProps) {
  const { branding } = useBranding();
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="flex items-center gap-2.5 min-w-0 group">
      {!imgFailed && branding.logoUrl ? (
        <img
          src={branding.logoUrl}
          alt={branding.appShortName}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-8 h-8 min-w-8 rounded-lg object-cover shrink-0 border border-[var(--gold-border)] bg-[var(--bg-surface-muted)] shadow-xs"
        />
      ) : (
        <div
          aria-hidden="true"
          className="w-8 h-8 min-w-8 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--gold-border)] text-[var(--gold-text)] flex items-center justify-center font-editorial font-bold text-sm tracking-wider shrink-0 shadow-xs"
        >
          XVII
        </div>
      )}
      <div className="min-w-0 flex flex-col">
        <span
          className={`font-editorial font-semibold tracking-wide text-[var(--text-primary)] truncate leading-tight ${
            compact ? 'text-lg max-[430px]:hidden' : 'text-xl'
          }`}
        >
          {compact ? branding.appShortName : branding.appName}
        </span>
        {!compact && (
          <span className="hidden sm:block text-[10px] uppercase tracking-[0.18em] text-[var(--gold-text)] font-medium leading-none mt-0.5 truncate">
            Institutional Desk
          </span>
        )}
      </div>
    </div>
  );
}
