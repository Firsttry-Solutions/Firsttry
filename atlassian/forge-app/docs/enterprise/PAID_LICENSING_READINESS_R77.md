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

| Id | Finding | Status |
|---|---|---|
| R77-L1 | `ft_getSharingInventory_v1` is a live Jira analysis that the handler gates as NEW_PAID_WORK, but the refusal was an untyped `LICENSE_REQUIRED` (code only: no `licenceCode`, customer text or recovery), unlike every other gated key, so the gadget could not render the reason. | FIXED in `src/resolvers/enterprise/modules/inventory.ts` (typed fields from the central decision; zero Jira calls before the decision is unchanged). Test: section C fails without the fix. |
| R77-L2 | The lapse table classifies `ft_getSharingInventory_v1` as EVIDENCE_ACCESS while its handler applies NEW_PAID_WORK. It is the only such key (named in the test so a second cannot appear silently). The table is generated and pinned, so it was not reclassified here. | KNOWN_GAP: owner or engineering decision whether to reclassify or keep the in-handler gate; no behaviour is wrong. |
| R77-L3 | An increase through `ft_evidenceRetention_v1` or `ft_auditRetention_v1` refuses with `status: LICENSE_REQUIRED` and `INCREASE_NEEDS_ENTITLEMENT` but without a bounded `licenceCode`. | KNOWN_GAP (small): same typing treatment as R77-L1 would apply; not changed in this pass because the refusal is tied to an acknowledgement flow with its own tests. |
| R77-L4 | A flags record stamped with a newer schema version makes `ft_getCollectionStatus_v1`, preflight and the first-run guide answer the generic "Service temporarily unavailable" envelope. It fails closed and the record is untouched, but the wording says "temporarily" for a condition that persists until the bundle is upgraded. | KNOWN_GAP (wording); safe behaviour proven. |
| R77-L5 | The first-run preflight shows a LICENCE row titled "No active licence or trial" with the hint "Check the app licence in Manage apps if you want paid features." on every installation, including the FREE production configuration where no paid mode exists. It never blocks and carries no price, but it speaks of paid features to a free-only installation. Customer wording is a claims decision. | KNOWN_GAP: owner decision on wording before any paid release (D8 holds: no price or "paid soon" statement). |
| R77-L6 | `tools/release/prefreeze_check.mjs` c5 reads a shared symlink `/tmp/ft_marketplace_trustfacts_latest`; concurrent sessions on one machine repoint it and can fail c5 spuriously (seen once on an unmodified head, passed on rerun). | Environmental, not changed. |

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
| G3 First-paid scope and free-floor sign-off; editions or not | OPEN; the free floor is encoded and proven locally (section 3 rows 3 and 4), the sign-off is an owner decision |
| G4 Hosted verification in dev or staging | BLOCKED_ON_OWNER (section 5) |
| G5 Entitlement code not in the shipped 3.0.0 bundle; needs a guarded major release | NOT_DONE (release step, owner approval) |
| G6 Some paid features reachable and gated inconsistently (gadget entries) | KNOWN_GAP; R77-L2 is one concrete instance; recount at the release SHA |
| G7 Listing, docs, end-user terms and DPA truthful against the paid build | NOT_DONE; R77-L5 is one wording item |
| G8 Support mailbox, SLA and incident process | BLOCKED_ON_OWNER |
| G9 Hosted unit cost per install | NOT_DONE (no measurement; modelling stays an assumption) |
| G10 Existing-install plan: unlicensed until an administrator subscribes; deprecation policy and grace period | Behaviour proven locally (section 3 row 5); the policy decision is NOT_DONE (owner) |
| G11 Trust signals buyers filter on | NOT_DONE |
| G12 Buyer evidence at L2 or above | NOT_DONE (the decision rule is the owner's) |
| G13 `filter.appIsLicensed` on scheduled triggers not used; in-function check instead | Unchanged; re-confirm against current Forge documentation when the build is cut |
| N1 Hosted `context.license` semantics | HOSTED_UNVERIFIED |
| N2 R77-L2, R77-L3, R77-L4, R77-L5 | KNOWN_GAP (section 4) |

## 7. How to run

From `atlassian/forge-app` after `node tools/gen_build_artifacts.mjs`:

- `npx vitest run tests/licensing tests/upgrade/licensedVariantTransitionR77.test.ts tests/migration/schemaNegativeControlsR77.test.ts --maxWorkers=2`
- Gates: `npx tsc --noEmit`, `npm run lint`, `npm run release:consistency`, `npm run verify:docs:no-unverified-claims`.
