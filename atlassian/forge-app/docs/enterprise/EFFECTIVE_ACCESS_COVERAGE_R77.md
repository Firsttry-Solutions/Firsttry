# Effective-access coverage and history completeness (R77, XP07 / F03 / F06 / G17)

Scope: state, from evidence that is already stored, which layers of "who can reach what" were evaluated, which were only partly read, which were never collected and which no part of this release reads, and whether retained collections can be compared. It reuses the existing access-intelligence engine (`src/domain/enterprise/access/accessIntelligence.ts`, `src/infra/enterprise/accessIntelService.ts`) and the existing stored datasets. No new Jira read, scope, flag, storage family, manifest entry or write was added. Nothing in Jira is changed.

## What was added

| Piece | File |
|---|---|
| Pure coverage and comparability rules | `src/domain/enterprise/access/accessCoverage.ts` |
| Server-built display | `accessCoverageDisplay` in `src/domain/enterprise/access/display.ts` |
| Read key `ft_getAccessCoverage_v1` (ADMIN, VIEW_EVIDENCE, lapse class EVIDENCE_ACCESS) and export view `COVERAGE` on `ft_exportAccessIntelligence_v1` (FREE_FLOOR) | `src/resolvers/enterprise/modules/accessIntelligence.ts`, `accessCoverage` in `src/infra/enterprise/accessIntelService.ts` |
| Panel mounted by the gadget shell (`ft-access-coverage-mount`) | `src/gadget-ui/src/governance/accessCoveragePanel.ts`, `governance/index.ts` |

## States

A layer is one of EVALUATED, PARTIAL, NOT_COLLECTED, NOT_PERMITTED, NOT_READ, UNREADABLE. Only EVALUATED means the layer's own dataset was complete. None of the others means that nobody has access.

| Layer | Source | Possible states today |
|---|---|---|
| Permission scheme grants per project | newest stored collection | EVALUATED, PARTIAL (projects not evaluated are named as unknown), UNREADABLE, NOT_COLLECTED |
| Project role actors (groups in roles) | newest stored collection | EVALUATED, PARTIAL, NOT_PERMITTED, UNREADABLE, NOT_COLLECTED |
| Number of people per group (counts only) | stored extended dataset `groupMemberCounts` | NOT_COLLECTED (default: the dataset is off and needs scopes this installation does not hold), or the stored dataset state |
| Shared filters and dashboards | live sharing inventory, not stored | NOT_COLLECTED (so no historical answer) |
| Who is in a group, issue-level security, effective access of one person | live read on request only (`ft_getPersonAccess_v1`, `ft_getGroupMembers_v1`, `ft_getIssueSecurityOverview_v1`; see DEEP_ACCESS_R77.md) | NOT_COLLECTED (never stored with a collection) |
| Nested groups, app permissions | no engine | NOT_READ, always |

The overall coverage is COMPLETE only when every layer is EVALUATED. Because the layers no engine reads are always listed, it is PARTIAL (or NOT_AVAILABLE without a collection) in this release.

## History

History is a series of observations at collection times. Two collections are COMPARABLE only when both read every project's grants completely (grant analysis EVALUATED, no project not evaluated, permission datasets COMPLETE). Otherwise the pair is NOT_COMPARABLE with the reason (`FROM_RUN_GRANTS_PARTIAL`, `TO_RUN_GRANTS_PARTIAL`, `FROM_RUN_UNREADABLE`, `TO_RUN_UNREADABLE`); it is never reported as "no change". The overall history state is NONE, SINGLE_OBSERVATION, OBSERVED_SERIES or PARTIAL_HISTORY; it is never continuous. Collections without the permission datasets are counted and disclosed, not used. At most 12 collections are read and at most 12 pairs listed.

## Reachability

No feature flag: default-reachable to Jira administrators in the gadget shell on this branch (read and download). The download is the free floor in every licence state. There is no write. Not integrated into the production tree; hosted behaviour is not verified.

## Tests

`tests/domain/enterprise/access/accessCoverage.test.ts` (rules and negative controls), `tests/domain/enterprise/access/accessCoveragePanel.dom.test.ts` (jsdom states, accessibility, honest copy, READY only on a full answer), `tests/runtime/acceptance/ws_effective_access_coverage_path.test.ts` (install to first result through the real registry: NOT_AVAILABLE, PARTIAL with NOT_READ layers, COMPARABLE pair, a committed collection with two projects' role reads malformed gives PARTIAL grants and a NOT_COMPARABLE pair, export hash-bound, no person data).

## Not covered

Nested groups and app permissions are not read. Group membership, issue-level security and the effective access of one person are read live on request only (DEEP_ACCESS_R77.md) and never stored. Shared filters and dashboards are not part of stored history. Hosted behaviour is not verified.
