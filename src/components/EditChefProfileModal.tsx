import React, { useState } from 'react';
import {
  Award,
  BookOpen,
  Camera,
  CheckCircle2,
  FileVideo,
  Globe,
  GraduationCap,
  Link2,
  Plus,
  Sparkles,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { Chef } from '../types';
import { getFirebaseIdTokenSilently } from '../firebase';
import { compressPortraitForCloud } from '../utils/imageUpload';
import { ResilientImage } from './ResilientImage';
import { SpecialtyTabPicker } from './SpecialtyTabPicker';

interface EditChefProfileModalProps {
  chef: Chef;
  authToken: string;
  isSecondLoginPrompt?: boolean;
  isCloudSyncConnected?: boolean;
  onConnectGoogleCloudSync?: () => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
  onSaved: (payload: {
    token: string;
    chef: Chef;
    chefs: Chef[];
    totalChefsCapacity?: number;
    uploadedAvatarDataUrl?: string;
  }) => Promise<void> | void;
}

const AVAILABILITY_OPTIONS = [
  '',
  'Open to Executive Roles',
  'Available for Consulting & Pop-ups',
  'Hiring Culinary Talent',
  'Open to Collaborations & Media',
  'Private Events & Tasting Menus',
];

function formatSecondsMmSs(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function readVideoDurationFromFile(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const videoEl = document.createElement('video');
    videoEl.preload = 'metadata';

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      videoEl.removeAttribute('src');
      videoEl.load();
    };

    videoEl.onloadedmetadata = () => {
      const dur = videoEl.duration;
      cleanup();
      if (!Number.isFinite(dur) || dur <= 0) {
        reject(new Error('Could not read video duration. Please pick a standard MP4 or WebM clip.'));
        return;
      }
      resolve(dur);
    };

    videoEl.onerror = () => {
      cleanup();
      reject(new Error('This video format is not supported by your browser. Please use MP4 or WebM.'));
    };

    videoEl.src = objectUrl;
  });
}

export const EditChefProfileModal: React.FC<EditChefProfileModalProps> = ({
  chef,
  authToken,
  isSecondLoginPrompt = false,
  isCloudSyncConnected = true,
  onConnectGoogleCloudSync,
  onClose,
  onSaved,
}) => {
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);
  const [cloudSyncMsg, setCloudSyncMsg] = useState('');
  const [name, setName] = useState(chef.name || '');
  const [title, setTitle] = useState(chef.title || '');
  const [headline, setHeadline] = useState(chef.headline || '');
  const [workplace, setWorkplace] = useState(chef.currentWorkplace || '');
  const [city, setCity] = useState(chef.city || '');
  const [country, setCountry] = useState(chef.country || '');
  const [experienceYearsInput, setExperienceYearsInput] = useState<string>(
    typeof chef.experienceYears === 'number' &&
      Number.isFinite(chef.experienceYears) &&
      chef.experienceYears >= 0
      ? String(Math.min(60, Math.round(chef.experienceYears)))
      : '0'
  );
  const [phone, setPhone] = useState(chef.phone || '');
  const [availability, setAvailability] = useState(chef.availability || '');
  const [websiteUrl, setWebsiteUrl] = useState(chef.websiteUrl || '');
  const [bio, setBio] = useState(chef.bio || '');
  const [avatar, setAvatar] = useState(chef.avatar || '');
  const [uploadedAvatarDataUrl, setUploadedAvatarDataUrl] = useState<string | undefined>(undefined);
  const [cuisines, setCuisines] = useState<string[]>(
    Array.isArray(chef.cuisines) && chef.cuisines.length > 0 ? chef.cuisines : ['International']
  );
  const [languagesText, setLanguagesText] = useState(
    Array.isArray(chef.languages) && chef.languages.length > 0
      ? chef.languages.join(', ')
      : 'English'
  );

  // Certificates
  const [certifications, setCertifications] = useState<string[]>(
    Array.isArray(chef.certifications) ? chef.certifications : []
  );
  const [certName, setCertName] = useState('');
  const [certIssuer, setCertIssuer] = useState('');
  const [certYear, setCertYear] = useState('');

  // Culinary Learning & Education
  const [learning, setLearning] = useState<string[]>(
    Array.isArray(chef.learning) ? chef.learning : []
  );
  const [learnProgram, setLearnProgram] = useState('');
  const [learnSchool, setLearnSchool] = useState('');
  const [learnYear, setLearnYear] = useState('');

  // Skills & Awards
  const [skills, setSkills] = useState<string[]>(Array.isArray(chef.skills) ? chef.skills : []);
  const [skillInput, setSkillInput] = useState('');
  const [awards, setAwards] = useState<string[]>(Array.isArray(chef.awards) ? chef.awards : []);
  const [awardInput, setAwardInput] = useState('');

  // Under 2-Minute Video
  const [introVideoUrl, setIntroVideoUrl] = useState(chef.introVideoUrl || '');
  const [introVideoDurationSec, setIntroVideoDurationSec] = useState<number>(
    chef.introVideoDurationSec || 60
  );
  const [introVideoTitle, setIntroVideoTitle] = useState(chef.introVideoTitle || '');
  const [videoMode, setVideoMode] = useState<'upload' | 'link'>(
    chef.introVideoUrl && chef.introVideoUrl.startsWith('https://') ? 'link' : 'upload'
  );
  const [videoLinkInput, setVideoLinkInput] = useState(
    chef.introVideoUrl && chef.introVideoUrl.startsWith('https://') ? chef.introVideoUrl : ''
  );
  const [videoMinutes, setVideoMinutes] = useState(
    Math.floor((chef.introVideoDurationSec || 60) / 60)
  );
  const [videoSeconds, setVideoSeconds] = useState((chef.introVideoDurationSec || 60) % 60);

  const [photoLoading, setPhotoLoading] = useState(false);
  const [videoUploading, setVideoUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    setPhotoLoading(true);
    setError('');
    try {
      const compressed = await compressPortraitForCloud(file);
      setAvatar(compressed);
      setUploadedAvatarDataUrl(compressed);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not process selected photo. Please use a JPG, PNG, or WebP image.'
      );
    } finally {
      setPhotoLoading(false);
    }
  };

  const handleVideoFileSelect = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    if (file.size > 35 * 1024 * 1024) {
      setError('Video file must be 35 MB or smaller.');
      return;
    }
    setVideoUploading(true);
    try {
      const measuredDuration = await readVideoDurationFromFile(file);
      if (measuredDuration > 120) {
        setError(
          `Your video is ${formatSecondsMmSs(measuredDuration)}. Chef profile videos must be under 2 minutes (2:00 max).`
        );
        setVideoUploading(false);
        return;
      }

      const roundedDuration = Math.max(1, Math.min(120, Math.round(measuredDuration)));
      const res = await fetch('/api/chefs/me/video', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'video/mp4',
          'X-Video-Duration': String(roundedDuration),
          Authorization: `Bearer ${authToken}`,
        },
        body: file,
      });
      const raw = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        setError(`Video upload failed (HTTP ${res.status}).`);
        return;
      }
      if (!res.ok || typeof data.videoUrl !== 'string') {
        setError(
          typeof data.error === 'string'
            ? data.error
            : 'Video upload failed. Please ensure it is MP4/WebM and under 2 minutes.'
        );
        return;
      }
      setIntroVideoUrl(data.videoUrl);
      setIntroVideoDurationSec(Number(data.durationSec) || roundedDuration);
      setVideoLinkInput('');
      if (!introVideoTitle.trim()) {
        setIntroVideoTitle(file.name.replace(/\.[^/.]+$/, '').slice(0, 100) || 'Chef Intro Reel');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read or upload this video.');
    } finally {
      setVideoUploading(false);
    }
  };

  const handleApplyVideoLink = () => {
    setError('');
    const trimmed = videoLinkInput.trim();
    if (!trimmed) {
      setError('Paste a valid HTTPS video link (YouTube, Vimeo, or direct MP4).');
      return;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') {
        setError('Video URL must start with https://');
        return;
      }
    } catch {
      setError('Please enter a valid HTTPS video URL.');
      return;
    }
    const totalSec = Math.max(0, videoMinutes * 60 + videoSeconds);
    if (totalSec <= 0 || totalSec > 120) {
      setError('Video duration must be between 0:01 and 2:00 (under 2 minutes only).');
      return;
    }
    setIntroVideoUrl(trimmed);
    setIntroVideoDurationSec(totalSec);
  };

  const handleAddCertificate = () => {
    const cleanTitle = certName.trim();
    if (!cleanTitle) return;
    const issuerPart = certIssuer.trim() ? ` — ${certIssuer.trim()}` : '';
    const yearPart = certYear.trim() ? ` (${certYear.trim()})` : '';
    const entry = `${cleanTitle}${issuerPart}${yearPart}`.slice(0, 160);
    if (!certifications.includes(entry) && certifications.length < 12) {
      setCertifications((prev) => [...prev, entry]);
    }
    setCertName('');
    setCertIssuer('');
    setCertYear('');
  };

  const handleAddLearning = () => {
    const cleanProg = learnProgram.trim();
    if (!cleanProg) return;
    const schoolPart = learnSchool.trim() ? ` — ${learnSchool.trim()}` : '';
    const yearPart = learnYear.trim() ? ` (${learnYear.trim()})` : '';
    const entry = `${cleanProg}${schoolPart}${yearPart}`.slice(0, 160);
    if (!learning.includes(entry) && learning.length < 12) {
      setLearning((prev) => [...prev, entry]);
    }
    setLearnProgram('');
    setLearnSchool('');
    setLearnYear('');
  };

  const handleAddSkill = () => {
    const clean = skillInput.trim().slice(0, 60);
    if (!clean) return;
    if (!skills.some((s) => s.toLowerCase() === clean.toLowerCase()) && skills.length < 16) {
      setSkills((prev) => [...prev, clean]);
    }
    setSkillInput('');
  };

  const handleAddAward = () => {
    const clean = awardInput.trim().slice(0, 140);
    if (!clean) return;
    if (!awards.some((a) => a.toLowerCase() === clean.toLowerCase()) && awards.length < 10) {
      setAwards((prev) => [...prev, clean]);
    }
    setAwardInput('');
  };

  // Visibility Score Calculation
  const visibilityChecks = [
    Boolean(avatar && !avatar.includes('wikimedia')),
    bio.trim().length >= 40,
    headline.trim().length >= 8,
    certifications.length > 0,
    learning.length > 0,
    skills.length > 0,
    Boolean(introVideoUrl),
  ];
  const visibilityPercent = Math.round(
    (visibilityChecks.filter(Boolean).length / visibilityChecks.length) * 100
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (name.trim().length < 2) {
      setError('Please enter your name (at least 2 letters).');
      return;
    }
    if (introVideoUrl && (introVideoDurationSec <= 0 || introVideoDurationSec > 120)) {
      setError('Chef intro video must be strictly under 2 minutes (max 120 seconds).');
      return;
    }

    const parsedLanguages = languagesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);

    setSaving(true);
    try {
      const fbToken = await getFirebaseIdTokenSilently();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      };
      if (fbToken) {
        headers['X-Firebase-Id-Token'] = fbToken;
      }
      const res = await fetch('/api/chefs/me/profile', {
        method: 'PATCH',
        signal: AbortSignal.timeout(12_000),
        headers,
        body: JSON.stringify({
          name: name.trim(),
          title: title.trim(),
          headline: headline.trim(),
          workplace: workplace.trim(),
          city: city.trim(),
          country: country.trim(),
          experienceYears: (() => {
            const cleaned = experienceYearsInput.trim();
            if (!cleaned) return 0;
            const parsed = Math.round(Number(cleaned));
            return Number.isFinite(parsed) ? Math.min(60, Math.max(0, parsed)) : 0;
          })(),
          phone: phone.trim(),
          availability: availability.trim(),
          websiteUrl: websiteUrl.trim(),
          bio: bio.trim(),
          avatar,
          cuisines,
          languages: parsedLanguages.length > 0 ? parsedLanguages : ['English'],
          certifications,
          learning,
          skills,
          awards,
          introVideoUrl: introVideoUrl.trim(),
          introVideoDurationSec: introVideoUrl.trim() ? introVideoDurationSec : 0,
          introVideoTitle: introVideoTitle.trim(),
          rememberMe: true,
        }),
      });
      const raw = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        setError(`Server error (HTTP ${res.status}). Please try again.`);
        return;
      }
      if (!res.ok || !data.chef || !data.token) {
        setError(typeof data.error === 'string' ? data.error : 'Could not update chef profile.');
        return;
      }
      await Promise.resolve(
        onSaved({
          token: data.token as string,
          chef: data.chef as Chef,
          chefs: Array.isArray(data.chefs) ? (data.chefs as Chef[]) : [],
          totalChefsCapacity:
            typeof data.totalChefsCapacity === 'number' ? data.totalChefsCapacity : undefined,
          uploadedAvatarDataUrl:
            uploadedAvatarDataUrl || (avatar.startsWith('data:image/') ? avatar : undefined),
        })
      );
    } catch {
      setError('Network error while saving profile changes.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-3 sm:p-5 overflow-y-auto">
      <div className="w-full max-w-3xl bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 bg-white shrink-0">
          <div>
            <h2 className="font-editorial text-2xl font-semibold text-slate-900">
              {isSecondLoginPrompt
                ? 'Boost Your Chef Profile for More Visibility'
                : 'Edit Chef Profile & Boost Visibility'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isSecondLoginPrompt
                ? 'Welcome back! Everything below is optional — add any details you like to get discovered by more chefs and hospitality recruiters, or skip for now.'
                : 'Want more visibility on Chefsbook? Add your photo, bio, workplace, certificates, culinary learning, and an under-2-minute kitchen video anytime.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
            aria-label="Close Edit Profile Modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <form id="edit-chef-profile-form" onSubmit={handleSubmit} className="overflow-y-auto p-6 space-y-7 flex-1">
          {!isCloudSyncConnected && onConnectGoogleCloudSync && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-amber-950 space-y-0.5">
                <p className="font-semibold">
                  Cross-Device Cloud Backup is not connected yet
                </p>
                <p className="text-amber-900/90">
                  Signed in via Email OTP — connect Google ({chef.email || 'your account'}) once so your portrait, bio, credentials, and posts sync permanently across mobile &amp; desktop.
                </p>
                {cloudSyncMsg && (
                  <p className="text-[11px] font-medium text-amber-950 pt-0.5">{cloudSyncMsg}</p>
                )}
              </div>
              <button
                type="button"
                disabled={cloudSyncBusy}
                onClick={async () => {
                  setCloudSyncBusy(true);
                  setCloudSyncMsg('');
                  const result = await onConnectGoogleCloudSync();
                  setCloudSyncBusy(false);
                  if (result.ok) {
                    setCloudSyncMsg('Google Cloud Sync connected. Your profile will save to Cloud Firestore.');
                  } else if (result.error) {
                    setCloudSyncMsg(result.error);
                  }
                }}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg shrink-0 cursor-pointer disabled:opacity-60"
              >
                {cloudSyncBusy ? 'Connecting...' : 'Connect Google Cloud Sync'}
              </button>
            </div>
          )}

          {/* Visibility Boost Callout & Optional Add-On Checklist */}
          <div className="p-4 rounded-xl bg-orange-50/70 border border-orange-200 space-y-3">
            <div className="flex items-center justify-between gap-3 text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5 text-slate-900">
                <Sparkles className="w-4 h-4 text-[#E86F24]" />
                Boost Your Profile &amp; Get More Visibility (Optional)
              </span>
              <span className="font-mono text-[#C85814] tabular-nums">{visibilityPercent}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-orange-100 overflow-hidden">
              <div
                className="h-full bg-[#E86F24] transition-all duration-300"
                style={{ width: `${Math.max(12, visibilityPercent)}%` }}
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-slate-700">
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${visibilityChecks[0] ? 'text-emerald-600' : 'text-slate-300'}`} />
                Profile Photo
              </span>
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${visibilityChecks[1] ? 'text-emerald-600' : 'text-slate-300'}`} />
                Bio &amp; Story
              </span>
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${visibilityChecks[3] ? 'text-emerald-600' : 'text-slate-300'}`} />
                Certificates
              </span>
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${visibilityChecks[6] ? 'text-emerald-600' : 'text-slate-300'}`} />
                &lt;2 Min Video
              </span>
            </div>
            <p className="text-[11px] text-slate-600">
              Add any of these optional details below to boost your profile ranking in chef search,
              recommendations, and hiring discovery.
            </p>
          </div>

          {/* 1. Profile Picture */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Profile Picture</h3>
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 rounded-xl border border-slate-200 bg-white">
              <div className="w-24 h-24 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shrink-0">
                <ResilientImage
                  src={avatar}
                  alt={name || chef.name}
                  className="w-full h-full object-cover object-top"
                />
              </div>
              <div className="space-y-2 flex-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer">
                    <Camera className="w-4 h-4" />
                    <span>{photoLoading ? 'Preparing photo...' : 'Upload New Photo'}</span>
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
                  {uploadedAvatarDataUrl && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Photo ready — click Save Profile Changes
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">
                  Upload a crisp headshot or kitchen portrait (JPG, PNG, or WebP). Stored permanently
                  in your chef profile.
                </p>
              </div>
            </div>
          </section>

          {/* 2. Role, Workplace & Visibility Headline */}
          <section className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Identity, Role &amp; Reach</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Full Name *</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Culinary Title / Role *</span>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Executive Sous Chef"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">
                Visibility Headline (shown right below your name)
              </span>
              <input
                type="text"
                maxLength={140}
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder="e.g. Fine-Dining Seafood & Live-Fire Specialist · Pre-Opening Menu Consultant"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Current Workplace / Hotel *</span>
                <input
                  type="text"
                  required
                  value={workplace}
                  onChange={(e) => setWorkplace(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Phone Number (private)</span>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+971 50 123 4567"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                <span className="text-xs font-medium text-slate-700">Country *</span>
                <input
                  type="text"
                  required
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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
                  value={experienceYearsInput}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
                    setExperienceYearsInput(digits);
                  }}
                  onBlur={() => {
                    const cleaned = experienceYearsInput.trim();
                    if (!cleaned) {
                      setExperienceYearsInput('0');
                      return;
                    }
                    const parsed = Math.min(60, Math.max(0, Number(cleaned) || 0));
                    setExperienceYearsInput(String(parsed));
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Availability Badge</span>
                <select
                  value={availability}
                  onChange={(e) => setAvailability(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Not specified</option>
                  {AVAILABILITY_OPTIONS.filter(Boolean).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  Spoken Languages (comma-separated)
                </span>
                <input
                  type="text"
                  value={languagesText}
                  onChange={(e) => setLanguagesText(e.target.value)}
                  placeholder="English, Hindi, Arabic, French"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-slate-500" />
                Website / Instagram / Culinary Portfolio Link
              </span>
              <input
                type="url"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="https://instagram.com/yourhandle or https://yourwebsite.com"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <SpecialtyTabPicker selected={cuisines} onChange={setCuisines} />
          </section>

          {/* 3. Culinary Description / Bio */}
          <section className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-sm font-semibold text-slate-900">
                Culinary Description / Bio
              </label>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                {bio.length} / 1200
              </span>
            </div>
            <textarea
              rows={4}
              maxLength={1200}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Describe your kitchen leadership, culinary philosophy, signature tasting menus, pre-opening track record, and specialties..."
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg leading-relaxed"
            />
          </section>

          {/* 4. Intro Video Under 2 Minutes ONLY */}
          <section className="space-y-3 p-4 rounded-xl border border-slate-200 bg-slate-50/70">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Video className="w-4 h-4 text-[#E86F24]" />
                  Chef Intro &amp; Kitchen Video (Under 2 Minutes Only)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Showcase plating, pass leadership, or introduce yourself. Strict limit: 2:00 (120
                  seconds) maximum.
                </p>
              </div>
              {introVideoUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setIntroVideoUrl('');
                    setIntroVideoDurationSec(0);
                    setIntroVideoTitle('');
                    setVideoLinkInput('');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg cursor-pointer self-start"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove Video
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setVideoMode('upload')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border cursor-pointer ${
                  videoMode === 'upload'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                Upload Video File
              </button>
              <button
                type="button"
                onClick={() => setVideoMode('link')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border cursor-pointer ${
                  videoMode === 'link'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                Paste Video Link
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Video Caption / Title</span>
              <input
                type="text"
                maxLength={140}
                value={introVideoTitle}
                onChange={(e) => setIntroVideoTitle(e.target.value)}
                placeholder="e.g. Evening Service Plating & Kitchen Reel"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              />
            </label>

            {videoMode === 'upload' ? (
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer">
                  <FileVideo className="w-4 h-4" />
                  <span>
                    {videoUploading
                      ? 'Checking duration & uploading...'
                      : 'Select Video (MP4 / WebM · Max 2:00)'}
                  </span>
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime,video/*"
                    disabled={videoUploading}
                    onChange={(e) => handleVideoFileSelect(e.target.files?.[0])}
                    className="hidden"
                  />
                </label>
                <span className="text-[11px] text-slate-500">
                  Max 2:00 duration · Max 35 MB
                </span>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="url"
                    value={videoLinkInput}
                    onChange={(e) => setVideoLinkInput(e.target.value)}
                    placeholder="https://youtube.com/shorts/... or https://.../clip.mp4"
                    className="sm:col-span-7 px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  />
                  <div className="sm:col-span-3 flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={2}
                      value={videoMinutes}
                      onChange={(e) => setVideoMinutes(Math.min(2, Math.max(0, Number(e.target.value) || 0)))}
                      aria-label="Video minutes"
                      className="w-14 px-2 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono text-center"
                    />
                    <span className="text-xs text-slate-500">m</span>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      value={videoSeconds}
                      onChange={(e) => setVideoSeconds(Math.min(59, Math.max(0, Number(e.target.value) || 0)))}
                      aria-label="Video seconds"
                      className="w-14 px-2 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono text-center"
                    />
                    <span className="text-xs text-slate-500">s</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleApplyVideoLink}
                    className="sm:col-span-2 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer inline-flex items-center justify-center gap-1"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    Attach
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  Confirm video length above (must be 2m 00s or under).
                </p>
              </div>
            )}

            {introVideoUrl && (
              <div className="p-3 rounded-lg bg-white border border-emerald-200 space-y-2">
                <div className="flex items-center justify-between text-xs text-emerald-800 font-medium">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    Video attached ({formatSecondsMmSs(introVideoDurationSec)} / 2:00 max)
                  </span>
                </div>
                {(introVideoUrl.startsWith('/api/chefs/video/') ||
                  /\.(mp4|webm|mov)(\?|$)/i.test(introVideoUrl)) && (
                  <video
                    src={introVideoUrl}
                    controls
                    playsInline
                    preload="metadata"
                    className="w-full max-h-56 rounded-lg bg-black"
                  />
                )}
              </div>
            )}
          </section>

          {/* 5. Certificates & Accreditations */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Award className="w-4 h-4 text-[#E86F24]" />
              Certificates &amp; Culinary Accreditations ({certifications.length}/12)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                value={certName}
                onChange={(e) => setCertName(e.target.value)}
                placeholder="Certificate name (e.g. Level 4 Food Safety & HACCP)"
                className="sm:col-span-6 px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <input
                type="text"
                value={certIssuer}
                onChange={(e) => setCertIssuer(e.target.value)}
                placeholder="Issuer (e.g. Highfield)"
                className="sm:col-span-3 px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <input
                type="text"
                value={certYear}
                onChange={(e) => setCertYear(e.target.value)}
                placeholder="Year"
                className="sm:col-span-1 px-2.5 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                onClick={handleAddCertificate}
                className="sm:col-span-2 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            {certifications.length > 0 && (
              <ul className="space-y-1.5">
                {certifications.map((item, idx) => (
                  <li
                    key={`${item}-${idx}`}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <span className="text-slate-800 font-medium">{item}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setCertifications((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-slate-400 hover:text-rose-700 cursor-pointer"
                      aria-label={`Remove certificate ${item}`}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 6. Culinary Learning & Education */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <GraduationCap className="w-4 h-4 text-[#E86F24]" />
              Culinary Learning, Degrees &amp; Stages ({learning.length}/12)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                value={learnProgram}
                onChange={(e) => setLearnProgram(e.target.value)}
                placeholder="Course, Diploma, or Stage (e.g. Diploma in Culinary Arts)"
                className="sm:col-span-6 px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <input
                type="text"
                value={learnSchool}
                onChange={(e) => setLearnSchool(e.target.value)}
                placeholder="School / Chef Mentor"
                className="sm:col-span-3 px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <input
                type="text"
                value={learnYear}
                onChange={(e) => setLearnYear(e.target.value)}
                placeholder="Year"
                className="sm:col-span-1 px-2.5 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                onClick={handleAddLearning}
                className="sm:col-span-2 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            {learning.length > 0 && (
              <ul className="space-y-1.5">
                {learning.map((item, idx) => (
                  <li
                    key={`${item}-${idx}`}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <span className="text-slate-800 font-medium">{item}</span>
                    <button
                      type="button"
                      onClick={() => setLearning((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-slate-400 hover:text-rose-700 cursor-pointer"
                      aria-label={`Remove learning ${item}`}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 7. Kitchen Skills & Culinary Awards */}
          <section className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div className="space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <BookOpen className="w-4 h-4 text-[#E86F24]" />
                Kitchen Skills ({skills.length}/16)
              </h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={skillInput}
                  onChange={(e) => setSkillInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddSkill();
                    }
                  }}
                  placeholder="e.g. Dry-Aging, Menu Costing"
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
                <button
                  type="button"
                  onClick={handleAddSkill}
                  className="px-3 py-2 text-xs font-semibold text-slate-900 border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Add
                </button>
              </div>
              {skills.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {skills.map((skill, idx) => (
                    <span
                      key={`${skill}-${idx}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-slate-100 text-slate-800 rounded-md"
                    >
                      {skill}
                      <button
                        type="button"
                        onClick={() => setSkills((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-700 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Award className="w-4 h-4 text-[#E86F24]" />
                Awards &amp; Recognition ({awards.length}/10)
              </h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={awardInput}
                  onChange={(e) => setAwardInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddAward();
                    }
                  }}
                  placeholder="e.g. Salon Culinaire Gold 2024"
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
                <button
                  type="button"
                  onClick={handleAddAward}
                  className="px-3 py-2 text-xs font-semibold text-slate-900 border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Add
                </button>
              </div>
              {awards.length > 0 && (
                <ul className="space-y-1.5">
                  {awards.map((award, idx) => (
                    <li
                      key={`${award}-${idx}`}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs bg-amber-50/70 border border-amber-200 rounded-lg"
                    >
                      <span className="text-slate-800 font-medium">{award}</span>
                      <button
                        type="button"
                        onClick={() => setAwards((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-700 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
              {error}
            </div>
          )}
        </form>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            {isSecondLoginPrompt ? 'Skip for Now' : 'Cancel'}
          </button>
          <button
            type="submit"
            form="edit-chef-profile-form"
            disabled={saving || photoLoading || videoUploading}
            className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
          >
            {saving
              ? 'Saving Changes...'
              : isSecondLoginPrompt
              ? 'Boost & Save Profile'
              : 'Save Profile Changes'}
          </button>
        </div>
      </div>
    </div>
  );
};
