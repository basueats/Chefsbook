import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Mail,
  RefreshCw,
  User,
} from 'lucide-react';
import { Chef } from '../types';
import { ASSETS } from '../data/seedData';
import { signInChefWithGoogle } from '../firebase';
import { IOSInstallBanner } from './IOSInstallBanner';
import { PWAInstallButton } from './PWAInstallButton';

interface ChefAuthGateProps {
  onAuthenticated: (payload: {
    token: string;
    chef: Chef;
    chefs: Chef[];
    totalChefsCapacity?: number;
  }) => void;
}

function primeAutoNotificationsOnGesture() {
  try {
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'default'
    ) {
      void Notification.requestPermission().catch(() => {});
    }
  } catch {
    // ignore unsupported browsers
  }
}

async function parseJsonSafely(
  res: Response
): Promise<{ data: Record<string, unknown>; isJson: boolean }> {
  const raw = await res.text();
  if (!raw) return { data: {}, isJson: false };
  try {
    return { data: JSON.parse(raw) as Record<string, unknown>, isJson: true };
  } catch {
    if (res.status === 404) {
      return {
        data: {
          error:
            'The Email OTP server endpoint returned HTTP 404. Please ensure the backend API is running and try again.',
        },
        isJson: false,
      };
    }
    return {
      data: { error: `Server error (HTTP ${res.status}). Please try again.` },
      isJson: false,
    };
  }
}

export const ChefAuthGate: React.FC<ChefAuthGateProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [step, setStep] = useState<'form' | 'otp'>('form');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpChallengeToken, setOtpChallengeToken] = useState('');
  const [verifiedTargetEmail, setVerifiedTargetEmail] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [rememberFor30Days, setRememberFor30Days] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownSec]);

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setStep('form');
    setOtpInput('');
    setOtpChallengeToken('');
    setErrorMsg('');
  };

  const handleGoogleSignIn = async () => {
    primeAutoNotificationsOnGesture();
    setErrorMsg('');
    setGoogleLoading(true);
    try {
      const { idToken } = await signInChefWithGoogle();
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'Chefsbook-Client',
        },
        credentials: 'include',
        body: JSON.stringify({ idToken, rememberMe: rememberFor30Days }),
      });
      const { data } = await parseJsonSafely(res);
      if (!res.ok || !data.token || !data.chef) {
        setErrorMsg(
          typeof data.error === 'string'
            ? data.error
            : 'Unable to complete Google sign-in right now.'
        );
        return;
      }
      onAuthenticated({
        token: data.token as string,
        chef: data.chef as Chef,
        chefs: Array.isArray(data.chefs) ? (data.chefs as Chef[]) : [],
        totalChefsCapacity:
          typeof data.totalChefsCapacity === 'number' ? data.totalChefsCapacity : undefined,
      });
    } catch (err) {
      const raw = err instanceof Error ? err.message : '';
      if (raw.includes('popup-closed-by-user') || raw.includes('cancelled-popup-request')) {
        setErrorMsg('Google sign-in popup was closed. Click Continue with Google to try again.');
      } else if (raw.includes('popup-blocked')) {
        setErrorMsg('Your browser blocked the Google sign-in popup. Please allow popups and try again.');
      } else {
        setErrorMsg(raw || 'Google sign-in failed. Please try again or use Email OTP below.');
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleRequestOtp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    primeAutoNotificationsOnGesture();
    setErrorMsg('');
    const cleanEmail = email.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

    if (mode === 'register' && fullName.trim().length < 2) {
      setErrorMsg('Please enter your name.');
      return;
    }
    if (!emailRegex.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }

    setSubmitting(true);
    try {
      const payload =
        mode === 'register'
          ? { purpose: 'register', fullName: fullName.trim(), email: cleanEmail }
          : { purpose: 'login', email: cleanEmail };

      const res = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const { data } = await parseJsonSafely(res);
      if (!res.ok) {
        setErrorMsg(
          typeof data.error === 'string'
            ? data.error
            : 'Unable to send OTP to this email right now.'
        );
        return;
      }
      setVerifiedTargetEmail(typeof data.email === 'string' ? data.email : cleanEmail);
      setOtpChallengeToken(typeof data.otpToken === 'string' ? data.otpToken : '');
      setStep('otp');
      setOtpInput('');
      setCooldownSec(30);
    } catch {
      setErrorMsg('Network error while requesting OTP. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    primeAutoNotificationsOnGesture();
    setErrorMsg('');
    const cleanOtp = otpInput.replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setErrorMsg('Please enter the 6-digit OTP sent to your email.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'Chefsbook-Client',
        },
        credentials: 'include',
        body: JSON.stringify({
          purpose: mode,
          email: verifiedTargetEmail || email.trim().toLowerCase(),
          otp: cleanOtp,
          otpToken: otpChallengeToken,
          rememberMe: rememberFor30Days,
        }),
      });
      const { data } = await parseJsonSafely(res);
      if (!res.ok || !data.token || !data.chef) {
        setErrorMsg(
          typeof data.error === 'string'
            ? data.error
            : 'Invalid or expired OTP code. Please try again.'
        );
        return;
      }
      onAuthenticated({
        token: data.token as string,
        chef: data.chef as Chef,
        chefs: Array.isArray(data.chefs) ? (data.chefs as Chef[]) : [],
        totalChefsCapacity:
          typeof data.totalChefsCapacity === 'number' ? data.totalChefsCapacity : undefined,
      });
    } catch {
      setErrorMsg('Network error while verifying OTP. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Minimal Brand Header with Install App button */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <span className="font-editorial text-2xl font-semibold tracking-tight text-slate-900">
            Chefsbook
          </span>
          <div className="flex items-center gap-3">
            <PWAInstallButton variant="header" />
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:py-12">
        <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          {/* Left Editorial Visual Panel (desktop) */}
          <div className="hidden lg:flex lg:col-span-5 relative flex-col justify-between p-8 bg-slate-900 text-white overflow-hidden">
            <img
              src={ASSETS.heroDining}
              alt="Chefsbook Culinary Network"
              className="absolute inset-0 w-full h-full object-cover opacity-35"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/60 to-slate-900/40" />

            <div className="relative z-10 space-y-3">
              <p className="text-xs font-semibold uppercase tracking-widest text-[#E86F24]">
                Global Chefs Network
              </p>
              <h1 className="font-editorial text-3xl font-semibold leading-tight text-white">
                Sign in in seconds. Enter the kitchen immediately.
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">
                Watch live chef reels, share plating photos &amp; recipes, explore culinary jobs,
                and chat directly with chefs worldwide.
              </p>
            </div>

            <div className="relative z-10 pt-6 border-t border-white/15 space-y-2 text-xs text-slate-300">
              <p className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#E86F24] shrink-0" />
                <span>Instant entry with Google — no long signup forms</span>
              </p>
              <p className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#E86F24] shrink-0" />
                <span>Simple Name, Email ID &amp; 6-digit OTP verification</span>
              </p>
              <p className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#E86F24] shrink-0" />
                <span>Boost your profile anytime inside Edit Profile</span>
              </p>
            </div>
          </div>

          {/* Right Simple Login Card */}
          <div className="lg:col-span-7 p-6 sm:p-8 space-y-6">
            <div className="space-y-1">
              <h2 className="font-editorial text-2xl font-semibold text-slate-900">
                Welcome to Chefsbook
              </h2>
              <p className="text-sm text-slate-500">
                Continue with Google or verify quickly with your email OTP.
              </p>
            </div>

            {/* 1-Click Google Login */}
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={googleLoading || submitting}
              className="w-full min-h-[48px] px-4 py-3 bg-white hover:bg-slate-50 border-2 border-slate-200 hover:border-slate-300 rounded-xl text-sm font-semibold text-slate-900 flex items-center justify-center gap-3 shadow-xs transition-colors cursor-pointer disabled:opacity-60"
            >
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.87-3c-1.07.72-2.45 1.14-4.08 1.14-3.14 0-5.8-2.12-6.75-4.97H1.25v3.1A12 12 0 0 0 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.25 14.26A7.22 7.22 0 0 1 4.87 12c0-.78.14-1.54.38-2.26v-3.1H1.25A12 12 0 0 0 0 12c0 1.94.46 3.77 1.25 5.36l4-3.1z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.77c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.23 0 12 0A12 12 0 0 0 1.25 6.64l4 3.1C6.2 6.89 8.86 4.77 12 4.77z"
                />
              </svg>
              <span>{googleLoading ? 'Signing in with Google...' : 'Continue with Google'}</span>
            </button>

            {/* Divider */}
            <div className="relative flex items-center">
              <div className="flex-1 border-t border-slate-200" />
              <span className="px-3 text-xs font-medium text-slate-400 bg-white">
                or continue with Email OTP
              </span>
              <div className="flex-1 border-t border-slate-200" />
            </div>

            {/* Clean Mode Tabs: New Account vs Returning Sign In */}
            <div className="grid grid-cols-2 bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  mode === 'register'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                New Account
              </button>
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Returning Sign In
              </button>
            </div>

            {step === 'form' ? (
              <form onSubmit={handleRequestOtp} className="space-y-4">
                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Your Name
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Chef Arjun Mehta"
                        className="w-full pl-10 pr-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:border-[#E86F24]"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Email ID
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="chef@example.com"
                      className="w-full pl-10 pr-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:border-[#E86F24]"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberFor30Days}
                    onChange={(e) => setRememberFor30Days(e.target.checked)}
                    className="rounded border-slate-300 text-[#E86F24] focus:ring-[#E86F24]"
                  />
                  <span>Keep me signed in on this device for 30 days</span>
                </label>

                {errorMsg && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || googleLoading}
                  className="w-full min-h-[46px] py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-xl transition-colors cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'Sending 6-Digit OTP...' : 'Send Email OTP'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="space-y-4">
                <div className="p-3.5 rounded-xl bg-orange-50/70 border border-orange-200 text-xs text-slate-700">
                  We sent a 6-digit verification code to{' '}
                  <strong className="text-slate-900">{verifiedTargetEmail || email}</strong>.
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Enter 6-Digit OTP
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      required
                      value={otpInput}
                      onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="123456"
                      className="w-full pl-10 pr-3.5 py-2.5 text-lg font-mono tracking-[0.35em] text-slate-900 border border-slate-300 rounded-xl focus:outline-none focus:border-[#E86F24]"
                    />
                  </div>
                </div>

                {errorMsg && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || otpInput.length !== 6}
                  className="w-full min-h-[46px] py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-xl transition-colors cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'Verifying...' : 'Verify & Enter Chefsbook'}
                </button>

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('form');
                      setErrorMsg('');
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Change email
                  </button>
                  <button
                    type="button"
                    disabled={cooldownSec > 0 || submitting}
                    onClick={() => handleRequestOtp()}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C85814] hover:text-slate-900 disabled:text-slate-400 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {cooldownSec > 0 ? `Resend in ${cooldownSec}s` : 'Resend OTP'}
                  </button>
                </div>
              </form>
            )}

            <p className="text-[11px] text-slate-400 text-center">
              Want more visibility? Add your photo, kitchen details, certificates, and intro video
              anytime inside <strong>Edit Profile</strong>.
            </p>
          </div>
        </div>
      </main>
      <IOSInstallBanner />
    </div>
  );
};
