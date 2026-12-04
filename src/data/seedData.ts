import {
  Chef,
  ChefStory,
  CommunityGroup,
  CommunityPost,
  CulinaryJob,
  MessageThread,
  PostCategory,
} from '../types';

export const ASSETS = {
  heroDining: '/src/assets/images/human_team_family_meal_1796373525119.jpg',
  chefJulian: '/src/assets/images/human_portrait_chef_warm_1796373525501.jpg',
  chefNadia: '/src/assets/images/human_portrait_chef_proud_1796373529517.jpg',
  chefMarco: '/src/assets/images/human_chef_tasting_spoon_1796373524029.jpg',
  chefHana: '/src/assets/images/human_pastry_hands_flour_1796373524459.jpg',
  dishFeast: '/src/assets/images/human_chef_laughing_pass_1796373524039.jpg',
  dishPastry: '/src/assets/images/human_pastry_hands_flour_1796373524459.jpg',
  dishPasta: '/src/assets/images/human_chef_tasting_spoon_1796373524029.jpg',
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

export const INITIAL_CHEFS: Chef[] = [
  {
    id: 'chef-julian-moreau',
    name: 'Julian Moreau',
    email: 'julian.moreau@atelier-lyon.fr',
    phone: '+33 6 48 29 13 04',
    currentWorkplace: 'Bistro Moreau, Lyon',
    title: 'Head Chef & Open-Fire Cook',
    city: 'Lyon',
    country: 'France',
    avatar: ASSETS.chefJulian,
    cuisines: ['French Fine Dining', 'Mediterranean', 'Wood-Fire Grill'],
    experienceYears: 14,
    verified: true,
    profileCompleted: true,
    bio: 'Started washing dishes at seventeen in Lyon and fell in love with wood-fire cooking. Always happy to trade stock notes, honest supplier recommendations, and late-night kitchen stories.',
    languages: ['French', 'English'],
  },
  {
    id: 'chef-nadia-alsabah',
    name: 'Nadia Al-Sabah',
    email: 'nadia@alsabah-patisserie.ae',
    phone: '+971 50 742 8810',
    currentWorkplace: 'Al-Sabah Bakery & Pastry, Dubai',
    title: 'Head Pastry Chef',
    city: 'Dubai',
    country: 'UAE',
    avatar: ASSETS.chefNadia,
    cuisines: ['Pastry & Patisserie', 'Levantine & Middle Eastern', 'French Fine Dining'],
    experienceYears: 11,
    verified: true,
    profileCompleted: true,
    bio: 'Up at 4:30 AM most mornings covered in flour. I love bringing Damascus rose, cardamom, and pistachio into classic French pastry and mentoring young bakers through their first holiday rush.',
    languages: ['Arabic', 'English', 'French'],
  },
  {
    id: 'chef-marco-bellini',
    name: 'Marco Bellini',
    email: 'marco.bellini@atelier-pasta.uk',
    phone: '+44 7700 900 412',
    currentWorkplace: 'Trattoria Bellini, London',
    title: 'Chef-Owner & Pasta Maker',
    city: 'London',
    country: 'UK',
    avatar: ASSETS.chefMarco,
    cuisines: ['Italian', 'Coastal Seafood', 'Handmade Pasta'],
    experienceYears: 16,
    verified: true,
    profileCompleted: true,
    bio: 'Learned to roll pasta beside my grandmother outside Bologna. Sixteen years in London kitchens taught me that a calm pass and a well-fed team make every plate taste better.',
    languages: ['Italian', 'English'],
  },
  {
    id: 'chef-hana-takahashi',
    name: 'Hana Takahashi',
    email: 'hana.t@kuro-kitchen.sa',
    phone: '+966 55 319 4402',
    currentWorkplace: 'Kuro Kitchen, Riyadh',
    title: 'Executive Chef',
    city: 'Riyadh',
    country: 'Saudi Arabia',
    avatar: ASSETS.chefHana,
    cuisines: ['Pan-Asian', 'Modern Kaiseki', 'Robata Grill'],
    experienceYears: 12,
    verified: true,
    profileCompleted: true,
    bio: 'Grew up in Kyoto cooking with my father in a twelve-seat neighborhood counter. Now leading an incredible team in Riyadh combining dashi craft with local Red Sea fish.',
    languages: ['Japanese', 'English', 'Arabic'],
  },
];

export const INITIAL_COMMUNITIES: CommunityGroup[] = [
  {
    id: 'grp-recipes',
    name: 'Tested Recipes & Kitchen Ratios',
    slug: 'c/global-recipes',
    description:
      'Real recipes that survived Friday night service—brines, sauces, doughs, and honest tweaks from working cooks.',
    category: 'Recipes & Technique',
    creatorName: 'Julian Moreau',
    memberCount: 184200,
    joined: true,
    coverImage: ASSETS.dishPasta,
  },
  {
    id: 'grp-books',
    name: 'Cookbooks Worth Keeping on the Shelf',
    slug: 'c/culinary-books',
    description:
      'Dog-eared kitchen manuals, favorite cookbooks, and chapters we still come back to years later.',
    category: 'Books & Knowledge',
    creatorName: 'Marco Bellini',
    memberCount: 112400,
    joined: true,
    coverImage: ASSETS.heroDining,
  },
  {
    id: 'grp-menus',
    name: 'Seasonal Menus & Dish Feedback',
    slug: 'c/tasting-menus',
    description:
      'Share upcoming seasonal menus, ask for honest feedback before print, and talk through course pacing.',
    category: 'Menu Design',
    creatorName: 'Nadia Al-Sabah',
    memberCount: 146800,
    joined: true,
    coverImage: ASSETS.dishPastry,
  },
  {
    id: 'grp-videos',
    name: 'Life Behind the Pass',
    slug: 'c/kitchen-videos',
    description:
      'Short real clips from prep, dinner rush, staff meals, and the quiet pride after a great service.',
    category: 'Videos & Media',
    creatorName: 'Hana Takahashi',
    memberCount: 193500,
    joined: true,
    coverImage: ASSETS.dishFeast,
  },
  {
    id: 'grp-sustainable',
    name: 'Low-Waste & Honest Sourcing',
    slug: 'c/sustainable-kitchen',
    description:
      'Practical ways real kitchens cut trim waste, work with local growers, and stretch every ingredient with respect.',
    category: 'Sustainability',
    creatorName: 'Claire Laurent',
    memberCount: 98300,
    joined: false,
    coverImage: ASSETS.heroDining,
  },
  {
    id: 'grp-pastry',
    name: 'Early-Morning Bakers & Pastry',
    slug: 'c/pastry-atelier',
    description:
      'For everyone proofing dough before sunrise—lamination fixes, sourdough starters, and bakery life.',
    category: 'Pastry & Bakery',
    creatorName: 'Nadia Al-Sabah',
    memberCount: 121700,
    joined: false,
    coverImage: ASSETS.dishPastry,
  },
  {
    id: 'grp-private',
    name: 'Private & Yacht Chefs Circle',
    slug: 'c/private-estate-chefs',
    description:
      'Cooking solo for families, provisioning far from home, and keeping your sanity on long charters.',
    category: 'Private Dining',
    creatorName: 'Julian Moreau',
    memberCount: 68900,
    joined: false,
    coverImage: ASSETS.dishFeast,
  },
  {
    id: 'grp-brigade',
    name: 'Kitchen Leadership & Hiring',
    slug: 'c/brigade-operations',
    description:
      'Building healthy kitchen teams, fair schedules, mentoring apprentices, and real chef openings.',
    category: 'Operations & Jobs',
    creatorName: 'Kenji Watanabe',
    memberCount: 74200,
    joined: false,
    coverImage: ASSETS.dishPasta,
  },
];

export const INITIAL_POSTS: CommunityPost[] = [
  {
    id: 'post-menu-1',
    communityId: 'grp-menus',
    communityName: 'c/tasting-menus',
    authorId: 'chef-hana-takahashi',
    authorName: 'Hana Takahashi',
    authorRole: 'Executive Chef',
    authorWorkplace: 'Kuro Kitchen, Riyadh',
    authorExperienceYears: 12,
    authorAvatar: ASSETS.chefHana,
    city: 'Riyadh, Saudi Arabia',
    category: 'Menu',
    title: 'Finally finished our autumn menu after three messy late-night tastings',
    body: 'My sous chef and I argued for two hours over the date glaze on the short rib, and I am so glad she won. Sharing the five courses here before we print tomorrow—would genuinely love honest thoughts if anything feels too heavy between course three and four.',
    image: ASSETS.heroDining,
    timestamp: '3 hours ago',
    likes: 87,
    likedByMe: false,
    upvotes: 109,
    userVote: 0,
    savedByMe: true,
    comments: [],
  },
  {
    id: 'post-job-1',
    communityId: 'grp-brigade',
    communityName: 'c/brigade-operations',
    authorId: 'chef-nadia-alsabah',
    authorName: 'Nadia Al-Sabah',
    authorRole: 'Head Pastry Chef',
    authorWorkplace: 'Al-Sabah Bakery & Pastry, Dubai',
    authorExperienceYears: 11,
    authorAvatar: ASSETS.chefNadia,
    city: 'Dubai, UAE',
    category: 'Job Posting',
    title: 'Looking for a kind, steady Pastry Sous Chef to join our Dubai morning crew',
    body: 'Two days off guaranteed every week, proper paid overtime, and a kitchen where nobody yells. If you love laminated dough and care about teaching junior bakers, send me a message or apply through the link.',
    externalUrl: 'https://www.linkedin.com/jobs/',
    timestamp: '6 hours ago',
    likes: 63,
    likedByMe: false,
    upvotes: 92,
    userVote: 0,
    savedByMe: false,
    comments: [],
  },
];

export const INITIAL_STORIES: ChefStory[] = [
  {
    id: 'story-nadia',
    chefId: 'chef-nadia-alsabah',
    chefName: 'Nadia Al-Sabah',
    chefAvatar: ASSETS.chefNadia,
    chefWorkplace: 'Al-Sabah Bakery & Pastry, Dubai',
    title: '5:30 AM flour everywhere & warm croissants',
    mediaImage: ASSETS.dishPastry,
    timeAgo: '24m',
  },
  {
    id: 'story-marco',
    chefId: 'chef-marco-bellini',
    chefName: 'Marco Bellini',
    chefAvatar: ASSETS.chefMarco,
    chefWorkplace: 'Trattoria Bellini, London',
    title: 'Tasting the Sunday ragu before doors open',
    mediaImage: ASSETS.dishPasta,
    timeAgo: '1h',
  },
  {
    id: 'story-hana',
    chefId: 'chef-hana-takahashi',
    chefName: 'Hana Takahashi',
    chefAvatar: ASSETS.chefHana,
    chefWorkplace: 'Kuro Kitchen, Riyadh',
    title: 'Family meal laughs before Friday rush',
    mediaImage: ASSETS.heroDining,
    timeAgo: '3h',
  },
  {
    id: 'story-julian',
    chefId: 'chef-julian-moreau',
    chefName: 'Julian Moreau',
    chefAvatar: ASSETS.chefJulian,
    chefWorkplace: 'Bistro Moreau, Lyon',
    title: 'Last ticket cleared — exhausted and happy',
    mediaImage: ASSETS.dishFeast,
    timeAgo: '5h',
  },
];

export const INITIAL_JOBS: CulinaryJob[] = [
  {
    id: 'JOB-301',
    title: 'Private Family Chef',
    organization: 'Private Residence, Jumeirah',
    city: 'Dubai',
    country: 'UAE',
    employmentType: 'Private Household',
    cuisineFocus: 'Mediterranean, Levantine & Everyday Family Cooking',
    salaryRangeUsd: '$5,200 – $6,500 / mo',
    postedDate: 'Featured role',
    applicantsCount: 14,
    status: 'Open',
    description:
      'Cook warm, nourishing daily meals for a welcoming family of five and host occasional weekend dinners with full kitchen assistant support.',
    requirements: ['8+ years kitchen experience', 'Fluency in English', 'HACCP certified'],
    originalAdUrl: 'https://www.linkedin.com/jobs/',
    sourcePlatform: 'LinkedIn Jobs',
  },
  {
    id: 'JOB-302',
    title: 'Head Pastry Chef — Neighborhood Bakery',
    organization: 'Maison Levain',
    city: 'Paris',
    country: 'France',
    employmentType: 'Full-Time',
    cuisineFocus: 'French Viennoiserie & Sourdough',
    salaryRangeUsd: '$3,600 – $4,500 / mo',
    postedDate: 'Featured role',
    applicantsCount: 19,
    status: 'Open',
    description:
      'Lead our tight-knit morning team of six bakers crafting croissants, seasonal fruit tarts, and country loaves in central Paris.',
    requirements: ['5+ years pastry lead', 'Sourdough & lamination experience', 'Kind team leadership'],
    originalAdUrl: 'https://www.hospitalityonline.com/',
    sourcePlatform: 'HospitalityOnline',
  },
  {
    id: 'JOB-303',
    title: 'Sous Chef — Handmade Pasta Kitchen',
    organization: 'Osteria Solare',
    city: 'London',
    country: 'UK',
    employmentType: 'Full-Time',
    cuisineFocus: 'Handmade Pasta & Wood-Fire Grill',
    salaryRangeUsd: '$4,200 – $5,000 / mo',
    postedDate: 'Featured role',
    applicantsCount: 11,
    status: 'Open',
    description:
      'Work side-by-side with our Head Chef on fresh morning pasta prep, market ordering, and running a calm, proud evening pass.',
    requirements: ['Fresh pasta experience', 'Calm under dinner rush', 'Right to work in UK'],
    originalAdUrl: 'https://www.culinaryagents.com/',
    sourcePlatform: 'CulinaryAgents',
  },
];

export const INITIAL_MESSAGES: MessageThread[] = [
  {
    id: 'msg-nadia',
    participantId: 'chef-nadia-alsabah',
    participantName: 'Nadia Al-Sabah',
    participantRole: 'Head Pastry Chef',
    participantWorkplace: 'Al-Sabah Bakery & Pastry, Dubai',
    participantExperienceYears: 11,
    participantAvatar: ASSETS.chefNadia,
    unread: true,
    messages: [
      {
        id: 'm1',
        sender: 'them',
        text: 'Hey Chef! Still thinking about that flatbread you posted last week—what deck temp are you running to get that blister without drying it out?',
        time: '10:15 AM',
      },
      {
        id: 'm2',
        sender: 'me',
        text: 'Hey Nadia! Running 340°C with a quick burst of steam for 90 seconds—took me three ruined trays before it finally clicked.',
        time: '10:18 AM',
      },
      {
        id: 'm3',
        sender: 'them',
        text: 'Haha thank you for the honesty! Testing a batch tomorrow at 5 AM and will send you a real photo from the bench.',
        time: '10:21 AM',
      },
    ],
  },
  {
    id: 'msg-marco',
    participantId: 'chef-marco-bellini',
    participantName: 'Marco Bellini',
    participantRole: 'Chef-Owner & Pasta Maker',
    participantWorkplace: 'Trattoria Bellini, London',
    participantExperienceYears: 16,
    participantAvatar: ASSETS.chefMarco,
    unread: false,
    messages: [
      {
        id: 'm4',
        sender: 'them',
        text: 'Hope you survived Saturday night service! Let me know if you want to swap supplier contacts next week.',
        time: 'Yesterday',
      },
    ],
  },
  {
    id: 'msg-hana',
    participantId: 'chef-hana-takahashi',
    participantName: 'Hana Takahashi',
    participantRole: 'Executive Chef',
    participantWorkplace: 'Kuro Kitchen, Riyadh',
    participantExperienceYears: 12,
    participantAvatar: ASSETS.chefHana,
    unread: false,
    messages: [
      {
        id: 'm5',
        sender: 'them',
        text: 'Just shared our autumn menu draft—would love your honest eyes on the pacing before we print.',
        time: '2 days ago',
      },
    ],
  },
];
