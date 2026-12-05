import React, { useEffect, useState } from 'react';
import { ImagePlus, MessageCircle, Search, Send, X } from 'lucide-react';
import { Chef, MessageThread } from '../types';
import { ResilientImage } from './ResilientImage';

interface WhatsAppChatViewProps {
  currentChef: Chef;
  chefs: Chef[];
  threads: MessageThread[];
  selectedChefId?: string | null;
  sendError?: string;
  onClearSendError?: () => void;
  onSelectChefProfile: (chef: Chef) => void;
  onSendMessage: (recipient: Chef, text: string, image?: string) => void;
  onMarkThreadRead: (participantId: string) => void;
}

export const WhatsAppChatView: React.FC<WhatsAppChatViewProps> = ({
  currentChef,
  chefs,
  threads,
  selectedChefId,
  sendError,
  onClearSendError,
  onSelectChefProfile,
  onSendMessage,
  onMarkThreadRead,
}) => {
  const otherChefs = chefs.filter((c) => c.id !== currentChef.id);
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
  const contacts = Array.from(contactsMap.values());

  const [activeRecipientId, setActiveRecipientId] = useState<string>(
    selectedChefId || threads[0]?.participantId || contacts[0]?.id || ''
  );
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [chatImage, setChatImage] = useState('');

  useEffect(() => {
    if (selectedChefId && selectedChefId !== currentChef.id) {
      setActiveRecipientId(selectedChefId);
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
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[620px]">
        {/* Left Contacts & Chats Pane */}
        <aside className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col">
          <div className="p-4 border-b border-slate-200 space-y-3 bg-slate-50">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="font-editorial text-xl font-semibold text-slate-900">
                  Private Chef Chat
                </h1>
                <p className="text-[11px] text-slate-500">
                  Direct 1-on-1 encrypted-style culinary messaging
                </p>
              </div>
              <span className="font-mono text-xs text-emerald-700 font-semibold tabular-nums">
                {contacts.length} Chefs
              </span>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search chef name, city, or kitchen..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredContacts.map((chef) => {
              const thread = threads.find(
                (t) =>
                  t.participantId === chef.id ||
                  t.participantName.toLowerCase() === chef.name.toLowerCase()
              );
              const lastMsg = thread?.messages[thread.messages.length - 1];
              const isSelected = activeRecipient?.id === chef.id;

              return (
                <button
                  key={chef.id}
                  type="button"
                  onClick={() => {
                    setActiveRecipientId(chef.id);
                    onMarkThreadRead(chef.id);
                  }}
                  className={`w-full p-4 text-left flex items-start gap-3 transition-colors cursor-pointer ${
                    isSelected ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="relative shrink-0">
                    <ResilientImage
                      src={chef.avatar}
                      alt={chef.name}
                      className="w-11 h-11 rounded-full object-cover object-top"
                    />
                    <span
                      className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-600 ring-2 ring-white"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-sm font-semibold text-slate-900 truncate">{chef.name}</p>
                      {lastMsg && (
                        <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">
                          {lastMsg.time}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 truncate">
                      {chef.city} · {chef.experienceYears} yrs exp · {chef.currentWorkplace}
                    </p>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <p className="text-xs text-slate-600 truncate">
                        {lastMsg
                          ? lastMsg.text || 'Shared a photo'
                          : 'Tap to start private chat'}
                      </p>
                      {thread?.unread && (
                        <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Active Conversation Pane */}
        <section className="lg:col-span-8 flex flex-col bg-slate-50">
          {activeRecipient ? (
            <>
              <div className="px-5 py-3.5 bg-white border-b border-slate-200 flex items-center justify-between gap-4">
                <button
                  type="button"
                  onClick={() => onSelectChefProfile(activeRecipient)}
                  className="flex items-center gap-3 text-left min-w-0 cursor-pointer group"
                >
                  <ResilientImage
                    src={activeRecipient.avatar}
                    alt={activeRecipient.name}
                    className="w-10 h-10 rounded-full object-cover object-top shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 group-hover:text-[#C85814] truncate">
                      {activeRecipient.name}
                    </p>
                    <p className="text-xs text-slate-500 truncate">
                      {activeRecipient.experienceYears} yrs exp · {activeRecipient.currentWorkplace} ·{' '}
                      {activeRecipient.city}
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onSelectChefProfile(activeRecipient)}
                  className="text-xs font-semibold text-slate-700 hover:text-slate-900 border border-slate-300 px-3 py-1.5 rounded-lg shrink-0 cursor-pointer"
                >
                  View Profile
                </button>
              </div>

              <div className="flex-1 p-5 space-y-3 overflow-y-auto max-h-[460px]">
                {activeThread && activeThread.messages.length > 0 ? (
                  activeThread.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${m.sender === 'me' ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[78%] rounded-xl px-4 py-2.5 text-sm leading-relaxed space-y-2 ${
                          m.sender === 'me'
                            ? 'bg-emerald-700 text-white'
                            : 'bg-white border border-slate-200 text-slate-800'
                        }`}
                      >
                        {m.image && (
                          <img
                            src={m.image}
                            alt="Shared attachment"
                            className="rounded-lg max-h-56 object-cover"
                          />
                        )}
                        {m.text && <p>{m.text}</p>}
                      </div>
                      <span className="text-[10px] text-slate-400 mt-1 tabular-nums">{m.time}</span>
                    </div>
                  ))
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-center py-16 space-y-2">
                    <MessageCircle className="w-8 h-8 text-emerald-700" />
                    <p className="text-sm font-semibold text-slate-900">
                      Start a private conversation with {activeRecipient.name}
                    </p>
                    <p className="text-xs text-slate-500 max-w-sm">
                      Exchange recipes, discuss culinary books, share kitchen photos, or collaborate
                      on menus privately.
                    </p>
                  </div>
                )}
              </div>

              {chatImage && (
                <div className="px-5 py-2 bg-white border-t border-slate-200 flex items-center gap-3">
                  <img src={chatImage} alt="Attachment preview" className="w-14 h-14 rounded-lg object-cover" />
                  <span className="text-xs text-slate-600 flex-1">Photo ready to send</span>
                  <button
                    type="button"
                    onClick={() => setChatImage('')}
                    className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {sendError && (
                <div className="px-4 py-2 bg-rose-50 border-t border-rose-200 flex items-center justify-between gap-2 text-xs text-rose-800">
                  <span>{sendError}</span>
                  {onClearSendError && (
                    <button
                      type="button"
                      onClick={onClearSendError}
                      aria-label="Dismiss message error"
                      className="p-1 text-rose-600 hover:text-rose-900 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}

              <form
                onSubmit={handleSend}
                className="p-3.5 bg-white border-t border-slate-200 flex items-center gap-2.5"
              >
                <label
                  className="p-2 text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer shrink-0"
                  title="Attach photo"
                >
                  <ImagePlus className="w-5 h-5" />
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const reader = new FileReader();
                      reader.onload = () => {
                        if (typeof reader.result === 'string') setChatImage(reader.result);
                      };
                      reader.readAsDataURL(f);
                    }}
                    className="hidden"
                  />
                </label>

                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`Message ${activeRecipient.name}...`}
                  className="flex-1 px-4 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                />

                <button
                  type="submit"
                  className="px-4 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <Send className="w-4 h-4" />
                  Send
                </button>
              </form>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-sm text-slate-500">
              Select a chef to start chatting.
            </div>
          )}
        </section>
      </div>
    </main>
  );
};
