import { Chef, ChefStory } from '../types';

export const WEBSITE_PRESENCE_TTL_MS = 45_000;
export const STORY_TTL_MS = 24 * 60 * 60 * 1000;

export function isChefOnlineOnWebsite(chef?: Chef | null, nowMs = Date.now()): boolean {
  if (!chef || !chef.isOnline) return false;
  if (typeof chef.lastActiveAtMs === 'number' && chef.lastActiveAtMs > 0) {
    return nowMs - chef.lastActiveAtMs <= WEBSITE_PRESENCE_TTL_MS;
  }
  return true;
}

export function formatStoryTimeRemaining(story: ChefStory, nowMs = Date.now()): string {
  const createdMs =
    typeof story.createdAtMs === 'number' && story.createdAtMs > 0 ? story.createdAtMs : nowMs;
  const expiresMs =
    typeof story.expiresAtMs === 'number' && story.expiresAtMs > 0
      ? story.expiresAtMs
      : createdMs + STORY_TTL_MS;
  const remainingMs = Math.max(0, expiresMs - nowMs);
  if (remainingMs === 0) return 'Expiring';
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  if (totalMinutes < 60) {
    return `${totalMinutes}m left`;
  }
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}h left`;
}
