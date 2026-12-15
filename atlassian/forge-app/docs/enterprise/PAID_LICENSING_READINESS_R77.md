# Paid-licensing readiness (R77, internal engineering)

Audience: engineering and release owners. Internal. This page states what the repository proves about the existing licensing and entitlement code on the SIMULATED platform, what only the owner can run in a non-production Forge environment, and which gaps remain. It carries no price, no customer-facing statement and no promise of a paid release.

Authority and limits (owner decision D14): paid-licensing implementation, entitlement validation, cost modelling and transition preparation continue. Activating paid mode in production needs a separate owner approval. Production `manifest.yml` stays FREE (no `app.licensing` block, three scopes, no egress). The licensed variant `manifest.nonprod-licence.yml` (package B) is non-production only. Nothing in this change adds a scope, raises the allowlist ceiling, adds a waiver or adds a second entitlement engine.

## 1. Evidence classes used in this page

| Class | Meaning | What it does NOT show |
|---|---|---|
| LOCAL_PROVEN | A deterministic test passes on the simulated platform (harness world: FakeJira, FakeKvs, the real resolver registry and central authorisation, real handlers). Re-runnable with `npx vitest run <file>`. | Anything about hosted Forge: whether `context.license` exists outside production, its date formats and `capabilitySet` casing are UNVERIFIED. |
| CI_PROVEN | The exact commit passed the Core workflow. | Hosted behaviour. Not claimed for this change until the pushed head has a Core result. |
| HOSTED_UNVERIFIED | A behaviour that only a deployed Forge environment can show. Listed in `LICENCE_CONTRACT.md`. | - |
| BLOCKED_ON_OWNER | A step that needs the owner (Forge CLI login, a named environment, a test site, or an approval). No agent runs it. | - |
| KNOWN_GAP | A defect or missing control found by this work and not fixed here, with the reason. | - |
| NOT_DONE | Not attempted. | - |

## 2. Inventory of the existing coverage (31 licence and entitlement test files) and what was missing

The 31 files (`git ls-files tests | grep -iE 'licen|entitle'`) already cover: the entitlement mapper including capabilitySet and `isActive` (`licenceR72`), freshness and the work-class policy table (`licenceFreshnessR76`), the License API fallback adapter (`licenceFallbackR75`, `29_licence_fallback_wiring_r76`), the evidence-state by resolver-key matrix with stubbed handlers (`hardenR76g/licenceMatrixR76g`), reads after a lapse (`licenceReadsAfterLapseR76f`), the lapse surfaces and queue (`licenceLapse*R76d`, `licenceQueueR76f`), the single-model checks (`entitlement_*_l16/r77`), the generated decision table, the free configuration (`35_licence_free_config_r76f`), and the unlicensed auditor. Separate suites cover the 3.0.0 store (`tests/upgrade/v300_*`), the legacy-storage migration (`tests/migration/existing_data_compat.test.ts`), the manifest fingerprint and the 3.0.0 manifest diff.

Not covered before this change, and added:

| Readiness requirement | Previously | Added |
|---|---|---|
| Only a boolean `active: true` is paid, with hostile shapes (string, number, null, prototype key, isActive-only, edition-only) and an independent oracle | spread over `licenceR72` without a negative control against a table that grants everywhere | `paidLicensingReadinessR77` section A (23 rows plus controls) |
| Trial, lapse, resubscribe at an injected clock | unit cases, no walk | section A time sequence |
| Every gated key refused with a bounded typed reason and ZERO storage writes, with REAL handlers | matrix used stubbed handlers; typed codes pinned for a few keys | section B (7 states x every NEW_PAID_WORK and CONTINUE_AUTHORISED_WORK key, store byte-compare, positive controls for active and trial) |
| Totality: refused for the licence if and only if the lapse class says so, for every registered key, in every lapsed state, including in-handler refusals | handler-level refusals not checked | section C (found a defect, section 4) |
| Licensed, lapsed, never-licensed, resubscribed over real collected evidence: reads equal, verifiable export byte-identical, free-floor collection still commits, nothing removed | lapse reads checked for success, not for equality; export not compared across states | section D |
| Manifest A versus B differ only by the licensing flag on the recorded fingerprint shape | text-line diff in `licenceFallbackR75` | section E (whole-document equality with the flag removed, recorded fingerprint reused, negative control) |
| FREE 3.0.x data meets the licensed variant (build switch ON), the four existing installs, no licence object and no cache | free build only (`v300_enterprise_paths`); adapter on an empty store only | `licensedVariantTransitionR77` (never subscribed, five License API first-contact outcomes, subscribe, lapse, rollback to the FREE build, legacy gadget path independent of the licence) |
| Unknown schema version, partial legacy data, downgrade refusal | read-back compatibility only | `schemaNegativeControlsR77` (five record families, ten version values, single-field removal, tamper and truncation, and a newer-version record in a real stored position) |
| First-run path for a NEVER-LICENSED installation with licensing disabled, and no commercial wording on it | `13_first_run` uses an ACTIVE licence, `39` a lapsed one | `onboardingLicensingDisabledR77` |

## 3. What is LOCAL_PROVEN, by objective

| # | Objective | Result | Where |
|---|---|---|---|
| 1 | Fail-closed mapping: only `active: true` is paid; malformed, missing flag, string or numeric `active`, unrecognised capabilitySet, invalid date, non-object: never paid | LOCAL_PROVEN | `tests/licensing/paidLicensingReadinessR77.test.ts` A |
| 2 | Trial, lapse and stale window | Trial and lapse walk: LOCAL_PROVEN here. Stale window (TTL 1 h plus 30 min): LOCAL_PROVEN by `licenceFreshnessR76`, `hardenR76g`, `29_licence_fallback_wiring_r76` (not repeated) | A; existing |
| 3 | FREE floor retained after a lapse: reads of stored evidence answer the same, the verifiable export is byte-identical (SHA-256 of the pack equal for active, expired, inactive, malformed and never licensed), a new collection still commits, deletion is never refused for the licence | LOCAL_PROVEN | D, C |
| 4 | Every gated write refused with a typed licence reason (`LICENSE_REQUIRED` plus one of eight bounded `licenceCode` values, recovery `RETRY` or `CHECK_SUBSCRIPTION`), no write | LOCAL_PROVEN for 7 non-entitled states on all gated keys | B, C |
| 5 | The four existing installs behave as unlicensed: floor only, paid refused `LICENSE_REQUIRED/LICENSE_REQUIRED`, no admission of work, 3.0.0 records unchanged, no data loss at the transition | LOCAL_PROVEN | `tests/upgrade/licensedVariantTransitionR77.test.ts` |
| 6 | Manifest A versus B differ only by `app.licensing.enabled: true`; B adds no scope or egress | LOCAL_PROVEN | section E; `licenceFallbackR75`; `manifest_fingerprint` (unchanged) |
| 7 | Upgrade rehearsal FREE 3.0.x data to the licensed variant, subscribe, lapse, roll back to the FREE build: the licence cache left by the licensed variant cannot grant anything to the FREE build; the only licence record is the three engine fields | LOCAL_PROVEN | transition test |
| 8 | Migration negative controls: unknown schema version, partial legacy data, downgrade refusal (a record stamped by a newer bundle is refused with a bounded envelope and left byte-identical) | LOCAL_PROVEN | `tests/migration/schemaNegativeControlsR77.test.ts` |
| 9 | Onboarding with licensing disabled: install, preflight, collect, review, export for a never-licensed installation; the licence check never blocks; no price, purchase or upgrade wording on the first-run surfaces | LOCAL_PROVEN | `tests/licensing/onboardingLicensingDisabledR77.test.ts` |

None of this is HOSTED evidence. A simulated licence is not a customer payment and not Marketplace evidence.

## 4. Defects and observations found

Fix branch `dev/r77-licensing-fixes` (cut from `dev/r77-licensing-migration`). Every fix below is LOCAL_PROVEN on the simulated platform with negative controls; none is hosted evidence. Nothing here activates paid mode, adds a scope or changes `manifest.yml`.

| Id | Finding | Status |
|---|---|---|
| R77-L1 | `ft_getSharingInventory_v1` refused with an untyped `LICENSE_REQUIRED` (no `licenceCode`, customer text or recovery). | FIXED earlier, and superseded by the R77-L2 fix: the refusal is now made by the CENTRAL decision and is typed like every other gated key. |
| R77-L2 | The generated lapse table classed `ft_getSharingInventory_v1` as EVIDENCE_ACCESS while its handler gated it as NEW_PAID_WORK. | FIXED. Decision from what the key does: it reads filters and dashboards LIVE from Jira (there is no stored version), so it is fresh collection, not access to stored evidence: lapse class NEW_PAID_WORK, registry class ADMIN_LICENSED, capability VIEW_CAMPAIGNS (PAID). The in-handler second gate is removed (one decision, not two); the stored counterpart `ft_getReviewReport_v1` stays FREE_FLOOR and still answers in every licence state. The generated pins (`ENTITLEMENT_DECISION_TABLE_R77.md`, `RESOLVER_CALLER_RECONCILIATION_R76.md`) were regenerated by their own generators, not edited by hand. The totality test (section C) no longer carries an exemption list. Side effect, stated: a non-administrator now gets debug code `ROLE_NOT_ASSIGNED` instead of `NOT_ADMINISTRATOR` for this key, like every other licensed-class key (still a refusal, no licence read). Tests: `tests/licensing/licensingFixesR77.test.ts` (L2). |
| R77-L3 | An increase through `ft_evidenceRetention_v1` or `ft_auditRetention_v1` refused without a bounded `licenceCode`. | FIXED. The registry now hands the handler the bounded reason code of the same assessment (`call.authz.licenceCode`, set only when not entitled) and `licenceRefusalFields` (in `licenceLapsePolicy.ts`, the one customer-text table) adds `licenceCode`, `reason`, `nextStep` and `recoveryCode` to the existing refusal. The `code` (`INCREASE_NEEDS_ENTITLEMENT`) and `status` are unchanged. An unknown or hostile code falls back to `LICENSE_REQUIRED`, never echoed. Reductions stay allowed in every state and carry no licence fields. Tests: L3 block, 6 states x 2 keys plus positive controls. |
| R77-L4 | A flags record stamped with a newer schema version answered the generic "Service temporarily unavailable" for status, preflight and the first-run guide. | FIXED for the unknown-schema-version case. `ft_getCollectionStatus_v1` (and so preflight, guide and support details, which call it) and `ft_setCollectionFlags_v1` answer `STORED_SCHEMA_INCOMPATIBLE`: `retryable: false`, a reason that says the settings were written by a newer version and that retrying will not help, and recovery guidance (an administrator updates the app; do not delete data). The record is left byte-identical. Recognition lives in one place (`isStoredSchemaIncompatible` in `jobEntityStore.ts`). A damaged record (missing field, wrong type) keeps the generic envelope on purpose (the "update the app" advice would be wrong for it): that case is a remaining wording gap, see N2. Tests: `tests/migration/schemaNegativeControlsR77.test.ts` section 3 (typed) with the damaged-record control. |
| R77-L5 | The preflight LICENCE row talked about paid features on the FREE configuration. | FIXED. `buildPreflight` takes `licensingEnabled` (injected through the existing resolver deps, `deps.licensingEnabled`, set by `deps.ts` from the manifest-derived build switch; no new file reads the switch, and never a request value). Off or absent: a neutral READY row "No licence is needed" with no next step and no mention of paid features, subscriptions or upgrades. On (licensed variant): the original licence wording is kept. Tests: L5 block (domain, handler, every lapsed state, support text) and `licensingFixesLicensedVariantR77.test.ts` (build switch ON keeps the wording). |
| R77-L6 | `tools/release/prefreeze_check.mjs` c5 read the shared symlinks `/tmp/ft_marketplace_trustfacts_latest` and `/tmp/ft_marketplace_pack_latest`, and a fixed `/tmp/ft_prefreeze_site` output; concurrent sessions repointed them and failed c5 spuriously. | FIXED without weakening the check. Every temporary path now lives in one per-run directory (`mkdtemp`, or `FT_PREFREEZE_RUN_DIR`); the two pack scripts honour `FT_TRUSTFACTS_LATEST` and `FT_PACK_LATEST` (default unchanged, so CI and the e2e script behave as before) and prefreeze sets them per run. The same nine steps run over the same inputs and the verdict must still be PASS; `--only c5` regenerates the facts it needs instead of reading another session's. The one remaining shared input is the realworld gate prerequisite `/tmp/ft_realworld_latest` of `verify_privacy_security_pack.sh` (an input produced elsewhere, not an output of this run). Tests: `tests/release/prefreezeCheckR77.test.ts` (per-run isolation, a functional symlink test, a negative control that the default is still the shared path). |

## 4a. Preparation added in the same branch (pure data, not activated)

- Edition table (`src/domain/enterprise/editionPolicy.ts`): ONE paid edition `PAID` holding every PAID feature of `capabilityTiers`, with extension points (an id in `EDITION_IDS`, a row in `EDITIONS`, a `capabilitySetMarker` that stays null until the platform strings are confirmed on a hosted environment). Invariants with negative controls: every PAID feature in exactly one edition, no FREE feature in any edition, an unrecognised marker selects no other edition. Only `active` decides that a licence is paid; the marker would only choose among active licences.
- Existing-install transition PROPOSAL (same file): a configurable config object, default 90 days, built on the existing `LicensingConfig` and `existingFreeInstallTransition`. Status `PROPOSAL_NOT_ACTIVATED`: it needs the platform's written answer on free to paid for an existing listing (G1) and a separate owner approval. It sets only how long administrators of an existing free install see the transition notice; the free floor is permanent (after day 90 and for ever the engine still answers `ALL_PRESERVED` and `appBroken: false`; there is no indefinite stay-FREE restriction and no free feature is ever moved behind a licence). Nothing imports it (pinned by a test) and `DEFAULT_LICENSING_CONFIG` stays 0 / 0. Tests: `tests/licensing/editionAndTransitionProposalR77.test.ts`.
- Capability-to-edition mapping SEAM (same file, `EDITION_MAPPING_STATUS` = `UNRATIFIED_INERT`; test `tests/licensing/editionSeamR77.test.ts`). Platform facts (Atlassian app-editions pages, read 2026-12-13, reference data): two pricing editions of one Paid-via-Atlassian Forge app version; the app learns its edition only from `license.capabilitySet` (`capabilitystandard`, `capabilityadvanced` or null; null means no transition or the old billing and is treated as the lower edition; existing installs show null until the customer switches); editions carry no separate scopes or manifest (a scope change or enabling licensing is a major version); downgrades take effect at the end of the billing period; the entitlement id is unchanged by a switch. The seam uses neutral keys `EDITION_BASE` and `EDITION_EXTENDED`, maps every PAID feature to the lowest key by default (so behaviour is identical to the single paid edition), is not imported by any runtime path and activates nothing. The tier table itself stays the owner's decision (L16). Pinned: only `active` makes anything paid; a free-floor feature (read, export, offline verification, deletion, manual collection) is available in every licence state, marker and mapping, so an expired, inactive or downgraded entitlement never locks anyone out of stored evidence.
- What the composed product (one coherent product, capability-based packaging) needs from the seam: every capability resolves to exactly one of FREE or one edition key; evidence access, export, verification and deletion stay free floor; editions never alter scopes, manifest, egress or stored-data handling; one build serves all editions (the edition is read at request time, never baked into the build); a lapse or downgrade only withholds paid actions and never removes or hides stored evidence; the edition is shown to administrators as plain information with no purchase wording until the owner approves public text; capabilitySet is read only for entitled installs on the improved billing experience, so the lower edition must work without it.
- Unit-cost measurement preparation: `UNIT_COST_MEASUREMENT_PLAN_R77.md` (Forge cost drivers, the hosted procedure) and the local counter harness `tests/licensing/unitCostCountersR77.test.ts` with its artifact `unit_cost_local_counters_r77.json`, all LOCAL_SIMULATED. Gap G9 stays NOT_DONE.

## 5. Non-production hosted validation plan (BLOCKED_ON_OWNER)

Nothing below has been run. The full procedure and the expected-outcome table are in `LICENCE_NONPROD_VALIDATION_PLAN.md`; this section adds the owner-action list and the mapping to the local tests so a hosted result can be compared with a local expectation. Staging or development only. Production is never touched; no billing change; synthetic site only.

| Step | Action | Needs | State |
|---|---|---|---|
| H0 | Owner approval naming: the environment, the exact SHA, the test Jira site, and the `--license` states below | Owner decision | BLOCKED_ON_OWNER |
| H1 | Build the licensed variant from the approved SHA with `MANIFEST_LICENSING_ENABLED` generated from `manifest.nonprod-licence.yml`; bind with `candidate_binding.mjs`; `forge lint` with zero errors | Owner Forge login (`forge login`), public app id | BLOCKED_ON_OWNER |
| H2 | `forge deploy -e staging` (approved SHA only) | Owner Forge login | BLOCKED_ON_OWNER |
| H3 | `forge install --non-interactive -e staging -s <test-site> -p Jira` with NO `--license` (baseline, the pre-licensing install case) | Owner Forge login and test site | BLOCKED_ON_OWNER |
| H4 | The same install with `--license active`, `--license trial`, `--license inactive`, and the edition states of the plan; use `forge install --upgrade` or uninstall and reinstall to change state and record which works for inactive to active | Owner Forge login and test site | BLOCKED_ON_OWNER |
| H5 | In each state and each context (resolver as administrator, scheduled trigger, queue consumer) capture the logged entitlement state, reason and anomalies (key names only) and compare with the local expectations in sections A to D | Owner (log access) | BLOCKED_ON_OWNER |
| H6 | Record against the UNVERIFIED list of `LICENCE_CONTRACT.md`: does `context.license` exist outside production; is it present in scheduled and consumer contexts; exact `capabilitySet` strings and casing; date formats; inactive to active transition; whether the License API fallback is needed or reachable | Owner | BLOCKED_ON_OWNER |
| H7 | Free-floor check on the hosted site under each lapsed state: collect, view, export of stored evidence, delete (the local D and C sections are the expectation) | Owner | BLOCKED_ON_OWNER |
| H8 | Upgrade rehearsal on a hosted site: install the FREE 3.0.0 build, collect, upgrade to the licensed variant (a licensing change is a MAJOR version needing admin consent: confirm what the platform shows), confirm the data and the exports are unchanged | Owner | BLOCKED_ON_OWNER |
| H9 | Uninstall the test installs; keep the CLI transcripts and sanitised logs as the evidence set | Owner | BLOCKED_ON_OWNER |

If `context.license` is absent everywhere in staging the conclusion is that staging cannot show paid-state behaviour; that outcome is itself a result to record (the plan says so). Paid production activation is a separate step after all of the gaps below that apply are closed and the owner approves it.

## 6. Gaps (from the monetisation preparation, G1 to G13, plus new)

| Gap | Status here |
|---|---|
| G1 Atlassian's written answer (free to paid on the existing listing, the four existing installs, re-approval) | BLOCKED_ON_OWNER; ticket id not recovered |
| G2 Partner verification, tax and payout identity | BLOCKED_ON_OWNER (portal only) |
| G3 First-paid scope and free-floor sign-off; editions or not | OPEN; the free floor is encoded and proven locally (section 3 rows 3 and 4); owner decision recorded: ONE paid edition initially, later editions preserved (edition table, section 4a); the sign-off itself is the owner's |
| G4 Hosted verification in dev or staging | BLOCKED_ON_OWNER (section 5) |
| G5 Entitlement code not in the shipped 3.0.0 bundle; needs a guarded major release | NOT_DONE (release step, owner approval) |
| G6 Some paid features reachable and gated inconsistently (gadget entries) | KNOWN_GAP; R77-L2 (the one table-versus-handler mismatch found) is FIXED; recount at the release SHA; RECOUNTED at 3d0317de (SOURCE_VERIFIED from the generated decision table; the three-table agreement test and the UI-invoke registry test pass at that head, CI Core run 49557810912): 246 resolver keys, 145 FREE and 101 PAID effective tier; lapse classes EVIDENCE_ACCESS 86, NEW_PAID_WORK 63, FREE_FLOOR 51, CONTINUE_AUTHORISED_WORK 28, EVIDENCE_DELETION 9, EVIDENCE_VERIFICATION 7, EVIDENCE_EXPORT 2. No new table-versus-handler mismatch found, none fixed. 10 PAID keys keep an evidence-access or free-floor lapse class by design (stored evidence stays reachable after lapse). Hosted reachability stays UNVERIFIED (H0-H9, owner-blocked) |
| G7 Listing, docs, end-user terms and DPA truthful against the paid build | NOT_DONE; R77-L5 (FREE-build wording) is FIXED, the paid-build wording is not written |
| G8 Support mailbox, SLA and incident process | BLOCKED_ON_OWNER |
| G9 Hosted unit cost per install | NOT_DONE; preparation done: `UNIT_COST_MEASUREMENT_PLAN_R77.md` and the LOCAL_SIMULATED counter harness; the hosted measurement is BLOCKED_ON_OWNER |
| G10 Existing-install plan: unlicensed until an administrator subscribes; deprecation policy and grace period | Behaviour proven locally (section 3 row 5); a configurable 90-day PROPOSAL exists (section 4a, not activated, needs the platform answer G1 and a separate owner approval); the decision is the owner's |
| G11 Trust signals buyers filter on | NOT_DONE |
| G12 Buyer evidence at L2 or above | NOT_DONE (the decision rule is the owner's) |
| G13 `filter.appIsLicensed` on scheduled triggers not used; in-function check instead | Unchanged; re-confirm against current Forge documentation when the build is cut |
| N1 Hosted `context.license` semantics | HOSTED_UNVERIFIED |
| N2 Remaining wording gap: a damaged (not newer-schema) control record still answers the generic temporary-outage envelope | KNOWN_GAP (small); the typed envelope applies only to the unknown-schema-version case |

## 7. How to run

From `atlassian/forge-app` after `node tools/gen_build_artifacts.mjs`:

- `npx vitest run tests/licensing tests/upgrade/licensedVariantTransitionR77.test.ts tests/migration/schemaNegativeControlsR77.test.ts tests/release/prefreezeCheckR77.test.ts --maxWorkers=1` (the fixes of section 4 and the preparation of section 4a are in `tests/licensing/licensingFixes*R77.test.ts`, `editionAndTransitionProposalR77.test.ts`, `unitCostCountersR77.test.ts`)
- Gates: `npx tsc --noEmit`, `npm run lint`, `npm run release:consistency`, `npm run verify:docs:no-unverified-claims`.
