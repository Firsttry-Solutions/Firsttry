# Identity inside hashed payloads: inventory, residual identifiability, migration design (R76 continuation B)

Status: DESIGN. Nothing in this document changes stored data or the public claim. The shipped erasure (`ft_privacyErase*_v1`) deliberately reports, and does not hide, the identity this document describes.

## 1. What is hashed and what is not
`GovernanceRecord.contentHash` = sha256 of the canonical JSON of every field EXCEPT `actor` and the hash itself (`governanceRecord.ts`). Chain entries and lineage heads commit to `{hashedBody, contentHash}` (`toChainPayload`: no actor). Consequence: the `actor` envelope field is erasable (PSEUDONYM -> NONE, hashes and chains stay valid); anything inside `payload` is not.

## 2. Inventory of identity-bearing fields (grep of `ActorRef`, `assignee`, `approver`, `ownerSlot`, `actor`, `ap1_` over `src/domain/enterprise/*/payloads.ts`, `types.ts`, role and link modules; 2026-12-08)
| Location | Field | In hash? | Form | Erasable today |
|---|---|---|---|---|
| CAMPAIGN instance payload (`campaigns/payloads.ts`) | `approvers[]` | YES | `ap1_<16 hex>` pseudonym (identity flag required to write) | NO (v1) |
| REVIEW_ITEM payload | `assignment.assignee {kind:'ACTOR', ref}` | YES | `ap1_<16 hex>`; `ROLE_SLOT` refs are labels, not identity | NO (v1) |
| REMEDIATION payload (`decisions/payloads.ts`) | `ownerSlot` | YES | administrator-typed slug `^[a-z][a-z0-9_-]{1,40}$`; the heuristic refuses e-mail and account-id SHAPES only, so a slug that names a person ("jsmith") is possible by convention | NO. Free text, not a pseudonym; not detectable |
| TASK_LINK_EVENT v2 payload (`decisions/linkEventPayload.ts`) | `attributionCommitment` | YES | `sha256("ft-actcommit:v1:" + eventId + ":" + pseudonym + ":" + nonce)`; the nonce lives only in the erasable ACTOR_LINK | YES by construction: erasing the link destroys the nonce |
| DECISION, APPROVAL, EXCEPTION, VERIFICATION envelopes | `actor` | NO (outside) | pseudonym | YES (`eraseActorAttribution`) |
| CAMPAIGN (campaign versions, template versions, campaign audit events), REVIEW_ITEM and TEMPLATE-family envelopes | `actor` | NO (outside) | pseudonym of the administrator who created, transitioned or assigned | YES since R76 IDENT. Root cause fixed: these records live in plain KVS and were read through the governance-entity store, which returned null, so they were skipped, not counted and the receipt said VERIFIED. They are now read and rewritten through the KvStore (hash and lineage proved unchanged per rewrite) |
| `VERIFICATION.verificationMode` | class only | YES | `MACHINE_OBSERVED` / `HUMAN_ATTESTED`, no identity | n/a |
| Remediation link ledger cells `rdl:` | `confirmedByRef` | NO (plain cell) | pseudonym | YES (scrubbed, verified) |
| ACTOR_LINK `{recordId, actorRef, nonce}` | actorRef | NO | pseudonym | YES |
| Role-assignment ledger (`ectl:roles`) | `actor`, `grantedBy`, `revokedBy` | NO (plain cell) | pseudonym | YES since this change: replaced by `ERASED_ACTOR_REF` (`ap1_0000000000000000`, never derived for a person); the entry stays as history and grants nothing |
| Chain entries, lineage heads | none | n/a | hashes only | n/a |
Briefing and export outputs are derived views (not chain-hashed); people appear only as "Actor N".

## 3. Residual identifiability (precise)
The pseudonym is `HMAC-SHA256(per-install 256-bit secret, "ft-actor:v1:" + accountId)` truncated to 64 bits. It is personal data (pseudonymous), not anonymous:
- **Linkable to a person by anyone who holds the install secret and a candidate account id**: the function is deterministic and account ids are enumerable by a Jira administrator, so a reverse lookup over the site's users is a dictionary attack with a known answer set. The app (Forge secret storage) holds the secret. An UNKEYED hash (`sha256(accountId)`) would be linkable by anyone with the candidate list, with no secret at all.
- **Linkable record-to-record by anyone with the stored data** (singling-out): the same person has the same `ap1_` in every record, ledger cell and campaign payload. Without the secret this reveals "same person", not "which person".
- **After destruction of the install secret** the pseudonym cannot be recomputed from an account id (no re-identification by lookup) but still links one person's records together. Secret rotation/destruction is not implemented (generation 1 only).
- **A per-record random nonce commitment (the TASK_LINK_EVENT pattern) is unlinkable after the nonce is erased**: a salted hash with a discarded 128-bit salt. Before erasure it is verifiable only by someone holding pseudonym + nonce.
- 64-bit truncation: collisions are negligible at installation scale; it is not a privacy property.
Therefore "hashed" or "pseudonymised" must never be described as anonymised for campaign payload references.

## 4. Proposed mechanism: separate technical evidence integrity from erasable attribution
**Payload v2 (new records).** Replace each in-hash `ap1_` reference with a COMMITMENT and move the reference to an erasable indirection outside the hash:
- hashed: `{kind:'ACTOR_COMMITTED', slotId, commitment: sha256("ft-attr:v1:" + recordId + ":" + slotId + ":" + pseudonym + ":" + nonce)}` for `approvers[i]` and `assignment.assignee`;
- outside the hash, erasable and covered by the existing erasure/verification passes: an attribution link `{recordId, slotId, actorRef, nonce}` (the ACTOR_LINK family generalised by `slotId`);
- verifier: recompute -> `ATTRIBUTED` | `ATTRIBUTION_ERASED` | `ATTRIBUTION_MISMATCH` | `ATTRIBUTION_LINK_MISSING`, exactly as `verifyAttribution` does for remediation history. Erasure then never rewrites hashed bytes.
- cost: authorisation that today reads `assignee.ref` from the payload (`viewTierForItem`, separation-of-duties hooks) must read the link and fail CLOSED when it is erased (an erased assignee has no authority). This is a behavioural change in the campaign service and is NOT small; it is not implemented here.
- pattern proof already shipped and tested: TASK_LINK_EVENT v2 (`tests/domain/enterprise/remediationHistory`), one payload class, same commitment-plus-erasable-link construction.

**Historical v1 records (explicit, versioned redaction; never silent).** Erasure must remove the pseudonym from storage, which changes the stored bytes and therefore invalidates the recomputable `contentHash`. So history is not rewritten; it is SUPERSEDED by a visible redaction:
1. Append a `REDACTION` payload (`payloadType:'REDACTION'`, `redactionVersion:1`) as a new chained record: `{target:{recordId, originalContentHash}, redactedPaths:["approvers[2]","assignment.assignee"], redactedBodyHash: sha256(canonical(body with each reference replaced by the fixed placeholder "ERASED")), reasonCode:'ERASURE'}`. It carries no pseudonym and no actor.
2. Replace the stored original by a `redacted` view of the same record: placeholders for the redacted paths, a `redaction:{version:1, originalContentHash, redactionRecordId}` marker, everything else byte-identical. Order: redaction record first, then the view (an interruption leaves the original in place and a re-run completes; idempotent by `originalContentHash`).
3. Verifier states `REDACTED_BY_ERASURE v1` (never plain VALID): (a) the chain entry still commits to `originalContentHash` (chain untouched); (b) the redaction record is in the chain and names that hash; (c) the redacted view hashes to `redactedBodyHash`. LIMIT (stated): after redaction the ORIGINAL `contentHash` can no longer be recomputed from the stored bytes (the erased value was part of its preimage), so integrity of the surviving fields rests on `redactedBodyHash` being chained at redaction time, and the original hash is retained only as an opaque anchor.
4. Authority: administrator confirmation with the same preview, token, job, verification and receipt as the shipped flow; the preview counts redactions per class.

## 5. Classes and the permitted public claim
- Not erasable until migrated or redacted (v1): CAMPAIGN instance `approvers`, REVIEW_ITEM `assignment.assignee` (ACTOR); REMEDIATION `ownerSlot` text if an administrator typed a person's name (not detectable).
- Erasable and verified today: `actor` of DECISION, APPROVAL, EXCEPTION, REMEDIATION, VERIFICATION and history records; ACTOR_LINK; remediation ledger `confirmedByRef`; role-assignment ledger pseudonyms.
- PERMITTED claim: "An administrator can erase person attribution (pseudonymous references) on decisions, approvals, exceptions, remediation, verification, task confirmations and role assignments, verify by a new scan, and download a counts-only receipt. Campaign reviewer-assignment and approver references are pseudonymous identifiers inside tamper-evident campaign records and are not erasable in this release; they leave when the record expires (at most 365 days) or with delete-all."
- NOT permitted: "all personal data is erasable on request", "pseudonyms are anonymous", "hashed identifiers cannot identify a person", any claim that platform backups are erased.

## 6. R76 IDENT decision on the hashed v1 payload references (2026-12-08)
Decision: NOT implemented as a payload v2 in this release; the residual is labelled, counted and disclosed.
- Why not: the commitment/slot indirection of section 4 changes the validated shape of two hashed payloads (`approvers[]`, `assignment.assignee`) and every consumer that compares `assignee.ref` (`viewTierForItem`, `isAssignedReviewer`, `assignment.ts` separation, approver sign-off, "assigned to me" views) must then read an erasable link and fail closed. That is a payload version change plus a behavioural change in the campaign service, owned by the concurrent governance-workflow lane; it cannot be made hash-compatible for existing records and is not "small".
- What is done instead (least invasive, all in force): (1) a named-person reference can be written ONLY while the customer consent is in force (`approvers` and an ACTOR assignee are refused with IDENTITY_PERSISTENCE_NOT_APPROVED otherwise; a role-slot assignee is a label, not identity, and always works); (2) the consent text states the limit before the administrator turns it on; (3) the erasure scan counts every occurrence (`payloadReferences`), the outcome is INCOMPLETE (never VERIFIED) while one remains, and the receipt carries `HASHED_PAYLOAD_REFERENCE_NOT_ERASABLE` with the count; (4) the campaign, review-item and template ENVELOPE actors, which ARE erasable, are now erased (section 2 row added).
- Residual limitation (exact): after an erasure, a pseudonym that was written as an approver of a campaign, or as the named assignee of a review item, remains inside that signed record until the record expires (at most 365 days) or delete-all runs. v1 records are the ones that carry it; nothing about them is rewritten.
- Next step if the owner wants it closed: payload v2 as specified in section 4, together with the authority-reads-link change, as one slice with the workflow lane.
