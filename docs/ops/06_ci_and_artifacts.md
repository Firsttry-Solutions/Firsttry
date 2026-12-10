# CI and artifacts (operations notes)

## ripgrep provisioning (R77)

Repository gates (backbone, placeholder, JWT-pattern, pages-branding, readiness, reviewer-demo) require `rg` (ripgrep). It is mandatory: there is no waiver and no stub.

### Observed failure (Core run 48598121545, head c08ff98c)

Job `Forge App Unit Tests` (149386249805) ran on image `ubuntu-26.04` (20261207.23.1, codename `resolute`). In all four attempts `apt-get update` fetched only `packages.microsoft.com`; no Ubuntu archive index was fetched (the `file:/etc/apt/apt-mirrors.txt` mirrorlist line and the `*.archive.ubuntu.com` lines present in the green run 48566083176 / job 149221095692, same image version, were absent). With no Ubuntu `universe` index `apt-get install ripgrep` fails with `E: Unable to locate package ripgrep`. Retrying the same apt path cannot fix a runner whose Ubuntu mirror list is not usable, so the apt dependency was removed rather than retried further.

### Mechanism

`scripts/ci/provision_ripgrep.sh` (called by the `Install ripgrep` step of ci-core, ci-marketplace-pack, marketplace-readiness, reviewer_demo_guard, pages-branding-gate, placeholders-guard and jwt-pattern-gate):

1. If a working `rg` is already on `PATH` (runner image), it is used.
2. Otherwise the pinned upstream release archive (ripgrep 14.1.1, linux x86_64 musl, from the BurntSushi/ripgrep GitHub release) is downloaded (curl, 3 bounded retries, 120 s cap), its SHA-256 is compared with the digest committed in the script (`4cf9f274...4d8e`, equal to the upstream-published `.sha256` asset), extracted, and the installed `rg` must run and report exactly the pinned version. The install directory is appended to `GITHUB_PATH`, so `rg` is available to later steps (not to the same step: a child process cannot change the calling shell's PATH, which is why the workflow steps do not call `rg` after the script; the first attempt, run 48613699810, failed with exit 127 for exactly that reason and the script itself had verified and run the binary).
3. Fail closed: download failure, SHA-256 mismatch, missing executable, wrong version or unsupported platform exits non-zero and fails the job. Nothing is installed on a mismatch.

Bumping ripgrep is a reviewed change to `RG_PIN_VERSION`, the URL and `RG_PIN_SHA256` together.

### Proof

`atlassian/forge-app/tests/ci/ripgrep_provisioning.test.ts` runs the script against local `file://` fixtures: good checksum installs; checksum mismatch, archive without `rg`, wrong version, unavailable download and malformed digest all exit non-zero; and every workflow that installs ripgrep must call the script, must not use `apt install ripgrep`, and must not carry `continue-on-error` or `|| true` on that step. The fixtures are test-only; production always uses the real pinned archive.

### Known limits

The first download depends on reachability of github.com from the runner; if it is unreachable the job fails (by design). A preinstalled `rg` is trusted as part of the runner image (its version is logged).
