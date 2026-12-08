# G20 jira:globalPage candidate (R76G) - NOT MERGED, NOT DEPLOYED, HOSTED ACCESS UNPROVEN

Branch `feature/auditor-globalpage-r76g` (based on `feature/auditor2-r76g`). Only `manifest.yml` differs from the base, plus this note. Owner approval and a deliberate version bump are required before any use. `ENTERPRISE_AUDITOR_ACCESS` stays default OFF.

## 1. Exact diff (manifest.yml, `modules:` block, after `jira:adminPage`)
```yaml
  jira:globalPage:
    - key: firsttry-evidence-auditor-page
      title: "FirstTry Evidence (auditor)"
      resource: govGadget2141
      resolver:
        function: get-status-snapshot-fn
```
Official docs fetched 2026-12-08: developer.atlassian.com/platform/forge/manifest-reference/modules/jira-global-page/ (DOCUMENTED: `key`, `title` required; `resource` + `resolver.function` for Custom UI; `layout` default `native`; `displayConditions` and `unlicensedAccess` optional; ONE `jira:globalPage` per app, a second fails deployment; URL `/jira/apps/{appId}/{envId}`; "the page does not state who can access it by default") and .../platform/forge/access-to-forge-apps-for-unlicensed-users/ (DOCUMENTED: "Forge apps don't run for unlicensed users unless you opt in"; omitting `unlicensedAccess` blocks unlicensed users; `jira:globalPage` supports `unlicensed`/`anonymous` opt-in).
Minimal on purpose: no `unlicensedAccess` (no anonymous or broad unlicensed access), no `displayConditions` (an `isAdmin` condition would defeat the purpose; a visibility condition is cosmetic anyway), no `pages`/`sections`, no new function, resource, scope or storage entity.

## 2. Permission impact
None: scopes stay `read:jira-user`, `read:jira-work`, `storage:app`; same resolver function and resource as the existing gadget/admin page. No new egress.

## 3. Upgrade classification (INFERRED, UNVERIFIED until a deployment shows it)
Adding a module is a manifest change that adds a user-facing surface but no scope or egress: expected a MINOR Forge version (no admin consent prompt, since the consent prompt is driven by new scopes/egress/storage-type changes). The prior note in this repo (manifest comments on scheduledTrigger) makes the same inference. Not verified: Atlassian's versions page was not re-fetched for this note; confirm with `forge deploy` to staging and the installation upgrade screen. `forge lint` with the public app id is a REQUIRED gate before any package (R68); not run here (CLI is coordinator-side).

## 4. Customer-access implications
- Who can open the page: DOCUMENTED only that licensed, authenticated users are the default; UNPROVEN whether every ordinary non-admin Jira user sees the global page in the Apps menu on a site (product access, not Jira admin, is the expected gate). That is why ALL authority is server-side.
- The page lists nothing for a person without a grant: every `ft_auditor*` call answers one generic refusal (`AUDITOR_ACCESS_REQUIRED`), after the feature switch, verified account id, installation and persistable-identity checks, and a FRESH ledger read. Anonymous callers carry accountId `unidentified`/none: refused (tested).
- Unlicensed Jira users (no Jira product access) cannot reach the app at all without `unlicensedAccess`; adding it would be a separate owner decision and is NOT proposed.
- A one-global-page limit: this key claims the app's only `jira:globalPage` slot; a future product page would have to reuse it (use `pages`/`sections`).

## 5. UI entry (NOT implemented; UNPROVEN)
The auditor workspace is mounted by `mountGovernanceSections` -> `mountAuditorAccess` from the administrator flow in `src/gadget-ui/src/main.ts`. Whether a non-admin reaches that mount on the same bundle is UNVERIFIED. A dedicated entry (detect the module via `view.getContext()`, mount only `mountAuditorAccess`, skip the admin-oriented first load) would be a small follow-up change; it was deliberately not written without a hosted page to test against.

## 6. Tests (server-side denial regardless of page visibility) - LOCALLY_REACHABLE
`tests/runtime/acceptance/36_scoped_export_hostile_r76g.test.ts` ("server-side denial is independent of page visibility"): anonymous, `unidentified`, unknown account, other-installation, revoked and expired callers are refused on every auditor read key and both export keys with zero writes. Companion: `34_delegated_auditor_g20.test.ts` (escalation paths, cross-installation, switch OFF, identity OFF).

## 7. Hosted-access test plan (to run on STAGING only, after owner approval) - STATUS: UNPROVEN
1. Deploy the candidate to a staging site; confirm `forge lint` is clean and record the upgrade classification the installation screen shows (minor/major, consent prompt yes/no).
2. Set `ENTERPRISE_AUDITOR_ACCESS=ON` and identity persistence ON on staging only.
3. Users: (a) Jira admin, (b) ordinary non-admin with Jira Software access and a grant, (c) ordinary non-admin WITHOUT a grant, (d) user with an expired grant, (e) user with a revoked grant, (f) a user in a second installation, (g) a user without product access / anonymous (expect: platform blocks; no data).
4. For each: is the "FirstTry Evidence (auditor)" entry visible; does the page load; which key answers what. Expected: only (b) sees data; (c)-(g) see the generic refusal or no page. Record screenshots and resolver logs.
5. Run a scoped export end to end as (b) with: full class set, PACKS+AUDIT_HISTORY, then reduce scope between pages; confirm the session ends.
6. Record anything that differs from the local simulation as a defect; do not claim HOSTED until this table is filled.
