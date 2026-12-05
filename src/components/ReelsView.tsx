import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  ExternalLink,
  Heart,
  MessageCircle,
  Pause,
  Play,
  RefreshCw,
  Send,
  Share2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Chef, CommunityPost, ExternalFeedMeta } from '../types';
import { ResilientImage } from './ResilientImage';

interface ReelsViewProps {
  currentChef: Chef;
  reels: CommunityPost[];
  reelsMeta?: ExternalFeedMeta;
  isSyncing: boolean;
  onSyncReels: () => void;
  onMarkReelSeen?: (reelId: string) => void;
  onToggleLikePost: (postId: string) => void;
  onToggleSavePost: (postId: string) => void;
  onAddComment: (postId: string, author: string, text: string) => void;
}

function formatCompactCount(num: number | undefined): string {
  if (!num || !Number.isFinite(num)) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(num));
}

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return 'Syncing live reels...';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Updated recently';
  return `Updated ${new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

export const ReelsView: React.FC<ReelsViewProps> = ({
  currentChef,
  reels,
  reelsMeta,
  isSyncing,
  onSyncReels,
  onMarkReelSeen,
  onToggleLikePost,
  onToggleSavePost,
  onAddComment,
}) => {
  const [activeIndex, setActiveIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(true);
  const [pausedMap, setPausedMap] = useState<Record<string, boolean>>({});
  const [expandedCaptions, setExpandedCaptions] = useState<Record<string, boolean>>({});
  const [failedVideos, setFailedVideos] = useState<Record<string, boolean>>({});
  const [progressMap, setProgressMap] = useState<Record<string, number>>({});
  const [commentDrawerReelId, setCommentDrawerReelId] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [shareFeedbackId, setShareFeedbackId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [feedbackPulseId, setFeedbackPulseId] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const desktopContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const slideRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const cdnRecoveryTriggeredRef = useRef(false);

  const availableCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of reels) {
      const label = r.city || r.authorRole || 'Chef Reels';
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    const top = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name]) => name);
    return ['All', ...top];
  }, [reels]);

  const filteredReels = useMemo(() => {
    if (categoryFilter === 'All') return reels;
    return reels.filter((r) => (r.city || r.authorRole || 'Chef Reels') === categoryFilter);
  }, [reels, categoryFilter]);

  useEffect(() => {
    if (activeIndex >= filteredReels.length && filteredReels.length > 0) {
      setActiveIndex(0);
    }
  }, [activeIndex, filteredReels.length]);

  const activeReel = filteredReels[activeIndex] || filteredReels[0] || null;

  // Report every active reel as seen so closing/reopening never replays the old reel
  useEffect(() => {
    if (activeReel?.id && onMarkReelSeen) {
      onMarkReelSeen(activeReel.id);
    }
  }, [activeReel?.id, onMarkReelSeen]);

  // Reset mobile scroll to top when a fresh reel batch replaces index 0
  const leadingReelId = filteredReels[0]?.id;
  const prevLeadingReelIdRef = useRef<string | undefined>(leadingReelId);
  useEffect(() => {
    if (leadingReelId && prevLeadingReelIdRef.current && leadingReelId !== prevLeadingReelIdRef.current) {
      setActiveIndex(0);
      if (containerRef.current) {
        containerRef.current.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
    prevLeadingReelIdRef.current = leadingReelId;
  }, [leadingReelId]);

  // Observe visible vertical snap slide on mobile
  useEffect(() => {
    const root = containerRef.current;
    if (!root || filteredReels.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            const idxStr = (entry.target as HTMLElement).dataset.reelIndex;
            const idx = idxStr ? Number(idxStr) : NaN;
            if (Number.isInteger(idx) && idx >= 0 && idx < filteredReels.length) {
              setActiveIndex(idx);
            }
          }
        }
      },
      { root, threshold: [0.6, 0.85] }
    );

    Object.values(slideRefs.current).forEach((el) => {
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [filteredReels]);

  // Synchronize HTML5 <video> play/pause with active slide (both mobile and desktop)
  useEffect(() => {
    filteredReels.forEach((reel, idx) => {
      const mobileVid = videoRefs.current[`mobile-${reel.id}`];
      const desktopVid = videoRefs.current[`desktop-${reel.id}`];
      const shouldPlay = idx === activeIndex && !pausedMap[reel.id];

      for (const vid of [mobileVid, desktopVid]) {
        if (!vid) continue;
        // Skip hidden container video element so audio/decoder never doubles up
        const isVisible = vid.offsetParent !== null;
        vid.muted = isMuted;
        if (shouldPlay && isVisible) {
          const p = vid.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              // Autoplay with sound may be blocked; fall back cleanly to muted playback
              if (!vid.muted) {
                vid.muted = true;
                setIsMuted(true);
                vid.play().catch(() => {});
              }
            });
          }
        } else {
          if (!vid.paused) vid.pause();
          if (idx !== activeIndex && vid.currentTime > 0) {
            vid.currentTime = 0;
          }
        }
      }
    });
  }, [activeIndex, filteredReels, isMuted, pausedMap]);

  const jumpToReel = useCallback(
    (nextIndex: number) => {
      if (filteredReels.length === 0) return;
      const bounded = Math.max(0, Math.min(filteredReels.length - 1, nextIndex));
      setActiveIndex(bounded);
      const slideEl = slideRefs.current[bounded];
      if (slideEl) {
        slideEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [filteredReels.length]
  );

  // Keyboard navigation on desktop (ArrowUp / ArrowDown / Space / M)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        jumpToReel(activeIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        jumpToReel(activeIndex - 1);
      } else if (e.key === 'm' || e.key === 'M') {
        setIsMuted((prev) => !prev);
      } else if (e.key === ' ' && activeReel) {
        e.preventDefault();
        setPausedMap((prev) => ({ ...prev, [activeReel.id]: !prev[activeReel.id] }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex, activeReel, jumpToReel]);

  const handleTogglePlayPause = (reelId: string) => {
    setPausedMap((prev) => ({ ...prev, [reelId]: !prev[reelId] }));
    setFeedbackPulseId(reelId);
    window.setTimeout(() => {
      setFeedbackPulseId((cur) => (cur === reelId ? null : cur));
    }, 550);
  };

  const handleVideoError = (reelId: string) => {
    setFailedVideos((prev) => ({ ...prev, [reelId]: true }));
    if (!cdnRecoveryTriggeredRef.current && !isSyncing) {
      cdnRecoveryTriggeredRef.current = true;
      onSyncReels();
    }
  };

  const handleShareReel = async (reel: CommunityPost) => {
    const shareUrl = reel.externalUrl || window.location.href;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: reel.title,
          text: `${reel.authorName} · ${reel.title}`,
          url: shareUrl,
        });
        return;
      } catch {
        // user cancelled or unsupported; fallback to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareFeedbackId(reel.id);
      window.setTimeout(() => {
        setShareFeedbackId((cur) => (cur === reel.id ? null : cur));
      }, 2200);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const drawerReel = useMemo(
    () => reels.find((r) => r.id === commentDrawerReelId) || null,
    [reels, commentDrawerReelId]
  );

  const submitComment = (targetReel: CommunityPost) => {
    const text = commentText.trim();
    if (!text) return;
    onAddComment(targetReel.id, currentChef.name, text);
    setCommentText('');
  };

  if (reels.length === 0) {
    return (
      <section className="min-h-[calc(100dvh-64px)] bg-slate-950 text-white flex flex-col items-center justify-center px-6 py-12 text-center">
        <div className="max-w-md space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center">
            <Clapperboard className="w-7 h-7 text-[#E86F24]" />
          </div>
          <h1 className="font-editorial text-2xl font-semibold">Instagram Chef Reels</h1>
          <p className="text-sm text-slate-300 leading-relaxed">
            {isSyncing
              ? 'Fetching live chef reels directly from Instagram Popular Chef Reels...'
              : reelsMeta?.error ||
                'Load the latest vertical chef reels streamed live from Instagram.'}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onSyncReels}
              disabled={isSyncing}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#E86F24] hover:bg-[#C85814] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? 'Fetching Reels...' : 'Fetch Live Reels'}
            </button>
            <a
              href="https://www.instagram.com/popular/chef-reels/?hl=en"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-900 text-sm font-medium inline-flex items-center gap-1.5"
            >
              Instagram Source
              <ExternalLink className="w-4 h-4" />
            </a>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Instagram Chef Reels"
      className="bg-black lg:bg-slate-950 text-white min-h-[calc(100dvh-104px)] lg:min-h-[calc(100dvh-64px)]"
    >
      {/* =====================================================================
          MOBILE & TABLET INSTAGRAM REELS UI (< lg)
          Edge-to-edge full-screen vertical scroll-snap feed above the
          Instagram mobile bottom navigation bar
      ===================================================================== */}
      <div className="lg:hidden relative h-[calc(100dvh-104px)] w-full overflow-hidden bg-black">
        {/* Compact Floating Top Bar (respects 15% sticky height cap) */}
        <div className="absolute top-0 left-0 right-0 z-30 px-3 pt-2.5 pb-6 bg-gradient-to-b from-black/75 via-black/35 to-transparent pointer-events-none">
          <div className="flex items-center justify-between gap-2 pointer-events-auto">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-base tracking-tight text-white">Reels</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onSyncReels}
                disabled={isSyncing}
                aria-label="Sync latest Instagram chef reels"
                className="min-h-[44px] px-3 py-1.5 rounded-lg bg-black/50 backdrop-blur-md border border-white/15 text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Updating' : 'Auto Live'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsMuted((prev) => !prev)}
                aria-label={isMuted ? 'Unmute reel audio' : 'Mute reel audio'}
                className="min-w-[44px] min-h-[44px] rounded-lg bg-black/50 backdrop-blur-md border border-white/15 text-white flex items-center justify-center cursor-pointer"
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Horizontal Topic Switcher (underlined rectangular chips, zero pill clutter) */}
          <div className="flex items-center gap-3 overflow-x-auto no-scrollbar pt-1.5 pointer-events-auto">
            {availableCategories.map((cat) => {
              const selected = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setCategoryFilter(cat);
                    setActiveIndex(0);
                    if (containerRef.current) containerRef.current.scrollTop = 0;
                  }}
                  className={`pb-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer border-b-2 transition-colors ${
                    selected
                      ? 'text-white border-white'
                      : 'text-white/65 border-transparent hover:text-white'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        {/* Vertical Scroll-Snap Instagram Reels Feed */}
        <div
          ref={containerRef}
          className="h-full w-full overflow-y-scroll snap-y snap-mandatory no-scrollbar"
        >
          {filteredReels.map((reel, idx) => {
            const isNear = Math.abs(idx - activeIndex) <= 2;
            const isPaused = Boolean(pausedMap[reel.id]);
            const videoFailed = Boolean(failedVideos[reel.id]);
            const captionExpanded = Boolean(expandedCaptions[reel.id]);
            const progressPct = progressMap[reel.id] || 0;

            return (
              <article
                key={reel.id}
                ref={(el) => {
                  slideRefs.current[idx] = el as HTMLDivElement | null;
                }}
                data-reel-index={idx}
                className="relative h-[calc(100dvh-104px)] w-full snap-start snap-always bg-black flex items-center justify-center overflow-hidden select-none"
              >
                {/* Video or Poster Fallback Surface */}
                <button
                  type="button"
                  onClick={() => handleTogglePlayPause(reel.id)}
                  aria-label={isPaused ? 'Play reel' : 'Pause reel'}
                  className="absolute inset-0 w-full h-full flex items-center justify-center bg-black cursor-pointer focus:outline-none"
                >
                  {reel.video && !videoFailed && isNear ? (
                    <video
                      ref={(el) => {
                        videoRefs.current[`mobile-${reel.id}`] = el;
                      }}
                      src={reel.video}
                      poster={reel.image}
                      playsInline
                      loop
                      muted={isMuted}
                      preload={idx === activeIndex ? 'auto' : 'metadata'}
                      onError={() => handleVideoError(reel.id)}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (v.duration > 0) {
                          setProgressMap((prev) => ({
                            ...prev,
                            [reel.id]: Math.min(100, (v.currentTime / v.duration) * 100),
                          }));
                        }
                      }}
                      className="w-full h-full object-cover sm:object-contain bg-black"
                    />
                  ) : (
                    <div className="relative w-full h-full flex items-center justify-center bg-black">
                      <ResilientImage
                        src={reel.image || reel.authorAvatar}
                        alt={reel.title}
                        className="w-full h-full object-cover sm:object-contain"
                      />
                    </div>
                  )}

                  {/* Center Play / Pause Indicator */}
                  {(isPaused || feedbackPulseId === reel.id || videoFailed) && (
                    <span className="w-16 h-16 rounded-full bg-black/55 backdrop-blur-sm border border-white/20 flex items-center justify-center text-white pointer-events-none">
                      {isPaused || videoFailed ? (
                        <Play className="w-7 h-7 fill-white ml-0.5" />
                      ) : (
                        <Pause className="w-7 h-7 fill-white" />
                      )}
                    </span>
                  )}
                </button>

                {/* Bottom Contrast Scrim for Crisp White Typography */}
                <div className="absolute inset-x-0 bottom-0 h-60 bg-gradient-to-t from-black/90 via-black/45 to-transparent pointer-events-none z-10" />

                {/* Bottom-Left Instagram Creator Info & Caption */}
                <div className="absolute left-3.5 right-16 bottom-5 z-20 space-y-2.5 text-white">
                  <div className="flex items-center gap-2.5">
                    <ResilientImage
                      src={reel.authorAvatar}
                      alt={reel.authorName}
                      className="w-9 h-9 rounded-full object-cover border border-white/80 shrink-0"
                    />
                    <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-semibold text-white truncate">
                        {reel.authorName}
                      </span>
                      {reel.verifiedAuthor && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      )}
                      {reel.externalUrl && (
                        <a
                          href={reel.externalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="px-2 py-0.5 rounded border border-white/40 text-[11px] font-medium text-white hover:bg-white/15 shrink-0"
                        >
                          Instagram
                        </a>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedCaptions((prev) => ({
                        ...prev,
                        [reel.id]: !prev[reel.id],
                      }))
                    }
                    className="block text-left w-full cursor-pointer"
                  >
                    <p
                      className={`text-xs sm:text-sm text-white/95 leading-snug ${
                        captionExpanded ? 'max-h-36 overflow-y-auto' : 'line-clamp-2'
                      }`}
                    >
                      {reel.body || reel.title}
                    </p>
                  </button>

                  <div className="flex items-center gap-2 text-[11px] text-white/80 font-medium tabular-nums">
                    <span>{reel.city || 'Popular Chef Reels'}</span>
                    {reel.playCount ? (
                      <>
                        <span>·</span>
                        <span>{formatCompactCount(reel.playCount)} plays</span>
                      </>
                    ) : null}
                    <span>·</span>
                    <span>{formatSyncTime(reelsMeta?.lastSyncedAt)}</span>
                  </div>
                </div>

                {/* Right-Side Instagram Thumb-Zone Action Rail (>=44px touch targets) */}
                <div className="absolute right-2.5 bottom-5 z-20 flex flex-col items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onToggleLikePost(reel.id)}
                    aria-label={reel.likedByMe ? 'Unlike reel' : 'Like reel'}
                    className="min-w-[44px] min-h-[44px] flex flex-col items-center justify-center gap-1 text-white cursor-pointer active:scale-90 transition-transform"
                  >
                    <Heart
                      className={`w-7 h-7 drop-shadow ${
                        reel.likedByMe ? 'fill-rose-500 text-rose-500' : 'text-white'
                      }`}
                    />
                    <span className="text-[11px] font-semibold tabular-nums drop-shadow">
                      {formatCompactCount(reel.likes)}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCommentDrawerReelId(reel.id)}
                    aria-label="Open reel comments"
                    className="min-w-[44px] min-h-[44px] flex flex-col items-center justify-center gap-1 text-white cursor-pointer active:scale-90 transition-transform"
                  >
                    <MessageCircle className="w-7 h-7 drop-shadow" />
                    <span className="text-[11px] font-semibold tabular-nums drop-shadow">
                      {formatCompactCount(reel.comments.length)}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleShareReel(reel)}
                    aria-label="Share reel"
                    className="min-w-[44px] min-h-[44px] flex flex-col items-center justify-center gap-1 text-white cursor-pointer active:scale-90 transition-transform"
                  >
                    <Share2 className="w-6 h-6 drop-shadow" />
                    <span className="text-[11px] font-medium drop-shadow">
                      {shareFeedbackId === reel.id ? 'Copied' : 'Share'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleSavePost(reel.id)}
                    aria-label={reel.savedByMe ? 'Remove saved reel' : 'Save reel'}
                    className="min-w-[44px] min-h-[44px] flex flex-col items-center justify-center gap-1 text-white cursor-pointer active:scale-90 transition-transform"
                  >
                    <Bookmark
                      className={`w-6 h-6 drop-shadow ${
                        reel.savedByMe ? 'fill-amber-400 text-amber-400' : 'text-white'
                      }`}
                    />
                    <span className="text-[11px] font-medium drop-shadow">
                      {reel.savedByMe ? 'Saved' : 'Save'}
                    </span>
                  </button>

                  {reel.externalUrl && (
                    <a
                      href={reel.externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="Open original reel on Instagram"
                      className="min-w-[44px] min-h-[44px] flex flex-col items-center justify-center gap-1 text-white"
                    >
                      <ExternalLink className="w-5 h-5 drop-shadow" />
                      <span className="text-[10px] font-medium drop-shadow">Original</span>
                    </a>
                  )}
                </div>

                {/* Progress Bar along bottom edge */}
                <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-white/20 z-30">
                  <div
                    className="h-full bg-white transition-[width] duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </article>
            );
          })}
        </div>

        {/* Mobile Instagram-style Bottom Sheet Comment Drawer */}
        {drawerReel && (
          <div className="fixed inset-0 z-50 flex flex-col justify-end lg:hidden">
            <div
              className="absolute inset-0 bg-black/60 backdrop-blur-xs"
              onClick={() => setCommentDrawerReelId(null)}
            />
            <div className="relative bg-slate-900 border-t border-slate-800 rounded-t-3xl max-h-[72dvh] flex flex-col text-white shadow-2xl">
              <div className="w-10 h-1.5 bg-slate-600 rounded-full mx-auto my-3 shrink-0" />
              <div className="px-4 pb-3 border-b border-slate-800 flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  Comments ({drawerReel.comments.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setCommentDrawerReelId(null)}
                  aria-label="Close comments"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
                {drawerReel.comments.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6">
                    No chef notes yet. Share your thoughts on this reel below.
                  </p>
                ) : (
                  drawerReel.comments.map((c) => (
                    <div key={c.id} className="text-xs space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-white">{c.author}</span>
                        <span className="text-[11px] text-slate-400">{c.time}</span>
                      </div>
                      <p className="text-slate-200 leading-relaxed">{c.text}</p>
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitComment(drawerReel);
                }}
                className="p-3 border-t border-slate-800 bg-slate-900 flex items-center gap-2"
              >
                <input
                  type="text"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="Add a chef comment..."
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-[#E86F24]"
                />
                <button
                  type="submit"
                  aria-label="Send comment"
                  className="min-w-[44px] min-h-[44px] px-4 rounded-xl bg-[#E86F24] hover:bg-[#C85814] text-white flex items-center justify-center cursor-pointer shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          DESKTOP INSTAGRAM REELS THEATER LAYOUT (>= lg)
          Multi-column balanced layout: 9:16 active Reel stage + floating rail
          + companion details/comments & live Up Next queue
      ===================================================================== */}
      <div
        ref={desktopContainerRef}
        className="hidden lg:block max-w-7xl mx-auto px-6 py-6"
      >
        {/* Top Source & Filter Bar */}
        <div className="flex items-center justify-between gap-4 pb-5 border-b border-slate-800">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2.5">
              <Clapperboard className="w-5 h-5 text-[#E86F24]" />
              <h1 className="font-editorial text-2xl font-semibold text-white">
                Instagram Chef Reels
              </h1>
              <span className="text-xs text-slate-400">
                Live · {formatSyncTime(reelsMeta?.lastSyncedAt)}
              </span>
            </div>
            <p className="text-xs text-slate-400 truncate">
              Auto-synced from{' '}
              <a
                href="https://www.instagram.com/popular/chef-reels/?hl=en"
                target="_blank"
                rel="noopener noreferrer"
                className="text-slate-200 underline hover:text-[#E86F24]"
              >
                instagram.com/popular/chef-reels
              </a>{' '}
              and trending chef reel streams.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onSyncReels}
              disabled={isSyncing}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-white inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              {isSyncing ? 'Syncing Reels...' : 'Refresh Reels'}
            </button>
            <a
              href="https://www.instagram.com/popular/chef-reels/?hl=en"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#E86F24] hover:bg-[#C85814] text-xs font-semibold text-white inline-flex items-center gap-1.5"
            >
              Open on Instagram
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {/* Category Tabs */}
        <div className="flex items-center gap-4 py-3 overflow-x-auto border-b border-slate-800/80 mb-6">
          {availableCategories.map((cat) => {
            const selected = categoryFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setCategoryFilter(cat);
                  setActiveIndex(0);
                }}
                className={`pb-1.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                  selected
                    ? 'text-white border-[#E86F24]'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>

        {activeReel && (
          <div className="grid grid-cols-12 gap-8 items-start">
            {/* Left/Center: 9:16 Instagram Reel Player + Vertical Action Rail + Up/Down Steppers */}
            <div className="col-span-7 flex items-center justify-center gap-5">
              <div className="relative w-full max-w-[400px] aspect-[9/16] max-h-[calc(100dvh-210px)] rounded-2xl overflow-hidden bg-black border border-slate-800 shadow-2xl">
                <button
                  type="button"
                  onClick={() => handleTogglePlayPause(activeReel.id)}
                  aria-label={pausedMap[activeReel.id] ? 'Play reel' : 'Pause reel'}
                  className="w-full h-full flex items-center justify-center bg-black cursor-pointer focus:outline-none"
                >
                  {activeReel.video && !failedVideos[activeReel.id] ? (
                    <video
                      key={`desktop-vid-${activeReel.id}`}
                      ref={(el) => {
                        videoRefs.current[`desktop-${activeReel.id}`] = el;
                      }}
                      src={activeReel.video}
                      poster={activeReel.image}
                      playsInline
                      loop
                      muted={isMuted}
                      autoPlay
                      onError={() => handleVideoError(activeReel.id)}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (v.duration > 0) {
                          setProgressMap((prev) => ({
                            ...prev,
                            [activeReel.id]: Math.min(100, (v.currentTime / v.duration) * 100),
                          }));
                        }
                      }}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <ResilientImage
                      src={activeReel.image || activeReel.authorAvatar}
                      alt={activeReel.title}
                      className="w-full h-full object-cover"
                    />
                  )}

                  {(pausedMap[activeReel.id] || feedbackPulseId === activeReel.id) && (
                    <span className="absolute w-16 h-16 rounded-full bg-black/60 backdrop-blur-sm border border-white/20 flex items-center justify-center text-white pointer-events-none">
                      {pausedMap[activeReel.id] ? (
                        <Play className="w-7 h-7 fill-white ml-0.5" />
                      ) : (
                        <Pause className="w-7 h-7 fill-white" />
                      )}
                    </span>
                  )}
                </button>

                {/* Top Mute Toggle on Video */}
                <button
                  type="button"
                  onClick={() => setIsMuted((prev) => !prev)}
                  aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
                  className="absolute top-3.5 right-3.5 w-10 h-10 rounded-lg bg-black/60 backdrop-blur-sm border border-white/15 text-white flex items-center justify-center hover:bg-black/80 cursor-pointer z-20"
                >
                  {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>

                {/* Bottom Scrim Overlay */}
                <div className="absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-black/90 via-black/45 to-transparent pointer-events-none z-10">
                  <div className="flex items-center gap-2.5 mb-2">
                    <ResilientImage
                      src={activeReel.authorAvatar}
                      alt={activeReel.authorName}
                      className="w-8 h-8 rounded-full object-cover border border-white/80"
                    />
                    <span className="text-sm font-semibold text-white">
                      {activeReel.authorName}
                    </span>
                    {activeReel.verifiedAuthor && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-sky-400" />
                    )}
                  </div>
                  <p className="text-xs text-white/90 line-clamp-2 leading-relaxed">
                    {activeReel.body || activeReel.title}
                  </p>
                </div>

                {/* Progress Bar */}
                <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-white/20 z-20">
                  <div
                    className="h-full bg-[#E86F24] transition-[width] duration-150"
                    style={{ width: `${progressMap[activeReel.id] || 0}%` }}
                  />
                </div>
              </div>

              {/* Desktop Action & Up/Down Stepper Column */}
              <div className="flex flex-col items-center gap-4">
                <button
                  type="button"
                  onClick={() => jumpToReel(activeIndex - 1)}
                  disabled={activeIndex === 0}
                  aria-label="Previous reel"
                  className="w-11 h-11 rounded-full bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-35 flex items-center justify-center cursor-pointer"
                >
                  <ChevronUp className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => onToggleLikePost(activeReel.id)}
                  aria-label="Like reel"
                  className="flex flex-col items-center gap-1 text-slate-200 hover:text-white cursor-pointer"
                >
                  <span className="w-11 h-11 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center">
                    <Heart
                      className={`w-5 h-5 ${
                        activeReel.likedByMe ? 'fill-rose-500 text-rose-500' : 'text-white'
                      }`}
                    />
                  </span>
                  <span className="text-xs font-mono tabular-nums">
                    {formatCompactCount(activeReel.likes)}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleShareReel(activeReel)}
                  aria-label="Share reel"
                  className="flex flex-col items-center gap-1 text-slate-200 hover:text-white cursor-pointer"
                >
                  <span className="w-11 h-11 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center">
                    <Share2 className="w-5 h-5" />
                  </span>
                  <span className="text-xs">
                    {shareFeedbackId === activeReel.id ? 'Copied' : 'Share'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => onToggleSavePost(activeReel.id)}
                  aria-label="Save reel"
                  className="flex flex-col items-center gap-1 text-slate-200 hover:text-white cursor-pointer"
                >
                  <span className="w-11 h-11 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center">
                    <Bookmark
                      className={`w-5 h-5 ${
                        activeReel.savedByMe ? 'fill-amber-400 text-amber-400' : 'text-white'
                      }`}
                    />
                  </span>
                  <span className="text-xs">{activeReel.savedByMe ? 'Saved' : 'Save'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => jumpToReel(activeIndex + 1)}
                  disabled={activeIndex >= filteredReels.length - 1}
                  aria-label="Next reel"
                  className="w-11 h-11 rounded-full bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-35 flex items-center justify-center cursor-pointer"
                >
                  <ChevronDown className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Right Column: Active Reel Metadata, Comments, and Up-Next Live Queue */}
            <div className="col-span-5 space-y-5">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <ResilientImage
                      src={activeReel.authorAvatar}
                      alt={activeReel.authorName}
                      className="w-11 h-11 rounded-full object-cover border border-slate-700 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-semibold text-white truncate">
                          {activeReel.authorName}
                        </p>
                        {activeReel.verifiedAuthor && (
                          <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
                        )}
                      </div>
                      <p className="text-xs text-slate-400 tabular-nums">
                        {activeReel.city || 'Chef Reels'}
                        {activeReel.playCount
                          ? ` · ${formatCompactCount(activeReel.playCount)} plays`
                          : ''}
                      </p>
                    </div>
                  </div>
                  {activeReel.externalUrl && (
                    <a
                      href={activeReel.externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-semibold text-[#E86F24] hover:text-orange-300 inline-flex items-center gap-1 shrink-0"
                    >
                      View Reel
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                <p className="text-xs text-slate-200 leading-relaxed whitespace-pre-line">
                  {activeReel.body || activeReel.title}
                </p>

                <div className="border-t border-slate-800 pt-3 space-y-2.5">
                  <p className="text-xs font-semibold text-slate-300">
                    Chef Comments ({activeReel.comments.length})
                  </p>
                  <div className="max-h-36 overflow-y-auto space-y-2 pr-1">
                    {activeReel.comments.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Be the first chef to leave a comment on this reel.
                      </p>
                    ) : (
                      activeReel.comments.map((c) => (
                        <div key={c.id} className="text-xs bg-slate-800/70 rounded-lg px-3 py-2">
                          <span className="font-semibold text-white">{c.author}</span>{' '}
                          <span className="text-slate-300">{c.text}</span>
                        </div>
                      ))
                    )}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitComment(activeReel);
                    }}
                    className="flex items-center gap-2 pt-1"
                  >
                    <input
                      type="text"
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      placeholder="Add a comment..."
                      className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-[#E86F24]"
                    />
                    <button
                      type="submit"
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#E86F24] hover:bg-[#C85814] text-xs font-semibold text-white cursor-pointer"
                    >
                      Post
                    </button>
                  </form>
                </div>
              </div>

              {/* Up Next Live Reels Queue */}
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                    Live Reel Queue
                  </h2>
                  <span className="text-[11px] text-emerald-400 font-medium">
                    Auto-updating live
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2.5 max-h-[320px] overflow-y-auto pr-1">
                  {filteredReels.map((item, idx) => {
                    const isCurrent = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => jumpToReel(idx)}
                        className={`group relative aspect-[9/14] rounded-xl overflow-hidden bg-black text-left cursor-pointer border-2 transition-all ${
                          isCurrent
                            ? 'border-[#E86F24] ring-2 ring-[#E86F24]/40'
                            : 'border-transparent hover:border-slate-600'
                        }`}
                      >
                        <ResilientImage
                          src={item.image || item.authorAvatar}
                          alt={item.title}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                        <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/90 via-black/40 to-transparent">
                          <p className="text-[11px] font-semibold text-white truncate">
                            {item.authorName}
                          </p>
                          {item.playCount && (
                            <p className="text-[10px] text-white/75 font-mono tabular-nums">
                              {formatCompactCount(item.playCount)} plays
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
