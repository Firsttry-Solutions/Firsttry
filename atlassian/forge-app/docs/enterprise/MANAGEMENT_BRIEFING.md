# Management briefing (read-only generation, separate delivery)

Code: `src/domain/enterprise/briefing/*`. Tests: `tests/enterprise_briefing/briefing.test.ts`. Status: domain and ports only; no resolver, no pump wiring, no storage adapter yet.

## Generation
`generateBriefing` runs per audience (administrator, or one role slot). Order: the central decision for each source capability (`VIEW_EVIDENCE`, `VIEW_CAMPAIGNS`, `VIEW_AUDIT_HISTORY`) is made first; if none is allowed nothing is read and no briefing exists. Only allowed sources are read. Interactive use passes `(cap) => authorize(cap, ctx)`; scheduled use (no user) passes `roleSlotAuthorizer(slot)`, which reads the same `CAPABILITY_REQUIREMENTS` table. The capabilities that were allowed are recorded in `audience.capabilities`.

Sections: what changed since the previous briefing; what matters now (expired and expiring exceptions in the existing exception order, overdue campaigns, then open findings in the existing severity order; no new score); what was handled automatically (system audit records); what remains unresolved; decisions that need human authority (each statement names the role slot from `DELEGATED_CAPABILITY_ROLE`). Each statement carries record references (id and content hash) confirmed by a `RecordVerifier`; an unverified item is dropped and the omission is stated. Each section lists what it does not cover. An unavailable or failing reader gives `NOT_AVAILABLE`, never zero. Statements pass `claimsGuard`. Project-bearing rows are shown to a role audience only when a `ProjectVisibility` port says so; without it they are omitted and counted.

The briefing is created once per audience and period (`brf-<audience>-i<period>`), versioned, content-hashed, chained to the previous briefing, and stored create-only. Regenerating the same period returns the stored record.

## Portable report
`buildPortableBriefing` writes `briefing.json`, `briefing.txt` and `manifest.json` with the evidence packs' deterministic zip writer and integrity statement. It is not a Jira evidence pack: the underlying evidence is exported through the existing format 5 export. Unsigned; integrity only.

## Distribution
`DeliverySurface` is an interface; the only implementation, `inProductSurface`, is a stored, permission-checked view: the viewer must hold every capability the briefing was made with, and the hash is verified before the record is returned. No email, webhook, remote or Jira notification exists. Options: `BRIEFING_DELIVERY_OPTIONS.md`.

## Schedule seam
`briefingDue(rule, nowUtc, last)` wraps the campaign recurrence: missed periods give one current briefing and a skipped count. R74: wired into the pump as `B.generateBriefings` (SYSTEM_GENERATE_BRIEFINGS, paid, proposed not approved; SYSTEM_GOVERNANCE_PUMP.md). Original note: a scheduled run has no user, needs its own system capability (a shared-contract change) and the entitlement gate, so it is left to an owner decision.

## Limits
Reader adapters for automatic actions, record verification and project visibility, and the production create-only store, do not exist yet. Reference hashes of decisions, exceptions and campaigns are the stored evidence keys of the existing row DTOs. Workload effect is unmeasured: only synthetic tests exist.

## Hardening (r72)
- Authorities are separate. GENERATION is a system actor with no user (`SystemAuthority` port; `staticSystemAuthority` answers only the three read source capabilities); it fixes which sources an audience may contain. VIEW and DOWNLOAD (`view.ts`) re-authorise the CURRENT viewer on every call through the central decision (uncached) and check each statement's own scope (`statement.scope` = capability + project). Revoked viewer: DENIED. Narrower viewer: filtered view with an omission count, never the stored text. The download zip is built from that view (same deterministic zip writer and integrity statement; manifest carries the stored record hash). Stored hash is verified first. `inProductSurface` (all-or-nothing, capability only) is superseded for any surface that handles project-bound rows.
- After a licence lapse the viewer's authorizer decides per capability (`tierGatedViewer`, FREE/PAID from `capabilityTiers.ts`): evidence-scoped statements stay viewable, PAID-scoped ones are omitted and counted.
- Rows are ids, states, severities and counts only; no remediation or issue summaries, titles or issue keys.
- `generateIfDue` (`scheduled.ts`): clock, create-only period markers, create-only briefing store, readers, system authority, entitlement gate. Not wired into the pump. Unlicensed: nothing read, nothing created. A stored briefing without its marker is re-verified and committed (RECOVERED), never regenerated. Missed periods: one briefing plus a skipped count.
- Evidence age is stated first in "what matters now"; older than 7 days is stated as not current. A failing reader marks only the sections that depend on it NOT_AVAILABLE.
- Size: at most 240 KiB serialized (`MAX_BRIEFING_BYTES`); 25 statements per section; any further or size-removed items are counted in `notShown` with the paged export names in `pagedExports` (list by record id). 5,000 exceptions measured in the hardening test.
- Exceptions ledger (governance-by-exception) enters only through `ExceptionsLedgerReader` (ids, state, severity, group, escalation, changed; quiet count; coverage). It feeds changed, material, handled-automatically, limitation and escalation statements.
- No customer compiles anything: generation is scheduled, the surface is a stored view. No email, webhook or Jira notification exists.
Limits: no storage adapters (briefing store, period store), ledger adapter, entitlement adapter or pump wiring yet; the system authority for scheduled generation still needs the owner decision on a shared-contract system capability.
