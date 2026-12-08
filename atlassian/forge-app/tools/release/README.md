# FirstTry Forge release guard v2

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
