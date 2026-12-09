# Ledger Cryptographic Specification

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-09  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-017  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Purpose

Each evidence snapshot is registered in an append-only SHA-256 hash chain that is stored in the customer's Forge storage. Each entry commits to the entry before it, so recomputing the chain from the stored entries would show a changed snapshot payload, or a missing or reordered entry, within the retained range. The chain is stored by the app together with the data it covers; it is a content digest chain, not a signature and not proof against a person able to rewrite the app's storage.

---

## Chain entries

Each entry has these fields:

| Field | Meaning |
|-------|---------|
| `chainIndex` | Zero-based position; each entry is exactly one more than the previous |
| `snapshotHash` | SHA-256 of the canonical JSON of the snapshot payload |
| `previousHash` | The `chainHash` of the previous entry |
| `chainHash` | SHA-256 of the canonical JSON of the object holding the snapshot payload and `previousHash` |
| `appendedUtc` | ISO 8601 time of the append |
| `schemaVersion`, `ruleSetVersion` | Versions of the snapshot schema and the rule set |
| `snapshotKey` | Key of the registered snapshot (informational; not part of any hash) |

The first entry uses a `previousHash` of 64 zero characters. An append is accepted only if the supplied `previousHash` equals the stored head hash and the index is the previous index plus one; otherwise it fails.

---

## Canonical JSON

All hashing uses one canonical JSON function: object keys sorted in ascending order at every depth, array order preserved, no insignificant whitespace. Values that are not JSON-safe (undefined, Date objects, functions, non-finite numbers, circular references) are rejected rather than serialised. See [Serialization Schema](SERIALIZATION_SCHEMA.md).

---

## Retention and the chain

Every chain entry is its own record with the same 90-day time-to-live as the snapshot it registers. When entries older than the retention period are removed, the first remaining entry starts at an anchor (index and previous hash) instead of at index zero, and verification starts from that anchor. Expired entries are excluded on read even before the platform physically removes them.

---

## Dashboard "Integrity hash" in release 3.0.0

The "Integrity hash" value shown on the dashboard in release 3.0.0 is a SHA-256 content digest computed by the app. It covers only the snapshot identifier, the creation time, the schema version and a subset of the nested data; a change inside other nested data does not change the value. It is not tamper-evidence and not a signature. It is computed on each request and is not compared with a stored value. The evidence pack manifest (SHA-256 of every file) and the hash chain described above are separate mechanisms; a correction to the dashboard value is in preparation and is not released.

---

## What the chain does and does not show

The chain shows that registered snapshots were not changed and that no registered snapshot was silently removed or reordered within the retained range. It does not prove who created an entry, and it does not prove that the Jira data matched the snapshot at any time other than at collection. A person with write access to the app's storage could rebuild a consistent chain; the chain is a digest chain, not a signature and not tamper-proof.

---

## References

- [Export Spec](EXPORT_SPEC.md)
- [Serialization Schema](SERIALIZATION_SCHEMA.md)
- [Security](SECURITY_OVERVIEW.md)
