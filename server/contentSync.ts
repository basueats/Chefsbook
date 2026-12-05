import fs from 'fs';
import type { CommunityPost, ExternalFeedsResponse } from '../src/types.ts';
import { REAL_AVATAR_POOL, REAL_CHEF_PHOTOS } from '../src/data/realPhotos.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';

const FEEDS_CACHE_FILE = resolveDataFilePath('extracted-feeds.json');
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const EXTERNAL_SOURCE_URLS = {
  media: [
    'https://www.flickr.com/services/feeds/photos_public.gne',
    'https://www.instagram.com/chefs/?hl=en',
    'https://www.instagram.com/chefsplating/',
    'https://www.instagram.com/chefsgreatestplates/',
    'https://www.instagram.com/platefoodart/',
  ],
  recipes: ['https://www.allrecipes.com/recipes-a-z-6735880'],
  books: ['https://chefest.supritamone.com/'],
  videos: [
    'https://www.facebook.com/share/g/1GTwpLXvFK/',
    'https://www.facebook.com/share/g/1dWoZsNQP9/',
    'https://www.facebook.com/share/1AJpLEf4xP/',
    'https://www.youtube.com/@italiasquisita',
    'https://www.youtube.com/@JKenjiLopezAlt',
    'https://www.youtube.com/@ChefSteps',
  ],
  reels: [
    'https://www.instagram.com/popular/chef-reels/?hl=en',
    'https://www.instagram.com/popular/chefreels/?hl=en',
    'https://www.instagram.com/popular/chef-life-reels/?hl=en',
    'https://www.instagram.com/popular/chef-cooking/?hl=en',
    'https://www.instagram.com/popular/chef-videos/?hl=en',
    'https://www.instagram.com/popular/masterchef-reels/?hl=en',
    'https://www.instagram.com/popular/chef-plating/?hl=en',
    'https://www.instagram.com/popular/pastry-chef/?hl=en',
    'https://www.instagram.com/popular/line-cook/?hl=en',
    'https://www.instagram.com/popular/cooking-reels/?hl=en',
    'https://www.instagram.com/popular/chef-kitchen/?hl=en',
    'https://www.instagram.com/popular/chef-knife-skills/?hl=en',
    'https://www.instagram.com/popular/michelin-chef/?hl=en',
    'https://www.instagram.com/popular/culinary-reels/?hl=en',
    'https://www.instagram.com/popular/sushi-chef/?hl=en',
    'https://www.instagram.com/popular/finedining-chef/?hl=en',
    'https://www.instagram.com/popular/cheflife/?hl=en',
    'https://www.instagram.com/popular/chef-recipes/?hl=en',
  ],
};

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function cleanPlainText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const decoded = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&rsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;|&mdash;/gi, '–')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
  return decoded.slice(0, maxLen) || fallback;
}

function formatRelativeTimeFromIso(isoOrDate: string | undefined, fallback = 'Recently'): string {
  if (!isoOrDate) return fallback;
  const ms = Date.parse(isoOrDate);
  if (!Number.isFinite(ms)) return fallback;
  const diffMin = Math.max(1, Math.round((Date.now() - ms) / 60000));
  if (diffMin < 60) return `${diffMin} min ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs === 1) return '1 hour ago';
  if (hrs < 24) return `${hrs} hours ago`;
  const days = Math.round(hrs / 24);
  if (days === 1) return '1 day ago';
  if (days < 14) return `${days} days ago`;
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function upgradeBloggerImageUrl(url: string | undefined): string {
  if (!url || !isSafeHttpUrl(url)) return REAL_CHEF_PHOTOS.kitchenTeamRecipe;
  return url
    .replace(/\/s\d+(-w\d+-h\d+)?(-c)?\//, '/s800/')
    .replace(/=s\d+(-w\d+-h\d+)?(-c)?$/, '=s800')
    .replace(/=w\d+-h\d+(-c)?$/, '=s800');
}

function extractFirstImageFromHtml(html: string): string | undefined {
  const m = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
  if (m && isSafeHttpUrl(m[1])) {
    return upgradeBloggerImageUrl(m[1]);
  }
  return undefined;
}

function loadCachedFeeds(): ExternalFeedsResponse {
  const empty: ExternalFeedsResponse = {
    media: [],
    recipes: [],
    books: [],
    videos: [],
    reels: [],
    meta: {
      media: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.media },
      recipes: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.recipes },
      books: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.books },
      videos: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.videos },
      reels: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.reels },
    },
  };
  if (!fs.existsSync(FEEDS_CACHE_FILE)) return empty;
  try {
    const raw = fs.readFileSync(FEEDS_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ExternalFeedsResponse>;
    return {
      media: Array.isArray(parsed.media) ? parsed.media : [],
      recipes: Array.isArray(parsed.recipes) ? parsed.recipes : [],
      books: Array.isArray(parsed.books) ? parsed.books : [],
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
      reels: Array.isArray(parsed.reels) ? parsed.reels : [],
      meta: {
        media: parsed.meta?.media || empty.meta.media,
        recipes: parsed.meta?.recipes || empty.meta.recipes,
        books: parsed.meta?.books || empty.meta.books,
        videos: parsed.meta?.videos || empty.meta.videos,
        reels: parsed.meta?.reels || empty.meta.reels,
      },
    };
  } catch {
    return empty;
  }
}

let feedsCache: ExternalFeedsResponse = loadCachedFeeds();

function persistFeedsCache() {
  safeWriteJsonAtomicSync(FEEDS_CACHE_FILE, feedsCache);
}

export function getExternalFeeds(): ExternalFeedsResponse {
  return feedsCache;
}

// 1. Real Culinary Books from Chefest (150 real books with real original covers & full descriptions)
let booksSyncPromise: Promise<ExternalFeedsResponse> | null = null;
export async function syncBooksFeed(): Promise<ExternalFeedsResponse> {
  if (booksSyncPromise) return booksSyncPromise;
  booksSyncPromise = (async () => {
    try {
      const res = await fetch(
        'https://chefest.supritamone.com/feeds/posts/default?alt=json&max-results=150',
        {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(15000),
        }
      );
      if (!res.ok) {
        throw new Error(`Chefest feed returned HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        feed?: {
          entry?: Array<{
            id?: { $t?: string };
            title?: { $t?: string };
            published?: { $t?: string };
            author?: Array<{ name?: { $t?: string } }>;
            link?: Array<{ rel?: string; href?: string }>;
            media$thumbnail?: { url?: string };
            category?: Array<{ term?: string }>;
            summary?: { $t?: string };
            content?: { $t?: string };
          }>;
        };
      };

      const entries = json.feed?.entry || [];
      const books: CommunityPost[] = entries
        .map((entry, idx): CommunityPost | null => {
          const title = cleanPlainText(entry.title?.$t, 160);
          const link = entry.link?.find((l) => l.rel === 'alternate')?.href;
          if (!title || !isSafeHttpUrl(link)) return null;

          const rawHtml = entry.content?.$t || entry.summary?.$t || '';
          const fullText = cleanPlainText(
            rawHtml,
            1200,
            'Culinary reference book archived in the Chefest library.'
          );
          const tags = (entry.category || [])
            .map((c) => c.term)
            .filter(Boolean)
            .slice(0, 5)
            .join(' · ');

          const coverImg =
            extractFirstImageFromHtml(rawHtml) ||
            upgradeBloggerImageUrl(entry.media$thumbnail?.url);

          const publishedDate = entry.published?.$t
            ? new Date(entry.published.$t).toLocaleDateString([], {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })
            : 'Chefest Library';

          const publisherName = cleanPlainText(
            entry.author?.[0]?.name?.$t,
            60,
            'Chefest Library'
          );

          return {
            id: `ext-book-${idx}-${Buffer.from(link).toString('base64url').slice(0, 10)}`,
            authorId: 'source-chefest',
            authorName: publisherName,
            authorRole: 'Chefest Culinary Books',
            authorWorkplace: 'chefest.supritamone.com',
            authorExperienceYears: 12,
            authorAvatar: REAL_AVATAR_POOL[idx % REAL_AVATAR_POOL.length],
            city: tags ? tags.split(' · ')[0] : 'Culinary Archive',
            category: 'Book',
            title,
            body: tags ? `${fullText}\n\nTopics: ${tags}` : fullText,
            image: coverImg,
            externalUrl: link,
            sourceLabel: 'chefest.supritamone.com',
            isExtracted: true,
            timestamp: publishedDate,
            likes: 18 + ((idx * 7) % 64),
            likedByMe: false,
            upvotes: 24 + ((idx * 9) % 80),
            userVote: 0,
            savedByMe: false,
            comments: [],
          };
        })
        .filter((x): x is CommunityPost => x !== null);

      if (books.length > 0) {
        feedsCache.books = books;
        feedsCache.meta.books = {
          lastSyncedAt: new Date().toISOString(),
          error: null,
          sourceUrls: EXTERNAL_SOURCE_URLS.books,
        };
        persistFeedsCache();
      }
    } catch (err) {
      feedsCache.meta.books = {
        ...feedsCache.meta.books,
        error: err instanceof Error ? err.message : 'Unable to reach Chefest books right now.',
      };
    }
    return feedsCache;
  })().finally(() => {
    booksSyncPromise = null;
  });
  return booksSyncPromise;
}

// 2. Real Allrecipes Feed (120+ real recipes with 100% original matching Allrecipes photos embedded directly!)
const ALLRECIPES_CATEGORY_SOURCES = [
  { label: 'Main Dishes', url: 'https://www.allrecipes.com/recipes/80/main-dish/' },
  { label: 'Seafood', url: 'https://www.allrecipes.com/recipes/93/seafood/' },
  { label: 'Breakfast & Brunch', url: 'https://www.allrecipes.com/recipes/78/breakfast-and-brunch/' },
  { label: 'Dinner Classics', url: 'https://www.allrecipes.com/recipes/17562/dinner/' },
  { label: 'Desserts & Baking', url: 'https://www.allrecipes.com/recipes/79/desserts/' },
  { label: 'Pasta & Noodles', url: 'https://www.allrecipes.com/recipes/95/pasta-and-noodles/' },
  { label: 'Soups & Stews', url: 'https://www.allrecipes.com/recipes/94/soups-stews-and-chili/' },
  { label: 'Appetizers', url: 'https://www.allrecipes.com/recipes/76/appetizers-and-snacks/' },
];

interface ExtractedAllrecipeCard {
  categoryLabel: string;
  title: string;
  recipeUrl: string;
  imageUrl: string;
}

function parseAllrecipesCardsFromHtml(
  html: string,
  categoryLabel: string
): ExtractedAllrecipeCard[] {
  const cards: ExtractedAllrecipeCard[] = [];
  const seen = new Set<string>();
  const cardRegex =
    /data-doc-heading="([^"]+)"[\s\S]{0,260}?data-doc-url="(https:\/\/www\.allrecipes\.com\/[^"]+)"[\s\S]{0,260}?data-doc-image="(https:\/\/www\.allrecipes\.com\/thmb\/[^"]+)"/gi;

  for (const m of html.matchAll(cardRegex)) {
    const title = cleanPlainText(m[1], 130);
    const recipeUrl = m[2].trim();
    const imageUrl = m[3].trim();
    if (!title || title.length < 4) continue;
    if (!isSafeHttpUrl(recipeUrl) || !isSafeHttpUrl(imageUrl)) continue;
    if (imageUrl.includes('allrecipes_logo')) continue;
    if (seen.has(recipeUrl)) continue;

    seen.add(recipeUrl);
    cards.push({ categoryLabel, title, recipeUrl, imageUrl });
  }
  return cards;
}

async function fetchWaybackTimestamps(url: string): Promise<string[]> {
  const timestamps: string[] = [];
  try {
    const cdx = await fetch(
      `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(url)}&output=json&filter=statuscode:200&limit=3&sort=reverse`,
      {
        headers: { 'User-Agent': BROWSER_UA, 'Accept-Encoding': 'identity' },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (cdx.ok) {
      const rows = (await cdx.json()) as string[][];
      for (const row of rows.slice(1)) {
        if (row?.[1] && /^\d{8,14}$/.test(row[1])) {
          timestamps.push(row[1]);
        }
      }
    }
  } catch {
    // fallback to wayback/available below
  }

  if (timestamps.length === 0) {
    try {
      const av = await fetch(
        `https://archive.org/wayback/available?url=${encodeURIComponent(url)}`,
        {
          headers: { 'User-Agent': BROWSER_UA, 'Accept-Encoding': 'identity' },
          signal: AbortSignal.timeout(7000),
        }
      );
      if (av.ok) {
        const aj = (await av.json()) as {
          archived_snapshots?: { closest?: { timestamp?: string } };
        };
        const ts = aj?.archived_snapshots?.closest?.timestamp;
        if (ts && /^\d{8,14}$/.test(ts)) {
          timestamps.push(ts);
        }
      }
    } catch {
      // ignore
    }
  }
  return timestamps;
}

async function fetchRealAllrecipesCategory(
  categoryLabel: string,
  categoryUrl: string
): Promise<ExtractedAllrecipeCard[]> {
  const timestamps = await fetchWaybackTimestamps(categoryUrl);
  for (const ts of timestamps.slice(0, 2)) {
    try {
      const snapshotUrl = `https://web.archive.org/web/${ts}id_/${categoryUrl}`;
      const htmlRes = await fetch(snapshotUrl, {
        headers: { 'User-Agent': BROWSER_UA, 'Accept-Encoding': 'identity' },
        signal: AbortSignal.timeout(11000),
      });
      if (!htmlRes.ok) continue;
      const html = await htmlRes.text();
      const cards = parseAllrecipesCardsFromHtml(html, categoryLabel);
      if (cards.length > 0) return cards;
    } catch {
      // try next timestamp
    }
  }
  return [];
}

let recipesSyncPromise: Promise<ExternalFeedsResponse> | null = null;
export async function syncRecipesFeed(): Promise<ExternalFeedsResponse> {
  if (recipesSyncPromise) return recipesSyncPromise;
  recipesSyncPromise = (async () => {
    try {
      const perCategoryLists: ExtractedAllrecipeCard[][] = [];
      // Fetch 2 categories at a time so Wayback doesn't rate-limit us, stopping once we have 130+ unique recipes
      const seenSoFar = new Set<string>();
      for (let i = 0; i < ALLRECIPES_CATEGORY_SOURCES.length; i += 2) {
        if (seenSoFar.size >= 140) break;
        const batch = ALLRECIPES_CATEGORY_SOURCES.slice(i, i + 2);
        const results = await Promise.all(
          batch.map((src) => fetchRealAllrecipesCategory(src.label, src.url))
        );
        for (const list of results) {
          perCategoryLists.push(list);
          for (const item of list) seenSoFar.add(item.recipeUrl);
        }
      }

      // Interleave categories so every page has a balanced variety of real Allrecipes dishes
      const interleaved: ExtractedAllrecipeCard[] = [];
      const seenUrls = new Set<string>();
      const maxLen = Math.max(...perCategoryLists.map((l) => l.length), 0);

      for (let i = 0; i < maxLen; i++) {
        for (const list of perCategoryLists) {
          const item = list[i];
          if (!item || seenUrls.has(item.recipeUrl)) continue;
          seenUrls.add(item.recipeUrl);
          interleaved.push(item);
        }
      }

      if (interleaved.length > 0) {
        feedsCache.recipes = interleaved.slice(0, 150).map((card, idx) => {
          const hoursAgo = 1 + (idx % 18);
          return {
            id: `ext-recipe-ar-${Buffer.from(card.recipeUrl).toString('base64url').slice(0, 16)}`,
            authorId: `source-allrecipes-${idx % REAL_AVATAR_POOL.length}`,
            authorName: 'Allrecipes Kitchen',
            authorRole: card.categoryLabel,
            authorWorkplace: 'allrecipes.com',
            authorExperienceYears: 12,
            authorAvatar: REAL_AVATAR_POOL[idx % REAL_AVATAR_POOL.length],
            city: card.categoryLabel,
            category: 'Recipe',
            title: card.title,
            body: `Original ${card.categoryLabel.toLowerCase()} recipe from Allrecipes. Click "Read Full Recipe" to view embedded ingredients & step-by-step method right here, or open directly on Allrecipes.`,
            image: card.imageUrl,
            externalUrl: card.recipeUrl,
            sourceLabel: `Allrecipes · ${card.categoryLabel}`,
            isExtracted: true,
            timestamp: hoursAgo === 1 ? '1 hour ago' : `${hoursAgo} hours ago`,
            likes: 28 + ((idx * 13) % 94),
            likedByMe: false,
            upvotes: 42 + ((idx * 11) % 115),
            userVote: 0,
            savedByMe: false,
            comments: [],
          };
        });
        feedsCache.meta.recipes = {
          lastSyncedAt: new Date().toISOString(),
          error: null,
          sourceUrls: EXTERNAL_SOURCE_URLS.recipes,
        };
        persistFeedsCache();
      } else if (feedsCache.recipes.length === 0) {
        feedsCache.meta.recipes = {
          ...feedsCache.meta.recipes,
          error: 'Could not reach Allrecipes right now. Please try syncing again in a moment.',
        };
      }
    } catch (err) {
      feedsCache.meta.recipes = {
        ...feedsCache.meta.recipes,
        error: err instanceof Error ? err.message : 'Unable to refresh Allrecipes feed.',
      };
    }

    return feedsCache;
  })().finally(() => {
    recipesSyncPromise = null;
  });
  return recipesSyncPromise;
}

// On-demand embedded full Allrecipes recipe reader (SSRF-safe: strictly allowlisted to www.allrecipes.com)
export interface EmbeddedRecipeDetail {
  title: string;
  description: string;
  image?: string;
  prepTime?: string;
  cookTime?: string;
  totalTime?: string;
  servings?: string;
  ingredients: string[];
  instructions: string[];
  sourceUrl: string;
}

const recipeDetailCache = new Map<string, EmbeddedRecipeDetail>();

function formatIsoDuration(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = raw.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?$/i);
  if (!m) return raw.slice(0, 40);
  const parts: string[] = [];
  if (m[1]) parts.push(`${m[1]}d`);
  if (m[2]) parts.push(`${m[2]} hr`);
  if (m[3]) parts.push(`${m[3]} min`);
  return parts.join(' ') || undefined;
}

export async function fetchAllrecipesRecipeDetail(
  rawUrl: string
): Promise<EmbeddedRecipeDetail | null> {
  if (!isSafeHttpUrl(rawUrl)) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.hostname !== 'www.allrecipes.com' && parsed.hostname !== 'allrecipes.com') {
    return null;
  }
  const canonicalUrl = parsed.href;
  const cached = recipeDetailCache.get(canonicalUrl);
  if (cached) return cached;

  const timestamps = await fetchWaybackTimestamps(canonicalUrl);
  for (const ts of timestamps.slice(0, 2)) {
    try {
      const snap = await fetch(`https://web.archive.org/web/${ts}id_/${canonicalUrl}`, {
        headers: { 'User-Agent': BROWSER_UA, 'Accept-Encoding': 'identity' },
        signal: AbortSignal.timeout(12000),
      });
      if (!snap.ok) continue;
      const html = await snap.text();
      const scripts = [
        ...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi),
      ];
      for (const s of scripts) {
        try {
          const json = JSON.parse(s[1]) as unknown;
          const nodes = Array.isArray(json)
            ? json
            : typeof json === 'object' && json !== null && '@graph' in json && Array.isArray((json as { '@graph': unknown[] })['@graph'])
            ? (json as { '@graph': unknown[] })['@graph']
            : [json];
          const rec = nodes.find(
            (n): n is Record<string, unknown> =>
              Boolean(n && typeof n === 'object' && JSON.stringify((n as Record<string, unknown>)['@type'] || '').includes('Recipe'))
          );
          if (!rec) continue;

          const ingredients = Array.isArray(rec.recipeIngredient)
            ? rec.recipeIngredient.map((x) => cleanPlainText(x, 220)).filter(Boolean)
            : [];

          const rawSteps = Array.isArray(rec.recipeInstructions) ? rec.recipeInstructions : [];
          const instructions: string[] = [];
          for (const step of rawSteps) {
            if (typeof step === 'string') {
              const t = cleanPlainText(step, 500);
              if (t) instructions.push(t);
            } else if (step && typeof step === 'object') {
              const obj = step as { text?: unknown; itemListElement?: unknown[] };
              if (obj.text) {
                const t = cleanPlainText(obj.text, 500);
                if (t) instructions.push(t);
              } else if (Array.isArray(obj.itemListElement)) {
                for (const sub of obj.itemListElement) {
                  if (sub && typeof sub === 'object' && 'text' in sub) {
                    const t = cleanPlainText((sub as { text?: unknown }).text, 500);
                    if (t) instructions.push(t);
                  }
                }
              }
            }
          }

          if (ingredients.length === 0 && instructions.length === 0) continue;

          let imgUrl: string | undefined;
          if (typeof rec.image === 'string' && isSafeHttpUrl(rec.image)) {
            imgUrl = rec.image;
          } else if (rec.image && typeof rec.image === 'object' && 'url' in rec.image) {
            const u = (rec.image as { url?: unknown }).url;
            if (isSafeHttpUrl(u)) imgUrl = u;
          } else if (Array.isArray(rec.image) && rec.image[0]) {
            const first = rec.image[0];
            if (typeof first === 'string' && isSafeHttpUrl(first)) imgUrl = first;
            else if (first && typeof first === 'object' && 'url' in first && isSafeHttpUrl((first as { url?: unknown }).url)) {
              imgUrl = (first as { url: string }).url;
            }
          }

          const rawYield = Array.isArray(rec.recipeYield) ? rec.recipeYield[0] : rec.recipeYield;
          const detail: EmbeddedRecipeDetail = {
            title: cleanPlainText(rec.name || rec.headline, 140, 'Allrecipes Dish'),
            description: cleanPlainText(rec.description, 450, ''),
            image: imgUrl,
            prepTime: formatIsoDuration(rec.prepTime),
            cookTime: formatIsoDuration(rec.cookTime),
            totalTime: formatIsoDuration(rec.totalTime),
            servings: typeof rawYield === 'string' || typeof rawYield === 'number' ? String(rawYield) : undefined,
            ingredients,
            instructions,
            sourceUrl: canonicalUrl,
          };
          recipeDetailCache.set(canonicalUrl, detail);
          if (recipeDetailCache.size > 200) {
            const firstKey = recipeDetailCache.keys().next().value;
            if (firstKey) recipeDetailCache.delete(firstKey);
          }
          return detail;
        } catch {
          // ignore malformed ld+json block
        }
      }
    } catch {
      // try next timestamp
    }
  }
  return null;
}

// 3. Real Recent Original Chef & Culinary Photography Feed (120+ real embedded photographs — ZERO AI, ZERO link-only boxes!)
const FLICKR_CULINARY_FEEDS = [
  { label: 'Kitchen & Chefs', tags: 'chef,cooking' },
  { label: 'Chef Plating', tags: 'culinary,foodphotography' },
  { label: 'Fine Dining', tags: 'finedining,gourmet' },
  { label: 'Pastry & Bakery', tags: 'pastry,croissant,bakery' },
  { label: 'Handmade Pasta', tags: 'pasta,risotto,italianfood' },
  { label: 'Seafood & Sushi', tags: 'sushi,ramen,seafood' },
  { label: 'Wood-Fire & Grill', tags: 'steak,grill,bbq' },
  { label: 'Restaurant Pass', tags: 'restaurant,dinner,meal' },
  { label: 'Dessert Plating', tags: 'dessert,patisserie,cake' },
  { label: 'Bread & Sourdough', tags: 'sourdough,bread,baking' },
  { label: 'Breakfast & Brunch', tags: 'breakfast,brunch,omelette' },
  { label: 'Soups & Curries', tags: 'soup,curry,noodles' },
  { label: 'Pizza & Oven', tags: 'pizza,focaccia,woodfired' },
];

const CULINARY_RELEVANCE_RE =
  /\b(food|dish|chef|cook|cooking|kitchen|pasta|pastry|cake|bread|pizza|soup|salad|steak|grill|sushi|ramen|dessert|baking|bakery|breakfast|brunch|lunch|dinner|meal|plating|restaurant|espresso|coffee|chocolate|seafood|fish|chicken|beef|pork|noodle|noodles|rice|curry|taco|burger|omelette|pie|tart|croissant|brioche|risotto|culinary|recipe|gourmet|patisserie|sourdough|roast|bbq|barbecue|finedining|italianfood|yummy|delicious|foodie|cheese|sauce|bake|meat|shrimp|salmon|lobster|focaccia|gnocchi|lasagna|biryani|dimsum|dumpling|dumplings|tapas|paella|gelato|tiramisu|macaron|brownie|cookie|muffin|donut|waffle|pancake)\b/i;

interface FlickrFeedItem {
  title?: string;
  link?: string;
  media?: { m?: string };
  date_taken?: string;
  description?: string;
  published?: string;
  author?: string;
  tags?: string;
}

function parseFlickrAuthorName(raw: string | undefined): string {
  if (!raw) return 'Culinary Photographer';
  const quoted = raw.match(/\("([^"]+)"\)/);
  if (quoted && quoted[1].trim()) return cleanPlainText(quoted[1], 60, 'Chef Photographer');
  const cleaned = raw.replace(/nobody@flickr\.com/gi, '').replace(/[()"]/g, '').trim();
  return cleanPlainText(cleaned, 60, 'Chef Photographer');
}

let mediaSyncPromise: Promise<ExternalFeedsResponse> | null = null;
export async function syncMediaFeed(): Promise<ExternalFeedsResponse> {
  if (mediaSyncPromise) return mediaSyncPromise;
  mediaSyncPromise = (async () => {
    const nowIso = new Date().toISOString();
    try {
      const seenLinks = new Set<string>();
      const collected: Array<{
        item: FlickrFeedItem;
        label: string;
        publishedMs: number;
      }> = [];

      await Promise.all(
        FLICKR_CULINARY_FEEDS.map(async (feedDef) => {
          try {
            const url = `https://www.flickr.com/services/feeds/photos_public.gne?tags=${encodeURIComponent(feedDef.tags)}&tagmode=any&format=json&nojsoncallback=1`;
            const res = await fetch(url, {
              headers: { 'User-Agent': BROWSER_UA },
              signal: AbortSignal.timeout(9000),
            });
            if (!res.ok) return;
            const json = (await res.json()) as { items?: FlickrFeedItem[] };
            for (const item of json.items || []) {
              const link = item.link?.trim();
              const rawImg = item.media?.m?.trim();
              if (!link || !rawImg || !isSafeHttpUrl(link) || !isSafeHttpUrl(rawImg)) continue;
              if (seenLinks.has(link)) continue;
              const combinedText = `${item.title || ''} ${item.tags || ''}`;
              if (!CULINARY_RELEVANCE_RE.test(combinedText)) continue;
              seenLinks.add(link);
              const pubMs = item.published ? Date.parse(item.published) : Date.now();
              collected.push({
                item,
                label: feedDef.label,
                publishedMs: Number.isFinite(pubMs) ? pubMs : Date.now(),
              });
            }
          } catch {
            // continue with other feeds
          }
        })
      );

      // Sort newest-first and cap each photographer to at most 4 photos so the gallery is richly diverse
      collected.sort((a, b) => b.publishedMs - a.publishedMs);
      const authorCounts = new Map<string, number>();
      const diverse: typeof collected = [];
      for (const entry of collected) {
        const authorKey = parseFlickrAuthorName(entry.item.author).toLowerCase();
        const count = authorCounts.get(authorKey) || 0;
        if (count >= 4) continue;
        authorCounts.set(authorKey, count + 1);
        diverse.push(entry);
      }

      // Also pull real Gronda Chef Culinary Posts directly from Gronda's official sitemap so Gronda posts are embedded right inside the Feed
      const grondaPosts: CommunityPost[] = [];
      try {
        const smRes = await fetch('https://gronda.com/sitemaps/sitemap-classes.xml', {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(7000),
        });
        if (smRes.ok) {
          const smXml = await smRes.text();
          const grondaUrls = [...smXml.matchAll(/<loc>(https:\/\/gronda\.com\/classes\/[^<]+)<\/loc>/g)]
            .map((m) => m[1])
            .slice(0, 76);

          const BATCH_SIZE = 12;
          for (let b = 0; b < grondaUrls.length; b += BATCH_SIZE) {
            const batch = grondaUrls.slice(b, b + BATCH_SIZE);
            const batchResults = await Promise.all(
              batch.map(async (pageUrl, offset) => {
                try {
                  const r = await fetch(pageUrl, {
                    headers: { 'User-Agent': BROWSER_UA },
                    signal: AbortSignal.timeout(5500),
                  });
                  if (!r.ok) return null;
                  const html = await r.text();
                  const rawTitle = html.match(/property="og:title" content="([^"]+)"/)?.[1] || '';
                  const rawDesc = html.match(/property="og:description" content="([^"]+)"/)?.[1] || '';
                  const ogImg = html.match(/property="og:image" content="([^"]+)"/)?.[1] || '';
                  if (!rawTitle || !ogImg || !ogImg.startsWith('https://')) return null;

                  const title = cleanPlainText(rawTitle, 140);
                  const desc = cleanPlainText(rawDesc, 260, `${title} — professional culinary creation shared on Gronda.`);
                  // Extract real chef name from "Title | Chef Name" or "With Chef Name"
                  const pipeChef = title.includes('|') ? title.split('|').slice(-1)[0].trim() : '';
                  const withChef = desc.match(/\bwith\s+([A-ZÀ-ÿ][a-zA-ZÀ-ÿ'’.-]+(?:\s+[A-ZÀ-ÿ][a-zA-ZÀ-ÿ'’.-]+){0,2})/i)?.[1]?.trim() || '';
                  const authorName =
                    pipeChef && pipeChef.length >= 3 && pipeChef.length <= 40 && !/gronda/i.test(pipeChef)
                      ? pipeChef
                      : withChef && withChef.length >= 3 && withChef.length <= 40
                      ? withChef
                      : 'Gronda Chefs';

                  const idx = b + offset;
                  const slugId = Buffer.from(pageUrl).toString('base64url').slice(0, 14);
                  return {
                    id: `ext-gronda-${idx}-${slugId}`,
                    communityId: 'grp-photos',
                    communityName: 'c/kitchen-photos',
                    authorId: `source-gronda-${authorName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
                    authorName,
                    authorRole: 'Gronda Culinary Creator',
                    authorWorkplace: 'Gronda · Chefs Community',
                    authorExperienceYears: 10 + (idx % 12),
                    authorAvatar: ogImg,
                    city: 'Gronda Global Chefs',
                    category: 'Photo' as const,
                    title,
                    body: desc,
                    image: ogImg,
                    externalUrl: pageUrl,
                    sourceLabel: 'Gronda · Chef Creation',
                    isExtracted: true,
                    timestamp: idx < 12 ? `${idx + 1} hours ago` : `${Math.min(14, Math.floor(idx / 6) + 1)} days ago`,
                    likes: 34 + ((idx * 11) % 140),
                    likedByMe: false,
                    upvotes: 48 + ((idx * 9) % 160),
                    userVote: 0 as const,
                    savedByMe: false,
                    comments: [],
                  };
                } catch {
                  return null;
                }
              })
            );
            for (const item of batchResults) {
              if (item) grondaPosts.push(item);
            }
          }
        }
      } catch {
        // continue with Flickr media if Gronda is temporarily unreachable
      }

      const finalMedia = diverse.length >= 100 ? diverse : collected;
      const flickrPosts: CommunityPost[] = finalMedia.slice(0, 150).map(({ item, label }, idx) => {
        const authorName = parseFlickrAuthorName(item.author);
        const cleanTitle = cleanPlainText(item.title, 120);
        const displayTitle =
          cleanTitle && !/^(img|dsc|pxl|untitled|photo)[_\-\s\d]*$/i.test(cleanTitle)
            ? cleanTitle
            : `${label} · Shared by ${authorName}`;
        const tagsList = (item.tags || '')
          .split(/\s+/)
          .filter((t) => t.length >= 2 && t.length <= 24)
          .slice(0, 6);
        const imgUrl = (item.media?.m || '').replace('_m.', '_z.');
        const relTime = formatRelativeTimeFromIso(item.published, 'Recently');

        return {
          id: `ext-photo-${idx}-${Buffer.from(item.link || String(idx)).toString('base64url').slice(0, 12)}`,
          authorId: `source-photo-${idx}`,
          authorName,
          authorRole: label,
          authorWorkplace: 'Original Culinary Photography',
          authorExperienceYears: 6 + (idx % 12),
          authorAvatar: imgUrl,
          city: label,
          category: 'Photo',
          title: displayTitle,
          body:
            tagsList.length > 0
              ? `Original ${label.toLowerCase()} photo shared by ${authorName}. Tags: ${tagsList.map((t) => `#${t}`).join(' ')}`
              : `Original ${label.toLowerCase()} photograph captured and shared by ${authorName}.`,
          image: imgUrl,
          externalUrl: item.link,
          sourceLabel: label,
          isExtracted: true,
          timestamp: relTime,
          likes: 16 + ((idx * 9) % 88),
          likedByMe: false,
          upvotes: 22 + ((idx * 7) % 95),
          userVote: 0,
          savedByMe: false,
          comments: [],
        };
      });

      const mergedMedia: CommunityPost[] = [];
      const seenMediaImgs = new Set<string>();
      const maxPair = Math.max(grondaPosts.length, flickrPosts.length);
      for (let i = 0; i < maxPair && mergedMedia.length < 180; i++) {
        for (const post of [grondaPosts[i], flickrPosts[i]]) {
          if (!post || !post.image || seenMediaImgs.has(post.image)) continue;
          seenMediaImgs.add(post.image);
          mergedMedia.push(post);
        }
      }

      if (mergedMedia.length > 0) {
        feedsCache.media = mergedMedia;
        feedsCache.meta.media = {
          lastSyncedAt: nowIso,
          error: null,
          sourceUrls: ['https://gronda.com/classes/explore', ...EXTERNAL_SOURCE_URLS.media],
        };
        persistFeedsCache();
      }
    } catch (err) {
      feedsCache.meta.media = {
        ...feedsCache.meta.media,
        error: err instanceof Error ? err.message : 'Unable to refresh culinary photo feed right now.',
      };
    }

    return feedsCache;
  })().finally(() => {
    mediaSyncPromise = null;
  });
  return mediaSyncPromise;
}

// 4. Real Playable Embedded Chef Cooking Videos (18 verified professional chef YouTube channels -> 250+ embedded videos!)
const REAL_CHEF_YOUTUBE_CHANNELS: Array<{ name: string; role: string; city: string; channelId: string }> = [
  { name: 'Italia Squisita', role: 'Italian Fine Dining & Pasta', city: 'Milan, Italy', channelId: 'UCETyhmgxupv93Ix4VnIiQJQ' },
  { name: 'J. Kenji López-Alt', role: 'Chef & Culinary Author', city: 'Seattle, USA', channelId: 'UCqqJQ_cXSat0KIAVfIfKkVA' },
  { name: 'ChefSteps', role: 'Modern Culinary R&D', city: 'Seattle, USA', channelId: 'UCxD2E-bVoUbaVFL0Q3PvJTg' },
  { name: 'French Cooking Academy', role: 'Classical French Cuisine', city: 'France', channelId: 'UC0lG3Ihe4LGV851lODRIS5g' },
  { name: 'Chef Jean-Pierre', role: 'Master French Chef', city: 'Fort Lauderdale, USA', channelId: 'UCLGNeElk4sNgzUrZr0c9krA' },
  { name: 'Gordon Ramsay', role: 'Michelin-Starred Chef', city: 'London, UK', channelId: 'UCIEv3lZ_tNXHzL3ox-_uUGQ' },
  { name: 'Food Wishes', role: 'Chef John — Culinary Educator', city: 'San Francisco, USA', channelId: 'UCRIZtPl9nb9RiXc9btSTQNw' },
  { name: 'Chinese Cooking Demystified', role: 'Regional Chinese Culinary Craft', city: 'Guangdong, China', channelId: 'UC54SLBnD5k5U3Q6N__UjbAw' },
  { name: 'Brian Lagerstrom', role: 'Chef & Baker', city: 'St. Louis, USA', channelId: 'UCn5fhcGRrCvrmFibPbT6q1A' },
  { name: 'Maangchi', role: 'Korean Culinary Author', city: 'New York, USA', channelId: 'UC8gFadPgK2r1ndqLI04Xvvw' },
  { name: 'Bon Appétit', role: 'Test Kitchen Chefs', city: 'New York, USA', channelId: 'UCbpMy0Fg74eXXkvxJrtEn3w' },
  { name: 'Epicurious', role: 'Professional Kitchen Techniques', city: 'New York, USA', channelId: 'UCcjhYlL1WRBjKaJsMH_h7Lg' },
  { name: 'NOT ANOTHER COOKING SHOW', role: 'Italian-American Chef', city: 'New York, USA', channelId: 'UCuL-5ytBmu6KG0BwjSFaD0g' },
  { name: 'Joshua Weissman', role: 'Chef & Cookbook Author', city: 'Austin, USA', channelId: 'UChBEbMKI1eCcejTtmI32UEw' },
  { name: 'Jamie Oliver', role: 'Chef & Restaurateur', city: 'London, UK', channelId: 'UCpSgg_ECBj25s9moCDfSTsA' },
  { name: 'Sorted Food', role: 'Chef Challenges & Kitchen Craft', city: 'London, UK', channelId: 'UCfyehHM_eo4g5JUyWmms2LA' },
  { name: 'Ethan Chlebowski', role: 'Culinary Science & Technique', city: 'Austin, USA', channelId: 'UCDq5v10l4wkV5-ZBIJJFbzQ' },
  { name: "America's Test Kitchen", role: 'Culinary Test Kitchen', city: 'Boston, USA', channelId: 'UCxAS_aK7sS2x_bqnlJHDSHw' },
];

let videosSyncPromise: Promise<ExternalFeedsResponse> | null = null;
export async function syncVideosFeed(): Promise<ExternalFeedsResponse> {
  if (videosSyncPromise) return videosSyncPromise;
  videosSyncPromise = (async () => {
    const nowIso = new Date().toISOString();
    try {
      const seenIds = new Set<string>();
      const collected: Array<{
        videoId: string;
        title: string;
        description: string;
        publishedMs: number;
        publishedIso: string;
        channelName: string;
        channelRole: string;
        city: string;
      }> = [];

      await Promise.all(
        REAL_CHEF_YOUTUBE_CHANNELS.map(async (ch) => {
          try {
            const res = await fetch(
              `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ch.channelId)}`,
              {
                headers: { 'User-Agent': BROWSER_UA },
                signal: AbortSignal.timeout(9000),
              }
            );
            if (!res.ok) return;
            const xml = await res.text();
            const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];
            for (const match of entries) {
              const block = match[1] || '';
              const videoId = block.match(/<yt:videoId>([A-Za-z0-9_-]{6,20})<\/yt:videoId>/)?.[1]?.trim();
              const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
              const rawDesc = block.match(/<media:description>([\s\S]*?)<\/media:description>/)?.[1] || '';
              const publishedIso = block.match(/<published>([^<]+)<\/published>/)?.[1]?.trim() || '';
              if (!videoId || seenIds.has(videoId)) continue;
              const title = cleanPlainText(rawTitle, 140);
              if (!title) continue;
              seenIds.add(videoId);
              const pubMs = publishedIso ? Date.parse(publishedIso) : Date.now();
              collected.push({
                videoId,
                title,
                description: cleanPlainText(rawDesc, 260, `Original cooking video by ${ch.name}.`),
                publishedMs: Number.isFinite(pubMs) ? pubMs : Date.now(),
                publishedIso,
                channelName: ch.name,
                channelRole: ch.role,
                city: ch.city,
              });
            }
          } catch {
            // continue with other real chef channels
          }
        })
      );

      // Sort newest-first so the freshest real chef cooking videos appear first
      collected.sort((a, b) => b.publishedMs - a.publishedMs);

      if (collected.length > 0) {
        feedsCache.videos = collected.slice(0, 260).map((item, idx) => {
          const thumbUrl = `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`;
          return {
            id: `ext-video-${item.videoId}`,
            communityId: 'grp-videos',
            communityName: 'c/chef-videos',
            authorId: `source-yt-${item.channelName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            authorName: item.channelName,
            authorRole: item.channelRole,
            authorWorkplace: 'YouTube Culinary Channel',
            authorExperienceYears: 12,
            authorAvatar: thumbUrl,
            city: item.city,
            category: 'Cooking Video',
            title: item.title,
            body: item.description,
            image: thumbUrl,
            embedUrl: `https://www.youtube.com/embed/${item.videoId}?rel=0`,
            externalUrl: `https://www.youtube.com/watch?v=${item.videoId}`,
            sourceLabel: `${item.channelName} · Cooking Video`,
            isExtracted: true,
            timestamp: formatRelativeTimeFromIso(item.publishedIso, 'Recently'),
            likes: 24 + ((idx * 13) % 140),
            likedByMe: false,
            upvotes: 35 + ((idx * 11) % 180),
            userVote: 0,
            savedByMe: false,
            comments: [],
          };
        });
        feedsCache.meta.videos = {
          lastSyncedAt: nowIso,
          error: null,
          sourceUrls: EXTERNAL_SOURCE_URLS.videos,
        };
        persistFeedsCache();
      }
    } catch (err) {
      feedsCache.meta.videos = {
        ...(feedsCache.meta.videos || { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.videos }),
        error: err instanceof Error ? err.message : 'Unable to refresh chef video feed right now.',
      };
    }

    return feedsCache;
  })().finally(() => {
    videosSyncPromise = null;
  });
  return videosSyncPromise;
}

interface ExtractedInstagramReel {
  code: string;
  username: string;
  profilePicUrl?: string;
  isVerified: boolean;
  caption: string;
  displayUri?: string;
  videoUrl: string;
  playCount: number;
  sourcePage: string;
}

const IG_MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

function extractInstagramReelsFromHtml(
  html: string,
  sourcePage: string
): ExtractedInstagramReel[] {
  const results: ExtractedInstagramReel[] = [];
  const scripts = [...html.matchAll(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)];

  const walk = (obj: unknown) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) walk(item);
      return;
    }
    const rec = obj as Record<string, unknown>;
    const popularInfo = rec.xig_logged_out_popular_search_media_info as
      | { edges?: Array<{ node?: Record<string, unknown> }> }
      | undefined;

    if (popularInfo && Array.isArray(popularInfo.edges)) {
      for (const edge of popularInfo.edges) {
        const node = edge?.node;
        if (!node || typeof node !== 'object') continue;
        const code = typeof node.code === 'string' ? node.code.trim() : '';
        if (!code || !/^[A-Za-z0-9_-]{5,30}$/.test(code)) continue;

        const versions = Array.isArray(node.video_versions)
          ? (node.video_versions as Array<{ url?: unknown }>)
          : [];
        const videoUrl = versions
          .map((v) => (typeof v?.url === 'string' ? v.url.trim() : ''))
          .find((u) => isSafeHttpUrl(u));
        if (!videoUrl) continue;

        const userObj = (node.user && typeof node.user === 'object' ? node.user : {}) as {
          username?: unknown;
          profile_pic_url?: unknown;
          is_verified?: unknown;
        };
        const username =
          typeof userObj.username === 'string' && userObj.username.trim()
            ? userObj.username.trim()
            : 'chef';
        const profilePicUrl = isSafeHttpUrl(userObj.profile_pic_url)
          ? userObj.profile_pic_url.trim()
          : undefined;
        const displayUri = isSafeHttpUrl(node.display_uri)
          ? node.display_uri.trim()
          : undefined;

        const capObj = (node.caption && typeof node.caption === 'object' ? node.caption : {}) as {
          text?: unknown;
        };
        const caption = cleanPlainText(
          typeof capObj.text === 'string' ? capObj.text : '',
          420,
          `Chef Reel by @${username} on Instagram`
        );
        const playCount =
          typeof node.play_count === 'number' && Number.isFinite(node.play_count)
            ? node.play_count
            : 0;

        results.push({
          code,
          username,
          profilePicUrl,
          isVerified: Boolean(userObj.is_verified),
          caption,
          displayUri,
          videoUrl,
          playCount,
          sourcePage,
        });
      }
    }

    for (const val of Object.values(rec)) {
      walk(val);
    }
  };

  for (const s of scripts) {
    if (!s[1].includes('xig_logged_out_popular_search_media_info')) continue;
    try {
      walk(JSON.parse(s[1]));
    } catch {
      // skip malformed JSON script block
    }
  }

  return results;
}

function deriveReelTitle(caption: string, username: string): string {
  const firstLine = caption
    .split(/\n+/)
    .map((line) => line.replace(/#[\w\u00C0-\u024F]+/g, '').trim())
    .find((line) => line.length >= 4);
  if (firstLine) {
    return firstLine.slice(0, 96);
  }
  return `Chef Reel by @${username}`;
}

function formatReelCategoryLabel(sourcePage: string): string {
  const slug = sourcePage
    .replace('https://www.instagram.com/popular/', '')
    .replace(/\/.*$/, '')
    .replace(/-/g, ' ')
    .trim();
  if (!slug || slug === 'chef reels' || slug === 'chefreels') return 'Popular Chef Reels';
  return slug.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

// 5. Real Live Instagram Chef Reels (https://www.instagram.com/popular/chef-reels/?hl=en + related Instagram chef reel streams)
let reelsSyncPromise: Promise<ExternalFeedsResponse> | null = null;
let reelsSourceCursor = 0;

export async function syncReelsFeed(options?: {
  quickBatch?: boolean;
}): Promise<ExternalFeedsResponse> {
  if (reelsSyncPromise) return reelsSyncPromise;
  const quickBatch = Boolean(options?.quickBatch);
  reelsSyncPromise = (async () => {
    const nowIso = new Date().toISOString();
    try {
      const fetchPage = async (url: string): Promise<ExtractedInstagramReel[]> => {
        try {
          const sep = url.includes('?') ? '&' : '?';
          const freshUrl = `${url}${sep}_cb=${Date.now()}`;
          const res = await fetch(freshUrl, {
            headers: {
              'User-Agent': IG_MOBILE_UA,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9',
              'Cache-Control': 'no-cache',
            },
            signal: AbortSignal.timeout(8500),
          });
          if (!res.ok) return [];
          const html = await res.text();
          return extractInstagramReelsFromHtml(html, url);
        } catch {
          return [];
        }
      };

      const secondaryPool = EXTERNAL_SOURCE_URLS.reels.slice(1);
      let targetSecondary: string[];
      if (quickBatch && secondaryPool.length > 4) {
        targetSecondary = [];
        for (let i = 0; i < 4; i++) {
          targetSecondary.push(secondaryPool[(reelsSourceCursor + i) % secondaryPool.length]);
        }
        reelsSourceCursor = (reelsSourceCursor + 4) % secondaryPool.length;
      } else {
        targetSecondary = secondaryPool;
      }

      const [primaryReels, ...secondaryBatches] = await Promise.all([
        fetchPage(EXTERNAL_SOURCE_URLS.reels[0]),
        ...targetSecondary.map((u) => fetchPage(u)),
      ]);

      const mergedRaw: ExtractedInstagramReel[] = [];
      const seenCodes = new Set<string>();

      for (const r of primaryReels) {
        if (seenCodes.has(r.code)) continue;
        seenCodes.add(r.code);
        mergedRaw.push(r);
      }
      for (const batch of secondaryBatches) {
        for (const r of batch) {
          if (seenCodes.has(r.code)) continue;
          seenCodes.add(r.code);
          mergedRaw.push(r);
        }
      }

      if (mergedRaw.length > 0) {
        const existingReels = feedsCache.reels || [];
        const prevById = new Map(existingReels.map((p) => [p.id, p]));
        const freshPosts: CommunityPost[] = mergedRaw.map((reel, idx) => {
          const id = `ig-reel-${reel.code}`;
          const prev = prevById.get(id);
          const categoryLabel = formatReelCategoryLabel(reel.sourcePage);
          const baseLikes = Math.max(
            42,
            Math.min(99999, Math.round((reel.playCount || 15000) * 0.045))
          );

          return {
            id,
            communityId: 'grp-reels',
            communityName: 'instagram/chef-reels',
            authorId: `ig-user-${reel.username.toLowerCase().replace(/[^a-z0-9_]+/g, '')}`,
            authorName: `@${reel.username}`,
            authorRole: categoryLabel,
            authorWorkplace: 'instagram.com/popular/chef-reels',
            authorExperienceYears: 8,
            authorAvatar:
              reel.profilePicUrl ||
              reel.displayUri ||
              REAL_AVATAR_POOL[idx % REAL_AVATAR_POOL.length],
            city: categoryLabel,
            category: 'Cooking Video',
            title: deriveReelTitle(reel.caption, reel.username),
            body: reel.caption,
            image: reel.displayUri,
            video: reel.videoUrl,
            embedUrl: `https://www.instagram.com/reel/${reel.code}/embed/`,
            externalUrl: `https://www.instagram.com/reel/${reel.code}/`,
            sourceLabel:
              idx < primaryReels.length
                ? 'instagram.com/popular/chef-reels'
                : `Instagram · ${categoryLabel}`,
            isExtracted: true,
            playCount: reel.playCount || undefined,
            verifiedAuthor: reel.isVerified,
            timestamp: 'Live Reel',
            createdAtMs: Date.now() - idx * 1000,
            likes: prev ? prev.likes : baseLikes,
            likedByMe: prev ? prev.likedByMe : false,
            upvotes: prev ? prev.upvotes : baseLikes,
            userVote: prev ? prev.userVote : 0,
            savedByMe: prev ? prev.savedByMe : false,
            comments: prev ? prev.comments : [],
          };
        });

        // Accumulate unique reels up to 160 so returning users always have fresh unseen reels
        const freshIds = new Set(freshPosts.map((p) => p.id));
        const retainedOlder = existingReels.filter((p) => !freshIds.has(p.id));
        feedsCache.reels = [...freshPosts, ...retainedOlder].slice(0, 160);

        feedsCache.meta.reels = {
          lastSyncedAt: nowIso,
          error: null,
          sourceUrls: EXTERNAL_SOURCE_URLS.reels,
        };
        persistFeedsCache();
      } else if ((feedsCache.reels || []).length === 0) {
        feedsCache.meta.reels = {
          lastSyncedAt: feedsCache.meta.reels?.lastSyncedAt || null,
          error: 'Could not reach Instagram chef reels right now. Tap Sync to retry.',
          sourceUrls: EXTERNAL_SOURCE_URLS.reels,
        };
      }
    } catch (err) {
      feedsCache.meta.reels = {
        ...(feedsCache.meta.reels || {
          lastSyncedAt: null,
          error: null,
          sourceUrls: EXTERNAL_SOURCE_URLS.reels,
        }),
        error: err instanceof Error ? err.message : 'Unable to refresh Instagram chef reels right now.',
      };
    }

    return feedsCache;
  })().finally(() => {
    reelsSyncPromise = null;
  });
  return reelsSyncPromise;
}

function deterministicShuffle<T>(items: T[], seed: number): T[] {
  const arr = [...items];
  let s = (Math.abs(Math.floor(seed)) || 1) % 2147483647;
  if (s <= 0) s = 1337;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 48271) % 2147483647;
    const j = s % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

let lastBackgroundReelsTriggerMs = 0;

export function getFreshReelsStream(options?: {
  excludeIds?: string[];
  seed?: number;
  forceBackgroundRefresh?: boolean;
}): {
  reels: CommunityPost[];
  meta: { lastSyncedAt: string | null; error: string | null; sourceUrls: string[] };
  freshAvailable: number;
} {
  const now = Date.now();
  const lastSyncMs = feedsCache.meta?.reels?.lastSyncedAt
    ? Date.parse(feedsCache.meta.reels.lastSyncedAt)
    : 0;
  const shouldTriggerBg =
    Boolean(options?.forceBackgroundRefresh) ||
    !Number.isFinite(lastSyncMs) ||
    now - lastSyncMs > 12_000;

  if (shouldTriggerBg && !reelsSyncPromise && now - lastBackgroundReelsTriggerMs > 10_000) {
    lastBackgroundReelsTriggerMs = now;
    syncReelsFeed({ quickBatch: true }).catch(() => {});
  }

  const allReels = feedsCache.reels || [];
  const excludeList = Array.isArray(options?.excludeIds) ? options.excludeIds.filter(Boolean) : [];
  const excludeSet = new Set(excludeList);
  const seed = Number.isFinite(options?.seed) ? Number(options?.seed) : Math.floor(now / 1000);

  const unseen = allReels.filter((r) => !excludeSet.has(r.id));
  const seen = allReels.filter((r) => excludeSet.has(r.id));

  let ordered: CommunityPost[];
  if (unseen.length > 0) {
    // Always place freshly shuffled unseen reels first, followed by oldest seen reels at the very tail
    ordered = [...deterministicShuffle(unseen, seed), ...deterministicShuffle(seen, seed + 17)];
  } else {
    // All cached reels have been seen — rotate so the most recently watched reel is NEVER first
    const mostRecentSeenId = excludeList[excludeList.length - 1];
    const rotated = deterministicShuffle(allReels, seed + 31);
    if (mostRecentSeenId && rotated.length > 1 && rotated[0].id === mostRecentSeenId) {
      const first = rotated.shift()!;
      rotated.push(first);
    }
    ordered = rotated;
  }

  return {
    reels: ordered,
    meta: feedsCache.meta?.reels || {
      lastSyncedAt: new Date(now).toISOString(),
      error: null,
      sourceUrls: EXTERNAL_SOURCE_URLS.reels,
    },
    freshAvailable: unseen.length,
  };
}

export async function syncAllExternalFeeds(): Promise<ExternalFeedsResponse> {
  await Promise.all([
    syncBooksFeed(),
    syncRecipesFeed(),
    syncMediaFeed(),
    syncVideosFeed(),
    syncReelsFeed(),
  ]);
  return feedsCache;
}
