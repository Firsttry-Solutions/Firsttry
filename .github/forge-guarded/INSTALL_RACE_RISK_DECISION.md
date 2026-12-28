# Same-major deployment race: narrowly scoped risk decision (DEV staging, synthetic site only)

**Status: PREPARED, NOT DECIDED. No production exception is requested or implied. The race is NOT eliminated.**

## The residual
`forge install --major-version 3` pins the *major* (the CLI queries `versions(first:1, majorVersion:3)` when it starts and sends that version id in the install mutation). If another actor deploys a different build of major 3 to the DEV staging environment between the last gate check and that lookup, that build is installed. Forge exposes no build id, digest or minor version to the CLI, so the workflow cannot name or compare the resolved build at run time. The mutation carries a version id, but the workflow cannot read it back.

## Controls that reduce it (all already in the branch unless marked OWNER)
1. Strongest available identity before the install: signed approval -> claim/receipt/run record -> exactly one Success staging deployment of major 3 inside the deploy run window and none after it (fingerprint recorded).
2. Immediate pre-install repeat of inventory + deployment fingerprint (gate step directly before the install step).
3. Immediate post-install repeat of inventory + deployment list; any change in the fingerprint is `INSTALL_SUCCEEDED_VERIFICATION_INCOMPLETE` and the approval stays consumed.
4. **OWNER (procedural, not enforceable by code): a deployment freeze on DEV app 59d86182-... staging from the moment the install approval is signed until the receipt is read.** Only the guarded deploy workflow may deploy to that environment; no manual `forge deploy`, no other session, no scheduled job. The window is minutes.
5. Scope containment: DEV app, staging environment, synthetic site one-atlas-y8y2x.atlassian.net, free (no licensing), one installation, no upgrade, no production, no customer data.
6. Detection afterwards: a foreign same-major deploy inside the pre/post window is detected after the fact (INCOMPLETE). A foreign deploy that lands *and* finishes between the gate and the CLI's version query, and *before* the post-check, is detected only because it would appear in the post-check fingerprint as a changed/added deployment: it is detected, not prevented.
7. Remediation if it happens: uninstall is an owner action on a synthetic DEV site; no customer impact.

## Not supported by Forge CLI 16.2.0 (checked)
Runtime candidate identification (digest, build id, minor version, version id echo) is not available from `install list`, `deploy list` or `install` output.

## Decision requested from the owner (one)
Accept the residual for the synthetic DEV staging installation under controls 1-7 (including the deployment freeze), or refuse the installation until Forge exposes a build identifier.
