function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read selected image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error('Could not decode selected image. Please use JPG, PNG, or WebP.'));
    img.src = src;
  });
}

function clampByte(n: number): number {
  return n <= 0 ? 0 : n >= 255 ? 255 : Math.round(n);
}

/**
 * Multi-step bicubic-style Canvas scaling so low-res images upscale smoothly to HD
 * without blocky pixel artifacts, and high-res images downscale cleanly without moire.
 */
function drawScaledToCanvas(
  img: HTMLImageElement,
  targetW: number,
  targetH: number
): HTMLCanvasElement {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;

  let currentCanvas = document.createElement('canvas');
  currentCanvas.width = srcW;
  currentCanvas.height = srcH;
  const initCtx = currentCanvas.getContext('2d');
  if (!initCtx) {
    throw new Error('Canvas image processing unavailable.');
  }
  initCtx.fillStyle = '#ffffff';
  initCtx.fillRect(0, 0, srcW, srcH);
  initCtx.drawImage(img, 0, 0, srcW, srcH);

  // Step up or down gradually (max 1.65x upscale or 0.5x downscale per pass) for crisp edges
  let curW = srcW;
  let curH = srcH;
  while (curW !== targetW || curH !== targetH) {
    let nextW = targetW;
    let nextH = targetH;
    if (curW < targetW && targetW / curW > 1.65) {
      nextW = Math.min(targetW, Math.round(curW * 1.65));
      nextH = Math.min(targetH, Math.round(curH * 1.65));
    } else if (curW > targetW && curW / targetW > 2) {
      nextW = Math.max(targetW, Math.round(curW * 0.5));
      nextH = Math.max(targetH, Math.round(curH * 0.5));
    }

    const stepCanvas = document.createElement('canvas');
    stepCanvas.width = nextW;
    stepCanvas.height = nextH;
    const stepCtx = stepCanvas.getContext('2d');
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.drawImage(currentCanvas, 0, 0, curW, curH, 0, 0, nextW, nextH);

    currentCanvas = stepCanvas;
    curW = nextW;
    curH = nextH;
  }

  return currentCanvas;
}

/**
 * Automatic non-destructive HD photo enhancement:
 * 1. Auto-exposure & percentile dynamic-range contrast balancing for dim/flat images.
 * 2. Gentle culinary vibrance enhancement (saturates muted tones while protecting highlights).
 * 3. Luminance-aware 3x3 unsharp-mask clarity sharpening (stronger for upscaled low-res inputs).
 */
function enhanceCanvasPixelsToHD(
  canvas: HTMLCanvasElement,
  options: { sharpenAmount: number; vibranceBoost: number; toneBlend: number }
): HTMLCanvasElement {
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const w = canvas.width;
  const h = canvas.height;
  if (w < 8 || h < 8) return canvas;

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const totalPixels = w * h;

  // Step 1: Luminance histogram for safe percentile contrast & shadow balance
  const hist = new Uint32Array(256);
  let sumLum = 0;
  let sampled = 0;
  const step = Math.max(1, Math.floor(totalPixels / 25000));
  for (let p = 0; p < totalPixels; p += step) {
    const idx = p * 4;
    const lum = clampByte(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
    hist[lum]++;
    sumLum += lum;
    sampled++;
  }

  let lowCutoff = 0;
  let highCutoff = 255;
  if (sampled > 0) {
    const lowTarget = sampled * 0.02;
    const highTarget = sampled * 0.98;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= lowTarget) {
        lowCutoff = i;
        break;
      }
    }
    acc = 0;
    for (let i = 255; i >= 0; i--) {
      acc += hist[i];
      if (sampled - acc <= highTarget) {
        highCutoff = i;
        break;
      }
    }
  }

  const range = Math.max(40, highCutoff - lowCutoff);
  const rawGain = Math.min(1.42, 245 / range);
  const gain = 1 + (rawGain - 1) * options.toneBlend;
  const meanLum = sampled > 0 ? sumLum / sampled : 128;
  // Subtle gamma-like shadow lift for dark kitchen/phone photos
  const shadowLift = meanLum < 105 ? Math.min(18, (105 - meanLum) * 0.28) : 0;

  // Compute luminance map & apply tone + vibrance adjustment
  const lumMap = new Float32Array(totalPixels);
  for (let p = 0; p < totalPixels; p++) {
    const idx = p * 4;
    let r = (data[idx] - lowCutoff * options.toneBlend) * gain + shadowLift;
    let g = (data[idx + 1] - lowCutoff * options.toneBlend) * gain + shadowLift;
    let b = (data[idx + 2] - lowCutoff * options.toneBlend) * gain + shadowLift;

    r = Math.max(0, Math.min(255, r));
    g = Math.max(0, Math.min(255, g));
    b = Math.max(0, Math.min(255, b));

    // Selective vibrance (enhances muted regions more than already-vivid colors)
    const maxCh = Math.max(r, g, b);
    const minCh = Math.min(r, g, b);
    const sat = maxCh > 0 ? (maxCh - minCh) / 255 : 0;
    const avg = (r + g + b) / 3;
    const vibAmt = options.vibranceBoost * (1 - sat * 0.75);
    r = clampByte(avg + (r - avg) * (1 + vibAmt));
    g = clampByte(avg + (g - avg) * (1 + vibAmt));
    b = clampByte(avg + (b - avg) * (1 + vibAmt));

    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    lumMap[p] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // Step 2: Luminance Unsharp Mask (3x3 Gaussian-like blur subtraction) for HD crispness
  const amt = options.sharpenAmount;
  if (amt > 0.01 && w >= 4 && h >= 4) {
    for (let y = 1; y < h - 1; y++) {
      const rowOffset = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = rowOffset + x;
        const center = lumMap[p];
        const blur =
          (lumMap[p - w - 1] +
            2 * lumMap[p - w] +
            lumMap[p - w + 1] +
            2 * lumMap[p - 1] +
            4 * center +
            2 * lumMap[p + 1] +
            lumMap[p + w - 1] +
            2 * lumMap[p + w] +
            lumMap[p + w + 1]) /
          16;

        const detail = center - blur;
        // Micro-noise gate so dark flat noise isn't amplified
        if (Math.abs(detail) < 2) continue;
        const delta = Math.max(-28, Math.min(28, detail * amt));
        const idx = p * 4;
        data[idx] = clampByte(data[idx] + delta);
        data[idx + 1] = clampByte(data[idx + 1] + delta);
        data[idx + 2] = clampByte(data[idx + 2] + delta);
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

function buildHdEnhancedCanvas(
  img: HTMLImageElement,
  minLongEdge: number,
  maxLongEdge: number,
  isPortrait: boolean
): HTMLCanvasElement {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) {
    throw new Error('Selected image has invalid dimensions.');
  }

  const longEdge = Math.max(srcW, srcH);
  // Auto-upscale low-res images up to HD long edge, or cap oversized ones cleanly
  const desiredLongEdge =
    longEdge < minLongEdge ? minLongEdge : Math.min(maxLongEdge, longEdge);
  const scale = desiredLongEdge / longEdge;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const wasLowRes = longEdge < minLongEdge;
  const canvas = drawScaledToCanvas(img, targetW, targetH);

  return enhanceCanvasPixelsToHD(canvas, {
    sharpenAmount: isPortrait ? (wasLowRes ? 0.34 : 0.22) : wasLowRes ? 0.5 : 0.32,
    vibranceBoost: isPortrait ? 0.08 : 0.14,
    toneBlend: isPortrait ? 0.35 : 0.48,
  });
}

function encodeCanvasAtTargetDimension(
  sourceCanvas: HTMLCanvasElement,
  maxDim: number,
  quality: number
): string {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const longEdge = Math.max(w, h);
  if (longEdge <= maxDim) {
    return sourceCanvas.toDataURL('image/jpeg', quality);
  }
  const scale = maxDim / longEdge;
  const nextW = Math.max(1, Math.round(w * scale));
  const nextH = Math.max(1, Math.round(h * scale));
  const down = document.createElement('canvas');
  down.width = nextW;
  down.height = nextH;
  const ctx = down.getContext('2d');
  if (!ctx) return sourceCanvas.toDataURL('image/jpeg', quality);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, w, h, 0, 0, nextW, nextH);
  return down.toDataURL('image/jpeg', quality);
}

export async function compressChefImageFile(
  file: File,
  maxDimension = 1280,
  quality = 0.88
): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (typeof document === 'undefined') {
    return rawDataUrl;
  }

  try {
    const img = await loadHtmlImage(rawDataUrl);
    const enhanced = buildHdEnhancedCanvas(img, Math.min(960, maxDimension), maxDimension, false);
    return enhanced.toDataURL('image/jpeg', quality);
  } catch {
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(rawDataUrl)) {
      return rawDataUrl;
    }
    throw new Error('Unsupported image format. Please choose a JPG, PNG, or WebP image.');
  }
}

export async function compressPortraitForCloud(file: File): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (typeof document === 'undefined') {
    return rawDataUrl;
  }

  const img = await loadHtmlImage(rawDataUrl);
  // Auto-enhance & upscale small portraits to crisp 720px–900px HD portrait
  const enhancedCanvas = buildHdEnhancedCanvas(img, 720, 900, true);
  const passes: Array<[number, number]> = [
    [900, 0.88],
    [720, 0.82],
    [600, 0.76],
    [480, 0.7],
    [360, 0.62],
    [280, 0.54],
    [240, 0.48],
    [200, 0.44],
    [160, 0.4],
  ];

  let result = '';
  for (const [dim, quality] of passes) {
    result = encodeCanvasAtTargetDimension(enhancedCanvas, dim, quality);
    if (result.length <= 200_000) {
      return result;
    }
  }
  let dim = 140;
  let quality = 0.36;
  while (result.length > 240_000 && (dim >= 80 || quality >= 0.25)) {
    result = encodeCanvasAtTargetDimension(enhancedCanvas, dim, quality);
    dim = Math.max(72, Math.round(dim * 0.85));
    quality = Math.max(0.24, Number((quality - 0.05).toFixed(2)));
  }
  return result;
}

export async function compressFeedImageForCloud(file: File): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (typeof document === 'undefined') {
    return rawDataUrl;
  }

  const img = await loadHtmlImage(rawDataUrl);
  // Auto-enhance & upscale even low-quality uploads to 1280px–1600px HD
  const enhancedCanvas = buildHdEnhancedCanvas(img, 1280, 1600, false);
  const passes: Array<[number, number]> = [
    [1600, 0.88],
    [1440, 0.84],
    [1280, 0.8],
    [1280, 0.72],
    [1080, 0.66],
    [900, 0.58],
    [760, 0.52],
    [640, 0.48],
    [520, 0.42],
    [420, 0.38],
  ];

  let result = '';
  for (const [dim, quality] of passes) {
    result = encodeCanvasAtTargetDimension(enhancedCanvas, dim, quality);
    if (result.length <= 350_000) {
      return result;
    }
  }
  let dim = 360;
  let quality = 0.34;
  while (result.length > 420_000 && (dim >= 160 || quality >= 0.25)) {
    result = encodeCanvasAtTargetDimension(enhancedCanvas, dim, quality);
    dim = Math.max(140, Math.round(dim * 0.84));
    quality = Math.max(0.24, Number((quality - 0.05).toFixed(2)));
  }
  return result;
}

/**
 * Extracts a crisp HD frame thumbnail and duration from a user-selected video file so Story trays
 * and Feed posts capture an authentic still and duration without failing on mobile WebM headers.
 */
export async function extractVideoMetadataAndThumbnail(
  file: File
): Promise<{ thumbnailDataUrl: string | null; durationSec: number }> {
  if (typeof document === 'undefined' || !file.type.startsWith('video/')) {
    return { thumbnailDataUrl: null, durationSec: 15 };
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    return await new Promise<{ thumbnailDataUrl: string | null; durationSec: number }>((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;

      let settled = false;
      let capturedDuration = 0;

      const getSafeDuration = () => {
        const d = Number(video.duration || capturedDuration);
        return Number.isFinite(d) && d > 0 ? Math.max(1, Math.round(d)) : 15;
      };

      const captureCanvas = (): string | null => {
        try {
          const vw = video.videoWidth || 720;
          const vh = video.videoHeight || 1280;
          if (!vw || !vh) return null;
          const scale = Math.min(1, 960 / Math.max(vw, vh));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vw * scale));
          canvas.height = Math.max(1, Math.round(vh * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL('image/jpeg', 0.78);
        } catch {
          return null;
        }
      };

      const finish = (thumbnailDataUrl: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ thumbnailDataUrl, durationSec: getSafeDuration() });
      };

      const timer = window.setTimeout(() => finish(captureCanvas()), 3500);

      video.onloadedmetadata = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          capturedDuration = video.duration;
        }
      };

      video.onloadeddata = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          capturedDuration = video.duration;
        }
        try {
          const seekTarget =
            Number.isFinite(video.duration) && video.duration > 0.5
              ? Math.min(0.8, video.duration * 0.2)
              : 0.1;
          video.currentTime = seekTarget;
        } catch {
          finish(captureCanvas());
        }
      };

      video.onseeked = () => {
        finish(captureCanvas());
      };

      video.onerror = () => finish(null);
      video.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function extractVideoThumbnailDataUrl(file: File): Promise<string | null> {
  const { thumbnailDataUrl } = await extractVideoMetadataAndThumbnail(file);
  return thumbnailDataUrl;
}

const hdEnhancedUrlCache = new Map<string, string>();
const hdEnhanceInFlight = new Map<string, Promise<string>>();
const HD_CACHE_MAX_ENTRIES = 180;

function isSameOriginUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('/')) {
    return true;
  }
  if (typeof window === 'undefined') return false;
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Automatically converts any low-res (< minLongEdge) external/Gmail/crawled image
 * into a sharpened, contrast-balanced HD image via our same-origin /api/media/hd proxy.
 */
export async function enhanceImageUrlToHd(
  rawUrl: string,
  options?: { minLongEdge?: number; isPortrait?: boolean }
): Promise<string> {
  const cleanUrl = (rawUrl || '').trim();
  if (!cleanUrl || typeof document === 'undefined' || cleanUrl.startsWith('blob:')) {
    return cleanUrl;
  }
  if (/\.svg(?:\?|$)/i.test(cleanUrl) || /^data:image\/svg\+xml/i.test(cleanUrl)) {
    return cleanUrl;
  }

  const minLongEdge = Math.max(720, options?.minLongEdge ?? 960);
  const isPortrait = Boolean(options?.isPortrait);
  const cacheKey = `${cleanUrl}|${minLongEdge}|${isPortrait ? 'p' : 'l'}`;

  const cached = hdEnhancedUrlCache.get(cacheKey);
  if (cached) return cached;

  const existingPromise = hdEnhanceInFlight.get(cacheKey);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<string> => {
    let tempObjectUrl: string | null = null;
    try {
      const fetchTarget = isSameOriginUrl(cleanUrl)
        ? cleanUrl
        : `/api/media/hd?url=${encodeURIComponent(cleanUrl)}`;

      const res = await fetch(fetchTarget, { credentials: 'same-origin' });
      if (!res.ok) return cleanUrl;

      const blob = await res.blob();
      if (!blob.type.startsWith('image/') || blob.type.includes('svg')) {
        return cleanUrl;
      }

      tempObjectUrl = URL.createObjectURL(blob);
      const img = await loadHtmlImage(tempObjectUrl);
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      const longEdge = Math.max(srcW, srcH);

      if (!srcW || !srcH) return cleanUrl;

      if (longEdge >= 720) {
        return cleanUrl;
      }

      const maxEdge = isPortrait ? 1080 : 1280;
      const enhancedCanvas = buildHdEnhancedCanvas(img, minLongEdge, maxEdge, isPortrait);
      const dataUrl = enhancedCanvas.toDataURL('image/jpeg', 0.9);

      if (hdEnhancedUrlCache.size >= HD_CACHE_MAX_ENTRIES) {
        const oldestKey = hdEnhancedUrlCache.keys().next().value;
        if (oldestKey) hdEnhancedUrlCache.delete(oldestKey);
      }
      hdEnhancedUrlCache.set(cacheKey, dataUrl);
      return dataUrl;
    } catch {
      return cleanUrl;
    } finally {
      if (tempObjectUrl) {
        URL.revokeObjectURL(tempObjectUrl);
      }
      hdEnhanceInFlight.delete(cacheKey);
    }
  })();

  hdEnhanceInFlight.set(cacheKey, task);
  return task;
}

