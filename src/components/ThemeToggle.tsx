import { Sun, Moon, Monitor } from 'lucide-react';
import { useTheme } from '../lib/theme';
import type { ThemePreference } from '../types/foundation';

interface ThemeToggleProps {
  variant?: 'compact' | 'full';
}

const OPTIONS: Array<{ value: ThemePreference; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

export function ThemeToggle({ variant = 'compact' }: ThemeToggleProps) {
  const { themePreference, setThemePreference } = useTheme();

  if (variant === 'full') {
    return (
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Theme preference">
        {OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const active = themePreference === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setThemePreference(opt.value)}
              className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg border text-xs font-medium transition-colors min-h-[44px] ${
                active
                  ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{opt.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] shrink-0"
      role="group"
      aria-label="Color theme"
    >
      {OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const active = themePreference === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            title={`${opt.label} theme`}
            aria-label={`${opt.label} theme`}
            aria-pressed={active}
            onClick={() => setThemePreference(opt.value)}
            className={`min-h-[32px] min-w-[32px] sm:px-2.5 px-2 rounded-md flex items-center justify-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              active
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xl:inline">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
