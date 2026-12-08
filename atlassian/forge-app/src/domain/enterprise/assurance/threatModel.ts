/**
 * Lane 5 / threat model (versioned DATA). docs/enterprise/THREAT_MODEL.md is RENDERED from this table (renderThreatModel in assuranceDocs.ts) and a test
 * compares the committed file with the rendering, so the document and the data cannot drift. STRIDE over the ACTUAL architecture of this branch:
 * resolvers, KVS, entities, queue and schedule, export, UI, licensing. It is an internal engineering artifact written by the author of the controls: it
 * has had NO independent review, it is not a penetration test, and no certification or attestation is claimed anywhere in it.
 *
 * Every threat maps to a control and to either tests (verified to exist, and to contain the named marker text) or an explicit residual risk. A control whose
 * status is not IMPLEMENTED_TESTED must carry a residual risk.
 */
export const THREAT_MODEL_VERSION = '1.0.0';
export const THREAT_MODEL_DATE = '2026-12-06';
export const THREAT_MODEL_BASIS = 'Branch enterprise/lane5-assurance on enterprise/integration e69155b2; manifest scopes read:jira-user, read:jira-work, storage:app; one function (gadget-resolver.handler); no webtrigger, no scheduledTrigger, no remote, no external egress.';

export const STRIDE = ['S', 'T', 'R', 'I', 'D', 'E'] as const;
export type Stride = typeof STRIDE[number];
export const STRIDE_NAMES: Readonly<Record<Stride, string>> = Object.freeze({ S: 'Spoofing', T: 'Tampering', R: 'Repudiation', I: 'Information disclosure', D: 'Denial of service', E: 'Elevation of privilege' });

export const COMPONENTS = ['RESOLVERS', 'KVS', 'ENTITIES', 'QUEUE_SCHEDULE', 'EXPORT', 'UI', 'LICENSING', 'BUILD_SUPPLY_CHAIN'] as const;
export type Component = typeof COMPONENTS[number];
export const COMPONENT_DESCRIPTIONS: Readonly<Record<Component, string>> = Object.freeze({
  RESOLVERS: 'The 26 literal resolver keys registered in src/gadget-resolver.ts plus the 80 keys of the enterprise modules registered through registerEnterpriseModules (safeResolver, adminOnly and licensedAdminOnly wrappers; classified in resolverClassification.ts); the only server entry point; invoked through the Forge bridge by any user who can open the app.',
  KVS: 'Forge key-value storage per installation (legacy ft:snapshot:*, ft:chain:v2:* keys and the ft:gov:v1:* enterprise families). Platform-isolated per installation; 240 KiB per value.',
  ENTITIES: 'Custom Entity Store: one entity (ftlock) holds the collection lease. Enterprise entities (review, control) are not created in this branch.',
  QUEUE_SCHEDULE: 'Async events and scheduled triggers: NOT present in the manifest today. Designed by Lane 2; scheduled and queue invocations have no user context.',
  EXPORT: 'Evidence pack zip (format 4 today) built on administrator request, and the bundled offline verifier. Leaves the application only by an administrator download.',
  UI: 'Custom UI gadget and admin page. Carries no business, permission or state-transition logic; renders what the server returns.',
  LICENSING: 'Atlassian-provided license value in the server-side resolver context (context.license). Licensing is NOT enabled in the manifest.',
  BUILD_SUPPLY_CHAIN: 'npm dependencies, the repository CI and the release guard. Out of the runtime but inside the trust boundary of what ships.',
});

export type ControlStatus = 'IMPLEMENTED_TESTED' | 'PLATFORM_PROVIDED' | 'PLANNED_OTHER_LANE' | 'NOT_IMPLEMENTED';
export interface TestRef { file: string; marker: string }
export interface Threat {
  readonly id: string;
  readonly stride: Stride;
  readonly component: Component;
  readonly title: string;
  readonly scenario: string;
  readonly control: string;
  readonly controlStatus: ControlStatus;
  readonly tests: readonly TestRef[];
  /** Required (non-empty) unless controlStatus is IMPLEMENTED_TESTED. */
  readonly residualRisk: string | null;
  readonly requirements: readonly string[];
}

const A = 'tests/domain/enterprise/assurance';
const t = (file: string, marker: string): TestRef => Object.freeze({ file, marker });
const th = (x: Threat): Threat => Object.freeze({ ...x, tests: Object.freeze([...x.tests]), requirements: Object.freeze([...x.requirements]) });

export const THREATS: readonly Threat[] = Object.freeze([
  // ---- Spoofing -----------------------------------------------------------------------------------------------------------------------------------------
  th({ id: 'TM-S01', stride: 'S', component: 'RESOLVERS', title: 'Forged administrator or identity claim in the invoke payload',
    scenario: 'A user crafts a bridge call whose payload (or whose spread top-level request fields) carries accountId, isAdmin, role or license values.',
    control: 'authorize() takes AuthorizationInputs built only from request.context by buildAuthorizationInputs; payload and top-level fields are never read; the administrator permission is asked of Jira as the invoking user.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, 'forged client-side hints are ignored')], residualRisk: null, requirements: ['X04', 'L02'] }),
  th({ id: 'TM-S02', stride: 'S', component: 'LICENSING', title: 'Forged license value',
    scenario: 'A client supplies license:{active:true} in the payload or alters view.getContext() in the browser to unlock paid features.',
    control: 'The license is read only from request.context.license (server-side); a forged value in any client-controlled location is ignored; malformed values are UNKNOWN and fail closed.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/licensing.test.ts`, 'ignores a forged license in every client-controlled location')], residualRisk: 'Whether the resolver context license is authorisation-safe for the license field specifically is documented in two pages that are not reconciled (r63 U1); a hosted check is outstanding.', requirements: ['L02', 'L03'] }),
  th({ id: 'TM-S03', stride: 'S', component: 'RESOLVERS', title: 'Forged actor object accepted as an identity',
    scenario: 'A caller passes an object shaped like an ActorRef (or a raw string) as the acting identity.',
    control: 'authorize() re-parses the actor with parseActorRef: only the exact pseudonym shape with no extra field is an identity; NONE is no identity.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, 'a forged actor object')], residualRisk: 'A caller inside the server code can still construct a well-formed pseudonym; the derivation from the resolver context identity is the integration owner\'s responsibility (buildAuthorizationInputs).', requirements: ['X04'] }),
  th({ id: 'TM-S04', stride: 'S', component: 'QUEUE_SCHEDULE', title: 'Scheduled run assumed to carry an administrator',
    scenario: 'A scheduled or queue-driven collection is authorised as if an administrator were present.',
    control: 'Scheduled gating is entitlement-only (scheduledRunGate has no administrator input); nothing in a scheduled path may call the administrator probe.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/licensing.test.ts`, 'the gate has no administrator input at all')], residualRisk: 'No scheduled trigger exists yet; the app-identity (asApp) read pattern for scheduled runs has no hosted verification (r64 EA-13).', requirements: ['S01', 'L02'] }),
  // ---- Tampering ----------------------------------------------------------------------------------------------------------------------------------------
  th({ id: 'TM-T01', stride: 'T', component: 'KVS', title: 'In-place modification of an approved, issued or locked record',
    scenario: 'Code or an operator rewrites a stored decision, approval or exception.',
    control: 'Governance records are append-only with supersession pointers and content hashes; appendRecord refuses a rewrite and replays an identical submission.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t('tests/domain/enterprise/governanceRecord.test.ts', 'append-only semantics (appendRecord)')], residualRisk: 'Enforced by Lane 1 domain functions; no resolver uses them yet, so no write path in the shipped product is covered.', requirements: ['X08', 'G06'] }),
  th({ id: 'TM-T02', stride: 'T', component: 'KVS', title: 'Whole hash chain rewritten by a party with storage write access',
    scenario: 'An attacker or operator with write access to the app storage recomputes a consistent chain.',
    control: 'None beyond SHA-256 content digests: integrity, not authenticity. The wording of every external statement says so.',
    controlStatus: 'NOT_IMPLEMENTED', tests: [], residualRisk: 'ACCEPTED: a digest is not a signature (r64 EA-22, r58 B13). Detecting a full rewrite needs an external anchor, which the no-egress constraint excludes.', requirements: ['X08', 'P01'] }),
  th({ id: 'TM-T03', stride: 'T', component: 'EXPORT', title: 'Evidence pack altered after download',
    scenario: 'A recipient or intermediary edits a file inside an exported pack, including recomputing the file hashes.',
    control: 'The bundled offline verifier recomputes file hashes and the canonical evidence hash; a one-byte change fails verification.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t('tests/ci/evidence_pack.test.ts', 'modified nested evidence data with the file hash in the manifest also rewritten'), t(`${A}/capacityTargets.test.ts`, 'oneByteChangeFails')], residualRisk: 'A digest detects change; it does not prove who produced the pack.', requirements: ['P01', 'P02'] }),
  th({ id: 'TM-T04', stride: 'T', component: 'KVS', title: 'Duplicate submission or replay creates a second record',
    scenario: 'A double click, retry or at-least-once queue delivery submits the same decision twice.',
    control: 'Record ids derive from (kind, idempotency key); a create-only write collides on a duplicate; appendRecord returns REPLAY.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t('tests/domain/enterprise/governanceRecord.test.ts', 'REPLAY'), t(`${A}/tenantIsolation.test.ts`, 'deriveIdempotencyKey output is exactly kind plus the supplied parts')], residualRisk: 'Schedule-slot idempotency for runs is Lane 2 (T7 is BLOCKED in the capacity results).', requirements: ['X05'] }),
  th({ id: 'TM-T05', stride: 'T', component: 'RESOLVERS', title: 'Module-level state shared across invocations',
    scenario: 'A cache, counter or registry at module level is written by one invocation and read by another (possibly another installation) in the same warm runtime.',
    control: 'Enterprise modules keep no module-level mutable state: a static scanner (tested against hostile samples) runs over every file in src/domain/enterprise on every CI run, and a two-tenant run of the real collector proves no residue.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/tenantIsolation.test.ts`, 'no finding in any file (a module added by another lane is scanned automatically)')], residualRisk: 'The scanner covers src/domain/enterprise only; legacy modules outside it are not scanned.', requirements: ['X11', 'EA-15'] }),
  th({ id: 'TM-T06', stride: 'T', component: 'BUILD_SUPPLY_CHAIN', title: 'Vulnerable or malicious dependency',
    scenario: 'A production dependency with a known Critical or High advisory, or a compromised package, ships in the bundle.',
    control: 'Exact version pins, lockfile, npm audit in CI history (X14). This lane adds no dependency and does not touch package.json or the lockfile.',
    controlStatus: 'NOT_IMPLEMENTED', tests: [], residualRisk: 'No current-SHA npm audit output is retained (r64 EA-07, PARTIAL); a release gate is a zero-spend action for the integration owner.', requirements: ['X14', 'EA-07'] }),
  // ---- Repudiation --------------------------------------------------------------------------------------------------------------------------------------
  th({ id: 'TM-R01', stride: 'R', component: 'RESOLVERS', title: 'An authorisation decision cannot be attributed afterwards',
    scenario: 'A user denies having been allowed or refused an action; there is no record.',
    control: 'authorizeAudited returns an AuditEvent value (pseudonym, capability, outcome, reason code, UTC time, stable id) for every decision; the caller appends it to the governed history.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, 'audit event for every decision')], residualRisk: 'Persisting the events is outside this lane; the identity model behind the pseudonym is undecided and no identity persistence is approved (DEFERRED_OWNER_CONNECTIVITY).', requirements: ['X07', 'E09'] }),
  th({ id: 'TM-R02', stride: 'R', component: 'RESOLVERS', title: 'Self-approval',
    scenario: 'The same person records a decision and approves it, then disputes the separation.',
    control: 'APPROVE runs an injected separation hook last; SAME_ACTOR, UNKNOWN, a throwing or malformed hook all refuse with SELF_APPROVAL_PROHIBITED.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, 'self-approval prohibition hook')], residualRisk: 'The single-administrator policy (block, or flag SINGLE_ADMIN) is an owner decision and is not encoded; the hook proves separation only to the extent the stored originator pseudonym is trustworthy.', requirements: ['E09', 'G05'] }),
  th({ id: 'TM-R03', stride: 'R', component: 'KVS', title: 'Deletion of stored evidence leaves no trace',
    scenario: 'An administrator deletes all evidence and later denies it, or a customer asks what was deleted.',
    control: 'The deletion tool reports outcome codes and proof states (DELETED / PROVEN); the existing tool logs outcome codes only.',
    controlStatus: 'NOT_IMPLEMENTED', tests: [], residualRisk: 'No audit event is appended for a deletion (the history it would live in is itself deleted); the exception to append-only for the DPA deletion is justified in the privacy assessment, not enforced by a record.', requirements: ['X07', 'P06'] }),
  // ---- Information disclosure ---------------------------------------------------------------------------------------------------------------------------
  th({ id: 'TM-I01', stride: 'I', component: 'KVS', title: 'Cross-installation leakage',
    scenario: 'Data of installation A becomes readable in installation B through a shared key, shared module memory or a tenant identifier in a key.',
    control: 'Storage is scoped per installation by the platform; this app adds no tenant id to any key (tested), no module-level state in enterprise modules (tested), and the real collector run for tenant A then tenant B leaves nothing of A in B (tested).',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/tenantIsolation.test.ts`, 'tenant B stores nothing of tenant A')], residualRisk: 'Per-installation isolation itself is Atlassian-provided and is not independently verified here; the claim "tenant isolation verified" stays prohibited (r64 EA-15).', requirements: ['X11', 'EA-15'] }),
  th({ id: 'TM-I02', stride: 'I', component: 'LICENSING', title: 'A non-administrator learns the entitlement state',
    scenario: 'An ordinary user probes a paid resolver to learn whether the site is licensed, or in a trial.',
    control: 'Order identity, tenant, administrator, license: a non-administrator gets NOT_ADMINISTRATOR whatever the license; the license value is not even parsed before the administrator check passes.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, 'NEVER learns entitlement detail')], residualRisk: 'A delegated role holder who is not an administrator sees LICENSE_REQUIRED (role delegation is off by default).', requirements: ['L02', 'X04'] }),
  th({ id: 'TM-I03', stride: 'I', component: 'RESOLVERS', title: 'Raw account identifiers in audit events or logs',
    scenario: 'An accountId, name or e-mail reaches an audit event, a log line or an error message.',
    control: 'The authorisation module accepts only the pseudonym and its audit events carry no raw identifier (tested); keys and idempotency keys refuse identifier shapes.',
    controlStatus: 'PLANNED_OTHER_LANE', tests: [t(`${A}/authorize.test.ts`, 'a missing identity is recorded with NO_ACTOR')], residualRisk: 'A log-scrape test over the whole product and every future write path (r63 criterion 16) does not exist yet; legacy log lines are not audited by this lane.', requirements: ['X01', 'EA-14'] }),
  th({ id: 'TM-I04', stride: 'I', component: 'RESOLVERS', title: 'Evidence-derived data served by resolvers without an administrator wrapper',
    scenario: 'A non-administrator invokes getStatusSnapshot, getSnapshotVariant, getDashboardSnapshotV1, ft_getDashboardState_v1, ft_getRuntimeProof_v1, ft_getEnterpriseGovernanceState_v1 or ft_getEnterpriseSellabilityPanels_v1 through the bridge.',
    control: 'The seven keys are recorded as expected to move to ADMIN; the corrective release branch gates evidence-bearing reads separately. In-handler gating already withholds the summary, history and comparison from non-administrators (ft_getDashboardState_v1).',
    controlStatus: 'PLANNED_OTHER_LANE', tests: [t(`${A}/resolverEnumeration.test.ts`, 'the keys expected to move to ADMIN are exactly the evidence-bearing reads')], residualRisk: 'Until the corrective release ships the wrapper change, these keys are reachable by any user who can open the app; hosted behaviour of the in-handler gates is HOSTED_UNVERIFIED.', requirements: ['X04', 'EA-01'] }),
  th({ id: 'TM-I05', stride: 'I', component: 'KVS', title: 'Personal data inside justification free text',
    scenario: 'An administrator types a name or e-mail into a decision or exception justification; it is stored in an append-only record and appears in packs.',
    control: 'Not built. Planned: reason codes, optional capped free text with an on-screen warning, never logged (X02). No justification field exists in this branch.',
    controlStatus: 'NOT_IMPLEMENTED', tests: [], residualRisk: 'MANDATORY_COMPLIANCE_BLOCKER for any release of the feature (r64 section 3.3) until the redaction rule for append-only records and the personal-data reporting answer are settled (DEFERRED_OWNER_CONNECTIVITY).', requirements: ['X02', 'X03'] }),
  th({ id: 'TM-I06', stride: 'I', component: 'EXPORT', title: 'Evidence pack shared beyond its purpose',
    scenario: 'A downloaded pack is forwarded to a party that should not see group-to-project access detail.',
    control: 'Export is administrator-only and an explicit download; contents are classified per file (X10) and the pack carries no personal identifiers.',
    controlStatus: 'NOT_IMPLEMENTED', tests: [], residualRisk: 'ACCEPTED: after download the app has no control over onward sharing (DPA s12 says so); the classification table for pack files is not part of this lane.', requirements: ['X10', 'P01'] }),
  th({ id: 'TM-I07', stride: 'I', component: 'UI', title: 'Error responses leak internals',
    scenario: 'A thrown error reaches the browser with a stack trace, a key name or tenant data.',
    control: 'safeResolver wraps every handler and returns a fixed customer-safe envelope; the log line carries the handler name and a truncated message.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t('tests/backbone_resolver_no_throw.test.ts', 'Resolver Error Payload Structure')], residualRisk: 'The truncated internal message goes to the Forge log, which is Atlassian-hosted; log content classification is part of the open log-scrape work (TM-I03).', requirements: ['X04'] }),
  // ---- Denial of service --------------------------------------------------------------------------------------------------------------------------------
  th({ id: 'TM-D01', stride: 'D', component: 'QUEUE_SCHEDULE', title: 'Runaway schedule or manual spam consumes quota',
    scenario: 'A saved hourly schedule, a double click loop or a script drives collections far above what the Jira pool and KVS can bear.',
    control: 'CostGuard: minimum schedule interval by class, manual-run rate limit with duplicate-click handling, per-collection call, point, byte and time budgets, circuit breaker, kill switch; every trip is a ledger entry and a banner and never deletes data.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/costGuard.test.ts`, 'a runaway hourly schedule on a LARGE install is held')], residualRisk: 'The guard is pure and not wired into any resolver or trigger; budgets are MODEL_DERIVED or ASSUMPTION (r64 U-list).', requirements: ['S04', 'S05'] }),
  th({ id: 'TM-D02', stride: 'D', component: 'QUEUE_SCHEDULE', title: 'One installation exhausts the Jira points pool shared by all installations',
    scenario: 'The default pool is per app across tenants; one large collection can consume it and starve every other customer.',
    control: 'Identical conservative local rules in every installation (budgets, intervals, breaker). Forge offers no cross-tenant coordinator, so no global fairness can be enforced.',
    controlStatus: 'NOT_IMPLEMENTED', tests: [t(`${A}/costGuard.test.ts`, 'budgets by size class')], residualRisk: 'HIGH for a multi-tenant app on the shared pool (r64 F06P, U1): isolation between customers is false on Tier 1. Mitigation needs the per-tenant pool (Tier 2) from Atlassian, an owner action not taken here.', requirements: ['S04'] }),
  th({ id: 'TM-D03', stride: 'D', component: 'KVS', title: 'Retained evidence fills the storage budget',
    scenario: 'Frequent collections grow stored evidence until writes fail or cost grows without bound.',
    control: 'Retained-evidence cap per class with 80% banner, 95% export-and-compaction offer, 100% refusal of NEW collections; nothing is ever deleted by the guard.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/costGuard.test.ts`, 'storage cap trip against the KVS double')], residualRisk: 'Compaction itself is not built; the cap values are an ASSUMPTION (r64 U4).', requirements: ['S05', 'P03'] }),
  th({ id: 'TM-D04', stride: 'D', component: 'KVS', title: 'A history index or snapshot above 240 KiB permanently blocks collection',
    scenario: 'Defects F01 and F02: a value over the platform limit fails after the chain entry was written, leaves orphan entries, and every later collection fails.',
    control: 'Lane 1 shipped paged history and sharded evidence domain code (planShards, historyPages) for later wiring; the capacity results record the current product as BLOCKED, not weakened.',
    controlStatus: 'PLANNED_OTHER_LANE', tests: [t(`${A}/capacityTargets.test.ts`, 'T3 storage')], residualRisk: 'The shipped collector still has the defects until Lane 1/2 integration; see r64 safety assessment F01, F02, F07.', requirements: ['P03', 'S02'] }),
  th({ id: 'TM-D05', stride: 'D', component: 'RESOLVERS', title: 'A throttled permission check locks administrators out',
    scenario: 'Jira answers the mypermissions call with 429 or 5xx; the check is read as "not an administrator" (finding F06G).',
    control: 'interpretMyPermissionsResponse maps a non-OK status to ERROR and the decision to PERMISSION_CHECK_FAILED (retryable), never to NOT_ADMINISTRATOR.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, '429, 5xx, 401 and 403 are ERROR')], residualRisk: 'The shipped isJiraAdmin still maps every error to false; replacing it is an integration change outside this lane.', requirements: ['X04'] }),
  th({ id: 'TM-D06', stride: 'D', component: 'ENTITIES', title: 'A killed collection leaves its lease held',
    scenario: 'A function killed at the time limit cannot release the ftlock lease; the next collection is refused until the lease expires.',
    control: 'Lease expiry (120 s) with compare-and-swap takeover; the retry after expiry succeeds in every measured cell.',
    controlStatus: 'PLATFORM_PROVIDED', tests: [t(`${A}/capacityTargets.test.ts`, 'T6 failure recovery at every write boundary')], residualRisk: 'ACCEPTED: the lease is shorter than a 900 s invocation (F09); the scheduled design must lengthen it (Lane 2).', requirements: ['X06', 'S03'] }),
  th({ id: 'TM-D07', stride: 'D', component: 'QUEUE_SCHEDULE', title: 'An unlicensed install keeps consuming scheduled capacity',
    scenario: 'A lapsed subscription keeps its hourly pump running and spending Jira points and storage.',
    control: 'scheduledRunGate: no Jira call, one ledger entry per UTC day; chunkBoundaryGate stops a run at the next chunk boundary with ABORTED_LICENSE.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/licensing.test.ts`, 'mid-run flip')], residualRisk: 'Pure functions: no scheduled trigger exists and filter.appIsLicensed is not configured. Whether scheduled contexts carry the license is UNVERIFIED (r63 U3).', requirements: ['L03', 'S01', 'T8'] }),
  // ---- Elevation of privilege ---------------------------------------------------------------------------------------------------------------------------
  th({ id: 'TM-E01', stride: 'E', component: 'RESOLVERS', title: 'Non-administrator invokes a privileged operation',
    scenario: 'A user who can open the gadget calls collection, export, deletion or configuration keys directly through the bridge.',
    control: 'Fourteen keys are registered through adminOnly (global ADMINISTER permission read from Jira as the invoking user, fail closed). The enumeration test pins every key to its wrapper class.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/resolverEnumeration.test.ts`, 'the deletion, collection and export resolvers (free floor) are administrator-only'), t('tests/ci/privileged_resolvers_rbac.test.ts', 'FORBIDDEN')], residualRisk: 'Hosted administrator-versus-non-administrator behaviour is HOSTED_UNVERIFIED (r64 EA-33).', requirements: ['X04', 'EA-01'] }),
  th({ id: 'TM-E02', stride: 'E', component: 'RESOLVERS', title: 'Revoked administrator keeps access',
    scenario: 'A user loses the ADMINISTER permission but a cached decision keeps granting access.',
    control: 'authorize() asks the permission service on every call and keeps no state; a permission revoked between two calls is visible on the second.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, 'administrator permission revoked between calls')], residualRisk: 'Records written while the user was an administrator remain a historical fact (r58 B10); this is intended.', requirements: ['X04'] }),
  th({ id: 'TM-E03', stride: 'E', component: 'RESOLVERS', title: 'Role delegation widens access',
    scenario: 'A role slot grants more than intended or a malformed slot list is read as granted.',
    control: 'Role delegation is OFF by default; only ADMIN_OR_ROLE capabilities honour a slot, only the matching slot counts, malformed lists grant nothing, administrator-only capabilities ignore slots.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/authorize.test.ts`, 'role slots (groundwork, off by default')], residualRisk: 'How slots are assigned and stored is not built and needs an owner decision.', requirements: ['E09', 'G03'] }),
  th({ id: 'TM-E04', stride: 'E', component: 'LICENSING', title: 'License bypass through an override',
    scenario: 'An environment variable, flag or hidden resolver turns paid features on without a license.',
    control: 'No override exists: a source scan for LICENSE_OVERRIDE and similar names finds none; test sites use `forge install --license`.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/assuranceDocs.test.ts`, 'no license override exists in production source')], residualRisk: null, requirements: ['L02', 'L06'] }),
  th({ id: 'TM-E05', stride: 'E', component: 'RESOLVERS', title: 'A paid resolver registered without the license wrapper',
    scenario: 'A new paid key is registered with adminOnly or safeResolver, or is missing from the table, and works without a license.',
    control: 'The enumeration test fails a key that is not in the classification table, a wrapper that does not match the class, and a paid class without licensedAdminOnly.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/resolverEnumeration.test.ts`, 'a NEW key that is not in the table fails (the CI gate)')], residualRisk: 'licensedAdminOnly does not exist in the resolver registry yet: the integration owner adds it with the first paid key.', requirements: ['L02', 'X04'] }),
  th({ id: 'TM-E06', stride: 'E', component: 'LICENSING', title: 'Malformed license read as active',
    scenario: 'The platform changes the license shape, or a malformed value is read as truthy (active:"true", extra fields, NaN dates).',
    control: 'Strict parsing of the documented LicenseDetails fields; any other shape is UNKNOWN and refuses paid features; the free floor is unaffected.',
    controlStatus: 'IMPLEMENTED_TESTED', tests: [t(`${A}/licensing.test.ts`, 'malformed license values fail closed')], residualRisk: 'A new platform field would be treated as malformed until the documented list is extended: paying customers would lose paid features (never free features) until a release.', requirements: ['L03'] }),
]);

export const threatById = (id: string): Threat | null => THREATS.find((x) => x.id === id) ?? null;
