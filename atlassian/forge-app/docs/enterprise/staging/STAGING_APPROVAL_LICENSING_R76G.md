# Staging approval package: LICENSING candidate at 6ec76d9e (R76G)

Status: PREPARATION ONLY, written 2026-12-09 by agent STAGING. Nothing executed: no deploy, no Forge CLI login, no install, no `forge lint`, no billing, no spend, no external communication. No approval exists. Product code and `manifest.yml` are unchanged by this package (documents under `docs/enterprise/staging/` only). Evidence labels: IMPLEMENTED / LOCALLY_REACHABLE / CI_PROVEN / HOSTED / PRODUCTION / CUSTOMER; for cost figures MODEL / MEASURED_LOCAL / UNKNOWN. Sources: FORGE_CONTRACT_R76, CANDIDATE_CONFIGURATIONS_R76, HOSTED_ACCEPTANCE_READINESS, HOSTED_ACCEPTANCE_APPROVAL_PACKAGE (R75 draft; superseded here for the guard and manifest flow), LICENCE_HOSTED_CONTRACT_R76, LICENCE_NONPROD_VALIDATION_PLAN, G20_DELEGATED_AUDITOR_ACCESS, DELEGATED_EXPORT_ACCEPTANCE, KEY_PUBLICATION_AND_PINNING_R76, AUDIT_RETENTION_ECONOMICS_R76, SCALE_RESULTS_R76, FREE_VS_PAID_VS_ENTERPRISE_BLOCKERS_R76, UPGRADE_COMPATIBILITY, WORKLOAD_MEASUREMENT_R76, the guard README at `f03306e4`, and the private files r76f_release_blockers_by_track.md, econ_model.md, premium_entitlement_mapping.md.

This is the LICENSING_ENABLED package, NON-PRODUCTION ONLY (the guard refuses `--manifest` for production). It is separate from, and not implied by, the FREE package `STAGING_APPROVAL_FREE_R76G.md`.

## 1. Candidate binding
| Field | Value |
|---|---|
| Candidate | LICENSING_ENABLED (`licensingEnabled` = true) |
| App SHA (frozen, origin/integration/r76g) | `6ec76d9ed40ba5dbf637d1166b660cdd140ca014` |
| Public app id | `21f0bae2-05f4-49ab-96a6-cc4f245bde86` (guard target `public`, marketplace key com.firsttry.audit-evidence-jira). The tracked manifest carries the private development id; the guard overlays the target id in its scratch workspace only |
| Environment | staging, environment id `b4f77793-245c-413b-805f-50a3576ecb79`. EXCLUDED: production `1cbac178-8cf3-49cc-aa81-74f7401b96c6`; development `82bbb669-8bf7-4677-980d-1097d82b6c4a` unused |
| Manifest | `manifest.nonprod-licence.yml`, sha256 `a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab` |
| Generated licence-config sha256 (`src/build/licenceBuild.gen.ts`, `MANIFEST_LICENSING_ENABLED=true`) | `1bb0788ac33d400f17a20e512326d00378333c512fdf79c718414ee8b34022f8` |
| Build digest (kind: source closure, NOT a compiled-bundle hash) | `6ebc0879ea9083409f011eb4569e7391c2dd775b72ab1e6ad6b99dd34df3cb2a` |
| Gadget UI assets digest (guard `--print-assets-digest` method; output of `npm run build:gadget` at the SHA, 5 files) | `a429d0d671bda99768c03e1fc5bfdf3f5d39e18f92bdac7e5abd74abd76c5dd9` |
| package-lock.json sha256 | `f84e36364bb0e77d758bfa5cdd9dfa1e40621e16ef19d7cbbd8d02d42291b707` |
| @forge/* versions (package-lock) | @forge/api 8.5.1, @forge/auth 1.0.0, @forge/bridge 7.4.0, @forge/egress 3.0.1, @forge/events 3.0.11, @forge/i18n 1.0.2, @forge/kvs 2.1.3, @forge/manifest 13.9.1, @forge/resolver 2.0.2, @forge/util 4.1.0 |
| Release guard (full SHA, branch release/forge-release-guard-r76) | `f03306e49873642e1b9f8beacea27863a455799f` |
| Vendor-controlled installation site | **NAME: <OWNER_TO_FILL>** (vendor-controlled Jira Cloud site, synthetic data only; the synthetic site is intentionally unnamed here) |
| Binding file | `docs/enterprise/staging/BINDING_LICENSING_R76G.json`; `bindingDigest` `678ef86f8c943784d4146713e155ff0cc9021648e2df62d4c8e651ac3d359ab9` |
| Binding check | `node tools/release/candidate_binding.mjs verify --binding docs/enterprise/staging/BINDING_LICENSING_R76G.json --manifest manifest.nonprod-licence.yml` printed BINDING_OK on 2026-12-09 (negative control: the other candidate's manifest gives BINDING_MISMATCH, exit 1) |

The binding file adds a `bindingExtension` object (staging environment id, assets digest, vendor site placeholder, CI placeholders). Those extra fields are NOT covered by `bindingDigest` (the tool digests only its own body) and `verify` ignores them; they are re-derived by hand at approval time.

## 1a. Re-bind note and build identity
Re-bound 2026-12-09 from 16dbbc77 to 6ec76d9ed40ba5dbf637d1166b660cdd140ca014 (one commit: build-time commit time is now normalised to canonical UTC Z form in tools/build_meta.mjs and gen_backend_build_identity.mjs; all digests above are recomputed at the new SHA). The build identity time is therefore normalised: values no longer vary between git versions (Z versus +00:00); do not compare identity bytes with builds from 16dbbc77 or earlier.

## 2. Scope and what is not included
**In scope (if the owner approves):** the licensing-enabled manifest (the free manifest plus exactly `licensing:\n    enabled: true`, tracked as `manifest.nonprod-licence.yml`, byte-identical to `candidate_binding.mjs gen-licensing` output, checked 2026-12-09), `MANIFEST_LICENSING_ENABLED=true`, deployed to the staging environment through the guard with `--manifest` and installed with the documented non-production `--license active|inactive|trial` modes on a vendor-controlled synthetic-data site; hosted acceptance of the governance workflows W1 to W9 under entitlement, licence-state handling in resolver, scheduled and consumer contexts, the License API fallback, the stale window, and the G20 delegated-auditor and delegated-export paths.
**Not included:** This package does NOT include, authorise or imply: production deployment of any SHA; production environment `1cbac178-8cf3-49cc-aa81-74f7401b96c6`; billing activation or any Marketplace listing, pricing, editions or payment change; any change to customer or external installations (the two external 2.2.0 sites, and any 3.0.0 installs, are never touched); any external customer communication; support or listing wording; spend beyond the bounded plan in section 8; new OAuth scopes (scopes stay read:jira-user, read:jira-work, storage:app); the `report:personal-data` scope (an owner decision, `PRIVACY_REPORTING_ENABLED=false`); the `jira:globalPage` auditor-page manifest candidate (branch feature/auditor-globalpage-r76g, not merged, `docs/enterprise/G20_GLOBALPAGE_CANDIDATE.md`); changing `manifest.yml`; any production manifest change adding `licensing` (the free manifest remains the only production manifest) and any merge or release; any LICENSE_OVERRIDE shim; production-proof gates that need secrets; any statement that a feature is HOSTED_PROVEN, PRODUCTION or CUSTOMER evidence before its row is filled from a real run.

## 3. Exact-SHA approval request (text for the owner)
The owner may give this text, verbatim or amended, as written authorisation. THIS DOCUMENT DOES NOT STATE THAT APPROVAL EXISTS and nothing here has been approved.

> I, <owner name>, authorise, at application SHA `6ec76d9ed40ba5dbf637d1166b660cdd140ca014` exactly (origin/integration/r76g), a guarded NON-PRODUCTION STAGING deployment of the LICENSING candidate described in `docs/enterprise/staging/STAGING_APPROVAL_LICENSING_R76G.md` to the Forge app `21f0bae2-05f4-49ab-96a6-cc4f245bde86`, staging environment `b4f77793-245c-413b-805f-50a3576ecb79`, using release guard `f03306e49873642e1b9f8beacea27863a455799f`, manifest `manifest.nonprod-licence.yml` (sha256 `a257aae96739b9d5515708ed9637f10bc729682a134a8adfd167827f879a73ab`), gadget assets digest `a429d0d671bda99768c03e1fc5bfdf3f5d39e18f92bdac7e5abd74abd76c5dd9`, and installation on the vendor-controlled synthetic-data site <SITE NAME>, for the hosted acceptance procedure and within the cost ceilings and termination conditions of that document, by operator <OPERATOR>, for at most 7 days from the first deployment. This authorisation is void if the application HEAD advances past this SHA, any digest differs, or I revoke it in writing. It does NOT authorise production deployment, billing activation, any change to external or customer installations, external communication, spend beyond the stated ceilings, new scopes, the report:personal-data scope, the jira:globalPage module, or any change to the production manifest. Flags I additionally authorise on staging: <list or none>.

## 4. Preconditions checklist
| # | Precondition | State |
|---|---|---|
| 1 | Frozen SHA `6ec76d9ed40ba5dbf637d1166b660cdd140ca014` unchanged on origin/integration/r76g; authorisation lapses if it advances | <CONFIRM at approval time> |
| 2 | Exact-SHA CI evidence table (section 5) filled and green | <FILL> |
| 3 | `forge lint` on `manifest.nonprod-licence.yml` with the PUBLIC app id `21f0bae2-05f4-49ab-96a6-cc4f245bde86`, coordinator-side, on a SCRATCH COPY (never in a builder sandbox; the CLI needs login and this agent did not log in): copy the app directory to a scratch path, replace the manifest app id with the public id in the copy only, and use the licensing manifest as `manifest.yml` in that copy; zero errors required; record the output. Known function-key limits: keys at most 23 characters; each custom-entity index declares exactly one range attribute. Known earlier result: 33 deprecated-storage warnings | **NOT RUN** (result UNKNOWN) |
| 4 | Binding verified: `node tools/release/candidate_binding.mjs verify --binding docs/enterprise/staging/BINDING_LICENSING_R76G.json --manifest manifest.nonprod-licence.yml` prints BINDING_OK on the checkout to be deployed | PASS 2026-12-09 in the staging worktree; repeat on the deploy checkout |
| 5 | Release guard `f03306e49873642e1b9f8beacea27863a455799f` pinned, clean, tests green (`node --test ft_release_guard.test.mjs`, 22/22 recorded at the guard commit) | <CONFIRM> |
| 6 | Guard verification dry run completes (`PLAN` and `workspace verified`) with the approval record present and the assets digest equal to `a429d0d671bda99768c03e1fc5bfdf3f5d39e18f92bdac7e5abd74abd76c5dd9` | <FILL> |
| 7 | Built assets contain the application SHA (the guard refuses otherwise); local check: `app.js` contains `6ec76d9ed40ba5dbf637d1166b660cdd140ca014` | PASS locally 2026-12-09 |
| 8 | Vendor-controlled installation site named by the owner, synthetic data only, Jira product; no customer site, no external installation | <OWNER_TO_FILL name> |
| 9 | Operator named and cost plan (section 8) accepted, Developer Console usage view reachable | <OWNER_TO_FILL> |
| 10 | Forge credentials (`FORGE_EMAIL`, `FORGE_API_TOKEN`) and CLI login held by the owner or coordinator only | <CONFIRM> |
| 11 | Flags the owner intends to set on staging listed by name in the approval (`ENTERPRISE_SIGNED_EXPORT`, `ENTERPRISE_AUDITOR_ACCESS`, `ENTERPRISE_IDENTITY_PERSISTENCE`), each separately approved; default all OFF | <OWNER_TO_FILL> |
| 12 | Scopes unchanged: read:jira-user, read:jira-work, storage:app; no egress block; no web trigger (diff against production 3.0.0 manifest shows only additive scheduledTrigger, consumer, two functions, entities ftjob and ftgov, plus the licensing block) | verified by test `manifest_upgrade.test.ts` LOCAL; hosted <FILL> |
| 13 | Owner knows the staging environment holds one deployment at a time: the FREE and LICENSING candidates are staged and removed sequentially, never concurrently | <CONFIRM> |
| 14 | No spend authorisation beyond the bounded plan; no approval is implied by this document | stated |

## 5. Exact-SHA CI evidence (placeholders, to be filled from the orchestrator's results)
| Check | Required evidence | Value (FILL from orchestrator; do not infer) |
|---|---|---|
| Exact-SHA CI run URL and conclusion at `6ec76d9ed40ba5dbf637d1166b660cdd140ca014` | build, lint, vitest full suite, trust-facts / egress tests | <FILL run URL> / <FILL conclusion> |
| Full-suite result (one integrated run) | pass / fail / skipped counts, expected-fail list unchanged | <FILL> |
| `npx tsc --noEmit` | recorded baseline of 74 errors in unshipped modules (Q02) must not grow | <FILL> |
| `npm run build:gadget` | exit 0 and ASSETS_SHA256 = `a429d0d671bda99768c03e1fc5bfdf3f5d39e18f92bdac7e5abd74abd76c5dd9` | MEASURED_LOCAL 2026-12-09 in the staging worktree: exit 0, no tracked changes after build; CI value <FILL> |
| `tests/release/candidateBindingR76f.test.ts` | green | <FILL> |
| Worktree identity | `git rev-parse HEAD` = `6ec76d9ed40ba5dbf637d1166b660cdd140ca014`, clean | <FILL at approval time> |

## 6. Deployment procedure via the release guard
Describe-only; nothing here has been run, and no Forge CLI login was used.
1. Pin: guard checkout at `f03306e49873642e1b9f8beacea27863a455799f` (`git -C <guard> rev-parse HEAD`), completely clean; candidate checkout at `6ec76d9ed40ba5dbf637d1166b660cdd140ca014`, `atlassian/forge-app` clean, with `src/gadget-ui/dist` built from that SHA (`npm ci`, `node tools/gen_build_artifacts.mjs`, `npm run build:gadget`).
2. Licence config: `node tools/gen_licence_build_config.mjs --manifest manifest.nonprod-licence.yml` so the gitignored `src/build/licenceBuild.gen.ts` carries `MANIFEST_LICENSING_ENABLED=true`. GAP: the guard copies `src/` as found and does NOT check that this generated file matches the selected manifest, and the file is gitignored so the clean-tree check cannot see it. Compensating control (operator, before `--execute`): `sha256sum src/build/licenceBuild.gen.ts` must equal the binding's `generatedLicenceConfigSha256`, and `candidate_binding.mjs verify` must print BINDING_OK.
3. Digest: `node <guard>/atlassian/forge-app/tools/release/ft_release_guard.mjs --target public --env staging --expect-sha 6ec76d9ed40ba5dbf637d1166b660cdd140ca014 --expect-guard-sha f03306e49873642e1b9f8beacea27863a455799f --repo <candidate> --approval <approval JSON> --manifest manifest.nonprod-licence.yml --print-assets-digest` prints `ASSETS_SHA256=`; it must equal the binding. (The approval file must already exist for the guard to reach this point; the digest does not need the approval to be signed.)
4. Approval record: a JSON file tracked (committed) in the GUARD repository, never in the application repository, created by the owner's act. Template (every value in angle brackets is for the owner; this document does not create it):
```json
{
  "applicationSha": "6ec76d9ed40ba5dbf637d1166b660cdd140ca014",
  "target": "public",
  "appId": "21f0bae2-05f4-49ab-96a6-cc4f245bde86",
  "environment": "staging",
  "environmentId": "b4f77793-245c-413b-805f-50a3576ecb79",
  "assetsSha256": "a429d0d671bda99768c03e1fc5bfdf3f5d39e18f92bdac7e5abd74abd76c5dd9",
  "manifestPath": "manifest.nonprod-licence.yml",
  "manifestSha256": "<64-hex = binding manifestSha256>",
  "approvedBy": "<owner>",
  "approvedAt": "<ISO-8601>"
}
```
   `--manifest` is accepted only for non-production, only for a tracked manifest*.yml file name with no path or symlink; the approval must carry `manifestPath` and `manifestSha256`; production refuses the flag and the fields. `productionReleaseApproved` must NOT appear. Optional `--require-signed-approval` demands a verified signature on the approval commit.
5. Dry run (default, deploys nothing): the guard prints `PLAN ...` and `workspace verified`, re-hashes the copied assets, and removes the workspace.
6. Remote identity: `--verify-remote` checks app id, developer space, Marketplace association and the staging environment UUID using `FORGE_EMAIL` / `FORGE_API_TOKEN` supplied by the owner (not held by this agent; their availability is UNKNOWN to this document).
7. Execution (owner or coordinator only, after written exact-SHA approval): the same command plus `--verify-remote --execute`. The guard runs `forge deploy --environment staging --non-interactive` inside the scratch workspace. `--approve-rule MAJOR_VERSION_RULE` is the only approve rule the guard accepts and is NOT pre-approved here; whether Forge classifies this deploy as major is UNKNOWN until the dry run on the platform.
8. Install / upgrade on the vendor site (separate CLI actions by the owner; each is an installation change on a vendor-controlled site, not a customer site): `forge install --non-interactive -e staging -s <SITE> -p Jira --license <active|inactive|trial>` or `forge install --upgrade`. The CLI has to be logged in as the owner or coordinator; this agent did not log in.

## 6a. Guard gap and compensating check
GAP: the release guard copies `src/` as found, including the gitignored `src/build/licenceBuild.gen.ts`, and does NOT verify it against `--manifest`; the clean-tree check cannot see an ignored file. Compensating control, operator, before `--execute`: `sha256sum src/build/licenceBuild.gen.ts` must equal the binding's `generatedLicenceConfigSha256` (1bb0788ac33d400f17a20e512326d00378333c512fdf79c718414ee8b34022f8), and `candidate_binding.mjs verify` must print BINDING_OK.

## 7. Hosted acceptance plan
### 7.1 Order and baseline
0. Pre-flight (read-only): site profile (F1), installed version, Developer Console view for usage (to take the T1 reference baseline), function logging on.
1. Install/upgrade sequence (section 7.2), then storage and scheduler checks, then workflows, privacy and deletion LAST (deletion ends the data; the export checks must precede it).
2. Expected results below are CODE EXPECTATIONS (LOCAL). Any deviation is recorded as a finding, never adjusted. A row with no run stays NOT_RUN.
Synthetic fixtures (vendor site only; every identifier created for the test; none is customer data; logged identifiers are pseudonyms or counts only):
- F1 site profile: record projects, users, custom fields, groups, schemes (so results compare with harness classes; small expected).
- F2 two synthetic administrators (A1, A2) and one non-administrator (U1); an auditor candidate (U2) where G20 is tested; a second synthetic site is NOT available (cross-installation checks use the guard's installation scoping plus two vendor sites only if the owner provides a second one: UNKNOWN).
- F3 permission-scheme finding set: at least 6 findings (one fixable by a scheme change) so campaign, decision, exception, remediation and verification flows have data.
- F4 campaign C1 (from a template), decisions D1-D3, approval AP1, exception X1 with expiry, remediation R1 linked to a finding and issue, verification V1 by A2.
- F5 erasure subject: U2 pseudonym, used to prove no resurrection.
- F6 audit-retention events: only those produced by F4; the optional trim proof is a separate line item.

### 7.2 Upgrade tests (existing 2.2.0 and 3.0.0 installs)
| ID | Test | Method | Expected (LOCAL) | Proves / does not prove |
|---|---|---|---|---|
| U1 | 3.0.0 baseline to candidate | Needs a separate guard approval to place production SHA `4628a279` on staging (an approval record for it exists in the guard repo; whether it is reusable is UNKNOWN). Seed 3.0.0 with one collection through its UI. Then deploy the candidate and `forge install --upgrade` if Forge asks. Record whether consent is requested | 3.0.0 snapshots, chain, index byte-identical; dashboard reads them; first enterprise collection is a new run; export of a 3.0.0 snapshot succeeds with completeness LEGACY_ASSERTED_NOT_VERIFIED; no scope change prompt | proves real Forge upgrade of real 3.0.0 data (HOSTED). Does not prove customer-site behaviour |
| U2 | 2.2.0 to candidate | The 2.2.0 source is NOT in the repository; the guard cannot deploy it from here. Only possible if the owner supplies the 2.2.0 artefact and approval. Default: PROXY test = fresh install of the candidate on an empty site | first start returns the designed first-run envelope; writes only the first-run marker; the major-upgrade consent step (2.2.0 lacked the three scopes) is NOT observable without a 2.2.0 install | PROXY only for stored-data shape (2.2.0 stored nothing). The consent and major-version flow stays UNVERIFIED-HOSTED |
| U3 | Delete-all after upgrade | After U1 | legacy `ft:snapshot:*` and `ft:chain:*` gone, only the deletion-token record remains | proves deletion of legacy keys (HOSTED) |
| U4 | FREE candidate to LICENSING candidate on an existing install | Only after the FREE package run; adding licensing is expected to be a MAJOR version | existing install considered unlicensed until subscribed (DOCUMENTED); free floor works; no stored record altered | proves the upgrade path of a licensing addition on staging. Does not prove Marketplace re-approval or customer upgrade |

### 7.3 Storage verification
Write only through real UI paths: collection run, published run, campaign and review item, decision, approval, exception, remediation link, export. Read back stored-evidence counters, PREVIEW counts and family ids and counts from function logs (no values). The enumeration method on a customer site is UNKNOWN (no key browser; a temporary diagnostic build is NOT allowed): the owner states which of PREVIEW output, function logs or `forge storage` tooling is available. Known expected defect to record, not hide: the `ft:gov:v1:rdl:` cell may survive delete-all unless fixed in this SHA (check TRACEABILITY / deletion docs at the SHA). Proves the shipped app persists those families hosted; nothing about unlisted families.

### 7.4 Scheduler and consumer verification
| ID | Check | Expected | Notes |
|---|---|---|---|
| S1 | Hourly pump runs only when opted in | NOT_OPTED_IN with zero writes before opt-in | log of `ft-collection-pump-fn` |
| S2 | Pump duration, reads, writes, dedupe of repetitive alerts | within 55 s (declared timeout), one SKIPPED_UNLICENSED ledger entry per day at most when unlicensed | feeds cost ceilings |
| S3 | Consumer (`ft-collect-consumer-fn`) resumes an interrupted collection | resumes or reaches a terminal state, no duplicate ledger entries; continuation bounded; cross-installation or replayed wake refused | queue behaviour under failure is UNKNOWN hosted; `@forge/events` 3.0.11 is present |
| S4 | Interrupt via kill switch and lease expiry (NOT uninstall) | clean stop, resume later without duplicates | W9 |
| S5 | Scheduled app-identity reads of schemes/roles | recorded as allowed or refused; shallow default expected | settles the app-identity question |
| S6 | Monitoring-health state exposes latest success, current state, blockage reason, next action | states distinguished as in W2 | proves visibility, not customer value |

### 7.5 Privacy, deletion, signed receipts, signed export, retention
| ID | Check | Expected | Does not prove |
|---|---|---|---|
| P1 | `ft_deleteSnapshots_v1`: negatives first (wrong typed confirmation, non-admin, data changed gives CONFIRMATION_STALE) then PREVIEW, typed `DELETE` CONFIRM, CONTINUE until done | refusals as stated; independent re-enumeration shows zero keys for every KEY_FAMILIES prefix, zero ftgov cells, zero ftjob entities | backups outside Forge storage; customer installs |
| P2 | Signed deletion receipt (receipt key store, Forge secret generations) | receipt verifies offline with the pinned fingerprint; revocation list file `receipt_key_revocations.json` is empty; a tampered receipt fails | key custody hosted behaviour beyond this site |
| P3 | Identity erasure (F5) and no resurrection (retries, queued events, reconciliation) | erased pseudonym never matches a grant, never satisfies independent review; history entries remain as history | free-text inside hashed records is NOT erased (documented RETENTION/NOT_ASSESSED limit); ACTOR_LINK v1 unbound |
| P4 | Identity persistence stays OFF unless the owner sets `ENTERPRISE_IDENTITY_PERSISTENCE=ON` for this test (separate pilot approval, not granted here) | with OFF: material actions needing durable identifiable attribution are refused with a reason | consent UX for real customers |
| P5 | Signed export: with `ENTERPRISE_SIGNED_EXPORT` exact value `ON` (owner action; flag unset means disclosed format 5) | format 6 pack with `coverage-manifest.json` + `coverage-signature.json`; verifier `--trusted-key-fingerprint <fp> --require-authentic` exits 0 only with pinned key; flag OFF gives format 5 and `--require-signed` exits 1; no key available gives explicit UNSIGNED format 6 | source completeness (never established by a signature); first-use trust; chain segment is declared ABSENT (CHAIN_SEGMENT_NOT_AVAILABLE) until a chain reader is wired |
| P6 | Audit retention `ft_auditRetention_v1`: GET, PREVIEW, SET | defaults 365 d / 5,000 events; computed value shown (364 d TTL-bound for small sites, never "365"); reduction allowed in every licence state; increase needs entitlement and cost acknowledgement; each SET writes AUDIT_RETENTION_CHANGED | hosted trim at the cap and TTL at 365 d (not testable in 7 days) |
| P7 | Pending audit never reported as success; legacy delete leaves a receipt not an audit event | as stated | |
Flags are Forge environment variables (exact value `ON`, anything else is OFF): setting one is a staging configuration change by the owner (`forge variables set -e staging ...`, not performed here) and must be named in the approval; production flags are out of scope.

### 7.6 Security tests
| ID | Test | Expected |
|---|---|---|
| X1 | Non-administrator (U1) calls every admin key | refused (NOT_ADMINISTRATOR) with a next step; nothing written |
| X2 | Client-supplied account, installation, scope or grant fields in payloads | ignored; identity only from verified server context |
| X3 | Cross-installation: installation id or token of another installation (needs a second site; otherwise LOCAL test evidence only) | refused; UNKNOWN hosted without a second site |
| X4 | Registry / manifest: only the declared function keys respond; no web trigger, no egress | confirmed against `forge lint` output and the deployed manifest |
| X5 | Replay / duplicate submission of mutations (campaign create, decision) | idempotent or refused, one audit entry |
| X6 | Delegated auditor (G20) and delegated export | with `ENTERPRISE_AUDITOR_ACCESS=ON` and identity persistence ON (separate pilot approval): grant requires expiry within 90 days, self-grant and non-admin grant refused, second live grant refused, scope reduction works in any licence state, widening refused, revoked or expired grant refused on the next call, auditor receives a SCOPED EXTRACT (never pack v5), signed with purpose scoped-extract-v1 where signing is on; revocation ends an in-progress export at the next page. Non-admin reachability is limited to the dashboard gadget (no globalPage) and is HOSTED UNVERIFIED |
| X7 | Export inclusion after licence lapse | free floor: existing evidence exportable in every licence state; export never starts new collection, analysis, campaign or remediation history |

### 7.7 Customer workflows W1 to W9
| W | Workflow (source: WORKLOAD_MEASUREMENT_R76.md) | Hosted procedure (synthetic data; screen-recorded or timed by the operator) | Pass criterion |
|---|---|---|---|
| W1 | Installation and initial authorised configuration | Fresh install; open admin page and gadget; complete first-run guide; set collection opt-in via `ft_setCollectionFlags_v1` | steps and time recorded; every denial shows reason and next step |
| W2 | Routine monitoring without login | Opt in; wait for two hourly pumps; read the monitoring-health state | pump logs show hourly invocation; state is one of: disabled, never opted in, unlicensed, licence unavailable, stale, overdue, partial, healthy; `LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT` stays visible until recovery; never "healthy" with an unresolved failure |
| W3 | Existing corrective-task discovery | Remediation discovery on a synthetic finding set | EXPECTED in ACTIVE/TRIAL: discovery runs; in INACTIVE: denied, stored items readable |
| W4 | Duplicate-work prevention | Create the same remediation twice | EXPECTED in ACTIVE/TRIAL: second create refused or de-duplicated with a visible outcome |
| W5 | Automatic verification | Verified item, change the synthetic scheme, collect, wait for a pump | EXPECTED in ACTIVE/TRIAL: REGRESSED within one pump after a later committed collection shows the finding again (VERIFICATION_REGRESSED_SYSTEM audit entry once per run and item) |
| W6 | Necessary human decisions | Campaign, decision, approval, exception, independent verification by a second synthetic identity | EXPECTED in ACTIVE/TRIAL: every step completes through the gadget with templates, scope selection, actor assignment, reviewer selection, confirmation and visible outcome; second identity completes independent verification; the first identity cannot verify own work |
| W7 | Management reporting | Briefing / review report download | EXPECTED in ACTIVE/TRIAL: paid pump step B generates briefing; stored briefing stays readable after INACTIVE |
| W8 | Evidence-pack preparation | Export pack, verify offline with `tools/verify_evidence_pack.mjs` (and `--require-signed` if the flag is on), flip one byte | verifies; one-byte tamper fails (free floor, every state) |
| W9 | Troubleshooting and recovery | Support-details download, interrupt a collection (kill switch + lease expiry), resume | no duplicate ledger entries; terminal or resumed state; no personal data in support details |
Delegated export, campaign, decision, exception, remediation, verification, erasure, signed export and retention in the fixtures above are exercised through W3 to W8 and P1 to P6; a row passes only with the real response recorded.

### 7.8 Licence tests
Install-time modes (staging only; SIMULATED, not Marketplace billing): `forge install --non-interactive -e staging -s <SITE> -p Jira --license active|inactive|trial`, plus a baseline with no `--license`. `standard`/`advanced` and `editionsEnabled` are outside this approval unless the owner adds them (UNVERIFIED whether they need `editionsEnabled`). One install per vendor site per mode: each mode is uninstall then reinstall (data from the previous mode is lost, so run data-dependent tests inside each mode window and respect the 7-day cap across ALL modes; plan: baseline 1 day, active 3 days, trial 1 day, inactive 1 day, reactivation 1 day).
| ID | Mode | Context | Check | Expected (code) | Proves | Does not prove |
|---|---|---|---|---|---|---|
| LA | none | all | `context.license` presence; License API self-query result | record: undefined expected (docs); License API answer UNKNOWN | what staging gives with licensing declared and no licence | paid behaviour |
| LB | active | resolver | presence, key names, `capabilitySet` string and casing, date formats; entitlement state | LICENSED, paid allowed (W3 to W7 work), OR licence absent in context and the fallback adapter decides from the License API | whether simulated active reaches the app and via which route | production `context.license` |
| LC | active | scheduled | presence in the pump; License API fallback attached (`scheduled.ts` with `LICENCE_FALLBACK_BUILD.enabled`) | pump admits NEW collection only when entitled and FRESH; absent value disclosed as LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT | scheduled-context facts (settles FORGE_CONTRACT unknown 1) | |
| LD | active | consumer | presence; continuation of an authorised queued collection | AUTHORISED_CONTINUATION continues when stale or when the context carries no value; stops on an explicit lapse (LICENCE_NOT_ACTIVE_WAKE_DROPPED); new premium work never from absent context | consumer-context facts | |
| LE | trial | resolver, scheduled, consumer | TRIAL treated as paid; isEvaluation, trialEndDate formats (documented examples print placeholder strings: classify strictly) | TRIAL, paid allowed | trial state machine on staging | trial expiry latency, billing |
| LF | inactive | resolver, scheduled, consumer | paid keys denied LICENSE_REQUIRED (licenceCode LICENCE_INACTIVE or LICENCE_EXPIRED, recoveryCode CHECK_SUBSCRIPTION); pump skips paid steps (one SKIPPED_UNLICENSED ledger entry per day); free floor and export of existing evidence work; monitoring-optional reductions allowed | the lapse policy hosted | genuine lapse timing |
| LG | inactive then active | all | reinstall or upgrade path; recovery without data loss | record which of reinstall / `--upgrade` works; UNVERIFIED | reactivation mechanics on staging | |
| LH | stale window | resolver, scheduled | License API fallback older than TTL 1 h but under +30 min: LICENCE_STALE (UNKNOWN, never ACTIVE); older than 1.5 h: UNKNOWN anomaly | stale never authorises new premium work; may continue authorised work and evidence export per policy (known mismatch M1 in premium_entitlement_mapping.md: `licenceWorkDecision` has no resolver caller; record the result) | stale handling hosted (needs a real hour-long wait) | |
| LI | License API | scheduled and resolver via adapter | HTTP status, results/data shape, `{}` or per-app `error` inside a 200, 403, 429 + Retry-After; the 1 request per 5 minutes per installation limit; at most hourly in normal operation, never per resolver call | adapter honours cache, lease and back-off | rate-limit behaviour from scheduled/consumer (UNKNOWN) | |
| LJ | `appIsLicensed` filter | scheduled | the manifest deliberately omits `filter.appIsLicensed`; the platform-skip variant is NOT tested here (needs a manifest change) | document as NOT_TESTED | | |
| LK | Override absence | all | no environment variable, flag or payload can switch the adapter or fake a licence (`LICENCE_FALLBACK_BUILD.enabled` equals the manifest value) | refused | production-safe activation property | |
Reading rule: a simulated licence is SIMULATED evidence; if `context.license` is absent everywhere on staging and the License API is silent, conclude that staging cannot prove paid-state behaviour and escalate to the owner (a separately approved Marketplace-listed test would be needed). Never added: a LICENSE_OVERRIDE shim.

## 8. Bounded cost plan and automatic termination
Purpose: make the hosted run provably small, and stop it without discretion when it is not. All figures are labelled MODEL (derived from `econ_model.md`, `SCALE_RESULTS_R76.md`, `AUDIT_RETENTION_ECONOMICS_R76.md`), MEASURED_LOCAL (harness, not Forge) or UNKNOWN. No hosted measurement exists. Prices: Forge price page "last updated Nov 17, 2026" as recorded in `econ_model.md` (DOCUMENTED, to be re-checked in a browser before external use).

### Inputs
| Input | Value | Label |
|---|---|---|
| Free allowance per app per month | functions 200,000 GB-s; KVS reads 0.1 GB; KVS writes 0.1 GB; logs 1 GB | DOCUMENTED (pricing page via econ_model); pooling across all installs and environments of the app is the plain reading, not stated verbatim, so allowance already consumed by production 3.0.0 and the 2 external installs is UNKNOWN |
| Overage prices | 0.000025 per GB-s; reads 0.055 per GB; writes 1.090 per GB; logs 1.005 per GB (USD) | DOCUMENTED |
| Staging counts toward usage | "all environments"; exemption only for the first five sandboxes of a production site; whether this vendor test site qualifies | DOCUMENTED / UNKNOWN |
| Idle pump (hourly, 24 per day) | 28 reads, 18.3 KB read, 2 writes, 139 B written per pump; 2 s at 0.5 GB per pump (duration) | MEASURED_LOCAL bytes; duration MODEL (UNKNOWN: 0.5 to 10 s) |
| Pump upper case | 10 s, retry x1.25: 150 GB-s per day | MODEL |
| Full admin UI call | up to 16.4 s (xl local), asserted below 26 s; at 0.5 GB about 8 GB-s per call | MEASURED_LOCAL (virtual time) |
| Audit event | 588 B stored; 2 reads and 3 writes per append | MEASURED_LOCAL |
| Logs | 500 B per invocation | MODEL (ASSUMPTION) |
| Entity-store price, write-index amplification, retries, storage at rest, log metadata | not priced or not stated | UNKNOWN |
| Hosted run window | 7 calendar days maximum per candidate (time-box) | policy choice, owner may shorten |

### Daily ceilings (any breach triggers the stop rule below)
| Resource per UTC day (whole app, staging) | Expected idle | Ceiling | Ceiling as share of monthly free allowance over a 7-day window | Label |
|---|---|---|---|---|
| Function invocations, all modules | about 24 pump + test-driven resolver calls | 1,500 | n/a (no documented invocation quota in the sources read) | MODEL-derived policy |
| Scheduled-trigger (pump) invocations | 24 | 30 | n/a | MODEL (hourly trigger, documented interval) |
| Queue-consumer invocations | 0 unless a collection is queued | 200 | n/a | MODEL-derived policy |
| Function compute | 24 to 150 GB-s | 1,000 GB-s | 3.5 percent | MODEL |
| KVS reads | about 0.44 MB (18.3 KB x 24) | 2 MB | 14 percent of 0.1 GB | MEASURED_LOCAL x MODEL |
| KVS writes | about 3.3 KB (139 B x 24) | 1 MB | 7 percent of 0.1 GB | MEASURED_LOCAL x MODEL |
| Logs | about 12 KB (500 B x 24) | 10 MB | 7 percent of 1 GB | MODEL |
| Error or retry-loop log lines | 0 | 100 | n/a | policy |
| App storage on the site at any time | far below | 25 MB (the audit maximum of 20,000 events is about 12 MB) | n/a (no price documented) | MEASURED_LOCAL; price UNKNOWN |

Worst-case spend if every unit up to the 7-day ceilings were billable (no allowance left): functions 7,000 GB-s x 0.000025 = USD 0.175; reads 14 MB x 0.055/GB = USD 0.0008; writes 7 MB x 1.090/GB = USD 0.0076; logs 70 MB x 1.005/GB = USD 0.0704; total about USD 0.26 (MODEL, decimal GB, prices as above, excludes entity-store, storage-at-rest and staging-counting UNKNOWNs). Billing is monthly in arrears, so the figure is only visible after the fact; the daily console check is the control.

### AUTOMATIC TERMINATION CONDITIONS (no discretion; the operator executes, not decides)
Operator: the owner, or one operator named by the owner in the approval (<OWNER_TO_FILL: operator>). This agent and the orchestrator do not run the hosted test, do not hold the Forge login and do not decide to continue past a stop.
| # | Condition | Required action | Deadline |
|---|---|---|---|
| T1 | Any daily ceiling above is reached (read from the Developer Console usage and invocation views) | Stop testing; set collection opt-in OFF (`ft_setCollectionFlags_v1` kill switch) and uninstall the app from the vendor site (`forge uninstall -e staging -s <SITE> -p Jira`) | same UTC day |
| T2 | Pump invocations exceed 30 in a UTC day, or the trigger fires at an interval other than hourly | Uninstall (a kill-switch flag does not stop the platform from invoking the pump; only uninstall removes the trigger) | immediately |
| T3 | Usage data cannot be read (console unavailable or lagging) for 48 hours | Treat as ceiling breached: uninstall | at 48 h |
| T4 | Day 7 of the window, whatever the progress | Uninstall; incomplete rows stay NOT_RUN | day 7 |
| T5 | More than 100 error or retry log lines in a day, or a 429 storm lasting over 1 hour | Kill switch, then uninstall | within 2 h |
| T6 | Any sign of customer data, a non-synthetic account, or an unexpected install on another site | Uninstall at once; report to the owner | immediately |
| T7 | Any resolver, scheduled or consumer call that returns a result outside the expected-results tables below in a way that indicates a fail-open (a paid action allowed without entitlement, a cross-installation read, export of another installation) | Stop; preserve logs; do not retry; report as a material security finding | immediately |
| T8 | Owner revokes approval or the candidate SHA advances beyond `6ec76d9ed40ba5dbf637d1166b660cdd140ca014` | Stop and uninstall | immediately |
Daily check (operator, once per UTC day, recorded in the evidence log): invocations per module, GB-s, KVS read and write volume, log volume, stored size. The first two days check twice (start and end of day).
No app-side automatic expiry or spend cap is implemented, and no Forge-side hard spend cap is documented in the sources read (UNKNOWN); termination therefore rests on the operator actions above. A pre-agreed calendar reminder on days 1 to 7 is an owner convenience, not something this package creates.
Optional bounded extras (each needs its own owner line item, not part of the default approval): the retention trim proof (about 1,050 synthetic audit events at the minimum cap of 1,000: about 3,150 writes, 2,100 reads and 0.6 MB stored, MODEL from the per-event measurement) and any collection larger than the vendor site's synthetic size. No xl or large-site scale run is proposed: SCALE_RESULTS_R76 is LOCAL_HARNESS only and states the xl FULL collection ends PARTIAL locally and the admin view of a 20,000-entry ledger returns RESPONSE_TOO_LARGE.

## 9. Rollback plan
1. Stop: apply T1 to T8 as applicable (kill switch, uninstall of the vendor-site install; `forge uninstall` removes the app's storage with the install, UNVERIFIED hosted).
2. Redeploy the previously approved staging SHA through the same guard with its own approval record (a new approval; none exists for this purpose). The previous staging deployment may be the FREE candidate of this release (its own package) or an older SHA: UNKNOWN until the free run is done.
3. The licensing block is the only manifest difference; remove it by redeploying a free manifest (default `manifest.yml`) through the guard without `--manifest`. Forge major-version semantics for removing licensing, and what happens to an existing install, are UNKNOWN.
4. Confirm the application repository is unchanged: `git diff origin/integration/r76g -- atlassian/forge-app/manifest.yml` is empty; the production environment was never touched; `git -C <guard> status` clean.
5. Delete scratch copies of manifests and any exported synthetic evidence packs and extracts held outside the vendor site.
6. Record the rollback in the evidence log with timestamps.

## 10. Evidence to collect
- CLI transcripts with timestamps, the SHA and the binding file reference for every step; guard `PLAN` and `workspace verified` lines; Forge deploy and install output.
- Sanitised structured function logs per context (resolver, scheduled, consumer): presence of `context.license` and key names only, entitlement state, reasons, anomalies; no identifiers, no values.
- Daily usage record (invocations, GB-s, KVS reads and writes, logs, stored size) against the ceilings, with the T-condition check outcome.
- Each acceptance row: result PASS / FAIL / NOT_RUN, the real response (redacted), timing. `node tools/hosted_acceptance.mjs template > evidence.json` and `verify evidence.json` for the 17 readiness areas (no network; refuses secret-looking values or e-mail addresses, exit 3).
- Offline verifier output for every exported pack, scoped extract and deletion receipt; one-byte tamper result; pinned fingerprint record.
- Screenshots of resolver responses and gadget states for W1 to W9; stopwatch times.
- Findings list (every deviation from expectation, with severity) and the decision on each UNVERIFIED item named in the package.
- Final cost statement against the ceilings, and the uninstall confirmation.
Rows become HOSTED_PROVEN only when filled from a real run at this exact SHA and recorded in the evidence ledger.

## 11. Residual hosted unknowns
1. Whether a staging deploy of this candidate is classified by Forge as a minor or major version, and what consent step it requires (docs read 2026-12-08; UNVERIFIED hosted).
2. Real pump, collection and consumer durations, billed GB-s and KVS bytes; entity-store pricing; index amplification; storage-at-rest billing; whether staging usage is billed for this site (all UNKNOWN; replaced only by this run).
3. Whether `api.asApp` may read permission schemes and project roles in a scheduled run (the shallow default assumes refused).
4. KVS and entity eventual-consistency and throttling behaviour under the guard's compare-and-set patterns; Forge secret storage under concurrent exports.
5. Audit trail platform-TTL behaviour at 364 and 365 days and trim behaviour at the cap are not provable in a 7-day window.
6. The 2.2.0 source artefact is not in the repository: a true 2.2.0 to candidate upgrade cannot be reproduced by the guard from this repo (see section 7.2).
7. Hosted behaviour of the gadget for non-administrators on dashboards, and issue-level security for delegated reads (G20, delegated-export criteria 9 to 13 open).
8. Genuine commercial licence evidence does not exist and is not obtainable on staging.
9. Customer-visible workload benefit (W1 to W9) is a synthetic model; a vendor-site run gives HOSTED at best, never CUSTOMER or savings evidence.
10. Everything in `FORGE_CONTRACT_R76.md` section 7: `context.license` in scheduled and consumer invocations; whether `forge install --license` populates `context.license` or only the License API; License API answers for dev/staging, trial, inactive and free apps and the 403 shape; reachability and rate limit of the License API from scheduled and consumer contexts; whether an `appIsLicensed` skip is observable; `forge lint` result for the licensing manifest.
11. Marketplace re-approval of a major version with licensing (10 to 15 business days is an ESTIMATE, L11) and Atlassian's written answer on free to paid on the same listing (request SUBMITTED by the owner 2026-12-08, response pending, ticket id unknown) are outside staging and block any paid release regardless of this run.

## 12. Explicit exclusions (repeated)
This package does NOT include, authorise or imply: production deployment of any SHA; production environment `1cbac178-8cf3-49cc-aa81-74f7401b96c6`; billing activation or any Marketplace listing, pricing, editions or payment change; any change to customer or external installations (the two external 2.2.0 sites, and any 3.0.0 installs, are never touched); any external customer communication; support or listing wording; spend beyond the bounded plan in section 8; new OAuth scopes (scopes stay read:jira-user, read:jira-work, storage:app); the `report:personal-data` scope (an owner decision, `PRIVACY_REPORTING_ENABLED=false`); the `jira:globalPage` auditor-page manifest candidate (branch feature/auditor-globalpage-r76g, not merged, `docs/enterprise/G20_GLOBALPAGE_CANDIDATE.md`); changing `manifest.yml`; any production manifest change adding `licensing` (the free manifest remains the only production manifest) and any merge or release; any LICENSE_OVERRIDE shim; production-proof gates that need secrets; any statement that a feature is HOSTED_PROVEN, PRODUCTION or CUSTOMER evidence before its row is filled from a real run.
