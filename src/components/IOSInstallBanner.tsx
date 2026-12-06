import React, { useEffect, useState } from 'react';
import { BellRing, Share, X } from 'lucide-react';
import { BrowserNotificationPermission } from '../hooks/useAutoNotifications';
import {
  isIosBannerRecentlyDismissed,
  markIosBannerDismissed,
  usePWAInstall,
} from '../hooks/usePWAInstall';
import { PWAInstallModal } from './PWAInstallModal';

interface IOSInstallBannerProps {
  hasMobileBottomNav?: boolean;
  externalGuideOpen?: boolean;
  onExternalGuideClose?: () => void;
  notificationPermission?: BrowserNotificationPermission;
  pushSubscribed?: boolean;
  supportsPush?: boolean;
  onEnableLockScreenAlerts?: () => Promise<{
    permission: BrowserNotificationPermission;
    subscribed: boolean;
  }>;
}

export const IOSInstallBanner: React.FC<IOSInstallBannerProps> = ({
  hasMobileBottomNav = false,
  externalGuideOpen = false,
  onExternalGuideClose,
  notificationPermission = 'default',
  pushSubscribed = false,
  supportsPush = false,
  onEnableLockScreenAlerts,
}) => {
  const { isInstalled, isIos, isIpad, isInIframe, iosBrowserKind } = usePWAInstall();
  const [visible, setVisible] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [enablingPush, setEnablingPush] = useState(false);

  const modalOpen = guideOpen || externalGuideOpen;

  useEffect(() => {
    if (isInstalled || !isIos) {
      setVisible(false);
      return;
    }
    if (isIosBannerRecentlyDismissed()) {
      return;
    }
    const timer = window.setTimeout(() => {
      setVisible(true);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [isIos, isInstalled]);

  const showLockScreenPrompt =
    hasMobileBottomNav &&
    supportsPush &&
    (notificationPermission === 'default' ||
      (notificationPermission === 'granted' && !pushSubscribed)) &&
    Boolean(onEnableLockScreenAlerts) &&
    (!isIos || isInstalled);

  if (!modalOpen && !visible && !showLockScreenPrompt) {
    return null;
  }

  const handleDismiss = () => {
    markIosBannerDismissed();
    setVisible(false);
  };

  const handleEnablePush = async () => {
    if (!onEnableLockScreenAlerts) return;
    setEnablingPush(true);
    try {
      await onEnableLockScreenAlerts();
    } finally {
      setEnablingPush(false);
    }
  };

  const positionClass = hasMobileBottomNav
    ? 'bottom-[68px] lg:bottom-5 left-3 right-3 lg:left-auto lg:right-5 lg:w-[380px]'
    : 'bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:w-[380px]';

  return (
    <>
      {visible && isIos && !isInstalled && (
        <div
          role="region"
          aria-label="Install Chefsbook on iOS"
          className={`fixed z-50 ${positionClass} transition-all duration-300`}
        >
          <div className="bg-white/95 backdrop-blur-md border border-slate-200/90 shadow-xl rounded-2xl p-3.5 flex items-center gap-3">
            <img
              src="/apple-touch-icon.png"
              alt="Chefsbook"
              className="w-11 h-11 rounded-[22%] border border-slate-200 shadow-xs shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-slate-900 truncate">
                Download Chefsbook on {isIpad ? 'iPad' : 'iPhone'}
              </p>
              <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
                {iosBrowserKind === 'in-app' || isInIframe
                  ? 'Open in Safari/Chrome → Add to Home Screen & alerts'
                  : iosBrowserKind === 'chrome-edge'
                  ? 'Tap top-right Share → Add to Home Screen & alerts'
                  : 'Tap Share → Add to Home Screen & lock-screen alerts'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#E86F24] hover:bg-[#C85814] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer shadow-xs transition-colors"
            >
              <Share className="w-3.5 h-3.5" />
              <span>Install</span>
            </button>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss iPhone install prompt"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {showLockScreenPrompt && !(visible && isIos && !isInstalled) && (
        <div
          role="region"
          aria-label="Enable lock-screen notifications"
          className={`fixed z-50 ${positionClass} transition-all duration-300`}
        >
          <div className="bg-slate-900 text-white border border-slate-800 shadow-xl rounded-2xl p-3.5 flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl bg-[#E86F24]/20 text-[#F59E64] flex items-center justify-center shrink-0">
              <BellRing className="w-5 h-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-white truncate">
                Allow Lock-Screen Notifications
              </p>
              <p className="text-[11px] text-slate-300 leading-snug mt-0.5">
                Get alerts for private messages &amp; new feed posts even when locked.
              </p>
            </div>
            <button
              type="button"
              disabled={enablingPush}
              onClick={() => void handleEnablePush()}
              className="px-3 py-2 rounded-xl bg-[#E86F24] hover:bg-[#C85814] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {enablingPush ? 'Enabling...' : 'Allow'}
            </button>
          </div>
        </div>
      )}

      <PWAInstallModal
        isOpen={modalOpen}
        onClose={() => {
          setGuideOpen(false);
          onExternalGuideClose?.();
        }}
        isIos={isIos}
        isIpad={isIpad}
        isInIframe={isInIframe}
        iosBrowserKind={iosBrowserKind}
      />
    </>
  );
};
