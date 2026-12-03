# FirstTry website: independent release plan (nothing deployed, merged or published)

## Why main is not the deployment route
Production (opsiq.solutions, Vercel project o-ps-iq) currently runs `release/agency-calculator-suite-r27` at 9ec797f3 (deployments dpl_DATbBW6z...). `main` is 115 commits ahead of that commit (API routes, auth, billing, scheduler), has `git.deploymentEnabled.main=false` in vercel.json, and the main-deploy hook is gated by `redeploy_after_migration=YES`. Deploying main would release unrelated application changes.

## Candidate (narrow route, follows the precedent in docs/opsiq/product/AGENCY_CALCULATOR_SUITE_RELEASE_CANDIDATE.md)
* Branch `release/firsttry-evidence-website`, exactly one parent chain from the live commit 9ec797f3 plus three commits: the FirstTry product area and static assets, the `/evidence` -> `/firsttry-evidence` 308 and clean-URL rewrites, sitemap and attribution/analytics path entries; then two fixes. OpsIQ header/footer, vercel.json, database, scheduler and every API route are untouched.
* Review-only mirror against current main: draft PR arnab-netizen/OPsIq#742 (so the repository's pull_request CI runs). #739 (base feature/opsiq-evidence-tab) is superseded by #742 for CI purposes.
* Release action (when authorised): production-target deployment from the exact SHA via the Vercel deployment API with a GitHub `gitSource` (org, repo, ref, sha), `target: production`; no deploy hook, no merge, no main deploy. Pre-flight: branch tip equals authorised SHA; tree diff against live lists only FirstTry paths, next.config.ts, sitemap.ts, AttributionCapture.tsx, public-page-analytics.ts and tests. Staged `--skip-domain` is unavailable through the connector, so the deployment is the go-live moment.
* Rollback: `request_rollback` to dpl_DATbBW6z5it36FGTwKsCu6MNnpm4 (current live, READY). The candidate writes no data.

## Claims
The released Marketplace version is not the version that contains group-to-project analysis. The resources page, every guide and the demo now state that the demo, sample pack, verifier and access analysis belong to a version in development. The product homepage states only generic released behaviour.

## Deferred
OpsIQ header/footer cross-links to FirstTry (in PR #742 only); Search Console dispatch (needs merge to main for the WIF condition); contact registration; Marketplace utm attribution is unverified.
