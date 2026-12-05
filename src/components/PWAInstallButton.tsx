import React, { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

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
  const { isInstalled, installing, isIos, promptInstall } = usePWAInstall(onInstalled);
  const [guideOpen, setGuideOpen] = useState(false);

  if (isInstalled) return null;

  const handleClick = async () => {
    const outcome = await promptInstall();
    if (outcome === 'manual') {
      setGuideOpen(true);
    }
  };

  const buttonEl =
    variant === 'mobile-icon' ? (
      <button
        type="button"
        onClick={handleClick}
        disabled={installing}
        aria-label="Install Chefsbook App"
        title="Install Chefsbook App"
        className={`inline-flex items-center justify-center w-11 h-11 rounded-lg cursor-pointer transition-colors disabled:opacity-60 ${
          darkSurface
            ? 'text-white hover:bg-white/10'
            : 'text-[#C85814] hover:bg-orange-50'
        }`}
      >
        <Download className="w-[21px] h-[21px]" />
      </button>
    ) : variant === 'drawer' ? (
      <button
        type="button"
        onClick={handleClick}
        disabled={installing}
        className="w-full min-h-[44px] px-3.5 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
      >
        <Smartphone className="w-4 h-4 text-[#E86F24]" />
        <span>{installing ? 'Installing Chefsbook...' : 'Install Chefsbook App'}</span>
      </button>
    ) : (
      <button
        type="button"
        onClick={handleClick}
        disabled={installing}
        className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
      >
        <Download className="w-3.5 h-3.5 text-[#E86F24]" />
        <span>{installing ? 'Installing...' : 'Install App'}</span>
      </button>
    );

  return (
    <>
      {buttonEl}
      {guideOpen && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/65 flex items-center justify-center p-4"
          onClick={() => setGuideOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-2xl p-5 space-y-4 text-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="Chefsbook App Icon"
                  className="w-11 h-11 rounded-xl border border-slate-200 shrink-0"
                />
                <div>
                  <h3 className="text-base font-semibold text-slate-900">Install Chefsbook App</h3>
                  <p className="text-xs text-slate-500">
                    Launch full-screen with instant message &amp; post alerts
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                aria-label="Close install instructions"
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIos ? (
              <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#C85814]">1.</span>
                  <span>
                    Tap the <Share className="inline w-3.5 h-3.5 mx-0.5 text-slate-900" />{' '}
                    <strong>Share</strong> button in Safari&apos;s toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#C85814]">2.</span>
                  <span>
                    Scroll down and tap <strong>Add to Home Screen</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#C85814]">3.</span>
                  <span>
                    Tap <strong>Add</strong> — Chefsbook will appear right on your home screen.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#C85814]">1.</span>
                  <span>
                    Open your browser menu (<strong>⋮</strong> on Android Chrome or the install icon
                    in your address bar on desktop).
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#C85814]">2.</span>
                  <span>
                    Select <strong>Install Chefsbook</strong> or <strong>Add to Home screen</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono font-bold text-[#C85814]">3.</span>
                  <span>
                    Open Chefsbook anytime like a native app with live notifications enabled.
                  </span>
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setGuideOpen(false)}
              className="w-full py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
