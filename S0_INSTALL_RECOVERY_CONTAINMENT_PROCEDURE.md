# S0 install: recovery, containment and uninstall procedure (untracked working note; no action in it is performed by Claude)

Scope: DEV app 59d86182-c1c6-49ea-b2fb-6ee5be52b7fc, staging environment 84a4fd46-1d6f-4df2-8e15-7fb9529974a0, synthetic site one-atlas-y8y2x.atlassian.net, product Jira, candidate 89d1026a (deployed 3.0.0). Free, licensing disabled. No production, no customer data.

## Outcomes the guarded install can record (receipt `deploy_job_result`; only VERIFIED is success)
| Outcome | Meaning | Owner action |
|---|---|---|
| INSTALL_SUCCEEDED_VERIFIED | exit 0, exactly one matching installation (env staging, resolved site host, Jira, major 3), deployment fingerprint unchanged | none; start hostile acceptance |
| INSTALL_SUCCEEDED_VERIFICATION_INCOMPLETE | an installation was observed but verification did not complete (mismatch, unresolved site, deployments changed, command failed while an installation exists) | reconcile (below); approval stays consumed |
| INSTALL_OUTCOME_UNKNOWN_RECONCILE_REQUIRED | no installation observed and no definitive rejection (killed/timeout, non-definitive CLI failure, exit 0 with empty inventory, unreadable inventory, re-run, cancelled/skipped job) | reconcile (below); approval stays consumed; the install may still land |
| INSTALL_FAILED | definitive rejection (INSTALL_REJECTED / DEPLOYMENT_NOT_FOUND) AND empty readable inventory | confirm empty inventory once more after a few minutes, then a NEW inst- approval may be signed |
| INSTALL_NOT_ATTEMPTED | install command never reached after a claim | new inst- approval id needed |

No outcome is ever retried automatically. The `prior` gate refuses any new install approval while an earlier inst- claim has no FAILED / NOT_ATTEMPTED / VERIFIED receipt, unless your signed approval lists that earlier id in `reconciledInstallApprovalIds`.

## Reconciliation (owner or Duet-with-owner-credentials, read-only first)
1. Freeze stays on. Do not deploy to staging.
2. Establish truth: Jira site Settings > Apps > Manage apps (one-atlas-y8y2x) shows FirstTry installed or not; and/or `forge install list -e staging --app-id-override 59d86182-... --json` from an owner machine. Record installation id, version shown.
3. Installation present and matches (site, Jira, staging, major 3): treat S0 as installed; the guarded receipt stays INCOMPLETE/UNKNOWN as an honest record; do not sign another install approval; proceed to acceptance.
4. Installation present but mismatching or from an unexpected deployment: containment = uninstall (below), then investigate why a foreign deployment landed.
5. No installation after at least 15 minutes (the CLI polls an async task): list the earlier inst- id in `reconciledInstallApprovalIds` of one new, newly-signed approval (new inst- id) — the signature is the recorded reconciliation.

## Containment / uninstall (NOT performed now; owner-run only if reconciliation requires it)
- Jira UI: Settings > Apps > Manage apps > FirstTry (staging) > Uninstall; or CLI: `forge uninstall -e staging -s one-atlas-y8y2x.atlassian.net -p Jira --app-id-override 59d86182-c1c6-49ea-b2fb-6ee5be52b7fc` (flags verified present in pinned CLI 16.2.0; `--installation-id` exists as an alternative).
- Consequence of an uninstall of an app that was installed by the guarded flow: the claim/receipt tags for that approval id stay (create-only), so the id is never reusable; a later install needs a new inst- id and the existing deploy workflow gate (refuses deploys while an installation exists) is unaffected once uninstalled.
- Data: the synthetic site only; app storage for the installation is removed by Atlassian on uninstall. No customer data exists on the site.
- Disable path without uninstall: Jira Manage apps > FirstTry > Disable is not offered for Forge apps in all cases; treat uninstall as the containment action.

## Residuals (accepted for S0 only by the owner)
Same-major deployment race (detected after, not prevented; freeze required from before signing until receipt verification); Forge shows no build digest/minor version; per-site "identity" installations or other real server shapes unverified until the hosted dry run; listing lag after an accepted install unmeasured; after the install the deploy workflow's staging inventory gate refuses further staging deploys and nothing uninstalls automatically.
