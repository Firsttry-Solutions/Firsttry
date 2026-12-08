# Hosted licence + persistence + deletion acceptance package (R75; FILL-IN; NOTHING EXECUTED)

Status: preparation only. Owner R75 decisions: isolated NON-PRODUCTION preparation approved. NOT approved: production billing activation, production deploy, any change to the production manifest, customer installation changes, spend, destructive customer-data operations. Blanks marked **[FILL]** or **UNKNOWN** must be supplied by the owner; nothing here is invented. Evidence base: LICENCE_API_FALLBACK.md, LICENCE_CONTRACT.md, LICENCE_NONPROD_VALIDATION_PLAN.md, HOSTED_PERSISTENCE_AND_DELETION_TEST_PLAN.md.

## 1. Identity
| Item | Value |
|---|---|
| Public app id | 21f0bae2-05f4-49ab-96a6-cc4f245bde86 (guard target `public`; marketplace key com.firsttry.audit-evidence-jira) |
| Environment | **staging** b4f77793-245c-413b-805f-50a3576ecb79 (the licence modes are development + staging only) |
| Excluded | production 1cbac178-8cf3-49cc-aa81-74f7401b96c6 (never used by this package); development 82bbb669-8bf7-4677-980d-1097d82b6c4a unused unless the owner adds it |
| Synthetic site | **UNKNOWN [FILL]**: a dedicated Jira Cloud test site holding only synthetic data, named by the owner; not provided, not invented |
| Product | Jira (`forge install -p Jira`) |
| Application SHA | **[FILL after final CI]** 40-hex; branch feature/licence-api-nonprod-r75 head is NOT the candidate; the candidate is the integrated SHA that passed exact-SHA CI |
| Release guard repo + SHA | /tmp/ft-stage/guardwt at `caf704d3bf059a94b74db90ec98e301dabf8a8c8` at time of writing **[confirm]**; `--expect-guard-sha` must equal the guard HEAD |
| Assets digest | **[FILL]**: `node tools/release/ft_release_guard.mjs ... --print-assets-digest` prints `ASSETS_SHA256=`; method: sha256 over, for each file under src/gadget-ui/dist sorted, `relpath(posix)\\0sha256(file)\n` |
| CI evidence | **[FILL]** run URL + conclusion for the exact SHA: build, vitest full suite, lint, `forge lint` (public app id, scratch copy, zero errors), trust-facts/egress tests |
| Owner approver / time | **[FILL]** approvedBy, approvedAt |

## 2. Manifest differences
- Production / staging manifest.yml (UNCHANGED by this package): no `licensing` block. Scopes: read:jira-user, read:jira-work, storage:app. No egress block.
- Non-production candidate: `manifest.nonprod-licence.yml` = manifest.yml plus exactly `app.licensing.enabled: true` (two lines). A test (`tests/domain/enterprise/licenceFallbackR75.test.ts`) fails on any other difference. It keeps the DEVELOPMENT app id like manifest.yml (the guard overlays the target id).
- **RESOLVED in R76 (guard change, not yet in a guard release)**: the release guard now has `--manifest <manifest*.yml file name inside atlassian/forge-app>`. It is accepted ONLY for a non-production environment (development or staging), REFUSED for production (also when the approval carries manifest fields), and requires the approval to bind `manifestPath` and `manifestSha256`. The guard itself reads the tracked file once, verifies its SHA-256 against the approval before any workspace exists, and writes that same text (with the target id overlaid) as `manifest.yml` in the scratch workspace. No manual substitution path exists. Approvals without manifest fields keep meaning default `manifest.yml` only. The guard lives only on the guard branch, not in this lineage: branch `release/forge-release-guard-r76` (from origin/release/forge-release-guard), guard SHA `f03306e49873642e1b9f8beacea27863a455799f`; that SHA is what `--expect-guard-sha` must pin once the owner accepts it.
- Effect of `licensing.enabled` on a staging install: UNVERIFIED (docs: required for the self-query; whether `editionsEnabled` is also needed for `--license standard|advanced` editions: UNVERIFIED; A states editions need both).
- Pre-step: `forge lint` on the non-prod manifest with the public app id, zero errors (CLI runs coordinator-side).

## 3. Code under test (inert by default)
`createLicenseApiAdapter` (src/infra/enterprise/licenseApiAdapter.ts) is constructed only by `withLicenceFallback` and only when the build switch is on (asserted by tests); freshness/grace policy, reservation lease and minimal cache: LICENCE_API_FALLBACK.md R76 addendum. R76: the wiring now exists (`src/enterprise/scheduled.ts` -> `withLicenceFallback(..., LICENCE_FALLBACK_BUILD, ...)`) and is OFF (`LICENCE_FALLBACK_BUILD.enabled === false`). A hosted run of the adapter needs a dedicated non-production candidate commit flipping that constant (owner approval, exact SHA, together with the `--manifest` approval above); production builds never contain an enabled adapter. Without it, hosted runs only observe `context.license` (still valuable: it settles the UNVERIFIED items).

## 4. Licence modes (staging only)
Per LICENCE_NONPROD_VALIDATION_PLAN.md: install with no `--license` (baseline), `active`, `trial`, `inactive`, `standard`, `advanced` via `forge install --non-interactive -e staging -s <synthetic-site> -p Jira --license <S>`. Record per mode and per context (resolver, scheduled trigger, consumer): presence of `context.license`, key names, capabilitySet string and casing, date formats, adapter outcome if wired (HTTP status, results shape, `{}` or error, 429 behaviour), reactivation (inactive to active: reinstall/upgrade semantics UNVERIFIED), and that the free floor works in every state.
Proves: how Forge reports simulated licences in staging and whether the License API answers there. Does NOT prove: Marketplace billing, real payment, production behaviour (docs say production-only for `context.license`), edition entitlement.

## 5. Persistence tests (HOSTED_PERSISTENCE_AND_DELETION_TEST_PLAN.md steps 1-3)
Write via real UI paths only: a collection run, a published run, a campaign and review item, a decision/approval/exception, a remediation link (the only writer of `ft:gov:v1:rdl:`), an export. Read back: stored-evidence counters, PREVIEW counts, family ids and counts from function logs (no values, no identifiers). Method for enumerating storage on the customer site: **UNKNOWN** (no key browser; owner confirms which of shipped PREVIEW output / function logs / `forge storage` tooling is available for staging; a temporary diagnostic build is NOT allowed). Proves: the shipped app really persists those families hosted. Does not prove: anything about unlisted families.

## 6. Deletion tests (synthetic data ONLY)
Tool: shipped `ft_deleteSnapshots_v1` PREVIEW then CONFIRM (typed `DELETE`) then CONTINUE until not IN_PROGRESS. Before: counts from section 5. Negative checks first (wrong confirmation refused, non-admin refused, data change gives CONFIRMATION_STALE and deletes nothing). After: independent re-enumeration shows zero keys for every KEY_FAMILIES prefix, zero ftgov cells, zero ftjob entities, secret erased, legacy ft:snapshot:* and ft:chain:* gone. Expected known defect: `ft:gov:v1:rdl:` cell survives (prefix not in GOVERNANCE_ENTITY_PREFIXES) unless fixed first: a survivor is reported as a finding, not hidden. NOT to be claimed: "all stored evidence is deleted", "proven on a hosted install" before this run passes, anything about customer installs or about backups outside Forge storage.

## 7. Recovery / interruption tests
Interrupt a running collection (uninstall is NOT used; use the kill-switch flag and a lease expiry wait), confirm resume or terminal state without duplicate ledger entries; interrupt deletion between CONFIRM and CONTINUE, confirm CONTINUE completes without resurrecting records; repeat a pump invocation inside the same day, confirm one skipped-unlicensed ledger entry. Quota/rate behaviour of queue push: `@forge/events` is not a dependency (QUEUE_DEPENDENCY_NOT_APPROVED), so queue-driven resume is **UNKNOWN** hosted.

## 8. Rollback
No production exposure exists to roll back. For staging: `forge uninstall` the synthetic install; redeploy the previously approved staging SHA through the guard (needs its own approval record); remove the non-prod manifest from any scratch workspace; confirm `git diff origin/integration/r72-successor -- manifest.yml` is empty. Forge major-version semantics for a manifest change on staging: **UNKNOWN** (the guard's `--approve-rule MAJOR_VERSION_RULE` applies only if Forge classifies the deploy as major; not pre-approved).

## 9. Explicit non-goals
No production billing activation, no production deploy or installation change, no production manifest change, no permission or scope change, no egress change, no spend, no customer data, no LICENSE_OVERRIDE shim, no Marketplace listing action, no claim of licensing/billing support, no claim of hosted deletion completeness.

## 10. Approval JSON (the guard reads it; this document does NOT create it)
File committed (and tracked) in the guard repository, path passed as `--approval`; optional `--require-signed-approval` demands a verified-signature commit. Fields checked by ft_release_guard.mjs v2:
```json
{
  "applicationSha": "<40-hex application SHA>",
  "target": "public",
  "appId": "21f0bae2-05f4-49ab-96a6-cc4f245bde86",
  "environment": "staging",
  "assetsSha256": "<64-hex from --print-assets-digest>",
  "manifestPath": "manifest.nonprod-licence.yml",
  "manifestSha256": "<64-hex of that file's bytes at the application SHA>",
  "approvedBy": "<owner name>",
  "approvedAt": "<ISO-8601 time>"
}
```
`productionReleaseApproved: true` is required only for public+production and must NOT appear here. The guard also requires `--expect-sha`, `--expect-guard-sha` (guard HEAD), a clean candidate checkout at that SHA, a built `src/gadget-ui/dist` containing the SHA, and `--verify-remote` before `--execute` (remote app/environment id check, using credentials supplied by the owner: UNKNOWN). `manifestPath` and `manifestSha256` are OPTIONAL and exist only for the non-production licence manifest: both present (with `--manifest manifest.nonprod-licence.yml`) or both absent (default `manifest.yml`); one without the other, a mismatch with the flag, or any manifest field with `environment: production` is refused. Licence modes (section 4) remain an install-time matter and are not guard fields. This package is a request document; the approval record is the owner's act.
