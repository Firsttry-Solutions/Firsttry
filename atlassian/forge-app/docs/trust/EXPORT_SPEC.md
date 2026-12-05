# Export Specification

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-016  

This document describes release 3.0.0, which is being prepared for the Atlassian Marketplace and is not yet available from it. Until Atlassian approves and publishes it, the release available from the Marketplace is 2.2.0, which requests no scopes and does not collect, store or export evidence.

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
