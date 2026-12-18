# Storage decisions (R66 integration owner)

Scope: key families, the `ftjob` Custom Entity and the persisted-or-injected decisions that the Lane 2, 3A and 5 modules asked for. Nothing here is deployed; the manifest change is local/CI only. Status labels: IMPLEMENTED (code and tests), UNVERIFIED (needs a hosted `forge lint` / deploy, which this programme has not done).

## New key families (`src/domain/enterprise/storageKeys.ts`)

| Family | Prefix | TTL class | Planner scope | Meaning |
|---|---|---|---|---|
| `TEMPLATE` | `ft:gov:v1:tpl:` | audit period (365 d ceiling) | installation | Immutable campaign template versions (a CAMPAIGN governance record whose payload type is TEMPLATE); one create-only key per version. Lane 3A adapts: write templates with `templateKey(recordId)` instead of `recordKey('CAMPAIGN', ...)`. Ledger heads still use the existing `lineageHeadKey` (no competing builder). |
| `ENTITLEMENT_OBSERVATION` | `ft:gov:v1:entl:` | audit period | installation | RESERVED lapse memory of the licence adapter (state and times, no identifier). |
| `JOB_ENTITY` | `ft:gov:v1:ejob:` | raw (90 d) | run | Collection job record (Lane 2 `JobRecord`), job id = run id. Logical key: the Forge KvStore adapter routes this prefix to the `ftjob` entity. |
| `CONTROL_RECORD` | `ft:gov:v1:ectl:` | **never expires** | installation | `installation` (active-job slots, execution lease, quota window) and `flags` (kill switches). Never expires because an expiry would re-enable what an administrator disabled. |

Every family has a PLANNER_COVERAGE scope and a DELETION_COVERAGE row with `coveredByPurePlanner: true`, `wiredInDeletionTool` (false when this note was written; R66 integration A then wired every registered family into the shipped tool, see deletionTool.test.ts; R74 finding: the REMEDIATION_LINK entity cells are the exception, see PRIVACY_ASSESSMENT_ENTERPRISE.md DE-19). A test seeds a key of every family and proves the pure installation enumeration reaches all of them.

## Decisions

- **CostGuard state: INJECTED ONLY.** The consumption guard keeps per-invocation values; the hourly quota window that must survive invocations is `InstallationControl.quota`, already in the control record. No key family is added, so there is nothing extra to delete or to classify as personal data.
- **Entitlement observation: PERSISTED ONLY IF the owner sets a grace period above zero.** The lapse memory is needed only to prove when a lapse began; with the licensing grace length 0 (the default, an owner decision) no record is needed and none is written. The family is reserved now so that delete-all covers it from the first write; no code in this release writes it.

## The `ftjob` Custom Entity (`manifest.yml`)

One entity, two record roles (an app may declare 20 entities; only entities have conditional transactions): `JOB` (key = job id) and `CONTROL` (keys `installation`, `flags`). Attributes (10 of 50): `role`, `phase` (ACTIVE or TERMINAL, drives the pump scan), `state`, `contextKind`, `seq` (float; the compare-and-set attribute: job `seq`, control `version`), `createdAt`, `updatedAt`, `leaseExpiresAt`, `resumeAfter` (floats: a Custom Entity `integer` is 32-bit and cannot hold epoch milliseconds, as `ftlock` learned), `record` (type `any`: the full validated record, capped at 16 KiB in code). One index (of 7): `by-phase` on `phase`, `updatedAt`. Job records are written with a 90-day TTL; control records without a TTL.

UNVERIFIED: the exact `indexes` / `type: any` syntax (the Forge CLI is not installed in builder sessions; the coordinator ran `forge lint` on 618704516: the entity index syntax passed, the only errors were the consumer function key length, fixed by renaming it to `ft-collect-consumer-fn`) and whether conditional transactions can be combined with plain-key writes (feasibility T9). The ftlock entity is unchanged.

## Retained limitation

Templates expire with the audit-period TTL (365 days). A recurring campaign that reads a template after that needs the template re-published (idempotent by id and version). Not handled in this release.
