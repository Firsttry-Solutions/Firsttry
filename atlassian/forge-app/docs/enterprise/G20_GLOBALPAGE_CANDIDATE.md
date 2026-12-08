# G20 jira:globalPage candidate (R76G) - NOT MERGED, NOT DEPLOYED, HOSTED ACCESS UNPROVEN

Branch `feature/auditor-globalpage2-r76g` (candidate `feature/auditor-globalpage-r76g` + integration/r76g). Beyond `manifest.yml` and this note it adds the auditor page UI entry and its tests (sections 5-6). Owner approval and a deliberate version bump are required before any use. `ENTERPRISE_AUDITOR_ACCESS` stays default OFF.

## 1. Exact diff (manifest.yml, `modules:` block, after `jira:adminPage`)
```yaml
  jira:globalPage:
    - key: firsttry-evidence-auditor-page
      title: "FirstTry Evidence (auditor)"
      resource: govGadget2141
      resolver:
        function: get-status-snapshot-fn
```
Official docs fetched 2026-12-08 (re-fetched in the R76G completion): developer.atlassian.com/platform/forge/manifest-reference/modules/jira-global-page/ (DOCUMENTED: `key` [`^[a-zA-Z0-9_-]+$`, unique] and `title` required; `resource` + `resolver.function` for Custom UI; `layout` default `native`; optional `pages`/`sections` (mutually exclusive), `displayConditions`, `unlicensedAccess` (listed values `unlicensed`, `anonymous`); "You can only register a single `jira:globalPage` module per app", a second entry fails deployment; URL `/jira/apps/{appId}/{envId}`; the page states NO default rule for who can open it) and developer.atlassian.com/platform/forge/access-to-forge-apps-for-unlicensed-users/ (DOCUMENTED: "By default, only licensed, authenticated users of the Atlassian app within which an app runs, can use that app"; omitting `unlicensedAccess` means no unlicensed users; accepted user types `unlicensed`, `customer`, `anonymous`; **full-page Jira modules "do not support unlicensed or anonymous access"** and `forge lint`/`forge deploy` reject unsupported module/user-type combinations).
CORRECTION to the earlier version of this note: it said `jira:globalPage` supports an `unlicensed`/`anonymous` opt-in. The unlicensed-users page says full-page Jira modules do NOT support it, while the module page lists the property; the two pages disagree. Either way this candidate does not use it, and nothing in the design depends on it. The unlicensed-users page is the more specific source: treat the opt-in as unavailable (UNVERIFIED which page is right; a lint run would settle it).
Minimal on purpose: no `unlicensedAccess` (no anonymous or unlicensed access), no `displayConditions` (an `isAdmin` condition would defeat the purpose; a visibility condition is cosmetic anyway), no `pages`/`sections`, no new function, resource, scope or storage entity. Function key `get-status-snapshot-fn` is 22 characters (limit 23, R68 lint note); the module key, resource key and function key already satisfy the documented patterns. Only one `jira:globalPage` exists in the manifest (verified by grep).

### What "unlicensed users" implies for ordinary non-admin people
- A person who is logged in but has no Jira product licence on the site is "unlicensed" in Atlassian's terms: by default the app does not run for them, and this candidate does not opt in. A delegated auditor therefore needs ordinary Jira product access (any licensed user, NOT a Jira administrator). An external auditor with no licence cannot use this page; the alternatives are an administrator-run export or a licensed guest/user seat. That is a customer-access limit, stated honestly, not a defect to paper over.
- Anonymous callers carry `accountId` `unidentified`; the guard refuses them (tested), so even a future platform change that exposed the page would grant nothing.
- Page visibility alone grants nothing: every `ft_auditor*` call is decided by the server guard (feature switch, verified account id, installation, persistable identity, FRESH grant read). The page is a render of server answers.

## 2. Permission impact
None: scopes stay `read:jira-user`, `read:jira-work`, `storage:app`; same resolver function and resource as the existing gadget/admin page. No new egress.

## 3. Upgrade classification (INFERRED, UNVERIFIED until a deployment shows it)
DOCUMENTED (developer.atlassian.com/platform/marketplace/upgrading-and-versioning-cloud-apps/, page dated Jun 15 2026): for Forge apps the Marketplace major version is incremented "when you specify increase/changed scopes, and/or when you update licensing from free to paid" (customers must manually approve); the minor version is incremented "when you make any other changes not included above that do not require manual approval", available to customers within minutes. Approval scenarios listed: free to paid, additional scopes. INFERRED (the page is silent on modules): adding a `jira:globalPage` is "any other change" with no scope, egress or licensing change, so MINOR and no consent prompt. UNVERIFIED: the Forge CLI's own major/minor deployment-version rule (separate from the Marketplace version) and whether a new module surfaces any prompt; confirm with `forge deploy` to staging and the installation upgrade screen. Also isolate this change from any scope or licensing change so it cannot turn into a major version by accident. `forge lint` with the public app id is a REQUIRED gate before any package (R68); not run here (CLI is coordinator-side).

## 4. Customer-access implications
- Who can open the page: DOCUMENTED only that licensed, authenticated users are the default; UNPROVEN whether every ordinary non-admin Jira user sees the global page in the Apps menu on a site (product access, not Jira admin, is the expected gate). That is why ALL authority is server-side.
- The page lists nothing for a person without a grant: every `ft_auditor*` call answers one generic refusal (`AUDITOR_ACCESS_REQUIRED`), after the feature switch, verified account id, installation and persistable-identity checks, and a FRESH ledger read. Anonymous callers carry accountId `unidentified`/none: refused (tested).
- Unlicensed Jira users (no Jira product access) cannot reach the app at all without `unlicensedAccess`; adding it would be a separate owner decision and is NOT proposed.
- A one-global-page limit: this key claims the app's only `jira:globalPage` slot; a future product page would have to reuse it (use `pages`/`sections`).

## 5. UI entry (IMPLEMENTED, LOCALLY_REACHABLE; hosted behaviour UNPROVEN)
- `src/gadget-ui/src/auditorPage.ts`: `isAuditorPageContext(view.getContext())` is true only for `extension.type === 'jira:globalPage'`; `main.ts` checks it right after the bridge probe and, for that module only, hides the administrator layout and mounts `mountAuditorPage` instead (every other module keeps the existing flow; a failing/unknown context keeps the existing flow). The module is therefore never reachable by the current gadget or admin page, and the manifest candidate is not needed for any other behaviour.
- The page reuses `mountAuditorWorkspace` (extracted from `mountAuditorAccess` in `governance/auditorAccess.ts`, behaviour for the administrator gadget unchanged): "my access" (read-only, evidence classes, campaigns, end time), only the lists the grant covers, the scoped evidence-pack download only when export was authorised, and a "Refresh my access" button.
- States, all taken from the server answer to `ft_auditorMyAccess_v1` (unknown or malformed answers fail closed to NOT_AUTHORISED): AUTHORISED, EXPIRED, REVOKED, NOT_AUTHORISED (never granted, other installation, no verified identity: one generic refusal, no hint that a grant exists elsewhere), DISABLED (feature switch OFF), UNAVAILABLE (retryable). If a list or export is refused with expired/revoked/no-access mid-session the page re-asks the server and switches state; an aborted export re-checks the same way. Text is set as text; no timers; the client never sends a scope.
- `ENTERPRISE_AUDITOR_ACCESS` stays default OFF (the page then shows the DISABLED state).

## 6. Tests - LOCALLY_REACHABLE (simulated platform context)
`tests/runtime/acceptance/37_auditor_page_r76g.dom.test.ts` drives the page through the REAL registry and auditor guard with a NON-ADMIN viewer (permission transport answers NOT_ADMIN): ordinary non-admin with a grant (scope/expiry shown, only allowed lists, no export, no scope sent, admin keys never called), export grant, never granted, a different account, expired, revoked (also revoked while the page is open), cross-installation, no identity, feature OFF, scope reduced mid-session (export removed; class dropped), hostile server text, plus pure context/state mapping.

`tests/runtime/acceptance/36_scoped_export_hostile_r76g.test.ts` ("server-side denial is independent of page visibility"): anonymous, `unidentified`, unknown account, other-installation, revoked and expired callers are refused on every auditor read key and both export keys with zero writes. Companion: `34_delegated_auditor_g20.test.ts` (escalation paths, cross-installation, switch OFF, identity OFF).

## 7. Hosted acceptance plan for non-admin access (STAGING only, after owner approval) - STATUS: UNPROVEN, nothing below has been run
1. Deploy the candidate to a staging site; confirm `forge lint` is clean and record the upgrade classification the installation screen shows (minor/major, consent prompt yes/no).
2. Set `ENTERPRISE_AUDITOR_ACCESS=ON` and identity persistence ON on staging only.
3. Users: (a) Jira admin, (b) ordinary non-admin with Jira Software access and a grant, (c) ordinary non-admin WITHOUT a grant, (d) user with an expired grant, (e) user with a revoked grant, (f) a user in a second installation, (g) a user without product access / anonymous (expect: platform blocks; no data).
4. For each: is the "FirstTry Evidence (auditor)" entry visible; does the page load; which key answers what. Expected: only (b) sees data; (c)-(g) see the generic refusal or no page. Record screenshots and resolver logs.
5. Run a scoped export end to end as (b) with: full class set, PACKS+AUDIT_HISTORY, then reduce scope between pages; confirm the session ends.
6. Record anything that differs from the local simulation as a defect; do not claim HOSTED until this table is filled.

### Fixtures and accounts needed (staging site; synthetic people only)
- Site with Jira Software, the candidate deployed to the staging environment (not production), `ENTERPRISE_AUDITOR_ACCESS=ON`, identity persistence ON, at least one committed collection run and one governance campaign with decisions.
- Accounts: A admin; B licensed non-admin, will be granted (read-only, SNAPSHOTS+AUDIT_HISTORY); B2 same person with a second, export grant (all four classes + export) in a later step; C licensed non-admin never granted; D licensed non-admin with a grant that will expire (shortest allowed expiry; wait or advance); E licensed non-admin whose grant is revoked; F a user of a SECOND installation holding a grant there only; G logged-in user WITHOUT Jira product access (unlicensed); H anonymous (logged out browser).
### Steps and expected results (record screenshot + resolver log for each)
1. `forge lint` (public app id) clean; record the upgrade classification the installation screen shows (expect minor, no consent prompt: INFERRED).
2. As A, grant B; open the Apps menu as B: is "FirstTry Evidence (auditor)" listed? Expected: page opens, "Auditor access" panel, only granted lists, no export button, no administrator controls. Record whether a non-admin sees the menu entry at all (UNPROVEN).
3. B opens each list; B tries an ungranted class via the page (not possible by UI; use the resolver log) - expected generic scope refusal.
4. C opens the page: expected NOT_AUTHORISED state, no evidence.
5. D after expiry: expected EXPIRED state; E after revocation: expected REVOKED state; A revokes B while B's page is open: next click switches state.
6. F opens the page on the other installation: expected NOT_AUTHORISED, nothing from the first installation.
7. G and H: expected platform blocks (no page or no app run) and no data; if the page loads for either, that is a SEVERE defect (stop; do not deploy further).
8. B2 exports: full class set download succeeds and verifies offline; reduce scope (drop export) in a second tab mid-export: remaining pages refused, nothing downloaded; confirm no archive reuse after revoke.
9. Switch the feature OFF: page shows DISABLED for all.
10. Anything that differs from the local simulation is a defect; do not claim HOSTED until this table is filled with evidence.
