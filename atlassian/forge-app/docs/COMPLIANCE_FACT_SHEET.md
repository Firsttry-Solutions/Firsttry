# FirstTry Governance - Compliance Fact Sheet

> **Implementation status (2026-11-29).** This document was written for an earlier design and has not been reconciled with the code in `atlassian/forge-app/`. Where it describes scheduled or automatic evidence collection, drift or compliance monitoring or scoring, 90-day or other age-based retention or deletion, an immutable, signed or tamper-evident ledger or export, 5-minute, 15-minute or daily cadences, or user data that is not accessed, treat that text as design intent, not shipped behaviour. What the app does today: a Jira administrator runs an access review (user list, membership of the group `jira-administrators`, project list) from a dashboard gadget; the app stores the result in its Forge storage and the administrator can export it as a ZIP; the app deletes no stored data; the daily drift function records a failed run and the weekly snapshot function is off by default; exports are not tamper-evident; the scan reads user display names and email addresses in memory and stores account IDs. See `README.md` in the app root and `docs/README.md` for the current statement.

**Originally generated:** 2025-12-22 by `src/procurement/export_bundle.ts::generateComplianceFactSheet()`. This copy has been edited by hand to match the code; regenerating it with `npm run p5:export` reproduces the earlier wording, which is not accurate (see the status note above).  
**Scope of this document:** facts that can be read from the source tree in `atlassian/forge-app/`. Runtime behaviour on a live Jira site and Forge platform behaviour have not been verified here.

---

## 1. Overview

FirstTry is a Jira Cloud Forge app. A Jira administrator runs an access review from a dashboard gadget; the app stores the result in its Forge app storage and the administrator can export it as a ZIP.

The source tree also contains evidence modules (`src/evidence`, `src/procurement`, `src/policy`). A search of the imports in `src/` found no code outside those folders (and tests) that imports them, so the stored access-review data does not pass through them.

---

## 2. Data Collected

What the access review reads and stores:

- **Users and group membership:** the user list and the membership of the group `jira-administrators`. The scan reads display names and email addresses in memory; the stored result keeps account IDs.
- **Projects:** the project list.
- **Timestamps:** capture and operation times (ISO 8601).
- **Tenant identification:** cloud ID and tenant key, used to separate keys in Forge storage.

Not collected: issue content and system passwords or tokens. Personal data is processed (account IDs are stored; names and email addresses are read); no GDPR or CCPA statement is made by this document.

Derived values: SHA-256 digests of canonical JSON (see section 4).

---

## 3. Data Retention

- **Evidence retention:** the app deletes no stored records; no retention or clean-up job is wired to the manifest (see `DATA_RETENTION.md`). No retention period is enforced by the app.
- **Deletion method:** none implemented in the app; behaviour on uninstall is a Forge platform behaviour not verified here.
- **Erasure requests:** no app-level erasure feature exists; GDPR is not addressed by this document.
- **Update protection:** no write-once or immutability mechanism is wired to the app's functions; stored records are ordinary Forge storage entries.

---

## 4. Evidence module (`src/evidence`, not wired)

- **Stored once:** `EvidenceStore.persistEvidence()` rejects a second write of the same evidence id (tests: `tests/p4_evidence_regeneration.test.ts`, TC-P4-2.1, TC-P4-2.2). The module is not imported by manifest-reachable code.
- **TTL option:** the module accepts an optional `retentionSeconds` and passes it to storage as a TTL. Nothing manifest-reachable calls it; the app sets no TTL.
- **Hash:** SHA-256 over canonical JSON (sorted keys, no whitespace), 64-character hex. The same evidence gives the same hash; different evidence gives a different hash. A digest detects accidental change; it is not a signature and not tamper-proof, because whoever can write the data can recompute it.
- **Test references:** TC-P4-1.0 to TC-P4-1.3 (hashing).

---

## 5. Regeneration (`src/evidence`, not wired)

- `regenerateOutputTruth()` uses only the `EvidenceBundle` passed in: no storage I/O, API calls, system time or randomness (test TC-P4-3.2).
- A mismatch between the original and regenerated output hash raises `RegenerationInvariantError` with a reason code (`HASH_MISMATCH`, `MISSING_EVIDENCE`, `SCHEMA_VERSION_UNSUPPORTED`); there is no retry or fallback (tests TC-P4-4.0 to TC-P4-4.2).
- `exportEvidencePackAsMarkdown()` adds the watermark "VERIFICATION FAILED" when a mismatch is detected (test TC-P4-5.3).
- This is library behaviour exercised by unit tests; no manifest function runs it.

---

## 6. Tests

The repository's vitest suite is the only test evidence referenced here. The last full run recorded for this tree before this edit: 3310 passed, 25 skipped, 0 failed (mocked `@forge/api`; no live Jira). Earlier counts printed in this document (780+, 808) are out of date.

---

## 7. Failure modes (`src/evidence` modules)

| Scenario | Detection | Error type |
|----------|-----------|-----------|
| Evidence missing | Load returns null | MissingEvidenceError |
| Hash mismatch | verify() recomputes | RegenerationInvariantError |
| Regeneration differs | verifyRegeneratedTruth() | RegenerationInvariantError |
| Schema unsupported | Version check fails | RegenerationInvariantError |
| Tenant key mismatch | Key prefix differs | Query returns empty |

These modules raise errors rather than retrying or falling back. This table does not describe the gadget or the access-review functions.

---

## 8. Export and audit trail

- The administrator exports the access review as a ZIP from the gadget. The ZIP includes a `verify.js` that recomputes the digest of `snapshot.json` (self-consistency only; see `site/trust/EXPORT_SPEC.md`). Other files in the ZIP are not covered by that digest.
- `src/procurement/export_bundle.ts` can build a procurement bundle (this fact sheet, questionnaire answers, a claims map). It is a source-tree utility; no manifest function calls it.
- The audit-event store in `src/` is not wired to a manifest function. The app deletes no audit events and enforces no retention period for them.

---

## 9. Earlier phases

The statements about P1 retention (90 days) and "unchanged" earlier phases that appeared in earlier versions of this document are removed: this was too strong: raw evidence IS written with a Forge KVS time-to-live (default 90 days, configurable to 180 or 365; see docs/enterprise/RETENTION_MODEL_R77.md), and the application shows the COMPUTED effective retention, which can be shorter than the configured one.

---

## 10. Tenant isolation

- Storage keys for the evidence module use the form `p4:evidence:{tenantKey}:{evidenceId}`; the `EvidenceStore` constructor requires a tenant key (test TC-P4-6.0).
- Separation is by key prefix inside the app's own Forge storage; there is no cryptographic separation between tenants by the app.

---

## 11. Schema versioning

- Evidence bundles carry `schemaVersion: 'P4'`; regeneration fails explicitly for an unsupported schema version.

---

## 12. Security questionnaire

The questionnaire answers produced by `src/procurement` are source-tree material. They describe design intent for the evidence modules, which are not wired to the app's functions. They are not statements about the deployed app. No audit of the deployed app is claimed here, and no deletion or retention behaviour is implemented.

---

## 13. Claims verification

The claims map (`P5_CLAIMS_MAP.json`, generated by `npm run p5:export`) links statements to modules and tests. A link shows that a module and a unit test exist; it does not show that the module runs in the deployed app.

---

## 14. Limitations

- No user-interaction or approval workflow.
- No encryption by the app; data at rest is handled by the Forge platform (not verified here).
- No key management by the app.
- No deletion, retention enforcement, backup or recovery implemented by the app.
- SHA-256 digests are not signatures and are not tamper-proof.
- Tenant separation is by key prefix only.

---

## 15. Contact

- Technical: see [EVIDENCE_MODEL.md](EVIDENCE_MODEL.md) and [REGENERATION_GUARANTEES.md](REGENERATION_GUARANTEES.md).
- Security: see [docs/trust/SECURITY_CONTACT.md](trust/SECURITY_CONTACT.md).

---

## Glossary

| Term | Definition |
|------|-----------|
| **EvidenceBundle** | Structure holding input data, normalized rules, environment facts and output truth metadata (`src/evidence`) |
| **StoredEvidence** | EvidenceBundle plus hash, timestamp and optional retention metadata |
| **SHA256 Hash** | 64-character hex digest of canonical JSON |
| **Canonical JSON** | JSON with sorted keys and no whitespace |
| **Regeneration** | Recomputing OutputTruthMetadata from a stored EvidenceBundle |
| **FAIL_CLOSED** | Reject an operation on error rather than allow it |
| **TTL** | Time-to-live passed to storage; the Forge platform decides what happens at expiry (not verified here); the app sets none |
| **Tenant key** | Prefix used to separate keys in Forge storage |
| **P1-P4** | Names of earlier design phases; not release versions |
