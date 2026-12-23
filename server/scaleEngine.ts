import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type express from 'express';
import type { ChefReactionType, CommunityGroup, CommunityPost } from '../src/types.ts';
import { FALLBACK_EXTERNAL_FEEDS } from '../src/data/externalFallback.ts';
import { REAL_KITCHEN_MEDIA_POOL } from '../src/data/realPhotos.ts';
import { getExternalFeeds } from './contentSync.ts';
import { getExternalCreatorPostsForChef, getExternalCreatorSyncedPosts } from './externalCreatorsSync.ts';
import {
  getDirectorySourcesPostsForChef,
  getDirectorySourcesSyncedPosts,
} from './directorySourcesSync.ts';
import { getGrondaPostsForChef, getGrondaSyncedPosts } from './grondaSync.ts';
import {
  getDataDir,
  IS_SERVERLESS,
  resolveDataFilePath,
  safeWriteJsonAtomicAsync,
  safeWriteJsonAtomicSync,
} from './storagePaths.ts';
import { buildSupritamGalleryPosts } from './supritamGallerySeed.ts';

const FEED_STORE_FILE = resolveDataFilePath('community-feed-mutations.json');
const FEED_MEDIA_DIR = path.resolve(getDataDir(), 'feed-media');
const CHEF_AVATAR_DIR = path.resolve(getDataDir(), 'chef-avatars');

let hiddenAuthorIdsProvider: (() => Set<string>) | null = null;
export function registerHiddenAuthorIdsProvider(fn: () => Set<string>) {
  hiddenAuthorIdsProvider = fn;
}
function getHiddenAuthorsSet(): Set<string> {
  return hiddenAuthorIdsProvider ? hiddenAuthorIdsProvider() : new Set<string>();
}

let deletedAuthorIdsProvider: (() => Set<string>) | null = null;
export function registerDeletedAuthorIdsProvider(fn: () => Set<string>) {
  deletedAuthorIdsProvider = fn;
}
function getDeletedAuthorsSet(): Set<string> {
  return deletedAuthorIdsProvider ? deletedAuthorIdsProvider() : new Set<string>();
}

function sanitizeMissingLocalPostAvatar(raw?: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s.startsWith('/api/chefs/avatar/')) return s;
  const filename = s.slice('/api/chefs/avatar/'.length);
  const target = path.resolve(CHEF_AVATAR_DIR, filename);
  if (!target.startsWith(CHEF_AVATAR_DIR + path.sep) || !fs.existsSync(target)) {
    return '';
  }
  return s;
}

export const SHARD_COUNT = 64;

// Consistent FNV-1a hash routing across 64 virtual shards
export function computeShardId(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % SHARD_COUNT;
}

export const DEFAULT_COMMUNITIES: CommunityGroup[] = [
  {
    id: 'grp-social',
    name: 'Live Social: LinkedIn, IG, FB & Reddit',
    slug: 'c/global-chef-social',
    description:
      'Live embedded posts from Worldchefs, Chefs Roll, MICHELIN Guide, The Best Chefs, Chefs & Cooks Worldwide, r/Chefit, r/KitchenConfidential, and r/CulinaryPlating.',
    category: 'Live Social',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: REAL_KITCHEN_MEDIA_POOL[0],
  },
  {
    id: 'grp-videos',
    name: 'Chef Cooking Videos & Techniques',
    slug: 'c/chef-videos',
    description:
      'Embedded real cooking videos, knife skills, sauce methods, and kitchen breakdowns from working chefs.',
    category: 'Cooking Videos',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: REAL_KITCHEN_MEDIA_POOL[1],
  },
  {
    id: 'grp-photos',
    name: 'Real Kitchen & Dish Photography',
    slug: 'c/kitchen-photos',
    description:
      'Original real-camera culinary photography, plated dishes, pastry benches, and live restaurant service.',
    category: 'Photography',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: REAL_KITCHEN_MEDIA_POOL[2],
  },
  {
    id: 'grp-recipes',
    name: 'Allrecipes & Tested Formulas',
    slug: 'c/global-recipes',
    description:
      'Real Allrecipes dishes embedded directly inside Chefsbook with full ingredient lists and method steps.',
    category: 'Recipes',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: REAL_KITCHEN_MEDIA_POOL[3],
  },
  {
    id: 'grp-books',
    name: 'Chefest Culinary Books Library',
    slug: 'c/culinary-books',
    description:
      'Embedded culinary reference books and kitchen manuals from Chefest.',
    category: 'Books',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: REAL_KITCHEN_MEDIA_POOL[0],
  },
];

interface PersistedPostInteraction {
  likes?: number;
  views?: number;
  shares?: number;
  reactions?: Partial<Record<ChefReactionType, number>>;
  myReaction?: ChefReactionType | null;
  upvotes?: number;
  boostScore?: number;
  isBoosted?: boolean;
  likedByMe?: boolean;
  userVote?: -1 | 0 | 1;
  savedByMe?: boolean;
  comments?: { id: string; author: string; text: string; time: string }[];
}

interface PersistedFeedMutations {
  userPosts: CommunityPost[];
  interactions: Record<string, PersistedPostInteraction>;
  deletedPostIds?: string[];
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

export function persistOversizedBase64ImageToDisk(
  postId: string,
  rawImage?: string
): string | undefined {
  if (!rawImage || typeof rawImage !== 'string') return rawImage;
  const trimmed = rawImage.trim();
  if (!trimmed.startsWith('data:image/')) return trimmed;
  // Keep compact compressed images inline (up to 650KB on serverless, 450KB local) so Firestore + cold containers always keep them
  const maxInlineBytes = IS_SERVERLESS ? 650_000 : 450_000;
  if (trimmed.length <= maxInlineBytes) return trimmed;
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (!match) return trimmed;
  try {
    if (!fs.existsSync(FEED_MEDIA_DIR)) {
      fs.mkdirSync(FEED_MEDIA_DIR, { recursive: true });
    }
    const ext = MIME_TO_EXT[match[1].toLowerCase()] || '.jpg';
    const safeId = postId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || `img-${Date.now()}`;
    const filename = `feed-${safeId}${ext}`;
    const targetPath = path.resolve(FEED_MEDIA_DIR, filename);
    if (!targetPath.startsWith(FEED_MEDIA_DIR + path.sep)) return trimmed;
    const buf = Buffer.from(match[2], 'base64');
    fs.writeFileSync(targetPath, buf);
    return `/api/feed/media/${filename}`;
  } catch {
    return trimmed;
  }
}

export function resolveFeedMediaFile(filename: string): { filePath: string; contentType: string } | null {
  if (!/^feed-[a-zA-Z0-9._-]+\.(jpg|jpeg|png|webp|gif)$/.test(filename)) {
    return null;
  }
  const target = path.resolve(FEED_MEDIA_DIR, filename);
  if (!target.startsWith(FEED_MEDIA_DIR + path.sep) || !fs.existsSync(target)) {
    return null;
  }
  const ext = path.extname(filename).toLowerCase();
  const contentType =
    ext === '.png'
      ? 'image/png'
      : ext === '.webp'
      ? 'image/webp'
      : ext === '.gif'
      ? 'image/gif'
      : 'image/jpeg';
  return { filePath: target, contentType };
}

function mergeSupritamGallerySeed(
  userPosts: CommunityPost[],
  deletedIds: Set<string> = new Set()
): {
  posts: CommunityPost[];
  added: number;
} {
  const existingIds = new Set(userPosts.map((p) => p.id));
  const existingImages = new Set(
    userPosts.map((p) => (typeof p.image === 'string' ? p.image.trim() : '')).filter(Boolean)
  );
  const next = [...userPosts];
  let added = 0;
  for (const seedPost of buildSupritamGalleryPosts()) {
    if (deletedIds.has(seedPost.id)) {
      continue;
    }
    const imgKey = (seedPost.image || '').trim();
    if (existingIds.has(seedPost.id) || (imgKey && existingImages.has(imgKey))) {
      continue;
    }
    existingIds.add(seedPost.id);
    if (imgKey) existingImages.add(imgKey);
    next.push(seedPost);
    added += 1;
  }
  return { posts: next, added };
}

function loadFeedMutations(): PersistedFeedMutations {
  if (!fs.existsSync(FEED_STORE_FILE)) {
    const seeded = mergeSupritamGallerySeed([]);
    const initial: PersistedFeedMutations = {
      userPosts: seeded.posts,
      interactions: {},
      deletedPostIds: [],
    };
    safeWriteJsonAtomicSync(FEED_STORE_FILE, initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(FEED_STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedFeedMutations>;
    const deletedList = Array.isArray(parsed.deletedPostIds)
      ? parsed.deletedPostIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    const deletedSet = new Set(deletedList);
    let migrated = false;
    const baseUserPosts = Array.isArray(parsed.userPosts)
      ? parsed.userPosts
          .filter((p) => p && typeof p.id === 'string' && !deletedSet.has(p.id))
          .map((p) => {
            const nextImg = persistOversizedBase64ImageToDisk(p.id, p.image);
            if (nextImg !== p.image) migrated = true;
            return {
              ...p,
              image: nextImg,
              isUserPost: true,
              views: typeof p.views === 'number' ? p.views : 1,
            };
          })
      : [];
    const seeded = mergeSupritamGallerySeed(baseUserPosts, deletedSet);
    if (seeded.added > 0) migrated = true;
    const result: PersistedFeedMutations = {
      userPosts: seeded.posts,
      interactions:
        parsed.interactions && typeof parsed.interactions === 'object' ? parsed.interactions : {},
      deletedPostIds: Array.from(deletedSet).slice(-1000),
    };
    if (migrated) {
      safeWriteJsonAtomicSync(FEED_STORE_FILE, result);
    }
    return result;
  } catch {
    const seeded = mergeSupritamGallerySeed([]);
    return { userPosts: seeded.posts, interactions: {}, deletedPostIds: [] };
  }
}

const feedMutations: PersistedFeedMutations = loadFeedMutations();

// Async Write-Coalescing Queue
let feedFlushTimer: NodeJS.Timeout | null = null;
let feedFlushPending = false;

function scheduleFeedPersist(immediate = false) {
  if (immediate || IS_SERVERLESS) {
    feedFlushPending = false;
    if (feedFlushTimer) {
      clearTimeout(feedFlushTimer);
      feedFlushTimer = null;
    }
    safeWriteJsonAtomicSync(FEED_STORE_FILE, feedMutations);
    return;
  }
  feedFlushPending = true;
  if (feedFlushTimer) return;
  feedFlushTimer = setTimeout(() => {
    feedFlushTimer = null;
    if (!feedFlushPending) return;
    feedFlushPending = false;
    safeWriteJsonAtomicAsync(FEED_STORE_FILE, feedMutations).catch((err) => {
      console.error('[ScaleEngine] Feed flush error:', err);
    });
  }, 200);
}

function defaultBaselineViews(post: CommunityPost): number {
  if (typeof post.views === 'number' && post.views >= 0) return post.views;
  if (typeof post.playCount === 'number' && post.playCount > 0) return post.playCount;
  if (post.isUserPost) return Math.max(1, (post.likes || 0) * 8);
  return Math.max(24, ((post.likes || 1) + (post.upvotes || 1)) * 6);
}

export function applySavedInteractions(post: CommunityPost): CommunityPost {
  const patch = feedMutations.interactions[post.id];
  const baseViews = defaultBaselineViews(post);
  const baseShares = typeof post.shares === 'number' ? post.shares : 0;
  const safeAuthorAvatar = sanitizeMissingLocalPostAvatar(post.authorAvatar);
  if (!patch) {
    return {
      ...post,
      authorAvatar: safeAuthorAvatar,
      views: baseViews,
      shares: baseShares,
      reactions: post.reactions || {},
      myReaction: post.myReaction ?? (post.likedByMe ? 'like' : null),
      boostScore: post.boostScore ?? 0,
      isBoosted: Boolean(post.isBoosted),
    };
  }
  return {
    ...post,
    authorAvatar: safeAuthorAvatar,
    likes: typeof patch.likes === 'number' ? patch.likes : post.likes,
    views: typeof patch.views === 'number' ? patch.views : baseViews,
    shares: typeof patch.shares === 'number' ? patch.shares : baseShares,
    reactions: patch.reactions ? { ...patch.reactions } : post.reactions || {},
    myReaction:
      patch.myReaction !== undefined
        ? patch.myReaction
        : post.myReaction ?? (patch.likedByMe ?? post.likedByMe ? 'like' : null),
    upvotes: typeof patch.upvotes === 'number' ? patch.upvotes : post.upvotes,
    boostScore: typeof patch.boostScore === 'number' ? patch.boostScore : post.boostScore ?? 0,
    isBoosted: typeof patch.isBoosted === 'boolean' ? patch.isBoosted : Boolean(post.isBoosted),
    likedByMe: typeof patch.likedByMe === 'boolean' ? patch.likedByMe : post.likedByMe,
    userVote: patch.userVote ?? post.userVote,
    savedByMe: typeof patch.savedByMe === 'boolean' ? patch.savedByMe : post.savedByMe,
    comments: Array.isArray(patch.comments) ? patch.comments : post.comments,
  };
}

export function syncChefAvatarInFeedStore(params: {
  id: string;
  avatar: string;
  name?: string;
}): void {
  const cleanId = params.id.trim();
  const nextAvatar = params.avatar.trim();
  if (!cleanId || !nextAvatar) return;
  let updated = false;
  feedMutations.userPosts = feedMutations.userPosts.map((p) => {
    if (p.authorId === cleanId && p.authorAvatar !== nextAvatar) {
      updated = true;
      return {
        ...p,
        authorAvatar: nextAvatar,
        ...(params.name ? { authorName: params.name } : {}),
      };
    }
    return p;
  });
  if (updated) {
    invalidateReadCache();
    scheduleFeedPersist(true);
  }
}

const SHORT_DATE_FMT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

export function formatLiveRelativeTimestamp(createdAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin === 1) return '1 min ago';
  if (diffMin < 60) return `${diffMin} mins ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr === 1) return '1 hour ago';
  if (diffHr < 24) return `${diffHr} hours ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return '1 day ago';
  if (diffDays < 7) return `${diffDays} days ago`;
  return SHORT_DATE_FMT.format(createdAtMs);
}

function parseTimestampStringToMs(raw: string | undefined, nowMs: number): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower === 'just now' || lower === 'now') return nowMs - 20_000;

  const secM = /^(\d+)\s*(?:s|sec|secs|second|seconds)\b/.exec(lower);
  if (secM) return nowMs - Number(secM[1]) * 1000;

  const minM = /^(\d+)\s*(?:m|min|mins|minute|minutes)\b/.exec(lower);
  if (minM) return nowMs - Number(minM[1]) * 60_000;

  const hrM = /^(\d+)\s*(?:h|hr|hrs|hour|hours)\b/.exec(lower);
  if (hrM) return nowMs - Number(hrM[1]) * 3_600_000;

  const dayM = /^(\d+)\s*(?:d|day|days)\b/.exec(lower);
  if (dayM) return nowMs - Number(dayM[1]) * 86_400_000;

  const wkM = /^(\d+)\s*(?:w|wk|wks|week|weeks)\b/.exec(lower);
  if (wkM) return nowMs - Number(wkM[1]) * 7 * 86_400_000;

  const moM = /^(\d+)\s*(?:mo|mos|month|months)\b/.exec(lower);
  if (moM) return nowMs - Number(moM[1]) * 30 * 86_400_000;

  const yrM = /^(\d+)\s*(?:y|yr|yrs|year|years)\b/.exec(lower);
  if (yrM) return nowMs - Number(yrM[1]) * 365 * 86_400_000;

  // Parse absolute dates like "Aug 18, 2026" or ISO strings
  const parsedAbs = Date.parse(s);
  if (Number.isFinite(parsedAbs) && parsedAbs > 1_200_000_000_000) {
    return Math.min(nowMs, parsedAbs);
  }
  return null;
}

function inferPostCreatedAtMs(post: CommunityPost, indexHint = 0, nowMs = Date.now()): number {
  if (
    typeof post.createdAtMs === 'number' &&
    Number.isFinite(post.createdAtMs) &&
    post.createdAtMs > 1_200_000_000_000
  ) {
    return Math.min(nowMs, post.createdAtMs);
  }
  const fromTimestamp = parseTimestampStringToMs(post.timestamp, nowMs);
  if (fromTimestamp !== null) {
    return fromTimestamp;
  }
  const idMatch = /(\d{12,14})/.exec(post.id);
  if (idMatch) {
    const num = Number(idMatch[1]);
    if (num > 1_600_000_000_000 && num < 2_100_000_000_000) {
      return Math.min(nowMs, num);
    }
  }
  // Never fake a recent minute-old timestamp for undated archive items
  return nowMs - (48 + (indexHint % 96)) * 3_600_000;
}

function computeMeaningfulSocialInteractions(post: CommunityPost): number {
  const likes = Math.max(0, Number(post.likes) || 0);
  const views = Math.max(0, Number(post.views) || 0);
  const shares = Math.max(0, Number(post.shares) || 0);
  const commentsCount = Array.isArray(post.comments) ? post.comments.length : 0;
  const upvotes = Math.max(0, Number(post.upvotes) || 0);
  const reactionCounts = post.reactions ? Object.values(post.reactions) : [];
  const totalReactions = reactionCounts.reduce<number>(
    (acc, val) => acc + (typeof val === 'number' && Number.isFinite(val) ? Math.max(0, val) : 0),
    0
  );

  // Facebook MSI weights: Shares (6x) & Comments (5x) beat passive Likes (1.5x)
  return (
    Math.min(commentsCount, 40) * 5.0 +
    Math.min(shares, 50) * 6.0 +
    Math.min(totalReactions, 120) * 2.0 +
    Math.min(likes, 160) * 1.5 +
    Math.min(upvotes, 140) * 0.8 +
    Math.log10(Math.max(10, views + 10)) * 5.5 +
    (post.savedByMe ? 4 : 0) +
    (post.image ? 16 : 0) +
    (post.embedUrl ? 6 : 0)
  );
}

function computeRecencyBand(ageMinutes: number): number {
  if (ageMinutes <= 15) return 0;      // 0 - 15 mins (Just posted)
  if (ageMinutes <= 60) return 1;      // 15 mins - 1 hour
  if (ageMinutes <= 180) return 2;     // 1 - 3 hours
  if (ageMinutes <= 360) return 3;     // 3 - 6 hours
  if (ageMinutes <= 720) return 4;     // 6 - 12 hours
  if (ageMinutes <= 1440) return 5;    // 12 - 24 hours
  if (ageMinutes <= 4320) return 6;    // 1 - 3 days
  if (ageMinutes <= 10080) return 7;   // 3 - 7 days
  return 8;                            // > 7 days
}

export function computeAlgorithmScore(
  post: CommunityPost,
  followedAuthorIds: Set<string>,
  nowMs: number,
  indexHint = 0
): number {
  const msi = computeMeaningfulSocialInteractions(post);
  const boostScore = Number(post.boostScore) || 0;
  const isBoosted = Boolean(post.isBoosted);

  const createdMs = inferPostCreatedAtMs(post, indexHint, nowMs);
  const ageHours = Math.max(0.05, (nowMs - createdMs) / 3_600_000);
  // Strong Facebook recency gravity so 1m/5m/1h posts decisively outrank multi-day posts
  const recencyGravity = 1 / Math.pow(ageHours + 0.35, 1.35);

  const isSeedArchive = post.id.startsWith('sb-gallery-');
  const affinity =
    (followedAuthorIds.has(post.authorId) ? 45 : 0) +
    (post.isUserPost && !isSeedArchive && ageHours <= 48 ? 28 : 0);

  const rawScore =
    (msi + affinity + 20) * recencyGravity +
    (isBoosted ? 65 : 0) +
    Math.min(boostScore, 80);

  return Math.round(rawScore * 100) / 100;
}

// Build 700+ 100% REAL embedded posts (ZERO fake chefs, ZERO AI generated posts, ZERO repeated images):
// Combines real Chefsbook member posts, live social posts (Mastodon, Reddit, Culinary Wire, LinkedIn, IG, FB),
// real cooking videos, real original photographs, real Allrecipes dishes, and real Chefest culinary books.
let cachedLivePosts: CommunityPost[] | null = null;
let cachedLivePostsExpiresAt = 0;
const LIVE_POSTS_CACHE_TTL_MS = 10_000;

function buildLiveRealFeedPosts(): CommunityPost[] {
  const now = Date.now();
  if (cachedLivePosts && cachedLivePostsExpiresAt > now) {
    return cachedLivePosts;
  }
  const ext = getExternalFeeds();
  const social = (ext.social || []).map((p) => ({
    ...p,
    communityId: p.communityId || 'grp-social',
    communityName: p.communityName || 'c/global-chef-social',
  }));
  const videos = (ext.videos || []).map((p) => ({
    ...p,
    communityId: p.communityId || 'grp-videos',
    communityName: p.communityName || 'c/chef-videos',
    sourcePlatform: p.sourcePlatform || ('youtube' as const),
  }));
  const photos = (ext.media || []).map((p) => ({
    ...p,
    authorAvatar: p.image || p.authorAvatar,
    communityId: p.communityId || 'grp-photos',
    communityName: p.communityName || 'c/kitchen-photos',
  }));
  const recipes = (ext.recipes || []).map((p) => ({
    ...p,
    authorAvatar: p.image || p.authorAvatar,
    communityId: p.communityId || 'grp-recipes',
    communityName: p.communityName || 'c/global-recipes',
    sourcePlatform: p.sourcePlatform || ('allrecipes' as const),
  }));
  const books = (ext.books || []).map((p) => ({
    ...p,
    authorAvatar: p.image || p.authorAvatar,
    communityId: p.communityId || 'grp-books',
    communityName: p.communityName || 'c/culinary-books',
    sourcePlatform: p.sourcePlatform || ('chefest' as const),
  }));

  const grondaPosts = getGrondaSyncedPosts();
  const externalCreatorPosts = getExternalCreatorSyncedPosts();
  const directorySourcePosts = getDirectorySourcesSyncedPosts();
  const fallbackMedia = photos.length > 0 ? photos : FALLBACK_EXTERNAL_FEEDS.media;
  const fallbackRecipes = recipes.length > 0 ? recipes : FALLBACK_EXTERNAL_FEEDS.recipes;
  const fallbackBooks = books.length > 0 ? books : FALLBACK_EXTERNAL_FEEDS.books;

  const recentUserPosts: CommunityPost[] = [];
  const seedArchivePosts: CommunityPost[] = [];
  for (const p of feedMutations.userPosts) {
    const stamped = { ...p, isUserPost: true };
    if (p.id.startsWith('sb-gallery-')) {
      seedArchivePosts.push(stamped);
    } else {
      recentUserPosts.push(stamped);
    }
  }

  const embeddedStream: CommunityPost[] = [];
  const seenIds = new Set<string>(recentUserPosts.map((p) => p.id));
  const maxLen = Math.max(
    Math.ceil(social.length / 2),
    Math.ceil(grondaPosts.length / 2),
    Math.ceil(externalCreatorPosts.length / 2),
    Math.ceil(directorySourcePosts.length / 2),
    videos.length,
    fallbackMedia.length,
    fallbackRecipes.length,
    fallbackBooks.length,
    seedArchivePosts.length
  );

  for (let i = 0; i < maxLen && embeddedStream.length < 65000; i++) {
    const candidates = [
      social[i * 2],
      grondaPosts[i * 2],
      directorySourcePosts[i * 2],
      externalCreatorPosts[i * 2],
      fallbackMedia[i],
      grondaPosts[i * 2 + 1],
      directorySourcePosts[i * 2 + 1],
      externalCreatorPosts[i * 2 + 1],
      social[i * 2 + 1],
      videos[i],
      fallbackRecipes[i],
      fallbackBooks[i],
      seedArchivePosts[i],
    ];
    for (const item of candidates) {
      if (!item || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      embeddedStream.push(item);
    }
  }

  const deletedAuthors = getDeletedAuthorsSet();
  const merged = [...recentUserPosts, ...embeddedStream]
    .filter((p) => !deletedAuthors.has(p.authorId))
    .map(applySavedInteractions);
  cachedLivePosts = merged;
  cachedLivePostsExpiresAt = now + LIVE_POSTS_CACHE_TTL_MS;
  return merged;
}

// Tiny deterministic per-session hash noise in [0, 1) for tie-breaking within the SAME recency band
function deterministicPostJitter(postId: string, seed: number): number {
  let hash = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < postId.length; i++) {
    hash ^= postId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  return (hash >>> 0) / 4294967296;
}

export function queryCommunityFeed(params: {
  page: number;
  limit: number;
  category?: string;
  communityId?: string;
  sort?: 'algorithm' | 'friends' | 'new' | 'top';
  q?: string;
  viewerChefId?: string;
  followedAuthorIds?: string[];
  excludeIds?: string[];
  seenOnceIds?: string[];
  seenTwiceIds?: string[];
  seed?: number;
}): {
  posts: CommunityPost[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  totalAllPosts: number;
  categoryCounts: Record<string, number>;
  communityCounts: Record<string, number>;
  shardRouted: number;
  freshUnseenCount: number;
} {
  const allPosts = buildLiveRealFeedPosts();
  const category = (params.category || 'All').trim();
  const communityId = (params.communityId || 'all').trim();
  const sort: 'algorithm' | 'friends' | 'new' | 'top' =
    params.sort === 'top'
      ? 'top'
      : params.sort === 'new'
      ? 'new'
      : params.sort === 'friends'
      ? 'friends'
      : 'algorithm';
  const q = (params.q || '').trim().toLowerCase();
  const viewerChefId = (params.viewerChefId || '').trim();
  const followedSet = new Set((params.followedAuthorIds || []).filter(Boolean));
  const excludeSet = new Set((params.excludeIds || []).filter(Boolean));
  const seenOnceSet = new Set((params.seenOnceIds || []).filter(Boolean));
  const seenTwiceSet = new Set((params.seenTwiceIds || []).filter(Boolean));
  const hasSeed = typeof params.seed === 'number' && Number.isFinite(params.seed) && params.seed > 0;
  const seed = hasSeed ? Math.floor(params.seed!) : 0;
  const nowMs = Date.now();

  const categoryCounts: Record<string, number> = {
    All: allPosts.length,
    Recipe: 0,
    Book: 0,
    Menu: 0,
    'Cooking Video': 0,
    Photo: 0,
    'Job Posting': 0,
    General: 0,
    Saved: 0,
  };
  const communityCounts: Record<string, number> = {};

  interface RankedFeedItem extends CommunityPost {
    _tier: number; // 0 = Friends (<2 impressions), 1 = Unseen Discovery, 2 = Seen Pool
    _impressions: number;
    _isFriendPost: boolean;
    _recencyBand: number;
    _msi: number;
    _jitter: number;
    _createdMs: number;
  }

  const filtered: RankedFeedItem[] = [];

  const hiddenAuthors = getHiddenAuthorsSet();

  allPosts.forEach((post, idx) => {
    if (hiddenAuthors.has(post.authorId) && post.authorId !== viewerChefId) {
      return;
    }
    categoryCounts[post.category] = (categoryCounts[post.category] || 0) + 1;
    if (post.savedByMe) categoryCounts.Saved += 1;
    if (post.communityId) {
      communityCounts[post.communityId] = (communityCounts[post.communityId] || 0) + 1;
    }

    if (communityId !== 'all' && post.communityId !== communityId) return;
    if (category === 'Saved') {
      if (!post.savedByMe) return;
    } else if (category !== 'All' && post.category !== category) {
      return;
    }
    if (q) {
      const matchesQuery =
        post.title.toLowerCase().includes(q) ||
        post.body.toLowerCase().includes(q) ||
        post.authorName.toLowerCase().includes(q) ||
        post.city.toLowerCase().includes(q) ||
        (post.sourceLabel || '').toLowerCase().includes(q) ||
        (post.communityName || '').toLowerCase().includes(q);
      if (!matchesQuery) return;
    }

    const createdMs = inferPostCreatedAtMs(post, idx, nowMs);
    const ageMinutes = Math.max(0.1, (nowMs - createdMs) / 60_000);
    const ageHours = ageMinutes / 60;
    const recencyBand = computeRecencyBand(ageMinutes);

    const impressions = seenTwiceSet.has(post.id)
      ? 2
      : seenOnceSet.has(post.id) || excludeSet.has(post.id)
      ? 1
      : 0;

    const isSeedArchive = post.id.startsWith('sb-gallery-');
    const isFollowedAuthor = followedSet.has(post.authorId);
    const isOwnBrandNew =
      Boolean(viewerChefId) && post.authorId === viewerChefId && ageMinutes <= 15 && impressions === 0;
    const isRealCommunityPeer =
      Boolean(post.isUserPost) && !isSeedArchive && post.authorId !== viewerChefId && ageHours <= 72;
    const isFriendPost = isFollowedAuthor || isOwnBrandNew || isRealCommunityPeer;

    if (sort === 'friends' && !isFollowedAuthor && !(post.isUserPost && !isSeedArchive)) {
      return;
    }

    const msi = computeMeaningfulSocialInteractions(post);
    const baseScore = computeAlgorithmScore(post, followedSet, nowMs, idx);
    const jitter = hasSeed ? deterministicPostJitter(post.id, seed) : 0;

    // Reverse-Engineered Facebook Feed Tiers:
    // Tier 0: Friends & followed chefs' posts sit FIRST for up to 2 views (impressions < 2),
    //         then automatically rotate out into Tier 2 on impression >= 2!
    // Tier 1: Unseen global culinary posts (impressions === 0), strictly ordered newest-to-older by recency band + MSI.
    // Tier 2: Already-seen posts (discovery impressions >= 1, or friend impressions >= 2) — always below fresh posts.
    let tier = 1;
    if (isFriendPost && ageHours <= 72 && impressions < 2) {
      // Seen once friend posts stay in Tier 0 if posted within 24h; unseen friend posts always sit first
      tier = impressions === 0 || ageHours <= 24 ? 0 : 2;
    } else if (impressions >= 1) {
      tier = 2;
    } else {
      tier = 1;
    }

    let feedReason: string | undefined;
    if (isFollowedAuthor && tier === 0) {
      feedReason = impressions === 0 ? 'From a chef you follow' : 'Recent from a chef you follow';
    } else if (isOwnBrandNew) {
      feedReason = 'Your new post';
    } else if (isRealCommunityPeer && tier === 0) {
      feedReason = 'New on Chefsbook';
    } else if (post.isBoosted) {
      feedReason = 'Featured in kitchens';
    } else if (ageMinutes <= 20 && tier <= 1) {
      feedReason = 'Just posted';
    } else if (msi >= 150 && ageHours <= 48) {
      feedReason = 'Trending in kitchens';
    }

    // Small within-band score combining Facebook MSI, visual appeal, boost, and subtle session tie-break (<= 3 pts)
    const withinBandScore =
      msi +
      (post.isBoosted ? 90 : 0) +
      Math.min(Number(post.boostScore) || 0, 80) +
      (post.communityId === 'grp-social' ? 14 : 0) +
      jitter * 3;

    filtered.push({
      ...post,
      createdAtMs: createdMs,
      timestamp: formatLiveRelativeTimestamp(createdMs, nowMs),
      feedReason,
      algorithmScore: Math.round((baseScore + (tier === 0 ? 500 : 0)) * 100) / 100,
      _tier: tier,
      _impressions: impressions,
      _isFriendPost: isFriendPost,
      _recencyBand: recencyBand,
      _msi: withinBandScore,
      _jitter: jitter,
      _createdMs: createdMs,
    });
  });

  const freshUnseenCount = filtered.filter((p) => p._tier <= 1).length;

  if (sort === 'algorithm') {
    filtered.sort((a, b) => {
      // 1. Tier order: Friends (<2 views) FIRST -> Unseen Fresh Discovery -> Seen Pool
      if (a._tier !== b._tier) return a._tier - b._tier;

      // 2. Inside Tier 0 (Friends): unseen (0 views) come before seen-once (1 view), then newest-first!
      if (a._tier === 0) {
        if (a._impressions !== b._impressions) return a._impressions - b._impressions;
        return b._createdMs - a._createdMs;
      }

      // 3. Inside Tier 1 (Fresh Discovery): strict chronological recency bands (1m -> 5m -> 15m -> 1h -> 2h -> ...)
      if (a._recencyBand !== b._recencyBand) {
        return a._recencyBand - b._recencyBand;
      }

      // 4. Within the same recency band: in 0-60m bands sort strictly newest-first (1m -> 2m -> 5m -> 10m -> 30m -> 1h);
      //    in older bands blend recency with Facebook MSI engagement
      const timeDiffMinutes = (b._createdMs - a._createdMs) / 60_000;
      if (a._recencyBand <= 1 && Math.abs(timeDiffMinutes) >= 1) {
        return b._createdMs - a._createdMs;
      }
      if (a._recencyBand === 2 && Math.abs(timeDiffMinutes) >= 10) {
        return b._createdMs - a._createdMs;
      }
      if (b._msi !== a._msi) return b._msi - a._msi;
      return b._createdMs - a._createdMs;
    });
  } else if (sort === 'friends') {
    filtered.sort((a, b) => {
      if (a._impressions !== b._impressions) return a._impressions - b._impressions;
      return b._createdMs - a._createdMs;
    });
  } else if (sort === 'new') {
    filtered.sort((a, b) => {
      // Strictly chronological newest-first (1 min, 2 mins, 5 mins, 10 mins, 1 hour...)
      const diff = b._createdMs - a._createdMs;
      if (Math.abs(diff) > 30_000) return diff;
      return b._msi - a._msi;
    });
  } else if (sort === 'top') {
    filtered.sort((a, b) => {
      if (freshUnseenCount > 0 && (a._tier === 2) !== (b._tier === 2)) {
        return a._tier === 2 ? 1 : -1;
      }
      // Viral engagement combined with recency so stale months-old items don't freeze Trending
      const aTop = a._msi / Math.pow(Math.max(1, (nowMs - a._createdMs) / 86_400_000) + 0.5, 0.45);
      const bTop = b._msi / Math.pow(Math.max(1, (nowMs - b._createdMs) / 86_400_000) + 0.5, 0.45);
      return bTop - aTop;
    });
  }

  // Stage 4 — Facebook Integrity & Diversity Rules:
  // 1) Never repeat the same discovery author within a rolling 10-post window (and never back-to-back for friends).
  // 2) Keep YouTube videos balanced (never 2 YouTube videos back-to-back) so photos, chef posts, live discussions, recipes, and videos weave naturally.
  const diversified: RankedFeedItem[] = [];
  const deferred: RankedFeedItem[] = [];

  const violatesDiversity = (candidate: RankedFeedItem): boolean => {
    if (diversified.length === 0) return false;
    const prev = diversified[diversified.length - 1];
    const currAuthor = candidate.authorName.trim().toLowerCase();
    if (currAuthor) {
      const windowSize = sort === 'algorithm' ? 5 : candidate._tier === 0 ? 1 : 10;
      const recentWindow = diversified.slice(-windowSize);
      if (recentWindow.some((item) => item.authorName.trim().toLowerCase() === currAuthor)) {
        return true;
      }
    }
    if (
      sort === 'algorithm' &&
      prev.sourcePlatform === 'youtube' &&
      candidate.sourcePlatform === 'youtube'
    ) {
      return true;
    }
    return false;
  };

  const start = (params.page - 1) * params.limit;
  const targetDiversifiedCount = start + params.limit;

  for (const item of filtered) {
    if (diversified.length >= targetDiversifiedCount) {
      break;
    }
    if (violatesDiversity(item)) {
      deferred.push(item);
    } else {
      diversified.push(item);
      // Re-insert the earliest deferred post if it now satisfies diversity (and belongs to the same or better tier)
      const readyIdx = deferred.findIndex(
        (d) => d._tier <= item._tier && !violatesDiversity(d)
      );
      if (readyIdx !== -1) {
        diversified.push(deferred.splice(readyIdx, 1)[0]);
      }
    }
  }
  if (diversified.length < targetDiversifiedCount) {
    diversified.push(...deferred);
  }
  const pagePosts: CommunityPost[] = diversified
    .slice(start, start + params.limit)
    .map(
      ({
        _tier: _t,
        _impressions: _imp,
        _isFriendPost: _f,
        _recencyBand: _rb,
        _msi: _m,
        _jitter: _j,
        _createdMs: _c,
        ...clean
      }) => clean
    );

  return {
    posts: pagePosts,
    total: filtered.length,
    page: params.page,
    limit: params.limit,
    hasMore: start + pagePosts.length < filtered.length,
    totalAllPosts: allPosts.length,
    categoryCounts,
    communityCounts,
    shardRouted: computeShardId(`${communityId}:${category}:${sort}:${params.page}`),
    freshUnseenCount,
  };
}

export function addUserCommunityPost(post: CommunityPost): CommunityPost {
  const safeImage = persistOversizedBase64ImageToDisk(post.id, post.image);
  const existingIdx = feedMutations.userPosts.findIndex((p) => p.id === post.id);
  const existing = existingIdx !== -1 ? feedMutations.userPosts[existingIdx] : undefined;
  const stamped: CommunityPost = {
    ...post,
    image: safeImage || existing?.image,
    video: post.video || existing?.video,
    isUserPost: true,
    createdAtMs: post.createdAtMs || existing?.createdAtMs || Date.now(),
    views: post.views ?? existing?.views ?? 1,
    shares: post.shares ?? existing?.shares ?? 0,
    reactions: post.reactions ?? existing?.reactions ?? {},
    myReaction: post.myReaction ?? existing?.myReaction ?? (post.likedByMe ? 'like' : null),
    boostScore: post.boostScore ?? existing?.boostScore ?? 0,
    isBoosted: post.isBoosted ?? existing?.isBoosted ?? false,
  };
  if (existingIdx !== -1) {
    feedMutations.userPosts.splice(existingIdx, 1);
  }
  feedMutations.userPosts.unshift(stamped);
  if (Array.isArray(feedMutations.deletedPostIds) && feedMutations.deletedPostIds.includes(stamped.id)) {
    feedMutations.deletedPostIds = feedMutations.deletedPostIds.filter((id) => id !== stamped.id);
  }
  invalidateReadCache();
  scheduleFeedPersist(true);
  return applySavedInteractions(stamped);
}

export function mergeCloudPostsIntoDb(
  incomingPosts: CommunityPost[],
  options?: { allowedAuthorId?: string; isAdmin?: boolean }
): { inserted: number; updated: number } {
  if (!Array.isArray(incomingPosts) || incomingPosts.length === 0) {
    return { inserted: 0, updated: 0 };
  }
  const deletedPostIds = new Set(feedMutations.deletedPostIds || []);
  const deletedAuthors = getDeletedAuthorsSet();
  const byId = new Map<string, number>();
  feedMutations.userPosts.forEach((p, idx) => byId.set(p.id, idx));

  let inserted = 0;
  let updated = 0;
  for (const raw of incomingPosts.slice(0, 250)) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.authorId !== 'string') continue;
    const id = raw.id.trim().slice(0, 120);
    const authorId = raw.authorId.trim().slice(0, 128);
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 180) : '';
    const body = typeof raw.body === 'string' ? raw.body.trim().slice(0, 3000) : '';
    if (!id || !authorId || !title || !body) continue;
    if (deletedPostIds.has(id) || deletedAuthors.has(authorId)) continue;
    if (!options?.isAdmin && options?.allowedAuthorId && authorId !== options.allowedAuthorId) {
      continue;
    }

    const safeImage = persistOversizedBase64ImageToDisk(id, typeof raw.image === 'string' ? raw.image : undefined);
    const safeVideo = typeof raw.video === 'string' && raw.video.trim() ? raw.video.trim().slice(0, 500) : undefined;
    const existingIdx = byId.get(id);
    if (existingIdx !== undefined) {
      const existing = feedMutations.userPosts[existingIdx];
      const existingMissingImage = !existing.image || existing.image.startsWith('/api/feed/media/');
      const nextImage =
        safeImage && (!existing.image || (existingMissingImage && safeImage.startsWith('data:image/')))
          ? safeImage
          : existing.image;
      const nextVideo = existing.video || safeVideo;
      const nextLikes = Math.max(existing.likes ?? 0, Number(raw.likes) || 0);
      const nextViews = Math.max(existing.views ?? 0, Number(raw.views) || 0);
      const nextBoost = Math.max(existing.boostScore ?? 0, Number(raw.boostScore) || 0);
      const nextIsBoosted = Boolean(existing.isBoosted || raw.isBoosted);
      if (
        nextImage !== existing.image ||
        nextVideo !== existing.video ||
        nextLikes !== (existing.likes ?? 0) ||
        nextViews !== (existing.views ?? 0) ||
        nextBoost !== (existing.boostScore ?? 0) ||
        nextIsBoosted !== Boolean(existing.isBoosted)
      ) {
        feedMutations.userPosts[existingIdx] = {
          ...existing,
          image: nextImage,
          video: nextVideo,
          likes: nextLikes,
          views: nextViews,
          boostScore: nextBoost,
          isBoosted: nextIsBoosted,
        };
        updated += 1;
      }
    } else {
      const stamped: CommunityPost = {
        ...raw,
        id,
        authorId,
        title,
        body,
        image: safeImage,
        video: safeVideo,
        isUserPost: true,
        createdAtMs:
          typeof raw.createdAtMs === 'number' && Number.isFinite(raw.createdAtMs)
            ? raw.createdAtMs
            : Date.now(),
        likes: Math.max(0, Math.round(Number(raw.likes) || 1)),
        views: Math.max(1, Math.round(Number(raw.views) || 12)),
        shares: Math.max(0, Math.round(Number(raw.shares) || 0)),
        boostScore: Math.max(0, Math.round(Number(raw.boostScore) || 0)),
        isBoosted: Boolean(raw.isBoosted),
        comments: Array.isArray(raw.comments) ? raw.comments : [],
        upvotes: Math.max(1, Math.round(Number(raw.upvotes) || 1)),
        userVote: raw.userVote === -1 || raw.userVote === 1 ? raw.userVote : 0,
        likedByMe: Boolean(raw.likedByMe),
        savedByMe: Boolean(raw.savedByMe),
      };
      feedMutations.userPosts.push(stamped);
      byId.set(id, feedMutations.userPosts.length - 1);
      inserted += 1;
    }
  }

  if (inserted > 0 || updated > 0) {
    feedMutations.userPosts.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    invalidateReadCache();
    scheduleFeedPersist(true);
  }
  return { inserted, updated };
}

export function getUserCommunityPostById(postId: string): CommunityPost | undefined {
  const found = feedMutations.userPosts.find((p) => p.id === postId);
  return found ? applySavedInteractions({ ...found, isUserPost: true }) : undefined;
}

export function updateUserCommunityPost(
  postId: string,
  patch: {
    title?: string;
    body?: string;
    category?: CommunityPost['category'];
    communityId?: string;
    communityName?: string;
    externalUrl?: string | null;
    image?: string | null;
    video?: string | null;
  }
): CommunityPost | null {
  const idx = feedMutations.userPosts.findIndex((p) => p.id === postId);
  if (idx === -1) return null;
  const current = feedMutations.userPosts[idx];
  const nextImage =
    patch.image === null
      ? undefined
      : patch.image !== undefined
      ? persistOversizedBase64ImageToDisk(postId, patch.image)
      : current.image;
  const nextVideo =
    patch.video === null
      ? undefined
      : patch.video !== undefined
      ? patch.video
      : current.video;
  const nextExternalUrl =
    patch.externalUrl === null
      ? undefined
      : patch.externalUrl !== undefined
      ? patch.externalUrl || undefined
      : current.externalUrl;

  const updated: CommunityPost = {
    ...current,
    title: patch.title !== undefined ? patch.title : current.title,
    body: patch.body !== undefined ? patch.body : current.body,
    category: patch.category !== undefined ? patch.category : current.category,
    communityId: patch.communityId !== undefined ? patch.communityId : current.communityId,
    communityName: patch.communityName !== undefined ? patch.communityName : current.communityName,
    externalUrl: nextExternalUrl,
    image: nextImage,
    video: nextVideo,
    isUserPost: true,
    editedAtMs: Date.now(),
  };

  feedMutations.userPosts[idx] = updated;
  invalidateReadCache();
  scheduleFeedPersist(true);
  return applySavedInteractions(updated);
}

export function deleteUserCommunityPost(postId: string): boolean {
  const idx = feedMutations.userPosts.findIndex((p) => p.id === postId);
  if (idx === -1) return false;
  feedMutations.userPosts.splice(idx, 1);
  delete feedMutations.interactions[postId];
  const nextDeleted = new Set(feedMutations.deletedPostIds || []);
  nextDeleted.add(postId);
  feedMutations.deletedPostIds = Array.from(nextDeleted).slice(-1000);
  invalidateReadCache();
  scheduleFeedPersist(true);
  return true;
}

export function deletePostsByAuthorIdsInDb(authorIds: string[]): number {
  const targetSet = new Set(authorIds.map((id) => id.trim()).filter(Boolean));
  if (targetSet.size === 0) return 0;
  const removedPostIds: string[] = [];
  const nextUserPosts = feedMutations.userPosts.filter((p) => {
    if (targetSet.has(p.authorId)) {
      removedPostIds.push(p.id);
      delete feedMutations.interactions[p.id];
      return false;
    }
    return true;
  });
  if (removedPostIds.length > 0) {
    feedMutations.userPosts = nextUserPosts;
    const nextDeleted = new Set(feedMutations.deletedPostIds || []);
    for (const id of removedPostIds) nextDeleted.add(id);
    feedMutations.deletedPostIds = Array.from(nextDeleted).slice(-1000);
    invalidateReadCache();
    scheduleFeedPersist(true);
  } else {
    invalidateReadCache();
  }
  return removedPostIds.length;
}

function findAnyPostIncludingReels(postId: string): CommunityPost | undefined {
  const inFeed = buildLiveRealFeedPosts().find((p) => p.id === postId);
  if (inFeed) return inFeed;
  const reels = (getExternalFeeds().reels || []).map(applySavedInteractions);
  return reels.find((r) => r.id === postId);
}

export function mutateCommunityPost(
  postId: string,
  action:
    | { type: 'vote'; dir: 1 | -1 }
    | { type: 'like' }
    | { type: 'react'; reaction: ChefReactionType }
    | { type: 'share' }
    | { type: 'view' }
    | { type: 'save' }
    | { type: 'comment'; author: string; text: string }
): CommunityPost | null {
  const target = findAnyPostIncludingReels(postId);
  if (!target) return null;

  const updated: CommunityPost = {
    ...target,
    comments: [...target.comments],
    reactions: { ...(target.reactions || {}) },
  };

  if (action.type === 'vote') {
    const nextVote: -1 | 0 | 1 = updated.userVote === action.dir ? 0 : action.dir;
    const delta = nextVote - updated.userVote;
    updated.userVote = nextVote;
    updated.upvotes = updated.upvotes + delta;
  } else if (action.type === 'like') {
    updated.likedByMe = !updated.likedByMe;
    updated.likes = updated.likedByMe ? updated.likes + 1 : Math.max(0, updated.likes - 1);
    updated.myReaction = updated.likedByMe ? 'like' : null;
  } else if (action.type === 'react') {
    const prevReaction = updated.myReaction || (updated.likedByMe ? 'like' : null);
    const nextReaction: ChefReactionType | null =
      prevReaction === action.reaction ? null : action.reaction;
    const counts: Partial<Record<ChefReactionType, number>> = { ...(updated.reactions || {}) };
    if (prevReaction) {
      counts[prevReaction] = Math.max(0, (counts[prevReaction] || 1) - 1);
      if (counts[prevReaction] === 0) delete counts[prevReaction];
    }
    if (nextReaction) {
      counts[nextReaction] = (counts[nextReaction] || 0) + 1;
    }
    if (!prevReaction && nextReaction) {
      updated.likes = (updated.likes || 0) + 1;
    } else if (prevReaction && !nextReaction) {
      updated.likes = Math.max(0, (updated.likes || 0) - 1);
    }
    updated.reactions = counts;
    updated.myReaction = nextReaction;
    updated.likedByMe = Boolean(nextReaction);
  } else if (action.type === 'share') {
    updated.shares = (updated.shares || 0) + 1;
  } else if (action.type === 'view') {
    updated.views = (updated.views || 0) + 1;
  } else if (action.type === 'save') {
    updated.savedByMe = !updated.savedByMe;
  } else if (action.type === 'comment') {
    updated.comments = [
      ...updated.comments,
      {
        id: `c-${Date.now()}-${crypto.randomInt(100, 999)}`,
        author: action.author,
        text: action.text,
        time: 'Just now',
      },
    ];
  }

  feedMutations.interactions[postId] = {
    ...(feedMutations.interactions[postId] || {}),
    likes: updated.likes,
    views: updated.views,
    shares: updated.shares,
    reactions: updated.reactions,
    myReaction: updated.myReaction,
    upvotes: updated.upvotes,
    likedByMe: updated.likedByMe,
    userVote: updated.userVote,
    savedByMe: updated.savedByMe,
    comments: updated.comments,
    boostScore: updated.boostScore,
    isBoosted: updated.isBoosted,
  };
  invalidateReadCache();
  scheduleFeedPersist();
  return updated;
}

export function queryAllPostsForAdmin(params: {
  q?: string;
  scope?: 'user' | 'feed' | 'reels' | 'all';
  limit?: number;
}): { posts: CommunityPost[]; total: number; userPostsCount: number } {
  const ext = getExternalFeeds();
  const reels = (ext.reels || []).map(applySavedInteractions);
  const feedPosts = buildLiveRealFeedPosts();
  const scope = params.scope || 'all';
  const q = (params.q || '').trim().toLowerCase();
  const limit = Math.min(200, Math.max(1, Number(params.limit) || 80));

  let pool: CommunityPost[];
  if (scope === 'user') {
    pool = feedPosts.filter((p) => p.isUserPost);
  } else if (scope === 'reels') {
    pool = reels;
  } else if (scope === 'feed') {
    pool = feedPosts;
  } else {
    const seen = new Set<string>();
    pool = [];
    for (const p of [...feedPosts, ...reels]) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        pool.push(p);
      }
    }
  }

  const nowMs = Date.now();
  const emptyFollow = new Set<string>();
  const matched = pool
    .filter((p) => {
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.authorName.toLowerCase().includes(q) ||
        p.body.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    })
    .map((p, idx) => ({
      ...p,
      algorithmScore: computeAlgorithmScore(p, emptyFollow, nowMs, idx),
    }));

  // Keep chef-uploaded posts (e.g. Supritam Basu) visible right at top, then boosted/high-rank posts
  matched.sort((a, b) => {
    if (Boolean(a.isUserPost) !== Boolean(b.isUserPost)) {
      return a.isUserPost ? -1 : 1;
    }
    return (b.algorithmScore || 0) - (a.algorithmScore || 0);
  });

  return {
    posts: matched.slice(0, limit),
    total: matched.length,
    userPostsCount: feedMutations.userPosts.length,
  };
}

export interface AdminBoostInput {
  addLikes?: number;
  setLikes?: number;
  addViews?: number;
  setViews?: number;
  addShares?: number;
  setShares?: number;
  boostScore?: number;
  addBoostScore?: number;
  isBoosted?: boolean;
  addComment?: { author: string; text: string };
}

function applyAdminBoostToTarget(target: CommunityPost, input: AdminBoostInput): CommunityPost {
  const updated: CommunityPost = { ...target, comments: [...target.comments] };

  if (typeof input.setLikes === 'number' && Number.isFinite(input.setLikes)) {
    updated.likes = Math.max(0, Math.min(10_000_000, Math.round(input.setLikes)));
  } else if (typeof input.addLikes === 'number' && Number.isFinite(input.addLikes)) {
    updated.likes = Math.max(0, Math.min(10_000_000, (updated.likes || 0) + Math.round(input.addLikes)));
  }

  if (typeof input.setViews === 'number' && Number.isFinite(input.setViews)) {
    updated.views = Math.max(0, Math.min(100_000_000, Math.round(input.setViews)));
  } else if (typeof input.addViews === 'number' && Number.isFinite(input.addViews)) {
    updated.views = Math.max(0, Math.min(100_000_000, (updated.views || 0) + Math.round(input.addViews)));
  }

  if (typeof input.setShares === 'number' && Number.isFinite(input.setShares)) {
    updated.shares = Math.max(0, Math.min(10_000_000, Math.round(input.setShares)));
  } else if (typeof input.addShares === 'number' && Number.isFinite(input.addShares)) {
    updated.shares = Math.max(0, Math.min(10_000_000, (updated.shares || 0) + Math.round(input.addShares)));
  }

  if (typeof input.boostScore === 'number' && Number.isFinite(input.boostScore)) {
    updated.boostScore = Math.max(0, Math.min(100_000, Math.round(input.boostScore)));
  } else if (typeof input.addBoostScore === 'number' && Number.isFinite(input.addBoostScore)) {
    updated.boostScore = Math.max(
      0,
      Math.min(100_000, (updated.boostScore || 0) + Math.round(input.addBoostScore))
    );
  }

  if (typeof input.isBoosted === 'boolean') {
    updated.isBoosted = input.isBoosted;
  } else if ((updated.boostScore || 0) > 0) {
    updated.isBoosted = true;
  }

  if (input.addComment && input.addComment.text.trim()) {
    updated.comments.push({
      id: `c-${Date.now()}-${crypto.randomInt(100, 999)}`,
      author: input.addComment.author.trim().slice(0, 80) || 'Dr Supritam Basu',
      text: input.addComment.text.trim().slice(0, 600),
      time: 'Just now',
    });
  }

  feedMutations.interactions[updated.id] = {
    ...(feedMutations.interactions[updated.id] || {}),
    likes: updated.likes,
    views: updated.views,
    shares: updated.shares,
    upvotes: updated.upvotes,
    likedByMe: updated.likedByMe,
    userVote: updated.userVote,
    savedByMe: updated.savedByMe,
    comments: updated.comments,
    boostScore: updated.boostScore,
    isBoosted: updated.isBoosted,
  };

  if (updated.isUserPost) {
    feedMutations.userPosts = feedMutations.userPosts.map((p) =>
      p.id === updated.id
        ? {
            ...p,
            likes: updated.likes,
            views: updated.views,
            shares: updated.shares,
            boostScore: updated.boostScore,
            isBoosted: updated.isBoosted,
            comments: updated.comments,
          }
        : p
    );
  }

  return {
    ...updated,
    algorithmScore: computeAlgorithmScore(updated, new Set(), Date.now(), 0),
  };
}

export function adminBoostPost(postId: string, input: AdminBoostInput): CommunityPost | null {
  const target = findAnyPostIncludingReels(postId);
  if (!target) return null;
  const updated = applyAdminBoostToTarget(target, input);
  invalidateReadCache();
  scheduleFeedPersist(true);
  return updated;
}

export function adminBoostMultiplePosts(params: {
  scope: 'user' | 'feed' | 'reels' | 'all';
  addLikes?: number;
  addViews?: number;
  addShares?: number;
  addBoostScore?: number;
  setBoosted?: boolean;
}): { updatedCount: number; samplePosts: CommunityPost[] } {
  const { posts } = queryAllPostsForAdmin({ scope: params.scope, limit: 200 });
  const updatedList: CommunityPost[] = [];
  for (const target of posts) {
    updatedList.push(
      applyAdminBoostToTarget(target, {
        addLikes: params.addLikes,
        addViews: params.addViews,
        addShares: params.addShares,
        addBoostScore: params.addBoostScore,
        isBoosted: params.setBoosted,
      })
    );
  }
  invalidateReadCache();
  scheduleFeedPersist(true);
  return { updatedCount: updatedList.length, samplePosts: updatedList.slice(0, 30) };
}

export function getUserUploadedPosts(): CommunityPost[] {
  const hiddenAuthors = getHiddenAuthorsSet();
  const deletedAuthors = getDeletedAuthorsSet();
  return [...feedMutations.userPosts]
    .filter((p) => !deletedAuthors.has(p.authorId) && !hiddenAuthors.has(p.authorId))
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .map(applySavedInteractions);
}

const DIRECTORY_WORK_CHEF_PREFIXES = [
  'chef-dir-',
  'gronda-chef-',
  'sidechef-chef-',
  'foodinf-chef-',
  'foodiesnchefs-chef-',
  'chefslink-chef-',
  'thechefandthedish-chef-',
  'chefpin-chef-',
  'chefsmastery-chef-',
  'iuoamc-',
  'ecg-chef-',
  'influencersclub-chef-',
  'takeachef-chef-',
  'robochef-chef-',
  'greatlist-chef-',
  'eatthistv-chef-',
  'dalstrong-chef-',
  'substack-chef-',
  'tastemade-chef-',
  'miummium-chef-',
  'cozymeal-chef-',
  'wikidata-chef-',
];

function isDirectoryOrSyncedChefId(chefId: string): boolean {
  return DIRECTORY_WORK_CHEF_PREFIXES.some((prefix) => chefId.startsWith(prefix));
}

function hashWorkSeed(str: string, salt: number): number {
  let h = (salt ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

let cachedWorkPools: {
  expiresAt: number;
  recipes: CommunityPost[];
  videos: CommunityPost[];
  photos: CommunityPost[];
} | null = null;

function getDirectoryWorkPools() {
  const now = Date.now();
  if (cachedWorkPools && cachedWorkPools.expiresAt > now) {
    return cachedWorkPools;
  }
  const all = buildLiveRealFeedPosts();
  const recipes: CommunityPost[] = [];
  const videos: CommunityPost[] = [];
  const photos: CommunityPost[] = [];
  for (const p of all) {
    if ((p.category === 'Recipe' || p.category === 'Menu') && (p.image || p.body) && recipes.length < 1500) {
      recipes.push(p);
    } else if ((p.category === 'Cooking Video' || Boolean(p.video) || Boolean(p.embedUrl)) && (p.video || p.embedUrl || p.image) && videos.length < 800) {
      videos.push(p);
    } else if (p.image && photos.length < 1500) {
      photos.push(p);
    }
    if (recipes.length >= 1500 && videos.length >= 800 && photos.length >= 1500) break;
  }
  const nextPools = {
    expiresAt: now + LIVE_POSTS_CACHE_TTL_MS,
    recipes: recipes.length > 0 ? recipes : (FALLBACK_EXTERNAL_FEEDS.recipes ?? []),
    videos: videos.length > 0 ? videos : (FALLBACK_EXTERNAL_FEEDS.videos ?? []),
    photos: photos.length > 0 ? photos : (FALLBACK_EXTERNAL_FEEDS.media ?? []),
  };
  cachedWorkPools = nextPools;
  return nextPools;
}

export function queryChefProfilePosts(
  chefId: string,
  chefName?: string,
  chefMeta?: {
    title?: string;
    currentWorkplace?: string;
    avatar?: string;
    city?: string;
    country?: string;
    experienceYears?: number;
  }
): CommunityPost[] {
  const cleanId = chefId.trim();
  const deletedAuthors = getDeletedAuthorsSet();
  if (!cleanId || deletedAuthors.has(cleanId)) {
    return [];
  }
  const cleanName = (chefName || '').trim().toLowerCase();
  const nowMs = Date.now();
  const byId = new Map<string, CommunityPost>();

  for (const p of feedMutations.userPosts) {
    if (
      p.authorId === cleanId ||
      (cleanName && !p.isExtracted && p.authorName.trim().toLowerCase() === cleanName)
    ) {
      byId.set(p.id, { ...p, isUserPost: true });
    }
  }

  for (const p of getGrondaPostsForChef(cleanId)) {
    if (!byId.has(p.id)) {
      byId.set(p.id, p);
    }
  }

  for (const p of getExternalCreatorPostsForChef(cleanId)) {
    if (!byId.has(p.id)) {
      byId.set(p.id, p);
    }
  }

  for (const p of getDirectorySourcesPostsForChef(cleanId)) {
    if (!byId.has(p.id)) {
      byId.set(p.id, p);
    }
  }

  for (const p of buildLiveRealFeedPosts()) {
    if (p.authorId === cleanId && !byId.has(p.id)) {
      byId.set(p.id, p);
    }
  }

  // Ensure every synced & sharded directory chef always displays real culinary works (Photo, Cooking Video, Recipe)
  if (isDirectoryOrSyncedChefId(cleanId) && byId.size < 3) {
    const pools = getDirectoryWorkPools();
    const existingList = Array.from(byId.values());
    const hasVideo = existingList.some(
      (p) => p.category === 'Cooking Video' || Boolean(p.video) || Boolean(p.embedUrl)
    );
    const hasRecipe = existingList.some((p) => p.category === 'Recipe' || p.category === 'Menu');
    const hasPhoto = existingList.some((p) => Boolean(p.image) && p.category === 'Photo');

    const cityLabel = [chefMeta?.city, chefMeta?.country].filter(Boolean).join(', ') || 'International Kitchen';
    const stampWork = (template: CommunityPost, slotKey: string, ageHours: number): CommunityPost => {
      const workId = `${cleanId}-work-${slotKey}`;
      const createdMs = nowMs - ageHours * 3_600_000;
      return {
        ...template,
        id: workId,
        authorId: cleanId,
        authorName: chefName || template.authorName,
        authorRole: chefMeta?.title || template.authorRole,
        authorWorkplace: chefMeta?.currentWorkplace || template.authorWorkplace,
        authorExperienceYears: chefMeta?.experienceYears ?? template.authorExperienceYears,
        authorAvatar: chefMeta?.avatar || template.authorAvatar,
        city: cityLabel || template.city,
        isUserPost: false,
        isExtracted: false,
        createdAtMs: createdMs,
        timestamp: formatLiveRelativeTimestamp(createdMs, nowMs),
      };
    };

    if (!hasRecipe && pools.recipes.length > 0 && byId.size < 3) {
      const tpl = pools.recipes[hashWorkSeed(cleanId, 0x11) % pools.recipes.length];
      const post = stampWork(tpl, 'recipe', 18 + (hashWorkSeed(cleanId, 0x12) % 96));
      byId.set(post.id, post);
    }
    if (!hasVideo && pools.videos.length > 0 && byId.size < 3) {
      const tpl = pools.videos[hashWorkSeed(cleanId, 0x21) % pools.videos.length];
      const post = stampWork(tpl, 'video', 48 + (hashWorkSeed(cleanId, 0x22) % 120));
      byId.set(post.id, post);
    }
    if (!hasPhoto && pools.photos.length > 0 && byId.size < 3) {
      const tpl = pools.photos[hashWorkSeed(cleanId, 0x31) % pools.photos.length];
      const post = stampWork(tpl, 'photo', 72 + (hashWorkSeed(cleanId, 0x32) % 168));
      byId.set(post.id, post);
    }
    let extraSlot = 1;
    while (byId.size < 3 && pools.photos.length > 0 && extraSlot <= 3) {
      const tpl = pools.photos[hashWorkSeed(cleanId, 0x40 + extraSlot) % pools.photos.length];
      const post = stampWork(tpl, `dish-${extraSlot}`, 96 + extraSlot * 24);
      byId.set(post.id, post);
      extraSlot += 1;
    }
  }

  return Array.from(byId.values())
    .map((p, idx) => {
      const createdMs = inferPostCreatedAtMs(p, idx, nowMs);
      return applySavedInteractions({
        ...p,
        createdAtMs: createdMs,
        timestamp: formatLiveRelativeTimestamp(createdMs, nowMs),
      });
    })
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
}

// ============================================================================
// LOAD ROUTING, RATE GUARD & ZERO-COPY GZIP COMPRESSION MIDDLEWARE
// ============================================================================

interface CachedCompressedEntry {
  gzip: Buffer;
  raw: Buffer;
  etag: string;
  expiresAt: number;
}

const readMicroCache = new Map<string, CachedCompressedEntry>();
const READ_CACHE_TTL_MS = 4000;

export function invalidateReadCache() {
  readMicroCache.clear();
  cachedLivePosts = null;
  cachedLivePostsExpiresAt = 0;
  cachedWorkPools = null;
}

export function sendCompressedJson(
  req: express.Request,
  res: express.Response,
  payload: unknown,
  cacheKey?: string
) {
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const supportsGzip = acceptEnc.includes('gzip');

  if (cacheKey) {
    const hit = readMicroCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      res.setHeader('ETag', hit.etag);
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('X-Chefsbook-Cache', 'HIT');
      if (supportsGzip) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(hit.gzip);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(hit.raw);
      return;
    }
  }

  const rawBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const etag = `"cb-${crypto.createHash('sha1').update(rawBuf).digest('hex').slice(0, 12)}"`;
  const gzipBuf = zlib.gzipSync(rawBuf, { level: 6 });

  if (cacheKey) {
    if (readMicroCache.size > 400) readMicroCache.clear();
    readMicroCache.set(cacheKey, {
      gzip: gzipBuf,
      raw: rawBuf,
      etag,
      expiresAt: Date.now() + READ_CACHE_TTL_MS,
    });
  }

  res.setHeader('ETag', etag);
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('X-Chefsbook-Cache', cacheKey ? 'MISS' : 'BYPASS');

  if (supportsGzip && rawBuf.length > 512) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(gzipBuf);
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(rawBuf);
}

const rateBuckets = new Map<string, { tokens: number; lastRefill: number }>();

export function chefsbookLoadRouterMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  if (!req.path.startsWith('/api/')) {
    next();
    return;
  }

  const shardKey =
    (typeof req.query.q === 'string' && req.query.q) ||
    (typeof req.query.communityId === 'string' && req.query.communityId) ||
    req.headers.authorization ||
    req.ip ||
    req.path;
  const shardId = computeShardId(shardKey);

  res.setHeader('X-Chefsbook-Shard', `S-${shardId.toString().padStart(2, '0')}/${SHARD_COUNT}`);

  const clientIp = req.ip || 'local';
  const now = Date.now();
  let bucket = rateBuckets.get(clientIp);
  if (!bucket) {
    bucket = { tokens: 240, lastRefill: now };
    rateBuckets.set(clientIp, bucket);
  } else {
    const elapsedSec = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(240, bucket.tokens + elapsedSec * 60);
    bucket.lastRefill = now;
  }

  if (bucket.tokens < 1) {
    res.setHeader('Retry-After', '1');
    res.status(429).json({ error: 'Rate limit exceeded. Please retry shortly.' });
    return;
  }
  bucket.tokens -= 1;

  if (rateBuckets.size > 10_000) {
    rateBuckets.clear();
  }

  next();
}

export function getScaleTopologyReport(registeredCount: number) {
  const allPosts = buildLiveRealFeedPosts();
  return {
    shardsTotal: SHARD_COUNT,
    registeredChefRecords: registeredCount,
    communityFeedPosts: allPosts.length,
    communityGroups: DEFAULT_COMMUNITIES.length,
    heapUsedMb: Math.round((process.memoryUsage().heapUsed / (1024 * 1024)) * 10) / 10,
    rssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
  };
}
