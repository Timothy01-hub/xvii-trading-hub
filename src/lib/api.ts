// Session bearer token kept strictly in JS memory (never localStorage/sessionStorage)
let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

function computeDeviceFingerprint(): string {
  try {
    const raw = [
      navigator.userAgent,
      navigator.language,
      `${screen.width}x${screen.height}`,
      Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    ].join('|');
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i += 1) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `fp_${(hash >>> 0).toString(16)}`;
  } catch {
    return 'fp_unknown';
  }
}

const DEVICE_FINGERPRINT = computeDeviceFingerprint();

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function apiFetch<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
    retries?: number;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const maxAttempts = options.retries ?? (method === 'GET' ? 3 : 2);
  const idempotencyKey =
    options.idempotencyKey || (method === 'POST' || method === 'PUT' ? createIdempotencyKey() : undefined);

  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const headers: Record<string, string> = {
        'X-Device-Fingerprint': DEVICE_FINGERPRINT,
      };
      if (memoryToken) {
        headers['Authorization'] = `Bearer ${memoryToken}`;
      }
      if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      if (idempotencyKey) {
        headers['X-Idempotency-Key'] = idempotencyKey;
      }

      const response = await fetch(path, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });

      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = {};
      }

      if (!response.ok) {
        const friendly =
          typeof parsed.error === 'string' && parsed.error
            ? parsed.error
            : 'Unable to complete this request right now. Please try again.';
        const err = new ApiError(friendly, response.status, typeof parsed.code === 'string' ? parsed.code : undefined);
        // Do not retry 4xx client errors
        if (response.status >= 400 && response.status < 500) {
          throw err;
        }
        lastError = err;
      } else {
        return parsed as T;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        throw err;
      }
      lastError = err;
    }

    if (attempt < maxAttempts - 1) {
      const delay = 300 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  if (lastError instanceof ApiError) {
    throw lastError;
  }
  throw new ApiError('Network connection interrupted. Please check your connection and try again.', 0);
}

export function reportClientError(moduleName: string, err: unknown, context: Record<string, unknown> = {}): void {
  const message = err instanceof Error ? err.message : String(err);
  const stackTrace = err instanceof Error ? err.stack || null : null;
  fetch('/api/errors/report', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(memoryToken ? { Authorization: `Bearer ${memoryToken}` } : {}),
    },
    body: JSON.stringify({
      module: moduleName,
      message,
      stackTrace,
      context,
    }),
  }).catch(() => {
    // Error reporting must fail silently
  });
}

// Client-side validation mirroring server rules
export const clientValidators = {
  isPhoneValid(raw: string): boolean {
    const cleaned = raw.trim().replace(/[\s\-()]/g, '');
    return /^(\+?260|0)[579]\d{8}$/.test(cleaned) || /^\+[1-9]\d{7,14}$/.test(cleaned);
  },
  validateMobileMoney(raw: string, method: 'airtel_money' | 'mtn_money'): string | null {
    let cleaned = raw.trim().replace(/[\s\-()]/g, '');
    if (/^0[579]\d{8}$/.test(cleaned)) cleaned = `+260${cleaned.slice(1)}`;
    else if (/^260[579]\d{8}$/.test(cleaned)) cleaned = `+${cleaned}`;

    if (!/^\+260[579]\d{8}$/.test(cleaned)) {
      return 'Enter a valid 10-digit Zambian mobile money number (e.g. 0971234567).';
    }
    const prefix = cleaned.slice(4, 6);
    if (method === 'airtel_money' && !['97', '77', '57'].includes(prefix)) {
      return 'Airtel Money numbers start with 097, 077, or 057.';
    }
    if (method === 'mtn_money' && !['96', '76', '56'].includes(prefix)) {
      return 'MTN Mobile Money numbers start with 096, 076, or 056.';
    }
    return null;
  },
  isEmailValid(raw: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
  },
  isNrcValid(raw: string): boolean {
    return /^\d{6}\/\d{2}\/\d$/.test(raw.trim());
  },
  isPasswordValid(raw: string): boolean {
    return raw.length >= 8;
  },
};

export function openPaymentStatusStream(
  paymentId: string,
  onEvent: (payload: Record<string, unknown>) => void,
  onClosed?: () => void
): () => void {
  const controller = new AbortController();

  (async () => {
    try {
      const headers: Record<string, string> = {
        'X-Device-Fingerprint': DEVICE_FINGERPRINT,
      };
      if (memoryToken) headers['Authorization'] = `Bearer ${memoryToken}`;

      const resp = await fetch(`/api/payments/${encodeURIComponent(paymentId)}/stream`, {
        headers,
        signal: controller.signal,
      });

      if (!resp.ok || !resp.body) {
        onClosed?.();
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';
        for (const chunk of chunks) {
          const line = chunk
            .split('\n')
            .find((l) => l.startsWith('data: '));
          if (line) {
            try {
              const parsed = JSON.parse(line.slice(6)) as Record<string, unknown>;
              onEvent(parsed);
            } catch {
              // ignore malformed SSE packet
            }
          }
        }
      }
      onClosed?.();
    } catch {
      if (!controller.signal.aborted) {
        onClosed?.();
      }
    }
  })();

  return () => controller.abort();
}

export async function downloadAuthenticatedCsv(path: string, filename: string): Promise<void> {
  const headers: Record<string, string> = {
    'X-Device-Fingerprint': DEVICE_FINGERPRINT,
  };
  if (memoryToken) headers['Authorization'] = `Bearer ${memoryToken}`;
  const resp = await fetch(path, { headers });
  if (!resp.ok) {
    throw new ApiError('Unable to export CSV report.', resp.status);
  }
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function openSignalsRealtimeStream(
  onEvent: Parameters<typeof openRealtimeStream>[1],
  onConnectionState?: (connected: boolean) => void
): () => void {
  return openRealtimeStream('/api/signals/stream', onEvent, onConnectionState);
}

/** Authenticated SSE reader with exponential-backoff reconnect and ?since= catch-up (signals, chat). */
export function openRealtimeStream(
  streamPath: string,
  onEvent: (event: {
    type: string;
    serverNow?: string;
    payload?: Record<string, unknown>;
    missedCatchUp?: { notifications: number; signals: number; alerts: number };
  }) => void,
  onConnectionState?: (connected: boolean) => void
): () => void {
  let aborted = false;
  let controller = new AbortController();
  let lastSeenIso = '';
  let attempt = 0;

  const connect = async () => {
    while (!aborted) {
      controller = new AbortController();
      try {
        const headers: Record<string, string> = {
          'X-Device-Fingerprint': DEVICE_FINGERPRINT,
        };
        if (memoryToken) headers['Authorization'] = `Bearer ${memoryToken}`;
        const qs = lastSeenIso ? `?since=${encodeURIComponent(lastSeenIso)}` : '';

        const resp = await fetch(`${streamPath}${qs}`, {
          headers,
          signal: controller.signal,
        });

        if (!resp.ok || !resp.body) {
          throw new Error(`Stream unavailable (${resp.status})`);
        }

        attempt = 0;
        onConnectionState?.(true);

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() || '';
          for (const chunk of chunks) {
            const line = chunk.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            try {
              const parsed = JSON.parse(line.slice(6)) as {
                type: string;
                serverNow?: string;
                payload?: Record<string, unknown>;
                missedCatchUp?: { notifications: number; signals: number; alerts: number };
              };
              if (parsed.serverNow) lastSeenIso = parsed.serverNow;
              onEvent(parsed);
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      } catch {
        onConnectionState?.(false);
      }

      if (aborted) break;
      const delayMs = Math.min(30_000, 1000 * Math.pow(2, attempt));
      attempt += 1;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  };

  connect();

  return () => {
    aborted = true;
    controller.abort();
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function subscribeCurrentDeviceToWebPush(vapidPublicKey: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { ok: false, error: 'Push notifications are not supported in this browser.' };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      error:
        permission === 'denied'
          ? 'Notification permission is currently blocked in browser settings.'
          : 'Notification permission prompt was dismissed.',
    };
  }

  const reg = await navigator.serviceWorker.ready;
  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey as unknown as BufferSource,
    });
  }

  const ua = navigator.userAgent.toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua);
  const isAndroid = /android/.test(ua);
  const platform = isIOS ? 'ios' : isAndroid ? 'android' : 'desktop';
  const deviceLabel = isIOS
    ? 'iPhone / iPad PWA'
    : isAndroid
      ? 'Android Chrome / PWA'
      : 'Desktop Browser';

  await apiFetch('/api/notifications/push-subscribe', {
    method: 'POST',
    body: {
      subscription: subscription.toJSON(),
      deviceLabel,
      platform,
    },
  });

  return { ok: true };
}

export function playNotificationChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
  } catch {
    // Ignore autoplay restriction errors gracefully
  }
}


