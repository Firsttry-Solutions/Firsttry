# Forge licence contract (R72 W4)

Retrieval date for every fact below: **2026-12-08**. Tags: `[V url]` verified from the page; `UNVERIFIED` not stated by official docs.
Pages: A=https://developer.atlassian.com/platform/marketplace/app-editions-forge-apps/ , B=https://developer.atlassian.com/platform/forge/runtime-reference/app-context-api/ , C=https://developer.atlassian.com/platform/forge/function-reference/arguments/ , D=https://developer.atlassian.com/platform/marketplace/listing-forge-apps/ , E=https://developer.atlassian.com/platform/forge/cli-reference/install/

## Licence object fields
- All optional: `active` boolean, `isActive` boolean (DEPRECATED, "Use `active` instead"), `billingPeriod` string, `capabilitySet` (type `CapabilitySet`), `ccpEntitlementId` string, `ccpEntitlementSlug` string, `isEvaluation` boolean, `subscriptionEndDate` string, `supportEntitlementNumber` string, `trialEndDate` string, `type` string. [V B, A]
- `CapabilitySet` structure is NOT defined on B. [V B] Page A states values `capabilitystandard`, `capabilityadvanced` or `null`; its type text has a stray space after `'capabilitystandard'`; its prose uses `capabilitySetAdvanced`/`capabilitySetStandard`, inconsistent with the values. [V A] Exact casing/trailing-space on the wire: UNVERIFIED (code trims and compares lower-case literals; anything else fails closed).
- `capabilitySet` may be absent: "will not be returned for customers where the edition is still nonexistent"; editions only apply to customers on the improved billing experience. [V A]
- Editions apply only to Forge apps that are Paid via Atlassian; require `licensing.enabled` and `licensing.editionsEnabled` in the manifest. [V A] (This app enables neither.)
- Date format of `subscriptionEndDate`/`trialEndDate` beyond "string": UNVERIFIED (code requires Date.parse-able).

## Presence
- `license` "is only present for paid apps in the production environment"; `undefined` for free apps, development and staging environments, unlisted apps. [V B, C, D]
- Existing free installs count as unlicensed until the admin subscribes. [V D]
- CONFLICT: A and E document `forge install --license` for development/staging testing, while B/C say licence is undefined outside production. Whether an install made with `--license` populates `context.license` in dev/staging is UNVERIFIED until the staging validation (LICENCE_NONPROD_VALIDATION_PLAN.md).

## Contexts carrying the licence
- UI Kit / Custom UI front end: `view.getContext()` (`@forge/bridge`) `license`; UI Kit `useProductContext()`. [V A, D] (client-side, never trusted by this app)
- Native functions: `license` from `getAppContext()` in `@forge/api`. [V A]; resolver `context.license.active` [V D]
- Remote functions: Forge Invocation Token payload. [V A]
- Function `context` argument: "Context is the same for all modules" (contains `license`). [V C] Resolver shape is described elsewhere. Page C does not confirm per module type.
- Scheduled triggers and consumers: whether `context.license` is populated: UNVERIFIED. Code behaviour: absent => UNLICENSED => scheduled run skipped, free floor untouched, diagnostic reason LICENSE_UNDEFINED.
- Trigger/scheduled trigger manifest `filter.appIsLicensed: true` skips unlicensed invocations declaratively. [V D] (not used here; no manifest change)

## Testing licence states in non-production
- `forge install --environment development --license active|inactive|trial` [V D]; CLI `--license [license]` allowed values: `active, standard, advanced, inactive, trial`. [V E] Also `-e, -s/--site, -p/--product, --non-interactive`. [V E]
- Edition test: `forge install --environment development --license Advanced|Standard`; staging: replace `development` with `staging`; production unsupported. [V A]
- A custom `LICENSE_OVERRIDE` env var is suggested; Forge does not interpret it. [V D] This app does not read one (and must not).
- `trial` expiry/`inactive->active` transitions via CLI: UNVERIFIED (reinstall/upgrade semantics not stated).

## How the code treats it
Only `active` is authority. `capabilitySet` is parsed strictly (null/absent/known OK; non-string malformed; unrecognised string -> UNKNOWN, paid denied) and grants nothing (no premium feature is edition-gated). `isActive` type-checked, never authority. Unknown extra fields: ignored, anomaly `LICENSE_UNKNOWN_FIELD_IGNORED`, never grant. Keys `__proto__`/`constructor`/`prototype`: malformed. Licence read only from server-side `request.context.license`.

## Lapse behaviour on the resolver path (R76d)
One table decides it per enterprise resolver key: `src/domain/enterprise/licenceLapsePolicy.ts` (KEY_LAPSE_CLASS, enumerated by `tests/domain/enterprise/runtime/licenceLapseGuardR76d.test.ts`; a key without a row fails CI and is denied at run time as NEW_PAID_WORK). The central decision (`assurance/authorize.ts`) applies `licenceWorkDecision` with that class and the licence freshness (server-side port only; STALE = fallback cache past TTL, none in production builds):
- free floor, reads of stored evidence (including paid-class records), verification, deletion/erasure: never blocked by licence;
- export of EXISTING evidence (verifiable pack format 5 with remediation history): allowed on lapse, stale, unknown and malformed; refused only for an installation that was never licensed (format 4 stays free);
- in-flight work (record a decision, approve, confirm a link, revoke): allowed in the stale window, refused on a lapse;
- new paid work (campaigns, exceptions, policy authoring, configuration, discovery traversals): refused unless entitled and FRESH.
A refusal is `LICENSE_REQUIRED` with a bounded `licenceCode` (LICENCE_STALE, LICENCE_EXPIRED, LICENCE_INACTIVE, LICENCE_MALFORMED, LICENCE_UNKNOWN) shown only to a verified administrator. Scheduled context with no `license` (UNVERIFIED hosted): the pump report and the status record show LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT (`pumpStatus.ts`).
