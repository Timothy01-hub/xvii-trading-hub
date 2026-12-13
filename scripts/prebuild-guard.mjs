#!/usr/bin/env node
// Prebuild guard for XVII Trading Hub.
// Runs automatically before "npm run build" (package.json "prebuild"), which Cloudflare
// Workers Builds executes before "npx wrangler deploy". If any check fails, the build fails
// and Cloudflare keeps the last good deployment live.
// Rules for coding agents: see AGENTS.md / GEMINI.md.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POST = process.argv.includes('--post'); // post-build mode: static checks + build output checks, no typecheck
const errors = [];
const fail = (msg, restore) => errors.push(restore ? msg + '\n    -> ' + restore : msg);
const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { return null; } };
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

// ---------------------------------------------------------------- 1. protected files present
const PROTECTED = {
  'wrangler.toml': 'the Cloudflare Worker configuration',
  'worker/index.ts': 'the Worker entry and Durable Object class XviiApp',
  'worker/app.ts': 'the Worker port of server.ts (router wiring)',
  'worker/express-shim.ts': 'the Express-compatible shim used on Workers',
  'worker/sqlite-shim.ts': 'the node:sqlite shim backed by Durable Object SQLite',
  'server.ts': 'the local Node dev server',
  'server/db.ts': 'the data layer',
  'server/routes.ts': 'the API router',
  'tsconfig.json': 'the TypeScript config used by typecheck',
  'package-lock.json': 'the npm lockfile; Cloudflare installs dependencies from it. A copy pushed from Google AI Studio may not include it - do not delete it',
  'vite.config.ts': 'the frontend build config',
  'scripts/prebuild-guard.mjs': 'this build guard',
  'AGENTS.md': 'the rules for AI coding agents',
  'GEMINI.md': 'the rules for Gemini / AI Studio',
  '.github/workflows/guard.yml': 'the GitHub Actions guard workflow',
  'supabase/migrations/0001_foundation.sql': 'migration 0001',
  'supabase/migrations/0002_branding_and_theme.sql': 'migration 0002',
  'supabase/migrations/0003_payments_and_membership.sql': 'migration 0003',
  'supabase/migrations/0004_lessons_module.sql': 'migration 0004',
  'supabase/migrations/0005_signals_and_notifications.sql': 'migration 0005',
  'supabase/migrations/0006_security_hardening.sql': 'migration 0006',
};
for (const [rel, what] of Object.entries(PROTECTED)) {
  if (!exists(rel)) fail('Missing protected file: ' + rel + ' (' + what + ').', 'Restore it from git: git checkout origin/main -- ' + rel);
}

// ---------------------------------------------------------------- 1b. stale lockfiles / old copies
for (const lf of ['bun.lock', 'bun.lockb', 'yarn.lock', 'pnpm-lock.yaml']) {
  if (exists(lf)) fail('Stale lockfile ' + lf + ' is present. Cloudflare installs from package-lock.json only; a second lockfile means an old copy of the app (e.g. from Google AI Studio) was pushed.', 'Delete ' + lf + ' (git rm ' + lf + ') and make sure package-lock.json is the only lockfile. Pull the latest main from GitHub before editing.');
}
for (const doc of ['AGENTS.md', 'GEMINI.md']) {
  const t = read(doc);
  if (t !== null && !(/wrangler\.toml/.test(t) && /Durable Object/.test(t))) fail(doc + ' has been emptied or rewritten (it must still describe the Worker + Durable Object rules).', 'Restore it from git: git checkout origin/main -- ' + doc);
}
const wf = read('.github/workflows/guard.yml');
if (wf !== null && !/prebuild-guard\.mjs/.test(wf)) fail('.github/workflows/guard.yml no longer runs the build guard.', 'Restore it from git: git checkout origin/main -- .github/workflows/guard.yml');

// ---------------------------------------------------------------- 2. wrangler.toml still wires the Worker
const toml = read('wrangler.toml');
if (toml !== null) {
  const need = [
    [/^\s*name\s*=\s*"xvii-trading-hub"/m, 'name = "xvii-trading-hub"'],
    [/^\s*main\s*=\s*"worker\/index\.ts"/m, 'main = "worker/index.ts"'],
    [/nodejs_compat/, 'compatibility_flags including "nodejs_compat"'],
    [/^\s*"?express"?\s*=\s*"\.\/worker\/express-shim\.ts"/m, '[alias] "express" = "./worker/express-shim.ts"'],
    [/^\s*"?node:sqlite"?\s*=\s*"\.\/worker\/sqlite-shim\.ts"/m, '[alias] "node:sqlite" = "./worker/sqlite-shim.ts"'],
    [/\[assets\][\s\S]*?directory\s*=\s*"\.\/dist"/, '[assets] directory = "./dist"'],
    [/\[\[durable_objects\.bindings\]\][\s\S]*?class_name\s*=\s*"XviiApp"/, 'Durable Object binding class_name = "XviiApp"'],
    [/new_sqlite_classes\s*=\s*\[\s*"XviiApp"\s*\]/, '[[migrations]] new_sqlite_classes = ["XviiApp"]'],
    [/\[triggers\][\s\S]*?crons\s*=/, '[triggers] crons (background jobs)'],
  ];
  for (const [re, label] of need) {
    if (!re.test(toml)) fail('wrangler.toml is broken: missing ' + label + '.', 'Restore wrangler.toml from git: git checkout origin/main -- wrangler.toml');
  }
  const pp = toml.match(/^\s*PAYMENT_PROVIDER\s*=\s*"([^"]*)"/m);
  if (pp && pp[1] !== 'mock') fail('wrangler.toml sets PAYMENT_PROVIDER = "' + pp[1] + '". Payments must stay in mock/sandbox mode until the owner approves live mobile money.', 'Set PAYMENT_PROVIDER = "mock" in wrangler.toml.');
}

// ---------------------------------------------------------------- 3. Worker entry + Durable Object + shims export what is needed
const checks = [
  ['worker/index.ts', [/export\s+class\s+XviiApp\s+extends\s+DurableObject/, 'export class XviiApp extends DurableObject'], [/export\s+default/, 'a default export (fetch/scheduled handler)']],
  ['worker/app.ts', [/export\s+function\s+buildApp/, 'export function buildApp'], [/export\s+async\s+function\s+handleWithApp/, 'export async function handleWithApp']],
  ['worker/express-shim.ts', [/export\s+function\s+Router/, 'export function Router'], [/export\s+async\s+function\s+createContext/, 'export async function createContext'], [/express\.Router\s*=\s*Router/, 'express.Router = Router']],
  ['worker/sqlite-shim.ts', [/export\s+class\s+DatabaseSync/, 'export class DatabaseSync'], [/export\s+function\s+bindSqlStorage/, 'export function bindSqlStorage']],
];
for (const [rel, ...needles] of checks) {
  const src = read(rel);
  if (src === null) continue;
  for (const [re, label] of needles) {
    if (!re.test(src)) fail(rel + ' is broken: ' + label + ' not found.', 'Restore it from git: git checkout origin/main -- ' + rel);
  }
}

// ---------------------------------------------------------------- 4. package.json scripts intact
try {
  const pkg = JSON.parse(read('package.json') || '{}');
  const s = pkg.scripts || {};
  const expect = {
    prebuild: /scripts\/prebuild-guard\.mjs/,
    build: /scripts\/prebuild-guard\.mjs.*vite build/,
    postbuild: /wrangler deploy --dry-run/,
    typecheck: /tsc --noEmit/,
    dev: /tsx server\.ts/,
  };
  for (const dep of ['wrangler', 'typescript', 'vite']) {
    if (!(pkg.devDependencies && pkg.devDependencies[dep]) && !(pkg.dependencies && pkg.dependencies[dep])) fail('package.json no longer lists "' + dep + '" as a dependency (the Cloudflare build needs it).', 'Restore package.json from git.');
  }
  for (const [name, re] of Object.entries(expect)) {
    if (!s[name] || !re.test(s[name])) fail('package.json script "' + name + '" is missing or changed (found: ' + JSON.stringify(s[name] || null) + ').', 'Restore the scripts block in package.json from git.');
  }
} catch (e) {
  fail('package.json cannot be parsed: ' + e.message, 'Restore package.json from git.');
}

// ---------------------------------------------------------------- 5. server imports the Worker can handle
const ALLOWED = new Set([
  'express', 'node:sqlite',
  'node:crypto', 'node:path', 'node:events', 'node:buffer', 'node:util', 'node:stream', 'node:stream/web',
  'node:url', 'node:querystring', 'node:string_decoder', 'node:assert', 'node:timers', 'node:timers/promises',
  'node:fs', // legacy local-disk fallbacks only; do not add new usage
  '@supabase/supabase-js', 'web-push', '@google/genai',
]);
const WORKER_ONLY_ALLOWED = new Set(['cloudflare:workers']);
const NODE_BUILTINS_BAD = /^(node:)?(child_process|worker_threads|net|http|https|http2|tls|dgram|cluster|os|dns|fs\/promises|readline|zlib|vm|v8|inspector|perf_hooks)$/;

function listTs(dir, out = []) {
  if (!exists(dir)) return out;
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) listTs(rel, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}

// server/chat is parked (unfinished) unless something imports it; then it is bundled and must comply.
const chatImported = [...listTs('server'), ...listTs('worker'), 'server.ts']
  .filter((f) => !f.startsWith('server/chat/') && exists(f))
  .some((f) => /['"][^'"]*chat\/(routes|service|filter)(\.ts)?['"]/.test(read(f) || ''));

// server.ts is Node-only (local dev) and not bundled, so it is not scanned. Parked server/chat files are skipped unless something imports them.
const files = [...listTs('server'), ...listTs('worker')].filter((f) => exists(f) && (chatImported || !f.startsWith('server/chat/')));
const importRe = /(?:^|[^\w$.])(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|(?:^|[^\w$.])import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

for (const f of files) {
  const src = (read(f) || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const m of src.matchAll(importRe)) {
    const spec = m[1] || m[2] || m[3];
    if (!spec || spec.startsWith('.') || spec.startsWith('/')) continue;
    if (ALLOWED.has(spec)) continue;
    if (f.startsWith('worker/') && WORKER_ONLY_ALLOWED.has(spec)) continue;
    if (NODE_BUILTINS_BAD.test(spec)) {
      fail(f + ' imports "' + spec + '", which does not work on Cloudflare Workers.', 'Remove this import; use fetch(), Web Crypto or Supabase instead (see AGENTS.md section 3).');
    } else {
      fail(f + ' imports "' + spec + '", which is not on the Worker import allowlist.', 'Use only the supported modules listed in AGENTS.md section 3, or ask the owner before adding a package.');
    }
  }
  // Randomness at module load (top-level const/let/var initialised with crypto.randomBytes/randomUUID) breaks Worker startup.
  for (const line of src.split('\n')) {
    if (/^(export\s+)?(const|let|var)\s+[^=]+=.*\b(crypto\.)?(randomBytes|randomUUID|randomFillSync)\s*\(/.test(line)) {
      fail(f + ' generates random values at module load, which Cloudflare Workers forbid (the Worker would fail to start).', 'Move the random generation inside a function so it runs lazily.');
    }
  }
}

// ---------------------------------------------------------------- 6. typecheck
const tsc = POST ? { status: 0 } : spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsc', '--noEmit'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
if (tsc.status !== 0) {
  fail('Typecheck failed (npm run typecheck):\n' + (tsc.stdout || '') + (tsc.stderr || ''), 'Fix the TypeScript errors above. Do not delete files or exclude folders to silence them.');
}

// ---------------------------------------------------------------- 7. build output (post mode only)
if (POST) {
  const html = read('dist/index.html');
  if (html === null || !/<div id="root"/.test(html)) fail('The frontend build output dist/index.html is missing or invalid; vite build did not run or failed.', 'Run npm run build and fix the errors it prints.');
  const bundle = read('.wrangler/dry-run/index.js');
  if (bundle === null) fail('The Worker bundle (.wrangler/dry-run/index.js) was not produced; the postbuild "wrangler deploy --dry-run" step did not run or failed.', 'Restore the package.json "postbuild" script: wrangler deploy --dry-run --outdir .wrangler/dry-run');
  else if (!/XviiApp/.test(bundle) || !/DatabaseSync/.test(bundle)) fail('The Worker bundle does not contain the Durable Object class XviiApp or the node:sqlite shim.', 'Restore worker/index.ts, worker/sqlite-shim.ts and the [alias] section of wrangler.toml.');
}

// ---------------------------------------------------------------- report
if (errors.length) {
  console.error('\n==================== BUILD GUARD FAILED ====================');
  console.error('The Cloudflare deployment was NOT updated; the last good version stays live.\n');
  errors.forEach((e, i) => console.error((i + 1) + '. ' + e + '\n'));
  console.error('Rules: AGENTS.md / GEMINI.md');
  console.error('============================================================\n');
  process.exit(1);
}
console.log('[build-guard' + (POST ? ' --post' : '') + '] OK: protected files present, no stale lockfiles, wrangler.toml wired, package scripts intact, ' + files.length + ' server/worker files use supported imports, ' + (POST ? 'dist + Worker bundle verified.' : 'typecheck passed.') + (chatImported ? '' : ' (server/chat is parked and not bundled)'));
