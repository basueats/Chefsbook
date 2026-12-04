import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { Chef, CommunityPost, PostCategory } from './types';
import { REAL_CHEF_PHOTOS } from './data/realPhotos';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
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

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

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
      photoURL: result.user.photoURL || '',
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

function safeBlueprintUrl(raw: string | undefined, fallback = ''): string {
  const s = (raw || '').trim();
  if (!s) return fallback;
  if (s.startsWith('https://') && s.length <= 500) return s;
  return fallback;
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

let pendingChefProfileSave: Promise<void> = Promise.resolve();

// Permanently persist the signed-in Google chef's profile in Cloud Firestore so backend restarts/redeploys NEVER wipe chef profiles.
export function saveChefProfileToFirestore(chef: Chef): Promise<void> {
  const run = async (): Promise<void> => {
    const user = auth.currentUser;
    if (!user || !user.emailVerified) return;

    const uid = user.uid;
    const publicRef = doc(db, 'chefsPublic', uid);
    const privateRef = doc(db, 'chefsPrivate', uid);

    const fallbackPhoto = safeBlueprintUrl(user.photoURL ?? undefined, REAL_CHEF_PHOTOS.chefJulian);
    const safeAvatar = safeBlueprintUrl(chef.avatar, fallbackPhoto);

    const cleanedCuisines = Array.isArray(chef.cuisines)
      ? chef.cuisines
          .map((c) => (typeof c === 'string' ? c.trim().slice(0, 60) : ''))
          .filter(Boolean)
          .slice(0, 12)
      : [];
    const safeCuisines = cleanedCuisines.length > 0 ? cleanedCuisines : ['International'];

    const cleanedLanguages = Array.isArray(chef.languages)
      ? chef.languages
          .map((l) => (typeof l === 'string' ? l.trim().slice(0, 40) : ''))
          .filter(Boolean)
          .slice(0, 10)
      : [];
    const safeLanguages = cleanedLanguages.length > 0 ? cleanedLanguages : ['English'];

    const safeExp = Math.min(60, Math.max(1, Math.round(Number(chef.experienceYears) || 5)));

    const safeName = safeMinString(chef.name, 2, 80, safeMinString(user.displayName, 2, 80, 'Chef Member'));
    const safeTitle = safeMinString(chef.title, 2, 100, 'Executive Chef');
    const safeWorkplace = safeMinString(chef.currentWorkplace, 2, 120, 'Independent Kitchen');
    const safeCity = safeMinString(chef.city, 2, 60, 'Global');
    const safeCountry = safeMinString(chef.country, 2, 60, 'International');
    const safeBio = typeof chef.bio === 'string' ? chef.bio.trim().slice(0, 500) : '';

    try {
      const existingPub = await getDoc(publicRef);
      if (existingPub.exists()) {
        await updateDoc(publicRef, {
          isPublic: true,
          name: safeName,
          title: safeTitle,
          currentWorkplace: safeWorkplace,
          city: safeCity,
          country: safeCountry,
          avatar: safeAvatar,
          cuisines: safeCuisines,
          experienceYears: safeExp,
          bio: safeBio,
          languages: safeLanguages,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(publicRef, {
          uid,
          isPublic: true,
          name: safeName,
          title: safeTitle,
          currentWorkplace: safeWorkplace,
          city: safeCity,
          country: safeCountry,
          avatar: safeAvatar,
          cuisines: safeCuisines,
          experienceYears: safeExp,
          verified: false,
          bio: safeBio,
          languages: safeLanguages,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `chefsPublic/${uid}`);
    }

    try {
      const existingPriv = await getDoc(privateRef);
      const safePhone = typeof chef.phone === 'string' ? chef.phone.trim().slice(0, 30) : '';
      if (existingPriv.exists()) {
        await updateDoc(privateRef, {
          phone: safePhone,
          rememberDays: 30,
          updatedAt: serverTimestamp(),
          lastLoginAt: serverTimestamp(),
        });
      } else if (user.email) {
        await setDoc(privateRef, {
          uid,
          email: user.email.trim().toLowerCase().slice(0, 160),
          phone: safePhone,
          authProvider: 'google',
          emailVerified: true,
          rememberDays: 30,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          lastLoginAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `chefsPrivate/${uid}`);
    }
  };

  // Serialize writes to prevent concurrent create/update race on chefsPublic/{uid}
  const next = pendingChefProfileSave.catch(() => undefined).then(run);
  pendingChefProfileSave = next.catch(() => undefined);
  return next;
}

const BOOTSTRAPPED_ADMIN_EMAILS = new Set(['basueats@gmail.com', 'supritamone@gmail.com']);

export function isBootstrappedAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return BOOTSTRAPPED_ADMIN_EMAILS.has(email.trim().toLowerCase());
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

  return {
    id: `chef-g-${uid.slice(0, 24)}`,
    name: String(pub?.name || fallbackName || 'Chef'),
    email,
    phone,
    currentWorkplace: String(pub?.currentWorkplace || 'Independent Kitchen'),
    title: String(pub?.title || 'Chef'),
    city: String(pub?.city || 'Global'),
    country: String(pub?.country || 'International'),
    avatar: String(pub?.avatar || REAL_CHEF_PHOTOS.chefJulian),
    cuisines: Array.isArray(pub?.cuisines) ? pub.cuisines.map(String) : ['International'],
    experienceYears: Number(pub?.experienceYears) || 5,
    verified: Boolean(pub?.verified),
    emailVerified: Boolean(priv?.emailVerified ?? true),
    profileCompleted: true,
    registeredAt: createdAtIso,
    lastLoginAt: lastLoginIso,
    bio: String(pub?.bio || ''),
    languages: Array.isArray(pub?.languages) ? pub.languages.map(String) : ['English'],
  };
}

// Fetch all real chefs persisted in Cloud Firestore (zero fake accounts).
export async function fetchRealChefsFromFirestore(): Promise<Chef[]> {
  if (!auth.currentUser) return [];
  const path = 'chefsPublic';
  try {
    const q = query(collection(db, path), where('isPublic', '==', true), limit(200));
    const snap = await getDocs(q);
    const results: Chef[] = [];
    snap.forEach((docSnap) => {
      results.push(mapFirestorePublicChef(docSnap.id, docSnap.data() as Record<string, unknown>));
    });
    return results;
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

  const byId = new Map<string, Chef>();
  try {
    const privSnap = await getDocs(query(collection(db, 'chefsPrivate'), limit(200)));
    const entries = privSnap.docs.map((d) => ({
      uid: d.id,
      priv: d.data() as Record<string, unknown>,
    }));

    const joined = await Promise.all(
      entries.map(async ({ uid, priv }) => {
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
      byId.set(chef.id, chef);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'chefsPrivate');
  }

  try {
    const publicChefs = await fetchRealChefsFromFirestore();
    for (const c of publicChefs) {
      if (!byId.has(c.id)) {
        byId.set(c.id, c);
      }
    }
  } catch {
    // keep private-joined results even if public query fails
  }

  return Array.from(byId.values());
}

// Permanently save a real chef's published Feed post to Cloud Firestore so user posts ALWAYS appear first & survive redeploys.
export async function saveUserPostToFirestore(post: CommunityPost): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const safePostId = post.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || `post-${Date.now()}`;
  const path = `communityPosts/${safePostId}`;
  try {
    await setDoc(doc(db, 'communityPosts', safePostId), {
      id: safePostId,
      authorUid: user.uid,
      visibility: 'public',
      authorName: safeMinString(post.authorName, 2, 80, 'Chef Member'),
      authorRole: (post.authorRole || 'Chef').trim().slice(0, 100),
      authorWorkplace: (post.authorWorkplace || '').trim().slice(0, 120),
      authorExperienceYears: Math.min(60, Math.max(1, Math.round(Number(post.authorExperienceYears) || 5))),
      authorAvatar: safeBlueprintUrl(post.authorAvatar, REAL_CHEF_PHOTOS.chefJulian),
      city: (post.city || 'Global').trim().slice(0, 100),
      category: post.category,
      title: safeMinString(post.title, 1, 180, 'Chef Post'),
      body: safeMinString(post.body, 1, 3000, 'Shared on Chefsbook'),
      image: safeBlueprintUrl(post.image, ''),
      externalUrl: safeBlueprintUrl(post.externalUrl, ''),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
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
  if (!auth.currentUser) return [];
  const path = 'communityPosts';
  try {
    const q = query(
      collection(db, path),
      where('visibility', '==', 'public'),
      limit(100)
    );
    const snap = await getDocs(q);
    const rows: { createdMs: number; post: CommunityPost }[] = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      const createdMs = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : 0;
      rows.push({
        createdMs,
        post: {
          id: String(d.id || docSnap.id),
          authorId: `chef-g-${String(d.authorUid || '').slice(0, 24)}`,
          authorName: String(d.authorName || 'Chef'),
          authorRole: String(d.authorRole || 'Chef'),
          authorWorkplace: String(d.authorWorkplace || ''),
          authorExperienceYears: Number(d.authorExperienceYears) || 5,
          authorAvatar: String(d.authorAvatar || REAL_CHEF_PHOTOS.chefJulian),
          city: String(d.city || 'Global'),
          category: (d.category as PostCategory) || 'General',
          title: String(d.title || ''),
          body: String(d.body || ''),
          image: d.image ? String(d.image) : undefined,
          externalUrl: d.externalUrl ? String(d.externalUrl) : undefined,
          isUserPost: true,
          timestamp: formatFirestoreRelativeTime(d.createdAt),
          likes: 1,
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
