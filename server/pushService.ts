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
  firebaseUid?: string;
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

export function getSubscribedChefIds(): string[] {
  return Array.from(new Set(subscriptionsDb.items.map((s) => s.chefId).filter(Boolean)));
}

export function getSubscriptionCountForChef(chefId: string, chefEmail?: string): number {
  const cleanId = chefId.trim();
  const cleanEmail = (chefEmail || '').trim().toLowerCase();
  return subscriptionsDb.items.filter(
    (s) => s.chefId === cleanId || (cleanEmail && s.chefEmail === cleanEmail)
  ).length;
}

function parseSubscriptionFields(subscription: {
  endpoint?: unknown;
  expirationTime?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown };
}): { endpoint: string; expirationTime: number | null; p256dh: string; auth: string } | null {
  const endpoint =
    typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
  const p256dh =
    typeof subscription?.keys?.p256dh === 'string' ? subscription.keys.p256dh.trim() : '';
  const auth =
    typeof subscription?.keys?.auth === 'string' ? subscription.keys.auth.trim() : '';

  if (!endpoint.startsWith('https://') || !p256dh || !auth) {
    return null;
  }

  return {
    endpoint,
    expirationTime: typeof subscription.expirationTime === 'number' ? subscription.expirationTime : null,
    p256dh,
    auth,
  };
}

export function savePushSubscriptionForChef(params: {
  chefId: string;
  chefEmail?: string;
  firebaseUid?: string;
  subscription: {
    endpoint?: unknown;
    expirationTime?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
}): boolean {
  const parsed = parseSubscriptionFields(params.subscription);
  if (!parsed) return false;

  const normalizedEmail = (params.chefEmail || '').trim().toLowerCase();
  const cleanUid = (params.firebaseUid || '').trim();
  const record: StoredPushSubscription = {
    endpoint: parsed.endpoint,
    expirationTime: parsed.expirationTime,
    keys: { p256dh: parsed.p256dh, auth: parsed.auth },
    chefId: params.chefId,
    chefEmail: normalizedEmail || undefined,
    firebaseUid: cleanUid || undefined,
    updatedAt: new Date().toISOString(),
  };

  const existingIdx = subscriptionsDb.items.findIndex((s) => s.endpoint === parsed.endpoint);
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

export function renewPushSubscription(params: {
  oldEndpoint: string;
  subscription: {
    endpoint?: unknown;
    expirationTime?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
}): boolean {
  const cleanOld = params.oldEndpoint.trim();
  if (!cleanOld) return false;
  const existingIdx = subscriptionsDb.items.findIndex((s) => s.endpoint === cleanOld);
  if (existingIdx < 0) return false;

  const parsed = parseSubscriptionFields(params.subscription);
  if (!parsed) return false;

  const prev = subscriptionsDb.items[existingIdx];
  subscriptionsDb.items[existingIdx] = {
    ...prev,
    endpoint: parsed.endpoint,
    expirationTime: parsed.expirationTime,
    keys: { p256dh: parsed.p256dh, auth: parsed.auth },
    updatedAt: new Date().toISOString(),
  };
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
  recipientFirebaseUids?: string[];
  actorId?: string;
  actorEmail?: string;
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
  const uidSet = new Set(
    (params.recipientFirebaseUids || []).map((u) => u.trim()).filter(Boolean)
  );
  for (const uid of uidSet) {
    if (uid.length >= 8) idSet.add(`chef-g-${uid.slice(0, 8)}`);
  }
  const actorEmailLower = (params.actorEmail || '').trim().toLowerCase();

  const targets = subscriptionsDb.items.filter((sub) => {
    if (params.actorId && sub.chefId === params.actorId) return false;
    if (actorEmailLower && sub.chefEmail && sub.chefEmail === actorEmailLower) return false;
    if (idSet.has(sub.chefId)) return true;
    if (sub.chefEmail && emailSet.has(sub.chefEmail)) return true;
    if (sub.firebaseUid && uidSet.has(sub.firebaseUid)) return true;
    if (sub.firebaseUid && idSet.has(`chef-g-${sub.firebaseUid.slice(0, 8)}`)) return true;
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
        if (statusCode === 404 || statusCode === 410 || statusCode === 401 || statusCode === 403) {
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
