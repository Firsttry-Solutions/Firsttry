# Remediation discovery (R71): read-only reuse of existing corrective Jira tasks

Status: design and pure implementation. No manifest change, no new scope, no write to Jira, no egress. Candidate base fdd03c2e.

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
- Resolver wiring (new resolver key + central authorisation inventory entry + UI panel) is NOT done here; the service is unreachable from the product until that slice.
- Evidence-backed markers require someone to add them in Jira; the app documents the convention and never writes it (see FUTURE_WRITE_ARCHITECTURE.md).
