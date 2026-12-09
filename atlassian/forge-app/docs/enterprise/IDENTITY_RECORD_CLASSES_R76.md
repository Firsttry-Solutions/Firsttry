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
