# Data Flow

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-009  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Summary

All processing takes place inside Atlassian's Forge platform, in the customer's own installation of the app. There is no egress, no remote endpoint, no third-party service, no analytics, and no web trigger. The app declares two scheduled triggers: a daily drift monitor that uses only the app's own storage, and a weekly snapshot that is opt-in and off by default. Evidence snapshots are collected when a Jira administrator selects "Refresh now" or, only after the opt-in weekly schedule has been switched on (default off), by the weekly scheduled trigger.

---

## What is read

| Data read | Purpose | Kept |
|-----------|---------|------|
| Jira user list (account ID, display name, e-mail address, account type) | Count and classify accounts | In memory during the collection only. Not stored, not logged, not exported |
| Projects | Project inventory and access findings | Project keys and names are stored in the snapshot |
| Project roles | Access findings | Role names are stored in the snapshot |
| Groups | Access findings | Group names are stored in the snapshot |
| Permission schemes | Access findings | Findings are stored in the snapshot |
| Invoking user's permissions (GET /rest/api/3/mypermissions) | Authorise collection, export and deletion | Not stored |

The app declares three scopes: `read:jira-user`, `read:jira-work` and `storage:app`. It has no write access to Jira.

---

## What is stored

Stored in Forge KVS in the customer's installation, in the data-residency location of the host Jira site:

- Snapshot: counts by account type, project keys and names, group and role names, findings
- Tamper-evident SHA-256 hash chain entries
- History index (at most 100 entries)
- Export history
- Deletion job progress
- Deletion-confirmation record (10 minutes, pseudonymous)

Snapshots, chain entries and the history index have a 90-day time-to-live that is not configurable.

---

## What is not stored

- Account IDs, display names and e-mail addresses of Jira users
- Jira issue content, comments and attachments
- Passwords, API tokens or other credentials or secrets (the only token-related value stored is the one-way hash in the deletion-confirmation record, which expires after 10 minutes and is removed physically and asynchronously by Atlassian)

---

## Export

A Jira administrator exports an evidence pack (ZIP) from the app. The pack is produced in the platform and downloaded to the administrator's browser. It contains report.pdf, evidence.json, findings.csv, project_access.csv, group_project_access.csv, manifest.json (SHA-256 of every file), README.txt and verify.mjs. The app does not transmit the pack to FirstTry Solutions or to any other party.

---

## Tenant isolation

Each installation of the app has its own Forge storage. Isolation between sites is provided by the Atlassian Forge platform. See [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md).

---

## Deletion

A Jira administrator can delete all stored evidence in the app (typed DELETE confirmation, oldest-first stages for large histories). Expired records are refused on read and removed by Atlassian asynchronously. After uninstall, Atlassian keeps soft-deleted copies under its own retention policy, documented as 28 days. See [Uninstall and Deletion](UNINSTALL_DELETION.md).

---

## What is not evaluated

Nested groups, issue-level security, per-user effective access and customer-account affiliation are not evaluated. Findings for team-managed projects are indicative only. Drift and baseline analysis are not part of this release.

---

## References

- [Architecture](ARCHITECTURE.md)
- [Data Classification and PII](DATA_CLASSIFICATION_AND_PII.md)
- [Uninstall and Deletion](UNINSTALL_DELETION.md)
- [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md)
