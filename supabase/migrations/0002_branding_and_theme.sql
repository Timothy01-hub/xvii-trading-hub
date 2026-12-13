-- ============================================================================
-- Migration 0002: Editable Branding Settings & Per-User Theme Preference
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY,
  app_name TEXT NOT NULL,
  app_short_name TEXT NOT NULL,
  logo_url TEXT NOT NULL,
  favicon_url TEXT NOT NULL,
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.app_settings (key, app_name, app_short_name, logo_url, favicon_url)
VALUES (
  'branding',
  'XVII™ | Trading hub💱 📊📈📉',
  'XVII Trading Hub',
  '/logo-placeholder.svg',
  '/favicon.svg'
)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "app_settings_public_read" ON public.app_settings;
CREATE POLICY "app_settings_public_read" ON public.app_settings
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "app_settings_developer_write" ON public.app_settings;
CREATE POLICY "app_settings_developer_write" ON public.app_settings
  FOR ALL TO authenticated
  USING (public.is_developer())
  WITH CHECK (public.is_developer());

-- Persist each user's theme preference ('light' | 'dark' | 'system') in Supabase
ALTER TABLE public.user_accounts
  ADD COLUMN IF NOT EXISTS theme_preference TEXT NOT NULL DEFAULT 'system'
  CHECK (theme_preference IN ('light', 'dark', 'system'));

DROP POLICY IF EXISTS "users_update_own_theme" ON public.user_accounts;
CREATE POLICY "users_update_own_theme" ON public.user_accounts
  FOR UPDATE TO authenticated
  USING (id = public.current_account_id())
  WITH CHECK (id = public.current_account_id());
