# Non-production licence validation plan (staging only; NOT executed)

Facts and sources: LICENCE_CONTRACT.md (pages retrieved 2026-12-08). Purpose: prove what the docs leave UNVERIFIED. A simulated licence is NOT a customer payment, not a billing change and not Marketplace evidence.

## Approval needed before execution
Exact owner approval naming: the staging environment, the exact SHA to deploy, the test Jira site (synthetic data only), and the list of `forge install --license` states below. No production deploy, no billing/permission/manifest change, no spend.

## Preconditions
Frozen candidate SHA built to the staging package; `forge lint` zero errors; a dedicated test site with synthetic data; function logging enabled; note that the manifest `licensing.enabled` setting must match what the staging build declares (record it; do not change production).

## Ordered procedure (each step: record CLI output, timestamp, SHA)
1. `forge deploy -e staging` (approved SHA only).
2. For each state S in `active`, `trial`, `inactive`, `standard`, `advanced`: `forge install --non-interactive -e staging -s <test-site> -p Jira --license S` (use `forge install --upgrade` / uninstall-reinstall to change state; record which works for the inactive -> active reactivation step).
3. Baseline: install with NO `--license` option.
4. After each install, in each context run the checks below and capture the logged diagnostic (entitlement state, reason, anomalies, raw key names only, never values with identifiers).

## Contexts and expected outcomes (code expectation; any deviation is a finding)
| State | Resolver (admin) | Scheduled trigger | Queue consumer |
|---|---|---|---|
| no --license | UNLICENSED / LICENSE_UNDEFINED, free floor only | skipped | skipped |
| active | LICENSED, paid allowed | runs | runs |
| trial | TRIAL, paid allowed | runs | runs |
| inactive | UNLICENSED INACTIVE, free floor only | skipped | skipped |
| standard / advanced | whatever `license` contains; record `capabilitySet` value+casing; LICENSED only if `active` true; unrecognised value => UNKNOWN, free only | same | same |
Also capture: whether `context.license` exists at all in staging (docs B/C say no), whether scheduled and consumer contexts carry it, exact capabilitySet strings, date formats, reactivation inactive -> active, free floor (collect, view, export stored, delete evidence) works in every state.

## Evidence to capture
CLI transcripts, sanitised structured logs per context per state, the key-name set of `context.license`, screenshots of resolver responses, a results table against the matrix above, and the final decision on each UNVERIFIED item in LICENCE_CONTRACT.md.

## Safety rules
Staging only; synthetic data; no billing change; no real payment; no `LICENSE_OVERRIDE` shim added to code; uninstall test installs afterwards; if `context.license` is absent everywhere in staging, conclude that staging cannot prove paid-state behaviour and escalate to the owner (production-equivalent proof would then need a separately approved Marketplace-listed test).
