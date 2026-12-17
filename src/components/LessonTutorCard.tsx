import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Send, Sparkles } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';

interface TutorMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface TutorStatus {
  available: boolean;
  ready: boolean;
  dailyLimit: number;
  remaining: number;
}

interface LessonTutorCardProps {
  lessonId: string;
}

const QUICK_PROMPTS = [
  'Explain this simply',
  'Give me an example',
  'Test me with one question',
] as const;

function friendlyTutorError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      return err.message || 'You have hit the tutor question limit right now. Please wait a moment or try again tomorrow.';
    }
    if (err.status === 503) {
      return err.message || 'The AI tutor is resting for today and is back tomorrow.';
    }
    if (err.status === 409) {
      return err.message || 'The AI tutor is not ready for this lesson yet.';
    }
    if (err.status === 502) {
      return err.message || 'The AI tutor could not answer right now. Please try again in a moment.';
    }
    return err.message || 'Unable to reach the AI tutor right now.';
  }
  return err instanceof Error ? err.message : 'Unable to reach the AI tutor right now.';
}

export function LessonTutorCard({ lessonId }: LessonTutorCardProps) {
  const [status, setStatus] = useState<TutorStatus | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [msgs, setMsgs] = useState<TutorMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    setStatus(null);
    setExpanded(false);
    setMsgs([]);
    setInput('');
    setError('');
    setBusy(false);

    apiFetch<TutorStatus>(`/api/lessons/${encodeURIComponent(lessonId)}/tutor/status`, {
      retries: 1,
    })
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch(() => {
        if (active) setStatus(null);
      });

    return () => {
      active = false;
    };
  }, [lessonId]);

  useEffect(() => {
    if (expanded) {
      endRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [msgs, busy, expanded]);

  if (!status || !status.available || !status.ready) {
    return null;
  }

  const sendMessage = async (rawQuestion: string) => {
    const q = rawQuestion.trim().slice(0, 500);
    if (q.length < 2 || busy || status.remaining <= 0) return;

    const historySnapshot = msgs.slice(-6);
    setExpanded(true);
    setBusy(true);
    setError('');
    setMsgs((prev) => [...prev, { role: 'user', content: q }]);
    setInput('');

    try {
      const res = await apiFetch<{ answer: string; remaining: number }>(
        `/api/lessons/${encodeURIComponent(lessonId)}/tutor`,
        {
          method: 'POST',
          body: { message: q, history: historySnapshot },
          retries: 1,
        }
      );
      setMsgs((prev) => [...prev, { role: 'assistant', content: res.answer }]);
      setStatus((prev) => (prev ? { ...prev, remaining: res.remaining } : prev));
    } catch (err) {
      setError(friendlyTutorError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  return (
    <section
      aria-label="Ask your AI Tutor"
      className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-surface-muted)] transition-colors min-h-[52px]"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-base font-bold text-[var(--text-primary)] truncate">
              Ask your AI Tutor
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              {status.remaining} of {status.dailyLimit} questions left today
            </p>
          </div>
        </div>
        <span className="text-[var(--text-secondary)] shrink-0 inline-flex items-center gap-1 text-xs font-medium">
          {expanded ? (
            <>
              Hide <ChevronUp className="w-4 h-4" />
            </>
          ) : (
            <>
              Open <ChevronDown className="w-4 h-4" />
            </>
          )}
        </span>
      </button>

      {expanded && (
        <div className="px-5 pb-5 pt-2 border-t border-[var(--border-subtle)] space-y-3">
          <div className="flex flex-wrap gap-2">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={busy || status.remaining <= 0}
                onClick={() => void sendMessage(prompt)}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-border)] hover:text-[var(--accent-text)] disabled:opacity-50 min-h-[36px] transition-colors"
              >
                {prompt}
              </button>
            ))}
          </div>

          <div className="max-h-80 overflow-y-auto space-y-2.5 pr-1">
            {msgs.length === 0 && !busy && (
              <p className="text-xs text-[var(--text-muted)] py-2">
                Ask anything about this lesson, or tap a quick button above to get started.
              </p>
            )}
            {msgs.map((m, i) => (
              <div
                key={i}
                className={
                  'text-sm whitespace-pre-wrap break-words rounded-xl px-3.5 py-2.5 leading-relaxed ' +
                  (m.role === 'user'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] ml-6 sm:ml-12'
                    : 'bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-[var(--text-primary)] mr-6 sm:mr-12')
                }
              >
                {m.content}
              </div>
            ))}
            {busy && (
              <div
                aria-live="polite"
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-[var(--text-muted)]"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-current animate-bounce" style={{ animationDelay: '0ms' }} />
                <span className="w-1.5 h-1.5 rounded-full bg-current animate-bounce" style={{ animationDelay: '150ms' }} />
                <span className="w-1.5 h-1.5 rounded-full bg-current animate-bounce" style={{ animationDelay: '300ms' }} />
                <span className="sr-only">AI tutor is thinking</span>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {error && (
            <p
              role="alert"
              className="text-xs text-[var(--danger-text)] bg-[var(--danger-bg)] border border-[var(--danger-border)] rounded-lg px-3 py-2"
            >
              {error}
            </p>
          )}

          <form onSubmit={handleSubmit} className="flex gap-2">
            <input
              type="text"
              value={input}
              maxLength={500}
              disabled={busy || status.remaining <= 0}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                status.remaining <= 0
                  ? 'Daily tutor limit reached — back tomorrow'
                  : 'Ask a question about this lesson…'
              }
              className="flex-1 min-w-0 px-3.5 py-2.5 rounded-lg border border-[var(--border-subtle)] bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] min-h-[44px]"
            />
            <button
              type="submit"
              disabled={busy || status.remaining <= 0 || input.trim().length < 2}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px] shrink-0"
            >
              <Send className="w-4 h-4" />
              <span>Send</span>
            </button>
          </form>

          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            Education only, not financial advice. The AI can make mistakes: check it against your lesson.
          </p>
        </div>
      )}
    </section>
  );
}
