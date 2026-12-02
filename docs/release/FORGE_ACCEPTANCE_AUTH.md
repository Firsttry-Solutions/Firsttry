# Forge acceptance authentication route

Purpose: authenticate the official Forge CLI from GitHub Actions without any credential passing through a chat session or proxy.

## Controls
- Workflow: `.github/workflows/forge-acceptance-auth.yml`; trigger `workflow_dispatch` only; job guard requires `refs/heads/main` in `Firsttry-Solutions/Firsttry`.
- Environment `forge-acceptance` (owner configures in GitHub settings): required reviewer = owner, "prevent self-review" as available, deployment branches = selected branches `main` only, secrets `FORGE_EMAIL` and `FORGE_API_TOKEN` stored as environment secrets (not repository secrets).
- Secrets are mapped as `FORGE_EMAIL` / `FORGE_API_TOKEN` env vars on one step only. Install step runs before and without secrets.
- No repository or PR code executes with secrets: sparse checkout of `.github/forge-cli` (lockfile only), `npm ci --ignore-scripts`, integrity of `@forge/cli@16.0.0` verified against a pinned value, then `forge whoami`.
- Stage 1 = `forge whoami` only. Stage 2 (read-only app identity, environments, installations, version history) is a separate workflow change reviewed after stage 1 passes.
- No deploy, install, licence or data-modifying command exists in the workflow.

## Triggering
GitHub lists and runs a `workflow_dispatch` workflow only when the file exists on the default branch (`main`). The file must therefore reach `main` via a narrowly scoped PR containing only this workflow, its lockfile and this document. The application release candidate (PR #23) is not part of it.

## Cost
Public repository: standard GitHub-hosted runner minutes are free. One short job per run.

## Known limits
- `actions/checkout@v4` and `actions/setup-node@v4` follow the repository's existing tag-pinning pattern; they are GitHub-owned actions, not SHA-pinned.
- The Forge CLI may print the account email in `whoami` output; the API token is never printed by the workflow.
- Secret scoping depends on the owner's environment settings, which the assistant cannot inspect or change.
