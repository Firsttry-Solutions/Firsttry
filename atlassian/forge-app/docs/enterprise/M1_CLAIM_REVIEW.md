# M1 claim-level review of the 78 CI-supported rows (record, not a register)

Scope: the 78 rows of TRACEABILITY_139_ROWS.md whose cited test files all passed in exact-SHA CI run 50445592416 (tested tree: candidate `396d695162824a06a6f62af3bbeabc4842b961cd`, NOT any successor). Method: (1) structural check of every cited file (exists, contains assertions, no weak-only assertions, no skip that actually skips); (2) per-row comparison of the requirement text with the cited tests' titles and a keyword probe of the cited files; 8 rows were additionally read at title level in detail. This is a bounded review, NOT a proof that every acceptance criterion is asserted. The 139-row matrix and the 183-row reachability matrix stay distinct; no row state was changed by this review.

## Rows to qualify (CI evidence covers only the part shown; the unshown part stays UNVERIFIED, not failed)
| Row | Qualification |
|---|---|
| F01 | cited test shows the legacy storage package is absent; the exact scope list is pinned elsewhere (P11/X12), not asserted by F01's own test |
| F03 | finding catalogue breadth (anonymous / any-logged-in / direct-user) not demonstrated by the cited file |
| F10 | single-file/offline and integrity are covered by the verifier tests; "regenerates CSVs byte-for-byte" is not evidenced by cited titles |
| F08 | hash chain and tamper cases covered; "create-only append / atomic commit" not found in the cited file (lives in the publication tests) |
| C09 | search-bounded accounts: the repeated-page case is covered; "archived/deleted projects explicitly not covered" not found in cited tests |
| C14 | preflight/customer guidance: server-built guidance covered; the Browse Projects wording not asserted |
| G14 | control-policy versioning covered; cadence/tolerance evaluation not found in cited titles |
| S02 | asApp-only and readable-layer behaviour covered in the harness; `NO_ADMIN_CONTEXT` wording not asserted |
| L18 | app identity (development vs production listing ids) is a documented fact enforced by the variant guard; no cited unit test asserts the production listing id |
| X14 | dependency/supply-chain hygiene is a CI/gate property (npm audit, secret scan, workflows), not a unit assertion |
| X07 / X08 | "every" meaningful mutation / no silent mutation: sampled mutations are covered, exhaustiveness is not proven |
| X06 | compare-and-set is covered for the sampled governed records only |
| S10 / P04 | local-simulated capacity and size evidence; hosted 5 MB limit and real large-site size UNMEASURED |
| P09 | negative property (no vendor-held signing key) is a design/inspection claim; tests prove integrity behaviour only |
| G05 | `SINGLE_ADMIN` policy appears in one cited test only |
| X01 | per-record identifiers covered; unkeyed page digests were not scanned before G1 (closed locally by G1, hosted UNVERIFIED) |
| F11 / F12 / F13 / F14 / S01 | unit/harness evidence; hosted deletion, hosted TTL expiry, hosted dashboard presentation (D15) and hosted scheduling remain UNVERIFIED |

All other rows: cited tests are consistent with the requirement text at title level; this is not a claim of full acceptance-criterion coverage. Preserved unchanged: the six evidence exceptions (C02, C13, D07, S11, G11, P07), the 25 rows without cited tests, the actually skipped scale tests, all partial and blocked rows, and all original acceptance criteria.
