/*
 * Cloudflare Worker entry for XVII Trading Hub.
 *  - Static frontend (vite build -> dist/) is served by Workers Static Assets (SPA fallback).
 *  - /api/* and decoy admin routes go to a single Durable Object (XviiApp) that runs the
 *    original Express-style server code on the Durable Object's built-in SQLite storage.
 *  - Background jobs that server.ts ran with setInterval run from a Cron Trigger + DO alarm.
 */
import { DurableObject } from 'cloudflare:workers';
import { bindSqlStorage } from './sqlite-shim';
import { buildApp, handleWithApp, DECOY_PATHS } from './app';
import { db, initDatabase } from '../server/db.ts';
import { runDailySubscriptionCheckJob, runReconciliationJob } from '../server/payments/service.ts';
import { publishDueScheduledCourses } from '../server/lessons/service.ts';
import { runSignalsBackgroundJobs } from '../server/signals/service.ts';
import { logErrorToDb } from '../server/security.ts';
import { runChatRetentionCleanup } from '../server/chat/service.ts';

interface Env {
  APP: DurableObjectNamespace<XviiApp>;
  ASSETS: Fetcher;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  AI?: { run: (model: string, input: Record<string, unknown>) => Promise<{ response?: string }> };
}

const SIGNALS_EVERY_MS = 5_000;
const MINUTE_JOBS_EVERY_MS = 60_000;
const DAILY_CHECK_EVERY_MS = 6 * 3600_000;
const ALARM_KEEPALIVE_MS = 5 * 60_000; // keep the 5s signals loop running for 5 minutes after the last activity

export class XviiApp extends DurableObject<Env> {
  private app: any;
  private lastSignals = 0;
  private lastMinuteJobs = 0;
  private lastActivity = Date.now();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    bindSqlStorage(ctx.storage as any);
    (globalThis as any).__XVII_WORKERS_AI = env.AI;
    ctx.blockConcurrencyWhile(async () => {
      initDatabase();
      this.app = buildApp(() => this.healthDeep());
    });
  }

  private async healthDeep(): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = { ok: false, runtime: 'cloudflare-worker+durable-object' };
    try {
      const row = db.prepare('SELECT COUNT(*) AS n FROM roles').get() as { n: number };
      out.database = { ok: true, engine: 'durable-object-sqlite', roles: row.n };
    } catch (e) {
      out.database = { ok: false, error: String(e) };
    }
    const url = this.env.SUPABASE_URL;
    const key = this.env.SUPABASE_ANON_KEY;
    if (url && key) {
      try {
        const r = await fetch(url + '/rest/v1/plans?select=slug&limit=1', { headers: { apikey: key, Authorization: 'Bearer ' + key } });
        out.supabase = { ok: r.ok, status: r.status, url, serviceRoleConfigured: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY) };
      } catch (e) {
        out.supabase = { ok: false, error: String(e) };
      }
    } else {
      out.supabase = { ok: false, error: 'SUPABASE_URL / SUPABASE_ANON_KEY not set' };
    }
    out.ok = Boolean((out.database as any)?.ok && (out.supabase as any)?.ok);
    return out;
  }

  private runSignals(now: number) {
    if (now - this.lastSignals < SIGNALS_EVERY_MS) return;
    this.lastSignals = now;
    try {
      runSignalsBackgroundJobs();
    } catch (err) {
      logErrorToDb('scheduler.signals', 'warn', String(err), null, {});
    }
  }

  /** Same jobs server.ts ran on intervals (60s lessons + reconcile, 6h daily subscription check). */
  async runJobs(force = false): Promise<void> {
    const now = Date.now();
    this.runSignals(now);
    if (force || now - this.lastMinuteJobs >= MINUTE_JOBS_EVERY_MS) {
      this.lastMinuteJobs = now;
      try {
        publishDueScheduledCourses();
      } catch (err) {
        logErrorToDb('scheduler.lessons_publish', 'warn', String(err), null, {});
      }
      await runReconciliationJob().catch((err) => {
        logErrorToDb('scheduler.reconcile', 'warn', String(err), null, {});
      });
      const lastDaily = Number((await this.ctx.storage.get('lastDailyCheck')) || 0);
      if (now - lastDaily >= DAILY_CHECK_EVERY_MS) {
        await this.ctx.storage.put('lastDailyCheck', now);
        try {
          runDailySubscriptionCheckJob();
        } catch (err) {
          logErrorToDb('scheduler.daily_sub', 'warn', String(err), null, {});
        }
        try {
          runChatRetentionCleanup();
        } catch (err) {
          logErrorToDb('scheduler.chat_retention', 'warn', String(err), null, {});
        }
      }
    }
  }

  private async ensureAlarm() {
    const current = await this.ctx.storage.getAlarm();
    if (current == null) await this.ctx.storage.setAlarm(Date.now() + SIGNALS_EVERY_MS);
  }

  async alarm(): Promise<void> {
    await this.runJobs();
    if (Date.now() - this.lastActivity < ALARM_KEEPALIVE_MS) {
      await this.ctx.storage.setAlarm(Date.now() + SIGNALS_EVERY_MS);
    }
  }

  async fetch(request: Request): Promise<Response> {
    this.lastActivity = Date.now();
    this.ctx.waitUntil(this.ensureAlarm().catch(() => {}));
    this.runSignals(Date.now());
    return handleWithApp(this.app, request);
  }
}

const HIDDEN_PRIVILEGED_PREFIXES = ['/admin', '/superadmin', '/dev', '/developer'];
const PRIVATE_DESK_PATH = '/xvii-desk-5b4n8k';

function normalizePath(pathname: string): string {
  let p = pathname.toLowerCase();
  try {
    p = decodeURIComponent(p);
  } catch {
    // keep raw path if it is not valid percent-encoding
  }
  return p.replace(/\/{2,}/g, '/');
}

function isHiddenPrivilegedPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return HIDDEN_PRIVILEGED_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

function isPrivateDeskPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return p === PRIVATE_DESK_PATH || p.startsWith(PRIVATE_DESK_PATH + '/');
}

function appStub(env: Env) {
  return env.APP.get(env.APP.idFromName('xvii-main'), { locationHint: 'afr' });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/') || DECOY_PATHS.includes(url.pathname)) {
      return appStub(env).fetch(request);
    }

    // Obvious privileged paths are hidden from scanners and bots: always a clean 404.
    if (isHiddenPrivilegedPath(url.pathname)) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      });
    }

    // Private Admin & Developer desk entry: serve the SPA shell, excluded from search indexing.
    if (isPrivateDeskPath(url.pathname)) {
      const assetResponse = await env.ASSETS.fetch(request);
      const headers = new Headers(assetResponse.headers);
      headers.set('X-Robots-Tag', 'noindex, nofollow');
      headers.set('Cache-Control', 'no-store');
      return new Response(assetResponse.body, { status: assetResponse.status, statusText: assetResponse.statusText, headers });
    }

    return env.ASSETS.fetch(request);
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(appStub(env).runJobs());
  },
} satisfies ExportedHandler<Env>;
