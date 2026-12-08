# Hosted persistence and complete-deletion test plan (R74; NOT executed)

Status: plan only. Authorised environment: Forge STAGING with a synthetic test site. Needs exact-SHA owner approval naming environment, SHA, site and product. No production deploy, billing, scope, manifest or spend change. Facts about what deletion covers today: see PRIVACY_ASSESSMENT_ENTERPRISE.md (DE-18, DE-19) and tests/runtime/governanceDeletionR74.test.ts.

## What is being proven
1. Which key families and entity cells the shipped app really persists on a hosted install (versus unit-test doubles).
2. That the shipped tool (`ft_deleteSnapshots_v1`, PREVIEW -> CONFIRM -> CONTINUE) leaves nothing behind, including `ftgov` entity cells with prefix `ft:gov:v1:rdl:` (known gap, expected to FAIL until the prefix is added to GOVERNANCE_ENTITY_PREFIXES) and `ft:gov:v1:exl:` (no runtime writer; expected to be empty).

## Preconditions
Frozen SHA built to staging; `forge lint` zero errors; function logging on; synthetic site only; record `forge install --list` and the manifest fingerprint. Licence state: use `forge install --license active` only if the owner approves it (see LICENCE_NONPROD_VALIDATION_PLAN.md).

## Procedure (record CLI output, timestamp, SHA for every step)
1. Baseline inventory: from an admin session run the legacy inventory/status resolvers and note the stored-evidence counters; run PREVIEW only and expect "nothing to delete" (or record the existing counts).
2. Generate data through the real UI paths only: a collection run; a published run; create a campaign and review item; record a decision/approval/exception as an admin; open the remediation panel on a review item and link a Jira issue (this is the only path that writes `rdl:`); trigger an export.
3. Enumerate what was actually persisted. Forge has no key browser for the customer site, so use ONE approved method: (a) a temporary diagnostic build of the same SHA is NOT allowed; (b) use the shipped PREVIEW output (`enterprise.runCount`, `keyCount`) and function logs of key-family counts (family ids and counts only, never values); (c) `forge storage`/entity query tooling only if the owner confirms it is available for staging. Record per family: present or absent, and for `ftgov` the `family` attribute values seen (DECISION, APPROVAL, EXCEPTION, REMEDIATION, VERIFICATION, REMEDIATION_LINK, lineage heads).
4. PREVIEW: record counts, the confirmation token expiry, and that `completeness` is not claimed yet.
5. Negative checks before CONFIRM: wrong typed confirmation is refused; a non-admin is refused; data change between PREVIEW and CONFIRM gives CONFIRMATION_STALE and deletes nothing.
6. CONFIRM with typed `DELETE`, then CONTINUE until status is not IN_PROGRESS; record every response. Expect `DELETED` and `completeness: PROVEN` only if a per-family listing finds nothing.
7. Independent verification AFTER deletion (not the tool's own proof): repeat the enumeration of step 3 and require zero keys for every family prefix in `KEY_FAMILIES`, zero `ftgov` cells (any family), zero `ftjob` entities, `ftlock` and control/flags records removed or recreated empty as documented, the per-install secret erased, legacy `ft:snapshot:*` and `ft:chain:*` keys gone. Any survivor is a finding; the `rdl:` cell is expected to survive today, which would make the tool's PROVEN claim incomplete for that family (a correctness finding to report, not to hide).
8. Post-deletion behaviour: the app opens, collection works again, nothing resurrects deleted records, the audit trail of the deletion itself is as documented (TM-R03: it cannot append to what it deletes).
9. Uninstall the test install; confirm storage is gone with the install.

## Pass criteria
Every family and entity cell present in step 3 is absent in step 7, or each survivor is recorded as a defect with its key prefix, entity name and count (no values). Until all pass, public text may say only: the shipped tool deletes the registered KVS families and governance entity prefixes listed in DELETION_COVERAGE and was proven with test doubles; it may NOT say "all stored evidence is deleted" for the remediation link ledger, nor that it was proven on a hosted install.

## Safety
Staging only; synthetic data; no customer data; no secrets or identifiers in logs; no code change during the run; stop and report on any unexpected write outside the plan.
