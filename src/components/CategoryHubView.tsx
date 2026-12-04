import React, { useState } from 'react';
import {
  ArrowBigUp,
  BookOpen,
  Bookmark,
  ChefHat,
  ExternalLink,
  Heart,
  ImagePlus,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  Send,
  X,
} from 'lucide-react';
import { Chef, CommunityGroup, CommunityPost, ExternalFeedMeta } from '../types';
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

interface CategoryHubViewProps {
  mode: 'recipes' | 'books';
  currentChef: Chef;
  chefs: Chef[];
  communities: CommunityGroup[];
  posts: CommunityPost[];
  externalItems: CommunityPost[];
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

export const CategoryHubView: React.FC<CategoryHubViewProps> = ({
  mode,
  currentChef,
  chefs,
  communities,
  posts,
  externalItems,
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
  const isRecipes = mode === 'recipes';
  const targetCategory = isRecipes ? 'Recipe' : 'Book';

  const [search, setSearch] = useState('');
  const [savedOnly, setSavedOnly] = useState(false);
  const [sourceMode, setSourceMode] = useState<'auto' | 'chefs' | 'external'>('auto');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});

  // Create form state
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [imageData, setImageData] = useState('');

  const chefUploadedItems = posts.filter(
    (p) => !p.isExtracted && p.category === targetCategory
  );

  // Automatic fallback: show chef uploads when present, or extract from Allrecipes / Chefest!
  const effectiveSource =
    sourceMode === 'auto'
      ? chefUploadedItems.length > 0
        ? 'chefs'
        : 'external'
      : sourceMode;

  const activeCollection =
    effectiveSource === 'chefs' ? chefUploadedItems : externalItems;

  const items = activeCollection.filter((p) => {
    if (savedOnly && !p.savedByMe) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.title.toLowerCase().includes(q) ||
      p.body.toLowerCase().includes(q) ||
      p.authorName.toLowerCase().includes(q) ||
      p.city.toLowerCase().includes(q)
    );
  });

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;

    const defaultGroup =
      communities.find((c) =>
        isRecipes ? c.slug.includes('recipe') : c.slug.includes('book')
      ) || communities[0];

    onCreatePost({
      id: `${mode}-${Date.now()}`,
      communityId: defaultGroup?.id,
      communityName: defaultGroup?.slug,
      authorId: currentChef.id,
      authorName: currentChef.name,
      authorRole: currentChef.title,
      authorWorkplace: currentChef.currentWorkplace,
      authorExperienceYears: currentChef.experienceYears,
      authorAvatar: currentChef.avatar,
      city: `${currentChef.city}, ${currentChef.country}`,
      category: targetCategory,
      title: title.trim(),
      body: body.trim(),
      image: imageData || undefined,
      timestamp: 'Just now',
      likes: 1,
      likedByMe: true,
      upvotes: 1,
      userVote: 1,
      savedByMe: false,
      comments: [],
    });

    setTitle('');
    setBody('');
    setImageData('');
    setShowCreateModal(false);
    setSourceMode('chefs');
  };

  const sourceSiteUrl = isRecipes
    ? 'https://www.allrecipes.com/recipes-a-z-6735880'
    : 'https://chefest.supritamone.com/';
  const sourceSiteName = isRecipes ? 'Allrecipes A–Z' : 'Chefest Books';

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-7">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814] inline-flex items-center gap-1.5">
            {isRecipes ? <ChefHat className="w-4 h-4" /> : <BookOpen className="w-4 h-4" />}
            {isRecipes
              ? 'Kitchen Recipes & Real Allrecipes Collection'
              : 'Chef Reading List & Chefest Book Archive'}
          </p>
          <h1 className="font-editorial text-4xl text-slate-900 mt-1">
            {isRecipes ? 'Chef Recipes' : 'Culinary Books'} ({items.length})
          </h1>
          <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
            {isRecipes
              ? 'Cook from recipes shared by Chefsbook members, or browse real recipes with their original photography directly from Allrecipes.'
              : 'Explore cookbooks recommended by working chefs alongside live culinary editions from Chefest.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={isSyncingExternal}
            onClick={() => {
              setSourceMode('external');
              onSyncExternal();
            }}
            className="px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingExternal ? 'animate-spin' : ''}`} />
            {isSyncingExternal ? `Syncing ${sourceSiteName}...` : `Sync ${sourceSiteName}`}
          </button>

          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-4 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {isRecipes ? 'Share a Recipe' : 'Share a Culinary Book'}
          </button>
        </div>
      </div>

      {/* Source & Search Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSourceMode('auto')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'auto' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Auto ({chefUploadedItems.length > 0 ? 'Chef Uploads' : sourceSiteName})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('chefs')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'chefs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Chef Uploads ({chefUploadedItems.length})
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('external')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'external' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {sourceSiteName} ({externalItems.length})
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 lg:max-w-lg">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                isRecipes
                  ? 'Search recipe title, ingredients, or chef...'
                  : 'Search book title, author, or topic...'
              }
              className="w-full pl-10 pr-4 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setSavedOnly(false)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                !savedOnly ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setSavedOnly(true)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                savedOnly ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Saved
            </button>
          </div>
        </div>
      </div>

      {/* Connected Source Reference Bar */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-800">
            {isRecipes ? 'Live Allrecipes Source:' : 'Live Book Source:'}
          </span>
          <a
            href={sourceSiteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[#C85814] hover:text-slate-900 font-medium underline underline-offset-4"
          >
            {sourceSiteUrl}
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
        {externalMeta.lastSyncedAt && (
          <span className="text-slate-500 font-mono text-[11px]">
            Updated {new Date(externalMeta.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {externalMeta.error && effectiveSource === 'external' && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
          {externalMeta.error}
        </div>
      )}

      {items.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
          <p className="text-sm text-slate-600">
            {effectiveSource === 'chefs'
              ? `No chefs have shared ${isRecipes ? 'recipes' : 'culinary books'} here yet.`
              : isSyncingExternal
              ? `Loading real ${isRecipes ? 'recipes from Allrecipes' : 'books from Chefest'}...`
              : `No ${isRecipes ? 'recipes' : 'culinary books'} matched this view.`}
          </p>
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
            >
              {isRecipes ? 'Share First Recipe' : 'Share First Book'}
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('external');
                onSyncExternal();
              }}
              className="px-4 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg cursor-pointer"
            >
              Sync {sourceSiteName}
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {items.map((post) => {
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
            const isCommentsOpen = Boolean(openComments[post.id]);
            const extHref = safeExternalUrl(post.externalUrl);

            return (
              <article
                key={post.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
              >
                {post.image && (
                  <div className="aspect-[16/9] bg-slate-100 border-b border-slate-200 overflow-hidden">
                    <ResilientImage
                      src={post.image}
                      alt={post.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                )}

                <div className="p-5 space-y-4 flex-1 flex flex-col justify-between">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => !post.isExtracted && onSelectChef(postChef)}
                        className="flex items-center gap-2.5 text-left min-w-0 cursor-pointer group"
                      >
                        <ResilientImage
                          src={post.authorAvatar}
                          alt={post.authorName}
                          className="w-9 h-9 rounded-full object-cover object-top shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 group-hover:text-[#C85814] truncate">
                            {post.isExtracted
                              ? post.authorName
                              : `${post.authorName} · ${post.authorExperienceYears} yrs exp`}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {post.authorWorkplace} · {post.timestamp}
                          </p>
                        </div>
                      </button>

                      <span className="text-[11px] font-semibold text-[#C85814] shrink-0">
                        {post.sourceLabel || post.category}
                      </span>
                    </div>

                    <h2 className="font-editorial text-xl font-semibold text-slate-900 leading-snug">
                      {post.title}
                    </h2>
                    <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                      {post.body}
                    </p>
                  </div>

                  <div className="space-y-3 pt-3 border-t border-slate-100">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                      <div className="flex items-center gap-4">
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
                            className={`w-4 h-4 ${
                              post.likedByMe ? 'fill-[#E86F24] text-[#E86F24]' : ''
                            }`}
                          />
                          {post.likes}
                        </button>
                        {!post.isExtracted && (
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
                        )}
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
                          {post.savedByMe ? 'Saved' : 'Save'}
                        </button>
                      </div>

                      {extHref ? (
                        <a
                          href={extHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5"
                        >
                          {isRecipes ? 'Open on Allrecipes' : 'Read on Chefest'}
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenPrivateChat(postChef)}
                          className="px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          Chat Chef
                        </button>
                      )}
                    </div>

                    {!post.isExtracted && (isCommentsOpen || post.comments.length > 0) && (
                      <div className="pt-2 border-t border-slate-100 space-y-2">
                        {post.comments.map((c) => (
                          <div key={c.id} className="text-xs bg-slate-50 rounded-lg px-3 py-2">
                            <span className="font-semibold text-slate-900">{c.author}</span>{' '}
                            <span className="text-slate-600">{c.text}</span>
                            <span className="text-slate-400 ml-2">{c.time}</span>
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
                          className="flex gap-2"
                        >
                          <input
                            type="text"
                            value={commentInputs[post.id] || ''}
                            onChange={(e) =>
                              setCommentInputs((prev) => ({ ...prev, [post.id]: e.target.value }))
                            }
                            placeholder="Write a comment..."
                            className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                          />
                          <button
                            type="submit"
                            className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Send className="w-3 h-3" />
                            Reply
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
      )}

      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreateSubmit}
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-editorial text-2xl text-slate-900">
                {isRecipes ? 'Share a Kitchen Recipe' : 'Recommend a Culinary Book'}
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">
                {isRecipes ? 'Recipe Title *' : 'Book Title & Author *'}
              </span>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  isRecipes
                    ? 'e.g. Recipe: Saffron Beurre Blanc & Crispy Sea Bass'
                    : 'e.g. Book: Salt, Fat, Acid, Heat by Samin Nosrat'
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">
                {isRecipes ? 'Ingredients, Ratios & Method *' : 'Why Chefs Should Read It *'}
              </span>
              <textarea
                rows={4}
                required
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={
                  isRecipes
                    ? 'Exact weights in grams, prep temps, and plating method...'
                    : 'Key chapters, techniques, or kitchen lessons...'
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            {imageData && (
              <img
                src={imageData}
                alt="Upload preview"
                className="w-full max-h-48 object-cover rounded-lg"
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg cursor-pointer hover:bg-slate-50">
                <ImagePlus className="w-4 h-4 text-[#E86F24]" />
                {imageData ? 'Photo ready' : 'Upload dish or book photo'}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === 'string') setImageData(reader.result);
                    };
                    reader.readAsDataURL(f);
                  }}
                  className="hidden"
                />
              </label>

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
                >
                  Publish
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
