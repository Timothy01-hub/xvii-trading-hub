import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Clock, Globe2, Sparkles, ChevronDown } from 'lucide-react';

interface SessionWindow {
  id: 'tokyo' | 'london' | 'newyork';
  name: string;
  short: string;
  openUtc: number;
  closeUtc: number;
  catLabel: string;
  pairs: string;
}

const SESSIONS: SessionWindow[] = [
  { id: 'tokyo', name: 'Tokyo', short: 'TYO', openUtc: 0, closeUtc: 9, catLabel: '02:00 – 11:00 CAT', pairs: 'USD/JPY · AUD/JPY · Gold' },
  { id: 'london', name: 'London', short: 'LDN', openUtc: 7, closeUtc: 16, catLabel: '09:00 – 18:00 CAT', pairs: 'EUR/USD · GBP/USD · XAU/USD' },
  { id: 'newyork', name: 'New York', short: 'NY', openUtc: 12, closeUtc: 21, catLabel: '14:00 – 23:00 CAT', pairs: 'USD Majors · US30 · NAS100' },
];

function computeSessionState(now: Date) {
  const utcDay = now.getUTCDay(); // 0 = Sun, 5 = Fri, 6 = Sat
  const utcHour = now.getUTCHours() + now.getUTCMinutes() / 60;

  // FX market closed Friday 21:00 UTC through Sunday 21:00 UTC
  const isWeekendClosed =
    utcDay === 6 ||
    (utcDay === 5 && utcHour >= 21) ||
    (utcDay === 0 && utcHour < 21);

  const active = isWeekendClosed
    ? []
    : SESSIONS.filter((s) => utcHour >= s.openUtc && utcHour < s.closeUtc);

  const isLondonNyOverlap =
    !isWeekendClosed && utcHour >= 12 && utcHour < 16;

  // Format Lusaka CAT (UTC+2)
  const catTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lusaka',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);

  const catShort = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lusaka',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);

  return {
    isWeekendClosed,
    active,
    isLondonNyOverlap,
    catTime,
    catShort,
  };
}

export function MarketSessionClock({ compact = false }: { compact?: boolean }) {
  const [now, setNow] = useState(() => new Date());
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; width: number } | null>(null);

  // Keep the popover fully inside the viewport (it is anchored to a pill that is not at the screen edge on mobile).
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = containerRef.current?.getBoundingClientRect();
      if (!anchor) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(320, vw - 24);
      const left = Math.max(12, Math.min(anchor.right - width, vw - width - 12));
      const popH = popoverRef.current?.offsetHeight ?? 0;
      let top = anchor.bottom + 8;
      if (popH && top + popH > vh - 12 && anchor.top - 8 - popH > 12) top = anchor.top - 8 - popH;
      setPopoverPos({ top, left, width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const { isWeekendClosed, active, isLondonNyOverlap, catTime, catShort } = computeSessionState(now);

  const pillLabel = isWeekendClosed
    ? 'FX Closed'
    : isLondonNyOverlap
    ? 'LDN–NY Overlap'
    : active.length > 0
    ? active.map((s) => s.short).join(' · ')
    : 'Rollover';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Global FX market sessions and Lusaka CAT clock"
        className={`xvii-tactile inline-flex items-center gap-2 rounded-full border text-xs transition-colors whitespace-nowrap ${
          compact ? 'px-2.5 py-1.5' : 'px-3 py-1.5'
        } ${
          isLondonNyOverlap
            ? 'bg-[var(--gold-soft)] border-[var(--gold-border)] text-[var(--gold-text)]'
            : active.length > 0
            ? 'bg-[var(--bg-surface-muted)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--gold-border)]'
            : 'bg-[var(--bg-surface-muted)] border-[var(--border-subtle)] text-[var(--text-muted)]'
        }`}
      >
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            isLondonNyOverlap
              ? 'bg-[var(--gold-primary)] xvii-gold-dot'
              : active.length > 0
              ? 'bg-emerald-500 xvii-live-dot'
              : 'bg-[var(--text-muted)]/60'
          }`}
        />
        <span className="font-semibold tracking-tight">{pillLabel}</span>
        {!compact && (
          <span className="hidden lg:contents">
            <span className="text-[var(--border-strong)]" aria-hidden="true">|</span>
            <span className="font-mono tabular-nums text-[var(--text-secondary)]">
              {catShort} <span className="text-[10px] text-[var(--text-muted)]">CAT</span>
            </span>
          </span>
        )}
        <ChevronDown className={`w-3 h-3 opacity-70 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Market session schedule"
          style={
            popoverPos
              ? { position: 'fixed', top: popoverPos.top, left: popoverPos.left, width: popoverPos.width }
              : { position: 'fixed', top: 64, right: 12, width: 'min(320px, calc(100vw - 24px))', visibility: 'hidden' }
          }
          className="xvii-animate-modal max-h-[calc(100vh-5rem)] overflow-y-auto rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[var(--shadow-elevated)] p-4 z-50 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
            <div className="flex items-center gap-2">
              <Globe2 className="w-4 h-4 text-[var(--gold-text)]" />
              <span className="font-editorial font-semibold text-base text-[var(--text-primary)]">
                Global Liquidity Desk
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-[var(--text-primary)] tabular-nums">
              <Clock className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <span>{catTime} CAT</span>
            </div>
          </div>

          {isLondonNyOverlap && (
            <div className="p-2.5 rounded-lg bg-[var(--gold-soft)] border border-[var(--gold-border)] flex items-start gap-2">
              <Sparkles className="w-4 h-4 text-[var(--gold-text)] shrink-0 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <p className="font-semibold text-[var(--gold-text)]">Peak Liquidity · London–NY Overlap</p>
                <p className="text-[var(--text-secondary)] mt-0.5">
                  Highest institutional volume window (14:00 – 18:00 CAT). Tightest spreads on majors &amp; Gold.
                </p>
              </div>
            </div>
          )}

          {isWeekendClosed && (
            <div className="p-2.5 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]">
              Spot FX desks are closed for the weekend. Reopens Sunday 23:00 CAT (Sydney/Tokyo open). Use this window to review your Trade Journal.
            </div>
          )}

          <div className="space-y-2">
            {SESSIONS.map((s) => {
              const isOpen = active.some((a) => a.id === s.id);
              return (
                <div
                  key={s.id}
                  className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                    isOpen
                      ? 'bg-[var(--accent-soft)] border-[var(--accent-border)]'
                      : 'bg-[var(--bg-surface-muted)]/60 border-[var(--border-subtle)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          isOpen ? 'bg-emerald-500 xvii-live-dot' : 'bg-[var(--text-muted)]/40'
                        }`}
                      />
                      <span className="text-xs font-semibold text-[var(--text-primary)]">{s.name}</span>
                      <span className="text-[10px] font-mono uppercase text-[var(--text-muted)]">{s.short}</span>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5 truncate">{s.pairs}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                        isOpen
                          ? 'bg-[var(--accent-primary)] text-white'
                          : 'bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                      }`}
                    >
                      {isOpen ? 'Live' : 'Closed'}
                    </span>
                    <p className="text-[10px] font-mono tabular-nums text-[var(--text-muted)] mt-1">{s.catLabel}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
