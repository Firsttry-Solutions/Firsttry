# Remediation history (R74): formal, chain-anchored record of material link events

Owner decision: approve formal history; reuse REMEDIATION and VERIFICATION; no new RecordKind unless proven necessary.

## Contract analysis (schema, lifecycle, authority)

| Need | Existing contract | Verdict |
|---|---|---|
| Verified correction, recurrence after verification | VERIFICATION (DecisionService.submitVerification: human, MANAGE_REMEDIATION, fresh sufficient evidence, supersedes prior) | Sufficient. Reused unchanged; not duplicated here. |
| Link made / rejected / recurred (a Jira issue id tied to a finding) | REMEDIATION payload (strict, additionalProperties false): ownerSlot, deadline, priority, status machine, mandatory REMEDIATION_PLANNED decision ref | Insufficient as written: no issue reference, a link can precede any plan, and the status machine and plan precondition do not fit. DECISION/APPROVAL/EXCEPTION outcome enums do not fit either. |
| New RecordKind | Would touch RECORD_KINDS, id prefix, size map, key families, retention, deletion, privacy registry, erasure | Not needed: the repo already discriminates payloads inside one kind (CAMPAIGN: TEMPLATE / INSTANCE / AUDIT_EVENT). |

Conclusion: no new RecordKind. Link events are REMEDIATION records with `payloadType: TASK_LINK_EVENT` (validator `decisions/linkEventPayload.ts`, re-exported by remediationHistory, dispatched from `validateRemediationPayload`, so the shared registry used by ledger loads and actor erasure accepts and checks them). They live on their OWN lineage head (`head:remediation:<review item id>`, existing LINEAGE_HEAD family), never in the decisions item ledger, so DecisionService sequencing and `currentRemediation` are unaffected.

## Design

- Operational ledger (the remediation link family, DE-19): unchanged, current-state, bounded, mutable.
- Formal history: one record per MATERIAL event (LINKED with source EXPLICIT / AUTO_STRONG / HUMAN_CONFIRMED; LINK_REJECTED; RECURRED). Each record supersedes the previous (hash pointer chain); the head lists entries in order with a head hash and version.
- `reconcileHistory(store, item, ledger, nowMs)` derives the events the operational ledger proves, appends only those not yet anchored, in ONE conditional transaction (records + head, head version compare-and-set). Nothing missing = one head read, zero writes.
- Idempotency: record id derives from kind + key; key = sha256(item, event, issue id, discriminator) where the discriminator is the human idempotency key, the link time, or the recurrence evidence hash. Same event twice = one record.
- Recovery: ledger and history are two transactions; a crash between them is healed by the next reconcile. A lost acknowledgement after commit is UNCHANGED on retry.
- Integrity on read (`loadHistory`): head hash, every record's hash and payload, subject binding, sequence, and `verifyLineage` (no fork, no dangling pointer, no time regression). Fails closed; reconcile refuses to append to an invalid history.
- Evidence: each event carries the review item's authoritative evidence reference (snapshot id + content hash); a missing/invalid reference is refused.
- Bound: 200 records per review item (LEDGER_MAX_RECORDS); beyond it new events are refused (`HISTORY_FULL`), never truncated.

## What the hash does and does not cover

The governance record content hash covers schemaVersion, kind, recordId, idempotencyKey, createdAtUtc, supersedes and payload. It does NOT cover the actor (by design: identity must be erasable). Therefore the chain proves ordering and integrity of the stored events, NOT who confirmed or rejected. The `humanAction` flag in the payload is hashed, but the identity of the human is not. A rejection's actor is not kept in the operational ledger and is recorded as NONE; the returned audit event carries it. Tested: swapping or erasing the actor leaves every hash and the chain valid.

## Privacy, retention, deletion, export

- Stored: issue ids, source, signal codes, evidence reference, flags. Never an issue key, summary, status text or Jira text (tested). DE-19 row updated (DE-18, the exception ledger, is unrelated and unchanged).
- Retention: families REMEDIATION and LINEAGE_HEAD, audit-period class, 365 days maximum. Delete-all covers both (deletion coverage table).
- Routing: the remediation head prefix was added to GOVERNANCE_ENTITY_PREFIXES so records and head are cells of the same entity and the single transaction is real, not simulated.
- Export (R75, owner decision: authorised history is part of the existing evidence pack; customers do not assemble or redact packs by hand): see "Evidence pack" below.
- Isolation: storage is per installation; tested with two stores.

## Seam

`DiscoveryDeps.onLedger?(item, ledger)` is called from `RemediationDiscoveryService.load` (best-effort, errors swallowed). The wiring passes `(it, l) => reconcileHistory(store, it, l, clock.nowMs())`. Anchoring therefore happens on the next load of the item after the operational write (not inside the same call): bounded lag, and self-healing. Immediate anchoring would need a call after each `save`.

## Evidence pack (R75)

Where: the existing format 5 pack and paged export (`enterprise.json` gains an optional `remediationHistory` section; manifest, file set, paging, offline verifier and audit event are the existing ones; no new export framework, manifest, scope or egress; no Jira call by this code). Code: `reporting/remediationHistoryExport.ts` (pure), `infra/enterprise/remediationHistoryReader.ts` (read adapter over the public API of `history.ts` and `ledgerKey`), wired in `modules/reporting.ts` per request.

Contents: per review item (labelled "Item N") its finding id and project id, the ordered link events (type LINKED / LINK_REJECTED / RECURRED, time, source class, confidence, authority class HUMAN_ACTION or AUTOMATIC, evidence reference snapshot id + hash, recurrence observation hash), a pseudonymous issue reference, the attribution state, and references (record id + content hash) to that item's decisions (corrective decisions), remediation and VERIFICATION records (verified corrections) that are in the same pack, so the verifier resolves them.

Authority: the exporter's CURRENT authority, decided again on every open and every page (never cached, never taken from an earlier export): fresh EXPORT_EVIDENCE (denied: nothing is read, nothing is shown, the gap is UNKNOWN), VIEW_EVIDENCE (administrator: all projects) or per-project visibility (`ExporterAuthority.projects`; absent: only an administrator sees project-bearing items). A change of authority between open and page changes the plan hash and the stale plan is refused (EXPORT_PLAN_CHANGED), so a pack is never mixed.

Issue identifiers: the history stores Jira issue ids, and an id identifies a task the exporter may not be allowed to see. By default NO id, key, summary or issue content is exported. Each event carries a pseudonymous reference: a keyed hash of the issue id (per-installation secret, scoped to the run, not reversible by readers, different in every run) or, while the per-install secret provider does not exist, a pack-local ordinal ("Issue 3", first appearance order). Either way recurrence and linkage inside the pack are auditable. The real id is added to an event ONLY when `canReadIssue` (a fresh viewer-authorised read supplied by the caller; the app is never the reader) says yes for that id (at most 100 distinct checks per call, a failing check withholds). Internal record ids and content hashes of the chain are NOT exported: they cover the issue id, which is a small integer, so they could be brute-forced. The link to the chain is `sourceHeadRef` (keyed hash of the head hash, only the installation can recompute it) and `source.setRef`.

Complete internal history vs authorised export: the pack always declares `completeness: REDACTED_SUBSET`, `claimsComplete: false` and carries limitation `REMEDIATION_HISTORY_REDACTED_SUBSET`. Typed, counted gaps (always all present, zero when none; null = unknown): DELETED, EXPIRED_RETENTION (chain record gone, newest event past the 365-day class), ISSUE_ID_WITHHELD (events), OMITTED_NOT_AUTHORISED, OMITTED_PROJECT_NOT_VISIBLE, OMITTED_SIZE_LIMIT (more than 5,000 events: the remaining items), PENDING_NOT_ANCHORED (proven by the operational ledger, not on the chain yet), UNAVAILABLE (unreadable or invalid chain, or too many items to scan: never a partial count). The subset has its own integrity: `contentSha256` over exactly what it contains (plus the pack's enterprise hash). The bundled verifier (fields REMEDIATION_HISTORY_SUBSET verified, REMEDIATION_HISTORY_COMPLETENESS not verified) recomputes the digest, requires the subset declaration, the fixed gap list, contiguous sequences, ordering, no restricted field, no undeclared issue id, and resolves the record references.

Attribution: people appear only as the pack's own labels ("Actor N"); an automatic event as SYSTEM; a human action with no recorded actor as ERASED_OR_UNRECORDED (the store cannot tell an erased actor from one never recorded). The stored pseudonym never leaves.

What the pack still does NOT contain or prove: the complete history; Jira issue content; who confirmed or rejected (the hash does not cover the actor); deleted histories (no tombstone exists, so DELETED is never produced today); that no other events exist. Anchoring lag (above) can leave events pending.
