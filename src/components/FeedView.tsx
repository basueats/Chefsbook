import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowBigDown,
  ArrowBigUp,
  BookOpen,
  Bookmark,
  Briefcase,
  Check,
  CheckCircle2,
  ChefHat,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  Flame,
  Globe,
  Heart,
  Home,
  ImagePlus,
  Images,
  Link2,
  MessageCircle,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Share2,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  Chef,
  ChefReactionType,
  ChefStory,
  CommunityGroup,
  CommunityPost,
  CulinaryJob,
  LiveJobsSyncMeta,
  NavSection,
  PostCategory,
} from '../types';
import { ASSETS, autoClassifyPost } from '../data/seedData';
import { compressFeedImageForCloud, extractVideoMetadataAndThumbnail } from '../utils/imageUpload';
import { formatStoryTimeRemaining, isChefOnlineOnWebsite, STORY_TTL_MS } from '../utils/presence';
import { ResilientImage } from './ResilientImage';
import { SmartVideo } from './SmartVideo';

function safeExternalUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const candidate =
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (!parsed.hostname || !parsed.hostname.includes('.')) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

function getLinkHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl;
  }
}

const RICH_TOKEN_REGEX =
  /((?:https?:\/\/|www\.)[^\s<>()]+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;

function renderRichPostText(text: string): React.ReactNode {
  if (!text) return null;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let keyIdx = 0;
  RICH_TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = RICH_TOKEN_REGEX.exec(text)) !== null) {
    const rawMatch = match[0];
    const start = match.index;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }

    // Trim trailing sentence punctuation so links open cleanly
    let cleanToken = rawMatch;
    let trailing = '';
    while (cleanToken.length > 0 && /[.,;:!?)]$/.test(cleanToken)) {
      trailing = cleanToken.slice(-1) + trailing;
      cleanToken = cleanToken.slice(0, -1);
    }

    if (cleanToken.includes('@') && !cleanToken.startsWith('http') && !cleanToken.startsWith('www.')) {
      nodes.push(
        <a
          key={`mail-${keyIdx++}`}
          href={`mailto:${cleanToken}`}
          onClick={(e) => e.stopPropagation()}
          className="text-[#0A66C2] hover:underline font-medium break-all"
        >
          {cleanToken}
        </a>
      );
    } else {
      const safeHref = safeExternalUrl(cleanToken);
      if (safeHref) {
        nodes.push(
          <a
            key={`lnk-${keyIdx++}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="text-[#0A66C2] hover:underline font-medium break-all"
          >
            {cleanToken}
          </a>
        );
      } else {
        nodes.push(cleanToken);
      }
    }

    if (trailing) {
      nodes.push(trailing);
    }
    lastIndex = start + rawMatch.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function safeAllowedEmbedUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname;
    if ((host === 'www.linkedin.com' || host === 'linkedin.com') && path.startsWith('/embed/')) {
      return parsed.href;
    }
    if ((host === 'www.instagram.com' || host === 'instagram.com') && path.includes('/embed')) {
      return parsed.href;
    }
    if (
      (host === 'www.youtube.com' || host === 'www.youtube-nocookie.com') &&
      path.startsWith('/embed/')
    ) {
      return parsed.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const PostImpressionObserver: React.FC<{ postId: string; onViewPost: (postId: string) => void }> = ({
  postId,
  onViewPost,
}) => {
  const ref = useRef<HTMLSpanElement | null>(null);
  const triggeredRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || triggeredRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !triggeredRef.current) {
          triggeredRef.current = true;
          onViewPost(postId);
          observer.disconnect();
        }
      },
      { threshold: 0.4 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [postId, onViewPost]);

  return <span ref={ref} className="sr-only" aria-hidden="true" />;
};

const CHEF_REACTIONS: Array<{ type: ChefReactionType; emoji: string; label: string }> = [
  { type: 'like', emoji: '❤️', label: 'Like' },
  { type: 'fire', emoji: '🔥', label: 'Fire' },
  { type: 'chef', emoji: '👨‍🍳', label: "Chef's Kiss" },
  { type: 'clap', emoji: '👏', label: 'Bravo' },
  { type: 'yum', emoji: '😋', label: 'Tasty' },
];

export interface FeedFilterState {
  category: 'All' | 'Saved' | PostCategory;
  communityId: string;
  sort: 'algorithm' | 'friends' | 'new' | 'top';
  q: string;
}

interface FeedViewProps {
  currentChef: Chef;
  chefs: Chef[];
  followingIds: string[];
  communities: CommunityGroup[];
  stories: ChefStory[];
  posts: CommunityPost[];
  totalAllPosts: number;
  totalFilteredPosts: number;
  hasMorePosts: boolean;
  feedLoading: boolean;
  categoryCounts: Record<string, number>;
  communityCounts: Record<string, number>;
  feedFilter: FeedFilterState;
  onChangeFeedFilter: (next: Partial<FeedFilterState>) => void;
  onLoadMorePosts: () => void;
  jobs: CulinaryJob[];
  liveSyncMeta: LiveJobsSyncMeta;
  onSyncLiveJobs: (region?: string) => void;
  onNavigate: (section: NavSection) => void;
  onSelectChef: (chef: Chef) => void;
  onToggleFollowChef: (chef: Chef) => void;
  onOpenPrivateChat: (chef: Chef) => void;
  onCreatePost: (post: CommunityPost) => Promise<{ ok: boolean; error?: string } | void> | void;
  onUpdatePost?: (
    postId: string,
    updates: {
      title: string;
      body: string;
      category: CommunityPost['category'];
      communityId?: string;
      communityName?: string;
      externalUrl?: string | null;
      image?: string | null;
      video?: string | null;
    }
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onDeletePost?: (postId: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  canAdminModerate?: boolean;
  onCreateStory: (story: ChefStory) => Promise<{ ok: boolean; error?: string } | void> | void;
  onUploadVideo?: (
    file: File,
    durationSec: number,
    context: 'feed' | 'story'
  ) => Promise<{ videoUrl?: string; error?: string }>;
  onDeleteStory?: (storyId: string) => void;
  onToggleLikeStory?: (storyId: string) => void;
  onAddStoryComment?: (storyId: string, text: string) => void;
  onViewStory?: (storyId: string) => void;
  onCreateJobFromPost?: (job: CulinaryJob) => void;
  onVotePost: (postId: string, dir: 1 | -1) => void;
  onToggleLikePost: (postId: string) => void;
  onReactPost?: (postId: string, reaction: ChefReactionType) => void;
  onSharePost?: (postId: string) => void;
  onToggleSavePost: (postId: string) => void;
  onAddComment: (postId: string, author: string, text: string) => void;
  onViewPost: (postId: string) => void;
  onCreateCommunity: (group: CommunityGroup) => void;
  onToggleJoinCommunity: (groupId: string) => void;
  totalChefsCount?: number;
  openCreateGroupSignal?: number;
  openCreatePostSignal?: number;
  reels?: CommunityPost[];
  pendingNewPostsCount?: number;
  onRefreshFeedNow?: () => void;
  isRefreshingFeed?: boolean;
  focusedPostId?: string | null;
}

export const FeedView: React.FC<FeedViewProps> = ({
  currentChef,
  chefs,
  followingIds,
  communities,
  stories,
  posts,
  totalAllPosts,
  totalFilteredPosts,
  hasMorePosts,
  feedLoading,
  communityCounts,
  feedFilter,
  onChangeFeedFilter,
  onLoadMorePosts,
  jobs,
  liveSyncMeta,
  onSyncLiveJobs,
  onNavigate,
  onSelectChef,
  onToggleFollowChef,
  onOpenPrivateChat,
  onCreatePost,
  onUpdatePost,
  onDeletePost,
  canAdminModerate = false,
  onCreateStory,
  onUploadVideo,
  onDeleteStory,
  onToggleLikeStory,
  onAddStoryComment,
  onViewStory,
  onCreateJobFromPost,
  onVotePost,
  onToggleLikePost,
  onReactPost,
  onSharePost,
  onToggleSavePost,
  onAddComment,
  onViewPost,
  onCreateCommunity,
  onToggleJoinCommunity,
  totalChefsCount,
  openCreateGroupSignal,
  openCreatePostSignal,
  reels = [],
  pendingNewPostsCount = 0,
  onRefreshFeedNow,
  isRefreshingFeed = false,
  focusedPostId = null,
}) => {
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});
  const [playingEmbedIds, setPlayingEmbedIds] = useState<Record<string, boolean>>({});
  const [expandedSocialEmbeds, setExpandedSocialEmbeds] = useState<Record<string, boolean>>({});
  const [openReactionPickerId, setOpenReactionPickerId] = useState<string | null>(null);
  const [openShareMenuId, setOpenShareMenuId] = useState<string | null>(null);
  const [openPostMenuId, setOpenPostMenuId] = useState<string | null>(null);
  const [editingPost, setEditingPost] = useState<CommunityPost | null>(null);
  const [deletingPost, setDeletingPost] = useState<CommunityPost | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [doubleTapHeartId, setDoubleTapHeartId] = useState<string | null>(null);
  const lastTapRef = useRef<Record<string, number>>({});
  const [railReelIndex, setRailReelIndex] = useState(0);
  const [railReelComment, setRailReelComment] = useState('');
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

  const selectedCommunityId = feedFilter.communityId;
  const activeRailReel = reels[railReelIndex] || reels[0] || null;

  const suggestedChefsToFollow = chefs
    .filter((c) => c.id !== currentChef.id && !followingIds.includes(c.id))
    .slice(0, 10);

  const appOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://chefsbook.app';

  const copyTextWithFeedback = async (text: string, key: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((curr) => (curr === key ? null : curr)), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleViralShareTrigger = async (post: CommunityPost) => {
    const shareUrl = `${appOrigin}/?post=${encodeURIComponent(post.id)}`;
    const shareText = `${post.title} — shared by ${post.authorName} on Chefsbook. Join chefs & kitchens worldwide!`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: post.title, text: shareText, url: shareUrl });
        onSharePost?.(post.id);
        return;
      } catch {
        // User dismissed or unsupported context — fall back to crisp inline share menu
      }
    }
    setOpenShareMenuId((prev) => (prev === post.id ? null : post.id));
  };

  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !hasMorePosts || feedLoading) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadMorePosts();
        }
      },
      { rootMargin: '240px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMorePosts, feedLoading, onLoadMorePosts]);

  useEffect(() => {
    if (!focusedPostId || typeof document === 'undefined') return;
    const timer = window.setTimeout(() => {
      const targetEl = document.getElementById(`feed-post-${focusedPostId}`);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusedPostId, posts.length]);

  // Facebook-style Create Post Modal state
  const [showComposerModal, setShowComposerModal] = useState(false);
  const [composerMode, setComposerMode] = useState<'Auto' | PostCategory>('Auto');
  const [composerCommunityId, setComposerCommunityId] = useState<string>(communities[0]?.id || '');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [imageData, setImageData] = useState('');
  const [videoData, setVideoData] = useState('');
  const [videoPosterData, setVideoPosterData] = useState('');
  const [mediaProcessing, setMediaProcessing] = useState(false);
  const [postSubmitting, setPostSubmitting] = useState(false);
  const [composerError, setComposerError] = useState('');
  const [shareToStoryAlso, setShareToStoryAlso] = useState(false);
  const [jobAdUrl, setJobAdUrl] = useState('');
  const [showJobLinkInput, setShowJobLinkInput] = useState(false);

  // Stories State (store ID so live likes, comments & admin boosts update in real time)
  const [activeStoryId, setActiveStoryId] = useState<string | null>(null);
  const [storyCommentInput, setStoryCommentInput] = useState('');
  const [storyCommentsOpen, setStoryCommentsOpen] = useState(false);
  const [storyPaused, setStoryPaused] = useState(false);
  const [storyInputFocused, setStoryInputFocused] = useState(false);
  const [storyProgressPct, setStoryProgressPct] = useState(0);
  const [storyHeartBurst, setStoryHeartBurst] = useState(false);
  const storyCommentInputRef = useRef<HTMLInputElement | null>(null);
  const lastStoryTapRef = useRef<number>(0);
  const [showCreateStoryModal, setShowCreateStoryModal] = useState(false);
  const [storyTitle, setStoryTitle] = useState('');
  const [storyImage, setStoryImage] = useState('');
  const [storyVideo, setStoryVideo] = useState('');
  const [storyProcessing, setStoryProcessing] = useState(false);
  const [storySubmitting, setStorySubmitting] = useState(false);
  const [storyError, setStoryError] = useState('');

  const activeStoryIndex = activeStoryId
    ? stories.findIndex((s) => s.id === activeStoryId)
    : -1;
  const activeStory = activeStoryIndex >= 0 ? stories[activeStoryIndex] : null;

  const openStoryViewer = (story: ChefStory, opts?: { openComments?: boolean }) => {
    setActiveStoryId(story.id);
    setStoryCommentInput('');
    setStoryCommentsOpen(Boolean(opts?.openComments));
    setStoryPaused(false);
    setStoryProgressPct(0);
    onViewStory?.(story.id);
    if (opts?.openComments) {
      window.setTimeout(() => {
        storyCommentInputRef.current?.focus();
      }, 80);
    }
  };

  const goToStoryByIndex = (idx: number) => {
    if (idx < 0 || idx >= stories.length) {
      setActiveStoryId(null);
      setStoryCommentsOpen(false);
      setStoryProgressPct(0);
      return;
    }
    const target = stories[idx];
    setActiveStoryId(target.id);
    setStoryProgressPct(0);
    setStoryPaused(false);
    onViewStory?.(target.id);
  };

  // Facebook/Instagram Story segmented auto-advance progress bar
  useEffect(() => {
    if (!activeStory) return;
    if (activeStory.mediaVideo) {
      setStoryProgressPct(0);
      return;
    }
    setStoryProgressPct(0);
  }, [activeStory?.id, activeStory?.mediaVideo]);

  useEffect(() => {
    if (!activeStory || activeStory.mediaVideo) return;
    if (storyPaused || storyCommentsOpen || storyInputFocused) return;

    const DURATION_MS = 6500;
    let lastTick = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = now - lastTick;
      lastTick = now;
      setStoryProgressPct((prev) => {
        const next = prev + (dt / DURATION_MS) * 100;
        if (next >= 100) {
          return 100;
        }
        return next;
      });
    }, 50);

    return () => window.clearInterval(timer);
  }, [activeStory, storyPaused, storyCommentsOpen, storyInputFocused]);

  useEffect(() => {
    if (!activeStory || activeStory.mediaVideo) return;
    if (storyProgressPct >= 100) {
      goToStoryByIndex(activeStoryIndex + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storyProgressPct, activeStory?.id, activeStory?.mediaVideo, activeStoryIndex]);

  // Create Community Modal State
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupCat, setGroupCat] = useState('Recipes & Technique');
  const [groupDesc, setGroupDesc] = useState('');
  const [groupCover, setGroupCover] = useState('');

  useEffect(() => {
    if (openCreateGroupSignal && openCreateGroupSignal > 0) {
      setShowCreateGroup(true);
    }
  }, [openCreateGroupSignal]);

  useEffect(() => {
    if (openCreatePostSignal && openCreatePostSignal > 0) {
      setComposerMode('Auto');
      setShowComposerModal(true);
    }
  }, [openCreatePostSignal]);

  const handleMobileDoubleTapLike = (post: CommunityPost) => {
    const now = Date.now();
    const prev = lastTapRef.current[post.id] || 0;
    lastTapRef.current[post.id] = now;
    if (now - prev < 320) {
      if (!post.likedByMe) {
        onToggleLikePost(post.id);
      }
      setDoubleTapHeartId(post.id);
      window.setTimeout(() => {
        setDoubleTapHeartId((cur) => (cur === post.id ? null : cur));
      }, 650);
    }
  };

  const firstName = currentChef.name.split(' ')[0] || currentChef.name;

  const detectedCategory = autoClassifyPost({
    title,
    body,
    hasVideo: Boolean(videoData),
    hasImage: Boolean(imageData),
    hasJobUrl: Boolean(jobAdUrl.trim()),
    selectedMode: composerMode,
  });

  const resetComposerForm = () => {
    setEditingPost(null);
    setTitle('');
    setBody('');
    setImageData('');
    setVideoData('');
    setVideoPosterData('');
    setComposerError('');
    setShareToStoryAlso(false);
    setJobAdUrl('');
    setShowJobLinkInput(false);
    setComposerMode('Auto');
  };

  const openComposerWithPreset = (preset: 'Auto' | PostCategory, enableJobLink = false) => {
    resetComposerForm();
    setComposerMode(preset);
    setShowJobLinkInput(enableJobLink || preset === 'Job Posting');
    setShowComposerModal(true);
  };

  const openEditPostModal = (post: CommunityPost) => {
    setOpenPostMenuId(null);
    setEditingPost(post);
    setComposerMode(post.category);
    setComposerCommunityId(post.communityId || communities[0]?.id || '');
    setTitle(post.title);
    setBody(post.body);
    setImageData(post.image || '');
    setVideoData(post.video || '');
    setVideoPosterData('');
    setJobAdUrl(post.externalUrl || '');
    setShowJobLinkInput(Boolean(post.externalUrl) || post.category === 'Job Posting');
    setShareToStoryAlso(false);
    setComposerError('');
    setShowComposerModal(true);
  };

  const handleConfirmDeletePost = async () => {
    if (!deletingPost || !onDeletePost || deleteSubmitting) return;
    setDeleteError('');
    setDeleteSubmitting(true);
    try {
      const result = await onDeletePost(deletingPost.id);
      if (result && result.ok === false) {
        setDeleteError(result.error || 'Could not delete this post.');
        return;
      }
      setDeletingPost(null);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const handleMediaFile = async (file: File | undefined) => {
    if (!file) return;
    setComposerError('');
    setMediaProcessing(true);
    try {
      if (file.type.startsWith('video/')) {
        const { thumbnailDataUrl, durationSec } = await extractVideoMetadataAndThumbnail(file).catch(
          () => ({ thumbnailDataUrl: null, durationSec: 15 })
        );
        if (onUploadVideo) {
          const uploaded = await onUploadVideo(file, durationSec, 'feed');
          if (uploaded.videoUrl) {
            setVideoData(uploaded.videoUrl);
            setImageData('');
            setVideoPosterData(thumbnailDataUrl || '');
          } else {
            setComposerError(uploaded.error || 'Could not upload video. Please choose a shorter clip.');
          }
        } else if (file.size <= 2_800_000) {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () =>
              typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Read failed'));
            reader.onerror = () => reject(new Error('Read failed'));
            reader.readAsDataURL(file);
          });
          setVideoData(dataUrl);
          setImageData('');
          setVideoPosterData(thumbnailDataUrl || '');
        } else {
          setComposerError('Video is too large. Please select a clip under 3 MB.');
        }
        return;
      }

      const compressed = await compressFeedImageForCloud(file);
      if (!compressed || compressed.length > 650_000) {
        setComposerError('Image is too large after compression. Please pick a smaller photo.');
        return;
      }
      setImageData(compressed);
      setVideoData('');
      setVideoPosterData('');
    } catch (err) {
      setComposerError(
        err instanceof Error ? err.message : 'Could not process selected photo or video.'
      );
    } finally {
      setMediaProcessing(false);
    }
  };

  const handlePublishPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim() || postSubmitting || mediaProcessing) return;
    setComposerError('');
    setPostSubmitting(true);

    const chosenGroup = communities.find((g) => g.id === composerCommunityId);
    const finalCategory = detectedCategory;
    const rawLinkTrimmed = jobAdUrl.trim();
    const validLink = rawLinkTrimmed ? safeExternalUrl(rawLinkTrimmed) : undefined;
    if (rawLinkTrimmed && !validLink) {
      setComposerError('Please enter a valid website link (e.g. https://example.com).');
      setPostSubmitting(false);
      return;
    }
    const nowMs = Date.now();

    try {
      if (editingPost && onUpdatePost) {
        const result = await onUpdatePost(editingPost.id, {
          title: title.trim(),
          body: body.trim(),
          category: finalCategory,
          communityId: chosenGroup?.id,
          communityName: chosenGroup?.slug,
          externalUrl: validLink ?? null,
          image: imageData ? imageData : null,
          video: videoData ? videoData : null,
        });
        if (result && result.ok === false) {
          setComposerError(result.error || 'Could not save changes to your post.');
          return;
        }
        resetComposerForm();
        setShowComposerModal(false);
        return;
      }

      const result = await onCreatePost({
        id: `post-${nowMs}`,
        communityId: chosenGroup?.id,
        communityName: chosenGroup?.slug,
        authorId: currentChef.id,
        authorName: currentChef.name,
        authorRole: currentChef.title,
        authorWorkplace: currentChef.currentWorkplace,
        authorExperienceYears: currentChef.experienceYears,
        authorAvatar: currentChef.avatar,
        city: `${currentChef.city}, ${currentChef.country}`,
        category: finalCategory,
        title: title.trim(),
        body: body.trim(),
        image: imageData || undefined,
        video: videoData || undefined,
        externalUrl: validLink,
        isUserPost: true,
        timestamp: 'Just now',
        likes: 1,
        likedByMe: true,
        upvotes: 1,
        userVote: 1,
        savedByMe: false,
        comments: [],
      });

      if (result && result.ok === false) {
        setComposerError(result.error || 'Could not publish your post. Please try again.');
        return;
      }

      if (shareToStoryAlso && (imageData || videoData)) {
        await onCreateStory({
          id: `story-${nowMs}`,
          chefId: currentChef.id,
          chefName: currentChef.name,
          chefAvatar: currentChef.avatar,
          chefWorkplace: currentChef.currentWorkplace,
          title: title.trim(),
          mediaImage: imageData || videoPosterData || ASSETS.dishFeast,
          mediaVideo: videoData || undefined,
          timeAgo: 'Just now',
          createdAtMs: nowMs,
          expiresAtMs: nowMs + STORY_TTL_MS,
        });
      }

      if (finalCategory === 'Job Posting' && validLink && onCreateJobFromPost) {
        onCreateJobFromPost({
          id: `JOB-${Math.floor(400 + Math.random() * 590)}`,
          title: title.trim(),
          organization: currentChef.currentWorkplace,
          city: currentChef.city,
          country: currentChef.country,
          employmentType: 'Full-Time',
          cuisineFocus: currentChef.cuisines[0] || 'Culinary',
          salaryRangeUsd: 'Competitive package',
          postedDate: 'Just now',
          applicantsCount: 0,
          status: 'Open',
          description: body.trim(),
          requirements: ['Shared via Chef Feed', 'Open original ad link to apply'],
          originalAdUrl: validLink,
          sourcePlatform: 'Chef Network Post',
        });
      }

      resetComposerForm();
      setShowComposerModal(false);
      onChangeFeedFilter({ category: 'All', communityId: 'all', q: '' });
    } finally {
      setPostSubmitting(false);
    }
  };

  const handleCreateStorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!storyTitle.trim() || (!storyImage && !storyVideo) || storySubmitting || storyProcessing) return;
    setStoryError('');
    setStorySubmitting(true);
    const nowMs = Date.now();
    try {
      const result = await onCreateStory({
        id: `story-${nowMs}`,
        chefId: currentChef.id,
        chefName: currentChef.name,
        chefAvatar: currentChef.avatar,
        chefWorkplace: currentChef.currentWorkplace,
        title: storyTitle.trim(),
        mediaImage: storyImage || ASSETS.dishFeast,
        mediaVideo: storyVideo || undefined,
        timeAgo: 'Just now',
        createdAtMs: nowMs,
        expiresAtMs: nowMs + STORY_TTL_MS,
      });
      if (result && result.ok === false) {
        setStoryError(result.error || 'Could not upload story. Please try again.');
        return;
      }
      setStoryTitle('');
      setStoryImage('');
      setStoryVideo('');
      setStoryError('');
      setShowCreateStoryModal(false);
    } finally {
      setStorySubmitting(false);
    }
  };

  const handleCreateGroupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim() || !groupDesc.trim()) return;
    const slug = groupName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const id = `grp-${Date.now()}`;
    onCreateCommunity({
      id,
      name: groupName.trim(),
      slug: `c/${slug || 'chefs'}`,
      description: groupDesc.trim(),
      category: groupCat,
      creatorName: currentChef.name,
      memberCount: 1,
      joined: true,
      coverImage: groupCover || ASSETS.dishFeast,
    });
    setGroupName('');
    setGroupDesc('');
    setGroupCover('');
    setShowCreateGroup(false);
    onChangeFeedFilter({ communityId: id });
  };

  const filteredPosts = posts;

  return (
    <main className="max-w-7xl mx-auto px-0 sm:px-6 lg:px-8 pt-0 pb-6 lg:py-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 lg:gap-6 items-start">
        {/* LEFT COLUMN: Desktop Sidebar (on mobile & tablet these two cards live in the side hamburger drawer) */}
        <aside className="hidden lg:block lg:col-span-3 space-y-5 lg:sticky lg:top-20 lg:self-start lg:max-h-[calc(100vh-5.75rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-1 sidebar-scroll">
          {/* Logged-in Chef Shortcut */}
          <div className="bg-white border border-slate-200 rounded-xl p-2 space-y-0.5">
            <button
              type="button"
              onClick={() => onSelectChef(currentChef)}
              className="w-full flex items-center gap-3 p-2.5 rounded-lg hover:bg-slate-100 text-left transition-colors cursor-pointer"
            >
              <ResilientImage
                src={currentChef.avatar}
                alt={currentChef.name}
                className="w-9 h-9 rounded-full object-cover object-top shrink-0"
              />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">{currentChef.name}</p>
                <p className="text-[11px] text-slate-500 truncate">
                  {currentChef.currentWorkplace}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onChangeFeedFilter({ category: 'All' })}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <Home className="w-4 h-4 text-[#E86F24] shrink-0" />
              <span>Chef Feed Overview</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('reels')}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <Clapperboard className="w-4 h-4 text-[#E86F24] shrink-0" />
              <span>Chef Reels</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('media')}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <Images className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Photos &amp; Videos</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('recipes')}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <ChefHat className="w-4 h-4 text-[#C85814] shrink-0" />
              <span>Recipes</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('books')}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <BookOpen className="w-4 h-4 text-amber-700 shrink-0" />
              <span>Culinary Books</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('jobs')}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <Briefcase className="w-4 h-4 text-sky-700 shrink-0" />
              <span>Culinary Jobs</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('chefs')}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <Users className="w-4 h-4 text-slate-700 shrink-0" />
              <span>Chefs Directory</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('messages')}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg hover:bg-slate-100 text-sm font-medium text-slate-800 cursor-pointer"
            >
              <MessageCircle className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Private Messages</span>
            </button>
          </div>

          {/* Communities Shortcuts */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-slate-500">Your Chef Communities</h2>
              <button
                type="button"
                onClick={() => setShowCreateGroup(true)}
                className="text-xs font-semibold text-[#C85814] hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Create
              </button>
            </div>

            <div className="space-y-1">
              <button
                type="button"
                onClick={() => onChangeFeedFilter({ communityId: 'all' })}
                className={`w-full text-left px-3 py-2 rounded-lg text-xs font-medium cursor-pointer tabular-nums ${
                  selectedCommunityId === 'all'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                All Communities ({totalAllPosts})
              </button>
              {communities.map((g) => {
                const postTotal = communityCounts[g.id];
                return (
                  <div
                    key={g.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg ${
                      selectedCommunityId === g.id ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onChangeFeedFilter({ communityId: g.id })}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <p className="font-mono text-xs font-semibold truncate">{g.slug}</p>
                      <p
                        className={`text-[11px] truncate tabular-nums ${
                          selectedCommunityId === g.id ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {g.memberCount.toLocaleString()} chefs
                        {typeof postTotal === 'number' ? ` · ${postTotal} posts` : ''}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleJoinCommunity(g.id)}
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded cursor-pointer shrink-0 ${
                        g.joined
                          ? selectedCommunityId === g.id
                            ? 'bg-slate-700 text-white'
                            : 'bg-slate-100 text-slate-700'
                          : 'bg-[#E86F24] text-white'
                      }`}
                    >
                      {g.joined ? 'Joined' : 'Join'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>

        {/* CENTER COLUMN: Instagram Mobile Feed (< lg) + Editorial Multi-Column Feed (>= lg) */}
        <section className="lg:col-span-6 space-y-0 lg:space-y-5 min-w-0">
          {/* MOBILE INSTAGRAM STORIES TRAY (< lg) */}
          <div className="lg:hidden bg-white border-b border-slate-200 px-3 py-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-900">Chef Stories</span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-500">24h · Like &amp; Comment</span>
                {onRefreshFeedNow && (
                  <button
                    type="button"
                    onClick={onRefreshFeedNow}
                    disabled={isRefreshingFeed}
                    aria-label="Refresh stories"
                    title="Refresh stories and feed"
                    className="p-1 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingFeed ? 'animate-spin text-[#E86F24]' : ''}`} />
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-start gap-3 overflow-x-auto no-scrollbar">
              {/* Your Story Circle */}
              <button
                type="button"
                onClick={() => setShowCreateStoryModal(true)}
                className="flex flex-col items-center gap-1.5 w-[72px] shrink-0 cursor-pointer"
              >
                <div className="relative w-[64px] h-[64px] rounded-full p-[2px] border border-slate-200 bg-white">
                  <ResilientImage
                    src={currentChef.avatar}
                    alt={currentChef.name}
                    className="w-full h-full rounded-full object-cover object-top"
                  />
                  <span className="absolute bottom-0 right-0 w-5 h-5 rounded-full bg-[#0095F6] text-white flex items-center justify-center ring-2 ring-white">
                    <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                  </span>
                </div>
                <span className="text-[11px] text-slate-600 truncate w-full text-center">
                  Your story
                </span>
              </button>

              {stories.map((story) => {
                const storyChef = chefs.find((c) => c.id === story.chefId);
                const isStoryChefOnline = isChefOnlineOnWebsite(storyChef);
                const storyLikes = story.likes || 0;
                const storyCommentsCount = story.comments?.length || 0;
                return (
                  <div
                    key={story.id}
                    className="flex flex-col items-center gap-1 w-[78px] shrink-0"
                  >
                    <button
                      type="button"
                      onClick={() => openStoryViewer(story)}
                      className="flex flex-col items-center gap-1.5 w-full cursor-pointer"
                    >
                      <div
                        className={`relative w-[64px] h-[64px] rounded-full p-[2.5px] ${
                          story.isBoosted
                            ? 'bg-gradient-to-tr from-amber-400 via-[#E86F24] to-rose-500'
                            : 'bg-gradient-to-tr from-[#FCAF45] via-[#E86F24] to-[#C13584]'
                        }`}
                      >
                        <div className="w-full h-full rounded-full p-[2px] bg-white">
                          <ResilientImage
                            src={story.chefAvatar}
                            alt={story.chefName}
                            className="w-full h-full rounded-full object-cover object-top"
                          />
                        </div>
                        {story.isBoosted && (
                          <span
                            className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-amber-500 text-white flex items-center justify-center ring-2 ring-white"
                            title="Boosted Story"
                          >
                            <Sparkles className="w-2.5 h-2.5" />
                          </span>
                        )}
                        {isStoryChefOnline && (
                          <span
                            className="absolute bottom-0 right-0 w-3.5 h-3.5 rounded-full bg-emerald-500 ring-2 ring-white"
                            title="Online now"
                            aria-label="Online now"
                          />
                        )}
                      </div>
                      <span className="text-[11px] font-medium text-slate-800 truncate w-full text-center">
                        {story.chefName.split(' ')[0]}
                      </span>
                    </button>

                    <div className="flex items-center justify-center gap-2 w-full">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleLikeStory?.(story.id);
                        }}
                        aria-label={`Like ${story.chefName} story`}
                        className={`inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded cursor-pointer tabular-nums ${
                          story.likedByMe
                            ? 'text-rose-600 bg-rose-50'
                            : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        <Heart
                          className={`w-3 h-3 ${
                            story.likedByMe ? 'fill-rose-500 text-rose-500' : 'text-slate-500'
                          }`}
                        />
                        <span>{storyLikes}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openStoryViewer(story, { openComments: true });
                        }}
                        aria-label={`Comment on ${story.chefName} story`}
                        className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100 px-1.5 py-0.5 rounded cursor-pointer tabular-nums"
                      >
                        <MessageCircle className="w-3 h-3 text-slate-500" />
                        <span>{storyCommentsCount}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Sleek visual auto-refresh progress bar (zero tab or status-text clutter) */}
          {isRefreshingFeed && (
            <div className="h-1 w-full bg-orange-100/80 overflow-hidden lg:rounded-full" aria-hidden="true">
              <div className="h-full w-1/2 bg-[#E86F24] animate-pulse rounded-full" />
            </div>
          )}

          {/* 1. DESKTOP Compact "What's on your mind?" Composer Bar (>= lg) */}
          <div className="hidden lg:block bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onSelectChef(currentChef)}
                className="shrink-0 cursor-pointer"
              >
                <ResilientImage
                  src={currentChef.avatar}
                  alt={currentChef.name}
                  className="w-10 h-10 rounded-full object-cover object-top"
                />
              </button>
              <button
                type="button"
                onClick={() => openComposerWithPreset('Auto')}
                className="flex-1 min-w-0 min-h-[42px] text-left px-4 py-2 rounded-full bg-slate-100 hover:bg-slate-200/80 text-sm text-slate-600 transition-colors cursor-pointer truncate"
              >
                What&apos;s on your mind, Chef {firstName}? Share a recipe, book, photo, video, or job...
              </button>
            </div>

            <div className="pt-2.5 border-t border-slate-100 grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => openComposerWithPreset('Cooking Video')}
                className="min-w-0 min-h-[44px] flex items-center justify-center gap-2 py-2 px-2.5 rounded-lg hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer overflow-hidden"
              >
                <Video className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="truncate">Cooking Video</span>
              </button>
              <button
                type="button"
                onClick={() => openComposerWithPreset('Photo')}
                className="min-w-0 min-h-[44px] flex items-center justify-center gap-2 py-2 px-2.5 rounded-lg hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer overflow-hidden"
              >
                <ImagePlus className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="truncate">Photo / Dish</span>
              </button>
              <button
                type="button"
                onClick={() => openComposerWithPreset('Auto')}
                className="min-w-0 min-h-[44px] flex items-center justify-center gap-2 py-2 px-2.5 rounded-lg hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer overflow-hidden"
              >
                <Clapperboard className="w-4 h-4 text-[#E86F24] shrink-0" />
                <span className="truncate">Recipe / Book / Job</span>
              </button>
            </div>
          </div>

          {/* 2. DESKTOP Chef Kitchen Stories Strip (>= lg) */}
          <div className="hidden lg:block space-y-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-xs font-semibold text-slate-800">Chef Stories · 24h</span>
              {onRefreshFeedNow && (
                <button
                  type="button"
                  onClick={onRefreshFeedNow}
                  disabled={isRefreshingFeed}
                  aria-label="Refresh stories"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isRefreshingFeed ? 'animate-spin text-[#E86F24]' : ''}`} />
                  <span>{isRefreshingFeed ? 'Refreshing' : 'Refresh Stories'}</span>
                </button>
              )}
            </div>
            <div className="flex items-stretch gap-2.5 overflow-x-auto pb-1">
            {/* Create Story Card */}
            <button
              type="button"
              onClick={() => setShowCreateStoryModal(true)}
              className="relative w-36 h-52 rounded-xl overflow-hidden border border-slate-200 bg-white shrink-0 flex flex-col cursor-pointer group"
            >
              <div className="h-32 w-full overflow-hidden bg-slate-100">
                <ResilientImage
                  src={currentChef.avatar}
                  alt={currentChef.name}
                  className="w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-300"
                />
              </div>
              <div className="flex-1 flex flex-col items-center justify-center relative px-2 pt-3 pb-2 bg-white">
                <span className="absolute -top-4 w-8 h-8 rounded-full bg-[#E86F24] text-white flex items-center justify-center ring-4 ring-white">
                  <Plus className="w-4 h-4" />
                </span>
                <span className="text-[11px] font-semibold text-slate-900 text-center leading-tight">
                  Create Story
                </span>
              </div>
            </button>

            {stories.map((story) => {
              const storyChef = chefs.find((c) => c.id === story.chefId);
              const isStoryChefOnline = isChefOnlineOnWebsite(storyChef);
              const storyLikes = story.likes || 0;
              const storyCommentsCount = story.comments?.length || 0;
              return (
                <div
                  key={story.id}
                  onClick={() => openStoryViewer(story)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openStoryViewer(story);
                    }
                  }}
                  className={`relative w-36 h-52 rounded-xl overflow-hidden border bg-slate-900 shrink-0 text-left cursor-pointer group ${
                    story.isBoosted ? 'border-amber-400 ring-1 ring-amber-300/60' : 'border-slate-200'
                  }`}
                >
                  <ResilientImage
                    src={story.mediaImage}
                    alt={story.title}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                  <div
                    className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-black/30"
                    aria-hidden="true"
                  />
                  <div className="absolute top-2.5 left-2.5 w-8 h-8 rounded-full p-0.5 bg-[#E86F24]">
                    <ResilientImage
                      src={story.chefAvatar}
                      alt={story.chefName}
                      className="w-full h-full rounded-full object-cover object-top"
                    />
                    {isStoryChefOnline && (
                      <span
                        className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-emerald-500 ring-2 ring-slate-900"
                        title="Online now"
                        aria-label="Online now"
                      />
                    )}
                  </div>
                  {story.isBoosted && (
                    <span className="absolute top-2.5 right-2 px-1.5 py-0.5 rounded bg-amber-500/95 text-[9px] font-semibold text-white inline-flex items-center gap-0.5">
                      <Sparkles className="w-2.5 h-2.5" />
                      Boost
                    </span>
                  )}
                  <div className="absolute bottom-2 left-2.5 right-2.5 space-y-1.5">
                    <p className="text-[11px] font-semibold text-white leading-tight line-clamp-2">
                      {story.chefName}
                    </p>
                    <div className="flex items-center justify-between gap-1 pt-1 border-t border-white/15">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleLikeStory?.(story.id);
                        }}
                        aria-label={`Like ${story.chefName} story`}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer tabular-nums transition-colors ${
                          story.likedByMe
                            ? 'bg-rose-600 text-white'
                            : 'bg-black/45 text-white hover:bg-black/70'
                        }`}
                      >
                        <Heart
                          className={`w-3 h-3 ${
                            story.likedByMe ? 'fill-white text-white' : 'text-rose-300'
                          }`}
                        />
                        <span>{storyLikes}</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openStoryViewer(story, { openComments: true });
                        }}
                        aria-label={`Comment on ${story.chefName} story`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/45 hover:bg-black/70 text-[10px] font-semibold text-white cursor-pointer tabular-nums"
                      >
                        <MessageCircle className="w-3 h-3 text-slate-200" />
                        <span>{storyCommentsCount}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            </div>
          </div>

          {/* 3. Feed Algorithm Switcher + Search & Live Refresh (Mobile + Desktop) */}
          <div className="bg-white border-b lg:border border-slate-200 lg:rounded-xl px-3 py-2.5 lg:p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                {(
                  [
                    { id: 'new', label: 'New', icon: Clock },
                    { id: 'top', label: 'Trending', icon: Flame },
                    { id: 'algorithm', label: 'For You', icon: Sparkles },
                    { id: 'friends', label: 'Friends', icon: Users },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = feedFilter.sort === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => onChangeFeedFilter({ sort: tab.id })}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                        active
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`}
                    >
                      <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#E86F24]' : 'text-slate-400'}`} />
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {onRefreshFeedNow && (
                <button
                  type="button"
                  onClick={onRefreshFeedNow}
                  disabled={isRefreshingFeed}
                  aria-label="Refresh feed"
                  title="Fetch newest posts right now"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingFeed ? 'animate-spin text-[#E86F24]' : ''}`} />
                  <span className="hidden sm:inline">{isRefreshingFeed ? 'Syncing' : 'Refresh'}</span>
                </button>
              )}
            </div>

            <div className="hidden lg:block relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={feedFilter.q}
                onChange={(e) => onChangeFeedFilter({ q: e.target.value })}
                placeholder={`Search across ${totalAllPosts.toLocaleString()} live chef & culinary posts...`}
                className="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white"
              />
            </div>
          </div>

          {pendingNewPostsCount > 0 && onRefreshFeedNow && (
            <div className="px-3 lg:px-0 pt-2 lg:pt-0">
              <button
                type="button"
                onClick={onRefreshFeedNow}
                className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-2 shadow-sm cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#E86F24] ${isRefreshingFeed ? 'animate-spin' : ''}`} />
                {pendingNewPostsCount.toLocaleString()} fresh chef &amp; social post
                {pendingNewPostsCount === 1 ? '' : 's'} ready — Tap to refresh feed
              </button>
            </div>
          )}

          {/* 4. Live Embedded Chef Feed Stream (Instagram Edge-to-Edge on Mobile, Rich Cards on Desktop) */}
          <div
            className={`divide-y divide-slate-200 lg:divide-y-0 lg:space-y-4 transition-opacity duration-300 ${
              isRefreshingFeed ? 'opacity-80' : 'opacity-100'
            }`}
          >
            {filteredPosts.length === 0 ? (
              <div className="bg-white lg:border border-slate-200 lg:rounded-xl p-10 text-center space-y-3">
                <p className="text-sm text-slate-500">
                  No matching posts found. Clear your search or publish a new chef post to appear at
                  the very top of the feed.
                </p>
                <button
                  type="button"
                  onClick={() => openComposerWithPreset('Auto')}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
                >
                  Create Post
                </button>
              </div>
            ) : (
              filteredPosts.map((post, postIndex) => {
                const matchedChef =
                  chefs.find((c) => c.id === post.authorId) ||
                  (post.authorId === currentChef.id ? currentChef : undefined);
                const liveAvatar = matchedChef?.avatar || post.authorAvatar;
                const postChef: Chef = matchedChef || {
                  id: post.authorId,
                  name: post.authorName,
                  email: '',
                  phone: '',
                  currentWorkplace: post.authorWorkplace,
                  title: post.authorRole,
                  city: post.city.split(',')[0] || post.city,
                  country: post.city.split(',')[1]?.trim() || 'Global',
                  avatar: liveAvatar,
                  cuisines: [],
                  experienceYears: post.authorExperienceYears,
                  verified: true,
                  bio: '',
                  languages: ['English'],
                };
                const isOwnAuthor =
                  postChef.id === currentChef.id ||
                  (Boolean(currentChef.email) &&
                    Boolean(postChef.email) &&
                    postChef.email.toLowerCase() === currentChef.email.toLowerCase());
                const canManagePost =
                  Boolean(post.isUserPost || !post.isExtracted) &&
                  (isOwnAuthor || canAdminModerate) &&
                  Boolean(onUpdatePost || onDeletePost);
                const isFollowingAuthor = followingIds.includes(postChef.id);
                const safeJobHref = post.externalUrl ? safeExternalUrl(post.externalUrl) : undefined;
                const isCommentsOpen = Boolean(openComments[post.id]);

                const activeReactionObj = post.myReaction
                  ? CHEF_REACTIONS.find((r) => r.type === post.myReaction)
                  : post.likedByMe
                  ? CHEF_REACTIONS[0]
                  : null;
                const activeReactionEmojis = CHEF_REACTIONS.filter(
                  (r) => (post.reactions?.[r.type] || 0) > 0
                ).slice(0, 3);
                const postShareUrl = `${appOrigin}/?post=${encodeURIComponent(post.id)}`;
                const postWhatsAppHref = `https://wa.me/?text=${encodeURIComponent(
                  `${post.title} — by ${post.authorName} on Chefsbook 👨‍🍳\n${postShareUrl}`
                )}`;

                return (
                  <React.Fragment key={post.id}>
                    <article
                      id={`feed-post-${post.id}`}
                      className={`bg-white lg:border lg:rounded-xl pb-4 lg:p-5 space-y-0 lg:space-y-4 transition-all ${
                        focusedPostId === post.id
                          ? 'lg:border-[#E86F24] ring-2 ring-[#E86F24]/30'
                          : 'lg:border-slate-200'
                      }`}
                    >
                      <PostImpressionObserver postId={post.id} onViewPost={onViewPost} />

                      {post.feedReason && (
                        <div className="px-3 pt-2.5 lg:px-0 lg:pt-0 flex items-center gap-1.5 text-[11px] font-medium text-[#C85814]">
                          <Sparkles className="w-3 h-3 shrink-0" />
                          <span>{post.feedReason}</span>
                        </div>
                      )}

                      {/* Post Author Header (Instagram compact on mobile, full on desktop) */}
                      <div className="flex items-center justify-between gap-2.5 px-3 py-2.5 lg:p-0">
                        <div className="flex items-center gap-2.5 lg:gap-3 min-w-0">
                          <button
                            type="button"
                            onClick={() => onSelectChef(postChef)}
                            className="shrink-0 cursor-pointer"
                          >
                            <ResilientImage
                              src={liveAvatar}
                              alt={post.authorName}
                              className="w-9 h-9 lg:w-10 lg:h-10 rounded-full object-cover object-top ring-1 ring-slate-200"
                            />
                          </button>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-1.5 text-xs">
                              <button
                                type="button"
                                onClick={() => onSelectChef(postChef)}
                                className="font-semibold text-slate-900 hover:text-[#C85814] cursor-pointer truncate max-w-[160px] sm:max-w-none"
                              >
                                {post.authorName}
                              </button>
                              <span className="hidden lg:inline text-slate-400">·</span>
                              <span className="hidden lg:inline text-slate-500 tabular-nums">
                                {post.authorExperienceYears} yrs exp
                              </span>
                              {post.communityName && (
                                <>
                                  <span className="hidden lg:inline text-slate-400">·</span>
                                  <span className="hidden lg:inline font-mono text-[#C85814]">
                                    {post.communityName}
                                  </span>
                                </>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 truncate">
                              {post.authorWorkplace || post.city} · {post.timestamp}
                              {post.editedAtMs ? ' · Edited' : ''}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {post.isBoosted && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-orange-50 text-[#C85814] border border-orange-200">
                              Featured
                            </span>
                          )}
                          {!post.isExtracted && !isOwnAuthor && (
                            <button
                              type="button"
                              onClick={() => onToggleFollowChef(postChef)}
                              className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1 cursor-pointer transition-colors ${
                                isFollowingAuthor
                                  ? 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                                  : 'bg-[#0095F6] hover:bg-[#1877F2] text-white'
                              }`}
                            >
                              {isFollowingAuthor ? (
                                <>
                                  <UserCheck className="w-3 h-3" />
                                  Following
                                </>
                              ) : (
                                <>
                                  <UserPlus className="w-3 h-3" />
                                  Follow
                                </>
                              )}
                            </button>
                          )}
                          {post.sourcePlatform && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                              {post.sourcePlatform}
                            </span>
                          )}
                          <span className="hidden sm:inline text-[11px] font-semibold text-[#C85814]">
                            {post.category}
                          </span>
                          {canManagePost && (
                            <div className="relative">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenPostMenuId((prev) => (prev === post.id ? null : post.id));
                                }}
                                aria-label="Post options"
                                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                              >
                                <MoreHorizontal className="w-4 h-4" />
                              </button>
                              {openPostMenuId === post.id && (
                                <>
                                  <div
                                    className="fixed inset-0 z-20"
                                    onClick={() => setOpenPostMenuId(null)}
                                  />
                                  <div className="absolute right-0 mt-1 w-40 bg-white border border-slate-200 rounded-xl shadow-lg py-1 z-30">
                                    {onUpdatePost && (
                                      <button
                                        type="button"
                                        onClick={() => openEditPostModal(post)}
                                        className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                      >
                                        <Pencil className="w-3.5 h-3.5 text-slate-500" />
                                        Edit post
                                      </button>
                                    )}
                                    {onDeletePost && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenPostMenuId(null);
                                          setDeleteError('');
                                          setDeletingPost(post);
                                        }}
                                        className="w-full px-3 py-2 text-left text-xs font-medium text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        Delete post
                                      </button>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Desktop Title & Body ABOVE media */}
                      <div className="hidden lg:block space-y-2">
                        <h3 className="font-editorial text-xl font-semibold text-slate-900 leading-snug">
                          {post.title}
                        </h3>
                        <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line break-words">
                          {renderRichPostText(post.body)}
                        </p>
                      </div>

                      {/* Media Surface (Full-Bleed Edge-to-Edge on Mobile, Rounded on Desktop) */}
                      {post.video ? (
                        <div className="lg:rounded-xl overflow-hidden bg-slate-950 lg:border border-slate-200">
                          <SmartVideo
                            src={post.video}
                            poster={post.image}
                            controls
                            playsInline
                            preload="metadata"
                            className="w-full max-h-[520px] lg:max-h-96 bg-black"
                          />
                        </div>
                      ) : post.embedUrl && (!post.embedType || post.embedType === 'video') && safeAllowedEmbedUrl(post.embedUrl) ? (
                        <div className="relative lg:rounded-xl overflow-hidden bg-slate-950 lg:border border-slate-200 aspect-video">
                          {playingEmbedIds[post.id] ? (
                            <iframe
                              title={post.title}
                              src={`${safeAllowedEmbedUrl(post.embedUrl)}${post.embedUrl.includes('?') ? '&' : '?'}autoplay=1`}
                              className="w-full h-full border-0"
                              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                              allowFullScreen
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setPlayingEmbedIds((prev) => ({ ...prev, [post.id]: true }))
                              }
                              className="relative w-full h-full group cursor-pointer block"
                              aria-label={`Play cooking video: ${post.title}`}
                            >
                              {post.image && (
                                <ResilientImage
                                  src={post.image}
                                  alt={post.title}
                                  className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                                />
                              )}
                              <div
                                className="absolute inset-0 bg-black/30 group-hover:bg-black/40 transition-colors flex items-center justify-center"
                                aria-hidden="true"
                              >
                                <span className="w-14 h-14 rounded-full bg-[#E86F24] text-white flex items-center justify-center shadow-lg group-hover:scale-105 transition-transform">
                                  <Play className="w-6 h-6 fill-white ml-0.5" />
                                </span>
                              </div>
                              <div className="absolute bottom-3 left-3 px-3 py-1 rounded-md bg-slate-950/85 text-white text-xs font-medium inline-flex items-center gap-1.5">
                                <Video className="w-3.5 h-3.5 text-[#E86F24]" />
                                Watch Embedded Video
                              </div>
                            </button>
                          )}
                        </div>
                      ) : post.image ? (
                        <div
                          onClick={() => handleMobileDoubleTapLike(post)}
                          className="relative lg:rounded-xl overflow-hidden bg-slate-100 lg:border border-slate-200 max-h-[520px] lg:max-h-96 select-none"
                        >
                          <ResilientImage
                            src={post.image}
                            alt={post.title}
                            className="w-full max-h-[520px] lg:max-h-96 object-cover"
                          />
                          {doubleTapHeartId === post.id && (
                            <span className="lg:hidden absolute inset-0 flex items-center justify-center pointer-events-none">
                              <Heart className="w-20 h-20 fill-white text-white drop-shadow-xl animate-ping" />
                            </span>
                          )}
                          {post.category === 'Cooking Video' && (
                            <div className="absolute bottom-3 left-3 px-3 py-1 rounded-md bg-slate-950/80 text-white text-xs font-medium inline-flex items-center gap-1.5">
                              <Video className="w-3.5 h-3.5 text-[#E86F24]" />
                              Cooking Clip
                            </div>
                          )}
                        </div>
                      ) : null}

                      {/* MOBILE ACTION ROW + CHEF REACTIONS + VIRAL SHARE + CAPTION (< lg) */}
                      <div className="lg:hidden px-3 pt-2.5 space-y-2 relative">
                        {openReactionPickerId === post.id && (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 shadow-lg">
                            {CHEF_REACTIONS.map((rx) => (
                              <button
                                key={rx.type}
                                type="button"
                                onClick={() => {
                                  onReactPost ? onReactPost(post.id, rx.type) : onToggleLikePost(post.id);
                                  setOpenReactionPickerId(null);
                                }}
                                aria-label={rx.label}
                                title={rx.label}
                                className={`w-9 h-9 rounded-lg flex items-center justify-center text-lg cursor-pointer transition-transform active:scale-110 ${
                                  post.myReaction === rx.type ? 'bg-orange-50 ring-1 ring-[#E86F24]' : 'hover:bg-slate-100'
                                }`}
                              >
                                {rx.emoji}
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-4">
                            <button
                              type="button"
                              onClick={() =>
                                setOpenReactionPickerId((prev) => (prev === post.id ? null : post.id))
                              }
                              aria-label={activeReactionObj ? `Reacted ${activeReactionObj.label}` : 'React to post'}
                              className="min-w-[32px] min-h-[32px] flex items-center justify-center cursor-pointer active:scale-90 transition-transform"
                            >
                              {activeReactionObj && activeReactionObj.type !== 'like' ? (
                                <span className="text-[22px] leading-none">{activeReactionObj.emoji}</span>
                              ) : (
                                <Heart
                                  className={`w-6 h-6 ${
                                    post.likedByMe ? 'fill-rose-500 text-rose-500' : 'text-slate-900'
                                  }`}
                                />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setOpenComments((prev) => ({ ...prev, [post.id]: !prev[post.id] }))
                              }
                              aria-label="Comment on post"
                              className="min-w-[32px] min-h-[32px] flex items-center justify-center text-slate-900 cursor-pointer"
                            >
                              <MessageCircle className="w-6 h-6" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleViralShareTrigger(post)}
                              aria-label="Share post"
                              className="min-w-[32px] min-h-[32px] flex items-center justify-center text-slate-900 cursor-pointer"
                            >
                              <Share2 className="w-[22px] h-[22px]" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenPrivateChat(postChef)}
                              aria-label="Message chef"
                              className="min-w-[32px] min-h-[32px] flex items-center justify-center text-slate-900 cursor-pointer"
                            >
                              <Send className="w-[21px] h-[21px]" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => onToggleSavePost(post.id)}
                            aria-label={post.savedByMe ? 'Unsave post' : 'Save post'}
                            className="min-w-[32px] min-h-[32px] flex items-center justify-center text-slate-900 cursor-pointer"
                          >
                            <Bookmark
                              className={`w-6 h-6 ${
                                post.savedByMe ? 'fill-slate-950 text-slate-950' : 'text-slate-900'
                              }`}
                            />
                          </button>
                        </div>

                        {openShareMenuId === post.id && (
                          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center gap-2 text-xs">
                            <a
                              href={postWhatsAppHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => {
                                onSharePost?.(post.id);
                                setOpenShareMenuId(null);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1.5"
                            >
                              <Share2 className="w-3.5 h-3.5" />
                              WhatsApp
                            </a>
                            <button
                              type="button"
                              onClick={() => {
                                onSharePost?.(post.id);
                                void copyTextWithFeedback(postShareUrl, post.id);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-800 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              {copiedId === post.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  Link Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  Copy Link
                                </>
                              )}
                            </button>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-900 tabular-nums">
                          {activeReactionEmojis.length > 0 && (
                            <span className="inline-flex items-center -space-x-0.5 text-sm leading-none">
                              {activeReactionEmojis.map((rx) => (
                                <span key={rx.type}>{rx.emoji}</span>
                              ))}
                            </span>
                          )}
                          <span>{post.likes.toLocaleString()} reactions</span>
                          {(post.shares ?? 0) > 0 && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="text-slate-600 font-medium">
                                {(post.shares ?? 0).toLocaleString()} shares
                              </span>
                            </>
                          )}
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-500 font-normal">
                            {(post.views ?? 0).toLocaleString()} views
                          </span>
                        </div>

                        <div className="text-xs text-slate-800 leading-relaxed space-y-1">
                          <p>
                            <button
                              type="button"
                              onClick={() => onSelectChef(postChef)}
                              className="font-semibold text-slate-950 mr-1.5 cursor-pointer"
                            >
                              {post.authorName}
                            </button>
                            <span className="font-semibold text-slate-900">{post.title}</span>
                          </p>
                          {post.body && (
                            <p className="text-slate-600 line-clamp-4 whitespace-pre-line break-words">
                              {renderRichPostText(post.body)}
                            </p>
                          )}
                        </div>

                        {post.comments.length > 0 && !isCommentsOpen && (
                          <button
                            type="button"
                            onClick={() => setOpenComments((prev) => ({ ...prev, [post.id]: true }))}
                            className="text-xs text-slate-500 cursor-pointer"
                          >
                            View all {post.comments.length} comments
                          </button>
                        )}
                      </div>

                      {post.embedType &&
                        (post.embedType === 'linkedin' || post.embedType === 'instagram') &&
                        safeAllowedEmbedUrl(post.embedUrl) && (
                          <div className="mx-3 lg:mx-0 mt-2.5 lg:mt-0 space-y-2">
                            {expandedSocialEmbeds[post.id] && (
                              <div className="rounded-lg overflow-hidden border border-slate-200 bg-white">
                                <iframe
                                  title={post.title}
                                  src={safeAllowedEmbedUrl(post.embedUrl)}
                                  className="w-full h-[380px] border-0"
                                  loading="lazy"
                                  referrerPolicy="strict-origin-when-cross-origin"
                                />
                              </div>
                            )}
                          </div>
                        )}

                      {safeJobHref && (
                        <div className="mx-3 lg:mx-0 mt-2.5 lg:mt-0 p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-8 h-8 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0">
                              <Globe className="w-4 h-4 text-[#0A66C2]" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-800 truncate">
                                {post.category === 'Job Posting'
                                  ? 'Job Application Link'
                                  : post.sourceLabel || getLinkHostname(safeJobHref)}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">
                                {getLinkHostname(safeJobHref)}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {post.embedType &&
                              (post.embedType === 'linkedin' || post.embedType === 'instagram') &&
                              safeAllowedEmbedUrl(post.embedUrl) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedSocialEmbeds((prev) => ({
                                      ...prev,
                                      [post.id]: !prev[post.id],
                                    }))
                                  }
                                  className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded-md cursor-pointer"
                                >
                                  {expandedSocialEmbeds[post.id]
                                    ? 'Hide Live Embed'
                                    : post.embedType === 'linkedin'
                                    ? 'View Live LinkedIn Embed'
                                    : 'View Live Instagram Embed'}
                                </button>
                              )}
                            <a
                              href={safeJobHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-md inline-flex items-center gap-1"
                            >
                              {post.category === 'Job Posting' ? 'Open Original Ad' : 'Open Link'}
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </div>
                      )}

                      {/* DESKTOP ACTION ROW (>= lg) */}
                      <div className="hidden lg:block pt-3 border-t border-slate-100 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                          <div className="flex flex-wrap items-center gap-4 tabular-nums">
                            <div className="inline-flex items-center gap-1 bg-slate-100 rounded-lg px-2 py-1">
                              <button
                                type="button"
                                onClick={() => onVotePost(post.id, 1)}
                                aria-label="Upvote"
                                className={`cursor-pointer ${
                                  post.userVote === 1 ? 'text-[#E86F24]' : 'text-slate-500 hover:text-slate-900'
                                }`}
                              >
                                <ArrowBigUp className={`w-4 h-4 ${post.userVote === 1 ? 'fill-[#E86F24]' : ''}`} />
                              </button>
                              <span className="font-mono font-semibold text-slate-900">{post.upvotes}</span>
                              <button
                                type="button"
                                onClick={() => onVotePost(post.id, -1)}
                                aria-label="Downvote"
                                className={`cursor-pointer ${
                                  post.userVote === -1 ? 'text-slate-900' : 'text-slate-500 hover:text-slate-900'
                                }`}
                              >
                                <ArrowBigDown className="w-4 h-4" />
                              </button>
                            </div>

                            <div className="relative">
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenReactionPickerId((prev) => (prev === post.id ? null : post.id))
                                }
                                className={`inline-flex items-center gap-1.5 font-medium cursor-pointer ${
                                  activeReactionObj ? 'text-[#E86F24]' : 'hover:text-[#E86F24]'
                                }`}
                              >
                                {activeReactionObj && activeReactionObj.type !== 'like' ? (
                                  <span className="text-sm leading-none">{activeReactionObj.emoji}</span>
                                ) : (
                                  <Heart
                                    className={`w-4 h-4 ${
                                      post.likedByMe ? 'fill-[#E86F24] text-[#E86F24]' : ''
                                    }`}
                                  />
                                )}
                                <span>{activeReactionObj ? activeReactionObj.label : 'React'}</span>
                                <span className="text-slate-500">({post.likes})</span>
                              </button>
                              {openReactionPickerId === post.id && (
                                <div className="absolute bottom-full left-0 mb-2 z-20 inline-flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white border border-slate-200 shadow-lg">
                                  {CHEF_REACTIONS.map((rx) => (
                                    <button
                                      key={rx.type}
                                      type="button"
                                      onClick={() => {
                                        onReactPost ? onReactPost(post.id, rx.type) : onToggleLikePost(post.id);
                                        setOpenReactionPickerId(null);
                                      }}
                                      title={rx.label}
                                      className={`w-8 h-8 rounded-lg flex items-center justify-center text-base cursor-pointer transition-transform hover:scale-125 ${
                                        post.myReaction === rx.type ? 'bg-orange-50 ring-1 ring-[#E86F24]' : 'hover:bg-slate-100'
                                      }`}
                                    >
                                      {rx.emoji}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                setOpenComments((prev) => ({ ...prev, [post.id]: !prev[post.id] }))
                              }
                              className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                            >
                              <MessageCircle className="w-4 h-4" />
                              {post.comments.length} Comments
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                setOpenShareMenuId((prev) => (prev === post.id ? null : post.id))
                              }
                              className="inline-flex items-center gap-1.5 hover:text-[#E86F24] cursor-pointer"
                            >
                              <Share2 className="w-4 h-4" />
                              Share{(post.shares ?? 0) > 0 ? ` (${post.shares})` : ''}
                            </button>

                            <span className="inline-flex items-center gap-1 text-slate-500">
                              <Eye className="w-4 h-4" />
                              {(post.views ?? 0).toLocaleString()}
                            </span>

                            <button
                              type="button"
                              onClick={() => onToggleSavePost(post.id)}
                              className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                            >
                              <Bookmark
                                className={`w-4 h-4 ${post.savedByMe ? 'fill-slate-900 text-slate-900' : ''}`}
                              />
                              {post.savedByMe ? 'Saved' : 'Save'}
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => onOpenPrivateChat(postChef)}
                            className="px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            Private Chat
                          </button>
                        </div>

                        {openShareMenuId === post.id && (
                          <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="text-slate-600 font-medium">
                              Share this culinary post with your kitchen team:
                            </span>
                            <div className="flex items-center gap-2">
                              <a
                                href={postWhatsAppHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => {
                                  onSharePost?.(post.id);
                                  setOpenShareMenuId(null);
                                }}
                                className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1.5"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                                Share on WhatsApp
                              </a>
                              <button
                                type="button"
                                onClick={() => {
                                  onSharePost?.(post.id);
                                  void copyTextWithFeedback(postShareUrl, post.id);
                                }}
                                className="px-3 py-1.5 rounded-md bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                {copiedId === post.id ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                    Link Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    Copy Link
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {(isCommentsOpen || post.comments.length > 0) && (
                        <div className="px-3 lg:px-0 pt-2.5 lg:pt-3 lg:border-t border-slate-100 space-y-2">
                          {(isCommentsOpen ? post.comments : post.comments.slice(-2)).map((c) => (
                            <div key={c.id} className="text-xs bg-slate-50 rounded-lg px-3 py-1.5">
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
                              placeholder="Add a comment..."
                              className="flex-1 px-3 py-1.5 text-xs border border-slate-200 lg:border-slate-300 rounded-lg bg-slate-50 lg:bg-white"
                            />
                            <button
                              type="submit"
                              className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Send className="w-3 h-3" />
                              Post
                            </button>
                          </form>
                        </div>
                      )}
                    </article>

                    {/* MOBILE INLINE CHEF REELS SHELF (appears right after 2nd post just like Instagram!) */}
                    {postIndex === 1 && reels.length > 0 && (
                      <section className="lg:hidden bg-white py-4 px-3 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <Clapperboard className="w-4 h-4 text-[#E86F24]" />
                            <h2 className="text-sm font-semibold text-slate-950">Chef Reels</h2>
                          </div>
                          <button
                            type="button"
                            onClick={() => onNavigate('reels')}
                            className="text-xs font-semibold text-[#0095F6] cursor-pointer"
                          >
                            See all
                          </button>
                        </div>
                        <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar">
                          {reels.slice(0, 8).map((reel) => (
                            <button
                              key={reel.id}
                              type="button"
                              onClick={() => onNavigate('reels')}
                              className="relative w-32 h-52 rounded-xl overflow-hidden bg-slate-950 shrink-0 text-left cursor-pointer"
                            >
                              <ResilientImage
                                src={reel.image || reel.authorAvatar}
                                alt={reel.title}
                                className="w-full h-full object-cover"
                              />
                              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
                              <span className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center">
                                <Play className="w-3.5 h-3.5 fill-white ml-0.5" />
                              </span>
                              <div className="absolute inset-x-2 bottom-2 space-y-0.5">
                                <p className="text-[11px] font-semibold text-white truncate">
                                  {reel.authorName}
                                </p>
                                <p className="text-[10px] text-white/80 line-clamp-1">
                                  {reel.title}
                                </p>
                              </div>
                            </button>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* FACEBOOK-STYLE "CHEFS YOU MAY KNOW" IN-FEED DISCOVERY CAROUSEL (after 3rd post) */}
                    {postIndex === 2 && suggestedChefsToFollow.length > 0 && (
                      <section className="bg-white lg:border lg:border-slate-200 lg:rounded-xl py-4 px-3 lg:p-5 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h2 className="text-sm font-semibold text-slate-950">
                              Chefs You May Know
                            </h2>
                            <p className="text-[11px] text-slate-500">
                              Follow chefs so their newest dishes and kitchen updates appear first in your feed
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => onNavigate('chefs')}
                            className="text-xs font-semibold text-[#C85814] hover:underline shrink-0 cursor-pointer"
                          >
                            See all
                          </button>
                        </div>
                        <div className="flex items-stretch gap-3 overflow-x-auto no-scrollbar pb-1">
                          {suggestedChefsToFollow.map((chef) => (
                            <div
                              key={chef.id}
                              className="w-40 shrink-0 rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden flex flex-col justify-between"
                            >
                              <button
                                type="button"
                                onClick={() => onSelectChef(chef)}
                                className="text-left cursor-pointer group"
                              >
                                <div className="h-28 bg-slate-200 overflow-hidden">
                                  <ResilientImage
                                    src={chef.avatar}
                                    alt={chef.name}
                                    className="w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-300"
                                  />
                                </div>
                                <div className="p-2.5 space-y-0.5">
                                  <p className="text-xs font-semibold text-slate-950 truncate">
                                    {chef.name}
                                  </p>
                                  <p className="text-[11px] text-slate-600 truncate">
                                    {chef.title || 'Chef'}
                                  </p>
                                  <p className="text-[10px] text-slate-400 truncate">
                                    {chef.currentWorkplace || chef.city}
                                  </p>
                                </div>
                              </button>
                              <div className="px-2.5 pb-2.5">
                                <button
                                  type="button"
                                  onClick={() => onToggleFollowChef(chef)}
                                  className="w-full py-1.5 rounded-lg bg-[#0095F6] hover:bg-[#1877F2] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                                >
                                  <UserPlus className="w-3.5 h-3.5" />
                                  Follow
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* WORD-OF-MOUTH VIRAL INVITE CARD (after 7th post) */}
                    {postIndex === 6 && (
                      <section className="bg-slate-950 text-white lg:rounded-xl p-5 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#E86F24]">
                              Grow the Kitchen Network
                            </p>
                            <h2 className="font-editorial text-lg font-semibold leading-snug">
                              Invite your kitchen brigade to Chefsbook
                            </h2>
                            <p className="text-xs text-slate-300 leading-relaxed">
                              Bring your sous chefs, pastry team, and culinary friends onto Chefsbook
                              {typeof totalChefsCount === 'number' && totalChefsCount > 0
                                ? ` alongside ${totalChefsCount.toLocaleString()} culinary pros`
                                : ''}
                              . Share recipes, daily pass photos, and global kitchen jobs.
                            </p>
                          </div>
                          <ChefHat className="w-8 h-8 text-[#E86F24] shrink-0" />
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <a
                            href={`https://wa.me/?text=${encodeURIComponent(
                              `Join me on Chefsbook — the live social network for chefs, kitchen reels, recipes, and hospitality jobs worldwide! 👨‍🍳🔥\n${appOrigin}`
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-4 py-2 rounded-lg bg-[#E86F24] hover:bg-[#C85814] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                            Invite on WhatsApp
                          </a>
                          <button
                            type="button"
                            onClick={() => void copyTextWithFeedback(appOrigin, 'invite-brigade')}
                            className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {copiedId === 'invite-brigade' ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                                Invite Link Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                Copy Invite Link
                              </>
                            )}
                          </button>
                        </div>
                      </section>
                    )}
                  </React.Fragment>
                );
              })
            )}

            {filteredPosts.length > 0 && (
              <div
                ref={loadMoreSentinelRef}
                className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row items-center justify-between gap-3"
              >
                <p className="text-xs text-slate-500 tabular-nums">
                  Showing {filteredPosts.length.toLocaleString()} of{' '}
                  {totalFilteredPosts.toLocaleString()} community posts
                </p>
                {hasMorePosts && (
                  <button
                    type="button"
                    disabled={feedLoading}
                    onClick={onLoadMorePosts}
                    className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {feedLoading ? 'Loading community posts...' : 'Load More Community Posts'}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN (Desktop): Live Chef Reels Beside Video Feed + Jobs + Contacts */}
        <aside className="hidden lg:block lg:col-span-3 space-y-5 lg:sticky lg:top-20 lg:self-start lg:max-h-[calc(100vh-5.75rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-1 sidebar-scroll">
          {/* Interactive Live Chef Reels Card Right Beside Feed Videos */}
          {activeRailReel && (
            <div className="bg-slate-950 text-white border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Clapperboard className="w-4 h-4 text-[#E86F24] shrink-0" />
                  <h2 className="text-xs font-semibold text-white truncate">Chef Reels</h2>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setRailReelIndex((prev) => (prev > 0 ? prev - 1 : Math.max(0, reels.length - 1)))
                    }
                    aria-label="Previous reel"
                    className="w-6 h-6 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRailReelIndex((prev) => (prev + 1) % reels.length)}
                    aria-label="Next reel"
                    className="w-6 h-6 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('reels')}
                    className="text-[11px] font-semibold text-[#E86F24] hover:text-orange-300 ml-1 cursor-pointer"
                  >
                    All
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onNavigate('reels')}
                aria-label={`Open Chef Reels: ${activeRailReel.title}`}
                className="relative aspect-[9/14] max-h-[360px] w-full bg-black overflow-hidden block text-left group cursor-pointer"
              >
                <ResilientImage
                  src={activeRailReel.image || activeRailReel.authorAvatar}
                  alt={activeRailReel.title}
                  className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                />
                <div
                  className="absolute inset-0 bg-black/25 group-hover:bg-black/35 transition-colors flex items-center justify-center"
                  aria-hidden="true"
                >
                  <span className="w-12 h-12 rounded-full bg-[#E86F24] text-white flex items-center justify-center shadow-lg group-hover:scale-105 transition-transform">
                    <Play className="w-5 h-5 fill-white ml-0.5" />
                  </span>
                </div>
                <span className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-md bg-black/75 text-white text-[10px] font-semibold">
                  Tap to play Reels
                </span>
                <div className="absolute inset-x-0 bottom-0 p-3 bg-gradient-to-t from-black/90 via-black/45 to-transparent">
                  <div className="flex items-center gap-1.5">
                    <ResilientImage
                      src={activeRailReel.authorAvatar}
                      alt={activeRailReel.authorName}
                      className="w-6 h-6 rounded-full object-cover border border-white/70 shrink-0"
                    />
                    <span className="text-xs font-semibold text-white truncate">
                      {activeRailReel.authorName}
                    </span>
                    {activeRailReel.verifiedAuthor && (
                      <CheckCircle2 className="w-3 h-3 text-sky-400 shrink-0" />
                    )}
                  </div>
                  <p className="text-[11px] text-white/85 line-clamp-2 mt-1">
                    {activeRailReel.body || activeRailReel.title}
                  </p>
                </div>
              </button>

              <div className="p-3 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-3.5 tabular-nums">
                    <button
                      type="button"
                      onClick={() => onToggleLikePost(activeRailReel.id)}
                      className="inline-flex items-center gap-1 text-slate-200 hover:text-rose-400 cursor-pointer"
                    >
                      <Heart
                        className={`w-4 h-4 ${
                          activeRailReel.likedByMe ? 'fill-rose-500 text-rose-500' : ''
                        }`}
                      />
                      {activeRailReel.likes}
                    </button>
                    <span className="inline-flex items-center gap-1 text-slate-300">
                      <MessageCircle className="w-4 h-4" />
                      {activeRailReel.comments.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleSavePost(activeRailReel.id)}
                    aria-label="Save reel"
                    className="text-slate-200 hover:text-amber-400 cursor-pointer"
                  >
                    <Bookmark
                      className={`w-4 h-4 ${
                        activeRailReel.savedByMe ? 'fill-amber-400 text-amber-400' : ''
                      }`}
                    />
                  </button>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const text = railReelComment.trim();
                    if (!text) return;
                    onAddComment(activeRailReel.id, currentChef.name, text);
                    setRailReelComment('');
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={railReelComment}
                    onChange={(e) => setRailReelComment(e.target.value)}
                    placeholder="Comment on reel..."
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E86F24]"
                  />
                  <button
                    type="submit"
                    aria-label="Send reel comment"
                    className="px-2.5 py-1.5 rounded-lg bg-[#E86F24] hover:bg-[#C85814] text-white cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* Live Global Jobs (10-min auto-refresh) */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-medium text-[#C85814]">Auto-synced every 10m</p>
                <h2 className="text-sm font-semibold text-slate-900">
                  Culinary Jobs ({jobs.length})
                </h2>
              </div>
              <button
                type="button"
                disabled={liveSyncMeta.isSyncing}
                onClick={() => onSyncLiveJobs()}
                className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded-lg cursor-pointer disabled:opacity-50"
                title="Sync live global jobs now"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${liveSyncMeta.isSyncing ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="divide-y divide-slate-100">
              {jobs.slice(0, 4).map((job) => {
                const safeHref = safeExternalUrl(job.originalAdUrl);
                return (
                  <div key={job.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                    <p className="text-xs font-semibold text-slate-900 leading-snug">{job.title}</p>
                    <p className="text-[11px] text-slate-500">
                      {job.organization} · {job.city}
                    </p>
                    <div className="flex items-center justify-between pt-0.5 text-[11px]">
                      <span className="text-slate-400">{job.sourcePlatform}</span>
                      {safeHref && (
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-[#C85814] hover:text-slate-900 inline-flex items-center gap-1"
                        >
                          Original Ad
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => onNavigate('jobs')}
              className="w-full py-2 text-xs font-semibold text-slate-900 border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              View All Jobs &amp; Original Ads
            </button>
          </div>

          {/* Chef Contacts / Private Chat */}
          {(() => {
            const otherContacts = chefs
              .filter((c) => c.id !== currentChef.id)
              .sort((a, b) => {
                const onlineDiff =
                  Number(isChefOnlineOnWebsite(b)) - Number(isChefOnlineOnWebsite(a));
                if (onlineDiff !== 0) return onlineDiff;
                const followDiff =
                  Number(followingIds.includes(b.id)) - Number(followingIds.includes(a.id));
                if (followDiff !== 0) return followDiff;
                return a.name.localeCompare(b.name);
              });
            const onlineCount = otherContacts.filter((c) => isChefOnlineOnWebsite(c)).length;

            return (
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">Chef Contacts</h2>
                    {onlineCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 tabular-nums">
                        <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                        {onlineCount} online
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('chefs')}
                    className="text-xs font-semibold text-[#C85814] hover:text-slate-900 cursor-pointer"
                  >
                    All Chefs
                  </button>
                </div>
                <div className="divide-y divide-slate-100">
                  {otherContacts.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      Other verified chefs will appear here as they register on Chefsbook.
                    </p>
                  ) : (
                    otherContacts.slice(0, 5).map((chef) => {
                      const onlineNow = isChefOnlineOnWebsite(chef);
                      return (
                        <div
                          key={chef.id}
                          className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2.5"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectChef(chef)}
                            className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group"
                          >
                            <div className="relative shrink-0">
                              <ResilientImage
                                src={chef.avatar}
                                alt={chef.name}
                                className="w-9 h-9 rounded-full object-cover object-top"
                              />
                              {onlineNow && (
                                <span
                                  className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white"
                                  title="Online now"
                                  aria-label="Online now"
                                />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-900 group-hover:text-[#C85814] truncate">
                                {chef.name}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">
                                {onlineNow ? 'Online now · ' : ''}
                                {chef.city} · {chef.experienceYears} yrs exp
                              </p>
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenPrivateChat(chef)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-md cursor-pointer shrink-0"
                          >
                            Chat
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
        </aside>
      </div>

      {/* Facebook-style Create Post Modal */}
      {showComposerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={handlePublishPost}
            className="w-full max-w-xl bg-white rounded-xl border border-slate-200 p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h2 className="font-editorial text-2xl text-slate-900">
                {editingPost ? 'Edit Post' : 'Create Chef Post'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  resetComposerForm();
                  setShowComposerModal(false);
                }}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <ResilientImage
                  src={currentChef.avatar}
                  alt={currentChef.name}
                  className="w-9 h-9 rounded-full object-cover object-top"
                />
                <div>
                  <p className="text-xs font-semibold text-slate-900">{currentChef.name}</p>
                  <p className="text-[11px] text-[#C85814] font-medium">
                    Auto-segregates into: {detectedCategory}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select post category or auto-detect"
                  value={composerMode}
                  onChange={(e) => setComposerMode(e.target.value as 'Auto' | PostCategory)}
                  className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-medium"
                >
                  <option value="Auto">Auto-Segregate (Smart)</option>
                  <option value="Recipe">Recipe</option>
                  <option value="Book">Culinary Book</option>
                  <option value="Menu">Menu Share</option>
                  <option value="Cooking Video">Cooking Video</option>
                  <option value="Photo">Photo</option>
                  <option value="Job Posting">Job Posting</option>
                </select>

                <select
                  aria-label="Community group"
                  value={composerCommunityId}
                  onChange={(e) => setComposerCommunityId(e.target.value)}
                  className="text-xs font-mono border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                >
                  {communities.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.slug}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title (e.g. Recipe: Saffron Sea Bass, Book: Salt Fat Acid Heat, or Hiring Sous Chef...)"
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
            />

            <textarea
              rows={4}
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={`What's cooking, Chef ${firstName}? Share ingredients, book notes, menu courses, or job details...`}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
            />

            {(showJobLinkInput || composerMode === 'Job Posting') && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="url"
                    value={jobAdUrl}
                    onChange={(e) => setJobAdUrl(e.target.value)}
                    placeholder={
                      composerMode === 'Job Posting'
                        ? 'Job application URL (https://linkedin.com/jobs/...)'
                        : 'Add a website, recipe, portfolio, LinkedIn, or video link (https://...)'
                    }
                    className="w-full px-3.5 py-2 text-xs border border-slate-300 rounded-lg bg-slate-50 focus:bg-white"
                  />
                  {jobAdUrl.trim() && (
                    <button
                      type="button"
                      onClick={() => setJobAdUrl('')}
                      aria-label="Remove link"
                      className="p-2 text-slate-500 hover:text-rose-600 bg-slate-100 hover:bg-rose-50 rounded-lg cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {jobAdUrl.trim() && safeExternalUrl(jobAdUrl) && (
                  <p className="text-[11px] text-[#0A66C2] flex items-center gap-1 truncate">
                    <Link2 className="w-3 h-3 shrink-0" />
                    <span className="truncate">
                      Link attached: {getLinkHostname(safeExternalUrl(jobAdUrl)!)}
                    </span>
                  </p>
                )}
              </div>
            )}

            {imageData && (
              <div className="space-y-1.5">
                <div className="relative rounded-lg overflow-hidden border border-slate-200 max-h-60 bg-slate-100">
                  <img src={imageData} alt="Post upload preview" className="w-full max-h-60 object-cover" />
                  <button
                    type="button"
                    onClick={() => {
                      setImageData('');
                      setShareToStoryAlso(false);
                    }}
                    className="absolute top-2 right-2 p-1.5 bg-slate-900/80 text-white rounded-lg cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <p className="text-[11px] text-emerald-700 font-medium">
                  Photo auto-enhanced to HD
                </p>
              </div>
            )}

            {videoData && (
              <div className="relative rounded-lg overflow-hidden border border-slate-200 bg-slate-950">
                <video src={videoData} controls className="w-full max-h-64" />
                <button
                  type="button"
                  onClick={() => {
                    setVideoData('');
                    setVideoPosterData('');
                    setShareToStoryAlso(false);
                  }}
                  className="absolute top-2 right-2 p-1.5 bg-slate-900/80 text-white rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {!editingPost && (imageData || videoData) && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={shareToStoryAlso}
                  onChange={(e) => setShareToStoryAlso(e.target.checked)}
                  className="rounded border-slate-300 text-[#E86F24] focus:ring-[#E86F24]"
                />
                <span>Also share to 24-hour Kitchen Story for friends &amp; chefs</span>
              </label>
            )}

            {composerError && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                {composerError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <label className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer">
                  <ImagePlus className="w-4 h-4 text-emerald-600" />
                  {mediaProcessing ? 'Processing media...' : 'Photo / Video'}
                  <input
                    type="file"
                    accept="image/*,video/*"
                    onChange={(e) => {
                      void handleMediaFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                    className="hidden"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => setShowJobLinkInput((prev) => !prev)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5 text-[#0A66C2]" />
                  {showJobLinkInput ? 'Hide Link' : 'Add Link'}
                </button>
              </div>

              <div className="flex items-center gap-2">
                {editingPost && (
                  <button
                    type="button"
                    onClick={() => {
                      resetComposerForm();
                      setShowComposerModal(false);
                    }}
                    className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg cursor-pointer hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={mediaProcessing || postSubmitting}
                  className="px-5 py-2 text-xs font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {postSubmitting
                    ? editingPost
                      ? 'Saving...'
                      : 'Publishing...'
                    : editingPost
                    ? 'Save Changes'
                    : 'Publish Post'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Post Modal */}
      {deletingPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm bg-white rounded-xl border border-slate-200 p-6 space-y-4 shadow-xl">
            <div className="space-y-1.5">
              <h3 className="font-editorial text-xl font-semibold text-slate-900">Delete post?</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                This will permanently remove{' '}
                <span className="font-semibold text-slate-800">
                  &ldquo;{deletingPost.title.slice(0, 70)}&rdquo;
                </span>{' '}
                from the feed. This action cannot be undone.
              </p>
            </div>
            {deleteError && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                {deleteError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deleteSubmitting}
                onClick={() => {
                  setDeletingPost(null);
                  setDeleteError('');
                }}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteSubmitting}
                onClick={() => void handleConfirmDeletePost()}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deleteSubmitting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Story Modal */}
      {showCreateStoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreateStorySubmit}
            className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-editorial text-2xl text-slate-900">Share Kitchen Story</h3>
                <p className="text-[11px] text-slate-500">
                  Visible to connected friends &amp; chefs for 24 hours · Photos auto-enhanced to HD
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateStoryModal(false)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-slate-300 rounded-xl p-5 bg-slate-50 cursor-pointer hover:bg-slate-100">
              <ImagePlus className="w-5 h-5 text-[#E86F24]" />
              <span className="text-xs font-semibold text-slate-800">
                {storyProcessing
                  ? 'Enhancing photo to HD...'
                  : 'Upload Dish Photo or Cooking Video'}
              </span>
              <input
                type="file"
                accept="image/*,video/*"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  setStoryError('');
                  setStoryProcessing(true);
                  try {
                    if (file.type.startsWith('video/')) {
                      const { thumbnailDataUrl, durationSec } =
                        await extractVideoMetadataAndThumbnail(file).catch(() => ({
                          thumbnailDataUrl: null,
                          durationSec: 15,
                        }));
                      if (onUploadVideo) {
                        const uploaded = await onUploadVideo(file, durationSec, 'story');
                        if (uploaded.videoUrl) {
                          setStoryVideo(uploaded.videoUrl);
                          setStoryImage(thumbnailDataUrl || ASSETS.dishFeast);
                        } else {
                          setStoryError(
                            uploaded.error || 'Could not upload story video. Please pick a shorter clip.'
                          );
                        }
                      } else if (file.size <= 2_800_000) {
                        const dataUrl = await new Promise<string>((resolve, reject) => {
                          const reader = new FileReader();
                          reader.onload = () =>
                            typeof reader.result === 'string'
                              ? resolve(reader.result)
                              : reject(new Error('Read failed'));
                          reader.onerror = () => reject(new Error('Read failed'));
                          reader.readAsDataURL(file);
                        });
                        setStoryVideo(dataUrl);
                        setStoryImage(thumbnailDataUrl || ASSETS.dishFeast);
                      } else {
                        setStoryError('Video is too large. Please select a clip under 3 MB.');
                      }
                      return;
                    }

                    const compressed = await compressFeedImageForCloud(file);
                    if (!compressed || compressed.length > 650_000) {
                      setStoryError('Story photo is too large after compression. Please pick a smaller image.');
                      return;
                    }
                    setStoryImage(compressed);
                    setStoryVideo('');
                  } catch (err) {
                    setStoryError(
                      err instanceof Error ? err.message : 'Could not process story photo or video.'
                    );
                  } finally {
                    setStoryProcessing(false);
                  }
                }}
                className="hidden"
              />
            </label>

            {storyError && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                {storyError}
              </div>
            )}

            {storyImage && !storyVideo && (
              <div className="space-y-1">
                <img src={storyImage} alt="Story preview" className="w-full max-h-48 object-cover rounded-lg" />
                <p className="text-[11px] text-emerald-700 font-medium">
                  HD enhanced · Active for 24 hours
                </p>
              </div>
            )}
            {storyVideo && (
              <video src={storyVideo} controls className="w-full max-h-48 rounded-lg bg-slate-950" />
            )}

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Story Caption *</span>
              <input
                type="text"
                required
                value={storyTitle}
                onChange={(e) => setStoryTitle(e.target.value)}
                placeholder="e.g. Prepping 40-yolk tagliolini for dinner service"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateStoryModal(false)}
                className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={storyProcessing || storySubmitting || (!storyImage && !storyVideo)}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer disabled:opacity-50"
              >
                {storyProcessing ? 'Processing...' : storySubmitting ? 'Uploading...' : 'Share Story'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Instagram / Facebook Full-Screen Story Viewer (Progress Bars, Tap Next/Prev, Reactions, Like & Comments) */}
      {activeStory && (() => {
        const storyChef = chefs.find((c) => c.id === activeStory.chefId);
        const isStoryChefOnline = isChefOnlineOnWebsite(storyChef);
        const isOwnStory = activeStory.chefId === currentChef.id;
        const storyLikes = activeStory.likes || 0;
        const storyViews = activeStory.views || 1;
        const storyComments = activeStory.comments || [];
        const latestComment =
          storyComments.length > 0 ? storyComments[storyComments.length - 1] : null;

        const handleStoryCommentSubmit = (e: React.FormEvent) => {
          e.preventDefault();
          const trimmed = storyCommentInput.trim();
          if (!trimmed || !onAddStoryComment) return;
          onAddStoryComment(activeStory.id, trimmed);
          setStoryCommentInput('');
          setStoryCommentsOpen(true);
        };

        const handleQuickReaction = (emoji: string) => {
          if (onAddStoryComment) {
            onAddStoryComment(activeStory.id, emoji);
          }
          if (!activeStory.likedByMe && onToggleLikeStory) {
            onToggleLikeStory(activeStory.id);
          }
          setStoryHeartBurst(true);
          window.setTimeout(() => setStoryHeartBurst(false), 650);
        };

        const triggerStoryDoubleTapOrNav = (e: React.MouseEvent<HTMLDivElement>) => {
          const now = Date.now();
          const isDouble = now - lastStoryTapRef.current < 280;
          lastStoryTapRef.current = now;
          if (isDouble) {
            if (!activeStory.likedByMe && onToggleLikeStory) {
              onToggleLikeStory(activeStory.id);
            }
            setStoryHeartBurst(true);
            window.setTimeout(() => setStoryHeartBurst(false), 650);
            return;
          }
          if (storyCommentsOpen) {
            setStoryCommentsOpen(false);
            return;
          }
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
          if (relX < 0.28) {
            goToStoryByIndex(activeStoryIndex - 1);
          } else if (relX > 0.72) {
            goToStoryByIndex(activeStoryIndex + 1);
          } else {
            setStoryPaused((p) => !p);
          }
        };

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 sm:p-4"
            onClick={() => {
              setActiveStoryId(null);
              setStoryCommentsOpen(false);
            }}
          >
            {/* Desktop Previous Story Button */}
            {activeStoryIndex > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  goToStoryByIndex(activeStoryIndex - 1);
                }}
                aria-label="Previous story"
                className="hidden sm:flex items-center justify-center w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white mr-3 cursor-pointer shrink-0"
              >
                <ChevronLeft className="w-6 h-6" />
              </button>
            )}

            <div
              onClick={(e) => e.stopPropagation()}
              className="relative w-full h-[100dvh] sm:h-[88vh] sm:max-w-[430px] sm:rounded-2xl overflow-hidden bg-black sm:border sm:border-white/15 shadow-2xl flex flex-col select-none"
            >
              {/* Segmented Top Story Progress Bars */}
              <div className="absolute top-2.5 left-3 right-3 z-30 flex items-center gap-1.5 pointer-events-none">
                {stories.map((st, idx) => {
                  const pct =
                    idx < activeStoryIndex
                      ? 100
                      : idx === activeStoryIndex
                      ? storyProgressPct
                      : 0;
                  return (
                    <div
                      key={st.id}
                      className="flex-1 h-0.5 rounded-full bg-white/30 overflow-hidden"
                    >
                      <div
                        className="h-full bg-white rounded-full transition-[width] duration-75 ease-linear"
                        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                      />
                    </div>
                  );
                })}
              </div>

              {/* Top Story Author & Action Header */}
              <div className="pt-6 pb-8 px-3.5 flex items-center justify-between gap-2 bg-gradient-to-b from-black/85 via-black/45 to-transparent absolute top-0 left-0 right-0 z-20">
                <button
                  type="button"
                  onClick={() => {
                    const found = chefs.find((c) => c.id === activeStory.chefId);
                    setActiveStoryId(null);
                    setStoryCommentsOpen(false);
                    if (found) onSelectChef(found);
                  }}
                  className="flex items-center gap-2.5 text-left cursor-pointer min-w-0 flex-1"
                >
                  <div className="relative shrink-0">
                    <ResilientImage
                      src={activeStory.chefAvatar}
                      alt={activeStory.chefName}
                      className="w-9 h-9 rounded-full object-cover object-top ring-2 ring-[#E86F24]"
                    />
                    {isStoryChefOnline && (
                      <span
                        className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-slate-900"
                        title="Online now"
                        aria-label="Online now"
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-white truncate drop-shadow">
                        {activeStory.chefName}
                      </p>
                      {activeStory.isBoosted && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/95 text-[9px] font-semibold text-white inline-flex items-center gap-0.5 shrink-0">
                          <Sparkles className="w-2.5 h-2.5" />
                          Boosted
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-white/80 truncate drop-shadow">
                      {activeStory.timeAgo} · {formatStoryTimeRemaining(activeStory)} ·{' '}
                      <Eye className="w-3 h-3 inline -mt-0.5 mx-0.5" />
                      {storyViews.toLocaleString()}
                    </p>
                  </div>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  {!activeStory.mediaVideo && (
                    <button
                      type="button"
                      onClick={() => setStoryPaused((p) => !p)}
                      aria-label={storyPaused ? 'Resume story' : 'Pause story'}
                      className="w-9 h-9 rounded-full text-white hover:bg-white/15 inline-flex items-center justify-center cursor-pointer"
                    >
                      {storyPaused ? (
                        <Play className="w-4 h-4 fill-white" />
                      ) : (
                        <Pause className="w-4 h-4" />
                      )}
                    </button>
                  )}

                  {isOwnStory && onDeleteStory ? (
                    <button
                      type="button"
                      onClick={() => {
                        const idToDelete = activeStory.id;
                        setActiveStoryId(null);
                        setStoryCommentsOpen(false);
                        onDeleteStory(idToDelete);
                      }}
                      aria-label="Delete story"
                      className="w-9 h-9 rounded-full text-rose-300 hover:bg-rose-500/20 inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const found = chefs.find((c) => c.id === activeStory.chefId);
                        setActiveStoryId(null);
                        setStoryCommentsOpen(false);
                        if (found) onOpenPrivateChat(found);
                      }}
                      className="px-2.5 h-8 rounded-full bg-white/15 hover:bg-white/25 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      Message
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setActiveStoryId(null);
                      setStoryCommentsOpen(false);
                    }}
                    className="w-10 h-10 rounded-full text-white hover:bg-white/15 inline-flex items-center justify-center cursor-pointer"
                    aria-label="Close story"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Main Story Media Canvas (tap left=prev, center=pause, right=next, double-tap=like) */}
              <div
                className="relative flex-1 bg-black overflow-hidden"
                onClick={triggerStoryDoubleTapOrNav}
              >
                {activeStory.mediaVideo ? (
                  <video
                    src={activeStory.mediaVideo}
                    controls
                    autoPlay
                    playsInline
                    onClick={(e) => e.stopPropagation()}
                    onEnded={() => goToStoryByIndex(activeStoryIndex + 1)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <ResilientImage
                    src={activeStory.mediaImage}
                    alt={activeStory.title}
                    className="w-full h-full object-cover"
                  />
                )}

                {storyHeartBurst && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-20">
                    <Heart className="w-24 h-24 text-rose-500 fill-rose-500 animate-ping opacity-90" />
                  </div>
                )}
              </div>

              {/* Instagram / Facebook Bottom Scrim + Caption + Slide-up Comments + Reply & Like Bar */}
              <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/75 to-transparent pt-10 px-3.5 pb-[max(0.9rem,env(safe-area-inset-bottom))] space-y-2.5">
                {/* Expandable Comments Sheet inside Story */}
                {storyCommentsOpen && (
                  <div className="bg-slate-950/90 backdrop-blur-md border border-white/15 rounded-xl p-3 space-y-2 max-h-56 overflow-y-auto">
                    <div className="flex items-center justify-between pb-1.5 border-b border-white/10">
                      <span className="text-xs font-semibold text-white">
                        Story Comments ({storyComments.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setStoryCommentsOpen(false)}
                        className="text-[11px] text-slate-300 hover:text-white cursor-pointer"
                      >
                        Hide
                      </button>
                    </div>
                    {storyComments.length === 0 ? (
                      <p className="text-xs text-slate-400 py-2">
                        No comments yet. Be the first chef to reply!
                      </p>
                    ) : (
                      storyComments.map((c) => (
                        <div key={c.id} className="text-xs space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-white truncate">{c.author}</span>
                            <span className="text-[10px] text-slate-400 shrink-0">{c.time}</span>
                          </div>
                          <p className="text-slate-200 break-words">{c.text}</p>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Story Caption + Latest Comment Preview */}
                <div className="space-y-1">
                  <p className="text-xs text-white font-medium leading-snug drop-shadow">
                    {activeStory.title}
                  </p>
                  {!storyCommentsOpen && latestComment && (
                    <button
                      type="button"
                      onClick={() => setStoryCommentsOpen(true)}
                      className="w-full text-left text-[11px] text-white/85 bg-white/10 hover:bg-white/15 rounded-lg px-2.5 py-1.5 truncate cursor-pointer"
                    >
                      <span className="font-semibold text-white">{latestComment.author}:</span>{' '}
                      {latestComment.text}
                    </button>
                  )}
                </div>

                {/* Quick Reactions Row */}
                <div className="flex items-center gap-2">
                  {['❤️', '🔥', '👨‍🍳', '👏'].map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleQuickReaction(emoji)}
                      className="h-8 px-2.5 rounded-full bg-white/10 hover:bg-white/25 text-sm transition-transform active:scale-125 cursor-pointer"
                      aria-label={`React ${emoji}`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>

                {/* Instagram / Facebook Bottom Thumb-Zone Bar: Reply Input + Comment Toggle + Like Heart */}
                <div className="flex items-center gap-2">
                  {onAddStoryComment && (
                    <form onSubmit={handleStoryCommentSubmit} className="flex-1 flex items-center gap-1.5 min-w-0">
                      <input
                        ref={storyCommentInputRef}
                        type="text"
                        value={storyCommentInput}
                        onFocus={() => setStoryInputFocused(true)}
                        onBlur={() => setStoryInputFocused(false)}
                        onChange={(e) => setStoryCommentInput(e.target.value)}
                        placeholder="Comment on story..."
                        maxLength={400}
                        className="flex-1 min-w-0 min-h-[44px] px-4 py-2 text-xs bg-white/12 text-white placeholder:text-white/75 border border-white/30 rounded-full focus:outline-none focus:border-white focus:bg-black/60"
                      />
                      {storyCommentInput.trim() && (
                        <button
                          type="submit"
                          aria-label="Send story comment"
                          className="min-w-[44px] min-h-[44px] rounded-full bg-[#E86F24] hover:bg-[#C85814] text-white inline-flex items-center justify-center cursor-pointer shrink-0"
                        >
                          <Send className="w-4 h-4" />
                        </button>
                      )}
                    </form>
                  )}

                  <button
                    type="button"
                    onClick={() => setStoryCommentsOpen((prev) => !prev)}
                    aria-label="View story comments"
                    className={`min-h-[44px] px-3 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0 tabular-nums transition-colors ${
                      storyCommentsOpen
                        ? 'bg-white text-slate-900'
                        : 'bg-white/15 hover:bg-white/25 text-white'
                    }`}
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>{storyComments.length}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleLikeStory?.(activeStory.id)}
                    aria-label={activeStory.likedByMe ? 'Unlike story' : 'Like story'}
                    className={`min-h-[44px] px-3.5 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0 tabular-nums transition-transform active:scale-110 ${
                      activeStory.likedByMe
                        ? 'bg-rose-600 text-white'
                        : 'bg-white/15 hover:bg-white/25 text-white'
                    }`}
                  >
                    <Heart
                      className={`w-4 h-4 ${
                        activeStory.likedByMe ? 'fill-white text-white' : 'text-white'
                      }`}
                    />
                    <span>{storyLikes.toLocaleString()}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Desktop Next Story Button */}
            {activeStoryIndex < stories.length - 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  goToStoryByIndex(activeStoryIndex + 1);
                }}
                aria-label="Next story"
                className="hidden sm:flex items-center justify-center w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white ml-3 cursor-pointer shrink-0"
              >
                <ChevronRight className="w-6 h-6" />
              </button>
            )}
          </div>
        );
      })()}

      {/* Create Community Modal */}
      {showCreateGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreateGroupSubmit}
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-editorial text-2xl text-slate-900">Create Chef Community</h3>
              <button
                type="button"
                onClick={() => setShowCreateGroup(false)}
                className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Community Name</span>
              <input
                type="text"
                required
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="e.g. Global Sourdough & Fermentation Guild"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Focus Area</span>
              <input
                type="text"
                value={groupCat}
                onChange={(e) => setGroupCat(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Description</span>
              <textarea
                rows={3}
                required
                value={groupDesc}
                onChange={(e) => setGroupDesc(e.target.value)}
                placeholder="What recipes, books, menus, or videos should chefs share here?"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </label>
            <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg cursor-pointer">
              <ImagePlus className="w-4 h-4 text-[#E86F24]" />
              {groupCover ? 'Cover photo ready' : 'Upload cover photo (optional)'}
              <input
                type="file"
                accept="image/*"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    const compressed = await compressFeedImageForCloud(f);
                    setGroupCover(compressed);
                  } catch {
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === 'string') setGroupCover(reader.result);
                    };
                    reader.readAsDataURL(f);
                  }
                }}
                className="hidden"
              />
            </label>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateGroup(false)}
                className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-sm font-semibold text-white bg-[#E86F24] hover:bg-[#C85814] rounded-lg cursor-pointer"
              >
                Create Community
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
