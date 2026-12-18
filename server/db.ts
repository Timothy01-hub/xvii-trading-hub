import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * True when running inside the Cloudflare Worker / Durable Object build (see worker/).
 * There the SQLite database is the Durable Object's built-in SQLite storage and the
 * local filesystem is ephemeral, so private files must go to Supabase Storage.
 */
export const IS_CLOUDFLARE_WORKER =
  typeof navigator !== 'undefined' && (navigator as { userAgent?: string }).userAgent === 'Cloudflare-Workers';

const BASE_DIR = IS_CLOUDFLARE_WORKER ? '/tmp' : process.cwd();
const DATA_DIR = path.resolve(BASE_DIR, '.data');
const PRIVATE_KYC_DIR = path.resolve(BASE_DIR, '.private-kyc-storage');
const PRIVATE_LESSONS_MEDIA_DIR = path.resolve(BASE_DIR, '.private-lessons-storage');

for (const dir of [DATA_DIR, PRIVATE_KYC_DIR, PRIVATE_LESSONS_MEDIA_DIR]) {
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  } catch {
    // Read-only or ephemeral filesystem (Cloudflare Workers): private files use Supabase Storage instead
  }
}

export const KYC_STORAGE_ROOT = PRIVATE_KYC_DIR;
export const LESSONS_MEDIA_ROOT = PRIVATE_LESSONS_MEDIA_DIR;

const dbPath = path.join(DATA_DIR, 'kwachafx.sqlite');
export const db = new DatabaseSync(dbPath);

db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

export function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE CHECK (slug IN ('developer', 'admin', 'staff', 'member')),
      name TEXT NOT NULL,
      hierarchy_level INTEGER NOT NULL UNIQUE,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      module TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (role_id, permission_id)
    );

    CREATE TABLE IF NOT EXISTS user_accounts (
      id TEXT PRIMARY KEY,
      role_id TEXT NOT NULL REFERENCES roles(id),
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      full_name TEXT NOT NULL,
      phone_number TEXT NOT NULL UNIQUE,
      phone_verified_at TEXT,
      google_email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email_verified_at TEXT,
      nrc_number TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'suspended', 'deleted')),
      theme_preference TEXT NOT NULL DEFAULT 'system' CHECK (theme_preference IN ('light', 'dark', 'system')),
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_permission_overrides (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
      granted INTEGER NOT NULL DEFAULT 1,
      assigned_by TEXT NOT NULL REFERENCES user_accounts(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, permission_id)
    );

    CREATE TABLE IF NOT EXISTS role_permission_audit_log (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      target_user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      previous_state TEXT,
      new_state TEXT,
      reason TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS otp_challenges (
      id TEXT PRIMARY KEY,
      phone_number TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('signup', 'login', 'recovery')),
      otp_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      device_fingerprint TEXT,
      user_agent TEXT,
      ip_address TEXT,
      last_known_lat REAL,
      last_known_lng REAL,
      last_known_country TEXT,
      last_location_status TEXT NOT NULL DEFAULT 'pending' CHECK (last_location_status IN ('pending', 'allowed', 'blocked', 'gps_required')),
      last_location_reason TEXT,
      last_location_check_id TEXT,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS developer_impersonations (
      session_id TEXT PRIMARY KEY REFERENCES user_sessions(id) ON DELETE CASCADE,
      actor_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      target_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS legal_documents (
      id TEXT PRIMARY KEY,
      doc_type TEXT NOT NULL CHECK (doc_type IN ('terms', 'privacy', 'refund')),
      version TEXT NOT NULL,
      title TEXT NOT NULL,
      risk_warning TEXT NOT NULL,
      content TEXT NOT NULL,
      is_draft_for_legal_review INTEGER NOT NULL DEFAULT 1,
      is_current INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (doc_type, version)
    );

    CREATE TABLE IF NOT EXISTS kyc_consents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      consent_text_version TEXT NOT NULL,
      accepted_kyc_collection INTEGER NOT NULL CHECK (accepted_kyc_collection = 1),
      accepted_location_collection INTEGER NOT NULL CHECK (accepted_location_collection = 1),
      ip_address TEXT,
      consented_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS kyc_submissions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES user_accounts(id) ON DELETE CASCADE,
      consent_id TEXT NOT NULL REFERENCES kyc_consents(id),
      full_name TEXT NOT NULL,
      nrc_number TEXT NOT NULL UNIQUE,
      nrc_front_path TEXT NOT NULL,
      nrc_back_path TEXT NOT NULL,
      selfie_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      rejection_reason TEXT,
      reviewed_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      reviewed_at TEXT,
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS data_deletion_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_review', 'completed', 'rejected')),
      handled_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      admin_notes TEXT,
      handled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS membership_tiers (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE CHECK (slug IN ('free_trial', 'standard', 'premium')),
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      monthly_fee_zmw REAL NOT NULL DEFAULT 0,
      feature_flags TEXT NOT NULL DEFAULT '{}',
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS memberships (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES user_accounts(id) ON DELETE CASCADE,
      tier_id TEXT NOT NULL REFERENCES membership_tiers(id),
      status TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'expired', 'suspended')),
      trial_start_at TEXT NOT NULL DEFAULT (datetime('now')),
      trial_end_at TEXT NOT NULL,
      paid_until_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS allowed_countries (
      country_code TEXT PRIMARY KEY,
      country_name TEXT NOT NULL,
      min_lat REAL NOT NULL,
      max_lat REAL NOT NULL,
      min_lng REAL NOT NULL,
      max_lng REAL NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS location_checks (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES user_sessions(id) ON DELETE SET NULL,
      ip_address TEXT,
      ip_country TEXT,
      ip_risk_score INTEGER DEFAULT 0,
      is_vpn INTEGER NOT NULL DEFAULT 0,
      is_proxy INTEGER NOT NULL DEFAULT 0,
      is_tor INTEGER NOT NULL DEFAULT 0,
      gps_lat REAL,
      gps_lng REAL,
      gps_country TEXT,
      is_mock_location INTEGER NOT NULL DEFAULT 0,
      result TEXT NOT NULL CHECK (result IN ('allow', 'block', 'require_gps')),
      reason TEXT NOT NULL,
      checked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS location_appeals (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      location_check_id TEXT REFERENCES location_checks(id) ON DELETE SET NULL,
      contact_email TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected')),
      reviewed_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      admin_notes TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attack_logs (
      id TEXT PRIMARY KEY,
      ip_address TEXT,
      device_fingerprint TEXT,
      user_agent TEXT,
      endpoint TEXT NOT NULL,
      method TEXT NOT NULL,
      rule_triggered TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
      payload_summary TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS blocklist (
      id TEXT PRIMARY KEY,
      block_type TEXT NOT NULL CHECK (block_type IN ('ip', 'device_fingerprint', 'phone', 'email')),
      block_value TEXT NOT NULL,
      reason TEXT NOT NULL,
      is_permanent INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (block_type, block_value)
    );

    CREATE TABLE IF NOT EXISTS security_alerts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('medium', 'high', 'critical')),
      source_ip TEXT,
      attack_log_id TEXT REFERENCES attack_logs(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
      acknowledged_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_activity_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      module TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT,
      device_fingerprint TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS error_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      module TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('warn', 'error', 'fatal')),
      message TEXT NOT NULL,
      stack_trace TEXT,
      context TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      user_id TEXT,
      endpoint TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      response_body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      app_name TEXT NOT NULL,
      app_short_name TEXT NOT NULL,
      logo_url TEXT NOT NULL,
      favicon_url TEXT NOT NULL,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS feature_switches (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
      currency TEXT NOT NULL DEFAULT 'ZMW',
      billing_period TEXT NOT NULL CHECK (billing_period IN ('trial', 'monthly', 'quarterly', 'yearly')),
      feature_flags TEXT NOT NULL DEFAULT '{}',
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_settings (
      key TEXT PRIMARY KEY DEFAULT 'default',
      active_provider TEXT NOT NULL DEFAULT 'mock' CHECK (active_provider IN ('mock', 'aggregator')),
      aggregator_name TEXT NOT NULL DEFAULT 'ZamPay Sandbox (Mock)',
      bank_card_enabled INTEGER NOT NULL DEFAULT 0,
      grace_period_days INTEGER NOT NULL DEFAULT 3,
      tax_rate_percent REAL NOT NULL DEFAULT 0,
      platform_fee_zmw REAL NOT NULL DEFAULT 0,
      reconcile_after_minutes INTEGER NOT NULL DEFAULT 3,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS promo_codes (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '',
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'fixed_zmw')),
      discount_value REAL NOT NULL CHECK (discount_value > 0),
      max_uses INTEGER NOT NULL DEFAULT 100,
      times_used INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      provider_reference TEXT UNIQUE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES plans(id),
      promo_code_id TEXT REFERENCES promo_codes(id) ON DELETE SET NULL,
      provider_name TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('airtel_money', 'mtn_money', 'bank_card')),
      phone_number TEXT,
      base_amount_zmw REAL NOT NULL,
      discount_amount_zmw REAL NOT NULL DEFAULT 0,
      tax_amount_zmw REAL NOT NULL DEFAULT 0,
      fee_amount_zmw REAL NOT NULL DEFAULT 0,
      total_amount_zmw REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'ZMW',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled', 'expired', 'refunded')),
      failure_reason TEXT,
      refund_policy_version TEXT NOT NULL,
      accepted_refund_policy_at TEXT NOT NULL DEFAULT (datetime('now')),
      projected_end_date TEXT NOT NULL,
      processed_webhook_at TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES user_accounts(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES plans(id),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'grace', 'expired', 'cancelled')),
      start_date TEXT NOT NULL DEFAULT (datetime('now')),
      end_date TEXT NOT NULL,
      grace_end_date TEXT,
      last_payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
      manual_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_events (
      id TEXT PRIMARY KEY,
      payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
      reference TEXT,
      provider_name TEXT NOT NULL,
      event_type TEXT NOT NULL,
      signature_valid INTEGER NOT NULL DEFAULT 0,
      raw_payload TEXT NOT NULL,
      processing_result TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY,
      receipt_number TEXT NOT NULL UNIQUE,
      payment_id TEXT NOT NULL UNIQUE REFERENCES payments(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      plan_name TEXT NOT NULL,
      billing_period TEXT NOT NULL,
      payment_method TEXT NOT NULL,
      phone_number TEXT,
      subtotal_zmw REAL NOT NULL,
      discount_zmw REAL NOT NULL DEFAULT 0,
      tax_zmw REAL NOT NULL DEFAULT 0,
      fee_zmw REAL NOT NULL DEFAULT 0,
      total_zmw REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'ZMW',
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      issued_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id TEXT PRIMARY KEY,
      payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      amount_zmw REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'ZMW',
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'processed', 'failed')),
      provider_refund_ref TEXT,
      admin_notes TEXT,
      handled_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      handled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reconciliation_logs (
      id TEXT PRIMARY KEY,
      payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
      reference TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      previous_status TEXT NOT NULL,
      resolved_status TEXT NOT NULL,
      details TEXT NOT NULL,
      checked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS renewal_notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      reminder_type TEXT NOT NULL CHECK (reminder_type IN ('7_days', '3_days', '1_day', 'expiry_day')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      channel_status TEXT NOT NULL DEFAULT 'queued' CHECK (channel_status IN ('queued', 'sent', 'dismissed')),
      due_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (subscription_id, reminder_type, due_date)
    );

    -- Prompt 3: Lessons & Learning Module Tables
    CREATE TABLE IF NOT EXISTS lesson_categories (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY,
      category_id TEXT NOT NULL REFERENCES lesson_categories(id),
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      cover_image_url TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT 'Beginner' CHECK (level IN ('Beginner', 'Intermediate', 'Advanced')),
      estimated_duration_minutes INTEGER NOT NULL DEFAULT 30,
      language TEXT NOT NULL DEFAULT 'English',
      tags TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published', 'archived')),
      scheduled_at TEXT,
      published_at TEXT,
      allowed_plan_slugs TEXT NOT NULL DEFAULT '["standard","premium"]',
      custom_fields TEXT NOT NULL DEFAULT '{}',
      is_trading_related INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      deleted_at TEXT,
      deleted_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS course_modules (
      id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT,
      deleted_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      module_id TEXT NOT NULL REFERENCES course_modules(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      estimated_minutes INTEGER NOT NULL DEFAULT 10,
      blocks TEXT NOT NULL DEFAULT '[]',
      is_free_preview INTEGER NOT NULL DEFAULT 0,
      is_trading_related INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published', 'archived')),
      custom_fields TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 1,
      current_version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      deleted_at TEXT,
      deleted_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (course_id, slug)
    );

    CREATE TABLE IF NOT EXISTS lesson_versions (
      id TEXT PRIMARY KEY,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      blocks TEXT NOT NULL,
      is_free_preview INTEGER NOT NULL DEFAULT 0,
      is_trading_related INTEGER NOT NULL DEFAULT 1,
      custom_fields TEXT NOT NULL DEFAULT '{}',
      change_note TEXT NOT NULL DEFAULT '',
      edited_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (lesson_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS lesson_media_assets (
      id TEXT PRIMARY KEY,
      course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
      lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
      media_type TEXT NOT NULL CHECK (media_type IN ('video', 'pdf', 'image')),
      provider TEXT NOT NULL DEFAULT 'local_private' CHECK (provider IN ('cloudflare_stream', 'supabase_storage', 'local_private')),
      storage_key TEXT NOT NULL,
      external_uid TEXT,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      duration_seconds INTEGER,
      uploaded_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS quizzes (
      id TEXT PRIMARY KEY,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      pass_mark_percent INTEGER NOT NULL DEFAULT 70,
      max_attempts INTEGER,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS quiz_questions (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
      question_type TEXT NOT NULL CHECK (question_type IN ('multiple_choice', 'true_false', 'multiple_answer')),
      prompt TEXT NOT NULL,
      options TEXT NOT NULL DEFAULT '[]',
      correct_answers TEXT NOT NULL DEFAULT '[]',
      explanation TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      answers TEXT NOT NULL DEFAULT '{}',
      score_percent INTEGER NOT NULL,
      correct_count INTEGER NOT NULL DEFAULT 0,
      total_questions INTEGER NOT NULL DEFAULT 0,
      passed INTEGER NOT NULL DEFAULT 0,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      submitted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS lesson_progress (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      is_completed INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      last_position_seconds INTEGER NOT NULL DEFAULT 0,
      time_spent_seconds INTEGER NOT NULL DEFAULT 0,
      view_count INTEGER NOT NULL DEFAULT 1,
      last_accessed_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, lesson_id)
    );

    CREATE TABLE IF NOT EXISTS lesson_bookmarks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, lesson_id)
    );

    CREATE TABLE IF NOT EXISTS lesson_notes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      content TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, lesson_id)
    );

    CREATE TABLE IF NOT EXISTS lesson_ai_notes (
      lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
      objectives TEXT NOT NULL DEFAULT '',
      teaching_notes TEXT NOT NULL DEFAULT '',
      key_terms TEXT NOT NULL DEFAULT '',
      common_mistakes TEXT NOT NULL DEFAULT '',
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS course_certificates (
      id TEXT PRIMARY KEY,
      certificate_number TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      member_name TEXT NOT NULL,
      course_title TEXT NOT NULL,
      issued_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, course_id)
    );

    CREATE TABLE IF NOT EXISTS content_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
      lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
      reason_category TEXT NOT NULL CHECK (reason_category IN ('factual_error', 'broken_media', 'inappropriate', 'outdated', 'other')),
      details TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'dismissed')),
      resolution_notes TEXT,
      handled_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      handled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS lesson_comments (
      id TEXT PRIMARY KEY,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      parent_comment_id TEXT REFERENCES lesson_comments(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      is_question INTEGER NOT NULL DEFAULT 0,
      is_resolved INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS scheduled_live_classes (
      id TEXT PRIMARY KEY,
      course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
      lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
      host_user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      starts_at TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      allowed_plan_slugs TEXT NOT NULL DEFAULT '["premium"]',
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'completed', 'cancelled')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_ua_role ON user_accounts(role_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_kyc_status ON kyc_submissions(status, submitted_at);
    CREATE INDEX IF NOT EXISTS idx_attack_created ON attack_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_blocklist_lookup ON blocklist(block_type, block_value);
    CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_user ON user_activity_logs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status, end_date);
    CREATE INDEX IF NOT EXISTS idx_payment_events_received ON payment_events(received_at DESC);
    CREATE INDEX IF NOT EXISTS idx_receipts_user ON receipts(user_id, issued_at DESC);
    CREATE INDEX IF NOT EXISTS idx_refunds_status ON refunds(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_courses_cat_status ON courses(status, category_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_lessons_mod_sort ON lessons(module_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_lesson_progress_user ON lesson_progress(user_id, course_id, last_accessed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user ON quiz_attempts(user_id, quiz_id, submitted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_content_reports_status ON content_reports(status, created_at DESC);

    -- Prompt 4: Signals & Notifications Tables
    CREATE TABLE IF NOT EXISTS signals_settings (
      key TEXT PRIMARY KEY DEFAULT 'default',
      trial_delay_minutes INTEGER NOT NULL DEFAULT 15,
      trial_weekly_limit INTEGER NOT NULL DEFAULT 3,
      trial_hide_lot_sizes INTEGER NOT NULL DEFAULT 1,
      cancel_window_seconds INTEGER NOT NULL DEFAULT 10,
      sms_fallback_enabled INTEGER NOT NULL DEFAULT 0,
      test_mode_developer_only INTEGER NOT NULL DEFAULT 0,
      vapid_subject TEXT NOT NULL DEFAULT 'mailto:ops@xviitrading.zm',
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signal_pairs (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL DEFAULT 'forex',
      pip_decimal_places INTEGER NOT NULL DEFAULT 4,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signal_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      pair TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('BUY', 'SELL')),
      order_type TEXT NOT NULL DEFAULT 'market' CHECK (order_type IN ('market', 'limit', 'stop')),
      timeframe TEXT NOT NULL DEFAULT 'H1',
      risk_percent REAL NOT NULL DEFAULT 1.0,
      analysis_notes TEXT NOT NULL DEFAULT '',
      lot_bands TEXT NOT NULL DEFAULT '{"100":0.01,"500":0.05,"1000":0.10,"5000":0.50}',
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signals (
      id TEXT PRIMARY KEY,
      pair TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('BUY', 'SELL')),
      order_type TEXT NOT NULL DEFAULT 'market' CHECK (order_type IN ('market', 'limit', 'stop')),
      entry_price TEXT NOT NULL,
      entry_zone TEXT NOT NULL DEFAULT '',
      stop_loss TEXT NOT NULL,
      tp1 TEXT NOT NULL,
      tp2 TEXT,
      tp3 TEXT,
      risk_percent REAL NOT NULL DEFAULT 1.0,
      timeframe TEXT NOT NULL DEFAULT 'H1',
      analysis_notes TEXT NOT NULL DEFAULT '',
      chart_image_url TEXT NOT NULL DEFAULT '',
      expiry_at TEXT,
      target_plans TEXT NOT NULL DEFAULT '["free_trial","standard","premium"]',
      target_status TEXT NOT NULL DEFAULT 'active_only' CHECK (target_status IN ('active_only', 'all_eligible')),
      target_custom_group TEXT NOT NULL DEFAULT 'all',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (
        status IN ('draft', 'scheduled', 'active', 'partially_closed', 'tp_hit', 'sl_hit', 'closed_manually', 'cancelled', 'expired')
      ),
      scheduled_at TEXT,
      released_at TEXT,
      cancel_window_ends_at TEXT,
      fanout_dispatched INTEGER NOT NULL DEFAULT 0,
      release_idempotency_key TEXT UNIQUE,
      outcome_pips REAL,
      outcome_r_multiple REAL,
      outcome_result TEXT CHECK (outcome_result IN ('win', 'loss', 'breakeven')),
      closed_at TEXT,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      released_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      deleted_at TEXT,
      deleted_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      delete_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signal_lot_size_bands (
      id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL REFERENCES signals(id) ON DELETE CASCADE,
      account_size_usd INTEGER NOT NULL,
      suggested_lots REAL NOT NULL,
      UNIQUE (signal_id, account_size_usd)
    );

    CREATE TABLE IF NOT EXISTS signal_updates (
      id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL REFERENCES signals(id) ON DELETE CASCADE,
      update_type TEXT NOT NULL CHECK (update_type IN ('move_sl', 'breakeven', 'partial_close', 'close_now', 'cancel')),
      message TEXT NOT NULL,
      new_stop_loss TEXT,
      partial_close_percent INTEGER,
      pips_delta REAL,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signal_acknowledgements (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES user_accounts(id) ON DELETE CASCADE,
      disclaimer_version TEXT NOT NULL,
      ip_address TEXT,
      accepted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chart_alerts (
      id TEXT PRIMARY KEY,
      message TEXT NOT NULL,
      pair TEXT NOT NULL DEFAULT '',
      scheduled_for TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Africa/Lusaka',
      fire_mode TEXT NOT NULL DEFAULT 'now' CHECK (fire_mode IN ('now', 'scheduled')),
      target_plans TEXT NOT NULL DEFAULT '["free_trial","standard","premium"]',
      target_custom_group TEXT NOT NULL DEFAULT 'all',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('scheduled', 'active', 'cancelled', 'expired')),
      fired_at TEXT,
      cancelled_at TEXT,
      cancel_reason TEXT,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chart_alert_confirmations (
      id TEXT PRIMARY KEY,
      chart_alert_id TEXT NOT NULL REFERENCES chart_alerts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      confirmed_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (chart_alert_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      device_label TEXT NOT NULL DEFAULT 'Browser Device',
      platform TEXT NOT NULL DEFAULT 'web' CHECK (platform IN ('web', 'android', 'ios', 'desktop')),
      user_agent TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      fail_count INTEGER NOT NULL DEFAULT 0,
      last_success_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id TEXT PRIMARY KEY REFERENCES user_accounts(id) ON DELETE CASCADE,
      signals_enabled INTEGER NOT NULL DEFAULT 1,
      signal_updates_enabled INTEGER NOT NULL DEFAULT 1,
      chart_alerts_enabled INTEGER NOT NULL DEFAULT 1,
      lessons_enabled INTEGER NOT NULL DEFAULT 1,
      announcements_enabled INTEGER NOT NULL DEFAULT 1,
      billing_enabled INTEGER NOT NULL DEFAULT 1,
      sound_enabled INTEGER NOT NULL DEFAULT 1,
      quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
      quiet_hours_start TEXT NOT NULL DEFAULT '22:00',
      quiet_hours_end TEXT NOT NULL DEFAULT '06:00',
      bypass_quiet_for_signals INTEGER NOT NULL DEFAULT 1,
      bypass_quiet_for_alerts INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN ('signals', 'signal_updates', 'chart_alerts', 'lessons', 'announcements', 'billing')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      deep_link_tab TEXT NOT NULL DEFAULT 'signals',
      deep_link_id TEXT,
      is_critical INTEGER NOT NULL DEFAULT 0,
      is_read INTEGER NOT NULL DEFAULT 0,
      read_at TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id TEXT PRIMARY KEY,
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK (channel IN ('in_app', 'web_push', 'firebase_fcm', 'sms_fallback', 'telegram', 'whatsapp')),
      subscription_id TEXT REFERENCES push_subscriptions(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'opened', 'failed', 'skipped')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_retry_at TEXT,
      error_message TEXT,
      provider_status_code INTEGER,
      sent_at TEXT,
      delivered_at TEXT,
      opened_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notification_channels (
      code TEXT PRIMARY KEY CHECK (code IN ('web_push', 'firebase_fcm', 'sms_fallback', 'telegram', 'whatsapp')),
      name TEXT NOT NULL,
      is_enabled INTEGER NOT NULL DEFAULT 0,
      is_implemented INTEGER NOT NULL DEFAULT 0,
      cost_warning TEXT NOT NULL DEFAULT '',
      config TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signal_forwarding_webhooks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL CHECK (platform IN ('telegram', 'whatsapp', 'discord', 'custom_webhook')),
      target_url TEXT NOT NULL DEFAULT '',
      secret_header TEXT NOT NULL DEFAULT '',
      is_enabled INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS signal_activity_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      signal_id TEXT REFERENCES signals(id) ON DELETE SET NULL,
      chart_alert_id TEXT REFERENCES chart_alerts(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_signals_status_rel ON signals(status, released_at DESC);
    CREATE INDEX IF NOT EXISTS idx_signals_pair ON signals(pair, closed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_signal_updates_sig ON signal_updates(signal_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_chart_alerts_status ON chart_alerts(status, scheduled_for DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notif_deliveries_status ON notification_deliveries(status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_signal_activity_user ON signal_activity_logs(user_id, created_at DESC);
  `);

  // Safe migration for existing SQLite databases created before theme_preference, low_data_mode, or account_size_usd was added
  const cols = db.prepare(`PRAGMA table_info(user_accounts)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'theme_preference')) {
    db.exec(`ALTER TABLE user_accounts ADD COLUMN theme_preference TEXT NOT NULL DEFAULT 'system';`);
  }
  if (!cols.some((c) => c.name === 'low_data_mode')) {
    db.exec(`ALTER TABLE user_accounts ADD COLUMN low_data_mode INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!cols.some((c) => c.name === 'account_size_usd')) {
    db.exec(`ALTER TABLE user_accounts ADD COLUMN account_size_usd INTEGER NOT NULL DEFAULT 500;`);
  }

  // Safe migration if legal_documents had older CHECK constraint without 'trading_disclaimer' or 'signals_disclaimer'
  const legalSchema = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'legal_documents'`)
    .get() as { sql: string } | undefined;
  if (legalSchema && (!legalSchema.sql.includes(`'trading_disclaimer'`) || !legalSchema.sql.includes(`'signals_disclaimer'`))) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE legal_documents_new (
        id TEXT PRIMARY KEY,
        doc_type TEXT NOT NULL CHECK (doc_type IN ('terms', 'privacy', 'refund', 'trading_disclaimer', 'signals_disclaimer')),
        version TEXT NOT NULL,
        title TEXT NOT NULL,
        risk_warning TEXT NOT NULL,
        content TEXT NOT NULL,
        is_draft_for_legal_review INTEGER NOT NULL DEFAULT 1,
        is_current INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (doc_type, version)
      );
      INSERT INTO legal_documents_new SELECT * FROM legal_documents;
      DROP TABLE legal_documents;
      ALTER TABLE legal_documents_new RENAME TO legal_documents;
      PRAGMA foreign_keys = ON;
    `);
  }

  initChatTables();
  seedFoundationData();
}

function seedFoundationData(): void {
  const roles = [
    { id: 'role-developer', slug: 'developer', name: 'Developer', level: 100, desc: 'Super admin with unrestricted system, permission, and log access.' },
    { id: 'role-admin', slug: 'admin', name: 'Admin', level: 70, desc: 'Operational administrator with Developer-assigned permissions; can delegate own permissions to Staff.' },
    { id: 'role-staff', slug: 'staff', name: 'Staff', level: 40, desc: 'Support and verification operator restricted to Admin-delegated permissions.' },
    { id: 'role-member', slug: 'member', name: 'Member', level: 10, desc: 'Standard platform learner and subscriber.' },
  ];
  const insertRole = db.prepare(`INSERT OR IGNORE INTO roles (id, slug, name, hierarchy_level, description) VALUES (?, ?, ?, ?, ?)`);
  for (const r of roles) {
    insertRole.run(r.id, r.slug, r.name, r.level, r.desc);
  }

  const permissions = [
    { id: 'perm-users-read', code: 'users.read', module: 'Users', name: 'View Member Profiles', desc: 'Read member account profiles and trial status.' },
    { id: 'perm-kyc-review', code: 'kyc.review', module: 'KYC', name: 'Review KYC Submissions', desc: 'View short-lived signed KYC documents and approve or reject verification.' },
    { id: 'perm-privacy-deletion', code: 'privacy.deletion', module: 'Compliance', name: 'Handle Deletion Requests', desc: 'Review and execute member data deletion requests.' },
    { id: 'perm-staff-manage', code: 'staff.manage', module: 'Team', name: 'Manage Staff Accounts', desc: 'Create Staff accounts and delegate held permissions.' },
    { id: 'perm-location-manage', code: 'location.manage', module: 'Location', name: 'Manage Geo & Appeals', desc: 'Review VPN/location block appeals and configure allowed countries.' },
    { id: 'perm-legal-edit', code: 'legal.edit', module: 'Compliance', name: 'Edit Legal Documents', desc: 'Update Terms, Privacy Policy drafts, and version numbers.' },
    { id: 'perm-tiers-manage', code: 'tiers.manage', module: 'Membership', name: 'Manage Membership Tiers', desc: 'Edit tier fees in ZMW and feature flags.' },
    { id: 'perm-security-read', code: 'security.read', module: 'Security', name: 'View Security Logs', desc: 'Inspect attack logs, decoy hits, and anomaly alerts.' },
    { id: 'perm-security-manage', code: 'security.manage', module: 'Security', name: 'Manage Blocklist', desc: 'Add or remove IP, device, phone, and email blocks.' },
    { id: 'perm-audit-read', code: 'audit.read', module: 'Audit', name: 'View Audit & Activity Logs', desc: 'Inspect role/permission audit history and activity trails.' },
    { id: 'perm-errors-read', code: 'errors.read', module: 'Diagnostics', name: 'View Error Dashboard', desc: 'Inspect isolated module failures and stack traces.' },
    { id: 'perm-plans-manage', code: 'plans.manage', module: 'Membership', name: 'Manage Plans & Pricing', desc: 'Create, edit, price, and deactivate membership plans.' },
    { id: 'perm-payments-read', code: 'payments.read', module: 'Payments', name: 'View Payments & Subscriptions', desc: 'View payment ledger, member subscriptions, and failed/pending transactions.' },
    { id: 'perm-payments-manage', code: 'payments.manage', module: 'Payments', name: 'Manual Subscription Control', desc: 'Manually activate or extend member subscriptions with mandatory audit reason.' },
    { id: 'perm-refunds-manage', code: 'refunds.manage', module: 'Payments', name: 'Handle Refund Requests', desc: 'Approve, execute, or reject member refund requests.' },
    { id: 'perm-lessons-create', code: 'lessons.create', module: 'Lessons', name: 'Create Courses & Lessons', desc: 'Create draft courses, modules, lessons, and quizzes.' },
    { id: 'perm-lessons-edit', code: 'lessons.edit', module: 'Lessons', name: 'Edit Lessons & Quizzes', desc: 'Edit course content, reorder modules/lessons, and restore versions.' },
    { id: 'perm-lessons-publish', code: 'lessons.publish', module: 'Lessons', name: 'Publish & Schedule Courses', desc: 'Publish, schedule, or archive courses and toggle Free Preview access.' },
    { id: 'perm-lessons-delete', code: 'lessons.delete', module: 'Lessons', name: 'Soft Delete Lessons', desc: 'Soft delete courses, modules, or lessons.' },
    { id: 'perm-lessons-analytics', code: 'lessons.analytics', module: 'Lessons', name: 'View Lesson Analytics', desc: 'Inspect views, completion rates, quiz scores, and drop-off points.' },
    { id: 'perm-lessons-reports', code: 'lessons.reports', module: 'Lessons', name: 'Handle Content Reports', desc: 'Review and resolve member content error reports.' },
    { id: 'perm-signals-release', code: 'signals.release', module: 'Signals', name: 'Create & Release Signals', desc: 'Create draft/scheduled signals, post live updates, and broadcast chart alerts.' },
    { id: 'perm-chat-moderate', code: 'chat.moderate', module: 'Chat', name: 'Moderate Community Chat', desc: 'Review held/flagged messages and reports, remove messages, pin, mute, time out, kick or ban members, manage scam rules.' },
    { id: 'perm-chat-rooms', code: 'chat.rooms.manage', module: 'Chat', name: 'Manage Chat Rooms', desc: 'Create, rename, lock, archive or delete community chat rooms and set slow mode.' },
    { id: 'perm-chat-support', code: 'chat.support', module: 'Chat', name: 'Answer Support Chats', desc: 'Read and reply to private member support conversations.' },
    { id: 'perm-chat-live', code: 'chat.live_classes', module: 'Chat', name: 'Host Live Classes', desc: 'Schedule and host live classes (mentor/instructor), moderate Q&A, see attendance and attach recordings.' },
    { id: 'perm-chat-audit', code: 'chat.audit', module: 'Chat', name: 'View Chat Moderation Logs', desc: 'Read-only access to the chat moderation audit log.' },
    { id: 'perm-signals-audit', code: 'signals.audit', module: 'Signals', name: 'Audit Signals & Notifications', desc: 'Inspect full signals audit logs, delivery queues, and failed notification retries.' },
  ];
  const insertPerm = db.prepare(`INSERT OR IGNORE INTO permissions (id, code, module, name, description) VALUES (?, ?, ?, ?, ?)`);
  const insertDevPerm = db.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES ('role-developer', ?)`);
  for (const p of permissions) {
    insertPerm.run(p.id, p.code, p.module, p.name, p.desc);
    insertDevPerm.run(p.id);
  }

  db.prepare(`
    INSERT OR IGNORE INTO allowed_countries (country_code, country_name, min_lat, max_lat, min_lng, max_lng, is_enabled)
    VALUES ('ZM', 'Zambia', -18.08, -8.22, 21.99, 33.71, 1)
  `).run();

  const tiers = [
    {
      id: 'tier-free-trial',
      slug: 'free_trial',
      name: '30-Day Free Trial',
      description: 'One-time 30-day verified member trial locked to unique phone, email, and NRC.',
      fee: 0,
      flags: JSON.stringify({ trial_days: 30, lessons_preview: true, signals_delayed: true, community_read: true }),
    },
    {
      id: 'tier-standard',
      slug: 'standard',
      name: 'Standard Access',
      description: 'Core forex education modules and daily market briefings for Zambian traders.',
      fee: 350,
      flags: JSON.stringify({ lessons_full: true, signals_standard: true, community_write: true }),
    },
    {
      id: 'tier-premium',
      slug: 'premium',
      name: 'Premium Desk',
      description: 'Full institutional curriculum, real-time trade setups, and priority support.',
      fee: 850,
      flags: JSON.stringify({ lessons_full: true, signals_realtime: true, mentorship: true, priority_support: true }),
    },
  ];
  const insertTier = db.prepare(`
    INSERT OR IGNORE INTO membership_tiers (id, slug, name, description, monthly_fee_zmw, feature_flags)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const t of tiers) {
    insertTier.run(t.id, t.slug, t.name, t.description, t.fee, t.flags);
  }

  const legalDocs = [
    {
      id: 'legal-terms-v1',
      type: 'terms',
      version: '1.0-draft',
      title: 'Terms and Conditions (Draft for Legal Review)',
      warning:
        'RISK WARNING: Trading foreign exchange (forex) on margin carries a substantial risk of loss and may not be suitable for all investors. All lessons, market commentary, and trading signals provided on KwachaFX are strictly educational and do not constitute licensed financial or investment advice.',
      content:
        '1. Eligibility & Regional Scope\nKwachaFX is currently restricted to verified residents physically located in Zambia. Attempting to bypass regional checks using VPNs, proxies, Tor, or spoofed GPS coordinates violates these terms and results in automated session suspension.\n\n2. One-Account & Free Trial Policy\nEach individual is strictly limited to one account bound to a single verified Zambian phone number, Google email address, and National Registration Card (NRC) number. Each verified member receives a single 30-day free trial.\n\n3. Educational Nature of Platform\nNothing on this platform constitutes financial advice, portfolio management, or guaranteed trading returns.\n\n[DRAFT NOTICE: Pending formal review by Zambian legal counsel prior to commercial launch.]',
    },
    {
      id: 'legal-privacy-v1',
      type: 'privacy',
      version: '1.0-draft',
      title: 'Privacy Policy & KYC Data Notice (Draft for Legal Review)',
      warning:
        'RISK WARNING: Trading forex carries substantial risk of loss. Signals and educational materials are for educational purposes only and are not financial advice.',
      content:
        '1. Information We Collect\nTo verify identity and prevent duplicate free trials or fraud, we collect your full name, National Registration Card (NRC) number, front and back photos of your NRC, a live selfie, your phone number, Google email, IP address, device fingerprint, and device geolocation coordinates during login and periodic session checks.\n\n2. Storage, Access & Retention\nKYC images are stored in an encrypted, private storage bucket and are never publicly accessible. Only the platform Developer and explicitly authorized KYC Review Admins can view them using short-lived signed links. Records are retained for the duration of your active account plus 5 years for fraud-prevention compliance, unless an earlier verified deletion request is approved.\n\n3. Your Rights & Data Deletion\nYou may submit a formal data deletion request from your account panel at any time. Approved deletion requests purge stored KYC imagery and anonymize account records.\n\n[DRAFT NOTICE: Pending formal review under the Zambia Data Protection Act.]',
    },
  ];

  const insertLegal = db.prepare(`
    INSERT OR IGNORE INTO legal_documents (id, doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
    VALUES (?, ?, ?, ?, ?, ?, 1, 1)
  `);
  for (const d of legalDocs) {
    insertLegal.run(d.id, d.type, d.version, d.title, d.warning, d.content);
  }

  db.prepare(`
    INSERT OR IGNORE INTO app_settings (key, app_name, app_short_name, logo_url, favicon_url)
    VALUES ('branding', 'XVII™ | Trading hub💱 📊📈📉', 'XVII Trading Hub', '/logo-placeholder.svg', '/favicon.svg')
  `).run();

  db.prepare(`
    INSERT OR IGNORE INTO payment_settings (
      key, active_provider, aggregator_name, bank_card_enabled,
      grace_period_days, tax_rate_percent, platform_fee_zmw, reconcile_after_minutes
    ) VALUES ('default', 'mock', 'ZamPay Sandbox (Mock)', 0, 3, 0, 0, 3)
  `).run();

  const plans = [
    {
      id: 'plan-free-trial',
      slug: 'free_trial',
      name: 'Free Trial (30 Days)',
      description: 'One-time 30-day verified member trial locked to unique phone, Google email, and Zambian NRC.',
      price: 0,
      period: 'trial',
      flags: JSON.stringify({ trial_days: 30, lessons_preview: true, signals_delayed: true, community_read: true }),
      sort: 1,
    },
    {
      id: 'plan-standard',
      slug: 'standard',
      name: 'Standard',
      description: 'Core forex curriculum, daily Zambia market briefings, and standard signal updates.',
      price: 350,
      period: 'monthly',
      flags: JSON.stringify({ lessons_full: true, signals_standard: true, community_write: true, support_standard: true }),
      sort: 2,
    },
    {
      id: 'plan-premium',
      slug: 'premium',
      name: 'Premium',
      description: 'Complete institutional forex track, real-time trading signals, mentorship sessions, and priority support.',
      price: 850,
      period: 'monthly',
      flags: JSON.stringify({ lessons_full: true, signals_realtime: true, mentorship: true, priority_support: true }),
      sort: 3,
    },
  ];
  const insertPlan = db.prepare(`
    INSERT OR IGNORE INTO plans (id, slug, name, description, price, currency, billing_period, feature_flags, is_active, sort_order)
    VALUES (?, ?, ?, ?, ?, 'ZMW', ?, ?, 1, ?)
  `);
  for (const pl of plans) {
    insertPlan.run(pl.id, pl.slug, pl.name, pl.description, pl.price, pl.period, pl.flags, pl.sort);
  }

  db.prepare(`
    INSERT OR IGNORE INTO legal_documents (id, doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
    VALUES (
      'legal-refund-v1',
      'refund',
      '1.0-draft',
      'Refund and Cancellation Policy (Draft for Legal Review)',
      'RISK WARNING: Trading foreign exchange (forex) carries substantial risk of loss and is not suitable for every investor. All signals and lessons are strictly educational and not financial advice. Subscription fees pay for digital educational access only, not guaranteed trading returns.',
      ?,
      1,
      1
    )
  `).run(
    '1. Mobile Money Subscription Nature\nPaid memberships on XVII™ | Trading hub (Standard and Premium plans) are billed in Zambian Kwacha (ZMW) via Airtel Money or MTN Mobile Money on a non-auto-renewing basis. You will never be charged automatically without approving a payment prompt on your mobile phone.\n\n2. Cancellations & Early Renewal\nBecause mobile money payments do not auto-renew, cancelling simply stops future reminders while preserving your remaining paid days until expiry. Renewing early adds the new billing period onto your existing remaining time.\n\n3. Refund Eligibility\nDuplicate charges, technical double-debits, or verified failed activations within 48 hours of payment are eligible for a full ZMW refund to the originating mobile money number. Requests for partial refunds after significant curriculum or signal access may be declined following Admin or Developer review.\n\n4. How to Request a Refund\nMembers can submit a refund request directly from Payment History. Approved refunds are processed back through the payment provider and logged with an official audit trail.\n\n[DRAFT NOTICE: Marked as draft pending formal review under Zambian consumer protection law.]'
  );

  // Prompt 3: Editable Versioned Trading Disclaimer + Categories + Sample Forex Course (2 Modules, 4 Lessons, 1 Quiz)
  db.prepare(`
    INSERT OR IGNORE INTO legal_documents (id, doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
    VALUES (
      'legal-trading-disclaimer-v1',
      'trading_disclaimer',
      '1.0-draft',
      'Educational Trading Risk Notice (Draft for Legal Review)',
      'RISK WARNING: Trading forex carries a high risk of loss. Content is strictly educational and is not financial advice.',
      ?,
      1,
      1
    )
  `).run(
    'All trading lessons, chart walkthroughs, position sizing examples, and quiz scenarios inside XVII™ | Trading hub are strictly educational and do not constitute licensed financial or investment advice.\n\nLeveraged foreign exchange trading carries substantial risk of loss and may not suit all traders. Never risk funds you cannot afford to lose.'
  );

  const categories = [
    { id: 'cat-forex-trading', slug: 'forex-trading', name: 'Forex Trading', desc: 'Currency pairs, liquidity sessions, and structured price action.', sort: 1 },
    { id: 'cat-risk-management', slug: 'risk-management', name: 'Risk Management', desc: 'Position sizing, drawdown control, and capital preservation.', sort: 2 },
    { id: 'cat-trading-psychology', slug: 'trading-psychology', name: 'Trading Psychology', desc: 'Discipline, journaling, and handling losing streaks.', sort: 3 },
    { id: 'cat-crypto', slug: 'crypto', name: 'Crypto', desc: 'Digital asset market mechanics and volatility management.', sort: 4 },
    { id: 'cat-other', slug: 'other', name: 'Other', desc: 'Platform guides, macroeconomic briefings, and special topics.', sort: 5 },
  ];
  const insertCat = db.prepare(`INSERT OR IGNORE INTO lesson_categories (id, slug, name, description, sort_order) VALUES (?, ?, ?, ?, ?)`);
  for (const c of categories) {
    insertCat.run(c.id, c.slug, c.name, c.desc, c.sort);
  }

  db.prepare(`
    INSERT OR IGNORE INTO courses (
      id, category_id, slug, title, description, cover_image_url, level, estimated_duration_minutes,
      language, tags, status, published_at, allowed_plan_slugs, is_trading_related, sort_order
    ) VALUES (
      'course-zambia-forex-foundations',
      'cat-forex-trading',
      'zambia-forex-foundations',
      'Zambia Forex Foundations: Currency Pairs & Risk Discipline',
      'A practical starting track built for Zambian traders covering currency quoting, pip value math, ZMW account risk sizing, and execution rules.',
      '',
      'Beginner',
      45,
      'English',
      '["forex","risk-management","zambia","beginner"]',
      'published',
      datetime('now'),
      '["free_trial","standard","premium"]',
      1,
      1
    )
  `).run();

  const modCount = db.prepare(`SELECT COUNT(*) as cnt FROM course_modules WHERE course_id = 'course-zambia-forex-foundations'`).get() as { cnt: number };
  if (modCount.cnt === 0) {
    db.prepare(`
      INSERT INTO course_modules (id, course_id, title, description, sort_order)
      VALUES
        ('mod-forex-1', 'course-zambia-forex-foundations', 'Module 1: Market Structure & Pairs', 'Core forex mechanics and how USD, EUR, GBP, and ZAR/ZMW flows work.', 1),
        ('mod-forex-2', 'course-zambia-forex-foundations', 'Module 2: Risk Management & Assessment', 'Capital protection, stop-loss placement, and your readiness quiz.', 2)
    `).run();

    const l1Blocks = JSON.stringify([
      {
        id: 'b-l1-text',
        type: 'rich_text',
        title: 'Base vs Quote Currency',
        body: 'Every forex quote compares two currencies: e.g., EUR/USD = 1.0850 means 1 Euro buys 1.0850 US Dollars.\n\nIn Lusaka (CAT / UTC+2), London opens at 10:00 CAT and New York overlaps between 14:00 and 18:00 CAT — typically offering the tightest spreads and cleanest liquidity.',
      },
      {
        id: 'b-l1-link',
        type: 'external_link',
        title: 'Bank of Zambia Daily Exchange Reference',
        url: 'https://www.boz.zm',
        description: 'Inspect official macro and ZMW reference rates alongside global USD pairs.',
      },
    ]);

    const l2Blocks = JSON.stringify([
      {
        id: 'b-l2-text',
        type: 'rich_text',
        title: 'Why Pip Value Matters for ZMW Traders',
        body: 'Never choose a lot size by guesswork. On a standard USD-quoted pair, 0.01 micro lot moves roughly $0.10 per pip.\n\nAlways convert your risk budget into ZMW using the day’s USD/ZMW rate so your maximum loss stays consistent across pairs.',
      },
    ]);

    const l3Blocks = JSON.stringify([
      {
        id: 'b-l3-text',
        type: 'rich_text',
        title: 'Never Trade Without an Invalidation Level',
        body: 'Place your stop-loss strictly where your trade idea is objectively invalidated — never based on fear or margin pain.\n\nFormula: Position Size = (Account Risk in USD) / (Stop Distance in Pips × Pip Value).',
      },
    ]);

    const l4Blocks = JSON.stringify([
      {
        id: 'b-l4-text',
        type: 'rich_text',
        title: 'Foundations Checkpoint Quiz',
        body: 'Complete the 3-question checkpoint below with at least 70% to verify your understanding and unlock your Zambia Forex Foundations certificate.',
      },
      {
        id: 'b-l4-quiz',
        type: 'quiz',
        quizId: 'quiz-forex-foundations',
        title: 'Zambia Forex Foundations Quiz',
      },
    ]);

    db.prepare(`
      INSERT INTO lessons (id, course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
      VALUES
        ('lesson-fx-1', 'course-zambia-forex-foundations', 'mod-forex-1', 'what-is-forex', 'What Is Forex & How Currency Pairs Move', 'Free preview lesson introducing base vs quote currencies and Lusaka session hours.', 10, ?, 1, 1, 'published', 1),
        ('lesson-fx-2', 'course-zambia-forex-foundations', 'mod-forex-1', 'pips-lots-zmw-sizing', 'Pips, Lots & Account Sizing for ZMW Accounts', 'Calculate pip risk accurately before entering any position.', 12, ?, 0, 1, 'published', 2),
        ('lesson-fx-3', 'course-zambia-forex-foundations', 'mod-forex-2', 'stop-loss-one-percent-rule', 'Stop-Loss Placement & The 1% Rule', 'Protect your trading capital from drawdown spikes.', 12, ?, 0, 1, 'published', 1),
        ('lesson-fx-4', 'course-zambia-forex-foundations', 'mod-forex-2', 'foundations-checkpoint-quiz', 'Module Quiz: Risk & Pairs Checkpoint', 'Verify your understanding of pips, sessions, and risk sizing.', 11, ?, 0, 1, 'published', 2)
    `).run(l1Blocks, l2Blocks, l3Blocks, l4Blocks);

    // Seed initial version 1 snapshots
    db.prepare(`
      INSERT INTO lesson_versions (id, lesson_id, version_number, title, summary, blocks, is_free_preview, is_trading_related, change_note)
      VALUES
        ('lv-fx-1', 'lesson-fx-1', 1, 'What Is Forex & How Currency Pairs Move', 'Free preview lesson introducing base vs quote currencies and Lusaka session hours.', ?, 1, 1, 'Initial seeded version'),
        ('lv-fx-2', 'lesson-fx-2', 1, 'Pips, Lots & Account Sizing for ZMW Accounts', 'Calculate pip risk accurately before entering any position.', ?, 0, 1, 'Initial seeded version'),
        ('lv-fx-3', 'lesson-fx-3', 1, 'Stop-Loss Placement & The 1% Rule', 'Protect your trading capital from drawdown spikes.', ?, 0, 1, 'Initial seeded version'),
        ('lv-fx-4', 'lesson-fx-4', 1, 'Module Quiz: Risk & Pairs Checkpoint', 'Verify your understanding of pips, sessions, and risk sizing.', ?, 0, 1, 'Initial seeded version')
    `).run(l1Blocks, l2Blocks, l3Blocks, l4Blocks);

    db.prepare(`
      INSERT INTO quizzes (id, lesson_id, title, pass_mark_percent, max_attempts)
      VALUES ('quiz-forex-foundations', 'lesson-fx-4', 'Zambia Forex Foundations Quiz', 70, 5)
    `).run();

    db.prepare(`
      INSERT INTO quiz_questions (id, quiz_id, question_type, prompt, options, correct_answers, explanation, sort_order)
      VALUES
        ('qq-1', 'quiz-forex-foundations', 'multiple_choice', 'In Lusaka (CAT / UTC+2), when does the high-liquidity London–New York session overlap typically occur?', '["03:00 – 06:00 CAT", "14:00 – 18:00 CAT", "21:00 – 23:59 CAT"]', '["14:00 – 18:00 CAT"]', 'London (10:00–18:00 CAT) overlaps New York (14:00–22:00 CAT) during 14:00–18:00 CAT.', 1),
        ('qq-2', 'quiz-forex-foundations', 'true_false', 'True or False: Widening your stop-loss mid-trade without reducing position size keeps your risk unchanged.', '["True", "False"]', '["False"]', 'Widening a stop without shrinking lot size increases the dollar/ZMW loss if stopped out.', 2),
        ('qq-3', 'quiz-forex-foundations', 'multiple_answer', 'Which factors determine your proper lot size before entering a trade? (Select all that apply)', '["Account balance & max % risk", "Stop-loss distance in pips", "What your friend bought yesterday", "Pip value of the pair"]', '["Account balance & max % risk", "Stop-loss distance in pips", "Pip value of the pair"]', 'Position size depends strictly on risk budget, stop distance, and pip value.', 3)
    `).run();
  }

  // Prompt 4: Signals & Notifications Seed Data
  db.prepare(`
    INSERT OR IGNORE INTO legal_documents (id, doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
    VALUES (
      'legal-signals-disclaimer-v1',
      'signals_disclaimer',
      '1.0-draft',
      'Trade Signals Risk Disclaimer & Disclosure (Draft for Legal Review)',
      'RISK WARNING: Trading forex carries a high risk of loss. Signals are educational and are not personalised financial advice. Past results do not guarantee future results.',
      ?,
      1,
      1
    )
  `).run(
    'By viewing trade setups, entry zones, stop-loss levels, take-profit targets, or suggested lot size bands on XVII™ | Trading hub, you acknowledge and agree that:\n\n1. Trading foreign exchange (forex) and CFDs on margin carries a high risk of loss and may not be suitable for all investors.\n2. All trade signals, market briefs, and suggested lot sizes are strictly educational market commentary and do NOT constitute personalised financial, tax, or investment advice.\n3. Past performance results, win rates, pip totals, or risk-to-reward multiples do NOT guarantee future results.\n4. You remain solely responsible for verifying execution prices, spread conditions, and position sizing on your own brokerage account.\n\n[DRAFT NOTICE: Pending formal review by Zambian legal counsel prior to commercial launch.]'
  );

  db.prepare(`
    INSERT OR IGNORE INTO signals_settings (
      key, trial_delay_minutes, trial_weekly_limit, trial_hide_lot_sizes, cancel_window_seconds, sms_fallback_enabled, test_mode_developer_only
    ) VALUES ('default', 15, 3, 1, 10, 0, 0)
  `).run();

  const channels = [
    { code: 'web_push', name: 'PWA Web Push (VAPID)', enabled: 1, implemented: 1, warn: 'Free standard browser & home-screen PWA push notifications.' },
    { code: 'firebase_fcm', name: 'Native Mobile Push (Firebase FCM)', enabled: 0, implemented: 0, warn: 'Reserved adapter for native iOS/Android builds.' },
    { code: 'sms_fallback', name: 'SMS Critical Alert Fallback', enabled: 0, implemented: 0, warn: 'OFF by default — incurs per-SMS carrier charges in Zambia.' },
    { code: 'telegram', name: 'Telegram Channel Forwarder', enabled: 0, implemented: 0, warn: 'Reserved webhook adapter for Telegram bot/channel forwarding.' },
    { code: 'whatsapp', name: 'WhatsApp Business Alert Adapter', enabled: 0, implemented: 0, warn: 'Reserved adapter for WhatsApp Business notifications.' },
  ];
  const insertChan = db.prepare(`
    INSERT OR IGNORE INTO notification_channels (code, name, is_enabled, is_implemented, cost_warning)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const ch of channels) {
    insertChan.run(ch.code, ch.name, ch.enabled, ch.implemented, ch.warn);
  }

  const pairs = [
    { id: 'pair-eurusd', symbol: 'EUR/USD', cat: 'forex', decimals: 4, sort: 1 },
    { id: 'pair-gbpusd', symbol: 'GBP/USD', cat: 'forex', decimals: 4, sort: 2 },
    { id: 'pair-usdjpy', symbol: 'USD/JPY', cat: 'forex', decimals: 2, sort: 3 },
    { id: 'pair-xauusd', symbol: 'XAU/USD', cat: 'metals', decimals: 1, sort: 4 },
    { id: 'pair-usdzar', symbol: 'USD/ZAR', cat: 'forex', decimals: 4, sort: 5 },
    { id: 'pair-nas100', symbol: 'NAS100', cat: 'indices', decimals: 1, sort: 6 },
  ];
  const insertPair = db.prepare(`
    INSERT OR IGNORE INTO signal_pairs (id, symbol, category, pip_decimal_places, sort_order)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const p of pairs) {
    insertPair.run(p.id, p.symbol, p.cat, p.decimals, p.sort);
  }

  const templates = [
    {
      id: 'tpl-london-eurusd',
      name: 'London Open EUR/USD Momentum',
      pair: 'EUR/USD',
      dir: 'BUY',
      order: 'market',
      tf: 'M15',
      risk: 1.0,
      notes: 'London session liquidity sweep followed by clean H1 structure shift.',
      lots: JSON.stringify({ 100: 0.01, 500: 0.05, 1000: 0.1, 5000: 0.5 }),
    },
    {
      id: 'tpl-ny-gold',
      name: 'NY Overlap Gold Rejection',
      pair: 'XAU/USD',
      dir: 'SELL',
      order: 'limit',
      tf: 'H1',
      risk: 1.0,
      notes: 'Rejection from previous day high supply zone ahead of NY open.',
      lots: JSON.stringify({ 100: 0.01, 500: 0.02, 1000: 0.05, 5000: 0.25 }),
    },
  ];
  const insertTpl = db.prepare(`
    INSERT OR IGNORE INTO signal_templates (id, name, pair, direction, order_type, timeframe, risk_percent, analysis_notes, lot_bands)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const t of templates) {
    insertTpl.run(t.id, t.name, t.pair, t.dir, t.order, t.tf, t.risk, t.notes, t.lots);
  }

  const sigCount = db.prepare(`SELECT COUNT(*) as cnt FROM signals`).get() as { cnt: number };
  if (sigCount.cnt === 0) {
    const now = Date.now();
    const min25Ago = new Date(now - 25 * 60_000).toISOString();
    const hrs36Ago = new Date(now - 36 * 3600_000).toISOString();
    const days2Ago = new Date(now - 48 * 3600_000).toISOString();
    const hrs90Ago = new Date(now - 90 * 3600_000).toISOString();
    const days4Ago = new Date(now - 96 * 3600_000).toISOString();
    const expires4h = new Date(now + 4 * 3600_000).toISOString();

    db.prepare(`
      INSERT INTO signals (
        id, pair, direction, order_type, entry_price, entry_zone, stop_loss, tp1, tp2, tp3,
        risk_percent, timeframe, analysis_notes, expiry_at, target_plans, status, released_at, fanout_dispatched, release_idempotency_key
      ) VALUES (
        'sig-seed-1', 'EUR/USD', 'BUY', 'market', '1.0845', '1.0840 - 1.0850', '1.0815', '1.0875', '1.0905', '1.0940',
        1.0, 'H1', 'London liquidity sweep below 1.0835 reclaimed with bullish displacement on M15.', ?, '["free_trial","standard","premium"]', 'active', ?, 1, 'seed-sig-eurusd-active'
      )
    `).run(expires4h, min25Ago);

    db.prepare(`
      INSERT INTO signal_lot_size_bands (id, signal_id, account_size_usd, suggested_lots)
      VALUES
        ('band-s1-100', 'sig-seed-1', 100, 0.02),
        ('band-s1-500', 'sig-seed-1', 500, 0.08),
        ('band-s1-1000', 'sig-seed-1', 1000, 0.16),
        ('band-s1-5000', 'sig-seed-1', 5000, 0.80)
    `).run();

    db.prepare(`
      INSERT INTO signal_updates (id, signal_id, update_type, message, new_stop_loss)
      VALUES (
        'sig-upd-seed-1', 'sig-seed-1', 'breakeven',
        'TP1 approaching cleanly (+22 pips). Move Stop Loss to breakeven at 1.0845 to lock in a risk-free position.',
        '1.0845'
      )
    `).run();

    db.prepare(`
      INSERT INTO signals (
        id, pair, direction, order_type, entry_price, entry_zone, stop_loss, tp1, tp2,
        risk_percent, timeframe, analysis_notes, target_plans, status, released_at, fanout_dispatched,
        outcome_pips, outcome_r_multiple, outcome_result, closed_at, release_idempotency_key
      ) VALUES (
        'sig-seed-2', 'XAU/USD', 'SELL', 'limit', '2642.5', '2641.0 - 2644.0', '2650.5', '2632.0', '2622.0',
        1.0, 'H1', 'Bearish order block reaction at NY session open.', '["standard","premium"]', 'tp_hit', ?, 1,
        185.0, 2.31, 'win', ?, 'seed-sig-xauusd-win'
      )
    `).run(days2Ago, hrs36Ago);

    db.prepare(`
      INSERT INTO signal_lot_size_bands (id, signal_id, account_size_usd, suggested_lots)
      VALUES
        ('band-s2-100', 'sig-seed-2', 100, 0.01),
        ('band-s2-500', 'sig-seed-2', 500, 0.03),
        ('band-s2-1000', 'sig-seed-2', 1000, 0.06),
        ('band-s2-5000', 'sig-seed-2', 5000, 0.30)
    `).run();

    db.prepare(`
      INSERT INTO signals (
        id, pair, direction, order_type, entry_price, entry_zone, stop_loss, tp1, tp2,
        risk_percent, timeframe, analysis_notes, target_plans, status, released_at, fanout_dispatched,
        outcome_pips, outcome_r_multiple, outcome_result, closed_at, release_idempotency_key
      ) VALUES (
        'sig-seed-3', 'GBP/USD', 'BUY', 'market', '1.2710', '1.2705 - 1.2715', '1.2680', '1.2750', '1.2790',
        1.0, 'M30', 'Pre-CPI breakout invalidated on dollar surge.', '["free_trial","standard","premium"]', 'sl_hit', ?, 1,
        -30.0, -1.0, 'loss', ?, 'seed-sig-gbpusd-loss'
      )
    `).run(days4Ago, hrs90Ago);

    db.prepare(`
      INSERT INTO signal_lot_size_bands (id, signal_id, account_size_usd, suggested_lots)
      VALUES
        ('band-s3-100', 'sig-seed-3', 100, 0.02),
        ('band-s3-500', 'sig-seed-3', 500, 0.08),
        ('band-s3-1000', 'sig-seed-3', 1000, 0.16),
        ('band-s3-5000', 'sig-seed-3', 5000, 0.80)
    `).run();

    const alertSched = new Date(now + 45 * 60_000).toISOString();
    db.prepare(`
      INSERT INTO chart_alerts (id, message, pair, scheduled_for, timezone, fire_mode, target_plans, status, fired_at)
      VALUES (
        'alert-seed-1',
        'Get on the charts! London–New York liquidity setup forming cleanly — wait for M15 confirmation candle.',
        'EUR/USD',
        ?,
        'Africa/Lusaka',
        'now',
        '["free_trial","standard","premium"]',
        'active',
        ?
      )
    `).run(alertSched, min25Ago);
  }
}

export function uid(): string {
  return crypto.randomUUID();
}


// ---------------------------------------------------------------------------
// Chat, support & live classes tables (DO SQLite on the Worker, node:sqlite in dev)
// ---------------------------------------------------------------------------
function initChatTables(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_settings (
      key TEXT PRIMARY KEY DEFAULT 'default',
      dm_enabled INTEGER NOT NULL DEFAULT 1,
      ai_study_bot_enabled INTEGER NOT NULL DEFAULT 0,
      edit_delete_window_minutes INTEGER NOT NULL DEFAULT 15,
      new_member_restriction_days INTEGER NOT NULL DEFAULT 3,
      chat_retention_days INTEGER NOT NULL DEFAULT 365,
      deleted_evidence_retention_days INTEGER NOT NULL DEFAULT 90,
      rate_limit_messages_per_minute INTEGER NOT NULL DEFAULT 12,
      max_attachment_mb INTEGER NOT NULL DEFAULT 5,
      test_mode_developer_only INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS chat_rooms (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      room_type TEXT NOT NULL DEFAULT 'general' CHECK (room_type IN ('lesson', 'general', 'premium', 'announcements', 'staff', 'signal_discussion')),
      course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
      lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
      allowed_plan_slugs TEXT NOT NULL DEFAULT '["free_trial","standard","premium"]',
      members_can_post INTEGER NOT NULL DEFAULT 1,
      slow_mode_seconds INTEGER NOT NULL DEFAULT 0,
      is_locked INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      ai_study_bot_enabled INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      deleted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS chat_room_members (
      room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      last_read_at TEXT,
      is_room_muted INTEGER NOT NULL DEFAULT 0,
      is_muted INTEGER NOT NULL DEFAULT 0,
      muted_until TEXT,
      removed_at TEXT,
      joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (room_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      client_message_id TEXT UNIQUE,
      parent_message_id TEXT,
      reply_to_message_id TEXT,
      message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type IN ('text', 'image', 'signal_card', 'lesson_card', 'system')),
      body TEXT NOT NULL DEFAULT '',
      rich_payload TEXT NOT NULL DEFAULT '{}',
      mentions TEXT NOT NULL DEFAULT '[]',
      moderation_status TEXT NOT NULL DEFAULT 'visible' CHECK (moderation_status IN ('visible', 'held', 'flagged', 'deleted_by_author', 'deleted_by_moderator')),
      moderator_reason TEXT,
      moderated_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      moderated_at TEXT,
      retained_original_body TEXT,
      retained_until TEXT,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      pinned_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      pinned_at TEXT,
      thread_reply_count INTEGER NOT NULL DEFAULT 0,
      edited_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS chat_reactions (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE (message_id, user_id, emoji)
    );
    CREATE TABLE IF NOT EXISTS chat_attachments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      message_id TEXT REFERENCES chat_messages(id) ON DELETE SET NULL,
      room_id TEXT REFERENCES chat_rooms(id) ON DELETE SET NULL,
      storage_bucket TEXT NOT NULL DEFAULT 'chat-attachments-private',
      storage_path TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      scan_status TEXT NOT NULL DEFAULT 'clean' CHECK (scan_status IN ('pending', 'clean', 'blocked')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS chat_reports (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      room_id TEXT NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
      reported_by TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      reason_category TEXT NOT NULL DEFAULT 'other',
      details TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
      resolution_notes TEXT,
      handled_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      handled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS chat_bans (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      room_id TEXT REFERENCES chat_rooms(id) ON DELETE CASCADE,
      ban_type TEXT NOT NULL CHECK (ban_type IN ('timeout', 'kick', 'ban')),
      reason TEXT NOT NULL,
      expires_at TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      issued_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      revoked_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS chat_moderation_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      target_user_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      room_id TEXT,
      message_id TEXT,
      action TEXT NOT NULL,
      reason TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS chat_scam_rules (
      id TEXT PRIMARY KEY,
      rule_type TEXT NOT NULL DEFAULT 'keyword' CHECK (rule_type IN ('keyword', 'regex', 'profanity')),
      pattern TEXT NOT NULL,
      action TEXT NOT NULL DEFAULT 'hold' CHECK (action IN ('hold', 'flag', 'block')),
      severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS chat_rules_acceptances (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES user_accounts(id) ON DELETE CASCADE,
      rules_version TEXT NOT NULL,
      ip_address TEXT,
      accepted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_conversations (
      id TEXT PRIMARY KEY,
      member_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      subject TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved')),
      assigned_staff_id TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      last_message_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES support_conversations(id) ON DELETE CASCADE,
      sender_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      client_message_id TEXT UNIQUE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS direct_messages (
      id TEXT PRIMARY KEY,
      sender_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      recipient_user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      client_message_id TEXT UNIQUE,
      body TEXT NOT NULL,
      moderation_status TEXT NOT NULL DEFAULT 'visible',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS live_class_attendance (
      live_class_id TEXT NOT NULL REFERENCES scheduled_live_classes(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (live_class_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS live_class_questions (
      id TEXT PRIMARY KEY,
      live_class_id TEXT NOT NULL REFERENCES scheduled_live_classes(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      question_text TEXT NOT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_answered INTEGER NOT NULL DEFAULT 0,
      answered_by TEXT REFERENCES user_accounts(id) ON DELETE SET NULL,
      answered_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS live_class_question_upvotes (
      question_id TEXT NOT NULL REFERENCES live_class_questions(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
      PRIMARY KEY (question_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_room ON chat_messages(room_id, parent_message_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_status ON chat_messages(moderation_status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_bans_user ON chat_bans(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_chat_modlogs_target ON chat_moderation_logs(target_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_support_conv_member ON support_conversations(member_user_id, last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(sender_user_id, recipient_user_id, created_at);
`);

  const uaCols = db.prepare('PRAGMA table_info(user_accounts)').all() as Array<{ name: string }>;
  if (!uaCols.some((c) => c.name === 'chat_display_name')) {
    db.exec('ALTER TABLE user_accounts ADD COLUMN chat_display_name TEXT;');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_ua_chat_display_name ON user_accounts(chat_display_name) WHERE chat_display_name IS NOT NULL;');

  const liveCols = (db.prepare('PRAGMA table_info(scheduled_live_classes)').all() as Array<{ name: string }>).map((c) => c.name);
  const liveAdds: Array<[string, string]> = [
    ['room_id', 'TEXT'],
    ['timezone', "TEXT NOT NULL DEFAULT 'Africa/Lusaka'"],
    ['stream_provider', "TEXT NOT NULL DEFAULT 'jitsi'"],
    ['external_stream_url', "TEXT NOT NULL DEFAULT ''"],
    ['jitsi_room', 'TEXT'],
    ['qa_mode', 'INTEGER NOT NULL DEFAULT 1'],
    ['slow_mode_seconds', 'INTEGER NOT NULL DEFAULT 0'],
    ['mute_all', 'INTEGER NOT NULL DEFAULT 0'],
    ['room_locked', 'INTEGER NOT NULL DEFAULT 0'],
    ['ended_at', 'TEXT'],
    ['replay_lesson_id', 'TEXT'],
    ['replay_url', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, type] of liveAdds) {
    if (!liveCols.includes(col)) db.exec('ALTER TABLE scheduled_live_classes ADD COLUMN ' + col + ' ' + type + ';');
  }

  const lcaCols = (db.prepare('PRAGMA table_info(live_class_attendance)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!lcaCols.includes('is_muted')) db.exec('ALTER TABLE live_class_attendance ADD COLUMN is_muted INTEGER NOT NULL DEFAULT 0;');
  if (!lcaCols.includes('removed_at')) db.exec('ALTER TABLE live_class_attendance ADD COLUMN removed_at TEXT;');
  const cmCols = (db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!cmCols.includes('parent_message_id')) db.exec('ALTER TABLE chat_messages ADD COLUMN parent_message_id TEXT;');

  db.prepare("INSERT OR IGNORE INTO chat_settings (key) VALUES ('default')").run();
  // Owner decision 2026-12-14: member-to-member DMs ON. Applied once (never overrides a later developer change).
  db.exec("CREATE TABLE IF NOT EXISTS chat_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
  if (!db.prepare("SELECT id FROM chat_migrations WHERE id = 'dm_on_default'").get()) {
    db.exec("UPDATE chat_settings SET dm_enabled = 1 WHERE key = 'default'");
    db.prepare("INSERT INTO chat_migrations (id) VALUES ('dm_on_default')").run();
  }
  const rooms = [
    ['room-announcements', 'announcements', 'Announcements', 'Official updates from the XVII team.', 'announcements', '["free_trial","standard","premium"]', 0],
    ['room-general', 'general', 'General Lounge', 'Introduce yourself and talk trading with the community.', 'general', '["free_trial","standard","premium"]', 1],
    ['room-signals', 'signal-discussion', 'Signal Discussion', 'Discuss released signals and trade management.', 'signal_discussion', '["standard","premium"]', 1],
    ['room-premium', 'premium-desk', 'Premium Desk', 'Premium members and mentors.', 'premium', '["premium"]', 1],
    ['room-staff', 'staff-room', 'Staff Room', 'Private room for developers, admins and staff.', 'staff', '[]', 1],
  ] as const;
  const insRoom = db.prepare(
    'INSERT OR IGNORE INTO chat_rooms (id, slug, name, description, room_type, allowed_plan_slugs, members_can_post) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  for (const r of rooms) insRoom.run(r[0], r[1], r[2], r[3], r[4], r[5], r[6]);
}
