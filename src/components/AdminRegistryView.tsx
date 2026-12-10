import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Flame,
  Heart,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  UserPlus,
  Users,
} from 'lucide-react';
import { Chef, ChefStory, CommunityGroup, CommunityPost, CulinaryJob } from '../types';
import { formatStoryTimeRemaining } from '../utils/presence';
import {
  computeChefProfileCompleteness,
  PROFILE_MINIMUM_COMPLETION_PCT,
} from '../utils/profileCompleteness';
import { ResilientImage } from './ResilientImage';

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
  onRefreshDatabase: () => void;
  onToggleChefVerified: (chefId: string) => void;
  onSelectChef: (chef: Chef) => void;
  onPostBoosted?: (post: CommunityPost) => void;
  onBulkBoosted?: () => void;
  onStoryBoosted?: (story: ChefStory) => void;
  onBulkStoriesBoosted?: () => void;
  onFollowersBoosted?: (chefs: Chef[]) => void;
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
  onSelectChef,
  onPostBoosted,
  onBulkBoosted,
  onStoryBoosted,
  onBulkStoriesBoosted,
  onFollowersBoosted,
  onBackToApp,
}) => {
  // Active console tab: Posts/Reels Boost, Stories/Status Boost, or Verified Chefs
  const [consoleTab, setConsoleTab] = useState<'boost' | 'stories' | 'chefs'>('boost');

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
  const [bulkViewsAdd, setBulkViewsAdd] = useState(1000);
  const [bulkAlgoAdd, setBulkAlgoAdd] = useState(250);
  const [bulkFeatured, setBulkFeatured] = useState(true);
  const [boostNotice, setBoostNotice] = useState<string>('');
  const [commentAuthorByPost, setCommentAuthorByPost] = useState<Record<string, string>>({});
  const [commentTextByPost, setCommentTextByPost] = useState<Record<string, string>>({});
  const [boostingChefId, setBoostingChefId] = useState<string | null>(null);
  const [notifyingIncomplete, setNotifyingIncomplete] = useState(false);
  const [incompleteOutreachMsg, setIncompleteOutreachMsg] = useState('');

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
          `Boosted ${Number(data.updatedCount || boostPosts.length).toLocaleString()} posts across Likes, Views, and Algorithm Rank.`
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
    setBoostingChefId(chefId);
    try {
      const res = await fetch(`/api/admin/chefs/${encodeURIComponent(chefId)}/followers-boost`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ addFollowers }),
      });
      const data = await parseJsonSafely(res);
      if (res.ok) {
        onRefreshDatabase();
        if (Array.isArray(data.chefs)) {
          onFollowersBoosted?.(data.chefs as Chef[]);
        }
        setBoostNotice(`Added +${addFollowers} followers to chef profile.`);
      }
    } catch {
      // ignore transient error
    } finally {
      setBoostingChefId(null);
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
            `Sent direct message + notification to ${sentCount} chef${sentCount === 1 ? '' : 's'} below ${PROFILE_MINIMUM_COMPLETION_PCT}% profile completion (skipped ${skippedAbove} chef${skippedAbove === 1 ? '' : 's'} already >= ${PROFILE_MINIMUM_COMPLETION_PCT}%).`
          );
        } else {
          setBoostNotice(
            `Found ${totalBelow} chef${totalBelow === 1 ? '' : 's'} below ${PROFILE_MINIMUM_COMPLETION_PCT}% (already notified earlier; skipped ${skippedAbove} chef${skippedAbove === 1 ? '' : 's'} >= ${PROFILE_MINIMUM_COMPLETION_PCT}%). Click "Resend to All <30%" to send another reminder.`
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
                ? 'Sign in with your Chefsbook Admin email ID and password to access Boost Controls and chef records.'
                : authView === 'forgot-email'
                ? 'Enter your previous or registered Admin email ID to receive a 6-digit Email OTP.'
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
                    placeholder="admin@chefsbook.com"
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

  const handleExportCsv = () => {
    const header =
      'Chef ID,Full Name,Phone Number,Email,Email OTP Verified,Current Workplace,Title,City,Country,Experience Years,Specialties,Registered At,Last Login,Status\n';
    const rows = filteredChefs
      .map(
        (c) =>
          `${c.id},"${c.name.replace(/"/g, '""')}","${c.phone}","${c.email}",${
            c.emailVerified ? 'Verified' : 'Pending'
          },"${c.currentWorkplace.replace(/"/g, '""')}","${c.title.replace(/"/g, '""')}","${
            c.city
          }","${c.country}",${c.experienceYears},"${c.cuisines.join('; ').replace(/"/g, '""')}",${
            c.registeredAt || ''
          },${c.lastLoginAt || ''},${c.verified ? 'Verified' : 'Pending'}`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chefsbook-database-page-${adminPage}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6 sm:space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">
            Chefsbook Admin Console · Signed in as {adminEmail}
          </p>
          <h1 className="font-editorial text-3xl sm:text-4xl text-slate-900 mt-1">
            Boost Engine, Algorithm &amp; Chef Registry
          </h1>
          <p className="text-sm text-slate-600 mt-1.5">
            Boost Likes, Views, Comments, Followers, and Facebook/Instagram EdgeRank algorithm priority across all posts and chef reels.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={loading || boostLoading || storiesLoading}
            onClick={() => {
              onRefreshDatabase();
              void fetchBoostPosts();
              void fetchBoostStories();
            }}
            className="px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading || boostLoading || storiesLoading ? 'animate-spin' : ''}`}
            />
            Refresh Console
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-2 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Export Chefs CSV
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
          Verified Chefs &amp; Followers ({registeredChefsCount.toLocaleString()})
        </button>
      </div>

      {boostNotice && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-900 flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-700 shrink-0" />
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
                  Apply instant Likes, Views, Algorithm Rank weight, and Featured placement across all posts matching your current filter below.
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

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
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
                  placeholder="Search by chef (e.g. Supritam Basu) or title..."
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
                const isSupritam = post.authorName.toLowerCase().includes('supritam');
                const busy = boostingPostId === post.id;
                const commentAuthor =
                  commentAuthorByPost[post.id] ?? 'Supritam Basu';
                const commentText = commentTextByPost[post.id] ?? '';

                return (
                  <article
                    key={post.id}
                    className={`bg-white border rounded-xl p-4 sm:p-5 space-y-4 ${
                      isSupritam || post.isUserPost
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
                            {(post.isUserPost || isSupritam) && (
                              <span className="px-2 py-0.5 text-[10px] font-semibold bg-orange-100 text-[#C85814] rounded">
                                {isSupritam ? 'Supritam Basu · Chef Upload' : 'Chef Upload'}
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
                      <div className="grid grid-cols-4 sm:flex sm:items-center gap-2 sm:gap-3 shrink-0 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-center">
                        <div>
                          <p className="text-[10px] text-slate-500">Likes</p>
                          <p className="font-mono text-xs font-semibold text-rose-700 tabular-nums">
                            {post.likes.toLocaleString()}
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

                    {/* One-Click Boost Controls */}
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
                            { addViews: 2500, addBoostScore: 120 },
                            `Added +2,500 views on "${post.title.slice(0, 28)}"`
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        +2,500 Views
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
                const commentAuthor = storyCommentAuthorById[story.id] ?? 'Supritam Basu';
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
        /* Searchable Verified Chefs Data & Follower Boost Table */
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

          {/* Targeted <30% Profile Completion Outreach */}
          {(() => {
            const below30Count = filteredChefs.filter(
              (c) => computeChefProfileCompleteness(c).percentage < PROFILE_MINIMUM_COMPLETION_PCT
            ).length;
            return (
              <div className="px-5 py-4 bg-amber-50/70 border-b border-amber-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-[#E86F24] shrink-0" />
                    Profile Visibility Outreach — Only Chefs Under {PROFILE_MINIMUM_COMPLETION_PCT}% ({below30Count} on this page)
                  </p>
                  <p className="text-[11px] text-amber-900/80">
                    Sends both a direct message and a push/in-app notification prompting incomplete profiles (&lt; {PROFILE_MINIMUM_COMPLETION_PCT}%) to update &amp; boost for higher visibility. Chefs &ge; {PROFILE_MINIMUM_COMPLETION_PCT}% are excluded automatically.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                  <input
                    type="text"
                    value={incompleteOutreachMsg}
                    onChange={(e) => setIncompleteOutreachMsg(e.target.value)}
                    placeholder="Optional custom message (or use default visibility alert)..."
                    className="px-3 py-2 text-xs bg-white border border-amber-300 rounded-lg sm:w-64"
                  />
                  <button
                    type="button"
                    disabled={notifyingIncomplete}
                    onClick={() => void handleNotifyIncompleteChefs(false)}
                    className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {notifyingIncomplete ? 'Sending...' : 'Notify Unmessaged (<30%)'}
                  </button>
                  <button
                    type="button"
                    disabled={notifyingIncomplete}
                    onClick={() => void handleNotifyIncompleteChefs(true)}
                    className="min-h-[38px] px-3.5 py-2 text-xs font-semibold text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    Resend to All (&lt;30%)
                  </button>
                </div>
              </div>
            );
          })()}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                  <th className="py-3 px-4 font-semibold">Full Name &amp; Role</th>
                  <th className="py-3 px-4 font-semibold">Profile %</th>
                  <th className="py-3 px-4 font-semibold">Phone Number</th>
                  <th className="py-3 px-4 font-semibold">Verified Email</th>
                  <th className="py-3 px-4 font-semibold">Current Workplace</th>
                  <th className="py-3 px-4 font-semibold">Followers</th>
                  <th className="py-3 px-4 font-semibold">Registered / Last Login</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredChefs.map((chef) => (
                  <tr key={chef.id} className="hover:bg-slate-50/70">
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
                          <p className="font-semibold text-slate-900 group-hover:text-[#C85814]">
                            {chef.name}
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
                          <div className="flex flex-col gap-1 w-20">
                            <span
                              className={`text-xs font-mono font-semibold tabular-nums ${
                                belowMin ? 'text-rose-700' : 'text-emerald-700'
                              }`}
                            >
                              {pct}% {belowMin ? '(<30%)' : ''}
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
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                      {chef.phone || '—'}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">
                      <div className="space-y-0.5">
                        <p className="font-medium text-slate-900">{chef.email || '—'}</p>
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
                          {chef.city}, {chef.country}
                        </p>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs font-mono font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                      {(chef.followersCount ?? 0).toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                      <p>Reg: {formatIsoShort(chef.registeredAt)}</p>
                      <p>Login: {formatIsoShort(chef.lastLoginAt)}</p>
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          disabled={boostingChefId === chef.id}
                          onClick={() => void handleBoostChefFollowers(chef.id, 25)}
                          className="px-2.5 py-1 text-xs font-semibold rounded-md bg-[#0095F6]/10 text-[#0095F6] border border-[#0095F6]/30 hover:bg-[#0095F6]/20 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <UserPlus className="w-3 h-3" />
                          +25 Followers
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleChefVerified(chef.id)}
                          className={`px-3 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                            chef.verified
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}
                        >
                          {chef.verified ? 'Verified' : 'Verify'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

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
    </main>
  );
};
