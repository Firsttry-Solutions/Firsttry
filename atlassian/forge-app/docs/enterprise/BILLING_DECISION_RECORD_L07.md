# Decision record L07: Atlassian-native billing only (R77 WS4)

Status vocabulary: RECORDED / LOCAL_PROVEN only. This record states the position the requirement L07 sets and what the repository proves about it. It is NOT an owner sign-off, NOT legal or commercial advice, and says nothing about Marketplace listing state, pricing or revenue. No hosted, customer or production evidence exists for any line below.

## Decision (the requirement, as written in the 139-row register)
FirstTry is sold and licensed only through Atlassian Marketplace billing. The app has:
1. no external billing system and no payment, invoice or checkout code;
2. no licence keys, serial numbers or activation codes issued, stored or checked by FirstTry;
3. no phone-home: no outbound call to a FirstTry-operated or other third-party host to learn licence state, usage or identity;
4. no direct invoicing of customers by the app or by code in this repository.
Licence state is only what the Forge platform supplies to the function (`context.license`), read by the existing entitlement code (`src/domain/enterprise/entitlement.ts`). Behaviour on a lapse is already fixed by `licenceLapsePolicy.ts`: the free floor (collection, reading and exporting stored evidence, deletion, offline verification) is never removed.

## Context and alternatives considered
| Option | Why not |
| --- | --- |
| FirstTry-issued licence keys or a licence server | Needs egress (a manifest `external` permission, a Marketplace data-egress disclosure) and creates a second entitlement source. Contradicts the "no phone-home" and "one entitlement model" positions (see L16). |
| Direct invoicing or a payment processor | Outside Marketplace terms for a Marketplace-sold app and needs customer payment data the app is designed never to hold. |
| Atlassian-native billing through the Forge licensing contract | Chosen: the platform is the only authority for who is licensed; no data leaves Atlassian infrastructure for licensing. |
Facts about the Forge licensing contract (field list, presence rules, the unverified points) are in `LICENCE_CONTRACT.md`; the fallback self-query is in `LICENCE_API_FALLBACK.md`. Neither is repeated here.

## What the repository proves (LOCAL_PROVEN, synthetic harness, CI at the pushed SHA)
| Claim | Evidence |
| --- | --- |
| The production manifest declares no external egress and no `licensing` block | `tests/ci/billing_decision_record_l07.test.ts` (reads `manifest.yml`; `external` and `licensing` absent; scopes are exactly the three read/storage scopes) |
| Runtime source names no payment, invoice, licence-key or phone-home construct and calls no remote function | the same test (source scan over `src/` excluding the gadget bundle; the source scanner rule `SCAN_NO_INVOKE_REMOTE` is also pinned) |
| Every external URL literal in runtime source is a reviewed non-destination | `tests/ci/runtime_url_allowlist.test.ts` |
| Licence state comes only from the platform context; a forged client value grants nothing; a lapse never removes the free floor | `tests/domain/enterprise/assurance/licensing.test.ts` |
| One entitlement model gates behaviour (the legacy plan model is a documented retention-only adapter that resolves every tenant to baseline) | `tests/ci/entitlement_no_second_model_l16.test.ts`, `tests/ci/entitlement_model_reconciliation_r77.test.ts` |
| The financial review reads no price or billing data; a price exists only when the administrator types it for one request | `FINANCIAL_OPTIMISATION_R77.md`, `tests/runtime/acceptance/43_licence_review_r77.test.ts`, `tests/runtime/acceptance/44_realised_savings_ws4.test.ts` |

## What is NOT decided or proven here
- Whether and when the manifest declares `licensing.enabled` (and editions). That is a manifest change and a Marketplace decision for the owner; this record does not make it. The licence fallback stays compiled and disabled (R76-07).
- The mapping of Atlassian editions or capability sets to FirstTry tiers (billing question B2).
- Whether the Marketplace listing, the privacy statement and the support documents say the same as this record: not reconciled here (see M07 and the customer-claims gates).
- Real Marketplace billing behaviour, Marketplace data and discounts: never read by this repository.

## Change control
Any change that adds an outbound host, a licence key, a payment construct or a FirstTry-operated licence endpoint contradicts this record. It must update this document, `tests/ci/billing_decision_record_l07.test.ts` and the register row L07 in the same change, and needs exact owner approval before it is built.
