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
    img.onerror = () => reject(new Error('Could not decode selected image. Please use JPG, PNG, or WebP.'));
    img.src = src;
  });
}

function renderResizedJpeg(
  img: HTMLImageElement,
  maxDimension: number,
  quality: number
): string {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) {
    throw new Error('Selected image has invalid dimensions.');
  }
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas image processing unavailable.');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return canvas.toDataURL('image/jpeg', quality);
}

export async function compressChefImageFile(
  file: File,
  maxDimension = 640,
  quality = 0.84
): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (typeof document === 'undefined') {
    return rawDataUrl;
  }

  try {
    const img = await loadHtmlImage(rawDataUrl);
    return renderResizedJpeg(img, maxDimension, quality);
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
  const passes: Array<[number, number]> = [
    [520, 0.84],
    [440, 0.76],
    [360, 0.68],
    [300, 0.6],
    [240, 0.52],
    [200, 0.45],
  ];

  let result = '';
  for (const [dim, quality] of passes) {
    result = renderResizedJpeg(img, dim, quality);
    if (result.length <= 180_000) {
      return result;
    }
  }
  return result;
}

export async function compressFeedImageForCloud(file: File): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (typeof document === 'undefined') {
    return rawDataUrl;
  }

  const img = await loadHtmlImage(rawDataUrl);
  const passes: Array<[number, number]> = [
    [1080, 0.84],
    [900, 0.76],
    [760, 0.68],
    [640, 0.6],
    [520, 0.52],
  ];

  let result = '';
  for (const [dim, quality] of passes) {
    result = renderResizedJpeg(img, dim, quality);
    if (result.length <= 360_000) {
      return result;
    }
  }
  return result;
}
