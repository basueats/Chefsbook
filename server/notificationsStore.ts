import fs from 'fs';
import type {
  Chef,
  ChefNotification,
  ChefNotificationType,
  DirectMessage,
  MessageThread,
  NavSection,
} from '../src/types.ts';
import { findChefByEmail, findChefById, getAllChefsAdmin } from './chefStore.ts';
import {
  computeChefProfileCompleteness,
  PROFILE_MINIMUM_COMPLETION_PCT,
} from '../src/utils/profileCompleteness.ts';
import { sendWebPushToRecipients } from './pushService.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';

const NOTIFICATIONS_FILE = resolveDataFilePath('notifications-db.json');
const MESSAGES_FILE = resolveDataFilePath('messages-db.json');
export const NOTIFICATION_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

function pruneExpiredNotifications(
  list: ChefNotification[],
  nowMs = Date.now()
): ChefNotification[] {
  const cutoffMs = nowMs - NOTIFICATION_MAX_AGE_MS;
  return list.filter((n) => typeof n.createdAtMs === 'number' && n.createdAtMs > cutoffMs);
}

interface NotificationsDb {
  byRecipient: Record<string, ChefNotification[]>;
  profileBoostNudgeSentByChefId?: Record<string, { sentAtMs: number; completionPct: number }>;
}

export interface StoredDirectMessage {
  id: string;
  senderId: string;
  senderEmail?: string;
  senderName: string;
  senderRole: string;
  senderWorkplace: string;
  senderExperienceYears: number;
  senderAvatar: string;
  recipientId: string;
  recipientEmail?: string;
  recipientName: string;
  recipientRole: string;
  recipientWorkplace: string;
  recipientExperienceYears: number;
  recipientAvatar: string;
  text: string;
  image?: string;
  ciphertext?: string;
  iv?: string;
  e2eeVersion?: string;
  senderPublicKey?: string;
  recipientPublicKey?: string;
  createdAtMs: number;
  time: string;
  deliveredAtMs?: number;
  seenAtMs?: number;
  readByRecipient: boolean;
  notificationSent?: boolean;
  pushDeliveredCount?: number;
}

interface MessagesDb {
  messages: StoredDirectMessage[];
}

function loadNotificationsDb(): NotificationsDb {
  try {
    if (fs.existsSync(NOTIFICATIONS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(NOTIFICATIONS_FILE, 'utf8'));
      const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<NotificationsDb>;
      if (parsed && parsed.byRecipient && typeof parsed.byRecipient === 'object') {
        return {
          byRecipient: parsed.byRecipient,
          profileBoostNudgeSentByChefId:
            parsed.profileBoostNudgeSentByChefId &&
            typeof parsed.profileBoostNudgeSentByChefId === 'object'
              ? parsed.profileBoostNudgeSentByChefId
              : {},
        };
      }
    }
  } catch {
    // start fresh
  }
  return { byRecipient: {}, profileBoostNudgeSentByChefId: {} };
}

function loadMessagesDb(): MessagesDb {
  try {
    if (fs.existsSync(MESSAGES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8')) as Partial<MessagesDb>;
      if (parsed && Array.isArray(parsed.messages)) {
        // Deduplicate any historical duplicate message IDs on boot
        const seen = new Set<string>();
        const deduped: StoredDirectMessage[] = [];
        for (const m of parsed.messages) {
          if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue;
          seen.add(m.id);
          deduped.push(m);
        }
        return { messages: deduped };
      }
    }
  } catch {
    // start fresh
  }
  return { messages: [] };
}

const notificationsDb: NotificationsDb = loadNotificationsDb();
const messagesDb: MessagesDb = loadMessagesDb();

function persistNotificationsDb() {
  safeWriteJsonAtomicSync(NOTIFICATIONS_FILE, notificationsDb);
}

function persistMessagesDb() {
  safeWriteJsonAtomicSync(MESSAGES_FILE, messagesDb);
}

function normalizeEmailKey(email?: string): string {
  const clean = (email || '').trim().toLowerCase();
  return clean ? `email:${clean}` : '';
}

export function pushChefNotification(params: {
  recipientIds: string[];
  recipientEmails?: string[];
  recipientFirebaseUids?: string[];
  type: ChefNotificationType;
  actorId: string;
  actorEmail?: string;
  actorName: string;
  actorAvatar: string;
  title: string;
  body: string;
  targetSection: NavSection;
  targetId?: string;
  linkUrl?: string;
  priority?: 'high' | 'normal';
  messageId?: string;
}): { created: number; pushPromise: Promise<number> } {
  const actorEmailLower = (params.actorEmail || '').trim().toLowerCase();
  const resolvedEmails = new Set(
    (params.recipientEmails || [])
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e && e !== actorEmailLower)
  );
  const resolvedUids = new Set(
    (params.recipientFirebaseUids || []).map((u) => u.trim()).filter(Boolean)
  );
  const resolvedIds = new Set(
    params.recipientIds.map((id) => id.trim()).filter((id) => id && id !== params.actorId)
  );

  for (const id of [...resolvedIds]) {
    const c = findChefById(id);
    if (c) {
      if (c.email && c.email.trim().toLowerCase() !== actorEmailLower) {
        resolvedEmails.add(c.email.trim().toLowerCase());
      }
      if (c.firebaseUid) resolvedUids.add(c.firebaseUid);
    }
  }
  for (const em of [...resolvedEmails]) {
    const c = findChefByEmail(em);
    if (c) {
      if (c.id && c.id !== params.actorId) resolvedIds.add(c.id);
      if (c.firebaseUid) resolvedUids.add(c.firebaseUid);
    }
  }

  const uniqueIds = Array.from(resolvedIds);
  const uniqueEmails = Array.from(resolvedEmails);
  const uniqueEmailKeys = uniqueEmails.map((e) => `email:${e}`);
  const storageKeys = [...uniqueIds, ...uniqueEmailKeys];
  if (storageKeys.length === 0) {
    return { created: 0, pushPromise: Promise.resolve(0) };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const safeMessageId =
    typeof params.messageId === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(params.messageId)
      ? params.messageId
      : undefined;
  const sharedNotifId = safeMessageId
    ? `dm-ntf-${safeMessageId}`
    : `ntf-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  const priority = params.priority || (params.type === 'message' ? 'high' : 'normal');
  let safeLinkUrl: string | undefined;
  if (typeof params.linkUrl === 'string' && params.linkUrl.trim()) {
    try {
      const parsed = new URL(params.linkUrl.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        safeLinkUrl = parsed.href.slice(0, 500);
      }
    } catch {
      safeLinkUrl = undefined;
    }
  }
  let created = 0;

  for (const key of storageKeys) {
    const existing = pruneExpiredNotifications(
      Array.isArray(notificationsDb.byRecipient[key]) ? notificationsDb.byRecipient[key] : [],
      nowMs
    );
    // Idempotent: never insert duplicate notification for the same messageId
    if (existing.some((n) => n.id === sharedNotifId)) {
      notificationsDb.byRecipient[key] = existing;
      continue;
    }

    const notif: ChefNotification = {
      id: sharedNotifId,
      recipientId: key,
      type: params.type,
      actorId: params.actorId,
      actorName: params.actorName.slice(0, 80),
      actorAvatar: params.actorAvatar || '',
      title: params.title.slice(0, 140),
      body: params.body.slice(0, 260),
      createdAt: nowIso,
      createdAtMs: nowMs,
      read: false,
      targetSection: params.targetSection,
      targetId: params.targetId,
      ...(safeLinkUrl ? { linkUrl: safeLinkUrl } : {}),
      priority,
      messageId: safeMessageId,
    };

    notificationsDb.byRecipient[key] = [notif, ...existing].slice(0, 80);
    created += 1;
  }

  if (created > 0) {
    persistNotificationsDb();
  }

  // Dispatch real Web Push alerts so locked phones & backgrounded apps wake up immediately
  const deepUrl =
    params.targetSection === 'messages' && params.targetId
      ? `/?section=messages&targetId=${encodeURIComponent(params.targetId)}`
      : `/?section=${encodeURIComponent(params.targetSection)}`;

  const pushPromise = sendWebPushToRecipients({
    recipientIds: uniqueIds,
    recipientEmails: uniqueEmails,
    recipientFirebaseUids: Array.from(resolvedUids),
    actorId: params.actorId,
    actorEmail: actorEmailLower,
    payload: {
      title: params.title.slice(0, 140),
      body: params.body.slice(0, 260),
      tag: sharedNotifId,
      targetSection: params.targetSection,
      targetId: params.targetId,
      url: deepUrl,
      priority,
    },
  }).catch(() => 0);

  return { created, pushPromise };
}

export function getNotificationsForChef(
  chefId: string,
  chefEmail?: string
): {
  notifications: ChefNotification[];
  unreadCount: number;
} {
  const nowMs = Date.now();
  const rawByIdList = Array.isArray(notificationsDb.byRecipient[chefId])
    ? notificationsDb.byRecipient[chefId]
    : [];
  const byIdList = pruneExpiredNotifications(rawByIdList, nowMs);
  const emailKey = normalizeEmailKey(chefEmail);
  const rawByEmailList =
    emailKey && Array.isArray(notificationsDb.byRecipient[emailKey])
      ? notificationsDb.byRecipient[emailKey]
      : [];
  const byEmailList = pruneExpiredNotifications(rawByEmailList, nowMs);

  let prunedAny = false;
  if (byIdList.length !== rawByIdList.length) {
    notificationsDb.byRecipient[chefId] = byIdList;
    prunedAny = true;
  }
  if (emailKey && byEmailList.length !== rawByEmailList.length) {
    notificationsDb.byRecipient[emailKey] = byEmailList;
    prunedAny = true;
  }
  if (prunedAny) {
    persistNotificationsDb();
  }

  const mergedById = new Map<string, ChefNotification>();
  for (const item of [...byIdList, ...byEmailList]) {
    const prev = mergedById.get(item.id);
    if (!prev) {
      mergedById.set(item.id, item);
    } else if (prev.read || item.read) {
      mergedById.set(item.id, { ...prev, read: true });
    }
  }

  const list = Array.from(mergedById.values())
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .slice(0, 80);
  const unreadCount = list.filter((n) => !n.read).length;
  return { notifications: list, unreadCount };
}

export function markNotificationsReadInDb(
  chefId: string,
  notificationIds?: string[],
  chefEmail?: string
): { unreadCount: number } {
  const nowMs = Date.now();
  const idSet =
    Array.isArray(notificationIds) && notificationIds.length > 0 ? new Set(notificationIds) : null;
  const keys = [chefId];
  const emailKey = normalizeEmailKey(chefEmail);
  if (emailKey) keys.push(emailKey);

  let changed = false;
  for (const key of keys) {
    const rawList = Array.isArray(notificationsDb.byRecipient[key])
      ? notificationsDb.byRecipient[key]
      : [];
    if (rawList.length === 0) continue;
    const freshList = pruneExpiredNotifications(rawList, nowMs);
    notificationsDb.byRecipient[key] = freshList.map((n) =>
      !idSet || idSet.has(n.id) ? { ...n, read: true } : n
    );
    changed = true;
  }

  if (changed) {
    persistNotificationsDb();
  }
  return { unreadCount: getNotificationsForChef(chefId, chefEmail).unreadCount };
}

export async function sendDirectMessageInDb(params: {
  id?: string;
  createdAtMs?: number;
  sender: Chef;
  recipient: {
    id: string;
    email?: string;
    name: string;
    title?: string;
    currentWorkplace?: string;
    experienceYears?: number;
    avatar?: string;
  };
  text: string;
  image?: string;
  ciphertext?: string;
  iv?: string;
  e2eeVersion?: string;
  senderPublicKey?: string;
  recipientPublicKey?: string;
  notificationOverride?: {
    type?: ChefNotificationType;
    title?: string;
    body?: string;
    targetSection?: NavSection;
    targetId?: string;
  };
}): Promise<{
  message: StoredDirectMessage;
  deduplicated: boolean;
  notificationSent: boolean;
  pushDeliveredCount: number;
}> {
  const nowMs =
    typeof params.createdAtMs === 'number' &&
    Number.isFinite(params.createdAtMs) &&
    params.createdAtMs > 0 &&
    Math.abs(Date.now() - params.createdAtMs) < 24 * 60 * 60 * 1000
      ? Math.round(params.createdAtMs)
      : Date.now();

  const requestedId =
    typeof params.id === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(params.id.trim())
      ? params.id.trim()
      : `dm-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;

  // Idempotent guard: NEVER create a second copy when the same client message ID arrives again
  const existing = messagesDb.messages.find((m) => m.id === requestedId);
  if (existing) {
    return {
      message: existing,
      deduplicated: true,
      notificationSent: Boolean(existing.notificationSent ?? true),
      pushDeliveredCount: existing.pushDeliveredCount ?? 0,
    };
  }

  const time = new Date(nowMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const senderEmail = (params.sender.email || '').trim().toLowerCase();
  const recipientEmail = (params.recipient.email || '').trim().toLowerCase();
  const isEncrypted = Boolean(params.ciphertext && params.iv);

  const msg: StoredDirectMessage = {
    id: requestedId,
    senderId: params.sender.id,
    senderEmail: senderEmail || undefined,
    senderName: params.sender.name,
    senderRole: params.sender.title || 'Chef',
    senderWorkplace: params.sender.currentWorkplace || 'Chefsbook Kitchen',
    senderExperienceYears: params.sender.experienceYears || 1,
    senderAvatar: params.sender.avatar || '',
    recipientId: params.recipient.id,
    recipientEmail: recipientEmail || undefined,
    recipientName: params.recipient.name,
    recipientRole: params.recipient.title || 'Chef',
    recipientWorkplace: params.recipient.currentWorkplace || 'Chefsbook Kitchen',
    recipientExperienceYears: params.recipient.experienceYears || 1,
    recipientAvatar: params.recipient.avatar || '',
    // When end-to-end encrypted, store ZERO plaintext or image bytes on the server
    text: isEncrypted ? '' : params.text.slice(0, 1500),
    image: isEncrypted ? undefined : params.image,
    ciphertext: isEncrypted ? params.ciphertext : undefined,
    iv: isEncrypted ? params.iv : undefined,
    e2eeVersion: isEncrypted ? params.e2eeVersion : undefined,
    senderPublicKey: isEncrypted ? params.senderPublicKey : undefined,
    recipientPublicKey: isEncrypted ? params.recipientPublicKey : undefined,
    createdAtMs: nowMs,
    time,
    deliveredAtMs: undefined,
    seenAtMs: undefined,
    readByRecipient: false,
    notificationSent: true,
    pushDeliveredCount: 0,
  };

  messagesDb.messages.push(msg);
  if (messagesDb.messages.length > 5000) {
    messagesDb.messages = messagesDb.messages.slice(-5000);
  }
  persistMessagesDb();

  // Always dispatch HIGH-PRIORITY notification (in-app + Web Push)
  // Never leak encrypted message contents into push payloads
  const notifBody = isEncrypted
    ? 'End-to-end encrypted message — tap to open'
    : msg.text || (msg.image ? 'Sent a kitchen photo' : 'Sent a message');

  const override = params.notificationOverride;
  const { created, pushPromise } = pushChefNotification({
    recipientIds: [params.recipient.id],
    recipientEmails: recipientEmail ? [recipientEmail] : undefined,
    type: override?.type || 'message',
    actorId: params.sender.id,
    actorEmail: senderEmail,
    actorName: params.sender.name,
    actorAvatar: params.sender.avatar || '',
    title: override?.title || `New message from ${params.sender.name}`,
    body: override?.body || notifBody,
    targetSection: override?.targetSection || 'messages',
    targetId: override?.targetId ?? params.sender.id,
    priority: 'high',
    messageId: msg.id,
  });

  const pushDeliveredCount = await pushPromise;
  msg.notificationSent = created > 0 || pushDeliveredCount > 0;
  msg.pushDeliveredCount = pushDeliveredCount;
  persistMessagesDb();

  return {
    message: msg,
    deduplicated: false,
    notificationSent: Boolean(msg.notificationSent),
    pushDeliveredCount,
  };
}

export function getMessageThreadsForChef(chefId: string, chefEmail?: string): MessageThread[] {
  const cleanEmail = (chefEmail || '').trim().toLowerCase();
  const threadMap = new Map<string, MessageThread & { lastMs: number }>();
  let deliveryStamped = false;
  const nowMs = Date.now();

  for (const m of messagesDb.messages) {
    const isMine =
      m.senderId === chefId || (Boolean(cleanEmail) && m.senderEmail?.toLowerCase() === cleanEmail);
    const isForMe =
      m.recipientId === chefId ||
      (Boolean(cleanEmail) && m.recipientEmail?.toLowerCase() === cleanEmail);
    if (!isMine && !isForMe) continue;

    // Automatically stamp deliveredAtMs as soon as the recipient device fetches their threads
    if (isForMe && !isMine && !m.deliveredAtMs) {
      m.deliveredAtMs = nowMs;
      deliveryStamped = true;
    }

    const otherId = isMine ? m.recipientId : m.senderId;
    const otherName = isMine ? m.recipientName : m.senderName;
    const otherRole = isMine ? m.recipientRole : m.senderRole;
    const otherWorkplace = isMine ? m.recipientWorkplace : m.senderWorkplace;
    const otherExp = isMine ? m.recipientExperienceYears : m.senderExperienceYears;
    const otherAvatar = isMine ? m.recipientAvatar : m.senderAvatar;

    const status: DirectMessage['status'] = m.readByRecipient
      ? 'seen'
      : m.deliveredAtMs
      ? 'delivered'
      : 'sent';

    const dm: DirectMessage = {
      id: m.id,
      sender: isMine ? 'me' : 'them',
      text: m.text,
      image: m.image,
      time: m.time,
      createdAtMs: m.createdAtMs,
      status,
      deliveredAtMs: m.deliveredAtMs,
      seenAtMs: m.seenAtMs,
      notificationSent: m.notificationSent ?? true,
      pushDeliveredCount: m.pushDeliveredCount,
      encrypted: Boolean(m.ciphertext && m.iv),
      ciphertext: m.ciphertext,
      iv: m.iv,
      e2eeVersion: m.e2eeVersion,
      senderPublicKey: m.senderPublicKey,
      recipientPublicKey: m.recipientPublicKey,
    };

    const existing = threadMap.get(otherId);
    if (!existing) {
      threadMap.set(otherId, {
        id: `thread-${otherId}`,
        participantId: otherId,
        participantName: otherName,
        participantRole: otherRole,
        participantWorkplace: otherWorkplace,
        participantExperienceYears: otherExp,
        participantAvatar: otherAvatar,
        unread: isForMe && !m.readByRecipient,
        messages: [dm],
        lastMs: m.createdAtMs,
      });
    } else {
      if (!existing.messages.some((item) => item.id === dm.id)) {
        existing.messages.push(dm);
      }
      if (isForMe && !m.readByRecipient) existing.unread = true;
      if (m.createdAtMs > existing.lastMs) {
        existing.lastMs = m.createdAtMs;
        if (otherAvatar) existing.participantAvatar = otherAvatar;
        if (otherName) existing.participantName = otherName;
      }
    }
  }

  if (deliveryStamped) {
    persistMessagesDb();
  }

  return Array.from(threadMap.values())
    .sort((a, b) => b.lastMs - a.lastMs)
    .map(({ lastMs: _lastMs, ...thread }) => ({
      ...thread,
      messages: thread.messages.sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0)),
    }));
}

export function markThreadReadInDb(
  chefId: string,
  participantId: string,
  chefEmail?: string
): boolean {
  const cleanEmail = (chefEmail || '').trim().toLowerCase();
  const nowMs = Date.now();
  let changed = false;
  for (const m of messagesDb.messages) {
    const isForMe =
      m.recipientId === chefId ||
      (Boolean(cleanEmail) && m.recipientEmail?.toLowerCase() === cleanEmail);
    if (isForMe && m.senderId === participantId && (!m.readByRecipient || !m.seenAtMs)) {
      m.readByRecipient = true;
      m.deliveredAtMs = m.deliveredAtMs || nowMs;
      m.seenAtMs = m.seenAtMs || nowMs;
      changed = true;
    }
  }
  if (changed) {
    persistMessagesDb();
  }
  return changed;
}

export interface ProfileBoostNudgeSummary {
  minThresholdPct: number;
  totalChefsChecked: number;
  totalBelowThreshold: number;
  notifiedCount: number;
  skippedAboveThresholdCount: number;
  skippedAlreadyNotifiedCount: number;
  notifiedChefs: Array<{ id: string; name: string; email: string; percentage: number }>;
}

let incompleteNudgeInFlight: Promise<ProfileBoostNudgeSummary> | null = null;

const ADMIN_OUTREACH_EMAILS = new Set(['supritamone@gmail.com']);

function resolveCampaignSenderChef(explicitSender?: Chef): Chef {
  if (explicitSender && explicitSender.id) return explicitSender;
  const adminChef = findChefByEmail('supritamone@gmail.com');
  if (adminChef) return adminChef;
  return {
    id: 'chefsbook-admin-supritamone',
    name: 'Dr Supritam Basu',
    email: 'supritamone@gmail.com',
    phone: '',
    currentWorkplace: 'Chefsbook Administration',
    title: 'Founder & Administrator',
    city: 'Global',
    country: 'International',
    avatar: '/icon.svg',
    cuisines: ['International'],
    experienceYears: 10,
    verified: true,
    emailVerified: true,
    bio: 'Official Chefsbook Admin & Visibility Team.',
    languages: ['English'],
  };
}

/**
 * Automatically sends a login DM + notification from Admin whenever
 * a chef logs in with profile completion strictly below the 60% minimum.
 */
export async function sendLoginProfileCompletionReminder(targetChef: Chef): Promise<boolean> {
  if (!targetChef || !targetChef.id) return false;
  const cleanEmail = (targetChef.email || '').trim().toLowerCase();
  if (ADMIN_OUTREACH_EMAILS.has(cleanEmail)) return false;

  const completeness = computeChefProfileCompleteness(targetChef);
  if (completeness.percentage >= PROFILE_MINIMUM_COMPLETION_PCT) {
    return false;
  }

  const senderChef = resolveCampaignSenderChef();
  if (targetChef.id === senderChef.id) return false;

  const loginOrdinal = Math.max(1, Number(targetChef.loginCount) || 1);
  const campaignMsgId = `login-nudge-${targetChef.id}-v${loginOrdinal}`;
  const firstName = (targetChef.name || 'Chef').trim().split(/\s+/)[0] || 'Chef';
  const topMissing = completeness.missingItems.slice(0, 3).join(', ');
  const messageText = `Complete your profile to get more visibility. Hi ${firstName}, your Chefsbook profile is currently ${completeness.percentage}% complete (${PROFILE_MINIMUM_COMPLETION_PCT}% is the minimum). Add ${topMissing} to reach ${PROFILE_MINIMUM_COMPLETION_PCT}%+ and stand out across feeds and search.`;

  await sendDirectMessageInDb({
    id: campaignMsgId,
    sender: senderChef,
    recipient: targetChef,
    text: messageText,
    notificationOverride: {
      type: 'profile',
      title: `Complete your profile to get more visibility (${completeness.percentage}% / ${PROFILE_MINIMUM_COMPLETION_PCT}% min)`,
      body: `Complete at least ${PROFILE_MINIMUM_COMPLETION_PCT}% of your chef profile to get more visibility on Chefsbook.`,
      targetSection: 'chefs',
      targetId: targetChef.id,
    },
  });

  if (!notificationsDb.profileBoostNudgeSentByChefId) {
    notificationsDb.profileBoostNudgeSentByChefId = {};
  }
  notificationsDb.profileBoostNudgeSentByChefId[targetChef.id] = {
    sentAtMs: Date.now(),
    completionPct: completeness.percentage,
  };
  persistNotificationsDb();
  return true;
}

export function getAdminOutreachLogs(limit = 60): Array<{
  id: string;
  recipientId: string;
  recipientName: string;
  recipientEmail: string;
  senderEmail: string;
  text: string;
  time: string;
  createdAtMs: number;
  readByRecipient: boolean;
}> {
  return messagesDb.messages
    .filter(
      (m) =>
        ADMIN_OUTREACH_EMAILS.has((m.senderEmail || '').trim().toLowerCase()) ||
        m.id.startsWith('login-nudge-') ||
        m.id.startsWith('pbost-')
    )
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .slice(0, Math.max(1, limit))
    .map((m) => ({
      id: m.id,
      recipientId: m.recipientId,
      recipientName: m.recipientName,
      recipientEmail: m.recipientEmail || '',
      senderEmail: m.senderEmail || 'supritamone@gmail.com',
      text: m.text,
      time: m.time,
      createdAtMs: m.createdAtMs,
      readByRecipient: Boolean(m.readByRecipient),
    }));
}

/**
 * Sends a direct message AND in-app / Web Push notification exclusively to registered
 * chefs whose profile completion is strictly below the 60% minimum threshold.
 */
export async function notifyIncompleteProfilesUnder30Pct(params?: {
  senderChef?: Chef;
  minThresholdPct?: number;
  customMessage?: string;
  resendToAll?: boolean;
}): Promise<ProfileBoostNudgeSummary> {
  if (incompleteNudgeInFlight && !params?.resendToAll && !params?.customMessage) {
    return incompleteNudgeInFlight;
  }

  const run = async (): Promise<ProfileBoostNudgeSummary> => {
    const minThresholdPct =
      typeof params?.minThresholdPct === 'number' &&
      params.minThresholdPct > 0 &&
      params.minThresholdPct <= 100
        ? Math.round(params.minThresholdPct)
        : PROFILE_MINIMUM_COMPLETION_PCT;
    const resendToAll = Boolean(params?.resendToAll);
    const customMsg = typeof params?.customMessage === 'string' ? params.customMessage.trim() : '';

    if (!notificationsDb.profileBoostNudgeSentByChefId) {
      notificationsDb.profileBoostNudgeSentByChefId = {};
    }

    const senderChef = resolveCampaignSenderChef(params?.senderChef);
    const allChefs = getAllChefsAdmin();

    let totalBelowThreshold = 0;
    let skippedAboveThresholdCount = 0;
    let skippedAlreadyNotifiedCount = 0;
    const notifiedChefs: Array<{ id: string; name: string; email: string; percentage: number }> = [];

    for (const targetChef of allChefs) {
      if (!targetChef || !targetChef.id || targetChef.id === senderChef.id) continue;
      if (targetChef.id.startsWith('chef-net-') || targetChef.id.startsWith('gronda-chef-')) continue;
      if (ADMIN_OUTREACH_EMAILS.has((targetChef.email || '').trim().toLowerCase())) continue;

      const completeness = computeChefProfileCompleteness(targetChef);
      if (completeness.percentage >= minThresholdPct) {
        skippedAboveThresholdCount += 1;
        continue;
      }

      totalBelowThreshold += 1;
      const alreadySent = Boolean(notificationsDb.profileBoostNudgeSentByChefId[targetChef.id]);
      if (alreadySent && !resendToAll) {
        skippedAlreadyNotifiedCount += 1;
        continue;
      }

      const firstName = (targetChef.name || 'Chef').trim().split(/\s+/)[0] || 'Chef';
      const topMissing = completeness.missingItems.slice(0, 3).join(', ');
      const messageText = customMsg
        ? customMsg
            .replace(/\{\{name\}\}/gi, firstName)
            .replace(/\{\{percentage\}\}/gi, `${completeness.percentage}%`)
        : `Complete your profile to get more visibility. Hi ${firstName}, your Chefsbook profile is ${completeness.percentage}% complete (below our ${minThresholdPct}% minimum). Update (${topMissing}) to boost your visibility across feeds and search!`;

      const campaignMsgId = resendToAll
        ? `pbost-${targetChef.id}-${Date.now()}`
        : `pbost-v2-${targetChef.id}`;

      await sendDirectMessageInDb({
        id: campaignMsgId,
        sender: senderChef,
        recipient: targetChef,
        text: messageText,
        notificationOverride: {
          type: 'profile',
          title: `Complete your profile to get more visibility (${completeness.percentage}% complete)`,
          body: `Complete at least ${minThresholdPct}% of your chef profile for greater visibility across Chefsbook. Tap to update now.`,
          targetSection: 'chefs',
          targetId: targetChef.id,
        },
      });

      notificationsDb.profileBoostNudgeSentByChefId[targetChef.id] = {
        sentAtMs: Date.now(),
        completionPct: completeness.percentage,
      };
      notifiedChefs.push({
        id: targetChef.id,
        name: targetChef.name,
        email: targetChef.email,
        percentage: completeness.percentage,
      });
    }

    if (notifiedChefs.length > 0) {
      persistNotificationsDb();
    }

    return {
      minThresholdPct,
      totalChefsChecked: allChefs.length,
      totalBelowThreshold,
      notifiedCount: notifiedChefs.length,
      skippedAboveThresholdCount,
      skippedAlreadyNotifiedCount,
      notifiedChefs,
    };
  };

  if (!params?.resendToAll && !params?.customMessage) {
    incompleteNudgeInFlight = run().finally(() => {
      incompleteNudgeInFlight = null;
    });
    return incompleteNudgeInFlight;
  }
  return run();
}
