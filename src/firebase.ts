import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  type DocumentData,
  documentId,
  disableNetwork,
  enableNetwork,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  onSnapshot,
  orderBy,
  type Query,
  query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type {
  Chef,
  ChefNotification,
  ChefStory,
  CommunityPost,
  DirectMessage,
  MessageThread,
  PostCategory,
} from './types';
import { upgradeImageUrlToHd } from './utils/hdImageUrl';
import { REAL_CHEF_PHOTOS } from './data/realPhotos';
import {
  ChefE2EEKeyPair,
  decryptMessagePayload,
  E2EE_VERSION,
  EncryptedEnvelope,
  generateE2EEKeyPair,
  getLocalKeyPair,
  isValidPrivateKeyJwkString,
  isValidPublicKeyJwkString,
  isWebCryptoAvailable,
  saveLocalKeyPair,
} from './utils/e2ee';

const app = initializeApp(firebaseConfig);
function createFirestoreInstance() {
  try {
    return initializeFirestore(
      app,
      {
        ignoreUndefinedProperties: true,
        experimentalForceLongPolling: true,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}
export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let isPageExiting = false;
let networkPaused = false;
let connectionTestSucceeded = false;

function isFirestoreOfflineError(error: unknown): boolean {
  const msg =
    error instanceof Error ? error.message.toLowerCase() : String(error || '').toLowerCase();
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code).toLowerCase()
      : '';
  return (
    code === 'unavailable' ||
    msg.includes('client is offline') ||
    msg.includes('unavailable') ||
    msg.includes('network error')
  );
}

export async function pauseFirestoreNetwork(): Promise<void> {
  if (networkPaused) return;
  networkPaused = true;
  try {
    await disableNetwork(db);
  } catch {
    // ignore if already disabled
  }
}

export async function resumeFirestoreNetwork(): Promise<void> {
  if (isPageExiting) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (!networkPaused) return;
  networkPaused = false;
  try {
    await enableNetwork(db);
  } catch {
    // ignore transient enable failures
  }
}

async function verifyFirestoreConfigViaRest(): Promise<'ok' | 'bad_config' | 'network_error'> {
  if (!firebaseConfig.projectId || !firebaseConfig.firestoreDatabaseId || !firebaseConfig.apiKey) {
    return 'bad_config';
  }
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(
      firebaseConfig.firestoreDatabaseId
    )}/documents/test/connection?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(5000) : undefined,
    });
    if (res.status === 200 || res.status === 403 || res.status === 401) {
      return 'ok';
    }
    if (res.status === 404 || res.status === 400) {
      return 'bad_config';
    }
    return 'ok';
  } catch {
    return 'network_error';
  }
}

async function testConnection() {
  if (connectionTestSucceeded || isPageExiting) return;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (typeof window !== 'undefined') {
      window.addEventListener(
        'online',
        () => {
          void resumeFirestoreNetwork().then(() => testConnection());
        },
        { once: true }
      );
    }
    return;
  }

  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'visible') {
          void testConnection();
        }
      },
      { once: true }
    );
    return;
  }

  // First confirm endpoint/project configuration with lightweight REST so transient WebChannel drops never emit false config errors
  const restProbe = await verifyFirestoreConfigViaRest();
  if (restProbe === 'bad_config') {
    console.error('Please check your Firebase configuration.');
    return;
  }
  if (restProbe === 'network_error') {
    if (typeof window !== 'undefined') {
      window.addEventListener(
        'online',
        () => {
          void resumeFirestoreNetwork().then(() => testConnection());
        },
        { once: true }
      );
    }
    return;
  }

  if (isPageExiting) return;

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    connectionTestSucceeded = true;
  } catch (error) {
    const isTransientOffline = isFirestoreOfflineError(error);
    if (!isTransientOffline) {
      // Reaching Firestore and receiving permission-denied confirms healthy connectivity
      connectionTestSucceeded = true;
      return;
    }
    // REST already confirmed project/database config is valid; ensure network is enabled without disabling active queries
    if (!isPageExiting && networkPaused && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      await resumeFirestoreNetwork();
    }
  }
}

function attachNetworkLifecycleListeners() {
  if (typeof window === 'undefined') return;
  const handleExit = () => {
    isPageExiting = true;
    void pauseFirestoreNetwork();
  };
  const handleResume = () => {
    isPageExiting = false;
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      void resumeFirestoreNetwork().then(() => {
        if (!connectionTestSucceeded) {
          void testConnection();
        }
      });
    }
  };
  window.addEventListener('offline', handleExit);
  window.addEventListener('pagehide', handleExit);
  window.addEventListener('beforeunload', handleExit);
  window.addEventListener('online', handleResume);
  window.addEventListener('focus', handleResume);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        handleResume();
      }
    });
  }
  window.addEventListener('pageshow', (e) => {
    if (e.persisted || networkPaused || isPageExiting) {
      handleResume();
    }
  });
}

function scheduleInitialConnectionCheck() {
  attachNetworkLifecycleListeners();
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    void testConnection();
    return;
  }
  const run = () => {
    window.setTimeout(() => {
      if (!isPageExiting) {
        void testConnection();
      }
    }, 1500);
  };
  if (document.readyState === 'complete') {
    run();
  } else {
    window.addEventListener('load', run, { once: true });
  }
}
scheduleInitialConnectionCheck();

export async function signInChefWithGoogle(): Promise<{
  idToken: string;
  email: string;
  displayName: string;
  photoURL: string;
}> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const idToken = await result.user.getIdToken(true);
    return {
      idToken,
      email: result.user.email || '',
      displayName: result.user.displayName || '',
      photoURL: upgradeImageUrlToHd(result.user.photoURL || ''),
    };
  } catch (err: unknown) {
    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Google sign-in popup was closed before finishing. Please try again.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error('Your browser blocked the Google sign-in popup. Please allow popups for this site and try again.');
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error(
        `This domain (${window.location.hostname}) is not yet added to Firebase Authorized Domains. Add it in Firebase Console → Authentication → Settings → Authorized domains, or sign in with Email OTP below.`
      );
    }
    throw new Error(
      err instanceof Error ? err.message : 'Google sign-in could not be completed. Please try again.'
    );
  }
}

export async function signOutFirebaseChef(): Promise<void> {
  try {
    await signOut(auth);
  } catch {
    // ignore if already signed out
  }
}

export async function getFirebaseIdTokenSilently(): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    return null;
  }
}

function isCustomUploadedUrl(url: string | undefined): boolean {
  if (!url) return false;
  const s = url.trim();
  if (s.startsWith('data:image/')) return true;
  if (s.startsWith('/api/feed/media/')) return true;
  return false;
}

function safeBlueprintUrl(raw: string | undefined, fallback = ''): string {
  const s = (raw || '').trim();
  if (!s) return fallback;
  if (s.startsWith('https://') && s.length <= 500) return s;
  if (/^\/api\/[a-zA-Z0-9/_.-]+$/.test(s) && s.length <= 500) return s;
  return fallback;
}

function safeAvatarForFirestore(raw: string | undefined, fallback: string): string {
  const s = (raw || '').trim();
  if (!s) return upgradeImageUrlToHd(fallback);
  if (s.startsWith('/api/chefs/avatar/')) return upgradeImageUrlToHd(fallback);
  if (s.startsWith('https://') && s.length <= 500) return upgradeImageUrlToHd(s);
  if (/^\/api\/feed\/media\/[a-zA-Z0-9._-]+$/.test(s) && s.length <= 500) return s;
  if (/^\/assets\/aistudio\/[a-zA-Z0-9._-]+$/.test(s) && s.length <= 500) return s;
  if (s === '/icon.svg') return s;
  const compact = s.replace(/\s+/g, '');
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(compact) && compact.length <= 260000) {
    return compact;
  }
  return upgradeImageUrlToHd(fallback);
}

function safePostMediaForFirestore(raw: string | undefined, fallback = ''): string {
  const s = (raw || '').trim();
  if (!s) return upgradeImageUrlToHd(fallback);
  if (s.startsWith('https://') && s.length <= 500) return upgradeImageUrlToHd(s);
  if (/^\/api\/feed\/media\/[a-zA-Z0-9._-]+$/.test(s) && s.length <= 500) return s;
  if (/^\/assets\/aistudio\/[a-zA-Z0-9._-]+$/.test(s) && s.length <= 500) return s;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= 450000) {
    return s;
  }
  return upgradeImageUrlToHd(fallback);
}

function safeVideoUrlForFirestore(raw: string | undefined): string {
  const s = (raw || '').trim();
  if (!s || s.length > 500) return '';
  if (/^\/api\/chefs\/video\/[a-zA-Z0-9._-]+$/.test(s)) return s;
  if (s.startsWith('https://')) return s;
  return '';
}

function sanitizeStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (typeof item === 'string' ? item.trim().slice(0, maxLen) : ''))
    .filter(Boolean)
    .slice(0, maxItems);
}

function safeMinString(
  raw: unknown,
  minLen: number,
  maxLen: number,
  fallback: string
): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length < minLen) return fallback.slice(0, maxLen);
  return trimmed.slice(0, maxLen);
}

export interface FirestoreSyncOutcome {
  ok: boolean;
  synced: boolean;
  reason?: 'no-firebase-auth' | 'offline' | 'transient' | 'error';
  error?: string;
}

let pendingChefProfileSave: Promise<FirestoreSyncOutcome> = Promise.resolve({
  ok: true,
  synced: false,
  reason: 'no-firebase-auth',
});

class FirestoreTimeoutError extends Error {
  constructor(ms: number) {
    super(`Firestore request timed out after ${ms}ms`);
    this.name = 'FirestoreTimeoutError';
  }
}

function isTransientFirestoreError(err: unknown): boolean {
  if (err instanceof FirestoreTimeoutError) return true;
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('timed out') ||
    msg.includes('client is offline')
  );
}

function withFirestoreTimeout<T>(promise: Promise<T>, ms = 15_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new FirestoreTimeoutError(ms));
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isPlaceholderChefTitle(v: unknown): boolean {
  const s = typeof v === 'string' ? v.trim() : '';
  return !s || s === 'Chef' || s === 'Chef Member' || s === 'Executive Chef';
}

function isPlaceholderChefWorkplace(v: unknown): boolean {
  const s = typeof v === 'string' ? v.trim() : '';
  return !s || s === 'Independent Kitchen' || s === 'Independent Culinary Studio';
}

function isPlaceholderChefCity(v: unknown): boolean {
  const s = typeof v === 'string' ? v.trim() : '';
  return !s || s === 'Global';
}

function isPlaceholderChefCountry(v: unknown): boolean {
  const s = typeof v === 'string' ? v.trim() : '';
  return !s || s === 'International';
}

function isPlaceholderChefBio(v: unknown): boolean {
  const s = typeof v === 'string' ? v.trim() : '';
  return !s || /^Chef .+ on Chefsbook\.?$/i.test(s);
}

function isPlaceholderCuisineList(raw: unknown): boolean {
  if (!Array.isArray(raw) || raw.length === 0) return true;
  return raw.length === 1 && String(raw[0]).trim() === 'International';
}

function isPlaceholderLanguageList(raw: unknown): boolean {
  if (!Array.isArray(raw) || raw.length === 0) return true;
  return raw.length === 1 && String(raw[0]).trim() === 'English';
}

// Permanently persist the signed-in Google chef's profile in Cloud Firestore so backend restarts/redeploys NEVER wipe chef profiles.
export function saveChefProfileToFirestore(
  chef: Chef,
  uploadedAvatarOrOptions?:
    | string
    | { uploadedAvatarDataUrl?: string; forceOverwrite?: boolean }
): Promise<FirestoreSyncOutcome> {
  const uploadedAvatarDataUrl =
    typeof uploadedAvatarOrOptions === 'string'
      ? uploadedAvatarOrOptions
      : uploadedAvatarOrOptions?.uploadedAvatarDataUrl;
  const forceOverwrite =
    typeof uploadedAvatarOrOptions === 'object' && uploadedAvatarOrOptions !== null
      ? Boolean(uploadedAvatarOrOptions.forceOverwrite)
      : false;

  const run = async (): Promise<FirestoreSyncOutcome> => {
    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      return { ok: true, synced: false, reason: 'no-firebase-auth' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: true, synced: false, reason: 'offline' };
    }
    if (networkPaused) {
      await resumeFirestoreNetwork();
    }

    const uid = user.uid;
    const publicRef = doc(db, 'chefsPublic', uid);
    const privateRef = doc(db, 'chefsPrivate', uid);

    const fallbackPhoto = safeBlueprintUrl(user.photoURL ?? undefined, '') || '/icon.svg';
    const preferredAvatarSource =
      uploadedAvatarDataUrl && uploadedAvatarDataUrl.startsWith('data:image/')
        ? uploadedAvatarDataUrl
        : chef.avatar;
    let candidateAvatar = safeAvatarForFirestore(
      preferredAvatarSource,
      safeAvatarForFirestore(chef.avatar, fallbackPhoto)
    );
    if (!candidateAvatar) {
      candidateAvatar = '/icon.svg';
    }

    const cleanedCuisines = sanitizeStringList(chef.cuisines, 12, 60);
    const safeCuisines = cleanedCuisines.length > 0 ? cleanedCuisines : ['International'];

    const cleanedLanguages = sanitizeStringList(chef.languages, 10, 40);
    const safeLanguages = cleanedLanguages.length > 0 ? cleanedLanguages : ['English'];

    const rawExp = Number(chef.experienceYears);
    const safeExp = Number.isFinite(rawExp) ? Math.min(60, Math.max(0, Math.round(rawExp))) : 0;

    const safeName = safeMinString(chef.name, 2, 80, safeMinString(user.displayName, 2, 80, 'Chef Member'));
    const safeTitle = safeMinString(chef.title, 2, 100, 'Chef');
    const safeWorkplace = safeMinString(chef.currentWorkplace, 2, 120, 'Independent Kitchen');
    const safeCity = safeMinString(chef.city, 2, 60, 'Global');
    const safeCountry = safeMinString(chef.country, 2, 60, 'International');
    const safeBio = typeof chef.bio === 'string' ? chef.bio.trim().slice(0, 1200) : '';
    const safeHeadline = typeof chef.headline === 'string' ? chef.headline.trim().slice(0, 140) : '';
    const safeCertifications = sanitizeStringList(chef.certifications, 12, 160);
    const safeLearning = sanitizeStringList(chef.learning, 12, 160);
    const safeSkills = sanitizeStringList(chef.skills, 16, 60);
    const safeAwards = sanitizeStringList(chef.awards, 10, 140);
    const safeAvailability =
      typeof chef.availability === 'string' ? chef.availability.trim().slice(0, 80) : '';
    const safeWebsiteUrl =
      typeof chef.websiteUrl === 'string' && chef.websiteUrl.trim().startsWith('https://')
        ? chef.websiteUrl.trim().slice(0, 300)
        : '';
    const safeIntroVideoUrl = safeVideoUrlForFirestore(chef.introVideoUrl);
    const rawDuration = Number(chef.introVideoDurationSec);
    const safeIntroVideoDurationSec =
      safeIntroVideoUrl && Number.isFinite(rawDuration) && rawDuration > 0 && rawDuration <= 120
        ? Math.round(rawDuration)
        : 0;
    const safeIntroVideoTitle =
      safeIntroVideoUrl && typeof chef.introVideoTitle === 'string'
        ? chef.introVideoTitle.trim().slice(0, 140)
        : '';

    try {
      const existingPub = await withFirestoreTimeout(getDoc(publicRef));
      if (existingPub.exists()) {
        const existingData = existingPub.data() as Record<string, unknown>;
        const existingAvatar = typeof existingData.avatar === 'string' ? existingData.avatar : '';
        const existingIsEphemeralDisk = existingAvatar.startsWith('/api/chefs/avatar/');
        const existingLocked =
          !existingIsEphemeralDisk &&
          (Boolean(existingData.avatarLocked) || isCustomUploadedUrl(existingAvatar));

        const isIncomingDataUrl = Boolean(
          (uploadedAvatarDataUrl && uploadedAvatarDataUrl.startsWith('data:image/')) ||
            candidateAvatar.startsWith('data:image/')
        );
        // Protect any permanently uploaded inline portrait against accidental fallback overwrites,
        // while NEVER letting a stale ephemeral /api/chefs/avatar/ path block a new upload or valid URL.
        if (
          !isIncomingDataUrl &&
          existingLocked &&
          existingAvatar &&
          existingAvatar.startsWith('data:image/') &&
          !candidateAvatar.startsWith('data:image/') &&
          safeAvatarForFirestore(existingAvatar, '')
        ) {
          candidateAvatar = safeAvatarForFirestore(existingAvatar, candidateAvatar);
        }

        const safeLocked =
          isIncomingDataUrl ||
          isCustomUploadedUrl(candidateAvatar) ||
          (Boolean(chef.avatarLocked) && !candidateAvatar.startsWith('/api/chefs/avatar/')) ||
          existingLocked;

        const existingName =
          typeof existingData.name === 'string' && existingData.name.trim().length >= 2
            ? existingData.name.trim().slice(0, 80)
            : '';
        const existingTitle =
          typeof existingData.title === 'string' ? existingData.title.trim().slice(0, 100) : '';
        const existingWorkplace =
          typeof existingData.currentWorkplace === 'string'
            ? existingData.currentWorkplace.trim().slice(0, 120)
            : '';
        const existingCity =
          typeof existingData.city === 'string' ? existingData.city.trim().slice(0, 60) : '';
        const existingCountry =
          typeof existingData.country === 'string' ? existingData.country.trim().slice(0, 60) : '';
        const existingBio =
          typeof existingData.bio === 'string' ? existingData.bio.trim().slice(0, 1200) : '';
        const existingExp =
          typeof existingData.experienceYears === 'number' &&
          Number.isFinite(existingData.experienceYears)
            ? Math.min(60, Math.max(0, Math.round(existingData.experienceYears)))
            : 0;
        const existingCuisines = sanitizeStringList(existingData.cuisines, 12, 60);
        const existingLanguages = sanitizeStringList(existingData.languages, 10, 40);
        const existingHeadline =
          typeof existingData.headline === 'string' ? existingData.headline.trim().slice(0, 140) : '';
        const existingCertifications = sanitizeStringList(existingData.certifications, 12, 160);
        const existingLearning = sanitizeStringList(existingData.learning, 12, 160);
        const existingSkills = sanitizeStringList(existingData.skills, 16, 60);
        const existingAwards = sanitizeStringList(existingData.awards, 10, 140);
        const existingAvailability =
          typeof existingData.availability === 'string'
            ? existingData.availability.trim().slice(0, 80)
            : '';
        const existingWebsiteUrl =
          typeof existingData.websiteUrl === 'string' && existingData.websiteUrl.trim().startsWith('https://')
            ? existingData.websiteUrl.trim().slice(0, 300)
            : '';
        const existingVideoUrl = safeVideoUrlForFirestore(
          typeof existingData.introVideoUrl === 'string' ? existingData.introVideoUrl : ''
        );
        const existingVideoDuration =
          existingVideoUrl &&
          typeof existingData.introVideoDurationSec === 'number' &&
          existingData.introVideoDurationSec > 0 &&
          existingData.introVideoDurationSec <= 120
            ? Math.round(existingData.introVideoDurationSec)
            : 0;
        const existingVideoTitle =
          existingVideoUrl && typeof existingData.introVideoTitle === 'string'
            ? existingData.introVideoTitle.trim().slice(0, 140)
            : '';

        // Unless explicitly saved from EditChefProfileModal (forceOverwrite=true), NEVER let cold-start default/placeholder fields overwrite real saved profile data!
        const finalName = !forceOverwrite && safeName === 'Chef Member' && existingName ? existingName : safeName;
        const finalTitle =
          !forceOverwrite && isPlaceholderChefTitle(safeTitle) && !isPlaceholderChefTitle(existingTitle)
            ? existingTitle
            : safeTitle;
        const finalWorkplace =
          !forceOverwrite &&
          isPlaceholderChefWorkplace(safeWorkplace) &&
          !isPlaceholderChefWorkplace(existingWorkplace)
            ? existingWorkplace
            : safeWorkplace;
        const finalCity =
          !forceOverwrite && isPlaceholderChefCity(safeCity) && !isPlaceholderChefCity(existingCity)
            ? existingCity
            : safeCity;
        const finalCountry =
          !forceOverwrite &&
          isPlaceholderChefCountry(safeCountry) &&
          !isPlaceholderChefCountry(existingCountry)
            ? existingCountry
            : safeCountry;
        const finalExp = !forceOverwrite && safeExp === 0 && existingExp > 0 ? existingExp : safeExp;
        const finalBio =
          !forceOverwrite && isPlaceholderChefBio(safeBio) && !isPlaceholderChefBio(existingBio)
            ? existingBio
            : safeBio;
        const finalCuisines =
          !forceOverwrite &&
          isPlaceholderCuisineList(safeCuisines) &&
          !isPlaceholderCuisineList(existingCuisines)
            ? existingCuisines
            : safeCuisines;
        const finalLanguages =
          !forceOverwrite &&
          isPlaceholderLanguageList(safeLanguages) &&
          !isPlaceholderLanguageList(existingLanguages)
            ? existingLanguages
            : safeLanguages;
        const finalHeadline =
          !forceOverwrite && !safeHeadline && existingHeadline ? existingHeadline : safeHeadline;
        const finalCertifications =
          !forceOverwrite && safeCertifications.length === 0 && existingCertifications.length > 0
            ? existingCertifications
            : safeCertifications;
        const finalLearning =
          !forceOverwrite && safeLearning.length === 0 && existingLearning.length > 0
            ? existingLearning
            : safeLearning;
        const finalSkills =
          !forceOverwrite && safeSkills.length === 0 && existingSkills.length > 0
            ? existingSkills
            : safeSkills;
        const finalAwards =
          !forceOverwrite && safeAwards.length === 0 && existingAwards.length > 0
            ? existingAwards
            : safeAwards;
        const finalAvailability =
          !forceOverwrite && !safeAvailability && existingAvailability
            ? existingAvailability
            : safeAvailability;
        const finalWebsiteUrl =
          !forceOverwrite && !safeWebsiteUrl && existingWebsiteUrl
            ? existingWebsiteUrl
            : safeWebsiteUrl;
        const finalIntroVideoUrl =
          !forceOverwrite && !safeIntroVideoUrl && existingVideoUrl
            ? existingVideoUrl
            : safeIntroVideoUrl;
        const finalIntroVideoDurationSec =
          !forceOverwrite && !safeIntroVideoUrl && existingVideoUrl
            ? existingVideoDuration
            : safeIntroVideoDurationSec;
        const finalIntroVideoTitle =
          !forceOverwrite && !safeIntroVideoUrl && existingVideoUrl
            ? existingVideoTitle
            : safeIntroVideoTitle;

        const sameAsExisting =
          !forceOverwrite &&
          existingName === finalName &&
          existingTitle === finalTitle &&
          existingWorkplace === finalWorkplace &&
          existingCity === finalCity &&
          existingCountry === finalCountry &&
          existingAvatar === candidateAvatar &&
          Boolean(existingData.avatarLocked) === safeLocked &&
          existingExp === finalExp &&
          existingBio === finalBio &&
          existingHeadline === finalHeadline &&
          existingAvailability === finalAvailability &&
          existingWebsiteUrl === finalWebsiteUrl &&
          existingVideoUrl === finalIntroVideoUrl &&
          JSON.stringify(existingCuisines) === JSON.stringify(finalCuisines) &&
          JSON.stringify(existingLanguages) === JSON.stringify(finalLanguages) &&
          JSON.stringify(existingCertifications) === JSON.stringify(finalCertifications) &&
          JSON.stringify(existingLearning) === JSON.stringify(finalLearning) &&
          JSON.stringify(existingSkills) === JSON.stringify(finalSkills) &&
          JSON.stringify(existingAwards) === JSON.stringify(finalAwards);

        if (!sameAsExisting) {
          const needsSchemaRepair =
            existingData.uid !== uid || !(existingData.createdAt instanceof Timestamp);
          const publicPayload = {
            isPublic: true,
            name: finalName,
            title: finalTitle,
            currentWorkplace: finalWorkplace,
            city: finalCity,
            country: finalCountry,
            avatar: candidateAvatar,
            avatarLocked: safeLocked,
            cuisines: finalCuisines,
            experienceYears: finalExp,
            bio: finalBio,
            languages: finalLanguages,
            headline: finalHeadline,
            certifications: finalCertifications,
            learning: finalLearning,
            skills: finalSkills,
            awards: finalAwards,
            availability: finalAvailability,
            websiteUrl: finalWebsiteUrl,
            introVideoUrl: finalIntroVideoUrl,
            introVideoDurationSec: finalIntroVideoDurationSec,
            introVideoTitle: finalIntroVideoTitle,
            updatedAt: serverTimestamp(),
          };
          if (needsSchemaRepair) {
            await withFirestoreTimeout(deleteDoc(publicRef)).catch(() => {});
            await withFirestoreTimeout(
              setDoc(publicRef, {
                uid,
                ...publicPayload,
                verified: false,
                createdAt: serverTimestamp(),
              })
            );
          } else {
            await withFirestoreTimeout(updateDoc(publicRef, publicPayload));
          }
        }
      } else {
        const safeLocked = Boolean(chef.avatarLocked) || isCustomUploadedUrl(candidateAvatar);
        await withFirestoreTimeout(
          setDoc(publicRef, {
            uid,
            isPublic: true,
            name: safeName,
            title: safeTitle,
            currentWorkplace: safeWorkplace,
            city: safeCity,
            country: safeCountry,
            avatar: candidateAvatar,
            avatarLocked: safeLocked,
            cuisines: safeCuisines,
            experienceYears: safeExp,
            verified: false,
            bio: safeBio,
            languages: safeLanguages,
            headline: safeHeadline,
            certifications: safeCertifications,
            learning: safeLearning,
            skills: safeSkills,
            awards: safeAwards,
            availability: safeAvailability,
            websiteUrl: safeWebsiteUrl,
            introVideoUrl: safeIntroVideoUrl,
            introVideoDurationSec: safeIntroVideoDurationSec,
            introVideoTitle: safeIntroVideoTitle,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }
    } catch (err) {
      if (isTransientFirestoreError(err)) {
        console.warn(`[Firestore Sync] Deferred chefsPublic/${uid} write while reconnecting.`);
        return {
          ok: false,
          synced: false,
          reason: 'transient',
          error: 'Cloud connection timed out. Will retry automatically.',
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Firestore Sync] Failed saving chefsPublic/${uid}:`, msg);
      return { ok: false, synced: false, reason: 'error', error: msg };
    }

    try {
      const existingPriv = await withFirestoreTimeout(getDoc(privateRef));
      const safePhone = typeof chef.phone === 'string' ? chef.phone.trim().slice(0, 30) : '';
      if (existingPriv.exists()) {
        const existingPrivData = existingPriv.data() as Record<string, unknown>;
        const existingPhone =
          typeof existingPrivData.phone === 'string' ? existingPrivData.phone.trim() : '';
        const finalPhone = !forceOverwrite && !safePhone && existingPhone ? existingPhone : safePhone;
        const privNeedsRepair =
          existingPrivData.uid !== uid || !(existingPrivData.createdAt instanceof Timestamp);
        if (!privNeedsRepair) {
          await withFirestoreTimeout(
            updateDoc(privateRef, {
              phone: finalPhone,
              rememberDays: 30,
              updatedAt: serverTimestamp(),
              lastLoginAt: serverTimestamp(),
            })
          );
        }
      } else if (user.email) {
        await withFirestoreTimeout(
          setDoc(privateRef, {
            uid,
            email: user.email.trim().toLowerCase().slice(0, 160),
            phone: safePhone,
            authProvider: 'google',
            emailVerified: true,
            rememberDays: 30,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            lastLoginAt: serverTimestamp(),
          })
        );
      }
    } catch (err) {
      if (isTransientFirestoreError(err)) {
        console.warn(`[Firestore Sync] Deferred chefsPrivate/${uid} write while reconnecting.`);
        return {
          ok: true,
          synced: true,
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[Firestore Sync] Private contact sync warning for ${uid}:`, msg);
    }
    return { ok: true, synced: true };
  };

  // Serialize writes to prevent concurrent create/update race on chefsPublic/{uid}
  const next = pendingChefProfileSave
    .catch(() => ({ ok: true, synced: false, reason: 'error' as const }))
    .then(run);
  pendingChefProfileSave = next.catch(() => ({ ok: true, synced: false, reason: 'error' as const }));
  return next;
}

const BOOTSTRAPPED_ADMIN_EMAILS = new Set(['supritamone@gmail.com']);

export function isBootstrappedAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return BOOTSTRAPPED_ADMIN_EMAILS.has(email.trim().toLowerCase());
}

export function isGoogleAdminSessionActive(): boolean {
  const user = auth.currentUser;
  return Boolean(user && user.emailVerified && isBootstrappedAdminEmail(user.email));
}

function mapFirestorePublicChef(
  uid: string,
  pub: Record<string, unknown> | undefined,
  priv?: Record<string, unknown> | undefined
): Chef {
  const createdAtRaw = pub?.createdAt ?? priv?.createdAt;
  const lastLoginRaw = priv?.lastLoginAt ?? pub?.updatedAt;
  const createdAtIso =
    createdAtRaw instanceof Timestamp ? createdAtRaw.toDate().toISOString() : undefined;
  const lastLoginIso =
    lastLoginRaw instanceof Timestamp ? lastLoginRaw.toDate().toISOString() : undefined;
  const email = typeof priv?.email === 'string' ? priv.email.trim().toLowerCase() : '';
  const phone = typeof priv?.phone === 'string' ? priv.phone.trim() : '';
  const fallbackName = email ? email.split('@')[0] : 'Chef';
  const avatarStr = upgradeImageUrlToHd(typeof pub?.avatar === 'string' ? pub.avatar.trim() : '');

  return {
    id: `chef-g-${uid.slice(0, 24)}`,
    firebaseUid: uid,
    name: String(pub?.name || fallbackName || 'Chef'),
    email,
    phone,
    currentWorkplace: String(pub?.currentWorkplace || 'Independent Kitchen'),
    title: String(pub?.title || 'Chef'),
    city: String(pub?.city || 'Global'),
    country: String(pub?.country || 'International'),
    avatar: avatarStr,
    avatarLocked:
      !avatarStr.startsWith('/api/chefs/avatar/') &&
      (Boolean(pub?.avatarLocked) || isCustomUploadedUrl(avatarStr)),
    cuisines: Array.isArray(pub?.cuisines) ? pub.cuisines.map(String) : ['International'],
    experienceYears:
      typeof pub?.experienceYears === 'number' &&
      Number.isFinite(pub.experienceYears) &&
      pub.experienceYears >= 0
        ? Math.min(60, Math.round(pub.experienceYears))
        : 0,
    verified: Boolean(pub?.verified),
    emailVerified: Boolean(priv?.emailVerified ?? true),
    profileCompleted: true,
    registeredAt: createdAtIso,
    lastLoginAt: lastLoginIso,
    bio: String(pub?.bio || ''),
    languages: Array.isArray(pub?.languages) ? pub.languages.map(String) : ['English'],
    headline: typeof pub?.headline === 'string' ? pub.headline : undefined,
    certifications: Array.isArray(pub?.certifications) ? pub.certifications.map(String) : undefined,
    learning: Array.isArray(pub?.learning) ? pub.learning.map(String) : undefined,
    skills: Array.isArray(pub?.skills) ? pub.skills.map(String) : undefined,
    awards: Array.isArray(pub?.awards) ? pub.awards.map(String) : undefined,
    availability: typeof pub?.availability === 'string' ? pub.availability : undefined,
    websiteUrl: typeof pub?.websiteUrl === 'string' ? pub.websiteUrl : undefined,
    introVideoUrl: typeof pub?.introVideoUrl === 'string' && pub.introVideoUrl ? pub.introVideoUrl : undefined,
    introVideoDurationSec:
      typeof pub?.introVideoDurationSec === 'number' && pub.introVideoDurationSec > 0
        ? pub.introVideoDurationSec
        : undefined,
    introVideoTitle: typeof pub?.introVideoTitle === 'string' ? pub.introVideoTitle : undefined,
    e2eePublicKey:
      typeof pub?.e2eePublicKey === 'string' && isValidPublicKeyJwkString(pub.e2eePublicKey)
        ? pub.e2eePublicKey
        : undefined,
    followersCount:
      typeof pub?.followersCount === 'number' &&
      Number.isFinite(pub.followersCount) &&
      pub.followersCount >= 0
        ? Math.round(pub.followersCount)
        : undefined,
  };
}

function toSafeFirestoreDocId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
}

export interface DeletedChefsTombstoneSnapshot {
  ids: Set<string>;
  firebaseUids: Set<string>;
  uidPrefixes: Set<string>;
  entries: Array<{ id: string; firebaseUid?: string }>;
}

export function isChefMatchedByDeletedTombstones(
  deleted: Pick<DeletedChefsTombstoneSnapshot, 'ids' | 'firebaseUids' | 'uidPrefixes'>,
  chef: { id?: string; firebaseUid?: string; email?: string }
): boolean {
  if (chef.email && isBootstrappedAdminEmail(chef.email)) return false;
  const id = (chef.id || '').trim();
  const uid = (chef.firebaseUid || '').trim();
  if (id && deleted.ids.has(id)) return true;
  if (id.startsWith('chef-g-') && id.length > 7) {
    const prefix = id.slice(7, 31);
    if (prefix && deleted.uidPrefixes.has(prefix)) return true;
  }
  if (uid) {
    if (deleted.firebaseUids.has(uid)) return true;
    const prefix = uid.slice(0, 24);
    if (prefix && (deleted.uidPrefixes.has(prefix) || deleted.ids.has(`chef-g-${prefix}`))) {
      return true;
    }
  }
  return false;
}

export async function fetchDeletedChefsFromFirestore(): Promise<DeletedChefsTombstoneSnapshot> {
  const empty: DeletedChefsTombstoneSnapshot = {
    ids: new Set<string>(),
    firebaseUids: new Set<string>(),
    uidPrefixes: new Set<string>(),
    entries: [],
  };
  if (!auth.currentUser) return empty;
  try {
    const q = query(collection(db, 'deletedChefs'), where('isDeleted', '==', true), limit(2000));
    const snap = await getDocs(q);
    const ids = new Set<string>();
    const firebaseUids = new Set<string>();
    const uidPrefixes = new Set<string>();
    const entries: Array<{ id: string; firebaseUid?: string }> = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      const id = typeof d.id === 'string' && d.id.trim() ? d.id.trim() : docSnap.id;
      const uid =
        typeof d.firebaseUid === 'string' && d.firebaseUid.trim()
          ? d.firebaseUid.trim()
          : undefined;
      if (id) {
        ids.add(id);
        if (id.startsWith('chef-g-') && id.length > 7) {
          uidPrefixes.add(id.slice(7, 31));
        }
      }
      if (uid) {
        firebaseUids.add(uid);
        uidPrefixes.add(uid.slice(0, 24));
        ids.add(`chef-g-${uid.slice(0, 24)}`);
      }
      if (id) entries.push({ id, firebaseUid: uid });
    });
    return { ids, firebaseUids, uidPrefixes, entries };
  } catch {
    return empty;
  }
}

export async function fetchFollowerBoostsFromFirestore(): Promise<Record<string, number>> {
  if (!auth.currentUser) return {};
  try {
    const q = query(
      collection(db, 'chefFollowerBoosts'),
      where('visibility', '==', 'public'),
      limit(1000)
    );
    const snap = await getDocs(q);
    const map: Record<string, number> = {};
    snap.forEach((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      const chefId = typeof d.chefId === 'string' && d.chefId.trim() ? d.chefId.trim() : docSnap.id;
      const firebaseUid =
        typeof d.firebaseUid === 'string' && d.firebaseUid.trim() ? d.firebaseUid.trim() : '';
      const count =
        typeof d.followersCount === 'number' && Number.isFinite(d.followersCount) && d.followersCount >= 0
          ? Math.round(d.followersCount)
          : 0;
      if (count > 0) {
        if (chefId) {
          map[chefId] = Math.max(map[chefId] ?? 0, count);
        }
        if (firebaseUid) {
          const detId = `chef-g-${firebaseUid.slice(0, 24)}`;
          map[detId] = Math.max(map[detId] ?? 0, count);
        }
      }
    });
    return map;
  } catch {
    return {};
  }
}

export async function fetchMyChefProfileFromFirestore(chefIdHint?: string): Promise<Chef | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    const detId = `chef-g-${user.uid.slice(0, 24)}`;
    const safeHintId = chefIdHint ? toSafeFirestoreDocId(chefIdHint) : '';
    const [pubSnap, privSnap, boostDetSnap, boostHintSnap] = await Promise.all([
      getDoc(doc(db, 'chefsPublic', user.uid)),
      getDoc(doc(db, 'chefsPrivate', user.uid)).catch(() => null),
      getDoc(doc(db, 'chefFollowerBoosts', detId)).catch(() => null),
      safeHintId && safeHintId !== detId
        ? getDoc(doc(db, 'chefFollowerBoosts', safeHintId)).catch(() => null)
        : Promise.resolve(null),
    ]);
    const pub = pubSnap.exists() ? (pubSnap.data() as Record<string, unknown>) : undefined;
    const priv =
      privSnap && privSnap.exists() ? (privSnap.data() as Record<string, unknown>) : undefined;
    if (!pub && !priv) return null;
    const mapped = mapFirestorePublicChef(user.uid, pub, priv);
    const detBoostCount =
      boostDetSnap && boostDetSnap.exists()
        ? Number((boostDetSnap.data() as Record<string, unknown>).followersCount)
        : 0;
    const hintBoostCount =
      boostHintSnap && boostHintSnap.exists()
        ? Number((boostHintSnap.data() as Record<string, unknown>).followersCount)
        : 0;
    const maxBoost = Math.max(
      Number.isFinite(detBoostCount) ? Math.round(detBoostCount) : 0,
      Number.isFinite(hintBoostCount) ? Math.round(hintBoostCount) : 0
    );
    if (maxBoost > (mapped.followersCount ?? 0)) {
      mapped.followersCount = maxBoost;
    }
    return mapped;
  } catch {
    return null;
  }
}

// Fetch all real chefs persisted in Cloud Firestore (zero fake accounts).
export async function fetchRealChefsFromFirestore(): Promise<Chef[]> {
  if (!auth.currentUser) return [];
  const path = 'chefsPublic';
  try {
    const q = query(collection(db, path), where('isPublic', '==', true), limit(500));
    const [snap, deleted, boostMap, myProfile] = await Promise.all([
      getDocs(q),
      fetchDeletedChefsFromFirestore(),
      fetchFollowerBoostsFromFirestore(),
      fetchMyChefProfileFromFirestore(),
    ]);
    const byId = new Map<string, Chef>();
    snap.forEach((docSnap) => {
      const mapped = mapFirestorePublicChef(docSnap.id, docSnap.data() as Record<string, unknown>);
      if (isChefMatchedByDeletedTombstones(deleted, mapped)) {
        return;
      }
      const sibBoost = mapped.firebaseUid ? boostMap[`chef-g-${mapped.firebaseUid.slice(0, 24)}`] ?? 0 : 0;
      const boost = Math.max(boostMap[mapped.id] ?? 0, sibBoost);
      if (boost > (mapped.followersCount ?? 0)) {
        mapped.followersCount = boost;
      }
      byId.set(mapped.id, mapped);
    });
    if (myProfile && !isChefMatchedByDeletedTombstones(deleted, myProfile)) {
      const existingSelf = byId.get(myProfile.id);
      const sibBoost = myProfile.firebaseUid
        ? boostMap[`chef-g-${myProfile.firebaseUid.slice(0, 24)}`] ?? 0
        : 0;
      const boost = Math.max(boostMap[myProfile.id] ?? 0, sibBoost);
      const mergedFollowers = Math.max(
        existingSelf?.followersCount ?? 0,
        myProfile.followersCount ?? 0,
        boost
      );
      byId.set(myProfile.id, {
        ...existingSelf,
        ...myProfile,
        followersCount: mergedFollowers > 0 ? mergedFollowers : undefined,
      });
    }
    return Array.from(byId.values());
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

// Admin-only full cloud recovery: lists chefsPrivate (allowed by firestore.rules for bootstrapped admins)
// and joins each with chefsPublic/{uid}, restoring ALL saved real chefs including legacy profiles missing isPublic.
export async function fetchAllChefsForAdminFromFirestore(): Promise<Chef[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isBootstrappedAdminEmail(user.email)) {
    return [];
  }

  const [deleted, boostMap] = await Promise.all([
    fetchDeletedChefsFromFirestore(),
    fetchFollowerBoostsFromFirestore(),
  ]);
  const byId = new Map<string, Chef>();
  try {
    const allPrivEntries: Array<{ uid: string; priv: Record<string, unknown> }> = [];
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    for (let batch = 0; batch < 10; batch++) {
      const qPriv: Query<DocumentData> = cursor
        ? query(collection(db, 'chefsPrivate'), orderBy(documentId()), startAfter(cursor), limit(200))
        : query(collection(db, 'chefsPrivate'), orderBy(documentId()), limit(200));
      const privSnap: QuerySnapshot<DocumentData> = await getDocs(qPriv);
      if (privSnap.empty) break;
      for (const d of privSnap.docs) {
        allPrivEntries.push({
          uid: d.id,
          priv: d.data() as Record<string, unknown>,
        });
      }
      if (privSnap.docs.length < 200) break;
      cursor = privSnap.docs[privSnap.docs.length - 1] ?? null;
    }

    const activePrivEntries = allPrivEntries.filter(({ uid, priv }) => {
      const email = typeof priv?.email === 'string' ? priv.email.trim().toLowerCase() : '';
      return !isChefMatchedByDeletedTombstones(deleted, {
        id: `chef-g-${uid.slice(0, 24)}`,
        firebaseUid: uid,
        email,
      });
    });

    const joined = await Promise.all(
      activePrivEntries.map(async ({ uid, priv }) => {
        try {
          const pubSnap = await getDoc(doc(db, 'chefsPublic', uid));
          const pub = pubSnap.exists() ? (pubSnap.data() as Record<string, unknown>) : undefined;
          return mapFirestorePublicChef(uid, pub, priv);
        } catch {
          return mapFirestorePublicChef(uid, undefined, priv);
        }
      })
    );

    for (const chef of joined) {
      if (isChefMatchedByDeletedTombstones(deleted, chef)) {
        continue;
      }
      const sibBoost = chef.firebaseUid ? boostMap[`chef-g-${chef.firebaseUid.slice(0, 24)}`] ?? 0 : 0;
      const boost = Math.max(boostMap[chef.id] ?? 0, sibBoost);
      if (boost > (chef.followersCount ?? 0)) {
        chef.followersCount = boost;
      }
      byId.set(chef.id, chef);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'chefsPrivate');
  }

  try {
    const publicChefs = await fetchRealChefsFromFirestore();
    for (const c of publicChefs) {
      if (isChefMatchedByDeletedTombstones(deleted, c)) {
        continue;
      }
      const sibBoost = c.firebaseUid ? boostMap[`chef-g-${c.firebaseUid.slice(0, 24)}`] ?? 0 : 0;
      const boost = Math.max(boostMap[c.id] ?? 0, sibBoost);
      if (boost > (c.followersCount ?? 0)) {
        c.followersCount = boost;
      }
      if (!byId.has(c.id)) {
        byId.set(c.id, c);
      } else {
        const existing = byId.get(c.id)!;
        const mergedFollowers = Math.max(existing.followersCount ?? 0, c.followersCount ?? 0, boost);
        if (mergedFollowers > (existing.followersCount ?? 0)) {
          byId.set(c.id, { ...existing, followersCount: mergedFollowers });
        }
      }
    }
  } catch {
    // keep private-joined results even if public query fails
  }

  return Array.from(byId.values());
}

export interface AdminFirestoreDeleteResult {
  deletedCount: number;
  cloudSynced: boolean;
  reason?: 'not-google-admin' | 'offline' | 'error';
}

export async function adminDeleteChefsFromFirestore(
  targets: Array<{ id: string; firebaseUid?: string; email?: string }>
): Promise<AdminFirestoreDeleteResult> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isBootstrappedAdminEmail(user.email)) {
    return { deletedCount: 0, cloudSynced: false, reason: 'not-google-admin' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { deletedCount: 0, cloudSynced: false, reason: 'offline' };
  }

  const uidSet = new Set<string>();
  const targetChefIds = new Set<string>();
  const tombstoneByChefId = new Map<string, string | undefined>();

  for (const item of targets) {
    if (item.email && isBootstrappedAdminEmail(item.email)) continue;
    const cleanChefId = toSafeFirestoreDocId(item.id || '');
    const rawUid = toSafeFirestoreDocId(item.firebaseUid || '');
    const resolvedUidsForItem: string[] = [];

    if (rawUid && rawUid.length >= 4) {
      uidSet.add(rawUid);
      resolvedUidsForItem.push(rawUid);
    } else if (item.email && item.email.includes('@')) {
      try {
        const lowerEmail = item.email.trim().toLowerCase();
        const privQ = query(
          collection(db, 'chefsPrivate'),
          where('email', '==', lowerEmail),
          limit(10)
        );
        const privSnap = await getDocs(privQ);
        privSnap.forEach((docSnap) => {
          const resolvedUid = toSafeFirestoreDocId(docSnap.id || '');
          if (resolvedUid) {
            uidSet.add(resolvedUid);
            resolvedUidsForItem.push(resolvedUid);
          }
        });
      } catch {
        // continue with best-effort cleanup
      }
    }

    const primaryUid = resolvedUidsForItem[0] || undefined;
    if (cleanChefId) {
      targetChefIds.add(cleanChefId);
      tombstoneByChefId.set(cleanChefId, primaryUid);
    }
    for (const rUid of resolvedUidsForItem) {
      const detId = toSafeFirestoreDocId(`chef-g-${rUid.slice(0, 24)}`);
      if (detId) {
        targetChefIds.add(detId);
        tombstoneByChefId.set(detId, rUid);
      }
      if (!cleanChefId && !detId) {
        const fallbackTombId = toSafeFirestoreDocId(`uid-${rUid}`);
        if (fallbackTombId) {
          targetChefIds.add(fallbackTombId);
          tombstoneByChefId.set(fallbackTombId, rUid);
        }
      }
    }
  }

  let tombstoneWrites = 0;
  let tombstoneFailures = 0;

  // 1. Write Firestore tombstones first so no concurrent client sync can restore them
  for (const [safeChefId, firebaseUid] of tombstoneByChefId.entries()) {
    try {
      const payload: Record<string, unknown> = {
        id: safeChefId,
        isDeleted: true,
        deletedAt: serverTimestamp(),
      };
      if (firebaseUid) {
        payload.firebaseUid = firebaseUid;
      }
      await setDoc(doc(db, 'deletedChefs', safeChefId), payload);
      tombstoneWrites += 1;
    } catch {
      tombstoneFailures += 1;
    }
  }

  let deleted = 0;

  // 2. Delete profile, presence, posts, stories, and broadcasts for resolved Firebase UIDs
  for (const uid of uidSet) {
    try {
      await Promise.allSettled([
        deleteDoc(doc(db, 'chefsPublic', uid)),
        deleteDoc(doc(db, 'chefsPrivate', uid)),
        deleteDoc(doc(db, 'chefPresence', uid)),
      ]);
      const [postsSnap, storiesSnap, broadcastsSnap] = await Promise.all([
        getDocs(query(collection(db, 'communityPosts'), where('authorUid', '==', uid), limit(100))).catch(
          () => null
        ),
        getDocs(query(collection(db, 'chefStories'), where('authorUid', '==', uid), limit(100))).catch(
          () => null
        ),
        getDocs(query(collection(db, 'feedBroadcasts'), where('authorUid', '==', uid), limit(100))).catch(
          () => null
        ),
      ]);
      const extraDeletes: Promise<void>[] = [];
      postsSnap?.forEach((d) => extraDeletes.push(deleteDoc(d.ref)));
      storiesSnap?.forEach((d) => extraDeletes.push(deleteDoc(d.ref)));
      broadcastsSnap?.forEach((d) => extraDeletes.push(deleteDoc(d.ref)));
      if (extraDeletes.length > 0) {
        await Promise.allSettled(extraDeletes);
      }
      deleted += 1;
    } catch {
      // ignore missing/offline docs; server DB already deleted
    }
  }

  // 3. Also delete any stories matching target chefId
  for (const chefId of targetChefIds) {
    try {
      const storiesByChefSnap = await getDocs(
        query(collection(db, 'chefStories'), where('chefId', '==', chefId), limit(100))
      );
      if (!storiesByChefSnap.empty) {
        await Promise.allSettled(storiesByChefSnap.docs.map((d) => deleteDoc(d.ref)));
      }
    } catch {
      // ignore
    }
  }

  const cloudSynced =
    tombstoneByChefId.size === 0 || (tombstoneWrites > 0 && tombstoneFailures === 0);
  return {
    deletedCount: Math.max(deleted, tombstoneWrites),
    cloudSynced,
    reason: cloudSynced ? undefined : 'error',
  };
}

export async function adminUpdateFollowersInFirestore(target: {
  id: string;
  firebaseUid?: string;
  email?: string;
  followersCount: number;
}): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isBootstrappedAdminEmail(user.email)) {
    return false;
  }
  const safeCount = Math.max(0, Math.min(50_000_000, Math.round(Number(target.followersCount) || 0)));
  const uidSet = new Set<string>();
  const rawUid = toSafeFirestoreDocId(target.firebaseUid || '');
  if (rawUid && rawUid.length >= 4) {
    uidSet.add(rawUid);
  }
  if (uidSet.size === 0 && target.email && target.email.includes('@')) {
    try {
      const lowerEmail = target.email.trim().toLowerCase();
      const privSnap = await getDocs(
        query(collection(db, 'chefsPrivate'), where('email', '==', lowerEmail), limit(5))
      );
      privSnap.forEach((docSnap) => {
        const resolved = toSafeFirestoreDocId(docSnap.id || '');
        if (resolved) uidSet.add(resolved);
      });
    } catch {
      // ignore lookup failures
    }
  }
  if (uidSet.size === 0 && target.id.startsWith('chef-g-') && target.id.length > 14) {
    const prefix = toSafeFirestoreDocId(target.id.slice(7, 31));
    if (prefix.length >= 8) {
      try {
        const pubSnap = await getDocs(
          query(collection(db, 'chefsPublic'), where('isPublic', '==', true), limit(500))
        );
        pubSnap.forEach((docSnap) => {
          const resolved = toSafeFirestoreDocId(docSnap.id || '');
          if (resolved && resolved.startsWith(prefix)) {
            uidSet.add(resolved);
          }
        });
      } catch {
        // ignore if unavailable
      }
    }
  }

  let updated = false;
  const primaryUid = Array.from(uidSet)[0];
  const boostDocIds = new Set<string>();
  const safeChefId = toSafeFirestoreDocId(target.id || '');
  if (safeChefId) boostDocIds.add(safeChefId);
  for (const uid of uidSet) {
    const detId = toSafeFirestoreDocId(`chef-g-${uid.slice(0, 24)}`);
    if (detId) boostDocIds.add(detId);
  }

  for (const boostId of boostDocIds) {
    try {
      await setDoc(doc(db, 'chefFollowerBoosts', boostId), {
        chefId: boostId,
        ...(primaryUid ? { firebaseUid: primaryUid } : {}),
        followersCount: safeCount,
        visibility: 'public',
        updatedAt: serverTimestamp(),
      });
      updated = true;
    } catch {
      // continue trying sibling IDs and chefsPublic update
    }
  }

  for (const uid of uidSet) {
    try {
      const pubRef = doc(db, 'chefsPublic', uid);
      const snap = await getDoc(pubRef);
      if (snap.exists()) {
        await updateDoc(pubRef, {
          followersCount: safeCount,
          updatedAt: serverTimestamp(),
        });
        updated = true;
      }
    } catch {
      // non-fatal best-effort cloud follower sync
    }
  }
  return updated;
}

// Permanently save a real chef's published Feed post to Cloud Firestore including compressed/server photo & engagement counts.
export async function saveUserPostToFirestore(
  post: CommunityPost,
  rawImageFallback?: string
): Promise<FirestoreSyncOutcome> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return { ok: true, synced: false, reason: 'no-firebase-auth' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: true, synced: false, reason: 'offline' };
  }

  const safePostId = post.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || `post-${Date.now()}`;
  const path = `communityPosts/${safePostId}`;
  const docRef = doc(db, 'communityPosts', safePostId);
  const safeAvatar = safeAvatarForFirestore(post.authorAvatar, REAL_CHEF_PHOTOS.chefJulian);
  const primaryImage = safePostMediaForFirestore(post.image, '');
  const fallbackImage = safePostMediaForFirestore(rawImageFallback, '');
  const safeImage =
    fallbackImage.startsWith('data:image/') &&
    (!primaryImage || primaryImage.startsWith('/api/feed/media/'))
      ? fallbackImage
      : primaryImage || fallbackImage;
  const safeVideo = safeVideoUrlForFirestore(post.video);
  const safeExternalUrl = safeBlueprintUrl(post.externalUrl, '');
  const safeAuthorChefId =
    toSafeFirestoreDocId(post.authorId || '') || `chef-g-${user.uid.slice(0, 24)}`;

  try {
    const existingSnap = await withFirestoreTimeout(getDoc(docRef));
    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as Record<string, unknown>;
      const ownerUid = typeof existingData.authorUid === 'string' ? existingData.authorUid : '';
      if (ownerUid === user.uid || isBootstrappedAdminEmail(user.email)) {
        const updatePayload: Record<string, unknown> = {
          title: safeMinString(post.title, 1, 180, 'Chef Post'),
          body: safeMinString(post.body, 1, 3000, 'Shared on Chefsbook'),
          category: post.category,
          authorAvatar: safeAvatar,
          externalUrl: safeExternalUrl,
          updatedAt: serverTimestamp(),
        };
        if (safeImage) {
          updatePayload.image = safeImage;
        }
        if (safeVideo) {
          updatePayload.video = safeVideo;
        }
        if (isBootstrappedAdminEmail(user.email)) {
          if (typeof post.likes === 'number' && post.likes >= 0) updatePayload.likes = Math.round(post.likes);
          if (typeof post.views === 'number' && post.views >= 0) updatePayload.views = Math.round(post.views);
          if (typeof post.boostScore === 'number' && post.boostScore >= 0) updatePayload.boostScore = Math.round(post.boostScore);
          if (typeof post.isBoosted === 'boolean') updatePayload.isBoosted = post.isBoosted;
        }
        await withFirestoreTimeout(updateDoc(docRef, updatePayload));
      }
      return { ok: true, synced: true };
    }

    await withFirestoreTimeout(
      setDoc(docRef, {
        id: safePostId,
        authorUid: user.uid,
        authorChefId: safeAuthorChefId,
        visibility: 'public',
        authorName: safeMinString(post.authorName, 2, 80, 'Chef Member'),
        authorRole: (post.authorRole || 'Chef').trim().slice(0, 100),
        authorWorkplace: (post.authorWorkplace || '').trim().slice(0, 120),
        authorExperienceYears: Number.isFinite(Number(post.authorExperienceYears))
          ? Math.min(60, Math.max(0, Math.round(Number(post.authorExperienceYears))))
          : 0,
        authorAvatar: safeAvatar,
        city: (post.city || 'Global').trim().slice(0, 100),
        category: post.category,
        title: safeMinString(post.title, 1, 180, 'Chef Post'),
        body: safeMinString(post.body, 1, 3000, 'Shared on Chefsbook'),
        image: safeImage,
        ...(safeVideo ? { video: safeVideo } : {}),
        externalUrl: safeExternalUrl,
        likes: Math.max(0, Math.round(Number(post.likes) || 1)),
        views: Math.max(1, Math.round(Number(post.views) || 12)),
        boostScore: Math.max(0, Math.round(Number(post.boostScore) || 0)),
        isBoosted: Boolean(post.isBoosted),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    return { ok: true, synced: true };
  } catch (err) {
    if (isTransientFirestoreError(err)) {
      console.warn(`[Firestore Sync] Deferred ${path} write while reconnecting.`);
      return {
        ok: false,
        synced: false,
        reason: 'transient',
        error: 'Cloud connection timed out while saving post.',
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Firestore Sync] Failed saving ${path}:`, msg);
    return { ok: false, synced: false, reason: 'error', error: msg };
  }
}

export async function updateUserPostInFirestore(post: CommunityPost): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safePostId = post.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  if (!safePostId) return;
  const path = `communityPosts/${safePostId}`;
  const docRef = doc(db, 'communityPosts', safePostId);

  try {
    const existingSnap = await getDoc(docRef);
    if (!existingSnap.exists()) return;
    const existingData = existingSnap.data() as Record<string, unknown>;
    const ownerUid = typeof existingData.authorUid === 'string' ? existingData.authorUid : '';
    if (ownerUid !== user.uid && !isBootstrappedAdminEmail(user.email)) return;

    const safeAvatar = safeAvatarForFirestore(post.authorAvatar, REAL_CHEF_PHOTOS.chefJulian);
    const safeImage = safePostMediaForFirestore(post.image, '');
    const safeVideo = safeVideoUrlForFirestore(post.video);
    const safeExternalUrl = safeBlueprintUrl(post.externalUrl, '');

    await updateDoc(docRef, {
      title: safeMinString(post.title, 1, 180, 'Chef Post'),
      body: safeMinString(post.body, 1, 3000, 'Shared on Chefsbook'),
      category: post.category,
      image: safeImage,
      video: safeVideo,
      authorAvatar: safeAvatar,
      externalUrl: safeExternalUrl,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteUserPostFromFirestore(postId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safePostId = postId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  if (!safePostId) return;
  const path = `communityPosts/${safePostId}`;
  const docRef = doc(db, 'communityPosts', safePostId);

  try {
    const existingSnap = await getDoc(docRef);
    if (!existingSnap.exists()) return;
    const existingData = existingSnap.data() as Record<string, unknown>;
    const ownerUid = typeof existingData.authorUid === 'string' ? existingData.authorUid : '';
    if (ownerUid !== user.uid && !isBootstrappedAdminEmail(user.email)) return;
    await deleteDoc(docRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function syncRecoveredPostMediaToFirestore(post: CommunityPost): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const safeImage = safePostMediaForFirestore(post.image, '');
  if (!safeImage) return;

  const safePostId = post.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  if (!safePostId) return;

  try {
    const docRef = doc(db, 'communityPosts', safePostId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return;
    const data = snap.data() as Record<string, unknown>;
    const existingImg = typeof data.image === 'string' ? data.image : '';
    const ownerUid = typeof data.authorUid === 'string' ? data.authorUid : '';
    if (!existingImg && (ownerUid === user.uid || isBootstrappedAdminEmail(user.email))) {
      await updateDoc(docRef, {
        image: safeImage,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // non-fatal repair attempt
  }
}

function formatFirestoreRelativeTime(ts: unknown): string {
  if (!(ts instanceof Timestamp)) return 'Recently';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts.toMillis()) / 60000));
  if (diffMin < 2) return 'Just now';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return diffHr === 1 ? '1 hour ago' : `${diffHr} hours ago`;
  const diffDays = Math.floor(diffHr / 24);
  return diffDays === 1 ? '1 day ago' : `${diffDays} days ago`;
}

// Fetch permanent chef-published feed posts from Firestore (newest first — ALWAYS shown at top of Feed).
export async function fetchUserPostsFromFirestore(): Promise<CommunityPost[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const path = 'communityPosts';
  try {
    const publicQ = query(
      collection(db, path),
      where('visibility', '==', 'public'),
      limit(200)
    );
    const ownQ = query(
      collection(db, path),
      where('authorUid', '==', user.uid),
      limit(100)
    );
    const [publicSnap, ownSnap, deleted] = await Promise.all([
      getDocs(publicQ),
      getDocs(ownQ).catch(() => null),
      fetchDeletedChefsFromFirestore(),
    ]);
    const docById = new Map<string, QueryDocumentSnapshot<DocumentData>>();
    publicSnap.forEach((docSnap) => docById.set(docSnap.id, docSnap));
    ownSnap?.forEach((docSnap) => docById.set(docSnap.id, docSnap));

    const rows: { createdMs: number; post: CommunityPost }[] = [];
    docById.forEach((docSnap) => {
      const d = docSnap.data();
      const authorUid = String(d.authorUid || '');
      const authorId =
        typeof d.authorChefId === 'string' && d.authorChefId.trim()
          ? d.authorChefId.trim()
          : `chef-g-${authorUid.slice(0, 24)}`;
      if (isChefMatchedByDeletedTombstones(deleted, { id: authorId, firebaseUid: authorUid })) {
        return;
      }
      const createdMs = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
      rows.push({
        createdMs,
        post: {
          id: String(d.id || docSnap.id),
          authorId,
          authorName: String(d.authorName || 'Chef'),
          authorRole: String(d.authorRole || 'Chef'),
          authorWorkplace: String(d.authorWorkplace || ''),
          authorExperienceYears:
            typeof d.authorExperienceYears === 'number' &&
            Number.isFinite(d.authorExperienceYears) &&
            d.authorExperienceYears >= 0
              ? Math.min(60, Math.round(d.authorExperienceYears))
              : 0,
          authorAvatar: String(d.authorAvatar || REAL_CHEF_PHOTOS.chefJulian),
          city: String(d.city || 'Global'),
          category: (d.category as PostCategory) || 'General',
          title: String(d.title || ''),
          body: String(d.body || ''),
          image: d.image ? String(d.image) : undefined,
          video: typeof d.video === 'string' && d.video.trim() ? d.video.trim() : undefined,
          externalUrl: d.externalUrl ? String(d.externalUrl) : undefined,
          isUserPost: true,
          timestamp: formatFirestoreRelativeTime(d.createdAt),
          createdAtMs: createdMs,
          likes: typeof d.likes === 'number' ? d.likes : 1,
          views: typeof d.views === 'number' ? d.views : 18,
          boostScore: typeof d.boostScore === 'number' ? d.boostScore : 0,
          isBoosted: Boolean(d.isBoosted),
          likedByMe: false,
          upvotes: 1,
          userVote: 0,
          savedByMe: false,
          comments: [],
        },
      });
    });
    rows.sort((a, b) => b.createdMs - a.createdMs);
    return rows.map((r) => r.post);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

// Persist Instagram-style chef follow relationships in Firestore for cross-session recovery.
export async function saveChefFollowToFirestore(
  targetChefId: string,
  following: boolean
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const cleanTarget = targetChefId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (!cleanTarget) return;
  const edgeId = `${user.uid.slice(0, 56)}_${cleanTarget}`.slice(0, 128);
  const edgeRef = doc(db, 'chefFollows', edgeId);

  try {
    if (following) {
      await setDoc(edgeRef, {
        id: edgeId,
        followerUid: user.uid,
        targetChefId: cleanTarget,
        createdAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(edgeRef);
    }
  } catch {
    // keep optimistic local/server follow state if rule rejects
  }
}

export async function fetchFollowedChefIdsFromFirestore(): Promise<string[]> {
  const user = auth.currentUser;
  if (!user) return [];
  try {
    const q = query(
      collection(db, 'chefFollows'),
      where('followerUid', '==', user.uid),
      limit(200)
    );
    const snap = await getDocs(q);
    const ids: string[] = [];
    snap.forEach((d) => {
      const target = d.data()?.targetChefId;
      if (typeof target === 'string' && target) ids.push(target);
    });
    return ids;
  } catch {
    return [];
  }
}

export async function ensureChefE2EEIdentityInFirestore(
  chefIdHint?: string
): Promise<ChefE2EEKeyPair | null> {
  if (!isWebCryptoAvailable()) return null;

  const user = auth.currentUser;
  const scope = user?.uid || chefIdHint || '';
  if (!scope) return null;

  let keyPair: ChefE2EEKeyPair | null = null;

  // 1. Prefer strictly owner-only Firestore vault so iPhone & Desktop share the same P2P identity
  if (user && user.emailVerified) {
    try {
      const vaultSnap = await getDoc(doc(db, 'chefEncryptionKeys', user.uid));
      if (vaultSnap.exists()) {
        const d = vaultSnap.data() as Record<string, unknown>;
        if (
          isValidPublicKeyJwkString(d.publicKeyJwk) &&
          isValidPrivateKeyJwkString(d.privateKeyJwk)
        ) {
          keyPair = {
            publicKeyJwk: d.publicKeyJwk,
            privateKeyJwk: d.privateKeyJwk,
            createdAtMs: Date.now(),
          };
          saveLocalKeyPair(user.uid, keyPair);
          if (chefIdHint) saveLocalKeyPair(chefIdHint, keyPair);
        }
      }
    } catch {
      // fall back to local keypair if offline
    }
  }

  // 2. Check local device storage
  if (!keyPair) {
    keyPair = getLocalKeyPair(scope) || (chefIdHint ? getLocalKeyPair(chefIdHint) : null);
  }

  // 3. Generate a brand-new ECDH P-256 keypair if first time ever
  if (!keyPair) {
    keyPair = await generateE2EEKeyPair();
    saveLocalKeyPair(scope, keyPair);
    if (chefIdHint) saveLocalKeyPair(chefIdHint, keyPair);
  }

  // 4. Sync strictly to owner-only vault + publish public key on chefsPublic/{uid}
  if (user && user.emailVerified) {
    try {
      const vaultRef = doc(db, 'chefEncryptionKeys', user.uid);
      const vaultSnap = await getDoc(vaultRef);
      if (!vaultSnap.exists()) {
        await setDoc(vaultRef, {
          uid: user.uid,
          publicKeyJwk: keyPair.publicKeyJwk,
          privateKeyJwk: keyPair.privateKeyJwk,
          version: E2EE_VERSION,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // non-fatal if offline; local keypair still encrypts/decrypts
    }

    try {
      const pubRef = doc(db, 'chefsPublic', user.uid);
      const pubSnap = await getDoc(pubRef);
      if (pubSnap.exists()) {
        const existingPubKey = pubSnap.data()?.e2eePublicKey;
        if (existingPubKey !== keyPair.publicKeyJwk) {
          await updateDoc(pubRef, {
            e2eePublicKey: keyPair.publicKeyJwk,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch {
      // non-fatal if chefsPublic doc not created yet
    }
  }

  return keyPair;
}

export async function fetchPeerE2EEPublicKeyFromFirestore(peerChef: Chef): Promise<string | null> {
  if (isValidPublicKeyJwkString(peerChef.e2eePublicKey)) {
    return peerChef.e2eePublicKey;
  }
  const user = auth.currentUser;
  if (!user) return null;

  if (peerChef.firebaseUid) {
    try {
      const snap = await getDoc(doc(db, 'chefsPublic', peerChef.firebaseUid));
      if (snap.exists()) {
        const key = snap.data()?.e2eePublicKey;
        if (isValidPublicKeyJwkString(key)) return key;
      }
    } catch {
      // ignore lookup miss
    }
  }

  // Match deterministic chef-g-<uidPrefix> against public profiles if firebaseUid wasn't cached yet
  if (peerChef.id.startsWith('chef-g-')) {
    const prefix = peerChef.id.slice('chef-g-'.length);
    if (prefix.length >= 12) {
      try {
        const snap = await getDocs(
          query(collection(db, 'chefsPublic'), where('isPublic', '==', true), limit(200))
        );
        for (const d of snap.docs) {
          if (d.id.startsWith(prefix)) {
            const key = d.data()?.e2eePublicKey;
            if (isValidPublicKeyJwkString(key)) return key;
          }
        }
      } catch {
        // ignore lookup miss
      }
    }
  }

  return null;
}

export async function saveDirectMessageToFirestore(params: {
  id: string;
  sender: Chef;
  recipient: Chef;
  text: string;
  image?: string;
  envelope?: EncryptedEnvelope;
  time: string;
  createdAtMs: number;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safeMsgId = params.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || `dm-${Date.now()}`;
  const senderChefId =
    params.sender.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) ||
    `chef-g-${user.uid.slice(0, 24)}`;
  const recipientChefId =
    params.recipient.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || 'chef-unknown';
  const recipientUid =
    typeof params.recipient.firebaseUid === 'string'
      ? params.recipient.firebaseUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128)
      : '';

  const isEncrypted = Boolean(
    params.envelope &&
      params.envelope.ciphertext &&
      params.envelope.ciphertext.length <= 620000 &&
      params.envelope.iv
  );

  const payload: Record<string, unknown> = {
    id: safeMsgId,
    senderUid: user.uid,
    senderChefId,
    senderName: safeMinString(params.sender.name, 1, 80, 'Chef'),
    senderRole: (params.sender.title || 'Chef').trim().slice(0, 100),
    senderWorkplace: (params.sender.currentWorkplace || 'Chefsbook Kitchen').trim().slice(0, 120),
    senderAvatar: safeAvatarForFirestore(params.sender.avatar, ''),
    recipientUid,
    recipientChefId,
    recipientName: safeMinString(params.recipient.name, 1, 80, 'Chef'),
    recipientRole: (params.recipient.title || 'Chef').trim().slice(0, 100),
    recipientWorkplace: (params.recipient.currentWorkplace || 'Chefsbook Kitchen')
      .trim()
      .slice(0, 120),
    recipientAvatar: safeAvatarForFirestore(params.recipient.avatar, ''),
    // Zero plaintext in Firestore when end-to-end encrypted!
    text: isEncrypted ? '' : params.text.trim().slice(0, 1500),
    image: isEncrypted ? '' : safePostMediaForFirestore(params.image, ''),
    time: params.time.slice(0, 40),
    createdAtMs: Math.max(1, Math.round(params.createdAtMs)),
    deliveredAtMs: 0,
    seenAtMs: 0,
    readByRecipient: false,
    createdAt: serverTimestamp(),
  };

  if (isEncrypted && params.envelope) {
    payload.ciphertext = params.envelope.ciphertext;
    payload.iv = params.envelope.iv;
    payload.e2eeVersion = params.envelope.e2eeVersion.slice(0, 48);
    payload.senderPublicKey = params.envelope.senderPublicKey.slice(0, 600);
    payload.recipientPublicKey = params.envelope.recipientPublicKey.slice(0, 600);
  }

  const path = `directMessages/${safeMsgId}`;
  try {
    await setDoc(doc(db, 'directMessages', safeMsgId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function markFirestoreMessagesDelivered(messageIds: string[]): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || messageIds.length === 0) return;
  const nowMs = Date.now();
  await Promise.all(
    messageIds.slice(0, 25).map(async (id) => {
      const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
      if (!safeId) return;
      try {
        await updateDoc(doc(db, 'directMessages', safeId), {
          deliveredAtMs: nowMs,
        });
      } catch {
        // non-fatal if already delivered or permission mismatch
      }
    })
  );
}

export async function markFirestoreMessagesRead(messageIds: string[]): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || messageIds.length === 0) return;
  const nowMs = Date.now();
  await Promise.all(
    messageIds.slice(0, 25).map(async (id) => {
      const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
      if (!safeId) return;
      try {
        await updateDoc(doc(db, 'directMessages', safeId), {
          deliveredAtMs: nowMs,
          readByRecipient: true,
          seenAtMs: nowMs,
        });
      } catch {
        // non-fatal if already read or permission mismatch
      }
    })
  );
}

export interface FirestoreRawDirectMsg {
  id: string;
  senderUid: string;
  senderChefId: string;
  senderName: string;
  senderRole: string;
  senderWorkplace: string;
  senderAvatar: string;
  recipientUid: string;
  recipientChefId: string;
  recipientName: string;
  recipientRole: string;
  recipientWorkplace: string;
  recipientAvatar: string;
  text: string;
  image?: string;
  ciphertext?: string;
  iv?: string;
  e2eeVersion?: string;
  senderPublicKey?: string;
  recipientPublicKey?: string;
  time: string;
  createdAtMs: number;
  deliveredAtMs?: number;
  seenAtMs?: number;
  readByRecipient: boolean;
}

export function subscribeDirectMessagesFromFirestore(params: {
  currentChefId: string;
  myPrivateKeyJwk?: string;
  getPrivateKeyJwk?: () => string | undefined;
  onThreadsUpdate: (threads: MessageThread[], incomingUnreadMsgs: FirestoreRawDirectMsg[]) => void;
}): () => void {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return () => {};
  }

  const uid = user.uid;
  const deterministicChefId = `chef-g-${uid.slice(0, 24)}`;
  const docsById = new Map<string, FirestoreRawDirectMsg>();
  const deliveredAckedIds = new Set<string>();
  const decryptedCache = new Map<string, { text: string; image?: string }>();
  const path = 'directMessages';
  let emitSeq = 0;

  const emit = async () => {
    const seq = ++emitSeq;
    const threadMap = new Map<string, MessageThread & { lastMs: number }>();
    const incomingUnreadMsgs: FirestoreRawDirectMsg[] = [];
    const toAckDelivered: string[] = [];
    const sorted = Array.from(docsById.values()).sort((a, b) => a.createdAtMs - b.createdAtMs);
    const activePrivateKey = params.getPrivateKeyJwk?.() || params.myPrivateKeyJwk;

    for (const m of sorted) {
      const isMine = m.senderUid === uid || m.senderChefId === params.currentChefId;
      const isForMe =
        m.recipientUid === uid ||
        m.recipientChefId === deterministicChefId ||
        m.recipientChefId === params.currentChefId;

      if (isForMe && !isMine && !m.deliveredAtMs && !deliveredAckedIds.has(m.id)) {
        deliveredAckedIds.add(m.id);
        toAckDelivered.push(m.id);
      }

      let resolvedText = m.text;
      let resolvedImage = m.image;
      const isEncrypted = Boolean(m.ciphertext && m.iv);

      if (isEncrypted) {
        const cached = decryptedCache.get(m.id);
        if (cached) {
          resolvedText = cached.text;
          resolvedImage = cached.image;
        } else if (activePrivateKey) {
          const peerKey = isMine ? m.recipientPublicKey : m.senderPublicKey;
          if (peerKey) {
            const plain = await decryptMessagePayload(activePrivateKey, peerKey, {
              ciphertext: m.ciphertext!,
              iv: m.iv!,
            });
            if (plain) {
              decryptedCache.set(m.id, plain);
              resolvedText = plain.text;
              resolvedImage = plain.image;
            }
          }
        }
      }

      if (seq !== emitSeq) return;

      const notifCutoffMs = Date.now() - 3 * 24 * 60 * 60 * 1000;
      if (isForMe && !isMine && !m.readByRecipient && m.createdAtMs > notifCutoffMs) {
        incomingUnreadMsgs.push({
          ...m,
          text: isEncrypted ? 'End-to-end encrypted message — tap to open' : resolvedText,
        });
      }

      const otherId = isMine ? m.recipientChefId : m.senderChefId;
      const otherName = isMine ? m.recipientName : m.senderName;
      const otherRole = isMine ? m.recipientRole : m.senderRole;
      const otherWorkplace = isMine ? m.recipientWorkplace : m.senderWorkplace;
      const otherAvatar = isMine ? m.recipientAvatar : m.senderAvatar;

      const status: DirectMessage['status'] = m.readByRecipient
        ? 'seen'
        : m.deliveredAtMs
        ? 'delivered'
        : 'sent';

      const dm: DirectMessage = {
        id: m.id,
        sender: isMine ? 'me' : 'them',
        text: resolvedText,
        image: resolvedImage || undefined,
        time: m.time,
        createdAtMs: m.createdAtMs,
        status,
        deliveredAtMs: m.deliveredAtMs,
        seenAtMs: m.seenAtMs,
        notificationSent: true,
        encrypted: isEncrypted,
        ciphertext: m.ciphertext,
        iv: m.iv,
        e2eeVersion: m.e2eeVersion,
        senderPublicKey: m.senderPublicKey,
        recipientPublicKey: m.recipientPublicKey,
      };

      const existing = threadMap.get(otherId);
      if (!existing) {
        threadMap.set(otherId, {
          id: `thread-${otherId}`,
          participantId: otherId,
          participantName: otherName || 'Chef',
          participantRole: otherRole || 'Chef',
          participantWorkplace: otherWorkplace || 'Chefsbook Kitchen',
          participantExperienceYears: 5,
          participantAvatar: otherAvatar || REAL_CHEF_PHOTOS.chefJulian,
          unread: isForMe && !isMine && !m.readByRecipient,
          messages: [dm],
          lastMs: m.createdAtMs,
        });
      } else {
        if (!existing.messages.some((item) => item.id === dm.id)) {
          existing.messages.push(dm);
        }
        if (isForMe && !isMine && !m.readByRecipient) existing.unread = true;
        if (m.createdAtMs > existing.lastMs) {
          existing.lastMs = m.createdAtMs;
          if (otherAvatar) existing.participantAvatar = otherAvatar;
          if (otherName) existing.participantName = otherName;
        }
      }
    }

    if (toAckDelivered.length > 0) {
      void markFirestoreMessagesDelivered(toAckDelivered).catch(() => {});
    }

    const result = Array.from(threadMap.values())
      .sort((a, b) => b.lastMs - a.lastMs)
      .map(({ lastMs: _lastMs, ...thread }) => thread);
    params.onThreadsUpdate(result, incomingUnreadMsgs);
  };

  const ingestSnap = (docs: Array<{ id: string; data: () => Record<string, unknown> }>) => {
    for (const d of docs) {
      const raw = d.data();
      docsById.set(d.id, {
        id: String(raw.id || d.id),
        senderUid: String(raw.senderUid || ''),
        senderChefId: String(raw.senderChefId || ''),
        senderName: String(raw.senderName || 'Chef'),
        senderRole: String(raw.senderRole || 'Chef'),
        senderWorkplace: String(raw.senderWorkplace || 'Chefsbook Kitchen'),
        senderAvatar: String(raw.senderAvatar || ''),
        recipientUid: String(raw.recipientUid || ''),
        recipientChefId: String(raw.recipientChefId || ''),
        recipientName: String(raw.recipientName || 'Chef'),
        recipientRole: String(raw.recipientRole || 'Chef'),
        recipientWorkplace: String(raw.recipientWorkplace || 'Chefsbook Kitchen'),
        recipientAvatar: String(raw.recipientAvatar || ''),
        text: String(raw.text || ''),
        image: typeof raw.image === 'string' && raw.image ? raw.image : undefined,
        ciphertext: typeof raw.ciphertext === 'string' && raw.ciphertext ? raw.ciphertext : undefined,
        iv: typeof raw.iv === 'string' && raw.iv ? raw.iv : undefined,
        e2eeVersion: typeof raw.e2eeVersion === 'string' ? raw.e2eeVersion : undefined,
        senderPublicKey: typeof raw.senderPublicKey === 'string' ? raw.senderPublicKey : undefined,
        recipientPublicKey:
          typeof raw.recipientPublicKey === 'string' ? raw.recipientPublicKey : undefined,
        time: String(raw.time || 'Just now'),
        createdAtMs: typeof raw.createdAtMs === 'number' ? raw.createdAtMs : Date.now(),
        deliveredAtMs:
          typeof raw.deliveredAtMs === 'number' && raw.deliveredAtMs > 0
            ? raw.deliveredAtMs
            : undefined,
        seenAtMs:
          typeof raw.seenAtMs === 'number' && raw.seenAtMs > 0 ? raw.seenAtMs : undefined,
        readByRecipient: Boolean(raw.readByRecipient),
      });
    }
    void emit();
  };

  const qByRecipientUid = query(
    collection(db, path),
    where('recipientUid', '==', uid),
    limit(100)
  );
  const qByRecipientChefId = query(
    collection(db, path),
    where('recipientChefId', '==', deterministicChefId),
    limit(100)
  );
  const qBySenderUid = query(
    collection(db, path),
    where('senderUid', '==', uid),
    limit(100)
  );

  const onErr = (err: unknown) => {
    if (isFirestoreOfflineError(err)) return;
    try {
      handleFirestoreError(err, OperationType.LIST, path);
    } catch {
      // surfaced via console.error inside handleFirestoreError
    }
  };

  const unsub1 = onSnapshot(qByRecipientUid, (s) => ingestSnap(s.docs), onErr);
  const unsub2 = onSnapshot(qByRecipientChefId, (s) => ingestSnap(s.docs), onErr);
  const unsub3 = onSnapshot(qBySenderUid, (s) => ingestSnap(s.docs), onErr);

  return () => {
    unsub1();
    unsub2();
    unsub3();
  };
}

export async function publishFeedBroadcastToFirestore(post: CommunityPost): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safePostId = post.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || `post-${Date.now()}`;
  const safeBroadcastId = `fb-${safePostId}`.slice(0, 120);
  const path = `feedBroadcasts/${safeBroadcastId}`;
  try {
    await setDoc(doc(db, 'feedBroadcasts', safeBroadcastId), {
      id: safeBroadcastId,
      visibility: 'public',
      postId: safePostId,
      authorUid: user.uid,
      authorChefId: (post.authorId || `chef-g-${user.uid.slice(0, 24)}`).slice(0, 128),
      authorName: safeMinString(post.authorName, 1, 80, 'Chef'),
      authorAvatar: safeAvatarForFirestore(post.authorAvatar, ''),
      category: post.category,
      title: safeMinString(post.title, 1, 180, 'New Chef Post'),
      createdAtMs: Date.now(),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

const NOTIFICATION_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export function subscribeFeedBroadcastsFromFirestore(params: {
  onNewBroadcasts: (items: ChefNotification[]) => void;
}): () => void {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return () => {};
  }

  const uid = user.uid;
  const path = 'feedBroadcasts';
  const q = query(collection(db, path), where('visibility', '==', 'public'), limit(30));

  const unsub = onSnapshot(
    q,
    (snap) => {
      const nowMs = Date.now();
      const cutoffMs = nowMs - NOTIFICATION_MAX_AGE_MS;
      const items: ChefNotification[] = [];
      snap.forEach((docSnap) => {
        const d = docSnap.data();
        const authorUid = String(d.authorUid || '');
        if (!authorUid || authorUid === uid) return;
        const tsFallback =
          d.createdAt && typeof (d.createdAt as { toMillis?: () => number }).toMillis === 'function'
            ? (d.createdAt as { toMillis: () => number }).toMillis()
            : 0;
        const createdAtMs =
          typeof d.createdAtMs === 'number' && Number.isFinite(d.createdAtMs)
            ? d.createdAtMs
            : tsFallback;
        if (!createdAtMs || createdAtMs <= cutoffMs) return;
        const authorName = String(d.authorName || 'Chef');
        const category = String(d.category || 'post').toLowerCase();
        items.push({
          id: `fs-feed-${docSnap.id}`,
          recipientId: `chef-g-${uid.slice(0, 24)}`,
          type: 'post',
          actorId: String(d.authorChefId || `chef-g-${authorUid.slice(0, 24)}`),
          actorName: authorName,
          actorAvatar: String(d.authorAvatar || ''),
          title: `${authorName} shared a new ${category}`,
          body: String(d.title || 'Check out the latest post on Chefsbook'),
          createdAt: new Date(createdAtMs).toISOString(),
          createdAtMs,
          read: false,
          targetSection: 'feed',
          targetId: String(d.postId || docSnap.id),
        });
      });
      items.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      params.onNewBroadcasts(items);
    },
    (err) => {
      if (isFirestoreOfflineError(err)) return;
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch {
        // logged via handleFirestoreError
      }
    }
  );

  return unsub;
}

const STORY_TTL_MS = 24 * 60 * 60 * 1000;

function formatRelativeStoryTimeClient(createdAtMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return '23h ago';
}

export async function saveStoryToFirestore(story: ChefStory): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safeStoryId =
    story.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || `st-${Date.now()}`;
  const safeChefId =
    (story.chefId || `chef-g-${user.uid.slice(0, 24)}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) ||
    `chef-g-${user.uid.slice(0, 24)}`;
  const nowMs = Date.now();
  const createdAtMs =
    typeof story.createdAtMs === 'number' && Number.isFinite(story.createdAtMs) && story.createdAtMs > 0
      ? Math.round(story.createdAtMs)
      : nowMs;
  const expiresAtMs =
    typeof story.expiresAtMs === 'number' &&
    story.expiresAtMs > createdAtMs &&
    story.expiresAtMs <= createdAtMs + STORY_TTL_MS + 30_000
      ? Math.round(story.expiresAtMs)
      : createdAtMs + STORY_TTL_MS;

  const safeAvatar = safeAvatarForFirestore(story.chefAvatar, REAL_CHEF_PHOTOS.chefJulian);
  const safeMediaImage =
    safePostMediaForFirestore(story.mediaImage, '') ||
    safeAvatar ||
    REAL_CHEF_PHOTOS.chefJulian;
  const safeVideo = safeBlueprintUrl(story.mediaVideo, '');

  const payload: Record<string, unknown> = {
    id: safeStoryId,
    authorUid: user.uid,
    chefId: safeChefId,
    chefName: safeMinString(story.chefName, 1, 80, 'Chef'),
    chefAvatar: safeAvatar,
    chefWorkplace: (story.chefWorkplace || 'Chefsbook Kitchen').trim().slice(0, 120),
    visibility: 'public',
    title: safeMinString(story.title, 1, 180, 'Kitchen Moment'),
    mediaImage: safeMediaImage,
    createdAtMs,
    expiresAtMs,
    likes: 0,
    views: 1,
    boostScore: 0,
    isBoosted: false,
    likedByUids: [],
    comments: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (safeVideo) {
    payload.mediaVideo = safeVideo;
  }

  const path = `chefStories/${safeStoryId}`;
  try {
    await setDoc(doc(db, 'chefStories', safeStoryId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateStoryEngagementInFirestore(
  story: ChefStory,
  options?: { includeBoostFields?: boolean; likedByMeOverride?: boolean }
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const safeStoryId = story.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  if (!safeStoryId) return;

  const storyRef = doc(db, 'chefStories', safeStoryId);
  const path = `chefStories/${safeStoryId}`;

  try {
    const existingSnap = await getDoc(storyRef);
    if (!existingSnap.exists()) return;
    const existingData = existingSnap.data() as Record<string, unknown>;
    const existingLikedUids = Array.isArray(existingData.likedByUids)
      ? existingData.likedByUids.filter((u): u is string => typeof u === 'string' && u.length > 0 && u.length <= 128)
      : [];

    let nextLikedUids = existingLikedUids;
    if (typeof options?.likedByMeOverride === 'boolean') {
      if (options.likedByMeOverride) {
        nextLikedUids = Array.from(new Set([user.uid, ...existingLikedUids])).slice(0, 200);
      } else {
        nextLikedUids = existingLikedUids.filter((u) => u !== user.uid);
      }
    }

    const cleanComments = Array.isArray(story.comments)
      ? story.comments
          .filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0)
          .slice(-50)
          .map((c, idx) => ({
            id: (c.id || `sc-${Date.now()}-${idx}`).slice(0, 80),
            author: (c.author || 'Chef').trim().slice(0, 80) || 'Chef',
            text: c.text.trim().slice(0, 400),
            time: (c.time || 'Just now').trim().slice(0, 40) || 'Just now',
          }))
      : [];

    const patch: Record<string, unknown> = {
      likes: Math.max(0, Math.min(5_000_000, Math.round(story.likes ?? 0))),
      views: Math.max(1, Math.min(50_000_000, Math.round(story.views ?? 1))),
      likedByUids: nextLikedUids,
      comments: cleanComments,
      updatedAt: serverTimestamp(),
    };

    if (options?.includeBoostFields && isBootstrappedAdminEmail(user.email)) {
      patch.boostScore = Math.max(0, Math.min(100_000, Math.round(story.boostScore ?? 0)));
      patch.isBoosted = Boolean(story.isBoosted);
    }

    await updateDoc(storyRef, patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteStoryFromFirestore(storyId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const safeStoryId = storyId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  if (!safeStoryId) return;
  const path = `chefStories/${safeStoryId}`;
  try {
    await deleteDoc(doc(db, 'chefStories', safeStoryId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeActiveStoriesFromFirestore(
  onStories: (stories: ChefStory[]) => void
): () => void {
  const user = auth.currentUser;
  if (!user) {
    return () => {};
  }
  const path = 'chefStories';
  const q = query(collection(db, path), where('visibility', '==', 'public'), limit(80));
  return onSnapshot(
    q,
    (snap) => {
      const nowMs = Date.now();
      const active: ChefStory[] = [];
      snap.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const createdAtMs =
          typeof d.createdAtMs === 'number' && Number.isFinite(d.createdAtMs)
            ? d.createdAtMs
            : 0;
        const expiresAtMs =
          typeof d.expiresAtMs === 'number' && Number.isFinite(d.expiresAtMs)
            ? d.expiresAtMs
            : createdAtMs > 0
            ? createdAtMs + STORY_TTL_MS
            : 0;
        if (!expiresAtMs || expiresAtMs <= nowMs) return;
        const mediaImage = typeof d.mediaImage === 'string' ? d.mediaImage : '';
        const mediaVideo = typeof d.mediaVideo === 'string' && d.mediaVideo ? d.mediaVideo : undefined;
        if (!mediaImage && !mediaVideo) return;
        const likedByUids = Array.isArray(d.likedByUids)
          ? d.likedByUids.filter((u): u is string => typeof u === 'string')
          : [];
        const comments = Array.isArray(d.comments)
          ? d.comments
              .filter(
                (c): c is { id: string; author: string; text: string; time: string } =>
                  Boolean(c) &&
                  typeof c === 'object' &&
                  typeof (c as Record<string, unknown>).text === 'string'
              )
              .map((c, idx) => ({
                id: String(c.id || `sc-${idx}`),
                author: String(c.author || 'Chef'),
                text: String(c.text),
                time: String(c.time || 'Just now'),
              }))
          : [];
        const likes =
          typeof d.likes === 'number' && Number.isFinite(d.likes)
            ? Math.max(0, Math.round(d.likes))
            : likedByUids.length;
        const views =
          typeof d.views === 'number' && Number.isFinite(d.views)
            ? Math.max(1, Math.round(d.views))
            : 1;
        const boostScore =
          typeof d.boostScore === 'number' && Number.isFinite(d.boostScore)
            ? Math.max(0, Math.round(d.boostScore))
            : 0;
        const isBoosted = Boolean(d.isBoosted || boostScore > 0);

        active.push({
          id: String(d.id || docSnap.id),
          chefId: String(d.chefId || `chef-g-${String(d.authorUid || '').slice(0, 24)}`),
          authorUid: typeof d.authorUid === 'string' ? d.authorUid : undefined,
          chefName: String(d.chefName || 'Chef'),
          chefAvatar: String(d.chefAvatar || REAL_CHEF_PHOTOS.chefJulian),
          chefWorkplace: String(d.chefWorkplace || 'Chefsbook Kitchen'),
          title: String(d.title || 'Kitchen Story'),
          mediaImage,
          mediaVideo,
          timeAgo: formatRelativeStoryTimeClient(createdAtMs || nowMs, nowMs),
          createdAtMs: createdAtMs || nowMs,
          expiresAtMs,
          likes,
          likedByMe: likedByUids.includes(user.uid),
          views,
          boostScore,
          isBoosted,
          comments,
        });
      });
      active.sort((a, b) => {
        const boostFlagDiff = (b.isBoosted ? 1 : 0) - (a.isBoosted ? 1 : 0);
        if (boostFlagDiff !== 0) return boostFlagDiff;
        const boostScoreDiff = (b.boostScore || 0) - (a.boostScore || 0);
        if (boostScoreDiff !== 0) return boostScoreDiff;
        return (b.createdAtMs || 0) - (a.createdAtMs || 0);
      });
      onStories(active);
    },
    (err) => {
      if (isFirestoreOfflineError(err)) return;
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch {
        // logged via handleFirestoreError
      }
    }
  );
}

let lastPresenceWriteState: { uid: string; online: boolean; writtenAtMs: number } | null = null;
let confirmedPresenceDocUid: string | null = null;

export async function updateChefPresenceInFirestore(
  chefId: string,
  online: boolean
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  if (
    isPageExiting ||
    networkPaused ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return;
  }

  const nowMs = Date.now();
  // Throttle duplicate online heartbeats to at most once every 20s unless online status flipped
  if (
    lastPresenceWriteState &&
    lastPresenceWriteState.uid === user.uid &&
    lastPresenceWriteState.online === online &&
    online &&
    nowMs - lastPresenceWriteState.writtenAtMs < 20_000
  ) {
    return;
  }

  const safeChefId =
    chefId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || `chef-g-${user.uid.slice(0, 24)}`;
  const presenceRef = doc(db, 'chefPresence', user.uid);
  const path = `chefPresence/${user.uid}`;

  lastPresenceWriteState = { uid: user.uid, online, writtenAtMs: nowMs };

  const writePresenceCreate = async () => {
    await setDoc(presenceRef, {
      uid: user.uid,
      chefId: safeChefId,
      visibility: 'public',
      online,
      lastActiveAtMs: nowMs,
      updatedAt: serverTimestamp(),
    });
    confirmedPresenceDocUid = user.uid;
  };

  try {
    if (confirmedPresenceDocUid !== user.uid) {
      const existingSnap = await getDoc(presenceRef);
      if (!existingSnap.exists()) {
        await writePresenceCreate();
        return;
      }
      confirmedPresenceDocUid = user.uid;
    }

    await updateDoc(presenceRef, {
      online,
      lastActiveAtMs: nowMs,
      updatedAt: serverTimestamp(),
    });
  } catch (err: unknown) {
    if (isFirestoreOfflineError(err)) {
      lastPresenceWriteState = null;
      return;
    }
    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'not-found' || code === 'permission-denied') {
      confirmedPresenceDocUid = null;
      try {
        const snap = await getDoc(presenceRef);
        if (!snap.exists()) {
          await writePresenceCreate();
          return;
        }
      } catch (retryErr) {
        if (isFirestoreOfflineError(retryErr)) {
          lastPresenceWriteState = null;
          return;
        }
        try {
          handleFirestoreError(retryErr, OperationType.WRITE, path);
        } catch {
          // non-fatal heartbeat error
        }
        return;
      }
    }
    try {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } catch {
      // non-fatal heartbeat error
    }
  }
}

export const WEBSITE_PRESENCE_TTL_MS = 45_000;

export function subscribeChefPresenceFromFirestore(
  onPresence: (
    byChefId: Record<string, { chefId: string; online: boolean; lastActiveAtMs: number }>
  ) => void
): () => void {
  const user = auth.currentUser;
  if (!user) {
    return () => {};
  }
  const path = 'chefPresence';
  const q = query(collection(db, path), where('visibility', '==', 'public'), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const nowMs = Date.now();
      const map: Record<string, { chefId: string; online: boolean; lastActiveAtMs: number }> = {};
      snap.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const chefId = typeof d.chefId === 'string' && d.chefId ? d.chefId : `chef-g-${docSnap.id.slice(0, 24)}`;
        const online = Boolean(d.online);
        const lastActiveAtMs =
          typeof d.lastActiveAtMs === 'number' && Number.isFinite(d.lastActiveAtMs)
            ? d.lastActiveAtMs
            : 0;
        const isCurrentlyActive = online && lastActiveAtMs > 0 && nowMs - lastActiveAtMs <= WEBSITE_PRESENCE_TTL_MS;
        map[chefId] = {
          chefId,
          online: isCurrentlyActive,
          lastActiveAtMs,
        };
      });
      onPresence(map);
    },
    (err) => {
      if (isFirestoreOfflineError(err)) return;
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch {
        // logged via handleFirestoreError
      }
    }
  );
}


