# S0 scope probe plan (local preparation only; nothing deployed, installed or executed)

Status: PREPARED_LOCAL. Variant `s0-scope-probe` (tools/variants/variants.json) is INERT: manifest delta = read-only granular scopes only; no overlay, so no resolver reaches the probe. `variants/s0-scope-probe/s0ProbePlan.ts` holds the probe table and the response sanitiser.

## Environment decision (owner-only inputs)
No separate, registered, non-production app id, development/staging environment or entitled test site is known to this repository (the registry refuses the three shipped/production ids). Therefore S0 splits:
- **S0-A (zero cost):** group/member, application roles, JSM service desk list / customers / global organisations / per-desk organisations / request types, pagination, identity (no accountId retained) and permission-denial behaviour (baseline vs expanded scopes). Needs: one separately registered NON-PRODUCTION Forge app id, a `development` or `staging` environment, and a Jira site on which that app may be installed. A Free site cannot host S0-B fixtures; whether it can host JSM is a site-plan fact to confirm, not assumed.
- **S0-B (entitled site):** audit records, issue-security scheme members, permission-scheme / role / issue-security fixtures, `permissions/check` for other users (needs Administer Jira). Needs an appropriately entitled disposable site. Cost: owner decision; none incurred.

## Rules
- Baseline (shipped scopes) and expanded (variant scopes) runs use the SAME fixtures and the SAME probe table; difference = scopes only.
- Independent expected result: Jira Permission Helper output, captured out of band as booleans; compared with `verdict()`.
- Retained: endpoint id, status class, classification, count, paging-key names, page size, isLast presence (`sanitiseProbe`). Never: ids, names, e-mails, bodies, URLs with synthetic identifiers, error text.
- Cleanup order: complete testing -> preserve the approved sanitised evidence -> run the authorised delete-all while installed -> verify observable storage deletion -> uninstall -> record platform retention limits.
- Builder: `node tools/variants/build_variant.mjs --variant s0-scope-probe --env <development|staging> --app-id <ari of the separate app> --out <new empty dir>`; it never deploys. Deploy/install/run need separate owner authorisation of app, environment, site, operations and cost.
