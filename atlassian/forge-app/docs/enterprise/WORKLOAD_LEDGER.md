# Workload ledger (R69 release gate)

Rules are enforced in code by `src/domain/enterprise/reporting/workloadLedger.ts` and `tests/enterprise_acceptance/workload_ledger.test.ts`:
net workload = tasks eliminated minus tasks introduced; tasks only transferred between roles never count as eliminated; an ESTIMATED figure is a hypothesis and can
never make a feature release-eligible; introducing duplicate data entry, mandatory routine review, unnecessary approval, repeated evidence upload, unnecessary
notification or a redundant remediation task blocks eligibility; a missing or malformed entry is NOT_ASSESSED.

## V2 release gate (R70)

`workloadGateV2` is the release gate; the step-count `workloadGate` above is supplementary and never sufficient. V2 normalises to active human seconds per year (duration x frequency x
period), requires a unique task id and a validated classification (no free text), evidence artefacts that exist in the artefact registry with the same SHA-256 (a self-declared label
is rejected), reproducible benchmark provenance (id, 40-hex commit, method, >= 3 runs), equal-or-improved control coverage, a complete feature inventory (omitted customer features
fail; infrastructure and safety changes are NOT_APPLICABLE only with a stated reason), role-specific transfers that never reduce the total, and separates corrective work for
previously undiscovered deficiencies (needs a finding reference) from workload FirstTry introduces. SYNTHETIC evidence yields SYNTHETIC_ONLY (engineering progress, never a savings claim);
ELIGIBLE needs HOSTED or CUSTOMER evidence; comparative claims need COMPARATIVE evidence. Customers never maintain a ledger (kind CUSTOMER_MAINTAINED_LEDGER blocks).

OPEN: the customer-facing feature inventory is not yet generated from the resolver registry (resolverClassification.ts); until it is, the gate has no complete inventory to reconcile.

## Entries

R76 item 13 recorded SYNTHETIC_ONLY workflow entries (nine customer workflows, active human seconds, first-year and steady-state): see `WORKLOAD_MEASUREMENT_R76.md` and `tests/enterprise_acceptance/workload_measurement_r76.test.ts`. The gate over the real inventory still fails (most customer features have no entry; synthetic evidence can never pass). Nothing is claimable.

No feature has a MEASURED (hosted or customer) entry yet. No workload or financial saving is claimed anywhere in the product or its documentation. Entries are added only with a measured basis
(test world or hosted); estimates may be recorded as hypotheses but never reported as savings.

| Feature | Basis | Net steps per period | Verdict |
|---|---|---|---|
| (none recorded) | n/a | n/a | NOT_ASSESSED |

Measurement units: whole human steps per month, quarter or year; one-time setup counts once in the period it occurs. Roles: administrator, security, developer, auditor,
management, other.
