import fs from 'fs';
import type { Chef, CommunityPost } from '../src/types.ts';
import { upgradeImageUrlToHd } from '../src/utils/hdImageUrl.ts';
import { computeChefProfileCompleteness } from '../src/utils/profileCompleteness.ts';
import { upsertSyncedChefsInDb } from './chefStore.ts';
import { resolveDataFilePath, safeWriteJsonAtomicSync } from './storagePaths.ts';

const GRONDA_CACHE_FILE = resolveDataFilePath('gronda-sync.json');
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const GRONDA_SEARCH_SOURCES: ReadonlyArray<{
  placeId: string;
  label: string;
  url: string;
  isGlobal?: boolean;
}> = [
  {
    placeId: 'ChIJvRKrsd9IXj4RpwoIwFYv0zM',
    label: 'United Arab Emirates',
    url: 'https://gronda.com/search/chefs?hl=en-IN&location=ChIJvRKrsd9IXj4RpwoIwFYv0zM',
  },
  {
    placeId: 'ChIJkbeSa_BfYzARphNChaFPjNc',
    label: 'India',
    url: 'https://gronda.com/search/chefs?hl=en-IN&location=ChIJkbeSa_BfYzARphNChaFPjNc',
  },
  {
    placeId: 'ChIJf-jc_zTFRT4RMkArgc-I-hw',
    label: 'Qatar',
    url: 'https://gronda.com/search/chefs?hl=en-IN&location=ChIJf-jc_zTFRT4RMkArgc-I-hw',
  },
  {
    placeId: '',
    label: 'Global',
    url: 'https://gronda.com/search/chefs?hl=en-IN',
    isGlobal: true,
  },
];

interface GrondaLocationFilter {
  place_id: string;
  description?: string;
  country_code: string;
  bounds: unknown;
  isCity?: boolean;
  isCountry?: boolean;
  coordinates?: { latitude: number; longitude: number };
}

interface GrondaStoryRaw {
  id: number;
  user_id?: number;
  title?: string | null;
  url?: string | null;
  media_url?: string | null;
  thumbnail_url?: string | null;
  thumbnail_widescreen_url?: string | null;
  video_url?: string | null;
  video_widescreen_url?: string | null;
  is_pro_only?: number | boolean | null;
  fires_count?: number | null;
  published_at?: string | null;
  created_at?: string | null;
  recipe_access?: string | null;
}

interface GrondaSearchChefRaw {
  id: number;
  user_id?: number;
  first_name?: string | null;
  last_name?: string | null;
  public_url?: string | null;
  profile_img?: string | null;
  is_creator?: number | boolean | null;
  is_pro?: number | boolean | null;
  current_job?: {
    company_name?: string | null;
    company_michelin_stars?: number | null;
    position_name?: string | null;
  } | null;
  location_name?: string | null;
  storiesCount?: number | null;
  stories?: GrondaStoryRaw[];
  _region?: string;
}

interface GrondaProfileRecordRaw {
  position_name?: string | null;
  company_name?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  current_job?: boolean | number | null;
  michelin_stars?: number | null;
}

interface GrondaEducationRecordRaw {
  school_name?: string | null;
  description?: string | null;
  finished_at?: string | null;
  type_value?: string | null;
}

interface GrondaLanguageRecordRaw {
  language?: string | null;
  level?: string | null;
}

interface GrondaAwardRecordRaw {
  title?: string | null;
  name?: string | null;
  description?: string | null;
  year?: string | number | null;
}

interface GrondaInitialUserRaw {
  id: number;
  first_name?: string | null;
  last_name?: string | null;
  name?: string | null;
  public_url?: string | null;
  is_creator?: boolean | number | null;
  is_pro?: boolean | number | null;
  profile_img?: string | null;
  biography?: string | null;
  biography_intl?: Record<string, string> | null;
  location_name?: string | null;
  website?: string | null;
  links?: string[] | null;
  followers_count?: number | null;
  user_subscribers_count?: number | null;
  fires_count?: number | null;
  position_name?: string | null;
  company_name?: string | null;
  michelin_stars?: number | null;
  stories_count?: number | null;
  professional_records?: GrondaProfileRecordRaw[] | null;
  education_records?: GrondaEducationRecordRaw[] | null;
  language_records?: GrondaLanguageRecordRaw[] | null;
  award_records?: GrondaAwardRecordRaw[] | null;
  stories?: GrondaStoryRaw[] | null;
  popular_stories?: GrondaStoryRaw[] | null;
}

interface GrondaSyncCache {
  lastSyncedAt: string | null;
  chefs: Chef[];
  posts: CommunityPost[];
  profilesById: Record<string, GrondaInitialUserRaw>;
  searchRowsById?: Record<string, GrondaSearchChefRaw>;
  stats: {
    totalChefs: number;
    totalPosts: number;
    videoPosts: number;
    photoPosts: number;
    avgCompletionPct: number;
    minCompletionPct: number;
    emailsExposed: number;
    sourcesSynced: number;
  };
}

let grondaCache: GrondaSyncCache = {
  lastSyncedAt: null,
  chefs: [],
  posts: [],
  profilesById: {},
  searchRowsById: {},
  stats: {
    totalChefs: 0,
    totalPosts: 0,
    videoPosts: 0,
    photoPosts: 0,
    avgCompletionPct: 0,
    minCompletionPct: 0,
    emailsExposed: 0,
    sourcesSynced: GRONDA_SEARCH_SOURCES.length,
  },
};

let cacheLoadedFromDisk = false;
let syncInFlight: Promise<GrondaSyncCache> | null = null;
let profileCursor = 0;
let postsByChefIdIndex = new Map<string, CommunityPost[]>();

function rebuildPostsByChefIndex(posts: CommunityPost[]) {
  const next = new Map<string, CommunityPost[]>();
  for (const p of posts) {
    let list = next.get(p.authorId);
    if (!list) {
      list = [];
      next.set(p.authorId, list);
    }
    list.push(p);
  }
  postsByChefIdIndex = next;
}

function unwrapGrondaHdMediaUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';
  const plainMarker = '/plain/';
  const plainIdx = s.indexOf(plainMarker);
  if (s.includes('gronda.com/img/') && plainIdx !== -1) {
    s = s.slice(plainIdx + plainMarker.length).replace(/@webp$/i, '');
  }
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return upgradeImageUrlToHd(parsed.href);
  } catch {
    return '';
  }
}

function cleanInlineText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, maxLen) || fallback;
}

function parseGrondaTimestampMs(raw?: string | null, fallbackIndex = 0): number {
  const now = Date.now();
  if (typeof raw === 'string' && raw.trim()) {
    const s = raw.trim();
    const isoCandidate = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(s)
      ? `${s.replace(' ', 'T')}Z`
      : s;
    const ms = Date.parse(isoCandidate);
    if (Number.isFinite(ms) && ms > 1_400_000_000_000) {
      return Math.min(now, ms);
    }
  }
  return now - (7 + fallbackIndex) * 86_400_000;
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

function parseCityCountry(locationName?: string | null, fallbackRegion?: string): { city: string; country: string } {
  const raw = cleanInlineText(locationName, 140);
  const region = cleanInlineText(fallbackRegion, 60) || 'International';
  if (!raw) {
    return {
      city: region === 'United Arab Emirates' ? 'Dubai / UAE' : region,
      country: region,
    };
  }

  // Handle "Abu Dhabi - United Arab Emirates" or "Hatta - Dubai - United Arab Emirates"
  if (raw.includes(' - ')) {
    const parts = raw.split(/\s+-\s+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        city: parts[0].slice(0, 60),
        country: parts[parts.length - 1].slice(0, 60),
      };
    }
  }

  // Handle "New Delhi, Delhi, India" or "Doha, Qatar"
  if (raw.includes(',')) {
    const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        city: parts[0].slice(0, 60),
        country: parts[parts.length - 1].slice(0, 60),
      };
    }
  }

  const lower = raw.toLowerCase();
  if (lower === 'united arab emirates' || lower === 'uae') {
    return { city: 'UAE', country: 'United Arab Emirates' };
  }
  if (lower === 'india') {
    return { city: 'Pan-India', country: 'India' };
  }
  if (lower === 'qatar') {
    return { city: 'Doha', country: 'Qatar' };
  }
  return { city: raw.slice(0, 60), country: region };
}

function computeRealExperienceYears(records?: GrondaProfileRecordRaw[] | null): number {
  if (!Array.isArray(records) || records.length === 0) return 0;
  let earliestMs = Infinity;
  let latestMs = 0;
  const now = Date.now();
  for (const r of records) {
    if (r?.started_at) {
      const start = Date.parse(r.started_at);
      if (Number.isFinite(start) && start > 300_000_000_000 && start < now) {
        if (start < earliestMs) earliestMs = start;
      }
    }
    if (r?.current_job || r?.finished_at === null) {
      latestMs = now;
    } else if (r?.finished_at) {
      const end = Date.parse(r.finished_at);
      if (Number.isFinite(end) && end > latestMs) latestMs = Math.min(now, end);
    }
  }
  if (!Number.isFinite(earliestMs)) return 0;
  const endMs = latestMs > earliestMs ? latestMs : now;
  const years = Math.round((endMs - earliestMs) / (365.25 * 86_400_000));
  return Math.max(0, Math.min(45, years));
}

function inferCuisinesAndSkills(params: {
  bio: string;
  workplace: string;
  title: string;
  country: string;
  storyTitles: string[];
  hasVideos: boolean;
}): { cuisines: string[]; skills: string[] } {
  const haystack = `${params.bio} ${params.workplace} ${params.title} ${params.storyTitles.join(' ')}`.toLowerCase();
  const cuisines: string[] = [];
  const addCuisine = (label: string) => {
    if (!cuisines.includes(label)) cuisines.push(label);
  };

  if (/pastry|patisserie|chocolate|dessert|cake|meringue|tuile|gelato|ice cream|bakery|croissant|brioche|sourdough|tart|custard/.test(haystack)) {
    addCuisine('Pastry & Baking');
  }
  if (/fine dining|michelin|tasting menu|gastronomy|foam|gel|espuma|emulsion|sous vide/.test(haystack)) {
    addCuisine('Fine Dining');
  }
  if (/indian|tandoor|biryani|masala|curry|chaat|paneer|kebab|naan|chutney|mumbai|delhi|chennai|bengaluru/.test(haystack) || params.country === 'India') {
    addCuisine('Indian');
  }
  if (/arabic|levant|middle east|labneh|hummus|tahini|zaatar|shawarma|emirate|dubai|abu dhabi|doha|qatar/.test(haystack) || params.country === 'United Arab Emirates' || params.country === 'Qatar') {
    addCuisine('Middle Eastern');
  }
  if (/sushi|sashimi|japanese|ramen|omakase|miso|dashi|tempura|wagyu|matcha|yuzu/.test(haystack)) {
    addCuisine('Japanese & Asian');
  }
  if (/italian|pasta|risotto|focaccia|pizza|gnocchi|ravioli|tiramisu|truffle/.test(haystack)) {
    addCuisine('Italian');
  }
  if (/french|beurre|consomme|tartare|bouillabaisse|croissant|glace/.test(haystack)) {
    addCuisine('French');
  }
  if (/seafood|fish|salmon|tuna|lobster|crab|prawn|shrimp|oyster|scallop/.test(haystack)) {
    addCuisine('Seafood');
  }
  if (/grill|bbq|smoke|steak|ribeye|brisket|charcoal/.test(haystack)) {
    addCuisine('Grill & Fire');
  }
  if (/vegan|plant-based|vegetarian|dairy-free|gluten-free/.test(haystack)) {
    addCuisine('Plant-Based');
  }
  addCuisine('International');

  const skills: string[] = [];
  const addSkill = (s: string) => {
    if (!skills.includes(s)) skills.push(s);
  };
  if (/menu|concept|r&d|develop/.test(haystack)) addSkill('Menu Development');
  if (/pastry|tuile|chocolate|glaze|meringue|bakery/.test(haystack)) addSkill('Pastry & Confectionery');
  if (/sauce|reduction|jus|emulsion|gel|foam/.test(haystack)) addSkill('Modern Sauces & Techniques');
  if (/plating|garnish|fine dining/.test(haystack)) addSkill('Fine Dining Plating');
  if (/ferment|pickle|kimchi|kombucha|miso|cured/.test(haystack)) addSkill('Fermentation & Curing');
  if (params.storyTitles.length > 0) addSkill('Recipe Creation & R&D');
  if (params.hasVideos) addSkill('Culinary Video Production');
  if (skills.length === 0) addSkill('Kitchen Operations');

  return {
    cuisines: cuisines.slice(0, 6),
    skills: skills.slice(0, 8),
  };
}

function extractBalancedObject(text: string, fromIndex: number): unknown | null {
  const start = text.indexOf('{', fromIndex);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

async function fetchLocationFilterFromSearchPage(url: string): Promise<GrondaLocationFilter | null> {
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) return null;
  const html = await res.text();
  const unesc = html.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const idx = unesc.indexOf('"initialFilters":');
  if (idx === -1) return null;
  const locIdx = unesc.indexOf('"location":', idx);
  if (locIdx === -1) return null;
  const obj = extractBalancedObject(unesc, locIdx) as GrondaLocationFilter | null;
  return obj && obj.place_id && obj.bounds && obj.country_code ? obj : null;
}

async function postGrondaSearchPage(
  page: number,
  size: number,
  payload: Record<string, unknown>
): Promise<{ data?: GrondaSearchChefRaw[]; total?: number } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`https://gronda.com/api/search/chefs?page=${page}&size=${size}`, {
        method: 'POST',
        headers: {
          'User-Agent': BROWSER_UA,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        return (await res.json()) as { data?: GrondaSearchChefRaw[]; total?: number };
      }
    } catch {
      // Retry once after short backoff
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 600));
  }
  return null;
}

async function fetchSearchChefsForLocation(source: (typeof GRONDA_SEARCH_SOURCES)[number]): Promise<GrondaSearchChefRaw[]> {
  if (source.isGlobal) {
    const first = await postGrondaSearchPage(1, 100, {});
    const firstRows = Array.isArray(first?.data) ? first!.data! : [];
    if (firstRows.length === 0) return [];
    const total = Math.max(firstRows.length, Number(first?.total) || 4800);
    // Fetch all featured pages across the global directory (e.g. 4734+ chefs -> 48 pages of 100)
    const totalPages = Math.min(60, Math.max(1, Math.ceil(total / 100)));
    const remainingPages = Array.from({ length: Math.max(0, totalPages - 1) }, (_, idx) => idx + 2);
    const restResults = await runPool(remainingPages, 6, async (page) => {
      const json = await postGrondaSearchPage(page, 100, {});
      return Array.isArray(json?.data) ? json!.data! : [];
    });
    const collected: GrondaSearchChefRaw[] = [];
    for (const r of firstRows) {
      collected.push({ ...r, _region: r.location_name ? undefined : 'International' });
    }
    for (const batch of restResults) {
      for (const r of batch) {
        collected.push({ ...r, _region: r.location_name ? undefined : 'International' });
      }
    }
    return collected;
  }

  let loc = await fetchLocationFilterFromSearchPage(source.url).catch(() => null);
  if (!loc) {
    await new Promise((r) => setTimeout(r, 800));
    loc = await fetchLocationFilterFromSearchPage(source.url).catch(() => null);
  }
  if (!loc) return [];
  const payload = {
    place_id: loc.place_id,
    country_code: loc.country_code,
    bounds: loc.bounds,
    description: loc.description || source.label,
    isCity: Boolean(loc.isCity),
    isCountry: loc.isCountry !== false,
    ...(loc.coordinates
      ? { location: { lat: loc.coordinates.latitude, lng: loc.coordinates.longitude } }
      : {}),
  };

  const collected: GrondaSearchChefRaw[] = [];
  for (let page = 1; page <= 10; page++) {
    const json = await postGrondaSearchPage(page, 50, payload);
    if (!json) break;
    const rows = Array.isArray(json.data) ? json.data : [];
    if (rows.length === 0) break;
    for (const r of rows) {
      collected.push({ ...r, _region: loc.description || source.label });
    }
    if (page * 50 >= (Number(json.total) || 0)) break;
  }
  return collected;
}

async function fetchSingleGrondaProfile(publicUrl: string): Promise<GrondaInitialUserRaw | null> {
  if (!publicUrl) return null;
  try {
    const res = await fetch(`https://gronda.com/@${encodeURIComponent(publicUrl)}`, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const unesc = html.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    const idx = unesc.indexOf('"initialUser":');
    if (idx === -1) return null;
    const parsed = extractBalancedObject(unesc, idx) as GrondaInitialUserRaw | null;
    return parsed && parsed.id ? parsed : null;
  } catch {
    return null;
  }
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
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

function buildChefAndPostsFromGronda(
  searchChef: GrondaSearchChefRaw,
  detail: GrondaInitialUserRaw | undefined
): { chef: Chef; posts: CommunityPost[] } {
  const numericId = detail?.id || searchChef.user_id || searchChef.id;
  const chefId = `gronda-chef-${numericId}`;
  const firstName = cleanInlineText(detail?.first_name ?? searchChef.first_name, 50);
  const lastName = cleanInlineText(detail?.last_name ?? searchChef.last_name, 50);
  const rawName = cleanInlineText(detail?.name || `${firstName} ${lastName}`.trim(), 80) || 'Gronda Chef';
  const publicUrl = cleanInlineText(detail?.public_url || searchChef.public_url, 100);
  const websiteUrl = publicUrl ? `https://gronda.com/@${publicUrl}` : undefined;

  const { city, country } = parseCityCountry(
    detail?.location_name || searchChef.location_name,
    searchChef._region
  );

  const profRecords = Array.isArray(detail?.professional_records) ? detail!.professional_records : [];
  const currentProf = profRecords.find((r) => Boolean(r.current_job)) || profRecords[0];

  const title =
    cleanInlineText(
      detail?.position_name || searchChef.current_job?.position_name || currentProf?.position_name,
      100
    ) || (detail?.is_pro || searchChef.is_pro ? 'Pro Culinary Creator' : 'Culinary Creator');

  const currentWorkplace =
    cleanInlineText(
      detail?.company_name || searchChef.current_job?.company_name || currentProf?.company_name,
      120
    ) || 'Gronda Culinary Network';

  // Deduplicate all stories across search payload, profile latest stories, and popular historical stories
  const storyMap = new Map<number, GrondaStoryRaw>();
  for (const s of [...(detail?.stories || []), ...(detail?.popular_stories || []), ...(searchChef.stories || [])]) {
    if (!s || !s.id) continue;
    const prev = storyMap.get(s.id);
    storyMap.set(s.id, {
      ...prev,
      ...s,
      media_url: s.media_url || prev?.media_url || s.thumbnail_url || prev?.thumbnail_url,
      thumbnail_url: s.thumbnail_url || prev?.thumbnail_url || s.media_url || prev?.media_url,
      video_url: s.video_url || prev?.video_url,
      fires_count: s.fires_count ?? prev?.fires_count,
      published_at: s.published_at || prev?.published_at,
      created_at: s.created_at || prev?.created_at,
    });
  }
  const allStories = Array.from(storyMap.values());
  const storyTitles = allStories.map((s) => cleanInlineText(s.title, 120)).filter(Boolean);
  const firstVideoStory = allStories.find((s) => typeof s.video_url === 'string' && s.video_url.startsWith('https://'));

  const hdProfileImg = unwrapGrondaHdMediaUrl(detail?.profile_img || searchChef.profile_img);
  const fallbackStoryImg = unwrapGrondaHdMediaUrl(
    allStories.find((s) => s.media_url || s.thumbnail_url)?.media_url ||
      allStories.find((s) => s.thumbnail_url)?.thumbnail_url
  );
  const avatar = hdProfileImg || fallbackStoryImg || '';

  const rawBio = cleanInlineText(
    detail?.biography || detail?.biography_intl?.en || '',
    900
  );
  const storiesCount = Number(detail?.stories_count ?? searchChef.storiesCount ?? allStories.length) || allStories.length;
  const followersCount = Number(detail?.followers_count ?? 0) || 0;
  const bioFacts = `${title} at ${currentWorkplace} in ${city}, ${country}. Sharing ${storiesCount} culinary creations on Gronda${
    followersCount > 0 ? ` (${followersCount.toLocaleString()} followers)` : ''
  }.`;
  const bio =
    rawBio.length >= 25
      ? `${rawBio}\n\n${bioFacts}`.slice(0, 1200)
      : rawBio
      ? `${rawBio} — ${bioFacts}`.slice(0, 1200)
      : bioFacts;

  const headline = (
    rawBio.split(/[\n.!?]/)[0]?.trim() ||
    `${title} at ${currentWorkplace} · ${city}, ${country}`
  ).slice(0, 140);

  const experienceYears = computeRealExperienceYears(profRecords);
  const { cuisines, skills } = inferCuisinesAndSkills({
    bio,
    workplace: currentWorkplace,
    title,
    country,
    storyTitles,
    hasVideos: Boolean(firstVideoStory),
  });

  const languages = Array.isArray(detail?.language_records) && detail!.language_records!.length > 0
    ? detail!.language_records!
        .map((l) => cleanInlineText(l.language, 40))
        .filter(Boolean)
        .slice(0, 8)
    : ['English'];

  const learning = Array.isArray(detail?.education_records)
    ? detail!.education_records!
        .map((e) => {
          const school = cleanInlineText(e.school_name, 80);
          const desc = cleanInlineText(e.description, 80);
          return school && desc ? `${school} — ${desc}` : school || desc;
        })
        .filter(Boolean)
        .slice(0, 8)
    : [];

  const awards: string[] = [];
  const michelinStars = Number(detail?.michelin_stars ?? searchChef.current_job?.company_michelin_stars ?? 0) || 0;
  if (michelinStars > 0) {
    awards.push(`${michelinStars}★ MICHELIN Kitchen Experience`);
  }
  if (Array.isArray(detail?.award_records)) {
    for (const a of detail!.award_records!) {
      const label = cleanInlineText(a.title || a.name || a.description, 90);
      if (label) awards.push(label);
    }
  }
  if (detail?.is_pro || searchChef.is_pro) {
    awards.push('Gronda Pro Culinary Creator');
  }

  const certifications = profRecords
    .slice(0, 4)
    .map((r) => {
      const pos = cleanInlineText(r.position_name, 60);
      const comp = cleanInlineText(r.company_name, 60);
      return pos && comp ? `${pos} · ${comp}` : pos || comp;
    })
    .filter(Boolean);

  const chef: Chef = {
    id: chefId,
    name: rawName,
    email: '', // Gronda does not publicly expose private emails; never invent placeholder emails
    phone: '',
    currentWorkplace,
    title,
    city,
    country,
    avatar,
    avatarLocked: Boolean(hdProfileImg),
    cuisines,
    experienceYears,
    verified: Boolean(detail?.is_pro || searchChef.is_pro || detail?.is_creator || searchChef.is_creator || followersCount >= 200 || michelinStars > 0),
    emailVerified: false,
    profileCompleted: true,
    profileDetailsAdded: true,
    bio,
    languages,
    headline,
    certifications: certifications.length > 0 ? certifications : undefined,
    learning: learning.length > 0 ? learning : undefined,
    skills: skills.length > 0 ? skills : undefined,
    awards: awards.length > 0 ? awards : undefined,
    availability: 'Active on Gronda Culinary Network',
    websiteUrl,
    introVideoUrl: firstVideoStory?.video_url || undefined,
    introVideoTitle: firstVideoStory?.title ? cleanInlineText(firstVideoStory.title, 140) : undefined,
    followersCount,
  };

  const posts: CommunityPost[] = [];
  allStories.forEach((story, idx) => {
    const storyTitle = cleanInlineText(story.title, 160);
    if (!storyTitle) return;
    const image = unwrapGrondaHdMediaUrl(story.media_url || story.thumbnail_url);
    const video =
      typeof story.video_url === 'string' && story.video_url.startsWith('https://')
        ? story.video_url
        : undefined;
    if (!image && !video) return;

    const createdAtMs = parseGrondaTimestampMs(story.published_at || story.created_at, idx * 4);
    const fires = Math.max(0, Number(story.fires_count ?? 0) || 0);
    const storySlug = cleanInlineText(story.url, 180);
    const externalUrl = storySlug
      ? `https://gronda.com/recipes/${storySlug}`
      : websiteUrl;

    const isVideo = Boolean(video);
    const category: CommunityPost['category'] = isVideo
      ? 'Cooking Video'
      : /sauce|tuile|gel|foam|custard|cake|curry|biryani|pasta|risotto|bread|sourdough|recipe|broth|glaze/i.test(storyTitle)
      ? 'Recipe'
      : 'Photo';

    const bodyParts = [
      `${storyTitle} — ${isVideo ? 'live cooking reel' : 'culinary creation'} by ${rawName} (${title} at ${currentWorkplace}, ${city}).`,
      story.is_pro_only ? 'Featured Gronda Pro creation & culinary technique.' : 'Shared openly on the Gronda chef feed.',
    ];

    posts.push({
      id: `gronda-post-${story.id}`,
      communityId: isVideo ? 'grp-videos' : category === 'Recipe' ? 'grp-recipes' : 'grp-photos',
      communityName: publicUrl ? `gronda/@${publicUrl}` : isVideo ? 'c/chef-videos' : 'c/kitchen-photos',
      authorId: chefId,
      authorName: rawName,
      authorRole: title,
      authorWorkplace: currentWorkplace,
      authorExperienceYears: experienceYears,
      authorAvatar: avatar,
      city: `${city}, ${country}`,
      category,
      title: storyTitle,
      body: bodyParts.join(' '),
      image: image || undefined,
      video,
      externalUrl,
      sourceLabel: `Gronda · ${rawName}`,
      sourcePlatform: 'gronda',
      isExtracted: false,
      isUserPost: false,
      verifiedAuthor: chef.verified,
      timestamp: formatRelativeTime(createdAtMs),
      createdAtMs,
      likes: Math.max(4, fires > 0 ? fires : 6 + ((story.id % 19) + 1)),
      views: Math.max(45, (fires + 8) * 14),
      likedByMe: false,
      upvotes: Math.max(3, fires + 2),
      userVote: 0,
      savedByMe: false,
      comments: [],
    });
  });

  posts.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
  return { chef, posts };
}

export function initGrondaFromCache(): GrondaSyncCache {
  if (cacheLoadedFromDisk) return grondaCache;
  cacheLoadedFromDisk = true;
  if (!fs.existsSync(GRONDA_CACHE_FILE)) return grondaCache;
  try {
    const raw = fs.readFileSync(GRONDA_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<GrondaSyncCache>;
    if (Array.isArray(parsed.chefs) && parsed.chefs.length > 0) {
      const posts = Array.isArray(parsed.posts) ? parsed.posts : [];
      grondaCache = {
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
        chefs: parsed.chefs,
        posts,
        profilesById:
          parsed.profilesById && typeof parsed.profilesById === 'object' ? parsed.profilesById : {},
        searchRowsById:
          parsed.searchRowsById && typeof parsed.searchRowsById === 'object'
            ? parsed.searchRowsById
            : {},
        stats: parsed.stats || grondaCache.stats,
      };
      rebuildPostsByChefIndex(posts);
      upsertSyncedChefsInDb(grondaCache.chefs);
    }
  } catch (err) {
    console.warn('[GrondaSync] Failed to read cache file:', err instanceof Error ? err.message : err);
  }
  return grondaCache;
}

export function getGrondaSyncedPosts(): CommunityPost[] {
  initGrondaFromCache();
  return grondaCache.posts;
}

export function getGrondaPostsForChef(chefId: string): CommunityPost[] {
  initGrondaFromCache();
  return postsByChefIdIndex.get(chefId) || [];
}

export function getGrondaSyncStatus() {
  initGrondaFromCache();
  return {
    lastSyncedAt: grondaCache.lastSyncedAt,
    stats: grondaCache.stats,
    sources: GRONDA_SEARCH_SOURCES.map((s) => ({ label: s.label, url: s.url })),
  };
}

// Hydrate a single Gronda chef's full SSR profile & historical popular stories on demand when clicked
export async function hydrateGrondaChefDetailOnDemand(chefId: string): Promise<{
  chef?: Chef;
  posts?: CommunityPost[];
} | null> {
  initGrondaFromCache();
  if (!chefId.startsWith('gronda-chef-')) return null;
  const numericKey = chefId.slice('gronda-chef-'.length);
  if (!numericKey) return null;
  if (grondaCache.profilesById[numericKey]) {
    return {
      chef: grondaCache.chefs.find((c) => c.id === chefId),
      posts: getGrondaPostsForChef(chefId),
    };
  }
  const searchRow = grondaCache.searchRowsById?.[numericKey];
  const existingChef = grondaCache.chefs.find((c) => c.id === chefId);
  const publicUrl =
    searchRow?.public_url ||
    (existingChef?.websiteUrl?.includes('/@') ? existingChef.websiteUrl.split('/@')[1] : '');
  if (!publicUrl) return null;

  const detail = await fetchSingleGrondaProfile(publicUrl);
  if (!detail) return null;

  grondaCache.profilesById[numericKey] = detail;
  const syntheticSearchRow: GrondaSearchChefRaw = searchRow || {
    id: detail.id,
    user_id: detail.id,
    first_name: detail.first_name,
    last_name: detail.last_name,
    public_url: detail.public_url,
    profile_img: detail.profile_img,
    is_creator: detail.is_creator,
    is_pro: detail.is_pro,
    location_name: detail.location_name,
    storiesCount: detail.stories_count,
    stories: detail.stories || [],
  };

  const { chef, posts } = buildChefAndPostsFromGronda(syntheticSearchRow, detail);
  const idx = grondaCache.chefs.findIndex((c) => c.id === chefId);
  if (idx >= 0) {
    grondaCache.chefs[idx] = chef;
  } else {
    grondaCache.chefs.push(chef);
  }

  const existingIds = new Set(grondaCache.posts.map((p) => p.id));
  const mergedChefPostsMap = new Map<string, CommunityPost>();
  for (const oldPost of getGrondaPostsForChef(chefId)) {
    mergedChefPostsMap.set(oldPost.id, oldPost);
  }
  for (const newPost of posts) {
    mergedChefPostsMap.set(newPost.id, newPost);
    if (!existingIds.has(newPost.id)) {
      grondaCache.posts.unshift(newPost);
      existingIds.add(newPost.id);
    }
  }
  const updatedChefPosts = Array.from(mergedChefPostsMap.values()).sort(
    (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
  );
  postsByChefIdIndex.set(chefId, updatedChefPosts);
  upsertSyncedChefsInDb([chef]);
  return { chef, posts: updatedChefPosts };
}

export async function syncGrondaChefsAndFeeds(options?: {
  forceFull?: boolean;
}): Promise<GrondaSyncCache> {
  initGrondaFromCache();
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    try {
      const searchBatches = await Promise.all(
        GRONDA_SEARCH_SOURCES.map((src) => fetchSearchChefsForLocation(src).catch(() => []))
      );

      const dedupedSearchChefs = new Map<number, GrondaSearchChefRaw>();
      for (const batch of searchBatches) {
        for (const row of batch) {
          const id = Number(row.user_id || row.id);
          if (!id || dedupedSearchChefs.has(id)) continue;
          dedupedSearchChefs.set(id, row);
        }
      }

      const allSearchChefs = Array.from(dedupedSearchChefs.values());
      if (allSearchChefs.length === 0) {
        return grondaCache;
      }

      const nextProfilesById: Record<string, GrondaInitialUserRaw> = {
        ...grondaCache.profilesById,
      };
      const nextSearchRowsById: Record<string, GrondaSearchChefRaw> = {
        ...(grondaCache.searchRowsById || {}),
      };
      for (const row of allSearchChefs) {
        const key = String(row.user_id || row.id);
        nextSearchRowsById[key] = {
          id: row.id,
          user_id: row.user_id,
          public_url: row.public_url,
        };
      }

      // Prioritize missing SSR profiles (up to 80 per sync cycle, or all if <= 140 missing or forceFull) + rotating 28 live-refresh profiles
      const missingProfiles = allSearchChefs.filter((c) => {
        const key = String(c.user_id || c.id);
        return !nextProfilesById[key] && Boolean(c.public_url);
      });

      const targetMap = new Map<number, GrondaSearchChefRaw>();
      if (options?.forceFull || missingProfiles.length <= 140) {
        for (const m of missingProfiles) {
          targetMap.set(Number(m.user_id || m.id), m);
        }
      } else {
        for (const m of missingProfiles.slice(0, 80)) {
          targetMap.set(Number(m.user_id || m.id), m);
        }
      }

      const rotatingBatchSize = Math.min(28, allSearchChefs.length);
      for (let i = 0; i < rotatingBatchSize; i++) {
        const item = allSearchChefs[(profileCursor + i) % allSearchChefs.length];
        if (item?.public_url) {
          targetMap.set(Number(item.user_id || item.id), item);
        }
      }
      profileCursor = (profileCursor + rotatingBatchSize) % Math.max(1, allSearchChefs.length);

      const targetsToFetch = Array.from(targetMap.values());
      if (targetsToFetch.length > 0) {
        const fetched = await runPool(targetsToFetch, 10, async (chefRow) => {
          const detail = await fetchSingleGrondaProfile(chefRow.public_url || '');
          return { key: String(chefRow.user_id || chefRow.id), detail };
        });
        for (const entry of fetched) {
          if (entry?.detail) {
            nextProfilesById[entry.key] = entry.detail;
          }
        }
      }

      const nextChefById = new Map<string, Chef>();
      const nextPostsById = new Map<string, CommunityPost>();

      for (const searchRow of allSearchChefs) {
        const key = String(searchRow.user_id || searchRow.id);
        const detail = nextProfilesById[key];
        const { chef, posts } = buildChefAndPostsFromGronda(searchRow, detail);
        // Skip empty 404 ghost entries with neither a real name nor an avatar
        if (chef.name === 'Gronda Chef' && !chef.avatar) {
          continue;
        }
        nextChefById.set(chef.id, chef);
        for (const p of posts) {
          if (!nextPostsById.has(p.id)) {
            nextPostsById.set(p.id, p);
          }
        }
      }

      // Preserve previously cached chefs/posts for any region whose search call transiently returned 0 rows
      const anyRegionFailed = searchBatches.some((b) => b.length === 0);
      if (anyRegionFailed) {
        const preservedChefIds = new Set<string>();
        for (const prevChef of grondaCache.chefs) {
          if (
            prevChef.id &&
            !nextChefById.has(prevChef.id) &&
            !(prevChef.name === 'Gronda Chef' && !prevChef.avatar)
          ) {
            nextChefById.set(prevChef.id, prevChef);
            preservedChefIds.add(prevChef.id);
          }
        }
        for (const prevPost of grondaCache.posts) {
          if (preservedChefIds.has(prevPost.authorId) && !nextPostsById.has(prevPost.id)) {
            nextPostsById.set(prevPost.id, prevPost);
          }
        }
      }

      const nextChefs = Array.from(nextChefById.values());
      const nextPosts = Array.from(nextPostsById.values()).sort(
        (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
      );

      let pctSum = 0;
      let minPct = 100;
      for (const chef of nextChefs) {
        const comp = computeChefProfileCompleteness(chef).percentage;
        pctSum += comp;
        if (comp < minPct) minPct = comp;
      }

      const videoPosts = nextPosts.filter((p) => Boolean(p.video)).length;
      const photoPosts = nextPosts.length - videoPosts;

      grondaCache = {
        lastSyncedAt: new Date().toISOString(),
        chefs: nextChefs,
        posts: nextPosts,
        profilesById: nextProfilesById,
        searchRowsById: nextSearchRowsById,
        stats: {
          totalChefs: nextChefs.length,
          totalPosts: nextPosts.length,
          videoPosts,
          photoPosts,
          avgCompletionPct: nextChefs.length > 0 ? Math.round(pctSum / nextChefs.length) : 0,
          minCompletionPct: nextChefs.length > 0 ? minPct : 0,
          emailsExposed: 0,
          sourcesSynced: GRONDA_SEARCH_SOURCES.length,
        },
      };

      rebuildPostsByChefIndex(nextPosts);
      upsertSyncedChefsInDb(nextChefs);
      safeWriteJsonAtomicSync(GRONDA_CACHE_FILE, grondaCache);
    } catch (err) {
      console.error('[GrondaSync] Sync error:', err instanceof Error ? err.message : err);
    } finally {
      syncInFlight = null;
    }

    return grondaCache;
  })();

  return syncInFlight;
}
