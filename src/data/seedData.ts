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
  heroDining: '/src/assets/images/hero_culinary_dining_1795764961836.jpg',
  chefTarek: '/src/assets/images/chef_portrait_tarek_1795764960922.jpg',
  chefNadia: '/src/assets/images/chef_portrait_nadia_1795764962718.jpg',
  chefMarco: '/src/assets/images/chef_portrait_marco_1795764962602.jpg',
  chefHana: '/src/assets/images/chef_portrait_hana_1795764964337.jpg',
  dishFeast: '/src/assets/images/dish_catering_feast_1795764965239.jpg',
  dishPastry: '/src/assets/images/dish_pastry_atelier_1795764965470.jpg',
  dishPasta: '/src/assets/images/dish_artisan_pasta_1795764966481.jpg',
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
    id: 'chef-tarek-mansour',
    name: 'Tarek Mansour',
    email: 'tarek.mansour@chefs-egypt.com',
    phone: '+20 100 482 9130',
    currentWorkplace: 'Zamalek Private Dining Collective (Executive Chef)',
    title: 'Executive Private Chef & Levantine Fire Specialist',
    city: 'Cairo',
    country: 'Egypt',
    avatar: ASSETS.chefTarek,
    cuisines: ['Egyptian & Levantine', 'Mediterranean', 'Wood-Fire Grill'],
    experienceYears: 14,
    verified: true,
    bio: 'Trained across Cairo, Beirut, and Marseille, Chef Tarek crafts multi-course heritage menus and shares fermentation, wood-fire, and kitchen operations insights with chefs worldwide.',
    languages: ['Arabic', 'English', 'French'],
  },
  {
    id: 'chef-nadia-alsabah',
    name: 'Nadia Al-Sabah',
    email: 'nadia@alsabah-patisserie.ae',
    phone: '+971 50 742 8810',
    currentWorkplace: 'Al-Sabah Patisserie Lab, DIFC Dubai',
    title: 'Artisanal Pastry Chef & Levantine Dessert Architect',
    city: 'Dubai',
    country: 'UAE',
    avatar: ASSETS.chefNadia,
    cuisines: ['Pastry & Patisserie', 'Egyptian & Levantine', 'French Fine Dining'],
    experienceYears: 11,
    verified: true,
    bio: 'Parisian-trained pastry director fusing classical French viennoiserie and plated desserts with Damascus rose, Iranian pistachio, and cardamom.',
    languages: ['Arabic', 'English', 'French'],
  },
  {
    id: 'chef-marco-bellini',
    name: 'Marco Bellini',
    email: 'marco.bellini@atelier-pasta.uk',
    phone: '+44 7700 900 412',
    currentWorkplace: 'Bellini Pasta Studio, Mayfair London',
    title: 'Master Pastaia & Coastal Italian Chef',
    city: 'London',
    country: 'UK',
    avatar: ASSETS.chefMarco,
    cuisines: ['Italian', 'Coastal Seafood', 'Handmade Pasta'],
    experienceYears: 16,
    verified: true,
    bio: 'Former Bologna trattoria head chef specializing in 40-yolk hand-rolled tagliolini, aged Parmigiano sauces, and coastal Mediterranean crudo.',
    languages: ['Italian', 'English'],
  },
  {
    id: 'chef-hana-takahashi',
    name: 'Hana Takahashi',
    email: 'hana.t@kuro-kitchen.sa',
    phone: '+966 55 319 4402',
    currentWorkplace: 'Kuro Kaiseki & Grill, Riyadh',
    title: 'Contemporary Japanese & Pan-Asian Executive Chef',
    city: 'Riyadh',
    country: 'Saudi Arabia',
    avatar: ASSETS.chefHana,
    cuisines: ['Pan-Asian', 'Modern Kaiseki', 'Robata Grill'],
    experienceYears: 12,
    verified: true,
    bio: 'Kyoto-born culinary director combining dashi precision and binchotan grill mastery with regional Red Sea seafood and seasonal botanicals.',
    languages: ['Japanese', 'English', 'Arabic'],
  },
];

export const INITIAL_COMMUNITIES: CommunityGroup[] = [
  {
    id: 'grp-recipes',
    name: 'Global Chef Recipes & Prep Formulas',
    slug: 'c/global-recipes',
    description:
      'Share tested kitchen ratios, fermentation logs, brines, pastry hydration formulas, and plated recipes.',
    category: 'Recipes & Technique',
    creatorName: 'Tarek Mansour',
    memberCount: 184200,
    joined: true,
    coverImage: ASSETS.dishPasta,
  },
  {
    id: 'grp-books',
    name: 'Culinary Books & Kitchen Library',
    slug: 'c/culinary-books',
    description:
      'Cookbooks, culinary science manuals, menu-engineering classics, and study notes recommended by executive chefs.',
    category: 'Books & Knowledge',
    creatorName: 'Marco Bellini',
    memberCount: 112400,
    joined: true,
    coverImage: ASSETS.heroDining,
  },
  {
    id: 'grp-menus',
    name: 'Tasting Menus & Menu Architecture',
    slug: 'c/tasting-menus',
    description:
      'Exchange full multi-course tasting menus, seasonal menu transitions, allergen swaps, and plating breakdowns.',
    category: 'Menu Design',
    creatorName: 'Nadia Al-Sabah',
    memberCount: 146800,
    joined: true,
    coverImage: ASSETS.dishPastry,
  },
  {
    id: 'grp-videos',
    name: 'Pass Reels & Cooking Videos',
    slug: 'c/kitchen-videos',
    description:
      'Post behind-the-pass cooking clips, knife-skill reels, wood-fire techniques, and plating timelapses.',
    category: 'Videos & Media',
    creatorName: 'Hana Takahashi',
    memberCount: 193500,
    joined: true,
    coverImage: ASSETS.dishFeast,
  },
  {
    id: 'grp-sustainable',
    name: 'Zero-Waste & Sustainable Kitchens',
    slug: 'c/sustainable-kitchen',
    description:
      'Root-to-stem utilization, trim fermentations, energy-efficient pass workflows, and sustainable seafood sourcing.',
    category: 'Sustainability',
    creatorName: 'Claire Laurent',
    memberCount: 98300,
    joined: false,
    coverImage: ASSETS.heroDining,
  },
  {
    id: 'grp-pastry',
    name: 'Patisserie, Lamination & Sourdough',
    slug: 'c/pastry-atelier',
    description:
      'Butter lock-in temperatures, levain feeding schedules, chocolate tempering curves, and plated dessert geometry.',
    category: 'Pastry & Bakery',
    creatorName: 'Nadia Al-Sabah',
    memberCount: 121700,
    joined: false,
    coverImage: ASSETS.dishPastry,
  },
  {
    id: 'grp-private',
    name: 'Private Estate & Yacht Chefs',
    slug: 'c/private-estate-chefs',
    description:
      'Provisioning in remote ports, diplomatic dining etiquette, family wellness menus, and multi-dietary planning.',
    category: 'Private Dining',
    creatorName: 'Tarek Mansour',
    memberCount: 68900,
    joined: false,
    coverImage: ASSETS.dishFeast,
  },
  {
    id: 'grp-brigade',
    name: 'Kitchen Brigade & Culinary Careers',
    slug: 'c/brigade-operations',
    description:
      'Food-cost control, prep station checklists, sous chef leadership, and verified hotel & restaurant hiring.',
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
    authorWorkplace: 'Kuro Kaiseki & Grill, Riyadh',
    authorExperienceYears: 12,
    authorAvatar: ASSETS.chefHana,
    city: 'Riyadh, Saudi Arabia',
    category: 'Menu',
    title: 'Menu Share: 5-Course Red Sea Autumn Tasting Menu (Halal)',
    body: 'Course 1: Chilled amberjack crudo with yuzu-sumac ponzu. Course 2: Roasted maitake dashi with charred leek oil. Course 3: Binchotan-seared Red Sea grouper, black garlic tare. Course 4: Wagyu short rib with fermented date glaze. Course 5: Cardamom hojicha mille-feuille.',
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
    communityId: 'grp-recipes',
    communityName: 'c/global-recipes',
    authorId: 'chef-nadia-alsabah',
    authorName: 'Nadia Al-Sabah',
    authorRole: 'Artisanal Pastry Chef',
    authorWorkplace: 'Al-Sabah Patisserie Lab, Dubai',
    authorExperienceYears: 11,
    authorAvatar: ASSETS.chefNadia,
    city: 'Dubai, UAE',
    category: 'Job Posting',
    title: 'Hiring: Pastry Sous Chef for Luxury DIFC Patisserie Atelier',
    body: 'Looking for a strong pastry sous chef with 5+ years laminated dough and plated dessert leadership. Full visa, housing allowance, and competitive package. Apply through the original ad link below.',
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
    chefWorkplace: 'Al-Sabah Patisserie Lab, Dubai',
    title: '6 AM Pistachio & Rose Croissant Lamination',
    mediaImage: ASSETS.dishPastry,
    timeAgo: '24m',
  },
  {
    id: 'story-marco',
    chefId: 'chef-marco-bellini',
    chefName: 'Marco Bellini',
    chefAvatar: ASSETS.chefMarco,
    chefWorkplace: 'Bellini Pasta Studio, London',
    title: '40-Yolk Tagliolini Dough Rest & Pass Prep',
    mediaImage: ASSETS.dishPasta,
    timeAgo: '1h',
  },
  {
    id: 'story-hana',
    chefId: 'chef-hana-takahashi',
    chefName: 'Hana Takahashi',
    chefAvatar: ASSETS.chefHana,
    chefWorkplace: 'Kuro Kaiseki & Grill, Riyadh',
    title: 'Autumn Red Sea Tasting Menu Plating',
    mediaImage: ASSETS.heroDining,
    timeAgo: '3h',
  },
  {
    id: 'story-tarek',
    chefId: 'chef-tarek-mansour',
    chefName: 'Tarek Mansour',
    chefAvatar: ASSETS.chefTarek,
    chefWorkplace: 'Zamalek Private Dining Collective',
    title: 'Wood-Fire Hearth Dinner Service',
    mediaImage: ASSETS.dishFeast,
    timeAgo: '5h',
  },
];

export const INITIAL_JOBS: CulinaryJob[] = [
  {
    id: 'JOB-301',
    title: 'Executive Private Estate Chef',
    organization: 'Al-Futtaim Private Residence',
    city: 'Dubai',
    country: 'UAE',
    employmentType: 'Private Household',
    cuisineFocus: 'Mediterranean, Levantine & Wellness',
    salaryRangeUsd: '$5,200 – $6,500 / mo',
    postedDate: 'Featured role',
    applicantsCount: 14,
    status: 'Open',
    description:
      'Lead daily family wellness menus and monthly diplomatic dining events for a private residence in Jumeirah with full kitchen assistant support.',
    requirements: ['8+ years private/5-star experience', 'Fluency in English', 'HACCP certified'],
    originalAdUrl: 'https://www.linkedin.com/jobs/',
    sourcePlatform: 'LinkedIn Jobs',
  },
  {
    id: 'JOB-302',
    title: 'Head Pastry Chef — Boutique Patisserie',
    organization: 'Maison Levain',
    city: 'Cairo',
    country: 'Egypt',
    employmentType: 'Full-Time',
    cuisineFocus: 'French Viennoiserie & Artisanal Pastry',
    salaryRangeUsd: '$2,400 – $3,100 / mo',
    postedDate: 'Featured role',
    applicantsCount: 19,
    status: 'Open',
    description:
      'Oversee morning lamination production, seasonal entremet R&D, and a brigade of six pastry cooks in New Cairo.',
    requirements: ['5+ years head pastry lead', 'Sourdough & lamination mastery', 'Cost-control fluency'],
    originalAdUrl: 'https://www.bayt.com/en/egypt/jobs/chef-jobs/',
    sourcePlatform: 'Bayt Hospitality',
  },
  {
    id: 'JOB-303',
    title: 'Sous Chef — Contemporary Italian Concept',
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
      'Support Executive Chef on daily fresh pasta service, butcher prep, supplier ordering, and 120-cover evening dinner pass.',
    requirements: ['Fresh pasta fluency', 'High-volume pass leadership', 'Right to work in UK'],
    originalAdUrl: 'https://www.culinaryagents.com/',
    sourcePlatform: 'CulinaryAgents',
  },
];

export const INITIAL_MESSAGES: MessageThread[] = [
  {
    id: 'msg-nadia',
    participantId: 'chef-nadia-alsabah',
    participantName: 'Nadia Al-Sabah',
    participantRole: 'Artisanal Pastry Chef',
    participantWorkplace: 'Al-Sabah Patisserie Lab, Dubai',
    participantExperienceYears: 11,
    participantAvatar: ASSETS.chefNadia,
    unread: true,
    messages: [
      {
        id: 'm1',
        sender: 'them',
        text: 'Salaam Tarek! Loved your 74% hydration flatbread recipe note. What oven deck temp are you running for that char?',
        time: '10:15 AM',
      },
      {
        id: 'm2',
        sender: 'me',
        text: 'Thank you Nadia! Running 340°C deck with steam burst for 90 seconds—works like a charm.',
        time: '10:18 AM',
      },
      {
        id: 'm3',
        sender: 'them',
        text: 'Amazing, testing that batch in Dubai tomorrow morning and sending you a photo!',
        time: '10:21 AM',
      },
    ],
  },
  {
    id: 'msg-marco',
    participantId: 'chef-marco-bellini',
    participantName: 'Marco Bellini',
    participantRole: 'Master Pastaia & Coastal Chef',
    participantWorkplace: 'Bellini Pasta Studio, London',
    participantExperienceYears: 16,
    participantAvatar: ASSETS.chefMarco,
    unread: false,
    messages: [
      {
        id: 'm4',
        sender: 'them',
        text: 'Hey chef, let me know if you want the PDF notes from my London tasting menu transitions.',
        time: 'Yesterday',
      },
    ],
  },
  {
    id: 'msg-hana',
    participantId: 'chef-hana-takahashi',
    participantName: 'Hana Takahashi',
    participantRole: 'Executive Chef',
    participantWorkplace: 'Kuro Kaiseki & Grill, Riyadh',
    participantExperienceYears: 12,
    participantAvatar: ASSETS.chefHana,
    unread: false,
    messages: [
      {
        id: 'm5',
        sender: 'them',
        text: 'We just shared our Red Sea autumn menu in c/tasting-menus—curious what you think of the date glaze pairing.',
        time: '2 days ago',
      },
    ],
  },
];
