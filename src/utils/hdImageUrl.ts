/**
 * Upgrades external / crawled / Google / Gmail avatar & photo URLs to HD sizes
 * without breaking signed CDN URLs.
 */

const GOOGLE_CDN_HOST_RE = /(?:^|\.)(?:googleusercontent\.com|ggpht\.com)$/i;
const GRAVATAR_HOST_RE = /(?:^|\.)gravatar\.com$/i;
const TWIMG_HOST_RE = /^pbs\.twimg\.com$/i;
const FB_GRAPH_HOST_RE = /^graph\.facebook\.com$/i;
const UNSPLASH_HOST_RE = /^images\.unsplash\.com$/i;
const PEXELS_HOST_RE = /^images\.pexels\.com$/i;

export function upgradeImageUrlToHd(rawUrl?: string | null): string {
  const s = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!s) return '';

  // Local assets, API blobs, and data URLs pass straight through
  if (
    s.startsWith('data:') ||
    s.startsWith('blob:') ||
    s.startsWith('/')
  ) {
    return s;
  }

  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    return s;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return s;
  }

  const host = parsed.hostname.toLowerCase();

  // 1. Google / Gmail / Google Photos / Firebase Google Auth avatars (e.g. =s96-c or ?sz=50)
  if (GOOGLE_CDN_HOST_RE.test(host)) {
    parsed.protocol = 'https:';
    if (parsed.searchParams.has('sz')) {
      parsed.searchParams.set('sz', '1024');
    }
    if (parsed.searchParams.has('s')) {
      parsed.searchParams.set('s', '1024');
    }

    const sizeTokenRe = /=(?:s|w|h)\d+(?:-(?:c|k|no|rw|rj|nu|p|fv))*/i;
    if (sizeTokenRe.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(sizeTokenRe, '=s1024-c');
    } else if (/\/a\/|\/a-\//i.test(parsed.pathname) && !parsed.pathname.includes('=')) {
      parsed.pathname = `${parsed.pathname}=s1024-c`;
    }
    return parsed.href;
  }

  // 2. Gravatar avatars
  if (GRAVATAR_HOST_RE.test(host)) {
    parsed.protocol = 'https:';
    parsed.searchParams.set('s', '1024');
    if (parsed.searchParams.has('size')) {
      parsed.searchParams.set('size', '1024');
    }
    return parsed.href;
  }

  // 3. Twitter / X profile pictures
  if (TWIMG_HOST_RE.test(host) && /\/profile_images\//i.test(parsed.pathname)) {
    parsed.protocol = 'https:';
    parsed.pathname = parsed.pathname.replace(
      /_(normal|mini|bigger|200x200)(\.[a-z0-9]+)$/i,
      '_400x400$2'
    );
    return parsed.href;
  }

  // 4. Facebook Graph picture endpoint
  if (FB_GRAPH_HOST_RE.test(host) && /\/picture$/i.test(parsed.pathname)) {
    parsed.protocol = 'https:';
    parsed.searchParams.delete('type');
    parsed.searchParams.set('width', '1080');
    parsed.searchParams.set('height', '1080');
    return parsed.href;
  }

  // 5. Unsplash & Pexels curated food photography
  if (UNSPLASH_HOST_RE.test(host)) {
    parsed.protocol = 'https:';
    const w = Number(parsed.searchParams.get('w') || '0');
    if (!w || w < 1200) {
      parsed.searchParams.set('w', '1440');
    }
    parsed.searchParams.set('q', '90');
    return parsed.href;
  }

  if (PEXELS_HOST_RE.test(host)) {
    parsed.protocol = 'https:';
    const w = Number(parsed.searchParams.get('w') || '0');
    if (w > 0 && w < 1200) {
      parsed.searchParams.set('w', '1440');
    }
    return parsed.href;
  }

  return parsed.href;
}

export function isGenericDefaultAvatarUrl(rawUrl?: string | null): boolean {
  const s = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!s || s === '/icon.svg') return true;
  if (/googleusercontent\.com|ggpht\.com|gravatar\.com/i.test(s)) return true;
  return false;
}
