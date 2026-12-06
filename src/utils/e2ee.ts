// Real Client-Side Peer-to-Peer End-to-End Encryption (ECDH P-256 + AES-256-GCM)
// Private keys never leave the user's device or their strictly owner-only encrypted key vault.

export const E2EE_VERSION = 'ecdh-p256-aes256gcm-v1';

export interface ChefE2EEKeyPair {
  publicKeyJwk: string;
  privateKeyJwk: string;
  createdAtMs: number;
}

export interface EncryptedEnvelope {
  ciphertext: string;
  iv: string;
  e2eeVersion: string;
  senderPublicKey: string;
  recipientPublicKey: string;
}

export interface DecryptedMessagePayload {
  text: string;
  image?: string;
}

const STORAGE_PREFIX = 'chefsbook_e2ee_kp_v1_';
const derivedAesKeyCache = new Map<string, CryptoKey>();

export function isWebCryptoAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.crypto) &&
    Boolean(window.crypto.subtle)
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function isValidPublicKeyJwkString(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 600) return false;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return (
      parsed.kty === 'EC' &&
      parsed.crv === 'P-256' &&
      typeof parsed.x === 'string' &&
      parsed.x.length >= 20 &&
      typeof parsed.y === 'string' &&
      parsed.y.length >= 20 &&
      parsed.d === undefined
    );
  } catch {
    return false;
  }
}

export function isValidPrivateKeyJwkString(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 900) return false;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    return (
      parsed.kty === 'EC' &&
      parsed.crv === 'P-256' &&
      typeof parsed.x === 'string' &&
      typeof parsed.y === 'string' &&
      typeof parsed.d === 'string' &&
      parsed.d.length >= 20
    );
  } catch {
    return false;
  }
}

export async function generateE2EEKeyPair(): Promise<ChefE2EEKeyPair> {
  if (!isWebCryptoAvailable()) {
    throw new Error('Web Crypto API is unavailable in this browser context.');
  }
  const keyPair = await window.crypto.subtle.generateKey(
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    true,
    ['deriveKey']
  );

  const pubRaw = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const privRaw = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);

  // Store canonical minimal public JWK without private fields
  const cleanPub: JsonWebKey = {
    kty: pubRaw.kty,
    crv: pubRaw.crv,
    x: pubRaw.x,
    y: pubRaw.y,
    ext: true,
  };

  return {
    publicKeyJwk: JSON.stringify(cleanPub),
    privateKeyJwk: JSON.stringify(privRaw),
    createdAtMs: Date.now(),
  };
}

export function getLocalKeyPair(keyScope: string): ChefE2EEKeyPair | null {
  if (typeof window === 'undefined' || !keyScope) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${keyScope}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChefE2EEKeyPair>;
    if (
      isValidPublicKeyJwkString(parsed.publicKeyJwk) &&
      isValidPrivateKeyJwkString(parsed.privateKeyJwk)
    ) {
      return {
        publicKeyJwk: parsed.publicKeyJwk,
        privateKeyJwk: parsed.privateKeyJwk,
        createdAtMs: typeof parsed.createdAtMs === 'number' ? parsed.createdAtMs : Date.now(),
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveLocalKeyPair(keyScope: string, kp: ChefE2EEKeyPair): void {
  if (typeof window === 'undefined' || !keyScope) return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${keyScope}`, JSON.stringify(kp));
  } catch {
    // ignore storage quota errors
  }
}

async function deriveSharedAesKey(
  myPrivateKeyJwk: string,
  peerPublicKeyJwk: string
): Promise<CryptoKey> {
  const cacheKey = `${myPrivateKeyJwk.slice(-24)}::${peerPublicKeyJwk}`;
  const cached = derivedAesKeyCache.get(cacheKey);
  if (cached) return cached;

  const privObj = JSON.parse(myPrivateKeyJwk) as JsonWebKey;
  const pubObj = JSON.parse(peerPublicKeyJwk) as JsonWebKey;

  // Strip key_ops on imported public key to avoid browser-specific Web Crypto mismatches
  const cleanPubObj: JsonWebKey = {
    kty: pubObj.kty,
    crv: pubObj.crv,
    x: pubObj.x,
    y: pubObj.y,
    ext: true,
  };

  const privateKey = await window.crypto.subtle.importKey(
    'jwk',
    privObj,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey']
  );

  const peerPublicKey = await window.crypto.subtle.importKey(
    'jwk',
    cleanPubObj,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const aesKey = await window.crypto.subtle.deriveKey(
    {
      name: 'ECDH',
      public: peerPublicKey,
    },
    privateKey,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    ['encrypt', 'decrypt']
  );

  derivedAesKeyCache.set(cacheKey, aesKey);
  return aesKey;
}

export async function encryptMessagePayload(
  myPrivateKeyJwk: string,
  myPublicKeyJwk: string,
  theirPublicKeyJwk: string,
  payload: DecryptedMessagePayload
): Promise<EncryptedEnvelope> {
  const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, theirPublicKeyJwk);
  const iv = new Uint8Array(new ArrayBuffer(12));
  window.crypto.getRandomValues(iv);

  const encoded = new TextEncoder().encode(
    JSON.stringify({
      text: payload.text || '',
      image: payload.image || undefined,
    })
  );

  const cipherBuffer = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    encoded
  );

  return {
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
    iv: bytesToBase64(iv),
    e2eeVersion: E2EE_VERSION,
    senderPublicKey: myPublicKeyJwk,
    recipientPublicKey: theirPublicKeyJwk,
  };
}

export async function decryptMessagePayload(
  myPrivateKeyJwk: string,
  peerPublicKeyJwk: string,
  envelope: { ciphertext: string; iv: string }
): Promise<DecryptedMessagePayload | null> {
  if (!isWebCryptoAvailable()) return null;
  if (!envelope.ciphertext || !envelope.iv) return null;
  if (!isValidPrivateKeyJwkString(myPrivateKeyJwk) || !isValidPublicKeyJwkString(peerPublicKeyJwk)) {
    return null;
  }
  try {
    const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, peerPublicKeyJwk);
    const ivBytes = base64ToBytes(envelope.iv);
    const cipherBytes = base64ToBytes(envelope.ciphertext);
    const plainBuffer = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes },
      aesKey,
      cipherBytes
    );
    const decoded = new TextDecoder().decode(plainBuffer);
    const parsed = JSON.parse(decoded) as Partial<DecryptedMessagePayload>;
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      image: typeof parsed.image === 'string' && parsed.image ? parsed.image : undefined,
    };
  } catch {
    return null;
  }
}

export async function computeKeyFingerprint(publicKeyJwk: string): Promise<string> {
  if (!isWebCryptoAvailable() || !publicKeyJwk) return '';
  try {
    const digest = await window.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(publicKeyJwk)
    );
    const hex = Array.from(new Uint8Array(digest))
      .slice(0, 8)
      .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
      .join('');
    return hex.match(/.{1,4}/g)?.join(' ') || hex;
  } catch {
    return '';
  }
}
