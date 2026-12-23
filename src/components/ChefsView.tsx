import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Award,
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Globe,
  GraduationCap,
  Grid3X3,
  Heart,
  ImagePlus,
  MessageCircle,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  UserCheck,
  UserPlus,
  Video,
  X,
} from 'lucide-react';
import { Chef, CommunityPost } from '../types';
import { compressPortraitForCloud } from '../utils/imageUpload';
import { isChefOnlineOnWebsite } from '../utils/presence';
import {
  computeChefProfileCompleteness,
  PROFILE_MINIMUM_COMPLETION_PCT,
} from '../utils/profileCompleteness';
import { ResilientImage } from './ResilientImage';
import { SmartVideo } from './SmartVideo';
import { ChefProfileCard } from './ChefProfileCard';
import { EditChefProfileModal } from './EditChefProfileModal';
import { CHEF_CUISINE_OPTIONS, SpecialtyTabPicker } from './SpecialtyTabPicker';

function getEmbedVideoUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1).split('/')[0];
      return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (parsed.pathname.startsWith('/shorts/')) {
        const id = parsed.pathname.split('/')[2];
        return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
      }
      if (parsed.pathname.startsWith('/embed/')) {
        return parsed.href;
      }
      const v = parsed.searchParams.get('v');
      return v ? `https://www.youtube-nocookie.com/embed/${v}` : null;
    }
    if (host === 'vimeo.com') {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      return id ? `https://player.vimeo.com/video/${id}` : null;
    }
  } catch {
    return null;
  }
  return null;
}

function formatDurationLabel(seconds?: number): string {
  if (!seconds || seconds <= 0) return 'Under 2 min';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')} · Under 2 min`;
}

function buildHandle(chef: Chef): string {
  if (chef.email && chef.email.includes('@')) {
    return chef.email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9._]/g, '');
  }
  return chef.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 24) || 'chef';
}

interface ChefsViewProps {
  currentChef: Chef;
  authToken: string;
  chefs: Chef[];
  followingIds: string[];
  totalChefsCount: number;
  chefsPage: number;
  chefsHasMore: boolean;
  chefsLoading: boolean;
  chefSearch: string;
  chefCuisineTab: string;
  onChefQueryChange: (next: { page?: number; q?: string; cuisine?: string }) => void;
  posts: CommunityPost[];
  selectedChef: Chef | null;
  onSelectChef: (chef: Chef | null) => void;
  onToggleFollowChef: (chef: Chef) => void;
  onOpenPrivateChat: (chef: Chef) => void;
  isCloudSyncConnected?: boolean;
  cloudSyncWarning?: string;
  onConnectGoogleCloudSync?: () => Promise<{ ok: boolean; error?: string }>;
  onProfileUpdated: (payload: {
    token: string;
    chef: Chef;
    chefs: Chef[];
    totalChefsCapacity?: number;
    uploadedAvatarDataUrl?: string;
  }) => Promise<void> | void;
  showRegisterModal: boolean;
  onSetShowRegisterModal: (open: boolean) => void;
  onRegisterChef: (payload: {
    fullName: string;
    phone: string;
    email: string;
    workplace: string;
    title: string;
    city: string;
    country: string;
    experienceYears: number;
    cuisines: string[];
    bio: string;
    avatar: string;
  }) => Promise<{ chef?: Chef; error?: string }>;
}

const DIRECTORY_CUISINE_TABS = [
  'All Cuisines',
  'Sustainability',
  'International',
  'Continental',
  ...CHEF_CUISINE_OPTIONS.filter(
    (c) => c !== 'Sustainability' && c !== 'International' && c !== 'Continental'
  ),
  'Other',
];

export const ChefsView: React.FC<ChefsViewProps> = ({
  currentChef,
  authToken,
  chefs,
  followingIds,
  totalChefsCount,
  chefsPage,
  chefsHasMore,
  chefsLoading,
  chefSearch,
  chefCuisineTab,
  onChefQueryChange,
  posts,
  selectedChef,
  onSelectChef,
  onToggleFollowChef,
  onOpenPrivateChat,
  isCloudSyncConnected = true,
  cloudSyncWarning = '',
  onConnectGoogleCloudSync,
  onProfileUpdated,
  showRegisterModal,
  onSetShowRegisterModal,
  onRegisterChef,
}) => {
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [photoProcessing, setPhotoProcessing] = useState(false);
  const [showEditProfileModal, setShowEditProfileModal] = useState(false);
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);
  const [cloudSyncFeedback, setCloudSyncFeedback] = useState('');
  const [profileTab, setProfileTab] = useState<'posts' | 'reel' | 'credentials'>('posts');
  const [postMediaFilter, setPostMediaFilter] = useState<'all' | 'media' | 'videos'>('all');
  const [visibleProfilePosts, setVisibleProfilePosts] = useState(24);
  const [profileLightboxId, setProfileLightboxId] = useState<string | null>(null);
  const [playingPostVideoIds, setPlayingPostVideoIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setVisibleProfilePosts(24);
    setPostMediaFilter('all');
    setProfileLightboxId(null);
    setPlayingPostVideoIds({});
  }, [selectedChef?.id]);

  // Chef Registration Form State
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [workplace, setWorkplace] = useState('');
  const [title, setTitle] = useState('Executive Chef');
  const [city, setCity] = useState('Dubai');
  const [country, setCountry] = useState('United Arab Emirates');
  const [expYearsInput, setExpYearsInput] = useState('0');
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>([
    'International',
    'Sustainability',
  ]);
  const [bio, setBio] = useState('');
  const [avatarData, setAvatarData] = useState('');

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    setPhotoProcessing(true);
    setFormError('');
    try {
      const compressed = await compressPortraitForCloud(file);
      setAvatarData(compressed);
    } catch {
      setFormError('Could not process selected photo. Please try a JPG, PNG, or WebP image.');
    } finally {
      setPhotoProcessing(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !phone.trim() || !email.trim() || !workplace.trim()) {
      setFormError('Please fill in Full Name, Phone Number, Email, and Current Workplace.');
      return;
    }
    if (selectedCuisines.length === 0) {
      setFormError('Please select at least one cuisine or add one under Other.');
      return;
    }
    if (!avatarData) {
      setFormError('Chef portrait photo is mandatory. Please upload a photo.');
      return;
    }

    setSubmitting(true);
    setFormError('');
    const result = await onRegisterChef({
      fullName: name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      workplace: workplace.trim(),
      title: title.trim() || 'Culinary Professional',
      city: city.trim() || 'International',
      country: country.trim() || 'Global',
      experienceYears:
        expYearsInput.trim() === ''
          ? 0
          : Math.min(60, Math.max(0, Math.round(Number(expYearsInput.trim()) || 0))),
      cuisines: selectedCuisines,
      bio: bio.trim(),
      avatar: avatarData,
    });
    setSubmitting(false);

    if (result.error || !result.chef) {
      setFormError(result.error || 'Could not save chef profile.');
      return;
    }

    setName('');
    setPhone('');
    setEmail('');
    setWorkplace('');
    setBio('');
    setExpYearsInput('0');
    setAvatarData('');
    onSetShowRegisterModal(false);
    onSelectChef(result.chef);
  };

  if (selectedChef) {
    const isOwnProfile =
      selectedChef.id === currentChef.id ||
      (Boolean(currentChef.email) &&
        Boolean(selectedChef.email) &&
        selectedChef.email.toLowerCase() === currentChef.email.toLowerCase());
    const pickLiveAvatar = (primary?: string, secondary?: string) => {
      const isBad = (s?: string) => !s || s.startsWith('/api/chefs/avatar/');
      if (!isBad(primary) && primary!.startsWith('data:image/')) return primary!;
      if (!isBad(secondary) && secondary!.startsWith('data:image/')) return secondary!;
      if (!isBad(primary)) return primary!;
      if (!isBad(secondary)) return secondary!;
      return '';
    };
    const displayedChef = isOwnProfile
      ? {
          ...selectedChef,
          ...currentChef,
          avatar: pickLiveAvatar(currentChef.avatar, selectedChef.avatar),
        }
      : selectedChef;
    const isFollowingThisChef = followingIds.includes(displayedChef.id);
    const chefPosts = posts.filter(
      (p) =>
        p.authorId === displayedChef.id ||
        (!p.isExtracted &&
          p.authorName.trim().toLowerCase() === displayedChef.name.trim().toLowerCase())
    );
    const embedUrl = displayedChef.introVideoUrl
      ? getEmbedVideoUrl(displayedChef.introVideoUrl)
      : null;
    const certifications = displayedChef.certifications || [];
    const learning = displayedChef.learning || [];
    const skills = displayedChef.skills || [];
    const awards = displayedChef.awards || [];
    const hasVisibilityExtras =
      certifications.length > 0 ||
      learning.length > 0 ||
      skills.length > 0 ||
      awards.length > 0 ||
      Boolean(displayedChef.introVideoUrl);

    const followersDisplay =
      displayedChef.followersCount ?? (isFollowingThisChef ? 1 : 0);
    const followingDisplay = isOwnProfile
      ? Math.max(displayedChef.followingCount ?? 0, followingIds.length)
      : (displayedChef.followingCount ?? 0);
    const handle = buildHandle(displayedChef);

    const chefMediaPosts = chefPosts.filter(
      (p) => Boolean(p.image) || Boolean(p.video) || p.category === 'Photo' || p.category === 'Cooking Video'
    );
    const chefVideoPosts = chefPosts.filter(
      (p) => Boolean(p.video) || p.category === 'Cooking Video'
    );
    const filteredProfilePosts =
      postMediaFilter === 'videos'
        ? chefVideoPosts
        : postMediaFilter === 'media'
        ? chefMediaPosts
        : chefPosts;
    const shownProfilePosts = filteredProfilePosts.slice(0, visibleProfilePosts);
    const activeLightboxIndex = profileLightboxId
      ? filteredProfilePosts.findIndex((p) => p.id === profileLightboxId)
      : -1;
    const profileLightboxPost =
      activeLightboxIndex >= 0 ? filteredProfilePosts[activeLightboxIndex] : null;
    const profileCompleteness = computeChefProfileCompleteness(displayedChef);

    const highlights = [
      {
        id: 'posts' as const,
        label: `Photos & Videos (${chefMediaPosts.length})`,
        image: chefPosts.find((p) => p.image)?.image || displayedChef.avatar,
        active: profileTab === 'posts',
      },
      {
        id: 'reel' as const,
        label: displayedChef.introVideoUrl ? 'Kitchen Reel' : 'Add Reel',
        icon: Clapperboard,
        active: profileTab === 'reel',
      },
      {
        id: 'credentials' as const,
        label: `Certificates (${certifications.length})`,
        icon: Award,
        active: profileTab === 'credentials',
      },
      {
        id: 'credentials' as const,
        label: `Learning (${learning.length})`,
        icon: GraduationCap,
        active: false,
      },
      {
        id: 'credentials' as const,
        label: `Awards (${skills.length + awards.length})`,
        icon: Sparkles,
        active: false,
      },
    ];

    return (
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-7 sm:py-10 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onSelectChef(null)}
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to All Chefs
          </button>

          {isOwnProfile && (
            <button
              type="button"
              onClick={() => setShowEditProfileModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer shadow-xs"
            >
              <Pencil className="w-3.5 h-3.5" />
              Edit Profile &amp; Media
            </button>
          )}
        </div>

        {/* Instagram-Style Profile Header Card */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start gap-5 sm:gap-9">
            {/* Left Circular Avatar */}
            <div className="relative self-start shrink-0">
              <div className="w-24 h-24 sm:w-36 sm:h-36 rounded-full p-1 bg-white ring-2 ring-slate-200 overflow-hidden">
                <ResilientImage
                  src={displayedChef.avatar}
                  alt={displayedChef.name}
                  className="w-full h-full rounded-full object-cover object-top"
                />
              </div>
              {isOwnProfile && (
                <button
                  type="button"
                  onClick={() => setShowEditProfileModal(true)}
                  aria-label="Change profile photo"
                  className="absolute bottom-1 right-1 w-9 h-9 rounded-full bg-slate-900 hover:bg-slate-800 text-white border-2 border-white flex items-center justify-center shadow-md cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Right Identity, Stats, Bio & Link */}
            <div className="flex-1 min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight truncate">
                  {handle}
                </h1>
                {displayedChef.verified && (
                  <CheckCircle2
                    className="w-4 h-4 text-[#0095F6] shrink-0"
                    aria-label="Verified chef account"
                  />
                )}
                {isChefOnlineOnWebsite(displayedChef) && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                    Online now
                  </span>
                )}
                {displayedChef.availability && (
                  <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                    {displayedChef.availability}
                  </span>
                )}
                <span className="text-[11px] font-semibold text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md tabular-nums">
                  {profileCompleteness.percentage}% Profile Complete
                </span>
              </div>

              <div className="space-y-0.5">
                <p className="text-sm sm:text-base font-semibold text-slate-900">
                  {displayedChef.name}
                </p>
                <p className="text-xs sm:text-sm text-slate-600">
                  {displayedChef.title} ·{' '}
                  <span className="text-[#C85814] font-medium">
                    {displayedChef.currentWorkplace}
                  </span>{' '}
                  · {displayedChef.city}, {displayedChef.country} ({displayedChef.experienceYears} yrs
                  exp)
                </p>
              </div>

              {/* Instagram Inline Stats Row: X posts  Y followers  Z following */}
              <div className="flex flex-wrap items-center gap-5 pt-0.5 text-sm text-slate-900 tabular-nums">
                <span>
                  <strong className="font-semibold">{chefPosts.length}</strong>{' '}
                  <span className="text-slate-600">posts</span>
                </span>
                <span>
                  <strong className="font-semibold">
                    {followersDisplay.toLocaleString()}
                  </strong>{' '}
                  <span className="text-slate-600">followers</span>
                </span>
                <span>
                  <strong className="font-semibold">
                    {followingDisplay.toLocaleString()}
                  </strong>{' '}
                  <span className="text-slate-600">following</span>
                </span>
              </div>

              {displayedChef.headline && (
                <p className="text-xs sm:text-sm font-medium text-slate-800">
                  {displayedChef.headline}
                </p>
              )}

              {displayedChef.bio && (
                <p className="text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                  {displayedChef.bio}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                <span>{displayedChef.cuisines.join(' · ')}</span>
                <span>Languages: {displayedChef.languages.join(', ')}</span>
              </div>

              {displayedChef.websiteUrl && (
                <a
                  href={displayedChef.websiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#00376B] hover:underline break-all"
                >
                  <Globe className="w-3.5 h-3.5 shrink-0" />
                  <span>{displayedChef.websiteUrl.replace(/^https?:\/\//, '')}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              )}
            </div>
          </div>

          {isOwnProfile &&
            (() => {
              const completeness = computeChefProfileCompleteness(displayedChef);
              if (completeness.percentage >= 100) return null;
              const isBelowMin = completeness.percentage < PROFILE_MINIMUM_COMPLETION_PCT;
              return (
                <div
                  className={`rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    isBelowMin
                      ? 'bg-amber-50 border-amber-300'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                      <span className={isBelowMin ? 'text-amber-950' : 'text-slate-900'}>
                        Profile Strength: {completeness.percentage}%{' '}
                        {isBelowMin ? `(Minimum ${PROFILE_MINIMUM_COMPLETION_PCT}% required for full visibility)` : 'complete'}
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-white border border-slate-200 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isBelowMin ? 'bg-[#E86F24]' : 'bg-emerald-600'
                        }`}
                        style={{ width: `${completeness.percentage}%` }}
                      />
                    </div>
                    {completeness.missingItems.length > 0 && (
                      <p className="text-[11px] text-slate-600">
                        Next to boost visibility: {completeness.missingItems.slice(0, 3).join(' · ')}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowEditProfileModal(true)}
                    className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Update &amp; Boost Profile
                  </button>
                </div>
              );
            })()}

          {isOwnProfile && (!isCloudSyncConnected || Boolean(cloudSyncWarning) || Boolean(cloudSyncFeedback)) && (
            <div
              className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                cloudSyncFeedback && isCloudSyncConnected && !cloudSyncWarning
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-amber-50 border-amber-200 text-amber-950'
              }`}
            >
              <div className="text-xs space-y-0.5 flex-1 min-w-0">
                <p className="font-semibold">
                  {cloudSyncFeedback ||
                    cloudSyncWarning ||
                    'Sync your profile photo, bio, credentials & posts across phone and desktop'}
                </p>
                {!isCloudSyncConnected && !cloudSyncWarning && !cloudSyncFeedback && (
                  <p className="text-[11px] text-amber-900/90">
                    You signed in via Email OTP — connect Google once so your changes are stored permanently in Cloud Firestore across browsers and server restarts.
                  </p>
                )}
              </div>
              {onConnectGoogleCloudSync && (!isCloudSyncConnected || Boolean(cloudSyncWarning)) && (
                <button
                  type="button"
                  disabled={cloudSyncBusy}
                  onClick={async () => {
                    setCloudSyncBusy(true);
                    setCloudSyncFeedback('');
                    const res = await onConnectGoogleCloudSync();
                    setCloudSyncBusy(false);
                    if (res.ok) {
                      setCloudSyncFeedback('Cloud Firestore sync connected! Profile photo, details, and posts are backed up.');
                    } else if (res.error) {
                      setCloudSyncFeedback(res.error);
                    }
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg shrink-0 cursor-pointer disabled:opacity-60"
                >
                  {cloudSyncBusy ? 'Syncing...' : 'Connect Google Cloud Sync'}
                </button>
              )}
            </div>
          )}

          {/* Instagram Side-by-Side Primary Action Buttons */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            {isOwnProfile ? (
              <>
                <button
                  type="button"
                  onClick={() => setShowEditProfileModal(true)}
                  className="min-h-[42px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold bg-[#0095F6] hover:bg-[#1877F2] text-white inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <Pencil className="w-4 h-4" />
                  Edit Profile
                </button>
                <button
                  type="button"
                  onClick={() => setShowEditProfileModal(true)}
                  className="min-h-[42px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-900 inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <Sparkles className="w-4 h-4 text-[#E86F24]" />
                  Boost Visibility
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onToggleFollowChef(displayedChef)}
                  className={`min-h-[42px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors ${
                    isFollowingThisChef
                      ? 'bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-200'
                      : 'bg-[#0095F6] hover:bg-[#1877F2] text-white'
                  }`}
                >
                  {isFollowingThisChef ? (
                    <>
                      <UserCheck className="w-4 h-4" />
                      Following
                    </>
                  ) : (
                    <>
                      <UserPlus className="w-4 h-4" />
                      Follow
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onOpenPrivateChat(displayedChef)}
                  className="min-h-[42px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-900 inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <MessageCircle className="w-4 h-4 text-emerald-700" />
                  Message
                </button>
              </>
            )}
          </div>

          {/* Instagram Circular Culinary Highlights Strip */}
          <div className="flex items-start gap-5 sm:gap-7 overflow-x-auto pt-2 pb-1">
            {highlights.map((hl) => {
              const Icon = hl.icon;
              return (
                <button
                  key={hl.label}
                  type="button"
                  onClick={() => setProfileTab(hl.id)}
                  className="flex flex-col items-center gap-1.5 shrink-0 cursor-pointer group"
                >
                  <span
                    className={`w-16 h-16 sm:w-[74px] sm:h-[74px] rounded-full p-0.5 flex items-center justify-center border transition-colors ${
                      hl.active
                        ? 'border-[#E86F24] ring-2 ring-[#E86F24]/25'
                        : 'border-slate-300 group-hover:border-slate-500'
                    }`}
                  >
                    {hl.image ? (
                      <ResilientImage
                        src={hl.image}
                        alt={hl.label}
                        className="w-full h-full rounded-full object-cover object-top"
                      />
                    ) : Icon ? (
                      <span className="w-full h-full rounded-full bg-slate-50 flex items-center justify-center text-slate-700">
                        <Icon className="w-6 h-6" />
                      </span>
                    ) : null}
                  </span>
                  <span className="text-[11px] font-medium text-slate-700 whitespace-nowrap">
                    {hl.label}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Instagram Profile Tab Switcher */}
          <div className="grid grid-cols-3 border-t border-slate-200 -mx-5 sm:-mx-8 -mb-5 sm:-mb-8">
            <button
              type="button"
              onClick={() => setProfileTab('posts')}
              className={`py-3 flex items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wider border-t-2 cursor-pointer transition-colors ${
                profileTab === 'posts'
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Grid3X3 className="w-4 h-4" />
              <span className="hidden sm:inline">Posts</span>
            </button>
            <button
              type="button"
              onClick={() => setProfileTab('reel')}
              className={`py-3 flex items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wider border-t-2 cursor-pointer transition-colors ${
                profileTab === 'reel'
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Video className="w-4 h-4" />
              <span className="hidden sm:inline">Kitchen Reel</span>
            </button>
            <button
              type="button"
              onClick={() => setProfileTab('credentials')}
              className={`py-3 flex items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wider border-t-2 cursor-pointer transition-colors ${
                profileTab === 'credentials'
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Award className="w-4 h-4" />
              <span className="hidden sm:inline">Credentials</span>
            </button>
          </div>
        </section>

        {/* Own-profile prompt when visibility sections are empty */}
        {isOwnProfile && !hasVisibilityExtras && (
          <div className="bg-orange-50/60 border border-orange-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-[#E86F24]" />
                Boost Your Chefsbook Profile Visibility
              </p>
              <p className="text-xs text-slate-600">
                Add your culinary certificates, degrees or learning, kitchen skills, and a short
                intro video (under 2 minutes) to stand out to head chefs and hospitality teams.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowEditProfileModal(true)}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg whitespace-nowrap cursor-pointer shrink-0"
            >
              Add Certificates, Learning &amp; Video
            </button>
          </div>
        )}

        {/* TAB 1: Photos, Videos & Culinary Posts Grid */}
        {profileTab === 'posts' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-editorial text-2xl text-slate-900">
                Photos, Videos &amp; Culinary Posts ({filteredProfilePosts.length})
              </h2>
              {chefMediaPosts.length > 0 && (
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setPostMediaFilter('all');
                      setVisibleProfilePosts(24);
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                      postMediaFilter === 'all'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    All ({chefPosts.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPostMediaFilter('media');
                      setVisibleProfilePosts(24);
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                      postMediaFilter === 'media'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Photos &amp; Videos ({chefMediaPosts.length})
                  </button>
                  {chefVideoPosts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPostMediaFilter('videos');
                        setVisibleProfilePosts(24);
                      }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                        postMediaFilter === 'videos'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600'
                      }`}
                    >
                      Videos ({chefVideoPosts.length})
                    </button>
                  )}
                </div>
              )}
            </div>
            {filteredProfilePosts.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
                <p className="text-sm text-slate-500">No posts shared by this chef yet.</p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {shownProfilePosts.map((post) => {
                    const isPlayingVideo = Boolean(post.video && (playingPostVideoIds[post.id] || !post.image));
                    return (
                    <article
                      key={post.id}
                      className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
                    >
                      {isPlayingVideo && post.video ? (
                        <div className="aspect-[4/3] bg-black border-b border-slate-200 overflow-hidden">
                          <SmartVideo
                            src={post.video}
                            poster={post.image}
                            controls
                            autoPlay={Boolean(playingPostVideoIds[post.id])}
                            playsInline
                            className="w-full h-full object-contain bg-black"
                          />
                        </div>
                      ) : post.image ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (post.video) {
                              setPlayingPostVideoIds((prev) => ({ ...prev, [post.id]: true }));
                            } else {
                              setProfileLightboxId(post.id);
                            }
                          }}
                          aria-label={post.video ? `Play video ${post.title}` : `Inspect ${post.title}`}
                          className="relative aspect-[4/3] bg-slate-100 border-b border-slate-200 overflow-hidden block w-full text-left cursor-pointer group"
                        >
                          <ResilientImage
                            src={post.image}
                            alt={post.title}
                            className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                          />
                          {post.video && (
                            <span className="absolute inset-0 bg-black/25 group-hover:bg-black/35 flex items-center justify-center transition-colors">
                              <span className="w-12 h-12 rounded-full bg-[#E86F24] text-white flex items-center justify-center shadow-lg">
                                <Play className="w-5 h-5 fill-white ml-0.5" />
                              </span>
                            </span>
                          )}
                        </button>
                      ) : null}
                      <div className="p-4 space-y-2 flex-1 flex flex-col justify-between">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs text-slate-500">
                            <span className="font-semibold text-[#C85814]">{post.category}</span>
                            <span>{post.timestamp}</span>
                          </div>
                          <h3
                            onClick={() => (post.image || post.video) && setProfileLightboxId(post.id)}
                            className={`font-editorial text-base font-semibold text-slate-900 line-clamp-2 ${
                              post.image || post.video ? 'cursor-pointer hover:text-[#C85814]' : ''
                            }`}
                          >
                            {post.title}
                          </h3>
                          <p className="text-xs text-slate-600 line-clamp-2">{post.body}</p>
                        </div>
                        <div className="pt-2 flex items-center justify-between gap-3 text-xs text-slate-500 tabular-nums border-t border-slate-100">
                          <div className="flex items-center gap-3">
                            <span className="inline-flex items-center gap-1">
                              <Heart className="w-3.5 h-3.5 text-[#E86F24]" />
                              {post.likes}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MessageCircle className="w-3.5 h-3.5" />
                              {post.comments.length}
                            </span>
                          </div>
                          {post.externalUrl && (
                            <a
                              href={post.externalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-[#C85814] hover:underline"
                            >
                              Source
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </article>
                    );
                  })}
                </div>

                {visibleProfilePosts < filteredProfilePosts.length && (
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setVisibleProfilePosts((prev) => prev + 24)}
                      className="px-5 py-2.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                    >
                      Load More Photos (Showing {shownProfilePosts.length} of{' '}
                      {filteredProfilePosts.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleProfilePosts(filteredProfilePosts.length)}
                      className="px-4 py-2.5 text-xs font-semibold text-[#C85814] bg-orange-50 hover:bg-orange-100 border border-orange-200 rounded-lg cursor-pointer"
                    >
                      Show All ({filteredProfilePosts.length})
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {/* TAB 2: Under-2-Minute Chef Intro Video Section */}
        {profileTab === 'reel' && (
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            {displayedChef.introVideoUrl ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <h2 className="font-editorial text-2xl text-slate-900 flex items-center gap-2">
                      <Video className="w-5 h-5 text-[#E86F24]" />
                      {displayedChef.introVideoTitle || 'Chef Kitchen Reel & Introduction'}
                    </h2>
                    <p className="text-xs text-slate-500">
                      Short-form culinary showcase (
                      {formatDurationLabel(displayedChef.introVideoDurationSec)})
                    </p>
                  </div>
                  {isOwnProfile && (
                    <button
                      type="button"
                      onClick={() => setShowEditProfileModal(true)}
                      className="text-xs font-semibold text-[#C85814] hover:underline cursor-pointer"
                    >
                      Replace Video
                    </button>
                  )}
                </div>

                {embedUrl ? (
                  <div className="aspect-video w-full rounded-lg overflow-hidden bg-black border border-slate-200">
                    <iframe
                      src={embedUrl}
                      title={displayedChef.introVideoTitle || `${displayedChef.name} Chef Video`}
                      className="w-full h-full"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  </div>
                ) : (
                  <div className="rounded-lg overflow-hidden bg-black border border-slate-200">
                    <SmartVideo
                      src={displayedChef.introVideoUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="w-full max-h-[460px] mx-auto"
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="py-8 text-center space-y-3">
                <Play className="w-10 h-10 text-slate-300 mx-auto" />
                <p className="text-sm text-slate-600">
                  No kitchen intro video uploaded yet (clips under 2 minutes supported).
                </p>
                {isOwnProfile && (
                  <button
                    type="button"
                    onClick={() => setShowEditProfileModal(true)}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
                  >
                    Upload Kitchen Video (&lt; 2 min)
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* TAB 3: Certificates, Learning, Skills & Awards Grid */}
        {profileTab === 'credentials' && (
          <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {certifications.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="font-editorial text-xl font-semibold text-slate-900 flex items-center gap-2">
                  <Award className="w-4 h-4 text-[#E86F24]" />
                  Certificates &amp; Accreditations
                </h2>
                <ul className="space-y-2">
                  {certifications.map((cert, idx) => (
                    <li
                      key={`${cert}-${idx}`}
                      className="text-sm text-slate-700 pl-3 border-l-2 border-[#E86F24]"
                    >
                      {cert}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {learning.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="font-editorial text-xl font-semibold text-slate-900 flex items-center gap-2">
                  <GraduationCap className="w-4 h-4 text-[#E86F24]" />
                  Culinary Learning &amp; Education
                </h2>
                <ul className="space-y-2">
                  {learning.map((item, idx) => (
                    <li
                      key={`${item}-${idx}`}
                      className="text-sm text-slate-700 pl-3 border-l-2 border-slate-300"
                    >
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {skills.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="font-editorial text-xl font-semibold text-slate-900 flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-[#E86F24]" />
                  Kitchen Skills &amp; Techniques
                </h2>
                <div className="flex flex-wrap gap-2">
                  {skills.map((skill, idx) => (
                    <span
                      key={`${skill}-${idx}`}
                      className="px-2.5 py-1 text-xs font-medium bg-slate-100 text-slate-800 rounded-md"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {awards.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h2 className="font-editorial text-xl font-semibold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#E86F24]" />
                  Awards &amp; Recognition
                </h2>
                <ul className="space-y-2">
                  {awards.map((award, idx) => (
                    <li
                      key={`${award}-${idx}`}
                      className="text-sm text-slate-700 pl-3 border-l-2 border-amber-400"
                    >
                      {award}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {certifications.length === 0 &&
              learning.length === 0 &&
              skills.length === 0 &&
              awards.length === 0 && (
                <div className="md:col-span-2 bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                  <p className="text-sm text-slate-600">
                    No certificates, learning history, or awards added yet.
                  </p>
                  {isOwnProfile && (
                    <button
                      type="button"
                      onClick={() => setShowEditProfileModal(true)}
                      className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
                    >
                      Add Certificates &amp; Learning
                    </button>
                  )}
                </div>
              )}
          </section>
        )}

        {profileLightboxPost && (profileLightboxPost.image || profileLightboxPost.video) && (
          <div
            className="fixed inset-0 z-50 bg-slate-950/90 p-4 sm:p-6 flex items-center justify-center"
            onClick={() => setProfileLightboxId(null)}
          >
            <div
              className="relative max-w-4xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl border border-slate-200 max-h-[92vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-editorial text-base sm:text-lg font-semibold text-slate-900 truncate">
                    {profileLightboxPost.title}
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    {displayedChef.name} · {profileLightboxPost.timestamp}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {filteredProfilePosts.length > 1 && (
                    <>
                      <button
                        type="button"
                        aria-label="Previous photo"
                        onClick={() => {
                          const prevIdx =
                            (activeLightboxIndex - 1 + filteredProfilePosts.length) %
                            filteredProfilePosts.length;
                          setProfileLightboxId(filteredProfilePosts[prevIdx].id);
                        }}
                        className="w-9 h-9 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Next photo"
                        onClick={() => {
                          const nextIdx =
                            (activeLightboxIndex + 1) % filteredProfilePosts.length;
                          setProfileLightboxId(filteredProfilePosts[nextIdx].id);
                        }}
                        className="w-9 h-9 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setProfileLightboxId(null)}
                    aria-label="Close photo preview"
                    className="w-9 h-9 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="bg-slate-950 flex-1 overflow-auto flex items-center justify-center p-2 sm:p-4">
                {profileLightboxPost.video ? (
                  <SmartVideo
                    src={profileLightboxPost.video}
                    poster={profileLightboxPost.image}
                    controls
                    autoPlay
                    playsInline
                    className="max-h-[70vh] w-full max-w-2xl rounded-lg bg-black"
                  />
                ) : (
                  <ResilientImage
                    src={profileLightboxPost.image!}
                    alt={profileLightboxPost.title}
                    className="max-h-[70vh] w-auto object-contain rounded-lg"
                  />
                )}
              </div>
              <div className="px-4 py-3 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs sm:text-sm text-slate-700">{profileLightboxPost.body}</p>
                {profileLightboxPost.externalUrl && (
                  <a
                    href={profileLightboxPost.externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-semibold text-[#C85814] hover:underline inline-flex items-center gap-1 shrink-0"
                  >
                    View Original
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          </div>
        )}

        {showEditProfileModal && isOwnProfile && (
          <EditChefProfileModal
            chef={displayedChef}
            authToken={authToken}
            isCloudSyncConnected={isCloudSyncConnected}
            onConnectGoogleCloudSync={onConnectGoogleCloudSync}
            onClose={() => setShowEditProfileModal(false)}
            onSaved={async (payload) => {
              await Promise.resolve(onProfileUpdated(payload));
              setShowEditProfileModal(false);
            }}
          />
        )}
      </main>
    );
  }

  const filteredChefs = chefs;

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">Verified Chef Directory</p>
          <h1 className="font-editorial text-4xl text-slate-900 mt-1 tabular-nums">
            Verified Chefs ({totalChefsCount.toLocaleString()})
          </h1>
          <p className="text-sm text-slate-600 mt-1.5">
            Real registered culinary professionals on Chefsbook. Follow fellow chefs or start a
            direct private conversation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onSetShowRegisterModal(true)}
            className="px-4 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Join / Register Chef Profile
          </button>
        </div>
      </div>

      <div className="space-y-4">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={chefSearch}
            onChange={(e) => onChefQueryChange({ q: e.target.value, page: 1 })}
            placeholder="Search chef name, city, country, workplace, or cuisine..."
            className="w-full pl-10 pr-4 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {DIRECTORY_CUISINE_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => onChefQueryChange({ cuisine: tab, page: 1 })}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                chefCuisineTab === tab
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {filteredChefs.length === 0 && !chefsLoading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          No chefs matched &quot;{chefCuisineTab}&quot;. Select All Cuisines or clear search.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredChefs.map((chef) => {
              const isSelf =
                chef.id === currentChef.id ||
                (Boolean(currentChef.email) &&
                  Boolean(chef.email) &&
                  chef.email.toLowerCase() === currentChef.email.toLowerCase());
              return (
                <ChefProfileCard
                  key={chef.id}
                  chef={chef}
                  isOwnProfile={isSelf}
                  isFollowing={followingIds.includes(chef.id)}
                  onToggleFollow={onToggleFollowChef}
                  onViewProfile={(c) => {
                    setProfileTab('posts');
                    onSelectChef(c);
                  }}
                  onPrivateChat={onOpenPrivateChat}
                />
              );
            })}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-xs text-slate-600 tabular-nums">
              Page {chefsPage.toLocaleString()} · Showing {filteredChefs.length} of{' '}
              {totalChefsCount.toLocaleString()} registered chefs
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={chefsPage <= 1 || chefsLoading}
                onClick={() => onChefQueryChange({ page: Math.max(1, chefsPage - 1) })}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!chefsHasMore || chefsLoading}
                onClick={() => onChefQueryChange({ page: chefsPage + 1 })}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
              >
                {chefsLoading ? 'Loading...' : 'Next Page'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Register Chef Profile Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleRegisterSubmit}
            className="w-full max-w-xl bg-white rounded-xl border border-slate-200 p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-editorial text-2xl text-slate-900">Register Chef Profile</h2>
              <button
                type="button"
                onClick={() => onSetShowRegisterModal(false)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Full Name *</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Your Full Name"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Phone Number *</span>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+971 50 123 4567"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                <span className="text-xs font-medium text-slate-700">Where You Work *</span>
                <input
                  type="text"
                  required
                  value={workplace}
                  onChange={(e) => setWorkplace(e.target.value)}
                  placeholder="Hotel, Restaurant, or Kitchen"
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

            <SpecialtyTabPicker
              selected={selectedCuisines}
              onChange={setSelectedCuisines}
            />

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Bio</span>
              <textarea
                rows={2}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Share your culinary background and craft..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            {formError && (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                {formError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-3">
                <label
                  className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold border rounded-lg cursor-pointer ${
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
                      ? 'Chef photo ready *'
                      : 'Upload Mandatory Chef Photo *'}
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
                    className="w-10 h-10 rounded-full object-cover object-top border border-slate-300"
                  />
                )}
              </div>

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => onSetShowRegisterModal(false)}
                  className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || photoProcessing}
                  className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'Saving...' : 'Create Chef Profile'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
