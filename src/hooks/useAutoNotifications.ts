import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import type { Chef, ChefNotification, MessageThread, NavSection } from '../types';
import {
  auth,
  subscribeDirectMessagesFromFirestore,
  subscribeFeedBroadcastsFromFirestore,
} from '../firebase';
import { decryptMessagePayload } from '../utils/e2ee';

interface UseAutoNotificationsParams {
  currentChef: Chef | null;
  authToken: string;
  activeSection?: NavSection;
  myPrivateKeyJwk?: string;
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

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function playAlertChime(isHighPriority: boolean) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    if (isHighPriority) {
      // Crisp, unmistakable two-tone Messenger-style chime for high-priority private chat messages
      const tones = [
        { freq: 880, start: 0, end: 0.14 },
        { freq: 1174.66, start: 0.15, end: 0.34 },
      ];
      for (const t of tones) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(t.freq, now + t.start);
        gain.gain.setValueAtTime(0.09, now + t.start);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + t.end);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + t.start);
        osc.stop(now + t.end + 0.02);
      }
      window.setTimeout(() => {
        ctx.close().catch(() => {});
      }, 500);
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(784, now);
    osc.frequency.exponentialRampToValueAtTime(1046.5, now + 0.14);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 450);
  } catch {
    // Browser autoplay policies may mute audio until interaction; toast still appears
  }
}

function canonicalNotifDedupeKey(n: ChefNotification): string {
  if (n.messageId) return `msg:${n.messageId}`;
  if (n.id.startsWith('fs-dm-')) return `msg:${n.id.slice('fs-dm-'.length)}`;
  if (n.id.startsWith('dm-ntf-')) return `msg:${n.id.slice('dm-ntf-'.length)}`;
  return n.id;
}

const NOTIFICATION_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const LIVE_TOAST_MAX_AGE_MS = 10 * 60 * 1000;
const READ_NOTIF_STORAGE_PREFIX = 'chefsbook_read_notifs_v1:';

function isWithinNotificationWindow(createdAtMs: number | undefined, nowMs = Date.now()): boolean {
  return typeof createdAtMs === 'number' && Number.isFinite(createdAtMs) && createdAtMs > nowMs - NOTIFICATION_MAX_AGE_MS;
}

function loadReadNotifKeys(chefId: string): Record<string, number> {
  if (!chefId || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(`${READ_NOTIF_STORAGE_PREFIX}${chefId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    if (!parsed || typeof parsed !== 'object') return {};
    const cutoffMs = Date.now() - NOTIFICATION_MAX_AGE_MS;
    const pruned: Record<string, number> = {};
    for (const [k, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && ts > cutoffMs) {
        pruned[k] = ts;
      }
    }
    return pruned;
  } catch {
    return {};
  }
}

function saveReadNotifKeys(chefId: string, map: Record<string, number>) {
  if (!chefId || typeof window === 'undefined') return;
  try {
    const cutoffMs = Date.now() - NOTIFICATION_MAX_AGE_MS;
    const entries = Object.entries(map)
      .filter(([, ts]) => typeof ts === 'number' && ts > cutoffMs)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 300);
    window.localStorage.setItem(
      `${READ_NOTIF_STORAGE_PREFIX}${chefId}`,
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch {
    // ignore storage quota errors
  }
}

export type BrowserNotificationPermission = NotificationPermission | 'unsupported';

export function useAutoNotifications({
  currentChef,
  authToken,
  activeSection,
  myPrivateKeyJwk,
  onServerThreads,
}: UseAutoNotificationsParams) {
  const [serverNotifications, setServerNotifications] = useState<ChefNotification[]>([]);
  const [cloudNotifications, setCloudNotifications] = useState<ChefNotification[]>([]);
  const [activeToasts, setActiveToasts] = useState<ChefNotification[]>([]);
  const [readKeyMap, setReadKeyMap] = useState<Record<string, number>>(() =>
    currentChef?.id ? loadReadNotifKeys(currentChef.id) : {}
  );
  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermission>(() =>
      typeof window !== 'undefined' && 'Notification' in window
        ? Notification.permission
        : 'unsupported'
    );
  const [pushSubscribed, setPushSubscribed] = useState(false);

  const knownKeysRef = useRef<Set<string>>(new Set());
  const readKeyMapRef = useRef<Record<string, number>>(readKeyMap);
  readKeyMapRef.current = readKeyMap;
  const serverInitializedRef = useRef(false);
  const dmInitializedRef = useRef(false);
  const broadcastInitializedRef = useRef(false);
  const permissionRequestedRef = useRef(false);
  const pollingInFlightRef = useRef(false);
  const onServerThreadsRef = useRef(onServerThreads);
  const privateKeyRef = useRef<string | undefined>(myPrivateKeyJwk);
  privateKeyRef.current = myPrivateKeyJwk;

  useEffect(() => {
    onServerThreadsRef.current = onServerThreads;
  }, [onServerThreads]);

  const supportsPush =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;

  const decryptThreadsIfNeeded = useCallback(async (rawThreads: MessageThread[]): Promise<MessageThread[]> => {
    const privKey = privateKeyRef.current;
    if (!privKey) return rawThreads;
    return Promise.all(
      rawThreads.map(async (thread) => {
        let changed = false;
        const nextMessages = await Promise.all(
          thread.messages.map(async (m) => {
            if (!m.ciphertext || !m.iv || m.text || m.image) return m;
            const peerKey = m.sender === 'me' ? m.recipientPublicKey : m.senderPublicKey;
            if (!peerKey) return m;
            const plain = await decryptMessagePayload(privKey, peerKey, {
              ciphertext: m.ciphertext,
              iv: m.iv,
            });
            if (!plain) return m;
            changed = true;
            return {
              ...m,
              text: plain.text,
              image: plain.image || m.image,
              encrypted: true,
            };
          })
        );
        return changed ? { ...thread, messages: nextMessages } : thread;
      })
    );
  }, []);

  // Subscribe device to Web Push so background & lock-screen alerts arrive even when app is closed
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

      const expectedKeyBytes = urlBase64ToUint8Array(keyData.publicKey);
      let sub = await reg.pushManager.getSubscription();

      // Re-subscribe cleanly if existing browser subscription was bound to a stale VAPID key
      if (sub && sub.options?.applicationServerKey) {
        const currentKeyBytes = new Uint8Array(sub.options.applicationServerKey);
        if (!uint8ArraysEqual(currentKeyBytes, expectedKeyBytes)) {
          await sub.unsubscribe().catch(() => false);
          sub = null;
        }
      }

      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKeyBytes,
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
        // Register Periodic Background Sync & Background Sync where supported so the PWA stays fresh in the background
        const syncReg = reg as ServiceWorkerRegistration & {
          periodicSync?: { register: (tag: string, options?: { minInterval?: number }) => Promise<void> };
          sync?: { register: (tag: string) => Promise<void> };
        };
        if (syncReg.periodicSync && typeof syncReg.periodicSync.register === 'function') {
          void syncReg.periodicSync
            .register('chefsbook-bg-feed', { minInterval: 5 * 60 * 1000 })
            .catch(() => {});
        }
        if (syncReg.sync && typeof syncReg.sync.register === 'function') {
          void syncReg.sync.register('chefsbook-bg-sync').catch(() => {});
        }
        return true;
      }
    } catch {
      // Some embedded preview contexts disable PushManager; retry on next gesture/focus
    }
    return false;
  }, [authToken, currentChef]);

  // Mobile-safe OS notification with high-priority vibration & requireInteraction for chat messages
  const showNativeNotification = useCallback((notif: ChefNotification) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    const isHighPriority = notif.priority === 'high' || notif.type === 'message';
    const dedupeTag = canonicalNotifDedupeKey(notif);
    const options: NotificationOptions & { renotify?: boolean; vibrate?: number[] } = {
      body: notif.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: dedupeTag,
      renotify: true,
      requireInteraction: isHighPriority,
      vibrate: isHighPriority ? [220, 80, 220, 80, 260] : [180, 70, 180],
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
      const nowMs = Date.now();
      const readMap = readKeyMapRef.current;
      const eligible = freshItems.filter((item) => {
        if (item.read) return false;
        const key = canonicalNotifDedupeKey(item);
        if (readMap[key]) return false;
        return (
          typeof item.createdAtMs === 'number' &&
          item.createdAtMs > nowMs - LIVE_TOAST_MAX_AGE_MS
        );
      });
      if (eligible.length === 0) return;
      const hasHighPriority = eligible.some(
        (item) => item.priority === 'high' || item.type === 'message'
      );
      playAlertChime(hasHighPriority);
      for (const item of eligible.slice(0, 3)) {
        showNativeNotification(item);
      }
      setActiveToasts((prev) => {
        const seenKeys = new Set(prev.map(canonicalNotifDedupeKey));
        const uniqueIncoming = eligible
          .filter((i) => !seenKeys.has(canonicalNotifDedupeKey(i)))
          .slice(0, 3);
        return [...uniqueIncoming, ...prev].slice(0, 4);
      });
      const freshIds = new Set(eligible.map((i) => i.id));
      window.setTimeout(() => {
        setActiveToasts((prev) => prev.filter((t) => !freshIds.has(t.id)));
      }, hasHighPriority ? 9000 : 6500);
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
      const perm =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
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
    if (!currentChef || !authToken) return;
    ensureOsNotificationPermission();

    let gesturePrompted = false;
    const onValidGesture = () => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      setNotificationPermission(Notification.permission);
      if (Notification.permission === 'granted') {
        if (!pushSubscribed) {
          void syncWebPushSubscription();
        }
      } else if (Notification.permission === 'default' && !gesturePrompted) {
        gesturePrompted = true;
        permissionRequestedRef.current = false;
        ensureOsNotificationPermission();
      }
    };

    const onVisibilityOrOnline = () => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      setNotificationPermission(Notification.permission);
      if (document.visibilityState !== 'hidden' && Notification.permission === 'granted') {
        void syncWebPushSubscription();
      }
    };

    const onSwControllerChange = () => {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        void syncWebPushSubscription();
      }
    };

    window.addEventListener('click', onValidGesture);
    window.addEventListener('touchend', onValidGesture, { passive: true });
    window.addEventListener('keydown', onValidGesture);
    window.addEventListener('appinstalled', onValidGesture);
    window.addEventListener('focus', onVisibilityOrOnline);
    window.addEventListener('online', onVisibilityOrOnline);
    document.addEventListener('visibilitychange', onVisibilityOrOnline);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onSwControllerChange);
    }

    return () => {
      window.removeEventListener('click', onValidGesture);
      window.removeEventListener('touchend', onValidGesture);
      window.removeEventListener('keydown', onValidGesture);
      window.removeEventListener('appinstalled', onValidGesture);
      window.removeEventListener('focus', onVisibilityOrOnline);
      window.removeEventListener('online', onVisibilityOrOnline);
      document.removeEventListener('visibilitychange', onVisibilityOrOnline);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onSwControllerChange);
      }
    };
  }, [currentChef, authToken, pushSubscribed, ensureOsNotificationPermission, syncWebPushSubscription]);

  const currentChefId = currentChef?.id || '';

  // Real-time Firestore listener for cross-device encrypted private messages & feed post notifications
  useEffect(() => {
    if (!currentChefId) return;
    let cancelled = false;
    let unsubMessages: (() => void) | null = null;
    let unsubBroadcasts: (() => void) | null = null;

    const detachListeners = () => {
      unsubMessages?.();
      unsubMessages = null;
      unsubBroadcasts?.();
      unsubBroadcasts = null;
    };

    const attachListeners = () => {
      if (cancelled || unsubMessages || !auth.currentUser || !auth.currentUser.emailVerified) return;

      unsubMessages = subscribeDirectMessagesFromFirestore({
        currentChefId,
        getPrivateKeyJwk: () => privateKeyRef.current,
        onThreadsUpdate: (fsThreads, incomingUnread) => {
          if (fsThreads.length > 0 && onServerThreadsRef.current) {
            onServerThreadsRef.current(fsThreads);
          }
          const nowMs = Date.now();
          if (incomingUnread.length > 0) {
            const msgNotifs: ChefNotification[] = incomingUnread
              .filter((m) => isWithinNotificationWindow(m.createdAtMs, nowMs))
              .map((m) => {
                const draft: ChefNotification = {
                  id: `fs-dm-${m.id}`,
                  messageId: m.id,
                  priority: 'high',
                  recipientId: currentChefId,
                  type: 'message',
                  actorId: m.senderChefId,
                  actorName: m.senderName,
                  actorAvatar: m.senderAvatar || '',
                  title: `New message from ${m.senderName}`,
                  body: m.text || (m.image ? 'Sent a kitchen photo' : 'End-to-end encrypted message'),
                  createdAt: new Date(m.createdAtMs).toISOString(),
                  createdAtMs: m.createdAtMs,
                  read: false,
                  targetSection: 'messages',
                  targetId: m.senderChefId,
                };
                return readKeyMapRef.current[canonicalNotifDedupeKey(draft)]
                  ? { ...draft, read: true }
                  : draft;
              });

            setCloudNotifications((prev) => {
              const byKey = new Map(
                prev
                  .filter((n) => isWithinNotificationWindow(n.createdAtMs, nowMs))
                  .map((n) => [canonicalNotifDedupeKey(n), n])
              );
              for (const item of msgNotifs) {
                const key = canonicalNotifDedupeKey(item);
                if (!byKey.has(key)) byKey.set(key, item);
              }
              return Array.from(byKey.values())
                .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
                .slice(0, 60);
            });
            const fresh = msgNotifs.filter((n) => {
              if (n.read) return false;
              const key = canonicalNotifDedupeKey(n);
              if (knownKeysRef.current.has(key)) return false;
              return dmInitializedRef.current || nowMs - n.createdAtMs < 120_000;
            });
            msgNotifs.forEach((n) => knownKeysRef.current.add(canonicalNotifDedupeKey(n)));
            if (fresh.length > 0) {
              triggerAlertsForFresh(fresh);
            }
          }
          dmInitializedRef.current = true;
        },
      });

      unsubBroadcasts = subscribeFeedBroadcastsFromFirestore({
        onNewBroadcasts: (broadcasts) => {
          const nowMs = Date.now();
          const freshWindowBroadcasts = broadcasts
            .filter((n) => isWithinNotificationWindow(n.createdAtMs, nowMs))
            .map((n) =>
              readKeyMapRef.current[canonicalNotifDedupeKey(n)] ? { ...n, read: true } : n
            );

          setCloudNotifications((prev) => {
            const byKey = new Map(
              prev
                .filter((n) => isWithinNotificationWindow(n.createdAtMs, nowMs))
                .map((n) => [canonicalNotifDedupeKey(n), n])
            );
            for (const item of freshWindowBroadcasts) {
              const key = canonicalNotifDedupeKey(item);
              if (!byKey.has(key)) byKey.set(key, item);
            }
            return Array.from(byKey.values())
              .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
              .slice(0, 60);
          });

          const fresh = freshWindowBroadcasts.filter((n) => {
            if (n.read) return false;
            const key = canonicalNotifDedupeKey(n);
            if (knownKeysRef.current.has(key)) return false;
            return broadcastInitializedRef.current
              ? nowMs - n.createdAtMs < LIVE_TOAST_MAX_AGE_MS
              : nowMs - n.createdAtMs < 120_000;
          });
          freshWindowBroadcasts.forEach((n) => knownKeysRef.current.add(canonicalNotifDedupeKey(n)));
          if (fresh.length > 0) {
            triggerAlertsForFresh(fresh);
          }
          broadcastInitializedRef.current = true;
        },
      });
    };

    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      if (cancelled) return;
      if (fbUser && fbUser.emailVerified) {
        attachListeners();
      } else {
        detachListeners();
      }
    });

    if (auth.currentUser?.emailVerified) {
      attachListeners();
    }

    return () => {
      cancelled = true;
      unsubAuth();
      detachListeners();
    };
  }, [currentChefId, triggerAlertsForFresh]);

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
        const nowMs = Date.now();
        const data = (await notifRes.json()) as {
          notifications?: ChefNotification[];
        };
        const rawList = Array.isArray(data.notifications) ? data.notifications : [];
        const list = rawList
          .filter((n) => isWithinNotificationWindow(n.createdAtMs, nowMs))
          .map((n) =>
            readKeyMapRef.current[canonicalNotifDedupeKey(n)] ? { ...n, read: true } : n
          );
        setServerNotifications(list);

        if (!serverInitializedRef.current) {
          list.forEach((n) => knownKeysRef.current.add(canonicalNotifDedupeKey(n)));
          serverInitializedRef.current = true;
          const justArrived = list.filter(
            (n) => !n.read && nowMs - (n.createdAtMs || 0) < 30_000
          );
          if (justArrived.length > 0) {
            triggerAlertsForFresh(justArrived);
          }
        } else {
          const brandNew = list.filter(
            (n) => !n.read && !knownKeysRef.current.has(canonicalNotifDedupeKey(n))
          );
          list.forEach((n) => knownKeysRef.current.add(canonicalNotifDedupeKey(n)));
          if (brandNew.length > 0) {
            triggerAlertsForFresh(brandNew);
          }
        }
      }

      if (threadsRes.ok) {
        const tData = (await threadsRes.json()) as { threads?: MessageThread[] };
        if (Array.isArray(tData.threads) && onServerThreadsRef.current) {
          const decrypted = await decryptThreadsIfNeeded(tData.threads);
          onServerThreadsRef.current(decrypted);
        }
      }
    } catch {
      // Transient offline or network error
    } finally {
      pollingInFlightRef.current = false;
    }
  }, [authToken, currentChef, decryptThreadsIfNeeded, triggerAlertsForFresh]);

  // Reset tracking when switching accounts
  useEffect(() => {
    knownKeysRef.current = new Set();
    serverInitializedRef.current = false;
    dmInitializedRef.current = false;
    broadcastInitializedRef.current = false;
    setServerNotifications([]);
    setCloudNotifications([]);
    setActiveToasts([]);
    setPushSubscribed(false);
    setReadKeyMap(currentChef?.id ? loadReadNotifKeys(currentChef.id) : {});
  }, [currentChef?.id]);

  // High-priority live polling: 1s while inside Messages, 2s everywhere else, plus instant poll on resume
  useEffect(() => {
    if (!currentChef || !authToken) return;
    pollNow();

    const pollIntervalMs = activeSection === 'messages' ? 1000 : 2000;
    const interval = window.setInterval(pollNow, pollIntervalMs);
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
  }, [authToken, currentChef, activeSection, pollNow]);

  // Merge server + cloud notifications deduplicated by canonical message/notification key (3 days max)
  const nowMergeMs = Date.now();
  const notificationsMap = new Map<string, ChefNotification>();
  for (const n of serverNotifications) {
    if (!isWithinNotificationWindow(n.createdAtMs, nowMergeMs)) continue;
    const key = canonicalNotifDedupeKey(n);
    const isRead = Boolean(n.read || readKeyMap[key]);
    notificationsMap.set(key, isRead && !n.read ? { ...n, read: true } : n);
  }
  for (const n of cloudNotifications) {
    if (!isWithinNotificationWindow(n.createdAtMs, nowMergeMs)) continue;
    const key = canonicalNotifDedupeKey(n);
    const isRead = Boolean(n.read || readKeyMap[key]);
    const existing = notificationsMap.get(key);
    if (!existing) {
      notificationsMap.set(key, isRead && !n.read ? { ...n, read: true } : n);
    } else if (existing.read || isRead) {
      notificationsMap.set(key, { ...existing, read: true });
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

  const markKeysReadLocally = useCallback(
    (keys: string[]) => {
      if (!currentChefId || keys.length === 0) return;
      const ts = Date.now();
      setReadKeyMap((prev) => {
        const next = { ...prev };
        for (const k of keys) next[k] = ts;
        saveReadNotifKeys(currentChefId, next);
        return next;
      });
    },
    [currentChefId]
  );

  const dismissToast = useCallback(
    (id: string) => {
      const target = activeToasts.find((t) => t.id === id);
      if (target) {
        markKeysReadLocally([canonicalNotifDedupeKey(target)]);
      }
      setActiveToasts((prev) => prev.filter((t) => t.id !== id));
    },
    [activeToasts, markKeysReadLocally]
  );

  const markRead = useCallback(
    async (ids?: string[]) => {
      const idSet = ids && ids.length > 0 ? new Set(ids) : null;
      const keysToPersist: string[] = [];
      for (const n of [...serverNotifications, ...cloudNotifications]) {
        if (!idSet || idSet.has(n.id)) {
          keysToPersist.push(canonicalNotifDedupeKey(n));
        }
      }
      markKeysReadLocally(keysToPersist);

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
    [authToken, serverNotifications, cloudNotifications, markKeysReadLocally]
  );

  return {
    notifications,
    unreadCount,
    activeToasts,
    dismissToast,
    markRead,
    pollNow,
    decryptThreadsIfNeeded,
    supportsPush,
    notificationPermission,
    pushSubscribed,
    requestNotificationsNow,
    ensureOsNotificationPermission,
  };
}
