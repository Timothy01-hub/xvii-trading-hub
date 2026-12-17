> **STOP - read [AGENTS.md](AGENTS.md) (same content as [GEMINI.md](GEMINI.md)) before changing this repo.**
> The live app runs on a **Cloudflare Worker + Durable Object** (not Node). Never delete or rewrite `wrangler.toml`, `worker/`, the shims, the build scripts or old `supabase/migrations`. New server code must be Worker-compatible. Sync/pull from GitHub `main` before editing or pushing. `npm run build` runs a guard that fails the deploy if this setup is broken.

# XVII™ | Trading hub💱 📊📈📉 — Foundation, Payments & Membership

Full-stack Zambia-focused forex education and trading-signals platform. Built as a single codebase serving **Developer (Super Admin)**, **Admin**, **Staff**, and **Member** roles with distinct desktop and mobile interfaces and Light/Dark/System themes.

> **Current Scope (Prompts 1 & 2):** Roles & permissions, SMS/email authentication, explicit KYC consent & private storage, 30-day free trial lock, Zambia location & VPN blocking, decoy endpoints & anomaly logging, isolated error boundaries, ZMW membership plans, Airtel Money & MTN Mobile Money checkout (via provider abstraction + sandbox), webhooks, reconciliation, grace/expiry jobs, receipts, refunds, promo codes, and Refund & Cancellation Policy. Lessons, trading signals, and chat remain excluded until subsequent prompts.

---

## 1. Environment Variables

Copy `.env.example` to `.env` (or configure via your hosting Secrets panel). **Never commit secrets to Git.**

| Variable | Scope | Description |
| :--- | :--- | :--- |
| `APP_URL` | Server | Public HTTPS URL where the application is hosted |
| `SUPABASE_URL` | Server | Your Supabase project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | Server | Supabase anon/public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server | Supabase service role key (server-side only; never expose to browser) |
| `VITE_SUPABASE_URL` | Client | Public Supabase project URL for client SDK initialization |
| `VITE_SUPABASE_ANON_KEY` | Client | Public Supabase anon key |
| `SESSION_SIGNING_SECRET` | Server | Random 64-char hex secret for signing session bearer tokens |
| `KYC_URL_SIGNING_SECRET` | Server | Random 64-char hex secret for short-lived KYC document links |
| `DEVELOPER_BOOTSTRAP_SECRET` | Server | Optional secret required to claim the first-run Developer account |
| `IPQUALITYSCORE_API_KEY` | Server | IPQualityScore API key for live VPN/proxy/Tor reputation scoring |
| `SMS_PROVIDER` | Server | SMS gateway identifier (e.g. `twilio` or `africastalking`) |
| `SMS_API_KEY` | Server | API key/token for live SMS OTP delivery |
| `SMS_SENDER_ID` | Server | Approved Zambian alphanumeric sender ID |
| `TRUST_CLOUDFLARE_PROXY` | Server | Set to `true` when deployed behind Cloudflare proxy |
| `PAYMENT_PROVIDER` | Server | `mock` (sandbox testing) or `aggregator` (live Zambia mobile money aggregator) |
| `PAYMENT_AGGREGATOR_NAME` | Server | Chosen aggregator label (e.g., `Flutterwave`, `DPO`, `PawaPay`, `cGrate`) |
| `PAYMENT_API_BASE_URL` | Server | Aggregator REST API base URL (server-side only) |
| `PAYMENT_API_KEY` | Server | Aggregator public/merchant API key (server-side only) |
| `PAYMENT_API_SECRET` | Server | Aggregator private API secret/token (server-side only) |
| `PAYMENT_WEBHOOK_SECRET` | Server | Shared HMAC-SHA256 secret used to verify incoming payment webhooks |
| `CRON_JOB_SECRET` | Server | Secret sent via `x-cron-secret` header by external cron runners |

---

## 2. Supabase Setup Steps

1. Create a new Supabase project in the region closest to Southern Africa (e.g. `eu-west-1` or `af-south-1` if available).
2. Open **SQL Editor** in the Supabase dashboard and run the migration files in order:
   - `supabase/migrations/0001_foundation.sql` (creates all tables, `UNIQUE` constraints on phone/email/NRC, `SECURITY DEFINER` RBAC helper functions, Admin delegation trigger, private `kyc-documents` bucket, and Row Level Security policies).
   - `supabase/migrations/0002_branding_and_theme.sql` (adds editable `app_settings` branding table and `theme_preference` column on user accounts with RLS).
   - `supabase/migrations/0003_payments_and_membership.sql` (adds `plans`, `subscriptions`, `payments`, `payment_events`, `promo_codes`, `refunds`, `receipts`, `payment_settings`, `reconciliation_logs`, `renewal_notifications`, `'refund'` legal document support, indexes, RLS, and Realtime on `payments`).
   - `supabase/seed.sql` (seeds the 4 roles, 15 granular permissions, Zambia `ZM` geofence, membership tiers/plans, payment settings, and legal document drafts).
3. Verify in **Storage → Buckets** that `kyc-documents` is marked **Private** (public access disabled).
4. Under **Authentication → Providers**, enable **Phone (SMS)** and **Google** OAuth.
5. Add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY` to your environment secrets.

---

## 3. GitHub Source Control Setup

1. Initialize and push to a private GitHub repository:
   ```bash
   git init
   git add .
   git commit -m "feat: KwachaFX foundation layer"
   git branch -M main
   git remote add origin git@github.com:<your-org>/kwachafx.git
   git push -u origin main
   ```
2. Enable **Branch Protection** on `main` (require pull request reviews before merging) and enable **Dependabot** security alerts under **Settings → Code security**.
3. Verify `.gitignore` excludes `.env*`, `.data/`, `.private-kyc-storage/`, `node_modules/`, and `dist/`.

---

## 4. Cloudflare Setup & Required Dashboard Settings

Point your domain's DNS to your origin server (or Cloud Run / Node host) with the **Cloudflare Proxy (Orange Cloud)** enabled.

### Required Cloudflare Settings to Switch On

1. **Network & IP Geolocation**
   - **Proxy Status:** Orange Cloud (`Proxied`) on `A` / `CNAME` records.
   - **SSL/TLS → Overview:** Set mode to **Full (strict)**.
   - **SSL/TLS → Edge Certificates:** Enable **Always Use HTTPS**, **Minimum TLS Version: 1.2**, and **Automatic HTTPS Rewrites**.
   - **Network → IP Geolocation:** Toggle **ON** so Cloudflare injects `CF-IPCountry` and `CF-Connecting-IP` headers (and set `TRUST_CLOUDFLARE_PROXY=true` on the server).

2. **WAF (Web Application Firewall)**
   - **Security → WAF → Managed Rules:** Enable **Cloudflare Managed Ruleset** and **Cloudflare OWASP Core Ruleset**.
   - **Security → WAF → Custom Rules:**
     - **Rule 1 (Decoy Trap Protection):** Block or Managed Challenge requests matching `/admin-login`, `/wp-admin`, `/wp-login.php`, or `/api/v1/internal/*`.
     - **Rule 2 (Tor & Anonymous Proxy Block):** `cf.threat_score gt 30` or `ip.geoip.country eq "T1"` (Tor) → **Block**.
     - **Rule 3 (Optional Edge Country Filter):** `(ip.geoip.country ne "ZM" and not starts_with(http.request.uri.path, "/api/location/appeal"))` → **Managed Challenge** or **Block** (leave off if Developer/Admins log in internationally while Members are verified in-app).

3. **Bot Protection**
   - **Security → Bots:** Enable **Bot Fight Mode** (or **Super Bot Fight Mode** on Pro+) to block automated credential stuffing and scraping against `/api/auth/*`.

4. **Rate Limiting Rules (Security → WAF → Rate Limiting Rules)**
   - **Auth & OTP Endpoint Limit:** Match `http.request.uri.path matches "^/api/auth/(login|signup|request-otp|recover)$"` → Limit **10 requests per 1 minute** per IP → Action: **Block for 10 minutes**.
   - **KYC Upload Limit:** Match `http.request.uri.path eq "/api/kyc/submit"` → Limit **5 requests per 10 minutes** per IP → Action: **Block for 15 minutes**.

---

## 5. Local Development & Verification

```bash
npm install
npm run dev       # Runs Express + Vite on port 3000
npm run lint      # TypeScript check
npm run build     # Builds production frontend bundle
npm start         # Runs server.ts on port 3000
```

When starting for the first time without a Developer account, open the app and complete the **First-Run Developer Setup** tab to initialize the super-admin account.

---

## 6. Payments & Membership Setup (Prompt 2)

### A. Webhook URL to Register with Your Aggregator
Register one of these HTTPS `POST` endpoints in your Zambian mobile money aggregator's dashboard (signed with HMAC-SHA256 using `PAYMENT_WEBHOOK_SECRET`):

- **Express Backend:** `https://<your-domain>/api/webhooks/payments`
- **Supabase Edge Function:** `https://<project-ref>.supabase.co/functions/v1/payment-webhook`

Both endpoints verify the signature header (`x-payment-signature` / `verif-hash`), reject unsigned or mismatched payloads, log every raw payload to `payment_events`, check paid amount and currency (`ZMW`), and activate/extend subscriptions idempotently.

### B. Deploying Edge Functions & Scheduling Background Jobs
Deploy the 4 Edge Functions in `supabase/functions/`:
```bash
supabase functions deploy initiate-payment
supabase functions deploy payment-webhook
supabase functions deploy reconcile-payments
supabase functions deploy daily-subscription-check
```

Schedule the two maintenance jobs automatically (the Express server also runs in-process timers every 60 seconds and every 6 hours, and both jobs can be triggered manually inside **Developer → Revenue & Provider**):

1. **Pending Payment Reconciliation** (every **2–5 minutes**):
   - Supabase `pg_cron` or external scheduler `POST https://<your-domain>/api/developer/jobs/reconcile` (or `/functions/v1/reconcile-payments`) with header `x-cron-secret: <CRON_JOB_SECRET>`.
2. **Daily Subscription Expiry, Grace Period & Renewal Reminders** (daily at **00:05 UTC / 02:05 CAT**):
   - External scheduler `POST https://<your-domain>/api/developer/jobs/daily-check` (or `/functions/v1/daily-subscription-check`) with header `x-cron-secret: <CRON_JOB_SECRET>`.

### C. Step-by-Step End-to-End Test Checklist (Mock Sandbox)
1. **Plans & Promo Setup (Developer):** Open **Plans & Pricing** to adjust Standard/Premium ZMW pricing or add a new plan. Open **Revenue & Provider → Promo Codes** and create a test promo code (e.g., `LUSAKA20` for 20% off).
2. **Member Checkout & Sandbox Approval:** Log in as an approved Member, open **Pricing & Checkout**, pick a plan, select **Airtel Money** (`097/077/057`) or **MTN Money** (`096/076/056`), apply your promo code, verify the total ZMW, billing period, and projected expiry date, tick acceptance of the **Refund & Cancellation Policy**, and confirm.
3. **Live Waiting Screen & Receipt:** On the **"Check your phone and approve the payment"** screen, click **Approve on Phone (Signed Webhook)** in the sandbox simulator. Verify instant live update, subscription activation, and **View & Print PDF Receipt**.
4. **Early Renewal Extension:** Repeat checkout for another month while still active and verify that the new expiry date adds onto the remaining days rather than replacing them.
5. **Failure & Provider Outage Handling:** Test **Simulate Decline / Failed** on the waiting screen and verify the friendly error + **Try Again** button. In **Developer → Revenue & Provider → Provider & Jobs**, toggle **Simulate Provider Outage** and confirm checkout returns a friendly message without changing member access.
6. **Missed Webhook & Reconciliation:** Start a payment, click **Simulate Missed Webhook (For Reconciliation)**, then trigger **Run Reconciliation Job Now** in the Developer console and inspect **Webhooks & Reconciliation** to confirm automatic recovery.
7. **Admin / Staff & Refunds:** Under **Payments & Refunds**, filter payments by status/method/plan/date, test **Manual Activate / Extend** with a mandatory audit reason, submit a **Request Refund** as a Member in **History & Receipts**, and approve/reject it as Admin/Developer. Verify all manual actions appear in **Audit Logs**.

---

## 7. Lessons & Curriculum Module Setup (Prompt 3)

### A. Additional Environment Variables
Add these server-side environment variables to `.env` or your hosting Secrets panel:

| Variable | Scope | Description |
| :--- | :--- | :--- |
| `VIDEO_PROVIDER` | Server | `cloudflare_stream` (default adaptive streaming target), `supabase_storage`, or `local_private` (fallback/dev) |
| `CLOUDFLARE_ACCOUNT_ID` | Server | Cloudflare Account ID for Cloudflare Stream API calls |
| `CLOUDFLARE_STREAM_API_TOKEN` | Server | Cloudflare Stream API token (server-side only) |
| `CLOUDFLARE_STREAM_SIGNING_KEY_ID` | Server | RSA signing key ID used for short-lived signed Cloudflare Stream tokens |
| `CLOUDFLARE_STREAM_SIGNING_KEY` | Server | Private signing key used to issue 180s video tokens |
| `MEDIA_URL_SIGNING_SECRET` | Server | HMAC-SHA256 secret signing short-lived local/private lesson media links (`180s` TTL) |
| `SUPABASE_LESSONS_BUCKET` | Server | Private Supabase Storage bucket name (default: `lesson-media-private`) |

### B. Private Storage Bucket & Edge Functions Setup
1. Run migration `supabase/migrations/0004_lessons_module.sql` and re-run `supabase/seed.sql` (idempotent) in the **Supabase SQL Editor**.
2. Verify in **Supabase Storage → Buckets** that `lesson-media-private` exists and has **Public access disabled (Private)**.
3. Deploy the two Lessons media Edge Functions:
   ```bash
   supabase functions deploy lesson-media-access
   supabase functions deploy lesson-media-upload
   ```

### C. Video Provider Options & Honest Screen-Recording Note
- **Default Target (`cloudflare_stream`):** Built for adaptive bitrate HLS playback (`360p` / `480p` / `720p`) optimized for Zambian mobile connections and signed short-lived playback tokens.
- **Fallback (`supabase_storage` / `local_private`):** Uses private bucket storage with short-lived (`180s`) signed URLs after verifying `can_access_lesson` / membership entitlement.
- **Important Security Limitation:** Protected videos include a moving faint member watermark (`Name · ID`), `controlsList="nodownload"`, disabled right-click, and short-lived signed links to deter casual sharing. However, **screen recording by OS tools or external cameras cannot be technically prevented** in a web browser or mobile device—keep the watermark and membership revocation policies clear to members.

### D. Step-by-Step Lessons Module Test Checklist
1. **Seeded Forex Course & Free Preview (Member):** Log in as an approved Member (30-day Free Trial), open **Courses & Lessons**, search/filter by `Forex Trading` or `Beginner`, open *Zambia Forex Foundations: From Pips to Risk Control*, and verify Lesson 1.1 opens as **Free Preview** while paid lessons (`1.2`, `2.1`, `2.2`) show a locked state with an **Upgrade Plan** button (never an error).
2. **Video Watermark, Low Data Mode & Notes:** Inside Lesson 1.1, inspect the Trading Risk Disclaimer banner, verify **Low Data Mode** switches video quality default to `360p` and disables autoplay, type private notes (verify autosave + offline draft recovery), and toggle Bookmark.
3. **Quiz & Certificate of Completion:** Open Lesson 2.2 (or upgrade to Standard/Premium via sandbox checkout), submit the 3-question checkpoint quiz (`multiple_choice`, `true_false`, `multiple_answer`), inspect instant explanations & score history, mark all 4 lessons complete, and verify the **Download Certificate (PDF)** modal renders the member's name, course title, and date.
4. **Trial/Subscription Expiry Preservation:** Expire the member's trial/subscription (Developer or DB) and verify paid lessons lock immediately while Home Dashboard still displays completed lessons and learning streak intact.
5. **Content Management & Permissions (Developer / Admin / Staff):**
   - Give a Staff account `lessons.create` and `lessons.edit` (without `lessons.publish`) and verify they can draft/edit courses & lessons, reorder via drag-and-drop, duplicate, and **Preview as Member**, while **Publish Now** is blocked/hidden.
   - As Developer/Admin with `lessons.publish`, test **Lesson Version History → Restore**, upload a private PDF/video/image (verify disallowed executables/scripts are rejected), inspect **Content Analytics** (views, completion %, drop-off %, avg quiz score), resolve a member **Content Report**, and test **Soft Delete + Developer Deleted Trash Restore**.

---

## 8. Signals & Push Notifications Setup (Prompt 4)

### A. Generate VAPID Keys & Environment Variables
Generate a fresh VAPID keypair locally using `web-push`:
```bash
npx web-push generate-vapid-keys
```

Add these variables to `.env` (or your hosting Secrets panel) and your Supabase Edge Function secrets:

| Variable | Scope | Description |
| :--- | :--- | :--- |
| `VAPID_PUBLIC_KEY` | Server (+ sent dynamically to PWA client) | URL-safe base64 VAPID public key |
| `VAPID_PRIVATE_KEY` | Server Only | URL-safe base64 VAPID private key (never expose to browser) |
| `VAPID_SUBJECT` | Server | Contact URI such as `mailto:ops@xviitrading.zm` |
| `SMS_FALLBACK_ENABLED` | Server | `false` by default (SMS incurs carrier charges; toggleable by Developer) |

### B. Database Migration & Edge Functions Scheduling
1. Run `supabase/migrations/0005_signals_and_notifications.sql` and re-run `supabase/seed.sql` (idempotent) in the **Supabase SQL Editor**.
2. Verify in **Database → Publications** (`supabase_realtime`) that `signals`, `signal_updates`, `chart_alerts`, `chart_alert_confirmations`, and `notifications` are enabled.
3. Deploy the 4 Signals & Notifications Edge Functions:
   ```bash
   supabase functions deploy signal-release
   supabase functions deploy signal-scheduler
   supabase functions deploy notification-fanout
   supabase functions deploy signal-cancel-window
   ```
4. Schedule the background jobs in Supabase (`pg_cron`) or an external cron caller sending `x-cron-secret: <CRON_JOB_SECRET>`:
   - **Every 1 minute (or 15–30s via worker):** Invoke `signal-scheduler` (releases due scheduled signals, fires due scheduled `"Get on the charts"` alerts, expires past-due signals, and sweeps expired 10s cancel windows) and `notification-fanout` (sends queued Web Push batches with exponential backoff retries).
   - Note: The Express server (`server.ts`) also runs `runSignalsBackgroundJobs()` automatically every 5 seconds in-process so scheduled alerts, 10s cancel windows, and push retries execute out-of-the-box.

### C. Testing Web Push on Android, iPhone (iOS), and Desktop
1. **Desktop (Chrome / Edge / Firefox):**
   - Open the app over `https://` (or `http://localhost:3000`), sign in, open the **Notifications** bell drawer → **Preferences & Devices**, and click **Enable Push Notifications on This Device**.
   - Allow browser permission when prompted. If previously denied, open Site Settings (padlock icon beside the address bar) → set Notifications to **Allow**, then reload.
   - Click **Send Test Notification to This Device** to verify background OS toast delivery and click-to-open deep linking (`/?tab=signals`).
2. **Android (Chrome / Edge):**
   - Open the HTTPS site in Chrome, tap **Install App** (or Chrome menu → *Install app*), launch from the home screen or Chrome, open **Notifications → Preferences & Devices**, and tap **Enable Push Notifications on This Device**.
3. **iPhone / iPad (iOS 16.4+ Safari):**
   - Web Push is **only supported by Apple when installed to the Home Screen**.
   - Open the app in **Safari** (not an in-app browser), tap the **Share** icon → **Add to Home Screen**, open the installed **XVII Trading Hub** icon from the iPhone Home Screen, then tap **Enable Push Notifications on This Device**.

### D. Step-by-Step Signals & Notifications Test Checklist
1. **Developer Test Mode Safety:** Log in as Developer → **Signals & Alerts → Queue Monitor, Channels & Audit**, verify **Developer-Only Test Mode** can be toggled ON so test signals/alerts route solely to your Developer account before notifying live members.
2. **Signals Disclaimer Gate & Watermark (Member):** Log in as an approved Member → **Trade Signals**, accept the one-time **Signals Risk Acknowledgement** (stored with timestamp), verify the faint moving member watermark (`Name · ID:...`) appears across signal cards, and switch **Account Size** (`$100 / $500 / $1,000 / $5,000`) to watch **Suggested Lot Size** adapt automatically.
3. **Free Trial Controls:** Confirm Free Trial accounts respect editable Developer settings (`trialDelayMinutes`, `trialWeeklyLimit`, and optional `trialHideLotSizes`), and expired/blocked accounts see a clean lock prompt without being able to query signals.
4. **Create, Preview & 10-Second Cancel Window (Admin/Staff):** Open **Signals & Alerts**, load a Quick Template, inspect **Live Member Preview**, click **Release Now** → verify recipient count & hold-to-confirm / 2nd tap modal → release and test **Cancel Release Now** inside the 10-second countdown (confirms no push fires). Release another signal and let the 10s timer complete to trigger the real-time feed + Web Push queue.
5. **Trust & Integrity Rule + Performance Page:** Attempt to silently edit a released signal (rejected & logged to security/audit), then use **Move SL / Breakeven / Partial Close / Close & Record Result** to post visible updates and check **Trade Signals → Performance** (Win Rate, Total Pips, Avg R:R, Pair/Date filters).
6. **"Get on the Charts" Alert & Notification Center:** Broadcast a live or scheduled (`Africa/Lusaka`) `"Get on the charts"` alert, verify the prominent countdown banner + `"I'm ready"` tap counter updates live on the Admin console, test editing a scheduled alert and cancelling an active alert, and verify Quiet Hours, category toggles, Mark All Read, and multi-device removal inside the Notifications Drawer.





---

## 9. Chat, Support & Live Classes

- Members: tab **Community & Live Classes**. Accept the Community Rules and pick a unique chat name, then post in the rooms your plan allows (Announcements is read-only; Signal Discussion = Standard/Premium; Premium Desk = Premium). Reply, react, attach images (PNG/JPEG/WebP/GIF, 5 MB), report messages, open a private support chat, join live classes and ask/upvote Q&A.
- Staff/Admin/Developer: tab **Chat & Live Classes**. Permissions (grant from Permissions & Staff): ` chat.moderate` (held/flagged queue, reports, remove/pin, mute/timeout/kick/ban, scam keywords), ` chat.rooms.manage`, ` chat.support` (support inbox), ` chat.live_classes` (mentors/instructors: schedule, go live, end, Q&A, attendance, attach recording), ` chat.audit`. Developers have all of them plus ` /api/chat/dev/*` (health, settings, retention cleanup).
- Safety filter: links, phone numbers and emails from members are blocked or held, known scam phrases are held for review, profanity is flagged. Repeat offenders (3+ incidents in 7 days) are escalated to developers.
- Live classes: every class gets an unguessable free Jitsi Meet room on ` meet.jit.si` (no account or cost for XVII; the host signs in on Jitsi with Google/GitHub to start the room). The join link is revealed to entitled members 15 minutes before the start. Recordings: the host records (Jitsi local recording or any screen recorder), uploads to an unlisted YouTube/Drive link, then uses **Attach recording** to add it to a lesson. A paid provider (Cloudflare Stream Live) is behind ` LIVE_CLASS_PAID_PROVIDER_ENABLED=true` and is OFF.
- Storage: private Supabase bucket ` chat-attachments-private` (needs ` SUPABASE_SERVICE_ROLE_KEY`). Chat data lives in the Durable Object SQLite; retention cleanup runs every 6 hours.
- Tests: ` npm test`.

## Cloudflare Workers deployment (production)

Live URL: https://xvii-trading-hub.timothymuzumbwe.workers.dev

- **Auto-deploy:** Cloudflare Workers Builds watches `main` on `Timothy01-hub/xvii-trading-hub`
  and runs `npm run build` then `npx wrangler deploy` on every push.
- **Frontend:** the `vite build` output in `dist/` is served by Workers Static Assets (SPA fallback, `public/_headers`).
- **API:** `worker/index.ts` routes `/api/*` (and the decoy admin paths) to one Durable Object (`XviiApp`)
  that runs the same Express-style routers from `server/`. Two build-time aliases in `wrangler.toml`
  make that work without changing the server code: `express` -> `worker/express-shim.ts` (fetch-based
  router) and `node:sqlite` -> `worker/sqlite-shim.ts` (the Durable Object's built-in, persistent SQLite).
- **Background jobs** (signals, scheduled courses, payment reconciliation, subscription checks) run from a
  1-minute Cron Trigger plus a 5-second Durable Object alarm while the app is in use.
- **Supabase** (project `wmodyetkvtkeklciqqvw`, eu-west-1) holds the Postgres schema from `supabase/migrations`
  and the private Storage buckets (`kyc-documents`, `lesson-media-private`). The server uses Storage once
  `SUPABASE_SERVICE_ROLE_KEY` is set; until then KYC/lesson uploads are refused on Workers instead of being lost.
- **Health:** `/api/health` (liveness) and `/api/health/deep` (Durable Object SQLite + Supabase reachability).
- Non-secret vars live in `wrangler.toml [vars]`; secrets are set on the Worker (dashboard or `wrangler secret put`).
- Local Node dev (`npm run dev`) is unchanged and still uses `node:sqlite` + Express on port 3000.

> Note: GitHub main is the source of truth. The Google AI Studio copy of this app is behind GitHub since the Cloudflare/Supabase work; pull from GitHub before editing or pushing from AI Studio.

## If the build says the safety-check fingerprint doesn't match

Cloudflare checks that the safety-check file `scripts/prebuild-guard.mjs` has not been changed without permission. It does this with a "fingerprint" (a SHA-256 hash, a 64-character code made of letters and numbers) that is stored in the Cloudflare build settings.

**When this happens.** Only when `scripts/prebuild-guard.mjs` was edited. Normal app changes (pages, lessons, styling, new features in `src/` or `server/`) never need this.

**How it shows up.** In the Cloudflare build log for `xvii-trading-hub`, the build stops near the start with a line like:

```
scripts/prebuild-guard.mjs: FAILED
sha256sum: WARNING: 1 computed checksum did NOT match
```

(If the file was deleted, the log says `FAILED open or read` instead.) Nothing is deployed; the last working version of the site stays live.

**Step 1 - Get the new fingerprint (no terminal needed).** Pick one:
- **GitHub:** open the repository on GitHub → tab **Actions** → open the latest run of the **guard** workflow → click the job **guard** → open the step **"Print safety-check fingerprint ..."**. Copy the 64-character code after `Guard file fingerprint (SHA-256):`.
- Note: the Cloudflare build log cannot be used for this. It stops at the fingerprint check and does not show the new fingerprint.
- **Terminal:** in the project folder run `sha256sum scripts/prebuild-guard.mjs` and copy the 64-character code.

**Step 2 - Update Cloudflare.** In the Cloudflare dashboard go to **Workers & Pages → xvii-trading-hub → Settings → Build** (the Build settings section). Replace the old fingerprint with the new one in **both** the **Build command** and the **Deploy command**, then save.

Build command:

```
echo "<NEW_HASH>  scripts/prebuild-guard.mjs" | sha256sum -c - && node scripts/prebuild-guard.mjs && npm run build && node scripts/prebuild-guard.mjs --post
```

Deploy command:

```
echo "<NEW_HASH>  scripts/prebuild-guard.mjs" | sha256sum -c - && node scripts/prebuild-guard.mjs --post && npx wrangler deploy
```

Replace only `<NEW_HASH>` in each command (without the `<` `>`) and leave everything else exactly as it is. Settings saved here apply to the next build, and also when a build is retried.

**Step 3 - Run the build again.** In the Worker, open **Deployments** (build history), select the ellipses (**...**) next to the failed build and choose **Retry build** (or use **Retry build** on the Build Details page). You can also push a new commit to `main`.

> **Warning:** Only update the fingerprint if **you or Gemini changed `scripts/prebuild-guard.mjs` on purpose**. If the file changed and nobody knows why, do not update it; ask first, because the change may have weakened or removed the safety check.

---

## Developer & Copyright

- **Developer:** Timothy Chipego Muzumbwe
- **Copyright Owner:** Timothy Chipego Muzumbwe

Copyright © 2025–2026 Timothy Chipego Muzumbwe. All Rights Reserved.

This software is proprietary. See [LICENSE](LICENSE) for the full licence terms.
