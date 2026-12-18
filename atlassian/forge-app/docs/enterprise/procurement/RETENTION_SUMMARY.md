# Retention summary (DRAFT)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

Source: src/domain/enterprise/storageKeys.ts (TTL classes), docs/trust/RETENTION_POLICY.json, docs/trust/data-retention-deletion.md, privacy assessment. This restates the registry; it does not change it. Hosted enforcement of the TTLs is UNVERIFIED.

| Class | Setting in code | Notes |
|---|---|---|
| Raw evidence (dataset chunks, run checkpoints) | 90 days TTL | RAW_90D |
| Audit-period records (references, manifests, history, decisions, run ledger) | TTL capped at 365 days (Forge limit); configured period is an owner decision | AUDIT_PERIOD_MAX_365D; no default invented |
| Licence fallback cache | 1 day TTL (non-production build only) | SHORT_1D |
| Control records (kill switches, installation control record) | no expiry by design; removed by the administrator deletion tool (subject to the limit stated under Deletion) or by Atlassian's uninstall lifecycle | CONTROL_NO_EXPIRY |
| Existing snapshots and scan results | until manual deletion or uninstall | docs/trust/data-retention-deletion.md; RETENTION_POLICY.json default_retention until_uninstall_or_customer_request |
| Downloaded evidence packs | outside the app | cannot be deleted by the app |

## Deletion
- Administrator tool "delete all stored evidence" enumerates families by prefix; proven with planted keys locally, not on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families, so it does not remove everything the app stored and could report a deleted status while records remained; the corrected tool exists on the development integration tree only (not released, not hosted-verified). Do not describe deletion as complete for any released version.
- Atlassian documents that Forge hosted storage retains data for 28 days after uninstallation (developer.atlassian.com/platform/forge/storage-reference). A customer-facing statement of "deleted on uninstall" must be reconciled with this.
- No deletion SLA is set (RETENTION_POLICY.json deletion_sla_days: null).
- Reconcile before any paid claim: the listing/support text on a 90-day expiry versus TTL enforcement in the storage API in use (see r75 index note).
