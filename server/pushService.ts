import fs from 'fs';
import * as webpushNs from 'web-push';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';

type WebPushApi = typeof webpushNs;
const webpush: WebPushApi =
  typeof webpushNs.generateVAPIDKeys === 'function'
    ? webpushNs
    : ((webpushNs as unknown as { default?: WebPushApi }).default as WebPushApi);

const VAPID_KEYS_FILE = resolveDataFilePath('vapid-keys.json');
const SUBSCRIPTIONS_FILE = resolveDataFilePath('push-subscriptions.json');

interface VapidKeysRecord {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  chefId: string;
  chefEmail?: string;
  updatedAt: string;
}

interface SubscriptionsDb {
  items: StoredPushSubscription[];
}

function loadOrCreateVapidKeys(): VapidKeysRecord {
  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:notifications@chefsbook.app').trim();

  if (envPub && envPriv) {
    return { publicKey: envPub, privateKey: envPriv, subject };
  }

  try {
    if (fs.existsSync(VAPID_KEYS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(VAPID_KEYS_FILE, 'utf8')) as Partial<VapidKeysRecord>;
      if (parsed.publicKey && parsed.privateKey) {
        return {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject: parsed.subject || subject,
        };
      }
    }
  } catch {
    // regenerate below
  }

  const generated = webpush.generateVAPIDKeys();
  const record: VapidKeysRecord = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
  };
  try {
    safeWriteJsonAtomicSync(VAPID_KEYS_FILE, JSON.stringify(record));
  } catch {
    // ignore disk errors
  }
  return record;
}

const vapidKeys = loadOrCreateVapidKeys();
webpush.setVapidDetails(vapidKeys.subject, vapidKeys.publicKey, vapidKeys.privateKey);

function loadSubscriptions(): SubscriptionsDb {
  try {
    if (fs.existsSync(SUBSCRIPTIONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SUBSCRIPTIONS_FILE, 'utf8')) as Partial<SubscriptionsDb>;
      if (parsed && Array.isArray(parsed.items)) {
        return { items: parsed.items };
      }
    }
  } catch {
    // start fresh
  }
  return { items: [] };
}

const subscriptionsDb: SubscriptionsDb = loadSubscriptions();

function persistSubscriptions() {
  safeWriteJsonAtomicSync(SUBSCRIPTIONS_FILE, JSON.stringify(subscriptionsDb));
}

export function getVapidPublicKey(): string {
  return vapidKeys.publicKey;
}

export function savePushSubscriptionForChef(params: {
  chefId: string;
  chefEmail?: string;
  subscription: {
    endpoint?: unknown;
    expirationTime?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
}): boolean {
  const endpoint =
    typeof params.subscription?.endpoint === 'string' ? params.subscription.endpoint.trim() : '';
  const p256dh =
    typeof params.subscription?.keys?.p256dh === 'string'
      ? params.subscription.keys.p256dh.trim()
      : '';
  const auth =
    typeof params.subscription?.keys?.auth === 'string' ? params.subscription.keys.auth.trim() : '';

  if (!endpoint.startsWith('https://') || !p256dh || !auth) {
    return false;
  }

  const normalizedEmail = (params.chefEmail || '').trim().toLowerCase();
  const record: StoredPushSubscription = {
    endpoint,
    expirationTime:
      typeof params.subscription.expirationTime === 'number'
        ? params.subscription.expirationTime
        : null,
    keys: { p256dh, auth },
    chefId: params.chefId,
    chefEmail: normalizedEmail || undefined,
    updatedAt: new Date().toISOString(),
  };

  const existingIdx = subscriptionsDb.items.findIndex((s) => s.endpoint === endpoint);
  if (existingIdx >= 0) {
    subscriptionsDb.items[existingIdx] = record;
  } else {
    subscriptionsDb.items.push(record);
    if (subscriptionsDb.items.length > 2000) {
      subscriptionsDb.items = subscriptionsDb.items.slice(-2000);
    }
  }
  persistSubscriptions();
  return true;
}

export function removePushSubscription(endpoint: string): void {
  const clean = endpoint.trim();
  if (!clean) return;
  const before = subscriptionsDb.items.length;
  subscriptionsDb.items = subscriptionsDb.items.filter((s) => s.endpoint !== clean);
  if (subscriptionsDb.items.length !== before) {
    persistSubscriptions();
  }
}

export async function sendWebPushToRecipients(params: {
  recipientIds: string[];
  recipientEmails?: string[];
  actorId?: string;
  payload: {
    title: string;
    body: string;
    tag?: string;
    targetSection?: string;
    targetId?: string;
    url?: string;
    priority?: 'high' | 'normal';
  };
}): Promise<number> {
  const idSet = new Set(params.recipientIds.map((id) => id.trim()).filter(Boolean));
  const emailSet = new Set(
    (params.recipientEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean)
  );

  const targets = subscriptionsDb.items.filter((sub) => {
    if (params.actorId && sub.chefId === params.actorId) return false;
    if (idSet.has(sub.chefId)) return true;
    if (sub.chefEmail && emailSet.has(sub.chefEmail)) return true;
    return false;
  });

  if (targets.length === 0) return 0;

  const jsonPayload = JSON.stringify({
    title: params.payload.title,
    body: params.payload.body,
    tag: params.payload.tag || `chefsbook-${Date.now()}`,
    targetSection: params.payload.targetSection || 'feed',
    targetId: params.payload.targetId,
    url: params.payload.url || '/',
    priority: params.payload.priority || 'normal',
  });

  const staleEndpoints: string[] = [];
  let sentCount = 0;

  await Promise.all(
    targets.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            expirationTime: sub.expirationTime ?? null,
            keys: sub.keys,
          },
          jsonPayload,
          { TTL: 86400, urgency: 'high' }
        );
        sentCount += 1;
      } catch (err: unknown) {
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err
            ? Number((err as { statusCode?: unknown }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          staleEndpoints.push(sub.endpoint);
        }
      }
    })
  );

  if (staleEndpoints.length > 0) {
    const staleSet = new Set(staleEndpoints);
    subscriptionsDb.items = subscriptionsDb.items.filter((s) => !staleSet.has(s.endpoint));
    persistSubscriptions();
  }

  return sentCount;
}
