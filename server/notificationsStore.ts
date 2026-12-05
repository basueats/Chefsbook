import fs from 'fs';
import type {
  Chef,
  ChefNotification,
  ChefNotificationType,
  DirectMessage,
  MessageThread,
  NavSection,
} from '../src/types.ts';
import { sendWebPushToRecipients } from './pushService.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';

const NOTIFICATIONS_FILE = resolveDataFilePath('notifications-db.json');
const MESSAGES_FILE = resolveDataFilePath('messages-db.json');

interface NotificationsDb {
  byRecipient: Record<string, ChefNotification[]>;
}

interface StoredDirectMessage {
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
  createdAtMs: number;
  time: string;
  readByRecipient: boolean;
}

interface MessagesDb {
  messages: StoredDirectMessage[];
}

function loadNotificationsDb(): NotificationsDb {
  try {
    if (fs.existsSync(NOTIFICATIONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(NOTIFICATIONS_FILE, 'utf8')) as Partial<NotificationsDb>;
      if (parsed && parsed.byRecipient && typeof parsed.byRecipient === 'object') {
        return { byRecipient: parsed.byRecipient };
      }
    }
  } catch {
    // start fresh
  }
  return { byRecipient: {} };
}

function loadMessagesDb(): MessagesDb {
  try {
    if (fs.existsSync(MESSAGES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8')) as Partial<MessagesDb>;
      if (parsed && Array.isArray(parsed.messages)) {
        return { messages: parsed.messages };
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
  safeWriteJsonAtomicSync(NOTIFICATIONS_FILE, JSON.stringify(notificationsDb));
}

function persistMessagesDb() {
  safeWriteJsonAtomicSync(MESSAGES_FILE, JSON.stringify(messagesDb));
}

function normalizeEmailKey(email?: string): string {
  const clean = (email || '').trim().toLowerCase();
  return clean ? `email:${clean}` : '';
}

export function pushChefNotification(params: {
  recipientIds: string[];
  recipientEmails?: string[];
  type: ChefNotificationType;
  actorId: string;
  actorEmail?: string;
  actorName: string;
  actorAvatar: string;
  title: string;
  body: string;
  targetSection: NavSection;
  targetId?: string;
}): number {
  const actorEmailLower = (params.actorEmail || '').trim().toLowerCase();
  const uniqueIds = Array.from(
    new Set(params.recipientIds.map((id) => id.trim()).filter((id) => id && id !== params.actorId))
  );
  const uniqueEmailKeys = Array.from(
    new Set(
      (params.recipientEmails || [])
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e && e !== actorEmailLower)
        .map((e) => `email:${e}`)
    )
  );
  const storageKeys = [...uniqueIds, ...uniqueEmailKeys];
  if (storageKeys.length === 0) return 0;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const sharedNotifId = `ntf-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  let created = 0;

  for (const key of storageKeys) {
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
    };

    const existing = Array.isArray(notificationsDb.byRecipient[key])
      ? notificationsDb.byRecipient[key]
      : [];
    notificationsDb.byRecipient[key] = [notif, ...existing].slice(0, 80);
    created += 1;
  }

  persistNotificationsDb();

  // Also dispatch real Web Push alerts so locked phones & backgrounded apps wake up immediately
  void sendWebPushToRecipients({
    recipientIds: uniqueIds,
    recipientEmails: params.recipientEmails,
    actorId: params.actorId,
    payload: {
      title: params.title.slice(0, 140),
      body: params.body.slice(0, 260),
      tag: sharedNotifId,
      targetSection: params.targetSection,
      targetId: params.targetId,
      url: '/',
    },
  }).catch(() => {});

  return created;
}

export function getNotificationsForChef(
  chefId: string,
  chefEmail?: string
): {
  notifications: ChefNotification[];
  unreadCount: number;
} {
  const byIdList = Array.isArray(notificationsDb.byRecipient[chefId])
    ? notificationsDb.byRecipient[chefId]
    : [];
  const emailKey = normalizeEmailKey(chefEmail);
  const byEmailList =
    emailKey && Array.isArray(notificationsDb.byRecipient[emailKey])
      ? notificationsDb.byRecipient[emailKey]
      : [];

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
  const idSet =
    Array.isArray(notificationIds) && notificationIds.length > 0 ? new Set(notificationIds) : null;
  const keys = [chefId];
  const emailKey = normalizeEmailKey(chefEmail);
  if (emailKey) keys.push(emailKey);

  let changed = false;
  for (const key of keys) {
    const list = Array.isArray(notificationsDb.byRecipient[key])
      ? notificationsDb.byRecipient[key]
      : [];
    if (list.length === 0) continue;
    notificationsDb.byRecipient[key] = list.map((n) =>
      !idSet || idSet.has(n.id) ? { ...n, read: true } : n
    );
    changed = true;
  }

  if (changed) {
    persistNotificationsDb();
  }
  return { unreadCount: getNotificationsForChef(chefId, chefEmail).unreadCount };
}

export function sendDirectMessageInDb(params: {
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
}): StoredDirectMessage {
  const nowMs = Date.now();
  const time = new Date(nowMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const senderEmail = (params.sender.email || '').trim().toLowerCase();
  const recipientEmail = (params.recipient.email || '').trim().toLowerCase();

  const msg: StoredDirectMessage = {
    id: `dm-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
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
    text: params.text.slice(0, 1500),
    image: params.image,
    createdAtMs: nowMs,
    time,
    readByRecipient: false,
  };

  messagesDb.messages.push(msg);
  if (messagesDb.messages.length > 5000) {
    messagesDb.messages = messagesDb.messages.slice(-5000);
  }
  persistMessagesDb();

  // Always notify the recipient immediately (both in-app & Web Push)
  pushChefNotification({
    recipientIds: [params.recipient.id],
    recipientEmails: recipientEmail ? [recipientEmail] : undefined,
    type: 'message',
    actorId: params.sender.id,
    actorEmail: senderEmail,
    actorName: params.sender.name,
    actorAvatar: params.sender.avatar || '',
    title: `New message from ${params.sender.name}`,
    body: msg.text || (msg.image ? 'Sent a kitchen photo' : 'Sent a message'),
    targetSection: 'messages',
    targetId: params.sender.id,
  });

  return msg;
}

export function getMessageThreadsForChef(chefId: string, chefEmail?: string): MessageThread[] {
  const cleanEmail = (chefEmail || '').trim().toLowerCase();
  const threadMap = new Map<string, MessageThread & { lastMs: number }>();

  for (const m of messagesDb.messages) {
    const isMine =
      m.senderId === chefId || (Boolean(cleanEmail) && m.senderEmail?.toLowerCase() === cleanEmail);
    const isForMe =
      m.recipientId === chefId ||
      (Boolean(cleanEmail) && m.recipientEmail?.toLowerCase() === cleanEmail);
    if (!isMine && !isForMe) continue;

    const otherId = isMine ? m.recipientId : m.senderId;
    const otherName = isMine ? m.recipientName : m.senderName;
    const otherRole = isMine ? m.recipientRole : m.senderRole;
    const otherWorkplace = isMine ? m.recipientWorkplace : m.senderWorkplace;
    const otherExp = isMine ? m.recipientExperienceYears : m.senderExperienceYears;
    const otherAvatar = isMine ? m.recipientAvatar : m.senderAvatar;

    const dm: DirectMessage = {
      id: m.id,
      sender: isMine ? 'me' : 'them',
      text: m.text,
      image: m.image,
      time: m.time,
      createdAtMs: m.createdAtMs,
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
      existing.messages.push(dm);
      if (isForMe && !m.readByRecipient) existing.unread = true;
      if (m.createdAtMs > existing.lastMs) {
        existing.lastMs = m.createdAtMs;
        if (otherAvatar) existing.participantAvatar = otherAvatar;
        if (otherName) existing.participantName = otherName;
      }
    }
  }

  return Array.from(threadMap.values())
    .sort((a, b) => b.lastMs - a.lastMs)
    .map(({ lastMs: _lastMs, ...thread }) => thread);
}

export function markThreadReadInDb(
  chefId: string,
  participantId: string,
  chefEmail?: string
): boolean {
  const cleanEmail = (chefEmail || '').trim().toLowerCase();
  let changed = false;
  for (const m of messagesDb.messages) {
    const isForMe =
      m.recipientId === chefId ||
      (Boolean(cleanEmail) && m.recipientEmail?.toLowerCase() === cleanEmail);
    if (isForMe && m.senderId === participantId && !m.readByRecipient) {
      m.readByRecipient = true;
      changed = true;
    }
  }
  if (changed) {
    persistMessagesDb();
  }
  return changed;
}
