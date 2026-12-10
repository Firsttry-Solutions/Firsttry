---
title: FirstTry Documentation
permalink: /
---

> **Status of this page (2026-11-29).** The earlier version of this page described seeded snapshots on install, deterministic governance-pack exports with PDF and `verify.js` determinism proofs, real-time access reporting, "Milestone 1" features and "Production Ready" status. Checked against the code, those statements do not describe the app in either app tree in this repository, and they have been removed. Both trees use the same Forge app ID. This page states only what the code does; it makes no claim of Marketplace readiness. Mock-integration tests are the highest level of verification recorded; no live-Jira run or customer validation is recorded.

# FirstTry - Audit Evidence Snapshot for Jira

**Platform**: Jira Cloud
**Runtime**: Atlassian Forge

---

## What This App Does

A Jira dashboard gadget. The app is **read-only towards Jira**: it declares no Jira write scope and writes only to its own Forge storage. It does not determine or state whether a Jira site is compliant with any standard.

The repository holds two app trees. Their behaviour differs:

| | `atlassian/forge-app/` (development / capability-recovery build) | `FirstTry---Audit-Evidence-for-Jira/` (frozen historical copy; prohibited as a deployment source; production parity unverified) |
|---|---|---|
| Scopes | `read:jira-user`, `read:jira-work`, `storage:app` | `read:jira-work`, `storage:app` |
| Jira data read | When a Jira administrator runs **Run Access Review**: user list, membership of the group `jira-administrators`, project list; counts and up to 10 account IDs / project keys are stored | One call: the viewing user's administrator-permission check. No Jira configuration or work data is collected |
| Export | Administrator can export the stored scan record as a ZIP of report files | Resolver-level status and trust-snapshot exports of what the app itself holds; the shipped gadget has no export button |
| Scheduled triggers | `drift-monitor-daily` (records a failed run; drift collection is not implemented) and `ft-v565-weekly-snapshot` (off by default; output not shown or exported) | None |
| Seed on install | Not declared in the manifest | Seed snapshot record written on install and upgrade (build identity only; no Jira data) |

Each tree's own README (`atlassian/forge-app/README.md`, `FirstTry---Audit-Evidence-for-Jira/README.md`) is the detailed statement for that tree.

### What neither tree does

- No Jira write operations.
- No external network requests are declared (no external permissions) and none are made by the reachable code.
- No age-based or other automatic deletion of stored data; no retention job is active.
- No tamper-evident or signed exports. Hashes are content digests computed and stored by the app.
- No compliance score, compliance determination or drift detection delivered to a customer.
- No web triggers or webhooks.

### Data stored and retention

Records are kept in Atlassian Forge app storage. The app deletes nothing. What the Forge platform does with that storage when the app is uninstalled is a platform behaviour that this repository has not verified. The retention and uninstall statements in the privacy policy and terms have not been reconciled with the code and are under owner review.

---

## Installation

1. Install from Atlassian Marketplace.
2. Add the "FirstTry: Audit Evidence for Jira" gadget to a Jira dashboard.

Requirements: a Jira Cloud site; permission to add dashboard gadgets. Installing or uninstalling requires the Jira site administrator role.

---

## Support

**Support Email**: `contact@firsttry.run`

Response times are stated only in the support policy, which is a legal text under owner review. See [Support](/Firsttry/support/).

---

## Documentation

- [Privacy Policy](/Firsttry/privacy/) - owner review pending
- [Security](/Firsttry/security/) - Security posture and vulnerability reporting
- [Support](/Firsttry/support/) - Support contact
- [Subprocessors](/Firsttry/subprocessors/) - owner review pending
- [Terms of Service](/Firsttry/terms/) - owner review pending
- [Changelog](/Firsttry/changelog/) - Release history (historical)

Phase, delivery, completion and summary reports in the repository are historical engineering records and may not describe current behaviour.

---

## Version Information

Version identifiers recorded in earlier documentation (Marketplace 2.14.0, Forge deploy counters, date-based release markers) are described in [Versioning](/Firsttry/versioning/). They have not been re-verified against what is deployed.

## Known Limitations

- The app has no feature that deletes stored records.
- Scan results are partial (completeness PARTIAL, risk tier UNKNOWN) and rest on name and flag heuristics.

---

## License

Proprietary. Licensed to customers via Atlassian Marketplace subscription.

---

**Maintained by**: FirstTry Solutions
**Last Updated**: 2026-11-29
