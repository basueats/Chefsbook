import fs from 'fs';
import type { Chef, CommunityPost } from '../src/types.ts';
import { upgradeImageUrlToHd } from '../src/utils/hdImageUrl.ts';
import { upsertSyncedChefsInDb } from './chefStore.ts';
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
    totalPosts: 0,
    videoPosts: 0,
    recipePosts: 0,
    photoPosts: 0,
    blockedSources: EXTERNAL_DIRECTORY_SOURCES.facebookGroups.map((url) => ({
      url,
      reason: 'Requires Facebook login / private group permissions (public server access blocked by Facebook).',
    })),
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
  existingPosts: CommunityPost[]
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
          qty: '10',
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

  if (rawById.size === 0) {
    return { chefs: existingChefs, posts: existingPosts };
  }

  const existingIds = new Set(existingChefs.map((c) => c.id));
  const isInitialBootstrap = existingChefs.length === 0;
  const targetProfiles = Array.from(rawById.values());

  // Enrich up to 120 unhydrated chefs per sync cycle with full bio/experience/images
  const toHydrate = targetProfiles.filter(
    (p) => !existingIds.has(`chefslink-chef-${p.id}`) || !existingChefs.find((c) => c.id === `chefslink-chef-${p.id}`)?.avatar
  ).slice(0, 120);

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
  'https://chefpin.com/hire',
  'https://chefpin.com/ae/hire',
  'https://chefpin.com/us/hire',
  'https://chefpin.com/gb/hire',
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
  maxPagesPerCycle = 120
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
        if (!res.ok) return { page: p, chefs: [] as Chef[], posts: [] as CommunityPost[], hasNextPage: false };
        const html = await res.text();
        const parsed = parseChefPinListingHtml(html, knownPostIds, isInitialBootstrap);
        return { page: p, ...parsed };
      } catch {
        return { page: p, chefs: [] as Chef[], posts: [] as CommunityPost[], hasNextPage: false };
      }
    });

    pagesFetched += batchSize;
    let reachedEndOfHub = false;
    for (const r of batchResults) {
      for (const c of r.chefs) chefById.set(c.id, c);
      for (const p of r.posts) postById.set(p.id, p);
      if (r.chefs.length === 0 || !r.hasNextPage) {
        reachedEndOfHub = true;
      }
    }

    if (reachedEndOfHub) {
      pathIdx = (pathIdx + 1) % CHEFPIN_HUBS.length;
      nextPage = 1;
      if (pathIdx === 0 && existingChefs.length > 0) break;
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
      creatorsCache = {
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
        chefs: parsed.chefs,
        posts: Array.isArray(parsed.posts) ? parsed.posts : [],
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
  return creatorsCache.posts;
}

export function getExternalCreatorPostsForChef(chefId: string): CommunityPost[] {
  initExternalCreatorsFromCache();
  return postsByChefIndex.get(chefId) || [];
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

export async function syncExternalCreatorsAndFeeds(): Promise<ExternalCreatorsSyncCache> {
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
        fetchAllChefsLinkChefs(prevChefsLinkChefs, prevChefsLinkPosts).catch(() => ({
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
          120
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

      const allChefs = [
        ...sidechefChefs,
        ...fncChefs,
        ...chefslinkChefs,
        ...foodInfChefs,
        ...tcatdChefs,
        ...chefpinChefs,
        ...chefsmasteryChefs,
      ];
      const allPosts = [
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

      creatorsCache = {
        lastSyncedAt: new Date().toISOString(),
        chefs: allChefs,
        posts: allPosts,
        sidechefSlugsByChefId: {
          ...creatorsCache.sidechefSlugsByChefId,
          ...sidechefRes.slugsByChefId,
        },
        chefpinCursor: chefpinRes.nextCursor,
        stats: {
          totalChefs: allChefs.length,
          sidechefChefs: sidechefChefs.length,
          foodInfluencersChefs: foodInfChefs.length,
          foodiesnchefsChefs: fncChefs.length,
          chefslinkChefs: chefslinkChefs.length,
          theChefAndTheDishChefs: tcatdChefs.length,
          chefpinChefs: chefpinChefs.length,
          chefsmasteryChefs: chefsmasteryChefs.length,
          totalPosts: allPosts.length,
          videoPosts,
          recipePosts,
          photoPosts,
          blockedSources: EXTERNAL_DIRECTORY_SOURCES.facebookGroups.map((url) => ({
            url,
            reason:
              'Requires Facebook login / private group permissions (public server access blocked by Facebook).',
          })),
        },
      };

      rebuildPostsIndex(allPosts);
      upsertSyncedChefsInDb(allChefs);
      pushActiveStoriesFromExternalCreators(allChefs, allPosts);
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
