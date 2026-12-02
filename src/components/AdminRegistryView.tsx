import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { Chef, CommunityGroup, CulinaryJob } from '../types';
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

export const AdminRegistryView: React.FC<AdminRegistryViewProps> = ({
  adminToken,
  adminEmail,
  chefs,
  totalChefsCount,
  registeredChefsCount,
  emailVerifiedCount,
  adminPage,
  adminHasMore,
  adminScope,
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
}) => {

  // Admin Login & Forgot/Reset Password with Email OTP state
  const [authView, setAuthView] = useState<'login' | 'forgot-email' | 'forgot-reset'>('login');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [resetEmail, setResetEmail] = useState('');
  const [resetOtp, setResetOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [deliveryMode, setDeliveryMode] = useState<'smtp' | 'preview'>('smtp');
  const [previewOtpNotice, setPreviewOtpNotice] = useState<string | null>(null);
  const [smtpWarning, setSmtpWarning] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldownSec]);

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
      setDeliveryMode(data.deliveryMode === 'smtp' ? 'smtp' : 'preview');
      setPreviewOtpNotice(typeof data.previewOtp === 'string' ? data.previewOtp : null);
      setSmtpWarning(typeof data.smtpWarning === 'string' ? data.smtpWarning : null);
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
                ? 'Sign in with your Chefsbook Admin email ID and password to access verified chef records.'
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

              {deliveryMode === 'smtp' ? (
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <span>
                    A 6-digit password reset OTP was sent to <strong>{resetEmail}</strong>.
                  </span>
                </div>
              ) : (
                previewOtpNotice && (
                  <div className="p-3 rounded-lg bg-orange-50 border border-orange-200 space-y-1">
                    {smtpWarning && <p className="text-[11px] text-amber-900">{smtpWarning}</p>}
                    <p className="text-xs text-slate-700">
                      Reset OTP for {resetEmail}:{' '}
                      <span className="font-mono font-bold text-[#C85814] tracking-widest">
                        {previewOtpNotice}
                      </span>
                    </p>
                  </div>
                )
              )}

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
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">
            Chefsbook Admin Console · Signed in as {adminEmail}
          </p>
          <h1 className="font-editorial text-4xl text-slate-900 mt-1">
            Global Chef Data Registry
          </h1>
          <p className="text-sm text-slate-600 mt-1.5">
            Complete verified records of registered chefs across 64 distributed shards: full name,
            phone number, OTP-verified email, workplace, title, and timestamps.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={onRefreshDatabase}
            className="px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Database
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-2 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Export Current Page CSV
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
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Global Indexed Chefs</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {totalChefsCount.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Direct Signups / Verified</p>
          <p className="font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {registeredChefsCount.toLocaleString()} ({emailVerifiedCount.toLocaleString()} OTP)
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Communities &amp; Feed Posts</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {communities.length} / {totalFeedPosts.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Active Global Jobs</p>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {jobs.length}
          </p>
        </div>
      </div>

      {/* Searchable All Chefs Data Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-900 tabular-nums">
              Chef Database Records ({totalChefsCount.toLocaleString()})
            </h2>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => onAdminQueryChange({ scope: 'registered', page: 1 })}
                className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                  adminScope === 'registered'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Direct Signups ({registeredChefsCount})
              </button>
              <button
                type="button"
                onClick={() => onAdminQueryChange({ scope: 'all', page: 1 })}
                className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                  adminScope === 'all'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Full Network (1M+)
              </button>
            </div>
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

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                <th className="py-3 px-4 font-semibold">Full Name &amp; Role</th>
                <th className="py-3 px-4 font-semibold">Phone Number</th>
                <th className="py-3 px-4 font-semibold">Verified Email</th>
                <th className="py-3 px-4 font-semibold">Current Workplace</th>
                <th className="py-3 px-4 font-semibold">Location &amp; Exp</th>
                <th className="py-3 px-4 font-semibold">Registered / Last Login</th>
                <th className="py-3 px-4 font-semibold text-right">Status</th>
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
                        {chef.cuisines.join(' · ')}
                      </p>
                    </div>
                  </td>
                  <td className="py-3.5 px-4 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                    {chef.city}, {chef.country} · {chef.experienceYears} yrs exp
                  </td>
                  <td className="py-3.5 px-4 text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                    <p>Reg: {formatIsoShort(chef.registeredAt)}</p>
                    <p>Login: {formatIsoShort(chef.lastLoginAt)}</p>
                  </td>
                  <td className="py-3.5 px-4 text-right">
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
    </main>
  );
};
