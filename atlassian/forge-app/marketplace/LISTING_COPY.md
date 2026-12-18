# Marketplace Listing Copy

> **Release scope (2026-12-10).** This copy was verified against the pre-3.0.0 build of 2026-11-29. Version 3.0.0 differs (evidence packs with an offline check, a chain of snapshot digests, an administrator deletion function, `read:jira-user` and `storage:app` scopes). For what may be said about 3.0.0 and the unreleased integration tree, use `docs/MARKETPLACE_LISTING.md` and `atlassian/forge-app/docs/trust/CLAIMS_REGISTER.md` (C007-C010); do not publish copy that goes beyond them.


**For**: Atlassian Marketplace
**Status**: Text below describes the behaviour of the `atlassian/forge-app/` build as verified in the code on 2026-11-29 (mock-integration level; no live-Jira run of this build is recorded). It replaces earlier copy that described automatic daily collection, compliance tracking, workflow coverage and fixed-period clean-up, none of which this build does. Do not publish copy that goes beyond this text without checking it against the code.

---

## App Name

**FirstTry Evidence – Audit Evidence for Jira**

Tagline: Audit evidence made simple.

FirstTry Evidence is a standalone Jira application (not a module of any other product; no other account or subscription is implied). "FirstTry" is a brand / trading name; the legal entity is pending owner verification.

---

## One-Line Description

A Jira Cloud dashboard gadget that lets a Jira administrator run a point-in-time access review and export the stored result.

---

## Full Description

### What It Does

A Jira administrator opens the gadget on a Jira dashboard and chooses Run Access Review. The app then reads, with its own app identity:

- the Jira user list, and for each user whether the user is a member of the group named `jira-administrators`;
- the Jira project list.

The result is stored in the app's Forge storage as a point-in-time record: the number of users and active users, the members of `jira-administrators`, the number of projects, and the keys of projects flagged "public" (lists are limited to 10 entries). Some heuristic indications are shown and are labelled as heuristics. The record states that it is partial and that no risk tier is assigned. The administrator can export the stored record as a ZIP of report files.

### Key Features

- **Read-only towards Jira**: no Jira write scope is requested.
- **Administrator-only actions**: running a review and exporting the result require Jira administrator permission, checked on the server.
- **Labelled results**: completeness is PARTIAL and the risk tier is UNKNOWN; heuristic indications are marked as such.
- **No external network egress**: the app declares no external permissions and uses no external service.

### What It Does Not Do

- It does not collect evidence on a schedule that a customer can rely on. The app declares two scheduled triggers; the daily one records a failed run (drift collection is not implemented) and the weekly one is off unless an administrator enables it, and what it stores is not shown or exported.
- It does not track compliance or compute a compliance score, and it does not state that a site meets any standard.
- It does not read workflow definitions, permission schemes, issue content, comments or attachments.
- Its exports are neither protected against deliberate change nor carry a signature; the integrity values in an export are content digests computed by the app. Several app-computed hashes covered top-level fields only (nested fields not covered) until hv:2, and re-hashing legacy records does not retroactively authenticate them.
- It does not delete stored records; no retention or clean-up job is active.

### Data the App Reads

User accounts (including display name and email address, read in memory while the scan runs; the stored record keeps account IDs), group membership of `jira-administrators`, and project metadata (key, category, privacy flag).

### Security & Privacy

- **Scopes**: `read:jira-user`, `read:jira-work`, `storage:app`.
- **Storage**: the app's tenant-scoped Forge storage. What the Forge platform does with that storage (encryption, deletion on uninstall) is a platform behaviour and is not verified by this repository.
- **Retention**: the app does not delete stored records.
- **External services**: none used by the app.

### For Who?

- Jira Cloud administrators who want a stored count of users, administrators-group members and projects at a point in time.

### Installation

1. Find the app in Atlassian Marketplace.
2. Review the requested scopes and approve them.
3. Add the gadget to a Jira dashboard.
4. A Jira administrator uses Run Access Review in the gadget.

---

## Support

**Support**: Documentation and support channels are being set up and are not yet available (contact channel being set up; no address is published).

(Support commitments are stated only in the support policy, which is a legal text under owner review.)

---

## Pricing

**Free**

---

## Category

Governance & Compliance
