/**
 * Phase 0 Security Test Specification for Chefsbook Firestore Rules.
 * Verifies all 12 Dirty Dozen adversarial payloads are denied by firestore.rules.
 */
export interface DirtyDozenCase {
  id: string;
  description: string;
  collectionPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  auth: { uid: string; email: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_TESTS: DirtyDozenCase[] = [
  {
    id: 'DD-01',
    description: 'Unauthenticated create on chefsPublic',
    collectionPath: '/chefsPublic/chef123',
    operation: 'create',
    auth: null,
    payload: { uid: 'chef123', name: 'Anon Chef' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    description: 'Unverified email spoof trying admin email',
    collectionPath: '/chefsPrivate/victimUid',
    operation: 'get',
    auth: { uid: 'attacker', email: 'supritamone@gmail.com', email_verified: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    description: 'Identity spoofing across UIDs',
    collectionPath: '/chefsPublic/otherChef',
    operation: 'create',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { uid: 'otherChef', name: 'Spoofed' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04',
    description: 'Cross-user PII read on chefsPrivate',
    collectionPath: '/chefsPrivate/chefB',
    operation: 'get',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05',
    description: 'Self-assignment to admins collection',
    collectionPath: '/admins/chefA',
    operation: 'create',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { uid: 'chefA', role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06',
    description: 'Self-verifying chef badge on create',
    collectionPath: '/chefsPublic/chefA',
    operation: 'create',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { uid: 'chefA', verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07',
    description: 'Shadow ghost field injection on update',
    collectionPath: '/chefsPublic/chefA',
    operation: 'update',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    description: 'Invalid path variable ID poisoning',
    collectionPath: '/chefsPublic/bad$id!path',
    operation: 'create',
    auth: { uid: 'bad$id!path', email: 'a@example.com', email_verified: true },
    payload: { uid: 'bad$id!path' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    description: 'Oversized bio string exceeding 1200 chars',
    collectionPath: '/chefsPublic/chefA',
    operation: 'update',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { bio: 'A'.repeat(1300) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10',
    description: 'Array overflow on cuisines (> 12 entries)',
    collectionPath: '/chefsPublic/chefA',
    operation: 'update',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { cuisines: Array.from({ length: 15 }, (_, i) => `Cuisine${i}`) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11',
    description: 'Client-forged createdAt timestamp',
    collectionPath: '/chefsPrivate/chefA',
    operation: 'create',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { uid: 'chefA', createdAt: '1999-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    description: 'Mutating immutable uid field on chefsPrivate',
    collectionPath: '/chefsPrivate/chefA',
    operation: 'update',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { uid: 'chefZ' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-13',
    description: 'Forged followerUid on chefFollows create',
    collectionPath: '/chefFollows/chefB_chefC',
    operation: 'create',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { id: 'chefB_chefC', followerUid: 'chefB', targetChefId: 'chefC' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-14',
    description: 'Non-admin modifying boostScore on communityPosts update',
    collectionPath: '/communityPosts/post1',
    operation: 'update',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { boostScore: 9999, isBoosted: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-15',
    description: 'Extending chefStories expiry beyond 24 hours or forging authorUid',
    collectionPath: '/chefStories/story1',
    operation: 'create',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: {
      id: 'story1',
      authorUid: 'chefB',
      createdAtMs: 1700000000000,
      expiresAtMs: 1700900000000,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-16',
    description: 'Overwriting another chef live website presence status',
    collectionPath: '/chefPresence/chefB',
    operation: 'update',
    auth: { uid: 'chefA', email: 'a@example.com', email_verified: true },
    payload: { online: false, lastActiveAtMs: 1700000000000 },
    expected: 'PERMISSION_DENIED',
  },
];
