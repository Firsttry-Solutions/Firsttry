# Verified platform contracts (R77 re-verification)

Fetched 2026-12-09 through a web-fetch tool from the official pages below (page "acquired" dates are the tool's cache dates, shown per row). VERIFIED = the fact appears in the fetched official text or its sample response. UNVERIFIED = not present in what was fetched; the adapter treats it as an assumption and discloses it. No platform support is claimed; fixtures are invented values in verified shapes.

Sources (all fetched 2026-12-09):
- https://learn.microsoft.com/en-us/rest/api/azure/devops/core/projects/list?view=azure-devops-rest-7.1
- https://learn.microsoft.com/en-us/rest/api/azure/devops/security/security-namespaces/query?view=azure-devops-rest-7.1
- https://learn.microsoft.com/en-us/rest/api/azure/devops/security/access-control-lists/query?view=azure-devops-rest-7.1
- https://learn.microsoft.com/en-us/rest/api/azure/devops/graph/groups/list?view=azure-devops-rest-7.1
- https://learn.microsoft.com/en-us/rest/api/azure/devops/graph/memberships/list?view=azure-devops-rest-7.1
- https://learn.microsoft.com/en-us/rest/api/azure/devops/ims/identities/read-identities?view=azure-devops-rest-7.1
- https://learn.microsoft.com/en-us/rest/api/azure/devops/audit/audit-log/query?view=azure-devops-rest-7.1
- https://learn.microsoft.com/en-us/azure/devops/integrate/concepts/rate-limits?view=azure-devops
- https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/rest/samples?view=azure-devops
- https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-space-permissions/
- https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-space/
- https://developer.atlassian.com/cloud/confluence/rest/v2/intro/
- https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-group/
- https://developer.atlassian.com/cloud/confluence/rate-limiting/
- https://developer.atlassian.com/platform/forge/manifest-reference/scopes-product-confluence/
- https://developer.atlassian.com/platform/forge/manifest-reference/modules/confluence-space-page/

## Azure DevOps (REST 7.1 unless stated)

| Item | Status | Verbatim-short fact (source) |
|---|---|---|
| Projects list | VERIFIED | `GET https://dev.azure.com/{organization}/_apis/projects?api-version=7.1`; optional `$top`, `$skip`, `continuationToken` (integer, "Pointer that shows how many projects already been fetched"); response `{count, value:[{id,name,description,url,state}]}`; scopes `vso.project`, `vso.profile` (learn.microsoft.com/en-us/rest/api/azure/devops/core/projects/list?view=azure-devops-rest-7.1, acquired 2026-11-03) |
| Security namespaces | VERIFIED | `GET https://dev.azure.com/{organization}/_apis/securitynamespaces/{securityNamespaceId}?api-version=7.1`; namespace fields `namespaceId,name,displayName,separatorValue,elementLength,writePermission,readPermission,dataspaceCategory,actions[{bit,name,displayName,namespaceId}],structureValue,extensionType,isRemotable,useTokenTranslator` (singular `writePermission`/`readPermission`; earlier fixture had plural: corrected). Git namespace `2e9eb7ed-3c0a-47d4-87c1-0ffdd275fd87` bits e.g. 256 CreateRepository, 8192 ManagePermissions (…/security/security-namespaces/query…, 2026-11-16) |
| Project-namespace GUID, action names and bits | UNVERIFIED | `52d39943-…` and names such as GENERIC_READ/DELETE are not in the fetched excerpt; fixture values are illustrative; the adapter reads the action table from the namespace response and never hard-codes bits |
| Access control lists | VERIFIED | `GET https://dev.azure.com/{organization}/_apis/accesscontrollists/{securityNamespaceId}?token=&descriptors=&includeExtendedInfo=&recurse=&api-version=7.1`; `{count,value:[{inheritPermissions,token,acesDictionary:{<identity descriptor>:{descriptor,allow,deny,extendedInfo:{effectiveAllow}}}}]}` (…/security/access-control-lists/query…, 2026-11-09). Keys are identity descriptors `Microsoft.TeamFoundation.Identity;S-1-9-…` |
| ACL `extendedInfo.inheritedAllow/inheritedDeny/effectiveDeny` | UNVERIFIED | sample shows only `effectiveAllow`; adapter emits INHERITED facts only if those fields exist (none in fixtures) |
| Project ACL token format; OAuth scope for ACL read | UNVERIFIED | sample tokens are bare GUIDs for another namespace; token is an adapter option |
| Graph groups list | VERIFIED | `7.1-preview.1`; `continuationToken` query ("only reliable way to know if there is more data left is the presence of a continuation token"); fields `subjectKind,description,domain,principalName,mailAddress,origin,originId,displayName,url,descriptor` (descriptor `vssgp.…`) (…/graph/groups/list…, 2022-08-18 page) |
| Graph memberships | VERIFIED | `GET https://vssps.dev.azure.com/{organization}/_apis/graph/Memberships/{subjectDescriptor}?direction={direction}&depth={depth}&api-version=7.1-preview.1`; "Currently the only supported value is '1'" for depth; items `{containerDescriptor, memberDescriptor}`; scope `vso.graph`. Sample member descriptors appear base64-encoded, so matching them to graph user descriptors is not guaranteed: adapter discloses unmatched members |
| Identities read | VERIFIED (partly) | `descriptors` = "comma separated list of identity descriptors to resolve"; scope `vso.identity`; response items `{id,descriptor,subjectDescriptor,providerDisplayName,isActive,members,memberOf,memberIds,properties{SchemaClassName:{$value}},resourceVersion,metaTypeId}`. There is NO `isContainer` field (earlier assumption removed). Host and maximum descriptor count: UNVERIFIED (vssps and 50 used) |
| Audit log query | VERIFIED | `GET https://auditservice.dev.azure.com/{organization}/_apis/audit/auditlog?startTime&endTime&batchSize&continuationToken&skipAggregation&api-version=7.1-preview.1`; scope `vso.auditlog`; envelope `{value:{decoratedAuditLogEntries[],continuationToken,hasMore}}` (the last page keeps a token with `hasMore:false`); entry fields `id,correlationId,activityId,actorCUID,actorUserId,authenticationMechanism,timestamp ("2019-03-05T14:05:02.1460838+00:00"),scopeType,scopeDisplayName,scopeId,ipAddress,userAgent,actionId,data,details,area,category,categoryDisplayName,actorDisplayName,actorImageUrl`; events are aggregated by default for `AuditLog.AccessLog` (…/audit/audit-log/query…, 2026-11-13). Earlier assumptions corrected: array was `data`, timestamps ended in `Z` |
| Rate limits | VERIFIED | "global limit is 200 TSTUs within any sliding five-minute window"; blocked requests get 429 with message `TF400733: The request has been canceled: Request was blocked due to exceeding usage of resource…`; headers `Retry-After` (seconds), `X-RateLimit-Resource`, `-Delay`, `-Limit`, `-Remaining`, `-Reset`; "Honor the Retry-After header … The response still returns HTTP 200" (…/integrate/concepts/rate-limits, 2025-09-15) |
| Authentication | VERIFIED | Microsoft Entra bearer token, resource `https://app.vssps.visualstudio.com/.default` (…/rest/samples, 2026-03-30); samples use `api-version=7.2` |
| Audit retention 90 days; audit not on Server | DOCUMENTED earlier (research note), not re-fetched here | |

## Confluence Cloud

| Item | Status | Verbatim-short fact (source) |
|---|---|---|
| GET /spaces/{id}/permissions | VERIFIED | "Returns space permission assignments for a specific space"; scope `read:space:confluence` (Connect `READ`); params `cursor`, `limit`; response `{results:[{id,principal:{type,id},operation:{key,targetType}}],_links:{next,base}}` (developer.atlassian.com/cloud/confluence/rest/v2/api-group-space-permissions/, 2026-12-07). Sample values `principal.type:"user"`, `operation:{key:"use",targetType:"page"}` |
| GET /space-permissions (available permissions) | VERIFIED | scope `read:space.permission:confluence`; not needed for assignments (earlier manifest variant listed it: corrected) |
| principal types other than `user` (group, role) and group ids | UNVERIFIED | only the `user` sample was fetched |
| GET /spaces | VERIFIED | scope `read:space:confluence`; "Only spaces that the user has permission to view will be returned"; next page in the `Link` response header and `_links.next`; space fields `id,key,name,type,status,authorId,spaceOwnerId,currentActiveAlias,createdAt,homepageId,description{plain,view},icon,_links` (…/api-group-space/, 2026-12-07) |
| Cursor pagination | VERIFIED | "limit" and "cursor"; "If there are no related URLs, the Link header will not be present … neither will the next property for _links" (…/v2/intro/, 2026-11-30) |
| Groups (v1) | VERIFIED | list/get/search scopes classic `read:confluence-groups` (recommended) or granular `read:group:confluence`; params `start`,`limit`; items `{type,name,id,usageType,managedBy,_links}` with `start,limit,size,totalSize` (…/rest/v1/api-group-group/, 2026-10-22) |
| Group members | VERIFIED scopes, UNVERIFIED path | "Get group members" needs `read:group:confluence` and `read:user:confluence` (classic `read:confluence-groups`); the exact path was not in the fetched text, `/wiki/rest/api/group/{groupId}/membersByGroupId` is kept as an assumption |
| Rate limiting | VERIFIED | points-based quotas, enforcement from 2026-03-02; Global pool 65,000 points/hour; identity-and-access reads cost 2 points; "Permissions, Search, Admin operations enforce additional burst protections"; 429 with `Retry-After` (seconds, only with 429), `X-RateLimit-Limit/Remaining/Reset/NearLimit`, `RateLimit-Reason`; beta `Beta-RateLimit*` headers (…/confluence/rate-limiting/, 2026-10-31) |
| Forge scopes | VERIFIED | granular `read:space:confluence`, `read:group:confluence`, `read:user:confluence`, `read:content.permission:confluence`; classic `read:confluence-groups`, `read:confluence-user`, `read:confluence-space.summary` (…/manifest-reference/scopes-product-confluence/, 2026-09-16) |
| `confluence:spacePage` module | VERIFIED | properties `key` (required), `title` (required), `route` (required, unique per app), `resource` or `render`, `resolver {function}` or `{endpoint}`, `icon`, `unlicensedAccess`; URL form `/spaces/:spaceKey/apps/:appId/:forgeEnvId/:route`; context `space.id`, `space.key` (…/modules/confluence-space-page/, 2026-08-19) |
| Error body shape | UNVERIFIED | only status codes 400/401/404 listed; adapter never reads error bodies |

## Effect on the prototype
Changed: audit envelope and timestamp parsing, identity group detection, namespace field names in fixtures, `Retry-After` on HTTP 200, service hosts, membership depth/direction, nested-group and unmatched-member disclosure, project token made an option, Confluence rate-limit basis and manifest scopes. Each change has a test in `tests/domain/platform/correctedContracts.test.ts`.
Neutral pack-schema increment: NOT attempted. It changes a format that customers' offline verifier already depends on and is not small or non-breaking; it stays a next increment.
