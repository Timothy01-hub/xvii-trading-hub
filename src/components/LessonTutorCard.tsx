import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  FileText,
  Flame,
  HelpCircle,
  MessageSquare,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';

interface TutorMessage {
  role: 'user' | 'assistant';
  content: string;
}

type MasteryLevel = 'getting_started' | 'practising' | 'confident' | 'mastered';
type QuizDifficulty = 'easy' | 'medium' | 'hard';
type ScenarioVerdict = 'strong' | 'good' | 'needs_work';
type ScenarioLevel = 'rookie' | 'analyst' | 'strategist';

interface PracticeSummary {
  asked: number;
  correct: number;
  currentStreak: number;
  bestStreak: number;
  mastery: MasteryLevel;
  pending: {
    question: string;
    options: [string, string, string, string];
  } | null;
}

interface ScenarioSummary {
  attempts: number;
  strong: number;
  good: number;
  needsWork: number;
  points: number;
  level: ScenarioLevel;
  pending: {
    scenario: string;
    question: string;
  } | null;
}

interface TutorStatus {
  available: boolean;
  ready: boolean;
  dailyLimit: number;
  remaining: number;
  practice?: PracticeSummary;
  scenario?: ScenarioSummary;
}

interface ActiveQuizQuestion {
  question: string;
  options: [string, string, string, string];
  difficulty?: QuizDifficulty;
}

interface QuizAnswerResult {
  correct: boolean;
  correctIndex: number;
  explanation: string;
  practice: PracticeSummary;
}

interface ActiveScenario {
  scenario: string;
  question: string;
  difficulty?: QuizDifficulty;
}

interface ScenarioAnswerResult {
  verdict: ScenarioVerdict;
  covered: [boolean, boolean, boolean];
  rubric: [string, string, string];
  feedback: string;
  tip: string;
  modelAnswer: string;
  pointsEarned: number;
  remaining: number;
  practice: ScenarioSummary;
}

interface LessonTutorCardProps {
  lessonId: string;
}

const QUICK_PROMPTS = [
  'Explain this simply',
  'Give me an example',
  'Test me with one question',
] as const;

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

function friendlyTutorError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      return err.message || 'You have hit the tutor question limit right now. Please wait a moment or try again tomorrow.';
    }
    if (err.status === 503) {
      return err.message || 'The AI tutor is resting for today and is back tomorrow.';
    }
    if (err.status === 409) {
      return err.message || 'No question is waiting right now. Tap Next question.';
    }
    if (err.status === 502) {
      return err.message || 'The AI tutor could not respond right now. Please try again in a moment.';
    }
    return err.message || 'Unable to reach the AI tutor right now.';
  }
  return err instanceof Error ? err.message : 'Unable to reach the AI tutor right now.';
}

function masteryLabel(level: MasteryLevel): string {
  switch (level) {
    case 'mastered':
      return 'Mastered';
    case 'confident':
      return 'Confident';
    case 'practising':
      return 'Practising';
    case 'getting_started':
    default:
      return 'Getting started';
  }
}

function masteryBadgeClasses(level: MasteryLevel): string {
  switch (level) {
    case 'mastered':
      return 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]';
    case 'confident':
      return 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]';
    case 'practising':
      return 'bg-[var(--warning-bg)] text-[var(--warning-text)] border-[var(--warning-border)]';
    case 'getting_started':
    default:
      return 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] border-[var(--border-subtle)]';
  }
}

function difficultyLabel(difficulty?: QuizDifficulty): string {
  if (difficulty === 'hard') return 'Hard';
  if (difficulty === 'medium') return 'Medium';
  if (difficulty === 'easy') return 'Easy';
  return '';
}

function encouragingText(result: QuizAnswerResult): string {
  if (!result.correct) {
    return 'Good try — check the explanation below before moving on.';
  }
  if (result.practice.currentStreak >= 3) {
    return `${result.practice.currentStreak} in a row! Keep that momentum going.`;
  }
  if (result.practice.currentStreak === 2) {
    return '2 in a row — you are getting the hang of this.';
  }
  return 'Well done — on to the next one when you are ready.';
}

const DEFAULT_PRACTICE: PracticeSummary = {
  asked: 0,
  correct: 0,
  currentStreak: 0,
  bestStreak: 0,
  mastery: 'getting_started',
  pending: null,
};

const DEFAULT_SCENARIO_SUMMARY: ScenarioSummary = {
  attempts: 0,
  strong: 0,
  good: 0,
  needsWork: 0,
  points: 0,
  level: 'rookie',
  pending: null,
};

function scenarioLevelLabel(level: ScenarioLevel): string {
  switch (level) {
    case 'strategist':
      return 'Strategist';
    case 'analyst':
      return 'Analyst';
    case 'rookie':
    default:
      return 'Rookie';
  }
}

function scenarioLevelBadgeClasses(level: ScenarioLevel): string {
  switch (level) {
    case 'strategist':
    case 'analyst':
      return 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]';
    case 'rookie':
    default:
      return 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] border-[var(--border-subtle)]';
  }
}

function scenarioWordCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function LessonTutorCard({ lessonId }: LessonTutorCardProps) {
  const [status, setStatus] = useState<TutorStatus | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<'chat' | 'quiz' | 'scenario'>('chat');

  // Chat state
  const [msgs, setMsgs] = useState<TutorMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  // Quiz state
  const [practice, setPractice] = useState<PracticeSummary>(DEFAULT_PRACTICE);
  const [activeQuestion, setActiveQuestion] = useState<ActiveQuizQuestion | null>(null);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [quizResult, setQuizResult] = useState<QuizAnswerResult | null>(null);
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [submittingQuiz, setSubmittingQuiz] = useState(false);
  const [quizError, setQuizError] = useState('');

  // Scenario state
  const [scenarioSummary, setScenarioSummary] = useState<ScenarioSummary>(DEFAULT_SCENARIO_SUMMARY);
  const [activeScenario, setActiveScenario] = useState<ActiveScenario | null>(null);
  const [scenarioAnswer, setScenarioAnswer] = useState('');
  const [scenarioResult, setScenarioResult] = useState<ScenarioAnswerResult | null>(null);
  const [showModelAnswer, setShowModelAnswer] = useState(false);
  const [generatingScenario, setGeneratingScenario] = useState(false);
  const [submittingScenario, setSubmittingScenario] = useState(false);
  const [scenarioError, setScenarioError] = useState('');
  const submitScenarioBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let active = true;
    setStatus(null);
    setExpanded(false);
    setMode('chat');
    setMsgs([]);
    setInput('');
    setError('');
    setBusy(false);

    setPractice(DEFAULT_PRACTICE);
    setActiveQuestion(null);
    setSelectedOption(null);
    setQuizResult(null);
    setGeneratingQuiz(false);
    setSubmittingQuiz(false);
    setQuizError('');

    setScenarioSummary(DEFAULT_SCENARIO_SUMMARY);
    setActiveScenario(null);
    setScenarioAnswer('');
    setScenarioResult(null);
    setShowModelAnswer(false);
    setGeneratingScenario(false);
    setSubmittingScenario(false);
    setScenarioError('');

    apiFetch<TutorStatus>(`/api/lessons/${encodeURIComponent(lessonId)}/tutor/status`, {
      retries: 1,
    })
      .then((res) => {
        if (!active) return;
        setStatus(res);
        if (res.practice) {
          setPractice(res.practice);
          if (res.practice.pending) {
            setActiveQuestion({
              question: res.practice.pending.question,
              options: res.practice.pending.options,
            });
          }
        }
        if (res.scenario) {
          setScenarioSummary(res.scenario);
          if (res.scenario.pending) {
            setActiveScenario({
              scenario: res.scenario.pending.scenario,
              question: res.scenario.pending.question,
            });
          }
        }
      })
      .catch(() => {
        if (active) setStatus(null);
      });

    return () => {
      active = false;
    };
  }, [lessonId]);

  useEffect(() => {
    if (expanded && mode === 'chat') {
      endRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [msgs, busy, expanded, mode]);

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

  const fetchNextQuestion = async () => {
    if (generatingQuiz || submittingQuiz || status.remaining <= 0) return;
    setGeneratingQuiz(true);
    setQuizError('');
    setSelectedOption(null);
    setQuizResult(null);

    try {
      const res = await apiFetch<{
        question: string;
        options: [string, string, string, string];
        difficulty: QuizDifficulty;
        remaining: number;
        practice: PracticeSummary;
      }>(`/api/lessons/${encodeURIComponent(lessonId)}/tutor/quiz/next`, {
        method: 'POST',
        body: {},
        retries: 1,
      });

      setActiveQuestion({
        question: res.question,
        options: res.options,
        difficulty: res.difficulty,
      });
      setPractice(res.practice);
      setStatus((prev) => (prev ? { ...prev, remaining: res.remaining } : prev));
    } catch (err) {
      setQuizError(friendlyTutorError(err));
    } finally {
      setGeneratingQuiz(false);
    }
  };

  const submitAnswer = async (optionIndex: number) => {
    if (!activeQuestion || quizResult || submittingQuiz || generatingQuiz) return;
    setSubmittingQuiz(true);
    setSelectedOption(optionIndex);
    setQuizError('');

    try {
      const res = await apiFetch<QuizAnswerResult>(
        `/api/lessons/${encodeURIComponent(lessonId)}/tutor/quiz/answer`,
        {
          method: 'POST',
          body: { optionIndex },
          retries: 1,
        }
      );
      setQuizResult(res);
      setPractice(res.practice);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setActiveQuestion(null);
        setSelectedOption(null);
      } else {
        setSelectedOption(null);
      }
      setQuizError(friendlyTutorError(err));
    } finally {
      setSubmittingQuiz(false);
    }
  };

  const fetchNextScenario = async () => {
    if (generatingScenario || submittingScenario || status.remaining <= 0) return;
    setGeneratingScenario(true);
    setScenarioError('');
    setScenarioResult(null);
    setShowModelAnswer(false);

    try {
      const res = await apiFetch<{
        scenario: string;
        question: string;
        difficulty: QuizDifficulty;
        remaining: number;
        practice: ScenarioSummary;
      }>(`/api/lessons/${encodeURIComponent(lessonId)}/tutor/scenario/next`, {
        method: 'POST',
        body: {},
        retries: 1,
      });

      setActiveScenario({
        scenario: res.scenario,
        question: res.question,
        difficulty: res.difficulty,
      });
      setScenarioAnswer('');
      setScenarioSummary(res.practice);
      setStatus((prev) => (prev ? { ...prev, remaining: res.remaining } : prev));
    } catch (err) {
      setScenarioError(friendlyTutorError(err));
    } finally {
      setGeneratingScenario(false);
    }
  };

  const submitScenarioAnswer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeScenario || scenarioResult || submittingScenario || generatingScenario || status.remaining <= 0) return;
    const trimmed = scenarioAnswer.trim();
    if (trimmed.length < 20 || trimmed.length > 600 || scenarioWordCount(trimmed) < 6) {
      setScenarioError('Please write an answer between 20 and 600 characters (at least 6 words).');
      return;
    }

    setSubmittingScenario(true);
    setScenarioError('');

    try {
      const res = await apiFetch<ScenarioAnswerResult>(
        `/api/lessons/${encodeURIComponent(lessonId)}/tutor/scenario/answer`,
        {
          method: 'POST',
          body: { answer: trimmed },
          retries: 0,
        }
      );
      setScenarioResult(res);
      setScenarioSummary(res.practice);
      setShowModelAnswer(false);
      setStatus((prev) => (prev ? { ...prev, remaining: res.remaining } : prev));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && /no scenario is waiting/i.test(err.message)) {
        setActiveScenario(null);
      }
      setScenarioError(friendlyTutorError(err));
    } finally {
      setSubmittingScenario(false);
    }
  };

  const trimmedScenarioAnswer = scenarioAnswer.trim();
  const scenarioCharCount = trimmedScenarioAnswer.length;
  const scenarioWords = scenarioWordCount(trimmedScenarioAnswer);
  const canSubmitScenario =
    Boolean(activeScenario) &&
    !scenarioResult &&
    !submittingScenario &&
    !generatingScenario &&
    status.remaining > 0 &&
    scenarioCharCount >= 20 &&
    scenarioCharCount <= 600 &&
    scenarioWords >= 6;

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
        <div className="px-5 pb-5 pt-3 border-t border-[var(--border-subtle)] space-y-3">
          {/* Segmented mode switcher */}
          <div
            role="tablist"
            aria-label="Tutor mode"
            className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'chat'}
              onClick={() => setMode('chat')}
              className={
                'inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md text-xs font-semibold min-h-[40px] transition-colors ' +
                (mode === 'chat'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm border border-[var(--border-subtle)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')
              }
            >
              <MessageSquare className="w-3.5 h-3.5 shrink-0" />
              <span>Chat</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'quiz'}
              onClick={() => setMode('quiz')}
              className={
                'inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md text-xs font-semibold min-h-[40px] transition-colors ' +
                (mode === 'quiz'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm border border-[var(--border-subtle)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')
              }
            >
              <HelpCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Quiz me</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'scenario'}
              onClick={() => setMode('scenario')}
              className={
                'inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md text-xs font-semibold min-h-[40px] transition-colors ' +
                (mode === 'scenario'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm border border-[var(--border-subtle)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')
              }
            >
              <Compass className="w-3.5 h-3.5 shrink-0" />
              <span>Scenario</span>
            </button>
          </div>

          {mode === 'chat' ? (
            <>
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
            </>
          ) : mode === 'quiz' ? (
            <div className="space-y-3.5">
              {/* Practice progress header */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-semibold ' +
                      masteryBadgeClasses(practice.mastery)
                    }
                  >
                    <Award className="w-3.5 h-3.5" />
                    <span>{masteryLabel(practice.mastery)}</span>
                  </span>
                  <span className="text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                    {practice.correct} / {practice.asked} correct
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
                    <Flame className="w-3.5 h-3.5 text-amber-500" />
                    <span>{practice.currentStreak} streak</span>
                  </span>
                  <span className="text-[var(--text-muted)]">·</span>
                  <span className="text-[var(--text-muted)] tabular-nums">
                    {status.remaining} left today
                  </span>
                </div>
              </div>

              {generatingQuiz ? (
                <div
                  aria-live="polite"
                  className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-3 animate-pulse"
                >
                  <div className="h-4 w-3/4 rounded bg-[var(--border-subtle)]" />
                  <div className="h-4 w-1/2 rounded bg-[var(--border-subtle)]" />
                  <div className="space-y-2 pt-1">
                    <div className="h-11 rounded-lg bg-[var(--border-subtle)]" />
                    <div className="h-11 rounded-lg bg-[var(--border-subtle)]" />
                    <div className="h-11 rounded-lg bg-[var(--border-subtle)]" />
                    <div className="h-11 rounded-lg bg-[var(--border-subtle)]" />
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">Preparing a practice question…</p>
                </div>
              ) : activeQuestion ? (
                <div className="space-y-3">
                  <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-1.5">
                    {activeQuestion.difficulty && (
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                        Practice question · {difficultyLabel(activeQuestion.difficulty)}
                      </p>
                    )}
                    <p className="text-sm font-semibold text-[var(--text-primary)] leading-relaxed">
                      {activeQuestion.question}
                    </p>
                  </div>

                  <div className="space-y-2">
                    {activeQuestion.options.map((opt, idx) => {
                      const isCorrectOption = quizResult?.correctIndex === idx;
                      const isPickedOption = selectedOption === idx;
                      const isWrongPicked = Boolean(quizResult && !quizResult.correct && isPickedOption);

                      let btnStyle =
                        'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-border)] hover:bg-[var(--bg-surface-muted)]';
                      if (quizResult) {
                        if (isCorrectOption) {
                          btnStyle =
                            'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]';
                        } else if (isWrongPicked) {
                          btnStyle =
                            'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-text)]';
                        } else {
                          btnStyle =
                            'border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-[var(--text-muted)] opacity-75';
                        }
                      } else if (isPickedOption && submittingQuiz) {
                        btnStyle =
                          'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]';
                      }

                      return (
                        <button
                          key={idx}
                          type="button"
                          disabled={Boolean(quizResult) || submittingQuiz}
                          onClick={() => void submitAnswer(idx)}
                          className={
                            'w-full px-3.5 py-3 rounded-xl border text-left text-sm flex items-start justify-between gap-3 min-h-[44px] transition-colors disabled:cursor-default ' +
                            btnStyle
                          }
                        >
                          <span className="flex items-start gap-2.5 min-w-0">
                            <span className="font-mono text-xs font-bold shrink-0 mt-0.5">
                              {OPTION_LETTERS[idx]}.
                            </span>
                            <span className="break-words leading-snug">{opt}</span>
                          </span>

                          {quizResult && isCorrectOption && (
                            <span className="inline-flex items-center gap-1 text-xs font-bold shrink-0 mt-0.5">
                              <Check className="w-4 h-4" />
                              <span>Correct!</span>
                            </span>
                          )}
                          {quizResult && isWrongPicked && (
                            <span className="inline-flex items-center gap-1 text-xs font-bold shrink-0 mt-0.5">
                              <X className="w-4 h-4" />
                              <span>Not quite</span>
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {quizResult && (
                    <div
                      role="status"
                      className={
                        'p-3.5 rounded-xl border space-y-1.5 ' +
                        (quizResult.correct
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                          : 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger-text)]')
                      }
                    >
                      <div className="flex items-center gap-1.5 text-sm font-bold">
                        {quizResult.correct ? (
                          <Check className="w-4 h-4 shrink-0" />
                        ) : (
                          <X className="w-4 h-4 shrink-0" />
                        )}
                        <span>{quizResult.correct ? 'Correct!' : 'Not quite'}</span>
                      </div>
                      <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                        {quizResult.explanation}
                      </p>
                      <p className="text-xs font-medium opacity-90">
                        {encouragingText(quizResult)}
                      </p>
                    </div>
                  )}

                  {quizResult && (
                    <button
                      type="button"
                      disabled={generatingQuiz || status.remaining <= 0}
                      onClick={() => void fetchNextQuestion()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px]"
                    >
                      {status.remaining <= 0
                        ? 'Daily tutor limit reached — back tomorrow'
                        : 'Next question'}
                    </button>
                  )}
                </div>
              ) : (
                <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-3 text-center">
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Practise what you learnt in this lesson one question at a time. Practice does not affect your official lesson quiz or score.
                  </p>
                  <button
                    type="button"
                    disabled={generatingQuiz || status.remaining <= 0}
                    onClick={() => void fetchNextQuestion()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px]"
                  >
                    {status.remaining <= 0
                      ? 'Daily tutor limit reached — back tomorrow'
                      : practice.asked > 0
                        ? 'Next question'
                        : 'Start quiz'}
                  </button>
                </div>
              )}

              {quizError && (
                <p
                  role="alert"
                  className="text-xs text-[var(--danger-text)] bg-[var(--danger-bg)] border border-[var(--danger-border)] rounded-lg px-3 py-2"
                >
                  {quizError}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-3.5">
              {/* Scenario progress header */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-semibold ' +
                      scenarioLevelBadgeClasses(scenarioSummary.level)
                    }
                  >
                    <Award className="w-3.5 h-3.5" />
                    <span>{scenarioLevelLabel(scenarioSummary.level)}</span>
                  </span>
                  <span className="text-xs font-medium text-[var(--text-secondary)] tabular-nums">
                    {scenarioSummary.points} {scenarioSummary.points === 1 ? 'pt' : 'pts'}
                  </span>
                </div>
                <span className="text-xs text-[var(--text-muted)] tabular-nums">
                  {status.remaining} left today
                </span>
              </div>

              {generatingScenario ? (
                <div
                  aria-live="polite"
                  className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-3 animate-pulse"
                >
                  <div className="h-3.5 w-24 rounded bg-[var(--border-subtle)]" />
                  <div className="h-4 w-full rounded bg-[var(--border-subtle)]" />
                  <div className="h-4 w-5/6 rounded bg-[var(--border-subtle)]" />
                  <div className="h-4 w-2/3 rounded bg-[var(--border-subtle)]" />
                  <p className="text-xs text-[var(--text-muted)]">Preparing a practice scenario…</p>
                </div>
              ) : activeScenario ? (
                <div className="space-y-3">
                  {/* Case file card */}
                  <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                        <FileText className="w-3.5 h-3.5" />
                        <span>Case file</span>
                      </span>
                      {activeScenario.difficulty && (
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                          {difficultyLabel(activeScenario.difficulty)}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap break-words">
                      {activeScenario.scenario}
                    </p>
                    <p className="text-sm font-semibold text-[var(--text-primary)] leading-relaxed pt-1 border-t border-[var(--border-subtle)]">
                      {activeScenario.question}
                    </p>
                  </div>

                  {!scenarioResult ? (
                    <form onSubmit={submitScenarioAnswer} className="space-y-2.5">
                      <div>
                        <label htmlFor={`scenario-answer-${lessonId}`} className="sr-only">
                          Your answer
                        </label>
                        <textarea
                          id={`scenario-answer-${lessonId}`}
                          rows={4}
                          maxLength={600}
                          value={scenarioAnswer}
                          disabled={submittingScenario || status.remaining <= 0}
                          onChange={(e) => setScenarioAnswer(e.target.value)}
                          onFocus={() => {
                            setTimeout(() => {
                              submitScenarioBtnRef.current?.scrollIntoView({
                                block: 'nearest',
                                behavior: 'smooth',
                              });
                            }, 150);
                          }}
                          placeholder={
                            status.remaining <= 0
                              ? 'Daily tutor limit reached — back tomorrow'
                              : 'Explain what you would do and why (20–600 characters, at least 6 words)…'
                          }
                          className="w-full px-3.5 py-2.5 rounded-lg border border-[var(--border-subtle)] bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] min-h-[104px] leading-relaxed"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 mt-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                          <span>
                            {scenarioCharCount < 20
                              ? `${20 - scenarioCharCount} more chars needed`
                              : scenarioWords < 6
                                ? `${6 - scenarioWords} more words needed`
                                : `${scenarioWords} words`}
                          </span>
                          <span
                            className={
                              scenarioCharCount > 600
                                ? 'text-[var(--danger-text)] font-semibold'
                                : ''
                            }
                          >
                            {scenarioCharCount} / 600
                          </span>
                        </div>
                      </div>

                      {submittingScenario && (
                        <div
                          aria-live="polite"
                          className="flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-xs text-[var(--text-secondary)]"
                        >
                          <span className="w-2 h-2 rounded-full bg-[var(--accent-primary)] animate-pulse" />
                          <span>Marking your answer against the lesson checklist…</span>
                        </div>
                      )}

                      <button
                        ref={submitScenarioBtnRef}
                        type="submit"
                        disabled={!canSubmitScenario}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px]"
                      >
                        <Send className="w-4 h-4" />
                        <span>
                          {submittingScenario
                            ? 'Marking…'
                            : status.remaining <= 0
                              ? 'Daily tutor limit reached — back tomorrow'
                              : 'Submit my answer'}
                        </span>
                      </button>
                    </form>
                  ) : (
                    <div className="space-y-3">
                      {/* Verdict banner using words and icons */}
                      <div
                        role="status"
                        className={
                          'p-3.5 rounded-xl border space-y-2 ' +
                          (scenarioResult.verdict === 'strong'
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                            : scenarioResult.verdict === 'good'
                              ? 'bg-[var(--warning-bg)] border-[var(--warning-border)] text-[var(--warning-text)]'
                              : 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger-text)]')
                        }
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-sm font-bold">
                            {scenarioResult.verdict === 'strong' ? (
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                            ) : scenarioResult.verdict === 'good' ? (
                              <Check className="w-4 h-4 shrink-0" />
                            ) : (
                              <AlertCircle className="w-4 h-4 shrink-0" />
                            )}
                            <span>
                              {scenarioResult.verdict === 'strong'
                                ? 'Strong answer'
                                : scenarioResult.verdict === 'good'
                                  ? 'Good answer'
                                  : 'Keep practising'}
                            </span>
                          </span>
                          <span className="text-xs font-bold tabular-nums">
                            +{scenarioResult.pointsEarned}{' '}
                            {scenarioResult.pointsEarned === 1 ? 'point' : 'points'}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                          {scenarioResult.feedback}
                        </p>
                        {scenarioResult.tip && (
                          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                            Tip: {scenarioResult.tip}
                          </p>
                        )}
                      </div>

                      {/* 3-point rubric checklist */}
                      <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-2">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                          Checklist
                        </p>
                        <ul className="space-y-2">
                          {scenarioResult.rubric.map((point, idx) => {
                            const hit = Boolean(scenarioResult.covered[idx]);
                            return (
                              <li key={idx} className="flex items-start gap-2 text-xs leading-snug">
                                <span
                                  className={
                                    'mt-0.5 inline-flex items-center justify-center w-4 h-4 rounded-full shrink-0 ' +
                                    (hit
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                      : 'bg-[var(--danger-bg)] text-[var(--danger-text)]')
                                  }
                                  aria-label={hit ? 'Covered' : 'Missed'}
                                >
                                  {hit ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}
                                </span>
                                <span className="text-[var(--text-primary)] break-words">
                                  {point}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </div>

                      {/* Collapsible model answer */}
                      <div className="rounded-xl border border-[var(--border-subtle)] overflow-hidden">
                        <button
                          type="button"
                          aria-expanded={showModelAnswer}
                          onClick={() => setShowModelAnswer((v) => !v)}
                          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs font-semibold text-[var(--text-primary)] bg-[var(--bg-surface-muted)] hover:bg-[var(--bg-surface)] min-h-[40px]"
                        >
                          <span>See a model answer</span>
                          {showModelAnswer ? (
                            <ChevronUp className="w-4 h-4 shrink-0" />
                          ) : (
                            <ChevronDown className="w-4 h-4 shrink-0" />
                          )}
                        </button>
                        {showModelAnswer && (
                          <div className="px-3.5 py-3 text-xs leading-relaxed text-[var(--text-secondary)] bg-[var(--bg-surface)] border-t border-[var(--border-subtle)] whitespace-pre-wrap break-words">
                            {scenarioResult.modelAnswer}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={generatingScenario || status.remaining <= 0}
                        onClick={() => void fetchNextScenario()}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px]"
                      >
                        {status.remaining <= 0
                          ? 'Daily tutor limit reached — back tomorrow'
                          : 'Next scenario'}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] space-y-3 text-center">
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Read a short made-up trading case file and explain what you would do and why. Practice does not affect your official progress or quiz score.
                  </p>
                  <button
                    type="button"
                    disabled={generatingScenario || status.remaining <= 0}
                    onClick={() => void fetchNextScenario()}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px]"
                  >
                    {status.remaining <= 0
                      ? 'Daily tutor limit reached — back tomorrow'
                      : scenarioSummary.attempts > 0
                        ? 'Next scenario'
                        : 'Start scenario'}
                  </button>
                </div>
              )}

              {scenarioError && (
                <p
                  role="alert"
                  className="text-xs text-[var(--danger-text)] bg-[var(--danger-bg)] border border-[var(--danger-border)] rounded-lg px-3 py-2"
                >
                  {scenarioError}
                </p>
              )}

              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                Practice with made-up situations. Not trading signals or financial advice.
              </p>
            </div>
          )}

          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            Education only, not financial advice. The AI can make mistakes: check it against your lesson.
          </p>
        </div>
      )}
    </section>
  );
}
