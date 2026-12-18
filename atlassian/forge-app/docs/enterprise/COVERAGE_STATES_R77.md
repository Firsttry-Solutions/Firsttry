# Coverage states (R77: A5 rate-limit state, D3 degraded-coverage reasons, B5 priority index in the health queue)

Branch dev/r77-feat-coverage, from dev/r77-feat-changes 67c7ebd54. Status vocabulary: IMPLEMENTED / LOCALLY_REACHABLE only until CI and hosted proof exist. Every figure about Jira quotas is an ASSUMPTION (the real point cost and hourly cap are not measured here); nothing below claims a quota value.
Read-only over stored evidence. No new scope, no new permission, no Jira call, no new storage key, no new resolver key, default-safe (a missing or unreadable input gives UNKNOWN, never COMPLETE).

## Reuse audit (nothing here is a new engine)
| Need | Reused as is | New |
| --- | --- | --- |
| A5 throttle state | `InstallationControl.quota.stopUntilMs` / `lastStopReason` (quota governor stop, already behind the `WAITING_FOR_QUOTA` indicator and `waitingForQuotaUntilMs`); job `WAITING_QUOTA.resumeAfterMs` (already in `activeJobs`); dataset coverage `reason` (`*_RATE_LIMITED` from `httpFailureCode`); `retryAfterSeconds` handling in `quotaGovernor` | one pure view `rateLimitView` and the `rateLimit` field of `collectionStatusView` |
| D3 reasons | per-dataset `DatasetCoverageRecord.state` + `reason` (coverage ledger; the code strings are produced by `coverage.ts`, `collectionEvaluation.ts`) | one pure classifier `classifyDegradation` (typed code + next step) and the `degradation` field per dataset |
| B5 ordering | `campaigns/priorityIndex.ts` (sealed manifest + verified shards, `parseManifest`, `parseShard`), `LIMITS.LIST_MAX_SCAN`, `healthQueue` fixed rules, `currentCampaign` selection (moved to a shared infra helper, remediation uses it unchanged) | one pure rule `campaignPriorityItems`, one bounded reader, `orderingBasis` disclosure |
| Display | `healthDisplay` / `ReviewDisplay` (render-only) | one extra section |

## A5 acceptance criteria
1. `ft_getCollectionStatus_v1` `view.rateLimit` has state NONE | PAUSED | DEGRADED | UNKNOWN.
2. PAUSED: an installation quota stop (or a job WAITING_QUOTA resume time) is in the future. Fields: `retryAtUtc`, `retryInSeconds`, the stop reason code, the sentence "Paused: Jira rate limit. ... evidence collected so far is incomplete". The window is capped at 24 h for display (a larger stored value is shown as the cap and disclosed as "at least").
3. DEGRADED: no active stop, but a dataset reason names rate limiting or quota (for example `ADMIN_LISTING_RATE_LIMITED`). The retry time is stated as not recorded (`retryAtUtc` null), never invented.
4. In both states `completeness` is NOT_ESTABLISHED and the run is never presented as complete; NONE says nothing about completeness (it is not an all-clear).
5. An expired stop (time passed) gives NONE for the stop; malformed stop value (negative, NaN, non-integer) is ignored (UNKNOWN is not shown without a signal).
6. No holder id, no job id, no lineage, no point counts in the view. Installation isolation: the view is a pure function of one installation's records; a test seeds two installations and shows no cross-read.

## D3 acceptance criteria
1. Each dataset in `view.datasets` carries `degradation`: null when COMPLETE (freshness is separate), otherwise `{ code, nextStep }` with `code` one of NOT_PERMITTED, RATE_LIMITED, TRUNCATED_AT_CAP, DATASET_DISABLED, PLATFORM_ERROR, NOT_YET_COLLECTED, UNKNOWN.
2. Classification is by the stored reason string only, in a fixed order (first match wins): NOT_YET_COLLECTED, RATE_LIMITED, NOT_PERMITTED, DATASET_DISABLED, TRUNCATED_AT_CAP, PLATFORM_ERROR; anything else, and any not-COMPLETE record without a reason, is UNKNOWN. An unrecognised or hostile reason string is never echoed and never invents a code.
3. Every code has a fixed next-step sentence; RATE_LIMITED carries the retry time when the rate-limit view has one.
4. The reason list is a closed set (exported constant), pinned by a test against the next-step table.
5. Never an overclaim: no sentence says "tamper-evident", "complete deletion" or "all clear"; a test scans every produced sentence.

## B5 acceptance criteria
1. `ft_getHealthQueue_v1` reads the priority index of the CURRENT campaign (newest ACTIVE else CLOSING) only when its manifest is valid for the campaign, item set and item count; otherwise one UNKNOWN item says the index is not sealed and no ordering is derived from it (no fallback to item records here: bounded, default-safe).
2. Bounded: at most `LIST_MAX_SCAN` (1000) items, so at most 40 shard reads and 1 manifest read plus the campaign listing (2 pages of 50, as the remediation list); a larger campaign is disclosed as truncated.
3. One queue item per severity band of reviewable items awaiting review: CRITICAL/HIGH -> P1, MEDIUM or UNKNOWN severity -> P2, LOW/INFO -> P3, counts only, ordered after the evidence-gap items and in the same stable sort as the rest of the queue (priority, then rule order). Within the campaign item, the highest exposure rank present is stated.
4. `orderingBasis` is returned and displayed: "fixed rule: priority P1..P3, then rule order; campaign items: severity band, then exposure rank; counts from the sealed priority index; no score".
5. Unknown severity is MEDIUM-banded and labelled UNKNOWN severity (never INFO), as in the existing `healthQueue`.
6. Installation isolation (storage is per installation) and no write of any kind.

## Limitations (stated)
- Rate-limit information comes only from stored control state and coverage reasons; whether Jira throttled an individual call that left no stored reason is UNKNOWN.
- D3 maps reason strings to a typed code; a reason produced by a future collector that matches no rule is UNKNOWN until the table is extended.
- B5 uses the stored ordering facts (severity stamped at item creation, exposure rank); it is an ordering aid, not a risk score.
- No hosted proof; no UI component beyond the generic review display and the status JSON.
