/*
 * Minimal Express-compatible router for Cloudflare Workers / Durable Objects.
 * wrangler.toml aliases the 'express' import to this file for the Worker build,
 * so server/** keeps its Express-style code unchanged (Node dev still uses real Express).
 * Supports: Router()/use/get/post/put/patch/delete/all, :params, nested routers,
 * error middleware (4 args), req.body/params/query/header()/headers/ip/on('close'),
 * res.status/json/send/end/type/setHeader/write/flushHeaders/writeHead/sendFile.
 */
import fs from 'node:fs';

type Handler = (...args: any[]) => any;
interface Layer { method: string | null; path: string; end: boolean; fn: Handler; }

const compiled = new Map<string, { re: RegExp; keys: string[] }>();
function compile(path: string, end: boolean) {
  const cacheKey = (end ? 'E' : 'P') + path;
  const hit = compiled.get(cacheKey);
  if (hit) return hit;
  const keys: string[] = [];
  let out: { re: RegExp; keys: string[] };
  if (path === '*' || path === '/*') {
    out = { re: /^(.*)$/, keys: ['0'] };
  } else {
    const src = path
      .replace(/\/+$/, '')
      .replace(/[.+?^$\{}()|[\]\\]/g, (c) => '\\' + c)
      .replace(/\*/g, '(.*)')
      .replace(/:([A-Za-z0-9_]+)/g, (_m, k) => { keys.push(k); return '([^/]+?)'; });
    out = { re: new RegExp('^' + src + (end ? '/?$' : '(?=/|$)'), 'i'), keys };
  }
  compiled.set(cacheKey, out);
  return out;
}

function matchLayer(layer: Layer, method: string, pathname: string) {
  if (layer.method && layer.method !== method && !(layer.method === 'GET' && method === 'HEAD')) return null;
  if (!layer.end && (layer.path === '/' || layer.path === '')) return { params: {}, matched: '' };
  const { re, keys } = compile(layer.path, layer.end);
  const m = re.exec(pathname);
  if (!m) return null;
  const params: Record<string, string> = {};
  keys.forEach((k, i) => { const v = m[i + 1]; if (v !== undefined) { try { params[k] = decodeURIComponent(v); } catch { params[k] = v; } } });
  return { params, matched: layer.end ? pathname : m[0] };
}

export function Router(): any {
  const stack: Layer[] = [];
  const router: any = function (req: any, res: any, next: Handler) { router.handle(req, res, next); };
  const add = (method: string | null, end: boolean) => (path: any, ...fns: any[]) => {
    if (typeof path !== 'string') { fns.unshift(path); path = '/'; }
    for (const fn of fns.flat(Infinity)) stack.push({ method, path, end, fn });
    return router;
  };
  router.use = add(null, false);
  router.all = add(null, true);
  for (const m of ['get', 'post', 'put', 'patch', 'delete', 'options', 'head']) router[m] = add(m.toUpperCase(), true);
  router.handle = function (req: any, res: any, out: Handler) {
    let idx = 0;
    const baseUrl = req.baseUrl || '';
    const url = req.url;
    const next = (err?: any) => {
      req.baseUrl = baseUrl; req.url = url;
      if (err === 'router') { out(); return; }
      if (res.finished) return;
      while (idx < stack.length) {
        const layer = stack[idx++];
        const pathname = (req.url || '/').split('?')[0] || '/';
        const m = matchLayer(layer, req.method, pathname);
        if (!m) continue;
        const isErrorHandler = layer.fn.length === 4;
        if (err ? !isErrorHandler : isErrorHandler) continue;
        req.params = { ...m.params };
        if (!layer.end && m.matched) {
          req.baseUrl = baseUrl + m.matched;
          req.url = req.url.slice(m.matched.length) || '/';
          if (!req.url.startsWith('/')) req.url = '/' + req.url;
        }
        try {
          const r = err ? layer.fn(err, req, res, next) : layer.fn(req, res, next);
          if (r && typeof r.then === 'function') r.catch((e: any) => next(e));
        } catch (e) {
          next(e);
        }
        return;
      }
      out(err);
    };
    next();
  };
  return router;
}

function express(): any { const app = Router(); app.set = () => app; return app; }
express.Router = Router;
express.json = () => (_req: any, _res: any, next: Handler) => next();
express.static = () => (_req: any, _res: any, next: Handler) => next();
export default express;
export type Request = any; export type Response = any; export type NextFunction = any;

const STATUS_TEXT: Record<number, string> = { 200: 'OK', 201: 'Created', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error' };

/** Builds Express-like req/res objects from a fetch Request; responsePromise resolves to the fetch Response. */
export async function createContext(request: any) {
  const u = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((v: string, k: string) => { headers[k.toLowerCase()] = v; });
  let body: any = {};
  const ct = headers['content-type'] || '';
  const method = String(request.method).toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const text = await request.text();
    if (text.length > 18 * 1024 * 1024) {
      return { tooLarge: true as const };
    }
    if (ct.includes('application/json')) {
      try { body = text ? JSON.parse(text) : {}; } catch { return { badJson: true as const }; }
    } else if (ct.includes('application/x-www-form-urlencoded')) {
      body = Object.fromEntries(new URLSearchParams(text));
    }
  }
  const query: Record<string, any> = {};
  u.searchParams.forEach((v, k) => {
    if (k in query) query[k] = ([] as string[]).concat(query[k], v); else query[k] = v;
  });
  const closeListeners: Handler[] = [];
  const fireClose = () => { while (closeListeners.length) { try { closeListeners.shift()!(); } catch {} } };
  request.signal?.addEventListener?.('abort', fireClose);
  const ip = headers['cf-connecting-ip'] || headers['x-forwarded-for']?.split(',')[0]?.trim() || '0.0.0.0';
  const req: any = {
    method, url: u.pathname + u.search, originalUrl: u.pathname + u.search, path: u.pathname, baseUrl: '',
    headers, body, query, params: {}, ip, ips: [ip], protocol: 'https', secure: true, hostname: u.hostname,
    socket: { remoteAddress: ip }, connection: { remoteAddress: ip },
    header(name: string) { return headers[name.toLowerCase()]; },
    get(name: string) { return headers[name.toLowerCase()]; },
    on(ev: string, fn: Handler) { if (ev === 'close' || ev === 'aborted') closeListeners.push(fn); return req; },
  };

  let resolveResponse!: (r: Response) => void;
  const responsePromise = new Promise<Response>((r) => { resolveResponse = r; });
  const outHeaders = new Headers();
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  const enc = new TextEncoder();
  const res: any = {
    statusCode: 200, headersSent: false, finished: false, locals: {},
    status(code: number) { res.statusCode = code; return res; },
    sendStatus(code: number) { res.statusCode = code; return res.send(STATUS_TEXT[code] || String(code)); },
    setHeader(k: string, v: any) { outHeaders.set(k, Array.isArray(v) ? v.join(', ') : String(v)); return res; },
    set(k: any, v?: any) { if (typeof k === 'object') { for (const [a, b] of Object.entries(k)) res.setHeader(a, b); } else res.setHeader(k, v); return res; },
    header(k: string, v: any) { return res.setHeader(k, v); },
    getHeader(k: string) { return outHeaders.get(k); },
    removeHeader(k: string) { outHeaders.delete(k); },
    type(t: string) { res.setHeader('Content-Type', t.includes('/') ? t : t === 'json' ? 'application/json' : t === 'html' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8'); return res; },
    writeHead(code: number, h?: Record<string, any>) { res.statusCode = code; if (h) for (const [a, b] of Object.entries(h)) res.setHeader(a, b); res.flushHeaders(); return res; },
    flushHeaders() {
      if (res.headersSent) return;
      const ts = new TransformStream<Uint8Array, Uint8Array>();
      writer = ts.writable.getWriter();
      res.headersSent = true;
      resolveResponse(new Response(ts.readable, { status: res.statusCode, headers: outHeaders }));
    },
    write(chunk: any) {
      if (!res.headersSent) res.flushHeaders();
      if (!writer || res.finished) return false;
      const data = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
      writer.write(data).catch(() => { res.finished = true; fireClose(); });
      return true;
    },
    end(chunk?: any) {
      if (res.finished) return res;
      if (writer) {
        if (chunk) res.write(chunk);
        res.finished = true;
        writer.close().catch(() => {});
        fireClose();
        return res;
      }
      res.finished = true; res.headersSent = true;
      const noBody = res.statusCode === 204 || res.statusCode === 304 || method === 'HEAD';
      resolveResponse(new Response(noBody ? null : chunk ?? null, { status: res.statusCode, headers: outHeaders }));
      return res;
    },
    send(b: any) {
      if (b !== null && typeof b === 'object' && !(b instanceof Uint8Array) && !(b instanceof ArrayBuffer)) return res.json(b);
      if (!outHeaders.has('Content-Type')) res.type(typeof b === 'string' ? 'text/html; charset=utf-8' : 'application/octet-stream');
      return res.end(b);
    },
    json(obj: any) {
      if (!outHeaders.has('Content-Type')) outHeaders.set('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify(obj));
    },
    sendFile(p: string) {
      try { const buf = fs.readFileSync(p); return res.end(buf); }
      catch { res.statusCode = 404; return res.json({ error: 'File not found.' }); }
    },
    on() { return res; }, once() { return res; },
  };
  return { req, res, responsePromise };
}
