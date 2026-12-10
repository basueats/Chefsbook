import React, { useEffect, useState } from 'react';
import {
  ArrowBigUp,
  BookOpen,
  Bookmark,
  ChefHat,
  Clock,
  ExternalLink,
  Heart,
  ImagePlus,
  Loader2,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  Send,
  Utensils,
  X,
} from 'lucide-react';
import { Chef, CommunityGroup, CommunityPost, ExternalFeedMeta } from '../types';
import { compressFeedImageForCloud } from '../utils/imageUpload';
import { ResilientImage } from './ResilientImage';

interface EmbeddedRecipeDetail {
  title: string;
  description: string;
  image?: string;
  prepTime?: string;
  cookTime?: string;
  totalTime?: string;
  servings?: string;
  ingredients: string[];
  instructions: string[];
  sourceUrl: string;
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
  const [sourceMode, setSourceMode] = useState<'all' | 'chefs' | 'external'>('all');
  const [visibleCount, setVisibleCount] = useState(24);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});

  // Embedded Reader Modal State (reads full Allrecipes ingredients/steps or full Chefest book right inside the website!)
  const [readerPostId, setReaderPostId] = useState<string | null>(null);
  const [recipeDetail, setRecipeDetail] = useState<EmbeddedRecipeDetail | null>(null);
  const [recipeDetailLoading, setRecipeDetailLoading] = useState(false);
  const [recipeDetailError, setRecipeDetailError] = useState<string | null>(null);

  // Create form state
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [imageData, setImageData] = useState('');

  useEffect(() => {
    setVisibleCount(24);
    setReaderPostId(null);
    setRecipeDetail(null);
    setRecipeDetailError(null);
  }, [mode]);

  const chefUploadedItems = posts.filter(
    (p) => !p.isExtracted && p.category === targetCategory
  );

  // Combine member posts + all 100+ embedded Allrecipes recipes / Chefest books so every item looks like a native post
  const activeCollection =
    sourceMode === 'chefs'
      ? chefUploadedItems
      : sourceMode === 'external'
      ? externalItems
      : [...chefUploadedItems, ...externalItems];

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

  const displayedItems = items.slice(0, visibleCount);
  const readerPost = readerPostId
    ? activeCollection.find((p) => p.id === readerPostId) || null
    : null;

  const openEmbeddedReader = async (post: CommunityPost) => {
    setReaderPostId(post.id);
    setRecipeDetail(null);
    setRecipeDetailError(null);
    if (isRecipes && post.externalUrl && post.externalUrl.includes('allrecipes.com')) {
      setRecipeDetailLoading(true);
      try {
        const res = await fetch(
          `/api/feeds/recipe-detail?url=${encodeURIComponent(post.externalUrl)}`
        );
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const data = (await res.json()) as { detail?: EmbeddedRecipeDetail };
          if (data.detail) {
            setRecipeDetail(data.detail);
          }
        } else {
          setRecipeDetailError(
            'Full step-by-step recipe preview could not load right now — you can open the original Allrecipes page below.'
          );
        }
      } catch {
        setRecipeDetailError(
          'Could not fetch the full ingredients right now — open the original Allrecipes page below.'
        );
      } finally {
        setRecipeDetailLoading(false);
      }
    }
  };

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
    setSourceMode('all');
  };

  const sourceSiteUrl = isRecipes
    ? 'https://www.allrecipes.com/recipes-a-z-6735880'
    : 'https://chefest.supritamone.com/';
  const sourceSiteName = isRecipes ? 'Allrecipes' : 'Chefest Books';

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-7">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <p className="text-sm font-medium text-[#C85814] inline-flex items-center gap-1.5">
            {isRecipes ? <ChefHat className="w-4 h-4" /> : <BookOpen className="w-4 h-4" />}
            {isRecipes
              ? '100% Real Embedded Allrecipes Collection & Chef Posts'
              : '100% Real Embedded Chefest Culinary Library & Chef Books'}
          </p>
          <h1 className="font-editorial text-4xl text-slate-900 mt-1">
            {isRecipes ? 'Chef Recipes' : 'Culinary Books'} ({items.length})
          </h1>
          <p className="text-sm text-slate-600 mt-1.5 max-w-2xl">
            {isRecipes
              ? `Explore ${externalItems.length}+ real Allrecipes dishes with their original photos embedded right here. Click any recipe to read ingredients & steps inside Chefsbook, comment, save, or open the original Allrecipes link.`
              : `Browse ${externalItems.length}+ real culinary books from Chefest with their original covers and descriptions embedded right here. Click any book to read details inside Chefsbook or open on Chefest.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={isSyncingExternal}
            onClick={() => onSyncExternal()}
            className="px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingExternal ? 'animate-spin' : ''}`} />
            {isSyncingExternal ? `Refreshing ${sourceSiteName}...` : `Refresh ${sourceSiteName}`}
          </button>

          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-4 py-2.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {isRecipes ? 'Post a Recipe' : 'Post a Culinary Book'}
          </button>
        </div>
      </div>

      {/* Source & Search Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => {
              setSourceMode('all');
              setVisibleCount(24);
            }}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            All Embedded ({chefUploadedItems.length + externalItems.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceMode('external');
              setVisibleCount(24);
            }}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'external' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {sourceSiteName} ({externalItems.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceMode('chefs');
              setVisibleCount(24);
            }}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              sourceMode === 'chefs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Member Posts ({chefUploadedItems.length})
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 lg:max-w-lg">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setVisibleCount(24);
              }}
              placeholder={
                isRecipes
                  ? 'Search 100+ real Allrecipes dishes, cuisine, or chef...'
                  : 'Search 100+ Chefest culinary books, pastry, garde manger...'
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
            {isRecipes ? 'Original Recipe Source:' : 'Original Book Archive:'}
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
            Updated{' '}
            {new Date(externalMeta.lastSyncedAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        )}
      </div>

      {externalMeta.error &&
        !/unexpected token\s*['"]?<|<!doctype|<html/i.test(externalMeta.error) && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
            {externalMeta.error}
          </div>
        )}

      {displayedItems.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
          <p className="text-sm text-slate-600">
            {sourceMode === 'chefs'
              ? `No members have posted ${isRecipes ? 'recipes' : 'culinary books'} here yet.`
              : isSyncingExternal
              ? `Loading 100+ real ${isRecipes ? 'Allrecipes recipes' : 'Chefest culinary books'}...`
              : `No ${isRecipes ? 'recipes' : 'culinary books'} matched this search.`}
          </p>
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
            >
              {isRecipes ? 'Post First Recipe' : 'Post First Book'}
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('all');
                setSearch('');
                onSyncExternal();
              }}
              className="px-4 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg cursor-pointer"
            >
              Refresh {sourceSiteName}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {displayedItems.map((post) => {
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
                    <button
                      type="button"
                      onClick={() => void openEmbeddedReader(post)}
                      className={`w-full block border-b border-slate-200 overflow-hidden cursor-pointer group ${
                        isRecipes ? 'aspect-[4/3] bg-slate-100' : 'h-64 bg-slate-100/80 p-3 flex items-center justify-center'
                      }`}
                    >
                      <ResilientImage
                        src={post.image}
                        alt={post.title}
                        className={
                          isRecipes
                            ? 'w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300'
                            : 'max-h-full max-w-full object-contain rounded shadow-xs group-hover:scale-[1.02] transition-transform duration-300'
                        }
                      />
                    </button>
                  )}

                  <div className="p-4 sm:p-5 space-y-3.5 flex-1 flex flex-col justify-between">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => !post.isExtracted && onSelectChef(postChef)}
                          className="flex items-center gap-2 text-left min-w-0 cursor-pointer group"
                        >
                          <ResilientImage
                            src={post.authorAvatar}
                            alt={post.authorName}
                            className="w-8 h-8 rounded-full object-cover object-top shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 group-hover:text-[#C85814] truncate">
                              {post.authorName}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {post.authorWorkplace} · {post.timestamp}
                            </p>
                          </div>
                        </button>
                      </div>

                      <h2
                        onClick={() => void openEmbeddedReader(post)}
                        className="font-editorial text-lg font-semibold text-slate-900 leading-snug line-clamp-2 cursor-pointer hover:text-[#C85814]"
                      >
                        {post.title}
                      </h2>
                      <p className="text-xs text-slate-600 leading-relaxed line-clamp-3 whitespace-pre-line">
                        {post.body}
                      </p>
                    </div>

                    <div className="space-y-3 pt-3 border-t border-slate-100">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => void openEmbeddedReader(post)}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {isRecipes ? (
                            <>
                              <Utensils className="w-3.5 h-3.5" />
                              Read Recipe Here
                            </>
                          ) : (
                            <>
                              <BookOpen className="w-3.5 h-3.5" />
                              Read Book Here
                            </>
                          )}
                        </button>

                        {extHref ? (
                          <a
                            href={extHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1"
                          >
                            {isRecipes ? 'Allrecipes' : 'Chefest'}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenPrivateChat(postChef)}
                            className="px-2.5 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                          >
                            Chat Chef
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-4 text-xs text-slate-600 tabular-nums">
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
                          className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                        >
                          <Bookmark
                            className={`w-4 h-4 ${
                              post.savedByMe ? 'fill-slate-900 text-slate-900' : ''
                            }`}
                          />
                          {post.savedByMe ? 'Saved' : 'Save'}
                        </button>
                      </div>

                      {(isCommentsOpen || post.comments.length > 0) && (
                        <div className="pt-2 border-t border-slate-100 space-y-2">
                          {post.comments.map((c) => (
                            <div key={c.id} className="text-xs bg-slate-50 rounded-lg px-2.5 py-1.5">
                              <span className="font-semibold text-slate-900">{c.author}</span>{' '}
                              <span className="text-slate-600">{c.text}</span>
                              <span className="text-slate-400 ml-1.5">{c.time}</span>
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
                              placeholder="Write a kitchen note..."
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

          {visibleCount < items.length && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + 24)}
                className="px-6 py-2.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Load More {isRecipes ? 'Recipes' : 'Books'} (Showing {displayedItems.length} of{' '}
                {items.length})
              </button>
            </div>
          )}
        </>
      )}

      {/* Embedded Full Recipe / Book Reader Modal (read directly inside Chefsbook + external link!) */}
      {readerPost && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-start sm:items-center justify-center p-3 sm:p-6 overflow-y-auto"
          onClick={() => setReaderPostId(null)}
        >
          <div
            className="w-full max-w-3xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 sm:px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[#C85814]">
                  {readerPost.sourceLabel || (isRecipes ? 'Allrecipes' : 'Chefest Culinary Books')}
                </p>
                <h2 className="font-editorial text-xl sm:text-2xl font-semibold text-slate-900 truncate">
                  {recipeDetail?.title || readerPost.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setReaderPostId(null)}
                className="p-2 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer shrink-0"
                aria-label="Close reader"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="max-h-[78vh] overflow-y-auto p-5 sm:p-6 space-y-5">
              {(recipeDetail?.image || readerPost.image) && (
                <div
                  className={
                    isRecipes
                      ? 'aspect-[16/9] rounded-xl overflow-hidden bg-slate-100 border border-slate-200'
                      : 'h-72 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 p-4 flex items-center justify-center'
                  }
                >
                  <ResilientImage
                    src={recipeDetail?.image || readerPost.image || ''}
                    alt={readerPost.title}
                    className={
                      isRecipes
                        ? 'w-full h-full object-cover'
                        : 'max-h-full max-w-full object-contain rounded shadow-sm'
                    }
                  />
                </div>
              )}

              {isRecipes && recipeDetailLoading && (
                <div className="flex items-center gap-2.5 p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700">
                  <Loader2 className="w-4 h-4 animate-spin text-[#E86F24]" />
                  <span>Loading full ingredients and step-by-step method from Allrecipes...</span>
                </div>
              )}

              {isRecipes && recipeDetail ? (
                <div className="space-y-5">
                  {recipeDetail.description && (
                    <p className="text-sm text-slate-700 leading-relaxed">
                      {recipeDetail.description}
                    </p>
                  )}

                  {(recipeDetail.prepTime ||
                    recipeDetail.cookTime ||
                    recipeDetail.totalTime ||
                    recipeDetail.servings) && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {recipeDetail.prepTime && (
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <p className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> Prep
                          </p>
                          <p className="text-xs font-semibold text-slate-900 mt-0.5">
                            {recipeDetail.prepTime}
                          </p>
                        </div>
                      )}
                      {recipeDetail.cookTime && (
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <p className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> Cook
                          </p>
                          <p className="text-xs font-semibold text-slate-900 mt-0.5">
                            {recipeDetail.cookTime}
                          </p>
                        </div>
                      )}
                      {recipeDetail.totalTime && (
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <p className="text-[11px] text-slate-500">Total</p>
                          <p className="text-xs font-semibold text-slate-900 mt-0.5">
                            {recipeDetail.totalTime}
                          </p>
                        </div>
                      )}
                      {recipeDetail.servings && (
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <p className="text-[11px] text-slate-500">Yield</p>
                          <p className="text-xs font-semibold text-slate-900 mt-0.5">
                            {recipeDetail.servings}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {recipeDetail.ingredients.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="font-editorial text-lg font-semibold text-slate-900">
                        Ingredients
                      </h3>
                      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-sm text-slate-700 list-disc pl-5">
                        {recipeDetail.ingredients.map((ing, i) => (
                          <li key={i}>{ing}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {recipeDetail.instructions.length > 0 && (
                    <div className="space-y-2.5">
                      <h3 className="font-editorial text-lg font-semibold text-slate-900">
                        Directions
                      </h3>
                      <ol className="space-y-2.5 text-sm text-slate-700 list-decimal pl-5 leading-relaxed">
                        {recipeDetail.instructions.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                    {readerPost.body}
                  </p>
                  {recipeDetailError && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                      {recipeDetailError}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 sm:px-6 py-4 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => onToggleSavePost(readerPost.id)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Bookmark
                  className={`w-3.5 h-3.5 ${
                    readerPost.savedByMe ? 'fill-slate-900 text-slate-900' : ''
                  }`}
                />
                {readerPost.savedByMe ? 'Saved to Library' : 'Save to Library'}
              </button>

              {safeExternalUrl(readerPost.externalUrl) && (
                <a
                  href={safeExternalUrl(readerPost.externalUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg inline-flex items-center gap-1.5"
                >
                  {isRecipes ? 'Open Full Page on Allrecipes' : 'Open Book on Chefest'}
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>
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
                    ? 'e.g. Saffron Beurre Blanc & Crispy Sea Bass'
                    : 'e.g. Salt, Fat, Acid, Heat by Samin Nosrat'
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
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      const compressed = await compressFeedImageForCloud(f);
                      setImageData(compressed);
                    } catch {
                      const reader = new FileReader();
                      reader.onload = () => {
                        if (typeof reader.result === 'string') setImageData(reader.result);
                      };
                      reader.readAsDataURL(f);
                    }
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
