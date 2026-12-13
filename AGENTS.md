# Rules for coding agents (Google AI Studio / Gemini and others)

These rules are mandatory. Read them before changing anything in this repo.

## 1. Runtime: Cloudflare Workers, not Node
- Live app: https://xvii-trading-hub.timothymuzumbwe.workers.dev
- Every push to `main` on GitHub is built and deployed by Cloudflare Workers Builds (`npm run build` then `npx wrangler deploy`). `npm run build` first runs `scripts/prebuild-guard.mjs`, which fails the build if this setup is broken. A failed build keeps the last good version live, so never weaken or remove the guard to get a build through.
- The Cloudflare build command itself runs the guard first and checks the guard file's SHA-256 (pinned in the Cloudflare build settings, outside this repo). Any edit to `scripts/prebuild-guard.mjs` therefore fails the deploy until the owner or operator updates the pin. Do not edit it. Never add `bun.lock`, `bun.lockb`, `yarn.lock` or `pnpm-lock.yaml` (the guard rejects them); `package-lock.json` is the only lockfile and must never be deleted (the guard fails clearly if it is missing). A GitHub Actions workflow (`.github/workflows/guard.yml`) runs the same checks and must stay.
- The production runtime is a Cloudflare Worker (`worker/index.ts`) plus one Durable Object (`XviiApp`) that runs the existing Express-style server code from `server/` on the Durable Object's built-in SQLite.
- `server.ts` (Node + real Express + `node:sqlite` file) is only for local development (`npm run dev`).

## 2. Protected files: never delete, rename or rewrite
- `wrangler.toml` (Worker config, aliases, Durable Object binding, cron)
- `worker/`: `index.ts` (Worker entry + Durable Object class `XviiApp`), `app.ts`, `express-shim.ts`, `sqlite-shim.ts`
- `scripts/prebuild-guard.mjs` (hash-pinned by Cloudflare; do not edit) and `.github/workflows/guard.yml`
- `package.json` scripts `prebuild`, `build`, `typecheck`, `lint`; the lockfile `package-lock.json`; `tsconfig.json`
- `supabase/migrations/*.sql`: never edit, rename or delete an existing migration. Add a new numbered file (next is `0007_...`).
- `AGENTS.md`, `GEMINI.md`, `.gitignore`. Keep `.env.example` (it documents the environment variable names; restore it if it was deleted, a missing one does not fail the build)
- Only make small, targeted edits to these files when the owner asks, and never to work around a failing build.

## 3. Worker-compatible server code
Allowed imports in `server/**` and `worker/**` (anything else fails the build guard):
- `express`: only `import express` / `import { Router, type Request, type Response, type NextFunction } from 'express'` and `express.Router()`. The Worker uses a small Express-compatible shim, so these are supported:
  - routing: `router.use`, `get`, `post`, `put`, `patch`, `delete`, `all`; paths with `:param`; nested routers mounted with `router.use(subRouter)`; error middleware with 4 arguments `(err, req, res, next)`
  - request: `req.body` (JSON or form bodies, up to 18 MB), `req.params`, `req.query`, `req.headers` (lowercase keys), `req.header(name)`, `req.get(name)`, `req.method`, `req.url`, `req.originalUrl`, `req.path`, `req.ip`, `req.socket.remoteAddress`, `req.on('close', fn)`
  - response: `res.status(n)`, `res.json()`, `res.send()`, `res.end()`, `res.type()`, `res.setHeader()`/`res.set()`, `res.getHeader()`, `res.writeHead()`, `res.flushHeaders()`, `res.write()` (streaming / SSE), `res.sendFile()`
  - NOT supported: file uploads through multer/busboy (send base64 in JSON, as the existing KYC and lesson uploads do), `req.pipe`, `res.redirect`, `res.cookie`, `res.download`, `next('route')`, regex or wildcard routes, Express view engines, third-party Express middleware (helmet, cors, cookie-parser, express-session, express-rate-limit, ...).
- `node:sqlite`: only `DatabaseSync` (the `db` object exported by `server/db.ts`). Supported: `db.exec`, `db.prepare(sql).get/all/run/iterate(...positional ? params)`, `changes`/`lastInsertRowid` from `run()`. No named parameters, no `db.function`, no backup API.
- `node:crypto`, `node:path`, `node:events`, `node:buffer`, `node:util`, `node:stream`, `node:url`, `node:querystring`, `node:string_decoder`, `node:assert`, `node:timers`
- `node:fs`: only in code that already uses it. Do not add new `node:fs` usage.
- Packages: `@supabase/supabase-js`, `web-push` (import it as `import * as webpush from 'web-push'`), `@google/genai`. Do not add other npm packages to server code without the owner's approval.
- Allowed globals: `fetch`, `Request`, `Response`, `Headers`, `URL`, `URLSearchParams`, `crypto` (Web Crypto), `Buffer`, `TextEncoder`/`TextDecoder`, `setTimeout`, `AbortController`, `process.env`.
- Forbidden on Workers:
  - Writing to disk or storing files locally (`fs.writeFileSync`, `mkdirSync`, `createWriteStream`, `.data/`, `.private-*`). Use Supabase Storage private buckets (`kyc-documents`, `lesson-media-private`) with the service role client from `getSupabaseAdmin()`.
  - Long-lived `setInterval`/`setTimeout` loops for background jobs. Put recurring work in the scheduled jobs (`runJobs` in `worker/index.ts`, called by the 1-minute Cron Trigger and the Durable Object alarm) and in `server.ts` for local dev. Short timers such as SSE heartbeats or a fetch timeout are fine.
  - Randomness at module load (`crypto.randomBytes(...)` at top level). Generate lazily inside a function.
  - `process.cwd()` paths, `child_process`, `worker_threads`, `net`, `http`/`https` servers, native addons.

## 4. New routes
- Add new API routes to the existing Express-style routers in `server/` (for example `createFoundationRouter()` in `server/routes.ts`, or a module router mounted from it like `server/lessons/routes.ts`). Use the existing `requireAuth` / `requirePermission` / `requireDeveloper` middleware. Routes added this way work in local dev (`server.ts`) and on the Worker (`worker/app.ts`).
- Do not add routes only in `server.ts` or only in `worker/`.
- Keep API paths under `/api/`.

## 5. Secrets and payments
- Never commit secrets, API keys, passwords, tokens, `.env` files or `.dev.vars`. Secrets live only in Cloudflare Worker secrets. Add new variable names to `.env.example` with empty values.
- Keep `PAYMENT_PROVIDER = "mock"` (sandbox) until the owner says otherwise. Never switch to live mobile money.
- Never send real SMS or push messages from tests.

## 6. Chat, support & live classes module (finished)
- Lives in ` server/chat/` (` routes.ts`, ` service.ts`, ` filter.ts`), mounted from ` createFoundationRouter()` and type-checked like the rest. Data is in DO SQLite (tables created in ` initChatTables()` in ` server/db.ts`); Supabase mirrors it in ` supabase/migrations/0007_chat_and_live_classes.sql` with RLS on.
- Chat images go ONLY to the private Supabase bucket ` chat-attachments-private` and are served through short-lived signed tokens. Never write chat files to local disk; ` CHAT_ATTACHMENTS_ROOT` is gone, do not bring it back.
- Moderation (profanity, links, phone numbers, emails, scam phrases, report, mute/timeout/kick/ban) is in ` filter.ts`/` service.ts`. Don't weaken it. Real-time is SSE at ` /api/chat/stream` (room-filtered) with 20s polling fallback in the UI.
- Live classes use free Jitsi Meet rooms (` meet.jit.si`, opened in a new tab). Paid providers stay OFF (` LIVE_CLASS_PAID_PROVIDER_ENABLED` unset). Member-to-member DMs are ON (owner decision); they keep the same moderation, and expired members cannot DM. Live video rooms are for members with an active PAID subscription only (trial, free, expired and pending-payment members are blocked on the server); hosts with chat.live_classes and the Developer keep access. Community rules are final at version 1.0.
- Run ` npm test` (node:test via tsx, temp SQLite, no network) after changing chat code.

## 7. Before pushing
- GitHub `main` is the source of truth. Before editing or pushing, sync/pull the latest `main` from GitHub (in AI Studio: use the GitHub sync / pull option). Never force-push and never overwrite files you did not mean to change.
- Before pushing, run `npm run typecheck` and `npm run build`; both must pass.

## If the build says the safety-check fingerprint doesn't match

Only needed when `scripts/prebuild-guard.mjs` was edited on purpose; normal app changes never need it. In the Cloudflare build log it shows as `scripts/prebuild-guard.mjs: FAILED` / `computed checksum did NOT match`, and nothing is deployed.
To fix: copy the new SHA-256 from GitHub → Actions → latest "guard" run → step "Print safety-check fingerprint" (or run `sha256sum scripts/prebuild-guard.mjs`). Then in Cloudflare: Workers & Pages → xvii-trading-hub → Settings → Build, replace the old hash with the new one in BOTH the Build command and the Deploy command (keep the rest of each command unchanged), save, and Retry build (Deployments → ... → Retry build) or push again.
Only do this if the owner or Gemini changed the guard on purpose. Full steps: README.md.
