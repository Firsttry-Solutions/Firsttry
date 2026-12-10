# R77 WS1: access, history and governance reach (evidence file)

Scope: the unreleased candidate tree. Every claim below is LOCAL_PROVEN (simulated platform context, synthetic actors) and carries the label LOCALLY_REACHABLE. Nothing here is hosted-verified. Flags are unchanged (all default OFF); person-attributed writes stay refused while IDENTITY_PERSISTENCE is OFF.

| Claim | Evidence (test) | Limit |
|---|---|---|
| D07/D08: the changes panel shows disabled, licence, unauthorised, stale, partial, ready and error states, and the baseline and acknowledge writes need a second confirmation | tests/domain/enterprise/changes/changesPanel.dom.test.ts (jsdom) | Module is not mounted in the gadget shell (WS5 owns main.ts). The note is not scanned for personal names; the panel says so. |
| G11/P10: a hash-linked ledger of SEAL, ATTEST and REJECT entries bound to the run content hash (the value the format 5 pack carries as run.contentHash) and to the policy content hash; a seal records the run anchor state | tests/domain/enterprise/attestation/ledger.test.ts, tests/runtime/acceptance/43_attestation_ledger_ws1.test.ts | Tamper-evident only: unsigned. The export is a companion document, not a file inside the pack, and the pack verifier is unchanged. |
| Separation of duties: the sealer cannot attest or reject (central hook, domain planner, and structurally on verify: the commitments must differ) | same tests, including a forged entry with every hash recomputed | Two Jira accounts of one person are not detected. |
| Privacy: no pseudonym or account id is stored in the ledger; a per-seal salted commitment is hashed; the nonce sits outside the hash and can be removed (unattributeActor) | 43 acceptance, stored-value assertions | unattributeActor is not wired into the identity erasure service. |
| Tamper: an edited, removed, re-keyed or forged entry makes the ledger LEDGER_INVALID; writes refuse; an unreadable store is never exported as an empty verifying ledger | 43 acceptance | |
| Stale evidence and policy: an attestation of a run whose evidence expired, or under a changed policy selection, is refused; a new seal binds the new policy | 43 acceptance | |
| Storage: the ledger lives under POLICY_VERSION id `_review-attestation` (no new key family); delete-all removes the family | tests/domain/enterprise/deletionCoverageFamiliesWs1.test.ts, tests/runtime/deletionAllStoresR76g.test.ts | Hosted delete-all not run. |
| P06: every key family has a pinned deletion decision; a new family or new source key space without one fails; detectors are shown not to be vacuous | tests/domain/enterprise/deletionCoverageFamiliesWs1.test.ts | |
| G20: the real auditor UI module against the real registry with synthetic actors: grant, read-only workspace, no write control, no scope sent, revoke closes it | tests/runtime/acceptance/44_auditor_ui_path_ws1.test.ts | |
| XP07/F06: group membership and nested groups stay UNKNOWN; the group lens answers what a named group can reach, never who is in it | tests/runtime/acceptance/45_unknown_lenses_ws1.test.ts | |
| S04/C13: the 429 helper is wired (collection runtime and remediation construct the governor, which parses Retry-After) | tests/domain/enterprise/lane2/quotaGovernor.test.ts, tests/runtime/acceptance/01_collection.test.ts | Real Jira quota behaviour is an assumption. |
