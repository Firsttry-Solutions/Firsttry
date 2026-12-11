/**
 * Lane 5 / enterprise assurance matrix (living DATA). docs/enterprise/ENTERPRISE_ASSURANCE_MATRIX.md is rendered from this table and compared with the
 * committed file by a test. Rows reference the r64 matrix (r64_enterprise_assurance_matrix.md, private) by ID; titles are short paraphrases, not quotes.
 *
 * STATUS LABELS (a status is a claim about evidence in THIS repository, not about Atlassian's view):
 *   MET_WITH_EVIDENCE  a test or a file in this repository proves it; every evidence entry is checked to exist (and a test marker to appear in its file).
 *   DOC_SUPPORTED      supported only by a document outside the repository (private research, Atlassian page); not proven by this branch.
 *   PARTIAL            some of the requirement is proven; the gap is named.
 *   NOT_MET            no evidence; the gap is named.
 *   NOT_ASSESSED       not examined by this lane.
 *   NOT_APPLICABLE     the requirement does not apply to this architecture (reason given).
 * NOTHING in this table claims, or may be read as claiming, SOC 2, ISO 27001, a penetration test, Atlassian Enterprise Certified status, Cloud Fortified,
 * or any independent attestation: rows EA-40 to EA-58 are NOT_MET or NOT_ASSESSED by construction and a test enforces it.
 */
export const ASSURANCE_MATRIX_VERSION = '1.0.0';
export const ASSURANCE_MATRIX_DATE = '2026-12-06';

export const MATRIX_STATUSES = ['MET_WITH_EVIDENCE', 'DOC_SUPPORTED', 'PARTIAL', 'NOT_MET', 'NOT_ASSESSED', 'NOT_APPLICABLE'] as const;
export type MatrixStatus = typeof MATRIX_STATUSES[number];
export type MatrixTier = 'MM' | 'ER' | 'FC';
export interface Evidence { readonly kind: 'test' | 'file'; readonly path: string; readonly marker: string | null }
export interface MatrixRow {
  readonly id: string;
  readonly title: string;
  readonly tier: MatrixTier;
  /** Status in the r64 matrix (2026-12-05), for traceability of any change. */
  readonly r64Status: string;
  readonly status: MatrixStatus;
  readonly evidence: readonly Evidence[];
  readonly note: string;
  readonly ownerDependency: string;
}

const test = (path: string, marker: string): Evidence => Object.freeze({ kind: 'test', path, marker });
const file = (path: string): Evidence => Object.freeze({ kind: 'file', path, marker: null });
const row = (id: string, tier: MatrixTier, title: string, r64Status: string, status: MatrixStatus, evidence: Evidence[], note: string, ownerDependency = 'none'): MatrixRow =>
  Object.freeze({ id, tier, title, r64Status, status, evidence: Object.freeze(evidence), note, ownerDependency });

const A = 'tests/domain/enterprise/assurance';
const DOCS = `${A}/assuranceDocs.test.ts`;
const RF = 'tests/domain/enterprise/runtimeF';

export const MATRIX_ROWS: readonly MatrixRow[] = Object.freeze([
  // ---- Marketplace mandatory (MM) ---------------------------------------------------------------------------------------------------------------------
  row('EA-01', 'MM', 'Authenticate and authorise every request', 'PARTIAL', 'PARTIAL', [test(`${A}/resolverEnumeration.test.ts`, 'no violation: every key is in the table'), test(`${A}/authorize.test.ts`, 'forged client-side hints are ignored'), test('tests/ci/privileged_resolvers_rbac.test.ts', 'FORBIDDEN'), test(`${RF}/authRuntime.test.ts`, 'identity first: no verified accountId'), test(`${RF}/registrationGate.test.ts`, 'every registered key (demo + loaded modules) refuses')], 'Enumeration of all 26 keys and the central decision module are LOCAL_PROVEN; every enterprise key registered through the registry runs identity, tenant, administrator, licence and separation in that order (LOCAL_PROVEN over harness doubles). Seven evidence-bearing read keys are served without an administrator wrapper until the corrective release gates them. Hosted administrator boundary is HOSTED_UNVERIFIED.', 'owner (hosted check on a development site)'),
  row('EA-02', 'MM', 'Request only needed scopes', 'MET_WITH_EVIDENCE', 'MET_WITH_EVIDENCE', [test(DOCS, 'manifest scopes are exactly read:jira-user, read:jira-work, storage:app'), file('manifest.yml')], 'Reopens if any scope is added (a personal-data reporting scope is not assumed). Scope justification text in the earlier form is stale (r64).', 'portal (re-declare justification)'),
  row('EA-03', 'MM', 'Secrets stored securely, never in source or logs', 'NOT_ASSESSED', 'PARTIAL', [file('tools/secret_scan.mjs'), file('tools/secret_scan_allowlist.json'), test(`${RF}/assuranceTooling.test.ts`, 'the tracked tree has NO un-allow-listed finding'), test(`${RF}/logProtection.test.ts`, 'no identifier, free text, seal or secret reaches any log line')], 'A pattern and entropy scan over tracked files finds only triaged fixtures (24 allow-listed with a justification each); the enterprise surface logs no identifier, seal or secret on hostile paths. A heuristic scan is not proof, history was not scanned, legacy product logging was not covered, and Forge secret storage is not used (no secret is stored).'),
  row('EA-04', 'MM', 'TLS and HSTS for traffic', 'NOT_APPLICABLE', 'NOT_APPLICABLE', [], 'No partner-controlled endpoint (no webtrigger, no remote). Do not claim; cite Atlassian only.'),
  row('EA-05', 'MM', 'Encryption at rest outside Atlassian products', 'NOT_APPLICABLE', 'NOT_APPLICABLE', [], 'No storage outside Atlassian Forge hosted storage.'),
  row('EA-06', 'MM', 'Validate untrusted input on all write paths', 'NOT_ASSESSED', 'PARTIAL', [test(`${A}/licensing.test.ts`, 'licensing configuration is injected and validated'), test(`${A}/costGuard.test.ts`, 'invalid input (unknown class, bad time, corrupt state) is refused'), test(`${RF}/registrationGate.test.ts`, 'refuses')], 'Registration validates every module (class, capability, feature, attribution, hooks) before defining a key. New pure modules validate their input and refuse malformed values. Existing write resolvers were not reviewed by this lane; no new write resolver exists.'),
  row('EA-07', 'MM', 'No known Critical or High vulnerable libraries; CI scanning', 'PARTIAL', 'PARTIAL', [file('tools/dependency_audit.mjs'), test(`${RF}/assuranceTooling.test.ts`, 'WITHOUT a snapshot the status is DEPENDENCY_AUDIT_NOT_PERFORMED')], 'An offline lockfile inventory tool exists (every registry package carries integrity). The network audit was NOT performed (DEPENDENCY_AUDIT_NOT_PERFORMED) and no advisory snapshot is committed: no vulnerability-free claim. No dependency was added.'),
  row('EA-08', 'MM', 'No end-of-life runtime', 'NOT_ASSESSED', 'NOT_ASSESSED', [file('manifest.yml')], 'Runtime value is in the manifest (nodejs22.x); it was not compared with the Forge-supported list by this lane.'),
  row('EA-09', 'MM', 'No collection of Atlassian user credentials', 'MET_WITH_EVIDENCE', 'DOC_SUPPORTED', [], 'Supported by private research (r64); read-only scopes shown by EA-02. Not proven by a test in this branch.'),
  row('EA-10', 'MM', 'Security bug fix policy timeframes', 'NOT_MET', 'NOT_MET', [], 'No internal triage or patch procedure sized to the deadlines. Owner and integration owner.', 'owner'),
  row('EA-11', 'MM', 'Incident notification to Atlassian (24 h), registered contacts', 'NOT_MET', 'NOT_MET', [], 'No runbook, no phone or tested channel. Outside this lane.', 'owner, portal'),
  row('EA-12', 'MM', 'Named security contact with ecosystem account', 'PARTIAL', 'PARTIAL', [], 'Provisional mailbox, unverified.', 'portal'),
  row('EA-13', 'MM', 'Default asUser; verify permissions before asApp', 'PARTIAL', 'PARTIAL', [test(`${A}/licensing.test.ts`, 'the gate has no administrator input at all'), test(`${RF}/adapters.test.ts`, 'the request-scoped probe never calls the transport without a verified invoking user')], 'The as-user probe is only called with a verified invoking user and never in a scheduled context (LOCAL_PROVEN). The scheduled gate takes no administrator input and the design forbids assuming one. The asApp-after-check pattern is consistent but has no hosted verification.'),
  row('EA-14', 'MM', 'Logs exclude personal data', 'PARTIAL', 'PARTIAL', [test(`${A}/authorize.test.ts`, 'audit event for every decision'), test(`${RF}/logProtection.test.ts`, 'no identifier, free text, seal or secret reaches any log line')], 'Authorisation audit events carry the pseudonym only (tested) and a console-capture test over every registered enterprise key and hostile path finds no identifier, free text, seal or secret. The legacy product resolvers are not covered by that test.'),
  row('EA-15', 'MM', 'Strict tenant isolation at runtime', 'PARTIAL', 'PARTIAL', [test(`${A}/tenantIsolation.test.ts`, 'tenant B stores nothing of tenant A'), test(`${A}/tenantIsolation.test.ts`, 'no finding in any file (a module added by another lane is scanned automatically)'), test(`${RF}/tenantSurface.test.ts`, 'tenant B stores nothing of tenant A'), test(`${RF}/tenantSurface.test.ts`, 'a cross-tenant request')], 'The registered enterprise surface was run for two installations without residue and a cross-tenant request is refused before any effect (LOCAL_PROVEN). No tenant id in any key, no module-level state in enterprise modules, and a two-tenant run of the real collector leaves no residue (LOCAL_PROVEN). Per-installation isolation is Atlassian-provided; the claim "tenant isolation verified" stays prohibited.'),
  row('EA-16', 'MM', 'No child processes or dynamic code; parameterised queries', 'NOT_ASSESSED', 'PARTIAL', [test(`${A}/tenantIsolation.test.ts`, 'no enterprise module imports Forge storage, the network or the process environment'), test(`${RF}/tenantSurface.test.ts`, 'no source file of the whole app (outside tests and generated bundles) imports child_process')], 'A test finds no child_process, eval or new Function in application source (outside tests and the generated verifier bundle). Parameterised-query practice and non-enterprise write paths were not assessed.'),
  row('EA-17', 'MM', 'Privacy and security tab consistent with the app', 'PARTIAL', 'PARTIAL', [file('docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md')], 'Element-by-element assessment prepared. Personal-data reporting answer is DEFERRED_OWNER_CONNECTIVITY: no answer is assumed and no form is changed.', 'Atlassian (written answer), portal'),
  row('EA-18', 'MM', 'Paid listing prerequisites', 'NOT_MET', 'NOT_MET', [], 'Pending owner actions (partner verification, payout, written confirmation, re-approval). Licensing is not enabled in the manifest by this lane.', 'portal, Atlassian'),
  // ---- Enterprise readiness (ER) ----------------------------------------------------------------------------------------------------------------------
  row('EA-20', 'ER', 'Segregation of duties enforced server-side', 'NOT_MET', 'PARTIAL', [test(`${A}/authorize.test.ts`, 'self-approval prohibition hook'), test(`${RF}/authRuntime.test.ts`, 'DIFFERENT_ACTOR allows; SAME_ACTOR, UNKNOWN and a throwing hook are SELF_APPROVAL_PROHIBITED')], 'The decision hook exists, is reachable through the registry as a per-key module hook, and refuses SAME_ACTOR, UNKNOWN and failures. The feature, the identity model and the single-administrator policy are not built or decided. Do not claim "segregation of duties enforced".', 'Atlassian (identity model), owner (single-admin policy)'),
  row('EA-21', 'ER', 'Append-only governed decisions, idempotent writes, optimistic concurrency', 'NOT_MET', 'PARTIAL', [test('tests/domain/enterprise/governanceRecord.test.ts', 'append-only semantics (appendRecord)')], 'Lane 1 domain functions are LOCAL_PROVEN; no resolver or store write path uses them yet.'),
  row('EA-22', 'ER', 'Secure storage and integrity of evidence (narrow statement)', 'MET_WITH_EVIDENCE', 'MET_WITH_EVIDENCE', [test('tests/ci/evidence_pack.test.ts', 'modified nested evidence data with the file hash in the manifest also rewritten')], 'Only the narrow statement: SHA-256 content digests and a bundled offline verifier detect change. A digest is not a signature; it does not prove authenticity.'),
  row('EA-23', 'ER', 'Threat modelling', 'NOT_MET', 'PARTIAL', [file('docs/enterprise/THREAT_MODEL.md'), test(DOCS, 'every threat maps to a control and to a test or an explicit residual risk')], 'A STRIDE-style model of the actual architecture exists and is consistency-tested against the repository. It was written by the author of the controls and has had no independent review: no external claim "threat modelled".'),
  row('EA-24', 'ER', 'Recovery, backup and continuity', 'NOT_MET', 'NOT_MET', [], 'No vendor RPO or RTO; customer export is the only app-level recovery. State plainly; do not write a continuity promise.'),
  row('EA-25', 'ER', 'Accessibility conformance', 'NOT_MET', 'NOT_MET', [file('docs/enterprise/ACCESSIBILITY_CHECKLIST.md')], 'A WCAG 2.2 AA self-review checklist is prepared. No review has been performed; no conformance, VPAT or "accessible" claim.', 'none for self-assessment; an independent audit would need owner approval'),
  row('EA-26', 'ER', 'Retention and deletion statements consistent with code', 'NOT_MET', 'PARTIAL', [file('docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md'), test(DOCS, 'every enterprise key family appears in the privacy assessment')], 'Every new key family has a retention and deletion statement and the deletion-coverage rows mark every family wired (R66 integration A); R74 finding: the REMEDIATION_LINK entity cells are not reached by delete-all (DE-19). Legacy documentation pages still disagree with code (outside this lane).'),
  row('EA-27', 'ER', 'Data residency', 'PARTIAL', 'PARTIAL', [file('manifest.yml')], 'The manifest declares no external egress, so all data stays in Forge hosted storage. Form answers and the Atlassian wording were not re-read here.', 'portal'),
  row('EA-28', 'ER', 'Privacy and subprocessor disclosure', 'PARTIAL', 'PARTIAL', [], 'Outside this lane (contract texts unpublished; legal entity name pending).', 'portal, owner'),
  row('EA-29', 'ER', 'Customer support process and response', 'NOT_MET', 'NOT_MET', [], 'No monitored role-separated support; claim none.', 'owner'),
  row('EA-30', 'ER', 'Trust documentation consistent with code and claims', 'PARTIAL', 'PARTIAL', [test(DOCS, 'the four enterprise documents make no certification, attestation or penetration-test claim')], 'The documents of this lane are claim-scanned. Legacy trust pages are outside this lane.'),
  row('EA-31', 'ER', 'Procurement questionnaire readiness', 'NOT_MET', 'PARTIAL', [file('docs/enterprise/ENTERPRISE_ASSURANCE_MATRIX.md')], 'This matrix is an evidence-pointer set a questionnaire answer can cite; it is not an answer bank.'),
  row('EA-32', 'ER', 'Secure SDLC, change management, release gating', 'PARTIAL', 'PARTIAL', [test(DOCS, 'no license override exists in production source')], 'Repository gates exist; no policy document. CI state of the base lineage is outside this lane.'),
  row('EA-33', 'ER', 'Hosted verification of administrator boundary and coverage semantics', 'NOT_MET', 'NOT_MET', [], 'Everything here is REPRODUCED_IN_HARNESS or LOCAL_PROVEN; nothing was exercised on a real tenant (no Atlassian or Jira call was made).', 'owner'),
  row('EA-34', 'ER', 'Claims governance', 'MET_WITH_EVIDENCE', 'MET_WITH_EVIDENCE', [file('tools/truth_claims_gate.mjs'), file('tools/claims_denylist.json'), test(DOCS, 'the four enterprise documents make no certification, attestation or penetration-test claim')], 'Existing truth gate and denylist, plus the claim scan of this lane\'s documents.'),
  row('EA-35', 'ER', 'Status page and public incident process', 'NOT_MET', 'NOT_MET', [], 'None. Decide only if pursuing the certification program.', 'owner'),
  // ---- Formal certification criteria (FC): none is met or claimed ----------------------------------------------------------------------------------
  row('EA-40', 'FC', 'Certification program eligibility and application', 'NOT_ASSESSED', 'NOT_ASSESSED', [], 'Not applied for; no claim.', 'owner'),
  row('EA-41', 'FC', 'Annual penetration test report', 'NOT_MET', 'NOT_MET', [], 'No penetration test has been performed. This lane produced an internal threat model, which is not a penetration test.', 'owner (paid)'),
  row('EA-42', 'FC', 'Public bug bounty', 'NOT_MET', 'NOT_MET', [], 'None.', 'owner (paid)'),
  row('EA-43', 'FC', 'Architecture and data-flow diagram for data outside Atlassian', 'NOT_APPLICABLE', 'NOT_APPLICABLE', [], 'No data outside Atlassian.'),
  row('EA-44', 'FC', 'No Connect modules in the manifest', 'MET_WITH_EVIDENCE', 'MET_WITH_EVIDENCE', [test(DOCS, 'the manifest declares no Connect module, no web trigger, no remote and no external permission, and only the collection-plane scheduled trigger and queue consumer'), file('manifest.yml')], 'Re-verify at every release SHA.'),
  row('EA-45', 'FC', 'Outbound domains listed; subprocessors public', 'MET_WITH_EVIDENCE', 'MET_WITH_EVIDENCE', [test(DOCS, 'the manifest declares no Connect module, no web trigger, no remote and no external permission, and only the collection-plane scheduled trigger and queue consumer')], 'The manifest declares no external egress. Publication of the subprocessor list is outside this lane (PARTIAL).'),
  row('EA-46', 'FC', '24/5 security mailbox and emergency phone', 'NOT_MET', 'NOT_MET', [], 'None.', 'owner'),
  row('EA-47', 'FC', 'Critical customer issues answered within a defined window', 'NOT_MET', 'NOT_MET', [], 'No capacity commitment is made or implied.', 'owner'),
  row('EA-48', 'FC', 'Public trust centre from a supported provider', 'NOT_MET', 'NOT_MET', [], 'None.', 'owner (paid)'),
  row('EA-49', 'FC', 'SOC 2 or ISO 27001 report shown on the trust centre', 'NOT_MET', 'NOT_MET', [], 'No audit and no controls programme. No attestation of any kind is claimed anywhere in this repository by this lane.', 'owner (paid)'),
  row('EA-50', 'FC', 'Data residency (pinning and migration)', 'MET_WITH_EVIDENCE', 'DOC_SUPPORTED', [], 'Follows from the hosted-storage-only architecture per Atlassian documentation; the wording was not re-read by this lane.', 'portal'),
  row('EA-51', 'FC', 'Public retention and deletion policy for egressed data', 'NOT_APPLICABLE', 'NOT_APPLICABLE', [], 'No egressed data.'),
  row('EA-52', 'FC', 'Public privacy policy on the main domain', 'NOT_MET', 'NOT_MET', [], 'Unpublished.', 'owner, portal'),
  row('EA-53', 'FC', 'Public VPAT', 'NOT_MET', 'NOT_MET', [file('docs/enterprise/ACCESSIBILITY_CHECKLIST.md')], 'No VPAT exists; the checklist is not a VPAT.'),
  row('EA-54', 'FC', 'AI usage policy if the app uses AI', 'NOT_APPLICABLE', 'NOT_APPLICABLE', [], 'No AI is used.'),
  row('EA-55', 'FC', 'Cloud Fortified program', 'NOT_APPLICABLE', 'NOT_APPLICABLE', [], 'Program closed to new submissions; never claim.'),
  row('EA-56', 'FC', 'Runs on Atlassian badge', 'PARTIAL', 'PARTIAL', [test(DOCS, 'the manifest declares no Connect module, no web trigger, no remote and no external permission, and only the collection-plane scheduled trigger and queue consumer')], 'This lineage\'s manifest.yml declares one scheduledTrigger (ft-collection-pump, interval hour; a no-op unless an administrator opted in and the installation is licensed) and one queue consumer (ft-collection-wake); the production 3.0.0 manifest declares neither, so a trigger-free posture holds for production 3.0.0 only, not for this lineage. Neither module is a web trigger, a remote, an external permission or a Connect module. Whether these two modules and the rest of the manifest meet the Runs on Atlassian criteria was not checked (forge eligibility was not run), and whether the badge is shown on the live listing was not checked: no claim until seen.', 'portal'),
  row('EA-57', 'FC', 'Stand-alone SOC 2', 'NOT_ASSESSED', 'NOT_ASSESSED', [], 'No programme.', 'owner (paid)'),
  row('EA-58', 'FC', 'Stand-alone ISO/IEC 27001', 'NOT_ASSESSED', 'NOT_ASSESSED', [], 'No programme.', 'owner (paid)'),
]);

export const rowById = (id: string): MatrixRow | null => MATRIX_ROWS.find((r) => r.id === id) ?? null;
