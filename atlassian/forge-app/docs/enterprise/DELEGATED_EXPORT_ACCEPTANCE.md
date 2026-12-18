# Delegated (non-administrator) evidence export: acceptance criteria and status (R76)

Production default: ADMINISTRATOR-ONLY. `EXPORT_DELEGATION_ENABLED = false` (`src/domain/enterprise/reporting/exportDelegation.ts`); registry class for `ft_exportOpen_v1` / `ft_exportPage_v1` stays ADMIN.
With the flag off, `assembleHistoryInput` denies any non-administrator exporter even if a central decision allowed EXPORT_EVIDENCE. Scope of this slice: the remediation-history section.

| # | Criterion | Status | Evidence (tests/domain/enterprise/reporting/delegatedExport.test.ts) |
|---|---|---|---|
| 1 | Role matrix: admin unchanged; AUDITOR-delegated allowed; no role / VIEW_EVIDENCE-only denied with nothing read | PASS (unit) | role matrix |
| 2 | Flag off => denied | PASS | "delegation switched OFF" |
| 3 | Authority revalidated at every open/page (revoked mid-export denied; project visibility revoked or failing -> absent) | PASS (assembler re-decides per call; module re-runs exportAuth per call) | role matrix |
| 4 | Issue-level security: an event appears only if THIS viewer freshly may read its issue (`canReadIssue`, asUser); project visibility alone insufficient; failures/budget fail closed | PASS | issue-level security |
| 5 | No existence leak: unreadable events absent, sequences renumbered pack-locally, ordinals without holes, counts = shown events | PASS | issue-level security |
| 6 | Restricted counts neutral: all gaps `null` (UNKNOWN), constant shape; no source count/set ref, no head ref, no observation hash | PASS | restricted counts |
| 7 | Integrity-checkable offline (internal consistency, not authenticity: the extract is unsigned unless a signing key is configured, which no released version does): own `contentSha256`; verifier (and library) refuse a PROJECT_SCOPED subset that reveals a count/head ref/observation hash or lacks issue ids; undeclared audience refused; tamper fails | PASS | subset verifiable |
| 8 | Size within pack limits | PASS (150 events) | size |
| 9 | Registry/shared-contract delegation: EXPORT_EVIDENCE carried by AUDITOR in `DELEGATED_CAPABILITY_ROLE` + authContext + registry class that admits a delegate for the two export keys | OPEN (not done: changes production authorisation for every consumer of the table; owner approval) | n/a |
| 10 | The REST OF THE PACK (evidence datasets, decisions, remediation, verification lists) viewer-gated: only the history section is gated here; `packRecordRefs` and the pack lists are not issue-filtered | OPEN (blocker for enabling) | n/a |
| 11 | `canReadIssue` bound to the real viewer-authorised Jira read (`api.asUser`) in production wiring | OPEN | n/a |
| 12 | Hosted proof of issue-level security semantics (an issue restricted by issue security / permission scheme) | OPEN | n/a |
| 13 | Audit event records audience class on delegated exports | OPEN | n/a |

Do not set `EXPORT_DELEGATION_ENABLED = true` until 9-13 are PASS and the owner approves.
