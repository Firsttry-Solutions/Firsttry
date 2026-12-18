# SUPERSEDED - DO NOT DEPLOY: historical deployment instructions in this tree

Owner decision (R77-CONV-11): this directory is **prohibited as a future authorised deployment source**. Every deploy, install, upgrade, freeze-lock, reviewer-demo or marketplace-submission instruction inside this tree is a historical record and is **not an instruction**. The files are deliberately not edited (they are preserved as evidence); this sibling file supersedes them. The supported source is `atlassian/forge-app/`.

## Historical files that contain deployment instructions (not exhaustive; superseded as a class)

| File | What it says (historical) |
|---|---|
| `AUTHORITATIVE_SOURCE.md` | Declared this directory the "single authoritative source" for `forge deploy` and `forge install --upgrade` (2026-03-08). Carries a SUPERSEDED banner; original text kept below it. |
| `VERSIONING.md` | Release procedure including `forge deploy -e production`. |
| `audit/FINAL_MARKETPLACE_READINESS_REPORT.md`, `audit/GO_NO_GO_CHECKLIST.md`, `audit/REVIEWER_READY_REPORT.md` | Expected/conditional `forge deploy -e production` and `forge install --upgrade` steps. |
| `audit/proof_run_authenticated.sh`, `audit/marketplace_submission/run_marketplace_gate.sh` | Scripts that run `forge deploy` / `forge install --upgrade`. Do not run them. |
| `docs/trust/incident_response.md` | Mentions `forge deploy --environment production` for incident rollback. |

## What the repository evidence does and does not show about past deployment

Facts found in git history and `docs/evidence/` (as of this notice):

- The folder first appears in git history on 2026-03-08 (commit `c2c881c8` is the earliest commit touching it). Its own manifest carries the same Forge app id as the supported app.
- `docs/evidence/20260113T163456Z_24b1cfb6/60_forge_production.txt` records a successful `forge deploy` to the production environment (app version 2.42.0) and a production upgrade on `firsttry.atlassian.net`. Its manifest scope listing (`read:jira-work`, `storage:app`) is consistent with this tree's scopes. **That log does not record which directory it was run from**, and it predates this folder's first appearance in git, so it cannot be attributed to this tree.
- `audit/FINAL_MARKETPLACE_READINESS_REPORT.md` in this tree says `forge deploy -e production` was *expected* to succeed with reviewer authentication, and that an earlier scheduler patch "passed production deployment"; it does not include a deploy log for this tree.
- No deploy log dated after 2026-03-08 that names this directory as the working directory was found.

Unknown (do not assume either way): whether any production or staging deployment was ever made from this exact directory; which source tree is currently deployed to the production environment of the Forge app. The owner can establish the second point from the Forge CLI (`forge deploy` history / `forge environments list`) or the developer console, which is outside this repository.

Nothing here asserts that this tree was never deployed.
