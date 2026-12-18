# Remediation discovery (R71): read-only reuse of existing corrective Jira tasks

Status: R71 design and pure implementation, integrated and made reachable in R72 (sections 7 to 12). No manifest change, no new scope, no write to Jira, no egress. Candidate base fdd03c2e (untouched); R72 branch feature/remediation-integration-r72.

## 1. Verified API facts (V) and UNVERIFIED items
Source (V): official OpenAPI v3 document `https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json` (spec 1001.0.0-SNAPSHOT-4559e3c2), read 2026-12-08. The rendered reference pages (developer.atlassian.com/cloud/jira/platform/rest/v3/...) were not usable by the fetch tool (content truncated); the OpenAPI text is the same source.

| Fact | Status |
|---|---|
| `POST /rest/api/3/search/jql` (searchAndReconsileIssuesUsingJqlPost) and `GET /rest/api/3/search/jql` exist; classic scope set is `read:jira-work` | V |
| Search returns only issues where the user has Browse projects on the project and, if issue-level security is configured, issue-level security permission to view the issue | V (operation "Permissions required") |
| Pagination is token based: `nextPageToken` (absent on the last page, expires in 7 days), `maxResults` up to 5000 only when requesting `id`/`key` only; fewer items may be returned when many fields/properties are requested; `properties` accepts up to 5 issue properties; `reconcileIssues` max 50 ids for read-after-write | V |
| Recent updates may not be immediately visible in search results (eventual consistency) | V |
| `GET /rest/api/3/issue/{issueIdOrKey}`: classic scope `read:jira-work`; needs Browse projects and issue-level security; 404 "if the issue is not found or the user does not have permission to view it" (deleted and invisible are NOT distinguishable) | V |
| `GET /rest/api/3/issue/{id}/properties[/{key}]`: `read:jira-work`; same permissions; 404 when issue/property not found or no permission | V |
| `GET /rest/api/3/issue/{id}/remotelink` (optional `globalId` filter): `read:jira-work`; same permissions; requires issue linking to be active | V |
| `POST .../remotelink` (create) needs `write:jira-work` | V (so the app, which has no write scope, cannot create markers) |
| All of the above are readable with the app's existing scope `read:jira-work` | V |
| `asUser` evaluates Browse projects / issue security as the invoking user; `asApp` evaluates them as the app's own identity (so an app-authority read can see more than the viewer) | UNVERIFIED from Forge docs in this session (fetch returned no comparison); consistent with the "user has permission" wording above and with the existing repo convention (collectionForgeAdmin.ts: asUser for administrator reads, asApp for scheduled reads) |
| Whether a Forge `asUser` call needs per-user scope consent beyond installation | UNVERIFIED |
| Per-request cost/points and exact 429 behaviour of search | UNVERIFIED; the shared QuotaGovernor handles 429 generically |
| Whether `issue.property[...]` JQL search works for an app-less property | UNVERIFIED; NOT used. Properties are read from results via `properties=firsttry.finding` |
| Free-text search `text ~` is eventually consistent and tokenised | UNVERIFIED in detail; used only to find candidates, never as proof |

## 2. Privacy rule (enforced in code)
1. Discovery and progress reads are made with the VIEWING user's authority (`asUser`, `forgeViewerRequest`). The adapter has no asApp path.
2. Every issue crossing into the core carries `authority: 'VIEWER'`; any other value throws `DISCOVERY_AUTHORITY_NOT_PROVEN` (fail closed).
3. Content (key, summary, status) is shown only from a read made as the viewer in the same request. Stored links, observations and history are never shown for a task the viewer cannot read.
4. If a stored link exists and the viewer's read returns 404/403, the view is `TASK_NOT_VISIBLE` with `hiddenTaskMayExist: true` and no other content: "a corrective task may exist that you cannot see". Deleted and invisible issues are reported identically.
5. The ledger stores only: issue id and key, status category, a resolved boolean, timestamps, the confirming actor pseudonym. It never stores summary text or status/resolution names.
6. Residual disclosure (accepted, minimal): the stored issue key exists in app storage (same trust boundary as other governance records) and the existence of a link is revealed by the hidden marker.

## 3. Correlation and confidence
Explicit evidence first (documented, never written by the app): issue property `firsttry.finding` `{findingId, evidenceHash?}`, remote link globalId `firsttry:finding:<findingId>`, label `ft-finding-<findingId>`. Then conservative lexical matching (literal finding id in the summary = strong; token overlap >= 0.6 with >= 3 shared tokens = strong; 0.4-0.6 = weak).
- LINKED_EXPLICIT: exactly one issue carries a marker for the finding. Auto-recorded as a link only when no link exists. A hash mismatch is flagged (`evidenceHashMatches: false`), not hidden.
- PROBABLE: exactly one strong lexical match. AMBIGUOUS: several markers, several strong matches or only weak matches. NONE.
- PROBABLE and AMBIGUOUS are never accepted silently: `confirmLink` (MANAGE_REMEDIATION, sealed server-side authority, human actor, idempotency key, task readable by the confirmer) records the link.
- Duplicate prevention: one finding has at most one active link; a second confirmation is refused (`DUPLICATE_LINK_REFUSED`), also under concurrency (versioned compare-and-set). Exception: after `RECURRED` exactly one replacement may be linked; the earlier link is retired, not deleted.
- Ordering is deterministic (score, then issue id); results are bounded (10 candidates, 4 search pages); an unfinished walk reports `SEARCH_INCOMPLETE`.

## 4. Progress and resolution
`refresh` reads the linked task as the viewer, obtains a fresh observation through the existing OutcomeEvidencePort and decides it with `decisions/derive.evaluateVerification` (sufficiency, identity, freshness, new observation, classifier lifecycle). States: NO_LINK, TASK_OPEN, TASK_NOT_VISIBLE, TASK_UNAVAILABLE, DONE_AWAITING_EVIDENCE, CONFIRMED_RESOLVED, DONE_BUT_STILL_PRESENT (reopen signal), RECURRED (earlier CONFIRMED_RESOLVED, finding present again; refers to the earlier task).
- A Done status or a resolution is never proof. Missing, inaccessible, stale, truncated or incomplete evidence is never a pass.
- Observations are appended only on change (bounded to 40); events to 40. Triggers returned for the mandatory re-evaluation: REMEDIATION_TASK_LINKED(_EXPLICIT), REMEDIATION_DONE_BUT_STILL_PRESENT, REMEDIATION_RECURRED, REMEDIATION_CONFIRMED_RESOLVED.

## 5. Reused components
decisions: authorize/AuthVerifier, ReviewItemPort, OutcomeEvidencePort, GovernanceStore (+InMemoryGovernanceStore in tests), derive.evaluateVerification; storageKeys KEY_NAMESPACE; sharedContracts AuditEvent; collection/QuotaGovernor (adapter takes `execute`).

## 6. Limitations and owner decisions
- Confirmation uses the decision pipeline's authority, store and item binding, but is stored in its own versioned ledger (`ft:gov:v1:rdl:<itemId>`): adding a governance RecordKind would edit shared contracts outside this slice. Decision: promote to a RecordKind (chain-anchored, audit history) in a later integration slice?
- Monitoring happens when a user opens or refreshes a finding (viewer authority). No background polling (it would need asApp and could not prove viewer visibility). No new manual step for customers: discovery runs inside the existing finding view.
- Search finds candidates by label or literal finding id only; tasks that mention a finding only in natural language are not found (conservative; recall is limited). Not tested hosted: JQL behaviour, 404 vs 403 mix, quota. Needs a staging run before any claim.
- (R72) Resolver wiring, central authorisation entry and the gadget section are now done: section 7.
- Evidence-backed markers require someone to add them in Jira; the app documents the convention and never writes it (see FUTURE_WRITE_ARCHITECTURE.md).

## 7. R72 integration: what is reachable and how
Four enterprise resolver keys in module `remediation` (src/resolvers/enterprise/modules/remediation.ts), registered through the existing registry, classification and central guard:

| Key | Class / capability | Feature (capabilityTiers.ts) | Who |
|---|---|---|---|
| ft_remDiscover_v1 | ADMIN_LICENSED / VIEW_CAMPAIGNS | REMEDIATION_DISCOVERY (new, PAID) | Jira administrator, or a delegated AUDITOR |
| ft_remRefresh_v1 | ADMIN_LICENSED / VIEW_CAMPAIGNS | REMEDIATION_DISCOVERY | same |
| ft_remConfirmLink_v1 | ADMIN_LICENSED / MANAGE_REMEDIATION, person attributed | REMEDIATION_TRACKING | administrator, or a delegated REMEDIATION_MANAGER |
| ft_remRejectLink_v1 | ADMIN_LICENSED / MANAGE_REMEDIATION, person attributed | REMEDIATION_TRACKING | same |

Authority is the decisions module's: the one sealed AuthContext of the invocation (call.auth); no second probe; the payload carries no actor, role, capability or licence (strict readers). Jira is read only as the invoking user (`asUser`, read:jira-work): there is no asApp path and no write call, and the Forge binding is loaded lazily and is not reachable from the scheduled or queue entries. Tables updated: storage key family REMEDIATION_LINK (the Forge governance store refuses an unregistered key: without this row the R71 ledger would have thrown in production), its retention class and planner scope, privacy assessment DE-19 (and the regenerated rendering), the person-attributed key list, and the registry pins in four existing tests (module list, key count 76 to 80 in two tests, per-family sample keys in two tests).
Gadget: section "Existing corrective tasks" in the existing administrator reviews area (components/RemediationSection.ts, drawn through the existing review panel; the server builds every sentence). The gadget has no campaign or item page, so the entry point is the review item id (rvw_...), as listed by ft_campListItems_v1 and ft_listRemediation_v1. A per-finding list inside the gadget is an owner decision (needs the campaign UI).

## 8. Permission race: analysis and handling
Threat: a viewer's visibility of a ticket changes between (a) the first search or read, (b) a later call that links, confirms, refreshes or shows it, or (c) another viewer opening the same finding.
1. Nothing displayed comes from storage. The ledger stores issue ids, status-category and resolved snapshots, signal codes and evidence hashes; never a key, summary, status name or text. Every display, refresh, download or reuse re-reads the issue with the CURRENT viewer's own authority in that request (`getIssue` / `search` as that viewer). The key shown for a link is the key from that fresh read.
2. A stored link the current viewer cannot read (404 or 403, identical for deleted and hidden) yields only "A corrective task may exist that you cannot see": no key, summary, status, confidence class, link source, signals, candidates or reopen detail from that task.
3. A viewer who cannot read the task records NO observation of it in the shared ledger (his blindness is not a fact about the task). Evidence-derived events (resolved, recurred) are task-independent and are still recorded.
4. Search-index lag: search is eventually consistent and may still list an issue just after its visibility changed. Every candidate that could be displayed or auto-linked (top 5) is re-read directly (`GET /issue/{id}`, light, as the viewer) in the same request; one that is no longer readable is dropped and the correlation is recomputed over what the viewer can read now. An auto-link requires the chosen issue to pass that re-read.
5. Confirmation reads the task as the confirmer; rejection reads nothing (the id comes from the ledger) and reveals nothing.
6. Never in broader surfaces: the ledger key family is read only by the remediation service (test: no other source file references it); it is in no export, pack, briefing or history. Delete-all removes it (family registered, audit-period TTL).
Residual race window (honest): (i) between the Jira read and the response reaching the browser (milliseconds to seconds) a viewer may be shown content he was entitled to a moment earlier; nothing is persisted from it; (ii) between the confirmer's read and the compare-and-set write a link to a just-hidden task may be stored: it is an id only and is never displayed to anyone without a fresh read; (iii) the existence of a link is visible to anyone with VIEW_CAMPAIGNS as the hidden-task sentence (accepted, minimal); (iv) whether the direct issue read reflects a security-level change immediately is UNVERIFIED (the documentation states the permission check per call; no hosted test yet).

## 9. Recall without retrospective labelling: candidate sources and confidence
Customers who never used FirstTry have no markers and none is written. Sources (all as the viewer, read:jira-work, bounded):
1. EXPLICIT (R71): label `ft-finding-<id>`, literal finding id text, markers read from the issue property or remote links (never written by the app).
2. CONTEXT: text phrase search (`text ~ "\"term\""`) for the names of the affected resources (group, role, scheme names from the stored item evidence, never withheld labels or user identifiers) and the project key read as the viewer; terms are reduced to letters, digits, space, dot, dash, underscore (a customer-controlled name cannot alter the query); generic or short terms (admin, users, dev, ...) are ignored.
3. RELATED: issues linked (issue links, ids only; the embedded stub is never trusted) to ANCHORS, i.e. issues that already match by finding id or resource name, and to earlier tasks of the same finding recorded in the ledger (read fresh); fetched with `id in (...)`, at most 50 ids, then re-read like every other candidate.
4. Release versions and components are read (fixVersions, components) but contribute no score; change records are issues of type Change and arrive through the same searches. JSM change-management APIs need other scopes and are not used.
Signals and weights (src/domain/enterprise/remediationDiscovery/context.ts): LITERAL_FINDING_ID 4, RESOURCE_TERM 3 (max 2 counted), LINKED_TO_RELATED 3, LEXICAL_STRONG 4 (LEXICAL_WEAK 2, support only), PROJECT_KEY_MENTION 2, SAME_PROJECT 1, ACTIONABLE_TYPE 1, CREATED_AFTER_OBSERVATION 1; veto: wording that grants or adds access.
Classes: LINKED_EXPLICIT (marker); STRONG_AUTHORISED (score >= 8, at least one finding-specific family, at least two independent evidence families, created after the first observation, no veto, the ONLY plausible candidate, search complete, re-read as the viewer); PROBABLE (exactly one plausible candidate, not strong); AMBIGUOUS (several plausible or only weak); NONE. Plausible = a finding-specific signal and score >= 5. Deterministic: same input, same class, same order (tested under input permutation).
Only LINKED_EXPLICIT and STRONG_AUTHORISED are auto-linked, labelled (link source and signal codes are shown), audited by trigger REMEDIATION_TASK_LINKED_AUTO, and reversible: a human with MANAGE_REMEDIATION can reject (ft_remRejectLink_v1: retired, never auto-linked again). PROBABLE and AMBIGUOUS are suggestions only; a human confirms through the existing pipeline (authority, human actor, idempotency, versioned compare-and-set, duplicate refusal). A Done ticket never marks anything corrected: only fresh comparable evidence through evaluateVerification does.
Known semantic limit: the app cannot read intent. The wording veto catches grant/add phrasing; a ticket that names the right group and project but asks for the opposite in other words could still be auto-linked. That is why auto-links are labelled and reversible and never change a finding's risk status.

## 10. Cost per view (quota governor)
Per invocation one QuotaGovernor (hourly cap 150, per-invocation state; the collection plane's persisted hourly ledger is NOT shared: UNVERIFIED how Jira charges points, the governor charges 1 per request) and a per-view request budget of 60 (past it: UNAVAILABLE, never a verdict). Typical view: 1 project read + 1 explicit search (+ up to 10 remote-link reads for its first page) + 1 context search + 0 to 1 related search + up to 5 visibility re-reads + 2 reads when a task is linked: 5 to 25 requests; worst case bounded at 60. Search pages: explicit up to 4, context up to 2, related 1; 50 per page. Context and related searches do not read remote links.

## 11. Verified API facts (R72) and UNVERIFIED items
Source (V): official OpenAPI v3 `https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json` (version 1001.0.0-SNAPSHOT-4559e3c2), read 2026-12-08. All with OAuth scope read:jira-work: POST and GET /rest/api/3/search/jql; GET /rest/api/3/issue/{issueIdOrKey}; GET /rest/api/3/issue/{issueIdOrKey}/remotelink; GET /rest/api/3/project/{projectIdOrKey} (Browse projects; 404 otherwise); GET /rest/api/3/project/{projectIdOrKey}/versions and /components; GET .../issue/{id}/changelog; IssueLink schema (inwardIssue/outwardIssue with id). UNVERIFIED: the `fields` names issuelinks, issuetype, components, fixVersions, created as returned by this exact search (standard Jira system fields, not enumerated by the OpenAPI); JQL `id in (...)` and `text ~` phrase behaviour (stemming, special characters, what `text` covers: labels and components may not be searched); whether an issue-link stub can reveal an issue the viewer cannot browse (the app never trusts it); the immediacy of security-level changes in direct reads vs search; actual points per request and 429 behaviour; whether Forge `asUser` needs per-user consent beyond installation. None of these is hosted-tested.

## 12. Measurement on a synthetic corpus (NOT a customer result)
tests/domain/enterprise/remediationDiscovery/recall.test.ts: 120 findings, 200 unrelated background tickets, deterministic seed, NO markers; scenario mix authored by us (58 explicit-name tickets, 12 group-only in another project, 19 paraphrases naming nothing, 9 competing pairs, 22 findings with no ticket and decoys). Measured: automatic links 58, precision 1.00 (0 wrong, 0 on the no-ticket findings); automatic recall 0.59; recall of automatic or suggested 0.81 (the 19 paraphrases are not findable and are never forced); suggestion-only precision 0.49 (22 of 43 suggestion lists were wrong because decoys naming the group existed). These numbers describe the thresholds on this mix only. Real recall and precision need a hosted measurement on a customer-like site before any claim.
