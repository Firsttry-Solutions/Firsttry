# Offline evidence pack verifier: what it verifies and what it does not

`verify.mjs` (source: `tools/verify_evidence_pack.mjs`, embedded in every pack) is a single Node 18+ file without dependencies. It verifies **integrity and internal
consistency**. It does not prove authorship, authenticity, origin or any regulatory status unless the pack is format 6 and carries a valid coverage signature checked against a key fingerprint you obtained independently (see Authenticity states below). A pack that is unsigned (every format before 6, and a format 6 pack whose signature file says UNSIGNED) proves nothing about origin, and anyone able to rebuild every file can produce a
self-consistent pack. A verifier copy inside a pack cannot vouch for itself; use a copy obtained independently of the pack when the pack is not trusted.

```
node verify.mjs <evidence-pack.zip>            exit 0 INTEGRITY_VERIFIED, 1 VERIFICATION_FAILED, 2 usage error
node verify.mjs --json <evidence-pack.zip>     the same result as JSON: result, ok, failures, formatVersion, integrityClaim, authenticityAssessed, fields, statuses
```

A successful run prints the **verified fields** (recomputed by that run) and the **not verified fields** (nothing is claimed for them). A failed run prints failures
only and claims nothing (`fields` and `statuses` are `null` in the JSON).

## Verified fields (first format that has them)

| id | from | what is recomputed |
|---|---|---|
| ARCHIVE_STRUCTURE | 2 | ZIP container: names, entry count and size limits, CRC-32 and sizes, no overlapping, encrypted, zip64 or unsupported-method entries, local header name equals central directory name |
| FILE_SET_AND_HASHES | 2 | exact file set; size and SHA-256 of every file listed in `manifest.json` |
| EVIDENCE_SCHEMA_AND_HASH | 2 | `evidence.json` shape, totals, canonical SHA-256 |
| REPORT_BINDING | 2 | `report.pdf` states the evidence hash and the account and project figures (only those statements) |
| CSV_REGENERATION | 3 | findings CSV files regenerated from `evidence.json`, byte for byte |
| COVERAGE_CONSISTENCY | 4 | `coverage.csv` regenerated; overall state is the least favourable dataset state; incomplete coverage disclosed |
| ENTERPRISE_SECTION_HASH | 5 | `enterprise.json` canonical hash; manifest fields; integrity metadata claims integrity only |
| DATASET_HASHES | 5 | chunk hashes, dataset hash, dataset manifest hash, counts and sizes |
| RUN_CONTENT_HASH | 5 | run content hash from the dataset hashes |
| RECORD_HASHES_AND_LINEAGE | 5 | record ids, content hashes, ordering, supersedes pointers (no forks, duplicates, time regression) |
| SIGNOFF_REFERENCES | 5 | approval target `{kind, recordId, contentHash}` exists in the pack decisions with the same hash, same review item, not later than the approval; campaign targets named in the review scope; independence flag consistent with outcome, separation and pack-local actor labels |
| LEDGER_REFERENCES | 5 | exception decision/approval, remediation decision/verification, verification remediation/prior references resolve with matching hashes; an exception's approval covers its decision and is an approval; renewals supersede the renewed exception |
| LEDGER_SEQUENCE_CONTINUITY | 5 | per review item: decision and remediation sequence numbers 1..k without gaps or duplicates, each superseding the previous; one root per item and kind; no pointer into another item; no loops |
| POLICY_VERSION_HASHES | 5 | policy version content hashes and previous-version links |
| AUDIT_EXCERPT_DIGEST | 5 | excerpt count, digest, order; truncation marked |
| REQUIRED_LIMITATIONS_PRESENT | 5 | the coverage limitations the evidence requires are present with text |
| REMEDIATION_HISTORY_SUBSET | 5 | only when the pack carries remediationHistory (R75): declared redacted subset, own digest, typed gap counts, counts, order and pack references |
| CHAIN_ENTRY_RECOMPUTED | 5 | only when the pack records the anchor entry (below) |

Failure codes for the format 5 checks: `SIGNOFF_TARGET_MALFORMED`, `SIGNOFF_TARGET_NOT_IN_PACK`, `SIGNOFF_TARGET_HASH_MISMATCH`, `SIGNOFF_ITEM_MISMATCH`,
`SIGNOFF_BEFORE_TARGET`, `SIGNOFF_SEPARATION_CONTRADICTED`, `SIGNOFF_FLAGS_INCONSISTENT`, `LEDGER_REF_MALFORMED`, `LEDGER_REF_NOT_IN_PACK`, `LEDGER_REF_HASH_MISMATCH`,
`EXCEPTION_APPROVAL_NOT_APPROVED`, `EXCEPTION_APPROVAL_DOES_NOT_COVER_DECISION`, `EXCEPTION_RENEWAL_NOT_SUPERSEDING`, `EXCEPTION_REVOKE_WITHOUT_SUPERSEDES`,
`LEDGER_SEQUENCE_MALFORMED`, `LEDGER_SEQUENCE_DUPLICATE`, `LEDGER_SEQUENCE_ORDER`, `LEDGER_SEQUENCE_GAP`, `LEDGER_SEQUENCE_LINK`, `LEDGER_MULTIPLE_ROOTS`,
`LEDGER_LINEAGE_CROSS_ITEM`, `LEDGER_LINEAGE_CYCLE`, `CHAIN_LINK_MISMATCH`, `CHAIN_ANCHOR_INVALID`, `CHAIN_ANCHOR_MISMATCH`.

## Not verified fields

| id | why |
|---|---|
| AUTHORSHIP_AND_ORIGIN | the text depends on the authenticity state (see Authenticity states): unsigned packs say that nobody is attested; a pack with a valid coverage signature says only that the holder of the signing key signed the coverage manifest |
| JIRA_STATE | the evidence is not compared with Jira, including coverage states as recorded by the producer |
| VERIFIER_SELF | the `verify.mjs` in the pack is hash-listed only |
| REPORT_AND_README_TEXT | `report.pdf` beyond the bound statements and `README.txt` are hash-listed only |
| REGULATORY_STATUS | verification is not a certification of any kind |
| COMPLETENESS_ASSERTED_BY_PRODUCER | formats 2 and 3 only: completeness flags were asserted, never verified |
| RECORD_SET_COMPLETENESS | records can be missing without any hash disagreeing (a sequence gap or dangling pointer shows some omissions, not all) |
| ACTOR_IDENTITY_AND_ENTITLEMENT | actors are pack-local labels; separation flags are product flags |
| RECORD_PAYLOAD_SEMANTICS | request fingerprints, evidence references (snapshots are not in the pack), policy references, justification text, outcome validity |
| POLICY_RULE_EVALUATION | only policy version hashes and links are recomputed |
| AUDIT_EXCERPT_COMPLETENESS_AND_ORIGIN | only the excerpt's own digest, count and order are recomputed |
| REMEDIATION_HISTORY_COMPLETENESS | only when remediationHistory is present: that it shows every remediation event that exists; it is a subset, omissions are only counted |
| DATASET_CONTENT_ACCURACY | only chunk hashes, counts and sizes are recomputed |
| CHAIN_LINK_ENTRY, CHAIN_HISTORY | see below |
| DRIFT | see below |
| CAMPAIGN_SIGNOFF_TARGET_CONTENT | listed when a campaign sign-off is present: the campaign record is not in the pack |

### Chain link

`enterprise.json.chainLink` is always compared with the run content hash. Statuses: `CHAIN_NOT_RECOMPUTED_IN_PACK` (no link recorded), `ANCHOR_NOT_IN_PACK` (a link is
recorded, the chain entry is not), `ANCHOR_ENTRY_RECOMPUTED` (the pack records `chainAnchor {chainIndex, previousHash, snapshotPayload, snapshotHash, chainHash}`:
`snapshotHash = sha256(canonical(snapshotPayload))`, `chainHash = sha256(canonical({previousHash, snapshotPayload}))`, index and hash equal the link,
`snapshotPayload.runContentSha256` equals the run content hash). Earlier chain entries are never in a pack: `CHAIN_HISTORY` stays not verified.

### Drift

A drift result cites two evidence descriptors by hash. Recomputing it needs both descriptors in the pack and the drift engine. A pack holds the descriptor of its own run
only and the verifier does not embed the drift engine, so drift is always `NOT_RECOMPUTABLE` with a reason: `NO_DRIFT_RESULT_IN_PACK`, `DRIFT_DESCRIPTOR_NOT_IN_PACK`,
`DRIFT_ENGINE_NOT_EMBEDDED` (or `DRIFT_RESULT_MALFORMED`, which also fails the run). Drift is never listed as verified.

## ZIP hardening (all formats)

Limits (constants `ZIP_LIMITS` in the verifier): `MAX_ENTRIES` 5100 (a format 5 pack holds at most 5 x 1001 + 10 = 5015 entries), `MAX_ENTRY_BYTES` 256 MiB,
`MAX_TOTAL_BYTES` 1.5 GiB (sum of declared uncompressed sizes; an export holds at most 400 pages of 3.4 MB), `MAX_NAME_BYTES` 255.

| code | refused |
|---|---|
| TOO_MANY_ENTRIES, ENTRY_TOO_LARGE, ARCHIVE_TOO_LARGE | above the limits, judged from the central directory before any data is read |
| ENTRY_EXPANDS_BEYOND_DECLARED_SIZE | a deflate stream that expands past its declared size (inflation is cut off) |
| UNSAFE_PATH | absolute path, drive letter, backslash, NUL or control character, `.` or `..` segment, empty segment, directory entry, empty or over-long name, invalid UTF-8 |
| DUPLICATE_ENTRY, DUPLICATE_ENTRY_CASE_INSENSITIVE | the same name twice, also differing only in case; the first entry is never replaced |
| ENTRY_OVERLAP, ENTRY_OUT_OF_RANGE | data ranges that overlap or reach outside the data region before the central directory |
| ENCRYPTED_ENTRY | general-purpose bit 0, 6 or 13 |
| ZIP64_UNSUPPORTED, ZIP_MULTIDISK_UNSUPPORTED, UNSUPPORTED_COMPRESSION_METHOD | zip64 records or sentinels, multi-disk archives, methods other than stored and deflate |
| ZIP_CORRUPT, ZIP_CRC_MISMATCH, ZIP_UNREADABLE, NOT_A_ZIP | damaged structure (including ambiguous end-of-central-directory records and a local header name that differs from the central directory), wrong CRC or size, unreadable stream |

## Compatibility

Formats 2, 3 and 4 verify exactly as before. The verifiers shipped with earlier releases reject a format 5 pack with `UNSUPPORTED_FORMAT` and never print
`INTEGRITY_VERIFIED`. Pack bytes of format 5 include the verifier, so a change of the verifier source changes the pack size.

## Authenticity states

The result carries `dimensions.AUTHENTICITY` (`status`, `statement`) and, in `fields.notVerified`, the `AUTHORSHIP_AND_ORIGIN` entry; both use the same statement, so the human-readable output and the JSON output never disagree.
The word "unsigned" appears only for `NOT_SIGNED` (formats before 6, and format 6 with an explicit UNSIGNED signature file and its reason).

| status | what is stated |
|---|---|
| NOT_SIGNED | unsigned; nobody is attested; who created the pack is not established |
| UNVERIFIED_KEY_PROVENANCE | the signature is valid for the embedded key, but no trusted fingerprint was supplied, so nothing is established about who holds the key |
| VERIFIED | the holder of a key whose fingerprint is in the supplied trusted set signed this exact coverage manifest (the signing time is the signer's own claim) |
| VERIFIED_BUT_KEY_LATER_REVOKED | as VERIFIED, and the key was revoked after the generation time stated in the manifest; that time is the signer's own claim and is not independently timestamped, so treat the key as lapsed |
| NOT_ASSESSED | unreadable input, unreadable manifest, or a format this verifier does not support: nothing is stated about signing, authorship or origin (never reported as unsigned) |
| SIGNATURE_INVALID, KEY_NOT_TRUSTED, KEY_REVOKED, ENVIRONMENT_MISMATCH, KEY_ENVIRONMENT_MISMATCH, KEY_NOT_YET_VALID, KEY_RETIRED | authenticity is not established; the run fails and reports no verified fields |

Whenever a signature verifies, the extra verified field `COVERAGE_SIGNATURE` is listed. A signature never establishes source accuracy, source completeness, actor identity or entitlement, compliance status or any real customer outcome.

The failure code `AUTH_REQUIRED_BUT_UNSIGNED` keeps its name and is still emitted when `--require-signed` or a trusted key is demanded and the pack carries no verified signature. For an unsupported format or unreadable input it does not mean the pack is unsigned: the result has `authenticityAssessed: false`, `dimensions.AUTHENTICITY.status` is `NOT_ASSESSED` and the failure detail says authenticity could not be assessed. Consumers that must distinguish the two should read `authenticityAssessed`; the code is unchanged for compatibility.
