# G20 jira:globalPage unlicensed-access variant: distribution and caching analysis (R76H)

Status: analysis only. No manifest, distribution, login or production change. Labels: DOCUMENTED (official page, fetched 2026-12-09), INFERRED (reasoned from documents or our code), UNKNOWN (only the developer console, Atlassian support or a hosted test can show).
Sources: developer.atlassian.com/platform/forge/distribute-your-apps/ ; /platform/forge/access-to-forge-apps-for-unlicensed-users/ ; /platform/marketplace/listing-forge-apps/ ; /platform/forge/manifest-reference/modules/jira-global-page/.
Not retrievable (404 on the guessed URLs): forge-bridge reference and platform/forge/listing-forge-apps. Bridge `invoke` caching behaviour is therefore UNKNOWN.

## 1. What "distribution" means and FirstTry Evidence's status

DOCUMENTED. Three statuses, set on the Distribution page of the developer console (Distribution, Distribution controls, Edit):
- Not sharing: app contributors only, via the Forge CLI. Use while building and testing on your own sites.
- Sharing within organization: anyone with the installation link who belongs to an organization the app owner belongs to. Restricts who can install or upgrade to admins in the owner's organization.
- Sharing: anyone with the installation link (or app ID). Used for apps shared outside the organization and apps being prepared for Marketplace listing. Installing user must be an admin of the target site.
- "Apps set to Sharing within organization can't be listed on Marketplace." "Set the distribution status to Sharing before you submit your app for listing."
- Unlicensed access (jira:globalPage `unlicensedAccess`) requires a sharing status: apps with Not sharing "can only be installed and accessed by app contributors".

Relation to a Marketplace listing (listing 3096130889):
- DOCUMENTED: Sharing must be enabled before submission. Two pages then say, in different words: apps "submitted for listing or that include a license in the manifest can't be shared through an installation link" (distribution page), and "once you've listed an app on the Marketplace, you won't be able to distribute the app via the developer console" (listing page). The listing page tells vendors to copy the code into a new unlicensed app to keep testing.
- INFERRED: a listed app is installed through Marketplace, not through console installation links; the console distribution status is a separate setting that was required to be Sharing at submission. Whether listing leaves the field at Sharing, locks it, or hides it is not stated.
- UNKNOWN: the current distribution status of FirstTry Evidence, whether the console still lets the owner edit it, and whether editing it is permitted for a listed or licensing-enabled app. Only the developer console (Distribution page) shows this. Do not assume Sharing is already set because the app is listed.
- UNKNOWN: whether `unlicensedAccess` is honoured at runtime for installations that came through Marketplace when the console status is not Sharing.

## 2. Transitions

- DOCUMENTED: "You can stop sharing your app at any time" (select Not sharing, Save changes); "You can start sharing again any time". Sharing to Sharing within organization is allowed; existing installations "continue to work for all users on those sites".
- DOCUMENTED: generating a new installation link invalidates the previous link and "can't be undone".
- DOCUMENTED: users who already installed "can generally continue to use it"; owners can "continue to upgrade existing installations regardless of sharing status" (bulk upgrade, rolling releases).
- DOCUMENTED: major version updates "may require users and admins to re-consent or review the changes before upgrading"; permission changes remain subject to admin approval and the app keeps its previously approved permissions until approved. Bulk upgrades without approval are limited to updates that do not escalate privilege.
- INFERRED: adding a `jira:globalPage` module (new module, no new scope) is a manifest change that produces a new app version; our scopes stay read:jira-user, read:jira-work, storage:app, so no permission re-consent is expected, but whether a new module alone triggers a consent prompt or a major version is UNKNOWN. Verify with a non-production environment first (`forge deploy -e staging`, upgrade of a staging install).
- UNKNOWN: whether Marketplace listing/approval review is triggered for a new module on an already listed app. The listing page says only that decisions take about one week for a submission; it does not address versions.
- Reversibility: the status itself is DOCUMENTED as reversible. Anything already exposed during a Sharing period (links handed out, installs made) is not recoverable by switching back; DOCUMENTED that Not sharing stops new installs by link and existing installs continue (INFERRED from "can generally continue").

## 3. Security impact of Sharing and interaction with unlicensedAccess

- DOCUMENTED: Sharing lets any Atlassian user holding the link or app ID attempt to install, but the installer must be an admin of the target site and chooses the site. Nothing says the app is automatically exposed on non-listed sites. Link control: generating a new link kills the old one.
- INFERRED: the exposure of the code is the same as the Marketplace listing (app ID is public); the real new risk is the installability by sites outside the listing flow (no Marketplace licence record). Our licence handling then treats such an install as unlicensed/never licensed: free floor only, no premium activation.
- DOCUMENTED: `unlicensedAccess` takes `unlicensed` and/or `anonymous` for jira:globalPage (the app-level page also lists `customer`); omitted means no unlicensed access. By default only licensed authenticated users can use the app. Anonymous callers have accountId `unidentified`; the frontend bridge makes unauthenticated requests; `asUser()` works only for JSM customers; `asApp()` runs with the app service account, so "do not return any data ... you do not wish to expose to less privileged users".
- Our guard (IMPLEMENTED, CI-proven tests 38/39, LOCALLY_REACHABLE only): refuses `unidentified`, accountType anonymous or customer before any ledger read; requires a live in-scope grant for everyone else; reads accountType/accountId/installation only from `request.context`. Recommended manifest value if ever used: `[unlicensed]` only, never `anonymous` or `customer`.
- UNKNOWN (hosted): the exact context an authenticated unlicensed user receives on jira:globalPage for our resolvers (the docs list no `license` field); that `context.accountId` is the real account id for unlicensed users (DOCUMENTED yes for authenticated; hosted proof absent); whether admins can restrict unlicensed visibility via displayConditions (a display condition is a UI nicety, never an authorisation control here).
- Residual risk if enabled: every auditor resolver key is reachable by unlicensed authenticated users of the whole Jira site, not only grantees; protection is the grant check alone (all other resolvers keep their own administrator or licence checks). Any resolver reachable from that page must be audited for `asApp()` data returned without the grant check; the module must expose only the ft_auditor* keys.

## 4. Caching

DOCUMENTED, verbatim: "Atlassian apps may cache invocation responses for up to five minutes" and "may cache invocation responses for up to ~5 minutes, so validate after that." Both sentences sit in the context of opting in (a change in the manifest or in unlicensed-access setting becomes visible only after the cache expires). The page does not say which requests are cached, does not mention page loads, static resources, resolver invoke, or the bridge, and offers no way to avoid it.
- INFERRED: "invocation" may mean a function/module invocation response, which would include resolver `invoke` responses; it may equally mean only the module-access (can this user open this module) decision. The page does not distinguish. Treat resolver `invoke` responses to unlicensed callers as potentially cacheable until Atlassian says otherwise.
- UNKNOWN: cache key (per user? per installation? per payload?), whether licensed callers are affected, whether `Cache-Control` from the function is read (Forge functions return values, not HTTP headers; we have no header control), and whether the cache can serve a response across different users. A cross-user cache hit would be a disclosure risk and is the main thing to ask Atlassian (developer community / support).
- Mitigations (design; none is code-changed in this slice, because strict allowlists `only(p, [...])` reject unknown fields and any change needs owner approval):
  1. Licensed-only variant first (a): no `unlicensedAccess`, so the documented caching context does not apply. Recommended.
  2. If unlicensed access is later enabled: per-request nonce (client random 128 bit) as an allowed extra payload field on every ft_auditor* read, so identical requests differ; this helps only if the cache is keyed on the payload (UNKNOWN). Server-side it must be ignored for authorisation and must not be stored.
  3. Responses must never contain data that depends on a decision other than the caller's own grant at that moment; sensitive pages (export open/page) bound to plan hash and grant revision already bind the content to the grant; the stored audit event is written on every call that reaches the function, so a cache hit leaves NO audit event: absence of an event for a displayed page is itself an indicator (INFERRED). Decide whether that gap is acceptable for evidence reads (owner decision).
  4. Short grant expiry for unlicensed auditors (at most hours) bounds exposure to the cache window; revocation takes effect for any request that reaches our function immediately.
  5. Export remains guarded per page; a cached page response would be at worst a repeat of bytes the grantee already legitimately received within the previous five minutes (INFERRED, UNKNOWN cross-user).

## 5. What the tests prove

tests/runtime/acceptance/39_auditor_revocation_no_cache_r76h.test.ts (through the real registry and guard, synthetic actors, accountType unlicensed), plus 38_ and 34_delegated_auditor_g20 export tests:
- LOCALLY_REACHABLE: an identical request that succeeded is refused after scope reduction, after revoke and after expiry; a grant added after a refusal is honoured by the next identical request (refusals are not remembered).
- The auditor ledger is read on every call (spy on the store; count constant and at least 1 for allowed and refused calls); no guard-path memo.
- Export pages re-authorise per page: identical page request succeeds twice, is refused after revoke; export open is refused after revoke.
- NOT proven (hosted-only): whether Atlassian caches invocation responses for unlicensed callers, which requests, the cache key, cross-user behaviour, accountType/accountId delivered on a real jira:globalPage to an unlicensed user, consent/approval behaviour of a manifest change, distribution-state behaviour for a listed app. The tests prove only that any request reaching our function is decided afresh, so stale answers can come only from an Atlassian-side cache.

## 6. Owner decisions

1. Confirm in the developer console (read-only look): current distribution status of FirstTry Evidence and whether the Distribution page is editable for the listed app. Do not change it.
2. Proceed with licensed-only auditor access (a) first? Recommended yes.
3. Ask Atlassian (developer community / support) the five UNKNOWN cache and consent questions in section 4 and section 2 before any unlicensed variant.
4. If (b) unlicensed is pursued: approve `[unlicensed]` only, nonce design, short expiry, an acceptable "no audit event on cache hit" gap, and a staging-only hosted proof (staging install, `forge deploy -e staging`) before any production change.
5. Approve the Marketplace re-submission/review path for the version that adds the module, if Atlassian says a review applies.

## 7. Recommended sequencing

1. (a) Licensed-only auditor access: no manifest distribution change, no caching exposure. Ship and prove first.
2. Console status check (decision 1) and Atlassian clarifications (decision 3), no cost, no change.
3. Staging-only hosted proof of the jira:globalPage module with `unlicensedAccess: [unlicensed]` on a non-production app copy (the listing page's own advice for tests: copy the code into a separate unlicensed app), measuring cached versus fresh responses and context fields.
4. Only then, with owner approval, (b) in production.
