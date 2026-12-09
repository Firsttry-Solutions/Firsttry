# Evidence Forge — capability inventory (minimum commercial product)

Evidence levels: **RUNTIME** = observed on the real Forge platform (development environment, demo site); **LIVE-REST** = collector code run against the demo site's real Jira REST API from a local harness, compared with independent REST queries; **SIMULATED** = automated tests with doubles (jsdom, in-memory storage); **NONE** = not verified.

## 1. Available and verified

| Capability | Evidence |
|---|---|
| Admin collects evidence (Refresh now / first-run button); snapshot written to Forge storage and read back by a later invocation | RUNTIME (build 6.4.0 logs, 215 users and 25 projects in about 5.8 s). The current build (6.6.0) has not yet been exercised by an administrator in Forge. |
| Collector accuracy: totals, active/inactive, account types, project count, administrator-group membership | LIVE-REST: 215 accounts (80 Atlassian, 12 customer, 123 app), 83 active / 132 inactive, 25 projects and 20 administrator-group members match independent REST queries (member union of site-admins, administrators and both jira-admins-* groups) |
| Complete pagination and fail-closed behaviour (HTTP errors, page limit, missing permission gives NOT_EVALUATED) | SIMULATED + LIVE-REST |
| Evidence Pack (ZIP: README, evidence.json, manifest.json with per-file SHA-256, report.pdf, verify.mjs) | SIMULATED (23 tests incl. every required negative case); LIVE-REST data pack verified by the offline verifier (exit 0) |
| Offline verification (integrity, not authenticity) | SIMULATED + a pack built from live data |
| Snapshot history (last 100), previous-snapshot retrieval, count comparison with the previous snapshot | SIMULATED (end-to-end journey test through the real UI and resolvers) |
| Summary-first dashboard (collected? current? evaluated? needs attention? unverified? can I download?) | SIMULATED; desktop/mobile rendering NONE |
| Server-side Jira-administrator authorisation on all privileged resolvers and on collect/export actions | SIMULATED (29 registered resolver keys classified: 15 administrator-only, 14 read-only; denial verified per key) |
| Installation isolation (a payload-supplied tenant is ignored; no installation context fails closed; Forge storage is installation-scoped) | SIMULATED; platform guarantee |
| Diagnostics expose origin and bare file names only (no iframe or resource URL paths, queries or context) | SIMULATED (unit tests); RUNTIME NONE |

## 2. Available but not runtime verified

- Scheduled daily drift and weekly opt-in triggers (manifest entries exist; behaviour with the new collector not observed).
- Saving monitoring configuration (administrator-gated, simulated only).
- Dashboard layout at mobile and desktop widths (no browser inspection performed).

## 3. Incomplete (visible but limited; labelled in the product)

- Governance score and control scoreboard: truthful (not-evaluated checks earn no points; assessment marked incomplete) but not part of the minimum workflow; kept inside "Technical details and proofs".
- Comparison: counts against the previous snapshot only. No baseline, no item-level diff.

## 4. Deferred (not advertised as available)

Baseline setting, drift evaluation, review sealing, attestation, drift acknowledgement, attested/sealed export, export provenance ledger, advanced scoring, evidence vault, non-evidence tabs (Snapshots, Access Reviews, Trust & Determinism, Operations). The tabs are labelled "not available in this release"; the Seal control is disabled.

## 5. Unsupported / not evaluated by design

- Public (anonymous) project access and permission-scheme analysis: need data the app's scopes do not provide; reported as NOT EVALUATED.
- External-organisation affiliation of customer accounts: cannot be determined; reported as NOT EVALUATED.
- Authenticity of a pack (signing): no signing service exists; the pack is explicitly unsigned.
- Reading Forge production storage directly: not possible (developer console shows development and staging unencrypted storage only).

## 6. Open items that need the owner

1. Click-through acceptance of build 6.6.0 on the demo site (one short sequence, below in the final report).
2. Decision on personal data held by earlier snapshots (see PRIVACY_AND_PERSONAL_DATA.md) before any production release.
3. Public `docs/privacy.html` contains an unverified "no PII / no personal data" statement.
