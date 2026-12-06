# Build reproducibility: generated files that `tsc` and `vitest` need

Status: R66 integration owner. Evidence labels: LOCAL_PROVEN = run on a fresh worktree of the branch with no copied generated file (see "Verification").

## Why a clean checkout failed

Four groups of files are **gitignored generated output**. They are not in a fresh clone, yet type-checking and many tests import them:

| Generated file | Ignored by | Written by | Needed by |
|---|---|---|---|
| `src/build/backend_build.ts` | root `.gitignore` rule `build/` | `tools/build_meta.mjs` (also run by the `pretest` script) | `src/resolvers/*`, `src/shared/backend_build_meta.ts`, many tests, `tsc` |
| `src/build/buildIdentityBackend.gen.ts` | `build/` | `tools/gen_backend_build_identity.mjs` | backend build identity, `tsc` |
| `src/gadget-ui/src/build/ui_build_meta.json`, `src/gadget-ui/src/build/buildIdentity.gen.ts` | `build/` | `tools/build_meta.mjs`, `tools/gen_ui_build_identity.mjs` | gadget UI sources, UI identity tests |
| `src/gadget-ui/src/ui_build_meta.ts`, `tools/.build_meta.{json,sh,env}` | `src/gadget-ui/src/ui_build_meta.ts` and `tools/.build_meta.*` in `atlassian/forge-app/.gitignore` | `tools/gen_ui_build_meta.mjs`, `tools/build_meta.mjs` | UI identity, the other generators |
| `src/gadget-ui/dist/app*.js` (the Vite bundle) | `dist/` | `npm run build:gadget` (needs `npm ci` in `src/gadget-ui`, network) | **nothing in `tsc` or `vitest`**: the three tests that look at `dist` skip when it is absent |

`npm test` already runs `pretest` (`node tools/build_meta.mjs`), which writes `backend_build.ts` and `ui_build_meta.json`; but `npx tsc --noEmit` and a bare `npx vitest run` do not, and `buildIdentityBackend.gen.ts`, `buildIdentity.gen.ts` and `ui_build_meta.ts` are only produced by the other generators inside `build:gadget`.

## The command

```
npm run gen:build-artifacts        # node tools/gen_build_artifacts.mjs
node tools/gen_build_artifacts.mjs --check   # only verifies the six required files exist
```

It runs, in the order of `build:gadget`, the repository's own four generators (`build_meta`, `gen_ui_build_meta`, `gen_backend_build_identity`, `gen_ui_build_identity`). They read only `git` (HEAD SHA, commit time) and `package.json`. **No network, no `npm ci`, no committed generated file**: the script fails when it is not inside a git work tree and when a generator did not produce a required file. Values come from the commit, never from the wall clock, so two runs on one commit give the same bytes.

## Verification (LOCAL_PROVEN)

Fresh worktree of the branch (no copied generated file, `node_modules` linked), then `npm run gen:build-artifacts`, `npx tsc --noEmit`, and the tests that need generated files. Measured on branch commit `bce81eaa` (2026-12-06):

| Step in the fresh worktree | Result |
|---|---|
| before generation: `tsc --noEmit` | 103 errors (29 are missing-generated-file errors) |
| before generation: `vitest run` of five build-identity tests | 1 of 5 files fails (`backbone_layer0_instrumentation`, imports `src/build/backend_build`) |
| `npm run gen:build-artifacts` | 4 generators ok, 6 required files present, `git status` clean (nothing tracked changed) |
| after generation: `tsc --noEmit` | 74 errors, **line-for-line identical** to the pre-existing base error set |
| after generation: eight build-identity test files | 8/8 files, 119/119 tests pass |

Results are also recorded in `r65_lane_evidence.md` ("R66 integration owner").

## What this does not do

- It does not build the Vite UI bundle (`src/gadget-ui/dist/app*.js`); `npm run build:gadget` does, with network access.
- It does not change any generator or the shipped artifact.
