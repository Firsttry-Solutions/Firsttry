# Baseline refresh forensics R76 (manifest.yml and package-lock.json)

Candidate: `integration/r76g` at `6ec76d9ed40ba5dbf637d1166b660cdd140ca014`. Gate: step 10 of `tools/enterprise_docs_gate.sh` (`sha256sum -c docs/evidence/baselines/<file>.sha256`), run by `../../tools/pages_source_gates.sh` (repository root tools directory) inside the workflow `Validate Pages Publication`. Evidence class: LOCALLY_REACHABLE source analysis (git history, lock parsing, `npm audit`); no hosted or Marketplace verification.

## 1. Which commits set the baselines
- `manifest.yml.sha256` was last set by `ab65b5be` (2026-12-03, "Remove both scheduled triggers from the release candidate"): `62c07bd0...8bf4`. Matches the manifest at that commit.
- `package-lock.json.sha256` was last set by `ece01b37` (2026-12-02, restore storage-capable `@forge/api`): `73edc91e...51cd`. Matches the lock at that commit.
- The copies under `atlassian/forge-app/site/evidence/baselines/` are a stale derived tree not read by any gate; they are left untouched.

## 2. manifest.yml: every change from `ab65b5be` to the candidate
Introduced by seven commits, all in the reviewed branch history: `791d8e8f`, `6c9ec457`, `eae9b726`, `763d5818`, `9eeaa1ac`, `9205f183`, `b4cd3860`.

| Area | Change | Commit(s) |
|---|---|---|
| `app.storage.entities` | added `ftlock` (lease; 2 integer attributes retired and left declared because deployed attributes cannot be deleted; float replacements) | `791d8e8f`, `6c9ec457` |
| | added `ftjob` (collection job and control records; index `by-phase` with one range attribute) | `eae9b726`, `b4cd3860` |
| | added `ftgov` (governance cells; index `by-family`) | `9eeaa1ac` |
| `modules.scheduledTrigger` | added `ft-collection-pump`, interval `hour`; function no-ops unless the administrator opted in and the installation is licensed | `763d5818` |
| `modules.consumer` | added `ft-collection-wake-consumer` on queue `ft-collection-wake` | `763d5818` |
| `modules.function` | added `ft-collection-pump-fn` (timeout 55 s) and `ft-collect-consumer-fn` (timeout 300 s); key shortened to the 23-character Forge limit | `763d5818`, `9205f183` |

Unchanged (verified in the diff and in the file): scopes are exactly `read:jira-user`, `read:jira-work`, `storage:app`; no `external:` or `permissions.external` egress; no `licensing` block; no `webtrigger` module; runtime `nodejs22.x`; app id `ari:cloud:ecosystem::app/59d86182-c1c6-49ea-b2fb-6ee5be52b7fc`; no environment variables; existing gadget, admin page, resolver function and resource keys unchanged.

**Finding to owner (not a defect):** two module TYPES that the baseline did not have (`scheduledTrigger`, `consumer`) are present. They were removed at the baseline commit and re-added deliberately by `763d5818` (R66 collection plane). Forge treats this as a MINOR version; the manifest comments record that this and the index syntax are UNVERIFIED until `forge lint` and a deployment. No permission, scope or egress change accompanies them. This refresh records the hash only; it is not an approval to deploy.

## 3. package-lock.json: every change from `ece01b37` to the candidate
Direct dependency changes in `package.json` (other changes are npm script names only): `@forge/api` 7.0.0 to 8.5.1 (`587eb997`, aligned to what `@forge/kvs` requires), `@forge/kvs` 2.1.3 added (`92c76b1c`), `@forge/events` 3.0.11 added (`9a65915f`).

| Package | Change | Resolved | Integrity | Install script |
|---|---|---|---|---|
| `@forge/api` | 7.0.0 to 8.5.1 | registry.npmjs.org | present | no |
| `@forge/auth` | 0.0.9 to 1.0.0 (transitive) | registry.npmjs.org | present | no |
| `@forge/events` | added 3.0.11 | registry.npmjs.org | present | no |
| `@forge/kvs` | added 2.1.3 | registry.npmjs.org | present | no |
| `@forge/util` | added 4.1.0 | registry.npmjs.org | present | no |
| `@forge/storage` | removed 2.0.3 | | | |
| nested `@forge/api/node_modules/{egress,i18n,manifest}` | removed (deduplicated to top level) | | | |

Checks: all added or changed packages are Atlassian `@forge/*`; every non-link package resolves to `https://registry.npmjs.org/` (0 exceptions); the 65 packages lacking an integrity field are the identical set in the old and new lock (none new); install-script packages are the same three as before (`fsevents` x2, `iframe-resizer`); no new install script. `npm audit --audit-level=high` and `npm audit --omit=dev`: found 0 vulnerabilities. `npm ls @forge/api`: one deduplicated `8.5.1`, no duplicate majors. Every dependency change maps to a reviewed commit above.

## 4. Verdict
LEGITIMATE. All changes trace to reviewed commits; no scope, egress, licensing, web trigger, runtime, app id or environment change; no new install script, non-registry source or advisory. The two baseline hashes are refreshed in a separate labelled commit. Refreshing a baseline hash is drift-gate bookkeeping, not release approval; deployment, `forge lint` on the public app id and owner approval remain separate gates.
