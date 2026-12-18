# FirstTry Administrator Guide

Verified against the code in this tree on 2026-11-29. No live-Jira run of this build is recorded. Earlier versions described automatic 5-minute snapshots, drift ledgers, a Settings > Data Cleanup screen and a compliance score; the app has none of these. Retention is one administrator setting for raw evidence (90 default, 180 or 365 days), with the effective value computed and shown in the app: docs/enterprise/RETENTION_MODEL_R77.md.

## Overview

FirstTry is a Jira Cloud dashboard gadget. A Jira administrator runs an access review; the app stores the result in its Forge storage and the administrator can export it. The app does not write to Jira.

## Installation

- Installing or uninstalling the app requires the Jira site administrator role.
- On installation you approve the scopes in `manifest.yml`: `read:jira-user`, `read:jira-work`, `storage:app` (see `SCOPES_JUSTIFICATION.md`).
- Add the gadget "FirstTry: Audit Evidence for Jira" to a Jira dashboard.
- Installation by itself collects no Jira data. No scheduled job collects data that reaches the gadget (see `OPERATIONAL_BEHAVIOR.md`).

## Running and exporting an access review

1. Open the gadget as a Jira administrator.
2. Choose **Run Access Review**. The app reads the user list, membership of the group `jira-administrators`, and the project list with its own identity, and stores a record: user and project counts, up to 10 `jira-administrators` account IDs, up to 10 keys of projects flagged "public", labelled heuristic indications. Completeness is PARTIAL and the risk tier is UNKNOWN.
3. To export, use the export control in the gadget. The download is a ZIP of report files for the stored record.

Both actions require Jira administrator permission, verified on the server. Other users can view the gadget but cannot run or export.

## Configuration

There are no required settings. Monitoring configuration and the weekly-snapshot schedule can only be changed through resolver calls made by an administrator; the gadget has no control for them. The weekly snapshot is off by default, and what it stores is not shown or exported.

## Data and retention

- The app stores its records in Forge storage; see `DATA_RETENTION.md`.
- The app does not delete stored records and has no cleanup setting.
- Uninstall: the app has no deletion code. What the Forge platform does with the app's storage after uninstall is a platform behaviour that this repository has not verified; see `UNINSTALL.md`.

## Permissions summary

| Scope | Purpose |
|-------|---------|
| `storage:app` | The app's own stored records |
| `read:jira-user` | User search and group membership lookups for the access review |
| `read:jira-work` | Project listing and the administrator-permission check |

## Support

Email *general contact channel being set up*. Response times are stated only in the support policy, which is a legal text under owner review.

## Related documents

- [DATA_HANDLING.md](DATA_HANDLING.md)
- [LIMITATIONS.md](LIMITATIONS.md)
- [PRODUCT_BOUNDARIES.md](PRODUCT_BOUNDARIES.md)
