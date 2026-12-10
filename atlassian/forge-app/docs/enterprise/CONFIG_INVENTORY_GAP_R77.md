# Configuration inventory and comparison: duplicate check and gap (R77 slice CFG-CMP)

Evidence class of this slice: **BRANCH_PROVEN** (unit and runtime-harness tests on `dev/r77-feat-config-inventory`). Not customer-reachable: the new key has no gadget screen, the flag is OFF by default, and nothing is hosted-verified. No competitor statement below is a claim that a competitor lacks anything; competitor rows are taken only from `COMPETITOR_COVERAGE_R76.md` as recorded there.

## Step 1: what already exists (read at base ff719562, 2026-12-10)

| Area | Existing primitive (source) | State words |
|---|---|---|
| Point-in-time inventory | `ft_collectInventory_v1`, `ft_getInventorySnapshot_v1`, `ft_listInventorySnapshots_v1` (`resolvers/enterprise/modules/inventory.ts`, `domain/enterprise/inventory/inventory.ts`): hash-linked versions, resumable, chunked | per section COMPLETE / PARTIAL / UNKNOWN / not read |
| Two-snapshot comparison | `ft_diffInventory_v1` + `diffView.ts` (bounded, paged, RENAMED, POSSIBLE_RECREATION), `ft_getBeforeAfter_v1` | NOT_COMPARABLE for an incomplete side |
| Drift | `ft_getDriftMonitor_v1` (existing drift engine over the two newest deep runs) | partial; no scheduled grant drift |
| Documentation, search, export | `ft_getConfigDocumentation_v1`, `ft_searchInventory_v1`, `ft_exportInventorySnapshot_v1`, `ft_verifyInventoryDocument_v1`, `ft_getReviewReport_v1` | OBSERVED / PARTIAL / UNKNOWN |
| Cross-site comparison | `ft_compareInventoryDocument_v1`, `ft_getMigrationReadiness_v1`, `ft_getMigrationPlan_v1`, `ft_getMigrationIdRemap_v1` (flag `ENTERPRISE_MIGRATION_READINESS`), names only | NOT_EQUIVALENT_UNTIL_MAPPED |
| Dependency, health, sharing, change plan | `ft_getDependencyImpact_v1`, `ft_getHealthQueue_v1`, `ft_getSharingInventory_v1`, `ft_planChange_v1` (dry run, no write) | |
| Scope-gated datasets | `ft_collectExtendedDatasets_v1`, `ft_getExtendedCoverage_v1` (flag `ENTERPRISE_EXTENDED_DATASETS`, default OFF): workflows, workflow schemes, issue type schemes, screens, screen schemes, field contexts, notification schemes, licence roles, group member counts, audit summary; coverage COMPLETE / PARTIAL / NOT_PERMITTED / UNKNOWN / DISABLED | needs scopes the shipped manifest does not hold |
| Onboarding, disclosure, support | `ft_getCollectionPreflight_v1`, `ft_getFirstRunGuide_v1`, `ft_getAppDisclosure_v1`, `ft_getSupportDetails_v1` | |

## Mapping of requirements and pain points

| ID | Need | Existing | Missing before this slice | After this slice |
|---|---|---|---|---|
| XP01 | Inventory and documentation | core lists (fields, groups, issue types, schemes, accounts): LOCAL_PROVEN | Workflows etc. are collected only by the flag-gated, scope-needing extended collector; no scope is added here | unchanged (NEEDS_NEW_SCOPE stays) |
| XP02 | Snapshots and semantic comparison | core lists: complete | **Extended datasets keep only the latest record (`xds:<id>`): no previous capture, so no comparison of workflows, schemes, screens, contexts, licence roles or group counts** | previous-versus-current comparison with coverage states (flag `ENTERPRISE_CONFIG_COMPARISON`) |
| XP03 | Scheduled drift | on-demand drift, opt-in scheduler | scheduled inventory, app-identity deep reads: hosted question | not addressed |
| XP04, XP06 | Dependency, duplicate/unused | partial (see matrix) | extended datasets cannot be diffed | comparison feeds later work; no duplicate claim added |
| XP12, XP16 | Migration, cross-environment | name-only readiness from two files | live cross-site, identity mapping: owner approval | not addressed |
| XP15 | Backup and recovery | portable file, integrity check; not a backup | restore needs write scope | not addressed |
| P01 | Which permission is required | preflight, first-run guide | | not addressed |
| P02 | Migration fails | XP12 readiness | JCMA behaviour unverified | not addressed |
| P04 | Snapshot data cannot leave Jira | export (format 5, inventory file) | extended datasets not in the file | not addressed (comparison is in-app JSON/display only) |
| P05 | Manual documentation | config documentation | | not addressed |
| P06 | Fear of losing configuration; want history | versions, diff, export | history of extended datasets | **change history of extended datasets (not a backup, no restore)** |
| P08 | Duplicate/unused clutter | partial | | not addressed |
| P07, P09 | Access evidence, licence cost | partial / counts | | not addressed |
| P03, P10, P11, P12, P13, PP-UPG-1 | reliability, DC-only, support, evaluation, Forge upgrade | see `COMPETITOR_COVERAGE_R76.md` | | not addressed |

## Step 2: the only missing slice implemented

Extension of the existing extended-dataset record, no new engine, no new storage family, no new scope, no egress, no Jira write:

- `domain/enterprise/inventory/extendedComparison.ts` (pure): compares two captures of one dataset using the existing `CoverageState` vocabulary and `ReviewDisplay` shape.
- `ft_compareExtendedDatasets_v1` (ADMIN, VIEW_EVIDENCE, lapse class EVIDENCE_ACCESS, routine read) in the existing extended-datasets module: reads `xds:<id>` and `xds:<id>.prev` of the invoking installation only (same key family EXTENDED_DATASET, so retention, erasure and export inventories already cover it).
- Rotation in `ft_collectExtendedDatasets_v1`: the record being replaced becomes `.prev` only when it holds data (COMPLETE or PARTIAL), so a denied run never destroys the last usable baseline. Written only while the flag is ON.
- Flag `ENTERPRISE_CONFIG_COMPARISON` exactly `ON` (default OFF; `deps.configComparisonEnabled`). OFF: the key answers `DISABLED / FLAG_OFF`, nothing is read and no previous capture is kept.

Rules (tests): compared only when both sides are COMPLETE; PARTIAL, NOT_PERMITTED (permission denied), UNKNOWN, DISABLED or missing sides are NOT_COMPARABLE with a reason and are never reported as unchanged or removed; "no change" is worded for the compared datasets only; at most 2000 items per side, 12000 per call (later datasets BUDGET_EXHAUSTED), 100 entries per dataset with the exact omitted count; only `i, n, a, b, c` survive, names are control-stripped, cut to 120 and nulled when they look like a personal identifier; duplicate or malformed ids refuse the dataset; the audit summary is not compared (windowed data); output is deterministic with a content hash.

## Limits

No gadget screen (caller classification READ_NEEDED / WORKFLOW_PENDING). The extended datasets themselves need Jira scopes the shipped manifest does not hold, so on the shipped manifest every dataset is NOT_PERMITTED and the comparison reports NOT_COMPARABLE; real data needs the owner-approved scope variant. Granular-scope acceptance by Forge, hosted behaviour, record size at the 1500-item storage cap and TTL (90 days, raw class) are UNVERIFIED hosted. Only two captures are kept per dataset (no longer history). Not a backup and not a restore.
