# Atlassian personal-data reporting and erasure: analysis (R76F IDENT2, C4.5)

> UPDATE 2026-12-09 (R76 PRIV4): the statement "no accountId is stored" below is superseded by the complete inventory in PERSONAL_DATA_INVENTORY_R76.md (live persisted / transient / logs / dormant code, each with identifiability, retention, erasure and reportability). Official sources re-read the same day: the scope is `report:personal-data` ("Enables the User privacy API"), no module or trigger is required (the existing pump is the documented scheduled-trigger pattern), 204 = no action, 429 = wait `Retry-After`, 503 = unavailable, NO erasure deadline is stated for `closed` or uninstall, test accounts are published. The reporting integration is prepared on the isolated candidate branch `feature/priv4-manifest-r76h` (default OFF, not deployed): see PRIVACY_REPORTING_MANIFEST_DIFF_R76.md. The free-text part of section 2 / 4 is superseded by the certified redaction (ERASURE_SCOPE_AND_LIMITS_R76.md).

Sources fetched 2026-12-08: developer.atlassian.com/platform/forge/user-privacy-guidelines/ and /platform/forge/runtime-reference/privacy-api/. Labels: DOCUMENTED (stated on those pages), INFERRED (follows from the pages plus this repository), UNKNOWN (not stated; not assumed). No legal conclusions. No manifest change was made.

## 1. What the platform documents
- DOCUMENTED: Atlassian recommends that apps do not store user personal data and retrieve it from Atlassian APIs when needed.
- DOCUMENTED: an app that does store personal data must periodically report the accountIds it stores (`POST https://api.atlassian.com/app/report-accounts/`, at most 90 per request; `privacy.reportPersonalData` in `@forge/api` batches larger sets).
- DOCUMENTED: default cycle 7 days; a `Cycle-Period` header may change it; do not report an accountId more often than the cycle.
- DOCUMENTED: statuses `closed` (account closed) and `updated` (stored copy no longer valid; may be re-fetched). Record when each account's data was retrieved (oldest time when several types).
- DOCUMENTED: do not retrieve, store or report the accountId `unknown`.
- DOCUMENTED: keep one copy in a persistent store supporting lookup by accountId; when uninstalled, erase personal data no longer needed.
- DOCUMENTED: the guidelines page names the manifest scope `report:personal-data` for the reporting API. The privacy-API page does not mention it, error handling or the cycle (UNKNOWN there).
- UNKNOWN: any explicit erasure deadline after a `closed` report; how the platform treats an app that never reports; whether pseudonymous (keyed-hash) references count as "personal data" for reporting.

## 2. What this app stores (see IDENTITY_RECORD_CLASSES_R76.md)
- DOCUMENTED (repository): no Atlassian accountId, name or e-mail is stored; only per-installation keyed pseudonyms (`ap1_...`), and, from this slice, salted commitments with erasable links. Identity persistence is OFF by default and needs customer consent (`ENTERPRISE_IDENTITY_PERSISTENCE`, consent record). New identity-dependent workflows (v2 attribution writes, transformation) therefore stay OFF until the customer consents; no flag was flipped.
- INFERRED: a keyed pseudonym is pseudonymous personal data (the installation can recompute it from an accountId while the secret exists). The platform pages do not say whether such a reference triggers the reporting duty. The repository's position is conservative: treat it as personal data for erasure, but, because no accountId is stored, there is nothing to report today (`privacyReporting.ts` ports exist, default off).
- INFERRED: after this slice, erasing a person (a) deletes the actor-link mapping, (b) destroys that person's binding key, (c) transforms historical hashed references, (d) scrubs plain-cell ledgers including the previously missed escalation cells. The salted commitment left behind cannot be reversed once the link and key are gone; it still shows that a slot existed.
- UNKNOWN: platform backups/replicas retention of overwritten cells.

## 3. OWNER ESCALATION: `report:personal-data` scope
Reporting would need the accountId to be stored in a register (account -> pseudonym mapping), which is a NEW personal-data row, plus the manifest scope `report:personal-data` and possibly egress to api.atlassian.com (UNVERIFIED for the privacy helper). Scopes today: read:jira-user, read:jira-work, storage:app. NOT changed here. Decision needed from the owner: (1) is a pseudonym-only store in scope of the reporting duty (ask Atlassian / Marketplace review), (2) if yes, approve the scope and the register design. Until then the closed-account erasure port stays default-off and administrators use the erasure flow.

## 4. Candidate retention exceptions (for owner/legal REVIEW; none applied, none recommended as legal conclusions)
Each would be recorded as RETENTION_EXCEPTION with a documented reason; today every class is erased or reported incomplete, never silently excepted.
1. Audit evidence of governance decisions (who approved) where a customer's own audit regime requires attribution for a retention period: candidate for the decision/approval envelope actor only, with customer-confirmed purpose and expiry.
2. Security/integrity records (role grant ledger entries) kept without identity (entry stays, actor replaced): already the behaviour.
3. The original content hash in a transformation certificate: not a pseudonym; retained as provenance.
4. Platform-held copies (backups): outside the app.
5. `ownerSlot` free text typed by an administrator: cannot be recognised; correction path is a remediation update.

## 5. Residuals
Pseudonymisation is not anonymisation; a commitment with a destroyed salt is the closest this design reaches. Hosted behaviour of Forge secret deletion and eventual consistency of storage listings is not proven here (label: IMPLEMENTED / LOCALLY_REACHABLE only).
