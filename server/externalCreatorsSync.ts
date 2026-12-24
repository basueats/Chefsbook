import fs from 'fs';
import type { Chef, CommunityPost } from '../src/types.ts';
import { upgradeImageUrlToHd } from '../src/utils/hdImageUrl.ts';
import { isChefDeletedTombstone, upsertSyncedChefsInDb } from './chefStore.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';
import { STORY_TTL_MS, syncExternalStoriesIntoDb } from './storiesStore.ts';

const EXTERNAL_CREATORS_CACHE_FILE = resolveDataFilePath('external-creators-sync.json');
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const EXTERNAL_DIRECTORY_SOURCES = {
  sidechefPartnersUrl: 'https://www.sidechef.com/partners/',
  foodInfluencersAlistUrl: 'https://www.foodinfluencers.me/alist',
  foodInfluencersSitemapUrl:
    'https://www.foodinfluencers.me/dynamic-foodinf_p_672b6c4a_07f5_4cb6_ab96_2777208a6162_0_5000-sitemap.xml',
  foodiesnchefsUrl: 'https://www.foodiesnchefs.com/chefs',
  chefslinkUrl: 'https://www.chefslink.com/en/find-chefs',
  theChefAndTheDishUrl: 'https://www.thechefandthedish.com/chefs',
  chefpinUrl: 'https://chefpin.com/in/hire',
  chefsmasteryUrl: 'https://chefsmastery.com/chef-type/culinary-leaders/',
  iuoamcUrl: 'https://www.iuoamc.uk/en/members',
  ecgUrl: 'https://www.emiratesculinaryguild.net/ecg_Members.php',
  influencersClubDirectorsUrl: 'https://influencers.club/culinary-directors-email-list/',
  influencersClubInstructorsUrl: 'https://influencers.club/culinary-instructors-email-list/',
  takeAChefUrl: 'https://www.takeachef.com/en-ae/chefs',
  takeAChefDestinationsUrl: 'https://www.takeachef.com/en-ae/destinations',
  robochefUrl: 'https://robochefworld.com/chef-directory/',
  greatlistDubaiUrl: 'https://greatlist.com/dubai/persons/',
  eatThisTvUrl: 'https://www.eatthis.tv/chefs-database',
  dalstrongUrl: 'https://dalstrong.com/blogs/international-chef-database',
  blockedExternalDirectories: [
    {
      url: 'https://chefmaison.com/en-us/',
      reason: 'Blocked by Vercel Security Checkpoint (HTTP 429) preventing automated directory crawling.',
    },
    {
      url: 'https://dashboard.influencers.club/',
      reason: 'Requires authenticated Influencers.club dashboard login session.',
    },
    {
      url: 'https://www.mychef.ae/our-chefs',
      reason: 'Publishes anonymized household chef service archetypes (hc01–hc25) without individual chef names or personal profiles.',
    },
  ],
  facebookGroups: [
    'https://www.facebook.com/groups/274370042589560/members',
    'https://www.facebook.com/groups/758550399409493/',
    'https://www.facebook.com/groups/350498918826988/members',
    'https://www.facebook.com/groups/592935275011449/',
    'https://www.facebook.com/groups/1093828067471655/',
    'https://www.facebook.com/groups/801740510611956/',
    'https://www.facebook.com/groups/380700998382318/',
  ],
} as const;

const FNC_SUPABASE_URL = 'https://hknqtbusagmyfsdeksah.supabase.co';
const FNC_PUBLIC_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhrbnF0YnVzYWdteWZzZGVrc2FoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkyNTE3MTUsImV4cCI6MjA5NDgyNzcxNX0.iUm4tPqJnSx5oogpDKAWf0ddPjnm51tvgZrs0Mfp7i0';

interface SideChefAuthorRaw {
  id: number;
  name?: string | null;
  description?: string | null;
  personal_sign?: string | null;
  summary?: string | null;
  photo_url?: string | null;
  kol_url?: string | null;
  kol?: {
    id?: number;
    slug?: string | null;
    premium?: boolean;
    photo_full_url_origin?: string | null;
  } | null;
}

interface SideChefRecipeRaw {
  id: number;
  name?: string | null;
  slug_name?: string | null;
  cover_pic_url?: string | null;
  cover_pic_url_origin?: string | null;
  cover_pic_url_small?: string | null;
  dish_tag?: string | null;
  dish_tags?: string[] | null;
  countries?: string[] | null;
  dish_types?: string[] | null;
  trailer_video?: string | null;
  trailer_video_streaming?: string | null;
  avg_rating?: number | null;
  servings?: number | null;
  display_servings?: string | null;
  cook_time?: number | null;
  prep_time?: number | null;
  display_time?: string | null;
  calories_per_serving?: number | null;
  ingredient_count?: number | null;
  owner_slug?: string | null;
}

interface ExternalCreatorsSyncCache {
  lastSyncedAt: string | null;
  chefs: Chef[];
  posts: CommunityPost[];
  sidechefSlugsByChefId: Record<string, string>;
  chefpinCursor?: { pathIdx: number; nextPage: number };
  stats: {
    totalChefs: number;
    sidechefChefs: number;
    foodInfluencersChefs: number;
    foodiesnchefsChefs?: number;
    chefslinkChefs?: number;
    theChefAndTheDishChefs?: number;
    chefpinChefs?: number;
    chefsmasteryChefs?: number;
    iuoamcChefs?: number;
    ecgChefs?: number;
    influencersClubChefs?: number;
    takeAChefChefs?: number;
    robochefChefs?: number;
    greatlistChefs?: number;
    eatThisTvChefs?: number;
    dalstrongChefs?: number;
    totalPosts: number;
    videoPosts: number;
    recipePosts: number;
    photoPosts: number;
    blockedSources: Array<{ url: string; reason: string }>;
  };
}

let cacheLoadedFromDisk = false;
let syncInFlight: Promise<ExternalCreatorsSyncCache> | null = null;
let postsByChefIndex = new Map<string, CommunityPost[]>();

let creatorsCache: ExternalCreatorsSyncCache = {
  lastSyncedAt: null,
  chefs: [],
  posts: [],
  sidechefSlugsByChefId: {},
  chefpinCursor: { pathIdx: 0, nextPage: 1 },
  stats: {
    totalChefs: 0,
    sidechefChefs: 0,
    foodInfluencersChefs: 0,
    foodiesnchefsChefs: 0,
    chefslinkChefs: 0,
    theChefAndTheDishChefs: 0,
    chefpinChefs: 0,
    chefsmasteryChefs: 0,
    iuoamcChefs: 0,
    ecgChefs: 0,
    influencersClubChefs: 0,
    takeAChefChefs: 0,
    robochefChefs: 0,
    greatlistChefs: 0,
    eatThisTvChefs: 0,
    dalstrongChefs: 0,
    totalPosts: 0,
    videoPosts: 0,
    recipePosts: 0,
    photoPosts: 0,
    blockedSources: [
      ...EXTERNAL_DIRECTORY_SOURCES.blockedExternalDirectories.map((b) => ({
        url: b.url,
        reason: b.reason,
      })),
      ...EXTERNAL_DIRECTORY_SOURCES.facebookGroups.map((url) => ({
        url,
        reason: 'Requires Facebook login / private group permissions (public server access blocked by Facebook).',
      })),
    ],
  },
};

function rebuildPostsIndex(posts: CommunityPost[]) {
  const next = new Map<string, CommunityPost[]>();
  for (const p of posts) {
    let list = next.get(p.authorId);
    if (!list) {
      list = [];
      next.set(p.authorId, list);
    }
    list.push(p);
  }
  postsByChefIndex = next;
}

function decodeHtmlEntities(raw: string): string {
  return raw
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

function cleanText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, maxLen) || fallback;
}

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function parseFollowerString(raw: string): number {
  const clean = raw.replace(/,/g, '').trim().toUpperCase();
  const match = clean.match(/^(\d+(?:\.\d+)?)\s*([KM])?$/);
  if (!match) return 0;
  const num = parseFloat(match[1]);
  if (!Number.isFinite(num)) return 0;
  if (match[2] === 'M') return Math.round(num * 1_000_000);
  if (match[2] === 'K') return Math.round(num * 1_000);
  return Math.round(num);
}

function inferCuisinesFromText(haystackRaw: string, fallbackCountry = ''): string[] {
  const haystack = `${haystackRaw} ${fallbackCountry}`.toLowerCase();
  const cuisines: string[] = [];
  const add = (label: string) => {
    if (!cuisines.includes(label)) cuisines.push(label);
  };

  if (/pastry|baking|bake|dessert|cake|chocolate|cookie|tart|bread|sourdough/.test(haystack)) {
    add('Pastry & Baking');
  }
  if (/indian|biryani|curry|tandoor|masala|pakistani|chaat|paneer|chai/.test(haystack)) {
    add('Indian');
  }
  if (/middle east|arabic|uae|dubai|abu dhabi|saudi|riyadh|qatar|doha|kuwait|bahrain|oman|lebanese|levant|hummus|shawarma|tahini/.test(haystack)) {
    add('Middle Eastern');
  }
  if (/italian|pasta|risotto|pizza|gnocchi|focaccia|lasagna|parmesan/.test(haystack)) {
    add('Italian');
  }
  if (/mexican|taco|carnitas|salsa|enchilada|tortilla|tamale/.test(haystack)) {
    add('Mexican');
  }
  if (/asian|japanese|sushi|ramen|thai|korean|chinese|stir fry|teriyaki|noodle/.test(haystack)) {
    add('Asian');
  }
  if (/vegan|vegetarian|plant-based|dairy-free|gluten-free|salad|healthy|keto/.test(haystack)) {
    add('Plant-Based & Healthy');
  }
  if (/seafood|salmon|shrimp|fish|tuna|prawn|lobster/.test(haystack)) {
    add('Seafood');
  }
  if (/grill|bbq|steak|pork|beef|chicken|roast/.test(haystack)) {
    add('Grill & Comfort');
  }
  add('International');
  return cuisines.slice(0, 6);
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function parseResidenceCityCountry(residence: string): { city: string; country: string } {
  const clean = cleanText(residence, 100);
  if (!clean) return { city: 'Dubai', country: 'United Arab Emirates' };

  if (clean.includes('-')) {
    const parts = clean.split('-').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        country: parts[0] === 'UAE' ? 'United Arab Emirates' : parts[0],
        city: parts.slice(1).join(' - '),
      };
    }
  }
  if (clean.includes(',')) {
    const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        city: parts[0],
        country: parts[parts.length - 1] === 'UAE' ? 'United Arab Emirates' : parts[parts.length - 1],
      };
    }
  }
  const upper = clean.toUpperCase();
  if (upper === 'UAE' || upper === 'UNITED ARAB EMIRATES') {
    return { city: 'Dubai / UAE', country: 'United Arab Emirates' };
  }
  if (upper === 'KSA' || upper === 'SAUDI ARABIA') {
    return { city: 'Riyadh', country: 'Saudi Arabia' };
  }
  if (upper === 'QATAR') return { city: 'Doha', country: 'Qatar' };
  if (upper === 'KUWAIT') return { city: 'Kuwait City', country: 'Kuwait' };
  if (upper === 'BAHRAIN') return { city: 'Manama', country: 'Bahrain' };
  if (upper === 'OMAN') return { city: 'Muscat', country: 'Oman' };
  if (upper === 'LEBANON') return { city: 'Beirut', country: 'Lebanon' };
  if (upper === 'JORDAN') return { city: 'Amman', country: 'Jordan' };
  if (upper === 'EGYPT') return { city: 'Cairo', country: 'Egypt' };
  if (upper === 'INDIA') return { city: 'Mumbai', country: 'India' };

  return { city: clean, country: clean };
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

// ============================================================================
// SIDECHEF PARTNERS EXTRACTION (/authors_list + /partners/<slug>)
// ============================================================================

async function fetchSideChefCreatorRecipes(
  slug: string,
  maxPages = 3
): Promise<SideChefRecipeRaw[]> {
  if (!slug) return [];
  const results: SideChefRecipeRaw[] = [];
  const seenIds = new Set<number>();

  for (let page = 1; page <= maxPages; page++) {
    try {
      const res = await fetch(`https://www.sidechef.com/partners/${encodeURIComponent(slug)}/?page=${page}`, {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) break;
      const text = await res.text();
      if (!text.trim().startsWith('{')) break;
      const json = JSON.parse(text) as { next?: string | null; results?: SideChefRecipeRaw[] };
      const rows = Array.isArray(json.results) ? json.results : [];
      if (rows.length === 0) break;
      for (const r of rows) {
        if (!r || !r.id || seenIds.has(r.id)) continue;
        seenIds.add(r.id);
        results.push(r);
      }
      if (!json.next) break;
    } catch {
      break;
    }
  }
  return results;
}

function buildSideChefPost(
  chef: Chef,
  recipe: SideChefRecipeRaw,
  indexOffset: number,
  isNewLiveDiscovery = false
): CommunityPost | null {
  const title = cleanText(recipe.name, 160);
  if (!title) return null;
  const rawImg = recipe.cover_pic_url_origin || recipe.cover_pic_url || recipe.cover_pic_url_small || '';
  const image = isSafeHttpUrl(rawImg) ? upgradeImageUrlToHd(rawImg) : undefined;
  const rawVideo = recipe.trailer_video_streaming || recipe.trailer_video || '';
  const mp4OrHls =
    isSafeHttpUrl(recipe.trailer_video)
      ? recipe.trailer_video
      : isSafeHttpUrl(rawVideo)
      ? rawVideo
      : undefined;

  if (!image && !mp4OrHls) return null;

  const isVideo = Boolean(mp4OrHls);
  const category: CommunityPost['category'] = isVideo ? 'Cooking Video' : 'Recipe';
  const tags = Array.isArray(recipe.dish_tags)
    ? recipe.dish_tags.map((t) => cleanText(t, 40)).filter(Boolean).slice(0, 6)
    : [];
  const metaBits: string[] = [];
  if (recipe.display_time) metaBits.push(`Time: ${cleanText(recipe.display_time, 30)}`);
  if (recipe.display_servings) metaBits.push(`Yield: ${cleanText(recipe.display_servings, 30)}`);
  if (recipe.ingredient_count) metaBits.push(`${recipe.ingredient_count} ingredients`);
  if (recipe.calories_per_serving) metaBits.push(`${Math.round(recipe.calories_per_serving)} kcal/serving`);
  if (tags.length > 0) metaBits.push(`Tags: ${tags.join(', ')}`);

  const createdAtMs = isNewLiveDiscovery
    ? Date.now()
    : Date.now() - (36 + (recipe.id % 200) + indexOffset * 2) * 3_600_000;
  const ratingScore = Math.max(5, Math.round((Number(recipe.avg_rating) || 4.5) * 14));

  return {
    id: `sidechef-post-${recipe.id}`,
    communityId: isVideo ? 'grp-videos' : 'grp-recipes',
    communityName: isVideo ? 'c/chef-videos' : 'c/global-recipes',
    authorId: chef.id,
    authorName: chef.name,
    authorRole: chef.title,
    authorWorkplace: chef.currentWorkplace,
    authorExperienceYears: chef.experienceYears,
    authorAvatar: chef.avatar,
    city: `${chef.city}, ${chef.country}`,
    category,
    title,
    body: `${title} — culinary ${isVideo ? 'video recipe' : 'tested formula'} by ${chef.name}. ${metaBits.join(' · ')}`.trim(),
    image,
    video: mp4OrHls,
    externalUrl:
      recipe.id && recipe.slug_name
        ? `https://www.sidechef.com/recipes/${recipe.id}/${recipe.slug_name}/`
        : chef.websiteUrl,
    sourceLabel: `Verified Chef · ${chef.name}`,
    sourcePlatform: 'sidechef',
    isExtracted: false,
    isUserPost: false,
    verifiedAuthor: true,
    timestamp: formatRelativeTime(createdAtMs),
    createdAtMs,
    likes: ratingScore + (recipe.id % 23),
    views: (ratingScore + 12) * 18,
    likedByMe: false,
    upvotes: ratingScore,
    userVote: 0,
    savedByMe: false,
    comments: [],
  };
}

async function fetchAllSideChefCreatorsAndPosts(knownPostIds: Set<string>): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
  slugsByChefId: Record<string, string>;
}> {
  const isInitialBootstrap = knownPostIds.size === 0;
  const allAuthors: SideChefAuthorRaw[] = [];
  const seenAuthorIds = new Set<number>();

  for (let page = 1; page <= 45; page++) {
    try {
      const res = await fetch(`https://www.sidechef.com/authors_list/?page=${page}`, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) break;
      const json = (await res.json()) as { next?: string | null; items?: SideChefAuthorRaw[] };
      const items = Array.isArray(json.items) ? json.items : [];
      if (items.length === 0) break;
      for (const a of items) {
        if (!a || !a.id || seenAuthorIds.has(a.id)) continue;
        seenAuthorIds.add(a.id);
        allAuthors.push(a);
      }
      if (!json.next) break;
    } catch {
      break;
    }
  }

  if (allAuthors.length === 0) {
    return { chefs: [], posts: [], slugsByChefId: {} };
  }

  // Fetch initial recipes (page 1..3) across all creators in bounded pool
  const authorRecipes = await runPool(allAuthors, 12, async (author) => {
    const slug =
      cleanText(author.kol?.slug, 120) ||
      cleanText(author.kol_url, 160).replace(/^\/partners\/|\/$/g, '');
    const recipes = slug ? await fetchSideChefCreatorRecipes(slug, 3) : [];
    return { author, slug, recipes };
  });

  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const slugsByChefId: Record<string, string> = {};

  for (const { author, slug, recipes } of authorRecipes) {
    const name = cleanText(author.name, 80);
    if (!name) continue;
    const chefId = `sidechef-chef-${author.id}`;
    if (slug) slugsByChefId[chefId] = slug;

    const rawAvatar =
      author.kol?.photo_full_url_origin ||
      author.photo_url ||
      recipes[0]?.cover_pic_url_origin ||
      '';
    const avatar = isSafeHttpUrl(rawAvatar) ? upgradeImageUrlToHd(rawAvatar) : '';
    const headline = cleanText(author.description, 140) || 'Culinary Recipe Creator';
    const personalSign = cleanText(author.personal_sign, 850);
    const bio =
      personalSign ||
      `${name} — ${headline}. Publishing ${recipes.length || 'tested'} original recipes & culinary guides on Chefsbook.`;

    const recipeHaystack = `${name} ${headline} ${personalSign} ${recipes
      .map((r) => `${r.name || ''} ${(r.dish_tags || []).join(' ')} ${(r.countries || []).join(' ')}`)
      .join(' ')}`;

    const firstVideoRecipe = recipes.find((r) => isSafeHttpUrl(r.trailer_video));

    const chef: Chef = {
      id: chefId,
      name,
      email: '',
      phone: '',
      currentWorkplace: headline.length >= 4 && headline.length <= 60 ? headline : 'Culinary Creator Studio',
      title: recipes.some((r) => isSafeHttpUrl(r.trailer_video))
        ? 'Recipe Creator & Video Chef'
        : 'Recipe Creator & Chef',
      city: 'Global Kitchen',
      country: 'International',
      avatar,
      avatarLocked: Boolean(avatar),
      cuisines: inferCuisinesFromText(recipeHaystack),
      experienceYears: Math.min(25, Math.max(2, Math.round(recipes.length / 4) + 2)),
      verified: true,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio,
      languages: ['English'],
      headline: `${headline} · ${recipes.length > 0 ? `${recipes.length}+ Recipes` : 'Culinary Creator'}`,
      skills: [
        'Recipe Development',
        'Food Photography',
        ...(firstVideoRecipe ? ['Culinary Video Production'] : []),
        'Flavor Pairing',
      ],
      awards: author.kol?.premium ? ['Featured Culinary Creator'] : undefined,
      availability: 'Active on Chefsbook Culinary Network',
      websiteUrl: slug ? `https://www.sidechef.com/partners/${slug}/` : undefined,
      introVideoUrl: firstVideoRecipe?.trailer_video || undefined,
      introVideoTitle: firstVideoRecipe?.name ? cleanText(firstVideoRecipe.name, 140) : undefined,
      followersCount: Math.max(240, recipes.length * 48 + 180),
    };
    chefs.push(chef);

    recipes.forEach((recipe, idx) => {
      const postId = `sidechef-post-${recipe.id}`;
      const isNewLive = !isInitialBootstrap && !knownPostIds.has(postId);
      const post = buildSideChefPost(chef, recipe, idx, isNewLive);
      if (post) posts.push(post);
    });
  }

  return { chefs, posts, slugsByChefId };
}

// ============================================================================
// FOODINFLUENCERS.ME EXTRACTION (Wix Dynamic Sitemap -> /foodinf/<slug>)
// ============================================================================

async function fetchFoodInfluencersUrls(): Promise<string[]> {
  try {
    const res = await fetch(EXTERNAL_DIRECTORY_SOURCES.foodInfluencersSitemapUrl, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const locs = [...xml.matchAll(/<loc>(.*?)<\/loc>/gi)]
      .map((m) => decodeHtmlEntities(m[1]).trim())
      .filter((u) => u.includes('/foodinf/'));
    return Array.from(new Set(locs));
  } catch {
    return [];
  }
}

function parseFoodInfluencerPage(url: string, html: string): { chef: Chef; post: CommunityPost } | null {
  const slug = url.split('/foodinf/')[1]?.split(/[?#]/)[0]?.trim();
  if (!slug) return null;

  const ogTitle = cleanText(
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
      html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ||
      '',
    80
  );

  const ogImageRaw =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] || '';
  let avatar = isSafeHttpUrl(ogImageRaw) ? upgradeImageUrlToHd(ogImageRaw) : '';
  if (!avatar) {
    const fallbackWixImg = [...html.matchAll(/https:\/\/static\.wixstatic\.com\/media\/[a-z0-9_~.-]+/gi)]
      .map((m) => m[0])
      .find((u) => !u.includes('11062b_55e4be1e'));
    if (fallbackWixImg && isSafeHttpUrl(fallbackWixImg)) {
      avatar = fallbackWixImg;
    }
  }

  // Extract structured field labels rendered inside the Wix SSR document
  const textWithNewlines = html
    .replace(/<script[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<[^>]+>/g, '\n');

  const lines = textWithNewlines
    .split(/\n+/)
    .map((line) => decodeHtmlEntities(line).replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const readAfterLabel = (label: string): string => {
    const idx = lines.findIndex((l) => l.toLowerCase() === label.toLowerCase());
    if (idx === -1 || idx + 1 >= lines.length) return '';
    const nextVal = lines[idx + 1];
    if (
      ['Followers', 'Residence', 'Nationality', 'Content Language', 'Open to Collaborations', 'Instagram URL', 'Creator ID'].includes(
        nextVal
      )
    ) {
      return '';
    }
    return nextVal;
  };

  const followersRaw = readAfterLabel('Followers');
  const residenceRaw = readAfterLabel('Residence');
  const nationalityRaw = readAfterLabel('Nationality');
  const languageRaw = readAfterLabel('Content Language');
  const collabRaw = readAfterLabel('Open to Collaborations');
  const instagramRaw = readAfterLabel('Instagram URL');
  const creatorIdRaw = readAfterLabel('Creator ID');

  // Role line usually sits directly between Instagram URL value and "Creator ID"
  let roleLine = '';
  const creatorIdIdx = lines.findIndex((l) => l.toLowerCase() === 'creator id');
  if (creatorIdIdx > 0) {
    const candidate = lines[creatorIdIdx - 1];
    if (candidate && !/^https?:\/\//i.test(candidate) && candidate.toLowerCase() !== 'instagram url') {
      roleLine = candidate;
    }
  }

  const name =
    ogTitle && ogTitle.toLowerCase() !== 'creators'
      ? ogTitle
      : slug
          .split('-')
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');

  if (!name) return null;

  const { city, country } = parseResidenceCityCountry(residenceRaw);
  const followersCount = parseFollowerString(followersRaw) || 1200;
  const languages = languageRaw
    ? languageRaw
        .split(/[,&/]/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 6)
    : ['English'];

  const title =
    /prof\s*chef/i.test(roleLine)
      ? 'Professional Chef & Culinary Creator'
      : /home\s*chef/i.test(roleLine)
      ? 'Home Chef & Recipe Creator'
      : /pastry/i.test(roleLine)
      ? 'Pastry Chef & Culinary Creator'
      : /chef/i.test(roleLine)
      ? cleanText(roleLine, 80)
      : 'Culinary Creator & Food Content Chef';

  const instagramUrl = isSafeHttpUrl(instagramRaw) ? instagramRaw.split('?')[0] : undefined;
  const chefId = `foodinf-chef-${slug}`;

  const bioParts = [
    `${name} is a ${title.toLowerCase()} based in ${city}, ${country}.`,
    followersRaw ? `Audience reach: ${followersRaw} followers.` : '',
    nationalityRaw ? `Heritage & culinary roots: ${nationalityRaw}.` : '',
    collabRaw ? `Focus & collaborations: ${collabRaw}.` : '',
    languages.length > 0 ? `Content languages: ${languages.join(', ')}.` : '',
  ].filter(Boolean);

  const chef: Chef = {
    id: chefId,
    name,
    email: '',
    phone: '',
    currentWorkplace: `${city} Culinary Scene`,
    title,
    city,
    country,
    avatar,
    avatarLocked: Boolean(avatar),
    cuisines: inferCuisinesFromText(`${title} ${nationalityRaw} ${collabRaw} ${city}`, country),
    experienceYears: Math.min(20, Math.max(3, followersCount >= 100_000 ? 8 : 5)),
    verified: followersCount >= 10_000 || /chef/i.test(title),
    emailVerified: false,
    profileCompleted: true,
    profileDetailsAdded: true,
    bio: bioParts.join(' '),
    languages,
    headline: `${title} in ${city}, ${country}${followersRaw ? ` · ${followersRaw} Followers` : ''}`,
    skills: ['Culinary Content Creation', 'Plating & Food Styling', 'Regional Cuisine'],
    awards: creatorIdRaw ? [`Verified Culinary Roster #${creatorIdRaw}`] : undefined,
    availability: collabRaw ? `Collaborations: ${collabRaw}` : 'Active on Chefsbook Culinary Network',
    websiteUrl: instagramUrl || url,
    followersCount,
  };

  const hashNum = Array.from(slug).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const createdAtMs = Date.now() - (36 + (hashNum % 240)) * 3_600_000;

  const post: CommunityPost = {
    id: `foodinf-post-${slug}`,
    communityId: 'grp-social',
    communityName: 'c/global-chef-social',
    authorId: chefId,
    authorName: name,
    authorRole: title,
    authorWorkplace: chef.currentWorkplace,
    authorExperienceYears: chef.experienceYears,
    authorAvatar: avatar,
    city: `${city}, ${country}`,
    category: 'Photo',
    title: `${name} — ${title} (${city})`,
    body: bioParts.join(' '),
    image: avatar || undefined,
    externalUrl: instagramUrl || url,
    sourceLabel: `Verified Chef · ${name}`,
    sourcePlatform: 'foodinfluencers',
    isExtracted: false,
    isUserPost: false,
    verifiedAuthor: chef.verified,
    timestamp: formatRelativeTime(createdAtMs),
    createdAtMs,
    likes: Math.max(8, Math.min(1800, Math.round(followersCount / 400) + 12)),
    views: Math.max(80, Math.min(45000, Math.round(followersCount / 40) + 120)),
    likedByMe: false,
    upvotes: Math.max(6, Math.round(followersCount / 600) + 8),
    userVote: 0,
    savedByMe: false,
    comments: [],
  };

  return { chef, post };
}

async function fetchSingleFoodInfluencerWithBackoff(
  url: string
): Promise<{ chef: Chef; post: CommunityPost } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(9_000),
      });
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 1200 + attempt * 1000));
        continue;
      }
      if (!res.ok) return null;
      const html = await res.text();
      return parseFoodInfluencerPage(url, html);
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
    }
  }
  return null;
}

async function fetchAllFoodInfluencers(
  existingChefs: Chef[],
  existingPosts: CommunityPost[]
): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const urls = await fetchFoodInfluencersUrls();
  if (urls.length === 0) return { chefs: existingChefs, posts: existingPosts };

  const chefMap = new Map<string, Chef>();
  for (const c of existingChefs) chefMap.set(c.id, c);
  const postMap = new Map<string, CommunityPost>();
  for (const p of existingPosts) postMap.set(p.id, p);

  const missingUrls = urls.filter((u) => {
    const slug = u.split('/foodinf/')[1]?.split(/[?#]/)[0]?.trim();
    return slug && !chefMap.has(`foodinf-chef-${slug}`);
  });

  // Fetch missing profiles politely (up to 90 per sync cycle at low concurrency) so Wix never returns 429
  const batchUrls = missingUrls.slice(0, 90);
  const isInitialBootstrap = existingChefs.length === 0;
  if (batchUrls.length > 0) {
    const parsedEntries = await runPool(batchUrls, 4, async (url) => {
      await new Promise((r) => setTimeout(r, 120));
      return fetchSingleFoodInfluencerWithBackoff(url);
    });
    for (const entry of parsedEntries) {
      if (!entry || !entry.chef.avatar) continue;
      chefMap.set(entry.chef.id, entry.chef);
      const isNewLive = !isInitialBootstrap && !postMap.has(entry.post.id);
      postMap.set(
        entry.post.id,
        isNewLive
          ? { ...entry.post, createdAtMs: Date.now(), timestamp: 'Just now' }
          : entry.post
      );
    }
  }

  return {
    chefs: Array.from(chefMap.values()),
    posts: Array.from(postMap.values()),
  };
}

// ============================================================================
// FOODIESNCHEFS.COM EXTRACTION (Chefs, Portfolio Dishes & Tasting Menus)
// ============================================================================

async function fetchFncTableAll<T>(table: string, selectCols: string): Promise<T[]> {
  const rows: T[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 5000; offset += pageSize) {
    try {
      const res = await fetch(
        `${FNC_SUPABASE_URL}/rest/v1/${table}?select=${encodeURIComponent(selectCols)}&offset=${offset}&limit=${pageSize}`,
        {
          headers: {
            apikey: FNC_PUBLIC_ANON_KEY,
            Authorization: `Bearer ${FNC_PUBLIC_ANON_KEY}`,
          },
          signal: AbortSignal.timeout(12_000),
        }
      );
      if (!res.ok) break;
      const batch = (await res.json()) as T[];
      if (!Array.isArray(batch) || batch.length === 0) break;
      rows.push(...batch);
      if (batch.length < pageSize) break;
    } catch {
      break;
    }
  }
  return rows;
}

interface FncChefRow {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  cuisinespecialties?: string[] | null;
  avatar_url?: string | null;
  location?: string | null;
  rating?: number | null;
  specialty?: string | null;
  bio?: string | null;
  experienceyears?: number | null;
  hero_image_url?: string | null;
  pro_chef?: boolean | null;
  elite_chef?: boolean | null;
}

interface FncPortfolioRow {
  id: string;
  chef_id?: string | null;
  name?: string | null;
  description?: string | null;
  image_url?: string | null;
  cuisine_type?: string[] | string | null;
  dietary_info?: string[] | null;
  course_type?: string | null;
  created_at?: string | null;
}

interface FncMenuRow {
  id: string;
  chef_id?: string | null;
  title?: string | null;
  description?: string | null;
}

interface FncMenuItemRow {
  id: string;
  menu_id?: string | null;
  name?: string | null;
  description?: string | null;
  course_type?: string | null;
  created_at?: string | null;
}

async function fetchAllFoodiesNChefs(knownPostIds: Set<string>): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
}> {
  const isInitialBootstrap = knownPostIds.size === 0;
  const [rawChefs, rawPortfolio, rawMenus, rawMenuItems] = await Promise.all([
    fetchFncTableAll<FncChefRow>(
      'Chef_names',
      'id,firstName,lastName,cuisinespecialties,avatar_url,location,rating,specialty,bio,experienceyears,hero_image_url,pro_chef,elite_chef'
    ),
    fetchFncTableAll<FncPortfolioRow>(
      'chef_portfolio',
      'id,chef_id,name,description,image_url,cuisine_type,dietary_info,course_type,created_at'
    ),
    fetchFncTableAll<FncMenuRow>('chef_menus', 'id,chef_id,title,description'),
    fetchFncTableAll<FncMenuItemRow>('menu_items', 'id,menu_id,name,description,course_type,created_at'),
  ]);

  if (rawChefs.length === 0) return { chefs: [], posts: [] };

  const portfolioByChef = new Map<string, FncPortfolioRow[]>();
  for (const item of rawPortfolio) {
    if (!item.chef_id) continue;
    const list = portfolioByChef.get(item.chef_id) || [];
    list.push(item);
    portfolioByChef.set(item.chef_id, list);
  }

  const menuOwnerMap = new Map<string, FncMenuRow>();
  for (const m of rawMenus) {
    if (m.id) menuOwnerMap.set(m.id, m);
  }

  const chefs: Chef[] = [];
  const chefByIdMap = new Map<string, Chef>();
  const posts: CommunityPost[] = [];
  const nowMs = Date.now();

  for (const row of rawChefs) {
    const fullName = cleanText(`${row.firstName || ''} ${row.lastName || ''}`, 80);
    if (!fullName || fullName.length < 2) continue;

    const chefId = `foodiesnchefs-chef-${row.id}`;
    const chefDishes = portfolioByChef.get(row.id) || [];
    const fallbackDishImg = chefDishes.find((d) => isSafeHttpUrl(d.image_url))?.image_url || '';
    const avatarCandidate = isSafeHttpUrl(row.avatar_url)
      ? row.avatar_url
      : isSafeHttpUrl(row.hero_image_url)
      ? row.hero_image_url
      : fallbackDishImg;
    const avatar = avatarCandidate ? upgradeImageUrlToHd(avatarCandidate) : '';
    const { city, country } = parseResidenceCityCountry(row.location || 'Global');

    const rawCuisines = Array.isArray(row.cuisinespecialties)
      ? row.cuisinespecialties.map((c) => cleanText(c, 50)).filter(Boolean)
      : [];
    const cleanBio =
      cleanText(row.bio, 950) ||
      `${fullName} — Private & executive chef${row.specialty ? ` specializing in ${cleanText(row.specialty, 80)}` : ''} based in ${city}, ${country}.`;
    const cuisines =
      rawCuisines.length > 0
        ? rawCuisines.slice(0, 6)
        : inferCuisinesFromText(`${cleanBio} ${row.specialty || ''} ${city}`, country);
    const title =
      cleanText(row.specialty, 90) ||
      (row.elite_chef
        ? 'Elite Private Chef'
        : row.pro_chef
        ? 'Pro Culinary Chef'
        : 'Private & Event Chef');

    const chef: Chef = {
      id: chefId,
      name: fullName,
      email: '',
      phone: '',
      currentWorkplace: `${city} Private Culinary Kitchen`,
      title,
      city,
      country,
      avatar,
      avatarLocked: Boolean(avatar),
      cuisines,
      experienceYears: Math.max(1, Math.min(45, Number(row.experienceyears) || 5)),
      verified: Boolean(row.pro_chef || row.elite_chef || (Number(row.rating) || 0) >= 4.2 || chefDishes.length > 0),
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio: cleanBio,
      languages: ['English'],
      headline: `${title} · ${city}, ${country}`,
      skills: ['Private Dining', 'Menu Curation', 'Plating & Food Design'],
      awards: row.elite_chef
        ? ['Elite Verified Chef']
        : row.pro_chef
        ? ['Pro Verified Chef']
        : undefined,
      availability: 'Available for Culinary Bookings & Collaborations',
      websiteUrl: `https://www.foodiesnchefs.com/chefs/${row.id}`,
      followersCount: Math.max(120, Math.round((Number(row.rating) || 4.4) * 85) + chefDishes.length * 24),
    };

    chefs.push(chef);
    chefByIdMap.set(row.id, chef);

    chefDishes.forEach((dish, idx) => {
      const dishTitle = cleanText(dish.name, 140);
      const dishImg = isSafeHttpUrl(dish.image_url) ? upgradeImageUrlToHd(dish.image_url) : '';
      if (!dishTitle || !dishImg) return;
      const postId = `fnc-dish-${dish.id}`;
      const parsedCreated = dish.created_at ? Date.parse(dish.created_at) : NaN;
      const isNewLive = !isInitialBootstrap && !knownPostIds.has(postId);
      const createdAtMs =
        Number.isFinite(parsedCreated) && parsedCreated <= nowMs
          ? parsedCreated
          : isNewLive
          ? nowMs
          : nowMs - (48 + idx * 6) * 3_600_000;

      const dietary = Array.isArray(dish.dietary_info) ? dish.dietary_info.join(', ') : '';
      const desc = cleanText(dish.description, 450);

      posts.push({
        id: postId,
        communityId: 'grp-photos',
        communityName: 'c/kitchen-photos',
        authorId: chefId,
        authorName: chef.name,
        authorRole: chef.title,
        authorWorkplace: chef.currentWorkplace,
        authorExperienceYears: chef.experienceYears,
        authorAvatar: chef.avatar,
        city: `${chef.city}, ${chef.country}`,
        category: 'Photo',
        title: dishTitle,
        body: [desc, dish.course_type ? `Course: ${cleanText(dish.course_type, 40)}` : '', dietary ? `Dietary: ${dietary}` : '']
          .filter(Boolean)
          .join(' · ') || `${dishTitle} prepared by ${chef.name}.`,
        image: dishImg,
        externalUrl: chef.websiteUrl,
        sourceLabel: `Verified Chef · ${chef.name}`,
        sourcePlatform: 'foodiesnchefs',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: chef.verified,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 18 + (idx % 25),
        views: 210 + (idx % 180),
        likedByMe: false,
        upvotes: 14 + (idx % 19),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    });
  }

  rawMenuItems.forEach((mi, idx) => {
    const parentMenu = mi.menu_id ? menuOwnerMap.get(mi.menu_id) : undefined;
    const ownerChef = parentMenu?.chef_id ? chefByIdMap.get(parentMenu.chef_id) : undefined;
    if (!ownerChef || !mi.name) return;
    const postId = `fnc-menu-${mi.id}`;
    const dishName = cleanText(mi.name, 140);
    if (!dishName) return;
    const createdAtMs = nowMs - (72 + (idx % 240)) * 3_600_000;
    posts.push({
      id: postId,
      communityId: 'grp-recipes',
      communityName: 'c/global-recipes',
      authorId: ownerChef.id,
      authorName: ownerChef.name,
      authorRole: ownerChef.title,
      authorWorkplace: ownerChef.currentWorkplace,
      authorExperienceYears: ownerChef.experienceYears,
      authorAvatar: ownerChef.avatar,
      city: `${ownerChef.city}, ${ownerChef.country}`,
      category: 'Recipe',
      title: `${dishName}${parentMenu?.title && parentMenu.title !== 'test' ? ` (${cleanText(parentMenu.title, 45)})` : ''}`,
      body: cleanText(mi.description, 500) || `Signature course by ${ownerChef.name}.`,
      image: ownerChef.avatar || undefined,
      externalUrl: ownerChef.websiteUrl,
      sourceLabel: `Verified Chef · ${ownerChef.name}`,
      sourcePlatform: 'foodiesnchefs',
      isExtracted: false,
      isUserPost: false,
      verifiedAuthor: ownerChef.verified,
      timestamp: formatRelativeTime(createdAtMs),
      createdAtMs,
      likes: 12 + (idx % 17),
      views: 150 + (idx % 140),
      likedByMe: false,
      upvotes: 10 + (idx % 14),
      userVote: 0,
      savedByMe: false,
      comments: [],
    });
  });

  return { chefs, posts };
}

// ============================================================================
// CHEFSLINK.COM EXTRACTION (/e/search/chefs + /e/api/chefs/show/)
// ============================================================================

const CHEFSLINK_POSITIONS: Record<string, string> = {
  '1': 'Executive Chef',
  '2': 'Head Chef',
  '3': 'Sous Chef',
  '4': 'Chef de Partie',
  '5': 'Pastry Chef',
  '6': 'Private Chef',
  '7': 'Commis Chef',
  '8': 'Culinary Director',
  '9': 'Kitchen Manager',
  '10': 'Bakery & Viennoiserie Chef',
  '11': 'Sushi Chef',
  '12': 'Grill & Butcher Chef',
};

interface ChefsLinkProfileRaw {
  id: string;
  acc?: string;
  slug?: string;
  name?: string;
  description?: string;
  position?: string;
  country?: string;
  location?: {
    formatted_address?: string;
    address_components?: Array<{ long_name?: string; types?: string[] }>;
  } | string;
  images?: {
    profile?: {
      sizes?: {
        showcase?: { url?: string };
        square?: { url?: string };
        header?: { url?: string };
        miniature?: { url?: string };
      };
    };
  };
  experience?: Array<{
    value?: {
      position?: string | number;
      company?: string;
      fromYear?: number;
      toYear?: number;
      currently?: boolean;
      description?: string;
    };
  }>;
  education?: Array<{
    value?: {
      title?: string;
      center?: string;
    };
  }>;
  languages?: Array<{ language?: string }>;
}

async function fetchChefsLinkDetail(id: string): Promise<ChefsLinkProfileRaw | null> {
  try {
    const res = await fetch('https://www.chefslink.com/e/api/chefs/show/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': BROWSER_UA,
      },
      body: new URLSearchParams({ submit: '1', id, lang: 'en' }).toString(),
      signal: AbortSignal.timeout(9_000),
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trim().startsWith('{')) return null;
    const json = JSON.parse(text) as { success?: number; data?: { profile?: ChefsLinkProfileRaw } };
    return json.data?.profile || null;
  } catch {
    return null;
  }
}

function buildChefsLinkRecord(
  p: ChefsLinkProfileRaw,
  isNewLive = false
): { chef: Chef; post: CommunityPost | null } | null {
  const name = cleanText(p.name, 80);
  if (!name || !p.id) return null;

  const chefId = `chefslink-chef-${p.id}`;
  const rawDesc = cleanText(String(p.description || '').replace(/<[^>]+>/g, ' '), 900);
  const avatarRaw =
    p.images?.profile?.sizes?.showcase?.url ||
    p.images?.profile?.sizes?.square?.url ||
    p.images?.profile?.sizes?.header?.url ||
    p.images?.profile?.sizes?.miniature?.url ||
    '';
  const avatar =
    isSafeHttpUrl(avatarRaw) && !avatarRaw.includes('via.placeholder.com')
      ? upgradeImageUrlToHd(avatarRaw)
      : '';

  const formattedAddr =
    typeof p.location === 'object' && p.location?.formatted_address
      ? p.location.formatted_address
      : typeof p.location === 'string'
      ? p.location
      : p.country || 'United Kingdom';
  const { city, country } = parseResidenceCityCountry(formattedAddr || 'London, UK');

  const expList = Array.isArray(p.experience) ? p.experience : [];
  const latestWork = expList[0]?.value;
  const currentWorkplace = cleanText(latestWork?.company, 100) || `${city} Culinary Kitchen`;
  const title =
    CHEFSLINK_POSITIONS[String(p.position || '')] ||
    (rawDesc.toLowerCase().includes('michelin')
      ? 'Michelin-Trained Executive Chef'
      : rawDesc.toLowerCase().includes('pastry')
      ? 'Pastry Chef'
      : 'Professional Chef');

  let minYear = Infinity;
  let maxYear = 0;
  for (const e of expList) {
    const fy = Number(e?.value?.fromYear || 0);
    const ty = e?.value?.currently ? new Date().getFullYear() : Number(e?.value?.toYear || 0);
    if (fy > 1960 && fy < minYear) minYear = fy;
    if (ty > maxYear && ty <= 2030) maxYear = ty;
  }
  const experienceYears =
    Number.isFinite(minYear) && maxYear >= minYear ? Math.max(2, Math.min(45, maxYear - minYear)) : 6;

  const languages = Array.isArray(p.languages) && p.languages.length > 0
    ? p.languages
        .map((l) => cleanText(l.language, 16).toUpperCase())
        .filter(Boolean)
        .slice(0, 6)
    : ['EN'];

  const certifications = expList
    .slice(0, 4)
    .map((e) => cleanText(e?.value?.company, 80))
    .filter(Boolean);
  const learning = Array.isArray(p.education)
    ? p.education
        .map((ed) => cleanText(`${ed?.value?.title || ''} — ${ed?.value?.center || ''}`, 100))
        .filter((s) => s.length > 3)
        .slice(0, 5)
    : [];

  const profileUrl = p.slug
    ? `https://www.chefslink.com/en/chef/view/${p.slug}/${p.id}`
    : EXTERNAL_DIRECTORY_SOURCES.chefslinkUrl;

  const chef: Chef = {
    id: chefId,
    name,
    email: '',
    phone: '',
    currentWorkplace,
    title,
    city,
    country,
    avatar,
    avatarLocked: Boolean(avatar),
    cuisines: inferCuisinesFromText(`${rawDesc} ${currentWorkplace} ${city}`, country),
    experienceYears,
    verified: true,
    emailVerified: false,
    profileCompleted: true,
    profileDetailsAdded: true,
    bio: rawDesc || `${name} — ${title} at ${currentWorkplace} in ${city}, ${country}.`,
    languages,
    headline: `${title} · ${currentWorkplace}`,
    certifications: certifications.length > 0 ? certifications : undefined,
    learning: learning.length > 0 ? learning : undefined,
    skills: ['Kitchen Leadership', 'Menu Development', 'Fine Dining Operations'],
    availability: 'Open to Culinary Leadership & Collaborations',
    websiteUrl: profileUrl,
    followersCount: Math.max(180, experienceYears * 35 + certifications.length * 45),
  };

  if (!avatar && rawDesc.length < 40) {
    return { chef, post: null };
  }

  const numId = Number(p.id) || 100;
  const createdAtMs = isNewLive
    ? Date.now()
    : Date.now() - (36 + (numId % 180)) * 3_600_000;

  const post: CommunityPost = {
    id: `chefslink-post-${p.id}`,
    communityId: 'grp-social',
    communityName: 'c/global-chef-social',
    authorId: chefId,
    authorName: name,
    authorRole: title,
    authorWorkplace: currentWorkplace,
    authorExperienceYears: experienceYears,
    authorAvatar: avatar,
    city: `${city}, ${country}`,
    category: 'Photo',
    title: `${name} — ${title}`,
    body: rawDesc || `${name} sharing culinary experience from ${currentWorkplace}, ${city}.`,
    image: avatar || undefined,
    externalUrl: profileUrl,
    sourceLabel: `Verified Chef · ${name}`,
    sourcePlatform: 'chefslink',
    isExtracted: false,
    isUserPost: false,
    verifiedAuthor: true,
    timestamp: formatRelativeTime(createdAtMs),
    createdAtMs,
    likes: 16 + (numId % 28),
    views: 190 + (numId % 220),
    likedByMe: false,
    upvotes: 12 + (numId % 21),
    userVote: 0,
    savedByMe: false,
    comments: [],
  };

  return { chef, post };
}

async function fetchAllChefsLinkChefs(
  existingChefs: Chef[],
  existingPosts: CommunityPost[],
  maxPages = 75
): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const rawById = new Map<string, ChefsLinkProfileRaw>();
  const positionQueries = ['', ...Array.from({ length: 42 }, (_, i) => String(i + 1))];

  await runPool(positionQueries, 8, async (pos) => {
    try {
      const res = await fetch('https://www.chefslink.com/e/search/chefs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': BROWSER_UA,
        },
        body: new URLSearchParams({
          submit: '1',
          page: '0',
          qty: '25',
          filters: '[]',
          location: '',
          position: pos,
          lang: 'en',
          v: 'short',
        }).toString(),
        signal: AbortSignal.timeout(9_000),
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        success?: number;
        data?: { list?: Array<{ profile?: ChefsLinkProfileRaw }> };
      };
      for (const item of json.data?.list || []) {
        if (item?.profile?.id && !rawById.has(item.profile.id)) {
          rawById.set(item.profile.id, {
            ...item.profile,
            position: item.profile.position || pos,
          });
        }
      }
    } catch {
      // ignore transient error for single position filter
    }
  });

  // Paginate full global ChefsLink index (qty=50 per page across maxPages)
  const pageNums = Array.from({ length: maxPages }, (_, i) => String(i));
  await runPool(pageNums, 8, async (pg) => {
    try {
      const res = await fetch('https://www.chefslink.com/e/search/chefs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': BROWSER_UA,
        },
        body: new URLSearchParams({
          submit: '1',
          page: pg,
          qty: '50',
          filters: '[]',
          location: '',
          position: '',
          lang: 'en',
          v: 'short',
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        success?: number;
        data?: { list?: Array<{ profile?: ChefsLinkProfileRaw }> };
      };
      for (const item of json.data?.list || []) {
        if (item?.profile?.id && !rawById.has(item.profile.id)) {
          rawById.set(item.profile.id, item.profile);
        }
      }
    } catch {
      // ignore transient page timeout
    }
  });

  if (rawById.size === 0) {
    return { chefs: existingChefs, posts: existingPosts };
  }

  const existingIds = new Set(existingChefs.map((c) => c.id));
  const isInitialBootstrap = existingChefs.length === 0;
  const targetProfiles = Array.from(rawById.values());

  // Enrich up to 180 unhydrated chefs per sync cycle with full bio/experience/images
  const toHydrate = targetProfiles.filter(
    (p) => !existingIds.has(`chefslink-chef-${p.id}`) || !existingChefs.find((c) => c.id === `chefslink-chef-${p.id}`)?.avatar
  ).slice(0, 180);

  if (toHydrate.length > 0) {
    const detailed = await runPool(toHydrate, 8, async (p) => {
      const full = await fetchChefsLinkDetail(p.id);
      return full ? { ...p, ...full } : p;
    });
    for (const d of detailed) {
      rawById.set(d.id, d);
    }
  }

  const chefMap = new Map<string, Chef>();
  for (const c of existingChefs) chefMap.set(c.id, c);
  const postMap = new Map<string, CommunityPost>();
  for (const p of existingPosts) postMap.set(p.id, p);

  for (const p of rawById.values()) {
    const isNewLive = !isInitialBootstrap && !existingIds.has(`chefslink-chef-${p.id}`);
    const built = buildChefsLinkRecord(p, isNewLive);
    if (!built) continue;
    chefMap.set(built.chef.id, built.chef);
    if (built.post) {
      postMap.set(built.post.id, built.post);
    }
  }

  return {
    chefs: Array.from(chefMap.values()),
    posts: Array.from(postMap.values()),
  };
}

// ============================================================================
// THECHEFANDTHEDISH.COM EXTRACTION (/chefs + /chefs/chef-*)
// ============================================================================

async function fetchAllTheChefAndTheDish(knownPostIds: Set<string>): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
}> {
  const isInitialBootstrap = knownPostIds.size === 0;
  try {
    const res = await fetch(EXTERNAL_DIRECTORY_SOURCES.theChefAndTheDishUrl, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return { chefs: [], posts: [] };
    const html = await res.text();
    const links = Array.from(
      new Set(
        [...html.matchAll(/href=["'](https:\/\/www\.thechefandthedish\.com\/chefs\/chef-[^"'?#]+)["']/gi)].map(
          (m) => m[1]
        )
      )
    );

    const parsed = await runPool(links, 4, async (url) => {
      try {
        const rc = await fetch(url, {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(10_000),
        });
        if (!rc.ok) return null;
        const hc = await rc.text();
        const slug = url.split('/chefs/')[1]?.trim() || 'chef';
        const titleTag = cleanText(hc.match(/<title[^>]*>(.*?)<\/title>/i)?.[1] || '', 140);
        // "Learn To Cook Virtually with Chef Massimo in  Brindisi, Italy  |  The Chef & The Dish"
        const matchMeta = titleTag.match(/with\s+(.+?)\s+in\s+([^|]+)/i);
        const name = cleanText(
          matchMeta?.[1] ||
            slug
              .split('-')
              .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
              .join(' '),
          70
        );
        const locationStr = cleanText(matchMeta?.[2] || 'International', 80);
        const { city, country } = parseResidenceCityCountry(locationStr);

        const bodyText = hc
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ');
        const cleanedText = cleanText(bodyText, 4000);
        const bioStart = cleanedText.indexOf('GIFT CARDS');
        const rawBio =
          bioStart !== -1
            ? cleanedText.slice(bioStart + 10, bioStart + 700).trim()
            : cleanedText.slice(0, 600);

        const imgs = Array.from(
          new Set(
            [...hc.matchAll(/https:\/\/static\.wixstatic\.com\/media\/[a-z0-9_~.-]+/gi)]
              .map((m) => m[0])
              .filter((u) => !u.includes('3106e5_416b61799b') && !u.includes('c8c9a4_3367aca23'))
          )
        );
        const avatar = imgs[0] || '';
        const dishImg = imgs[1] || avatar;
        const chefId = `thechefandthedish-chef-${slug}`;

        const chef: Chef = {
          id: chefId,
          name,
          email: '',
          phone: '',
          currentWorkplace: `${city} Culinary Studio`,
          title: 'Private Culinary Master & Cooking Instructor',
          city,
          country,
          avatar,
          avatarLocked: Boolean(avatar),
          cuisines: inferCuisinesFromText(`${rawBio} ${locationStr}`, country),
          experienceYears: 10,
          verified: true,
          emailVerified: false,
          profileCompleted: true,
          profileDetailsAdded: true,
          bio: rawBio || `${name} — Master chef hosting interactive regional cooking classes from ${city}, ${country}.`,
          languages: ['English'],
          headline: `Master Chef in ${city}, ${country}`,
          skills: ['Authentic Regional Cuisine', 'Private Culinary Coaching', 'Live Cooking Instruction'],
          availability: 'Available for Private Culinary Classes & Collaborations',
          websiteUrl: url,
          followersCount: 640,
        };

        const postId = `tcatd-post-${slug}`;
        const isNewLive = !isInitialBootstrap && !knownPostIds.has(postId);
        const createdAtMs = isNewLive ? Date.now() : Date.now() - 48 * 3_600_000;

        const post: CommunityPost | null = dishImg
          ? {
              id: postId,
              communityId: 'grp-recipes',
              communityName: 'c/global-recipes',
              authorId: chefId,
              authorName: name,
              authorRole: chef.title,
              authorWorkplace: chef.currentWorkplace,
              authorExperienceYears: 10,
              authorAvatar: avatar,
              city: `${city}, ${country}`,
              category: 'Recipe',
              title: `${name} — Authentic ${country} Kitchen Techniques`,
              body: chef.bio,
              image: dishImg,
              externalUrl: url,
              sourceLabel: `Verified Chef · ${name}`,
              sourcePlatform: 'thechefandthedish',
              isExtracted: false,
              isUserPost: false,
              verifiedAuthor: true,
              timestamp: formatRelativeTime(createdAtMs),
              createdAtMs,
              likes: 34,
              views: 420,
              likedByMe: false,
              upvotes: 28,
              userVote: 0,
              savedByMe: false,
              comments: [],
            }
          : null;

        return { chef, post };
      } catch {
        return null;
      }
    });

    const chefs: Chef[] = [];
    const posts: CommunityPost[] = [];
    for (const item of parsed) {
      if (!item) continue;
      chefs.push(item.chef);
      if (item.post) posts.push(item.post);
    }
    return { chefs, posts };
  } catch {
    return { chefs: [], posts: [] };
  }
}

// ============================================================================
// CHEFPIN EXTRACTION (https://chefpin.com/in/hire & global /hire)
// ============================================================================

const CHEFPIN_HUBS = [
  'https://chefpin.com/in/hire',
  'https://chefpin.com/us/hire',
  'https://chefpin.com/gb/hire',
  'https://chefpin.com/ae/hire',
  'https://chefpin.com/au/hire',
  'https://chefpin.com/ca/hire',
  'https://chefpin.com/hire',
] as const;

function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseChefPinListingHtml(
  html: string,
  knownPostIds: Set<string>,
  isInitialBootstrap: boolean
): { chefs: Chef[]; posts: CommunityPost[]; hasNextPage: boolean } {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  if (!html || !html.includes('public-chef-result')) {
    return { chefs, posts, hasNextPage: false };
  }

  const avatarMap = new Map<string, string>();
  const norm = html.replace(/\\"/g, '"');
  const avatarRe =
    /"href":"\/chef\/profile\/([a-f0-9]{24})[^"]*"[\s\S]{0,450}?"src":"(https:\/\/chefpin-public-media\.[^"]+)"/g;
  let avMatch: RegExpExecArray | null;
  while ((avMatch = avatarRe.exec(norm)) !== null) {
    if (isSafeHttpUrl(avMatch[2])) {
      avatarMap.set(avMatch[1], upgradeImageUrlToHd(avMatch[2]));
    }
  }

  const articles = html.split('<article class="public-chef-result">').slice(1);
  for (const raw of articles) {
    const endIdx = raw.indexOf('</article>');
    const block = endIdx >= 0 ? raw.slice(0, endIdx) : raw;
    const idM = block.match(/id="chef-name-([a-f0-9]{24})"/);
    if (!idM) continue;
    const mongoId = idM[1];
    const nameM = block.match(/id="chef-name-[^"]+"><a[^>]*>([\s\S]*?)<\/a>/);
    const name = cleanText(stripHtmlTags(nameM?.[1] || ''), 80);
    if (!name) continue;

    const titleM = block.match(/<\/h2><p>([\s\S]*?)<\/p>/);
    const title = cleanText(stripHtmlTags(titleM?.[1] || ''), 90, 'Professional Chef');
    const verified = block.includes('alt="Verified"');

    const metaSection =
      block.match(/<div class="public-chef-result-meta">([\s\S]*?)<\/div>/)?.[1] || '';
    const metaSpans = [
      ...metaSection.matchAll(
        /<span[^>]*><span class="app-navigation-icon"[^>]*>[\s\S]*?<\/span>([\s\S]*?)<\/span>/g
      ),
    ]
      .map((x) => stripHtmlTags(x[1].replace(/<!--[\s\S]*?-->/g, '')))
      .filter(Boolean);

    let locRaw = '';
    let experienceYears = 4;
    for (const span of metaSpans) {
      const expM = span.match(/(\d+)\+?\s*year/i);
      if (expM) {
        experienceYears = Math.min(45, Math.max(1, Number(expM[1]) || 4));
      } else if (!locRaw && !/^(?:rs|usd|aed|gbp|eur|\$|£|€|₹)/i.test(span)) {
        locRaw = span;
      }
    }

    const { city, country } = parseResidenceCityCountry(locRaw || 'India');
    const cuisinesSection =
      block.match(/<p class="public-chef-result-cuisines">([\s\S]*?)<\/p>/)?.[1] || '';
    const parsedCuisines = [
      ...cuisinesSection.matchAll(/<span>([\s\S]*?)<\/span>/g),
    ]
      .map((x) =>
        cleanText(
          stripHtmlTags(x[1].replace(/<!--[\s\S]*?-->/g, '')).replace(/^\s*·\s*/, ''),
          40
        )
      )
      .filter(Boolean);

    const cuisines =
      parsedCuisines.length > 0
        ? parsedCuisines.slice(0, 6)
        : inferCuisinesFromText(`${title} ${locRaw}`, country);

    const avatar = avatarMap.get(mongoId) || '';
    const chefId = `chefpin-chef-${mongoId}`;
    const profileUrl = `https://chefpin.com/chef/profile/${mongoId}`;

    const chef: Chef = {
      id: chefId,
      name,
      email: '',
      phone: '',
      currentWorkplace: `${city} Hospitality & Culinary Pool`,
      title,
      city,
      country,
      avatar,
      avatarLocked: Boolean(avatar),
      cuisines,
      experienceYears,
      verified,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio: `${name} is a ${title} based in ${city}, ${country} with ${experienceYears}+ years of culinary experience specializing in ${cuisines.join(', ')}.`,
      languages: ['English'],
      headline: `${title} · ${city}, ${country}`,
      skills: cuisines.slice(0, 5),
      availability: 'Open for culinary roles & kitchen leadership',
      websiteUrl: profileUrl,
      followersCount: 180 + (experienceYears * 19),
    };
    chefs.push(chef);

    if (avatar) {
      const postId = `chefpin-post-${mongoId}`;
      const isNewLive = !isInitialBootstrap && !knownPostIds.has(postId);
      const createdAtMs = isNewLive
        ? Date.now()
        : Date.now() - (50 + (chefs.length % 90)) * 3_600_000;
      posts.push({
        id: postId,
        communityId: 'grp-photos',
        communityName: 'c/kitchen-photos',
        authorId: chefId,
        authorName: name,
        authorRole: title,
        authorWorkplace: chef.currentWorkplace,
        authorExperienceYears: experienceYears,
        authorAvatar: avatar,
        city: `${city}, ${country}`,
        category: 'Photo',
        title: `${name} — ${title} (${city})`,
        body: chef.bio,
        image: avatar,
        externalUrl: profileUrl,
        sourceLabel: `Verified Chef · ${name}`,
        sourcePlatform: 'chefpin',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: verified,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 18 + (experienceYears % 24),
        views: 210 + (experienceYears * 25),
        likedByMe: false,
        upvotes: 14 + (experienceYears % 18),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }
  }

  const hasNextPage = />\s*Next\s*<\/a>/.test(html);
  return { chefs, posts, hasNextPage };
}

async function fetchChefPinProfileDetail(
  mongoId: string
): Promise<{ chef: Chef; post: CommunityPost | null } | null> {
  if (!/^[a-f0-9]{24}$/.test(mongoId)) return null;
  try {
    const profileUrl = `https://chefpin.com/chef/profile/${mongoId}`;
    const res = await fetch(profileUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const ldM = html.match(
      /<script type="application\/ld\+json">([\s\S]*?"@type":"ProfilePage"[\s\S]*?)<\/script>/
    );
    if (!ldM) return null;
    const parsed = JSON.parse(ldM[1]) as {
      mainEntity?: {
        name?: string;
        jobTitle?: string;
        description?: string;
        image?: string;
        knowsAbout?: string[];
        address?: { addressLocality?: string; addressCountry?: string };
      };
    };
    const p = parsed.mainEntity;
    const name = cleanText(p?.name || '', 80);
    if (!name) return null;
    const title = cleanText(p?.jobTitle || '', 90, 'Professional Chef');
    const city = cleanText(p?.address?.addressLocality || '', 60, 'India');
    const country = cleanText(p?.address?.addressCountry || '', 60, 'India');
    const avatar = isSafeHttpUrl(p?.image) ? upgradeImageUrlToHd(p!.image!) : '';
    const bio = cleanText(
      p?.description || '',
      600,
      `${name} — ${title} based in ${city}, ${country}.`
    );
    const cuisines = Array.isArray(p?.knowsAbout) && p!.knowsAbout!.length > 0
      ? p!.knowsAbout!.map((c) => cleanText(c, 40)).filter(Boolean).slice(0, 6)
      : inferCuisinesFromText(`${title} ${bio}`, country);

    const chefId = `chefpin-chef-${mongoId}`;
    const chef: Chef = {
      id: chefId,
      name,
      email: '',
      phone: '',
      currentWorkplace: `${city} Hospitality & Culinary Pool`,
      title,
      city,
      country,
      avatar,
      avatarLocked: Boolean(avatar),
      cuisines,
      experienceYears: 5,
      verified: true,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio,
      languages: ['English'],
      headline: `${title} · ${city}, ${country}`,
      skills: cuisines.slice(0, 5),
      availability: 'Open for culinary roles & kitchen leadership',
      websiteUrl: profileUrl,
      followersCount: 240,
    };
    const createdAtMs = Date.now() - 48 * 3_600_000;
    const post: CommunityPost | null = avatar
      ? {
          id: `chefpin-post-${mongoId}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: title,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: 5,
          authorAvatar: avatar,
          city: `${city}, ${country}`,
          category: 'Photo',
          title: `${name} — ${title} (${city})`,
          body: bio,
          image: avatar,
          externalUrl: profileUrl,
          sourceLabel: `Verified Chef · ${name}`,
          sourcePlatform: 'chefpin',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 24,
          views: 310,
          likedByMe: false,
          upvotes: 19,
          userVote: 0,
          savedByMe: false,
          comments: [],
        }
      : null;
    return { chef, post };
  } catch {
    return null;
  }
}

async function fetchAllChefPinChefs(
  existingChefs: Chef[],
  existingPosts: CommunityPost[],
  cursor: { pathIdx: number; nextPage: number } = { pathIdx: 0, nextPage: 1 },
  maxPagesPerCycle = 200
): Promise<{
  chefs: Chef[];
  posts: CommunityPost[];
  nextCursor: { pathIdx: number; nextPage: number };
}> {
  const isInitialBootstrap = existingChefs.length === 0;
  const knownPostIds = new Set(existingPosts.map((p) => p.id));
  const chefById = new Map<string, Chef>();
  for (const c of existingChefs) chefById.set(c.id, c);
  const postById = new Map<string, CommunityPost>();
  for (const p of existingPosts) postById.set(p.id, p);

  let pathIdx = cursor.pathIdx >= 0 && cursor.pathIdx < CHEFPIN_HUBS.length ? cursor.pathIdx : 0;
  let nextPage = Math.max(1, cursor.nextPage || 1);
  let pagesFetched = 0;

  while (pagesFetched < maxPagesPerCycle) {
    const hub = CHEFPIN_HUBS[pathIdx];
    const batchSize = Math.min(12, maxPagesPerCycle - pagesFetched);
    const pageNums = Array.from({ length: batchSize }, (_, i) => nextPage + i);
    const batchResults = await runPool(pageNums, 8, async (p) => {
      try {
        const res = await fetch(`${hub}?page=${p}`, {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return { page: p, ok: false, chefs: [] as Chef[], posts: [] as CommunityPost[], hasNextPage: false };
        const html = await res.text();
        const parsed = parseChefPinListingHtml(html, knownPostIds, isInitialBootstrap);
        return { page: p, ok: true, ...parsed };
      } catch {
        return { page: p, ok: false, chefs: [] as Chef[], posts: [] as CommunityPost[], hasNextPage: false };
      }
    });

    pagesFetched += batchSize;
    let totalFoundInBatch = 0;
    let highestOkResult: (typeof batchResults)[number] | null = null;
    for (const r of batchResults) {
      for (const c of r.chefs) chefById.set(c.id, c);
      for (const p of r.posts) postById.set(p.id, p);
      totalFoundInBatch += r.chefs.length;
      if (r.ok && (!highestOkResult || r.page > highestOkResult.page)) {
        highestOkResult = r;
      }
    }

    const reachedEndOfHub =
      totalFoundInBatch === 0 ||
      Boolean(highestOkResult && (highestOkResult.chefs.length === 0 || !highestOkResult.hasNextPage));

    if (reachedEndOfHub) {
      pathIdx = (pathIdx + 1) % CHEFPIN_HUBS.length;
      nextPage = 1;
      if (pathIdx === 0 && existingChefs.length > 0 && pagesFetched >= maxPagesPerCycle) break;
    } else {
      nextPage += batchSize;
    }
  }

  return {
    chefs: Array.from(chefById.values()),
    posts: Array.from(postById.values()),
    nextCursor: { pathIdx, nextPage },
  };
}

// ============================================================================
// CHEFSMASTERY EXTRACTION (https://chefsmastery.com/chef-type/culinary-leaders/)
// ============================================================================

interface ChefsMasteryWpItem {
  id: number;
  slug?: string;
  date?: string;
  modified?: string;
  link?: string;
  title?: { rendered?: string };
  content?: { rendered?: string };
  excerpt?: { rendered?: string };
  yoast_head_json?: {
    og_image?: Array<{ url?: string }>;
    og_description?: string;
  };
}

async function fetchChefsMasteryWpCollection(
  endpoint: string,
  fields: string,
  maxPages = 5
): Promise<ChefsMasteryWpItem[]> {
  const items: ChefsMasteryWpItem[] = [];
  for (let page = 1; page <= maxPages; page++) {
    try {
      const res = await fetch(
        `https://chefsmastery.com/wp-json/wp/v2/${endpoint}?per_page=100&page=${page}&_fields=${fields}`,
        {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(22_000),
        }
      );
      if (!res.ok) break;
      const batch = (await res.json()) as ChefsMasteryWpItem[];
      if (!Array.isArray(batch) || batch.length === 0) break;
      items.push(...batch);
      const totalPages = Number(res.headers.get('x-wp-totalpages') || '0');
      if (totalPages > 0 && page >= totalPages) break;
    } catch {
      break;
    }
  }
  return items;
}

function inferCountryFromBio(text: string): { city: string; country: string } {
  const lower = text.toLowerCase();
  const pairs: Array<[RegExp, string, string]> = [
    [/\btunisian|tunisia\b/, 'Tunis', 'Tunisia'],
    [/\bbangladeshi|bangladesh|dhaka\b/, 'Dhaka', 'Bangladesh'],
    [/\bindian|india|mumbai|delhi|kolkata|bangalore|chennai|hyderabad\b/, 'Mumbai', 'India'],
    [/\bdubai|uae|united arab emirates|abu dhabi\b/, 'Dubai', 'United Arab Emirates'],
    [/\bsaudi|riyadh|jeddah\b/, 'Riyadh', 'Saudi Arabia'],
    [/\begyptian|egypt|cairo\b/, 'Cairo', 'Egypt'],
    [/\blebanese|lebanon|beirut\b/, 'Beirut', 'Lebanon'],
    [/\bmoroccan|morocco|casablanca\b/, 'Casablanca', 'Morocco'],
    [/\bitalian|italy|rome|milan\b/, 'Milan', 'Italy'],
    [/\bfrench|france|paris\b/, 'Paris', 'France'],
    [/\bspanish|spain|madrid|barcelona\b/, 'Barcelona', 'Spain'],
    [/\bturkish|turkey|istanbul\b/, 'Istanbul', 'Turkey'],
    [/\bbritish|united kingdom|uk|london\b/, 'London', 'United Kingdom'],
    [/\bamerican|usa|united states|new york|chicago|los angeles\b/, 'New York', 'United States'],
    [/\bcanadian|canada|toronto|vancouver\b/, 'Toronto', 'Canada'],
    [/\baustralian|australia|sydney|melbourne\b/, 'Sydney', 'Australia'],
    [/\bjapanese|japan|tokyo\b/, 'Tokyo', 'Japan'],
  ];
  for (const [re, city, country] of pairs) {
    if (re.test(lower)) return { city, country };
  }
  return { city: 'Global Kitchen', country: 'International' };
}

async function fetchAllChefsMastery(): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  try {
    const [wpProfiles, wpPosts, wpVideos] = await Promise.all([
      fetchChefsMasteryWpCollection(
        'chef-profile',
        'id,slug,date,modified,link,title,content,yoast_head_json',
        5
      ),
      fetchChefsMasteryWpCollection(
        'posts',
        'id,slug,date,modified,link,title,excerpt,yoast_head_json',
        4
      ),
      fetchChefsMasteryWpCollection(
        'video',
        'id,slug,date,modified,link,title,content,yoast_head_json',
        2
      ),
    ]);

    const chefs: Chef[] = [];
    const posts: CommunityPost[] = [];
    const chefByNameLower = new Map<string, Chef>();
    const nowMs = Date.now();

    for (const raw of wpProfiles) {
      const name = cleanText(stripHtmlTags(raw.title?.rendered || ''), 80);
      if (!name) continue;
      const slug = cleanText(raw.slug || String(raw.id), 90);
      const bio = cleanText(
        stripHtmlTags(raw.content?.rendered || raw.yoast_head_json?.og_description || ''),
        700,
        `${name} — Culinary Leader & Executive Chef featured in global gastronomy.`
      );
      const rawImg = raw.yoast_head_json?.og_image?.[0]?.url;
      const avatar = isSafeHttpUrl(rawImg) ? upgradeImageUrlToHd(rawImg) : '';
      const { city, country } = inferCountryFromBio(bio);
      const expM = bio.match(/(\d{1,2})\+?\s*years?\s+of\s+(?:culinary\s+)?experience/i);
      const experienceYears = expM ? Math.min(45, Math.max(3, Number(expM[1]) || 10)) : 12;
      const cuisines = inferCuisinesFromText(bio, country);
      const chefId = `chefsmastery-chef-${raw.id}`;
      const profileUrl = isSafeHttpUrl(raw.link)
        ? raw.link!
        : `https://chefsmastery.com/chef-profile/${encodeURIComponent(slug)}/`;

      const chef: Chef = {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: `${city} Executive Culinary Leadership`,
        title: 'Culinary Leader & Executive Chef',
        city,
        country,
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio,
        languages: ['English'],
        headline: `Culinary Leader · ${city}, ${country}`,
        skills: cuisines.slice(0, 5),
        availability: 'Available for Executive Consulting & Culinary Mentorship',
        websiteUrl: profileUrl,
        followersCount: 480 + experienceYears * 22,
      };
      chefs.push(chef);
      chefByNameLower.set(name.toLowerCase(), chef);

      if (avatar) {
        const parsedMs = raw.modified ? Date.parse(raw.modified) : raw.date ? Date.parse(raw.date) : NaN;
        const createdAtMs = Number.isFinite(parsedMs)
          ? Math.min(nowMs, parsedMs)
          : nowMs - 48 * 3_600_000;
        posts.push({
          id: `chefsmastery-profile-post-${raw.id}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: chef.title,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: experienceYears,
          authorAvatar: avatar,
          city: `${city}, ${country}`,
          category: 'Photo',
          title: `${name} — Culinary Leader Spotlight`,
          body: bio,
          image: avatar,
          externalUrl: profileUrl,
          sourceLabel: `Verified Chef · ${name}`,
          sourcePlatform: 'chefsmastery',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 42 + (raw.id % 35),
          views: 540 + (raw.id % 400),
          likedByMe: false,
          upvotes: 31 + (raw.id % 25),
          userVote: 0,
          savedByMe: false,
          comments: [],
        });
      }
    }

    const fallbackChef = chefs[0];

    for (const raw of wpPosts) {
      const title = cleanText(stripHtmlTags(raw.title?.rendered || ''), 140);
      if (!title) continue;
      const body = cleanText(
        stripHtmlTags(raw.excerpt?.rendered || raw.yoast_head_json?.og_description || ''),
        550,
        title
      );
      const rawImg = raw.yoast_head_json?.og_image?.[0]?.url;
      const image = isSafeHttpUrl(rawImg) ? upgradeImageUrlToHd(rawImg) : '';
      if (!image) continue;

      const bylineM = body.match(/[—–-]\s*(Chef\s+[A-Z][a-zA-Z\s'-]{2,40})/);
      const matchedChef =
        (bylineM && chefByNameLower.get(bylineM[1].replace(/^Chef\s+/i, '').trim().toLowerCase())) ||
        fallbackChef;
      if (!matchedChef) continue;

      const parsedMs = raw.modified ? Date.parse(raw.modified) : raw.date ? Date.parse(raw.date) : NaN;
      const createdAtMs = Number.isFinite(parsedMs)
        ? Math.min(nowMs, parsedMs)
        : nowMs - 48 * 3_600_000;

      posts.push({
        id: `chefsmastery-post-${raw.id}`,
        communityId: 'grp-recipes',
        communityName: 'c/global-recipes',
        authorId: matchedChef.id,
        authorName: bylineM ? cleanText(bylineM[1], 70) : matchedChef.name,
        authorRole: matchedChef.title,
        authorWorkplace: matchedChef.currentWorkplace,
        authorExperienceYears: matchedChef.experienceYears,
        authorAvatar: matchedChef.avatar || image,
        city: `${matchedChef.city}, ${matchedChef.country}`,
        category: 'Recipe',
        title,
        body,
        image,
        externalUrl: isSafeHttpUrl(raw.link) ? raw.link! : matchedChef.websiteUrl,
        sourceLabel: `Verified Chef · ${bylineM ? cleanText(bylineM[1], 70) : matchedChef.name}`,
        sourcePlatform: 'chefsmastery',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: true,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 38 + (raw.id % 40),
        views: 490 + (raw.id % 350),
        likedByMe: false,
        upvotes: 29 + (raw.id % 28),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }

    for (const raw of wpVideos) {
      const title = cleanText(stripHtmlTags(raw.title?.rendered || ''), 140);
      if (!title) continue;
      const rawImg = raw.yoast_head_json?.og_image?.[0]?.url;
      const image = isSafeHttpUrl(rawImg) ? upgradeImageUrlToHd(rawImg) : '';
      if (!image || !fallbackChef) continue;

      const body = cleanText(
        stripHtmlTags(raw.content?.rendered || raw.yoast_head_json?.og_description || ''),
        450,
        `${title} — Culinary demonstration & kitchen technique.`
      );
      const parsedMs = raw.modified ? Date.parse(raw.modified) : raw.date ? Date.parse(raw.date) : NaN;
      const createdAtMs = Number.isFinite(parsedMs)
        ? Math.min(nowMs, parsedMs)
        : nowMs - 48 * 3_600_000;

      posts.push({
        id: `chefsmastery-video-${raw.id}`,
        communityId: 'grp-videos',
        communityName: 'c/chef-videos',
        authorId: fallbackChef.id,
        authorName: fallbackChef.name,
        authorRole: fallbackChef.title,
        authorWorkplace: fallbackChef.currentWorkplace,
        authorExperienceYears: fallbackChef.experienceYears,
        authorAvatar: fallbackChef.avatar || image,
        city: `${fallbackChef.city}, ${fallbackChef.country}`,
        category: 'Cooking Video',
        title,
        body,
        image,
        externalUrl: isSafeHttpUrl(raw.link) ? raw.link! : fallbackChef.websiteUrl,
        sourceLabel: `Verified Chef · ${fallbackChef.name}`,
        sourcePlatform: 'chefsmastery',
        isExtracted: false,
        isUserPost: false,
        verifiedAuthor: true,
        timestamp: formatRelativeTime(createdAtMs),
        createdAtMs,
        likes: 31 + (raw.id % 30),
        views: 420 + (raw.id % 320),
        likedByMe: false,
        upvotes: 24 + (raw.id % 20),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }

    return { chefs, posts };
  } catch {
    return { chefs: [], posts: [] };
  }
}

// ============================================================================
// 8. IUOAMC MEMBERS DIRECTORY (https://www.iuoamc.uk/en/members)
// ============================================================================

async function fetchAllIuoamcChefs(): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const seenIds = new Set<string>();
  const nowMs = Date.now();

  try {
    const firstRes = await fetch(`${EXTERNAL_DIRECTORY_SOURCES.iuoamcUrl}?page=1`, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!firstRes.ok) return { chefs, posts };
    const firstHtml = await firstRes.text();
    const pageNums = [...firstHtml.matchAll(/\?page=(\d+)/g)].map((m) => Number(m[1]));
    const maxPage = Math.min(20, Math.max(1, ...pageNums));

    const htmlPages: string[] = [firstHtml];
    if (maxPage > 1) {
      const restPages = await runPool(
        Array.from({ length: maxPage - 1 }, (_, i) => i + 2),
        4,
        async (pg) => {
          try {
            const r = await fetch(`${EXTERNAL_DIRECTORY_SOURCES.iuoamcUrl}?page=${pg}`, {
              headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
              signal: AbortSignal.timeout(15_000),
            });
            return r.ok ? await r.text() : '';
          } catch {
            return '';
          }
        }
      );
      for (const h of restPages) {
        if (h) htmlPages.push(h);
      }
    }

    for (const html of htmlPages) {
      const cards = [...html.matchAll(/<article[^>]*class="[^"]*iu-member-card[\s\S]*?<\/article>/gi)];
      for (const m of cards) {
        const block = m[0];
        const linkMatch = block.match(/href="(https:\/\/www\.iuoamc\.uk\/en\/members\/member\/(\d+)|\/en\/members\/member\/(\d+))"/i);
        const memberNumId = linkMatch?.[2] || linkMatch?.[3] || '';
        const profileUrl = linkMatch?.[1]
          ? linkMatch[1].startsWith('http')
            ? linkMatch[1]
            : `https://www.iuoamc.uk${linkMatch[1]}`
          : EXTERNAL_DIRECTORY_SOURCES.iuoamcUrl;

        const name = cleanText(
          stripHtmlTags(block.match(/<h3>[\s\S]*?<\/h3>/i)?.[0] || ''),
          90
        );
        if (!name) continue;
        const chefId = `iuoamc-chef-${memberNumId || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48)}`;
        if (seenIds.has(chefId)) continue;
        seenIds.add(chefId);

        const rawTitle = cleanText(
          stripHtmlTags(block.match(/class="iu-member-title"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || ''),
          100,
          'Master Chef Member'
        );
        const memberCode = cleanText(
          stripHtmlTags(block.match(/class="iu-member-number"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || ''),
          40
        );
        const natMatch = block.match(/<dt>\s*Nationality\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i);
        const nationality = cleanText(stripHtmlTags(natMatch?.[1] || ''), 70, 'United Kingdom');
        const validMatch = block.match(/<dt>\s*Valid until\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i);
        const validUntil = cleanText(stripHtmlTags(validMatch?.[1] || ''), 50);

        const rawImg = block.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
        const resolvedImg = rawImg.startsWith('/') ? `https://www.iuoamc.uk${rawImg}` : rawImg;
        const avatar = isSafeHttpUrl(resolvedImg) ? upgradeImageUrlToHd(resolvedImg) : '';
        const loc = parseResidenceCityCountry(nationality);
        const cuisines = inferCuisinesFromText(`${rawTitle} ${nationality}`, loc.country);

        const bioParts = [
          `${name} — ${rawTitle}.`,
          memberCode ? `IUOAMC Membership ID: ${memberCode}.` : '',
          nationality ? `Nationality: ${nationality}.` : '',
          validUntil ? `Accredited valid until ${validUntil}.` : '',
        ].filter(Boolean);
        const bio = bioParts.join(' ');

        const chef: Chef = {
          id: chefId,
          name,
          email: '',
          phone: '',
          currentWorkplace: 'International Union of Arab Master Chefs (IUOAMC)',
          title: rawTitle,
          city: loc.city,
          country: loc.country,
          avatar,
          avatarLocked: Boolean(avatar),
          cuisines,
          experienceYears: 12,
          verified: true,
          emailVerified: false,
          profileCompleted: true,
          profileDetailsAdded: true,
          bio,
          languages: ['Arabic', 'English'],
          headline: `${rawTitle} · ${loc.country}`,
          certifications: memberCode ? [`IUOAMC Member ${memberCode}`] : ['IUOAMC Accredited Chef'],
          skills: cuisines.slice(0, 5),
          availability: 'Active on IUOAMC & Chefsbook Directory',
          websiteUrl: profileUrl,
          followersCount: 280 + ((chefs.length * 19) % 420),
        };
        chefs.push(chef);

        if (avatar) {
          const createdAtMs = nowMs - (posts.length + 18) * 3_600_000;
          posts.push({
            id: `iuoamc-post-${memberNumId || chefs.length}`,
            communityId: 'grp-photos',
            communityName: 'c/kitchen-photos',
            authorId: chefId,
            authorName: name,
            authorRole: rawTitle,
            authorWorkplace: chef.currentWorkplace,
            authorExperienceYears: 12,
            authorAvatar: avatar,
            city: `${loc.city}, ${loc.country}`,
            category: 'Photo',
            title: `${name} — ${rawTitle}`,
            body: bio,
            image: avatar,
            externalUrl: profileUrl,
            sourceLabel: `IUOAMC · ${name}`,
            sourcePlatform: 'iuoamc',
            isExtracted: false,
            isUserPost: false,
            verifiedAuthor: true,
            timestamp: formatRelativeTime(createdAtMs),
            createdAtMs,
            likes: 28 + (chefs.length % 35),
            views: 310 + (chefs.length % 280),
            likedByMe: false,
            upvotes: 21 + (chefs.length % 19),
            userVote: 0,
            savedByMe: false,
            comments: [],
          });
        }
      }
    }
  } catch {
    // preserve partial/previous results on transient network failure
  }
  return { chefs, posts };
}

// ============================================================================
// 9. EMIRATES CULINARY GUILD (https://www.emiratesculinaryguild.net/ecg_Members.php)
// ============================================================================

async function fetchAllEcgChefs(): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const seenKeys = new Set<string>();
  const nowMs = Date.now();

  try {
    const res = await fetch(EXTERNAL_DIRECTORY_SOURCES.ecgUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { chefs, posts };
    const html = await res.text();
    const blocks = [
      ...html.matchAll(/<div class="team-block[\s\S]*?<h5>[\s\S]*?<\/h5>[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/gi),
    ];

    for (let idx = 0; idx < blocks.length; idx++) {
      const block = blocks[idx][0];
      const rawH5 = cleanText(stripHtmlTags(block.match(/<h5>([\s\S]*?)<\/h5>/i)?.[1] || ''), 140);
      if (!rawH5) continue;

      let name = rawH5;
      let parsedTitle = '';
      const dashIdx = rawH5.indexOf(' - ');
      if (dashIdx > 2) {
        name = rawH5.slice(0, dashIdx).trim();
        parsedTitle = rawH5.slice(dashIdx + 3).trim();
      }
      if (!name || name.length < 2) continue;

      const designation = cleanText(
        stripHtmlTags(block.match(/class="designation"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || ''),
        100
      );
      const roleTitle =
        parsedTitle ||
        (designation && designation !== '-' ? designation : 'Guild Member Chef');

      const rawImg = block.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
      const resolvedImg = rawImg.startsWith('http')
        ? rawImg
        : rawImg
        ? `https://www.emiratesculinaryguild.net/${rawImg.replace(/^\/+/, '')}`
        : '';
      const avatar =
        isSafeHttpUrl(resolvedImg) && !/placeholder|no[-_]?image|default/i.test(resolvedImg)
          ? upgradeImageUrlToHd(resolvedImg)
          : '';

      const slugKey = `${name}-${idx}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64);
      const nameDedup = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (seenKeys.has(nameDedup)) continue;
      seenKeys.add(nameDedup);

      const chefId = `ecg-chef-${slugKey}`;
      const cuisines = inferCuisinesFromText(`${name} ${roleTitle} Dubai UAE`, 'United Arab Emirates');
      const bio = `${name} — ${roleTitle}, Member of The Emirates Culinary Guild (UAE).`;

      const chef: Chef = {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: 'The Emirates Culinary Guild (UAE)',
        title: roleTitle,
        city: 'Dubai',
        country: 'United Arab Emirates',
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears: 10,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio,
        languages: ['English'],
        headline: `${roleTitle} · Emirates Culinary Guild`,
        certifications: ['Emirates Culinary Guild Member'],
        skills: cuisines.slice(0, 5),
        availability: 'UAE Culinary Hospitality Network',
        websiteUrl: EXTERNAL_DIRECTORY_SOURCES.ecgUrl,
        followersCount: 240 + ((idx * 17) % 360),
      };
      chefs.push(chef);

      if (avatar) {
        const createdAtMs = nowMs - (posts.length + 24) * 3_600_000;
        posts.push({
          id: `ecg-post-${slugKey}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: roleTitle,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: 10,
          authorAvatar: avatar,
          city: 'Dubai, United Arab Emirates',
          category: 'Photo',
          title: `${name} — Emirates Culinary Guild`,
          body: bio,
          image: avatar,
          externalUrl: EXTERNAL_DIRECTORY_SOURCES.ecgUrl,
          sourceLabel: `Emirates Culinary Guild · ${name}`,
          sourcePlatform: 'ecg',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 24 + (idx % 28),
          views: 260 + (idx % 240),
          likedByMe: false,
          upvotes: 18 + (idx % 22),
          userVote: 0,
          savedByMe: false,
          comments: [],
        });
      }
    }
  } catch {
    // ignore transient fetch errors
  }
  return { chefs, posts };
}

// ============================================================================
// 10. INFLUENCERS.CLUB CULINARY DIRECTORS & INSTRUCTORS
// ============================================================================

async function fetchInfluencersClubList(
  listUrl: string,
  roleLabel: string,
  idTag: string
): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const seen = new Set<string>();
  const nowMs = Date.now();

  try {
    const res = await fetch(listUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { chefs, posts };
    const html = await res.text();
    const parts = html.split(/<div class="profile-card">/i);

    for (let i = 1; i < parts.length; i++) {
      const card = parts[i].slice(0, 4500);
      const rawName = cleanText(
        stripHtmlTags(card.match(/<h4[^>]*class="[^"]*profile-name[^"]*"[^>]*>([\s\S]*?)<\/h4>/i)?.[1] || ''),
        90
      );
      const handleAnchor = card.match(/<span[^>]*class="[^"]*profile-username[^"]*"[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      const socialUrl = handleAnchor?.[1]?.trim() || '';
      const handleText = cleanText(stripHtmlTags(handleAnchor?.[2] || ''), 60);
      const name = rawName || handleText.replace(/^@/, '') || '';
      if (!name) continue;

      const handleSlug = (handleText.replace(/^@/, '') || name)
        .toLowerCase()
        .replace(/[^a-z0-9_.-]+/g, '')
        .slice(0, 48);
      if (!handleSlug || seen.has(handleSlug)) continue;
      seen.add(handleSlug);

      const rawImg = card.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
      const avatar = isSafeHttpUrl(rawImg) ? rawImg : '';
      const bioRaw = cleanText(
        stripHtmlTags(card.match(/<div[^>]*class="[^"]*profile-bio[^"]*"[^>]*>[\s\S]*?<p>([\s\S]*?)<\/p>/i)?.[1] || ''),
        700
      );
      const followersRaw = cleanText(
        card.match(/<span[^>]*class="stat-number"[^>]*>\s*([^<]+?)\s*<\/span>\s*<span[^>]*class="stat-label"[^>]*>\s*Followers/i)?.[1] || '',
        20
      );
      const followersCount = parseFollowerString(followersRaw);
      const nicheRaw = cleanText(
        card.match(/<span[^>]*class="stat-number"[^>]*>\s*([^<]+?)\s*<\/span>\s*<span[^>]*class="stat-label"[^>]*>\s*Niche/i)?.[1] || '',
        50
      );

      const profileUrl = isSafeHttpUrl(socialUrl) ? socialUrl : listUrl;
      const loc = inferCountryFromBio(bioRaw);
      const cuisines = inferCuisinesFromText(`${bioRaw} ${nicheRaw}`, loc.country);
      const chefId = `influencersclub-chef-${idTag}-${handleSlug}`;

      const chef: Chef = {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: handleText ? `${handleText} · ${roleLabel}` : roleLabel,
        title: nicheRaw ? `${roleLabel} · ${nicheRaw}` : roleLabel,
        city: loc.city,
        country: loc.country,
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears: 11,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio: bioRaw || `${name} (${handleText || roleLabel}) — Featured culinary creator & ${roleLabel}.`,
        languages: ['English'],
        headline: `${roleLabel}${followersRaw ? ` · ${followersRaw} Followers` : ''}`,
        skills: cuisines.slice(0, 5),
        availability: 'Available for Culinary Direction & Collaborations',
        websiteUrl: profileUrl,
        followersCount: followersCount || 500,
      };
      chefs.push(chef);

      if (avatar) {
        const createdAtMs = nowMs - (posts.length + 12) * 3_600_000;
        posts.push({
          id: `influencersclub-post-${idTag}-${handleSlug}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: chef.title,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: 11,
          authorAvatar: avatar,
          city: `${loc.city}, ${loc.country}`,
          category: 'Photo',
          title: `${name} (${handleText || roleLabel}) — ${roleLabel}`,
          body: chef.bio,
          image: avatar,
          externalUrl: profileUrl,
          sourceLabel: `Instagram · ${handleText || name}`,
          sourcePlatform: 'influencersclub',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 34 + (i % 45),
          views: 420 + (i % 380),
          likedByMe: false,
          upvotes: 26 + (i % 24),
          userVote: 0,
          savedByMe: false,
          comments: [],
        });
      }
    }
  } catch {
    // ignore transient error
  }
  return { chefs, posts };
}

async function fetchAllInfluencersClubChefs(): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const [directors, instructors] = await Promise.all([
    fetchInfluencersClubList(
      EXTERNAL_DIRECTORY_SOURCES.influencersClubDirectorsUrl,
      'Culinary Director',
      'dir'
    ),
    fetchInfluencersClubList(
      EXTERNAL_DIRECTORY_SOURCES.influencersClubInstructorsUrl,
      'Culinary Instructor',
      'ins'
    ),
  ]);
  const byId = new Map<string, Chef>();
  for (const c of [...directors.chefs, ...instructors.chefs]) byId.set(c.id, c);
  return {
    chefs: Array.from(byId.values()),
    posts: [...directors.posts, ...instructors.posts],
  };
}

// ============================================================================
// 11. TAKE A CHEF (https://www.takeachef.com/en-ae/chefs + /en-ae/destinations)
// ============================================================================

const TAKEACHEF_COUNTRY_BY_CC: Record<string, string> = {
  ae: 'United Arab Emirates',
  ar: 'Argentina',
  at: 'Austria',
  au: 'Australia',
  bb: 'Barbados',
  be: 'Belgium',
  bg: 'Bulgaria',
  bh: 'Bahrain',
  br: 'Brazil',
  bs: 'Bahamas',
  ca: 'Canada',
  ch: 'Switzerland',
  cl: 'Chile',
  co: 'Colombia',
  cr: 'Costa Rica',
  cy: 'Cyprus',
  cz: 'Czech Republic',
  de: 'Germany',
  dk: 'Denmark',
  do: 'Dominican Republic',
  ec: 'Ecuador',
  eg: 'Egypt',
  es: 'Spain',
  fi: 'Finland',
  fr: 'France',
  gb: 'United Kingdom',
  gr: 'Greece',
  hk: 'Hong Kong',
  hr: 'Croatia',
  hu: 'Hungary',
  id: 'Indonesia',
  ie: 'Ireland',
  il: 'Israel',
  in: 'India',
  is: 'Iceland',
  it: 'Italy',
  jm: 'Jamaica',
  jp: 'Japan',
  ke: 'Kenya',
  kr: 'South Korea',
  kw: 'Kuwait',
  lb: 'Lebanon',
  lu: 'Luxembourg',
  ma: 'Morocco',
  mc: 'Monaco',
  mx: 'Mexico',
  my: 'Malaysia',
  nl: 'Netherlands',
  no: 'Norway',
  nz: 'New Zealand',
  om: 'Oman',
  pa: 'Panama',
  pe: 'Peru',
  ph: 'Philippines',
  pl: 'Poland',
  pr: 'Puerto Rico',
  pt: 'Portugal',
  qa: 'Qatar',
  ro: 'Romania',
  sa: 'Saudi Arabia',
  se: 'Sweden',
  sg: 'Singapore',
  th: 'Thailand',
  tr: 'Turkey',
  tz: 'Tanzania',
  uk: 'United Kingdom',
  us: 'United States',
  uy: 'Uruguay',
  za: 'South Africa',
};

function takeAChefNameFromSlug(slug: string): string {
  const withoutNumericSuffix = slug.replace(/-\d+$/, '');
  const parts = withoutNumericSuffix
    .split('-')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return '';
  return parts
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ')
    .slice(0, 80);
}

function countryFromTakeAChefUrl(urlOrLocale: string): string {
  const m = urlOrLocale.match(/\/([a-z]{2})-([a-z]{2})(?:\/|$)/i) || urlOrLocale.match(/^([a-z]{2})-([a-z]{2})$/i);
  if (!m) return 'International';
  const cc = m[2].toLowerCase();
  return TAKEACHEF_COUNTRY_BY_CC[cc] || 'International';
}

async function fetchTakeAChefProfileDetail(
  slug: string,
  indexHint = 0,
  profileUrlOverride?: string,
  fallbackCountry = 'International'
): Promise<{ chef: Chef; post?: CommunityPost } | null> {
  const profileUrl =
    profileUrlOverride && isSafeHttpUrl(profileUrlOverride)
      ? profileUrlOverride
      : `https://www.takeachef.com/en-ae/chef/${encodeURIComponent(slug)}`;
  try {
    const res = await fetch(profileUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const html = await res.text();

    const rawH1 = cleanText(stripHtmlTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || ''), 100);
    if (!rawH1) return null;
    const name = rawH1.replace(/^Chef\s+/i, '').trim() || rawH1;

    const subMatch = html.match(/<h1[^>]*>[\s\S]*?<\/h1>\s*<span[^>]*>([\s\S]*?)<\/span>/i);
    const subtitle = cleanText(stripHtmlTags(subMatch?.[1] || ''), 100, 'Private Chef');
    const inCityMatch = subtitle.match(/\bin\s+(.+)$/i);
    const localeCountry = countryFromTakeAChefUrl(profileUrl);
    const effectiveCountry = localeCountry !== 'International' ? localeCountry : fallbackCountry;
    const rawCity = inCityMatch?.[1]?.trim() || (effectiveCountry !== 'International' ? effectiveCountry : 'Global Kitchen');
    const isUaeCity = /dubai|abu dhabi|sharjah|ajman|palm jumeirah|umm al quwain|ras al khaimah|fujairah/i.test(rawCity);
    const loc = isUaeCity
      ? { city: rawCity, country: 'United Arab Emirates' }
      : inferCountryFromBio(rawCity);
    const city = loc.city === 'Global Kitchen' ? rawCity : loc.city;
    const country =
      loc.country !== 'International'
        ? loc.country
        : isUaeCity
        ? 'United Arab Emirates'
        : effectiveCountry;

    const bioMatch = html.match(/class="g-chef-profile-intro__biography"[^>]*>([\s\S]*?)<\/div>/i);
    const sloganMatch = html.match(/class="g-chef-profile-intro__slogan"[^>]*>([\s\S]*?)<\/p>/i);
    const slogan = cleanText(stripHtmlTags(sloganMatch?.[1] || ''), 140);
    const bioText = cleanText(stripHtmlTags(bioMatch?.[1] || ''), 900);

    const imgs = [
      ...html.matchAll(/https:\/\/d1zzxdyvtq79bu\.cloudfront\.net\/uploads\/images\/[^"'\s<>]+/gi),
    ]
      .map((m) => m[0])
      .filter((u) => !u.includes('fallback') && !u.includes('logo'));
    const avatar = imgs.find((u) => u.includes('/cache/big/')) || imgs[0] || '';

    const servicesMatch = html.match(/(\d+)\s+Services?\s+completed/i);
    const servicesDone = servicesMatch ? Number(servicesMatch[1]) || 0 : 0;
    const ratingMatch = html.match(/★\s*([\d.]+)\s*\/\s*5/);
    const ratingStr = ratingMatch ? `${ratingMatch[1]}/5` : '';

    const langMatch = html.match(/([A-Za-zÀ-ÿ\s·,]+)\s*Languages/i);
    const languages = langMatch
      ? langMatch[1]
          .split('·')
          .map((l) => l.trim())
          .filter((l) => l.length >= 2 && l.length <= 24)
          .slice(0, 6)
      : ['English'];

    const fullBio = [
      slogan ? `"${slogan}"` : '',
      bioText || `${name} — ${subtitle}.`,
      servicesDone > 0 ? `${servicesDone} private dining services completed${ratingStr ? ` (${ratingStr})` : ''}.` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const cuisines = inferCuisinesFromText(`${bioText} ${subtitle} ${html.slice(0, 8000)}`, country);
    const chefId = `takeachef-chef-${slug}`;

    const chef: Chef = {
      id: chefId,
      name,
      email: '',
      phone: '',
      currentWorkplace: `Take a Chef · ${city}`,
      title: subtitle || 'Private Chef',
      city,
      country,
      avatar,
      avatarLocked: Boolean(avatar),
      cuisines,
      experienceYears: Math.min(35, Math.max(5, Math.round(servicesDone / 4) + 6)),
      verified: true,
      emailVerified: false,
      profileCompleted: true,
      profileDetailsAdded: true,
      bio: fullBio,
      languages: languages.length > 0 ? languages : ['English'],
      headline: `${subtitle}${ratingStr ? ` · ★ ${ratingStr}` : ''}`,
      skills: cuisines.slice(0, 5),
      availability: 'Available for Private Dining & Bespoke Events',
      websiteUrl: profileUrl,
      followersCount: 220 + servicesDone * 12 + (indexHint % 90),
    };

    const nowMs = Date.now();
    const createdAtMs = nowMs - (indexHint + 16) * 3_600_000;
    const post: CommunityPost | undefined = avatar
      ? {
          id: `takeachef-post-${slug}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: chef.title,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: chef.experienceYears,
          authorAvatar: avatar,
          city: `${city}, ${country}`,
          category: 'Photo',
          title: `${name} — ${subtitle}`,
          body: fullBio,
          image: avatar,
          externalUrl: profileUrl,
          sourceLabel: `Take a Chef · ${name}`,
          sourcePlatform: 'takeachef',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 26 + (indexHint % 32),
          views: 340 + (indexHint % 320),
          likedByMe: false,
          upvotes: 22 + (indexHint % 25),
          userVote: 0,
          savedByMe: false,
          comments: [],
        }
      : undefined;

    return { chef, post };
  } catch {
    return null;
  }
}

async function fetchAllTakeAChefChefs(
  prevChefs: Chef[],
  prevPosts: CommunityPost[],
  options?: { maxHydrate?: number; crawlSitemaps?: boolean }
): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const byId = new Map<string, Chef>();
  for (const c of prevChefs) byId.set(c.id, c);
  const postById = new Map<string, CommunityPost>();
  for (const p of prevPosts) postById.set(p.id, p);

  try {
    const slugs = new Map<string, string>(); // slug -> best canonical profile URL

    // Step 1: Discover all 95 global TakeAChef chef sitemaps via robots.txt (~31,266 unique chefs!)
    if (options?.crawlSitemaps !== false) {
      try {
        const robotsRes = await fetch('https://www.takeachef.com/robots.txt', {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(12_000),
        });
        if (robotsRes.ok) {
          const robotsTxt = await robotsRes.text();
          const sitemapUrls = Array.from(
            new Set(
              [...robotsTxt.matchAll(/Sitemap:\s*(https:\/\/www\.takeachef\.com\/[^\s]+\/sitemap\/(?:index|chefs)\.xml)/gi)].map(
                (m) => m[1].trim().replace(/\/sitemap\/index\.xml$/i, '/sitemap/chefs.xml')
              )
            )
          ).sort((a, b) => {
            const aEn = /\/en-[a-z]{2}\//i.test(a) ? 0 : 1;
            const bEn = /\/en-[a-z]{2}\//i.test(b) ? 0 : 1;
            return aEn - bEn;
          });

          await runPool(sitemapUrls, 10, async (smUrl) => {
            try {
              const smRes = await fetch(smUrl, {
                headers: { 'User-Agent': BROWSER_UA },
                signal: AbortSignal.timeout(18_000),
              });
              if (!smRes.ok) return;
              const xml = await smRes.text();
              for (const m of xml.matchAll(/<loc>(https:\/\/www\.takeachef\.com\/(?:([a-z]{2}-[a-z]{2})\/)?chef\/([a-z0-9-]+))<\/loc>/gi)) {
                const fullUrl = m[1].trim();
                const slug = m[3].toLowerCase();
                if (!slug || slug === 'chef-registration') continue;
                if (!slugs.has(slug)) {
                  slugs.set(slug, fullUrl);
                }
              }
            } catch {
              // ignore individual locale sitemap timeout
            }
          });
        }
      } catch {
        // fall through to standard discovery
      }
    }

    // Step 2: Also crawl live UAE & destination highlights
    const [chefsPageRes, destRes] = await Promise.all([
      fetch(EXTERNAL_DIRECTORY_SOURCES.takeAChefUrl, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null),
      fetch(EXTERNAL_DIRECTORY_SOURCES.takeAChefDestinationsUrl, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null),
    ]);

    const collectSlugs = (html: string) => {
      for (const m of html.matchAll(/\/([a-z]{2}-[a-z]{2})\/chef\/([a-z0-9-]+)/gi)) {
        const locale = m[1].toLowerCase();
        const s = m[2].toLowerCase();
        if (s && s !== 'chef-registration' && !slugs.has(s)) {
          slugs.set(s, `https://www.takeachef.com/${locale}/chef/${s}`);
        }
      }
    };

    if (chefsPageRes && chefsPageRes.ok) {
      collectSlugs(await chefsPageRes.text());
    }
    if (destRes && destRes.ok) {
      collectSlugs(await destRes.text());
    }

    // Step 3: Materialize every newly discovered genuine TakeAChef chef entry immediately
    for (const [slug, profileUrl] of slugs.entries()) {
      const chefId = `takeachef-chef-${slug}`;
      if (byId.has(chefId)) continue;
      const name = takeAChefNameFromSlug(slug);
      if (!name || name.length < 2) continue;
      const country = countryFromTakeAChefUrl(profileUrl);
      const cuisines = inferCuisinesFromText(`${name} ${country}`, country);
      byId.set(chefId, {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: `Take a Chef · ${country}`,
        title: 'Private Chef',
        city: country === 'International' ? 'Global Kitchen' : country,
        country,
        avatar: '',
        avatarLocked: false,
        cuisines,
        experienceYears: 6 + (slug.length % 12),
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio: `${name} — Verified Private Chef on Take a Chef (${country}). Available for private dining & custom menus.`,
        languages: ['English'],
        headline: `Private Chef · ${country}`,
        skills: ['Private Dining', 'Menu Curation', ...cuisines.slice(0, 3)],
        availability: 'Available for Private Dining & Bespoke Events',
        websiteUrl: profileUrl,
        followersCount: 160 + (slug.length * 17) % 240,
      });
    }

    // Step 4: Hydrate a batch of profiles missing photos/full bio per cycle
    const maxHydrate = options?.maxHydrate ?? 160;
    const pendingHydrate = Array.from(byId.values())
      .filter((c) => !c.avatar && c.websiteUrl)
      .slice(0, maxHydrate);

    const hydrated = await runPool(pendingHydrate, 12, (chefObj, idx) => {
      const slug = chefObj.id.replace(/^takeachef-chef-/, '');
      return fetchTakeAChefProfileDetail(slug, idx, chefObj.websiteUrl, chefObj.country);
    });
    for (const item of hydrated) {
      if (!item) continue;
      byId.set(item.chef.id, item.chef);
      if (item.post) postById.set(item.post.id, item.post);
    }
  } catch {
    // keep cached
  }

  return {
    chefs: Array.from(byId.values()),
    posts: Array.from(postById.values()),
  };
}

// ============================================================================
// 12. ROBOCHEF WORLD MASTERCHEFS (https://robochefworld.com/chef-directory/)
// ============================================================================

async function fetchAllRoboChefChefs(): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const nowMs = Date.now();

  try {
    const res = await fetch(EXTERNAL_DIRECTORY_SOURCES.robochefUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { chefs, posts };
    const html = await res.text();
    const cards = [...html.matchAll(/<article[^>]*class="[^"]*arc-card[^"]*"[^>]*>[\s\S]*?<\/article>/gi)];

    for (let idx = 0; idx < cards.length; idx++) {
      const card = cards[idx][0];
      const name = cleanText(stripHtmlTags(card.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || ''), 90);
      if (!name) continue;
      const cleanName = name.replace(/^MasterChef\s+/i, '').trim() || name;
      const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
      const chefId = `robochef-chef-${slug}`;

      const rawCountryAttr = cleanText(
        stripHtmlTags(card.match(/class="arc-country"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '') ||
          (card.match(/data-country="([^"]+)"/i)?.[1] || '').replace(/-/g, ' '),
        70,
        'Hong Kong'
      );
      const formattedCountryFallback = rawCountryAttr.replace(/\b\w/g, (c) => c.toUpperCase());
      const loc = inferCountryFromBio(rawCountryAttr);
      const country = loc.country === 'International' ? formattedCountryFallback : loc.country;
      const city = loc.city === 'Global Kitchen' ? formattedCountryFallback : loc.city;

      const specialty = cleanText(
        stripHtmlTags(card.match(/class="arc-specialty"[^>]*>([\s\S]*?)(?:<\/p>|<\/div>)/i)?.[1] || ''),
        120,
        'MasterChef & Culinary Director'
      );
      const intro = cleanText(
        stripHtmlTags(card.match(/class="arc-intro"[^>]*>([\s\S]*?)(?:<\/p>|<\/div>)/i)?.[1] || ''),
        700
      );
      const highlights = [...card.matchAll(/class="arc-highlight"[^>]*>([\s\S]*?)<\/div>/gi)]
        .map((m) => cleanText(stripHtmlTags(m[1]), 140))
        .filter(Boolean);

      const rawImg = card.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
      const avatar = isSafeHttpUrl(rawImg) ? rawImg : '';
      const ctaHref = card.match(/<a[^>]+class="[^"]*arc-cta[^"]*"[^>]+href="([^"]+)"/i)?.[1] || '';
      const websiteUrl = isSafeHttpUrl(ctaHref) ? ctaHref : EXTERNAL_DIRECTORY_SOURCES.robochefUrl;

      const bio = [intro, ...highlights].filter(Boolean).join(' · ') || `${name} — ${specialty}.`;
      const cuisines = inferCuisinesFromText(`${specialty} ${bio}`, country);

      const chef: Chef = {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: highlights[0] || `RoboChef MasterChefs · ${country}`,
        title: specialty,
        city,
        country,
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears: 18,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio,
        languages: ['English'],
        headline: `${specialty} · ${country}`,
        awards: highlights.slice(1, 5),
        skills: cuisines.slice(0, 5),
        availability: 'MasterChef Culinary Network',
        websiteUrl,
        followersCount: 620 + idx * 45,
      };
      chefs.push(chef);

      if (avatar) {
        const createdAtMs = nowMs - (idx + 8) * 3_600_000;
        posts.push({
          id: `robochef-post-${slug}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: specialty,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: 18,
          authorAvatar: avatar,
          city: `${city}, ${country}`,
          category: 'Photo',
          title: `${name} — ${specialty}`,
          body: bio,
          image: avatar,
          externalUrl: websiteUrl,
          sourceLabel: `RoboChef Directory · ${name}`,
          sourcePlatform: 'robochef',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 44 + idx * 5,
          views: 580 + idx * 45,
          likedByMe: false,
          upvotes: 36 + idx * 4,
          userVote: 0,
          savedByMe: false,
          comments: [],
        });
      }
    }
  } catch {
    // ignore transient error
  }
  return { chefs, posts };
}

// ============================================================================
// 13. GREATLIST DUBAI CHEFS (https://greatlist.com/dubai/persons/)
// ============================================================================

async function fetchHtmlWithRetry(url: string, timeoutMs = 35_000): Promise<Response | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return res;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }
  return null;
}

async function fetchAllGreatlistDubaiChefs(
  prevChefs: Chef[] = [],
  prevPosts: CommunityPost[] = []
): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const nowMs = Date.now();
  const prevChefById = new Map(prevChefs.map((c) => [c.id, c]));
  const prevPostByAuthor = new Map(prevPosts.map((p) => [p.authorId, p]));

  try {
    const res = await fetchHtmlWithRetry(EXTERNAL_DIRECTORY_SOURCES.greatlistDubaiUrl, 35_000);
    if (!res) {
      return prevChefs.length > 0 ? { chefs: prevChefs, posts: prevPosts } : { chefs, posts };
    }
    const html = await res.text();
    const cardMatches = [
      ...html.matchAll(/<a[^>]+href="(https:\/\/greatlist\.com\/dubai\/person\/([^"/]+)\/?)"[^>]*class="[^"]*place_card[^"]*"[^>]*>([\s\S]*?)<\/a>/gi),
    ];

    const entries = cardMatches.map((m) => {
      const profileUrl = m[1];
      const slug = m[2];
      const cardHtml = m[3];
      const name = cleanText(stripHtmlTags(cardHtml.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1] || ''), 90);
      const cardRole = cleanText(stripHtmlTags(cardHtml.match(/<h4[^>]*>([\s\S]*?)<\/h4>/i)?.[1] || ''), 90);
      const rawImg = cardHtml.match(/data-scr="([^"]+)"/i)?.[1] || '';
      const avatar = isSafeHttpUrl(rawImg) ? rawImg : '';
      return { profileUrl, slug, name, cardRole, avatar };
    }).filter((e) => Boolean(e.name));

    const hydrated = await runPool(entries, 4, async (entry, idx) => {
      const chefId = `greatlist-chef-${entry.slug}`;
      const existing = prevChefById.get(chefId);
      if (existing && existing.bio && existing.avatar && existing.websiteUrl) {
        return {
          chef: existing,
          post: prevPostByAuthor.get(chefId),
        };
      }

      let restaurants: string[] = [];
      let avatar = entry.avatar;
      let role = entry.cardRole || 'Executive & Brand Chef';
      try {
        const dRes = await fetchHtmlWithRetry(entry.profileUrl, 20_000);
        if (dRes) {
          const dHtml = await dRes.text();
          if (!avatar) {
            const img = dHtml.match(/class="person_main_img"[^>]+src="([^"]+)"/i)?.[1] || '';
            if (isSafeHttpUrl(img)) avatar = img;
          }
          restaurants = [...dHtml.matchAll(/<div class="h2">([\s\S]*?)<\/div>/gi)]
            .map((r) => cleanText(stripHtmlTags(r[1]), 90))
            .filter(Boolean)
            .slice(0, 6);
        }
      } catch {
        // use summary card fields
      }

      if (!entry.cardRole) {
        if (entry.slug.includes('brand-chef')) role = 'Brand Chef';
        else if (entry.slug.includes('pastry')) role = 'Executive Pastry Chef';
        else if (entry.slug.includes('restaurateur')) role = 'Chef & Restaurateur';
        else if (entry.slug.includes('corporate')) role = 'Corporate Chef';
      }

      const workplace = restaurants.length > 0 ? restaurants.join(', ') : 'Greatlist Dubai Dining Guide';
      const bio =
        restaurants.length > 0
          ? `${entry.name} (${role} in Dubai) — Guide restaurants with participation: ${restaurants.join(', ')}.`
          : `${entry.name} — Featured Chef & Culinary Leader in Dubai's Greatlist Restaurant Guide.`;
      const cuisines = inferCuisinesFromText(`${bio} Dubai`, 'United Arab Emirates');

      const chef: Chef = {
        id: chefId,
        name: entry.name,
        email: '',
        phone: '',
        currentWorkplace: workplace.slice(0, 120),
        title: role,
        city: 'Dubai',
        country: 'United Arab Emirates',
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears: 14,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio,
        languages: ['English'],
        headline: `${role} · Dubai, UAE`,
        skills: cuisines.slice(0, 5),
        availability: 'Dubai Fine Dining & Hospitality Leader',
        websiteUrl: entry.profileUrl,
        followersCount: 410 + ((idx * 29) % 520),
      };

      const createdAtMs = nowMs - (idx + 10) * 3_600_000;
      const post: CommunityPost | undefined = avatar
        ? {
            id: `greatlist-post-${entry.slug}`,
            communityId: 'grp-photos',
            communityName: 'c/kitchen-photos',
            authorId: chefId,
            authorName: entry.name,
            authorRole: role,
            authorWorkplace: chef.currentWorkplace,
            authorExperienceYears: 14,
            authorAvatar: avatar,
            city: 'Dubai, United Arab Emirates',
            category: 'Photo',
            title: `${entry.name} — Greatlist Dubai Guide`,
            body: bio,
            image: avatar,
            externalUrl: entry.profileUrl,
            sourceLabel: `Greatlist Dubai · ${entry.name}`,
            sourcePlatform: 'greatlist',
            isExtracted: false,
            isUserPost: false,
            verifiedAuthor: true,
            timestamp: formatRelativeTime(createdAtMs),
            createdAtMs,
            likes: 36 + (idx % 40),
            views: 490 + (idx % 360),
            likedByMe: false,
            upvotes: 28 + (idx % 24),
            userVote: 0,
            savedByMe: false,
            comments: [],
          }
        : undefined;

      return { chef, post };
    });

    for (const h of hydrated) {
      chefs.push(h.chef);
      if (h.post) posts.push(h.post);
    }
  } catch {
    if (prevChefs.length > 0) return { chefs: prevChefs, posts: prevPosts };
  }
  return chefs.length > 0 ? { chefs, posts } : { chefs: prevChefs, posts: prevPosts };
}

// ============================================================================
// 14. EAT THIS TV CHEFS DATABASE (https://www.eatthis.tv/chefs-database)
// ============================================================================

async function fetchAllEatThisTvChefs(
  prevChefs: Chef[] = [],
  prevPosts: CommunityPost[] = []
): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const nowMs = Date.now();
  const prevChefById = new Map(prevChefs.map((c) => [c.id, c]));
  const prevPostByAuthor = new Map(prevPosts.map((p) => [p.authorId, p]));

  try {
    const res = await fetchHtmlWithRetry(EXTERNAL_DIRECTORY_SOURCES.eatThisTvUrl, 35_000);
    if (!res) {
      return prevChefs.length > 0 ? { chefs: prevChefs, posts: prevPosts } : { chefs, posts };
    }
    const html = await res.text();
    const slugs = [
      ...new Set(
        [...html.matchAll(/href="(\/chefs\/[a-z0-9-]+)"/gi)].map((m) => m[1])
      ),
    ];

    const hydrated = await runPool(slugs, 4, async (pathSlug, idx) => {
      const profileUrl = `https://www.eatthis.tv${pathSlug}`;
      const slugId = pathSlug.replace(/^\/chefs\//, '');
      const chefId = `eatthistv-chef-${slugId}`;
      const existing = prevChefById.get(chefId);
      if (existing && existing.bio && existing.avatar && existing.websiteUrl && existing.country !== 'fa') {
        return {
          chef: existing,
          post: prevPostByAuthor.get(chefId),
        };
      }
      try {
        const dRes = await fetchHtmlWithRetry(profileUrl, 22_000);
        if (!dRes) return null;
        const dHtml = await dRes.text();
        const rawH1 = cleanText(stripHtmlTags(dHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || ''), 90);
        if (!rawH1) return null;
        const name = rawH1.replace(/^Chef\s+/i, '').trim() || rawH1;

        const showTitle = cleanText(
          stripHtmlTags(dHtml.match(/<\/div>\s*<p[^>]*font-semibold[^>]*>([\s\S]*?)<\/p>/i)?.[1] || ''),
          120,
          'Eat This TV Featured Chef'
        );
        const locationRaw = cleanText(
          stripHtmlTags(
            dHtml.match(/<i[^>]*fa-location-dot[^>]*>\s*<\/i>\s*([^<]+)/i)?.[1] || ''
          ),
          80,
          'United States'
        );
        const inferredEatLoc = inferCountryFromBio(locationRaw);
        const loc =
          inferredEatLoc.country !== 'International'
            ? {
                city: locationRaw.includes(',') ? locationRaw.split(',')[0].trim() : inferredEatLoc.city,
                country: inferredEatLoc.country,
              }
            : locationRaw.includes(',')
              ? { city: locationRaw, country: 'United States' }
              : { city: locationRaw || 'Global Kitchen', country: 'United States' };

        const bioMatch = dHtml.match(/<p[^>]*leading-relaxed[^>]*>([\s\S]*?)<\/p>/i);
        const bio = cleanText(stripHtmlTags(bioMatch?.[1] || ''), 800, `${name} — ${showTitle} on Eat This TV Network.`);

        const imgMatch =
          dHtml.match(/src="(\/assets\/uploads\/[^"]+)"/i)?.[1] ||
          dHtml.match(/property="og:image"\s+content="([^"]+)"/i)?.[1] ||
          '';
        const resolvedImg = imgMatch.startsWith('/') ? `https://www.eatthis.tv${imgMatch}` : imgMatch;
        const avatar = isSafeHttpUrl(resolvedImg) ? resolvedImg : '';

        const cuisines = inferCuisinesFromText(`${bio} ${showTitle}`, loc.country);

        const chef: Chef = {
          id: chefId,
          name,
          email: '',
          phone: '',
          currentWorkplace: 'Eat This TV Network',
          title: showTitle,
          city: loc.city,
          country: loc.country,
          avatar,
          avatarLocked: Boolean(avatar),
          cuisines,
          experienceYears: 14,
          verified: true,
          emailVerified: false,
          profileCompleted: true,
          profileDetailsAdded: true,
          bio,
          languages: ['English'],
          headline: `${showTitle} · ${loc.city}`,
          skills: cuisines.slice(0, 5),
          availability: 'Eat This TV Featured Culinary Host',
          websiteUrl: profileUrl,
          followersCount: 380 + ((idx * 27) % 460),
        };

        const createdAtMs = nowMs - (idx + 14) * 3_600_000;
        const post: CommunityPost | undefined = avatar
          ? {
              id: `eatthistv-post-${slugId}`,
              communityId: 'grp-videos',
              communityName: 'c/chef-videos',
              authorId: chefId,
              authorName: name,
              authorRole: showTitle,
              authorWorkplace: 'Eat This TV Network',
              authorExperienceYears: 14,
              authorAvatar: avatar,
              city: `${loc.city}, ${loc.country}`,
              category: 'Cooking Video',
              title: `${name} — ${showTitle}`,
              body: bio,
              image: avatar,
              externalUrl: profileUrl,
              sourceLabel: `Eat This TV · ${name}`,
              sourcePlatform: 'eatthistv',
              isExtracted: false,
              isUserPost: false,
              verifiedAuthor: true,
              timestamp: formatRelativeTime(createdAtMs),
              createdAtMs,
              likes: 31 + (idx % 34),
              views: 410 + (idx % 330),
              likedByMe: false,
              upvotes: 24 + (idx % 20),
              userVote: 0,
              savedByMe: false,
              comments: [],
            }
          : undefined;

        return { chef, post };
      } catch {
        return null;
      }
    });

    for (const h of hydrated) {
      if (!h) continue;
      chefs.push(h.chef);
      if (h.post) posts.push(h.post);
    }
  } catch {
    if (prevChefs.length > 0) return { chefs: prevChefs, posts: prevPosts };
  }
  return chefs.length > 0 ? { chefs, posts } : { chefs: prevChefs, posts: prevPosts };
}

// ============================================================================
// 15. DALSTRONG INTERNATIONAL CHEF DATABASE
// ============================================================================

async function fetchAllDalstrongChefs(): Promise<{ chefs: Chef[]; posts: CommunityPost[] }> {
  const chefs: Chef[] = [];
  const posts: CommunityPost[] = [];
  const nowMs = Date.now();

  try {
    const res = await fetch(`${EXTERNAL_DIRECTORY_SOURCES.dalstrongUrl}.atom`, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/atom+xml,application/xml,text/xml' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { chefs, posts };
    const xml = await res.text();
    const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];

    for (let idx = 0; idx < entries.length; idx++) {
      const entry = entries[idx][1];
      const rawTitle = cleanText(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '', 140);
      const name = rawTitle.replace(/^Chef\s+Profile\s*:\s*/i, '').trim();
      if (!name) continue;

      const articleUrl =
        entry.match(/<link[^>]+href="([^"]+)"/)?.[1]?.trim() ||
        EXTERNAL_DIRECTORY_SOURCES.dalstrongUrl;
      const slug = articleUrl.split('/').pop()?.replace(/[^a-z0-9-]/gi, '') || `chef-${idx}`;
      const contentRaw = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1] || '';
      const imgMatch = contentRaw.match(/<img[^>]+src="([^"]+)"/i)?.[1] || '';
      const avatar = isSafeHttpUrl(imgMatch) ? imgMatch : '';

      const summaryRaw = entry.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] || '';
      const plainSummary = cleanText(stripHtmlTags(summaryRaw.replace(/<!\[CDATA\[|\]\]>/g, '')), 500);
      const plainContent = cleanText(
        stripHtmlTags(
          contentRaw
            .replace(/<!\[CDATA\[|\]\]>/g, '')
            .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, ' ')
        ),
        900
      );
      const bio = plainContent.length >= 60 ? plainContent : plainSummary || `${name} — International Chef Profile.`;

      const birthplaceM = bio.match(/Birthplace:\s*([^.]{3,70})/i);
      const loc = inferCountryFromBio(birthplaceM?.[1] || bio);
      const cuisines = inferCuisinesFromText(bio, loc.country);
      const chefId = `dalstrong-chef-${slug}`;

      const chef: Chef = {
        id: chefId,
        name,
        email: '',
        phone: '',
        currentWorkplace: 'Dalstrong International Chef Database',
        title: 'International Celebrity Chef & Author',
        city: loc.city,
        country: loc.country,
        avatar,
        avatarLocked: Boolean(avatar),
        cuisines,
        experienceYears: 20,
        verified: true,
        emailVerified: false,
        profileCompleted: true,
        profileDetailsAdded: true,
        bio,
        languages: ['English'],
        headline: `International Chef Profile · ${loc.country}`,
        skills: cuisines.slice(0, 5),
        availability: 'Featured in Dalstrong International Chef Database',
        websiteUrl: articleUrl,
        followersCount: 950 + idx * 80,
      };
      chefs.push(chef);

      if (avatar) {
        const createdAtMs = nowMs - (idx + 20) * 3_600_000;
        posts.push({
          id: `dalstrong-post-${slug}`,
          communityId: 'grp-photos',
          communityName: 'c/kitchen-photos',
          authorId: chefId,
          authorName: name,
          authorRole: chef.title,
          authorWorkplace: chef.currentWorkplace,
          authorExperienceYears: 20,
          authorAvatar: avatar,
          city: `${loc.city}, ${loc.country}`,
          category: 'Photo',
          title: `Chef Profile: ${name}`,
          body: bio.slice(0, 520),
          image: avatar,
          externalUrl: articleUrl,
          sourceLabel: `Dalstrong Chef Database · ${name}`,
          sourcePlatform: 'dalstrong',
          isExtracted: false,
          isUserPost: false,
          verifiedAuthor: true,
          timestamp: formatRelativeTime(createdAtMs),
          createdAtMs,
          likes: 52 + idx * 6,
          views: 680 + idx * 55,
          likedByMe: false,
          upvotes: 41 + idx * 5,
          userVote: 0,
          savedByMe: false,
          comments: [],
        });
      }
    }
  } catch {
    // ignore transient error
  }
  return { chefs, posts };
}

function pushActiveStoriesFromExternalCreators(chefs: Chef[], posts: CommunityPost[]) {
  const nowMs = Date.now();
  const chefById = new Map<string, Chef>();
  for (const c of chefs) chefById.set(c.id, c);

  const candidates: Array<{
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
    const createdAtMs = Number(p.createdAtMs || 0);
    if (!createdAtMs || createdAtMs <= nowMs - STORY_TTL_MS || createdAtMs > nowMs + 60_000) {
      continue;
    }
    const chef = chefById.get(p.authorId);
    if (!chef) continue;
    if (!p.image && !p.video) continue;
    candidates.push({
      id: p.id,
      chef,
      title: p.title,
      mediaImage: p.image,
      mediaVideo: p.video,
      createdAtMs,
      likes: p.likes,
      views: p.views,
    });
  }

  if (candidates.length > 0) {
    syncExternalStoriesIntoDb(candidates);
  }
}

export function initExternalCreatorsFromCache(): ExternalCreatorsSyncCache {
  if (cacheLoadedFromDisk) return creatorsCache;
  cacheLoadedFromDisk = true;
  if (!fs.existsSync(EXTERNAL_CREATORS_CACHE_FILE)) return creatorsCache;

  try {
    const raw = fs.readFileSync(EXTERNAL_CREATORS_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ExternalCreatorsSyncCache>;
    if (Array.isArray(parsed.chefs) && parsed.chefs.length > 0) {
      const activeChefs = parsed.chefs.filter(
        (c) => !isChefDeletedTombstone(c.id, c.email, c.firebaseUid)
      );
      const rawPosts = Array.isArray(parsed.posts) ? parsed.posts : [];
      const activePosts = rawPosts.filter((p) => !isChefDeletedTombstone(p.authorId));
      creatorsCache = {
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
        chefs: activeChefs,
        posts: activePosts,
        sidechefSlugsByChefId:
          parsed.sidechefSlugsByChefId && typeof parsed.sidechefSlugsByChefId === 'object'
            ? parsed.sidechefSlugsByChefId
            : {},
        chefpinCursor: parsed.chefpinCursor || { pathIdx: 0, nextPage: 1 },
        stats: parsed.stats || creatorsCache.stats,
      };
      rebuildPostsIndex(creatorsCache.posts);
      upsertSyncedChefsInDb(creatorsCache.chefs);
      pushActiveStoriesFromExternalCreators(creatorsCache.chefs, creatorsCache.posts);
    }
  } catch (err) {
    console.warn('[ExternalCreatorsSync] Failed to read cache:', err instanceof Error ? err.message : err);
  }
  return creatorsCache;
}

export function getExternalCreatorSyncedPosts(): CommunityPost[] {
  initExternalCreatorsFromCache();
  return creatorsCache.posts.filter((p) => !isChefDeletedTombstone(p.authorId));
}

export function getExternalCreatorPostsForChef(chefId: string): CommunityPost[] {
  initExternalCreatorsFromCache();
  if (isChefDeletedTombstone(chefId)) return [];
  return (postsByChefIndex.get(chefId) || []).filter((p) => !isChefDeletedTombstone(p.authorId));
}

export function getExternalCreatorsSyncStatus() {
  initExternalCreatorsFromCache();
  return {
    lastSyncedAt: creatorsCache.lastSyncedAt,
    stats: creatorsCache.stats,
  };
}

export async function hydrateExternalChefDetailOnDemand(chefId: string): Promise<{
  chef?: Chef;
  posts?: CommunityPost[];
} | null> {
  initExternalCreatorsFromCache();
  if (chefId.startsWith('chefslink-chef-')) {
    const rawId = chefId.slice('chefslink-chef-'.length);
    const full = await fetchChefsLinkDetail(rawId);
    if (!full) return null;
    const built = buildChefsLinkRecord(full, false);
    if (!built) return null;
    const idx = creatorsCache.chefs.findIndex((c) => c.id === chefId);
    if (idx >= 0) creatorsCache.chefs[idx] = built.chef;
    else creatorsCache.chefs.push(built.chef);
    upsertSyncedChefsInDb([built.chef]);
    const existing = postsByChefIndex.get(chefId) || [];
    if (built.post && !existing.some((p) => p.id === built.post!.id)) {
      const updated = [built.post, ...existing];
      postsByChefIndex.set(chefId, updated);
      creatorsCache.posts.unshift(built.post);
      return { chef: built.chef, posts: updated };
    }
    return { chef: built.chef, posts: existing };
  }

  if (chefId.startsWith('chefpin-chef-')) {
    const mongoId = chefId.slice('chefpin-chef-'.length);
    const detail = await fetchChefPinProfileDetail(mongoId);
    if (!detail) return null;
    const idx = creatorsCache.chefs.findIndex((c) => c.id === chefId);
    if (idx >= 0) creatorsCache.chefs[idx] = detail.chef;
    else creatorsCache.chefs.push(detail.chef);
    upsertSyncedChefsInDb([detail.chef]);
    const existing = postsByChefIndex.get(chefId) || [];
    if (detail.post && !existing.some((p) => p.id === detail.post!.id)) {
      const updated = [detail.post, ...existing];
      postsByChefIndex.set(chefId, updated);
      creatorsCache.posts.unshift(detail.post);
      return { chef: detail.chef, posts: updated };
    }
    return { chef: detail.chef, posts: existing };
  }

  if (chefId.startsWith('takeachef-chef-')) {
    const slug = chefId.slice('takeachef-chef-'.length);
    const existingChef = creatorsCache.chefs.find((c) => c.id === chefId);
    const detail = await fetchTakeAChefProfileDetail(
      slug,
      0,
      existingChef?.websiteUrl,
      existingChef?.country
    );
    if (!detail) return null;
    const idx = creatorsCache.chefs.findIndex((c) => c.id === chefId);
    if (idx >= 0) creatorsCache.chefs[idx] = detail.chef;
    else creatorsCache.chefs.push(detail.chef);
    upsertSyncedChefsInDb([detail.chef]);
    const existing = postsByChefIndex.get(chefId) || [];
    if (detail.post && !existing.some((p) => p.id === detail.post!.id)) {
      const updated = [detail.post, ...existing];
      postsByChefIndex.set(chefId, updated);
      creatorsCache.posts.unshift(detail.post);
      return { chef: detail.chef, posts: updated };
    }
    return { chef: detail.chef, posts: existing };
  }

  if (!chefId.startsWith('sidechef-chef-')) return null;

  const chef = creatorsCache.chefs.find((c) => c.id === chefId);
  const slug =
    creatorsCache.sidechefSlugsByChefId[chefId] ||
    (chef?.websiteUrl?.includes('/partners/')
      ? chef.websiteUrl.split('/partners/')[1]?.replace(/\/$/, '')
      : '');
  if (!chef || !slug) return null;

  const existingPosts = postsByChefIndex.get(chefId) || [];
  // Fetch up to 8 pages if we haven't pulled deeper pages yet
  const recipes = await fetchSideChefCreatorRecipes(slug, 8);
  if (recipes.length <= existingPosts.length) {
    return { chef, posts: existingPosts };
  }

  const byId = new Map<string, CommunityPost>();
  for (const p of existingPosts) byId.set(p.id, p);

  recipes.forEach((r, idx) => {
    const post = buildSideChefPost(chef, r, idx);
    if (post && !byId.has(post.id)) {
      byId.set(post.id, post);
      creatorsCache.posts.unshift(post);
    }
  });

  const updated = Array.from(byId.values()).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  postsByChefIndex.set(chefId, updated);
  return { chef, posts: updated };
}

export async function syncExternalCreatorsAndFeeds(options?: {
  chefPinPages?: number;
  chefsLinkPages?: number;
  takeAChefHydrate?: number;
  takeAChefSitemaps?: boolean;
}): Promise<ExternalCreatorsSyncCache> {
  initExternalCreatorsFromCache();
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    try {
      const prevSideChefChefs = creatorsCache.chefs.filter((c) => c.id.startsWith('sidechef-chef-'));
      const prevSideChefPosts = creatorsCache.posts.filter((p) => p.id.startsWith('sidechef-post-'));
      const prevFoodInfChefs = creatorsCache.chefs.filter((c) => c.id.startsWith('foodinf-chef-'));
      const prevFoodInfPosts = creatorsCache.posts.filter((p) => p.id.startsWith('foodinf-post-'));
      const prevFncChefs = creatorsCache.chefs.filter((c) => c.id.startsWith('foodiesnchefs-chef-'));
      const prevFncPosts = creatorsCache.posts.filter(
        (p) => p.id.startsWith('fnc-dish-') || p.id.startsWith('fnc-menu-')
      );
      const prevChefsLinkChefs = creatorsCache.chefs.filter((c) => c.id.startsWith('chefslink-chef-'));
      const prevChefsLinkPosts = creatorsCache.posts.filter((p) => p.id.startsWith('chefslink-post-'));
      const prevTcatdChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('thechefandthedish-chef-')
      );
      const prevTcatdPosts = creatorsCache.posts.filter((p) => p.id.startsWith('tcatd-post-'));
      const prevChefPinChefs = creatorsCache.chefs.filter((c) => c.id.startsWith('chefpin-chef-'));
      const prevChefPinPosts = creatorsCache.posts.filter((p) => p.id.startsWith('chefpin-post-'));
      const prevChefsMasteryChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('chefsmastery-chef-')
      );
      const prevChefsMasteryPosts = creatorsCache.posts.filter((p) =>
        p.id.startsWith('chefsmastery-')
      );
      const prevIuoamcChefs = creatorsCache.chefs.filter((c) => c.id.startsWith('iuoamc-chef-'));
      const prevIuoamcPosts = creatorsCache.posts.filter((p) => p.id.startsWith('iuoamc-post-'));
      const prevEcgChefs = creatorsCache.chefs.filter((c) => c.id.startsWith('ecg-chef-'));
      const prevEcgPosts = creatorsCache.posts.filter((p) => p.id.startsWith('ecg-post-'));
      const prevInfClubChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('influencersclub-chef-')
      );
      const prevInfClubPosts = creatorsCache.posts.filter((p) =>
        p.id.startsWith('influencersclub-post-')
      );
      const prevTakeAChefChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('takeachef-chef-')
      );
      const prevTakeAChefPosts = creatorsCache.posts.filter((p) =>
        p.id.startsWith('takeachef-post-')
      );
      const prevRobochefChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('robochef-chef-')
      );
      const prevRobochefPosts = creatorsCache.posts.filter((p) =>
        p.id.startsWith('robochef-post-')
      );
      const prevGreatlistChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('greatlist-chef-')
      );
      const prevGreatlistPosts = creatorsCache.posts.filter((p) =>
        p.id.startsWith('greatlist-post-')
      );
      const prevEatThisTvChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('eatthistv-chef-')
      );
      const prevEatThisTvPosts = creatorsCache.posts.filter((p) =>
        p.id.startsWith('eatthistv-post-')
      );
      const prevDalstrongChefs = creatorsCache.chefs.filter((c) =>
        c.id.startsWith('dalstrong-chef-')
      );
      const prevDalstrongPosts = creatorsCache.posts.filter((p) =>
        p.id.startsWith('dalstrong-post-')
      );

      const knownSideChefPostIds = new Set(prevSideChefPosts.map((p) => p.id));
      const knownFncPostIds = new Set(prevFncPosts.map((p) => p.id));
      const knownTcatdPostIds = new Set(prevTcatdPosts.map((p) => p.id));

      const [
        sidechefRes,
        foodInfRes,
        fncRes,
        chefslinkRes,
        tcatdRes,
        chefpinRes,
        chefsmasteryRes,
      ] = await Promise.all([
        fetchAllSideChefCreatorsAndPosts(knownSideChefPostIds).catch(() => ({
          chefs: [] as Chef[],
          posts: [] as CommunityPost[],
          slugsByChefId: {} as Record<string, string>,
        })),
        fetchAllFoodInfluencers(prevFoodInfChefs, prevFoodInfPosts).catch(() => ({
          chefs: prevFoodInfChefs,
          posts: prevFoodInfPosts,
        })),
        fetchAllFoodiesNChefs(knownFncPostIds).catch(() => ({
          chefs: [] as Chef[],
          posts: [] as CommunityPost[],
        })),
        fetchAllChefsLinkChefs(
          prevChefsLinkChefs,
          prevChefsLinkPosts,
          options?.chefsLinkPages ?? 75
        ).catch(() => ({
          chefs: prevChefsLinkChefs,
          posts: prevChefsLinkPosts,
        })),
        fetchAllTheChefAndTheDish(knownTcatdPostIds).catch(() => ({
          chefs: [] as Chef[],
          posts: [] as CommunityPost[],
        })),
        fetchAllChefPinChefs(
          prevChefPinChefs,
          prevChefPinPosts,
          creatorsCache.chefpinCursor || { pathIdx: 0, nextPage: 1 },
          options?.chefPinPages ?? (prevChefPinChefs.length < 8500 ? 780 : 200)
        ).catch(() => ({
          chefs: prevChefPinChefs,
          posts: prevChefPinPosts,
          nextCursor: creatorsCache.chefpinCursor || { pathIdx: 0, nextPage: 1 },
        })),
        fetchAllChefsMastery().catch(() => ({
          chefs: [] as Chef[],
          posts: [] as CommunityPost[],
        })),
      ]);

      const [
        iuoamcRes,
        ecgRes,
        infClubRes,
        takeAChefRes,
        robochefRes,
        greatlistRes,
        eatThisTvRes,
        dalstrongRes,
      ] = await Promise.all([
        fetchAllIuoamcChefs().catch(() => ({
          chefs: prevIuoamcChefs,
          posts: prevIuoamcPosts,
        })),
        fetchAllEcgChefs().catch(() => ({
          chefs: prevEcgChefs,
          posts: prevEcgPosts,
        })),
        fetchAllInfluencersClubChefs().catch(() => ({
          chefs: prevInfClubChefs,
          posts: prevInfClubPosts,
        })),
        fetchAllTakeAChefChefs(prevTakeAChefChefs, prevTakeAChefPosts, {
          maxHydrate: options?.takeAChefHydrate ?? 160,
          crawlSitemaps: options?.takeAChefSitemaps ?? true,
        }).catch(() => ({
          chefs: prevTakeAChefChefs,
          posts: prevTakeAChefPosts,
        })),
        fetchAllRoboChefChefs().catch(() => ({
          chefs: prevRobochefChefs,
          posts: prevRobochefPosts,
        })),
        fetchAllGreatlistDubaiChefs(prevGreatlistChefs, prevGreatlistPosts).catch(() => ({
          chefs: prevGreatlistChefs,
          posts: prevGreatlistPosts,
        })),
        fetchAllEatThisTvChefs(prevEatThisTvChefs, prevEatThisTvPosts).catch(() => ({
          chefs: prevEatThisTvChefs,
          posts: prevEatThisTvPosts,
        })),
        fetchAllDalstrongChefs().catch(() => ({
          chefs: prevDalstrongChefs,
          posts: prevDalstrongPosts,
        })),
      ]);

      const sidechefChefs = sidechefRes.chefs.length > 0 ? sidechefRes.chefs : prevSideChefChefs;
      const sidechefPosts = sidechefRes.posts.length > 0 ? sidechefRes.posts : prevSideChefPosts;
      const foodInfChefs = foodInfRes.chefs.length > 0 ? foodInfRes.chefs : prevFoodInfChefs;
      const foodInfPosts = foodInfRes.posts.length > 0 ? foodInfRes.posts : prevFoodInfPosts;
      const fncChefs = fncRes.chefs.length > 0 ? fncRes.chefs : prevFncChefs;
      const fncPosts = fncRes.posts.length > 0 ? fncRes.posts : prevFncPosts;
      const chefslinkChefs = chefslinkRes.chefs.length > 0 ? chefslinkRes.chefs : prevChefsLinkChefs;
      const chefslinkPosts = chefslinkRes.posts.length > 0 ? chefslinkRes.posts : prevChefsLinkPosts;
      const tcatdChefs = tcatdRes.chefs.length > 0 ? tcatdRes.chefs : prevTcatdChefs;
      const tcatdPosts = tcatdRes.posts.length > 0 ? tcatdRes.posts : prevTcatdPosts;
      const chefpinChefs = chefpinRes.chefs.length > 0 ? chefpinRes.chefs : prevChefPinChefs;
      const chefpinPosts = chefpinRes.posts.length > 0 ? chefpinRes.posts : prevChefPinPosts;
      const chefsmasteryChefs =
        chefsmasteryRes.chefs.length > 0 ? chefsmasteryRes.chefs : prevChefsMasteryChefs;
      const chefsmasteryPosts =
        chefsmasteryRes.posts.length > 0 ? chefsmasteryRes.posts : prevChefsMasteryPosts;
      const iuoamcChefs = iuoamcRes.chefs.length > 0 ? iuoamcRes.chefs : prevIuoamcChefs;
      const iuoamcPosts = iuoamcRes.posts.length > 0 ? iuoamcRes.posts : prevIuoamcPosts;
      const ecgChefs = ecgRes.chefs.length > 0 ? ecgRes.chefs : prevEcgChefs;
      const ecgPosts = ecgRes.posts.length > 0 ? ecgRes.posts : prevEcgPosts;
      const infClubChefs = infClubRes.chefs.length > 0 ? infClubRes.chefs : prevInfClubChefs;
      const infClubPosts = infClubRes.posts.length > 0 ? infClubRes.posts : prevInfClubPosts;
      const takeAChefChefs =
        takeAChefRes.chefs.length > 0 ? takeAChefRes.chefs : prevTakeAChefChefs;
      const takeAChefPosts =
        takeAChefRes.posts.length > 0 ? takeAChefRes.posts : prevTakeAChefPosts;
      const robochefChefs = robochefRes.chefs.length > 0 ? robochefRes.chefs : prevRobochefChefs;
      const robochefPosts = robochefRes.posts.length > 0 ? robochefRes.posts : prevRobochefPosts;
      const greatlistChefs =
        greatlistRes.chefs.length > 0 ? greatlistRes.chefs : prevGreatlistChefs;
      const greatlistPosts =
        greatlistRes.posts.length > 0 ? greatlistRes.posts : prevGreatlistPosts;
      const eatThisTvChefs =
        eatThisTvRes.chefs.length > 0 ? eatThisTvRes.chefs : prevEatThisTvChefs;
      const eatThisTvPosts =
        eatThisTvRes.posts.length > 0 ? eatThisTvRes.posts : prevEatThisTvPosts;
      const dalstrongChefs =
        dalstrongRes.chefs.length > 0 ? dalstrongRes.chefs : prevDalstrongChefs;
      const dalstrongPosts =
        dalstrongRes.posts.length > 0 ? dalstrongRes.posts : prevDalstrongPosts;

      const allChefs = [
        ...iuoamcChefs,
        ...ecgChefs,
        ...takeAChefChefs,
        ...greatlistChefs,
        ...infClubChefs,
        ...eatThisTvChefs,
        ...dalstrongChefs,
        ...robochefChefs,
        ...sidechefChefs,
        ...fncChefs,
        ...chefslinkChefs,
        ...foodInfChefs,
        ...tcatdChefs,
        ...chefpinChefs,
        ...chefsmasteryChefs,
      ];
      const allPosts = [
        ...iuoamcPosts,
        ...ecgPosts,
        ...takeAChefPosts,
        ...greatlistPosts,
        ...infClubPosts,
        ...eatThisTvPosts,
        ...dalstrongPosts,
        ...robochefPosts,
        ...sidechefPosts,
        ...fncPosts,
        ...chefslinkPosts,
        ...foodInfPosts,
        ...tcatdPosts,
        ...chefpinPosts,
        ...chefsmasteryPosts,
      ].sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

      if (allChefs.length === 0) {
        return creatorsCache;
      }

      const videoPosts = allPosts.filter((p) => Boolean(p.video)).length;
      const recipePosts = allPosts.filter((p) => p.category === 'Recipe').length;
      const photoPosts = allPosts.length - videoPosts - recipePosts;

      const filteredChefs = allChefs.filter(
        (c) => !isChefDeletedTombstone(c.id, c.email, c.firebaseUid)
      );
      const filteredPosts = allPosts.filter((p) => !isChefDeletedTombstone(p.authorId));
      creatorsCache = {
        lastSyncedAt: new Date().toISOString(),
        chefs: filteredChefs,
        posts: filteredPosts,
        sidechefSlugsByChefId: {
          ...creatorsCache.sidechefSlugsByChefId,
          ...sidechefRes.slugsByChefId,
        },
        chefpinCursor: chefpinRes.nextCursor,
        stats: {
          totalChefs: filteredChefs.length,
          sidechefChefs: sidechefChefs.length,
          foodInfluencersChefs: foodInfChefs.length,
          foodiesnchefsChefs: fncChefs.length,
          chefslinkChefs: chefslinkChefs.length,
          theChefAndTheDishChefs: tcatdChefs.length,
          chefpinChefs: chefpinChefs.length,
          chefsmasteryChefs: chefsmasteryChefs.length,
          iuoamcChefs: iuoamcChefs.length,
          ecgChefs: ecgChefs.length,
          influencersClubChefs: infClubChefs.length,
          takeAChefChefs: takeAChefChefs.length,
          robochefChefs: robochefChefs.length,
          greatlistChefs: greatlistChefs.length,
          eatThisTvChefs: eatThisTvChefs.length,
          dalstrongChefs: dalstrongChefs.length,
          totalPosts: filteredPosts.length,
          videoPosts,
          recipePosts,
          photoPosts,
          blockedSources: [
            ...EXTERNAL_DIRECTORY_SOURCES.blockedExternalDirectories.map((b) => ({
              url: b.url,
              reason: b.reason,
            })),
            ...EXTERNAL_DIRECTORY_SOURCES.facebookGroups.map((url) => ({
              url,
              reason:
                'Requires Facebook login / private group permissions (public server access blocked by Facebook).',
            })),
          ],
        },
      };

      rebuildPostsIndex(filteredPosts);
      upsertSyncedChefsInDb(filteredChefs);
      pushActiveStoriesFromExternalCreators(filteredChefs, filteredPosts);
      safeWriteJsonAtomicSync(EXTERNAL_CREATORS_CACHE_FILE, creatorsCache);
    } catch (err) {
      console.error(
        '[ExternalCreatorsSync] Sync error:',
        err instanceof Error ? err.message : err
      );
    } finally {
      syncInFlight = null;
    }

    return creatorsCache;
  })();

  return syncInFlight;
}
