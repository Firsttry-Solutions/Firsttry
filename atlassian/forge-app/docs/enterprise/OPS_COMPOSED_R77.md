# OPS-COMPOSED: one NON-PRODUCTION package with cleanup, restore, access removal, deploy and the auditor page (R77)

Status: LOCAL_PROVEN at most. Synthetic Jira and in-memory stores. Nothing deployed, signed or published; no hosted proof; every scope below is UNVERIFIED until a staging run. The shipped `manifest.yml` is byte-identical (scopes `read:jira-user`, `read:jira-work`, `storage:app`). The isolated single-capability variants stay for their own security and acceptance tests; this is an additional registry entry, not a new build tool and not new domain logic.

## 1. What is composed
`variants/ops-composed/overlay/deps.overlay.ts` replaces `src/infra/enterprise/deps.ts` in the STAGED tree (the shipped module is kept as `deps.base.ts`) and calls `composeOpsWiring` (`variants/ops-composed/compose.ts`), which calls the EXISTING factories side by side over the one enterprise KV: `deps.writeCreateTask` (task creation, flag `ENTERPRISE_WRITE_CREATE_TASK`, its own schema-bound store and kill switch scope `CREATE_TASK`, reduced-scope adapter `forgeTaskWritePort`), `deps.writeRestore` (restore of trashed custom fields, flag `ENTERPRISE_WRITE_RESTORE_FIELD`, its own schema-bound store and kill switch; the origin of the record a compensating clean-up reads through a read-only, schema-bound reader), `deps.opsJourney` (configuration cleanup, flag `ENTERPRISE_WRITE_TRASH_FIELD`), `deps.opsRestore` (`ENTERPRISE_WRITE_CONFIG_RESTORE`), `deps.opsAccess` (`ENTERPRISE_WRITE_ACCESS_REMOVAL`), `deps.opsDeploy` + `deps.opsDeployImport` (`ENTERPRISE_WRITE_TARGET_CHANGE`). The auditor global page (G20) is the one manifest module of the auditor variant, no scope. `deps.opsRecert` (access recertification, from the existing `variants/ops-recert` factory `composeRecertWiring`; see `OPS_RECERT_R77.md`): the journey revokes THROUGH the ACCESS_REMOVAL engine, so it needs `ENTERPRISE_WRITE_ACCESS_REMOVAL` (the engine flag) but has its OWN kill switch chain (scope `RECERT_REVOKE`, default OFF): enabling or disabling access removal never opens or closes recertification, and the reverse. A recommendation of one journey is refused by the other. It adds no scope (`delete:permission:jira` is already in the table). `deps.opsLicence` (licence review: measured inactive-ACCOUNT counts from committed collection runs and a review-only queue; flag `ENTERPRISE_OPS_LICENCE` exactly `'true'`, default OFF; no scope, no write; account status is not activity, activity is not a billable seat, and no seat, price or saving is read or claimed; see `OPEXEC_R77.md`). `deps.opsBackup` (backup and recovery entry over the existing snapshot collector, verifier and restore journey: coverage, fresh snapshot, differences, drift-restore recommendations; wired only when the overlay supplies the extended read port; each key needs `ENTERPRISE_SNAPSHOT_COLLECTOR`, default OFF; NO signing key or trust source is configured, so production-like snapshots are UNSIGNED_COMPARISON_ONLY and nothing is RESTORABLE until the owner decides on a trust source; scopes of the snapshot reads are UNVERIFIED hosted; see `OPEXEC_R77.md`). Not included: external alerting (see section 5).
Build: `node tools/variants/build_variant.mjs --variant ops-composed --env staging --app-id <separate non-production app> --out <new empty dir>`; the guard refuses production and the shipped app ids.

## 2. Minimum permission set (added to the shipped three scopes)
Each scope is needed by at least one included capability and is declared by that capability's own single-capability manifest; nothing beyond the five write-side scopes of the reduced `write-create-task-min` variant (the `task` rows), no other `write:issue` scope, filters, groups, dashboards, workflows, `write:permission-scheme` (rename is not implemented) or any classic `manage:*` / `write:jira-work` scope is requested. A composed test pins this table to the manifest.
| Scope | Operation | Capabilities that need it |
|---|---|---|
| `delete:field:jira` | `POST /field/{id}/trash` | cleanup |
| `write:field:jira` | `POST /field/{id}/restore` | restore |
| `write:permission:jira` | `POST /permissionscheme/{id}/permission` (add one grant) | restore, deploy |
| `delete:permission:jira` | `DELETE /permissionscheme/{id}/permission/{grantId}` | access |
| `write:project-role:jira` | add (restore, deploy) or remove (access) one group actor | restore, access, deploy |
| `read:field:jira` | field search, trashed field search | cleanup, restore |
| `read:custom-field-contextual-configuration:jira` | field contexts (association capture) | cleanup, restore |
| `read:field-configuration:jira` | association capture | cleanup, restore |
| `read:project:jira` | field project associations | cleanup, restore |
| `read:project-category:jira` | project response | cleanup, restore |
| `read:screen:jira` | field screens | cleanup, restore |
| `read:screen-tab:jira` | field screens | cleanup, restore |
| `read:user:jira` | embedded in project and screen responses | cleanup, restore |
| `read:avatar:jira` | embedded in project and screen responses | cleanup, restore |
| `write:issue:jira` | `POST /issue` (create ONE task) | task |
| `write:comment:jira` | corrective-link comment of the create-task workflow | task |
| `write:comment.property:jira` | marker property of the create-task workflow | task |
| `write:attachment:jira` | create-task adapter (reduced-scope variant write set) | task |
| `read:issue:jira` | create-task read-back verification | task |
Deploy's target adapter reads and writes only grants and role actors (it holds no field port), so it needs no field scope. The permission-scheme, project-role, group and application-role READS of restore, access and deploy run on the shipped classic read scopes; whether those suffice on a real site is UNVERIFIED (as in the single-capability docs), and no extra read scope was added without evidence. The documentation host of the vendor was not reachable from this build environment (network policy), so no per-endpoint scope was re-verified here; the nine reads are the sets the single-capability variants already document.

## 3. Kill switch and flags (findings)
- The kill switch of every single-capability variant is ONE installation-wide chain (`WRITE_CHANGE` family, `switch:s:`), read by the engine and by the adapter before every write. In a composition over one KV that chain would be shared: an administrator who turns on capability A (Enable needs only A's flag) would also satisfy the switch condition of every other capability whose flag is on, and a Disable of A would stop all of them. Flags remain the deployment decision, but the switch is the administrator's per-capability runtime decision, so sharing it let one capability's Enable stand in for another's. That is a real need, shown by a test, so the composed variant gives each capability its OWN switch chain (`switch:<TRASH_FIELD|CONFIG_RESTORE|ACCESS_REMOVAL|TARGET_CHANGE>:s:NN`, same family, create-only, default OFF, unreadable = closed). `createKvWriteSwitch(kv)` without a scope is unchanged for the single-capability variants.
- Enabling one capability never authorises another: a capability needs its own flag AND its own switch; Enable/Disable of a capability whose flag is off refuses `WRITE_DISABLED`; the adapter reads its own switch inside the port before every request.
- Every governed write keeps the existing independent approval (a different administrator, bound to the plan hash), dry run, typed confirmation and read-back; flags default OFF; the shell never sets these slots, only the staged overlay does.

## 4. Storage, retention, deletion, audit
Each capability keeps the existing schema-bound change record (`ft.writeChange.<capability>@1`) in the existing `WRITE_CHANGE` family; a change id of one capability read through another's store fails closed (`STORED_CHANGE_CORRUPT`). The scoped switch keys are in the same family, so retention (family TTL) and the delete-all coverage of the family apply unchanged; snapshot and imported-source families are the existing ones. Audit append and tenant fencing are those of the base deps. No new family, no new engine.

## 5. External alerting: excluded
Alerting egress needs `permissions.external.fetch.backend` for webhook hosts and sends alert text to a third party, which changes the privacy position (data leaves the installation) and adds a runtime egress permission. It stays its own variant (`alerting-egress`); the no-egress in-product inbox is retained in the composed package.

## 6. What this is not
Not a production release, not hosted proof, not a signed approval; G20 and every other open item stay open under their IDs. Re-adding a removed public grant is not offered; a restore needs a trusted signed snapshot; a deploy needs an owner-configured source tenant and trust policy (default-deny).
