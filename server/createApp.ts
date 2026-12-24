import 'dotenv/config';
import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import net from 'net';
import path from 'path';
import express from 'express';
import { GoogleGenAI } from '@google/genai';
import type { Chef, CommunityPost, CulinaryJob, GroundingSource, JobTimeframe } from '../src/types.ts';
import { upgradeImageUrlToHd } from '../src/utils/hdImageUrl.ts';
import { computeChefProfileCompleteness, PROFILE_MINIMUM_COMPLETION_PCT } from '../src/utils/profileCompleteness.ts';
import { extractFirstSafeHttpUrl, sanitizeHttpUrl } from '../src/utils/safeLinks.ts';
import {
  adminBulkDeleteChefsInDb,
  adminDeleteChefInDb,
  adminUpdateChefInDb,
  applyFollowerBoostsMapFromCloud,
  authenticateWithFirebaseGoogle,
  boostChefFollowersInDb,
  completeChefProfileInDb,
  createChefRecordInDb,
  exportAllChefEmailRecords,
  findChefById,
  getAllChefsAdmin,
  getAllRegisteredChefIds,
  getChefPresenceSnapshot,
  getDeletedChefIds,
  getFollowCountsForChefId,
  getFollowerIdsForChef,
  getFollowingIdsForChef,
  getFollowSummaryForChef,
  getHiddenOrBlockedChefIds,
  getPublicChefs,
  getRegisteredChefCount,
  getRegisteredChefEmailsForIds,
  getSmtpDiagnostics,
  getSmtpStatus,
  hydrateChefFollowerBoostFromFirestoreRest,
  isChefRestricted,
  isValidE2EEPublicKeyJwk,
  issueEmailOtp,
  markChefPresenceOnline,
  mergeCloudChefIntoDb,
  moderateChefAccountInDb,
  queryChefsPaginated,
  REMEMBER_SESSION_MAX_AGE_SEC,
  resolveChefAvatarFile,
  resolveChefVideoFile,
  saveChefE2EEPublicKeyInDb,
  saveUploadedChefVideo,
  syncDeletedChefTombstonesFromCloud,
  syncDeletedChefsFromFirestoreRest,
  syncFollowerBoostToFirestoreRest,
  toggleChefVerifiedInDb,
  toggleFollowChefInDb,
  updateChefProfileInDb,
  verifyEmailOtpAndAuthenticate,
  verifySessionToken,
  verifySessionTokenWithMeta,
} from './chefStore.ts';
import {
  issueAdminResetOtp,
  loginAdmin,
  resetAdminPasswordWithOtp,
  SOLE_ADMIN_EMAIL,
  verifyAdminToken,
} from './adminAuth.ts';
import {
  fetchAllrecipesRecipeDetail,
  getExternalFeeds,
  getFreshReelsStream,
  pushLiveSocialAndMediaStories,
  syncAllExternalFeeds,
  syncBooksFeed,
  syncMediaFeed,
  syncRecipesFeed,
  syncReelsFeed,
  syncSocialCommunityFeeds,
  syncVideosFeed,
  triggerSocialFeedBackgroundRefresh,
} from './contentSync.ts';
import {
  getAdminOutreachLogs,
  getMessageThreadsForChef,
  getNotificationsForChef,
  markNotificationsReadInDb,
  markThreadReadInDb,
  notifyIncompleteProfilesUnder30Pct,
  pushChefNotification,
  sendDirectMessageInDb,
  sendLoginProfileCompletionReminder,
} from './notificationsStore.ts';
import {
  getSubscribedChefIds,
  getSubscriptionCountForChef,
  getVapidPublicKey,
  removePushSubscription,
  renewPushSubscription,
  savePushSubscriptionForChef,
  sendWebPushToRecipients,
} from './pushService.ts';
import {
  getGrondaSyncStatus,
  hydrateGrondaChefDetailOnDemand,
  initGrondaFromCache,
  syncGrondaChefsAndFeeds,
} from './grondaSync.ts';
import {
  getExternalCreatorsSyncStatus,
  hydrateExternalChefDetailOnDemand,
  initExternalCreatorsFromCache,
  syncExternalCreatorsAndFeeds,
} from './externalCreatorsSync.ts';
import {
  getDirectorySourcesStatus,
  hydrateDirectorySourceChefOnDemand,
  initDirectorySourcesFromCache,
  syncNewDirectorySourcesAndWorks,
} from './directorySourcesSync.ts';
import { registerSeoRoutes } from './seo.ts';
import {
  addUserCommunityPost,
  adminBoostMultiplePosts,
  adminBoostPost,
  chefsbookLoadRouterMiddleware,
  DEFAULT_COMMUNITIES,
  deletePostsByAuthorIdsInDb,
  deleteUserCommunityPost,
  getScaleTopologyReport,
  getUserCommunityPostById,
  getUserUploadedPosts,
  mergeCloudPostsIntoDb,
  mutateCommunityPost,
  queryAllPostsForAdmin,
  queryChefProfilePosts,
  queryCommunityFeed,
  registerDeletedAuthorIdsProvider,
  registerHiddenAuthorIdsProvider,
  resolveFeedMediaFile,
  sendCompressedJson,
  syncChefAvatarInFeedStore,
  updateUserCommunityPost,
} from './scaleEngine.ts';
import {
  addChefStoryInDb,
  adminBoostChefStoryInDb,
  adminBulkBoostChefStoriesInDb,
  deleteChefStoryInDb,
  deleteStoriesByChefIdsInDb,
  getActiveChefStories,
  mergeCloudStoriesIntoDb,
  mutateChefStoryInDb,
  queryAllStoriesForAdmin,
  registerDeletedStoryChefIdsProvider,
  registerHiddenStoryChefIdsProvider,
} from './storiesStore.ts';

const SYNC_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const MANUAL_COOLDOWN_MS = 10 * 1000;

interface LiveJobsState {
  jobs: CulinaryJob[];
  sources: GroundingSource[];
  lastSyncedAt: string | null;
  nextSyncAt: string;
  isSyncing: boolean;
  error: string | null;
  lastRegionQuery: string;
  timeframe: JobTimeframe;
}

const state: LiveJobsState = {
  jobs: [],
  sources: [],
  lastSyncedAt: null,
  nextSyncAt: new Date(Date.now() + SYNC_INTERVAL_MS).toISOString(),
  isSyncing: false,
  error: null,
  lastRegionQuery: 'Global (Worldwide)',
  timeframe: 'all',
};

export function getCachedLiveJobs(): CulinaryJob[] {
  return state.jobs;
}

let syncInFlight: Promise<LiveJobsState> | null = null;
let lastManualTriggerMs = 0;
let lastAttemptMs = 0;

function formatSyncError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('quota')) {
    return 'Live web search rate/quota limit reached. Please check your Gemini API billing or quota in Settings > Secrets, or wait for the next 10-minute refresh.';
  }
  if (raw.includes('403') || raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID')) {
    return 'Gemini API key permission or validation failed. Please verify GEMINI_API_KEY in Settings > Secrets.';
  }
  return raw.slice(0, 240) || 'Unable to fetch live culinary jobs right now.';
}

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function cleanText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen) || fallback;
}

function normalizeEmploymentType(raw: unknown): CulinaryJob['employmentType'] {
  const val = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (val.includes('private') || val.includes('estate') || val.includes('household')) {
    return 'Private Household';
  }
  if (val.includes('contract') || val.includes('freelance')) return 'Contract';
  if (val.includes('season') || val.includes('event') || val.includes('temporary')) {
    return 'Event Seasonal';
  }
  return 'Full-Time';
}

function extractJsonArray(text: string): Record<string, unknown>[] {
  const stripped = text
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  const start = stripped.indexOf('[');
  const end = stripped.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Could not parse structured job array from live search response.');
  }
  const slice = stripped.slice(start, end + 1);
  const parsed = JSON.parse(slice);
  if (!Array.isArray(parsed)) {
    throw new Error('Live search response did not return an array of jobs.');
  }
  return parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
}

function inferPlatformFromUrl(url: string, fallbackPlatform: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes('linkedin')) return 'LinkedIn Jobs';
    if (host.includes('instagram')) return 'Instagram Hospitality';
    if (host.includes('facebook')) return 'Facebook Jobs';
    if (host.includes('indeed')) return 'Indeed';
    if (host.includes('culinaryagents')) return 'CulinaryAgents';
    if (host.includes('hospitalityonline')) return 'HospitalityOnline';
    if (host.includes('catererglobal') || host.includes('caterer.com') || host.includes('caterglobal')) {
      return 'CatererGlobal';
    }
    if (host.includes('naukrigulf')) return 'NaukriGulf';
    if (host.includes('naukri')) return 'Naukri';
    if (host.includes('hosco')) return 'Hosco Hospitality';
    if (host.includes('glassdoor')) return 'Glassdoor';
    if (host.includes('ziprecruiter')) return 'ZipRecruiter';
    if (host.includes('bayt')) return 'Bayt.com';
    if (host.includes('gulftalent')) return 'GulfTalent';
    return fallbackPlatform || host.replace(/^www\./, '');
  } catch {
    return fallbackPlatform || 'Global Web Job Board';
  }
}

function inferHoursAgo(postedDate: string, rawHours: unknown, idx: number): number {
  const num = Number(rawHours);
  if (Number.isFinite(num) && num >= 0 && num <= 720) {
    return Math.round(num);
  }
  const s = postedDate.toLowerCase();
  const hrMatch = s.match(/(\d+)\s*(hour|hr|h\b)/);
  if (hrMatch) return Math.min(24, Number(hrMatch[1]));
  const minMatch = s.match(/(\d+)\s*(min|m\b)/);
  if (minMatch) return 1;
  if (s.includes('just now') || s.includes('today')) return 4 + idx;
  const dayMatch = s.match(/(\d+)\s*day/);
  if (dayMatch) return Number(dayMatch[1]) * 24;
  const weekMatch = s.match(/(\d+)\s*week/);
  if (weekMatch) return Number(weekMatch[1]) * 168;
  return 18 + idx * 12;
}

function computeRecencyBucket(hoursAgo: number): 'hours' | 'week' | 'month' {
  if (hoursAgo <= 24) return 'hours';
  if (hoursAgo <= 168) return 'week';
  return 'month';
}

function normalizeTimeframe(raw: unknown): JobTimeframe {
  if (raw === 'hours' || raw === 'week' || raw === 'month') return raw;
  return 'all';
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatRelativeHoursAgo(hoursAgo: number): string {
  if (hoursAgo <= 1) return '1 hour ago';
  if (hoursAgo < 24) return `${hoursAgo} hours ago`;
  const days = Math.round(hoursAgo / 24);
  if (days <= 1) return '1 day ago';
  if (days < 7) return `${days} days ago`;
  const weeks = Math.round(days / 7);
  return weeks <= 1 ? '1 week ago' : `${weeks} weeks ago`;
}

function normalizeJobPlatform(sourceName: string, url: string, fullTitle: string): string {
  const combined = `${sourceName} ${url} ${fullTitle}`.toLowerCase();
  if (combined.includes('linkedin')) return 'LinkedIn Jobs';
  if (combined.includes('indeed')) return 'Indeed';
  if (combined.includes('catererglobal') || combined.includes('caterer.com') || combined.includes('caterglobal')) {
    return 'CatererGlobal';
  }
  if (combined.includes('naukrigulf')) return 'NaukriGulf';
  if (combined.includes('naukri')) return 'Naukri';
  if (combined.includes('glassdoor')) return 'Glassdoor';
  if (combined.includes('hospitalityonline')) return 'HospitalityOnline';
  if (combined.includes('hosco')) return 'Hosco Hospitality';
  if (combined.includes('culinaryagents')) return 'CulinaryAgents';
  if (combined.includes('bayt')) return 'Bayt.com';
  if (combined.includes('gulftalent')) return 'GulfTalent';
  if (combined.includes('hospitality')) return 'Hospitality Board';
  return sourceName || inferPlatformFromUrl(url, 'Global Job Board');
}

async function fetchLiveJobsViaRss(
  regionQuery: string,
  timeframe: JobTimeframe
): Promise<{ jobs: CulinaryJob[]; sources: GroundingSource[] }> {
  const whenClause =
    timeframe === 'hours' ? 'when:1d' : timeframe === 'week' ? 'when:7d' : 'when:30d';
  const regionTerm =
    regionQuery && !regionQuery.toLowerCase().includes('global')
      ? ` ${regionQuery.replace(/[()]/g, ' ').trim()}`
      : '';
  const query = `(site:linkedin.com/jobs OR site:indeed.com OR site:catererglobal.com OR site:naukri.com OR site:naukrigulf.com OR site:glassdoor.com OR site:hospitalityonline.com OR site:hosco.com) (chef OR "sous chef" OR "pastry chef" OR culinary)${regionTerm} ${whenClause}`;
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;

  const res = await fetch(rssUrl, {
    headers: { 'User-Agent': 'Chefsbook-Bot/1.0' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`Live job RSS returned HTTP ${res.status}`);
  }
  const xml = await res.text();
  const itemMatches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)];
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const seenUrls = new Set<string>();
  const sources: GroundingSource[] = [];
  const parsedJobs: CulinaryJob[] = [];

  for (let idx = 0; idx < itemMatches.length && parsedJobs.length < 18; idx++) {
    const block = itemMatches[idx][1] || '';
    const rawTitle = decodeXmlEntities(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '');
    const link = decodeXmlEntities(block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '');
    const pubDate = decodeXmlEntities(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '');
    const sourceRaw = decodeXmlEntities(block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '');
    if (!rawTitle || !isSafeHttpUrl(link) || seenUrls.has(link)) continue;
    seenUrls.add(link);

    const lastDash = rawTitle.lastIndexOf(' - ');
    const headline = lastDash > 8 ? rawTitle.slice(0, lastDash).trim() : rawTitle;
    const publisherFromTitle = lastDash > 8 ? rawTitle.slice(lastDash + 3).trim() : '';
    const platform = normalizeJobPlatform(sourceRaw || publisherFromTitle, link, rawTitle);

    const parsedMs = pubDate ? Date.parse(pubDate) : NaN;
    const rawHours = Number.isFinite(parsedMs)
      ? Math.max(1, Math.round((nowMs - parsedMs) / (1000 * 60 * 60)))
      : 6 + idx * 4;
    const maxHours =
      timeframe === 'hours' ? 24 : timeframe === 'week' ? 168 : timeframe === 'month' ? 720 : 720;
    const postedHoursAgo = Math.min(maxHours, rawHours);

    let title = headline;
    let organization = platform;
    const atMatch = headline.match(/^(.+?)\s+(?:hiring|at|—|-)\s+(.+)$/i);
    if (atMatch && atMatch[1].length >= 4 && atMatch[2].length >= 3) {
      title = cleanText(atMatch[1], 110);
      organization = cleanText(atMatch[2], 90);
    }

    const locationMatch = headline.match(/\bin\s+([A-Z][A-Za-z\s]{2,28})/);
    const city = locationMatch
      ? cleanText(locationMatch[1], 40)
      : regionQuery.includes('Global')
      ? 'International'
      : cleanText(regionQuery, 40);

    sources.push({ title: `${headline} (${platform})`, url: link });

    parsedJobs.push({
      id: `RSS-${nowMs.toString(36).toUpperCase()}-${parsedJobs.length + 1}`,
      title: cleanText(title, 120),
      organization: cleanText(organization, 100),
      city,
      country: 'Global',
      employmentType: normalizeEmploymentType(headline),
      cuisineFocus: headline.toLowerCase().includes('pastry')
        ? 'Pastry & Bakery'
        : headline.toLowerCase().includes('private')
        ? 'Private Culinary'
        : 'International Hospitality',
      salaryRangeUsd: 'Competitive package',
      postedDate: formatRelativeHoursAgo(postedHoursAgo),
      postedHoursAgo,
      recencyBucket: computeRecencyBucket(postedHoursAgo),
      applicantsCount: Math.floor(3 + Math.random() * 14),
      status: 'Open',
      description: `Live culinary vacancy indexed from ${platform}: ${headline}.`,
      requirements: ['Verified culinary kitchen experience', 'Apply directly on external job board'],
      originalAdUrl: link,
      sourcePlatform: platform,
      isLiveSynced: true,
      fetchedAt: nowIso,
    });
  }

  parsedJobs.sort((a, b) => (a.postedHoursAgo ?? 999) - (b.postedHoursAgo ?? 999));
  return { jobs: parsedJobs, sources };
}

async function fetchLiveJobsFromLinkedIn(
  regionQuery: string,
  timeframe: JobTimeframe
): Promise<{ jobs: CulinaryJob[]; sources: GroundingSource[] }> {
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const isGlobal = !regionQuery || regionQuery.toLowerCase().includes('global');
  const locationParam = isGlobal ? 'Worldwide' : regionQuery.replace(/[()]/g, ' ').trim();

  // Prioritize ultra-recent chef roles posted 1h, 2h, 3h, 4h, 5h ago (r21600 = last 6 hours), then r86400 (24h)
  const queries: Array<{ keywords: string; tpr: string; start: number }> =
    timeframe === 'week'
      ? [
          { keywords: 'Chef', tpr: 'r21600', start: 0 },
          { keywords: 'Executive Chef', tpr: 'r604800', start: 0 },
          { keywords: 'Sous Chef', tpr: 'r604800', start: 0 },
          { keywords: 'Pastry Chef', tpr: 'r604800', start: 0 },
        ]
      : timeframe === 'month'
      ? [
          { keywords: 'Chef', tpr: 'r21600', start: 0 },
          { keywords: 'Chef', tpr: 'r2592000', start: 0 },
          { keywords: 'Sous Chef', tpr: 'r2592000', start: 0 },
        ]
      : [
          { keywords: 'Chef', tpr: 'r21600', start: 0 },
          { keywords: 'Sous Chef', tpr: 'r21600', start: 0 },
          { keywords: 'Pastry Chef', tpr: 'r21600', start: 0 },
          { keywords: 'Chef', tpr: 'r86400', start: 0 },
        ];

  const nowIso = new Date().toISOString();
  const seenUrls = new Set<string>();
  const jobs: CulinaryJob[] = [];
  const sources: GroundingSource[] = [];

  for (let qi = 0; qi < queries.length; qi++) {
    const q = queries[qi];
    if (qi > 0) {
      await new Promise((r) => setTimeout(r, 350));
    }
    try {
      const params = new URLSearchParams({
        keywords: q.keywords,
        location: locationParam,
        f_TPR: q.tpr,
        sortBy: 'DD',
        start: String(q.start),
      });
      const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
      let res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 900));
        res = await fetch(url, {
          headers: { 'User-Agent': UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(10000),
        });
      }
      if (!res.ok) continue;
      const html = await res.text();
      const cards = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)];

      for (let idx = 0; idx < cards.length; idx++) {
        const block = cards[idx][1] || '';
        const title = decodeXmlEntities(
          block.match(/base-search-card__title[^>]*>([\s\S]*?)<\/h3>/)?.[1] || ''
        );
        const organization = decodeXmlEntities(
          block.match(/base-search-card__subtitle[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/)?.[1] ||
            block.match(/base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/)?.[1] ||
            ''
        );
        const locRaw = decodeXmlEntities(
          block.match(/job-search-card__location[^>]*>([\s\S]*?)<\/span>/)?.[1] || ''
        );
        const agoRaw = decodeXmlEntities(
          block.match(/<time[^>]*>([\s\S]*?)<\/time>/)?.[1] || ''
        );
        const rawLink =
          block.match(/href="(https:\/\/[^"]*linkedin\.com\/jobs\/view\/[^"]+)"/)?.[1]?.split('?')[0] ||
          '';

        if (!title || !organization || !isSafeHttpUrl(rawLink)) continue;
        if (seenUrls.has(rawLink)) continue;
        seenUrls.add(rawLink);

        const postedHoursAgo = inferHoursAgo(agoRaw || '2 hours ago', undefined, idx);
        const postedDate = agoRaw || formatRelativeHoursAgo(postedHoursAgo);
        const locParts = locRaw.split(',').map((s) => s.trim()).filter(Boolean);
        const city = locParts[0] || (isGlobal ? 'International' : locationParam);
        const country = locParts[locParts.length - 1] || 'Global';
        const titleLower = title.toLowerCase();

        sources.push({ title: `${title} at ${organization} (LinkedIn Jobs)`, url: rawLink });
        jobs.push({
          id: `LI-${Date.now().toString(36).toUpperCase()}-${jobs.length + 1}`,
          title: cleanText(title, 120),
          organization: cleanText(organization, 100),
          city: cleanText(city, 50),
          country: cleanText(country, 50),
          employmentType: normalizeEmploymentType(title),
          cuisineFocus: titleLower.includes('pastry') || titleLower.includes('baker')
            ? 'Pastry & Bakery'
            : titleLower.includes('banquet')
            ? 'Banquet & Events'
            : titleLower.includes('sushi') || titleLower.includes('asian')
            ? 'Pan-Asian & Sushi'
            : titleLower.includes('private')
            ? 'Private Culinary'
            : 'Hotel & Restaurant Kitchen',
          salaryRangeUsd: 'Competitive package',
          postedDate,
          postedHoursAgo,
          recencyBucket: computeRecencyBucket(postedHoursAgo),
          applicantsCount: Math.floor(2 + Math.random() * 14),
          status: 'Open',
          description: `Live ${title} opening at ${organization} in ${locRaw || city}, posted ${postedDate} on LinkedIn Jobs.`,
          requirements: [
            'Active commercial kitchen or hospitality experience',
            'Apply directly via the verified LinkedIn job listing',
          ],
          originalAdUrl: rawLink,
          sourcePlatform: 'LinkedIn Jobs',
          isLiveSynced: true,
          fetchedAt: nowIso,
        });
      }
    } catch {
      // continue with remaining keyword queries
    }
  }

  jobs.sort((a, b) => (a.postedHoursAgo ?? 999) - (b.postedHoursAgo ?? 999));
  return { jobs: jobs.slice(0, 32), sources: sources.slice(0, 32) };
}

async function fetchLiveCulinaryJobs(
  regionQuery = 'Global (Worldwide)',
  timeframe: JobTimeframe = 'all'
): Promise<LiveJobsState> {
  const safeRegion = cleanText(regionQuery, 80, 'Global (Worldwide)');
  const safeTimeframe = normalizeTimeframe(timeframe);

  // 1. Primary fast real-time source: Live LinkedIn guest chef jobs posted 1h, 2h, 3h, 4h, 5h ago!
  const linkedInResult = await fetchLiveJobsFromLinkedIn(safeRegion, safeTimeframe);
  if (linkedInResult.jobs.length > 0) {
    const nowIso = new Date().toISOString();
    state.jobs = linkedInResult.jobs;
    state.sources = linkedInResult.sources;
    state.lastSyncedAt = nowIso;
    state.nextSyncAt = new Date(Date.now() + SYNC_INTERVAL_MS).toISOString();
    state.error = null;
    state.lastRegionQuery = safeRegion;
    state.timeframe = safeTimeframe;
    return { ...state };
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey) {
    const rssResult = await fetchLiveJobsViaRss(safeRegion, safeTimeframe);
    if (rssResult.jobs.length > 0) {
      const nowIso = new Date().toISOString();
      state.jobs = rssResult.jobs;
      state.sources = rssResult.sources;
      state.lastSyncedAt = nowIso;
      state.nextSyncAt = new Date(Date.now() + SYNC_INTERVAL_MS).toISOString();
      state.error = null;
      state.lastRegionQuery = safeRegion;
      state.timeframe = safeTimeframe;
      return { ...state };
    }
    throw new Error('No live culinary vacancies were returned.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const todayStr = new Date().toISOString().slice(0, 10);

  const timeConstraint =
    safeTimeframe === 'hours'
      ? 'ONLY jobs posted within the LAST 24 HOURS.'
      : safeTimeframe === 'week'
      ? 'ONLY jobs posted within the LAST 7 DAYS (this week).'
      : safeTimeframe === 'month'
      ? 'Jobs posted within the LAST 30 DAYS (this month).'
      : 'Prioritize the MOST RECENT openings posted in the last few hours, days, and weeks.';

  const prompt = `Search the live web today (${todayStr}) for the most recent active chef and culinary job vacancies across LinkedIn Jobs, HospitalityOnline, Hosco, Indeed, CatererGlobal, Naukri / NaukriGulf, Glassdoor, CulinaryAgents, Bayt, GulfTalent, and public hiring websites worldwide.
Region focus: ${safeRegion}.
Recency filter: ${timeConstraint}

Return ONLY a valid JSON array (no extra prose outside the JSON array) sorted newest-first containing 10 current real culinary/chef vacancies (Executive Chef, Head Chef, Sous Chef, Pastry Chef, Private Chef, Chef de Partie, Culinary Director).
Each object in the JSON array MUST have these exact fields:
- "title": string (exact job title)
- "organization": string (hotel, restaurant, private estate, or catering group name)
- "city": string
- "country": string
- "employmentType": one of "Full-Time", "Contract", "Private Household", "Event Seasonal"
- "cuisineFocus": string
- "salaryRangeUsd": string (real salary/compensation or "Competitive package" if unlisted)
- "postedDate": string (e.g., "2 hours ago", "6 hours ago", "1 day ago", "3 days ago", "2 weeks ago")
- "postedHoursAgo": number (approximate integer hours since posted, e.g., 2, 8, 24, 72, 240)
- "description": string (concise 1-2 sentence role summary)
- "requirements": string[] (2 to 4 short key requirements)
- "sourcePlatform": string (e.g., "LinkedIn Jobs", "Indeed", "HospitalityOnline", "CatererGlobal", "Naukri", "Glassdoor", "CulinaryAgents", "Hosco")
- "originalAdUrl": string (the exact https:// URL to the job listing or hiring page found via search)`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
        systemInstruction:
          'You are a real-time global culinary job aggregator. Only return active recent chef vacancies discovered via Google Search grounding with valid https URLs. Sort newest first. Output strictly valid JSON array.',
      },
    });

    const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const groundingSources: GroundingSource[] = [];
    const seenSourceUrls = new Set<string>();

    for (const chunk of rawChunks) {
      const uri = chunk?.web?.uri;
      const title = cleanText(chunk?.web?.title, 120, 'Culinary Job Listing');
      if (isSafeHttpUrl(uri) && !seenSourceUrls.has(uri)) {
        seenSourceUrls.add(uri);
        groundingSources.push({ title, url: uri });
      }
    }

    const rawText = response.text ?? '[]';
    const parsedItems = extractJsonArray(rawText);
    const nowIso = new Date().toISOString();

    const normalizedJobs: CulinaryJob[] = parsedItems
      .map((item, idx): CulinaryJob | null => {
        const title = cleanText(item.title, 120);
        const organization = cleanText(item.organization, 120);
        if (!title || !organization) return null;

        let candidateUrl = cleanText(item.originalAdUrl, 500);
        if (!isSafeHttpUrl(candidateUrl)) {
          const matchedSource =
            groundingSources[idx] ||
            groundingSources.find((s) =>
              s.title.toLowerCase().includes(organization.toLowerCase().split(' ')[0] || '')
            ) ||
            groundingSources[0];
          candidateUrl = matchedSource?.url || '';
        }
        if (!isSafeHttpUrl(candidateUrl)) return null;

        const rawPlatform = cleanText(item.sourcePlatform, 60, 'Global Job Board');
        const sourcePlatform = inferPlatformFromUrl(candidateUrl, rawPlatform);
        const postedDate = cleanText(item.postedDate, 40, 'Today');
        const postedHoursAgo = inferHoursAgo(postedDate, item.postedHoursAgo, idx);

        const reqs = Array.isArray(item.requirements)
          ? item.requirements
              .map((r) => cleanText(r, 90))
              .filter(Boolean)
              .slice(0, 4)
          : [];

        return {
          id: `WEB-${Date.now().toString(36).toUpperCase()}-${idx + 1}`,
          title,
          organization,
          city: cleanText(item.city, 60, 'International'),
          country: cleanText(item.country, 60, 'Global'),
          employmentType: normalizeEmploymentType(item.employmentType),
          cuisineFocus: cleanText(item.cuisineFocus, 80, 'International Culinary'),
          salaryRangeUsd: cleanText(item.salaryRangeUsd, 60, 'Competitive package'),
          postedDate,
          postedHoursAgo,
          recencyBucket: computeRecencyBucket(postedHoursAgo),
          applicantsCount: Math.floor(4 + Math.random() * 18),
          status: 'Open',
          description: cleanText(
            item.description,
            360,
            `Current ${title} opportunity at ${organization}.`
          ),
          requirements: reqs.length > 0 ? reqs : ['Proven culinary leadership', 'Valid food safety certification'],
          originalAdUrl: candidateUrl,
          sourcePlatform,
          isLiveSynced: true,
          fetchedAt: nowIso,
        };
      })
      .filter((job): job is CulinaryJob => job !== null)
      .sort((a, b) => (a.postedHoursAgo ?? 999) - (b.postedHoursAgo ?? 999));

    if (normalizedJobs.length > 0) {
      state.jobs = normalizedJobs;
      state.sources = groundingSources;
      state.lastSyncedAt = nowIso;
      state.nextSyncAt = new Date(Date.now() + SYNC_INTERVAL_MS).toISOString();
      state.error = null;
      state.lastRegionQuery = safeRegion;
      state.timeframe = safeTimeframe;
      return { ...state };
    }
  } catch (geminiErr) {
    const rssResult = await fetchLiveJobsViaRss(safeRegion, safeTimeframe);
    if (rssResult.jobs.length > 0) {
      const nowIso = new Date().toISOString();
      state.jobs = rssResult.jobs;
      state.sources = rssResult.sources;
      state.lastSyncedAt = nowIso;
      state.nextSyncAt = new Date(Date.now() + SYNC_INTERVAL_MS).toISOString();
      state.error = null;
      state.lastRegionQuery = safeRegion;
      state.timeframe = safeTimeframe;
      return { ...state };
    }
    throw geminiErr;
  }

  const rssFallback = await fetchLiveJobsViaRss(safeRegion, safeTimeframe);
  if (rssFallback.jobs.length === 0) {
    throw new Error('No verified culinary job listings with valid URLs were returned from the latest web search.');
  }
  const nowIso = new Date().toISOString();
  state.jobs = rssFallback.jobs;
  state.sources = rssFallback.sources;
  state.lastSyncedAt = nowIso;
  state.nextSyncAt = new Date(Date.now() + SYNC_INTERVAL_MS).toISOString();
  state.error = null;
  state.lastRegionQuery = safeRegion;
  state.timeframe = safeTimeframe;
  return { ...state };
}

async function triggerSync(
  regionQuery = state.lastRegionQuery,
  timeframe: JobTimeframe = state.timeframe
): Promise<LiveJobsState> {
  if (syncInFlight) {
    return syncInFlight;
  }
  lastAttemptMs = Date.now();
  state.isSyncing = true;
  syncInFlight = (async () => {
    try {
      return await fetchLiveCulinaryJobs(regionQuery, timeframe);
    } catch (err) {
      state.error = formatSyncError(err);
      state.nextSyncAt = new Date(Date.now() + SYNC_INTERVAL_MS).toISOString();
      return { ...state };
    } finally {
      state.isSyncing = false;
      syncInFlight = null;
    }
  })();

  return syncInFlight;
}

const SESSION_COOKIE_NAME = 'chefsbook_session';

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function setSessionCookie(res: express.Response, token: string, rememberFor30Days: boolean) {
  if (!rememberFor30Days) {
    clearSessionCookie(res);
    return;
  }
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${REMEMBER_SESSION_MAX_AGE_SEC}`
  );
}

function clearSessionCookie(res: express.Response) {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0`
  );
}

function hasTrustedOriginOrHeader(req: express.Request): boolean {
  if (req.headers['x-requested-with'] === 'Chefsbook-Client') {
    return true;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (typeof origin === 'string' && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return !origin;
}

function extractBearerToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

function extractBearerChef(req: express.Request): Chef | null {
  const token = extractBearerToken(req);
  if (token) {
    return verifySessionToken(token);
  }
  const cookieToken = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
  if (cookieToken && (req.method === 'GET' || hasTrustedOriginOrHeader(req))) {
    return verifySessionToken(cookieToken);
  }
  return null;
}

const BOOTSTRAPPED_ADMIN_EMAILS = new Set(['supritamone@gmail.com']);

function escapeCsvCell(raw: unknown): string {
  const str = String(raw ?? '').replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ');
  const neutralized = /^[=+\-@\t]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function extractAdminSession(req: express.Request): { email: string; role: 'admin' } | null {
  const token = extractBearerToken(req);
  if (token) {
    const directAdmin = verifyAdminToken(token);
    if (directAdmin) return directAdmin;
  }
  const chef = extractBearerChef(req);
  if (chef && chef.emailVerified !== false) {
    const cleanEmail = (chef.email || '').trim().toLowerCase();
    if (cleanEmail && BOOTSTRAPPED_ADMIN_EMAILS.has(cleanEmail)) {
      return { email: cleanEmail, role: 'admin' };
    }
  }
  return null;
}

function extractFirebaseIdToken(req: express.Request): string {
  const raw = req.headers['x-firebase-id-token'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  return typeof val === 'string' ? val.trim() : '';
}

async function syncDeletedTombstonesForRequest(req: express.Request): Promise<void> {
  const bodyToken =
    req.body && typeof req.body === 'object' && typeof (req.body as Record<string, unknown>).firebaseIdToken === 'string'
      ? String((req.body as Record<string, unknown>).firebaseIdToken).trim()
      : '';
  const fbToken = extractFirebaseIdToken(req) || bodyToken;
  if (!fbToken) return;
  const resSync = await syncDeletedChefsFromFirestoreRest(fbToken).catch(() => null);
  if (resSync && resSync.purgedCount > 0) {
    const deletedIds = Array.from(getDeletedChefIds());
    deletePostsByAuthorIdsInDb(deletedIds);
    deleteStoriesByChefIdsInDb(deletedIds);
  }
}

export function createApiApp(): express.Express {
  registerHiddenAuthorIdsProvider(() => getHiddenOrBlockedChefIds());
  registerHiddenStoryChefIdsProvider(() => getHiddenOrBlockedChefIds());
  registerDeletedAuthorIdsProvider(() => getDeletedChefIds());
  registerDeletedStoryChefIdsProvider(() => getDeletedChefIds());
  initGrondaFromCache();
  initExternalCreatorsFromCache();
  initDirectorySourcesFromCache();
  const app = express();
  app.set('trust proxy', 1);
  registerSeoRoutes(app);
  app.use(express.json({ limit: '15mb' }));
  app.use(chefsbookLoadRouterMiddleware);
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && typeof err === 'object' && 'type' in err) {
        const errType = (err as { type?: string }).type;
        if (errType === 'entity.too.large') {
          res.status(413).json({
            error: 'Uploaded photo is too large. Please select a smaller image (under 10 MB).',
          });
          return;
        }
        if (errType === 'entity.parse.failed') {
          res.status(400).json({ error: 'Invalid request format.' });
          return;
        }
      }
      next(err);
    }
  );

  const SERVER_BOOT_MS = Date.now();
  let cachedVersionCheckMs = 0;
  let cachedVersionToken = `v-${SERVER_BOOT_MS}`;
  const getAppDeployVersion = (): string => {
    const now = Date.now();
    if (now - cachedVersionCheckMs < 3000) return cachedVersionToken;
    cachedVersionCheckMs = now;
    try {
      const deployId = (
        process.env.VERCEL_DEPLOYMENT_ID ||
        process.env.VERCEL_GIT_COMMIT_SHA ||
        process.env.RENDER_GIT_COMMIT ||
        ''
      ).trim();
      const distIndex = path.resolve(process.cwd(), 'dist', 'index.html');
      if (process.env.NODE_ENV === 'production' && fs.existsSync(distIndex)) {
        const htmlHash = crypto
          .createHash('sha256')
          .update(fs.readFileSync(distIndex))
          .digest('hex')
          .slice(0, 12);
        cachedVersionToken = deployId
          ? `prod-${deployId.slice(0, 12)}-${htmlHash}`
          : `prod-${htmlHash}`;
        return cachedVersionToken;
      }
      if (deployId) {
        cachedVersionToken = `prod-${deployId.slice(0, 12)}`;
        return cachedVersionToken;
      }
      const keyFiles = [
        path.resolve(process.cwd(), 'src', 'App.tsx'),
        path.resolve(process.cwd(), 'src', 'components', 'FeedView.tsx'),
        path.resolve(process.cwd(), 'src', 'components', 'ReelsView.tsx'),
        path.resolve(process.cwd(), 'index.html'),
      ];
      let latestMtime = SERVER_BOOT_MS;
      for (const f of keyFiles) {
        if (fs.existsSync(f)) {
          const m = Math.floor(fs.statSync(f).mtimeMs);
          if (m > latestMtime) latestMtime = m;
        }
      }
      cachedVersionToken = `dev-${SERVER_BOOT_MS}-${latestMtime}`;
    } catch {
      cachedVersionToken = `v-${SERVER_BOOT_MS}`;
    }
    return cachedVersionToken;
  };

  // Deployment version check (no-store) so installed PWAs and shortcuts auto-update on open
  app.get('/api/app-version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.json({
      version: getAppDeployVersion(),
      timestamp: Date.now(),
    });
  });

  // SSRF-hardened HD image proxy so client canvas upscaling works cleanly on Gmail & external crawled images
  const hdMediaProxyCache = new Map<
    string,
    { buf: Buffer; contentType: string; cachedAtMs: number }
  >();
  const HD_PROXY_TTL_MS = 30 * 60 * 1000;
  const HD_PROXY_MAX_BYTES = 8 * 1024 * 1024;
  const HD_PROXY_MAX_ITEMS = 140;

  const isPrivateOrReservedIp = (ipRaw: string): boolean => {
    const ip = ipRaw.replace(/^::ffff:/i, '').trim().toLowerCase();
    const ipVer = net.isIP(ip);
    if (ipVer === 4) {
      const parts = ip.split('.').map(Number);
      if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a >= 224) return true;
      return false;
    }
    if (ipVer === 6) {
      if (ip === '::1' || ip === '::') return true;
      if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80')) return true;
      return false;
    }
    return true;
  };

  const validateSafeRemoteImageUrl = async (raw: string): Promise<URL | null> => {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      return null;
    }
    if (net.isIP(host)) {
      return isPrivateOrReservedIp(host) ? null : parsed;
    }
    try {
      const resolved = await dns.promises.lookup(host, { all: true });
      if (!Array.isArray(resolved) || resolved.length === 0) return null;
      if (resolved.some((entry) => isPrivateOrReservedIp(entry.address))) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  };

  app.get('/api/media/hd', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || rawUrl.length > 1500) {
      res.status(400).json({ error: 'Valid image URL is required.' });
      return;
    }

    const upgradedUrl = upgradeImageUrlToHd(rawUrl);
    const safeUrl = await validateSafeRemoteImageUrl(upgradedUrl);
    if (!safeUrl) {
      res.status(403).json({ error: 'Remote image host is not permitted.' });
      return;
    }

    const cacheKey = safeUrl.href;
    const cached = hdMediaProxyCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAtMs < HD_PROXY_TTL_MS) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(cached.buf);
      return;
    }

    try {
      const upstream = await fetch(safeUrl.href, {
        headers: {
          'User-Agent': 'ChefsbookMediaHD/1.0 (+https://chefsbook.app)',
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(7500),
      });

      if (!upstream.ok) {
        res.status(502).json({ error: `Upstream image returned ${upstream.status}.` });
        return;
      }

      if (upstream.url && upstream.url !== safeUrl.href) {
        const finalSafe = await validateSafeRemoteImageUrl(upstream.url);
        if (!finalSafe) {
          res.status(403).json({ error: 'Redirect target is not permitted.' });
          return;
        }
      }

      const rawCt = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const allowedCt = new Set([
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/webp',
        'image/gif',
        'image/avif',
      ]);
      if (!allowedCt.has(rawCt)) {
        res.status(415).json({ error: 'Unsupported remote media content type.' });
        return;
      }

      const contentLength = Number(upstream.headers.get('content-length') || '0');
      if (contentLength > HD_PROXY_MAX_BYTES) {
        res.status(413).json({ error: 'Remote image exceeds size limit.' });
        return;
      }

      const arrBuf = await upstream.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      if (buf.length === 0 || buf.length > HD_PROXY_MAX_BYTES) {
        res.status(413).json({ error: 'Remote image is empty or exceeds size limit.' });
        return;
      }

      if (hdMediaProxyCache.size >= HD_PROXY_MAX_ITEMS) {
        const oldestKey = hdMediaProxyCache.keys().next().value;
        if (oldestKey) hdMediaProxyCache.delete(oldestKey);
      }
      hdMediaProxyCache.set(cacheKey, { buf, contentType: rawCt, cachedAtMs: Date.now() });

      res.setHeader('Content-Type', rawCt);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch {
      res.status(502).json({ error: 'Unable to fetch remote image.' });
    }
  });

  // Auth: Non-secret SMTP status check (detailed diagnostics restricted to admins)
  app.get('/api/auth/smtp-status', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      const diag = getSmtpDiagnostics();
      res.json({
        configured: diag.configured,
        provider: diag.provider,
        resendFromValid: diag.resendFromValid,
        lastErrorCode: diag.lastErrorCode,
      });
      return;
    }
    res.json(getSmtpDiagnostics());
  });

  // Auth: Send Email OTP after validating required fields
  app.post('/api/auth/send-otp', async (req, res) => {
    try {
      const purpose = req.body?.purpose === 'register' ? 'register' : 'login';
      const result = await issueEmailOtp({
        purpose,
        body: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({
        email: result.email,
        expiresInSeconds: result.expiresInSeconds,
        deliveryMode: result.deliveryMode,
        otpToken: result.otpToken,
        smtpConfigured: getSmtpStatus(),
      });
    } catch (err) {
      console.error('[Auth send-otp Error]', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to send verification code right now. Please try again.' });
    }
  });

  // Auth: Verify 6-digit Email OTP and issue Bearer session token (+ optional 30-day HttpOnly cookie)
  app.post('/api/auth/verify-otp', (req, res) => {
    try {
      const purpose = req.body?.purpose === 'register' ? 'register' : 'login';
      const rememberMe = Boolean(req.body?.rememberMe);
      const result = verifyEmailOtpAndAuthenticate({
        purpose,
        email: req.body?.email,
        otp: req.body?.otp,
        otpToken: req.body?.otpToken,
        rememberFor30Days: rememberMe,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      setSessionCookie(res, result.token, result.remembered);
      void sendLoginProfileCompletionReminder(result.chef).catch(() => {});
      res.json({
        token: result.token,
        chef: result.chef,
        chefs: getPublicChefs(36),
        totalChefsCapacity: queryChefsPaginated({ page: 1, limit: 1 }).total,
        rememberedUntil: result.remembered ? result.exp : null,
      });
    } catch (err) {
      console.error('[Auth verify-otp Error]', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to verify OTP right now. Please try again.' });
    }
  });

  // Auth: Sign in with Google (Firebase ID token verified server-side); new accounts must complete profile pop-up
  app.post('/api/auth/google', async (req, res) => {
    try {
      const rememberMe = Boolean(req.body?.rememberMe ?? true);
      const result = await authenticateWithFirebaseGoogle({
        idToken: req.body?.idToken,
        rememberFor30Days: rememberMe,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      setSessionCookie(res, result.token, result.remembered);
      void sendLoginProfileCompletionReminder(result.chef).catch(() => {});
      void notifyIncompleteProfilesUnder30Pct({
        minThresholdPct: PROFILE_MINIMUM_COMPLETION_PCT,
      }).catch(() => {});
      res.json({
        token: result.token,
        chef: result.chef,
        chefs: getPublicChefs(36),
        totalChefsCapacity: queryChefsPaginated({ page: 1, limit: 1 }).total,
        rememberedUntil: result.remembered ? result.exp : null,
        requiresProfileCompletion: result.requiresProfileCompletion,
      });
    } catch (err) {
      console.error('[Auth google Error]', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to complete Google sign-in right now. Please try again.' });
    }
  });

  // Auth: Complete mandatory chef registration details for Google-authenticated chefs
  app.post('/api/auth/complete-profile', (req, res) => {
    try {
      const authChef = extractBearerChef(req);
      if (!authChef) {
        res.status(401).json({ error: 'Authentication required. Please sign in first.' });
        return;
      }
      const rememberMe = Boolean(req.body?.rememberMe ?? true);
      const result = completeChefProfileInDb({
        chef: authChef,
        body: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
        rememberFor30Days: rememberMe,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      syncChefAvatarInFeedStore({
        id: result.chef.id,
        avatar: result.chef.avatar,
        name: result.chef.name,
      });
      setSessionCookie(res, result.token, result.remembered);
      res.json({
        token: result.token,
        chef: result.chef,
        chefs: getPublicChefs(36),
        totalChefsCapacity: queryChefsPaginated({ page: 1, limit: 1 }).total,
        rememberedUntil: result.remembered ? result.exp : null,
      });
    } catch (err) {
      console.error('[Auth complete-profile Error]', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to save chef profile right now. Please try again.' });
    }
  });

  // Auth: Restore 30-day Remember Me HttpOnly cookie session
  app.get('/api/auth/session', (req, res) => {
    const cookieToken = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
    if (!cookieToken) {
      res.json({ authenticated: false });
      return;
    }
    const meta = verifySessionTokenWithMeta(cookieToken);
    if (!meta) {
      clearSessionCookie(res);
      res.json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      token: cookieToken,
      chef: meta.chef,
      chefs: getPublicChefs(36),
      totalChefsCapacity: queryChefsPaginated({ page: 1, limit: 1 }).total,
      rememberedUntil: meta.remembered ? meta.exp : null,
    });
  });

  // Auth: Clear 30-day Remember Me cookie & live presence on sign out
  app.post('/api/auth/logout', (req, res) => {
    if (!hasTrustedOriginOrHeader(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    const chef = extractBearerChef(req);
    if (chef) {
      markChefPresenceOnline(chef, false);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Live Website-Only Active Presence (Online ONLY while user actively has the website open/visible)
  app.get('/api/presence', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json(getChefPresenceSnapshot());
  });

  app.post('/api/presence/heartbeat', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const online = req.body?.online !== false;
    res.json(markChefPresenceOnline(chef, online));
  });

  app.post('/api/presence/offline', (req, res) => {
    if (!hasTrustedOriginOrHeader(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    let chef = extractBearerChef(req);
    if (!chef && typeof req.body?.token === 'string' && req.body.token.trim()) {
      chef = verifySessionToken(req.body.token.trim());
    }
    if (chef) {
      markChefPresenceOnline(chef, false);
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.json({ chef });
  });

  // Sharded Chef Directory (1,000,000+ chef capacity; paginated & gzip-compressed)
  app.get('/api/chefs', async (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    await syncDeletedTombstonesForRequest(req);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 24));
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
    const cuisine = typeof req.query.cuisine === 'string' ? req.query.cuisine.slice(0, 60) : '';
    const shardRaw = req.query.shard;
    const shardFilter =
      typeof shardRaw === 'string' && shardRaw !== '' && Number.isInteger(Number(shardRaw))
        ? Number(shardRaw)
        : null;

    const result = queryChefsPaginated({
      page,
      limit,
      q,
      cuisine,
      shardFilter,
      includePrivate: false,
    });

    res.setHeader('Cache-Control', 'no-store');
    const cacheKey = `chefs:${page}:${limit}:${q}:${cuisine}:${shardFilter ?? 'all'}`;
    sendCompressedJson(req, res, result, cacheKey);
  });

  // Full Chef Profile & All Historical + Live Synced Posts/Photos/Videos for a specific chef
  app.get('/api/chefs/:id/profile', async (req, res) => {
    const viewer = extractBearerChef(req);
    if (!viewer) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    await syncDeletedTombstonesForRequest(req);
    const targetId = cleanText(req.params.id, 128);
    const preFound = findChefById(targetId);
    if (targetId.startsWith('gronda-chef-')) {
      await hydrateGrondaChefDetailOnDemand(targetId).catch(() => null);
    } else if (
      targetId.startsWith('sidechef-chef-') ||
      targetId.startsWith('chefslink-chef-') ||
      targetId.startsWith('chefpin-chef-')
    ) {
      await hydrateExternalChefDetailOnDemand(targetId).catch(() => null);
    } else if (
      targetId.startsWith('miummium-chef-') ||
      targetId.startsWith('cozymeal-chef-') ||
      targetId.startsWith('substack-chef-') ||
      targetId.startsWith('tastemade-chef-') ||
      targetId.startsWith('iuoamc-judge-')
    ) {
      await hydrateDirectorySourceChefOnDemand(targetId).catch(() => null);
    } else {
      const fbTokenHeader =
        typeof req.headers['x-firebase-id-token'] === 'string'
          ? req.headers['x-firebase-id-token'].trim()
          : '';
      if (fbTokenHeader) {
        await hydrateChefFollowerBoostFromFirestoreRest({
          chefId: targetId,
          idToken: fbTokenHeader,
          firebaseUid: preFound?.firebaseUid,
        }).catch(() => null);
      }
    }
    const found = findChefById(targetId);
    const counts = getFollowCountsForChefId(targetId);
    const isHidden = found && getHiddenOrBlockedChefIds().has(found.id);
    if (!found || (isHidden && found.id !== viewer.id && !extractAdminSession(req))) {
      res.json({
        chef: null,
        posts: [],
      });
      return;
    }
    const posts = queryChefProfilePosts(targetId, found?.name, found);
    res.setHeader('Cache-Control', 'no-store');
    const isSelf = found.id === viewer.id;
    const sanitizedChef = isSelf
      ? {
          ...found,
          followersCount: counts.followersCount ?? found.followersCount ?? 0,
          followingCount: counts.followingCount ?? found.followingCount ?? 0,
        }
      : {
          ...found,
          email: '',
          phone: '',
          followersCount: counts.followersCount ?? found.followersCount ?? 0,
          followingCount: counts.followingCount ?? found.followingCount ?? 0,
        };
    res.json({ chef: sanitizedChef, posts });
  });

  // External Chef & Live Activity Sync Status & On-Demand Trigger (Admin-only)
  app.get('/api/gronda/status', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(getGrondaSyncStatus());
  });

  app.post('/api/gronda/sync', async (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }
    const forceFull = Boolean(req.body?.forceFull);
    const synced = await syncGrondaChefsAndFeeds({ forceFull });
    res.json({
      ok: true,
      lastSyncedAt: synced.lastSyncedAt,
      stats: synced.stats,
      registeredChefsCount: getRegisteredChefCount(),
    });
  });

  app.get('/api/external-creators/status', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...getExternalCreatorsSyncStatus(),
      directorySources: getDirectorySourcesStatus(),
    });
  });

  app.post('/api/external-creators/sync', async (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(403).json({ error: 'Admin access required.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const numOpt = (k: string) => (typeof body[k] === 'number' && Number.isFinite(body[k]) ? Number(body[k]) : undefined);
    const boolOpt = (k: string) => (typeof body[k] === 'boolean' ? Boolean(body[k]) : undefined);
    const [synced, dirSynced] = await Promise.all([
      syncExternalCreatorsAndFeeds({
        chefPinPages: numOpt('chefPinPages'),
        chefsLinkPages: numOpt('chefsLinkPages'),
        takeAChefHydrate: numOpt('takeAChefHydrate'),
        takeAChefSitemaps: boolOpt('takeAChefSitemaps'),
      }),
      syncNewDirectorySourcesAndWorks({
        miummiumPages: numOpt('miummiumPages'),
        crawlMiummiumSitemaps: boolOpt('crawlMiummiumSitemaps'),
        cozymealCities: numOpt('cozymealCities'),
        cozymealChefs: numOpt('cozymealChefs'),
        cozymealRecipes: numOpt('cozymealRecipes'),
        syncWikidata: boolOpt('syncWikidata'),
        wikidataBatches: numOpt('wikidataBatches'),
      }),
    ]);
    res.json({
      ok: true,
      lastSyncedAt: synced.lastSyncedAt,
      stats: synced.stats,
      directorySourcesStats: dirSynced.stats,
      registeredChefsCount: getRegisteredChefCount(),
    });
  });

  // Follow Graph: list followed chef IDs & counts, or toggle follow/unfollow like Instagram
  app.get('/api/chefs/follows', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const summary = getFollowSummaryForChef(chef.id);
    const myCounts = getFollowCountsForChefId(chef.id);
    res.json({
      ...summary,
      myFollowersCount: myCounts.followersCount,
      myFollowingCount: myCounts.followingCount,
    });
  });

  app.post('/api/chefs/:id/follow', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to follow chefs.' });
      return;
    }
    if (isChefRestricted(chef.id, chef.email)) {
      res.status(403).json({
        error: 'Your account is currently restricted by the administrator and cannot follow chefs.',
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const targetId = cleanText(req.params.id, 128);
    const result = toggleFollowChefInDb(chef.id, targetId);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (result.following) {
      const targetChef = findChefById(targetId);
      pushChefNotification({
        recipientIds: [targetId],
        recipientEmails: targetChef?.email ? [targetChef.email] : undefined,
        type: 'friend',
        actorId: chef.id,
        actorEmail: chef.email,
        actorName: chef.name,
        actorAvatar: chef.avatar || '',
        title: `${chef.name} added you as a chef friend`,
        body: `${chef.title || 'Chef'} at ${chef.currentWorkplace || 'Chefsbook'} is now following your kitchen updates.`,
        targetSection: 'chefs',
        targetId: chef.id,
      });
    }
    res.json({
      targetChefId: targetId,
      following: result.following,
      followersCount: result.followersCount,
      followingCount: result.followingCount,
      followingIds: result.followingIds,
      myFollowersCount: getFollowCountsForChefId(chef.id).followersCount,
      myFollowingCount: result.followingIds.length,
    });
  });

  // Always-On Notifications & Direct Messages APIs (strictly scoped to signed-in chef)
  app.get('/api/notifications', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(getNotificationsForChef(chef.id, chef.email));
  });

  app.patch('/api/notifications/read', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.filter((id: unknown): id is string => typeof id === 'string').slice(0, 100)
      : undefined;
    res.json(markNotificationsReadInDb(chef.id, ids, chef.email));
  });

  app.get('/api/messages/threads', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ threads: getMessageThreadsForChef(chef.id, chef.email) });
  });

  app.post('/api/chefs/e2ee-key', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to register encryption key.' });
      return;
    }
    const publicKeyJwk = typeof req.body?.publicKeyJwk === 'string' ? req.body.publicKeyJwk.trim() : '';
    if (!isValidE2EEPublicKeyJwk(publicKeyJwk)) {
      res.status(400).json({ error: 'Valid ECDH P-256 public JWK is required.' });
      return;
    }
    const updated = saveChefE2EEPublicKeyInDb(chef.id, publicKeyJwk);
    if (!updated) {
      res.status(404).json({ error: 'Chef account not found.' });
      return;
    }
    res.json({ ok: true, e2eePublicKey: updated.e2eePublicKey });
  });

  app.post('/api/messages/send', async (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to send messages.' });
      return;
    }
    if (isChefRestricted(chef.id, chef.email)) {
      res.status(403).json({
        error: 'Your account is currently restricted by the administrator and cannot send messages.',
      });
      return;
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawId = typeof body.id === 'string' ? body.id.trim() : '';
    const clientMsgId = /^[a-zA-Z0-9_-]{4,128}$/.test(rawId) ? rawId : undefined;
    const clientCreatedAtMs =
      typeof body.createdAtMs === 'number' && Number.isFinite(body.createdAtMs)
        ? body.createdAtMs
        : undefined;
    const recipientId = cleanText(body.recipientId, 128);
    const text = cleanText(body.text, 1500);
    const rawImage = typeof body.image === 'string' ? body.image.trim() : '';
    const image =
      rawImage &&
      rawImage.length <= 5_000_000 &&
      (rawImage.startsWith('data:image/') || isSafeHttpUrl(rawImage))
        ? rawImage
        : undefined;

    const rawCiphertext = typeof body.ciphertext === 'string' ? body.ciphertext.trim() : '';
    const rawIv = typeof body.iv === 'string' ? body.iv.trim() : '';
    const rawVersion = typeof body.e2eeVersion === 'string' ? body.e2eeVersion.trim().slice(0, 48) : '';
    const rawSenderPub =
      typeof body.senderPublicKey === 'string' && isValidE2EEPublicKeyJwk(body.senderPublicKey)
        ? body.senderPublicKey.trim()
        : undefined;
    const rawRecipientPub =
      typeof body.recipientPublicKey === 'string' && isValidE2EEPublicKeyJwk(body.recipientPublicKey)
        ? body.recipientPublicKey.trim()
        : undefined;

    const hasValidEncryption =
      rawCiphertext.length >= 16 &&
      rawCiphertext.length <= 6_500_000 &&
      rawIv.length >= 8 &&
      rawIv.length <= 64 &&
      Boolean(rawSenderPub) &&
      Boolean(rawRecipientPub);

    if (!recipientId || recipientId === chef.id) {
      res.status(400).json({ error: 'Valid recipient chef ID is required.' });
      return;
    }
    if (!hasValidEncryption && !text && !image) {
      res.status(400).json({ error: 'Message text, photo, or encrypted payload is required.' });
      return;
    }

    const foundRecipient = findChefById(recipientId);
    const recipient = foundRecipient
      ? {
          id: foundRecipient.id,
          email: foundRecipient.email,
          name: foundRecipient.name,
          title: foundRecipient.title,
          currentWorkplace: foundRecipient.currentWorkplace,
          experienceYears: foundRecipient.experienceYears,
          avatar: foundRecipient.avatar,
        }
      : {
          id: recipientId,
          email: typeof body.recipientEmail === 'string' ? body.recipientEmail.trim().toLowerCase() : undefined,
          name: cleanText(body.recipientName, 80, 'Chef'),
          title: cleanText(body.recipientRole, 80, 'Chef'),
          currentWorkplace: cleanText(body.recipientWorkplace, 100, 'Chefsbook Kitchen'),
          experienceYears: 5,
          avatar:
            typeof body.recipientAvatar === 'string' && isSafeHttpUrl(body.recipientAvatar)
              ? body.recipientAvatar
              : '',
        };

    const result = await sendDirectMessageInDb({
      id: clientMsgId,
      createdAtMs: clientCreatedAtMs,
      sender: chef,
      recipient,
      text: hasValidEncryption ? '' : text,
      image: hasValidEncryption ? undefined : image,
      ciphertext: hasValidEncryption ? rawCiphertext : undefined,
      iv: hasValidEncryption ? rawIv : undefined,
      e2eeVersion: hasValidEncryption ? rawVersion || 'ecdh-p256-aes256gcm-v1' : undefined,
      senderPublicKey: hasValidEncryption ? rawSenderPub : undefined,
      recipientPublicKey: hasValidEncryption ? rawRecipientPub : undefined,
    });

    res.status(result.deduplicated ? 200 : 201).json({
      message: result.message,
      deduplicated: result.deduplicated,
      notificationSent: result.notificationSent,
      pushDeliveredCount: result.pushDeliveredCount,
      threads: getMessageThreadsForChef(chef.id, chef.email),
    });
  });

  app.patch('/api/messages/threads/:participantId/read', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const participantId = cleanText(req.params.participantId, 128);
    if (!participantId) {
      res.status(400).json({ error: 'Participant ID required.' });
      return;
    }
    markThreadReadInDb(chef.id, participantId, chef.email);
    res.json({ ok: true });
  });

  // Web Push (Lock-screen & background OS notifications)
  app.get('/api/push/vapid-public-key', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ publicKey: getVapidPublicKey() });
  });

  app.post('/api/push/subscribe', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to subscribe to alerts.' });
      return;
    }
    const saved = savePushSubscriptionForChef({
      chefId: chef.id,
      chefEmail: chef.email,
      firebaseUid: chef.firebaseUid,
      subscription: req.body?.subscription,
    });
    if (!saved) {
      res.status(400).json({ error: 'Invalid Web Push subscription payload.' });
      return;
    }
    res.json({
      ok: true,
      subscribedCount: getSubscriptionCountForChef(chef.id, chef.email),
    });
  });

  app.post('/api/push/renew', (req, res) => {
    const oldEndpoint = typeof req.body?.oldEndpoint === 'string' ? req.body.oldEndpoint : '';
    const renewed = renewPushSubscription({
      oldEndpoint,
      subscription: req.body?.subscription,
    });
    if (!renewed) {
      res.status(404).json({ error: 'Existing push subscription not found for renewal.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/push/unsubscribe', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    if (endpoint) removePushSubscription(endpoint);
    res.json({ ok: true });
  });

  app.post('/api/push/test', async (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const sent = await sendWebPushToRecipients({
      recipientIds: [chef.id],
      recipientEmails: chef.email ? [chef.email] : undefined,
      recipientFirebaseUids: chef.firebaseUid ? [chef.firebaseUid] : undefined,
      payload: {
        title: 'Chefsbook Alerts Active',
        body: 'Background push notifications are active for private messages and feed posts even when the app is closed.',
        tag: `test-${chef.id}-${Date.now()}`,
        targetSection: 'feed',
      },
    });
    res.json({
      ok: true,
      sent,
      subscriptionCount: getSubscriptionCountForChef(chef.id, chef.email),
    });
  });

  // Merge permanently saved Firestore real chef profiles into active server directory (survives serverless restarts)
  app.post('/api/chefs/sync-cloud', async (req, res) => {
    const chef = extractBearerChef(req);
    const admin = extractAdminSession(req);
    if (!chef && !admin) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    await syncDeletedTombstonesForRequest(req);
    const callerEmail = (chef?.email || admin?.email || '').trim().toLowerCase();
    const isAdminCaller = Boolean(admin) || BOOTSTRAPPED_ADMIN_EMAILS.has(callerEmail);
    const deletedCloudList = Array.isArray(req.body?.deletedChefs) ? req.body.deletedChefs : [];
    if (deletedCloudList.length > 0) {
      const purgedCount = syncDeletedChefTombstonesFromCloud(deletedCloudList);
      if (purgedCount > 0) {
        const deletedIds = Array.from(getDeletedChefIds());
        deletePostsByAuthorIdsInDb(deletedIds);
        deleteStoriesByChefIdsInDb(deletedIds);
      }
    }
    const list = Array.isArray(req.body?.chefs) ? req.body.chefs : [];
    const maxBatch = isAdminCaller ? 2000 : 200;
    let mergedCount = 0;
    for (const item of list.slice(0, maxBatch)) {
      if (item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string') {
        const itemEmail = typeof item.email === 'string' ? item.email.trim().toLowerCase() : '';
        const isSelf = Boolean(
          chef && (item.id === chef.id || (itemEmail && itemEmail === chef.email.trim().toLowerCase()))
        );
        const merged = mergeCloudChefIntoDb(item as Partial<Chef> & { id: string; name: string }, {
          allowPrivateFields: isAdminCaller || isSelf,
          allowOverwriteComplete: isAdminCaller || isSelf,
        });
        if (merged) {
          mergedCount++;
          syncChefAvatarInFeedStore({ id: merged.id, avatar: merged.avatar, name: merged.name });
        }
      }
    }
    const boostsObj =
      req.body?.followerBoosts && typeof req.body.followerBoosts === 'object'
        ? (req.body.followerBoosts as Record<string, number>)
        : null;
    if (boostsObj) {
      const allowedAliases = chef?.firebaseUid
        ? [chef.id, `chef-g-${chef.firebaseUid.slice(0, 24)}`]
        : chef?.id
        ? [chef.id]
        : [];
      applyFollowerBoostsMapFromCloud(boostsObj, {
        isAdmin: isAdminCaller,
        allowedChefId: chef?.id,
        allowedAliases,
      });
    }
    void notifyIncompleteProfilesUnder30Pct({
      minThresholdPct: PROFILE_MINIMUM_COMPLETION_PCT,
    }).catch(() => {});
    res.json({ mergedCount, registeredCount: getRegisteredChefCount() });
  });

  // Update the signed-in chef's own profile (picture, headline, description, certificates, learning, skills, awards, <2 min video)
  app.patch('/api/chefs/me/profile', (req, res) => {
    const authChef = extractBearerChef(req);
    if (!authChef) {
      res.status(401).json({ error: 'Authentication required. Please sign in first.' });
      return;
    }
    const rememberMe = Boolean(req.body?.rememberMe ?? true);
    const result = updateChefProfileInDb({
      chef: authChef,
      body: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
      rememberFor30Days: rememberMe,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    syncChefAvatarInFeedStore({
      id: result.chef.id,
      avatar: result.chef.avatar,
      name: result.chef.name,
    });
    setSessionCookie(res, result.token, result.remembered);
    res.json({
      token: result.token,
      chef: result.chef,
      chefs: getPublicChefs(36),
      totalChefsCapacity: queryChefsPaginated({ page: 1, limit: 1 }).total,
      rememberedUntil: result.remembered ? result.exp : null,
    });
  });

  // Upload a chef intro, feed, or story video (raw binary up to 35 MB)
  app.post(
    '/api/chefs/me/video',
    express.raw({
      type: [
        'video/mp4',
        'video/webm',
        'video/quicktime',
        'video/x-m4v',
        'video/3gpp',
        'video/ogg',
        'application/octet-stream',
      ],
      limit: '35mb',
    }),
    (req, res) => {
      const authChef = extractBearerChef(req);
      if (!authChef) {
        res.status(401).json({ error: 'Authentication required. Please sign in first.' });
        return;
      }
      const durationSec = Number(req.headers['x-video-duration'] || req.query.duration || 0);
      const rawCtx = String(req.headers['x-video-context'] || req.query.context || 'profile').toLowerCase();
      const context: 'profile' | 'feed' | 'story' =
        rawCtx === 'feed' || rawCtx === 'story' ? rawCtx : 'profile';
      const contentType = String(req.headers['content-type'] || 'video/mp4');
      const result = saveUploadedChefVideo({
        chefId: authChef.id,
        buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        contentType,
        durationSec,
        context,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ videoUrl: result.videoUrl, durationSec: result.durationSec });
    }
  );

  // Stream uploaded chef intro videos with byte-range seeking support
  app.get('/api/chefs/video/:filename', (req, res) => {
    const resolved = resolveChefVideoFile(String(req.params.filename || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Video not found.' });
      return;
    }
    const stat = fs.statSync(resolved.filePath);
    const totalSize = stat.size;
    const range = req.headers.range;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', resolved.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(totalSize - 1, Number(match[2])) : totalSize - 1;
      if (start >= totalSize || end < start) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(resolved.filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    fs.createReadStream(resolved.filePath).pipe(res);
  });

  // Serve permanently persisted chef portrait avatars safely
  app.get('/api/chefs/avatar/:filename', (req, res) => {
    const resolved = resolveChefAvatarFile(String(req.params.filename || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Avatar not found.' });
      return;
    }
    res.setHeader('Content-Type', resolved.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    fs.createReadStream(resolved.filePath).pipe(res);
  });

  // Serve persisted uploaded feed photos safely
  app.get('/api/feed/media/:filename', (req, res) => {
    const resolved = resolveFeedMediaFile(String(req.params.filename || ''));
    if (!resolved) {
      res.status(404).json({ error: 'Media file not found.' });
      return;
    }
    res.setHeader('Content-Type', resolved.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    fs.createReadStream(resolved.filePath).pipe(res);
  });

  // Sharded Community Feed (Facebook/Instagram Algorithm, Newest, and Top sorting)
  app.get('/api/feed/communities', (req, res) => {
    sendCompressedJson(req, res, { communities: DEFAULT_COMMUNITIES }, 'feed:communities');
  });

  const parseIdList = (raw: unknown): string[] => {
    if (Array.isArray(raw)) {
      return raw
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean)
        .slice(0, 260);
    }
    if (typeof raw === 'string' && raw.trim()) {
      return raw
        .slice(0, 12000)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 260);
    }
    return [];
  };

  const handleFeedQueryRequest = async (
    req: express.Request,
    res: express.Response,
    rawInput: Record<string, unknown>
  ) => {
    const page = Math.max(1, Number(rawInput.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(rawInput.limit) || 25));
    const category = typeof rawInput.category === 'string' ? rawInput.category : 'All';
    const communityId = typeof rawInput.communityId === 'string' ? rawInput.communityId : 'all';
    const sort: 'algorithm' | 'friends' | 'new' | 'top' =
      rawInput.sort === 'top'
        ? 'top'
        : rawInput.sort === 'new'
        ? 'new'
        : rawInput.sort === 'friends'
        ? 'friends'
        : 'algorithm';
    const q = typeof rawInput.q === 'string' ? rawInput.q.slice(0, 80) : '';
    const forceRefresh = rawInput.refresh === '1' || rawInput.refresh === true;
    const rawSeed = Number(rawInput.seed);
    const seed = Number.isFinite(rawSeed) && rawSeed > 0 ? rawSeed : undefined;

    const excludeIds = parseIdList(rawInput.excludeIds ?? rawInput.exclude);
    const seenOnceIds = parseIdList(rawInput.seenOnceIds ?? rawInput.seenOnce);
    const seenTwiceIds = parseIdList(rawInput.seenTwiceIds ?? rawInput.seenTwice);

    const currentExt = getExternalFeeds();
    const hasRichExternalFeed =
      (currentExt.social?.length || 0) > 0 || (currentExt.media?.length || 0) > 10;

    if (!hasRichExternalFeed) {
      await Promise.race([
        syncSocialCommunityFeeds().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    } else {
      triggerSocialFeedBackgroundRefresh(forceRefresh);
    }

    const viewer = extractBearerChef(req);
    const followedAuthorIds = viewer ? getFollowingIdsForChef(viewer.id) : [];

    const result = queryCommunityFeed({
      page,
      limit,
      category,
      communityId,
      sort,
      q,
      viewerChefId: viewer?.id,
      followedAuthorIds,
      excludeIds,
      seenOnceIds,
      seenTwiceIds,
      seed,
    });

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    sendCompressedJson(req, res, result);
  };

  app.get('/api/feed/posts', async (req, res) => {
    await handleFeedQueryRequest(req, res, req.query as Record<string, unknown>);
  });

  app.post('/api/feed/query', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    await handleFeedQueryRequest(req, res, body);
  });

  app.get('/api/feed/user-uploads', (req, res) => {
    sendCompressedJson(req, res, { posts: getUserUploadedPosts() }, 'feed:user-uploads');
  });

  app.post('/api/feed/posts', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to publish community posts.' });
      return;
    }
    if (isChefRestricted(chef.id, chef.email)) {
      res.status(403).json({
        error: 'Your account is currently restricted by the administrator and cannot publish posts.',
      });
      return;
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const title = cleanText(body.title, 180);
    const textBody = cleanText(body.body, 2500);
    if (!title || !textBody) {
      res.status(400).json({ error: 'Post title and content are required.' });
      return;
    }
    const allowedCategories = new Set([
      'Recipe',
      'Book',
      'Menu',
      'Cooking Video',
      'Photo',
      'Job Posting',
      'General',
    ]);
    const rawCat = typeof body.category === 'string' ? body.category : 'General';
    const category = (allowedCategories.has(rawCat) ? rawCat : 'General') as CommunityPost['category'];
    const rawImage = typeof body.image === 'string' ? body.image.trim() : '';
    const rawVideo = typeof body.video === 'string' ? body.video.trim() : '';
    if (rawImage && rawImage.length > 7_000_000) {
      res.status(413).json({ error: 'Photo is too large to upload. Please select a smaller image.' });
      return;
    }
    if (rawVideo && rawVideo.length > 14_000_000) {
      res.status(413).json({ error: 'Video is too large. Please select a shorter clip.' });
      return;
    }
    const safePostImage =
      rawImage &&
      (rawImage.startsWith('data:image/') ||
        rawImage.startsWith('/api/feed/media/') ||
        rawImage.startsWith('/assets/aistudio/') ||
        isSafeHttpUrl(rawImage))
        ? rawImage
        : undefined;
    const safePostVideo =
      rawVideo &&
      (rawVideo.startsWith('data:video/') ||
        /^\/api\/chefs\/video\/[a-zA-Z0-9._-]+$/.test(rawVideo) ||
        isSafeHttpUrl(rawVideo))
        ? rawVideo
        : undefined;

    const normalizeSafeLink = (raw: unknown): string | undefined => {
      if (typeof raw !== 'string') return undefined;
      const trimmed = raw.trim();
      if (!trimmed) return undefined;
      const withScheme =
        /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
      if (!isSafeHttpUrl(withScheme)) return undefined;
      return withScheme.slice(0, 500);
    };

    const newPost: CommunityPost = {
      id: cleanText(body.id, 64, `post-${Date.now()}`),
      communityId: cleanText(body.communityId, 64) || DEFAULT_COMMUNITIES[0].id,
      communityName: cleanText(body.communityName, 64) || DEFAULT_COMMUNITIES[0].slug,
      authorId: chef.id,
      authorName: chef.name,
      authorRole: chef.title || 'Chef',
      authorWorkplace: chef.currentWorkplace || 'Independent Kitchen',
      authorExperienceYears:
        typeof chef.experienceYears === 'number' &&
        Number.isFinite(chef.experienceYears) &&
        chef.experienceYears >= 0
          ? Math.min(60, Math.round(chef.experienceYears))
          : 0,
      authorAvatar: chef.avatar || '',
      city: `${chef.city || 'Global'}, ${chef.country || 'International'}`,
      category,
      title,
      body: textBody,
      image: safePostImage,
      video: safePostVideo,
      externalUrl: normalizeSafeLink(body.externalUrl),
      isUserPost: true,
      timestamp: 'Just now',
      createdAtMs: Date.now(),
      likes: 1,
      views: 1,
      boostScore: 0,
      isBoosted: false,
      likedByMe: true,
      upvotes: 1,
      userVote: 1,
      savedByMe: false,
      comments: [],
    };
    const saved = addUserCommunityPost(newPost);

    // Notify friends/followers, community chefs & ALL active Web Push subscribers automatically when a new post is published
    const followers = getFollowerIdsForChef(chef.id);
    const communityChefs = getAllRegisteredChefIds(250);
    const pushWatchers = getSubscribedChefIds();
    const recipients = Array.from(new Set([...followers, ...communityChefs, ...pushWatchers])).filter(
      (id) => id !== chef.id
    );
    const recipientEmails = getRegisteredChefEmailsForIds(recipients);
    if (recipients.length > 0) {
      const notifLinkUrl =
        sanitizeHttpUrl(saved.externalUrl) ||
        extractFirstSafeHttpUrl(saved.body) ||
        extractFirstSafeHttpUrl(saved.title);
      pushChefNotification({
        recipientIds: recipients,
        recipientEmails,
        type: 'post',
        actorId: chef.id,
        actorEmail: chef.email,
        actorName: chef.name,
        actorAvatar: chef.avatar || '',
        title: `${chef.name} shared a new ${category.toLowerCase()}`,
        body: title,
        targetSection: 'feed',
        targetId: saved.id,
        linkUrl: notifLinkUrl,
      });
    }

    res.status(201).json({ post: saved });
  });

  app.post('/api/feed/sync-cloud', (req, res) => {
    const chef = extractBearerChef(req);
    const admin = extractAdminSession(req);
    if (!chef && !admin) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const callerEmail = (chef?.email || admin?.email || '').trim().toLowerCase();
    const isAdminCaller = Boolean(admin) || BOOTSTRAPPED_ADMIN_EMAILS.has(callerEmail);
    const posts = Array.isArray(req.body?.posts) ? (req.body.posts as CommunityPost[]) : [];
    const result = mergeCloudPostsIntoDb(posts, {
      isAdmin: isAdminCaller,
      allowedAuthorId: chef?.id,
    });
    res.json({ ok: true, ...result });
  });

  const handleEditUserPost = (req: express.Request, res: express.Response) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to edit posts.' });
      return;
    }
    if (isChefRestricted(chef.id, chef.email)) {
      res.status(403).json({
        error: 'Your account is currently restricted by the administrator and cannot edit posts.',
      });
      return;
    }
    const postId = cleanText(req.params.id, 80);
    const existing = getUserCommunityPostById(postId);
    if (!existing) {
      res.status(404).json({ error: 'Post not found or cannot be edited.' });
      return;
    }
    const isAdmin = Boolean(extractAdminSession(req));
    if (existing.authorId !== chef.id && !isAdmin) {
      res.status(403).json({ error: 'You can only edit your own posts.' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const allowedCategories = new Set([
      'Recipe',
      'Book',
      'Menu',
      'Cooking Video',
      'Photo',
      'Job Posting',
      'General',
    ]);

    const nextTitle =
      body.title !== undefined ? cleanText(body.title, 180) : existing.title;
    const nextBody =
      body.body !== undefined ? cleanText(body.body, 3000) : existing.body;
    if (!nextTitle || !nextBody) {
      res.status(400).json({ error: 'Post title and content cannot be empty.' });
      return;
    }

    const rawCat = typeof body.category === 'string' ? body.category : existing.category;
    const nextCategory = (
      allowedCategories.has(rawCat) ? rawCat : existing.category
    ) as CommunityPost['category'];

    let nextExternalUrl: string | null | undefined = undefined;
    if (body.externalUrl !== undefined) {
      const rawUrl = typeof body.externalUrl === 'string' ? body.externalUrl.trim() : '';
      if (!rawUrl) {
        nextExternalUrl = null;
      } else {
        const withScheme =
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
        if (!isSafeHttpUrl(withScheme)) {
          res.status(400).json({ error: 'Please enter a valid http:// or https:// link.' });
          return;
        }
        nextExternalUrl = withScheme.slice(0, 500);
      }
    }

    let nextImage: string | null | undefined = undefined;
    if (body.image !== undefined) {
      const rawImg = typeof body.image === 'string' ? body.image.trim() : '';
      if (!rawImg) {
        nextImage = null;
      } else if (rawImg.length > 7_000_000) {
        res.status(413).json({ error: 'Photo is too large. Please select a smaller image.' });
        return;
      } else if (
        rawImg.startsWith('data:image/') ||
        rawImg.startsWith('/api/feed/media/') ||
        rawImg.startsWith('/assets/aistudio/') ||
        isSafeHttpUrl(rawImg)
      ) {
        nextImage = rawImg;
      }
    }

    let nextVideo: string | null | undefined = undefined;
    if (body.video !== undefined) {
      const rawVid = typeof body.video === 'string' ? body.video.trim() : '';
      if (!rawVid) {
        nextVideo = null;
      } else if (rawVid.length > 14_000_000) {
        res.status(413).json({ error: 'Video is too large. Please select a shorter clip.' });
        return;
      } else if (
        rawVid.startsWith('data:video/') ||
        /^\/api\/chefs\/video\/[a-zA-Z0-9._-]+$/.test(rawVid) ||
        isSafeHttpUrl(rawVid)
      ) {
        nextVideo = rawVid;
      }
    }

    const nextCommunityId =
      typeof body.communityId === 'string' && body.communityId.trim()
        ? cleanText(body.communityId, 64)
        : undefined;
    const nextCommunityName =
      typeof body.communityName === 'string' && body.communityName.trim()
        ? cleanText(body.communityName, 64)
        : undefined;

    const updated = updateUserCommunityPost(postId, {
      title: nextTitle,
      body: nextBody,
      category: nextCategory,
      communityId: nextCommunityId,
      communityName: nextCommunityName,
      externalUrl: nextExternalUrl,
      image: nextImage,
      video: nextVideo,
    });
    if (!updated) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    res.json({ post: updated });
  };

  app.put('/api/feed/posts/:id', handleEditUserPost);

  app.delete('/api/feed/posts/:id', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to delete posts.' });
      return;
    }
    const postId = cleanText(req.params.id, 80);
    const existing = getUserCommunityPostById(postId);
    if (!existing) {
      res.status(404).json({ error: 'Post not found or cannot be deleted.' });
      return;
    }
    const isAdmin = Boolean(extractAdminSession(req));
    if (existing.authorId !== chef.id && !isAdmin) {
      res.status(403).json({ error: 'You can only delete your own posts.' });
      return;
    }
    const ok = deleteUserCommunityPost(postId);
    if (!ok) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    res.json({ ok: true, id: postId });
  });

  app.patch('/api/feed/posts/:id', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const postId = cleanText(req.params.id, 80);
    const actionType = req.body?.action;
    if (
      actionType !== 'view' &&
      actionType !== 'save' &&
      isChefRestricted(chef.id, chef.email)
    ) {
      res.status(403).json({
        error: 'Your account is currently restricted by the administrator and cannot interact or comment.',
      });
      return;
    }
    if (actionType === 'edit') {
      handleEditUserPost(req, res);
      return;
    }
    let updated: CommunityPost | null = null;
    let commentTextForNotif = '';

    if (actionType === 'vote') {
      const dir = req.body?.dir === -1 ? -1 : 1;
      updated = mutateCommunityPost(postId, { type: 'vote', dir });
    } else if (actionType === 'like') {
      updated = mutateCommunityPost(postId, { type: 'like' });
    } else if (actionType === 'react') {
      const allowedReactions = new Set(['like', 'fire', 'chef', 'clap', 'yum']);
      const rawReaction = typeof req.body?.reaction === 'string' ? req.body.reaction : 'like';
      const reaction = (allowedReactions.has(rawReaction) ? rawReaction : 'like') as
        | 'like'
        | 'fire'
        | 'chef'
        | 'clap'
        | 'yum';
      updated = mutateCommunityPost(postId, { type: 'react', reaction });
    } else if (actionType === 'share') {
      updated = mutateCommunityPost(postId, { type: 'share' });
    } else if (actionType === 'view') {
      updated = mutateCommunityPost(postId, { type: 'view' });
    } else if (actionType === 'save') {
      updated = mutateCommunityPost(postId, { type: 'save' });
    } else if (actionType === 'comment') {
      const text = cleanText(req.body?.text, 600);
      if (!text) {
        res.status(400).json({ error: 'Comment text is required.' });
        return;
      }
      commentTextForNotif = text;
      updated = mutateCommunityPost(postId, { type: 'comment', author: chef.name, text });
    } else {
      res.status(400).json({ error: 'Invalid post mutation action.' });
      return;
    }

    if (!updated) {
      res.status(404).json({ error: 'Community post not found.' });
      return;
    }

    if (updated.authorId && updated.authorId !== chef.id) {
      const postAuthor = findChefById(updated.authorId);
      const authorEmails = postAuthor?.email ? [postAuthor.email] : undefined;
      if (actionType === 'comment') {
        pushChefNotification({
          recipientIds: [updated.authorId],
          recipientEmails: authorEmails,
          type: 'comment',
          actorId: chef.id,
          actorEmail: chef.email,
          actorName: chef.name,
          actorAvatar: chef.avatar || '',
          title: `${chef.name} commented on your post`,
          body: commentTextForNotif,
          targetSection: 'feed',
          targetId: updated.id,
        });
      } else if (actionType === 'like' && updated.likedByMe) {
        pushChefNotification({
          recipientIds: [updated.authorId],
          recipientEmails: authorEmails,
          type: 'like',
          actorId: chef.id,
          actorEmail: chef.email,
          actorName: chef.name,
          actorAvatar: chef.avatar || '',
          title: `${chef.name} liked your post`,
          body: updated.title,
          targetSection: 'feed',
          targetId: updated.id,
        });
      }
    }

    res.json({ post: updated });
  });

  // 24-Hour Shared Stories (visible to all connected/community chefs, auto-expires after 24h)
  app.get('/api/stories', async (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const forceRefresh = req.query.refresh === '1';
    const currentStories = getActiveChefStories(Date.now(), chef.id);
    const ext = getExternalFeeds();
    const lastSocialMs = ext.meta?.social?.lastSyncedAt ? Date.parse(ext.meta.social.lastSyncedAt) : 0;
    const socialStaleMs = Number.isFinite(lastSocialMs) ? Date.now() - lastSocialMs : Infinity;

    if (currentStories.length < 6) {
      pushLiveSocialAndMediaStories();
      await Promise.race([
        Promise.allSettled([
          syncSocialCommunityFeeds().catch(() => {}),
          syncMediaFeed().catch(() => {}),
        ]),
        new Promise((resolve) => setTimeout(resolve, 1200)),
      ]);
      pushLiveSocialAndMediaStories();
    } else if (forceRefresh || socialStaleMs > 120_000) {
      pushLiveSocialAndMediaStories();
      if (socialStaleMs > 60_000) {
        triggerSocialFeedBackgroundRefresh(forceRefresh);
      }
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      stories: getActiveChefStories(Date.now(), chef.id),
      serverNowMs: Date.now(),
    });
  });

  app.post('/api/stories', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to upload a 24-hour story.' });
      return;
    }
    if (isChefRestricted(chef.id, chef.email)) {
      res.status(403).json({
        error: 'Your account is currently restricted by the administrator and cannot post stories.',
      });
      return;
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const title = cleanText(body.title, 140);
    const rawImage = typeof body.mediaImage === 'string' ? body.mediaImage.trim() : '';
    const rawVideo = typeof body.mediaVideo === 'string' ? body.mediaVideo.trim() : '';

    if (rawImage && rawImage.length > 7_000_000) {
      res.status(413).json({ error: 'Story photo is too large. Please select a smaller image.' });
      return;
    }
    if (rawVideo && rawVideo.length > 14_000_000) {
      res.status(413).json({ error: 'Story video is too large. Please select a shorter clip.' });
      return;
    }

    const safeImage =
      rawImage &&
      (rawImage.startsWith('data:image/') ||
        rawImage.startsWith('/api/feed/media/') ||
        rawImage.startsWith('/assets/aistudio/') ||
        isSafeHttpUrl(rawImage))
        ? rawImage
        : '';
    const safeVideo =
      rawVideo &&
      (rawVideo.startsWith('data:video/') ||
        /^\/api\/chefs\/video\/[a-zA-Z0-9._-]+$/.test(rawVideo) ||
        isSafeHttpUrl(rawVideo))
        ? rawVideo
        : undefined;

    if (!title) {
      res.status(400).json({ error: 'Story caption or title is required.' });
      return;
    }
    if (!safeImage && !safeVideo) {
      res.status(400).json({ error: 'Please attach a photo or video for your 24-hour story.' });
      return;
    }

    const story = addChefStoryInDb({
      id: typeof body.id === 'string' ? body.id : undefined,
      chef,
      title,
      mediaImage: safeImage,
      mediaVideo: safeVideo,
      createdAtMs: typeof body.createdAtMs === 'number' ? body.createdAtMs : undefined,
    });

    const followers = getFollowerIdsForChef(chef.id);
    const communityChefs = getAllRegisteredChefIds(250);
    const pushWatchers = getSubscribedChefIds();
    const recipients = Array.from(new Set([...followers, ...communityChefs, ...pushWatchers])).filter(
      (id) => id !== chef.id
    );
    const recipientEmails = getRegisteredChefEmailsForIds(recipients);
    if (recipients.length > 0) {
      pushChefNotification({
        recipientIds: recipients,
        recipientEmails,
        type: 'post',
        actorId: chef.id,
        actorEmail: chef.email,
        actorName: chef.name,
        actorAvatar: chef.avatar || '',
        title: `${chef.name} posted a 24h story`,
        body: story.title,
        targetSection: 'feed',
        targetId: story.id,
      });
    }

    res.status(201).json({
      story,
      stories: getActiveChefStories(Date.now(), chef.id),
      serverNowMs: Date.now(),
    });
  });

  app.post('/api/stories/sync-cloud', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const list = Array.isArray(req.body?.stories) ? req.body.stories : [];
    const stories = mergeCloudStoriesIntoDb(list, chef.id);
    res.json({ stories, serverNowMs: Date.now() });
  });

  app.patch('/api/stories/:id', (req, res) => {
    const chef = extractBearerChef(req);
    if (!chef) {
      res.status(401).json({ error: 'Authentication required to interact with stories.' });
      return;
    }
    const storyId = cleanText(req.params.id, 120);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const actionType = body.action;
    if (actionType !== 'view' && isChefRestricted(chef.id, chef.email)) {
      res.status(403).json({
        error: 'Your account is currently restricted by the administrator and cannot react or comment on stories.',
      });
      return;
    }

    let result: ReturnType<typeof mutateChefStoryInDb>;
    if (actionType === 'like') {
      result = mutateChefStoryInDb(storyId, chef, { type: 'like' });
    } else if (actionType === 'view') {
      result = mutateChefStoryInDb(storyId, chef, { type: 'view' });
    } else if (actionType === 'comment') {
      const text = cleanText(body.text, 400);
      if (!text) {
        res.status(400).json({ error: 'Comment text is required.' });
        return;
      }
      result = mutateChefStoryInDb(storyId, chef, { type: 'comment', text });
    } else {
      res.status(400).json({ error: 'Unsupported story action.' });
      return;
    }

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const updatedStory = result.story;
    if (updatedStory.chefId && updatedStory.chefId !== chef.id) {
      const storyAuthor = findChefById(updatedStory.chefId);
      if (actionType === 'like' && result.likedNow) {
        pushChefNotification({
          recipientIds: [updatedStory.chefId],
          recipientEmails: storyAuthor?.email ? [storyAuthor.email] : undefined,
          type: 'like',
          actorId: chef.id,
          actorEmail: chef.email,
          actorName: chef.name,
          actorAvatar: chef.avatar || '',
          title: `${chef.name} liked your story`,
          body: updatedStory.title,
          targetSection: 'feed',
          targetId: updatedStory.id,
        });
      } else if (actionType === 'comment') {
        pushChefNotification({
          recipientIds: [updatedStory.chefId],
          recipientEmails: storyAuthor?.email ? [storyAuthor.email] : undefined,
          type: 'comment',
          actorId: chef.id,
          actorEmail: chef.email,
          actorName: chef.name,
          actorAvatar: chef.avatar || '',
          title: `${chef.name} commented on your story`,
          body: cleanText(body.text, 140),
          targetSection: 'feed',
          targetId: updatedStory.id,
        });
      }
    }

    res.json({ story: updatedStory, serverNowMs: Date.now() });
  });

  app.delete('/api/stories/:id', (req, res) => {
    const chef = extractBearerChef(req);
    const admin = extractAdminSession(req);
    if (!chef && !admin) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const result = deleteChefStoryInDb(
      cleanText(req.params.id, 120),
      chef?.id || '',
      Boolean(admin)
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true, stories: getActiveChefStories(Date.now(), chef?.id), serverNowMs: Date.now() });
  });

  // Scale Topology & Routing Diagnostics
  app.get('/api/scale/topology', (req, res) => {
    sendCompressedJson(req, res, getScaleTopologyReport(getRegisteredChefCount()));
  });

  // Admin Auth: Email + Password Login and Forgot/Reset Password with OTP
  app.post('/api/admin/login', (req, res) => {
    const result = loginAdmin({
      email: req.body?.email,
      password: req.body?.password,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      token: result.token,
      adminEmail: result.adminEmail,
    });
  });

  app.post('/api/admin/forgot-password', async (req, res) => {
    const result = await issueAdminResetOtp(req.body?.email);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      email: result.email,
      expiresInSeconds: result.expiresInSeconds,
      deliveryMode: result.deliveryMode,
    });
  });

  app.post('/api/admin/reset-password', (req, res) => {
    const result = resetAdminPasswordWithOtp({
      email: req.body?.email,
      otp: req.body?.otp,
      newPassword: req.body?.newPassword,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      token: result.token,
      adminEmail: result.adminEmail,
    });
  });

  // Admin Database: Full chef records (Admin token required; paginated across 1,000,000+ chef network)
  app.get('/api/admin/chefs', async (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    await syncDeletedTombstonesForRequest(req);
    res.setHeader('Cache-Control', 'no-store');
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
    const scope = req.query.scope === 'registered' ? 'registered' : 'all';

    if (scope === 'registered') {
      const regChefs = getAllChefsAdmin();
      const qLower = q.toLowerCase();
      const filtered = q
        ? regChefs.filter(
            (c) =>
              (c.name || '').toLowerCase().includes(qLower) ||
              (c.email || '').toLowerCase().includes(qLower) ||
              (c.phone || '').toLowerCase().includes(qLower) ||
              (c.currentWorkplace || '').toLowerCase().includes(qLower)
          )
        : regChefs;
      sendCompressedJson(req, res, {
        chefs: filtered.slice((page - 1) * limit, page * limit),
        total: filtered.length,
        registeredCount: regChefs.length,
        networkCapacity: queryChefsPaginated({ page: 1, limit: 1 }).total,
        totalEmailVerified: regChefs.filter((c) => c.emailVerified).length,
        page,
        limit,
        hasMore: page * limit < filtered.length,
        adminEmail: admin.email,
      });
      return;
    }

    const result = queryChefsPaginated({
      page,
      limit,
      q,
      includePrivate: true,
    });
    sendCompressedJson(req, res, {
      ...result,
      adminEmail: admin.email,
    });
  });

  app.get('/api/admin/chefs/export', async (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    await syncDeletedTombstonesForRequest(req);
    const format = req.query.format === 'csv' ? 'csv' : req.query.format === 'txt' ? 'txt' : 'json';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 80) : '';
    const onlyWithContact = req.query.contactOnly === '1';
    const emailsOnly = req.query.emailsOnly === '1';

    if (emailsOnly) {
      const { records, summary } = exportAllChefEmailRecords();
      const filteredEmails = q
        ? records.filter(
            (r) =>
              r.email.toLowerCase().includes(q) ||
              r.name.toLowerCase().includes(q) ||
              r.phone.toLowerCase().includes(q) ||
              r.workplace.toLowerCase().includes(q) ||
              r.city.toLowerCase().includes(q) ||
              r.country.toLowerCase().includes(q)
          )
        : records;

      res.setHeader('X-Export-Emails-Count', String(filteredEmails.length));
      res.setHeader('X-Export-Total-Chefs', String(summary.totalChefs));
      res.setHeader('X-Export-Account-Count', String(summary.registeredAccountEmailsCount));
      res.setHeader('X-Export-Bio-Count', String(summary.bioExtractedEmailsCount));
      res.setHeader('X-Export-Without-Email-Count', String(summary.withoutEmailCount));
      res.setHeader('Cache-Control', 'no-store');

      if (format === 'txt') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="chefsbook-all-email-ids.txt"');
        res.send(filteredEmails.map((r) => r.email).join('\n'));
        return;
      }

      if (format === 'csv') {
        const headers = [
          'Email',
          'Name',
          'Phone',
          'EmailSource',
          'Status',
          'Title',
          'Workplace',
          'City',
          'Country',
          'Verified',
          'EmailVerified',
          'RegisteredAt',
          'LastLoginAt',
        ];
        const rows = filteredEmails.map((r) =>
          [
            escapeCsvCell(r.email),
            escapeCsvCell(r.name),
            escapeCsvCell(r.phone),
            escapeCsvCell(r.source),
            escapeCsvCell(r.accountStatus),
            escapeCsvCell(r.title),
            escapeCsvCell(r.workplace),
            escapeCsvCell(r.city),
            escapeCsvCell(r.country),
            escapeCsvCell(r.verified ? 'Yes' : 'No'),
            escapeCsvCell(r.emailVerified ? 'Yes' : 'No'),
            escapeCsvCell(r.registeredAt),
            escapeCsvCell(r.lastLoginAt),
          ].join(',')
        );
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="chefsbook-all-email-ids.csv"');
        res.send(`${headers.join(',')}\n${rows.join('\n')}`);
        return;
      }

      res.json({
        total: filteredEmails.length,
        adminEmail: admin.email,
        summary,
        emails: filteredEmails,
      });
      return;
    }

    const allChefs = getAllChefsAdmin();
    const filtered = allChefs.filter((c) => {
      if (onlyWithContact && !c.email && !c.phone) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.currentWorkplace.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q) ||
        c.country.toLowerCase().includes(q)
      );
    });

    if (format === 'csv') {
      const headers = [
        'ID',
        'Name',
        'Email',
        'Phone',
        'Title',
        'Workplace',
        'City',
        'Country',
        'Status',
        'Verified',
        'EmailVerified',
        'ProfileCompletionPct',
        'FollowersCount',
        'LoginCount',
        'RegisteredAt',
        'LastLoginAt',
      ];
      const rows = filtered.map((c) => {
        const comp = computeChefProfileCompleteness(c);
        return [
          escapeCsvCell(c.id),
          escapeCsvCell(c.name),
          escapeCsvCell(c.email),
          escapeCsvCell(c.phone),
          escapeCsvCell(c.title),
          escapeCsvCell(c.currentWorkplace),
          escapeCsvCell(c.city),
          escapeCsvCell(c.country),
          escapeCsvCell(c.accountStatus || 'active'),
          escapeCsvCell(c.verified ? 'Yes' : 'No'),
          escapeCsvCell(c.emailVerified ? 'Yes' : 'No'),
          escapeCsvCell(`${comp.percentage}%`),
          escapeCsvCell(c.followersCount ?? 0),
          escapeCsvCell(c.loginCount ?? 1),
          escapeCsvCell(c.registeredAt || ''),
          escapeCsvCell(c.lastLoginAt || ''),
        ].join(',');
      });
      const csvBody = `${headers.join(',')}\n${rows.join('\n')}`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="chefsbook-users-contacts.csv"');
      res.setHeader('Cache-Control', 'no-store');
      res.send(csvBody);
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      total: filtered.length,
      adminEmail: admin.email,
      chefs: filtered,
    });
  });

  app.post('/api/admin/chefs', (req, res) => {
    const chef = extractBearerChef(req);
    const admin = extractAdminSession(req);
    if (!chef && !admin) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const result = createChefRecordInDb(
      (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json({
      chef: result.chef,
      chefs: admin ? getAllChefsAdmin() : getPublicChefs(36),
    });
  });

  app.patch('/api/admin/chefs/:id', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const chefId = cleanText(req.params.id, 128);
    const result = adminUpdateChefInDb(
      chefId,
      (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    syncChefAvatarInFeedStore({
      id: result.chef.id,
      avatar: result.chef.avatar,
      name: result.chef.name,
    });
    res.json({ chef: result.chef });
  });

  app.patch('/api/admin/chefs/:id/status', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const chefId = cleanText(req.params.id, 128);
    const result = moderateChefAccountInDb(chefId, {
      accountStatus: req.body?.accountStatus,
      reason: req.body?.reason,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ chef: result.chef });
  });

  app.post('/api/admin/chefs/bulk-delete', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const rawTargets = Array.isArray(req.body?.targets) ? req.body.targets : [];
    const hintsById: Record<string, { firebaseUid?: string; email?: string }> = {};
    const collectedIds: string[] = [];
    for (const item of rawIds) {
      if (typeof item === 'string') {
        const clean = cleanText(item, 128);
        if (clean) collectedIds.push(clean);
      }
    }
    for (const t of rawTargets) {
      if (!t || typeof t !== 'object') continue;
      const obj = t as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? cleanText(obj.id, 128) : '';
      if (!id) continue;
      if (!collectedIds.includes(id)) collectedIds.push(id);
      hintsById[id] = {
        firebaseUid: typeof obj.firebaseUid === 'string' ? cleanText(obj.firebaseUid, 128) : undefined,
        email: typeof obj.email === 'string' ? cleanText(obj.email, 160) : undefined,
      };
    }
    if (collectedIds.length === 0) {
      res.status(400).json({ error: 'Select at least one chef account to delete.' });
      return;
    }
    const result = adminBulkDeleteChefsInDb(collectedIds, hintsById);
    if (result.deletedIds.length > 0) {
      deletePostsByAuthorIdsInDb(result.deletedIds);
      deleteStoriesByChefIdsInDb(result.deletedIds);
    }
    const regChefs = getAllChefsAdmin();
    res.json({
      ...result,
      registeredCount: regChefs.length,
      totalEmailVerified: regChefs.filter((c) => c.emailVerified).length,
    });
  });

  app.delete('/api/admin/chefs/:id', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const chefId = cleanText(req.params.id, 128);
    const bodyObj = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const hintEmail =
      typeof bodyObj.email === 'string'
        ? cleanText(bodyObj.email, 160)
        : typeof req.query.email === 'string'
        ? cleanText(req.query.email, 160)
        : undefined;
    const hintUid =
      typeof bodyObj.firebaseUid === 'string'
        ? cleanText(bodyObj.firebaseUid, 128)
        : typeof req.query.firebaseUid === 'string'
        ? cleanText(req.query.firebaseUid, 128)
        : undefined;
    const result = adminDeleteChefInDb(chefId, { email: hintEmail, firebaseUid: hintUid });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    deletePostsByAuthorIdsInDb(result.deletedIds);
    deleteStoriesByChefIdsInDb(result.deletedIds);
    const regChefs = getAllChefsAdmin();
    res.json({
      ...result,
      registeredCount: regChefs.length,
      totalEmailVerified: regChefs.filter((c) => c.emailVerified).length,
    });
  });

  app.patch('/api/admin/chefs/:id/verify', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const updated = toggleChefVerifiedInDb(String(req.params.id || ''));
    if (!updated) {
      res.status(404).json({ error: 'Chef not found.' });
      return;
    }
    res.json({ chef: updated });
  });

  app.post('/api/admin/chefs/:id/followers-boost', async (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const chefId = cleanText(req.params.id, 128);
    const addFollowers =
      typeof req.body?.addFollowers === 'number' ? req.body.addFollowers : undefined;
    const setFollowers =
      typeof req.body?.setFollowers === 'number' ? req.body.setFollowers : undefined;
    const result = boostChefFollowersInDb(chefId, { addFollowers, setFollowers });
    const fbTokenHeader =
      typeof req.headers['x-firebase-id-token'] === 'string'
        ? req.headers['x-firebase-id-token'].trim()
        : '';
    let cloudSynced = false;
    if (fbTokenHeader) {
      cloudSynced = await syncFollowerBoostToFirestoreRest({
        aliases: result.aliases,
        followersCount: result.followersCount,
        idToken: fbTokenHeader,
        firebaseUid: result.chef?.firebaseUid,
      }).catch(() => false);
    }
    res.json({
      ok: true,
      chefId: result.chefId,
      followersCount: result.followersCount,
      cloudSynced,
      chef: result.chef,
      chefs: result.chef ? [result.chef] : [],
    });
  });

  // Admin Campaign: Send direct message + notification exclusively to chefs under 60% profile completeness
  app.post('/api/admin/chefs/notify-incomplete', async (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const minThresholdPct =
      typeof body.minThresholdPct === 'number' && body.minThresholdPct > 0 && body.minThresholdPct <= 100
        ? Math.round(body.minThresholdPct)
        : PROFILE_MINIMUM_COMPLETION_PCT;
    const customMessage =
      typeof body.customMessage === 'string' ? body.customMessage.trim().slice(0, 800) : '';
    const resendToAll = Boolean(body.resendToAll);
    const senderChef = findChefById(cleanText(body.senderChefId, 128));

    const summary = await notifyIncompleteProfilesUnder30Pct({
      senderChef,
      minThresholdPct,
      customMessage: customMessage || undefined,
      resendToAll,
    });
    res.json({ ok: true, ...summary });
  });

  // Admin Account Activity, Declared Locations & Public Communications Overview (preserves E2EE DM privacy)
  app.get('/api/admin/activity', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 80) : '';
    const limit = Math.min(150, Math.max(10, Number(req.query.limit) || 60));

    const allChefs = getAllChefsAdmin();
    const userPosts = queryAllPostsForAdmin({ scope: 'user', limit: 200 }).posts;
    const activeStories = queryAllStoriesForAdmin({}).stories;

    const postsByChef = new Map<string, number>();
    const commentsByAuthor = new Map<string, number>();
    for (const p of userPosts) {
      postsByChef.set(p.authorId, (postsByChef.get(p.authorId) || 0) + 1);
      for (const c of p.comments || []) {
        const key = c.author.trim().toLowerCase();
        commentsByAuthor.set(key, (commentsByAuthor.get(key) || 0) + 1);
      }
    }
    const storiesByChef = new Map<string, number>();
    for (const s of activeStories) {
      storiesByChef.set(s.chefId, (storiesByChef.get(s.chefId) || 0) + 1);
    }

    let onlineNowCount = 0;
    let belowMinCount = 0;
    let restrictedCount = 0;
    let hiddenCount = 0;
    let blockedCount = 0;

    const enrichedMembers = allChefs.map((c) => {
      const comp = computeChefProfileCompleteness(c);
      if (c.isOnline) onlineNowCount += 1;
      if (comp.percentage < PROFILE_MINIMUM_COMPLETION_PCT) belowMinCount += 1;
      if (c.accountStatus === 'restricted') restrictedCount += 1;
      if (c.accountStatus === 'hidden') hiddenCount += 1;
      if (c.accountStatus === 'blocked') blockedCount += 1;
      return {
        id: c.id,
        name: c.name,
        email: c.email,
        phone: c.phone,
        title: c.title,
        currentWorkplace: c.currentWorkplace,
        city: c.city,
        country: c.country,
        isOnline: Boolean(c.isOnline),
        lastActiveAtMs: c.lastActiveAtMs,
        registeredAt: c.registeredAt,
        lastLoginAt: c.lastLoginAt,
        loginCount: c.loginCount ?? 1,
        accountStatus: c.accountStatus || 'active',
        moderationReason: c.moderationReason,
        profilePct: comp.percentage,
        verified: c.verified,
        followersCount: c.followersCount ?? 0,
        followingCount: c.followingCount ?? 0,
        postsCount: postsByChef.get(c.id) || 0,
        commentsWrittenCount: commentsByAuthor.get(c.name.trim().toLowerCase()) || 0,
        storiesCount: storiesByChef.get(c.id) || 0,
      };
    });

    const filteredMembers = enrichedMembers
      .filter((m) => {
        if (!q) return true;
        return (
          m.name.toLowerCase().includes(q) ||
          m.email.toLowerCase().includes(q) ||
          m.phone.toLowerCase().includes(q) ||
          m.city.toLowerCase().includes(q) ||
          m.country.toLowerCase().includes(q) ||
          m.accountStatus.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
        return (
          Date.parse(b.lastLoginAt || b.registeredAt || '') -
          Date.parse(a.lastLoginAt || a.registeredAt || '')
        );
      })
      .slice(0, limit);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      adminEmail: admin.email,
      minThresholdPct: PROFILE_MINIMUM_COMPLETION_PCT,
      summary: {
        totalChefs: allChefs.length,
        onlineNowCount,
        belowMinCount,
        restrictedCount,
        hiddenCount,
        blockedCount,
        totalUserPosts: userPosts.length,
        totalActiveStories: activeStories.length,
      },
      members: filteredMembers,
      outreachLogs: getAdminOutreachLogs(60),
      recentPublicPosts: userPosts.slice(0, 25).map((p) => ({
        id: p.id,
        title: p.title,
        authorId: p.authorId,
        authorName: p.authorName,
        category: p.category,
        timestamp: p.timestamp,
        likes: p.likes,
        shares: p.shares ?? 0,
        views: p.views ?? 0,
        commentsCount: (p.comments || []).length,
      })),
      recentStories: activeStories.slice(0, 25).map((s) => ({
        id: s.id,
        title: s.title,
        chefId: s.chefId,
        chefName: s.chefName,
        timeAgo: s.timeAgo,
        likes: s.likes ?? 0,
        views: s.views ?? 0,
        commentsCount: (s.comments || []).length,
      })),
    });
  });

  // Admin Boost & Algorithm Management (Likes, Views, Shares, Comments & Ranking Weight for ALL Posts & Reels)
  app.get('/api/admin/posts', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
    const rawScope =
      typeof req.query.scope === 'string'
        ? req.query.scope
        : typeof req.query.filter === 'string'
        ? req.query.filter
        : 'all';
    const scope =
      rawScope === 'user' || rawScope === 'feed' || rawScope === 'reels' ? rawScope : 'all';
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 80));
    const result = queryAllPostsForAdmin({ q, scope, limit });
    res.json({ ...result, adminEmail: admin.email });
  });

  app.post('/api/admin/posts/boost-all', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const rawScope =
      typeof req.body?.scope === 'string'
        ? req.body.scope
        : typeof req.body?.filter === 'string'
        ? req.body.filter
        : 'user';
    const scope =
      rawScope === 'user' || rawScope === 'feed' || rawScope === 'reels' || rawScope === 'all'
        ? rawScope
        : 'user';
    const result = adminBoostMultiplePosts({
      scope,
      addLikes: typeof req.body?.addLikes === 'number' ? req.body.addLikes : undefined,
      addViews: typeof req.body?.addViews === 'number' ? req.body.addViews : undefined,
      addShares: typeof req.body?.addShares === 'number' ? req.body.addShares : undefined,
      addBoostScore:
        typeof req.body?.addBoostScore === 'number' ? req.body.addBoostScore : undefined,
      setBoosted: typeof req.body?.setBoosted === 'boolean' ? req.body.setBoosted : undefined,
    });
    res.json(result);
  });

  app.post('/api/admin/posts/:id/boost', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const postId = cleanText(req.params.id, 128);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawComment =
      body.addComment && typeof body.addComment === 'object'
        ? (body.addComment as { author?: unknown; text?: unknown })
        : null;
    const commentText = rawComment && typeof rawComment.text === 'string' ? rawComment.text.trim() : '';
    const commentAuthor =
      rawComment && typeof rawComment.author === 'string' && rawComment.author.trim()
        ? rawComment.author.trim()
        : 'Dr Supritam Basu';

    const updated = adminBoostPost(postId, {
      addLikes: typeof body.addLikes === 'number' ? body.addLikes : undefined,
      setLikes: typeof body.setLikes === 'number' ? body.setLikes : undefined,
      addViews: typeof body.addViews === 'number' ? body.addViews : undefined,
      setViews: typeof body.setViews === 'number' ? body.setViews : undefined,
      addShares: typeof body.addShares === 'number' ? body.addShares : undefined,
      setShares: typeof body.setShares === 'number' ? body.setShares : undefined,
      boostScore: typeof body.boostScore === 'number' ? body.boostScore : undefined,
      addBoostScore: typeof body.addBoostScore === 'number' ? body.addBoostScore : undefined,
      isBoosted: typeof body.isBoosted === 'boolean' ? body.isBoosted : undefined,
      addComment: commentText ? { author: commentAuthor, text: commentText } : undefined,
    });

    if (!updated) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    res.json({ post: updated });
  });

  // Admin 24-Hour Stories / Status Boost Console (Likes, Views, Custom Comments & Priority Boost)
  app.get('/api/admin/stories', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
    const result = queryAllStoriesForAdmin({ q });
    res.json({ ...result, adminEmail: admin.email });
  });

  app.post('/api/admin/stories/boost-all', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const result = adminBulkBoostChefStoriesInDb({
      q: typeof body.q === 'string' ? body.q.slice(0, 80) : undefined,
      addLikes: typeof body.addLikes === 'number' ? body.addLikes : undefined,
      addViews: typeof body.addViews === 'number' ? body.addViews : undefined,
      addBoostScore: typeof body.addBoostScore === 'number' ? body.addBoostScore : undefined,
      isBoosted: typeof body.isBoosted === 'boolean' ? body.isBoosted : undefined,
    });
    res.json(result);
  });

  app.post('/api/admin/stories/:id/boost', (req, res) => {
    const admin = extractAdminSession(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const storyId = cleanText(req.params.id, 120);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawComment =
      body.addComment && typeof body.addComment === 'object'
        ? (body.addComment as { author?: unknown; text?: unknown })
        : null;
    const commentText =
      rawComment && typeof rawComment.text === 'string' ? rawComment.text.trim().slice(0, 400) : '';
    const commentAuthor =
      rawComment && typeof rawComment.author === 'string' && rawComment.author.trim()
        ? rawComment.author.trim().slice(0, 80)
        : 'Dr Supritam Basu';

    const updated = adminBoostChefStoryInDb(storyId, {
      addLikes: typeof body.addLikes === 'number' ? body.addLikes : undefined,
      setLikes: typeof body.setLikes === 'number' ? body.setLikes : undefined,
      addViews: typeof body.addViews === 'number' ? body.addViews : undefined,
      setViews: typeof body.setViews === 'number' ? body.setViews : undefined,
      boostScore: typeof body.boostScore === 'number' ? body.boostScore : undefined,
      addBoostScore: typeof body.addBoostScore === 'number' ? body.addBoostScore : undefined,
      isBoosted: typeof body.isBoosted === 'boolean' ? body.isBoosted : undefined,
      addComment: commentText ? { author: commentAuthor, text: commentText } : undefined,
    });

    if (!updated) {
      res.status(404).json({ error: 'Story not found or already expired.' });
      return;
    }
    res.json({ story: updated });
  });

  // External Content Feeds: Live 14-Source Social Feeds (LinkedIn/IG/FB/Reddit), Instagram Chef Reels, 250+ Chef Videos, 150+ Photos, 150 Allrecipes Recipes, 146 Chefest Books
  app.get('/api/feeds/external', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    const current = getExternalFeeds();
    const pending: Promise<unknown>[] = [];
    if ((current.social?.length || 0) < 10) pending.push(syncSocialCommunityFeeds());
    if (current.books.length < 20) pending.push(syncBooksFeed());
    if (current.recipes.length < 20) pending.push(syncRecipesFeed());
    if (current.media.length < 20) pending.push(syncMediaFeed());
    if ((current.videos?.length || 0) < 20) pending.push(syncVideosFeed());
    const reelsLastMs = current.meta?.reels?.lastSyncedAt
      ? Date.parse(current.meta.reels.lastSyncedAt)
      : 0;
    if ((current.reels?.length || 0) < 6) {
      pending.push(syncReelsFeed({ quickBatch: true }));
    } else if (!Number.isFinite(reelsLastMs) || Date.now() - reelsLastMs > 5 * 60 * 1000) {
      // Refresh reels in the background so feed/app boot never stalls waiting on external CDNs
      void syncReelsFeed().catch(() => {});
    }
    if (pending.length > 0) {
      await Promise.allSettled(pending);
    }
    const latest = getExternalFeeds();
    const latestReels = latest.reels || [];
    const randomizedReels =
      latestReels.length > 1
        ? getFreshReelsStream({
            limit: Math.min(28, latestReels.length),
            seed: (Math.floor(Math.random() * 1_900_000_000) + 1) ^ (Date.now() & 0x7fffffff),
            forceBackgroundRefresh: false,
          }).reels
        : latestReels;
    sendCompressedJson(req, res, {
      ...latest,
      reels: randomizedReels,
    });
  });

  app.get('/api/feeds/reels', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    const forceRefresh = req.query.refresh === '1';
    const rawExclude = typeof req.query.exclude === 'string' ? req.query.exclude.slice(0, 4000) : '';
    const excludeIds = rawExclude
      ? rawExclude
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 150)
      : [];
    const rawSeed = Number(req.query.seed);
    const seed =
      Number.isFinite(rawSeed) && rawSeed > 0
        ? rawSeed
        : (Math.floor(Math.random() * 1_900_000_000) + 1) ^ (Date.now() & 0x7fffffff);
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(40, Math.max(8, Math.floor(rawLimit))) : 24;

    const current = getExternalFeeds();
    if ((current.reels?.length || 0) < 6) {
      await syncReelsFeed({ quickBatch: true });
    }

    const stream = getFreshReelsStream({
      excludeIds,
      seed,
      limit,
      forceBackgroundRefresh: forceRefresh,
    });
    sendCompressedJson(req, res, {
      reels: stream.reels,
      meta: stream.meta,
      freshAvailable: stream.freshAvailable,
    });
  });

  app.post('/api/feeds/external/sync', async (req, res) => {
    const kind = typeof req.body?.kind === 'string' ? req.body.kind : 'all';
    if (kind === 'social') {
      res.json(await syncSocialCommunityFeeds());
      return;
    }
    if (kind === 'books') {
      res.json(await syncBooksFeed());
      return;
    }
    if (kind === 'recipes') {
      res.json(await syncRecipesFeed());
      return;
    }
    if (kind === 'media') {
      res.json(await syncMediaFeed());
      return;
    }
    if (kind === 'videos') {
      res.json(await syncVideosFeed());
      return;
    }
    if (kind === 'reels') {
      res.json(await syncReelsFeed());
      return;
    }
    res.json(await syncAllExternalFeeds());
  });

  // Embedded full Allrecipes recipe details (ingredients & step-by-step instructions right inside Chefsbook)
  app.get('/api/feeds/recipe-detail', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || !isSafeHttpUrl(rawUrl)) {
      res.status(400).json({ error: 'Valid Allrecipes recipe URL is required.' });
      return;
    }
    try {
      const parsed = new URL(rawUrl);
      if (parsed.hostname !== 'www.allrecipes.com' && parsed.hostname !== 'allrecipes.com') {
        res.status(400).json({ error: 'Only www.allrecipes.com recipe URLs are supported.' });
        return;
      }
      const detail = await fetchAllrecipesRecipeDetail(parsed.href);
      if (!detail) {
        res.status(404).json({
          error: 'Could not load full ingredients right now. Use the Allrecipes link to view the full page.',
        });
        return;
      }
      res.json({ detail });
    } catch {
      res.status(502).json({ error: 'Unable to load recipe details right now.' });
    }
  });

  // Return current cached live jobs
  app.get('/api/jobs/live', async (_req, res) => {
    try {
      if (!state.lastSyncedAt && !lastAttemptMs && !state.isSyncing) {
        const synced = await triggerSync(state.lastRegionQuery, state.timeframe);
        res.json({
          ...synced,
          isSyncing: false,
          syncIntervalSeconds: SYNC_INTERVAL_MS / 1000,
        });
        return;
      }
      res.json({
        ...state,
        syncIntervalSeconds: SYNC_INTERVAL_MS / 1000,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load live jobs feed.',
        jobs: state.jobs,
        sources: state.sources,
        lastSyncedAt: state.lastSyncedAt,
        nextSyncAt: state.nextSyncAt,
        syncIntervalSeconds: SYNC_INTERVAL_MS / 1000,
        isSyncing: false,
      });
    }
  });

  // Trigger an on-demand live web crawl across LinkedIn, Hospitality, Indeed, CatererGlobal, Naukri, Glassdoor, etc.
  app.post('/api/jobs/sync', async (req, res) => {
    const requestedRegion = cleanText(req.body?.region, 80, state.lastRegionQuery);
    const requestedTimeframe = normalizeTimeframe(req.body?.timeframe);
    const regionChanged = requestedRegion.toLowerCase() !== state.lastRegionQuery.toLowerCase();
    const timeframeChanged = requestedTimeframe !== state.timeframe;
    const now = Date.now();

    if (
      !regionChanged &&
      !timeframeChanged &&
      state.lastSyncedAt &&
      now - lastManualTriggerMs < MANUAL_COOLDOWN_MS
    ) {
      res.json({
        ...state,
        syncIntervalSeconds: SYNC_INTERVAL_MS / 1000,
      });
      return;
    }

    lastManualTriggerMs = now;
    const synced = await triggerSync(requestedRegion, requestedTimeframe);
    const statusCode = synced.error && synced.jobs.length === 0 ? 502 : 200;
    res.status(statusCode).json({
      ...synced,
      syncIntervalSeconds: SYNC_INTERVAL_MS / 1000,
    });
  });

  // Guarantee JSON 404 responses for any unmatched /api/* route
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Guarantee JSON error responses for any Express error on /api/* (e.g. malformed JSON body or unexpected exception)
  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const status =
        typeof (err as { status?: unknown })?.status === 'number' &&
        (err as { status: number }).status >= 400 &&
        (err as { status: number }).status < 600
          ? (err as { status: number }).status
          : 500;
      console.error('[API Error]', err instanceof Error ? err.message : err);
      if (res.headersSent) return;
      res.status(status).json({
        error:
          status === 413
            ? 'Uploaded media exceeds the server size limit. Please choose a smaller photo or shorter clip.'
            : status === 400
            ? 'Invalid request payload.'
            : 'Internal server error. Please try again.',
      });
    }
  );

  return app;
}

export function startBackgroundSyncSchedulers() {
  // Immediate initial sync for Live 14-Source Social Feeds (LinkedIn/IG/FB/Reddit), Chefest Books, Allrecipes Recipes, Culinary Photos, Chef Videos, Live Instagram Chef Reels, and Live Jobs
  syncSocialCommunityFeeds().catch((err) => {
    console.error('Initial live social community feeds sync failed:', err);
  });
  syncBooksFeed().catch((err) => {
    console.error('Initial Chefest books sync failed:', err);
  });
  syncRecipesFeed().catch((err) => {
    console.error('Initial Allrecipes sync failed:', err);
  });
  syncMediaFeed().catch((err) => {
    console.error('Initial culinary photos sync failed:', err);
  });
  syncVideosFeed().catch((err) => {
    console.error('Initial chef videos sync failed:', err);
  });
  syncReelsFeed().catch((err) => {
    console.error('Initial Instagram chef reels sync failed:', err);
  });
  triggerSync(state.lastRegionQuery, state.timeframe).catch((err) => {
    console.error('Initial live jobs sync failed:', err);
  });

  // Periodic 3-minute live Instagram chef reel refresher (calm background sync without saturating active video playback)
  setInterval(() => {
    syncReelsFeed({ quickBatch: true }).catch(() => {});
  }, 3 * 60 * 1000);

  // Continuous 60-second live social feed refresher (Reddit, LinkedIn, Instagram, Facebook) so new posts appear live
  setInterval(() => {
    syncSocialCommunityFeeds().catch(() => {});
  }, 60 * 1000);

  // Automatic 10-minute refresh scheduler for books, recipes, media, videos, and jobs
  setInterval(() => {
    syncBooksFeed().catch(() => {});
    syncRecipesFeed().catch(() => {});
    syncMediaFeed().catch(() => {});
    syncVideosFeed().catch(() => {});
    triggerSync(state.lastRegionQuery, state.timeframe).catch((err) => {
      console.error('Scheduled 10-minute live jobs sync failed:', err);
    });
  }, SYNC_INTERVAL_MS);

  // Sync real Gronda chef profiles + old & live posts/photos/videos/stories immediately and every 5 minutes
  syncGrondaChefsAndFeeds().catch((err) => {
    console.error('Initial Gronda chefs & live feed sync failed:', err);
  });
  setInterval(() => {
    syncGrondaChefsAndFeeds().catch(() => {});
  }, 5 * 60 * 1000);

  // Sync SideChef Partners, FoodInfluencers, Substack, Tastemade, Miummium, Cozymeal, IUOAMC Judges, ECG & Wikidata directories + recipes/videos/stories immediately and every 10 minutes
  syncExternalCreatorsAndFeeds().catch((err) => {
    console.error('Initial external creators sync failed:', err);
  });
  syncNewDirectorySourcesAndWorks().catch((err) => {
    console.error('Initial directory sources sync failed:', err);
  });
  setInterval(() => {
    syncExternalCreatorsAndFeeds().catch(() => {});
    syncNewDirectorySourcesAndWorks().catch(() => {});
  }, 10 * 60 * 1000);

  // Automatic one-time idempotent profile boost reminder for registered chefs under 60% completion
  setTimeout(() => {
    void notifyIncompleteProfilesUnder30Pct({
      minThresholdPct: PROFILE_MINIMUM_COMPLETION_PCT,
    }).catch(() => {});
  }, 4000);
}
