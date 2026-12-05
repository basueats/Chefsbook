import fs from 'fs';
import type {
  Chef,
  ChefNotification,
  ChefNotificationType,
  DirectMessage,
  MessageThread,
  NavSection,
} from '../src/types.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';

const NOTIFICATIONS_FILE = resolveDataFilePath('notifications-db.json');
const MESSAGES_FILE = resolveDataFilePath('messages-db.json');

interface NotificationsDb {
  byRecipient: Record<string, ChefNotification[]>;
}

interface StoredDirectMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  senderWorkplace: string;
  senderExperienceYears: number;
  senderAvatar: string;
  recipientId: string;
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

export function pushChefNotification(params: {
  recipientIds: string[];
  type: ChefNotificationType;
  actorId: string;
  actorName: string;
  actorAvatar: string;
  title: string;
  body: string;
  targetSection: NavSection;
  targetId?: string;
}): number {
  const uniqueRecipients = Array.from(
    new Set(params.recipientIds.map((id) => id.trim()).filter((id) => id && id !== params.actorId))
  );
  if (uniqueRecipients.length === 0) return 0;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let created = 0;

  for (const recipientId of uniqueRecipients) {
    const notif: ChefNotification = {
      id: `ntf-${nowMs}-${Math.random().toString(36).slice(2, 8)}`,
      recipientId,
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

    const existing = Array.isArray(notificationsDb.byRecipient[recipientId])
      ? notificationsDb.byRecipient[recipientId]
      : [];
    notificationsDb.byRecipient[recipientId] = [notif, ...existing].slice(0, 80);
    created += 1;
  }

  persistNotificationsDb();
  return created;
}

export function getNotificationsForChef(chefId: string): {
  notifications: ChefNotification[];
  unreadCount: number;
} {
  const list = Array.isArray(notificationsDb.byRecipient[chefId])
    ? notificationsDb.byRecipient[chefId]
    : [];
  const unreadCount = list.filter((n) => !n.read).length;
  return { notifications: list, unreadCount };
}

export function markNotificationsReadInDb(
  chefId: string,
  notificationIds?: string[]
): { unreadCount: number } {
  const list = Array.isArray(notificationsDb.byRecipient[chefId])
    ? notificationsDb.byRecipient[chefId]
    : [];
  if (list.length === 0) return { unreadCount: 0 };

  const idSet = Array.isArray(notificationIds) && notificationIds.length > 0 ? new Set(notificationIds) : null;
  notificationsDb.byRecipient[chefId] = list.map((n) =>
    !idSet || idSet.has(n.id) ? { ...n, read: true } : n
  );
  persistNotificationsDb();
  return { unreadCount: notificationsDb.byRecipient[chefId].filter((n) => !n.read).length };
}

export function sendDirectMessageInDb(params: {
  sender: Chef;
  recipient: {
    id: string;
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
  const msg: StoredDirectMessage = {
    id: `dm-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
    senderId: params.sender.id,
    senderName: params.sender.name,
    senderRole: params.sender.title || 'Chef',
    senderWorkplace: params.sender.currentWorkplace || 'Chefsbook Kitchen',
    senderExperienceYears: params.sender.experienceYears || 1,
    senderAvatar: params.sender.avatar || '',
    recipientId: params.recipient.id,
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

  // Always notify the recipient immediately
  pushChefNotification({
    recipientIds: [params.recipient.id],
    type: 'message',
    actorId: params.sender.id,
    actorName: params.sender.name,
    actorAvatar: params.sender.avatar || '',
    title: `New message from ${params.sender.name}`,
    body: msg.text || (msg.image ? 'Sent a kitchen photo' : 'Sent a message'),
    targetSection: 'messages',
    targetId: params.sender.id,
  });

  return msg;
}

export function getMessageThreadsForChef(chefId: string): MessageThread[] {
  const threadMap = new Map<string, MessageThread & { lastMs: number }>();

  for (const m of messagesDb.messages) {
    const isMine = m.senderId === chefId;
    const isForMe = m.recipientId === chefId;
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

export function markThreadReadInDb(chefId: string, participantId: string): boolean {
  let changed = false;
  for (const m of messagesDb.messages) {
    if (m.recipientId === chefId && m.senderId === participantId && !m.readByRecipient) {
      m.readByRecipient = true;
      changed = true;
    }
  }
  if (changed) {
    persistMessagesDb();
  }
  return changed;
}
