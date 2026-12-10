# Ledger budget: skipped-unlicensed run record, and per-kind record maxima (R66)

Status: IMPLEMENTED and LOCAL_PROVEN for the size limits (`tests/domain/enterprise/integration/ledgerBudget.test.ts`). The cost figures are MODEL results (`r64_economics_model.py` rates), not measurements of a real site.

## Change

The skipped-unlicensed `SCHEDULE_RUN` run-ledger record (one per UTC day per unlicensed installation, idempotent by day) has an **engineering budget of 512 UTF-8 bytes** for the whole serialized record (was 300). Lane 5 measured the Lane 1 envelope at 391 bytes, so 300 was unreachable without a second record format; 512 leaves 121 bytes of headroom and keeps one record format. The budget is enforced by the record validator (`RECORD_EXCEEDS_KIND_BUDGET`), on create and on read.

Every record kind also has a maximum serialized size (`RECORD_MAX_BYTES`): SCHEDULE_RUN 4 KiB, POLICY_EVAL 64 KiB, CAMPAIGN 128 KiB, REVIEW_ITEM 32 KiB, DECISION 16 KiB, APPROVAL 8 KiB, EXCEPTION 16 KiB, REMEDIATION 32 KiB, VERIFICATION 32 KiB. These are ceilings sized from the lane payload shapes (ASSUMPTION), all below the 240 KiB value limit; a test proves a record of exactly the maximum is accepted and one byte more is refused, for every kind.

## Economic impact (MODEL)

Rates from `r64_economics_model.py`: KVS writes USD 1.09 per GB, free allowance 0.1 GB per app per month (pooled across installations). Scheduled collection runs only for licensed installations; this record is written only when a scheduled slot finds the licence inactive.

| Per unlicensed install | 300 B (old target) | 391 B (measured envelope) | 512 B (new budget) |
|---|---|---|---|
| bytes per day | 300 | 391 | 512 |
| bytes per month (30 d) | 9,000 | 11,730 | 15,360 |
| bytes per year | 109,500 | 142,715 | 186,880 |
| write units per day (KVS counts 10 KB units; 1 write operation per day, one unit) | 1 | 1 | 1 |

The increase from 300 to 512 bytes is 212 bytes per day per install, 77,380 bytes per year. Write units are unchanged (the record is far below one 10 KB unit; the Forge limit is per minute, 4,000 units).

Fleet view at 512 bytes (bytes per month = installs x 15,360; write units per day = installs):

| Unlicensed installs | write units per day | GB per month | USD per month before the free 0.1 GB | USD per month after the free 0.1 GB |
|---|---|---|---|---|
| 100 | 100 | 0.00143 | 0.0016 | 0.0000 |
| 1,000 | 1,000 | 0.01431 | 0.0156 | 0.0000 |
| 10,000 | 10,000 | 0.14305 | 0.1559 | 0.0469 |
| 50,000 | 50,000 | 0.71526 | 0.7796 | 0.6706 |

Conclusion: the budget increase is economically immaterial (under USD 1 per month at 50,000 unlicensed installs, before other storage). The 391 to 512 difference moves the 10,000-install row from USD 0.0101 to 0.0469 after the free allowance.

Worst case, UNVERIFIED: the hourly pump safety net may attempt the same create 24 attempts per day. The idempotency key makes every attempt after the first a rejected create-only write; whether Forge bills a rejected `FAIL_IF_EXISTS` write is not documented in the sources reached. If it did, the figures above multiply by 24 (1,000 installs: 24,000 write units per day, 0.343 GB per month; 10,000 installs: 3.43 GB per month, about USD 3.63 per month after the free allowance). Still immaterial, but not measured.

## Not done

- No record format other than the existing Lane 1 envelope was introduced; no compact skip marker.
- The size of Lane 3/4 payload shapes was not measured against the per-kind maxima beyond the existing lane tests (they all pass); a real tenant may need larger CAMPAIGN scopes, which would be a conscious constant change.
