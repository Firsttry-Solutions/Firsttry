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
- Export: not included in the evidence pack (the pack reads the decisions item ledger, which does not contain these records). Adding it is a separate decision.
- Isolation: storage is per installation; tested with two stores.

## Seam

`DiscoveryDeps.onLedger?(item, ledger)` is called from `RemediationDiscoveryService.load` (best-effort, errors swallowed). The wiring passes `(it, l) => reconcileHistory(store, it, l, clock.nowMs())`. Anchoring therefore happens on the next load of the item after the operational write (not inside the same call): bounded lag, and self-healing. Immediate anchoring would need a call after each `save`.
