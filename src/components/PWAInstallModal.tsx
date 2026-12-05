import React, { useState } from 'react';
import {
  BellRing,
  Check,
  Compass,
  Copy,
  ExternalLink,
  PlusSquare,
  Share,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import { IosBrowserKind } from '../hooks/usePWAInstall';

interface PWAInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
  isIos: boolean;
  isIpad: boolean;
  isInIframe: boolean;
  iosBrowserKind: IosBrowserKind;
}

export const PWAInstallModal: React.FC<PWAInstallModalProps> = ({
  isOpen,
  onClose,
  isIos,
  isIpad,
  isInIframe,
  iosBrowserKind,
}) => {
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const appUrl =
    typeof window !== 'undefined' ? window.location.origin + '/' : 'https://chefsbook.app/';

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const needsSafariSwitch = isIos && (iosBrowserKind === 'in-app' || isInIframe);
  const isIosThirdPartyBrowser = isIos && iosBrowserKind === 'chrome-edge' && !isInIframe;
  const DeviceIcon = isIpad ? Tablet : Smartphone;

  return (
    <div
      className="fixed inset-0 z-[80] bg-slate-950/65 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pwa-install-modal-title"
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl border border-slate-200 shadow-2xl overflow-hidden text-slate-900 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Decorative Warm Editorial Header */}
        <div className="bg-gradient-to-br from-slate-900 via-slate-900 to-[#331B0E] px-5 pt-5 pb-4 text-white relative">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5">
              <img
                src="/apple-touch-icon.png"
                alt="Chefsbook App Icon"
                className="w-14 h-14 rounded-[22%] border border-white/20 shadow-lg shrink-0 bg-white"
              />
              <div>
                <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#F59E64]">
                  <DeviceIcon className="w-3.5 h-3.5" />
                  {isIos ? (isIpad ? 'iPad Home Screen App' : 'iPhone Home Screen App') : 'Install App'}
                </p>
                <h3
                  id="pwa-install-modal-title"
                  className="font-editorial text-lg font-semibold text-white leading-snug mt-0.5"
                >
                  Add Chefsbook to Home Screen
                </h3>
                <p className="text-xs text-slate-300 mt-0.5">
                  Install app &amp; unlock lock-screen notifications on {isIpad ? 'iPad' : 'iPhone'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close install guide"
              className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {needsSafariSwitch ? (
            <>
              <div className="rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 space-y-1.5">
                <p className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
                  <Compass className="w-4 h-4 text-[#C85814] shrink-0" />
                  {isInIframe
                    ? 'Open directly in Safari or Chrome first'
                    : 'Opened inside an in-app browser'}
                </p>
                <p className="text-xs text-amber-900/90 leading-relaxed">
                  Apple only enables <strong>Add to Home Screen</strong> and{' '}
                  <strong>lock-screen notifications</strong> once Chefsbook is opened directly in{' '}
                  <strong>Safari</strong> or <strong>Chrome</strong> (not inside WhatsApp,
                  Instagram, or a preview frame).
                </p>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <a
                  href={appUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-[#E86F24]" />
                  <span>Open App in New Tab</span>
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span className="text-emerald-700">Link Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                      <span>Copy App Link</span>
                    </>
                  )}
                </button>
              </div>

              <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                    1
                  </span>
                  <span>
                    Tap <strong>Open App in New Tab</strong> or <strong>Copy App Link</strong>{' '}
                    and open it in <strong>Safari</strong> (or iPhone Chrome).
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                    2
                  </span>
                  <span>
                    Tap <Share className="inline w-3.5 h-3.5 mx-0.5 text-slate-900" />{' '}
                    <strong>Share</strong> → <strong>Add to Home Screen</strong> →{' '}
                    <strong>Add</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                    3
                  </span>
                  <span>
                    Launch Chefsbook from your Home Screen icon and tap{' '}
                    <strong>Allow Notifications</strong> to receive alerts even when locked.
                  </span>
                </li>
              </ol>
            </>
          ) : isIos ? (
            <>
              {/* Visual Safari / iOS Chrome Toolbar Preview */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                  <span>
                    {isIosThirdPartyBrowser
                      ? 'Chrome / Browser Top Address Bar'
                      : isIpad
                      ? 'iPad Safari Toolbar (top-right)'
                      : 'iPhone Safari Bottom Bar'}
                  </span>
                  <span className="text-[#C85814] font-semibold">Tap Share</span>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex items-center justify-between shadow-xs">
                  {isIpad || isIosThirdPartyBrowser ? (
                    <>
                      <span className="text-[11px] font-mono text-slate-400 truncate">
                        chefsbook.app
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-orange-50 border border-[#E86F24]/50 text-[#C85814] text-xs font-semibold ring-2 ring-[#E86F24]/25">
                        <Share className="w-3.5 h-3.5" />
                        <span>Share</span>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-slate-300 text-xs font-mono">&lsaquo; &nbsp; &rsaquo;</span>
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-orange-50 border border-[#E86F24]/50 text-[#C85814] text-xs font-semibold ring-2 ring-[#E86F24]/25">
                        <Share className="w-3.5 h-3.5" />
                        <span>Share</span>
                      </span>
                      <span className="text-slate-300 text-xs font-mono">1 &nbsp; &#9633;</span>
                    </>
                  )}
                </div>

                <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 flex items-center justify-between shadow-xs">
                  <div className="flex items-center gap-2.5">
                    <PlusSquare className="w-4 h-4 text-[#E86F24]" />
                    <span className="text-xs font-semibold text-slate-900">
                      Add to Home Screen
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-[#C85814]">Step 2</span>
                </div>
              </div>

              <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed">
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                    1
                  </span>
                  <span>
                    Tap the <Share className="inline w-3.5 h-3.5 mx-0.5 text-slate-900" />{' '}
                    <strong>Share</strong> icon in{' '}
                    {isIosThirdPartyBrowser
                      ? 'your top-right address bar'
                      : isIpad
                      ? 'Safari’s top-right toolbar'
                      : 'Safari’s bottom toolbar'}
                    .
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                    2
                  </span>
                  <span>
                    Scroll down and tap <strong>Add to Home Screen</strong>, then tap{' '}
                    <strong>Add</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                    3
                  </span>
                  <span>
                    Open Chefsbook from your Home Screen and tap{' '}
                    <strong>Allow Lock-Screen Alerts</strong> so messages &amp; feed posts arrive
                    even when your {isIpad ? 'iPad' : 'iPhone'} is locked.
                  </span>
                </li>
              </ol>

              {isIosThirdPartyBrowser && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-2 text-[11px] text-slate-600">
                  <span>Using older Chrome/Edge on iOS? Open in Safari:</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    className="inline-flex items-center gap-1 font-semibold text-[#C85814] hover:text-slate-900 cursor-pointer shrink-0"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span className="text-emerald-700">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy Link</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 flex items-start gap-2.5 text-[11px] text-emerald-950">
                <BellRing className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <span>
                  Once opened from your Home Screen icon, iOS enables real push notifications on
                  your lock screen for every private message and feed post.
                </span>
              </div>
            </>
          ) : (
            <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-xl p-3.5">
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                  1
                </span>
                <span>
                  Open your browser menu (<strong>&#8942;</strong> on Android Chrome or the install
                  icon in your desktop address bar).
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                  2
                </span>
                <span>
                  Select <strong>Install Chefsbook</strong> or <strong>Add to Home screen</strong>.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-orange-100 text-[#C85814] font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                  3
                </span>
                <span>
                  Allow notifications when prompted to receive alerts even when your phone is
                  locked.
                </span>
              </li>
            </ol>
          )}

          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[44px] py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-xl cursor-pointer transition-colors"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};
