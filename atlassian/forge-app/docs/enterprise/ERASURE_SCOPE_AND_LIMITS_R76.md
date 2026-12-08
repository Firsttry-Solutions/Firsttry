# Erasure scope and limits (R76 PRIV3)

Plain statement of what the in-app identity erasure does and does not do. Labels: IMPLEMENTED / LOCALLY_REACHABLE (tests) only; nothing here is HOSTED or CUSTOMER evidence. No legal conclusions.

## 1. Application-controlled erasure (what the app can do)
Erasing a person (administrator flow, or a closed-account report when that is ever enabled) acts on data FirstTry itself stores, per class (states from IDENTITY_RECORD_CLASSES_R76.md, vocabulary DISPLAY_REDACTION < EXPORT_REDACTION < STORAGE_RESTRICTION < ERASED, plus RETENTION_EXCEPTION):
- ERASED: remediation ledger `confirmedByRef`, role / auditor ledgers, escalation cells, actor links (v1 and bound; bound links become tombstones and the subject binding key is destroyed), envelope `actor` of governance records (to NONE; outside the content hash), v1 pseudonyms inside campaign / review-item payloads (certified transformation).
- Bound-link migration (this slice): v1 remediation-history links are re-bound (installation, record id, content hash, purpose); a v1-only link reads as ATTRIBUTION_UNVERIFIED. Erasure covers both forms.
- NOT ASSESSED, never "clean": free text typed by administrators (decision / exception justifications, rejection reasons, template names, owner labels). Arbitrary free text cannot be reliably classified as personal data. A bounded pattern scan can FLAG likely e-mail addresses, account ids, @-mentions, pseudonym references and phone-like numbers; a name or a description of a person has no pattern and is not detected. Flagged text inside a hashed governance record is STILL STORED: rewriting it is a certified transformation that cascades to every record that references the original by content hash (approvals, exceptions, remediations, verifications, lineage heads, packs). That cascade is NOT implemented; the receipt reports these fields NOT_ASSESSED and flagged ones as still stored.
- Minimisation instead of erasure (prevents new entries): length caps, structured values, refusal of account-id / e-mail / @-mention / pseudonym shapes in justifications, template names, owner labels and instruction keys.

## 2. What the app cannot erase
1. Platform backups, replicas and soft-deleted copies kept by Atlassian (UNKNOWN retention; outside the app).
2. Downloaded archives. A customer's copy of an exported evidence pack, auditor export, receipt or screenshot cannot be recalled or altered by FirstTry. Exports contain no identity by design (actors are pack-local labels "Actor N", no accountId or pseudonym), but they may contain free text if a pack section carries it; packs do not include justification text today (RECORD_PAYLOAD_SEMANTICS is hash-covered, not exported). Customers must handle their own copies.
3. Audit events already written to platform logs or external sinks.
4. Jira-derived names inside collected evidence snapshots (a group or project name may contain a person name): these are the customer's Jira data, expire with snapshot retention and are removed by installation deletion, not by person erasure.
5. Any copy the customer made in Jira itself.

## 3. Justified retention exceptions: list for owner / legal REVIEW (none applied by default; each would be an explicit, documented, reviewable RETENTION_EXCEPTION, never a silent default)
| # | Item | Why a customer might need it | Open question for owner / legal |
|---|------|------------------------------|---------------------------------|
| 1 | Envelope actor of decision / approval / exception records | customer's own audit regime requires who approved, for a period | which purposes and periods; customer-confirmed purpose and expiry |
| 2 | Free text inside hashed governance records flagged by the scan | content hash chain integrity; cascade rewrite not built | accept retention until record TTL (<= 365 days) or installation deletion, or fund the cascade transformation |
| 3 | Original content hash in a transformation certificate | provenance; not a pseudonym | none expected |
| 4 | Role-grant ledger entries without identity | security / integrity safeguards | already identity-free |
| 5 | Platform-held copies | outside the app | Atlassian's retention terms |

## 4. Erasure UI / receipt text (must say)
The preview and the receipt state: what was erased per class; that free text you typed is not assessed and flagged text is not erased; that platform backups and copies you already downloaded cannot be recalled by FirstTry. Implemented in `NOT_COVERED` (identityErasureService.ts) and the per-class rows (`NOT_ASSESSED` for every free-text class). An erasure with pending transformation or migration is MIGRATION_PENDING / INCOMPLETE, never complete.
