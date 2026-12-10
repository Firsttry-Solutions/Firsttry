# Free, paid and enterprise blockers (R76)

Source: COMM2 release blockers by track (2026-12-08), `TRACEABILITY_MATRIX_R76.md`, `FORGE_CONTRACT_R76.md`, the R76f orchestrator todo (QA3, AUDIT3, PRIV3, IDENT2 residuals). Facts only; no recommendation to ship or not to ship.

Evidence labels: **KNOWN** (a repository source or owner statement exists), **UNKNOWN** (no evidence either way), **BLOCKED** (needs an owner or third-party action), **ESTIMATE** (author figure, not measured). Matrix state vocabulary is in `TRACEABILITY_MATRIX_R76.md`: production 3.0.0 is commit `4628a279` (free, no `licensing` block). Candidate functionality is not released; hosted evidence is NONE for every row; exact-SHA CI is attached to none until the final SHA.

## 1. Where the product stands (KNOWN)
- Production 3.0.0 is free. Of 183 matrix rows, 92 are CANDIDATE_REACHABLE in the unreleased candidate and only a small number are verified in the production tree (count and rule: `TRACEABILITY_MATRIX_R76.md`, "Maturity dimension"). DEFAULT_OFF rows stay distinct.
- Paid-class keys are DEFAULT_OFF because the manifest declares no `licensing` block and the licence fallback is compiled out. UNKNOWN: current genuine installs, reviews, partner verification and payout status.

## 2. FREE-release blockers (ship the candidate as a free minor or major version)
| # | Blocker | Label | Owner decision |
|---|---|---|---|
| A1 | Hosted acceptance on the exact candidate in an authenticated admin site (Q05, C11 restricted-visibility check) | BLOCKED; result UNKNOWN | Authorise staging deployment and the hosted procedure |
| A2 | Exact-SHA CI green on the release SHA; guarded release record (SHA, asset digest, approval) (Q01 is for an earlier SHA; Q04) | KNOWN not attached | Approve the SHA |
| A3 | Version class: new scopes or licensing means a major version with admin approval and no admin email; `forge lint` with the public app id, run coordinator-side (L15, Q03) | `forge lint` result UNKNOWN | Approve version class and communication |
| A4 | Listing and docs truthfulness against unreleased features; stale text (LIMITATIONS "daily drift function", security index "does not detect drift") (L17, M07) | KNOWN stale text | Approve wording |
| A5 | Monitored support mailbox, registered security contact, AMS access, incident-response tabletop (L13) | KNOWN unverified; AMS tickets UNKNOWN | Authorise T1-T6, confirm in Partner Portal |
| A6 | Identity-dependent workflows stay DEFAULT_OFF until the privacy decision (G04, R76-17, G01, X03) | decision UNKNOWN | Accept or reject identity persistence |
| A7 | Contracting identity, DPA and terms binding, security questionnaire answers (X13, X15) | UNKNOWN | Legal review |
| A8 | Known coverage defect fix and disclosure (register R14); `tsc` baseline of 74 errors in unshipped modules (Q02) | KNOWN | Confirm acceptable |
| A9 | Scale limits to disclose, not to claim around: admin view read returns RESPONSE_TOO_LARGE at about 20,000 findings; the xl local run ends PARTIAL (QA3); audit retention is 364 days only for small and medium sites, 152 days (large) and 50 days (xl) at default limits (AUDIT3, event rates ASSUMPTION): do not advertise 365-day retention for large or xl | KNOWN (local harness) | Approve disclosure wording |

## 3. PAID-release blockers
| # | Blocker | Label | Owner decision |
|---|---|---|---|
| B1 | Atlassian written answer: free to paid on the same listing, paid-via-Atlassian restriction, treatment of existing installs (L05, L08). Request SUBMITTED by the owner 2026-12-08; no ticket id on record | BLOCKED on Atlassian; ticket id UNKNOWN | Record the ticket id; follow-up needs owner authorisation |
| B2 | `licensing` not in the manifest; major-version re-approval (10 to 15 business days is an ESTIMATE, L11) | KNOWN not done | Approve after B1 |
| B3 | Licence context in scheduled and consumer invocations, and non-production `--license` behaviour, unknown (FORGE_CONTRACT_R76) | UNKNOWN until a hosted test | Authorise non-production licence tests |
| B4 | Paid features both reachable and gated: no gadget entry for some campaign and pump switches; first-paid scope undecided | KNOWN; needs recount at the release SHA | Decide first-paid scope |
| B5 | Free floor confirmed: export and verification of existing evidence in every licence state (owner directive), drift read, lapsed-customer reads | owner directive KNOWN; hostile-test coverage in candidate only | Confirm the floor |
| B6 | Pricing and packaging; no permanent free tier confirmed (L09) | UNKNOWN | Decide after B1 |
| B7 | Partner verification, payout and tax identity (L10) | UNKNOWN; portal only | Owner |
| B8 | Support SLA and support URL; bounty applicability once paid | NOT DONE | Approve SLA option |
| B9 | Hosted Forge cost unmeasured; per-install cost is local harness only | UNKNOWN | Authorise hosted measurement |
| B10 | Buyer validation, no cold outreach (L12) | UNKNOWN | Decide approach |
| B11 | Workload value: W1-W7 figures are a synthetic model on author estimates (W6 net about 17 percent of manual, and the second person's approval is not modelled); no savings claim is permitted | KNOWN (`WORKLOAD_MEASUREMENT_R76.md`) | Hosted and customer measurement protocol, section 9 |

## 4. Longer-term ENTERPRISE gaps (scope kept, not release blockers)
- Delegated auditor access (G20): a scoped read-only auditor module exists in the candidate (IMPLEMENTED, not reachable by a non-administrator) but the manifest has no `jira:globalPage`, so a non-admin has nowhere to open the app (manifest change and version bump needed); gated by `ENTERPRISE_AUDITOR_ACCESS` and identity persistence; hosted behaviour UNVERIFIED; delegated export gating (R76-08) still off.
- Privacy residuals (PRIV3, IDENT2): free-text erasure inside hashed records is not built (documented RETENTION limit); older decision, approval, exception and verification links unmigrated; remediation ACTOR_LINK v1 unbound; campaign creation fingerprint is an unkeyed hash over pseudonyms (finding); `report:personal-data` scope is an owner decision.
- Integration still to wire: pack coverage port in the production export path so exports are format 6 and signed; key-history export resolver (owner decision).
- Capabilities not started or blocked: G10 reminders, G11 attestation ledger, D07 and D08 baseline and drift acknowledgement, D10 who-changed (new scope), XP09 financial value, XP14 governed bulk admin (write scopes unapproved), XP16 cross-environment, XP20 to XP23 Confluence, Azure DevOps and cross-platform (feasibility only), P10 sealed export, L16 legacy entitlement reconcile.
- Assurance: Atlassian Enterprise Certified eligibility UNKNOWN (Cloud Fortified closed to new submissions); SOC 2 and ISO 27001 not held; prod-proof gate not run (needs secrets); 109 placebo `expect(true).toBe(true)` tests and 23 test files outside the vitest include are an owner triage decision (QA3).
