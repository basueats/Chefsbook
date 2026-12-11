import type { Chef } from '../types.ts';
import { isGenericDefaultAvatarUrl } from './hdImageUrl.ts';

export const PROFILE_MINIMUM_COMPLETION_PCT = 30;

export interface ProfileCompletenessResult {
  percentage: number;
  isBelowMinimum: boolean;
  completedItems: string[];
  missingItems: string[];
}

const GENERIC_WORKPLACES = new Set([
  'independent kitchen',
  'independent culinary studio',
  'chefsbook kitchen',
  'kitchen',
  'chef',
]);

const GENERIC_TITLES = new Set(['chef', 'member', 'user']);
const GENERIC_CITIES = new Set(['global', 'worldwide', 'earth', 'anywhere']);
const GENERIC_COUNTRIES = new Set(['international', 'global', 'worldwide']);

export function computeChefProfileCompleteness(
  chef: Partial<Chef> | null | undefined
): ProfileCompletenessResult {
  if (!chef) {
    return {
      percentage: 0,
      isBelowMinimum: true,
      completedItems: [],
      missingItems: [
        'Upload a crisp chef portrait',
        'Add your chef role / title',
        'Add your kitchen or restaurant',
        'Set your city and country',
        'Write a short culinary bio',
      ],
    };
  }

  let score = 0;
  const completedItems: string[] = [];
  const missingItems: string[] = [];

  // 1. Custom uploaded portrait / photo (15 pts)
  const avatar = typeof chef.avatar === 'string' ? chef.avatar.trim() : '';
  const hasCustomPhoto = Boolean(
    avatar &&
      !isGenericDefaultAvatarUrl(avatar) &&
      (Boolean(chef.avatarLocked) ||
        avatar.startsWith('data:image/') ||
        avatar.startsWith('/api/chefs/avatar/') ||
        avatar.startsWith('/api/feed/media/') ||
        avatar.startsWith('/assets/') ||
        avatar.startsWith('https://'))
  );
  if (hasCustomPhoto) {
    score += 15;
    completedItems.push('Custom chef portrait');
  } else {
    missingItems.push('Upload a crisp chef portrait');
  }

  // 2. Real role / culinary title (10 pts)
  const title = typeof chef.title === 'string' ? chef.title.trim() : '';
  if (title.length >= 2 && !GENERIC_TITLES.has(title.toLowerCase())) {
    score += 10;
    completedItems.push('Culinary role & title');
  } else {
    missingItems.push('Add your chef role / title');
  }

  // 3. Current workplace / kitchen (15 pts)
  const workplace =
    typeof chef.currentWorkplace === 'string' ? chef.currentWorkplace.trim() : '';
  if (workplace.length >= 2 && !GENERIC_WORKPLACES.has(workplace.toLowerCase())) {
    score += 15;
    completedItems.push('Kitchen / workplace');
  } else {
    missingItems.push('Add your kitchen or restaurant');
  }

  // 4. City & Country location (10 pts)
  const city = typeof chef.city === 'string' ? chef.city.trim() : '';
  const country = typeof chef.country === 'string' ? chef.country.trim() : '';
  const hasCity = city.length >= 2 && !GENERIC_CITIES.has(city.toLowerCase());
  const hasCountry = country.length >= 2 && !GENERIC_COUNTRIES.has(country.toLowerCase());
  if (hasCity && hasCountry) {
    score += 10;
    completedItems.push('City & country');
  } else {
    missingItems.push('Set your city and country');
  }

  // 5. Cuisines & culinary experience (10 pts)
  const cuisines = Array.isArray(chef.cuisines)
    ? chef.cuisines.map((c) => String(c).trim()).filter(Boolean)
    : [];
  const hasCustomCuisine =
    cuisines.length >= 2 ||
    (cuisines.length === 1 && cuisines[0].toLowerCase() !== 'international');
  const expYears = Number(chef.experienceYears) || 0;
  if (hasCustomCuisine || expYears >= 2) {
    score += 10;
    completedItems.push('Cuisines & experience');
  } else {
    missingItems.push('Add your specialty cuisines & experience');
  }

  // 6. Custom culinary bio (15 pts)
  const bio = typeof chef.bio === 'string' ? chef.bio.trim() : '';
  if (bio.length >= 25 && !bio.toLowerCase().endsWith('on chefsbook.')) {
    score += 15;
    completedItems.push('Culinary bio');
  } else {
    missingItems.push('Write a short culinary bio');
  }

  // 7. Signature headline (10 pts)
  const headline = typeof chef.headline === 'string' ? chef.headline.trim() : '';
  if (headline.length >= 6) {
    score += 10;
    completedItems.push('Profile headline');
  } else {
    missingItems.push('Add a profile headline');
  }

  // 8. Phone / availability / portfolio link (5 pts)
  const phoneDigits = typeof chef.phone === 'string' ? chef.phone.replace(/\D/g, '') : '';
  const availability =
    typeof chef.availability === 'string' ? chef.availability.trim() : '';
  const websiteUrl = typeof chef.websiteUrl === 'string' ? chef.websiteUrl.trim() : '';
  if (phoneDigits.length >= 6 || availability.length >= 3 || websiteUrl.length >= 8) {
    score += 5;
    completedItems.push('Contact & availability');
  } else {
    missingItems.push('Add availability, phone, or website');
  }

  // 9. Skills, Certifications, Learning, Awards, or Intro Video (10 pts)
  const hasCredentials =
    (Array.isArray(chef.skills) && chef.skills.length > 0) ||
    (Array.isArray(chef.certifications) && chef.certifications.length > 0) ||
    (Array.isArray(chef.learning) && chef.learning.length > 0) ||
    (Array.isArray(chef.awards) && chef.awards.length > 0) ||
    Boolean(chef.introVideoUrl && chef.introVideoUrl.trim());
  if (hasCredentials) {
    score += 10;
    completedItems.push('Skills, credentials, or reel');
  } else {
    missingItems.push('Add skills, certifications, or an intro video');
  }

  const percentage = Math.max(0, Math.min(100, Math.round(score)));
  return {
    percentage,
    isBelowMinimum: percentage < PROFILE_MINIMUM_COMPLETION_PCT,
    completedItems,
    missingItems,
  };
}
