# Cross-platform fixture contracts (WS6, XP20-XP23) - FIXTURES ONLY, no platform support is claimed

Branch `dev/r77-ws6-xplat` from `dev/r77-lineage-int` 4b1231ed. Nothing here is wired into the product runtime, the Forge manifest, any scope, any dependency or any external system. Forge has no egress: there is no `@forge/network`, no network call and no credential in this slice (guarded by `tests/domain/platform/noEgress.test.ts`). Every fixture value is invented; shapes follow public API documentation. Owner decision G-ARCH (hosted architecture) is a prerequisite for any non-Atlassian-runtime ecosystem and is NOT taken here.

Labels: RE-FETCHED = fetched from the official page on 2026-12-10 in this session; RESEARCH-NOTE = taken from `priv/xplat/*_feasibility.md` (earlier-session verification, host not reachable now, NOT re-fetched); UNVERIFIED = not confirmed in any fetched official text. A mapper treats UNVERIFIED fields as assumptions and discloses them.

## What exists (all under `atlassian/forge-app`)

| Piece | Files | Tests |
|---|---|---|
| Neutral grant type: `NormalisedGrant` (principal pseudonym, `ResourceRef`, effective level, provenance DIRECT/GROUP/INHERITED/UNKNOWN, ACTIVE/ELIGIBLE, coverage), validation, ordering | `src/domain/platform/normalised.ts`; four new ids added to `PLATFORM_IDS` in `contracts.ts` | all adapter tests |
| 1 JSM: collector + `PortalExposure` policy | `adapters/jsm.ts`, `tests/support/platform/jsmFixtures.mts` | `jsm.test.ts` |
| 2 Bitbucket: three workspace-permission payloads | `adapters/bitbucket.ts`, `bitbucketFixtures.mts` | `bitbucket.test.ts` |
| 3 M365: subscribedSkus, usage CSV, users; neutral licence-waste calculator | `adapters/m365.ts`, `licenceWaste.ts`, `m365Fixtures.mts` | `m365.test.ts` |
| 4 GitHub collaborators + Copilot seats; GitLab members/all + billable members; Entra role shapes + stale-privilege policy | `adapters/{github,gitlab,entra}.ts`, `vcsEntraFixtures.mts` | `githubGitlabEntra.test.ts` |
| 5 Neutral boundary ratchet | `neutralBoundary.test.ts`, `neutralBoundaryAllowlist.json` | same |
| 6 No egress | - | `noEgress.test.ts` |

Reuse (no parallel types): `ResourceRef`, `PlatformActorRef`/`derivePlatformActor`, `Coverage`, `collectPages` (JSM), `makeEvidenceRecord`, `summariseAccess`, `parseLicenceRequest`/`formatMinor`/`MAX_COUNT`/`POTENTIAL_LABEL`/`PRICE_NOT_ENTERED` from `enterprise/finance/licenceReview` (no file under `src/domain/enterprise` is modified). `licenceWaste.ts` is deliberately not re-exported from `index.ts` so importing the platform index does not load the finance module.

## Field status per dataset

### JSM (rank 1)
Sources: https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-servicedesk/ , .../api-group-requesttype/ , .../api-group-organization/
| Dataset | Status |
|---|---|
| `GET /rest/servicedeskapi/servicedesk`: `id, projectId, projectName, projectKey, _links`; paged `values,start,limit,size,isLastPage`; scopes `read:servicedesk-request` / `read:servicedesk:jira-service-management` | RE-FETCHED |
| `GET /rest/servicedeskapi/servicedesk/{id}/requesttype`: `id,name,description,helpText,issueTypeId,serviceDeskId,portalId,groupIds,icon`; scope `read:requesttype:jira-service-management`; "hidden request types are filtered out by default" for `searchQuery` | RE-FETCHED (path of the per-desk endpoint is stated on the request-type page; its own page not shown) |
| `GET /rest/servicedeskapi/organization`: `id,name,scimManaged`; scope `read:organization:jira-service-management` | RE-FETCHED; `uuid` not visible, not used |
| Per-desk organisation endpoint response | UNVERIFIED (not visible), not called |
| Request type `practice` field | UNVERIFIED (not visible), not used |
| A REST field exposing the project customer-access setting (public sign-up / open / closed) | UNVERIFIED: the policy takes it as an owner-supplied input and reports `PORTAL_ACCESS_SETTING_UNKNOWN` otherwise. Option names come from RESEARCH-NOTE (jsm_feasibility.md); the support.atlassian.com page was not reachable |
| Restricted request types not returned to non-admin readers | RESEARCH-NOTE (REST docs quote); handled as `REQUEST_TYPE_LIST_NOT_COMPLETE` unless `readerIsAdmin === true` |
| `groupIds` | They are request-type GROUPS shown on the portal (a display category). They are NOT read as an access restriction (tested) |

PortalExposure findings: `PORTAL_PUBLIC_SIGNUP` HIGH, `PUBLIC_PORTAL_EXPOSES_REQUEST_TYPES` HIGH, `PORTAL_OPEN_ACCESS` MEDIUM, `PORTAL_CLOSED` INFO, `PORTAL_ACCESS_SETTING_UNKNOWN` UNKNOWN, `REQUEST_TYPE_LIST_NOT_COMPLETE` UNKNOWN, site-level `ORGANIZATIONS_SITE_WIDE` INFO and `ORGANIZATION_SHARING_SETTING_NOT_READABLE` UNKNOWN. Customer accounts, e-mail addresses and descriptions are never read or copied. Overall coverage is never COMPLETE. Reading these endpoints would need new JSM scopes (owner approval, new major version); not requested here. Whether the app already holds any JSM scope is UNVERIFIED.

### Bitbucket Cloud (rank 2)
Sources: https://developer.atlassian.com/cloud/bitbucket/rest/ (the page fetched 2026-12-10 returned only its title, so nothing below is RE-FETCHED). RESEARCH-NOTE (bitbucket_cloud_feasibility.md): workspace permission levels owner/collaborator/member; repository levels admin/write/read; "effective permissions ... does not distinguish between direct and indirect (group) privileges"; scopes `read:workspace:bitbucket`, `read:repository:bitbucket`, `read:permission:bitbucket`. Payload field names (`type`, `permission`, `user.uuid`, `repository.uuid`, `values`, `next`) are UNVERIFIED against the live docs. Every mapped grant has `source: UNKNOWN`; no code path yields another value (tested with a payload that lies about provenance). Licensing/listing for Bitbucket Forge apps is unresolved (gate G-BB): fixtures only.

### Microsoft 365 (rank 3)
`subscribedSkus` (fields `skuId, skuPartNumber, capabilityStatus, consumedUnits, prepaidUnits{enabled,suspended,warning}`, `LicenseAssignment.Read.All`), `getOffice365ActiveUserDetail` CSV (`Reports.Read.All`), users `assignedLicenses` (`User.Read.All`): RESEARCH-NOTE (microsoft_365_feasibility.md, entra_id_feasibility.md); learn.microsoft.com was not reachable now. UNVERIFIED: exact CSV column order/spelling per tenant (parser is header-driven, requires only `User Principal Name`), that `prepaidUnits.enabled` is the billed quantity for every SKU (free and trial SKUs also report units, so a unit count is never a saving), behaviour when the tenant conceals user names in reports (rows then do not join; holders are reported unattributed). Calculator rules: price only per product and only when the owner types one (`parseLicenceRequest` rules, minor units, no float); no built-in price table; non-Enabled SKUs have no comparable unit count; consumed above enabled is over-consumption not negative waste; blank activity proves inactivity only if the report window covers the threshold; unattributed or undecidable holders turn an inactive count into a LOWER_BOUND; results carry "POTENTIAL, UNVERIFIED".

### GitHub, GitLab, Entra (ranks 4-6)
RESEARCH-NOTE only (docs.github.com, docs.gitlab.com, learn.microsoft.com not reachable now). GitHub collaborators `role_name` is the highest role over all sources (quoted in the note) so source=UNKNOWN. GitLab `/members/all` returns the highest effective access level, so source=UNKNOWN; levels 0/5/10/15/20/30/40/50/60 from the note; `billable_members` is top-level-group only and needs Owner. Entra active role assignments carry no provenance (UNKNOWN); eligibility instances carry `memberType` (Direct/Group/Inherited) which is mapped, unknown values stay UNKNOWN. UNVERIFIED: the Copilot seat response shape and the meaning of a null `last_activity_at` (treated as activity UNKNOWN, never inactive); the GitLab `last_activity_on` date format (null treated as never active, so GitLab passes a 3650-day window); the Entra `isPrivileged` role-definition property (absent = unclassified, not flagged); `signInActivity` needs P1/P2 (absent = UNKNOWN, never stale). Roles held by groups or service principals are not resolved to people (skipped and disclosed).

## Boundary ratchet (item 5)
`neutralBoundary.test.ts` scans `src/domain` outside `platform/adapters/` for platform vocabulary in code (comments excluded; wider pattern than `tools/measure_portability.mjs`, which counts only "jira|atlassian" and includes comments). Existing offenders (68 files at the original base; 69 after the lineage-int merge added finance/realisedSavings.ts) are frozen in `neutralBoundaryAllowlist.json`, which may only shrink (stale entries and new offenders both fail; ceiling 69). One registry exemption: `platform/contracts.ts` (the platform-id list). No listed file is refactored in this slice.

## Evidence and gaps
Evidence class for every item: fixture-tested; CI on the exact commit is pending. Not supported, not claimed: any real tenant of any platform; any collection by the product; transport, pagination links or auth for Bitbucket, M365, GitHub, GitLab, Entra (mappers take already-fetched pages); nested group expansion; effective-permission evaluation; JSM customer lists, per-desk organisation membership and the customer-access setting; any write path; any price or saving figure; hosted architecture; marketplace listing or licensing for any non-Jira platform; demand or revenue. XP23 (independent command centre, per-marketplace metrics) is NOT started: it is gated on XP22 verdicts and owner approval.
