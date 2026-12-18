# FirstTry Evidence: threat model (STRIDE, internal)

Version 1.0.0, 2026-12-06. Generated from `src/domain/enterprise/assurance/threatModel.ts`; a test compares this file with the rendering, so edit the data, not this file.

Basis: Branch enterprise/lane5-assurance on enterprise/integration e69155b2; manifest scopes read:jira-user, read:jira-work, storage:app; one function (gadget-resolver.handler); no webtrigger, no scheduledTrigger, no remote, no external egress.

Status of this document: an internal engineering artifact written by the author of the controls. It has had no independent review. It is not a penetration test and it makes no certification claim.

<!-- claims-not-made:start -->
## Claims this document does not make

- No certification or attestation of any kind is claimed: no SOC 2, no ISO 27001, no Atlassian Enterprise Certified status, no Cloud Fortified status.
- No penetration test has been performed and none is implied.
- No independent review has been performed of anything described here.
- Nothing here was verified on a hosted Jira or Forge installation: results are LOCAL_PROVEN or REPRODUCED_IN_HARNESS only, and no Atlassian or Jira call was made.
<!-- claims-not-made:end -->

## Architecture in scope

| Component | What it is in this repository |
|---|---|
| RESOLVERS | The 26 literal resolver keys registered in src/gadget-resolver.ts plus the 80 keys of the enterprise modules registered through registerEnterpriseModules (safeResolver, adminOnly and licensedAdminOnly wrappers; classified in resolverClassification.ts); the only server entry point; invoked through the Forge bridge by any user who can open the app. |
| KVS | Forge key-value storage per installation (legacy ft:snapshot:*, ft:chain:v2:* keys and the ft:gov:v1:* enterprise families). Platform-isolated per installation; 240 KiB per value. |
| ENTITIES | Custom Entity Store: one entity (ftlock) holds the collection lease. Enterprise entities (review, control) are not created in this branch. |
| QUEUE_SCHEDULE | Async events and scheduled triggers: NOT present in the manifest today. Designed by Lane 2; scheduled and queue invocations have no user context. |
| EXPORT | Evidence pack zip (format 4 today) built on administrator request, and the bundled offline verifier. Leaves the application only by an administrator download. |
| UI | Custom UI gadget and admin page. Carries no business, permission or state-transition logic; renders what the server returns. |
| LICENSING | Atlassian-provided license value in the server-side resolver context (context.license). Licensing is NOT enabled in the manifest. |
| BUILD_SUPPLY_CHAIN | npm dependencies, the repository CI and the release guard. Out of the runtime but inside the trust boundary of what ships. |

Trust boundary: the invoking Jira user (browser) to the resolver function; the resolver function to Jira (read-only scopes) and to Forge storage of the same installation. There is no other boundary: no web trigger, no remote, no egress.

## Summary

33 threats. Control status: IMPLEMENTED_TESTED 23, PLATFORM_PROVIDED 1, PLANNED_OTHER_LANE 3, NOT_IMPLEMENTED 6.
By STRIDE category: S 4, T 6, R 3, I 7, D 7, E 6.

Control status vocabulary: IMPLEMENTED_TESTED = a test in this repository exercises the control (named below, and checked to exist); PLATFORM_PROVIDED = Atlassian provides it and this lane only measures its effect in a simulation; PLANNED_OTHER_LANE = a control that another lane or the corrective release owns and that is not in this branch; NOT_IMPLEMENTED = no control exists, the residual risk is stated.

## S: Spoofing

### TM-S01 Forged administrator or identity claim in the invoke payload

- Component: RESOLVERS
- Scenario: A user crafts a bridge call whose payload (or whose spread top-level request fields) carries accountId, isAdmin, role or license values.
- Control: authorize() takes AuthorizationInputs built only from request.context by buildAuthorizationInputs; payload and top-level fields are never read; the administrator permission is asked of Jira as the invoking user.
- Control status: IMPLEMENTED_TESTED
- Requirements: X04, L02
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "forged client-side hints are ignored")
- Residual risk: none identified beyond the platform baseline

### TM-S02 Forged license value

- Component: LICENSING
- Scenario: A client supplies license:{active:true} in the payload or alters view.getContext() in the browser to unlock paid features.
- Control: The license is read only from request.context.license (server-side); a forged value in any client-controlled location is ignored; malformed values are UNKNOWN and fail closed.
- Control status: IMPLEMENTED_TESTED
- Requirements: L02, L03
- Tests:
  - `tests/domain/enterprise/assurance/licensing.test.ts` (test text: "ignores a forged license in every client-controlled location")
- Residual risk: Whether the resolver context license is authorisation-safe for the license field specifically is documented in two pages that are not reconciled (r63 U1); a hosted check is outstanding.

### TM-S03 Forged actor object accepted as an identity

- Component: RESOLVERS
- Scenario: A caller passes an object shaped like an ActorRef (or a raw string) as the acting identity.
- Control: authorize() re-parses the actor with parseActorRef: only the exact pseudonym shape with no extra field is an identity; NONE is no identity.
- Control status: IMPLEMENTED_TESTED
- Requirements: X04
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "a forged actor object")
- Residual risk: A caller inside the server code can still construct a well-formed pseudonym; the derivation from the resolver context identity is the integration owner's responsibility (buildAuthorizationInputs).

### TM-S04 Scheduled run assumed to carry an administrator

- Component: QUEUE_SCHEDULE
- Scenario: A scheduled or queue-driven collection is authorised as if an administrator were present.
- Control: Scheduled gating is entitlement-only (scheduledRunGate has no administrator input); nothing in a scheduled path may call the administrator probe.
- Control status: IMPLEMENTED_TESTED
- Requirements: S01, L02
- Tests:
  - `tests/domain/enterprise/assurance/licensing.test.ts` (test text: "the gate has no administrator input at all")
- Residual risk: No scheduled trigger exists yet; the app-identity (asApp) read pattern for scheduled runs has no hosted verification (r64 EA-13).

## T: Tampering

### TM-T01 In-place modification of an approved, issued or locked record

- Component: KVS
- Scenario: Code or an operator rewrites a stored decision, approval or exception.
- Control: Governance records are append-only with supersession pointers and content hashes; appendRecord refuses a rewrite and replays an identical submission.
- Control status: IMPLEMENTED_TESTED
- Requirements: X08, G06
- Tests:
  - `tests/domain/enterprise/governanceRecord.test.ts` (test text: "append-only semantics (appendRecord)")
- Residual risk: Enforced by Lane 1 domain functions; no resolver uses them yet, so no write path in the shipped product is covered.

### TM-T02 Whole hash chain rewritten by a party with storage write access

- Component: KVS
- Scenario: An attacker or operator with write access to the app storage recomputes a consistent chain.
- Control: None beyond SHA-256 content digests: integrity, not authenticity. The wording of every external statement says so.
- Control status: NOT_IMPLEMENTED
- Requirements: X08, P01
- Tests: none
- Residual risk: ACCEPTED: a digest is not a signature (r64 EA-22, r58 B13). Detecting a full rewrite needs an external anchor, which the no-egress constraint excludes.

### TM-T03 Evidence pack altered after download

- Component: EXPORT
- Scenario: A recipient or intermediary edits a file inside an exported pack, including recomputing the file hashes.
- Control: The bundled offline verifier recomputes file hashes and the canonical evidence hash; a one-byte change fails verification.
- Control status: IMPLEMENTED_TESTED
- Requirements: P01, P02
- Tests:
  - `tests/ci/evidence_pack.test.ts` (test text: "modified nested evidence data with the file hash in the manifest also rewritten")
  - `tests/domain/enterprise/assurance/capacityTargets.test.ts` (test text: "oneByteChangeFails")
- Residual risk: A digest detects change; it does not prove who produced the pack.

### TM-T04 Duplicate submission or replay creates a second record

- Component: KVS
- Scenario: A double click, retry or at-least-once queue delivery submits the same decision twice.
- Control: Record ids derive from (kind, idempotency key); a create-only write collides on a duplicate; appendRecord returns REPLAY.
- Control status: IMPLEMENTED_TESTED
- Requirements: X05
- Tests:
  - `tests/domain/enterprise/governanceRecord.test.ts` (test text: "REPLAY")
  - `tests/domain/enterprise/assurance/tenantIsolation.test.ts` (test text: "deriveIdempotencyKey output is exactly kind plus the supplied parts")
- Residual risk: Schedule-slot idempotency for runs is Lane 2 (T7 is BLOCKED in the capacity results).

### TM-T05 Module-level state shared across invocations

- Component: RESOLVERS
- Scenario: A cache, counter or registry at module level is written by one invocation and read by another (possibly another installation) in the same warm runtime.
- Control: Enterprise modules keep no module-level mutable state: a static scanner (tested against hostile samples) runs over every file in src/domain/enterprise on every CI run, and a two-tenant run of the real collector proves no residue.
- Control status: IMPLEMENTED_TESTED
- Requirements: X11, EA-15
- Tests:
  - `tests/domain/enterprise/assurance/tenantIsolation.test.ts` (test text: "no finding in any file (a module added by another lane is scanned automatically)")
- Residual risk: The scanner covers src/domain/enterprise only; legacy modules outside it are not scanned.

### TM-T06 Vulnerable or malicious dependency

- Component: BUILD_SUPPLY_CHAIN
- Scenario: A production dependency with a known Critical or High advisory, or a compromised package, ships in the bundle.
- Control: Exact version pins, lockfile, npm audit in CI history (X14). This lane adds no dependency and does not touch package.json or the lockfile.
- Control status: NOT_IMPLEMENTED
- Requirements: X14, EA-07
- Tests: none
- Residual risk: No current-SHA npm audit output is retained (r64 EA-07, PARTIAL); a release gate is a zero-spend action for the integration owner.

## R: Repudiation

### TM-R01 An authorisation decision cannot be attributed afterwards

- Component: RESOLVERS
- Scenario: A user denies having been allowed or refused an action; there is no record.
- Control: authorizeAudited returns an AuditEvent value (pseudonym, capability, outcome, reason code, UTC time, stable id) for every decision; the caller appends it to the governed history.
- Control status: IMPLEMENTED_TESTED
- Requirements: X07, E09
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "audit event for every decision")
- Residual risk: Persisting the events is outside this lane; the identity model behind the pseudonym is undecided and no identity persistence is approved (DEFERRED_OWNER_CONNECTIVITY).

### TM-R02 Self-approval

- Component: RESOLVERS
- Scenario: The same person records a decision and approves it, then disputes the separation.
- Control: APPROVE runs an injected separation hook last; SAME_ACTOR, UNKNOWN, a throwing or malformed hook all refuse with SELF_APPROVAL_PROHIBITED.
- Control status: IMPLEMENTED_TESTED
- Requirements: E09, G05
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "self-approval prohibition hook")
- Residual risk: The single-administrator policy (block, or flag SINGLE_ADMIN) is an owner decision and is not encoded; the hook proves separation only to the extent the stored originator pseudonym is trustworthy.

### TM-R03 Deletion of stored evidence leaves no trace

- Component: KVS
- Scenario: An administrator deletes all evidence and later denies it, or a customer asks what was deleted.
- Control: The deletion tool reports outcome codes and proof states (DELETED / PROVEN); the existing tool logs outcome codes only.
- Control status: NOT_IMPLEMENTED
- Requirements: X07, P06
- Tests: none
- Residual risk: No audit event is appended for a deletion (the history it would live in is itself deleted); the exception to append-only for the DPA deletion is justified in the privacy assessment, not enforced by a record.

## I: Information disclosure

### TM-I01 Cross-installation leakage

- Component: KVS
- Scenario: Data of installation A becomes readable in installation B through a shared key, shared module memory or a tenant identifier in a key.
- Control: Storage is scoped per installation by the platform; this app adds no tenant id to any key (tested), no module-level state in enterprise modules (tested), and the real collector run for tenant A then tenant B leaves nothing of A in B (tested).
- Control status: IMPLEMENTED_TESTED
- Requirements: X11, EA-15
- Tests:
  - `tests/domain/enterprise/assurance/tenantIsolation.test.ts` (test text: "tenant B stores nothing of tenant A")
- Residual risk: Per-installation isolation itself is Atlassian-provided and is not independently verified here; the claim "tenant isolation verified" stays prohibited (r64 EA-15).

### TM-I02 A non-administrator learns the entitlement state

- Component: LICENSING
- Scenario: An ordinary user probes a paid resolver to learn whether the site is licensed, or in a trial.
- Control: Order identity, tenant, administrator, license: a non-administrator gets NOT_ADMINISTRATOR whatever the license; the license value is not even parsed before the administrator check passes.
- Control status: IMPLEMENTED_TESTED
- Requirements: L02, X04
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "NEVER learns entitlement detail")
- Residual risk: A delegated role holder who is not an administrator sees LICENSE_REQUIRED (role delegation is off by default).

### TM-I03 Raw account identifiers in audit events or logs

- Component: RESOLVERS
- Scenario: An accountId, name or e-mail reaches an audit event, a log line or an error message.
- Control: The authorisation module accepts only the pseudonym and its audit events carry no raw identifier (tested); keys and idempotency keys refuse identifier shapes.
- Control status: PLANNED_OTHER_LANE
- Requirements: X01, EA-14
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "a missing identity is recorded with NO_ACTOR")
- Residual risk: A log-scrape test over the whole product and every future write path (r63 criterion 16) does not exist yet; legacy log lines are not audited by this lane.

### TM-I04 Evidence-derived data served by resolvers without an administrator wrapper

- Component: RESOLVERS
- Scenario: A non-administrator invokes getStatusSnapshot, getSnapshotVariant, getDashboardSnapshotV1, ft_getDashboardState_v1, ft_getRuntimeProof_v1, ft_getEnterpriseGovernanceState_v1 or ft_getEnterpriseSellabilityPanels_v1 through the bridge.
- Control: The seven keys are recorded as expected to move to ADMIN; the corrective release branch gates evidence-bearing reads separately. In-handler gating already withholds the summary, history and comparison from non-administrators (ft_getDashboardState_v1).
- Control status: PLANNED_OTHER_LANE
- Requirements: X04, EA-01
- Tests:
  - `tests/domain/enterprise/assurance/resolverEnumeration.test.ts` (test text: "the keys expected to move to ADMIN are exactly the evidence-bearing reads")
- Residual risk: Until the corrective release ships the wrapper change, these keys are reachable by any user who can open the app; hosted behaviour of the in-handler gates is HOSTED_UNVERIFIED.

### TM-I05 Personal data inside justification free text

- Component: KVS
- Scenario: An administrator types a name or e-mail into a decision or exception justification; it is stored in an append-only record and appears in packs.
- Control: Not built. Planned: reason codes, optional capped free text with an on-screen warning, never logged (X02). No justification field exists in this branch.
- Control status: NOT_IMPLEMENTED
- Requirements: X02, X03
- Tests: none
- Residual risk: MANDATORY_COMPLIANCE_BLOCKER for any release of the feature (r64 section 3.3) until the redaction rule for append-only records and the personal-data reporting answer are settled (DEFERRED_OWNER_CONNECTIVITY).

### TM-I06 Evidence pack shared beyond its purpose

- Component: EXPORT
- Scenario: A downloaded pack is forwarded to a party that should not see group-to-project access detail.
- Control: Export is administrator-only and an explicit download; contents are classified per file (X10) and the pack carries no personal identifiers.
- Control status: NOT_IMPLEMENTED
- Requirements: X10, P01
- Tests: none
- Residual risk: ACCEPTED: after download the app has no control over onward sharing (DPA s12 says so); the classification table for pack files is not part of this lane.

### TM-I07 Error responses leak internals

- Component: UI
- Scenario: A thrown error reaches the browser with a stack trace, a key name or tenant data.
- Control: safeResolver wraps every handler and returns a fixed customer-safe envelope; the log line carries the handler name and a truncated message.
- Control status: IMPLEMENTED_TESTED
- Requirements: X04
- Tests:
  - `tests/backbone_resolver_no_throw.test.ts` (test text: "Resolver Error Payload Structure")
- Residual risk: The truncated internal message goes to the Forge log, which is Atlassian-hosted; log content classification is part of the open log-scrape work (TM-I03).

## D: Denial of service

### TM-D01 Runaway schedule or manual spam consumes quota

- Component: QUEUE_SCHEDULE
- Scenario: A saved hourly schedule, a double click loop or a script drives collections far above what the Jira pool and KVS can bear.
- Control: CostGuard: minimum schedule interval by class, manual-run rate limit with duplicate-click handling, per-collection call, point, byte and time budgets, circuit breaker, kill switch; every trip is a ledger entry and a banner and never deletes data.
- Control status: IMPLEMENTED_TESTED
- Requirements: S04, S05
- Tests:
  - `tests/domain/enterprise/assurance/costGuard.test.ts` (test text: "a runaway hourly schedule on a LARGE install is held")
- Residual risk: The guard is pure and not wired into any resolver or trigger; budgets are MODEL_DERIVED or ASSUMPTION (r64 U-list).

### TM-D02 One installation exhausts the Jira points pool shared by all installations

- Component: QUEUE_SCHEDULE
- Scenario: The default pool is per app across tenants; one large collection can consume it and starve every other customer.
- Control: Identical conservative local rules in every installation (budgets, intervals, breaker). Forge offers no cross-tenant coordinator, so no global fairness can be enforced.
- Control status: NOT_IMPLEMENTED
- Requirements: S04
- Tests:
  - `tests/domain/enterprise/assurance/costGuard.test.ts` (test text: "budgets by size class")
- Residual risk: HIGH for a multi-tenant app on the shared pool (r64 F06P, U1): isolation between customers is false on Tier 1. Mitigation needs the per-tenant pool (Tier 2) from Atlassian, an owner action not taken here.

### TM-D03 Retained evidence fills the storage budget

- Component: KVS
- Scenario: Frequent collections grow stored evidence until writes fail or cost grows without bound.
- Control: Retained-evidence cap per class with 80% banner, 95% export-and-compaction offer, 100% refusal of NEW collections; nothing is ever deleted by the guard.
- Control status: IMPLEMENTED_TESTED
- Requirements: S05, P03
- Tests:
  - `tests/domain/enterprise/assurance/costGuard.test.ts` (test text: "storage cap trip against the KVS double")
- Residual risk: Compaction itself is not built; the cap values are an ASSUMPTION (r64 U4).

### TM-D04 A history index or snapshot above 240 KiB permanently blocks collection

- Component: KVS
- Scenario: Defects F01 and F02: a value over the platform limit fails after the chain entry was written, leaves orphan entries, and every later collection fails.
- Control: Lane 1 shipped paged history and sharded evidence domain code (planShards, historyPages) for later wiring; the capacity results record the current product as BLOCKED, not weakened.
- Control status: PLANNED_OTHER_LANE
- Requirements: P03, S02
- Tests:
  - `tests/domain/enterprise/assurance/capacityTargets.test.ts` (test text: "T3 storage")
- Residual risk: The shipped collector still has the defects until Lane 1/2 integration; see r64 safety assessment F01, F02, F07.

### TM-D05 A throttled permission check locks administrators out

- Component: RESOLVERS
- Scenario: Jira answers the mypermissions call with 429 or 5xx; the check is read as "not an administrator" (finding F06G).
- Control: interpretMyPermissionsResponse maps a non-OK status to ERROR and the decision to PERMISSION_CHECK_FAILED (retryable), never to NOT_ADMINISTRATOR.
- Control status: IMPLEMENTED_TESTED
- Requirements: X04
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "429, 5xx, 401 and 403 are ERROR")
- Residual risk: The shipped isJiraAdmin still maps every error to false; replacing it is an integration change outside this lane.

### TM-D06 A killed collection leaves its lease held

- Component: ENTITIES
- Scenario: A function killed at the time limit cannot release the ftlock lease; the next collection is refused until the lease expires.
- Control: Lease expiry (120 s) with compare-and-swap takeover; the retry after expiry succeeds in every measured cell.
- Control status: PLATFORM_PROVIDED
- Requirements: X06, S03
- Tests:
  - `tests/domain/enterprise/assurance/capacityTargets.test.ts` (test text: "T6 failure recovery at every write boundary")
- Residual risk: ACCEPTED: the lease is shorter than a 900 s invocation (F09); the scheduled design must lengthen it (Lane 2).

### TM-D07 An unlicensed install keeps consuming scheduled capacity

- Component: QUEUE_SCHEDULE
- Scenario: A lapsed subscription keeps its hourly pump running and spending Jira points and storage.
- Control: scheduledRunGate: no Jira call, one ledger entry per UTC day; chunkBoundaryGate stops a run at the next chunk boundary with ABORTED_LICENSE.
- Control status: IMPLEMENTED_TESTED
- Requirements: L03, S01, T8
- Tests:
  - `tests/domain/enterprise/assurance/licensing.test.ts` (test text: "mid-run flip")
- Residual risk: Pure functions: no scheduled trigger exists and filter.appIsLicensed is not configured. Whether scheduled contexts carry the license is UNVERIFIED (r63 U3).

## E: Elevation of privilege

### TM-E01 Non-administrator invokes a privileged operation

- Component: RESOLVERS
- Scenario: A user who can open the gadget calls collection, export, deletion or configuration keys directly through the bridge.
- Control: Fourteen keys are registered through adminOnly (global ADMINISTER permission read from Jira as the invoking user, fail closed). The enumeration test pins every key to its wrapper class.
- Control status: IMPLEMENTED_TESTED
- Requirements: X04, EA-01
- Tests:
  - `tests/domain/enterprise/assurance/resolverEnumeration.test.ts` (test text: "the deletion, collection and export resolvers (free floor) are administrator-only")
  - `tests/ci/privileged_resolvers_rbac.test.ts` (test text: "FORBIDDEN")
- Residual risk: Hosted administrator-versus-non-administrator behaviour is HOSTED_UNVERIFIED (r64 EA-33).

### TM-E02 Revoked administrator keeps access

- Component: RESOLVERS
- Scenario: A user loses the ADMINISTER permission but a cached decision keeps granting access.
- Control: authorize() asks the permission service on every call and keeps no state; a permission revoked between two calls is visible on the second.
- Control status: IMPLEMENTED_TESTED
- Requirements: X04
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "administrator permission revoked between calls")
- Residual risk: Records written while the user was an administrator remain a historical fact (r58 B10); this is intended.

### TM-E03 Role delegation widens access

- Component: RESOLVERS
- Scenario: A role slot grants more than intended or a malformed slot list is read as granted.
- Control: Role delegation is OFF by default; only ADMIN_OR_ROLE capabilities honour a slot, only the matching slot counts, malformed lists grant nothing, administrator-only capabilities ignore slots.
- Control status: IMPLEMENTED_TESTED
- Requirements: E09, G03
- Tests:
  - `tests/domain/enterprise/assurance/authorize.test.ts` (test text: "role slots (groundwork, off by default")
- Residual risk: How slots are assigned and stored is not built and needs an owner decision.

### TM-E04 License bypass through an override

- Component: LICENSING
- Scenario: An environment variable, flag or hidden resolver turns paid features on without a license.
- Control: No override exists: a source scan for LICENSE_OVERRIDE and similar names finds none; test sites use `forge install --license`.
- Control status: IMPLEMENTED_TESTED
- Requirements: L02, L06
- Tests:
  - `tests/domain/enterprise/assurance/assuranceDocs.test.ts` (test text: "no license override exists in production source")
- Residual risk: none identified beyond the platform baseline

### TM-E05 A paid resolver registered without the license wrapper

- Component: RESOLVERS
- Scenario: A new paid key is registered with adminOnly or safeResolver, or is missing from the table, and works without a license.
- Control: The enumeration test fails a key that is not in the classification table, a wrapper that does not match the class, and a paid class without licensedAdminOnly.
- Control status: IMPLEMENTED_TESTED
- Requirements: L02, X04
- Tests:
  - `tests/domain/enterprise/assurance/resolverEnumeration.test.ts` (test text: "a NEW key that is not in the table fails (the CI gate)")
- Residual risk: licensedAdminOnly does not exist in the resolver registry yet: the integration owner adds it with the first paid key.

### TM-E06 Malformed license read as active

- Component: LICENSING
- Scenario: The platform changes the license shape, or a malformed value is read as truthy (active:"true", extra fields, NaN dates).
- Control: Strict parsing of the documented LicenseDetails fields; any other shape is UNKNOWN and refuses paid features; the free floor is unaffected.
- Control status: IMPLEMENTED_TESTED
- Requirements: L03
- Tests:
  - `tests/domain/enterprise/assurance/licensing.test.ts` (test text: "malformed license values fail closed")
- Residual risk: A new platform field would be treated as malformed until the documented list is extended: paying customers would lose paid features (never free features) until a release.

## Coverage by component

| Component | Threats |
|---|---|
| RESOLVERS | TM-S01, TM-S03, TM-T05, TM-R01, TM-R02, TM-I03, TM-I04, TM-D05, TM-E01, TM-E02, TM-E03, TM-E05 |
| KVS | TM-T01, TM-T02, TM-T04, TM-R03, TM-I01, TM-I05, TM-D03, TM-D04 |
| ENTITIES | TM-D06 |
| QUEUE_SCHEDULE | TM-S04, TM-D01, TM-D02, TM-D07 |
| EXPORT | TM-T03, TM-I06 |
| UI | TM-I07 |
| LICENSING | TM-S02, TM-I02, TM-E04, TM-E06 |
| BUILD_SUPPLY_CHAIN | TM-T06 |

