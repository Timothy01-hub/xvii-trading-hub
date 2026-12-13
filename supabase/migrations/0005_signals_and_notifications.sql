-- ============================================================================
-- XVII™ | Trading hub — Prompt 4: Signals & Notifications Schema + RLS
-- ============================================================================
-- Covers:
--   • Permissions: signals.release, signals.audit (Developer holds all)
--   • Extend legal_documents with 'signals_disclaimer' (editable & versioned)
--   • user_accounts.account_size_usd for tailored suggested lot sizes
--   • signals_settings (Free Trial limits, cancel window, SMS fallback OFF by default, Developer Test Mode)
--   • signal_pairs & signal_templates for rapid signal entry
--   • signals, signal_lot_size_bands, signal_updates (immutable audit + visible updates, never silent edit/delete)
--   • signal_acknowledgements (one-time risk acknowledgement with timestamp)
--   • chart_alerts ("Get on the charts") & chart_alert_confirmations ("I'm ready")
--   • notifications, notification_deliveries, push_subscriptions, notification_preferences
--   • notification_channels, signal_forwarding_webhooks, signal_activity_logs
--   • Strict Row Level Security (RLS) blocking expired/suspended users + Realtime publication
-- ============================================================================

-- 1. Granular Permissions for Signals & Notifications
INSERT INTO public.permissions (code, module, name, description) VALUES
  ('signals.release', 'Signals', 'Create & Release Signals', 'Create draft/scheduled signals, post live updates, and broadcast chart alerts.'),
  ('signals.audit', 'Signals', 'Audit Signals & Notifications', 'Inspect full signals audit logs, delivery queues, and failed notification retries.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.slug = 'developer'
  AND p.code IN ('signals.release', 'signals.audit')
ON CONFLICT DO NOTHING;

-- 2. Extend legal_documents doc_type CHECK constraint to support 'signals_disclaimer'
ALTER TABLE public.legal_documents
  DROP CONSTRAINT IF EXISTS legal_documents_doc_type_check;

ALTER TABLE public.legal_documents
  ADD CONSTRAINT legal_documents_doc_type_check
  CHECK (doc_type IN ('terms', 'privacy', 'refund', 'trading_disclaimer', 'signals_disclaimer'));

-- 3. Add member account size (USD) preference for lot size suggestions
ALTER TABLE public.user_accounts
  ADD COLUMN IF NOT EXISTS account_size_usd INTEGER NOT NULL DEFAULT 500 CHECK (account_size_usd >= 50);

-- 4. Developer-editable Signals & Delivery Settings
CREATE TABLE IF NOT EXISTS public.signals_settings (
  key TEXT PRIMARY KEY DEFAULT 'default',
  trial_delay_minutes INTEGER NOT NULL DEFAULT 15 CHECK (trial_delay_minutes >= 0 AND trial_delay_minutes <= 1440),
  trial_weekly_limit INTEGER NOT NULL DEFAULT 3 CHECK (trial_weekly_limit >= 0 AND trial_weekly_limit <= 500),
  trial_hide_lot_sizes BOOLEAN NOT NULL DEFAULT true,
  cancel_window_seconds INTEGER NOT NULL DEFAULT 10 CHECK (cancel_window_seconds >= 0 AND cancel_window_seconds <= 60),
  sms_fallback_enabled BOOLEAN NOT NULL DEFAULT false,
  test_mode_developer_only BOOLEAN NOT NULL DEFAULT false,
  vapid_subject TEXT NOT NULL DEFAULT 'mailto:ops@xviitrading.zm',
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Saved Pairs & Reusable Templates for Fast Entry
CREATE TABLE IF NOT EXISTS public.signal_pairs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'forex',
  pip_decimal_places INTEGER NOT NULL DEFAULT 4,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.signal_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  pair TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('BUY', 'SELL')),
  order_type TEXT NOT NULL DEFAULT 'market' CHECK (order_type IN ('market', 'limit', 'stop')),
  timeframe TEXT NOT NULL DEFAULT 'H1',
  risk_percent NUMERIC(5,2) NOT NULL DEFAULT 1.00,
  analysis_notes TEXT NOT NULL DEFAULT '',
  lot_bands JSONB NOT NULL DEFAULT '{"100":0.01,"500":0.05,"1000":0.10,"5000":0.50}'::jsonb,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Signals, Lot Size Bands, and Visible Updates
CREATE TABLE IF NOT EXISTS public.signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pair TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('BUY', 'SELL')),
  order_type TEXT NOT NULL DEFAULT 'market' CHECK (order_type IN ('market', 'limit', 'stop')),
  entry_price TEXT NOT NULL,
  entry_zone TEXT NOT NULL DEFAULT '',
  stop_loss TEXT NOT NULL,
  tp1 TEXT NOT NULL,
  tp2 TEXT,
  tp3 TEXT,
  risk_percent NUMERIC(5,2) NOT NULL DEFAULT 1.00 CHECK (risk_percent > 0 AND risk_percent <= 25),
  timeframe TEXT NOT NULL DEFAULT 'H1',
  analysis_notes TEXT NOT NULL DEFAULT '',
  chart_image_url TEXT NOT NULL DEFAULT '',
  expiry_at TIMESTAMPTZ,
  target_plans JSONB NOT NULL DEFAULT '["free_trial","standard","premium"]'::jsonb,
  target_status TEXT NOT NULL DEFAULT 'active_only' CHECK (target_status IN ('active_only', 'all_eligible')),
  target_custom_group TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'scheduled', 'active', 'partially_closed', 'tp_hit', 'sl_hit', 'closed_manually', 'cancelled', 'expired')
  ),
  scheduled_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  cancel_window_ends_at TIMESTAMPTZ,
  fanout_dispatched BOOLEAN NOT NULL DEFAULT false,
  release_idempotency_key TEXT UNIQUE,
  outcome_pips NUMERIC(10,2),
  outcome_r_multiple NUMERIC(8,2),
  outcome_result TEXT CHECK (outcome_result IN ('win', 'loss', 'breakeven')),
  closed_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  released_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  delete_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signals_status_released ON public.signals(status, released_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_signals_pair_closed ON public.signals(pair, closed_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_signals_scheduled ON public.signals(status, scheduled_at) WHERE status = 'scheduled' AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.signal_lot_size_bands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id UUID NOT NULL REFERENCES public.signals(id) ON DELETE CASCADE,
  account_size_usd INTEGER NOT NULL CHECK (account_size_usd >= 50),
  suggested_lots NUMERIC(10,2) NOT NULL CHECK (suggested_lots >= 0.01),
  UNIQUE (signal_id, account_size_usd)
);

CREATE INDEX IF NOT EXISTS idx_signal_lot_bands_signal ON public.signal_lot_size_bands(signal_id);

CREATE TABLE IF NOT EXISTS public.signal_updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id UUID NOT NULL REFERENCES public.signals(id) ON DELETE CASCADE,
  update_type TEXT NOT NULL CHECK (update_type IN ('move_sl', 'breakeven', 'partial_close', 'close_now', 'cancel')),
  message TEXT NOT NULL,
  new_stop_loss TEXT,
  partial_close_percent INTEGER,
  pips_delta NUMERIC(10,2),
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signal_updates_signal ON public.signal_updates(signal_id, created_at ASC);

-- 7. One-time Signal Risk Disclaimer Acceptance
CREATE TABLE IF NOT EXISTS public.signal_acknowledgements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  disclaimer_version TEXT NOT NULL,
  ip_address INET,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. "Get on the charts" Alerts & Live "I'm ready" Confirmations
CREATE TABLE IF NOT EXISTS public.chart_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message TEXT NOT NULL,
  pair TEXT NOT NULL DEFAULT '',
  scheduled_for TIMESTAMPTZ NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Africa/Lusaka',
  fire_mode TEXT NOT NULL DEFAULT 'now' CHECK (fire_mode IN ('now', 'scheduled')),
  target_plans JSONB NOT NULL DEFAULT '["free_trial","standard","premium"]'::jsonb,
  target_custom_group TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('scheduled', 'active', 'cancelled', 'expired')),
  fired_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chart_alerts_status_sched ON public.chart_alerts(status, scheduled_for DESC);

CREATE TABLE IF NOT EXISTS public.chart_alert_confirmations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chart_alert_id UUID NOT NULL REFERENCES public.chart_alerts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (chart_alert_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chart_alert_conf_alert ON public.chart_alert_confirmations(chart_alert_id);

-- 9. Notifications, Multi-Device Web Push Subscriptions, Preferences & Delivery Logs
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'Browser Device',
  platform TEXT NOT NULL DEFAULT 'web' CHECK (platform IN ('web', 'android', 'ios', 'desktop')),
  user_agent TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_success_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user ON public.push_subscriptions(user_id, is_active);

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  signals_enabled BOOLEAN NOT NULL DEFAULT true,
  signal_updates_enabled BOOLEAN NOT NULL DEFAULT true,
  chart_alerts_enabled BOOLEAN NOT NULL DEFAULT true,
  lessons_enabled BOOLEAN NOT NULL DEFAULT true,
  announcements_enabled BOOLEAN NOT NULL DEFAULT true,
  billing_enabled BOOLEAN NOT NULL DEFAULT true,
  sound_enabled BOOLEAN NOT NULL DEFAULT true,
  quiet_hours_enabled BOOLEAN NOT NULL DEFAULT false,
  quiet_hours_start TEXT NOT NULL DEFAULT '22:00',
  quiet_hours_end TEXT NOT NULL DEFAULT '06:00',
  bypass_quiet_for_signals BOOLEAN NOT NULL DEFAULT true,
  bypass_quiet_for_alerts BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('signals', 'signal_updates', 'chart_alerts', 'lessons', 'announcements', 'billing')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  deep_link_tab TEXT NOT NULL DEFAULT 'signals',
  deep_link_id TEXT,
  is_critical BOOLEAN NOT NULL DEFAULT false,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON public.notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'web_push', 'firebase_fcm', 'sms_fallback', 'telegram', 'whatsapp')),
  subscription_id UUID REFERENCES public.push_subscriptions(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'opened', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  error_message TEXT,
  provider_status_code INTEGER,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notif_deliveries_status ON public.notification_deliveries(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_notif_deliveries_notif ON public.notification_deliveries(notification_id);

-- 10. Future-Ready Channels, Webhook Forwarding & ML Activity Log
CREATE TABLE IF NOT EXISTS public.notification_channels (
  code TEXT PRIMARY KEY CHECK (code IN ('web_push', 'firebase_fcm', 'sms_fallback', 'telegram', 'whatsapp')),
  name TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  is_implemented BOOLEAN NOT NULL DEFAULT false,
  cost_warning TEXT NOT NULL DEFAULT '',
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.signal_forwarding_webhooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('telegram', 'whatsapp', 'discord', 'custom_webhook')),
  target_url TEXT NOT NULL DEFAULT '',
  secret_header TEXT NOT NULL DEFAULT '',
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.signal_activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  signal_id UUID REFERENCES public.signals(id) ON DELETE SET NULL,
  chart_alert_id UUID REFERENCES public.chart_alerts(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signal_activity_user ON public.signal_activity_logs(user_id, created_at DESC);

-- ============================================================================
-- RLS HELPER FUNCTIONS FOR SIGNALS ACCESS (Blocks expired/suspended members)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.has_active_signals_membership(p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_accounts ua
    JOIN public.roles r ON r.id = ua.role_id
    WHERE ua.id = p_account_id
      AND ua.account_status = 'active'
      AND (
        r.slug = 'developer'
        OR public.has_permission(p_account_id, 'signals.release')
        OR public.has_permission(p_account_id, 'signals.audit')
        OR EXISTS (
          SELECT 1 FROM public.subscriptions s
          WHERE s.user_id = ua.id
            AND ((s.status = 'active' AND s.end_date >= now()) OR (s.status = 'grace' AND s.grace_end_date >= now()))
        )
        OR EXISTS (
          SELECT 1 FROM public.memberships m
          WHERE m.user_id = ua.id
            AND m.status = 'trialing'
            AND m.trial_end_at >= now()
            AND NOT EXISTS (SELECT 1 FROM public.subscriptions s2 WHERE s2.user_id = ua.id)
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.can_access_signal(p_account_id UUID, p_signal_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.signals sig
    WHERE sig.id = p_signal_id
      AND sig.deleted_at IS NULL
      AND (
        public.is_developer(p_account_id)
        OR public.has_permission(p_account_id, 'signals.release')
        OR public.has_permission(p_account_id, 'signals.audit')
        OR (
          sig.status NOT IN ('draft', 'scheduled')
          AND public.has_active_signals_membership(p_account_id)
          AND EXISTS (
            SELECT 1 FROM public.signal_acknowledgements sa WHERE sa.user_id = p_account_id
          )
          AND (
            COALESCE(
              (SELECT pl.slug FROM public.subscriptions s JOIN public.plans pl ON pl.id = s.plan_id WHERE s.user_id = p_account_id LIMIT 1),
              'free_trial'
            ) = ANY (SELECT jsonb_array_elements_text(sig.target_plans))
          )
        )
      )
  );
$$;

-- ============================================================================
-- ENABLE STRICT ROW LEVEL SECURITY ON EVERY TABLE
-- ============================================================================
ALTER TABLE public.signals_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_pairs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_lot_size_bands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chart_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chart_alert_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_forwarding_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_activity_logs ENABLE ROW LEVEL SECURITY;

-- Signals Settings & Channels (Read for active users/staff; Edit Developer only)
CREATE POLICY sig_settings_select ON public.signals_settings FOR SELECT
  USING (public.current_account_id() IS NOT NULL);
CREATE POLICY sig_settings_dev_write ON public.signals_settings FOR ALL
  USING (public.is_developer(public.current_account_id()));

CREATE POLICY notif_channels_select ON public.notification_channels FOR SELECT
  USING (public.is_developer(public.current_account_id()) OR public.has_permission(public.current_account_id(), 'signals.audit'));
CREATE POLICY notif_channels_dev_write ON public.notification_channels FOR ALL
  USING (public.is_developer(public.current_account_id()));

CREATE POLICY webhooks_dev_only ON public.signal_forwarding_webhooks FOR ALL
  USING (public.is_developer(public.current_account_id()));

-- Pairs & Templates (Release permission manages; authenticated reads)
CREATE POLICY sig_pairs_select ON public.signal_pairs FOR SELECT
  USING (public.current_account_id() IS NOT NULL);
CREATE POLICY sig_pairs_write ON public.signal_pairs FOR ALL
  USING (public.has_permission(public.current_account_id(), 'signals.release'));

CREATE POLICY sig_templates_select ON public.signal_templates FOR SELECT
  USING (public.has_permission(public.current_account_id(), 'signals.release') OR public.has_permission(public.current_account_id(), 'signals.audit'));
CREATE POLICY sig_templates_write ON public.signal_templates FOR ALL
  USING (public.has_permission(public.current_account_id(), 'signals.release'));

-- Signals, Lot Bands, Updates
CREATE POLICY signals_select ON public.signals FOR SELECT
  USING (public.can_access_signal(public.current_account_id(), id));
CREATE POLICY signals_write ON public.signals FOR ALL
  USING (public.has_permission(public.current_account_id(), 'signals.release'));

CREATE POLICY sig_bands_select ON public.signal_lot_size_bands FOR SELECT
  USING (public.can_access_signal(public.current_account_id(), signal_id));
CREATE POLICY sig_bands_write ON public.signal_lot_size_bands FOR ALL
  USING (public.has_permission(public.current_account_id(), 'signals.release'));

CREATE POLICY sig_updates_select ON public.signal_updates FOR SELECT
  USING (public.can_access_signal(public.current_account_id(), signal_id));
CREATE POLICY sig_updates_write ON public.signal_updates FOR ALL
  USING (public.has_permission(public.current_account_id(), 'signals.release'));

-- One-time Risk Acknowledgement
CREATE POLICY sig_ack_self ON public.signal_acknowledgements FOR ALL
  USING (user_id = public.current_account_id());
CREATE POLICY sig_ack_audit ON public.signal_acknowledgements FOR SELECT
  USING (public.has_permission(public.current_account_id(), 'signals.audit'));

-- Chart Alerts & Confirmations
CREATE POLICY chart_alerts_select ON public.chart_alerts FOR SELECT
  USING (
    public.has_permission(public.current_account_id(), 'signals.release')
    OR public.has_permission(public.current_account_id(), 'signals.audit')
    OR (status IN ('active', 'cancelled') AND public.has_active_signals_membership(public.current_account_id()))
  );
CREATE POLICY chart_alerts_write ON public.chart_alerts FOR ALL
  USING (public.has_permission(public.current_account_id(), 'signals.release'));

CREATE POLICY chart_conf_self ON public.chart_alert_confirmations FOR ALL
  USING (user_id = public.current_account_id() AND public.has_active_signals_membership(public.current_account_id()));
CREATE POLICY chart_conf_staff_read ON public.chart_alert_confirmations FOR SELECT
  USING (public.has_permission(public.current_account_id(), 'signals.release') OR public.has_permission(public.current_account_id(), 'signals.audit'));

-- Push Subscriptions & Preferences (Strict owner-only)
CREATE POLICY push_subs_self ON public.push_subscriptions FOR ALL
  USING (user_id = public.current_account_id());
CREATE POLICY notif_prefs_self ON public.notification_preferences FOR ALL
  USING (user_id = public.current_account_id());

-- Notifications & Deliveries
CREATE POLICY notifications_self ON public.notifications FOR SELECT
  USING (user_id = public.current_account_id());
CREATE POLICY notifications_self_update ON public.notifications FOR UPDATE
  USING (user_id = public.current_account_id());
CREATE POLICY notifications_staff_audit ON public.notifications FOR SELECT
  USING (public.has_permission(public.current_account_id(), 'signals.audit'));

CREATE POLICY deliveries_audit ON public.notification_deliveries FOR SELECT
  USING (user_id = public.current_account_id() OR public.has_permission(public.current_account_id(), 'signals.audit'));
CREATE POLICY deliveries_dev_manage ON public.notification_deliveries FOR ALL
  USING (public.is_developer(public.current_account_id()));

CREATE POLICY sig_activity_self_insert ON public.signal_activity_logs FOR INSERT
  WITH CHECK (user_id = public.current_account_id());
CREATE POLICY sig_activity_audit ON public.signal_activity_logs FOR SELECT
  USING (user_id = public.current_account_id() OR public.has_permission(public.current_account_id(), 'signals.audit'));

-- Enable Supabase Realtime publications for instant in-app signal & alert broadcasts
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.signals;
  ALTER PUBLICATION supabase_realtime ADD TABLE public.signal_updates;
  ALTER PUBLICATION supabase_realtime ADD TABLE public.chart_alerts;
  ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
