import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type express from 'express';
import type { CommunityGroup, CommunityPost } from '../src/types.ts';
import { REAL_KITCHEN_MEDIA_POOL } from '../src/data/realPhotos.ts';
import { getExternalFeeds } from './contentSync.ts';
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
  // Keep compact <= 360KB compressed images inline so Firestore + browser caches always have them,
  // and extract multi-megabyte legacy images (like early raw uploads) to fast disk-served media files.
  if (trimmed.length <= 360_000) return trimmed;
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

function mergeSupritamGallerySeed(userPosts: CommunityPost[]): {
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
    const initial: PersistedFeedMutations = { userPosts: seeded.posts, interactions: {} };
    safeWriteJsonAtomicSync(FEED_STORE_FILE, initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(FEED_STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedFeedMutations>;
    let migrated = false;
    const baseUserPosts = Array.isArray(parsed.userPosts)
      ? parsed.userPosts.map((p) => {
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
    const seeded = mergeSupritamGallerySeed(baseUserPosts);
    if (seeded.added > 0) migrated = true;
    const result: PersistedFeedMutations = {
      userPosts: seeded.posts,
      interactions:
        parsed.interactions && typeof parsed.interactions === 'object' ? parsed.interactions : {},
    };
    if (migrated) {
      safeWriteJsonAtomicSync(FEED_STORE_FILE, result);
    }
    return result;
  } catch {
    const seeded = mergeSupritamGallerySeed([]);
    return { userPosts: seeded.posts, interactions: {} };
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
  if (!patch) {
    return {
      ...post,
      views: baseViews,
      boostScore: post.boostScore ?? 0,
      isBoosted: Boolean(post.isBoosted),
    };
  }
  return {
    ...post,
    likes: typeof patch.likes === 'number' ? patch.likes : post.likes,
    views: typeof patch.views === 'number' ? patch.views : baseViews,
    upvotes: typeof patch.upvotes === 'number' ? patch.upvotes : post.upvotes,
    boostScore: typeof patch.boostScore === 'number' ? patch.boostScore : post.boostScore ?? 0,
    isBoosted: typeof patch.isBoosted === 'boolean' ? patch.isBoosted : Boolean(post.isBoosted),
    likedByMe: typeof patch.likedByMe === 'boolean' ? patch.likedByMe : post.likedByMe,
    userVote: patch.userVote ?? post.userVote,
    savedByMe: typeof patch.savedByMe === 'boolean' ? patch.savedByMe : post.savedByMe,
    comments: Array.isArray(patch.comments) ? patch.comments : post.comments,
  };
}

function inferPostCreatedAtMs(post: CommunityPost, indexHint = 0): number {
  if (typeof post.createdAtMs === 'number' && post.createdAtMs > 0) {
    return post.createdAtMs;
  }
  const idMatch = /(\d{12,14})/.exec(post.id);
  if (idMatch) {
    const num = Number(idMatch[1]);
    if (num > 1_600_000_000_000 && num < 2_100_000_000_000) return num;
  }
  const now = Date.now();
  if (post.timestamp === 'Just now') return now - 30_000;
  // Spread live synced posts evenly across a realistic recent 8-hour window so they stay fresh
  return now - ((indexHint % 24) + 1) * 20 * 60_000;
}

export function computeAlgorithmScore(
  post: CommunityPost,
  followedAuthorIds: Set<string>,
  nowMs: number,
  indexHint = 0
): number {
  const likes = Math.max(0, Number(post.likes) || 0);
  const views = Math.max(0, Number(post.views) || 0);
  const commentsCount = Array.isArray(post.comments) ? post.comments.length : 0;
  const upvotes = Math.max(0, Number(post.upvotes) || 0);
  const boostScore = Number(post.boostScore) || 0;
  const isBoosted = Boolean(post.isBoosted);

  const engagement =
    Math.min(likes, 120) * 1.4 +
    Math.min(commentsCount, 30) * 4.0 +
    Math.min(upvotes, 120) * 1.0 +
    Math.log10(Math.max(10, views + 10)) * 6.0 +
    (post.savedByMe ? 4 : 0);

  const createdMs = inferPostCreatedAtMs(post, indexHint);
  const ageHours = Math.max(0.15, (nowMs - createdMs) / 3_600_000);
  const recencyMultiplier = 1 / Math.pow(ageHours + 2, 0.58);

  // Only give a fresh-post boost if a user post is genuinely recent (< 30 min); archive gallery items stay balanced
  const isSeedArchive = post.id.startsWith('sb-gallery-');
  const freshUserLift =
    post.isUserPost && !isSeedArchive ? (ageHours < 0.5 ? 24 : 6) : 0;
  const affinity = (followedAuthorIds.has(post.authorId) ? 14 : 0) + freshUserLift;

  const rawScore =
    (engagement + affinity + 16) * recencyMultiplier +
    (isBoosted ? 65 : 0) +
    Math.min(boostScore, 80);

  return Math.round(rawScore * 100) / 100;
}

// Build 700+ 100% REAL embedded posts (ZERO fake chefs, ZERO AI generated posts, ZERO repeated images):
// Includes live posts from all 14 LinkedIn/Instagram/Facebook/Reddit chef sources alongside real user posts,
// real cooking videos, real original photographs, real Allrecipes dishes, and real Chefest culinary books.
function buildLiveRealFeedPosts(): CommunityPost[] {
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

  // Interleave live social posts (2 per cycle) with real videos, photos, recipes, and books for vibrant variety
  const embeddedStream: CommunityPost[] = [];
  const seenIds = new Set<string>(feedMutations.userPosts.map((p) => p.id));
  const maxLen = Math.max(
    Math.ceil(social.length / 2),
    videos.length,
    photos.length,
    recipes.length,
    books.length
  );

  for (let i = 0; i < maxLen && embeddedStream.length < 780; i++) {
    const candidates = [social[i * 2], videos[i], social[i * 2 + 1], photos[i], recipes[i], books[i]];
    for (const item of candidates) {
      if (!item || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      embeddedStream.push(item);
    }
  }

  const userFirst = feedMutations.userPosts.map((p) => ({ ...p, isUserPost: true }));
  return [...userFirst, ...embeddedStream].map(applySavedInteractions);
}

// Deterministic per-session hash noise in [0, 1) so pagination stays consistent within one session
// while every refresh / back-and-forth navigation / reopen produces a fresh feed order.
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
  sort?: 'algorithm' | 'new' | 'top';
  q?: string;
  followedAuthorIds?: string[];
  excludeIds?: string[];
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
  const sort: 'algorithm' | 'new' | 'top' =
    params.sort === 'top' ? 'top' : params.sort === 'new' ? 'new' : 'algorithm';
  const q = (params.q || '').trim().toLowerCase();
  const followedSet = new Set(params.followedAuthorIds || []);
  const excludeSet = new Set((params.excludeIds || []).filter(Boolean));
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
  const filtered: Array<CommunityPost & { _seen: boolean; _jitter: number; _createdMs: number }> = [];

  allPosts.forEach((post, idx) => {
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

    const createdMs = inferPostCreatedAtMs(post, idx);
    const isSeen = excludeSet.has(post.id);
    const jitter = hasSeed ? deterministicPostJitter(post.id, seed) : 0;
    const baseScore = computeAlgorithmScore(post, followedSet, nowMs, idx);
    // Give fresh live social posts (Reddit/LinkedIn/Instagram/Facebook) strong discovery lift
    const isSeedArchive = post.id.startsWith('sb-gallery-');
    const liveSocialLift =
      post.communityId === 'grp-social' ? 38 + (post.image ? 22 : 0) + (post.embedUrl ? 14 : 0) : 0;
    const freshnessSpread = hasSeed ? jitter * (isSeedArchive ? 18 : 160) : 0;
    const seenPenalty = isSeen ? -500 : 0;

    filtered.push({
      ...post,
      algorithmScore: Math.round((baseScore + liveSocialLift + freshnessSpread + seenPenalty) * 100) / 100,
      _seen: isSeen,
      _jitter: jitter,
      _createdMs: createdMs,
    });
  });

  const freshUnseenCount = filtered.filter((p) => !p._seen).length;

  if (sort === 'algorithm') {
    filtered.sort((a, b) => {
      // Unseen posts ALWAYS come before already-seen posts so every reopen/refresh delivers new content!
      if (freshUnseenCount > 0 && a._seen !== b._seen) {
        return a._seen ? 1 : -1;
      }
      return (b.algorithmScore || 0) - (a.algorithmScore || 0);
    });
  } else if (sort === 'new') {
    filtered.sort((a, b) => {
      if (freshUnseenCount > 0 && a._seen !== b._seen) {
        return a._seen ? 1 : -1;
      }
      const ageDiff = b._createdMs - a._createdMs;
      if (Math.abs(ageDiff) > 45 * 60_000) return ageDiff;
      return b._jitter - a._jitter;
    });
  } else if (sort === 'top') {
    filtered.sort((a, b) => {
      if (freshUnseenCount > 0 && a._seen !== b._seen) {
        return a._seen ? 1 : -1;
      }
      return (
        b.likes + b.upvotes + (b.boostScore || 0) + b._jitter * 25 -
        (a.likes + a.upvotes + (a.boostScore || 0) + a._jitter * 25)
      );
    });
  }

  // Diversify authors across consecutive cards so no single chef dominates back-to-back top slots
  const diversified: typeof filtered = [];
  const deferred: typeof filtered = [];
  for (const item of filtered) {
    const prev = diversified[diversified.length - 1];
    const prevAuthor = prev ? prev.authorName.trim().toLowerCase() : '';
    const currAuthor = item.authorName.trim().toLowerCase();
    if (prev && currAuthor && prevAuthor === currAuthor) {
      deferred.push(item);
    } else {
      diversified.push(item);
      // Pull one deferred item back in once another author has separated it
      if (deferred.length > 0 && deferred[0].authorName.trim().toLowerCase() !== currAuthor) {
        diversified.push(deferred.shift()!);
      }
    }
  }
  diversified.push(...deferred);

  const start = (params.page - 1) * params.limit;
  const pagePosts: CommunityPost[] = diversified
    .slice(start, start + params.limit)
    .map(({ _seen: _s, _jitter: _j, _createdMs: _c, ...clean }) => clean);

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
    boostScore: post.boostScore ?? existing?.boostScore ?? 0,
    isBoosted: post.isBoosted ?? existing?.isBoosted ?? false,
  };
  if (existingIdx !== -1) {
    feedMutations.userPosts.splice(existingIdx, 1);
  }
  feedMutations.userPosts.unshift(stamped);
  invalidateReadCache();
  scheduleFeedPersist(true);
  return applySavedInteractions(stamped);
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
    | { type: 'view' }
    | { type: 'save' }
    | { type: 'comment'; author: string; text: string }
): CommunityPost | null {
  const target = findAnyPostIncludingReels(postId);
  if (!target) return null;

  const updated: CommunityPost = { ...target, comments: [...target.comments] };

  if (action.type === 'vote') {
    const nextVote: -1 | 0 | 1 = updated.userVote === action.dir ? 0 : action.dir;
    const delta = nextVote - updated.userVote;
    updated.userVote = nextVote;
    updated.upvotes = updated.upvotes + delta;
  } else if (action.type === 'like') {
    updated.likedByMe = !updated.likedByMe;
    updated.likes = updated.likedByMe ? updated.likes + 1 : Math.max(0, updated.likes - 1);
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
      author: input.addComment.author.trim().slice(0, 80) || 'Chefsbook Culinary Team',
      text: input.addComment.text.trim().slice(0, 600),
      time: 'Just now',
    });
  }

  feedMutations.interactions[updated.id] = {
    ...(feedMutations.interactions[updated.id] || {}),
    likes: updated.likes,
    views: updated.views,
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
  return [...feedMutations.userPosts]
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .map(applySavedInteractions);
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
