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
  const { themePreference, resolvedTheme, setThemePreference } = useTheme();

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
              className={`xvii-tactile flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg border text-xs font-medium min-h-[44px] ${
                active
                  ? 'bg-[var(--gold-soft)] border-[var(--gold-border)] text-[var(--gold-text)]'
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

  const resolvedDark = resolvedTheme === 'dark';
  const nextPref: ThemePreference = resolvedDark ? 'light' : 'dark';

  return (
    <>
    {/* Phones: one tap flips Light/Dark so the header never crowds */}
    <button
      type="button"
      onClick={() => setThemePreference(nextPref)}
      title={resolvedDark ? 'Switch to light theme' : 'Switch to dark theme'}
      aria-label={resolvedDark ? 'Switch to light theme' : 'Switch to dark theme'}
      className="xvii-tactile sm:hidden min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-[var(--gold-text)] shrink-0"
    >
      {resolvedDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
    </button>
    <div
      className="hidden sm:inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] shrink-0"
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
            className={`xvii-tactile min-h-[30px] min-w-[30px] sm:px-2 px-1.5 rounded-md flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap ${
              active
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--gold-border)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
            }`}
          >
            <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[var(--gold-text)]' : ''}`} />
            <span className="hidden 2xl:inline">{opt.label}</span>
          </button>
        );
      })}
    </div>
    </>
  );
}
