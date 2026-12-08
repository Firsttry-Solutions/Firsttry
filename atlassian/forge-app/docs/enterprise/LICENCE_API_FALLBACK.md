# Licence API fallback assessment (R74; research only, nothing activated)

Retrieved 2026-12-08 from developer.atlassian.com. Tags: `[V url]` stated by page; `UNVERIFIED` not documented. Extends LICENCE_CONTRACT.md. No manifest, scope or egress change is made by this document.
URLs: L=https://developer.atlassian.com/platform/forge/apis-reference/license-api/ , B=.../runtime-reference/app-context-api/ , R=.../runtime-reference/forge-resolver/ , S=.../manifest-reference/modules/scheduled-trigger/ , D=https://developer.atlassian.com/platform/marketplace/listing-forge-apps/ , A=.../marketplace/app-editions-forge-apps/ (all under developer.atlassian.com/platform/).

## Facts
- Official **License API** exists: `GET /forge/app/v1/license` (remote: `https://api.atlassian.com/forge/app/v1/license`). [V L]
- Auth: "No OAuth 2.0 scopes are required"; Forge examples call it with `requestAtlassian` from `@forge/api` as `asApp()`. [V L] So no new `permissions.scopes` entry is documented as needed.
- Self-query (no `appId`) requires `licensing.enabled: true` in the manifest. [V L] This app's manifest does not enable licensing (see LICENCE_CONTRACT.md); enabling it is a manifest change = owner approval. Whether `licensing.enabled` alone (without `editionsEnabled`) suffices: UNVERIFIED beyond L's statement.
- `appId` (repeatable, up to 10) queries need all apps in the caller's developer space and same environmentType/environmentKey. [V L] Not needed for self-query.
- Response 200: `results[]` of `{appId, data}` or `{appId, error:{type,message}}`; no licence => `data` is `{}`; example error type `NOT_FOUND`. Errors 400, 403 (undescribed), 429, 500; bodies `{code,message}`. [V L]
- `data` fields: `active` boolean non-null; `isEvaluation` boolean non-null; `type` string nullable ("commercial" or null); `trialEndDate` date-time nullable; `supportEntitlementNumber` nullable; `subscriptionEndDate`, `billingPeriod` (e.g. MONTHLY, ANNUAL), `ccpEntitlementId`, `ccpEntitlementSlug`, `capabilitySet` strings, nullability not stated. [V L] Example shows `capabilitySet: "capabilityAdvanced"` (camelCase). [V L]
- **Rate limits**: 1 request per 5 minutes per caller `installationId`; 10 per minute per tenant shared across all apps; honour `Retry-After` on 429; recommended cache, about hourly per installation, exponential back-off with jitter. [V L]
- Egress: the page does not state whether `requestAtlassian` to this path counts as external egress. UNVERIFIED. Its host is the Atlassian platform API; a remote-backend call to api.atlassian.com would be external egress and is NOT proposed.
- Scheduled trigger handlers: receive `{ context }`; page lists no `license` field in it and says `principal` is not a user. [V S] Whether `context.license` is populated in scheduled triggers or queue consumers: UNVERIFIED (R and B do not mention either; queue module page 404 at the URL tried). `filter.appIsLicensed: true` skips unlicensed invocations declaratively. [V D, S]
- `context.license` "only present for paid apps in the production environment"; undefined for free, unlisted, development and staging. [V B, R, D] The editions page A example shows a populated licence in development (conflict, as already recorded).
- Non-production: L states nothing about dev/staging behaviour beyond same-environment for explicit `appId`. UNVERIFIED whether the API returns `{}`, an error, or simulated data for installs made with `forge install --license`.
- **capabilitySet representation differences** (all `[V]`): B: type `CapabilitySet` undefined. A: `'capabilitystandard ' | 'capabilityadvanced' | null` (stray space), prose uses `capabilitySetAdvanced/Standard`, absent for customers without an edition or on the original billing experience. L: string, example `"capabilityAdvanced"`. Net: lower-case, camelCase, trailing space, null and absent all occur in official text.
- `LicenseDetails` field list on A includes `active`, `billingPeriod`, `capabilitySet`, `ccpEntitlementId`, `ccpEntitlementSlug`, `isEvaluation`, `subscriptionEndDate`, `supportEntitlementNumber`, `trialEndDate`, `type`. [V A]

## Parser finding (not fixed here; entitlement.ts is out of scope)
`readLicenseSnapshot` compares `capabilitySet.trim()` case-sensitively against lower-case literals, so the License API's documented `"capabilityAdvanced"` becomes UNKNOWN (fail-closed, but a paying customer would be denied paid features). Fix: compare `caps.trim().toLowerCase()`. Regression test `tests/domain/enterprise/licenceFixtures.test.ts` marks it with `it.fails` (turns red when fixed; then convert to `it`). Also: `{}` (documented "no licence") parses to UNKNOWN/ACTIVE_FLAG_MISSING; the adapter must map `data == {}` to absent (UNLICENSED), not pass it to the parser as-is.

## Recommended design (not implemented)
- Port `LicenceFallbackPort { fetchLicense(installation): Promise<LicenseFallbackResult> }` where the result is `{ source: 'FALLBACK_API', raw: unknown | undefined, outcome: 'OK'|'NOT_FOUND'|'RATE_LIMITED'|'ERROR'|'UNAVAILABLE' }` and success is normalised through the existing `readLicenseSnapshot` so the output is the same `LicenseSnapshot` shape. Only `data == {}` or per-app `NOT_FOUND` map to `undefined` (absent).
- Fail closed: 400/403/429/500, timeout, thrown error, unparsable body, per-app error other than NOT_FOUND, `results` missing or not exactly one entry for self, `appId` mismatch => UNKNOWN. UNKNOWN never grants paid features (existing `paidFeaturesAllowed`).
- Use only when `context.license` is absent in a scheduled trigger/consumer AND the install is known to be paid; never override a present context licence; never let the fallback upgrade UNLICENSED from context. Cache result per installation (at most one call per hour, bounded by 1 per 5 minutes) in existing licence/state storage; stale cache expires to UNKNOWN. Tenant limit of 10/min shared means no fan-out loops.
- Record `source` for audit; log key names only.

## Owner must approve before any implementation
1. Manifest `licensing.enabled: true` (and the effect on installs/listing), via the manifest gate and `forge lint`.
2. Confirmation (staging, exact SHA) that `requestAtlassian` GET /forge/app/v1/license adds no egress entry and needs no scope; if either is required, a separate approval.
3. Staging validation outcome for UNVERIFIED items (scheduled/consumer `context.license`, API behaviour in dev/staging).
4. Parser casing fix to `entitlement.ts`.

## Hostile test list (for the future port)
403/429 with and without Retry-After; 500; timeout; network throw; non-JSON; `results` empty, 2 entries, wrong appId; `data: {}`; `error.type` NOT_FOUND vs other; `active` string/null/number; `capabilitySet` camelCase, lower-case, trailing space, null, absent, unknown, array, object; `__proto__` key; context licence present and API contradicting (context wins, API ignored); UNLICENSED context never upgraded by API; cache stale, cache poisoned type, rate-limit window (second call within 5 min uses cache and makes no request); tenant-fan-out cap; API result never persisted as authority beyond TTL; unlicensed install still leaves the daily ledger entry; no call on resolver paths that already have `context.license`.
