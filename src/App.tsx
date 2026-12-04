import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Chef,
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
import { MediaGalleryView } from './components/MediaGalleryView';
import { CategoryHubView } from './components/CategoryHubView';
import { JobsView } from './components/JobsView';
import { ChefsView } from './components/ChefsView';
import { WhatsAppChatView } from './components/WhatsAppChatView';
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  fetchAllChefsForAdminFromFirestore,
  fetchRealChefsFromFirestore,
  fetchUserPostsFromFirestore,
  isBootstrappedAdminEmail,
  saveChefProfileToFirestore,
  saveUserPostToFirestore,
  signOutFirebaseChef,
} from './firebase';
import { AdminRegistryView } from './components/AdminRegistryView';
import { CompleteChefProfileModal } from './components/CompleteChefProfileModal';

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

export default function App() {
  // Server-verified session tokens & authenticated records kept in React memory only
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentChef, setCurrentChef] = useState<Chef | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(true);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);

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

  const [activeSection, setActiveSection] = useState<NavSection>('feed');
  const [selectedChefId, setSelectedChefId] = useState<string | null>(null);
  const [chatChefId, setChatChefId] = useState<string | null>(null);
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [createGroupSignal, setCreateGroupSignal] = useState(0);

  const [communities, setCommunities] = usePersistedState<CommunityGroup[]>(
    'chefsbook_communities_v6',
    INITIAL_COMMUNITIES
  );
  const [stories, setStories] = usePersistedState<ChefStory[]>('chefsbook_stories_v5', INITIAL_STORIES);
  const [userPosts, setUserPosts] = usePersistedState<CommunityPost[]>('chefsbook_user_uploads_v3', []);
  const userPostsRef = useRef<CommunityPost[]>(userPosts);
  userPostsRef.current = userPosts;
  const [jobs, setJobs] = usePersistedState<CulinaryJob[]>('chefsbook_jobs_v4', INITIAL_JOBS);
  const [threads, setThreads] = usePersistedState<MessageThread[]>(
    'chefsbook_messages_v5',
    INITIAL_MESSAGES
  );

  // Sharded 500+ Community Feed State
  const [communityFeedPosts, setCommunityFeedPosts] = useState<CommunityPost[]>(
    () => INITIAL_FALLBACK_PAGE.posts
  );
  const [feedPage, setFeedPage] = useState<number>(1);
  const [feedTotalAll, setFeedTotalAll] = useState<number>(INITIAL_FALLBACK_PAGE.totalAllPosts);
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
  const feedRequestSeqRef = useRef(0);

  // External feeds extracted automatically for Photos/Videos (Instagram), Recipes (Allrecipes), Books (Chefest)
  const [externalFeeds, setExternalFeeds] = useState<ExternalFeedsResponse>(FALLBACK_EXTERNAL_FEEDS);
  const [syncingExternalKind, setSyncingExternalKind] = useState<'media' | 'recipes' | 'books' | null>(null);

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
      meta: {
        media: incoming.meta?.media || FALLBACK_EXTERNAL_FEEDS.meta.media,
        recipes: incoming.meta?.recipes || FALLBACK_EXTERNAL_FEEDS.meta.recipes,
        books: incoming.meta?.books || FALLBACK_EXTERNAL_FEEDS.meta.books,
        videos: incoming.meta?.videos,
      },
    };
  }, []);

  const fetchExternalFeedsCache = useCallback(async () => {
    try {
      const res = await fetch('/api/feeds/external');
      if (res.ok) {
        const data = (await res.json()) as ExternalFeedsResponse;
        setExternalFeeds(mergeExternalFeeds(data));
      }
    } catch {
      // keep fallback external feeds if API unavailable
    }
  }, [mergeExternalFeeds]);

  const handleSyncExternalFeed = useCallback(
    async (kind: 'media' | 'recipes' | 'books') => {
      setSyncingExternalKind(kind);
      try {
        const res = await fetch('/api/feeds/external/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind }),
        });
        if (res.ok) {
          const data = (await res.json()) as ExternalFeedsResponse;
          setExternalFeeds(mergeExternalFeeds(data));
        }
      } catch {
        // keep current external feeds on static/offline host
      } finally {
        setSyncingExternalKind(null);
      }
    },
    [mergeExternalFeeds]
  );

  const fetchCommunityFeedPage = useCallback(
    async (pageNum: number, filterState: FeedFilterState, append: boolean) => {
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
            const qLower = filterState.q.trim().toLowerCase();
            const matchingLocalUserPosts = userPostsRef.current.filter((up) => {
              if (filterState.communityId !== 'all' && up.communityId !== filterState.communityId) {
                return false;
              }
              if (qLower) {
                const hay = `${up.title} ${up.body} ${up.authorName} ${up.authorWorkplace} ${up.city}`.toLowerCase();
                if (!hay.includes(qLower)) return false;
              }
              return true;
            });
            const seen = new Set<string>();
            const merged: CommunityPost[] = [];
            for (const p of matchingLocalUserPosts) {
              if (!seen.has(p.id)) {
                seen.add(p.id);
                merged.push({ ...p, isUserPost: true });
              }
            }
            for (const p of data.posts) {
              if (!seen.has(p.id)) {
                seen.add(p.id);
                merged.push(p);
              }
            }
            return merged;
          }
          const existingIds = new Set(prev.map((p) => p.id));
          return [...prev, ...data.posts.filter((p) => !existingIds.has(p.id))];
        });
        setFeedPage(data.page);
        setFeedTotalAll(Math.max(data.totalAllPosts, userPostsRef.current.length));
        setFeedTotalFiltered(Math.max(data.total, userPostsRef.current.length));
        setFeedHasMore(data.hasMore);
        setFeedCategoryCounts(data.categoryCounts || {});
        setFeedCommunityCounts(data.communityCounts || {});
      };

      try {
        const params = new URLSearchParams({
          page: String(pageNum),
          limit: '25',
          category: filterState.category,
          communityId: filterState.communityId,
          sort: filterState.sort,
          q: filterState.q,
        });
        const res = await fetch(`/api/feed/posts?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as FeedPostsPageResponse;
        if (seq !== feedRequestSeqRef.current) return;
        if (!Array.isArray(data.posts)) throw new Error('Invalid feed payload');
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
      } finally {
        if (seq === feedRequestSeqRef.current) {
          setFeedLoading(false);
        }
      }
    },
    []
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
        const res = await fetch(`/api/chefs?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as ChefsPageResponse;
        if (Array.isArray(data.chefs)) {
          setChefs(data.chefs);
          setTotalChefsCount(data.total);
          setChefsPage(data.page);
          setChefsHasMore(data.hasMore);
        }
      } finally {
        setChefsLoading(false);
      }
    },
    [authToken]
  );

  const fetchAdminDatabase = useCallback(
    async (opts?: {
      tokenOverride?: string;
      page?: number;
      q?: string;
      scope?: 'registered' | 'all';
    }) => {
      const activeToken = opts?.tokenOverride || adminToken;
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
        const res = await fetch(`/api/admin/chefs?${qs.toString()}`, {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
        if (res.ok) {
          const data = (await res.json()) as ChefsPageResponse;
          if (Array.isArray(data.chefs)) {
            setAdminChefs(data.chefs);
            setAdminTotalCount(data.total);
            setAdminRegisteredCount(data.registeredCount ?? data.total);
            setAdminEmailVerifiedCount(data.totalEmailVerified ?? 0);
            setAdminPage(data.page);
            setAdminHasMore(data.hasMore);
          }
        } else if (res.status === 401) {
          setAdminToken(null);
          setAdminEmail(null);
          setAdminChefs([]);
        }
      } finally {
        setAdminLoading(false);
      }
    },
    [adminToken, adminPage, adminSearch, adminScope]
  );

  const lastAutoSyncRef = useRef<number>(0);
  useEffect(() => {
    const syncAll = () => {
      lastAutoSyncRef.current = Date.now();
      fetchLiveJobsCache();
      fetchExternalFeedsCache();
      fetchCommunityFeedPage(1, feedFilter, false);
    };
    syncAll();

    const intervalId = window.setInterval(() => {
      fetchLiveJobsCache();
      fetchExternalFeedsCache();
    }, 10 * 60 * 1000);

    const handleResumeSync = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAutoSyncRef.current > 120_000) {
        syncAll();
      }
    };
    const handleOnlineSync = () => syncAll();

    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('online', handleOnlineSync);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('online', handleOnlineSync);
    };
  }, [fetchLiveJobsCache, fetchExternalFeedsCache]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (adminToken && activeSection === 'admin') {
      fetchAdminDatabase({ tokenOverride: adminToken, page: adminPage, q: adminSearch, scope: adminScope });
    }
  }, [adminToken, activeSection, adminPage, adminSearch, adminScope, fetchAdminDatabase]);

  // Auto-fetch 100+ real embedded Photos, Allrecipes Recipes, and Chefest Books when opening those sections
  const autoSyncedSectionRef = useRef<Record<string, boolean>>({});
  useEffect(() => {
    if (activeSection !== 'media' && activeSection !== 'recipes' && activeSection !== 'books') {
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

  const handleMarkThreadRead = useCallback(
    (participantId: string) => {
      setThreads((prev) =>
        prev.map((t) => (t.participantId === participantId ? { ...t, unread: false } : t))
      );
    },
    [setThreads]
  );

  const handleChangeFeedFilter = useCallback(
    (next: Partial<FeedFilterState>) => {
      setFeedFilter((prev) => {
        const merged = { ...prev, ...next };
        fetchCommunityFeedPage(1, merged, false);
        return merged;
      });
    },
    [fetchCommunityFeedPage]
  );

  const handleLoadMoreFeedPosts = useCallback(() => {
    if (feedLoading || !feedHasMore) return;
    fetchCommunityFeedPage(feedPage + 1, feedFilter, true);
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

  const handleAuthenticated = useCallback(
    (payload: {
      token: string;
      chef: Chef;
      chefs: Chef[];
      totalChefsCapacity?: number;
    }) => {
      setAuthToken(payload.token);
      setCurrentChef(payload.chef);
      if (payload.chefs.length > 0) {
        setChefs(payload.chefs);
      }
      if (typeof payload.totalChefsCapacity === 'number') {
        setTotalChefsCount(payload.totalChefsCapacity);
      }
      setChefsHasMore(true);
      setActiveSection('feed');
      setSelectedChefId(null);
      setRestoringSession(false);
      fetchChefsDirectory({ page: 1, q: '', cuisine: 'All Cuisines', tokenOverride: payload.token });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [fetchChefsDirectory]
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

  // Permanent Cloud Firestore sync & rehydration so real chefs & chef posts survive backend restarts/redeploys
  useEffect(() => {
    if (!currentChef || !authToken) return;
    let cancelled = false;

    const runCloudSync = async () => {
      if (!auth.currentUser) return;

      if (currentChef.profileCompleted !== false) {
        saveChefProfileToFirestore(currentChef).catch(() => {});
      }

      try {
        const fbUser = auth.currentUser;
        const isAdminCloudUser = Boolean(fbUser?.emailVerified && isBootstrappedAdminEmail(fbUser.email));
        const cloudChefs = isAdminCloudUser
          ? await fetchAllChefsForAdminFromFirestore()
          : await fetchRealChefsFromFirestore();

        if (!cancelled && cloudChefs.length > 0) {
          setChefs((prev) => {
            const byKey = new Map<string, Chef>();
            for (const c of prev) byKey.set(c.id, c);
            for (const c of cloudChefs) {
              const existing = byKey.get(c.id);
              if (!existing) {
                byKey.set(c.id, c);
              } else {
                byKey.set(c.id, {
                  ...existing,
                  email: existing.email || c.email,
                  phone: existing.phone || c.phone,
                });
              }
            }
            const merged = Array.from(byKey.values());
            setTotalChefsCount((prevCount) => Math.max(prevCount, merged.length));
            return merged;
          });

          const syncRes = await fetch('/api/chefs/sync-cloud', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken || authToken}`,
            },
            body: JSON.stringify({ chefs: cloudChefs }),
          }).catch(() => null);

          if (!cancelled && syncRes?.ok && adminToken) {
            void fetchAdminDatabase({ tokenOverride: adminToken });
          }
        }
      } catch {
        // ignore if Firestore unavailable
      }

      try {
        const cloudPosts = await fetchUserPostsFromFirestore();
        if (!cancelled && cloudPosts.length > 0) {
          setUserPosts((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const additions = cloudPosts.filter((p) => !seen.has(p.id));
            return additions.length > 0 ? [...prev, ...additions] : prev;
          });
          setCommunityFeedPosts((prev) => {
            const seen = new Set<string>();
            const next: CommunityPost[] = [];
            for (const p of [...userPostsRef.current, ...cloudPosts]) {
              if (!seen.has(p.id)) {
                seen.add(p.id);
                next.push({ ...p, isUserPost: true });
              }
            }
            for (const p of prev) {
              if (!seen.has(p.id)) {
                seen.add(p.id);
                next.push(p);
              }
            }
            return next;
          });
        }
      } catch {
        // ignore if Firestore unavailable
      }
    };

    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser && !cancelled) {
        void runCloudSync();
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [currentChef, authToken, adminToken, fetchAdminDatabase, setUserPosts]);

  const handleLogout = async () => {
    setAuthToken(null);
    setCurrentChef(null);
    setAdminToken(null);
    setAdminEmail(null);
    setAdminChefs([]);
    setSelectedChefId(null);
    setActiveSection('feed');
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'Chefsbook-Client' },
      });
    } catch {
      // ignore if static hosting
    }
    await signOutFirebaseChef();
  };

  const handleAdminAuthenticated = (payload: { token: string; adminEmail: string }) => {
    setAdminToken(payload.token);
    setAdminEmail(payload.adminEmail);
    fetchAdminDatabase({ tokenOverride: payload.token, page: 1, q: '', scope: 'registered' });
  };

  const handleAdminLogout = () => {
    setAdminToken(null);
    setAdminEmail(null);
    setAdminChefs([]);
  };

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

  const selectedChef =
    (activeSection === 'admin' ? adminChefs : chefs).find((c) => c.id === selectedChefId) ||
    chefs.find((c) => c.id === selectedChefId) ||
    null;
  const unreadMessagesCount = threads.filter((t) => t.unread).length;

  // User-uploaded media/recipes/books stay separate from 500 community feed posts so Instagram/Allrecipes/Chefest extractors stay active when empty
  const activeCommunityPosts: CommunityPost[] =
    communityFeedPosts.length > 0 ? communityFeedPosts : INITIAL_FALLBACK_PAGE.posts;

  const handleNavigate = (section: NavSection) => {
    setSelectedChefId(null);
    setActiveSection(section);
  };

  const handleSelectChefProfile = (chef: Chef | null) => {
    if (!chef) {
      setSelectedChefId(null);
      return;
    }
    if (!chefs.some((c) => c.id === chef.id)) {
      setChefs((prev) => [chef, ...prev]);
    }
    setSelectedChefId(chef.id);
    setActiveSection('chefs');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenPrivateChat = (chef: Chef) => {
    if (!chefs.some((c) => c.id === chef.id)) {
      setChefs((prev) => [chef, ...prev]);
    }
    setChatChefId(chef.id);
    setSelectedChefId(null);
    setActiveSection('messages');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleCreatePost = async (post: CommunityPost) => {
    const stampedPost: CommunityPost = { ...post, isUserPost: true };
    const resetFilter: FeedFilterState = { category: 'All', communityId: 'all', sort: 'new', q: '' };
    setFeedFilter(resetFilter);
    setUserPosts((prev) => [stampedPost, ...prev.filter((p) => p.id !== stampedPost.id)]);
    setCommunityFeedPosts((prev) => [stampedPost, ...prev.filter((p) => p.id !== stampedPost.id)]);
    setFeedTotalAll((prev) => prev + 1);
    setFeedTotalFiltered((prev) => prev + 1);

    // Permanently save chef post in Cloud Firestore so it survives backend restarts and always appears #1
    saveUserPostToFirestore(stampedPost).catch(() => {});

    if (authToken) {
      try {
        const res = await fetch('/api/feed/posts', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify(stampedPost),
        });
        if (res.ok) {
          fetchCommunityFeedPage(1, resetFilter, false);
        }
      } catch {
        // local optimistic state & Firestore write remain
      }
    }
  };

  const handleCreateStory = (story: ChefStory) => {
    setStories((prev) => [story, ...prev]);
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

  const mutateExternalFeeds = (transform: (list: CommunityPost[]) => CommunityPost[]) => {
    setExternalFeeds((prev) => ({
      ...prev,
      media: transform(prev.media),
      recipes: transform(prev.recipes),
      books: transform(prev.books),
    }));
  };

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
          ? { ...p, likedByMe: !p.likedByMe, likes: p.likedByMe ? p.likes - 1 : p.likes + 1 }
          : p
      );
    setUserPosts(applyLike);
    setCommunityFeedPosts(applyLike);
    mutateExternalFeeds(applyLike);
    syncPostMutation(postId, { action: 'like' });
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

  const handleSendWhatsAppMessage = (recipient: Chef, text: string, image?: string) => {
    const newMessage = {
      id: `m-${Date.now()}`,
      sender: 'me' as const,
      text,
      image,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setThreads((prev) => {
      const existing = prev.find(
        (t) =>
          t.participantId === recipient.id ||
          t.participantName.toLowerCase() === recipient.name.toLowerCase()
      );
      if (existing) {
        return prev.map((t) =>
          t.id === existing.id
            ? { ...t, unread: false, messages: [...t.messages, newMessage] }
            : t
        );
      }
      const created: MessageThread = {
        id: `msg-${Date.now()}`,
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
        const list = data.chefs as Chef[];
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

  const handleToggleChefVerified = async (chefId: string) => {
    if (!adminToken) return;
    try {
      const res = await fetch(`/api/admin/chefs/${encodeURIComponent(chefId)}/verify`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.chefs)) {
          setAdminChefs(data.chefs);
          setChefs(data.chefs.map((c: Chef) => ({ ...c, phone: '', email: '' })));
        }
      }
    } catch {
      // ignore transient network failure
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 overflow-x-hidden">
      <PublicHeader
        currentChef={currentChef}
        activeSection={activeSection}
        onNavigate={handleNavigate}
        onViewMyProfile={() => handleSelectChefProfile(currentChef)}
        onLogout={handleLogout}
        unreadMessagesCount={unreadMessagesCount}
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
      />

      <div className="flex-1">
        {activeSection === 'feed' && (
          <FeedView
            currentChef={currentChef}
            chefs={chefs}
            communities={communities}
            stories={stories}
            posts={activeCommunityPosts}
            totalAllPosts={feedTotalAll}
            totalFilteredPosts={feedTotalFiltered}
            hasMorePosts={feedHasMore}
            feedLoading={feedLoading}
            categoryCounts={feedCategoryCounts}
            communityCounts={feedCommunityCounts}
            feedFilter={feedFilter}
            onChangeFeedFilter={handleChangeFeedFilter}
            onLoadMorePosts={handleLoadMoreFeedPosts}
            jobs={displayJobs}
            liveSyncMeta={liveSyncMeta}
            onSyncLiveJobs={handleSyncLiveJobs}
            onNavigate={handleNavigate}
            onSelectChef={handleSelectChefProfile}
            onOpenPrivateChat={handleOpenPrivateChat}
            onCreatePost={handleCreatePost}
            onCreateStory={handleCreateStory}
            onCreateJobFromPost={handleCreateJob}
            onVotePost={handleVotePost}
            onToggleLikePost={handleToggleLikePost}
            onToggleSavePost={handleToggleSavePost}
            onAddComment={handleAddComment}
            onCreateCommunity={handleCreateCommunity}
            onToggleJoinCommunity={handleToggleJoinCommunity}
            openCreateGroupSignal={createGroupSignal}
          />
        )}

        {activeSection === 'media' && (
          <MediaGalleryView
            currentChef={currentChef}
            chefs={chefs}
            posts={userPosts}
            externalMedia={externalFeeds.media}
            externalMeta={externalFeeds.meta.media}
            isSyncingExternal={syncingExternalKind === 'media'}
            onSyncExternal={() => handleSyncExternalFeed('media')}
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
            currentChef={currentChef}
            chefs={chefs}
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
            chefs={chefs}
            totalChefsCount={totalChefsCount}
            chefsPage={chefsPage}
            chefsHasMore={chefsHasMore}
            chefsLoading={chefsLoading}
            chefSearch={chefSearch}
            chefCuisineTab={chefCuisineTab}
            onChefQueryChange={handleChefQueryChange}
            posts={activeCommunityPosts}
            selectedChef={selectedChef}
            onSelectChef={handleSelectChefProfile}
            onOpenPrivateChat={handleOpenPrivateChat}
            showRegisterModal={showRegisterModal}
            onSetShowRegisterModal={setShowRegisterModal}
            onRegisterChef={handleRegisterChefInDb}
          />
        )}

        {activeSection === 'messages' && (
          <WhatsAppChatView
            currentChef={currentChef}
            chefs={chefs}
            threads={threads}
            selectedChefId={chatChefId}
            onSelectChefProfile={handleSelectChefProfile}
            onSendMessage={handleSendWhatsAppMessage}
            onMarkThreadRead={handleMarkThreadRead}
          />
        )}

        {activeSection === 'admin' && (
          <AdminRegistryView
            adminToken={adminToken}
            adminEmail={adminEmail}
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
            onSelectChef={handleSelectChefProfile}
          />
        )}
      </div>

      <footer className="bg-white border-t border-slate-200 py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <p className="font-medium text-slate-700">
            Chefsbook · Global Networking Platform for Chefs Worldwide
          </p>
          <div className="flex flex-wrap items-center gap-5">
            <button type="button" onClick={() => handleNavigate('feed')} className="hover:text-slate-900 cursor-pointer">
              Feed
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
            <button type="button" onClick={() => handleNavigate('admin')} className="hover:text-slate-900 cursor-pointer">
              Admin
            </button>
          </div>
        </div>
      </footer>

      {currentChef.profileCompleted === false && (
        <CompleteChefProfileModal
          chef={currentChef}
          authToken={authToken}
          onCompleted={(payload) => {
            setAuthToken(payload.token);
            setCurrentChef(payload.chef);
            if (payload.chefs.length > 0) {
              setChefs(payload.chefs);
            }
            if (typeof payload.totalChefsCapacity === 'number') {
              setTotalChefsCount(payload.totalChefsCapacity);
            }
          }}
          onSignOut={handleLogout}
        />
      )}
    </div>
  );
}
