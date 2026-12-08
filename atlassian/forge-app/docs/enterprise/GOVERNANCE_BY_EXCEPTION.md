# Governance by exception (R71, Task E)

Code: `src/domain/enterprise/exceptions/*` (pure domain + ports; read-only, no egress, no manifest change). Tests: `tests/domain/enterprise/exceptions/governanceByException.test.ts`.

## Reused
`exceptionStatus.effectiveRiskStatus` (expiry, ACCEPTED is not RESOLVED), `drift/driftEngine` (`comparisonOf`, `widenedProjectIds` map NOT_COMPARABLE / WIDENED), `resolvers/findingLifecycle.findingIdentityOf`, `evidenceRef.validateEvidenceRef`, `canonical` hashing, severity vocabulary of `policy/riskRules` (HIGH/MEDIUM/LOW/INFO, plus CRITICAL). Critical class = CRITICAL or HIGH.

## Model
- identityKey = `findingId:projectId` correlates a finding over time. fingerprint = hash(findingId, projectId, material facts); volatile keys (`*At`, `*AtUtc`, `*Utc`, `*Ms`, `*Timestamp`) are dropped, arrays are sets.
- States: NEW, UNCHANGED, WORSENED, IMPROVED, RESOLVED_OBSERVED, RECURRED, EXCEPTION_ACCEPTED, EXCEPTION_EXPIRED_OPEN, NOT_EVALUATED.
- RESOLVED_OBSERVED only when absent from a comparable, COMPLETE-coverage, fresh (30 days, same window as verification) observation whose evaluated scopes include the finding. Otherwise NOT_EVALUATED, with severity and exposure kept. Non-comparable evidence can raise, never lower.
- WORSENED: severity or exposure up, or project access WIDENED per drift; under an active exception it is measured against the baseline at acceptance. Expired/vanished exception with open risk = EXCEPTION_EXPIRED_OPEN (sticky); critical class of it is an escalation.

## Candidate stream (the only input downstream delivery may use)
One candidate per TRANSITION (state or fingerprint change), so an unchanged repeat creates no second review item, task or notification. Always surfaced: WORSENED, EXCEPTION_EXPIRED_OPEN, escalation (every run), NEW/RECURRED/NOT_EVALUATED of a critical-class finding, coverage degradation (incl. first run with unknown coverage). Every suppression is returned with a reason code (`SUPPRESSION_REASONS`) for audit; `assertSuppressionAllowed` throws if a must-surface item is suppressed other than as an identical already-surfaced duplicate. Quiet (counted, not listed): UNCHANGED/IMPROVED non-critical, accepted-not-worse, resolved. Unchanged critical findings are not re-notified but stay listed in the view.

## View
`buildExceptionsView`: actionable items first by fixed rules (escalation, WORSENED, EXCEPTION_EXPIRED_OPEN, critical NEW/RECURRED, other open critical, other NEW/RECURRED, other NOT_EVALUATED; then severity, older first-seen, key). Each item: explanation, changed-since, what the evidence does not cover. Passing controls: a count plus coverage statement; unknown scopes are shown and never counted as passing.

## Operations
Refused: clock regression, duplicate identities, invalid ids/facts, > 50,000 ledger entries or > 20,000 findings per run (never silently dropped). Same runId = idempotent replay (stored candidates returned, stable ids). Optimistic version on save. 20,000 findings x 2 runs ran in well under a second in test.

## Seam (not wired, deliberately)
`recordObservation(store, obs)` is the pump-callable unit. Wiring as a pump step needs a new `SYSTEM_*` capability in `sharedContracts` (and its issue list), a KV-backed `FindingLedgerStore`, and a step in `pumpMaintenance.ts` after step D that builds the Observation from the latest committed run (`assessRisks` findings, drift gate, coverage); that is more than a small change and is left for an owner decision. Not yet decided: retention/pruning of RESOLVED_OBSERVED entries, who sets `escalationRequired`.

## Limits
Synthetic tests only; no measured customer workload evidence. Non-critical NEW/RECURRED findings still produce one candidate each; a flapping finding re-notifies on each recurrence. Quiet items are not interruptions but remain in the ledger.
