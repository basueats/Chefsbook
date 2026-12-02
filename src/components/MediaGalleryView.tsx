import React, { useState } from 'react';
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

function safeExternalUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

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
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [captionTitle, setCaptionTitle] = useState('');
  const [captionBody, setCaptionBody] = useState('');
  const [mediaKind, setMediaKind] = useState<'Photo' | 'Cooking Video'>('Photo');
  const [imageData, setImageData] = useState('');
  const [videoData, setVideoData] = useState('');

  const chefUploadedMedia = posts.filter((p) => {
    if (p.isExtracted) return false;
    return Boolean(p.video) || Boolean(p.image) || p.category === 'Cooking Video' || p.category === 'Photo';
  });

  // If chefs have uploaded media, show chef uploads; if none uploaded yet, automatically show Instagram feed!
  const effectiveSource =
    sourceMode === 'auto'
      ? chefUploadedMedia.length > 0
        ? 'chefs'
        : 'instagram'
      : sourceMode;

  const baseList =
    effectiveSource === 'chefs'
      ? chefUploadedMedia
      : externalMedia;

  const mediaPosts = baseList.filter((p) => {
    const isVideo = Boolean(p.video) || p.category === 'Cooking Video';
    const isPhoto = Boolean(p.image) && !isVideo;
    if (filter === 'videos') return isVideo;
    if (filter === 'photos') return isPhoto;
    return isVideo || isPhoto;
  });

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
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-7">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814]">
            Chef Uploads &amp; Curated Instagram Plating Feeds
          </p>
          <h1 className="font-editorial text-4xl text-slate-900 mt-1">
            Chef Photos &amp; Cooking Videos
          </h1>
          <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
            Displays media uploaded by Chefsbook members, or automatically pulls culinary plating
            highlights from Instagram (@chefs, @chefsplating, @chefsgreatestplates, @platefoodart).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isSyncingExternal}
            onClick={() => {
              setSourceMode('instagram');
              onSyncExternal();
            }}
            className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingExternal ? 'animate-spin' : ''}`} />
            {isSyncingExternal ? 'Fetching Instagram...' : 'Fetch Instagram Feed'}
          </button>

          <button
            type="button"
            onClick={() => setShowUploadModal(true)}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Upload Photo / Video
          </button>
        </div>
      </div>

      {/* Source & Type Filter Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSourceMode('auto')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'auto' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Auto ({chefUploadedMedia.length > 0 ? 'Chef Uploads' : 'Instagram Extract'})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('chefs')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'chefs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Chef Uploads ({chefUploadedMedia.length})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('instagram')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'instagram' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Instagram Chefs ({externalMedia.length})
          </button>
        </div>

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
              className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                filter === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Connected Instagram Source Links */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="font-semibold text-slate-800">Monitored Instagram Pages:</span>
          {[
            { label: '@chefs', url: 'https://www.instagram.com/chefs/?hl=en' },
            { label: '@chefsplating', url: 'https://www.instagram.com/chefsplating/' },
            { label: '@chefsgreatestplates', url: 'https://www.instagram.com/chefsgreatestplates/' },
            { label: '@platefoodart', url: 'https://www.instagram.com/platefoodart/' },
          ].map((acc) => (
            <a
              key={acc.url}
              href={acc.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#C85814] hover:text-slate-900 font-medium"
            >
              {acc.label}
              <ExternalLink className="w-3 h-3" />
            </a>
          ))}
        </div>
        {externalMeta.lastSyncedAt && (
          <span className="text-slate-500 font-mono text-[11px]">
            Synced {new Date(externalMeta.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {externalMeta.error && effectiveSource === 'instagram' && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
          {externalMeta.error}
        </div>
      )}

      {mediaPosts.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
          <p className="text-sm text-slate-600">
            {effectiveSource === 'chefs'
              ? 'No chefs have uploaded photos or cooking videos yet.'
              : isSyncingExternal
              ? 'Fetching culinary plating photos and reels from Instagram...'
              : 'Click Fetch Instagram Feed to pull highlights or upload your first dish photo.'}
          </p>
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowUploadModal(true)}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
            >
              Upload Photo / Video
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('instagram');
                onSyncExternal();
              }}
              className="px-4 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg cursor-pointer"
            >
              Fetch Instagram Feed
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {mediaPosts.map((post) => {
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
            const extHref = safeExternalUrl(post.externalUrl);

            return (
              <article
                key={post.id}
                className="border border-slate-200 rounded-xl overflow-hidden bg-white flex flex-col"
              >
                <div className="relative aspect-square bg-slate-950">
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
                      {post.sourceLabel && (
                        <span className="absolute top-3 right-3 px-2 py-0.5 rounded bg-white/95 text-slate-900 text-[11px] font-semibold">
                          {post.sourceLabel}
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => !post.isExtracted && onSelectChef(postChef)}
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
                          {post.isExtracted
                            ? post.authorName
                            : `${post.authorName} · ${post.authorExperienceYears} yrs exp`}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">{post.city}</p>
                      </div>
                    </div>
                    <h2 className="font-editorial text-base font-semibold text-slate-900 line-clamp-2">
                      {post.title}
                    </h2>
                    <p className="text-xs text-slate-600 line-clamp-2">{post.body}</p>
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

                    {extHref ? (
                      <a
                        href={extHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#C85814] font-semibold hover:text-slate-900"
                      >
                        Open on Instagram
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenPrivateChat(postChef)}
                        className="inline-flex items-center gap-1.5 text-emerald-700 font-semibold hover:text-slate-900 cursor-pointer"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        Private Chat
                      </button>
                    )}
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
              <h3 className="font-editorial text-2xl text-slate-900">Upload Dish Photo or Video</h3>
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
                <span>Select Photo or Cooking Video from Device</span>
              </div>
              <span className="text-xs text-slate-500">Supports JPG, PNG, WebP, MP4, WebM</span>
              <input
                type="file"
                accept="image/*,video/*"
                onChange={(e) => handleFile(e.target.files?.[0])}
                className="hidden"
              />
            </label>

            {imageData && (
              <img src={imageData} alt="Selected preview" className="w-full max-h-52 object-cover rounded-lg" />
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
                placeholder="e.g. Hand-pulled saffron tagliolini plating"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Technique / Caption</span>
              <textarea
                rows={2}
                value={captionBody}
                onChange={(e) => setCaptionBody(e.target.value)}
                placeholder="Share plating notes, temperature, or prep story..."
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
                Publish Media
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
