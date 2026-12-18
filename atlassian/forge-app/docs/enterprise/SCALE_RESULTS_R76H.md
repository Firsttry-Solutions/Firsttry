# R76h scale results: the administrator view of the exception ledger (SCALE agent, 2026-12-09)

Evidence class: **MEASURED_LOCAL** (FakeKvs, virtual clock, injected evidence descriptor, synthetic Jira). Not hosted, not production, not customer. "Virtual ms" is the harness clock (20 ms per KVS operation, an ASSUMPTION in `platformLimits.ts`), not Forge runtime time. Wall times are this machine (shared host, node 22, vitest) and vary with load. Baseline `integration/r76g` 6ec76d9e. Artifact: `tests/support/scale/results/ledger_view_r76h.json` (test `34_ledger_view_scale_r76h`, sizes above 999 with `FT_SCALE_FULL=1`).

## 1. Which layer failed (reproduced, isolated)
`33_operating_cost_ledger` reported `RESPONSE_TOO_LARGE` for the "administrator view read" at 19,998 / 20,001 findings. The test calls the library reader `readExceptionsView` directly as a 25 s UI invocation. Measured:

| Candidate layer | Evidence | Verdict |
|---|---|---|
| KVS value size (240 KiB) | largest stored value 75,434 B (a ledger bucket; budget 192 KiB) | NOT the limit |
| Number of KVS reads / time | 259 reads, 11.8 MB read, 5,180 virtual ms of the 25,000 ms limit | NOT the limit |
| Resolver response limit as modelled by the harness (`frontendResponseBytes` = 5,000,000, label ASSUMPTION: "5 MB", decimal assumed) | the returned DTO is **13,545,965 B at 19,998 findings** (677 B per item x every actionable item in `ExceptionsView.actionable`) | **THE LIMIT** |
| Aggregation | one DTO built from ALL actionable buckets; size grows linearly with the ledger | the cause |

The same DTO would exceed 5,000,000 B above about 7,400 findings (measured: 5,001 findings 3,387,995 B COMPLETED; 9,999 findings 6,773,307 B RESPONSE_TOO_LARGE). The hosted response limit itself is NOT measured here.

The shipped resolver `ft_getExceptionsView_v1` already truncated to 200 items (137,051 B), so it did not fail, but at 19,998 findings (pre-fix, measured in this agent): 518 KVS reads, 22.8 MB read, 10,360 virtual ms (it read every actionable bucket twice: view + delivery outputs), and `notShown` = 19,798 findings that **could not be retrieved at all** (no paging). That is an evidence-access gap, not only a size problem.

## 2. Fix (IMPLEMENTED, LOCALLY_REACHABLE; no new resolver key, manifest and scopes unchanged)
* `ledgerStore.readExceptionsHeadline`: one scan; summary counts (actionable, escalated, by group / severity / state / finding type, top 20 projects, number of other projects), the top 200 items in the fixed priority order (a bounded selection, the full list is never held), delivery state read only for those items.
* `ledgerStore.readExceptionsPage`: complete detail, cursor-paged, limit 1..200 (default 100), stable order (bucket ascending, identityKey ascending), `scope` ACTIONABLE or ALL (ALL includes the quiet entries), server-side filter (severity, state, findingId, projectId, escalation). The cursor is opaque, strictly validated, bound to scope + filter and **pins the committed ledger version**: a newer ledger gives `SNAPSHOT_CHANGED` (both versions named), never a mixed page set. At most 24 buckets are read per call (an empty page with a next cursor is valid); `complete` is true only after the last bucket.
* `ft_getExceptionsView_v1`: payload `{}` = headline (+ `summary`, `snapshot`, `paging`), payload `{page:{cursor?,limit?,scope?,filter?}}` = one page. Same key, classification and authorisation (ADMIN, VIEW_EVIDENCE, free floor). All fields validated; unknown fields refused. A KVS rate limit now returns `RATE_LIMITED` with a retry hint instead of `LEDGER_UNAVAILABLE`.
* Gadget: `GovernanceExceptionsPanel` shows the summary counts and a "Show every open item" control (severity filter, cursor paging, "N shown / all shown", changed-snapshot and failure messages). Render-only; DOM tests in `governanceSections.dom.test.ts`.
* Defect found on the way and fixed in the new readers: for a ledger at version 0 (never written) `readCurrent` returns an empty manifest, so the old reader would have shown a COMPLETE all-clear; the new readers return NO_LEDGER (`available:false`). The old reader is unchanged (the pump uses it; it is not a response).
* Export stays complete and separate (pack v5 paged export paths untouched).

## 3. Measurements (resolver level, one row per size; findings = 3 x projects)
Old = `readExceptionsView` as the 25 s UI response (negative control, still present in the test). Headline = `ft_getExceptionsView_v1 {}`. Detail = the complete walk, 100 items per page, 1 s virtual pause between pages.

| Findings (ledger entries) | Old reader | Headline: bytes / virtual ms / KVS reads / MB read | Detail: pages / max page bytes / reads / MB read / max page ms | Items returned (dups) | Local wall s |
|---|---|---|---|---|---|
| 999 (999) | COMPLETED 677,305 B | 145,627 / 8,020 / 401 / 1.1 | 11 / 72,841 / 543 / 2.0 / 1,020 | 999 (0) | 0.4 |
| 5,001 (5,001) | COMPLETED 3,387,995 B | 145,642 / 8,120 / 406 / 4.7 | 51 / 72,893 / 765 / 10.8 / 380 | 5,001 (0) | 1.1 |
| 9,999 (9,999) | **RESPONSE_TOO_LARGE** 6,773,307 B | 145,642 / 8,120 / 406 / 9.2 | 100 / 72,933 / 1,010 / 23.5 / 260 | 9,999 (0) | 2.3 |
| 19,998 (19,998) | **RESPONSE_TOO_LARGE** 13,545,965 B | 145,649 / 8,120 / 406 / 18.1 | 200 / 73,112 / 1,510 / 55.7 / 180 | 19,998 (0) | 4.6 |
| 20,001 (20,000, PARTIAL, FINDINGS_TRUNCATED:1) | **RESPONSE_TOO_LARGE** 14,347,395 B | 153,728 / 8,120 / 406 / 18.1 | 200 / 77,112 / 1,510 / 55.7 / 180 | 20,000 (0) | 4.6 |
| 50,001 (20,000, PARTIAL, FINDINGS_TRUNCATED:30001) | **RESPONSE_TOO_LARGE** 14,377,393 B | 154,492 / 8,120 / 406 / 18.1 | 200 / 77,134 / 1,510 / 55.6 / 180 | 20,000 (0) | 8.5 |
| 89,997 (20,000, PARTIAL, FINDINGS_TRUNCATED:69997) | **RESPONSE_TOO_LARGE** 14,340,730 B | 154,441 / 8,120 / 406 / 18.1 | 200 / 76,750 / 1,510 / 55.5 / 180 | 20,000 (0) | 13.9 |
| 100,002 (0, coverage UNKNOWN) | COMPLETED 881 B (empty) | 1,457 / 60 / 3 / 0.0 | 1 / 336 / 3 / 0.0 / 60 | 0 | 0.6 |

Every row: pumps to converge 5 (2 at 100,002); detail pages all `COMPLETED/OK`, one snapshot version, no duplicates, items returned = ledger entries (asserted); the per-severity filtered walk returns exactly the summary count; headline and page responses are under 5 % of the modelled limit and do not grow with the ledger (the headline is capped at 200 items, a page at 200 items). A walk of 200 pages at 20,000 entries reads 55.7 MB in total.

## 4. Limits of the claims (read before quoting)
* **No finding is omitted from the evidence the view can return, but the LEDGER keeps at most 20,000 entries** (`MAX_LEDGER_ENTRIES`, degraded mode, disclosed as PARTIAL `FINDINGS_TRUNCATED:<n>`). The 50,001 and 89,997 rows return 20,000 entries and say how many findings were left out; they do NOT prove 50k or 90k findings are individually retrievable. Retrieval of the omitted findings is not supported by the ledger.
* **100,002 findings cannot be evaluated at all**: 33,334 projects exceed `MAX_SUBSET_PROJECTS` (30,000), no rule is evaluated, the ledger records coverage UNKNOWN with no entries (honest, not an all-clear). A product limit, not caused by the view; not changed here. 89,997 findings (29,999 projects) is the largest size reachable through the real pipeline.
* The headline still reads every actionable bucket (O(buckets)): 259 buckets plus delivery pages, 18.1 MB read at 20k, which is about 1,770 of the modelled 4,000 KVS read units per minute (bytes / 10 KiB, lower bound). A third reload within one minute at that size is refused with `RATE_LIMITED` (modelled); an unpaced walk is refused after about 124 pages (measured 124-125 pages, then recovers after waiting). A per-run summary persisted by the pump would remove this (not built: pump/manifest change).
* Pages are consistent for one snapshot only; if the evaluation commits a newer ledger while someone pages, the viewer is told and restarts (no continuation of the old snapshot).
* Harness only: no hosted Forge latency, response limit, memory, KVS throttling or eventual consistency is measured. The 5,000,000 B limit and 4,000 reads/min are the harness model (`platformLimits.ts`). No hosted or customer scale claim.

## 5. Legacy single-invocation review and the `19 xl` PARTIAL (investigated, no change)
* **Legacy `RUN_ACCESS_REVIEW` at "large"** (killed at 25 s, no snapshot): reproduced with phase timing. The kill happens inside the **user enumeration**, which pages `users/search` sequentially at 171 virtual ms per call: 144 pages (14,384 points) consume the whole 25,000 ms before projects or grants start (`GRANTS_DEADLINE_MS` = 18 s only governs the later grants phase). The scan is deliberately fail-closed (no partial account list reported as complete); the gadget starts large sites through `ft_startCollectionJob_v1`, which completes the same tenant (222.7 s async invocation in `operating_cost_workflows.json`). **Expected degradation of a legacy path, not a defect; no change.** Its user-facing error text is the generic `PHASE1_FAILED / UNSPECIFIED_FAILURE` (a wording gap, not changed).
* **`19 xl` PARTIAL (`projectRoles` FAILED DEADLINE_RESERVE)**: arithmetic from the committed artifact: 497,251 Jira points needed, hourly cap 3,000 points (ASSUMPTION in `policy.ts`) = 165.8 h; the job may live 7 days (168 h) and wraps up 3 h before (`fullWrapUpReserveMs`) = 165 h. The collection runs out of modelled budget 0.5 % short, closes the unfinished dataset as FAILED(DEADLINE_RESERVE) and commits the four sealed datasets as PARTIAL, as designed. **Expected degradation under the modelled cap, not a defect; no change.** It would complete with a higher hourly budget or a lower per-project point cost; neither is changed without owner direction.

## 6. Tests (negative control = fail on the old behaviour)
* `tests/domain/enterprise/exceptions/ledgerPaging.test.ts` (8): old reader RESPONSE_TOO_LARGE at 10,000 vs headline/page COMPLETED under 400 kB; headline equals the head of the full priority order and the summary equals a recount; pages cover every entry exactly once in stable order (ALL and ACTIONABLE, bucket boundaries); filters; SNAPSHOT_CHANGED; hostile cursors; NO_LEDGER (old reader: COMPLETE all-clear).
* `tests/runtime/acceptance/34_ledger_view_scale_r76h.test.ts` (10): the table above through the real registry, artifact comparison, hostile page requests refused, one-item page walk.
* `tests/domain/enterprise/governanceSections.dom.test.ts` (+3): summary, paging, filter restart, snapshot change, failure, hostile text.
* `33_operating_cost_ledger` still passes with its committed artifact (helpers moved to `tests/support/scale/ledgerWorkload.mts`).
