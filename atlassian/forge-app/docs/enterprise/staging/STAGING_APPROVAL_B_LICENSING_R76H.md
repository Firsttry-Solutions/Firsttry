# Staging approval package B: LICENSING candidate at 02274e04 (R76H)

Status: PREPARATION ONLY, written 2026-12-09 by agent STAGING3. Nothing executed: no deploy, no Forge CLI login, no install, no `forge lint`, no billing, no spend, no external communication, nothing in production. No approval exists. This package is documents under `docs/enterprise/staging/` only; product code and `manifest.yml` are not changed by it. Evidence labels: IMPLEMENTED / LOCALLY_REACHABLE / CI_PROVEN / HOSTED / PRODUCTION / CUSTOMER; cost figures MODEL / MEASURED_LOCAL / UNKNOWN; licence evidence SIMULATED / HOSTED_API / COMMERCIAL (section 8.9). The earlier R76G packages (bound to an older candidate; on branch feature/staging-r76g) are SUPERSEDED and void for this SHA. The three R76H packages (A free, B licensing, C extended) are alternatives: they CANNOT be staged at the same time on one app (see `README_R76H.md`); approval of one is not approval of another.

Sources: FORGE_CONTRACT_R76, CANDIDATE_CONFIGURATIONS_R76, HOSTED_ACCEPTANCE_READINESS, LICENCE_HOSTED_CONTRACT_R76, LICENCE_NONPROD_VALIDATION_PLAN, G20_DELEGATED_AUDITOR_ACCESS, DELEGATED_EXPORT_ACCEPTANCE, STAGING_SIGNING_RUNBOOK_R76, KEY_PUBLICATION_AND_PINNING_R76, AUDIT_PERSISTENCE_R76, AUDIT_RETENTION_ECONOMICS_R76, SCALE_RESULTS_R76 and R76H, UPGRADE_COMPATIBILITY, REMEDIATION_HISTORY, WORKLOAD_MEASUREMENT_R76, the guard README at `b13b39af` (successor guard v4), and the private econ_model.md.

This is package B: the LICENSING_ENABLED variant of the SAME application SHA as package A (`02274e04`): the free manifest plus exactly `licensing:\n    enabled: true`, derived by `node tools/release/candidate_binding.mjs gen-licensing` and tracked as `manifest.nonprod-licence.yml`. NON-PRODUCTION ONLY (the guard refuses `--manifest` for production). Package A never vouches for this configuration.
## 1. Candidate binding
| Field | Value |
|---|---|
| Candidate | LICENSING_ENABLED (`licensingEnabled` = true) |
| App SHA (frozen, origin/integration/r76h) | `02274e041dcbd703b702fd70926792f941e588a5` |
| Public app id | `21f0bae2-05f4-49ab-96a6-cc4f245bde86` (guard target `public`, marketplace key com.firsttry.audit-evidence-jira). The tracked manifest carries the private development id; the guard overlays the target id in its scratch workspace only |
| Environment | staging, environment id `b4f77793-245c-413b-805f-50a3576ecb79`. EXCLUDED: production `1cbac178-8cf3-49cc-aa81-74f7401b96c6`; development `82bbb669-8bf7-4677-980d-1097d82b6c4a` unused |
| Deployed manifest | `manifest.nonprod-licence.yml`, sha256 `a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab` |
| Generated licence-config sha256 (`src/build/licenceBuild.gen.ts`, `MANIFEST_LICENSING_ENABLED=true`, label `candidate-manifest`) | `1bb0788ac33d400f17a20e512326d00378333c512fdf79c718414ee8b34022f8` |
| Build digest (computed over the BUILT deploy tree, incl. the gitignored build-identity files that embed the app SHA; kind: SOURCE CLOSURE: `src/**` without `gadget-ui`, + package-lock + tsconfig, licence config from the manifest; NOT a compiled-bundle hash) | `bba0ec8dca3367a731f9c6a5b6c92da16da628e2a8d17d108a227d543d472368` |
| Gadget UI assets digest (guard `--print-assets-digest` method; `npm run build:gadget` at the SHA) | `edd60ea66bbfe40b2dc9dcadbe4dd2bf3475965d9aed7e6e6408b31e5eebab14` |
| bindingDigest (hv:2, `digestScheme` recursive canonical JSON, RFC 8785 profile; the guard recomputes it; covers forgeSdk and environment) | `33ad803d50a47cb38c26151a369fe18e3a81361ab5dbe16ed24d0b7e711ce7d7` |
| package-lock.json sha256 | `f84e36364bb0e77d758bfa5cdd9dfa1e40621e16ef19d7cbbd8d02d42291b707` |
| @forge/* versions (package-lock) | @forge/api 8.5.1, @forge/auth 1.0.0, @forge/bridge 7.4.0, @forge/egress 3.0.1, @forge/events 3.0.11, @forge/i18n 1.0.2, @forge/kvs 2.1.3, @forge/manifest 13.9.1, @forge/resolver 2.0.2, @forge/util 4.1.0 |
| Release guard (full SHA, branch successor guard v4 on branch dev/r77-guard-digest; requires and recomputes `digestScheme` + `bindingDigest` (hv:2); guard tests RESULT: <FILL>) | `b13b39af71c051d574c7af86b6f1cc4103062293` |
| Vendor-controlled installation site | **NAME: <OWNER_TO_FILL>** (vendor-controlled Jira Cloud site, synthetic data only; intentionally unnamed here) |
| Approval-format binding | section 7.4 (JSON, UNSIGNED / NOT-APPROVED); also `BINDING_B_LICENSING_R76H.json` |

Values are the guard's own derivation (`ft_release_guard.mjs --print-binding`, rebound 2026-12-09 to the final candidates on a SCRATCH clone of the guard with a scratch approval that is NOT an approval and was never pushed) and were cross-checked against `tools/release/candidate_binding.mjs bind` (manifest sha256, generated-config sha256 and build digest are identical). The `guardSha` printed by a scratch run is not meaningful; the approval carries the guard CODE commit `b13b39af71c051d574c7af86b6f1cc4103062293`. The build digest depends on the source tree, so it is valid only at the SHA above.

`candidate_binding.mjs` now pins guard `b13b39af`. Its own binding file (`CANDIDATE_BINDING_B_R76H.json`, produced by `node tools/release/candidate_binding.mjs bind --manifest manifest.nonprod-licence.yml --environment staging --app-sha 02274e041dcbd703b702fd70926792f941e588a5`) was checked on 2026-12-09 with `verify --binding ... --manifest manifest.nonprod-licence.yml --environment staging` (the tool now REQUIRES `--environment`; app SHA defaults to the tree's HEAD): **BINDING_OK**; negative controls (the other manifest; the production environment) gave BINDING_MISMATCH (candidate/licensingEnabled/manifestSha256/...; environment), exit 1. The tool's build digest equals the guard's. Re-run `verify` on the deploy checkout (precondition 5).

## 2. Scope and what is not included
**In scope (if the owner approves):** the licensing-enabled manifest (free manifest + exactly `licensing:\n    enabled: true`, byte-identical to `candidate_binding.mjs gen-licensing`, tracked as `manifest.nonprod-licence.yml`), `MANIFEST_LICENSING_ENABLED=true`, deployed to staging through the guard with `--manifest`, installed with the documented non-production `--license active|inactive|trial` modes on a vendor-controlled synthetic-data site; hosted acceptance of governance W1 to W9 under entitlement, licence-state handling in resolver, scheduled and consumer contexts, the License API fallback, the stale window; plus every non-licence area of package A (upgrade, storage, deletion, erasure, audit retention, signed export with the STAGING key, delegated access via the dashboard gadget, paged view, interrupted recovery).
**Not available in B by construction:** `jira:globalPage` (the authenticated-unlicensed-auditor test is NOT APPLICABLE; there is no page for a non-administrator to open) and privacy reporting (`report:personal-data` is not on this SHA).
**Not included:** This package does NOT include, authorise or imply: production deployment of any SHA; production environment `1cbac178-8cf3-49cc-aa81-74f7401b96c6`; billing activation or any Marketplace listing, pricing, editions, review or payment change; any change to customer or external installations (the two external 2.2.0 sites, and any 3.0.0 installs, are never touched); any external customer communication; support or listing wording; spend beyond the bounded plan in section 9; any merge or release; any LICENSE_OVERRIDE shim; production-proof gates that need secrets; any statement that a feature is HOSTED_PROVEN, PRODUCTION or CUSTOMER evidence before its row is filled from a real run at this exact SHA; any staging signing key reuse in production; production flags (every `ENTERPRISE_*` flag stays OFF in production). Also excluded: the extended manifest of package C; any production manifest change adding `licensing` (the free manifest remains the only production manifest).
## 3. Sequencing constraint
The staging environment of app `21f0bae2-05f4-49ab-96a6-cc4f245bde86` holds ONE deployment at a time. Packages A, B and C are alternatives and are staged and removed SEQUENTIALLY (see `README_R76H.md`); each needs its own approval, its own `approvalId` (one-time use) and its own seven-day window. Moving from one package to another is a new deployment (and for B or C after A, an upgrade that adds `licensing` and possibly a scope: classification UNKNOWN until Forge says so). Flags: default all OFF. Optional staging-only flags the owner may name (each separately): `ENTERPRISE_SIGNED_EXPORT` (+ `ENTERPRISE_SIGNING_ENVIRONMENT=staging` + staging key), `ENTERPRISE_AUDITOR_ACCESS`, `ENTERPRISE_IDENTITY_PERSISTENCE`. `ENTERPRISE_PRIVACY_REPORTING` does not exist on this SHA.
## 4. Preconditions checklist (preflight)
| # | Precondition | State |
|---|---|---|
| 1 | Frozen SHA `02274e041dcbd703b702fd70926792f941e588a5` unchanged on `origin/integration/r76h`; authorisation lapses if it advances | <CONFIRM at approval time> |
| 2 | Exact-commit and tree-identical CI (section 5) green | RESULT: see section 5 (real results filled 2026-12-09) |
| 3 | `forge lint` on `manifest.nonprod-licence.yml` with the PUBLIC app id (section 4.1): zero errors. Function keys at most 23 characters; each custom-entity index declares exactly one range attribute. Earlier result for the free manifest: 33 deprecated-storage warnings | **NOT RUN** (result UNKNOWN): RESULT: <FILL> |
| 4 | Guard `b13b39af71c051d574c7af86b6f1cc4103062293` pinned, repository completely clean, guard tests green (`node --test tools/release/ft_release_guard.test.mjs`, 36/36 RESULT: <FILL>) | RESULT: <FILL> |
| 5 | Guard `--print-binding` on the deploy checkout prints every field of section 1 exactly, and `node tools/release/candidate_binding.mjs verify --binding CANDIDATE_BINDING_<pkg>_R76H.json --manifest <manifest> --environment staging` prints BINDING_OK | RESULT: <FILL> |
| 6 | Approval JSON (section 7.4) committed by the owner in the GUARD repository; guard dry run prints `PLAN` and `workspace verified` | RESULT: <FILL> |
| 7 | Built assets contain the application SHA (guard refuses otherwise); local: `app.js` of the build contains `02274e041dcbd703b702fd70926792f941e588a5` | PASS locally 2026-12-09 for A/B and for C at their SHAs (the build succeeded; the guard re-checks) |
| 8 | Vendor-controlled installation site named by the owner, synthetic data only, Jira product; no customer site, no external installation | <OWNER_TO_FILL name> |
| 9 | Operator named and cost plan (section 9) accepted; Developer Console usage view reachable | <OWNER_TO_FILL> |
| 10 | Forge credentials (`FORGE_EMAIL`, `FORGE_API_TOKEN`) and CLI login held by the owner or coordinator only | <CONFIRM> |
| 11 | Scopes: read:jira-user, read:jira-work, storage:app (unchanged); no egress block; no web trigger | verified by tests manifest_upgrade / storageFamiliesR66 / manifest_fingerprint LOCAL; hosted: <FILL> |
| 12 | Owner knows the staging environment holds one deployment at a time (sequential packages, README_R76H.md) | <CONFIRM> |
| 13 | Flags the owner intends to set on staging are listed by name in the approval; each separately approved | <OWNER_TO_FILL> |
| 14 | If signed export is to be tested: STAGING key generated offline per `STAGING_SIGNING_RUNBOOK_R76.md`, fingerprint conveyed independently | <OWNER_TO_FILL or NOT_TESTED> |

### 4.1 forge lint (coordinator-side; exact commands on scratch copies with the public app id)
```
# coordinator-side, on a SCRATCH COPY (never in a builder sandbox; the CLI needs login and this package did not log in)
S=$(mktemp -d) && cp -R <candidate>/atlassian/forge-app/. "$S"/ && cd "$S"
rm -rf node_modules src/gadget-ui/node_modules
cp manifest.nonprod-licence.yml manifest.yml   # the variant becomes manifest.yml in the COPY only
sed -i 's#ari:cloud:ecosystem::app/[0-9a-f-]\{36\}#ari:cloud:ecosystem::app/21f0bae2-05f4-49ab-96a6-cc4f245bde86#' manifest.yml   # public app id, in the copy only
grep -c "21f0bae2-05f4-49ab-96a6-cc4f245bde86" manifest.yml   # must print 1
forge lint --environment staging     # zero ERRORS required; record the full output
```
On failure: stop; fix through a new SHA (this package is then void). Record warnings separately from errors.

## 5. CI evidence (real results read from GitHub Actions on 2026-12-09; the two kinds are kept separate)
**5.1 EXACT-COMMIT runs** (workflow runs whose head SHA is exactly `02274e041dcbd703b702fd70926792f941e588a5`; push events on the evidence branch `release/candidate-c8c-02274e04`):
| Workflow | Event | Result | Run |
|---|---|---|---|
| CI Core - Forge App Tests | push | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286301112 |
| Marketplace Readiness Audit | push | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286482502 |

**5.2 TREE-IDENTICAL runs** (draft evidence PR, never merged; head `29d798e969bc6cb4e59b120cc3c4123bf2786a07` is a merge-`-s ours` commit whose TREE is byte-identical to `02274e041dcbd703b702fd70926792f941e588a5`; these runs are evidence about the same tree, not the same commit; branch `verify/candidate-c8c-02274e04`, PR #47):
| Workflow | Event | Result | Run |
|---|---|---|---|
| CI Core - Forge App Tests | pull_request | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286506924 |
| CI Core - Forge App Tests | push | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286489226 |
| CI Marketplace Pack (Privacy & Security) | pull_request | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286506975 |
| Marketplace Readiness Audit | pull_request | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286506867 |
| Reviewer Demo Guard | pull_request | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286506881 |
| Validate Pages Publication | pull_request | **success** | https://github.com/Firsttry-Solutions/Firsttry/actions/runs/48286507003 |

**5.3 Local results** `npx tsc --noEmit` exit 0; `npm run build:gadget` exit 0 (clean UI build, assets digest recomputed identical); full suite 661 files, 8774 passed, 11 skipped, 0 failed; F100 hostile review 5x CONDITIONAL_ACCEPT, score 72; `npm audit` 0 vulnerabilities (coordinator-reported, candidate 8c; MEASURED_LOCAL). 
**5.4 Remaining checks (not CI):** `npm run build:gadget` ASSETS_SHA256 = `edd60ea66bbfe40b2dc9dcadbe4dd2bf3475965d9aed7e6e6408b31e5eebab14` (matched in the clean rebuild); guard dry run (section 7.5); `forge lint` (section 4.1, owner's login) RESULT: <FILL>.

## 6. Pre-deployment order
1. Orchestrator fills section 5. 2. Coordinator runs forge lint (4.1). 3. Owner decides the open items (site, operator, flags). 4. Owner commits the approval record in the guard repository. 5. Dry run, then `--verify-remote`, then `--execute`, in that order, each recorded.

## 7. Deployment procedure via the release guard
Describe-only; nothing here has been run, and no Forge CLI login was used by the author.
1. Pin: guard checkout at `b13b39af71c051d574c7af86b6f1cc4103062293` (`git -C <guard> rev-parse HEAD`), completely clean (tracked and untracked); candidate checkout at `02274e041dcbd703b702fd70926792f941e588a5`, `atlassian/forge-app` clean, with `src/gadget-ui/dist` built from that SHA (`npm ci`, `node tools/gen_build_artifacts.mjs`, `npm run build:gadget`).
2. Licence config: `node tools/gen_licence_build_config.mjs --manifest manifest.nonprod-licence.yml` writes the gitignored `src/build/licenceBuild.gen.ts`. The guard v3 DERIVES the expected file from the exact deployed manifest bytes, byte-compares it in the source tree, again in the deploy workspace and immediately before `forge`, and refuses on mismatch (this closes the R76G guard gap). Expected `generatedLicenceConfigSha256` `1bb0788ac33d400f17a20e512326d00378333c512fdf79c718414ee8b34022f8`.
3. Derived values: `node <guard>/atlassian/forge-app/tools/release/ft_release_guard.mjs --target public --env staging --expect-sha 02274e041dcbd703b702fd70926792f941e588a5 --expect-guard-sha b13b39af71c051d574c7af86b6f1cc4103062293 --repo <candidate> --approval <approval JSON in the guard repo> --manifest manifest.nonprod-licence.yml --print-binding` prints the derived JSON; EVERY field must equal section 1 (and `--print-assets-digest` must print `ASSETS_SHA256=edd60ea66bbfe40b2dc9dcadbe4dd2bf3475965d9aed7e6e6408b31e5eebab14`). The guard does not fill the approval in; a human reviews and signs it.
4. Approval record: the JSON of section 7.4 below, committed (by the owner's act) in the GUARD repository, never in the application repository. All of `approvalId` (unique, one-time use), `expiresAt` (future), `environmentId`, `guardSha` (guard CODE commit; must be HEAD or an ancestor with an identical `ft_release_guard.mjs`), `deployedManifestSha256`, `licensingEnabled`, `generatedLicenceConfigSha256`, `buildDigest`, `packageLockSha256`, `assetsSha256` are verified; `productionReleaseApproved` must NOT appear; `--require-signed-approval` is recommended (verified signature on the approval commit).
5. Dry run (default, deploys nothing): guard prints `PLAN ...` and `workspace verified`, re-hashes the copied assets, deletes the workspace. A dry run does not consume the approval.
6. Remote identity: add `--verify-remote` (uses `FORGE_EMAIL` / `FORGE_API_TOKEN` supplied by the owner, not held by the author) to verify app id, developer space, Marketplace association and the exact staging environment UUID `b4f77793-245c-413b-805f-50a3576ecb79`.
7. Execution (owner or coordinator only, after written exact-SHA approval): the same command plus `--verify-remote --execute`. The guard creates the one-time-use ledger entry BEFORE `forge` runs (a failed deploy burns the approval: a new `approvalId` is required), then runs `forge deploy --environment staging --non-interactive` in a scratch workspace. `--approve-rule MAJOR_VERSION_RULE` is the only approve rule accepted and is NOT pre-approved here; whether Forge classifies this deploy as major is UNKNOWN until the dry run on the platform.
8. Staging variables (owner, `forge variables set --environment staging ...`, take effect at the next deploy; exact value `ON`, anything else is OFF): only those named in the approval. Install on the vendor site: `forge install --non-interactive -e staging -s <SITE> -p Jira` (plus `--license active|inactive|trial` per section 8.9) or `forge install --upgrade`. Each is a separate CLI action by the owner or coordinator on a vendor-controlled site.

### 7.4 Approval-format binding (UNSIGNED / NOT-APPROVED template)
```json
{
  "_status": "UNSIGNED / NOT-APPROVED (approvalId generated for this request, not signed; expiresAt proposed): a TEMPLATE in the release guard's approval format. approvalId, expiresAt, approvedBy and approvedAt are owner-filled. It must be committed to the GUARD repository by the owner's act; this document does not create it.",
  "applicationSha": "02274e041dcbd703b702fd70926792f941e588a5",
  "target": "public",
  "appId": "21f0bae2-05f4-49ab-96a6-cc4f245bde86",
  "environment": "staging",
  "environmentId": "b4f77793-245c-413b-805f-50a3576ecb79",
  "assetsSha256": "edd60ea66bbfe40b2dc9dcadbe4dd2bf3475965d9aed7e6e6408b31e5eebab14",
  "manifestPath": "manifest.nonprod-licence.yml",
  "manifestSha256": "a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab",
  "approvedBy": "<OWNER_TO_FILL>  (NOT-APPROVED)",
  "approvedAt": "<ISO-8601 OWNER_TO_FILL>  (NOT-APPROVED)",
  "approvalId": "4109625f-5671-4c1d-ad43-3a8885bc5a2b",
  "expiresAt": "2026-12-12T11:50:11Z",
  "guardSha": "b13b39af71c051d574c7af86b6f1cc4103062293",
  "deployedManifestSha256": "a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab",
  "licensingEnabled": true,
  "digestScheme": "hv:2 (recursive canonical JSON, RFC 8785 profile); a binding without this field is legacy hv:1 whose digest covered top-level fields only",
  "bindingDigest": "33ad803d50a47cb38c26151a369fe18e3a81361ab5dbe16ed24d0b7e711ce7d7",
  "generatedLicenceConfigSha256": "1bb0788ac33d400f17a20e512326d00378333c512fdf79c718414ee8b34022f8",
  "buildDigest": "bba0ec8dca3367a731f9c6a5b6c92da16da628e2a8d17d108a227d543d472368",
  "packageLockSha256": "f84e36364bb0e77d758bfa5cdd9dfa1e40621e16ef19d7cbbd8d02d42291b707"
}
```
Every value in angle brackets is for the owner. This JSON is NOT an approval and is not valid for the guard until the owner has filled the placeholders and committed it in the guard repository.

## 8. Hosted acceptance plan
### 8.0 Rules
Expected results are CODE EXPECTATIONS (LOCAL). A deviation is recorded as a finding, never adjusted; a row with no run stays NOT_RUN; a row becomes HOSTED_PROVEN only when filled from a real run at this exact SHA. Real customer workflows are exercised THROUGH THE FORGE UI (gadget, admin page) by a human operator; a direct resolver/API call is a different, lesser proof and is labelled `RESOLVER_ONLY`. Every row has columns: ID, procedure, expected, result (PASS/FAIL/NOT_RUN), evidence reference, label.
Synthetic fixtures (vendor site only; created for the test; none is customer data; logs carry pseudonyms or counts only): F1 site profile; F2 synthetic administrators A1, A2 and non-administrator U1; auditor candidates U2 (licensed non-admin); F3 permission-scheme finding set (at least 6 findings, one fixable by a scheme change); F4 campaign C1 from a template, decisions D1-D3, approval AP1, exception X1 with expiry, remediation R1 linked to a finding and issue, verification V1 by A2; F5 erasure subject (pseudonym of U2) to prove no resurrection; F6 audit events produced by F4; F7 a pre-existing pre-R75 remediation state (if the 3.0.0 baseline is available) for historical migration.
Order: pre-flight, install/upgrade (8.2), storage and scheduler (8.3-8.4), customer workflows (8.5), evidence collection and signed export (8.6), delegated access (8.7), audit persistence and retention (8.8), licence (8.9), scale/recovery (8.10), privacy reporting (N/A), and deletion / identity erasure LAST (8.12; deletion ends the data, so every export check precedes it).
### 8.1 Pre-flight (read-only)
Site profile (F1), installed version, Developer Console usage view (T1 reference baseline), function logging on, confirmation that the installation is on the vendor-controlled site and holds no customer data.
### 8.2 Upgrade tests (existing 2.2.0 and 3.0.0 proxy)
| ID | Test | Method | Expected (LOCAL) | Proves / does not prove |
|---|---|---|---|---|
| U1 | 3.0.0 baseline to candidate (existing-customer upgrade) | Needs a separate guard approval to place production SHA `4628a279` on staging (whether the earlier approval is reusable is UNKNOWN). Seed 3.0.0 through its UI with one collection and, if possible, one pre-R75 remediation state; deploy the candidate; `forge install --upgrade` if Forge asks; record whether consent is requested | 3.0.0 snapshots, chain, index byte-identical; dashboard reads them; first enterprise collection is a new run; export of a 3.0.0 snapshot succeeds with completeness LEGACY_ASSERTED_NOT_VERIFIED | HOSTED proof of a real Forge upgrade of real 3.0.0 data. Does not prove customer-site behaviour |
| U2 | 2.2.0 proxy | The 2.2.0 source is NOT in the repository: the guard cannot deploy it. PROXY = fresh install of the candidate on an empty site, expected designed first-run envelope, only the first-run marker written. A true 2.2.0 upgrade needs an owner-supplied 2.2.0 artefact and its own approval | PROXY for stored-data shape (2.2.0 stored nothing); the major-upgrade consent step (2.2.0 lacked three scopes) stays UNVERIFIED-HOSTED | Not a 2.2.0 upgrade proof |
| U3 | Delete-all after upgrade | After U1 | legacy `ft:snapshot:*` and `ft:chain:*` gone, only the deletion-token record remains | HOSTED deletion of legacy keys |
| U4 | Historical migration | After U1, wait for pump step `H.reconcileRemediationHistory` (own capability `SYSTEM_RECONCILE_REMEDIATION_HISTORY`, one page of 25 ledgers per pump, cursor persisted) | pre-R75 states anchored from derivable actions; events that cannot bind a person recorded `NOT_RECORDED` with no actor; history status ANCHORED / PENDING / FAILED / INCOMPLETE as designed; a tampered history makes the step FAILED with a code; no duplicate events on re-run | HOSTED behaviour of the reconciliation on real stored 3.0.0 data; not a customer migration |
| U5 | FREE install to this candidate | Only if package A was staged before (sequencing README): upgrade the existing install | adding `licensing` is expected to be a MAJOR version; install considered unlicensed until subscribed (DOCUMENTED); free floor works; no stored record altered | upgrade path of a licensing addition on staging; not Marketplace re-approval |
### 8.3 Storage verification
Write only through real UI paths (collection run, published run, campaign and review item, decision, approval, exception, remediation link, export). Read back stored-evidence counters, PREVIEW counts and family ids and counts from function logs (no values). The enumeration method on a customer-like site is UNKNOWN (no key browser; a temporary diagnostic build is NOT allowed): the owner states which of PREVIEW output, function logs or `forge storage` tooling is available. Known expected defect to record, not hide: the `ft:gov:v1:rdl:` cell may survive delete-all unless fixed at this SHA (check TRACEABILITY / deletion docs). Proves persistence of those families hosted; nothing about unlisted families.
### 8.4 Scheduler, consumer, retry and monitoring health
| ID | Check | Expected | Notes |
|---|---|---|---|
| S1 | Hourly pump runs only when opted in | NOT_OPTED_IN with zero writes before opt-in | log of `ft-collection-pump-fn` |
| S2 | Pump duration, reads, writes, dedupe of repetitive alerts | within 55 s (declared timeout); one SKIPPED_UNLICENSED ledger entry per day at most when unlicensed | feeds cost ceilings |
| S3 | Consumer `ft-collect-consumer-fn` resumes an interrupted collection | resumes or reaches a terminal state, no duplicate ledger entries; continuation bounded; cross-installation or replayed wake refused | queue behaviour under failure UNKNOWN hosted |
| S4 | Retry: induce a transient failure (kill switch toggle / lease expiry), observe retry | bounded retries with back-off; no retry storm (T5); status shows the blockage reason and next action | `@forge/events` 3.0.11 |
| S5 | Scheduled app-identity reads of schemes/roles | recorded as allowed or refused; shallow default expected | settles the app-identity question |
| S6 | Monitoring health state: latest success, current state, blockage reason, next action | states distinguished: disabled, never opted in, unlicensed, licence unavailable, stale, overdue, partial, healthy; `LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT` stays visible and unresolved until recovery; NEVER healthy merely because an error is older than two days; the STALE server signal and customer-visible state appear | visibility only, not customer value |
### 8.5 Customer workflows W1 to W9 (through the Forge UI)
Source: WORKLOAD_MEASUREMENT_R76.md. Operator timing by stopwatch; screen recording of the UI path; each row passes only with the real UI outcome recorded.
| W | Workflow | Hosted procedure (synthetic data) | Pass criterion |
|---|---|---|---|
| W1 | Installation and initial authorised configuration | Fresh install; open admin page and gadget; complete first-run guide; set collection opt-in via the UI | steps and time recorded; every denial shows reason and next step |
| W2 | Routine monitoring without login | Opt in; wait for two hourly pumps; read the monitoring-health card | as S6 |
| W3 | Corrective-task discovery | Remediation discovery on the finding set (F3) | ACTIVE/TRIAL: discovery runs; INACTIVE: denied with LICENSE_REQUIRED, stored items readable |
| W4 | Duplicate-work prevention | Create the same remediation twice | ACTIVE/TRIAL: second create refused or de-duplicated with a visible outcome |
| W5 | Automatic verification | Verified item, change the scheme, collect, wait for a pump | ACTIVE/TRIAL: REGRESSED within one pump after a later committed collection shows the finding (VERIFICATION_REGRESSED_SYSTEM once per run and item) |
| W6 | Necessary human decisions | Campaign from template, scope selection, actor assignment, reviewer selection, decision, approval, exception, independent verification by A2 | ACTIVE/TRIAL: every step completes in the gadget with templates, validation, confirmation, failure handling and a visible outcome; the first identity cannot verify its own work; erased/unknown identity never satisfies independent review; with identity persistence OFF, material actions needing durable attribution are REFUSED with a reason |
| W7 | Management reporting | Briefing / review report download | ACTIVE/TRIAL: briefing generated; stored briefing stays readable after INACTIVE |
| W8 | Evidence-pack preparation | Export the pack from the UI, verify offline with `tools/verify_evidence_pack.mjs`, flip one byte | verifies; one-byte tamper fails (free floor, every state) |
| W9 | Troubleshooting and recovery | Support-details download, interrupt a collection (kill switch + lease expiry), resume | no duplicate ledger entries; terminal or resumed state; no personal data in support details |
### 8.6 Evidence collection and signed export (STAGING key only)
Evidence collection: manual and scheduled collection on F1/F3, coverage view, recheck lifecycle, stored-evidence read-back, committed run, chain references. Free floor in every licence state: export and verification of existing evidence work, never start new premium collection, analysis, campaign or remediation-history generation (X7).
| ID | Check | Expected | Does not prove |
|---|---|---|---|
| E1 | Pack export with `ENTERPRISE_SIGNED_EXPORT` unset | format 5 pack; verifier `--require-signed` exits 1 | |
| E2 | `ENTERPRISE_SIGNED_EXPORT=ON`, `ENTERPRISE_SIGNING_ENVIRONMENT=staging`, STAGING key (`ENTERPRISE_SIGNING_SEED_HEX` encrypted variable; runbook steps 1-4) | gadget card "Signing key of exported evidence": READY, environment staging, source "provided by the app owner", fingerprint equals the offline key's | production key custody |
| E3 | Customer download from the UI | format 6 ZIP with `coverage-manifest.json` + `coverage-signature.json`; `verify_evidence_pack.mjs --trusted-keys keys.json --environment staging --require-authentic pack.zip` exit 0: `AUTHENTICITY: VERIFIED`, `CHAIN_INTEGRITY: SEGMENT_LINKS_VERIFIED`, `DECLARED_COVERAGE: VERIFIED` | source completeness (never established by a signature); first-use trust |
| E4 | Coverage manifest and chain | manifest lists declared coverage; real chain segment present for the owner pack; delegated extract may declare a segment ABSENT | |
| E5 | Pinned fingerprint | verifier with `--trusted-key-fingerprint <fp>` exit 0 only with the independently conveyed fingerprint; wrong fingerprint exit 1 | |
| E6 | Rotation | new key, new generation (`ENTERPRISE_SIGNING_SEED_GENERATION` higher), old entry `retired`; old archives still verify, new archives carry the new key | |
| E7 | Revocation (hygiene) and strict compromise | revoked entry: archives before the instant `VERIFIED_BUT_KEY_LATER_REVOKED`, at/after `KEY_REVOKED`; `revocationStrict: true` fails every archive of that key | back-dating beyond strict revocation |
| E8 | Historical verification | an archive made before the rotation still verifies against the key list | |
| E9 | Failure recovery | no/ malformed seed or unset environment gives explicit UNSIGNED (`SIGNING_KEY_UNAVAILABLE` / `SIGNING_ENVIRONMENT_UNSET`), never a silent fallback; restore the variable and re-export signed | concurrent-export behaviour under load (UNKNOWN) |
| E10 | Negative checks | `--environment production` exit 1 (`AUTH_ENVIRONMENT_MISMATCH`); one byte changed exit 1; no key list => `UNVERIFIED_KEY_PROVENANCE`, `--require-authentic` exit 1 | |
The STAGING key must never be reused in production; the staging test entry in `docs/trust/signing-keys/keys.json` is replaced by the owner's real staging entry through a gated pull request (owner action, not part of this package).
### 8.7 Delegated access (G20) and delegated export
Requires `ENTERPRISE_AUDITOR_ACCESS=ON` and identity persistence ON (named in the approval). Auditors receive a SCOPED EXTRACT (never pack v5), signed with purpose scoped-extract-v1 where signing is on.
| ID | Actor / case | Expected | Does not prove |
|---|---|---|---|
| D1 | Licensed non-admin U2 with a live in-scope grant, opening via the dashboard gadget (the only surface on this SHA) | workspace shows only granted classes, read-only; export only if `exportAllowed` | issue-level security for delegated reads (open criteria 9 to 13 of DELEGATED_EXPORT_ACCEPTANCE) |
| D2 | Grant rules | expiry within 90 days required; self-grant and non-admin grant refused; second live grant refused; scope reduction works in any licence state; widening refused | |
| D3 | EXPIRED grant | refused on the next call; page re-asks the server and shows the true state | |
| D4 | REVOKED grant, including mid-export | refused on the next call; an in-progress export ends at the next page | |
| D5 | CROSS-INSTALLATION | another installation's grant or token refused; needs a second vendor site, otherwise LOCAL evidence only (UNKNOWN hosted) | |
| D6 | Authenticated UNLICENSED auditor | NOT APPLICABLE: this SHA has no `jira:globalPage`; a non-administrator has only the dashboard gadget. Record what a user without a Jira licence can and cannot open (expected: cannot reach the app) | tested only in package C |
| D7 | Anonymous / customer / unidentified caller | refused before any ledger read (LOCAL test 38); hosted: cannot reach any app surface | |
| D8 | Privilege escalation: auditor calls admin keys, client-supplied account/scope fields | refused (NOT_ADMINISTRATOR / ignored); identity only from verified server context | |
### 8.8 Audit persistence and retention warnings
| ID | Check | Expected | Does not prove |
|---|---|---|---|
| A1 | Meaningful mutations (F4) each emit an audit event; read back through the audit view | event per mutation; pending audit never reported as success; legacy delete leaves a receipt, not an audit event | |
| A2 | `ft_auditRetention_v1`: GET, PREVIEW, SET | defaults 365 d / 5,000 events; computed value shown (364 d TTL-bound for small sites, never "365"); reduction allowed in every licence state; increase needs entitlement and cost acknowledgement; each SET writes AUDIT_RETENTION_CHANGED | hosted trim at the cap and TTL at 365 d (not testable in 7 days) |
| A3 | Retention warnings | the UI shows the cap/TTL warning and the cost acknowledgement before an increase; refusal of an increase without entitlement shows reason and next step | |
### 8.9 Licence transitions (label: SIMULATED vs HOSTED_API vs COMMERCIAL)
Install-time modes (staging only): `forge install --non-interactive -e staging -s <SITE> -p Jira --license active|inactive|trial`, plus a baseline with no `--license`. `standard`/`advanced` and `editionsEnabled` are outside this approval unless the owner adds them. One install per vendor site per mode: each mode is uninstall then reinstall (data from the previous mode is lost: run data-dependent tests inside each mode window and respect the 7-day cap across ALL modes; plan: baseline 1 day, active 3, trial 1, inactive 1, reactivation 1).
Label rule: **SIMULATED** = state produced by the `forge install --license` CLI option on staging (NOT Marketplace billing); **HOSTED_API** = an actual answer of the Atlassian License API observed from the deployed app; **COMMERCIAL** = a genuine paid/trial/expired Marketplace licence. COMMERCIAL evidence does not exist and is not obtainable on staging; nothing in this table can prove it.
| ID | Mode | Context | Check | Expected (code) | Label of what a PASS proves | Does not prove |
|---|---|---|---|---|---|---|
| LA | none | all | `context.license` presence; License API self-query | record: undefined expected (docs); API answer UNKNOWN | HOSTED_API (the API answer) / SIMULATED (context) | paid behaviour |
| LB | active | resolver | presence, key names, `capabilitySet` string and casing, date formats; entitlement | LICENSED, paid allowed (W3 to W7), OR licence absent in context and the fallback adapter decides from the License API | SIMULATED (context), HOSTED_API (adapter route) | production `context.license` |
| LC | active | scheduled | presence in the pump; License API fallback attached | NEW collection only when entitled and FRESH; absent value disclosed as LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT | SIMULATED + HOSTED_API | |
| LD | active | consumer | presence; continuation of an authorised queued collection | AUTHORISED_CONTINUATION continues when stale or absent; stops on explicit lapse (LICENCE_NOT_ACTIVE_WAKE_DROPPED); new premium work never from absent context | SIMULATED | |
| LE | trial | all | TRIAL treated as paid; isEvaluation, trialEndDate formats | TRIAL, paid allowed | SIMULATED | trial expiry latency, billing |
| LF | inactive | all | paid keys denied LICENSE_REQUIRED (LICENCE_INACTIVE / LICENCE_EXPIRED, recoveryCode CHECK_SUBSCRIPTION); pump skips paid steps (one SKIPPED_UNLICENSED per day); free floor and export of existing evidence work; monitoring reductions allowed (disable optional monitoring, withdraw consent, revoke delegated access) while premium activation is denied | SIMULATED | genuine lapse timing |
| LG | inactive then active | all | reinstall or `--upgrade`; recovery without data loss; integrity-preserving recovery not blocked by lapse | record which route works | SIMULATED | |
| LH | stale window | resolver, scheduled | License API fallback older than TTL 1 h but under +30 min: LICENCE_STALE (never ACTIVE); older than 1.5 h: UNKNOWN anomaly; stale never authorises NEW premium work, may continue authorised work and evidence export per policy | needs a real hour-long wait | HOSTED_API timing | |
| LI | License API | scheduled and resolver via adapter | HTTP status, results shape, `{}` or per-app `error` in a 200, 403, 429 + Retry-After; 1 request per 5 min per installation; at most hourly normally, never per resolver call | HOSTED_API | rate-limit behaviour from consumer (UNKNOWN) | |
| LJ | `appIsLicensed` filter | scheduled | the manifest deliberately omits `filter.appIsLicensed`; NOT_TESTED | | | |
| LK | Override absence | all | no environment variable, flag or payload can switch the adapter or fake a licence | refused | (LOCAL + hosted probe) | |
Reading rule: if `context.license` is absent everywhere on staging and the License API is silent, conclude that staging cannot prove paid-state behaviour and escalate to the owner (a separately approved Marketplace-listed test would be needed). Never add a LICENSE_OVERRIDE shim.
### 8.10 Performance, scale (paged ledger view), interrupted recovery
| ID | Check | Expected | Label |
|---|---|---|---|
| R1 | Exceptions view headline `ft_getExceptionsView_v1 {}` then paged walk (`page:{cursor,limit<=200}`) over the F3 finding set | headline capped at 200 items; pages 100 per page; one snapshot version; no duplicates; a newer commit gives `SNAPSHOT_CHANGED`, never a mixed set; a KVS rate limit gives `RATE_LIMITED` with a retry hint | LOCAL harness numbers in SCALE_RESULTS_R76H; HOSTED timing is UNKNOWN until run |
| R2 | Admin UI call duration under the 26 s ceiling on the vendor site | recorded per call | MEASURED_HOSTED when filled |
| R3 | Ledger beyond 20,000 entries | NOT run (no billable load testing without approval); the ledger keeps at most 20,000 and discloses PARTIAL `FINDINGS_TRUNCATED:<n>` | LOCAL only |
| R4 | Interrupted recovery: kill the collection mid-run (kill switch + lease expiry), uninstall NOT used | clean stop, resume later without duplicates; interrupted deletion CONTINUE completes; interrupted export aborts at the next page and restarts cleanly | HOSTED when run |
| R5 | Security rows X1-X7: non-admin calls every admin key (refused NOT_ADMINISTRATOR); client-supplied account/installation/scope fields ignored; replay of mutations idempotent; only declared function keys respond, no web trigger, no egress | as stated | LOCAL + HOSTED |
### 8.12 Deletion and identity erasure (LAST)
| ID | Check | Expected | Does not prove |
|---|---|---|---|
| P1 | `ft_deleteSnapshots_v1`: negatives first (wrong typed confirmation, non-admin, data changed gives CONFIRMATION_STALE), then PREVIEW, typed `DELETE` CONFIRM, CONTINUE until done | refusals as stated; independent re-enumeration shows zero keys for every KEY_FAMILIES prefix, zero ftgov cells, zero ftjob entities | backups outside Forge storage; customer installs |
| P2 | Signed deletion receipt | verifies offline with the pinned fingerprint; revocation list `receipt_key_revocations.json` empty; tampered receipt fails | |
| P3 | Identity erasure (F5) and NO RESURRECTION (retries, queued events, history reconciliation, maintenance) | erased pseudonym never matches a grant, never satisfies independent review; history entries remain as history; the reconciliation step (U4) does not recreate the identity | free-text inside hashed records beyond the certified redaction (documented limit) |
| P4 | Identity persistence OFF | material actions needing durable identifiable attribution refused with a reason; licence activation is NOT consent | consent UX for real customers |
## 9. Bounded cost plan and AUTOMATIC termination
Purpose: make the hosted run provably small and stop it without discretion. Figures are labelled MODEL (derived from `econ_model.md`, SCALE_RESULTS_R76/R76H, AUDIT_RETENTION_ECONOMICS_R76), MEASURED_LOCAL (harness, not Forge) or UNKNOWN. No hosted measurement exists. Prices: Forge price page "last updated Nov 17, 2026" as recorded in `econ_model.md` (DOCUMENTED; re-check before external use). NO billable load testing, no xl/large-site scale run and no bulk synthetic data beyond the vendor site's own size is authorised; any such extra needs its own owner line item.
### 9.1 Inputs
| Input | Value | Label |
|---|---|---|
| Free allowance per app per month | functions 200,000 GB-s; KVS reads 0.1 GB; KVS writes 0.1 GB; logs 1 GB | DOCUMENTED; pooled across installs/environments is the plain reading (not stated verbatim); allowance already consumed by production 3.0.0 and the 2 external installs UNKNOWN |
| Overage prices (USD) | 0.000025 per GB-s; reads 0.055 per GB; writes 1.090 per GB; logs 1.005 per GB | DOCUMENTED |
| Staging counts toward usage | "all environments"; exemption only for the first five sandboxes of a production site; whether this vendor site qualifies UNKNOWN | DOCUMENTED / UNKNOWN |
| Idle pump (hourly, 24/day) | 28 reads, 18.3 KB read, 2 writes, 139 B written per pump; ~2 s at 0.5 GB per pump | MEASURED_LOCAL bytes; duration MODEL (UNKNOWN 0.5 to 10 s) |
| Pump upper case | 10 s, retry x1.25: 150 GB-s per day | MODEL |
| Full admin UI call | up to 16.4 s (xl local), asserted below 26 s; ~8 GB-s per call at 0.5 GB | MEASURED_LOCAL (virtual time) |
| Paged exceptions walk | 200 pages at 20,000 entries reads 55.7 MB in total (NOT run hosted) | MEASURED_LOCAL |
| Audit event | 588 B stored; 2 reads and 3 writes per append | MEASURED_LOCAL |
| Signed export / key operations, privacy-reporting calls, auditor page loads | per-call cost not measured hosted | UNKNOWN (bounded by the daily ceilings below) |
| Logs | 500 B per invocation | MODEL (ASSUMPTION) |
| Entity-store price, write-index amplification, retries, storage at rest, log metadata | not priced or not stated | UNKNOWN |
| Hosted run window | 7 calendar days maximum per package (time-box) | policy choice, owner may shorten |
### 9.2 Daily ceilings (any breach triggers the stop rule)
| Resource per UTC day (whole app, staging) | Expected idle | Ceiling | Ceiling as share of monthly free allowance over 7 days | Label |
|---|---|---|---|---|
| Function invocations, all modules | ~24 pump + test-driven calls | 1,500 | n/a (no documented invocation quota in sources read) | MODEL-derived policy |
| Scheduled-trigger (pump) invocations | 24 | 30 | n/a | MODEL (hourly) |
| Queue-consumer invocations | 0 unless a collection is queued | 200 | n/a | policy |
| Function compute | 24 to 150 GB-s | 1,000 GB-s | 3.5 percent | MODEL |
| KVS reads | ~0.44 MB | 2 MB | 14 percent of 0.1 GB | MEASURED_LOCAL x MODEL |
| KVS writes | ~3.3 KB | 1 MB | 7 percent of 0.1 GB | MEASURED_LOCAL x MODEL |
| Logs | ~12 KB | 10 MB | 7 percent of 1 GB | MODEL |
| Error or retry-loop log lines | 0 | 100 | n/a | policy |
| App storage on the site at any time | far below | 25 MB (audit maximum 20,000 events ~12 MB) | n/a (no price documented) | MEASURED_LOCAL; price UNKNOWN |
Worst-case spend if every unit up to the 7-day ceilings were billable (no allowance left): functions 7,000 GB-s x 0.000025 = USD 0.175; reads 14 MB x 0.055/GB = USD 0.0008; writes 7 MB x 1.090/GB = USD 0.0076; logs 70 MB x 1.005/GB = USD 0.0704; total about USD 0.26 per package window (MODEL; excludes entity-store, storage-at-rest and staging-counting UNKNOWNs). Billing is monthly in arrears, so the daily console check is the control.
### 9.3 Measured-hosted cost collection plan
Operator records, once per UTC day (twice on days 1 and 2): per-module invocations, GB-s, KVS read and write volume, log volume, stored size, from the Developer Console usage and invocation views, into the evidence log with the T-check outcome. At day 7 the final cost statement compares MEASURED_HOSTED against every ceiling and replaces the MODEL/UNKNOWN labels in `econ_model.md` ONLY for quantities actually read. Quantities the console does not expose stay UNKNOWN (never zero, never invented).
### 9.4 AUTOMATIC TERMINATION CONDITIONS (no discretion; the operator executes, not decides)
Operator: the owner, or one operator named by the owner in the approval (<OWNER_TO_FILL: operator>). The author and the orchestrator do not run the hosted test, hold no Forge login and do not decide to continue past a stop.
| # | Condition | Required action | Deadline |
|---|---|---|---|
| T1 | Any daily ceiling above is reached | Stop testing; collection opt-in OFF (kill switch) and uninstall from the vendor site (`forge uninstall -e staging -s <SITE> -p Jira`) | same UTC day |
| T2 | Pump invocations exceed 30 in a UTC day, or the trigger fires other than hourly | Uninstall (a kill switch does not stop the platform invoking the pump; only uninstall removes the trigger) | immediately |
| T3 | Usage data cannot be read (console unavailable or lagging) for 48 hours | Treat as ceiling breached: uninstall | at 48 h |
| T4 | Day 7 of the window, whatever the progress | Uninstall; incomplete rows stay NOT_RUN | day 7 |
| T5 | More than 100 error or retry log lines in a day, or a 429 storm over 1 hour | Kill switch, then uninstall | within 2 h |
| T6 | Any sign of customer data, a non-synthetic account (including a non-published account in privacy reporting), or an unexpected install on another site | Uninstall at once; report to the owner | immediately |
| T7 | Any call returning a result that indicates a fail-open (paid action allowed without entitlement, cross-installation read, export of another installation, unauthenticated access to the auditor page, a signed document with the wrong environment label) | Stop; preserve logs; do not retry; report as a material security finding | immediately |
| T8 | Owner revokes approval, the approval expires, or the candidate SHA advances beyond `02274e041dcbd703b702fd70926792f941e588a5` | Stop and uninstall | immediately |
| T9 | Any billable load test, or any activity outside this package's rows, is requested | Refuse; needs a separate owner approval | immediately |
No app-side automatic expiry or Forge-side hard spend cap is documented in the sources read (UNKNOWN); termination therefore rests on the operator actions above and on the guard's `expiresAt` for the DEPLOY approval (which bounds deployment, not runtime). A calendar reminder on days 1 to 7 is an owner convenience, not created here.

## 10. Rollback
1. Stop: apply T1 to T9 as applicable (kill switch; uninstall of the vendor-site install; `forge uninstall` removes the app's storage with the install, UNVERIFIED hosted).
2. Redeploy the previously approved staging SHA through the same guard with a NEW approval record (none exists for this purpose). The previous staging deployment may be another R76H package or an older SHA: UNKNOWN until staged.
3. The licensing block is the only manifest difference from A: remove it by redeploying the free manifest (default `manifest.yml`, no `--manifest`) with its own approval. Forge semantics of removing licensing and what happens to an existing install are UNKNOWN.
4. Confirm the application repository is unchanged (`git diff origin/integration/r76h -- atlassian/forge-app/manifest.yml` empty for A/B; for C it shows only the two reviewed items); production environment never touched; `git -C <guard> status` clean; consumed approvals stay in the one-time-use ledger.
5. Delete scratch copies of manifests, exported synthetic packs/extracts and any staging key material held outside the vendor site.
6. Record the rollback in the evidence log with timestamps.

## 11. Evidence to collect
- CLI transcripts with timestamps, the SHA and the binding reference for every step; guard `PLAN` and `workspace verified` lines; Forge deploy and install output; `forge lint` output.
- Sanitised function logs per context (resolver, scheduled, consumer): presence of `context.license` and key names only, entitlement state, reasons, anomalies; no identifiers, no values.
- Daily usage record against the ceilings with the T-check outcome.
- Each acceptance row: PASS / FAIL / NOT_RUN, the real response (redacted), timing, label (HOSTED, SIMULATED, HOSTED_API, RESOLVER_ONLY). `node tools/hosted_acceptance.mjs template > evidence.json` and `verify evidence.json` (no network; refuses secret-looking values or e-mail addresses, exit 3).
- Offline verifier output for every exported pack, scoped extract and deletion receipt; one-byte tamper results; pinned fingerprint record; screenshots/recordings of W1 to W9 in the UI; stopwatch times.
- Findings list (every deviation, with severity) and a decision on each UNVERIFIED item.
Rows become HOSTED_PROVEN only when filled from a real run at this exact SHA and recorded in the evidence ledger.

## 12. Residual hosted unknowns
1. Whether Forge classifies this deploy as minor or major and what consent it requires.
2. Real pump, collection and consumer durations, billed GB-s and KVS bytes; entity-store pricing; index amplification; storage-at-rest billing; whether staging usage is billed for this site.
3. Whether `api.asApp` may read permission schemes and project roles in a scheduled run.
4. KVS and entity eventual consistency and throttling under compare-and-set; Forge secret storage under concurrent exports.
5. Audit TTL at 364/365 days and trim at the cap are not provable in 7 days.
6. The 2.2.0 source artefact is not in the repository: a true 2.2.0 upgrade cannot be reproduced.
7. Non-administrator reachability and issue-level security for delegated reads (no `jira:globalPage` on this SHA).
8. Genuine COMMERCIAL licence evidence does not exist and is not obtainable on staging.
9. Customer-visible workload benefit (W1 to W9) is a synthetic model; a vendor-site run gives HOSTED at best, never CUSTOMER or savings evidence.
10. `FORGE_CONTRACT_R76` section 7 items: `context.license` in scheduled/consumer invocations; whether `forge install --license` populates `context.license` or only the License API; License API answers and 403 shape; rate limit from scheduled and consumer contexts.
11. Marketplace re-approval of a major version (licensing) and Atlassian's answer on free to paid on the same listing are outside staging and block any paid release regardless of this run.

## 13. What this package does NOT include
- `jira:globalPage`, the auditor page and unlicensed access (package C)
- `report:personal-data` and privacy reporting (package C)
- the free-manifest acceptance (package A)
- every item of section 2 "Not included", repeated by reference: no production, no billing, no customer/external installation change, no external communication, no spend beyond section 9, no new scopes beyond those named in this package, no merge or release, no LICENSE_OVERRIDE shim.

### 14.1 Exact-binding approval request (full digests; NOT SIGNED)
**STATUS: READY FOR OWNER SIGNATURE.** All requirements of this package are satisfied (exact-commit CI green, tree-identical CI green, local checks, binding BINDING_OK, clean-build digests identical). The ONLY remaining item is `forge lint` (section 4.1), which needs the owner's Forge login.
| Field | Value |
|---|---|
| applicationSha | `02274e041dcbd703b702fd70926792f941e588a5` |
| guardSha (guard code commit, successor guard v4) | `b13b39af71c051d574c7af86b6f1cc4103062293` |
| target / environment / environmentId | public / staging / `b4f77793-245c-413b-805f-50a3576ecb79` |
| appId | `21f0bae2-05f4-49ab-96a6-cc4f245bde86` |
| manifestPath / manifestSha256 | `manifest.nonprod-licence.yml` / `a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab` |
| licensingEnabled | true |
| generatedLicenceConfigSha256 | `1bb0788ac33d400f17a20e512326d00378333c512fdf79c718414ee8b34022f8` |
| buildDigest (BUILT deploy tree) | `bba0ec8dca3367a731f9c6a5b6c92da16da628e2a8d17d108a227d543d472368` |
| packageLockSha256 | `f84e36364bb0e77d758bfa5cdd9dfa1e40621e16ef19d7cbbd8d02d42291b707` |
| assetsSha256 (actual deploy assets after a clean UI build: `rm -rf src/gadget-ui/dist`, `npm ci`, `npm run build:gadget`) | `edd60ea66bbfe40b2dc9dcadbe4dd2bf3475965d9aed7e6e6408b31e5eebab14` |
| digestScheme | `hv:2 (recursive canonical JSON, RFC 8785 profile); a binding without this field is legacy hv:1 whose digest covered top-level fields only` |
| bindingDigest | `33ad803d50a47cb38c26151a369fe18e3a81361ab5dbe16ed24d0b7e711ce7d7` |
| approvalId (generated for this request; NOT YET SIGNED; one-time use) | `4109625f-5671-4c1d-ad43-3a8885bc5a2b` |
| expiresAt (proposed: 72 h after preparation 2026-12-09T11:50:11Z; the owner may shorten, never lengthen beyond 7 days) | `2026-12-12T11:50:11Z` |
| approvedBy / approvedAt | OWNER ONLY (empty until the owner signs) |
Exact commands (nothing below has been executed against Forge; steps 1 to 3 are local and read-only):
```
# 1. clean build of the deploy tree at the exact SHA
git -C <candidate> checkout --detach 02274e041dcbd703b702fd70926792f941e588a5; cd <candidate>/atlassian/forge-app
npm ci && node tools/gen_build_artifacts.mjs && rm -rf src/gadget-ui/dist && npm run build:gadget
node tools/gen_licence_build_config.mjs --manifest manifest.nonprod-licence.yml
# 2. bind and verify (environment is REQUIRED by verify)
node tools/release/candidate_binding.mjs bind --manifest manifest.nonprod-licence.yml --environment staging --app-sha 02274e041dcbd703b702fd70926792f941e588a5 --out /tmp/binding.json
node tools/release/candidate_binding.mjs verify --binding /tmp/binding.json --manifest manifest.nonprod-licence.yml --environment staging     # must print BINDING_OK
# 3. guard derived values (the guard checkout must be exactly b13b39af71c051d574c7af86b6f1cc4103062293 and clean; a scratch approval is needed only to reach this point)
node <guard>/atlassian/forge-app/tools/release/ft_release_guard.mjs --target public --env staging --expect-sha 02274e041dcbd703b702fd70926792f941e588a5 --expect-guard-sha b13b39af71c051d574c7af86b6f1cc4103062293 --repo <candidate> --approval <approval JSON in the guard repo> --manifest manifest.nonprod-licence.yml --print-binding
# 4. after the owner has committed the signed approval JSON in the guard repository: dry run (default, deploys nothing)
node <guard>/atlassian/forge-app/tools/release/ft_release_guard.mjs --target public --env staging --expect-sha 02274e041dcbd703b702fd70926792f941e588a5 --expect-guard-sha b13b39af71c051d574c7af86b6f1cc4103062293 --repo <candidate> --approval <approval JSON in the guard repo> --manifest manifest.nonprod-licence.yml --require-signed-approval --verify-remote
# 5. execution (owner/coordinator only; consumes the approvalId): the same command plus --execute
```
### 14.2 What the owner must sign (nothing is signed; this agent creates no approval)
For package B the owner (not this agent) must, in the GUARD repository, create ONE new approval record naming: guard code commit `guardSha` = `b13b39af71c051d574c7af86b6f1cc4103062293` (successor guard v4); `applicationSha` = `02274e041dcbd703b702fd70926792f941e588a5`; `target` public; `environment` staging and `environmentId` `b4f77793-245c-413b-805f-50a3576ecb79`; `appId` `21f0bae2-05f4-49ab-96a6-cc4f245bde86`; `manifestPath` = `manifest.nonprod-licence.yml` and `manifestSha256` = `a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab`; `assetsSha256` = `edd60ea66bbfe40b2dc9dcadbe4dd2bf3475965d9aed7e6e6408b31e5eebab14`; `digestScheme` and `bindingDigest` = `33ad803d50a47cb38c26151a369fe18e3a81361ab5dbe16ed24d0b7e711ce7d7` (hv:2) as printed by the guard's own `--print-binding` on the BUILT deploy tree; `deployedManifestSha256`, `licensingEnabled`, `generatedLicenceConfigSha256`, `buildDigest`, `packageLockSha256` exactly as section 1; a fresh unique `approvalId`; a future `expiresAt` (at most 7 days); `approvedBy` and `approvedAt`; no `productionReleaseApproved`. Before signing, exact-commit CI at `02274e041dcbd703b702fd70926792f941e588a5` must be green (branch release/candidate-c8c-02274e04; results into section 5). Earlier approvals and one-time ledger entries for any previous candidate (8b, ac5f85e7, 01175027, guard 9d048b1d) are VOID for this package. The commit/branch that holds the approval in the guard repository is the coordinator's; `--require-signed-approval` is recommended.

## 15. Proposed owner approval text
**THIS IS PROPOSED TEXT. IT IS NOT AN APPROVAL.** It states nothing as approved and creates no authorisation. The owner may give it, verbatim or amended, as written authorisation.

> I, <owner name>, authorise, at application SHA `02274e041dcbd703b702fd70926792f941e588a5` exactly (origin/integration/r76h), a guarded NON-PRODUCTION STAGING deployment of the LICENSING_ENABLED candidate described in `docs/enterprise/staging/STAGING_APPROVAL_B_LICENSING_R76H.md` to the Forge app `21f0bae2-05f4-49ab-96a6-cc4f245bde86`, staging environment `b4f77793-245c-413b-805f-50a3576ecb79`, using release guard `b13b39af71c051d574c7af86b6f1cc4103062293`, manifest `manifest.nonprod-licence.yml` (sha256 `a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab`), generated licence config sha256 `1bb0788ac33d400f17a20e512326d00378333c512fdf79c718414ee8b34022f8`, build digest `bba0ec8dca3367a731f9c6a5b6c92da16da628e2a8d17d108a227d543d472368`, gadget assets digest `edd60ea66bbfe40b2dc9dcadbe4dd2bf3475965d9aed7e6e6408b31e5eebab14`, package-lock sha256 `f84e36364bb0e77d758bfa5cdd9dfa1e40621e16ef19d7cbbd8d02d42291b707`, and installation on the vendor-controlled synthetic-data site <SITE NAME>, for the hosted acceptance procedure and within the cost ceilings and termination conditions of that document, by operator <OPERATOR>, for at most 7 days from the first deployment (approval record expiresAt <TIMESTAMP>, approvalId <ID>). Flags I additionally authorise on staging only: <list the staging flags to set, e.g. ENTERPRISE_SIGNED_EXPORT with ENTERPRISE_SIGNING_ENVIRONMENT=staging, ENTERPRISE_AUDITOR_ACCESS, ENTERPRISE_IDENTITY_PERSISTENCE; or none>. This authorisation is void if the application HEAD advances past this SHA, any digest differs, or I revoke it in writing. It does NOT authorise production deployment, billing activation, any change to external or customer installations, external communication, spend beyond the stated ceilings, billable load testing, new scopes beyond those named here, the extended manifest, report:personal-data, the jira:globalPage module, or any change to the production manifest.

Approval status at the time of writing: NONE. All placeholders above are open.
