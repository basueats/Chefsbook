import React, { useEffect, useMemo, useState } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import { upgradeImageUrlToHd } from '../utils/hdImageUrl';

interface ResilientImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackLabel?: string;
  eager?: boolean;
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
  eager = false,
}) => {
  const cleanSrc = typeof src === 'string' ? src.trim() : '';
  const hdUrlSrc = useMemo(() => upgradeImageUrlToHd(cleanSrc), [cleanSrc]);

  const [failed, setFailed] = useState(false);
  const [fallbackToOriginal, setFallbackToOriginal] = useState(false);

  useEffect(() => {
    setFailed(false);
    setFallbackToOriginal(false);
  }, [cleanSrc, hdUrlSrc]);

  const displaySrc = fallbackToOriginal ? cleanSrc : hdUrlSrc;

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
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={handleError}
      className={className}
    />
  );
};
