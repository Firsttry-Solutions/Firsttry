# Personal-data reporting: handling design and manifest permission-impact DIFF (R76 PRIV3)

CANDIDATE UPDATE (R76 PRIV4): the diff in section 4 IS APPLIED on the isolated branch `feature/priv4-manifest-r76h` only (scope `report:personal-data`; no module, function or egress). Permission impact, upgrade classification (MAJOR, admin consent: DOCUMENTED) and the staging plan are in PRIVACY_REPORTING_PERMISSION_IMPACT_R76.md. The register, the Forge adapter, the pump wiring and the flag ENTERPRISE_PRIVACY_REPORTING (default OFF) exist on that branch only. Original text follows: DIFF ONLY on every other branch; `manifest.yml` is NOT edited and no scope is added there. Sources read 2026-12-08: developer.atlassian.com/platform/forge/user-privacy-guidelines/ and /runtime-reference/privacy-api/. Labels: DOCUMENTED / INFERRED / UNKNOWN. Extends PRIVACY_REPORTING_ANALYSIS_R76.md and PRIVACY_REPORTING_DESIGN.md.

## 1. What is keyed by Atlassian accountId today
DOCUMENTED (repository): nothing. No accountId, name or e-mail is stored; only per-installation keyed pseudonyms (`ap1_`, HMAC under the install secret), commitments, and erasable links. A report-accounts response therefore cannot be computed from stored accountIds. INFERRED: whether a pseudonym counts as stored personal data for the reporting duty is not stated by the pages (UNKNOWN); the conservative position keeps erasure available.

## 2. How a "report accounts" response would be computed without extra identity
Option A (no register, recommended default until the owner decides): report nothing; document that no accountId is stored. Option B (register): store `{accountId, updatedAt}` per person the app derives a pseudonym for. That is a NEW personal-data row (needs consent coverage, retention, delete-all, its own erasure) and exactly what the guidelines say to avoid. Minimum-identity variant of B: keep the accountId only while the person's pseudonym exists, with `updatedAt` = last derivation; remove it when erased. No other attribute.

## 3. Handler logic (already implemented, default OFF)
- `privacyMaintenanceStep` (existing pump, FREE_FLOOR, `SYSTEM_PRIVACY_MAINTENANCE`): when a reporting port AND a register are supplied (nothing supplies them in the shipped runtime): page of due accounts (cycle 7 days, <= 90), report, mark reported; for each `closed` id derive the pseudonym server-side (`ActorService.deriveForErasure`, never creates a secret) and open the existing erasure job (`startClosureErasure`); the account stays registered until its pseudonym is derivable; `updated` is not erased (the app holds no copy to refresh).
- NEW this slice: `createPrivacyHelperPort(helper)` adapts `privacy.reportPersonalData` (injected, no Forge import) to `PrivacyReportPort`; throws map to UNAVAILABLE; `unknown` / malformed ids never sent; `PRIVACY_REPORTING_ENABLED = false`. Tested with fakes only (LOCALLY_REACHABLE); NOT tested against Atlassian.
- The erasure event path is the existing service: `closed` -> pseudonym -> erasure job -> ledger / records / links / transformation / key destruction; receipt per class. The Forge docs describe NO event/trigger that delivers erasure callbacks (DOCUMENTED); polling from a scheduled trigger is the documented pattern, and the existing pump already is that trigger (no new module).

## 4. Manifest diff required to enable option B (NOT applied)
```diff
 permissions:
   scopes:
     - read:jira-user
     - read:jira-work
     - storage:app
+    - report:personal-data      # DOCUMENTED name; needed for the reporting API
+  external:                     # only if the privacy helper needs it: UNKNOWN (privacy-api page is silent)
+    fetch:
+      backend:
+        - address: api.atlassian.com
```
No new module, function or trigger.

## 5. Upgrade classification and what customers see
- DOCUMENTED (Atlassian Forge versioning, upgrade pages cited in the R76 brief): adding a scope is a MAJOR version needing admin consent to upgrade; existing installs stay on the old version until an admin consents. INFERRED for `report:personal-data` (a scope, same rule). UNKNOWN: whether the egress entry alone is minor; whether the scope appears in the consent screen wording. The privacy pages say nothing about upgrade behaviour.
- Customers would see: a new permission line at consent; an upgrade that does not auto-apply; and, per the guidelines page, reported data appears on each user's Atlassian Account profile (users see which apps store their personal data).
- Commercial risk: a major version with a new personal-data scope for a pseudonym-only app may reduce upgrade rates; this is why option A is the default until the owner decides.

## 6. Owner escalation (unchanged)
1. Is a pseudonym-only store in scope of the reporting duty (ask Atlassian / Marketplace review)? 2. If yes, approve `report:personal-data` and the register design. Until then: flag stays OFF, manifest untouched.
