import { useCallback, useEffect, useRef, useState } from 'react';
import type { Chef, ChefNotification, MessageThread } from '../types';
import {
  auth,
  subscribeDirectMessagesFromFirestore,
  subscribeFeedBroadcastsFromFirestore,
} from '../firebase';

interface UseAutoNotificationsParams {
  currentChef: Chef | null;
  authToken: string;
  onServerThreads?: (threads: MessageThread[]) => void;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function playGentleAlertChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(784, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1046.5, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 450);
  } catch {
    // Browser autoplay policies may mute audio until interaction; toast still appears
  }
}

export type BrowserNotificationPermission = NotificationPermission | 'unsupported';

export function useAutoNotifications({
  currentChef,
  authToken,
  onServerThreads,
}: UseAutoNotificationsParams) {
  const [serverNotifications, setServerNotifications] = useState<ChefNotification[]>([]);
  const [cloudNotifications, setCloudNotifications] = useState<ChefNotification[]>([]);
  const [activeToasts, setActiveToasts] = useState<ChefNotification[]>([]);
  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermission>(() =>
      typeof window !== 'undefined' && 'Notification' in window
        ? Notification.permission
        : 'unsupported'
    );
  const [pushSubscribed, setPushSubscribed] = useState(false);

  const knownIdsRef = useRef<Set<string>>(new Set());
  const serverInitializedRef = useRef(false);
  const cloudInitializedRef = useRef(false);
  const permissionRequestedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const onServerThreadsRef = useRef(onServerThreads);

  useEffect(() => {
    onServerThreadsRef.current = onServerThreads;
  }, [onServerThreads]);

  const supportsPush =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;

  // Subscribe device to Web Push so lock-screen alerts arrive even when phone is locked or app is closed
  const syncWebPushSubscription = useCallback(async () => {
    if (!authToken || !currentChef) return false;
    if (typeof window === 'undefined' || !('Notification' in window)) return false;
    if (Notification.permission !== 'granted') return false;
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;

    try {
      const reg = await navigator.serviceWorker.ready;
      const keyRes = await fetch('/api/push/vapid-public-key', { cache: 'no-store' });
      if (!keyRes.ok) return false;
      const keyData = (await keyRes.json()) as { publicKey?: string };
      if (!keyData.publicKey) return false;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
        });
      }

      const subRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });

      if (subRes.ok) {
        setPushSubscribed(true);
        return true;
      }
    } catch {
      // Some embedded preview contexts disable PushManager; native/SW notification still works
    }
    return false;
  }, [authToken, currentChef]);

  // Mobile-safe OS notification (uses ServiceWorker.showNotification first so Android Chrome & iOS Home Screen PWAs never throw)
  const showNativeNotification = useCallback((notif: ChefNotification) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    const options: NotificationOptions = {
      body: notif.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: notif.id,
      data: {
        url: '/',
        targetSection: notif.targetSection || 'feed',
        targetId: notif.targetId,
      },
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then((reg) => reg.showNotification(notif.title, options))
        .catch(() => {
          try {
            const n = new Notification(notif.title, options);
            n.onclick = () => {
              window.focus();
              n.close();
            };
          } catch {
            // ignore
          }
        });
      return;
    }

    try {
      const n = new Notification(notif.title, options);
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // ignore
    }
  }, []);

  const triggerAlertsForFresh = useCallback(
    (freshItems: ChefNotification[]) => {
      if (freshItems.length === 0) return;
      playGentleAlertChime();
      for (const item of freshItems.slice(0, 3)) {
        showNativeNotification(item);
      }
      setActiveToasts((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const uniqueIncoming = freshItems.filter((i) => !seen.has(i.id)).slice(0, 3);
        return [...uniqueIncoming, ...prev].slice(0, 4);
      });
      const freshIds = new Set(freshItems.map((i) => i.id));
      window.setTimeout(() => {
        setActiveToasts((prev) => prev.filter((t) => !freshIds.has(t.id)));
      }, 6500);
    },
    [showNativeNotification]
  );

  // Explicit user-tap permission + Web Push subscription (required by iOS Safari & Chrome gesture policy)
  const requestNotificationsNow = useCallback(async (): Promise<{
    permission: BrowserNotificationPermission;
    subscribed: boolean;
  }> => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return { permission: 'unsupported', subscribed: false };
    }
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
      if (perm === 'granted') {
        const subscribed = await syncWebPushSubscription();
        await fetch('/api/push/test', {
          method: 'POST',
          headers: { Authorization: `Bearer ${authToken}` },
        }).catch(() => {});
        return { permission: perm, subscribed };
      }
      return { permission: perm, subscribed: false };
    } catch {
      return {
        permission: 'Notification' in window ? Notification.permission : 'unsupported',
        subscribed: false,
      };
    }
  }, [authToken, syncWebPushSubscription]);

  // Automatically activate browser/OS notifications & Web Push on open / install / first tap
  const ensureOsNotificationPermission = useCallback(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationPermission('unsupported');
      return;
    }
    setNotificationPermission(Notification.permission);
    if (Notification.permission === 'granted') {
      void syncWebPushSubscription();
      return;
    }
    if (Notification.permission !== 'default' || permissionRequestedRef.current) return;
    permissionRequestedRef.current = true;
    try {
      const maybePromise = Notification.requestPermission();
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise
          .then((perm) => {
            setNotificationPermission(perm);
            if (perm === 'granted') {
              void syncWebPushSubscription();
            } else {
              permissionRequestedRef.current = false;
            }
          })
          .catch(() => {
            permissionRequestedRef.current = false;
          });
      }
    } catch {
      permissionRequestedRef.current = false;
    }
  }, [syncWebPushSubscription]);

  useEffect(() => {
    if (!currentChef) return;
    ensureOsNotificationPermission();

    const onFirstGesture = () => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      setNotificationPermission(Notification.permission);
      if (Notification.permission === 'granted') {
        void syncWebPushSubscription();
      } else if (Notification.permission === 'default') {
        permissionRequestedRef.current = false;
        ensureOsNotificationPermission();
      }
    };

    window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
    window.addEventListener('keydown', onFirstGesture, { once: true });
    window.addEventListener('appinstalled', onFirstGesture);

    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
      window.removeEventListener('appinstalled', onFirstGesture);
    };
  }, [currentChef, ensureOsNotificationPermission, syncWebPushSubscription]);

  // Real-time Firestore listener for cross-device private messages & feed post notifications
  useEffect(() => {
    if (!currentChef || !auth.currentUser || !auth.currentUser.emailVerified) return;

    const unsubMessages = subscribeDirectMessagesFromFirestore({
      currentChefId: currentChef.id,
      onThreadsUpdate: (fsThreads, incomingUnread) => {
        if (fsThreads.length > 0 && onServerThreadsRef.current) {
          onServerThreadsRef.current(fsThreads);
        }
        if (incomingUnread.length > 0) {
          const msgNotifs: ChefNotification[] = incomingUnread.map((m) => ({
            id: `fs-dm-${m.id}`,
            recipientId: currentChef.id,
            type: 'message',
            actorId: m.senderChefId,
            actorName: m.senderName,
            actorAvatar: m.senderAvatar || '',
            title: `New message from ${m.senderName}`,
            body: m.text || (m.image ? 'Sent a kitchen photo' : 'Sent a message'),
            createdAt: new Date(m.createdAtMs).toISOString(),
            createdAtMs: m.createdAtMs,
            read: false,
            targetSection: 'messages',
            targetId: m.senderChefId,
          }));
          setCloudNotifications((prev) => {
            const byId = new Map(prev.map((n) => [n.id, n]));
            for (const item of msgNotifs) {
              if (!byId.has(item.id)) byId.set(item.id, item);
            }
            return Array.from(byId.values())
              .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
              .slice(0, 60);
          });
          const fresh = msgNotifs.filter((n) => !knownIdsRef.current.has(n.id));
          msgNotifs.forEach((n) => knownIdsRef.current.add(n.id));
          if (cloudInitializedRef.current && fresh.length > 0) {
            triggerAlertsForFresh(fresh);
          }
        }
      },
    });

    const unsubBroadcasts = subscribeFeedBroadcastsFromFirestore({
      onNewBroadcasts: (broadcasts) => {
        setCloudNotifications((prev) => {
          const byId = new Map(prev.map((n) => [n.id, n]));
          for (const item of broadcasts) {
            if (!byId.has(item.id)) byId.set(item.id, item);
          }
          return Array.from(byId.values())
            .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
            .slice(0, 60);
        });

        const fresh = broadcasts.filter((n) => {
          if (knownIdsRef.current.has(n.id)) return false;
          // Only toast broadcasts from the last 2 minutes on initial hydration, or any brand new ones live
          return cloudInitializedRef.current || Date.now() - n.createdAtMs < 120_000;
        });
        broadcasts.forEach((n) => knownIdsRef.current.add(n.id));
        if (fresh.length > 0) {
          triggerAlertsForFresh(fresh);
        }
        cloudInitializedRef.current = true;
      },
    });

    const initTimer = window.setTimeout(() => {
      cloudInitializedRef.current = true;
    }, 1500);

    return () => {
      window.clearTimeout(initTimer);
      unsubMessages();
      unsubBroadcasts();
    };
  }, [currentChef, triggerAlertsForFresh]);

  const pollNow = useCallback(async () => {
    if (!currentChef || !authToken || pollingInFlightRef.current) return;
    pollingInFlightRef.current = true;
    try {
      const headers = { Authorization: `Bearer ${authToken}` };
      const [notifRes, threadsRes] = await Promise.all([
        fetch('/api/notifications', { headers, cache: 'no-store' }),
        fetch('/api/messages/threads', { headers, cache: 'no-store' }),
      ]);

      if (notifRes.ok) {
        const data = (await notifRes.json()) as {
          notifications?: ChefNotification[];
        };
        const list = Array.isArray(data.notifications) ? data.notifications : [];
        setServerNotifications(list);

        if (!serverInitializedRef.current) {
          list.forEach((n) => knownIdsRef.current.add(n.id));
          serverInitializedRef.current = true;
          const justArrived = list.filter(
            (n) => !n.read && Date.now() - (n.createdAtMs || 0) < 30_000
          );
          if (justArrived.length > 0) {
            triggerAlertsForFresh(justArrived);
          }
        } else {
          const brandNew = list.filter((n) => !n.read && !knownIdsRef.current.has(n.id));
          list.forEach((n) => knownIdsRef.current.add(n.id));
          if (brandNew.length > 0) {
            triggerAlertsForFresh(brandNew);
          }
        }
      }

      if (threadsRes.ok) {
        const tData = (await threadsRes.json()) as { threads?: MessageThread[] };
        if (Array.isArray(tData.threads) && onServerThreadsRef.current) {
          onServerThreadsRef.current(tData.threads);
        }
      }
    } catch {
      // Transient offline or network error
    } finally {
      pollingInFlightRef.current = false;
    }
  }, [authToken, currentChef, triggerAlertsForFresh]);

  // Reset tracking when switching accounts
  useEffect(() => {
    knownIdsRef.current = new Set();
    serverInitializedRef.current = false;
    cloudInitializedRef.current = false;
    setServerNotifications([]);
    setCloudNotifications([]);
    setActiveToasts([]);
    setPushSubscribed(false);
  }, [currentChef?.id]);

  // Always-on automatic 2-second live polling + immediate poll on focus/resume
  useEffect(() => {
    if (!currentChef || !authToken) return;
    pollNow();

    const interval = window.setInterval(pollNow, 2000);
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        pollNow();
      }
    };
    window.addEventListener('focus', pollNow);
    document.addEventListener('visibilitychange', onResume);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', pollNow);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [authToken, currentChef, pollNow]);

  // Merge server + cloud notifications deduplicated by id
  const notificationsMap = new Map<string, ChefNotification>();
  for (const n of serverNotifications) {
    notificationsMap.set(n.id, n);
  }
  for (const n of cloudNotifications) {
    if (!notificationsMap.has(n.id)) {
      notificationsMap.set(n.id, n);
    }
  }
  const notifications = Array.from(notificationsMap.values())
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .slice(0, 80);
  const unreadCount = notifications.filter((n) => !n.read).length;

  // Keep browser tab title updated with unread count
  useEffect(() => {
    const baseTitle = 'Chefsbook — Global Networking Platform for Chefs';
    document.title = unreadCount > 0 ? `(${unreadCount}) ${baseTitle}` : baseTitle;
  }, [unreadCount]);

  const dismissToast = useCallback((id: string) => {
    setActiveToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const markRead = useCallback(
    async (ids?: string[]) => {
      const idSet = ids && ids.length > 0 ? new Set(ids) : null;
      setServerNotifications((prev) =>
        prev.map((n) => (!idSet || idSet.has(n.id) ? { ...n, read: true } : n))
      );
      setCloudNotifications((prev) =>
        prev.map((n) => (!idSet || idSet.has(n.id) ? { ...n, read: true } : n))
      );
      if (!authToken) return;
      try {
        await fetch('/api/notifications/read', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ ids }),
        });
      } catch {
        // ignore network hiccup
      }
    },
    [authToken]
  );

  return {
    notifications,
    unreadCount,
    activeToasts,
    dismissToast,
    markRead,
    pollNow,
    supportsPush,
    notificationPermission,
    pushSubscribed,
    requestNotificationsNow,
    ensureOsNotificationPermission,
  };
}
