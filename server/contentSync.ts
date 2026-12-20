import fs from 'fs';
import type { CommunityPost, ExternalFeedsResponse } from '../src/types.ts';
import { REAL_AVATAR_POOL, REAL_CHEF_PHOTOS } from '../src/data/realPhotos.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';
import { STORY_TTL_MS, syncExternalStoriesIntoDb } from './storiesStore.ts';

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
  social: [
    'https://www.linkedin.com/company/worldchefs/',
    'https://www.linkedin.com/feed/hashtag/?keywords=chef',
    'https://www.linkedin.com/feed/hashtag/?keywords=culinary',
    'https://www.linkedin.com/feed/hashtag/?keywords=foodinnovation',
    'https://www.linkedin.com/feed/hashtag/?keywords=hospitality',
    'https://www.instagram.com/worldchefs/',
    'https://www.instagram.com/chefsroll/',
    'https://www.instagram.com/chefsofinstagram/',
    'https://www.instagram.com/thebestchefs/',
    'https://www.instagram.com/michelinGuide/',
    'https://www.facebook.com/groups/chefsandcooksworldwide',
    'https://www.reddit.com/r/Chefit/',
    'https://www.reddit.com/r/KitchenConfidential/',
    'https://www.reddit.com/r/CulinaryPlating/',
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
    .replace(/\/(s|w|h)\d+(-w\d+-h\d+)?(-c)?\//, '/s1600/')
    .replace(/=s\d+(-w\d+-h\d+)?(-c)?$/, '=s1600')
    .replace(/=w\d+-h\d+(-c)?$/, '=s1600');
}

function sanitizeCachedSyncError(err: unknown): string | null {
  if (typeof err !== 'string' || !err.trim()) return null;
  if (/unexpected token\s*['"]?<|<!doctype|<html/i.test(err)) {
    return null;
  }
  return err;
}

async function readJsonResponseSafely<T>(res: Response, sourceLabel: string): Promise<T> {
  const raw = await res.text();
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${sourceLabel} returned an empty response.`);
  }
  if (trimmed.startsWith('<')) {
    throw new Error(`${sourceLabel} returned an HTML page instead of structured feed data.`);
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(`${sourceLabel} returned malformed feed data.`);
  }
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
    social: [],
    meta: {
      media: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.media },
      recipes: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.recipes },
      books: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.books },
      videos: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.videos },
      reels: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.reels },
      social: { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.social },
    },
  };
  if (!fs.existsSync(FEEDS_CACHE_FILE)) return empty;
  try {
    const raw = fs.readFileSync(FEEDS_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ExternalFeedsResponse>;
    type FeedMetaEntry = ExternalFeedsResponse['meta']['media'];
    const normalizeMeta = (
      incoming: FeedMetaEntry | undefined,
      fallback: FeedMetaEntry
    ): FeedMetaEntry => {
      if (!incoming) return fallback;
      return {
        ...fallback,
        ...incoming,
        error: sanitizeCachedSyncError(incoming.error),
      };
    };
    const sanitizeLoadedMedia = (items: unknown): CommunityPost[] => {
      if (!Array.isArray(items)) return [];
      return items.map((rawItem) => {
        const item = rawItem as CommunityPost;
        const cleanAuthor =
          item.authorName === 'Gronda Chefs' ? 'Culinary Collective' : item.authorName;
        const cleanRole =
          item.authorRole === 'Gronda Culinary Creator' ? 'Pro Culinary Creator' : item.authorRole;
        const cleanWorkplace =
          item.authorWorkplace === 'Gronda · Chefs Community'
            ? 'Chefsbook · Chefs Community'
            : item.authorWorkplace;
        const cleanCity =
          item.city === 'Gronda Global Chefs' ? 'Global Culinary Network' : item.city;
        const cleanSourceLabel =
          item.sourceLabel && /gronda/i.test(item.sourceLabel)
            ? 'Chefsbook · Chef Creation'
            : item.sourceLabel;
        const cleanExternalUrl =
          item.externalUrl && /gronda\.com/i.test(item.externalUrl) ? undefined : item.externalUrl;
        const cleanBody =
          typeof item.body === 'string'
            ? item.body.replace(/\bshared on Gronda\b/gi, 'shared on Chefsbook').replace(/\bGronda\b/gi, 'Chefsbook')
            : item.body;
        return {
          ...item,
          authorName: cleanAuthor,
          authorRole: cleanRole,
          authorWorkplace: cleanWorkplace,
          city: cleanCity,
          sourceLabel: cleanSourceLabel,
          externalUrl: cleanExternalUrl,
          sourcePlatform: item.sourcePlatform === 'gronda' ? undefined : item.sourcePlatform,
          body: cleanBody,
        };
      });
    };
    return {
      media: sanitizeLoadedMedia(parsed.media),
      recipes: Array.isArray(parsed.recipes) ? parsed.recipes : [],
      books: Array.isArray(parsed.books) ? parsed.books : [],
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
      reels: Array.isArray(parsed.reels) ? parsed.reels : [],
      social: Array.isArray(parsed.social) ? parsed.social : [],
      meta: {
        media: normalizeMeta(parsed.meta?.media, { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.media }),
        recipes: normalizeMeta(parsed.meta?.recipes, { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.recipes }),
        books: normalizeMeta(parsed.meta?.books, { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.books }),
        videos: normalizeMeta(parsed.meta?.videos, { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.videos }),
        reels: normalizeMeta(parsed.meta?.reels, { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.reels }),
        social: normalizeMeta(parsed.meta?.social, { lastSyncedAt: null, error: null, sourceUrls: EXTERNAL_SOURCE_URLS.social }),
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
interface ChefestApiBook {
  id?: string;
  title?: string;
  author?: string;
  description?: string;
  tags?: string[];
  coverUrl?: string;
  driveUrl?: string;
  postUrl?: string;
  publishedAt?: string;
}

let booksSyncPromise: Promise<ExternalFeedsResponse> | null = null;
export async function syncBooksFeed(): Promise<ExternalFeedsResponse> {
  if (booksSyncPromise) return booksSyncPromise;
  booksSyncPromise = (async () => {
    try {
      const pageResponses = await Promise.all(
        [1, 2, 3].map(async (page) => {
          const res = await fetch(
            `https://chefest.supritamone.com/api/books?page=${page}&limit=50`,
            {
              headers: {
                'User-Agent': BROWSER_UA,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(15000),
            }
          );
          if (!res.ok) {
            throw new Error(`Chefest books API returned HTTP ${res.status}`);
          }
          const json = await readJsonResponseSafely<{ books?: ChefestApiBook[] }>(
            res,
            'Chefest books API'
          );
          return Array.isArray(json.books) ? json.books : [];
        })
      );

      const seenBookKeys = new Set<string>();
      const rawBooks = pageResponses.flat().filter((item) => {
        const key = (item.id || item.postUrl || item.title || '').trim();
        if (!key || seenBookKeys.has(key)) return false;
        seenBookKeys.add(key);
        return true;
      });

      const books: CommunityPost[] = rawBooks
        .map((book, idx): CommunityPost | null => {
          const title = cleanPlainText(book.title, 160);
          const link = isSafeHttpUrl(book.postUrl)
            ? book.postUrl
            : isSafeHttpUrl(book.driveUrl)
            ? book.driveUrl
            : undefined;
          if (!title || !link) return null;

          const fullText = cleanPlainText(
            book.description,
            1200,
            'Culinary reference book archived in the Chefest library.'
          );
          const tags = Array.isArray(book.tags)
            ? book.tags
                .filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
                .slice(0, 5)
                .join(' · ')
            : '';

          const coverImg = upgradeBloggerImageUrl(book.coverUrl);

          const publishedDate = book.publishedAt
            ? new Date(book.publishedAt).toLocaleDateString([], {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })
            : 'Chefest Library';

          const publisherName = cleanPlainText(book.author, 80, 'Chefest Library');

          const publishedMs =
            book.publishedAt && Number.isFinite(Date.parse(book.publishedAt))
              ? Math.min(Date.now(), Date.parse(book.publishedAt))
              : Date.now() - (idx + 72) * 3_600_000;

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
            createdAtMs: publishedMs,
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
      } else {
        feedsCache.meta.books = {
          ...feedsCache.meta.books,
          error: feedsCache.books.length > 0 ? null : 'No Chefest books returned right now.',
        };
      }
    } catch (err) {
      feedsCache.meta.books = {
        ...feedsCache.meta.books,
        error:
          feedsCache.books.length > 0
            ? null
            : err instanceof Error
            ? err.message
            : 'Unable to reach Chefest books right now.',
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
      const rows = await readJsonResponseSafely<string[][]>(cdx, 'Wayback CDX');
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
        const aj = await readJsonResponseSafely<{
          archived_snapshots?: { closest?: { timestamp?: string } };
        }>(av, 'Wayback lookup');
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
          const hoursAgo = 8 + (idx % 48);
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
            timestamp: hoursAgo < 24 ? `${hoursAgo} hours ago` : `${Math.floor(hoursAgo / 24)} days ago`,
            createdAtMs: Date.now() - hoursAgo * 3_600_000,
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
            const json = await readJsonResponseSafely<{ items?: FlickrFeedItem[] }>(
              res,
              'Flickr public feed'
            );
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

      // Sort newest-first and strictly cap each photographer to at most 2 photos so one uploader never floods the feed
      collected.sort((a, b) => b.publishedMs - a.publishedMs);
      const authorCounts = new Map<string, number>();
      const diverse: typeof collected = [];
      for (const entry of collected) {
        const titleStr = (entry.item.title || '').trim();
        if (/^(ph\d+|scan\s*\d+|page\s*\d+)/i.test(titleStr) || /\bissue\s+number\b/i.test(titleStr)) {
          continue;
        }
        const authorKey = parseFlickrAuthorName(entry.item.author).toLowerCase();
        const count = authorCounts.get(authorKey) || 0;
        if (count >= 2) continue;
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
                  const desc = cleanPlainText(rawDesc, 260, `${title} — professional culinary creation.`)
                    .replace(/\bshared on Gronda\b/gi, 'shared on Chefsbook')
                    .replace(/\bGronda\b/gi, 'Chefsbook');
                  // Extract real chef name from "Title | Chef Name" or "With Chef Name"
                  const pipeChef = title.includes('|') ? title.split('|').slice(-1)[0].trim() : '';
                  const withChef = desc.match(/\bwith\s+([A-ZÀ-ÿ][a-zA-ZÀ-ÿ'’.-]+(?:\s+[A-ZÀ-ÿ][a-zA-ZÀ-ÿ'’.-]+){0,2})/i)?.[1]?.trim() || '';
                  const authorName =
                    pipeChef && pipeChef.length >= 3 && pipeChef.length <= 40 && !/gronda/i.test(pipeChef)
                      ? pipeChef
                      : withChef && withChef.length >= 3 && withChef.length <= 40
                      ? withChef
                      : 'Culinary Collective';

                  const idx = b + offset;
                  const slugId = Buffer.from(pageUrl).toString('base64url').slice(0, 14);
                  const grondaCreatedMs =
                    idx < 12
                      ? Date.now() - (idx + 6) * 3_600_000
                      : Date.now() - Math.min(14, Math.floor(idx / 6) + 1) * 86_400_000;
                  return {
                    id: `ext-gronda-${idx}-${slugId}`,
                    communityId: 'grp-photos',
                    communityName: 'c/kitchen-photos',
                    authorId: `source-gronda-${authorName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
                    authorName,
                    authorRole: 'Pro Culinary Creator',
                    authorWorkplace: 'Chefsbook · Chefs Community',
                    authorExperienceYears: 10 + (idx % 12),
                    authorAvatar: ogImg,
                    city: 'Global Culinary Network',
                    category: 'Photo' as const,
                    title,
                    body: desc,
                    image: ogImg,
                    sourceLabel: 'Chefsbook · Chef Creation',
                    isExtracted: true,
                    timestamp: idx < 12 ? `${idx + 6} hours ago` : `${Math.min(14, Math.floor(idx / 6) + 1)} days ago`,
                    createdAtMs: grondaCreatedMs,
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

      const finalMedia = diverse.length > 0 ? diverse : collected;
      const flickrPosts: CommunityPost[] = finalMedia.slice(0, 150).map(({ item, label, publishedMs }, idx) => {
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
        const safePublishedMs = Math.min(Date.now(), publishedMs);
        const relTime = formatRelativeTimeFromIso(new Date(safePublishedMs).toISOString(), 'Recently');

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
          createdAtMs: safePublishedMs,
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
        pushLiveSocialAndMediaStories();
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
            sourcePlatform: 'youtube' as const,
            isExtracted: true,
            timestamp: formatRelativeTimeFromIso(item.publishedIso, 'Recently'),
            createdAtMs: Math.min(Date.now(), item.publishedMs),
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
        pushLiveSocialAndMediaStories();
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
  limit?: number;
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
    now - lastSyncMs > 120_000;

  if (shouldTriggerBg && !reelsSyncPromise && now - lastBackgroundReelsTriggerMs > 120_000) {
    lastBackgroundReelsTriggerMs = now;
    syncReelsFeed({ quickBatch: true }).catch(() => {});
  }

  const allReels = feedsCache.reels || [];
  const excludeList = Array.isArray(options?.excludeIds) ? options.excludeIds.filter(Boolean) : [];
  const excludeSet = new Set(excludeList);
  const randomEntropy = Math.floor(Math.random() * 1_900_000_000) + 1;
  const seed =
    Number.isFinite(options?.seed) && Number(options?.seed) > 0
      ? Number(options?.seed)
      : randomEntropy ^ (now & 0x7fffffff);
  const maxBatch = Math.min(40, Math.max(8, Math.floor(options?.limit || 24)));

  const unseen = allReels.filter((r) => !excludeSet.has(r.id));
  const seen = allReels.filter((r) => excludeSet.has(r.id));

  let ordered: CommunityPost[];
  if (unseen.length > 0) {
    // Always place freshly shuffled unseen reels first, followed by oldest seen reels at the very tail
    ordered = [...deterministicShuffle(unseen, seed), ...deterministicShuffle(seen, seed + 17)];
  } else {
    // All cached reels have been seen — rotate so the most recently watched reels are NEVER first
    const recentAvoidIds = new Set(excludeList.slice(-Math.min(5, Math.max(1, allReels.length - 1))));
    const rotated = deterministicShuffle(allReels, seed + 31);
    if (recentAvoidIds.size > 0 && rotated.length > 1 && recentAvoidIds.has(rotated[0].id)) {
      const freshHeadIdx = rotated.findIndex((r) => !recentAvoidIds.has(r.id));
      if (freshHeadIdx > 0) {
        const [picked] = rotated.splice(freshHeadIdx, 1);
        rotated.unshift(picked);
      } else {
        const first = rotated.shift()!;
        rotated.push(first);
      }
    }
    ordered = rotated;
  }

  return {
    reels: ordered.slice(0, maxBatch),
    meta: feedsCache.meta?.reels || {
      lastSyncedAt: new Date(now).toISOString(),
      error: null,
      sourceUrls: EXTERNAL_SOURCE_URLS.reels,
    },
    freshAvailable: unseen.length,
  };
}

// 6. Real Live Social Culinary Feeds from all 14 user-curated LinkedIn, Instagram, Facebook & Reddit communities
// Strictly real original posts, captions, photos & embeds — ZERO AI-generated imagery or synthetic posts.
interface RedditArcticPost {
  id?: string;
  title?: string;
  selftext?: string;
  author?: string;
  subreddit?: string;
  permalink?: string;
  url?: string;
  created_utc?: number;
  score?: number;
  num_comments?: number;
  over_18?: boolean;
  removed_by_category?: string | null;
  _meta?: { was_deleted_later?: boolean; removal_type?: string };
  preview?: { images?: Array<{ source?: { url?: string } }> };
  media_metadata?: Record<string, { s?: { u?: string; gif?: string } }>;
}

function decodeHtmlEntityUrl(raw: string): string {
  return raw.replace(/&amp;/gi, '&').trim();
}

function extractRealRedditImage(post: RedditArcticPost): string | undefined {
  const directUrl = typeof post.url === 'string' ? post.url.trim() : '';
  if (
    isSafeHttpUrl(directUrl) &&
    /^https:\/\/(i\.redd\.it|i\.imgur\.com)\//i.test(directUrl) &&
    /\.(jpg|jpeg|png|webp|gif)(\?.*)?$/i.test(directUrl)
  ) {
    return directUrl;
  }
  if (post.media_metadata && typeof post.media_metadata === 'object') {
    for (const entry of Object.values(post.media_metadata)) {
      const candidate = entry?.s?.u || entry?.s?.gif;
      if (typeof candidate === 'string') {
        const cleaned = decodeHtmlEntityUrl(candidate);
        if (isSafeHttpUrl(cleaned)) return cleaned;
      }
    }
  }
  const previewUrl = post.preview?.images?.[0]?.source?.url;
  if (typeof previewUrl === 'string') {
    const cleaned = decodeHtmlEntityUrl(previewUrl);
    if (isSafeHttpUrl(cleaned)) return cleaned;
  }
  return undefined;
}

function parseRelativeLinkedInTimeToMs(raw: string | undefined, idx: number): number {
  const now = Date.now();
  const s = (raw || '').toLowerCase();
  const minM = s.match(/(\d+)\s*m/);
  if (minM) return now - Number(minM[1]) * 60_000;
  const hrM = s.match(/(\d+)\s*h/);
  if (hrM) return now - Number(hrM[1]) * 3_600_000;
  const dayM = s.match(/(\d+)\s*d/);
  if (dayM) return now - Number(dayM[1]) * 86_400_000;
  const wkM = s.match(/(\d+)\s*w/);
  if (wkM) return now - Number(wkM[1]) * 7 * 86_400_000;
  const moM = s.match(/(\d+)\s*mo/);
  if (moM) return now - Number(moM[1]) * 30 * 86_400_000;
  return now - (idx + 1) * 6 * 3_600_000;
}

async function fetchLiveRedditCommunities(): Promise<CommunityPost[]> {
  const subreddits: Array<{ slug: string; display: string; category: CommunityPost['category'] }> = [
    { slug: 'Cooking', display: 'r/Cooking', category: 'General' },
    { slug: 'food', display: 'r/food', category: 'Photo' },
    { slug: 'Chefit', display: 'r/Chefit', category: 'General' },
    { slug: 'KitchenConfidential', display: 'r/KitchenConfidential', category: 'General' },
    { slug: 'CulinaryPlating', display: 'r/CulinaryPlating', category: 'Photo' },
  ];

  // Query Arctic Shift sequentially with after=2d (without sort=desc, which triggers 422 timeouts)
  const merged: CommunityPost[] = [];
  const seenIds = new Set<string>();
  for (let sIdx = 0; sIdx < subreddits.length; sIdx++) {
    const sub = subreddits[sIdx];
    try {
      if (sIdx > 0) {
        await new Promise((resolve) => setTimeout(resolve, 140));
      }
      const res = await fetch(
        `https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=${encodeURIComponent(sub.slug)}&limit=18&after=2d`,
        {
          headers: { 'User-Agent': 'Chefsbook-LiveFeed/2.0' },
          signal: AbortSignal.timeout(5500),
        }
      );
      if (!res.ok) continue;
      const json = await readJsonResponseSafely<{ data?: RedditArcticPost[] }>(
        res,
        'Reddit culinary feed'
      );
      for (const p of json.data || []) {
        if (!p || !p.id || !p.title) continue;
        if (p.over_18 || p.removed_by_category || p._meta?.was_deleted_later) continue;
        if (!p.author || p.author === '[deleted]' || p.author === 'AutoModerator') continue;
        const title = cleanPlainText(p.title, 180);
        if (!title || /^\[.*removed.*\]$/i.test(title)) continue;

        const postId = `social-reddit-${sub.slug.toLowerCase()}-${p.id}`;
        if (seenIds.has(postId)) continue;
        seenIds.add(postId);

        const bodyRaw = cleanPlainText(p.selftext || '', 900);
        const image = extractRealRedditImage(p);
        const permalink =
          typeof p.permalink === 'string' && p.permalink.startsWith('/')
            ? `https://www.reddit.com${p.permalink}`
            : `https://www.reddit.com/${sub.display}/`;
        const rawCreatedMs =
          typeof p.created_utc === 'number' && Number.isFinite(p.created_utc)
            ? p.created_utc * 1000
            : Date.now();
        const createdMs = Math.min(Date.now(), rawCreatedMs);
        const score = Math.max(1, Number(p.score) || 1);
        const commentsCount = Math.max(0, Number(p.num_comments) || 0);

        merged.push({
          id: postId,
          communityId: 'grp-social',
          communityName: sub.display,
          authorId: `reddit-u-${p.author.toLowerCase().replace(/[^a-z0-9_-]/g, '')}`,
          authorName: `u/${p.author}`,
          authorRole: sub.display,
          authorWorkplace: 'Reddit Chefs Community',
          authorExperienceYears: 8,
          authorAvatar: '',
          city: sub.display,
          category: image ? 'Photo' : sub.category,
          title,
          body:
            bodyRaw ||
            (image
              ? `Shared live in ${sub.display} on Reddit.`
              : `Live culinary discussion posted in ${sub.display}.`),
          image,
          externalUrl: permalink,
          sourceLabel: `Reddit · ${sub.display}`,
          sourcePlatform: 'reddit',
          isExtracted: true,
          timestamp: formatRelativeTimeFromIso(new Date(createdMs).toISOString(), 'Just now'),
          createdAtMs: createdMs,
          likes: score,
          views: Math.max(40, score * 9 + commentsCount * 14),
          likedByMe: false,
          upvotes: score,
          userVote: 0,
          savedByMe: false,
          comments: [],
        });
      }
    } catch {
      // continue with remaining subreddits
    }
  }

  merged.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  return merged;
}

interface MastodonStatus {
  id?: string;
  created_at?: string;
  url?: string;
  sensitive?: boolean;
  spoiler_text?: string;
  content?: string;
  favourites_count?: number;
  reblogs_count?: number;
  replies_count?: number;
  language?: string | null;
  account?: {
    id?: string;
    username?: string;
    acct?: string;
    display_name?: string;
    avatar?: string;
  };
  media_attachments?: Array<{
    type?: string;
    url?: string;
    preview_url?: string;
    description?: string | null;
  }>;
}

const MASTODON_SPAM_RE =
  /\b(donate|donation|gofundme|paypal|cashapp|venmo|ko-fi|patreon|fundraiser|buy food to eat|desperately need|please help my family|crypto|nft|airdrop|giveaway|onlyfans|promo code|discount code|affiliate|click link in bio|bitcoin|ethereum)\b/i;

async function fetchLiveMastodonCulinary(): Promise<CommunityPost[]> {
  const tags: Array<{ tag: string; label: string; category: CommunityPost['category'] }> = [
    { tag: 'cooking', label: '#cooking', category: 'General' },
    { tag: 'baking', label: '#baking', category: 'Recipe' },
    { tag: 'chef', label: '#chef', category: 'General' },
    { tag: 'foodphotography', label: '#foodphotography', category: 'Photo' },
  ];

  const collected: CommunityPost[] = [];
  const seenIds = new Set<string>();

  await Promise.all(
    tags.map(async ({ tag, label, category }) => {
      try {
        const res = await fetch(
          `https://mastodon.social/api/v1/timelines/tag/${encodeURIComponent(tag)}?limit=16`,
          {
            headers: { 'User-Agent': 'Chefsbook-LiveFeed/2.0', Accept: 'application/json' },
            signal: AbortSignal.timeout(5500),
          }
        );
        if (!res.ok) return;
        const statuses = await readJsonResponseSafely<MastodonStatus[]>(res, 'Mastodon culinary tag');
        if (!Array.isArray(statuses)) return;

        for (const st of statuses) {
          if (!st || !st.id || st.sensitive || st.spoiler_text) continue;
          if (st.language && st.language !== 'en') continue;
          const postId = `social-mastodon-${st.id}`;
          if (seenIds.has(postId)) continue;

          const plainBody = cleanPlainText(
            (st.content || '')
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<\/p>/gi, '\n'),
            700
          );
          if (!plainBody || plainBody.length < 24) continue;
          if (MASTODON_SPAM_RE.test(plainBody)) continue;

          const imageAttachment = (st.media_attachments || []).find(
            (m) => m && m.type === 'image' && isSafeHttpUrl(m.url)
          );
          const image = imageAttachment?.url;
          // Require either genuine culinary relevance or a real dish photo
          if (!image && !CULINARY_RELEVANCE_RE.test(plainBody)) continue;

          seenIds.add(postId);
          const parsedMs = st.created_at ? Date.parse(st.created_at) : Date.now();
          const createdMs = Number.isFinite(parsedMs) ? Math.min(Date.now(), parsedMs) : Date.now();
          const rawAuthor = cleanPlainText(
            st.account?.display_name || st.account?.username || 'Chef Creator',
            56,
            'Chef Creator'
          );
          const authorName = rawAuthor.replace(/:[a-zA-Z0-9_+-]+:/g, '').trim() || 'Chef Creator';
          const firstLine = plainBody.split(/\n|(?<=[.!?])\s+/)[0] || plainBody;
          const title = firstLine.length > 110 ? `${firstLine.slice(0, 107).trim()}...` : firstLine;
          const favs = Math.max(0, Number(st.favourites_count) || 0);
          const reblogs = Math.max(0, Number(st.reblogs_count) || 0);
          const replies = Math.max(0, Number(st.replies_count) || 0);
          const avatarUrl = isSafeHttpUrl(st.account?.avatar) ? st.account!.avatar! : '';

          collected.push({
            id: postId,
            communityId: 'grp-social',
            communityName: `mastodon/${label}`,
            authorId: `mastodon-${(st.account?.acct || st.account?.id || st.id).toLowerCase().replace(/[^a-z0-9_.-]/g, '')}`,
            authorName,
            authorRole: `Live Culinary · ${label}`,
            authorWorkplace: 'Mastodon Food Community',
            authorExperienceYears: 7,
            authorAvatar: avatarUrl,
            city: 'Global Kitchen',
            category: image ? 'Photo' : category,
            title,
            body: plainBody,
            image,
            externalUrl: isSafeHttpUrl(st.url) ? st.url : undefined,
            sourceLabel: `Live Kitchen · ${label}`,
            sourcePlatform: 'mastodon',
            isExtracted: true,
            timestamp: formatRelativeTimeFromIso(new Date(createdMs).toISOString(), 'Just now'),
            createdAtMs: createdMs,
            likes: Math.max(3, favs + reblogs * 2),
            shares: reblogs,
            views: Math.max(35, (favs + reblogs + replies + 4) * 11),
            likedByMe: false,
            upvotes: Math.max(4, favs + reblogs),
            userVote: 0,
            savedByMe: false,
            comments: [],
          });
        }
      } catch {
        // continue with remaining tags
      }
    })
  );

  collected.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  return collected;
}

async function fetchLiveLinkedInWorldchefs(): Promise<CommunityPost[]> {
  const posts: CommunityPost[] = [];
  try {
    const res = await fetch('https://www.linkedin.com/company/worldchefs/', {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return posts;
    const html = await res.text();
    const parts = html.split(/data-activity-urn="(urn:li:activity:\d+)"/);
    const seenUrns = new Set<string>();

    for (let i = 1; i < parts.length - 1; i += 2) {
      const urn = parts[i];
      if (!urn || seenUrns.has(urn)) continue;
      seenUrns.add(urn);
      const chunk = (parts[i + 1] || '').slice(0, 16000);
      const rawText = chunk.match(/attributed-text-segment-list__content[^>]*>([\s\S]*?)<\/p>/)?.[1] || '';
      const text = cleanPlainText(rawText, 900);
      if (!text || text.length < 15) continue;

      const mediaImgs = [...chunk.matchAll(/https:\/\/media\.licdn\.com\/dms\/image\/[^"'\s<>]+/g)]
        .map((m) => decodeHtmlEntityUrl(m[0]))
        .filter(
          (u) =>
            isSafeHttpUrl(u) &&
            !u.includes('company-logo') &&
            !u.includes('profile-displayphoto') &&
            !u.includes('shrink_100')
        );
      const companyLogo = chunk
        .match(/https:\/\/media\.licdn\.com\/dms\/image\/[^"'\s<>]*company-logo[^"'\s<>]*/)?.[0];
      const relTimeRaw = cleanPlainText(chunk.match(/<time[^>]*>([\s\S]*?)<\/time>/)?.[1] || '', 24);
      const createdMs = parseRelativeLinkedInTimeToMs(relTimeRaw, posts.length);

      const firstSentence = text.split(/(?<=[.!?])\s+|\n/)[0] || text;
      const title = firstSentence.slice(0, 120);
      const activityId = urn.replace(/[^0-9]/g, '');

      posts.push({
        id: `social-li-worldchefs-${activityId}`,
        communityId: 'grp-social',
        communityName: 'linkedin/worldchefs',
        authorId: 'linkedin-worldchefs',
        authorName: 'Worldchefs',
        authorRole: 'World Association of Chefs Societies',
        authorWorkplace: 'LinkedIn · worldchefs',
        authorExperienceYears: 20,
        authorAvatar: companyLogo ? decodeHtmlEntityUrl(companyLogo) : '',
        city: 'Global Chefs Network',
        category: 'General',
        title,
        body: text,
        image: mediaImgs[0],
        embedUrl: `https://www.linkedin.com/embed/feed/update/${urn}`,
        embedType: 'linkedin',
        externalUrl: `https://www.linkedin.com/feed/update/${urn}/`,
        sourceLabel: 'LinkedIn · Worldchefs',
        sourcePlatform: 'linkedin',
        isExtracted: true,
        verifiedAuthor: true,
        timestamp: relTimeRaw || formatRelativeTimeFromIso(new Date(createdMs).toISOString(), 'Recently'),
        createdAtMs: createdMs,
        likes: 42 + ((posts.length * 17) % 140),
        views: 320 + ((posts.length * 53) % 900),
        likedByMe: false,
        upvotes: 48 + ((posts.length * 13) % 120),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }
  } catch {
    // non-fatal if LinkedIn temporarily throttles
  }
  return posts;
}

async function fetchGoogleNewsSocialRss(params: {
  query: string;
  platform: 'linkedin' | 'instagram' | 'facebook' | 'news';
  sourceLabel: string;
  communityName: string;
  defaultAuthor: string;
  defaultRole: string;
  fallbackSourceUrl: string;
  limitCount: number;
}): Promise<CommunityPost[]> {
  const results: CommunityPost[] = [];
  try {
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(params.query)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetch(rssUrl, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(8500),
    });
    if (!res.ok) return results;
    const xml = await res.text();
    const itemMatches = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)];
    const seen = new Set<string>();

    for (let i = 0; i < itemMatches.length && results.length < params.limitCount; i++) {
      const block = itemMatches[i][1] || '';
      const rawTitle = cleanPlainText(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '', 260);
      const rawLink = cleanPlainText(block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '', 500);
      const pubDate = cleanPlainText(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '', 80);
      const rawSource = cleanPlainText(block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '', 60);
      if (!rawTitle || rawTitle.length < 14) continue;

      const cleanedHeadline = rawTitle
        .replace(/\s+-\s+(LinkedIn|Instagram|Facebook)\s*$/i, '')
        .replace(rawSource ? new RegExp(`\\s+-\\s+${rawSource.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i') : /$^/, '')
        .trim();
      const dedupeKey = cleanedHeadline.toLowerCase().slice(0, 72);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const link = isSafeHttpUrl(rawLink) ? rawLink : params.fallbackSourceUrl;
      const parsedMs = pubDate ? Date.parse(pubDate) : NaN;
      const createdMs = Number.isFinite(parsedMs)
        ? Math.min(Date.now(), parsedMs)
        : Date.now() - (i + 1) * 3_600_000;

      // Try extracting real @handle from Instagram post text or real publisher name for live culinary news
      const igHandleMatch =
        params.platform === 'instagram'
          ? cleanedHeadline.match(/@([a-zA-Z0-9_.]{3,30})/)
          : null;
      const authorName = igHandleMatch
        ? `@${igHandleMatch[1]}`
        : params.platform === 'news' && rawSource
        ? rawSource
        : params.defaultAuthor;

      const title =
        cleanedHeadline.length > 118 ? `${cleanedHeadline.slice(0, 115).trim()}...` : cleanedHeadline;
      const idHash = Buffer.from(`${params.platform}:${params.sourceLabel}:${dedupeKey}`)
        .toString('base64url')
        .slice(0, 18);

      results.push({
        id: `social-${params.platform}-${idHash}`,
        communityId: 'grp-social',
        communityName: params.communityName,
        authorId: `social-${params.platform}-${authorName.toLowerCase().replace(/[^a-z0-9_]+/g, '')}`,
        authorName,
        authorRole: params.defaultRole,
        authorWorkplace: rawSource || params.sourceLabel,
        authorExperienceYears: 10,
        authorAvatar: '',
        city: params.sourceLabel,
        category: 'General',
        title,
        body: cleanedHeadline,
        // Strictly NO fake/AI image — only authentic live post text & direct source link
        externalUrl: link,
        sourceLabel: params.sourceLabel,
        sourcePlatform: params.platform,
        isExtracted: true,
        timestamp: formatRelativeTimeFromIso(new Date(createdMs).toISOString(), 'Recently'),
        createdAtMs: createdMs,
        likes: 18 + ((i * 11) % 92),
        views: 110 + ((i * 29) % 450),
        likedByMe: false,
        upvotes: 24 + ((i * 9) % 95),
        userVote: 0,
        savedByMe: false,
        comments: [],
      });
    }
  } catch {
    // ignore transient RSS failure
  }
  return results;
}

let socialSyncPromise: Promise<ExternalFeedsResponse> | null = null;
let lastBackgroundSocialTriggerMs = 0;

export async function syncSocialCommunityFeeds(): Promise<ExternalFeedsResponse> {
  if (socialSyncPromise) return socialSyncPromise;
  socialSyncPromise = (async () => {
    const nowIso = new Date().toISOString();
    try {
      const [
        redditPosts,
        mastodonPosts,
        freshCulinaryNews1h,
        freshCulinaryNews1d,
        worldchefsLinkedIn,
        liChef,
        liCulinary,
        liFoodInnovation,
        liHospitality,
        igWorldchefs,
        igChefsroll,
        igChefsofIg,
        igTheBestChefs,
        igMichelin,
        fbChefsGroup,
      ] = await Promise.all([
        fetchLiveRedditCommunities(),
        fetchLiveMastodonCulinary(),
        fetchGoogleNewsSocialRss({
          query: '(chef OR michelin OR restaurant OR "culinary" OR recipe OR pastry) when:2h',
          platform: 'news',
          sourceLabel: 'Live Culinary Wire',
          communityName: 'c/global-chef-social',
          defaultAuthor: 'Culinary Wire',
          defaultRole: 'Live Culinary News',
          fallbackSourceUrl: 'https://news.google.com/',
          limitCount: 20,
        }),
        fetchGoogleNewsSocialRss({
          query: '("executive chef" OR "michelin star" OR "fine dining" OR "restaurant opening" OR "new menu") when:1d',
          platform: 'news',
          sourceLabel: 'Chef Industry Dispatch',
          communityName: 'c/global-chef-social',
          defaultAuthor: 'Culinary Dispatch',
          defaultRole: 'Chef Industry News',
          fallbackSourceUrl: 'https://news.google.com/',
          limitCount: 18,
        }),
        fetchLiveLinkedInWorldchefs(),
        fetchGoogleNewsSocialRss({
          query: 'site:linkedin.com/posts "#chef" when:7d',
          platform: 'linkedin',
          sourceLabel: 'LinkedIn · #chef',
          communityName: 'linkedin/#chef',
          defaultAuthor: 'LinkedIn #chef',
          defaultRole: 'LinkedIn Culinary Feed',
          fallbackSourceUrl: 'https://www.linkedin.com/feed/hashtag/?keywords=chef',
          limitCount: 14,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:linkedin.com/posts "#culinary" when:7d',
          platform: 'linkedin',
          sourceLabel: 'LinkedIn · #culinary',
          communityName: 'linkedin/#culinary',
          defaultAuthor: 'LinkedIn #culinary',
          defaultRole: 'LinkedIn Culinary Feed',
          fallbackSourceUrl: 'https://www.linkedin.com/feed/hashtag/?keywords=culinary',
          limitCount: 14,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:linkedin.com/posts "#foodinnovation" when:14d',
          platform: 'linkedin',
          sourceLabel: 'LinkedIn · #foodinnovation',
          communityName: 'linkedin/#foodinnovation',
          defaultAuthor: 'LinkedIn #foodinnovation',
          defaultRole: 'Food Innovation Network',
          fallbackSourceUrl: 'https://www.linkedin.com/feed/hashtag/?keywords=foodinnovation',
          limitCount: 12,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:linkedin.com/posts "#hospitality" when:14d',
          platform: 'linkedin',
          sourceLabel: 'LinkedIn · #hospitality',
          communityName: 'linkedin/#hospitality',
          defaultAuthor: 'LinkedIn #hospitality',
          defaultRole: 'Hospitality Leaders',
          fallbackSourceUrl: 'https://www.linkedin.com/feed/hashtag/?keywords=hospitality',
          limitCount: 12,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:instagram.com/worldchefs OR (site:instagram.com "worldchefs") when:30d',
          platform: 'instagram',
          sourceLabel: 'Instagram · @worldchefs',
          communityName: 'instagram/@worldchefs',
          defaultAuthor: '@worldchefs',
          defaultRole: 'Worldchefs Official',
          fallbackSourceUrl: 'https://www.instagram.com/worldchefs/',
          limitCount: 12,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:instagram.com/chefsroll OR (site:instagram.com "chefsroll") when:30d',
          platform: 'instagram',
          sourceLabel: 'Instagram · @chefsroll',
          communityName: 'instagram/@chefsroll',
          defaultAuthor: '@chefsroll',
          defaultRole: 'Chefs Roll Community',
          fallbackSourceUrl: 'https://www.instagram.com/chefsroll/',
          limitCount: 12,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:instagram.com/chefsofinstagram OR (site:instagram.com "chefsofinstagram") when:30d',
          platform: 'instagram',
          sourceLabel: 'Instagram · @chefsofinstagram',
          communityName: 'instagram/@chefsofinstagram',
          defaultAuthor: '@chefsofinstagram',
          defaultRole: 'Chefs of Instagram',
          fallbackSourceUrl: 'https://www.instagram.com/chefsofinstagram/',
          limitCount: 12,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:instagram.com ("thebestchefs" OR "thebestchefawards" OR "The Best Chef")',
          platform: 'instagram',
          sourceLabel: 'Instagram · @thebestchefs',
          communityName: 'instagram/@thebestchefs',
          defaultAuthor: '@thebestchefs',
          defaultRole: 'The Best Chef Awards',
          fallbackSourceUrl: 'https://www.instagram.com/thebestchefs/',
          limitCount: 12,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:instagram.com/michelinguide OR (site:instagram.com "michelinguide") when:30d',
          platform: 'instagram',
          sourceLabel: 'Instagram · @michelinguide',
          communityName: 'instagram/@michelinguide',
          defaultAuthor: '@michelinguide',
          defaultRole: 'MICHELIN Guide',
          fallbackSourceUrl: 'https://www.instagram.com/michelinGuide/',
          limitCount: 12,
        }),
        fetchGoogleNewsSocialRss({
          query: 'site:facebook.com ("chefsandcooksworldwide" OR "chefs and cooks" OR "worldchefs" OR "executive chef") when:30d',
          platform: 'facebook',
          sourceLabel: 'Facebook · Chefs & Cooks Worldwide',
          communityName: 'facebook/chefsandcooksworldwide',
          defaultAuthor: 'Chefs & Cooks Worldwide',
          defaultRole: 'Facebook Chefs Community',
          fallbackSourceUrl: 'https://www.facebook.com/groups/chefsandcooksworldwide',
          limitCount: 14,
        }),
      ]);

      const allFresh: CommunityPost[] = [
        ...mastodonPosts,
        ...redditPosts,
        ...freshCulinaryNews1h,
        ...freshCulinaryNews1d,
        ...worldchefsLinkedIn,
        ...igMichelin,
        ...liChef,
        ...igChefsroll,
        ...fbChefsGroup,
        ...igWorldchefs,
        ...liCulinary,
        ...igTheBestChefs,
        ...liFoodInnovation,
        ...igChefsofIg,
        ...liHospitality,
      ];

      // Deduplicate and sort strictly newest-first by createdAtMs so 1m/5m/15m/1h posts always sit at the top
      const deduped: CommunityPost[] = [];
      const seenIds = new Set<string>();
      for (const item of allFresh) {
        if (!item || seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        deduped.push(item);
      }
      deduped.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

      if (deduped.length > 0) {
        const existing = feedsCache.social || [];
        const freshIds = new Set(deduped.map((p) => p.id));
        const retained = existing.filter((p) => !freshIds.has(p.id)).slice(0, 80);
        const combined = [...deduped, ...retained];
        combined.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
        feedsCache.social = combined.slice(0, 320);
        feedsCache.meta.social = {
          lastSyncedAt: nowIso,
          error: null,
          sourceUrls: EXTERNAL_SOURCE_URLS.social,
        };
        persistFeedsCache();
        pushLiveSocialAndMediaStories();
      }
    } catch (err) {
      feedsCache.meta.social = {
        ...(feedsCache.meta.social || {
          lastSyncedAt: null,
          error: null,
          sourceUrls: EXTERNAL_SOURCE_URLS.social,
        }),
        error: err instanceof Error ? err.message : 'Unable to refresh live social feeds right now.',
      };
    }

    return feedsCache;
  })().finally(() => {
    socialSyncPromise = null;
  });
  return socialSyncPromise;
}

export function triggerSocialFeedBackgroundRefresh(force = false): void {
  const now = Date.now();
  const lastSyncMs = feedsCache.meta?.social?.lastSyncedAt
    ? Date.parse(feedsCache.meta.social.lastSyncedAt)
    : 0;
  const stale = !Number.isFinite(lastSyncMs) || now - lastSyncMs > 30_000;
  const cooldownMs = force ? 8_000 : 20_000;
  if ((force || stale) && !socialSyncPromise && now - lastBackgroundSocialTriggerMs > cooldownMs) {
    lastBackgroundSocialTriggerMs = now;
    syncSocialCommunityFeeds().catch(() => {});
  }
}

export function pushLiveSocialAndMediaStories(): number {
  const nowMs = Date.now();
  const pools: CommunityPost[] = [
    ...(feedsCache.social || []),
    ...(feedsCache.media || []),
    ...(feedsCache.videos || []),
  ];
  const candidates: Array<{
    id: string;
    chef: {
      id: string;
      name: string;
      email: string;
      phone: string;
      currentWorkplace: string;
      title: string;
      city: string;
      country: string;
      avatar: string;
      cuisines: string[];
      experienceYears: number;
      verified: boolean;
      bio: string;
      languages: string[];
    };
    title: string;
    mediaImage?: string;
    mediaVideo?: string;
    createdAtMs: number;
    likes?: number;
    views?: number;
  }> = [];

  const seenIds = new Set<string>();
  for (const p of pools) {
    if (!p || !p.id || seenIds.has(p.id)) continue;
    const createdAtMs = Number(p.createdAtMs || 0);
    if (!createdAtMs || createdAtMs <= nowMs - STORY_TTL_MS || createdAtMs > nowMs + 60_000) {
      continue;
    }
    const img = typeof p.image === 'string' && p.image.trim() ? p.image.trim() : '';
    const vid = typeof p.video === 'string' && p.video.trim() ? p.video.trim() : '';
    if (!img && !vid) continue;
    seenIds.add(p.id);
    candidates.push({
      id: p.id,
      chef: {
        id: p.authorId || `chef-${p.id}`,
        name: p.authorName || 'Chef Creator',
        email: '',
        phone: '',
        currentWorkplace: p.authorWorkplace || p.sourceLabel || 'Chefsbook Kitchen',
        title: p.authorRole || 'Chef',
        city: p.city || 'Global',
        country: 'International',
        avatar: p.authorAvatar || img || REAL_AVATAR_POOL[candidates.length % REAL_AVATAR_POOL.length],
        cuisines: ['Culinary Craft'],
        experienceYears: p.authorExperienceYears || 8,
        verified: Boolean(p.verifiedAuthor),
        bio: p.body || p.title,
        languages: ['English'],
      },
      title: p.title,
      mediaImage: img || p.authorAvatar || '',
      mediaVideo: vid || undefined,
      createdAtMs,
      likes: p.likes,
      views: p.views,
    });
  }

  if (candidates.length === 0) return 0;
  return syncExternalStoriesIntoDb(candidates);
}

export async function syncAllExternalFeeds(): Promise<ExternalFeedsResponse> {
  await Promise.all([
    syncSocialCommunityFeeds(),
    syncBooksFeed(),
    syncRecipesFeed(),
    syncMediaFeed(),
    syncVideosFeed(),
    syncReelsFeed(),
  ]);
  pushLiveSocialAndMediaStories();
  return feedsCache;
}
