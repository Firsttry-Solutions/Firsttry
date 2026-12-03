# FirstTry Evidence – Audit Evidence for Jira (Atlassian Forge app)

*Audit evidence made simple.* FirstTry Evidence is a standalone Jira application; it is not a module of any other product and implies no account or subscription with any other product.

A Jira Cloud dashboard gadget that lets a Jira administrator run a point-in-time access review and export the stored result.

This tree (`atlassian/forge-app/`) is the development / capability-recovery build of the app. It is not described as production-verified: no live-Jira run and no customer validation of this build is recorded in this repository.

## What the app does today

Verified against `manifest.yml` and the source in this directory (2026-11-29).

- **One Jira dashboard gadget** (`governance-dashboard-gadget-v2`). It shows the stored snapshot record and the result of the last access review.
- **Run Access Review** (Jira administrators only; the check is made on the server). One scan reads from Jira, with the app's own identity:
  - the user list (`GET /rest/api/3/users/search`), and for each user the membership of the group named `jira-administrators` (`GET /rest/api/3/user/groups`);
  - the project list (`GET /rest/api/3/project/search`).
  - The scan stores the totals it counted (users, active users, projects), the members of `jira-administrators` and the keys of projects it flags as "public" (lists are limited to 10 entries), and some heuristic indications that are labelled as heuristics. The scan reads user names and email addresses in memory while it runs; the stored record holds account IDs, not names or email addresses.
  - Completeness is reported as PARTIAL and the risk tier as UNKNOWN. The scan does not assess permission schemes, project roles, groups other than `jira-administrators`, or any compliance control.
- **Evidence export** (Jira administrators only): the stored scan record can be downloaded as a ZIP of report files. The file integrity values in it are content digests computed by the app; the export is not tamper-evident.
- **Two scheduled triggers are declared** in `manifest.yml`:
  - `drift-monitor-daily` (daily): currently records a failed run with the code `FT_DRIFT_COLLECTION_NOT_IMPLEMENTED`. It collects no Jira data and detects no drift.
  - `ft-v565-weekly-snapshot` (weekly): disabled unless an administrator enables it through a resolver call (the gadget has no control for it). When enabled it reads project and field metadata and stores the result; nothing in the gadget or in the export reads that stored data.
- **Read-only towards Jira.** The manifest has no Jira write scope and every Jira request in the reachable code is a GET. The app writes only to its own Forge storage.
- **No external network egress is declared** (no `permissions.external`, no `remote` module) and no HTTP client for external hosts is used in the reachable code.
- **Nothing deletes stored scan data.** No retention or clean-up job is wired to the manifest. Stored records remain in the app's Forge storage until removed by other means (what the Forge platform does on uninstall is a platform behaviour that has not been verified here).

## What the app does not do

- It does not collect governance evidence on a 5-minute, 15-minute or daily cadence.
- It does not detect configuration drift, track compliance or compute a compliance score.
- It does not read workflow definitions, permission schemes or issue content.
- It does not seal, sign or notarise a review; Seal Review is not available in this build.
- It does not make any statement that a Jira site is compliant with a standard or framework.

## Structure

```
atlassian/forge-app/
├── manifest.yml          # Jira Cloud app manifest (scopes, modules, triggers)
├── src/
│   ├── gadget-ui/        # Dashboard gadget UI
│   ├── resolvers/        # Resolver functions called by the gadget
│   ├── continuous-drift/ # Daily drift-monitor function (collection not implemented)
│   ├── jobs/v565/        # Weekly snapshot function (opt-in)
│   └── gadget-resolver.ts# Resolver entry point
├── package.json
├── tsconfig.json
└── README.md             # This file
```

## Permissions

| Scope | Why the code uses it |
|-------|----------------------|
| `read:jira-user` | User search and group membership lookups made by the access review. User names and email addresses are read while the scan runs. |
| `read:jira-work` | Project listing made by the access review and the weekly snapshot; the administrator-permission check (`/rest/api/3/mypermissions`). |
| `storage:app` | The app's own Forge storage: stored scan records, snapshot pointers, export metadata, configuration. |

## Build and test (development)

```bash
npm ci
node tools/build_meta.mjs
npm run build
npm test
```

```bash
# Login to Atlassian (requires API token)
forge login

# Install to dev site
forge install -e development --site <YOUR_DEV_SITE>

# View logs
forge logs --follow
```

## Documentation

- `docs/README.md` is the documentation index and lists which documents describe current behaviour.
- `marketplace/LISTING_COPY.md` is the listing text that matches this build.
- The `*_COMPLETE.md`, `PHASE_*`, `*_SUMMARY.md` and similar files in this directory and under `docs/` are historical engineering records. They may not describe current behaviour and are not a source of truth for customers or reviewers.
