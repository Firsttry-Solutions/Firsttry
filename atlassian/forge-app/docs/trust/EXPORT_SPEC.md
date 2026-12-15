# Export Specification

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-016  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Who can export

Exporting an evidence pack requires the Jira global ADMINISTER permission. The permission is checked on the server with the invoking user's identity on every call, and any error denies the export.

---

## Evidence pack (ZIP)

An evidence pack (format `firsttry-evidence-pack`, format version 3) is a ZIP archive that contains exactly these files:

| File | Content |
|------|---------|
| `report.pdf` | Human-readable report of the same evidence; embeds the evidence hash |
| `evidence.json` | Structured, machine-readable evidence (aggregates and project inventory) |
| `findings.csv` | The access findings as a table |
| `project_access.csv` | Access by project, as a table |
| `group_project_access.csv` | Group access by project, as a table |
| `manifest.json` | Exact file inventory with the byte length and SHA-256 of every file, the canonical SHA-256 of `evidence.json`, and the generation time |
| `README.txt` | Format description, how to verify, and what verification does not prove |
| `verify.mjs` | Offline verifier (Node 18 or later, no dependencies, no network) |

The pack contains no account IDs, names or e-mail addresses.

The ZIP is built deterministically, so the same evidence produces the same archive.

---

## Verifying a pack offline

```
node verify.mjs <path-to-evidence-pack.zip>
```

The expected result is `INTEGRITY_VERIFIED` with exit code 0. Any other result means the pack is damaged, incomplete or modified.

Verification shows that every listed file is present with the recorded size and SHA-256, that no unlisted file is present, that `evidence.json` matches its recorded canonical hash and schema, and that the CSV files match `evidence.json`.

---

## What verification does not prove

Verification proves integrity, not authorship. The pack is unsigned. It does not prove who created the pack, that FirstTry Solutions produced it, or that the Jira data has not changed since collection. Anyone able to rebuild a consistent pack can produce one that verifies.

---

## Export history and downloaded packs

The app keeps an export history in Forge storage with a 90-day time-to-live. A downloaded pack is a file held by the customer. Deleting stored evidence in the app does not change packs that were already downloaded.

---

## References

- [Ledger Crypto Spec](LEDGER_CRYPTO_SPEC.md)
- [Serialization Schema](SERIALIZATION_SCHEMA.md)
- [Offline verification of evidence packs](../procurement/offline-proof-pack-verification.md)
- [Data Flow](DATA_FLOW.md)

## What a released pack does and does not prove

- Version 3.0.0 exports an evidence pack: a ZIP with a report, CSV files, a manifest that records a SHA-256 digest of every file, and an offline checking script. The pack carries no signature. The check shows that the files are unchanged and consistent with each other. It does not show who produced the pack: anyone able to rebuild every file, including the manifest, can produce a pack that passes. The app also keeps a SHA-256 chain of snapshot digests in the same Forge storage as the data it describes, with no external anchor; it records order and consistency, and it does not protect against someone with write access to that storage.
- Development builds can attach an Ed25519 signature to a pack and the offline script can check it against a key fingerprint obtained separately. That feature is switched off, no production key has been generated or published, and no released version of the app issues a signature. An unsigned pack, or a signature not checked against a separately obtained fingerprint, proves integrity and internal consistency only.
