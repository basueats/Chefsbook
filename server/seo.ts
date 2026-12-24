import type express from 'express';
import {
  findChefById,
  getHiddenOrBlockedChefIds,
  getPublicChefs,
  queryChefsPaginated,
} from './chefStore.ts';
import { getExternalFeeds } from './contentSync.ts';
import { getCachedLiveJobs } from './createApp.ts';
import { queryChefProfilePosts, queryCommunityFeed } from './scaleEngine.ts';
import type { Chef, CommunityPost, CulinaryJob, NavSection } from '../src/types.ts';

const SITE_NAME = 'Chefsbook';
const DEFAULT_OG_IMAGE_PATH = '/pwa-512x512.png';

const TOP_CUISINE_HUBS = [
  'Italian',
  'French',
  'Pastry',
  'Japanese',
  'Indian',
  'Middle Eastern',
  'Mediterranean',
  'Mexican',
  'Thai',
  'Spanish',
  'Chinese',
  'Vegan',
];

function escapeHtml(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : String(raw ?? '');
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : String(raw ?? '');
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function clampLength(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

export function resolveSiteOrigin(req: express.Request): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(envUrl)) {
    return envUrl;
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : req.protocol || 'https';
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000')
    .split(',')[0]
    .trim();
  const safeHost = /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHost) ? rawHost : 'localhost:3000';
  const finalProto = safeHost.startsWith('localhost') || safeHost.startsWith('127.0.0.1') ? 'http' : proto;
  return `${finalProto}://${safeHost}`;
}

function sanitizePublicImageUrl(raw: unknown, origin: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (s.startsWith('https://')) {
    return s;
  }
  if (s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/api/chefs/avatar/')) {
    return `${origin}${s}`;
  }
  return `${origin}${DEFAULT_OG_IMAGE_PATH}`;
}

function parseRouteContext(req: express.Request): {
  section: NavSection;
  chefId: string | null;
  cuisine: string;
  query: string;
  isAdmin: boolean;
} {
  const rawPath = (req.path || '/').trim();
  const lowerPath = rawPath.toLowerCase();
  const qs = req.query as Record<string, unknown>;
  const qsSection = typeof qs.section === 'string' ? qs.section.trim().toLowerCase() : '';
  const qsTargetId = typeof qs.targetId === 'string' ? qs.targetId.trim() : '';
  const cuisine = typeof qs.cuisine === 'string' ? qs.cuisine.trim().slice(0, 60) : '';
  const query = typeof qs.q === 'string' ? qs.q.trim().slice(0, 80) : '';

  if (lowerPath === '/admin' || lowerPath.startsWith('/admin/') || qsSection === 'admin') {
    return { section: 'admin', chefId: null, cuisine: '', query: '', isAdmin: true };
  }

  if (lowerPath.startsWith('/chefs/')) {
    const idPart = decodeURIComponent(rawPath.slice('/chefs/'.length).split('/')[0] || '').trim();
    return { section: 'chefs', chefId: idPart || null, cuisine, query, isAdmin: false };
  }

  const pathSectionMap: Record<string, NavSection> = {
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

  if (pathSectionMap[lowerPath] && !(lowerPath === '/' && qsSection)) {
    const sec = pathSectionMap[lowerPath];
    return {
      section: sec,
      chefId: sec === 'chefs' && qsTargetId ? qsTargetId : null,
      cuisine,
      query,
      isAdmin: false,
    };
  }

  const allowedSections = new Set<NavSection>([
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
  const section: NavSection = allowedSections.has(qsSection as NavSection)
    ? (qsSection as NavSection)
    : 'feed';

  return {
    section,
    chefId: section === 'chefs' && qsTargetId ? qsTargetId : null,
    cuisine,
    query,
    isAdmin: section === 'admin',
  };
}

interface ResolvedPageSeo {
  title: string;
  description: string;
  canonicalUrl: string;
  ogType: 'website' | 'profile';
  ogImage: string;
  robots: string;
  keywords: string;
  jsonLd: unknown[];
  crawlerHtml: string;
}

function buildNavLinksHtml(origin: string, formattedTotalChefs = ''): string {
  const dirLabel = formattedTotalChefs
    ? `Verified Chefs Directory (${formattedTotalChefs} Chefs)`
    : 'Verified Chefs Directory';
  const links = [
    { href: `${origin}/`, label: 'Chef Community Feed' },
    { href: `${origin}/chefs`, label: dirLabel },
    { href: `${origin}/recipes`, label: 'Chef Recipes & Culinary Formulas' },
    { href: `${origin}/books`, label: 'Culinary Books & Kitchen Manuals' },
    { href: `${origin}/media`, label: 'Kitchen Photos & Cooking Videos' },
    { href: `${origin}/reels`, label: 'Chef Cooking Reels' },
    { href: `${origin}/jobs`, label: 'Executive Chef & Culinary Jobs' },
  ];
  return `<nav aria-label="Primary Culinary Sections"><ul>${links
    .map((l) => `<li><a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a></li>`)
    .join('')}</ul></nav>`;
}

function buildSeoForRequest(req: express.Request): ResolvedPageSeo {
  const origin = resolveSiteOrigin(req);
  const ctx = parseRouteContext(req);
  const totalDirectoryCount = queryChefsPaginated({ page: 1, limit: 1 }).total;
  const formattedTotalChefs = totalDirectoryCount.toLocaleString('en-US');

  if (ctx.isAdmin || ctx.section === 'messages') {
    return {
      title: ctx.isAdmin ? 'Admin Portal | Chefsbook' : 'Private Chef Messages | Chefsbook',
      description: 'Private authenticated workspace on Chefsbook.',
      canonicalUrl: `${origin}${ctx.isAdmin ? '/admin' : '/messages'}`,
      ogType: 'website',
      ogImage: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
      robots: 'noindex, nofollow',
      keywords: 'Chefsbook',
      jsonLd: [],
      crawlerHtml: '',
    };
  }

  // Individual Verified Chef Profile Page (/chefs/:id)
  if (ctx.section === 'chefs' && ctx.chefId) {
    const hiddenSet = getHiddenOrBlockedChefIds();
    const chef = findChefById(ctx.chefId);
    if (chef && !hiddenSet.has(chef.id)) {
      const works = queryChefProfilePosts(chef.id, chef.name, chef).slice(0, 12);
      const locationStr = [chef.city, chef.country]
        .filter((s) => s && s !== 'Global' && s !== 'International')
        .join(', ');
      const titleRaw = `${chef.name} – ${chef.title || 'Chef'}${locationStr ? ` in ${chef.city}` : ''} | Chefsbook`;
      const title = clampLength(titleRaw, 60);
      const cuisineList = (chef.cuisines || []).slice(0, 3).join(', ');
      const descRaw =
        chef.bio && chef.bio.length > 40
          ? `${chef.bio} Explore ${works.length} culinary works, recipes, and cooking videos by ${chef.name} on Chefsbook.`
          : `Connect with ${chef.name}, ${chef.title || 'Executive Chef'} at ${chef.currentWorkplace || 'Chefsbook'}${locationStr ? ` (${locationStr})` : ''}. Explore ${cuisineList || 'culinary'} dishes, recipes, and videos.`;
      const description = clampLength(descRaw, 158);
      const canonicalUrl = `${origin}/chefs/${encodeURIComponent(chef.id)}`;
      const ogImage = sanitizePublicImageUrl(chef.avatar, origin);

      const personSchema: Record<string, unknown> = {
        '@context': 'https://schema.org',
        '@type': 'Person',
        name: chef.name,
        jobTitle: chef.title || 'Chef',
        url: canonicalUrl,
        image: ogImage,
        description,
        worksFor: chef.currentWorkplace
          ? { '@type': 'Organization', name: chef.currentWorkplace }
          : undefined,
        homeLocation: locationStr
          ? { '@type': 'Place', name: locationStr }
          : undefined,
        knowsAbout: chef.cuisines || [],
      };

      const breadcrumbSchema = {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Chefsbook', item: `${origin}/` },
          { '@type': 'ListItem', position: 2, name: 'Verified Chefs', item: `${origin}/chefs` },
          { '@type': 'ListItem', position: 3, name: chef.name, item: canonicalUrl },
        ],
      };

      const worksSchema =
        works.length > 0
          ? {
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: `Culinary Works by ${chef.name}`,
              numberOfItems: works.length,
              itemListElement: works.slice(0, 8).map((w, idx) => ({
                '@type': 'ListItem',
                position: idx + 1,
                name: w.title,
                url: canonicalUrl,
              })),
            }
          : null;

      const crawlerHtml = `<main style="max-width:900px;margin:0 auto;padding:24px;font-family:sans-serif">
        ${buildNavLinksHtml(origin)}
        <h1>${escapeHtml(chef.name)} — ${escapeHtml(chef.title || 'Chef')}</h1>
        <p>${escapeHtml(chef.currentWorkplace || '')}${locationStr ? ` · ${escapeHtml(locationStr)}` : ''}</p>
        <p>${escapeHtml(chef.bio || description)}</p>
        ${cuisineList ? `<p>Cuisines: ${escapeHtml((chef.cuisines || []).join(', '))}</p>` : ''}
        ${
          works.length > 0
            ? `<section><h2>Culinary Works, Recipes &amp; Videos</h2><ul>${works
                .map(
                  (w) =>
                    `<li><strong>${escapeHtml(w.category)}</strong>: ${escapeHtml(w.title)} — ${escapeHtml(
                      clampLength(w.body || '', 140)
                    )}</li>`
                )
                .join('')}</ul></section>`
            : ''
        }
      </main>`;

      return {
        title,
        description,
        canonicalUrl,
        ogType: 'profile',
        ogImage,
        robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
        keywords: `${chef.name}, ${chef.title}, ${cuisineList}, chef portfolio, recipes, Chefsbook`,
        jsonLd: [personSchema, breadcrumbSchema, ...(worksSchema ? [worksSchema] : [])],
        crawlerHtml,
      };
    }
  }

  // Chefs Directory Page (/chefs)
  if (ctx.section === 'chefs') {
    const filterLabel = ctx.cuisine || ctx.query;
    const title = clampLength(
      filterLabel
        ? `${filterLabel} Chefs Directory | Chefsbook`
        : `Verified Chefs Directory (${formattedTotalChefs} Chefs) | Chefsbook`,
      60
    );
    const description = clampLength(
      filterLabel
        ? `Browse verified ${filterLabel} chefs, executive culinary leaders, private chefs, recipes, and cooking reels on Chefsbook.`
        : `Discover ${formattedTotalChefs} verified executive chefs, pastry masters, private chefs, and culinary creators worldwide with photos, videos, and recipes.`,
      158
    );
    const qsSuffix = ctx.cuisine
      ? `?cuisine=${encodeURIComponent(ctx.cuisine)}`
      : ctx.query
      ? `?q=${encodeURIComponent(ctx.query)}`
      : '';
    const canonicalUrl = `${origin}/chefs${qsSuffix}`;
    const sampleChefs: Chef[] =
      filterLabel
        ? queryChefsPaginated({ page: 1, limit: 24, q: ctx.query, cuisine: ctx.cuisine }).chefs
        : getPublicChefs(24);

    const collectionSchema = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: title,
      description,
      url: canonicalUrl,
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: totalDirectoryCount,
        itemListElement: sampleChefs.slice(0, 12).map((c, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          item: {
            '@type': 'Person',
            name: c.name,
            jobTitle: c.title,
            url: `${origin}/chefs/${encodeURIComponent(c.id)}`,
          },
        })),
      },
    };

    const crawlerHtml = `<main style="max-width:900px;margin:0 auto;padding:24px;font-family:sans-serif">
      ${buildNavLinksHtml(origin)}
      <h1>${escapeHtml(filterLabel ? `${filterLabel} Chefs Directory` : `Global Verified Chefs Directory (${formattedTotalChefs} Chefs)`)}</h1>
      <p>${escapeHtml(description)}</p>
      <ul>${sampleChefs
        .map(
          (c) =>
            `<li><a href="${escapeHtml(`${origin}/chefs/${encodeURIComponent(c.id)}`)}">${escapeHtml(
              c.name
            )}</a> — ${escapeHtml(c.title)} (${escapeHtml([c.city, c.country].filter(Boolean).join(', '))})</li>`
        )
        .join('')}</ul>
    </main>`;

    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      ogImage: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
      robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      keywords: `chefs directory, private chefs, executive chefs, culinary network, ${filterLabel || 'global chefs'}, Chefsbook`,
      jsonLd: [collectionSchema],
      crawlerHtml,
    };
  }

  const ext = getExternalFeeds();

  if (ctx.section === 'recipes') {
    const recipes: CommunityPost[] = (ext.recipes || []).slice(0, 20);
    const title = 'Chef Recipes & Tested Culinary Formulas | Chefsbook';
    const description =
      'Explore chef-tested recipes, gourmet plating guides, pastry formulas, and restaurant-grade cooking techniques curated by verified chefs on Chefsbook.';
    const canonicalUrl = `${origin}/recipes`;
    const firstImg = sanitizePublicImageUrl(recipes[0]?.image, origin);

    const schema = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: title,
      description,
      url: canonicalUrl,
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: recipes.slice(0, 10).map((r, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          item: {
            '@type': 'Recipe',
            name: r.title,
            author: { '@type': 'Person', name: r.authorName || 'Verified Chef' },
            image: sanitizePublicImageUrl(r.image, origin),
            description: clampLength(r.body || r.title, 140),
          },
        })),
      },
    };

    const crawlerHtml = `<main style="max-width:900px;margin:0 auto;padding:24px;font-family:sans-serif">
      ${buildNavLinksHtml(origin)}
      <h1>Chef-Tested Recipes &amp; Culinary Formulas</h1>
      <p>${escapeHtml(description)}</p>
      <ul>${recipes
        .map(
          (r) =>
            `<li><h2>${escapeHtml(r.title)}</h2><p>By ${escapeHtml(r.authorName)} — ${escapeHtml(
              clampLength(r.body || '', 160)
            )}</p></li>`
        )
        .join('')}</ul>
    </main>`;

    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      ogImage: firstImg,
      robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      keywords: 'chef recipes, gourmet recipes, culinary formulas, restaurant recipes, Chefsbook',
      jsonLd: [schema],
      crawlerHtml,
    };
  }

  if (ctx.section === 'books') {
    const books: CommunityPost[] = (ext.books || []).slice(0, 20);
    const title = 'Culinary Books & Kitchen Reference Library | Chefsbook';
    const description =
      'Browse essential culinary books, chef manuals, pastry guides, and gastronomy references curated for culinary professionals on Chefsbook.';
    const canonicalUrl = `${origin}/books`;
    const schema = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: title,
      description,
      url: canonicalUrl,
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: books.slice(0, 10).map((b, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          item: {
            '@type': 'Book',
            name: b.title,
            author: { '@type': 'Person', name: b.authorName || 'Culinary Author' },
          },
        })),
      },
    };
    const crawlerHtml = `<main style="max-width:900px;margin:0 auto;padding:24px;font-family:sans-serif">
      ${buildNavLinksHtml(origin)}
      <h1>Culinary Books &amp; Kitchen Manuals</h1>
      <p>${escapeHtml(description)}</p>
      <ul>${books.map((b) => `<li>${escapeHtml(b.title)} — ${escapeHtml(b.authorName)}</li>`).join('')}</ul>
    </main>`;

    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      ogImage: sanitizePublicImageUrl(books[0]?.image, origin),
      robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      keywords: 'culinary books, chef cookbooks, kitchen manuals, pastry books, Chefsbook',
      jsonLd: [schema],
      crawlerHtml,
    };
  }

  if (ctx.section === 'jobs') {
    const jobs: CulinaryJob[] = getCachedLiveJobs().slice(0, 20);
    const title = 'Executive Chef & Culinary Jobs Worldwide | Chefsbook';
    const description =
      'Find live executive chef, sous chef, pastry chef, and luxury hospitality culinary jobs across hotels and Michelin kitchens worldwide on Chefsbook.';
    const canonicalUrl = `${origin}/jobs`;
    const schema = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: title,
      description,
      url: canonicalUrl,
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: jobs.slice(0, 10).map((j: CulinaryJob) => ({
          '@type': 'JobPosting',
          title: j.title,
          description: clampLength(j.description || j.title, 180),
          hiringOrganization: { '@type': 'Organization', name: j.organization },
          jobLocation: {
            '@type': 'Place',
            address: { '@type': 'PostalAddress', addressLocality: j.city, addressCountry: j.country },
          },
          employmentType: j.employmentType,
        })),
      },
    };
    const crawlerHtml = `<main style="max-width:900px;margin:0 auto;padding:24px;font-family:sans-serif">
      ${buildNavLinksHtml(origin)}
      <h1>Global Executive Chef &amp; Culinary Jobs</h1>
      <p>${escapeHtml(description)}</p>
      <ul>${jobs
        .map(
          (j: CulinaryJob) =>
            `<li><h2>${escapeHtml(j.title)} at ${escapeHtml(j.organization)}</h2><p>${escapeHtml(
              `${j.city}, ${j.country} · ${j.employmentType}`
            )}</p></li>`
        )
        .join('')}</ul>
    </main>`;

    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      ogImage: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
      robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      keywords: 'chef jobs, executive chef jobs, pastry chef jobs, culinary careers, Chefsbook',
      jsonLd: [schema],
      crawlerHtml,
    };
  }

  if (ctx.section === 'reels' || ctx.section === 'media') {
    const isReels = ctx.section === 'reels';
    const items = isReels ? (ext.reels || []).slice(0, 15) : [...(ext.media || []), ...(ext.videos || [])].slice(0, 18);
    const title = isReels
      ? 'Chef Cooking Reels & Kitchen Craft Videos | Chefsbook'
      : 'Kitchen Photography & Chef Cooking Videos | Chefsbook';
    const description = isReels
      ? 'Watch short-form chef cooking reels, plating techniques, knife skills, and pastry craft shared live by chefs worldwide on Chefsbook.'
      : 'Browse original kitchen photography, plated gastronomy dishes, and step-by-step chef cooking videos from verified culinary creators on Chefsbook.';
    const canonicalUrl = `${origin}/${ctx.section}`;
    const schema = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: title,
      description,
      url: canonicalUrl,
    };
    const crawlerHtml = `<main style="max-width:900px;margin:0 auto;padding:24px;font-family:sans-serif">
      ${buildNavLinksHtml(origin)}
      <h1>${escapeHtml(isReels ? 'Chef Cooking Reels' : 'Kitchen Photography & Cooking Videos')}</h1>
      <p>${escapeHtml(description)}</p>
      <ul>${items.map((item) => `<li>${escapeHtml(item.title)} — ${escapeHtml(item.authorName)}</li>`).join('')}</ul>
    </main>`;

    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      ogImage: sanitizePublicImageUrl(items[0]?.image, origin),
      robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
      keywords: 'cooking videos, chef reels, culinary photography, food plating, Chefsbook',
      jsonLd: [schema],
      crawlerHtml,
    };
  }

  // Default Home / Community Feed ('/')
  const title = 'Chefsbook — Global Networking Platform for Chefs';
  const description = `Connect with ${formattedTotalChefs} verified chefs worldwide. Share plating photos, cooking videos, recipes, culinary books, and hospitality jobs on Chefsbook.`;
  const canonicalUrl = `${origin}/`;
  const feedSample = queryCommunityFeed({ page: 1, limit: 10, category: 'All', communityId: 'all', sort: 'top' }).posts;

  const websiteSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: origin,
    description,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${origin}/chefs?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };
  const webAppSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: SITE_NAME,
    url: origin,
    applicationCategory: 'SocialNetworkingApplication',
    operatingSystem: 'All',
    description,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  };
  const orgSchema = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    url: origin,
    logo: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
  };

  const crawlerHtml = `<main style="max-width:900px;margin:0 auto;padding:24px;font-family:sans-serif">
    <h1>Chefsbook — Global Networking Platform for ${escapeHtml(formattedTotalChefs)} Verified Chefs</h1>
    <p>${escapeHtml(description)}</p>
    ${buildNavLinksHtml(origin, formattedTotalChefs)}
    <section><h2>Featured Culinary Works &amp; Chef Highlights</h2><ul>${feedSample
      .map((p) => `<li><strong>${escapeHtml(p.title)}</strong> by ${escapeHtml(p.authorName)} (${escapeHtml(p.category)})</li>`)
      .join('')}</ul></section>
  </main>`;

  return {
    title,
    description,
    canonicalUrl,
    ogType: 'website',
    ogImage: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
    robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
    keywords: 'Chefsbook, chef network, verified chefs directory, chef recipes, culinary jobs, cooking videos, culinary books',
    jsonLd: [websiteSchema, webAppSchema, orgSchema],
    crawlerHtml,
  };
}

export function injectSeoIntoHtml(html: string, req: express.Request): string {
  const seo = buildSeoForRequest(req);
  const headTags = [
    `<title>${escapeHtml(seo.title)}</title>`,
    `<meta name="description" content="${escapeHtml(seo.description)}" />`,
    `<meta name="keywords" content="${escapeHtml(seo.keywords)}" />`,
    `<meta name="robots" content="${escapeHtml(seo.robots)}" />`,
    `<link rel="canonical" href="${escapeHtml(seo.canonicalUrl)}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:type" content="${seo.ogType}" />`,
    `<meta property="og:url" content="${escapeHtml(seo.canonicalUrl)}" />`,
    `<meta property="og:title" content="${escapeHtml(seo.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(seo.description)}" />`,
    `<meta property="og:image" content="${escapeHtml(seo.ogImage)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(seo.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(seo.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(seo.ogImage)}" />`,
    ...seo.jsonLd.map(
      (schema) => `<script type="application/ld+json">${safeJsonLd(schema)}</script>`
    ),
  ].join('\n    ');

  let out = html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name=["'](?:description|keywords|robots)["'][^>]*>/gi, '')
    .replace(/<meta\s+property=["']og:(?:title|description|type|url|image|site_name)["'][^>]*>/gi, '')
    .replace(/<meta\s+name=["']twitter:(?:card|title|description|image)["'][^>]*>/gi, '')
    .replace(/<link\s+rel=["']canonical["'][^>]*>/gi, '')
    .replace(/<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi, '');

  out = out.replace('</head>', `    ${headTags}\n  </head>`);

  if (seo.crawlerHtml) {
    out = out.replace(
      /<div id="root">\s*<\/div>/i,
      `<div id="root"><noscript>${seo.crawlerHtml}</noscript></div>`
    );
  }
  return out;
}

export function registerSeoRoutes(app: express.Express) {
  app.get('/robots.txt', (req, res) => {
    const origin = resolveSiteOrigin(req);
    const txt = [
      'User-agent: *',
      'Allow: /',
      'Disallow: /admin',
      'Disallow: /api/',
      'Disallow: /messages',
      '',
      `Sitemap: ${origin}/sitemap.xml`,
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(txt);
  });

  app.get('/sitemap.xml', (req, res) => {
    const origin = resolveSiteOrigin(req);
    const today = new Date().toISOString().slice(0, 10);
    const totalChefs = queryChefsPaginated({ page: 1, limit: 1 }).total;
    const chefsPerSitemap = 5000;
    const chefSitemapCount = Math.min(20, Math.max(1, Math.ceil(totalChefs / chefsPerSitemap)));

    const sitemapEntries = [
      `${origin}/sitemaps/pages.xml`,
      `${origin}/sitemaps/works.xml`,
      ...Array.from({ length: chefSitemapCount }, (_, i) => `${origin}/sitemaps/chefs-${i + 1}.xml`),
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapEntries
      .map(
        (loc) =>
          `  <sitemap>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${today}</lastmod>\n  </sitemap>`
      )
      .join('\n')}\n</sitemapindex>\n`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  });

  app.get('/sitemaps/pages.xml', (req, res) => {
    const origin = resolveSiteOrigin(req);
    const today = new Date().toISOString().slice(0, 10);
    const coreUrls = [
      { loc: `${origin}/`, changefreq: 'hourly', priority: '1.0' },
      { loc: `${origin}/chefs`, changefreq: 'hourly', priority: '0.95' },
      { loc: `${origin}/recipes`, changefreq: 'daily', priority: '0.9' },
      { loc: `${origin}/books`, changefreq: 'daily', priority: '0.85' },
      { loc: `${origin}/jobs`, changefreq: 'hourly', priority: '0.9' },
      { loc: `${origin}/reels`, changefreq: 'hourly', priority: '0.85' },
      { loc: `${origin}/media`, changefreq: 'daily', priority: '0.85' },
      ...TOP_CUISINE_HUBS.map((cuisine) => ({
        loc: `${origin}/chefs?cuisine=${encodeURIComponent(cuisine)}`,
        changefreq: 'daily',
        priority: '0.8',
      })),
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${coreUrls
      .map(
        (u) =>
          `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
      )
      .join('\n')}\n</urlset>\n`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  });

  app.get('/sitemaps/works.xml', (req, res) => {
    const origin = resolveSiteOrigin(req);
    const today = new Date().toISOString().slice(0, 10);
    const posts = queryCommunityFeed({
      page: 1,
      limit: 500,
      category: 'All',
      communityId: 'all',
      sort: 'top',
    }).posts;
    const seenAuthor = new Set<string>();
    const urls: Array<{ loc: string; title: string; image?: string }> = [];

    for (const p of posts) {
      if (!p.authorId || seenAuthor.has(p.authorId)) continue;
      seenAuthor.add(p.authorId);
      urls.push({
        loc: `${origin}/chefs/${encodeURIComponent(p.authorId)}`,
        title: p.title,
        image: p.image && p.image.startsWith('https://') ? p.image : undefined,
      });
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls
      .map(
        (u) =>
          `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.75</priority>${
            u.image
              ? `\n    <image:image>\n      <image:loc>${escapeXml(u.image)}</image:loc>\n      <image:title>${escapeXml(
                  clampLength(u.title, 100)
                )}</image:title>\n    </image:image>`
              : ''
          }\n  </url>`
      )
      .join('\n')}\n</urlset>\n`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  });

  app.get(/^\/sitemaps\/chefs-(\d+)\.xml$/, (req, res) => {
    const chunk = Math.max(1, Math.min(20, Math.floor(Number(req.params[0]) || 1)));
    const origin = resolveSiteOrigin(req);
    const today = new Date().toISOString().slice(0, 10);

    // 50 pages * 100 chefs = 5,000 chefs per sitemap file
    const chefsPerSitemap = 5000;
    const batchLimit = 100;
    const startPage = (chunk - 1) * 50 + 1;
    const items: Chef[] = [];
    for (let i = 0; i < 50 && items.length < chefsPerSitemap; i++) {
      const pageRes = queryChefsPaginated({
        page: startPage + i,
        limit: batchLimit,
        includePrivate: false,
      });
      if (pageRes.chefs.length === 0) break;
      items.push(...pageRes.chefs);
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items
      .map(
        (c) =>
          `  <url>\n    <loc>${escapeXml(`${origin}/chefs/${encodeURIComponent(c.id)}`)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>${
            chunk === 1 ? '0.8' : '0.6'
          }</priority>\n  </url>`
      )
      .join('\n')}\n</urlset>\n`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  });
}
