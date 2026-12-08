# Remediation list: measurements (R75)

Status: HARNESS numbers only. Hosted Forge resource consumption and invocation duration are UNVERIFIED (no hosted measurement was made).

Defaults under test (PROVISIONAL, owner R75, subject to complete measurement): `LIMITS.LIST_PAGE_SIZE = 8` rows per page, `LIMITS.LIST_DEEP_ITEMS = 2` full discoveries per page, `LIMITS.LIST_VIEW_REQUESTS = 40` Jira requests per view, `LIMITS.LIST_MAX_SCAN = 1000` (the campaign payload maximum), `LIMITS.LIST_RETRY_READS = 2` transient-read retries per view. All are named constants in `src/domain/enterprise/remediationDiscovery/types.ts`.

## Method

`tests/domain/enterprise/remediationDiscovery/listMeasure.test.ts` with `tests/support/enterprise/remediationListWorld.mts`: a real campaign is created and materialised through the campaign service and listed through the real `ft_remDiscover_v1` list handler. Storage is an in-memory double behind counting wrappers (every `get`, every governance write, every `listKeys`); Jira is a counting fake (search, batched search, direct read, project-key read). Counted for the WHOLE invocation, not only the 8 visible rows. Response bytes are the serialized envelope. Wall time is the harness CPU time of one run (no network or storage latency), single run, indicative only.

Real campaigns hold at most 1000 items (campaign payload schema) and a descriptor at most 500 findings, so the 1000-class campaign is 990 items; a 5000-finding campaign cannot exist as a real campaign.

## Results (after: this branch)

| Campaign items | Scenario | Visible rows | Storage reads | Storage writes | Jira search (batched) | Jira direct reads | Response bytes | Wall ms (harness) |
|---|---|---|---|---|---|---|---|---|
| 20 | page 1, nothing linked | 8 | 70 | 0 | 5 (1) | 0 | 10,746 | 13 |
| 20 | page 1, all 8 linked | 8 | 66 | 16 (1) | 0 | 8 | 12,686 | 8 |
| 300 | page 1, nothing linked | 8 | 630 | 0 | 5 (1) | 0 | 10,749 | 38 |
| 300 | page 1, all 8 linked | 8 | 626 | 16 (1) | 0 | 8 | 12,689 | 38 |
| 990 | page 1, nothing linked | 8 | 2,010 | 0 | 5 (1) | 0 | 10,749 | 146 |
| 990 | page 2, nothing linked | 8 | 2,010 | 0 | 5 (1) | 0 | 10,749 | 119 |
| 990 | page 1, all 8 linked | 8 | 2,006 | 16 (1) | 0 | 8 | 12,689 | 115 |
| 5000 | page 1, stubbed index (not a real campaign) | 8 | n/a | n/a | 1 (1) | 0 | 6,916 | 5 |

(1) The first list after rows are linked writes the R74 history anchor once per linked row (2 writes each); later lists write nothing. History reads for the 8 linked rows: 8.

The 5000 row runs the service over a stubbed index of 5000 entries: it reports `truncated: true`, `total: 1000` (the scan cap) and `coverage.complete: false`, and costs one batched search. Storage cost for it is not measured.

### What the numbers say

- Storage reads are about 2 per campaign item (item head plus item record, read once for the cheap index) plus a fixed amount of about 30 for the page (ledger, scope, review item, campaign). The reads grow linearly with the campaign; Jira calls and response size do not (they are bounded by the page).
- `jiraProjectKey` reads (2 per cold page) are the discovery of the 2 deep rows.
- 8 visible rows were NOT evidence that only 8 were processed: all N item records are read to order the list. That is the cost of prioritising before truncation without a persisted index.

## R76: incrementally maintained priority index (this branch)

Design: the campaign service writes one create-only shard per 25 aligned items in `materializeItems` (family `CAMPAIGN_PRIORITY_INDEX`, key `ft:gov:v1:cpx:<campaign id>:<chunk>`: item id, finding id, project id, severity, exposure, reviewability, an integrity hash bound to the campaign id and item-set hash). Item records are immutable in those fields (revisions change only `seq` and `assignment`), so the index cannot go stale. The list reads the shards (one read per 25 items), orders and paginates exactly as before (same key, same cursor), and falls back to the item records for any chunk whose shard is absent, corrupt or for another item set (campaigns created before R76 have no shards: they keep the old cost until recreated). No customer setting. Page rows are always hydrated from the real records.

Same harness, base `5fce6a3b` (before) versus this branch (after), page 1, nothing linked / all 8 linked:

| Campaign items | Storage reads before | after | Wall ms before | after | Response bytes |
|---|---|---|---|---|---|
| 20 | 70 / 58 | 47 / 35 | 31 | 43 | 12,771 (unchanged) |
| 300 | 630 / 618 | 58 / 46 | 88 | 37 | 12,776 (unchanged) |
| 990 | 2,010 / 1,998 | 86 / 74 | 167 | 103 | 12,776 (unchanged) |

Ops: Jira calls and writes are unchanged (5 search incl. 1 batched, 0 writes). Reads at 990 items: 40 shard reads plus a fixed page cost of about 46 (was about 1,980 item reads). Wall times are single-run harness CPU, indicative only; the 20-item figure is noise. The R75 table below is kept as recorded at R75; its history-anchor write counts reflect the R75 code.

## Before (base `e09d1716`, same harness, same scenarios)

| Campaign items | Page 1, nothing linked: storage reads | wall ms | truncated |
|---|---|---|---|
| 20 | 242 | 35 | false |
| 300 | 3,322 | 503 | false |
| 990 | 8,152 | 4,168 | true (only the first 300 items ranked) |

Defect reproduced on base: in a 990-item campaign with one HIGH finding whose item sits at campaign position 700 (all others MEDIUM), page 1 on base starts with `FND_0002`, not the HIGH finding, because the service cut the list to the first 300 items before sorting. On this branch the HIGH finding is the first row (`listR75.test.ts`, "a HIGH finding at position 700"). The evidence schema's severities are HIGH, MEDIUM, LOW, INFO; CRITICAL is accepted by the service ordering but cannot occur from stored evidence today.

The "all 8 linked" scenario is not compared with base: base demotes linked findings to the end of the list, so its page 1 holds different rows.

## UNVERIFIED

- Hosted Forge KVS read latency, invocation duration, memory and cost per list view. The harness storage and Jira have no latency.
- Whether about 2 reads per item (up to about 2,000 per view at the 1000-item maximum) is acceptable on hosted. The reads are issued in chunks of 25 in parallel.
- Whether 8 rows and 2 full discoveries per page are the right defaults (PROVISIONAL).

## How to measure on hosted (owner approval needed for any deployment)

1. On a staging installation, create a campaign of the target size through the product (20, 300, about 1000 items).
2. Open the reviews area and note the time of the first list view. In the Forge developer console (Metrics, Invocations) read the invocation count, duration and errors for `ft_remDiscover_v1`; read storage operation counts for the app for the same window.
3. Compare with the Jira request counts in the app logs (the reader's own request budget caps a view at 40).
4. Repeat for page 2 and for a view with the 8 rows linked. Report min, median and maximum of at least 10 runs per scenario, with the exact commit and the installation size.

## Behaviour under concurrent change (keyset pagination)

The cursor is the sort key of the last row (campaign id, severity rank, exposure, finding id, review item id), never an offset. An item removed between pages disappears. An item inserted that sorts before the cursor is not injected into later pages (a fresh first page shows it). An item whose severity or exposure changed appears where its new key falls: it may repeat a row already seen, or be missed until the next first page. A cursor from another campaign is refused as `CURSOR_STALE`; a malformed cursor as `CURSOR_INVALID`. Linked and resolved findings are not demoted globally (that would need every ledger on every view); the gadget groups each page by section.
