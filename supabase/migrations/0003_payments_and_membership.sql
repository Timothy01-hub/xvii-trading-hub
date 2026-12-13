-- ============================================================================
-- XVII™ | Trading hub — Prompt 2: Payments, Subscriptions & Membership Schema
-- ============================================================================
-- Covers:
--   • plans (Free Trial, Standard, Premium + Developer-editable pricing/flags)
--   • subscriptions (active, grace, expired, cancelled + early renewal extension)
--   • payments (ZMW mobile money, unique references, policy acceptance, tax/fee)
--   • payment_events (immutable webhook log with raw payload & signature status)
--   • promo_codes (expiry date, usage limit, percent or fixed ZMW discount)
--   • refunds (member request + admin/developer audit-logged handling)
--   • receipts (immutable printable receipt records)
--   • payment_settings (active provider, bank card toggle, grace days, tax/fee)
--   • reconciliation_logs & renewal_notifications (7d, 3d, 1d, 0d reminders)
--   • legal_documents extended with 'refund' policy draft
--   • Strict Row Level Security (RLS) on every table + Supabase Realtime on payments
-- ============================================================================

-- 1. Extend permissions for granular Payments, Plans & Refunds delegation
INSERT INTO public.permissions (code, module, name, description) VALUES
  ('plans.manage', 'Membership', 'Manage Plans & Pricing', 'Create, edit, price, and deactivate membership plans.'),
  ('payments.read', 'Payments', 'View Payments & Subscriptions', 'View payment ledger, member subscriptions, and failed/pending transactions.'),
  ('payments.manage', 'Payments', 'Manual Subscription Control', 'Manually activate or extend member subscriptions with mandatory audit reason.'),
  ('refunds.manage', 'Payments', 'Handle Refund Requests', 'Approve, execute, or reject member refund requests.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.slug = 'developer'
  AND p.code IN ('plans.manage', 'payments.read', 'payments.manage', 'refunds.manage')
ON CONFLICT DO NOTHING;

-- 2. Extend legal_documents doc_type check to allow Refund and Cancellation Policy
ALTER TABLE public.legal_documents
  DROP CONSTRAINT IF EXISTS legal_documents_doc_type_check;

ALTER TABLE public.legal_documents
  ADD CONSTRAINT legal_documents_doc_type_check
  CHECK (doc_type IN ('terms', 'privacy', 'refund'));

-- 3. Membership Plans Table
CREATE TABLE IF NOT EXISTS public.plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  price NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  currency TEXT NOT NULL DEFAULT 'ZMW',
  billing_period TEXT NOT NULL CHECK (billing_period IN ('trial', 'monthly', 'quarterly', 'yearly')),
  feature_flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_plans_active_sort ON public.plans(is_active, sort_order ASC);

-- 4. Payment & Billing Settings (Singleton)
CREATE TABLE IF NOT EXISTS public.payment_settings (
  key TEXT PRIMARY KEY DEFAULT 'default',
  active_provider TEXT NOT NULL DEFAULT 'mock' CHECK (active_provider IN ('mock', 'aggregator')),
  aggregator_name TEXT NOT NULL DEFAULT 'ZamPay Sandbox',
  bank_card_enabled BOOLEAN NOT NULL DEFAULT false,
  grace_period_days INTEGER NOT NULL DEFAULT 3 CHECK (grace_period_days >= 0 AND grace_period_days <= 30),
  tax_rate_percent NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0 AND tax_rate_percent <= 50),
  platform_fee_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (platform_fee_zmw >= 0),
  reconcile_after_minutes INTEGER NOT NULL DEFAULT 3 CHECK (reconcile_after_minutes >= 1),
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Promo / Discount Codes
CREATE TABLE IF NOT EXISTS public.promo_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'fixed_zmw')),
  discount_value NUMERIC(12, 2) NOT NULL CHECK (discount_value > 0),
  max_uses INTEGER NOT NULL DEFAULT 100 CHECK (max_uses >= 1),
  times_used INTEGER NOT NULL DEFAULT 0 CHECK (times_used >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_promo_codes_code ON public.promo_codes(code);

-- 6. Payments Table (never stores PINs or full card PAN/CVV)
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE,
  provider_reference TEXT UNIQUE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES public.plans(id),
  promo_code_id UUID REFERENCES public.promo_codes(id) ON DELETE SET NULL,
  provider_name TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('airtel_money', 'mtn_money', 'bank_card')),
  phone_number TEXT,
  base_amount_zmw NUMERIC(12, 2) NOT NULL CHECK (base_amount_zmw >= 0),
  discount_amount_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount_amount_zmw >= 0),
  tax_amount_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (tax_amount_zmw >= 0),
  fee_amount_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (fee_amount_zmw >= 0),
  total_amount_zmw NUMERIC(12, 2) NOT NULL CHECK (total_amount_zmw >= 0),
  currency TEXT NOT NULL DEFAULT 'ZMW',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled', 'expired', 'refunded')),
  failure_reason TEXT,
  refund_policy_version TEXT NOT NULL,
  accepted_refund_policy_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  projected_end_date TIMESTAMPTZ NOT NULL,
  processed_webhook_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_user_created ON public.payments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_status_created ON public.payments(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_reference ON public.payments(reference);

-- 7. Subscriptions Table
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES public.plans(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'grace', 'expired', 'cancelled')),
  start_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  end_date TIMESTAMPTZ NOT NULL,
  grace_end_date TIMESTAMPTZ,
  last_payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  manual_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_status_end ON public.subscriptions(status, end_date);

-- 8. Payment Events (Immutable Webhook Audit Trail)
CREATE TABLE IF NOT EXISTS public.payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  reference TEXT,
  provider_name TEXT NOT NULL,
  event_type TEXT NOT NULL,
  signature_valid BOOLEAN NOT NULL DEFAULT false,
  raw_payload JSONB NOT NULL,
  processing_result TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_events_received ON public.payment_events(received_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_events_reference ON public.payment_events(reference);

-- 9. Receipts Table (Viewable & Printable as PDF)
CREATE TABLE IF NOT EXISTS public.receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number TEXT NOT NULL UNIQUE,
  payment_id UUID NOT NULL UNIQUE REFERENCES public.payments(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  plan_name TEXT NOT NULL,
  billing_period TEXT NOT NULL,
  payment_method TEXT NOT NULL,
  phone_number TEXT,
  subtotal_zmw NUMERIC(12, 2) NOT NULL,
  discount_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0,
  tax_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0,
  fee_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_zmw NUMERIC(12, 2) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'ZMW',
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_receipts_user_issued ON public.receipts(user_id, issued_at DESC);

-- 10. Refunds Table
CREATE TABLE IF NOT EXISTS public.refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  amount_zmw NUMERIC(12, 2) NOT NULL CHECK (amount_zmw > 0),
  currency TEXT NOT NULL DEFAULT 'ZMW',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'processed', 'failed')),
  provider_refund_ref TEXT,
  admin_notes TEXT,
  handled_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refunds_status_created ON public.refunds(status, created_at DESC);

-- 11. Reconciliation Logs & Renewal Notifications
CREATE TABLE IF NOT EXISTS public.reconciliation_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  reference TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  previous_status TEXT NOT NULL,
  resolved_status TEXT NOT NULL,
  details TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_checked ON public.reconciliation_logs(checked_at DESC);

CREATE TABLE IF NOT EXISTS public.renewal_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  subscription_id UUID NOT NULL REFERENCES public.subscriptions(id) ON DELETE CASCADE,
  reminder_type TEXT NOT NULL CHECK (reminder_type IN ('7_days', '3_days', '1_day', 'expiry_day')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  channel_status TEXT NOT NULL DEFAULT 'queued' CHECK (channel_status IN ('queued', 'sent', 'dismissed')),
  due_date TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, reminder_type, due_date)
);

CREATE INDEX IF NOT EXISTS idx_renewal_notif_user ON public.renewal_notifications(user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- ROW LEVEL SECURITY (RLS) ON EVERY PAYMENT & MEMBERSHIP TABLE
-- ----------------------------------------------------------------------------

ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reconciliation_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.renewal_notifications ENABLE ROW LEVEL SECURITY;

-- Plans: readable by anyone signed in (or public pricing), editable by Developer or plans.manage/tiers.manage
CREATE POLICY "plans_read_all" ON public.plans FOR SELECT USING (true);
CREATE POLICY "plans_manage_authorized" ON public.plans
  FOR ALL TO authenticated
  USING (
    public.is_developer()
    OR public.has_permission(public.current_account_id(), 'plans.manage')
    OR public.has_permission(public.current_account_id(), 'tiers.manage')
  )
  WITH CHECK (
    public.is_developer()
    OR public.has_permission(public.current_account_id(), 'plans.manage')
    OR public.has_permission(public.current_account_id(), 'tiers.manage')
  );

-- Payment settings: authenticated can read safe non-secret flags; only Developer edits
CREATE POLICY "payment_settings_read" ON public.payment_settings FOR SELECT TO authenticated USING (true);
CREATE POLICY "payment_settings_dev_write" ON public.payment_settings
  FOR ALL TO authenticated
  USING (public.is_developer())
  WITH CHECK (public.is_developer());

-- Promo codes: only Developer manages; Edge Functions validate on server with service_role
CREATE POLICY "promo_codes_dev_all" ON public.promo_codes
  FOR ALL TO authenticated
  USING (public.is_developer())
  WITH CHECK (public.is_developer());

-- Payments: Member sees own payments; Admin/Staff with payments.read and Developer see all.
-- Browser NEVER directly inserts/updates succeeded payments (Edge Functions use service_role).
CREATE POLICY "payments_select_own_or_authorized" ON public.payments
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_account_id()
    OR public.is_developer()
    OR public.has_permission(public.current_account_id(), 'payments.read')
  );

-- Subscriptions: Member sees own; Admin/Staff with payments.read or users.read and Developer see all.
CREATE POLICY "subscriptions_select_own_or_authorized" ON public.subscriptions
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_account_id()
    OR public.is_developer()
    OR public.has_permission(public.current_account_id(), 'payments.read')
    OR public.has_permission(public.current_account_id(), 'users.read')
  );

-- Payment events & reconciliation logs: Developer only
CREATE POLICY "payment_events_dev_only" ON public.payment_events
  FOR SELECT TO authenticated
  USING (public.is_developer());

CREATE POLICY "reconciliation_logs_dev_only" ON public.reconciliation_logs
  FOR SELECT TO authenticated
  USING (public.is_developer());

-- Receipts: Member sees own; Developer and payments.read see all
CREATE POLICY "receipts_select_own_or_authorized" ON public.receipts
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_account_id()
    OR public.is_developer()
    OR public.has_permission(public.current_account_id(), 'payments.read')
  );

-- Refunds: Member reads & inserts own requests; Developer or refunds.manage handles them
CREATE POLICY "refunds_select_own_or_authorized" ON public.refunds
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_account_id()
    OR public.is_developer()
    OR public.has_permission(public.current_account_id(), 'refunds.manage')
    OR public.has_permission(public.current_account_id(), 'payments.read')
  );

CREATE POLICY "refunds_insert_own" ON public.refunds
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_account_id());

CREATE POLICY "refunds_update_authorized" ON public.refunds
  FOR UPDATE TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'refunds.manage'));

-- Renewal notifications: Member sees own & can dismiss; Developer reads all
CREATE POLICY "renewal_notif_select_own_or_dev" ON public.renewal_notifications
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer());

CREATE POLICY "renewal_notif_update_own" ON public.renewal_notifications
  FOR UPDATE TO authenticated
  USING (user_id = public.current_account_id())
  WITH CHECK (user_id = public.current_account_id());

-- Enable Supabase Realtime on payments table for live checkout status updates
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.payments;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- ----------------------------------------------------------------------------
-- SEED INITIAL PLANS, SETTINGS & REFUND POLICY DRAFT
-- ----------------------------------------------------------------------------

INSERT INTO public.payment_settings (
  key, active_provider, aggregator_name, bank_card_enabled,
  grace_period_days, tax_rate_percent, platform_fee_zmw, reconcile_after_minutes
) VALUES (
  'default', 'mock', 'ZamPay Sandbox (Mock)', false, 3, 0.00, 0.00, 3
) ON CONFLICT (key) DO NOTHING;

INSERT INTO public.plans (slug, name, description, price, currency, billing_period, feature_flags, is_active, sort_order) VALUES
  (
    'free_trial',
    'Free Trial (30 Days)',
    'One-time 30-day verified member trial locked to unique phone, Google email, and Zambian NRC.',
    0.00,
    'ZMW',
    'trial',
    '{"trial_days": 30, "lessons_preview": true, "signals_delayed": true, "community_read": true}'::jsonb,
    true,
    1
  ),
  (
    'standard',
    'Standard',
    'Core forex curriculum, daily Zambia market briefings, and standard signal updates.',
    350.00,
    'ZMW',
    'monthly',
    '{"lessons_full": true, "signals_standard": true, "community_write": true, "support_standard": true}'::jsonb,
    true,
    2
  ),
  (
    'premium',
    'Premium',
    'Complete institutional forex track, real-time trading signals, mentorship sessions, and priority support.',
    850.00,
    'ZMW',
    'monthly',
    '{"lessons_full": true, "signals_realtime": true, "mentorship": true, "priority_support": true}'::jsonb,
    true,
    3
  )
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.legal_documents (doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
VALUES (
  'refund',
  '1.0-draft',
  'Refund and Cancellation Policy (Draft for Legal Review)',
  'RISK WARNING: Trading foreign exchange (forex) carriers substantial risk of loss and is not suitable for every investor. All signals and lessons are strictly educational and not financial advice. Subscription fees pay for digital educational access only, not guaranteed trading returns.',
  E'1. Mobile Money Subscription Nature\nPaid memberships on XVII™ | Trading hub (Standard and Premium plans) are billed in Zambian Kwacha (ZMW) via Airtel Money or MTN Mobile Money on a non-auto-renewing basis. You will never be charged automatically without approving a payment prompt on your mobile phone.\n\n2. Cancellations & Early Renewal\nBecause mobile money payments do not auto-renew, cancelling simply stops future reminders while preserving your remaining paid days until expiry. Renewing early adds the new billing period onto your existing remaining time.\n\n3. Refund Eligibility\nDuplicate charges, technical double-debits, or verified failed activations within 48 hours of payment are eligible for a full ZMW refund to the originating mobile money number. Requests for partial refunds after significant curriculum or signal access may be declined following Admin or Developer review.\n\n4. How to Request a Refund\nMembers can submit a refund request directly from Payment History. Approved refunds are processed back through the payment provider and logged with an official audit trail.\n\n[DRAFT NOTICE: Marked as draft pending formal review under Zambian consumer protection law.]',
  true,
  true
)
ON CONFLICT (doc_type, version) DO NOTHING;
