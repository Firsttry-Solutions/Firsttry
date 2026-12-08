# Production 3.0.0 source identity (R72): what is established and what is UNKNOWN

Evidence only; read-only commands. No deploy, install or upgrade was run. Customer site names are deliberately omitted (counts only).

## Established (VERIFIED)

| Fact | Evidence |
|---|---|
| Exactly one production deployment exists in the Forge deployment history: 2026-12-05T11:55:18Z, major version 3, status Success, build tag N/A. All other listed deployments are staging (major 2). | `forge deploy list --non-interactive` (Forge CLI 16.0.0, existing environment, read-only), run 2026-12-08 |
| The owner-authorised production release record names application SHA `4628a27964d657f3c7ce93b8353c1ee453f6b36e`, assets digest `63472b8b6a1e...` (sha256), guard code SHA `d13e4019...`, app id `21f0bae2-05f4-49ab-96a6-cc4f245bde86`, environment `1cbac178-...`, approved 2026-12-05, "with --approve MAJOR_VERSION_RULE". | `/tmp/ft-stage/guardwt/approvals/public-production-4628a279.json` |
| 4628a279 is a real commit ("Fix: account counts, monitoring configuration and the repair branch returned tenant data to non-administrators", 2026-12-05 06:34 UTC), contained in the enterprise lineage (enterprise/integration, -r65, -r66, -r67, candidate branches) and NOT an ancestor of `origin/main` (b2a2ea02): main shares only merge-base 94ab4202 and is a different line. No git tag points at it and no `3.0.0` tag exists. | `git merge-base --is-ancestor`, `git tag --points-at` |
| The date ordering fits: approval (2026-12-05) precedes the deployment timestamp (11:55 UTC the same day). | the two records above |
| Marketplace lists 3.0.0 (build 2002010, public, Cloud only, free, `autoUpdateAllowed: false`) and 2.2.0 (build 2002000, `autoUpdateAllowed: true`). `releaseDate` is null in the API; the listing `lastModified` is 2026-12-05T18:23:52Z. | `GET marketplace.atlassian.com/rest/2/addons/com.firsttry.audit-evidence-jira/versions`; monitor_daily output 2026-12-08 |
| 4628a279's package.json version is 2.14.0 and its manifest app id is the placeholder `59d86182-...`: neither string identifies "3.0.0". The Marketplace version name, the Forge major (3) and the package version are three unrelated numbers. | `git show 4628a279:atlassian/forge-app/package.json` and `manifest.yml` |
| 4628a279's storage layer already uses `@forge/kvs` 2.1.3 (and @forge/api 8.5.1) with no TTL on evidence; its retention default is `max_days: 90`, `max_records_daily: 90`, `max_records_weekly: 52`. `origin/main` carries `max_days: 180`. This branch's base (restored) carries 90. | `git show 4628a279:.../phase6/constants.ts`, `.../snapshot_storage.ts` |
| Production installs per the existing monitor: 4 listed installations on the production environment, 2 "Up-to-date" (major 3) and 2 "Outdated app" (still major 2); Marketplace shows totalInstalls 3. (Vendor/test sites are not genuine installs.) | `/home/user/firsttry-private/r68/monitor/installs_2026-12-08_production.txt`, `daily_2026-12-08.json` |

## Consequences

1. Main (and therefore this migration, which targets main) is NOT the production 3.0.0 source. It is a restoration baseline; releasing it would be a new release from a different lineage, not a restoration of what customers run.
2. Data written by 3.0.0 is kvs-native, so main-with-kvs reads it through the same API (KVS_MIGRATION_MAIN.md). Data of the two major-2 sites was written by legacy storage.
3. Statement retained, with its qualification: **The unauthorised policy values were not shipped in the deployment lineage checked.** Basis: the retention default 90 and export schema 1.0 in the approved production commit; the 180/2.0 values exist on `origin/main` only (fixed by fix/policy-restore-main-r68 per the r63 note and commits d6b83d9e/e2ebc8ad). It is limited to the lineage checked (the approved commit and the forks listed above).

## UNKNOWN (no authoritative evidence found)

- That the bytes actually running in production are the bundle built from 4628a279: Forge deployment history carries no commit or digest ("Build Tag N/A"), `forge` exposes no source hash for a deployed version, and the assets digest in the approval is a digest of what the guard packaged, not something the platform reports back. The approval record plus the deployment timestamp make it consistent, not proven.
- Which exact Forge app version string (e.g. 3.x.y) the production deployment carries: `forge deploy list` shows only the major.
- The Marketplace release date of 3.0.0 (API field null; only the listing `lastModified` of 2026-12-05T18:23Z is known). Whether 3.0.0 was submitted from this same artefact is documented by owner records in firsttry-private (r61, r63), not by the platform.
- Whether any pre-2026-12-05 production deployment exists that is no longer listed (the CLI shows "latest deployments").
- The deployed code for the two sites still on major 2 (2.2.0): the 2.2.0 source commit was not located in this check.

## To close the UNKNOWNs (owner or platform side, none done here)
Ask Atlassian developer support for the deployed artifact checksum of the production major 3 deployment; compare it to a reproducible build of 4628a279 using the pinned toolchain; tag 4628a279 (e.g. `prod-3.0.0`) once confirmed.
