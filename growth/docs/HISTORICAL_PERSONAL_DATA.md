# Historical personal data: investigation (2026-12-03)

Scope: which deployed versions could have stored Atlassian account IDs (or e-mails) in Forge storage, applicable obligations, and the smallest justified remediation. **No deletion or migration was performed or is authorised.**

## Deployed versions (Forge CLI)
Production: major 11, last deployed 2026-03-14 13:14 UTC (majors 8 to 11 deployed 2026-03-08 to 03-14). Staging: 2026-02-01. Development: this session. The CLI does not record the source commit of a deployment; the newest repository commit before the last production deployment is `d1232b9d` (2026-03-08). The exact production source is therefore **undetermined**; `d1232b9d` is the best available proxy.

## What that source stored (code read at d1232b9d)
| Writer | Reachable in production? | Stored identifiers |
|---|---|---|
| Access review (`ft_runAccessIntelligence_v1`, via gadget action RUN_ACCESS_REVIEW) | Yes (admin gating was added later; any viewer could trigger it) | Snapshot `ft:snapshot:governance:*` and the `ft:snapshot:last:v1` pointer carried `exposure.globalAdmins` and `externalUsers` as **account IDs**, plus counts. **But** at that commit the collector called `GET /rest/api/3/projects/search` (HTTP 404) and `GET /rest/api/3/user/groups?username=` (HTTP 400), and parsed the error bodies: the scan could not produce a snapshot (reproduced against the live API on 2026-12-02; regression test). So a production snapshot holding account IDs from this path is **unlikely, not excluded** (earlier versions before March may have used different calls; not examined). |
| Daily drift monitor (`continuous-drift/detector.ts`, scheduled trigger on every installation) | Yes | Baseline `phase2.baselineSnapshot` has an `admins: [{accountId, email?}]` shape, but its generator returns a mock with empty admins and projects, so **no identifiers are stored**. The code logs `accountId` only inside branches that need a non-empty list. |
| Access-review workflow modules (`src/access-review/*`) | Not registered in the manifest at that commit | Would store reviewer ids if wired; not reachable as a resolver key in this version (resolver inventory test). |
| Development installation (demo site) | Yes | The 2026-12-02 19:22 snapshot (build 6.4.0) holds capped lists of account IDs of demo-site users (test data on an Atlassian demo site). |

## Obligations (Atlassian user privacy guidelines, page last updated 2024-10-30)
Apps storing personal data for Atlassian accounts must report the account IDs through the Personal Data Reporting API (scope `report:personal-data`, cycle 7 days by default), erase on `closed`, refresh on `updated`. Recommended: do not store personal data; fetch at time of use. No manifest or code change to add reporting was made (separate authorisation required: a scope change is a major version).

## Findings
1. The current collector stores no account identifiers (verified by test and by searching the live-data snapshot and pack).
2. No evidence that any production installation holds account IDs, and a mechanism (wrong API endpoints) that makes it unlikely for the March source; **this cannot be confirmed** because production storage cannot be inspected (the developer console does not show production unencrypted storage; there is no CLI) and the production source commit is not recorded.
3. The only known holder is the development/demo installation (test data).

## Smallest justified remediation (proposals; none executed)
- **Now (no change to production):** do not claim "no personal data" for earlier versions. State in the public policy that the current version stores none and that earlier versions are being reviewed (see PRIVACY_REWRITE_DRAFT.md).
- **If the owner wants certainty:** add a one-time, administrator-triggered, read-only "legacy data check" resolver that counts (does not read out) governance snapshots whose payload contains `accountId`-shaped values and reports the count in the owner's own logs, deployed to **development/staging first**; for any hit, a scoped erase action limited to those keys, audit-logged, run per installation by the vendor only with owner authorisation. This needs separate approval because it touches governed storage.
- **Reporting:** only if hits exist, request `report:personal-data` in a major version and run the reporting loop; not needed otherwise.
- **Retention/erasure for the current version:** storage is installation-scoped and removed by the platform on uninstall; the app sets no custom TTL on snapshots (history index capped at 100 entries).
