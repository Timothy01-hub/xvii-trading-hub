export type RoleSlug = 'developer' | 'admin' | 'staff' | 'member';

export type ThemePreference = 'light' | 'dark' | 'system';

export interface BrandingSettings {
  appName: string;
  appShortName: string;
  logoUrl: string;
  faviconUrl: string;
  updatedAt?: string;
}

export type KycStatus = 'not_started' | 'pending' | 'approved' | 'rejected';

export type MembershipStatus = 'trialing' | 'active' | 'expired' | 'suspended';

export interface PermissionItem {
  id: string;
  code: string;
  module: string;
  name: string;
  description: string;
}

export interface SubscriptionSummary {
  id: string;
  planId: string;
  planSlug: string;
  planName: string;
  billingPeriod: 'trial' | 'monthly' | 'quarterly' | 'yearly';
  status: 'active' | 'grace' | 'expired' | 'cancelled';
  startDate: string;
  endDate: string;
  graceEndDate: string | null;
  daysRemaining: number;
  graceDaysRemaining: number;
  featureFlags: Record<string, boolean | number | string>;
}

export interface ImpersonationInfo {
  active: true;
  actorUserId: string;
  actorName: string;
  startedAt: string;
  expiresAt: string;
}

export interface ImpersonationTarget {
  id: string;
  fullName: string;
  googleEmail: string;
  roleSlug: 'admin' | 'staff' | 'member';
  roleName: string;
  accountStatus: string;
  hasConsent: boolean;
  kycStatus: KycStatus;
  membershipStatus: string | null;
  subscriptionStatus: string | null;
  planName: string | null;
  permissionsCount: number;
  permissions: string[];
}

export interface UserProfile {
  id: string;
  roleSlug: RoleSlug;
  roleName: string;
  fullName: string;
  phoneNumber: string;
  googleEmail: string;
  nrcNumber: string | null;
  accountStatus: 'active' | 'suspended' | 'deleted';
  themePreference: ThemePreference;
  lowDataMode?: boolean;
  accountSizeUsd?: number;
  createdBy: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  permissions: string[];
  hasConsent: boolean;
  kycStatus: KycStatus;
  kycRejectionReason?: string | null;
  membership: {
    tierSlug: string;
    tierName: string;
    status: MembershipStatus;
    trialStartAt: string;
    trialEndAt: string;
    daysRemaining: number;
    isBlockedByTrial: boolean;
  } | null;
  subscription?: SubscriptionSummary | null;
  subscriptionsEnforced?: boolean;
  renewalRemindersCount?: number;
  locationStatus: 'allowed' | 'blocked' | 'gps_required' | 'pending';
  locationReason?: string | null;
  lastLocationCheckId?: string | null;
  impersonation?: ImpersonationInfo | null;
}

export interface LegalDocument {
  id: string;
  docType: 'terms' | 'privacy' | 'refund' | 'trading_disclaimer' | 'signals_disclaimer';
  version: string;
  title: string;
  riskWarning: string;
  content: string;
  isDraftForLegalReview: boolean;
  isCurrent: boolean;
  updatedAt: string;
}

export interface MembershipTier {
  id: string;
  slug: 'free_trial' | 'standard' | 'premium';
  name: string;
  description: string;
  monthlyFeeZmw: number;
  featureFlags: Record<string, boolean | number | string>;
  isActive: boolean;
}

export type BillingPeriod = 'trial' | 'monthly' | 'quarterly' | 'yearly';
export type PaymentMethodType = 'airtel_money' | 'mtn_money' | 'bank_card';
export type PaymentStatusType = 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'expired' | 'refunded';

export interface PlanRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  price: number;
  currency: string;
  billingPeriod: BillingPeriod;
  featureFlags: Record<string, boolean | number | string>;
  isActive: boolean;
  sortOrder: number;
  updatedAt?: string;
}

export interface PaymentSettings {
  activeProvider: 'mock' | 'aggregator';
  aggregatorName: string;
  bankCardEnabled: boolean;
  gracePeriodDays: number;
  taxRatePercent: number;
  platformFeeZmw: number;
  reconcileAfterMinutes: number;
  updatedAt: string;
  mockProviderSimulatedDown?: boolean;
  envConfigured?: {
    hasAggregatorName: boolean;
    hasBaseUrl: boolean;
    hasApiKey: boolean;
    hasApiSecret: boolean;
    hasWebhookSecret: boolean;
  };
}

export interface CheckoutPreview {
  planId: string;
  planName: string;
  currency: string;
  billingPeriod: BillingPeriod;
  baseAmountZmw: number;
  discountAmountZmw: number;
  taxAmountZmw: number;
  feeAmountZmw: number;
  totalAmountZmw: number;
  promoApplied: { code: string; description: string } | null;
  promoError: string | null;
  projectedStartDate: string;
  projectedEndDate: string;
  refundPolicyVersion: string;
  taxRatePercent: number;
}

export interface PaymentRecord {
  id: string;
  reference: string;
  providerReference: string | null;
  userId: string;
  userName?: string;
  userEmail?: string;
  planId: string;
  planName: string;
  billingPeriod: BillingPeriod;
  providerName: string;
  method: PaymentMethodType;
  phoneNumber: string | null;
  baseAmountZmw: number;
  discountAmountZmw: number;
  taxAmountZmw: number;
  feeAmountZmw: number;
  totalAmountZmw: number;
  currency: string;
  status: PaymentStatusType;
  failureReason: string | null;
  refundPolicyVersion: string;
  projectedEndDate: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  isMockSandbox?: boolean;
  instructions?: string;
}

export interface ReceiptRecord {
  id: string;
  receiptNumber: string;
  paymentId: string;
  userId: string;
  planName: string;
  billingPeriod: string;
  paymentMethod: PaymentMethodType;
  phoneNumber: string | null;
  subtotalZmw: number;
  discountZmw: number;
  taxZmw: number;
  feeZmw: number;
  totalZmw: number;
  currency: string;
  periodStart: string;
  periodEnd: string;
  issuedAt: string;
}

export interface RefundRecord {
  id: string;
  paymentId: string;
  paymentReference: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  paymentMethod?: PaymentMethodType;
  phoneNumber?: string | null;
  amountZmw: number;
  currency: string;
  reason: string;
  status: 'requested' | 'approved' | 'rejected' | 'processed' | 'failed';
  providerRefundRef: string | null;
  adminNotes: string | null;
  handledAt: string | null;
  createdAt: string;
}

export interface RenewalNotificationRecord {
  id: string;
  reminderType: '7_days' | '3_days' | '1_day' | 'expiry_day';
  title: string;
  message: string;
  channelStatus: 'queued' | 'sent' | 'dismissed';
  dueDate: string;
  createdAt: string;
}

export interface PromoCodeRecord {
  id: string;
  code: string;
  description: string;
  discountType: 'percent' | 'fixed_zmw';
  discountValue: number;
  maxUses: number;
  timesUsed: number;
  expiresAt: string;
  isActive: boolean;
  createdAt: string;
}

export interface PaymentEventLog {
  id: string;
  paymentId: string | null;
  reference: string | null;
  providerName: string;
  eventType: string;
  signatureValid: boolean;
  rawPayload: string;
  processingResult: string;
  receivedAt: string;
}

export interface ReconciliationLog {
  id: string;
  paymentId: string | null;
  reference: string;
  providerName: string;
  previousStatus: string;
  resolvedStatus: string;
  details: string;
  checkedAt: string;
}

export interface AdminSubscriptionView {
  userId: string;
  fullName: string;
  phoneNumber: string;
  googleEmail: string;
  subscriptionId: string | null;
  status: string;
  planId: string;
  planName: string;
  billingPeriod: BillingPeriod;
  startDate: string | null;
  endDate: string | null;
  graceEndDate: string | null;
  manualNote: string | null;
}

export interface RevenueSummary {
  totals: {
    dailyZmw: number;
    weeklyZmw: number;
    monthlyZmw: number;
    allTimeZmw: number;
    refundedZmw: number;
    pendingCount: number;
    failedCount: number;
    succeededCount: number;
  };
  byPlan: Array<{ label: string; txCount: number; totalZmw: number }>;
  byMethod: Array<{ method: string; txCount: number; totalZmw: number }>;
  dailySeries: Array<{ day: string; totalZmw: number; txCount: number }>;
}

export interface AllowedCountry {
  countryCode: string;
  countryName: string;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  isEnabled: boolean;
}

export interface KycSubmissionRecord {
  id: string;
  userId: string;
  fullName: string;
  phoneNumber: string;
  googleEmail: string;
  nrcNumber: string;
  status: 'pending' | 'approved' | 'rejected';
  rejectionReason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  consentedAt: string;
  consentVersion: string;
}

export interface DeletionRequestRecord {
  id: string;
  userId: string;
  fullName: string;
  phoneNumber: string;
  googleEmail: string;
  reason: string;
  status: 'pending' | 'in_review' | 'completed' | 'rejected';
  adminNotes: string | null;
  createdAt: string;
  handledAt: string | null;
}

export interface LocationAppealRecord {
  id: string;
  userId: string | null;
  contactEmail: string;
  message: string;
  status: 'open' | 'approved' | 'rejected';
  adminNotes: string | null;
  createdAt: string;
  ipAddress?: string | null;
  ipCountry?: string | null;
  reason?: string | null;
}

export interface AuditLogEntry {
  id: string;
  actorName: string | null;
  actorRole: string | null;
  targetName: string | null;
  action: string;
  previousState: string | null;
  newState: string | null;
  reason: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface AttackLogEntry {
  id: string;
  ipAddress: string | null;
  deviceFingerprint: string | null;
  userAgent: string | null;
  endpoint: string;
  method: string;
  ruleTriggered: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  payloadSummary: string | null;
  createdAt: string;
}

export interface BlocklistEntry {
  id: string;
  blockType: 'ip' | 'device_fingerprint' | 'phone' | 'email';
  blockValue: string;
  reason: string;
  isPermanent: boolean;
  expiresAt: string | null;
  createdAt: string;
}

export interface SecurityAlertEntry {
  id: string;
  title: string;
  severity: 'medium' | 'high' | 'critical';
  sourceIp: string | null;
  status: 'open' | 'acknowledged' | 'resolved';
  createdAt: string;
}

export interface ErrorLogEntry {
  id: string;
  userId: string | null;
  userName: string | null;
  module: string;
  severity: 'warn' | 'error' | 'fatal';
  message: string;
  stackTrace: string | null;
  context: string | null;
  createdAt: string;
}

// ----------------------------------------------------------------------------
// Prompt 3: Lessons & Learning Module Types
// ----------------------------------------------------------------------------
export type CourseLevel = 'Beginner' | 'Intermediate' | 'Advanced';
export type ContentStatus = 'draft' | 'scheduled' | 'published' | 'archived';
export type LessonBlockType =
  | 'rich_text'
  | 'image'
  | 'video'
  | 'pdf'
  | 'external_link'
  | 'quiz'
  | 'callout'
  | 'candle_chart';
export type QuizQuestionType = 'multiple_choice' | 'true_false' | 'multiple_answer';

export type CalloutVariant = 'tip' | 'warning' | 'story' | 'remember';

export interface CandleDatum {
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface LabelAnnotation {
  id: string;
  type: 'label';
  candle: number;
  text: string;
  position: 'above' | 'below';
  anchor?: string;
}

export interface HighlightAnnotation {
  id: string;
  type: 'highlight';
  from: number;
  to: number;
}

export interface HLineAnnotation {
  id: string;
  type: 'hline';
  price: number;
  text?: string;
}

export interface TrendlineAnnotation {
  id: string;
  type: 'trendline';
  fromCandle: number;
  fromPrice: number;
  toCandle: number;
  toPrice: number;
  text?: string;
}

export interface ArrowAnnotation {
  id: string;
  type: 'arrow';
  candle: number;
  price: number;
  direction: 'up' | 'down';
  text?: string;
}

export type ChartAnnotation =
  | LabelAnnotation
  | HighlightAnnotation
  | HLineAnnotation
  | TrendlineAnnotation
  | ArrowAnnotation;

export interface ChartStep {
  text: string;
  revealCandles: number;
  show: string[];
}

export interface ChartChallenge {
  prompt: string;
  correctCandles: number[];
}

export interface CandleChartSpec {
  candles: CandleDatum[];
  annotations?: ChartAnnotation[];
  steps?: ChartStep[];
  challenge?: ChartChallenge;
}

export interface LessonCategoryRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
  isActive: boolean;
}

export interface LearningEntitlement {
  planSlug: string | null;
  planName: string;
  isActive: boolean;
  isExpiredOrBlocked: boolean;
  accountInactive?: boolean;
  featureFlags: Record<string, boolean | number | string>;
}

export interface LessonBlockItem {
  id: string;
  type: LessonBlockType;
  title?: string;
  body?: string;
  url?: string;
  description?: string;
  assetId?: string;
  quizId?: string;
  caption?: string;
  alt?: string;
  variant?: CalloutVariant;
  chart?: CandleChartSpec;
  // Runtime hydrated signed media properties
  signedUrl?: string;
  expiresAt?: string;
  qualities?: Array<{ label: string; url: string }>;
  watermarkText?: string;
  originalFilename?: string;
  sizeBytes?: number;
  mediaError?: string;
}

export interface CourseCertificateRecord {
  id: string;
  certificateNumber: string;
  courseId: string;
  memberName: string;
  courseTitle: string;
  issuedAt: string;
}

export interface LessonsHomeResponse {
  entitlement: LearningEntitlement;
  streakDays: number;
  completedLessonsCount: number;
  continueLearning: {
    lessonId: string;
    lessonTitle: string;
    courseId: string;
    courseTitle: string;
    level: CourseLevel;
    lastPositionSeconds: number;
    lastAccessedAt: string;
  } | null;
  recommendedNext: {
    lessonId: string;
    lessonTitle: string;
    moduleTitle: string;
    courseId: string;
    courseTitle: string;
    level: CourseLevel;
    estimatedMinutes: number;
    isFreePreview: boolean;
    hasAccess: boolean;
  } | null;
  recentActivity: Array<{
    lessonId: string;
    lessonTitle: string;
    courseId: string;
    courseTitle: string;
    isCompleted: boolean;
    lastAccessedAt: string;
  }>;
  bookmarks: Array<{
    lessonId: string;
    lessonTitle: string;
    courseId: string;
    courseTitle: string;
    createdAt: string;
  }>;
  certificates: CourseCertificateRecord[];
}

export interface CatalogueCourseItem {
  id: string;
  slug: string;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
  title: string;
  description: string;
  coverImageUrl: string;
  level: CourseLevel;
  estimatedDurationMinutes: number;
  language: string;
  tags: string[];
  allowedPlanSlugs: string[];
  isTradingRelated: boolean;
  totalLessons: number;
  completedLessons: number;
  progressPercent: number;
  freePreviewCount: number;
  hasFullAccess: boolean;
  hasPreviewAccess: boolean;
  isFreeAvailable: boolean;
  publishedAt: string;
}

export interface CourseDetailResponse {
  course: {
    id: string;
    slug: string;
    categoryId: string;
    categoryName: string;
    title: string;
    description: string;
    coverImageUrl: string;
    level: CourseLevel;
    estimatedDurationMinutes: number;
    language: string;
    tags: string[];
    status: ContentStatus;
    allowedPlanSlugs: string[];
    customFields: Record<string, unknown>;
    isTradingRelated: boolean;
    totalLessons: number;
    completedLessons: number;
    progressPercent: number;
  };
  modules: Array<{
    id: string;
    title: string;
    description: string;
    sortOrder: number;
    lessons: Array<{
      id: string;
      moduleId: string;
      slug: string;
      title: string;
      summary: string;
      estimatedMinutes: number;
      isFreePreview: boolean;
      isTradingRelated: boolean;
      status: ContentStatus;
      sortOrder: number;
      isCompleted: boolean;
      lastPositionSeconds: number;
      isBookmarked: boolean;
      hasAccess: boolean;
      lockReason: string | null;
    }>;
  }>;
  certificate: CourseCertificateRecord | null;
  entitlement: LearningEntitlement;
}

export interface LessonPlayerQuestion {
  id: string;
  questionType: QuizQuestionType;
  prompt: string;
  options: string[];
  sortOrder: number;
}

export interface QuizAttemptSummary {
  id: string;
  scorePercent: number;
  correctCount: number;
  totalQuestions: number;
  passed: boolean;
  attemptNumber: number;
  submittedAt: string;
}

export interface QuizFeedbackItem {
  questionId: string;
  isCorrect: boolean;
  givenAnswers: string[];
  correctAnswers: string[];
  explanation: string;
}

export interface LessonPlayerResponse {
  lesson: {
    id: string;
    courseId: string;
    courseTitle: string;
    moduleId: string;
    moduleTitle: string;
    title: string;
    summary: string;
    estimatedMinutes: number;
    isFreePreview: boolean;
    isTradingRelated: boolean;
    currentVersion: number;
    customFields: Record<string, unknown>;
    blocks: LessonBlockItem[];
  };
  progress: {
    isCompleted: boolean;
    lastPositionSeconds: number;
    timeSpentSeconds: number;
  };
  isBookmarked: boolean;
  note: {
    content: string;
    updatedAt: string | null;
  };
  quiz: {
    id: string;
    title: string;
    passMarkPercent: number;
    maxAttempts: number | null;
    questions: LessonPlayerQuestion[];
    attempts: QuizAttemptSummary[];
  } | null;
  tradingDisclaimer: {
    version: string;
    riskWarning: string;
    isDraft: boolean;
  } | null;
  navigation: {
    prevLesson: { id: string; title: string } | null;
    nextLesson: { id: string; title: string } | null;
  };
}

export interface AdminCourseListItem {
  id: string;
  categoryId: string;
  categoryName: string;
  slug: string;
  title: string;
  description: string;
  coverImageUrl: string;
  level: CourseLevel;
  estimatedDurationMinutes: number;
  language: string;
  tags: string[];
  status: ContentStatus;
  scheduledAt: string | null;
  allowedPlanSlugs: string[];
  isTradingRelated: boolean;
  moduleCount: number;
  lessonCount: number;
  deletedAt: string | null;
  updatedAt: string;
}

export interface ContentReportRecord {
  id: string;
  userId: string;
  reporterName: string;
  reporterPhone: string;
  courseId: string | null;
  courseTitle: string | null;
  lessonId: string | null;
  lessonTitle: string | null;
  reasonCategory: 'factual_error' | 'broken_media' | 'inappropriate' | 'outdated' | 'other';
  details: string;
  status: 'open' | 'in_review' | 'resolved' | 'dismissed';
  resolutionNotes: string | null;
  createdAt: string;
}

export interface AdminLessonQuizQuestion {
  id: string;
  questionType: QuizQuestionType;
  prompt: string;
  options: string[];
  correctAnswers: string[];
  explanation: string;
  sortOrder: number;
}

export interface AdminLessonVersionRecord {
  id: string;
  versionNumber: number;
  title: string;
  changeNote: string;
  createdAt: string;
}

export interface AdminLessonRecord {
  id: string;
  moduleId: string;
  slug: string;
  title: string;
  summary: string;
  estimatedMinutes: number;
  blocks: LessonBlockItem[];
  isFreePreview: boolean;
  isTradingRelated: boolean;
  status: ContentStatus;
  customFields: Record<string, unknown>;
  sortOrder: number;
  currentVersion: number;
  versions: AdminLessonVersionRecord[];
  quiz: {
    id: string;
    title: string;
    passMarkPercent: number;
    maxAttempts: number | null;
    questions: AdminLessonQuizQuestion[];
  } | null;
}

export interface AdminCourseDetailResponse {
  course: {
    id: string;
    categoryId: string;
    slug: string;
    title: string;
    description: string;
    coverImageUrl: string;
    level: CourseLevel;
    estimatedDurationMinutes: number;
    language: string;
    tags: string[];
    status: ContentStatus;
    scheduledAt: string | null;
    allowedPlanSlugs: string[];
    customFields: Record<string, unknown>;
    isTradingRelated: boolean;
  };
  modules: Array<{
    id: string;
    title: string;
    description: string;
    sortOrder: number;
    lessons: AdminLessonRecord[];
  }>;
  assets: Array<{
    id: string;
    mediaType: 'video' | 'pdf' | 'image';
    provider: string;
    originalFilename: string;
    mimeType: string;
    sizeBytes: number;
    createdAt: string;
  }>;
}

export interface LessonAnalyticsRow {
  lessonId: string;
  lessonTitle: string;
  courseId: string;
  courseTitle: string;
  totalViews: number;
  uniqueLearners: number;
  completions: number;
  completionRatePercent: number;
  dropOffRatePercent: number;
  avgQuizScorePercent: number | null;
}

// ----------------------------------------------------------------------------
// Prompt 4: Signals & Notifications Types
// ----------------------------------------------------------------------------
export type SignalDirection = 'BUY' | 'SELL';
export type SignalOrderType = 'market' | 'limit' | 'stop';
export type SignalStatus =
  | 'draft'
  | 'scheduled'
  | 'active'
  | 'partially_closed'
  | 'tp_hit'
  | 'sl_hit'
  | 'closed_manually'
  | 'cancelled'
  | 'expired';
export type SignalUpdateType = 'move_sl' | 'breakeven' | 'partial_close' | 'close_now' | 'cancel';
export type NotificationCategory =
  | 'signals'
  | 'signal_updates'
  | 'chart_alerts'
  | 'lessons'
  | 'announcements'
  | 'billing';

export interface SignalUpdateRecord {
  id: string;
  updateType: SignalUpdateType;
  message: string;
  newStopLoss: string | null;
  partialClosePercent: number | null;
  pipsDelta: number | null;
  authorName: string;
  createdAt: string;
}

export interface SignalRecord {
  id: string;
  pair: string;
  direction: SignalDirection;
  orderType: SignalOrderType;
  entryPrice: string;
  entryZone: string;
  stopLoss: string;
  tp1: string;
  tp2: string | null;
  tp3: string | null;
  riskPercent: number;
  timeframe: string;
  analysisNotes: string;
  chartImageUrl: string;
  expiryAt: string | null;
  targetPlans: string[];
  targetStatus: 'active_only' | 'all_eligible';
  targetCustomGroup: string;
  status: SignalStatus;
  scheduledAt: string | null;
  releasedAt: string | null;
  cancelWindowEndsAt: string | null;
  outcomePips: number | null;
  outcomeRMultiple: number | null;
  outcomeResult: 'win' | 'loss' | 'breakeven' | null;
  closedAt: string | null;
  isDelayedForTrial: boolean;
  trialDelayRemainingSeconds: number;
  trialLotsHidden: boolean;
  suggestedLotForMember: { accountSizeUsd: number; lots: number; label: string } | null;
  lotSizeBands: Array<{ accountSizeUsd: number; suggestedLots: number }>;
  updates: SignalUpdateRecord[];
  riskNotice: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChartAlertRecord {
  id: string;
  message: string;
  pair: string;
  scheduledFor: string;
  timezone: string;
  fireMode: 'now' | 'scheduled';
  targetPlans?: string[];
  status: 'scheduled' | 'active' | 'cancelled' | 'expired';
  cancelReason: string | null;
  readyCount: number;
  confirmedByMe?: boolean;
  confirmedAt?: string | null;
  createdAt: string;
}

export interface SignalsPerformanceResponse {
  serverNow: string;
  disclaimer: string;
  pairs: string[];
  summary: {
    totalClosed: number;
    wins: number;
    losses: number;
    breakevens: number;
    winRatePercent: number;
    totalPips: number;
    avgRMultiple: number;
  };
  history: Array<{
    id: string;
    pair: string;
    direction: SignalDirection;
    orderType: SignalOrderType;
    entryPrice: string;
    stopLoss: string;
    tp1: string;
    timeframe: string;
    status: SignalStatus;
    outcomePips: number | null;
    outcomeRMultiple: number | null;
    outcomeResult: 'win' | 'loss' | 'breakeven' | null;
    releasedAt: string | null;
    closedAt: string | null;
  }>;
}

export interface NotificationRecord {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  deepLinkTab: string;
  deepLinkId: string | null;
  isCritical: boolean;
  isRead: boolean;
  readAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface NotificationPreferencesRecord {
  signalsEnabled: boolean;
  signalUpdatesEnabled: boolean;
  chartAlertsEnabled: boolean;
  lessonsEnabled: boolean;
  announcementsEnabled: boolean;
  billingEnabled: boolean;
  soundEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  bypassQuietForSignals: boolean;
  bypassQuietForAlerts: boolean;
}

export interface PushDeviceRecord {
  id: string;
  deviceLabel: string;
  platform: 'web' | 'android' | 'ios' | 'desktop';
  isActive: boolean;
  failCount: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface SignalPairRecord {
  id: string;
  symbol: string;
  category: 'forex' | 'metals' | 'indices' | 'crypto';
  pipDecimalPlaces: number;
  isActive: boolean;
}

export interface SignalTemplateRecord {
  id: string;
  name: string;
  pair: string;
  direction: SignalDirection;
  orderType: SignalOrderType;
  timeframe: string;
  riskPercent: number;
  analysisNotes: string;
  lotBands: Record<string, number>;
}

export interface SignalsSettingsRecord {
  trialDelayMinutes: number;
  trialWeeklyLimit: number;
  trialHideLotSizes: boolean;
  cancelWindowSeconds: number;
  smsFallbackEnabled: boolean;
  testModeDeveloperOnly: boolean;
  vapidSubject: string;
  updatedAt: string;
}

export interface NotificationChannelRecord {
  code: string;
  name: string;
  isEnabled: boolean;
  isImplemented: boolean;
  costWarning: string;
  updatedAt: string;
}

export interface SignalWebhookRecord {
  id: string;
  name: string;
  platform: 'telegram' | 'whatsapp' | 'discord' | 'custom_webhook';
  targetUrl: string;
  isEnabled: boolean;
  createdAt: string;
}



