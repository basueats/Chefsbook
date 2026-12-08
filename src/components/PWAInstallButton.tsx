import React, { useState } from 'react';
import { Download, Share } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { PWAInstallModal } from './PWAInstallModal';

interface PWAInstallButtonProps {
  variant?: 'header' | 'mobile-icon' | 'drawer';
  darkSurface?: boolean;
  onInstalled?: () => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  darkSurface = false,
  onInstalled,
}) => {
  const { isInstalled, installing, isIos, isIpad, isInIframe, iosBrowserKind, promptInstall } =
    usePWAInstall(onInstalled);
  const [guideOpen, setGuideOpen] = useState(false);

  if (isInstalled) return null;

  const handleClick = async () => {
    try {
      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'default'
      ) {
        void Notification.requestPermission().catch(() => {});
      }
    } catch {
      // ignore unsupported environments
    }
    const outcome = await promptInstall();
    if (outcome === 'manual') {
      setGuideOpen(true);
    }
  };

  const labelText = isIos
    ? isIpad
      ? 'Add iPad App'
      : 'Add to iPhone'
    : 'Install App';

  const drawerText = isIos
    ? isIpad
      ? 'Add Chefsbook to iPad Home Screen'
      : 'Add Chefsbook to iPhone Home Screen'
    : 'Install Chefsbook App';

  const buttonEl =
    variant === 'mobile-icon' ? (
      <button
        type="button"
        onClick={handleClick}
        disabled={installing}
        aria-label={labelText}
        title={labelText}
        className={`inline-flex items-center justify-center gap-1 h-9 px-2 sm:px-2.5 rounded-lg cursor-pointer transition-colors disabled:opacity-60 ${
          darkSurface
            ? 'text-white bg-white/10 hover:bg-white/20'
            : 'text-[#C85814] bg-orange-50/90 hover:bg-orange-100 border border-orange-200/80'
        }`}
      >
        {isIos ? <Share className="w-[17px] h-[17px]" /> : <Download className="w-[17px] h-[17px]" />}
        <span className="hidden min-[380px]:inline text-[11px] font-semibold whitespace-nowrap">
          {isIos ? 'Install' : 'App'}
        </span>
      </button>
    ) : variant === 'drawer' ? (
      <button
        type="button"
        onClick={handleClick}
        disabled={installing}
        className="w-full min-h-[44px] px-3.5 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
      >
        {isIos ? (
          <Share className="w-4 h-4 text-[#E86F24] shrink-0" />
        ) : (
          <Download className="w-4 h-4 text-[#E86F24] shrink-0" />
        )}
        <span>{installing ? 'Installing Chefsbook...' : drawerText}</span>
      </button>
    ) : (
      <button
        type="button"
        onClick={handleClick}
        disabled={installing}
        className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
      >
        {isIos ? (
          <Share className="w-3.5 h-3.5 text-[#E86F24]" />
        ) : (
          <Download className="w-3.5 h-3.5 text-[#E86F24]" />
        )}
        <span>{installing ? 'Installing...' : labelText}</span>
      </button>
    );

  return (
    <>
      {buttonEl}
      <PWAInstallModal
        isOpen={guideOpen}
        onClose={() => setGuideOpen(false)}
        isIos={isIos}
        isIpad={isIpad}
        isInIframe={isInIframe}
        iosBrowserKind={iosBrowserKind}
      />
    </>
  );
};
