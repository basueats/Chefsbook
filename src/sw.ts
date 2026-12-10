import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';

interface PrecacheEntry {
  url: string;
  revision: string | null;
}

interface SwClient {
  url: string;
  focus?: () => Promise<SwClient>;
  postMessage: (message: unknown) => void;
}

interface SwRegistration {
  showNotification: (
    title: string,
    options?: NotificationOptions & { renotify?: boolean; vibrate?: number[] }
  ) => Promise<void>;
  pushManager?: PushManager;
}

interface SwGlobal {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
  location: Location;
  skipWaiting: () => Promise<void>;
  clients: {
    claim: () => Promise<void>;
    matchAll: (options?: { type?: string; includeUncontrolled?: boolean }) => Promise<SwClient[]>;
    openWindow: (url: string) => Promise<SwClient | null>;
  };
  navigator?: {
    setAppBadge?: (contents?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  registration: SwRegistration;
  addEventListener: (type: string, listener: (event: any) => void) => void;
}

declare global {
  interface Window {
    __WB_MANIFEST?: Array<PrecacheEntry | string>;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const sw = self as unknown as SwGlobal;

cleanupOutdatedCaches();

// Workbox precache manifest injected at build time by vite-plugin-pwa (must reference literal self.__WB_MANIFEST)
const manifestEntries = self.__WB_MANIFEST || [];
precacheAndRoute(manifestEntries);

// SPA navigation fallback (exclude /api/* routes) — always bypass HTTP cache so installed PWAs receive fresh deploys immediately
registerRoute(
  new NavigationRoute(
    async ({ request }) => {
      try {
        return await fetch(request.url, { cache: 'no-store', credentials: 'same-origin' });
      } catch {
        const cached = await caches.match('/index.html');
        return cached || Response.error();
      }
    },
    {
      denylist: [/^\/api\//],
    }
  )
);

// Cache Google Fonts stylesheets & static font files
registerRoute(
  ({ url }) =>
    url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'chefsbook-fonts-cache',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 }),
    ],
  })
);

sw.addEventListener('install', () => {
  void sw.skipWaiting();
});

sw.addEventListener('message', (event: { data?: { type?: string } }) => {
  if (event.data?.type === 'SKIP_WAITING') {
    void sw.skipWaiting();
  }
});

sw.addEventListener('activate', (event: { waitUntil: (p: Promise<unknown>) => void }) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key === 'chefsbook-fonts-cache' || key.startsWith('workbox-precache')) {
            return Promise.resolve(true);
          }
          return caches.delete(key);
        })
      );
      await sw.clients.claim();
      const allClients = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of allClients) {
        client.postMessage({ type: 'CHEFSBOOK_SW_UPDATED' });
      }
    })()
  );
});

// Deliver real lock-screen & background OS notifications even when app is closed
sw.addEventListener(
  'push',
  (event: {
    data?: { json?: () => unknown; text?: () => string };
    waitUntil: (p: Promise<unknown>) => void;
  }) => {
    let payload: Record<string, unknown> = {};
    try {
      if (event.data && typeof event.data.json === 'function') {
        payload = (event.data.json() as Record<string, unknown>) || {};
      } else if (event.data && typeof event.data.text === 'function') {
        payload = JSON.parse(event.data.text()) as Record<string, unknown>;
      }
    } catch {
      const rawText = event.data && typeof event.data.text === 'function' ? event.data.text() : '';
      payload = { title: 'Chefsbook', body: rawText || 'You have a new update.' };
    }

    const title = typeof payload.title === 'string' && payload.title ? payload.title : 'Chefsbook';
    const body =
      typeof payload.body === 'string' && payload.body
        ? payload.body
        : 'New activity in Chefsbook';
    const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : `chefsbook-${Date.now()}`;
    const targetSection =
      typeof payload.targetSection === 'string' ? payload.targetSection : 'feed';
    const targetId = typeof payload.targetId === 'string' ? payload.targetId : undefined;
    const url =
      typeof payload.url === 'string' && payload.url
        ? payload.url
        : targetSection === 'messages' && targetId
        ? `/?section=messages&targetId=${encodeURIComponent(targetId)}`
        : `/?section=${encodeURIComponent(targetSection)}`;
    const isHighPriority = payload.priority === 'high' || targetSection === 'messages';

    event.waitUntil(
      (async () => {
        if (typeof sw.navigator?.setAppBadge === 'function') {
          await sw.navigator.setAppBadge().catch(() => {});
        }
        await sw.registration.showNotification(title, {
          body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag,
          renotify: true,
          requireInteraction: isHighPriority,
          vibrate: isHighPriority ? [220, 80, 220, 80, 260] : [180, 70, 180],
          data: {
            url,
            targetSection,
            targetId,
          },
        });
      })()
    );
  }
);

// Automatically renew rotated push endpoints in the background while the app is closed
sw.addEventListener(
  'pushsubscriptionchange',
  (event: {
    oldSubscription?: PushSubscription;
    newSubscription?: PushSubscription;
    waitUntil: (p: Promise<unknown>) => void;
  }) => {
    event.waitUntil(
      (async () => {
        try {
          let nextSub = event.newSubscription || null;
          if (!nextSub && sw.registration.pushManager) {
            const keyRes = await fetch('/api/push/vapid-public-key', { cache: 'no-store' });
            if (!keyRes.ok) return;
            const keyData = (await keyRes.json()) as { publicKey?: string };
            if (!keyData.publicKey) return;
            nextSub = await sw.registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
            });
          }
          if (!nextSub || !event.oldSubscription?.endpoint) return;
          await fetch('/api/push/renew', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              oldEndpoint: event.oldSubscription.endpoint,
              subscription: nextSub.toJSON(),
            }),
          });
        } catch {
          // Will resync on next app resume
        }
      })()
    );
  }
);

sw.addEventListener(
  'notificationclick',
  (event: {
    notification: {
      close: () => void;
      data?: { url?: string; targetSection?: string; targetId?: string };
    };
    waitUntil: (p: Promise<unknown>) => void;
  }) => {
    event.notification.close();
    const data = event.notification.data || {};
    const targetUrl = data.url || '/';

    event.waitUntil(
      (async () => {
        if (typeof sw.navigator?.clearAppBadge === 'function') {
          await sw.navigator.clearAppBadge().catch(() => {});
        }
        const allClients = await sw.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        for (const client of allClients) {
          if (client.url.startsWith(sw.location.origin)) {
            if (typeof client.focus === 'function') {
              await client.focus();
            }
            client.postMessage({
              type: 'CHEFSBOOK_NOTIFICATION_CLICK',
              targetSection: data.targetSection,
              targetId: data.targetId,
            });
            return;
          }
        }
        await sw.clients.openWindow(targetUrl);
      })()
    );
  }
);

// Keep live feed fresh in the background when the installed PWA wakes up via Periodic Background Sync
sw.addEventListener('periodicsync', (event: { tag?: string; waitUntil: (p: Promise<unknown>) => void }) => {
  if (event.tag === 'chefsbook-bg-feed') {
    event.waitUntil(
      fetch('/api/feed/posts?page=1&limit=25&refresh=1&seed=' + Date.now(), { cache: 'no-store' }).catch(
        () => undefined
      )
    );
  }
});

sw.addEventListener('sync', (event: { tag?: string; waitUntil: (p: Promise<unknown>) => void }) => {
  if (event.tag === 'chefsbook-bg-sync') {
    event.waitUntil(
      fetch('/api/feed/posts?page=1&limit=25&refresh=1&seed=' + Date.now(), { cache: 'no-store' }).catch(
        () => undefined
      )
    );
  }
});
