# Silent-failure triage (R77 SILENT)

Machine-readable register: `SILENT_FAILURE_TRIAGE_R77.json` (one entry per scanner finding; evidence per entry). Scanner rules (`tools/audit/v3_1/lib/catch_scan.mjs`) are unchanged. The shrink-only baseline is not acceptance: it is cross-checked against this register by `tests/audit_scanner/silent_failure_full_scope_r77.test.ts`.

Counts (200 original findings, 88 files; 108 manifest-reachable) plus 1 finding introduced by the shared integrity helper:

| class | reachable | not reachable | total |
|---|---|---|---|
| CONFIRMED_DEFECT | 27 (15 fixed, 12 open) | 16 (open) | 43 |
| INTENTIONAL_DOCUMENTED | 26 | 41 | 67 |
| FALSE_POSITIVE | 56 | 35 | 91 |

Fixed (focused failing test first, one commit per class): C1 restore/reset/verify checks fail closed (1c03006b5), C2 integrity hash never a placeholder (e388df58e), C3 installation id never regenerated over an unreadable one (7bcc04cbd), C4 run listing / idempotency guard (998adaba8).

Open confirmed defects are listed with `status: OPEN_NOT_FIXED` in the JSON. The highest-priority open items are R072 (deps.ts:125) and R077 (identityWiring.ts:18): attribution/identity wiring failures silently fall back to the legacy non-erasable person-reference form; R099/R102/R103 (phase6 listings return empty on failure); U014 and U076 (not reachable: drift baseline reset, ring-buffer overwrite).

Separate observation (not a scanner finding): `computeSnapshotIntegrityHash` uses `JSON.stringify(x, Object.keys(x).sort())`, an array replacer that also filters nested keys, so nested `data` fields other than those named like the four top-level keys are not covered by the hash.
