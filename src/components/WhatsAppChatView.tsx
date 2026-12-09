import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  Check,
  CheckCheck,
  ChevronLeft,
  ImagePlus,
  Lock,
  MessageCircle,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Chef, DirectMessage, MessageThread } from '../types';
import { computeKeyFingerprint } from '../utils/e2ee';
import { compressFeedImageForCloud } from '../utils/imageUpload';
import { isChefOnlineOnWebsite } from '../utils/presence';
import { ResilientImage } from './ResilientImage';

interface WhatsAppChatViewProps {
  currentChef: Chef;
  chefs: Chef[];
  threads: MessageThread[];
  selectedChefId?: string | null;
  myPublicKeyJwk?: string;
  sendError?: string;
  onClearSendError?: () => void;
  onSelectChefProfile: (chef: Chef) => void;
  onSendMessage: (recipient: Chef, text: string, image?: string) => void;
  onMarkThreadRead: (participantId: string) => void;
}

function formatShortTime(tsMs?: number, fallback?: string): string {
  if (!tsMs) return fallback || '';
  try {
    return new Date(tsMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return fallback || '';
  }
}

function formatDayDivider(tsMs?: number): string {
  if (!tsMs) return 'Today';
  const d = new Date(tsMs);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function renderMessageReceiptLabel(
  msg: DirectMessage,
  recipient: Chef,
  isLatestMyMessage: boolean
) {
  const status = msg.status || (msg.seenAtMs ? 'seen' : msg.deliveredAtMs ? 'delivered' : 'sent');

  if (status === 'seen') {
    const seenTime = msg.seenAtMs ? formatShortTime(msg.seenAtMs) : '';
    return (
      <div className="flex items-center justify-end gap-1.5 mt-1">
        <ResilientImage
          src={recipient.avatar}
          alt={`Seen by ${recipient.name}`}
          className="w-3.5 h-3.5 rounded-full object-cover object-top ring-1 ring-slate-200"
        />
        <span className="text-[11px] font-medium text-slate-500 tabular-nums">
          Seen{seenTime ? ` · ${seenTime}` : ''}
        </span>
      </div>
    );
  }

  if (status === 'delivered') {
    return (
      <div className="flex items-center justify-end gap-1 mt-1 text-[11px] text-slate-500">
        <CheckCheck className="w-3.5 h-3.5 text-[#0084FF]" />
        <span>
          Delivered
          {msg.notificationSent && isLatestMyMessage ? ' · Notified' : ''}
        </span>
      </div>
    );
  }

  if (status === 'sending') {
    return (
      <div className="flex items-center justify-end gap-1 mt-1 text-[11px] text-slate-400">
        <span>Encrypting &amp; sending...</span>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-end gap-1 mt-1 text-[11px] text-slate-400">
      <Check className="w-3.5 h-3.5 text-slate-400" />
      <span>
        Sent
        {isLatestMyMessage && msg.notificationSent
          ? msg.pushDeliveredCount && msg.pushDeliveredCount > 0
            ? ' · Alert delivered'
            : ' · Notified'
          : ''}
      </span>
    </div>
  );
}

export const WhatsAppChatView: React.FC<WhatsAppChatViewProps> = ({
  currentChef,
  chefs,
  threads,
  selectedChefId,
  myPublicKeyJwk,
  sendError,
  onClearSendError,
  onSelectChefProfile,
  onSendMessage,
  onMarkThreadRead,
}) => {
  const otherChefs = useMemo(
    () => chefs.filter((c) => c.id !== currentChef.id),
    [chefs, currentChef.id]
  );

  const contacts = useMemo(() => {
    const contactsMap = new Map<string, Chef>();
    for (const c of otherChefs) {
      contactsMap.set(c.id, c);
    }
    for (const t of threads) {
      if (!t.participantId || t.participantId === currentChef.id) continue;
      if (!contactsMap.has(t.participantId)) {
        contactsMap.set(t.participantId, {
          id: t.participantId,
          name: t.participantName || 'Chef Member',
          email: '',
          phone: '',
          currentWorkplace: t.participantWorkplace || 'Chefsbook Kitchen',
          title: t.participantRole || 'Chef',
          city: 'Global',
          country: 'International',
          avatar: t.participantAvatar || currentChef.avatar,
          cuisines: ['International'],
          experienceYears: t.participantExperienceYears || 5,
          verified: true,
          bio: '',
          languages: ['English'],
        });
      }
    }

    const threadLastMs = new Map<string, number>();
    for (const t of threads) {
      const last = t.messages[t.messages.length - 1];
      const ms = last?.createdAtMs || 0;
      threadLastMs.set(t.participantId, Math.max(threadLastMs.get(t.participantId) || 0, ms));
    }

    // Messenger-style sorting: most recently active conversations at the top, then live online chefs
    return Array.from(contactsMap.values()).sort((a, b) => {
      const msDiff = (threadLastMs.get(b.id) || 0) - (threadLastMs.get(a.id) || 0);
      if (msDiff !== 0) return msDiff;
      const onlineDiff = Number(isChefOnlineOnWebsite(b)) - Number(isChefOnlineOnWebsite(a));
      if (onlineDiff !== 0) return onlineDiff;
      return a.name.localeCompare(b.name);
    });
  }, [otherChefs, threads, currentChef.id, currentChef.avatar]);

  const [activeRecipientId, setActiveRecipientId] = useState<string>(
    selectedChefId || threads[0]?.participantId || contacts[0]?.id || ''
  );
  // On mobile, show the chat list first unless a specific chef was opened directly
  const [mobileThreadOpen, setMobileThreadOpen] = useState<boolean>(Boolean(selectedChefId));
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [chatImage, setChatImage] = useState('');
  const [chatImageProcessing, setChatImageProcessing] = useState(false);
  const [safetyCode, setSafetyCode] = useState('');

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (selectedChefId && selectedChefId !== currentChef.id) {
      setActiveRecipientId(selectedChefId);
      setMobileThreadOpen(true);
      onMarkThreadRead(selectedChefId);
    }
  }, [selectedChefId, currentChef.id, onMarkThreadRead]);

  useEffect(() => {
    if (!activeRecipientId && (threads[0]?.participantId || contacts[0]?.id)) {
      setActiveRecipientId(threads[0]?.participantId || contacts[0]?.id || '');
    }
  }, [activeRecipientId, threads, contacts]);

  const activeRecipient =
    contacts.find((c) => c.id === activeRecipientId) || contacts[0] || null;

  const activeThread = activeRecipient
    ? threads.find(
        (t) =>
          t.participantId === activeRecipient.id ||
          t.participantName.toLowerCase() === activeRecipient.name.toLowerCase()
      )
    : undefined;

  const activeMessages = useMemo(() => {
    if (!activeThread) return [];
    const seen = new Set<string>();
    const deduped: DirectMessage[] = [];
    for (const m of activeThread.messages) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      deduped.push(m);
    }
    return deduped.sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));
  }, [activeThread]);

  // Compute P2P safety verification code for the pair when both public keys are present
  const isEndToEndEncrypted = Boolean(
    myPublicKeyJwk &&
      (activeRecipient?.e2eePublicKey ||
        activeMessages.some((m) => m.encrypted || (m.ciphertext && m.iv)))
  );

  useEffect(() => {
    let cancelled = false;
    const peerKey =
      activeRecipient?.e2eePublicKey ||
      activeMessages.find((m) => m.sender === 'them' && m.senderPublicKey)?.senderPublicKey ||
      activeMessages.find((m) => m.sender === 'me' && m.recipientPublicKey)?.recipientPublicKey ||
      '';
    if (!myPublicKeyJwk || !peerKey) {
      setSafetyCode('');
      return;
    }
    const combined = [myPublicKeyJwk, peerKey].sort().join('::');
    void computeKeyFingerprint(combined).then((fp) => {
      if (!cancelled) setSafetyCode(fp);
    });
    return () => {
      cancelled = true;
    };
  }, [myPublicKeyJwk, activeRecipient?.e2eePublicKey, activeMessages]);

  // Auto-mark thread read when viewing it and new incoming messages arrive
  useEffect(() => {
    if (!activeRecipient) return;
    const hasUnreadIncoming =
      Boolean(activeThread?.unread) ||
      activeMessages.some((m) => m.sender === 'them' && m.status !== 'seen');
    if (hasUnreadIncoming) {
      onMarkThreadRead(activeRecipient.id);
    }
  }, [activeRecipient, activeThread?.unread, activeMessages, onMarkThreadRead]);

  // Smooth auto-scroll to newest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeMessages.length, activeRecipient?.id]);

  const filteredContacts = contacts.filter((c) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.city.toLowerCase().includes(q) ||
      c.currentWorkplace.toLowerCase().includes(q)
    );
  });

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRecipient || (!draft.trim() && !chatImage)) return;
    onClearSendError?.();
    onSendMessage(activeRecipient, draft.trim(), chatImage || undefined);
    setDraft('');
    setChatImage('');
    inputRef.current?.focus();
  };

  // Find index of the very last message sent by me so we show detailed Seen/Delivered receipt under it
  let lastMyMessageIndex = -1;
  for (let i = activeMessages.length - 1; i >= 0; i--) {
    if (activeMessages[i].sender === 'me') {
      lastMyMessageIndex = i;
      break;
    }
  }

  return (
    <main className="max-w-7xl mx-auto px-0 sm:px-6 lg:px-8 sm:py-5">
      <div className="bg-white sm:border sm:border-slate-200 sm:rounded-2xl shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12 h-[calc(100dvh-7.25rem)] sm:h-[calc(100dvh-8.5rem)] lg:h-[calc(100vh-7.5rem)] min-h-[540px]">
        {/* Left Chats Sidebar — Messenger List */}
        <aside
          className={`lg:col-span-4 border-r border-slate-200 flex-col bg-white min-h-0 ${
            mobileThreadOpen ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="px-4 py-3.5 border-b border-slate-200 space-y-3 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h1 className="font-editorial text-xl font-semibold text-slate-900 leading-tight">
                  Chats
                </h1>
                <p className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                  <Lock className="w-3 h-3 text-emerald-700 shrink-0" />
                  <span>End-to-end encrypted · {contacts.length} chefs</span>
                </p>
              </div>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                <BellRing className="w-3.5 h-3.5" />
                <span>Priority On</span>
              </span>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Messenger..."
                className="w-full pl-10 pr-3 py-2 text-sm bg-slate-100 border border-transparent focus:border-slate-300 focus:bg-white rounded-full outline-none transition-colors"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {filteredContacts.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500">
                No matching chefs found.
              </div>
            ) : (
              filteredContacts.map((chef) => {
                const thread = threads.find(
                  (t) =>
                    t.participantId === chef.id ||
                    t.participantName.toLowerCase() === chef.name.toLowerCase()
                );
                const lastMsg = thread?.messages[thread.messages.length - 1];
                const unreadCount = thread
                  ? thread.messages.filter((m) => m.sender === 'them' && m.status !== 'seen').length
                  : 0;
                const isSelected = activeRecipient?.id === chef.id;

                const previewText = lastMsg
                  ? lastMsg.sender === 'me'
                    ? `You: ${lastMsg.text || (lastMsg.image ? 'Sent a photo' : 'Encrypted message')}`
                    : lastMsg.text || (lastMsg.image ? 'Sent a photo' : 'Encrypted message')
                  : `${chef.city} · ${chef.currentWorkplace}`;

                return (
                  <button
                    key={chef.id}
                    type="button"
                    onClick={() => {
                      setActiveRecipientId(chef.id);
                      setMobileThreadOpen(true);
                      onMarkThreadRead(chef.id);
                    }}
                    className={`w-full px-4 py-3.5 text-left flex items-center gap-3 transition-colors cursor-pointer min-h-[68px] ${
                      isSelected ? 'bg-[#0084FF]/10' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <ResilientImage
                        src={chef.avatar}
                        alt={chef.name}
                        className="w-12 h-12 rounded-full object-cover object-top border border-slate-200"
                      />
                      {isChefOnlineOnWebsite(chef) && (
                        <span
                          className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 ring-2 ring-white"
                          title="Online now"
                          aria-label="Online now"
                        />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p
                          className={`text-sm truncate ${
                            thread?.unread
                              ? 'font-bold text-slate-950'
                              : 'font-semibold text-slate-900'
                          }`}
                        >
                          {chef.name}
                        </p>
                        {lastMsg && (
                          <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
                            {formatShortTime(lastMsg.createdAtMs, lastMsg.time)}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <p
                          className={`text-xs truncate flex items-center gap-1 ${
                            thread?.unread ? 'font-semibold text-slate-900' : 'text-slate-500'
                          }`}
                        >
                          {lastMsg?.encrypted && (
                            <Lock className="w-3 h-3 text-emerald-600 shrink-0" />
                          )}
                          <span className="truncate">{previewText}</span>
                        </p>

                        <div className="shrink-0 flex items-center gap-1">
                          {thread?.unread ? (
                            <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#0084FF] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                              {Math.max(1, unreadCount)}
                            </span>
                          ) : lastMsg?.sender === 'me' ? (
                            lastMsg.status === 'seen' ? (
                              <ResilientImage
                                src={chef.avatar}
                                alt="Seen"
                                className="w-4 h-4 rounded-full object-cover object-top"
                              />
                            ) : lastMsg.status === 'delivered' ? (
                              <CheckCheck className="w-3.5 h-3.5 text-[#0084FF]" />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-slate-400" />
                            )
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Active Conversation — Messenger Thread */}
        <section
          className={`lg:col-span-8 flex-col bg-white min-h-0 ${
            mobileThreadOpen ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {activeRecipient ? (
            <>
              {/* Messenger Top Header */}
              <div className="px-3 sm:px-5 py-3 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setMobileThreadOpen(false)}
                    aria-label="Back to chats"
                    className="lg:hidden w-11 h-11 -ml-1 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-700 cursor-pointer shrink-0"
                  >
                    <ChevronLeft className="w-6 h-6" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onSelectChefProfile(activeRecipient)}
                    className="flex items-center gap-3 text-left min-w-0 cursor-pointer group"
                  >
                    <div className="relative shrink-0">
                      <ResilientImage
                        src={activeRecipient.avatar}
                        alt={activeRecipient.name}
                        className="w-10 h-10 rounded-full object-cover object-top border border-slate-200"
                      />
                      {isChefOnlineOnWebsite(activeRecipient) && (
                        <span
                          className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white"
                          title="Online now"
                          aria-label="Online now"
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 group-hover:text-[#0084FF] truncate">
                        {activeRecipient.name}
                      </p>
                      <p className="text-[11px] text-slate-500 flex items-center gap-1 truncate">
                        <Lock className="w-3 h-3 text-emerald-700 shrink-0" />
                        <span className="truncate">
                          {isEndToEndEncrypted
                            ? `End-to-end encrypted · ${
                                isChefOnlineOnWebsite(activeRecipient) ? 'Online now' : 'Offline'
                              }`
                            : `${activeRecipient.currentWorkplace} · ${
                                isChefOnlineOnWebsite(activeRecipient) ? 'Online now' : 'Offline'
                              }`}
                        </span>
                      </p>
                    </div>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectChefProfile(activeRecipient)}
                  className="text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-200 px-3 py-2 rounded-lg shrink-0 cursor-pointer"
                >
                  Profile
                </button>
              </div>

              {/* Messages Scroll Area */}
              <div className="flex-1 overflow-y-auto px-3.5 sm:px-5 py-4 space-y-1.5 bg-white">
                {/* P2P Encryption Verification Notice */}
                <div className="max-w-md mx-auto mb-5 py-3 px-4 rounded-xl bg-slate-50 border border-slate-200/80 text-center space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>
                      {isEndToEndEncrypted
                        ? 'End-to-End Encrypted Chat'
                        : 'Private 1-on-1 Chef Chat'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    {isEndToEndEncrypted
                      ? `Messages are encrypted on your device with ECDH P-256 + AES-256-GCM. Only you and ${activeRecipient.name} can read them — nobody else, not even Chefsbook.`
                      : `Messages are strictly private between you and ${activeRecipient.name}. Full device-to-device encryption activates automatically once ${activeRecipient.name} opens Chefsbook.`}
                  </p>
                  {safetyCode && (
                    <p className="text-[10px] font-mono text-slate-400 tracking-wider pt-0.5">
                      Key fingerprint · {safetyCode}
                    </p>
                  )}
                </div>

                {activeMessages.length > 0 ? (
                  activeMessages.map((m, idx) => {
                    const prev = idx > 0 ? activeMessages[idx - 1] : null;
                    const next = idx < activeMessages.length - 1 ? activeMessages[idx + 1] : null;
                    const prevDay = prev ? formatDayDivider(prev.createdAtMs) : '';
                    const currDay = formatDayDivider(m.createdAtMs);
                    const showDayHeader = idx === 0 || prevDay !== currDay;

                    const isMe = m.sender === 'me';
                    const samePrevSender = !showDayHeader && prev?.sender === m.sender;
                    const sameNextSender =
                      next &&
                      next.sender === m.sender &&
                      formatDayDivider(next.createdAtMs) === currDay;

                    const bubbleRounding = isMe
                      ? samePrevSender && sameNextSender
                        ? 'rounded-2xl rounded-r-md'
                        : samePrevSender
                        ? 'rounded-2xl rounded-tr-md'
                        : sameNextSender
                        ? 'rounded-2xl rounded-br-md'
                        : 'rounded-2xl'
                      : samePrevSender && sameNextSender
                      ? 'rounded-2xl rounded-l-md'
                      : samePrevSender
                      ? 'rounded-2xl rounded-tl-md'
                      : sameNextSender
                      ? 'rounded-2xl rounded-bl-md'
                      : 'rounded-2xl';

                    const isUndecryptablePlaceholder =
                      m.encrypted && !m.text && !m.image && Boolean(m.ciphertext);

                    return (
                      <React.Fragment key={m.id}>
                        {showDayHeader && (
                          <div className="py-3 text-center">
                            <span className="text-[11px] font-medium text-slate-400">
                              {currDay}
                            </span>
                          </div>
                        )}

                        <div
                          className={`flex flex-col ${isMe ? 'items-end' : 'items-start'} ${
                            samePrevSender ? 'mt-0.5' : 'mt-2.5'
                          }`}
                        >
                          <div
                            className={`flex items-end gap-2 max-w-[82%] sm:max-w-[74%] ${
                              isMe ? 'flex-row-reverse' : 'flex-row'
                            }`}
                          >
                            {!isMe && (
                              <div className="w-7 h-7 shrink-0">
                                {!sameNextSender && (
                                  <ResilientImage
                                    src={activeRecipient.avatar}
                                    alt={activeRecipient.name}
                                    className="w-7 h-7 rounded-full object-cover object-top"
                                  />
                                )}
                              </div>
                            )}

                            <div
                              className={`${bubbleRounding} px-3.5 py-2 text-sm leading-relaxed space-y-2 break-words ${
                                isMe
                                  ? 'bg-[#0084FF] text-white'
                                  : 'bg-slate-100 text-slate-900'
                              }`}
                            >
                              {m.image && (
                                <img
                                  src={m.image}
                                  alt="Shared attachment"
                                  className="rounded-xl max-h-64 object-cover"
                                />
                              )}
                              {m.text ? (
                                <p className="whitespace-pre-wrap">{m.text}</p>
                              ) : isUndecryptablePlaceholder ? (
                                <p className="text-xs italic opacity-85 inline-flex items-center gap-1.5">
                                  <Lock className="w-3.5 h-3.5 shrink-0" />
                                  <span>Encrypted with another device key</span>
                                </p>
                              ) : null}
                            </div>
                          </div>

                          {/* Timestamp + Receipt row */}
                          {!sameNextSender && (
                            <div
                              className={`flex items-center gap-1.5 mt-1 text-[10px] text-slate-400 tabular-nums ${
                                isMe ? 'pr-1' : 'pl-9'
                              }`}
                            >
                              {m.encrypted && <Lock className="w-2.5 h-2.5 text-emerald-600" />}
                              <span>{formatShortTime(m.createdAtMs, m.time)}</span>
                            </div>
                          )}

                          {/* Detailed Messenger Receipt on the latest sent message */}
                          {isMe && idx === lastMyMessageIndex && (
                            <div className="pr-1">
                              {renderMessageReceiptLabel(m, activeRecipient, true)}
                            </div>
                          )}
                        </div>
                      </React.Fragment>
                    );
                  })
                ) : (
                  <div className="flex flex-col items-center justify-center text-center py-10 space-y-2.5">
                    <ResilientImage
                      src={activeRecipient.avatar}
                      alt={activeRecipient.name}
                      className="w-16 h-16 rounded-full object-cover object-top border-2 border-slate-200"
                    />
                    <div className="space-y-0.5">
                      <p className="text-base font-semibold text-slate-900">
                        {activeRecipient.name}
                      </p>
                      <p className="text-xs text-slate-500">
                        {activeRecipient.title} · {activeRecipient.currentWorkplace}
                      </p>
                    </div>
                    <p className="text-xs text-slate-500 max-w-xs leading-relaxed">
                      Say hello — your messages are private, high-priority, and delivered with live
                      read receipts.
                    </p>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Image Attachment Preview */}
              {chatImage && (
                <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex items-center gap-3 shrink-0">
                  <img
                    src={chatImage}
                    alt="Attachment preview"
                    className="w-12 h-12 rounded-lg object-cover border border-slate-200"
                  />
                  <span className="text-xs text-slate-600 flex-1">
                    {isEndToEndEncrypted
                      ? 'HD encrypted photo ready to send'
                      : 'HD photo ready to send'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setChatImage('')}
                    aria-label="Remove photo"
                    className="w-9 h-9 rounded-full hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Error Banner */}
              {sendError && (
                <div className="px-4 py-2 bg-rose-50 border-t border-rose-200 flex items-center justify-between gap-2 text-xs text-rose-800 shrink-0">
                  <span>{sendError}</span>
                  {onClearSendError && (
                    <button
                      type="button"
                      onClick={onClearSendError}
                      aria-label="Dismiss message error"
                      className="p-1.5 text-rose-600 hover:text-rose-900 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}

              {/* Sticky Messenger Composer */}
              <form
                onSubmit={handleSend}
                className="px-3 sm:px-4 py-2.5 bg-white border-t border-slate-200 flex items-center gap-2 shrink-0"
              >
                <label
                  className={`w-11 h-11 rounded-full text-[#0084FF] hover:bg-slate-100 flex items-center justify-center cursor-pointer shrink-0 ${
                    chatImageProcessing ? 'opacity-50 pointer-events-none' : ''
                  }`}
                  title={chatImageProcessing ? 'Enhancing photo to HD...' : 'Attach HD photo'}
                >
                  <ImagePlus className="w-5 h-5" />
                  <input
                    type="file"
                    accept="image/*"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      setChatImageProcessing(true);
                      try {
                        const hdPhoto = await compressFeedImageForCloud(f);
                        setChatImage(hdPhoto);
                      } catch {
                        const reader = new FileReader();
                        reader.onload = () => {
                          if (typeof reader.result === 'string') setChatImage(reader.result);
                        };
                        reader.readAsDataURL(f);
                      } finally {
                        setChatImageProcessing(false);
                      }
                    }}
                    className="hidden"
                  />
                </label>

                <input
                  ref={inputRef}
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    isEndToEndEncrypted
                      ? `Encrypted message to ${activeRecipient.name}...`
                      : `Message ${activeRecipient.name}...`
                  }
                  className="flex-1 min-h-[44px] px-4 py-2 text-sm bg-slate-100 border border-transparent focus:border-[#0084FF]/40 focus:bg-white rounded-full outline-none transition-colors"
                />

                <button
                  type="submit"
                  disabled={!draft.trim() && !chatImage}
                  aria-label="Send message"
                  className="w-11 h-11 rounded-full bg-[#0084FF] hover:bg-[#0073E6] disabled:opacity-40 text-white flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-2 text-slate-500">
              <MessageCircle className="w-10 h-10 text-slate-300" />
              <p className="text-sm font-semibold text-slate-700">Your Private Messages</p>
              <p className="text-xs text-slate-500 max-w-xs">
                Select any chef to start an end-to-end encrypted conversation.
              </p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
};
