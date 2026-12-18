import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowBigUp,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Heart,
  ImagePlus,
  MessageCircle,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Share2,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Chef, CommunityPost, ExternalFeedMeta } from '../types';
import { ASSETS } from '../data/seedData';
import { compressFeedImageForCloud } from '../utils/imageUpload';
import { ResilientImage } from './ResilientImage';
import { SmartVideo } from './SmartVideo';

declare global {
  interface Window {
    instgrm?: {
      Embeds?: {
        process: () => void;
      };
    };
  }
}

function safeExternalUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

const INSTAGRAM_PAGES = [
  {
    username: 'chefs',
    handle: '@chefs',
    permalink: 'https://www.instagram.com/chefs/?utm_source=ig_embed',
    directUrl: 'https://www.instagram.com/chefs/?hl=en',
    note: 'Real kitchen moments, plates, and chefs from around the world.',
  },
  {
    username: 'chefsplating',
    handle: '@chefsplating',
    permalink: 'https://www.instagram.com/chefsplating/?utm_source=ig_embed',
    directUrl: 'https://www.instagram.com/chefsplating/',
    note: 'Real dish plating shared directly by working chefs.',
  },
  {
    username: 'chefsgreatestplates',
    handle: '@chefsgreatestplates',
    permalink: 'https://www.instagram.com/chefsgreatestplates/?utm_source=ig_embed',
    directUrl: 'https://www.instagram.com/chefsgreatestplates/',
    note: 'Signature service plates and pass reels from real brigades.',
  },
  {
    username: 'platefoodart',
    handle: '@platefoodart',
    permalink: 'https://www.instagram.com/platefoodart/?utm_source=ig_embed',
    directUrl: 'https://www.instagram.com/platefoodart/',
    note: 'Real food photography and dish styling from Instagram.',
  },
] as const;

function ensureInstagramEmbedScript() {
  if (typeof window === 'undefined') return;
  if (window.instgrm?.Embeds) {
    window.instgrm.Embeds.process();
    return;
  }
  const existing = document.querySelector<HTMLScriptElement>(
    'script[src="https://www.instagram.com/embed.js"]'
  );
  if (existing) {
    existing.addEventListener('load', () => window.instgrm?.Embeds?.process(), { once: true });
    return;
  }
  const script = document.createElement('script');
  script.src = 'https://www.instagram.com/embed.js';
  script.async = true;
  script.onload = () => {
    window.instgrm?.Embeds?.process();
  };
  document.body.appendChild(script);
}

const LiveInstagramPageCard: React.FC<{
  account: (typeof INSTAGRAM_PAGES)[number];
  reloadKey: number;
}> = ({ account, reloadKey }) => {
  useEffect(() => {
    ensureInstagramEmbedScript();
    const timer = window.setTimeout(() => {
      window.instgrm?.Embeds?.process();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [account.username, reloadKey]);

  return (
    <article className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-editorial text-lg font-semibold text-slate-900 truncate">
            {account.handle}
          </h2>
          <p className="text-xs text-slate-500 truncate">{account.note}</p>
        </div>
        <a
          href={account.directUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-semibold text-[#C85814] border border-orange-200 bg-orange-50/50 hover:bg-orange-50 rounded-lg whitespace-nowrap shrink-0"
        >
          Open Instagram
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>

      <div className="p-3 bg-slate-50/60 flex-1 flex justify-center overflow-x-auto">
        <blockquote
          key={`${account.username}-${reloadKey}`}
          className="instagram-media"
          data-instgrm-permalink={account.permalink}
          data-instgrm-version="14"
          style={{
            background: '#ffffff',
            border: 0,
            borderRadius: '8px',
            margin: '0 auto',
            maxWidth: '540px',
            minWidth: '280px',
            width: '100%',
          }}
        >
          <div className="p-6 text-center space-y-3 bg-white rounded-lg border border-slate-200">
            <p className="font-editorial text-lg font-semibold text-slate-900">{account.handle}</p>
            <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
              Live Instagram page embed for {account.handle}.
            </p>
            <a
              href={account.directUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg"
            >
              View {account.handle} on Instagram
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </blockquote>
      </div>
    </article>
  );
};

interface MediaGalleryViewProps {
  currentChef: Chef;
  chefs: Chef[];
  posts: CommunityPost[];
  externalMedia: CommunityPost[];
  externalVideos?: CommunityPost[];
  reels?: CommunityPost[];
  reelsMeta?: ExternalFeedMeta;
  isSyncingReels?: boolean;
  onSyncReels?: () => void;
  onOpenFullReels?: () => void;
  externalMeta: ExternalFeedMeta;
  isSyncingExternal: boolean;
  onSyncExternal: () => void;
  onCreatePost: (post: CommunityPost) => void;
  onVotePost: (postId: string, dir: 1 | -1) => void;
  onToggleLikePost: (postId: string) => void;
  onToggleSavePost: (postId: string) => void;
  onAddComment: (postId: string, author: string, text: string) => void;
  onSelectChef: (chef: Chef) => void;
  onOpenPrivateChat: (chef: Chef) => void;
}

export const MediaGalleryView: React.FC<MediaGalleryViewProps> = ({
  currentChef,
  chefs,
  posts,
  externalMedia,
  externalVideos = [],
  reels = [],
  isSyncingReels = false,
  onSyncReels,
  onOpenFullReels,
  externalMeta,
  isSyncingExternal,
  onSyncExternal,
  onCreatePost,
  onVotePost,
  onToggleLikePost,
  onToggleSavePost,
  onAddComment,
  onSelectChef,
  onOpenPrivateChat,
}) => {
  const [sourceMode, setSourceMode] = useState<'recent' | 'chefs' | 'instagram'>('recent');
  const [topicFilter, setTopicFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(24);
  const [selectedIgHandle, setSelectedIgHandle] = useState<string>('all');
  const [embedReloadKey, setEmbedReloadKey] = useState(0);

  // Side-by-Side Video + Live Reel Stage State
  const [selectedVideoIdx, setSelectedVideoIdx] = useState(0);
  const [playingFeaturedEmbed, setPlayingFeaturedEmbed] = useState(false);
  const [activeReelIdx, setActiveReelIdx] = useState(0);
  const [reelMuted, setReelMuted] = useState(true);
  const [reelPaused, setReelPaused] = useState(true);
  const [reelCommentInput, setReelCommentInput] = useState('');
  const [reelShareCopied, setReelShareCopied] = useState(false);

  // Embedded Lightbox & Comment State
  const [activeLightboxId, setActiveLightboxId] = useState<string | null>(null);
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});

  // Upload Modal State
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [captionTitle, setCaptionTitle] = useState('');
  const [captionBody, setCaptionBody] = useState('');
  const [mediaKind, setMediaKind] = useState<'Photo' | 'Cooking Video'>('Photo');
  const [imageData, setImageData] = useState('');
  const [videoData, setVideoData] = useState('');

  const chefUploadedMedia = posts.filter((p) => {
    if (p.isExtracted) return false;
    return Boolean(p.video) || p.category === 'Cooking Video' || p.category === 'Photo';
  });

  // Real embedded photos (only items with actual direct image URLs!)
  const realEmbeddedPhotos = externalMedia.filter((p) => Boolean(p.image));

  // Featured Videos list for the Left side of the Videos + Reels Split Stage
  const featuredVideos = useMemo(() => {
    const uploadedVids = posts.filter(
      (p) => Boolean(p.video) || Boolean(p.embedUrl) || p.category === 'Cooking Video'
    );
    const combined = [...uploadedVids, ...externalVideos];
    if (combined.length > 0) return combined.slice(0, 12);
    return realEmbeddedPhotos.slice(0, 6);
  }, [posts, externalVideos, realEmbeddedPhotos]);

  const activeFeaturedVideo =
    featuredVideos[selectedVideoIdx] || featuredVideos[0] || null;
  const activeStageReel = reels[activeReelIdx] || reels[0] || null;

  useEffect(() => {
    setPlayingFeaturedEmbed(false);
  }, [activeFeaturedVideo?.id]);

  useEffect(() => {
    if (activeReelIdx >= reels.length && reels.length > 0) {
      setActiveReelIdx(0);
    }
  }, [activeReelIdx, reels.length]);

  const topicTabs = [
    'All',
    ...Array.from(
      new Set(
        [...chefUploadedMedia, ...realEmbeddedPhotos]
          .map((p) => p.sourceLabel || p.city)
          .filter(Boolean)
      )
    ).slice(0, 8),
  ];

  const activeItems = (sourceMode === 'chefs' ? chefUploadedMedia : [...chefUploadedMedia, ...realEmbeddedPhotos]).filter(
    (p) => {
      if (sourceMode === 'recent' && topicFilter !== 'All') {
        const tag = p.sourceLabel || p.city || '';
        if (tag !== topicFilter) return false;
      }
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.body.toLowerCase().includes(q) ||
        p.authorName.toLowerCase().includes(q) ||
        (p.sourceLabel || '').toLowerCase().includes(q)
      );
    }
  );

  const displayedItems = activeItems.slice(0, visibleCount);
  const lightboxPost = activeLightboxId
    ? activeItems.find((p) => p.id === activeLightboxId) ||
      realEmbeddedPhotos.find((p) => p.id === activeLightboxId) ||
      chefUploadedMedia.find((p) => p.id === activeLightboxId) ||
      null
    : null;

  const visibleInstagramPages =
    selectedIgHandle === 'all'
      ? INSTAGRAM_PAGES
      : INSTAGRAM_PAGES.filter((acc) => acc.username === selectedIgHandle);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.type.startsWith('video/')) {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') return;
        setVideoData(reader.result);
        setImageData('');
        setMediaKind('Cooking Video');
      };
      reader.readAsDataURL(file);
      return;
    }
    try {
      const compressed = await compressFeedImageForCloud(file);
      setImageData(compressed);
      setVideoData('');
      setMediaKind('Photo');
    } catch {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') return;
        setImageData(reader.result);
        setVideoData('');
        setMediaKind('Photo');
      };
      reader.readAsDataURL(file);
    }
  };

  const handleUploadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!captionTitle.trim() || (!imageData && !videoData)) return;

    onCreatePost({
      id: `media-${Date.now()}`,
      authorId: currentChef.id,
      authorName: currentChef.name,
      authorRole: currentChef.title,
      authorWorkplace: currentChef.currentWorkplace,
      authorExperienceYears: currentChef.experienceYears,
      authorAvatar: currentChef.avatar,
      city: `${currentChef.city}, ${currentChef.country}`,
      category: mediaKind,
      title: captionTitle.trim(),
      body: captionBody.trim() || `Shared from ${currentChef.currentWorkplace}.`,
      image: imageData || undefined,
      video: videoData || undefined,
      timestamp: 'Just now',
      likes: 1,
      likedByMe: true,
      upvotes: 1,
      userVote: 1,
      savedByMe: false,
      comments: [],
    });

    setCaptionTitle('');
    setCaptionBody('');
    setImageData('');
    setVideoData('');
    setShowUploadModal(false);
    setSourceMode('recent');
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">
            100% Real Original Culinary Photography · Embedded Directly
          </p>
          <h1 className="font-editorial text-3xl sm:text-4xl text-slate-900 mt-1">
            Photos &amp; Videos ({sourceMode === 'instagram' ? INSTAGRAM_PAGES.length : activeItems.length})
          </h1>
          <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
            Browse {activeItems.length}+ recent real kitchen, plating, pastry, and dish photographs
            embedded right here like community posts — click any photo to inspect it full-screen,
            like, comment, or open the original source.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isSyncingExternal}
            onClick={() => {
              setEmbedReloadKey((k) => k + 1);
              onSyncExternal();
            }}
            className="px-3.5 py-2.5 min-h-[42px] text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingExternal ? 'animate-spin' : ''}`} />
            {isSyncingExternal ? 'Syncing Fresh Photos...' : 'Refresh Recent Photos'}
          </button>

          <button
            type="button"
            onClick={() => setShowUploadModal(true)}
            className="px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Post Photo / Video
          </button>
        </div>
      </div>

      {/* Side-by-Side Featured Video + Live Chef Reels Engagement Stage */}
      {(activeFeaturedVideo || activeStageReel) && (
        <section
          aria-label="Videos and Live Chef Reels Side by Side"
          className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch"
        >
          {/* LEFT (7 cols): Featured Cooking Video Player */}
          {activeFeaturedVideo && (
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Video className="w-4 h-4 text-[#E86F24] shrink-0" />
                  <h2 className="text-sm font-semibold text-slate-900 truncate">
                    Featured Kitchen Video
                  </h2>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    {selectedVideoIdx + 1}/{featuredVideos.length}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedVideoIdx((prev) =>
                        prev > 0 ? prev - 1 : Math.max(0, featuredVideos.length - 1)
                      )
                    }
                    aria-label="Previous featured video"
                    className="w-8 h-8 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedVideoIdx((prev) =>
                        featuredVideos.length > 0 ? (prev + 1) % featuredVideos.length : 0
                      )
                    }
                    aria-label="Next featured video"
                    className="w-8 h-8 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="relative aspect-video bg-slate-950 overflow-hidden">
                {activeFeaturedVideo.video ? (
                  <video
                    key={activeFeaturedVideo.id}
                    src={activeFeaturedVideo.video}
                    poster={activeFeaturedVideo.image}
                    controls
                    playsInline
                    className="w-full h-full object-contain bg-black"
                  />
                ) : activeFeaturedVideo.embedUrl ? (
                  playingFeaturedEmbed ? (
                    <iframe
                      title={activeFeaturedVideo.title}
                      src={`${activeFeaturedVideo.embedUrl}${
                        activeFeaturedVideo.embedUrl.includes('?') ? '&' : '?'
                      }autoplay=1`}
                      className="w-full h-full border-0"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                      allowFullScreen
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPlayingFeaturedEmbed(true)}
                      className="relative w-full h-full block group cursor-pointer"
                    >
                      <ResilientImage
                        src={activeFeaturedVideo.image || ASSETS.dishFeast}
                        alt={activeFeaturedVideo.title}
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute inset-0 bg-black/35 group-hover:bg-black/45 transition-colors flex items-center justify-center">
                        <span className="w-16 h-16 rounded-full bg-[#E86F24] text-white flex items-center justify-center shadow-xl">
                          <Play className="w-7 h-7 fill-white ml-0.5" />
                        </span>
                      </span>
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveLightboxId(activeFeaturedVideo.id)}
                    className="w-full h-full block cursor-pointer"
                  >
                    <ResilientImage
                      src={activeFeaturedVideo.image || ASSETS.dishFeast}
                      alt={activeFeaturedVideo.title}
                      className="w-full h-full object-cover"
                    />
                  </button>
                )}
              </div>

              <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <ResilientImage
                        src={activeFeaturedVideo.authorAvatar}
                        alt={activeFeaturedVideo.authorName}
                        className="w-8 h-8 rounded-full object-cover object-top shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {activeFeaturedVideo.authorName}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {activeFeaturedVideo.sourceLabel || activeFeaturedVideo.city}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-slate-600 tabular-nums shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleLikePost(activeFeaturedVideo.id)}
                        className="inline-flex items-center gap-1 hover:text-[#E86F24] cursor-pointer"
                      >
                        <Heart
                          className={`w-4 h-4 ${
                            activeFeaturedVideo.likedByMe ? 'fill-[#E86F24] text-[#E86F24]' : ''
                          }`}
                        />
                        {activeFeaturedVideo.likes}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleSavePost(activeFeaturedVideo.id)}
                        className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                      >
                        <Bookmark
                          className={`w-4 h-4 ${
                            activeFeaturedVideo.savedByMe ? 'fill-slate-900 text-slate-900' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                  <h3 className="font-editorial text-lg font-semibold text-slate-900 line-clamp-1">
                    {activeFeaturedVideo.title}
                  </h3>
                  <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                    {activeFeaturedVideo.body}
                  </p>
                </div>

                {/* Quick Video Queue Selector */}
                {featuredVideos.length > 1 && (
                  <div className="flex items-center gap-2 overflow-x-auto pt-2 border-t border-slate-100">
                    {featuredVideos.slice(0, 6).map((vid, idx) => (
                      <button
                        key={vid.id}
                        type="button"
                        onClick={() => setSelectedVideoIdx(idx)}
                        className={`shrink-0 w-28 rounded-lg overflow-hidden border text-left cursor-pointer transition-colors ${
                          idx === selectedVideoIdx
                            ? 'border-[#E86F24] ring-1 ring-[#E86F24]'
                            : 'border-slate-200 hover:border-slate-400'
                        }`}
                      >
                        <div className="relative aspect-video bg-slate-900">
                          <ResilientImage
                            src={vid.image || ASSETS.dishFeast}
                            alt={vid.title}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute bottom-1 right-1 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center">
                            <Play className="w-2.5 h-2.5 fill-white ml-0.5" />
                          </span>
                        </div>
                        <p className="px-1.5 py-1 text-[10px] font-medium text-slate-700 truncate bg-white">
                          {vid.title}
                        </p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* RIGHT (5 cols): Live Chef Reel Directly Beside Video for Instant Engagement */}
          <div className="lg:col-span-5 bg-slate-950 text-white border border-slate-800 rounded-2xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Clapperboard className="w-4 h-4 text-[#E86F24] shrink-0" />
                <h2 className="text-sm font-semibold text-white truncate">
                  Live Chef Reels
                </h2>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {onSyncReels && (
                  <button
                    type="button"
                    onClick={onSyncReels}
                    disabled={isSyncingReels}
                    aria-label="Sync chef reels"
                    className="w-8 h-8 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncingReels ? 'animate-spin' : ''}`} />
                  </button>
                )}
                {onOpenFullReels && (
                  <button
                    type="button"
                    onClick={onOpenFullReels}
                    className="px-2.5 py-1.5 text-[11px] font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
                  >
                    Full Reels
                  </button>
                )}
              </div>
            </div>

            {activeStageReel ? (
              <div className="p-4 flex-1 flex flex-col justify-between gap-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-stretch">
                  {/* Playable 9:16 Vertical Reel */}
                  <div className="sm:col-span-6 relative aspect-[9/15] max-h-[340px] mx-auto w-full max-w-[220px] sm:max-w-none rounded-xl overflow-hidden bg-black border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setReelPaused((p) => !p)}
                      aria-label={reelPaused ? 'Play reel' : 'Pause reel'}
                      className="w-full h-full block cursor-pointer"
                    >
                      {activeStageReel.video ? (
                        <video
                          key={`beside-reel-${activeStageReel.id}`}
                          src={activeStageReel.video}
                          poster={activeStageReel.image}
                          playsInline
                          loop
                          preload="metadata"
                          muted={reelMuted}
                          ref={(el) => {
                            if (!el) return;
                            if (reelPaused) {
                              el.pause();
                            } else {
                              el.play().catch(() => {});
                            }
                          }}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ResilientImage
                          src={activeStageReel.image || activeStageReel.authorAvatar}
                          alt={activeStageReel.title}
                          className="w-full h-full object-cover"
                        />
                      )}
                      {reelPaused && (
                        <span className="absolute inset-0 bg-black/35 flex items-center justify-center">
                          <span className="w-11 h-11 rounded-full bg-black/70 text-white flex items-center justify-center">
                            <Play className="w-5 h-5 fill-white ml-0.5" />
                          </span>
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setReelMuted((m) => !m)}
                      aria-label={reelMuted ? 'Unmute reel' : 'Mute reel'}
                      className="absolute top-2 right-2 w-8 h-8 rounded-lg bg-black/60 text-white flex items-center justify-center cursor-pointer"
                    >
                      {reelMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>

                    <div className="absolute inset-x-0 bottom-0 p-2.5 bg-gradient-to-t from-black/90 via-black/40 to-transparent pointer-events-none">
                      <p className="text-[11px] font-semibold text-white truncate flex items-center gap-1">
                        {activeStageReel.authorName}
                        {activeStageReel.verifiedAuthor && (
                          <CheckCircle2 className="w-3 h-3 text-sky-400 shrink-0" />
                        )}
                      </p>
                      <p className="text-[10px] text-white/80 line-clamp-1">
                        {activeStageReel.title}
                      </p>
                    </div>
                  </div>

                  {/* Direct Reel Engagement & Comments Beside the Video */}
                  <div className="sm:col-span-6 flex flex-col justify-between gap-2.5 min-w-0">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <ResilientImage
                            src={activeStageReel.authorAvatar}
                            alt={activeStageReel.authorName}
                            className="w-7 h-7 rounded-full object-cover border border-slate-700 shrink-0"
                          />
                          <span className="text-xs font-semibold text-white truncate">
                            {activeStageReel.authorName}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setActiveReelIdx((prev) =>
                                prev > 0 ? prev - 1 : Math.max(0, reels.length - 1)
                              )
                            }
                            aria-label="Previous reel"
                            className="w-7 h-7 rounded-md bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setActiveReelIdx((prev) => (prev + 1) % reels.length)
                            }
                            aria-label="Next reel"
                            className="w-7 h-7 rounded-md bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-slate-300 line-clamp-3 leading-relaxed">
                        {activeStageReel.body || activeStageReel.title}
                      </p>

                      {/* Interactive Like, Comment Count, Save, Share Row */}
                      <div className="flex items-center justify-between gap-1 py-2 border-y border-slate-800 text-xs">
                        <button
                          type="button"
                          onClick={() => onToggleLikePost(activeStageReel.id)}
                          className="inline-flex items-center gap-1.5 text-slate-200 hover:text-rose-400 cursor-pointer"
                        >
                          <Heart
                            className={`w-4 h-4 ${
                              activeStageReel.likedByMe ? 'fill-rose-500 text-rose-500' : ''
                            }`}
                          />
                          <span className="font-mono tabular-nums">{activeStageReel.likes}</span>
                        </button>
                        <span className="inline-flex items-center gap-1 text-slate-300 font-mono tabular-nums">
                          <MessageCircle className="w-4 h-4" />
                          {activeStageReel.comments.length}
                        </span>
                        <button
                          type="button"
                          onClick={() => onToggleSavePost(activeStageReel.id)}
                          aria-label="Save reel"
                          className="text-slate-200 hover:text-amber-400 cursor-pointer"
                        >
                          <Bookmark
                            className={`w-4 h-4 ${
                              activeStageReel.savedByMe ? 'fill-amber-400 text-amber-400' : ''
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const url = activeStageReel.externalUrl || window.location.href;
                            navigator.clipboard?.writeText(url).catch(() => {});
                            setReelShareCopied(true);
                            window.setTimeout(() => setReelShareCopied(false), 1800);
                          }}
                          aria-label="Share reel"
                          className="inline-flex items-center gap-1 text-slate-200 hover:text-white cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          {reelShareCopied && <span className="text-[10px]">Copied</span>}
                        </button>
                      </div>

                      {/* Live Reel Comments List */}
                      <div className="space-y-1.5 max-h-28 overflow-y-auto pr-1">
                        {activeStageReel.comments.length === 0 ? (
                          <p className="text-[11px] text-slate-500">
                            Leave a quick chef note on this reel.
                          </p>
                        ) : (
                          activeStageReel.comments.slice(-3).map((c) => (
                            <div key={c.id} className="text-[11px] bg-slate-900 rounded-md px-2 py-1.5">
                              <span className="font-semibold text-white">{c.author}</span>{' '}
                              <span className="text-slate-300">{c.text}</span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const text = reelCommentInput.trim();
                        if (!text) return;
                        onAddComment(activeStageReel.id, currentChef.name, text);
                        setReelCommentInput('');
                      }}
                      className="flex items-center gap-1.5 pt-1"
                    >
                      <input
                        type="text"
                        value={reelCommentInput}
                        onChange={(e) => setReelCommentInput(e.target.value)}
                        placeholder="Comment on reel..."
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E86F24]"
                      />
                      <button
                        type="submit"
                        aria-label="Post reel comment"
                        className="px-2.5 py-1.5 rounded-lg bg-[#E86F24] hover:bg-[#C85814] text-white cursor-pointer shrink-0"
                      >
                        <Send className="w-3.5 h-3.5" />
                      </button>
                    </form>
                  </div>
                </div>

                {/* Mini Reel Strip Switcher */}
                {reels.length > 1 && (
                  <div className="flex items-center gap-2 overflow-x-auto pt-2 border-t border-slate-800">
                    {reels.slice(0, 8).map((r, idx) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setActiveReelIdx(idx);
                          setReelPaused(false);
                        }}
                        className={`relative shrink-0 w-12 h-16 rounded-lg overflow-hidden border-2 cursor-pointer ${
                          idx === activeReelIdx
                            ? 'border-[#E86F24]'
                            : 'border-transparent opacity-75 hover:opacity-100'
                        }`}
                      >
                        <ResilientImage
                          src={r.image || r.authorAvatar}
                          alt={r.title}
                          className="w-full h-full object-cover"
                        />
                        {idx === activeReelIdx && (
                          <span className="absolute inset-0 bg-black/25 flex items-center justify-center">
                            {reelPaused ? (
                              <Play className="w-3 h-3 text-white fill-white" />
                            ) : (
                              <Pause className="w-3 h-3 text-white fill-white" />
                            )}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-6 flex-1 flex flex-col items-center justify-center text-center gap-3">
                <p className="text-xs text-slate-400">
                  Sync live chef reels from Instagram to watch and engage right beside videos.
                </p>
                {onSyncReels && (
                  <button
                    type="button"
                    onClick={onSyncReels}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
                  >
                    Load Live Reels
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Source Tabs & Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => {
              setSourceMode('recent');
              setVisibleCount(24);
            }}
            className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
              sourceMode === 'recent' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Recent Embedded Photos ({chefUploadedMedia.length + realEmbeddedPhotos.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceMode('chefs');
              setVisibleCount(24);
            }}
            className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
              sourceMode === 'chefs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Member Uploads ({chefUploadedMedia.length})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('instagram')}
            className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
              sourceMode === 'instagram' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Instagram Pages ({INSTAGRAM_PAGES.length})
          </button>
        </div>

        {sourceMode !== 'instagram' ? (
          <div className="relative flex-1 lg:max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setVisibleCount(24);
              }}
              placeholder="Search dish, plating style, chef, or tag..."
              className="w-full pl-10 pr-4 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            />
          </div>
        ) : (
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setSelectedIgHandle('all')}
              className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
                selectedIgHandle === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              All 4 Pages
            </button>
            {INSTAGRAM_PAGES.map((acc) => (
              <button
                key={acc.username}
                type="button"
                onClick={() => setSelectedIgHandle(acc.username)}
                className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
                  selectedIgHandle === acc.username
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                {acc.handle}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Category Pills for Embedded Photo Wall */}
      {sourceMode === 'recent' && topicTabs.length > 2 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {topicTabs.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setTopicFilter(tab);
                setVisibleCount(24);
              }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg border whitespace-nowrap cursor-pointer transition-colors ${
                topicFilter === tab
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      )}

      {sourceMode === 'instagram' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {visibleInstagramPages.map((account) => (
            <LiveInstagramPageCard
              key={account.username}
              account={account}
              reloadKey={embedReloadKey}
            />
          ))}
        </div>
      ) : displayedItems.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 sm:p-12 text-center space-y-3">
          <p className="text-sm text-slate-600">
            {isSyncingExternal
              ? 'Loading 100+ recent original culinary photographs...'
              : 'No photos matched this filter yet.'}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="px-4 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
            >
              Post Your Kitchen Photo
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('recent');
                setTopicFilter('All');
                setSearch('');
                onSyncExternal();
              }}
              className="px-4 py-2.5 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg cursor-pointer"
            >
              Load All Recent Photos
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {displayedItems.map((post) => {
              const isVideo = Boolean(post.video) || post.category === 'Cooking Video';
              const extHref = safeExternalUrl(post.externalUrl);
              const isCommentsOpen = Boolean(openComments[post.id]);
              const postChef = chefs.find((c) => c.id === post.authorId) || {
                id: post.authorId,
                name: post.authorName,
                email: '',
                phone: '',
                currentWorkplace: post.authorWorkplace,
                title: post.authorRole,
                city: post.city.split(',')[0] || post.city,
                country: post.city.split(',')[1]?.trim() || 'Global',
                avatar: post.authorAvatar,
                cuisines: [],
                experienceYears: post.authorExperienceYears,
                verified: true,
                bio: '',
                languages: ['English'],
              };

              return (
                <article
                  key={post.id}
                  className="border border-slate-200 rounded-xl overflow-hidden bg-white flex flex-col"
                >
                  {/* Embedded Photo / Video — rendered directly inside the page */}
                  <div className="relative aspect-[4/3] bg-slate-100 overflow-hidden group">
                    {post.video ? (
                      <SmartVideo
                        src={post.video}
                        poster={post.image}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-cover bg-black"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setActiveLightboxId(post.id)}
                        className="w-full h-full block cursor-pointer text-left"
                        aria-label={`Open full view of ${post.title}`}
                      >
                        <ResilientImage
                          src={post.image || ASSETS.dishFeast}
                          alt={post.title}
                          className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                        />
                        {isVideo && (
                          <div className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-slate-950/80 text-white text-[11px] font-semibold inline-flex items-center gap-1.5">
                            <Play className="w-3 h-3 fill-white" />
                            Cooking Video
                          </div>
                        )}
                      </button>
                    )}
                    <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-slate-950/75 text-white text-[11px] font-medium">
                      {post.timestamp}
                    </span>
                  </div>

                  <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => !post.isExtracted && onSelectChef(postChef)}
                          className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                        >
                          <ResilientImage
                            src={post.authorAvatar}
                            alt={post.authorName}
                            className="w-8 h-8 rounded-full object-cover object-top shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">
                              {post.authorName}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {post.sourceLabel || post.city}
                            </p>
                          </div>
                        </button>
                      </div>

                      <h2
                        onClick={() => setActiveLightboxId(post.id)}
                        className="font-editorial text-base font-semibold text-slate-900 line-clamp-2 cursor-pointer hover:text-[#C85814]"
                      >
                        {post.title}
                      </h2>
                      <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                        {post.body}
                      </p>
                    </div>

                    <div className="space-y-2.5 pt-3 border-t border-slate-100">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                        <div className="flex items-center gap-3.5">
                          <button
                            type="button"
                            onClick={() => onVotePost(post.id, 1)}
                            className={`inline-flex items-center gap-1 cursor-pointer ${
                              post.userVote === 1 ? 'text-[#E86F24] font-semibold' : 'hover:text-slate-900'
                            }`}
                          >
                            <ArrowBigUp
                              className={`w-4 h-4 ${post.userVote === 1 ? 'fill-[#E86F24]' : ''}`}
                            />
                            {post.upvotes}
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleLikePost(post.id)}
                            className="inline-flex items-center gap-1 hover:text-[#E86F24] cursor-pointer"
                          >
                            <Heart
                              className={`w-4 h-4 ${post.likedByMe ? 'fill-[#E86F24] text-[#E86F24]' : ''}`}
                            />
                            {post.likes}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setOpenComments((prev) => ({ ...prev, [post.id]: !prev[post.id] }))
                            }
                            className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                          >
                            <MessageCircle className="w-4 h-4" />
                            {post.comments.length}
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleSavePost(post.id)}
                            className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                          >
                            <Bookmark
                              className={`w-4 h-4 ${
                                post.savedByMe ? 'fill-slate-900 text-slate-900' : ''
                              }`}
                            />
                          </button>
                        </div>

                        {extHref ? (
                          <a
                            href={extHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C85814] hover:text-slate-900"
                          >
                            Source
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenPrivateChat(postChef)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-slate-900 cursor-pointer"
                          >
                            Message Chef
                          </button>
                        )}
                      </div>

                      {(isCommentsOpen || post.comments.length > 0) && (
                        <div className="pt-2 border-t border-slate-100 space-y-2">
                          {post.comments.map((c) => (
                            <div key={c.id} className="text-xs bg-slate-50 rounded-lg px-2.5 py-1.5">
                              <span className="font-semibold text-slate-900">{c.author}</span>{' '}
                              <span className="text-slate-600">{c.text}</span>
                            </div>
                          ))}
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const text = commentInputs[post.id]?.trim();
                              if (!text) return;
                              onAddComment(post.id, currentChef.name, text);
                              setCommentInputs((prev) => ({ ...prev, [post.id]: '' }));
                            }}
                            className="flex gap-1.5"
                          >
                            <input
                              type="text"
                              value={commentInputs[post.id] || ''}
                              onChange={(e) =>
                                setCommentInputs((prev) => ({ ...prev, [post.id]: e.target.value }))
                              }
                              placeholder="Add a chef note..."
                              className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                            />
                            <button
                              type="submit"
                              className="px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Send className="w-3 h-3" />
                            </button>
                          </form>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {visibleCount < activeItems.length && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + 24)}
                className="px-6 py-2.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Load More Photos (Showing {displayedItems.length} of {activeItems.length})
              </button>
            </div>
          )}
        </>
      )}

      {/* Embedded Full-Size Photo Viewer Modal */}
      {lightboxPost && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
          onClick={() => setActiveLightboxId(null)}
        >
          <div
            className="w-full max-w-3xl bg-white rounded-2xl overflow-hidden border border-slate-200 shadow-2xl my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <ResilientImage
                  src={lightboxPost.authorAvatar}
                  alt={lightboxPost.authorName}
                  className="w-9 h-9 rounded-full object-cover object-top shrink-0"
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 truncate">
                    {lightboxPost.authorName}
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    {lightboxPost.sourceLabel || lightboxPost.city} · {lightboxPost.timestamp}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveLightboxId(null)}
                className="p-2 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
                aria-label="Close photo preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-slate-950 flex items-center justify-center max-h-[65vh] overflow-hidden">
              <ResilientImage
                src={lightboxPost.image || ASSETS.dishFeast}
                alt={lightboxPost.title}
                className="w-full max-h-[65vh] object-contain"
              />
            </div>

            <div className="p-5 space-y-3">
              <h3 className="font-editorial text-xl font-semibold text-slate-900">
                {lightboxPost.title}
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">{lightboxPost.body}</p>
              <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
                <div className="flex items-center gap-4 text-xs text-slate-700">
                  <button
                    type="button"
                    onClick={() => onToggleLikePost(lightboxPost.id)}
                    className="inline-flex items-center gap-1.5 hover:text-[#E86F24] cursor-pointer"
                  >
                    <Heart
                      className={`w-4 h-4 ${
                        lightboxPost.likedByMe ? 'fill-[#E86F24] text-[#E86F24]' : ''
                      }`}
                    />
                    {lightboxPost.likes} Likes
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleSavePost(lightboxPost.id)}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    <Bookmark
                      className={`w-4 h-4 ${
                        lightboxPost.savedByMe ? 'fill-slate-900 text-slate-900' : ''
                      }`}
                    />
                    {lightboxPost.savedByMe ? 'Saved' : 'Save'}
                  </button>
                </div>

                {safeExternalUrl(lightboxPost.externalUrl) && (
                  <a
                    href={safeExternalUrl(lightboxPost.externalUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5"
                  >
                    View Original Post
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showUploadModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleUploadSubmit}
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-editorial text-2xl text-slate-900">
                Share a Photo or Cooking Clip
              </h3>
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-slate-300 rounded-xl p-6 bg-slate-50 cursor-pointer hover:bg-slate-100 transition-colors">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <ImagePlus className="w-5 h-5 text-[#E86F24]" />
                <Video className="w-5 h-5 text-slate-700" />
                <span>Choose Photo or Video from Your Device</span>
              </div>
              <span className="text-xs text-slate-500">JPG, PNG, WebP, MP4, or WebM</span>
              <input
                type="file"
                accept="image/*,video/*"
                onChange={(e) => handleFile(e.target.files?.[0])}
                className="hidden"
              />
            </label>

            {imageData && (
              <img
                src={imageData}
                alt="Selected preview"
                className="w-full max-h-52 object-cover rounded-lg"
              />
            )}
            {videoData && (
              <video src={videoData} controls className="w-full max-h-52 rounded-lg bg-slate-950" />
            )}

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Title</span>
              <input
                type="text"
                required
                value={captionTitle}
                onChange={(e) => setCaptionTitle(e.target.value)}
                placeholder="e.g. Friday rush plating on the hot pass"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Story behind the photo</span>
              <textarea
                rows={2}
                value={captionBody}
                onChange={(e) => setCaptionBody(e.target.value)}
                placeholder="Tell fellow chefs what was happening in the kitchen..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!imageData && !videoData}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-50"
              >
                Post to Gallery
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
