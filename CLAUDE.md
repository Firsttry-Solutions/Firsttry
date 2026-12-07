# FirstTry Evidence — execution rules (R67, mandatory, inherited by every builder, reviewer, integration agent and session)

## Token economy and direct execution
Unnecessary token consumption is prohibited. Token efficiency never narrows approved scope (E01–E16 stay mandatory), weakens security, skips necessary tests or conceals failures. Objective: maximum verified progress per token.

Do not: re-read whole repos or the whole ledger each round; repeat research/inspections/manifest comparisons/artifact rebuilds without a material change; re-run unchanged isolated suites or the full suite after minor edits; repeat exhausted auth/support investigations; spawn duplicate agents on one issue; run general hostile audits where targeted checks suffice; write roadmaps for approved work; reproduce prior summaries; re-ask recorded decisions; add unnecessary docs/abstractions/infrastructure; chase speculative defects without evidence.

Context: keep one compact execution record (objective, branch+SHA, requirements, assignments, blockers, acceptance, pending decisions, evidence locations, next action). Update only deltas; reference evidence, do not copy it. Pass each agent only the contracts, files, requirements and evidence it needs.

Agents: reuse existing ones; one assignment, defined file ownership, acceptance criteria, completion condition, bounded report. Lowest-cost adequate model; high effort only for hard architecture/security/concurrency/correctness. Stop an agent when its criteria are met. Never `git stash` in shared worktrees.

Testing: focused test reproducing a confirmed defect -> smallest fix -> affected tests -> relevant integration tests -> ONE full suite at a meaningful integrated checkpoint -> exact-SHA CI. Re-run broader suites only when coverage materially changed. Never weaken assertions; expected-fail tests stay unresolved acceptance failures.

Reporting: delta-only, normally <= 500 words: work done, SHA + components, tests and real results, new material defects, blockers, owner decisions needed, commercial outcomes, next action, token usage only if genuinely available (never estimate). Logs and evidence stay in project records. Exceed the limit only for a material security/compliance/correctness issue.

Cycle: IMPLEMENT -> TEST -> INTEGRATE -> VERIFY -> REPORT. No unauthorised deployment, no additional expenditure, no merge without exact owner approval.
