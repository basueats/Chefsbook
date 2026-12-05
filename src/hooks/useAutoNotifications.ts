import { useCallback, useEffect, useRef, useState } from 'react';
import type { Chef, ChefNotification, MessageThread } from '../types';

interface UseAutoNotificationsParams {
  currentChef: Chef | null;
  authToken: string;
  onServerThreads?: (threads: MessageThread[]) => void;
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

export function useAutoNotifications({
  currentChef,
  authToken,
  onServerThreads,
}: UseAutoNotificationsParams) {
  const [notifications, setNotifications] = useState<ChefNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [activeToasts, setActiveToasts] = useState<ChefNotification[]>([]);

  const knownIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const permissionRequestedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const onServerThreadsRef = useRef(onServerThreads);

  useEffect(() => {
    onServerThreadsRef.current = onServerThreads;
  }, [onServerThreads]);

  // Automatically activate browser/OS notifications as soon as the app opens or installs (zero manual toggle)
  const ensureOsNotificationPermission = useCallback(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'default' || permissionRequestedRef.current) return;
    permissionRequestedRef.current = true;
    try {
      const maybePromise = Notification.requestPermission();
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.catch(() => {
          permissionRequestedRef.current = false;
        });
      }
    } catch {
      permissionRequestedRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!currentChef) return;
    ensureOsNotificationPermission();

    const onFirstGesture = () => {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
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
  }, [currentChef, ensureOsNotificationPermission]);

  const showNativeNotification = useCallback((notif: ChefNotification) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;
    try {
      const n = new Notification(notif.title, {
        body: notif.body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: notif.id,
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Service worker fallback when window Notification constructor is restricted
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then((reg) => {
            reg.showNotification(notif.title, {
              body: notif.body,
              icon: '/pwa-192x192.png',
              tag: notif.id,
            });
          })
          .catch(() => {});
      }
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
        const merged = [...freshItems.slice(0, 3), ...prev];
        return merged.slice(0, 4);
      });
      const freshIds = new Set(freshItems.map((i) => i.id));
      window.setTimeout(() => {
        setActiveToasts((prev) => prev.filter((t) => !freshIds.has(t.id)));
      }, 6500);
    },
    [showNativeNotification]
  );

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
          unreadCount?: number;
        };
        const list = Array.isArray(data.notifications) ? data.notifications : [];
        setNotifications(list);
        setUnreadCount(typeof data.unreadCount === 'number' ? data.unreadCount : list.filter((n) => !n.read).length);

        if (!initializedRef.current) {
          list.forEach((n) => knownIdsRef.current.add(n.id));
          initializedRef.current = true;
          // Show any very recent (< 30s) unread notifications immediately on launch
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
    initializedRef.current = false;
    setNotifications([]);
    setUnreadCount(0);
    setActiveToasts([]);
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
      if (!authToken) return;
      const idSet = ids && ids.length > 0 ? new Set(ids) : null;
      setNotifications((prev) =>
        prev.map((n) => (!idSet || idSet.has(n.id) ? { ...n, read: true } : n))
      );
      if (!idSet) {
        setUnreadCount(0);
      } else {
        setUnreadCount((prev) => Math.max(0, prev - idSet.size));
      }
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
    ensureOsNotificationPermission,
  };
}
