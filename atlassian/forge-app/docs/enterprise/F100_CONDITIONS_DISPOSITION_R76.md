# F100 CONDITIONAL_ACCEPT: disposition of every condition (R76h)

Scope: candidate `integration/r76g` @ `6ec76d9e`; F100 hostile audit v3.1 run `ft_f100_hostile_audit_v3_1_20261209T013009Z_27069` (score 72, CONDITIONAL_ACCEPT, 0 FAIL).
Evidence labels: LOCAL = run in this sandbox by this agent. Nothing here is HOSTED, PRODUCTION or CUSTOMER evidence.
No package file, manifest, scope, allow-list or audit threshold was changed. Two audit-tool defects were fixed (strengthening one control, correcting one mapping); see section 6.

## 0. Summary

| # | Condition | Verdict | Owner action |
|---|---|---|---|
| 1 | 14 duplicate package versions | BENIGN for the shipped Forge backend (1 duplicate bundled: base64-js, harmless); 13 not shipped | none; optional |
| 2 | Security-sensitive packages outdated (6) | BENIGN: 0 advisories; 4 runtime Forge packages are patch/minor behind and held by the exact-pin policy; 2 dev-only majors | schedule a pinned-exact bump with FORENSIC hash refresh, not urgent |
| 3 | trufflehog unavailable | RESOLVED for tooling (trufflehog 3.100.1 and gitleaks 8.30.1 obtained and run). **Scanning surfaced 2 exposures the audit could not see** | **Owner action required (section 3.4)** |
| 3b | Phase 2 history scan scanned 0 commits (new, found here) | GENUINE audit defect: false assurance. Fixed fail-closed | none |
| 4 | 3 skipped tests | BENIGN: scale-gated (`FT_SCALE_FULL=1`); all 3 pass when run | none |
| 5 | 39 MEDIUM + 3 LOW | 34 benign-by-class, 1 false positive FIXED (export handler mapping), 1 product honesty note, 5 tool-availability conditions | see section 5 |

## 1. Duplicate package versions (14)

Method: real `npm ci` in a scratch clone of `6ec76d9e`; `npm ls --all`; the backend was bundled with rolldown from the three manifest entry points (`gadget-resolver.ts`, `enterprise/scheduled.ts`, `enterprise/consumer.ts`, platform node) and the node_modules inputs enumerated. This approximates the Forge bundler (which also follows imports); exact `forge deploy` bundle contents are HOSTED-unverifiable here (CLI needs login). The shipped UI is `src/gadget-ui/dist` built from `src/gadget-ui` which has its own lockfile.

Shipped backend bundles 29 npm packages (all three entry points): `@forge/{api,auth,egress,events,i18n,kvs,resolver,util}`, `@swc/helpers`, `ajv`, `fast-deep-equal`, `fast-uri`, `json-schema-traverse`, `lodash`, `tslib`, `crypto-js`, and the pdfkit tree (`pdfkit, fontkit, brotli, base64-js, linebreak, clone, dfa, jpeg-exif, png-js, restructure, tiny-inflate, unicode-properties, unicode-trie`). `src/gadget-ui` has 67 locked packages, one production package (`@forge/bridge` 3.5.0), zero duplicates, `npm audit` 0.

| Package: versions | Pulled by (npm ls) | In shipped bundle? | Risk |
|---|---|---|---|
| `base64-js` 0.0.8, 1.5.1 | `pdfkit>linebreak` (0.0.8), `pdfkit>fontkit>brotli` and `unicode-properties` (1.5.1) | **YES, both** (PDF export path) | Harmless: pure base64 codec, no advisories, no network or parsing of untrusted structure beyond base64; two majors coexist by design of upstream |
| `@atlaskit/atlassian-context` 1.2.0/2.0.0, `@atlaskit/feature-gate-js-client` 6.0.2/8.0.2, `@atlaskit/platform-feature-flags` 0.3.0/2.2.2, `@atlaskit/editor-prosemirror` 8.0.3/9.0.1, `prosemirror-model` 1.25.4/1.25.13 | root `@forge/bridge@7.4.0 > @atlaskit/adf-schema, tokens, tmp-editor-statsig, react-ufo` | No. Root `@forge/bridge` 7.4.0 is imported only by `src/ui/*.tsx` (not a manifest resource) and tests. The shipped UI uses `src/gadget-ui`'s own `@forge/bridge` 3.5.0 | None for shipped code; supply-chain visibility only |
| `entities` 4.5.0/6.0.1/7.0.1/9.0.0, `parse5` 7.3.0/8.1.1, `whatwg-encoding` 2.0.0/3.1.1, `whatwg-mimetype` 4.0.0/5.0.0, `html-encoding-sniffer` 3.0.0/6.0.0 | `@forge/api > @forge/manifest > cheerio` (prod tree, CLI/manifest tooling, not imported by app source) and `jsdom`/`http-server` (dev) | No | None for shipped code |
| `ansi-styles`, `picomatch` 2.3.2/4.0.7, `fsevents` | `http-server`, `vitest`, `playwright`, `jsdom` | No (dev only; `fsevents` is optional macOS) | None |

Verdict: the F100 phase counts duplicates over the whole lockfile (dev tree included). Only `base64-js` duplicates reach the shipped backend and it is harmless. None of the audit's 25 critical-list packages is duplicated. No package change is warranted. Evidence: `/tmp/ft-stage/deps-scratch/{lsall,lsprod,bundled_modules}.json` (LOCAL, scratch).

## 2. Outdated security-sensitive packages

`npm audit` (root, all and `--omit=dev`) = 0 vulnerabilities of 361 packages; `src/gadget-ui` = 0 of 67 (LOCAL; registry advisory service). OSV (`api.osv.dev`) is blocked by the sandbox proxy (HTTP 403), so no second advisory source could be consulted: **not independently confirmed beyond npm audit**.

| Package | Current / wanted / latest | Runtime or dev | Disposition |
|---|---|---|---|
| `@forge/api` | 8.5.1 / 8.5.1 / 8.6.0 | runtime, bundled | Minor behind; no advisory |
| `@forge/events` | 3.0.11 / 3.0.11 / 3.0.12 | runtime, bundled | Patch behind; no advisory |
| `@forge/kvs` | 2.1.3 / 2.1.3 / 2.1.4 | runtime, bundled | Patch behind; no advisory |
| `@forge/bridge` (root) | 7.4.0 / 7.4.0 / 7.5.0 | root dev/test only, not bundled (UI bundles gadget-ui's 3.5.0, see below) | No ship impact |
| `vitest` | 4.1.12 / 4.1.12 / 5.1.2 | dev | Major; not shipped; defer |
| `typescript` | 5.9.3 / 5.9.3 / 7.0.2 | dev | Major (native-compiler rewrite); not shipped; defer |

Upgrade-safety experiment (scratch only, nothing committed): `@forge/events 3.0.12`, `@forge/kvs 2.1.4`, `@forge/api 8.6.0` pinned exact: `tsc --noEmit` exit 0, `npm audit` 0, 103 test files touching those packages: 102 pass, 1 fails (1255/1256 tests): `tests/domain/enterprise/runtime/queueForge.test.ts` asserts `@forge/events` is exactly `3.0.11` (the pin itself, by design). So the bump is functionally safe locally but needs: `package.json`/`package-lock.json` change, that test updated, baseline hash refresh by FORENSIC, and CI. Not done because no genuine vulnerability requires it. HOSTED behaviour of the newer platform packages is UNKNOWN.

Observation (not a condition, not changed): `src/gadget-ui/package.json` declares `"@forge/bridge": "^3.0.0"` (caret, not exact) although the policy is exact pins; the lockfile pins 3.5.0 and the build uses `npm ci`, so the shipped version is deterministic. The shipped UI bridge (3.5.0) is two majors behind the latest 7.5.0; not audited by the F100 outdated phase (it only inspects the root). Owner decision: align to exact pin and decide on a bridge major upgrade (HOSTED UI risk).

Owner action: none urgent. Optional single pinned-exact bump PR with FORENSIC hash refresh.

## 3. Secret scanning

### 3.1 Tools obtained (LOCAL, TLS untouched, no verification disabled)
- gitleaks 8.30.1: `go install github.com/zricethezav/gitleaks/v8@latest` via the Go proxy. Binary sha256 `c480ea60...43c72`.
- trufflehog 3.100.1 (Go-install blocked by upstream `replace` directives; `pip trufflehog` is the unrelated legacy 2.x; npm `trufflehog` is unrelated): release tarball downloaded over HTTPS from GitHub releases, sha256 `b2460688...0ad69` equals the release `checksums.txt` published beside it (same origin, so integrity not independent provenance).
- Not attempted: trufflehog **verification** (`--no-verification` was used on purpose: verification sends candidate credentials to third-party vendor APIs, and may not be authorised). Every trufflehog finding is therefore **unverified**, meaning not tested, not "proven fake". 0 verified.
- Not available: `gh api .../secret-scanning/alerts` and repo security settings (403, API path not permitted through the sandbox proxy). GitHub push-protection / secret-scanning status is UNKNOWN. Repository `Firsttry-Solutions/Firsttry` is **public**.

### 3.2 Results over candidate `6ec76d9e` (521 reachable commits; gitleaks scanned 430 commit diffs, trufflehog 15,819 chunks) and the working tree
| Tool | History | Tree |
|---|---|---|
| gitleaks | 104 findings | 102 findings |
| trufflehog (unverified) | 49 | 49 |

### 3.3 Triage (values never recorded here)
- Benign fixtures/placeholders: jwt.io sample JWT in `sanitize_text.test.ts` and `jwt-pattern-gate.yml`; a Stripe-style placeholder key in `p1_logging_safety.test.ts`; accountId sample in `gap1_pii_logging.test.ts`; a test-only RSA header string and AWS doc example key in scanner test fixtures; `Sec-WebSocket-Key` RFC sample; a placeholder database connection string with a masked password; pip vendored docs URLs; ~90 `generic-api-key` hits that are resolver key names (`..._v1`), `idempotencyKey`, `UI_RESOURCE_KEY`, and audit-state manifests.
- **Not benign, two items:**

### 3.4 Exposures (owner action required; repo is public)
1. **Credential-formatted value (R2-style key id, secret, endpoint, bucket) present in public git history and the then-current tree; issuance, ownership, validity and use unverified (treat as live until the owner proves otherwise).** `S3_INTEGRATION_GUIDE.md` (added in commits `2f7d2a56`/`578927cc`, "S3/R2 storage integration for benchmark artifact archival") contains an R2 access key id (32 hex), a 64-hex secret, an account-specific `*.r2.cloudflarestorage.com` endpoint and bucket `firsttry-bench`, adjacent to the AWS documentation example values. The secret line is still present at the candidate in `audit_artifacts/repo_audit/_raw/rg_secrets.txt` (line 19742). It is not a Forge-app asset (legacy benchmark archival), but it is format-consistent with a real credential (authenticity unverified) and was **not** tested (testing it would be an unauthorised credential use). Treat as exposed: **owner should revoke/rotate the R2 API token** and review bucket access logs. Removing it from the tree does not remove it from history of a public repo; history rewrite is an owner/FORENSIC decision.
2. **Expired Atlassian session JWT plus personal data in a tracked Playwright trace.** `.playwright-smoke-artifacts/smoke_trace.zip` (committed in `30537ea4`, 2026-03-07) contains 36 JWT hits (an Atlassian `session-service` token, iat 2026-01-21, exp 2026-02-20, i.e. expired at the time of this report), a person's email and Atlassian accountId in its claims, plus Azure- and Shortcut-pattern strings (unverified, likely telemetry identifiers). Residual risk: expired token, but personal data and session metadata remain public. Owner action: remove the artifact from the tree, decide on history purge, and invalidate active Atlassian sessions for the affected account as a precaution.

Neither item is detected by the F100 audit (see 3.5), which is why the audit reported "no findings in working tree or history".

### 3.5 Why the audit's own scan was not equivalent (and what it actually did)
- Phase 2 working-tree scan covers only `src/**`; the exposures above live in `audit_artifacts/`, repo root artifacts and docs. 
- "regex/entropy fallback": the entropy heuristic is disabled in `secrets.sh` (commented "disabled for precision"), so it is regex only.
- **Defect (fixed, section 6):** in the audited clean clone `git rev-list --all --count` failed (`Could not read 8429eed6...`, an incomplete shared clone), the script coerced the failure to `0`, scanned 0 commits (`PHASE_02_commits_to_scan.txt` is empty) and still reported `PASS: no findings in working tree or history`. All five audit runs' history result is therefore vacuous. The scans in 3.2 are the first real history scans of this candidate.
- The `trufflehog unavailable` HIGH flag is allow-listed by policy with the rationale "regex/entropy fallback is sufficient". This document does not accept that rationale: the fallback is not equivalent (no detectors, no verification, no archive scanning: the trace zip was invisible to it).
- Independent equivalent evidence that does exist: repo `tools/secret_scan.mjs` (0 non-allow-listed, run by the orchestrator, `src`-scoped rule set), `npm audit` (dependencies only). Neither covers history.

## 4. Skipped tests (3)

Full suite in a scratch clone with `--reporter=json`: 8,492 tests, 8,483 pass, 0 fail, 9 skipped. 6 of the 9 are dist-gated (the scratch clone has no built the built gadget bundle (dist/app.js, generated); they run in the candidate's build gates: `ui_fatal_customer_safety_contract`, three markers in `ui_v745_effective_kind_contract`, `resolver_callers_r76` built-bundle case, `no_fixture_in_release` built-bundle case). The candidate's reported 3 skips (with the bundle built) are exactly the scale-gated ones:

| Test | Gate | Disposition |
|---|---|---|
| `19_full_admin_scale` xl: every invocation under 26 s, job completes or ends PARTIAL | `FT_SCALE_FULL=1` (xl runs ~82 s) | Passes with the flag |
| `33_operating_cost_ledger` findings19998 | `FT_SCALE_FULL=1` | Passes with the flag |
| `33_operating_cost_ledger` findings20001Degraded | `FT_SCALE_FULL=1` | Passes with the flag |

Evidence: `FT_SCALE_FULL=1 npx vitest run tests/runtime/acceptance/19_full_admin_scale.test.ts tests/runtime/acceptance/33_operating_cost_ledger.test.ts`: 2 files, 8/8 pass, 0 skipped, no tracked-file change (LOCAL). Residual: they are not part of the default CI run; owner may decide to run them in a nightly job. Harness-measured (MEASURED_IN_HARNESS), not hosted performance.

## 5. MEDIUM (39) and LOW (3) flags

| Phase | Flag | Count | Disposition |
|---|---|---|---|
| 03 | `ft_exportAccessPack_v1` not found in manifest handlers | 1 | **False positive, fixed.** It is not a manifest function: it is imported by `gadget-resolver.ts` (manifest function `get-status-snapshot-fn`) and executed for admin-only action `EXPORT_PHASE1_PACK` via `ft_getDashboardState_v1`, behind the export-eligibility gate. It is bundled (confirmed in the rolldown module list), reachable (UI `main.ts` sends the action), and the direct-invoke path from the UI is forbidden by `tests/gates/no_ui_forbidden_resolvers.test.ts`. The audit only grepped manifest `handler:` lines for the module basename. Mapping now resolves the manifest entry module's imports (section 6). |
| 04 | Telemetry patterns `@sentry/*`, `Sentry.x(`, `ga(` in node_modules | 3 | Benign. `@sentry/node` 7.106.0 comes only via `@forge/api > @forge/manifest` (manifest/CLI tooling), not in the backend bundle. Only bundled hits: `@forge/util` analytics client (Atlassian platform package, file not in the bundle module list) and `lodash.min.js` (`ga(` token in minified code, false positive). `src/**` has no non-Forge telemetry (audit Phase 4 PASS). |
| 07 | `forge lint` requires auth; `forge deploy --dry-run` unsupported | 2 | Tool availability, not product defects. `forge lint` on both manifests is a documented HOSTED/coordinator-side unknown (R68 gate); owner/coordinator must run it with credentials before any staging package. |
| 10 | Default-fallback / optional-chaining heuristics in export paths | 33 | Pattern heuristic, benign by class. Spot-checked: `ledger.ts` `(head?.sequenceId \|\| 0) + 1` and `head?.chainHash \|\| ""` are the genesis-block case of the audit chain (covered by ledger tests); request `\|\| {}` defaults in exports are input normalisation. One class is a genuine minor honesty gap: `src/export/auditor/htmlReport.ts` lines 631-662 render `(evidenceJson.x \|\| []).length` so a missing evidence array shows "0" rather than "not evaluated". Not fixed here (product copy/behaviour change outside a dependency-and-audit disposition); recommended for the next export slice. |
| 07 | npm test skipped in the audit (`FT_SKIP_TESTS_IN_AUDIT=1`) | LOW | Tests run separately: 8,483/8,483 executed pass (section 4). |
| 07 | ESLint not configured | LOW | Known: repo has no ESLint config; `tsc --noEmit` is the gate. Owner decision whether to add one. |
| 11 | External link validation skipped (deterministic mode) | LOW | Intentional for determinism; link validity UNKNOWN. |

HIGH allow-listed (259) storage-key classifications are out of scope of this task and unchanged (allow-list not touched).

## 6. Changes made on `feature/deps-r76h` (audit tooling only; no package, manifest or scope change)
1. `tools/audit/v3_1/lib/secrets.sh`: if `git rev-list --all --count` fails or returns 0, raise a blocking (non-allow-listed) HIGH flag "history scan is VACUOUS" instead of silently passing. Strengthens a control.
2. `tools/audit/v3_1/lib/manifest.sh`: map a resolver to the manifest entry module that imports it, so the `ft_exportAccessPack_v1` false MEDIUM disappears; a resolver not imported by any entry module is still flagged (negative control).
3. `tests/audit_scanner/f100_audit_fail_closed.test.ts`: 5 tests drive the real shell libraries; 3 of them fail against the pre-change scripts (verified), all pass after.

Consequence for orchestration: F100 re-runs on a clone with unreadable history will now carry a blocking HIGH flag. Run F100 on a complete clone (not `--shared` of a pruned worktree repo).

## 7. Owner actions
1. Revoke/rotate the Cloudflare R2 token exposed in `S3_INTEGRATION_GUIDE.md` history and `audit_artifacts/repo_audit/_raw/rg_secrets.txt`; review bucket access logs.
2. Remove `.playwright-smoke-artifacts/smoke_trace.zip` (and the R2 line) from the tree; decide on public-history purge; invalidate Atlassian sessions for the affected account.
3. Enable GitHub secret scanning + push protection and confirm status (not readable from the sandbox).
4. Decide whether to schedule `FT_SCALE_FULL=1` in a nightly job.
5. Optional: pinned-exact bump of `@forge/{api,events,kvs}` with FORENSIC hash refresh; align `src/gadget-ui` `@forge/bridge` to an exact pin.
6. Run `forge lint` on both manifests coordinator-side.
