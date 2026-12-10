# Changes since last review (R77: CR-14 list, A9 baseline designation, A10 drift acknowledgement)

Branch dev/r77-feat-changes, from prep/candidate8 (Candidate 8b frozen; nothing is pushed to it). Status vocabulary: IMPLEMENTED / LOCALLY_REACHABLE only until CI and hosted proof exist.
Demand evidence: competitor requirements CR-14 (community 3319033, single source: no native event or automation trigger on a permission-scheme change). A competitor listing is UNVERIFIED. No demand beyond that is claimed.

## Reuse audit (read before writing; nothing here is a new engine)
| Need | Reused as is | New |
| --- | --- | --- |
| Compare two committed runs | `computeDrift` over `deepDescriptor` (`inventoryService.ts`), the engine behind `ft_getDriftMonitor_v1` (gates: same context, every coverage dataset COMPLETE and FRESH on both sides; missing data is never a removal) | selection of the pair (baseline vs newest) and the permission-relevant filter |
| Run lookup | `newestCommittedRuns`, `descriptorOfRun`, `materializeShardedSnapshot` | none |
| Immutable hash-linked stored versions | pattern of `ft_saveReviewViews_v1` (`POLICY_VERSION` family, ids `_review-baseline` and `_drift-ack`, create-only key, `expectedSeq` compare-and-set) | two entry types |
| Display | generic `ReviewDisplay` (render-only) | one display builder |
| Free-text guard | `refuseLabel` (control characters, e-mail, account id, mention, pseudonym shapes) | reason code list |
| Attribution slot | designs in dev/r77-access (`attribution.ts`) were READ, not cherry-picked (that commit also edits shared registries, the gadget and docs: not clean). Only the UNKNOWN state is needed, so a 3-line constant is declared locally | none |
| Existing designs | dev/r77-inventory f8e8c418 (drift rules, not-evaluated disclosures) and dev/r77-access a83f7198 (before/after, UNKNOWN_NO_AUDIT_SOURCE): both read; no overlap in files touched by this slice | none |
Not built on: the Jira Audit Records API (RFC-160 proposes deprecating it). No new scope, no new permission, no Jira call at all (every key reads or writes stored FirstTry evidence only), no outbound notification, no scheduler.

## Resolver keys (all ADMIN, server-side authorised by the existing registry)
| Key | Class / capability | Lapse class | Audit event |
| --- | --- | --- | --- |
| `ft_getChangesSinceReview_v1` `{offset?, limit?, includeAcknowledged?}` | ADMIN / VIEW_EVIDENCE | EVIDENCE_ACCESS (readable in every licence state) | none (routine read) |
| `ft_designateBaseline_v1` `{runId, expectedSeq}` | ADMIN_LICENSED / CONFIGURE | NEW_PAID_WORK | `REVIEW_BASELINE_DESIGNATED` |
| `ft_acknowledgeChanges_v1` `{baselineSeq, driftHash, reasonCode, note?, expectedSeq}` | ADMIN_LICENSED / CONFIGURE | NEW_PAID_WORK | `DRIFT_ACKNOWLEDGED` |

## Acceptance criteria
1. Permission-relevant change entities are scheme assignment, anyone / any-logged-in / customer-portal / application-role / group / role / dynamic-holder grants, direct-user and role-user-actor counts, admin group, project added/removed/privacy. Each listed item carries change, direction (WIDENED / NARROWED / NEUTRAL / UNDETERMINED), project id, permission, subject and the attribution slot `UNKNOWN_NO_AUDIT_SOURCE`. Name, key label, style and account totals are counted as "other changes" but not listed.
2. The view is labelled with the two collection times (WHAT changed between T1 and T2, never WHO, never real time). A seeded scheme grant, role actor and group reach change are each listed with direction.
3. Basis is BASELINE when a baseline is designated, otherwise PREVIOUS_RUN (the two newest deep runs of the same context, the same pair as the drift monitor), labelled so.
4. Unchanged content with a clean comparison: empty list and the sentence "No change between T1 and T2" (never "all clear"). With notices (lost visibility, incomplete evidence) the empty list carries "no change found in what could be compared" and the notice count. NOT_COMPARABLE and NOT_AVAILABLE (with reason, including BASELINE_NOT_READABLE when the baseline run's stored chunks expired) never produce a claim.
5. Baseline is the newest run: status BASELINE_IS_NEWEST (nothing to compare yet), not "no change".
6. Paging: `limit` 1..50 (default 25), `offset` 0..5000; the engine bound (5000 items) is disclosed as truncated; counts are stated before paging.
7. Baseline designation: only a readable committed run that holds the deep datasets (listed as candidates, newest 8) can be designated. Stored minimum: sequence, run id, content hash, collection time, designation time, previous hash, own hash. No person identifier, no actor, no free text. Replay of the same request is idempotent (REPLAY); a stale `expectedSeq` is CONFLICT; at most 200 versions (HISTORY_LIMIT).
8. Acknowledgement binds to one change set: (baselineSeq, driftHash) recomputed server-side; a client hash that no longer matches is refused (CHANGE_SET_CHANGED), so only what was shown is acknowledged. The next collection that changes the set yields a different hash, so the change REAPPEARS. Acknowledgement needs a designated baseline, a COMPARED result and at least one listed item. Acknowledged sets are hidden from the actionable list by default (`includeAcknowledged:true` shows them, flagged). Reason code is one of EXPECTED_CHANGE, CHANGE_APPROVED_ELSEWHERE, ACCEPTED_RISK, NOT_PERMISSION_RELEVANT. At most 500 acknowledgements.
9. Note (privacy, complete coverage; tests `tests/runtime/ackNotePrivacyR77.test.ts`): optional, 1..200 characters, `refuseLabel` guard (no control characters, e-mail, account id, mention or pseudonym shape); a person's name cannot be detected and the panel text says so. No actor is stored with the acknowledgement, so identity erasure has nothing to erase; the note is inventoried in `FREE_TEXT_FIELDS` (USER_ENTERED, hashed, not scanned: the stored-version family is not walked by the discovery scan, stated limitation) and the entries live in the existing `POLICY_VERSION` family: covered by delete-all, export inventory, retention TTL (365 d) and recovery exactly like saved views. No new storage family or key prefix.
10. Installation isolation: storage is per installation (X11); a test shows no cross-read through the same registry with a second world.
11. Hostile input: unknown fields, non-integer, negative, oversize, wrong types, forged `driftHash`, tampered stored entry (hash mismatch) are refused with fixed codes; a tampered baseline gives BASELINE_STORE_INVALID, never a silent fallback.

## Limitations (stated in every response)
- Observation, not attribution: the Jira audit log is not read; WHO and exactly WHEN between the two collections are unknown.
- Only what the app could read: group membership, nested groups, issue-level security, app-based permissions are not evaluated.
- People appear as counts only ("count changed, not who").
- Whether a scheduled collection keeps the baseline fresh on a hosted site is UNKNOWN (hosted proof not done); collection is administrator-initiated.
- Baseline raw evidence follows raw retention (90 days): an old baseline becomes BASELINE_NOT_READABLE and must be re-designated.
- Not a certification and not an audit finding. UI panel: not included in this slice (resolver keys are reachable through the registry; gadget wiring is a follow-up).

## A10 note: privacy coverage (owner directive)
| Aspect | Behaviour |
| --- | --- |
| Storage | The note is OUTSIDE the entry's content hash, so it can be redacted in place (`note` null, `noteRedactedAtUtc` set) without breaking the hash chain. Every other field is immutable. |
| Discovery | `ft_privacyFreeText_v1` SCAN walks family `DRIFT_ACK` (the `_drift-ack` stored versions) after the governance families: field `DRIFT_ACK_NOTE`, pattern names and `ack#<seq>` only, never the text; plan row REDACTION_AVAILABLE. Pattern match only: a person's name is not detectable. |
| Output | The view returns the note only if it has no identifier shape; otherwise it is withheld (`noteState` WITHHELD_FLAGGED). No export source reads the note family (evidence packs, review report, inventory and configuration exports read runs, snapshots and named policy ids): tested by seeding a hostile note and inspecting a full owner pack and the review report. |
| Redaction | `ft_privacyFreeText_v1` REDACT (scope FLAGGED or ALL_TEXT, typed confirmation) also redacts the notes in place (response field `ackNotes`, bounded to 200 per call, idempotent, `remaining` says whether to call again). |
| Erasure | Identity erasure and closure erasure (`ft_privacyEraseConfirm_v1`): when the paged phases finish, notes containing the erased pseudonym are redacted in place (target ALL: every note). A note that names a person without any identifier shape cannot be linked to the person: class `DRIFT_ACK_NOTE_TEXT` is NOT_DETECTABLE and is reported as not assessed; use ALL_TEXT redaction. Delete-all removes the whole `_drift-ack` prefix (registry row of the stored-version family). |
| Retention | One rule, no new class: the entry lives for the stored-version family TTL (365 days, retention class GOVERNANCE_RECORDS, AUDIT3 model in `RETENTION_MODEL_R77.md` kind (a)/(b) unchanged and not duplicated). Raw run evidence behind a baseline expires first (90 days default, `ft_evidenceRetention_v1`): the baseline is then BASELINE_NOT_READABLE while acknowledgements stay readable. A redaction rewrite renews the 365-day TTL on an entry that no longer holds text, so no personal-data retention is extended. |
