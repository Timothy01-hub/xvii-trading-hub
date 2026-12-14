import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/api';

interface Msg { role: 'user' | 'assistant'; content: string }

export function StudyHelperPanel() {
  const [status, setStatus] = useState<{ available: boolean; remaining: number; dailyLimit: number } | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    apiFetch<{ available: boolean; remaining: number; dailyLimit: number }>('/api/study-helper/status').then(setStatus).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [msgs]);

  const ask = async () => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setError('');
    setMsgs((m) => [...m, { role: 'user', content: q }]);
    setText('');
    try {
      const r = await apiFetch<{ answer: string; remaining: number }>('/api/study-helper/ask', { method: 'POST', body: { message: q, history: msgs.slice(-6) } });
      setMsgs((m) => [...m, { role: 'assistant', content: r.answer }]);
      setStatus((s) => (s ? { ...s, remaining: r.remaining } : s));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const card = 'rounded-xl border border-[var(--border-subtle)]';
  return (
    <section className={card + ' p-4 space-y-3'}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--text-primary)]">AI Study Helper</h3>
        {status?.available && <span className="text-[11px] text-[var(--text-muted)]">{status.remaining} of {status.dailyLimit} questions left today</span>}
      </div>
      <p className="text-[11px] text-[var(--text-muted)]">Ask about trading concepts and your lessons. For learning only: not financial advice, and no profit is promised.</p>
      {status && !status.available ? (
        <p className="text-sm text-[var(--text-secondary)]">The AI study helper is coming soon.</p>
      ) : (
        <>
          <div className="max-h-72 overflow-y-auto space-y-2">
            {msgs.length === 0 && <p className="text-xs text-[var(--text-muted)]">Try: "What is a stop loss?" or "Explain risk-to-reward."</p>}
            {msgs.map((m, i) => (
              <div key={i} className={'text-sm whitespace-pre-wrap break-words rounded-lg px-3 py-2 ' + (m.role === 'user' ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] ml-8' : 'border border-[var(--border-subtle)] text-[var(--text-secondary)] mr-8')}>
                {m.content}
              </div>
            ))}
            {busy && <p className="text-xs text-[var(--text-muted)]">Thinking…</p>}
            <div ref={endRef} />
          </div>
          {error && <p className="text-xs text-[var(--danger-text)]">{error}</p>}
          <div className="flex gap-2">
            <input
              className="flex-1 px-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-transparent text-sm"
              value={text}
              maxLength={1000}
              placeholder="Ask a study question…"
              disabled={!status || status.remaining === 0}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void ask(); } }}
            />
            <button type="button" className="px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-white text-sm disabled:opacity-50" disabled={busy || !text.trim()} onClick={() => void ask()}>
              Ask
            </button>
          </div>
        </>
      )}
    </section>
  );
}
