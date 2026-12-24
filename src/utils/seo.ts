import type { Chef, CommunityPost, NavSection } from '../types';

const ALLOWED_SECTIONS = new Set<NavSection>([
  'feed',
  'reels',
  'media',
  'recipes',
  'books',
  'jobs',
  'chefs',
  'messages',
  'admin',
]);

const PATH_SECTION_MAP: Record<string, NavSection> = {
  '/': 'feed',
  '/feed': 'feed',
  '/reels': 'reels',
  '/media': 'media',
  '/photos': 'media',
  '/videos': 'media',
  '/recipes': 'recipes',
  '/books': 'books',
  '/jobs': 'jobs',
  '/chefs': 'chefs',
  '/messages': 'messages',
};

export function parseNavLocationFromWindow(): {
  section: NavSection;
  selectedChefId: string | null;
  chatChefId: string | null;
  isAdminRoute: boolean;
} {
  if (typeof window === 'undefined') {
    return { section: 'feed', selectedChefId: null, chatChefId: null, isAdminRoute: false };
  }
  const rawPath = window.location.pathname || '/';
  const lowerPath = rawPath.toLowerCase();
  const qs = new URLSearchParams(window.location.search);
  const qsSec = qs.get('section')?.toLowerCase() || '';
  const qsTarget = qs.get('targetId') || null;

  if (lowerPath === '/admin' || lowerPath.startsWith('/admin/') || qsSec === 'admin') {
    return { section: 'admin', selectedChefId: null, chatChefId: null, isAdminRoute: true };
  }

  if (lowerPath.startsWith('/chefs/')) {
    const idPart = decodeURIComponent(rawPath.slice('/chefs/'.length).split('/')[0] || '').trim();
    return {
      section: 'chefs',
      selectedChefId: idPart || null,
      chatChefId: null,
      isAdminRoute: false,
    };
  }

  if (PATH_SECTION_MAP[lowerPath] && !(lowerPath === '/' && qsSec)) {
    const sec = PATH_SECTION_MAP[lowerPath];
    return {
      section: sec,
      selectedChefId: sec === 'chefs' ? qsTarget : null,
      chatChefId: sec === 'messages' ? qsTarget : null,
      isAdminRoute: false,
    };
  }

  const sec: NavSection = ALLOWED_SECTIONS.has(qsSec as NavSection)
    ? (qsSec as NavSection)
    : 'feed';
  return {
    section: sec,
    selectedChefId: sec === 'chefs' ? qsTarget : null,
    chatChefId: sec === 'messages' ? qsTarget : null,
    isAdminRoute: false,
  };
}

export function buildCleanNavUrl(next: {
  section: NavSection;
  selectedChefId?: string | null;
  chatChefId?: string | null;
  isAdminRoute?: boolean;
}): string {
  if (next.isAdminRoute || next.section === 'admin') return '/admin';
  if (next.section === 'chefs' && next.selectedChefId) {
    return `/chefs/${encodeURIComponent(next.selectedChefId)}`;
  }
  if (next.section === 'messages' && next.chatChefId) {
    return `/messages?targetId=${encodeURIComponent(next.chatChefId)}`;
  }
  if (next.section !== 'feed') {
    return `/${encodeURIComponent(next.section)}`;
  }
  return '/';
}

function clampSeoText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

function upsertMetaTag(attrName: 'name' | 'property', attrValue: string, content: string) {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector(`meta[${attrName}="${attrValue}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href: string) {
  if (typeof document === 'undefined') return;
  let link = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function upsertJsonLdScript(schemas: unknown[]) {
  if (typeof document === 'undefined') return;
  let script = document.getElementById('chefsbook-seo-jsonld') as HTMLScriptElement | null;
  if (schemas.length === 0) {
    if (script) script.remove();
    return;
  }
  if (!script) {
    script = document.createElement('script');
    script.id = 'chefsbook-seo-jsonld';
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(schemas.length === 1 ? schemas[0] : schemas);
}

export function syncDocumentSeo(params: {
  section: NavSection;
  isAdminRoute: boolean;
  selectedChef: Chef | null;
  selectedChefPostsCount: number;
  totalChefsCount: number;
  chefCuisineTab?: string;
  chefSearch?: string;
  feedSample?: CommunityPost[];
}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const origin = window.location.origin;
  const formattedTotal = Math.max(1, params.totalChefsCount).toLocaleString('en-US');
  const defaultOgImg = `${origin}/pwa-512x512.png`;

  let title = 'Chefsbook — Global Networking Platform for Chefs';
  let description =
    params.totalChefsCount > 0
      ? `Connect with ${formattedTotal} verified chefs worldwide. Share plating photos, cooking videos, recipes, culinary books, and hospitality jobs on Chefsbook.`
      : 'Connect with verified chefs worldwide. Share plating photos, cooking videos, recipes, culinary books, and hospitality jobs on Chefsbook.';
  let canonicalUrl = `${origin}/`;
  let ogType: 'website' | 'profile' = 'website';
  let ogImage = defaultOgImg;
  let robots = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
  let keywords =
    'Chefsbook, chef network, verified chefs directory, chef recipes, culinary jobs, cooking videos';
  let schemas: unknown[] = [];

  if (params.isAdminRoute || params.section === 'admin' || params.section === 'messages') {
    title =
      params.section === 'messages'
        ? 'Chef Direct Messages | Chefsbook'
        : 'Admin Registry | Chefsbook';
    description = 'Private authenticated workspace on Chefsbook.';
    canonicalUrl = `${origin}${window.location.pathname}`;
    robots = 'noindex, nofollow';
  } else if (params.section === 'chefs' && params.selectedChef) {
    const c = params.selectedChef;
    const loc = [c.city, c.country].filter((s) => s && s !== 'Global' && s !== 'International').join(', ');
    title = clampSeoText(
      `${c.name} – ${c.title || 'Chef'}${loc ? ` in ${c.city}` : ''} | Chefsbook`,
      60
    );
    const cuisineStr = (c.cuisines || []).slice(0, 3).join(', ');
    description = clampSeoText(
      c.bio && c.bio.length > 35
        ? `${c.bio} View ${params.selectedChefPostsCount} culinary works, recipes, and cooking videos by ${c.name} on Chefsbook.`
        : `Connect with ${c.name}, ${c.title || 'Executive Chef'} at ${c.currentWorkplace || 'Chefsbook'}${loc ? ` (${loc})` : ''}. View ${cuisineStr || 'culinary'} recipes and videos.`,
      158
    );
    canonicalUrl = `${origin}/chefs/${encodeURIComponent(c.id)}`;
    ogType = 'profile';
    ogImage = c.avatar && c.avatar.startsWith('https://') ? c.avatar : defaultOgImg;
    keywords = `${c.name}, ${c.title}, ${cuisineStr}, chef portfolio, recipes, Chefsbook`;
    schemas = [
      {
        '@context': 'https://schema.org',
        '@type': 'Person',
        name: c.name,
        jobTitle: c.title || 'Chef',
        url: canonicalUrl,
        image: ogImage,
        description,
        knowsAbout: c.cuisines || [],
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Chefsbook', item: `${origin}/` },
          { '@type': 'ListItem', position: 2, name: 'Verified Chefs', item: `${origin}/chefs` },
          { '@type': 'ListItem', position: 3, name: c.name, item: canonicalUrl },
        ],
      },
    ];
  } else if (params.section === 'chefs') {
    const filterTerm =
      params.chefSearch?.trim() ||
      (params.chefCuisineTab && params.chefCuisineTab !== 'All Cuisines' ? params.chefCuisineTab : '');
    title = clampSeoText(
      filterTerm
        ? `${filterTerm} Chefs Directory | Chefsbook`
        : `Verified Chefs Directory (${formattedTotal} Chefs) | Chefsbook`,
      60
    );
    description = clampSeoText(
      filterTerm
        ? `Discover verified ${filterTerm} chefs, executive culinary leaders, and private chefs with recipes, photos, and cooking videos on Chefsbook.`
        : `Browse ${formattedTotal} verified executive chefs, pastry chefs, and private culinary creators worldwide with recipes, photos, and videos.`,
      158
    );
    canonicalUrl = `${origin}/chefs`;
    keywords = `chefs directory, private chefs, executive chefs, ${filterTerm || 'global chefs'}, Chefsbook`;
    schemas = [
      {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        url: canonicalUrl,
      },
    ];
  } else if (params.section === 'recipes') {
    title = 'Chef Recipes & Tested Culinary Formulas | Chefsbook';
    description =
      'Explore chef-tested recipes, gourmet plating guides, pastry formulas, and restaurant cooking techniques shared by chefs on Chefsbook.';
    canonicalUrl = `${origin}/recipes`;
    keywords = 'chef recipes, gourmet recipes, culinary formulas, pastry recipes, Chefsbook';
    schemas = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: canonicalUrl }];
  } else if (params.section === 'books') {
    title = 'Culinary Books & Kitchen Reference Library | Chefsbook';
    description =
      'Browse essential culinary books, chef manuals, pastry guides, and gastronomy references curated for culinary professionals on Chefsbook.';
    canonicalUrl = `${origin}/books`;
    keywords = 'culinary books, chef cookbooks, kitchen manuals, gastronomy library, Chefsbook';
    schemas = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: canonicalUrl }];
  } else if (params.section === 'jobs') {
    title = 'Executive Chef & Culinary Jobs Worldwide | Chefsbook';
    description =
      'Browse live executive chef, sous chef, pastry chef, and luxury hospitality culinary jobs across hotels and fine dining kitchens worldwide.';
    canonicalUrl = `${origin}/jobs`;
    keywords = 'chef jobs, executive chef jobs, pastry chef jobs, culinary careers, Chefsbook';
    schemas = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: canonicalUrl }];
  } else if (params.section === 'reels') {
    title = 'Chef Cooking Reels & Kitchen Craft Videos | Chefsbook';
    description =
      'Watch short-form chef cooking reels, knife skills, plating techniques, and pastry craft shared live by culinary creators worldwide.';
    canonicalUrl = `${origin}/reels`;
    keywords = 'cooking reels, chef videos, plating techniques, knife skills, Chefsbook';
    schemas = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: canonicalUrl }];
  } else if (params.section === 'media') {
    title = 'Kitchen Photography & Chef Cooking Videos | Chefsbook';
    description =
      'Explore original kitchen photography, plated dishes, and step-by-step chef cooking videos curated from verified culinary creators.';
    canonicalUrl = `${origin}/media`;
    keywords = 'culinary photography, kitchen photos, chef cooking videos, food plating, Chefsbook';
    schemas = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: canonicalUrl }];
  } else {
    schemas = [
      {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: 'Chefsbook',
        url: origin,
        description,
        potentialAction: {
          '@type': 'SearchAction',
          target: `${origin}/chefs?q={search_term_string}`,
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: 'Chefsbook',
        url: origin,
        applicationCategory: 'SocialNetworkingApplication',
        operatingSystem: 'All',
        description,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      },
    ];
  }

  document.title = title;
  upsertMetaTag('name', 'description', description);
  upsertMetaTag('name', 'keywords', keywords);
  upsertMetaTag('name', 'robots', robots);
  upsertCanonicalLink(canonicalUrl);
  upsertMetaTag('property', 'og:site_name', 'Chefsbook');
  upsertMetaTag('property', 'og:type', ogType);
  upsertMetaTag('property', 'og:url', canonicalUrl);
  upsertMetaTag('property', 'og:title', title);
  upsertMetaTag('property', 'og:description', description);
  upsertMetaTag('property', 'og:image', ogImage);
  upsertMetaTag('name', 'twitter:card', 'summary_large_image');
  upsertMetaTag('name', 'twitter:title', title);
  upsertMetaTag('name', 'twitter:description', description);
  upsertMetaTag('name', 'twitter:image', ogImage);
  upsertJsonLdScript(schemas);
}
