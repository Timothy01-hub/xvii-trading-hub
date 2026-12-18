import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Bookmark,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Flame,
  Lock,
  MapPin,
  Play,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { ThemeToggle } from '../ThemeToggle';
import { CertificatePrintModal } from '../CertificatePrintModal';
import { MemberBillingPanel } from './MemberBillingPanel';
import { MemberLearningPanel } from './MemberLearningPanel';
import { MemberSignalsPanel } from './MemberSignalsPanel';
import type {
  CourseCertificateRecord,
  DeletionRequestRecord,
  LessonsHomeResponse,
  UserProfile,
} from '../../types/foundation';

interface MemberDashboardProps {
  user: UserProfile;
  activeTab: string;
  onUserUpdated: (u: UserProfile) => void;
  onOpenLegal: (type: 'terms' | 'privacy' | 'refund') => void;
  onNavigate?: (tab: string) => void;
  refreshSignalNonce?: number;
}

export function MemberDashboard({
  user,
  activeTab,
  onUserUpdated,
  onOpenLegal,
  onNavigate,
  refreshSignalNonce = 0,
}: MemberDashboardProps) {
  const [deletions, setDeletions] = useState<DeletionRequestRecord[]>([]);
  const [deletionReason, setDeletionReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [checkingLoc, setCheckingLoc] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Prompt 3 home learning cards state
  const [learningHome, setLearningHome] = useState<LessonsHomeResponse | null>(null);
  const [lessonJumpTarget, setLessonJumpTarget] = useState<{ courseId?: string | null; lessonId?: string | null }>({});
  const [certPreview, setCertPreview] = useState<CourseCertificateRecord | null>(null);
  const [savingLowData, setSavingLowData] = useState(false);

  const loadMemberData = useCallback(async () => {
    try {
      const [delRes, homeRes] = await Promise.all([
        apiFetch<{ requests: DeletionRequestRecord[] }>('/api/privacy/deletion-requests'),
        apiFetch<LessonsHomeResponse>('/api/lessons/home'),
      ]);
      setDeletions(delRes.requests);
      setLearningHome(homeRes);
    } catch {
      // fail in isolation without blocking other sections
    }
  }, []);

  useEffect(() => {
    loadMemberData();
  }, [loadMemberData, activeTab]);

  const jumpToLesson = (lessonId: string, courseId?: string) => {
    setLessonJumpTarget({ lessonId, courseId });
    onNavigate?.('lessons');
  };

  const handleToggleLowData = async () => {
    const next = !user.lowDataMode;
    setSavingLowData(true);
    try {
      await apiFetch('/api/profile/low-data-mode', {
        method: 'PUT',
        body: { lowDataMode: next },
      });
      onUserUpdated({ ...user, lowDataMode: next });
      setMessage(next ? 'Low Data Mode enabled (360p default, no autoplay).' : 'Standard video quality restored.');
    } catch {
      onUserUpdated({ ...user, lowDataMode: next });
    } finally {
      setSavingLowData(false);
    }
  };

  const handleRunLocationCheck = () => {
    setError(null);
    setMessage(null);
    if (!navigator.geolocation) {
      setError('Location services are unavailable in this browser.');
      return;
    }
    setCheckingLoc(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const res = await apiFetch<{ user: UserProfile }>('/api/location/check', {
            method: 'POST',
            body: { lat: pos.coords.latitude, lng: pos.coords.longitude },
          });
          onUserUpdated(res.user);
          setMessage('Session location re-verified.');
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to verify location.');
        } finally {
          setCheckingLoc(false);
        }
      },
      () => {
        setCheckingLoc(false);
        setError('Location permission was declined.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleSubmitDeletion = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (deletionReason.trim().length < 10) {
      setError('Please describe your deletion request (at least 10 characters).');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch('/api/privacy/deletion-requests', {
        method: 'POST',
        body: { reason: deletionReason.trim() },
      });
      setDeletionReason('');
      setMessage('Your data deletion request has been submitted for Admin review.');
      await loadMemberData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit deletion request.');
    } finally {
      setSubmitting(false);
    }
  };

  const sub = user.subscription;
  const subscriptionsEnforced = user.subscriptionsEnforced !== false;
  const isBlocked = subscriptionsEnforced && Boolean(user.membership?.isBlockedByTrial);
  const currentPlanLabel = sub ? sub.planName : user.membership?.tierName || 'Free Trial (30 Days)';
  const currentDaysLeft = sub ? sub.daysRemaining : user.membership?.daysRemaining ?? 30;
  const currentStatusLabel = sub ? sub.status : user.membership?.status || 'trialing';

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3.5 rounded-lg bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger-text)] text-sm">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent-text)] text-sm">
          {message}
        </div>
      )}

      {activeTab === 'overview' && (
        isBlocked ? (
          <div className="max-w-2xl mx-auto bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 sm:p-8 space-y-5">
            <div className="w-11 h-11 rounded-lg bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-xl font-bold text-[var(--text-primary)]">
                {sub ? 'Your Paid Membership Has Expired' : 'Your 30-Day Free Trial Has Ended'}
              </h2>
              <p className="text-sm text-[var(--text-secondary)] mt-1.5 leading-relaxed">
                Paid lessons and member perks are paused until you activate or renew a Standard or Premium plan via Airtel Money or MTN Mobile Money. Free Preview lessons remain open in the course catalogue, and all your completed lessons, quiz scores, and private notes remain saved.
              </p>
            </div>
            <div className="p-4 rounded-lg bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] text-xs font-mono text-[var(--text-secondary)] space-y-1">
              <p>Membership Status: {currentStatusLabel.toUpperCase()}</p>
              <p>
                Saved Progress: {learningHome?.completedLessonsCount ?? 0} lessons completed ·{' '}
                {learningHome?.streakDays ?? 0} day streak
              </p>
              <p>
                Ended:{' '}
                {sub
                  ? new Date(sub.endDate).toLocaleDateString()
                  : user.membership
                    ? new Date(user.membership.trialEndAt).toLocaleDateString()
                    : '—'}
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => onNavigate?.('pricing')}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
              >
                Choose a Plan & Renew Now
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate?.('lessons')}
                className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
              >
                View Course Catalogue
              </button>
              <button
                type="button"
                onClick={() => onNavigate?.('history')}
                className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] min-h-[44px]"
              >
                Payment History & Receipts
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Welcome, {user.fullName}</h2>
                <p className="text-sm text-[var(--text-secondary)] mt-1">
                  Verified Member · NRC {user.nrcNumber || 'Verified'} · Zambia Regional Access Active
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate?.('lessons')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px] shrink-0"
              >
                <BookOpen className="w-4 h-4" />
                Browse All Courses
              </button>
            </div>

            {subscriptionsEnforced && sub?.status === 'grace' && (
              <div className="p-4 rounded-xl bg-[var(--warning-bg)] border border-[var(--warning-border)] text-[var(--warning-text)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold">Membership in Grace Period ({sub.graceDaysRemaining} day(s) left)</p>
                    <p className="text-xs mt-0.5">
                      Renew via Airtel Money or MTN Money before{' '}
                      {sub.graceEndDate ? new Date(sub.graceEndDate).toLocaleDateString() : 'expiry'} to prevent access lock.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate?.('pricing')}
                  className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[40px] shrink-0"
                >
                  Renew Now
                </button>
              </div>
            )}

            {/* TOP METRICS: MEMBERSHIP + LEARNING STREAK + IDENTITY + REGION */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
                  <CalendarClock className="w-4 h-4 text-[var(--accent-text)]" />
                  <span>Current Membership</span>
                </div>
                <p className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
                  {currentDaysLeft} days left
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  {currentPlanLabel} · <span className="capitalize">{currentStatusLabel}</span>
                </p>
              </div>

              <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
                  <Flame className="w-4 h-4 text-[var(--accent-text)]" />
                  <span>Learning Streak</span>
                </div>
                <p className="text-2xl font-bold font-mono tabular-nums text-[var(--text-primary)]">
                  {learningHome?.streakDays ?? 0} day{learningHome?.streakDays === 1 ? '' : 's'}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  {learningHome?.completedLessonsCount ?? 0} lesson(s) completed
                </p>
              </div>

              <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent-text)]" />
                  <span>Identity Status</span>
                </div>
                <p className="text-2xl font-bold text-[var(--text-primary)] capitalize">{user.kycStatus}</p>
                <p className="text-xs text-[var(--text-muted)] font-mono">{user.phoneNumber}</p>
              </div>

              <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
                  <MapPin className="w-4 h-4 text-[var(--accent-text)]" />
                  <span>Session Region</span>
                </div>
                <p className="text-2xl font-bold text-[var(--text-primary)] capitalize">{user.locationStatus}</p>
                <p className="text-xs text-[var(--text-muted)] truncate">{user.locationReason || 'Verified'}</p>
              </div>
            </div>

            {/* HOME DASHBOARD LEARNING CARDS: CONTINUE LEARNING & RECOMMENDED NEXT LESSON */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4 flex flex-col justify-between">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)] uppercase tracking-wider">
                    <Play className="w-4 h-4" />
                    <span>Continue Learning</span>
                  </div>
                  {learningHome?.continueLearning ? (
                    <>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                        {learningHome.continueLearning.lessonTitle}
                      </h3>
                      <p className="text-xs text-[var(--text-muted)] font-mono">
                        {learningHome.continueLearning.courseTitle} · {learningHome.continueLearning.level}
                      </p>
                    </>
                  ) : (
                    <>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                        Start Your Forex Foundations Journey
                      </h3>
                      <p className="text-sm text-[var(--text-secondary)]">
                        Open the course catalogue to begin your first lesson and track your study streak.
                      </p>
                    </>
                  )}
                </div>

                <div>
                  {learningHome?.continueLearning ? (
                    <button
                      type="button"
                      onClick={() =>
                        jumpToLesson(learningHome.continueLearning!.lessonId, learningHome.continueLearning!.courseId)
                      }
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
                    >
                      Resume Lesson
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onNavigate?.('lessons')}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold hover:bg-[var(--accent-hover)] min-h-[44px]"
                    >
                      Explore Courses
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </section>

              <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4 flex flex-col justify-between">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)] uppercase tracking-wider">
                    <Sparkles className="w-4 h-4" />
                    <span>Recommended Next Lesson</span>
                  </div>
                  {learningHome?.recommendedNext ? (
                    <>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                        {learningHome.recommendedNext.lessonTitle}
                      </h3>
                      <p className="text-xs text-[var(--text-muted)] font-mono">
                        {learningHome.recommendedNext.courseTitle} · {learningHome.recommendedNext.moduleTitle} ·{' '}
                        {learningHome.recommendedNext.estimatedMinutes} min
                        {learningHome.recommendedNext.isFreePreview ? ' · Free Preview' : ''}
                      </p>
                    </>
                  ) : (
                    <>
                      <h3 className="font-display text-lg font-bold text-[var(--text-primary)]">
                        All Available Lessons Completed
                      </h3>
                      <p className="text-sm text-[var(--text-secondary)]">
                        Revisit any course to review notes, retake checkpoint quizzes, or download your certificate.
                      </p>
                    </>
                  )}
                </div>

                <div>
                  {learningHome?.recommendedNext ? (
                    learningHome.recommendedNext.hasAccess || !subscriptionsEnforced ? (
                      <button
                        type="button"
                        onClick={() =>
                          jumpToLesson(learningHome.recommendedNext!.lessonId, learningHome.recommendedNext!.courseId)
                        }
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs font-semibold text-[var(--text-primary)] hover:opacity-90 min-h-[44px]"
                      >
                        Start Recommended Lesson
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onNavigate?.('pricing')}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold min-h-[44px]"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Upgrade Plan to Unlock
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => onNavigate?.('lessons')}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold text-[var(--text-primary)] min-h-[44px]"
                    >
                      Open Curriculum
                    </button>
                  )}
                </div>
              </section>
            </div>

            {/* RECENT ACTIVITY + BOOKMARKS / CERTIFICATES */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-3">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Recent Activity</h3>
                {!learningHome || learningHome.recentActivity.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    No lesson activity recorded yet. Start a lesson to track your learning history.
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {learningHome.recentActivity.map((act) => (
                      <button
                        key={`${act.lessonId}-${act.lastAccessedAt}`}
                        type="button"
                        onClick={() => jumpToLesson(act.lessonId, act.courseId)}
                        className="w-full py-2.5 text-left flex items-center justify-between gap-3 hover:opacity-80"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[var(--text-primary)] truncate">{act.lessonTitle}</p>
                          <p className="text-xs text-[var(--text-muted)] truncate">
                            {act.courseTitle} · {new Date(act.lastAccessedAt).toLocaleDateString()}
                          </p>
                        </div>
                        <span className="text-xs font-mono text-[var(--accent-text)] shrink-0">
                          {act.isCompleted ? 'Completed' : 'In Progress'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-5 space-y-4">
                <div className="space-y-2">
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">Bookmarks & Certificates</h3>
                  {learningHome?.certificates && learningHome.certificates.length > 0 && (
                    <div className="space-y-2 pb-2">
                      {learningHome.certificates.map((cert) => (
                        <div
                          key={cert.id}
                          className="p-3 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-[var(--accent-text)] flex items-center gap-1.5 truncate">
                              <Award className="w-4 h-4 shrink-0" />
                              {cert.courseTitle}
                            </p>
                            <p className="text-[11px] font-mono text-[var(--text-secondary)]">
                              {cert.certificateNumber}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setCertPreview(cert)}
                            className="px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-semibold shrink-0"
                          >
                            PDF
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {learningHome?.bookmarks && learningHome.bookmarks.length > 0 ? (
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {learningHome.bookmarks.map((bm) => (
                        <button
                          key={bm.lessonId}
                          type="button"
                          onClick={() => jumpToLesson(bm.lessonId, bm.courseId)}
                          className="w-full py-2 text-left flex items-center justify-between gap-2 hover:opacity-80"
                        >
                          <span className="text-xs font-medium text-[var(--text-primary)] flex items-center gap-1.5 truncate">
                            <Bookmark className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                            {bm.lessonTitle}
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)] shrink-0">{bm.courseTitle}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--text-muted)]">
                      Bookmark any lesson inside the player to pin quick revision links here.
                    </p>
                  )}
                </div>

                <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap gap-3 text-xs text-[var(--text-muted)]">
                  <button type="button" onClick={() => onOpenLegal('terms')} className="text-[var(--accent-text)] font-medium underline">
                    Terms & Forex Risk Warning
                  </button>
                  <span aria-hidden="true">·</span>
                  <button type="button" onClick={() => onOpenLegal('privacy')} className="text-[var(--accent-text)] font-medium underline">
                    Privacy & KYC Retention Notice
                  </button>
                  <span aria-hidden="true">·</span>
                  <button type="button" onClick={() => onOpenLegal('refund')} className="text-[var(--accent-text)] font-medium underline">
                    Refund & Cancellation Policy
                  </button>
                </div>
              </section>
            </div>
          </div>
        )
      )}

      {activeTab === 'signals' && (
        <MemberSignalsPanel
          user={user}
          onUserUpdated={onUserUpdated}
          onNavigate={onNavigate}
          refreshSignalNonce={refreshSignalNonce}
        />
      )}

      {activeTab === 'lessons' && (
        <MemberLearningPanel
          user={user}
          onUserUpdated={onUserUpdated}
          onNavigate={onNavigate}
          initialCourseId={lessonJumpTarget.courseId}
          initialLessonId={lessonJumpTarget.lessonId}
          onClearInitialTarget={() => setLessonJumpTarget({})}
        />
      )}

      {(activeTab === 'pricing' || activeTab === 'membership') && (
        <MemberBillingPanel
          user={user}
          section="pricing"
          onUserUpdated={onUserUpdated}
          onOpenLegal={onOpenLegal}
        />
      )}

      {activeTab === 'history' && (
        <MemberBillingPanel
          user={user}
          section="history"
          onUserUpdated={onUserUpdated}
          onOpenLegal={onOpenLegal}
        />
      )}

      {activeTab === 'security' && (
        <div className="space-y-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-[var(--text-primary)]">Settings, Security & Privacy</h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Manage display theme, Low Data Mode for lessons, physical location verification, or data deletion.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-3">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">Display Theme</h3>
              <p className="text-xs text-[var(--text-muted)]">
                Saved to your profile across devices, with local fallback if offline.
              </p>
              <ThemeToggle variant="full" />
            </section>

            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-3">
              <div className="flex items-center gap-2">
                <Wifi className="w-4 h-4 text-[var(--accent-text)]" />
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Mobile Data Saver (Low Data Mode)</h3>
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                Defaults lesson videos to 360p and disables background preloading/autoplay on slower Zambian mobile data connections.
              </p>
              <button
                type="button"
                disabled={savingLowData}
                onClick={handleToggleLowData}
                className={`px-4 py-2.5 rounded-lg border text-xs font-semibold min-h-[44px] ${
                  user.lowDataMode
                    ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent-text)]'
                    : 'border-[var(--border-strong)] text-[var(--text-primary)]'
                }`}
              >
                {user.lowDataMode ? 'Low Data Mode: ON (Click to Turn Off)' : 'Low Data Mode: OFF (Click to Turn On)'}
              </button>
            </section>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-[var(--accent-text)]" />
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Session Location Verification</h3>
              </div>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                Current Status: <strong className="text-[var(--text-primary)] capitalize">{user.locationStatus}</strong>.{' '}
                {user.locationReason}
              </p>
              <button
                type="button"
                disabled={checkingLoc}
                onClick={handleRunLocationCheck}
                className="px-4 py-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] text-xs font-medium text-[var(--text-primary)] hover:opacity-90 min-h-[40px]"
              >
                {checkingLoc ? 'Checking GPS...' : 'Run Location Check Now'}
              </button>
            </section>

            <section className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-[var(--danger-text)]" />
                <h3 className="text-base font-semibold text-[var(--text-primary)]">Request Data Deletion</h3>
              </div>
              <form onSubmit={handleSubmitDeletion} className="space-y-3">
                <textarea
                  rows={3}
                  required
                  value={deletionReason}
                  onChange={(e) => setDeletionReason(e.target.value)}
                  placeholder="Tell our compliance team why you are requesting account & KYC data deletion..."
                  className="w-full p-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)] min-h-[40px]"
                >
                  {submitting ? 'Submitting...' : 'Submit Deletion Request'}
                </button>
              </form>

              {deletions.length > 0 && (
                <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                  <p className="text-xs font-semibold text-[var(--text-secondary)]">Your Deletion Requests</p>
                  {deletions.map((d) => (
                    <div key={d.id} className="text-xs text-[var(--text-muted)] flex items-center justify-between">
                      <span className="truncate">{d.reason}</span>
                      <span className="font-mono text-[var(--text-primary)] ml-2 inline-flex items-center gap-1 shrink-0">
                        <CheckCircle2 className="w-3 h-3 text-[var(--accent-text)]" /> {d.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      <CertificatePrintModal certificate={certPreview} onClose={() => setCertPreview(null)} />
    </div>
  );
}
