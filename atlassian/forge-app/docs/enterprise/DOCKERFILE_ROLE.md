# Role of the root Dockerfile (R72): evidence and recommendation

Tags: VERIFIED = found in the repository today; UNVERIFIED = not established. Nothing is deleted or changed by this branch.

## What it is
`/Dockerfile` (115 lines, one commit in history: 30537ea4 "regenerate freeze lock", i.e. not authored as part of a release path) is headed "PHASE 3 v1.2 - Reproducible Build Environment" and describes `docker build -t forge-app-build:v3.1`. It is `FROM node:20.12.2-alpine@sha256:a25d5ca6...e7f`, runs `npm ci` and `npm run $BUILD_TARGET` at the repository root, and embeds a verification script that insists on Node 20.12.2 and npm 10.5.0 (VERIFIED).

## Is it used? (grep over the whole repo, excluding node_modules)
- `.github/workflows/*`: no reference to Dockerfile, `docker build` or `forge-app-build` (VERIFIED). No workflow builds or publishes an image.
- `scripts/ft-ci-local` builds `.firsttry/Dockerfile`, a different file, with a `docker build` line (VERIFIED); `.devcontainer/Dockerfile` (Python 3.11 devcontainer, Node 22.23.5 via feature) is also unrelated.
- `scripts/proof/phase3_enterprise_live_proof.sh` only greps the Dockerfile text for "20.12.2" / "npm ci" and logs PASS/WARN with `|| true` (it cannot fail): a documentation-style check, not a build (VERIFIED).
- `scripts/ft_enterprise_audit.sh` greps Dockerfile for `FROM|USER|ENTRYPOINT|CMD` as "container hardening evidence" (VERIFIED).
- `docs/security-review-checklist.md:567` shows `docker build -t firsttry:check -f Dockerfile .` as a reviewer instruction (VERIFIED).
- Release path: `release-manual.yml` and `forge-app-repro-proof.yml` use setup-node 22.23.5, not this image (VERIFIED). The Forge deploy runs from the Forge CLI, not a container (VERIFIED: deployment history shows CLI deployments by a person).

## Problems
1. Node 20.12.2 is end of life (runtime page: EOL 2026-04-30) and is not the Node the project builds with (22.23.5).
2. The base-image digest cannot be verified: the hex string ends `...b4c5d6e7f`, an ascending-pattern tail that looks like a placeholder rather than a real SHA-256 (UNVERIFIED: not fetched from a registry here; if it is invalid, `docker build` fails at pull). The apk packages are pinned to exact versions that Alpine's index may no longer carry.
3. It builds the repository root, not `atlassian/forge-app`, so even if it built it would not produce the Forge bundle.
4. It claims reproducibility (`FORCE_DETERMINISTIC`, touch of all files to the current time, which defeats reproducibility) that nothing verifies.
5. Its existence feeds audit scripts that count it as hardening evidence: a stale, unbuildable file is a misleading claim in a trust/audit context.

## Recommendation (owner decision; not done here)
RETIRE the root Dockerfile (and its two grep-style checks), or, if a reproducible containerised build is wanted, REPLACE it with a new file based on Node 22.23.5 with a digest resolved from the registry at that time, built in a workflow that actually runs. Do not RETAIN it as is: nothing builds it, it targets an EOL runtime, and its pinned digest is unverifiable. Until the decision, keep the file (untouched) and do not cite it as evidence of reproducible builds.
