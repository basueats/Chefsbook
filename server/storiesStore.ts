import fs from 'fs';
import type { Chef, ChefStory, ChefStoryComment } from '../src/types.ts';
import { invalidateReadCache, persistOversizedBase64ImageToDisk } from './scaleEngine.ts';
import {
  IS_SERVERLESS,
  resolveDataFilePath,
  safeWriteJsonAtomicAsync,
  safeWriteJsonAtomicSync,
} from './storagePaths.ts';

export const STORY_TTL_MS = 24 * 60 * 60 * 1000; // Strictly 24 hours
const STORIES_FILE = resolveDataFilePath('chef-stories.json');

let hiddenStoryChefIdsProvider: (() => Set<string>) | null = null;
export function registerHiddenStoryChefIdsProvider(fn: () => Set<string>) {
  hiddenStoryChefIdsProvider = fn;
}

let deletedStoryChefIdsProvider: (() => Set<string>) | null = null;
export function registerDeletedStoryChefIdsProvider(fn: () => Set<string>) {
  deletedStoryChefIdsProvider = fn;
}
function getDeletedStoryChefsSet(): Set<string> {
  return deletedStoryChefIdsProvider ? deletedStoryChefIdsProvider() : new Set<string>();
}

interface StoredChefStory extends ChefStory {
  likes: number;
  likedByIds: string[];
  views: number;
  boostScore: number;
  isBoosted: boolean;
  comments: ChefStoryComment[];
}

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function sanitizeStoryComments(raw: unknown): ChefStoryComment[] {
  if (!Array.isArray(raw)) return [];
  const out: ChefStoryComment[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 80) : '';
    const author =
      typeof obj.author === 'string' && obj.author.trim()
        ? obj.author.trim().slice(0, 80)
        : 'Chef';
    const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 400) : '';
    const time =
      typeof obj.time === 'string' && obj.time.trim() ? obj.time.trim().slice(0, 40) : 'Just now';
    if (!text) continue;
    const key = id || `${author.toLowerCase()}::${text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: id || `sc-${Date.now()}-${out.length}`,
      author,
      text,
      time,
    });
    if (out.length >= 100) break;
  }
  return out;
}

function mergeStoryComments(
  existing: ChefStoryComment[],
  incoming: ChefStoryComment[]
): ChefStoryComment[] {
  const byKey = new Map<string, ChefStoryComment>();
  for (const c of [...existing, ...incoming]) {
    if (!c.text.trim()) continue;
    const key = c.id || `${c.author.toLowerCase()}::${c.text.toLowerCase()}`;
    if (!byKey.has(key)) {
      byKey.set(key, c);
    }
  }
  return Array.from(byKey.values()).slice(-100);
}

function sanitizeLikedIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      unique.add(item.trim().slice(0, 128));
      if (unique.size >= 500) break;
    }
  }
  return Array.from(unique);
}

function formatRelativeStoryTime(createdAtMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return '23h ago';
}

function isActiveStory(story: Partial<ChefStory>, nowMs = Date.now()): story is ChefStory {
  if (!story || typeof story.id !== 'string' || !story.id.trim()) return false;
  if (typeof story.title !== 'string' || !story.title.trim()) return false;
  const createdMs =
    typeof story.createdAtMs === 'number' && Number.isFinite(story.createdAtMs)
      ? story.createdAtMs
      : 0;
  const expiresMs =
    typeof story.expiresAtMs === 'number' && Number.isFinite(story.expiresAtMs)
      ? story.expiresAtMs
      : createdMs > 0
      ? createdMs + STORY_TTL_MS
      : 0;
  return expiresMs > nowMs && (createdMs <= 0 || expiresMs - createdMs <= STORY_TTL_MS + 60_000);
}

function normalizeStoredStory(
  item: Partial<ChefStory>,
  nowMs: number,
  mediaImageOverride?: string
): StoredChefStory {
  const createdAtMs =
    typeof item.createdAtMs === 'number' && item.createdAtMs > 0
      ? item.createdAtMs
      : (item.expiresAtMs || nowMs + STORY_TTL_MS) - STORY_TTL_MS;
  const likedByIds = sanitizeLikedIds(item.likedByIds);
  const likes = Math.max(
    likedByIds.length,
    typeof item.likes === 'number' && Number.isFinite(item.likes) ? clampInt(item.likes, 0, 5_000_000) : 0
  );
  const views = Math.max(
    1,
    typeof item.views === 'number' && Number.isFinite(item.views) ? clampInt(item.views, 1, 50_000_000) : 1
  );
  const boostScore =
    typeof item.boostScore === 'number' && Number.isFinite(item.boostScore)
      ? clampInt(item.boostScore, 0, 100_000)
      : 0;
  const isBoosted = Boolean(item.isBoosted || boostScore > 0);
  const comments = sanitizeStoryComments(item.comments);

  return {
    id: String(item.id || `st-${nowMs}`),
    chefId: String(item.chefId || ''),
    authorUid: typeof item.authorUid === 'string' ? item.authorUid : undefined,
    chefName: String(item.chefName || 'Chef'),
    chefAvatar: String(item.chefAvatar || ''),
    chefWorkplace: String(item.chefWorkplace || 'Chefsbook Kitchen'),
    title: String(item.title || 'Kitchen Moment').trim().slice(0, 180),
    mediaImage: mediaImageOverride ?? item.mediaImage ?? '',
    mediaVideo: typeof item.mediaVideo === 'string' && item.mediaVideo.trim() ? item.mediaVideo.trim() : undefined,
    timeAgo: formatRelativeStoryTime(createdAtMs, nowMs),
    createdAtMs,
    expiresAtMs: item.expiresAtMs || createdAtMs + STORY_TTL_MS,
    likes,
    likedByIds,
    views,
    boostScore,
    isBoosted,
    comments,
  };
}

function toClientStory(story: StoredChefStory, nowMs: number, viewerChefId?: string): ChefStory {
  const createdAtMs = story.createdAtMs || (story.expiresAtMs ? story.expiresAtMs - STORY_TTL_MS : nowMs);
  const likedByMe = Boolean(
    viewerChefId && Array.isArray(story.likedByIds) && story.likedByIds.includes(viewerChefId)
  );
  return {
    id: story.id,
    chefId: story.chefId,
    authorUid: story.authorUid,
    chefName: story.chefName,
    chefAvatar: story.chefAvatar,
    chefWorkplace: story.chefWorkplace,
    title: story.title,
    mediaImage: story.mediaImage,
    mediaVideo: story.mediaVideo,
    timeAgo: formatRelativeStoryTime(createdAtMs, nowMs),
    createdAtMs,
    expiresAtMs: story.expiresAtMs || createdAtMs + STORY_TTL_MS,
    likes: story.likes,
    likedByMe,
    views: story.views,
    boostScore: story.boostScore,
    isBoosted: story.isBoosted,
    comments: story.comments,
  };
}

function sortStoriesForDisplay(list: StoredChefStory[]): StoredChefStory[] {
  return list.slice().sort((a, b) => {
    const boostFlagDiff = (b.isBoosted ? 1 : 0) - (a.isBoosted ? 1 : 0);
    if (boostFlagDiff !== 0) return boostFlagDiff;
    const boostScoreDiff = (b.boostScore || 0) - (a.boostScore || 0);
    if (boostScoreDiff !== 0) return boostScoreDiff;
    return (b.createdAtMs || 0) - (a.createdAtMs || 0);
  });
}

function loadStories(): StoredChefStory[] {
  if (!fs.existsSync(STORIES_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(STORIES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const nowMs = Date.now();
    let changed = false;
    const active: StoredChefStory[] = [];
    for (const item of parsed as Partial<ChefStory>[]) {
      if (!isActiveStory(item, nowMs)) {
        changed = true;
        continue;
      }
      const nextImg = persistOversizedBase64ImageToDisk(`story-${item.id}`, item.mediaImage);
      if (nextImg !== item.mediaImage) changed = true;
      active.push(normalizeStoredStory(item, nowMs, nextImg || item.mediaImage || ''));
    }
    if (changed) {
      safeWriteJsonAtomicSync(STORIES_FILE, active);
    }
    return active;
  } catch {
    return [];
  }
}

let storiesDb: StoredChefStory[] = loadStories();
let storiesFlushTimer: NodeJS.Timeout | null = null;
let storiesFlushQueued = false;

function scheduleStoriesPersist(immediate = false) {
  if (immediate || IS_SERVERLESS) {
    storiesFlushQueued = false;
    if (storiesFlushTimer) {
      clearTimeout(storiesFlushTimer);
      storiesFlushTimer = null;
    }
    safeWriteJsonAtomicSync(STORIES_FILE, storiesDb);
    return;
  }
  storiesFlushQueued = true;
  if (storiesFlushTimer) return;
  storiesFlushTimer = setTimeout(() => {
    storiesFlushTimer = null;
    if (!storiesFlushQueued) return;
    storiesFlushQueued = false;
    safeWriteJsonAtomicAsync(STORIES_FILE, storiesDb).catch((err) => {
      console.error('[StoriesStore] Async flush failed:', err);
    });
  }, 150);
}

function pruneExpiredStoriesNow(nowMs = Date.now()): boolean {
  const before = storiesDb.length;
  storiesDb = storiesDb.filter((s) => isActiveStory(s, nowMs));
  return storiesDb.length !== before;
}

export function getActiveChefStories(nowMs = Date.now(), viewerChefId?: string): ChefStory[] {
  const pruned = pruneExpiredStoriesNow(nowMs);
  if (pruned) {
    invalidateReadCache();
    scheduleStoriesPersist(false);
  }
  const hiddenIds = hiddenStoryChefIdsProvider ? hiddenStoryChefIdsProvider() : new Set<string>();
  const deletedIds = getDeletedStoryChefsSet();
  return sortStoriesForDisplay(storiesDb)
    .filter((s) => !deletedIds.has(s.chefId) && (!hiddenIds.has(s.chefId) || s.chefId === viewerChefId))
    .map((s) => toClientStory(s, nowMs, viewerChefId));
}

export function queryAllStoriesForAdmin(opts?: { q?: string }): {
  stories: ChefStory[];
  total: number;
} {
  const nowMs = Date.now();
  const pruned = pruneExpiredStoriesNow(nowMs);
  if (pruned) {
    invalidateReadCache();
    scheduleStoriesPersist(false);
  }
  const q = (opts?.q || '').trim().toLowerCase();
  const deletedIds = getDeletedStoryChefsSet();
  const sorted = sortStoriesForDisplay(storiesDb).filter((s) => !deletedIds.has(s.chefId));
  const filtered = q
    ? sorted.filter(
        (s) =>
          s.chefName.toLowerCase().includes(q) ||
          s.title.toLowerCase().includes(q) ||
          s.chefWorkplace.toLowerCase().includes(q)
      )
    : sorted;
  return {
    stories: filtered.map((s) => toClientStory(s, nowMs)),
    total: filtered.length,
  };
}

export function addChefStoryInDb(params: {
  id?: string;
  chef: Chef;
  title: string;
  mediaImage?: string;
  mediaVideo?: string;
  createdAtMs?: number;
}): ChefStory {
  const nowMs = Date.now();
  pruneExpiredStoriesNow(nowMs);

  const safeId =
    params.id && /^[a-zA-Z0-9_-]{4,120}$/.test(params.id.trim())
      ? params.id.trim()
      : `st-${nowMs}`;

  const createdAtMs =
    typeof params.createdAtMs === 'number' &&
    Number.isFinite(params.createdAtMs) &&
    params.createdAtMs > nowMs - STORY_TTL_MS &&
    params.createdAtMs <= nowMs + 60_000
      ? Math.round(params.createdAtMs)
      : nowMs;
  const expiresAtMs = createdAtMs + STORY_TTL_MS;

  const rawMediaImg = typeof params.mediaImage === 'string' ? params.mediaImage.trim() : '';
  const persistedMediaImg = rawMediaImg
    ? persistOversizedBase64ImageToDisk(`story-${safeId}`, rawMediaImg) || rawMediaImg
    : '';
  const cleanVideo =
    typeof params.mediaVideo === 'string' && params.mediaVideo.trim()
      ? params.mediaVideo.trim()
      : undefined;

  const newStory: StoredChefStory = {
    id: safeId,
    chefId: params.chef.id,
    authorUid: params.chef.firebaseUid,
    chefName: params.chef.name,
    chefAvatar: params.chef.avatar || '',
    chefWorkplace: `${params.chef.title || 'Chef'}${
      params.chef.currentWorkplace ? ` · ${params.chef.currentWorkplace}` : ''
    }`,
    title: params.title.trim().slice(0, 140),
    mediaImage: persistedMediaImg,
    mediaVideo: cleanVideo,
    timeAgo: formatRelativeStoryTime(createdAtMs, nowMs),
    createdAtMs,
    expiresAtMs,
    likes: 0,
    likedByIds: [],
    views: 1,
    boostScore: 0,
    isBoosted: false,
    comments: [],
  };

  storiesDb = [newStory, ...storiesDb.filter((s) => s.id !== newStory.id)].slice(0, 400);
  invalidateReadCache();
  scheduleStoriesPersist(true);
  return toClientStory(newStory, nowMs, params.chef.id);
}

export function mutateChefStoryInDb(
  storyId: string,
  viewerChef: Chef,
  action: { type: 'like' } | { type: 'view' } | { type: 'comment'; text: string }
):
  | { ok: true; story: ChefStory; likedNow?: boolean }
  | { ok: false; status: number; error: string } {
  const nowMs = Date.now();
  pruneExpiredStoriesNow(nowMs);
  const cleanId = storyId.trim();
  const target = storiesDb.find((s) => s.id === cleanId);
  if (!target) {
    return { ok: false, status: 404, error: 'Story not found or already expired.' };
  }

  let likedNow: boolean | undefined;

  if (action.type === 'like') {
    const alreadyLiked = target.likedByIds.includes(viewerChef.id);
    if (alreadyLiked) {
      target.likedByIds = target.likedByIds.filter((id) => id !== viewerChef.id);
      target.likes = Math.max(0, target.likes - 1);
      likedNow = false;
    } else {
      target.likedByIds = [viewerChef.id, ...target.likedByIds].slice(0, 500);
      target.likes = Math.min(5_000_000, target.likes + 1);
      likedNow = true;
    }
  } else if (action.type === 'view') {
    target.views = Math.min(50_000_000, (target.views || 1) + 1);
  } else if (action.type === 'comment') {
    const cleanText = action.text.trim().slice(0, 400);
    if (!cleanText) {
      return { ok: false, status: 400, error: 'Comment text is required.' };
    }
    const newComment: ChefStoryComment = {
      id: `sc-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
      author: (viewerChef.name || 'Chef').trim().slice(0, 80),
      text: cleanText,
      time: 'Just now',
    };
    target.comments = [...target.comments, newComment].slice(-100);
  }

  invalidateReadCache();
  scheduleStoriesPersist(action.type !== 'view');
  return {
    ok: true,
    story: toClientStory(target, nowMs, viewerChef.id),
    likedNow,
  };
}

export function adminBoostChefStoryInDb(
  storyId: string,
  input: {
    addLikes?: number;
    setLikes?: number;
    addViews?: number;
    setViews?: number;
    boostScore?: number;
    addBoostScore?: number;
    isBoosted?: boolean;
    addComment?: { author: string; text: string };
  }
): ChefStory | null {
  const nowMs = Date.now();
  pruneExpiredStoriesNow(nowMs);
  const cleanId = storyId.trim();
  const target = storiesDb.find((s) => s.id === cleanId);
  if (!target) return null;

  if (typeof input.setLikes === 'number' && Number.isFinite(input.setLikes)) {
    target.likes = clampInt(input.setLikes, 0, 5_000_000);
  } else if (typeof input.addLikes === 'number' && Number.isFinite(input.addLikes)) {
    target.likes = clampInt(target.likes + input.addLikes, 0, 5_000_000);
  }

  if (typeof input.setViews === 'number' && Number.isFinite(input.setViews)) {
    target.views = clampInt(input.setViews, 1, 50_000_000);
  } else if (typeof input.addViews === 'number' && Number.isFinite(input.addViews)) {
    target.views = clampInt((target.views || 1) + input.addViews, 1, 50_000_000);
  }

  if (typeof input.boostScore === 'number' && Number.isFinite(input.boostScore)) {
    target.boostScore = clampInt(input.boostScore, 0, 100_000);
  } else if (typeof input.addBoostScore === 'number' && Number.isFinite(input.addBoostScore)) {
    target.boostScore = clampInt((target.boostScore || 0) + input.addBoostScore, 0, 100_000);
  }

  if (typeof input.isBoosted === 'boolean') {
    target.isBoosted = input.isBoosted;
    if (input.isBoosted && target.boostScore === 0) {
      target.boostScore = 100;
    }
  } else if (target.boostScore > 0) {
    target.isBoosted = true;
  }

  if (input.addComment && typeof input.addComment.text === 'string' && input.addComment.text.trim()) {
    const cleanAuthor =
      typeof input.addComment.author === 'string' && input.addComment.author.trim()
        ? input.addComment.author.trim().slice(0, 80)
        : 'Dr Supritam Basu';
    const cleanText = input.addComment.text.trim().slice(0, 400);
    target.comments = [
      ...target.comments,
      {
        id: `sc-adm-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
        author: cleanAuthor,
        text: cleanText,
        time: 'Just now',
      },
    ].slice(-100);
  }

  invalidateReadCache();
  scheduleStoriesPersist(true);
  return toClientStory(target, nowMs);
}

export function adminBulkBoostChefStoriesInDb(input: {
  q?: string;
  addLikes?: number;
  addViews?: number;
  addBoostScore?: number;
  isBoosted?: boolean;
}): { updatedCount: number; stories: ChefStory[] } {
  const nowMs = Date.now();
  pruneExpiredStoriesNow(nowMs);
  const q = (input.q || '').trim().toLowerCase();
  const addLikes =
    typeof input.addLikes === 'number' && Number.isFinite(input.addLikes)
      ? clampInt(input.addLikes, 0, 500_000)
      : 0;
  const addViews =
    typeof input.addViews === 'number' && Number.isFinite(input.addViews)
      ? clampInt(input.addViews, 0, 5_000_000)
      : 0;
  const addBoostScore =
    typeof input.addBoostScore === 'number' && Number.isFinite(input.addBoostScore)
      ? clampInt(input.addBoostScore, 0, 50_000)
      : 0;

  let updatedCount = 0;
  for (const story of storiesDb) {
    if (
      q &&
      !story.chefName.toLowerCase().includes(q) &&
      !story.title.toLowerCase().includes(q) &&
      !story.chefWorkplace.toLowerCase().includes(q)
    ) {
      continue;
    }
    if (addLikes > 0) story.likes = clampInt(story.likes + addLikes, 0, 5_000_000);
    if (addViews > 0) story.views = clampInt((story.views || 1) + addViews, 1, 50_000_000);
    if (addBoostScore > 0) story.boostScore = clampInt((story.boostScore || 0) + addBoostScore, 0, 100_000);
    if (typeof input.isBoosted === 'boolean') {
      story.isBoosted = input.isBoosted;
    } else if (story.boostScore > 0) {
      story.isBoosted = true;
    }
    updatedCount += 1;
  }

  if (updatedCount > 0) {
    invalidateReadCache();
    scheduleStoriesPersist(true);
  }

  return {
    updatedCount,
    stories: sortStoriesForDisplay(storiesDb).map((s) => toClientStory(s, nowMs)),
  };
}

export function deleteChefStoryInDb(
  storyId: string,
  requesterChefId: string,
  isAdmin = false
): { ok: true } | { ok: false; status: number; error: string } {
  const cleanId = storyId.trim();
  const target = storiesDb.find((s) => s.id === cleanId);
  if (!target) {
    return { ok: false, status: 404, error: 'Story not found or already expired.' };
  }
  if (!isAdmin && target.chefId !== requesterChefId) {
    return { ok: false, status: 403, error: 'You can only delete your own 24-hour stories.' };
  }
  storiesDb = storiesDb.filter((s) => s.id !== cleanId);
  invalidateReadCache();
  scheduleStoriesPersist(true);
  return { ok: true };
}

export function deleteStoriesByChefIdsInDb(chefIds: string[]): number {
  const targetSet = new Set(chefIds.map((id) => id.trim()).filter(Boolean));
  if (targetSet.size === 0) return 0;
  const before = storiesDb.length;
  storiesDb = storiesDb.filter((s) => !targetSet.has(s.chefId));
  const removedCount = before - storiesDb.length;
  invalidateReadCache();
  if (removedCount > 0) {
    scheduleStoriesPersist(true);
  }
  return removedCount;
}

export function mergeCloudStoriesIntoDb(
  incoming: ChefStory[],
  viewerChefId?: string
): ChefStory[] {
  const nowMs = Date.now();
  pruneExpiredStoriesNow(nowMs);
  const deletedIds = getDeletedStoryChefsSet();
  let changed = false;
  for (const item of incoming.slice(0, 200)) {
    if (!isActiveStory(item, nowMs) || deletedIds.has(item.chefId)) continue;
    const idx = storiesDb.findIndex((s) => s.id === item.id);
    if (idx === -1) {
      const nextImg = persistOversizedBase64ImageToDisk(`story-${item.id}`, item.mediaImage);
      storiesDb.push(normalizeStoredStory(item, nowMs, nextImg || item.mediaImage || ''));
      changed = true;
    } else {
      const existing = storiesDb[idx];
      const incomingLikes =
        typeof item.likes === 'number' && Number.isFinite(item.likes)
          ? clampInt(item.likes, 0, 5_000_000)
          : 0;
      const incomingViews =
        typeof item.views === 'number' && Number.isFinite(item.views)
          ? clampInt(item.views, 1, 50_000_000)
          : 1;
      const incomingBoost =
        typeof item.boostScore === 'number' && Number.isFinite(item.boostScore)
          ? clampInt(item.boostScore, 0, 100_000)
          : 0;
      const incomingComments = sanitizeStoryComments(item.comments);
      const mergedComments = mergeStoryComments(existing.comments, incomingComments);

      if (
        incomingLikes > existing.likes ||
        incomingViews > existing.views ||
        incomingBoost > existing.boostScore ||
        (item.isBoosted && !existing.isBoosted) ||
        mergedComments.length > existing.comments.length
      ) {
        existing.likes = Math.max(existing.likes, incomingLikes);
        existing.views = Math.max(existing.views, incomingViews);
        existing.boostScore = Math.max(existing.boostScore, incomingBoost);
        existing.isBoosted = Boolean(existing.isBoosted || item.isBoosted);
        existing.comments = mergedComments;
        changed = true;
      }
    }
  }
  if (changed) {
    storiesDb = sortStoriesForDisplay(storiesDb).slice(0, 400);
    invalidateReadCache();
    scheduleStoriesPersist(false);
  }
  return getActiveChefStories(nowMs, viewerChefId);
}

export function syncExternalStoriesIntoDb(
  incoming: Array<{
    id: string;
    chef: Chef;
    title: string;
    mediaImage?: string;
    mediaVideo?: string;
    createdAtMs: number;
    likes?: number;
    views?: number;
  }>
): number {
  const nowMs = Date.now();
  pruneExpiredStoriesNow(nowMs);
  if (!Array.isArray(incoming) || incoming.length === 0) return 0;

  let changed = false;
  const byId = new Map<string, StoredChefStory>();
  for (const existing of storiesDb) {
    byId.set(existing.id, existing);
  }

  const newestFirst = incoming
    .slice()
    .sort((a, b) => Number(b?.createdAtMs || 0) - Number(a?.createdAtMs || 0))
    .slice(0, 160);

  const deletedIds = getDeletedStoryChefsSet();
  for (const item of newestFirst) {
    if (!item?.id || !item?.chef?.id || deletedIds.has(item.chef.id) || !item?.title?.trim()) continue;
    const createdAtMs = Number(item.createdAtMs);
    if (
      !Number.isFinite(createdAtMs) ||
      createdAtMs <= nowMs - STORY_TTL_MS ||
      createdAtMs > nowMs + 60_000
    ) {
      continue;
    }
    if (!item.mediaImage && !item.mediaVideo) continue;

    const cleanId = item.id.startsWith('sync-st-') ? item.id : `sync-st-${item.id}`;
    const existing = byId.get(cleanId);
    const expiresAtMs = createdAtMs + STORY_TTL_MS;

    if (!existing) {
      byId.set(cleanId, {
        id: cleanId,
        chefId: item.chef.id,
        chefName: item.chef.name,
        chefAvatar: item.chef.avatar || '',
        chefWorkplace: `${item.chef.title || 'Chef'}${
          item.chef.currentWorkplace ? ` · ${item.chef.currentWorkplace}` : ''
        }`,
        title: item.title.trim().slice(0, 140),
        mediaImage: item.mediaImage || '',
        mediaVideo: item.mediaVideo || undefined,
        timeAgo: formatRelativeStoryTime(createdAtMs, nowMs),
        createdAtMs,
        expiresAtMs,
        likes: clampInt(item.likes || 4, 0, 5_000_000),
        likedByIds: [],
        views: clampInt(item.views || 40, 1, 50_000_000),
        boostScore: 0,
        isBoosted: false,
        comments: [],
      });
      changed = true;
    } else if (
      existing.chefAvatar !== (item.chef.avatar || '') ||
      existing.mediaImage !== (item.mediaImage || '') ||
      existing.mediaVideo !== (item.mediaVideo || undefined)
    ) {
      existing.chefAvatar = item.chef.avatar || existing.chefAvatar;
      existing.mediaImage = item.mediaImage || existing.mediaImage;
      existing.mediaVideo = item.mediaVideo || existing.mediaVideo;
      changed = true;
    }
  }

  if (changed) {
    // Keep all user-uploaded stories first, plus newest synced 24h stories up to cap
    const all = Array.from(byId.values());
    const userStories = sortStoriesForDisplay(all.filter((s) => !s.id.startsWith('sync-st-')));
    const syncedStories = sortStoriesForDisplay(all.filter((s) => s.id.startsWith('sync-st-')));
    const remainingSlots = Math.max(0, 400 - userStories.length);
    storiesDb = [...userStories, ...syncedStories.slice(0, remainingSlots)];
    invalidateReadCache();
    scheduleStoriesPersist(false);
  }
  return storiesDb.filter((s) => s.id.startsWith('sync-st-')).length;
}

