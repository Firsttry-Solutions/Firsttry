# Consumer decision for the write-create-task and write-restore-field-rollback variants (R77)

Status: decision record. Nothing is wired by this change; the shipped manifest, the production scopes and every default-OFF flag are unchanged. Evidence class: LOCAL_PROVEN for the pinned facts only; hosted behaviour is UNVERIFIED.

## Original requirement IDs

| Variant | IDs (register) |
| --- | --- |
| write-create-task | WC-C1 (governed write C1: corrective task, marker, link); related G15, XP11, R76-12 |
| write-restore-field-rollback | WC-C2 (restore a trashed field), WC-C3 (trash field), XP15 (config protection, backup, recovery), WC-C9; XP14 scopes stay a deferred-owner item |

## Decision: write-create-task has no supported consumer

- The journey kit (`journeyKit.ts`) accepts a driver whose `slot` is one of `opsRestore | opsAccess | opsRecert | opsDeploy` and whose engine is a `GovernedEngine`. The task workflow (`createTask.ts`) has its own `TaskRecord` state machine, marker-based reconciliation and `TaskWritePort`; it is not an engine item and no slot exists for it.
- The only existing Jira-task correlation in the governed flow is read-only: `correctiveLinkPort.ts` reads the stored remediation link ledger, and `ft_remConfirmLink_v1` lets a human confirm a task that already exists. Neither creates a task.
- A consumer would need new resolver keys, registry/lapse/audit/classification rows, a storage family, a store adapter, an installation switch record and gadget screens (section 7 of `WRITE_CAPABILITY_CREATE_TASK_R77.md`). That is a new shipped resolver surface, not a wiring of an existing capability, so it is not added here. WC-C1 stays open.

## Decision: write-restore-field-rollback has no supported consumer

- The rollback plan of a restore is exact and hash-sealed but `automated: false`: the inverse is a trash of the restored field.
- That inverse already exists as a governed journey: `ops-journey` (variant `write-trash-field`, scope `delete:field:jira`) with independent approval, dry run by default and an independent read-back. The rollback variant's manifest adds only `write:field:jira` on top of the same set.
- `ops-restore` states that a restore is a re-creation, not a rollback. Automating the inverse inside the restore workflow would be a second recovery engine and would imply a universal rollback claim; neither is made. WC-C2, WC-C3 and XP15 stay open; the supported recovery path is the separate trash journey, manual and governed.

## Pins

`tests/release/wcConsumersDecisionR77.test.ts` pins these facts (rollback plan not automated, trash scope already in ops-journey, rollback variant adds only write:field:jira, closed journey slot union, read-only corrective-link port, no task wiring in shipped registry/deps, both variants without overlay, shipped manifest without the write scopes). Changing any of them must revisit this record.

## Coordination

The composition variant is built by another agent and replaces the `deps.ts` overlay target; no overlay file was added or edited here.
