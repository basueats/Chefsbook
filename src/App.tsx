import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import {
  Chef,
  ChefNotification,
  ChefReactionType,
  ChefsPageResponse,
  ChefStory,
  CommunityGroup,
  CommunityPost,
  CulinaryJob,
  ExternalFeedsResponse,
  FeedPostsPageResponse,
  GroundingSource,
  JobTimeframe,
  LiveJobsSyncMeta,
  MessageThread,
  NavSection,
} from './types';
import {
  INITIAL_CHEFS,
  INITIAL_COMMUNITIES,
  INITIAL_JOBS,
  INITIAL_MESSAGES,
  INITIAL_STORIES,
} from './data/seedData';
import { queryFallbackCommunityFeed } from './data/communityFallback';
import { FALLBACK_EXTERNAL_FEEDS } from './data/externalFallback';
import { ChefAuthGate } from './components/ChefAuthGate';
import { PublicHeader } from './components/PublicHeader';
import { FeedFilterState, FeedView } from './components/FeedView';
import { ReelsView } from './components/ReelsView';
import { MediaGalleryView } from './components/MediaGalleryView';
import { CategoryHubView } from './components/CategoryHubView';
import { JobsView } from './components/JobsView';
import { ChefsView } from './components/ChefsView';
import { WhatsAppChatView } from './components/WhatsAppChatView';
import { onAuthStateChanged } from 'firebase/auth';
import {
  adminDeleteChefsFromFirestore,
  adminUpdateFollowersInFirestore,
  auth,
  deleteStoryFromFirestore,
  deleteUserPostFromFirestore,
  ensureChefE2EEIdentityInFirestore,
  fetchAllChefsForAdminFromFirestore,
  fetchDeletedChefsFromFirestore,
  fetchFollowedChefIdsFromFirestore,
  fetchFollowerBoostsFromFirestore,
  fetchMyChefProfileFromFirestore,
  fetchPeerE2EEPublicKeyFromFirestore,
  fetchRealChefsFromFirestore,
  fetchUserPostsFromFirestore,
  getFirebaseIdTokenSilently,
  isBootstrappedAdminEmail,
  isChefMatchedByDeletedTombstones,
  isGoogleAdminSessionActive,
  markFirestoreMessagesRead,
  publishFeedBroadcastToFirestore,
  saveChefFollowToFirestore,
  saveChefProfileToFirestore,
  saveDirectMessageToFirestore,
  saveStoryToFirestore,
  saveUserPostToFirestore,
  signInChefWithGoogle,
  signOutFirebaseChef,
  subscribeActiveStoriesFromFirestore,
  subscribeChefPresenceFromFirestore,
  syncRecoveredPostMediaToFirestore,
  updateChefPresenceInFirestore,
  updateStoryEngagementInFirestore,
  updateUserPostInFirestore,
  WEBSITE_PRESENCE_TTL_MS,
} from './firebase';
import { AdminRegistryView } from './components/AdminRegistryView';
import { EditChefProfileModal } from './components/EditChefProfileModal';
import { NotificationPanel, NotificationToasts } from './components/NotificationCenter';
import { OfflineIndicator } from './components/OfflineIndicator';
import { IOSInstallBanner } from './components/IOSInstallBanner';
import { useAutoNotifications } from './hooks/useAutoNotifications';
import { extractFirstSafeHttpUrl, sanitizeHttpUrl } from './utils/safeLinks';
import {
  ChefE2EEKeyPair,
  encryptMessagePayload,
  EncryptedEnvelope,
  generateE2EEKeyPair,
  getLocalKeyPair,
  isValidPublicKeyJwkString,
  isWebCryptoAvailable,
  saveLocalKeyPair,
} from './utils/e2ee';

function usePersistedState<T>(key: string, fallback: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => {
    try {
      const saved = window.localStorage.getItem(key);
      return saved ? (JSON.parse(saved) as T) : fallback;
    } catch {
      return fallback;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }, [key, state]);

  return [state, setState];
}

const INITIAL_FALLBACK_PAGE = queryFallbackCommunityFeed({
  page: 1,
  limit: 25,
  category: 'All',
  communityId: 'all',
  sort: 'new',
  q: '',
});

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
  !Array.isArray(arr) || arr.length === 0 || (arr.length === 1 && arr[0]?.trim() === 'International');
const isPlaceholderLanguages = (arr?: string[]) =>
  !Array.isArray(arr) || arr.length === 0 || (arr.length === 1 && arr[0]?.trim() === 'English');

const isUsableChefAvatar = (src?: string) =>
  Boolean(src && !src.startsWith('/api/chefs/avatar/'));
const isCustomUploadedPortraitUrl = (src?: string) =>
  Boolean(
    src &&
      (src.startsWith('data:image/') ||
        src.startsWith('/api/feed/media/') ||
        (src.startsWith('https://') &&
          !/lh3\.googleusercontent\.com|googleusercontent\.com\/a\/|wikimedia\.org/i.test(src)))
  );

function mergeRicherChefProfile(base: Chef, incoming: Partial<Chef>): Chef {
  const baseAvatar = isUsableChefAvatar(base.avatar) ? base.avatar : '';
  const incAvatar = isUsableChefAvatar(incoming.avatar) ? incoming.avatar! : '';
  const nextAvatar = isCustomUploadedPortraitUrl(incAvatar)
    ? incAvatar
    : isCustomUploadedPortraitUrl(baseAvatar)
    ? baseAvatar
    : incAvatar || baseAvatar || base.avatar || incoming.avatar || '';

  const pickNonPlaceholderStr = (
    primaryVal: string | undefined,
    secondaryVal: string | undefined,
    isPlaceholder: (s?: string) => boolean,
    fallback: string
  ) => {
    if (!isPlaceholder(primaryVal)) return primaryVal!.trim();
    if (!isPlaceholder(secondaryVal)) return secondaryVal!.trim();
    return (primaryVal || '').trim() || (secondaryVal || '').trim() || fallback;
  };

  const nextExp = Math.max(
    typeof base.experienceYears === 'number' && Number.isFinite(base.experienceYears)
      ? base.experienceYears
      : 0,
    typeof incoming.experienceYears === 'number' && Number.isFinite(incoming.experienceYears)
      ? incoming.experienceYears
      : 0
  );

  const nextFollowers = Math.max(base.followersCount ?? 0, incoming.followersCount ?? 0);
  const nextFollowing = Math.max(base.followingCount ?? 0, incoming.followingCount ?? 0);

  return {
    ...base,
    ...incoming,
    id: base.id || incoming.id || '',
    name:
      incoming.name && incoming.name.trim().length >= 2
        ? incoming.name.trim()
        : base.name,
    email: base.email || incoming.email || '',
    phone: base.phone || incoming.phone || '',
    firebaseUid: base.firebaseUid || incoming.firebaseUid,
    title: pickNonPlaceholderStr(incoming.title, base.title, isPlaceholderTitle, 'Chef'),
    currentWorkplace: pickNonPlaceholderStr(
      incoming.currentWorkplace,
      base.currentWorkplace,
      isPlaceholderWorkplace,
      'Independent Kitchen'
    ),
    city: pickNonPlaceholderStr(incoming.city, base.city, isPlaceholderCity, 'Global'),
    country: pickNonPlaceholderStr(
      incoming.country,
      base.country,
      isPlaceholderCountry,
      'International'
    ),
    bio: pickNonPlaceholderStr(incoming.bio, base.bio, isPlaceholderBio, base.bio || ''),
    cuisines: !isPlaceholderCuisines(incoming.cuisines)
      ? incoming.cuisines!
      : !isPlaceholderCuisines(base.cuisines)
      ? base.cuisines
      : incoming.cuisines?.length
      ? incoming.cuisines
      : base.cuisines,
    languages: !isPlaceholderLanguages(incoming.languages)
      ? incoming.languages!
      : !isPlaceholderLanguages(base.languages)
      ? base.languages
      : incoming.languages?.length
      ? incoming.languages
      : base.languages,
    experienceYears: nextExp,
    headline: (incoming.headline || '').trim() || base.headline,
    certifications: incoming.certifications?.length
      ? incoming.certifications
      : base.certifications,
    learning: incoming.learning?.length ? incoming.learning : base.learning,
    skills: incoming.skills?.length ? incoming.skills : base.skills,
    awards: incoming.awards?.length ? incoming.awards : base.awards,
    availability: (incoming.availability || '').trim() || base.availability,
    websiteUrl: (incoming.websiteUrl || '').trim() || base.websiteUrl,
    introVideoUrl: (incoming.introVideoUrl || '').trim() || base.introVideoUrl,
    introVideoDurationSec: incoming.introVideoDurationSec || base.introVideoDurationSec,
    introVideoTitle: (incoming.introVideoTitle || '').trim() || base.introVideoTitle,
    avatar: nextAvatar,
    avatarLocked: Boolean(
      isCustomUploadedPortraitUrl(nextAvatar) || base.avatarLocked || incoming.avatarLocked
    ),
    verified: Boolean(base.verified || incoming.verified),
    e2eePublicKey: incoming.e2eePublicKey || base.e2eePublicKey,
    followersCount: nextFollowers,
    followingCount: nextFollowing,
    profileCompleted: Boolean(base.profileCompleted || incoming.profileCompleted),
  };
}

const OWN_CHEF_BACKUP_KEY = 'chefsbook_own_profile_backup_v1';

function sanitizeBackupChef(chef: Chef): Chef {
  const safeAvatar =
    chef.avatar &&
    !chef.avatar.startsWith('/api/chefs/avatar/') &&
    chef.avatar.length <= 265_000
      ? chef.avatar
      : '';
  return {
    ...chef,
    avatar: safeAvatar,
  };
}

function saveLocalChefBackup(chef: Chef | null | undefined) {
  if (!chef || typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(OWN_CHEF_BACKUP_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, Chef>) : {};
    const store: Record<string, Chef> =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {};
    const clean = sanitizeBackupChef(chef);
    if (clean.email) {
      store[`email:${clean.email.trim().toLowerCase()}`] = clean;
    }
    if (clean.id) {
      store[`id:${clean.id.trim()}`] = clean;
    }
    const keys = Object.keys(store);
    if (keys.length > 10) {
      for (const oldKey of keys.slice(0, keys.length - 10)) {
        delete store[oldKey];
      }
    }
    window.localStorage.setItem(OWN_CHEF_BACKUP_KEY, JSON.stringify(store));
  } catch {
    // Fallback without avatar if localStorage quota is tight
    try {
      const minimal: Chef = { ...chef, avatar: chef.avatar.startsWith('data:') ? '' : chef.avatar };
      window.localStorage.setItem(
        OWN_CHEF_BACKUP_KEY,
        JSON.stringify({
          ...(minimal.email ? { [`email:${minimal.email.trim().toLowerCase()}`]: minimal } : {}),
          ...(minimal.id ? { [`id:${minimal.id.trim()}`]: minimal } : {}),
        })
      );
    } catch {
      // ignore quota errors
    }
  }
}

function loadLocalChefBackup(chef: Pick<Chef, 'id' | 'email'>): Chef | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(OWN_CHEF_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, Chef>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const emailKey = chef.email ? `email:${chef.email.trim().toLowerCase()}` : '';
    const idKey = chef.id ? `id:${chef.id.trim()}` : '';
    const match = (emailKey && parsed[emailKey]) || (idKey && parsed[idKey]) || null;
    return match && typeof match === 'object' ? match : null;
  } catch {
    return null;
  }
}

const STORY_TTL_MS = 24 * 60 * 60 * 1000;

function isStoryActive24h(story: ChefStory, nowMs = Date.now()): boolean {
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

function formatStoryRelativeTime(story: ChefStory, nowMs = Date.now()): string {
  const createdMs = story.createdAtMs;
  if (!createdMs || createdMs <= 0) return story.timeAgo || 'Just now';
  const diffSec = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return '23h ago';
}

interface LivePresenceRecord {
  chefId: string;
  online: boolean;
  lastActiveAtMs: number;
}

export default function App() {
  // Server-verified session tokens & authenticated records kept in React memory only
  const [authToken, setAuthToken] = useState<string | null>(null);
  const authTokenRef = useRef<string | null>(null);
  authTokenRef.current = authToken;
  const [currentChef, setCurrentChef] = useState<Chef | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(true);
  const [isFirebaseCloudConnected, setIsFirebaseCloudConnected] = useState<boolean>(() =>
    Boolean(auth.currentUser?.emailVerified)
  );
  const [cloudSyncWarning, setCloudSyncWarning] = useState<string>('');
  const [adminToken, setAdminToken] = useState<string | null>(() => {
    try {
      const storedEmail = window.sessionStorage.getItem('chefsbook_admin_email');
      const storedToken = window.sessionStorage.getItem('chefsbook_admin_token');
      if (storedEmail && isBootstrappedAdminEmail(storedEmail) && storedToken) {
        return storedToken;
      }
      window.sessionStorage.removeItem('chefsbook_admin_token');
      window.sessionStorage.removeItem('chefsbook_admin_email');
      return null;
    } catch {
      return null;
    }
  });
  const [adminEmail, setAdminEmail] = useState<string | null>(() => {
    try {
      const storedEmail = window.sessionStorage.getItem('chefsbook_admin_email');
      return storedEmail && isBootstrappedAdminEmail(storedEmail) ? storedEmail : null;
    } catch {
      return null;
    }
  });
  const [followingIds, setFollowingIds] = useState<string[]>([]);
  const followingIdsRef = useRef<string[]>([]);
  followingIdsRef.current = followingIds;
  const viewedPostsSessionRef = useRef<Set<string>>(new Set());
  const [myE2EEKeyPair, setMyE2EEKeyPair] = useState<ChefE2EEKeyPair | null>(null);
  const myE2EEKeyPairRef = useRef<ChefE2EEKeyPair | null>(null);
  myE2EEKeyPairRef.current = myE2EEKeyPair;

  // Sharded 1,000,000+ Chef Directory State
  const [chefs, setChefs] = useState<Chef[]>(INITIAL_CHEFS);
  const [totalChefsCount, setTotalChefsCount] = useState<number>(INITIAL_CHEFS.length);
  const [chefsPage, setChefsPage] = useState<number>(1);
  const [chefsHasMore, setChefsHasMore] = useState<boolean>(false);
  const [chefsLoading, setChefsLoading] = useState<boolean>(false);
  const [chefSearch, setChefSearch] = useState<string>('');
  const [chefCuisineTab, setChefCuisineTab] = useState<string>('All Cuisines');

  // Admin Console Paginated State
  const [adminChefs, setAdminChefs] = useState<Chef[]>([]);
  const [adminTotalCount, setAdminTotalCount] = useState<number>(0);
  const [adminRegisteredCount, setAdminRegisteredCount] = useState<number>(0);
  const [adminEmailVerifiedCount, setAdminEmailVerifiedCount] = useState<number>(0);
  const [adminPage, setAdminPage] = useState<number>(1);
  const [adminHasMore, setAdminHasMore] = useState<boolean>(false);
  const [adminScope, setAdminScope] = useState<'registered' | 'all'>('registered');
  const [adminSearch, setAdminSearch] = useState<string>('');
  const [adminLoading, setAdminLoading] = useState(false);

  const [pendingCloudDeletes, setPendingCloudDeletes] = usePersistedState<
    Array<{ id: string; firebaseUid?: string; email?: string }>
  >('chefsbook_pending_cloud_deletes_v1', []);
  const pendingCloudDeletesRef = useRef(pendingCloudDeletes);
  pendingCloudDeletesRef.current = pendingCloudDeletes;

  // Permanent browser registry of confirmed deleted chefs so cold serverless containers NEVER resurrect them after pendingCloudDeletes flushes.
  const [deletedChefsCache, setDeletedChefsCache] = usePersistedState<
    Array<{ id: string; firebaseUid?: string; email?: string }>
  >('chefsbook_deleted_chefs_cache_v1', []);
  const deletedChefsCacheRef = useRef(deletedChefsCache);
  deletedChefsCacheRef.current = deletedChefsCache;

  const isChefLocallyDeleted = useCallback((chef: { id?: string; firebaseUid?: string; email?: string }) => {
    const emailLower = (chef.email || '').trim().toLowerCase();
    if (emailLower && isBootstrappedAdminEmail(emailLower)) return false;
    const id = (chef.id || '').trim();
    const uid = (chef.firebaseUid || '').trim();
    const detId = uid ? `chef-g-${uid.slice(0, 24)}` : '';
    const idPrefix = id.startsWith('chef-g-') && id.length > 7 ? id.slice(7, 31) : '';
    const checkList = [...pendingCloudDeletesRef.current, ...deletedChefsCacheRef.current];
    if (checkList.length === 0) return false;
    return checkList.some((item) => {
      if (item.email && isBootstrappedAdminEmail(item.email)) return false;
      const itemId = (item.id || '').trim();
      const itemUid = (item.firebaseUid || '').trim();
      const itemEmail = (item.email || '').trim().toLowerCase();
      if (id && itemId && itemId === id) return true;
      if (detId && itemId && itemId === detId) return true;
      if (uid && itemUid && itemUid === uid) return true;
      if (itemUid && id && id === `chef-g-${itemUid.slice(0, 24)}`) return true;
      if (idPrefix && itemUid && itemUid.startsWith(idPrefix)) return true;
      if (emailLower && itemEmail && itemEmail === emailLower) return true;
      return false;
    });
  }, []);

  const recordPermanentDeletedChefs = useCallback(
    (targets: Array<{ id?: string; firebaseUid?: string; email?: string }>) => {
      if (!targets || targets.length === 0) return;
      setDeletedChefsCache((prev) => {
        const byKey = new Map<string, { id: string; firebaseUid?: string; email?: string }>();
        for (const item of prev) {
          if (item.id) byKey.set(item.id, item);
        }
        let changed = false;
        for (const t of targets) {
          const cleanEmail = t.email?.trim().toLowerCase() || undefined;
          if (cleanEmail && isBootstrappedAdminEmail(cleanEmail)) continue;
          const cleanUid = t.firebaseUid?.trim() || undefined;
          const primaryId =
            t.id?.trim() || (cleanUid ? `chef-g-${cleanUid.slice(0, 24)}` : '');
          if (!primaryId) continue;
          const existing = byKey.get(primaryId);
          const merged = {
            id: primaryId,
            firebaseUid: cleanUid ?? existing?.firebaseUid,
            email: cleanEmail ?? existing?.email,
          };
          if (
            !existing ||
            existing.firebaseUid !== merged.firebaseUid ||
            existing.email !== merged.email
          ) {
            byKey.set(primaryId, merged);
            changed = true;
          }
          if (cleanUid) {
            const detId = `chef-g-${cleanUid.slice(0, 24)}`;
            if (detId !== primaryId && !byKey.has(detId)) {
              byKey.set(detId, { id: detId, firebaseUid: cleanUid, email: cleanEmail });
              changed = true;
            }
          }
        }
        if (!changed) return prev;
        return Array.from(byKey.values()).slice(-3000);
      });
    },
    [setDeletedChefsCache]
  );

  const queuePendingCloudDeletes = useCallback(
    (targets: Array<{ id: string; firebaseUid?: string; email?: string }>) => {
      if (!targets || targets.length === 0) return;
      setPendingCloudDeletes((prev) => {
        const byKey = new Map<string, { id: string; firebaseUid?: string; email?: string }>();
        for (const item of prev) {
          if (item.id) byKey.set(item.id, item);
        }
        for (const t of targets) {
          if (!t.id) continue;
          if (t.email && isBootstrappedAdminEmail(t.email)) continue;
          const existing = byKey.get(t.id);
          byKey.set(t.id, {
            id: t.id,
            firebaseUid: t.firebaseUid ?? existing?.firebaseUid,
            email: t.email ?? existing?.email,
          });
        }
        return Array.from(byKey.values()).slice(-1000);
      });
    },
    [setPendingCloudDeletes]
  );

  const clearPendingCloudDeletes = useCallback(
    (targets: Array<{ id: string; firebaseUid?: string; email?: string }>) => {
      const idSet = new Set(targets.map((t) => t.id));
      const uidSet = new Set(targets.map((t) => t.firebaseUid).filter((v): v is string => Boolean(v)));
      const emailSet = new Set(
        targets.map((t) => t.email?.trim().toLowerCase()).filter((v): v is string => Boolean(v))
      );
      setPendingCloudDeletes((prev) =>
        prev.filter((item) => {
          if (idSet.has(item.id)) return false;
          if (item.firebaseUid && uidSet.has(item.firebaseUid)) return false;
          if (item.email && emailSet.has(item.email.trim().toLowerCase())) return false;
          return true;
        })
      );
    },
    [setPendingCloudDeletes]
  );

  const lastColdContainerSyncMsRef = useRef<number>(0);
  const buildAuthHeadersWithFirebase = useCallback(
    async (token: string, extra?: Record<string, string>): Promise<Record<string, string>> => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        ...(extra || {}),
      };
      const fbToken = await getFirebaseIdTokenSilently();
      if (fbToken) {
        headers['X-Firebase-Id-Token'] = fbToken;
      }
      return headers;
    },
    []
  );

  const syncColdContainerWithLocalTombstones = useCallback(
    async (token: string) => {
      const combined = [...pendingCloudDeletesRef.current, ...deletedChefsCacheRef.current];
      if (!token || combined.length === 0) return;
      const now = Date.now();
      if (now - lastColdContainerSyncMsRef.current < 10_000) return;
      lastColdContainerSyncMsRef.current = now;
      const fbToken = await getFirebaseIdTokenSilently();
      const headers = await buildAuthHeadersWithFirebase(token, {
        'Content-Type': 'application/json',
      });
      await fetch('/api/chefs/sync-cloud', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          chefs: [],
          deletedChefs: combined,
          firebaseIdToken: fbToken || undefined,
        }),
      }).catch(() => null);
    },
    [buildAuthHeadersWithFirebase]
  );

  const [activeSection, setActiveSection] = useState<NavSection>(() => {
    if (typeof window === 'undefined') return 'feed';
    const raw = new URLSearchParams(window.location.search).get('section');
    const allowed: NavSection[] = [
      'feed',
      'reels',
      'media',
      'recipes',
      'books',
      'jobs',
      'chefs',
      'messages',
      'admin',
    ];
    return raw && (allowed as string[]).includes(raw) ? (raw as NavSection) : 'feed';
  });
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const p = window.location.pathname.toLowerCase();
    return p === '/admin' || p.startsWith('/admin/');
  });
  const pendingDeepLinkRef = useRef<{ section: NavSection; targetId?: string } | null>(
    (() => {
      if (typeof window === 'undefined') return null;
      const qs = new URLSearchParams(window.location.search);
      const sec = qs.get('section');
      const targetId = qs.get('targetId') || undefined;
      const allowed: NavSection[] = [
        'feed',
        'reels',
        'media',
        'recipes',
        'books',
        'jobs',
        'chefs',
        'messages',
        'admin',
      ];
      if (!sec || !(allowed as string[]).includes(sec)) return null;
      return { section: sec as NavSection, targetId };
    })()
  );
  const [selectedChefId, setSelectedChefId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const qs = new URLSearchParams(window.location.search);
    return qs.get('section') === 'chefs' ? qs.get('targetId') : null;
  });
  const [chatChefId, setChatChefId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const qs = new URLSearchParams(window.location.search);
    return qs.get('section') === 'messages' ? qs.get('targetId') : null;
  });
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [iosInstallGuideOpen, setIosInstallGuideOpen] = useState(false);
  const [messageSendError, setMessageSendError] = useState('');
  const [showSecondLoginBoostModal, setShowSecondLoginBoostModal] = useState(false);
  const [createGroupSignal, setCreateGroupSignal] = useState(0);
  const [createPostSignal, setCreatePostSignal] = useState(0);
  const [focusedPostId, setFocusedPostId] = useState<string | null>(null);
  const [selectedChefDetail, setSelectedChefDetail] = useState<Chef | null>(null);
  const [selectedChefProfilePosts, setSelectedChefProfilePosts] = useState<CommunityPost[]>([]);

  const [communities, setCommunities] = usePersistedState<CommunityGroup[]>(
    'chefsbook_communities_v7',
    INITIAL_COMMUNITIES
  );
  const [rawStories, setRawStories] = usePersistedState<ChefStory[]>(
    'chefsbook_stories_v5',
    INITIAL_STORIES
  );
  const [presenceTickMs, setPresenceTickMs] = useState<number>(() => Date.now());
  const [serverPresenceByChefId, setServerPresenceByChefId] = useState<
    Record<string, LivePresenceRecord>
  >({});
  const [cloudPresenceByChefId, setCloudPresenceByChefId] = useState<
    Record<string, LivePresenceRecord>
  >({});

  // Facebook / Instagram Stories Ranking Algorithm:
  // Boosted priority > Followed Friends & Online Chefs > Likes/Comments engagement > Recency
  const stories = useMemo(() => {
    const now = presenceTickMs;
    const followedSet = new Set(followingIds);
    const chefLookup = new Map<string, Chef>(chefs.map((c) => [c.id, c]));

    const scoreStory = (s: ChefStory): number => {
      const boostBonus = (s.isBoosted ? 1500 : 0) + (s.boostScore || 0) * 5;
      const ownBonus = currentChef && s.chefId === currentChef.id ? 260 : 0;
      const followBonus = followedSet.has(s.chefId) ? 450 : 0;

      const srv = serverPresenceByChefId[s.chefId];
      const cld = cloudPresenceByChefId[s.chefId];
      const chefRec = chefLookup.get(s.chefId);
      const isOnlineNow = Boolean(
        (srv && srv.online && now - srv.lastActiveAtMs <= WEBSITE_PRESENCE_TTL_MS) ||
          (cld && cld.online && now - cld.lastActiveAtMs <= WEBSITE_PRESENCE_TTL_MS) ||
          (chefRec?.isOnline &&
            typeof chefRec.lastActiveAtMs === 'number' &&
            now - chefRec.lastActiveAtMs <= WEBSITE_PRESENCE_TTL_MS)
      );
      const onlineBonus = isOnlineNow ? 320 : 0;

      const engagementBonus =
        (s.likes ?? 0) * 3 +
        (s.comments?.length ?? 0) * 6 +
        Math.min(200, (s.views ?? 1) * 0.1);

      const ageHours = Math.max(0, (now - (s.createdAtMs || now)) / 3_600_000);
      const recencyScore = Math.max(0, 240 - ageHours * 10);

      return boostBonus + ownBonus + followBonus + onlineBonus + engagementBonus + recencyScore;
    };

    return rawStories
      .filter((s) => isStoryActive24h(s, now))
      .map((s) => ({
        ...s,
        likes: s.likes ?? 0,
        views: s.views ?? 1,
        comments: s.comments ?? [],
        timeAgo: formatStoryRelativeTime(s, now),
      }))
      .sort((a, b) => {
        const diff = scoreStory(b) - scoreStory(a);
        if (diff !== 0) return diff;
        return (b.createdAtMs || 0) - (a.createdAtMs || 0);
      });
  }, [
    rawStories,
    presenceTickMs,
    followingIds,
    chefs,
    currentChef,
    serverPresenceByChefId,
    cloudPresenceByChefId,
  ]);
  const [userPosts, setUserPosts] = usePersistedState<CommunityPost[]>('chefsbook_user_uploads_v3', []);
  const userPostsRef = useRef<CommunityPost[]>(userPosts);
  userPostsRef.current = userPosts;
  const [jobs, setJobs] = usePersistedState<CulinaryJob[]>('chefsbook_jobs_v4', INITIAL_JOBS);
  const [threads, setThreads] = usePersistedState<MessageThread[]>(
    'chefsbook_messages_v5',
    INITIAL_MESSAGES
  );
  const threadsRef = useRef<MessageThread[]>(threads);
  threadsRef.current = threads;

  // Sharded 500+ Community Feed State
  const [communityFeedPosts, setCommunityFeedPosts] = useState<CommunityPost[]>(
    () => INITIAL_FALLBACK_PAGE.posts
  );
  const [feedPage, setFeedPage] = useState<number>(1);
  const [feedTotalAll, setFeedTotalAll] = useState<number>(INITIAL_FALLBACK_PAGE.totalAllPosts);
  const feedTotalAllRef = useRef<number>(feedTotalAll);
  feedTotalAllRef.current = feedTotalAll;
  const [feedTotalFiltered, setFeedTotalFiltered] = useState<number>(INITIAL_FALLBACK_PAGE.total);
  const [feedHasMore, setFeedHasMore] = useState<boolean>(INITIAL_FALLBACK_PAGE.hasMore);
  const [feedLoading, setFeedLoading] = useState<boolean>(false);
  const [feedCategoryCounts, setFeedCategoryCounts] = useState<Record<string, number>>(
    () => INITIAL_FALLBACK_PAGE.categoryCounts
  );
  const [feedCommunityCounts, setFeedCommunityCounts] = useState<Record<string, number>>(
    () => INITIAL_FALLBACK_PAGE.communityCounts
  );
  const [feedFilter, setFeedFilter] = useState<FeedFilterState>({
    category: 'All',
    communityId: 'all',
    sort: 'new',
    q: '',
  });
  const feedFilterRef = useRef<FeedFilterState>(feedFilter);
  feedFilterRef.current = feedFilter;
  const feedRequestSeqRef = useRef(0);
  const SEEN_FEED_COUNTS_STORAGE_KEY = 'chefsbook_seen_feed_counts_v2';
  const seenFeedCountsRef = useRef<Record<string, number>>(
    (() => {
      try {
        const raw = window.localStorage.getItem(SEEN_FEED_COUNTS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const clean: Record<string, number> = {};
          for (const [k, v] of Object.entries(parsed).slice(-280)) {
            if (typeof k === 'string' && typeof v === 'number' && v > 0) {
              clean[k] = Math.min(3, Math.floor(v));
            }
          }
          return clean;
        }
        return {};
      } catch {
        return {};
      }
    })()
  );
  const feedSessionSeedRef = useRef<number>(Date.now());
  const [pendingNewPostsCount, setPendingNewPostsCount] = useState<number>(0);
  const [isRefreshingFeed, setIsRefreshingFeed] = useState<boolean>(false);
  const communityFeedPostsRef = useRef<CommunityPost[]>(communityFeedPosts);
  communityFeedPostsRef.current = communityFeedPosts;

  // External feeds extracted automatically for Instagram Chef Reels, Photos/Videos, Recipes (Allrecipes), Books (Chefest)
  const [externalFeeds, setExternalFeeds] = useState<ExternalFeedsResponse>(FALLBACK_EXTERNAL_FEEDS);
  const [syncingExternalKind, setSyncingExternalKind] = useState<
    'media' | 'recipes' | 'books' | 'reels' | null
  >(null);

  // Track seen reels & last opened reel persistently so closing/reopening or switching devices always shows a fresh reel
  const SEEN_REELS_STORAGE_KEY = 'chefsbook_seen_reels_v1';
  const LAST_OPENED_REEL_STORAGE_KEY = 'chefsbook_last_opened_reel_v1';

  const makeFreshReelsSeed = () =>
    ((Math.floor(Math.random() * 1_900_000_000) + 1) ^ (Date.now() & 0x7fffffff)) >>> 0 || 1337;

  const shuffleArrayRandom = <T,>(items: T[]): T[] => {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  };

  const rotateReelsFreshly = (
    list: CommunityPost[],
    seenIds: string[],
    avoidFirstId?: string
  ): CommunityPost[] => {
    if (list.length <= 1) return list;
    const seenSet = new Set(seenIds);
    const unseen = list.filter((r) => !seenSet.has(r.id) && r.id !== avoidFirstId);
    const seen = list.filter((r) => seenSet.has(r.id) || r.id === avoidFirstId);

    if (unseen.length > 0) {
      return [...shuffleArrayRandom(unseen), ...shuffleArrayRandom(seen)];
    }

    // All cached reels have been seen: shuffle randomly and strictly avoid repeating recent opening reels
    const recentAvoid = new Set<string>(
      seenIds.slice(-Math.min(5, Math.max(1, list.length - 1)))
    );
    if (avoidFirstId) recentAvoid.add(avoidFirstId);
    const shuffled = shuffleArrayRandom(list);
    if (shuffled.length > 1 && recentAvoid.has(shuffled[0].id)) {
      const freshIdx = shuffled.findIndex((r) => !recentAvoid.has(r.id));
      if (freshIdx > 0) {
        const [picked] = shuffled.splice(freshIdx, 1);
        shuffled.unshift(picked);
      } else if (avoidFirstId && shuffled[0].id === avoidFirstId) {
        const first = shuffled.shift()!;
        shuffled.push(first);
      }
    }
    return shuffled;
  };

  const seenReelsRef = useRef<string[]>(
    (() => {
      try {
        const raw = window.localStorage.getItem(SEEN_REELS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
          ? parsed.filter((id): id is string => typeof id === 'string').slice(-200)
          : [];
      } catch {
        return [];
      }
    })()
  );
  const lastOpenedReelIdRef = useRef<string>(
    (() => {
      try {
        return window.localStorage.getItem(LAST_OPENED_REEL_STORAGE_KEY) || '';
      } catch {
        return '';
      }
    })()
  );
  const reelsSessionSeedRef = useRef<number>(makeFreshReelsSeed());
  const reelsPollInFlightRef = useRef<boolean>(false);
  const prevActiveSectionForReelsRef = useRef<NavSection>(activeSection);
  const reelsHiddenAtRef = useRef<number>(0);
  // Pre-fetched fresh reels buffer: NEVER mutates active playing reel mid-playback (zero stutter!)
  const pendingFreshReelsRef = useRef<{
    reels: CommunityPost[];
    meta?: ExternalFeedsResponse['meta']['reels'];
  } | null>(null);
  const activeSectionRef = useRef<NavSection>(activeSection);
  activeSectionRef.current = activeSection;
  const externalFeedsReelsLenRef = useRef<number>((externalFeeds.reels || []).length);
  externalFeedsReelsLenRef.current = (externalFeeds.reels || []).length;
  const [reelsRefreshSignal, setReelsRefreshSignal] = useState(0);

  // Live global web jobs auto-fetched every 10 minutes from /api/jobs/live
  const [liveWebJobs, setLiveWebJobs] = useState<CulinaryJob[]>([]);
  const [liveSources, setLiveSources] = useState<GroundingSource[]>([]);
  const [liveSyncMeta, setLiveSyncMeta] = useState<LiveJobsSyncMeta>({
    lastSyncedAt: null,
    nextSyncAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    isSyncing: false,
    error: null,
    regionQuery: 'Global (Worldwide)',
    timeframe: 'all',
  });

  const applyLiveResponse = useCallback(
    (data: {
      jobs?: CulinaryJob[];
      sources?: GroundingSource[];
      lastSyncedAt?: string | null;
      nextSyncAt?: string;
      isSyncing?: boolean;
      error?: string | null;
      lastRegionQuery?: string;
      timeframe?: JobTimeframe;
    }) => {
      if (Array.isArray(data.jobs) && data.jobs.length > 0) {
        setLiveWebJobs(data.jobs);
      }
      if (Array.isArray(data.sources)) {
        setLiveSources(data.sources);
      }
      setLiveSyncMeta((prev) => ({
        lastSyncedAt: data.lastSyncedAt ?? prev.lastSyncedAt,
        nextSyncAt: data.nextSyncAt || new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        isSyncing: Boolean(data.isSyncing),
        error: data.error ?? null,
        regionQuery: data.lastRegionQuery || prev.regionQuery,
        timeframe: data.timeframe || prev.timeframe,
      }));
    },
    []
  );

  const fetchLiveJobsCache = useCallback(async () => {
    try {
      setLiveSyncMeta((prev) => ({ ...prev, isSyncing: true }));
      const res = await fetch('/api/jobs/live');
      const data = await res.json();
      applyLiveResponse(data);
    } catch {
      setLiveSyncMeta((prev) => ({
        ...prev,
        isSyncing: false,
        error: 'Unable to reach live job crawler endpoint.',
      }));
    }
  }, [applyLiveResponse]);

  const handleSyncLiveJobs = useCallback(
    async (region?: string, timeframe?: JobTimeframe) => {
      try {
        setLiveSyncMeta((prev) => ({
          ...prev,
          isSyncing: true,
          error: null,
          regionQuery: region || prev.regionQuery,
          timeframe: timeframe || prev.timeframe || 'all',
        }));
        const res = await fetch('/api/jobs/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            region: region || liveSyncMeta.regionQuery,
            timeframe: timeframe || liveSyncMeta.timeframe || 'all',
          }),
        });
        const data = await res.json();
        applyLiveResponse(data);
      } catch {
        setLiveSyncMeta((prev) => ({
          ...prev,
          isSyncing: false,
          error: 'Live job sync failed. Please retry shortly.',
        }));
      }
    },
    [applyLiveResponse, liveSyncMeta.regionQuery, liveSyncMeta.timeframe]
  );

  const mergeExternalFeeds = useCallback((incoming: ExternalFeedsResponse): ExternalFeedsResponse => {
    return {
      media:
        Array.isArray(incoming.media) && incoming.media.length > 0
          ? incoming.media
          : FALLBACK_EXTERNAL_FEEDS.media,
      recipes:
        Array.isArray(incoming.recipes) && incoming.recipes.length > 0
          ? incoming.recipes
          : FALLBACK_EXTERNAL_FEEDS.recipes,
      books:
        Array.isArray(incoming.books) && incoming.books.length > 0
          ? incoming.books
          : FALLBACK_EXTERNAL_FEEDS.books,
      videos: Array.isArray(incoming.videos) ? incoming.videos : [],
      reels: Array.isArray(incoming.reels) ? incoming.reels : [],
      social: Array.isArray(incoming.social) ? incoming.social : [],
      meta: {
        media: incoming.meta?.media || FALLBACK_EXTERNAL_FEEDS.meta.media,
        recipes: incoming.meta?.recipes || FALLBACK_EXTERNAL_FEEDS.meta.recipes,
        books: incoming.meta?.books || FALLBACK_EXTERNAL_FEEDS.meta.books,
        videos: incoming.meta?.videos,
        reels: incoming.meta?.reels || FALLBACK_EXTERNAL_FEEDS.meta.reels,
        social: incoming.meta?.social || FALLBACK_EXTERNAL_FEEDS.meta.social,
      },
    };
  }, []);

  const fetchExternalFeedsCache = useCallback(async () => {
    try {
      const res = await fetch('/api/feeds/external', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as ExternalFeedsResponse;
        const normalized = mergeExternalFeeds(data);
        setExternalFeeds((prev) => {
          const prevReels = prev.reels || [];
          const normalizedReels = normalized.reels || [];
          // NEVER swap or disrupt active Reels while the chef is watching them!
          if (activeSectionRef.current === 'reels' && prevReels.length > 0) {
            if (normalizedReels.length > 0) {
              pendingFreshReelsRef.current = {
                reels: normalizedReels,
                meta: normalized.meta.reels,
              };
            }
            return {
              ...normalized,
              reels: prevReels,
              meta: {
                ...normalized.meta,
                reels: prev.meta.reels,
              },
            };
          }
          // Randomize incoming reels against seen history so every device/open gets a fresh first reel
          const freshOrderedReels =
            normalizedReels.length > 1
              ? rotateReelsFreshly(
                  normalizedReels,
                  seenReelsRef.current,
                  lastOpenedReelIdRef.current
                )
              : normalizedReels;
          return {
            ...normalized,
            reels: freshOrderedReels,
          };
        });
      }
    } catch {
      // keep fallback external feeds if API unavailable
    }
  }, [mergeExternalFeeds]);

  const handleSyncExternalFeed = useCallback(
    async (kind: 'media' | 'recipes' | 'books' | 'reels') => {
      setSyncingExternalKind(kind);
      try {
        const res = await fetch('/api/feeds/external/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind }),
        });
        if (res.ok) {
          const data = (await res.json()) as ExternalFeedsResponse;
          const normalized = mergeExternalFeeds(data);
          const freshReels =
            (normalized.reels?.length || 0) > 1
              ? rotateReelsFreshly(
                  normalized.reels || [],
                  seenReelsRef.current,
                  lastOpenedReelIdRef.current
                )
              : normalized.reels || [];
          setExternalFeeds({
            ...normalized,
            reels: freshReels,
          });
        }
      } catch {
        // keep current external feeds on static/offline host
      } finally {
        setSyncingExternalKind(null);
      }
    },
    [mergeExternalFeeds]
  );

  const recordSeenFeedIds = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const prev = seenFeedCountsRef.current;
    const next: Record<string, number> = { ...prev };
    let changed = false;
    for (const id of ids) {
      if (!id) continue;
      const currentCount = next[id] || 0;
      if (currentCount < 3) {
        next[id] = currentCount + 1;
        changed = true;
      }
    }
    if (!changed) return;
    const entries = Object.entries(next);
    const trimmed =
      entries.length > 280 ? Object.fromEntries(entries.slice(-280)) : next;
    seenFeedCountsRef.current = trimmed;
    try {
      window.localStorage.setItem(SEEN_FEED_COUNTS_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const getSeenFeedLists = useCallback((): { seenOnceIds: string[]; seenTwiceIds: string[] } => {
    const entries = Object.entries(seenFeedCountsRef.current);
    if (entries.length === 0) return { seenOnceIds: [], seenTwiceIds: [] };
    const seenOnce: string[] = [];
    const seenTwice: string[] = [];
    for (const [id, count] of entries) {
      if (count >= 2) seenTwice.push(id);
      else if (count >= 1) seenOnce.push(id);
    }
    return {
      seenOnceIds: seenOnce.slice(-160),
      seenTwiceIds: seenTwice.slice(-160),
    };
  }, []);

  const fetchCommunityFeedPage = useCallback(
    async (
      pageNum: number,
      filterState: FeedFilterState,
      append: boolean,
      opts?: { refresh?: boolean; seedOverride?: number; excludeSeen?: boolean }
    ) => {
      const seq = ++feedRequestSeqRef.current;
      setFeedLoading(true);
      const applyFeedPageResult = (data: {
        posts: CommunityPost[];
        total: number;
        page: number;
        hasMore: boolean;
        totalAllPosts: number;
        categoryCounts?: Record<string, number>;
        communityCounts?: Record<string, number>;
      }) => {
        setCommunityFeedPosts((prev) => {
          if (!append) {
            const localById = new Map<string, CommunityPost>(
              userPostsRef.current.map((up) => [up.id, up])
            );

            // Preserve server's exact unseen-first live order while hydrating any locally cached media/likes
            const hydrated: CommunityPost[] = data.posts.map((p) => {
              const local = localById.get(p.id);
              if (!local) return p;
              return {
                ...local,
                ...p,
                image: p.image || local.image,
                video: p.video || local.video,
                authorAvatar: local.authorAvatar || p.authorAvatar,
                likes: Math.max(p.likes ?? 0, local.likes ?? 0),
                views: Math.max(p.views ?? 0, local.views ?? 0),
                boostScore: Math.max(p.boostScore ?? 0, local.boostScore ?? 0),
                isBoosted: Boolean(p.isBoosted || local.isBoosted),
                comments:
                  (p.comments?.length || 0) >= (local.comments?.length || 0)
                    ? p.comments
                    : local.comments,
                isUserPost: Boolean(p.isUserPost || local.isUserPost),
              };
            });

            // Only prepend a brand-new local post created within the last 3 minutes if not yet in server batch
            const nowMs = Date.now();
            const qLower = filterState.q.trim().toLowerCase();
            const returnedIds = new Set(hydrated.map((p) => p.id));
            const justPublished = userPostsRef.current.filter((up) => {
              if (up.id.startsWith('sb-gallery-')) return false;
              if (returnedIds.has(up.id)) return false;
              if (filterState.communityId !== 'all' && up.communityId !== filterState.communityId) {
                return false;
              }
              if (qLower) {
                const hay = `${up.title} ${up.body} ${up.authorName} ${up.authorWorkplace} ${up.city}`.toLowerCase();
                if (!hay.includes(qLower)) return false;
              }
              const tsMatch = /(\d{12,14})/.exec(up.id);
              const createdMs =
                up.createdAtMs || (tsMatch ? Number(tsMatch[1]) : 0);
              return createdMs > 0 && nowMs - createdMs < 3 * 60_000;
            });

            return [...justPublished, ...hydrated];
          }
          const existingIds = new Set(prev.map((p) => p.id));
          return [...prev, ...data.posts.filter((p) => !existingIds.has(p.id))];
        });
        // Mark ALL shown posts (including user posts) as seen so reopening/refreshing always rotates fresh content to the top
        recordSeenFeedIds(data.posts.slice(0, 18).map((p) => p.id));
        if (!append) {
          setPendingNewPostsCount(0);
        }
        setFeedPage(data.page);
        setFeedTotalAll(Math.max(data.totalAllPosts, userPostsRef.current.length));
        setFeedTotalFiltered(Math.max(data.total, userPostsRef.current.length));
        setFeedHasMore(data.hasMore);
        setFeedCategoryCounts(data.categoryCounts || {});
        setFeedCommunityCounts(data.communityCounts || {});
      };

      try {
        const seedValue = opts?.seedOverride ?? feedSessionSeedRef.current;
        const includeSeen = opts?.excludeSeen ?? !append;
        const seenLists = includeSeen
          ? getSeenFeedLists()
          : { seenOnceIds: [] as string[], seenTwiceIds: [] as string[] };
        const headers: Record<string, string> = {};
        if (authTokenRef.current) {
          headers.Authorization = `Bearer ${authTokenRef.current}`;
        }

        const fetchViaPostQuery = async () => {
          const res = await fetch('/api/feed/query', {
            method: 'POST',
            headers: {
              ...headers,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              page: pageNum,
              limit: 25,
              category: filterState.category,
              communityId: filterState.communityId,
              sort: filterState.sort,
              q: filterState.q,
              seed: seedValue,
              refresh: Boolean(opts?.refresh),
              seenOnceIds: seenLists.seenOnceIds,
              seenTwiceIds: seenLists.seenTwiceIds,
            }),
            cache: 'no-store',
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const payload = (await res.json()) as FeedPostsPageResponse;
          if (!Array.isArray(payload.posts)) throw new Error('Invalid feed payload');
          return payload;
        };

        const fetchViaCompactGet = async () => {
          const params = new URLSearchParams({
            page: String(pageNum),
            limit: '25',
            category: filterState.category,
            communityId: filterState.communityId,
            sort: filterState.sort,
            q: filterState.q,
            seed: String(seedValue),
            t: String(Date.now()),
          });
          if (opts?.refresh) {
            params.set('refresh', '1');
          }
          const res = await fetch(`/api/feed/posts?${params.toString()}`, {
            headers,
            cache: 'no-store',
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const payload = (await res.json()) as FeedPostsPageResponse;
          if (!Array.isArray(payload.posts)) throw new Error('Invalid feed payload');
          return payload;
        };

        let data: FeedPostsPageResponse;
        try {
          data = await fetchViaPostQuery();
        } catch {
          if (seq !== feedRequestSeqRef.current) return;
          try {
            data = await fetchViaCompactGet();
          } catch (getErr) {
            if (append || pageNum !== 1) throw getErr;
            await new Promise((r) => setTimeout(r, 900));
            if (seq !== feedRequestSeqRef.current) return;
            data = await fetchViaCompactGet();
          }
        }

        if (seq !== feedRequestSeqRef.current) return;
        applyFeedPageResult(data);
      } catch {
        if (seq !== feedRequestSeqRef.current) return;
        const fallback = queryFallbackCommunityFeed({
          page: pageNum,
          limit: 25,
          category: filterState.category,
          communityId: filterState.communityId,
          sort: filterState.sort,
          q: filterState.q,
          userPosts: userPostsRef.current,
        });
        applyFeedPageResult(fallback);
        if (!append && pageNum === 1) {
          window.setTimeout(() => {
            if (seq === feedRequestSeqRef.current && typeof navigator !== 'undefined' && navigator.onLine !== false) {
              void fetchCommunityFeedPage(1, feedFilterRef.current, false, { excludeSeen: true });
            }
          }, 4000);
        }
      } finally {
        if (seq === feedRequestSeqRef.current) {
          setFeedLoading(false);
        }
      }
    },
    [getSeenFeedLists, recordSeenFeedIds]
  );

  const fetchSharedStoriesRef = useRef<
    (tokenOverride?: string, opts?: { refresh?: boolean }) => Promise<void>
  >(async () => {});
  const fetchPublicUserUploadsRef = useRef<() => Promise<void>>(async () => {});
  const lastFeedRefreshRef = useRef<number>(0);
  const refreshFeedFresh = useCallback(
    async (forceNow = false) => {
      const now = Date.now();
      if (!forceNow && now - lastFeedRefreshRef.current < 1500) return;
      lastFeedRefreshRef.current = now;
      feedSessionSeedRef.current = now;
      setIsRefreshingFeed(true);
      try {
        await Promise.allSettled([
          fetchCommunityFeedPage(1, feedFilterRef.current, false, {
            refresh: true,
            seedOverride: now,
            excludeSeen: true,
          }),
          fetchExternalFeedsCache(),
          fetchSharedStoriesRef.current(undefined, { refresh: true }),
          fetchPublicUserUploadsRef.current(),
        ]);
      } finally {
        setIsRefreshingFeed(false);
      }
    },
    [fetchExternalFeedsCache, fetchCommunityFeedPage]
  );

  const fetchChefsDirectory = useCallback(
    async (params: { page: number; q: string; cuisine: string; tokenOverride?: string }) => {
      const token = params.tokenOverride || authToken;
      if (!token) return;
      setChefsLoading(true);
      try {
        const qs = new URLSearchParams({
          page: String(params.page),
          limit: '24',
          q: params.q,
          cuisine: params.cuisine,
        });
        const headers = await buildAuthHeadersWithFirebase(token);
        const res = await fetch(`/api/chefs?${qs.toString()}`, {
          headers,
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as ChefsPageResponse;
        if (Array.isArray(data.chefs)) {
          const activeSelf = currentChefRef.current;
          const selfHasValidAvatar = Boolean(
            activeSelf?.avatar && !activeSelf.avatar.startsWith('/api/chefs/avatar/')
          );
          const visibleChefs = data.chefs.filter((c) => !isChefLocallyDeleted(c));
          const filteredOutCount = data.chefs.length - visibleChefs.length;
          if (filteredOutCount > 0) {
            void syncColdContainerWithLocalTombstones(token);
          }
          const patchedChefs =
            activeSelf && selfHasValidAvatar
              ? visibleChefs.map((c) => {
                  if (c.id !== activeSelf.id) return c;
                  const cHasInline = Boolean(c.avatar && c.avatar.startsWith('data:image/'));
                  const selfHasInline = activeSelf.avatar.startsWith('data:image/');
                  const keepSelfAvatar =
                    selfHasInline ||
                    (!cHasInline && (!c.avatar || c.avatar.startsWith('/api/chefs/avatar/')));
                  return keepSelfAvatar
                    ? { ...c, avatar: activeSelf.avatar, avatarLocked: Boolean(activeSelf.avatarLocked || selfHasInline) }
                    : c;
                })
              : visibleChefs;
          setChefs(patchedChefs);
          setTotalChefsCount(Math.max(patchedChefs.length, (data.total ?? 0) - filteredOutCount));
          setChefsPage(data.page);
          setChefsHasMore(data.hasMore);
        }
      } finally {
        setChefsLoading(false);
      }
    },
    [authToken, isChefLocallyDeleted, buildAuthHeadersWithFirebase, syncColdContainerWithLocalTombstones]
  );

  useEffect(() => {
    if (!selectedChefId || !authToken) {
      setSelectedChefDetail(null);
      setSelectedChefProfilePosts([]);
      return;
    }
    if (isChefLocallyDeleted({ id: selectedChefId })) {
      setSelectedChefId(null);
      setSelectedChefDetail(null);
      setSelectedChefProfilePosts([]);
      return;
    }
    let cancelled = false;
    setSelectedChefDetail((prev) => (prev && prev.id === selectedChefId ? prev : null));
    setSelectedChefProfilePosts((prev) =>
      prev.length > 0 && prev[0].authorId === selectedChefId ? prev : []
    );
    void (async () => {
      try {
        const headers = await buildAuthHeadersWithFirebase(authToken);
        const res = await fetch(`/api/chefs/${encodeURIComponent(selectedChefId)}/profile`, {
          headers,
          cache: 'no-store',
        });
        const data = (res.ok ? await res.json() : null) as
          | { chef?: Chef | null; posts?: CommunityPost[] }
          | null;
        if (cancelled || !data) return;
        if (data.chef) {
          const incomingChef = data.chef;
          if (isChefLocallyDeleted(incomingChef)) {
            setSelectedChefId(null);
            setSelectedChefDetail(null);
            setSelectedChefProfilePosts([]);
            void syncColdContainerWithLocalTombstones(authToken);
            return;
          }
          setSelectedChefDetail((prev) => {
            const self = currentChefRef.current;
            const prevSame = prev && prev.id === incomingChef.id ? prev : null;
            const isSelf = self && self.id === incomingChef.id ? self : null;
            const richestBase =
              prevSame && isSelf
                ? mergeRicherChefProfile(prevSame, isSelf)
                : prevSame || isSelf;
            return richestBase
              ? mergeRicherChefProfile(richestBase, incomingChef)
              : incomingChef;
          });
        } else {
          setSelectedChefDetail((prev) => (prev && prev.id === selectedChefId ? prev : null));
        }
        if (Array.isArray(data.posts)) {
          const safeServerPosts = data.posts.filter(
            (p) => !isChefLocallyDeleted({ id: p.authorId })
          );
          const cloudAuthorPosts = userPostsRef.current.filter(
            (p) => p.authorId === selectedChefId && !isChefLocallyDeleted({ id: p.authorId })
          );
          const mergedById = new Map<string, CommunityPost>();
          for (const p of safeServerPosts) mergedById.set(p.id, p);
          for (const p of cloudAuthorPosts) {
            const existing = mergedById.get(p.id);
            mergedById.set(
              p.id,
              existing
                ? {
                    ...p,
                    ...existing,
                    image: existing.image || p.image,
                    video: existing.video || p.video,
                  }
                : p
            );
          }
          setSelectedChefProfilePosts(
            Array.from(mergedById.values()).sort(
              (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
            )
          );
        }
      } catch {
        // ignore transient network error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    selectedChefId,
    authToken,
    isChefLocallyDeleted,
    buildAuthHeadersWithFirebase,
    syncColdContainerWithLocalTombstones,
  ]);

  const isCurrentChefSoleAdmin = Boolean(currentChef && isBootstrappedAdminEmail(currentChef.email));
  const isStoredAdminSoleEmail = Boolean(adminEmail && isBootstrappedAdminEmail(adminEmail));

  useEffect(() => {
    if (
      (currentChef && !isBootstrappedAdminEmail(currentChef.email) && (adminToken || adminEmail)) ||
      (adminEmail && !isBootstrappedAdminEmail(adminEmail))
    ) {
      setAdminToken(null);
      setAdminEmail(null);
      setAdminChefs([]);
      try {
        window.sessionStorage.removeItem('chefsbook_admin_token');
        window.sessionStorage.removeItem('chefsbook_admin_email');
      } catch {
        // ignore storage errors
      }
    }
  }, [currentChef, adminToken, adminEmail]);

  const effectiveAdminToken = currentChef
    ? isCurrentChefSoleAdmin
      ? adminToken || authToken
      : null
    : isStoredAdminSoleEmail
    ? adminToken
    : null;
  const effectiveAdminEmail = currentChef
    ? isCurrentChefSoleAdmin
      ? adminEmail || currentChef.email
      : null
    : isStoredAdminSoleEmail
    ? adminEmail
    : null;

  const fetchAdminDatabase = useCallback(
    async (opts?: {
      tokenOverride?: string;
      page?: number;
      q?: string;
      scope?: 'registered' | 'all';
    }) => {
      const activeToken = opts?.tokenOverride || effectiveAdminToken;
      if (!activeToken) return;
      const page = opts?.page ?? adminPage;
      const q = opts?.q ?? adminSearch;
      const scope = opts?.scope ?? adminScope;
      setAdminLoading(true);
      try {
        const qs = new URLSearchParams({
          page: String(page),
          limit: '50',
          q,
          scope,
        });
        const headers = await buildAuthHeadersWithFirebase(activeToken);
        const res = await fetch(`/api/admin/chefs?${qs.toString()}`, {
          headers,
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as ChefsPageResponse;
          if (Array.isArray(data.chefs)) {
            const visibleChefs = data.chefs.filter((c) => !isChefLocallyDeleted(c));
            const filteredOutCount = data.chefs.length - visibleChefs.length;
            if (filteredOutCount > 0) {
              void syncColdContainerWithLocalTombstones(activeToken);
            }
            setAdminChefs(visibleChefs);
            setAdminTotalCount(Math.max(visibleChefs.length, (data.total ?? 0) - filteredOutCount));
            setAdminRegisteredCount(
              Math.max(
                visibleChefs.length,
                (data.registeredCount ?? data.total ?? 0) - filteredOutCount
              )
            );
            setAdminEmailVerifiedCount(data.totalEmailVerified ?? 0);
            setAdminPage(data.page);
            setAdminHasMore(data.hasMore);
          }
        } else if (res.status === 401) {
          setAdminToken(null);
          setAdminEmail(null);
          setAdminChefs([]);
          try {
            window.sessionStorage.removeItem('chefsbook_admin_token');
            window.sessionStorage.removeItem('chefsbook_admin_email');
          } catch {
            // ignore storage errors
          }
        }
      } finally {
        setAdminLoading(false);
      }
    },
    [
      effectiveAdminToken,
      adminPage,
      adminSearch,
      adminScope,
      isChefLocallyDeleted,
      buildAuthHeadersWithFirebase,
      syncColdContainerWithLocalTombstones,
    ]
  );

  const fetchPublicUserUploads = useCallback(async () => {
    try {
      const res = await fetch('/api/feed/user-uploads');
      if (!res.ok) return;
      const uploadData = (await res.json()) as { posts?: CommunityPost[] };
      if (Array.isArray(uploadData.posts) && uploadData.posts.length > 0) {
        const serverUploads = uploadData.posts;
        setUserPosts((prev) => {
          const byId = new Map<string, CommunityPost>();
          for (const p of prev) byId.set(p.id, p);
          for (const p of serverUploads) {
            const existing = byId.get(p.id);
            if (!existing) {
              byId.set(p.id, { ...p, isUserPost: true });
            } else {
              byId.set(p.id, {
                ...existing,
                ...p,
                image: p.image || existing.image,
                video: p.video || existing.video,
                authorAvatar: existing.authorAvatar || p.authorAvatar,
                likes: Math.max(p.likes ?? 0, existing.likes ?? 0),
                views: Math.max(p.views ?? 0, existing.views ?? 0),
                boostScore: Math.max(p.boostScore ?? 0, existing.boostScore ?? 0),
                isBoosted: Boolean(p.isBoosted || existing.isBoosted),
                comments:
                  (p.comments?.length || 0) >= (existing.comments?.length || 0)
                    ? p.comments
                    : existing.comments,
                isUserPost: true,
              });
            }
          }
          return Array.from(byId.values());
        });
      }
    } catch {
      // keep local state if endpoint unavailable
    }
  }, [setUserPosts]);
  fetchPublicUserUploadsRef.current = fetchPublicUserUploads;

  useEffect(() => {
    const syncAll = () => {
      fetchLiveJobsCache();
      void fetchPublicUserUploads();
      void refreshFeedFresh(true);
    };
    syncAll();

    // Facebook-style silent live probe every 45s while user is on Feed:
    // Checks for genuinely newer posts without interrupting reading, and surfaces a "New Posts" banner when fresh posts arrive.
    const feedLiveInterval = window.setInterval(() => {
      if (document.visibilityState === 'hidden' || activeSectionRef.current !== 'feed') return;
      const seenLists = getSeenFeedLists();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authTokenRef.current) {
        headers.Authorization = `Bearer ${authTokenRef.current}`;
      }
      void fetch('/api/feed/query', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          page: 1,
          limit: 12,
          category: feedFilterRef.current.category,
          communityId: feedFilterRef.current.communityId,
          sort: feedFilterRef.current.sort,
          q: feedFilterRef.current.q,
          seed: Date.now(),
          refresh: true,
          seenOnceIds: seenLists.seenOnceIds,
          seenTwiceIds: seenLists.seenTwiceIds,
        }),
        cache: 'no-store',
      })
        .then((r) => (r.ok ? (r.json() as Promise<FeedPostsPageResponse>) : null))
        .then((probe) => {
          if (!probe || !Array.isArray(probe.posts)) return;
          if (probe.totalAllPosts >= 500 && communityFeedPostsRef.current.length <= 25 && feedTotalAllRef.current < 500) {
            void fetchCommunityFeedPage(1, feedFilterRef.current, false, { excludeSeen: true });
            return;
          }
          const currentIds = new Set(communityFeedPostsRef.current.slice(0, 15).map((p) => p.id));
          const freshCount = probe.posts.filter((p) => !currentIds.has(p.id)).length;
          if (freshCount > 0) {
            setPendingNewPostsCount(freshCount);
          }
        })
        .catch(() => {});
    }, 45_000);

    const intervalId = window.setInterval(() => {
      fetchLiveJobsCache();
      fetchExternalFeedsCache();
    }, 10 * 60 * 1000);

    const handleResumeSync = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastFeedRefreshRef.current > 15_000) {
        void refreshFeedFresh(false);
      }
    };
    const handleOnlineSync = () => syncAll();
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as
        | {
            chefsbookNav?: boolean;
            section?: NavSection;
            selectedChefId?: string | null;
            chatChefId?: string | null;
            isAdminRoute?: boolean;
          }
        | null;
      const p = window.location.pathname.toLowerCase();
      const qs = new URLSearchParams(window.location.search);

      if (state && state.chefsbookNav) {
        const nextAdmin = Boolean(state.isAdminRoute);
        setIsAdminRoute(nextAdmin);
        if (!nextAdmin && state.section) {
          setActiveSection(state.section);
        }
        setSelectedChefId(state.selectedChefId ?? null);
        setChatChefId(state.chatChefId ?? null);
        window.scrollTo({ top: 0, behavior: 'auto' });
        if (state.section === 'feed' && !nextAdmin) {
          void refreshFeedFresh(false);
        }
        return;
      }

      const nextAdmin = p === '/admin' || p.startsWith('/admin/');
      setIsAdminRoute(nextAdmin);
      if (!nextAdmin) {
        const rawSec = qs.get('section');
        const targetId = qs.get('targetId') || null;
        const allowed: NavSection[] = [
          'feed',
          'reels',
          'media',
          'recipes',
          'books',
          'jobs',
          'chefs',
          'messages',
          'admin',
        ];
        const nextSec: NavSection =
          rawSec && (allowed as string[]).includes(rawSec) ? (rawSec as NavSection) : 'feed';
        setActiveSection(nextSec);
        setSelectedChefId(nextSec === 'chefs' ? targetId : null);
        setChatChefId(nextSec === 'messages' ? targetId : null);
        window.scrollTo({ top: 0, behavior: 'auto' });
        if (nextSec === 'feed') {
          void refreshFeedFresh(false);
        }
      }
    };

    // Seed initial history entry so pressing Back after navigating returns inside the app cleanly
    if (typeof window !== 'undefined' && !window.history.state?.chefsbookNav) {
      const p = window.location.pathname.toLowerCase();
      const qs = new URLSearchParams(window.location.search);
      const rawSec = qs.get('section');
      const targetId = qs.get('targetId') || null;
      const allowed: NavSection[] = [
        'feed',
        'reels',
        'media',
        'recipes',
        'books',
        'jobs',
        'chefs',
        'messages',
        'admin',
      ];
      const initSec: NavSection =
        rawSec && (allowed as string[]).includes(rawSec) ? (rawSec as NavSection) : 'feed';
      const initAdmin = p === '/admin' || p.startsWith('/admin/');
      window.history.replaceState(
        {
          chefsbookNav: true,
          section: initAdmin ? 'admin' : initSec,
          selectedChefId: initSec === 'chefs' ? targetId : null,
          chatChefId: initSec === 'messages' ? targetId : null,
          isAdminRoute: initAdmin,
        },
        '',
        window.location.pathname + window.location.search
      );
    }

    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('focus', handleResumeSync);
    window.addEventListener('pageshow', handleResumeSync);
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('online', handleOnlineSync);
    return () => {
      window.clearInterval(feedLiveInterval);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('focus', handleResumeSync);
      window.removeEventListener('pageshow', handleResumeSync);
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('online', handleOnlineSync);
    };
  }, [fetchLiveJobsCache, fetchExternalFeedsCache, fetchPublicUserUploads, refreshFeedFresh]);

  useEffect(() => {
    if (effectiveAdminToken && (isAdminRoute || activeSection === 'admin')) {
      fetchAdminDatabase({
        tokenOverride: effectiveAdminToken,
        page: adminPage,
        q: adminSearch,
        scope: adminScope,
      });
    }
  }, [effectiveAdminToken, isAdminRoute, activeSection, adminPage, adminSearch, adminScope, fetchAdminDatabase]);

  // Reels helpers and refs are initialized above fetchExternalFeedsCache so external fetches can rotate cleanly

  const rememberOpenedFirstReel = useCallback((reelId: string) => {
    if (!reelId) return;
    lastOpenedReelIdRef.current = reelId;
    try {
      window.localStorage.setItem(LAST_OPENED_REEL_STORAGE_KEY, reelId);
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const markReelSeen = useCallback((reelId: string) => {
    if (!reelId) return;
    const prev = seenReelsRef.current;
    if (prev[prev.length - 1] === reelId) return;
    const next = [...prev.filter((id) => id !== reelId), reelId].slice(-200);
    seenReelsRef.current = next;
    try {
      window.localStorage.setItem(SEEN_REELS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const applyIncomingReelsList = useCallback(
    (incoming: CommunityPost[], meta?: ExternalFeedsResponse['meta']['reels']) => {
      if (incoming.length === 0) return;
      const rotated = rotateReelsFreshly(
        incoming,
        seenReelsRef.current,
        lastOpenedReelIdRef.current
      );
      if (activeSectionRef.current === 'reels' && rotated[0]?.id) {
        rememberOpenedFirstReel(rotated[0].id);
      }
      setExternalFeeds((prev) => {
        const existingReels = prev.reels || [];
        const existingById = new Map(existingReels.map((r) => [r.id, r]));
        const hydratedIncoming = rotated.map((r) => {
          const old = existingById.get(r.id);
          return old
            ? {
                ...r,
                likedByMe: old.likedByMe,
                likes: Math.max(r.likes, old.likes),
                savedByMe: old.savedByMe,
                comments: old.comments.length > r.comments.length ? old.comments : r.comments,
              }
            : r;
        });

        return {
          ...prev,
          reels: hydratedIncoming,
          meta: {
            ...prev.meta,
            reels: meta || prev.meta.reels,
          },
        };
      });
    },
    [rememberOpenedFirstReel]
  );

  // Append unseen reels to the bottom of the queue without jumping or interrupting the currently playing reel
  const appendFreshReelsList = useCallback(
    (incoming: CommunityPost[], meta?: ExternalFeedsResponse['meta']['reels']) => {
      if (incoming.length === 0) return;
      setExternalFeeds((prev) => {
        const existingReels = prev.reels || [];
        const existingIds = new Set(existingReels.map((r) => r.id));
        const unseenIncoming = incoming.filter((r) => !existingIds.has(r.id));
        if (unseenIncoming.length === 0) return prev;
        return {
          ...prev,
          reels: [...existingReels, ...unseenIncoming].slice(0, 80),
          meta: {
            ...prev.meta,
            reels: meta || prev.meta.reels,
          },
        };
      });
    },
    []
  );

  const fetchFreshReelsTick = useCallback(
    async (opts?: {
      forceRotate?: boolean;
      forceRefresh?: boolean;
      bufferOnly?: boolean;
      appendOnly?: boolean;
    }) => {
      if (reelsPollInFlightRef.current) return;
      reelsPollInFlightRef.current = true;
      try {
        const freshSeed = makeFreshReelsSeed();
        reelsSessionSeedRef.current = freshSeed;
        const excludeSet = new Set<string>(seenReelsRef.current.slice(-139));
        if (lastOpenedReelIdRef.current) {
          excludeSet.add(lastOpenedReelIdRef.current);
        }
        const excludeList = Array.from(excludeSet);
        const qs = new URLSearchParams({
          seed: String(freshSeed),
          limit: opts?.appendOnly ? '24' : '16',
          t: `${Date.now()}-${Math.floor(Math.random() * 100000)}`,
        });
        if (excludeList.length > 0) {
          qs.set('exclude', excludeList.join(','));
        }
        if (opts?.forceRefresh) {
          qs.set('refresh', '1');
        }
        const res = await fetch(`/api/feeds/reels?${qs.toString()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as {
          reels?: CommunityPost[];
          meta?: ExternalFeedsResponse['meta']['reels'];
        };
        const incoming = Array.isArray(data.reels) ? data.reels : [];
        if (incoming.length === 0) return;

        if (opts?.appendOnly) {
          appendFreshReelsList(incoming, data.meta);
          return;
        }

        // NEVER overwrite or replace reels mid-watch when the chef is already watching Reels
        const isWatchingReels =
          activeSectionRef.current === 'reels' && externalFeedsReelsLenRef.current > 0;
        if (opts?.bufferOnly || (isWatchingReels && !opts?.forceRotate)) {
          pendingFreshReelsRef.current = { reels: incoming, meta: data.meta };
          return;
        }

        pendingFreshReelsRef.current = null;
        applyIncomingReelsList(incoming, data.meta);
      } catch {
        // ignore transient offline hiccups
      } finally {
        reelsPollInFlightRef.current = false;
      }
    },
    [applyIncomingReelsList, appendFreshReelsList]
  );

  // Immediately rotate already-loaded reels locally so reopening Reels ALWAYS starts on a fresh reel with zero lag
  const rotateExistingReelsForFreshOpen = useCallback(() => {
    setExternalFeeds((prev) => {
      const existingReels = prev.reels || [];
      if (existingReels.length <= 1) return prev;
      const rotated = rotateReelsFreshly(
        existingReels,
        seenReelsRef.current,
        lastOpenedReelIdRef.current
      );
      if (rotated[0]?.id) {
        rememberOpenedFirstReel(rotated[0].id);
      }
      return {
        ...prev,
        reels: rotated,
      };
    });
    setReelsRefreshSignal((s) => s + 1);
  }, [rememberOpenedFirstReel]);

  // Called ONLY after a reel plays completely to the end (`onEnded`)
  const handleReelCompleted = useCallback(
    (completedReelId: string, isLastInBatch: boolean) => {
      markReelSeen(completedReelId);
      reelsSessionSeedRef.current = makeFreshReelsSeed();
      const buffered = pendingFreshReelsRef.current;

      if (isLastInBatch) {
        if (buffered && buffered.reels.length > 0) {
          const unseen = buffered.reels.filter((r) => r.id !== completedReelId);
          pendingFreshReelsRef.current = null;
          if (unseen.length > 0) {
            appendFreshReelsList(unseen, buffered.meta);
          }
        }
        void fetchFreshReelsTick({ appendOnly: true });
      }
    },
    [markReelSeen, appendFreshReelsList, fetchFreshReelsTick]
  );

  // Load fresh randomized reels on every app boot and when reopening/returning to the app
  useEffect(() => {
    reelsSessionSeedRef.current = makeFreshReelsSeed();
    void fetchFreshReelsTick({ forceRotate: true, forceRefresh: false });

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        reelsHiddenAtRef.current = Date.now();
        return;
      }
      const hiddenDurationMs = reelsHiddenAtRef.current ? Date.now() - reelsHiddenAtRef.current : 0;
      reelsHiddenAtRef.current = 0;

      // If user closed/backgrounded the mobile app/browser for >= 15s and reopened directly onto Reels,
      // serve a fresh reel immediately; brief interruptions never disturb active playback.
      if (activeSectionRef.current === 'reels' && externalFeedsReelsLenRef.current > 0) {
        if (hiddenDurationMs >= 15_000) {
          rotateExistingReelsForFreshOpen();
          void fetchFreshReelsTick({ appendOnly: true });
        }
        return;
      }
      void fetchFreshReelsTick({ forceRotate: true, forceRefresh: false });
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        if (activeSectionRef.current === 'reels' && externalFeedsReelsLenRef.current > 0) {
          rotateExistingReelsForFreshOpen();
          void fetchFreshReelsTick({ appendOnly: true });
        } else {
          void fetchFreshReelsTick({ forceRotate: true, forceRefresh: false });
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [fetchFreshReelsTick, rotateExistingReelsForFreshOpen]);

  // Every single time Reels is opened (or closed and reopened), immediately serve a fresh unseen reel
  // without ever interrupting an active watching session.
  useEffect(() => {
    const prevSection = prevActiveSectionForReelsRef.current;
    prevActiveSectionForReelsRef.current = activeSection;

    if (activeSection === 'reels') {
      if (prevSection !== 'reels') {
        if (pendingFreshReelsRef.current && pendingFreshReelsRef.current.reels.length > 0) {
          const staged = pendingFreshReelsRef.current;
          pendingFreshReelsRef.current = null;
          applyIncomingReelsList(staged.reels, staged.meta);
          setReelsRefreshSignal((s) => s + 1);
          void fetchFreshReelsTick({ appendOnly: true });
        } else if (externalFeedsReelsLenRef.current > 0) {
          rotateExistingReelsForFreshOpen();
          void fetchFreshReelsTick({ appendOnly: true });
        } else {
          void fetchFreshReelsTick({ forceRotate: true, forceRefresh: false });
        }
      } else if (externalFeedsReelsLenRef.current === 0) {
        void fetchFreshReelsTick({ forceRotate: true, forceRefresh: false });
      }
      return;
    }

    // When closing/leaving Reels, immediately stage a brand-new shuffled batch for the next open
    if (prevSection === 'reels') {
      void fetchFreshReelsTick({ bufferOnly: true, forceRefresh: false });
      return;
    }

    if (activeSection === 'feed' || activeSection === 'media') {
      if (externalFeedsReelsLenRef.current === 0) {
        void fetchFreshReelsTick({ forceRotate: false, forceRefresh: false });
      }
    }
  }, [activeSection, applyIncomingReelsList, fetchFreshReelsTick, rotateExistingReelsForFreshOpen]);

  // Auto-fetch 100+ real embedded Photos, Allrecipes Recipes, and Chefest Books when opening those sections
  const autoSyncedSectionRef = useRef<Record<string, boolean>>({});
  useEffect(() => {
    if (
      activeSection !== 'media' &&
      activeSection !== 'recipes' &&
      activeSection !== 'books'
    ) {
      return;
    }
    const kind = activeSection;
    const needsFreshBatch =
      !externalFeeds.meta[kind].lastSyncedAt || externalFeeds[kind].length < 20;
    if (
      needsFreshBatch &&
      !autoSyncedSectionRef.current[kind] &&
      syncingExternalKind !== kind
    ) {
      autoSyncedSectionRef.current[kind] = true;
      void handleSyncExternalFeed(kind);
    }
  }, [activeSection, externalFeeds, syncingExternalKind, handleSyncExternalFeed]);

  // Merge live server-backed & Firestore direct message threads chronologically with strict ID deduplication & monotonic receipt status
  const handleMergeServerThreads = useCallback(
    (serverThreads: MessageThread[]) => {
      if (serverThreads.length === 0) return;
      const statusRank: Record<string, number> = {
        sending: 0,
        sent: 1,
        delivered: 2,
        seen: 3,
      };
      setThreads((prev) => {
        const byParticipant = new Map<string, MessageThread>();
        for (const t of prev) {
          byParticipant.set(t.participantId, t);
        }
        for (const st of serverThreads) {
          const existing = byParticipant.get(st.participantId);
          if (!existing) {
            byParticipant.set(st.participantId, st);
          } else {
            const msgById = new Map<string, MessageThread['messages'][number]>();
            for (const m of existing.messages) {
              msgById.set(m.id, m);
            }
            for (const m of st.messages) {
              const old = msgById.get(m.id);
              if (!old) {
                msgById.set(m.id, m);
              } else {
                const oldRank = statusRank[old.status || 'sent'] ?? 1;
                const newRank = statusRank[m.status || 'sent'] ?? 1;
                msgById.set(m.id, {
                  ...old,
                  ...m,
                  // Preserve locally decrypted or optimistic text/image if server only returned ciphertext
                  text: m.text || old.text,
                  image: m.image || old.image,
                  status: newRank >= oldRank ? m.status || old.status : old.status,
                  deliveredAtMs: Math.max(old.deliveredAtMs || 0, m.deliveredAtMs || 0) || undefined,
                  seenAtMs: Math.max(old.seenAtMs || 0, m.seenAtMs || 0) || undefined,
                  notificationSent: Boolean(old.notificationSent || m.notificationSent),
                  pushDeliveredCount: Math.max(old.pushDeliveredCount || 0, m.pushDeliveredCount || 0),
                  encrypted: Boolean(old.encrypted || m.encrypted),
                });
              }
            }
            const mergedMessages = Array.from(msgById.values()).sort(
              (a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0)
            );
            const hasUnreadThem = mergedMessages.some(
              (m) => m.sender === 'them' && m.status !== 'seen'
            );
            byParticipant.set(st.participantId, {
              ...existing,
              ...st,
              participantName: st.participantName || existing.participantName,
              participantAvatar: st.participantAvatar || existing.participantAvatar,
              unread: Boolean(st.unread && hasUnreadThem),
              messages: mergedMessages,
            });
          }
        }
        return Array.from(byParticipant.values());
      });
    },
    [setThreads]
  );

  // Always-on automatic notifications + Web Push for lock-screen alerts + E2EE server thread decryption
  const {
    notifications,
    unreadCount: unreadNotificationsCount,
    activeToasts,
    dismissToast,
    markRead: markNotificationsRead,
    pollNow,
    decryptThreadsIfNeeded,
    supportsPush,
    notificationPermission,
    pushSubscribed,
    requestNotificationsNow,
    ensureOsNotificationPermission,
  } = useAutoNotifications({
    currentChef,
    authToken: authToken || '',
    activeSection,
    myPrivateKeyJwk: myE2EEKeyPair?.privateKeyJwk,
    onServerThreads: handleMergeServerThreads,
  });

  // Navigate directly to the relevant section when tapping a lock-screen or OS push notification
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const payload = event.data as
        | { type?: string; targetSection?: NavSection; targetId?: string }
        | undefined;
      if (!payload || payload.type !== 'CHEFSBOOK_NOTIFICATION_CLICK') return;
      if (payload.targetSection === 'messages') {
        if (payload.targetId) setChatChefId(payload.targetId);
        setSelectedChefId(null);
        setActiveSection('messages');
      } else if (payload.targetSection === 'chefs') {
        if (payload.targetId) setSelectedChefId(payload.targetId);
        setActiveSection('chefs');
      } else if (payload.targetSection) {
        setSelectedChefId(null);
        setActiveSection(payload.targetSection);
        if (payload.targetSection === 'feed' && payload.targetId) {
          setFocusedPostId(payload.targetId);
        }
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, []);

  const handleMarkThreadRead = useCallback(
    (participantId: string) => {
      const targetThread = threadsRef.current.find((t) => t.participantId === participantId);
      const unreadMsgIds = targetThread
        ? targetThread.messages
            .filter((m) => m.sender === 'them' && m.status !== 'seen')
            .map((m) => m.id)
        : [];
      if (unreadMsgIds.length > 0) {
        void markFirestoreMessagesRead(unreadMsgIds).catch(() => {});
      }
      const nowMs = Date.now();
      setThreads((prev) =>
        prev.map((t) =>
          t.participantId === participantId
            ? {
                ...t,
                unread: false,
                messages: t.messages.map((m) =>
                  m.sender === 'them'
                    ? {
                        ...m,
                        status: 'seen',
                        deliveredAtMs: m.deliveredAtMs || nowMs,
                        seenAtMs: m.seenAtMs || nowMs,
                      }
                    : m
                ),
              }
            : t
        )
      );
      if (authTokenRef.current) {
        void fetch(`/api/messages/threads/${encodeURIComponent(participantId)}/read`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${authTokenRef.current}` },
        }).catch(() => {});
      }
    },
    [setThreads]
  );

  const handleChangeFeedFilter = useCallback(
    (next: Partial<FeedFilterState>) => {
      feedSessionSeedRef.current = Date.now();
      setFeedFilter((prev) => {
        const merged = { ...prev, ...next };
        void fetchCommunityFeedPage(1, merged, false, {
          refresh: true,
          seedOverride: feedSessionSeedRef.current,
          excludeSeen: true,
        });
        return merged;
      });
    },
    [fetchCommunityFeedPage]
  );

  const handleLoadMoreFeedPosts = useCallback(() => {
    if (feedLoading || !feedHasMore) return;
    void fetchCommunityFeedPage(feedPage + 1, feedFilter, true, { excludeSeen: false });
  }, [feedLoading, feedHasMore, feedPage, feedFilter, fetchCommunityFeedPage]);

  const handleChefQueryChange = useCallback(
    (next: { page?: number; q?: string; cuisine?: string }) => {
      const nextPage = next.page ?? chefsPage;
      const nextQ = next.q ?? chefSearch;
      const nextCuisine = next.cuisine ?? chefCuisineTab;
      if (next.page !== undefined) setChefsPage(next.page);
      if (next.q !== undefined) setChefSearch(next.q);
      if (next.cuisine !== undefined) setChefCuisineTab(next.cuisine);
      fetchChefsDirectory({ page: nextPage, q: nextQ, cuisine: nextCuisine });
    },
    [chefsPage, chefSearch, chefCuisineTab, fetchChefsDirectory]
  );

  const handleAdminQueryChange = useCallback(
    (next: { page?: number; q?: string; scope?: 'registered' | 'all' }) => {
      if (next.page !== undefined) setAdminPage(next.page);
      if (next.q !== undefined) setAdminSearch(next.q);
      if (next.scope !== undefined) setAdminScope(next.scope);
    },
    []
  );

  const combinedJobs: CulinaryJob[] = [
    ...jobs.filter((j) => !j.isLiveSynced && !liveWebJobs.some((lj) => lj.id === j.id)),
    ...liveWebJobs,
  ];
  const displayJobs: CulinaryJob[] = combinedJobs.length > 0 ? combinedJobs : jobs;

  const hydrateFollowsAndUserPosts = useCallback(async (token: string) => {
    try {
      const [followsRes, uploadsRes] = await Promise.all([
        fetch('/api/chefs/follows', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        }).catch(() => null),
        fetch('/api/feed/user-uploads').catch(() => null),
      ]);

      if (followsRes?.ok) {
        const followData = (await followsRes.json()) as {
          followingIds?: string[];
          countsByChefId?: Record<string, { followersCount: number; followingCount: number }>;
          followersCount?: number;
          followingCount?: number;
          myFollowersCount?: number;
          myFollowingCount?: number;
        };
        if (Array.isArray(followData.followingIds)) {
          setFollowingIds(followData.followingIds);
        }
        const countsMap = followData.countsByChefId || {};
        if (Object.keys(countsMap).length > 0) {
          setChefs((prev) =>
            prev.map((c) => {
              const entry = countsMap[c.id];
              return entry
                ? {
                    ...c,
                    followersCount: Math.max(c.followersCount ?? 0, entry.followersCount),
                    followingCount: Math.max(c.followingCount ?? 0, entry.followingCount),
                  }
                : c;
            })
          );
          setSelectedChefDetail((prev) => {
            if (!prev) return prev;
            const entry = countsMap[prev.id];
            return entry
              ? {
                  ...prev,
                  followersCount: Math.max(prev.followersCount ?? 0, entry.followersCount),
                  followingCount: Math.max(prev.followingCount ?? 0, entry.followingCount),
                }
              : prev;
          });
        }
        const selfId = currentChefRef.current?.id;
        const selfCounts = selfId ? countsMap[selfId] : undefined;
        const resolvedFollowers =
          typeof followData.myFollowersCount === 'number'
            ? followData.myFollowersCount
            : typeof followData.followersCount === 'number'
            ? followData.followersCount
            : selfCounts?.followersCount;
        const resolvedFollowing =
          typeof followData.myFollowingCount === 'number'
            ? followData.myFollowingCount
            : typeof followData.followingCount === 'number'
            ? followData.followingCount
            : selfCounts?.followingCount;

        if (typeof resolvedFollowers === 'number' || typeof resolvedFollowing === 'number') {
          setCurrentChef((prev) =>
            prev
              ? {
                  ...prev,
                  followersCount: Math.max(
                    prev.followersCount ?? 0,
                    resolvedFollowers ?? 0
                  ),
                  followingCount: Math.max(
                    prev.followingCount ?? 0,
                    resolvedFollowing ?? 0
                  ),
                }
              : prev
          );
        }
      }

      if (uploadsRes?.ok) {
        const uploadData = (await uploadsRes.json()) as { posts?: CommunityPost[] };
        if (Array.isArray(uploadData.posts) && uploadData.posts.length > 0) {
          const serverUploads = uploadData.posts;
          setUserPosts((prev) => {
            const byId = new Map<string, CommunityPost>();
            for (const p of prev) byId.set(p.id, p);
            for (const p of serverUploads) {
              const existing = byId.get(p.id);
              if (!existing) {
                byId.set(p.id, { ...p, isUserPost: true });
              } else {
                byId.set(p.id, {
                  ...existing,
                  ...p,
                  image: p.image || existing.image,
                  video: p.video || existing.video,
                  authorAvatar: existing.authorAvatar || p.authorAvatar,
                  likes: Math.max(p.likes ?? 0, existing.likes ?? 0),
                  views: Math.max(p.views ?? 0, existing.views ?? 0),
                  boostScore: Math.max(p.boostScore ?? 0, existing.boostScore ?? 0),
                  isBoosted: Boolean(p.isBoosted || existing.isBoosted),
                  comments:
                    (p.comments?.length || 0) >= (existing.comments?.length || 0)
                      ? p.comments
                      : existing.comments,
                  isUserPost: true,
                });
              }
            }
            return Array.from(byId.values());
          });
        }
      }
    } catch {
      // keep local state if hydration endpoint unavailable
    }
  }, [setUserPosts]);

  const mergeSharedStories = useCallback(
    (incoming: ChefStory[]) => {
      const now = Date.now();
      setRawStories((prev) => {
        const byId = new Map<string, ChefStory>();
        for (const s of prev) {
          if (isStoryActive24h(s, now)) byId.set(s.id, s);
        }
        for (const s of incoming) {
          if (!isStoryActive24h(s, now)) continue;
          const existing = byId.get(s.id);
          if (!existing) {
            byId.set(s.id, s);
          } else {
            const commentMap = new Map<
              string,
              { id: string; author: string; text: string; time: string }
            >();
            for (const c of [...(existing.comments || []), ...(s.comments || [])]) {
              const key = c.id || `${c.author.toLowerCase()}::${c.text.toLowerCase()}`;
              if (!commentMap.has(key)) commentMap.set(key, c);
            }
            byId.set(s.id, {
              ...existing,
              ...s,
              mediaImage: s.mediaImage || existing.mediaImage,
              mediaVideo: s.mediaVideo || existing.mediaVideo,
              likes: Math.max(s.likes ?? 0, existing.likes ?? 0),
              likedByMe:
                typeof s.likedByMe === 'boolean' ? s.likedByMe : existing.likedByMe,
              views: Math.max(s.views ?? 1, existing.views ?? 1),
              boostScore: Math.max(s.boostScore ?? 0, existing.boostScore ?? 0),
              isBoosted: Boolean(s.isBoosted || existing.isBoosted),
              comments: Array.from(commentMap.values()).slice(-100),
            });
          }
        }
        return Array.from(byId.values())
          .sort((a, b) => {
            const boostFlagDiff = (b.isBoosted ? 1 : 0) - (a.isBoosted ? 1 : 0);
            if (boostFlagDiff !== 0) return boostFlagDiff;
            const boostScoreDiff = (b.boostScore || 0) - (a.boostScore || 0);
            if (boostScoreDiff !== 0) return boostScoreDiff;
            return (b.createdAtMs || 0) - (a.createdAtMs || 0);
          })
          .slice(0, 200);
      });
    },
    [setRawStories]
  );

  const fetchSharedStories = useCallback(
    async (tokenOverride?: string, opts?: { refresh?: boolean }) => {
      const token = tokenOverride || authTokenRef.current;
      if (!token) return;
      try {
        const qs = new URLSearchParams({ t: String(Date.now()) });
        if (opts?.refresh) qs.set('refresh', '1');
        const res = await fetch(`/api/stories?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as { stories?: ChefStory[] };
        if (Array.isArray(data.stories)) {
          mergeSharedStories(data.stories);
        }
      } catch {
        // ignore transient offline error
      }
    },
    [mergeSharedStories]
  );
  fetchSharedStoriesRef.current = fetchSharedStories;

  const uploadChefClipVideo = useCallback(
    async (
      file: File,
      durationSec: number,
      context: 'feed' | 'story'
    ): Promise<{ videoUrl?: string; error?: string }> => {
      if (file.size > 35 * 1024 * 1024) {
        return { error: 'Video must be 35 MB or smaller. Please select a shorter clip.' };
      }
      const token = authTokenRef.current;
      if (token) {
        try {
          const res = await fetch('/api/chefs/me/video', {
            method: 'POST',
            headers: {
              'Content-Type': file.type || 'video/mp4',
              'x-video-duration': String(Math.max(1, Math.round(durationSec || 15))),
              'x-video-context': context,
              Authorization: `Bearer ${token}`,
            },
            body: file,
          });
          const rawText = await res.text();
          let data: { videoUrl?: string; error?: string } = {};
          try {
            data = rawText ? (JSON.parse(rawText) as { videoUrl?: string; error?: string }) : {};
          } catch {
            data = {};
          }
          if (res.ok && data.videoUrl) {
            return { videoUrl: data.videoUrl };
          }
          if (res.status === 413 && file.size > 2_800_000) {
            return {
              error: 'Video exceeds the 4.5 MB hosted upload limit. Please select a shorter clip.',
            };
          }
          if (res.status >= 400 && res.status < 500 && res.status !== 413) {
            return { error: data.error || 'Could not upload video. Please try another clip.' };
          }
        } catch {
          // fallback below for compact clips
        }
      }
      if (file.size <= 2_800_000) {
        try {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () =>
              typeof reader.result === 'string'
                ? resolve(reader.result)
                : reject(new Error('Could not read video file.'));
            reader.onerror = () => reject(new Error('Failed to read video file.'));
            reader.readAsDataURL(file);
          });
          if (dataUrl) return { videoUrl: dataUrl };
        } catch {
          // fall through to error below
        }
      }
      return {
        error: 'Video upload failed or exceeded size limit. Please choose a shorter MP4 or WebM clip.',
      };
    },
    []
  );

  const fetchLivePresence = useCallback(async (tokenOverride?: string) => {
    const token = tokenOverride || authTokenRef.current;
    if (!token) return;
    try {
      const res = await fetch('/api/presence', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        presenceByChefId?: Record<string, LivePresenceRecord>;
      };
      if (data.presenceByChefId && typeof data.presenceByChefId === 'object') {
        setServerPresenceByChefId(data.presenceByChefId);
        setPresenceTickMs(Date.now());
      }
    } catch {
      // ignore transient network error
    }
  }, []);

  const handleAuthenticated = useCallback(
    (payload: {
      token: string;
      chef: Chef;
      chefs: Chef[];
      totalChefsCapacity?: number;
      fromCookieRestore?: boolean;
    }) => {
      const cachedBackup = !isChefLocallyDeleted(payload.chef)
        ? loadLocalChefBackup(payload.chef)
        : null;
      const hydratedChef = cachedBackup
        ? mergeRicherChefProfile(payload.chef, cachedBackup)
        : payload.chef;
      saveLocalChefBackup(hydratedChef);

      setAuthToken(payload.token);
      setCurrentChef(hydratedChef);
      if (payload.chefs.length > 0) {
        setChefs(
          payload.chefs
            .filter((c) => !isChefLocallyDeleted(c))
            .map((c) => (c.id === hydratedChef.id ? hydratedChef : c))
        );
      }
      if (cachedBackup && payload.token) {
        void buildAuthHeadersWithFirebase(payload.token, {
          'Content-Type': 'application/json',
        })
          .then((hdrs) =>
            fetch('/api/chefs/sync-cloud', {
              method: 'POST',
              headers: hdrs,
              body: JSON.stringify({ chefs: [hydratedChef] }),
            })
          )
          .catch(() => null);
      }
      if (typeof payload.totalChefsCapacity === 'number') {
        setTotalChefsCount(payload.totalChefsCapacity);
      }
      setChefsHasMore(true);
      const deepLink = pendingDeepLinkRef.current;
      pendingDeepLinkRef.current = null;
      if (deepLink) {
        setActiveSection(deepLink.section);
        if (deepLink.section === 'messages' && deepLink.targetId) {
          setChatChefId(deepLink.targetId);
          setSelectedChefId(null);
        } else if (deepLink.section === 'chefs' && deepLink.targetId) {
          setSelectedChefId(deepLink.targetId);
        } else {
          setSelectedChefId(null);
        }
      } else {
        setActiveSection('feed');
        setSelectedChefId(null);
      }
      setRestoringSession(false);

      // Show optional dismissible profile-boost prompt ONLY on the user's 2nd explicit login if profile details are still minimal
      const dismissKey = `chefsbook_boost_prompt_dismissed_${hydratedChef.id}`;
      let alreadyDismissed = false;
      try {
        alreadyDismissed = window.localStorage.getItem(dismissKey) === '1';
      } catch {
        alreadyDismissed = false;
      }
      if (
        !payload.fromCookieRestore &&
        (hydratedChef.loginCount ?? 1) === 2 &&
        !hydratedChef.profileDetailsAdded &&
        !alreadyDismissed
      ) {
        setShowSecondLoginBoostModal(true);
      } else {
        setShowSecondLoginBoostModal(false);
      }

      fetchChefsDirectory({ page: 1, q: '', cuisine: 'All Cuisines', tokenOverride: payload.token });
      void hydrateFollowsAndUserPosts(payload.token);
      void fetchSharedStories(payload.token);
      void fetchLivePresence(payload.token);
      void refreshFeedFresh(true);
      // Immediately refresh fresh unseen reels on login
      reelsSessionSeedRef.current = Date.now();
      void fetchFreshReelsTick({ forceRotate: true, forceRefresh: true });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [
      buildAuthHeadersWithFirebase,
      fetchChefsDirectory,
      hydrateFollowsAndUserPosts,
      fetchSharedStories,
      fetchLivePresence,
      refreshFeedFresh,
      fetchFreshReelsTick,
      isChefLocallyDeleted,
    ]
  );

  const handleAuthenticatedRef = useRef(handleAuthenticated);
  handleAuthenticatedRef.current = handleAuthenticated;

  // Restore 30-day Remember Me Email OTP cookie session once on startup (no Google Auth)
  useEffect(() => {
    let cancelled = false;

    const restoreCookieSession = async () => {
      try {
        const res = await fetch('/api/auth/session', { credentials: 'include' });
        if (res.ok) {
          const text = await res.text();
          const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          if (!cancelled && data.authenticated === true && data.token && data.chef) {
            handleAuthenticatedRef.current({
              token: data.token as string,
              chef: data.chef as Chef,
              chefs: Array.isArray(data.chefs) ? (data.chefs as Chef[]) : INITIAL_CHEFS,
              totalChefsCapacity:
                typeof data.totalChefsCapacity === 'number' ? data.totalChefsCapacity : undefined,
              fromCookieRestore: true,
            });
            return;
          }
        }
      } catch {
        // ignore if server session API unavailable
      } finally {
        if (!cancelled) setRestoringSession(false);
      }
    };

    void restoreCookieSession();

    return () => {
      cancelled = true;
    };
  }, []);

  // Initialize client-side P2P ECDH P-256 identity keypair immediately on login (works for Google & Email OTP chefs)
  useEffect(() => {
    if (!currentChef || !authToken || !isWebCryptoAvailable()) return;
    let cancelled = false;

    const bootstrapE2EE = async () => {
      let kp: ChefE2EEKeyPair | null = null;
      if (auth.currentUser && auth.currentUser.emailVerified) {
        kp = await ensureChefE2EEIdentityInFirestore(currentChef.id).catch(() => null);
      }
      if (!kp) {
        kp = getLocalKeyPair(currentChef.id);
      }
      if (!kp) {
        kp = await generateE2EEKeyPair().catch(() => null);
        if (kp) saveLocalKeyPair(currentChef.id, kp);
      }
      if (!kp || cancelled) return;

      setMyE2EEKeyPair(kp);
      setCurrentChef((prev) =>
        prev && prev.e2eePublicKey !== kp!.publicKeyJwk
          ? { ...prev, e2eePublicKey: kp!.publicKeyJwk }
          : prev
      );

      // Publish our ECDH P-256 public key to the server directory so peers can encrypt P2P messages immediately
      void fetch('/api/chefs/e2ee-key', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ publicKeyJwk: kp.publicKeyJwk }),
      }).catch(() => {});
    };

    void bootstrapE2EE();
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser && !cancelled) {
        void bootstrapE2EE();
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [currentChef?.id, authToken]);

  const currentChefRef = useRef<Chef | null>(currentChef);
  useEffect(() => {
    currentChefRef.current = currentChef;
  }, [currentChef]);

  // Keep Firebase verified cloud sync status reactive across Email OTP & Google sign-ins
  useEffect(() => {
    setIsFirebaseCloudConnected(Boolean(auth.currentUser?.emailVerified));
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      const connected = Boolean(fbUser?.emailVerified);
      setIsFirebaseCloudConnected(connected);
      if (connected) {
        setCloudSyncWarning('');
      }
    });
    return () => unsub();
  }, []);

  // Permanent Cloud Firestore sync & rehydration so real chefs, locked portraits, follows, & chef posts survive restarts
  useEffect(() => {
    const activeChefId = currentChef?.id;
    if (!activeChefId || !authToken) return;
    let cancelled = false;
    const activeChefDetIdFromFb = (uid?: string) => (uid ? `chef-g-${uid.slice(0, 24)}` : '');

    const runCloudSync = async () => {
      const initialActiveChef = currentChefRef.current;
      if (!auth.currentUser || !initialActiveChef) return;

      // 1. Merge per-browser local backup + Cloud Firestore profile & follower boost FIRST so cold-start placeholders never mask saved data
      const localBackup = loadLocalChefBackup(initialActiveChef);
      let activeChef = localBackup
        ? mergeRicherChefProfile(initialActiveChef, localBackup)
        : initialActiveChef;
      try {
        const myCloudProfile = await fetchMyChefProfileFromFirestore(activeChef.id);
        if (!cancelled && myCloudProfile && !isChefLocallyDeleted(myCloudProfile)) {
          activeChef = mergeRicherChefProfile(activeChef, myCloudProfile);
          saveLocalChefBackup(activeChef);
          setCurrentChef((prev) =>
            prev && prev.id === activeChef.id ? mergeRicherChefProfile(prev, activeChef) : prev
          );
          setSelectedChefDetail((prev) =>
            prev && prev.id === activeChef.id ? mergeRicherChefProfile(prev, activeChef) : prev
          );
        }
      } catch {
        // ignore if Firestore temporarily unavailable
      }

      if (activeChef.profileCompleted !== false) {
        const profileSyncOutcome = await saveChefProfileToFirestore(activeChef, {
          forceOverwrite: true,
        }).catch(() => ({ ok: false, synced: false as const, reason: 'error' as const }));
        if (!cancelled && profileSyncOutcome.synced) {
          saveLocalChefBackup(activeChef);
          setCloudSyncWarning('');
        }
      }
      // Ensure our E2EE public key is published on chefsPublic/{uid} after profile write
      void ensureChefE2EEIdentityInFirestore(activeChef.id)
        .then((kp) => {
          if (kp && !cancelled) setMyE2EEKeyPair(kp);
        })
        .catch(() => {});

      try {
        // Flush any queued admin deletions to Cloud Firestore FIRST before pulling cloud records
        const pendingQueue = pendingCloudDeletesRef.current;
        if (isGoogleAdminSessionActive() && pendingQueue.length > 0) {
          const flushRes = await adminDeleteChefsFromFirestore(pendingQueue).catch(() => ({
            deletedCount: 0,
            cloudSynced: false,
          }));
          if (flushRes.cloudSynced) {
            clearPendingCloudDeletes(pendingQueue);
          }
        }

        const fbUser = auth.currentUser;
        const isAdminCloudUser = Boolean(fbUser?.emailVerified && isBootstrappedAdminEmail(fbUser.email));
        const [cloudChefsRaw, deletedInfo, boostMap] = await Promise.all([
          isAdminCloudUser
            ? fetchAllChefsForAdminFromFirestore()
            : fetchRealChefsFromFirestore(),
          fetchDeletedChefsFromFirestore(),
          fetchFollowerBoostsFromFirestore(),
        ]);

        if (deletedInfo.entries.length > 0) {
          recordPermanentDeletedChefs(deletedInfo.entries);
        }

        if (
          isChefMatchedByDeletedTombstones(deletedInfo, activeChef) ||
          isChefLocallyDeleted(activeChef)
        ) {
          if (!cancelled) {
            void handleLogoutRef.current?.();
          }
          return;
        }

        const safeCloudChefs = cloudChefsRaw
          .filter((c) => !isChefMatchedByDeletedTombstones(deletedInfo, c) && !isChefLocallyDeleted(c))
          .map((c) => {
            const detId = c.firebaseUid ? `chef-g-${c.firebaseUid.slice(0, 24)}` : '';
            const boost = Math.max(boostMap[c.id] ?? 0, detId ? boostMap[detId] ?? 0 : 0);
            return boost > (c.followersCount ?? 0) ? { ...c, followersCount: boost } : c;
          });
        const combinedDeletedByKey = new Map<
          string,
          { id: string; firebaseUid?: string; email?: string }
        >();
        for (const item of [
          ...deletedInfo.entries,
          ...pendingCloudDeletesRef.current,
          ...deletedChefsCacheRef.current,
        ]) {
          const cleanId = (item.id || '').trim();
          const cleanUid = (item.firebaseUid || '').trim() || undefined;
          const cleanEmail =
            'email' in item && typeof item.email === 'string'
              ? item.email.trim().toLowerCase() || undefined
              : undefined;
          if (cleanEmail && isBootstrappedAdminEmail(cleanEmail)) continue;
          const key = cleanId || (cleanUid ? `chef-g-${cleanUid.slice(0, 24)}` : '');
          if (!key) continue;
          const prevEntry = combinedDeletedByKey.get(key);
          combinedDeletedByKey.set(key, {
            id: key,
            firebaseUid: cleanUid ?? prevEntry?.firebaseUid,
            email: cleanEmail ?? prevEntry?.email,
          });
        }
        const combinedDeletedEntries = Array.from(combinedDeletedByKey.values());
        const isDeletedChefOrAuthorId = (chefLike: { id?: string; firebaseUid?: string; email?: string }) =>
          isChefMatchedByDeletedTombstones(deletedInfo, chefLike) || isChefLocallyDeleted(chefLike);

        if (!cancelled && combinedDeletedEntries.length > 0) {
          setAdminChefs((prev) => prev.filter((c) => !isDeletedChefOrAuthorId(c)));
          setSelectedChefDetail((prev) => (prev && isDeletedChefOrAuthorId(prev) ? null : prev));
          setUserPosts((prev) => prev.filter((p) => !isDeletedChefOrAuthorId({ id: p.authorId })));
          setCommunityFeedPosts((prev) =>
            prev.filter((p) => !isDeletedChefOrAuthorId({ id: p.authorId }))
          );
          setRawStories((prev) => prev.filter((s) => !isDeletedChefOrAuthorId({ id: s.chefId })));
        }

        const activeDetId = fbUser?.uid ? `chef-g-${fbUser.uid.slice(0, 24)}` : '';
        const myDirectBoost = Math.max(
          boostMap[activeChef.id] ?? 0,
          activeDetId ? boostMap[activeDetId] ?? 0 : 0
        );
        const myCloudMatch = safeCloudChefs.find(
          (c) =>
            c.id === activeChef.id ||
            (activeChef.email && c.email?.toLowerCase() === activeChef.email.toLowerCase()) ||
            (fbUser?.uid && (c.firebaseUid === fbUser.uid || c.id === activeDetId))
        );
        if (myCloudMatch || myDirectBoost > (activeChef.followersCount ?? 0)) {
          const patch: Partial<Chef> = myCloudMatch
            ? {
                ...myCloudMatch,
                followersCount: Math.max(myCloudMatch.followersCount ?? 0, myDirectBoost),
              }
            : { followersCount: myDirectBoost };
          activeChef = mergeRicherChefProfile(activeChef, patch);
          saveLocalChefBackup(activeChef);
          if (!cancelled) {
            setCurrentChef((prev) =>
              prev && prev.id === activeChef.id ? mergeRicherChefProfile(prev, patch) : prev
            );
            setSelectedChefDetail((prev) =>
              prev && prev.id === activeChef.id ? mergeRicherChefProfile(prev, patch) : prev
            );
          }
        }

        if (!cancelled) {
          setChefs((prev) => {
            const byKey = new Map<string, Chef>();
            for (const c of prev) {
              if (!isDeletedChefOrAuthorId(c)) {
                const detId = c.firebaseUid ? `chef-g-${c.firebaseUid.slice(0, 24)}` : '';
                const boost = Math.max(boostMap[c.id] ?? 0, detId ? boostMap[detId] ?? 0 : 0);
                byKey.set(
                  c.id,
                  boost > (c.followersCount ?? 0) ? { ...c, followersCount: boost } : c
                );
              }
            }
            for (const c of safeCloudChefs) {
              const existing = byKey.get(c.id);
              byKey.set(c.id, existing ? mergeRicherChefProfile(existing, c) : c);
            }
            byKey.set(activeChef.id, activeChef);
            const merged = Array.from(byKey.values());
            setTotalChefsCount((prevCount) => Math.max(prevCount, merged.length));
            return merged;
          });
        }

        const serverSyncChefs = safeCloudChefs.some(
          (c) =>
            c.id === activeChef.id ||
            (activeChef.email && c.email?.toLowerCase() === activeChef.email.toLowerCase())
        )
          ? safeCloudChefs.map((c) =>
              c.id === activeChef.id ||
              (activeChef.email && c.email?.toLowerCase() === activeChef.email.toLowerCase())
                ? mergeRicherChefProfile(c, activeChef)
                : c
            )
          : [activeChef, ...safeCloudChefs];
        const serverSyncBoosts: Record<string, number> = { ...boostMap };
        if ((activeChef.followersCount ?? 0) > (serverSyncBoosts[activeChef.id] ?? 0)) {
          serverSyncBoosts[activeChef.id] = activeChef.followersCount!;
        }

        const syncToken = effectiveAdminToken || authToken;
        const fbIdToken = await getFirebaseIdTokenSilently();
        const syncHeaders = await buildAuthHeadersWithFirebase(syncToken, {
          'Content-Type': 'application/json',
        });
        const syncRes = await fetch('/api/chefs/sync-cloud', {
          method: 'POST',
          headers: syncHeaders,
          body: JSON.stringify({
            chefs: serverSyncChefs,
            deletedChefs: combinedDeletedEntries,
            followerBoosts: serverSyncBoosts,
            firebaseIdToken: fbIdToken || undefined,
          }),
        }).catch(() => null);

        if (!cancelled && syncRes?.ok && effectiveAdminToken) {
          void fetchAdminDatabase({ tokenOverride: effectiveAdminToken });
        }
      } catch {
        // ignore if Firestore unavailable
      }

      try {
        const cloudFollowing = await fetchFollowedChefIdsFromFirestore();
        if (!cancelled && cloudFollowing.length > 0) {
          setFollowingIds((prev) => Array.from(new Set([...prev, ...cloudFollowing])));
        }
      } catch {
        // ignore follow sync error
      }

      try {
        const cloudPosts = await fetchUserPostsFromFirestore();
        if (cancelled) return;

        const ownUnsyncedOrRepairable = userPostsRef.current.filter((localPost) => {
          if (localPost.id.startsWith('sb-gallery-')) return false;
          const isOwn =
            localPost.authorId === activeChef.id ||
            (activeChefDetIdFromFb(auth.currentUser?.uid) &&
              localPost.authorId === activeChefDetIdFromFb(auth.currentUser?.uid)) ||
            localPost.authorName.trim().toLowerCase() === activeChef.name.trim().toLowerCase();
          const match = cloudPosts.find((cp) => cp.id === localPost.id);
          return (!match && isOwn) || Boolean(localPost.image && (!match || !match.image));
        });

        for (const localPost of ownUnsyncedOrRepairable) {
          const match = cloudPosts.find((cp) => cp.id === localPost.id);
          if (!match) {
            void saveUserPostToFirestore(localPost, localPost.image).catch(() => {});
          } else if (localPost.image && !match.image) {
            void syncRecoveredPostMediaToFirestore(localPost).catch(() => {});
          }
        }

        if (cloudPosts.length > 0) {
          setUserPosts((prev) => {
            const byId = new Map<string, CommunityPost>();
            for (const p of prev) byId.set(p.id, p);
            for (const cp of cloudPosts) {
              const existing = byId.get(cp.id);
              if (!existing) {
                byId.set(cp.id, cp);
              } else {
                byId.set(cp.id, {
                  ...cp,
                  ...existing,
                  image: existing.image || cp.image,
                  video: existing.video || cp.video,
                  likes: Math.max(cp.likes ?? 0, existing.likes ?? 0),
                  views: Math.max(cp.views ?? 0, existing.views ?? 0),
                  boostScore: Math.max(cp.boostScore ?? 0, existing.boostScore ?? 0),
                  isBoosted: Boolean(cp.isBoosted || existing.isBoosted),
                });
              }
            }
            return Array.from(byId.values());
          });

          // Hydrate matching feed posts AND rehydrate cold server container so profile post lists stay complete
          const cloudById = new Map<string, CommunityPost>(cloudPosts.map((cp) => [cp.id, cp]));
          setCommunityFeedPosts((prev) =>
            prev.map((p) => {
              const cp = cloudById.get(p.id);
              if (!cp) return p;
              return {
                ...p,
                image: p.image || cp.image,
                video: p.video || cp.video,
                likes: Math.max(p.likes ?? 0, cp.likes ?? 0),
                views: Math.max(p.views ?? 0, cp.views ?? 0),
                boostScore: Math.max(p.boostScore ?? 0, cp.boostScore ?? 0),
                isBoosted: Boolean(p.isBoosted || cp.isBoosted),
              };
            })
          );
        }

        const postsToPushToServer = Array.from(
          new Map<string, CommunityPost>(
            [...userPostsRef.current.filter((p) => !p.id.startsWith('sb-gallery-')), ...cloudPosts].map(
              (p) => [p.id, p]
            )
          ).values()
        );
        const postSyncToken = effectiveAdminToken || authToken;
        if (postSyncToken && postsToPushToServer.length > 0) {
          void fetch('/api/feed/sync-cloud', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${postSyncToken}`,
            },
            body: JSON.stringify({ posts: postsToPushToServer }),
          }).catch(() => null);
        }
      } catch {
        // ignore if Firestore unavailable
      }
    };

    if (auth.currentUser) {
      void runCloudSync();
    }
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser && !cancelled) {
        void runCloudSync();
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [
    currentChef?.id,
    authToken,
    effectiveAdminToken,
    fetchAdminDatabase,
    setUserPosts,
    isChefLocallyDeleted,
    recordPermanentDeletedChefs,
    buildAuthHeadersWithFirebase,
    clearPendingCloudDeletes,
  ]);

  // Active Website-Only Presence + Shared 24-Hour Story Subscriptions & Periodic Expiry Pruner
  useEffect(() => {
    const expiryPruner = window.setInterval(() => {
      const now = Date.now();
      setPresenceTickMs(now);
      setRawStories((prev) => {
        const filtered = prev.filter((s) => isStoryActive24h(s, now));
        return filtered.length === prev.length ? prev : filtered;
      });
    }, 15_000);
    return () => window.clearInterval(expiryPruner);
  }, [setRawStories]);

  useEffect(() => {
    if (!currentChef || !authToken) return;
    let cancelled = false;
    let unsubCloudStories: (() => void) | null = null;
    let unsubCloudPresence: (() => void) | null = null;

    const sendHeartbeat = (online: boolean) => {
      if (!authToken) return;
      const isOnlineNow = online && (typeof navigator === 'undefined' || navigator.onLine !== false);
      if (isOnlineNow) {
        void fetch('/api/presence/heartbeat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ online: true }),
          keepalive: true,
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data: { presenceByChefId?: Record<string, LivePresenceRecord> } | null) => {
            if (!cancelled && data?.presenceByChefId) {
              setServerPresenceByChefId(data.presenceByChefId);
              setPresenceTickMs(Date.now());
            }
          })
          .catch(() => {});
      } else {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
            navigator.sendBeacon(
              '/api/presence/offline',
              new Blob([JSON.stringify({ token: authToken, online: false })], {
                type: 'application/json',
              })
            );
          }
        } catch {
          // fallback below
        }
        void fetch('/api/presence/offline', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'Chefsbook-Client',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ token: authToken, online: false }),
          keepalive: true,
        }).catch(() => {});
      }

      if (auth.currentUser?.emailVerified) {
        void updateChefPresenceInFirestore(currentChef.id, isOnlineNow).catch(() => {});
      }
    };

    const bindCloudListeners = () => {
      if (!auth.currentUser) return;
      if (!unsubCloudStories) {
        unsubCloudStories = subscribeActiveStoriesFromFirestore((cloudStories) => {
          if (cancelled) return;
          mergeSharedStories(cloudStories);
          if (cloudStories.length > 0 && authToken) {
            void fetch('/api/stories/sync-cloud', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify({ stories: cloudStories }),
            }).catch(() => {});
          }
        });
      }
      if (!unsubCloudPresence) {
        unsubCloudPresence = subscribeChefPresenceFromFirestore((map) => {
          if (cancelled) return;
          setCloudPresenceByChefId(map);
          setPresenceTickMs(Date.now());
        });
      }
    };

    if (document.visibilityState === 'visible') {
      sendHeartbeat(true);
    }
    void fetchSharedStories(authToken);
    void fetchLivePresence(authToken);
    bindCloudListeners();

    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser && !cancelled) {
        bindCloudListeners();
        if (document.visibilityState === 'visible') {
          void updateChefPresenceInFirestore(currentChef.id, true).catch(() => {});
        }
      }
    });

    const heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat(true);
      }
    }, 20_000);

    const presencePollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchLivePresence(authToken);
      }
    }, 12_000);

    const storiesPollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchSharedStories(authToken);
      }
    }, 25_000);

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        sendHeartbeat(false);
      } else {
        sendHeartbeat(true);
        void fetchLivePresence(authToken);
        void fetchSharedStories(authToken);
      }
    };
    const handleFocusOrShow = () => {
      if (document.visibilityState !== 'hidden') {
        sendHeartbeat(true);
        void fetchLivePresence(authToken);
        void fetchSharedStories(authToken);
      }
    };
    const handlePageExit = () => {
      sendHeartbeat(false);
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocusOrShow);
    window.addEventListener('pageshow', handleFocusOrShow);
    window.addEventListener('online', handleFocusOrShow);
    window.addEventListener('offline', handlePageExit);
    window.addEventListener('pagehide', handlePageExit);
    window.addEventListener('beforeunload', handlePageExit);

    return () => {
      cancelled = true;
      window.clearInterval(heartbeatTimer);
      window.clearInterval(presencePollTimer);
      window.clearInterval(storiesPollTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocusOrShow);
      window.removeEventListener('pageshow', handleFocusOrShow);
      window.removeEventListener('online', handleFocusOrShow);
      window.removeEventListener('offline', handlePageExit);
      window.removeEventListener('pagehide', handlePageExit);
      window.removeEventListener('beforeunload', handlePageExit);
      unsubAuth();
      unsubCloudStories?.();
      unsubCloudPresence?.();
    };
  }, [currentChef?.id, authToken, fetchLivePresence, fetchSharedStories, mergeSharedStories]);

  const handleLogout = async () => {
    const logoutChefId = currentChef?.id;
    const logoutToken = authToken;
    if (logoutChefId && auth.currentUser?.emailVerified) {
      void updateChefPresenceInFirestore(logoutChefId, false).catch(() => {});
    }
    setAuthToken(null);
    setCurrentChef(null);
    setAdminToken(null);
    setAdminEmail(null);
    setAdminChefs([]);
    setFollowingIds([]);
    setSelectedChefId(null);
    setActiveSection('feed');
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'Chefsbook-Client',
          ...(logoutToken ? { Authorization: `Bearer ${logoutToken}` } : {}),
        },
      });
    } catch {
      // ignore if static hosting
    }
    await signOutFirebaseChef();
  };

  const handleLogoutRef = useRef<() => Promise<void>>(handleLogout);
  handleLogoutRef.current = handleLogout;

  const handleAdminAuthenticated = (payload: { token: string; adminEmail: string }) => {
    setAdminToken(payload.token);
    setAdminEmail(payload.adminEmail);
    try {
      window.sessionStorage.setItem('chefsbook_admin_token', payload.token);
      window.sessionStorage.setItem('chefsbook_admin_email', payload.adminEmail);
    } catch {
      // ignore storage errors
    }
    fetchAdminDatabase({ tokenOverride: payload.token, page: 1, q: '', scope: 'registered' });
  };

  const handleAdminLogout = () => {
    setAdminToken(null);
    setAdminEmail(null);
    setAdminChefs([]);
    try {
      window.sessionStorage.removeItem('chefsbook_admin_token');
      window.sessionStorage.removeItem('chefsbook_admin_email');
    } catch {
      // ignore storage errors
    }
  };

  const handleViewPost = useCallback(
    (postId: string) => {
      if (!postId || viewedPostsSessionRef.current.has(postId)) return;
      viewedPostsSessionRef.current.add(postId);
      const applyView = (list: CommunityPost[]) =>
        list.map((p) => (p.id === postId ? { ...p, views: (p.views ?? 12) + 1 } : p));
      setUserPosts(applyView);
      setCommunityFeedPosts(applyView);
      setExternalFeeds((prev) => ({
        ...prev,
        media: applyView(prev.media),
        recipes: applyView(prev.recipes),
        books: applyView(prev.books),
        reels: applyView(prev.reels || []),
        social: applyView(prev.social || []),
      }));
      if (authTokenRef.current) {
        void fetch(`/api/feed/posts/${encodeURIComponent(postId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authTokenRef.current}`,
          },
          body: JSON.stringify({ action: 'view' }),
        }).catch(() => {});
      }
    },
    [setUserPosts]
  );

  const pushNavHistory = useCallback(
    (next: {
      section: NavSection;
      selectedChefId?: string | null;
      chatChefId?: string | null;
      isAdminRoute?: boolean;
    }) => {
      if (typeof window === 'undefined') return;
      const admin = Boolean(next.isAdminRoute);
      const chefId = next.selectedChefId ?? null;
      const msgId = next.chatChefId ?? null;
      let targetUrl = '/';
      if (admin) {
        targetUrl = '/admin';
      } else if (next.section === 'chefs' && chefId) {
        targetUrl = `/?section=chefs&targetId=${encodeURIComponent(chefId)}`;
      } else if (next.section === 'messages' && msgId) {
        targetUrl = `/?section=messages&targetId=${encodeURIComponent(msgId)}`;
      } else if (next.section !== 'feed') {
        targetUrl = `/?section=${encodeURIComponent(next.section)}`;
      }

      const prevState = window.history.state as
        | {
            chefsbookNav?: boolean;
            section?: NavSection;
            selectedChefId?: string | null;
            chatChefId?: string | null;
            isAdminRoute?: boolean;
          }
        | null;
      const isSame =
        prevState?.chefsbookNav &&
        prevState.section === next.section &&
        (prevState.selectedChefId ?? null) === chefId &&
        (prevState.chatChefId ?? null) === msgId &&
        Boolean(prevState.isAdminRoute) === admin;
      if (isSame) return;

      window.history.pushState(
        {
          chefsbookNav: true,
          section: next.section,
          selectedChefId: chefId,
          chatChefId: msgId,
          isAdminRoute: admin,
        },
        '',
        targetUrl
      );
    },
    []
  );

  const navigateAdminRoute = useCallback(
    (open: boolean) => {
      pushNavHistory({
        section: open ? 'admin' : 'feed',
        selectedChefId: null,
        chatChefId: null,
        isAdminRoute: open,
      });
      setIsAdminRoute(open);
      if (!open) {
        setActiveSection('feed');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [pushNavHistory]
  );

  const mutateExternalFeeds = useCallback(
    (transform: (list: CommunityPost[]) => CommunityPost[]) => {
      setExternalFeeds((prev) => ({
        ...prev,
        media: transform(prev.media),
        recipes: transform(prev.recipes),
        books: transform(prev.books),
        reels: transform(prev.reels || []),
        social: transform(prev.social || []),
      }));
    },
    []
  );

  const handleToggleChefVerified = async (chefId: string) => {
    if (!effectiveAdminToken) return;
    try {
      const headers = await buildAuthHeadersWithFirebase(effectiveAdminToken);
      const res = await fetch(`/api/admin/chefs/${encodeURIComponent(chefId)}/verify`, {
        method: 'PATCH',
        headers,
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.chefs)) {
          const visible = (data.chefs as Chef[]).filter((c) => !isChefLocallyDeleted(c));
          setAdminChefs(visible);
          setChefs(visible.map((c: Chef) => ({ ...c, phone: '', email: '' })));
        }
      }
    } catch {
      // ignore transient network failure
    }
  };

  const handlePostBoosted = (updatedPost: CommunityPost) => {
    const patchList = (list: CommunityPost[]) =>
      list.map((p) => (p.id === updatedPost.id ? { ...p, ...updatedPost } : p));
    setUserPosts(patchList);
    setCommunityFeedPosts(patchList);
    mutateExternalFeeds(patchList);
    void saveUserPostToFirestore(updatedPost).catch(() => {});
  };

  const handleBulkBoosted = () => {
    void refreshFeedFresh(true);
  };

  const handleStoryBoosted = (updatedStory: ChefStory) => {
    setRawStories((prev) => {
      const exists = prev.some((s) => s.id === updatedStory.id);
      const next = exists
        ? prev.map((s) =>
            s.id === updatedStory.id
              ? { ...s, ...updatedStory, likedByMe: s.likedByMe }
              : s
          )
        : [updatedStory, ...prev];
      return next.sort((a, b) => {
        const boostFlagDiff = (b.isBoosted ? 1 : 0) - (a.isBoosted ? 1 : 0);
        if (boostFlagDiff !== 0) return boostFlagDiff;
        const boostScoreDiff = (b.boostScore || 0) - (a.boostScore || 0);
        if (boostScoreDiff !== 0) return boostScoreDiff;
        return (b.createdAtMs || 0) - (a.createdAtMs || 0);
      });
    });
    void updateStoryEngagementInFirestore(updatedStory, { includeBoostFields: true }).catch(
      () => {}
    );
  };

  const handleBulkStoriesBoosted = () => {
    void fetchSharedStories();
  };

  const handleFollowersBoosted = async (updatedChefs: Chef[]): Promise<boolean> => {
    if (updatedChefs.length === 0) return false;
    const byId = new Map(updatedChefs.map((c) => [c.id, c]));
    setChefs((prev) =>
      prev.map((c) => (byId.has(c.id) ? { ...c, followersCount: byId.get(c.id)!.followersCount } : c))
    );
    setAdminChefs((prev) =>
      prev.map((c) => (byId.has(c.id) ? { ...c, followersCount: byId.get(c.id)!.followersCount } : c))
    );
    setCurrentChef((prev) => {
      if (!prev || !byId.has(prev.id)) return prev;
      const updatedSelf = { ...prev, followersCount: byId.get(prev.id)!.followersCount };
      saveLocalChefBackup(updatedSelf);
      return updatedSelf;
    });
    setSelectedChefDetail((prev) =>
      prev && byId.has(prev.id)
        ? { ...prev, followersCount: byId.get(prev.id)!.followersCount }
        : prev
    );
    if (!isGoogleAdminSessionActive()) {
      return false;
    }
    const results = await Promise.all(
      updatedChefs.map((c) =>
        typeof c.followersCount === 'number'
          ? adminUpdateFollowersInFirestore({
              id: c.id,
              firebaseUid: c.firebaseUid,
              email: c.email,
              followersCount: c.followersCount,
            }).catch(() => false)
          : Promise.resolve(false)
      )
    );
    return results.some(Boolean);
  };

  const handleAdminChefUpdated = (updatedChef: Chef) => {
    setAdminChefs((prev) => prev.map((c) => (c.id === updatedChef.id ? updatedChef : c)));
    const isHiddenOrBlocked =
      updatedChef.accountStatus === 'hidden' || updatedChef.accountStatus === 'blocked';
    setChefs((prev) => {
      if (isHiddenOrBlocked) {
        return prev.filter((c) => c.id !== updatedChef.id);
      }
      const exists = prev.some((c) => c.id === updatedChef.id);
      const sanitized = { ...updatedChef, phone: '', email: '' };
      return exists ? prev.map((c) => (c.id === updatedChef.id ? { ...c, ...sanitized } : c)) : [sanitized, ...prev];
    });
    if (currentChef && currentChef.id === updatedChef.id) {
      setCurrentChef((prev) => (prev ? { ...prev, ...updatedChef } : prev));
    }
    void refreshFeedFresh(false);
    void fetchSharedStories();
  };

  const handleAdminChefDeleted = async (
    deletedChefId: string,
    targetMeta?: {
      id: string;
      firebaseUid?: string;
      email?: string;
      deletedIds?: string[];
      registeredCount?: number;
      totalEmailVerified?: number;
    }
  ): Promise<{ cloudSynced: boolean; pendingCount: number }> => {
    const matched =
      adminChefs.find((c) => c.id === deletedChefId) || chefs.find((c) => c.id === deletedChefId);
    const firestoreTarget = {
      id: deletedChefId,
      firebaseUid: targetMeta?.firebaseUid ?? matched?.firebaseUid,
      email: targetMeta?.email ?? matched?.email,
    };
    const removedSet = new Set<string>([
      deletedChefId,
      ...(targetMeta?.deletedIds || []),
      ...(firestoreTarget.firebaseUid
        ? [`chef-g-${firestoreTarget.firebaseUid.slice(0, 24)}`]
        : []),
    ]);
    const isMatched = (c: { id?: string; firebaseUid?: string; email?: string }) =>
      (c.id && removedSet.has(c.id)) ||
      Boolean(firestoreTarget.firebaseUid && c.firebaseUid === firestoreTarget.firebaseUid) ||
      Boolean(
        firestoreTarget.email &&
          c.email &&
          !isBootstrappedAdminEmail(c.email) &&
          c.email.trim().toLowerCase() === firestoreTarget.email.trim().toLowerCase()
      );

    recordPermanentDeletedChefs([firestoreTarget, ...Array.from(removedSet).map((id) => ({ id }))]);
    queuePendingCloudDeletes([firestoreTarget]);
    setAdminChefs((prev) => prev.filter((c) => !isMatched(c)));
    setChefs((prev) => prev.filter((c) => !isMatched(c)));
    if (typeof targetMeta?.registeredCount === 'number') {
      setAdminRegisteredCount(targetMeta.registeredCount);
    } else {
      setAdminRegisteredCount((c) => Math.max(0, c - 1));
    }
    if (typeof targetMeta?.totalEmailVerified === 'number') {
      setAdminEmailVerifiedCount(targetMeta.totalEmailVerified);
    }
    setAdminTotalCount((c) => Math.max(0, c - 1));
    setUserPosts((prev) => prev.filter((p) => !removedSet.has(p.authorId)));
    setCommunityFeedPosts((prev) => prev.filter((p) => !removedSet.has(p.authorId)));
    setRawStories((prev) => prev.filter((s) => !removedSet.has(s.chefId)));
    if (selectedChefId && removedSet.has(selectedChefId)) {
      setSelectedChefId(null);
      setSelectedChefDetail(null);
    }

    const cloudRes = await adminDeleteChefsFromFirestore([firestoreTarget]).catch(() => ({
      deletedCount: 0,
      cloudSynced: false,
      reason: 'error' as const,
    }));
    if (cloudRes.cloudSynced) {
      clearPendingCloudDeletes([firestoreTarget]);
    }
    return {
      cloudSynced: cloudRes.cloudSynced,
      pendingCount: cloudRes.cloudSynced ? 0 : Math.max(1, pendingCloudDeletesRef.current.length),
    };
  };

  const handleAdminChefsBulkDeleted = async (
    deletedChefIds: string[],
    targetsMeta?: Array<{ id: string; firebaseUid?: string; email?: string }>,
    serverCounts?: { registeredCount?: number; totalEmailVerified?: number }
  ): Promise<{ cloudSynced: boolean; pendingCount: number }> => {
    if (deletedChefIds.length === 0) return { cloudSynced: true, pendingCount: 0 };
    const deletedSet = new Set(deletedChefIds);
    const byId = new Map<string, { id: string; firebaseUid?: string; email?: string }>();
    for (const c of [...adminChefs, ...chefs]) {
      if (deletedSet.has(c.id)) {
        byId.set(c.id, { id: c.id, firebaseUid: c.firebaseUid, email: c.email });
        if (c.firebaseUid) deletedSet.add(`chef-g-${c.firebaseUid.slice(0, 24)}`);
      }
    }
    for (const t of targetsMeta || []) {
      if (!t.id) continue;
      deletedSet.add(t.id);
      if (t.firebaseUid) deletedSet.add(`chef-g-${t.firebaseUid.slice(0, 24)}`);
      const prev = byId.get(t.id);
      byId.set(t.id, {
        id: t.id,
        firebaseUid: t.firebaseUid ?? prev?.firebaseUid,
        email: t.email ?? prev?.email,
      });
    }
    for (const id of deletedChefIds) {
      if (!byId.has(id)) byId.set(id, { id });
    }
    const targetList = Array.from(byId.values());
    recordPermanentDeletedChefs(targetList);
    queuePendingCloudDeletes(targetList);
    setAdminChefs((prev) => prev.filter((c) => !deletedSet.has(c.id) && !isChefLocallyDeleted(c)));
    setChefs((prev) => prev.filter((c) => !deletedSet.has(c.id) && !isChefLocallyDeleted(c)));
    if (typeof serverCounts?.registeredCount === 'number') {
      setAdminRegisteredCount(serverCounts.registeredCount);
    } else {
      setAdminRegisteredCount((c) => Math.max(0, c - deletedChefIds.length));
    }
    if (typeof serverCounts?.totalEmailVerified === 'number') {
      setAdminEmailVerifiedCount(serverCounts.totalEmailVerified);
    }
    setAdminTotalCount((c) => Math.max(0, c - deletedChefIds.length));
    setUserPosts((prev) => prev.filter((p) => !deletedSet.has(p.authorId)));
    setCommunityFeedPosts((prev) => prev.filter((p) => !deletedSet.has(p.authorId)));
    setRawStories((prev) => prev.filter((s) => !deletedSet.has(s.chefId)));
    if (selectedChefId && deletedSet.has(selectedChefId)) {
      setSelectedChefId(null);
      setSelectedChefDetail(null);
    }

    const cloudRes = await adminDeleteChefsFromFirestore(targetList).catch(() => ({
      deletedCount: 0,
      cloudSynced: false,
      reason: 'error' as const,
    }));
    if (cloudRes.cloudSynced) {
      clearPendingCloudDeletes(targetList);
    }
    return {
      cloudSynced: cloudRes.cloudSynced,
      pendingCount: cloudRes.cloudSynced ? 0 : Math.max(targetList.length, pendingCloudDeletesRef.current.length),
    };
  };

  const handleConnectChefGoogleCloudSync = async (): Promise<{
    ok: boolean;
    error?: string;
  }> => {
    const activeChef = currentChefRef.current;
    if (!activeChef) {
      return { ok: false, error: 'Please sign in first before connecting Cloud Sync.' };
    }
    try {
      const googleAuth = await signInChefWithGoogle();
      const expectedEmail = (activeChef.email || '').trim().toLowerCase();
      const signedEmail = (googleAuth.email || '').trim().toLowerCase();
      if (expectedEmail && signedEmail && expectedEmail !== signedEmail) {
        return {
          ok: false,
          error: `Signed in as ${googleAuth.email}. Please choose ${activeChef.email} so your edits and posts sync to the right chef account.`,
        };
      }
      setIsFirebaseCloudConnected(true);
      setCloudSyncWarning('');

      const cloudProfile = await fetchMyChefProfileFromFirestore(activeChef.id).catch(() => null);
      const localBackup = loadLocalChefBackup(activeChef);
      let merged = localBackup ? mergeRicherChefProfile(activeChef, localBackup) : activeChef;
      if (cloudProfile && !isChefLocallyDeleted(cloudProfile)) {
        merged = mergeRicherChefProfile(merged, cloudProfile);
      }
      const fbUid = auth.currentUser?.uid;
      if (fbUid) {
        merged = { ...merged, firebaseUid: merged.firebaseUid || fbUid };
      }

      const saveRes = await saveChefProfileToFirestore(merged, { forceOverwrite: true });
      if (!saveRes.synced) {
        const msg =
          saveRes.error ||
          'Connected Google, but Cloud Firestore did not confirm the profile save yet. Please retry when online.';
        setCloudSyncWarning(msg);
        return { ok: false, error: msg };
      }

      saveLocalChefBackup(merged);
      setCurrentChef(merged);
      setSelectedChefDetail((prev) => (prev && prev.id === merged.id ? merged : prev));

      const ownPosts = userPostsRef.current.filter(
        (p) =>
          !p.id.startsWith('sb-gallery-') &&
          (p.authorId === merged.id ||
            p.authorName.trim().toLowerCase() === merged.name.trim().toLowerCase())
      );
      await Promise.allSettled(
        ownPosts.map((p) => saveUserPostToFirestore(p, p.image))
      );

      if (authTokenRef.current) {
        const headers = await buildAuthHeadersWithFirebase(authTokenRef.current, {
          'Content-Type': 'application/json',
        });
        await fetch('/api/chefs/sync-cloud', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            chefs: [merged],
            firebaseIdToken: googleAuth.idToken,
          }),
        }).catch(() => null);
      }

      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Google Cloud Sync could not be completed.',
      };
    }
  };

  const handleConnectGoogleCloudSync = async (): Promise<{
    ok: boolean;
    syncedCount?: number;
    error?: string;
  }> => {
    try {
      const googleAuth = await signInChefWithGoogle();
      if (!isBootstrappedAdminEmail(googleAuth.email)) {
        return {
          ok: false,
          error: `Signed in as ${googleAuth.email || 'another account'}. Please choose supritamone@gmail.com to sync Cloud Firestore deletions.`,
        };
      }
      setIsFirebaseCloudConnected(true);
      setCloudSyncWarning('');

      const pending = pendingCloudDeletesRef.current;
      let syncedCount = 0;
      if (pending.length > 0) {
        const res = await adminDeleteChefsFromFirestore(pending);
        syncedCount = res.deletedCount;
        if (res.cloudSynced) {
          clearPendingCloudDeletes(pending);
        }
      }

      // Also push any boosted follower counts created while in password-only Admin session up to Cloud Firestore
      const boostedTargets = Array.from(
        new Map<string, Chef>(
          [...adminChefs, ...chefs, ...(currentChefRef.current ? [currentChefRef.current] : [])]
            .filter((c) => typeof c.followersCount === 'number' && c.followersCount > 0)
            .map((c) => [c.id, c])
        ).values()
      );
      for (const target of boostedTargets.slice(0, 60)) {
        await adminUpdateFollowersInFirestore({
          id: target.id,
          firebaseUid: target.firebaseUid,
          email: target.email,
          followersCount: target.followersCount || 0,
        }).catch(() => false);
      }

      const activeSelf = currentChefRef.current;
      if (activeSelf && activeSelf.email?.toLowerCase() === googleAuth.email.toLowerCase()) {
        const localBackup = loadLocalChefBackup(activeSelf);
        const mergedSelf = localBackup
          ? mergeRicherChefProfile(activeSelf, localBackup)
          : activeSelf;
        await saveChefProfileToFirestore(mergedSelf, { forceOverwrite: true }).catch(() => {});
        saveLocalChefBackup(mergedSelf);
        const ownPosts = userPostsRef.current.filter(
          (p) =>
            !p.id.startsWith('sb-gallery-') &&
            (p.authorId === mergedSelf.id ||
              p.authorName.trim().toLowerCase() === mergedSelf.name.trim().toLowerCase())
        );
        await Promise.allSettled(ownPosts.map((p) => saveUserPostToFirestore(p, p.image)));
      }

      const deletedInfo = await fetchDeletedChefsFromFirestore();
      if (effectiveAdminToken && deletedInfo.entries.length > 0) {
        const hdrs = await buildAuthHeadersWithFirebase(effectiveAdminToken, {
          'Content-Type': 'application/json',
        });
        await fetch('/api/chefs/sync-cloud', {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify({
            chefs: [],
            deletedChefs: deletedInfo.entries,
            firebaseIdToken: googleAuth.idToken,
          }),
        }).catch(() => null);
      }
      await fetchAdminDatabase();
      return { ok: true, syncedCount };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Google cloud sync could not be completed.',
      };
    }
  };

  // Merge real-time website-only presence onto every chef profile passed to Feed, Directory & Messenger
  const chefsWithLivePresence = useMemo(() => {
    const now = presenceTickMs;
    return chefs.map((c) => {
      if (currentChef && c.id === currentChef.id) {
        return { ...c, isOnline: true, lastActiveAtMs: now };
      }
      const srv = serverPresenceByChefId[c.id];
      const cld = cloudPresenceByChefId[c.id];
      const latestRecord =
        srv && cld
          ? srv.lastActiveAtMs >= cld.lastActiveAtMs
            ? srv
            : cld
          : srv || cld;
      if (latestRecord) {
        const active =
          latestRecord.online &&
          latestRecord.lastActiveAtMs > 0 &&
          now - latestRecord.lastActiveAtMs <= WEBSITE_PRESENCE_TTL_MS;
        return {
          ...c,
          isOnline: active,
          lastActiveAtMs: latestRecord.lastActiveAtMs,
        };
      }
      const fallbackActive =
        Boolean(c.isOnline) &&
        typeof c.lastActiveAtMs === 'number' &&
        now - c.lastActiveAtMs <= WEBSITE_PRESENCE_TTL_MS;
      return {
        ...c,
        isOnline: fallbackActive,
      };
    });
  }, [chefs, currentChef, serverPresenceByChefId, cloudPresenceByChefId, presenceTickMs]);

  const currentChefWithPresenceMemo = useMemo(
    () => (currentChef ? { ...currentChef, isOnline: true, lastActiveAtMs: presenceTickMs } : null),
    [currentChef, presenceTickMs]
  );

  const chefsViewPosts = useMemo(() => {
    const feedSlice =
      communityFeedPosts.length > 0 ? communityFeedPosts : INITIAL_FALLBACK_PAGE.posts;
    const byId = new Map<string, CommunityPost>();
    for (const p of selectedChefProfilePosts) byId.set(p.id, p);
    for (const p of userPosts) {
      if (!byId.has(p.id)) byId.set(p.id, p);
    }
    for (const p of feedSlice) {
      if (!byId.has(p.id)) byId.set(p.id, p);
    }
    return Array.from(byId.values());
  }, [selectedChefProfilePosts, userPosts, communityFeedPosts]);

  if (isAdminRoute) {
    const blockedNonAdminSession = Boolean(currentChef && !isCurrentChefSoleAdmin);
    return (
      <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center">
              <ShieldCheck className="w-4 h-4 text-[#E86F24]" />
            </div>
            <div>
              <p className="font-editorial text-lg font-semibold text-slate-900 leading-none">
                Chefsbook Admin
              </p>
              <p className="text-[11px] text-slate-500">Standalone Administration &amp; Boost Console</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigateAdminRoute(false)}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Open Chefsbook App
          </button>
        </header>

        <main className="flex-1">
          {blockedNonAdminSession ? (
            <div className="max-w-md mx-auto px-4 py-16 text-center space-y-4">
              <div className="bg-white border border-rose-200 rounded-xl p-6 space-y-3 shadow-xs">
                <h1 className="font-editorial text-2xl font-semibold text-slate-900">
                  Admin Access Restricted
                </h1>
                <p className="text-xs text-slate-600">
                  The Chefsbook Admin Console is restricted exclusively to the primary administrator account.
                </p>
                <button
                  type="button"
                  onClick={() => navigateAdminRoute(false)}
                  className="px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Return to Chefsbook Feed
                </button>
              </div>
            </div>
          ) : (
            <AdminRegistryView
              adminToken={effectiveAdminToken}
              adminEmail={effectiveAdminEmail}
              chefs={adminChefs}
              totalChefsCount={adminTotalCount}
              registeredChefsCount={adminRegisteredCount}
              emailVerifiedCount={adminEmailVerifiedCount}
              adminPage={adminPage}
              adminHasMore={adminHasMore}
              adminScope={adminScope}
              adminSearch={adminSearch}
              onAdminQueryChange={handleAdminQueryChange}
              communities={communities}
              totalFeedPosts={feedTotalAll}
              jobs={displayJobs}
              loading={adminLoading}
              onAdminAuthenticated={handleAdminAuthenticated}
              onAdminLogout={handleAdminLogout}
              onRefreshDatabase={() => fetchAdminDatabase()}
              onToggleChefVerified={handleToggleChefVerified}
              onChefUpdated={handleAdminChefUpdated}
              onChefDeleted={handleAdminChefDeleted}
              onChefsBulkDeleted={handleAdminChefsBulkDeleted}
              onSelectChef={(chef) => {
                if (!chefs.some((c) => c.id === chef.id)) {
                  setChefs((prev) => [chef, ...prev]);
                }
                setSelectedChefId(chef.id);
                setActiveSection('chefs');
                navigateAdminRoute(false);
              }}
              onPostBoosted={handlePostBoosted}
              onBulkBoosted={handleBulkBoosted}
              onStoryBoosted={handleStoryBoosted}
              onBulkStoriesBoosted={handleBulkStoriesBoosted}
              onFollowersBoosted={handleFollowersBoosted}
              pendingCloudDeletesCount={pendingCloudDeletes.length}
              isGoogleCloudAdmin={isGoogleAdminSessionActive()}
              onConnectGoogleCloudSync={handleConnectGoogleCloudSync}
              onBackToApp={() => navigateAdminRoute(false)}
            />
          )}
        </main>
      </div>
    );
  }

  if (restoringSession && (!currentChef || !authToken)) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6">
        <div className="text-center space-y-2">
          <p className="font-editorial text-2xl font-semibold text-slate-900">Chefsbook</p>
          <p className="text-xs text-slate-500">Restoring your verified chef session...</p>
        </div>
      </div>
    );
  }

  if (!currentChef || !authToken) {
    return <ChefAuthGate onAuthenticated={handleAuthenticated} />;
  }

  const currentChefWithPresence: Chef = currentChefWithPresenceMemo || currentChef;

  const selectedChefBase =
    (activeSection === 'admin' ? adminChefs : chefsWithLivePresence).find(
      (c) => c.id === selectedChefId
    ) ||
    chefsWithLivePresence.find((c) => c.id === selectedChefId) ||
    (selectedChefDetail && selectedChefDetail.id === selectedChefId ? selectedChefDetail : null) ||
    (selectedChefId === currentChef.id ? currentChefWithPresence : null);
  const selectedChef =
    selectedChefBase && selectedChefDetail && selectedChefDetail.id === selectedChefBase.id
      ? mergeRicherChefProfile(selectedChefBase, selectedChefDetail)
      : selectedChefBase;
  const unreadMessagesCount = threads.filter((t) => t.unread).length;

  // User-uploaded media/recipes/books stay separate from 500 community feed posts so Instagram/Allrecipes/Chefest extractors stay active when empty
  const activeCommunityPosts: CommunityPost[] =
    communityFeedPosts.length > 0 ? communityFeedPosts : INITIAL_FALLBACK_PAGE.posts;

  const handleNavigate = (section: NavSection) => {
    if (section === 'admin') {
      setSelectedChefId(null);
      navigateAdminRoute(true);
      return;
    }
    pushNavHistory({
      section,
      selectedChefId: null,
      chatChefId: section === 'messages' ? chatChefId : null,
      isAdminRoute: false,
    });
    setSelectedChefId(null);
    if (isAdminRoute) {
      setIsAdminRoute(false);
    }
    setActiveSection(section);
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (section === 'feed') {
      void refreshFeedFresh(true);
    }
  };

  const syncChefAvatarEverywhere = (updatedChef: Chef) => {
    if (!updatedChef.avatar) return;
    const patchAuthor = (list: CommunityPost[]) =>
      list.map((p) =>
        p.authorId === updatedChef.id
          ? { ...p, authorAvatar: updatedChef.avatar, authorName: updatedChef.name }
          : p
      );
    setUserPosts(patchAuthor);
    setCommunityFeedPosts(patchAuthor);
    setRawStories((prev) =>
      prev.map((s) =>
        s.chefId === updatedChef.id
          ? { ...s, chefAvatar: updatedChef.avatar, chefName: updatedChef.name }
          : s
      )
    );
  };

  const handleSelectChefProfile = (chef: Chef | null) => {
    if (!chef) {
      pushNavHistory({
        section: 'chefs',
        selectedChefId: null,
        chatChefId: null,
        isAdminRoute: false,
      });
      setSelectedChefId(null);
      return;
    }
    if (!chefs.some((c) => c.id === chef.id)) {
      setChefs((prev) => [chef, ...prev]);
    }
    pushNavHistory({
      section: 'chefs',
      selectedChefId: chef.id,
      chatChefId: null,
      isAdminRoute: false,
    });
    setSelectedChefId(chef.id);
    setActiveSection('chefs');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenPrivateChat = (chef: Chef) => {
    if (!chefs.some((c) => c.id === chef.id)) {
      setChefs((prev) => [chef, ...prev]);
    }
    pushNavHistory({
      section: 'messages',
      selectedChefId: null,
      chatChefId: chef.id,
      isAdminRoute: false,
    });
    setChatChefId(chef.id);
    setSelectedChefId(null);
    setActiveSection('messages');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCreatePost = async (
    post: CommunityPost
  ): Promise<{ ok: boolean; error?: string }> => {
    const stampedPost: CommunityPost = { ...post, isUserPost: true };
    const resetFilter: FeedFilterState = { category: 'All', communityId: 'all', sort: 'new', q: '' };
    setFeedFilter(resetFilter);
    setUserPosts((prev) => [stampedPost, ...prev.filter((p) => p.id !== stampedPost.id)]);
    setCommunityFeedPosts((prev) => [stampedPost, ...prev.filter((p) => p.id !== stampedPost.id)]);
    setFeedTotalAll((prev) => prev + 1);
    setFeedTotalFiltered((prev) => prev + 1);

    let persistedPost = stampedPost;
    const activeToken = authTokenRef.current || authToken;
    if (activeToken) {
      try {
        const res = await fetch('/api/feed/posts', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${activeToken}`,
          },
          body: JSON.stringify(stampedPost),
        });
        const rawText = await res.text();
        let data: { post?: CommunityPost; error?: string } = {};
        try {
          data = rawText ? (JSON.parse(rawText) as { post?: CommunityPost; error?: string }) : {};
        } catch {
          data = {};
        }
        if (res.ok) {
          if (data.post) {
            persistedPost = { ...data.post, isUserPost: true };
            setUserPosts((prev) => [persistedPost, ...prev.filter((p) => p.id !== persistedPost.id)]);
            setCommunityFeedPosts((prev) => [persistedPost, ...prev.filter((p) => p.id !== persistedPost.id)]);
          }
          void fetchCommunityFeedPage(1, resetFilter, false);
        } else if (res.status >= 400 && res.status < 500) {
          setUserPosts((prev) => prev.filter((p) => p.id !== stampedPost.id));
          setCommunityFeedPosts((prev) => prev.filter((p) => p.id !== stampedPost.id));
          setFeedTotalAll((prev) => Math.max(0, prev - 1));
          setFeedTotalFiltered((prev) => Math.max(0, prev - 1));
          return {
            ok: false,
            error:
              res.status === 413
                ? 'Post media is too large. Please choose a smaller photo or shorter video.'
                : data.error || 'Could not publish your post. Please try again.',
          };
        }
      } catch {
        // local optimistic state remains on network error
      }
    }

    // Permanently save chef post & broadcast feed alert in Cloud Firestore for cross-device users
    const postSyncOutcome = await saveUserPostToFirestore(persistedPost, stampedPost.image).catch(
      () => ({ ok: false, synced: false as const, reason: 'error' as const })
    );
    if (!postSyncOutcome.synced) {
      setCloudSyncWarning(
        postSyncOutcome.reason === 'no-firebase-auth'
          ? 'Post saved here. Connect Google Cloud Sync to keep your posts synced across phone & desktop.'
          : 'Post saved here, but Cloud Firestore sync could not verify right now.'
      );
    } else {
      setCloudSyncWarning('');
    }
    void publishFeedBroadcastToFirestore(persistedPost).catch(() => {});
    return { ok: true };
  };

  const handleUpdatePost = async (
    postId: string,
    updates: {
      title: string;
      body: string;
      category: CommunityPost['category'];
      communityId?: string;
      communityName?: string;
      externalUrl?: string | null;
      image?: string | null;
      video?: string | null;
    }
  ): Promise<{ ok: boolean; error?: string }> => {
    const prevUserPosts = userPostsRef.current;
    const prevFeedPosts = communityFeedPostsRef.current;
    const existing =
      prevUserPosts.find((p) => p.id === postId) ||
      prevFeedPosts.find((p) => p.id === postId);
    if (!existing) {
      return { ok: false, error: 'Post not found.' };
    }

    const optimistic: CommunityPost = {
      ...existing,
      title: updates.title,
      body: updates.body,
      category: updates.category,
      communityId: updates.communityId ?? existing.communityId,
      communityName: updates.communityName ?? existing.communityName,
      externalUrl:
        updates.externalUrl === null
          ? undefined
          : updates.externalUrl !== undefined
          ? updates.externalUrl || undefined
          : existing.externalUrl,
      image:
        updates.image === null
          ? undefined
          : updates.image !== undefined
          ? updates.image || undefined
          : existing.image,
      video:
        updates.video === null
          ? undefined
          : updates.video !== undefined
          ? updates.video || undefined
          : existing.video,
      editedAtMs: Date.now(),
    };

    const applyUpdate = (list: CommunityPost[]) =>
      list.map((p) => (p.id === postId ? optimistic : p));
    setUserPosts(applyUpdate);
    setCommunityFeedPosts(applyUpdate);
    setSelectedChefProfilePosts(applyUpdate);

    let syncedPost = optimistic;
    const activeToken = authTokenRef.current || authToken;
    if (activeToken) {
      try {
        const res = await fetch(`/api/feed/posts/${encodeURIComponent(postId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${activeToken}`,
          },
          body: JSON.stringify({
            action: 'edit',
            ...updates,
          }),
        });
        const rawText = await res.text();
        let data: { post?: CommunityPost; error?: string } = {};
        try {
          data = rawText ? (JSON.parse(rawText) as { post?: CommunityPost; error?: string }) : {};
        } catch {
          data = {};
        }
        if (res.ok && data.post) {
          syncedPost = { ...optimistic, ...data.post, isUserPost: true };
          const applyServer = (list: CommunityPost[]) =>
            list.map((p) => (p.id === postId ? syncedPost : p));
          setUserPosts(applyServer);
          setCommunityFeedPosts(applyServer);
          setSelectedChefProfilePosts(applyServer);
        } else if (res.status >= 400 && res.status < 500) {
          setUserPosts(prevUserPosts);
          setCommunityFeedPosts(prevFeedPosts);
          return {
            ok: false,
            error:
              res.status === 413
                ? 'Post media is too large. Please choose a smaller photo or shorter video.'
                : data.error || 'Could not update this post.',
          };
        }
      } catch {
        // Keep optimistic state if network temporarily drops
      }
    }

    void updateUserPostInFirestore(syncedPost).catch(() => {});
    return { ok: true };
  };

  const handleDeletePost = async (
    postId: string
  ): Promise<{ ok: boolean; error?: string }> => {
    const prevUserPosts = userPostsRef.current;
    const prevFeedPosts = communityFeedPostsRef.current;
    const existedInUser = prevUserPosts.some((p) => p.id === postId);
    const existedInFeed = prevFeedPosts.some((p) => p.id === postId);

    setUserPosts((prev) => prev.filter((p) => p.id !== postId));
    setCommunityFeedPosts((prev) => prev.filter((p) => p.id !== postId));
    setSelectedChefProfilePosts((prev) => prev.filter((p) => p.id !== postId));
    if (existedInUser || existedInFeed) {
      setFeedTotalAll((prev) => Math.max(0, prev - 1));
      setFeedTotalFiltered((prev) => Math.max(0, prev - 1));
    }

    const activeToken = authTokenRef.current || authToken;
    if (activeToken) {
      try {
        const res = await fetch(`/api/feed/posts/${encodeURIComponent(postId)}`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${activeToken}`,
          },
        });
        const rawText = await res.text();
        let data: { ok?: boolean; error?: string } = {};
        try {
          data = rawText ? (JSON.parse(rawText) as { ok?: boolean; error?: string }) : {};
        } catch {
          data = {};
        }
        if (!res.ok && res.status !== 404 && res.status >= 400 && res.status < 500) {
          setUserPosts(prevUserPosts);
          setCommunityFeedPosts(prevFeedPosts);
          if (existedInUser || existedInFeed) {
            setFeedTotalAll((prev) => prev + 1);
            setFeedTotalFiltered((prev) => prev + 1);
          }
          return {
            ok: false,
            error: data.error || 'Could not delete this post.',
          };
        }
      } catch {
        // Keep optimistic deletion on network blip
      }
    }

    void deleteUserPostFromFirestore(postId).catch(() => {});
    return { ok: true };
  };

  const handleCreateStory = async (
    story: ChefStory
  ): Promise<{ ok: boolean; error?: string }> => {
    const nowMs = Date.now();
    const createdAtMs =
      typeof story.createdAtMs === 'number' && story.createdAtMs > 0
        ? story.createdAtMs
        : nowMs;
    const stampedStory: ChefStory = {
      ...story,
      authorUid: currentChef.firebaseUid,
      createdAtMs,
      expiresAtMs: createdAtMs + STORY_TTL_MS,
      timeAgo: 'Just now',
    };

    setRawStories((prev) => [
      stampedStory,
      ...prev.filter((s) => s.id !== stampedStory.id && isStoryActive24h(s, nowMs)),
    ]);

    let persistedStory = stampedStory;
    const activeToken = authTokenRef.current || authToken;
    if (activeToken) {
      try {
        const res = await fetch('/api/stories', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${activeToken}`,
          },
          body: JSON.stringify(stampedStory),
        });
        const rawText = await res.text();
        let data: { story?: ChefStory; stories?: ChefStory[]; error?: string } = {};
        try {
          data = rawText
            ? (JSON.parse(rawText) as { story?: ChefStory; stories?: ChefStory[]; error?: string })
            : {};
        } catch {
          data = {};
        }
        if (res.ok) {
          if (data.story) {
            persistedStory = data.story;
          }
          if (Array.isArray(data.stories)) {
            mergeSharedStories(data.stories);
          }
        } else if (res.status >= 400 && res.status < 500) {
          setRawStories((prev) => prev.filter((s) => s.id !== stampedStory.id));
          return {
            ok: false,
            error:
              res.status === 413
                ? 'Story media is too large. Please choose a smaller photo or shorter video.'
                : data.error || 'Could not upload story. Please try again.',
          };
        }
      } catch {
        // optimistic local story stays active on transient offline error
      }
    }

    void saveStoryToFirestore(persistedStory).catch(() => {});
    return { ok: true };
  };

  const handleDeleteStory = async (storyId: string) => {
    setRawStories((prev) => prev.filter((s) => s.id !== storyId));
    if (authToken) {
      void fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      }).catch(() => {});
    }
    void deleteStoryFromFirestore(storyId).catch(() => {});
  };

  const handleToggleLikeStory = async (storyId: string) => {
    const existingStory = stories.find((s) => s.id === storyId);
    if (!existingStory) return;
    const nextLiked = !existingStory.likedByMe;
    const nextLikes = Math.max(0, (existingStory.likes ?? 0) + (nextLiked ? 1 : -1));
    const optimisticStory: ChefStory = {
      ...existingStory,
      likedByMe: nextLiked,
      likes: nextLikes,
    };

    setRawStories((prev) =>
      prev.map((s) => (s.id === storyId ? optimisticStory : s))
    );

    let syncedStory = optimisticStory;
    if (authToken) {
      try {
        const res = await fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ action: 'like' }),
        });
        if (res.ok) {
          const data = (await res.json()) as { story?: ChefStory };
          if (data.story) {
            syncedStory = data.story;
            setRawStories((prev) =>
              prev.map((s) => (s.id === storyId ? { ...s, ...data.story } : s))
            );
          }
        }
      } catch {
        // optimistic UI stays
      }
    }

    void updateStoryEngagementInFirestore(syncedStory, {
      likedByMeOverride: syncedStory.likedByMe,
    }).catch(() => {});
  };

  const handleAddStoryComment = async (storyId: string, text: string) => {
    const cleanText = text.trim().slice(0, 400);
    if (!cleanText) return;
    const existingStory = stories.find((s) => s.id === storyId);
    if (!existingStory) return;

    const optimisticComment = {
      id: `sc-local-${Date.now()}`,
      author: currentChef.name,
      text: cleanText,
      time: 'Just now',
    };
    const optimisticStory: ChefStory = {
      ...existingStory,
      comments: [...(existingStory.comments || []), optimisticComment],
    };

    setRawStories((prev) =>
      prev.map((s) => (s.id === storyId ? optimisticStory : s))
    );

    let syncedStory = optimisticStory;
    if (authToken) {
      try {
        const res = await fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ action: 'comment', text: cleanText }),
        });
        if (res.ok) {
          const data = (await res.json()) as { story?: ChefStory };
          if (data.story) {
            syncedStory = data.story;
            setRawStories((prev) =>
              prev.map((s) => (s.id === storyId ? { ...s, ...data.story } : s))
            );
          }
        }
      } catch {
        // optimistic comment stays
      }
    }

    void updateStoryEngagementInFirestore(syncedStory).catch(() => {});
  };

  const handleViewStory = (storyId: string) => {
    setRawStories((prev) =>
      prev.map((s) => (s.id === storyId ? { ...s, views: (s.views ?? 1) + 1 } : s))
    );
    if (authToken) {
      void fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ action: 'view' }),
      }).catch(() => {});
    }
  };

  const syncPostMutation = async (postId: string, body: Record<string, unknown>) => {
    if (!authToken) return;
    try {
      await fetch(`/api/feed/posts/${encodeURIComponent(postId)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      // optimistic UI already applied
    }
  };

  // mutateExternalFeeds is declared above the standalone /admin route gate

  const handleVotePost = (postId: string, dir: 1 | -1) => {
    const applyVote = (list: CommunityPost[]) =>
      list.map((p) => {
        if (p.id !== postId) return p;
        const nextVote: -1 | 0 | 1 = p.userVote === dir ? 0 : dir;
        const delta = nextVote - p.userVote;
        return { ...p, userVote: nextVote, upvotes: p.upvotes + delta };
      });
    setUserPosts(applyVote);
    setCommunityFeedPosts(applyVote);
    mutateExternalFeeds(applyVote);
    syncPostMutation(postId, { action: 'vote', dir });
  };

  const handleToggleLikePost = (postId: string) => {
    const applyLike = (list: CommunityPost[]) =>
      list.map((p) =>
        p.id === postId
          ? {
              ...p,
              likedByMe: !p.likedByMe,
              myReaction: !p.likedByMe ? ('like' as ChefReactionType) : null,
              likes: p.likedByMe ? Math.max(0, p.likes - 1) : p.likes + 1,
            }
          : p
      );
    setUserPosts(applyLike);
    setCommunityFeedPosts(applyLike);
    mutateExternalFeeds(applyLike);
    syncPostMutation(postId, { action: 'like' });
  };

  const handleReactPost = (postId: string, reaction: ChefReactionType) => {
    const applyReact = (list: CommunityPost[]) =>
      list.map((p) => {
        if (p.id !== postId) return p;
        const prevReaction = p.myReaction || (p.likedByMe ? 'like' : null);
        const nextReaction: ChefReactionType | null = prevReaction === reaction ? null : reaction;
        const counts: Partial<Record<ChefReactionType, number>> = { ...(p.reactions || {}) };
        if (prevReaction) {
          counts[prevReaction] = Math.max(0, (counts[prevReaction] || 1) - 1);
          if (counts[prevReaction] === 0) delete counts[prevReaction];
        }
        if (nextReaction) {
          counts[nextReaction] = (counts[nextReaction] || 0) + 1;
        }
        let nextLikes = p.likes;
        if (!prevReaction && nextReaction) nextLikes += 1;
        else if (prevReaction && !nextReaction) nextLikes = Math.max(0, nextLikes - 1);
        return {
          ...p,
          reactions: counts,
          myReaction: nextReaction,
          likedByMe: Boolean(nextReaction),
          likes: nextLikes,
        };
      });
    setUserPosts(applyReact);
    setCommunityFeedPosts(applyReact);
    mutateExternalFeeds(applyReact);
    syncPostMutation(postId, { action: 'react', reaction });
  };

  const handleSharePost = (postId: string) => {
    const applyShare = (list: CommunityPost[]) =>
      list.map((p) => (p.id === postId ? { ...p, shares: (p.shares || 0) + 1 } : p));
    setUserPosts(applyShare);
    setCommunityFeedPosts(applyShare);
    mutateExternalFeeds(applyShare);
    syncPostMutation(postId, { action: 'share' });
  };

  const handleToggleSavePost = (postId: string) => {
    const applySave = (list: CommunityPost[]) =>
      list.map((p) => (p.id === postId ? { ...p, savedByMe: !p.savedByMe } : p));
    setUserPosts(applySave);
    setCommunityFeedPosts(applySave);
    mutateExternalFeeds(applySave);
    syncPostMutation(postId, { action: 'save' });
  };

  const handleAddComment = (postId: string, author: string, text: string) => {
    const applyComment = (list: CommunityPost[]) =>
      list.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: [...p.comments, { id: `c-${Date.now()}`, author, text, time: 'Just now' }],
            }
          : p
      );
    setUserPosts(applyComment);
    setCommunityFeedPosts(applyComment);
    mutateExternalFeeds(applyComment);
    syncPostMutation(postId, { action: 'comment', text });
  };

  const handleToggleFollowChef = async (targetChef: Chef) => {
    if (!currentChef || targetChef.id === currentChef.id) return;
    const currentlyFollowing = followingIds.includes(targetChef.id);
    const nextFollowing = !currentlyFollowing;
    const followerDelta = nextFollowing ? 1 : -1;
    const optimisticFollowers = Math.max(0, (targetChef.followersCount ?? 0) + followerDelta);
    const optimisticFollowing = Math.max(0, (currentChef.followingCount ?? 0) + followerDelta);

    setFollowingIds((prev) =>
      nextFollowing
        ? Array.from(new Set([...prev, targetChef.id]))
        : prev.filter((id) => id !== targetChef.id)
    );
    setChefs((prev) =>
      prev.map((c) =>
        c.id === targetChef.id
          ? { ...c, followersCount: optimisticFollowers }
          : c.id === currentChef.id
          ? { ...c, followingCount: optimisticFollowing }
          : c
      )
    );
    setAdminChefs((prev) =>
      prev.map((c) =>
        c.id === targetChef.id
          ? { ...c, followersCount: optimisticFollowers }
          : c.id === currentChef.id
          ? { ...c, followingCount: optimisticFollowing }
          : c
      )
    );
    setSelectedChefDetail((prev) =>
      prev && prev.id === targetChef.id
        ? { ...prev, followersCount: optimisticFollowers }
        : prev && prev.id === currentChef.id
        ? { ...prev, followingCount: optimisticFollowing }
        : prev
    );
    setCurrentChef((prev) =>
      prev ? { ...prev, followingCount: optimisticFollowing } : prev
    );

    void saveChefFollowToFirestore(targetChef.id, nextFollowing);

    if (authToken) {
      try {
        const res = await fetch(`/api/chefs/${encodeURIComponent(targetChef.id)}/follow`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
        });
        if (res.ok) {
          const data = (await res.json()) as {
            followingIds?: string[];
            followersCount?: number;
            myFollowingCount?: number;
          };
          if (Array.isArray(data.followingIds)) {
            setFollowingIds(data.followingIds);
          }
          if (typeof data.followersCount === 'number') {
            setChefs((prev) =>
              prev.map((c) =>
                c.id === targetChef.id ? { ...c, followersCount: data.followersCount } : c
              )
            );
            setAdminChefs((prev) =>
              prev.map((c) =>
                c.id === targetChef.id ? { ...c, followersCount: data.followersCount } : c
              )
            );
            setSelectedChefDetail((prev) =>
              prev && prev.id === targetChef.id
                ? { ...prev, followersCount: data.followersCount }
                : prev
            );
          }
          if (typeof data.myFollowingCount === 'number') {
            setCurrentChef((prev) =>
              prev ? { ...prev, followingCount: data.myFollowingCount } : prev
            );
          }
        }
      } catch {
        // optimistic UI & Firestore sync remain
      }
    }
  };

  // Boost callbacks are declared above the standalone /admin route gate

  const handleCreateCommunity = (group: CommunityGroup) => {
    setCommunities((prev) => [group, ...prev]);
  };

  const handleToggleJoinCommunity = (groupId: string) => {
    setCommunities((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? {
              ...g,
              joined: !g.joined,
              memberCount: g.joined ? Math.max(1, g.memberCount - 1) : g.memberCount + 1,
            }
          : g
      )
    );
  };

  const handleCreateJob = (job: CulinaryJob) => {
    setJobs((prev) => [job, ...prev]);
  };

  const handleOpenNotification = (notif: ChefNotification) => {
    void markNotificationsRead([notif.id]);
    dismissToast(notif.id);
    setNotificationsOpen(false);
    if (notif.type === 'profile') {
      setSelectedChefId(currentChef.id);
      setActiveSection('chefs');
      setShowSecondLoginBoostModal(true);
      setFocusedPostId(null);
    } else if (notif.type === 'message' && notif.targetId) {
      setChatChefId(notif.targetId);
      setSelectedChefId(null);
      setActiveSection('messages');
      setFocusedPostId(null);
    } else if (notif.type === 'friend' && notif.targetId) {
      const matched = chefs.find((c) => c.id === notif.targetId);
      if (matched) {
        setSelectedChefId(matched.id);
      }
      setActiveSection('chefs');
      setFocusedPostId(null);
    } else {
      setSelectedChefId(null);
      setActiveSection(notif.targetSection || 'feed');
      if (notif.targetId && (notif.targetSection || 'feed') === 'feed') {
        setFocusedPostId(notif.targetId);
        window.setTimeout(() => {
          setFocusedPostId((curr) => (curr === notif.targetId ? null : curr));
        }, 4500);
      } else {
        setFocusedPostId(null);
      }
    }
    if (!notif.targetId || (notif.targetSection || 'feed') !== 'feed') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSendWhatsAppMessage = async (recipient: Chef, text: string, image?: string) => {
    const nowMs = Date.now();
    const msgId = `dm-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;
    const formattedTime = new Date(nowMs).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });

    // Resolve real P2P ECDH P-256 encryption keys if both participants have keys
    const myKeyPair = myE2EEKeyPairRef.current;
    let peerPublicKey: string | null = isValidPublicKeyJwkString(recipient.e2eePublicKey)
      ? recipient.e2eePublicKey
      : null;

    if (!peerPublicKey && myKeyPair) {
      peerPublicKey = await fetchPeerE2EEPublicKeyFromFirestore(recipient).catch(() => null);
      if (peerPublicKey) {
        setChefs((prev) =>
          prev.map((c) => (c.id === recipient.id ? { ...c, e2eePublicKey: peerPublicKey! } : c))
        );
      }
    }

    let envelope: EncryptedEnvelope | undefined;
    if (myKeyPair && peerPublicKey) {
      try {
        envelope = await encryptMessagePayload(
          myKeyPair.privateKeyJwk,
          myKeyPair.publicKeyJwk,
          peerPublicKey,
          { text, image }
        );
      } catch {
        envelope = undefined;
      }
    }

    const newMessage = {
      id: msgId,
      sender: 'me' as const,
      text,
      image,
      time: formattedTime,
      createdAtMs: nowMs,
      status: 'sending' as const,
      encrypted: Boolean(envelope),
      ciphertext: envelope?.ciphertext,
      iv: envelope?.iv,
      e2eeVersion: envelope?.e2eeVersion,
      senderPublicKey: envelope?.senderPublicKey,
      recipientPublicKey: envelope?.recipientPublicKey,
    };

    setMessageSendError('');
    setThreads((prev) => {
      const existing = prev.find(
        (t) =>
          t.participantId === recipient.id ||
          t.participantName.toLowerCase() === recipient.name.toLowerCase()
      );
      if (existing) {
        if (existing.messages.some((m) => m.id === msgId)) return prev;
        return prev.map((t) =>
          t.id === existing.id
            ? { ...t, unread: false, messages: [...t.messages, newMessage] }
            : t
        );
      }
      const created: MessageThread = {
        id: `thread-${recipient.id}`,
        participantId: recipient.id,
        participantName: recipient.name,
        participantRole: recipient.title,
        participantWorkplace: recipient.currentWorkplace,
        participantExperienceYears: recipient.experienceYears,
        participantAvatar: recipient.avatar,
        unread: false,
        messages: [newMessage],
      };
      return [created, ...prev];
    });

    if (authToken) {
      void fetch('/api/messages/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          id: msgId,
          recipientId: recipient.id,
          recipientName: recipient.name,
          recipientEmail: recipient.email,
          recipientRole: recipient.title,
          recipientWorkplace: recipient.currentWorkplace,
          recipientAvatar: recipient.avatar,
          // Send ZERO plaintext over wire when E2EE envelope is present
          text: envelope ? '' : text,
          image: envelope ? undefined : image,
          ciphertext: envelope?.ciphertext,
          iv: envelope?.iv,
          e2eeVersion: envelope?.e2eeVersion,
          senderPublicKey: envelope?.senderPublicKey,
          recipientPublicKey: envelope?.recipientPublicKey,
          createdAtMs: nowMs,
        }),
      })
        .then(async (res) => {
          const data = (await res.json().catch(() => null)) as
            | {
                threads?: MessageThread[];
                notificationSent?: boolean;
                pushDeliveredCount?: number;
                error?: string;
              }
            | null;
          if (!res.ok) {
            setMessageSendError(
              data?.error || 'Could not deliver message on server. Retrying via cloud...'
            );
            return;
          }
          // Stamp sent + notification receipt cleanly on this exact message ID
          setThreads((prev) =>
            prev.map((t) =>
              t.participantId === recipient.id
                ? {
                    ...t,
                    messages: t.messages.map((m) =>
                      m.id === msgId
                        ? {
                            ...m,
                            status: m.status === 'sending' ? 'sent' : m.status,
                            notificationSent: Boolean(data?.notificationSent ?? true),
                            pushDeliveredCount: data?.pushDeliveredCount ?? m.pushDeliveredCount,
                          }
                        : m
                    ),
                  }
                : t
            )
          );
          if (data && Array.isArray(data.threads)) {
            const decrypted = await decryptThreadsIfNeeded(data.threads);
            handleMergeServerThreads(decrypted);
          }
          void pollNow();
        })
        .catch(() => {
          setMessageSendError('Network issue while sending message — synced via cloud if online.');
        });
    }

    // Mirror encrypted message into Cloud Firestore for instant cross-device & cross-browser delivery
    void saveDirectMessageToFirestore({
      id: msgId,
      sender: currentChef,
      recipient,
      text: envelope ? '' : text,
      image: envelope ? undefined : image,
      envelope,
      time: formattedTime,
      createdAtMs: nowMs,
    }).catch(() => {});
  };

  const handleRegisterChefInDb = async (payload: {
    fullName: string;
    phone: string;
    email: string;
    workplace: string;
    title: string;
    city: string;
    country: string;
    experienceYears: number;
    cuisines: string[];
    bio: string;
    avatar: string;
  }): Promise<{ chef?: Chef; error?: string }> => {
    try {
      const res = await fetch('/api/admin/chefs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken || authToken}`,
        },
        body: JSON.stringify(payload),
      });
      const raw = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        return { error: `Server error (HTTP ${res.status}). Please try again.` };
      }
      if (!res.ok) {
        return {
          error:
            typeof data.error === 'string'
              ? data.error
              : 'Could not register chef profile.',
        };
      }
      if (Array.isArray(data.chefs)) {
        const list = (data.chefs as Chef[]).filter((c) => !isChefLocallyDeleted(c));
        if (adminToken) {
          setAdminChefs(list);
        }
        setChefs(list.map((c) => ({ ...c, phone: '', email: '' })));
      }
      return { chef: data.chef as Chef | undefined };
    } catch {
      return { error: 'Network error while saving chef record.' };
    }
  };

  // handleToggleChefVerified is declared above the standalone /admin route gate

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 overflow-x-clip">
      <PublicHeader
        currentChef={currentChefWithPresence}
        activeSection={activeSection}
        onNavigate={handleNavigate}
        onViewMyProfile={() => handleSelectChefProfile(currentChef)}
        onLogout={handleLogout}
        unreadMessagesCount={unreadMessagesCount}
        unreadNotificationsCount={unreadNotificationsCount}
        onToggleNotifications={() => setNotificationsOpen((prev) => !prev)}
        onPwaInstalled={ensureOsNotificationPermission}
        communities={communities}
        communityCounts={feedCommunityCounts}
        totalAllPosts={feedTotalAll}
        selectedCommunityId={feedFilter.communityId}
        onSelectFeedCategory={(category) => {
          handleNavigate('feed');
          handleChangeFeedFilter({ category });
        }}
        onSelectCommunity={(communityId) => {
          handleNavigate('feed');
          handleChangeFeedFilter({ communityId });
        }}
        onToggleJoinCommunity={handleToggleJoinCommunity}
        onOpenCreateCommunity={() => {
          handleNavigate('feed');
          setCreateGroupSignal((prev) => prev + 1);
        }}
        onOpenCreatePost={() => {
          handleNavigate('feed');
          setCreatePostSignal((prev) => prev + 1);
        }}
        canAccessAdmin={isCurrentChefSoleAdmin}
        onOpenAdminPanel={() => navigateAdminRoute(true)}
      />

      <div className={`flex-1 ${activeSection === 'reels' ? 'pb-14 lg:pb-0' : 'pb-16 lg:pb-0'}`}>
        {activeSection === 'feed' && (
          <FeedView
            currentChef={currentChefWithPresence}
            chefs={chefsWithLivePresence}
            followingIds={followingIds}
            onToggleFollowChef={handleToggleFollowChef}
            onViewPost={handleViewPost}
            communities={communities}
            stories={stories}
            posts={activeCommunityPosts}
            reels={externalFeeds.reels || []}
            totalAllPosts={feedTotalAll}
            totalFilteredPosts={feedTotalFiltered}
            hasMorePosts={feedHasMore}
            feedLoading={feedLoading}
            categoryCounts={feedCategoryCounts}
            communityCounts={feedCommunityCounts}
            feedFilter={feedFilter}
            onChangeFeedFilter={handleChangeFeedFilter}
            onLoadMorePosts={handleLoadMoreFeedPosts}
            pendingNewPostsCount={pendingNewPostsCount}
            onRefreshFeedNow={() => {
              window.scrollTo({ top: 0, behavior: 'smooth' });
              void refreshFeedFresh(true);
            }}
            isRefreshingFeed={isRefreshingFeed}
            jobs={displayJobs}
            liveSyncMeta={liveSyncMeta}
            onSyncLiveJobs={handleSyncLiveJobs}
            onNavigate={handleNavigate}
            onSelectChef={handleSelectChefProfile}
            onOpenPrivateChat={handleOpenPrivateChat}
            onCreatePost={handleCreatePost}
            onUpdatePost={handleUpdatePost}
            onDeletePost={handleDeletePost}
            canAdminModerate={isCurrentChefSoleAdmin}
            onCreateStory={handleCreateStory}
            onUploadVideo={uploadChefClipVideo}
            onDeleteStory={handleDeleteStory}
            onToggleLikeStory={handleToggleLikeStory}
            onAddStoryComment={handleAddStoryComment}
            onViewStory={handleViewStory}
            onCreateJobFromPost={handleCreateJob}
            onVotePost={handleVotePost}
            onToggleLikePost={handleToggleLikePost}
            onReactPost={handleReactPost}
            onSharePost={handleSharePost}
            onToggleSavePost={handleToggleSavePost}
            onAddComment={handleAddComment}
            onCreateCommunity={handleCreateCommunity}
            onToggleJoinCommunity={handleToggleJoinCommunity}
            totalChefsCount={totalChefsCount}
            openCreateGroupSignal={createGroupSignal}
            openCreatePostSignal={createPostSignal}
            focusedPostId={focusedPostId}
          />
        )}

        {activeSection === 'reels' && (
          <ReelsView
            currentChef={currentChefWithPresence}
            reels={externalFeeds.reels || []}
            reelsMeta={externalFeeds.meta.reels}
            isSyncing={syncingExternalKind === 'reels'}
            refreshSignal={reelsRefreshSignal}
            onSyncReels={() => {
              reelsSessionSeedRef.current = Date.now();
              setReelsRefreshSignal((s) => s + 1);
              void fetchFreshReelsTick({ forceRotate: true, forceRefresh: true });
            }}
            onNeedMoreReels={() => {
              reelsSessionSeedRef.current = Date.now();
              void fetchFreshReelsTick({ appendOnly: true });
            }}
            onCloseReels={() => handleNavigate('feed')}
            onMarkReelSeen={markReelSeen}
            onReelCompleted={handleReelCompleted}
            onToggleLikePost={handleToggleLikePost}
            onToggleSavePost={handleToggleSavePost}
            onAddComment={handleAddComment}
          />
        )}

        {activeSection === 'media' && (
          <MediaGalleryView
            currentChef={currentChefWithPresence}
            chefs={chefsWithLivePresence}
            posts={userPosts}
            externalMedia={externalFeeds.media}
            externalVideos={externalFeeds.videos || []}
            reels={externalFeeds.reels || []}
            externalMeta={externalFeeds.meta.media}
            reelsMeta={externalFeeds.meta.reels}
            isSyncingExternal={syncingExternalKind === 'media'}
            isSyncingReels={syncingExternalKind === 'reels'}
            onSyncExternal={() => handleSyncExternalFeed('media')}
            onSyncReels={() => void handleSyncExternalFeed('reels')}
            onOpenFullReels={() => handleNavigate('reels')}
            onCreatePost={handleCreatePost}
            onVotePost={handleVotePost}
            onToggleLikePost={handleToggleLikePost}
            onToggleSavePost={handleToggleSavePost}
            onAddComment={handleAddComment}
            onSelectChef={handleSelectChefProfile}
            onOpenPrivateChat={handleOpenPrivateChat}
          />
        )}

        {(activeSection === 'recipes' || activeSection === 'books') && (
          <CategoryHubView
            mode={activeSection}
            currentChef={currentChefWithPresence}
            chefs={chefsWithLivePresence}
            communities={communities}
            posts={userPosts}
            externalItems={
              activeSection === 'recipes' ? externalFeeds.recipes : externalFeeds.books
            }
            externalMeta={
              activeSection === 'recipes'
                ? externalFeeds.meta.recipes
                : externalFeeds.meta.books
            }
            isSyncingExternal={syncingExternalKind === activeSection}
            onSyncExternal={() => handleSyncExternalFeed(activeSection)}
            onCreatePost={handleCreatePost}
            onVotePost={handleVotePost}
            onToggleLikePost={handleToggleLikePost}
            onToggleSavePost={handleToggleSavePost}
            onAddComment={handleAddComment}
            onSelectChef={handleSelectChefProfile}
            onOpenPrivateChat={handleOpenPrivateChat}
          />
        )}

        {activeSection === 'jobs' && (
          <JobsView
            jobs={displayJobs}
            liveSources={liveSources}
            liveSyncMeta={liveSyncMeta}
            onSyncLiveJobs={handleSyncLiveJobs}
            onCreateJob={handleCreateJob}
          />
        )}

        {activeSection === 'chefs' && (
          <ChefsView
            currentChef={currentChefWithPresence}
            authToken={authToken}
            chefs={chefsWithLivePresence}
            followingIds={followingIds}
            onToggleFollowChef={handleToggleFollowChef}
            totalChefsCount={totalChefsCount}
            chefsPage={chefsPage}
            chefsHasMore={chefsHasMore}
            chefsLoading={chefsLoading}
            chefSearch={chefSearch}
            chefCuisineTab={chefCuisineTab}
            onChefQueryChange={handleChefQueryChange}
            posts={chefsViewPosts}
            selectedChef={selectedChef}
            onSelectChef={handleSelectChefProfile}
            onOpenPrivateChat={handleOpenPrivateChat}
            isCloudSyncConnected={isFirebaseCloudConnected}
            cloudSyncWarning={cloudSyncWarning}
            onConnectGoogleCloudSync={handleConnectChefGoogleCloudSync}
            onProfileUpdated={async (payload) => {
              saveLocalChefBackup(payload.chef);
              setAuthToken(payload.token);
              setCurrentChef(payload.chef);
              setSelectedChefDetail((prev) =>
                prev && prev.id === payload.chef.id ? payload.chef : prev
              );
              syncChefAvatarEverywhere(payload.chef);
              setChefs((prev) => {
                const baseList = payload.chefs.length > 0 ? payload.chefs : prev;
                const exists = baseList.some((c) => c.id === payload.chef.id);
                return exists
                  ? baseList.map((c) => (c.id === payload.chef.id ? payload.chef : c))
                  : [payload.chef, ...baseList];
              });
              if (typeof payload.totalChefsCapacity === 'number') {
                setTotalChefsCount(payload.totalChefsCapacity);
              }
              if (payload.chef.profileCompleted !== false) {
                const saveOutcome = await saveChefProfileToFirestore(payload.chef, {
                  uploadedAvatarDataUrl: payload.uploadedAvatarDataUrl,
                  forceOverwrite: true,
                }).catch((err) => ({
                  ok: false,
                  synced: false as const,
                  reason: 'error' as const,
                  error: err instanceof Error ? err.message : undefined,
                }));
                if (saveOutcome.synced) {
                  setCloudSyncWarning('');
                } else if (saveOutcome.reason === 'no-firebase-auth') {
                  setCloudSyncWarning(
                    'Saved on this device. Connect Google Cloud Sync so your photo, bio, and credentials stay synced across devices and restarts.'
                  );
                } else {
                  setCloudSyncWarning(
                    saveOutcome.error ||
                      'Saved on this device, but Cloud Firestore sync could not verify right now. Click Connect Google Cloud Sync to retry.'
                  );
                }
              }
            }}
            showRegisterModal={showRegisterModal}
            onSetShowRegisterModal={setShowRegisterModal}
            onRegisterChef={handleRegisterChefInDb}
          />
        )}

        {activeSection === 'messages' && (
          <WhatsAppChatView
            currentChef={currentChefWithPresence}
            chefs={chefsWithLivePresence}
            threads={threads}
            selectedChefId={chatChefId}
            myPublicKeyJwk={myE2EEKeyPair?.publicKeyJwk}
            sendError={messageSendError}
            onClearSendError={() => setMessageSendError('')}
            onSelectChefProfile={handleSelectChefProfile}
            onSendMessage={(recipient, text, image) => {
              void handleSendWhatsAppMessage(recipient, text, image);
            }}
            onMarkThreadRead={handleMarkThreadRead}
          />
        )}

        {activeSection === 'admin' && isCurrentChefSoleAdmin && (
          <AdminRegistryView
            adminToken={effectiveAdminToken}
            adminEmail={effectiveAdminEmail}
            chefs={adminChefs}
            totalChefsCount={adminTotalCount}
            registeredChefsCount={adminRegisteredCount}
            emailVerifiedCount={adminEmailVerifiedCount}
            adminPage={adminPage}
            adminHasMore={adminHasMore}
            adminScope={adminScope}
            adminSearch={adminSearch}
            onAdminQueryChange={handleAdminQueryChange}
            communities={communities}
            totalFeedPosts={feedTotalAll}
            jobs={displayJobs}
            loading={adminLoading}
            onAdminAuthenticated={handleAdminAuthenticated}
            onAdminLogout={handleAdminLogout}
            onRefreshDatabase={() => fetchAdminDatabase()}
            onToggleChefVerified={handleToggleChefVerified}
            onChefUpdated={handleAdminChefUpdated}
            onChefDeleted={handleAdminChefDeleted}
            onChefsBulkDeleted={handleAdminChefsBulkDeleted}
            onSelectChef={handleSelectChefProfile}
            onPostBoosted={handlePostBoosted}
            onBulkBoosted={handleBulkBoosted}
            onStoryBoosted={handleStoryBoosted}
            onBulkStoriesBoosted={handleBulkStoriesBoosted}
            onFollowersBoosted={handleFollowersBoosted}
            pendingCloudDeletesCount={pendingCloudDeletes.length}
            isGoogleCloudAdmin={isGoogleAdminSessionActive()}
            onConnectGoogleCloudSync={handleConnectGoogleCloudSync}
          />
        )}
      </div>

      <footer className="hidden lg:block bg-white border-t border-slate-200 py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <p className="font-medium text-slate-700">
            Chefsbook · Global Networking Platform for Chefs Worldwide
          </p>
          <div className="flex flex-wrap items-center gap-5">
            <button type="button" onClick={() => handleNavigate('feed')} className="hover:text-slate-900 cursor-pointer">
              Feed
            </button>
            <button type="button" onClick={() => handleNavigate('reels')} className="hover:text-slate-900 cursor-pointer">
              Reels
            </button>
            <button type="button" onClick={() => handleNavigate('media')} className="hover:text-slate-900 cursor-pointer">
              Photos &amp; Videos
            </button>
            <button type="button" onClick={() => handleNavigate('recipes')} className="hover:text-slate-900 cursor-pointer">
              Recipes
            </button>
            <button type="button" onClick={() => handleNavigate('books')} className="hover:text-slate-900 cursor-pointer">
              Books
            </button>
            <button type="button" onClick={() => handleNavigate('jobs')} className="hover:text-slate-900 cursor-pointer">
              Jobs
            </button>
            <button type="button" onClick={() => handleNavigate('chefs')} className="hover:text-slate-900 cursor-pointer">
              Chefs
            </button>
            <button type="button" onClick={() => handleNavigate('messages')} className="hover:text-slate-900 cursor-pointer">
              Messages
            </button>
          </div>
        </div>
      </footer>

      {(() => {
        const resolveWithPostLinks = (items: ChefNotification[]): ChefNotification[] =>
          items.map((n) => {
            const directLink =
              sanitizeHttpUrl(n.linkUrl) ||
              extractFirstSafeHttpUrl(n.body) ||
              extractFirstSafeHttpUrl(n.title);
            if (directLink) {
              return n.linkUrl === directLink ? n : { ...n, linkUrl: directLink };
            }
            if (n.targetId) {
              const matchedPost =
                communityFeedPosts.find((p) => p.id === n.targetId) ||
                userPosts.find((p) => p.id === n.targetId);
              if (matchedPost) {
                const postLink =
                  sanitizeHttpUrl(matchedPost.externalUrl) ||
                  extractFirstSafeHttpUrl(matchedPost.body) ||
                  extractFirstSafeHttpUrl(matchedPost.title);
                if (postLink) {
                  return { ...n, linkUrl: postLink };
                }
              }
            }
            return n;
          });

        const enrichedToasts = resolveWithPostLinks(activeToasts);
        const enrichedNotifications = resolveWithPostLinks(notifications);

        return (
          <>
            <NotificationToasts
              toasts={enrichedToasts}
              onDismiss={dismissToast}
              onOpen={handleOpenNotification}
            />

            <NotificationPanel
              isOpen={notificationsOpen}
              notifications={enrichedNotifications}
              unreadCount={unreadNotificationsCount}
              notificationPermission={notificationPermission}
              pushSubscribed={pushSubscribed}
              onEnableLockScreenAlerts={requestNotificationsNow}
              onOpenInstallGuide={() => setIosInstallGuideOpen(true)}
              onClose={() => setNotificationsOpen(false)}
              onOpenNotification={handleOpenNotification}
              onMarkAllRead={() => void markNotificationsRead()}
            />
          </>
        );
      })()}

      <OfflineIndicator />
      <IOSInstallBanner
        hasMobileBottomNav
        externalGuideOpen={iosInstallGuideOpen}
        onExternalGuideClose={() => setIosInstallGuideOpen(false)}
        notificationPermission={notificationPermission}
        pushSubscribed={pushSubscribed}
        supportsPush={supportsPush}
        onEnableLockScreenAlerts={requestNotificationsNow}
      />

      {showSecondLoginBoostModal && (
        <EditChefProfileModal
          chef={currentChef}
          authToken={authToken}
          isSecondLoginPrompt
          isCloudSyncConnected={isFirebaseCloudConnected}
          onConnectGoogleCloudSync={handleConnectChefGoogleCloudSync}
          onClose={() => {
            setShowSecondLoginBoostModal(false);
            try {
              window.localStorage.setItem(
                `chefsbook_boost_prompt_dismissed_${currentChef.id}`,
                '1'
              );
            } catch {
              // ignore storage errors
            }
          }}
          onSaved={async (payload) => {
            saveLocalChefBackup(payload.chef);
            setShowSecondLoginBoostModal(false);
            setAuthToken(payload.token);
            setCurrentChef(payload.chef);
            setSelectedChefDetail((prev) =>
              prev && prev.id === payload.chef.id ? payload.chef : prev
            );
            syncChefAvatarEverywhere(payload.chef);
            setChefs((prev) => {
              const baseList = payload.chefs.length > 0 ? payload.chefs : prev;
              const exists = baseList.some((c) => c.id === payload.chef.id);
              return exists
                ? baseList.map((c) => (c.id === payload.chef.id ? payload.chef : c))
                : [payload.chef, ...baseList];
            });
            if (typeof payload.totalChefsCapacity === 'number') {
              setTotalChefsCount(payload.totalChefsCapacity);
            }
            try {
              window.localStorage.setItem(
                `chefsbook_boost_prompt_dismissed_${payload.chef.id}`,
                '1'
              );
            } catch {
              // ignore storage errors
            }
            const saveOutcome = await saveChefProfileToFirestore(payload.chef, {
              uploadedAvatarDataUrl: payload.uploadedAvatarDataUrl,
              forceOverwrite: true,
            }).catch((err) => ({
              ok: false,
              synced: false as const,
              reason: 'error' as const,
              error: err instanceof Error ? err.message : undefined,
            }));
            if (saveOutcome.synced) {
              setCloudSyncWarning('');
            } else if (saveOutcome.reason === 'no-firebase-auth') {
              setCloudSyncWarning(
                'Saved on this device. Connect Google Cloud Sync so your photo, bio, and credentials stay synced across devices and restarts.'
              );
            } else {
              setCloudSyncWarning(
                saveOutcome.error ||
                  'Saved on this device, but Cloud Firestore sync could not verify right now. Click Connect Google Cloud Sync to retry.'
              );
            }
          }}
        />
      )}
    </div>
  );
}
