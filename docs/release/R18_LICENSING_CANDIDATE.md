# Marketplace-native licensing candidate (UNPUBLISHED development branch `dev/forge-licensing`)

Not merged, not enabled, not submitted. The manifest is unchanged: `licensing` is NOT enabled, so in production `license` stays undefined and every tenant stays free/baseline exactly as today.

## What exists
`src/entitlements/forge_license.ts` derives an entitlement ONLY from the Forge license context, using Atlassian's documented `LicenseDetails` shape (`active` or legacy `isActive`, `capabilitySet` = `capabilitystandard` | `capabilityadvanced` | null, `isEvaluation`, `type`, `trialEndDate`, ...). It maps onto the existing plan model: Advanced -> pro (180-day maximum, already proposed), everything else -> baseline (90). Enterprise (365) is unreachable. Missing, inactive and malformed licenses fail to baseline. There is no billing database, Stripe or external service. 11 simulated tests cover: free/missing, Standard, Advanced, no-edition existing installs, evaluation, legacy `isActive`, inactive, malformed, upgrade/downgrade sequence, and client-supplied manipulation (the function accepts no request/payload input).

## Official facts used (sources read 2026-12-02)
- Backend: `getAppContext()` from `@forge/api` returns `license` (installed `@forge/api` 7.0.0 exports `getAppContext`). `license` is undefined for free apps, apps not listed on the Marketplace, and development/staging environments. Scheduled-trigger license access is NOT documented on the editions page.
- Manifest to enable (NOT applied): `app: licensing: { enabled: true, editionsEnabled: true }`; publishing creates a new Marketplace version with editions enabled.
- Editions (Standard and Advanced) "only apply to existing Paid via Atlassian (PvA) apps in the cloud"; free-app editions are "planned for the future". Test with `forge install --environment development --license Standard|Advanced` (development or staging only; production testing is not supported).
- Existing installations have no edition (capabilitySet null/absent) until the customer first changes edition; existing customers "will be transitioned to the Standard pricing edition". Customers must be on the latest app version to access features. Upgrades apply immediately; downgrades at the end of the billing period; entitlement number and installationId do not change. A 30-day Advanced trial shows the edition as Advanced "under evaluation". The first Advanced edition is reviewed manually via an ECOHELP ticket.
- Sources: https://developer.atlassian.com/platform/marketplace/app-editions-forge-apps/ , https://developer.atlassian.com/platform/marketplace/app-editions-FAQ/

## Implications of moving the existing FREE listing to paid (what is and is not established)
- Editions require a Paid-via-Atlassian app. The pages above do NOT describe converting an existing free listing to paid, nor whether that needs a review: that is an Atlassian Marketplace process question and a business decision, and must be confirmed with Atlassian before any change. Not established here.
- Existing free customers: no documented automatic access change, but nothing in these pages promises that free installs keep working when the listing becomes paid; treat "preserve existing free customer access" as an open requirement to confirm with Atlassian (and keep the app functional without a license, which this candidate does by design).
- Approvals known to be required: Marketplace new-version approval after enabling licensing; manual ECOHELP review for the first Advanced edition; pricing rules (Advanced price >= Standard; no free Advanced tier).
- Nothing here activates or submits a paid version.

## Remaining work before it could be used (not done)
1. Decide that a paid/edition model is wanted at all (business decision) and confirm the free-to-paid path with Atlassian.
2. Wire `entitlementFromForgeContext(req.context)` (resolvers) / `getAppContext()` into the plan lookup and `setPolicy`, replacing the in-memory test stub for production, behind the manifest change.
3. Verify on a real non-production Forge install with `forge install --license ...` for each state, including a scheduled trigger.
