import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { Chef } from './types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_AUTHORIZED_DOMAINS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function fetchFirebaseAuthorizedDomains(): Promise<{
  authorizedDomains: string[];
  currentHost: string;
  isCurrentHostAuthorized: boolean;
}> {
  const currentHost =
    typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(
        firebaseConfig.apiKey
      )}`,
      { cache: 'no-store', signal: AbortSignal.timeout(6000) }
    );
    if (!res.ok) {
      return { authorizedDomains: [], currentHost, isCurrentHostAuthorized: true };
    }
    const data = (await res.json()) as { authorizedDomains?: unknown };
    const list = Array.isArray(data.authorizedDomains)
      ? data.authorizedDomains.filter((d): d is string => typeof d === 'string')
      : [];
    const normalized = list.map((d) => d.toLowerCase());
    const isAuthorized =
      !currentHost ||
      normalized.some(
        (d) => d === currentHost || currentHost.endsWith(`.${d}`)
      );
    return {
      authorizedDomains: list,
      currentHost,
      isCurrentHostAuthorized: isAuthorized,
    };
  } catch {
    return { authorizedDomains: [], currentHost, isCurrentHostAuthorized: true };
  }
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const REMEMBER_UNTIL_STORAGE_KEY = 'chefsbook_remember_until_ms';
const DEFAULT_CHEF_AVATAR = '/src/assets/images/chef_portrait_tarek_1795764960922.jpg';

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

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    // Other errors (like permission-denied on test/connection) confirm server reachability
  }
}
void testConnection();

export function setRememberWindowPreference(rememberFor30Days: boolean): number | null {
  try {
    if (rememberFor30Days) {
      const expiresAt = Date.now() + THIRTY_DAYS_MS;
      window.localStorage.setItem(REMEMBER_UNTIL_STORAGE_KEY, String(expiresAt));
      return expiresAt;
    }
    window.localStorage.removeItem(REMEMBER_UNTIL_STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

export function isRememberWindowActive(): boolean {
  try {
    const raw = window.localStorage.getItem(REMEMBER_UNTIL_STORAGE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (!Number.isFinite(until) || Date.now() > until) {
      window.localStorage.removeItem(REMEMBER_UNTIL_STORAGE_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function safeDisplayName(user: User): string {
  const fromProfile = (user.displayName || '').replace(/\s+/g, ' ').trim();
  if (fromProfile.length >= 2) return fromProfile.slice(0, 80);
  const fromEmail = (user.email || '').split('@')[0]?.replace(/[._-]+/g, ' ').trim() || '';
  if (fromEmail.length >= 2) return fromEmail.slice(0, 80);
  return 'Verified Chef';
}

function safePhotoUrl(user: User): string {
  const url = (user.photoURL || '').trim();
  if (url.startsWith('https://') && url.length <= 500) {
    return url;
  }
  return DEFAULT_CHEF_AVATAR;
}

function buildChefFromFirestoreDocs(
  user: User,
  publicData: Record<string, unknown>,
  privateData: Record<string, unknown> | null
): Chef {
  const nowIso = new Date().toISOString();
  const cuisines =
    Array.isArray(publicData.cuisines) && publicData.cuisines.length > 0
      ? publicData.cuisines.filter((v): v is string => typeof v === 'string').slice(0, 12)
      : ['International'];
  const languages =
    Array.isArray(publicData.languages) && publicData.languages.length > 0
      ? publicData.languages.filter((v): v is string => typeof v === 'string').slice(0, 10)
      : ['English'];

  return {
    id: `chef-fb-${user.uid}`,
    name: typeof publicData.name === 'string' ? publicData.name : safeDisplayName(user),
    email: typeof privateData?.email === 'string' ? privateData.email : user.email || '',
    phone: typeof privateData?.phone === 'string' ? privateData.phone : '',
    currentWorkplace:
      typeof publicData.currentWorkplace === 'string'
        ? publicData.currentWorkplace
        : 'Independent Culinary Studio',
    title: typeof publicData.title === 'string' ? publicData.title : 'Executive Chef',
    city: typeof publicData.city === 'string' ? publicData.city : 'Global',
    country: typeof publicData.country === 'string' ? publicData.country : 'International',
    avatar: typeof publicData.avatar === 'string' ? publicData.avatar : safePhotoUrl(user),
    cuisines,
    experienceYears:
      typeof publicData.experienceYears === 'number' && publicData.experienceYears >= 1
        ? publicData.experienceYears
        : 5,
    verified: Boolean(publicData.verified),
    emailVerified: Boolean(user.emailVerified),
    emailVerifiedAt: nowIso,
    registeredAt: nowIso,
    lastLoginAt: nowIso,
    bio:
      typeof publicData.bio === 'string'
        ? publicData.bio
        : `Chef ${safeDisplayName(user)} verified on Chefsbook via Google Sign-In.`,
    languages,
  };
}

export async function syncChefProfileToFirestore(
  user: User,
  rememberFor30Days: boolean
): Promise<Chef> {
  if (!user.email || !user.emailVerified) {
    throw new Error('Your Google account must have a verified email address to join Chefsbook.');
  }

  const publicPath = `chefsPublic/${user.uid}`;
  const privatePath = `chefsPrivate/${user.uid}`;
  const publicRef = doc(db, 'chefsPublic', user.uid);
  const privateRef = doc(db, 'chefsPrivate', user.uid);

  const displayName = safeDisplayName(user);
  const avatarUrl = safePhotoUrl(user);
  const rememberDays = rememberFor30Days ? 30 : 1;

  let publicSnap;
  try {
    publicSnap = await getDoc(publicRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, publicPath);
  }

  let publicPayload: Record<string, unknown>;
  if (!publicSnap.exists()) {
    const newPublicDoc = {
      uid: user.uid,
      name: displayName,
      title: 'Executive Chef',
      currentWorkplace: 'Independent Culinary Studio',
      city: 'Global',
      country: 'International',
      avatar: avatarUrl,
      cuisines: ['International'],
      experienceYears: 5,
      verified: false,
      bio: `Chef ${displayName} verified on Chefsbook via Google Sign-In.`.slice(0, 500),
      languages: ['English'],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(publicRef, newPublicDoc);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, publicPath);
    }
    publicPayload = newPublicDoc;
  } else {
    publicPayload = publicSnap.data() as Record<string, unknown>;
    try {
      await updateDoc(publicRef, {
        avatar: avatarUrl,
        updatedAt: serverTimestamp(),
      });
      publicPayload = { ...publicPayload, avatar: avatarUrl };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, publicPath);
    }
  }

  const tokenResult = await user.getIdTokenResult();
  const tokenEmail =
    typeof tokenResult.claims.email === 'string' && tokenResult.claims.email
      ? tokenResult.claims.email
      : user.email;

  let privateSnap;
  try {
    privateSnap = await getDoc(privateRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, privatePath);
  }

  let privatePayload: Record<string, unknown>;
  if (!privateSnap.exists()) {
    const newPrivateDoc = {
      uid: user.uid,
      email: tokenEmail,
      phone: '',
      authProvider: 'google',
      emailVerified: true,
      rememberDays,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
    };
    try {
      await setDoc(privateRef, newPrivateDoc);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, privatePath);
    }
    privatePayload = newPrivateDoc;
  } else {
    privatePayload = privateSnap.data() as Record<string, unknown>;
    try {
      await updateDoc(privateRef, {
        rememberDays,
        updatedAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
      privatePayload = { ...privatePayload, rememberDays };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, privatePath);
    }
  }

  return buildChefFromFirestoreDocs(user, publicPayload, privatePayload);
}

export async function loadChefProfileFromFirestore(user: User): Promise<Chef | null> {
  if (!user.email || !user.emailVerified) return null;
  const publicPath = `chefsPublic/${user.uid}`;
  const privatePath = `chefsPrivate/${user.uid}`;
  try {
    const [publicSnap, privateSnap] = await Promise.all([
      getDoc(doc(db, 'chefsPublic', user.uid)),
      getDoc(doc(db, 'chefsPrivate', user.uid)),
    ]);
    if (!publicSnap.exists()) {
      return syncChefProfileToFirestore(user, isRememberWindowActive());
    }
    return buildChefFromFirestoreDocs(
      user,
      publicSnap.data() as Record<string, unknown>,
      privateSnap.exists() ? (privateSnap.data() as Record<string, unknown>) : null
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${publicPath}|${privatePath}`);
  }
}

export async function signInChefWithGoogle(rememberFor30Days: boolean): Promise<{
  user: User;
  idToken: string;
  chef: Chef;
  rememberedUntil: number | null;
}> {
  await setPersistence(
    auth,
    rememberFor30Days ? browserLocalPersistence : browserSessionPersistence
  );
  const credential = await signInWithPopup(auth, googleProvider);
  const user = credential.user;
  const rememberedUntil = setRememberWindowPreference(rememberFor30Days);
  const [idToken, chef] = await Promise.all([
    user.getIdToken(true),
    syncChefProfileToFirestore(user, rememberFor30Days),
  ]);
  return { user, idToken, chef, rememberedUntil };
}

export async function signOutFirebaseChef(): Promise<void> {
  setRememberWindowPreference(false);
  try {
    await signOut(auth);
  } catch {
    // ignore if already signed out
  }
}
