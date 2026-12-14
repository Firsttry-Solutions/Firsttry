# OPS-RECERT: access recertification and remediation, end to end (R77, NON-PRODUCTION variant)

Status: LOCAL_PROVEN at most (synthetic Jira, in-memory stores). Nothing deployed, signed or published; no hosted proof; the scope below is UNVERIFIED until a staging run. The shipped `manifest.yml` is byte-identical. G20 and every other open item stay open under their IDs.

## 1. What was missing (established from the code)
The recertification pieces already exist in the shipped source: the campaign state machine (`opintel/recertification.ts`), the stored decisions, second-person risk approvals and presence observations (`infra/enterprise/opintelRecert.ts`, resolvers `ft_recertObserve/Decide/ApproveRisk/Status_v1`), the recert journey (`modules/opsRecert.ts`, keys `ft_opsRecert*`, revoking THROUGH the ACCESS_REMOVAL engine) and both administrator screens. Four things stopped a customer running it end to end:
1. **No data source.** `deps.opsRecert` was only ever wired with a stub (`load() = null`), so every step answered RECERT_DATA_UNAVAILABLE.
2. **No exact change.** Stored entitlements are opaque keys (`acc:<project>:<permission>:<holderKind>:<holder>`) with `change: null`, so a requested revocation could only ever be a review item (RECOMMENDATION_NOT_EXECUTABLE).
3. **No verification source.** The journey proves a removal only with a LATER COMPLETE observation of that entitlement; nothing supplied one.
4. **No composition / own switch.** The only wiring shared the installation-wide switch of the access journey.
Plus one defect found while testing (section 4): a sibling journey could execute another journey's approved recommendation.
Requirement IDs involved: XP14 (access remediation and recertification workflow), G20 (auditor access; unchanged), R76-03 (policy enforcement to remediation lane, same removal capability), G10 (notifications; untouched).

## 2. What was added (no new engine, no new store, no domain logic)
- `variants/ops-recert/recertSource.ts`: `createKvRecertSource(kv)` built from existing stored-record functions and `recertInputs`. `load()` returns the evaluator inputs from stored records, or null when there is no observation or any stored record is invalid or truncated. An entitlement carries an EXACT removal change only when the newest stored observation was taken from the SAME committed run whose grant analysis names the project's permission scheme, and the holder is addressable by one grant (a named group, anyone, any logged-in user) for browse or administer. Role-derived groups, role members, application roles and individuals stay review items. Blast radius (R77 correction): the grant is shared by every project on the scheme, so the change is also withheld (review item, reason `SCHEME_SHARED_BY_<n>_PROJECTS`) unless the run was complete and names exactly ONE project on the scheme; an incomplete run answers `SCHEME_USE_UNKNOWN` (unknown impact is not zero impact). Effective individual access, nested groups and inherited roles are still not computed. `observe(key)` returns the newest STORED observation (never collects; an incomplete one answers present null, never absent) and answers null when the stored history is truncated, because the newest observation may then be missing.
- `variants/ops-recert/recert.ts`: `composeRecertWiring` = existing ACCESS_REMOVAL change store + existing access-removal adapter + the source, with its OWN kill-switch chain (scope `RECERT_REVOKE`, default OFF).
- `variants/ops-recert/overlay*`, manifest and registry entry `ops-recert` (isolated variant, same variant build system).
- `journeyKit.ts`: every journey step now refuses a recommendation whose kind the journey does not take (RECOMMENDATION_KIND_MISMATCH).

## 3. Journey and controls
observe (`ft_recertObserve_v1`, stored evidence, no Jira call) -> decide REVOKE_REQUESTED (licensed, attributed) -> Enable (own switch; flag must be on) -> Propose (exact grant, live re-read, dry run) -> a DIFFERENT administrator approves -> typed confirmation -> removal of exactly one grant -> independent read -> a LATER COMPLETE observation of a NEW committed run shows it absent -> PROVEN. A request, an approval or an execution alone never counts as remediation. Default flag OFF; a closed switch refuses at propose, execute and inside the adapter before each request; Disable after approval refuses the run. Tenant isolation and audit are those of the base deps and the engine.
The deployment flag is the engine's `ENTERPRISE_WRITE_ACCESS_REMOVAL`: recertification and access removal share one engine and so one flag (a separate flag would need a new engine spec, which is not done). Each has its own switch, so enabling the access journey never opens recertification and the reverse (tested in one install).

## 4. Minimum scope
| Scope | Operation | Needed by |
|---|---|---|
| `delete:permission:jira` | `DELETE /permissionscheme/{id}/permission/{grantId}` | recertification revoke |
Not requested, and why: `write:project-role:jira` (the source never proposes a role-actor removal), the nine field and association read scopes (no field or association capture), any write scope, any external host. The grant and scheme reads ride on the shipped classic read scopes (UNVERIFIED, as in the access-removal variant); the per-endpoint mapping could not be checked against vendor documentation from this environment and stays UNVERIFIED. The scope set is a strict subset of the access-removal variant's. Production permissions are unchanged.

## 5. Finding fixed: cross-journey execution
With the recert and access journeys wired side by side, `ft_opsAccessExecute_v1` executed an approved recertification change (same engine, same change record schema), under the access switch instead of the recert switch. Cause: `journeyKit` checked the recommendation kind only when proposing. Now every step refuses a kind the journey does not take. Failing-first test: `opsRecertVariant.r77.test.ts` (cross-journey refusal).

## 6. Composition (pending)
It is NOT added to `variants/ops-composed/compose.ts` here: another change is editing that file. After that change merges, `composeRecertWiring` is spread into the composed slots and the composed scope table gains no scope (`delete:permission:jira` is already there). Recertification needs no external egress.

## 7. Open, unsupported or externally blocked
Hosted run; scope verification at staging; a sample of real data; production wiring; entitlements held by role members, application roles or individuals remain review items (no exact change: not stored); group membership and nested groups are not stored, so effective access is not established; the later complete observation needs a new committed deep run (the existing collection), which this variant does not schedule.
