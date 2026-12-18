# Forge licence contract (R76 final closure, FORGECONTRACT)

Sources fetched 2026-12-08 (page "last updated" dates as shown by the pages): 
[app-context-api](https://developer.atlassian.com/platform/forge/runtime-reference/app-context-api/), [license-api](https://developer.atlassian.com/platform/forge/apis-reference/license-api/) (updated Jul 14, 2026),
[listing-forge-apps](https://developer.atlassian.com/platform/marketplace/listing-forge-apps/), [scheduled-trigger](https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/) (updated Jun 17, 2026).
Labels: DOCUMENTED = stated on a fetched page; INFERRED = reasoned from documented statements, not stated; UNKNOWN = not established; never to be treated as fact. Nothing here is hosted or production evidence (label: documentation only).

## 1. Platform-supplied context
| Statement | Label |
|---|---|
| `getAppContext()` returns `AppContext` with optional `license?: License`; `License` fields (camelCase): `active?`, deprecated `isActive?`, `billingPeriod?`, `capabilitySet?`, `ccpEntitlementId?`, `ccpEntitlementSlug?`, `isEvaluation?`, `subscriptionEndDate?`, `trialEndDate?`, `supportEntitlementNumber?`, `type?` (all optional). | DOCUMENTED (app-context-api) |
| "This field is only present for paid apps in the production environment. `license` is `undefined` for free apps, apps in `DEVELOPMENT` and `STAGING` environments, and apps that are not listed on the Atlassian Marketplace." | DOCUMENTED (app-context-api) |
| Resolver: licence is on the resolver function's `context` parameter; `license.active` is `true` for a valid licence "and `false` in all other cases, including for free apps"; the object is only present for production. | DOCUMENTED (listing-forge-apps). The two pages differ slightly on wording ("paid apps in production" vs "apps in the production environment"; custom environments listed on one page only): treat absent as "no platform evidence", never as unlicensed or licensed. |
| The documented example prints placeholder strings (`"NULL"`) for `isEvaluation`, `trialEndDate` etc., while the License API example shows JSON `null`/boolean. Field value types in `context.license` are therefore not reliable. | DOCUMENTED (example output); consequence INFERRED: classify strictly, treat non-boolean `active` as malformed. |
| Where `context.license` appears in a scheduled-trigger invocation. | UNKNOWN. The scheduled-trigger page documents `context` only with respect to `principal` ("scheduled triggers run without a user context") and does not say `license` is populated. Existing code treats absent licence in scheduled context as `LICENCE_UNKNOWN_IN_SCHEDULED_CONTEXT`; that is the safe reading. |
| Where `context.license` appears in an async-event / queue consumer invocation. | UNKNOWN. None of the four pages describes the consumer context. The only mention is the function `timeoutSeconds` comment "as an async event consumer". |
| Casing: `license` (US spelling) is the property name; the app's own `licence` spelling is internal only. | DOCUMENTED |

## 2. Platform filtering of triggers
| Statement | Label |
|---|---|
| Scheduled trigger `filter.appIsLicensed: true`: "invocations are skipped for sites where the app does not have an active license"; omitted/false = invoked regardless. | DOCUMENTED |
| A skipped invocation leaves no app-side record (the pump deliberately omits the filter so the unlicensed one-record-per-day ledger entry is written, per manifest comment). | INFERRED (platform skip is not observable from app code; the doc does not describe skip telemetry) |
| Scheduled function errors are not retried; return value ignored; up to 5 scheduled triggers; intervals fiveMinute/hour/day/week; `timeoutSeconds` up to 900. | DOCUMENTED |

## 3. License API
| Statement | Label |
|---|---|
| `GET /forge/app/v1/license` via `asApp().requestAtlassian`; optional repeated `appId` (max 10), default = calling app. Also callable from a remote at `https://api.atlassian.com/forge/app/v1/license`. | DOCUMENTED |
| 200 body `{results:[{appId, data}|{appId, error:{type,message}}]}`; no licence = `data` is `{}`; per-app errors (example `NOT_FOUND`) can sit inside a 200. `data` fields: `active`, `type`, `isEvaluation`, `trialEndDate`, `subscriptionEndDate`, `billingPeriod`, `supportEntitlementNumber`, `ccpEntitlementId`, `ccpEntitlementSlug`, `capabilitySet`. | DOCUMENTED |
| Error codes 400, 403, 429, 500. | DOCUMENTED |
| Limits: per caller `installationId` 1 request / 5 minutes; per tenant 10 requests / minute (shared by all apps); on 429 wait `Retry-After`; "We recommend ... once per hour per `installationId`"; back off with jitter. | DOCUMENTED |
| Behaviour of the API for apps in development/staging, unlisted apps, or free apps (empty `data`, `NOT_FOUND`, 403 or other). | UNKNOWN (not stated). |
| Whether the API is reachable and equally rate-limited from a scheduled trigger or queue consumer. | UNKNOWN for consumer; for scheduled, INFERRED only (same `asApp()` mechanism). Hosted proof required. |
| Required manifest permission/scope for the call. | UNKNOWN (page lists none; no scope change is made or proposed here). |

## 4. Non-production licence states and listing
| Statement | Label |
|---|---|
| `forge install --environment development --license active|inactive|trial` sets a licence state for testing in non-production environments (allowed values exactly `active`, `inactive`, `trial`). | DOCUMENTED |
| Reconciliation: the same page says `license` is undefined in development/staging/custom environments. Whether `--license` makes `context.license` populated, or only changes what the License API returns, is not stated. | UNKNOWN. Not to be assumed either way. This is precisely why the app carries a License API fallback in a licensing-enabled non-production build. |
| `LICENSE_OVERRIDE` in the page's example helper is an app-side convention, "not interpreted by the Forge platform". FirstTry deliberately has no such override (tested, section 6). | DOCUMENTED (page); FirstTry property is IMPLEMENTED + tested locally. |
| Paid listing requires `app.licensing.enabled: true` in the manifest, then `forge deploy -e production`; the app must check the licence when functions are invoked and "implement reduced functionality if ... unlicensed". | DOCUMENTED |
| Adding licensing to a previously free app: existing installations are considered unlicensed until the site admin subscribes in the Admin Hub. | DOCUMENTED. FirstTry consequence INFERRED: the FREE_FLOOR must keep working for them. |
| Apps listed on the Marketplace cannot be distributed through the developer console. | DOCUMENTED |

## 5. What this means for the three contexts (current code, LOCALLY_REACHABLE only)
- Resolver: reads `request.context.license` only (`licenseRuntime.ts`); absent/odd = no platform evidence.
- Scheduled pump: the only module that attaches the License API fallback (`scheduled.ts`, `LICENCE_FALLBACK_BUILD`), and only in a licensing-enabled build.
- Consumer (`consumer.ts`): contains no licence code and does not attach the fallback; platform behaviour of its context is UNKNOWN. Handed to the LICWIRE/queue owners; not changed here (outside FORGECONTRACT ownership).

## 6. Verified in this slice (CI_PROVEN pending; LOCALLY_REACHABLE now)
Generator determinism and build inclusion, absence of any production entitlement override, and the two candidate bindings are covered by `tests/release/candidateBindingR76f.test.ts` (see CANDIDATE_CONFIGURATIONS_R76.md).

## 7. Remaining hosted unknowns
1. `context.license` presence/fields in scheduled-trigger and queue-consumer invocations, in production and in `--license` non-production installs.
2. Whether `forge install --license ...` populates `context.license` or only the License API.
3. License API response for dev/staging installs, `--license trial/inactive`, and unlisted/free apps; shape of an error 403.
4. License API reachability and rate-limit behaviour from scheduled and consumer contexts; whether the 1 request / 5 min limit is per installation across all functions.
5. Whether `appIsLicensed` filter skip is observable at all.
6. `forge lint` result for the licensing-enabled manifest with the public app id (CLI needs login; run coordinator-side).
7. Genuine production licence evidence: none exists (no commercial/customer evidence is claimed).
