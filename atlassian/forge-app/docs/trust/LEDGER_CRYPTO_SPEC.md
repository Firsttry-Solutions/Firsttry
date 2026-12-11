# Ledger Cryptographic Specification

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-017  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

> **Verification status for release 3.0.0.** That every evidence snapshot is registered in the hash chain has not been verified for the deployed release. The chain detects change only to what it registers; it does not prevent a Jira administrator or Atlassian from deleting or altering stored records, and evidence packs are unsigned. "Tamper-evident" describes the chain only.


## Purpose

Each evidence snapshot is registered in an append-only, tamper-evident SHA-256 hash chain that is stored in the customer's Forge storage. A change to a registered snapshot, or a missing or reordered entry, is detectable because later entries commit to earlier ones.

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

## What the chain does and does not show

The chain shows that registered snapshots were not changed and that no registered snapshot was silently removed or reordered within the retained range. It does not prove who created an entry, and it does not prove that the Jira data matched the snapshot at any time other than at collection. A person with write access to the app's storage could rebuild a consistent chain; the chain is tamper-evident, not tamper-proof.

---

## References

- [Export Spec](EXPORT_SPEC.md)
- [Serialization Schema](SERIALIZATION_SCHEMA.md)
- [Security](SECURITY_OVERVIEW.md)
