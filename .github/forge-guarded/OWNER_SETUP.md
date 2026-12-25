# Owner configuration steps (GitHub web UI; none of this can be done from the agent session)

Do these in order. Nothing here adds a Forge secret. Stop after each numbered block and tell me; I verify read-only where the API allows.

## A. Probe ruleset (before any probe)
1. Repository Settings > Rules > Rulesets > New ruleset > New TAG ruleset.
2. Name `ft-guarded-probe`; Enforcement: Active; Bypass list: EMPTY.
3. Target tags: add patterns `ft-probe-claim/*` and `ft-probe-receipt/*` (include only; no exclusions).
4. Rules: tick Restrict deletions, Restrict updates, Block force pushes. Leave "Restrict creations" UNTICKED (the workflow must create the refs).
5. Create. Do not touch the existing ruleset `Sec`.

## B. Protected environments (no secrets)
For each of `firsttry-guarded-claim` and `firsttry-guarded-deploy` (Settings > Environments > New environment):
1. Required reviewers: tick, add the owner account (up to 6 allowed; one approval suffices).
2. Leave "Prevent self-review" unticked while the owner is the only reviewer (it would block every run). Add a second reviewer later if you want it.
3. "Allow administrators to bypass configured protection rules": UNTICK (where the control is offered).
4. Deployment branches and tags: "Selected branches and tags" > add branch rule `forge-guarded/run` ONLY.
5. Do NOT add any secret or variable now. (Forge secrets go only into `firsttry-guarded-deploy`, and only after the final workflow review and passed probes.)
6. Leave `firsttry-forge-validation` exactly as it is.

## C. After the owner approves the workflow PR (I prepare it; merging needs your exact approval)
1. Merge the PR containing `.github/workflows/forge-guarded-*.yml` and `.github/forge-guarded/*` to main (the workflows refuse to run unless their code equals main).
2. Run the probes: Claude prepares the exact synthetic request (file path and JSON content, fields `probe_id` and `phase`); YOU commit it to `forge-probe/run` in the GitHub web editor (a Verified, signed commit). Claude, the workflow token and every other writer have NO bypass and cannot update that branch. Phase `initial` first (expects 1 winner and 9 confirmed duplicates), then a second request with the SAME `probe_id` and phase `persistence` (expects 0 winners and 10 confirmed duplicates). You re-run failed jobs and then the whole run once on the initial run for the rerun probe.
3. Admin probe: as repository admin run `gh api -X DELETE repos/Firsttry-Solutions/Firsttry/git/refs/tags/ft-probe-claim/<one probe ref name>` (I give the exact name) and tell me whether it was refused.
4. After the probes pass: create the production ruleset `ft-guarded-claims` (same rules on `ft-claim/*` and `ft-receipt/*`), then add FORGE_EMAIL / FORGE_API_TOKEN to `firsttry-guarded-deploy` ONLY.

## D. External enforcement of the execution branch and the reviewed code (this is the real security boundary)
The workflow's own "code equals main" checks are defence in depth ONLY: a commit on the execution branch that edits the workflow can also delete those checks. What actually prevents that is outside the workflow:
1. Ruleset `ft-guarded-branches` (branch ruleset) on `forge-guarded/run` and `forge-probe/run`: Restrict creations, Restrict updates, Restrict deletions, Block force pushes, Require signed commits; bypass list = the repository owner (Repository admin role) ONLY. The agent integration is NOT on the bypass list, so it cannot move these branches. Claude prepares the exact request (path + JSON); the OWNER commits it to the protected branch (GitHub web editor, signed as "Verified"). No bypass is requested for Claude, the workflow token or any other actor.
2. Ruleset on the default branch `main` (a new ruleset; `Sec` is left as is): Require a pull request before merging with 1 approval, block force pushes, restrict deletions. Workflow and helper code only reaches `main` through a PR you approve.
3. Environments `firsttry-guarded-claim` and `firsttry-guarded-deploy`: deployment branch `forge-guarded/run` only, reviewer = you, admin bypass off (section B). Secrets only in the deploy environment.
4. Owner verification before EVERY credential-bearing approval (30 seconds, mobile-friendly): in the pending-deployment screen open the commit and confirm (a) it is your own signed "Verified" commit, (b) it changed exactly ONE file, `.github/forge-guarded/request.json`, (c) the request names the approval commit and candidate you expect. Because only you can push the branch, the workflow/helpers on that commit are exactly those of the previous commit on the branch, i.e. the reviewed revision merged from `main`. If the commit touches any other file: reject the deployment.
5. The signed approval is created with your offline key and expires within 24 hours.
What this does NOT prevent: a repository admin (you) editing rulesets or environments, or a compromised owner account. Those are residual risks of the account, not of the workflow.

## Request transport (replaces the request-file push)
Both workflows are `workflow_dispatch` only and run solely on the locked refs `forge-guarded/run` / `forge-probe/run` (any other ref fails closed). The dispatch inputs are the request; they reach the jobs as one JSON environment value, validated by the same validators as before. The locked branches are never pushed to for requests. A workflow upgrade on a locked branch is an exceptional, owner-authorised operation (not routine ruleset suspension); the in-tree code must equal reviewed `main` or every job refuses.

## Install-only operation (workflow `Forge Guarded Staging Install`)
A separate workflow (`.github/workflows/forge-guarded-staging-install.yml`, same locked ref, same environments, same claim/receipt/replay protection) performs ONE fresh `forge install` of the already-deployed DEV app staging version 3.0.0 onto `one-atlas-y8y2x.atlassian.net` (Jira). The deploy workflow is unchanged and stays deploy-only.
- Approval: one file `atlassian/forge-app/tools/release/approvals/install-<name>.json` in ONE commit on the release guard commit `b13b39af…`, signed by the pinned owner identity, valid at most 24 hours. Exact keys: `approvalId, operation ("install"), applicationSha, appId, environment ("staging"), environmentId, site, product ("jira"), deployedVersion ("3.0.0"), manifestSha256, guardSha, approvedBy, approvedAt, expiresAt`. A deploy approval is refused here, and an install approval is refused by the deploy verifier (unknown fields). Never reuse a consumed deploy approval id.
- Dispatch inputs are the same five as the deploy workflow; `approval_path` must be `install-*.json`. `dry_run` runs the offline verification and the read-only pre-install checks (no installation of any kind on staging; newest staging deployment is exactly 3.0.0; manifest has the DEV app id and no licensing) and installs nothing. `execute` additionally claims the approval, repeats the no-installation gate directly before the install, installs, and verifies exactly one installation (id, site, app, environment, product, version).
- Published output is fixed codes only; raw Forge CLI output is never printed. The JSON shapes of `forge install list --json` and `forge deploy list --json` were not observable offline: unrecognised shapes fail closed, so the dry run is the shape test and may need a follow-up change before execute.
- Not covered: deploy, upgrade, uninstall, production, any other site/app/environment, licence activation or simulation, spend. Cost is covered only to the extent that the candidate manifest has no licensing block.
- Putting this workflow on `forge-guarded/run` is a normal history-preserving update of the locked branch (owner-authorised exceptional procedure) after merge to main; the run refuses unless its code is identical to main.
