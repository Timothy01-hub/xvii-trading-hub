import { useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';

const UPDATE_CHECK_INTERVAL_MS = 30 * 60_000;

export function UpdatePrompt() {
  const [updateReady, setUpdateReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const reloadingRef = useRef(false);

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
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }

    let mounted = true;
    let hadController = Boolean(navigator.serviceWorker.controller);

    const checkForUpdate = async () => {
      try {
        if (mounted) {
          setDismissed(false);
        }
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

    const onControllerChange = () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (document.visibilityState === 'hidden') {
        triggerReload();
      } else if (mounted) {
        setUpdateReady(true);
        setDismissed(false);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate();
      }
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const intervalId = window.setInterval(() => {
      void checkForUpdate();
    }, UPDATE_CHECK_INTERVAL_MS);

    void checkForUpdate();

    return () => {
      mounted = false;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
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
