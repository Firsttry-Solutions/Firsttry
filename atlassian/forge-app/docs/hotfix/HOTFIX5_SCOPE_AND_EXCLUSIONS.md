# Hotfix5 scope and exclusions (r77)

Base: 9c9a196b1ba3f104f8e6ec87de0b5a030268acd7 (Hotfix4). Branch: dev/r77-hotfix5-storage-keys.

## Included
1. refreshNow storage keys: `t/<hash>/snapshots/...` replaced by `ft:collect:v1:<hash16>:snapshots:...` (matches the documented Forge KVS key regex; no `/`). Behaviour preserved (same fields, same count/latest semantics).
2. Delete-all coverage of the new prefix (family COLLECTION_SNAPSHOTS) and a safe, direct-read-only probe of historical slash keys. No prefix query and no blind delete of `t/`. When completeness for historical keys cannot be established the outcome is DELETED_IDENTIFIED with reasonCode LEGACY_SLASH_KEYS_NOT_VERIFIABLE, never PROVEN.
3. Writer inventory (markdown plus JSON) enforced by a test that fails on any new storage call site; test KVS adapter enforces the documented key contract (key regex and length, value size, depth).
4. Immediate logging fixes only:
   - raw tenantKey (or raw prefix) in logs replaced by a keyed pseudonymous `tenantRef` (installation.ts, getStatusSnapshot.ts, statusStorage.ts, ensureFirstSnapshot.ts, collectSnapshotCore.ts, refreshNow.ts);
   - tokenRef/storedRef (token and administrator-binding hash prefixes) removed from delete-all logs;
   - the lifecyclePanel fallback that returned a raw tenant-key prefix labelled as a hash now returns a constant;
   - ft_uiLogRelay_v1: strict schema (closed marker list, hex sha, request-id pattern); `extra` and all free text are discarded and never logged; invalid payloads are logged as a reason code only; the resolver still always returns `{ok:true}` so the UI is unaffected.

## Excluded from dev/r77-logging-monitoring-remediation (dbe75492) and why
- The general safeLog framework and its roll-out across about 90 files: large surface, not needed to stop the identified leaks; excluded to keep the hotfix reviewable.
- Changing ft_uiLogRelay_v1 to administrator-only: a permission change that could break the deployed UI; the schema restriction removes the free-text risk without it.
- Wholesale renaming of every tenantHashPrefix label in gadget-resolver.ts: those values are hashes (not raw), only the label is imprecise; no data exposure.
- Monitoring and webhook logging changes: unrelated to the storage-key defect.

## Added in the corrective pass (branch dev/r77-hotfix5-corrected)
- Legacy monitoring configuration: `phase2.config.webhooks` and `phase2.config.allowedDomains` are the family MONITORING_CONFIG (exact keys) of the delete-all engine; the resolvers `getMonitoringConfig` / `saveMonitoringConfig` and `resolvers/phase2_config.ts` are removed from the shipped runtime, so nothing shipped can recreate them. A secure replacement is a separate work item (not built here).
- Collection and deletion are mutually exclusive through the existing ftlock lease: `refreshNow` takes the lease, is refused while a deletion step runs or a deletion job is open, and releases the lease in every path; delete-all already took the same lease.
- Structured failure outcomes (`shared/outcome.ts`) replace ad hoc catch blocks in the deletion chain, the collection error persistence and the lock; a rejected batch is now a recorded PARTIAL instead of an exception. See HOTFIX5_AUDIT_INTEGRITY_ANALYSIS.md.

## Known findings not fixed here
- Some identifiers are CONDITIONAL (see the inventory).
- Residual crash window: historical slash keys written by Hotfix4 builds between probe and delete cannot be enumerated; disclosed in the inventory.
