# G20 jira:globalPage candidate (R76G/R76H) - NOT MERGED, NOT DEPLOYED, HOSTED ACCESS UNPROVEN

Branch `feature/auditor-globalpage2-r76g` (candidate `feature/auditor-globalpage-r76g` + integration/r76g). Beyond `manifest.yml` and this note it adds the auditor page UI entry and its tests (sections 5-6). Owner approval and a deliberate version bump are required before any use. `ENTERPRISE_AUDITOR_ACCESS` stays default OFF.

## 1. Exact diff (manifest.yml, `modules:` block, after `jira:adminPage`) - two variants
Candidate branch `feature/auditor-globalpage3-r76h` carries VARIANT (b); variant (a) is the same block without the last three lines.
```yaml
  jira:globalPage:
    - key: firsttry-evidence-auditor-page
      title: "FirstTry Evidence (auditor)"
      resource: govGadget2141
      resolver:
        function: get-status-snapshot-fn
      unlicensedAccess:        # variant (b) only
        - unlicensed
```
### Current official text (re-fetched 2026-12-09; the access page says "Last updated Nov 5, 2026") - DOCUMENTED
- jira-global-page module page: `unlicensedAccess` is `List<string>`, "A list of unlicensed user types that can access this module. Valid values are: `unlicensed` and `anonymous`." No YAML example on that page. `key` (unique, `^[a-zA-Z0-9_-]+$`) and `title` required; `resource` + `resolver.function` for Custom UI; "You can only register a single `jira:globalPage` module per app" (a second fails deployment); URL `/jira/apps/{appId}/{envId}`; no default access rule stated.
- access-to-forge-apps-for-unlicensed-users page: lists `globalPage` under Jira modules as supporting `unlicensed` and `anonymous` (the "customer" type is a JSM concept and has no column for Jira modules). Property `unlicensedAccess` is an array of user types on the module; "its absence means that the module does not allow unlicensed users." Other full-page Jira modules (`jira:projectPage`, JSM `queuePage`) do not support it.
- User types: unlicensed = "logged in to their Atlassian account but does not have that Atlassian app license on the site" (AUTHENTICATED); anonymous = "not logged in to an Atlassian account"; customer = limited JSM role; licensed = default access. The page also describes Jira unlicensed users as authenticated users with limited access to a single Jira space (meaning for this app UNVERIFIED).
- Prerequisites: distribution must be "Sharing within organization" or "Sharing" (an app set to "Not sharing" is only installable/accessible by app contributors); with sharing in place, "any user on that site, including unlicensed and portal-only customers, can access the app once it is installed". Atlassian may cache responses up to five minutes; `forge lint` reports misconfiguration and `forge deploy` refuses it.
- Context: `req.context.accountType` is one of `licensed`, `unlicensed`, `anonymous`, `customer`; anonymous callers have accountId `unidentified`; the page documents no `license` context field for unlicensed users. `asUser()` from frontend/backend works only for JSM customers; `asApp()` is allowed for all (higher privilege than the viewer: never return unscoped data).
- CORRECTION history: the R76G note said full-page Jira modules do not support unlicensed access. That was the older page text; superseded by the above.
### Variant decision (OWNER): (a) licensed users only vs (b) authenticated unlicensed auditors
| | (a) licensed only | (b) `unlicensedAccess: [unlicensed]` |
|---|---|---|
| Who can open the page | any Jira-licensed non-admin; grant still required for data | also logged-in people with NO Jira licence on the site (e.g. an external auditor invited without a seat); grant still required for data |
| Anonymous | blocked by platform | still NOT enabled (`anonymous` is deliberately absent); server also refuses `unidentified`/`anonymous` |
| Extra prerequisite | none | app distribution must not be "Not sharing" (a distribution decision, owner approval) |
| Exposure if the guard were wrong | licensed users of the site | every authenticated Atlassian user who can reach the site URL: this is why the guard fails closed and tests are hostile |
| Server-side control (both) | feature switch, verified accountId + installation, persistable identity, FRESH grant read, scope intersection, expiry/revocation re-read each call; no app-level unrestricted retrieval | same, plus guard refuses `accountType` anonymous/customer and `unidentified` before any ledger read; an administrator cannot grant `unidentified` |
Recommendation: ship (a) first if licensed seats for auditors are acceptable; (b) only after owner approval of the distribution setting and staging proof (section 7). Neither variant opens public evidence access.

Minimal on purpose: no `displayConditions`, no `pages`/`sections`, no new function, resource, scope or storage entity. Function key `get-status-snapshot-fn` is 22 characters (limit 23). One `jira:globalPage` in the manifest (grep).

### What "unlicensed" implies for ordinary non-admin people
- Variant (a): a logged-in person with no Jira product licence cannot use the page; the alternatives are an administrator-run export or a licensed seat. Variant (b) removes that limit for authenticated people only.
- Anonymous callers: platform-blocked in both variants and refused by the guard in both (tested, `38_unlicensed_auditor_r76h.test.ts`).
- Page visibility alone grants nothing: every `ft_auditor*` call is decided by the server guard. The page is a render of server answers.

## 2. Permission impact
| Item | (a) | (b) |
|---|---|---|
| OAuth scopes (`read:jira-user`, `read:jira-work`, `storage:app`) | unchanged | unchanged |
| Egress, storage entities, functions, resources | none new | none new |
| Who may invoke the app | licensed users | licensed + authenticated unlicensed users (new population; data still grant-gated) |
| App distribution | unchanged | must be Sharing or Sharing within organization (owner decision) |
| Data returned to a non-admin | only the grant's classes/campaigns (intersection re-read per call) | same |
| `asApp()` use | resolver already reads storage as the app; output is the grant-scoped DTO only | same; page documents `asApp()` runs with higher privilege than the viewer: nothing unscoped is returned |

## 3. Upgrade classification (INFERRED, UNVERIFIED until a deployment shows it)
DOCUMENTED (developer.atlassian.com/platform/marketplace/upgrading-and-versioning-cloud-apps/, page dated Jun 15 2026): for Forge apps the Marketplace major version is incremented "when you specify increase/changed scopes, and/or when you update licensing from free to paid" (customers must manually approve); the minor version is incremented "when you make any other changes not included above that do not require manual approval", available to customers within minutes. Approval scenarios listed: free to paid, additional scopes. INFERRED (the page is silent on modules): adding a `jira:globalPage` is "any other change" with no scope, egress or licensing change, so MINOR and no consent prompt. UNVERIFIED: the Forge CLI's own major/minor deployment-version rule (separate from the Marketplace version) and whether a new module surfaces any prompt; confirm with `forge deploy` to staging and the installation upgrade screen. For variant (b) the same page says unlicensed access needs a Sharing distribution (not a manifest scope change) and lists approval scenarios only for free-to-paid and additional scopes; whether adding `unlicensedAccess` to a module triggers any prompt is UNVERIFIED (the documents are silent), INFERRED minor. Also isolate this change from any scope or licensing change so it cannot turn into a major version by accident. `forge lint` with the public app id is a REQUIRED gate before any package (R68); not run here (CLI is coordinator-side).

## 4. Customer-access implications
- Who can open the page: DOCUMENTED only that licensed, authenticated users are the default; UNPROVEN whether every ordinary non-admin Jira user sees the global page in the Apps menu on a site (product access, not Jira admin, is the expected gate). That is why ALL authority is server-side.
- The page lists nothing for a person without a grant: every `ft_auditor*` call answers one generic refusal (`AUDITOR_ACCESS_REQUIRED`), after the feature switch, verified account id, installation and persistable-identity checks, and a FRESH ledger read. Anonymous callers carry accountId `unidentified`/none: refused (tested).
- Authenticated people with no Jira licence cannot reach the app without `unlicensedAccess` (variant (a)); variant (b) `unlicensedAccess: [unlicensed]` admits them (authenticated only, still grant-gated) and needs a Sharing distribution setting: an owner decision (section 1). `anonymous` is never proposed.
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
3. Users: (a) Jira admin, (b) ordinary non-admin with Jira Software access and a grant, (c) ordinary non-admin WITHOUT a grant, (d) user with an expired grant, (e) user with a revoked grant, (f) a user in a second installation, (g) a user without product access / anonymous.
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
7. G (logged in, NO Jira licence, no grant): variant (a) expected platform block; variant (b) expected page loads and shows NOT_AUTHORISED, no data. G2 (same kind of account WITH a grant, variant (b) only): expected AUTHORISED with exactly the granted classes; record `context.accountType` and whether a `license` field exists in the resolver log. H (anonymous, logged-out browser): expected platform block in both variants; if the page or any data loads for H, SEVERE defect (stop). Account G/G2 also need an `unlicensed` check after expiry and revocation.
8. B2 exports: full class set download succeeds and verifies offline; reduce scope (drop export) in a second tab mid-export: remaining pages refused, nothing downloaded; confirm no archive reuse after revoke.
9. Switch the feature OFF: page shows DISABLED for all.
10. Anything that differs from the local simulation is a defect; do not claim HOSTED until this table is filled with evidence.

### R76H test addendum
`tests/runtime/acceptance/38_unlicensed_auditor_r76h.test.ts` (LOCALLY_REACHABLE): authenticated unlicensed context (`accountType: unlicensed`, no licence field) with a grant is allowed only for the granted class; without a grant, with another person's grant, after expiry, revocation, scope reduction and from another installation it is refused exactly like a licensed viewer; no accountId, `unidentified`, accountType `anonymous` or `customer` are refused on every auditor key even with a grant present; an administrator cannot grant `unidentified`; client-supplied accountType/accountId/licence/tenant/scope claims change nothing; negative control proves the refusals come from the guard. Guard change: `auditorGuard.ts` refuses those contexts before any ledger read (server context only).

Note: `tools/traceability_r76_overlay.json` (G20 row) asserts `jira:globalPage` is ABSENT from manifest.yml; that is true on integration and intentionally false on this candidate branch. If the owner approves the page, update that row together with the manifest.
