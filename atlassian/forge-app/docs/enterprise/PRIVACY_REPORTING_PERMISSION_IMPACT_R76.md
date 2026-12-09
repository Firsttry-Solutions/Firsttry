# Personal-data reporting: permission impact, upgrade classification and controlled-staging validation (R76 PRIV4)

CANDIDATE branch `feature/priv4-manifest-r76h` ONLY (based on `feature/priv4-r76h`). The manifest of every other branch is unchanged: scopes stay `read:jira-user`, `read:jira-work`, `storage:app`. Nothing here is deployed; nothing was sent to Atlassian; every test uses a FAKE privacy API (LOCALLY_REACHABLE). Official sources read 2026-12-09 (developer.atlassian.com): user-privacy-guidelines, runtime-reference/privacy-api, manifest-reference/scopes-forge, platform/forge/versions (upgrade classification). No legal conclusions.

## 1. The exact manifest diff (applied on the candidate branch)
```diff
 permissions:
   scopes:
     - read:jira-user
     - read:jira-work
     - storage:app
+    - report:personal-data
```
- No new module, function or trigger: DOCUMENTED ("no specific module is required"); the existing scheduled pump (`ft-collection-pump`) is the documented scheduled-trigger pattern. Function keys unchanged (all <= 23 characters).
- No `permissions.external` / egress entry: the reporting call is the Forge helper `privacy.reportPersonalData` of `@forge/api` (3LO platform endpoint), not an app `fetch`. Whether the platform additionally requires an egress declaration for the helper is UNVERIFIED by the pages; the staging run decides (a refusal would be a platform error = UNAVAILABLE, never success). If an egress entry turned out to be required it would be a SECOND major change and needs its own owner decision.
- Customer-visible permission wording for `report:personal-data` is not stated by the pages (UNKNOWN until the Forge CLI / consent screen shows it in staging). The scopes page describes it as "Enables the User privacy API".

## 2. Upgrade classification
- DOCUMENTED (platform/forge/versions): adding, swapping or removing a scope is a MAJOR version needing admin consent: "By default, a new major version won't be applied to a site until its admin consents to the upgrade"; upgrade with `forge install --upgrade` or from the manage-apps screen; minor versions are applied automatically. Rolling releases keep the previously approved permission set until an admin approves the new permissions. The page does not describe the consent screen text.
- Consequence for this change: shipping `report:personal-data` makes the release a MAJOR version. Existing installations stay on their current version until each administrator consents; installations that do not consent keep running the old version (without reporting). New installs show the scope at install time.
- Related, already classified in earlier slices (not changed here): enabling licensing is also MAJOR; if both ever ship in one release the administrator sees one consent.
- Commercial risk (not a forecast): a new personal-data scope on an app that stores no accountId today may reduce upgrade acceptance, and Marketplace review may ask why a pseudonym-only app reports. That is why the default shipped configuration stays Option A (no register, no scope) until the owner decides.

## 3. What changes at runtime (all default OFF)
| Item | Default | With `ENTERPRISE_PRIVACY_REPORTING=ON` (exact value) and the candidate manifest |
|---|---|---|
| Account register (control record `ft:gov:v1:ectl:acctreg`) | not read or written | one cell, <= 1000 rows `{accountId, updatedAt, lastReportedAt}`; the ONLY accountId store |
| Registration | none | before every persisting derivation of a stable pseudonym (invoking person on an attributed write, role target, auditor target, campaign approvers / assignees); failure => the action is REFUSED, nothing written |
| Reporting | none | pump step `P.privacyMaintenance`: up to 90 due accounts per request, 7-day cycle per account, persisted back-off from `Retry-After` (429 / 503, <= 24 h) else 1 h |
| `closed` | n/a | pseudonym re-derived server-side -> existing erasure job (links, ledgers, transformation, binding key) -> register row removed; no secret => only the row is erased |
| `updated` | n/a | the app holds no copy to refresh: row kept, `updatedAt` refreshed |
| Admin erasure of a person | unchanged | also removes that person's register row (matched via the server-derived pseudonym); an unreadable register keeps the erasure INCOMPLETE |
| Delete-all | unchanged | removes the control record (family CONTROL_RECORD, already covered) |

## 4. Controlled-staging validation plan (needs owner approval to run; NOT run)
1. Build the candidate branch; `forge lint` on the manifest with the PUBLIC app id (scratch copy, coordinator side); zero errors required.
2. Deploy to a STAGING environment of a test site only; consent to the major upgrade; set `forge variables set ENTERPRISE_PRIVACY_REPORTING ON` (staging only).
3. Use ONLY the published test accounts: active `5be24ad8b1653240376955d2` and closed `5be24ba3f91c106033269289` (the closed one is blocklisted for anomaly detection: do not repeat it). Register them by performing one attributed write each with identity persistence consented, or by seeding the register in the staging store.
4. Observe: the helper call succeeds (200 / 204), `closed` returns for the closed test account, the erasure job runs, the register row disappears, platform logs show counts only (no id). Record: the actual consent-screen wording, whether an egress declaration was needed, the actual `Cycle-Period` behaviour (not exposed by the helper), and the Retry-After behaviour (only provokable by the platform).
5. Roll back by unsetting the variable; the scope remains in that candidate version.
UNKNOWN until step 4: consent-screen text, egress need, helper error shapes beyond what `@forge/api` 8.5.1 source shows (non-200/204 rejects with the Response), and any erasure deadline (none is documented).

## 5. Owner decisions required before any of this ships
1. Is a keyed-pseudonym-only store in scope of the reporting duty (ask Atlassian / Marketplace review)? If NO, keep Option A (default build, no scope, no register): the reporting code stays dormant behind the flag but is not shipped with the scope.
2. If YES: approve the major version with `report:personal-data`, the register design (the minimum accountId row), and the staging validation above.
3. Whether the privacy statement and the Marketplace data-handling declaration must list the register (they list what the app stores; this adds an accountId row only when persistence is ON and reporting is ON).
