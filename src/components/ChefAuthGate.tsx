import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ImagePlus,
  KeyRound,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Chef } from '../types';
import { ASSETS } from '../data/seedData';
import { signInChefWithGoogle } from '../firebase';
import { compressChefImageFile } from '../utils/imageUpload';
import { ResilientImage } from './ResilientImage';
import { SpecialtyTabPicker } from './SpecialtyTabPicker';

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
  // Default to full Chef Registration form so every new member completes their profile and verifies with Email OTP
  const [mode, setMode] = useState<'register' | 'login'>('register');

  // Step state ('form' -> 'otp')
  const [step, setStep] = useState<'form' | 'otp'>('form');
  const [otpInput, setOtpInput] = useState('');
  const [otpChallengeToken, setOtpChallengeToken] = useState<string>('');
  const [verifiedTargetEmail, setVerifiedTargetEmail] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Shared 30-day session persistence preference
  const [rememberFor30Days, setRememberFor30Days] = useState(true);

  // Returning chef sign-in (Email ID + Email OTP only)
  const [loginEmail, setLoginEmail] = useState('');

  // Full registration form fields (strictly validated on client + server before Email OTP is issued)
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
    setErrorMsg('');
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

  const validateClientFields = (): string | null => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (mode === 'login') {
      if (!emailRegex.test(loginEmail.trim().toLowerCase())) {
        return 'Please enter your registered email address.';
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
      setStep('otp');
      setOtpInput('');
      setCooldownSec(15);
    } catch {
      setErrorMsg('Unable to reach the Email OTP server right now. Please try again.');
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

  const handleGoogleSignIn = async () => {
    setGoogleLoading(true);
    setErrorMsg('');
    try {
      const { idToken } = await signInChefWithGoogle();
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
      const { data } = await parseJsonSafely(res);
      if (!res.ok) {
        setErrorMsg(
          typeof data.error === 'string'
            ? data.error
            : 'Could not verify your Google account right now. Please try again.'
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
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Google sign-in could not be completed. Please try again.'
      );
    } finally {
      setGoogleLoading(false);
    }
  };

  const prefillDemoAccount = () => {
    switchMode('login');
    setLoginEmail('nadia@alsabah-patisserie.ae');
  };

  const googleButtonBlock = (
    <div className="space-y-3">
      <button
        type="button"
        onClick={handleGoogleSignIn}
        disabled={googleLoading || submitting}
        className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg inline-flex items-center justify-center gap-2.5 cursor-pointer transition-colors disabled:opacity-60"
      >
        <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="#4285F4"
            d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.94H1.28v3.1A12 12 0 0 0 12 24Z"
          />
          <path
            fill="#FBBC05"
            d="M5.28 14.3A7.22 7.22 0 0 1 4.9 12c0-.8.14-1.57.38-2.3V6.6H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.4l4-3.1Z"
          />
          <path
            fill="#EA4335"
            d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1c.95-2.83 3.6-4.94 6.72-4.94Z"
          />
        </svg>
        <span>
          {googleLoading
            ? 'Opening Google...'
            : mode === 'register'
            ? 'Continue with Google'
            : 'Sign in with Google'}
        </span>
      </button>
      <p className="text-[11px] text-slate-500 text-center">
        {mode === 'register'
          ? 'Sign in quickly with Google — we will ask for your name, phone, and kitchen details right after.'
          : 'Returning Google chefs enter right away; new Google accounts finish their chef card once.'}
      </p>
      <div className="relative flex items-center py-0.5">
        <div className="flex-grow border-t border-slate-200" />
        <span className="px-3 text-[11px] font-medium text-slate-400">
          or use Email OTP
        </span>
        <div className="flex-grow border-t border-slate-200" />
      </div>
    </div>
  );

  const rememberMeControl = (
    <label className="flex items-center gap-2.5 select-none cursor-pointer min-h-[36px]">
      <input
        type="checkbox"
        checked={rememberFor30Days}
        onChange={(e) => setRememberFor30Days(e.target.checked)}
        className="w-4 h-4 rounded border-slate-300 text-[#E86F24] focus:ring-[#E86F24] cursor-pointer"
      />
      <span className="text-xs font-medium text-slate-700">
        Keep me signed in for 30 days on this device
      </span>
    </label>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col overflow-x-hidden">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-4">
          <span className="font-editorial text-xl font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Chefsbook
          </span>
          <span className="text-[11px] sm:text-xs font-medium text-slate-500 whitespace-nowrap truncate">
            Verified Chefs-Only Network
          </span>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 lg:py-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* Right Verification & Registration Card — appears first on mobile/tablet so chefs see the form immediately */}
          <div className="order-1 lg:order-2 lg:col-span-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-7 space-y-5">
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`min-h-[40px] py-2 px-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Join as a Chef
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`min-h-[40px] py-2 px-2 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Chef Sign In (OTP)
                </button>
              </div>

              {step === 'otp' ? (
                <form onSubmit={handleVerifyOtp} className="space-y-4">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('form');
                      setErrorMsg('');
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer min-h-[36px]"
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
                      <span className="font-semibold text-slate-900 break-all">{verifiedTargetEmail}</span>.
                    </p>
                  </div>

                  <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <span>
                      A 6-digit verification code has been emailed to{' '}
                      <strong className="break-all">{verifiedTargetEmail}</strong>. Check your inbox
                      or spam folder and enter the code below.
                    </span>
                  </div>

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
                    className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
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
                      Welcome back, Chef
                    </h2>
                    <p className="text-xs text-slate-500">
                      Sign in with Google or enter your registered email to receive a 6-digit code
                      in your inbox.
                    </p>
                  </div>

                  {googleButtonBlock}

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
                        placeholder="e.g. nadia@alsabah-patisserie.ae"
                        className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </label>

                  {rememberMeControl}

                  {errorMsg && (
                    <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-2">
                      <p className="font-medium">{errorMsg}</p>
                      {errorMsg.toLowerCase().includes('join as a chef') && (
                        <button
                          type="button"
                          onClick={() => {
                            setEmail(loginEmail.trim());
                            switchMode('register');
                          }}
                          className="text-xs font-semibold text-[#C85814] underline hover:text-slate-900 cursor-pointer"
                        >
                          Open full Join as a Chef registration form &rarr;
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || googleLoading}
                    className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {submitting ? 'Sending Email Code...' : 'Send 6-Digit Email Code'}
                  </button>
                </form>
              ) : (
                <form onSubmit={requestEmailOtp} className="space-y-4">
                  <div className="space-y-1">
                    <h2 className="font-editorial text-2xl font-semibold text-slate-900">
                      Join as a Chef
                    </h2>
                    <p className="text-xs text-slate-500">
                      Continue with Google (then finish your chef card in a quick pop-up) or fill
                      out the registration form below with Email OTP.
                    </p>
                  </div>

                  {googleButtonBlock}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-700">Full Name *</span>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Your Full Name"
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
                        className={`inline-flex items-center gap-2 px-3.5 py-2.5 min-h-[42px] text-xs font-semibold rounded-lg border cursor-pointer transition-colors ${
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
                    <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                      <p className="font-medium">{errorMsg}</p>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || photoProcessing}
                    className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {submitting
                      ? 'Sending Email OTP...'
                      : 'Send Email Verification OTP & Continue'}
                  </button>
                </form>
              )}
            </div>
          </div>

          {/* Left Showcase */}
          <div className="order-2 lg:order-1 lg:col-span-6 space-y-6 sm:space-y-7">
            <div className="space-y-3 sm:space-y-4">
              <p className="text-sm font-medium text-[#C85814]">
                Built for Real Kitchens · Google or Email Sign-In
              </p>
              <h1 className="font-editorial text-3xl sm:text-5xl font-semibold text-slate-900 leading-[1.12] max-w-xl">
                A home for working chefs to share stories, recipes, and real kitchen life.
              </h1>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-xl">
                From 5 AM croissant prep to midnight family meal after a slammed Friday service —
                meet cooks around the world, browse real Allrecipes classics and chef Instagram
                pages, find your next kitchen role, and message fellow chefs directly.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.dishFeast}
                  alt="Chefs laughing together at the kitchen pass"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.dishPastry}
                  alt="Pastry chef rolling early morning dough with flour on her apron"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.dishPasta}
                  alt="Chef tasting simmering sauce over the stove"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="aspect-[4/3] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                <ResilientImage
                  src={ASSETS.heroDining}
                  alt="Kitchen crew sharing laughs over family meal"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <ShieldCheck className="w-4 h-4 text-[#E86F24]" />
                <span>Two Easy Ways to Join Chefsbook</span>
              </div>
              <ul className="space-y-2 text-xs text-slate-600">
                <li>1. Continue with Google — sign in fast, then fill in your chef card (name, phone, kitchen, and photo) in the welcome pop-up.</li>
                <li>2. Or register directly with your Email ID and verify using the 6-digit code sent straight to your inbox.</li>
                <li>3. Returning chefs enter smoothly with Google or Email OTP and stay signed in for 30 days.</li>
              </ul>
              <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  Already have a registered chef email?
                </span>
                <button
                  type="button"
                  onClick={prefillDemoAccount}
                  className="text-xs font-semibold text-[#C85814] hover:text-slate-900 cursor-pointer"
                >
                  Try Sample Chef Email &rarr;
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
