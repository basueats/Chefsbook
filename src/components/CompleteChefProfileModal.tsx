import React, { useEffect, useState } from 'react';
import { CheckCircle2, ImagePlus, LogOut, Phone, ShieldCheck } from 'lucide-react';
import { Chef } from '../types';
import { compressPortraitForCloud } from '../utils/imageUpload';
import { SpecialtyTabPicker } from './SpecialtyTabPicker';

interface CompleteChefProfileModalProps {
  chef: Chef;
  authToken: string;
  onCompleted: (payload: {
    token: string;
    chef: Chef;
    chefs: Chef[];
    totalChefsCapacity?: number;
    uploadedAvatarDataUrl?: string;
  }) => void;
  onSignOut: () => void;
}

export const CompleteChefProfileModal: React.FC<CompleteChefProfileModalProps> = ({
  chef,
  authToken,
  onCompleted,
  onSignOut,
}) => {
  const [fullName, setFullName] = useState(chef.name || '');
  const [phone, setPhone] = useState(chef.phone || '');
  const [workplace, setWorkplace] = useState(chef.currentWorkplace || '');
  const [title, setTitle] = useState(chef.title || '');
  const [city, setCity] = useState(chef.city || '');
  const [country, setCountry] = useState(chef.country || '');
  const [expYearsInput, setExpYearsInput] = useState<string>(
    typeof chef.experienceYears === 'number' &&
      Number.isFinite(chef.experienceYears) &&
      chef.experienceYears >= 0
      ? String(Math.min(60, Math.round(chef.experienceYears)))
      : '0'
  );
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>(
    chef.cuisines && chef.cuisines.length > 0 ? chef.cuisines : ['International']
  );
  const [bio, setBio] = useState(chef.bio || '');
  const [avatarData, setAvatarData] = useState(chef.avatar || '');
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Lock page scrolling so the screen cannot move until chef registration is completed
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const blockEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', blockEscape, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', blockEscape, true);
    };
  }, []);

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    setPhotoProcessing(true);
    setErrorMsg('');
    try {
      const compressed = await compressPortraitForCloud(file);
      setAvatarData(compressed);
    } catch {
      setErrorMsg('Could not read that photo. Please upload a JPG, PNG, or WebP image.');
    } finally {
      setPhotoProcessing(false);
    }
  };

  const validateFields = (): string | null => {
    if (fullName.trim().length < 2) {
      return 'Please enter your full name (at least 2 letters).';
    }
    const digits = phone.replace(/\D/g, '');
    if (!/^[+\d\s().-]+$/.test(phone.trim()) || digits.length < 7 || digits.length > 15) {
      return 'Please enter a valid phone number (7 to 15 digits).';
    }
    if (workplace.trim().length < 2) {
      return 'Please tell us which restaurant, hotel, bakery, or kitchen you work in.';
    }
    if (title.trim().length < 2) {
      return 'Please enter your role or culinary title (e.g. Sous Chef, Pastry Chef, Head Chef).';
    }
    if (city.trim().length < 2 || country.trim().length < 2) {
      return 'Please enter both your city and country.';
    }
    const parsedExpYears =
      expYearsInput.trim() === '' ? 0 : Math.round(Number(expYearsInput.trim()));
    if (!Number.isInteger(parsedExpYears) || parsedExpYears < 0 || parsedExpYears > 60) {
      return 'Years of kitchen experience must be between 0 and 60.';
    }
    if (selectedCuisines.length === 0) {
      return 'Please pick at least one specialty or cuisine.';
    }
    if (!avatarData) {
      return 'Please upload a chef portrait photo before continuing.';
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (photoProcessing) {
      setErrorMsg('Hold on a second while your photo finishes preparing.');
      return;
    }
    const clientErr = validateFields();
    if (clientErr) {
      setErrorMsg(clientErr);
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/auth/complete-profile', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'Chefsbook-Client',
        },
        body: JSON.stringify({
          fullName: fullName.trim(),
          phone: phone.trim(),
          workplace: workplace.trim(),
          title: title.trim(),
          city: city.trim(),
          country: country.trim(),
          experienceYears:
            expYearsInput.trim() === ''
              ? 0
              : Math.min(60, Math.max(0, Math.round(Number(expYearsInput.trim()) || 0))),
          cuisines: selectedCuisines,
          bio: bio.trim(),
          avatar: avatarData,
          rememberMe: true,
        }),
      });
      const raw = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        setErrorMsg(`Server error (HTTP ${res.status}). Please try again.`);
        return;
      }
      if (!res.ok) {
        setErrorMsg(
          typeof data.error === 'string'
            ? data.error
            : 'Please double-check all required chef registration fields.'
        );
        return;
      }
      onCompleted({
        token: data.token as string,
        chef: data.chef as Chef,
        chefs: Array.isArray(data.chefs) ? (data.chefs as Chef[]) : [],
        totalChefsCapacity:
          typeof data.totalChefsCapacity === 'number' ? data.totalChefsCapacity : undefined,
        uploadedAvatarDataUrl: avatarData.startsWith('data:image/') ? avatarData : undefined,
      });
    } catch {
      setErrorMsg('Could not reach the server. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="complete-chef-profile-title"
      className="fixed inset-0 z-[100] bg-slate-950/80 backdrop-blur-sm flex items-start sm:items-center justify-center p-3 sm:p-6 overflow-y-auto"
    >
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden my-auto">
        <div className="bg-slate-900 text-white px-5 sm:px-7 py-5 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-medium text-amber-300">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Step 2 of 2 · Complete Your Chef Registration</span>
          </div>
          <h2 id="complete-chef-profile-title" className="font-editorial text-2xl sm:text-3xl font-semibold">
            Welcome to Chefsbook — tell fellow chefs who you are
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            You signed in with Google as{' '}
            <span className="font-semibold text-white break-all">{chef.email}</span>. Fill out
            your full chef profile below to unlock the feed, recipes, jobs, and chef chat.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="p-5 sm:p-7 space-y-4">
          <div className="flex items-center gap-2.5 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>
              Google email verified (<strong className="break-all">{chef.email}</strong>). Complete
              every required field below to enter smoothly.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Full Name *</span>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Your Full Name"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#E86F24]"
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
                  className="w-full pl-8 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#E86F24]"
                />
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Where You Work *</span>
              <input
                type="text"
                required
                value={workplace}
                onChange={(e) => setWorkplace(e.target.value)}
                placeholder="Restaurant, Hotel, Bakery, or Kitchen"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#E86F24]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Role / Culinary Title *</span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Sous Chef, Head Chef, Pastry Chef"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#E86F24]"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">City *</span>
              <input
                type="text"
                required
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="e.g. Dubai"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#E86F24]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Country *</span>
              <input
                type="text"
                required
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="e.g. United Arab Emirates"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#E86F24]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Years Experience *</span>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={2}
                placeholder="0"
                value={expYearsInput}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
                  setExpYearsInput(digits);
                }}
                onBlur={() => {
                  const cleaned = expYearsInput.trim();
                  if (!cleaned) {
                    setExpYearsInput('0');
                    return;
                  }
                  const parsed = Math.min(60, Math.max(0, Number(cleaned) || 0));
                  setExpYearsInput(String(parsed));
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-[#E86F24]"
              />
            </label>
          </div>

          <SpecialtyTabPicker selected={selectedCuisines} onChange={setSelectedCuisines} />

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">
              A quick note about your kitchen journey (optional)
            </span>
            <textarea
              rows={2}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="What kind of kitchen are you running right now, or what dish are you proudest of?"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#E86F24]"
            />
          </label>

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
                    ? 'Chef photo ready (Upload different photo)'
                    : 'Upload Chef Portrait Photo'}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    void handlePhotoUpload(file);
                  }}
                  className="hidden"
                />
              </label>

              {avatarData && (
                <img
                  src={avatarData}
                  alt="Chef portrait preview"
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-full object-cover object-top border border-slate-300"
                />
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 font-medium">
              {errorMsg}
            </div>
          )}

          <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer self-start sm:self-auto"
            >
              <LogOut className="w-3.5 h-3.5" />
              Wrong Google account? Sign out
            </button>

            <button
              type="submit"
              disabled={submitting || photoProcessing}
              className="min-h-[44px] px-6 py-2.5 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Saving Your Chef Profile...' : 'Complete Registration & Enter Chefsbook'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
