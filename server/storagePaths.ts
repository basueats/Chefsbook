import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import zlib from 'zlib';

const gzipAsync = promisify(zlib.gzip);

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

function resolveCandidateReadFiles(targetFile: string): string[] {
  const candidates: string[] = [];
  const addFile = (p: string) => {
    if (!candidates.includes(p)) candidates.push(p);
  };

  if (targetFile.endsWith('.gz')) {
    addFile(targetFile);
    addFile(targetFile.slice(0, -3));
  } else {
    addFile(targetFile);
    addFile(`${targetFile}.gz`);
  }

  if (IS_SERVERLESS) {
    const base = path.basename(targetFile);
    const bundledBase = base.endsWith('.gz') ? base : `${base}.gz`;
    const bundledPlain = base.endsWith('.gz') ? base.slice(0, -3) : base;
    addFile(path.resolve(BUNDLED_DATA_DIR, bundledBase));
    addFile(path.resolve(BUNDLED_DATA_DIR, bundledPlain));
  }

  return candidates;
}

export function safeReadJsonSync<T = unknown>(targetFile: string): T | null {
  const candidates = resolveCandidateReadFiles(targetFile);
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      if (candidate.endsWith('.gz')) {
        const compressed = fs.readFileSync(candidate);
        const text = zlib.gunzipSync(compressed).toString('utf8');
        return JSON.parse(text) as T;
      }
      const raw = fs.readFileSync(candidate, 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      // Try next candidate
    }
  }
  return null;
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
    const serialized = JSON.stringify(data);
    if (writableTarget.endsWith('.gz')) {
      const gzBuffer = zlib.gzipSync(Buffer.from(serialized, 'utf8'), { level: 6 });
      fs.writeFileSync(tmpFile, gzBuffer);
    } else {
      fs.writeFileSync(tmpFile, serialized, 'utf8');
    }
    fs.renameSync(tmpFile, writableTarget);

    if (writableTarget.endsWith('.gz')) {
      const legacyUncompressed = writableTarget.slice(0, -3);
      if (legacyUncompressed.startsWith(WRITABLE_DATA_DIR + path.sep) && fs.existsSync(legacyUncompressed)) {
        try {
          fs.unlinkSync(legacyUncompressed);
        } catch {
          // ignore cleanup failure
        }
      }
    }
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
    const serialized = JSON.stringify(data);
    if (writableTarget.endsWith('.gz')) {
      const gzBuffer = await gzipAsync(Buffer.from(serialized, 'utf8'), { level: 6 });
      await fs.promises.writeFile(tmpFile, gzBuffer);
    } else {
      await fs.promises.writeFile(tmpFile, serialized, 'utf8');
    }
    await fs.promises.rename(tmpFile, writableTarget);

    if (writableTarget.endsWith('.gz')) {
      const legacyUncompressed = writableTarget.slice(0, -3);
      if (legacyUncompressed.startsWith(WRITABLE_DATA_DIR + path.sep) && fs.existsSync(legacyUncompressed)) {
        try {
          await fs.promises.unlink(legacyUncompressed);
        } catch {
          // ignore cleanup failure
        }
      }
    }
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
