import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  ImagePlus,
  KeyRound,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Chef } from '../types';
import { ASSETS, INITIAL_CHEFS } from '../data/seedData';
import { compressChefImageFile } from '../utils/imageUpload';
import { ResilientImage } from './ResilientImage';
import { SpecialtyTabPicker } from './SpecialtyTabPicker';
import {
  fetchFirebaseAuthorizedDomains,
  FIREBASE_AUTHORIZED_DOMAINS_URL,
  signInChefWithGoogle,
} from '../firebase';

interface ChefAuthGateProps {
  onAuthenticated: (payload: {
    token: string;
    chef: Chef;
    chefs: Chef[];
    totalChefsCapacity?: number;
  }) => void;
}

async function parseJsonSafely(res: Response): Promise<{ data: Record<string, unknown>; isJson: boolean }> {
  const raw = await res.text();
  if (!raw) return { data: {}, isJson: false };
  try {
    return { data: JSON.parse(raw) as Record<string, unknown>, isJson: true };
  } catch {
    if (res.status === 404) {
      return {
        data: {
          error:
            'The Email OTP API is unavailable on this static host (HTTP 404). Please use "Sign in with Google" above to sign in immediately.',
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

function formatGoogleAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code) : '';
  const msg = err instanceof Error ? err.message : '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google Sign-In popup was closed before completing authentication. Please try again.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the Google Sign-In popup. Please allow popups for this site and click Sign in with Google again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not yet added to Firebase Authorized Domains. Add your deployment domain in Firebase Console > Authentication > Settings > Authorized domains.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while connecting to Google Sign-In. Please check your connection and try again.';
  }
  return msg || 'Could not complete Google Sign-In. Please try again.';
}

const GoogleLogoIcon: React.FC = () => (
  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
    />
  </svg>
);

export const ChefAuthGate: React.FC<ChefAuthGateProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'register' | 'login'>('login');

  // Step state ('form' -> 'otp')
  const [step, setStep] = useState<'form' | 'otp'>('form');
  const [otpInput, setOtpInput] = useState('');
  const [otpChallengeToken, setOtpChallengeToken] = useState<string>('');
  const [verifiedTargetEmail, setVerifiedTargetEmail] = useState('');
  const [previewOtpNotice, setPreviewOtpNotice] = useState<string | null>(null);
  const [smtpWarning, setSmtpWarning] = useState<string | null>(null);
  const [deliveryMode, setDeliveryMode] = useState<'smtp' | 'preview'>('preview');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [unauthorizedDomainHost, setUnauthorizedDomainHost] = useState<string | null>(null);
  const [domainAlreadyAuthorizedInFirebase, setDomainAlreadyAuthorizedInFirebase] = useState(false);
  const [authorizedAltDomains, setAuthorizedAltDomains] = useState<string[]>([]);
  const [copiedDomain, setCopiedDomain] = useState(false);

  // Shared 30-day session persistence preference
  const [rememberFor30Days, setRememberFor30Days] = useState(true);

  // Login field (Email ID + OTP ONLY — no phone number required)
  const [loginEmail, setLoginEmail] = useState('');

  // Registration fields (strictly validated on client + server before OTP is issued)
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [workplace, setWorkplace] = useState('');
  const [title, setTitle] = useState('Executive Chef');
  const [city, setCity] = useState('Dubai');
  const [country, setCountry] = useState('United Arab Emirates');
  const [expYears, setExpYears] = useState(6);
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>([
    'International',
    'Sustainability',
  ]);
  const [avatarData, setAvatarData] = useState('');

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownSec]);

  const switchMode = (nextMode: 'register' | 'login') => {
    setMode(nextMode);
    setStep('form');
    setOtpInput('');
    setOtpChallengeToken('');
    setPreviewOtpNotice(null);
    setSmtpWarning(null);
    setErrorMsg('');
    setUnauthorizedDomainHost(null);
    setDomainAlreadyAuthorizedInFirebase(false);
  };

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    setPhotoProcessing(true);
    setErrorMsg('');
    try {
      const compressed = await compressChefImageFile(file, 640, 0.84);
      setAvatarData(compressed);
    } catch {
      setErrorMsg('Could not process the selected photo. Please choose a JPG, PNG, or WebP file.');
    } finally {
      setPhotoProcessing(false);
    }
  };

  const handleCopyDomain = async () => {
    if (!unauthorizedDomainHost) return;
    try {
      await navigator.clipboard.writeText(unauthorizedDomainHost);
      setCopiedDomain(true);
      window.setTimeout(() => setCopiedDomain(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleGoogleSignIn = async () => {
    setGoogleSubmitting(true);
    setErrorMsg('');
    setUnauthorizedDomainHost(null);
    setDomainAlreadyAuthorizedInFirebase(false);
    try {
      const { idToken, chef: firebaseChef } = await signInChefWithGoogle(rememberFor30Days);
      try {
        const res = await fetch('/api/auth/google', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'Chefsbook-Client',
          },
          body: JSON.stringify({
            idToken,
            rememberMe: rememberFor30Days,
          }),
        });
        const { data, isJson } = await parseJsonSafely(res);
        if (res.ok && data.token && data.chef) {
          onAuthenticated({
            token: data.token as string,
            chef: data.chef as Chef,
            chefs: Array.isArray(data.chefs) ? (data.chefs as Chef[]) : INITIAL_CHEFS,
            totalChefsCapacity:
              typeof data.totalChefsCapacity === 'number' ? data.totalChefsCapacity : undefined,
          });
          return;
        }
        // If deployed on a static host where /api/* returns non-JSON 404, continue seamlessly with verified Firebase session
        if (!isJson && res.status === 404) {
          onAuthenticated({
            token: idToken,
            chef: firebaseChef,
            chefs: [firebaseChef, ...INITIAL_CHEFS.filter((c) => c.email !== firebaseChef.email)],
          });
          return;
        }
        setErrorMsg(
          typeof data.error === 'string'
            ? data.error
            : 'Google Sign-In verification failed on the server. Please try again.'
        );
      } catch {
        // Offline / static host fallback using verified Firebase Authentication & Firestore profile
        onAuthenticated({
          token: idToken,
          chef: firebaseChef,
          chefs: [firebaseChef, ...INITIAL_CHEFS.filter((c) => c.email !== firebaseChef.email)],
        });
      }
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: string }).code)
          : '';
      if (code === 'auth/unauthorized-domain') {
        const host =
          typeof window !== 'undefined' ? window.location.hostname : 'this deployment domain';
        setUnauthorizedDomainHost(host);
        const info = await fetchFirebaseAuthorizedDomains();
        if (info.authorizedDomains.length > 0 && info.isCurrentHostAuthorized) {
          setDomainAlreadyAuthorizedInFirebase(true);
          setErrorMsg(
            `Domain "${host}" is already listed in Firebase Authorized Domains. Your browser cached an earlier Firebase Auth check—click "Reload & Retry" below to refresh the session.`
          );
        } else {
          setDomainAlreadyAuthorizedInFirebase(false);
          setErrorMsg(
            `Domain "${host}" is not yet in Firebase Authorized Domains for Google Sign-In.`
          );
        }
        const altHosts = info.authorizedDomains.filter(
          (d) =>
            d !== host &&
            !d.endsWith('.firebaseapp.com') &&
            !d.endsWith('.web.app') &&
            (d.includes('chefsbook') || d.includes('vercel.app'))
        );
        setAuthorizedAltDomains(altHosts.slice(0, 3));
      } else {
        setErrorMsg(formatGoogleAuthError(err));
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const validateClientFields = (): string | null => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (mode === 'login') {
      if (!emailRegex.test(loginEmail.trim().toLowerCase())) {
        return 'Please enter a valid registered email address.';
      }
      return null;
    }

    if (fullName.trim().length < 2) {
      return 'Full Name is required (at least 2 characters).';
    }
    const digits = phone.replace(/\D/g, '');
    if (!/^[+\d\s().-]+$/.test(phone.trim()) || digits.length < 7 || digits.length > 15) {
      return 'Please enter a valid phone number (7 to 15 digits).';
    }
    if (!emailRegex.test(email.trim().toLowerCase())) {
      return 'Please enter a valid email address (e.g. chef@kitchen.com).';
    }
    if (workplace.trim().length < 2) {
      return 'Please enter where you currently work (restaurant, hotel, or kitchen).';
    }
    if (title.trim().length < 2 || city.trim().length < 2 || country.trim().length < 2) {
      return 'Please fill in your Role/Title, City, and Country.';
    }
    if (!Number.isInteger(expYears) || expYears < 1 || expYears > 60) {
      return 'Years of experience must be between 1 and 60.';
    }
    if (selectedCuisines.length === 0) {
      return 'Please select at least one specialty tab (or add one under Other).';
    }
    if (!avatarData) {
      return 'Chef portrait photo is mandatory. Please upload your photo before continuing.';
    }
    return null;
  };

  const requestEmailOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (photoProcessing) {
      setErrorMsg('Please wait a moment while your chef photo finishes preparing.');
      return;
    }
    const clientErr = validateClientFields();
    if (clientErr) {
      setErrorMsg(clientErr);
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const payload =
        mode === 'login'
          ? {
              purpose: 'login',
              email: loginEmail.trim(),
            }
          : {
              purpose: 'register',
              fullName: fullName.trim(),
              phone: phone.trim(),
              email: email.trim(),
              workplace: workplace.trim(),
              title: title.trim(),
              city: city.trim(),
              country: country.trim(),
              experienceYears: expYears,
              cuisines: selectedCuisines,
              avatar: avatarData,
            };

      const res = await fetch('/api/auth/send-otp', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'Chefsbook-Client',
        },
        body: JSON.stringify(payload),
      });
      const { data } = await parseJsonSafely(res);
      if (!res.ok) {
        setErrorMsg(
          typeof data.error === 'string'
            ? data.error
            : 'Could not send email verification OTP.'
        );
        return;
      }

      setVerifiedTargetEmail(
        typeof data.email === 'string'
          ? data.email
          : mode === 'login'
          ? loginEmail.trim()
          : email.trim()
      );
      setOtpChallengeToken(typeof data.otpToken === 'string' ? data.otpToken : '');
      setDeliveryMode(data.deliveryMode === 'smtp' ? 'smtp' : 'preview');
      setPreviewOtpNotice(typeof data.previewOtp === 'string' ? data.previewOtp : null);
      setSmtpWarning(typeof data.smtpWarning === 'string' ? data.smtpWarning : null);
      setStep('otp');
      setOtpInput('');
      setCooldownSec(15);
    } catch {
      setErrorMsg(
        'Unable to reach the Email OTP server right now. You can use "Sign in with Google" above or try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedOtp = otpInput.replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(cleanedOtp)) {
      setErrorMsg('Please enter the 6-digit verification code sent to your email.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'Chefsbook-Client',
        },
        body: JSON.stringify({
          purpose: mode,
          email: verifiedTargetEmail,
          otp: cleanedOtp,
          otpToken: otpChallengeToken || undefined,
          rememberMe: rememberFor30Days,
        }),
      });
      const { data } = await parseJsonSafely(res);
      if (!res.ok) {
        setErrorMsg(
          typeof data.error === 'string' ? data.error : 'Invalid or expired OTP code.'
        );
        return;
      }

      onAuthenticated({
        token: data.token as string,
        chef: data.chef as Chef,
        chefs: (data.chefs as Chef[]) || [],
        totalChefsCapacity:
          typeof data.totalChefsCapacity === 'number' ? data.totalChefsCapacity : undefined,
      });
    } catch {
      setErrorMsg('Unable to reach the verification server right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const prefillDemoAccount = () => {
    switchMode('login');
    setLoginEmail('tarek.mansour@chefs-egypt.com');
  };

  const rememberMeControl = (
    <label className="flex items-center gap-2.5 select-none cursor-pointer">
      <input
        type="checkbox"
        checked={rememberFor30Days}
        onChange={(e) => setRememberFor30Days(e.target.checked)}
        className="w-4 h-4 rounded border-slate-300 text-[#E86F24] focus:ring-[#E86F24] cursor-pointer"
      />
      <span className="text-xs font-medium text-slate-700">
        Remember me for 30 days on this device
      </span>
    </label>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <span className="font-editorial text-xl font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Chefsbook
          </span>
          <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
            Verified Chefs-Only Global Network
          </span>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {/* Left Showcase */}
          <div className="lg:col-span-6 space-y-7">
            <div className="space-y-4">
              <p className="text-sm font-medium text-[#C85814]">
                Chefs-Only Verification · Google Sign-In &amp; Email OTP
              </p>
              <h1 className="font-editorial text-4xl sm:text-5xl font-semibold text-slate-900 leading-[1.12] max-w-xl">
                Where verified chefs connect, share, and advance.
              </h1>
              <p className="text-base text-slate-600 leading-relaxed max-w-xl">
                Sign in instantly with your verified Google account or with your Email ID and a
                6-digit OTP to access the global chef feed, recipes, books, dish gallery, live
                jobs, and private chat.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.dishFeast}
                  alt="Wood-fire chef plating"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.dishPastry}
                  alt="Artisanal patisserie showcase"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.dishPasta}
                  alt="Handmade pasta preparation"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.heroDining}
                  alt="Tasting menu table service"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <ShieldCheck className="w-4 h-4 text-[#E86F24]" />
                <span>Fast &amp; Secure Chef Access</span>
              </div>
              <ul className="space-y-2 text-xs text-slate-600">
                <li>1. Sign in directly with your Google Email ID using Firebase Google Authenticator.</li>
                <li>2. Or sign in with your registered Email ID and a 6-digit OTP — no phone number needed.</li>
                <li>3. Enable &ldquo;Remember me for 30 days&rdquo; to stay signed in securely on this device.</li>
              </ul>
              <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  Testing Email OTP with an existing chef account?
                </span>
                <button
                  type="button"
                  onClick={prefillDemoAccount}
                  className="text-xs font-semibold text-[#C85814] hover:text-slate-900 cursor-pointer"
                >
                  Fill Sample Chef Email &rarr;
                </button>
              </div>
            </div>
          </div>

          {/* Right Verification & Login Card */}
          <div className="lg:col-span-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-7 space-y-5">
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Join as a Chef
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Chef Sign In
                </button>
              </div>

              {/* Firebase Google Authenticator Sign-In (available on both tabs before OTP step) */}
              {step === 'form' && (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={googleSubmitting || submitting}
                    onClick={handleGoogleSignIn}
                    className="w-full py-2.5 px-4 text-sm font-semibold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg flex items-center justify-center gap-2.5 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <GoogleLogoIcon />
                    <span>
                      {googleSubmitting
                        ? 'Connecting to Google...'
                        : mode === 'login'
                        ? 'Sign in with Google'
                        : 'Continue with Google'}
                    </span>
                  </button>

                  <div className="relative flex items-center py-1">
                    <div className="flex-1 border-t border-slate-200" />
                    <span className="px-3 text-[11px] font-medium text-slate-400 uppercase tracking-wider">
                      or continue with Email OTP
                    </span>
                    <div className="flex-1 border-t border-slate-200" />
                  </div>
                </div>
              )}

              {step === 'otp' ? (
                <form onSubmit={handleVerifyOtp} className="space-y-4">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('form');
                      setErrorMsg('');
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Edit details / change email
                  </button>

                  <div className="space-y-1">
                    <h2 className="font-editorial text-2xl font-semibold text-slate-900">
                      Verify Your Email OTP
                    </h2>
                    <p className="text-xs text-slate-600">
                      Enter the 6-digit verification code sent to{' '}
                      <span className="font-semibold text-slate-900">{verifiedTargetEmail}</span>.
                    </p>
                  </div>

                  {deliveryMode === 'smtp' ? (
                    <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <span>
                        A 6-digit verification email has been sent to your inbox. Check your inbox
                        or spam folder and enter the code below.
                      </span>
                    </div>
                  ) : (
                    previewOtpNotice && (
                      <div className="p-3.5 rounded-lg bg-orange-50 border border-orange-200 space-y-1.5">
                        <p className="text-xs font-semibold text-slate-900">
                          {smtpWarning
                            ? 'SMTP Fallback Preview Code'
                            : 'Email Preview Code (SMTP not configured in Secrets)'}
                        </p>
                        {smtpWarning && (
                          <p className="text-[11px] text-amber-900">{smtpWarning}</p>
                        )}
                        <p className="text-xs text-slate-600">
                          Your verification code for{' '}
                          <span className="font-medium">{verifiedTargetEmail}</span> is:{' '}
                          <span className="font-mono text-sm font-bold text-[#C85814] tracking-widest">
                            {previewOtpNotice}
                          </span>
                        </p>
                      </div>
                    )
                  )}

                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-slate-700">
                      6-Digit Email Verification Code *
                    </span>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        value={otpInput}
                        onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Enter 6-digit OTP"
                        className="w-full pl-9 pr-3 py-2.5 text-base font-mono tracking-[0.3em] border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </label>

                  {rememberMeControl}

                  {errorMsg && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                      {errorMsg}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {submitting
                      ? 'Verifying...'
                      : mode === 'register'
                      ? 'Verify Email & Create Chef Account'
                      : 'Verify Email & Log In'}
                  </button>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                    <span className="text-slate-500">Didn&apos;t receive the code?</span>
                    <button
                      type="button"
                      disabled={cooldownSec > 0 || submitting}
                      onClick={() => requestEmailOtp()}
                      className="font-semibold text-[#C85814] hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3 h-3" />
                      {cooldownSec > 0 ? `Resend in ${cooldownSec}s` : 'Resend OTP'}
                    </button>
                  </div>
                </form>
              ) : mode === 'login' ? (
                <form onSubmit={requestEmailOtp} className="space-y-4">
                  <div className="space-y-1">
                    <h2 className="font-editorial text-2xl font-semibold text-slate-900">
                      Chef Sign In (Email OTP)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Enter your registered email address to receive a 6-digit OTP. No phone number
                      is required.
                    </p>
                  </div>

                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-slate-700">
                      Registered Email Address *
                    </span>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        required
                        value={loginEmail}
                        onChange={(e) => setLoginEmail(e.target.value)}
                        placeholder="e.g. tarek.mansour@chefs-egypt.com"
                        className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </label>

                  {rememberMeControl}

                  {errorMsg && (
                    <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-2.5">
                      <p className="font-medium">{errorMsg}</p>
                      {unauthorizedDomainHost && (
                        <div className="pt-2 border-t border-rose-200/80 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="px-2 py-1 rounded bg-white border border-rose-200 font-mono text-[11px] text-slate-900">
                              {unauthorizedDomainHost}
                            </code>
                            {domainAlreadyAuthorizedInFirebase ? (
                              <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                <RefreshCw className="w-3 h-3" />
                                Reload &amp; Retry
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={handleCopyDomain}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white hover:bg-rose-100 border border-rose-200 text-[11px] font-semibold text-slate-800 cursor-pointer"
                                >
                                  {copiedDomain ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-700" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      Copy domain
                                    </>
                                  )}
                                </button>
                                <a
                                  href={FIREBASE_AUTHORIZED_DOMAINS_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold"
                                >
                                  Add in Firebase Console
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              </>
                            )}
                          </div>
                          {authorizedAltDomains.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-700">
                              <span>Or open your already-authorized URL:</span>
                              {authorizedAltDomains.map((dom) => (
                                <a
                                  key={dom}
                                  href={`https://${dom}`}
                                  className="font-semibold text-[#C85814] underline hover:text-slate-900"
                                >
                                  {dom}
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || googleSubmitting}
                    className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {submitting ? 'Sending Verification OTP...' : 'Send Email OTP to Sign In'}
                  </button>
                </form>
              ) : (
                <form onSubmit={requestEmailOtp} className="space-y-4">
                  <div className="space-y-1">
                    <h2 className="font-editorial text-2xl font-semibold text-slate-900">
                      Create Your Chef Account
                    </h2>
                    <p className="text-xs text-slate-500">
                      All details are verified and stored in the Admin Chef Database after email OTP
                      confirmation.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Full Name *</span>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Nadia Al-Sabah"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Phone Number *</span>
                      <div className="relative">
                        <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="tel"
                          required
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder="+971 50 123 4567"
                          className="w-full pl-8 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Email Address *</span>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="chef@kitchen.com"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">
                        Where You Work *
                      </span>
                      <input
                        type="text"
                        required
                        value={workplace}
                        onChange={(e) => setWorkplace(e.target.value)}
                        placeholder="Hotel, Restaurant, Kitchen"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <label className="block space-y-1 sm:col-span-2">
                      <span className="text-xs font-medium text-slate-700">Title / Role *</span>
                      <input
                        type="text"
                        required
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">City *</span>
                      <input
                        type="text"
                        required
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Years Exp *</span>
                      <input
                        type="number"
                        required
                        min={1}
                        max={60}
                        value={expYears}
                        onChange={(e) => setExpYears(Number(e.target.value) || 0)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">Country *</span>
                    <input
                      type="text"
                      required
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </label>

                  {/* Interactive Cuisine / Specialty Tabs + Other */}
                  <SpecialtyTabPicker
                    selected={selectedCuisines}
                    onChange={setSelectedCuisines}
                  />

                  {/* Mandatory Chef Portrait Photo */}
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-slate-700">
                      Chef Portrait Photo * (Mandatory)
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      <label
                        className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg border cursor-pointer transition-colors ${
                          avatarData
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                            : 'bg-slate-50 text-slate-800 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        <ImagePlus className="w-4 h-4 text-[#E86F24]" />
                        <span>
                          {photoProcessing
                            ? 'Preparing photo...'
                            : avatarData
                            ? 'Chef photo ready (Change)'
                            : 'Upload Mandatory Chef Photo'}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => handlePhotoUpload(e.target.files?.[0])}
                          className="hidden"
                        />
                      </label>

                      {avatarData && (
                        <img
                          src={avatarData}
                          alt="Chef portrait preview"
                          className="w-11 h-11 rounded-full object-cover object-top border border-slate-300"
                        />
                      )}
                    </div>
                  </div>

                  {rememberMeControl}

                  {errorMsg && (
                    <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-2.5">
                      <p className="font-medium">{errorMsg}</p>
                      {unauthorizedDomainHost && (
                        <div className="pt-2 border-t border-rose-200/80 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="px-2 py-1 rounded bg-white border border-rose-200 font-mono text-[11px] text-slate-900">
                              {unauthorizedDomainHost}
                            </code>
                            {domainAlreadyAuthorizedInFirebase ? (
                              <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                <RefreshCw className="w-3 h-3" />
                                Reload &amp; Retry
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={handleCopyDomain}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white hover:bg-rose-100 border border-rose-200 text-[11px] font-semibold text-slate-800 cursor-pointer"
                                >
                                  {copiedDomain ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-700" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      Copy domain
                                    </>
                                  )}
                                </button>
                                <a
                                  href={FIREBASE_AUTHORIZED_DOMAINS_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold"
                                >
                                  Add in Firebase Console
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              </>
                            )}
                          </div>
                          {authorizedAltDomains.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-700">
                              <span>Or open your already-authorized URL:</span>
                              {authorizedAltDomains.map((dom) => (
                                <a
                                  key={dom}
                                  href={`https://${dom}`}
                                  className="font-semibold text-[#C85814] underline hover:text-slate-900"
                                >
                                  {dom}
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || googleSubmitting || photoProcessing}
                    className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {submitting
                      ? 'Sending Email OTP...'
                      : 'Send Email Verification OTP & Continue'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
