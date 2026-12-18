# Hosted acceptance readiness (R68)

Everything below is LOCAL_PROVEN or built but HOSTED_UNVERIFIED. This list says what a hosted acceptance run on an owner-controlled staging site must capture before any feature is called delivered. No deploy, spend or customer data is implied; each item needs the owner's exact-SHA approval before it runs.

## Preconditions (owner side)
- `forge lint` clean on the manifest (run by the coordinator: builder sessions do not have the CLI). Last known: function-key length fixed in 9205f183; the 33 deprecated-storage warnings remain.
- A staging Jira site with synthetic data only, the app installed from the exact SHA under test, scopes unchanged (`read:jira-user`, `read:jira-work`, `storage:app`), licensing disabled, ENTERPRISE_IDENTITY_PERSISTENCE default OFF (the ID-1 pilot needs its own approval).
- A written list of the staging site size (projects, users, custom fields, groups) so results can be compared with the harness classes.

## Evidence to capture per area
| Area | What to run | Evidence to record | Harness expectation to compare |
|---|---|---|---|
| Admin FULL collection (B1) | Start a FULL collection as a Jira administrator; repeat the call until terminal | invocation count and duration of each call, points used, 429 behaviour, committed run id, coverage per dataset | harness: medium 4.2 h and large 45.3 h COMMITTED, xl PARTIAL_COMMITTED at the deadline reserve (virtual time, assumed cap) |
| App-identity access | Run the scheduled collection; try the permission-scheme and project-role reads as the app identity | whether `asApp` is allowed (decides if scheduled grant drift is possible) | assumed refused |
| Field inventory | `ft_collectInventory_v1` repeatedly | whether `field/search` returns `screensCount`, `contextsCount`, `lastUsed`; real page-size limit; points per page; resume behaviour after a deliberate interruption | 5,000 fields in 3 calls, 12,000 in 6, each under 10 s |
| Queue and scheduler | Enable the opt-in schedule; wait for the hourly pump | pump and consumer durations, duplicate deliveries, interruption recovery, drift records | harness numbers |
| Catalogues | `ft_collectInventory_v1` on a site with many groups | `/group/bulk` page size, `groupId` presence, `/issuetype` response shape and visibility (admin sees all), points per call | harness serves `values`, `isLast`, `groupId` |
| Inventory file and comparison | Download the inventory file, verify, compare with a file from a second staging site | file size under the 4 MiB limit, verifier result, name candidates reviewed by a person | ids never matched across sites |
| Export | Gadget "Download evidence pack"; verify offline with `tools/verify_evidence_pack.mjs` | file size, time, hash, verifier result, one-byte tamper failure | verifies; tamper fails |
| First-run flow | A new administrator follows the guide with a stopwatch | steps, time to first reviewed result, errors met, denial texts shown | 6 calls and 13.6 s virtual on a small site |
| Accessibility | Keyboard-only and a screen reader on the guide, preflight and review panels | defects found, fixes | jsdom proof only |
| Filters and dashboards | `ft_getSharingInventory_v1` as an administrator and as a non-administrator | whether `sharePermissions` is returned, page size, counts against Jira, what a non-administrator sees | harness serves `values`, `isLast`, `total` |
| Project review | `ft_getProjectReview_v1` with a project key, keyboard only | scheme and access against the Jira project permissions page | committed evidence only |
| Configuration documentation and search | `ft_getConfigDocumentation_v1` (text and JSON download) and `ft_searchInventory_v1` after one inventory snapshot, keyboard only | names and ids against Jira field, issue type and group administration pages | saved version only; sections not COMPLETE or expired are named |
| Role read by id | FULL collection (no role list call) | every scheme role id readable for every project, status for a missing role (assumed 404), points per read | role list call removed; about 22% fewer points |
| Large-site pacing | FULL collection on a large staging site | observed points per hour, 429s, total hours, partial run saved at the reserve, tier shown in Atlassian's rate limit documentation | 3,000 points/h is an ASSUMPTION; xl ends PARTIAL_COMMITTED at the 3-hour reserve before 7 days |
| Support details | Gadget "Download support details (text)" | file size, any personal data found | statuses only |
| Deletion | Delete-all, then list every key family and the secret | none left, including ftjob, ftgov and inventory chunks | harness proves the planner |
| Security | Non-administrator and cross-site attempts on every key | all refused with a next step | registry tests |

## Not hosted-testable until built or approved
Scheduled deep drift and scheduled inventory (blocked by the app-identity question), group membership, licence counts, workflows, screens, schemes and field contexts (NEEDS_NEW_SCOPE), licensing activation, production persistence of identities.

## Exit rule
A feature moves from LOCAL_PROVEN to HOSTED_PROVEN only with its row filled in from a real run at an exact SHA, recorded in the evidence ledger. A missing or surprising result is recorded as such; the feature keeps its stated limitation.

## Executable checklist (owner side, no credentials)
`node tools/hosted_acceptance.mjs steps` prints the numbered steps for the 17 areas above; `template > evidence.json` writes an empty recording (null means not run); `verify evidence.json` reports NOT_RUN, INCOMPLETE, VERIFIED or FAILED per area against the stated thresholds (calls within 26 s, pump within 55 s, consumer within 300 s, the pack verifies and a changed byte fails, nothing left after delete-all, every key refuses a non-administrator). The script never touches a network, holds no secret and refuses a file that contains a secret-looking value or an e-mail address (exit 3). Attach the verified file to the evidence ledger with the exact SHA; a row becomes HOSTED_PROVEN only when it is VERIFIED there. Tested by `tests/ci/hosted_acceptance_script.test.ts`.

## Scheduled path (no user) and the deep permission datasets (R68)
From source: the scheduled job is SHALLOW by default (accounts and projects the app can see; permission schemes only if app read access is marked SUPPORTED, which it is not). Project-scheme mapping and project roles are `NOT_ATTEMPTED (APP_READABILITY_UNVERIFIED)` and cost no points. There is no user in a scheduled or queue run, so `asUser` is impossible there; the only possible route is the app identity.
Proven locally (harness, `21_scheduled_deep.test.ts`): (1) default behaviour above, no Jira call for those datasets; (2) with `APP_DEEP_READABILITY` marked SUPPORTED and a harness that allows the app identity, a scheduled FULL job seals schemes, mapping and roles and commits through the same publication path; (3) when the platform refuses the app identity the datasets end FAILED with the HTTP status, never SEALED, never COMPLETE. `APP_DEEP_READABILITY` is empty in `domain/enterprise/collection/policy.ts`, so production behaviour is unchanged.
Only a hosted test can answer: whether the app identity may read `/permissionscheme`, `/project/{key}/permissionscheme`, `/project/{key}/role` and `/role/{id}` (checklist areas "App-identity access" and "App identity: project-scheme mapping and project roles"); whether projects the app cannot browse are refused; the real points per call and hourly allowance (area "Large-site pacing"); whether a scheduled invocation carries enough time and quota to finish an xl site (the xl FULL collection needs about 165 virtual hours at the assumed cap even with a user). Scheduled FULL is not enabled in production (`scheduleCollectionKind` is a harness option).

## Known defect in the deployed candidate 449c518c: scheduled re-evaluation never ran (fixed from a6e2ba63; check on candidate 2)
Cause: the hourly pump's re-evaluation step (`D.reevaluateAfterCollection`) found its input with `latestCommittedRun`, which looked only at legacy publication jobs and passed an id the step rejects. A committed sharded run was never seen. Local proof of the fix: `tests/runtime/acceptance/22_sharded_regression.test.ts` cases C and J, `tests/domain/enterprise/runtimeA/pumpLatestRun.test.ts`.
Precondition for any of the symptoms below: scheduled collection is switched on (`ft_setCollectionFlags_v1`, opt-in, default OFF), the site is licensed or trial, and at least one remediation item has a VERIFIED verification. Without the opt-in the pump returns NOT_OPTED_IN and runs no maintenance at all; that is not this defect.

What to look for, in the order an observer would see it:
| Where | On 449c518c (defect) | On candidate 2 (fixed) |
|---|---|---|
| A verified item, then a later committed collection that shows the same finding again (change the permission scheme on the staging site, collect, wait for the next pump) | `ft_getItemStatus_v1`: verification stays VERIFIED and remediation stays VERIFIED until the 24 h freshness limit passes, then riskStatus becomes NOT_VERIFIABLE with reason VERIFICATION_STALE. REGRESSED never appears on its own | within one pump after the collection: verification outcome REGRESSED, remediation state OPEN with reason VERIFICATION_REGRESSED, riskStatus not RESOLVED_VERIFIED |
| Governance audit list (`ft_listGovernanceAudit_v1`) | no entry named VERIFICATION_REGRESSED_SYSTEM | exactly one entry per run and item, id of the form `sys.reg.<runId>.<itemId>` in the verification record key |
| The pump's own result (`maintenance` array of the scheduled handler; visible only if the invocation result or a log line is captured, UNVERIFIED which) | step `D.reevaluateAfterCollection` is SKIPPED with detail NOT_APPLICABLE (no run found) | step is DONE with a detail like `scanned=N applied=1 triggers=1`; the next pump on the same run says `applied=0` |
| An administrator submitting a verification by hand with the newest run as candidate | works on both (this path was never broken) | works |
Also record: whether the pump ran at all (Forge function logs of `ft-collection-pump-fn` show an invocation each hour); the number of items scanned; and that no item is changed when the later run has incomplete coverage (the step only signals POSSIBLE_REGRESSION_EVIDENCE_INSUFFICIENT and appends nothing).
Hosted checklist area `queue_scheduler` (17-area list above) should be extended with these observations when candidate 2 is staged; record NOT_RUN, not VERIFIED, until observed.
