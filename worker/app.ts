/*
 * Worker port of server.ts: same middleware order, decoys, health check, API router and
 * error handler, built on the Express-compatible shim (wrangler aliases 'express').
 */
import express, { createContext } from './express-shim';
import { createFoundationRouter } from '../server/routes.ts';
import { extractClientContext, logErrorToDb, recordAttackAndMaybeBlock } from '../server/security.ts';

export const DECOY_PATHS = ['/admin-login', '/wp-admin', '/wp-login.php', '/administrator'];

export function buildApp(healthDeep: () => Promise<Record<string, unknown>>) {
  const app = express();

  app.use((_req: any, res: any, next: any) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    next();
  });

  for (const fp of DECOY_PATHS) {
    app.all(fp, (req: any, res: any) => {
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
        alertTitle: 'Fake admin login route probed: ' + fp,
      });
      res.status(404).type('text/plain').send('Not Found');
    });
  }

  app.get('/api/health', (_req: any, res: any) => {
    res.json({ ok: true });
  });

  // Extra (Worker only): checks the Durable Object SQLite database and Supabase reachability
  app.get('/api/health/deep', async (_req: any, res: any) => {
    const result = await healthDeep();
    res.status(result.ok ? 200 : 503).json(result);
  });

  app.use('/api', createFoundationRouter());

  app.use((err: any, req: any, res: any, _next: any) => {
    logErrorToDb('server.express', 'fatal', err?.message || 'Unhandled server error', err?.stack || null, {
      path: req.originalUrl,
      method: req.method,
    });
    if (!res.finished) res.status(500).json({ error: 'Something went wrong on our side. Please try again shortly.' });
  });

  return app;
}

export async function handleWithApp(app: any, request: Request): Promise<Response> {
  const ctx = await createContext(request);
  if ('tooLarge' in ctx) return Response.json({ error: 'Request body too large.' }, { status: 413 });
  if ('badJson' in ctx) return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
  const { req, res, responsePromise } = ctx;
  app.handle(req, res, (err?: any) => {
    if (res.finished) return;
    if (err) {
      logErrorToDb('server.express', 'fatal', err?.message || 'Unhandled server error', err?.stack || null, { path: req.originalUrl, method: req.method });
      res.status(500).json({ error: 'Something went wrong on our side. Please try again shortly.' });
    } else {
      res.status(404).json({ error: 'Not found.' });
    }
  });
  return responsePromise;
}
