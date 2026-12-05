# Serialization Schema

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-018  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Overview

This document specifies how the app serialises objects for deterministic hashing. The same rules are used by the integrity chain and by the evidence pack, and the offline verifier (`verify.mjs`) uses the same canonical form.

---

## Canonical JSON rules

1. **Key order.** Object keys are sorted in ascending order, at every depth.
2. **Array order.** Array order is preserved. Arrays are ordered by definition.
3. **Whitespace.** No insignificant whitespace in the canonical form.
4. **Encoding.** The canonical string is hashed as UTF-8 with SHA-256, written as lowercase hexadecimal.
5. **Rejected values.** Undefined values, Date objects, functions, non-finite numbers and circular references are rejected with an error. Dates must be ISO 8601 strings before serialisation.

---

## Where the canonical form is used

| Use | Hashed value |
|-----|--------------|
| Integrity chain `snapshotHash` | Canonical JSON of the snapshot payload |
| Integrity chain `chainHash` | Canonical JSON of the object holding the snapshot payload and `previousHash` |
| Evidence pack `evidenceCanonicalSha256` | Canonical JSON of `evidence.json` |

The files inside an evidence pack are hashed byte for byte in `manifest.json`.

---

## CSV files in the evidence pack

The three CSV files follow RFC 4180 with CRLF line endings. Line breaks inside a cell are replaced by a space. A cell that begins with `=`, `+`, `-`, `@` or a tab is prefixed with an apostrophe so that a spreadsheet does not treat it as a formula. The offline verifier regenerates the CSV files from `evidence.json` and compares them byte for byte.

---

## References

- [Ledger Crypto Spec](LEDGER_CRYPTO_SPEC.md)
- [Export Spec](EXPORT_SPEC.md)
