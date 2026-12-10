# Write capability C4 (group administration): isolated privacy design for the member pre-image (R77)

Status: NOT COMPLETE. BLOCKED_BY_PERMISSION_DECISION. DOMAIN CONTRACT ONLY, BRANCH_PROVEN ONLY, DEFAULT OFF, NOT ACTIVATED, NOT REQUESTED, NOT CUSTOMER-REACHABLE. The owner approved the ISOLATED design for member pre-image storage; this document is that design and `src/domain/enterprise/writes/groupMemberPreimage.ts` is its domain contract (types, validators, refusal rules). Nothing is stored, no Jira adapter or port exists, no write scope is in `manifest.yml` (three scopes, unchanged), no hosted proof or customer acceptance exists. Branch `dev/r77-snapshot-restore`.

## 0. Explicit statement: no person identifier is collected or stored by this change
This change collects and stores NO actual person identifier: no account id, no name, no e-mail address, no group member list, from any customer or test site. It adds a pure validator that REFUSES such data, tests that use only synthetic strings (pseudonym-shaped values `ap1_` plus 16 hex digits, and obviously synthetic refusal fixtures), a flag that defaults OFF, and this document. There is no storage code, no adapter, no resolver and no UI for C4. Static tests prove the module imports only pure domain primitives and that nothing in `src/` outside the writes folder references it.

## 1. Why a pre-image question exists
C4 (design doc `WRITE_CAPABILITIES_DESIGN_R77.md` section 1, row C4) removes members from groups. The design doc states: "Re-add of members only if the prior member list was stored: FirstTry stores no member identifiers, so NOT reversible by design". That sentence stays true under this design: the contract has no tier that can drive an automated re-add (section 2).

## 2. Exactly what person data would be stored (by tier)
| Tier | Per-installation content | Person data | Status |
|---|---|---|---|
| COUNT_ONLY | the number of members at capture | none | authorised by the contract |
| KEYED_REFERENCE | one keyed pseudonym per member (`ap1_` + 16 hex, the existing ActorRef form, derived by an injected HMAC; the secret never enters the domain layer) | pseudonymous personal data while the key exists (the same legal characterisation FirstTry already states for actor references, see `identityConsent.ts` and `PRIVACY_ASSESSMENT_ENTERPRISE.md` DE-01); one-way: it cannot be turned back into an account id | authorised by the contract; storage NOT implemented |
| RESTORABLE_IDENTIFIER | actual account ids (what an automated re-add would need) | direct identifiers | NOT AUTHORISED. Refused unconditionally by the validator (`TIER_NOT_AUTHORISED`); there is no code path that accepts it |

Common fields (no person data): schema, installation scope digest, change id, `groupRef` (a digest of the group's configuration id, NOT the group name: a group name can contain a person's name), tier, member count, erased count, capture and expiry times.
Consequence, stated plainly: with KEYED_REFERENCE the pre-image supports (a) verification that a plan's removal count matches, (b) recognising a person across records for erasure, (c) evidence that a removal happened. It does NOT support re-adding anyone. C4 remains not reversible by automation; a human re-adds members in Jira.

## 3. Minimisation
- Opaque references or counts only; never names, e-mail addresses, display names, avatars, account ids, group names or free text. The validator scans every string and every key of a candidate record (account-id shapes in both forms, e-mail shapes, person-named keys such as accountId, emailAddress, displayName, name, username, members, user, phone, avatar) and refuses the whole record without echoing the offending value.
- Member references must match the pseudonym pattern exactly and be unique; anything else (including a real-looking name) is malformed.
- At most 50 members per pre-image (enforced). `C4_MAX_GROUPS_PER_PLAN` = 5 is declared for the future plan engine and is NOT enforced by anything yet.
- COUNT_ONLY is the default recommendation; KEYED_REFERENCE only where the owner decides evidence of WHO was removed is needed.

## 4. Retention and deletion (tied to existing code)
- Retention: the validator refuses a record whose window exceeds 30 days (`C4_PREIMAGE_MAX_RETENTION_DAYS`), asserted by a test to be no longer than the governance-record class (`retention.ts` GOVERNANCE_RECORDS, audit period, 365 days) that already bounds every pseudonym FirstTry keeps; `extendsPersonalDataRetention` is false for that class and for ACTOR_REFERENCES and a test pins it. An expired record is refused (`PREIMAGE_EXPIRED`).
- Deletion: the intended home is the existing governed-change family `WRITE_CHANGE` (`storageKeys.ts`, audit-period TTL class), which is already listed in the family inventories (`familyInventories.ts`) and is the family of the other governed-write records; this change did not re-verify its delete-all coverage. NOT DONE and required BEFORE any storage is enabled: a separate pre-image family registered in the key registry, the retention class table (`RETENTION_CLASS_OF_FAMILY`), the deletion registry (`deletionCoverage.ts`, with verification: direct keys) and the identity record classes (`IDENTITY_RECORD_CLASSES_R76.md`), each with its own test. Until then there is nowhere to store a pre-image, by design.
- Single-person erasure: `erasePseudonymFromPreimage` removes one pseudonym, keeps the count and records `erasedCount` (the same counts-only pattern as the erasure tombstone, `identityErasure.ts`). The existing identity-erasure path would call it once the family is registered (NOT wired). The existing limitation applies unchanged: a single person cannot be erased without an identity to recompute the pseudonym from (privacy assessment DE-01; `ERASURE_SCOPE_AND_LIMITS_R76.md`).
- Delete-all (installation data) removes the family with the rest of the installation data once registered; receipts and their limits (`DELETION_STATES_AND_SIGNED_RECEIPTS.md`) apply.

## 5. Encryption and storage location (design statement; nothing implemented)
- Location: Forge app storage (`storage:app`, already in the manifest), per installation, keyed tenant-first like the other families. No external store, no egress, no new scope.
- Encryption: FirstTry adds NO application-layer encryption for KEYED_REFERENCE (pseudonyms are one-way). Platform encryption at rest and data residency of Forge storage are Atlassian properties that this repository does not verify: UNVERIFIED here. The pseudonym key lives in Forge secret storage (existing pattern, `deletionCoverage.ts` SECRET_KEY_PREFIXES). If the owner ever authorises the RESTORABLE_IDENTIFIER tier, application-layer envelope encryption with a per-installation key in secret storage and a key-destruction step in the deletion registry is a precondition (open owner decision, not designed further here).

## 6. Access control
Only the governed flow touches a pre-image: propose and approve by different Jira administrators, execution by the approver, all behind the default-OFF flag and the installation kill switch (the shared engine, `governedWriteEngine.ts`); every access is audited with per-installation actor pseudonyms. A pre-image is never returned by any resolver, never part of an evidence pack or export, never shown in the UI (there is none), and never logged. Tenant binding is enforced by the validator (`PREIMAGE_CROSS_TENANT`) and by the tenant-first key layout.

## 7. Data-subject requests (no legal conclusions)
- Access request: a stored pseudonym can be matched to a person only by an administrator-initiated recomputation from that person's identity with the installation key; FirstTry holds no name or e-mail to search by. The Jira directory itself is the customer's data and Atlassian's platform, outside this app.
- Erasure request: the identity-erasure path (when wired) removes the pseudonym from pre-images and keeps counts. Copies in Atlassian platform backups, downloaded exports and platform logs are outside the app (see `ERASURE_SCOPE_AND_LIMITS_R76.md` section 2).
- Whether KEYED_REFERENCE records are personal data in a given legal context, the lawful basis, the DPA wording and any retention exception are owner and legal questions, not answered here.

## 8. What is NOT collected without separate authorisation
Account ids or any other direct identifier of a member (the RESTORABLE_IDENTIFIER tier); names, e-mail addresses, display names, avatars; group names; membership of users outside the plan's groups; a site-wide member inventory; free-text notes about people; any data from a customer or test site obtained to try this design. Each would need: an exact owner authorisation, a customer-facing consent text and record (as for `identityConsent.ts`), a privacy-assessment row, a storage and encryption decision, a deletion-registry entry with a test, and a Marketplace data-handling disclosure update.

## 9. Acceptance criteria and local evidence (BRANCH_PROVEN, synthetic data only)
`tests/domain/enterprise/writes/c4MemberPreimage.r77.test.ts` (10 tests): flag default OFF in five spellings and evaluated first; only COUNT_ONLY and KEYED_REFERENCE accepted; the restorable tier and unknown tiers refused; person data refused in every position and never echoed (e-mail shapes, both account-id shapes, person-named keys, nested values, non-pseudonym references); malformed, cross-tenant, retention, count, cap and expiry rules; erasure helper; isolation (imports, reachability, manifest scopes, no C4 flag in the manifest). Manual mutation run (9 mutants: flag check, person check, tier check, tenant check, retention check, expiry, count consistency, member cap, future capture; each removed in turn, the suite failed every time; source restored).

## 10. Residual risk and what blocks completion
Everything C4 itself needs is still missing: the write scopes (`write:group:jira`, `delete:group:jira` and the reads) and the owner decision on them (BLOCKED_BY_PERMISSION_DECISION), a Jira adapter and variant manifest, resolver, storage family and registrations (section 4), audit-key registration, UI, hosted staging proof, usability and accessibility measurement, `forge lint` (run by coordinator) and Marketplace review. Evidence class: IMPLEMENTED (domain contract) / BRANCH_PROVEN. Must not be described as available, shipped, privacy-approved or customer-validated.
