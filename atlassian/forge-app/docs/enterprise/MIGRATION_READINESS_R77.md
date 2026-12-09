# Migration readiness, dry-run plan and id remap (R77: B12 XP12, B13 XP13, B16 XP16)

Status: implemented on `dev/r77-feat-migration`, flag `ENTERPRISE_MIGRATION_READINESS` default OFF. Document based, read only, zero Jira calls, zero stored keys, no new scope.

## Acceptance criteria (written before the code)

Inputs: two inventory export files (`ft.inventory-export@1`, from `ft_exportInventorySnapshot_v1`), `source` and `target`, each passed through the existing `verifyDocument` (record hash, list hashes, file hash, 4 MiB cap). An unverified file is never compared.

| ID | Criterion |
|---|---|
| M1 | Flag absent or not exactly `ON`: every key answers `status: DISABLED, reason: FLAG_OFF`; nothing is read or computed. |
| M2 | Malformed, tampered, oversize, wrong-schema or non-object input, unknown request fields, identical source and target: refused with a code (`REQUEST_INVALID`, `DOCUMENT_INVALID:<code>`, `SOURCE_AND_TARGET_IDENTICAL`); never a partial report. |
| M3 | Readiness (B12): per dataset (fields, trashed fields, group catalogue, issue types, permission schemes) counts per side, matched, conflicts (type/custom/subtask differ), ambiguous (duplicate normalised name on a side), only-in-source, only-in-target. A dataset not COMPLETE on a side is `NOT_COMPARABLE` with its reason, never inferred. |
| M4 | Coverage disclosure on every response: per side per dataset state, export time and version, the datasets the app cannot read (workflows, schemes, screens, contexts, membership, seats, user activity: `UNKNOWN`), and a statement that this is NOT equivalent to the Jira Cloud Migration Assistant (JCMA behaviour is unverified) and cannot detect failures inside Atlassian's migration. Overall status is `NOT_ASSESSABLE`, `ATTENTION_NEEDED` or `NO_GAPS_IN_COMPARED_DATASETS`; the word "ready" is never produced, because UNKNOWN datasets always remain. |
| M5 | Mapping suggestions are by name only, labelled `NAME_EXACT` or `NAME_NORMALISED`, always `NOT_EQUIVALENT_UNTIL_MAPPED`. Ids are per site and never matched. |
| M6 | Plan (B13): dry run, `execution: NONE`, `writePort: ABSENT`, items for source-only objects (create or map in target), conflicts (resolve) and ambiguous names (disambiguate), each with risk (LOW/MEDIUM/HIGH) and reason, what the inventory does not hold, rollback note (none provided, not verified), overall risk, `planHash`. Reuses the constants of the existing `changePlan.ts` (`EXECUTION_STATEMENT`, `UNKNOWN_EVERYWHERE`). Output items capped per plan with the omitted count stated; never silently trimmed. |
| M7 | Id remap (B16): table `sourceId -> targetId` only for one-to-one, non-conflicting name matches; ambiguous, conflicting and unmapped ids are listed (capped, counts exact) and never guessed; optional `lookup {dataset, ids<=100}` returns MAPPED / AMBIGUOUS / CONFLICT / UNMAPPED / UNKNOWN_ID per id. `remapHash` binds the table. Statement: a candidate table, not an equivalence; apply only after review. |
| M8 | Personal data: only `i`, `n`, `t`, `c`, `s`, `p` of list items are projected; names are control-character stripped and cut to 256; account fields in a crafted document never appear in output; accounts are not compared. |
| M9 | Installation isolation: result depends only on the two documents in the request; nothing is read from or written to storage, so another installation's data cannot enter. |
| M10 | Registration: three keys (`ft_getMigrationReadiness_v1`, `ft_getMigrationPlan_v1`, `ft_getMigrationIdRemap_v1`) ADMIN / VIEW_EVIDENCE, lapse class `EVIDENCE_VERIFICATION` (same as `ft_compareInventoryDocument_v1`), audit class ROUTINE_READ (not persisted), caller classification READ_NEEDED (no gadget screen in this slice), counts and generated docs updated. |
| M11 | No new storage key: registry, erasure, export, cost and retention inventories unchanged (strict write guard stays green). |

## Reuse audit

- Reused unchanged: `verifyDocument`, `ExportLists`, `UNAVAILABLE_SOURCES`, `EXECUTION_STATEMENT`, `UNKNOWN_EVERYWHERE`, `canonicalJson/contentHashOf`, `ReviewDisplay` shape, module registry pattern (as `accessIntelligence`).
- Already present on candidate8 and NOT replaced: `compareDocuments` (one file against this site's newest stored version, name candidates only) and `ft_planChange_v1` (single-target dry run). The new work compares two files, adds conflicts, ambiguity, remap and a multi-object plan.
- `governedChangePlan.ts` (origin/dev/r77-scopes cbe6794d): consumes a same-site `InventoryDiff` and is an RESTORE/REVERT/CLEAN_UP model; not applicable to cross-site migration, not cherry-picked. Its pattern (`mode DRY_RUN`, `execution NONE`, `writePort ABSENT`, `planHash`, explicit not-held list, blast cap, refusal never trimming) is followed. No dependency on unmerged code.
- Semantic diff on `dev/r77-inventory`: not used, no dependency.

## Limits (stated, not hidden)

- Hosted: the Forge resolver invocation payload limit for two documents of up to 4 MiB each is UNVERIFIED; the key refuses before work above the existing per-file cap, hosted proof is required for the real ceiling.
- Names only: renamed objects appear as source-only plus target-only. Contexts, options, screens, workflows, schemes content, project keys and users are not in the files and are UNKNOWN.
- Not JCMA, not a migration, not a backup; the app executes nothing.
