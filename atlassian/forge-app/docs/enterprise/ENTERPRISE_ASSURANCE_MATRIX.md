# FirstTry Evidence: enterprise assurance matrix (living, internal)

Version 1.0.0, 2026-12-06. Generated from `src/domain/enterprise/assurance/assuranceMatrix.ts`; a test compares this file with the rendering, so edit the data, not this file.

Rows reference the r64 enterprise assurance matrix by ID (EA-xx). A status here is a claim about evidence in THIS repository: MET_WITH_EVIDENCE appears only where a test or a file listed in the row exists and a test checks that it does.

<!-- claims-not-made:start -->
## Claims this document does not make

- No certification or attestation of any kind is claimed: no SOC 2, no ISO 27001, no Atlassian Enterprise Certified status, no Cloud Fortified status.
- No penetration test has been performed and none is implied.
- No independent review has been performed of anything described here.
- Nothing here was verified on a hosted Jira or Forge installation: results are LOCAL_PROVEN or REPRODUCED_IN_HARNESS only, and no Atlassian or Jira call was made.
<!-- claims-not-made:end -->

## Status labels

| Label | Meaning |
|---|---|
| MET_WITH_EVIDENCE | A test or file in this repository proves it (each evidence entry is checked to exist). |
| DOC_SUPPORTED | Supported only by a document outside the repository; not proven here. |
| PARTIAL | Some of the requirement is proven; the gap is named. |
| NOT_MET | No evidence; the gap is named. |
| NOT_ASSESSED | Not examined by this lane. |
| NOT_APPLICABLE | Does not apply to this architecture (reason given). |

## Summary

53 rows. MET_WITH_EVIDENCE 5, DOC_SUPPORTED 2, PARTIAL 20, NOT_MET 16, NOT_ASSESSED 4, NOT_APPLICABLE 6.

## Marketplace mandatory

| ID | Requirement | r64 status | Status here | Evidence | Note | Owner dependency |
|---|---|---|---|---|---|---|
| EA-01 | Authenticate and authorise every request | PARTIAL | PARTIAL | `tests/domain/enterprise/assurance/resolverEnumeration.test.ts` ("no violation: every key is in the table"); `tests/domain/enterprise/assurance/authorize.test.ts` ("forged client-side hints are ignored"); `tests/ci/privileged_resolvers_rbac.test.ts` ("FORBIDDEN"); `tests/domain/enterprise/runtimeF/authRuntime.test.ts` ("identity first: no verified accountId"); `tests/domain/enterprise/runtimeF/registrationGate.test.ts` ("every registered key (demo + loaded modules) refuses") | Enumeration of all 26 keys and the central decision module are LOCAL_PROVEN; every enterprise key registered through the registry runs identity, tenant, administrator, licence and separation in that order (LOCAL_PROVEN over harness doubles). Seven evidence-bearing read keys are served without an administrator wrapper until the corrective release gates them. Hosted administrator boundary is HOSTED_UNVERIFIED. | owner (hosted check on a development site) |
| EA-02 | Request only needed scopes | MET_WITH_EVIDENCE | MET_WITH_EVIDENCE | `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("manifest scopes are exactly read:jira-user, read:jira-work, storage:app"); `manifest.yml` | Reopens if any scope is added (a personal-data reporting scope is not assumed). Scope justification text in the earlier form is stale (r64). | portal (re-declare justification) |
| EA-03 | Secrets stored securely, never in source or logs | NOT_ASSESSED | PARTIAL | `tools/secret_scan.mjs`; `tools/secret_scan_allowlist.json`; `tests/domain/enterprise/runtimeF/assuranceTooling.test.ts` ("the tracked tree has NO un-allow-listed finding"); `tests/domain/enterprise/runtimeF/logProtection.test.ts` ("no identifier, free text, seal or secret reaches any log line") | A pattern and entropy scan over tracked files finds only triaged fixtures (24 allow-listed with a justification each); the enterprise surface logs no identifier, seal or secret on hostile paths. A heuristic scan is not proof, history was not scanned, legacy product logging was not covered, and Forge secret storage is not used (no secret is stored). | none |
| EA-04 | TLS and HSTS for traffic | NOT_APPLICABLE | NOT_APPLICABLE | none | No partner-controlled endpoint (no webtrigger, no remote). Do not claim; cite Atlassian only. | none |
| EA-05 | Encryption at rest outside Atlassian products | NOT_APPLICABLE | NOT_APPLICABLE | none | No storage outside Atlassian Forge hosted storage. | none |
| EA-06 | Validate untrusted input on all write paths | NOT_ASSESSED | PARTIAL | `tests/domain/enterprise/assurance/licensing.test.ts` ("licensing configuration is injected and validated"); `tests/domain/enterprise/assurance/costGuard.test.ts` ("invalid input (unknown class, bad time, corrupt state) is refused"); `tests/domain/enterprise/runtimeF/registrationGate.test.ts` ("refuses") | Registration validates every module (class, capability, feature, attribution, hooks) before defining a key. New pure modules validate their input and refuse malformed values. Existing write resolvers were not reviewed by this lane; no new write resolver exists. | none |
| EA-07 | No known Critical or High vulnerable libraries; CI scanning | PARTIAL | PARTIAL | `tools/dependency_audit.mjs`; `tests/domain/enterprise/runtimeF/assuranceTooling.test.ts` ("WITHOUT a snapshot the status is DEPENDENCY_AUDIT_NOT_PERFORMED") | An offline lockfile inventory tool exists (every registry package carries integrity). The network audit was NOT performed (DEPENDENCY_AUDIT_NOT_PERFORMED) and no advisory snapshot is committed: no vulnerability-free claim. No dependency was added. | none |
| EA-08 | No end-of-life runtime | NOT_ASSESSED | NOT_ASSESSED | `manifest.yml` | Runtime value is in the manifest (nodejs22.x); it was not compared with the Forge-supported list by this lane. | none |
| EA-09 | No collection of Atlassian user credentials | MET_WITH_EVIDENCE | DOC_SUPPORTED | none | Supported by private research (r64); read-only scopes shown by EA-02. Not proven by a test in this branch. | none |
| EA-10 | Security bug fix policy timeframes | NOT_MET | NOT_MET | none | No internal triage or patch procedure sized to the deadlines. Owner and integration owner. | owner |
| EA-11 | Incident notification to Atlassian (24 h), registered contacts | NOT_MET | NOT_MET | none | No runbook, no phone or tested channel. Outside this lane. | owner, portal |
| EA-12 | Named security contact with ecosystem account | PARTIAL | PARTIAL | none | Provisional mailbox, unverified. | portal |
| EA-13 | Default asUser; verify permissions before asApp | PARTIAL | PARTIAL | `tests/domain/enterprise/assurance/licensing.test.ts` ("the gate has no administrator input at all"); `tests/domain/enterprise/runtimeF/adapters.test.ts` ("the request-scoped probe never calls the transport without a verified invoking user") | The as-user probe is only called with a verified invoking user and never in a scheduled context (LOCAL_PROVEN). The scheduled gate takes no administrator input and the design forbids assuming one. The asApp-after-check pattern is consistent but has no hosted verification. | none |
| EA-14 | Logs exclude personal data | PARTIAL | PARTIAL | `tests/domain/enterprise/assurance/authorize.test.ts` ("audit event for every decision"); `tests/domain/enterprise/runtimeF/logProtection.test.ts` ("no identifier, free text, seal or secret reaches any log line") | Authorisation audit events carry the pseudonym only (tested) and a console-capture test over every registered enterprise key and hostile path finds no identifier, free text, seal or secret. The legacy product resolvers are not covered by that test. | none |
| EA-15 | Strict tenant isolation at runtime | PARTIAL | PARTIAL | `tests/domain/enterprise/assurance/tenantIsolation.test.ts` ("tenant B stores nothing of tenant A"); `tests/domain/enterprise/assurance/tenantIsolation.test.ts` ("no finding in any file (a module added by another lane is scanned automatically)"); `tests/domain/enterprise/runtimeF/tenantSurface.test.ts` ("tenant B stores nothing of tenant A"); `tests/domain/enterprise/runtimeF/tenantSurface.test.ts` ("a cross-tenant request") | The registered enterprise surface was run for two installations without residue and a cross-tenant request is refused before any effect (LOCAL_PROVEN). No tenant id in any key, no module-level state in enterprise modules, and a two-tenant run of the real collector leaves no residue (LOCAL_PROVEN). Per-installation isolation is Atlassian-provided; the claim "tenant isolation verified" stays prohibited. | none |
| EA-16 | No child processes or dynamic code; parameterised queries | NOT_ASSESSED | PARTIAL | `tests/domain/enterprise/assurance/tenantIsolation.test.ts` ("no enterprise module imports Forge storage, the network or the process environment"); `tests/domain/enterprise/runtimeF/tenantSurface.test.ts` ("no source file of the whole app (outside tests and generated bundles) imports child_process") | A test finds no child_process, eval or new Function in application source (outside tests and the generated verifier bundle). Parameterised-query practice and non-enterprise write paths were not assessed. | none |
| EA-17 | Privacy and security tab consistent with the app | PARTIAL | PARTIAL | `docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md` | Element-by-element assessment prepared. Personal-data reporting answer is DEFERRED_OWNER_CONNECTIVITY: no answer is assumed and no form is changed. | Atlassian (written answer), portal |
| EA-18 | Paid listing prerequisites | NOT_MET | NOT_MET | none | Pending owner actions (partner verification, payout, written confirmation, re-approval). Licensing is not enabled in the manifest by this lane. | portal, Atlassian |

## Enterprise readiness (internal)

| ID | Requirement | r64 status | Status here | Evidence | Note | Owner dependency |
|---|---|---|---|---|---|---|
| EA-20 | Segregation of duties enforced server-side | NOT_MET | PARTIAL | `tests/domain/enterprise/assurance/authorize.test.ts` ("self-approval prohibition hook"); `tests/domain/enterprise/runtimeF/authRuntime.test.ts` ("DIFFERENT_ACTOR allows; SAME_ACTOR, UNKNOWN and a throwing hook are SELF_APPROVAL_PROHIBITED") | The decision hook exists, is reachable through the registry as a per-key module hook, and refuses SAME_ACTOR, UNKNOWN and failures. The feature, the identity model and the single-administrator policy are not built or decided. Do not claim "segregation of duties enforced". | Atlassian (identity model), owner (single-admin policy) |
| EA-21 | Append-only governed decisions, idempotent writes, optimistic concurrency | NOT_MET | PARTIAL | `tests/domain/enterprise/governanceRecord.test.ts` ("append-only semantics (appendRecord)") | Lane 1 domain functions are LOCAL_PROVEN; no resolver or store write path uses them yet. | none |
| EA-22 | Secure storage and integrity of evidence (narrow statement) | MET_WITH_EVIDENCE | MET_WITH_EVIDENCE | `tests/ci/evidence_pack.test.ts` ("modified nested evidence data with the file hash in the manifest also rewritten") | Only the narrow statement: SHA-256 content digests and a bundled offline verifier detect change. A digest is not a signature; it does not prove authenticity. | none |
| EA-23 | Threat modelling | NOT_MET | PARTIAL | `docs/enterprise/THREAT_MODEL.md`; `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("every threat maps to a control and to a test or an explicit residual risk") | A STRIDE-style model of the actual architecture exists and is consistency-tested against the repository. It was written by the author of the controls and has had no independent review: no external claim "threat modelled". | none |
| EA-24 | Recovery, backup and continuity | NOT_MET | NOT_MET | none | No vendor RPO or RTO; customer export is the only app-level recovery. State plainly; do not write a continuity promise. | none |
| EA-25 | Accessibility conformance | NOT_MET | NOT_MET | `docs/enterprise/ACCESSIBILITY_CHECKLIST.md` | A WCAG 2.2 AA self-review checklist is prepared. No review has been performed; no conformance, VPAT or "accessible" claim. | none for self-assessment; an independent audit would need owner approval |
| EA-26 | Retention and deletion statements consistent with code | NOT_MET | PARTIAL | `docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md`; `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("every enterprise key family appears in the privacy assessment") | Every new key family has a retention and deletion statement and the deletion-coverage rows mark every family wired (R66 integration A); R74 finding: the REMEDIATION_LINK entity cells are not reached by delete-all (DE-19). Legacy documentation pages still disagree with code (outside this lane). | none |
| EA-27 | Data residency | PARTIAL | PARTIAL | `manifest.yml` | The manifest declares no external egress, so all data stays in Forge hosted storage. Form answers and the Atlassian wording were not re-read here. | portal |
| EA-28 | Privacy and subprocessor disclosure | PARTIAL | PARTIAL | none | Outside this lane (contract texts unpublished; legal entity name pending). | portal, owner |
| EA-29 | Customer support process and response | NOT_MET | NOT_MET | none | No monitored role-separated support; claim none. | owner |
| EA-30 | Trust documentation consistent with code and claims | PARTIAL | PARTIAL | `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("the four enterprise documents make no certification, attestation or penetration-test claim") | The documents of this lane are claim-scanned. Legacy trust pages are outside this lane. | none |
| EA-31 | Procurement questionnaire readiness | NOT_MET | PARTIAL | `docs/enterprise/ENTERPRISE_ASSURANCE_MATRIX.md` | This matrix is an evidence-pointer set a questionnaire answer can cite; it is not an answer bank. | none |
| EA-32 | Secure SDLC, change management, release gating | PARTIAL | PARTIAL | `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("no license override exists in production source") | Repository gates exist; no policy document. CI state of the base lineage is outside this lane. | none |
| EA-33 | Hosted verification of administrator boundary and coverage semantics | NOT_MET | NOT_MET | none | Everything here is REPRODUCED_IN_HARNESS or LOCAL_PROVEN; nothing was exercised on a real tenant (no Atlassian or Jira call was made). | owner |
| EA-34 | Claims governance | MET_WITH_EVIDENCE | MET_WITH_EVIDENCE | `tools/truth_claims_gate.mjs`; `tools/claims_denylist.json`; `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("the four enterprise documents make no certification, attestation or penetration-test claim") | Existing truth gate and denylist, plus the claim scan of this lane's documents. | none |
| EA-35 | Status page and public incident process | NOT_MET | NOT_MET | none | None. Decide only if pursuing the certification program. | owner |

## Formal certification criteria (none is met or claimed)

| ID | Requirement | r64 status | Status here | Evidence | Note | Owner dependency |
|---|---|---|---|---|---|---|
| EA-40 | Certification program eligibility and application | NOT_ASSESSED | NOT_ASSESSED | none | Not applied for; no claim. | owner |
| EA-41 | Annual penetration test report | NOT_MET | NOT_MET | none | No penetration test has been performed. This lane produced an internal threat model, which is not a penetration test. | owner (paid) |
| EA-42 | Public bug bounty | NOT_MET | NOT_MET | none | None. | owner (paid) |
| EA-43 | Architecture and data-flow diagram for data outside Atlassian | NOT_APPLICABLE | NOT_APPLICABLE | none | No data outside Atlassian. | none |
| EA-44 | No Connect modules in the manifest | MET_WITH_EVIDENCE | MET_WITH_EVIDENCE | `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("the manifest declares no Connect module, no web trigger, no remote and no external permission, and only the collection-plane scheduled trigger and queue consumer"); `manifest.yml` | Re-verify at every release SHA. | none |
| EA-45 | Outbound domains listed; subprocessors public | MET_WITH_EVIDENCE | MET_WITH_EVIDENCE | `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("the manifest declares no Connect module, no web trigger, no remote and no external permission, and only the collection-plane scheduled trigger and queue consumer") | The manifest declares no external egress. Publication of the subprocessor list is outside this lane (PARTIAL). | none |
| EA-46 | 24/5 security mailbox and emergency phone | NOT_MET | NOT_MET | none | None. | owner |
| EA-47 | Critical customer issues answered within a defined window | NOT_MET | NOT_MET | none | No capacity commitment is made or implied. | owner |
| EA-48 | Public trust centre from a supported provider | NOT_MET | NOT_MET | none | None. | owner (paid) |
| EA-49 | SOC 2 or ISO 27001 report shown on the trust centre | NOT_MET | NOT_MET | none | No audit and no controls programme. No attestation of any kind is claimed anywhere in this repository by this lane. | owner (paid) |
| EA-50 | Data residency (pinning and migration) | MET_WITH_EVIDENCE | DOC_SUPPORTED | none | Follows from the hosted-storage-only architecture per Atlassian documentation; the wording was not re-read by this lane. | portal |
| EA-51 | Public retention and deletion policy for egressed data | NOT_APPLICABLE | NOT_APPLICABLE | none | No egressed data. | none |
| EA-52 | Public privacy policy on the main domain | NOT_MET | NOT_MET | none | Unpublished. | owner, portal |
| EA-53 | Public VPAT | NOT_MET | NOT_MET | `docs/enterprise/ACCESSIBILITY_CHECKLIST.md` | No VPAT exists; the checklist is not a VPAT. | none |
| EA-54 | AI usage policy if the app uses AI | NOT_APPLICABLE | NOT_APPLICABLE | none | No AI is used. | none |
| EA-55 | Cloud Fortified program | NOT_APPLICABLE | NOT_APPLICABLE | none | Program closed to new submissions; never claim. | none |
| EA-56 | Runs on Atlassian badge | PARTIAL | PARTIAL | `tests/domain/enterprise/assurance/assuranceDocs.test.ts` ("the manifest declares no Connect module, no web trigger, no remote and no external permission, and only the collection-plane scheduled trigger and queue consumer") | This lineage's manifest.yml declares one scheduledTrigger (ft-collection-pump, interval hour; a no-op unless an administrator opted in and the installation is licensed) and one queue consumer (ft-collection-wake); the production 3.0.0 manifest declares neither, so a trigger-free posture holds for production 3.0.0 only, not for this lineage. Neither module is a web trigger, a remote, an external permission or a Connect module. Whether these two modules and the rest of the manifest meet the Runs on Atlassian criteria was not checked (forge eligibility was not run), and whether the badge is shown on the live listing was not checked: no claim until seen. | portal |
| EA-57 | Stand-alone SOC 2 | NOT_ASSESSED | NOT_ASSESSED | none | No programme. | owner (paid) |
| EA-58 | Stand-alone ISO/IEC 27001 | NOT_ASSESSED | NOT_ASSESSED | none | No programme. | owner (paid) |

