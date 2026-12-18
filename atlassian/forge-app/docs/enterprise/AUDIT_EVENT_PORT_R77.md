# Audit event port (R77 CR-13)

Status: IMPLEMENTED_UNREACHABLE behind flag `ENTERPRISE_AUDIT_RECORD_SOURCE` (default OFF). No endpoint is called, no scope or egress is added, nothing is enabled.
Why: RFC-160 (Atlassian, community.developer.atlassian.com, fetched 2026-12-09) proposes deprecating `GET /rest/api/3/auditing/record` in favour of the Workspace Events API: resolve 28 Dec 2026, no removal date, the old endpoint stays served through a compatibility layer. A proposal, not a decision. "Who changed" ingestion therefore must not hard-wire one endpoint.

## Design
- `src/domain/enterprise/auditEventPort.ts` (domain, no `@forge`, no infra import): `AuditEventSource` port (`fetchPage` returns `PAGE | DENIED | RATE_LIMITED | FAILED`), `NeutralAuditEvent`, and the single collector `collectAuditEvents` that owns flag + scope gate, pseudonymisation (`deriveActor`), page cap (20 x 100), watermark advanced only after a COMPLETE read, 10-minute overlap, dedupe by event id, TTL storage (family AUDIT_RECORD, <= 365 days), cursor-loop guard, PARTIAL/UNKNOWN/NOT_PERMITTED states.
- Adapter 1 `infra/enterprise/auditRecordSource.ts` (`jiraAuditRecordSource`): the dev/r77-scopes endpoint shape, offset paging. `collectAuditRecords` is unchanged for callers and now delegates to the port.
- Adapter 2 `infra/enterprise/workspaceEventsSource.ts` (`workspaceEventsSource`): fixture-driven only; injected read port; refuses a continuation that leaves the workspace's events path.
- Fixtures: `tests/support/r77/auditFixtures.mts` renders one canonical change list in both shapes. Contract tests: `tests/infra/enterprise/auditEventPort.r77.test.ts` (STRICT KV guard: only the AUDIT_RECORD family, TTL required, no delete/list).

## Wire facts (official pages fetched 2026-12-09)
| Fact | Status | Source |
|---|---|---|
| Endpoints `GET /audit-log/v1/workspaces/{workspaceId}/events` and `/event-actions`, base `api.atlassian.com`; workspaceId is an ARI | VERIFIED | developer.atlassian.com/cloud/admin/audit-log/rest/api-group-event-actions; RFC-144 |
| event-actions response `{data:[{id,type,attributes:{displayName,groupDisplayNames}}],links,meta:{total}}` | VERIFIED | same page |
| event-actions scope `manage:jira-configuration`; granular `read:audit-log:jira` + `read:user:jira` accepted per Atlassian reply in RFC-160 | VERIFIED (vendor reply) | api-group-event-actions; RFC-160 thread |
| Cursor pagination; filters `from`, `to`, `action` (repeatable, ORed), `actor.id`, `q`; async `event-queries` for large ranges; GA 30 Nov 2026; Standard tier or higher | VERIFIED (RFC text, vendor answers) | RFC-144, RFC-160, RFC-161 thread |
| Org-level events NOT in Workspace Events; Jira-scoped only | VERIFIED (vendor reply) | RFC-160 |
| Field names INSIDE one `/events` item (`attributes.time`, `action.groupDisplayName`, `actor.id`, `object.type`, `source`) and the `meta.next` cursor key | UNVERIFIED: the reference page renders client-side and its schema could not be read. Modelled on the verified event-actions envelope and the Organizations events API | adapter header |
| Forge can call it: `requestJira` prepends `/ex/jira/{cloudId}` (wrong gateway); `requestAtlassian` on `/audit-log/...` returned 400 INVALID_TARGET_URL on @forge/api 8.2.0 | UNVERIFIED for FirstTry (single community report; Forge allowlisting pending) | RFC-160 thread |
| Retention of events; rate limits of `/events` | UNVERIFIED | not stated |
| Event id equality between the two sources | UNVERIFIED: only the old endpoint's compatibility layer promises identifier compatibility. Dedupe is per source; a source switch may double-count the overlap window once | RFC-160 |

## Acceptance criteria (all tested)
1. Pure domain port, no `@forge` / infra / fetch (source-scan test).
2. Equivalent fixtures in both shapes give `toEqual` ChangeAttribution DTOs (one page, 250 events over 3 pages, replay, redaction, pseudonym equality, stored read-back).
3. Unknown or other-source shape => UNKNOWN `RESPONSE_SHAPE_UNEXPECTED`, nothing stored, never guessed.
4. Flag OFF => DISABLED ("who unknown"), zero calls, zero writes; missing scope => NOT_PERMITTED without a call.
5. Hostile: malformed, oversize (UNKNOWN), flood (stops at 20 pages), 401/403 (NOT_PERMITTED), 429 (PARTIAL, Retry-After capped 3600, watermark kept), foreign continuation (other workspace, host, path; unsafe cursor), looping cursor, invalid workspace id (no call), unreadable events (PARTIAL, watermark not advanced), personal-data sentinels (account ids, names, e-mails, IPs, object/group names, changed values) absent from storage and DTO.
6. Manifest unchanged: no audit scope, no external fetch; adapter 2 imported by no source file.

## Preconditions to enable (owner decisions; none done here)
1. RFC-160 resolution (28 Dec 2026) and the Workspace Events `/events` response schema read from the live reference or a hosted response; replace the UNVERIFIED rows and add a category mapping table.
2. A NEW manifest scope (`read:audit-log:jira` + `read:user:jira`, or classic `manage:jira-configuration`) = Forge major-version consent (L15), plus egress/allowlisting for the `api.atlassian.com/audit-log` path; owner approval; privacy assessment DE-23 re-confirmed.
3. A Forge transport proven on a hosted installation (asApp vs asUser, workspace ARI source, 401/403/429 behaviour, page-size limits, event-id stability); the transport is a separate infra wrapper, not in this slice.
4. Resolver/scheduler wiring (still unwired), then flag ON per installation.
Until then the gadget states "who changed: unknown" (DISABLED).

## Limitations
No live call was made. Workspace Events item field names are assumptions behind a strict shape check; category names differ between sources in reality (Jira `category` vs action group).
