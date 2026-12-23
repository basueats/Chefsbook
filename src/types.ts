export type NavSection =
  | 'feed'
  | 'reels'
  | 'media'
  | 'recipes'
  | 'books'
  | 'jobs'
  | 'chefs'
  | 'messages'
  | 'admin';

export interface ChefStoryComment {
  id: string;
  author: string;
  text: string;
  time: string;
}

export interface ChefStory {
  id: string;
  chefId: string;
  authorUid?: string;
  chefName: string;
  chefAvatar: string;
  chefWorkplace: string;
  title: string;
  mediaImage: string;
  mediaVideo?: string;
  timeAgo: string;
  createdAtMs?: number;
  expiresAtMs?: number;
  likes?: number;
  likedByMe?: boolean;
  likedByIds?: string[];
  views?: number;
  boostScore?: number;
  isBoosted?: boolean;
  comments?: ChefStoryComment[];
}

export type PostCategory =
  | 'Recipe'
  | 'Book'
  | 'Menu'
  | 'Cooking Video'
  | 'Photo'
  | 'Job Posting'
  | 'General';

export type ChefAccountStatus = 'active' | 'restricted' | 'hidden' | 'blocked';

export interface Chef {
  id: string;
  name: string;
  email: string;
  phone: string;
  currentWorkplace: string;
  title: string;
  city: string;
  country: string;
  avatar: string;
  cuisines: string[];
  experienceYears: number;
  verified: boolean;
  emailVerified?: boolean;
  emailVerifiedAt?: string;
  profileCompleted?: boolean;
  registeredAt?: string;
  lastLoginAt?: string;
  bio: string;
  languages: string[];
  headline?: string;
  certifications?: string[];
  learning?: string[];
  skills?: string[];
  awards?: string[];
  availability?: string;
  websiteUrl?: string;
  introVideoUrl?: string;
  introVideoDurationSec?: number;
  introVideoTitle?: string;
  avatarLocked?: boolean;
  followersCount?: number;
  followingCount?: number;
  loginCount?: number;
  profileDetailsAdded?: boolean;
  firebaseUid?: string;
  e2eePublicKey?: string;
  isOnline?: boolean;
  lastActiveAtMs?: number;
  accountStatus?: ChefAccountStatus;
  moderationReason?: string;
  moderatedAt?: string;
}

export interface GroundingSource {
  title: string;
  url: string;
}

export type JobTimeframe = 'all' | 'hours' | 'week' | 'month';

export interface LiveJobsSyncMeta {
  lastSyncedAt: string | null;
  nextSyncAt: string;
  isSyncing: boolean;
  error: string | null;
  regionQuery: string;
  timeframe?: JobTimeframe;
}

export interface CulinaryJob {
  id: string;
  title: string;
  organization: string;
  city: string;
  country: string;
  employmentType: 'Full-Time' | 'Contract' | 'Private Household' | 'Event Seasonal';
  cuisineFocus: string;
  salaryRangeUsd: string;
  postedDate: string;
  postedHoursAgo?: number;
  recencyBucket?: 'hours' | 'week' | 'month';
  applicantsCount: number;
  status: 'Open' | 'Interviewing' | 'Filled';
  description: string;
  requirements: string[];
  originalAdUrl: string;
  sourcePlatform: string;
  isLiveSynced?: boolean;
  fetchedAt?: string;
}

export interface CommunityGroup {
  id: string;
  name: string;
  slug: string;
  description: string;
  category: string;
  creatorName: string;
  memberCount: number;
  joined: boolean;
  coverImage: string;
}

export type ChefReactionType = 'like' | 'fire' | 'chef' | 'clap' | 'yum';

export interface CommunityPost {
  id: string;
  communityId?: string;
  communityName?: string;
  authorId: string;
  authorName: string;
  authorRole: string;
  authorWorkplace: string;
  authorExperienceYears: number;
  authorAvatar: string;
  city: string;
  category: PostCategory;
  title: string;
  body: string;
  image?: string;
  video?: string;
  embedUrl?: string;
  embedType?: 'video' | 'linkedin' | 'instagram';
  externalUrl?: string;
  sourceLabel?: string;
  sourcePlatform?:
    | 'reddit'
    | 'linkedin'
    | 'instagram'
    | 'facebook'
    | 'youtube'
    | 'allrecipes'
    | 'chefest'
    | 'gronda'
    | 'sidechef'
    | 'foodinfluencers'
    | 'foodiesnchefs'
    | 'chefslink'
    | 'thechefandthedish'
    | 'chefpin'
    | 'chefsmastery'
    | 'iuoamc'
    | 'ecg'
    | 'influencersclub'
    | 'takeachef'
    | 'robochef'
    | 'greatlist'
    | 'eatthistv'
    | 'dalstrong'
    | 'substack'
    | 'tastemade'
    | 'miummium'
    | 'cozymeal'
    | 'wikidata'
    | 'mastodon'
    | 'news';
  isExtracted?: boolean;
  isUserPost?: boolean;
  playCount?: number;
  verifiedAuthor?: boolean;
  timestamp: string;
  createdAtMs?: number;
  editedAtMs?: number;
  likes: number;
  views?: number;
  shares?: number;
  reactions?: Partial<Record<ChefReactionType, number>>;
  myReaction?: ChefReactionType | null;
  feedReason?: string;
  boostScore?: number;
  isBoosted?: boolean;
  algorithmScore?: number;
  likedByMe: boolean;
  upvotes: number;
  userVote: -1 | 0 | 1;
  savedByMe: boolean;
  comments: { id: string; author: string; text: string; time: string }[];
}

export interface ExternalFeedMeta {
  lastSyncedAt: string | null;
  error: string | null;
  sourceUrls: string[];
}

export interface ExternalFeedsResponse {
  media: CommunityPost[];
  recipes: CommunityPost[];
  books: CommunityPost[];
  videos?: CommunityPost[];
  reels?: CommunityPost[];
  social?: CommunityPost[];
  meta: {
    media: ExternalFeedMeta;
    recipes: ExternalFeedMeta;
    books: ExternalFeedMeta;
    videos?: ExternalFeedMeta;
    reels?: ExternalFeedMeta;
    social?: ExternalFeedMeta;
  };
}

export interface DirectMessage {
  id: string;
  sender: 'me' | 'them';
  text: string;
  image?: string;
  time: string;
  createdAtMs?: number;
  status?: 'sending' | 'sent' | 'delivered' | 'seen';
  deliveredAtMs?: number;
  seenAtMs?: number;
  notificationSent?: boolean;
  pushDeliveredCount?: number;
  encrypted?: boolean;
  ciphertext?: string;
  iv?: string;
  e2eeVersion?: string;
  senderPublicKey?: string;
  recipientPublicKey?: string;
}

export interface MessageThread {
  id: string;
  participantId: string;
  participantName: string;
  participantRole: string;
  participantWorkplace: string;
  participantExperienceYears: number;
  participantAvatar: string;
  unread: boolean;
  messages: DirectMessage[];
}

export interface FeedPostsPageResponse {
  posts: CommunityPost[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  totalAllPosts: number;
  categoryCounts: Record<string, number>;
  communityCounts: Record<string, number>;
  shardRouted?: number;
}

export interface ChefsPageResponse {
  chefs: Chef[];
  total: number;
  registeredCount: number;
  totalEmailVerified?: number;
  networkCapacity?: number;
  page: number;
  limit: number;
  hasMore: boolean;
}
export type ChefNotificationType = 'message' | 'friend' | 'post' | 'comment' | 'like' | 'profile';

export interface ChefNotification {
  id: string;
  recipientId: string;
  type: ChefNotificationType;
  actorId: string;
  actorName: string;
  actorAvatar: string;
  title: string;
  body: string;
  createdAt: string;
  createdAtMs: number;
  read: boolean;
  targetSection: NavSection;
  targetId?: string;
  linkUrl?: string;
  priority?: 'high' | 'normal';
  messageId?: string;
}
