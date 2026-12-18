import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  Bookmark,
  BookOpen,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Flag,
  HelpCircle,
  Lock,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Wifi,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { StudyHelperPanel } from './StudyHelperPanel';
import { RichTextBlocks } from '../RichTextBlocks';
import { CertificatePrintModal } from '../CertificatePrintModal';
import { LessonTutorCard } from '../LessonTutorCard';
import { CalloutBlock } from '../CalloutBlock';
import { CandleChartBlock } from '../CandleChartBlock';
import type {
  CatalogueCourseItem,
  CourseCertificateRecord,
  CourseDetailResponse,
  LessonCategoryRecord,
  LessonPlayerResponse,
  QuizFeedbackItem,
  UserProfile,
} from '../../types/foundation';

interface MemberLearningPanelProps {
  user: UserProfile;
  onUserUpdated: (u: UserProfile) => void;
  onNavigate?: (tab: string) => void;
  initialCourseId?: string | null;
  initialLessonId?: string | null;
  onClearInitialTarget?: () => void;
}

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function MemberLearningPanel({
  user,
  onUserUpdated,
  onNavigate,
  initialCourseId,
  initialLessonId,
  onClearInitialTarget,
}: MemberLearningPanelProps) {
  const [view, setView] = useState<'catalogue' | 'course' | 'player'>('catalogue');
  const [categories, setCategories] = useState<LessonCategoryRecord[]>([]);
  const [courses, setCourses] = useState<CatalogueCourseItem[]>([]);
  const [entitlementPlan, setEntitlementPlan] = useState<string>('Checking...');
  const [isExpiredOrBlocked, setIsExpiredOrBlocked] = useState<boolean>(false);
  const subscriptionsEnforced = user.subscriptionsEnforced !== false;
  const showPaywallPrompts = subscriptionsEnforced && isExpiredOrBlocked;

  // Filters & sorting
  const [searchQ, setSearchQ] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [levelFilter, setLevelFilter] = useState('all');
  const [accessFilter, setAccessFilter] = useState('all');
  const [sortBy, setSortBy] = useState('order');

  // Course detail state
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(initialCourseId || null);
  const [courseDetail, setCourseDetail] = useState<CourseDetailResponse | null>(null);
  const [certModal, setCertModal] = useState<CourseCertificateRecord | null>(null);

  // Lesson player state
  const [selectedLessonId, setSelectedLessonId] = useState<string | null>(initialLessonId || null);
  const [playerData, setPlayerData] = useState<LessonPlayerResponse | null>(null);
  const [lockedPrompt, setLockedPrompt] = useState<{ error: string; courseId?: string; courseTitle?: string } | null>(null);

  // Video & Media resilience
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [selectedQuality, setSelectedQuality] = useState<string>(user.lowDataMode ? '360p' : '480p');
  const [mediaErrors, setMediaErrors] = useState<Record<string, boolean>>({});
  const [mediaRetryNonce, setMediaRetryNonce] = useState(0);

  // Notes autosave + offline recovery
  const [noteText, setNoteText] = useState('');
  const [noteStatus, setNoteStatus] = useState<'idle' | 'saving' | 'saved' | 'offline_draft'>('idle');
  const noteTimerRef = useRef<number | null>(null);

  // Quiz state + offline draft recovery
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string[]>>({});
  const [quizSubmitting, setQuizSubmitting] = useState(false);
  const [quizFeedback, setQuizFeedback] = useState<{
    scorePercent: number;
    correctCount: number;
    totalQuestions: number;
    passed: boolean;
    passMarkPercent: number;
    attemptNumber: number;
    feedback: QuizFeedbackItem[];
    certificateNumber?: string | null;
  } | null>(null);
  const [quizError, setQuizError] = useState<string | null>(null);

  // Report modal state
  const [reportOpen, setReportOpen] = useState(false);
  const [reportCategory, setReportCategory] = useState<'factual_error' | 'broken_media' | 'inappropriate' | 'outdated' | 'other'>('factual_error');
  const [reportDetails, setReportDetails] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [togglingLowData, setTogglingLowData] = useState(false);

  useEffect(() => {
    setSelectedQuality(user.lowDataMode ? '360p' : '480p');
  }, [user.lowDataMode]);

  const loadCatalogue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (searchQ.trim()) params.set('q', searchQ.trim());
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      if (levelFilter !== 'all') params.set('level', levelFilter);
      if (accessFilter !== 'all') params.set('access', accessFilter);
      if (sortBy) params.set('sort', sortBy);

      const [catRes, listRes] = await Promise.all([
        apiFetch<{ categories: LessonCategoryRecord[] }>('/api/lessons/categories'),
        apiFetch<{
          courses: CatalogueCourseItem[];
          entitlement: { planName: string; isExpiredOrBlocked: boolean };
        }>(`/api/lessons/catalogue?${params.toString()}`),
      ]);
      setCategories(catRes.categories);
      setCourses(listRes.courses);
      setEntitlementPlan(listRes.entitlement.planName);
      setIsExpiredOrBlocked(listRes.entitlement.isExpiredOrBlocked);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load course catalogue.');
    } finally {
      setLoading(false);
    }
  }, [searchQ, categoryFilter, levelFilter, accessFilter, sortBy]);

  const openCourse = useCallback(async (courseId: string) => {
    setLoading(true);
    setError(null);
    setLockedPrompt(null);
    setSelectedCourseId(courseId);
    try {
      const detail = await apiFetch<CourseDetailResponse>(`/api/lessons/courses/${encodeURIComponent(courseId)}`);
      setCourseDetail(detail);
      setEntitlementPlan(detail.entitlement.planName);
      setIsExpiredOrBlocked(detail.entitlement.isExpiredOrBlocked);
      setView('course');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load course syllabus.');
    } finally {
      setLoading(false);
    }
  }, []);

  const openLesson = useCallback(
    async (lessonId: string) => {
      setLoading(true);
      setError(null);
      setLockedPrompt(null);
      setQuizFeedback(null);
      setQuizError(null);
      setMediaErrors({});
      setSelectedLessonId(lessonId);
      try {
        const res = await apiFetch<LessonPlayerResponse>(`/api/lessons/play/${encodeURIComponent(lessonId)}`);
        setPlayerData(res);
        setSelectedCourseId(res.lesson.courseId);

        // Restore local offline note draft if newer/unsynced
        const draftKey = `xvii_lesson_note_${user.id}_${lessonId}`;
        const localNote = localStorage.getItem(draftKey);
        if (localNote !== null && localNote !== res.note.content) {
          setNoteText(localNote);
          setNoteStatus('offline_draft');
        } else {
          setNoteText(res.note.content || '');
          setNoteStatus('idle');
        }

        // Restore autosaved quiz draft in progress
        if (res.quiz) {
          const quizDraftRaw = localStorage.getItem(`xvii_quiz_draft_${user.id}_${res.quiz.id}`);
          if (quizDraftRaw) {
            try {
              setQuizAnswers(JSON.parse(quizDraftRaw) as Record<string, string[]>);
            } catch {
              setQuizAnswers({});
            }
          } else {
            setQuizAnswers({});
          }
        } else {
          setQuizAnswers({});
        }

        setView('player');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to open this lesson.';
        if (msg.toLowerCase().includes('upgrade') || msg.toLowerCase().includes('expired')) {
          setLockedPrompt({ error: msg, courseId: selectedCourseId || undefined });
        } else {
          setError(msg);
        }
      } finally {
        setLoading(false);
      }
    },
    [user.id, selectedCourseId]
  );

  // Handle deep-link from Member Overview cards
  useEffect(() => {
    if (initialLessonId) {
      openLesson(initialLessonId);
      onClearInitialTarget?.();
    } else if (initialCourseId) {
      openCourse(initialCourseId);
      onClearInitialTarget?.();
    }
  }, [initialLessonId, initialCourseId, openLesson, openCourse, onClearInitialTarget]);

  useEffect(() => {
    if (view === 'catalogue') {
      loadCatalogue();
    }
  }, [view, loadCatalogue]);

  // Periodic time-spent & video position sync while inside Lesson Player
  useEffect(() => {
    if (view !== 'player' || !playerData) return;
    const lessonId = playerData.lesson.id;
    const timer = window.setInterval(() => {
      const pos = videoRef.current ? Math.floor(videoRef.current.currentTime || 0) : undefined;
      apiFetch(`/api/lessons/${encodeURIComponent(lessonId)}/progress`, {
        method: 'POST',
        body: {
          addTimeSeconds: 15,
          ...(pos !== undefined ? { lastPositionSeconds: pos } : {}),
        },
      }).catch(() => {
        // Silent background telemetry fallback
      });
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [view, playerData?.lesson.id]);

  // Seek video to saved resume position on metadata loaded
  useEffect(() => {
    if (view === 'player' && playerData && videoRef.current && playerData.progress.lastPositionSeconds > 3) {
      const el = videoRef.current;
      const onMeta = () => {
        if (el.duration && playerData.progress.lastPositionSeconds < el.duration - 2) {
          el.currentTime = playerData.progress.lastPositionSeconds;
        }
      };
      el.addEventListener('loadedmetadata', onMeta, { once: true });
      return () => el.removeEventListener('loadedmetadata', onMeta);
    }
  }, [view, playerData?.lesson.id, playerData?.progress.lastPositionSeconds]);

  const handleToggleLowDataMode = async () => {
    const next = !user.lowDataMode;
    setTogglingLowData(true);
    try {
      await apiFetch('/api/profile/low-data-mode', {
        method: 'PUT',
        body: { lowDataMode: next },
      });
      onUserUpdated({ ...user, lowDataMode: next });
      setToast(next ? 'Low Data Mode enabled (defaults video to 360p, skips autoplay).' : 'Standard media quality restored.');
    } catch {
      onUserUpdated({ ...user, lowDataMode: next });
    } finally {
      setTogglingLowData(false);
    }
  };

  const handleNoteChange = (val: string) => {
    setNoteText(val);
    if (!playerData) return;
    const lessonId = playerData.lesson.id;
    const draftKey = `xvii_lesson_note_${user.id}_${lessonId}`;
    localStorage.setItem(draftKey, val);
    setNoteStatus('saving');

    if (noteTimerRef.current) window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(async () => {
      try {
        await apiFetch(`/api/lessons/${encodeURIComponent(lessonId)}/note`, {
          method: 'PUT',
          body: { content: val },
        });
        setNoteStatus('saved');
      } catch {
        setNoteStatus('offline_draft');
      }
    }, 800);
  };

  const handleToggleComplete = async () => {
    if (!playerData) return;
    const next = !playerData.progress.isCompleted;
    setError(null);
    try {
      const res = await apiFetch<{
        isCompleted: boolean;
        certificateIssuedNow: boolean;
        certificateNumber: string | null;
      }>(`/api/lessons/${encodeURIComponent(playerData.lesson.id)}/progress`, {
        method: 'POST',
        body: {
          isCompleted: next,
          lastPositionSeconds: videoRef.current ? Math.floor(videoRef.current.currentTime || 0) : playerData.progress.lastPositionSeconds,
        },
      });
      setPlayerData((prev) =>
        prev ? { ...prev, progress: { ...prev.progress, isCompleted: res.isCompleted } } : null
      );
      if (res.certificateIssuedNow) {
        setToast(`Congratulations! Course completed — Certificate ${res.certificateNumber} issued.`);
      } else {
        setToast(res.isCompleted ? 'Lesson marked complete.' : 'Lesson marked incomplete.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save progress. Please retry.');
    }
  };

  const handleToggleBookmark = async () => {
    if (!playerData) return;
    try {
      const res = await apiFetch<{ isBookmarked: boolean }>(
        `/api/lessons/${encodeURIComponent(playerData.lesson.id)}/bookmark`,
        { method: 'POST' }
      );
      setPlayerData((prev) => (prev ? { ...prev, isBookmarked: res.isBookmarked } : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update bookmark.');
    }
  };

  const handleQuizOptionChange = (questionId: string, option: string, qType: 'multiple_choice' | 'true_false' | 'multiple_answer') => {
    if (!playerData?.quiz) return;
    setQuizAnswers((prev) => {
      const existing = prev[questionId] || [];
      let nextForQ: string[];
      if (qType === 'multiple_answer') {
        nextForQ = existing.includes(option) ? existing.filter((o) => o !== option) : [...existing, option];
      } else {
        nextForQ = [option];
      }
      const next = { ...prev, [questionId]: nextForQ };
      localStorage.setItem(`xvii_quiz_draft_${user.id}_${playerData.quiz!.id}`, JSON.stringify(next));
      return next;
    });
  };

  const handleSubmitQuiz = async () => {
    if (!playerData?.quiz) return;
    setQuizSubmitting(true);
    setQuizError(null);
    try {
      const res = await apiFetch<{
        scorePercent: number;
        correctCount: number;
        totalQuestions: number;
        passed: boolean;
        passMarkPercent: number;
        attemptNumber: number;
        feedback: QuizFeedbackItem[];
        certificateNumber?: string | null;
      }>(`/api/lessons/quizzes/${encodeURIComponent(playerData.quiz.id)}/submit`, {
        method: 'POST',
        body: { answers: quizAnswers },
      });
      setQuizFeedback(res);
      localStorage.removeItem(`xvii_quiz_draft_${user.id}_${playerData.quiz.id}`);
      // Refresh attempts history & completion status
      await openLesson(playerData.lesson.id);
      setQuizFeedback(res);
      if (res.certificateNumber) {
        setToast(`Passed quiz and completed course! Certificate ${res.certificateNumber} is ready.`);
      }
    } catch (err) {
      setQuizError(err instanceof Error ? err.message : 'Failed to save quiz attempt. Your answers remain saved — please retry.');
    } finally {
      setQuizSubmitting(false);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!playerData) return;
    setReportSubmitting(true);
    setError(null);
    try {
      await apiFetch(`/api/lessons/${encodeURIComponent(playerData.lesson.id)}/report`, {
        method: 'POST',
        body: { reasonCategory: reportCategory, details: reportDetails.trim() },
      });
      setReportOpen(false);
      setReportDetails('');
      setToast('Thank you — your report has been queued for our curriculum team.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setReportSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm flex items-center justify-between gap-3">
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)} className="text-xs underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => (view === 'catalogue' ? loadCatalogue() : view === 'course' && selectedCourseId ? openCourse(selectedCourseId) : selectedLessonId ? openLesson(selectedLessonId) : null)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--danger-border)] text-xs font-semibold shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {showPaywallPrompts && lockedPrompt && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                Lesson Locked · Upgrade Plan to Continue
              </h3>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{lockedPrompt.error}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => onNavigate?.('pricing')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
            >
              <Sparkles className="w-4 h-4" />
              Upgrade Plan
            </button>
            <button
              type="button"
              onClick={() => setLockedPrompt(null)}
              className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-sm font-medium text-[var(--text-primary)] min-h-[44px]"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* VIEW 1: COURSE CATALOGUE                                             */}
      {/* ==================================================================== */}
      {view === 'catalogue' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Courses & Lessons</h2>
              <p className="text-sm text-[var(--text-secondary)] mt-1">
                Active Access: <strong className="text-[var(--text-primary)]">{entitlementPlan}</strong>
                {showPaywallPrompts ? ' · Trial/Subscription expired (progress preserved)' : ''}
              </p>
            </div>
            <button
              type="button"
              disabled={togglingLowData}
              onClick={handleToggleLowDataMode}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border text-xs font-semibold min-h-[44px] transition-colors ${
                user.lowDataMode
                  ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)]'
              }`}
            >
              <Wifi className="w-4 h-4" />
              Low Data Mode: {user.lowDataMode ? 'ON (360p)' : 'OFF'}
            </button>
          </div>

          {showPaywallPrompts && (
            <div className="bg-[var(--warning-bg)] border border-[var(--warning-border)] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Lock className="w-5 h-5 text-[var(--warning-text)] shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-[var(--warning-text)]">
                    Your membership or 30-day free trial has expired
                  </p>
                  <p className="text-xs text-[var(--warning-text)] mt-0.5">
                    Free Preview lessons remain open. All your saved lesson progress, quiz scores, and private notes remain intact — renew to unlock paid courses.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate?.('pricing')}
                className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[44px] shrink-0"
              >
                Upgrade Plan
              </button>
            </div>
          )}

          {/* SEARCH & FILTER BAR */}
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="sm:col-span-2 relative">
              <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search courses, strategies, topics..."
                className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] min-h-[44px]"
              />
            </div>

            <select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] min-h-[44px]"
            >
              <option value="all">All Categories</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by level"
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value)}
              className="px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] min-h-[44px]"
            >
              <option value="all">All Levels</option>
              <option value="Beginner">Beginner</option>
              <option value="Intermediate">Intermediate</option>
              <option value="Advanced">Advanced</option>
            </select>

            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Filter free or premium"
                value={accessFilter}
                onChange={(e) => setAccessFilter(e.target.value)}
                className="px-2.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[44px]"
              >
                <option value="all">All Tiers</option>
                <option value="free">Free Preview</option>
                <option value="premium">Premium</option>
              </select>
              <select
                aria-label="Sort courses"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="px-2.5 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] min-h-[44px]"
              >
                <option value="order">Recommended</option>
                <option value="newest">Newest</option>
                <option value="title">Title A–Z</option>
                <option value="duration">Duration</option>
              </select>
            </div>
          </div>

          {/* COURSE LIST */}
          {loading && courses.length === 0 ? (
            <div className="p-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl text-center text-sm text-[var(--text-muted)]">
              Loading trading curriculum...
            </div>
          ) : courses.length === 0 ? (
            <div className="p-8 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl text-center text-sm text-[var(--text-muted)]">
              No courses matched your current search or filter settings.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {courses.map((course) => (
                <article
                  key={course.id}
                  className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden flex flex-col justify-between"
                >
                  {course.coverImageUrl && (
                    <img
                      src={course.coverImageUrl}
                      alt={course.title}
                      loading="lazy"
                      className="w-full h-40 object-cover border-b border-[var(--border-subtle)]"
                    />
                  )}
                  <div className="p-5 space-y-4 flex-1 flex flex-col justify-between">
                    <div className="space-y-2">
                      <p className="text-xs font-mono text-[var(--text-muted)]">
                        {course.categoryName} · {course.level} · {course.estimatedDurationMinutes} min · {course.language}
                      </p>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">{course.title}</h3>
                      <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{course.description}</p>
                      {course.tags.length > 0 && (
                        <p className="text-xs text-[var(--text-muted)] font-mono">
                          Topics: {course.tags.join(' · ')}
                        </p>
                      )}
                    </div>

                    <div className="space-y-3 pt-2">
                      {/* Progress bar */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[var(--text-muted)]">
                            {course.completedLessons}/{course.totalLessons} lessons completed
                          </span>
                          <span className="font-mono font-semibold text-[var(--text-primary)]">
                            {course.progressPercent}%
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--accent-primary)] transition-all"
                            style={{ width: `${course.progressPercent}%` }}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {course.hasFullAccess ||
                        !subscriptionsEnforced ||
                        (course.totalLessons > 0 &&
                          course.freePreviewCount === course.totalLessons &&
                          course.hasPreviewAccess) ? (
                          <button
                            type="button"
                            onClick={() => openCourse(course.id)}
                            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
                          >
                            <BookOpen className="w-4 h-4" />
                            {course.completedLessons > 0 ? 'Continue Course' : 'Open Syllabus'}
                          </button>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2 w-full justify-between">
                            <button
                              type="button"
                              onClick={() => openCourse(course.id)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
                            >
                              {course.hasPreviewAccess ? 'View Syllabus & Free Preview' : 'View Locked Syllabus'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onNavigate?.('pricing')}
                              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
                            >
                              <Lock className="w-3.5 h-3.5" />
                              Upgrade Plan
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* VIEW 2: COURSE SYLLABUS & PROGRESS PAGE                              */}
      {/* ==================================================================== */}
      {view === 'course' && courseDetail && (
        <div className="space-y-6">
          <button
            type="button"
            onClick={() => setView('catalogue')}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)] hover:underline min-h-[36px]"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Course Catalogue
          </button>

          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
              <div className="space-y-2 max-w-2xl">
                <p className="text-xs font-mono text-[var(--text-muted)]">
                  {courseDetail.course.categoryName} · {courseDetail.course.level} · {courseDetail.course.estimatedDurationMinutes} min · {courseDetail.course.language}
                </p>
                <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">
                  {courseDetail.course.title}
                </h2>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  {courseDetail.course.description}
                </p>
              </div>

              {courseDetail.certificate ? (
                <button
                  type="button"
                  onClick={() => setCertModal(courseDetail.certificate)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px] shrink-0"
                >
                  <Award className="w-4 h-4" />
                  Download Certificate (PDF)
                </button>
              ) : subscriptionsEnforced &&
                courseDetail.entitlement.isExpiredOrBlocked &&
                courseDetail.modules.some((m) => m.lessons.some((l) => !l.hasAccess)) ? (
                <button
                  type="button"
                  onClick={() => onNavigate?.('pricing')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px] shrink-0"
                >
                  <Lock className="w-4 h-4" />
                  Upgrade Plan to Unlock
                </button>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--text-secondary)] font-medium">
                  Course Completion: {courseDetail.course.completedLessons} of {courseDetail.course.totalLessons} lessons
                </span>
                <span className="font-mono font-bold text-[var(--text-primary)]">
                  {courseDetail.course.progressPercent}%
                </span>
              </div>
              <div className="h-2.5 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                <div
                  className="h-full bg-[var(--accent-primary)] transition-all"
                  style={{ width: `${courseDetail.course.progressPercent}%` }}
                />
              </div>
            </div>
          </section>

          <div className="space-y-4">
            {courseDetail.modules.map((mod, mIdx) => (
              <section key={mod.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]">
                  <p className="text-xs font-mono text-[var(--text-muted)]">Module {mIdx + 1}</p>
                  <h3 className="font-display text-base font-bold text-[var(--text-primary)]">{mod.title}</h3>
                  {mod.description && <p className="text-xs text-[var(--text-secondary)] mt-0.5">{mod.description}</p>}
                </div>

                <div className="divide-y divide-[var(--border-subtle)]">
                  {mod.lessons.map((lesson, lIdx) => (
                    <div key={lesson.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2">
                          {lesson.isCompleted ? (
                            <CheckCircle2 className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                          ) : lesson.hasAccess || !subscriptionsEnforced ? (
                            <Play className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                          ) : (
                            <Lock className="w-4 h-4 text-[var(--warning-text)] shrink-0" />
                          )}
                          <h4 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                            {mIdx + 1}.{lIdx + 1} {lesson.title}
                          </h4>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)]">{lesson.summary}</p>
                        <p className="text-[11px] font-mono text-[var(--text-muted)]">
                          {lesson.estimatedMinutes} min
                          {lesson.isFreePreview ? ' · Free Preview' : ''}
                          {lesson.isBookmarked ? ' · Bookmarked' : ''}
                          {lesson.lastPositionSeconds > 0 && !lesson.isCompleted
                            ? ` · Resume at ${formatSeconds(lesson.lastPositionSeconds)}`
                            : ''}
                        </p>
                      </div>

                      {lesson.hasAccess || !subscriptionsEnforced ? (
                        <button
                          type="button"
                          onClick={() => openLesson(lesson.id)}
                          className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px] shrink-0"
                        >
                          {lesson.isCompleted
                            ? 'Review Lesson'
                            : lesson.lastPositionSeconds > 0
                              ? 'Resume Lesson'
                              : 'Start Lesson'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onNavigate?.('pricing')}
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px] shrink-0"
                        >
                          <Lock className="w-3.5 h-3.5 text-[var(--warning-text)]" />
                          Upgrade Plan
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* VIEW 3: LESSON PLAYER                                                */}
      {/* ==================================================================== */}
      {view === 'player' && playerData && (
        <div className="space-y-6">
          {/* TOP CONTROLS BAR */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => openCourse(playerData.lesson.courseId)}
              className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)] hover:underline min-h-[36px]"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to {playerData.lesson.courseTitle}
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleToggleBookmark}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium min-h-[40px] ${
                  playerData.isBookmarked
                    ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                    : 'border-[var(--border-strong)] text-[var(--text-primary)]'
                }`}
              >
                <Bookmark className="w-3.5 h-3.5" />
                {playerData.isBookmarked ? 'Bookmarked' : 'Bookmark'}
              </button>

              <button
                type="button"
                onClick={handleToggleComplete}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] ${
                  playerData.progress.isCompleted
                    ? 'bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)]'
                    : 'bg-[var(--accent-primary)] text-[var(--text-on-accent)] hover:bg-[var(--accent-hover)]'
                }`}
              >
                <CheckCircle2 className="w-4 h-4" />
                {playerData.progress.isCompleted ? 'Completed' : 'Mark as Complete'}
              </button>

              <button
                type="button"
                onClick={() => setReportOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] min-h-[40px]"
              >
                <Flag className="w-3.5 h-3.5" />
                Report Issue
              </button>
            </div>
          </div>

          {/* LESSON HEADER */}
          <header className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-2">
            <p className="text-xs font-mono text-[var(--text-muted)]">
              {playerData.lesson.moduleTitle} · {playerData.lesson.estimatedMinutes} min · v{playerData.lesson.currentVersion}
              {playerData.lesson.isFreePreview ? ' · Free Preview' : ''}
            </p>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">{playerData.lesson.title}</h2>
            <p className="text-sm text-[var(--text-secondary)]">{playerData.lesson.summary}</p>
          </header>

          {/* TRADING RISK DISCLAIMER BANNER (Developer editable & versioned) */}
          {playerData.tradingDisclaimer && (
            <div className="p-4 rounded-xl bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] flex items-start gap-3 text-xs leading-relaxed">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  Educational Risk Notice · Disclaimer v{playerData.tradingDisclaimer.version}
                </p>
                <p className="mt-0.5">{playerData.tradingDisclaimer.riskWarning}</p>
              </div>
            </div>
          )}

          {/* ORDERED CONTENT BLOCKS */}
          <div className="space-y-5">
            {playerData.lesson.blocks.map((block) => {
              if (block.type === 'rich_text') {
                return (
                  <section key={block.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-3">
                    {block.title && (
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">{block.title}</h3>
                    )}
                    <RichTextBlocks content={block.body || ''} />
                  </section>
                );
              }

              if (block.type === 'callout') {
                return (
                  <CalloutBlock
                    key={block.id}
                    variant={block.variant}
                    title={block.title}
                    body={block.body}
                  />
                );
              }

              if (block.type === 'candle_chart') {
                return (
                  <CandleChartBlock
                    key={block.id}
                    title={block.title}
                    caption={block.caption}
                    description={block.description}
                    chart={block.chart}
                  />
                );
              }

              if (block.type === 'image') {
                const src = block.signedUrl || block.url;
                const isFailed = mediaErrors[block.id] || Boolean(block.mediaError) || !src;
                return (
                  <section key={block.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                    {block.title && <h3 className="text-sm font-semibold text-[var(--text-primary)]">{block.title}</h3>}
                    {isFailed ? (
                      <div className="p-4 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs flex items-center justify-between gap-3">
                        <span>{block.mediaError || 'Unable to load lesson diagram. Please retry.'}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setMediaErrors((m) => ({ ...m, [block.id]: false }));
                            openLesson(playerData.lesson.id);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--danger-border)] font-semibold shrink-0"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Retry
                        </button>
                      </div>
                    ) : (
                      <figure className="space-y-2">
                        <img
                          key={`${block.id}-${mediaRetryNonce}`}
                          src={src}
                          alt={block.alt || block.title || 'Lesson illustration'}
                          loading="lazy"
                          onContextMenu={(e) => e.preventDefault()}
                          onError={() => setMediaErrors((m) => ({ ...m, [block.id]: true }))}
                          className="w-full max-h-[480px] object-contain rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]"
                        />
                        {block.caption && (
                          <figcaption className="text-xs text-[var(--text-muted)] text-center">{block.caption}</figcaption>
                        )}
                      </figure>
                    )}
                  </section>
                );
              }

              if (block.type === 'video') {
                const qualities = block.qualities && block.qualities.length > 0
                  ? block.qualities
                  : block.signedUrl
                    ? [{ label: '480p', url: block.signedUrl }]
                    : [];
                const activeQualityObj =
                  qualities.find((q) => q.label === selectedQuality) || qualities[0];
                const videoSrc = activeQualityObj?.url || block.signedUrl || block.url;
                const isFailed = mediaErrors[block.id] || Boolean(block.mediaError) || !videoSrc;

                return (
                  <section key={block.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        {block.title || 'Lesson Video'}
                      </h3>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-[var(--text-muted)]">Quality:</span>
                        {(['360p', '480p', '720p'] as const).map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => setSelectedQuality(q)}
                            className={`px-2.5 py-1 rounded-md border font-mono ${
                              selectedQuality === q
                                ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)] font-semibold'
                                : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>

                    {isFailed ? (
                      <div className="p-5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <span>{block.mediaError || 'The protected video stream could not be loaded right now.'}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setMediaErrors((m) => ({ ...m, [block.id]: false }));
                            setMediaRetryNonce((n) => n + 1);
                            openLesson(playerData.lesson.id);
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--danger-border)] font-semibold shrink-0"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Retry Stream
                        </button>
                      </div>
                    ) : (
                      <div
                        className="relative rounded-lg overflow-hidden bg-slate-950 border border-[var(--border-subtle)]"
                        onContextMenu={(e) => e.preventDefault()}
                      >
                        <video
                          ref={videoRef}
                          key={`${block.id}-${selectedQuality}-${mediaRetryNonce}`}
                          src={videoSrc}
                          controls
                          autoPlay={false}
                          preload={user.lowDataMode ? 'none' : 'metadata'}
                          controlsList="nodownload noplaybackrate"
                          disablePictureInPicture
                          onContextMenu={(e) => e.preventDefault()}
                          onError={() => setMediaErrors((m) => ({ ...m, [block.id]: true }))}
                          className="w-full max-h-[480px] aspect-video"
                        />
                        {/* Moving faint member watermark deterrent */}
                        <div
                          aria-hidden="true"
                          className="video-watermark-drift pointer-events-none select-none absolute z-10 px-2 py-0.5 text-[11px] font-mono text-white/35 tracking-wider"
                        >
                          {block.watermarkText || `${user.fullName} · ${user.id.slice(0, 8).toUpperCase()}`}
                        </div>
                      </div>
                    )}

                    <p className="text-[11px] text-[var(--text-muted)]">
                      {user.lowDataMode
                        ? 'Low Data Mode active: preloading paused and quality defaulted to 360p.'
                        : 'Private signed stream (expires in 180s). Screen capture deterrent watermark active.'}
                    </p>
                  </section>
                );
              }

              if (block.type === 'pdf') {
                const href = block.signedUrl || block.url;
                return (
                  <section key={block.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <FileText className="w-5 h-5 text-[var(--accent-text)] shrink-0 mt-0.5" />
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">{block.title || 'Lesson Study Guide (PDF)'}</h3>
                        <p className="text-xs text-[var(--text-muted)] mt-0.5">
                          {block.originalFilename || 'Private course handout'}
                          {block.sizeBytes ? ` · ${Math.round(block.sizeBytes / 1024)} KB` : ''}
                        </p>
                        {block.mediaError && <p className="text-xs text-[var(--danger-text)] mt-1">{block.mediaError}</p>}
                      </div>
                    </div>

                    {href && !block.mediaError ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px] shrink-0"
                      >
                        <FileText className="w-4 h-4" />
                        Open / Download PDF (180s link)
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openLesson(playerData.lesson.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--danger-border)] text-xs font-semibold text-[var(--danger-text)] min-h-[40px]"
                      >
                        <RefreshCw className="w-3.5 h-3.5" /> Retry PDF Link
                      </button>
                    )}
                  </section>
                );
              }

              if (block.type === 'external_link') {
                const safeHref = block.url && /^https?:\/\//i.test(block.url) ? block.url : '#';
                return (
                  <section key={block.id} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{block.title || 'External Reference'}</h3>
                      {block.description && <p className="text-xs text-[var(--text-secondary)] mt-0.5">{block.description}</p>}
                    </div>
                    <a
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px] shrink-0"
                    >
                      <ExternalLink className="w-4 h-4" />
                      Open Resource
                    </a>
                  </section>
                );
              }

              return null;
            })}
          </div>

          {/* ASK YOUR AI TUTOR (Per-lesson Workers AI tutor, grounded in lesson blocks + private notes) */}
          <LessonTutorCard lessonId={playerData.lesson.id} />

          {/* LESSON QUIZ (Multiple choice, True/False, Multiple answer + Explanations + History) */}
          {playerData.quiz && (
            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-4">
                <div className="flex items-start gap-2.5">
                  <HelpCircle className="w-5 h-5 text-[var(--accent-text)] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">{playerData.quiz.title}</h3>
                    <p className="text-xs text-[var(--text-muted)] font-mono mt-0.5">
                      Pass mark: {playerData.quiz.passMarkPercent}% ·{' '}
                      {playerData.quiz.maxAttempts === null
                        ? 'Unlimited retakes'
                        : `${playerData.quiz.attempts.length}/${playerData.quiz.maxAttempts} attempts used`}
                    </p>
                  </div>
                </div>
              </div>

              {quizError && (
                <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-xs flex items-center justify-between gap-3">
                  <span>{quizError}</span>
                  <button
                    type="button"
                    onClick={handleSubmitQuiz}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--danger-border)] font-semibold shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Retry Save
                  </button>
                </div>
              )}

              {quizFeedback && (
                <div
                  className={`p-4 rounded-xl border space-y-2 ${
                    quizFeedback.passed
                      ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                      : 'bg-[var(--warning-bg)] border-[var(--warning-border)] text-[var(--warning-text)]'
                  }`}
                >
                  <p className="text-sm font-bold">
                    Attempt #{quizFeedback.attemptNumber}: {quizFeedback.scorePercent}% ({quizFeedback.correctCount}/
                    {quizFeedback.totalQuestions}) — {quizFeedback.passed ? 'Passed' : `Needs ${quizFeedback.passMarkPercent}%`}
                  </p>
                </div>
              )}

              <div className="space-y-5">
                {playerData.quiz.questions.map((q, qIdx) => {
                  const selected = quizAnswers[q.id] || [];
                  const fb = quizFeedback?.feedback.find((f) => f.questionId === q.id);
                  return (
                    <div key={q.id} className="space-y-2.5">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">
                        {qIdx + 1}. {q.prompt}
                        <span className="ml-2 text-xs font-mono text-[var(--text-muted)]">
                          {q.questionType === 'multiple_answer'
                            ? '(Select all that apply)'
                            : q.questionType === 'true_false'
                              ? '(True / False)'
                              : '(Single choice)'}
                        </span>
                      </p>

                      <div className="space-y-2">
                        {q.options.map((opt) => {
                          const checked = selected.includes(opt);
                          return (
                            <label
                              key={opt}
                              className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer text-sm min-h-[44px] ${
                                checked
                                  ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--text-primary)]'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                              }`}
                            >
                              <input
                                type={q.questionType === 'multiple_answer' ? 'checkbox' : 'radio'}
                                name={`q-${q.id}`}
                                checked={checked}
                                onChange={() => handleQuizOptionChange(q.id, opt, q.questionType)}
                                className="accent-[var(--accent-primary)]"
                              />
                              <span>{opt}</span>
                            </label>
                          );
                        })}
                      </div>

                      {fb && (
                        <div
                          className={`p-3 rounded-lg border text-xs leading-relaxed ${
                            fb.isCorrect
                              ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                              : 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger-text)]'
                          }`}
                        >
                          <p className="font-semibold">
                            {fb.isCorrect ? 'Correct' : `Incorrect · Expected: ${fb.correctAnswers.join(', ')}`}
                          </p>
                          {fb.explanation && <p className="mt-0.5">{fb.explanation}</p>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  disabled={
                    quizSubmitting ||
                    (playerData.quiz.maxAttempts !== null &&
                      playerData.quiz.attempts.length >= playerData.quiz.maxAttempts)
                  }
                  onClick={handleSubmitQuiz}
                  className="px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 min-h-[44px]"
                >
                  {quizSubmitting ? 'Grading & Saving...' : 'Submit Quiz Answers'}
                </button>
                <span className="text-xs text-[var(--text-muted)]">In-progress answers autosave locally.</span>
              </div>

              {playerData.quiz.attempts.length > 0 && (
                <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">Score History</p>
                  <div className="space-y-1.5">
                    {playerData.quiz.attempts.map((a) => (
                      <div key={a.id} className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                        <span className="font-mono">
                          Attempt #{a.attemptNumber} · {new Date(a.submittedAt).toLocaleString()}
                        </span>
                        <span
                          className={`font-mono font-semibold ${
                            a.passed ? 'text-[var(--accent-text)]' : 'text-[var(--danger-text)]'
                          }`}
                        >
                          {a.scorePercent}% ({a.correctCount}/{a.totalQuestions}) · {a.passed ? 'PASSED' : 'RETRY'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* PRIVATE NOTES PER LESSON (AUTOSAVED + OFFLINE BACKUP) */}
          <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">Your Private Study Notes</h3>
              <span className="text-xs font-mono text-[var(--text-muted)]">
                {noteStatus === 'saving'
                  ? 'Saving...'
                  : noteStatus === 'saved'
                    ? 'Saved to profile'
                    : noteStatus === 'offline_draft'
                      ? 'Saved offline — retrying sync'
                      : 'Autosaves automatically'}
              </span>
            </div>
            <textarea
              rows={4}
              value={noteText}
              onChange={(e) => handleNoteChange(e.target.value)}
              placeholder="Write your key takeaways, ZMW risk math, or questions to revisit later..."
              className="w-full p-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </section>

          {/* NEXT / PREVIOUS NAVIGATION */}
          <nav className="flex items-center justify-between gap-4 pt-2" aria-label="Lesson sequence navigation">
            {playerData.navigation.prevLesson ? (
              <button
                type="button"
                onClick={() => openLesson(playerData.navigation.prevLesson!.id)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
              >
                <ArrowLeft className="w-4 h-4" />
                <span className="truncate max-w-[180px] sm:max-w-xs">Prev: {playerData.navigation.prevLesson.title}</span>
              </button>
            ) : (
              <div />
            )}

            {playerData.navigation.nextLesson && (
              <button
                type="button"
                onClick={() => openLesson(playerData.navigation.nextLesson!.id)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
              >
                <span className="truncate max-w-[180px] sm:max-w-xs">Next: {playerData.navigation.nextLesson.title}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </nav>
        </div>
      )}

      {/* CONTENT REPORT MODAL */}
      {reportOpen && playerData && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-[var(--bg-surface)] w-full max-w-md rounded-xl border border-[var(--border-subtle)] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[var(--text-primary)]">Report Lesson Content</h3>
              <button type="button" onClick={() => setReportOpen(false)} className="text-[var(--text-muted)] p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitReport} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Issue Type</label>
                <select
                  value={reportCategory}
                  onChange={(e) => setReportCategory(e.target.value as typeof reportCategory)}
                  className="w-full px-3 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                >
                  <option value="factual_error">Factual or calculation error</option>
                  <option value="broken_media">Broken video, PDF, or image</option>
                  <option value="inappropriate">Inappropriate material</option>
                  <option value="outdated">Outdated information</option>
                  <option value="other">Other feedback</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Details</label>
                <textarea
                  rows={3}
                  required
                  value={reportDetails}
                  onChange={(e) => setReportDetails(e.target.value)}
                  placeholder="Describe the error or broken item so staff can review it..."
                  className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReportOpen(false)}
                  className="px-4 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] min-h-[40px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reportSubmitting}
                  className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px]"
                >
                  {reportSubmitting ? 'Submitting...' : 'Submit Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <StudyHelperPanel />
      <CertificatePrintModal certificate={certModal} onClose={() => setCertModal(null)} />
    </div>
  );
}
