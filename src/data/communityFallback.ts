import { CommunityPost } from '../types';
import { FALLBACK_EXTERNAL_FEEDS } from './externalFallback';

// Zero fake posts or fake chef names — fallback only uses real synced external culinary items + real user posts.
export function getFallbackCommunityPosts(): CommunityPost[] {
  return [
    ...(FALLBACK_EXTERNAL_FEEDS.videos || []),
    ...FALLBACK_EXTERNAL_FEEDS.media,
    ...FALLBACK_EXTERNAL_FEEDS.recipes,
    ...FALLBACK_EXTERNAL_FEEDS.books,
  ];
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
  const realUserPosts = params.userPosts || [];
  const all = [...realUserPosts, ...getFallbackCommunityPosts()].map((p) => ({
    ...p,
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

  const start = (params.page - 1) * params.limit;
  const posts = filtered.slice(start, start + params.limit);

  return {
    posts,
    total: filtered.length,
    page: params.page,
    limit: params.limit,
    hasMore: start + posts.length < filtered.length,
    totalAllPosts: all.length,
    categoryCounts,
    communityCounts,
  };
}
