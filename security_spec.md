# Chefsbook Firestore Security Specification

## 1. Data Invariants
1. **Split-Collection PII Isolation**: Private PII (`email`, `phone`, `lastLoginAt`) lives strictly in `/chefsPrivate/{uid}` and is readable ONLY by the owning UID (`request.auth.uid == uid`) or a verified admin (`isAdmin()`). Public culinary profile fields live in `/chefsPublic/{uid}` and contain zero email or phone fields.
2. **Identity & Email Verification Integrity**: Every write requires `request.auth != null && request.auth.token.email_verified == true`, path variable hardening via `isValidId(uid)`, and `incoming().uid == request.auth.uid`.
3. **Privilege Escalation Prevention**: Users cannot write to `/admins/{uid}` and cannot self-assign `verified: true` on `/chefsPublic/{uid}` creation or update; only `isAdmin()` may modify `verified`.
4. **Strict Keys & Size Boundaries**: Every string field enforces exact `minLength`/`maxLength` from `firebase-blueprint.json`, every array enforces `.size() <= MAX` plus element type check, and every `create` checks both `hasAll` and `hasOnly` while `update` uses action-based `affectedKeys().hasOnly(...)`.
5. **Temporal Integrity & Immutability**: `createdAt`, `updatedAt`, and `lastLoginAt` must equal `request.time`; `uid` and `createdAt` are immutable after creation.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Write**: Creating `/chefsPublic/uid1` with `auth == null` -> DENIED.
2. **Unverified Email Spoof**: Creating `/chefsPublic/uid1` with `email_verified == false` -> DENIED.
3. **Identity Spoofing**: User `uidA` attempting to create `/chefsPublic/uidB` with `uid: "uidB"` -> DENIED.
4. **PII Blanket Read**: Non-owner `uidA` attempting `get` on `/chefsPrivate/uidB` -> DENIED.
5. **Admin Self-Escalation**: User `uidA` attempting to create `/admins/uidA` -> DENIED.
6. **Self-Verify Shadow Field**: User `uidA` creating `/chefsPublic/uidA` with `verified: true` -> DENIED.
7. **Ghost Field Injection**: User `uidA` updating `/chefsPublic/uidA` with extra key `isAdmin: true` -> DENIED.
8. **ID Poisoning**: Creating `/chefsPublic/invalid$id!../` -> DENIED.
9. **Oversized String DoW**: Setting `bio` to a 2,000-character string (> 500 max) -> DENIED.
10. **Array Overflow**: Passing 15 items in `cuisines` (> 12 max) -> DENIED.
11. **Timestamp Forgery**: Passing a client-forged `createdAt` different from `request.time` -> DENIED.
12. **Immutable Field Tampering**: Updating `uid` or `createdAt` on an existing `/chefsPrivate/uidA` doc -> DENIED.
