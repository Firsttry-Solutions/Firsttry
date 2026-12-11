# Non-production enterprise variants: scripted build and hosted staging acceptance runbook (R77)

Status: tooling and runbook only. Nothing here deploys, installs, signs or approves anything. No variant has been built into a hosted app, and no hosted behaviour of any variant is proven. `forge lint` and every `forge` command are run by the coordinator or the owner, never by this build.

## 1. What a variant is

A variant is the shipped app with ONE manifest change that the owner has not approved for production (new scopes, or an outbound-fetch declaration), staged as a SEPARATE non-production app identity. The registry is `tools/variants/variants.json`:

| Variant | Manifest change | Design document |
|---|---|---|
| `write-config-restore` | scopes for restoring a custom field (`write:field:jira` and reads) | `docs/enterprise/WRITE_CAPABILITY_RESTORE_FIELD_R77.md` |
| `write-trash-field` | adds `delete:field:jira` (rollback of a restored field) | `docs/enterprise/WRITE_CAPABILITY_RESTORE_FIELD_ROLLBACK_SCOPE_R77.md` |
| `write-create-task` | issue and comment write scopes | `docs/enterprise/WRITE_CAPABILITY_CREATE_TASK_R77.md` |
| `alerting-egress` | `permissions.external` (Slack and Teams incoming-webhook hosts) | `docs/enterprise/ALERTING_LMR03_R77.md` |

`ops-journey` is not defined: no such variant exists in the tree and none was invented.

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

* `app/`: the deployable tree (variant manifest with the new app id, `src/` without tests and gadget source, the built bundle, `package.json`, lockfile, `tsconfig.json`). The variant adapter source is copied to `app/src/variant-adapters/<variant>/` as an INERT file that nothing imports.
* `VARIANT_BUILD.json`: source SHA, shipped / variant / output manifest digests, the manifest lines the variant adds, the assets digest (release-guard method: sha256 over sorted `relpath\0sha256(file)\n`), the staged-files digest, build id, `deployed: false`, `signed: false`, `adaptersWired: false`.
* `approval.draft.UNSIGNED.json`: a DRAFT with `DRAFT_UNSIGNED: true`, `productionReleaseApproved: false` and `[FILL]` for approver and time. It is not an approval and creates no authority; the owner completes and signs it in the release-guard repository.

KNOWN GAP: `adaptersWired: false`. The adapters are not wired into the staged code, because wiring a write or egress adapter is a reviewed code change (the repository's read-only static guards forbid it in `src/`). A staged variant therefore exercises the manifest, scopes, consent and install path on staging; it does not yet perform the write or the delivery. Wiring is the first engineering step of each acceptance below (listed per variant) and needs its own tests.

## 3. Prerequisites the owner provides (not invented here)

A separate registered Forge app per variant (or one shared non-production app) with its own app id; a dedicated Jira Cloud test site holding synthetic data only; the staging environment; the release-guard approval record. For `alerting-egress`: a test Slack or Teams incoming webhook that the owner controls (never a customer's).

## 4. Hosted staging acceptance scenarios (all UNPROVEN until executed)

Every scenario: synthetic data only, staging only, record `VARIANT_BUILD.json` buildId and digests in the evidence, and stop on any production signal. "Proves" and "Does not prove" are stated so that no result is over-read.

**V-T1 (all variants) Identity and isolation.** Steps: `forge lint` the staged manifest with the variant app id (zero errors); deploy to staging by the owner through the release guard; install on the synthetic site. Expect: the app id is the variant id, the production app is untouched, the install consent screen lists exactly the added scopes or the external host. Proves: the variant manifest is accepted and consent shows the delta. Does not prove: behaviour.

**V-T2 (all variants) Baseline unchanged.** Steps: run the shipped read-only journey (collection, dashboard, export, delete preview). Expect: identical results to the shipped build on the same data; no write or outbound call appears in logs. Proves: the extra permission alone changes nothing. Does not prove: anything about the feature.

**V-T3 (all variants) Uninstall.** Steps: uninstall; list storage and secrets. Expect: app storage and secrets removed by the platform. Proves: platform deletion for the variant (and, for `alerting-egress`, the webhook secret). Not proven by any local test.

**Variant-specific**

* `alerting-egress`: wire the adapter (`alertDelivery`) and set `ENTERPRISE_ALERT_EGRESS=ON` in staging only. A1: save a destination as an administrator; expect masked host only, the secret present, no URL in any log. A2: raise an alert; expect exactly one counts-and-ids message at the test webhook; no names, e-mail or issue text. A3: a non-administrator is refused. A4: point the destination at a refused host (an internal address); expect refusal and no request. A5: webhook returns 429 and 500; expect bounded retry then dead letter, and the pump status reports the failure. A6: remove the destination; expect secret, config, queue and dead letters gone. Does not prove: production permission approval, privacy review, DPA change (owner decisions in the alerting document).
* `write-config-restore` / `write-trash-field`: wire the Jira port. W1: restore a field value on a synthetic field after the typed confirmation; expect one governed change record and the field changed. W2: replay the same request; expect no second write. W3: non-administrator refused before any write. W4 (`write-trash-field` only): roll back; expect the field removed and the record closed. W5: the licence lapses; expect new writes refused and the rollback still available. Does not prove: any customer-instance behaviour.
* `write-create-task`: wire the Jira port. C1: create one task from a remediation item; expect one issue with a link back. C2: duplicate request; expect no second issue. C3: refused for a non-administrator. Does not prove: workflow, field-configuration and permission variety on customer sites.

## 5. What the tests prove locally

`tests/release/variantBuildR77.test.ts`: production and unsafe inputs refused; every registered manifest is additive to the shipped one; the build is deterministic and records digests; the approval file is an unsigned draft; the shipped manifest is byte-identical before and after; the adapters are inert in the staged tree; `src/` never imports `variants/`; the tool contains no deploy, network or forge call. These are local tests; they prove no hosted behaviour.

## 6. Owner decisions

Whether to register the non-production app id(s); who signs approval drafts; whether to wire each adapter for staging acceptance; and, per variant, the production permission decision recorded in its own design document.
