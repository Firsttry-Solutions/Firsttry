# Workload ledger (R69 release gate)

Rules are enforced in code by `src/domain/enterprise/reporting/workloadLedger.ts` and `tests/enterprise_acceptance/workload_ledger.test.ts`:
net workload = tasks eliminated minus tasks introduced; tasks only transferred between roles never count as eliminated; an ESTIMATED figure is a hypothesis and can
never make a feature release-eligible; introducing duplicate data entry, mandatory routine review, unnecessary approval, repeated evidence upload, unnecessary
notification or a redundant remediation task blocks eligibility; a missing or malformed entry is NOT_ASSESSED.

## Entries

No feature has a MEASURED entry yet. No workload or financial saving is claimed anywhere in the product or its documentation. Entries are added only with a measured basis
(test world or hosted); estimates may be recorded as hypotheses but never reported as savings.

| Feature | Basis | Net steps per period | Verdict |
|---|---|---|---|
| (none recorded) | n/a | n/a | NOT_ASSESSED |

Measurement units: whole human steps per month, quarter or year; one-time setup counts once in the period it occurs. Roles: administrator, security, developer, auditor,
management, other.
