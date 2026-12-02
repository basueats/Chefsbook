import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isValidEmail, normalizeEmail, sendTransactionalOtpEmail } from './chefStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const ADMIN_AUTH_FILE = path.resolve(DATA_DIR, 'admin-auth.json');

if (!ADMIN_AUTH_FILE.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid admin auth storage path.');
}

const ADMIN_SESSION_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 15 * 1000;
const OTP_MAX_ATTEMPTS = 5;

const DEFAULT_ADMIN_EMAIL = 'supritamone@gmail.com';
// Pre-computed salted scrypt digest for initial admin access (no plaintext credential in source)
const INITIAL_ADMIN_SALT = '9f4a2e7c8b1d3056a4f9e2c7d8b1a305';
const INITIAL_ADMIN_HASH =
  'e4a3994fa4937606055eeffb69d80e33ee1bf88533d158a84980a290e1eb6b76ef2b79fc3684553f5a785d72c30b18977d721d779fffa176e7babf4e6bb8f998';

export interface AdminRecord {
  email: string;
  previousEmails: string[];
  passwordSalt: string;
  passwordHash: string;
  updatedAt: string;
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password: string, salt: string, expectedHex: string): boolean {
  const actualBuf = Buffer.from(hashPassword(password, salt), 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function buildInitialAdminRecord(): AdminRecord {
  const configuredEmail = normalizeEmail(process.env.ADMIN_EMAIL) || DEFAULT_ADMIN_EMAIL;
  const configuredPw = process.env.ADMIN_INITIAL_PASSWORD?.trim();
  const salt = configuredPw ? crypto.randomBytes(16).toString('hex') : INITIAL_ADMIN_SALT;
  const hash = configuredPw ? hashPassword(configuredPw, salt) : INITIAL_ADMIN_HASH;

  return {
    email: configuredEmail,
    previousEmails: Array.from(new Set([configuredEmail, DEFAULT_ADMIN_EMAIL])),
    passwordSalt: salt,
    passwordHash: hash,
    updatedAt: new Date().toISOString(),
  };
}

function ensureAdminRecord(): AdminRecord {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(ADMIN_AUTH_FILE)) {
    const initial = buildInitialAdminRecord();
    fs.writeFileSync(ADMIN_AUTH_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(ADMIN_AUTH_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<AdminRecord>;
    if (
      parsed &&
      typeof parsed.email === 'string' &&
      typeof parsed.passwordSalt === 'string' &&
      typeof parsed.passwordHash === 'string'
    ) {
      const email = normalizeEmail(parsed.email) || DEFAULT_ADMIN_EMAIL;
      const prevList = Array.isArray(parsed.previousEmails)
        ? parsed.previousEmails.map(normalizeEmail).filter(Boolean)
        : [];
      return {
        email,
        previousEmails: Array.from(new Set([email, DEFAULT_ADMIN_EMAIL, ...prevList])),
        passwordSalt: parsed.passwordSalt,
        passwordHash: parsed.passwordHash,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    }
  } catch {
    // Re-seed if corrupted
  }
  const initial = buildInitialAdminRecord();
  fs.writeFileSync(ADMIN_AUTH_FILE, JSON.stringify(initial, null, 2), 'utf8');
  return initial;
}

let adminRecord: AdminRecord = ensureAdminRecord();

function saveAdminRecord(next: AdminRecord) {
  adminRecord = next;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = path.resolve(DATA_DIR, `admin-auth.${Date.now()}.tmp`);
  if (!tmpFile.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid temporary admin auth path.');
  }
  fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmpFile, ADMIN_AUTH_FILE);
}

export function createAdminToken(email: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      email,
      exp: Date.now() + ADMIN_SESSION_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAdminToken(token: string): { email: string; role: 'admin' } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      email?: string;
      exp?: number;
    };
    if (
      parsed.role !== 'admin' ||
      !parsed.email ||
      !parsed.exp ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return { email: parsed.email, role: 'admin' };
  } catch {
    return null;
  }
}

export function loginAdmin(params: {
  email: unknown;
  password: unknown;
}):
  | { ok: true; token: string; adminEmail: string }
  | { ok: false; status: number; error: string } {
  const email = normalizeEmail(params.email);
  const password = typeof params.password === 'string' ? params.password : '';

  if (!isValidEmail(email) || !password) {
    return { ok: false, status: 400, error: 'Admin email ID and password are required.' };
  }

  const record = adminRecord;
  const isKnownEmail = email === record.email || record.previousEmails.includes(email);
  if (!isKnownEmail || !verifyPassword(password, record.passwordSalt, record.passwordHash)) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid admin email ID or password. Use Forgot Password to reset via Email OTP.',
    };
  }

  return {
    ok: true,
    token: createAdminToken(record.email),
    adminEmail: record.email,
  };
}

interface PendingResetOtp {
  email: string;
  otpSalt: string;
  otpHash: Buffer;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
}

const resetOtps = new Map<string, PendingResetOtp>();

function hashOtp(salt: string, otp: string): Buffer {
  return crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(`${salt}:${otp}`).digest();
}

export async function issueAdminResetOtp(rawEmail: unknown): Promise<
  | {
      ok: true;
      email: string;
      expiresInSeconds: number;
      deliveryMode: 'smtp' | 'preview';
      previewOtp?: string;
      smtpWarning?: string;
    }
  | { ok: false; status: number; error: string }
> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Please enter a valid admin email ID.' };
  }

  const record = adminRecord;
  const matchesKnownAdminEmail =
    email === record.email || record.previousEmails.includes(email);
  if (!matchesKnownAdminEmail) {
    return {
      ok: false,
      status: 403,
      error:
        'Entered email does not match the registered or previous admin email ID for Chefsbook.',
    };
  }

  const existing = resetOtps.get(email);
  if (existing && Date.now() - existing.lastSentAt < OTP_COOLDOWN_MS) {
    const waitSec = Math.ceil((OTP_COOLDOWN_MS - (Date.now() - existing.lastSentAt)) / 1000);
    return {
      ok: false,
      status: 429,
      error: `Please wait ${waitSec}s before requesting another reset OTP.`,
    };
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const otpSalt = crypto.randomBytes(16).toString('hex');
  const otpHash = hashOtp(otpSalt, otp);

  resetOtps.set(email, {
    email,
    otpSalt,
    otpHash,
    expiresAt: Date.now() + OTP_TTL_MS,
    lastSentAt: Date.now(),
    attempts: 0,
  });

  try {
    const delivery = await sendTransactionalOtpEmail({
      toEmail: email,
      otp,
      actionLabel: 'reset your Chefsbook Admin Console password',
      subjectPrefix: 'Chefsbook Admin Password Reset OTP',
    });

    return {
      ok: true,
      email,
      expiresInSeconds: OTP_TTL_MS / 1000,
      deliveryMode: delivery.deliveryMode,
      previewOtp: delivery.previewOtp,
      smtpWarning: delivery.smtpWarning,
    };
  } catch (err) {
    resetOtps.delete(email);
    return {
      ok: false,
      status: 502,
      error:
        err instanceof Error
          ? `Failed to send admin reset OTP: ${err.message}`
          : 'Failed to send admin reset OTP.',
    };
  }
}

export function resetAdminPasswordWithOtp(params: {
  email: unknown;
  otp: unknown;
  newPassword: unknown;
}):
  | { ok: true; token: string; adminEmail: string }
  | { ok: false; status: number; error: string } {
  const email = normalizeEmail(params.email);
  const otp = typeof params.otp === 'string' ? params.otp.replace(/\s+/g, '').trim() : '';
  const newPassword = typeof params.newPassword === 'string' ? params.newPassword.trim() : '';

  if (!isValidEmail(email)) {
    return { ok: false, status: 400, error: 'Please enter a valid admin email ID.' };
  }
  if (!/^\d{6}$/.test(otp)) {
    return { ok: false, status: 400, error: 'Please enter the exact 6-digit OTP.' };
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    return { ok: false, status: 400, error: 'New password must be at least 8 characters long.' };
  }

  const pending = resetOtps.get(email);
  if (!pending) {
    return {
      ok: false,
      status: 400,
      error: 'No active reset OTP found. Please request a reset OTP first.',
    };
  }
  if (Date.now() > pending.expiresAt) {
    resetOtps.delete(email);
    return { ok: false, status: 400, error: 'Reset OTP has expired. Please request a new code.' };
  }
  if (pending.attempts >= OTP_MAX_ATTEMPTS) {
    resetOtps.delete(email);
    return {
      ok: false,
      status: 429,
      error: 'Too many invalid OTP attempts. Please request a new reset OTP.',
    };
  }

  const candidateHash = hashOtp(pending.otpSalt, otp);
  if (
    candidateHash.length !== pending.otpHash.length ||
    !crypto.timingSafeEqual(candidateHash, pending.otpHash)
  ) {
    pending.attempts += 1;
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - pending.attempts);
    return {
      ok: false,
      status: 401,
      error:
        remaining > 0
          ? `Incorrect OTP code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Too many incorrect attempts. Request a new reset OTP.',
    };
  }

  resetOtps.delete(email);
  const newSalt = crypto.randomBytes(16).toString('hex');
  const newHash = hashPassword(newPassword, newSalt);
  const nextRecord: AdminRecord = {
    email: adminRecord.email,
    previousEmails: Array.from(new Set([...adminRecord.previousEmails, email, adminRecord.email])),
    passwordSalt: newSalt,
    passwordHash: newHash,
    updatedAt: new Date().toISOString(),
  };
  saveAdminRecord(nextRecord);

  return {
    ok: true,
    token: createAdminToken(nextRecord.email),
    adminEmail: nextRecord.email,
  };
}
