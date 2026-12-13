-- ============================================================================
-- XVII™ | Trading hub — Prompt 3: Lessons & Learning Module Schema
-- ============================================================================
-- Covers:
--   • Granular lesson permissions (create, edit, publish, delete, analytics, reports)
--   • Extend legal_documents with 'trading_disclaimer' (editable & versioned)
--   • lesson_categories (Forex Trading, Crypto, Risk Management, Trading Psychology, Other + custom)
--   • courses (level, duration, language, tags, status, scheduled_at, allowed_plans, custom_fields, soft-delete)
--   • course_modules & lessons (blocks JSON, is_free_preview, is_trading_related, custom_fields, soft-delete)
--   • lesson_versions (immutable snapshots + one-click restore)
--   • quizzes, quiz_questions, quiz_attempts
--   • lesson_progress, course_certificates, lesson_bookmarks, lesson_notes
--   • content_reports (member-flagged error / inappropriate material tickets)
--   • media_assets (private video/PDF/image metadata + video provider abstraction)
--   • Future-ready placeholders: lesson_comments (Q&A) & scheduled_live_classes
--   • user_accounts.low_data_mode preference
--   • Strict Row Level Security (RLS) on every table + private lesson-media-private bucket
-- ============================================================================

-- 1. Granular Permissions for Lessons CMS
INSERT INTO public.permissions (code, module, name, description) VALUES
  ('lessons.create', 'Lessons', 'Create Courses & Lessons', 'Create draft courses, modules, lessons, and quizzes.'),
  ('lessons.edit', 'Lessons', 'Edit Lessons & Quizzes', 'Edit course content, reorder modules/lessons, and restore versions.'),
  ('lessons.publish', 'Lessons', 'Publish & Schedule Courses', 'Publish, schedule, or archive courses and toggle Free Preview access.'),
  ('lessons.delete', 'Lessons', 'Soft Delete Lessons', 'Soft delete courses, modules, or lessons.'),
  ('lessons.analytics', 'Lessons', 'View Lesson Analytics', 'Inspect views, completion rates, quiz scores, and drop-off points.'),
  ('lessons.reports', 'Lessons', 'Handle Content Reports', 'Review and resolve member content error reports.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.slug = 'developer'
  AND p.code IN ('lessons.create', 'lessons.edit', 'lessons.publish', 'lessons.delete', 'lessons.analytics', 'lessons.reports')
ON CONFLICT DO NOTHING;

-- 2. Extend legal_documents doc_type check to allow editable versioned 'trading_disclaimer'
ALTER TABLE public.legal_documents
  DROP CONSTRAINT IF EXISTS legal_documents_doc_type_check;

ALTER TABLE public.legal_documents
  ADD CONSTRAINT legal_documents_doc_type_check
  CHECK (doc_type IN ('terms', 'privacy', 'refund', 'trading_disclaimer'));

-- 3. Add Low Data Mode preference on user accounts
ALTER TABLE public.user_accounts
  ADD COLUMN IF NOT EXISTS low_data_mode BOOLEAN NOT NULL DEFAULT false;

-- 4. Categories > Courses > Modules > Lessons
CREATE TABLE IF NOT EXISTS public.lesson_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES public.lesson_categories(id),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  cover_image_url TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'Beginner' CHECK (level IN ('Beginner', 'Intermediate', 'Advanced')),
  estimated_duration_minutes INTEGER NOT NULL DEFAULT 30 CHECK (estimated_duration_minutes >= 1),
  language TEXT NOT NULL DEFAULT 'English',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published', 'archived')),
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  allowed_plan_slugs JSONB NOT NULL DEFAULT '["standard","premium"]'::jsonb,
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_trading_related BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_courses_status_cat ON public.courses(status, category_id, sort_order) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_courses_deleted ON public.courses(deleted_at);

CREATE TABLE IF NOT EXISTS public.course_modules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_modules_course_sort ON public.course_modules(course_id, sort_order) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.lessons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  module_id UUID NOT NULL REFERENCES public.course_modules(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  estimated_minutes INTEGER NOT NULL DEFAULT 10 CHECK (estimated_minutes >= 1),
  blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_free_preview BOOLEAN NOT NULL DEFAULT false,
  is_trading_related BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published', 'archived')),
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  sort_order INTEGER NOT NULL DEFAULT 1,
  current_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (course_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_lessons_module_sort ON public.lessons(module_id, sort_order) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_lessons_course_preview ON public.lessons(course_id, is_free_preview) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.lesson_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  blocks JSONB NOT NULL,
  is_free_preview BOOLEAN NOT NULL DEFAULT false,
  is_trading_related BOOLEAN NOT NULL DEFAULT true,
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  change_note TEXT NOT NULL DEFAULT '',
  edited_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (lesson_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_lesson_versions_lesson ON public.lesson_versions(lesson_id, version_number DESC);

-- 5. Private Media Assets (Cloudflare Stream / Supabase Storage abstraction)
CREATE TABLE IF NOT EXISTS public.lesson_media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,
  lesson_id UUID REFERENCES public.lessons(id) ON DELETE SET NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('video', 'pdf', 'image')),
  provider TEXT NOT NULL DEFAULT 'supabase_storage' CHECK (provider IN ('cloudflare_stream', 'supabase_storage', 'local_private')),
  storage_key TEXT NOT NULL,
  external_uid TEXT,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  duration_seconds INTEGER,
  uploaded_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_media_assets_lesson ON public.lesson_media_assets(lesson_id) WHERE deleted_at IS NULL;

-- 6. Quizzes, Questions & Attempts
CREATE TABLE IF NOT EXISTS public.quizzes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  pass_mark_percent INTEGER NOT NULL DEFAULT 70 CHECK (pass_mark_percent >= 1 AND pass_mark_percent <= 100),
  max_attempts INTEGER CHECK (max_attempts IS NULL OR max_attempts >= 1),
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.quiz_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  question_type TEXT NOT NULL CHECK (question_type IN ('multiple_choice', 'true_false', 'multiple_answer')),
  prompt TEXT NOT NULL,
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  correct_answers JSONB NOT NULL DEFAULT '[]'::jsonb,
  explanation TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quiz_questions_quiz ON public.quiz_questions(quiz_id, sort_order);

CREATE TABLE IF NOT EXISTS public.quiz_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  lesson_id UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  score_percent INTEGER NOT NULL CHECK (score_percent >= 0 AND score_percent <= 100),
  correct_count INTEGER NOT NULL DEFAULT 0,
  total_questions INTEGER NOT NULL DEFAULT 0,
  passed BOOLEAN NOT NULL DEFAULT false,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user ON public.quiz_attempts(user_id, quiz_id, submitted_at DESC);

-- 7. Learning Progress, Bookmarks, Private Notes & Certificates
CREATE TABLE IF NOT EXISTS public.lesson_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  lesson_id UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  is_completed BOOLEAN NOT NULL DEFAULT false,
  completed_at TIMESTAMPTZ,
  last_position_seconds INTEGER NOT NULL DEFAULT 0,
  time_spent_seconds INTEGER NOT NULL DEFAULT 0,
  view_count INTEGER NOT NULL DEFAULT 1,
  last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_lesson_progress_user_course ON public.lesson_progress(user_id, course_id, last_accessed_at DESC);

CREATE TABLE IF NOT EXISTS public.lesson_bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  lesson_id UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS public.lesson_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  lesson_id UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  content TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS public.course_certificates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  certificate_number TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  member_name TEXT NOT NULL,
  course_title TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, course_id)
);

CREATE INDEX IF NOT EXISTS idx_certificates_user ON public.course_certificates(user_id, issued_at DESC);

-- 8. Content Error / Inappropriate Material Reports
CREATE TABLE IF NOT EXISTS public.content_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,
  lesson_id UUID REFERENCES public.lessons(id) ON DELETE SET NULL,
  reason_category TEXT NOT NULL CHECK (reason_category IN ('factual_error', 'broken_media', 'inappropriate', 'outdated', 'other')),
  details TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'dismissed')),
  resolution_notes TEXT,
  handled_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_content_reports_status ON public.content_reports(status, created_at DESC);

-- 9. Future-Ready Placeholder Tables (Comments/Q&A and Scheduled Live Classes)
CREATE TABLE IF NOT EXISTS public.lesson_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES public.lessons(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  parent_comment_id UUID REFERENCES public.lesson_comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  is_question BOOLEAN NOT NULL DEFAULT false,
  is_resolved BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.scheduled_live_classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,
  lesson_id UUID REFERENCES public.lessons(id) ON DELETE SET NULL,
  host_user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  allowed_plan_slugs JSONB NOT NULL DEFAULT '["premium"]'::jsonb,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 10. Private Storage Bucket for Lesson Media (Videos & PDFs)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'lesson-media-private',
  'lesson-media-private',
  false,
  209715200,
  ARRAY['video/mp4', 'video/webm', 'application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- SECURITY DEFINER ACCESS-CHECK HELPER FUNCTIONS & STRICT RLS
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.has_active_learning_membership(p_account_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub RECORD;
  v_mem RECORD;
BEGIN
  SELECT s.status, s.end_date, s.grace_end_date, pl.slug AS plan_slug
  INTO v_sub
  FROM public.subscriptions s
  JOIN public.plans pl ON pl.id = s.plan_id
  WHERE s.user_id = p_account_id
  LIMIT 1;

  IF FOUND THEN
    IF v_sub.status = 'active' AND v_sub.end_date >= now() THEN
      RETURN v_sub.plan_slug;
    ELSIF v_sub.status = 'grace' AND COALESCE(v_sub.grace_end_date, v_sub.end_date) >= now() THEN
      RETURN v_sub.plan_slug;
    ELSE
      RETURN NULL; -- Expired paid subscription blocks access immediately
    END IF;
  END IF;

  SELECT m.status, m.trial_end_at
  INTO v_mem
  FROM public.memberships m
  WHERE m.user_id = p_account_id
  LIMIT 1;

  IF FOUND AND v_mem.status = 'trialing' AND v_mem.trial_end_at >= now() THEN
    RETURN 'free_trial';
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.can_access_lesson(p_account_id UUID, p_lesson_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lesson RECORD;
  v_plan_slug TEXT;
BEGIN
  IF public.is_developer()
     OR public.has_permission(p_account_id, 'lessons.create')
     OR public.has_permission(p_account_id, 'lessons.edit')
     OR public.has_permission(p_account_id, 'lessons.publish') THEN
    RETURN true;
  END IF;

  SELECT l.id, l.is_free_preview, l.status AS lesson_status, l.deleted_at AS lesson_deleted,
         c.status AS course_status, c.deleted_at AS course_deleted, c.allowed_plan_slugs
  INTO v_lesson
  FROM public.lessons l
  JOIN public.courses c ON c.id = l.course_id
  WHERE l.id = p_lesson_id;

  IF NOT FOUND OR v_lesson.lesson_deleted IS NOT NULL OR v_lesson.course_deleted IS NOT NULL THEN
    RETURN false;
  END IF;

  IF v_lesson.course_status <> 'published' OR v_lesson.lesson_status <> 'published' THEN
    RETURN false;
  END IF;

  v_plan_slug := public.has_active_learning_membership(p_account_id);
  IF v_plan_slug IS NULL THEN
    RETURN false;
  END IF;

  IF v_lesson.is_free_preview = true THEN
    RETURN true;
  END IF;

  RETURN v_lesson.allowed_plan_slugs ? v_plan_slug;
END;
$$;

-- Enable RLS on ALL new tables
ALTER TABLE public.lesson_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_live_classes ENABLE ROW LEVEL SECURITY;

-- Categories: readable by authenticated, editable by content managers
CREATE POLICY "categories_read" ON public.lesson_categories FOR SELECT TO authenticated USING (is_active = true OR public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.edit'));
CREATE POLICY "categories_write" ON public.lesson_categories FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'));

-- Courses & Modules: catalogue metadata visible (members see locked state + upgrade CTA, never raw content)
CREATE POLICY "courses_read_catalogue" ON public.courses FOR SELECT TO authenticated
  USING ((status = 'published' AND deleted_at IS NULL) OR public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'));
CREATE POLICY "courses_write" ON public.courses FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit') OR public.has_permission(public.current_account_id(), 'lessons.publish') OR public.has_permission(public.current_account_id(), 'lessons.delete'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit') OR public.has_permission(public.current_account_id(), 'lessons.publish') OR public.has_permission(public.current_account_id(), 'lessons.delete'));

CREATE POLICY "modules_read" ON public.course_modules FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND EXISTS (SELECT 1 FROM public.courses c WHERE c.id = course_id AND ((c.status = 'published' AND c.deleted_at IS NULL) OR public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.edit'))));
CREATE POLICY "modules_write" ON public.course_modules FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'));

-- Lessons: ONLY accessible via can_access_lesson() check
CREATE POLICY "lessons_read_entitled" ON public.lessons FOR SELECT TO authenticated
  USING (public.can_access_lesson(public.current_account_id(), id));
CREATE POLICY "lessons_write" ON public.lessons FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit') OR public.has_permission(public.current_account_id(), 'lessons.publish') OR public.has_permission(public.current_account_id(), 'lessons.delete'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit') OR public.has_permission(public.current_account_id(), 'lessons.publish') OR public.has_permission(public.current_account_id(), 'lessons.delete'));

-- Lesson Versions & Media Assets: staff editors + entitled access
CREATE POLICY "lesson_versions_editors" ON public.lesson_versions FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.edit'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.edit'));

CREATE POLICY "media_assets_entitled" ON public.lesson_media_assets FOR SELECT TO authenticated
  USING (
    public.is_developer()
    OR public.has_permission(public.current_account_id(), 'lessons.edit')
    OR (lesson_id IS NOT NULL AND public.can_access_lesson(public.current_account_id(), lesson_id))
  );
CREATE POLICY "media_assets_write" ON public.lesson_media_assets FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'));

-- Quizzes & Questions: gated behind can_access_lesson()
CREATE POLICY "quizzes_read_entitled" ON public.quizzes FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND public.can_access_lesson(public.current_account_id(), lesson_id));
CREATE POLICY "quizzes_write" ON public.quizzes FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'));

CREATE POLICY "quiz_questions_read_entitled" ON public.quiz_questions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.quizzes q WHERE q.id = quiz_id AND q.deleted_at IS NULL AND public.can_access_lesson(public.current_account_id(), q.lesson_id)));
CREATE POLICY "quiz_questions_write" ON public.quiz_questions FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.create') OR public.has_permission(public.current_account_id(), 'lessons.edit'));

-- Quiz Attempts, Progress, Bookmarks, Notes, Certificates: strict own-record RLS (+ analytics read)
CREATE POLICY "quiz_attempts_own" ON public.quiz_attempts FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.analytics'));
CREATE POLICY "quiz_attempts_insert" ON public.quiz_attempts FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_account_id() AND public.can_access_lesson(public.current_account_id(), lesson_id));

CREATE POLICY "lesson_progress_own" ON public.lesson_progress FOR ALL TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.analytics'))
  WITH CHECK (user_id = public.current_account_id());

CREATE POLICY "lesson_bookmarks_own" ON public.lesson_bookmarks FOR ALL TO authenticated
  USING (user_id = public.current_account_id())
  WITH CHECK (user_id = public.current_account_id());

CREATE POLICY "lesson_notes_own" ON public.lesson_notes FOR ALL TO authenticated
  USING (user_id = public.current_account_id())
  WITH CHECK (user_id = public.current_account_id());

CREATE POLICY "certificates_own" ON public.course_certificates FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.analytics'));

-- Content Reports: members insert own & view own; staff with lessons.reports manage all
CREATE POLICY "content_reports_read" ON public.content_reports FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.reports'));
CREATE POLICY "content_reports_insert" ON public.content_reports FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_account_id());
CREATE POLICY "content_reports_manage" ON public.content_reports FOR UPDATE TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.reports'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'lessons.reports'));

-- Placeholders: comments & scheduled live classes
CREATE POLICY "lesson_comments_entitled" ON public.lesson_comments FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND public.can_access_lesson(public.current_account_id(), lesson_id));
CREATE POLICY "live_classes_read" ON public.scheduled_live_classes FOR SELECT TO authenticated
  USING (true);
