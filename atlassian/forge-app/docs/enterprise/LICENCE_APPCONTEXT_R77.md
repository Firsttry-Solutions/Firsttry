# Licence source: `getAppContext()` (R77)

Status: implemented and LOCAL_PROVEN on the simulated platform. Licensing stays disabled in the shipped manifest (no `app.licensing` block, no `appIsLicensed` filter, `MANIFEST_LICENSING_ENABLED` false). Nothing here is hosted evidence; the hosted behaviour of `getAppContext()` inside a scheduled trigger is UNVERIFIED (runbook: `scratchpad/priv/commercial/LICENCE_NATIVE_TEST_RUNBOOK.md`, blocked until a Forge token exists).

## 1. Official references (fetched 2026-12-11) and the minimal quotes we rely on

| # | Page | Exact quote | What we take from it |
|---|---|---|---|
| 1 | Forge app context API, https://developer.atlassian.com/platform/forge/runtime-reference/app-context-api/ | `license`: "This field is only present for paid apps in the production environment." | `getAppContext().license` is absent in development and staging, for free apps and for apps not listed on the Marketplace. Absence is therefore not proof of "unlicensed" in a paid build: it is "no licence object" and is resolved further (cache, License API) or failed closed. |
| 2 | same | `environmentType`: "for example, DEVELOPMENT, STAGING, or PRODUCTION" | The examples are not a closed list. We authorise an injected test licence only for the exact values DEVELOPMENT and STAGING; any other value (including PRODUCTION and anything unknown) refuses it. |
| 3 | same | "Use `active` instead." (of `isActive`) | `active` is the only authority (unchanged: `domain/enterprise/entitlement.ts`). |
| 4 | Scheduled trigger event reference, https://developer.atlassian.com/platform/forge/events-reference/scheduled-trigger/ | Documents `context.cloudId`, `context.moduleKey`, `contextToken`, `principal`, `installContext`; no `license` field appears. | The handler `context.license` that our scheduled and queue handlers read is not a documented field. It stays precedence (1) (used when present) but is no longer the only source. |
| 5 | Scheduled trigger manifest reference, https://developer.atlassian.com/platform/forge/manifest-reference/modules/scheduled-trigger/ | "When `appIsLicensed` is set to `true`, invocations are skipped for sites where the app does not have an active license." and "When `false` or omitted, invocations occur regardless of the app's license status." | See section 4 for why we do not set the filter. |
| 6 | Marketplace listing for Forge apps, https://developer.atlassian.com/platform/marketplace/listing-forge-apps/ | "add the `app.licensing.enabled` attribute to the `manifest.yml` file and set its value to `true`." / "If you add licensing to a Forge app that was previously free, Forge considers existing installations unlicensed until the site admin subscribes to the app in the Admin Hub." / "The `--license` option in the `forge install` command allows you to specify and test different license states" | Existing installs become unlicensed on activation: hence the free floor (section 5). Native testing: runbook. |
| 7 | Forge licensing overview, https://developer.atlassian.com/platform/forge/licensing-overview/ | Does not cover checking licences in functions or `getAppContext` (points to the License API reference). | No further claim is taken from it. |
| 8 | Forge License API (validation note 2026-12-11) | 1 request per 5 minutes per installation; when no licence exists "an empty object is returned". | The API stays a cached, rate-limit-aware fallback (unchanged adapter). |
| 9 | Community answer from Atlassian staff (not reference documentation), forge-application-license-verification-in-scheduled-triggers | "check the license at the start of your schedule trigger", via `getAppContext()` from `@forge/api`. | Corroborates the design; not treated as a contract. |

Conflict to be aware of: quote 1 says `license` exists only in production, while quote 6 describes `forge install --license` for testing licence states. Which of the two a non-production install shows through `getAppContext()` is UNVERIFIED and is the first thing the runbook measures. The design is correct under both readings: an absent `getAppContext().license` falls through to the cache and the License API.

## 2. The single trusted resolver

One function, `obtainLicenceEvidence` (`src/infra/enterprise/licenceEvidence.ts`), used by the resolver guard (`deps.ts`), the scheduled pump and the queue consumer (`licenceComposition.ts`). It feeds the existing engine only (`readLicenseSnapshot` / `classifyEntitlement` / `licenceWorkDecision`); there is no second engine. The binding to `@forge/api` is one function (`forgeAppContextView` in `licenceForge.ts`, the only file that calls `getAppContext`).

Precedence in a licensing-enabled build (build switch derived from the manifest, unchanged):

1. `context.license`, when present (provenance `PLATFORM_CONTEXT`). Nothing else is asked.
2. `getAppContext().license`, server-side (provenance `APP_CONTEXT`, FRESH). A clean value is written through to the installation cache (minimised to the four engine fields) so that a later invocation whose retrieval fails can serve it.
3. The cache, with an explicit TTL: FRESH up to 1 hour, STALE for the following 30 minutes, nothing afterwards (constants in `licenceFreshness.ts`). A stale value is never reported as active (`LICENCE_STALE`, state UNKNOWN).
4. The License API through the existing adapter (one reservation per 5 minutes per installation, 429 honoured, cached). `NOT_FOUND` is "no licence object"; any other failure is a typed retrieval failure.

A `getAppContext()` that throws is recorded as the typed reason `LICENCE_APPCONTEXT_THREW` and resolution continues at 3; it is never read as permission and never as "unlicensed".

In the FREE build (no licensing block) the resolver does not ask `getAppContext`, the cache or the API: behaviour is byte-for-byte what it was (resolver: documented "no licence object"; scheduled and queue: MISSING). A `context.license` that is present is still honoured.

## 3. Typed states (`domain/enterprise/licenceState.ts`)

| State | Meaning | New premium work |
|---|---|---|
| FREE_BUILD | the shipped build has no licensing block | not gated by the licence at all (edition rules unchanged) |
| ACTIVE / TRIAL | fresh evidence, `active: true` (`isEvaluation` = trial) | allowed |
| INACTIVE / EXPIRED | fresh evidence of a lapse | refused; free floor intact |
| NO_LICENCE | fresh "no licence object" (never subscribed) | refused; free floor intact |
| STALE | observation past its TTL, inside the stale window | refused; authorised continuation, reads, export, deletion allowed |
| MISSING | no source carried a licence and none could be asked | refused (absence is never permission) |
| RETRIEVAL_FAILURE | a source was asked and failed, or answered malformed | refused, typed reason recorded (`LICENCE_APPCONTEXT_THREW`, `LICENCE_FALLBACK_RATE_LIMITED`, `LICENCE_FALLBACK_ERROR`, `MALFORMED_LICENSE`) |

## 4. Why the manifest is unchanged (no `appIsLicensed: true`)

The hourly pump is a mixed-purpose trigger. Besides optional, premium new collection it does mandatory maintenance (evidence retention trimming, recovery of interrupted publications, exception expiry, history anchoring, audit reconciliation, privacy erasure resume) and wakes previously authorised jobs. With the filter set, quote 5 says invocations "are skipped for sites where the app does not have an active license", so a lapsed or never-subscribed install would stop receiving that maintenance and security upkeep, and a licence that merely cannot be read would silently stop it. The filter is also all-or-nothing at invocation level and leaves no record for the customer. Entitlement is therefore enforced inside the code, per work class: premium new work is refused without an entitled licence while the pump still runs the free-floor steps. The cost is that unlicensed installs consume trigger invocations; that is accepted and recorded (see the validation note section 3). Pinned by a test: the manifest has no `app.licensing` and no `appIsLicensed`.

## 5. Behaviour per build and state (free floor)

- FREE build, licence missing or absent: nothing existing is disabled (resolver, scheduled and queue behaviour unchanged; opted-in scheduled collection continues to need a licence-bearing context as before, which the free build never has: unchanged and documented in test 32).
- PAID build, licence missing, untrusted, stale or failed: no new premium work (fresh sharing-inventory collection, new scheduled admission, new campaigns). Preserved: access to existing evidence, verification, export of existing evidence, retention (read and reduction), evidence deletion and erasure, and all free-floor maintenance in the pump.
- Retrieval failure fails closed for premium work only, and the reason is typed in the evidence anomalies.

## 6. Test overrides are non-production only

There is no environment variable, storage flag, request value or manifest field that can supply a licence. The one injection point, `testSource` on the evidence dependencies (resolver deps only; never set by production wiring, pinned by a test), is honoured only when `getAppContext().environmentType` is exactly DEVELOPMENT or STAGING. PRODUCTION, any other string, a missing value, a throwing or unwired `getAppContext` all refuse it with a typed reason (`LICENCE_TEST_SOURCE_REFUSED_PRODUCTION` / `..._ENVIRONMENT_UNKNOWN`) and the real sources decide. An injected value never replaces a real platform value and never mints a durable queue authorisation (`EVIDENCE_SOURCE_TEST`).

## 7. Tests

`tests/licensing/licenceAppContextR77.test.ts` (precedence, TTL, states, environment restriction, static pins), `tests/licensing/licenceAppContextMatrixR77.test.ts` (nine states x scheduled pump with maintenance, resolver new premium work, existing evidence access, export, retention, deletion, queue consumer), plus the pre-existing suites (`tests/licensing/*`, `licenceLifecyclePumpR77`, `licenceLifecycleMatrixR77`, runtime acceptance 29/32/34/35). All use a mock of `getAppContext`.

## 8. Remaining limits

- Whether the hosted scheduled and queue invocations expose `getAppContext().license` (and whether non-production installs with `forge install --license` do) is UNVERIFIED.
- No forge deploy, no installation, no listing change was made. `app.licensing.enabled` stays absent.
