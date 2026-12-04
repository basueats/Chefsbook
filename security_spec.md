# Chefsbook Firestore Security Specification

## 1. Data Invariants
1. Default-deny catch-all blocks any unmatched path.
2. `chefsPublic/{uid}` contains zero PII (`email`, `phone` strictly forbidden) and is writable only by its verified owner (`uid == request.auth.uid`), with `verified` locked to `false` on creation and modifiable only by verified admins.
3. `chefsPrivate/{uid}` isolates private PII (`email`, `phone`) strictly to the verified owner or verified admin (`basueats@gmail.com` / `supritamone@gmail.com`), and list queries never execute `get()`/`exists()`.
4. `communityPosts/{postId}` requires verified auth on create/update/delete, binds `authorUid == request.auth.uid`, enforces `visibility == 'public'`, strict field lengths, immutable `authorUid`/`createdAt`, and server timestamps (`request.time`).
5. `admins/{uid}` permanently blocks all client writes and list queries.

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
10. Oversized `body` (> 3000 chars) on `/communityPosts/{postId}` create
11. Non-owner updating or deleting another chef's `/communityPosts/{postId}`
12. Client attempting write to `/admins/{uid}`
