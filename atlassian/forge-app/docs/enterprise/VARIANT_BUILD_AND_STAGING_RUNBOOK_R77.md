# Non-production enterprise variants: scripted build and hosted staging acceptance runbook (R77)

Status: tooling and runbook only. Nothing here deploys, installs, signs or approves anything. No variant has been deployed to a hosted app, and no hosted behaviour of any variant is proven. Five variants are WIRED in the staged tree by an overlay (section 2a); the remaining five are staged inert. A scripted hosted-staging acceptance harness exists (section 4a); it has been unit-tested against fakes only and never run. `forge lint` and every `forge` command are run by the coordinator or the owner, never by this build.

## 1. What a variant is

A variant is the shipped app with ONE manifest change that the owner has not approved for production (new scopes, or an outbound-fetch declaration), staged as a SEPARATE non-production app identity. The registry is `tools/variants/variants.json`:

| Variant | Manifest change | Wired in the staged tree | Design document |
|---|---|---|---|
| `alerting-egress` | `permissions.external` (Slack and Teams incoming-webhook hosts) | YES: `deps.alerting.delivery` and the pump's alerting port | `docs/enterprise/ALERTING_LMR03_R77.md` |
| `write-restore-field` | scopes for restoring a custom field (`write:field:jira` and reads) | YES: `deps.writeRestore` | `docs/enterprise/WRITE_CAPABILITY_RESTORE_FIELD_R77.md` |
| `ops-journey` | the `write-trash-field` manifest (`delete:field:jira` and reads) | YES: `deps.opsJourney` (journey port, trash-schema change store, kill switch) | `docs/enterprise/OPS_JOURNEY_R77.md` |
| `ops-restore` | the `write-config-restore` manifest (`write:field`, `write:permission`, `write:project-role` and reads) | YES: `deps.opsRestore` (config-restore adapter, CONFIG_RESTORE change store, signed-snapshot store, DEFAULT-DENY restore-access policy and snapshot-trust policy) | `docs/enterprise/OPEXEC_R77.md` |
| `ops-access-removal` | the `write-access-removal` manifest (`delete:permission:jira`, `write:project-role:jira` and reads) | YES: `deps.opsAccess` and `deps.opsRecert` (removal adapter, ACCESS_REMOVAL change store; the recertification DATA source is unavailable in this build) | `docs/enterprise/OPEXEC_R77.md` |
| `write-access-removal` | the same removal scopes | NO (inert alone: consumed by `ops-access-removal`) | `docs/enterprise/OPEXEC_R77.md` |
| `write-trash-field` | adds `delete:field:jira` | NO (inert alone: the consuming `JourneyPort` is supplied by `ops-journey`) | `docs/enterprise/WRITE_CAPABILITY_TRASH_FIELD_R77.md` |
| `write-config-restore` | adds `write:permission`, `write:project-role`, `write:field` | NO (inert alone: consumed by `ops-restore`) | `docs/enterprise/WRITE_CAPABILITY_CONFIG_RESTORE_R77.md` |
| `write-restore-field-rollback` | `write:field:jira`, `delete:field:jira` and reads | NO (no deps field consumes the rollback adapter) | `docs/enterprise/WRITE_CAPABILITY_RESTORE_FIELD_ROLLBACK_SCOPE_R77.md` |
| `write-create-task` | issue and comment write scopes | NO (no deps field consumes the task adapter) | `docs/enterprise/WRITE_CAPABILITY_CREATE_TASK_R77.md` |

Name rule: a `write-*` variant is the manifest plus adapter ONLY (inert); the `ops-*` variant of the same manifest is the wired journey. Names changed from the first version of this runbook: `write-config-restore` and `write-trash-field` previously pointed at the restore-field and rollback manifests; they now point at their own directories, and `write-restore-field` and `write-restore-field-rollback` carry the former content. `ops-journey` is now defined (it reuses the `write-trash-field` manifest).

## 2. The build (`tools/variants/build_variant.mjs`)

```
npm run build:gadget            # the bundle must exist; the checkout must be clean (tracked files)
node tools/variants/build_variant.mjs --variant <name> --env <development|staging> \
     --app-id ari:cloud:ecosystem::app/<uuid of a SEPARATE registered non-production app> --out <new empty directory outside src/ and variants/>
```

Guard (`tools/variants/variant_guard.mjs`, same pattern as the release guard: explicit allow-list, production refusal, digests, draft-only): the build REFUSES

* an unnamed environment, `production`, or any environment other than `development` and `staging`;
* `FORGE_ENVIRONMENT`, `FT_ENV`, `FT_ENVIRONMENT`, `NODE_ENV` or `FT_RELEASE_MODE` equal to `production` in the process environment;
* a missing or malformed app id, the shipped manifest app id, the public app id and the production app id (listed in the registry);
* a variant manifest that removes or changes ANY shipped manifest line (only additions are allowed, apart from the app id line);
* an unknown variant, a missing gadget bundle, a dirty checkout, and a non-empty or in-source output directory.

It never calls `forge`, the network, npm publish or any deploy step; its only child process is `git` (status, rev-parse). It does not modify `manifest.yml`, `src/` or `dist`.

Output (deterministic: sorted traversal, no timestamps; the build id is a hash of the recorded inputs; two builds of the same inputs are byte-identical):

* `app/`: the deployable tree (variant manifest with the new app id, `src/` without tests, the built bundle, `package.json`, lockfile, `tsconfig.json`) and `variants/**/*.ts` as a SIBLING of `src/` (so the adapters' `../../src/...` imports resolve). A variant without an overlay keeps these files inert: nothing in the staged `src/` imports them.
* `VARIANT_BUILD.json`: source SHA, shipped / variant / output manifest digests, the manifest lines the variant adds, the assets digest (release-guard method: sha256 over sorted `relpath\0sha256(file)\n`), the staged-files digest, build id, `deployed: false`, `signed: false`, `adaptersWired` (true only when an overlay was applied), `wires` and, per overlay file, the shipped and staged digests.
* `approval.draft.UNSIGNED.json`: a DRAFT with `DRAFT_UNSIGNED: true`, `productionReleaseApproved: false` and `[FILL]` for approver and time. It is not an approval and creates no authority; the owner completes and signs it in the release-guard repository.

### 2a. The overlay (wiring without touching `src/`)

A wired variant ships `variants/<name>/overlay.json` plus its own module(s) under `variants/<name>/overlay/`. The build applies it ONLY in the staged tree:

* shim: the shipped `src/infra/enterprise/deps.ts` is kept beside it as `deps.base.ts` (byte-identical) and the variant's `deps.ts` takes its place: it re-exports the base and wraps `createForgeEnterpriseDeps` to add the variant's deps field (`alerting.delivery`, `writeRestore`, or `opsJourney`);
* patch (`alerting-egress` only): two exact-anchor edits of `src/enterprise/scheduled.ts` that add the delivery adapter to the pump's alerting port; each anchor must occur exactly once in the shipped file or the build refuses.

Guard rules (`overlayRefusals`): targets are limited to the allow-list in the registry (`deps.ts`, `forgeRuntime.ts`, `scheduled.ts`); the overlay source must live under `variants/<name>/overlay/`; a patch may not touch a shimmed file; the manifest, dist, domain and resolver code can never be overlaid. `src/`, `manifest.yml` and the bundle in the checkout are never modified; the record lists every overlaid file with its shipped and staged sha256. The read-only static guards on `src/` are untouched because `src/` still has no wiring.

Local bundler probe (`tools/variants/probe_bundle.mjs --stage <build output dir under this app directory>`): a stand-in for the Forge bundler (the real one is not available offline). It bundles all three manifest handler entries with esbuild, resolving `@forge/*` and the overlay imports, and runs `tsc --noEmit` on the staged tree. A staged variant must give 0 bundle errors and 0 type errors. This does NOT replace `forge lint`, `forge deploy` or hosted behaviour (all UNPROVEN, run by the owner or coordinator). Probe output directories (`.variant-probe/`) are git-ignored.

`ops-restore` safety defaults: restoring a permission grant or role actor is refused (`RESTORE_POLICY_DENIES_COMPONENT`) unless the owner sets the staging Forge variable `FT_RESTORE_ACCESS_POLICY_JSON` (`{"version","allowedComponents":["C5_PERMISSION"|"C6_ROLE_ACTOR"],"deniedPermissions":[...]}`); `ADMINISTER`, `SYSTEM_ADMIN` and `ADMINISTER_PROJECTS` stay denied whatever is supplied, and a malformed value gives the default-deny policy. No snapshot verifies (no restore at all) until the owner sets `FT_SNAPSHOT_POLICY_JSON` (`{"trustedFingerprints":[...],"keyHistory":[...]}` from the signing-key view); the environment is fixed to `staging`. `ops-access-removal`: the recertification journey answers `RECERT_DATA_UNAVAILABLE` because no recertification decision or observation store exists in the shipped source; the access-removal journey itself is wired.

Remaining owner prerequisites before any hosted run: a separate non-production Forge app id per variant, and a Forge token for the owner/coordinator to deploy. The wiring itself is no longer a prerequisite for `alerting-egress`, `write-restore-field` and `ops-journey`; it still is for `write-trash-field`, `write-config-restore`, `write-access-removal`, `write-restore-field-rollback` and `write-create-task` (they stay inert). Wired for the two journeys of this section: `ops-restore` and `ops-access-removal`.

## 3. Prerequisites the owner provides (not invented here)

A separate registered Forge app per variant (or one shared non-production app) with its own app id; a dedicated Jira Cloud test site holding synthetic data only; the staging environment; the release-guard approval record. For `alerting-egress`: a test Slack or Teams incoming webhook that the owner controls (never a customer's).

## 4. Hosted staging acceptance scenarios (all UNPROVEN until executed)

Every scenario: synthetic data only, staging only, record `VARIANT_BUILD.json` buildId and digests in the evidence, and stop on any production signal. "Proves" and "Does not prove" are stated so that no result is over-read.

**V-T1 (all variants) Identity and isolation.** Steps: `forge lint` the staged manifest with the variant app id (zero errors); deploy to staging by the owner through the release guard; install on the synthetic site. Expect: the app id is the variant id, the production app is untouched, the install consent screen lists exactly the added scopes or the external host. Proves: the variant manifest is accepted and consent shows the delta. Does not prove: behaviour.

**V-T2 (all variants) Baseline unchanged.** Steps: run the shipped read-only journey (collection, dashboard, export, delete preview). Expect: identical results to the shipped build on the same data; no write or outbound call appears in logs. Proves: the extra permission alone changes nothing. Does not prove: anything about the feature.

**V-T3 (all variants) Uninstall.** Steps: uninstall; list storage and secrets. Expect: app storage and secrets removed by the platform. Proves: platform deletion for the variant (and, for `alerting-egress`, the webhook secret). Not proven by any local test.

**Variant-specific**

* `alerting-egress`: the adapter is wired by the overlay; set `ENTERPRISE_ALERT_EGRESS=ON` in staging only. A1: save a destination as an administrator; expect masked host only, the secret present, no URL in any log. A2: raise an alert; expect exactly one counts-and-ids message at the test webhook; no names, e-mail or issue text. A3: a non-administrator is refused. A4: point the destination at a refused host (an internal address); expect refusal and no request. A5: webhook returns 429 and 500; expect bounded retry then dead letter, and the pump status reports the failure. A6: remove the destination; expect secret, config, queue and dead letters gone. Does not prove: production permission approval, privacy review, DPA change (owner decisions in the alerting document).
* `write-restore-field` / `ops-journey` (wired by the overlay; the installation kill switch is OFF until an administrator switches it on, and `ENTERPRISE_WRITE_RESTORE_FIELD` or `ENTERPRISE_WRITE_TRASH_FIELD` must be `true`). W1: restore a field value on a synthetic field after the typed confirmation; expect one governed change record and the field changed. W2: replay the same request; expect no second write. W3: non-administrator refused before any write. W4 (`ops-journey` only): trash a synthetic field through the journey; expect the field in the trash and the record closed. W5: the licence lapses; expect new writes refused and the rollback still available. Does not prove: any customer-instance behaviour.
* `ops-restore` / `ops-access-removal` (wired; flags `ENTERPRISE_WRITE_CONFIG_RESTORE` and `ENTERPRISE_WRITE_ACCESS_REMOVAL` must be `true` and the kill switch ON): see the R, X scenarios in the harness (`tools/variants/acceptance/acceptance_lib.mjs`); each depends on the owner-supplied policies above.
* `write-create-task` (NOT wired: the adapter must first be wired by a reviewed overlay). C1: create one task from a remediation item; expect one issue with a link back. C2: duplicate request; expect no second issue. C3: refused for a non-administrator. Does not prove: workflow, field-configuration and permission variety on customer sites.

## 4a. Scripted acceptance harness (`tools/variants/acceptance/`)

```
node tools/variants/acceptance/run_acceptance.mjs --build <variant build output dir> --variant <name> --env <development|staging> --app-id ari:cloud:ecosystem::app/<uuid> \
     [--site https://<synthetic-test-site>.atlassian.net] [--evidence <file>] [--attest V-T1.consent=PASS,A1=PASS] [--execute --confirm-synthetic-site]
```

* DRY by default: without `--execute` nothing is run and the plan is written as `NOT_EXECUTED_DRY_RUN`.
* Refuses: production or unnamed environments, production env vars, every shipped / production app id, a build record that is not of the SAME variant, app id and environment (or not `nonProduction`, or recorded as deployed or signed), and, to execute, a missing `FORGE_API_TOKEN` / `FORGE_EMAIL` (read from the environment only, never as arguments), a site that is not an https `*.atlassian.net` host, or a missing `--confirm-synthetic-site`.
* Read-only only: CLI allow-list `forge lint`, `forge install list`, `forge variables list`, `forge logs`; HTTP is GET only. It never deploys, installs, uninstalls, sets variables or writes to Jira. Output is recorded as a sha256 and a length, never as text; the token is redacted and never recorded.
* Evidence classes: `HOSTED_INSTRUMENTED` (observations by instrumentation on one install) or `NOT_EXECUTED_DRY_RUN`. The harness has no code path that claims hosted proof, release approval or customer behaviour. Manual steps (consent screen, feature scenarios, uninstall) stay `MANUAL_PENDING`; an operator statement is recorded as `OPERATOR_ATTESTED` and is not proof.
* STATUS: unit-tested against fakes (`tests/release/hostedAcceptanceHarnessR77.test.ts`); NOT RUN against any hosted install; the exact `forge` CLI argument syntax is UNVERIFIED against the installed CLI version and must be confirmed by the owner before the first execute run.

## 5. What the tests prove locally

`tests/release/variantBuildR77.test.ts`: production and unsafe inputs refused; every registered manifest is additive to the shipped one; the build is deterministic and records digests; the approval file is an unsigned draft; the shipped manifest is byte-identical before and after; variants without an overlay are inert in the staged tree; for each wired variant every staged `src/` file is byte-identical to the checkout except the overlay targets (the shipped module is kept as `deps.base.ts`), the checkout's shell files and manifest are byte-identical after a build, the guard still refuses production, overlay target and anchor rules, and the bundler probe (0 bundle errors, 0 type errors, the shipped bundle contains none of the variant wiring while each variant bundle contains exactly its own adapter); `src/` never imports `variants/`; the tool contains no deploy, network or forge call; the acceptance harness refusals, dry default, allow-list and claim discipline against fakes (`hostedAcceptanceHarnessR77.test.ts`); the default-deny policies of `ops-restore` (`opsRestorePolicyR77.test.ts`). These are local tests; they prove no hosted behaviour.

## 6. Owner decisions

Whether to register the non-production app id(s) and provide a Forge token; who signs approval drafts; whether to add overlays for the four inert variants; and, per variant, the production permission decision recorded in its own design document.
