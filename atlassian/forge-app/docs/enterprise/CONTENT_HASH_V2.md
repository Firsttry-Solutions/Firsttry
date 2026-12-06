# contentHashV2: the substantive-content hash (R66)

Status: IMPLEMENTED as a pure module (`src/domain/enterprise/contentHashV2.ts`) and LOCAL_PROVEN by `tests/domain/enterprise/integration/contentHashV2.test.ts`. It is NOT wired into the snapshot builder, nothing stores it yet, and no historical value changes. R66 Integration A (LOCAL_PROVEN, `tests/domain/enterprise/runtimeA/contentHashWiring.test.ts`): `ft_runAccessIntelligence_v1` now computes it for NEW snapshots and stores it ALONGSIDE the snapshot (in `ft:snapshot:last:v1`, `ft:snapshot:latest:governance` and the history entry), never inside the snapshot payload, so `canonicalHash`, the chain payload and the evidence pack bytes are unchanged; a legacy or ineligible snapshot carries none.

## Why a second hash

The shipped `canonicalHash` is computed over the whole snapshot, including `buildUtc` and `collection.collectedAtUtc` (and durations and paging counters). Two collections of an unchanged Jira configuration therefore have different canonical hashes, so it cannot answer "did the Jira configuration change?". `contentHashV2` can: it moves only when the substantive Jira content moves. `canonicalHash`, chain records, stored snapshots and already downloaded packs are untouched and keep verifying with the unchanged verifier.

## Construction

`contentHashV2 = SHA-256( canonical JSON of { label: "ft.content@2", projection } )` with sorted object keys (the repository's `canonicalStringify`). The projection is an **allow-list**: only the fields in the first table enter the hash, so a field added to the snapshot later does not change the hash until a new version names it (a later `contentHashV3`). Every array in the projection is treated as a set and sorted by the canonical JSON of its elements (the project inventory is sorted by project ID, zero-padded), so Jira's response order never matters. Missing values are `null`.

Identity is the **Jira project ID**. A snapshot whose projects carry no ID, or that has no coverage states (a legacy snapshot), is NOT ELIGIBLE: it gets no V2 hash, it is never upgraded or guessed, and it is never compared by V2 (`NOT_COMPARABLE`).

## Included fields

| Field (projection key) | Source in the snapshot | Why it is included |
|---|---|---|
| `schemaVersion` | `schemaVersion` | snapshot schema version: a different schema is not the same evidence |
| `ruleSetVersion` | `ruleSetVersion` | rule set version: findings depend on it |
| `snapshotKind` | `snapshotKind` | GOVERNANCE versus SEED |
| `siteId` | `siteId` | binds the content to the site (stable per site) |
| `privilegeContext` | `privilegeContext` | what the evidence was collected as (read-only) |
| `totals` | `totals.totalUsers`, `activeUsers`, `externalUsers` | account counts (Jira content) |
| `userBreakdown` | `userBreakdown.atlassian`, `customer`, `app`, `other`, `inactive` | account-type counts |
| `exposure` | `exposure.globalAdminCount`, `externalElevatedUserCount`, `publicProjects`, `projectAdmins` | exposure counts and public project keys (sorted set) |
| `toxicFindings` | `toxicFindings` | findings (sorted set) |
| `riskModel` | `riskModel` | deterministic risk figures derived from content |
| `adminGroupNames` | `adminGroupNames` | administrator group names (sorted set) |
| `projectInventory` | `projectInventory[]`: `id`, `key`, `name`, `projectTypeKey`, `style`, `isPrivate` | project inventory **by project ID**, sorted by ID |
| `accessGrants` | `accessGrants.status`, `reason`, `schemesRead`, `projectsEvaluated`, `projectsFailed`, `failedByCode`, `projects[]`, `groupProjectAccess[]`, `findings[]` | access grants and grant findings (sets) |
| `coverage` | `collection.coverage.overall` and, per dataset (`accounts`, `projects`, `projectSchemeMapping`, `projectRoles`, `permissionSchemes`): `state`, `reason`, `basis`; plus `accounts.collected`; plus for `projects`: `appCount`, `adminCount`, `notVisibleToAppCount`, `appOnlyCount`, `notVisibleToAppKeys` | coverage states and the counts that say what was and was not visible |
| `evaluation` | `evaluation.externalUsers`, `globalAdmins`, `publicProjects`, `permissionGrants`, `appAccounts` | what was evaluated and how |

## Excluded fields (vary without a Jira configuration change, or are the hash itself)

| Field | Reason |
|---|---|
| `buildUtc`, `buildShaShort` | build identity and wall-clock build time |
| `collection.collectedAtUtc`, `collection.durationMs` | collection timing |
| `collection.usersPages`, `collection.projectsPages`, `collection.adminProjectsPages`, `collection.groupLookups`, `collection.jiraCalls` | paging and call counters (depend on page size, retries, throttling) |
| `collection.appVersion` | app version, not Jira content (`ruleSetVersion` covers rule changes) |
| `collection.usersComplete`, `collection.projectsComplete` | booleans derived from the coverage states, kept only for rollback compatibility |
| `canonicalHash` | the historical hash itself (it covers the excluded fields) |
| `contentHashV2` | the hash itself |
| `exportEligible` | a marker, not Jira content |
| `accessGrants.jiraCalls` | call counter |
| `accessGrants.limitations` | documentation text that changes with the app version |
| `exposure.globalAdmins` | always an empty list (account identifiers are not stored) |
| `summary`, `pages`, `appPages`, `adminPages`, `retryAfterSeconds`, `reportedTotal` (inside coverage) | wording and paging details of the coverage sections |

## Behaviour pinned by tests

- Identical Jira content with different timestamps, build identity, counters and element order gives the same hash; the components (`projectIdentitySetHash`, `inventoryHash`, `accessGrantsHash`, `findingsHash`, `coverageHash`) are equal as well.
- One grant, finding, coverage state, rule set version, schema version or project change gives a different hash, and only the affected component moves.
- A **key rename** (same ID, new key) changes the content hash and the inventory component but not the identity-set component; an **ID change** changes both. Tooling can therefore tell a rename from a replacement.
- A legacy snapshot (4628a279: no project IDs, no coverage states) gets `NOT_ELIGIBLE`, no stored value, no comparison, and is never mutated; its `canonicalHash`, `buildUtc`, `collectedAtUtc`, chain hash, packs and verifiers are pinned byte for byte.

## Not done

The snapshot builder does not write `contentHashV2` yet, and the comparison, drift and reporting modules do not read it. Wiring it is a later integration step. It must add the new field without changing `canonicalHash`: `canonicalHash` is computed with its own field set to the empty string, so the V2 field has to be added after, and the ordering decision belongs to that wiring change (historical hashes must stay reproducible).
