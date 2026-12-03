# Forge release guard

Two different Forge applications exist and must never be confused:

| Role | Forge app id | Developer space |
|---|---|---|
| Development (this repository's manifest) | `59d86182-c1c6-49ea-b2fb-6ee5be52b7fc` | `6d2abb3d-da15-44b9-b94d-61236ac2099c` |
| Public Marketplace application | `21f0bae2-05f4-49ab-96a6-cc4f245bde86` | `42bd890c-aab7-448a-8c65-d4d771e54ad1` |

The checked-in `manifest.yml` keeps the development id and is never edited in place. `ft_release_guard.mjs` copies the built app directory to a temporary workspace, substitutes the target id there only, re-checks the result, and deploys from that copy.

## Usage

```
# 1. Build the exact candidate in a clean checkout (npm ci; npm run build:gadget in atlassian/forge-app)
# 2. Dry run (default). Nothing is deployed.
FT_APPROVED_SHA=<40-hex> node atlassian/forge-app/tools/release/ft_release_guard.mjs \
  --target public --env staging --expect-sha <40-hex> --repo <candidate checkout> --verify-remote --print-overlay
# 3. Deploy (only after the owner has approved this exact SHA and target)
... same command plus --execute
```

Rules enforced: HEAD equals `--expect-sha`; tracked files clean; `FT_APPROVED_SHA` equals the SHA; manifest has exactly one app id and it is the development id; `public` + `production` additionally needs `FT_PUBLIC_PRODUCTION_OK=APPROVED:<sha>:<public app id>`; production of the development application is refused; `--execute` requires `--verify-remote`, which checks the developer space and Marketplace association of the target through the Forge GraphQL gateway (`FORGE_EMAIL` and `FORGE_API_TOKEN` from the environment, never stored).

**A production deployment of the public application is a public release action** (Forge can publish the Marketplace version automatically). Keep the production hold until the owner approves the exact SHA in writing.

## Tests

`node --test atlassian/forge-app/tools/release/ft_release_guard.test.mjs` (builds a throwaway git repository; no network, no forge).

## Running in a sandbox

Use `NODE_USE_ENV_PROXY=1` and `NODE_EXTRA_CA_CERTS` for Node behind a proxy. No credentials, tokens or approval values belong in the repository.
