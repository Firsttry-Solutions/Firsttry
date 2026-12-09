# Evidence pack integrity, authenticated coverage and key lifecycle (R76 PACKINTEG)

Status labels: IMPLEMENTED and LOCALLY_REACHABLE (tests below). Nothing here is HOSTED, PRODUCTION or CUSTOMER evidence.

## 1. Pack versions and the assurance each one gives
| Format | Signature | What the verifier can establish | Disclosure printed by the verifier |
|---|---|---|---|
| 2, 3, 4, 5 (historical) | none | file integrity and internal consistency under the rules of that version | `WEAKER_GUARANTEE`: no signed coverage manifest; completeness of declared sections and authenticity cannot be checked. Verified exactly as before. |
| 6 | Ed25519, purpose `pack-coverage-v1` over the coverage manifest | everything above plus declared coverage and (with a pinned key) authenticity | see section 3 |

Format 6 = format 5 + `coverage-manifest.json` + `coverage-signature.json`. A pack built without a signing key is still format 6 and states `UNSIGNED` with a reason (`SIGNING_KEY_UNAVAILABLE`); it is never silently treated as signed.

## 2. Canonical chain entry hash (`chainLink.entryHash`, `chainSegment[].chainHash`)
`entryHash = SHA-256(UTF-8(canonicalJson({ previousHash, snapshotPayload })))`, lowercase hex. `canonicalJson`: JSON, keys sorted recursively, no whitespace. `previousHash` is the hash of the predecessor entry (genesis predecessor: 64 zeros). `snapshotHash = SHA-256(canonicalJson(snapshotPayload))`.
This is the stored production formula (`src/governance/hashChain.ts`); it is not changed because every stored chain depends on it. Domain separation is therefore structural (the payload carries `kind` RUN_MANIFEST and the run content hash), not a byte prefix. An entry carried without its payload is linked but its entry hash is not recomputed (counted as `entriesLinkOnly`).
`enterprise.json.chainSegment` (optional; R76H: the production export now fills it from the live chain, entries up to and including the linked entry, with the CHAIN head pinned in the signed manifest): hash-only entries (payload only for the anchor), `declaredHeadIndex/Hash`, `declaredCount`, `startsAtGenesis`. The verifier checks: contiguous indexes (gap, reorder, omission), predecessor reference of each entry (substitution, modification), duplicates, entry hash where the payload is present, declared head (tail truncation), declared root when genesis is claimed (head-of-chain truncation), declared count, and that the chain link is inside the segment. A segment that honestly starts later (90-day chain retention) is reported `TRUNCATED_BEFORE_FIRST_ENTRY`, not as tampering. Earlier entries are never recomputed.

## 3. The seven verifier dimensions (reported separately; `--json` has them under `dimensions`)
| Dimension | Proves | Does NOT prove |
|---|---|---|
| FILE_INTEGRITY | every file is listed, unmodified, and mutually consistent (format rules) | who made the files |
| CHAIN_INTEGRITY | segment links, sequence, head, root, count; anchor entry hash when its payload is carried | entries before the segment; that the chain itself is the vendor's chain |
| AUTHENTICITY | the coverage manifest was signed by the holder of the key shown. States: `VERIFIED` (fingerprint is in the trusted set you supplied), `UNVERIFIED_KEY_PROVENANCE` (valid signature, no pin), `VERIFIED_BUT_KEY_LATER_REVOKED`, `KEY_REVOKED`, `KEY_NOT_TRUSTED`, `SIGNATURE_INVALID`, `NOT_SIGNED` | issuer identity without a pin: an embedded public key never establishes it |
| DECLARED_COVERAGE | every declared section is PRESENT/ABSENT/UNKNOWN as signed, with equal count and digest; scope declaration, pinned heads, pending counts, binding to every other file. Removing a section and re-sealing `manifest.json` is reported (`DECLCOV_SECTION_LOST/MODIFIED/BINDING`) | that the declaration matches what the source held |
| SOURCE_COMPLETENESS | always `NOT_ESTABLISHED_BY_SIGNATURE` | collection completeness: neither hash nor signature shows it |
| ATTRIBUTION | always `NOT_ESTABLISHED`: actors are pack-local labels | identity or entitlement of actors |
| FRESHNESS | generation instant (the pack context instant, deterministic so the plan hash is stable), pinned heads, age; `--max-age-days` fails a stale pack | that nothing changed after the pinned heads |

Signed bytes: `"ft.sign.v1\n" + canonicalJson({purpose, formatVersion, scopeDigest, contentDigest, keyId})`. `scopeDigest` binds installation digest and export scope (wrong installation or widened scope fails); `contentDigest` is the digest of the coverage manifest, which binds the evidence hash, enterprise hash, run content hash and a digest of every other file. Purposes `receipt-v1`, `pack-coverage-v1`, `redaction-v1` are domain separated (`src/domain/enterprise/signingPurpose.ts`); the legacy deletion-receipt message space is disjoint from the new one. Tests cover all ordered pairs.

## 4. Pipeline order and snapshot consistency
Export source (C3): authorise, build the content set ONCE from in-scope records (the ExportScope/ScopeFilter of AUDITOR2 filters before counts), build the coverage manifest from that same final section object, sign, deliver. Pinned ledger heads are read before and after the build set; if they differ the read is repeated (max 3) and then the export fails `CONCURRENT_CHANGE_DURING_EXPORT`. A change between open and a later page changes the plan hash (`EXPORT_PLAN_CHANGED`). Pending counts (`auditPending`, `migrationPending`; `null` = unknown, never 0) are declared in the manifest.
The manifest's scope declaration is structurally compatible with `ExportScope`; the exporter passes the scope that AUDITOR2 authorised.

## 5. Key lifecycle
- Key: per-installation Ed25519 seed in Forge secret storage (`ft:gov:v1:rcpsec:<generation>`, existing `receiptSigningKey`), never logged, never exported; signatures carry key id, algorithm and generation; the pack carries the public key and fingerprint only.
- History record: control record `ft:gov:v1:ectl:sigkeys` (public data only: key id, fingerprint, generation, activation, retirement, revocation instant/reason/strict). Rotation retires the older key and keeps it so old packs verify. Revocation is append-only (earliest instant kept, strict is sticky). Deleted by delete-all with the key.
- Revocation semantics (verifier `--key-history <file>`): pack generation instant before the revocation instant => `VERIFIED_BUT_KEY_LATER_REVOKED` (instant printed); at/after => `KEY_REVOKED` (fails); strict revocation (compromise) fails every pack of that key because a thief can back-date the signer-asserted instant.
- Trusted set: `--trusted-key-fingerprint <hex>` (repeatable; full value or at least 32 hex characters, spaces allowed) or `--trusted-keys <file>`. With none: `UNVERIFIED_KEY_PROVENANCE`. `--require-authentic` exits 1 unless AUTHENTICITY is VERIFIED; a pin or `--require-signed` also fails any unsigned or historical pack (downgrade is visible).
- Compromise path: add a strict revocation to the history, rotate, publish the new fingerprint and the revocation list through the channel below, ask customers to re-pin; packs signed earlier by the compromised key then fail for pinned verifiers.

### Owner actions (not done by code)
1. Choose and operate the independent fingerprint channel (for example the Marketplace listing and vendor site, version-numbered, with a revocation list) and publish the fingerprint of each installation key as the app displays it. The vendor cannot know per-installation keys without the customer telling it; the customer therefore records the fingerprint the app shows at first export.
2. Customer pinning procedure: obtain the fingerprint from the in-app display (or the channel), store it with the audit file, run `node verify.mjs --trusted-key-fingerprint <fp> --require-authentic pack.zip` using a copy of the verifier obtained independently of the pack.
3. Production wiring of `packCoverage` port (installation digest, scope from the auditor authorisation, key store from Forge secrets, chain reader, audit head and pending counts) is a composition step that is NOT enabled by default: without it exports stay format 5. Decide when to enable.
4. There is no resolver to export the key history for customers yet (no new resolver key was added); needed before pinned revocation checks are practical for customers.

## 6. Residual limitations
The signer is the app code running under the installation identity: whoever can run it can sign. Back-dating is possible without a strict revocation. A coordinated attacker who controls both the pack and the verifier copy defeats any offline check. The anchor-only chain check does not cover entries before the segment. Format 6 production emission, hosted behaviour and customer use are not evidenced.
