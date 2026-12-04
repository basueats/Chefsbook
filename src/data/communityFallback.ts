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
  'Head Chef',
  'Sous Chef',
  'Pastry Chef',
  'Chef-Owner',
  'Executive Chef',
  'Line & Pasta Chef',
];

const WORKPLACES = [
  'Bistro Moreau',
  'Al-Sabah Bakery & Pastry',
  'Trattoria Bellini',
  'Kuro Kitchen',
  'Saffron & Hearth',
  'Neighborhood Sourdough House',
];

const AVATARS = [
  ASSETS.chefJulian,
  ASSETS.chefNadia,
  ASSETS.chefMarco,
  ASSETS.chefHana,
];

const HUMAN_KITCHEN_PHOTOS = [
  ASSETS.dishFeast,
  ASSETS.dishPastry,
  ASSETS.dishPasta,
  ASSETS.heroDining,
];

interface HumanPostTemplate {
  communityId: string;
  communityName: string;
  category: PostCategory;
  titles: string[];
  bodies: ((city: string) => string)[];
  image?: string;
}

const TEMPLATES: HumanPostTemplate[] = [
  {
    communityId: 'grp-recipes',
    communityName: 'c/global-recipes',
    category: 'Recipe',
    titles: [
      'Finally nailed my grandmother’s 40-yolk tagliolini after two messy mornings',
      'The browned-butter pistachio cake that made a regular guest tear up tonight',
      'Honest question: how much salt do you actually put in your duck brine?',
      'After 3 failed tries, our wood-fired flatbread finally blistered right',
      'Simple 4-ingredient roasted mushroom broth we serve to staff when it rains',
      'Sharing my late mentor’s short rib braise—still tastes like home',
    ],
    bodies: [
      (city) =>
        `My forearms are completely dead from rolling dough since 7 AM here in ${city}, but watching the very first table go quiet on the first bite made every ache worth it. Happy to share exact gram weights if anyone wants to test it this weekend.`,
      (city) =>
        `Took us three weeks of tweaking in our tiny ${city} kitchen before the balance finally clicked. Funny how removing two fancy garnishes was the exact thing that made the dish sing.`,
      (city) =>
        `Whenever we have a rough shift in ${city}, we put a pot of this on the back burner for family meal. Nothing brings a tired brigade back to life faster than warm broth and crusty bread.`,
    ],
    image: ASSETS.dishPasta,
  },
  {
    communityId: 'grp-books',
    communityName: 'c/culinary-books',
    category: 'Book',
    titles: [
      'My 12-year-old copy of On Food and Cooking still has caramel stains on page 214',
      'What single cookbook genuinely changed the way you taste salt and acid?',
      'Gave my first apprentice a handwritten notebook plus Larousse before she moved cities',
      'Re-reading Ratio on a quiet Monday off—reminded me not to overthink simple food',
      'Books every young line cook should read before taking their first Sous Chef job',
    ],
    bodies: [
      (city) =>
        `Pulled this off the shelf in our ${city} office after dinner rush tonight. Half the pages are warped from steam, and there are pencil notes from three kitchens ago in the margins—best reminder of how far we have come.`,
      (city) =>
        `A junior cook in ${city} asked me what to study on her days off. Instead of handing her a 50-book reading list, we sat over espresso and marked up three chapters together.`,
    ],
    image: ASSETS.heroDining,
  },
  {
    communityId: 'grp-menus',
    communityName: 'c/tasting-menus',
    category: 'Menu',
    titles: [
      'Sat down with the whole crew over family meal to vote on our autumn menu',
      'Cut two over-complicated plates from our menu—our kitchen immediately smiled again',
      'Need honest eyes before we print our 5-course weekend menu tomorrow morning',
      'First time putting my childhood hometown stew on a fine-dining tasting menu',
    ],
    bodies: [
      (city) =>
        `Normally I write the seasonal changes alone on Sunday night in ${city}, but this time every station cook pitched one dish from their family table. Best energy we have had in the kitchen all year.`,
      (city) =>
        `Be brutally honest with me—we have a 55-seat dining room in ${city} and two people on hot pass. Does this progression flow cleanly or am I setting my grill cook up for a rough Saturday?`,
    ],
    image: ASSETS.dishFeast,
  },
  {
    communityId: 'grp-videos',
    communityName: 'c/kitchen-videos',
    category: 'Cooking Video',
    titles: [
      'Last ticket cleared on a 180-cover Saturday—everyone laughing at the pass',
      'Teaching our new 19-year-old commis how to listen to a pan before looking at a timer',
      'Five minutes before doors open: quiet kitchen, warm plates, deep breath',
      'Watching butter emulsify cleanly on the stove still makes me smile after 15 years',
    ],
    bodies: [
      (city) =>
        `No fancy lighting, just flour on our aprons and big laughs after surviving a wild Friday rush in ${city}. Moments like this are why I never left hospitality.`,
      (city) =>
        `Captured this quick moment right before service in ${city}. If you are running a kitchen right now, tell your dishwasher and prep cooks thank you tonight—they carry all of us.`,
    ],
    image: ASSETS.dishFeast,
  },
  {
    communityId: 'grp-sustainable',
    communityName: 'c/sustainable-kitchen',
    category: 'Photo',
    titles: [
      'Stopped throwing away cauliflower leaves—our staff meal just got ten times better',
      'Met a local farmer at 6 AM who grows the sweetest heirloom carrots I have ever tasted',
      'Turning day-old sourdough heels into savory crumbs and miso instead of binning them',
      'Honest talk: how are small independent kitchens handling produce prices this month?',
    ],
    bodies: [
      (city) =>
        `When you actually meet the farmer who woke up at 4 AM outside ${city} to harvest your greens, you physically cannot bear to waste a single stem. Our kitchen team feels proud of every jar we put up now.`,
      (city) =>
        `Nothing preachy here—we started saving herb stems and trim simply to survive rising food costs in ${city}, and it accidentally gave our sauces deeper flavor than anything we bought before.`,
    ],
    image: ASSETS.heroDining,
  },
  {
    communityId: 'grp-pastry',
    communityName: 'c/pastry-atelier',
    category: 'Photo',
    titles: [
      '5:30 AM, flour on my cheek, and the croissants finally came out singing',
      'Does anyone else talk to their sourdough starter when the bakery is empty at dawn?',
      'Left the bakery exhausted, then a little kid pressed his nose to the window for a brioche',
      'My butter broke twice in summer humidity before I learned to chill the marble bench',
    ],
    bodies: [
      (city) =>
        `Early mornings in ${city} are lonely until the first oven door opens and that warm butter smell fills the street. Tired feet, full heart today.`,
      (city) =>
        `Sharing a real unpolished bench photo from our ${city} bakery—messy wooden table, smudged apron, zero filters. Baking humbles you every single week.`,
    ],
    image: ASSETS.dishPastry,
  },
  {
    communityId: 'grp-private',
    communityName: 'c/private-estate-chefs',
    category: 'General',
    titles: [
      'Cooking solo for a family all week can feel lonely—thankful for fellow chefs here',
      'A guest left a handwritten thank-you note on my prep counter and I nearly cried',
      'How do other private chefs switch off their brains on their one day off?',
    ],
    bodies: [
      (city) =>
        `Working solo in ${city} means you do not have a brigade to laugh with after cleanup. Reading everyone’s real stories on Chefsbook honestly feels like sitting down for a late-night coffee with old kitchen friends.`,
      (city) =>
        `Twelve hours on my feet in ${city}, thinking nobody noticed the extra care in the soup, and then a grandmother came into the kitchen just to hug me. Keeping that memory forever.`,
    ],
    image: ASSETS.heroDining,
  },
  {
    communityId: 'grp-brigade',
    communityName: 'c/brigade-operations',
    category: 'Job Posting',
    titles: [
      'Hiring a warm, steady Sous Chef—two real days off and zero yelling in our kitchen',
      'Looking for an early-morning Pastry Cook who loves real butter and kind teammates',
      'Opening a small neighborhood bistro and searching for a Head Chef who loves mentoring',
      'Private family chef role—respectful household, fair hours, relocation covered',
    ],
    bodies: [
      (city) =>
        `We are building a kitchen in ${city} where people actually want to stay for years—proper staff meals, real schedules posted two weeks ahead, and respect for every station. Reach out if you know someone great.`,
      (city) =>
        `Growing our brigade in ${city} and looking for someone with steady hands and a good heart on the line. Happy to chat privately over Chefsbook chat before any formal interview.`,
    ],
  },
];

let cachedFallbackPosts: CommunityPost[] | null = null;

export function getFallbackCommunityPosts(): CommunityPost[] {
  if (cachedFallbackPosts) return cachedFallbackPosts;
  const posts: CommunityPost[] = [];
  for (let i = 0; i < 500; i++) {
    const tpl = TEMPLATES[i % TEMPLATES.length];
    const titleIdx = Math.floor(i / TEMPLATES.length) % tpl.titles.length;
    const bodyFn = tpl.bodies[Math.floor(i / TEMPLATES.length) % tpl.bodies.length];
    const city = CITIES[i % CITIES.length];
    const cityShort = city.split(',')[0];
    const chefName = CHEF_NAMES[(i * 3) % CHEF_NAMES.length];
    const hoursAgo = Math.floor(i / 4) + 1;
    const timestamp =
      hoursAgo < 24
        ? `${hoursAgo}h ago`
        : hoursAgo < 168
        ? `${Math.floor(hoursAgo / 24)}d ago`
        : `${Math.floor(hoursAgo / 168)}w ago`;

    posts.push({
      id: `comm-post-${(i + 1).toString().padStart(4, '0')}`,
      communityId: tpl.communityId,
      communityName: tpl.communityName,
      authorId: `chef-fb-${(i % 12) + 1}`,
      authorName: chefName,
      authorRole: CHEF_ROLES[i % CHEF_ROLES.length],
      authorWorkplace: `${WORKPLACES[i % WORKPLACES.length]}, ${cityShort}`,
      authorExperienceYears: 5 + (i % 18),
      authorAvatar: AVATARS[i % AVATARS.length],
      city,
      category: tpl.category,
      title: tpl.titles[titleIdx],
      body: bodyFn(cityShort),
      image: tpl.image || (i % 4 === 0 ? HUMAN_KITCHEN_PHOTOS[i % HUMAN_KITCHEN_PHOTOS.length] : undefined),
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
