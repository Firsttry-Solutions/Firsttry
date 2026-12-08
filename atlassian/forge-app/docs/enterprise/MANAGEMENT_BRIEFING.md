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
`briefingDue(rule, nowUtc, last)` wraps the campaign recurrence: missed periods give one current briefing and a skipped count. The pump is not wired: a scheduled run has no user, needs its own system capability (a shared-contract change) and the entitlement gate, so it is left to an owner decision.

## Limits
Reader adapters for automatic actions, record verification and project visibility, and the production create-only store, do not exist yet. Reference hashes of decisions, exceptions and campaigns are the stored evidence keys of the existing row DTOs. Workload effect is unmeasured: only synthetic tests exist.
