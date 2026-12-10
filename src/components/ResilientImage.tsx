import React, { useEffect, useMemo, useState } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import { upgradeImageUrlToHd } from '../utils/hdImageUrl';
import { enhanceImageUrlToHd } from '../utils/imageUpload';

interface ResilientImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackLabel?: string;
}

function getInitials(label: string): string {
  const words = label
    .replace(/^chef\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'CB';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] || ''}${words[words.length - 1][0] || ''}`.toUpperCase();
}

export const ResilientImage: React.FC<ResilientImageProps> = ({
  src,
  alt,
  className = '',
  fallbackLabel,
}) => {
  const cleanSrc = typeof src === 'string' ? src.trim() : '';
  const hdUrlSrc = useMemo(() => upgradeImageUrlToHd(cleanSrc), [cleanSrc]);

  const [failed, setFailed] = useState(false);
  const [fallbackToOriginal, setFallbackToOriginal] = useState(false);
  const [enhancedSrc, setEnhancedSrc] = useState<string | null>(null);

  useEffect(() => {
    setFailed(false);
    setFallbackToOriginal(false);
    setEnhancedSrc(null);
  }, [cleanSrc, hdUrlSrc]);

  const activeBaseSrc = fallbackToOriginal ? cleanSrc : hdUrlSrc;
  const displaySrc = enhancedSrc || activeBaseSrc;

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (enhancedSrc) return;
    const nw = img.naturalWidth || 0;
    const nh = img.naturalHeight || 0;
    const maxEdge = Math.max(nw, nh);

    if (maxEdge > 0 && maxEdge < 720 && activeBaseSrc && !/\.svg(?:\?|$)/i.test(activeBaseSrc)) {
      const isPortrait = /\b(rounded-full|object-top)\b/.test(className);
      void enhanceImageUrlToHd(activeBaseSrc, {
        minLongEdge: 960,
        isPortrait,
      }).then((hdDataUrl) => {
        if (hdDataUrl && hdDataUrl !== activeBaseSrc && hdDataUrl.startsWith('data:image/')) {
          setEnhancedSrc(hdDataUrl);
        }
      });
    }
  };

  const handleError = () => {
    if (!fallbackToOriginal && hdUrlSrc !== cleanSrc && cleanSrc) {
      setFallbackToOriginal(true);
      return;
    }
    setFailed(true);
  };

  if (failed || !cleanSrc) {
    const isAvatar = /\brounded-full\b/.test(className);
    if (isAvatar) {
      return (
        <div
          role="img"
          aria-label={alt}
          className={`flex items-center justify-center bg-slate-900 text-white font-semibold select-none ${className}`}
        >
          <span className="text-[11px] leading-none tracking-tight">
            {getInitials(fallbackLabel || alt)}
          </span>
        </div>
      );
    }

    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex flex-col items-center justify-center bg-slate-100 text-slate-500 p-4 ${className}`}
      >
        <UtensilsCrossed className="w-6 h-6 text-slate-400 mb-1.5" aria-hidden="true" />
        <span className="text-xs font-medium text-center text-slate-500 max-w-[14rem] truncate">
          {fallbackLabel || alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={displaySrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onLoad={handleLoad}
      onError={handleError}
      className={className}
    />
  );
};
