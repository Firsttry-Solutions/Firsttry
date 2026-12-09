# Atlassian personal-data reporting: findings and design (R76 continuation B)

Status: DESIGN + default-off ports. NO manifest, scope, egress or permission change is made. Owner approval is required for the manifest delta in section 3.

## 1. What the platform requires (official sources, read 2026-12-08)
- Jira user privacy developer guide, "Personal data reporting: Report accounts API": https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/ . VERIFIED text: apps report the accountIds whose personal data they store; up to 90 accounts per request, each `{accountId, updatedAt (RFC 3339)}`; never report `unknown`; default cycle period 7 days, the `Cycle-Period` header may change it and must be followed; do not poll at fixed times such as midnight or the top of the hour; apps must resume an interrupted cycle; `200` returns `accounts[{accountId, status: "closed" | "updated"}]` (erase on closed, erase or refresh on updated), `204` nothing to do, `429` wait `Retry-After`; keep one copy of personal data in restricted storage (not entity properties); erase on uninstall or consent revocation; apps that erase proactively need not report.
- Forge user privacy guidelines: https://developer.atlassian.com/platform/forge/user-privacy-guidelines . VERIFIED: "Add the scope `report:personal-data` to your app manifest"; endpoint `POST https://api.atlassian.com/app/report-accounts/`; no scheduled trigger is REQUIRED (the sample uses weekly/hourly triggers; alternatives are allowed).
- Forge privacy API: https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api . VERIFIED: `import { privacy } from '@forge/api'`; `reportPersonalData(accounts: {accountId, updatedAt}[]) => Promise<{accountId, status: 'updated'|'closed'}[]>`; it "calls the 3LO /report-accounts endpoint and handles requests with more than 90 accounts". The page does NOT mention the scope or egress.
- UNVERIFIED: whether the helper needs an `external.fetch.backend` egress entry for api.atlassian.com (the page is silent; the community thread suggesting chunking via the async events API is not official guidance); the helper's exact auth identity (app-level); behaviour of `Cycle-Period` through the helper (the helper returns only the array, so the header is not visible to the app: the 7-day default must be used and the app cannot follow a different period).

## 2. Fit with this app (the real design question)
The app stores NO Atlassian account id: only a per-install keyed pseudonym (`ap1_`, HMAC under the install secret). The platform's duty is expressed per accountId, so there is nothing to report today. Two honest options, an OWNER DECISION:
- A (no register): state that the app stores no accountIds, only irreversible-without-the-secret pseudonyms, and rely on the administrator erasure flow plus uninstall/delete-all. Risk: UNVERIFIED whether Marketplace review accepts a pseudonym derived from an accountId as "not an accountId"; it is personal data (docs/enterprise/IDENTITY_IN_HASHED_PAYLOADS.md section 3).
- B (register): store `{accountId, updatedAt}` for every person the app has derived a pseudonym for (a NEW personal-data row; needs privacy assessment, retention, delete-all coverage, and its own erasure), poll through the existing pump, and on `closed` recompute the pseudonym server-side and erase it. This is what the shipped ports describe.

## 3. Exact manifest delta needed for option B (NOT applied)
```yaml
permissions:
  scopes:
    - report:personal-data      # new scope: owner approval; UNVERIFIED whether a re-consent/major version is triggered for existing installs
  external:                      # only if the privacy helper needs it (UNVERIFIED)
    fetch:
      backend:
        - address: api.atlassian.com
```
No new module, function or trigger: the poll runs in the EXISTING pump (`scheduled.ts` -> `runPumpMaintenance`), step `P.privacyMaintenance`, FREE_FLOOR, capability `SYSTEM_PRIVACY_MAINTENANCE`, never licence-gated, one bounded page per run, jittered by the pump's own schedule (not a fixed top-of-hour time).

## 4. What is implemented (default off)
- `infra/enterprise/privacyReporting.ts`: pure `dueForReport` (cycle period, 90 cap, never `unknown`), `closedAccounts` (only accounts that were asked), `cycleMsFromHeader`; ports `PrivacyReportPort`, `AccountRegister`.
- `infra/enterprise/privacyMaintenanceStep.ts`: (1) ALWAYS: resumes an open erasure job (recovery of an interrupted administrator erasure); (2) only when a reporting port AND a register are supplied (nothing supplies them in the shipped runtime): report due accounts, markReported, `closed` -> `ActorService.deriveForErasure(accountId)` (existing install secret only, never creates one) -> `startClosureErasure` (refused while another job is open; the account stays registered and is retried next pump) -> the same resumable, verified job as an administrator erasure, then `register.remove`. A pseudonym that cannot be derived is never dropped silently (deferred).
- Tested in `tests/domain/enterprise/privacy/identityErasureResolver.test.ts` with in-memory doubles; NOT tested against Atlassian (no network, no scope).
