# Retention model (R77 section 3)

Status labels: IMPLEMENTED and LOCALLY_REACHABLE only. Per-run bytes and operations are MEASURED_LOCAL (scale harness, committed in `tests/support/scale/results/capacity_integrated.json`); cadence and option are MODEL inputs; nothing is HOSTED, PRODUCTION or CUSTOMER evidence.

## 1. Five different things that are all called "retention"

| Kind | What it is | Who sets it | Limit(s) | Where it is enforced / stated |
|---|---|---|---|---|
| (a) EVIDENCE | Raw collected evidence: legacy governance snapshots, latest pointers, history index entries, hash-chain entries, dataset chunks and collection checkpoints (inventory and packs are built from them). | Administrator: 90 (default), 180 or 365 days (`ft_evidenceRetention_v1`) | Forge KVS TTL ceiling 365 days (`MAX_KVS_TTL_DAYS`); a longer request is refused | `domain/enterprise/evidenceTtl.ts` holder, read by `infra/retention.ts`, `governance/hashChain.ts`, `storageKeys.ttlFor` (DATASET_CHUNK, RUN_CHECKPOINT only), `runKeys`, `retentionSweep`, `decisionPorts`, `retention.resolveRetentionPolicy` |
| (b) AUDIT_RECORD | The persisted audit trail (AUDIT_EVENT store, R76 AUDIT3). | Administrator: age limit 30-365 days (`ft_auditRetention_v1`) | trimmed at 364 days (one day before the platform ceiling) | `infra/enterprise/auditStore.ts` |
| (c) EVENT_COUNT | A count cap, not a time limit: the audit trail keeps at most 1,000-20,000 events (default 5,000); the legacy snapshot history lists at most `HISTORY_MAX` = 100 collections. | Audit cap: administrator. History index: fixed. | whichever is reached first | auditStore trim; `infra/retention.ts liveHistory` |
| (d) HISTORICAL_COVERAGE | What a point-in-time question ("what did access look like on day X") can truly answer. | Nobody sets it: it is COMPUTED. | min(evidence retention, 365, history-index cap x cadence); certainty lowered by collection gaps, UNKNOWN when cadence or gaps are not known | `domain/enterprise/evidenceRetention.historicalCoverage` |
| (e) PLATFORM_AUDIT_LOG | The Jira audit log kept by Atlassian. Reported as 180 days by administrators (Atlassian Community thread 3281652, `firsttry-private/r59_community_research.md`, COMPINTEL research). DOCUMENTED, not verified by the app, not controlled by FirstTry. | Atlassian | 180 days (reported) | `PLATFORM_JIRA_AUDIT_LOG` statement |

Raw evidence expires BEFORE the manifests that describe it: run manifests, evidence references and governance records live up to 365 days (`retention.ts` MANIFESTS and GOVERNANCE classes). After raw expiry the existing classifier reports `RAW_EXPIRED_UNDER_POLICY` / `HISTORICAL_METADATA_RETAINED`: the app can say a collection happened and what its hash was, but cannot reproduce the raw data. That distinction is part of (d).

## 2. One statement type: `RetentionCoverage`

`src/domain/enterprise/retentionCoverage.ts`. Every UI card, DTO and pack statement about retention is a `RetentionCoverage` {kind, configuredDays, effectiveDays, effectiveIsUpperBound, bindingLimit, basis (MEASURED_LOCAL / COMPUTED / DOCUMENTED_PLATFORM / UNKNOWN), certainty (COMPLETE / PARTIAL / UNKNOWN), truncated, warning, sourceRef}. `claimText` is the only sanctioned wording: an upper bound is "at most", a configured value above the effective one is shown with its binding limit, a gap or unknown cadence says "partial" or "unknown". The gadget composes no retention sentence of its own (checked by test).

## 3. Configurable evidence retention

`ft_evidenceRetention_v1` (administrator only, server-side; class ADMIN, capability DELETE_EVIDENCE, lapse class FREE_FLOOR; MANDATORY-audited `EVIDENCE_RETENTION_CHANGED` for SET only).

| Rule | Behaviour |
|---|---|
| Offered | 90 (default, unchanged), 180, 365 days |
| Longer enterprise request (up to 730) | REFUSED `RETENTION_UNSATISFIABLE` with the computed truthful value (365): the platform cannot store a longer TTL; it is never clipped silently or advertised |
| Reduction | every licence state; nothing to acknowledge; applies to evidence collected from then on; deletes nothing early (use delete / erase) |
| Increase | entitlement (LICENSED or TRIAL) + `acknowledgeProjectedCost` + `acknowledgePrivacy` |
| Unreadable / invalid stored setting | the default 90 is enforced and the setting reported unreadable |
| Storage | control record `ft:gov:v1:ectl:evidret` (never expires; deleted by delete-all; numbers only, no identity) |
| Enforcement | primed once per invocation (60 s cache): legacy resolver wrapper, scheduled pump, consumer, enterprise registry (`deps.beforeInvocation`). Cost: one control-record read per invocation (about 24 per day for the hourly pump) |

Finding: at the default daily cadence the legacy snapshot history lists at most 100 collections, so point-in-time reach is 100 days whatever the option above 100. Raising the TTL to 180 or 365 keeps the raw records (and the chunks the enterprise packs read) longer, but the legacy history list does not reach back further. The card shows this computed reach next to the option.

The audit-trail setting (`ft_auditRetention_v1`) also refuses 366-730 days as `RETENTION_UNSATISFIABLE` with the truthful value, and PREVIEW / SET report `projected` (the effective retention the proposal would really give at the observed rate, `satisfiesTtl` false when the cap decides).

## 4. Measured table (MEASURED_LOCAL per run; MODEL cadence x option)

Per-run figures (committed harness run, one scheduled COMMITTED collection): small 11,401 B / 28 writes / 83 reads; medium 75,470 B / 51 / 127; large 698,129 B / 334 / 764; xl 3,029,024 B / 1,471 / 3,312.

<!-- R77_TABLE_BEGIN -->
| Size | Cadence | Option | Runs kept | Stored at rest (MB) | KVS writes/day | KVS reads/day | Written KB/day | Metering vs 90 d | Point-in-time reach (days) | Binding limit |
|---|---|---|---|---|---|---|---|---|---|---|
| small | daily | 90 d | 90 | 0.98 | 28 | 83 | 11 | NONE | 90 | TTL |
| small | daily | 180 d | 180 | 1.96 | 28 | 83 | 11 | NONE | 100 | HISTORY_INDEX_CAP |
| small | daily | 365 d | 365 | 3.97 | 28 | 83 | 11 | NONE | 100 | HISTORY_INDEX_CAP |
| small | weekly | 90 d | 13 | 0.14 | 4 | 11.9 | 2 | NONE | 90 | TTL |
| small | weekly | 180 d | 26 | 0.28 | 4 | 11.9 | 2 | NONE | 180 | TTL |
| small | weekly | 365 d | 53 | 0.58 | 4 | 11.9 | 2 | NONE | 365 | TTL |
| medium | daily | 90 d | 90 | 6.48 | 51 | 127 | 74 | NONE | 90 | TTL |
| medium | daily | 180 d | 180 | 13.0 | 51 | 127 | 74 | NONE | 100 | HISTORY_INDEX_CAP |
| medium | daily | 365 d | 365 | 26.3 | 51 | 127 | 74 | NONE | 100 | HISTORY_INDEX_CAP |
| medium | weekly | 90 d | 13 | 0.94 | 7.3 | 18.1 | 11 | NONE | 90 | TTL |
| medium | weekly | 180 d | 26 | 1.87 | 7.3 | 18.1 | 11 | NONE | 180 | TTL |
| medium | weekly | 365 d | 53 | 3.81 | 7.3 | 18.1 | 11 | NONE | 365 | TTL |
| large | daily | 90 d | 90 | 59.9 | 334 | 764 | 682 | NONE | 90 | TTL |
| large | daily | 180 d | 180 | 119.8 | 334 | 764 | 682 | NONE | 100 | HISTORY_INDEX_CAP |
| large | daily | 365 d | 365 | 243.0 | 334 | 764 | 682 | NONE | 100 | HISTORY_INDEX_CAP |
| large | weekly | 90 d | 13 | 8.66 | 47.7 | 109.1 | 97 | NONE | 90 | TTL |
| large | weekly | 180 d | 26 | 17.3 | 47.7 | 109.1 | 97 | NONE | 180 | TTL |
| large | weekly | 365 d | 53 | 35.3 | 47.7 | 109.1 | 97 | NONE | 365 | TTL |
| xl | daily | 90 d | 90 | 260.0 | 1471 | 3312 | 2958 | NONE | 90 | TTL |
| xl | daily | 180 d | 180 | 520.0 | 1471 | 3312 | 2958 | NONE | 100 | HISTORY_INDEX_CAP |
| xl | daily | 365 d | 365 | 1054.4 | 1471 | 3312 | 2958 | NONE | 100 | HISTORY_INDEX_CAP |
| xl | weekly | 90 d | 13 | 37.6 | 210.1 | 473.1 | 423 | NONE | 90 | TTL |
| xl | weekly | 180 d | 26 | 75.1 | 210.1 | 473.1 | 423 | NONE | 180 | TTL |
| xl | weekly | 365 d | 53 | 153.1 | 210.1 | 473.1 | 423 | NONE | 365 | TTL |
<!-- R77_TABLE_END -->

Reading: reads and writes per day are identical for 90 / 180 / 365 at a given size and cadence (retention changes how long bytes sit, not how many are written or read), so metering does not change with the option. Storage at rest grows linearly. Forge publishes no stored-GB price (pricing page "Last updated Nov 17, 2026", KVS reads USD 0.055/GB and writes USD 1.090/GB beyond the free 0.1 GB each; storage at rest is not a billed resource: `OPERATING_COST_MEASUREMENTS_R76.md` section 10), and no per-app stored-GB cap was read: UNKNOWN. The xl daily 365-day cell is the largest (about 1.0 GB at rest); a hosted check of any storage limit is open.

## 5. Privacy implications of a longer window

* Raw snapshots hold pseudonymised access data and may contain names typed into project and group names (`r77/proc2_dsr_procedure.md`: "Jira-derived group/project names in snapshots/chunks ... 90 d raw; delete-all"). A longer window keeps them longer, which is why an increase needs a privacy acknowledgement.
* Person erasure and free-text redaction act on records and indices, not on raw snapshots: until a snapshot expires only delete-all removes names from it. The DSR procedure's "90 d raw" statements must be read as "the configured raw window" once a customer raises it (action for the DSR owner).
* A reduction never deletes early; delete-all remains the immediate path.
* Delete-all and per-installation deletion cover the new control record (existing CONTROL_RECORD family; `familyInventoriesR76` unchanged).

## 6. No hard-coded retention claims

`tests/ci/retentionClaimsR77.test.ts` scans the gadget source and the enterprise resolver messages for literal retention claims and requires every customer-visible retention string to come from a computed `RetentionCoverage`. Reconciled in this change: the deletion card sentence "Snapshots are kept for 90 days, with at most 100 in the history" (now points to the computed card); `COMPLIANCE_FACT_SHEET.md` ("no 90-day retention exists in the app", false); `ADMIN_GUIDE.md`. Not reconciled (named, not shipped): `src/procurement/*` (procurement bundle text: 90 days "configurable per tenant", "fixed", contradictory; the module is imported by nothing and unreachable from the manifest; to be rewritten from `RetentionCoverage` before any use) and the unreferenced legacy modules `src/retention/*`, `src/admin/phase6_admin_page.ts`, `src/phase6/snapshot_storage.ts`, `src/entitlements/plan_types.ts` (180/365 by plan; imported only by each other).

## 7. Limitations

* Not applied retroactively: evidence written before a change keeps the TTL it was written with.
* The 100-entry history index and the 365-day platform ceiling are not configurable here.
* Cadence per installation is not read by the card; the table is per documented cadence and the certainty is UNKNOWN until gaps are tracked.
* No hosted proof of TTL behaviour at 180 / 365 days or of any storage limit.
