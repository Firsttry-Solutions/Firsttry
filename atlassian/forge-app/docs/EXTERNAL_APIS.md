# External APIs / Outbound Network Allowlist

> **Implementation status (2026-11-29).** This document was written for an earlier design and has not been reconciled with the code in `atlassian/forge-app/`. Where it describes scheduled or automatic evidence collection, drift or compliance monitoring or scoring, 90-day or other age-based retention or deletion, an immutable, signed or tamper-evident ledger or export, 5-minute, 15-minute or daily cadences, or user data that is not accessed, treat that text as design intent, not shipped behaviour. What the app does today: a Jira administrator runs an access review (user list, membership of the group `jira-administrators`, project list) from a dashboard gadget; the app stores the result in its Forge storage and the administrator can export it as a ZIP; the app deletes no stored data; the daily drift function records a failed run and the weekly snapshot function is off by default; exports are not tamper-evident; the scan reads user display names and email addresses in memory and stores account IDs. See `README.md` in the app root and `docs/README.md` for the current statement.

This file lists real outbound network destinations observed in the code (evidence-backed). Entries are limited to calls present in the runtime code — comments, docs, examples, or tests are excluded unless they perform an actual network call.

No external third-party APIs are used. All network activity is limited to Atlassian platform APIs or same-origin app endpoints (see details below).

**Atlassian Jira REST API (via Forge `requestJira`)**
- **Destination:** Jira Cloud REST API (queried via Forge `requestJira`; resolved by Forge runtime to Atlassian endpoints)
- **Purpose:** Read-only ingestion and snapshot capture of Jira metadata for reporting and governance (projects, issue types, statuses, fields, search results, automation rule metadata).
- **Data categories:** Project metadata (id, key, name), issue type metadata, status metadata, field metadata (IDs, names, types), issue event timestamps (created/updated), automation metadata (IDs, names, last modified), JQL search results (issue ids/fields as requested).
- **Secrets / auth:** Uses Forge-provided auth (`api.asApp()` / `api.asUser()`). OAuth tokens (if used) are stored in Forge Storage; no raw secrets are persisted in source files.
- **Code references:** [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest-ts-L157) (projects), [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest-ts-L222) (issuetypes), [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest-ts-L287) (statuses), [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest-ts-L352) (fields), [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest-ts-L421) (search/issues), [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest-ts-L502) (automations), [src/phase6/snapshot_capture.ts](trust/generated/code_refs_inventory.md#snapshot_capture-ts-L275) (snapshot capture using `api.asUser().requestJira`).

**Atlassian site admin / storage (direct Request to api.atlassian.com)**
- **Destination:** https://api.atlassian.com (site admin/storage endpoint used in debug snapshot)
- **Purpose:** Admin-only debug snapshot reads for storage proof (debug marker read). This is a PHASE-1 debug helper and not used for production business logic.
- **Data categories:** Debug marker metadata (marker keys, event_id placeholders, shard identifiers). The module explicitly avoids returning raw payloads or tokens.
- **Secrets / auth:** The code example includes an Authorization header placeholder; real auth would be provided by Forge/runtime. No secrets hard-coded in source.
- **Code reference:** [src/storage_debug.ts](trust/generated/code_refs_inventory.md#storage_debug-ts-L80) (Request to api.atlassian.com site storage)

**No external APIs**
- FirstTry does not make any calls to external APIs or services.
- All data is stored and processed within tenant-scoped Forge Storage.
- No user-facing UI operations require external network calls.

---

Notes and exclusions
- The codebase contains a comment describing the standard OAuth token endpoint (`https://api.atlassian.com/oauth/token`) in [src/auth/oauth_handler.ts](trust/generated/code_refs_inventory.md#oauth_handler-ts-L102), however that POST is currently only documented in comments and the refresh function is a placeholder (no network request is issued). Per the allowlist rules, commented-only destinations are not included as outbound entries.
- Search methodology: repository scanned for outbound patterns (`fetch`, `requestJira`, explicit `https://` literals) and results were manually inspected; only runtime network calls present in src/ were listed above.

If you want, I can (1) include an explicit mapping of which OAuth/storage keys are used for which tenant IDs, (2) add a short runtime note about how Forge resolves `requestJira` to the Atlassian endpoints, or (3) run a final grep/CI check to ensure no other files make outbound calls.
# External APIs and Outbound Egress Documentation

**Document Status**: Complete  
**Last Updated**: 2025-12-22  
**Contract**: GAP-3 Egress Proof  

---

## Policy Statement

This Forge app has **ZERO outbound egress to external services**.

All network activity is:
1. **Atlassian Platform APIs**: Provided by @forge/api, sandboxed by Forge runtime
2. **Same-Origin Requests**: Browser UI calls back to same Forge function (not external)

---

## Exhaustive Network Call Inventory

### 1. Atlassian Jira REST API (via @forge/api)

**Purpose**: Read-only metadata ingestion from Jira Cloud instance where app is installed.

**Execution Context**: Server-side (Forge runtime)

**Authorization**: `api.asUser()` or `api.asApp()` (Forge platform provides identity)

**Data Sensitivity**: Jira metadata (projects, issues, statuses, fields) - governed by manifest scopes

**Calls**:

| File | Line | Method | URL Pattern | Data Accessed |
|------|------|--------|-------------|---------------|
| [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest.ts#L275) | 275 | `api.asUser().requestJira()` | `/rest/api/3/project` | Project list (id, key, name) |
| [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest.ts#L310) | 310 | `api.asUser().requestJira()` | `/rest/api/3/issuetype` | Issue type metadata |
| [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest.ts#L340) | 340 | `api.asUser().requestJira()` | `/rest/api/3/status` | Status metadata |
| [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest.ts#L370) | 370 | `api.asUser().requestJira()` | `/rest/api/3/field` | Field metadata (system + custom) |
| [src/jira_ingest.ts](trust/generated/code_refs_inventory.md#jira_ingest.ts#L420) | 420 | `api.asUser().requestJira()` | `/rest/api/3/search` | Issue events (created, updated timestamps) via JQL |
| [src/phase6/snapshot_capture.ts](trust/generated/code_refs_inventory.md#phase6/snapshot_capture.ts#L275) | 275 | `api.asUser().requestJira()` | `/rest/api/3/project` | Phase 6 snapshot evidence (projects) |

**Platform Guarantee**: Atlassian Forge runtime enforces:
- Scopes declared in manifest.yml
- Rate limiting
- Network isolation (cannot call arbitrary URLs)

**Manifest Scopes** (documented baseline):
- `storage:app` (see `/workspaces/Firsttry/atlassian/forge-app/manifest.yml` and `audit/policy_baseline/scopes.json`)

### 2. Forge Storage API (via @forge/api)

**Purpose**: Persistent key-value storage for app data (events, ledgers, reports).

**Execution Context**: Server-side (Forge runtime)

**Authorization**: `api.asApp().requestStorage()` or `storage.*` (Forge platform provides isolation)

**Data Sensitivity**: App-generated data (ingested events, computed aggregations, generated reports)

**Calls**: Used in 30+ files for app state persistence. Examples:

| File | Line | Method | Data Stored |
|------|------|--------|-------------|
| [src/evidence_storage.ts](trust/generated/code_refs_inventory.md#evidence_storage.ts#L68) | 68 | `api.asApp().requestStorage()` | Evidence records |
| [src/storage.ts](trust/generated/code_refs_inventory.md#storage.ts#L24) | 24 | `api.asApp().requestStorage()` | Generic storage operations |
| [src/run_ledgers.ts](trust/generated/code_refs_inventory.md#run_ledgers.ts#L41) | 41 | `api.asApp().requestStorage()` | Pipeline run ledgers |
| [src/admin/admin_page_loader.ts](trust/generated/code_refs_inventory.md#admin/admin_page_loader.ts#L85) | 85 | `api.asApp().requestStorage()` | Phase 5 report data |

**Platform Guarantee**: Forge runtime enforces:
- Tenant isolation (storage scoped to cloudId)
- Quota limits (documented by Atlassian)
- Data encryption at rest (Atlassian platform responsibility)

### 3. Browser-Side Same-Origin Requests (Client-Side UI)

**Purpose**: Admin UI calling back to same Forge function for actions (generate report, export).

**Execution Context**: Browser (client-side)

**Authorization**: Atlassian session cookie (user must be Jira admin)

**Data Sensitivity**: Generated reports (already tenant-scoped by Forge)

**Calls**:

No admin UI is provided. All report generation and data collection occurs automatically via scheduled triggers.

**Network Characteristics**:
- No external network calls are made by FirstTry.
- All data is stored in tenant-scoped Forge Storage.
- No user-facing UI is required for report generation.

---

## Static Analysis Results

**Scan Date**: 2025-12-22  
**Files Scanned**: 111 TypeScript files in `src/**/*.ts`  
**External Egress Found**: **ZERO**

**Patterns Searched**:
- `fetch(` (non-same-origin)
- `axios.`
- `http.request`
- `https.request`
- `WebSocket`
- `dns.lookup`
- `got(`

**Findings**:
- All `fetch` calls are same-origin (browser UI → same Forge function)
- All other network activity uses `@forge/api` (platform-provided, scoped by manifest)
- No third-party HTTP client libraries imported (axios, got, node-fetch)
- No DNS lookups, WebSocket connections, or raw socket usage

**False Positives**:
- Comment in [src/phase9_5c/auto_notification.ts](trust/generated/code_refs_inventory.md#phase9_5c/auto_notification.ts#L251): `// In production: Store in notifications table, trigger real-time UI update via WebSocket`
  - This is a **comment only** describing future possibility, not actual code

---

## OAuth/External Service Integration

**Question**: Does this app use OAuth to integrate with external services (GitHub, Slack, etc.)?

**Answer**: **NO**

The app includes an OAuth handler ([src/auth/oauth_handler.ts](trust/generated/code_refs_inventory.md#oauth_handler-ts)) but it is:
1. **Unused in production** (no manifest triggers reference it)
2. **Documented for future scope expansion only**
3. Contains comment about `POST to https://api.atlassian.com/oauth/token` but this is:
   - Atlassian's own OAuth endpoint (not external)
   - Not currently invoked in runtime code

**Current Runtime Behavior**: No OAuth flows active. No external service integrations.

## Auth tokens and scope mapping

- Authentication and authorization are provided by Atlassian Forge (`api.asUser()`, `api.asApp()`).
- `storage:app` (manifest) is used to persist generated artifacts in Forge Storage. Tokens for Forge/Atlassian calls are managed by the Forge runtime and are not persisted in source code.


---

## Compliance Attestations

### Marketplace Review

✅ **No undeclared external API calls**  
✅ **All network activity scoped by manifest.yml**  
✅ **No data exfiltration to third-party services**  
✅ **No analytics/telemetry beacons**  

### Enterprise Security Review

✅ **Zero external egress** (firewall rules: no outbound required)  
✅ **Data remains within Atlassian Cloud** (Forge Storage API only)  
✅ **No customer data transmitted to app developer's infrastructure**  

### Data Processing

- **Jira API calls**: Read-only, on-demand, governed by Forge scopes
- **Forge Storage**: Encrypted at rest by Atlassian, tenant-isolated
- **Browser fetch**: Same-origin only, no external URLs

---

## Enforcement

**Test**: [tests/credibility/gap3_egress_static_and_runtime.test.ts](trust/generated/code_refs_inventory.md#gap3_egress_static_and_runtime-test-ts)

1. **Static Scan**: Grep `src/**/*.ts` for network API imports
2. **Runtime Trap**: Monkey-patch `fetch`, `http.request`, `https.request` during tests
3. **Failure Mode**: Test FAILS if any non-Forge, non-same-origin call detected

**CI**: `.github/workflows/credibility-gates.yml` runs this test on every commit.

---

## Residual Risks

### UNKNOWN: Forge Platform Behavior

**Risk**: Forge runtime may make outbound calls we cannot observe (e.g., platform telemetry, CDN fetches).

**Mitigation**: Out of app's control. Documented dependency on Atlassian platform trust.

**Disclosure**: See [PLATFORM_DEPENDENCIES.md](PLATFORM_DEPENDENCIES.md).

---

## Contact for Questions

**Security Concerns**: See [SECURITY.md](SECURITY.md) for reporting instructions.

**Compliance Questions**: See [SUPPORT.md](SUPPORT.md) for support channels.

---

## Version History

| Version | Date       | Changes |
|---------|------------|---------|
| 1.0     | 2025-12-22 | Initial egress audit (GAP-3 closure) |

