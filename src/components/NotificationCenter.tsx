import React, { useState } from 'react';
import {
  Bell,
  BellRing,
  CheckCheck,
  CheckCircle2,
  FileText,
  Heart,
  MessageCircle,
  Share,
  UserPlus,
  X,
} from 'lucide-react';
import type { ChefNotification } from '../types';
import { BrowserNotificationPermission } from '../hooks/useAutoNotifications';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { ResilientImage } from './ResilientImage';

function formatNotifAge(createdAtMs: number): string {
  const sec = Math.max(1, Math.floor((Date.now() - createdAtMs) / 1000));
  if (sec < 60) return 'Just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function NotificationTypeBadge({ type }: { type: ChefNotification['type'] }) {
  if (type === 'message') {
    return (
      <span className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
        <MessageCircle className="w-3 h-3" />
      </span>
    );
  }
  if (type === 'friend') {
    return (
      <span className="w-5 h-5 rounded-full bg-sky-600 text-white flex items-center justify-center shrink-0">
        <UserPlus className="w-3 h-3" />
      </span>
    );
  }
  if (type === 'like') {
    return (
      <span className="w-5 h-5 rounded-full bg-rose-600 text-white flex items-center justify-center shrink-0">
        <Heart className="w-3 h-3" />
      </span>
    );
  }
  return (
    <span className="w-5 h-5 rounded-full bg-[#E86F24] text-white flex items-center justify-center shrink-0">
      <FileText className="w-3 h-3" />
    </span>
  );
}

interface NotificationToastsProps {
  toasts: ChefNotification[];
  onDismiss: (id: string) => void;
  onOpen: (notif: ChefNotification) => void;
}

export const NotificationToasts: React.FC<NotificationToastsProps> = ({
  toasts,
  onDismiss,
  onOpen,
}) => {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed top-14 lg:top-20 right-3 sm:right-5 z-[68] flex flex-col gap-2.5 w-[calc(100vw-24px)] max-w-sm pointer-events-none"
    >
      {toasts.map((notif) => {
        const isHighPriorityMsg = notif.type === 'message' || notif.priority === 'high';
        return (
          <div
            key={notif.id}
            className={`pointer-events-auto bg-white shadow-2xl rounded-xl p-3.5 flex items-start gap-3 animate-in fade-in slide-in-from-top-2 duration-200 ${
              isHighPriorityMsg
                ? 'border-2 border-emerald-600 ring-2 ring-emerald-500/20'
                : 'border border-slate-200'
            }`}
          >
            <button
              type="button"
              onClick={() => onOpen(notif)}
              className="flex items-start gap-3 text-left min-w-0 flex-1 cursor-pointer"
            >
              <div className="relative shrink-0">
                <ResilientImage
                  src={notif.actorAvatar}
                  alt={notif.actorName}
                  className="w-10 h-10 rounded-full object-cover object-top border border-slate-200"
                />
                <span className="absolute -bottom-1 -right-1">
                  <NotificationTypeBadge type={notif.type} />
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-900 leading-snug line-clamp-1">
                    {notif.title}
                  </p>
                  {isHighPriorityMsg && (
                    <span className="text-[10px] font-semibold text-emerald-700 shrink-0">
                      Reply →
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5 line-clamp-2 leading-relaxed">
                  {notif.body}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => onDismiss(notif.id)}
              aria-label="Dismiss alert"
              className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};

interface NotificationPanelProps {
  isOpen: boolean;
  notifications: ChefNotification[];
  unreadCount: number;
  notificationPermission?: BrowserNotificationPermission;
  pushSubscribed?: boolean;
  onEnableLockScreenAlerts?: () => Promise<{
    permission: BrowserNotificationPermission;
    subscribed: boolean;
  }>;
  onOpenInstallGuide?: () => void;
  onClose: () => void;
  onOpenNotification: (notif: ChefNotification) => void;
  onMarkAllRead: () => void;
}

export const NotificationPanel: React.FC<NotificationPanelProps> = ({
  isOpen,
  notifications,
  unreadCount,
  notificationPermission = 'default',
  pushSubscribed = false,
  onEnableLockScreenAlerts,
  onOpenInstallGuide,
  onClose,
  onOpenNotification,
  onMarkAllRead,
}) => {
  const [enablingPush, setEnablingPush] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const { isIos, isInstalled } = usePWAInstall();

  if (!isOpen) return null;

  const handleEnableAlerts = async () => {
    if (!onEnableLockScreenAlerts) return;
    setEnablingPush(true);
    setStatusNote('');
    try {
      const result = await onEnableLockScreenAlerts();
      if (result.permission === 'granted') {
        setStatusNote('Lock-screen alerts are now enabled!');
      } else if (result.permission === 'denied') {
        setStatusNote('Blocked in browser settings — allow notifications for Chefsbook in site settings.');
      }
    } finally {
      setEnablingPush(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[66] bg-slate-950/35 flex justify-end sm:p-4 sm:pt-16"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md bg-white sm:rounded-2xl border border-slate-200 shadow-2xl flex flex-col max-h-[100dvh] sm:max-h-[78vh] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#E86F24]" />
            <h2 className="text-sm font-semibold text-slate-900">Notifications</h2>
            {unreadCount > 0 && (
              <span className="px-2 py-0.5 text-[11px] font-mono font-semibold rounded-full bg-rose-600 text-white tabular-nums">
                {unreadCount}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={onMarkAllRead}
                className="px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 rounded-lg inline-flex items-center gap-1 cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5 text-emerald-700" />
                Mark all read
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Lock-screen / iPhone Home Screen Alert Control Banner */}
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 space-y-2 shrink-0">
          {isIos && !isInstalled ? (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900">
                  Lock-screen alerts on iPhone / iPad
                </p>
                <p className="text-[11px] text-slate-600 leading-snug">
                  Add Chefsbook to your Home Screen to get notifications even when your iPhone is
                  locked.
                </p>
              </div>
              {onOpenInstallGuide && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenInstallGuide();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#E86F24] hover:bg-[#C85814] text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Share className="w-3 h-3" />
                  Install
                </button>
              )}
            </div>
          ) : notificationPermission === 'granted' ? (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-800">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                {pushSubscribed
                  ? 'Lock-screen push alerts active (messages & feed posts)'
                  : 'Device notifications allowed for messages & feed posts'}
              </span>
            </div>
          ) : notificationPermission === 'denied' ? (
            <p className="text-[11px] text-amber-800 leading-snug">
              Notifications are blocked in your browser/device settings. Allow notifications for
              Chefsbook to receive message and post alerts while locked.
            </p>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900">
                  Allow lock-screen notifications
                </p>
                <p className="text-[11px] text-slate-600 leading-snug">
                  Get notified for new messages &amp; feed posts even when your phone is locked.
                </p>
              </div>
              <button
                type="button"
                disabled={enablingPush}
                onClick={() => void handleEnableAlerts()}
                className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
              >
                <BellRing className="w-3.5 h-3.5 text-[#E86F24]" />
                <span>{enablingPush ? 'Enabling...' : 'Allow'}</span>
              </button>
            </div>
          )}
          {statusNote && (
            <p className="text-[11px] font-medium text-emerald-700">{statusNote}</p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {notifications.length === 0 ? (
            <div className="py-12 px-6 text-center space-y-2">
              <Bell className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">All caught up</p>
              <p className="text-xs text-slate-500">
                Alerts are automatically active for new messages, chef friends, and new community
                posts.
              </p>
            </div>
          ) : (
            notifications.map((notif) => (
              <button
                key={notif.id}
                type="button"
                onClick={() => onOpenNotification(notif)}
                className={`w-full px-4 py-3.5 text-left flex items-start gap-3 transition-colors cursor-pointer ${
                  notif.read ? 'bg-white hover:bg-slate-50' : 'bg-orange-50/55 hover:bg-orange-50'
                }`}
              >
                <div className="relative shrink-0">
                  <ResilientImage
                    src={notif.actorAvatar}
                    alt={notif.actorName}
                    className="w-10 h-10 rounded-full object-cover object-top border border-slate-200"
                  />
                  <span className="absolute -bottom-1 -right-1">
                    <NotificationTypeBadge type={notif.type} />
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-900 leading-snug">
                      {notif.title}
                    </p>
                    <span className="text-[10px] text-slate-400 whitespace-nowrap shrink-0">
                      {formatNotifAge(notif.createdAtMs)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 line-clamp-2 leading-relaxed">
                    {notif.body}
                  </p>
                </div>
                {!notif.read && (
                  <span className="w-2 h-2 rounded-full bg-[#E86F24] shrink-0 mt-1.5" />
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
