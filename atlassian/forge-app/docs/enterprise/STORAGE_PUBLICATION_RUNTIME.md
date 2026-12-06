# Storage, publication, retention and deletion runtime (R66 Integration A)

Status: IMPLEMENTED and LOCAL_PROVEN over the harness doubles (tests in `tests/domain/enterprise/runtimeA/`). Nothing is HOSTED_PROVEN. No deployment, no Jira call.

## Chain registration ordering (publication.ts steps 4 to 6 over the real chain)
1. run manifest written and re-read; every dataset manifest re-verified against the stored chunks;
2. `createChainPort().register`: lookup by (snapshotKey, payload hash); if found, repair a missing head and return it; else `appendToChain(..., {kind:'RUN_MANIFEST'})`: create-only entry `ft:chain:v2:e:<index>`, then head `ft:chain:v2:head`;
3. commit marker: the job record overwritten as COMMITTED, carrying the registration (including `appendedUtc`).

## What an interruption leaves (all detectable and recoverable)
| Killed after | State | Detected by | Recovery |
|---|---|---|---|
| before the entry | DRAFT job, data keys | `readPublicationState` DRAFT_INCOMPLETE/DATA_COMPLETE, orphan analysis | same publishRun, or `reconcileDrafts` |
| entry written, head not | chain INCOMPLETE_APPEND_RECOVERABLE | hashChain reconcile; `reconcileChainRegistrations` REGISTERED_PENDING_COMMIT | next `register`/resume repairs the head, no second entry |
| entry and head, marker not | REGISTERED_PENDING_COMMIT | `reconcileChainRegistrations` | resume re-uses the entry and commits |
Residual states (cannot be undone, because the chain is append-only): an entry whose job is later abandoned (ABANDONED_AFTER_REGISTRATION, explained by the abandonment record); a DUPLICATE entry when two registrants pass the lookup before either appends (the lowest index is the canonical registration every reader returns). Registration idempotency holds within the 90-day chain retention.

## Chain anchor (P07)
Chain entries expire 90 days after append; manifests and job records live up to 365 days. The committed job record retains the registration (index, chain hash, previous hash, payload hash, key, append time): the manifest's chain anchor. `verifyRunAnchor` states: ANCHOR_VERIFIED, ANCHOR_EXPIRED (entry gone and retention provably passed), ANCHOR_TAMPERED (contradiction, or entry missing before retention passed), ANCHOR_UNVERIFIABLE (entry missing, no append time, not provably expired, or manifest not stored), ANCHOR_NOT_RECORDED. Wording: `ANCHOR_STATE_TEXT`; it never claims independent verification after expiry.

## Deletion tool
`ft_deleteSnapshots_v1` keeps PREVIEW/CONFIRM/CONTINUE and its legacy responses. When enterprise data exists, one extra stage deletes it after the legacy keys: authorisation = run ids (never a key list), keys re-derived from storage each invocation, at most 100 per invocation, resumable; more than 200 runs = TRANCHE (`TRANCHE_DELETED`, `moreCollections`). PROVEN only when a per-family listing finds nothing left and entity listing is available. Collection and publication are refused while the job record exists. Legacy single-value snapshots and chain entries stay with the legacy path.

## Known limits
Entity-index listing (`by-phase-updated`) is UNVERIFIED on the platform. Fence check-to-write window is the kvPort.ts limitation. A delete-all leaves no tombstone (PROVEN means nothing left); run-scoped deletion writes a count-only tombstone first.
