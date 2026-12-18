import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { pauseFirestoreNetwork } from './firebase.ts';
import './index.css';

const DEPLOY_VERSION_KEY = 'chefsbook_deployed_app_version_v1';
const AUTO_RELOAD_GUARD_KEY = 'chefsbook_auto_reload_ts_v1';

// Automatically register, detect deployments, and silently update installed PWAs & web shortcuts on open
if (typeof window !== 'undefined') {
  try {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has('_cb')) {
      currentUrl.searchParams.delete('_cb');
      window.history.replaceState(null, '', currentUrl.toString());
    }
  } catch {
    // ignore URL cleanup errors
  }

  let swRegistration: ServiceWorkerRegistration | null = null;
  let lastUpdateCheckMs = 0;
  let reloadingNow = false;

  const triggerSafeAutoReload = (nextVersion?: string) => {
    if (reloadingNow) return;
    const now = Date.now();
    try {
      const lastReload = Number(window.sessionStorage.getItem(AUTO_RELOAD_GUARD_KEY) || '0');
      if (Number.isFinite(lastReload) && now - lastReload < 12_000) {
        if (nextVersion) window.localStorage.setItem(DEPLOY_VERSION_KEY, nextVersion);
        return;
      }
      window.sessionStorage.setItem(AUTO_RELOAD_GUARD_KEY, String(now));
      if (nextVersion) {
        window.localStorage.setItem(DEPLOY_VERSION_KEY, nextVersion);
      }
    } catch {
      // ignore storage errors
    }
    reloadingNow = true;
    void pauseFirestoreNetwork()
      .catch(() => {})
      .finally(() => {
        window.setTimeout(() => {
          window.location.reload();
        }, 40);
      });
  };

  const checkDeployedVersion = async (forceNow = false) => {
    const now = Date.now();
    if (!forceNow && now - lastUpdateCheckMs < 4_000) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    lastUpdateCheckMs = now;

    if (swRegistration) {
      if (swRegistration.waiting) {
        swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      void swRegistration.update().catch(() => {});
    }

    try {
      const res = await fetch(`/api/app-version?t=${now}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { version?: string };
      const serverVersion = typeof data.version === 'string' ? data.version.trim() : '';
      if (!serverVersion) return;

      const knownVersion = window.localStorage.getItem(DEPLOY_VERSION_KEY);
      if (!knownVersion) {
        window.localStorage.setItem(DEPLOY_VERSION_KEY, serverVersion);
        return;
      }

      if (knownVersion !== serverVersion) {
        if (swRegistration?.waiting) {
          swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        triggerSafeAutoReload(serverVersion);
      }
    } catch {
      // ignore transient network check failures
    }
  };

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    let hadInitialController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadInitialController) {
        hadInitialController = true;
        return;
      }
      triggerSafeAutoReload();
    });

    navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as { type?: string } | undefined;
      if (data?.type === 'CHEFSBOOK_SW_UPDATED' && hadInitialController) {
        triggerSafeAutoReload();
      }
    });

    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        swRegistration = registration;
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              installing.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
        void checkDeployedVersion(true);
      },
    });
  } else {
    if (import.meta.env.DEV && 'serviceWorker' in navigator) {
      const hadDevController = Boolean(navigator.serviceWorker.controller);
      void navigator.serviceWorker
        .getRegistrations()
        .then(async (regs) => {
          if (regs.length > 0) {
            await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
          }
          if ('caches' in window) {
            const keys = await window.caches.keys().catch(() => [] as string[]);
            await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false)));
          }
          if (hadDevController) {
            triggerSafeAutoReload();
          }
        })
        .catch(() => {});
    }
    void checkDeployedVersion(true);
  }

  const handleResumeCheck = () => {
    if (document.visibilityState === 'hidden') return;
    void checkDeployedVersion(false);
  };

  document.addEventListener('visibilitychange', handleResumeCheck);
  window.addEventListener('focus', handleResumeCheck);
  window.addEventListener('pageshow', handleResumeCheck);
  window.addEventListener('online', () => {
    void checkDeployedVersion(true);
  });

  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void checkDeployedVersion(false);
    }
  }, 60_000);
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
