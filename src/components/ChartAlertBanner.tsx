import { useEffect, useState } from 'react';
import { BellRing, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { ChartAlertRecord } from '../types/foundation';

interface ChartAlertBannerProps {
  alert: ChartAlertRecord | null;
  serverOffsetMs: number;
  onConfirmed: (updatedReadyCount: number) => void;
}

export function ChartAlertBanner({ alert, serverOffsetMs, onConfirmed }: ChartAlertBannerProps) {
  const [confirming, setConfirming] = useState(false);
  const [countdownText, setCountdownText] = useState('');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!alert) return;
    const updateClock = () => {
      const serverNowMs = Date.now() + serverOffsetMs;
      const targetMs = new Date(alert.scheduledFor).getTime();
      const diffSec = Math.round((targetMs - serverNowMs) / 1000);
      if (diffSec <= 0) {
        setCountdownText('Session live now');
        return;
      }
      const hrs = Math.floor(diffSec / 3600);
      const mins = Math.floor((diffSec % 3600) / 60);
      const secs = diffSec % 60;
      if (hrs > 0) {
        setCountdownText(`${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`);
      } else {
        setCountdownText(`${mins}m ${String(secs).padStart(2, '0')}s`);
      }
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [alert?.id, alert?.scheduledFor, serverOffsetMs]);

  if (!alert) return null;

  const handleReady = async () => {
    setErr(null);
    setConfirming(true);
    try {
      const res = await apiFetch<{ readyCount: number }>(`/api/signals/chart-alerts/${alert.id}/ready`, {
        method: 'POST',
      });
      onConfirmed(res.readyCount);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to confirm.');
    } finally {
      setConfirming(false);
    }
  };

  if (alert.status === 'cancelled') {
    return (
      <div className="mb-5 rounded-xl bg-[var(--danger-bg)] border border-[var(--danger-border)] p-4 text-[var(--danger-text)] flex items-start gap-3">
        <XCircle className="w-5 h-5 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            Chart Alert Cancelled{alert.pair ? ` · ${alert.pair}` : ''}
          </p>
          <p className="text-xs mt-0.5">{alert.cancelReason || 'Trading desk cancelled this alert.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-5 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] p-4 sm:p-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] flex items-center justify-center shrink-0">
            <BellRing className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[var(--accent-text)]">
              <span className="font-bold uppercase tracking-wider">Get on the Charts</span>
              {alert.pair && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold">{alert.pair}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                {countdownText} ({alert.timezone})
              </span>
            </div>
            <p className="text-sm font-medium text-[var(--text-primary)] mt-1 leading-snug">{alert.message}</p>
            <p className="text-xs text-[var(--text-muted)] mt-1 font-mono tabular-nums">
              {alert.readyCount} trader{alert.readyCount === 1 ? '' : 's'} ready on charts
            </p>
            {err && <p className="text-xs text-[var(--danger-text)] mt-1">{err}</p>}
          </div>
        </div>

        <div className="shrink-0">
          {alert.confirmedByMe ? (
            <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--accent-border)] text-[var(--accent-text)] text-xs font-semibold min-h-[44px]">
              <CheckCircle2 className="w-4 h-4" />
              Confirmed · I&apos;m ready
            </div>
          ) : (
            <button
              type="button"
              disabled={confirming}
              onClick={handleReady}
              className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] transition-colors min-h-[44px]"
            >
              {confirming ? 'Confirming...' : "I'm ready"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
