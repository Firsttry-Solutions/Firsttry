# Marketplace Submission Index

> **Status (2026-12-02): design intent, not a commitment.** FirstTry publishes one provisional shared contact (see `docs/CONTACTS.md`). Any other contact address in this document is not verified or monitored. No response-time, availability, support-hours, uptime or service-level commitment is made. The app's own code schedules no retention-based deletion; snapshot and run records are written with a 90-day TTL argument that the storage API version in use ignores (per its type signature), so stored records do not currently expire and no automatic expiry is provided. No compliance certification or attestation is claimed. Where this document says otherwise, this note governs.


Key docs (links):
- README: [README.md](README.md)
- Privacy: [PRIVACY.md](PRIVACY.md)
- Terms / EULA: [TERMS.md](TERMS.md)
- Security: [SECURITY.md](SECURITY.md)
- Support: [SUPPORT.md](SUPPORT.md)
- Data retention: [DATA_RETENTION.md](DATA_RETENTION.md)
- External APIs: [EXTERNAL_APIS.md](EXTERNAL_APIS.md)
- Scopes justification: [SCOPES_JUSTIFICATION.md](SCOPES_JUSTIFICATION.md)
- Data flow: [DATA_FLOW.md](DATA_FLOW.md)
- Export format: [EXPORT_FORMAT.md](EXPORT_FORMAT.md)
- Evidence integrity: [EVIDENCE_INTEGRITY.md](EVIDENCE_INTEGRITY.md)
- Uninstall: [UNINSTALL.md](UNINSTALL.md)
- Limitations: [LIMITATIONS.md](LIMITATIONS.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
 - Submission index: [MARKETPLACE_SUBMISSION_INDEX.md](MARKETPLACE_SUBMISSION_INDEX.md)
 - Reviewer audit: [MARKETPLACE_REVIEWER_NO_BACKFORTH_AUDIT.md](MARKETPLACE_REVIEWER_NO_BACKFORTH_AUDIT.md)

No Overclaims
- This app makes no app-level certification claims. It does NOT claim SOC2, ISO 27001, Cloud Fortified, or any Atlassian endorsement. See [SECURITY.md](SECURITY.md).

Scope list
- Scopes declared in `manifest.yml` and justified here: `storage:app` (see [SCOPES_JUSTIFICATION.md](SCOPES_JUSTIFICATION.md)).

Retention summary
- Default retention: Data retained indefinitely until explicit deletion. See [DATA_RETENTION.md](DATA_RETENTION.md) for deletion steps and support template.

External APIs summary
- No external third-party APIs are used. Network activity is limited to Atlassian platform APIs and same-origin admin UI endpoints. See [EXTERNAL_APIS.md](EXTERNAL_APIS.md).

Support contact
- Primary support: GitHub Issues — https://github.com/Global-domination/Firstry/issues

Uninstall summary
- Uninstalling the app does not delete Forge Storage automatically. Customers must request Forge Storage deletion from Atlassian support; see [UNINSTALL.md](UNINSTALL.md) and [DATA_RETENTION.md](DATA_RETENTION.md) for steps.
