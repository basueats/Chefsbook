import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import nodemailer from 'nodemailer';
import type { Chef } from '../src/types.ts';
import { REAL_CHEF_PHOTOS } from '../src/data/realPhotos.ts';
import {
  computeShardId,
  invalidateReadCache,
} from './scaleEngine.ts';
import {
  getSharedServerSecret,
  IS_SERVERLESS,
  resolveDataFilePath,
  safeWriteJsonAtomicAsync,
  safeWriteJsonAtomicSync,
} from './storagePaths.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DB_FILE = resolveDataFilePath('chefs-db.json');

const FIREBASE_CONFIG_FILE = path.resolve(__dirname, '..', 'firebase-applet-config.json');
let FIREBASE_PROJECT_ID = '';
let FIREBASE_API_KEY = '';
try {
  if (fs.existsSync(FIREBASE_CONFIG_FILE)) {
    const parsedCfg = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_FILE, 'utf8')) as {
      projectId?: string;
      apiKey?: string;
    };
    FIREBASE_PROJECT_ID = typeof parsedCfg.projectId === 'string' ? parsedCfg.projectId.trim() : '';
    FIREBASE_API_KEY = typeof parsedCfg.apiKey === 'string' ? parsedCfg.apiKey.trim() : '';
  }
} catch {
  FIREBASE_PROJECT_ID = '';
  FIREBASE_API_KEY = '';
}
if (!FIREBASE_API_KEY && process.env.FIREBASE_WEB_API_KEY) {
  FIREBASE_API_KEY = process.env.FIREBASE_WEB_API_KEY.trim();
}

const SESSION_SECRET = getSharedServerSecret(FIREBASE_PROJECT_ID);
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 15 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const REMEMBER_SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const DEFAULT_CHEF_AVATAR = REAL_CHEF_PHOTOS.chefJulian;

const LEGACY_AVATAR_UPGRADES: Record<string, string> = {
  '/src/assets/images/chef_portrait_julian_1795764960922.jpg': REAL_CHEF_PHOTOS.chefJulian,
  '/src/assets/images/chef_portrait_nadia_1795764962718.jpg': REAL_CHEF_PHOTOS.chefNadia,
  '/src/assets/images/chef_portrait_marco_1795764962602.jpg': REAL_CHEF_PHOTOS.chefMarco,
  '/src/assets/images/chef_portrait_hana_1795764964337.jpg': REAL_CHEF_PHOTOS.chefHana,
  '/src/assets/images/human_portrait_chef_warm_1796373525501.jpg': REAL_CHEF_PHOTOS.chefJulian,
  '/src/assets/images/human_portrait_chef_proud_1796373529517.jpg': REAL_CHEF_PHOTOS.chefNadia,
  '/src/assets/images/human_chef_tasting_spoon_1796373524029.jpg': REAL_CHEF_PHOTOS.chefMarco,
  '/src/assets/images/human_pastry_hands_flour_1796373524459.jpg': REAL_CHEF_PHOTOS.chefHana,
};

const FAKE_SEED_CHEF_IDS = new Set([
  'chef-julian-moreau',
  'chef-nadia-alsabah',
  'chef-marco-bellini',
  'chef-hana-takahashi',
]);

// Zero fake chef accounts — only real registered chefs belong in Chefsbook.
const SEED_CHEFS: Chef[] = [];

export function isChefProfileComplete(chef: Partial<Chef> | null | undefined): boolean {
  if (!chef) return false;
  if (chef.profileCompleted === false) return false;
  const name = typeof chef.name === 'string' ? chef.name.trim() : '';
  const phone = typeof chef.phone === 'string' ? chef.phone.trim() : '';
  const digits = phone.replace(/\D/g, '');
  const workplace = typeof chef.currentWorkplace === 'string' ? chef.currentWorkplace.trim() : '';
  const title = typeof chef.title === 'string' ? chef.title.trim() : '';
  const city = typeof chef.city === 'string' ? chef.city.trim() : '';
  const country = typeof chef.country === 'string' ? chef.country.trim() : '';
  const expYears = Number(chef.experienceYears);
  const cuisines = Array.isArray(chef.cuisines) ? chef.cuisines.filter(Boolean) : [];
  const avatar = typeof chef.avatar === 'string' ? chef.avatar.trim() : '';
  return (
    name.length >= 2 &&
    digits.length >= 7 &&
    digits.length <= 15 &&
    workplace.length >= 2 &&
    title.length >= 2 &&
    city.length >= 2 &&
    country.length >= 2 &&
    Number.isFinite(expYears) &&
    expYears >= 1 &&
    cuisines.length > 0 &&
    avatar.length > 0
  );
}

function sanitizeLoadedChefs(list: Chef[]): { cleaned: Chef[]; changed: boolean } {
  let changed = false;
  const blockedRegex = /tarek|tariq|mansour|mansoor|egypt|cairo/i;
  const cleaned: Chef[] = [];
  for (const chef of list) {
    const idOrNameBlocked =
      blockedRegex.test(chef.id || '') ||
      blockedRegex.test(chef.name || '') ||
      blockedRegex.test(chef.email || '') ||
      blockedRegex.test(chef.city || '') ||
      blockedRegex.test(chef.country || '');
    if (
      FAKE_SEED_CHEF_IDS.has(chef.id) ||
      chef.id.startsWith('chef-net-') ||
      idOrNameBlocked
    ) {
      changed = true;
      continue;
    }
    const nextCuisines = Array.isArray(chef.cuisines)
      ? chef.cuisines.map((c) => {
          if (/egypt/i.test(c)) {
            changed = true;
            return 'Levantine & Middle Eastern';
          }
          return c;
        })
      : [];
    let nextAvatar = chef.avatar;
    if (nextAvatar && LEGACY_AVATAR_UPGRADES[nextAvatar]) {
      changed = true;
      nextAvatar = LEGACY_AVATAR_UPGRADES[nextAvatar];
    } else if (nextAvatar && /tarek/i.test(nextAvatar)) {
      changed = true;
      nextAvatar = DEFAULT_CHEF_AVATAR;
    }
    const nextProfileCompleted = isChefProfileComplete({
      ...chef,
      cuisines: nextCuisines,
      avatar: nextAvatar,
    });
    if (chef.profileCompleted !== nextProfileCompleted) {
      changed = true;
    }
    cleaned.push({
      ...chef,
      cuisines: nextCuisines,
      avatar: nextAvatar,
      profileCompleted: nextProfileCompleted,
    });
  }
  return { cleaned, changed };
}

function ensureDbInitialized(): Chef[] {
  if (!fs.existsSync(DB_FILE)) {
    safeWriteJsonAtomicSync(DB_FILE, SEED_CHEFS);
    return [...SEED_CHEFS];
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const { cleaned, changed } = sanitizeLoadedChefs(parsed as Chef[]);
      if (changed) {
        safeWriteJsonAtomicSync(DB_FILE, cleaned);
      }
      return cleaned;
    }
  } catch {
    // Fallback to empty real-only DB if file was corrupted
  }
  safeWriteJsonAtomicSync(DB_FILE, SEED_CHEFS);
  return [...SEED_CHEFS];
}

let chefsDb: Chef[] = ensureDbInitialized();
const chefsById = new Map<string, Chef>();
const chefsByEmail = new Map<string, Chef>();

function rebuildChefIndexes() {
  chefsById.clear();
  chefsByEmail.clear();
  for (const chef of chefsDb) {
    chefsById.set(chef.id, chef);
    chefsByEmail.set(chef.email.trim().toLowerCase(), chef);
  }
}
rebuildChefIndexes();

// Async write-coalescing queue so high-concurrency logins/registrations never stall Node event loop
let dbFlushTimer: NodeJS.Timeout | null = null;
let dbFlushQueued = false;

async function flushDbNow() {
  await safeWriteJsonAtomicAsync(DB_FILE, chefsDb);
}

function saveDb(nextChefs: Chef[]) {
  chefsDb = nextChefs;
  rebuildChefIndexes();
  invalidateReadCache();
  if (IS_SERVERLESS) {
    safeWriteJsonAtomicSync(DB_FILE, chefsDb);
    return;
  }
  dbFlushQueued = true;
  if (dbFlushTimer) return;
  dbFlushTimer = setTimeout(() => {
    dbFlushTimer = null;
    if (!dbFlushQueued) return;
    dbFlushQueued = false;
    flushDbNow().catch((err) => {
      console.error('[ChefStore] Async DB flush failed:', err);
    });
  }, 150);
}

export function getRegisteredChefCount(): number {
  return chefsDb.length;
}

export function getAllChefsAdmin(): Chef[] {
  return [...chefsDb];
}

export function getPublicChefs(limit = 36): Chef[] {
  return chefsDb
    .slice(0, Math.max(1, limit))
    .map((c) => ({ ...c, phone: '', email: '' }));
}

export function queryChefsPaginated(params: {
  page?: number;
  limit?: number;
  q?: string;
  cuisine?: string;
  shardFilter?: number | null;
  includePrivate?: boolean;
}) {
  const page = Math.max(1, Math.floor(Number(params.page) || 1));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(params.limit) || 24)));
  const q = (params.q || '').trim().toLowerCase();
  const cuisine = (params.cuisine || '').trim().toLowerCase();
  const isAllCuisine = !cuisine || cuisine === 'all cuisines';
  const includePrivate = Boolean(params.includePrivate);

  const matched = chefsDb.filter((c) => {
    if (typeof params.shardFilter === 'number' && computeShardId(c.id) !== params.shardFilter) {
      return false;
    }
    if (!isAllCuisine && cuisine !== 'other') {
      if (!c.cuisines.some((item) => item.toLowerCase().includes(cuisine))) {
        return false;
      }
    }
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.city.toLowerCase().includes(q) ||
      c.country.toLowerCase().includes(q) ||
      c.currentWorkplace.toLowerCase().includes(q) ||
      c.title.toLowerCase().includes(q) ||
      c.cuisines.some((item) => item.toLowerCase().includes(q)) ||
      (includePrivate && (c.email.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q)))
    );
  });

  const startOffset = (page - 1) * limit;
  const sliced = matched
    .slice(startOffset, startOffset + limit)
    .map((c) => (includePrivate ? c : { ...c, phone: '', email: '' }));

  const registeredVerifiedCount = chefsDb.filter((c) => c.emailVerified).length;
  return {
    chefs: sliced,
    total: matched.length,
    registeredCount: chefsDb.length,
    totalEmailVerified: registeredVerifiedCount,
    page,
    limit,
    hasMore: startOffset + sliced.length < matched.length,
  };
}

export function findChefByEmail(email: string): Chef | undefined {
  const normalized = email.trim().toLowerCase();
  return chefsByEmail.get(normalized);
}

export function findChefById(id: string): Chef | undefined {
  return chefsById.get(id);
}

export function mergeCloudChefIntoDb(incoming: Partial<Chef> & { id: string; name: string }): Chef | null {
  const cleanId = String(incoming.id || '').trim();
  const cleanName = String(incoming.name || '').trim();
  if (!cleanId || cleanName.length < 2 || FAKE_SEED_CHEF_IDS.has(cleanId) || cleanId.startsWith('chef-net-')) {
    return null;
  }
  const normalizedEmail = normalizeEmail(incoming.email);
  const existing = chefsById.get(cleanId) || (normalizedEmail ? chefsByEmail.get(normalizedEmail) : undefined);
  const safeAvatar = sanitizeAvatarUrl(incoming.avatar) || existing?.avatar || DEFAULT_CHEF_AVATAR;
  const nowIso = new Date().toISOString();

  const merged: Chef = {
    id: existing?.id || cleanId,
    name: cleanName.slice(0, 80),
    email: normalizedEmail || existing?.email || '',
    phone: (typeof incoming.phone === 'string' && incoming.phone.trim()) ? incoming.phone.trim().slice(0, 30) : (existing?.phone || ''),
    currentWorkplace:
      (typeof incoming.currentWorkplace === 'string' && incoming.currentWorkplace.trim())
        ? incoming.currentWorkplace.trim().slice(0, 120)
        : existing?.currentWorkplace || 'Independent Culinary Studio',
    title:
      (typeof incoming.title === 'string' && incoming.title.trim())
        ? incoming.title.trim().slice(0, 100)
        : existing?.title || 'Chef',
    city:
      (typeof incoming.city === 'string' && incoming.city.trim())
        ? incoming.city.trim().slice(0, 60)
        : existing?.city || 'Global',
    country:
      (typeof incoming.country === 'string' && incoming.country.trim())
        ? incoming.country.trim().slice(0, 60)
        : existing?.country || 'International',
    avatar: safeAvatar,
    cuisines:
      Array.isArray(incoming.cuisines) && incoming.cuisines.length > 0
        ? incoming.cuisines.map((c) => String(c).trim()).filter(Boolean).slice(0, 12)
        : existing?.cuisines?.length
        ? existing.cuisines
        : ['International'],
    experienceYears:
      typeof incoming.experienceYears === 'number' && incoming.experienceYears >= 1 && incoming.experienceYears <= 60
        ? incoming.experienceYears
        : existing?.experienceYears || 5,
    verified: Boolean(existing?.verified ?? incoming.verified ?? true),
    emailVerified: Boolean(existing?.emailVerified ?? incoming.emailVerified ?? true),
    profileCompleted: true,
    registeredAt: existing?.registeredAt || incoming.registeredAt || nowIso,
    lastLoginAt: existing?.lastLoginAt || incoming.lastLoginAt || nowIso,
    bio:
      (typeof incoming.bio === 'string' && incoming.bio.trim())
        ? incoming.bio.trim().slice(0, 500)
        : existing?.bio || '',
    languages:
      Array.isArray(incoming.languages) && incoming.languages.length > 0
        ? incoming.languages.map((l) => String(l).trim()).filter(Boolean).slice(0, 10)
        : existing?.languages?.length
        ? existing.languages
        : ['English'],
  };
  merged.profileCompleted = isChefProfileComplete(merged);

  if (existing) {
    saveDb(chefsDb.map((c) => (c.id === existing.id ? merged : c)));
  } else {
    saveDb([merged, ...chefsDb]);
  }
  return merged;
}

export function toggleChefVerifiedInDb(chefId: string): Chef | null {
  const target = chefsById.get(chefId);
  if (!target) return null;
  const updatedChef = { ...target, verified: !target.verified };
  const updated = chefsDb.map((c) => (c.id === chefId ? updatedChef : c));
  saveDb(updated);
  return updatedChef;
}

export function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

export function sanitizeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/src/assets/images/')) {
    return LEGACY_AVATAR_UPGRADES[trimmed] || DEFAULT_CHEF_AVATAR;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    if (trimmed.length <= 6_000_000) return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' &&
      trimmed.length <= 500 &&
      (parsed.hostname === 'lh3.googleusercontent.com' ||
        parsed.hostname.endsWith('.googleusercontent.com') ||
        parsed.hostname === 'upload.wikimedia.org' ||
        parsed.hostname === 'thumb.wikimedia.org' ||
        parsed.hostname === 'live.staticflickr.com')
    ) {
      return trimmed;
    }
  } catch {
    // ignore malformed URLs
  }
  return null;
}

export interface ValidatedRegistrationInput {
  name: string;
  phone: string;
  email: string;
  currentWorkplace: string;
  title: string;
  city: string;
  country: string;
  experienceYears: number;
  cuisines: string[];
  avatar: string;
  bio: string;
}

export function validateRegistrationPayload(
  body: Record<string, unknown>
): { ok: true; data: ValidatedRegistrationInput } | { ok: false; error: string } {
  const name = typeof body.fullName === 'string' ? body.fullName.replace(/\s+/g, ' ').trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.replace(/\s+/g, ' ').trim() : '';
  const email = normalizeEmail(body.email);
  const currentWorkplace =
    typeof body.workplace === 'string' ? body.workplace.replace(/\s+/g, ' ').trim() : '';
  const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
  const city = typeof body.city === 'string' ? body.city.replace(/\s+/g, ' ').trim() : '';
  const country = typeof body.country === 'string' ? body.country.replace(/\s+/g, ' ').trim() : '';
  const experienceYears = Number(body.experienceYears);
  const rawCuisines = Array.isArray(body.cuisines)
    ? body.cuisines.filter((v): v is string => typeof v === 'string').join(',')
    : typeof body.cuisines === 'string'
    ? body.cuisines
    : '';
  const rawBio = typeof body.bio === 'string' ? body.bio.replace(/\s+/g, ' ').trim() : '';
  const avatar = sanitizeAvatarUrl(body.avatar);

  if (name.length < 2 || name.length > 80 || !/[A-Za-z\u00C0-\u024F\u0600-\u06FF]/.test(name)) {
    return { ok: false, error: 'Please enter a valid full name (at least 2 letters).' };
  }

  const digitsOnly = phone.replace(/\D/g, '');
  if (!/^[+\d\s().-]+$/.test(phone) || digitsOnly.length < 7 || digitsOnly.length > 15) {
    return {
      ok: false,
      error: 'Please enter a valid phone number (7 to 15 digits).',
    };
  }

  if (!isValidEmail(email)) {
    return { ok: false, error: 'Please enter a valid email address (e.g. chef@kitchen.com).' };
  }

  if (currentWorkplace.length < 2 || currentWorkplace.length > 120) {
    return {
      ok: false,
      error: 'Please enter the restaurant, hotel, or kitchen where you currently work.',
    };
  }

  if (title.length < 2 || title.length > 100) {
    return { ok: false, error: 'Please enter your valid culinary title or role.' };
  }

  if (city.length < 2 || city.length > 60) {
    return { ok: false, error: 'Please enter a valid city name.' };
  }

  if (country.length < 2 || country.length > 60) {
    return { ok: false, error: 'Please enter a valid country name.' };
  }

  if (!Number.isInteger(experienceYears) || experienceYears < 1 || experienceYears > 60) {
    return { ok: false, error: 'Years of experience must be a whole number between 1 and 60.' };
  }

  const cuisines = rawCuisines
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);

  if (cuisines.length === 0) {
    return { ok: false, error: 'Please select at least one cuisine or specialty.' };
  }

  if (!avatar) {
    return {
      ok: false,
      error: 'Chef portrait photo is mandatory. Please upload a valid image (JPG, PNG, or WebP).',
    };
  }

  return {
    ok: true,
    data: {
      name,
      phone,
      email,
      currentWorkplace,
      title,
      city,
      country,
      experienceYears,
      cuisines,
      avatar,
      bio:
        rawBio.slice(0, 500) ||
        `Chef ${name} working at ${currentWorkplace} with ${experienceYears} years of culinary experience.`,
    },
  };
}

interface PendingOtpRecord {
  purpose: 'login' | 'register';
  email: string;
  otpSalt: string;
  otpHash: Buffer;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
  registrationData?: ValidatedRegistrationInput;
}

const pendingOtps = new Map<string, PendingOtpRecord>();

function hashOtp(salt: string, otp: string): Buffer {
  return crypto.createHmac('sha256', SESSION_SECRET).update(`${salt}:${otp}`).digest();
}

function cleanEnvVal(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^["']|["']$/g, '').trim();
}

function inferSmtpHostFromEmail(user: string): string {
  const lower = user.toLowerCase();
  if (lower.endsWith('@gmail.com') || lower.endsWith('@googlemail.com')) return 'smtp.gmail.com';
  if (lower.endsWith('@outlook.com') || lower.endsWith('@hotmail.com') || lower.endsWith('@live.com')) {
    return 'smtp-mail.outlook.com';
  }
  if (lower.endsWith('@yahoo.com')) return 'smtp.mail.yahoo.com';
  if (lower.endsWith('@icloud.com') || lower.endsWith('@me.com')) return 'smtp.mail.me.com';
  if (lower.endsWith('@zoho.com')) return 'smtp.zoho.com';
  return '';
}

function getSmtpConfig() {
  const resendApiKey = cleanEnvVal(process.env.RESEND_API_KEY);
  const user =
    cleanEnvVal(process.env.SMTP_USER) ||
    cleanEnvVal(process.env.GMAIL_USER) ||
    cleanEnvVal(process.env.EMAIL_USER) ||
    cleanEnvVal(process.env.MAIL_USER);
  const rawHost = cleanEnvVal(process.env.SMTP_HOST) || cleanEnvVal(process.env.EMAIL_HOST);
  const host = rawHost || inferSmtpHostFromEmail(user);
  const port = Number(cleanEnvVal(process.env.SMTP_PORT)) || 587;
  const rawPass =
    cleanEnvVal(process.env.SMTP_PASS) ||
    cleanEnvVal(process.env.GMAIL_APP_PASSWORD) ||
    cleanEnvVal(process.env.GMAIL_PASS) ||
    cleanEnvVal(process.env.EMAIL_PASS) ||
    cleanEnvVal(process.env.MAIL_PASS);
  const pass =
    host.toLowerCase().includes('gmail') && rawPass
      ? rawPass.replace(/\s+/g, '')
      : rawPass;
  const from =
    cleanEnvVal(process.env.SMTP_FROM) ||
    cleanEnvVal(process.env.RESEND_FROM) ||
    (user ? `Chefsbook <${user}>` : 'Chefsbook <onboarding@resend.dev>');
  return { resendApiKey, host, port, user, pass, from };
}

function hasSmtpConfigured(): boolean {
  const cfg = getSmtpConfig();
  return Boolean(cfg.resendApiKey || (cfg.host && cfg.user && cfg.pass));
}

export function getSmtpDiagnostics() {
  const cfg = getSmtpConfig();
  const isGmail = cfg.host.toLowerCase().includes('gmail');
  return {
    configured: Boolean(cfg.resendApiKey || (cfg.host && cfg.user && cfg.pass)),
    provider: cfg.resendApiKey ? 'resend' : cfg.host && cfg.user && cfg.pass ? 'smtp' : 'unconfigured',
    host: cfg.host || null,
    port: cfg.port,
    userSet: Boolean(cfg.user),
    userDomain: cfg.user.includes('@') ? cfg.user.split('@')[1] : null,
    passLength: cfg.pass.length,
    isGmail,
    looksLikeGmailAppPassword: isGmail ? /^[a-z]{16}$/i.test(cfg.pass) : null,
  };
}

export async function sendTransactionalOtpEmail(params: {
  toEmail: string;
  otp: string;
  actionLabel: string;
  subjectPrefix?: string;
}): Promise<{
  deliveryMode: 'smtp';
}> {
  const {
    toEmail,
    otp,
    actionLabel,
    subjectPrefix = 'Chefsbook Verification Code',
  } = params;
  const { resendApiKey, host, port, user, pass, from } = getSmtpConfig();

  const textBody = `Your one-time verification code to ${actionLabel} is: ${otp}\n\nThis code expires in 10 minutes. If you did not request this code, please ignore this email.`;
  const htmlBody = `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;">
        <h2 style="margin:0 0 8px;color:#0f172a;">Chefsbook</h2>
        <p style="color:#475569;font-size:14px;">Use this verification code to ${actionLabel}:</p>
        <div style="margin:20px 0;padding:16px;background:#fff5ee;border:1px solid #fed7aa;border-radius:8px;text-align:center;font-size:28px;font-weight:700;letter-spacing:6px;color:#c85814;">${otp}</div>
        <p style="color:#64748b;font-size:12px;">Valid for 10 minutes.</p>
      </div>`;

  // 1. Send via Resend HTTPS API if RESEND_API_KEY is configured
  if (resendApiKey) {
    const resendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [toEmail],
        subject: `${subjectPrefix}: ${otp}`,
        text: textBody,
        html: htmlBody,
      }),
    });
    if (resendRes.ok) {
      return { deliveryMode: 'smtp' };
    }
    const errText = await resendRes.text().catch(() => '');
    console.error('[Resend OTP Error]', resendRes.status, errText.slice(0, 180));
    if (!host || !user || !pass) {
      throw new Error(
        `Email delivery failed via Resend (HTTP ${resendRes.status}). Check RESEND_API_KEY and RESEND_FROM in your Vercel Project Environment Variables.`
      );
    }
  }

  // 2. Require valid SMTP configuration when Resend is not set
  if (!host || !user || !pass) {
    if (user && pass && !host) {
      throw new Error(
        'SMTP_HOST is required for non-Gmail addresses. Add SMTP_HOST (plus SMTP_USER and SMTP_PASS) in Vercel → Project → Settings → Environment Variables, then redeploy.'
      );
    }
    throw new Error(
      'Email OTP requires SMTP_USER and SMTP_PASS (or RESEND_API_KEY) in Vercel → Project → Settings → Environment Variables. Add them and redeploy so codes are sent to your inbox.'
    );
  }

  // 3. Deliver real transactional OTP email directly to inbox via SMTP
  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });

    await transporter.sendMail({
      from,
      to: toEmail,
      subject: `${subjectPrefix}: ${otp}`,
      text: textBody,
      html: htmlBody,
    });

    return { deliveryMode: 'smtp' };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'SMTP delivery failed';
    console.error('[SMTP OTP Error]', rawMsg);
    const isBadLogin =
      rawMsg.includes('535') || rawMsg.includes('Username and Password');
    const isGmail = host.toLowerCase().includes('gmail');
    const looksLikeAppPass = /^[a-z]{16}$/i.test(pass);
    if (isBadLogin && isGmail) {
      throw new Error(
        !looksLikeAppPass
          ? `Gmail rejected SMTP_PASS (${pass.length} characters). Create a 16-letter Google App Password at myaccount.google.com/apppasswords and save it as SMTP_PASS in Vercel Environment Variables.`
          : `Gmail rejected the App Password for ${user}. Generate a fresh 16-letter App Password on that exact Gmail account and update SMTP_PASS in Vercel Environment Variables.`
      );
    }
    throw new Error(`Could not send verification email (${rawMsg.slice(0, 140)}).`);
  }
}

async function deliverOtpEmail(
  toEmail: string,
  otp: string,
  purpose: 'login' | 'register'
) {
  const actionLabel =
    purpose === 'register'
      ? 'complete your Chefsbook chef account registration'
      : 'sign in to Chefsbook';
  return sendTransactionalOtpEmail({
    toEmail,
    otp,
    actionLabel,
    subjectPrefix: 'Your Chefsbook Verification Code',
  });
}

const usedOtpSalts = new Set<string>();

interface SignedOtpChallenge {
  purpose: 'login' | 'register';
  email: string;
  otpSalt: string;
  otpHashHex: string;
  expiresAt: number;
  registrationData?: Omit<ValidatedRegistrationInput, 'avatar'> & { avatar?: string };
}

function createOtpChallengeToken(record: PendingOtpRecord): string {
  // Keep serverless OTP token compact (omit large base64 avatars in the challenge token if huge)
  const regPayload = record.registrationData
    ? {
        ...record.registrationData,
        avatar:
          record.registrationData.avatar.length <= 250_000
            ? record.registrationData.avatar
            : DEFAULT_CHEF_AVATAR,
      }
    : undefined;
  const challenge: SignedOtpChallenge = {
    purpose: record.purpose,
    email: record.email,
    otpSalt: record.otpSalt,
    otpHashHex: record.otpHash.toString('hex'),
    expiresAt: record.expiresAt,
    registrationData: regPayload,
  };
  const payload = Buffer.from(JSON.stringify(challenge)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`otp:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyOtpChallengeToken(token: unknown): PendingOtpRecord | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`otp:${payload}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as Partial<SignedOtpChallenge>;
    if (
      (parsed.purpose !== 'login' && parsed.purpose !== 'register') ||
      typeof parsed.email !== 'string' ||
      typeof parsed.otpSalt !== 'string' ||
      typeof parsed.otpHashHex !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return null;
    }
    return {
      purpose: parsed.purpose,
      email: parsed.email,
      otpSalt: parsed.otpSalt,
      otpHash: Buffer.from(parsed.otpHashHex, 'hex'),
      expiresAt: parsed.expiresAt,
      lastSentAt: Date.now(),
      attempts: 0,
      registrationData: parsed.registrationData
        ? {
            ...parsed.registrationData,
            avatar: parsed.registrationData.avatar || DEFAULT_CHEF_AVATAR,
          }
        : undefined,
    };
  } catch {
    return null;
  }
}

export async function issueEmailOtp(params: {
  purpose: 'login' | 'register';
  body: Record<string, unknown>;
}): Promise<
  | {
      ok: true;
      email: string;
      expiresInSeconds: number;
      deliveryMode: 'smtp';
      otpToken: string;
    }
  | { ok: false; status: number; error: string }
> {
  const email = normalizeEmail(params.body.email);
  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Please enter a valid email address.' };
  }

  const key = `${params.purpose}:${email}`;
  const existingOtp = pendingOtps.get(key);
  if (existingOtp && Date.now() - existingOtp.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existingOtp.lastSentAt)) / 1000);
    return {
      ok: false,
      status: 429,
      error: `Please wait ${waitSec}s before requesting another OTP for ${email}.`,
    };
  }

  let registrationData: ValidatedRegistrationInput | undefined;
  const existingChef = findChefByEmail(email);

  if (params.purpose === 'register') {
    if (existingChef) {
      return {
        ok: false,
        status: 409,
        error: 'An account with this email already exists. Please switch to Chef Sign In (OTP).',
      };
    }
    const validation = validateRegistrationPayload(params.body);
    if (!validation.ok) {
      return { ok: false, status: 400, error: validation.error };
    }
    registrationData = validation.data;
  } else if (!existingChef) {
    return {
      ok: false,
      status: 404,
      error:
        'No registered chef account found for this email. Please complete the full Join as a Chef registration form first.',
    };
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpSalt = crypto.randomBytes(16).toString('hex');
  const otpHash = hashOtp(otpSalt, otp);

  const record: PendingOtpRecord = {
    purpose: params.purpose,
    email,
    otpSalt,
    otpHash,
    expiresAt: Date.now() + OTP_TTL_MS,
    lastSentAt: Date.now(),
    attempts: 0,
    registrationData,
  };
  pendingOtps.set(key, record);
  const otpToken = createOtpChallengeToken(record);

  try {
    const delivery = await deliverOtpEmail(email, otp, params.purpose);
    return {
      ok: true,
      email,
      expiresInSeconds: OTP_TTL_MS / 1000,
      deliveryMode: delivery.deliveryMode,
      otpToken,
    };
  } catch (err) {
    pendingOtps.delete(key);
    const errMsg = err instanceof Error ? err.message : 'Failed to send verification email.';
    return {
      ok: false,
      status: errMsg.includes('Environment Variables') ? 503 : 502,
      error: errMsg,
    };
  }
}

export function createSessionToken(
  chef: Chef,
  rememberFor30Days = false
): { token: string; exp: number; remembered: boolean } {
  const remembered = Boolean(rememberFor30Days);
  const exp = Date.now() + (remembered ? REMEMBER_SESSION_TTL_MS : SESSION_TTL_MS);
  const compactAvatar =
    chef.avatar && !chef.avatar.startsWith('data:') && chef.avatar.length <= 320
      ? chef.avatar
      : chef.avatar
      ? DEFAULT_CHEF_AVATAR
      : '';
  const profileCompleted = isChefProfileComplete(chef);
  const payload = Buffer.from(
    JSON.stringify({
      chefId: chef.id,
      email: chef.email,
      name: chef.name,
      phone: chef.phone || '',
      title: chef.title,
      workplace: chef.currentWorkplace,
      city: chef.city,
      country: chef.country,
      avatar: compactAvatar,
      cuisines: chef.cuisines.slice(0, 6),
      expYears: chef.experienceYears,
      verified: chef.verified,
      profileCompleted,
      exp,
      remembered,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, exp, remembered };
}

export function verifySessionTokenWithMeta(
  token: string
): { chef: Chef; exp: number; remembered: boolean } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      chefId?: string;
      email?: string;
      name?: string;
      phone?: string;
      title?: string;
      workplace?: string;
      city?: string;
      country?: string;
      avatar?: string;
      cuisines?: string[];
      expYears?: number;
      verified?: boolean;
      profileCompleted?: boolean;
      exp?: number;
      remembered?: boolean;
    };
    if (!parsed.chefId || !parsed.exp || Date.now() > parsed.exp) return null;
    const found = findChefById(parsed.chefId) || (parsed.email ? findChefByEmail(parsed.email) : undefined);
    if (found) {
      const normalizedChef: Chef = {
        ...found,
        profileCompleted: isChefProfileComplete(found),
      };
      return { chef: normalizedChef, exp: parsed.exp, remembered: Boolean(parsed.remembered) };
    }
    // Serverless cold-start fallback: reconstruct verified Chef from HMAC-signed session token
    if (parsed.email && parsed.name) {
      const nowIso = new Date().toISOString();
      const restoredCompleted = parsed.profileCompleted !== false;
      const restoredChef: Chef = {
        id: parsed.chefId,
        name: parsed.name,
        email: parsed.email,
        phone: parsed.phone || '',
        currentWorkplace: parsed.workplace || (restoredCompleted ? 'Independent Kitchen' : ''),
        title: parsed.title || (restoredCompleted ? 'Chef' : ''),
        city: parsed.city || (restoredCompleted ? 'Global' : ''),
        country: parsed.country || (restoredCompleted ? 'International' : ''),
        avatar: parsed.avatar || (restoredCompleted ? DEFAULT_CHEF_AVATAR : ''),
        cuisines:
          Array.isArray(parsed.cuisines) && parsed.cuisines.length > 0
            ? parsed.cuisines
            : restoredCompleted
            ? ['International']
            : [],
        experienceYears: typeof parsed.expYears === 'number' ? parsed.expYears : restoredCompleted ? 5 : 0,
        verified: Boolean(parsed.verified ?? restoredCompleted),
        emailVerified: true,
        profileCompleted: restoredCompleted,
        emailVerifiedAt: nowIso,
        registeredAt: nowIso,
        lastLoginAt: nowIso,
        bio: restoredCompleted ? `Chef ${parsed.name} on Chefsbook.` : '',
        languages: ['English'],
      };
      return { chef: restoredChef, exp: parsed.exp, remembered: Boolean(parsed.remembered) };
    }
    return null;
  } catch {
    return null;
  }
}

export function verifySessionToken(token: string): Chef | null {
  return verifySessionTokenWithMeta(token)?.chef ?? null;
}

export function verifyEmailOtpAndAuthenticate(params: {
  purpose: 'login' | 'register';
  email: unknown;
  otp: unknown;
  otpToken?: unknown;
  rememberFor30Days?: boolean;
}):
  | { ok: true; chef: Chef; token: string; exp: number; remembered: boolean }
  | { ok: false; status: number; error: string } {
  const email = normalizeEmail(params.email);
  const otp = typeof params.otp === 'string' ? params.otp.replace(/\s+/g, '').trim() : '';
  const rememberFor30Days = Boolean(params.rememberFor30Days);

  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Please enter a valid email address.' };
  }
  if (!/^\d{6}$/.test(otp)) {
    return { ok: false, status: 400, error: 'Please enter the exact 6-digit OTP code.' };
  }

  const key = `${params.purpose}:${email}`;
  let record = pendingOtps.get(key);
  let fromStatelessToken = false;

  if (!record && params.otpToken) {
    const verifiedTokenRecord = verifyOtpChallengeToken(params.otpToken);
    if (
      verifiedTokenRecord &&
      verifiedTokenRecord.purpose === params.purpose &&
      verifiedTokenRecord.email === email &&
      !usedOtpSalts.has(verifiedTokenRecord.otpSalt)
    ) {
      record = verifiedTokenRecord;
      fromStatelessToken = true;
    }
  }

  if (!record) {
    return {
      ok: false,
      status: 400,
      error: 'No active OTP found for this email. Please click Send OTP first.',
    };
  }

  if (Date.now() > record.expiresAt) {
    pendingOtps.delete(key);
    return { ok: false, status: 400, error: 'This OTP has expired. Please request a new code.' };
  }

  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    pendingOtps.delete(key);
    return {
      ok: false,
      status: 429,
      error: 'Too many invalid OTP attempts. Please request a new verification code.',
    };
  }

  const candidateHash = hashOtp(record.otpSalt, otp);
  if (
    candidateHash.length !== record.otpHash.length ||
    !crypto.timingSafeEqual(candidateHash, record.otpHash)
  ) {
    if (fromStatelessToken) {
      pendingOtps.set(key, { ...record, attempts: record.attempts + 1 });
    } else {
      record.attempts += 1;
    }
    const attemptsUsed = fromStatelessToken ? record.attempts + 1 : record.attempts;
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - attemptsUsed);
    return {
      ok: false,
      status: 401,
      error:
        remaining > 0
          ? `Incorrect OTP code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Too many incorrect OTP attempts. Please request a new code.',
    };
  }

  pendingOtps.delete(key);
  usedOtpSalts.add(record.otpSalt);
  if (usedOtpSalts.size > 5000) {
    usedOtpSalts.clear();
  }
  const nowIso = new Date().toISOString();

  if (params.purpose === 'register') {
    if (!record.registrationData) {
      return { ok: false, status: 400, error: 'Registration details missing. Please try again.' };
    }
    if (findChefByEmail(email)) {
      return { ok: false, status: 409, error: 'This email is already registered.' };
    }
    const newChef: Chef = {
      id: `chef-${Date.now()}`,
      name: record.registrationData.name,
      email: record.registrationData.email,
      phone: record.registrationData.phone,
      currentWorkplace: record.registrationData.currentWorkplace,
      title: record.registrationData.title,
      city: record.registrationData.city,
      country: record.registrationData.country,
      avatar: record.registrationData.avatar,
      cuisines: record.registrationData.cuisines,
      experienceYears: record.registrationData.experienceYears,
      verified: true,
      emailVerified: true,
      profileCompleted: true,
      emailVerifiedAt: nowIso,
      registeredAt: nowIso,
      lastLoginAt: nowIso,
      bio: record.registrationData.bio,
      languages: ['English'],
    };
    saveDb([newChef, ...chefsDb]);
    const session = createSessionToken(newChef, rememberFor30Days);
    return {
      ok: true,
      chef: newChef,
      token: session.token,
      exp: session.exp,
      remembered: session.remembered,
    };
  }

  const existing = findChefByEmail(email);
  if (existing) {
    const updatedChef: Chef = {
      ...existing,
      emailVerified: true,
      profileCompleted: isChefProfileComplete(existing),
      emailVerifiedAt: existing.emailVerifiedAt || nowIso,
      lastLoginAt: nowIso,
    };
    saveDb(chefsDb.map((c) => (c.id === existing.id ? updatedChef : c)));
    const session = createSessionToken(updatedChef, rememberFor30Days);
    return {
      ok: true,
      chef: updatedChef,
      token: session.token,
      exp: session.exp,
      remembered: session.remembered,
    };
  }

  return {
    ok: false,
    status: 404,
    error:
      'No registered chef profile found for this email. Please complete the full Join as a Chef registration form first.',
  };
}

export async function authenticateWithFirebaseGoogle(params: {
  idToken: unknown;
  rememberFor30Days?: boolean;
}): Promise<
  | {
      ok: true;
      chef: Chef;
      token: string;
      exp: number;
      remembered: boolean;
      requiresProfileCompletion: boolean;
    }
  | { ok: false; status: number; error: string }
> {
  const idToken = typeof params.idToken === 'string' ? params.idToken.trim() : '';
  if (!idToken || idToken.length < 40 || idToken.length > 8192) {
    return { ok: false, status: 401, error: 'Invalid or missing Google sign-in token.' };
  }
  if (!FIREBASE_API_KEY) {
    return {
      ok: false,
      status: 503,
      error: 'Firebase Google authentication is not configured on this server.',
    };
  }

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(10000),
      }
    );

    if (!lookupRes.ok) {
      return {
        ok: false,
        status: 401,
        error: 'Could not verify your Google sign-in session. Please try signing in again.',
      };
    }

    const data = (await lookupRes.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        photoUrl?: string;
      }>;
    };

    const verifiedUser = Array.isArray(data.users) ? data.users[0] : undefined;
    const email = normalizeEmail(verifiedUser?.email);
    if (!verifiedUser || !isValidEmail(email)) {
      return {
        ok: false,
        status: 401,
        error: 'Google did not return a verified email address for this account.',
      };
    }

    const rememberFor30Days = Boolean(params.rememberFor30Days);
    const nowIso = new Date().toISOString();
    const existing = findChefByEmail(email);

    if (existing) {
      const completed = isChefProfileComplete(existing);
      const updatedChef: Chef = {
        ...existing,
        emailVerified: true,
        profileCompleted: completed,
        emailVerifiedAt: existing.emailVerifiedAt || nowIso,
        lastLoginAt: nowIso,
      };
      saveDb(chefsDb.map((c) => (c.id === existing.id ? updatedChef : c)));
      const session = createSessionToken(updatedChef, rememberFor30Days);
      return {
        ok: true,
        chef: updatedChef,
        token: session.token,
        exp: session.exp,
        remembered: session.remembered,
        requiresProfileCompletion: !completed,
      };
    }

    const displayName =
      typeof verifiedUser.displayName === 'string' && verifiedUser.displayName.trim().length >= 2
        ? verifiedUser.displayName.replace(/\s+/g, ' ').trim().slice(0, 80)
        : email.split('@')[0] || 'Chef';
    const safeGooglePhoto = sanitizeAvatarUrl(verifiedUser.photoUrl) || '';

    const pendingChef: Chef = {
      id: `chef-g-${Date.now()}`,
      name: displayName,
      email,
      phone: '',
      currentWorkplace: '',
      title: '',
      city: '',
      country: '',
      avatar: safeGooglePhoto,
      cuisines: [],
      experienceYears: 0,
      verified: false,
      emailVerified: true,
      profileCompleted: false,
      emailVerifiedAt: nowIso,
      registeredAt: nowIso,
      lastLoginAt: nowIso,
      bio: '',
      languages: ['English'],
    };

    saveDb([pendingChef, ...chefsDb]);
    const session = createSessionToken(pendingChef, rememberFor30Days);
    return {
      ok: true,
      chef: pendingChef,
      token: session.token,
      exp: session.exp,
      remembered: session.remembered,
      requiresProfileCompletion: true,
    };
  } catch (err) {
    console.error('[Google Auth Error]', err instanceof Error ? err.message : err);
    return {
      ok: false,
      status: 502,
      error: 'Unable to reach Google authentication right now. Please try again.',
    };
  }
}

export function completeChefProfileInDb(params: {
  chef: Chef;
  body: Record<string, unknown>;
  rememberFor30Days?: boolean;
}):
  | { ok: true; chef: Chef; token: string; exp: number; remembered: boolean }
  | { ok: false; status: number; error: string } {
  const lockedEmail = normalizeEmail(params.chef.email);
  if (!isValidEmail(lockedEmail)) {
    return { ok: false, status: 400, error: 'Authenticated account email is invalid.' };
  }

  // Always enforce the authenticated chef's verified email server-side
  const validation = validateRegistrationPayload({
    ...params.body,
    email: lockedEmail,
  });
  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }

  const nowIso = new Date().toISOString();
  const existing = findChefById(params.chef.id) || findChefByEmail(lockedEmail);

  const completedChef: Chef = {
    id: existing?.id || params.chef.id,
    name: validation.data.name,
    email: lockedEmail,
    phone: validation.data.phone,
    currentWorkplace: validation.data.currentWorkplace,
    title: validation.data.title,
    city: validation.data.city,
    country: validation.data.country,
    avatar: validation.data.avatar,
    cuisines: validation.data.cuisines,
    experienceYears: validation.data.experienceYears,
    verified: true,
    emailVerified: true,
    profileCompleted: true,
    emailVerifiedAt: existing?.emailVerifiedAt || nowIso,
    registeredAt: existing?.registeredAt || nowIso,
    lastLoginAt: nowIso,
    bio: validation.data.bio,
    languages: existing?.languages?.length ? existing.languages : ['English'],
  };

  if (existing && chefsById.has(existing.id)) {
    saveDb(chefsDb.map((c) => (c.id === existing.id ? completedChef : c)));
  } else {
    saveDb([completedChef, ...chefsDb]);
  }

  const session = createSessionToken(completedChef, Boolean(params.rememberFor30Days));
  return {
    ok: true,
    chef: completedChef,
    token: session.token,
    exp: session.exp,
    remembered: session.remembered,
  };
}

export function createChefRecordInDb(
  body: Record<string, unknown>
): { ok: true; chef: Chef } | { ok: false; status: number; error: string } {
  const validation = validateRegistrationPayload(body);
  if (!validation.ok) {
    return { ok: false, status: 400, error: validation.error };
  }
  if (findChefByEmail(validation.data.email)) {
    return { ok: false, status: 409, error: 'A chef with this email already exists.' };
  }
  const nowIso = new Date().toISOString();
  const newChef: Chef = {
    id: `chef-${Date.now()}`,
    name: validation.data.name,
    email: validation.data.email,
    phone: validation.data.phone,
    currentWorkplace: validation.data.currentWorkplace,
    title: validation.data.title,
    city: validation.data.city,
    country: validation.data.country,
    avatar: validation.data.avatar,
    cuisines: validation.data.cuisines,
    experienceYears: validation.data.experienceYears,
    verified: false,
    emailVerified: false,
    profileCompleted: true,
    registeredAt: nowIso,
    bio: validation.data.bio,
    languages: ['English'],
  };
  saveDb([newChef, ...chefsDb]);
  return { ok: true, chef: newChef };
}

export function getSmtpStatus(): boolean {
  return hasSmtpConfigured();
}
