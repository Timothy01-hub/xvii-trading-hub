-- ============================================================================
-- KwachaFX Foundation Layer — Initial Seed Data
-- ============================================================================

INSERT INTO public.roles (slug, name, hierarchy_level, description) VALUES
  ('developer', 'Developer', 100, 'Super admin with unrestricted system, permission, and log access.'),
  ('admin', 'Admin', 70, 'Operational administrator with Developer-assigned permissions; can delegate own permissions to Staff.'),
  ('staff', 'Staff', 40, 'Support and verification operator restricted to Admin-delegated permissions.'),
  ('member', 'Member', 10, 'Standard platform learner and subscriber.')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.permissions (code, module, name, description) VALUES
  ('users.read', 'Users', 'View Member Profiles', 'Read member account profiles and trial status.'),
  ('kyc.review', 'KYC', 'Review KYC Submissions', 'View short-lived signed KYC documents and approve or reject verification.'),
  ('privacy.deletion', 'Compliance', 'Handle Deletion Requests', 'Review and execute member data deletion requests.'),
  ('staff.manage', 'Team', 'Manage Staff Accounts', 'Create Staff accounts and delegate held permissions.'),
  ('location.manage', 'Location', 'Manage Geo & Appeals', 'Review VPN/location block appeals and configure allowed countries.'),
  ('legal.edit', 'Compliance', 'Edit Legal Documents', 'Update Terms, Privacy Policy drafts, and version numbers.'),
  ('tiers.manage', 'Membership', 'Manage Membership Tiers', 'Edit tier fees in ZMW and feature flags.'),
  ('security.read', 'Security', 'View Security Logs', 'Inspect attack logs, decoy hits, and anomaly alerts.'),
  ('security.manage', 'Security', 'Manage Blocklist', 'Add or remove IP, device, phone, and email blocks.'),
  ('audit.read', 'Audit', 'View Audit & Activity Logs', 'Inspect role/permission audit history and activity trails.'),
  ('errors.read', 'Diagnostics', 'View Error Dashboard', 'Inspect isolated module failures and stack traces.')
ON CONFLICT (code) DO NOTHING;

-- Default Member permissions: none of the privileged admin permissions.
-- Default Staff baseline: none until delegated by an Admin.
-- Default Admin baseline: Developer grants explicit overrides per Admin; optional minimal baseline below:
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.slug = 'developer'
ON CONFLICT DO NOTHING;

-- Allowed Countries (Zambia only at launch; editable without rebuild)
INSERT INTO public.allowed_countries (country_code, country_name, min_lat, max_lat, min_lng, max_lng, is_enabled)
VALUES ('ZM', 'Zambia', -18.08, -8.22, 21.99, 33.71, true)
ON CONFLICT (country_code) DO NOTHING;

-- Membership Tiers (future-ready for lessons, signals, payments)
INSERT INTO public.membership_tiers (slug, name, description, monthly_fee_zmw, feature_flags) VALUES
  (
    'free_trial',
    '30-Day Free Trial',
    'One-time 30-day verified member trial locked to unique phone, email, and NRC.',
    0.00,
    '{"trial_days": 30, "lessons_preview": true, "signals_delayed": true, "community_read": true}'::jsonb
  ),
  (
    'standard',
    'Standard Access',
    'Core forex education modules and daily market briefings for Zambian traders.',
    350.00,
    '{"lessons_full": true, "signals_standard": true, "community_write": true}'::jsonb
  ),
  (
    'premium',
    'Premium Desk',
    'Full institutional curriculum, real-time trade setups, and priority support.',
    850.00,
    '{"lessons_full": true, "signals_realtime": true, "mentorship": true, "priority_support": true}'::jsonb
  )
ON CONFLICT (slug) DO NOTHING;

-- Legal Documents (marked as Drafts for Legal Review, with explicit Forex Risk Warning)
INSERT INTO public.legal_documents (doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
VALUES
  (
    'terms',
    '1.0-draft',
    'Terms and Conditions (Draft for Legal Review)',
    'RISK WARNING: Trading foreign exchange (forex) on margin carries a substantial risk of loss and may not be suitable for all investors. All lessons, market commentary, and trading signals provided on KwachaFX are strictly educational and do not constitute licensed financial or investment advice.',
    E'1. Eligibility & Regional Scope\nKwachaFX is currently restricted to verified residents physically located in Zambia. Attempting to bypass regional checks using VPNs, proxies, Tor, or spoofed GPS coordinates violates these terms and results in automated session suspension.\n\n2. One-Account & Free Trial Policy\nEach individual is strictly limited to one account bound to a single verified Zambian phone number, Google email address, and National Registration Card (NRC) number. Each verified member receives a single 30-day free trial.\n\n3. Educational Nature of Platform\nNothing on this platform constitutes financial advice, portfolio management, or guaranteed trading returns.\n\n[DRAFT NOTICE: Pending formal review by Zambian legal counsel prior to commercial launch.]',
    true,
    true
  ),
  (
    'privacy',
    '1.0-draft',
    'Privacy Policy & KYC Data Notice (Draft for Legal Review)',
    'RISK WARNING: Trading forex carries substantial risk of loss. Signals and educational materials are for educational purposes only and are not financial advice.',
    E'1. Information We Collect\nTo verify identity and prevent duplicate free trials or fraud, we collect your full name, National Registration Card (NRC) number, front and back photos of your NRC, a live selfie, your phone number, Google email, IP address, device fingerprint, and device geolocation coordinates during login and periodic session checks.\n\n2. Storage, Access & Retention\nKYC images are stored in an encrypted, private storage bucket and are never publicly accessible. Only the platform Developer and explicitly authorized KYC Review Admins can view them using short-lived signed links. Records are retained for the duration of your active account plus 5 years for fraud-prevention compliance, unless an earlier verified deletion request is approved.\n\n3. Your Rights & Data Deletion\nYou may submit a formal data deletion request from your account panel at any time. Approved deletion requests purge stored KYC imagery and anonymize account records.\n\n[DRAFT NOTICE: Pending formal review under the Zambia Data Protection Act.]',
    true,
    true
  )
ON CONFLICT (doc_type, version) DO NOTHING;

-- Prompt 2 Permissions & Plans Seed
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

-- Prompt 3 Permissions, Trading Disclaimer & Sample Forex Course Seed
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

INSERT INTO public.legal_documents (doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
VALUES (
  'trading_disclaimer',
  '1.0-draft',
  'Educational Trading Risk Notice (Draft for Legal Review)',
  'RISK WARNING: Trading forex carries a high risk of loss. Content is strictly educational and is not financial advice.',
  E'All trading lessons, chart examples, position sizing worksheets, and quiz scenarios inside XVII™ | Trading hub are strictly educational.\n\nLeveraged foreign exchange trading carries substantial financial risk and you can lose more than your initial margin deposit. Past examples never guarantee future outcomes. Always verify your own risk tolerance or consult a licensed financial advisor in Zambia before committing live capital.',
  true,
  true
) ON CONFLICT (doc_type, version) DO NOTHING;

INSERT INTO public.lesson_categories (slug, name, description, sort_order) VALUES
  ('forex-trading', 'Forex Trading', 'Currency pairs, liquidity sessions, and structured price action.', 1),
  ('risk-management', 'Risk Management', 'Position sizing, drawdown control, and capital preservation.', 2),
  ('trading-psychology', 'Trading Psychology', 'Discipline, journaling, and handling losing streaks.', 3),
  ('crypto', 'Crypto', 'Digital asset market mechanics and volatility management.', 4),
  ('other', 'Other', 'Platform guides, macroeconomic briefings, and special topics.', 5)
ON CONFLICT (slug) DO NOTHING;

DO $$
DECLARE
  v_cat_id UUID;
  v_course_id UUID;
  v_mod1_id UUID;
  v_mod2_id UUID;
  v_lesson1_id UUID;
  v_lesson2_id UUID;
  v_lesson3_id UUID;
  v_lesson4_id UUID;
  v_quiz_id UUID;
BEGIN
  SELECT id INTO v_cat_id FROM public.lesson_categories WHERE slug = 'forex-trading' LIMIT 1;

  INSERT INTO public.courses (
    category_id, slug, title, description, level, estimated_duration_minutes, language,
    tags, status, published_at, allowed_plan_slugs, is_trading_related, sort_order
  ) VALUES (
    v_cat_id,
    'zambia-forex-foundations',
    'Zambia Forex Foundations: Currency Pairs & Risk Discipline',
    'A practical starting track built for Zambian traders covering currency quoting, pip value math, ZMW account risk sizing, and execution rules.',
    'Beginner',
    45,
    'English',
    '["forex", "risk-management", "zambia", "beginner"]'::jsonb,
    'published',
    now(),
    '["free_trial", "standard", "premium"]'::jsonb,
    true,
    1
  )
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO v_course_id FROM public.courses WHERE slug = 'zambia-forex-foundations' LIMIT 1;

  IF NOT EXISTS (SELECT 1 FROM public.course_modules WHERE course_id = v_course_id) THEN
    INSERT INTO public.course_modules (course_id, title, description, sort_order)
    VALUES (v_course_id, 'Module 1: Market Structure & Pairs', 'Core forex mechanics and how USD, EUR, GBP, and ZAR/ZMW flows work.', 1)
    RETURNING id INTO v_mod1_id;

    INSERT INTO public.course_modules (course_id, title, description, sort_order)
    VALUES (v_course_id, 'Module 2: Risk Management & Assessment', 'Capital protection, stop-loss placement, and your readiness quiz.', 2)
    RETURNING id INTO v_mod2_id;

    INSERT INTO public.lessons (course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
    VALUES (
      v_course_id, v_mod1_id, 'what-is-forex', 'What Is Forex & How Currency Pairs Move',
      'Free preview lesson introducing base vs quote currencies and major sessions in CAT (Lusaka time).',
      10,
      '[{"id":"b1","type":"rich_text","title":"Base vs Quote Currency","body":"Every forex quote compares two currencies: e.g., EUR/USD = 1.0850 means 1 Euro buys 1.0850 US Dollars.\n\nIn Lusaka (CAT / UTC+2), London opens at 10:00 CAT and New York overlaps between 14:00 and 18:00 CAT — typically the tightest spreads and cleanest liquidity."},{"id":"b2","type":"external_link","title":"Bank of Zambia Daily Exchange Reference","url":"https://www.boz.zm","description":"Inspect official macro and ZMW reference rates alongside global USD pairs."}]'::jsonb,
      true, true, 'published', 1
    ) RETURNING id INTO v_lesson1_id;

    INSERT INTO public.lessons (course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
    VALUES (
      v_course_id, v_mod1_id, 'pips-lots-zmw-sizing', 'Pips, Lots & Account Sizing for ZMW Accounts',
      'Calculate pip risk accurately before entering any position.',
      12,
      '[{"id":"b3","type":"rich_text","title":"Why Pip Value Matters","body":"Never choose a lot size by guesswork. On a standard USD-quoted pair, 0.01 micro lot moves roughly $0.10 per pip.\n\nConvert your risk per trade into ZMW using the day''s USD/ZMW rate so your loss limit stays fixed regardless of pair volatility."}]'::jsonb,
      false, true, 'published', 2
    ) RETURNING id INTO v_lesson2_id;

    INSERT INTO public.lessons (course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
    VALUES (
      v_course_id, v_mod2_id, 'stop-loss-one-percent-rule', 'Stop-Loss Placement & The 1% Rule',
      'Protect your trading capital from drawdown spikes.',
      12,
      '[{"id":"b4","type":"rich_text","title":"Never Trade Without an Invalidation Level","body":"A stop-loss is placed where your trade thesis is objectively wrong — never based on how much pain you feel.\n\nFormula: Position Size = (Account Risk in USD) / (Stop Distance in Pips x Pip Value)."}]'::jsonb,
      false, true, 'published', 1
    ) RETURNING id INTO v_lesson3_id;

    INSERT INTO public.lessons (course_id, module_id, slug, title, summary, estimated_minutes, blocks, is_free_preview, is_trading_related, status, sort_order)
    VALUES (
      v_course_id, v_mod2_id, 'foundations-checkpoint-quiz', 'Module Quiz: Risk & Pairs Checkpoint',
      'Verify your understanding of pips, sessions, and risk sizing.',
      11,
      '[{"id":"b5","type":"rich_text","title":"Ready for Your Checkpoint?","body":"Score at least 70% to pass and earn your Zambia Forex Foundations completion certificate."}]'::jsonb,
      false, true, 'published', 2
    ) RETURNING id INTO v_lesson4_id;

    INSERT INTO public.quizzes (lesson_id, title, pass_mark_percent, max_attempts)
    VALUES (v_lesson4_id, 'Zambia Forex Foundations Quiz', 70, 5)
    RETURNING id INTO v_quiz_id;

    INSERT INTO public.quiz_questions (quiz_id, question_type, prompt, options, correct_answers, explanation, sort_order) VALUES
      (v_quiz_id, 'multiple_choice', 'In Lusaka (CAT / UTC+2), when does the high-liquidity London–New York session overlap typically occur?', '["03:00 – 06:00 CAT", "14:00 – 18:00 CAT", "21:00 – 23:59 CAT"]', '["14:00 – 18:00 CAT"]', 'London (10:00–18:00 CAT) overlaps New York (14:00–22:00 CAT) during 14:00–18:00 CAT.', 1),
      (v_quiz_id, 'true_false', 'True or False: Widening your stop-loss mid-trade without reducing position size keeps your risk unchanged.', '["True", "False"]', '["False"]', 'Widening a stop without shrinking lot size increases the dollar/ZMW loss if stopped out.', 2),
      (v_quiz_id, 'multiple_answer', 'Which factors determine your proper lot size before entering a trade? (Select all that apply)', '["Account balance & max % risk", "Stop-loss distance in pips", "What your friend bought yesterday", "Pip value of the pair"]', '["Account balance & max % risk", "Stop-loss distance in pips", "Pip value of the pair"]', 'Position size depends strictly on risk budget, stop distance, and pip value.', 3);
  END IF;
END $$;

-- Prompt 4: Signals & Notifications Seed Data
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

INSERT INTO public.legal_documents (doc_type, version, title, risk_warning, content, is_draft_for_legal_review, is_current)
VALUES (
  'signals_disclaimer',
  '1.0-draft',
  'Trade Signals Risk Disclaimer & Disclosure (Draft for Legal Review)',
  'RISK WARNING: Trading forex carries a high risk of loss. Signals are educational and are not personalised financial advice. Past results do not guarantee future results.',
  E'By viewing trade setups, entry zones, stop-loss levels, take-profit targets, or suggested lot size bands on XVII™ | Trading hub, you acknowledge and agree that:\n\n1. Trading foreign exchange (forex) and CFDs on margin carries a high risk of loss and may not be suitable for all investors.\n2. All trade signals, market briefs, and suggested lot sizes are strictly educational market commentary and do NOT constitute personalised financial, tax, or investment advice.\n3. Past performance results, win rates, pip totals, or risk-to-reward multiples do NOT guarantee future results.\n4. You remain solely responsible for verifying execution prices, spread conditions, and position sizing on your own brokerage account.\n\n[DRAFT NOTICE: Pending formal review by Zambian legal counsel prior to commercial launch.]',
  true,
  true
) ON CONFLICT (doc_type, version) DO NOTHING;

INSERT INTO public.signals_settings (
  key, trial_delay_minutes, trial_weekly_limit, trial_hide_lot_sizes, cancel_window_seconds, sms_fallback_enabled, test_mode_developer_only
) VALUES ('default', 15, 3, true, 10, false, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.notification_channels (code, name, is_enabled, is_implemented, cost_warning) VALUES
  ('web_push', 'PWA Web Push (VAPID)', true, true, 'Free standard browser & home-screen PWA push notifications.'),
  ('firebase_fcm', 'Native Mobile Push (Firebase FCM)', false, false, 'Reserved adapter for native iOS/Android builds.'),
  ('sms_fallback', 'SMS Critical Alert Fallback', false, false, 'OFF by default — incurs per-SMS carrier charges in Zambia.'),
  ('telegram', 'Telegram Channel Forwarder', false, false, 'Reserved webhook adapter for Telegram bot/channel forwarding.'),
  ('whatsapp', 'WhatsApp Business Alert Adapter', false, false, 'Reserved adapter for WhatsApp Business notifications.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.signal_pairs (symbol, category, pip_decimal_places, sort_order) VALUES
  ('EUR/USD', 'forex', 4, 1),
  ('GBP/USD', 'forex', 4, 2),
  ('USD/JPY', 'forex', 2, 3),
  ('XAU/USD', 'metals', 1, 4),
  ('USD/ZAR', 'forex', 4, 5),
  ('NAS100', 'indices', 1, 6)
ON CONFLICT (symbol) DO NOTHING;

INSERT INTO public.signal_templates (name, pair, direction, order_type, timeframe, risk_percent, analysis_notes, lot_bands) VALUES
  ('London Open EUR/USD Momentum', 'EUR/USD', 'BUY', 'market', 'M15', 1.00, 'London session liquidity sweep followed by clean H1 structure shift.', '{"100":0.01,"500":0.05,"1000":0.10,"5000":0.50}'::jsonb),
  ('NY Overlap Gold Rejection', 'XAU/USD', 'SELL', 'limit', 'H1', 1.00, 'Rejection from previous day high supply zone ahead of NY open.', '{"100":0.01,"500":0.02,"1000":0.05,"5000":0.25}'::jsonb)
ON CONFLICT (name) DO NOTHING;

DO $$
DECLARE
  v_sig1 UUID;
  v_sig2 UUID;
  v_sig3 UUID;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.signals LIMIT 1) THEN
    INSERT INTO public.signals (
      pair, direction, order_type, entry_price, entry_zone, stop_loss, tp1, tp2, tp3,
      risk_percent, timeframe, analysis_notes, target_plans, status, released_at, fanout_dispatched, release_idempotency_key
    ) VALUES (
      'EUR/USD', 'BUY', 'market', '1.0845', '1.0840 - 1.0850', '1.0815', '1.0875', '1.0905', '1.0940',
      1.00, 'H1', 'London liquidity sweep below 1.0835 reclaimed with bullish displacement on M15.',
      '["free_trial","standard","premium"]'::jsonb, 'active', now() - interval '25 minutes', true, 'seed-sig-eurusd-active'
    ) RETURNING id INTO v_sig1;

    INSERT INTO public.signal_lot_size_bands (signal_id, account_size_usd, suggested_lots) VALUES
      (v_sig1, 100, 0.02), (v_sig1, 500, 0.08), (v_sig1, 1000, 0.16), (v_sig1, 5000, 0.80);

    INSERT INTO public.signal_updates (signal_id, update_type, message, new_stop_loss)
    VALUES (v_sig1, 'breakeven', 'TP1 approaching cleanly (+22 pips). Move Stop Loss to breakeven at 1.0845 to lock in risk-free trade.', '1.0845');

    INSERT INTO public.signals (
      pair, direction, order_type, entry_price, entry_zone, stop_loss, tp1, tp2, tp3,
      risk_percent, timeframe, analysis_notes, target_plans, status, released_at, fanout_dispatched,
      outcome_pips, outcome_r_multiple, outcome_result, closed_at, release_idempotency_key
    ) VALUES (
      'XAU/USD', 'SELL', 'limit', '2642.5', '2641.0 - 2644.0', '2650.5', '2632.0', '2622.0', NULL,
      1.00, 'H1', 'Bearish order block reaction at NY session open.',
      '["standard","premium"]'::jsonb, 'tp_hit', now() - interval '2 days', true,
      185.0, 2.31, 'win', now() - interval '36 hours', 'seed-sig-xauusd-win'
    ) RETURNING id INTO v_sig2;

    INSERT INTO public.signal_lot_size_bands (signal_id, account_size_usd, suggested_lots) VALUES
      (v_sig2, 100, 0.01), (v_sig2, 500, 0.03), (v_sig2, 1000, 0.06), (v_sig2, 5000, 0.30);

    INSERT INTO public.signals (
      pair, direction, order_type, entry_price, entry_zone, stop_loss, tp1, tp2, tp3,
      risk_percent, timeframe, analysis_notes, target_plans, status, released_at, fanout_dispatched,
      outcome_pips, outcome_r_multiple, outcome_result, closed_at, release_idempotency_key
    ) VALUES (
      'GBP/USD', 'BUY', 'market', '1.2710', '1.2705 - 1.2715', '1.2680', '1.2750', '1.2790', NULL,
      1.00, 'M30', 'Pre-CPI breakout invalidated on dollar surge.',
      '["free_trial","standard","premium"]'::jsonb, 'sl_hit', now() - interval '4 days', true,
      -30.0, -1.00, 'loss', now() - interval '90 hours', 'seed-sig-gbpusd-loss'
    ) RETURNING id INTO v_sig3;

    INSERT INTO public.signal_lot_size_bands (signal_id, account_size_usd, suggested_lots) VALUES
      (v_sig3, 100, 0.02), (v_sig3, 500, 0.08), (v_sig3, 1000, 0.16), (v_sig3, 5000, 0.80);

    INSERT INTO public.chart_alerts (message, pair, scheduled_for, timezone, fire_mode, target_plans, status, fired_at)
    VALUES (
      'Get on the charts! London–New York liquidity setup forming cleanly — wait for M15 confirmation candle.',
      'EUR/USD',
      now() + interval '45 minutes',
      'Africa/Lusaka',
      'now',
      '["free_trial","standard","premium"]'::jsonb,
      'active',
      now()
    );
  END IF;
END $$;



