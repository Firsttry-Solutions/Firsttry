# Security Overview (Mirror)

<!-- BEGIN: GENERATED -->
**Purpose**: This file mirrors security information from the repository root for GitHub Pages linkability.

**Policy**: GitHub Pages sites serve only from `docs/` tree. Links to `../SECURITY.md` escape the docs directory and break offline.

---

## Repository Security Policy

> # Security Policy
> 
> ---
> **COMPLIANCE DISCLAIMER**: Any reference to SOC 2, ISO 27001, HIPAA, GDPR or Cloud Fortified in this repository refers to Atlassian's platform-level programmes, not to an independent app-level certification. FirstTry holds none of these certifications. The app does not state that a Jira site is compliant with any standard.
> ---
> 
> **Status of this document (2026-11-29).** The earlier version of this file described "guarantees" (a 90-day automatic deletion job, console redaction of all logs, a non-bypassable policy-drift CI gate, GDPR/HIPAA/SOC 2 alignment). Checked against the code in `atlassian/forge-app/`, those were not implemented as stated. This version states only what the code does. The detailed correction record is `docs/README.md` and the claims ledger kept with the engineering records.
> 
> ## What the app does (security-relevant facts)
> 
> - **Scopes** (`manifest.yml`): `read:jira-user`, `read:jira-work`, `storage:app`. No Jira write scope.
> - **Jira requests**: every Jira request in the code reachable from the manifest is a GET. Requests are made either as the viewing user (the administrator-permission check, `GET /rest/api/3/mypermissions?permissions=ADMINISTER`) or as the app (user search, group membership, project listing).
> - **Authorisation**: running an access review, exporting its result, reading or changing configuration and the schedule controls require Jira administrator permission, verified on the server (`src/security/requireJiraAdmin.ts`). Any response other than an explicit administrator grant is a denial. Gadget display resolvers are available to any user who can view the gadget; they read stored records.
> - **Data read**: the access review reads user accounts (including display name and email address, held in memory during the scan), membership of the group `jira-administrators`, and project metadata. The stored record keeps counts, account IDs of administrators-group members, and up to 10 "public" project keys.
> - **External network**: the manifest declares no external permissions and no `remote` module. The reachable code has no HTTP client for external hosts.
> - **Storage**: records are kept in the app's Forge storage (`storage:app`). Encryption at rest and tenant isolation of that storage are provided by the Atlassian Forge platform and are not verified by this repository.
> - **Scheduled functions**: the manifest declares one hourly trigger (`ft-collection-pump`), which does nothing unless an administrator switched scheduled collection on (default off) and the installation is licensed. The earlier daily drift and weekly snapshot triggers are not declared. No scheduled function implements retention or deletion.
> 
> ## What the app does not do
> 
> - **No data deletion or retention enforcement.** No clean-up job is wired to the manifest and no age-based deletion is reachable. Earlier text that stated a 90-day automatic deletion, a daily 2 AM UTC clean-up job or a "non-bypassable cleanup trigger" was incorrect. Stored records stay in the app's Forge storage until removed by other means. The retention code under `src/retention/` and the retention baseline in `audit/policy_baseline/` describe an unimplemented design.
> - **No tamper-evident exports.** Hashes in the stored record and in the export are SHA-256 content digests computed and stored by the app itself; they do not protect against modification by a party with access to the app's storage, and the stored hash chain is written by the app. Do not rely on them as proof of integrity. Several app-computed hashes covered top-level fields only (nested fields not covered) until hash version hv:2; legacy records keep that weaker coverage and re-hashing does not retroactively authenticate fields the original hash did not cover. The signed enterprise pack and its offline verifier use recursive canonicalisation. Internal hash consistency is not independently authenticated evidence.
> - **No global log redaction.** The console-redaction module is not loaded by the manifest handlers. Do not assume log output is free of identifiers.
> - **No compliance determination.** Risk tier is always UNKNOWN; heuristic indications are labelled as heuristics.
> 
> ## Repository checks
> 
> The repository contains tests under `tests/` (for example `tests/p1_*.test.ts`) and verification scripts under `tools/`. Passing them shows that those checks pass; it is not evidence that the behaviour a document once described exists. In particular:
> 
> - `audit/policy_drift_check.js` compares the manifest scopes and some baseline files to recorded baselines. It can be run locally (`node audit/policy_drift_check.js`). No GitHub Actions workflow in this repository runs it.
> - Test counts are not stated here because they change; run `npm test` to obtain them.
> 
> ## Vulnerability Reporting
> 
> If you discover a security vulnerability, please:
> 
> 1. **Do NOT** open a public GitHub issue.
> 2. Email *general contact channel being set up* with:
>    - Description of the vulnerability
>    - Steps to reproduce
>    - Potential impact
>    - Suggested remediation (if any)
> 
> Response times are stated in the support policy, which is a legal text under owner review; this file makes no response-time commitment.
> 
> ## Certification Status
> 
> FirstTry Evidence – Audit Evidence for Jira is not independently certified. Atlassian holds the certifications of the Forge platform; they are not extended to this app by this document.
> 
> ## Further reading
> 
> - `README.md` (what the app does today)
> - `docs/README.md` (index of customer- and reviewer-facing documents and which are historical)
> - `docs/SCOPES_JUSTIFICATION.md`

_(Excerpt from repository SECURITY.md)_

For detailed security architecture within the application, see:
- [Security Overview](../SECURITY_OVERVIEW.md)
- [Threat Model](../THREAT_MODEL.md)
- [Access Scope & Permissions](../access-scope-and-permissions.md)

<!-- END: GENERATED -->
