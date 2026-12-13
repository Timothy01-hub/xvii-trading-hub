-- 0007: Community chat, private support, live classes (Jitsi, $0) and private chat attachments bucket.
-- Runtime note: the Worker keeps live chat data in Durable Object SQLite (same as the other modules);
-- these tables mirror that schema in Supabase for parity/reporting. RLS is ON for every table; only the
-- service role (server) writes. Attachments live in the PRIVATE bucket below and are served via short-lived signed URLs.

CREATE TABLE IF NOT EXISTS public.chat_settings (
  key TEXT PRIMARY KEY DEFAULT 'default',
  dm_enabled BOOLEAN NOT NULL DEFAULT false,
  ai_study_bot_enabled BOOLEAN NOT NULL DEFAULT false,
  edit_delete_window_minutes INTEGER NOT NULL DEFAULT 15,
  new_member_restriction_days INTEGER NOT NULL DEFAULT 3,
  chat_retention_days INTEGER NOT NULL DEFAULT 365,
  deleted_evidence_retention_days INTEGER NOT NULL DEFAULT 90,
  rate_limit_messages_per_minute INTEGER NOT NULL DEFAULT 12,
  max_attachment_mb INTEGER NOT NULL DEFAULT 5,
  test_mode_developer_only BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.chat_rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  room_type TEXT NOT NULL DEFAULT 'general' CHECK (room_type IN ('lesson', 'general', 'premium', 'announcements', 'staff', 'signal_discussion')),
  course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,
  lesson_id UUID REFERENCES public.lessons(id) ON DELETE SET NULL,
  allowed_plan_slugs JSONB NOT NULL DEFAULT '["free_trial","standard","premium"]'::jsonb,
  members_can_post BOOLEAN NOT NULL DEFAULT true,
  slow_mode_seconds INTEGER NOT NULL DEFAULT 0,
  is_locked BOOLEAN NOT NULL DEFAULT false,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  ai_study_bot_enabled BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.chat_room_members (
  room_id UUID NOT NULL REFERENCES public.chat_rooms(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ,
  is_room_muted BOOLEAN NOT NULL DEFAULT false,
  is_muted BOOLEAN NOT NULL DEFAULT false,
  muted_until TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES public.chat_rooms(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  client_message_id TEXT UNIQUE,
  parent_message_id UUID REFERENCES public.chat_messages(id) ON DELETE SET NULL,
  reply_to_message_id UUID REFERENCES public.chat_messages(id) ON DELETE SET NULL,
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'image', 'signal_card', 'lesson_card', 'system')),
  body TEXT NOT NULL DEFAULT '',
  rich_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  mentions JSONB NOT NULL DEFAULT '[]'::jsonb,
  moderation_status TEXT NOT NULL DEFAULT 'visible' CHECK (moderation_status IN ('visible', 'held', 'flagged', 'deleted_by_author', 'deleted_by_moderator')),
  moderator_reason TEXT,
  moderated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  moderated_at TIMESTAMPTZ,
  retained_original_body TEXT,
  retained_until TIMESTAMPTZ,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  pinned_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  pinned_at TIMESTAMPTZ,
  thread_reply_count INTEGER NOT NULL DEFAULT 0,
  edited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_room ON public.chat_messages(room_id, parent_message_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_status ON public.chat_messages(moderation_status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.chat_reactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.chat_messages(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, user_id, emoji)
);

CREATE TABLE IF NOT EXISTS public.chat_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  message_id UUID REFERENCES public.chat_messages(id) ON DELETE SET NULL,
  room_id UUID REFERENCES public.chat_rooms(id) ON DELETE SET NULL,
  storage_bucket TEXT NOT NULL DEFAULT 'chat-attachments-private',
  storage_path TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  scan_status TEXT NOT NULL DEFAULT 'clean' CHECK (scan_status IN ('pending', 'clean', 'blocked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.chat_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES public.chat_messages(id) ON DELETE CASCADE,
  room_id UUID NOT NULL REFERENCES public.chat_rooms(id) ON DELETE CASCADE,
  reported_by UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  reason_category TEXT NOT NULL DEFAULT 'other' CHECK (reason_category IN ('scam', 'spam', 'harassment', 'impersonation', 'financial_advice', 'other')),
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  resolution_notes TEXT,
  handled_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.chat_bans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  room_id UUID REFERENCES public.chat_rooms(id) ON DELETE CASCADE,
  ban_type TEXT NOT NULL CHECK (ban_type IN ('timeout', 'kick', 'ban')),
  reason TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  issued_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  revoked_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.chat_moderation_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  target_user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  room_id UUID,
  message_id UUID,
  action TEXT NOT NULL,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.chat_scam_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_type TEXT NOT NULL DEFAULT 'keyword' CHECK (rule_type IN ('keyword', 'regex', 'profanity')),
  pattern TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'hold' CHECK (action IN ('hold', 'flag', 'block')),
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
  description TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.chat_rules_acceptances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  rules_version TEXT NOT NULL,
  ip_address TEXT,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.support_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved')),
  assigned_staff_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.support_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.support_conversations(id) ON DELETE CASCADE,
  sender_user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  client_message_id TEXT UNIQUE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.direct_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  recipient_user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  client_message_id TEXT UNIQUE,
  body TEXT NOT NULL,
  moderation_status TEXT NOT NULL DEFAULT 'visible',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.user_accounts ADD COLUMN IF NOT EXISTS chat_display_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ua_chat_display_name ON public.user_accounts (lower(chat_display_name)) WHERE chat_display_name IS NOT NULL;

-- Live classes: connect the Prompt 3 placeholder. Default provider is free Jitsi Meet.
ALTER TABLE public.scheduled_live_classes
  ADD COLUMN IF NOT EXISTS room_id UUID REFERENCES public.chat_rooms(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Africa/Lusaka',
  ADD COLUMN IF NOT EXISTS stream_provider TEXT NOT NULL DEFAULT 'jitsi' CHECK (stream_provider IN ('jitsi', 'external_link', 'cloudflare_stream_live')),
  ADD COLUMN IF NOT EXISTS external_stream_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS jitsi_room TEXT,
  ADD COLUMN IF NOT EXISTS qa_mode BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS slow_mode_seconds INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS mute_all BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS room_locked BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS replay_lesson_id UUID REFERENCES public.lessons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS replay_url TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.live_class_attendance (
  live_class_id UUID NOT NULL REFERENCES public.scheduled_live_classes(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (live_class_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.live_class_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  live_class_id UUID NOT NULL REFERENCES public.scheduled_live_classes(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  question_text TEXT NOT NULL,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  is_answered BOOLEAN NOT NULL DEFAULT false,
  answered_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  answered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.live_class_question_upvotes (
  question_id UUID NOT NULL REFERENCES public.live_class_questions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (question_id, user_id)
);

-- RLS: on for everything. No policies for anon/authenticated = server (service role) only, except
-- room metadata (non-staff, non-deleted rooms) which signed-in users may read.
ALTER TABLE public.chat_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_room_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_moderation_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_scam_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_rules_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_class_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_class_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_class_question_upvotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "chat_rooms_read" ON public.chat_rooms;
CREATE POLICY "chat_rooms_read" ON public.chat_rooms FOR SELECT TO authenticated
  USING (deleted_at IS NULL AND room_type <> 'staff');

-- Join links live in jitsi_room/external_stream_url; stop exposing every column of every class to all signed-in users.
DROP POLICY IF EXISTS "live_classes_read" ON public.scheduled_live_classes;

-- Private bucket for chat images (served only through short-lived signed URLs by the server).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('chat-attachments-private', 'chat-attachments-private', false, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
