-- ============================================================================
-- KwachaFX Foundation Layer — Supabase PostgreSQL Schema & Row Level Security
-- ============================================================================
-- Architecture:
--   • Four-tier RBAC: developer (super admin) > admin > staff > member
--   • Database-level UNIQUE constraints on phone_number, google_email, nrc_number
--   • Immutable audit logs for role/permission changes
--   • Private KYC storage bucket with short-lived signed URL access only
--   • 30-day free trial lock + extensible membership tiers
--   • Location, VPN/proxy/Tor checks, allowed countries, and appeals
--   • Decoy attack logging, blocklist, anomaly alerts, ML-ready activity & error logs
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

-- ----------------------------------------------------------------------------
-- 1. ROLES & PERMISSIONS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE CHECK (slug IN ('developer', 'admin', 'staff', 'member')),
  name TEXT NOT NULL,
  hierarchy_level INTEGER NOT NULL UNIQUE, -- 100=developer, 70=admin, 40=staff, 10=member
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE, -- e.g. 'kyc.review', 'staff.manage', 'security.read'
  module TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (role_id, permission_id)
);

-- ----------------------------------------------------------------------------
-- 2. USER ACCOUNTS (EXTENSIBLE PROFILE & AUTH BINDING)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  role_id UUID NOT NULL REFERENCES public.roles(id),
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  phone_number TEXT NOT NULL UNIQUE,       -- Primary verified phone (+260...)
  phone_verified_at TIMESTAMPTZ,
  google_email CITEXT NOT NULL UNIQUE,     -- Bound Google email
  email_verified_at TIMESTAMPTZ,
  nrc_number TEXT UNIQUE,                  -- Zambian National Registration Card (unique trial lock)
  password_hash TEXT,                      -- Used when password fallback/recovery is enabled
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'suspended', 'deleted')),
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_accounts_role_id ON public.user_accounts(role_id);
CREATE INDEX IF NOT EXISTS idx_user_accounts_created_by ON public.user_accounts(created_by);

CREATE TABLE IF NOT EXISTS public.user_permission_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  granted BOOLEAN NOT NULL DEFAULT true,
  assigned_by UUID NOT NULL REFERENCES public.user_accounts(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, permission_id)
);

CREATE INDEX IF NOT EXISTS idx_user_perm_overrides_user ON public.user_permission_overrides(user_id);

CREATE TABLE IF NOT EXISTS public.role_permission_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  target_user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  action TEXT NOT NULL, -- 'create_admin', 'create_staff', 'grant_permission', 'revoke_permission', 'role_change'
  previous_state JSONB,
  new_state JSONB,
  reason TEXT,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rp_audit_created_at ON public.role_permission_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rp_audit_target ON public.role_permission_audit_log(target_user_id);

-- ----------------------------------------------------------------------------
-- 3. AUTH CHALLENGES & SESSIONS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.otp_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('signup', 'login', 'recovery')),
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_otp_phone_purpose ON public.otp_challenges(phone_number, purpose, created_at DESC);

CREATE TABLE IF NOT EXISTS public.user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  device_fingerprint TEXT,
  user_agent TEXT,
  ip_address INET,
  last_known_lat DOUBLE PRECISION,
  last_known_lng DOUBLE PRECISION,
  last_known_country TEXT,
  last_location_status TEXT NOT NULL DEFAULT 'pending' CHECK (last_location_status IN ('pending', 'allowed', 'blocked', 'gps_required')),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON public.user_sessions(user_id, expires_at DESC);

-- ----------------------------------------------------------------------------
-- 4. KYC, CONSENT, LEGAL DOCUMENTS & DATA DELETION
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.legal_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type TEXT NOT NULL CHECK (doc_type IN ('terms', 'privacy')),
  version TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  risk_warning TEXT NOT NULL,
  is_draft_for_legal_review BOOLEAN NOT NULL DEFAULT true,
  is_current BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (doc_type, version)
);

CREATE TABLE IF NOT EXISTS public.kyc_consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  consent_text_version TEXT NOT NULL,
  accepted_kyc_collection BOOLEAN NOT NULL CHECK (accepted_kyc_collection = true),
  accepted_location_collection BOOLEAN NOT NULL CHECK (accepted_location_collection = true),
  ip_address INET,
  consented_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kyc_consents_user ON public.kyc_consents(user_id, consented_at DESC);

CREATE TABLE IF NOT EXISTS public.kyc_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  consent_id UUID NOT NULL REFERENCES public.kyc_consents(id),
  full_name TEXT NOT NULL,
  nrc_number TEXT NOT NULL UNIQUE,
  nrc_front_path TEXT NOT NULL,
  nrc_back_path TEXT NOT NULL,
  selfie_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason TEXT,
  reviewed_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kyc_submissions_status ON public.kyc_submissions(status, submitted_at DESC);

CREATE TABLE IF NOT EXISTS public.data_deletion_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_review', 'completed', 'rejected')),
  handled_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  admin_notes TEXT,
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deletion_requests_status ON public.data_deletion_requests(status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. FREE TRIAL LOCK & MEMBERSHIP TIERS (FUTURE-READY FOR PAYMENTS/SIGNALS/LESSONS)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.membership_tiers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE CHECK (slug IN ('free_trial', 'standard', 'premium')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  monthly_fee_zmw NUMERIC(12, 2) NOT NULL DEFAULT 0,
  feature_flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  tier_id UUID NOT NULL REFERENCES public.membership_tiers(id),
  status TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'expired', 'suspended')),
  trial_start_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  trial_end_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '30 days'),
  paid_until_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memberships_status_trial ON public.memberships(status, trial_end_at);

-- ----------------------------------------------------------------------------
-- 6. LOCATION, VPN BLOCKING & APPEALS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.allowed_countries (
  country_code CHAR(2) PRIMARY KEY,
  country_name TEXT NOT NULL,
  min_lat DOUBLE PRECISION NOT NULL,
  max_lat DOUBLE PRECISION NOT NULL,
  min_lng DOUBLE PRECISION NOT NULL,
  max_lng DOUBLE PRECISION NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.location_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  session_id UUID REFERENCES public.user_sessions(id) ON DELETE SET NULL,
  ip_address INET,
  ip_country TEXT,
  ip_risk_score INTEGER DEFAULT 0,
  is_vpn BOOLEAN NOT NULL DEFAULT false,
  is_proxy BOOLEAN NOT NULL DEFAULT false,
  is_tor BOOLEAN NOT NULL DEFAULT false,
  gps_lat DOUBLE PRECISION,
  gps_lng DOUBLE PRECISION,
  gps_country TEXT,
  is_mock_location BOOLEAN NOT NULL DEFAULT false,
  result TEXT NOT NULL CHECK (result IN ('allow', 'block', 'require_gps')),
  reason TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_location_checks_user ON public.location_checks(user_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS public.location_appeals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  location_check_id UUID REFERENCES public.location_checks(id) ON DELETE SET NULL,
  contact_email CITEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected')),
  reviewed_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  admin_notes TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_location_appeals_status ON public.location_appeals(status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 7. SECURITY LAYER, BLOCKLIST, ACTIVITY & ERROR LOGGING
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.attack_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ip_address INET,
  device_fingerprint TEXT,
  user_agent TEXT,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL,
  rule_triggered TEXT NOT NULL, -- 'decoy_endpoint', 'duplicate_trial', 'brute_force', 'rate_limit', 'privilege_escalation'
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  payload_summary JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attack_logs_created ON public.attack_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attack_logs_ip ON public.attack_logs(ip_address);

CREATE TABLE IF NOT EXISTS public.blocklist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  block_type TEXT NOT NULL CHECK (block_type IN ('ip', 'device_fingerprint', 'phone', 'email')),
  block_value TEXT NOT NULL,
  reason TEXT NOT NULL,
  is_permanent BOOLEAN NOT NULL DEFAULT false,
  expires_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (block_type, block_value)
);

CREATE INDEX IF NOT EXISTS idx_blocklist_lookup ON public.blocklist(block_type, block_value);

CREATE TABLE IF NOT EXISTS public.security_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('medium', 'high', 'critical')),
  source_ip INET,
  attack_log_id UUID REFERENCES public.attack_logs(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  acknowledged_by UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_alerts_status ON public.security_alerts(status, created_at DESC);

-- Clean ML-ready user activity table
CREATE TABLE IF NOT EXISTS public.user_activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  device_fingerprint TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activity_user_time ON public.user_activity_logs(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.error_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.user_accounts(id) ON DELETE SET NULL,
  module TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('warn', 'error', 'fatal')),
  message TEXT NOT NULL,
  stack_trace TEXT,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_error_logs_created ON public.error_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  key TEXT PRIMARY KEY,
  user_id UUID REFERENCES public.user_accounts(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 8. RBAC SECURITY DEFINER HELPER FUNCTIONS & DELEGATION TRIGGERS
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.current_account_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM public.user_accounts WHERE auth_user_id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_user_role_slug(target_uid UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.slug
  FROM public.user_accounts ua
  JOIN public.roles r ON r.id = ua.role_id
  WHERE ua.id = target_uid
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_developer(target_uid UUID DEFAULT public.current_account_id())
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.get_user_role_slug(target_uid) = 'developer', false);
$$;

CREATE OR REPLACE FUNCTION public.has_permission(target_uid UUID, perm_code TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN target_uid IS NULL THEN false
    WHEN public.is_developer(target_uid) THEN true
    ELSE COALESCE((
      SELECT upo.granted
      FROM public.user_permission_overrides upo
      JOIN public.permissions p ON p.id = upo.permission_id
      WHERE upo.user_id = target_uid AND p.code = perm_code
      LIMIT 1
    ), EXISTS (
      SELECT 1
      FROM public.user_accounts ua
      JOIN public.role_permissions rp ON rp.role_id = ua.role_id
      JOIN public.permissions p ON p.id = rp.permission_id
      WHERE ua.id = target_uid AND p.code = perm_code
    ))
  END;
$$;

CREATE OR REPLACE FUNCTION public.can_delegate_permission(actor_uid UUID, perm_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN public.is_developer(actor_uid) THEN true
    WHEN public.get_user_role_slug(actor_uid) = 'admin' THEN
      EXISTS (
        SELECT 1 FROM public.permissions p
        WHERE p.id = perm_id AND public.has_permission(actor_uid, p.code)
      )
    ELSE false
  END;
$$;

-- Enforce at database trigger level that Admins cannot grant permissions they do not possess
CREATE OR REPLACE FUNCTION public.enforce_permission_delegation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  actor_role TEXT;
  target_role TEXT;
BEGIN
  actor_role := public.get_user_role_slug(NEW.assigned_by);
  target_role := public.get_user_role_slug(NEW.user_id);

  IF actor_role = 'developer' THEN
    RETURN NEW;
  END IF;

  IF actor_role = 'admin' THEN
    IF target_role <> 'staff' THEN
      RAISE EXCEPTION 'Admins may only manage permissions for Staff accounts';
    END IF;
    IF NOT public.can_delegate_permission(NEW.assigned_by, NEW.permission_id) THEN
      RAISE EXCEPTION 'Privilege escalation blocked: Admin cannot delegate an unheld permission';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unauthorized role cannot modify permission overrides';
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_permission_delegation ON public.user_permission_overrides;
CREATE TRIGGER trg_enforce_permission_delegation
  BEFORE INSERT OR UPDATE ON public.user_permission_overrides
  FOR EACH ROW EXECUTE FUNCTION public.enforce_permission_delegation();

-- ----------------------------------------------------------------------------
-- 9. ROW LEVEL SECURITY (RLS) POLICIES
-- ----------------------------------------------------------------------------

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_permission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permission_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kyc_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kyc_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membership_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.allowed_countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attack_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocklist ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;

-- Roles & Permissions metadata readable by authenticated users
CREATE POLICY "roles_read" ON public.roles FOR SELECT TO authenticated USING (true);
CREATE POLICY "permissions_read" ON public.permissions FOR SELECT TO authenticated USING (true);
CREATE POLICY "role_permissions_read" ON public.role_permissions FOR SELECT TO authenticated USING (true);

-- Developer manages roles & default mappings
CREATE POLICY "developer_all_roles" ON public.roles FOR ALL TO authenticated USING (public.is_developer()) WITH CHECK (public.is_developer());
CREATE POLICY "developer_all_permissions" ON public.permissions FOR ALL TO authenticated USING (public.is_developer()) WITH CHECK (public.is_developer());
CREATE POLICY "developer_all_role_permissions" ON public.role_permissions FOR ALL TO authenticated USING (public.is_developer()) WITH CHECK (public.is_developer());

-- User accounts: self read, or Developer, or Admin/Staff with users.read
CREATE POLICY "users_read_own_or_authorized" ON public.user_accounts
  FOR SELECT TO authenticated
  USING (
    id = public.current_account_id()
    OR public.is_developer()
    OR public.has_permission(public.current_account_id(), 'users.read')
    OR (public.get_user_role_slug(public.current_account_id()) = 'admin' AND created_by = public.current_account_id())
  );

CREATE POLICY "users_insert_hierarchy" ON public.user_accounts
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_developer()
    OR (
      public.has_permission(public.current_account_id(), 'staff.manage')
      AND public.get_user_role_slug(public.current_account_id()) = 'admin'
      AND role_id = (SELECT id FROM public.roles WHERE slug = 'staff')
    )
  );

-- Permission overrides: Developer all; Admin can manage only staff overrides within own permissions
CREATE POLICY "overrides_read" ON public.user_permission_overrides
  FOR SELECT TO authenticated
  USING (
    user_id = public.current_account_id()
    OR public.is_developer()
    OR public.has_permission(public.current_account_id(), 'staff.manage')
  );

CREATE POLICY "overrides_write" ON public.user_permission_overrides
  FOR ALL TO authenticated
  USING (
    public.is_developer()
    OR (
      public.has_permission(public.current_account_id(), 'staff.manage')
      AND public.can_delegate_permission(public.current_account_id(), permission_id)
    )
  )
  WITH CHECK (
    public.is_developer()
    OR (
      public.has_permission(public.current_account_id(), 'staff.manage')
      AND public.can_delegate_permission(public.current_account_id(), permission_id)
    )
  );

-- Audit log: Developer and audit.read only, immutable (insert only, no update/delete)
CREATE POLICY "audit_read" ON public.role_permission_audit_log
  FOR SELECT TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'audit.read'));

-- Sessions: users see own sessions; Developer sees all
CREATE POLICY "sessions_own_or_dev" ON public.user_sessions
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer());

-- Legal docs & membership tiers: readable publicly, editable by Developer or legal.edit / tiers.manage
CREATE POLICY "legal_public_read" ON public.legal_documents FOR SELECT USING (true);
CREATE POLICY "legal_authorized_write" ON public.legal_documents
  FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'legal.edit'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'legal.edit'));

CREATE POLICY "tiers_public_read" ON public.membership_tiers FOR SELECT USING (true);
CREATE POLICY "tiers_authorized_write" ON public.membership_tiers
  FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'tiers.manage'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'tiers.manage'));

-- Consents & KYC: strictly owner or Developer or Admin with kyc.review
CREATE POLICY "consents_own_or_kyc" ON public.kyc_consents
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'kyc.review'));

CREATE POLICY "consents_insert_own" ON public.kyc_consents
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_account_id());

CREATE POLICY "kyc_select_own_or_reviewer" ON public.kyc_submissions
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'kyc.review'));

CREATE POLICY "kyc_insert_own" ON public.kyc_submissions
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_account_id());

CREATE POLICY "kyc_update_reviewer" ON public.kyc_submissions
  FOR UPDATE TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'kyc.review'));

-- Deletion requests
CREATE POLICY "deletion_select_own_or_authorized" ON public.data_deletion_requests
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'privacy.deletion'));

CREATE POLICY "deletion_insert_own" ON public.data_deletion_requests
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.current_account_id());

CREATE POLICY "deletion_update_authorized" ON public.data_deletion_requests
  FOR UPDATE TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'privacy.deletion'));

-- Memberships
CREATE POLICY "memberships_own_or_authorized" ON public.memberships
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'users.read'));

-- Allowed countries & location checks/appeals
CREATE POLICY "countries_read" ON public.allowed_countries FOR SELECT USING (true);
CREATE POLICY "countries_write_authorized" ON public.allowed_countries
  FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'location.manage'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'location.manage'));

CREATE POLICY "location_checks_own_or_authorized" ON public.location_checks
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'location.manage'));

CREATE POLICY "appeals_own_or_authorized" ON public.location_appeals
  FOR SELECT TO authenticated
  USING (user_id = public.current_account_id() OR public.is_developer() OR public.has_permission(public.current_account_id(), 'location.manage'));

CREATE POLICY "appeals_update_authorized" ON public.location_appeals
  FOR UPDATE TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'location.manage'));

-- Security, activity & error logs: Developer or explicitly granted permission only
CREATE POLICY "attack_logs_authorized" ON public.attack_logs
  FOR SELECT TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'security.read'));

CREATE POLICY "blocklist_authorized" ON public.blocklist
  FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'security.manage'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'security.manage'));

CREATE POLICY "alerts_authorized" ON public.security_alerts
  FOR ALL TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'security.read'))
  WITH CHECK (public.is_developer() OR public.has_permission(public.current_account_id(), 'security.manage'));

CREATE POLICY "activity_authorized" ON public.user_activity_logs
  FOR SELECT TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'audit.read'));

CREATE POLICY "error_logs_developer_only" ON public.error_logs
  FOR SELECT TO authenticated
  USING (public.is_developer() OR public.has_permission(public.current_account_id(), 'errors.read'));

-- ----------------------------------------------------------------------------
-- 10. PRIVATE SUPABASE STORAGE BUCKET FOR KYC DOCUMENTS
-- ----------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'kyc-documents',
  'kyc-documents',
  false,
  5242880, -- 5 MB max per file
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

-- Members upload ONLY into their own folder (<user_id>/...)
CREATE POLICY "kyc_storage_upload_own" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'kyc-documents'
    AND (storage.foldername(name))[1] = public.current_account_id()::text
  );

-- Only Developer or Admin with kyc.review can read objects / generate short-lived signed URLs
CREATE POLICY "kyc_storage_read_authorized" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'kyc-documents'
    AND (
      public.is_developer()
      OR public.has_permission(public.current_account_id(), 'kyc.review')
    )
  );
