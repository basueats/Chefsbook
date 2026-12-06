import {
  Chef,
  ChefStory,
  CommunityGroup,
  CommunityPost,
  CulinaryJob,
  MessageThread,
  PostCategory,
} from '../types';

import { REAL_CHEF_PHOTOS } from './realPhotos';

export const ASSETS = {
  heroDining: REAL_CHEF_PHOTOS.kitchenBrigade,
  chefJulian: REAL_CHEF_PHOTOS.chefJulian,
  chefNadia: REAL_CHEF_PHOTOS.chefNadia,
  chefMarco: REAL_CHEF_PHOTOS.chefMarco,
  chefHana: REAL_CHEF_PHOTOS.chefHana,
  dishFeast: REAL_CHEF_PHOTOS.kitchenTeamRecipe,
  dishPastry: REAL_CHEF_PHOTOS.pastryBench,
  dishPasta: REAL_CHEF_PHOTOS.pastaPlate,
} as const;

export function autoClassifyPost(params: {
  title: string;
  body: string;
  hasVideo: boolean;
  hasImage: boolean;
  hasJobUrl: boolean;
  selectedMode: 'Auto' | PostCategory;
}): PostCategory {
  if (params.selectedMode !== 'Auto') {
    return params.selectedMode;
  }
  const text = `${params.title} ${params.body}`.toLowerCase();

  if (
    params.hasJobUrl ||
    /\b(hiring|job|vacancy|sous chef wanted|head chef wanted|salary|apply now|looking for a chef|opening at)\b/.test(
      text
    )
  ) {
    return 'Job Posting';
  }
  if (
    /\b(book|cookbook|author|edition|isbn|reading|chapter|larousse|on food and cooking|culinary library)\b/.test(
      text
    )
  ) {
    return 'Book';
  }
  if (
    /\b(menu|tasting menu|course 1|courses|prix fixe|amuse-bouche|degustation|banquet menu)\b/.test(
      text
    )
  ) {
    return 'Menu';
  }
  if (
    /\b(recipe|ingredients|grams|tbsp|tsp|preheat|marinate|simmer|dough|hydration|method:|yield:)\b/.test(
      text
    )
  ) {
    return 'Recipe';
  }
  if (params.hasVideo) {
    return 'Cooking Video';
  }
  if (params.hasImage) {
    return 'Photo';
  }
  return 'General';
}

// Zero fake accounts, zero fake stories, zero fake messages — only real registered chefs & real user activity.
export const INITIAL_CHEFS: Chef[] = [];
export const INITIAL_POSTS: CommunityPost[] = [];
export const INITIAL_STORIES: ChefStory[] = [];
export const INITIAL_MESSAGES: MessageThread[] = [];
export const INITIAL_JOBS: CulinaryJob[] = [];

export const CONNECTED_FACEBOOK_GROUPS = [
  {
    id: 'fb-grp-chefs-1',
    name: 'Global Chefs Community Group',
    subtitle: 'Facebook Chef Group',
    shareUrl: 'https://www.facebook.com/share/g/1GTwpLXvFK/',
    resolvedUrl: 'https://www.facebook.com/groups/274370042589560/',
    embedSupported: false,
  },
  {
    id: 'fb-grp-hospitality-2',
    name: 'Sindicatul Ospitalitatii — Chefs & Hospitality',
    subtitle: 'Facebook Hospitality Group',
    shareUrl: 'https://www.facebook.com/share/g/1dWoZsNQP9/',
    resolvedUrl: 'https://www.facebook.com/groups/sindicatulospitalitatii/',
    embedSupported: false,
  },
  {
    id: 'fb-page-gronda-3',
    name: 'Gronda — Culinary Creations & Chefs',
    subtitle: 'Facebook Culinary Page',
    shareUrl: 'https://www.facebook.com/share/1AJpLEf4xP/',
    resolvedUrl: 'https://www.facebook.com/GrondaEN',
    embedSupported: true,
    embedPluginUrl:
      'https://www.facebook.com/plugins/page.php?href=https%3A%2F%2Fwww.facebook.com%2FGrondaEN&tabs=timeline&width=500&height=560&small_header=true&adapt_container_width=true&hide_cover=false&show_facepile=false',
  },
] as const;

export const INITIAL_COMMUNITIES: CommunityGroup[] = [
  {
    id: 'grp-videos',
    name: 'Chef Cooking Videos & Techniques',
    slug: 'c/chef-videos',
    description:
      'Embedded full-length kitchen technique videos, knife work, plating breakdowns, and masterclasses from working chefs.',
    category: 'Cooking Videos',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: ASSETS.dishFeast,
  },
  {
    id: 'grp-photos',
    name: 'Real Kitchen & Dish Photography',
    slug: 'c/kitchen-photos',
    description:
      'Original food photography, plated dishes, pastry benches, and live restaurant moments.',
    category: 'Photography',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: ASSETS.dishPastry,
  },
  {
    id: 'grp-recipes',
    name: 'Allrecipes & Tested Formulas',
    slug: 'c/global-recipes',
    description:
      'Embedded real recipes with full ingredient lists, method notes, and original dish photos.',
    category: 'Recipes',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: ASSETS.dishPasta,
  },
  {
    id: 'grp-books',
    name: 'Chefest Culinary Books Library',
    slug: 'c/culinary-books',
    description:
      'Embedded culinary reference books, pastry manuals, and kitchen library titles from Chefest.',
    category: 'Books',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: ASSETS.heroDining,
  },
  {
    id: 'grp-social',
    name: 'Global Chef Social Live Feeds',
    slug: 'c/global-chef-social',
    description:
      'Live embedded updates synced directly from Worldchefs, LinkedIn chef hashtags, Instagram chef pages, Facebook chef communities, and culinary Reddit feeds.',
    category: 'Live Social',
    creatorName: 'Chefsbook',
    memberCount: 1,
    joined: true,
    coverImage: ASSETS.dishFeast,
  },
];
