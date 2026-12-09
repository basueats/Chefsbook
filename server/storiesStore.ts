import fs from 'fs';
import type { Chef, ChefStory } from '../src/types.ts';
import { invalidateReadCache, persistOversizedBase64ImageToDisk } from './scaleEngine.ts';
import {
  IS_SERVERLESS,
  resolveDataFilePath,
  safeWriteJsonAtomicAsync,
  safeWriteJsonAtomicSync,
} from './storagePaths.ts';

export const STORY_TTL_MS = 24 * 60 * 60 * 1000; // Strictly 24 hours
const STORIES_FILE = resolveDataFilePath('chef-stories.json');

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
  const createdMs = typeof story.createdAtMs === 'number' && Number.isFinite(story.createdAtMs)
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

function loadStories(): ChefStory[] {
  if (!fs.existsSync(STORIES_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(STORIES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const nowMs = Date.now();
    let changed = false;
    const active: ChefStory[] = [];
    for (const item of parsed as Partial<ChefStory>[]) {
      if (!isActiveStory(item, nowMs)) {
        changed = true;
        continue;
      }
      const nextImg = persistOversizedBase64ImageToDisk(`story-${item.id}`, item.mediaImage);
      if (nextImg !== item.mediaImage) changed = true;
      const createdAtMs =
        typeof item.createdAtMs === 'number' && item.createdAtMs > 0
          ? item.createdAtMs
          : item.expiresAtMs! - STORY_TTL_MS;
      active.push({
        ...item,
        mediaImage: nextImg || item.mediaImage || '',
        createdAtMs,
        expiresAtMs: item.expiresAtMs || createdAtMs + STORY_TTL_MS,
        timeAgo: formatRelativeStoryTime(createdAtMs, nowMs),
      });
    }
    if (changed) {
      safeWriteJsonAtomicSync(STORIES_FILE, active);
    }
    return active;
  } catch {
    return [];
  }
}

let storiesDb: ChefStory[] = loadStories();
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

export function getActiveChefStories(nowMs = Date.now()): ChefStory[] {
  const pruned = pruneExpiredStoriesNow(nowMs);
  if (pruned) {
    invalidateReadCache();
    scheduleStoriesPersist(false);
  }
  return storiesDb
    .slice()
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
    .map((s) => {
      const createdAtMs = s.createdAtMs || (s.expiresAtMs ? s.expiresAtMs - STORY_TTL_MS : nowMs);
      return {
        ...s,
        createdAtMs,
        expiresAtMs: s.expiresAtMs || createdAtMs + STORY_TTL_MS,
        timeAgo: formatRelativeStoryTime(createdAtMs, nowMs),
      };
    });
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

  const newStory: ChefStory = {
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
  };

  storiesDb = [newStory, ...storiesDb.filter((s) => s.id !== newStory.id)].slice(0, 400);
  invalidateReadCache();
  scheduleStoriesPersist(true);
  return newStory;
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

export function mergeCloudStoriesIntoDb(incoming: ChefStory[]): ChefStory[] {
  const nowMs = Date.now();
  pruneExpiredStoriesNow(nowMs);
  let changed = false;
  for (const item of incoming.slice(0, 200)) {
    if (!isActiveStory(item, nowMs)) continue;
    const idx = storiesDb.findIndex((s) => s.id === item.id);
    if (idx === -1) {
      const createdAtMs =
        typeof item.createdAtMs === 'number' && item.createdAtMs > 0
          ? item.createdAtMs
          : item.expiresAtMs! - STORY_TTL_MS;
      const nextImg = persistOversizedBase64ImageToDisk(`story-${item.id}`, item.mediaImage);
      storiesDb.push({
        ...item,
        mediaImage: nextImg || item.mediaImage || '',
        createdAtMs,
        expiresAtMs: item.expiresAtMs || createdAtMs + STORY_TTL_MS,
        timeAgo: formatRelativeStoryTime(createdAtMs, nowMs),
      });
      changed = true;
    }
  }
  if (changed) {
    storiesDb.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    storiesDb = storiesDb.slice(0, 400);
    invalidateReadCache();
    scheduleStoriesPersist(false);
  }
  return getActiveChefStories(nowMs);
}
