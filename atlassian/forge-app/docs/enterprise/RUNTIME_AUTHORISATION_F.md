# Enterprise authorisation runtime (integration F), internal

Status: IMPLEMENTED and LOCAL_PROVEN over the scale-harness doubles. Nothing here was verified on a hosted Jira or Forge installation; no Atlassian or Jira call was made. No licensing is enabled, no scope or egress changed.

## Request path (every enterprise resolver, through `registerEnterpriseModules`)
identity (`request.context.accountId` only) -> tenant (`cloudId` / `installContext` only) -> administrator (live tri-state `mypermissions` probe, one request per decision, no cross-request cache) -> licence (read lazily, only after an administrator is verified) -> separation hook (APPROVE) -> persistence gate (person-attributed writes) -> handler. Payload, `call.payload` and top-level request fields are never read for identity, tenant, roles or licence.

A failed or malformed administrator check (429, 5xx, timeout, thrown error, bad body) is a retryable `PERMISSION_CHECK_UNAVAILABLE` envelope with `errorCode: ADMIN_CHECK_UNAVAILABLE`, never FORBIDDEN.

## Sealed context and its limits
The context is sealed with a per-invocation EPHEMERAL key (32 random bytes through an injected randomness port, held in a closure). It is valid only inside its invocation and cannot be verified by any other invocation, so no secret is persisted. Limits: it is not a bearer token and must never be stored or sent to a client; code inside the invocation that holds the sealer can mint a context (it defends against forged objects and cross-invocation reuse, not against compromised app code); queue and scheduled invocations have no administrator authority and must not rely on it. A Forge-secret sealing provider exists as a thin adapter and is NOT enabled unless the identity flag is ON and a secret source is supplied.

## Identity
`ENTERPRISE_IDENTITY_PERSISTENCE` defaults OFF (only the exact value `ON` enables it; no manifest sets it: it is a deployment pilot override). R76 IDENT: the customer-controlled path is the identity-persistence CONSENT record (control record `identity`, `ft_identityConsentGet_v1` / `ft_identityConsentSet_v1`, default OFF, versioned text, audited, withdrawable in any licence state; a licence never sets it). OFF: the stored actor is NONE; authorisation uses an ephemeral pseudonym (unlinkable across invocations, not persistable); every person-attributed write is refused with `IDENTITY_PERSISTENCE_NOT_APPROVED`. ON needs a per-install HMAC secret provider, which is NOT built: BLOCKED(identity approval); without it the state is `SECRET_UNAVAILABLE` and writes are refused. Free-floor keys (collection, coverage, recheck, format-4 export, deletion, reading and exporting stored evidence) must declare `attribution: 'NONE'` and are never blocked by identity gating.

## Classification fields (additive)
`feature` (may only raise the tier of its capability), `attribution` (`NONE` | `PERSON_ATTRIBUTED_WRITE`; undeclared is treated as person-attributed and reported by `enterpriseGaps`), module `separation` hooks, and `VIEW_PUBLIC_STATUS` is refused for enterprise modules.

## Non-production licence states (HOSTED_UNVERIFIED test procedure; cannot be run here)
Install a development or staging build with an explicit licence state, then call the enterprise resolvers as an administrator and as a non-administrator:
`forge install --environment development --license active`, `forge install --environment development --license inactive`, `forge install --environment development --license trial` (use `--upgrade` for an existing install). Expected: active and trial allow paid keys; inactive and a missing licence give `LICENSE_REQUIRED` for paid keys while the free floor keeps working. Whether `context.license` is populated in development and staging is UNVERIFIED (r63 U3); until a hosted check shows it, treat an absent value as unlicensed. Never subscribe the production app on the vendor's own site (billed). No licence override variable exists in production code.

## Hosted-unverified
`context.accountId` guarantee for the invoking user; licence population in non-production and in scheduled/queue contexts; the administrator boundary on a real site; whether the platform exposes an invocation id (the runtime derives one otherwise).
