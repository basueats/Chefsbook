# Chefsbook Firestore Security Specification

## 1. Data Invariants
1. Default-deny catch-all blocks any unmatched path.
2. `chefsPublic/{uid}` contains zero PII (`email`, `phone` strictly forbidden) and is writable only by its verified owner (`uid == request.auth.uid`), with `verified` locked to `false` on creation and modifiable only by verified admins. Custom uploaded portraits (`avatar <= 260000`, `avatarLocked`) remain owner-bound.
3. `chefsPrivate/{uid}` isolates private PII (`email`, `phone`) strictly to the verified owner or verified admin (`basueats@gmail.com` / `supritambasu@gmail.com` / `supritamone@gmail.com`), and list queries never execute `get()`/`exists()`.
4. `communityPosts/{postId}` requires verified auth on create/update/delete, binds `authorUid == request.auth.uid`, enforces `visibility == 'public'`, bounded compressed post image (`<= 450000`), immutable `authorUid`/`createdAt`, server timestamps (`request.time`), and restricts non-admin owners from altering boost metrics (`likes`, `views`, `boostScore`, `isBoosted`) during updates.
5. `chefFollows/{edgeId}` binds every read, list, create, and delete strictly to `followerUid == request.auth.uid`, requires valid IDs and `createdAt == request.time`, and blocks client updates (`update: if false`).
6. `admins/{uid}` permanently blocks all client writes and list queries.
7. `chefStories/{storyId}` requires verified auth, `authorUid == request.auth.uid`, `visibility == 'public'`, strictly bounded `expiresAtMs` (`> createdAtMs` and `<= createdAtMs + 86460000`), `createdAt == request.time`, immutable after creation (`update: if false`), and owner/admin-only deletion.
8. `chefPresence/{uid}` restricts create/update/delete strictly to `isOwner(uid)` with immutable `uid`, `chefId`, and `visibility == 'public'`, server `updatedAt == request.time`, and list queries gated on `resource.data.visibility == 'public'`.

## 2. Dirty Dozen Attack Payloads (All Must Return PERMISSION_DENIED)
1. Unauthenticated read of `/chefsPublic/{uid}`
2. Unauthenticated list of `/communityPosts`
3. Shadow-field injection (`isAdmin: true`) on `/chefsPublic/{uid}` create
4. Self-verification (`verified: true`) on `/chefsPublic/{uid}` create
5. Non-owner reading `/chefsPrivate/{otherUid}`
6. Spoofed admin email with `email_verified: false` reading `/chefsPrivate/{otherUid}`
7. Path-variable ID poisoning (`uid` > 128 chars or containing slashes/spaces)
8. Forged `authorUid` on `/communityPosts/{postId}` create
9. Client-forged timestamp (`createdAt != request.time`) on `/communityPosts/{postId}` create
10. Oversized `body` (> 3000 chars) or non-admin self-boosting `boostScore` on `/communityPosts/{postId}` update
11. Forged `followerUid` on `/chefFollows/{edgeId}` create or cross-user read/list
12. Client attempting write to `/admins/{uid}`
