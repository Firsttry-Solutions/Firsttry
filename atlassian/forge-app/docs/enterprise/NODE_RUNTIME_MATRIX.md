# Node runtime matrix (R72): analysis, no manifest change

Tags: VERIFIED = read from the official page or repository today (2026-12-08); UNVERIFIED = not established. This branch does NOT change `runtime.name`.

## 1. Forge hosted runtimes (official reference: developer.atlassian.com/platform/forge/function-reference/nodejs-runtime/, fetched 2026-12-08)

| Runtime | Status per page | Notes |
|---|---|---|
| nodejs20.x | End of life: "Node.js 20 reached end-of-life on April 30, 2026" (VERIFIED) | The Dockerfile in the repo root pins Node 20.12.2 (see DOCKERFILE_ROLE.md). |
| nodejs22.x | Supported, no end-of-support date given (VERIFIED); manifest key not spelled out on that page, but it is the value this repo already uses | |
| nodejs24.x | Supported, no date given (VERIFIED); key not spelled out on the page (UNVERIFIED spelling) | |
| nodejs26.x | Supported and "recommended" (VERIFIED); key `nodejs26.x` | Changing the runtime "alone does not trigger a major upgrade" but deploying it to production installs it on all sites (page wording, VERIFIED). |

Not verified: exact dates when 22.x and 24.x leave support (not on the page), Forge CLI minimum version per runtime (CLI docs not fetched; local CLI is 16.0.0, 16.1.0 is latest per its own notice), and whether the Forge CLI emits a deprecation warning for 22.x.

## 2. What this repository has

- manifest.yml: `app.runtime.name: nodejs22.x` (VERIFIED). Production 3.0.0 source (4628a279) also declares nodejs22.x (VERIFIED by `git show`).
- Tooling: every workflow pins Node 22.23.5; `package.json` engines `>=22.23.4 <23`; `.nvmrc` 22.23.5; devcontainer feature 22.23.5 (VERIFIED). So tooling and the declared runtime are both major 22 today.
- Observed in this branch: tests run on Node 22.23.5.

## 3. Restoration baseline recommendation

Keep `nodejs22.x` in the manifest and Node 22 tooling for the restoration baseline: it is supported, matches production 3.0.0 and the CI/lint baseline, and moving the runtime is a separate deploy-affecting decision (it installs on every site on deploy). Revisit only with an owner decision and a hosted staging proof. Node 20 must not be reintroduced (end of life); the stale 20.12.2 Dockerfile is the only remaining reference.

## 4. Isolated compatibility matrix plan (proposal, not executed; no deploy, no spend)

Axes: tooling Node (the Node that runs vitest/tsc/lint/build) x deployed runtime key in the manifest. Run each cell on its own scratch branch or scratch manifest copy, never in the restoration branch, and never against any installed site.

| Cell | Tooling Node | Manifest runtime (scratch copy) | Checks |
|---|---|---|---|
| A (baseline) | 22.23.5 | nodejs22.x | current gates: tests/ci, full suite once, `forge lint` with the public app id, audit policy |
| B | 24.x | nodejs22.x | same suite under newer tooling: finds test/tooling drift independent of the runtime |
| C | 22.23.5 | nodejs24.x | `forge lint` and bundle build only: tests the declared key and CLI acceptance |
| D | 24.x | nodejs24.x | full suite + lint: the next candidate baseline |
| E | 26.x | nodejs26.x | same, recommended runtime per the page |

Gate per cell: zero `forge lint` errors, tsc error set equal to the baseline (105 pre-existing errors on this base), `npm audit` 0, unmocked runtime contract (`RUNTIME_CONTRACT_STRICT=1`) green, `crypto`/`pdfkit` import resolution. Hosted behaviour of a different runtime (UNVERIFIED until a staging proof with owner approval) is the only evidence that a key change is safe; unit tests cannot establish it.
