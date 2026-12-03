import React, { useEffect, useState } from 'react';
import { Clock, ExternalLink, Globe, Plus, RefreshCw, Search, X } from 'lucide-react';
import { CulinaryJob, GroundingSource, JobTimeframe, LiveJobsSyncMeta } from '../types';

function safeExternalUrl(raw: string): string | undefined {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function formatCountdownMs(targetIso: string, nowMs: number): string {
  const diff = Math.max(0, new Date(targetIso).getTime() - nowMs);
  const totalSec = Math.floor(diff / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getJobHoursAgo(job: CulinaryJob): number {
  if (typeof job.postedHoursAgo === 'number' && Number.isFinite(job.postedHoursAgo)) {
    return job.postedHoursAgo;
  }
  const s = (job.postedDate || '').toLowerCase();
  if (s.includes('just now') || s.includes('min')) return 0.5;
  const hrMatch = s.match(/(\d+)\s*(hour|hr|h\b)/);
  if (hrMatch) return Number(hrMatch[1]);
  if (s.includes('today')) return 8;
  const dayMatch = s.match(/(\d+)\s*day/);
  if (dayMatch) return Number(dayMatch[1]) * 24;
  const weekMatch = s.match(/(\d+)\s*week/);
  if (weekMatch) return Number(weekMatch[1]) * 168;
  return 72;
}

interface JobsViewProps {
  jobs: CulinaryJob[];
  liveSources: GroundingSource[];
  liveSyncMeta: LiveJobsSyncMeta;
  onSyncLiveJobs: (region?: string, timeframe?: JobTimeframe) => void;
  onCreateJob: (job: CulinaryJob) => void;
}

export const JobsView: React.FC<JobsViewProps> = ({
  jobs,
  liveSources,
  liveSyncMeta,
  onSyncLiveJobs,
  onCreateJob,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('All');
  const [platformFilter, setPlatformFilter] = useState('All');
  const [timeframeFilter, setTimeframeFilter] = useState<JobTimeframe>(
    liveSyncMeta.timeframe || 'all'
  );
  const [regionInput, setRegionInput] = useState(liveSyncMeta.regionQuery || 'Global (Worldwide)');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [showShareModal, setShowShareModal] = useState(false);
  const [jobTitle, setJobTitle] = useState('');
  const [jobOrg, setJobOrg] = useState('');
  const [jobCity, setJobCity] = useState('Dubai');
  const [jobCountry, setJobCountry] = useState('UAE');
  const [jobSalary, setJobSalary] = useState('$4,000 – $5,200 / mo');
  const [jobPlatform, setJobPlatform] = useState('LinkedIn Jobs');
  const [jobUrl, setJobUrl] = useState('');
  const [jobDesc, setJobDesc] = useState('');

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const types = ['All', 'Full-Time', 'Contract', 'Private Household', 'Event Seasonal'];
  const platforms = [
    'All',
    'LinkedIn',
    'Hospitality',
    'Indeed',
    'CatererGlobal',
    'Naukri',
    'Glassdoor',
    'Chef Posts',
    'Other Boards',
  ];
  const timeframes: { id: JobTimeframe; label: string }[] = [
    { id: 'all', label: 'All Recent' },
    { id: 'hours', label: 'Last Hours (24h)' },
    { id: 'week', label: 'This Week (7d)' },
    { id: 'month', label: 'This Month (30d)' },
  ];

  const matchesPlatform = (job: CulinaryJob): boolean => {
    if (platformFilter === 'All') return true;
    const src = job.sourcePlatform.toLowerCase();
    if (platformFilter === 'Chef Posts') return !job.isLiveSynced;
    if (platformFilter === 'LinkedIn') return src.includes('linkedin');
    if (platformFilter === 'Hospitality') {
      return src.includes('hospitality') || src.includes('hosco') || src.includes('culinaryagents');
    }
    if (platformFilter === 'Indeed') return src.includes('indeed');
    if (platformFilter === 'CatererGlobal') return src.includes('caterer') || src.includes('caterglobal');
    if (platformFilter === 'Naukri') return src.includes('naukri');
    if (platformFilter === 'Glassdoor') return src.includes('glassdoor');
    return (
      !src.includes('linkedin') &&
      !src.includes('hospitality') &&
      !src.includes('hosco') &&
      !src.includes('culinaryagents') &&
      !src.includes('indeed') &&
      !src.includes('caterer') &&
      !src.includes('caterglobal') &&
      !src.includes('naukri') &&
      !src.includes('glassdoor')
    );
  };

  const filteredJobs = jobs
    .filter((job) => {
      const q = search.trim().toLowerCase();
      const matchQ =
        !q ||
        job.title.toLowerCase().includes(q) ||
        job.organization.toLowerCase().includes(q) ||
        job.city.toLowerCase().includes(q) ||
        job.country.toLowerCase().includes(q) ||
        job.cuisineFocus.toLowerCase().includes(q);
      const matchType = typeFilter === 'All' || job.employmentType === typeFilter;
      const hours = getJobHoursAgo(job);
      const matchTime =
        timeframeFilter === 'all' ||
        (timeframeFilter === 'hours' && hours <= 24) ||
        (timeframeFilter === 'week' && hours <= 168) ||
        (timeframeFilter === 'month' && hours <= 720);
      return matchQ && matchType && matchesPlatform(job) && matchTime;
    })
    .sort((a, b) => getJobHoursAgo(a) - getJobHoursAgo(b));

  const handleShareJobSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validUrl = safeExternalUrl(jobUrl);
    if (!jobTitle.trim() || !jobOrg.trim() || !validUrl) return;
    onCreateJob({
      id: `JOB-${Math.floor(400 + Math.random() * 590)}`,
      title: jobTitle.trim(),
      organization: jobOrg.trim(),
      city: jobCity.trim() || 'Global',
      country: jobCountry.trim() || 'International',
      employmentType: 'Full-Time',
      cuisineFocus: 'Culinary & Hospitality',
      salaryRangeUsd: jobSalary.trim() || 'Competitive',
      postedDate: 'Just now',
      postedHoursAgo: 0,
      recencyBucket: 'hours',
      applicantsCount: 0,
      status: 'Open',
      description: jobDesc.trim() || 'Shared culinary opportunity with original advertisement link.',
      requirements: ['Verified culinary experience', 'Apply via original job ad link'],
      originalAdUrl: validUrl,
      sourcePlatform: jobPlatform.trim() || 'Chefsbook Chef Post',
      isLiveSynced: false,
      fetchedAt: new Date().toISOString(),
    });
    setJobTitle('');
    setJobOrg('');
    setJobUrl('');
    setJobDesc('');
    setShowShareModal(false);
  };

  const nextCountdown = formatCountdownMs(liveSyncMeta.nextSyncAt, nowMs);
  const lastSyncLabel = liveSyncMeta.lastSyncedAt
    ? new Date(liveSyncMeta.lastSyncedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Syncing recent roles...';

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">
            Chef Uploads &amp; Live Web Aggregator · Sorted Most Recent First
          </p>
          <h1 className="font-editorial text-4xl text-slate-900 mt-1">
            Culinary Jobs &amp; Original Ad Links
          </h1>
          <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
            Displays vacancies posted by chefs alongside automatic live updates across LinkedIn,
            Hospitality, Indeed, CatererGlobal, Naukri, Glassdoor, and global boards.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowShareModal(true)}
          className="px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          Post Job Vacancy
        </button>
      </div>

      {/* Live 10-Min Auto-Crawler Control Strip */}
      <div className="border border-slate-200 rounded-xl bg-slate-50 p-5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
                <Globe className="w-4 h-4 text-[#E86F24]" />
                Auto-Updating Global Job Radar (Every 10 min)
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">Last synced: {lastSyncLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#C85814] font-semibold">
                Next auto-refresh: {nextCountdown}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Monitoring LinkedIn, HospitalityOnline, Indeed, CatererGlobal, Naukri, Glassdoor &amp;
              global job sites ({liveSyncMeta.regionQuery}).
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSyncLiveJobs(regionInput, timeframeFilter);
            }}
            className="flex flex-wrap items-center gap-2.5"
          >
            <select
              aria-label="Target job region"
              value={regionInput}
              onChange={(e) => {
                setRegionInput(e.target.value);
                onSyncLiveJobs(e.target.value, timeframeFilter);
              }}
              className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white"
            >
              <option value="Global (Worldwide)">Global (Worldwide)</option>
              <option value="Dubai, Riyadh & MENA">Dubai, Riyadh &amp; MENA</option>
              <option value="India, Mumbai, Delhi & Bengaluru">India (Naukri &amp; Hospitality)</option>
              <option value="Paris, Milan & Mediterranean">Paris, Milan &amp; Mediterranean</option>
              <option value="London, Paris & Europe">London, Paris &amp; Europe</option>
              <option value="New York, Miami & North America">New York &amp; North America</option>
              <option value="Tokyo, Singapore & Asia-Pacific">Tokyo, Singapore &amp; APAC</option>
            </select>
            <button
              type="submit"
              disabled={liveSyncMeta.isSyncing}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${liveSyncMeta.isSyncing ? 'animate-spin' : ''}`}
              />
              {liveSyncMeta.isSyncing ? 'Fetching Latest Jobs...' : 'Fetch Recent Jobs Now'}
            </button>
          </form>
        </div>

        {liveSyncMeta.error && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
            Live web sync notice: {liveSyncMeta.error}
          </div>
        )}
      </div>

      {/* Filters: Search + Time Posted (Hours/Week/Month) + Type + Source Platform */}
      <div className="space-y-3">
        <div className="flex flex-col lg:flex-row gap-4 items-stretch lg:items-center justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search role, restaurant/hotel, city, or country..."
              className="w-full pl-10 pr-4 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 mr-1">
              <Clock className="w-3.5 h-3.5 text-[#E86F24]" />
              Posted:
            </span>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {timeframes.map((tf) => (
                <button
                  key={tf.id}
                  type="button"
                  onClick={() => {
                    setTimeframeFilter(tf.id);
                    onSyncLiveJobs(regionInput, tf.id);
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                    timeframeFilter === tf.id
                      ? 'bg-[#E86F24] text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 font-medium">Source Website:</span>
            {platforms.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPlatformFilter(p)}
                className={`px-2.5 py-1 rounded-md border cursor-pointer ${
                  platformFilter === p
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {types.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  typeFilter === t ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Jobs List */}
      <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white">
        {filteredJobs.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 space-y-2">
            <p>No vacancies matched this recency or platform filter.</p>
            <button
              type="button"
              onClick={() => {
                setTimeframeFilter('all');
                setPlatformFilter('All');
                setTypeFilter('All');
                setSearch('');
              }}
              className="text-xs font-semibold text-[#C85814] underline cursor-pointer"
            >
              Reset all filters
            </button>
          </div>
        ) : (
          filteredJobs.map((job) => {
            const safeHref = safeExternalUrl(job.originalAdUrl);
            return (
              <div
                key={job.id}
                className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6"
              >
                <div className="space-y-2 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
                    <span className="font-semibold text-slate-900">{job.organization}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {job.city}, {job.country}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{job.employmentType}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[#C85814]">Source: {job.sourcePlatform}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-emerald-700">Posted {job.postedDate}</span>
                  </div>
                  <h2 className="font-editorial text-2xl font-semibold text-slate-900">
                    {job.title}
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">{job.description}</p>
                  <p className="text-xs text-slate-500">
                    <span className="font-semibold text-slate-800">Requirements: </span>
                    {job.requirements.join(' · ')}
                  </p>
                </div>

                <div className="flex flex-col items-start lg:items-end justify-between gap-3 shrink-0">
                  <div className="text-left lg:text-right">
                    <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {job.salaryRangeUsd}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {job.isLiveSynced ? 'Live Auto-Fetched Vacancy' : 'Chef Network Vacancy'}
                    </p>
                  </div>
                  {safeHref && (
                    <a
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-5 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      Open Original Ad
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {liveSources.length > 0 && (
        <div className="border border-slate-200 rounded-xl p-5 bg-white space-y-3">
          <p className="text-xs font-semibold text-slate-900">
            Verified Live Search Sources ({liveSources.length})
          </p>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
            {liveSources.map((src) => {
              const safeHref = safeExternalUrl(src.url);
              if (!safeHref) return null;
              return (
                <a
                  key={safeHref}
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[#C85814] hover:text-slate-900 underline underline-offset-4"
                >
                  {src.title}
                  <ExternalLink className="w-3 h-3" />
                </a>
              );
            })}
          </div>
        </div>
      )}

      {showShareModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleShareJobSubmit}
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-editorial text-2xl text-slate-900">
                Post Chef Job Vacancy
              </h3>
              <button
                type="button"
                onClick={() => setShowShareModal(false)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Job Title</span>
                <input
                  type="text"
                  required
                  value={jobTitle}
                  onChange={(e) => setJobTitle(e.target.value)}
                  placeholder="e.g. Executive Sous Chef"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Employer / Hotel</span>
                <input
                  type="text"
                  required
                  value={jobOrg}
                  onChange={(e) => setJobOrg(e.target.value)}
                  placeholder="e.g. Mandarin Oriental"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">City</span>
                <input
                  type="text"
                  value={jobCity}
                  onChange={(e) => setJobCity(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Country</span>
                <input
                  type="text"
                  value={jobCountry}
                  onChange={(e) => setJobCountry(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Source Platform</span>
                <input
                  type="text"
                  value={jobPlatform}
                  onChange={(e) => setJobPlatform(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Compensation</span>
                <input
                  type="text"
                  value={jobSalary}
                  onChange={(e) => setJobSalary(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Original Job Ad URL</span>
                <input
                  type="url"
                  required
                  value={jobUrl}
                  onChange={(e) => setJobUrl(e.target.value)}
                  placeholder="https://www.linkedin.com/jobs/..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Summary</span>
              <textarea
                rows={2}
                value={jobDesc}
                onChange={(e) => setJobDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowShareModal(false)}
                className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
              >
                Publish Job
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
