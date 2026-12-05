import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type IosBrowserKind = 'safari' | 'chrome-edge' | 'in-app' | 'other';

export interface IosEnvironmentInfo {
  isIos: boolean;
  isIpad: boolean;
  isIphone: boolean;
  isInIframe: boolean;
  browserKind: IosBrowserKind;
}

const IOS_BANNER_DISMISS_KEY = 'chefsbook_ios_install_banner_dismissed_at';
const IOS_BANNER_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function detectIosEnvironment(): IosEnvironmentInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      isIos: false,
      isIpad: false,
      isIphone: false,
      isInIframe: false,
      browserKind: 'other',
    };
  }

  const ua = navigator.userAgent || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;
  const isTouchMac = /macintosh/i.test(ua) && maxTouchPoints > 1;
  const isIpad = /ipad/i.test(ua) || isTouchMac;
  const isIphoneOrIpod = /iphone|ipod/i.test(ua);
  const isIos = isIpad || isIphoneOrIpod;

  let isInIframe = false;
  try {
    isInIframe = window.self !== window.top;
  } catch {
    isInIframe = true;
  }

  if (!isIos) {
    return {
      isIos: false,
      isIpad: false,
      isIphone: false,
      isInIframe,
      browserKind: 'other',
    };
  }

  const isInAppBrowser =
    /fban|fbav|instagram|whatsapp|line|micromessenger|linkedinapp|snapchat|twitter|gsa\/|tiktok/i.test(
      ua
    );
  const isThirdPartyIosBrowser = /crios|fxios|edgios|opios/i.test(ua);
  const isGenuineSafari =
    /safari/i.test(ua) &&
    /version\//i.test(ua) &&
    !isThirdPartyIosBrowser &&
    !isInAppBrowser;

  let browserKind: IosBrowserKind = 'in-app';
  if (isInAppBrowser) {
    browserKind = 'in-app';
  } else if (isThirdPartyIosBrowser) {
    browserKind = 'chrome-edge';
  } else if (isGenuineSafari) {
    browserKind = 'safari';
  }

  return {
    isIos: true,
    isIpad,
    isIphone: !isIpad,
    isInIframe,
    browserKind,
  };
}

export function isIosBannerRecentlyDismissed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(IOS_BANNER_DISMISS_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts < IOS_BANNER_COOLDOWN_MS;
  } catch {
    return false;
  }
}

export function markIosBannerDismissed(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(IOS_BANNER_DISMISS_KEY, String(Date.now()));
  } catch {
    // ignore storage errors
  }
}

export function usePWAInstall(onInstalled?: () => void) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() => isRunningStandalone());
  const [installing, setInstalling] = useState(false);
  const [iosEnv] = useState<IosEnvironmentInfo>(() => detectIosEnvironment());

  useEffect(() => {
    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayMode = () => {
      if (isRunningStandalone()) {
        setIsInstalled(true);
        setDeferredPrompt(null);
      }
    };
    mediaQuery.addEventListener?.('change', handleDisplayMode);

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      onInstalled?.();
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);

    return () => {
      mediaQuery.removeEventListener?.('change', handleDisplayMode);
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, [onInstalled]);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'manual'> => {
    if (!deferredPrompt) {
      return 'manual';
    }
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      if (choice.outcome === 'accepted') {
        setIsInstalled(true);
        onInstalled?.();
      }
      return choice.outcome;
    } catch {
      return 'manual';
    } finally {
      setInstalling(false);
    }
  }, [deferredPrompt, onInstalled]);

  return {
    canNativeInstall: Boolean(deferredPrompt),
    isInstalled,
    installing,
    isIos: iosEnv.isIos,
    isIpad: iosEnv.isIpad,
    isIphone: iosEnv.isIphone,
    isInIframe: iosEnv.isInIframe,
    iosBrowserKind: iosEnv.browserKind,
    promptInstall,
  };
}
