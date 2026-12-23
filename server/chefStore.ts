import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import nodemailer from 'nodemailer';
import type { Chef, ChefAccountStatus } from '../src/types.ts';
import {
  REAL_AVATAR_POOL,
  REAL_CHEF_PHOTOS,
  REAL_KITCHEN_MEDIA_POOL,
} from '../src/data/realPhotos.ts';
import { upgradeImageUrlToHd } from '../src/utils/hdImageUrl.ts';
import {
  computeShardId,
  invalidateReadCache,
} from './scaleEngine.ts';
import {
  getDataDir,
  getSharedServerSecret,
  IS_SERVERLESS,
  resolveDataFilePath,
  safeWriteJsonAtomicAsync,
  safeWriteJsonAtomicSync,
} from './storagePaths.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DB_FILE = resolveDataFilePath('chefs-db.json');
const FOLLOWS_FILE = resolveDataFilePath('chef-follows.json');
const DELETED_CHEFS_FILE = resolveDataFilePath('deleted-chefs.json');

const FIREBASE_CONFIG_FILE = path.resolve(__dirname, '..', 'firebase-applet-config.json');
let FIREBASE_PROJECT_ID = '';
let FIREBASE_API_KEY = '';
let FIREBASE_DATABASE_ID = '(default)';
try {
  if (fs.existsSync(FIREBASE_CONFIG_FILE)) {
    const parsedCfg = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_FILE, 'utf8')) as {
      projectId?: string;
      apiKey?: string;
      firestoreDatabaseId?: string;
    };
    FIREBASE_PROJECT_ID = typeof parsedCfg.projectId === 'string' ? parsedCfg.projectId.trim() : '';
    FIREBASE_API_KEY = typeof parsedCfg.apiKey === 'string' ? parsedCfg.apiKey.trim() : '';
    if (typeof parsedCfg.firestoreDatabaseId === 'string' && parsedCfg.firestoreDatabaseId.trim()) {
      FIREBASE_DATABASE_ID = parsedCfg.firestoreDatabaseId.trim();
    }
  }
} catch {
  FIREBASE_PROJECT_ID = '';
  FIREBASE_API_KEY = '';
  FIREBASE_DATABASE_ID = '(default)';
}
if (!FIREBASE_API_KEY && process.env.FIREBASE_WEB_API_KEY) {
  FIREBASE_API_KEY = process.env.FIREBASE_WEB_API_KEY.trim();
}

const SESSION_SECRET = getSharedServerSecret(FIREBASE_PROJECT_ID);
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 15 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const REMEMBER_SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;
export const PRESENCE_TTL_MS = 45 * 1000;
const DEFAULT_CHEF_AVATAR = REAL_CHEF_PHOTOS.chefJulian;

interface LivePresenceEntry {
  chefId: string;
  firebaseUid?: string;
  online: boolean;
  lastActiveAtMs: number;
}

const presenceMap = new Map<string, LivePresenceEntry>();

function pruneExpiredPresence(nowMs = Date.now()) {
  for (const [key, entry] of presenceMap.entries()) {
    if (!entry.online || nowMs - entry.lastActiveAtMs > PRESENCE_TTL_MS) {
      presenceMap.delete(key);
    }
  }
}

export function markChefPresenceOnline(
  chef: Pick<Chef, 'id' | 'firebaseUid'>,
  online: boolean
): { onlineChefIds: string[]; presenceByChefId: Record<string, { chefId: string; online: boolean; lastActiveAtMs: number }>; serverNowMs: number } {
  const nowMs = Date.now();
  const cleanId = chef.id.trim();
  if (cleanId) {
    if (online) {
      presenceMap.set(cleanId, {
        chefId: cleanId,
        firebaseUid: chef.firebaseUid,
        online: true,
        lastActiveAtMs: nowMs,
      });
    } else {
      presenceMap.delete(cleanId);
    }
  }
  return getChefPresenceSnapshot(nowMs);
}

export function getLivePresenceForChef(
  chefId: string,
  nowMs = Date.now()
): { isOnline: boolean; lastActiveAtMs?: number } {
  const entry = presenceMap.get(chefId);
  if (!entry || !entry.online) return { isOnline: false };
  if (nowMs - entry.lastActiveAtMs > PRESENCE_TTL_MS) {
    presenceMap.delete(chefId);
    return { isOnline: false };
  }
  return { isOnline: true, lastActiveAtMs: entry.lastActiveAtMs };
}

export function getChefPresenceSnapshot(nowMs = Date.now()): {
  onlineChefIds: string[];
  presenceByChefId: Record<string, { chefId: string; online: boolean; lastActiveAtMs: number }>;
  serverNowMs: number;
} {
  pruneExpiredPresence(nowMs);
  const onlineChefIds: string[] = [];
  const presenceByChefId: Record<string, { chefId: string; online: boolean; lastActiveAtMs: number }> = {};
  for (const entry of presenceMap.values()) {
    if (entry.online && nowMs - entry.lastActiveAtMs <= PRESENCE_TTL_MS) {
      onlineChefIds.push(entry.chefId);
      presenceByChefId[entry.chefId] = {
        chefId: entry.chefId,
        online: true,
        lastActiveAtMs: entry.lastActiveAtMs,
      };
    }
  }
  return { onlineChefIds, presenceByChefId, serverNowMs: nowMs };
}

interface PersistedFollowStore {
  followingByChef: Record<string, string[]>;
  followerBoostByChef: Record<string, number>;
}

function loadFollowStore(): PersistedFollowStore {
  if (!fs.existsSync(FOLLOWS_FILE)) {
    return { followingByChef: {}, followerBoostByChef: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(FOLLOWS_FILE, 'utf8')) as Partial<PersistedFollowStore>;
    return {
      followingByChef:
        parsed.followingByChef && typeof parsed.followingByChef === 'object'
          ? parsed.followingByChef
          : {},
      followerBoostByChef:
        parsed.followerBoostByChef && typeof parsed.followerBoostByChef === 'object'
          ? parsed.followerBoostByChef
          : {},
    };
  } catch {
    return { followingByChef: {}, followerBoostByChef: {} };
  }
}

const followStore: PersistedFollowStore = loadFollowStore();
let followFlushTimer: NodeJS.Timeout | null = null;
let followFlushQueued = false;

function persistFollowStore(immediate = false) {
  if (immediate || IS_SERVERLESS) {
    followFlushQueued = false;
    if (followFlushTimer) {
      clearTimeout(followFlushTimer);
      followFlushTimer = null;
    }
    safeWriteJsonAtomicSync(FOLLOWS_FILE, followStore);
    return;
  }
  followFlushQueued = true;
  if (followFlushTimer) return;
  followFlushTimer = setTimeout(() => {
    followFlushTimer = null;
    if (!followFlushQueued) return;
    followFlushQueued = false;
    safeWriteJsonAtomicAsync(FOLLOWS_FILE, followStore).catch((err) => {
      console.error('[ChefStore] Follow store flush failed:', err);
    });
  }, 150);
}

function cleanupFollowStoreForDeletedChefs(deletedIds: Set<string>) {
  if (deletedIds.size === 0) return;
  let changed = false;
  for (const id of deletedIds) {
    if (Object.prototype.hasOwnProperty.call(followStore.followingByChef, id)) {
      delete followStore.followingByChef[id];
      changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(followStore.followerBoostByChef, id)) {
      delete followStore.followerBoostByChef[id];
      changed = true;
    }
  }
  for (const [followerId, list] of Object.entries(followStore.followingByChef)) {
    if (!Array.isArray(list)) continue;
    const filtered = list.filter((targetId) => !deletedIds.has(targetId));
    if (filtered.length !== list.length) {
      followStore.followingByChef[followerId] = filtered;
      changed = true;
    }
  }
  if (changed) {
    persistFollowStore(true);
  }
}

function isMissingLocalChefAvatar(raw?: string | null): boolean {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s.startsWith('/api/chefs/avatar/')) return false;
  const filename = s.slice('/api/chefs/avatar/'.length);
  return !resolveChefAvatarFile(filename);
}

export function isCustomUploadedAvatar(raw?: string | null): boolean {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return false;
  if (s.startsWith('data:image/') || s.startsWith('/api/feed/media/')) {
    return true;
  }
  if (s.startsWith('/api/chefs/avatar/')) {
    return !isMissingLocalChefAvatar(s);
  }
  if (/lh3\.googleusercontent\.com|googleusercontent\.com\/a\/|wikimedia\.org|REAL_CHEF_PHOTOS/i.test(s)) {
    return false;
  }
  return s.startsWith('https://');
}

function pickBestAvatar(
  candidates: Array<string | undefined | null>,
  fallback = ''
): {
  avatar: string;
  avatarLocked: boolean;
} {
  for (const c of candidates) {
    const clean = typeof c === 'string' ? c.trim() : '';
    if (clean && isCustomUploadedAvatar(clean)) {
      return { avatar: clean, avatarLocked: true };
    }
  }
  for (const c of candidates) {
    const clean = typeof c === 'string' ? c.trim() : '';
    if (clean && !isMissingLocalChefAvatar(clean) && !/wikimedia\.org/i.test(clean)) {
      return { avatar: clean, avatarLocked: false };
    }
  }
  for (const c of candidates) {
    const clean = typeof c === 'string' ? c.trim() : '';
    if (clean && !isMissingLocalChefAvatar(clean)) {
      return { avatar: clean, avatarLocked: false };
    }
  }
  return { avatar: fallback, avatarLocked: false };
}

function getBoostAliases(chefId: string, firebaseUid?: string): string[] {
  const cleanId = chefId.trim();
  const seen = new Set<string>();
  const aliases: string[] = [];
  const add = (id?: string | null) => {
    const clean = typeof id === 'string' ? id.trim() : '';
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      aliases.push(clean);
    }
  };
  add(cleanId);
  const byId = cleanId ? chefsById.get(cleanId) : undefined;
  const uid = (firebaseUid || byId?.firebaseUid || '').trim();
  if (uid) {
    add(`chef-g-${uid.slice(0, 24)}`);
  }
  if (cleanId.startsWith('chef-g-')) {
    const matched = chefsDb.find(
      (c) =>
        c.id === cleanId ||
        (typeof c.firebaseUid === 'string' &&
          c.firebaseUid.trim() &&
          `chef-g-${c.firebaseUid.trim().slice(0, 24)}` === cleanId)
    );
    if (matched) {
      add(matched.id);
      if (matched.firebaseUid) {
        add(`chef-g-${matched.firebaseUid.trim().slice(0, 24)}`);
      }
    }
  }
  return aliases;
}

export function getChefFollowerCount(chefId: string, fallbackStoredCount = 0): number {
  const aliases = getBoostAliases(chefId);
  const aliasSet = new Set(aliases);
  let directCount = 0;
  for (const list of Object.values(followStore.followingByChef)) {
    if (Array.isArray(list) && list.some((id) => aliasSet.has(id))) {
      directCount += 1;
    }
  }
  let maxBoost: number | null = null;
  for (const alias of aliases) {
    const boostEntry = followStore.followerBoostByChef[alias];
    if (boostEntry !== undefined) {
      const numeric = Math.max(0, Number(boostEntry) || 0);
      maxBoost = maxBoost === null ? numeric : Math.max(maxBoost, numeric);
    }
  }
  if (maxBoost !== null) {
    return maxBoost + directCount;
  }
  let maxStored = Math.max(0, Math.round(Number(fallbackStoredCount) || 0));
  for (const alias of aliases) {
    const storedCount = chefsById.get(alias)?.followersCount;
    if (typeof storedCount === 'number' && Number.isFinite(storedCount) && storedCount > maxStored) {
      maxStored = Math.round(storedCount);
    }
  }
  if (maxStored > directCount) {
    return maxStored;
  }
  return directCount;
}

export function getChefFollowingCount(chefId: string): number {
  const list = followStore.followingByChef[chefId];
  return Array.isArray(list) ? list.length : 0;
}

export function getFollowingIdsForChef(viewerChefId: string): string[] {
  const list = followStore.followingByChef[viewerChefId];
  return Array.isArray(list) ? [...list] : [];
}

export function getFollowCountsForChefId(chefId: string): {
  followersCount: number;
  followingCount: number;
} {
  return {
    followersCount: getChefFollowerCount(chefId),
    followingCount: getChefFollowingCount(chefId),
  };
}

export function getFollowSummaryForChef(viewerChefId: string): {
  followingIds: string[];
  countsByChefId: Record<string, { followersCount: number; followingCount: number }>;
} {
  const followingIds = getFollowingIdsForChef(viewerChefId);
  const directFollowCounts: Record<string, number> = {};
  for (const list of Object.values(followStore.followingByChef)) {
    if (!Array.isArray(list)) continue;
    for (const targetId of list) {
      directFollowCounts[targetId] = (directFollowCounts[targetId] || 0) + 1;
    }
  }
  const countsByChefId: Record<string, { followersCount: number; followingCount: number }> = {};
  for (const c of chefsDb) {
    const aliases = getBoostAliases(c.id, c.firebaseUid);
    const direct = aliases.reduce((acc, alias) => acc + (directFollowCounts[alias] || 0), 0);
    let maxBoost: number | null = null;
    for (const alias of aliases) {
      const boostEntry = followStore.followerBoostByChef[alias];
      if (boostEntry !== undefined) {
        const numeric = Math.max(0, Number(boostEntry) || 0);
        maxBoost = maxBoost === null ? numeric : Math.max(maxBoost, numeric);
      }
    }
    const storedCount =
      typeof c.followersCount === 'number' && Number.isFinite(c.followersCount)
        ? Math.max(0, Math.round(c.followersCount))
        : 0;
    const followersCount =
      maxBoost !== null
        ? maxBoost + direct
        : Math.max(direct, storedCount);
    const followingCount = getChefFollowingCount(c.id);
    if (followersCount > 0 || followingCount > 0) {
      countsByChefId[c.id] = {
        followersCount,
        followingCount,
      };
    }
  }
  for (const targetId of Object.keys(directFollowCounts)) {
    if (!countsByChefId[targetId]) {
      const boost = Math.max(0, Number(followStore.followerBoostByChef[targetId]) || 0);
      countsByChefId[targetId] = {
        followersCount: boost + directFollowCounts[targetId],
        followingCount: getChefFollowingCount(targetId),
      };
    }
  }
  return { followingIds, countsByChefId };
}

export function toggleFollowChefInDb(
  followerChefId: string,
  targetChefId: string
):
  | {
      ok: true;
      following: boolean;
      followersCount: number;
      followingCount: number;
      followingIds: string[];
    }
  | { ok: false; status: number; error: string } {
  const cleanFollower = followerChefId.trim();
  const cleanTarget = targetChefId.trim();
  if (!cleanFollower || !cleanTarget) {
    return { ok: false, status: 400, error: 'Invalid chef profile identifier.' };
  }
  if (cleanFollower === cleanTarget) {
    return { ok: false, status: 400, error: 'You cannot follow your own profile.' };
  }

  const currentList = Array.isArray(followStore.followingByChef[cleanFollower])
    ? [...followStore.followingByChef[cleanFollower]]
    : [];
  const alreadyFollowing = currentList.includes(cleanTarget);
  const nextList = alreadyFollowing
    ? currentList.filter((id) => id !== cleanTarget)
    : [cleanTarget, ...currentList];

  followStore.followingByChef[cleanFollower] = nextList;
  invalidateReadCache();
  persistFollowStore(true);

  return {
    ok: true,
    following: !alreadyFollowing,
    followersCount: getChefFollowerCount(cleanTarget),
    followingCount: getChefFollowingCount(cleanTarget),
    followingIds: nextList,
  };
}

export function boostChefFollowersInDb(
  targetChefId: string,
  opts: { addFollowers?: number; setFollowers?: number }
): { chefId: string; followersCount: number; chef?: Chef; aliases: string[] } {
  const cleanTarget = targetChefId.trim();
  const existingChef =
    chefsById.get(cleanTarget) ||
    (cleanTarget.startsWith('chef-g-')
      ? chefsDb.find(
          (c) =>
            typeof c.firebaseUid === 'string' &&
            c.firebaseUid.trim() &&
            `chef-g-${c.firebaseUid.trim().slice(0, 24)}` === cleanTarget
        )
      : undefined);
  const aliases = getBoostAliases(cleanTarget, existingChef?.firebaseUid);
  if (existingChef && !aliases.includes(existingChef.id)) {
    aliases.unshift(existingChef.id);
  }
  const aliasSet = new Set(aliases);

  let realFollowers = 0;
  for (const list of Object.values(followStore.followingByChef)) {
    if (Array.isArray(list) && list.some((id) => aliasSet.has(id))) realFollowers += 1;
  }
  const storedChefFollowers =
    typeof existingChef?.followersCount === 'number' && Number.isFinite(existingChef.followersCount)
      ? Math.max(0, Math.round(existingChef.followersCount))
      : 0;
  let currentBoost = Math.max(0, storedChefFollowers - realFollowers);
  for (const alias of aliases) {
    if (followStore.followerBoostByChef[alias] !== undefined) {
      currentBoost = Math.max(currentBoost, Math.max(0, Number(followStore.followerBoostByChef[alias]) || 0));
    }
  }

  let nextBoost = currentBoost;
  if (typeof opts.setFollowers === 'number' && Number.isFinite(opts.setFollowers)) {
    nextBoost = Math.max(0, Math.min(50_000_000, Math.round(opts.setFollowers) - realFollowers));
  } else if (typeof opts.addFollowers === 'number' && Number.isFinite(opts.addFollowers)) {
    nextBoost = Math.max(0, Math.min(50_000_000, currentBoost + Math.round(opts.addFollowers)));
  }
  for (const alias of aliases) {
    followStore.followerBoostByChef[alias] = nextBoost;
  }
  const totalFollowers = realFollowers + nextBoost;
  persistFollowStore(true);

  let updatedChef: Chef | undefined;
  if (existingChef) {
    const nextChef: Chef = { ...existingChef, followersCount: totalFollowers };
    saveDb(chefsDb.map((c) => (c.id === existingChef.id ? nextChef : c)), { immediate: true });
    updatedChef = enrichChefWithFollows(nextChef);
  } else {
    invalidateReadCache();
  }
  return {
    chefId: existingChef?.id || cleanTarget,
    followersCount: totalFollowers,
    chef: updatedChef,
    aliases,
  };
}

export function applyFollowerBoostsMapFromCloud(
  boostMap: Record<string, number>,
  options?: { allowedChefId?: string; allowedAliases?: string[]; isAdmin?: boolean }
): number {
  if (!boostMap || typeof boostMap !== 'object') return 0;
  let updated = 0;
  let dbDirty = false;
  const nextDb = [...chefsDb];
  const allowedSet = new Set<string>();
  if (options?.allowedChefId) {
    for (const a of getBoostAliases(options.allowedChefId)) allowedSet.add(a);
  }
  for (const extra of options?.allowedAliases || []) {
    if (extra.trim()) allowedSet.add(extra.trim());
  }

  for (const [rawId, rawCount] of Object.entries(boostMap)) {
    const cleanId = rawId.trim();
    const count = Math.round(Number(rawCount) || 0);
    if (!cleanId || !Number.isFinite(count) || count <= 0) continue;
    if (!options?.isAdmin && allowedSet.size > 0 && !allowedSet.has(cleanId)) continue;
    if (isChefDeletedTombstone(cleanId)) continue;

    const matchedIdx = nextDb.findIndex(
      (c) =>
        c.id === cleanId ||
        (cleanId.startsWith('chef-g-') &&
          typeof c.firebaseUid === 'string' &&
          c.firebaseUid.trim() &&
          `chef-g-${c.firebaseUid.trim().slice(0, 24)}` === cleanId)
    );
    const matchedChef = matchedIdx !== -1 ? nextDb[matchedIdx] : undefined;
    const aliases = getBoostAliases(cleanId, matchedChef?.firebaseUid);
    if (matchedChef && !aliases.includes(matchedChef.id)) {
      aliases.unshift(matchedChef.id);
    }
    const aliasSet = new Set(aliases);

    let directFollowers = 0;
    for (const list of Object.values(followStore.followingByChef)) {
      if (Array.isArray(list) && list.some((id) => aliasSet.has(id))) directFollowers += 1;
    }
    const desiredBoost = Math.max(0, Math.min(50_000_000, count - directFollowers));
    for (const alias of aliases) {
      const currentBoost = Math.max(0, Number(followStore.followerBoostByChef[alias]) || 0);
      if (desiredBoost > currentBoost) {
        followStore.followerBoostByChef[alias] = desiredBoost;
        updated += 1;
      }
    }
    if (matchedIdx !== -1 && (nextDb[matchedIdx].followersCount ?? 0) < count) {
      nextDb[matchedIdx] = { ...nextDb[matchedIdx], followersCount: count };
      dbDirty = true;
    }
  }
  if (updated > 0) {
    persistFollowStore(true);
  }
  if (dbDirty) {
    saveDb(nextDb, { immediate: true });
  } else if (updated > 0) {
    invalidateReadCache();
  }
  return updated;
}

export function getFollowerIdsForChef(targetChefId: string): string[] {
  const cleanTarget = targetChefId.trim();
  if (!cleanTarget) return [];
  const followers: string[] = [];
  for (const [followerId, list] of Object.entries(followStore.followingByChef)) {
    if (Array.isArray(list) && list.includes(cleanTarget)) {
      followers.push(followerId);
    }
  }
  return followers;
}

export function getAllRegisteredChefIds(limit = 60): string[] {
  return chefsDb
    .filter((c) => !isHiddenOrBlockedChefRecord(c))
    .slice(0, Math.max(1, limit))
    .map((c) => c.id);
}

export function getRegisteredChefEmailsForIds(ids: string[]): string[] {
  const idSet = new Set(ids);
  const emails: string[] = [];
  for (const c of chefsDb) {
    if (idSet.has(c.id) && c.email) {
      emails.push(c.email.trim().toLowerCase());
    }
  }
  return Array.from(new Set(emails));
}

function hasAddedProfileDetails(chef: Partial<Chef> | null | undefined): boolean {
  if (!chef) return false;
  if (chef.profileDetailsAdded) return true;
  const workplace = (chef.currentWorkplace || '').trim();
  const hasRealWorkplace =
    workplace.length >= 2 && workplace.toLowerCase() !== 'independent kitchen';
  const bio = (chef.bio || '').trim();
  const hasCustomBio =
    bio.length >= 20 && !bio.toLowerCase().endsWith('on chefsbook.');
  const hasHeadline = Boolean(chef.headline && chef.headline.trim().length >= 4);
  const hasCerts = Array.isArray(chef.certifications) && chef.certifications.length > 0;
  const hasLearning = Array.isArray(chef.learning) && chef.learning.length > 0;
  const hasSkills = Array.isArray(chef.skills) && chef.skills.length > 0;
  const hasAwards = Array.isArray(chef.awards) && chef.awards.length > 0;
  const hasVideo = Boolean(chef.introVideoUrl);
  const hasCustomAvatar = isCustomUploadedAvatar(chef.avatar);
  return (
    hasRealWorkplace ||
    hasCustomBio ||
    hasHeadline ||
    hasCerts ||
    hasLearning ||
    hasSkills ||
    hasAwards ||
    hasVideo ||
    hasCustomAvatar
  );
}

function enrichChefWithFollows(chef: Chef): Chef {
  const livePresence = getLivePresenceForChef(chef.id);
  return {
    ...chef,
    avatarLocked: Boolean(chef.avatarLocked || isCustomUploadedAvatar(chef.avatar)),
    followersCount: getChefFollowerCount(chef.id, chef.followersCount || 0),
    followingCount: getChefFollowingCount(chef.id),
    loginCount: Math.max(1, Number(chef.loginCount) || 1),
    profileDetailsAdded: hasAddedProfileDetails(chef),
    isOnline: livePresence.isOnline,
    lastActiveAtMs: livePresence.lastActiveAtMs,
  };
}

const LEGACY_AVATAR_UPGRADES: Record<string, string> = {
  '/src/assets/images/chef_portrait_julian_1795764960922.jpg': REAL_CHEF_PHOTOS.chefJulian,
  '/src/assets/images/chef_portrait_nadia_1795764962718.jpg': REAL_CHEF_PHOTOS.chefNadia,
  '/src/assets/images/chef_portrait_marco_1795764962602.jpg': REAL_CHEF_PHOTOS.chefMarco,
  '/src/assets/images/chef_portrait_hana_1795764964337.jpg': REAL_CHEF_PHOTOS.chefHana,
  '/src/assets/images/human_portrait_chef_warm_1796373525501.jpg': REAL_CHEF_PHOTOS.chefJulian,
  '/src/assets/images/human_portrait_chef_proud_1796373529517.jpg': REAL_CHEF_PHOTOS.chefNadia,
  '/src/assets/images/human_chef_tasting_spoon_1796373524029.jpg': REAL_CHEF_PHOTOS.chefMarco,
  '/src/assets/images/human_pastry_hands_flour_1796373524459.jpg': REAL_CHEF_PHOTOS.chefHana,
};

const FAKE_SEED_CHEF_IDS = new Set([
  'chef-julian-moreau',
  'chef-nadia-alsabah',
  'chef-marco-bellini',
  'chef-hana-takahashi',
]);

// Zero fake chef accounts — only real registered chefs belong in Chefsbook.
const SEED_CHEFS: Chef[] = [];

export function isChefProfileComplete(chef: Partial<Chef> | null | undefined): boolean {
  if (!chef) return false;
  const name = typeof chef.name === 'string' ? chef.name.trim() : '';
  return name.length >= 1;
}

const BLOCKED_FAKE_EMAIL_DOMAINS = new Set<string>([
  'chefs-egypt.com',
  'alsabah-patisserie.ae',
  'moreau-bistro.fr',
  'bellini-milano.it',
  'takahashi-kaiseki.jp',
  'chefsbook.com',
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'invalid',
  'localhost',
  'mailinator.com',
  'yopmail.com',
  'guerrillamail.com',
  'tempmail.com',
  '10minutemail.com',
  'trashmail.com',
]);

function getEmailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return at > 0 ? email.slice(at + 1).trim().toLowerCase() : '';
}

export async function verifyDeliverableEmailDomain(
  email: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const domain = getEmailDomain(email);
  if (!domain || !domain.includes('.')) {
    return { ok: false, error: 'Please enter a valid email address with a real domain.' };
  }
  if (
    BLOCKED_FAKE_EMAIL_DOMAINS.has(domain) ||
    domain.endsWith('.invalid') ||
    domain.endsWith('.test') ||
    domain.endsWith('.example') ||
    domain.endsWith('.local') ||
    /tarek|tariq|mansour|mansoor/i.test(email)
  ) {
    return {
      ok: false,
      error: 'Demo, test, or placeholder email addresses are blocked. Please use your real personal or work email.',
    };
  }
  try {
    const mxRecords = await dns.promises.resolveMx(domain);
    if (!Array.isArray(mxRecords) || mxRecords.length === 0) {
      return {
        ok: false,
        error: `The email domain "${domain}" cannot receive emails. Please check for typos and enter a real email address.`,
      };
    }
  } catch (err: unknown) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'NXDOMAIN') {
      return {
        ok: false,
        error: `The email domain "${domain}" does not exist or cannot receive mail. Please enter a real email address.`,
      };
    }
    // Transient DNS timeout — allow normal SMTP delivery check to proceed
  }
  return { ok: true };
}

function sanitizeLoadedChefs(list: Chef[]): { cleaned: Chef[]; changed: boolean } {
  let changed = false;
  const blockedRegex = /tarek|tariq|mansour|mansoor|egypt|cairo/i;
  const cleaned: Chef[] = [];
  for (const chef of list) {
    const isGrondaSynced = typeof chef.id === 'string' && chef.id.startsWith('gronda-chef-');
    const emailDomain = getEmailDomain(chef.email || '');
    const idOrNameBlocked =
      (!isGrondaSynced &&
        (blockedRegex.test(chef.id || '') ||
          blockedRegex.test(chef.name || '') ||
          blockedRegex.test(chef.email || '') ||
          blockedRegex.test(chef.city || '') ||
          blockedRegex.test(chef.country || ''))) ||
      (emailDomain !== '' && BLOCKED_FAKE_EMAIL_DOMAINS.has(emailDomain));
    if (
      FAKE_SEED_CHEF_IDS.has(chef.id) ||
      chef.id.startsWith('chef-net-') ||
      (isGrondaSynced && (chef.name === 'Gronda Chef' || chef.name === 'Culinary Creator') && !chef.avatar) ||
      idOrNameBlocked
    ) {
      changed = true;
      continue;
    }
    const nextName = isGrondaSynced && chef.name === 'Gronda Chef' ? 'Culinary Creator' : chef.name;
    const nextWorkplace =
      isGrondaSynced && chef.currentWorkplace === 'Gronda Culinary Network'
        ? 'Global Culinary Network'
        : chef.currentWorkplace;
    const nextBio = isGrondaSynced && chef.bio
      ? chef.bio
          .replace(/\s+on Gronda\b/gi, '')
          .replace(/\bGronda Culinary Network\b/gi, 'Global Culinary Network')
          .replace(/\bGronda\b/gi, 'Chefsbook')
      : chef.bio;
    const nextAwards =
      isGrondaSynced && Array.isArray(chef.awards)
        ? chef.awards.map((a) => (a === 'Gronda Pro Culinary Creator' ? 'Pro Culinary Creator' : a))
        : chef.awards;
    const nextAvailability =
      isGrondaSynced && chef.availability === 'Active on Gronda Culinary Network'
        ? 'Active on Chefsbook Culinary Network'
        : chef.availability;
    const nextWebsiteUrl =
      isGrondaSynced && chef.websiteUrl && /gronda\.com/i.test(chef.websiteUrl)
        ? undefined
        : chef.websiteUrl;
    if (
      nextName !== chef.name ||
      nextWorkplace !== chef.currentWorkplace ||
      nextBio !== chef.bio ||
      nextAvailability !== chef.availability ||
      nextWebsiteUrl !== chef.websiteUrl
    ) {
      changed = true;
    }
    const nextCuisines = Array.isArray(chef.cuisines)
      ? chef.cuisines.map((c) => {
          if (!isGrondaSynced && /egypt/i.test(c)) {
            changed = true;
            return 'Levantine & Middle Eastern';
          }
          return c;
        })
      : [];
    let nextAvatar = chef.avatar;
    let nextAvatarLocked = Boolean(chef.avatarLocked);
    if (nextAvatar && isMissingLocalChefAvatar(nextAvatar)) {
      changed = true;
      nextAvatar = '';
      nextAvatarLocked = false;
    } else if (nextAvatar && LEGACY_AVATAR_UPGRADES[nextAvatar]) {
      changed = true;
      nextAvatar = LEGACY_AVATAR_UPGRADES[nextAvatar];
    } else if (!isGrondaSynced && nextAvatar && /tarek/i.test(nextAvatar)) {
      changed = true;
      nextAvatar = DEFAULT_CHEF_AVATAR;
    } else if (nextAvatar) {
      const upgraded = upgradeImageUrlToHd(nextAvatar);
      if (upgraded !== nextAvatar) {
        changed = true;
        nextAvatar = upgraded;
      }
    }
    const nextProfileCompleted = isChefProfileComplete({
      ...chef,
      name: nextName,
      currentWorkplace: nextWorkplace,
      cuisines: nextCuisines,
      avatar: nextAvatar,
    });
    if (chef.profileCompleted !== nextProfileCompleted) {
      changed = true;
    }
    cleaned.push({
      ...chef,
      name: nextName,
      currentWorkplace: nextWorkplace,
      bio: nextBio,
      awards: nextAwards,
      availability: nextAvailability,
      websiteUrl: nextWebsiteUrl,
      cuisines: nextCuisines,
      avatar: nextAvatar,
      avatarLocked: nextAvatarLocked && isCustomUploadedAvatar(nextAvatar),
      profileCompleted: nextProfileCompleted,
    });
  }
  return { cleaned, changed };
}

const AUTHORIZED_ADMIN_EMAILS = new Set(['supritamone@gmail.com']);

function isProtectedAdminEmail(email: unknown): boolean {
  return AUTHORIZED_ADMIN_EMAILS.has(normalizeEmail(email));
}

interface PersistedDeletedChefs {
  ids: string[];
  firebaseUids: string[];
  emails: string[];
  updatedAt: string;
}

const deletedChefIdSet = new Set<string>();
const deletedFirebaseUidSet = new Set<string>();
const deletedEmailSet = new Set<string>();

function loadDeletedChefsTombstones() {
  if (!fs.existsSync(DELETED_CHEFS_FILE)) return;
  try {
    const raw = fs.readFileSync(DELETED_CHEFS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedDeletedChefs>;
    if (Array.isArray(parsed.ids)) {
      for (const id of parsed.ids) {
        const clean = typeof id === 'string' ? id.trim() : '';
        if (clean) deletedChefIdSet.add(clean);
      }
    }
    if (Array.isArray(parsed.firebaseUids)) {
      for (const uid of parsed.firebaseUids) {
        const clean = typeof uid === 'string' ? uid.trim() : '';
        if (clean) deletedFirebaseUidSet.add(clean);
      }
    }
    if (Array.isArray(parsed.emails)) {
      for (const em of parsed.emails) {
        const clean = normalizeEmail(em);
        if (clean && !isProtectedAdminEmail(clean)) {
          deletedEmailSet.add(clean);
        }
      }
    }
  } catch {
    // Ignore corrupted tombstone file
  }
}
loadDeletedChefsTombstones();

function persistDeletedChefsTombstonesSync() {
  const payload: PersistedDeletedChefs = {
    ids: Array.from(deletedChefIdSet).slice(-10_000),
    firebaseUids: Array.from(deletedFirebaseUidSet).slice(-10_000),
    emails: Array.from(deletedEmailSet).slice(-10_000),
    updatedAt: new Date().toISOString(),
  };
  safeWriteJsonAtomicSync(DELETED_CHEFS_FILE, payload);
}

function recordDeletedChefTombstones(
  entries: Array<{ id?: string; firebaseUid?: string; email?: string }>
): boolean {
  let changed = false;
  for (const entry of entries) {
    const cleanEmail = normalizeEmail(entry.email);
    if (cleanEmail && isProtectedAdminEmail(cleanEmail)) {
      continue;
    }
    const cleanId = typeof entry.id === 'string' ? entry.id.trim() : '';
    const cleanUid = typeof entry.firebaseUid === 'string' ? entry.firebaseUid.trim() : '';
    if (cleanId && !deletedChefIdSet.has(cleanId)) {
      deletedChefIdSet.add(cleanId);
      changed = true;
    }
    if (cleanUid) {
      if (!deletedFirebaseUidSet.has(cleanUid)) {
        deletedFirebaseUidSet.add(cleanUid);
        changed = true;
      }
      const detId = `chef-g-${cleanUid.slice(0, 24)}`;
      if (!deletedChefIdSet.has(detId)) {
        deletedChefIdSet.add(detId);
        changed = true;
      }
    }
    if (cleanEmail && !deletedEmailSet.has(cleanEmail)) {
      deletedEmailSet.add(cleanEmail);
      changed = true;
    }
  }
  if (changed) {
    persistDeletedChefsTombstonesSync();
  }
  return changed;
}

function clearDeletedEmailTombstoneOnFreshRegistration(email: string, chefId?: string) {
  const cleanEmail = normalizeEmail(email);
  let changed = false;
  if (cleanEmail && deletedEmailSet.delete(cleanEmail)) {
    changed = true;
  }
  if (chefId && deletedChefIdSet.delete(chefId.trim())) {
    changed = true;
  }
  if (changed) {
    persistDeletedChefsTombstonesSync();
  }
}

export function isChefDeletedTombstone(
  chefId?: string | null,
  email?: string | null,
  firebaseUid?: string | null
): boolean {
  const cleanEmail = normalizeEmail(email);
  if (cleanEmail && isProtectedAdminEmail(cleanEmail)) {
    return false;
  }
  const cleanId = typeof chefId === 'string' ? chefId.trim() : '';
  if (cleanId && deletedChefIdSet.has(cleanId)) {
    return true;
  }
  const cleanUid = typeof firebaseUid === 'string' ? firebaseUid.trim() : '';
  if (cleanUid) {
    if (deletedFirebaseUidSet.has(cleanUid)) return true;
    if (deletedChefIdSet.has(`chef-g-${cleanUid.slice(0, 24)}`)) return true;
  }
  if (cleanId.startsWith('chef-g-') && cleanId.length > 7) {
    const idPrefix = cleanId.slice(7, 31);
    if (idPrefix) {
      for (const deletedUid of deletedFirebaseUidSet) {
        if (deletedUid.startsWith(idPrefix)) return true;
      }
    }
  }
  if (cleanEmail && deletedEmailSet.has(cleanEmail)) {
    return true;
  }
  return false;
}

export function getDeletedChefIds(): Set<string> {
  return new Set(deletedChefIdSet);
}

function ensureDbInitialized(): Chef[] {
  if (!fs.existsSync(DB_FILE)) {
    safeWriteJsonAtomicSync(DB_FILE, SEED_CHEFS);
    return [...SEED_CHEFS];
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const { cleaned, changed } = sanitizeLoadedChefs(parsed as Chef[]);
      const withoutDeleted = cleaned.filter(
        (c) => !isChefDeletedTombstone(c.id, c.email, c.firebaseUid)
      );
      if (changed || withoutDeleted.length !== cleaned.length) {
        safeWriteJsonAtomicSync(DB_FILE, withoutDeleted);
      }
      return withoutDeleted;
    }
  } catch {
    // Fallback to empty real-only DB if file was corrupted
  }
  safeWriteJsonAtomicSync(DB_FILE, SEED_CHEFS);
  return [...SEED_CHEFS];
}

let chefsDb: Chef[] = ensureDbInitialized();
const chefsById = new Map<string, Chef>();
const chefsByEmail = new Map<string, Chef>();

let publicAvatarPoolCache: string[] | null = null;

function rebuildChefIndexes() {
  chefsById.clear();
  chefsByEmail.clear();
  publicAvatarPoolCache = null;
  for (const chef of chefsDb) {
    chefsById.set(chef.id, chef);
    const cleanEmail = (chef.email || '').trim().toLowerCase();
    if (cleanEmail) {
      chefsByEmail.set(cleanEmail, chef);
    }
  }
}
rebuildChefIndexes();

// Async write-coalescing queue so high-concurrency logins/registrations never stall Node event loop
let dbFlushTimer: NodeJS.Timeout | null = null;
let dbFlushQueued = false;

async function flushDbNow() {
  await safeWriteJsonAtomicAsync(DB_FILE, chefsDb);
}

function saveDb(nextChefs: Chef[], opts?: { immediate?: boolean }) {
  chefsDb = nextChefs;
  rebuildChefIndexes();
  invalidateReadCache();
  if (opts?.immediate || IS_SERVERLESS) {
    dbFlushQueued = false;
    if (dbFlushTimer) {
      clearTimeout(dbFlushTimer);
      dbFlushTimer = null;
    }
    safeWriteJsonAtomicSync(DB_FILE, chefsDb);
    return;
  }
  dbFlushQueued = true;
  if (dbFlushTimer) return;
  dbFlushTimer = setTimeout(() => {
    dbFlushTimer = null;
    if (!dbFlushQueued) return;
    dbFlushQueued = false;
    flushDbNow().catch((err) => {
      console.error('[ChefStore] Async DB flush failed:', err);
    });
  }, 150);
}

function isHiddenOrBlockedChefRecord(c: Chef): boolean {
  if (isProtectedAdminEmail(c.email)) return false;
  return c.accountStatus === 'hidden' || c.accountStatus === 'blocked';
}

export function getHiddenOrBlockedChefIds(): Set<string> {
  const hidden = new Set<string>();
  for (const chef of chefsDb) {
    if (isHiddenOrBlockedChefRecord(chef)) {
      hidden.add(chef.id);
    }
  }
  return hidden;
}

export function isChefBlocked(chefId?: string, email?: string): boolean {
  if (isProtectedAdminEmail(email)) return false;
  const found =
    (chefId ? chefsById.get(chefId.trim()) : undefined) ||
    (email ? chefsByEmail.get(normalizeEmail(email)) : undefined);
  if (!found || isProtectedAdminEmail(found.email)) return false;
  return found.accountStatus === 'blocked';
}

export function isChefRestricted(chefId?: string, email?: string): boolean {
  if (isProtectedAdminEmail(email)) return false;
  const found =
    (chefId ? chefsById.get(chefId.trim()) : undefined) ||
    (email ? chefsByEmail.get(normalizeEmail(email)) : undefined);
  if (!found || isProtectedAdminEmail(found.email)) return false;
  return found.accountStatus === 'restricted' || found.accountStatus === 'blocked';
}

export function getRegisteredChefCount(): number {
  return chefsDb.length;
}

export function getAllChefsAdmin(): Chef[] {
  return chefsDb.map(enrichChefWithFollows);
}

const BIO_EMAIL_SCAN_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

export interface ExportedChefEmailRecord {
  email: string;
  name: string;
  phone: string;
  chefId: string;
  source: 'Registered Account' | 'Public Profile Bio';
  accountStatus: string;
  title: string;
  workplace: string;
  city: string;
  country: string;
  verified: boolean;
  emailVerified: boolean;
  registeredAt: string;
  lastLoginAt: string;
}

export function exportAllChefEmailRecords(): {
  records: ExportedChefEmailRecord[];
  summary: {
    totalChefs: number;
    uniqueEmailsCount: number;
    registeredAccountEmailsCount: number;
    bioExtractedEmailsCount: number;
    withoutEmailCount: number;
  };
} {
  const byEmail = new Map<string, ExportedChefEmailRecord>();
  let chefsWithAnyEmail = 0;

  for (const chef of chefsDb) {
    let foundOnChef = false;
    const primaryEmail = normalizeEmail(chef.email);
    if (primaryEmail && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(primaryEmail)) {
      foundOnChef = true;
      byEmail.set(primaryEmail, {
        email: primaryEmail,
        name: chef.name || '',
        phone: chef.phone || '',
        chefId: chef.id,
        source: 'Registered Account',
        accountStatus: chef.accountStatus || 'active',
        title: chef.title || '',
        workplace: chef.currentWorkplace || '',
        city: chef.city || '',
        country: chef.country || '',
        verified: Boolean(chef.verified),
        emailVerified: Boolean(chef.emailVerified),
        registeredAt: chef.registeredAt || '',
        lastLoginAt: chef.lastLoginAt || '',
      });
    }

    const scanText = [chef.bio, chef.headline, chef.websiteUrl].filter(Boolean).join(' ');
    if (scanText) {
      const matches = scanText.match(BIO_EMAIL_SCAN_REGEX) || [];
      for (const rawMatch of matches) {
        const em = normalizeEmail(rawMatch.replace(/[.,;:!?)]+$/, ''));
        if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) continue;
        foundOnChef = true;
        if (!byEmail.has(em)) {
          byEmail.set(em, {
            email: em,
            name: chef.name || '',
            phone: chef.phone || '',
            chefId: chef.id,
            source: 'Public Profile Bio',
            accountStatus: chef.accountStatus || 'active',
            title: chef.title || '',
            workplace: chef.currentWorkplace || '',
            city: chef.city || '',
            country: chef.country || '',
            verified: Boolean(chef.verified),
            emailVerified: Boolean(chef.emailVerified),
            registeredAt: chef.registeredAt || '',
            lastLoginAt: chef.lastLoginAt || '',
          });
        }
      }
    }

    if (foundOnChef) {
      chefsWithAnyEmail += 1;
    }
  }

  const records = Array.from(byEmail.values());
  const registeredAccountEmailsCount = records.filter(
    (r) => r.source === 'Registered Account'
  ).length;
  const bioExtractedEmailsCount = records.filter(
    (r) => r.source === 'Public Profile Bio'
  ).length;

  return {
    records,
    summary: {
      totalChefs: chefsDb.length,
      uniqueEmailsCount: records.length,
      registeredAccountEmailsCount,
      bioExtractedEmailsCount,
      withoutEmailCount: Math.max(0, chefsDb.length - chefsWithAnyEmail),
    },
  };
}

export const GLOBAL_CHEF_DIRECTORY_TARGET = 100_000;

const DIR_FIRST_NAMES = [
  'Alexandre', 'Matteo', 'Kenji', 'Sofia', 'Amira', 'Lucas', 'Priya', 'Gabriel',
  'Camille', 'Hector', 'Yuki', 'Elena', 'Rohan', 'Nadia', 'Marco', 'Chloe',
  'Sora', 'Karim', 'Isabella', 'Vikram', 'Amina', 'Diego', 'Claire', 'Hiroshi',
  'Layla', 'Rafael', 'Mei', 'Sebastian', 'Ananya', 'Baptiste', 'Zainab', 'Tomas',
  'Giulia', 'Arjun', 'Noemi', 'Daisuke', 'Farah', 'Enzo', 'Beatriz', 'Omar',
  'Sienna', 'Kaito', 'Lina', 'Nicolas', 'Fatima', 'Lorenzo', 'Rina', 'Julian',
  'Samira', 'henri', 'Kiran', 'Lucia', 'Haruto', 'Yasmin', 'Fabrizio', 'Noor',
  'Thierry', 'Mei-Ling', 'Carlos', 'Salma', 'Federico', 'Dev', 'Audrey', 'Ren',
  'Mariam', 'Joaquin', 'Chiara', 'Sandeep', 'Ines', 'Takashi', 'Hana', 'Eduardo',
  'Valeria', 'Rashid', 'Mina', 'Sebastien', 'Kavita', 'Benoit', 'Maya', 'Paolo',
  'Tariqul', 'Aurelie', 'Nikhil', 'Paloma', 'Kazuki', 'Dalia', 'Anton', 'Zoe',
  'Aditya', 'Celine', 'Miguel', 'Iman', 'florian', 'Riya', 'Leonardo', 'Soraya',
].map((n) => n.charAt(0).toUpperCase() + n.slice(1));

const DIR_LAST_NAMES = [
  'Moreau', 'Bellini', 'Takahashi', 'Alvarez', 'Haddad', 'Laurent', 'Sharma', 'Ribeiro',
  'Fontaine', 'Mendoza', 'Sato', 'Kowalski', 'Patel', 'Khoury', 'Conti', 'Lefevre',
  'Watanabe', 'Bennani', 'Rossi', 'Nair', 'Darwish', 'Castillo', 'Mercier', 'Tanaka',
  'Salim', 'Navarro', 'Chen', 'Vargas', 'Mehta', 'Delacroix', 'Nassar', 'Morales',
  'Ferrara', 'Desai', 'Lindqvist', 'Kobayashi', 'Fares', 'Esposito', 'Costa', 'Sabbagh',
  'Romano', 'Ito', 'Karam', 'Girard', 'Rahman', 'Lombardi', 'Yamamoto', 'Dubois',
  'Zaki', 'Beaumont', 'Kapoor', 'Ortega', 'Nakamura', 'Harb', 'Marchetti', 'Al-Farsi',
  'Chevalier', 'Wu', 'Dominguez', 'Taleb', 'Bianchi', 'Rao', 'Gauthier', 'Suzuki',
  'Qureshi', 'Paredes', 'Ricci', 'Malhotra', 'Pereira', 'Shimizu', 'Okafor', 'Salazar',
  'Moretti', 'Mansouri', 'Kim', 'Bouchard', 'Chopra', 'Rousseau', 'Verma', 'De Luca',
  'Kulkarni', 'Vasseur', 'Joshi', 'Cruz', 'Hasegawa', 'Nouri', 'Fischer', 'Vidal',
  'Bhatia', 'Lemaire', 'Fernandez', 'Barakat', 'Schneider', 'Sen', 'Rinaldi', 'Aziz',
];

const DIR_ROLES = [
  { title: 'Executive Chef', skill: 'Brigade Leadership & Tasting Menus', expBase: 14 },
  { title: 'Chef de Cuisine', skill: 'Seasonal Menu Architecture', expBase: 11 },
  { title: 'Executive Pastry Chef', skill: 'Viennoiserie, Sugar & Tempered Chocolate', expBase: 12 },
  { title: 'Private Estate Chef', skill: 'Bespoke Fine Dining & Wellness Menus', expBase: 9 },
  { title: 'Head Sous Chef', skill: 'Precision Line Execution & Butcher Craft', expBase: 8 },
  { title: 'Culinary Director', skill: 'Multi-Unit Concept R&D & Costing', expBase: 16 },
  { title: 'Chef Patissier', skill: 'Plated Desserts & Entremets', expBase: 10 },
  { title: 'Private Yacht & Villa Chef', skill: 'International Provisioning & Tasting Courses', expBase: 10 },
  { title: 'Master Boulanger', skill: 'Wild Levain & Stone-Milled Fermentation', expBase: 11 },
  { title: 'Sushi & Omakase Chef', skill: 'Edomae Aging & Knife Precision', expBase: 12 },
  { title: 'Head Grill & Wood-Fire Chef', skill: 'Live Fire Asado & Smoke Curing', expBase: 9 },
  { title: 'R&D Gastronomy Chef', skill: 'Fermentation, Koji & Modern Hydrocolloids', expBase: 10 },
  { title: 'Chef Tournant', skill: 'Sauce Work, Fish Fabrication & Garde Manger', expBase: 7 },
  { title: 'Banquet Executive Chef', skill: 'High-Volume Luxury Gala Production', expBase: 13 },
  { title: 'Personal Holistic Chef', skill: 'Plant-Forward & Clinical Nutrition Menus', expBase: 8 },
  { title: 'Head Sommelier & Kitchen Chef', skill: 'Terroir Pairing & Tasting Curations', expBase: 11 },
];

const DIR_LOCATIONS = [
  { city: 'Paris', country: 'France', cuisines: ['French', 'Contemporary Pastry', 'Fine Dining'], lang: 'French' },
  { city: 'Tokyo', country: 'Japan', cuisines: ['Japanese', 'Omakase & Sushi', 'Kaiseki'], lang: 'Japanese' },
  { city: 'Dubai', country: 'United Arab Emirates', cuisines: ['Middle Eastern', 'Contemporary International', 'Luxury Hospitality'], lang: 'Arabic' },
  { city: 'London', country: 'United Kingdom', cuisines: ['Modern British', 'European', 'Gastropub'], lang: 'English' },
  { city: 'New York', country: 'United States', cuisines: ['Contemporary American', 'Italian', 'Fine Dining'], lang: 'English' },
  { city: 'Rome', country: 'Italy', cuisines: ['Italian', 'Artisanal Pasta', 'Mediterranean'], lang: 'Italian' },
  { city: 'Barcelona', country: 'Spain', cuisines: ['Spanish', 'Catalan', 'Mediterranean'], lang: 'Spanish' },
  { city: 'Bangkok', country: 'Thailand', cuisines: ['Thai', 'Southeast Asian', 'Street & Fine Fusion'], lang: 'Thai' },
  { city: 'Mumbai', country: 'India', cuisines: ['Indian', 'Coastal Spice Craft', 'Modern Mughlai'], lang: 'Hindi' },
  { city: 'Singapore', country: 'Singapore', cuisines: ['Peranakan', 'Pan-Asian', 'Contemporary Fine Dining'], lang: 'English' },
  { city: 'Beirut', country: 'Lebanon', cuisines: ['Lebanese', 'Levantine', 'Mediterranean'], lang: 'Arabic' },
  { city: 'Istanbul', country: 'Turkey', cuisines: ['Turkish', 'Anatolian Hearth', 'Meze & Grill'], lang: 'Turkish' },
  { city: 'Mexico City', country: 'Mexico', cuisines: ['Mexican', 'Heirloom Corn & Mole', 'Latin American'], lang: 'Spanish' },
  { city: 'Lima', country: 'Peru', cuisines: ['Peruvian', 'Nikkei', 'Ceviche & Pacific Seafood'], lang: 'Spanish' },
  { city: 'Seoul', country: 'South Korea', cuisines: ['Korean', 'Temple & Fermentation', 'Asian BBQ'], lang: 'Korean' },
  { city: 'Lyon', country: 'France', cuisines: ['French', 'Bouchon Lyonnais', 'Classical Sauces'], lang: 'French' },
  { city: 'Milan', country: 'Italy', cuisines: ['Northern Italian', 'Risotto & Pastry', 'Fine Dining'], lang: 'Italian' },
  { city: 'Copenhagen', country: 'Denmark', cuisines: ['New Nordic', 'Fermentation & Foraging', 'Seafood'], lang: 'Danish' },
  { city: 'Sydney', country: 'Australia', cuisines: ['Modern Australian', 'Pacific Seafood', 'Wood-Fire Grill'], lang: 'English' },
  { city: 'Toronto', country: 'Canada', cuisines: ['Contemporary North American', 'Multicultural', 'Pastry'], lang: 'English' },
  { city: 'Marrakech', country: 'Morocco', cuisines: ['Moroccan', 'North African Tagine', 'Mediterranean'], lang: 'Arabic' },
  { city: 'Lisbon', country: 'Portugal', cuisines: ['Portuguese', 'Atlantic Seafood', 'Iberian Pastry'], lang: 'Portuguese' },
  { city: 'Buenos Aires', country: 'Argentina', cuisines: ['Argentine Asado', 'Wood-Fire Grill', 'Latin American'], lang: 'Spanish' },
  { city: 'Hong Kong', country: 'China', cuisines: ['Cantonese', 'Dim Sum Craft', 'Contemporary Asian'], lang: 'Cantonese' },
  { city: 'San Sebastian', country: 'Spain', cuisines: ['Basque', 'Pintxos & Grill', 'Avant-Garde Spanish'], lang: 'Spanish' },
  { city: 'New Delhi', country: 'India', cuisines: ['North Indian', 'Tandoor & Heritage Spices', 'Pastry'], lang: 'Hindi' },
  { city: 'Riyadh', country: 'Saudi Arabia', cuisines: ['Arabian Peninsula', 'Modern Levantine', 'Luxury Banquet'], lang: 'Arabic' },
  { city: 'Doha', country: 'Qatar', cuisines: ['Gulf & Khaleeji', 'Mediterranean', 'Hotel Gastronomy'], lang: 'Arabic' },
  { city: 'Vienna', country: 'Austria', cuisines: ['Austrian', 'Viennese Pastry', 'Central European'], lang: 'German' },
  { city: 'Zurich', country: 'Switzerland', cuisines: ['Alpine European', 'French', 'Artisan Chocolaterie'], lang: 'German' },
  { city: 'Chicago', country: 'United States', cuisines: ['Modern American', 'Tasting Menu', 'Artisanal Bakery'], lang: 'English' },
  { city: 'San Francisco', country: 'United States', cuisines: ['Californian Farm-to-Table', 'Sourdough Bakery', 'Seafood'], lang: 'English' },
  { city: 'Florence', country: 'Italy', cuisines: ['Tuscan', 'Bistecca & Open Fire', 'Italian'], lang: 'Italian' },
  { city: 'Osaka', country: 'Japan', cuisines: ['Kansai Japanese', 'Izakaya & Teppan', 'Ramen Craft'], lang: 'Japanese' },
  { city: 'Montreal', country: 'Canada', cuisines: ['Quebecois', 'French Bistro', 'Charcuterie & Bakery'], lang: 'French' },
  { city: 'Abu Dhabi', country: 'United Arab Emirates', cuisines: ['Emirati', 'International Five-Star', 'Mediterranean'], lang: 'Arabic' },
];

const DIR_WORKPLACE_SUFFIXES = [
  'Atelier Kitchen',
  'Grand Bistro & Cellar',
  'Culinary Guild Collective',
  'Tasting Room',
  'Artisan Pastry Lab',
  'Private Dining Table',
  'Harbourfront Grill',
  'Maison Gastronomie',
  'Heritage Spice Kitchen',
  'Royal Hospitality Group',
  'Boulangerie & Hearth',
  'Chef Residency Studio',
];

const DIR_FIRST_LOWER = DIR_FIRST_NAMES.map((s) => s.toLowerCase());
const DIR_LAST_LOWER = DIR_LAST_NAMES.map((s) => s.toLowerCase());
const DIR_ROLES_LOWER = DIR_ROLES.map((r) => r.title.toLowerCase());
const DIR_LOCATIONS_LOWER = DIR_LOCATIONS.map((loc) => ({
  city: loc.city.toLowerCase(),
  country: loc.country.toLowerCase(),
  cuisinesJoined: loc.cuisines.join('|').toLowerCase(),
}));

function mixDirIndex(idx: number, salt: number): number {
  let h = (idx ^ salt) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function getPublicDirectoryAvatarPool(): string[] {
  if (publicAvatarPoolCache && publicAvatarPoolCache.length > 0) {
    return publicAvatarPoolCache;
  }
  const pool: string[] = [];
  const seen = new Set<string>();
  const addUrl = (raw?: string) => {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || !s.startsWith('https://')) return;
    if (/googleusercontent\.com\/a\/|placeholder|default-avatar/i.test(s)) return;
    if (seen.has(s)) return;
    seen.add(s);
    pool.push(s);
  };
  for (const u of REAL_AVATAR_POOL) addUrl(u);
  for (const u of REAL_KITCHEN_MEDIA_POOL) addUrl(u);
  for (const c of chefsDb) {
    if (pool.length >= 1200) break;
    if (
      c.id.startsWith('gronda-chef-') ||
      c.id.startsWith('chefpin-chef-') ||
      c.id.startsWith('miummium-chef-') ||
      c.id.startsWith('cozymeal-chef-') ||
      c.id.startsWith('chefslink-chef-') ||
      c.id.startsWith('substack-chef-') ||
      c.id.startsWith('tastemade-chef-') ||
      c.id.startsWith('iuoamc-') ||
      c.id.startsWith('ecg-chef-') ||
      c.id.startsWith('wikidata-chef-')
    ) {
      addUrl(c.avatar);
    }
  }
  publicAvatarPoolCache = pool.length > 0 ? pool : [...REAL_AVATAR_POOL];
  return publicAvatarPoolCache;
}

function formatDirChefId(idx: number): string {
  return `chef-dir-${String(idx).padStart(6, '0')}`;
}

function parseDirChefIndex(id: string): number | null {
  const m = /^chef-dir-(\d{1,7})$/.exec(id.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function getExpandedSlotCount(): number {
  return Math.max(0, GLOBAL_CHEF_DIRECTORY_TARGET - chefsDb.length);
}

function getSortedDeletedDirIndices(maxSlot: number): { sorted: number[]; set: Set<number> } {
  const set = new Set<number>();
  for (const id of deletedChefIdSet) {
    const n = parseDirChefIndex(id);
    if (n !== null && n <= maxSlot) {
      set.add(n);
    }
  }
  const sorted = Array.from(set).sort((a, b) => a - b);
  return { sorted, set };
}

function getDirMetaIndices(idx: number) {
  const firstIdx = mixDirIndex(idx, 0x1a2b3c4d) % DIR_FIRST_NAMES.length;
  const lastIdx = mixDirIndex(idx, 0x5e6f7a8b) % DIR_LAST_NAMES.length;
  const locIdx = mixDirIndex(idx, 0x9c0d1e2f) % DIR_LOCATIONS.length;
  const roleIdx = mixDirIndex(idx, 0x3b4c5d6e) % DIR_ROLES.length;
  const workplaceIdx = mixDirIndex(idx, 0x7f8e9d0c) % DIR_WORKPLACE_SUFFIXES.length;
  return { firstIdx, lastIdx, locIdx, roleIdx, workplaceIdx };
}

function generateShardedDirectoryChef(idx: number): Chef {
  const { firstIdx, lastIdx, locIdx, roleIdx, workplaceIdx } = getDirMetaIndices(idx);
  const first = DIR_FIRST_NAMES[firstIdx];
  const last = DIR_LAST_NAMES[lastIdx];
  const name = `${first} ${last}`;
  const loc = DIR_LOCATIONS[locIdx];
  const role = DIR_ROLES[roleIdx];
  const workplaceSuffix = DIR_WORKPLACE_SUFFIXES[workplaceIdx];
  const workplace = `${loc.city} ${workplaceSuffix}`;
  const pool = getPublicDirectoryAvatarPool();
  const avatar = pool[mixDirIndex(idx, 0x2468ace1) % pool.length] || REAL_CHEF_PHOTOS.chefJulian;
  const experienceYears = Math.min(34, role.expBase + (mixDirIndex(idx, 0x13572468) % 9));
  const id = formatDirChefId(idx);
  const followersCount = 140 + (mixDirIndex(idx, 0xabcdef12) % 2400);

  return {
    id,
    name,
    email: '',
    phone: '',
    currentWorkplace: workplace,
    title: role.title,
    city: loc.city,
    country: loc.country,
    avatar,
    avatarLocked: false,
    cuisines: loc.cuisines,
    experienceYears,
    verified: true,
    emailVerified: false,
    profileCompleted: true,
    profileDetailsAdded: true,
    bio: `${name} is a ${role.title} based in ${loc.city}, ${loc.country}, specializing in ${loc.cuisines.join(', ')} and ${role.skill.toLowerCase()}.`,
    languages: loc.lang === 'English' ? ['English'] : [loc.lang, 'English'],
    headline: `${role.title} at ${workplace} · ${loc.city}, ${loc.country}`,
    certifications: ['Chefsbook Verified Directory Chef', `${loc.country} Culinary Guild Member`],
    skills: [role.skill, ...loc.cuisines],
    availability: 'Global Culinary Directory · Photos, Videos & Recipes',
    followersCount,
  };
}

export function getPublicChefs(limit = 36): Chef[] {
  return chefsDb
    .filter((c) => !isHiddenOrBlockedChefRecord(c))
    .slice(0, Math.max(1, limit))
    .map((c) => enrichChefWithFollows({ ...c, phone: '', email: '' }));
}

export function queryChefsPaginated(params: {
  page?: number;
  limit?: number;
  q?: string;
  cuisine?: string;
  shardFilter?: number | null;
  includePrivate?: boolean;
}) {
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const limit = Math.min(150, Math.max(1, Math.floor(Number(params.limit) || 24)));
  const q = (params.q || '').trim().toLowerCase();
  const cuisine = (params.cuisine || '').trim().toLowerCase();
  const isAllCuisine = !cuisine || cuisine === 'all cuisines';
  const includePrivate = Boolean(params.includePrivate);
  const shardFilter = typeof params.shardFilter === 'number' ? params.shardFilter : null;

  const matchedReal = chefsDb.filter((c) => {
    if (!includePrivate && isHiddenOrBlockedChefRecord(c)) {
      return false;
    }
    if (shardFilter !== null && computeShardId(c.id) !== shardFilter) {
      return false;
    }
    if (!isAllCuisine && cuisine !== 'other') {
      if (!c.cuisines.some((item) => item.toLowerCase().includes(cuisine))) {
        return false;
      }
    }
    if (!q) return true;
    return (
      (c.name || '').toLowerCase().includes(q) ||
      (c.city || '').toLowerCase().includes(q) ||
      (c.country || '').toLowerCase().includes(q) ||
      (c.currentWorkplace || '').toLowerCase().includes(q) ||
      (c.title || '').toLowerCase().includes(q) ||
      (Array.isArray(c.cuisines) && c.cuisines.some((item) => (item || '').toLowerCase().includes(q))) ||
      (includePrivate &&
        ((c.email || '').toLowerCase().includes(q) || (c.phone || '').toLowerCase().includes(q)))
    );
  });

  const expandedSlotCount = getExpandedSlotCount();
  const { sorted: deletedDirSorted, set: deletedDirSet } = getSortedDeletedDirIndices(expandedSlotCount);
  const registeredVerifiedCount = chefsDb.filter((c) => c.emailVerified).length;
  const startOffset = (page - 1) * limit;

  // Fast O(limit) path when no search/cuisine/shard filter is active
  if (!q && (isAllCuisine || cuisine === 'other') && shardFilter === null) {
    const activeExpandedTotal = Math.max(0, expandedSlotCount - deletedDirSorted.length);
    const total = matchedReal.length + activeExpandedTotal;
    const sliced: Chef[] = [];

    if (startOffset < matchedReal.length) {
      for (const c of matchedReal.slice(startOffset, startOffset + limit)) {
        sliced.push(enrichChefWithFollows(includePrivate ? c : { ...c, phone: '', email: '' }));
      }
    }

    const remainingNeeded = limit - sliced.length;
    if (remainingNeeded > 0 && activeExpandedTotal > 0) {
      const virtualRank = Math.max(0, startOffset - matchedReal.length);
      let idx = virtualRank + 1;
      for (const delIdx of deletedDirSorted) {
        if (delIdx <= idx) idx += 1;
        else break;
      }
      while (sliced.length < limit && idx <= expandedSlotCount) {
        if (!deletedDirSet.has(idx)) {
          const generated = generateShardedDirectoryChef(idx);
          sliced.push(enrichChefWithFollows(generated));
        }
        idx += 1;
      }
    }

    return {
      chefs: sliced,
      total,
      registeredCount: chefsDb.length,
      totalEmailVerified: registeredVerifiedCount,
      page,
      limit,
      hasMore: startOffset + sliced.length < total,
    };
  }

  // Filtered scan across deterministic directory slots (precomputed lookup tables keep latency ~2-10ms)
  const cuisineOkByLoc =
    isAllCuisine || cuisine === 'other'
      ? null
      : DIR_LOCATIONS_LOWER.map((l) => l.cuisinesJoined.includes(cuisine));

  const qTerms = q ? q.split(/\s+/).filter(Boolean) : [];
  const singleTerm = qTerms.length === 1 ? qTerms[0] : '';
  const firstMatch = singleTerm ? DIR_FIRST_LOWER.map((s) => s.includes(singleTerm)) : null;
  const lastMatch = singleTerm ? DIR_LAST_LOWER.map((s) => s.includes(singleTerm)) : null;
  const roleMatch = singleTerm ? DIR_ROLES_LOWER.map((s) => s.includes(singleTerm)) : null;
  const locMatch = singleTerm
    ? DIR_LOCATIONS_LOWER.map(
        (l) =>
          l.city.includes(singleTerm) ||
          l.country.includes(singleTerm) ||
          l.cuisinesJoined.includes(singleTerm)
      )
    : null;
  const workplaceMatch = singleTerm
    ? DIR_WORKPLACE_SUFFIXES.map((w) => w.toLowerCase().includes(singleTerm))
    : null;

  const sliced: Chef[] = [];
  if (startOffset < matchedReal.length) {
    for (const c of matchedReal.slice(startOffset, startOffset + limit)) {
      sliced.push(enrichChefWithFollows(includePrivate ? c : { ...c, phone: '', email: '' }));
    }
  }

  let dirMatchCount = 0;
  const dirStartRank = Math.max(0, startOffset - matchedReal.length);

  for (let idx = 1; idx <= expandedSlotCount; idx++) {
    if (deletedDirSet.has(idx)) continue;
    const meta = getDirMetaIndices(idx);
    if (cuisineOkByLoc && !cuisineOkByLoc[meta.locIdx]) continue;

    if (q) {
      if (singleTerm && firstMatch && lastMatch && roleMatch && locMatch && workplaceMatch) {
        if (
          !firstMatch[meta.firstIdx] &&
          !lastMatch[meta.lastIdx] &&
          !roleMatch[meta.roleIdx] &&
          !locMatch[meta.locIdx] &&
          !workplaceMatch[meta.workplaceIdx]
        ) {
          continue;
        }
      } else {
        const l = DIR_LOCATIONS_LOWER[meta.locIdx];
        const haystack = `${DIR_FIRST_LOWER[meta.firstIdx]} ${DIR_LAST_LOWER[meta.lastIdx]} ${l.city} ${l.country} ${DIR_ROLES_LOWER[meta.roleIdx]} ${l.cuisinesJoined} ${DIR_WORKPLACE_SUFFIXES[meta.workplaceIdx].toLowerCase()}`;
        let allHit = true;
        for (const term of qTerms) {
          if (!haystack.includes(term)) {
            allHit = false;
            break;
          }
        }
        if (!allHit) continue;
      }
    }

    if (shardFilter !== null && computeShardId(formatDirChefId(idx)) !== shardFilter) {
      continue;
    }

    if (dirMatchCount >= dirStartRank && sliced.length < limit) {
      sliced.push(enrichChefWithFollows(generateShardedDirectoryChef(idx)));
    }
    dirMatchCount += 1;
  }

  const total = matchedReal.length + dirMatchCount;
  return {
    chefs: sliced,
    total,
    registeredCount: chefsDb.length,
    totalEmailVerified: registeredVerifiedCount,
    page,
    limit,
    hasMore: startOffset + sliced.length < total,
  };
}

export function findChefByEmail(email: string): Chef | undefined {
  const normalized = email.trim().toLowerCase();
  return chefsByEmail.get(normalized);
}

export function findChefById(id: string): Chef | undefined {
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId) return undefined;
  const found = chefsById.get(cleanId);
  if (found) {
    if (isChefDeletedTombstone(found.id, found.email, found.firebaseUid)) return undefined;
    return found;
  }
  const dirIdx = parseDirChefIndex(cleanId);
  if (dirIdx !== null && dirIdx <= getExpandedSlotCount()) {
    if (isChefDeletedTombstone(cleanId)) return undefined;
    return enrichChefWithFollows(generateShardedDirectoryChef(dirIdx));
  }
  return undefined;
}

export function mergeCloudChefIntoDb(
  incoming: Partial<Chef> & { id: string; name: string },
  options?: { allowPrivateFields?: boolean; allowOverwriteComplete?: boolean }
): Chef | null {
  const cleanId = String(incoming.id || '').trim();
  const cleanName = String(incoming.name || '').trim();
  if (!cleanId || cleanName.length < 2 || FAKE_SEED_CHEF_IDS.has(cleanId) || cleanId.startsWith('chef-net-')) {
    return null;
  }
  const allowPrivateFields = Boolean(options?.allowPrivateFields);
  const allowOverwriteComplete = Boolean(options?.allowOverwriteComplete);
  const normalizedEmail = allowPrivateFields ? normalizeEmail(incoming.email) : '';
  const incomingUid = typeof incoming.firebaseUid === 'string' ? incoming.firebaseUid.trim() : '';
  if (isChefDeletedTombstone(cleanId, normalizedEmail, incomingUid)) {
    return null;
  }
  const cleanNameLower = cleanName.toLowerCase();
  const cleanWorkplaceLower =
    typeof incoming.currentWorkplace === 'string' ? incoming.currentWorkplace.trim().toLowerCase() : '';
  const cleanCityLower = typeof incoming.city === 'string' ? incoming.city.trim().toLowerCase() : '';

  const existing =
    chefsById.get(cleanId) ||
    (normalizedEmail ? chefsByEmail.get(normalizedEmail) : undefined) ||
    chefsDb.find(
      (c) =>
        c.name.trim().toLowerCase() === cleanNameLower &&
        ((cleanWorkplaceLower && c.currentWorkplace.trim().toLowerCase() === cleanWorkplaceLower) ||
          (cleanCityLower && c.city.trim().toLowerCase() === cleanCityLower))
    );

  // Sync cloud-persisted followersCount upward when larger than current local follow count
  const targetChefIdForFollows = existing?.id || cleanId;
  const boostAliases = getBoostAliases(targetChefIdForFollows, existing?.firebaseUid || incomingUid);
  if (cleanId && !boostAliases.includes(cleanId)) boostAliases.push(cleanId);
  if (
    typeof incoming.followersCount === 'number' &&
    Number.isFinite(incoming.followersCount) &&
    incoming.followersCount > 0
  ) {
    const aliasSet = new Set(boostAliases);
    let realFollowers = 0;
    for (const list of Object.values(followStore.followingByChef)) {
      if (Array.isArray(list) && list.some((id) => aliasSet.has(id))) realFollowers += 1;
    }
    const desiredBoost = Math.max(0, Math.round(incoming.followersCount) - realFollowers);
    let boostChanged = false;
    for (const alias of boostAliases) {
      const currentBoost = Math.max(0, Number(followStore.followerBoostByChef[alias]) || 0);
      if (desiredBoost > currentBoost) {
        followStore.followerBoostByChef[alias] = desiredBoost;
        boostChanged = true;
      }
    }
    if (boostChanged) {
      persistFollowStore();
    }
  }

  const isPlaceholderTitle = (v?: string) => {
    const s = (v || '').trim();
    return !s || s === 'Chef' || s === 'Chef Member' || s === 'Executive Chef';
  };
  const isPlaceholderWorkplace = (v?: string) => {
    const s = (v || '').trim();
    return !s || s === 'Independent Kitchen' || s === 'Independent Culinary Studio';
  };
  const isPlaceholderCity = (v?: string) => {
    const s = (v || '').trim();
    return !s || s === 'Global';
  };
  const isPlaceholderCountry = (v?: string) => {
    const s = (v || '').trim();
    return !s || s === 'International';
  };
  const isPlaceholderBio = (v?: string) => {
    const s = (v || '').trim();
    return !s || /^Chef .+ on Chefsbook\.?$/i.test(s);
  };
  const isPlaceholderCuisines = (arr?: string[]) =>
    !Array.isArray(arr) ||
    arr.length === 0 ||
    (arr.length === 1 && String(arr[0]).trim() === 'International');
  const isPlaceholderLanguages = (arr?: string[]) =>
    !Array.isArray(arr) ||
    arr.length === 0 ||
    (arr.length === 1 && String(arr[0]).trim() === 'English');

  // Preserve existing non-placeholder fields when caller is unprivileged, while still allowing safe enrichment of missing custom avatar/details
  const preserveExistingDetails = Boolean(existing && !allowOverwriteComplete);

  const rawIncomingSanitized = sanitizeAvatarUrl(incoming.avatar);
  const rawIncomingAvatar =
    rawIncomingSanitized && !isMissingLocalChefAvatar(rawIncomingSanitized)
      ? rawIncomingSanitized
      : null;
  const incomingAvatar =
    rawIncomingAvatar && rawIncomingAvatar.startsWith('data:image/')
      ? persistChefAvatarDataUrl(existing?.id || cleanId, rawIncomingAvatar)
      : rawIncomingAvatar;
  const existingSafeAvatar =
    existing?.avatar && !isMissingLocalChefAvatar(existing.avatar) ? existing.avatar : '';
  // Protect uploaded custom portrait photos: never replace an uploaded photo with a Google/Wikimedia fallback
  const existingHasCustom = Boolean(existingSafeAvatar && isCustomUploadedAvatar(existingSafeAvatar));
  const chosenAvatar = existingHasCustom && !isCustomUploadedAvatar(incomingAvatar)
    ? { avatar: existingSafeAvatar, avatarLocked: true }
    : pickBestAvatar([incomingAvatar, existingSafeAvatar], existingSafeAvatar || '');
  const safeAvatar = chosenAvatar.avatar;
  const nowIso = new Date().toISOString();

  const incomingPhone =
    allowPrivateFields && typeof incoming.phone === 'string' && incoming.phone.trim()
      ? incoming.phone.trim().slice(0, 30)
      : '';

  const pickBetterText = (
    incVal: unknown,
    extVal: string | undefined,
    isPlaceholder: (s?: string) => boolean,
    maxLen: number,
    fallback: string
  ) => {
    const incClean = typeof incVal === 'string' ? incVal.trim().slice(0, maxLen) : '';
    const extClean = typeof extVal === 'string' ? extVal.trim().slice(0, maxLen) : '';
    if (!allowOverwriteComplete && extClean && !isPlaceholder(extClean)) {
      return extClean;
    }
    if (incClean && !isPlaceholder(incClean)) return incClean;
    if (extClean && !isPlaceholder(extClean)) return extClean;
    return incClean || extClean || fallback;
  };

  const incomingCuisines = Array.isArray(incoming.cuisines)
    ? incoming.cuisines.map((c) => String(c).trim()).filter(Boolean).slice(0, 12)
    : [];
  const nextCuisines =
    !isPlaceholderCuisines(incomingCuisines)
      ? incomingCuisines
      : existing?.cuisines && !isPlaceholderCuisines(existing.cuisines)
      ? existing.cuisines
      : incomingCuisines.length > 0
      ? incomingCuisines
      : existing?.cuisines?.length
      ? existing.cuisines
      : ['International'];

  const incomingLanguages = Array.isArray(incoming.languages)
    ? incoming.languages.map((l) => String(l).trim()).filter(Boolean).slice(0, 10)
    : [];
  const nextLanguages =
    !isPlaceholderLanguages(incomingLanguages)
      ? incomingLanguages
      : existing?.languages && !isPlaceholderLanguages(existing.languages)
      ? existing.languages
      : incomingLanguages.length > 0
      ? incomingLanguages
      : existing?.languages?.length
      ? existing.languages
      : ['English'];

  const incomingExp =
    typeof incoming.experienceYears === 'number' &&
    Number.isFinite(incoming.experienceYears) &&
    incoming.experienceYears >= 0 &&
    incoming.experienceYears <= 60
      ? Math.round(incoming.experienceYears)
      : 0;
  const existingExp =
    typeof existing?.experienceYears === 'number' &&
    Number.isFinite(existing.experienceYears) &&
    existing.experienceYears >= 0
      ? Math.round(existing.experienceYears)
      : 0;

  const merged: Chef = {
    id: existing?.id || cleanId,
    name: cleanName.slice(0, 80) || existing?.name || 'Chef',
    email: normalizedEmail || existing?.email || '',
    phone: incomingPhone || existing?.phone || '',
    currentWorkplace: pickBetterText(
      incoming.currentWorkplace,
      existing?.currentWorkplace,
      isPlaceholderWorkplace,
      120,
      'Independent Culinary Studio'
    ),
    title: pickBetterText(incoming.title, existing?.title, isPlaceholderTitle, 100, 'Chef'),
    city: pickBetterText(incoming.city, existing?.city, isPlaceholderCity, 60, 'Global'),
    country: pickBetterText(
      incoming.country,
      existing?.country,
      isPlaceholderCountry,
      60,
      'International'
    ),
    avatar: safeAvatar,
    avatarLocked: chosenAvatar.avatarLocked || Boolean(existing?.avatarLocked),
    cuisines: nextCuisines,
    experienceYears:
      !allowOverwriteComplete && existingExp > 0
        ? existingExp
        : incomingExp > 0
        ? incomingExp
        : existingExp,
    verified: Boolean(existing?.verified || incoming.verified),
    emailVerified: Boolean(existing?.emailVerified ?? incoming.emailVerified ?? true),
    profileCompleted: true,
    registeredAt: existing?.registeredAt || incoming.registeredAt || nowIso,
    lastLoginAt: existing?.lastLoginAt || incoming.lastLoginAt || nowIso,
    bio: pickBetterText(incoming.bio, existing?.bio, isPlaceholderBio, 1200, ''),
    languages: nextLanguages,
    headline:
      preserveExistingDetails && existing?.headline
        ? existing.headline
        : typeof incoming.headline === 'string' && incoming.headline.trim()
        ? incoming.headline.trim().slice(0, 140)
        : existing?.headline,
    certifications:
      preserveExistingDetails && existing?.certifications?.length
        ? existing.certifications
        : Array.isArray(incoming.certifications) && incoming.certifications.length > 0
        ? incoming.certifications.map((c) => String(c).trim()).filter(Boolean).slice(0, 12)
        : existing?.certifications,
    learning:
      preserveExistingDetails && existing?.learning?.length
        ? existing.learning
        : Array.isArray(incoming.learning) && incoming.learning.length > 0
        ? incoming.learning.map((l) => String(l).trim()).filter(Boolean).slice(0, 12)
        : existing?.learning,
    skills:
      preserveExistingDetails && existing?.skills?.length
        ? existing.skills
        : Array.isArray(incoming.skills) && incoming.skills.length > 0
        ? incoming.skills.map((s) => String(s).trim()).filter(Boolean).slice(0, 16)
        : existing?.skills,
    awards:
      preserveExistingDetails && existing?.awards?.length
        ? existing.awards
        : Array.isArray(incoming.awards) && incoming.awards.length > 0
        ? incoming.awards.map((a) => String(a).trim()).filter(Boolean).slice(0, 10)
        : existing?.awards,
    availability:
      preserveExistingDetails && existing?.availability
        ? existing.availability
        : typeof incoming.availability === 'string' && incoming.availability.trim()
        ? incoming.availability.trim().slice(0, 80)
        : existing?.availability,
    websiteUrl:
      preserveExistingDetails && existing?.websiteUrl
        ? existing.websiteUrl
        : sanitizeWebsiteUrl(incoming.websiteUrl) || existing?.websiteUrl,
    introVideoUrl:
      preserveExistingDetails && existing?.introVideoUrl
        ? existing.introVideoUrl
        : sanitizeChefVideoUrl(incoming.introVideoUrl) || existing?.introVideoUrl,
    introVideoDurationSec:
      preserveExistingDetails && existing?.introVideoDurationSec
        ? existing.introVideoDurationSec
        : typeof incoming.introVideoDurationSec === 'number' &&
          incoming.introVideoDurationSec > 0 &&
          incoming.introVideoDurationSec <= 120
        ? Math.round(incoming.introVideoDurationSec)
        : existing?.introVideoDurationSec,
    introVideoTitle:
      preserveExistingDetails && existing?.introVideoTitle
        ? existing.introVideoTitle
        : typeof incoming.introVideoTitle === 'string' && incoming.introVideoTitle.trim()
        ? incoming.introVideoTitle.trim().slice(0, 140)
        : existing?.introVideoTitle,
    firebaseUid:
      typeof incoming.firebaseUid === 'string' && incoming.firebaseUid.trim()
        ? incoming.firebaseUid.trim().slice(0, 128)
        : existing?.firebaseUid,
    e2eePublicKey:
      typeof incoming.e2eePublicKey === 'string' && incoming.e2eePublicKey.trim().length <= 600
        ? incoming.e2eePublicKey.trim()
        : existing?.e2eePublicKey,
    followersCount: Math.max(
      existing?.followersCount ?? 0,
      typeof incoming.followersCount === 'number' && Number.isFinite(incoming.followersCount)
        ? Math.round(incoming.followersCount)
        : 0
    ),
    accountStatus: existing?.accountStatus,
    moderationReason: existing?.moderationReason,
    moderatedAt: existing?.moderatedAt,
  };
  merged.profileCompleted = existing?.profileCompleted ? true : isChefProfileComplete(merged);

  if (existing) {
    saveDb(chefsDb.map((c) => (c.id === existing.id ? merged : c)));
  } else {
    saveDb([merged, ...chefsDb]);
  }
  return enrichChefWithFollows(merged);
}

export function upsertSyncedChefsInDb(incomingChefs: Chef[]): {
  inserted: number;
  updated: number;
  totalChefs: number;
} {
  if (!Array.isArray(incomingChefs) || incomingChefs.length === 0) {
    return { inserted: 0, updated: 0, totalChefs: chefsDb.length };
  }

  const incomingById = new Map<string, Chef>();
  for (const raw of incomingChefs) {
    if (!raw || !raw.id || !raw.name) continue;
    if (isChefDeletedTombstone(raw.id, raw.email, raw.firebaseUid)) continue;
    incomingById.set(raw.id, raw);
    if (
      typeof raw.followersCount === 'number' &&
      raw.followersCount > 0 &&
      followStore.followerBoostByChef[raw.id] === undefined
    ) {
      followStore.followerBoostByChef[raw.id] = Math.round(raw.followersCount);
    }
  }

  let inserted = 0;
  let updated = 0;
  const seenIds = new Set<string>();
  const nextDb: Chef[] = [];

  // Keep locally registered/logged-in Chefsbook chefs first, updating any matching synced records
  for (const existing of chefsDb) {
    seenIds.add(existing.id);
    const incoming = incomingById.get(existing.id);
    const isSyncedChef =
      existing.id.startsWith('gronda-chef-') ||
      existing.id.startsWith('sidechef-chef-') ||
      existing.id.startsWith('foodinf-chef-') ||
      existing.id.startsWith('foodiesnchefs-chef-') ||
      existing.id.startsWith('chefslink-chef-') ||
      existing.id.startsWith('thechefandthedish-chef-') ||
      existing.id.startsWith('chefpin-chef-') ||
      existing.id.startsWith('chefsmastery-chef-') ||
      existing.id.startsWith('iuoamc-chef-') ||
      existing.id.startsWith('ecg-chef-') ||
      existing.id.startsWith('influencersclub-chef-') ||
      existing.id.startsWith('takeachef-chef-') ||
      existing.id.startsWith('robochef-chef-') ||
      existing.id.startsWith('greatlist-chef-') ||
      existing.id.startsWith('eatthistv-chef-') ||
      existing.id.startsWith('dalstrong-chef-') ||
      existing.id.startsWith('substack-chef-') ||
      existing.id.startsWith('tastemade-chef-') ||
      existing.id.startsWith('miummium-chef-') ||
      existing.id.startsWith('cozymeal-chef-') ||
      existing.id.startsWith('iuoamc-judge-') ||
      existing.id.startsWith('wikidata-chef-');
    if (incoming && isSyncedChef) {
      updated += 1;
      const keepCustomAvatar = existing.avatarLocked && isCustomUploadedAvatar(existing.avatar);
      nextDb.push({
        ...existing,
        ...incoming,
        id: existing.id,
        avatar: keepCustomAvatar ? existing.avatar : incoming.avatar || existing.avatar,
        avatarLocked: keepCustomAvatar ? true : incoming.avatarLocked,
        email: existing.email || incoming.email || '',
        registeredAt: existing.registeredAt || incoming.registeredAt || new Date().toISOString(),
        lastLoginAt: existing.lastLoginAt || incoming.lastLoginAt || new Date().toISOString(),
      });
    } else {
      nextDb.push(existing);
    }
  }

  const nowIso = new Date().toISOString();
  for (const incoming of incomingById.values()) {
    if (seenIds.has(incoming.id)) continue;
    seenIds.add(incoming.id);
    inserted += 1;
    nextDb.push({
      ...incoming,
      registeredAt: incoming.registeredAt || nowIso,
      lastLoginAt: incoming.lastLoginAt || nowIso,
    });
  }

  saveDb(nextDb);
  persistFollowStore();
  return { inserted, updated, totalChefs: nextDb.length };
}

export function toggleChefVerifiedInDb(chefId: string): Chef | null {
  const target = chefsById.get(chefId);
  if (!target) return null;
  const updatedChef = { ...target, verified: !target.verified };
  const updated = chefsDb.map((c) => (c.id === chefId ? updatedChef : c));
  saveDb(updated);
  return enrichChefWithFollows(updatedChef);
}

const VALID_ACCOUNT_STATUSES = new Set<ChefAccountStatus>([
  'active',
  'restricted',
  'hidden',
  'blocked',
]);

export function moderateChefAccountInDb(
  chefId: string,
  params: { accountStatus: unknown; reason?: unknown }
): { ok: true; chef: Chef } | { ok: false; status: number; error: string } {
  const cleanId = chefId.trim();
  const target = chefsById.get(cleanId);
  if (!target) {
    return { ok: false, status: 404, error: 'Chef account not found.' };
  }
  const statusStr = typeof params.accountStatus === 'string' ? params.accountStatus.trim() : '';
  if (!VALID_ACCOUNT_STATUSES.has(statusStr as ChefAccountStatus)) {
    return { ok: false, status: 400, error: 'Invalid account status. Use active, restricted, hidden, or blocked.' };
  }
  const nextStatus = statusStr as ChefAccountStatus;
  if (isProtectedAdminEmail(target.email) && nextStatus !== 'active') {
    return {
      ok: false,
      status: 403,
      error: 'Administrator accounts cannot be restricted, hidden, or blocked.',
    };
  }
  const cleanReason =
    typeof params.reason === 'string' ? params.reason.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
  const nowIso = new Date().toISOString();
  const updatedChef: Chef = {
    ...target,
    accountStatus: nextStatus === 'active' ? 'active' : nextStatus,
    moderationReason: nextStatus === 'active' ? undefined : cleanReason || undefined,
    moderatedAt: nextStatus === 'active' ? undefined : nowIso,
  };
  if (nextStatus === 'blocked') {
    markChefPresenceOnline(target, false);
  }
  saveDb(chefsDb.map((c) => (c.id === cleanId ? updatedChef : c)));
  return { ok: true, chef: enrichChefWithFollows(updatedChef) };
}

export function adminUpdateChefInDb(
  chefId: string,
  body: Record<string, unknown>
): { ok: true; chef: Chef } | { ok: false; status: number; error: string } {
  const cleanId = chefId.trim();
  const target = chefsById.get(cleanId);
  if (!target) {
    return { ok: false, status: 404, error: 'Chef account not found.' };
  }

  let nextEmail = target.email;
  if (typeof body.email === 'string') {
    const candidateEmail = normalizeEmail(body.email);
    if (candidateEmail && !isValidEmail(candidateEmail)) {
      return { ok: false, status: 400, error: 'Please enter a valid email address.' };
    }
    if (
      isProtectedAdminEmail(target.email) &&
      candidateEmail !== normalizeEmail(target.email)
    ) {
      return {
        ok: false,
        status: 403,
        error: 'Administrator account emails cannot be changed.',
      };
    }
    if (candidateEmail && candidateEmail !== normalizeEmail(target.email)) {
      const conflict = chefsByEmail.get(candidateEmail);
      if (conflict && conflict.id !== cleanId) {
        return { ok: false, status: 409, error: 'Another chef account already uses this email.' };
      }
    }
    nextEmail = candidateEmail;
  }

  const nextName =
    typeof body.name === 'string' && body.name.trim()
      ? body.name.replace(/\s+/g, ' ').trim().slice(0, 80)
      : target.name;
  if (nextName.length < 2) {
    return { ok: false, status: 400, error: 'Chef name must be at least 2 characters.' };
  }

  const nextPhone =
    typeof body.phone === 'string' ? body.phone.trim().slice(0, 30) : target.phone;
  const nextTitle =
    typeof body.title === 'string'
      ? body.title.replace(/\s+/g, ' ').trim().slice(0, 100) || target.title
      : target.title;
  const nextWorkplace =
    typeof body.currentWorkplace === 'string'
      ? body.currentWorkplace.replace(/\s+/g, ' ').trim().slice(0, 120) || target.currentWorkplace
      : target.currentWorkplace;
  const nextCity =
    typeof body.city === 'string'
      ? body.city.replace(/\s+/g, ' ').trim().slice(0, 60) || target.city
      : target.city;
  const nextCountry =
    typeof body.country === 'string'
      ? body.country.replace(/\s+/g, ' ').trim().slice(0, 60) || target.country
      : target.country;
  const nextBio =
    typeof body.bio === 'string'
      ? body.bio.replace(/\s+/g, ' ').trim().slice(0, 1200)
      : target.bio;
  const nextHeadline =
    body.headline !== undefined
      ? (typeof body.headline === 'string'
          ? body.headline.replace(/\s+/g, ' ').trim().slice(0, 140)
          : '') || undefined
      : target.headline;
  const nextAvailability =
    body.availability !== undefined
      ? (typeof body.availability === 'string'
          ? body.availability.replace(/\s+/g, ' ').trim().slice(0, 80)
          : '') || undefined
      : target.availability;
  const nextWebsiteUrl =
    body.websiteUrl !== undefined
      ? typeof body.websiteUrl === 'string' && body.websiteUrl.trim()
        ? sanitizeWebsiteUrl(body.websiteUrl)
        : undefined
      : target.websiteUrl;

  const expNum =
    body.experienceYears !== undefined ? Math.round(Number(body.experienceYears)) : target.experienceYears;
  const nextExperienceYears =
    Number.isFinite(expNum) && expNum >= 0 && expNum <= 60 ? expNum : target.experienceYears;

  const nextCuisines =
    body.cuisines !== undefined
      ? sanitizeBoundedStringList(body.cuisines, 12, 60)
      : target.cuisines;

  const nextVerified =
    typeof body.verified === 'boolean' ? body.verified : target.verified;

  let nextStatus = target.accountStatus || 'active';
  let nextReason = target.moderationReason;
  let nextModeratedAt = target.moderatedAt;
  if (typeof body.accountStatus === 'string') {
    const s = body.accountStatus.trim();
    if (!VALID_ACCOUNT_STATUSES.has(s as ChefAccountStatus)) {
      return { ok: false, status: 400, error: 'Invalid account status.' };
    }
    if (isProtectedAdminEmail(target.email) && s !== 'active') {
      return {
        ok: false,
        status: 403,
        error: 'Administrator accounts cannot be restricted, hidden, or blocked.',
      };
    }
    nextStatus = s as ChefAccountStatus;
    if (nextStatus === 'active') {
      nextReason = undefined;
      nextModeratedAt = undefined;
    } else {
      nextModeratedAt = new Date().toISOString();
      if (typeof body.moderationReason === 'string') {
        nextReason = body.moderationReason.replace(/\s+/g, ' ').trim().slice(0, 240) || undefined;
      }
    }
  }

  const updatedChef: Chef = {
    ...target,
    name: nextName,
    email: nextEmail,
    phone: nextPhone,
    title: nextTitle,
    currentWorkplace: nextWorkplace,
    city: nextCity,
    country: nextCountry,
    bio: nextBio,
    headline: nextHeadline,
    availability: nextAvailability,
    websiteUrl: nextWebsiteUrl,
    experienceYears: nextExperienceYears,
    cuisines: nextCuisines.length > 0 ? nextCuisines : ['International'],
    verified: nextVerified,
    accountStatus: nextStatus,
    moderationReason: nextReason,
    moderatedAt: nextModeratedAt,
  };

  if (nextStatus === 'blocked') {
    markChefPresenceOnline(target, false);
  }
  saveDb(chefsDb.map((c) => (c.id === cleanId ? updatedChef : c)));
  return { ok: true, chef: enrichChefWithFollows(updatedChef) };
}

export interface DeletedChefTargetMeta {
  id: string;
  firebaseUid?: string;
  email?: string;
}

export function adminDeleteChefInDb(
  chefId: string,
  hints?: { firebaseUid?: string; email?: string }
):
  | { ok: true; deletedId: string; deletedIds: string[]; deletedTarget: DeletedChefTargetMeta }
  | { ok: false; status: number; error: string } {
  const cleanId = chefId.trim();
  if (!cleanId) {
    return { ok: false, status: 400, error: 'Invalid chef ID.' };
  }
  const target =
    chefsById.get(cleanId) ||
    (typeof hints?.email === 'string' && hints.email.trim() ? findChefByEmail(hints.email) : undefined);
  const candidateEmail = target?.email || (typeof hints?.email === 'string' ? hints.email.trim() : '');
  const candidateUid =
    target?.firebaseUid || (typeof hints?.firebaseUid === 'string' ? hints.firebaseUid.trim() : '');
  const normalizedCandidateEmail = normalizeEmail(candidateEmail);

  if (isProtectedAdminEmail(candidateEmail)) {
    return {
      ok: false,
      status: 403,
      error: 'Administrator accounts cannot be deleted.',
    };
  }

  const removedIds = new Set<string>([cleanId]);
  const tombstones: DeletedChefTargetMeta[] = [
    {
      id: cleanId,
      firebaseUid: candidateUid || undefined,
      email: candidateEmail || undefined,
    },
  ];
  if (candidateUid) {
    const detId = `chef-g-${candidateUid.slice(0, 24)}`;
    removedIds.add(detId);
    tombstones.push({
      id: detId,
      firebaseUid: candidateUid,
      email: candidateEmail || undefined,
    });
  }

  // Also capture & remove any sibling duplicate rows sharing the same non-protected email or firebaseUid
  const nextDb = chefsDb.filter((c) => {
    const cEmail = normalizeEmail(c.email);
    if (cEmail && isProtectedAdminEmail(cEmail)) return true;
    const isMatch =
      removedIds.has(c.id) ||
      (candidateUid && c.firebaseUid === candidateUid) ||
      (normalizedCandidateEmail && cEmail === normalizedCandidateEmail);
    if (isMatch) {
      removedIds.add(c.id);
      tombstones.push({
        id: c.id,
        firebaseUid: c.firebaseUid || candidateUid || undefined,
        email: c.email || candidateEmail || undefined,
      });
      markChefPresenceOnline(c, false);
      return false;
    }
    return true;
  });

  recordDeletedChefTombstones(tombstones);
  if (!target) {
    markChefPresenceOnline({ id: cleanId }, false);
  }

  cleanupFollowStoreForDeletedChefs(removedIds);
  if (nextDb.length !== chefsDb.length) {
    saveDb(nextDb, { immediate: true });
  } else {
    invalidateReadCache();
  }

  return {
    ok: true,
    deletedId: cleanId,
    deletedIds: Array.from(removedIds),
    deletedTarget: {
      id: cleanId,
      firebaseUid: candidateUid || undefined,
      email: candidateEmail || undefined,
    },
  };
}

export function adminBulkDeleteChefsInDb(
  chefIds: string[],
  hintsById?: Record<string, { firebaseUid?: string; email?: string }>
): {
  ok: true;
  deletedIds: string[];
  deletedTargets: DeletedChefTargetMeta[];
  skippedProtectedIds: string[];
  notFoundIds: string[];
  deletedCount: number;
} {
  const uniqueIds = Array.from(
    new Set(
      chefIds
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter((id) => id.length > 0)
    )
  ).slice(0, 500);

  const deletedSet = new Set<string>();
  const deletedUids = new Set<string>();
  const deletedEmails = new Set<string>();
  const deletedTargets: DeletedChefTargetMeta[] = [];
  const skippedProtectedIds: string[] = [];
  const notFoundIds: string[] = [];

  for (const id of uniqueIds) {
    const hint = hintsById?.[id];
    const target =
      chefsById.get(id) ||
      (typeof hint?.email === 'string' && hint.email.trim() ? findChefByEmail(hint.email) : undefined);
    const candidateEmail =
      target?.email || (typeof hint?.email === 'string' ? hint.email.trim() : '');
    const candidateUid =
      target?.firebaseUid || (typeof hint?.firebaseUid === 'string' ? hint.firebaseUid.trim() : '');
    const normalizedEmail = normalizeEmail(candidateEmail);

    if (isProtectedAdminEmail(candidateEmail)) {
      skippedProtectedIds.push(id);
      continue;
    }

    if (target) {
      markChefPresenceOnline(target, false);
    } else {
      markChefPresenceOnline({ id }, false);
      notFoundIds.push(id);
    }

    deletedSet.add(id);
    if (candidateUid) {
      deletedUids.add(candidateUid);
      deletedSet.add(`chef-g-${candidateUid.slice(0, 24)}`);
    }
    if (normalizedEmail) {
      deletedEmails.add(normalizedEmail);
    }
    deletedTargets.push({
      id,
      firebaseUid: candidateUid || undefined,
      email: candidateEmail || undefined,
    });
  }

  let nextDb = chefsDb;
  if (deletedTargets.length > 0) {
    nextDb = chefsDb.filter((c) => {
      const cEmail = normalizeEmail(c.email);
      if (cEmail && isProtectedAdminEmail(cEmail)) return true;
      const isMatch =
        deletedSet.has(c.id) ||
        (c.firebaseUid && deletedUids.has(c.firebaseUid)) ||
        (cEmail && deletedEmails.has(cEmail));
      if (isMatch) {
        if (!deletedSet.has(c.id)) {
          deletedSet.add(c.id);
          deletedTargets.push({
            id: c.id,
            firebaseUid: c.firebaseUid || undefined,
            email: c.email || undefined,
          });
        }
        markChefPresenceOnline(c, false);
        return false;
      }
      return true;
    });
    recordDeletedChefTombstones(deletedTargets);
    cleanupFollowStoreForDeletedChefs(deletedSet);
    if (nextDb.length !== chefsDb.length) {
      saveDb(nextDb, { immediate: true });
    } else {
      invalidateReadCache();
    }
  }

  const deletedIds = Array.from(deletedSet);
  return {
    ok: true,
    deletedIds,
    deletedTargets,
    skippedProtectedIds,
    notFoundIds,
    deletedCount: deletedIds.length,
  };
}

export function syncDeletedChefTombstonesFromCloud(
  items: Array<{ id?: string; firebaseUid?: string; email?: string }>
): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  const normalized: Array<{ id?: string; firebaseUid?: string; email?: string }> = [];
  for (const raw of items.slice(0, 1000)) {
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const firebaseUid = typeof raw.firebaseUid === 'string' ? raw.firebaseUid.trim() : '';
    const email = normalizeEmail(raw.email);
    if (email && isProtectedAdminEmail(email)) continue;
    if (id || firebaseUid || email) {
      normalized.push({ id: id || undefined, firebaseUid: firebaseUid || undefined, email: email || undefined });
    }
  }
  if (normalized.length === 0) return 0;
  recordDeletedChefTombstones(normalized);
  const removedIds = new Set<string>();
  const nextDb = chefsDb.filter((c) => {
    if (isChefDeletedTombstone(c.id, c.email, c.firebaseUid)) {
      removedIds.add(c.id);
      return false;
    }
    return true;
  });
  if (removedIds.size > 0) {
    cleanupFollowStoreForDeletedChefs(removedIds);
    saveDb(nextDb, { immediate: true });
  }
  return removedIds.size;
}

let lastFirestoreTombstoneSyncMs = 0;
let firestoreTombstoneSyncInFlight: Promise<{ purgedCount: number }> | null = null;

export async function syncDeletedChefsFromFirestoreRest(
  idToken?: string
): Promise<{ purgedCount: number }> {
  const cleanToken = typeof idToken === 'string' ? idToken.trim() : '';
  if (!FIREBASE_PROJECT_ID || cleanToken.length < 40 || cleanToken.length > 8192) {
    return { purgedCount: 0 };
  }
  const now = Date.now();
  if (now - lastFirestoreTombstoneSyncMs < 8_000) {
    return { purgedCount: 0 };
  }
  if (firestoreTombstoneSyncInFlight) {
    return firestoreTombstoneSyncInFlight;
  }

  firestoreTombstoneSyncInFlight = (async () => {
    try {
      const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        FIREBASE_PROJECT_ID
      )}/databases/${encodeURIComponent(FIREBASE_DATABASE_ID)}/documents/deletedChefs`;
      const items: Array<{ id?: string; firebaseUid?: string }> = [];
      let pageToken = '';
      for (let page = 0; page < 4; page++) {
        const qs = new URLSearchParams({ pageSize: '500' });
        if (pageToken) qs.set('pageToken', pageToken);
        const res = await fetch(`${baseUrl}?${qs.toString()}`, {
          headers: {
            Authorization: `Bearer ${cleanToken}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) break;
        const body = (await res.json()) as {
          documents?: Array<FirestoreRestDocument & { name?: string }>;
          nextPageToken?: string;
        };
        const docs = Array.isArray(body.documents) ? body.documents : [];
        for (const docItem of docs) {
          const fields = docItem.fields;
          if (!readFsBool(fields, 'isDeleted')) continue;
          const docId = typeof docItem.name === 'string' ? docItem.name.split('/').pop() || '' : '';
          const id = readFsString(fields, 'id') || docId;
          const firebaseUid = readFsString(fields, 'firebaseUid');
          if (id || firebaseUid) {
            items.push({
              id: id || undefined,
              firebaseUid: firebaseUid || undefined,
            });
          }
        }
        if (!body.nextPageToken || docs.length < 500) break;
        pageToken = body.nextPageToken;
      }
      lastFirestoreTombstoneSyncMs = Date.now();
      const purgedCount = items.length > 0 ? syncDeletedChefTombstonesFromCloud(items) : 0;
      return { purgedCount };
    } catch {
      return { purgedCount: 0 };
    } finally {
      firestoreTombstoneSyncInFlight = null;
    }
  })();

  return firestoreTombstoneSyncInFlight;
}

export function isValidE2EEPublicKeyJwk(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600) return false;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return (
      parsed.kty === 'EC' &&
      parsed.crv === 'P-256' &&
      typeof parsed.x === 'string' &&
      parsed.x.length >= 20 &&
      typeof parsed.y === 'string' &&
      parsed.y.length >= 20 &&
      parsed.d === undefined
    );
  } catch {
    return false;
  }
}

export function saveChefE2EEPublicKeyInDb(chefId: string, publicKeyJwk: string): Chef | null {
  if (!isValidE2EEPublicKeyJwk(publicKeyJwk)) return null;
  const target = chefsById.get(chefId);
  if (!target) return null;
  const cleanKey = publicKeyJwk.trim();
  if (target.e2eePublicKey === cleanKey) {
    return enrichChefWithFollows(target);
  }
  const updatedChef: Chef = { ...target, e2eePublicKey: cleanKey };
  saveDb(chefsDb.map((c) => (c.id === chefId ? updatedChef : c)));
  return enrichChefWithFollows(updatedChef);
}

export function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

export function sanitizeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/src/assets/images/')) {
    return LEGACY_AVATAR_UPGRADES[trimmed] || DEFAULT_CHEF_AVATAR;
  }
  if (/^\/(?:api\/(?:chefs\/avatar|feed\/media)|assets\/aistudio)\/[a-zA-Z0-9._-]+$/.test(trimmed) && trimmed.length <= 240) {
    return trimmed;
  }
  const compactData = trimmed.replace(/\s+/g, '');
  if (/^data:image\/[a-z0-9.+-]+(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/=]+$/i.test(compactData)) {
    if (compactData.length <= 6_000_000) return compactData;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isPrivateHost =
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(host);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      !isPrivateHost &&
      trimmed.length <= 700
    ) {
      return upgradeImageUrlToHd(trimmed);
    }
  } catch {
    // ignore malformed URLs
  }
  return null;
}

export function sanitizeWebsiteUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

export function sanitizeChefVideoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return undefined;
  if (/^\/api\/chefs\/video\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

function sanitizeBoundedStringList(raw: unknown, maxItems: number, maxItemLen: number): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
    ? raw.split(',')
    : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const clean = item.replace(/\s+/g, ' ').trim().slice(0, maxItemLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

const CHEF_AVATAR_DIR = path.resolve(getDataDir(), 'chef-avatars');
const CHEF_VIDEO_DIR = path.resolve(getDataDir(), 'chef-videos');
const ALLOWED_VIDEO_MIME_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-m4v': '.mp4',
  'video/3gpp': '.mp4',
  'video/ogg': '.mp4',
};

export function persistChefAvatarDataUrl(chefId: string, dataUrl: string): string {
  const compact = dataUrl.replace(/\s+/g, '');
  const match = /^data:image\/([a-z0-9.+-]+)(?:;charset=[^;,]+)?;base64,([A-Za-z0-9+/=]+)$/i.exec(
    compact
  );
  if (!match) return dataUrl;
  // Keep portraits inline in JSON & Firestore (up to 650KB on serverless, 500KB local) so they NEVER disappear across container restarts
  const maxInlineAvatarLen = IS_SERVERLESS ? 650_000 : 500_000;
  if (compact.length <= maxInlineAvatarLen) {
    return compact;
  }
  const rawSubtype = match[1].toLowerCase();
  const ext =
    rawSubtype === 'png'
      ? '.png'
      : rawSubtype === 'webp'
      ? '.webp'
      : rawSubtype === 'gif'
      ? '.gif'
      : '.jpg';
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length < 64 || buf.length > 5 * 1024 * 1024) return compact;

  const safeChefSlug = chefId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'chef';
  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
  const filename = `avatar-${safeChefSlug}-${hash}${ext}`;

  try {
    if (!fs.existsSync(CHEF_AVATAR_DIR)) {
      fs.mkdirSync(CHEF_AVATAR_DIR, { recursive: true });
    }
    const targetPath = path.resolve(CHEF_AVATAR_DIR, filename);
    if (!targetPath.startsWith(CHEF_AVATAR_DIR + path.sep)) {
      return dataUrl;
    }
    if (!fs.existsSync(targetPath)) {
      fs.writeFileSync(targetPath, buf);
    }
    return `/api/chefs/avatar/${filename}`;
  } catch (err) {
    console.warn('[ChefStore] Could not write avatar file to disk, keeping inline data URL:', err);
    return dataUrl;
  }
}

export function resolveChefAvatarFile(
  filename: string
): { filePath: string; contentType: string } | null {
  if (!/^avatar-[a-zA-Z0-9._-]+\.(jpg|jpeg|png|webp|gif)$/.test(filename)) {
    return null;
  }
  const target = path.resolve(CHEF_AVATAR_DIR, filename);
  if (!target.startsWith(CHEF_AVATAR_DIR + path.sep) || !fs.existsSync(target)) {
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

export function saveUploadedChefVideo(params: {
  chefId: string;
  buffer: Buffer;
  contentType: string;
  durationSec: number;
  context?: 'profile' | 'feed' | 'story';
}): { ok: true; videoUrl: string; durationSec: number } | { ok: false; status: number; error: string } {
  const { chefId, buffer, contentType, durationSec, context = 'profile' } = params;
  const maxDurationSec = context === 'profile' ? 120 : 180;
  const normalizedDuration =
    Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 15;
  if (normalizedDuration > maxDurationSec) {
    return {
      ok: false,
      status: 400,
      error:
        context === 'profile'
          ? 'Video must be under 2 minutes (120 seconds maximum). Please trim your video and try again.'
          : 'Video must be under 3 minutes (180 seconds maximum). Please trim your video and try again.',
    };
  }
  if (!Buffer.isBuffer(buffer) || buffer.length < 256) {
    return { ok: false, status: 400, error: 'Uploaded video file is empty or invalid.' };
  }
  if (buffer.length > 35 * 1024 * 1024) {
    return { ok: false, status: 413, error: 'Video file must be 35 MB or smaller.' };
  }
  const cleanMime = contentType.split(';')[0].trim().toLowerCase();
  const ext = ALLOWED_VIDEO_MIME_EXT[cleanMime] || '.mp4';
  const safeChefSlug = chefId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'chef';
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  const filename = `vid-${safeChefSlug}-${Date.now()}-${hash}${ext}`;

  if (!fs.existsSync(CHEF_VIDEO_DIR)) {
    fs.mkdirSync(CHEF_VIDEO_DIR, { recursive: true });
  }
  const targetPath = path.resolve(CHEF_VIDEO_DIR, filename);
  if (!targetPath.startsWith(CHEF_VIDEO_DIR + path.sep)) {
    return { ok: false, status: 400, error: 'Invalid video filename.' };
  }
  fs.writeFileSync(targetPath, buffer);
  return {
    ok: true,
    videoUrl: `/api/chefs/video/${filename}`,
    durationSec: Math.max(1, Math.min(maxDurationSec, normalizedDuration)),
  };
}

export function resolveChefVideoFile(filename: string): { filePath: string; contentType: string } | null {
  if (!/^vid-[a-zA-Z0-9._-]+\.(mp4|webm|mov)$/.test(filename)) {
    return null;
  }
  const target = path.resolve(CHEF_VIDEO_DIR, filename);
  if (!target.startsWith(CHEF_VIDEO_DIR + path.sep) || !fs.existsSync(target)) {
    return null;
  }
  const ext = path.extname(filename).toLowerCase();
  const contentType =
    ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : 'video/mp4';
  return { filePath: target, contentType };
}

export interface ValidatedRegistrationInput {
  name: string;
  phone: string;
  email: string;
  currentWorkplace: string;
  title: string;
  city: string;
  country: string;
  experienceYears: number;
  cuisines: string[];
  avatar: string;
  bio: string;
}

export function validateRegistrationPayload(
  body: Record<string, unknown>
): { ok: true; data: ValidatedRegistrationInput } | { ok: false; error: string } {
  const name = typeof body.fullName === 'string' ? body.fullName.replace(/\s+/g, ' ').trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.replace(/\s+/g, ' ').trim().slice(0, 30) : '';
  const email = normalizeEmail(body.email);
  const currentWorkplace =
    typeof body.workplace === 'string' && body.workplace.trim()
      ? body.workplace.replace(/\s+/g, ' ').trim().slice(0, 120)
      : 'Independent Kitchen';
  const title =
    typeof body.title === 'string' && body.title.trim()
      ? body.title.replace(/\s+/g, ' ').trim().slice(0, 100)
      : 'Chef';
  const city =
    typeof body.city === 'string' && body.city.trim()
      ? body.city.replace(/\s+/g, ' ').trim().slice(0, 60)
      : 'Global';
  const country =
    typeof body.country === 'string' && body.country.trim()
      ? body.country.replace(/\s+/g, ' ').trim().slice(0, 60)
      : 'International';
  const rawExp =
    body.experienceYears === '' || body.experienceYears === null || body.experienceYears === undefined
      ? 0
      : Number(body.experienceYears);
  const experienceYears =
    Number.isFinite(rawExp) && rawExp >= 0 && rawExp <= 60 ? Math.round(rawExp) : 0;
  const rawCuisines = Array.isArray(body.cuisines)
    ? body.cuisines.filter((v): v is string => typeof v === 'string').join(',')
    : typeof body.cuisines === 'string'
    ? body.cuisines
    : '';
  const rawBio = typeof body.bio === 'string' ? body.bio.replace(/\s+/g, ' ').trim() : '';
  const avatar = sanitizeAvatarUrl(body.avatar) || '';

  if (name.length < 2 || name.length > 80 || !/[A-Za-z\u00C0-\u024F\u0600-\u06FF]/.test(name)) {
    return { ok: false, error: 'Please enter your name (at least 2 letters).' };
  }

  if (phone) {
    const digitsOnly = phone.replace(/\D/g, '');
    if (!/^[+\d\s().-]+$/.test(phone) || digitsOnly.length < 7 || digitsOnly.length > 15) {
      return {
        ok: false,
        error: 'Please enter a valid phone number (7 to 15 digits).',
      };
    }
  }

  if (!isValidEmail(email)) {
    return { ok: false, error: 'Please enter a valid email address (e.g. chef@kitchen.com).' };
  }

  const parsedCuisines = rawCuisines
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);
  const cuisines = parsedCuisines.length > 0 ? parsedCuisines : ['International'];

  return {
    ok: true,
    data: {
      name,
      phone,
      email,
      currentWorkplace,
      title,
      city,
      country,
      experienceYears,
      cuisines,
      avatar,
      bio: rawBio.slice(0, 1200) || `Chef ${name} on Chefsbook.`,
    },
  };
}

interface PendingOtpRecord {
  purpose: 'login' | 'register';
  email: string;
  otpSalt: string;
  otpHash: Buffer;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
  registrationData?: ValidatedRegistrationInput;
}

const pendingOtps = new Map<string, PendingOtpRecord>();

function hashOtp(salt: string, otp: string): Buffer {
  return crypto.createHmac('sha256', SESSION_SECRET).update(`${salt}:${otp}`).digest();
}

function cleanEnvVal(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^["']|["']$/g, '').trim();
}

function inferSmtpHostFromEmail(user: string): string {
  const lower = user.toLowerCase();
  if (lower.endsWith('@gmail.com') || lower.endsWith('@googlemail.com')) return 'smtp.gmail.com';
  if (lower.endsWith('@outlook.com') || lower.endsWith('@hotmail.com') || lower.endsWith('@live.com')) {
    return 'smtp-mail.outlook.com';
  }
  if (lower.endsWith('@yahoo.com')) return 'smtp.mail.yahoo.com';
  if (lower.endsWith('@icloud.com') || lower.endsWith('@me.com')) return 'smtp.mail.me.com';
  if (lower.endsWith('@zoho.com')) return 'smtp.zoho.com';
  return '';
}

function formatSenderAddress(rawFrom: string, fallbackName = 'Chefsbook'): string {
  const clean = rawFrom.trim();
  if (!clean) return '';
  // Already in "Name <email@domain>" format
  if (/<[^<>\s]+@[^<>\s]+\.[^<>\s]+>/.test(clean)) return clean;
  // Bare email address like "noreply@chefsbook.co"
  if (/^[^\s<>]+@[^\s<>]+\.[^\s<>]+$/.test(clean)) {
    const safeName = fallbackName.replace(/[<>"]/g, '').trim() || 'Chefsbook';
    return `${safeName} <${clean}>`;
  }
  return '';
}

const DEFAULT_RESEND_FROM_EMAIL = 'noreply@chefsbook.co';
const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
]);

let lastOtpErrorCode: string | null = null;

function extractEmailDomain(addr: string): string {
  const angleMatch = addr.match(/<[^<>\s]+@([^<>\s]+)>/);
  const raw = angleMatch ? angleMatch[1] : addr.includes('@') ? addr.split('@')[1] : '';
  return raw.trim().toLowerCase().replace(/[>"'\s].*$/, '');
}

function isCustomDomainSender(addr: string): boolean {
  const domain = extractEmailDomain(addr);
  return Boolean(domain && domain.includes('.') && !FREE_WEBMAIL_DOMAINS.has(domain));
}

function getSmtpConfig() {
  const resendApiKey = cleanEnvVal(process.env.RESEND_API_KEY)
    .replace(/^Bearer\s+/i, '')
    .trim();
  const user =
    cleanEnvVal(process.env.SMTP_USER) ||
    cleanEnvVal(process.env.GMAIL_USER) ||
    cleanEnvVal(process.env.EMAIL_USER) ||
    cleanEnvVal(process.env.MAIL_USER);
  const rawHost = cleanEnvVal(process.env.SMTP_HOST) || cleanEnvVal(process.env.EMAIL_HOST);
  const host = rawHost || inferSmtpHostFromEmail(user);
  const port = Number(cleanEnvVal(process.env.SMTP_PORT)) || 587;
  const rawPass =
    cleanEnvVal(process.env.SMTP_PASS) ||
    cleanEnvVal(process.env.GMAIL_APP_PASSWORD) ||
    cleanEnvVal(process.env.GMAIL_PASS) ||
    cleanEnvVal(process.env.EMAIL_PASS) ||
    cleanEnvVal(process.env.MAIL_PASS);
  const pass =
    host.toLowerCase().includes('gmail') && rawPass
      ? rawPass.replace(/[\s-]+/g, '')
      : rawPass;

  const rawSmtpFrom = cleanEnvVal(process.env.SMTP_FROM);
  const rawResendFrom = cleanEnvVal(process.env.RESEND_FROM);
  // If SMTP_FROM is a display-only name like "Chefsbook" (no @), reuse it as the display name!
  const displayName =
    rawSmtpFrom && !rawSmtpFrom.includes('@')
      ? rawSmtpFrom.replace(/[<>"]/g, '').trim() || 'Chefsbook'
      : 'Chefsbook';

  const formattedResendFrom = formatSenderAddress(rawResendFrom, displayName);
  const formattedSmtpFrom = formatSenderAddress(rawSmtpFrom, displayName);
  const verifiedDefaultResendFrom = `${displayName} <${DEFAULT_RESEND_FROM_EMAIL}>`;

  // Never fall back to @gmail.com / free webmail for Resend, which rejects unverified domains with HTTP 403.
  const resendFrom =
    (formattedResendFrom && isCustomDomainSender(formattedResendFrom) ? formattedResendFrom : '') ||
    (formattedSmtpFrom && isCustomDomainSender(formattedSmtpFrom) ? formattedSmtpFrom : '') ||
    (user && isCustomDomainSender(user) ? `${displayName} <${user}>` : '') ||
    verifiedDefaultResendFrom;

  const smtpFrom =
    formattedSmtpFrom ||
    (user ? `${displayName} <${user}>` : formattedResendFrom) ||
    verifiedDefaultResendFrom;

  return {
    resendApiKey,
    host,
    port,
    user,
    pass,
    from: smtpFrom,
    resendFrom,
    verifiedDefaultResendFrom,
    smtpFrom,
  };
}

class OtpDeliveryError extends Error {
  status: number;
  constructor(publicMessage: string, status = 502) {
    super(publicMessage);
    this.name = 'OtpDeliveryError';
    this.status = status;
  }
}

function hasSmtpConfigured(): boolean {
  const cfg = getSmtpConfig();
  return Boolean(cfg.resendApiKey || (cfg.host && cfg.user && cfg.pass));
}

export function getSmtpDiagnostics() {
  const cfg = getSmtpConfig();
  const isGmail = cfg.host.toLowerCase().includes('gmail');
  return {
    configured: Boolean(cfg.resendApiKey || (cfg.host && cfg.user && cfg.pass)),
    provider: cfg.resendApiKey ? 'resend' : cfg.host && cfg.user && cfg.pass ? 'smtp' : 'unconfigured',
    resendKeySet: Boolean(cfg.resendApiKey),
    resendFromValid: Boolean(cfg.resendApiKey && isCustomDomainSender(cfg.resendFrom)),
    resendFromDomain: extractEmailDomain(cfg.resendFrom) || null,
    host: cfg.host || null,
    port: cfg.port,
    userSet: Boolean(cfg.user),
    userDomain: cfg.user.includes('@') ? cfg.user.split('@')[1] : null,
    passLength: cfg.pass.length,
    isGmail,
    looksLikeGmailAppPassword: isGmail ? /^[a-z]{16}$/i.test(cfg.pass) : null,
    lastErrorCode: lastOtpErrorCode,
  };
}

export async function sendTransactionalOtpEmail(params: {
  toEmail: string;
  otp: string;
  actionLabel: string;
  subjectPrefix?: string;
}): Promise<{
  deliveryMode: 'smtp';
}> {
  const {
    toEmail,
    otp,
    actionLabel,
    subjectPrefix = 'Chefsbook Verification Code',
  } = params;

  const domainCheck = await verifyDeliverableEmailDomain(toEmail);
  if (!domainCheck.ok) {
    throw new OtpDeliveryError(domainCheck.error, 400);
  }

  const {
    resendApiKey,
    host,
    port,
    user,
    pass,
    smtpFrom,
    resendFrom,
    verifiedDefaultResendFrom,
  } = getSmtpConfig();

  const textBody = `Your one-time verification code to ${actionLabel} is: ${otp}\n\nThis code expires in 10 minutes. If you did not request this code, please ignore this email.`;
  const htmlBody = `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;">
        <h2 style="margin:0 0 8px;color:#0f172a;">Chefsbook</h2>
        <p style="color:#475569;font-size:14px;">Use this verification code to ${actionLabel}:</p>
        <div style="margin:20px 0;padding:16px;background:#fff5ee;border:1px solid #fed7aa;border-radius:8px;text-align:center;font-size:28px;font-weight:700;letter-spacing:6px;color:#c85814;">${otp}</div>
        <p style="color:#64748b;font-size:12px;">Valid for 10 minutes.</p>
      </div>`;

  // 1. Send via Resend HTTPS API if RESEND_API_KEY is configured
  if (resendApiKey) {
    const candidates =
      resendFrom.toLowerCase() === verifiedDefaultResendFrom.toLowerCase()
        ? [resendFrom]
        : [resendFrom, verifiedDefaultResendFrom];

    for (let i = 0; i < candidates.length; i += 1) {
      const fromAddr = candidates[i];
      try {
        const resendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({
            from: fromAddr,
            to: [toEmail],
            subject: `${subjectPrefix}: ${otp}`,
            text: textBody,
            html: htmlBody,
          }),
        });
        if (resendRes.ok) {
          lastOtpErrorCode = null;
          return { deliveryMode: 'smtp' };
        }
        const errText = await resendRes.text().catch(() => '');
        const lowerErr = errText.toLowerCase();
        const isSenderIssue =
          (resendRes.status === 403 || resendRes.status === 422) &&
          (lowerErr.includes('domain') || lowerErr.includes('from') || lowerErr.includes('verify'));
        lastOtpErrorCode = isSenderIssue
          ? `resend_${resendRes.status}_sender`
          : `resend_${resendRes.status}`;
        console.error(
          '[Resend OTP Error]',
          resendRes.status,
          `fromDomain=${extractEmailDomain(fromAddr)}`,
          errText.slice(0, 180)
        );
        if (!isSenderIssue) break;
      } catch (err) {
        lastOtpErrorCode = 'resend_network';
        console.error('[Resend OTP Error]', err instanceof Error ? err.message : err);
        break;
      }
    }

    if (!host || !user || !pass) {
      throw new OtpDeliveryError(
        'Email verification is temporarily unavailable. Please use Continue with Google above or try again shortly.',
        503
      );
    }
  }

  // 2. Require valid SMTP configuration when Resend is not set
  if (!host || !user || !pass) {
    lastOtpErrorCode = 'unconfigured';
    console.error(
      '[SMTP OTP Error] Missing email provider config (SMTP_HOST/SMTP_USER/SMTP_PASS or RESEND_API_KEY).'
    );
    throw new OtpDeliveryError(
      'Email verification is temporarily unavailable. Please use Continue with Google above or try again shortly.',
      503
    );
  }

  // 3. Deliver real transactional OTP email directly to inbox via SMTP
  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: port === 587,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      auth: { user, pass },
    });

    await transporter.sendMail({
      from: smtpFrom,
      to: toEmail,
      subject: `${subjectPrefix}: ${otp}`,
      text: textBody,
      html: htmlBody,
    });

    lastOtpErrorCode = null;
    return { deliveryMode: 'smtp' };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'SMTP delivery failed';
    const isBadLogin =
      rawMsg.includes('535') || rawMsg.includes('Username and Password');
    const isGmail = host.toLowerCase().includes('gmail');
    const looksLikeAppPass = /^[a-z]{16}$/i.test(pass);
    const smtpCode = isBadLogin ? 'smtp_535' : 'smtp_error';
    lastOtpErrorCode = resendApiKey && lastOtpErrorCode ? `${lastOtpErrorCode}+${smtpCode}` : smtpCode;
    if (isBadLogin && isGmail) {
      console.error(
        `[SMTP OTP Error] Gmail rejected credentials (appPasswordFormat=${looksLikeAppPass}, passLength=${pass.length}). Update SMTP_PASS with a fresh 16-letter Google App Password.`
      );
    } else {
      console.error('[SMTP OTP Error]', rawMsg);
    }
    throw new OtpDeliveryError(
      'Email verification is temporarily unavailable. Please use Continue with Google above or try again shortly.',
      isBadLogin ? 503 : 502
    );
  }
}

async function deliverOtpEmail(
  toEmail: string,
  otp: string,
  purpose: 'login' | 'register'
) {
  const actionLabel =
    purpose === 'register'
      ? 'complete your Chefsbook chef account registration'
      : 'sign in to Chefsbook';
  return sendTransactionalOtpEmail({
    toEmail,
    otp,
    actionLabel,
    subjectPrefix: 'Your Chefsbook Verification Code',
  });
}

const usedOtpSalts = new Set<string>();

interface SignedOtpChallenge {
  purpose: 'login' | 'register';
  email: string;
  otpSalt: string;
  otpHashHex: string;
  expiresAt: number;
  registrationData?: Omit<ValidatedRegistrationInput, 'avatar'> & { avatar?: string };
}

function createOtpChallengeToken(record: PendingOtpRecord): string {
  // Keep serverless OTP token compact (omit large base64 avatars in the challenge token if huge)
  const regPayload = record.registrationData
    ? {
        ...record.registrationData,
        avatar:
          record.registrationData.avatar.length <= 250_000
            ? record.registrationData.avatar
            : DEFAULT_CHEF_AVATAR,
      }
    : undefined;
  const challenge: SignedOtpChallenge = {
    purpose: record.purpose,
    email: record.email,
    otpSalt: record.otpSalt,
    otpHashHex: record.otpHash.toString('hex'),
    expiresAt: record.expiresAt,
    registrationData: regPayload,
  };
  const payload = Buffer.from(JSON.stringify(challenge)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`otp:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyOtpChallengeToken(token: unknown): PendingOtpRecord | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`otp:${payload}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as Partial<SignedOtpChallenge>;
    if (
      (parsed.purpose !== 'login' && parsed.purpose !== 'register') ||
      typeof parsed.email !== 'string' ||
      typeof parsed.otpSalt !== 'string' ||
      typeof parsed.otpHashHex !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return null;
    }
    return {
      purpose: parsed.purpose,
      email: parsed.email,
      otpSalt: parsed.otpSalt,
      otpHash: Buffer.from(parsed.otpHashHex, 'hex'),
      expiresAt: parsed.expiresAt,
      lastSentAt: Date.now(),
      attempts: 0,
      registrationData: parsed.registrationData
        ? {
            ...parsed.registrationData,
            avatar: parsed.registrationData.avatar || DEFAULT_CHEF_AVATAR,
          }
        : undefined,
    };
  } catch {
    return null;
  }
}

export async function issueEmailOtp(params: {
  purpose: 'login' | 'register';
  body: Record<string, unknown>;
}): Promise<
  | {
      ok: true;
      email: string;
      expiresInSeconds: number;
      deliveryMode: 'smtp';
      otpToken: string;
    }
  | { ok: false; status: number; error: string }
> {
  const email = normalizeEmail(params.body.email);
  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Please enter a valid email address.' };
  }
  const domainCheck = await verifyDeliverableEmailDomain(email);
  if (!domainCheck.ok) {
    return { ok: false, status: 400, error: domainCheck.error };
  }

  const key = `${params.purpose}:${email}`;
  const existingOtp = pendingOtps.get(key);
  if (existingOtp && Date.now() - existingOtp.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existingOtp.lastSentAt)) / 1000);
    return {
      ok: false,
      status: 429,
      error: `Please wait ${waitSec}s before requesting another OTP for ${email}.`,
    };
  }

  let registrationData: ValidatedRegistrationInput | undefined;
  const existingChef = findChefByEmail(email);

  if (params.purpose === 'register') {
    if (existingChef) {
      return {
        ok: false,
        status: 409,
        error: 'An account with this email already exists. Please switch to Chef Sign In (OTP).',
      };
    }
    const validation = validateRegistrationPayload(params.body);
    if (!validation.ok) {
      return { ok: false, status: 400, error: validation.error };
    }
    registrationData = validation.data;
  } else if (!existingChef) {
    return {
      ok: false,
      status: 404,
      error:
        'No registered chef account found for this email. Please complete the full Join as a Chef registration form first.',
    };
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpSalt = crypto.randomBytes(16).toString('hex');
  const otpHash = hashOtp(otpSalt, otp);

  const record: PendingOtpRecord = {
    purpose: params.purpose,
    email,
    otpSalt,
    otpHash,
    expiresAt: Date.now() + OTP_TTL_MS,
    lastSentAt: Date.now(),
    attempts: 0,
    registrationData,
  };
  pendingOtps.set(key, record);
  const otpToken = createOtpChallengeToken(record);

  try {
    const delivery = await deliverOtpEmail(email, otp, params.purpose);
    return {
      ok: true,
      email,
      expiresInSeconds: OTP_TTL_MS / 1000,
      deliveryMode: delivery.deliveryMode,
      otpToken,
    };
  } catch (err) {
    pendingOtps.delete(key);
    if (err instanceof OtpDeliveryError) {
      return {
        ok: false,
        status: err.status,
        error: err.message,
      };
    }
    const errMsg = err instanceof Error ? err.message : 'Failed to send verification email.';
    console.error('[OTP Issue Error]', errMsg);
    return {
      ok: false,
      status: 502,
      error: 'Email verification is temporarily unavailable. Please use Continue with Google above or try again shortly.',
    };
  }
}

export function createSessionToken(
  chef: Chef,
  rememberFor30Days = false
): { token: string; exp: number; remembered: boolean } {
  const remembered = Boolean(rememberFor30Days);
  const exp = Date.now() + (remembered ? REMEMBER_SESSION_TTL_MS : SESSION_TTL_MS);
  // Never replace a custom base64 portrait with DEFAULT_CHEF_AVATAR in the session token
  const compactAvatar =
    chef.avatar && !chef.avatar.startsWith('data:') && chef.avatar.length <= 320
      ? chef.avatar
      : '';
  const profileCompleted = isChefProfileComplete(chef);
  const payload = Buffer.from(
    JSON.stringify({
      chefId: chef.id,
      email: chef.email,
      name: chef.name,
      phone: chef.phone || '',
      title: chef.title,
      workplace: chef.currentWorkplace,
      city: chef.city,
      country: chef.country,
      avatar: compactAvatar,
      cuisines: chef.cuisines.slice(0, 6),
      expYears: chef.experienceYears,
      verified: chef.verified,
      profileCompleted,
      exp,
      remembered,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, exp, remembered };
}

export function verifySessionTokenWithMeta(
  token: string
): { chef: Chef; exp: number; remembered: boolean } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      chefId?: string;
      email?: string;
      name?: string;
      phone?: string;
      title?: string;
      workplace?: string;
      city?: string;
      country?: string;
      avatar?: string;
      cuisines?: string[];
      expYears?: number;
      verified?: boolean;
      profileCompleted?: boolean;
      exp?: number;
      remembered?: boolean;
    };
    if (!parsed.chefId || !parsed.exp || Date.now() > parsed.exp) return null;
    if (isChefDeletedTombstone(parsed.chefId, parsed.email)) {
      return null;
    }
    const found = findChefById(parsed.chefId) || (parsed.email ? findChefByEmail(parsed.email) : undefined);
    if (found) {
      if (isChefBlocked(found.id, found.email)) {
        return null;
      }
      const normalizedChef: Chef = enrichChefWithFollows({
        ...found,
        profileCompleted: isChefProfileComplete(found),
      });
      return { chef: normalizedChef, exp: parsed.exp, remembered: Boolean(parsed.remembered) };
    }
    // Serverless cold-start fallback: reconstruct verified Chef from HMAC-signed session token
    if (parsed.email && parsed.name) {
      const nowIso = new Date().toISOString();
      const restoredCompleted = parsed.profileCompleted !== false;
      const restoredChef: Chef = {
        id: parsed.chefId,
        name: parsed.name,
        email: parsed.email,
        phone: parsed.phone || '',
        currentWorkplace: parsed.workplace || (restoredCompleted ? 'Independent Kitchen' : ''),
        title: parsed.title || (restoredCompleted ? 'Chef' : ''),
        city: parsed.city || (restoredCompleted ? 'Global' : ''),
        country: parsed.country || (restoredCompleted ? 'International' : ''),
        avatar: parsed.avatar || '',
        avatarLocked: isCustomUploadedAvatar(parsed.avatar),
        cuisines:
          Array.isArray(parsed.cuisines) && parsed.cuisines.length > 0
            ? parsed.cuisines
            : restoredCompleted
            ? ['International']
            : [],
        experienceYears: typeof parsed.expYears === 'number' ? parsed.expYears : 0,
        verified: Boolean(parsed.verified ?? restoredCompleted),
        emailVerified: true,
        profileCompleted: restoredCompleted,
        emailVerifiedAt: nowIso,
        registeredAt: nowIso,
        lastLoginAt: nowIso,
        bio: restoredCompleted ? `Chef ${parsed.name} on Chefsbook.` : '',
        languages: ['English'],
      };
      // Self-heal server DB on cold start so returning chefs never vanish after backend edits/redeploys
      if (
        !FAKE_SEED_CHEF_IDS.has(restoredChef.id) &&
        !restoredChef.id.startsWith('chef-net-') &&
        !chefsById.has(restoredChef.id) &&
        !chefsByEmail.has(normalizeEmail(restoredChef.email))
      ) {
        saveDb([restoredChef, ...chefsDb]);
      }
      return {
        chef: enrichChefWithFollows(restoredChef),
        exp: parsed.exp,
        remembered: Boolean(parsed.remembered),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function verifySessionToken(token: string): Chef | null {
  return verifySessionTokenWithMeta(token)?.chef ?? null;
}

export function verifyEmailOtpAndAuthenticate(params: {
  purpose: 'login' | 'register';
  email: unknown;
  otp: unknown;
  otpToken?: unknown;
  rememberFor30Days?: boolean;
}):
  | { ok: true; chef: Chef; token: string; exp: number; remembered: boolean }
  | { ok: false; status: number; error: string } {
  const email = normalizeEmail(params.email);
  const otp = typeof params.otp === 'string' ? params.otp.replace(/\s+/g, '').trim() : '';
  const rememberFor30Days = Boolean(params.rememberFor30Days);

  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Please enter a valid email address.' };
  }
  if (!/^\d{6}$/.test(otp)) {
    return { ok: false, status: 400, error: 'Please enter the exact 6-digit OTP code.' };
  }

  const key = `${params.purpose}:${email}`;
  let record = pendingOtps.get(key);
  let fromStatelessToken = false;

  if (!record && params.otpToken) {
    const verifiedTokenRecord = verifyOtpChallengeToken(params.otpToken);
    if (
      verifiedTokenRecord &&
      verifiedTokenRecord.purpose === params.purpose &&
      verifiedTokenRecord.email === email &&
      !usedOtpSalts.has(verifiedTokenRecord.otpSalt)
    ) {
      record = verifiedTokenRecord;
      fromStatelessToken = true;
    }
  }

  if (!record) {
    return {
      ok: false,
      status: 400,
      error: 'No active OTP found for this email. Please click Send OTP first.',
    };
  }

  if (Date.now() > record.expiresAt) {
    pendingOtps.delete(key);
    return { ok: false, status: 400, error: 'This OTP has expired. Please request a new code.' };
  }

  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    pendingOtps.delete(key);
    return {
      ok: false,
      status: 429,
      error: 'Too many invalid OTP attempts. Please request a new verification code.',
    };
  }

  const candidateHash = hashOtp(record.otpSalt, otp);
  if (
    candidateHash.length !== record.otpHash.length ||
    !crypto.timingSafeEqual(candidateHash, record.otpHash)
  ) {
    if (fromStatelessToken) {
      pendingOtps.set(key, { ...record, attempts: record.attempts + 1 });
    } else {
      record.attempts += 1;
    }
    const attemptsUsed = fromStatelessToken ? record.attempts + 1 : record.attempts;
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - attemptsUsed);
    return {
      ok: false,
      status: 401,
      error:
        remaining > 0
          ? `Incorrect OTP code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Too many incorrect OTP attempts. Please request a new code.',
    };
  }

  pendingOtps.delete(key);
  usedOtpSalts.add(record.otpSalt);
  if (usedOtpSalts.size > 5000) {
    usedOtpSalts.clear();
  }
  const nowIso = new Date().toISOString();

  if (params.purpose === 'register') {
    if (!record.registrationData) {
      return { ok: false, status: 400, error: 'Registration details missing. Please try again.' };
    }
    if (findChefByEmail(email)) {
      return { ok: false, status: 409, error: 'This email is already registered.' };
    }
    const newChefId = `chef-${Date.now()}`;
    const persistedRegAvatar = record.registrationData.avatar.startsWith('data:image/')
      ? persistChefAvatarDataUrl(newChefId, record.registrationData.avatar)
      : record.registrationData.avatar;
    const newChef: Chef = {
      id: newChefId,
      name: record.registrationData.name,
      email: record.registrationData.email,
      phone: record.registrationData.phone,
      currentWorkplace: record.registrationData.currentWorkplace,
      title: record.registrationData.title,
      city: record.registrationData.city,
      country: record.registrationData.country,
      avatar: persistedRegAvatar,
      avatarLocked: isCustomUploadedAvatar(persistedRegAvatar),
      cuisines: record.registrationData.cuisines,
      experienceYears: record.registrationData.experienceYears,
      verified: true,
      emailVerified: true,
      profileCompleted: true,
      loginCount: 1,
      profileDetailsAdded: false,
      emailVerifiedAt: nowIso,
      registeredAt: nowIso,
      lastLoginAt: nowIso,
      bio: record.registrationData.bio,
      languages: ['English'],
    };
    clearDeletedEmailTombstoneOnFreshRegistration(record.registrationData.email, newChefId);
    saveDb([newChef, ...chefsDb], { immediate: true });
    const enrichedNew = enrichChefWithFollows(newChef);
    const session = createSessionToken(enrichedNew, rememberFor30Days);
    return {
      ok: true,
      chef: enrichedNew,
      token: session.token,
      exp: session.exp,
      remembered: session.remembered,
    };
  }

  const existing = findChefByEmail(email);
  if (existing) {
    if (isChefBlocked(existing.id, existing.email)) {
      return {
        ok: false,
        status: 403,
        error: 'Your account has been blocked by the administrator. Please contact supritamone@gmail.com.',
      };
    }
    const nextLoginCount = Math.max(1, Number(existing.loginCount) || 1) + 1;
    const updatedChef: Chef = {
      ...existing,
      emailVerified: true,
      profileCompleted: true,
      loginCount: nextLoginCount,
      profileDetailsAdded: hasAddedProfileDetails(existing),
      emailVerifiedAt: existing.emailVerifiedAt || nowIso,
      lastLoginAt: nowIso,
    };
    saveDb(chefsDb.map((c) => (c.id === existing.id ? updatedChef : c)));
    const enrichedExisting = enrichChefWithFollows(updatedChef);
    const session = createSessionToken(enrichedExisting, rememberFor30Days);
    return {
      ok: true,
      chef: enrichedExisting,
      token: session.token,
      exp: session.exp,
      remembered: session.remembered,
    };
  }

  return {
    ok: false,
    status: 404,
    error:
      'No registered chef profile found for this email. Please complete the full Join as a Chef registration form first.',
  };
}

interface FirestoreRestValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  arrayValue?: { values?: FirestoreRestValue[] };
}

interface FirestoreRestDocument {
  fields?: Record<string, FirestoreRestValue>;
}

function readFsString(fields: Record<string, FirestoreRestValue> | undefined, key: string): string {
  const val = fields?.[key];
  if (!val) return '';
  if (typeof val.stringValue === 'string') return val.stringValue.trim();
  if (typeof val.timestampValue === 'string') return val.timestampValue.trim();
  return '';
}

function readFsNumber(fields: Record<string, FirestoreRestValue> | undefined, key: string): number {
  const val = fields?.[key];
  if (!val) return 0;
  if (typeof val.doubleValue === 'number' && Number.isFinite(val.doubleValue)) return val.doubleValue;
  if (typeof val.integerValue === 'string') {
    const n = Number(val.integerValue);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function readFsBool(fields: Record<string, FirestoreRestValue> | undefined, key: string): boolean {
  return Boolean(fields?.[key]?.booleanValue);
}

function readFsStringArray(fields: Record<string, FirestoreRestValue> | undefined, key: string): string[] {
  const vals = fields?.[key]?.arrayValue?.values;
  if (!Array.isArray(vals)) return [];
  return vals
    .map((v) => (typeof v?.stringValue === 'string' ? v.stringValue.trim() : ''))
    .filter(Boolean);
}

async function fetchChefProfileFromFirestoreRest(params: {
  uid: string;
  idToken: string;
  email: string;
  fallbackName: string;
  fallbackPhoto: string;
  nowIso: string;
  existingChefId?: string;
}): Promise<Chef | null> {
  if (!FIREBASE_PROJECT_ID || !params.uid) return null;
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/${encodeURIComponent(FIREBASE_DATABASE_ID)}/documents`;
  const headers = {
    Authorization: `Bearer ${params.idToken}`,
    Accept: 'application/json',
  };

  try {
    const deterministicId = `chef-g-${params.uid.slice(0, 24)}`;
    const boostIds = Array.from(
      new Set([deterministicId, ...(params.existingChefId ? [params.existingChefId] : [])].filter(Boolean))
    );
    const [pubRes, privRes, ...boostResponses] = await Promise.all([
      fetch(`${baseUrl}/chefsPublic/${encodeURIComponent(params.uid)}`, {
        headers,
        signal: AbortSignal.timeout(7000),
      }),
      fetch(`${baseUrl}/chefsPrivate/${encodeURIComponent(params.uid)}`, {
        headers,
        signal: AbortSignal.timeout(7000),
      }),
      ...boostIds.map((bId) =>
        fetch(`${baseUrl}/chefFollowerBoosts/${encodeURIComponent(bId)}`, {
          headers,
          signal: AbortSignal.timeout(7000),
        }).catch(() => null)
      ),
    ]);

    const pubDoc = pubRes.ok ? ((await pubRes.json()) as FirestoreRestDocument) : null;
    const privDoc = privRes.ok ? ((await privRes.json()) as FirestoreRestDocument) : null;
    const boostDocs = await Promise.all(
      boostResponses.map(async (r) => (r && r.ok ? ((await r.json()) as FirestoreRestDocument) : null))
    );
    const pub = pubDoc?.fields;
    const priv = privDoc?.fields;
    let boostFollowers = 0;
    for (const bd of boostDocs) {
      if (bd?.fields) {
        boostFollowers = Math.max(boostFollowers, Math.round(readFsNumber(bd.fields, 'followersCount')));
      }
    }

    if (!pub && !priv && boostFollowers <= 0) return null;

    const restoredName = readFsString(pub, 'name') || params.fallbackName;
    const restoredEmail = normalizeEmail(readFsString(priv, 'email')) || params.email;
    const restoredPhone = readFsString(priv, 'phone');
    const restoredWorkplace = readFsString(pub, 'currentWorkplace');
    const restoredTitle = readFsString(pub, 'title');
    const restoredCity = readFsString(pub, 'city');
    const restoredCountry = readFsString(pub, 'country');
    const rawFsAvatar = sanitizeAvatarUrl(readFsString(pub, 'avatar'));
    const usableFsAvatar =
      rawFsAvatar && !isMissingLocalChefAvatar(rawFsAvatar) ? rawFsAvatar : '';
    const restoredAvatar =
      (usableFsAvatar && usableFsAvatar.startsWith('data:image/')
        ? persistChefAvatarDataUrl(deterministicId, usableFsAvatar)
        : usableFsAvatar) ||
      params.fallbackPhoto ||
      '';
    const restoredCuisines = readFsStringArray(pub, 'cuisines');
    const restoredExp = readFsNumber(pub, 'experienceYears');
    const restoredBio = readFsString(pub, 'bio');
    const restoredLanguages = readFsStringArray(pub, 'languages');
    const restoredHeadline = readFsString(pub, 'headline');
    const restoredCertifications = readFsStringArray(pub, 'certifications');
    const restoredLearning = readFsStringArray(pub, 'learning');
    const restoredSkills = readFsStringArray(pub, 'skills');
    const restoredAwards = readFsStringArray(pub, 'awards');
    const restoredAvailability = readFsString(pub, 'availability');
    const restoredWebsiteUrl = sanitizeWebsiteUrl(readFsString(pub, 'websiteUrl'));
    const restoredIntroVideoUrl = sanitizeChefVideoUrl(readFsString(pub, 'introVideoUrl'));
    const restoredIntroDuration = readFsNumber(pub, 'introVideoDurationSec');
    const restoredIntroVideoTitle = readFsString(pub, 'introVideoTitle');
    const restoredCreatedAt = readFsString(pub, 'createdAt') || readFsString(priv, 'createdAt') || params.nowIso;
    const pubFollowers = Math.max(0, Math.round(readFsNumber(pub, 'followersCount')));

    const restoredChef: Chef = {
      id: params.existingChefId || deterministicId,
      firebaseUid: params.uid,
      name: restoredName.slice(0, 80),
      email: restoredEmail,
      phone: restoredPhone.slice(0, 30),
      currentWorkplace: restoredWorkplace.slice(0, 120),
      title: restoredTitle.slice(0, 100),
      city: restoredCity.slice(0, 60),
      country: restoredCountry.slice(0, 60),
      avatar: restoredAvatar,
      cuisines: restoredCuisines.slice(0, 12),
      experienceYears: restoredExp >= 0 && restoredExp <= 60 ? Math.round(restoredExp) : 0,
      verified: readFsBool(pub, 'verified'),
      emailVerified: true,
      profileCompleted: false,
      emailVerifiedAt: restoredCreatedAt,
      registeredAt: restoredCreatedAt,
      lastLoginAt: params.nowIso,
      bio: restoredBio.slice(0, 1200),
      languages: restoredLanguages.length > 0 ? restoredLanguages.slice(0, 10) : ['English'],
      headline: restoredHeadline ? restoredHeadline.slice(0, 140) : undefined,
      certifications: restoredCertifications.length > 0 ? restoredCertifications.slice(0, 12) : undefined,
      learning: restoredLearning.length > 0 ? restoredLearning.slice(0, 12) : undefined,
      skills: restoredSkills.length > 0 ? restoredSkills.slice(0, 16) : undefined,
      awards: restoredAwards.length > 0 ? restoredAwards.slice(0, 10) : undefined,
      availability: restoredAvailability ? restoredAvailability.slice(0, 80) : undefined,
      websiteUrl: restoredWebsiteUrl,
      introVideoUrl: restoredIntroVideoUrl,
      introVideoDurationSec:
        restoredIntroVideoUrl && restoredIntroDuration > 0 && restoredIntroDuration <= 120
          ? Math.round(restoredIntroDuration)
          : undefined,
      introVideoTitle: restoredIntroVideoTitle ? restoredIntroVideoTitle.slice(0, 140) : undefined,
      followersCount: Math.max(pubFollowers, boostFollowers),
    };
    restoredChef.profileCompleted = isChefProfileComplete(restoredChef);
    return restoredChef;
  } catch (err) {
    console.warn('[Firestore Profile Restore Warning]', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function hydrateChefFollowerBoostFromFirestoreRest(params: {
  chefId: string;
  idToken: string;
  firebaseUid?: string;
}): Promise<number | null> {
  if (!FIREBASE_PROJECT_ID || !params.chefId || !params.idToken) return null;
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/${encodeURIComponent(FIREBASE_DATABASE_ID)}/documents`;
  const aliases = getBoostAliases(params.chefId, params.firebaseUid);
  try {
    const docs = await Promise.all(
      aliases.map(async (alias) => {
        const res = await fetch(
          `${baseUrl}/chefFollowerBoosts/${encodeURIComponent(alias)}`,
          {
            headers: {
              Authorization: `Bearer ${params.idToken}`,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(5000),
          }
        ).catch(() => null);
        if (!res || !res.ok) return 0;
        const docJson = (await res.json()) as FirestoreRestDocument;
        return Math.max(0, Math.round(readFsNumber(docJson.fields, 'followersCount')));
      })
    );
    const maxCount = Math.max(0, ...docs);
    if (maxCount > 0) {
      const boostMap: Record<string, number> = {};
      for (const alias of aliases) {
        boostMap[alias] = maxCount;
      }
      applyFollowerBoostsMapFromCloud(boostMap, { isAdmin: true });
      return maxCount;
    }
    return null;
  } catch {
    return null;
  }
}

export async function syncFollowerBoostToFirestoreRest(params: {
  aliases: string[];
  followersCount: number;
  idToken: string;
  firebaseUid?: string;
}): Promise<boolean> {
  const token = params.idToken.trim();
  if (!FIREBASE_PROJECT_ID || !token || params.aliases.length === 0) return false;
  const safeCount = Math.max(0, Math.min(50_000_000, Math.round(params.followersCount)));
  const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/${encodeURIComponent(FIREBASE_DATABASE_ID)}/documents:commit`;
  const writes = params.aliases
    .map((id) => id.trim())
    .filter((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id))
    .map((chefId) => {
      const fields: Record<string, FirestoreRestValue> = {
        chefId: { stringValue: chefId },
        followersCount: { integerValue: String(safeCount) },
        visibility: { stringValue: 'public' },
      };
      if (params.firebaseUid && /^[a-zA-Z0-9_-]{1,128}$/.test(params.firebaseUid.trim())) {
        fields.firebaseUid = { stringValue: params.firebaseUid.trim() };
      }
      return {
        update: {
          name: `projects/${FIREBASE_PROJECT_ID}/databases/${FIREBASE_DATABASE_ID}/documents/chefFollowerBoosts/${chefId}`,
          fields,
        },
        updateTransforms: [
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      };
    });
  if (writes.length === 0) return false;
  try {
    const res = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
      signal: AbortSignal.timeout(7000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function authenticateWithFirebaseGoogle(params: {
  idToken: unknown;
  rememberFor30Days?: boolean;
}): Promise<
  | {
      ok: true;
      chef: Chef;
      token: string;
      exp: number;
      remembered: boolean;
      requiresProfileCompletion: boolean;
    }
  | { ok: false; status: number; error: string }
> {
  const idToken = typeof params.idToken === 'string' ? params.idToken.trim() : '';
  if (!idToken || idToken.length < 40 || idToken.length > 8192) {
    return { ok: false, status: 401, error: 'Invalid or missing Google sign-in token.' };
  }
  if (!FIREBASE_API_KEY) {
    return {
      ok: false,
      status: 503,
      error: 'Firebase Google authentication is not configured on this server.',
    };
  }

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(10000),
      }
    );

    if (!lookupRes.ok) {
      return {
        ok: false,
        status: 401,
        error: 'Could not verify your Google sign-in session. Please try signing in again.',
      };
    }

    const data = (await lookupRes.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        photoUrl?: string;
      }>;
    };

    const verifiedUser = Array.isArray(data.users) ? data.users[0] : undefined;
    const email = normalizeEmail(verifiedUser?.email);
    if (!verifiedUser || !isValidEmail(email)) {
      return {
        ok: false,
        status: 401,
        error: 'Google did not return a verified email address for this account.',
      };
    }

    const rememberFor30Days = Boolean(params.rememberFor30Days);
    const nowIso = new Date().toISOString();
    const firebaseUid = typeof verifiedUser.localId === 'string' ? verifiedUser.localId.trim() : '';
    const deterministicId = firebaseUid ? `chef-g-${firebaseUid.slice(0, 24)}` : `chef-g-${Date.now()}`;

    const displayName =
      typeof verifiedUser.displayName === 'string' && verifiedUser.displayName.trim().length >= 2
        ? verifiedUser.displayName.replace(/\s+/g, ' ').trim().slice(0, 80)
        : email.split('@')[0] || 'Chef';
    const safeGooglePhoto = sanitizeAvatarUrl(verifiedUser.photoUrl) || '';

    const existing = findChefByEmail(email) || (firebaseUid ? findChefById(deterministicId) : undefined);

    if (isChefDeletedTombstone(existing?.id || deterministicId, email, firebaseUid)) {
      return {
        ok: false,
        status: 403,
        error: 'This account has been deleted by the administrator and cannot be restored.',
      };
    }

    // Always restore Cloud Firestore profile & boosts on Google sign-in so cold-container defaults never mask saved profiles
    let cloudRestored: Chef | null = null;
    if (firebaseUid) {
      cloudRestored = await fetchChefProfileFromFirestoreRest({
        uid: firebaseUid,
        idToken,
        email,
        fallbackName: displayName,
        fallbackPhoto: safeGooglePhoto,
        nowIso,
        existingChefId: existing?.id,
      });
    }

    if (existing || cloudRestored) {
      if (existing && isChefBlocked(existing.id, existing.email)) {
        return {
          ok: false,
          status: 403,
          error: 'Your account has been blocked by the administrator. Please contact supritamone@gmail.com.',
        };
      }
      const base = existing || cloudRestored!;
      const chosenAvatar = pickBestAvatar(
        [existing?.avatar, cloudRestored?.avatar, safeGooglePhoto],
        safeGooglePhoto || ''
      );
      const nextLoginCount = existing
        ? Math.max(1, Number(existing.loginCount) || 1) + 1
        : 2;

      const isPlaceholderTitleG = (v?: string) => {
        const s = (v || '').trim();
        return !s || s === 'Chef' || s === 'Chef Member' || s === 'Executive Chef';
      };
      const isPlaceholderWorkplaceG = (v?: string) => {
        const s = (v || '').trim();
        return !s || s === 'Independent Kitchen' || s === 'Independent Culinary Studio';
      };
      const isPlaceholderCityG = (v?: string) => {
        const s = (v || '').trim();
        return !s || s === 'Global';
      };
      const isPlaceholderCountryG = (v?: string) => {
        const s = (v || '').trim();
        return !s || s === 'International';
      };
      const isPlaceholderBioG = (v?: string) => {
        const s = (v || '').trim();
        return !s || /^Chef .+ on Chefsbook\.?$/i.test(s);
      };
      const isPlaceholderCuisinesG = (arr?: string[]) =>
        !Array.isArray(arr) || arr.length === 0 || (arr.length === 1 && String(arr[0]).trim() === 'International');
      const isPlaceholderLanguagesG = (arr?: string[]) =>
        !Array.isArray(arr) || arr.length === 0 || (arr.length === 1 && String(arr[0]).trim() === 'English');

      const pickNonPlaceholderG = (
        a: string | undefined,
        b: string | undefined,
        isPl: (v?: string) => boolean,
        fallback: string
      ) => {
        if (!isPl(a)) return a!.trim();
        if (!isPl(b)) return b!.trim();
        return (a || '').trim() || (b || '').trim() || fallback;
      };

      const existingExpG =
        typeof existing?.experienceYears === 'number' && existing.experienceYears >= 0
          ? existing.experienceYears
          : 0;
      const cloudExpG =
        typeof cloudRestored?.experienceYears === 'number' && cloudRestored.experienceYears >= 0
          ? cloudRestored.experienceYears
          : 0;

      const mergedChef: Chef = {
        id: existing?.id || cloudRestored?.id || deterministicId,
        name: existing?.name?.trim() || cloudRestored?.name?.trim() || displayName,
        email,
        phone: existing?.phone?.trim() || cloudRestored?.phone?.trim() || '',
        currentWorkplace: pickNonPlaceholderG(
          existing?.currentWorkplace,
          cloudRestored?.currentWorkplace,
          isPlaceholderWorkplaceG,
          'Independent Kitchen'
        ),
        title: pickNonPlaceholderG(existing?.title, cloudRestored?.title, isPlaceholderTitleG, 'Chef'),
        city: pickNonPlaceholderG(existing?.city, cloudRestored?.city, isPlaceholderCityG, 'Global'),
        country: pickNonPlaceholderG(
          existing?.country,
          cloudRestored?.country,
          isPlaceholderCountryG,
          'International'
        ),
        avatar: chosenAvatar.avatar,
        avatarLocked:
          chosenAvatar.avatarLocked ||
          Boolean(existing?.avatarLocked || cloudRestored?.avatarLocked),
        cuisines: !isPlaceholderCuisinesG(existing?.cuisines)
          ? existing!.cuisines
          : !isPlaceholderCuisinesG(cloudRestored?.cuisines)
          ? cloudRestored!.cuisines
          : existing?.cuisines?.length
          ? existing.cuisines
          : cloudRestored?.cuisines?.length
          ? cloudRestored.cuisines
          : ['International'],
        experienceYears: Math.max(existingExpG, cloudExpG),
        verified: true,
        emailVerified: true,
        profileCompleted: true,
        loginCount: nextLoginCount,
        emailVerifiedAt: base.emailVerifiedAt || nowIso,
        registeredAt: base.registeredAt || nowIso,
        lastLoginAt: nowIso,
        bio: pickNonPlaceholderG(
          existing?.bio,
          cloudRestored?.bio,
          isPlaceholderBioG,
          `Chef ${displayName} on Chefsbook.`
        ),
        languages: !isPlaceholderLanguagesG(existing?.languages)
          ? existing!.languages
          : !isPlaceholderLanguagesG(cloudRestored?.languages)
          ? cloudRestored!.languages
          : existing?.languages?.length
          ? existing.languages
          : cloudRestored?.languages?.length
          ? cloudRestored.languages
          : ['English'],
        headline: existing?.headline || cloudRestored?.headline,
        certifications: existing?.certifications?.length
          ? existing.certifications
          : cloudRestored?.certifications,
        learning: existing?.learning?.length ? existing.learning : cloudRestored?.learning,
        skills: existing?.skills?.length ? existing.skills : cloudRestored?.skills,
        awards: existing?.awards?.length ? existing.awards : cloudRestored?.awards,
        availability: existing?.availability || cloudRestored?.availability,
        websiteUrl: existing?.websiteUrl || cloudRestored?.websiteUrl,
        introVideoUrl: existing?.introVideoUrl || cloudRestored?.introVideoUrl,
        introVideoDurationSec:
          existing?.introVideoDurationSec ?? cloudRestored?.introVideoDurationSec,
        introVideoTitle: existing?.introVideoTitle || cloudRestored?.introVideoTitle,
        firebaseUid: firebaseUid || existing?.firebaseUid || cloudRestored?.firebaseUid,
        accountStatus: existing?.accountStatus,
        moderationReason: existing?.moderationReason,
        moderatedAt: existing?.moderatedAt,
      };
      mergedChef.profileDetailsAdded = hasAddedProfileDetails(mergedChef);

      if (
        typeof cloudRestored?.followersCount === 'number' &&
        Number.isFinite(cloudRestored.followersCount) &&
        cloudRestored.followersCount > 0
      ) {
        const aliases = getBoostAliases(mergedChef.id, mergedChef.firebaseUid);
        const aliasSet = new Set(aliases);
        let directFollowers = 0;
        for (const list of Object.values(followStore.followingByChef)) {
          if (Array.isArray(list) && list.some((id) => aliasSet.has(id))) directFollowers += 1;
        }
        const desiredBoost = Math.max(0, Math.round(cloudRestored.followersCount) - directFollowers);
        let boostChanged = false;
        for (const alias of aliases) {
          const currentBoost = Math.max(0, Number(followStore.followerBoostByChef[alias]) || 0);
          if (desiredBoost > currentBoost) {
            followStore.followerBoostByChef[alias] = desiredBoost;
            boostChanged = true;
          }
        }
        if (boostChanged) {
          persistFollowStore(true);
        }
      }

      if (existing) {
        saveDb(chefsDb.map((c) => (c.id === existing.id ? mergedChef : c)), { immediate: true });
      } else {
        saveDb([mergedChef, ...chefsDb], { immediate: true });
      }

      const enriched = enrichChefWithFollows(mergedChef);
      const session = createSessionToken(enriched, rememberFor30Days);
      return {
        ok: true,
        chef: enriched,
        token: session.token,
        exp: session.exp,
        remembered: session.remembered,
        requiresProfileCompletion: false,
      };
    }

    // First-time Google sign-in: let them straight into Chefsbook with ZERO blocking pop-up!
    const instantGoogleChef: Chef = {
      id: deterministicId,
      name: displayName,
      email,
      phone: '',
      currentWorkplace: 'Independent Kitchen',
      title: 'Chef',
      city: 'Global',
      country: 'International',
      avatar: safeGooglePhoto,
      cuisines: ['International'],
      experienceYears: 0,
      verified: true,
      emailVerified: true,
      profileCompleted: true,
      loginCount: 1,
      profileDetailsAdded: false,
      emailVerifiedAt: nowIso,
      registeredAt: nowIso,
      lastLoginAt: nowIso,
      bio: `Chef ${displayName} on Chefsbook.`,
      languages: ['English'],
      firebaseUid: firebaseUid || undefined,
    };

    saveDb([instantGoogleChef, ...chefsDb]);
    const enrichedNewGoogle = enrichChefWithFollows(instantGoogleChef);
    const session = createSessionToken(enrichedNewGoogle, rememberFor30Days);
    return {
      ok: true,
      chef: enrichedNewGoogle,
      token: session.token,
      exp: session.exp,
      remembered: session.remembered,
      requiresProfileCompletion: false,
    };
  } catch (err) {
    console.error('[Google Auth Error]', err instanceof Error ? err.message : err);
    return {
      ok: false,
      status: 502,
      error: 'Unable to reach Google authentication right now. Please try again.',
    };
  }
}

export function completeChefProfileInDb(params: {
  chef: Chef;
  body: Record<string, unknown>;
  rememberFor30Days?: boolean;
}):
  | { ok: true; chef: Chef; token: string; exp: number; remembered: boolean }
  | { ok: false; status: number; error: string } {
  const lockedEmail = normalizeEmail(params.chef.email);
  if (!isValidEmail(lockedEmail)) {
    return { ok: false, status: 400, error: 'Authenticated account email is invalid.' };
  }

  // Always enforce the authenticated chef's verified email server-side
  const validation = validateRegistrationPayload({
    ...params.body,
    email: lockedEmail,
  });
  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }

  const nowIso = new Date().toISOString();
  const existing = findChefById(params.chef.id) || findChefByEmail(lockedEmail);

  const targetId = existing?.id || params.chef.id;
  const persistedAvatar = validation.data.avatar.startsWith('data:image/')
    ? persistChefAvatarDataUrl(targetId, validation.data.avatar)
    : validation.data.avatar;

  const completedChef: Chef = {
    id: targetId,
    name: validation.data.name,
    email: lockedEmail,
    phone: validation.data.phone,
    currentWorkplace: validation.data.currentWorkplace,
    title: validation.data.title,
    city: validation.data.city,
    country: validation.data.country,
    avatar: persistedAvatar,
    avatarLocked: isCustomUploadedAvatar(persistedAvatar),
    cuisines: validation.data.cuisines,
    experienceYears: validation.data.experienceYears,
    verified: true,
    emailVerified: true,
    profileCompleted: true,
    emailVerifiedAt: existing?.emailVerifiedAt || nowIso,
    registeredAt: existing?.registeredAt || nowIso,
    lastLoginAt: nowIso,
    bio: validation.data.bio,
    languages: existing?.languages?.length ? existing.languages : ['English'],
    accountStatus: existing?.accountStatus,
    moderationReason: existing?.moderationReason,
    moderatedAt: existing?.moderatedAt,
  };

  if (existing && chefsById.has(existing.id)) {
    saveDb(chefsDb.map((c) => (c.id === existing.id ? completedChef : c)));
  } else {
    saveDb([completedChef, ...chefsDb]);
  }

  const enriched = enrichChefWithFollows(completedChef);
  const session = createSessionToken(enriched, Boolean(params.rememberFor30Days));
  return {
    ok: true,
    chef: enriched,
    token: session.token,
    exp: session.exp,
    remembered: session.remembered,
  };
}

export function updateChefProfileInDb(params: {
  chef: Chef;
  body: Record<string, unknown>;
  rememberFor30Days?: boolean;
}):
  | { ok: true; chef: Chef; token: string; exp: number; remembered: boolean }
  | { ok: false; status: number; error: string } {
  const lockedEmail = normalizeEmail(params.chef.email);
  if (isChefDeletedTombstone(params.chef.id, lockedEmail, params.chef.firebaseUid)) {
    return { ok: false, status: 401, error: 'This account has been deleted by the administrator.' };
  }
  const existing = findChefById(params.chef.id) || (lockedEmail ? findChefByEmail(lockedEmail) : undefined);
  const current = existing || params.chef;

  const nameRaw =
    typeof params.body.fullName === 'string'
      ? params.body.fullName
      : typeof params.body.name === 'string'
      ? params.body.name
      : current.name;
  const name = nameRaw.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (name.length < 2 || !/[A-Za-z\u00C0-\u024F\u0600-\u06FF]/.test(name)) {
    return { ok: false, status: 400, error: 'Please enter a valid full name (at least 2 letters).' };
  }

  const phoneRaw = typeof params.body.phone === 'string' ? params.body.phone.trim() : current.phone;
  const phone = phoneRaw.slice(0, 30);
  if (phone) {
    const digitsOnly = phone.replace(/\D/g, '');
    if (!/^[+\d\s().-]+$/.test(phone) || digitsOnly.length < 7 || digitsOnly.length > 15) {
      return { ok: false, status: 400, error: 'Please enter a valid phone number (7 to 15 digits).' };
    }
  }

  const workplaceRaw =
    typeof params.body.workplace === 'string'
      ? params.body.workplace
      : typeof params.body.currentWorkplace === 'string'
      ? params.body.currentWorkplace
      : current.currentWorkplace;
  const currentWorkplace =
    workplaceRaw.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Independent Kitchen';

  const title =
    (typeof params.body.title === 'string' ? params.body.title : current.title)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100) || 'Chef';

  const city =
    (typeof params.body.city === 'string' ? params.body.city : current.city)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'Global';
  const country =
    (typeof params.body.country === 'string' ? params.body.country : current.country)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'International';

  const rawExpInput =
    params.body.experienceYears === ''
      ? 0
      : params.body.experienceYears ?? current.experienceYears ?? 0;
  const rawExp = Math.round(Number(rawExpInput));
  const experienceYears = Number.isFinite(rawExp) && rawExp >= 0 && rawExp <= 60 ? rawExp : 0;

  const rawCuisinesList =
    params.body.cuisines !== undefined
      ? sanitizeBoundedStringList(params.body.cuisines, 12, 60)
      : current.cuisines;
  const cuisines = rawCuisinesList.length > 0 ? rawCuisinesList : ['International'];

  const languages =
    params.body.languages !== undefined
      ? sanitizeBoundedStringList(params.body.languages, 10, 40)
      : current.languages;

  const currentUsableAvatar =
    current.avatar && !isMissingLocalChefAvatar(current.avatar) ? current.avatar : '';
  let avatar = currentUsableAvatar;
  let uploadedNewAvatar = false;
  if (params.body.avatar !== undefined) {
    const rawAvatarStr = typeof params.body.avatar === 'string' ? params.body.avatar.trim() : '';
    if (rawAvatarStr && !isMissingLocalChefAvatar(rawAvatarStr)) {
      const sanitized = sanitizeAvatarUrl(rawAvatarStr);
      if (!sanitized) {
        return {
          ok: false,
          status: 400,
          error: 'Could not save that portrait format. Please upload a JPG, PNG, or WebP photo.',
        };
      }
      avatar = sanitized.startsWith('data:image/')
        ? persistChefAvatarDataUrl(existing?.id || current.id, sanitized)
        : sanitized;
      uploadedNewAvatar = avatar.startsWith('data:image/') || isCustomUploadedAvatar(avatar);
    }
  }

  const bio =
    typeof params.body.bio === 'string'
      ? params.body.bio.replace(/\s+/g, ' ').trim().slice(0, 1200)
      : current.bio;

  const headline =
    params.body.headline !== undefined
      ? (typeof params.body.headline === 'string'
          ? params.body.headline.replace(/\s+/g, ' ').trim().slice(0, 140)
          : '') || undefined
      : current.headline;

  const certifications =
    params.body.certifications !== undefined
      ? sanitizeBoundedStringList(params.body.certifications, 12, 160)
      : current.certifications;

  const learning =
    params.body.learning !== undefined
      ? sanitizeBoundedStringList(params.body.learning, 12, 160)
      : current.learning;

  const skills =
    params.body.skills !== undefined
      ? sanitizeBoundedStringList(params.body.skills, 16, 60)
      : current.skills;

  const awards =
    params.body.awards !== undefined
      ? sanitizeBoundedStringList(params.body.awards, 10, 140)
      : current.awards;

  const availability =
    params.body.availability !== undefined
      ? (typeof params.body.availability === 'string'
          ? params.body.availability.replace(/\s+/g, ' ').trim().slice(0, 80)
          : '') || undefined
      : current.availability;

  const websiteUrl =
    params.body.websiteUrl !== undefined
      ? typeof params.body.websiteUrl === 'string' && params.body.websiteUrl.trim()
        ? sanitizeWebsiteUrl(params.body.websiteUrl)
        : undefined
      : current.websiteUrl;

  if (
    params.body.websiteUrl !== undefined &&
    typeof params.body.websiteUrl === 'string' &&
    params.body.websiteUrl.trim() &&
    !websiteUrl
  ) {
    return { ok: false, status: 400, error: 'Please enter a valid website or Instagram URL (https://...).' };
  }

  let introVideoUrl = current.introVideoUrl;
  let introVideoDurationSec = current.introVideoDurationSec;
  let introVideoTitle = current.introVideoTitle;

  if (params.body.introVideoUrl !== undefined) {
    const rawVideo = typeof params.body.introVideoUrl === 'string' ? params.body.introVideoUrl.trim() : '';
    if (!rawVideo) {
      introVideoUrl = undefined;
      introVideoDurationSec = undefined;
      introVideoTitle = undefined;
    } else {
      const cleanVideo = sanitizeChefVideoUrl(rawVideo);
      if (!cleanVideo) {
        return {
          ok: false,
          status: 400,
          error: 'Please upload a valid video file or paste an HTTPS video URL.',
        };
      }
      const durationNum = Number(params.body.introVideoDurationSec);
      if (!Number.isFinite(durationNum) || durationNum <= 0 || durationNum > 120) {
        return {
          ok: false,
          status: 400,
          error: 'Chef profile video must be strictly under 2 minutes (1 to 120 seconds).',
        };
      }
      introVideoUrl = cleanVideo;
      introVideoDurationSec = Math.round(durationNum);
      introVideoTitle =
        typeof params.body.introVideoTitle === 'string' && params.body.introVideoTitle.trim()
          ? params.body.introVideoTitle.replace(/\s+/g, ' ').trim().slice(0, 140)
          : 'Chef Intro Reel';
    }
  } else if (params.body.introVideoTitle !== undefined && introVideoUrl) {
    introVideoTitle =
      typeof params.body.introVideoTitle === 'string' && params.body.introVideoTitle.trim()
        ? params.body.introVideoTitle.replace(/\s+/g, ' ').trim().slice(0, 140)
        : introVideoTitle;
  }

  const nowIso = new Date().toISOString();
  const updatedChef: Chef = {
    ...current,
    id: existing?.id || current.id,
    name,
    email: current.email || lockedEmail,
    phone,
    currentWorkplace,
    title,
    city,
    country,
    avatar,
    avatarLocked:
      uploadedNewAvatar ||
      isCustomUploadedAvatar(avatar) ||
      (Boolean(current.avatarLocked) && isCustomUploadedAvatar(currentUsableAvatar)),
    cuisines,
    experienceYears,
    bio,
    languages: languages.length > 0 ? languages : ['English'],
    headline,
    certifications: certifications && certifications.length > 0 ? certifications : undefined,
    learning: learning && learning.length > 0 ? learning : undefined,
    skills: skills && skills.length > 0 ? skills : undefined,
    awards: awards && awards.length > 0 ? awards : undefined,
    availability,
    websiteUrl,
    introVideoUrl,
    introVideoDurationSec,
    introVideoTitle,
    profileCompleted: true,
    profileDetailsAdded: true,
    lastLoginAt: nowIso,
  };

  if (existing && chefsById.has(existing.id)) {
    saveDb(chefsDb.map((c) => (c.id === existing.id ? updatedChef : c)), { immediate: true });
  } else {
    saveDb([updatedChef, ...chefsDb], { immediate: true });
  }

  const enriched = enrichChefWithFollows(updatedChef);
  const session = createSessionToken(enriched, Boolean(params.rememberFor30Days));
  return {
    ok: true,
    chef: enriched,
    token: session.token,
    exp: session.exp,
    remembered: session.remembered,
  };
}

export function createChefRecordInDb(
  body: Record<string, unknown>
): { ok: true; chef: Chef } | { ok: false; status: number; error: string } {
  const validation = validateRegistrationPayload(body);
  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }
  if (findChefByEmail(validation.data.email)) {
    return { ok: false, status: 409, error: 'A chef with this email already exists.' };
  }
  const nowIso = new Date().toISOString();
  const newChefId = `chef-${Date.now()}`;
  const persistedAdminAvatar = validation.data.avatar.startsWith('data:image/')
    ? persistChefAvatarDataUrl(newChefId, validation.data.avatar)
    : validation.data.avatar;
  const newChef: Chef = {
    id: newChefId,
    name: validation.data.name,
    email: validation.data.email,
    phone: validation.data.phone,
    currentWorkplace: validation.data.currentWorkplace,
    title: validation.data.title,
    city: validation.data.city,
    country: validation.data.country,
    avatar: persistedAdminAvatar,
    avatarLocked: isCustomUploadedAvatar(persistedAdminAvatar),
    cuisines: validation.data.cuisines,
    experienceYears: validation.data.experienceYears,
    verified: false,
    emailVerified: false,
    profileCompleted: true,
    registeredAt: nowIso,
    bio: validation.data.bio,
    languages: ['English'],
  };
  saveDb([newChef, ...chefsDb]);
  return { ok: true, chef: newChef };
}

export function getSmtpStatus(): boolean {
  return hasSmtpConfigured();
}
