/* eslint-disable no-restricted-globals */

interface SWExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface SWFetchEvent extends Event {
  request: Request;
  respondWith(response: Promise<Response> | Response): void;
}

interface SWPushMessageData {
  json(): unknown;
  text(): string;
}

interface SWPushEvent extends SWExtendableEvent {
  data?: SWPushMessageData | null;
}

interface SWNotification {
  data?: Record<string, unknown>;
  close(): void;
}

interface SWNotificationEvent extends SWExtendableEvent {
  notification: SWNotification;
  action?: string;
}

interface SWClient {
  url: string;
  focused?: boolean;
  focus(): Promise<SWClient>;
  navigate?(url: string): Promise<SWClient | null>;
}

interface SWScope {
  location: Location;
  registration: {
    showNotification(title: string, options?: NotificationOptions): Promise<void>;
  };
  clients: {
    matchAll(options?: { type?: string; includeUncontrolled?: boolean }): Promise<SWClient[]>;
    openWindow(url: string): Promise<SWClient | null>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: SWExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: SWFetchEvent) => void): void;
  addEventListener(type: 'push', listener: (event: SWPushEvent) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: SWNotificationEvent) => void): void;
}

const sw = self as unknown as SWScope;
const CACHE_NAME = 'xvii-trading-hub-shell-v1';

sw.addEventListener('install', (event) => {
  event.waitUntil(sw.skipWaiting());
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      } catch {
        // ignore cache cleanup error
      }
      await sw.clients.claim();
    })()
  );
});

// Network-only bypass for /api/ and SSE streams; light network-first caching for static assets
sw.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== sw.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/admin-login') ||
    url.pathname.startsWith('/wp-admin') ||
    /\.mp4$/i.test(url.pathname) ||
    event.request.headers.has('range')
  ) {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(async () => {
        const cached = await caches.match('/');
        return cached || Response.error();
      })
    );
    return;
  }

  if (/\.(?:png|svg|ico|webp|woff2?|css|js)$/i.test(url.pathname)) {
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(async () => {
          const cached = await caches.match(event.request);
          return cached || Response.error();
        })
    );
  }
});

sw.addEventListener('push', (event) => {
  let payload: {
    title?: string;
    body?: string;
    category?: string;
    deepLinkTab?: string;
    deepLinkId?: string;
    notificationId?: string;
    requireInteraction?: boolean;
  } = {};

  try {
    if (event.data) {
      payload = event.data.json() as typeof payload;
    }
  } catch {
    payload = { body: event.data?.text() || 'New update available.' };
  }

  const title = payload.title || 'XVII Trading Hub';
  const options: NotificationOptions = {
    body: payload.body || 'Tap to view in XVII Trading Hub.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: payload.notificationId || payload.deepLinkId || `xvii-${payload.category || 'alert'}`,
    requireInteraction: Boolean(payload.requireInteraction),
    data: {
      url: `/?tab=${encodeURIComponent(payload.deepLinkTab || 'signals')}${
        payload.deepLinkId ? `&item=${encodeURIComponent(payload.deepLinkId)}` : ''
      }`,
      notificationId: payload.notificationId || null,
      deepLinkTab: payload.deepLinkTab || 'signals',
      deepLinkId: payload.deepLinkId || null,
    },
  };

  event.waitUntil(sw.registration.showNotification(title, options));
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification.data || {}) as { url?: string };
  const targetUrl = data.url || '/?tab=signals';

  event.waitUntil(
    (async () => {
      const clientList = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if ('focus' in client) {
          await client.focus();
          if (client.navigate) {
            await client.navigate(targetUrl).catch(() => null);
          }
          return;
        }
      }
      await sw.clients.openWindow(targetUrl);
    })()
  );
});
