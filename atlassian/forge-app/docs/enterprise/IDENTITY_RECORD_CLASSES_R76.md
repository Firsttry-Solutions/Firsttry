# Identity-bearing record classes (R76F IDENT2, C4.1)

Source of truth for the code table: `src/domain/enterprise/identityRecordClasses.ts` (a test keeps this document aligned with it). Method: grep of `ActorRef`, `ap1_`, `assignee`, `approver`, `ownerSlot`, `escalat`, `grantedBy`, `confirmedBy` over `src/domain`, `src/infra`, `src/resolvers`; payload builders, envelope, plain-cell ledgers, links, secrets, queues, caches, indexes, derived views and packs were each checked. Evidence label: IMPLEMENTED / LOCALLY_REACHABLE (tests); nothing here is HOSTED or PRODUCTION evidence.

## 1. Erasure vocabulary (C6.1)
DISPLAY_REDACTION (readers hide) < EXPORT_REDACTION (packs omit) < STORAGE_RESTRICTION (stored, unreadable except by a sealed path) < **ERASED** (identifying original disposed: deleted or irreversibly transformed). **RETENTION_EXCEPTION** = kept for a documented, reviewable reason, never a silent default. Only ERASED or a documented RETENTION_EXCEPTION is complete; the first three are never reported VERIFIED/COMPLETE. A signed overlay is display/export redaction at most.

## 2. Table
| Class id | Family / location | Field | Hashed? | Erasure mechanism | Notes |
|---|---|---|---|---|---|
| CAMPAIGN_APPROVERS_V1 | `cmp` (KVS) | `payload.approvers[]` (`ap1_`) | INSIDE hash | TRANSFORM_AND_DISPOSE | every version of the lineage carries it (immutable core) |
| CAMPAIGN_APPROVERS_V2 | `cmp` | `payload.approverSlots[].commitment` | inside | BY_CONSTRUCTION | salted commitment; identity only in the erasable link |
| CAMPAIGN_CREATION_FINGERPRINT_V1 | `cmp` | `payload.creationFingerprint` | inside | TRANSFORM_AND_DISPOSE | **new finding**: unkeyed hash over the approver list; recomputed from commitments in the transformation |
| REVIEW_ITEM_ASSIGNEE_V1 | `rvw` (KVS) | `payload.assignment.assignee {ACTOR}` | inside | TRANSFORM_AND_DISPOSE | `ROLE_SLOT` assignees are labels, not identity |
| REVIEW_ITEM_ASSIGNEE_V2 | `rvw` | `assignee {ACTOR_COMMITTED}` | inside | BY_CONSTRUCTION | |
| REMEDIATION_OWNER_SLOT | `rem` (ftgov) | `payload.ownerSlot` | inside | NOT_DETECTABLE | administrator-typed slug; a slug naming a person is possible and cannot be recognised; reported as not assessed, never as clean |
| DECISION_JUSTIFICATION_TEXT | `dec` (ftgov) | `payload.justification` | inside | NOT_DETECTABLE | free text typed by an administrator; direct-identifier shapes are refused, names are not detectable; reported as not assessed (see ERASURE_SCOPE_AND_LIMITS_R76.md) |
| EXCEPTION_JUSTIFICATION_TEXT | `exc` (ftgov) | `payload.justification` | inside | NOT_DETECTABLE | as above |
| APPROVAL_REJECTION_REASON_TEXT | `apr` (ftgov) | `payload.reason` (REJECTED only) | inside | NOT_DETECTABLE | as above |
| DRIFT_ACK_NOTE_TEXT | `policy` (`_drift-ack`) | `note` | outside | NOT_DETECTABLE | R77 A10 administrator note (<= 200 chars, identifier shapes refused). Outside the hash: redacted in place by the free-text redaction and by person/closure erasure when it contains the erased pseudonym; a name cannot be detected, so it is reported as not assessed, never as clean |
| CAMPAIGN_TEMPLATE_NAME_TEXT | `tpl` (KVS) | `payload.template.name` | inside | NOT_DETECTABLE | template display name; identifier shapes refused since this slice |
| REMEDIATION_LINK_EVENT_COMMITMENT | `rem` | `attributionCommitment` | inside | BY_CONSTRUCTION | existing v2 pattern |
| RECORD_ENVELOPE_ACTOR | all record families incl. `tpl` | `actor` | outside | ENVELOPE_UNATTRIBUTE | hash unchanged |
| CAMPAIGN_AUDIT_EVENT_ACTOR | `cmp` AUDIT_EVENT | `actor` | outside | ENVELOPE_UNATTRIBUTE | AUDITLOG's `ftaud` records follow the same rule (link erased, commitment kept) |
| ACTOR_LINK | `actlink` | recordId, actorRef, nonce (+slotId, mac in v2) | n/a | LINK_DELETE | v2 links are MAC-bound (C6.3) |
| REMEDIATION_LEDGER_CONFIRMED_BY | `rdl` | `confirmedByRef` | plain | LEDGER_SCRUB | |
| ROLE_ASSIGNMENT_LEDGER | `ectl:roles` | actor, grantedBy, revokedBy | plain | LEDGER_SCRUB | entry stays, grants nothing |
| AUDITOR_GRANT_LEDGER | `ectl:auditors` | auditor, grantedBy, revokedBy | plain | LEDGER_SCRUB | |
| ESCALATION_POLICY | `exl:pol` | authorisedBy, escalators[] | plain | LEDGER_SCRUB | **new finding**: previously neither counted nor scrubbed |
| HUMAN_ESCALATION | `exl:esc`, `exl:escx` | escalatedBy, revokedBy | plain | LEDGER_SCRUB | **new finding**: same; an erased escalation is no longer a valid one |
| WRITE_CHANGE_PLAN_ACTORS | `wchg` (WRITE_CHANGE) | `proposer`, `approver`, `plan.proposer` | plan.proposer INSIDE the plan hash | SEALED_REDACTION | R77 OPS-JOURNEY 3: pseudonym -> erased pseudonym; the ORIGINAL plan hash stays (change id, idempotency keys, receipts bind to it) and an `erasure` seal holds the original hash and a hash of the redacted plan; later edits are still detected; the original hash is no longer recomputable (stated) |
| RECOMMENDATION_LIFECYCLE_ACTORS | `exl:rec:r` (EXCEPTION_LEDGER) | `lifecycle.proposedBy`, `approval.approvedBy`, `history[].actor` | outside the proposal hash | SEALED_REDACTION | replaced in place; proposal hash and recommendation id unchanged |
| RECERT_DECISION_ACTOR | `exl:rcd` (EXCEPTION_LEDGER) | `decidedBy` | inside the record hash | SEALED_REDACTION | original record hash retained; seal over the redacted record |
| RECERT_APPROVAL_ACTOR | `exl:rca` (EXCEPTION_LEDGER) | `approvedBy` | outside the approval hash | SEALED_REDACTION | second-person approval of an ACCEPT_RISK decision; replaced in place, the approval hash and its binding to the decision hash are unchanged |
| POLICY_DEFINITION_ACTOR | `exl:pep` (EXCEPTION_LEDGER) | `definedBy` | outside the policy content hash | SEALED_REDACTION | the administrator who defined a policy version; replaced in place, the content hash is unchanged |
| POLICY_EXCEPTION_ACTOR | `exl:pex` (EXCEPTION_LEDGER) | `requestedBy` | inside the request hash | SEALED_REDACTION | original request hash (and exception id) retained; seal over the redacted record; the exception keeps its state |
| POLICY_EXCEPTION_APPROVAL_ACTOR | `exl:pea` (EXCEPTION_LEDGER) | `approvedBy` | outside the approval hash | SEALED_REDACTION | second-person approval of a policy exception; replaced in place, its binding to the request hash is unchanged |
| POLICY_PROMOTION_LINK_ACTOR | `exl:pel` (EXCEPTION_LEDGER) | `promotedBy` | outside every hash | SEALED_REDACTION | link from a violation recommendation to the journey recommendation it was proposed as; replaced in place |
| ERASURE_JOB_TARGET | `erj` | open-job `targetRef` | plain | BY_CONSTRUCTION | removed when the job closes |
| SUBJECT_BINDING_KEY | secret store | per-subject binding key | n/a | KEY_DELETE | new (C6.3) |
| INSTALL_ACTOR_SECRET | secret store | pseudonym HMAC secret | n/a | n/a | destroyed only by delete-all; see privacy analysis |
| TRANSFORMATION_CERTIFICATE | `ftrdx` | original content sha256 | n/a | BY_CONSTRUCTION | no identity; hash of the original is not a pseudonym but is retained as provenance |

Note (R76 PRIV4): the free-text classes above (justification / reason / owner slot / instructions key) are not identity references; person erasure leaves them NOT_ASSESSED. Their separate erasure path is the certified free-text redaction (ERASURE_SCOPE_AND_LIMITS_R76.md section 1; cascade over the item ledger). The complete personal-data inventory is PERSONAL_DATA_INVENTORY_R76.md.

## 3. Inspected and identity-free (no action)
Campaign priority index, history pages/index, collection and publication queue payloads, licence cache, evidence packs v5 (pack-local actor labels; `ownerSlot` and role slots are labels), briefing and gadget views (derived at read time). The existing static guard and `identityResurrectionR76.test.ts` keep queue and derived paths free of pseudonyms; this slice extends them (resurrection tests).

## 4. Residuals stated plainly
- `ownerSlot` free text cannot be recognised as a person; an administrator who typed a person's name in it must correct it through a remediation update. Not assessed by the scan.
- Platform backups, replicas and already-downloaded packs/receipts are outside the app.
- The original content hash retained in `transformedFrom` is not a pseudonym but proves a pre-erasure record existed.

## 5. R77 C3: v1 actor-link migration status by family
| Family | Link scheme today | Status |
|---|---|---|
| REMEDIATION history (`rem`) | bound `<recordId>.hist` (R76 PRIV3) | migration service `attributionMigrationService.ts`, wired in the privacy maintenance step |
| **DECISION (`dec`)** | bound `<recordId>.act` (purpose `record-actor`) | **R77: `decisionLinkMigrationService.ts` (tested; wired into the maintenance step only behind the default-OFF flag below: running it on live data is an owner action).** Chosen first because it has one write path (`putLinks`) and one record kind. New decision writes still create a v1 link; the migration converts them on its next pass. |
| APPROVAL (`apr`), EXCEPTION (`exc`), VERIFICATION (`ver`) | v1 `{recordId, actorRef, nonce}` | migration implemented (R77 phase 2), default OFF; a v1-only link reads UNVERIFIED by a bound-aware reader |
| POLICY_EVAL (`pev`, policy-upgrade decisions) and verification-policy change links (`vpc_<hash>`) | v1 `{recordId, actorRef, nonce}` | migration implemented (R77 ATTR), default OFF |
| Campaign creation fingerprint | unkeyed hash over pseudonyms | class disclosed (see below); rewritten by the identity transformation or erasure |
| Campaign / review-item approver and assignee links, audit-event attribution links | keyed and bound at creation (no v1 form) | nothing to migrate |

Limit of the DECISION migration: a decision carries no commitment in its hashed payload and its envelope `actor` is outside the content hash, so a v1 link cannot be authenticated before migration. Migration accepts a link only when it is self-consistent, names the record and agrees with the envelope actor, then seals it (mac over installation, record, content hash, actor, nonce, purpose; subject key). This protects the link afterwards; it is not proof that the v1 link was authentic before. Erasure tombstones the slot (`<recordId>.act`), unattributes the record and destroys the subject key; a tombstone is never re-linked. A v1-only link is reported UNVERIFIED with the identity withheld.

### R77 phase 2 family status (one family per commit)
| Family | Hashed commitment exists to authenticate the v1 link before migration? | Migration |
|---|---|---|
| APPROVAL (`apr`) | No: the payload carries no attribution commitment; envelope actor is outside the hash | enabled (slot `act`, cursor `mig2.apr`) |
| EXCEPTION (`exc`) | No: no attribution commitment in the hashed payload | enabled (cursor `mig2.exc`) |
| VERIFICATION (`ver`) | No: no attribution commitment in the hashed payload | enabled (cursor `mig2.ver`) |

### R77 campaign creation fingerprint (IDENT2 finding)
New campaigns written with the keyed attribution port take their `creationFingerprint` over per-slot commitments (installation scope + subject binding key): an attacker who knows every pseudonym cannot recompute it, and the same request in another installation yields another value (`creationFingerprintClassOf` = `KEYED_COMMITMENTS`). A legacy v1 record that still lists pseudonyms keeps an unkeyed fingerprint (`UNKEYED_LEGACY`, flagged: it can confirm a guessed list) until the identity transformation or erasure rewrites it. Residual: without the keyed attribution port (secret storage unavailable) campaign creation still falls back to the legacy shape; refusing that fallback breaks the existing no-port test fixtures and is left as an owner-visible follow-up.

### R77 flag-gated record-family migration (ENTERPRISE_ATTRIBUTION_MIGRATION)
`privacyMaintenanceStep` runs `runRecordLinkMigration` for DECISION, APPROVAL, EXCEPTION and VERIFICATION only when the environment variable `ENTERPRISE_ATTRIBUTION_MIGRATION` is exactly `ON` (default OFF: nothing is read or written for it, so no live data changes). Per invocation each family is bounded (20 links) and resumable (cursor cells `mig2.cursor`, `mig2.apr`, `mig2.exc`, `mig2.ver` in the ACTOR_LINK family: they hold a list cursor and counters, never an identity). The status line is `recordLinkMigration.<KIND>=MIGRATION_PENDING:<RESUME_MIGRATION|RESOLVE_SKIPPED_LINKS|ERASURE_OPEN>` (never shown as success) or `...=COMPLETE migrated=N` once. Measured with an instrumented KV (not the full scale world): 3 links = 22 reads, 6 writes (bound put + seal per link), 3 deletes (v1 links), 7 lists; an idle pass = 7 reads, 0 writes, 7 lists. Each family pass scans the ACTOR_LINK key space (6 scans per invocation: five record families and the policy-change links), so cost grows with the number of links, bounded by the per-pass budget. The flag stays OFF; turning it on for live data is an owner action.


### R77 ATTR: the remaining link families, and what migration does and does not prove
Families that persist an identity link are now all covered by a bounded, resumable, idempotent migration, DEFAULT OFF behind `ENTERPRISE_ATTRIBUTION_MIGRATION` (exact value `ON`; not set in any manifest): remediation history (own commitment, R76 PRIV3), DECISION, APPROVAL, EXCEPTION, VERIFICATION, POLICY_EVAL (policy-upgrade accept/decline decisions, cursor `mig2.pev`) and the customer verification-policy change links (`vpc_<hash>`, cursor `mig2.vpc`, sealed to the policy version content hash). Campaign and review-item slots and audit-event links were keyed and bound when written and have no legacy form.

**Present-day sealing, not historical proof.** Every report carries `sealing = PRESENT_DAY_SEALING_NOT_HISTORICAL_PROOF`. A migrated link is protected from the moment of migration: it cannot afterwards be detached, moved to another record or installation, or re-pointed. It is not evidence that the legacy link was authentic when written: these families carry no commitment in their hashed payload, and a person with storage write access before migration could have written the v1 link. The verification-policy DTO reports `changeAttributionSealing` as `LEGACY_UNSEALED`, `SEALED_AT_MIGRATION`, `ERASED` or `NONE` with the note "Sealed at migration time: protects the link from now on. It does not prove that the legacy link was authentic when it was originally written." Presence only; the identity is never returned there.

**No resurrection.** An erased slot (tombstone) is never re-linked or re-sealed, and a re-created v1 link next to a tombstone is disposed. A record whose envelope actor is no longer a pseudonym never gets a link. An erasure between the bound write and the seal wins (the record is re-read before sealing). An open erasure job defers the whole pass. Residual: an erased verification-policy change link has no record actor to cross-check, so protection against a v1 link re-created from outside the app after erasure rests on the slot tombstone written when the link was erased; a link erased by an earlier release (no tombstone) cannot be distinguished from a legitimate unmigrated one.

**Root-cause fixes found while doing this (same mechanism as the R76 IDENT fix).** (1) POLICY_EVAL decision records carrying a person actor are stored in plain KVS, but person erasure read that family through the governance entity and skipped it: now read and rewritten through the KvStore (`KV_RECORD_PREFIXES`), and the policy-upgrade replay check reads the rewritten (string) form. (2) `vpc_` change links were passed to the record-unattribution routine, which refused them (no record kind) and left the link in place: they are now removed directly and their slot tombstoned.
