import { CommunityPost, PostCategory } from '../types';
import { ASSETS } from './seedData';

const CITIES = [
  'Dubai, UAE',
  'Lyon, France',
  'London, UK',
  'Riyadh, Saudi Arabia',
  'Paris, France',
  'Tokyo, Japan',
  'New York, USA',
  'Singapore, Singapore',
  'Mumbai, India',
  'Bologna, Italy',
  'Bangkok, Thailand',
  'Barcelona, Spain',
];

const CHEF_NAMES = [
  'Julian Moreau',
  'Nadia Al-Sabah',
  'Marco Bellini',
  'Hana Takahashi',
  'Claire Laurent',
  'Kenji Watanabe',
  'Amira Farouk',
  'Lorenzo Conti',
  'Priya Nair',
  'Mateo Fernandez',
  'Sofia Alvarez',
  'Rami Haddad',
];

const CHEF_ROLES = [
  'Executive Chef',
  'Executive Sous Chef',
  'Head Pastry Chef',
  'Chef de Cuisine',
  'Culinary Director',
  'Master Pastaia & Chef',
];

const WORKPLACES = [
  'Four Seasons Culinary Collective',
  'Atelier Gastronomique',
  'Mandarin Oriental Kitchen',
  'Saffron & Hearth Dining Group',
  'Le Jardin Patisserie Lab',
  'Pacific Kaiseki Studio',
];

const AVATARS = [
  ASSETS.chefJulian,
  ASSETS.chefNadia,
  ASSETS.chefMarco,
  ASSETS.chefHana,
];

const DISH_IMAGES = [
  ASSETS.heroDining,
  ASSETS.dishFeast,
  ASSETS.dishPastry,
  ASSETS.dishPasta,
];

interface FallbackTemplate {
  communityId: string;
  communityName: string;
  category: PostCategory;
  titlePrefix: string;
  dishes: string[];
  image?: string;
}

const TEMPLATES: FallbackTemplate[] = [
  {
    communityId: 'grp-recipes',
    communityName: 'c/global-recipes',
    category: 'Recipe',
    titlePrefix: 'Prep Formula',
    dishes: [
      '40-Yolk Hand-Rolled Tagliolini',
      'Fermented Black Garlic & Yuzu Tare',
      '74% Hydration Wood-Fired Levantine Flatbread',
      'Clarified Saffron Consomme with Lobster Quenelle',
      '24-Hour Koji-Cured Duck Breast',
      'Brown Butter Pistachio Financier Base',
    ],
    image: ASSETS.dishPasta,
  },
  {
    communityId: 'grp-books',
    communityName: 'c/culinary-books',
    category: 'Book',
    titlePrefix: 'Kitchen Library Review',
    dishes: [
      'On Food and Cooking — Emulsion & Protein Chapters',
      'The Noma Guide to Fermentation — Amino Pastes',
      'Larousse Gastronomique — Classical Mother Sauces',
      'Salt, Fat, Acid, Heat — Seasoning Timing Notes',
      'Garde Manger: The Art & Craft of the Cold Kitchen',
    ],
    image: ASSETS.heroDining,
  },
  {
    communityId: 'grp-menus',
    communityName: 'c/tasting-menus',
    category: 'Menu',
    titlePrefix: 'Tasting Menu Share',
    dishes: [
      '7-Course Red Sea Autumn Seafood Degustation',
      'Winter Truffle & Aged Parmigiano Tasting Menu',
      'Zero-Waste Plant-Forward 6-Course Menu',
      'Private Estate Diplomatic Banquet (Halal)',
    ],
    image: ASSETS.dishPastry,
  },
  {
    communityId: 'grp-videos',
    communityName: 'c/kitchen-videos',
    category: 'Cooking Video',
    titlePrefix: 'Pass Reel Breakdown',
    dishes: [
      'Binchotan Sear & Resting Rack Workflow During Peak',
      'Classic Tourne Knife Precision & Trim Recovery',
      'Emulsifying Beurre Blanc Without Splitting at 68°C',
      '30-Second Fine-Dining Tweezers & Sauce Quenelle',
    ],
    image: ASSETS.dishFeast,
  },
  {
    communityId: 'grp-sustainable',
    communityName: 'c/sustainable-kitchen',
    category: 'Photo',
    titlePrefix: 'Zero-Waste Prep',
    dishes: [
      'Roasted Cauliflower Leaf & Stem Garum Batch',
      'Citrus Peel Oleosaccharum & Herb Stem Oils',
      'Fish Bone & Shellfish Trim Fumets Without Waste',
      'Day-Old Sourdough Miso Fermentation Jar',
    ],
    image: ASSETS.heroDining,
  },
  {
    communityId: 'grp-pastry',
    communityName: 'c/pastry-atelier',
    category: 'Photo',
    titlePrefix: 'Pastry Bench Note',
    dishes: [
      '27-Layer Pain au Chocolat Honeycomb Cross-Section',
      'Damascus Rose & Iranian Pistachio Paris-Brest',
      '82% Butterfat Tourage Beurre Dry-Sheet Lamination',
      'Valrhona 70% Guanaja Souffle Pass Timing',
    ],
    image: ASSETS.dishPastry,
  },
  {
    communityId: 'grp-private',
    communityName: 'c/private-estate-chefs',
    category: 'General',
    titlePrefix: 'Private Dining Log',
    dishes: [
      'Provisioning Fresh Line-Caught Fish Across Island Ports',
      'Designing Low-Glycemic Athlete Recovery Menus',
      'Managing 16-Guest Formal Silver Service Solo',
    ],
    image: ASSETS.dishFeast,
  },
  {
    communityId: 'grp-brigade',
    communityName: 'c/brigade-operations',
    category: 'Job Posting',
    titlePrefix: 'Brigade Opening',
    dishes: [
      'Hiring Sous Chef — Luxury Hotel All-Day & Grill Pass',
      'Pastry Chef de Partie Needed for Boutique Bakery',
      'Executive Head Chef — New Mediterranean Opening',
      'Private Family Chef — Full-Time Relocation Included',
    ],
  },
];

let cachedFallbackPosts: CommunityPost[] | null = null;

export function getFallbackCommunityPosts(): CommunityPost[] {
  if (cachedFallbackPosts) return cachedFallbackPosts;
  const posts: CommunityPost[] = [];
  for (let i = 0; i < 500; i++) {
    const tpl = TEMPLATES[i % TEMPLATES.length];
    const dish = tpl.dishes[Math.floor(i / TEMPLATES.length) % tpl.dishes.length];
    const city = CITIES[i % CITIES.length];
    const chefName = CHEF_NAMES[(i * 3) % CHEF_NAMES.length];
    const hoursAgo = Math.floor(i / 4) + 1;
    const timestamp =
      hoursAgo < 24
        ? `${hoursAgo}h ago`
        : hoursAgo < 168
        ? `${Math.floor(hoursAgo / 24)}d ago`
        : `${Math.floor(hoursAgo / 168)}w ago`;
    const suffix = i >= TEMPLATES.length * tpl.dishes.length ? ` · Edition ${Math.floor(i / TEMPLATES.length) + 1}` : '';

    posts.push({
      id: `comm-post-${(i + 1).toString().padStart(4, '0')}`,
      communityId: tpl.communityId,
      communityName: tpl.communityName,
      authorId: `chef-fb-${(i % 12) + 1}`,
      authorName: chefName,
      authorRole: CHEF_ROLES[i % CHEF_ROLES.length],
      authorWorkplace: `${WORKPLACES[i % WORKPLACES.length]}, ${city.split(',')[0]}`,
      authorExperienceYears: 5 + (i % 18),
      authorAvatar: AVATARS[i % AVATARS.length],
      city,
      category: tpl.category,
      title: `${tpl.titlePrefix}: ${dish}${suffix}`,
      body: `Shared from ${city} service prep (Batch #${i + 101}). Verified kitchen notes, food-cost balance, and consistent pass execution across stations.`,
      image: tpl.image || (i % 5 === 0 ? DISH_IMAGES[i % DISH_IMAGES.length] : undefined),
      externalUrl: tpl.category === 'Job Posting' ? 'https://www.linkedin.com/jobs/' : undefined,
      timestamp,
      likes: 12 + ((i * 7) % 145),
      likedByMe: false,
      upvotes: 18 + ((i * 11) % 210),
      userVote: 0,
      savedByMe: false,
      comments: [],
    });
  }
  cachedFallbackPosts = posts;
  return posts;
}

export function queryFallbackCommunityFeed(params: {
  page: number;
  limit: number;
  category: string;
  communityId: string;
  sort: 'new' | 'top';
  q: string;
  userPosts?: CommunityPost[];
}) {
  const all = [...(params.userPosts || []), ...getFallbackCommunityPosts()];
  const categoryCounts: Record<string, number> = {
    All: all.length,
    Recipe: 0,
    Book: 0,
    Menu: 0,
    'Cooking Video': 0,
    Photo: 0,
    'Job Posting': 0,
    General: 0,
    Saved: 0,
  };
  const communityCounts: Record<string, number> = {};
  const q = params.q.trim().toLowerCase();
  const filtered: CommunityPost[] = [];

  for (const post of all) {
    categoryCounts[post.category] = (categoryCounts[post.category] || 0) + 1;
    if (post.savedByMe) categoryCounts.Saved += 1;
    if (post.communityId) {
      communityCounts[post.communityId] = (communityCounts[post.communityId] || 0) + 1;
    }
    if (params.communityId !== 'all' && post.communityId !== params.communityId) continue;
    if (params.category === 'Saved') {
      if (!post.savedByMe) continue;
    } else if (params.category !== 'All' && post.category !== params.category) {
      continue;
    }
    if (q) {
      const hit =
        post.title.toLowerCase().includes(q) ||
        post.body.toLowerCase().includes(q) ||
        post.authorName.toLowerCase().includes(q) ||
        post.city.toLowerCase().includes(q);
      if (!hit) continue;
    }
    filtered.push(post);
  }

  if (params.sort === 'top') {
    filtered.sort((a, b) => b.upvotes - a.upvotes);
  }

  const start = (params.page - 1) * params.limit;
  const posts = filtered.slice(start, start + params.limit);

  return {
    posts,
    total: filtered.length,
    page: params.page,
    limit: params.limit,
    hasMore: start + posts.length < filtered.length,
    totalAllPosts: all.length,
    categoryCounts,
    communityCounts,
  };
}
