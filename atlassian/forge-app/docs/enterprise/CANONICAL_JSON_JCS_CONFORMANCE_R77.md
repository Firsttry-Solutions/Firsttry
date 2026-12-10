# Canonical JSON (hv:2): RFC 8785 conformance and trusted v2 provenance (R77)

Code: `src/shared/canonicalV2.ts`, `src/shared/hashProvenance.ts`. Every row below is an executable test in `tests/enterprise/jcs_conformance_r77.test.ts` unless marked.
**This is a documented profile of RFC 8785, not a claim of full RFC 8785 compliance.** The RFC text could not be fetched here (network proxy refuses rfc-editor.org), so Appendix B vectors are RECALLED, then checked against the ECMAScript Number-to-String output JCS mandates; they are not verified against the RFC text.

| Area | Status | Notes |
|---|---|---|
| Key order by UTF-16 code units (incl. integer-like keys, supplementary vs BMP) | CONFORMS | text is emitted directly (an intermediate JS object would reorder integer-like keys) |
| Whitespace, array order, nested structures, top-level scalars | CONFORMS | |
| Number serialisation (ECMAScript), -0 -> `0`, 1e21 -> `1e+21`, 5e-7 -> `5e-7` | CONFORMS | |
| Appendix B number vectors (24 IEEE values) | CONFORMS to ES output; vectors RECALLED, not verified against the RFC text | |
| Integers > 2^53 | CONFORMS (IEEE double) with documented precision loss at parse: `9007199254740993` and `...992` canonicalise equally; BigInt refused | |
| NaN / Infinity | REFUSED (JCS: not JSON) | |
| String escaping (short forms, lowercase `\u00xx`, DEL/U+2028/2029 literal) | CONFORMS | |
| No Unicode normalisation | CONFORMS | |
| Lone surrogates (values and keys) | REFUSED (JCS requires I-JSON) | |
| `undefined` object member | DEVIATES (omitted; TypeScript optional fields) | |
| `undefined` array element / top level | REFUSED | |
| `Date` | DEVIATES (via `toJSON`, ISO string; invalid Date -> `null`) | not in the JSON model |
| custom `toJSON` objects | DEVIATES (serialised through it) | only Date is used in this code base |
| Map, Set, typed arrays, class instances, functions, symbols, cycles | REFUSED | |
| Duplicate keys in INPUT TEXT | DEVIATES for `JSON.parse` (last wins, hash is of the parsed value); `parseStrictJson` REJECTS duplicates | verifiers of outside text should use `parseStrictJson` |
| Very deep nesting | fails closed (stack error), no truncated hash | |
| Cross-implementation interoperability (other languages) | NOT TESTED | |
| Appendix B string/structure sample files | NOT TESTED beyond the key-order and escaping rows | |

## Trusted v2 provenance (no fixed cut-over date)
A legacy-format record must not be accepted just because its own tag says so. `hashProvenance` keeps one create-only EPOCH record per family (written before the first hv:2 write) and combines it with OBSERVED evidence (lowest sequence/earliest time of an hv:2 record actually present). The effective boundary is the minimum of both, so deleting or rolling back the marker cannot move it past an existing v2 record; a forged-early marker only tightens; a malformed or MAC-failed marker withdraws legacy acceptance (fail closed). Records before the boundary verify as legacy with the label `legacy hash: nested content not covered`; records at or after it must be hv:2; legacy imports into a v2 era must be re-sealed with `sealImportedLegacy` (provenance inside the hashed content; sealing does not authenticate content the original hash left uncovered). An installation that never wrote hv:2 verifies legacy as legacy.

Residual limit: the hashes are unkeyed. Someone who can write the record, its stored hash and the epoch marker (and, for chains, every later link) can present a consistent legacy history. An optional HMAC over the marker (`hmacMacOf`) removes the marker from that set. Feasibility: the existing install-secret provider (`installSecret.ts`, Forge secret storage, create-only) can supply the key; it is not used by default because it would create new key material (and the secret is only prepared when identity persistence is on). That is an owner decision. Signing the records themselves would need the receipt signing key store and is a larger change.
