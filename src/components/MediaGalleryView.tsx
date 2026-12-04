import React, { useEffect, useState } from 'react';
import {
  ExternalLink,
  Heart,
  ImagePlus,
  MessageCircle,
  Play,
  Plus,
  RefreshCw,
  Video,
  X,
} from 'lucide-react';
import { Chef, CommunityPost, ExternalFeedMeta } from '../types';
import { ASSETS } from '../data/seedData';
import { ResilientImage } from './ResilientImage';

declare global {
  interface Window {
    instgrm?: {
      Embeds?: {
        process: () => void;
      };
    };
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

      {/* Official Meta Instagram Profile Embed — renders real live Instagram page photos directly in the browser */}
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
              Loading the live Instagram profile grid directly from Instagram. If your browser
              shields block social embeds, allow Instagram embeds or open the real page below.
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
  externalMeta: ExternalFeedMeta;
  isSyncingExternal: boolean;
  onSyncExternal: () => void;
  onCreatePost: (post: CommunityPost) => void;
  onToggleLikePost: (postId: string) => void;
  onSelectChef: (chef: Chef) => void;
  onOpenPrivateChat: (chef: Chef) => void;
}

export const MediaGalleryView: React.FC<MediaGalleryViewProps> = ({
  currentChef,
  chefs,
  posts,
  externalMedia,
  externalMeta,
  isSyncingExternal,
  onSyncExternal,
  onCreatePost,
  onToggleLikePost,
  onSelectChef,
  onOpenPrivateChat,
}) => {
  const [filter, setFilter] = useState<'all' | 'photos' | 'videos'>('all');
  const [sourceMode, setSourceMode] = useState<'auto' | 'chefs' | 'instagram'>('auto');
  const [selectedIgHandle, setSelectedIgHandle] = useState<string>('all');
  const [embedReloadKey, setEmbedReloadKey] = useState(0);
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

  // Show chef uploads when chefs have shared media; otherwise show the real live Instagram pages
  const effectiveSource =
    sourceMode === 'auto'
      ? chefUploadedMedia.length > 0
        ? 'chefs'
        : 'instagram'
      : sourceMode;

  const chefMediaPosts = chefUploadedMedia.filter((p) => {
    const isVideo = Boolean(p.video) || p.category === 'Cooking Video';
    const isPhoto = Boolean(p.image) && !isVideo;
    if (filter === 'videos') return isVideo;
    if (filter === 'photos') return isPhoto;
    return isVideo || isPhoto;
  });

  const visibleInstagramPages =
    selectedIgHandle === 'all'
      ? INSTAGRAM_PAGES
      : INSTAGRAM_PAGES.filter((acc) => acc.username === selectedIgHandle);

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      if (file.type.startsWith('video/')) {
        setVideoData(reader.result);
        setImageData('');
        setMediaKind('Cooking Video');
      } else {
        setImageData(reader.result);
        setVideoData('');
        setMediaKind('Photo');
      }
    };
    reader.readAsDataURL(file);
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
    setSourceMode('chefs');
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-7">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">
            Real Kitchen Photos &amp; Live Instagram Pages
          </p>
          <h1 className="font-editorial text-3xl sm:text-4xl text-slate-900 mt-1">
            Photos &amp; Videos
          </h1>
          <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
            Browse real photos and cooking clips shared by fellow chefs, or view the live Instagram
            pages from @chefs, @chefsplating, @chefsgreatestplates, and @platefoodart.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isSyncingExternal}
            onClick={() => {
              setSourceMode('instagram');
              setEmbedReloadKey((k) => k + 1);
              onSyncExternal();
            }}
            className="px-3.5 py-2.5 min-h-[42px] text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingExternal ? 'animate-spin' : ''}`} />
            {isSyncingExternal ? 'Refreshing Instagram...' : 'Refresh Live Instagram'}
          </button>

          <button
            type="button"
            onClick={() => setShowUploadModal(true)}
            className="px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Upload Photo / Video
          </button>
        </div>
      </div>

      {/* Source & Filter Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSourceMode('auto')}
            className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
              sourceMode === 'auto' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Auto ({chefUploadedMedia.length > 0 ? 'Chef Uploads' : 'Live Instagram'})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('chefs')}
            className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
              sourceMode === 'chefs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Chef Uploads ({chefUploadedMedia.length})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('instagram')}
            className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
              sourceMode === 'instagram' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Live Instagram ({Math.max(INSTAGRAM_PAGES.length, externalMedia.length)})
          </button>
        </div>

        {effectiveSource === 'chefs' ? (
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
            {(
              [
                { id: 'all', label: 'All Media' },
                { id: 'photos', label: 'Photos' },
                { id: 'videos', label: 'Cooking Videos' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilter(t.id)}
                className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap ${
                  filter === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {t.label}
              </button>
            ))}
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

      {/* Connected Instagram Pages Bar */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="font-semibold text-slate-800">Connected Instagram Pages:</span>
          {INSTAGRAM_PAGES.map((acc) => (
            <a
              key={acc.username}
              href={acc.directUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#C85814] hover:text-slate-900 font-medium"
            >
              {acc.handle}
              <ExternalLink className="w-3 h-3" />
            </a>
          ))}
        </div>
        {externalMeta.lastSyncedAt && (
          <span className="text-slate-500 font-mono text-[11px] tabular-nums">
            Updated{' '}
            {new Date(externalMeta.lastSyncedAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        )}
      </div>

      {effectiveSource === 'instagram' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {visibleInstagramPages.map((account) => (
            <LiveInstagramPageCard
              key={account.username}
              account={account}
              reloadKey={embedReloadKey}
            />
          ))}
        </div>
      ) : chefMediaPosts.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 sm:p-12 text-center space-y-3">
          <p className="text-sm text-slate-600">
            No chefs have uploaded photos or cooking videos in this filter yet.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="px-4 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
            >
              Upload Your Kitchen Photo
            </button>
            <button
              type="button"
              onClick={() => setSourceMode('instagram')}
              className="px-4 py-2.5 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg cursor-pointer"
            >
              Browse Live Instagram Pages
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {chefMediaPosts.map((post) => {
            const isVideo = Boolean(post.video) || post.category === 'Cooking Video';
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
                <div className="relative aspect-[4/3] bg-slate-950">
                  {post.video ? (
                    <video src={post.video} controls className="w-full h-full object-cover" />
                  ) : (
                    <>
                      <ResilientImage
                        src={post.image || ASSETS.dishFeast}
                        alt={post.title}
                        className="w-full h-full object-cover"
                      />
                      {isVideo && (
                        <div className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-slate-950/80 text-white text-[11px] font-semibold inline-flex items-center gap-1.5">
                          <Play className="w-3 h-3 fill-white" />
                          Cooking Video
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => onSelectChef(postChef)}
                        className="shrink-0 cursor-pointer"
                      >
                        <ResilientImage
                          src={post.authorAvatar}
                          alt={post.authorName}
                          className="w-8 h-8 rounded-full object-cover object-top"
                        />
                      </button>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {post.authorName} · {post.authorExperienceYears} yrs in kitchen
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">{post.city}</p>
                      </div>
                    </div>
                    <h2 className="font-editorial text-base font-semibold text-slate-900 line-clamp-2">
                      {post.title}
                    </h2>
                    <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                      {post.body}
                    </p>
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600 tabular-nums">
                    <button
                      type="button"
                      onClick={() => onToggleLikePost(post.id)}
                      className="inline-flex items-center gap-1.5 hover:text-[#E86F24] cursor-pointer"
                    >
                      <Heart
                        className={`w-4 h-4 ${post.likedByMe ? 'fill-[#E86F24] text-[#E86F24]' : ''}`}
                      />
                      {post.likes}
                    </button>

                    <button
                      type="button"
                      onClick={() => onOpenPrivateChat(postChef)}
                      className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold hover:text-slate-900 cursor-pointer"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      Message Chef
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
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
