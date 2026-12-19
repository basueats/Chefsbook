import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  ExternalLink,
  Heart,
  Loader2,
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
  refreshSignal?: number;
  onSyncReels: () => void;
  onNeedMoreReels?: () => void;
  onCloseReels?: () => void;
  onUserReelAction?: () => void;
  onMarkReelSeen?: (reelId: string) => void;
  onReelCompleted?: (reelId: string, isLastInBatch: boolean) => void;
  onToggleLikePost: (postId: string) => void;
  onToggleSavePost: (postId: string) => void;
  onAddComment: (postId: string, author: string, text: string) => void;
}

function formatCompactCount(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

export const ReelsView: React.FC<ReelsViewProps> = ({
  currentChef,
  reels,
  reelsMeta,
  isSyncing,
  refreshSignal = 0,
  onSyncReels,
  onNeedMoreReels,
  onCloseReels,
  onUserReelAction,
  onMarkReelSeen,
  onReelCompleted,
  onToggleLikePost,
  onToggleSavePost,
  onAddComment,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const progressBarRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [activeIndex, setActiveIndex] = useState(0);
  // Sound is ALWAYS ON by default unless the chef explicitly taps mute
  const [isMuted, setIsMuted] = useState(false);
  const [needsSoundGesture, setNeedsSoundGesture] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [bufferingId, setBufferingId] = useState<string | null>(null);
  const [activeVideoReadyId, setActiveVideoReadyId] = useState<string | null>(null);
  const [videoErrorIds, setVideoErrorIds] = useState<Record<string, boolean>>({});
  const [heartBurstId, setHeartBurstId] = useState<string | null>(null);
  const [commentReelId, setCommentReelId] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const reelsRef = useRef(reels);
  reelsRef.current = reels;
  const activeReelIdRef = useRef<string>(reels[0]?.id ?? '');
  const requestedMoreAtLenRef = useRef<number>(-1);

  const activeReel = reels[activeIndex];
  const activeReelId = activeReel?.id ?? '';
  activeReelIdRef.current = activeReelId;

  // Stable signature of reel IDs so observer only re-binds when list actually changes
  const reelIdsKey = useMemo(() => reels.map((r) => r.id).join('|'), [reels]);

  // ONLY reset to reel 0 when user explicitly requests Fresh Reels (never mid-watch!)
  useEffect(() => {
    if (refreshSignal <= 0) return;
    setActiveIndex(0);
    setIsPaused(false);
    setBufferingId(null);
    setActiveVideoReadyId(null);
    if (containerRef.current) {
      containerRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [refreshSignal]);

  // Clamp activeIndex cleanly only if the current reel disappears or list shrinks
  useEffect(() => {
    if (reels.length === 0) return;
    if (activeIndex >= reels.length) {
      setActiveIndex(Math.max(0, reels.length - 1));
    }
  }, [reels.length, activeIndex]);

  // Pre-fetch next unseen reels quietly when approaching the tail of the current queue
  useEffect(() => {
    if (reels.length === 0 || !onNeedMoreReels) return;
    if (activeIndex >= reels.length - 3 && requestedMoreAtLenRef.current !== reels.length) {
      requestedMoreAtLenRef.current = reels.length;
      onNeedMoreReels();
    }
  }, [activeIndex, reels.length, onNeedMoreReels]);

  // Detect active reel cleanly via IntersectionObserver (re-binds only when reel IDs change)
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const slides = Array.from(root.querySelectorAll<HTMLElement>('[data-reel-index]'));
    if (slides.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        let bestIdx: number | null = null;
        let bestRatio = 0;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= bestRatio) {
            const idx = Number((entry.target as HTMLElement).dataset.reelIndex);
            if (!Number.isNaN(idx)) {
              bestRatio = entry.intersectionRatio;
              bestIdx = idx;
            }
          }
        }
        if (bestIdx !== null && bestRatio >= 0.6 && bestIdx !== activeIndexRef.current) {
          setActiveIndex(bestIdx);
          setIsPaused(false);
          setBufferingId(null);
        }
      },
      { root, threshold: [0.6, 0.85] }
    );

    slides.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, [reelIdsKey]);

  // Mark reel seen once it plays
  useEffect(() => {
    if (activeReelId) {
      onMarkReelSeen?.(activeReelId);
    }
  }, [activeReelId, onMarkReelSeen]);

  // Recover gracefully if an external reel stream stalls longer than 7s
  useEffect(() => {
    if (!bufferingId || bufferingId !== activeReelId || isPaused) return;
    const stallTimer = window.setTimeout(() => {
      setBufferingId((curr) => (curr === activeReelId ? null : curr));
      const vid = videoRefs.current[activeReelId];
      if (vid && vid.readyState < 2) {
        setVideoErrorIds((prev) => ({ ...prev, [activeReelId]: true }));
      }
    }, 4_500);
    return () => window.clearTimeout(stallTimer);
  }, [bufferingId, activeReelId, isPaused]);

  // Play ONLY the active reel with sound ON; pause & keep next reel cleanly paused at 0s
  // Depends ONLY on activeIndex, activeReelId, isPaused, isMuted (likes/comments/appends NEVER re-run video play!)
  useEffect(() => {
    let cancelled = false;
    const currentList = reelsRef.current;

    for (let i = 0; i < currentList.length; i++) {
      const r = currentList[i];
      const vid = videoRefs.current[r.id];
      if (!vid) continue;

      if (i === activeIndex) {
        vid.muted = isMutedRef.current;
        vid.volume = 1;
        if (isPaused) {
          vid.pause();
        } else {
          if (vid.readyState >= 2) {
            setActiveVideoReadyId(r.id);
            setBufferingId((curr) => (curr === r.id ? null : curr));
          } else {
            setBufferingId(r.id);
          }
          const playPromise = vid.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise
              .then(() => {
                if (!cancelled && !isMutedRef.current) {
                  setNeedsSoundGesture(false);
                }
              })
              .catch(() => {
                if (cancelled) return;
                if (!isMutedRef.current) {
                  vid.muted = true;
                  setNeedsSoundGesture(true);
                  vid.play().catch(() => {});
                }
              });
          }
        }
      } else {
        if (!vid.paused) vid.pause();
        if (vid.currentTime > 0.25) {
          try {
            vid.currentTime = 0;
          } catch {
            // ignore seek while unloaded
          }
        }
        const bar = progressBarRefs.current[r.id];
        if (bar) bar.style.transform = 'scaleX(0)';
      }
    }

    return () => {
      cancelled = true;
    };
  }, [activeIndex, activeReelId, isPaused, isMuted]);

  // Unlock permanent audio on the very first user tap/click/key anywhere when browser deferred sound
  useEffect(() => {
    if (!needsSoundGesture || isMuted) return;

    const unlockAudio = () => {
      const vid = activeReelIdRef.current ? videoRefs.current[activeReelIdRef.current] : null;
      if (vid) {
        vid.muted = false;
        vid.volume = 1;
        vid.play().catch(() => {});
      }
      setNeedsSoundGesture(false);
    };

    window.addEventListener('pointerdown', unlockAudio, { once: true, passive: true });
    window.addEventListener('keydown', unlockAudio, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, [needsSoundGesture, isMuted]);

  const pauseAndMuteAllReels = useCallback(() => {
    Object.values(videoRefs.current).forEach((vid) => {
      if (!vid) return;
      try {
        vid.muted = true;
        vid.pause();
      } catch {
        // ignore video cleanup errors
      }
    });
  }, []);

  // Immediately stop & mute all Reels audio on unmount, tab hide, or screen lock
  useEffect(() => {
    const onHideOrBlur = () => {
      if (document.visibilityState === 'hidden') {
        pauseAndMuteAllReels();
      }
    };
    const onPageHide = () => pauseAndMuteAllReels();
    document.addEventListener('visibilitychange', onHideOrBlur);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHideOrBlur);
      window.removeEventListener('pagehide', onPageHide);
      pauseAndMuteAllReels();
    };
  }, [pauseAndMuteAllReels]);

  const scrollToIndex = useCallback(
    (nextIdx: number) => {
      const root = containerRef.current;
      const len = reelsRef.current.length;
      if (!root || len === 0) return;
      const clamped = Math.max(0, Math.min(len - 1, nextIdx));
      const target = root.querySelector<HTMLElement>(`[data-reel-index="${clamped}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setActiveIndex(clamped);
      setIsPaused(false);
      setBufferingId(null);
      onUserReelAction?.();
    },
    [onUserReelAction]
  );

  // Keyboard navigation (Up/Down/Space/M)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (commentReelId) return;
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        scrollToIndex(activeIndexRef.current + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        scrollToIndex(activeIndexRef.current - 1);
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPaused((p) => !p);
      } else if (e.key.toLowerCase() === 'm') {
        setIsMuted((m) => !m);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commentReelId, scrollToIndex]);

  const handleVideoEnded = useCallback(
    (reel: CommunityPost, idx: number) => {
      if (idx !== activeIndexRef.current) return;
      const bar = progressBarRefs.current[reel.id];
      if (bar) bar.style.transform = 'scaleX(1)';

      onMarkReelSeen?.(reel.id);
      const isLastInBatch = idx >= reelsRef.current.length - 1;
      onReelCompleted?.(reel.id, isLastInBatch);

      if (!isLastInBatch) {
        scrollToIndex(idx + 1);
      }
    },
    [onMarkReelSeen, onReelCompleted, scrollToIndex]
  );

  const handleTogglePlayOrUnmute = (reelId: string) => {
    const vid = videoRefs.current[reelId];
    onUserReelAction?.();
    if ((needsSoundGesture || (vid && vid.muted)) && !isMuted && vid) {
      vid.muted = false;
      vid.volume = 1;
      setNeedsSoundGesture(false);
      vid.play().catch(() => {});
      return;
    }
    setIsPaused((prev) => !prev);
  };

  const handleDoubleTapLike = (reel: CommunityPost) => {
    onUserReelAction?.();
    if (!reel.likedByMe) {
      onToggleLikePost(reel.id);
    }
    setHeartBurstId(reel.id);
    window.setTimeout(() => setHeartBurstId(null), 700);
  };

  const handleShare = (reel: CommunityPost) => {
    const url = reel.externalUrl || window.location.href;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    setCopiedId(reel.id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const activeCommentReel = reels.find((r) => r.id === commentReelId) || null;

  const handleSubmitComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCommentReel || !commentDraft.trim()) return;
    onAddComment(activeCommentReel.id, currentChef.name, commentDraft.trim());
    setCommentDraft('');
  };

  if (reels.length === 0) {
    return (
      <main className="min-h-[calc(100dvh-7rem)] lg:min-h-[calc(100vh-4rem)] bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center space-y-4">
        <Clapperboard className="w-10 h-10 text-[#E86F24]" />
        <div className="space-y-1 max-w-sm">
          <h1 className="font-editorial text-2xl font-semibold">Chef Reels</h1>
          <p className="text-xs text-slate-400">
            Fetching fresh short-form cooking videos from top culinary creators.
          </p>
        </div>
        <button
          type="button"
          onClick={onSyncReels}
          disabled={isSyncing}
          className="px-4 py-2.5 text-xs font-semibold bg-[#E86F24] hover:bg-[#C85814] text-white rounded-lg inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
          {isSyncing ? 'Loading Reels...' : 'Load Chef Reels'}
        </button>
      </main>
    );
  }

  return (
    <main className="relative bg-slate-950 text-white h-[calc(100dvh-6.75rem)] lg:h-[calc(100vh-4rem)] overflow-hidden flex items-center justify-center">
      {/* Minimal Floating Top Bar */}
      <div className="absolute top-3 left-3 right-3 sm:left-6 sm:right-6 z-20 flex items-center justify-between pointer-events-none">
        <div className="pointer-events-auto flex items-center gap-2 bg-black/55 backdrop-blur-md border border-white/10 px-3 py-1.5 rounded-lg">
          <Clapperboard className="w-4 h-4 text-[#E86F24]" />
          <span className="text-xs font-semibold tracking-tight text-white">Chef Reels</span>
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const nextMuted = !isMuted;
              setIsMuted(nextMuted);
              if (!nextMuted) setNeedsSoundGesture(false);
              const vid = activeReelId ? videoRefs.current[activeReelId] : null;
              if (vid) {
                vid.muted = nextMuted;
                if (!nextMuted) {
                  vid.volume = 1;
                  vid.play().catch(() => {});
                }
              }
            }}
            aria-label={isMuted || needsSoundGesture ? 'Turn sound on' : 'Mute sound'}
            className="h-9 px-3 rounded-lg bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/10 text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            {isMuted || needsSoundGesture ? (
              <>
                <VolumeX className="w-4 h-4 text-amber-300" />
                <span className="hidden sm:inline">Sound Off</span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4 text-emerald-400" />
                <span className="hidden sm:inline">Sound On</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onUserReelAction?.();
              onSyncReels();
            }}
            disabled={isSyncing}
            className="h-9 px-3 rounded-lg bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/10 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Refreshing' : 'Fresh Reels'}</span>
          </button>

          {onCloseReels && (
            <button
              type="button"
              onClick={() => {
                pauseAndMuteAllReels();
                onCloseReels();
              }}
              aria-label="Close Reels"
              className="w-9 h-9 rounded-lg bg-black/65 hover:bg-black/85 backdrop-blur-md border border-white/15 text-white inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Desktop Prev / Next Floating Controls */}
      <div className="hidden lg:flex flex-col gap-2 absolute right-6 top-1/2 -translate-y-1/2 z-20">
        <button
          type="button"
          onClick={() => scrollToIndex(activeIndex - 1)}
          disabled={activeIndex <= 0}
          aria-label="Previous reel"
          className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 border border-white/15 flex items-center justify-center text-white cursor-pointer"
        >
          <ChevronUp className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={() => scrollToIndex(activeIndex + 1)}
          disabled={activeIndex >= reels.length - 1}
          aria-label="Next reel"
          className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 border border-white/15 flex items-center justify-center text-white cursor-pointer"
        >
          <ChevronDown className="w-5 h-5" />
        </button>
      </div>

      {/* Vertical Full-Screen Snap-Scroll Reels Column (Windowed Rendering for Zero Lag) */}
      <div
        ref={containerRef}
        className="w-full h-full overflow-y-scroll snap-y snap-mandatory scroll-smooth no-scrollbar"
      >
        {reels.map((reel, idx) => {
          const distance = Math.abs(idx - activeIndex);
          const isInWindow = distance <= 2;

          if (!isInWindow) {
            return (
              <section
                key={reel.id}
                data-reel-index={idx}
                className="w-full h-full snap-start snap-always flex items-center justify-center px-0 sm:px-4 sm:py-3"
              >
                <div className="relative w-full h-full sm:max-w-[430px] sm:max-h-[820px] sm:rounded-2xl bg-slate-950" />
              </section>
            );
          }

          const isActive = idx === activeIndex;
          const isNext = idx === activeIndex + 1;
          const shouldMountVideo = (isActive || isNext) && !videoErrorIds[reel.id];
          const isBuffering = isActive && bufferingId === reel.id && !isPaused && !videoErrorIds[reel.id];
          const hasVideoError = Boolean(videoErrorIds[reel.id]);

          return (
            <section
              key={reel.id}
              data-reel-index={idx}
              className="w-full h-full snap-start snap-always flex items-center justify-center px-0 sm:px-4 sm:py-3"
            >
              <div className="relative w-full h-full sm:max-w-[430px] sm:max-h-[820px] sm:rounded-2xl overflow-hidden bg-black sm:border sm:border-white/10 shadow-2xl select-none">
                {/* Instant poster background so active/next reels show immediately without black flash */}
                {(reel.image || reel.authorAvatar) && (
                  <ResilientImage
                    src={reel.image || reel.authorAvatar}
                    alt={reel.title}
                    eager={isActive || isNext}
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                )}
                {/* Video Layer — single active decoder + gentle metadata preload only after active reel is ready */}
                {reel.video && shouldMountVideo && (
                  <video
                    ref={(el) => {
                      videoRefs.current[reel.id] = el;
                    }}
                    src={reel.video}
                    poster={reel.image}
                    playsInline
                    preload={
                      isActive
                        ? 'auto'
                        : activeVideoReadyId === activeReelId
                        ? 'metadata'
                        : 'none'
                    }
                    muted={isMuted || !isActive}
                    onLoadStart={() => {
                      if (idx === activeIndexRef.current) setBufferingId(reel.id);
                    }}
                    onWaiting={() => {
                      if (idx === activeIndexRef.current) setBufferingId(reel.id);
                    }}
                    onCanPlay={() => {
                      setBufferingId((curr) => (curr === reel.id ? null : curr));
                      if (idx === activeIndexRef.current) {
                        setActiveVideoReadyId(reel.id);
                      }
                    }}
                    onPlaying={() => {
                      setBufferingId((curr) => (curr === reel.id ? null : curr));
                      if (idx === activeIndexRef.current) {
                        setActiveVideoReadyId(reel.id);
                      }
                    }}
                    onError={() => {
                      setBufferingId((curr) => (curr === reel.id ? null : curr));
                      setVideoErrorIds((prev) => ({ ...prev, [reel.id]: true }));
                    }}
                    onTimeUpdate={(e) => {
                      if (idx !== activeIndexRef.current) return;
                      const v = e.currentTarget;
                      if (v.duration && Number.isFinite(v.duration) && v.duration > 0) {
                        const bar = progressBarRefs.current[reel.id];
                        if (bar) {
                          bar.style.transform = `scaleX(${Math.min(1, v.currentTime / v.duration)})`;
                        }
                      }
                    }}
                    onEnded={() => handleVideoEnded(reel, idx)}
                    onClick={() => handleTogglePlayOrUnmute(reel.id)}
                    onDoubleClick={() => handleDoubleTapLike(reel)}
                    className="relative w-full h-full object-cover cursor-pointer"
                  />
                )}

                {/* Subtle Gradient Scrim for Legible Text */}
                <div
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-60 bg-gradient-to-t from-black/90 via-black/45 to-transparent"
                  aria-hidden="true"
                />

                {/* Smooth Buffering Spinner (only when actively buffering) */}
                {isBuffering && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="w-12 h-12 rounded-full bg-black/55 backdrop-blur-sm flex items-center justify-center">
                      <Loader2 className="w-6 h-6 text-white animate-spin" />
                    </div>
                  </div>
                )}

                {/* Clean Recovery Overlay when External Video CDN Fails */}
                {isActive && hasVideoError && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
                    <div className="pointer-events-auto flex items-center gap-2 px-4 py-2.5 rounded-full bg-black/75 border border-white/20 text-xs font-semibold text-white shadow-xl">
                      {reel.externalUrl && (
                        <a
                          href={reel.externalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-orange-300 hover:text-orange-200"
                        >
                          <span>Watch Source</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      {idx < reels.length - 1 && (
                        <button
                          type="button"
                          onClick={() => scrollToIndex(idx + 1)}
                          className="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
                        >
                          Next Reel
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Browser Autoplay Sound Unlock Prompt (disappears permanently after 1 tap) */}
                {isActive && needsSoundGesture && !isMuted && !hasVideoError && (
                  <button
                    type="button"
                    onClick={() => handleTogglePlayOrUnmute(reel.id)}
                    className="absolute top-16 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-full bg-black/75 hover:bg-black/90 border border-white/20 text-xs font-semibold text-white inline-flex items-center gap-2 shadow-xl cursor-pointer"
                  >
                    <Volume2 className="w-4 h-4 text-[#E86F24]" />
                    <span>Tap for sound</span>
                  </button>
                )}

                {/* Play/Pause Center Cue */}
                {isActive && isPaused && !hasVideoError && (
                  <button
                    type="button"
                    onClick={() => setIsPaused(false)}
                    aria-label="Resume reel"
                    className="absolute inset-0 flex items-center justify-center bg-black/20 cursor-pointer"
                  >
                    <span className="w-16 h-16 rounded-full bg-black/65 border border-white/25 flex items-center justify-center">
                      <Play className="w-7 h-7 text-white fill-white ml-0.5" />
                    </span>
                  </button>
                )}

                {/* Double-tap Heart Burst */}
                {heartBurstId === reel.id && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <Heart className="w-24 h-24 text-rose-500 fill-rose-500 animate-ping opacity-90" />
                  </div>
                )}

                {/* Right Vertical Action Rail */}
                <div className="absolute right-3 bottom-20 z-10 flex flex-col items-center gap-4">
                  <button
                    type="button"
                    onClick={() => onToggleLikePost(reel.id)}
                    className="flex flex-col items-center gap-1 cursor-pointer group"
                    aria-label="Like reel"
                  >
                    <span className="w-11 h-11 rounded-full bg-black/50 backdrop-blur-sm flex items-center justify-center group-hover:bg-black/70">
                      <Heart
                        className={`w-6 h-6 transition-transform group-active:scale-125 ${
                          reel.likedByMe ? 'fill-rose-500 text-rose-500' : 'text-white'
                        }`}
                      />
                    </span>
                    <span className="text-[11px] font-semibold text-white drop-shadow tabular-nums">
                      {formatCompactCount(reel.likes)}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCommentReelId(reel.id)}
                    className="flex flex-col items-center gap-1 cursor-pointer group"
                    aria-label="Open comments"
                  >
                    <span className="w-11 h-11 rounded-full bg-black/50 backdrop-blur-sm flex items-center justify-center group-hover:bg-black/70">
                      <MessageCircle className="w-6 h-6 text-white" />
                    </span>
                    <span className="text-[11px] font-semibold text-white drop-shadow tabular-nums">
                      {formatCompactCount(reel.comments.length)}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleSavePost(reel.id)}
                    className="flex flex-col items-center gap-1 cursor-pointer group"
                    aria-label="Save reel"
                  >
                    <span className="w-11 h-11 rounded-full bg-black/50 backdrop-blur-sm flex items-center justify-center group-hover:bg-black/70">
                      <Bookmark
                        className={`w-5 h-5 ${
                          reel.savedByMe ? 'fill-amber-400 text-amber-400' : 'text-white'
                        }`}
                      />
                    </span>
                    <span className="text-[11px] font-semibold text-white drop-shadow">
                      {reel.savedByMe ? 'Saved' : 'Save'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleShare(reel)}
                    className="flex flex-col items-center gap-1 cursor-pointer group"
                    aria-label="Share reel"
                  >
                    <span className="w-11 h-11 rounded-full bg-black/50 backdrop-blur-sm flex items-center justify-center group-hover:bg-black/70">
                      <Share2 className="w-5 h-5 text-white" />
                    </span>
                    <span className="text-[11px] font-semibold text-white drop-shadow">
                      {copiedId === reel.id ? 'Copied' : 'Share'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsPaused((p) => !p)}
                    className="w-10 h-10 rounded-full bg-black/50 backdrop-blur-sm flex items-center justify-center text-white cursor-pointer"
                    aria-label={isPaused ? 'Play' : 'Pause'}
                  >
                    {isPaused ? <Play className="w-4 h-4 fill-white" /> : <Pause className="w-4 h-4" />}
                  </button>
                </div>

                {/* Bottom Creator Caption & Metadata */}
                <div className="absolute left-3.5 right-16 bottom-6 z-10 space-y-2">
                  <div className="flex items-center gap-2.5">
                    <ResilientImage
                      src={reel.authorAvatar}
                      alt={reel.authorName}
                      className="w-9 h-9 rounded-full object-cover border-2 border-white/80 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-semibold text-white truncate drop-shadow">
                          {reel.authorName}
                        </p>
                        {reel.verifiedAuthor && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-white/75 truncate">
                        {reel.authorRole} · {reel.city}
                      </p>
                    </div>
                  </div>

                  <p className="text-xs text-white/95 leading-relaxed line-clamp-2 drop-shadow">
                    {reel.body || reel.title}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-white/75">
                    {reel.playCount ? (
                      <span className="tabular-nums">{formatCompactCount(reel.playCount)} plays</span>
                    ) : null}
                    <span>{reel.timestamp}</span>
                    {reel.externalUrl && (
                      <a
                        href={reel.externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-orange-300 hover:text-orange-200 font-semibold"
                      >
                        Watch Source
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>

                {/* GPU Compositor-Only Progress Scrubber (zero React re-renders) */}
                <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20 z-20 overflow-hidden">
                  <div
                    ref={(el) => {
                      progressBarRefs.current[reel.id] = el;
                    }}
                    className="h-full w-full bg-[#E86F24] origin-left will-change-transform"
                    style={{ transform: 'scaleX(0)' }}
                  />
                </div>
              </div>
            </section>
          );
        })}
      </div>

      {/* Slide-Up / Side Comments Drawer */}
      {activeCommentReel && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setCommentReelId(null)}
        >
          <div
            className="w-full sm:max-w-md bg-white text-slate-900 rounded-t-2xl sm:rounded-2xl max-h-[75vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Comments ({activeCommentReel.comments.length})
                </h2>
                <p className="text-[11px] text-slate-500 truncate max-w-[260px]">
                  {activeCommentReel.authorName} · {activeCommentReel.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCommentReelId(null)}
                aria-label="Close comments"
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {activeCommentReel.comments.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-8">
                  No comments yet. Share your culinary feedback on this reel.
                </p>
              ) : (
                activeCommentReel.comments.map((c) => (
                  <div key={c.id} className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-900">{c.author}</span>
                      <span className="text-[10px] text-slate-400">{c.time}</span>
                    </div>
                    <p className="text-xs text-slate-700 mt-1">{c.text}</p>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={handleSubmitComment}
              className="p-3 border-t border-slate-200 flex items-center gap-2 bg-white"
            >
              <input
                type="text"
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder="Write a comment as a chef..."
                className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
              <button
                type="submit"
                className="px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Post
              </button>
            </form>
          </div>
        </div>
      )}

      {reelsMeta?.error && (
        <div className="sr-only" aria-live="polite">
          {reelsMeta.error}
        </div>
      )}
    </main>
  );
};
