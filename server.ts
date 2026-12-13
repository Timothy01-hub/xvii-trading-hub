import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { initDatabase } from './server/db.ts';
import { createFoundationRouter } from './server/routes.ts';
import { runDailySubscriptionCheckJob, runReconciliationJob } from './server/payments/service.ts';
import { runChatRetentionCleanup } from './server/chat/service.ts';
import { publishDueScheduledCourses } from './server/lessons/service.ts';
import { runSignalsBackgroundJobs } from './server/signals/service.ts';
import { extractClientContext, logErrorToDb, recordAttackAndMaybeBlock } from './server/security.ts';

async function startServer() {
  initDatabase();

  // Background payment reconciliation, scheduled courses, signals 10s cancel-window push fan-out & alerts, and subscription checks
  setTimeout(() => {
    try {
      runDailySubscriptionCheckJob();
      publishDueScheduledCourses();
      runSignalsBackgroundJobs();
    } catch {
      // isolated scheduler error handling
    }
  }, 5_000);

  setInterval(() => {
    runSignalsBackgroundJobs();
  }, 5_000);

  setInterval(() => {
    try {
      publishDueScheduledCourses();
    } catch (err) {
      logErrorToDb('scheduler.lessons_publish', 'warn', String(err), null, {});
    }
    runReconciliationJob().catch((err) => {
      logErrorToDb('scheduler.reconcile', 'warn', String(err), null, {});
    });
  }, 60_000);

  setInterval(() => {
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
  }, 6 * 3600_000);

  const app = express();
  const PORT = 3000;

  if (process.env.TRUST_CLOUDFLARE_PROXY === 'true') {
    app.set('trust proxy', true);
  }

  // Cloudflare-friendly security headers
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    next();
  });

  app.use(express.json({ limit: '18mb' }));

  // Decoy fake admin login routes (outside /api so automated scanners hit them)
  const fakeAdminPaths = ['/admin-login', '/wp-admin', '/wp-login.php', '/administrator'];
  for (const fp of fakeAdminPaths) {
    app.all(fp, (req: Request, res: Response) => {
      const ctx = extractClientContext(req);
      recordAttackAndMaybeBlock({
        ipAddress: ctx.ip,
        deviceFingerprint: ctx.deviceFingerprint,
        userAgent: ctx.userAgent,
        endpoint: req.originalUrl,
        method: req.method,
        ruleTriggered: 'decoy_admin_route',
        severity: 'critical',
        autoBlockMinutes: 1440,
        alertTitle: `Fake admin login route probed: ${fp}`,
      });
      res.status(404).type('text/plain').send('Not Found');
    });
  }

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.use('/api', createFoundationRouter());

  // Global backend error handler (never leaks raw stack traces to clients)
  app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    logErrorToDb('server.express', 'fatal', err.message || 'Unhandled server error', err.stack || null, {
      path: req.originalUrl,
      method: req.method,
    });
    res.status(500).json({ error: 'Something went wrong on our side. Please try again shortly.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`XVII Trading Hub server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
