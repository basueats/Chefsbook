import type { CommunityPost } from '../types.ts';
import { FALLBACK_EXTERNAL_FEEDS } from './externalFallback.ts';

// Zero fake posts or fake chef names — fallback only uses real synced external culinary items + real user posts.
export function getFallbackCommunityPosts(): CommunityPost[] {
  return [
    ...(FALLBACK_EXTERNAL_FEEDS.videos || []),
    ...FALLBACK_EXTERNAL_FEEDS.media,
    ...FALLBACK_EXTERNAL_FEEDS.recipes,
    ...FALLBACK_EXTERNAL_FEEDS.books,
  ];
}

function inferFallbackCreatedAtMs(post: CommunityPost, indexHint: number, nowMs: number): number {
  if (typeof post.createdAtMs === 'number' && Number.isFinite(post.createdAtMs) && post.createdAtMs > 1_200_000_000_000) {
    return Math.min(nowMs, post.createdAtMs);
  }
  const s = (post.timestamp || '').trim().toLowerCase();
  if (s === 'just now' || s === 'now') return nowMs - (indexHint + 1) * 30_000;
  const minMatch = /(\d+)\s*min/.exec(s);
  if (minMatch) return nowMs - Number(minMatch[1]) * 60_000;
  const hrMatch = /(\d+)\s*h(?:our|r)?s?\b/.exec(s);
  if (hrMatch) return nowMs - Number(hrMatch[1]) * 3_600_000;
  const dayMatch = /(\d+)\s*d(?:ay)?s?\b/.exec(s);
  if (dayMatch) return nowMs - Number(dayMatch[1]) * 86_400_000;
  return nowMs - (indexHint + 2) * 3_600_000;
}

export function queryFallbackCommunityFeed(params: {
  page: number;
  limit: number;
  category: string;
  communityId: string;
  sort: 'algorithm' | 'friends' | 'new' | 'top';
  q: string;
  userPosts?: CommunityPost[];
}) {
  const nowMs = Date.now();
  const rawUserPosts = params.userPosts || [];
  const recentNonSeedUserPosts = rawUserPosts.filter((p) => !p.id.startsWith('sb-gallery-'));
  const seedGalleryPosts = rawUserPosts.filter((p) => p.id.startsWith('sb-gallery-'));
  const externalFallbackPosts = getFallbackCommunityPosts();

  const interleaved: CommunityPost[] = [];
  const seenIds = new Set<string>();
  const pushUnique = (p: CommunityPost | undefined) => {
    if (!p || seenIds.has(p.id)) return;
    seenIds.add(p.id);
    interleaved.push(p);
  };

  if (recentNonSeedUserPosts.length > 0) {
    pushUnique(recentNonSeedUserPosts[0]);
  }
  const maxMix = Math.max(
    externalFallbackPosts.length,
    recentNonSeedUserPosts.length,
    seedGalleryPosts.length
  );
  for (let i = 0; i < maxMix; i++) {
    pushUnique(externalFallbackPosts[i]);
    if (i > 0) pushUnique(recentNonSeedUserPosts[i]);
    if (i >= 1) pushUnique(seedGalleryPosts[i - 1]);
  }
  for (const s of seedGalleryPosts) pushUnique(s);

  const all = interleaved.map((p, idx) => ({
    ...p,
    createdAtMs: inferFallbackCreatedAtMs(p, idx, nowMs),
    views: p.views ?? (p.isUserPost ? Math.max(1, p.likes * 8) : Math.max(24, (p.likes + p.upvotes) * 6)),
  }));
  const categoryCounts: Record<string, number> = {
    All: all.length,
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
  const q = params.q.trim().toLowerCase();
  const filtered: CommunityPost[] = [];

  for (const post of all) {
    categoryCounts[post.category] = (categoryCounts[post.category] || 0) + 1;
    if (post.savedByMe) categoryCounts.Saved += 1;
    if (post.communityId) {
      communityCounts[post.communityId] = (communityCounts[post.communityId] || 0) + 1;
    }
    if (params.communityId !== 'all' && post.communityId !== params.communityId) continue;
    if (params.category === 'Saved') {
      if (!post.savedByMe) continue;
    } else if (params.category !== 'All' && post.category !== params.category) {
      continue;
    }
    if (params.sort === 'friends' && !post.isUserPost) {
      continue;
    }
    if (q) {
      const hit =
        post.title.toLowerCase().includes(q) ||
        post.body.toLowerCase().includes(q) ||
        post.authorName.toLowerCase().includes(q) ||
        post.city.toLowerCase().includes(q);
      if (!hit) continue;
    }
    filtered.push(post);
  }

  if (params.sort === 'top') {
    filtered.sort((a, b) => b.likes + b.upvotes - (a.likes + a.upvotes));
  } else if (params.sort === 'new') {
    filtered.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  }

  const diversified: CommunityPost[] = [];
  const deferred: CommunityPost[] = [];
  for (const item of filtered) {
    const currAuthor = item.authorName.trim().toLowerCase();
    const recentSame =
      currAuthor &&
      diversified.slice(-2).some((prev) => prev.authorName.trim().toLowerCase() === currAuthor);
    if (recentSame) {
      deferred.push(item);
    } else {
      diversified.push(item);
      const readyIdx = deferred.findIndex((d) => {
        const dAuthor = d.authorName.trim().toLowerCase();
        return !dAuthor || !diversified.slice(-2).some((p) => p.authorName.trim().toLowerCase() === dAuthor);
      });
      if (readyIdx !== -1) {
        diversified.push(deferred.splice(readyIdx, 1)[0]);
      }
    }
  }
  diversified.push(...deferred);

  const start = (params.page - 1) * params.limit;
  const posts = diversified.slice(start, start + params.limit);

  return {
    posts,
    total: diversified.length,
    page: params.page,
    limit: params.limit,
    hasMore: start + posts.length < diversified.length,
    totalAllPosts: all.length,
    categoryCounts,
    communityCounts,
  };
}
