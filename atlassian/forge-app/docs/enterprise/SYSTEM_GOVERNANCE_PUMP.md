# System governance pump steps (R74)

Owner decision: narrow system capabilities for (a) governance-by-exception evaluation and (b) management-briefing generation, wired into the EXISTING hourly pump (`runPumpMaintenance`). No second scheduler, no manifest/scope/trigger change, no egress, no web trigger, no Jira call, no user impersonation, no unrestricted system authority.

Code: `src/infra/enterprise/systemGovernanceSteps.ts` (steps, observation builder, KV briefing and period stores, ledger reader), `src/infra/enterprise/pumpMaintenance.ts` (wiring, per-invocation read memo, `newestCommittedRunHint`), `SYSTEM_CAPABILITIES` in `sharedContracts.ts`. Tests: `tests/runtime/acceptance/28_system_governance_pump.test.ts` (harness world, FakeKvs, `killAfterWrite`), `tests/domain/enterprise/decisions/delegation.test.ts`.

## Capability and tier table
| System capability | Step (order) | Tier | Approval status |
|---|---|---|---|
| `SYSTEM_EVALUATE_EXCEPTIONS` | `E.evaluateExceptions` (after D, before B) | PAID (needs active/trial entitlement) | **proposed, not approved** (owner decision needed; R72) |
| `SYSTEM_GENERATE_BRIEFINGS` | `B.generateBriefings` (after E, before C) | PAID | **proposed, not approved** (owner decision needed; R72) |

Existing system capabilities are unchanged. Neither new capability implies the other or any existing one; the context is sealed per invocation and bound to the installation (tenant) and invocation; each step checks its OWN capability first (`createSystemAuthority` accepts a narrower grant; the default is the scheduled worker's set). Free floor: after a lapse nothing paid runs, but the stored ledger and briefings stay readable (`readExceptionsView`, `viewBriefing` + `tierGatedViewer`).

## Behaviour
- **Evidence-based control verification (system) vs viewer task visibility.** E reads only STORED committed evidence (`descriptorOfRun`, `assessRisks`, drift gate) and writes the finding ledger (`evaluateAndPersist`). Neither step reads Jira or any viewer-restricted information. Briefings hold only statements derived from stored evidence and the ledger, each with a verified (record id, hash) pair; they are permission-filtered for each viewer at VIEW time by `briefing/view.ts` (per-statement capability and project, re-authorised on every view; revoked viewer = DENIED).
- **Gates, in order:** own system capability -> entitlement (`paidFeaturesAllowed` on the state the pump handed over; the pump itself applied `scheduledRunGate` and the administrator opt-in `scheduleEnabled` first) -> optional `monitoringOptIn` port (absent: the pump opt-in is the authorisation) -> evidence present.
- **Policy.** Escalation uses the newest stored, validated, person-authorised `EscalationPolicy`. None: the ledger is still evaluated with an ephemeral never-escalating policy (not stored, authorised by nobody), so no escalation is asserted.
- **Stale evidence** (> 30 days, the verification window): a second observation `<run>~stale` is recorded once (coverage UNKNOWN, `STALE_EVIDENCE`, nothing resolved, nothing claimed fresh). **Coverage** that cannot be evaluated is PARTIAL/UNKNOWN with the scopes listed, never passing; the briefing states the limitation and the evidence age.
- **Bounded, idempotent, resumable.** One `evaluateAndPersist` per pump (its own 64-bucket bound; KVS rate: pumps are >= 1 minute apart); `IN_PROGRESS` / `RATE_LIMITED` resume with the same deterministically rebuilt observation on the next pump; an applied run is a no-op (`ledgerStatus`, 2 reads). Briefing: weekly ADMIN audience, create-only briefing and period marker, one briefing per period however many runs; a briefing stored without its marker is re-verified and committed next pump. Steps are isolated: one failing step is reported FAILED and the others still run.
- **Lease.** E takes the shared `ftlock` lease as a mutex (held lease = SKIPPED `LEASE_HELD`). The per-write fence check is NOT passed to the ledger (the ledger commit is create-only and atomic; see GOVERNANCE_BY_EXCEPTION.md); idle checks and the briefing step need no lease.
- **Idle cost** with both steps: pinned by `24_idle_pump_budget` (unchanged: <= 30 reads, <= 25 KB, 0 writes). This needed a per-invocation read memo (`memoizeReads`: A, D, E share the job scan; any write drops it) and a cheap idle check (newest committed job record, no probe; ledger status; briefing period marker + key listing).
- **Storage.** Briefing, period markers and the cadence anchor live under `ft:gov:v1:exl:brf:` (sub-namespace of the EXCEPTION_LEDGER family: retention class, 365-day TTL and delete-all already apply).

## Limits (UNVERIFIED where stated)
- Harness proof only (FakeKvs, fake clock, simulated lease); NOT hosted. Hosted lease, `FAIL_IF_EXISTS` and rate behaviour are UNVERIFIED.
- `descriptorOfRun` does not yet populate project permission data (`projectAccess` is empty), so on real evidence today E records coverage PARTIAL/UNKNOWN and no rule findings; the finding path is proven with an injected descriptor. Findings volume on real installations is UNVERIFIED.
- Governance-by-exception exception terms (`Observation.exceptions`) and `deadlineUtc` are not supplied (no decision/exception reader is wired into this step): accepted-risk and deadline escalation are not exercised by the pump yet.
- Briefing sections for campaigns, decisions, exceptions, remediation and audit state NOT AVAILABLE (their record references are not verifiable by this adapter). Only the ADMIN audience is generated; role-slot audiences are not.
- The monitoring opt-in is the administrator's scheduled-collection opt-in; a dedicated per-feature switch (resolver) is not built.
- Delivery of candidates or briefings (notification, email) is not part of this step.
