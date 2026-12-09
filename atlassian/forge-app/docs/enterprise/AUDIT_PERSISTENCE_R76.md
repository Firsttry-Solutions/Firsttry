# Persistent audit evidence (R76 AUDITLOG, contract C1 / C6.3 / C6.7 / C6.8)

Status labels: IMPLEMENTED and LOCALLY_REACHABLE only (unit, integration and hostile tests against the in-memory governance store). No HOSTED, PRODUCTION or CUSTOMER claim.

## 1. Investigation: what exists, and why it is not the audit trail

| Existing mechanism | What it is | Satisfies? |
|---|---|---|
| `[FT_ENTERPRISE_AUDIT]` console markers (decisions, policy, remediation, inventory, privacy, auditorGuard, ...) | Log lines emitted AFTER an operation. Platform log retention, not queryable by the app, no chain, no idempotency, lost if the invocation dies. | No (stays as a log; the persisted record is the authority, C1.7). |
| `AuditEvent` (sharedContracts) | Shape only. Carries an `actor` ActorRef (identity in the event). | Reused as the vocabulary; the persisted record separates the actor. |
| Governance records (DECISION, APPROVAL, EXCEPTION, ...) | The decisions themselves, lineage-chained (`supersedes`), actor outside the content hash. | They are the domain records, not an audit trail of ALL material operations (policy change, role change, delegation use, privacy ops, denials) and they have no per-installation sequence, no omission detection, and they are retained per run. |
| Remediation history (`HISTORY_PAGE`/`HISTORY_INDEX`, `REMEDIATION` chain) | Per-review-item event chain with a transactional head. | Closest pattern (head CAS + create-only events). Scoped to one review item: no installation-wide sequence, wrong event vocabulary. Pattern reused, family not. |
| Hash chain (`chainAdapter`, 90-day entries) | Snapshot/run-manifest anchors; entries expire at 90 days. | No: wrong retention, one payload kind. |
| `exportSource` / `governanceReaders` `audit` input | Pack input `audit.events` is a hard-coded `[]`; `governanceReaders.audit` synthesises `<KIND>_RECORDED` rows from governance records. | Never a persisted trail; `totalInPeriod: null, truncated: false` would read as a complete empty trail. Replaced (section 5). |
| `ActorLink` (`actlink:`) | Erasable `{recordId, actorRef, nonce}` with no integrity binding. | Pattern reused; the binding C6.3 requires is added in `auditAttribution.ts`. |

Decision: a NEW family `AUDIT_EVENT` (prefix `ft:gov:v1:aud:`), NOT a new `RecordKind`. A RecordKind would inherit supersession lineage, per-kind payload validators, the erasure kind loop and campaign semantics that an append-only installation sequence does not use. The family lives in the `ftgov` entity (conditional transactions), reusing `GovernanceStore`, `canonical.ts` hashing, the `chainHashOf` formula, `ActorRef` shapes and the existing deletion/retention/erasure registries.

## 2. Record design

Keys (all under `ft:gov:v1:aud:`): `e:<seq,10 digits>` event; `o:<eventId>` idempotency marker `{seq}`; `h` head; `l:<eventId>` erasable attribution link; `p:<eventId>` pending (outbox) intent.

* Installation isolation: storage is per installation (X11); the hashed body also carries `scope` = sha256 of the server-context tenant id, so an entry copied from another installation fails verification.
* Idempotency: `eventId = aud_<32 hex of sha256(class|kind|operationId)>`, deterministic from the operation id. Append checks the marker; the event, marker and head are written in ONE conditional transaction (event and marker create-only, head compare-and-set), so a replay or a concurrent duplicate yields REPLAY, never a second event.
* Chain: `entryHash = sha256(canonical({previousHash, snapshotPayload: body}))` (same formula as `chainHashOf`), body = `{schema:'ft.audit@1', scope, seq, eventId, occurredAtUtc, class, kind, outcome, subjectRef, reasonCode}`. No actor, pseudonym, display name or person ref is ever in the body (a scan refuses identifier shapes). Head = `{seq, headHash, firstSeq, baseHash, firstAtUtc, truncated, retainedMax}`.
* Verification (`verifyAuditChain`): recomputes every hash, predecessor link and sequence continuity from `baseHash` (so a retention-truncated trail still verifies), detects tamper, reorder, omission (gap), duplicate, truncation not declared by the head, and wrong installation scope. Attribution is verified separately (below).
* Retention: storage TTL 365 days (family class AUDIT_PERIOD_MAX_365D) and a hard cap `AUDIT_MAX_RECORDS = 5000` events (about 1.2 MB at ~230 B by the original estimate; MEASURED 588 B per event in AUDIT3). Both limits are now customer-configurable within bounds and the effective retention is computed, never stated as 365 days. The maintenance step trims the oldest beyond the cap in bounded batches, advancing `firstSeq`/`baseHash`, and sets `truncated: true` permanently. The reader reports `truncatedByRetention`.
* Coverage statement: `{firstRecordAtUtc, coverageStartKind: 'FROM_INCEPTION'|'FROM_FEATURE_ENABLE', historicalGap, truncatedByRetention, totalKnown, total}`. The head records the first append time; `FROM_FEATURE_ENABLE` with `historicalGap: true` is declared for every installation because nothing before this feature was persisted (never fabricated). An empty page with no head is `complete: false` (no events recorded; says nothing about earlier operations).

## 3. Erasure-compatible attribution (C1.2, C6.3)

`l:<eventId>` = `{eventId, actorRef, nonce, binding}` outside the hash. `binding = HMAC(installSecret, 'ft-audattr:v1' | scopeDigest | eventId | entryHash | purpose)` through an `AttributionBinder` port (infra supplies the per-installation secret). Verification recomputes the binding from the stored entry hash: a substituted actorRef, a link copied to another event (different eventId/entryHash), a link from another installation (scope) or a wrong purpose gives `UNVERIFIED` (never trusted silently). There is no per-subject key stored; the binding key is the installation secret, so erasing a subject means deleting the link (and the binding value with it). Erasure replaces the link with a non-identifying tombstone `{eventId, erased:true}`; links are written create-only, so a retry, queued event or reconciliation cannot resurrect an erased identity. Erasing attribution emits exactly one non-identifying event (`AUDIT_ATTRIBUTION_ERASED`, counts only; subject = none) and leaves the record hash and chain valid. IDENT2's own primitive was not on origin when this was written; this module is self-contained and IDENT2 can adopt `auditAttribution.ts` (shared edit announced in the report).

## 4. Mandatory-class failure (C1.4, C6.7)

Mechanism for MANDATORY: **intent-first outbox** (`withMandatoryAudit`). (1) write pending intent `p:<eventId>` (operation id, class, kind, subjectRef, attribution if any); if this write fails the operation is REFUSED before any mutation (`AUDIT_UNAVAILABLE`, fail closed). (2) mutate. (3) append the event and delete the intent. If (3) fails, the caller receives the explicit outcome `COMPLETED_AUDIT_PENDING` with `nextAction`, never a plain success. (4) The existing pump step `H.reconcileRemediationHistory` (same FREE_FLOOR capability, no new step, no new scheduler) also calls `AuditStore.reconcile`: an intent whose event exists is cleared; an intent older than the 15-minute grace window with no event is recorded with outcome `INTERRUPTED` and reason `COMPLETION_UNKNOWN` (after a crash the completion is not knowable: truthful, never claimed as success) and cleared; the trail is trimmed to its cap. A clean refusal (handler `ok:false`) changed nothing: no event, the intent is cleared. A THROWING handler records FAILED. BEST_EFFORT: append after the operation; a failure is counted, not surfaced as failure. No recursion: append, read, reconcile and the maintenance step emit no audit events, only counters.

### Call sites (single hook)
`registry.ts runWithMandatoryAudit` wraps the keys in `auditedKeys.ts MANDATORY_AUDIT_KEYS` (decision, approval, verification, remediation save, exception create/renew/revoke, policy version/selection/verification policy/upgrade accept+decline, role grant/revoke, auditor grant change and export open (delegation use), consent change, erasure request, evidence deletion request). operationId = the request idempotency key or the invocation id. Privacy operations are recorded unattributed so an erasure cannot re-create the identity it erases. R76 AUDIT3 supersedes this list: every operation is classified in `AUDIT_COVERAGE_POLICY_R76.md` (machine-checked); the remaining MANDATORY operations, BEST_EFFORT operations, the legacy resolvers and the scheduled system mutations are wired through the same hook (the legacy delete-all is MANDATORY by signed deletion receipt, by design); retention is configurable and its effective value computed (`AUDIT_RETENTION_ECONOMICS_R76.md`). A pending audit is returned as `{ok:false, code:'COMPLETED_AUDIT_PENDING', completed:true}`.

## 5. Reader and pack input

`AuditReader.page({cursor, limit, fromUtc?, toUtc?})` returns records (eventId, seq, class, kind, outcome, subjectRef, reasonCode, occurredAtUtc, entryHash, previousHash, attribution state) and the coverage statement. `auditExcerptInput(reader, period)` returns the existing `AuditExcerptInput` shape (+ `coverage`) for `exportSource`/`governanceReaders`, replacing the hard-coded empty excerpt; actors are `NO_ACTOR` in the excerpt (labels come from a verified link only if the exporter is allowed, none by default). PACKINTEG consumes `coverage` and `pending` counts in the manifest.

## 6. Inventories (C6.8)

Registered in: storageKeys (family + builders), `GOVERNANCE_ENTITY_PREFIXES`, deletion (delete-all via `STORAGE_REGISTRY` family rows; per-installation by prefix), retention (`RETENTION_POLICY.AUDIT_EVENTS`, class map), `PLANNER_COVERAGE`, identity-erasure scrub/scan (audit attribution links), export inventory and operating cost (`familyInventories.ts`: `ERASURE_INVENTORY`, `EXPORT_INVENTORY`, `OPERATING_COST_INVENTORY`; per event 3 cell writes (event, marker, head CAS), 4 with an attribution link, mandatory +1 intent write +1 delete, measured by `tests/runtime/auditPersistenceR76.test.ts`; idle pump +1 query +1 entity read, `operating_cost_pump.json` regenerated; other families are NOT MEASURED (null), not estimated). A single test enumerates every `KEY_FAMILIES` id and fails if any is missing from any inventory.

## 7. Licence lapse

Reading, verifying and exporting stored audit records are free-floor (no entitlement check in `AuditReader`). Recording is part of the operation that is being performed: a lapsed installation can still revoke/reduce/withdraw, and those operations are audited. Reconciliation is essential maintenance (free floor).

## 8. Limitations

No hosted proof; head is a single hot key per installation (CAS retries bounded, conflict surfaces as AUDIT_PENDING, not data loss); a crashed mandatory operation records completion UNKNOWN; per-call-site wiring covers the sites listed in the delivery report only; events before this feature are not recoverable (declared as `historicalGap`).
