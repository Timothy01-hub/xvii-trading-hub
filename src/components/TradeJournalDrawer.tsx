import { useEffect, useMemo, useState } from 'react';
import { BookMarked, Check, Copy, Plus, Trash2, TrendingDown, TrendingUp, X } from 'lucide-react';

interface JournalEntry {
  id: string;
  date: string;
  pair: string;
  session: 'Tokyo' | 'London' | 'New York' | 'LDN–NY Overlap';
  bias: 'LONG' | 'SHORT';
  outcome: 'WIN' | 'LOSS' | 'BE';
  rMultiple: number;
  notes: string;
}

interface TradeJournalDrawerProps {
  open: boolean;
  userId: string;
  onClose: () => void;
}

function storageKey(userId: string) {
  return `xvii_trade_journal_${userId}`;
}

export function TradeJournalDrawer({ open, userId, onClose }: TradeJournalDrawerProps) {
  const [entries, setEntries] = useState<JournalEntry[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey(userId));
      return raw ? (JSON.parse(raw) as JournalEntry[]) : [];
    } catch {
      return [];
    }
  });

  const [filter, setFilter] = useState<'ALL' | 'WIN' | 'LOSS' | 'BE'>('ALL');
  const [pair, setPair] = useState('XAU/USD');
  const [session, setSession] = useState<JournalEntry['session']>('LDN–NY Overlap');
  const [bias, setBias] = useState<'LONG' | 'SHORT'>('LONG');
  const [outcome, setOutcome] = useState<'WIN' | 'LOSS' | 'BE'>('WIN');
  const [rInput, setRInput] = useState('2.0');
  const [notes, setNotes] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey(userId));
      setEntries(raw ? (JSON.parse(raw) as JournalEntry[]) : []);
    } catch {
      setEntries([]);
    }
  }, [userId]);

  const persist = (next: JournalEntry[]) => {
    setEntries(next);
    try {
      localStorage.setItem(storageKey(userId), JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedPair = pair.trim().toUpperCase();
    if (!cleanedPair) return;

    const parsedR = parseFloat(rInput);
    const absR = Number.isFinite(parsedR) ? Math.abs(parsedR) : 1;
    const signedR = outcome === 'WIN' ? absR : outcome === 'LOSS' ? -absR : 0;

    const nextEntry: JournalEntry = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      date: new Date().toISOString(),
      pair: cleanedPair,
      session,
      bias,
      outcome,
      rMultiple: Number(signedR.toFixed(2)),
      notes: notes.trim(),
    };

    persist([nextEntry, ...entries]);
    setNotes('');
  };

  const handleDelete = (id: string) => {
    persist(entries.filter((item) => item.id !== id));
  };

  const stats = useMemo(() => {
    const total = entries.length;
    const wins = entries.filter((e) => e.outcome === 'WIN').length;
    const losses = entries.filter((e) => e.outcome === 'LOSS').length;
    const decided = wins + losses;
    const winRate = decided > 0 ? (wins / decided) * 100 : 0;
    const netR = entries.reduce((sum, e) => sum + e.rMultiple, 0);
    const avgR = total > 0 ? netR / total : 0;

    // Current streak from newest entry
    let streakLabel = '—';
    const firstDecided = entries.find((e) => e.outcome !== 'BE');
    if (firstDecided) {
      let count = 0;
      for (const e of entries) {
        if (e.outcome === 'BE') continue;
        if (e.outcome === firstDecided.outcome) count += 1;
        else break;
      }
      streakLabel = `${count}${firstDecided.outcome === 'WIN' ? 'W' : 'L'}`;
    }

    return { total, wins, losses, winRate, netR, avgR, streakLabel };
  }, [entries]);

  const filtered = useMemo(
    () => (filter === 'ALL' ? entries : entries.filter((e) => e.outcome === filter)),
    [entries, filter],
  );

  const handleCopySummary = async () => {
    const summary = `XVII EDGE JOURNAL · ${stats.total} Trades | Win Rate: ${stats.winRate.toFixed(1)}% | Net R: ${stats.netR >= 0 ? '+' : ''}${stats.netR.toFixed(2)}R | Streak: ${stats.streakLabel}`;
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Personal Trade Journal and Edge Tracker"
        onClick={(e) => e.stopPropagation()}
        className="xvii-animate-drawer w-full max-w-lg h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-[var(--shadow-elevated)] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center text-[var(--accent-text)]">
              <BookMarked className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-editorial text-xl font-semibold text-[var(--text-primary)] leading-tight">
                Trade Journal &amp; Edge
              </h2>
              <p className="text-[11px] text-[var(--text-muted)]">Private per-trader execution log (saved locally)</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {stats.total > 0 && (
              <button
                type="button"
                onClick={handleCopySummary}
                title="Copy edge summary"
                className="xvii-tactile px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] flex items-center gap-1.5"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Share'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close trade journal"
              className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Performance KPI Strip */}
        <div className="grid grid-cols-4 gap-2 p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]/50">
          <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Win Rate</p>
            <p className="font-mono font-bold text-base text-[var(--text-primary)] tabular-nums mt-0.5">
              {stats.winRate.toFixed(0)}%
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Net R</p>
            <p
              className={`font-mono font-bold text-base tabular-nums mt-0.5 ${
                stats.netR > 0
                  ? 'text-[var(--accent-text)]'
                  : stats.netR < 0
                  ? 'text-[var(--danger-text)]'
                  : 'text-[var(--text-primary)]'
              }`}
            >
              {stats.netR >= 0 ? '+' : ''}{stats.netR.toFixed(1)}R
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Streak</p>
            <p className="font-mono font-bold text-base text-[var(--gold-text)] tabular-nums mt-0.5">
              {stats.streakLabel}
            </p>
          </div>
          <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Logged</p>
            <p className="font-mono font-bold text-base text-[var(--text-primary)] tabular-nums mt-0.5">
              {stats.total}
            </p>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Log New Trade Form */}
          <form onSubmit={handleAdd} className="p-4 rounded-xl bg-[var(--bg-surface-muted)]/60 border border-[var(--border-subtle)] space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--gold-text)]">Log Execution</p>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                value={pair}
                onChange={(e) => setPair(e.target.value)}
                placeholder="Pair (e.g. XAU/USD)"
                className="h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
              />
              <select
                value={session}
                onChange={(e) => setSession(e.target.value as JournalEntry['session'])}
                className="h-9 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
              >
                <option value="LDN–NY Overlap">LDN–NY Overlap</option>
                <option value="London">London</option>
                <option value="New York">New York</option>
                <option value="Tokyo">Tokyo</option>
              </select>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setBias('LONG')}
                  className={`rounded text-[11px] font-semibold py-1.5 ${
                    bias === 'LONG' ? 'bg-emerald-600 text-white' : 'text-[var(--text-muted)]'
                  }`}
                >
                  Long
                </button>
                <button
                  type="button"
                  onClick={() => setBias('SHORT')}
                  className={`rounded text-[11px] font-semibold py-1.5 ${
                    bias === 'SHORT' ? 'bg-rose-600 text-white' : 'text-[var(--text-muted)]'
                  }`}
                >
                  Short
                </button>
              </div>

              <select
                value={outcome}
                onChange={(e) => {
                  const next = e.target.value as 'WIN' | 'LOSS' | 'BE';
                  setOutcome(next);
                  if (next === 'LOSS' && parseFloat(rInput) > 1.5) setRInput('1.0');
                  if (next === 'BE') setRInput('0');
                }}
                className="h-9 px-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-medium"
              >
                <option value="WIN">Win</option>
                <option value="LOSS">Loss</option>
                <option value="BE">Break-Even</option>
              </select>

              <div className="relative">
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  disabled={outcome === 'BE'}
                  value={outcome === 'BE' ? '0' : rInput}
                  onChange={(e) => setRInput(e.target.value)}
                  placeholder="R"
                  className="w-full h-9 pl-2.5 pr-6 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] font-mono tabular-nums text-xs disabled:opacity-50"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-mono text-[var(--text-muted)]">R</span>
              </div>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Confluence, emotion, or lesson learned..."
                className="flex-1 h-9 px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--gold-primary)]"
              />
              <button
                type="submit"
                className="xvii-tactile h-9 px-3.5 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-[var(--text-on-accent)] text-xs font-medium flex items-center gap-1.5 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Log
              </button>
            </div>
          </form>

          {/* Filter Pills */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)]">
              {(['ALL', 'WIN', 'LOSS', 'BE'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    filter === f
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {f === 'ALL' ? 'All' : f === 'WIN' ? 'Wins' : f === 'LOSS' ? 'Losses' : 'BE'}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
              Avg: {stats.avgR >= 0 ? '+' : ''}{stats.avgR.toFixed(2)}R
            </span>
          </div>

          {/* Entries */}
          {filtered.length === 0 ? (
            <div className="p-8 text-center rounded-xl border border-dashed border-[var(--border-strong)] text-xs text-[var(--text-muted)] space-y-1">
              <p className="font-medium text-[var(--text-secondary)]">No trades logged yet</p>
              <p>Track your pairs, sessions, and R-multiples to measure your real trading edge.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((entry) => (
                <div
                  key={entry.id}
                  className="xvii-animate-card p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-xs text-[var(--text-primary)]">{entry.pair}</span>
                      <span
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          entry.bias === 'LONG'
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'bg-[var(--danger-bg)] text-[var(--danger-text)]'
                        }`}
                      >
                        {entry.bias === 'LONG' ? <TrendingUp className="w-2.5 h-2.5" /> : <TrendingDown className="w-2.5 h-2.5" />}
                        {entry.bias}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)]">{entry.session}</span>
                    </div>
                    {entry.notes && (
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{entry.notes}</p>
                    )}
                    <p className="text-[10px] font-mono text-[var(--text-muted)]">
                      {new Date(entry.date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`font-mono font-bold text-xs tabular-nums px-2 py-1 rounded-md border ${
                        entry.outcome === 'WIN'
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                          : entry.outcome === 'LOSS'
                          ? 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger-text)]'
                          : 'bg-[var(--bg-surface-muted)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                      }`}
                    >
                      {entry.rMultiple > 0 ? '+' : ''}{entry.rMultiple.toFixed(1)}R
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDelete(entry.id)}
                      aria-label="Delete journal entry"
                      className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--danger-text)] hover:bg-[var(--danger-bg)] transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
