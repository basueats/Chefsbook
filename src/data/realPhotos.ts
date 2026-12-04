// 100% real-camera documentary photographs (Wikimedia Commons & Flickr) — zero AI-generated images.
export const REAL_CHEF_PHOTOS = {
  // Real human chef portraits
  chefJulian:
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7e/Angelo_Musa_-_Chef_P%C3%A2tissier.jpg/960px-Angelo_Musa_-_Chef_P%C3%A2tissier.jpg',
  chefNadia:
    'https://upload.wikimedia.org/wikipedia/commons/7/72/Debora_Massari2020.png',
  chefMarco:
    'https://upload.wikimedia.org/wikipedia/commons/7/78/Chef_Tom_Wandera_at_work.jpg',
  chefHana:
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/6/60/US_Navy_071206-N-4918C-034_Chef_Sandra_Heuckroth_adds_spice_to_steaks_during_the_cooking_seminar.jpg/960px-US_Navy_071206-N-4918C-034_Chef_Sandra_Heuckroth_adds_spice_to_steaks_during_the_cooking_seminar.jpg',
  chefPizzaiolo:
    'https://live.staticflickr.com/65535/55658105924_269288cd10_z.jpg',
  chefPastry:
    'https://live.staticflickr.com/65535/55689433148_6308a9a11e_z.jpg',

  // Real restaurant kitchen & cooking action photographs
  kitchenBrigade:
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/0/06/Chefs_at_work_%288150562599%29.jpg/960px-Chefs_at_work_%288150562599%29.jpg',
  kitchenTeamRecipe:
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/US_Navy_110809-N-JV466-017_Thai_executive_pastry_chef_Pongpisit_Ungsuchaikij_goes_over_a_Thai_recipe_with_Chief_Culinary_Specialist_Mario_Parocha%2C.jpg/960px-US_Navy_110809-N-JV466-017_Thai_executive_pastry_chef_Pongpisit_Ungsuchaikij_goes_over_a_Thai_recipe_with_Chief_Culinary_Specialist_Mario_Parocha%2C.jpg',
  pastryBench:
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/bc/Pastry_Chef_at_Sidi_Bou_Said%2C_Tunisia.jpg/960px-Pastry_Chef_at_Sidi_Bou_Said%2C_Tunisia.jpg',
  ramenStation:
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/9b/Hot_steaming_ramen%2C_made_right_in_front_of_you._%2828354246613%29.jpg/960px-Hot_steaming_ramen%2C_made_right_in_front_of_you._%2828354246613%29.jpg',
  griddleLine:
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/ce/Chef_cooking_Mysore_masala_dosa_in_Mysuru%2C_July_2013.jpg/960px-Chef_cooking_Mysore_masala_dosa_in_Mysuru%2C_July_2013.jpg',
  pastaPlate:
    'https://live.staticflickr.com/65535/55689498833_548c5907ab_z.jpg',
} as const;

export const REAL_AVATAR_POOL: string[] = [
  REAL_CHEF_PHOTOS.chefJulian,
  REAL_CHEF_PHOTOS.chefNadia,
  REAL_CHEF_PHOTOS.chefMarco,
  REAL_CHEF_PHOTOS.chefHana,
  REAL_CHEF_PHOTOS.chefPizzaiolo,
  REAL_CHEF_PHOTOS.chefPastry,
];

export const REAL_KITCHEN_MEDIA_POOL: string[] = [
  REAL_CHEF_PHOTOS.kitchenBrigade,
  REAL_CHEF_PHOTOS.kitchenTeamRecipe,
  REAL_CHEF_PHOTOS.pastryBench,
  REAL_CHEF_PHOTOS.ramenStation,
  REAL_CHEF_PHOTOS.griddleLine,
  REAL_CHEF_PHOTOS.pastaPlate,
];
