import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Award,
  Ban,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Flame,
  Heart,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  MapPin,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  Chef,
  ChefAccountStatus,
  ChefStory,
  CommunityGroup,
  CommunityPost,
  CulinaryJob,
} from '../types';
import { formatStoryTimeRemaining } from '../utils/presence';
import {
  computeChefProfileCompleteness,
  PROFILE_MINIMUM_COMPLETION_PCT,
} from '../utils/profileCompleteness';
import {
  fetchAllChefsForAdminFromFirestore,
  fetchDeletedChefsFromFirestore,
  getFirebaseIdTokenSilently,
} from '../firebase';
import { ResilientImage } from './ResilientImage';

const SOLE_ADMIN_EMAIL = 'supritamone@gmail.com';
const AUTHORIZED_ADMIN_EMAILS = new Set(['supritamone@gmail.com']);

interface AdminActivityMember {
  id: string;
  name: string;
  email: string;
  phone: string;
  title: string;
  currentWorkplace: string;
  city: string;
  country: string;
  isOnline: boolean;
  lastActiveAtMs?: number;
  registeredAt?: string;
  lastLoginAt?: string;
  loginCount: number;
  accountStatus: ChefAccountStatus;
  moderationReason?: string;
  profilePct: number;
  verified: boolean;
  followersCount: number;
  followingCount: number;
  postsCount: number;
  commentsWrittenCount: number;
  storiesCount: number;
}

interface AdminOutreachLog {
  id: string;
  recipientId: string;
  recipientName: string;
  senderEmail: string;
  text: string;
  createdAt: string;
  kind: 'login-reminder' | 'admin-campaign' | 'admin-dm';
}

interface AdminActivityPayload {
  adminEmail: string;
  minThresholdPct: number;
  summary: {
    totalChefs: number;
    onlineNowCount: number;
    belowMinCount: number;
    restrictedCount: number;
    hiddenCount: number;
    blockedCount: number;
    totalUserPosts: number;
    totalActiveStories: number;
  };
  members: AdminActivityMember[];
  outreachLogs: AdminOutreachLog[];
  recentPublicPosts: Array<{
    id: string;
    title: string;
    authorId: string;
    authorName: string;
    category: string;
    timestamp: string;
    likes: number;
    shares: number;
    views: number;
    commentsCount: number;
  }>;
  recentStories: Array<{
    id: string;
    title: string;
    chefId: string;
    chefName: string;
    timeAgo: string;
    likes: number;
    views: number;
    commentsCount: number;
  }>;
}

interface AdminRegistryViewProps {
  adminToken: string | null;
  adminEmail: string | null;
  chefs: Chef[];
  totalChefsCount: number;
  registeredChefsCount: number;
  emailVerifiedCount: number;
  adminPage: number;
  adminHasMore: boolean;
  adminScope: 'registered' | 'all';
  adminSearch: string;
  onAdminQueryChange: (next: {
    page?: number;
    q?: string;
    scope?: 'registered' | 'all';
  }) => void;
  communities: CommunityGroup[];
  totalFeedPosts: number;
  jobs: CulinaryJob[];
  loading?: boolean;
  onAdminAuthenticated: (payload: { token: string; adminEmail: string }) => void;
  onAdminLogout: () => void;
  onRefreshDatabase: () => Promise<void> | void;
  onToggleChefVerified: (chefId: string) => void;
  onChefUpdated?: (chef: Chef) => void;
  onChefDeleted?: (
    chefId: string,
    meta?: {
      id: string;
      firebaseUid?: string;
      email?: string;
      deletedIds?: string[];
      registeredCount?: number;
      totalEmailVerified?: number;
    }
  ) => Promise<{ cloudSynced: boolean; pendingCount: number } | void> | void;
  onChefsBulkDeleted?: (
    chefIds: string[],
    targets?: Array<{ id: string; firebaseUid?: string; email?: string }>,
    counts?: { registeredCount?: number; totalEmailVerified?: number }
  ) => Promise<{ cloudSynced: boolean; pendingCount: number } | void> | void;
  onSelectChef: (chef: Chef) => void;
  onPostBoosted?: (post: CommunityPost) => void;
  onBulkBoosted?: () => void;
  onStoryBoosted?: (story: ChefStory) => void;
  onBulkStoriesBoosted?: () => void;
  onFollowersBoosted?: (chefs: Chef[]) => Promise<boolean> | boolean | void;
  pendingCloudDeletesCount?: number;
  isGoogleCloudAdmin?: boolean;
  onConnectGoogleCloudSync?: () => Promise<{ ok: boolean; syncedCount?: number; error?: string }>;
  onBackToApp?: () => void;
}

function formatIsoShort(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

function formatLastSeenLabel(lastActiveAtMs?: number): string {
  if (!lastActiveAtMs || !Number.isFinite(lastActiveAtMs)) return 'Offline';
  const diffMin = Math.max(0, Math.floor((Date.now() - lastActiveAtMs) / 60_000));
  if (diffMin < 1) return 'Active just now';
  if (diffMin < 60) return `Active ${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Active ${diffHr}h ago`;
  return `Active ${Math.floor(diffHr / 24)}d ago`;
}

async function parseJsonSafely(res: Response): Promise<Record<string, unknown>> {
  const raw = await res.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { error: `Server error (HTTP ${res.status}). Please try again.` };
  }
}

const QUICK_COMMENTS = [
  'Outstanding culinary execution and plating.',
  'Great kitchen leadership — inspiring chefs worldwide.',
  'True hospitality craft. Saved this to our brigade notes.',
];

export const AdminRegistryView: React.FC<AdminRegistryViewProps> = ({
  adminToken,
  adminEmail,
  chefs,
  totalChefsCount,
  registeredChefsCount,
  emailVerifiedCount,
  adminPage,
  adminHasMore,
  adminSearch,
  onAdminQueryChange,
  communities,
  totalFeedPosts,
  jobs,
  loading = false,
  onAdminAuthenticated,
  onAdminLogout,
  onRefreshDatabase,
  onToggleChefVerified,
  onChefUpdated,
  onChefDeleted,
  onChefsBulkDeleted,
  onSelectChef,
  onPostBoosted,
  onBulkBoosted,
  onStoryBoosted,
  onBulkStoriesBoosted,
  onFollowersBoosted,
  pendingCloudDeletesCount = 0,
  isGoogleCloudAdmin = false,
  onConnectGoogleCloudSync,
  onBackToApp,
}) => {
  // Active console tab: Posts/Reels Boost, Stories/Status Boost, Chefs Control, or Activity & Public Comms
  const [consoleTab, setConsoleTab] = useState<'boost' | 'stories' | 'chefs' | 'activity'>('boost');

  // Admin Login & Forgot/Reset Password with Email OTP state
  const [authView, setAuthView] = useState<'login' | 'forgot-email' | 'forgot-reset'>('login');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [resetEmail, setResetEmail] = useState('');
  const [resetOtp, setResetOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');

  // Boost & Algorithm state
  const [boostFilter, setBoostFilter] = useState<'all' | 'user' | 'feed' | 'reels'>('all');
  const [boostSearch, setBoostSearch] = useState('');
  const [boostPosts, setBoostPosts] = useState<CommunityPost[]>([]);
  const [boostLoading, setBoostLoading] = useState(false);
  const [boostingPostId, setBoostingPostId] = useState<string | null>(null);
  const [bulkBoosting, setBulkBoosting] = useState(false);
  const [bulkLikesAdd, setBulkLikesAdd] = useState(50);
  const [bulkSharesAdd, setBulkSharesAdd] = useState(15);
  const [bulkViewsAdd, setBulkViewsAdd] = useState(1000);
  const [bulkAlgoAdd, setBulkAlgoAdd] = useState(250);
  const [bulkFeatured, setBulkFeatured] = useState(true);
  const [boostNotice, setBoostNotice] = useState<string>('');
  const [commentAuthorByPost, setCommentAuthorByPost] = useState<Record<string, string>>({});
  const [commentTextByPost, setCommentTextByPost] = useState<Record<string, string>>({});
  const [postCustomAmountById, setPostCustomAmountById] = useState<Record<string, string>>({});
  const [boostingChefId, setBoostingChefId] = useState<string | null>(null);
  const [customFollowersById, setCustomFollowersById] = useState<Record<string, string>>({});
  const [moderatingChefId, setModeratingChefId] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [exportingEmails, setExportingEmails] = useState(false);
  const [emailSummaryStats, setEmailSummaryStats] = useState<{
    totalChefs: number;
    uniqueEmailsCount: number;
    registeredAccountEmailsCount: number;
    bioExtractedEmailsCount: number;
    withoutEmailCount: number;
  } | null>(null);
  const [notifyingIncomplete, setNotifyingIncomplete] = useState(false);
  const [incompleteOutreachMsg, setIncompleteOutreachMsg] = useState('');

  // Full User Data Edit, Multi-Select & Delete Modal state
  const [selectedChefIds, setSelectedChefIds] = useState<Set<string>>(() => new Set());
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false);
  const [bulkDeletingBusy, setBulkDeletingBusy] = useState(false);
  const [syncingGoogleCloud, setSyncingGoogleCloud] = useState(false);
  const [editingChef, setEditingChef] = useState<Chef | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editWorkplace, setEditWorkplace] = useState('');
  const [editCity, setEditCity] = useState('');
  const [editCountry, setEditCountry] = useState('');
  const [editExperienceYears, setEditExperienceYears] = useState(0);
  const [editBio, setEditBio] = useState('');
  const [editVerified, setEditVerified] = useState(false);
  const [editAccountStatus, setEditAccountStatus] = useState<ChefAccountStatus>('active');
  const [savingChefEdit, setSavingChefEdit] = useState(false);
  const [chefEditError, setChefEditError] = useState('');
  const [deletingChef, setDeletingChef] = useState<Chef | null>(null);
  const [deletingChefBusy, setDeletingChefBusy] = useState(false);
  const [deleteModalError, setDeleteModalError] = useState('');
  const [bulkDeleteModalError, setBulkDeleteModalError] = useState('');

  // Activity & Public Comms Tab state
  const [activitySearch, setActivitySearch] = useState('');
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityData, setActivityData] = useState<AdminActivityPayload | null>(null);

  // 24-Hour Stories / Status Boost state
  const [storySearch, setStorySearch] = useState('');
  const [boostStories, setBoostStories] = useState<ChefStory[]>([]);
  const [storiesLoading, setStoriesLoading] = useState(false);
  const [boostingStoryId, setBoostingStoryId] = useState<string | null>(null);
  const [bulkBoostingStories, setBulkBoostingStories] = useState(false);
  const [bulkStoryLikesAdd, setBulkStoryLikesAdd] = useState(50);
  const [bulkStoryViewsAdd, setBulkStoryViewsAdd] = useState(500);
  const [bulkStoryBoostAdd, setBulkStoryBoostAdd] = useState(200);
  const [bulkStoryFeatured, setBulkStoryFeatured] = useState(true);
  const [storyCustomLikesById, setStoryCustomLikesById] = useState<Record<string, string>>({});
  const [storyCommentAuthorById, setStoryCommentAuthorById] = useState<Record<string, string>>({});
  const [storyCommentTextById, setStoryCommentTextById] = useState<Record<string, string>>({});

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownSec]);

  const fetchBoostPosts = useCallback(async () => {
    if (!adminToken) return;
    setBoostLoading(true);
    try {
      const qs = new URLSearchParams({
        scope: boostFilter,
        filter: boostFilter,
        q: boostSearch.trim(),
      });
      const res = await fetch(`/api/admin/posts?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { posts?: CommunityPost[] };
        if (Array.isArray(data.posts)) {
          setBoostPosts(data.posts);
        }
      }
    } catch {
      // ignore network error
    } finally {
      setBoostLoading(false);
    }
  }, [adminToken, boostFilter, boostSearch]);

  const fetchBoostStories = useCallback(async () => {
    if (!adminToken) return;
    setStoriesLoading(true);
    try {
      const qs = new URLSearchParams({ q: storySearch.trim() });
      const res = await fetch(`/api/admin/stories?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as { stories?: ChefStory[] };
        if (Array.isArray(data.stories)) {
          setBoostStories(data.stories);
        }
      }
    } catch {
      // ignore network error
    } finally {
      setStoriesLoading(false);
    }
  }, [adminToken, storySearch]);

  const fetchAdminActivity = useCallback(async () => {
    if (!adminToken) return;
    setActivityLoading(true);
    try {
      const qs = new URLSearchParams({
        q: activitySearch.trim(),
        limit: '100',
      });
      const res = await fetch(`/api/admin/activity?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as AdminActivityPayload;
        setActivityData(data);
      }
    } catch {
      // ignore network error
    } finally {
      setActivityLoading(false);
    }
  }, [adminToken, activitySearch]);

  useEffect(() => {
    if (adminToken && consoleTab === 'boost') {
      void fetchBoostPosts();
    }
  }, [adminToken, consoleTab, fetchBoostPosts]);

  useEffect(() => {
    if (adminToken) {
      void fetchBoostStories();
    }
  }, [adminToken, fetchBoostStories]);

  useEffect(() => {
    if (adminToken && consoleTab === 'activity') {
      void fetchAdminActivity();
    }
  }, [adminToken, consoleTab, fetchAdminActivity]);

  const handleBoostSingleStory = async (
    storyId: string,
    payload: {
      addLikes?: number;
      setLikes?: number;
      addViews?: number;
      setViews?: number;
      boostScore?: number;
      addBoostScore?: number;
      isBoosted?: boolean;
      addComment?: { author: string; text: string };
    },
    successMsg: string
  ) => {
    if (!adminToken) return;
    setBoostingStoryId(storyId);
    setBoostNotice('');
    try {
      const res = await fetch(`/api/admin/stories/${encodeURIComponent(storyId)}/boost`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await parseJsonSafely(res);
      if (res.ok && data.story) {
        const updatedStory = data.story as ChefStory;
        setBoostStories((prev) => prev.map((s) => (s.id === updatedStory.id ? updatedStory : s)));
        onStoryBoosted?.(updatedStory);
        setBoostNotice(successMsg);
      } else {
        setBoostNotice(typeof data.error === 'string' ? data.error : 'Could not apply story boost.');
      }
    } catch {
      setBoostNotice('Network error while boosting story.');
    } finally {
      setBoostingStoryId(null);
    }
  };

  const handleBulkBoostAllStories = async () => {
    if (!adminToken) return;
    setBulkBoostingStories(true);
    setBoostNotice('');
    try {
      const res = await fetch('/api/admin/stories/boost-all', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          q: storySearch.trim(),
          addLikes: bulkStoryLikesAdd,
          addViews: bulkStoryViewsAdd,
          addBoostScore: bulkStoryBoostAdd,
          isBoosted: bulkStoryFeatured,
        }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok) {
        if (Array.isArray(data.stories)) {
          setBoostStories(data.stories as ChefStory[]);
        } else {
          await fetchBoostStories();
        }
        onBulkStoriesBoosted?.();
        setBoostNotice(
          `Boosted ${Number(data.updatedCount || boostStories.length).toLocaleString()} active 24h stories across Likes, Views, and Priority.`
        );
      } else {
        setBoostNotice(typeof data.error === 'string' ? data.error : 'Bulk story boost failed.');
      }
    } catch {
      setBoostNotice('Network error during bulk story boost.');
    } finally {
      setBulkBoostingStories(false);
    }
  };

  const handleBoostSinglePost = async (
    postId: string,
    payload: {
      addLikes?: number;
      setLikes?: number;
      addShares?: number;
      setShares?: number;
      addViews?: number;
      setViews?: number;
      boostScore?: number;
      addBoostScore?: number;
      isBoosted?: boolean;
      addComment?: { author: string; text: string };
    },
    successMsg: string
  ) => {
    if (!adminToken) return;
    setBoostingPostId(postId);
    setBoostNotice('');
    try {
      const res = await fetch(`/api/admin/posts/${encodeURIComponent(postId)}/boost`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await parseJsonSafely(res);
      if (res.ok && data.post) {
        const updatedPost = data.post as CommunityPost;
        setBoostPosts((prev) => prev.map((p) => (p.id === updatedPost.id ? updatedPost : p)));
        onPostBoosted?.(updatedPost);
        setBoostNotice(successMsg);
      } else {
        setBoostNotice(typeof data.error === 'string' ? data.error : 'Could not apply boost.');
      }
    } catch {
      setBoostNotice('Network error while boosting post.');
    } finally {
      setBoostingPostId(null);
    }
  };

  const handleBulkBoostAll = async () => {
    if (!adminToken) return;
    setBulkBoosting(true);
    setBoostNotice('');
    try {
      const res = await fetch('/api/admin/posts/boost-all', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          scope: boostFilter,
          filter: boostFilter,
          q: boostSearch.trim(),
          addLikes: bulkLikesAdd,
          addShares: bulkSharesAdd,
          addViews: bulkViewsAdd,
          addBoostScore: bulkAlgoAdd,
          isBoosted: bulkFeatured,
        }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok) {
        await fetchBoostPosts();
        onBulkBoosted?.();
        setBoostNotice(
          `Boosted ${Number(data.updatedCount || boostPosts.length).toLocaleString()} posts across Likes, Shares, Views, and Algorithm Rank.`
        );
      } else {
        setBoostNotice(typeof data.error === 'string' ? data.error : 'Bulk boost failed.');
      }
    } catch {
      setBoostNotice('Network error during bulk boost.');
    } finally {
      setBulkBoosting(false);
    }
  };

  const handleBoostChefFollowers = async (chefId: string, addFollowers: number) => {
    if (!adminToken) return;
    const safeAdd = Math.round(Number(addFollowers) || 0);
    if (safeAdd <= 0) {
      setBoostNotice('Please enter a follower count greater than 0.');
      return;
    }
    setBoostingChefId(chefId);
    setBoostNotice('');
    try {
      const fbToken = await getFirebaseIdTokenSilently();
      const boostHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      };
      if (fbToken) {
        boostHeaders['X-Firebase-Id-Token'] = fbToken;
      }
      const res = await fetch(`/api/admin/chefs/${encodeURIComponent(chefId)}/followers-boost`, {
        method: 'POST',
        headers: boostHeaders,
        cache: 'no-store',
        body: JSON.stringify({ addFollowers: safeAdd }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok) {
        const nextCount = typeof data.followersCount === 'number' ? data.followersCount : undefined;
        const targetFromState = chefs.find((c) => c.id === chefId);
        const updatedChefsList: Chef[] =
          Array.isArray(data.chefs) && data.chefs.length > 0
            ? (data.chefs as Chef[])
            : data.chef && typeof data.chef === 'object'
            ? [data.chef as Chef]
            : targetFromState && typeof nextCount === 'number'
            ? [{ ...targetFromState, followersCount: nextCount }]
            : [];
        let cloudSaved = Boolean(data.cloudSynced);
        if (updatedChefsList.length > 0 && onFollowersBoosted) {
          const clientSaved = Boolean(await Promise.resolve(onFollowersBoosted(updatedChefsList)));
          cloudSaved = cloudSaved || clientSaved;
        }
        await onRefreshDatabase();
        if (consoleTab === 'activity') void fetchAdminActivity();
        const cloudNote = cloudSaved
          ? ' Saved to Cloud Firestore.'
          : isGoogleCloudAdmin
          ? ' Saved to active server; Cloud Firestore sync could not verify.'
          : ' Sign in via Google Admin Cloud Sync to save permanently across devices & restarts.';
        setBoostNotice(
          typeof nextCount === 'number'
            ? `Added +${safeAdd.toLocaleString()} followers (now ${nextCount.toLocaleString()} total).${cloudNote}`
            : `Added +${safeAdd.toLocaleString()} followers to chef profile.${cloudNote}`
        );
      } else {
        setBoostNotice(typeof data.error === 'string' ? data.error : 'Could not add followers.');
      }
    } catch {
      setBoostNotice('Network error while adding followers.');
    } finally {
      setBoostingChefId(null);
    }
  };

  const handleModerateChefStatus = async (
    chef: Chef,
    accountStatus: ChefAccountStatus,
    reason?: string
  ) => {
    if (!adminToken) return;
    setModeratingChefId(chef.id);
    setBoostNotice('');
    try {
      const res = await fetch(`/api/admin/chefs/${encodeURIComponent(chef.id)}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ accountStatus, reason }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok && data.chef) {
        const updated = data.chef as Chef;
        onChefUpdated?.(updated);
        onRefreshDatabase();
        if (consoleTab === 'activity') void fetchAdminActivity();
        setBoostNotice(`${chef.name} status updated to ${accountStatus.toUpperCase()}.`);
      } else {
        setBoostNotice(typeof data.error === 'string' ? data.error : 'Could not update member status.');
      }
    } catch {
      setBoostNotice('Network error while updating member status.');
    } finally {
      setModeratingChefId(null);
    }
  };

  const openChefEditModal = (chef: Chef) => {
    setEditingChef(chef);
    setEditName(chef.name || '');
    setEditEmail(chef.email || '');
    setEditPhone(chef.phone || '');
    setEditTitle(chef.title || '');
    setEditWorkplace(chef.currentWorkplace || '');
    setEditCity(chef.city || '');
    setEditCountry(chef.country || '');
    setEditExperienceYears(chef.experienceYears ?? 0);
    setEditBio(chef.bio || '');
    setEditVerified(Boolean(chef.verified));
    setEditAccountStatus(chef.accountStatus || 'active');
    setChefEditError('');
  };

  const handleSaveChefEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !editingChef) return;
    setSavingChefEdit(true);
    setChefEditError('');
    try {
      const res = await fetch(`/api/admin/chefs/${encodeURIComponent(editingChef.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          name: editName.trim(),
          email: editEmail.trim(),
          phone: editPhone.trim(),
          title: editTitle.trim(),
          currentWorkplace: editWorkplace.trim(),
          city: editCity.trim(),
          country: editCountry.trim(),
          experienceYears: editExperienceYears,
          bio: editBio.trim(),
          verified: editVerified,
          accountStatus: editAccountStatus,
        }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok && data.chef) {
        const updated = data.chef as Chef;
        onChefUpdated?.(updated);
        onRefreshDatabase();
        if (consoleTab === 'activity') void fetchAdminActivity();
        setEditingChef(null);
        setBoostNotice(`Saved updated data for ${updated.name}.`);
      } else {
        setChefEditError(typeof data.error === 'string' ? data.error : 'Could not update user data.');
      }
    } catch {
      setChefEditError('Network error while saving user record.');
    } finally {
      setSavingChefEdit(false);
    }
  };

  const fetchEmailSummaryStats = useCallback(async () => {
    if (!adminToken) return;
    try {
      const res = await fetch('/api/admin/chefs/export?emailsOnly=1&format=json', {
        headers: { Authorization: `Bearer ${adminToken}` },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as {
          summary?: {
            totalChefs: number;
            uniqueEmailsCount: number;
            registeredAccountEmailsCount: number;
            bioExtractedEmailsCount: number;
            withoutEmailCount: number;
          };
        };
        if (data.summary) {
          setEmailSummaryStats(data.summary);
        }
      }
    } catch {
      // ignore transient summary fetch error
    }
  }, [adminToken]);

  useEffect(() => {
    if (!adminToken) return;
    void fetchEmailSummaryStats();
  }, [adminToken, registeredChefsCount, fetchEmailSummaryStats]);

  const handleConfirmDeleteChef = async () => {
    if (!adminToken || !deletingChef) return;
    const target = deletingChef;
    setDeletingChefBusy(true);
    setDeleteModalError('');
    setBoostNotice('');
    try {
      const res = await fetch(`/api/admin/chefs/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          email: target.email || undefined,
          firebaseUid: target.firebaseUid || undefined,
        }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok) {
        const deletedName = target.name;
        const deletedId =
          typeof data.deletedId === 'string' && data.deletedId.trim()
            ? data.deletedId.trim()
            : target.id;
        const serverTarget =
          data.deletedTarget && typeof data.deletedTarget === 'object'
            ? (data.deletedTarget as { id?: string; firebaseUid?: string; email?: string })
            : undefined;
        const serverDeletedIds = Array.isArray(data.deletedIds)
          ? (data.deletedIds as string[])
          : undefined;
        const deleteOutcome = await onChefDeleted?.(deletedId, {
          id: deletedId,
          firebaseUid: serverTarget?.firebaseUid || target.firebaseUid,
          email: serverTarget?.email || target.email,
          deletedIds: serverDeletedIds,
          registeredCount:
            typeof data.registeredCount === 'number' ? data.registeredCount : undefined,
          totalEmailVerified:
            typeof data.totalEmailVerified === 'number' ? data.totalEmailVerified : undefined,
        });
        setDeletingChef(null);
        setDeleteModalError('');
        setSelectedChefIds((prev) => {
          if (!prev.has(deletedId) && !prev.has(target.id)) return prev;
          const next = new Set(prev);
          next.delete(deletedId);
          next.delete(target.id);
          return next;
        });
        await onRefreshDatabase();
        void fetchEmailSummaryStats();
        if (consoleTab === 'activity') void fetchAdminActivity();
        if (deleteOutcome && !deleteOutcome.cloudSynced) {
          setBoostNotice(
            `Deleted "${deletedName}" from server database and queued cloud tombstone. Click "Sync Cloud Deletions" with ${SOLE_ADMIN_EMAIL} Google sign-in to erase from Cloud Firestore.`
          );
        } else {
          setBoostNotice(`Permanently deleted "${deletedName}" across server and Cloud Firestore.`);
        }
      } else {
        const errMsg = typeof data.error === 'string' ? data.error : 'Could not delete user.';
        setDeleteModalError(errMsg);
        setBoostNotice(errMsg);
      }
    } catch {
      const errMsg = 'Network error while deleting user. Please try again.';
      setDeleteModalError(errMsg);
      setBoostNotice(errMsg);
    } finally {
      setDeletingChefBusy(false);
    }
  };

  const handleConfirmBulkDeleteChefs = async () => {
    if (!adminToken || selectedChefIds.size === 0) return;
    setBulkDeletingBusy(true);
    setBulkDeleteModalError('');
    setBoostNotice('');
    try {
      const ids = Array.from(selectedChefIds);
      const selectedById = new Map(filteredChefs.map((c) => [c.id, c]));
      const selectedTargets = ids.map((id) => {
        const c = selectedById.get(id);
        return {
          id,
          firebaseUid: c?.firebaseUid,
          email: c?.email,
        };
      });
      const res = await fetch('/api/admin/chefs/bulk-delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids, targets: selectedTargets }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok) {
        const deletedIds = Array.isArray(data.deletedIds)
          ? (data.deletedIds as string[])
          : ids;
        const deletedTargets = Array.isArray(data.deletedTargets)
          ? (data.deletedTargets as Array<{ id: string; firebaseUid?: string; email?: string }>)
          : selectedTargets;
        const skippedCount = Array.isArray(data.skippedProtectedIds)
          ? data.skippedProtectedIds.length
          : 0;
        const bulkOutcome = await onChefsBulkDeleted?.(deletedIds, deletedTargets, {
          registeredCount:
            typeof data.registeredCount === 'number' ? data.registeredCount : undefined,
          totalEmailVerified:
            typeof data.totalEmailVerified === 'number' ? data.totalEmailVerified : undefined,
        });
        setSelectedChefIds(new Set());
        setConfirmBulkDeleteOpen(false);
        setBulkDeleteModalError('');
        await onRefreshDatabase();
        void fetchEmailSummaryStats();
        if (consoleTab === 'activity') void fetchAdminActivity();
        if (bulkOutcome && !bulkOutcome.cloudSynced) {
          setBoostNotice(
            `Deleted ${deletedIds.length.toLocaleString()} chef account${deletedIds.length === 1 ? '' : 's'} from server database and queued cloud cleanup. Click "Sync Cloud Deletions" with ${SOLE_ADMIN_EMAIL} Google sign-in to erase from Cloud Firestore.${skippedCount > 0 ? ` (${skippedCount} protected admin kept)` : ''}`
          );
        } else {
          setBoostNotice(
            `Permanently deleted ${deletedIds.length.toLocaleString()} selected chef account${deletedIds.length === 1 ? '' : 's'} across server and Cloud Firestore.${skippedCount > 0 ? ` (${skippedCount} protected admin kept)` : ''}`
          );
        }
      } else {
        const errMsg =
          typeof data.error === 'string' ? data.error : 'Could not delete selected chefs.';
        setBulkDeleteModalError(errMsg);
        setBoostNotice(errMsg);
      }
    } catch {
      const errMsg = 'Network error while deleting selected chefs. Please try again.';
      setBulkDeleteModalError(errMsg);
      setBoostNotice(errMsg);
    } finally {
      setBulkDeletingBusy(false);
    }
  };

  const handleNotifyIncompleteChefs = async (resendToAll: boolean) => {
    if (!adminToken) return;
    setNotifyingIncomplete(true);
    setBoostNotice('');
    try {
      const res = await fetch('/api/admin/chefs/notify-incomplete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          minThresholdPct: PROFILE_MINIMUM_COMPLETION_PCT,
          customMessage: incompleteOutreachMsg.trim() || undefined,
          resendToAll,
        }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok) {
        const sentCount = Number(data.notifiedCount || 0);
        const totalBelow = Number(data.totalBelowThreshold || 0);
        const skippedAbove = Number(data.skippedAboveThresholdCount || 0);
        if (sentCount > 0) {
          setBoostNotice(
            `Sent direct message + notification from ${SOLE_ADMIN_EMAIL} to ${sentCount} chef${sentCount === 1 ? '' : 's'} below ${PROFILE_MINIMUM_COMPLETION_PCT}% profile completion (skipped ${skippedAbove} chef${skippedAbove === 1 ? '' : 's'} already >= ${PROFILE_MINIMUM_COMPLETION_PCT}%).`
          );
        } else {
          setBoostNotice(
            `Found ${totalBelow} chef${totalBelow === 1 ? '' : 's'} below ${PROFILE_MINIMUM_COMPLETION_PCT}% (already notified earlier; skipped ${skippedAbove} chef${skippedAbove === 1 ? '' : 's'} >= ${PROFILE_MINIMUM_COMPLETION_PCT}%). Click "Resend to All (<${PROFILE_MINIMUM_COMPLETION_PCT}%)" to send another reminder.`
          );
        }
      } else {
        setBoostNotice(
          typeof data.error === 'string'
            ? data.error
            : 'Could not send profile boost notifications.'
        );
      }
    } catch {
      setBoostNotice('Network error while notifying incomplete profiles.');
    } finally {
      setNotifyingIncomplete(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: emailInput.trim(),
          password: passwordInput,
        }),
      });
      const data = await parseJsonSafely(res);
      if (!res.ok) {
        setAuthError(
          typeof data.error === 'string' ? data.error : 'Invalid admin credentials.'
        );
        return;
      }
      setPasswordInput('');
      onAdminAuthenticated({
        token: data.token as string,
        adminEmail: data.adminEmail as string,
      });
    } catch {
      setAuthError('Unable to reach the admin authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestResetOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    if (!resetEmail.trim()) {
      setAuthError('Please enter your registered or previous admin email ID.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: resetEmail.trim() }),
      });
      const data = await parseJsonSafely(res);
      if (!res.ok) {
        setAuthError(
          typeof data.error === 'string' ? data.error : 'Could not issue password reset OTP.'
        );
        return;
      }
      setAuthView('forgot-reset');
      setResetOtp('');
      setCooldownSec(15);
    } catch {
      setAuthError('Network error while requesting admin reset OTP.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');

    if (!/^\d{6}$/.test(resetOtp.trim())) {
      setAuthError('Please enter the 6-digit Email OTP.');
      return;
    }
    if (newPassword.trim().length < 8) {
      setAuthError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setAuthError('New password and confirmation do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: resetEmail.trim(),
          otp: resetOtp.trim(),
          newPassword: newPassword.trim(),
        }),
      });
      const data = await parseJsonSafely(res);
      if (!res.ok) {
        setAuthError(
          typeof data.error === 'string' ? data.error : 'Could not reset admin password.'
        );
        return;
      }
      setNewPassword('');
      setConfirmPassword('');
      setResetOtp('');
      onAdminAuthenticated({
        token: data.token as string,
        adminEmail: data.adminEmail as string,
      });
    } catch {
      setAuthError('Network error while resetting admin password.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!adminToken) {
    return (
      <main className="max-w-md mx-auto px-4 py-14">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-7 space-y-5 shadow-xs">
          {onBackToApp && (
            <button
              type="button"
              onClick={onBackToApp}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Chefsbook App
            </button>
          )}
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C85814]">
              <ShieldCheck className="w-4 h-4" />
              Chefsbook Admin Console
            </div>
            <h1 className="font-editorial text-2xl font-semibold text-slate-900">
              {authView === 'login'
                ? 'Admin Sign In'
                : authView === 'forgot-email'
                ? 'Forgot Admin Password'
                : 'Reset Password with OTP'}
            </h1>
            <p className="text-xs text-slate-500">
              {authView === 'login'
                ? `Sign in with an authorized Chefsbook Admin email (${SOLE_ADMIN_EMAIL}) and password to manage user data, moderation, and Boost Controls.`
                : authView === 'forgot-email'
                ? `Enter your authorized admin email (${SOLE_ADMIN_EMAIL}) to receive a 6-digit password reset Email OTP.`
                : `Enter the 6-digit OTP sent to ${resetEmail} and set a new password.`}
            </p>
          </div>

          {authView === 'login' && (
            <form onSubmit={handleAdminLogin} className="space-y-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Admin Email ID *</span>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder={SOLE_ADMIN_EMAIL}
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                  />
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Admin Password *</span>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Enter admin password"
                    className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>

              {authError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                  {authError}
                </div>
              )}
              {authSuccess && (
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                  {authSuccess}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-60"
              >
                {submitting ? 'Signing In...' : 'Sign In to Admin Console'}
              </button>

              <div className="pt-2 border-t border-slate-100 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setAuthView('forgot-email');
                    setResetEmail(emailInput);
                    setAuthError('');
                    setAuthSuccess('');
                  }}
                  className="text-xs font-semibold text-[#C85814] hover:text-slate-900 cursor-pointer"
                >
                  Forgot password? Reset with previous Email ID &amp; OTP &rarr;
                </button>
              </div>
            </form>
          )}

          {authView === 'forgot-email' && (
            <form onSubmit={handleRequestResetOtp} className="space-y-4">
              <button
                type="button"
                onClick={() => {
                  setAuthView('login');
                  setAuthError('');
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Admin Sign In
              </button>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  Previous / Registered Admin Email ID *
                </span>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="Enter your previous admin email"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                  />
                </div>
              </label>

              {authError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {submitting ? 'Sending Reset OTP...' : 'Send 6-Digit Reset OTP'}
              </button>
            </form>
          )}

          {authView === 'forgot-reset' && (
            <form onSubmit={handleVerifyResetPassword} className="space-y-4">
              <button
                type="button"
                onClick={() => {
                  setAuthView('forgot-email');
                  setAuthError('');
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Change Email ID
              </button>

              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <span>
                  A 6-digit password reset OTP was emailed to <strong className="break-all">{resetEmail}</strong>. Check your inbox or spam folder.
                </span>
              </div>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">6-Digit Email OTP *</span>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={resetOtp}
                    onChange={(e) => setResetOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit OTP"
                    className="w-full pl-9 pr-3 py-2 text-sm font-mono tracking-[0.25em] border border-slate-300 rounded-lg"
                  />
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  New Password * (min 8 chars)
                </span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Enter new strong password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Confirm New Password *</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>

              {authError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {submitting ? 'Resetting Password...' : 'Verify OTP & Reset Password'}
              </button>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                <span className="text-slate-500">Didn&apos;t receive OTP?</span>
                <button
                  type="button"
                  disabled={cooldownSec > 0 || submitting}
                  onClick={() => handleRequestResetOtp()}
                  className="font-semibold text-[#C85814] hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="w-3 h-3" />
                  {cooldownSec > 0 ? `Resend in ${cooldownSec}s` : 'Resend OTP'}
                </button>
              </div>
            </form>
          )}
        </div>
      </main>
    );
  }

  const filteredChefs = chefs;

  const syncCloudEmailsBeforeExport = async () => {
    if (!adminToken) return;
    try {
      const [cloudChefs, deletedInfo] = await Promise.all([
        fetchAllChefsForAdminFromFirestore(),
        fetchDeletedChefsFromFirestore(),
      ]);
      if (cloudChefs.length > 0 || deletedInfo.entries.length > 0) {
        await fetch('/api/chefs/sync-cloud', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            chefs: cloudChefs,
            deletedChefs: deletedInfo.entries,
          }),
        });
      }
    } catch {
      // Proceed with server DB export if Firestore isn't active in this session
    }
  };

  const handleExportAllEmails = async (format: 'csv' | 'txt') => {
    if (!adminToken) return;
    setExportingEmails(true);
    setBoostNotice('');
    try {
      await syncCloudEmailsBeforeExport();
      const res = await fetch(`/api/admin/chefs/export?emailsOnly=1&format=${format}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        const err = await parseJsonSafely(res);
        setBoostNotice(typeof err.error === 'string' ? err.error : 'Could not export email IDs.');
        return;
      }
      const totalExported = Number(res.headers.get('X-Export-Emails-Count') || 0);
      const accountCount = Number(res.headers.get('X-Export-Account-Count') || 0);
      const bioCount = Number(res.headers.get('X-Export-Bio-Count') || 0);
      const withoutCount = Number(res.headers.get('X-Export-Without-Email-Count') || 0);
      const bodyText = await res.text();
      const blob = new Blob([bodyText], {
        type: format === 'txt' ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chefsbook-all-email-ids-${new Date().toISOString().slice(0, 10)}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      void fetchEmailSummaryStats();
      setBoostNotice(
        `Exported ${totalExported.toLocaleString()} unique email IDs (${accountCount} registered accounts + ${bioCount} public chef bios). ${withoutCount.toLocaleString()} imported directory profiles do not publish an email address.`
      );
    } catch {
      setBoostNotice('Network error while exporting email IDs.');
    } finally {
      setExportingEmails(false);
    }
  };

  const handleExportCsv = async () => {
    if (!adminToken) return;
    setExportingCsv(true);
    setBoostNotice('');
    try {
      await syncCloudEmailsBeforeExport();
      const res = await fetch('/api/admin/chefs/export?format=csv', {
        headers: { Authorization: `Bearer ${adminToken}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        const err = await parseJsonSafely(res);
        setBoostNotice(typeof err.error === 'string' ? err.error : 'Could not export all user records.');
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chefsbook-all-users-contacts-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setBoostNotice('Downloaded complete member emails, phone numbers, and profile CSV.');
    } catch {
      setBoostNotice('Network error while exporting CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6 sm:space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">
            Chefsbook Primary Admin Console · Signed in as {adminEmail}
          </p>
          <h1 className="font-editorial text-3xl sm:text-4xl text-slate-900 mt-1">
            Boost Engine, User Controls &amp; Activity Registry
          </h1>
          <p className="text-sm text-slate-600 mt-1.5">
            Download all member emails &amp; phones, edit or delete user accounts, boost Likes, Shares, Comments, Followers &amp; Feed Rank, and inspect live activity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={loading || boostLoading || storiesLoading || activityLoading}
            onClick={() => {
              onRefreshDatabase();
              void fetchBoostPosts();
              void fetchBoostStories();
              void fetchEmailSummaryStats();
              if (consoleTab === 'activity') void fetchAdminActivity();
            }}
            className="px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                loading || boostLoading || storiesLoading || activityLoading ? 'animate-spin' : ''
              }`}
            />
            Refresh Console
          </button>
          <button
            type="button"
            disabled={exportingEmails}
            onClick={() => void handleExportAllEmails('csv')}
            className="px-4 py-2.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <Mail className="w-4 h-4" />
            {exportingEmails
              ? 'Exporting Emails...'
              : `Export All Email IDs${emailSummaryStats ? ` (${emailSummaryStats.uniqueEmailsCount})` : ''}`}
          </button>
          <button
            type="button"
            disabled={exportingEmails}
            onClick={() => void handleExportAllEmails('txt')}
            className="px-3.5 py-2.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            Emails .TXT
          </button>
          <button
            type="button"
            disabled={exportingCsv}
            onClick={() => void handleExportCsv()}
            className="px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <Download className="w-4 h-4" />
            {exportingCsv ? 'Exporting CSV...' : 'Full Registry CSV'}
          </button>
          <button
            type="button"
            onClick={onAdminLogout}
            className="px-3.5 py-2.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Lock Admin
          </button>
        </div>
      </div>

      {/* Focused Network Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <p className="text-xs text-slate-500">Registered Chefs</p>
          <p className="font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
            {totalChefsCount.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <p className="text-xs text-slate-500">Verified Accounts</p>
          <p className="font-mono text-xl sm:text-2xl font-semibold text-emerald-700 tabular-nums">
            {registeredChefsCount.toLocaleString()} ({emailVerifiedCount.toLocaleString()} verified)
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <p className="text-xs text-slate-500">Communities &amp; Feed Posts</p>
          <p className="font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
            {communities.length} / {totalFeedPosts.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-1">
          <p className="text-xs text-slate-500">Active Global Jobs</p>
          <p className="font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums">
            {jobs.length}
          </p>
        </div>
      </div>

      {/* Mode Switcher Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setConsoleTab('boost')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors ${
            consoleTab === 'boost'
              ? 'bg-[#E86F24] text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <TrendingUp className="w-4 h-4" />
          Boost Posts &amp; Reels ({boostPosts.length})
        </button>
        <button
          type="button"
          onClick={() => setConsoleTab('stories')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors ${
            consoleTab === 'stories'
              ? 'bg-rose-600 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Flame className="w-4 h-4" />
          Boost Stories &amp; Status ({boostStories.length})
        </button>
        <button
          type="button"
          onClick={() => setConsoleTab('chefs')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors ${
            consoleTab === 'chefs'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Users className="w-4 h-4" />
          User Data, Moderation &amp; Followers ({registeredChefsCount.toLocaleString()})
        </button>
        <button
          type="button"
          onClick={() => setConsoleTab('activity')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors ${
            consoleTab === 'activity'
              ? 'bg-emerald-700 text-white shadow-xs'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Activity className="w-4 h-4" />
          Activity &amp; Public Comms
        </button>
      </div>

      {boostNotice && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs font-medium flex flex-wrap items-center justify-between gap-3 ${
            boostNotice.includes('Google Admin Cloud Sync') || boostNotice.includes('could not verify')
              ? 'bg-amber-50 border-amber-200 text-amber-950'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-current shrink-0" />
            {boostNotice}
          </span>
          <div className="flex items-center gap-2.5">
            {boostNotice.includes('Google Admin Cloud Sync') && onConnectGoogleCloudSync && (
              <button
                type="button"
                disabled={syncingGoogleCloud}
                onClick={async () => {
                  setSyncingGoogleCloud(true);
                  const res = await onConnectGoogleCloudSync();
                  setSyncingGoogleCloud(false);
                  if (res.ok) {
                    setBoostNotice(
                      `Google Cloud Admin (${SOLE_ADMIN_EMAIL}) connected & follower boosts synced to Cloud Firestore.`
                    );
                  } else if (res.error) {
                    setBoostNotice(res.error);
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-[#E86F24] hover:bg-[#C85814] text-white font-semibold cursor-pointer disabled:opacity-60"
              >
                {syncingGoogleCloud ? 'Syncing...' : 'Sync Cloud with Google'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setBoostNotice('')}
              className="hover:opacity-75 font-semibold cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {consoleTab === 'boost' && (
        <div className="space-y-5">
          {/* Bulk Boost & Algorithm Controls */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Flame className="w-4 h-4 text-[#E86F24]" />
                  Bulk Boost Visible Posts &amp; Instagram/Facebook Algorithm Rank
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Apply instant Likes, Shares, Views, Algorithm Rank weight, and Featured placement across all posts matching your current filter below.
                </p>
              </div>
              <button
                type="button"
                disabled={bulkBoosting || boostPosts.length === 0}
                onClick={handleBulkBoostAll}
                className="px-4 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                {bulkBoosting
                  ? 'Boosting All Posts...'
                  : `Boost All Visible (${boostPosts.length})`}
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">+ Likes per post</span>
                <input
                  type="number"
                  min={0}
                  max={50000}
                  value={bulkLikesAdd}
                  onChange={(e) => setBulkLikesAdd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">+ Shares per post</span>
                <input
                  type="number"
                  min={0}
                  max={50000}
                  value={bulkSharesAdd}
                  onChange={(e) => setBulkSharesAdd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">+ Views per post</span>
                <input
                  type="number"
                  min={0}
                  max={500000}
                  value={bulkViewsAdd}
                  onChange={(e) => setBulkViewsAdd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">+ Algorithm Weight</span>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={bulkAlgoAdd}
                  onChange={(e) => setBulkAlgoAdd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </label>
              <label className="flex items-center gap-2 pt-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkFeatured}
                  onChange={(e) => setBulkFeatured(e.target.checked)}
                  className="w-4 h-4 accent-[#E86F24]"
                />
                <span className="text-xs font-medium text-slate-800">Mark as Featured</span>
              </label>
            </div>

            {/* Filter + Search Bar */}
            <div className="pt-3 border-t border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'all', label: 'All Posts & Reels' },
                  { id: 'user', label: 'Chef Uploads' },
                  { id: 'feed', label: 'Community Feed' },
                  { id: 'reels', label: 'Instagram Reels' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setBoostFilter(tab.id as 'all' | 'user' | 'feed' | 'reels')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                      boostFilter === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full md:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={boostSearch}
                  onChange={(e) => setBoostSearch(e.target.value)}
                  placeholder="Search by chef name or post title..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </div>

          {/* Per-Post Boost Cards */}
          {boostLoading ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
              Loading feed posts, chef uploads, and reels for boost controls...
            </div>
          ) : boostPosts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
              No posts matched your current filter. Try switching to &ldquo;All Posts &amp; Reels&rdquo;.
            </div>
          ) : (
            <div className="space-y-4">
              {boostPosts.map((post) => {
                const busy = boostingPostId === post.id;
                const commentAuthor = commentAuthorByPost[post.id] ?? 'Dr Supritam Basu';
                const commentText = commentTextByPost[post.id] ?? '';
                const customPostAmount = postCustomAmountById[post.id] ?? '100';

                return (
                  <article
                    key={post.id}
                    className={`bg-white border rounded-xl p-4 sm:p-5 space-y-4 ${
                      post.isUserPost
                        ? 'border-orange-300 ring-1 ring-orange-100'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="flex items-start gap-3.5 min-w-0">
                        {post.image ? (
                          <ResilientImage
                            src={post.image}
                            alt={post.title}
                            className="w-20 h-20 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <ResilientImage
                            src={post.authorAvatar}
                            alt={post.authorName}
                            className="w-12 h-12 rounded-full object-cover object-top border border-slate-200 shrink-0"
                          />
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-slate-900">
                              {post.authorName}
                            </span>
                            {post.isUserPost && (
                              <span className="px-2 py-0.5 text-[10px] font-semibold bg-orange-100 text-[#C85814] rounded">
                                Chef Upload
                              </span>
                            )}
                            {post.isBoosted && (
                              <span className="px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 rounded inline-flex items-center gap-1">
                                <Award className="w-3 h-3" />
                                Featured
                              </span>
                            )}
                            <span className="text-[11px] text-slate-500">
                              {post.category} · {post.timestamp}
                            </span>
                          </div>
                          <h3 className="text-sm font-semibold text-slate-900 line-clamp-1">
                            {post.title}
                          </h3>
                          <p className="text-xs text-slate-600 line-clamp-2">{post.body}</p>
                        </div>
                      </div>

                      {/* Live Metrics Summary */}
                      <div className="grid grid-cols-5 sm:flex sm:items-center gap-2 sm:gap-3 shrink-0 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-center">
                        <div>
                          <p className="text-[10px] text-slate-500">Likes</p>
                          <p className="font-mono text-xs font-semibold text-rose-700 tabular-nums">
                            {post.likes.toLocaleString()}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500">Shares</p>
                          <p className="font-mono text-xs font-semibold text-indigo-700 tabular-nums">
                            {(post.shares ?? 0).toLocaleString()}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500">Views</p>
                          <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                            {(post.views ?? 0).toLocaleString()}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500">Comments</p>
                          <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                            {post.comments.length}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500">Algo</p>
                          <p className="font-mono text-xs font-semibold text-[#C85814] tabular-nums">
                            {Math.round(post.boostScore ?? 0).toLocaleString()}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* One-Click + Custom Boost Controls */}
                    <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSinglePost(
                            post.id,
                            { addLikes: 25, addBoostScore: 60 },
                            `Added +25 likes & boosted "${post.title.slice(0, 28)}"`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Heart className="w-3.5 h-3.5" />
                        +25 Likes
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSinglePost(
                            post.id,
                            { addLikes: 150, addBoostScore: 150 },
                            `Added +150 likes & boosted "${post.title.slice(0, 28)}"`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Heart className="w-3.5 h-3.5" />
                        +150 Likes
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSinglePost(
                            post.id,
                            { addShares: 10, addBoostScore: 70 },
                            `Added +10 shares on "${post.title.slice(0, 28)}"`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        +10 Shares
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSinglePost(
                            post.id,
                            { addShares: 50, addBoostScore: 180 },
                            `Added +50 shares on "${post.title.slice(0, 28)}"`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        +50 Shares
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSinglePost(
                            post.id,
                            { addViews: 500, addBoostScore: 40 },
                            `Added +500 views on "${post.title.slice(0, 28)}"`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-slate-100 text-slate-800 border border-slate-200 hover:bg-slate-200 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        +500 Views
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSinglePost(
                            post.id,
                            { addBoostScore: 400, isBoosted: true },
                            `Promoted "${post.title.slice(0, 28)}" in For You algorithm`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-orange-50 text-[#C85814] border border-orange-200 hover:bg-orange-100 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <TrendingUp className="w-3.5 h-3.5" />
                        +400 Algo Rank
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSinglePost(
                            post.id,
                            { isBoosted: !post.isBoosted },
                            `${!post.isBoosted ? 'Featured' : 'Unfeatured'} "${post.title.slice(0, 28)}"`
                          )
                        }
                        className={`px-2.5 py-1.5 text-xs font-semibold rounded-md border inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                          post.isBoosted
                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {post.isBoosted ? 'Featured ON' : 'Feature Post'}
                      </button>

                      {/* Custom Likes / Shares / Views Input */}
                      <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                        <input
                          type="number"
                          min={1}
                          max={500000}
                          value={customPostAmount}
                          onChange={(e) =>
                            setPostCustomAmountById((prev) => ({
                              ...prev,
                              [post.id]: e.target.value,
                            }))
                          }
                          aria-label="Custom boost amount"
                          className="w-20 px-2 py-1 text-xs font-mono border border-slate-300 rounded-md"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const amount = Math.max(0, Number(customPostAmount) || 0);
                            if (amount <= 0) return;
                            void handleBoostSinglePost(
                              post.id,
                              { addLikes: amount, addBoostScore: amount },
                              `Added +${amount.toLocaleString()} likes on "${post.title.slice(0, 28)}"`
                            );
                          }}
                          className="px-2 py-1 text-[11px] font-semibold bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100 rounded-md cursor-pointer disabled:opacity-50"
                        >
                          +Likes
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const amount = Math.max(0, Number(customPostAmount) || 0);
                            if (amount <= 0) return;
                            void handleBoostSinglePost(
                              post.id,
                              { addShares: amount, addBoostScore: amount * 2 },
                              `Added +${amount.toLocaleString()} shares on "${post.title.slice(0, 28)}"`
                            );
                          }}
                          className="px-2 py-1 text-[11px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200 hover:bg-indigo-100 rounded-md cursor-pointer disabled:opacity-50"
                        >
                          +Shares
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const amount = Math.max(0, Number(customPostAmount) || 0);
                            if (amount <= 0) return;
                            void handleBoostSinglePost(
                              post.id,
                              { addViews: amount },
                              `Added +${amount.toLocaleString()} views on "${post.title.slice(0, 28)}"`
                            );
                          }}
                          className="px-2 py-1 text-[11px] font-semibold bg-slate-900 text-white hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-50"
                        >
                          +Views
                        </button>
                      </div>
                    </div>

                    {/* Add Boosted Comment */}
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={commentAuthor}
                          onChange={(e) =>
                            setCommentAuthorByPost((prev) => ({
                              ...prev,
                              [post.id]: e.target.value,
                            }))
                          }
                          placeholder="Chef Author Name"
                          className="sm:w-44 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                        />
                        <input
                          type="text"
                          value={commentText}
                          onChange={(e) =>
                            setCommentTextByPost((prev) => ({
                              ...prev,
                              [post.id]: e.target.value,
                            }))
                          }
                          placeholder="Write a comment to boost engagement..."
                          className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                        />
                        <button
                          type="button"
                          disabled={busy || !commentText.trim()}
                          onClick={() => {
                            const text = commentText.trim();
                            if (!text) return;
                            setCommentTextByPost((prev) => ({ ...prev, [post.id]: '' }));
                            void handleBoostSinglePost(
                              post.id,
                              {
                                addComment: {
                                  author: commentAuthor.trim() || 'Chefsbook Chef',
                                  text,
                                },
                                addBoostScore: 80,
                              },
                              `Added comment on "${post.title.slice(0, 28)}"`
                            );
                          }}
                          className="px-3 py-1.5 text-xs font-semibold bg-emerald-700 text-white hover:bg-emerald-800 rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Post Comment
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-slate-500 inline-flex items-center gap-1 mr-1">
                          <MessageSquare className="w-3 h-3" />
                          Quick praise:
                        </span>
                        {QUICK_COMMENTS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setCommentTextByPost((prev) => ({ ...prev, [post.id]: preset }))
                            }
                            className="text-[11px] text-slate-700 bg-white border border-slate-200 hover:border-slate-400 px-2 py-0.5 rounded cursor-pointer"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {consoleTab === 'stories' && (
        <div className="space-y-5">
          {/* Bulk Boost Active 24h Stories Controls */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Flame className="w-4 h-4 text-rose-600" />
                  24-Hour Stories &amp; Status Boost Console
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Boost any chef&apos;s 24h story or status with custom likes, views, priority placement, and custom comments from your dashboard.
                </p>
              </div>
              <button
                type="button"
                disabled={bulkBoostingStories || boostStories.length === 0}
                onClick={handleBulkBoostAllStories}
                className="px-4 py-2.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                {bulkBoostingStories
                  ? 'Boosting Active Stories...'
                  : `Boost All Active Stories (${boostStories.length})`}
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">+ Likes per story</span>
                <input
                  type="number"
                  min={0}
                  max={50000}
                  value={bulkStoryLikesAdd}
                  onChange={(e) => setBulkStoryLikesAdd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">+ Views per story</span>
                <input
                  type="number"
                  min={0}
                  max={500000}
                  value={bulkStoryViewsAdd}
                  onChange={(e) => setBulkStoryViewsAdd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">+ Priority Score</span>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={bulkStoryBoostAdd}
                  onChange={(e) => setBulkStoryBoostAdd(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </label>
              <label className="flex items-center gap-2 pt-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkStoryFeatured}
                  onChange={(e) => setBulkStoryFeatured(e.target.checked)}
                  className="w-4 h-4 accent-rose-600"
                />
                <span className="text-xs font-medium text-slate-800">Highlight Boosted</span>
              </label>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-slate-500">
                Showing active 24-hour stories across all chefs &amp; connections.
              </p>
              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={storySearch}
                  onChange={(e) => setStorySearch(e.target.value)}
                  placeholder="Search story by chef name or caption..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </div>

          {storiesLoading ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
              Loading active 24-hour chef stories &amp; statuses...
            </div>
          ) : boostStories.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-1.5">
              <p className="text-sm font-semibold text-slate-800">No active 24-hour stories right now</p>
              <p className="text-xs text-slate-500">
                Whenever any chef posts a 24h story or status from the Feed, it will appear right here for instant boosting, custom likes, and comments.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {boostStories.map((story) => {
                const busy = boostingStoryId === story.id;
                const customLikesValue = storyCustomLikesById[story.id] ?? '100';
                const commentAuthor = storyCommentAuthorById[story.id] ?? 'Dr Supritam Basu';
                const commentText = storyCommentTextById[story.id] ?? '';
                const storyComments = story.comments || [];

                return (
                  <article
                    key={story.id}
                    className={`bg-white border rounded-xl p-4 sm:p-5 space-y-4 ${
                      story.isBoosted
                        ? 'border-amber-300 ring-1 ring-amber-100'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="flex items-start gap-3.5 min-w-0">
                        {story.mediaImage ? (
                          <ResilientImage
                            src={story.mediaImage}
                            alt={story.title}
                            className="w-20 h-24 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <ResilientImage
                            src={story.chefAvatar}
                            alt={story.chefName}
                            className="w-14 h-14 rounded-full object-cover object-top border border-slate-200 shrink-0"
                          />
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-slate-900">
                              {story.chefName}
                            </span>
                            {story.isBoosted && (
                              <span className="px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 rounded inline-flex items-center gap-1">
                                <Sparkles className="w-3 h-3" />
                                Boosted Story
                              </span>
                            )}
                            <span className="text-[11px] text-slate-500">
                              {story.timeAgo} · {formatStoryTimeRemaining(story)}
                            </span>
                          </div>
                          <p className="text-sm font-semibold text-slate-900">{story.title}</p>
                          <p className="text-xs text-slate-500">{story.chefWorkplace}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-4 sm:flex sm:items-center gap-2 sm:gap-3 shrink-0 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-center">
                        <div>
                          <p className="text-[10px] text-slate-500">Likes</p>
                          <p className="font-mono text-xs font-semibold text-rose-700 tabular-nums">
                            {(story.likes ?? 0).toLocaleString()}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500">Views</p>
                          <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                            {(story.views ?? 1).toLocaleString()}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500">Comments</p>
                          <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                            {storyComments.length}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500">Boost</p>
                          <p className="font-mono text-xs font-semibold text-[#C85814] tabular-nums">
                            {Math.round(story.boostScore ?? 0).toLocaleString()}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* One-Click Boost & Custom Like Controls */}
                    <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSingleStory(
                            story.id,
                            { addLikes: 25, addBoostScore: 50, isBoosted: true },
                            `Added +25 likes & boosted ${story.chefName}'s story`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Heart className="w-3.5 h-3.5" />
                        +25 Likes
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSingleStory(
                            story.id,
                            { addLikes: 150, addBoostScore: 150, isBoosted: true },
                            `Added +150 likes & boosted ${story.chefName}'s story`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Heart className="w-3.5 h-3.5" />
                        +150 Likes
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSingleStory(
                            story.id,
                            { addViews: 500, addBoostScore: 40 },
                            `Added +500 views to ${story.chefName}'s story`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-slate-100 text-slate-800 border border-slate-200 hover:bg-slate-200 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        +500 Views
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleBoostSingleStory(
                            story.id,
                            { isBoosted: !story.isBoosted, addBoostScore: !story.isBoosted ? 200 : 0 },
                            `${!story.isBoosted ? 'Boosted' : 'Removed boost from'} ${story.chefName}'s story`
                          )
                        }
                        className={`px-2.5 py-1.5 text-xs font-semibold rounded-md border inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                          story.isBoosted
                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {story.isBoosted ? 'Boosted ON' : 'Boost Story'}
                      </button>

                      {/* Custom Likes Amount Input */}
                      <div className="flex items-center gap-1.5 ml-auto">
                        <input
                          type="number"
                          min={0}
                          max={500000}
                          value={customLikesValue}
                          onChange={(e) =>
                            setStoryCustomLikesById((prev) => ({
                              ...prev,
                              [story.id]: e.target.value,
                            }))
                          }
                          aria-label="Custom likes count"
                          className="w-24 px-2 py-1 text-xs font-mono border border-slate-300 rounded-md"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const amount = Math.max(0, Number(customLikesValue) || 0);
                            if (amount <= 0) return;
                            void handleBoostSingleStory(
                              story.id,
                              { addLikes: amount, isBoosted: true },
                              `Added +${amount.toLocaleString()} likes to ${story.chefName}'s story`
                            );
                          }}
                          className="px-2.5 py-1.5 text-xs font-semibold bg-orange-50 text-[#C85814] border border-orange-200 hover:bg-orange-100 rounded-md cursor-pointer disabled:opacity-50"
                        >
                          +Add Likes
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const amount = Math.max(0, Number(customLikesValue) || 0);
                            void handleBoostSingleStory(
                              story.id,
                              { setLikes: amount },
                              `Set likes to ${amount.toLocaleString()} on ${story.chefName}'s story`
                            );
                          }}
                          className="px-2.5 py-1.5 text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-50"
                        >
                          Set Likes
                        </button>
                      </div>
                    </div>

                    {/* Add Custom / Boosted Comment to Story */}
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={commentAuthor}
                          onChange={(e) =>
                            setStoryCommentAuthorById((prev) => ({
                              ...prev,
                              [story.id]: e.target.value,
                            }))
                          }
                          placeholder="Chef Author Name"
                          className="sm:w-44 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                        />
                        <input
                          type="text"
                          value={commentText}
                          onChange={(e) =>
                            setStoryCommentTextById((prev) => ({
                              ...prev,
                              [story.id]: e.target.value,
                            }))
                          }
                          placeholder="Add a custom comment on this story..."
                          className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                        />
                        <button
                          type="button"
                          disabled={busy || !commentText.trim()}
                          onClick={() => {
                            const text = commentText.trim();
                            if (!text) return;
                            setStoryCommentTextById((prev) => ({ ...prev, [story.id]: '' }));
                            void handleBoostSingleStory(
                              story.id,
                              {
                                addComment: {
                                  author: commentAuthor.trim() || 'Chefsbook Chef',
                                  text,
                                },
                                addBoostScore: 60,
                                isBoosted: true,
                              },
                              `Added comment on ${story.chefName}'s story`
                            );
                          }}
                          className="px-3 py-1.5 text-xs font-semibold bg-emerald-700 text-white hover:bg-emerald-800 rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Post Comment
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-slate-500 inline-flex items-center gap-1 mr-1">
                          <MessageSquare className="w-3 h-3" />
                          Quick comments:
                        </span>
                        {QUICK_COMMENTS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setStoryCommentTextById((prev) => ({ ...prev, [story.id]: preset }))
                            }
                            className="text-[11px] text-slate-700 bg-white border border-slate-200 hover:border-slate-400 px-2 py-0.5 rounded cursor-pointer"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>

                      {storyComments.length > 0 && (
                        <div className="pt-2 border-t border-slate-200 space-y-1 max-h-28 overflow-y-auto">
                          {storyComments.slice(-5).map((c) => (
                            <p key={c.id} className="text-[11px] text-slate-700">
                              <strong className="text-slate-900">{c.author}:</strong> {c.text}{' '}
                              <span className="text-slate-400">· {c.time}</span>
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {consoleTab === 'chefs' && (
        /* Searchable User Control, Moderation, Profile % & Follower Boost Table */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-sm font-semibold text-slate-900 tabular-nums">
                Registered Chef Records ({registeredChefsCount.toLocaleString()})
              </h2>
            </div>

            <div className="relative w-full lg:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={adminSearch}
                onChange={(e) => onAdminQueryChange({ q: e.target.value, page: 1 })}
                placeholder="Search name, phone, email, or workplace..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          {/* Targeted <60% Profile Completion Outreach */}
          {(() => {
            const belowMinCount = filteredChefs.filter(
              (c) => computeChefProfileCompleteness(c).percentage < PROFILE_MINIMUM_COMPLETION_PCT
            ).length;
            return (
              <div className="px-5 py-4 bg-amber-50/70 border-b border-amber-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-[#E86F24] shrink-0" />
                    Profile Visibility Outreach — Minimum {PROFILE_MINIMUM_COMPLETION_PCT}% ({belowMinCount} below on this page)
                  </p>
                  <p className="text-[11px] text-amber-900/80">
                    Automatically runs whenever any chef logs in under {PROFILE_MINIMUM_COMPLETION_PCT}% from {SOLE_ADMIN_EMAIL}, or trigger manually here. Chefs &ge; {PROFILE_MINIMUM_COMPLETION_PCT}% are excluded automatically.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                  <input
                    type="text"
                    value={incompleteOutreachMsg}
                    onChange={(e) => setIncompleteOutreachMsg(e.target.value)}
                    placeholder="Optional custom message (default: Complete your profile to get more visibility.)"
                    className="px-3 py-2 text-xs bg-white border border-amber-300 rounded-lg sm:w-64"
                  />
                  <button
                    type="button"
                    disabled={notifyingIncomplete}
                    onClick={() => void handleNotifyIncompleteChefs(false)}
                    className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {notifyingIncomplete
                      ? 'Sending...'
                      : `Notify Unmessaged (<${PROFILE_MINIMUM_COMPLETION_PCT}%)`}
                  </button>
                  <button
                    type="button"
                    disabled={notifyingIncomplete}
                    onClick={() => void handleNotifyIncompleteChefs(true)}
                    className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    Resend to All (&lt;{PROFILE_MINIMUM_COMPLETION_PCT}%)
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Email Coverage Breakdown + Multi-Select Chef Toolbar */}
          {(() => {
            const selectableIds = filteredChefs
              .filter(
                (c) => !AUTHORIZED_ADMIN_EMAILS.has((c.email || '').trim().toLowerCase())
              )
              .map((c) => c.id);
            const allOnPageSelected =
              selectableIds.length > 0 && selectableIds.every((id) => selectedChefIds.has(id));
            const toggleSelectAllOnPage = () => {
              setSelectedChefIds((prev) => {
                const next = new Set(prev);
                if (allOnPageSelected) {
                  for (const id of selectableIds) next.delete(id);
                } else {
                  for (const id of selectableIds) next.add(id);
                }
                return next;
              });
            };

            return (
              <>
                {(pendingCloudDeletesCount > 0 || !isGoogleCloudAdmin) && onConnectGoogleCloudSync && (
                  <div className="px-5 py-2.5 bg-amber-50 border-b border-amber-200 text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 font-medium">
                      <ShieldCheck className="w-4 h-4 text-[#C85814] shrink-0" />
                      {pendingCloudDeletesCount > 0
                        ? `${pendingCloudDeletesCount} deleted profile${pendingCloudDeletesCount === 1 ? '' : 's'} waiting for Google Cloud Firestore sync (${SOLE_ADMIN_EMAIL}).`
                        : `Connect ${SOLE_ADMIN_EMAIL} via Google once so profile deletions & follower boosts also update Cloud Firestore directly.`}
                    </span>
                    <button
                      type="button"
                      disabled={syncingGoogleCloud}
                      onClick={async () => {
                        setSyncingGoogleCloud(true);
                        const res = await onConnectGoogleCloudSync();
                        setSyncingGoogleCloud(false);
                        if (res.ok) {
                          setBoostNotice(
                            res.syncedCount && res.syncedCount > 0
                              ? `Synced ${res.syncedCount} permanent cloud deletion${res.syncedCount === 1 ? '' : 's'} to Firestore.`
                              : `Google Cloud Admin (${SOLE_ADMIN_EMAIL}) connected for permanent deletions & follower sync.`
                          );
                        } else if (res.error) {
                          setBoostNotice(res.error);
                        }
                      }}
                      className="px-3 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60 shrink-0"
                    >
                      {syncingGoogleCloud ? 'Connecting Google...' : 'Sync Cloud Deletions via Google'}
                    </button>
                  </div>
                )}

                {boostNotice && (
                  <div className="px-5 py-2.5 bg-emerald-50 border-b border-emerald-200 text-xs font-medium text-emerald-900 flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      {boostNotice}
                    </span>
                    <button
                      type="button"
                      onClick={() => setBoostNotice('')}
                      className="text-emerald-700 hover:text-emerald-950 font-semibold cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5 text-xs">
                    <button
                      type="button"
                      onClick={toggleSelectAllOnPage}
                      className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                    >
                      {allOnPageSelected ? 'Unselect Page' : `Select All on Page (${selectableIds.length})`}
                    </button>
                    {selectedChefIds.size > 0 && (
                      <>
                        <span className="font-semibold text-slate-900 tabular-nums">
                          {selectedChefIds.size.toLocaleString()} chef{selectedChefIds.size === 1 ? '' : 's'} selected
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setBulkDeleteModalError('');
                            setConfirmBulkDeleteOpen(true);
                          }}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete Selected ({selectedChefIds.size})
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedChefIds(new Set())}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          Clear
                        </button>
                      </>
                    )}
                  </div>

                  {emailSummaryStats && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                      <span>
                        <strong className="text-emerald-800 font-semibold">
                          {emailSummaryStats.uniqueEmailsCount.toLocaleString()} email IDs
                        </strong>{' '}
                        ({emailSummaryStats.registeredAccountEmailsCount} registered accounts +{' '}
                        {emailSummaryStats.bioExtractedEmailsCount} public profile bios ·{' '}
                        {emailSummaryStats.withoutEmailCount.toLocaleString()} directory profiles without email)
                      </span>
                      <button
                        type="button"
                        disabled={exportingEmails}
                        onClick={() => void handleExportAllEmails('csv')}
                        className="px-2.5 py-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                      >
                        <Mail className="w-3 h-3" />
                        Export All {emailSummaryStats.uniqueEmailsCount} Emails
                      </button>
                    </div>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                        <th className="py-3 pl-4 pr-2 w-10">
                          <input
                            type="checkbox"
                            checked={allOnPageSelected}
                            onChange={toggleSelectAllOnPage}
                            aria-label="Select all chefs on this page"
                            className="w-4 h-4 accent-rose-600 cursor-pointer rounded"
                          />
                        </th>
                        <th className="py-3 px-4 font-semibold">Full Name &amp; Role</th>
                        <th className="py-3 px-4 font-semibold">Profile %</th>
                        <th className="py-3 px-4 font-semibold">Account Status</th>
                        <th className="py-3 px-4 font-semibold">Email &amp; Phone</th>
                        <th className="py-3 px-4 font-semibold">Workplace &amp; Location</th>
                        <th className="py-3 px-4 font-semibold">Followers Boost</th>
                        <th className="py-3 px-4 font-semibold">Registered / Last Login</th>
                        <th className="py-3 px-4 font-semibold text-right">User Data &amp; Moderation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {filteredChefs.map((chef) => {
                        const isSoleAdminRow = AUTHORIZED_ADMIN_EMAILS.has(
                          (chef.email || '').trim().toLowerCase()
                        );
                        const status: ChefAccountStatus = chef.accountStatus || 'active';
                        const isModBusy = moderatingChefId === chef.id;
                        const customFollowersVal = customFollowersById[chef.id] ?? '100';
                        const isSelected = selectedChefIds.has(chef.id);

                        return (
                          <tr
                            key={chef.id}
                            className={isSelected ? 'bg-rose-50/40 hover:bg-rose-50/60' : 'hover:bg-slate-50/70'}
                          >
                            <td className="py-3.5 pl-4 pr-2 w-10 align-middle">
                              <input
                                type="checkbox"
                                disabled={isSoleAdminRow}
                                checked={isSelected}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setSelectedChefIds((prev) => {
                                    const next = new Set(prev);
                                    if (checked) {
                                      next.add(chef.id);
                                    } else {
                                      next.delete(chef.id);
                                    }
                                    return next;
                                  });
                                }}
                                aria-label={`Select ${chef.name}`}
                                className="w-4 h-4 accent-rose-600 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed rounded"
                              />
                            </td>
                            <td className="py-3.5 px-4">
                              <button
                                type="button"
                                onClick={() => onSelectChef(chef)}
                                className="flex items-center gap-3 text-left cursor-pointer group"
                              >
                                <ResilientImage
                                  src={chef.avatar}
                                  alt={chef.name}
                                  className="w-9 h-9 rounded-full object-cover object-top shrink-0"
                                />
                                <div>
                                  <p className="font-semibold text-slate-900 group-hover:text-[#C85814] flex items-center gap-1.5">
                                    {chef.name}
                                    {isSoleAdminRow && (
                                      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-orange-100 text-[#C85814] rounded">
                                        Primary Admin
                                      </span>
                                    )}
                                  </p>
                                  <p className="text-xs text-slate-500">{chef.title}</p>
                                </div>
                              </button>
                            </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {(() => {
                          const pct = computeChefProfileCompleteness(chef).percentage;
                          const belowMin = pct < PROFILE_MINIMUM_COMPLETION_PCT;
                          return (
                            <div className="flex flex-col gap-1 w-24">
                              <span
                                className={`text-xs font-mono font-semibold tabular-nums ${
                                  belowMin ? 'text-rose-700' : 'text-emerald-700'
                                }`}
                              >
                                {pct}% {belowMin ? `(<${PROFILE_MINIMUM_COMPLETION_PCT}%)` : ''}
                              </span>
                              <div className="w-full h-1.5 rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    belowMin ? 'bg-rose-500' : 'bg-emerald-500'
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded border ${
                            status === 'blocked'
                              ? 'bg-rose-50 text-rose-800 border-rose-200'
                              : status === 'hidden'
                              ? 'bg-slate-100 text-slate-700 border-slate-300'
                              : status === 'restricted'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          }`}
                        >
                          {status.charAt(0).toUpperCase() + status.slice(1)}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-700">
                        <div className="space-y-0.5">
                          <p className="font-medium text-slate-900">{chef.email || '—'}</p>
                          <p className="font-mono text-[11px] text-slate-600">
                            {chef.phone || '—'}
                          </p>
                          <p className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                            <CheckCircle2 className="w-3 h-3" />
                            {chef.emailVerified ? 'Email OTP Verified' : 'Pending OTP'}
                          </p>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-slate-800">
                        <div>
                          <p>{chef.currentWorkplace}</p>
                          <p className="text-[11px] text-slate-500 font-normal">
                            {[chef.city, chef.country].filter(Boolean).join(', ') || '—'}
                          </p>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="space-y-1.5">
                          <p className="text-xs font-mono font-semibold text-slate-800 tabular-nums">
                            {(chef.followersCount ?? 0).toLocaleString()} followers
                          </p>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={boostingChefId === chef.id}
                              onClick={() => void handleBoostChefFollowers(chef.id, 25)}
                              className="px-2 py-1 text-[11px] font-semibold rounded bg-[#0095F6]/10 text-[#0095F6] border border-[#0095F6]/30 hover:bg-[#0095F6]/20 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <UserPlus className="w-3 h-3" />
                              +25
                            </button>
                            <input
                              type="number"
                              min={1}
                              max={500000}
                              value={customFollowersVal}
                              onChange={(e) =>
                                setCustomFollowersById((prev) => ({
                                  ...prev,
                                  [chef.id]: e.target.value,
                                }))
                              }
                              aria-label={`Custom followers boost for ${chef.name}`}
                              className="w-16 px-1.5 py-1 text-[11px] font-mono border border-slate-300 rounded"
                            />
                            <button
                              type="button"
                              disabled={boostingChefId === chef.id}
                              onClick={() =>
                                void handleBoostChefFollowers(
                                  chef.id,
                                  Math.max(0, Number(customFollowersVal) || 0)
                                )
                              }
                              className="px-2 py-1 text-[11px] font-semibold rounded bg-slate-900 text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                            >
                              +Add
                            </button>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        <p>Reg: {formatIsoShort(chef.registeredAt)}</p>
                        <p>Login: {formatIsoShort(chef.lastLoginAt)}</p>
                        <p>Logins: {chef.loginCount ?? 1}</p>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onToggleChefVerified(chef.id)}
                            className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                              chef.verified
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border border-amber-200'
                            }`}
                          >
                            {chef.verified ? 'Verified' : 'Verify'}
                          </button>
                          <button
                            type="button"
                            onClick={() => openChefEditModal(chef)}
                            className="px-2.5 py-1 text-xs font-semibold rounded-md bg-white text-slate-800 border border-slate-300 hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            Edit Data
                          </button>
                          {!isSoleAdminRow && (
                            <>
                              {status !== 'active' ? (
                                <button
                                  type="button"
                                  disabled={isModBusy}
                                  onClick={() => void handleModerateChefStatus(chef, 'active')}
                                  className="px-2 py-1 text-[11px] font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                                >
                                  Restore
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    disabled={isModBusy}
                                    onClick={() => void handleModerateChefStatus(chef, 'restricted')}
                                    className="px-2 py-1 text-[11px] font-semibold rounded-md bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <ShieldAlert className="w-3 h-3" />
                                    Restrict
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isModBusy}
                                    onClick={() => void handleModerateChefStatus(chef, 'hidden')}
                                    className="px-2 py-1 text-[11px] font-semibold rounded-md bg-slate-100 text-slate-700 border border-slate-300 hover:bg-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <EyeOff className="w-3 h-3" />
                                    Hide
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isModBusy}
                                    onClick={() => void handleModerateChefStatus(chef, 'blocked')}
                                    className="px-2 py-1 text-[11px] font-semibold rounded-md bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  >
                                    <Ban className="w-3 h-3" />
                                    Block
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteModalError('');
                                  setDeletingChef(chef);
                                }}
                                aria-label={`Delete ${chef.name}`}
                                className="p-1.5 text-rose-600 hover:text-rose-800 hover:bg-rose-50 rounded-md cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
              </>
            );
          })()}

          <div className="px-5 py-3.5 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50/70">
            <p className="text-xs text-slate-600 tabular-nums">
              Page {adminPage.toLocaleString()} · Showing {filteredChefs.length} rows of{' '}
              {totalChefsCount.toLocaleString()} matching records
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={adminPage <= 1 || loading}
                onClick={() => onAdminQueryChange({ page: Math.max(1, adminPage - 1) })}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!adminHasMore || loading}
                onClick={() => onAdminQueryChange({ page: adminPage + 1 })}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-40"
              >
                Next Page
              </button>
            </div>
          </div>
        </div>
      )}

      {consoleTab === 'activity' && (
        <div className="space-y-6">
          {/* Activity Overview & Search */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-700" />
                  Member Activity, Declared Locations &amp; Public Communications
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Track online status, declared city/country, login frequency, public posts &amp; stories, and official admin outreach. Private 1-on-1 member messages remain end-to-end encrypted.
                </p>
              </div>
              <div className="relative w-full md:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={activitySearch}
                  onChange={(e) => setActivitySearch(e.target.value)}
                  placeholder="Filter by member, email, city, country, status..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {activityData && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                  <p className="text-[11px] text-emerald-800">Online Now</p>
                  <p className="font-mono text-lg font-semibold text-emerald-900 tabular-nums">
                    {activityData.summary.onlineNowCount}
                  </p>
                </div>
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                  <p className="text-[11px] text-amber-800">Below {activityData.minThresholdPct}%</p>
                  <p className="font-mono text-lg font-semibold text-amber-950 tabular-nums">
                    {activityData.summary.belowMinCount}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <p className="text-[11px] text-slate-600">Restricted</p>
                  <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {activityData.summary.restrictedCount}
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <p className="text-[11px] text-slate-600">Hidden</p>
                  <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {activityData.summary.hiddenCount}
                  </p>
                </div>
                <div className="bg-rose-50 border border-rose-200 rounded-lg p-3">
                  <p className="text-[11px] text-rose-800">Blocked</p>
                  <p className="font-mono text-lg font-semibold text-rose-900 tabular-nums">
                    {activityData.summary.blockedCount}
                  </p>
                </div>
                <div className="bg-orange-50 border border-orange-200 rounded-lg p-3">
                  <p className="text-[11px] text-[#C85814]">Posts / Stories</p>
                  <p className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {activityData.summary.totalUserPosts} / {activityData.summary.totalActiveStories}
                  </p>
                </div>
              </div>
            )}
          </div>

          {activityLoading && !activityData ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
              Loading member activity, declared locations, and public communications...
            </div>
          ) : activityData ? (
            <>
              {/* Member Activity & Location Table */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Member Sessions, Declared Locations &amp; Public Activity ({activityData.members.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                        <th className="py-2.5 px-4 font-semibold">Member</th>
                        <th className="py-2.5 px-4 font-semibold">Presence</th>
                        <th className="py-2.5 px-4 font-semibold">Declared Location</th>
                        <th className="py-2.5 px-4 font-semibold">Logins &amp; Last Seen</th>
                        <th className="py-2.5 px-4 font-semibold">Public Comms</th>
                        <th className="py-2.5 px-4 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {activityData.members.map((m) => (
                        <tr key={m.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <p className="font-semibold text-slate-900">{m.name}</p>
                            <p className="text-[11px] text-slate-600">{m.email || '—'}</p>
                            <p className="text-[11px] font-mono text-slate-500">{m.phone || '—'}</p>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {m.isOnline ? (
                              <span className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold">
                                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                Online Now
                              </span>
                            ) : (
                              <span className="text-slate-500">
                                {formatLastSeenLabel(m.lastActiveAtMs)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-start gap-1.5 text-slate-800">
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                              <div>
                                <p className="font-medium">
                                  {[m.city, m.country].filter(Boolean).join(', ') || 'Not specified'}
                                </p>
                                <p className="text-[11px] text-slate-500">{m.currentWorkplace || '—'}</p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 tabular-nums whitespace-nowrap text-slate-600">
                            <p className="font-mono font-semibold text-slate-900">
                              {m.loginCount} login{m.loginCount === 1 ? '' : 's'} · Profile {m.profilePct}%
                            </p>
                            <p className="text-[11px]">Last: {formatIsoShort(m.lastLoginAt)}</p>
                            <p className="text-[11px]">Reg: {formatIsoShort(m.registeredAt)}</p>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap text-slate-700">
                            {m.postsCount} posts · {m.storiesCount} stories · {m.commentsWrittenCount} comments
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded border ${
                                m.accountStatus === 'blocked'
                                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                                  : m.accountStatus === 'hidden'
                                  ? 'bg-slate-100 text-slate-700 border-slate-300'
                                  : m.accountStatus === 'restricted'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              }`}
                            >
                              {m.accountStatus}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Lower Two-Column Panel: Recent Public Posts & Official Admin Outreach Logs */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Recent Public Posts &amp; Stories ({activityData.recentPublicPosts.length + activityData.recentStories.length})
                  </h3>
                  <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                    {activityData.recentPublicPosts.map((p) => (
                      <div key={p.id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="font-semibold text-slate-900">{p.authorName}</span>
                          <span>{p.category} · {p.timestamp}</span>
                        </div>
                        <p className="text-xs font-medium text-slate-900 line-clamp-1">{p.title}</p>
                        <p className="text-[11px] font-mono text-slate-600">
                          {p.likes} likes · {p.shares} shares · {p.views} views · {p.commentsCount} comments
                        </p>
                      </div>
                    ))}
                    {activityData.recentStories.map((s) => (
                      <div key={s.id} className="p-3 rounded-lg bg-rose-50/50 border border-rose-200 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-rose-700">
                          <span className="font-semibold text-slate-900">{s.chefName}</span>
                          <span>24h Story · {s.timeAgo}</span>
                        </div>
                        <p className="text-xs font-medium text-slate-900 line-clamp-1">{s.title}</p>
                        <p className="text-[11px] font-mono text-slate-600">
                          {s.likes} likes · {s.views} views · {s.commentsCount} comments
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-900">
                      Official Admin Outreach Logs ({activityData.outreachLogs.length})
                    </h3>
                    <span className="text-[11px] text-slate-500">Sender: {SOLE_ADMIN_EMAIL}</span>
                  </div>
                  <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                    {activityData.outreachLogs.length === 0 ? (
                      <p className="text-xs text-slate-500 py-6 text-center">
                        No outreach reminders sent yet. Any login with &lt;{PROFILE_MINIMUM_COMPLETION_PCT}% completion triggers an automatic message from {SOLE_ADMIN_EMAIL}.
                      </p>
                    ) : (
                      activityData.outreachLogs.map((log) => (
                        <div key={log.id} className="p-3 rounded-lg bg-amber-50/60 border border-amber-200 space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold text-slate-900">To: {log.recipientName}</span>
                            <span className="text-slate-500">{formatIsoShort(log.createdAt)}</span>
                          </div>
                          <p className="text-xs text-slate-800">{log.text}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* Full User Data Editor Modal */}
      {editingChef && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Edit user data for ${editingChef.name}`}
        >
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl max-h-[90vh] overflow-y-auto shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Edit User Data — {editingChef.name}
                </h3>
                <p className="text-xs text-slate-500">
                  Update profile fields, contact details, verification, and account access status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingChef(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveChefEdit} className="p-5 space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Full Name *</span>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Email ID</span>
                  <input
                    type="email"
                    disabled={AUTHORIZED_ADMIN_EMAILS.has((editingChef.email || '').trim().toLowerCase())}
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-100"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Phone Number</span>
                  <input
                    type="text"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Role / Title</span>
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Workplace</span>
                  <input
                    type="text"
                    value={editWorkplace}
                    onChange={(e) => setEditWorkplace(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Experience Years</span>
                  <input
                    type="number"
                    min={0}
                    max={80}
                    value={editExperienceYears}
                    onChange={(e) => setEditExperienceYears(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">City</span>
                  <input
                    type="text"
                    value={editCity}
                    onChange={(e) => setEditCity(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Country</span>
                  <input
                    type="text"
                    value={editCountry}
                    onChange={(e) => setEditCountry(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Bio</span>
                <textarea
                  rows={3}
                  value={editBio}
                  onChange={(e) => setEditBio(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Account Moderation Status</span>
                  <select
                    disabled={AUTHORIZED_ADMIN_EMAILS.has((editingChef.email || '').trim().toLowerCase())}
                    value={editAccountStatus}
                    onChange={(e) => setEditAccountStatus(e.target.value as ChefAccountStatus)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  >
                    <option value="active">Active (Full Access)</option>
                    <option value="restricted">Restricted (Read-Only)</option>
                    <option value="hidden">Hidden (Unlisted)</option>
                    <option value="blocked">Blocked (Locked Out)</option>
                  </select>
                </label>

                <label className="flex items-center gap-2 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editVerified}
                    onChange={(e) => setEditVerified(e.target.checked)}
                    className="w-4 h-4 accent-emerald-600"
                  />
                  <span className="font-medium text-slate-800">Verified Chef Badge</span>
                </label>
              </div>

              {chefEditError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                  {chefEditError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setEditingChef(null)}
                  className="px-4 py-2 font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingChefEdit}
                  className="px-4 py-2 font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-60"
                >
                  {savingChefEdit ? 'Saving...' : 'Save User Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inline Delete User Confirmation Modal */}
      {deletingChef && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Delete ${deletingChef.name}`}
        >
          <div className="bg-white border border-rose-200 rounded-xl w-full max-w-md p-5 space-y-4 shadow-xl">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900">Delete Member Account?</h3>
              <p className="text-xs text-slate-600">
                Permanently remove <strong>{deletingChef.name}</strong> ({deletingChef.email || deletingChef.id}) from the Chefsbook registry and delete their posts &amp; stories? This action cannot be undone.
              </p>
            </div>
            {deleteModalError && (
              <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs font-medium text-rose-800">
                {deleteModalError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingChefBusy}
                onClick={() => {
                  setDeleteModalError('');
                  setDeletingChef(null);
                }}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingChefBusy}
                onClick={() => void handleConfirmDeleteChef()}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer disabled:opacity-60"
              >
                {deletingChefBusy ? 'Deleting...' : 'Delete User'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Inline Bulk Delete Selected Chefs Confirmation Modal */}
      {confirmBulkDeleteOpen && selectedChefIds.size > 0 && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Delete selected chefs"
        >
          <div className="bg-white border border-rose-200 rounded-xl w-full max-w-md p-5 space-y-4 shadow-xl">
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-slate-900">
                Delete {selectedChefIds.size.toLocaleString()} Selected Chef Account{selectedChefIds.size === 1 ? '' : 's'}?
              </h3>
              <p className="text-xs text-slate-600">
                This permanently removes the selected chef accounts from the Chefsbook registry and removes their posts and stories. Administrator accounts are protected and skipped automatically.
              </p>
            </div>
            {bulkDeleteModalError && (
              <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs font-medium text-rose-800">
                {bulkDeleteModalError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={bulkDeletingBusy}
                onClick={() => {
                  setBulkDeleteModalError('');
                  setConfirmBulkDeleteOpen(false);
                }}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={bulkDeletingBusy}
                onClick={() => void handleConfirmBulkDeleteChefs()}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer disabled:opacity-60"
              >
                {bulkDeletingBusy
                  ? 'Deleting Selected...'
                  : `Delete ${selectedChefIds.size.toLocaleString()} Chef${selectedChefIds.size === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
