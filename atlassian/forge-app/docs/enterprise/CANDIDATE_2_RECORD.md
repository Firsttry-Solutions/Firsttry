# Candidate 2 record (R68; integration branch `enterprise/integration-r67`)

This file is the docs-only final commit of the batch, so that the exact-SHA Reviewer Demo Guard (which runs on a push only when `tools/**`, `docs/**` or `atlassian/forge-app/docs/**` change) exists for the head. It records lineage and known limits; it changes no code, manifest, scope or dependency.

## SHA lineage (each CI Core and Reviewer Demo Guard run was read at its exact SHA before the next step)
| SHA | Content |
|---|---|
| 1b196904 | previous accepted head (change plan, licence candidates, hosted checklist) |
| a2da7c98 | resumable admin comparison, filters and dashboards, project review, plain-language first run |
| 88aaaeb0 | deadline-reserve PARTIAL commit for FULL admin jobs, cheaper role reads, project picker, support details |
| 06371f87 | review report, gated scheduled deep path, schemes with no project, app disclosure, deterministic audit scan |
| 449c518c | per-row status of the 139 rows with a gate (frozen as the deployed candidate 1; branch `candidate/enterprise-staging-449c518c`) |
| a6e2ba63 | scheduled re-evaluation sees sharded runs, sharded lifecycle proofs, XP namespace, claims, lint and fingerprint gates |
| e03bda17 | campaign service types exported (TS4060), handler graph compile gate |
| a4db8650 | legacy evidence integrity in verification, scheduled monitoring proof, wording, corrected permission proposals |
| (this commit) | this record |

## What changed since candidate 1 (449c518c) that matters to the approval package
- Defect fixed: the pump's scheduled re-evaluation never saw a sharded run (and never accepted a legacy id); symptom list in `HOSTED_ACCEPTANCE_READINESS.md`.
- Defect fixed: `ft_getDriftMonitor_v1` turned an unreadable earlier run into a service error.
- Defect fixed: the verification port did not recompute the hash of a stored legacy snapshot.
- Declaration diagnostics: `CreateInput` and `CreateOut` exported; `tests/ci/handler_graph_compile.test.ts` compiles the handler graph with declaration emit.
- Manifest, scopes, dependencies and workflows: unchanged since candidate 1 (`tests/ci/manifest_fingerprint.test.ts` pins the manifest).
- Additive customer-visible wording: governance panel and older score view say MET, NOT MET, NOT ASSESSED (and the panel PARTIAL, NOT READY, NOT APPLICABLE, UNKNOWN); no Scoreboard, PASS or FAIL.
- Docs only, no manifest change: `PERMISSION_PROPOSALS.md` (three packages, granular read scopes, exact diff), `B1_RECONCILIATION.md`, `TRACEABILITY_139_ROWS.md`.

## Known limits (not defects of the change, stated so nobody assumes more)
- Nothing in this branch has been observed on a real Jira site; every LOCAL_PROVEN row is harness proof. `forge lint` is run by the coordinator, not in CI.
- The scheduled path cannot collect permission mapping or project roles until a hosted run proves the app identity may read them (`APP_DEEP_READABILITY` is empty); scheduled FULL is a harness option only.
- xl sites finish a FULL administrator collection as a PARTIAL committed run without project roles; the hourly point allowance (3,000 points per hour) is an assumption and the real tier is unverified.
- Group membership by group (who is in a group) is not read; per-group counts through `user/groups` are a recommendation, measured in the harness only.
- Licensing stays disabled; identity persistence stays OFF by default; no new scope is requested.
