import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NOW_REGION
);

const BUNDLED_DATA_DIR = path.resolve(__dirname, '..', 'data');
const WRITABLE_DATA_DIR = IS_SERVERLESS
  ? path.join(os.tmpdir(), 'chefsbook-data')
  : BUNDLED_DATA_DIR;

export function getDataDir(): string {
  return WRITABLE_DATA_DIR;
}

export function resolveDataFilePath(filename: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
    throw new Error('Invalid storage filename.');
  }
  const target = path.resolve(WRITABLE_DATA_DIR, filename);
  if (!target.startsWith(WRITABLE_DATA_DIR + path.sep)) {
    throw new Error('Invalid storage path.');
  }
  if (IS_SERVERLESS && !fs.existsSync(target)) {
    const bundled = path.resolve(BUNDLED_DATA_DIR, filename);
    if (bundled.startsWith(BUNDLED_DATA_DIR + path.sep) && fs.existsSync(bundled)) {
      return bundled;
    }
  }
  return target;
}

function resolveWritableTarget(targetFile: string): string {
  if (targetFile.startsWith(WRITABLE_DATA_DIR + path.sep)) {
    return targetFile;
  }
  if (IS_SERVERLESS && targetFile.startsWith(BUNDLED_DATA_DIR + path.sep)) {
    const redirected = path.resolve(WRITABLE_DATA_DIR, path.basename(targetFile));
    if (redirected.startsWith(WRITABLE_DATA_DIR + path.sep)) {
      return redirected;
    }
  }
  throw new Error('Refusing write outside writable data directory.');
}

export function safeWriteJsonAtomicSync(targetFile: string, data: unknown): void {
  const writableTarget = resolveWritableTarget(targetFile);
  const dir = path.dirname(writableTarget);
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpFile = path.resolve(
      dir,
      `${path.basename(writableTarget)}.${process.pid}.${Date.now()}.tmp`
    );
    if (!tmpFile.startsWith(WRITABLE_DATA_DIR + path.sep)) {
      throw new Error('Invalid temporary storage path.');
    }
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, writableTarget);
  } catch (err) {
    console.warn('[Storage] Sync write skipped:', err instanceof Error ? err.message : err);
  }
}

export async function safeWriteJsonAtomicAsync(targetFile: string, data: unknown): Promise<void> {
  const writableTarget = resolveWritableTarget(targetFile);
  const dir = path.dirname(writableTarget);
  try {
    if (!fs.existsSync(dir)) {
      await fs.promises.mkdir(dir, { recursive: true });
    }
    const tmpFile = path.resolve(
      dir,
      `${path.basename(writableTarget)}.${process.pid}.${Date.now()}.tmp`
    );
    if (!tmpFile.startsWith(WRITABLE_DATA_DIR + path.sep)) {
      throw new Error('Invalid temporary storage path.');
    }
    await fs.promises.writeFile(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    await fs.promises.rename(tmpFile, writableTarget);
  } catch (err) {
    console.warn('[Storage] Async write skipped:', err instanceof Error ? err.message : err);
  }
}

let cachedFallbackSecret: string | null = null;

export function getSharedServerSecret(firebaseProjectId = ''): string {
  const explicit = process.env.SESSION_SECRET?.trim();
  if (explicit && explicit.length >= 16) return explicit;
  if (cachedFallbackSecret) return cachedFallbackSecret;
  const seedParts = [
    process.env.VERCEL_PROJECT_ID,
    process.env.SMTP_PASS,
    process.env.GEMINI_API_KEY,
    firebaseProjectId,
    'chefsbook-session-hmac-v1',
  ].filter(Boolean);
  cachedFallbackSecret = crypto
    .createHash('sha256')
    .update(seedParts.join('|'))
    .digest('hex');
  return cachedFallbackSecret;
}
