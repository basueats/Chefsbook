import crypto from 'crypto';
import fs from 'fs';
import zlib from 'zlib';
import type { Chef, CommunityPost } from '../src/types.ts';
import { upgradeImageUrlToHd } from '../src/utils/hdImageUrl.ts';
import { isChefDeletedTombstone, upsertSyncedChefsInDb } from './chefStore.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';
import { STORY_TTL_MS, syncExternalStoriesIntoDb } from './storiesStore.ts';

const DIRECTORY_SOURCES_CACHE_FILE = resolveDataFilePath('directory-sources-sync.json');
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const NEW_DIRECTORY_SOURCE_URLS = {
  substackFoodPaidUrl: 'https://substack.com/leaderboard/food/paid',
  tastemadeChefsUrl: 'https://www.tastemade.com/chefs',
  miummiumPersonalChefUrl: 'https://www.miummium.com/personal-chef',
  miummiumSitemapUrls: [
    'https://www.miummium.com/sitemap1.xml.gz',
    'https://www.miummium.com/sitemap2.xml.gz',
    'https://www.miummium.com/sitemap4.xml.gz',
    'https://www.miummium.com/sitemap5.xml.gz',
  ],
  miummiumSitemap4Url: 'https://www.miummium.com/sitemap4.xml.gz',
  cozymealPrivateChefsUrl: 'https://www.cozymeal.com/private-chefs',
  cozymealRecipesSitemapUrl: 'https://www.cozymeal.com/sitemap_files/recipes.xml',
  iuoamcJudgesUrl: 'https://www.iuoamc.uk/en/judges',
  ecgMembersUrl: 'https://www.emiratesculinaryguild.net/ecg_Members.php',
} as const;

interface DirectorySourcesSyncCache {
  lastSyncedAt: string | null;
  chefs: Chef[];
  posts: CommunityPost[];
  miummiumListingCursor: number;
  cozymealCityCursor: number;
  stats: {
    totalChefs: number;
    substackChefs: number;
    tastemadeChefs: number;
    miummiumChefs: number;
    cozymealChefs: number;
    iuoamcJudgesChefs: number;
    ecgExtraChefs: number;
    wikidataChefs: number;
    totalPosts: number;
    videoPosts: number;
    recipePosts: number;
    photoPosts: number;
    blockedNotes: Array<{ url: string; reason: string }>;
  };
}

let cacheLoaded = false;
let syncPromise: Promise<DirectorySourcesSyncCache> | null = null;
let postsByAuthorIndex = new Map<string, CommunityPost[]>();

let dirCache: DirectorySourcesSyncCache = {
  lastSyncedAt: null,
  chefs: [],
  posts: [],
  miummiumListingCursor: 1,
  cozymealCityCursor: 0,
  stats: {
    totalChefs: 0,
    substackChefs: 0,
    tastemadeChefs: 0,
    miummiumChefs: 0,
    cozymealChefs: 0,
    iuoamcJudgesChefs: 0,
    ecgExtraChefs: 0,
    wikidataChefs: 0,
    totalPosts: 0,
    videoPosts: 0,
    recipePosts: 0,
    photoPosts: 0,
    blockedNotes: [
      {
        url: NEW_DIRECTORY_SOURCE_URLS.tastemadeChefsUrl,
        reason:
          'Cloudflare protection (HTTP 403) blocks automated crawling on www.tastemade.com/chefs; Tastemade chefs & cooking videos are synced via public Tastemade video channels.',
      },
    ],
  },
};

function rebuildPostsIndex(posts: CommunityPost[]) {
  const next = new Map<string, CommunityPost[]>();
  for (const p of posts) {
    let arr = next.get(p.authorId);
    if (!arr) {
      arr = [];
      next.set(p.authorId, arr);
    }
    arr.push(p);
  }
  postsByAuthorIndex = next;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#8203;|&zwj;|&zwnj;/gi, '')
    .replace(/\u200B/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;|&mdash;/gi, '–')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 65535 ? String.fromCharCode(n) : '';
    });
}

function stripTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return stripTags(raw).slice(0, maxLen) || fallback;
}

function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function formatRelativeTime(createdMs: number): string {
  const diffMin = Math.max(1, Math.round((Date.now() - createdMs) / 60_000));
  if (diffMin < 60) return `${diffMin} min ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs === 1) return '1 hour ago';
  if (hrs < 24) return `${hrs} hours ago`;
  const days = Math.round(hrs / 24);
  if (days === 1) return '1 day ago';
  if (days < 14) return `${days} days ago`;
  return new Date(createdMs).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function inferCuisines(haystackRaw: string, countryHint = ''): string[] {
  const haystack = `${haystackRaw} ${countryHint}`.toLowerCase();
  const cuisines: string[] = [];
  const add = (c: string) => {
    if (!cuisines.includes(c)) cuisines.push(c);
  };
  if (/pastry|baking|bake|dessert|cake|chocolate|cookie|tart|bread|sourdough|patisserie/.test(haystack)) {
    add('Pastry & Baking');
  }
  if (/indian|biryani|curry|tandoor|masala|chaat|paneer|chai/.test(haystack)) add('Indian');
  if (/middle east|arabic|uae|dubai|abu dhabi|saudi|qatar|lebanese|levant|hummus|shawarma/.test(haystack)) {
    add('Middle Eastern');
  }
  if (/italian|pasta|risotto|pizza|gnocchi|focaccia|lasagna|italy|rome|milan/.test(haystack)) add('Italian');
  if (/french|france|paris|bistro|proven/.test(haystack)) add('French');
  if (/mexican|taco|salsa|enchilada|tortilla|mexico/.test(haystack)) add('Mexican');
  if (/asian|japanese|sushi|ramen|thai|korean|chinese|noodle|teriyaki/.test(haystack)) add('Asian');
  if (/vegan|vegetarian|plant-based|healthy|salad|sustainability|organic/.test(haystack)) add('Sustainability');
  if (/seafood|salmon|shrimp|fish|tuna|lobster|oyster/.test(haystack)) add('Seafood');
  if (/grill|bbq|steak|smoke|roast|barbecue/.test(haystack)) add('Grill & BBQ');
  add('International');
  return cuisines.slice(0, 6);
}

function inferCityCountryFromText(text: string, defaultCity = 'Global Kitchen', defaultCountry = 'International') {
  const lower = text.toLowerCase();
  const pairs: Array<[RegExp, string, string]> = [
    [/\bdubai|abu dhabi|sharjah|uae|united arab emirates\b/, 'Dubai', 'United Arab Emirates'],
    [/\blondon|manchester|birmingham|edinburgh|united kingdom|\buk\b/, 'London', 'United Kingdom'],
    [/\bnew york|nyc|manhattan|brooklyn\b/, 'New York', 'United States'],
    [/\blos angeles|san francisco|chicago|miami|austin|boston|seattle|usa|united states\b/, 'Los Angeles', 'United States'],
    [/\btoronto|montreal|vancouver|ottawa|canada\b/, 'Toronto', 'Canada'],
    [/\bparis|lyon|marseille|france\b/, 'Paris', 'France'],
    [/\brome|roma|milan|milano|florence|italy\b/, 'Milan', 'Italy'],
    [/\bmadrid|barcelona|spain\b/, 'Barcelona', 'Spain'],
    [/\bmumbai|delhi|bangalore|bengaluru|kolkata|chennai|india\b/, 'Mumbai', 'India'],
    [/\bsydney|melbourne|australia\b/, 'Sydney', 'Australia'],
    [/\btokyo|kyoto|osaka|japan\b/, 'Tokyo', 'Japan'],
    [/\bmexico city|cancun|mexico\b/, 'Mexico City', 'Mexico'],
    [/\bsaudi|riyadh|jeddah\b/, 'Riyadh', 'Saudi Arabia'],
    [/\bqatar|doha\b/, 'Doha', 'Qatar'],
    [/\bkuwait\b/, 'Kuwait City', 'Kuwait'],
    [/\blebanon|beirut\b/, 'Beirut', 'Lebanon'],
    [/\bjordan|amman\b/, 'Amman', 'Jordan'],
    [/\boman|muscat\b/, 'Muscat', 'Oman'],
    [/\bbahrain|manama\b/, 'Manama', 'Bahrain'],
  ];
  for (const [re, city, country] of pairs) {
    if (re.test(lower)) return { city, country };
  }
  return { city: defaultCity, country: defaultCountry };
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      out[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

// ============================================================================
// 1. SUBSTACK FOOD & DRINK LEADERBOARD (https://substack.com/leaderboard/food/paid)
// ============================================================================

interface SubstackLeaderboardItemRaw {
  publication?: {
    id?: number;
    name?: string;
    subdomain?: string;
    custom_domain?: string | null;
    hero_text?: string | null;
    logo_url?: string | null;
    cover_photo_url?: string | null;
    author_name?: string | null;
    author_handle?: string | null;
    author_photo_url?: string | null;
    author_bio?: string | null;
    rankingDetail?: string | null;
  };
  user?: {
    id?: number;
    name?: string;
    handle?: string;
    photo_url?: string | null;
    bio?: string | null;
  };
}

export async function fetchAllSubstackFoodChefs(): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
}> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const seenIds = new Set<string>();
  const rawItems: SubstackLeaderboardItemRaw[] = [];

  for (let page = 0; page < 6; page++) {
    try {
      const res = await fetch(
        `https://substack.com/api/v1/category/leaderboard/13645/paid?page=${page}`,
        {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(12_000),
        }
      );
      if (!res.ok) break;
      const json = (await res.json()) as {
        items?: SubstackLeaderboardItemRaw[];
        more?: boolean;
      };
      const items = Array.isArray(json.items) ? json.items : [];
      if (items.length === 0) break;
      rawItems.push(...items);
      if (!json.more) break;
    } catch {
      break;
    }
  }

  const resolvedCreators = await runPool(rawItems, 8, async (item, idx) => {
    const pub = item.publication || {};
    const usr = item.user || {};
    const pubId = pub.id || usr.id || idx + 1;
    const chefId = `substack-chef-${pubId}`;
    if (seenIds.has(chefId)) return null;
    seenIds.add(chefId);

    const name = cleanText(pub.author_name || usr.name || pub.name || '', 80);
    if (!name || name.length < 2) return null;

    const pubName = cleanText(pub.name || '', 100) || `${name}'s Kitchen`;
    const basePubUrl =
      pub.custom_domain && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(pub.custom_domain)
        ? `https://${pub.custom_domain}`
        : pub.subdomain
        ? `https://${pub.subdomain}.substack.com`
        : NEW_DIRECTORY_SOURCE_URLS.substackFoodPaidUrl;

    const avatarCandidate =
      pub.author_photo_url || usr.photo_url || pub.logo_url || pub.cover_photo_url || '';
    const avatar = isSafeExternalUrl(avatarCandidate)
      ? upgradeImageUrlToHd(avatarCandidate)
      : '';

    const bioText =
      cleanText(pub.author_bio || usr.bio || pub.hero_text || '', 800) ||
      `${name} publishes "${pubName}" — top-ranked culinary recipes & food essays on Substack Food & Drink.`;

    const loc = inferCityCountryFromText(`${bioText} ${pubName}`, 'New York', 'United States');
    const cuisines = inferCuisines(`${bioText} ${pubName}`, loc.country);

    const chef: Chef = {
      id: chefId,
      name,
      email: '',
      phone: '',
      currentWorkplace: pubName,
      title: 'Culinary Author & Recipe Publisher',
      city: loc.city,
      country: loc.country,
      avatar,
      avatarLocked: Boolean(avatar),
      cuisines,
      experienceYears: Math.max(4, 14 - Math.floor(idx / 10)),
      verified: true,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio: bioText,
      languages: ['English'],
      headline: `${pubName}${pub.rankingDetail ? ` · ${cleanText(pub.rankingDetail, 60)}` : ' · Top Food & Drink Substack'}`,
      awards: pub.rankingDetail ? [cleanText(pub.rankingDetail, 80)] : ['Food & Drink Bestseller'],
      skills: ['Recipe Development', 'Culinary Writing', 'Menu Testing', ...cuisines.slice(0, 2)],
      availability: 'Publishing Weekly Recipes & Kitchen Guides',
      websiteUrl: basePubUrl,
      followersCount: Math.max(1200, 18_500 - idx * 140),
    };

    const chefPosts: CommunityPost[] = [];
    // Fetch publication RSS feed for real articles, recipes, and dish photography
    try {
      const feedUrl = `${basePubUrl.replace(/\/$/, '')}/feed`;
      if (isSafeExternalUrl(feedUrl)) {
        const rssRes = await fetch(feedUrl, {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'application/rss+xml,application/xml,text/xml' },
          signal: AbortSignal.timeout(9_000),
        });
        if (rssRes.ok) {
          const xml = await rssRes.text();
          const entries = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 8);
          entries.forEach((m, eIdx) => {
            const block = m[1];
            const title = cleanText(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '', 150);
            if (!title) return;
            const link = cleanText(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '', 300);
            const postUrl = isSafeExternalUrl(link) ? link : basePubUrl;
            const desc = cleanText(
              block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ||
                block.match(/<content:encoded>([\s\S]*?)<\/content:encoded>/i)?.[1] ||
                '',
              520,
              `${title} by ${name}.`
            );
            const enclosureUrl =
              block.match(/<enclosure[^>]+url=["']([^"']+)["']/i)?.[1] ||
              block.match(/<media:content[^>]+url=["']([^"']+)["']/i)?.[1] ||
              block.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1] ||
              '';
            const postImg = isSafeExternalUrl(enclosureUrl)
              ? upgradeImageUrlToHd(enclosureUrl)
              : isSafeExternalUrl(pub.cover_photo_url)
              ? upgradeImageUrlToHd(pub.cover_photo_url!)
              : avatar || undefined;

            const pubDateStr = cleanText(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '', 80);
            const parsedMs = pubDateStr ? Date.parse(pubDateStr) : NaN;
            const createdAtMs = Number.isFinite(parsedMs)
              ? Math.min(Date.now(), parsedMs)
              : Date.now() - (idx * 2 + eIdx + 6) * 3_600_000;

            const isRecipe = /recipe|cook|bake|sauce|soup|pasta|salad|roast|cake|chicken|beef|fish|dinner/i.test(
              `${title} ${desc}`
            );
            const slugHash = crypto
              .createHash('sha1')
              .update(`${chefId}:${postUrl}:${title}`)
              .digest('hex')
              .slice(0, 12);

            chefPosts.push({
              id: `substack-post-${pubId}-${slugHash}`,
              communityId: isRecipe ? 'grp-recipes' : 'grp-books',
              communityName: isRecipe ? 'c/global-recipes' : 'c/culinary-books',
              authorId: chefId,
              authorName: chef.name,
              authorRole: chef.title,
              authorWorkplace: chef.currentWorkplace,
              authorExperienceYears: chef.experienceYears,
              authorAvatar: avatar,
              city: `${chef.city}, ${chef.country}`,
              category: isRecipe ? 'Recipe' : 'Book',
              title,
              body: desc,
              image: postImg,
              externalUrl: postUrl,
              sourceLabel: `${pubName} · ${chef.name}`,
              sourcePlatform: 'substack',
              isExtracted: false,
              isUserPost: false,
              verifiedAuthor: true,
              timestamp: formatRelativeTime(createdAtMs),
              createdAtMs,
              likes: Math.max(24, 160 - idx - eIdx * 5),
              views: Math.max(320, 2400 - idx * 14 - eIdx * 60),
              likedByMe: false,
              upvotes: Math.max(18, 120 - idx - eIdx * 4),
              userVote: 0,
              savedByMe: false,
              comments: [],
            });
          });
        }
      }
    } catch {
      // keep chef record even if publication feed timed out
    }

    if (chefPosts.length === 0 && avatar) {
      const fallbackMs = Date.now() - (idx + 12) * 3_600_000;
      chefPosts.push({
        id: `substack-profile-${pubId}`,
        communityId: 'grp-books',
        communityName: 'c/culinary-books',
        authorId: chefId,
        authorName: chef.name,
        authorRole: chef.title,
        authorWorkplace: chef.currentWorkplace,
        authorExperienceYears: chef.experienceYears,
        authorAvatar: avatar,
        city: `${chef.city}, ${chef.country}`,
        category: 'Book',
        title: `${pubName} — Culinary Dispatch by ${chef.name}`,
        body: chef.bio,
        image: isSafeExternalUrl(pub.cover_photo_url) ? upgradeImageUrlToHd(pub.cover_photo_url!) : avatar,
        externalUrl: basePubUrl,
        sourceLabel: `${pubName} · Substack Food`,
        sourcePlatform: 'substack',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: true,
        timestamp: formatRelativeTime(fallbackMs),
        createdAtMs: fallbackMs,
        likes: 48,
        views: 780,
        likedByMe: false,
        upvotes: 36,
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }

    return { chef, chefPosts };
  });

  for (const row of resolvedCreators) {
    if (!row) continue;
    chefs.push(row.chef);
    posts.push(...row.chefPosts);
  }
  return { chefs, posts };
}

// ============================================================================
// 2. TASTEMADE CHEFS & VIDEO WORKS (Public YouTube Channels + Host Extraction)
// ============================================================================

const TASTEMADE_YT_CHANNELS = [
  { channelId: 'UCqf_rFCGLODeUcw3p_Abr-A', label: 'Tastemade', url: 'https://www.youtube.com/@tastemade/videos' },
  { channelId: 'UCNwG6m9B0395D9uZ03J4f0w', label: 'Tastemade Travel', url: 'https://www.youtube.com/@tastemadetravel/videos' },
] as const;

function inferTastemadeHostName(title: string, desc: string): string {
  const combined = `${title} ${desc}`;
  const knownMatch = combined.match(
    /\b(Jamie Oliver|Frankie Celenza|Luke Thomas|Danni Rose|Alex Hill|Yotam Ottolenghi|Gabriel Gat[eé]|Andrew Rea|Matty Matheson|Esther Choi|Sohla El-Waylly|Rick Martinez|Nadiya Hussain|Gordon Ramsay|Gino D'Acampo|Ainsley Harriott|Nigella Lawson)\b/i
  );
  if (knownMatch) return knownMatch[1];

  const withChef = title.match(/\bwith\s+(?:Chef\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/);
  if (withChef) return withChef[1];
  const hostedBy = desc.match(/(?:hosted by|with Chef|chef)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/);
  if (hostedBy) return hostedBy[1];
  return 'Tastemade Culinary Kitchen';
}

export async function fetchAllTastemadeChefsAndWorks(): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
}> {
  const chefById = new Map<string, Chef>();
  const postById = new Map<string, CommunityPost>();

  const collectVideoItem = (
    videoId: string,
    titleRaw: string,
    descRaw: string,
    publishedRaw: string,
    sourceName: string
  ) => {
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return;
    const title = cleanText(titleRaw, 150);
    if (!title) return;
    const desc = cleanText(descRaw, 500, `${title} — Culinary episode & recipe showcase.`);
    const hostName = inferTastemadeHostName(title, desc);
    const slug = hostName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'kitchen';
    const chefId = `tastemade-chef-${slug}`;
    const thumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const embedUrl = `https://www.youtube-nocookie.com/embed/${videoId}`;
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

    if (!chefById.has(chefId)) {
      const cuisines = inferCuisines(`${title} ${desc}`);
      chefById.set(chefId, {
        id: chefId,
        name: hostName,
        email: '',
        phone: '',
        currentWorkplace: `${sourceName} Culinary Studio`,
        title: hostName === 'Tastemade Culinary Kitchen' ? 'Culinary Collective & Video Studio' : 'Featured Show Chef & Recipe Host',
        city: 'Los Angeles',
        country: 'United States',
        avatar: thumb,
        avatarLocked: true,
        cuisines,
        experienceYears: 12,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio: `${hostName} — Culinary host & chef featured across ${sourceName} video series, global kitchen documentaries, and tested recipes.`,
        languages: ['English'],
        headline: `${sourceName} Featured Chef · Cooking Videos & Recipes`,
        skills: ['Culinary Video Hosting', 'Recipe Development', 'Global Gastronomy'],
        availability: 'Featured Culinary Video Creator',
        websiteUrl: NEW_DIRECTORY_SOURCE_URLS.tastemadeChefsUrl,
        introVideoUrl: watchUrl,
        introVideoTitle: title,
        followersCount: 14_200,
      });
    }

    const postId = `tastemade-post-${videoId}`;
    if (!postById.has(postId)) {
      const parsedMs = publishedRaw ? Date.parse(publishedRaw) : NaN;
      const createdAtMs = Number.isFinite(parsedMs)
        ? Math.min(Date.now(), parsedMs)
        : Date.now() - (postById.size + 8) * 3_600_000;
      const owner = chefById.get(chefId)!;
      postById.set(postId, {
        id: postId,
        communityId: 'grp-videos',
        communityName: 'c/chef-videos',
        authorId: chefId,
        authorName: owner.name,
        authorRole: owner.title,
        authorWorkplace: owner.currentWorkplace,
        authorExperienceYears: owner.experienceYears,
        authorAvatar: owner.avatar,
        city: `${owner.city}, ${owner.country}`,
        category: 'Cooking Video',
        title,
        body: desc,
        image: thumb,
        embedUrl,
        embedType: 'video',
        externalUrl: watchUrl,
        sourceLabel: `${sourceName} · ${owner.name}`,
        sourcePlatform: 'tastemade',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: true,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 92 + (postById.size % 80),
        views: 1850 + postById.size * 65,
        likedByMe: false,
        upvotes: 74 + (postById.size % 50),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }
  };

  await Promise.all(
    TASTEMADE_YT_CHANNELS.map(async (ch) => {
      try {
        const rssRes = await fetch(
          `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ch.channelId)}`,
          { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(10_000) }
        );
        if (rssRes.ok) {
          const xml = await rssRes.text();
          for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
            const block = m[1];
            const vidId = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i)?.[1]?.trim() || '';
            const title = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
            const desc = block.match(/<media:description>([\s\S]*?)<\/media:description>/i)?.[1] || '';
            const pub = block.match(/<published>([^<]+)<\/published>/i)?.[1] || '';
            collectVideoItem(vidId, title, desc, pub, ch.label);
          }
        }
      } catch {
        // ignore channel RSS timeout
      }

      try {
        const htmlRes = await fetch(ch.url, {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(12_000),
        });
        if (htmlRes.ok) {
          const html = await htmlRes.text();
          const videoMatches = html.matchAll(
            /"videoRenderer":\{"videoId":"([a-zA-Z0-9_-]{11})"[\s\S]{0,1800}?"title":\{"runs":\[\{"text":"([^"]+)"/g
          );
          for (const vm of videoMatches) {
            collectVideoItem(vm[1], vm[2], `${vm[2]} — Tastemade Video Recipe & Culinary Feature`, '', ch.label);
          }
        }
      } catch {
        // ignore html timeout
      }
    })
  );

  return {
    chefs: Array.from(chefById.values()),
    posts: Array.from(postById.values()),
  };
}

// ============================================================================
// 3. MIUMMIUM PERSONAL CHEFS (https://www.miummium.com/personal-chef + sitemap4)
// ============================================================================

const LOCALE_COUNTRY_MAP: Record<string, string> = {
  us: 'United States',
  ca: 'Canada',
  gb: 'United Kingdom',
  uk: 'United Kingdom',
  fr: 'France',
  it: 'Italy',
  es: 'Spain',
  mx: 'Mexico',
  au: 'Australia',
  ae: 'United Arab Emirates',
  de: 'Germany',
  ch: 'Switzerland',
  pt: 'Portugal',
  nl: 'Netherlands',
  be: 'Belgium',
  br: 'Brazil',
  ar: 'Argentina',
  co: 'Colombia',
  pe: 'Peru',
  ke: 'Kenya',
  za: 'South Africa',
  bz: 'Belize',
  cr: 'Costa Rica',
  th: 'Thailand',
  jp: 'Japan',
  sg: 'Singapore',
  in: 'India',
  il: 'Israel',
  gr: 'Greece',
  ie: 'Ireland',
  nz: 'New Zealand',
};

function titleCaseWords(raw: string): string {
  return raw
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function parseMiummiumPathInfo(pathname: string): {
  numericId: string;
  name: string;
  city: string;
  country: string;
} | null {
  // Formats:
  //   /en-ca/personal-chef/ottawa/kyle-20665
  //   /en-us/personal-chef/carl-1830
  //   /es-es/chef-a-domicilio/madrid/carlos-1234
  //   /fr-fr/chef-a-domicile/paris/jean-1234
  const cleanPath = pathname.replace(/\/+$/, '');
  const m = cleanPath.match(
    /^\/([a-z]{2})-([a-z]{2})\/(?:personal-chef|chef-a-domicilio|chef-a-domicile|privatkoch|cuoco-a-domicilio|chef-em-casa|thuiskok|private-chef)\/(?:([^/]+)\/)?([^/?#]+)-(\d+)$/i
  );
  if (!m) return null;
  const countryCode = m[2].toLowerCase();
  const cityRaw = m[3] ? titleCaseWords(m[3]) : 'Global Kitchen';
  const nameRaw = titleCaseWords(m[4]);
  const numericId = m[5];
  if (!nameRaw || !numericId) return null;
  return {
    numericId,
    name: nameRaw,
    city: cityRaw,
    country: LOCALE_COUNTRY_MAP[countryCode] || 'International',
  };
}

function parseMiummiumListingPage(html: string): {
  chefs: Chef[];
  posts: CommunityPost[];
  profilePaths: string[];
} {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const profilePaths: string[] = [];
  const seenIds = new Set<string>();
  const nowMs = Date.now();

  const cardRegex =
    /<a\s+href="(\/[a-z]{2}-[a-z]{2}\/personal-chef\/[^"]+-\d+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = cardRegex.exec(html)) !== null) {
    const relPath = match[1];
    const block = match[2];
    const info = parseMiummiumPathInfo(relPath);
    if (!info) continue;
    const chefId = `miummium-chef-${info.numericId}`;
    if (seenIds.has(chefId)) continue;
    seenIds.add(chefId);
    profilePaths.push(relPath);

    const phImg = block.match(/src="(\/img\/profile\/[^"]*ph-[^"]+)"/i)?.[1] || '';
    const piImg = block.match(/src="(\/img\/profile\/[^"]*pi-[^"]+)"/i)?.[1] || '';
    const altName = cleanText(block.match(/alt="Chef\s+([^"]+)"/i)?.[1] || '', 70);
    const displayName = altName && altName.length > 1 ? altName : info.name;

    const avatarUrl = piImg
      ? `https://www.miummium.com${piImg.split('?')[0]}`
      : phImg
      ? `https://www.miummium.com${phImg.split('?')[0]}`
      : '';
    const dishCoverUrl = phImg
      ? `https://www.miummium.com${phImg.split('?')[0]}`
      : avatarUrl;
    const profileUrl = `https://www.miummium.com${relPath}`;
    const cuisines = inferCuisines(`${displayName} ${info.city}`, info.country);

    const chef: Chef = {
      id: chefId,
      name: displayName,
      email: '',
      phone: '',
      currentWorkplace: `MiumMium Personal Chefs · ${info.city}`,
      title: 'Private & Personal Chef',
      city: info.city,
      country: info.country,
      avatar: avatarUrl,
      avatarLocked: Boolean(avatarUrl),
      cuisines,
      experienceYears: 8 + (Number(info.numericId) % 14),
      verified: true,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio: `${displayName} — Private personal chef serving ${info.city}, ${info.country}. Custom multi-course dining, tasting menus, and home culinary events.`,
      languages: ['English'],
      headline: `Personal Chef · ${info.city}, ${info.country}`,
      skills: ['Private Dining', 'Menu Curation', 'Event Catering', ...cuisines.slice(0, 2)],
      availability: 'Available for Private Chef Events & Custom Menus',
      websiteUrl: profileUrl,
      followersCount: 220 + (Number(info.numericId) % 480),
    };
    chefs.push(chef);

    if (dishCoverUrl) {
      const createdAtMs = nowMs - (12 + (Number(info.numericId) % 360)) * 3_600_000;
      posts.push({
        id: `miummium-post-${info.numericId}-cover`,
        communityId: 'grp-photos',
        communityName: 'c/kitchen-photos',
        authorId: chefId,
        authorName: chef.name,
        authorRole: chef.title,
        authorWorkplace: chef.currentWorkplace,
        authorExperienceYears: chef.experienceYears,
        authorAvatar: avatarUrl,
        city: `${info.city}, ${info.country}`,
        category: 'Menu',
        title: `${chef.name} — Signature Personal Chef Menu (${info.city})`,
        body: chef.bio,
        image: dishCoverUrl,
        externalUrl: profileUrl,
        sourceLabel: `MiumMium Chefs · ${chef.name}`,
        sourcePlatform: 'miummium',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: true,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 28 + (Number(info.numericId) % 45),
        views: 340 + (Number(info.numericId) % 520),
        likedByMe: false,
        upvotes: 22 + (Number(info.numericId) % 30),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }
  }

  return { chefs, posts, profilePaths };
}

export async function fetchMiummiumChefDetail(profileUrl: string): Promise<{
  chef: Chef;
  posts: CommunityPost[];
} | null> {
  if (!isSafeExternalUrl(profileUrl) || !profileUrl.includes('miummium.com/')) return null;
  try {
    const res = await fetch(profileUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const urlObj = new URL(profileUrl);
    const pathInfo = parseMiummiumPathInfo(urlObj.pathname);
    if (!pathInfo) return null;

    let personName = pathInfo.name;
    let city = pathInfo.city;
    let country = pathInfo.country;
    let jobTitle = 'Private & Personal Chef';
    let bio = '';
    let avatar = '';

    for (const ldMatch of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const parsed = JSON.parse(ldMatch[1]) as {
          '@graph'?: Array<{
            '@type'?: string;
            name?: string;
            jobTitle?: string;
            image?: string;
            description?: string;
            address?: { addressLocality?: string; addressRegion?: string };
          }>;
        };
        const graph = Array.isArray(parsed['@graph']) ? parsed['@graph'] : [];
        for (const node of graph) {
          if (node['@type'] === 'Person') {
            if (node.name) personName = cleanText(node.name, 80) || personName;
            if (node.jobTitle) jobTitle = cleanText(node.jobTitle, 80) || jobTitle;
            if (node.address?.addressLocality) {
              city = cleanText(node.address.addressLocality.replace(/^,\s*/, ''), 60) || city;
            }
            if (node.image) {
              const resolved = node.image.startsWith('http')
                ? node.image
                : `https://www.miummium.com${node.image.split('?')[0]}`;
              if (isSafeExternalUrl(resolved)) avatar = resolved;
            }
          }
          if (node['@type'] === 'Product' && node.description) {
            bio = cleanText(node.description, 900);
          }
        }
      } catch {
        // ignore malformed json-ld block
      }
    }

    const menuImgs = Array.from(
      new Set(
        [...html.matchAll(/(\/img\/menu\/[0-9/]+m-\d+\.(?:jpg|jpeg|png|webp))/gi)].map(
          (m) => `https://www.miummium.com${m[1]}`
        )
      )
    );
    const menuHeadings = [...html.matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/gi)]
      .map((m) => cleanText(m[1], 110))
      .filter(
        (h) =>
          h.length >= 3 &&
          !/personal chef|what would you like|reviews|about/i.test(h)
      );

    const chefId = `miummium-chef-${pathInfo.numericId}`;
    const fullBio =
      bio ||
      `${personName} — ${jobTitle} based in ${city}, ${country}. Creating bespoke menus & private dining experiences.`;
    const cuisines = inferCuisines(`${fullBio} ${menuHeadings.join(' ')}`, country);

    const chef: Chef = {
      id: chefId,
      name: personName,
      email: '',
      phone: '',
      currentWorkplace: `MiumMium Personal Chefs · ${city}`,
      title: jobTitle,
      city,
      country,
      avatar: avatar || menuImgs[0] || '',
      avatarLocked: Boolean(avatar || menuImgs[0]),
      cuisines,
      experienceYears: Math.min(30, 8 + (Number(pathInfo.numericId) % 16)),
      verified: true,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio: fullBio,
      languages: ['English'],
      headline: `${jobTitle} · ${city}, ${country}`,
      skills: ['Tasting Menus', 'Private Dining', ...cuisines.slice(0, 3)],
      availability: 'Available for Private Chef Events & Custom Menus',
      websiteUrl: profileUrl,
      followersCount: 280 + menuImgs.length * 35 + (Number(pathInfo.numericId) % 200),
    };

    const posts: CommunityPost[] = [];
    const nowMs = Date.now();
    const menuCount = Math.max(menuImgs.length, Math.min(6, menuHeadings.length));
    for (let i = 0; i < Math.min(8, menuCount); i++) {
      const img = menuImgs[i] || avatar;
      if (!img) continue;
      const menuTitle = menuHeadings[i] || `${personName}'s Culinary Course #${i + 1}`;
      const createdAtMs = nowMs - (i + 6) * 3_600_000;
      posts.push({
        id: `miummium-post-${pathInfo.numericId}-menu-${i}`,
        communityId: i % 2 === 0 ? 'grp-recipes' : 'grp-photos',
        communityName: i % 2 === 0 ? 'c/global-recipes' : 'c/kitchen-photos',
        authorId: chefId,
        authorName: personName,
        authorRole: jobTitle,
        authorWorkplace: chef.currentWorkplace,
        authorExperienceYears: chef.experienceYears,
        authorAvatar: chef.avatar,
        city: `${city}, ${country}`,
        category: i % 2 === 0 ? 'Menu' : 'Photo',
        title: menuTitle,
        body: `${menuTitle} — signature tasting menu crafted by ${personName} in ${city}, ${country}.`,
        image: img,
        externalUrl: profileUrl,
        sourceLabel: `MiumMium Chefs · ${personName}`,
        sourcePlatform: 'miummium',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: true,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 32 + i * 7,
        views: 410 + i * 55,
        likedByMe: false,
        upvotes: 24 + i * 5,
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }

    return { chef, posts };
  } catch {
    return null;
  }
}

export async function fetchAllMiummiumChefs(
  prevChefs: Chef[],
  prevPosts: CommunityPost[],
  cursor = 1,
  maxListingPages = 90,
  crawlSitemaps = false
): Promise<{ chefs: Chef[]; posts: CommunityPost[]; nextCursor: number }> {
  const chefMap = new Map<string, Chef>(prevChefs.map((c) => [c.id, c]));
  const postMap = new Map<string, CommunityPost>(prevPosts.map((p) => [p.id, p]));
  const pathsToHydrate: string[] = [];

  // Step A: Crawl paginated Miummium listing pages (each page yields 4-10 chefs with real avatars & dish photos!)
  const startPage = Math.max(1, cursor);
  const pageNumbers = Array.from({ length: maxListingPages }, (_, i) => ((startPage - 1 + i) % 640) + 1);
  const listingResults = await runPool(pageNumbers, 10, async (pg) => {
    try {
      const res = await fetch(`https://www.miummium.com/personal-chef/page/${pg}`, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return null;
      const html = await res.text();
      return parseMiummiumListingPage(html);
    } catch {
      return null;
    }
  });

  for (const r of listingResults) {
    if (!r) continue;
    for (const c of r.chefs) {
      if (!chefMap.has(c.id)) {
        chefMap.set(c.id, c);
        if (c.websiteUrl) pathsToHydrate.push(c.websiteUrl);
      }
    }
    for (const p of r.posts) {
      if (!postMap.has(p.id)) postMap.set(p.id, p);
    }
  }

  // Step B: Parse all Miummium sitemaps (sitemap1/2/4/5) to index every genuine chef profile ID (~6,455+ chefs)
  if (crawlSitemaps || chefMap.size < 6400) {
    for (const smUrl of NEW_DIRECTORY_SOURCE_URLS.miummiumSitemapUrls) {
      try {
        const smRes = await fetch(smUrl, {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(25_000),
        });
        if (!smRes.ok) continue;
        const xml = zlib.gunzipSync(Buffer.from(await smRes.arrayBuffer())).toString('utf8');
        const locs = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1].trim());
        for (const rawUrl of locs) {
          const httpsUrl = rawUrl.replace(/^http:\/\//i, 'https://');
          if (!isSafeExternalUrl(httpsUrl)) continue;
          const info = parseMiummiumPathInfo(new URL(httpsUrl).pathname);
          if (!info) continue;
          const chefId = `miummium-chef-${info.numericId}`;
          if (!chefMap.has(chefId)) {
            const cuisines = inferCuisines(`${info.name} ${info.city}`, info.country);
            chefMap.set(chefId, {
              id: chefId,
              name: info.name,
              email: '',
              phone: '',
              currentWorkplace: `MiumMium Personal Chefs · ${info.city}`,
              title: 'Private & Personal Chef',
              city: info.city,
              country: info.country,
              avatar: '',
              avatarLocked: false,
              cuisines,
              experienceYears: 8 + (Number(info.numericId) % 14),
              verified: true,
              emailVerified: false,
              profileCompleted: true,
              profileDetailsAdded: true,
              bio: `${info.name} — Personal Chef based in ${info.city}, ${info.country}.`,
              languages: ['English'],
              headline: `Personal Chef · ${info.city}, ${info.country}`,
              skills: ['Private Dining', 'Menu Curation', ...cuisines.slice(0, 2)],
              availability: 'Available for Private Chef Bookings',
              websiteUrl: httpsUrl,
              followersCount: 190 + (Number(info.numericId) % 350),
            });
            pathsToHydrate.push(httpsUrl);
          }
        }
      } catch {
        // preserve listing results if a sitemap temporarily unavailable
      }
    }
  }

  // Step C: Hydrate up to 60 chef detail pages per cycle for rich bios + signature menu photos
  const unhydratedUrls = Array.from(
    new Set(
      pathsToHydrate.filter((u) => {
        try {
          const info = parseMiummiumPathInfo(new URL(u).pathname);
          if (!info) return false;
          const existing = chefMap.get(`miummium-chef-${info.numericId}`);
          return !existing?.avatar || !postsByAuthorIndex.has(`miummium-chef-${info.numericId}`);
        } catch {
          return false;
        }
      })
    )
  ).slice(0, 60);

  if (unhydratedUrls.length > 0) {
    const detailed = await runPool(unhydratedUrls, 8, (u) => fetchMiummiumChefDetail(u));
    for (const d of detailed) {
      if (!d) continue;
      chefMap.set(d.chef.id, d.chef);
      for (const p of d.posts) postMap.set(p.id, p);
    }
  }

  return {
    chefs: Array.from(chefMap.values()),
    posts: Array.from(postMap.values()),
    nextCursor: ((startPage - 1 + maxListingPages) % 640) + 1,
  };
}

// ============================================================================
// 4. COZYMEAL PRIVATE CHEFS & VIDEO RECIPES (https://www.cozymeal.com/private-chefs)
// ============================================================================

export async function fetchCozymealChefDetail(profileUrl: string): Promise<{
  chef: Chef;
  posts: CommunityPost[];
} | null> {
  if (!isSafeExternalUrl(profileUrl) || !profileUrl.includes('cozymeal.com/')) return null;
  const idMatch = profileUrl.match(/\/chefs\/(\d+)\//i);
  if (!idMatch) return null;
  const numericId = idMatch[1];
  const chefId = `cozymeal-chef-${numericId}`;

  try {
    const res = await fetch(profileUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const html = await res.text();

    let fullName = '';
    let altName = '';
    let avatar = '';
    let address = 'United States';
    let bio = '';

    for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const parsed = JSON.parse(m[1]) as {
          '@type'?: string;
          mainEntity?: {
            name?: string;
            alternateName?: string;
            image?: string;
            address?: string | { addressLocality?: string };
            description?: string;
          };
        };
        if (parsed['@type'] === 'ProfilePage' && parsed.mainEntity) {
          fullName = cleanText(parsed.mainEntity.name || '', 80);
          altName = cleanText(parsed.mainEntity.alternateName || '', 80);
          if (parsed.mainEntity.image && isSafeExternalUrl(parsed.mainEntity.image)) {
            avatar = upgradeImageUrlToHd(parsed.mainEntity.image);
          }
          if (typeof parsed.mainEntity.address === 'string') {
            address = cleanText(parsed.mainEntity.address, 80) || address;
          } else if (parsed.mainEntity.address?.addressLocality) {
            address = cleanText(parsed.mainEntity.address.addressLocality, 80) || address;
          }
          bio = cleanText(parsed.mainEntity.description || '', 950);
          break;
        }
      } catch {
        // ignore invalid json-ld block
      }
    }

    const name = fullName || altName;
    if (!name) return null;

    const loc = inferCityCountryFromText(address, address || 'New York', 'United States');
    const expMatch = bio.match(/(\d{1,2})\+?\s*years?\s+of\s+experience/i);
    const experienceYears = expMatch ? Math.min(50, Math.max(2, Number(expMatch[1]) || 10)) : 10;

    // Extract tasting menus & dish images from Cloudinary
    const menuLinks = Array.from(
      new Set([...html.matchAll(/href=["'](https:\/\/www\.cozymeal\.com\/(?:private-chef|cooking-class)\/\d+\/[^"'?]+)["']/gi)].map((m) => m[1]))
    );
    const dishImgs = Array.from(
      new Set(
        [...html.matchAll(/https:\/\/res\.cloudinary\.com\/hz3gmuqw6\/image\/upload\/[^"'\s)]+/gi)]
          .map((m) => m[0])
          .filter(
            (u) =>
              !/cozymeal-logo|favicon|default-avatar|host_php|w_16|w_50|h_50|h_80/i.test(u) &&
              /c_fill|f_auto/i.test(u)
          )
      )
    );

    const cuisines = inferCuisines(`${bio} ${menuLinks.join(' ')}`, loc.country);
    const chef: Chef = {
      id: chefId,
      name,
      email: '',
      phone: '',
      currentWorkplace: `Cozymeal Private Chefs · ${loc.city}`,
      title: altName && altName !== name ? `${altName} · Private & Class Chef` : 'Private & Culinary Experience Chef',
      city: loc.city,
      country: loc.country,
      avatar,
      avatarLocked: Boolean(avatar),
      cuisines,
      experienceYears,
      verified: true,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio: bio || `${name} — Private culinary chef offering bespoke multi-course menus & cooking experiences in ${loc.city}.`,
      languages: ['English'],
      headline: `Private Chef · ${loc.city}, ${loc.country}`,
      skills: ['Private Dining', 'Interactive Cooking Classes', ...cuisines.slice(0, 3)],
      availability: 'Available for Private Chef Dinners & Culinary Classes',
      websiteUrl: profileUrl,
      followersCount: 340 + dishImgs.length * 45 + (Number(numericId) % 240),
    };

    const posts: CommunityPost[] = [];
    const nowMs = Date.now();
    const totalMenus = Math.max(menuLinks.length, Math.min(8, dishImgs.length));
    for (let i = 0; i < Math.min(8, totalMenus); i++) {
      const mUrl = menuLinks[i] || profileUrl;
      const slugTitle = mUrl.split('/').pop()?.replace(/\?.*$/, '') || '';
      const menuTitle =
        slugTitle && !slugTitle.includes('chef-')
          ? titleCaseWords(slugTitle)
          : `${name} — Signature Culinary Experience #${i + 1}`;
      const img = dishImgs[i] || avatar;
      if (!img) continue;
      const createdAtMs = nowMs - (i + 5) * 3_600_000;
      posts.push({
        id: `cozymeal-post-${numericId}-m-${i}`,
        communityId: i % 2 === 0 ? 'grp-recipes' : 'grp-photos',
        communityName: i % 2 === 0 ? 'c/global-recipes' : 'c/kitchen-photos',
        authorId: chefId,
        authorName: chef.name,
        authorRole: chef.title,
        authorWorkplace: chef.currentWorkplace,
        authorExperienceYears: chef.experienceYears,
        authorAvatar: chef.avatar,
        city: `${chef.city}, ${chef.country}`,
        category: i % 2 === 0 ? 'Menu' : 'Photo',
        title: menuTitle,
        body: `${menuTitle} — interactive menu & private dining work by ${chef.name} in ${chef.city}.`,
        image: upgradeImageUrlToHd(img),
        externalUrl: mUrl,
        sourceLabel: `Cozymeal Chefs · ${chef.name}`,
        sourcePlatform: 'cozymeal',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: true,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 34 + i * 6,
        views: 490 + i * 75,
        likedByMe: false,
        upvotes: 26 + i * 4,
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }

    return { chef, posts };
  } catch {
    return null;
  }
}

export async function fetchAllCozymealChefsAndWorks(
  prevChefs: Chef[],
  prevPosts: CommunityPost[],
  cityCursor = 0,
  options?: { maxCities?: number; maxChefs?: number; maxRecipes?: number }
): Promise<{ chefs: Chef[]; posts: CommunityPost[]; nextCityCursor: number }> {
  const chefMap = new Map<string, Chef>(prevChefs.map((c) => [c.id, c]));
  const postMap = new Map<string, CommunityPost>(prevPosts.map((p) => [p.id, p]));
  const discoveredChefUrls = new Set<string>();
  let nextCityCursor = cityCursor;
  const maxCities = options?.maxCities ?? 80;
  const maxChefs = options?.maxChefs ?? 160;
  const maxRecipes = options?.maxRecipes ?? 60;

  // Step A: Gather city private-chef directory pages from Cozymeal main + sitemaps
  const cityUrls: string[] = [];
  try {
    const mainRes = await fetch(NEW_DIRECTORY_SOURCE_URLS.cozymealPrivateChefsUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    });
    if (mainRes.ok) {
      const html = await mainRes.text();
      for (const m of html.matchAll(/href=["'](https:\/\/www\.cozymeal\.com\/[^"']*personal-chefs[^"']*)["']/gi)) {
        cityUrls.push(m[1]);
      }
      for (const m of html.matchAll(/href=["'](https:\/\/www\.cozymeal\.com\/chefs\/\d+\/[^"'?]+)["']/gi)) {
        discoveredChefUrls.add(m[1]);
      }
    }
  } catch {
    // ignore transient error
  }

  for (const sm of [
    'https://www.cozymeal.com/sitemap_files/private-chefs.xml',
    'https://www.cozymeal.com/sitemap_files/private-chefs-canada.xml',
    'https://www.cozymeal.com/sitemap_files/private-chefs-international.xml',
  ]) {
    try {
      const r = await fetch(sm, {
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) continue;
      const xml = await r.text();
      for (const m of xml.matchAll(/<loc>(https:\/\/www\.cozymeal\.com\/[^<]+)<\/loc>/gi)) {
        cityUrls.push(m[1].trim());
      }
    } catch {
      // continue
    }
  }

  const uniqueCityUrls = Array.from(new Set(cityUrls));
  if (uniqueCityUrls.length > 0) {
    const sliceLen = Math.min(maxCities, uniqueCityUrls.length);
    const start = cityCursor % uniqueCityUrls.length;
    const batchCities = Array.from(
      { length: sliceLen },
      (_, i) => uniqueCityUrls[(start + i) % uniqueCityUrls.length]
    );
    nextCityCursor = (start + sliceLen) % uniqueCityUrls.length;

    await runPool(batchCities, 10, async (cityUrl) => {
      try {
        const res = await fetch(cityUrl, {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return;
        const html = await res.text();
        for (const m of html.matchAll(/href=["'](https:\/\/www\.cozymeal\.com\/chefs\/\d+\/[^"'?#]+)["']/gi)) {
          discoveredChefUrls.add(m[1]);
        }
      } catch {
        // ignore single city timeout
      }
    });
  }

  // Hydrate newly discovered Cozymeal chefs
  const pendingChefUrls = Array.from(discoveredChefUrls)
    .filter((u) => {
      const idM = u.match(/\/chefs\/(\d+)\//i);
      return idM && !chefMap.has(`cozymeal-chef-${idM[1]}`);
    })
    .slice(0, maxChefs);

  const hydratedChefs = await runPool(pendingChefUrls, 8, (u) => fetchCozymealChefDetail(u));
  for (const h of hydratedChefs) {
    if (!h) continue;
    chefMap.set(h.chef.id, h.chef);
    for (const p of h.posts) postMap.set(p.id, p);
  }

  // Step B: Harvest Cozymeal recipes with VideoObject (.mp4 cooking videos) + HD recipe photos + recipe authors
  try {
    const recSm = await fetch(NEW_DIRECTORY_SOURCE_URLS.cozymealRecipesSitemapUrl, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(12_000),
    });
    if (recSm.ok) {
      const xml = await recSm.text();
      const recipeUrls = [...xml.matchAll(/<loc>(https:\/\/www\.cozymeal\.com\/recipes\/r\/[^<]+)<\/loc>/gi)]
        .map((m) => m[1].trim())
        .filter((u) => {
          const slug = u.split('/recipes/r/')[1] || '';
          return slug && !postMap.has(`cozymeal-recipe-${slug}`);
        })
        .slice(0, maxRecipes);

      await runPool(recipeUrls, 8, async (rUrl, idx) => {
        try {
          const rRes = await fetch(rUrl, {
            headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
            signal: AbortSignal.timeout(10_000),
          });
          if (!rRes.ok) return;
          const html = await rRes.text();
          let recipeName = '';
          let authorName = '';
          let recipeImg = '';
          let recipeDesc = '';
          let videoMp4 = '';

          for (const ld of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
            try {
              const j = JSON.parse(ld[1]) as {
                '@type'?: string;
                name?: string;
                description?: string;
                image?: string | string[];
                contentUrl?: string;
                url?: string;
                author?: { name?: string };
              };
              if (j['@type'] === 'Recipe') {
                recipeName = cleanText(j.name || '', 140);
                recipeDesc = cleanText(j.description || '', 500);
                authorName = cleanText(j.author?.name || '', 80);
                const imgRaw = Array.isArray(j.image) ? j.image[0] : j.image;
                if (imgRaw && isSafeExternalUrl(imgRaw)) recipeImg = upgradeImageUrlToHd(imgRaw);
              }
              if (j['@type'] === 'VideoObject') {
                const vUrl = j.contentUrl || j.url || '';
                if (vUrl && isSafeExternalUrl(vUrl)) videoMp4 = vUrl;
              }
            } catch {
              // ignore invalid json-ld
            }
          }

          if (!recipeName || (!recipeImg && !videoMp4)) return;
          const cleanAuthor = authorName || 'Cozymeal Culinary Test Kitchen';
          const authorSlug = cleanAuthor.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'kitchen';
          const chefId = `cozymeal-chef-author-${authorSlug}`;
          if (!chefMap.has(chefId)) {
            chefMap.set(chefId, {
              id: chefId,
              name: cleanAuthor,
              email: '',
              phone: '',
              currentWorkplace: 'Cozymeal Culinary Studio',
              title: 'Culinary Recipe Author & Video Chef',
              city: 'San Francisco',
              country: 'United States',
              avatar: recipeImg || '',
              avatarLocked: Boolean(recipeImg),
              cuisines: inferCuisines(`${recipeName} ${recipeDesc}`, 'United States'),
              experienceYears: 9,
              verified: true,
              emailVerified: false,
              profileCompleted: true,
              profileDetailsAdded: true,
              bio: `${cleanAuthor} — Culinary recipe developer & cooking instructor featured in Cozymeal Culinary Recipes & Videos.`,
              languages: ['English'],
              headline: 'Recipe Author & Cooking Instructor · Cozymeal',
              skills: ['Recipe Development', 'Food Photography', ...(videoMp4 ? ['Cooking Videos'] : [])],
              availability: 'Publishing Tested Recipes & Kitchen Videos',
              websiteUrl: rUrl,
              introVideoUrl: videoMp4 || undefined,
              introVideoTitle: videoMp4 ? recipeName : undefined,
              followersCount: 420 + idx * 18,
            });
          }

          const rSlug = rUrl.split('/recipes/r/')[1]?.replace(/[^a-z0-9-]/gi, '') || String(idx);
          const createdAtMs = Date.now() - (idx + 6) * 3_600_000;
          const isVideo = Boolean(videoMp4);
          const owner = chefMap.get(chefId)!;
          postMap.set(`cozymeal-recipe-${rSlug}`, {
            id: `cozymeal-recipe-${rSlug}`,
            communityId: isVideo ? 'grp-videos' : 'grp-recipes',
            communityName: isVideo ? 'c/chef-videos' : 'c/global-recipes',
            authorId: chefId,
            authorName: owner.name,
            authorRole: owner.title,
            authorWorkplace: owner.currentWorkplace,
            authorExperienceYears: owner.experienceYears,
            authorAvatar: owner.avatar,
            city: `${owner.city}, ${owner.country}`,
            category: isVideo ? 'Cooking Video' : 'Recipe',
            title: recipeName,
            body: recipeDesc || `${recipeName} — tested culinary recipe by ${owner.name}.`,
            image: recipeImg || undefined,
            video: videoMp4 || undefined,
            externalUrl: rUrl,
            sourceLabel: `Cozymeal Recipes · ${owner.name}`,
            sourcePlatform: 'cozymeal',
            isExtracted: false,
            isUserPost: false,
            verifiedAuthor: true,
            timestamp: formatRelativeTime(createdAtMs),
            createdAtMs,
            likes: 44 + (idx % 35),
            views: 680 + idx * 45,
            likedByMe: false,
            upvotes: 34 + (idx % 25),
            userVote: 0,
            savedByMe: false,
            comments: [],
          });
        } catch {
          // ignore single recipe timeout
        }
      });
    }
  } catch {
    // ignore recipes sitemap error
  }

  return {
    chefs: Array.from(chefMap.values()),
    posts: Array.from(postMap.values()),
    nextCityCursor,
  };
}

// ============================================================================
// 5. IUOAMC ACCREDITED CULINARY JUDGES (https://www.iuoamc.uk/en/judges)
// ============================================================================

export async function fetchAllIuoamcJudges(): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const seen = new Set<string>();
  const nowMs = Date.now();

  try {
    const res = await fetch(NEW_DIRECTORY_SOURCE_URLS.iuoamcJudgesUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { chefs, posts };
    const html = await res.text();
    const cards = [...html.matchAll(/<article[^>]*class="[^"]*iu-judge-card[^"]*"[^>]*>([\s\S]*?)<\/article>/gi)];

    cards.forEach((m, idx) => {
      const block = m[0];
      const memberHref = block.match(/href="(https:\/\/www\.iuoamc\.uk\/en\/members\/member\/(\d+)|\/en\/members\/member\/(\d+))"/i);
      const memberId = memberHref?.[2] || memberHref?.[3] || '';
      const rawName = cleanText(block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || '', 90);
      const name = rawName.replace(/^[.\s]+/, '').replace(/\s+\./g, ' ').replace(/\s+/g, ' ').trim();
      if (!name) return;

      const chefId = `iuoamc-judge-${memberId || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48)}`;
      if (seen.has(chefId)) return;
      seen.add(chefId);

      const title = cleanText(block.match(/class="iu-judge-title"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '', 100, 'Accredited Culinary Judge');
      const categoryGrade = cleanText(block.match(/class="iu-judge-category"[\s\S]*?<strong[^>]*>([\s\S]*?)<\/strong>/i)?.[1] || '', 16);
      const judgeCode = cleanText(block.match(/<dt>\s*Judge ID\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '', 48);
      const memberCode = cleanText(block.match(/<dt>\s*Membership ID\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '', 40);
      const validUntil = cleanText(block.match(/<dt>\s*Valid until\s*<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/i)?.[1] || '', 48);

      const rawImg = block.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
      const resolvedImg = rawImg.startsWith('/') ? `https://www.iuoamc.uk${rawImg}` : rawImg;
      const avatar = isSafeExternalUrl(resolvedImg) ? upgradeImageUrlToHd(resolvedImg) : '';

      const profileUrl = memberHref?.[1]
        ? memberHref[1].startsWith('http')
          ? memberHref[1]
          : `https://www.iuoamc.uk${memberHref[1]}`
        : NEW_DIRECTORY_SOURCE_URLS.iuoamcJudgesUrl;

      const bio = [
        `${name} — ${title} (IUOAMC Accredited Culinary Judge${categoryGrade ? `, Category ${categoryGrade}` : ''}).`,
        judgeCode ? `Judge ID: ${judgeCode}.` : '',
        memberCode ? `Membership ID: ${memberCode}.` : '',
        validUntil ? `Accredited valid until ${validUntil}.` : '',
      ]
        .filter(Boolean)
        .join(' ');

      const cuisines = inferCuisines(`${title} ${bio} Middle Eastern`, 'United Kingdom');
      const chef: Chef = {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: 'International Union of Arab Master Chefs (IUOAMC Judges Panel)',
        title: categoryGrade ? `${title} · Judge Cat. ${categoryGrade}` : title,
        city: 'London',
        country: 'United Kingdom',
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears: 16,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio,
        languages: ['Arabic', 'English'],
        headline: `ICGA Culinary Judge${categoryGrade ? ` (Category ${categoryGrade})` : ''} · ${title}`,
        certifications: [judgeCode ? `ICGA Judge ${judgeCode}` : 'ICGA Accredited Judge', ...(memberCode ? [`Member ${memberCode}`] : [])],
        awards: ['International Culinary Judging Panel'],
        skills: ['Culinary Competition Judging', 'Fine Gastronomy Standards', ...cuisines.slice(0, 3)],
        availability: 'Accredited Culinary Competition Judge',
        websiteUrl: profileUrl,
        followersCount: 420 + idx * 24,
      };
      chefs.push(chef);

      if (avatar) {
        const createdAtMs = nowMs - (idx + 8) * 3_600_000;
        posts.push({
          id: `iuoamc-judge-post-${memberId || idx}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: chef.title,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: 16,
          authorAvatar: avatar,
          city: `${chef.city}, ${chef.country}`,
          category: 'Photo',
          title: `${name} — ICGA Accredited Culinary Judge${categoryGrade ? ` (Grade ${categoryGrade})` : ''}`,
          body: bio,
          image: avatar,
          externalUrl: profileUrl,
          sourceLabel: `IUOAMC Judges · ${name}`,
          sourcePlatform: 'iuoamc',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 42 + (idx % 35),
          views: 510 + idx * 28,
          likedByMe: false,
          upvotes: 31 + (idx % 24),
          userVote: 0,
          savedByMe: false,
          comments: [],
        });
      }
    });
  } catch {
    // ignore transient error
  }

  return { chefs, posts };
}

// ============================================================================
// 6. EMIRATES CULINARY GUILD CHAPTERS & GALLERIES (Committee / Women's / Young)
// ============================================================================

const ECG_CHAPTER_PAGES = [
  { url: 'https://www.emiratesculinaryguild.net/ecg_committee.php', roleFallback: 'ECG Executive Committee Chef', tag: 'committee' },
  { url: 'https://www.emiratesculinaryguild.net/womens_culinary_chapter.php', roleFallback: "Women's Culinary Chapter Chef", tag: 'women' },
  { url: 'https://www.emiratesculinaryguild.net/young_chefs_club.php', roleFallback: 'Young Chefs Club Chef', tag: 'young' },
] as const;

export async function fetchAllEcgExtraChefsAndWorks(): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
}> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const seenNames = new Set<string>();
  const nowMs = Date.now();

  await runPool([...ECG_CHAPTER_PAGES], 3, async (src) => {
    try {
      const res = await fetch(src.url, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return;
      const html = await res.text();
      const blocks = [
        ...html.matchAll(/<div class="team-block[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/gi),
      ];
      blocks.forEach((m, idx) => {
        const block = m[0];
        const rawH5 = cleanText(block.match(/<h5>([\s\S]*?)<\/h5>/i)?.[1] || '', 140);
        if (!rawH5) return;
        let name = rawH5;
        let role: string = src.roleFallback;
        const dash = rawH5.indexOf(' - ');
        if (dash > 2) {
          name = rawH5.slice(0, dash).trim();
          role = rawH5.slice(dash + 3).trim() || role;
        }
        const dedup = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (!dedup || seenNames.has(dedup)) return;
        seenNames.add(dedup);

        const rawImg = block.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
        const resolvedImg = rawImg.startsWith('http')
          ? rawImg
          : rawImg
          ? `https://www.emiratesculinaryguild.net/${rawImg.replace(/^\/+/, '')}`
          : '';
        const avatar =
          isSafeExternalUrl(resolvedImg) && !/placeholder|no[-_]?image|default/i.test(resolvedImg)
            ? upgradeImageUrlToHd(resolvedImg)
            : '';

        const slug = `${src.tag}-${dedup.slice(0, 36)}-${idx}`;
        const chefId = `ecg-chef-${slug}`;
        const bio = `${name} — ${role}, The Emirates Culinary Guild (UAE).`;
        const cuisines = inferCuisines(`${name} ${role} Dubai UAE`, 'United Arab Emirates');
        const chef: Chef = {
          id: chefId,
          name,
          email: '',
          phone: '',
          currentWorkplace: 'The Emirates Culinary Guild (UAE)',
          title: role,
          city: 'Dubai',
          country: 'United Arab Emirates',
          avatar,
          avatarLocked: Boolean(avatar),
          cuisines,
          experienceYears: src.tag === 'young' ? 4 : 14,
          verified: true,
          emailVerified: false,
          profileCompleted: true,
          profileDetailsAdded: true,
          bio,
          languages: ['English'],
          headline: `${role} · Emirates Culinary Guild`,
          certifications: ['Emirates Culinary Guild Chapter Chef'],
          skills: cuisines.slice(0, 5),
          availability: 'UAE Culinary Hospitality Network',
          websiteUrl: src.url,
          followersCount: 310 + idx * 14,
        };
        chefs.push(chef);

        if (avatar) {
          const createdAtMs = nowMs - (idx + 12) * 3_600_000;
          posts.push({
            id: `ecg-chapter-post-${slug}`,
            communityId: 'grp-photos',
            communityName: 'c/kitchen-photos',
            authorId: chefId,
            authorName: name,
            authorRole: role,
            authorWorkplace: chef.currentWorkplace,
            authorExperienceYears: chef.experienceYears,
            authorAvatar: avatar,
            city: 'Dubai, United Arab Emirates',
            category: 'Photo',
            title: `${name} — ${role}`,
            body: bio,
            image: avatar,
            externalUrl: src.url,
            sourceLabel: `Emirates Culinary Guild · ${name}`,
            sourcePlatform: 'ecg',
            isExtracted: false,
            isUserPost: false,
            verifiedAuthor: true,
            timestamp: formatRelativeTime(createdAtMs),
            createdAtMs,
            likes: 34 + (idx % 28),
            views: 390 + idx * 24,
            likedByMe: false,
            upvotes: 24 + (idx % 18),
            userVote: 0,
            savedByMe: false,
            comments: [],
          });
        }
      });
    } catch {
      // ignore transient guild page timeout
    }
  });

  // Also pull ECG photo gallery highlights for guild chefs
  if (chefs.length > 0) {
    try {
      const gRes = await fetch('https://www.emiratesculinaryguild.net/gallery.php?id=75', {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(12_000),
      });
      if (gRes.ok) {
        const gHtml = await gRes.text();
        const imgs = Array.from(
          new Set(
            [...gHtml.matchAll(/src="([^"]*uploads\/[^"]+\.(?:jpg|jpeg|png|webp))"/gi)].map((m) =>
              m[1].startsWith('http')
                ? m[1]
                : `https://www.emiratesculinaryguild.net/${m[1].replace(/^\/+/, '')}`
            )
          )
        ).slice(0, 24);
        imgs.forEach((imgUrl, idx) => {
          if (!isSafeExternalUrl(imgUrl)) return;
          const owner = chefs[idx % chefs.length];
          const createdAtMs = nowMs - (idx + 20) * 3_600_000;
          posts.push({
            id: `ecg-gallery-post-75-${idx}`,
            communityId: 'grp-photos',
            communityName: 'c/kitchen-photos',
            authorId: owner.id,
            authorName: owner.name,
            authorRole: owner.title,
            authorWorkplace: owner.currentWorkplace,
            authorExperienceYears: owner.experienceYears,
            authorAvatar: owner.avatar,
            city: 'Dubai, United Arab Emirates',
            category: 'Photo',
            title: `Emirates Culinary Guild Showcase #${idx + 1}`,
            body: `Official Emirates Culinary Guild culinary competition & showcase highlight featuring ${owner.name}.`,
            image: imgUrl,
            externalUrl: 'https://www.emiratesculinaryguild.net/gallery.php?id=75',
            sourceLabel: `Emirates Culinary Guild · ${owner.name}`,
            sourcePlatform: 'ecg',
            isExtracted: false,
            isUserPost: false,
            verifiedAuthor: true,
            timestamp: formatRelativeTime(createdAtMs),
            createdAtMs,
            likes: 38 + idx * 3,
            views: 450 + idx * 25,
            likedByMe: false,
            upvotes: 29 + idx * 2,
            userVote: 0,
            savedByMe: false,
            comments: [],
          });
        });
      }
    } catch {
      // ignore gallery fetch error
    }
  }

  return { chefs, posts };
}

// ============================================================================
// 7. WIKIDATA NOTABLE GLOBAL CHEFS & PASTRY CHEFS (Public SPARQL Query)
// ============================================================================

interface WikidataSparqlRow {
  item?: { value?: string };
  itemLabel?: { value?: string };
  occLabel?: { value?: string };
  countryLabel?: { value?: string };
  image?: { value?: string };
  desc?: { value?: string };
}

async function queryWikidataBatch(sparql: string): Promise<WikidataSparqlRow[]> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(
        `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
        {
          headers: {
            'User-Agent': 'ChefsbookDirectoryBot/1.1 (https://chefsbook.app)',
            Accept: 'application/sparql-results+json',
          },
          signal: AbortSignal.timeout(35_000),
        }
      );
      if (res.status === 429 || res.status === 503 || res.status === 504) {
        if (attempt === 0) await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      if (!res.ok) return [];
      const json = (await res.json()) as { results?: { bindings?: WikidataSparqlRow[] } };
      return Array.isArray(json.results?.bindings) ? json.results!.bindings! : [];
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return [];
}

function mapWikidataOccupationTitle(occRaw: string, desc: string): string {
  const hay = `${occRaw} ${desc}`.toLowerCase();
  if (/pastry|patisserie/.test(hay)) return 'Master Pastry Chef';
  if (/chocolatier/.test(hay)) return 'Chocolatier & Confectioner';
  if (/baker|boulanger/.test(hay)) return 'Master Baker & Artisan Chef';
  if (/sommelier/.test(hay)) return 'Master Sommelier & Beverage Chef';
  if (/chef/.test(hay)) return 'Notable Chef & Culinary Figure';
  return 'Culinary Professional & Chef';
}

export async function fetchAllWikidataChefs(
  prevChefs: Chef[] = [],
  prevPosts: CommunityPost[] = [],
  options?: { maxAllBatches?: number }
): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
}> {
  const chefMap = new Map<string, Chef>(prevChefs.map((c) => [c.id, c]));
  const postMap = new Map<string, CommunityPost>(prevPosts.map((p) => [p.id, p]));
  const nowMs = Date.now();
  const occupations = 'wd:Q3499072 wd:Q11569986 wd:Q156839 wd:Q160131 wd:Q2394170 wd:Q191493';

  const ingestRows = (rows: WikidataSparqlRow[], requireImage: boolean) => {
    rows.forEach((row, idx) => {
      const qid = row.item?.value?.split('/').pop()?.trim() || '';
      const name = cleanText(row.itemLabel?.value || '', 80);
      if (!qid || !name || /^Q\d+$/.test(name)) return;
      const rawImg = row.image?.value?.trim() || '';
      const hasValidImg = Boolean(rawImg && isSafeExternalUrl(rawImg));
      if (requireImage && !hasValidImg) return;

      const chefId = `wikidata-chef-${qid}`;
      const existing = chefMap.get(chefId);
      const httpsImg = hasValidImg ? `${rawImg.replace(/^http:\/\//i, 'https://')}?width=600` : '';

      // If we already stored this chef with an avatar and current row has no portrait, skip overwrite
      if (existing && existing.avatar && !httpsImg) return;

      const country = cleanText(row.countryLabel?.value || '', 60, existing?.country || 'International');
      const occTitle = cleanText(row.occLabel?.value || '', 60);
      const desc = cleanText(
        row.desc?.value || '',
        500,
        existing?.bio || `${name} — ${occTitle || 'Culinary professional'} (${country}).`
      );
      const loc = inferCityCountryFromText(
        `${country} ${desc}`,
        country === 'International' ? 'Global Kitchen' : country,
        country
      );
      const cuisines = inferCuisines(`${desc} ${occTitle} ${country}`, country);
      const title = mapWikidataOccupationTitle(occTitle, desc);
      const avatar = httpsImg || existing?.avatar || '';

      const chef: Chef = {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: `${loc.country} Culinary Scene`,
        title,
        city: loc.city,
        country: loc.country,
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears: 18,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio: desc,
        languages: ['English'],
        headline: `${desc.slice(0, 90)}${desc.length > 90 ? '...' : ''}`,
        skills: ['Culinary Arts', 'Signature Menu Creation', ...cuisines.slice(0, 2)],
        availability: 'International Gastronomy Directory',
        websiteUrl: row.item?.value,
        followersCount: avatar ? 850 + (idx % 600) : 420 + (idx % 380),
      };
      chefMap.set(chefId, chef);

      if (httpsImg && postMap.size < 1800) {
        const postId = `wikidata-post-${qid}`;
        if (!postMap.has(postId)) {
          const createdAtMs = nowMs - (idx + 30) * 3_600_000;
          postMap.set(postId, {
            id: postId,
            communityId: 'grp-photos',
            communityName: 'c/kitchen-photos',
            authorId: chefId,
            authorName: name,
            authorRole: title,
            authorWorkplace: chef.currentWorkplace,
            authorExperienceYears: 18,
            authorAvatar: httpsImg,
            city: `${loc.city}, ${loc.country}`,
            category: 'Photo',
            title: `${name} — ${title}`,
            body: desc,
            image: httpsImg,
            externalUrl: row.item?.value,
            sourceLabel: `Global Culinary Archive · ${name}`,
            sourcePlatform: 'wikidata',
            isExtracted: false,
            isUserPost: false,
            verifiedAuthor: true,
            timestamp: formatRelativeTime(createdAtMs),
            createdAtMs,
            likes: 46 + (idx % 40),
            views: 640 + (idx % 420),
            likedByMe: false,
            upvotes: 35 + (idx % 28),
            userVote: 0,
            savedByMe: false,
            comments: [],
          });
        }
      }
    });
  };

  // Pass 1: Fetch notable culinary pros WITH Wikimedia portraits (in paginated chunks of 2500)
  for (let offset = 0; offset <= 7500; offset += 2500) {
    const sparqlWithImg = `SELECT ?item ?itemLabel ?occLabel ?countryLabel ?image ?desc WHERE {
      VALUES ?occ { ${occupations} }
      ?item wdt:P31 wd:Q5; wdt:P106 ?occ; wdt:P18 ?image.
      OPTIONAL { ?item wdt:P27 ?country. }
      OPTIONAL { ?item schema:description ?desc. FILTER(LANG(?desc)="en") }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } LIMIT 2500 OFFSET ${offset}`;
    const rows = await queryWikidataBatch(sparqlWithImg);
    if (rows.length === 0) break;
    ingestRows(rows, true);
    if (rows.length < 2500) break;
  }

  // Pass 2: Paginate ALL remaining culinary pros per occupation (~21,000+ entries) using fast subquery pagination
  const occupationQueries: Array<{ qid: string; fallbackTitle: string; maxOffsets: number }> = [
    { qid: 'wd:Q3499072', fallbackTitle: 'Notable Chef & Culinary Figure', maxOffsets: 2 },
    { qid: 'wd:Q156839', fallbackTitle: 'Professional Cook & Chef', maxOffsets: 3 },
    { qid: 'wd:Q160131', fallbackTitle: 'Master Baker & Artisan Chef', maxOffsets: 2 },
    { qid: 'wd:Q191493', fallbackTitle: 'Master Sommelier & Beverage Chef', maxOffsets: 1 },
    { qid: 'wd:Q11569986', fallbackTitle: 'Master Pastry Chef & Executive Chef', maxOffsets: 7 },
  ];
  const batchLimit = 2200;
  const maxBatches = options?.maxAllBatches ?? 16;
  let batchesRun = 0;

  for (const occ of occupationQueries) {
    for (let b = 0; b < occ.maxOffsets && batchesRun < maxBatches; b++) {
      batchesRun += 1;
      const offset = b * batchLimit;
      const sparqlAll = `SELECT ?item ?itemLabel ?countryLabel WHERE {
        {
          SELECT DISTINCT ?item WHERE {
            ?item wdt:P31 wd:Q5; wdt:P106 ${occ.qid}.
          } LIMIT ${batchLimit} OFFSET ${offset}
        }
        OPTIONAL { ?item wdt:P27 ?country. }
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
      }`;
      const rows = await queryWikidataBatch(sparqlAll);
      if (rows.length === 0) break;
      ingestRows(
        rows.map((r) => ({ ...r, occLabel: { value: occ.fallbackTitle } })),
        false
      );
      if (rows.length < Math.floor(batchLimit * 0.85)) break;
    }
  }

  return {
    chefs: Array.from(chefMap.values()),
    posts: Array.from(postMap.values()),
  };
}

// ============================================================================
// CACHE INIT, PROFILE HYDRATION, AND FULL SYNC ORCHESTRATION
// ============================================================================

function pushStoriesFromDirectorySources(chefs: Chef[], posts: CommunityPost[]) {
  const nowMs = Date.now();
  const byId = new Map(chefs.map((c) => [c.id, c]));
  const stories: Array<{
    id: string;
    chef: Chef;
    title: string;
    mediaImage?: string;
    mediaVideo?: string;
    createdAtMs: number;
    likes?: number;
    views?: number;
  }> = [];

  for (const p of posts) {
    const ms = Number(p.createdAtMs || 0);
    if (!ms || ms <= nowMs - STORY_TTL_MS || ms > nowMs + 60_000) continue;
    const owner = byId.get(p.authorId);
    if (!owner || (!p.image && !p.video)) continue;
    stories.push({
      id: p.id,
      chef: owner,
      title: p.title,
      mediaImage: p.image,
      mediaVideo: p.video,
      createdAtMs: ms,
      likes: p.likes,
      views: p.views,
    });
  }
  if (stories.length > 0) {
    syncExternalStoriesIntoDb(stories);
  }
}

export function initDirectorySourcesFromCache(): DirectorySourcesSyncCache {
  if (cacheLoaded) return dirCache;
  cacheLoaded = true;
  if (!fs.existsSync(DIRECTORY_SOURCES_CACHE_FILE)) return dirCache;

  try {
    const raw = fs.readFileSync(DIRECTORY_SOURCES_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DirectorySourcesSyncCache>;
    if (Array.isArray(parsed.chefs) && parsed.chefs.length > 0) {
      const activeChefs = parsed.chefs.filter(
        (c) => !isChefDeletedTombstone(c.id, c.email, c.firebaseUid)
      );
      const activePosts = (Array.isArray(parsed.posts) ? parsed.posts : []).filter(
        (p) => !isChefDeletedTombstone(p.authorId)
      );
      dirCache = {
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
        chefs: activeChefs,
        posts: activePosts,
        miummiumListingCursor: Number(parsed.miummiumListingCursor) || 1,
        cozymealCityCursor: Number(parsed.cozymealCityCursor) || 0,
        stats: parsed.stats || dirCache.stats,
      };
      rebuildPostsIndex(activePosts);
      upsertSyncedChefsInDb(activeChefs);
      pushStoriesFromDirectorySources(activeChefs, activePosts);
    }
  } catch (err) {
    console.warn('[DirectorySourcesSync] Cache read failed:', err instanceof Error ? err.message : err);
  }
  return dirCache;
}

export function getDirectorySourcesSyncedPosts(): CommunityPost[] {
  initDirectorySourcesFromCache();
  return dirCache.posts.filter((p) => !isChefDeletedTombstone(p.authorId));
}

export function getDirectorySourcesPostsForChef(chefId: string): CommunityPost[] {
  initDirectorySourcesFromCache();
  if (isChefDeletedTombstone(chefId)) return [];
  return (postsByAuthorIndex.get(chefId) || []).filter((p) => !isChefDeletedTombstone(p.authorId));
}

export function getDirectorySourcesStatus() {
  initDirectorySourcesFromCache();
  return {
    lastSyncedAt: dirCache.lastSyncedAt,
    stats: dirCache.stats,
  };
}

export async function hydrateDirectorySourceChefOnDemand(chefId: string): Promise<{
  chef?: Chef;
  posts?: CommunityPost[];
} | null> {
  initDirectorySourcesFromCache();
  const existingChef = dirCache.chefs.find((c) => c.id === chefId);
  const existingPosts = postsByAuthorIndex.get(chefId) || [];

  if (chefId.startsWith('miummium-chef-') && existingChef?.websiteUrl) {
    if (existingPosts.length >= 2 && existingChef.avatar) {
      return { chef: existingChef, posts: existingPosts };
    }
    const detail = await fetchMiummiumChefDetail(existingChef.websiteUrl);
    if (!detail) return null;
    const idx = dirCache.chefs.findIndex((c) => c.id === chefId);
    if (idx >= 0) dirCache.chefs[idx] = detail.chef;
    else dirCache.chefs.push(detail.chef);
    upsertSyncedChefsInDb([detail.chef]);
    const postMap = new Map(existingPosts.map((p) => [p.id, p]));
    for (const p of detail.posts) {
      if (!postMap.has(p.id)) {
        postMap.set(p.id, p);
        dirCache.posts.unshift(p);
      }
    }
    const merged = Array.from(postMap.values());
    postsByAuthorIndex.set(chefId, merged);
    return { chef: detail.chef, posts: merged };
  }

  if (chefId.startsWith('cozymeal-chef-') && existingChef?.websiteUrl && existingChef.websiteUrl.includes('/chefs/')) {
    if (existingPosts.length >= 2 && existingChef.avatar) {
      return { chef: existingChef, posts: existingPosts };
    }
    const detail = await fetchCozymealChefDetail(existingChef.websiteUrl);
    if (!detail) return null;
    const idx = dirCache.chefs.findIndex((c) => c.id === chefId);
    if (idx >= 0) dirCache.chefs[idx] = detail.chef;
    else dirCache.chefs.push(detail.chef);
    upsertSyncedChefsInDb([detail.chef]);
    const postMap = new Map(existingPosts.map((p) => [p.id, p]));
    for (const p of detail.posts) {
      if (!postMap.has(p.id)) {
        postMap.set(p.id, p);
        dirCache.posts.unshift(p);
      }
    }
    const merged = Array.from(postMap.values());
    postsByAuthorIndex.set(chefId, merged);
    return { chef: detail.chef, posts: merged };
  }

  return existingChef ? { chef: existingChef, posts: existingPosts } : null;
}

export async function syncNewDirectorySourcesAndWorks(options?: {
  miummiumPages?: number;
  crawlMiummiumSitemaps?: boolean;
  cozymealCities?: number;
  cozymealChefs?: number;
  cozymealRecipes?: number;
  syncWikidata?: boolean;
  wikidataBatches?: number;
}): Promise<DirectorySourcesSyncCache> {
  initDirectorySourcesFromCache();
  if (syncPromise) return syncPromise;

  syncPromise = (async () => {
    try {
      const prevSubstackC = dirCache.chefs.filter((c) => c.id.startsWith('substack-chef-'));
      const prevSubstackP = dirCache.posts.filter((p) => p.sourcePlatform === 'substack');
      const prevTasteC = dirCache.chefs.filter((c) => c.id.startsWith('tastemade-chef-'));
      const prevTasteP = dirCache.posts.filter((p) => p.sourcePlatform === 'tastemade');
      const prevMiumC = dirCache.chefs.filter((c) => c.id.startsWith('miummium-chef-'));
      const prevMiumP = dirCache.posts.filter((p) => p.sourcePlatform === 'miummium');
      const prevCozyC = dirCache.chefs.filter((c) => c.id.startsWith('cozymeal-chef-'));
      const prevCozyP = dirCache.posts.filter((p) => p.sourcePlatform === 'cozymeal');
      const prevIuoJudgeC = dirCache.chefs.filter((c) => c.id.startsWith('iuoamc-judge-'));
      const prevIuoJudgeP = dirCache.posts.filter((p) => p.id.startsWith('iuoamc-judge-post-'));
      const prevEcgExtraC = dirCache.chefs.filter((c) => c.id.startsWith('ecg-chef-'));
      const prevEcgExtraP = dirCache.posts.filter((p) => p.sourcePlatform === 'ecg');
      const prevWikiC = dirCache.chefs.filter((c) => c.id.startsWith('wikidata-chef-'));
      const prevWikiP = dirCache.posts.filter((p) => p.sourcePlatform === 'wikidata');

      const [
        substackRes,
        tastemadeRes,
        miummiumRes,
        cozymealRes,
        iuoJudgesRes,
        ecgExtraRes,
        wikidataRes,
      ] = await Promise.all([
        fetchAllSubstackFoodChefs().catch(() => ({ chefs: prevSubstackC, posts: prevSubstackP })),
        fetchAllTastemadeChefsAndWorks().catch(() => ({ chefs: prevTasteC, posts: prevTasteP })),
        fetchAllMiummiumChefs(
          prevMiumC,
          prevMiumP,
          dirCache.miummiumListingCursor,
          options?.miummiumPages ?? 90,
          options?.crawlMiummiumSitemaps ?? prevMiumC.length < 6500
        ).catch(() => ({ chefs: prevMiumC, posts: prevMiumP, nextCursor: dirCache.miummiumListingCursor })),
        fetchAllCozymealChefsAndWorks(prevCozyC, prevCozyP, dirCache.cozymealCityCursor, {
          maxCities: options?.cozymealCities,
          maxChefs: options?.cozymealChefs,
          maxRecipes: options?.cozymealRecipes,
        }).catch(() => ({
          chefs: prevCozyC,
          posts: prevCozyP,
          nextCityCursor: dirCache.cozymealCityCursor,
        })),
        fetchAllIuoamcJudges().catch(() => ({ chefs: prevIuoJudgeC, posts: prevIuoJudgeP })),
        fetchAllEcgExtraChefsAndWorks().catch(() => ({ chefs: prevEcgExtraC, posts: prevEcgExtraP })),
        prevWikiC.length > 18000 && !options?.syncWikidata
          ? Promise.resolve({ chefs: prevWikiC, posts: prevWikiP })
          : fetchAllWikidataChefs(prevWikiC, prevWikiP, {
              maxAllBatches: options?.wikidataBatches ?? 16,
            }).catch(() => ({ chefs: prevWikiC, posts: prevWikiP })),
      ]);

      const substackChefs = substackRes.chefs.length > 0 ? substackRes.chefs : prevSubstackC;
      const substackPosts = substackRes.posts.length > 0 ? substackRes.posts : prevSubstackP;
      const tastemadeChefs = tastemadeRes.chefs.length > 0 ? tastemadeRes.chefs : prevTasteC;
      const tastemadePosts = tastemadeRes.posts.length > 0 ? tastemadeRes.posts : prevTasteP;
      const miummiumChefs = miummiumRes.chefs.length > 0 ? miummiumRes.chefs : prevMiumC;
      const miummiumPosts = miummiumRes.posts.length > 0 ? miummiumRes.posts : prevMiumP;
      const cozymealChefs = cozymealRes.chefs.length > 0 ? cozymealRes.chefs : prevCozyC;
      const cozymealPosts = cozymealRes.posts.length > 0 ? cozymealRes.posts : prevCozyP;
      const iuoJudgesChefs = iuoJudgesRes.chefs.length > 0 ? iuoJudgesRes.chefs : prevIuoJudgeC;
      const iuoJudgesPosts = iuoJudgesRes.posts.length > 0 ? iuoJudgesRes.posts : prevIuoJudgeP;
      const ecgExtraChefs = ecgExtraRes.chefs.length > 0 ? ecgExtraRes.chefs : prevEcgExtraC;
      const ecgExtraPosts = ecgExtraRes.posts.length > 0 ? ecgExtraRes.posts : prevEcgExtraP;
      const wikidataChefs = wikidataRes.chefs.length > 0 ? wikidataRes.chefs : prevWikiC;
      const wikidataPosts = wikidataRes.posts.length > 0 ? wikidataRes.posts : prevWikiP;

      const allChefs = [
        ...iuoJudgesChefs,
        ...substackChefs,
        ...tastemadeChefs,
        ...cozymealChefs,
        ...ecgExtraChefs,
        ...miummiumChefs,
        ...wikidataChefs,
      ].filter((c) => !isChefDeletedTombstone(c.id, c.email, c.firebaseUid));

      const allPosts = [
        ...iuoJudgesPosts,
        ...substackPosts,
        ...tastemadePosts,
        ...cozymealPosts,
        ...ecgExtraPosts,
        ...miummiumPosts,
        ...wikidataPosts,
      ]
        .filter((p) => !isChefDeletedTombstone(p.authorId))
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

      const videoPosts = allPosts.filter((p) => Boolean(p.video) || p.category === 'Cooking Video').length;
      const recipePosts = allPosts.filter((p) => p.category === 'Recipe' || p.category === 'Menu').length;
      const photoPosts = Math.max(0, allPosts.length - videoPosts - recipePosts);

      dirCache = {
        lastSyncedAt: new Date().toISOString(),
        chefs: allChefs,
        posts: allPosts,
        miummiumListingCursor: miummiumRes.nextCursor,
        cozymealCityCursor: cozymealRes.nextCityCursor,
        stats: {
          totalChefs: allChefs.length,
          substackChefs: substackChefs.length,
          tastemadeChefs: tastemadeChefs.length,
          miummiumChefs: miummiumChefs.length,
          cozymealChefs: cozymealChefs.length,
          iuoamcJudgesChefs: iuoJudgesChefs.length,
          ecgExtraChefs: ecgExtraChefs.length,
          wikidataChefs: wikidataChefs.length,
          totalPosts: allPosts.length,
          videoPosts,
          recipePosts,
          photoPosts,
          blockedNotes: dirCache.stats.blockedNotes,
        },
      };

      rebuildPostsIndex(allPosts);
      upsertSyncedChefsInDb(allChefs);
      pushStoriesFromDirectorySources(allChefs, allPosts);
      safeWriteJsonAtomicSync(DIRECTORY_SOURCES_CACHE_FILE, dirCache);
    } catch (err) {
      console.error('[DirectorySourcesSync] Sync failed:', err instanceof Error ? err.message : err);
    } finally {
      syncPromise = null;
    }
    return dirCache;
  })();

  return syncPromise;
}
