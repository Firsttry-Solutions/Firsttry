# FirstTry Forge release guard v3

Fail-closed wrapper around `forge deploy`. Dry run by default.

```
node ft_release_guard.mjs --target dev|public --env development|staging|production \
  --expect-sha <application 40-hex> --expect-guard-sha <guard 40-hex> --repo <candidate checkout> \
  --approval <approval JSON tracked in this repository> [--verify-remote] [--require-signed-approval] [--execute]
node ft_release_guard.mjs ... --print-assets-digest      # prints the digest an approval record must contain
```

Controls
- The guard and the application candidate live on different branches; **both SHAs are pinned**. Guard HEAD must equal `--expect-guard-sha` and the guard repository must be completely clean (tracked and untracked).
- Application HEAD must equal `--expect-sha`; `atlassian/forge-app` must have no tracked changes and no untracked non-ignored files.
- Authorisation is a **committed approval record** (JSON in the guard repository) naming application SHA, target, app id, environment, approver, time and the SHA-256 digest of the built UI assets (`assetsSha256`); public production also needs `productionReleaseApproved: true`. Environment variables are not accepted as authorisation. `--require-signed-approval` additionally demands a verified signature on the approval commit.
- Built UI assets must match the approved digest and contain the application SHA; the copied workspace is re-hashed.
- Only manifest, package files, tsconfig*, `src/` and `node_modules/` are copied to a temporary workspace (no docs/tests); the target app id is substituted only there; the workspace is deleted in `finally` (`--keep-workspace` for inspection).
- `--verify-remote` queries Forge (`FORGE_EMAIL`/`FORGE_API_TOKEN` from the environment) and independently verifies app id, developer space, Marketplace association and the exact environment UUID (`development` maps to Forge key `default`).
- `--execute` requires `--verify-remote`.
- `--manifest <manifest*.yml>` (R76): explicit non-production manifest selection (e.g. `manifest.nonprod-licence.yml`). Refused for `--env production` (also if the approval has manifest fields), refused for paths/`..`/symlinks/untracked files, and the approval must carry `manifestPath` and `manifestSha256` matching the file (verified before any workspace is created). Without the flag the approval must carry no manifest fields (default `manifest.yml`; older approvals unchanged).

Test seam: `FT_GUARD_TEST_GRAPHQL_URL` redirects only the remote lookup (used by the loopback stub in tests).

Limit: the approval record proves what a committed file says, not who committed it. Signature verification (`--require-signed-approval`) and branch protection on the guard branch are what bind it to a person.

## v3 (R77): derived licence configuration and full approval binding

`src/build/licenceBuild.gen.ts` is gitignored and a pure function of the manifest (`app.licensing.enabled`, absent => false; see `tools/gen_licence_build_config.mjs`). The guard no longer trusts it: it **derives** the expected file from the exact manifest bytes being deployed (strict dependency-free reader; ambiguous/flow/quoted/duplicate blocks are refused; cross-checked with the candidate's `yaml` parser when present), compares it **byte-for-byte** with the file in the source tree and again in the deploy workspace (and immediately before `forge`), and refuses on mismatch or if it is missing/non-regular. The expected text uses the manifest file name as provenance label, exactly as the generator writes it.

The approval record must additionally carry (all verified, all required, production included): `approvalId` (unique, 16-128 chars), `expiresAt` (future), `environmentId` (the exact Forge environment UUID; with `--verify-remote` it must equal the remote environment id), `guardSha` (full SHA of the guard **code** commit the approval was made against: must be HEAD or an ancestor of the pinned `--expect-guard-sha`, and `ft_release_guard.mjs` must be byte-identical to that commit - the approval file lives in the guard repository so it cannot name the commit that contains it), `deployedManifestSha256` (the manifest actually deployed, also for the default manifest.yml), `licensingEnabled`, `generatedLicenceConfigSha256` and `buildDigest` (identical to `candidate_binding.mjs`: generated config rendered with label `candidate-manifest`; source closure = `src/**` without `gadget-ui`, + package-lock + tsconfig.json), `packageLockSha256`, plus the existing `applicationSha`, `appId`, `environment`, `assetsSha256`. Variant manifests still need `manifestPath`/`manifestSha256`; production still refuses `--manifest` and manifest fields.

`--print-binding` prints the derived values (an approval draft may carry placeholders for them) so a human reviews them against the candidate binding before approving; the guard never fills them in.

One-time use: `--execute` creates `<ledger-dir>/<sha256(approvalId)>.json` exclusively **before** `forge` runs (default `~/.ft-release-guard/consumed`, override `--ledger-dir`). Dry runs do not consume but are refused once consumed. A failed deploy burns the approval; a new approvalId is required.

Tests: `node --test tools/release/ft_release_guard.test.mjs` (36; the original 22 unchanged in assertions, fixtures extended with the new fields). `forge` is only ever a mock script on PATH.

## v4 (R77, dev/r77-guard-digest): binding digest hv:2 is enforced

The approval must carry `digestScheme` (exactly the hv:2 string of `candidate_binding.mjs`) and `bindingDigest`. The guard recomputes the binding body from the tree (schema, digestScheme, candidate, licensingEnabled, appSha, appId, environment, `guardSha` = approval.guardSha, manifest/licence-config/build/lock hashes, buildDigestKind, `@forge/*` versions from package-lock) with its own recursive canonical JSON and refuses a missing, legacy (hv:1) or different digest. Specific field errors are reported first. `--print-binding` also prints `digestScheme` and `bindingDigest`. Any change to the body or constants in `candidate_binding.mjs` requires the same change here (new guard commit).
