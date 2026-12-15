import { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { extractBundleSrc, getLoadedBundleSrc } from '../lib/app-version';

const UPDATE_CHECK_INTERVAL_MS = 30 * 60_000;
const AUTO_RELOAD_COOLDOWN_MS = 2 * 60_000;
const JUST_OPENED_WINDOW_MS = 20_000;
const AUTO_RELOAD_STORAGE_KEY = 'xvii_last_auto_reload_at';

export function UpdatePrompt() {
  const [updateReady, setUpdateReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const reloadingRef = useRef(false);
  const openedAtRef = useRef(Date.now());

  const triggerReload = () => {
    if (reloadingRef.current) return;
    reloadingRef.current = true;
    try {
      window.location.reload();
    } catch {
      reloadingRef.current = false;
    }
  };

  useEffect(() => {
    let mounted = true;
    const hasSw = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
    let hadController = hasSw ? Boolean(navigator.serviceWorker.controller) : false;

    const handleVersionDetected = () => {
      if (!mounted) return;
      if (document.visibilityState === 'hidden' || Date.now() - openedAtRef.current < JUST_OPENED_WINDOW_MS) {
        try {
          const lastRaw = window.sessionStorage.getItem(AUTO_RELOAD_STORAGE_KEY);
          const lastMs = lastRaw ? Number(lastRaw) : 0;
          const now = Date.now();
          if (!Number.isFinite(lastMs) || now - lastMs >= AUTO_RELOAD_COOLDOWN_MS) {
            window.sessionStorage.setItem(AUTO_RELOAD_STORAGE_KEY, String(now));
            triggerReload();
            return;
          }
        } catch {
          // Storage unavailable: skip auto-reload and fall back to banner
        }
      }
      setUpdateReady(true);
      setDismissed(false);
    };

    const checkServiceWorkerUpdate = async () => {
      try {
        if (!hasSw || navigator.onLine === false) return;
        const reg =
          (await navigator.serviceWorker.getRegistration('/')) ||
          (await navigator.serviceWorker.getRegistration()) ||
          (await navigator.serviceWorker.ready);
        if (mounted && reg) {
          await reg.update();
        }
      } catch {
        // Ignore offline or update check errors
      }
    };

    const checkBundleVersion = async () => {
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        const loadedSrc = getLoadedBundleSrc();
        if (!loadedSrc) return;
        const resp = await fetch(`/?v=${Date.now()}`, { cache: 'no-store' });
        if (!resp.ok) return;
        const html = await resp.text();
        const latestSrc = extractBundleSrc(html);
        if (latestSrc && latestSrc !== loadedSrc) {
          handleVersionDetected();
        }
      } catch {
        // Ignore offline, fetch, or parse errors
      }
    };

    const checkForUpdate = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (mounted) {
        setDismissed(false);
      }
      await Promise.all([checkServiceWorkerUpdate(), checkBundleVersion()]);
    };

    const onControllerChange = () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      handleVersionDetected();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        openedAtRef.current = Date.now();
        void checkForUpdate();
      }
    };

    if (hasSw) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    const intervalId = window.setInterval(() => {
      void checkForUpdate();
    }, UPDATE_CHECK_INTERVAL_MS);

    void checkForUpdate();

    return () => {
      mounted = false;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (hasSw) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
    };
  }, []);

  if (!updateReady || dismissed) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed left-4 right-4 sm:left-auto sm:right-6 bottom-[calc(72px+env(safe-area-inset-bottom,0px))] md:bottom-[calc(16px+env(safe-area-inset-bottom,0px))] z-50 sm:max-w-sm bg-[var(--bg-surface)] border border-[var(--accent-border)] text-[var(--text-primary)] shadow-lg rounded-xl p-3.5 flex items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <RefreshCw className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
        <p className="text-xs sm:text-sm font-medium text-[var(--text-primary)] truncate">
          A new version is ready
        </p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={triggerReload}
          className="px-3 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-xs font-medium hover:bg-[var(--accent-hover)] transition-colors whitespace-nowrap min-h-[36px]"
        >
          Update now
        </button>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss update notification"
          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
