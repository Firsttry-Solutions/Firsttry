# Workflow workload measurement R76 (SYNTHETIC ONLY)

Evidence class of EVERY figure in this document: **SYNTHETIC_ONLY**. No customer measurement and no hosted measurement exists. **No savings claim** is made or permitted from anything here (rules in section 7).
**Status of the figures: a MODEL, not a measurement.** No time was measured by a clock, on a customer, or on a hosted site. The manual seconds, the seconds per FirstTry action, the occurrence counts and the reference site are all author assumptions; only the FirstTry ACTION COUNTS are derived (from source, and for two steps from a jsdom run). Every "net" figure below is the arithmetic of those assumptions. In this document "shipped gadget / shipped UI / shipped source" means the CANDIDATE source tree (`integration/r76g`), NOT the Marketplace release: production 3.0.0 (commit `4628a279`) contains none of the keys the W1-W7 procedures use (`ft_recordDecision_v1`, `ft_setCollectionFlags_v1`, `ft_startCollectionJob_v1`, `ft_exportOpen_v1` are absent from its tree, and its manifest has no scheduled trigger), so no figure here describes anything a customer can do today (see `TRACEABILITY_MATRIX_R76.md`, column Prod 3.0.0).

Source of truth: `docs/enterprise/workload_measurement_r76.json` (workflow data), `tests/enterprise_acceptance/workload_measurement_r76.test.ts` (drives the shipped gadget, derives reachability from source, runs the UNMODIFIED ledger `assessWorkloadV2` / `workloadGateV2`, and asserts that this document carries the computed figures). Ledger rules: `WORKLOAD_LEDGER.md`. Commit assessed: `126aacb1b77a2db473435871842f8c81cce73cd8` (the test records the commit it ran on in every artefact).

## 1. What is measured and what is not
The directive (R76 item 13) asks for ACTIVE HUMAN EFFORT per complete customer workflow, not step counts and not test duration. Here:
- Manual baseline: what a Jira administrator does today without FirstTry. Every active second is an **AUTHOR_ESTIMATE** for the assumed reference site below. Not measured, no external source. Pain-point ids (P01..P13 of `COMPETITOR_COVERAGE_R76.md`, itself sourced from `firsttry-private/r68/competitor_register.md`) are cited only to show that the pain is documented; the register supplies no timings and none were invented from it.
- FirstTry procedure: the real user actions (clicks, inputs, switches) the shipped gadget requires. The ACTION COUNT comes from the shipped UI source, and for the two steps the jsdom harness can reach (first collection, pack download) from a DOM-driven run (three runs, identical). The SECONDS per action (reading, clicking) are author estimates; platform steps (Marketplace install, adding the gadget to a dashboard) are assumed and not driven.
- Reference site REF-SITE-A (ASSUMED): 10 projects, 3 permission schemes, about 200 accounts, one Jira administrator, 12 findings and 4 evidence periods per year. None of these figures is measured.
- Harness performance (test duration, collection speed) is NOT used anywhere. No customer saving is inferred from harness performance.

## 2. Per-workflow result (seconds of ACTIVE human effort per year)
Columns: manual = assumed manual baseline; FirstTry = active seconds of the driven/derived FirstTry procedure; first-year / steady-state per the ledger (ONCE tasks count in year one only); verdict = what `assessWorkloadV2` returns, evidence class SYNTHETIC_ONLY.

| ID | Workflow | Status | Manual first-year / steady | FirstTry first-year / steady | FirstTry real user actions per year | Ledger verdict (reasons) |
|---|---|---|---|---|---|---|
| W1 | Installation and initial authorised configuration | COMPLETE_DEFAULT_OFF | 3600 / 0 | 315 / 0 | 8 | NOT_ELIGIBLE (STEADY_STATE_NET_NOT_POSITIVE; CONTROL_COVERAGE_DEGRADED); net 3285 / 0 |
| W2 | Routine monitoring without login | COMPLETE_DEFAULT_OFF | 9600 / 9600 | 360 / 360 | 12 | NOT_ELIGIBLE (CONTROL_COVERAGE_DEGRADED); net 9240 / 9240 |
| W3 | Existing corrective-task discovery | COMPLETE_DEFAULT_OFF | 8640 / 8640 | 880 / 720 | 59 | SYNTHETIC_ONLY (NO_HOSTED_OR_CUSTOMER_EVIDENCE); net 7760 / 7920 |
| W4 | Duplicate-work prevention | COMPLETE_DEFAULT_OFF | 2880 / 2880 | 360 / 360 | 24 | SYNTHETIC_ONLY (NO_HOSTED_OR_CUSTOMER_EVIDENCE); net 2520 / 2520 |
| W5 | Automatic verification | COMPLETE_DEFAULT_OFF | 14400 / 14400 | 400 / 400 | 32 | SYNTHETIC_ONLY (NO_HOSTED_OR_CUSTOMER_EVIDENCE); net 14000 / 14000 |
| W6 | Necessary human decisions | COMPLETE_DEFAULT_OFF | 11520 / 11520 | 9600 / 9600 | 288 | SYNTHETIC_ONLY (NO_HOSTED_OR_CUSTOMER_EVIDENCE); net 1920 / 1920 |
| W7 | Management reporting | COMPLETE_DEFAULT_OFF | 7200 / 7200 | 120 / 120 | 4 | SYNTHETIC_ONLY (NO_HOSTED_OR_CUSTOMER_EVIDENCE); net 7080 / 7080 |
| W8 | Evidence-pack preparation | COMPLETE | 9600 / 9600 | 260 / 260 | 8 | NOT_ELIGIBLE (CONTROL_COVERAGE_DEGRADED); net 9340 / 9340 |
| W9 | Troubleshooting and recovery | COMPLETE | 4800 / 4800 | 165 / 165 | 10 | SYNTHETIC_ONLY (NO_HOSTED_OR_CUSTOMER_EVIDENCE); net 4635 / 4635 |

Machine-checked lines (the test requires every line below verbatim):

- W1: COMPLETE_DEFAULT_OFF; W1 manual 3600/0; W1 firsttry 315/0 actions 8; W1 net 3285/0 NOT_ELIGIBLE
- W2: COMPLETE_DEFAULT_OFF; W2 manual 9600/9600; W2 firsttry 360/360 actions 12; W2 net 9240/9240 NOT_ELIGIBLE
- W3: COMPLETE_DEFAULT_OFF; W3 manual 8640/8640; W3 firsttry 880/720 actions 59; W3 net 7760/7920 SYNTHETIC_ONLY
- W4: COMPLETE_DEFAULT_OFF; W4 manual 2880/2880; W4 firsttry 360/360 actions 24; W4 net 2520/2520 SYNTHETIC_ONLY
- W5: COMPLETE_DEFAULT_OFF; W5 manual 14400/14400; W5 firsttry 400/400 actions 32; W5 net 14000/14000 SYNTHETIC_ONLY
- W6: COMPLETE_DEFAULT_OFF; W6 manual 11520/11520; W6 firsttry 9600/9600 actions 288; W6 net 1920/1920 SYNTHETIC_ONLY
- W7: COMPLETE_DEFAULT_OFF; W7 manual 7200/7200; W7 firsttry 120/120 actions 4; W7 net 7080/7080 SYNTHETIC_ONLY
- W8: COMPLETE; W8 manual 9600/9600; W8 firsttry 260/260 actions 8; W8 net 9340/9340 NOT_ELIGIBLE
- W9: COMPLETE; W9 manual 4800/4800; W9 firsttry 165/165 actions 10; W9 net 4635/4635 SYNTHETIC_ONLY

Reading the table honestly:
- A NOT_ELIGIBLE verdict with a large positive net means the ledger refused the entry for a reason other than seconds (see section 5). The net seconds are shown because the arithmetic is the ledger's, but they are assumption-driven and SYNTHETIC_ONLY.
- The seconds are only as good as the author estimates. Changing one manual estimate by a factor of two changes the net by the same factor; there is no basis in this repository to bound them.
- W3-W6 are now reachable through the shipped gadget (R76f: `src/gadget-ui/src/governance/*`, section 4). Their action counts come from the shipped UI source and were cross-checked against the DOM-driven acceptance test `tests/runtime/acceptance/36_governance_workflows_r76f.test.ts` (it performs exactly: template 4, campaign 5, activate 2 = 11 actions for W3's one-off step; select outcome, type justification, submit, confirm = 4 for one W6 decision; click and confirm = 2 for one W5 verification); the seconds remain AUTHOR_ESTIMATE. R76f changed three FirstTry-side estimates because the shipped UI added confirmation clicks: w3-f-001 120 s / 3 actions to 160 s / 11 actions, w5-f-001 20 s / 1 action to 25 s / 2 actions, w6-f-001 150 s / 3 actions to 155 s / 4 actions (each added click costed at the 5 s the data already uses for one click, w1-f-004). The manual baselines are unchanged.

## 3. Per-workflow procedures
In each table `A` = active human task (counted), `W` = wait or automatic (0 active seconds, listed, not counted). `Evidence of the action count`: DOM_DRIVEN = performed by the jsdom run of the real gadget; STATIC_SOURCE = the control exists in the shipped gadget source (not DOM-driven here); ASSUMED_PLATFORM = Atlassian platform step; DOM_PRESENT = controls found in the driven DOM, not exercised; VERIFIER_DRIVEN = the shipped offline verifier accepted the pack the UI downloaded.

### W1 Installation and initial authorised configuration

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P01, P13.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w1-m-001: Export users and group memberships; build a baseline sheet | ADMINISTRATOR | 1200 | ONCE | 1 | ONE_TIME_ONBOARDING |
| w1-m-002: Read each of 3 permission schemes and note public (anyone) grants | ADMINISTRATOR | 1800 | ONCE | 1 | ONE_TIME_ONBOARDING |
| w1-m-003: Map 10 projects to their permission schemes | ADMINISTRATOR | 600 | ONCE | 1 | ONE_TIME_ONBOARDING |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w1-f-001: Install from the Atlassian Marketplace and consent (platform step, not driven) | A | ADMINISTRATOR | 90 | ONCE | 1 | 3 | ASSUMED_PLATFORM |
| w1-f-002: Add the gadget to a Jira dashboard (platform step, not driven) | A | ADMINISTRATOR | 60 | ONCE | 1 | 3 | ASSUMED_PLATFORM |
| w1-f-003: Read the first-run guide and preflight | A | ADMINISTRATOR | 30 | ONCE | 1 | 0 | STATIC_SOURCE |
| w1-f-004: Select Refresh now (first collection) | A | ADMINISTRATOR | 5 | ONCE | 1 | 1 | DOM_DRIVEN |
| w1-a-001: Collection runs by itself (wait, no human action) | W | ADMINISTRATOR | 0 | ONCE | 0 | 0 | STATIC_SOURCE |
| w1-f-005: Read the evidence summary | A | ADMINISTRATOR | 120 | ONCE | 1 | 0 | DOM_DRIVEN |
| w1-f-006: Opt in to scheduled monitoring (one switch) | A | ADMINISTRATOR | 10 | ONCE | 1 | 1 | STATIC_SOURCE |

### W2 Routine monitoring without login

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P07.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w2-m-001: Quarterly: re-export users/groups and diff against the baseline sheet | ADMINISTRATOR | 900 | QUARTER | 1 | RECURRING_ADMINISTRATION |
| w2-m-002: Quarterly: re-read permission schemes and note changes | ADMINISTRATOR | 1200 | QUARTER | 1 | RECURRING_ADMINISTRATION |
| w2-m-003: Quarterly: write down the differences | ADMINISTRATOR | 300 | QUARTER | 1 | RECURRING_ADMINISTRATION |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w2-a-001: Hourly pump collects and records evidence with no user context (human actions after opt-in: 0) | W | ADMINISTRATOR | 0 | ONCE | 0 | 0 | STATIC_SOURCE |
| w2-f-001: Look at the monitoring panel for failing background steps (failures are shown only there; no notification channel) | A | ADMINISTRATOR | 30 | MONTH | 1 | 1 | STATIC_SOURCE |

### W3 Existing corrective-task discovery

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P05.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w3-m-001: Per finding: search Jira for an existing corrective task (12 findings per quarter, ASSUMED) | ADMINISTRATOR | 180 | QUARTER | 12 | ALERT_INVESTIGATION |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w3-f-001: Create the review campaign that scopes the findings (one-off): first-time template (2 fields, create, confirm), campaign (name, 2 dates, create, confirm), activate (click, confirm) | A | ADMINISTRATOR | 160 | ONCE | 1 | 11 | STATIC_SOURCE |
| w3-a-001: The findings list and candidate tasks load when the page opens (no click) | W | ADMINISTRATOR | 0 | ONCE | 0 | 0 | STATIC_SOURCE |
| w3-f-002: Per finding: read the candidate and confirm it (12 per quarter, ASSUMED all need confirmation) | A | ADMINISTRATOR | 15 | QUARTER | 12 | 1 | STATIC_SOURCE |

**W3: complete, DEFAULT OFF.** `ft_campCreateCampaign_v1` is now called by the gadget (campaign creation with template, scope, period and approver selection; confirmation; idempotent submit). The campaign, decision, approval, exception and verification views (`src/gadget-ui/src/governance/*`) are reachable in the gadget; every key is `ADMIN_LICENSED` and the production `manifest.yml` has no `licensing` block, so the workflow is DEFAULT OFF in the production configuration. Not hosted: harness proof only (LOCALLY_REACHABLE).

### W4 Duplicate-work prevention

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P08.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w4-m-001: Before creating a new corrective task: search other projects for a duplicate (6 per quarter, ASSUMED) | ADMINISTRATOR | 120 | QUARTER | 6 | RECURRING_ADMINISTRATION |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w4-f-001: Create the review campaign (shared one-off with W3, NOT counted twice: no task here) | shared | ADMINISTRATOR | 0 | ONCE | 0 | 0 | STATIC_SOURCE |
| w4-f-002: Per new task: select Check this finding and read the candidates (6 per quarter, ASSUMED) | A | ADMINISTRATOR | 15 | QUARTER | 6 | 1 | STATIC_SOURCE |

**W4: complete, DEFAULT OFF.** The shared campaign step is reachable (see W3). The campaign, decision, approval, exception and verification views (`src/gadget-ui/src/governance/*`) are reachable in the gadget; every key is `ADMIN_LICENSED` and the production `manifest.yml` has no `licensing` block, so the workflow is DEFAULT OFF in the production configuration. Not hosted: harness proof only (LOCALLY_REACHABLE).

Overlap warning: Same resolver family as W3; counted as a separate manual task (re-search across projects before creating a NEW task); the two workflows must not be summed in any public statement.

### W5 Automatic verification

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P07.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w5-m-001: Per remediated finding: re-read the configuration to confirm the fix (12 per quarter, ASSUMED) | ADMINISTRATOR | 300 | QUARTER | 12 | REVIEW |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w5-a-001: Pump step V records machine-observed verification from fresh evidence | W | ADMINISTRATOR | 0 | ONCE | 0 | 0 | STATIC_SOURCE |
| w5-f-001: Items the machine cannot verify: record an independent human verification (4 per quarter, ASSUMED) | A | ADMINISTRATOR | 25 | QUARTER | 4 | 2 | STATIC_SOURCE |

**W5: complete, DEFAULT OFF.** Campaigns can be created from the gadget and the independent-verification panel submits `ft_submitVerification_v1` after a confirmation; the server refuses when identity persistence is disabled or the viewer is not independent. The campaign, decision, approval, exception and verification views (`src/gadget-ui/src/governance/*`) are reachable in the gadget; every key is `ADMIN_LICENSED` and the production `manifest.yml` has no `licensing` block, so the workflow is DEFAULT OFF in the production configuration. Not hosted: harness proof only (LOCALLY_REACHABLE). Pump step V is PAID.

### W6 Necessary human decisions

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P07.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w6-m-001: Per decision: record decision and justification in a ticket/sheet (12 per quarter, ASSUMED) | SECURITY | 240 | QUARTER | 12 | REVIEW |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w6-f-001: Per decision: choose the outcome and enter the justification in FirstTry (12 per quarter, ASSUMED) | A | SECURITY | 155 | QUARTER | 12 | 4 | STATIC_SOURCE |
| w6-f-002: Per decision: link or mention the decision in the Jira ticket as well (the ticket workflow is not replaced, ASSUMED) | A | SECURITY | 45 | QUARTER | 12 | 2 | STATIC_SOURCE |

**W6: complete, DEFAULT OFF.** `ft_recordDecision_v1` is now called by the gadget (decision with justification, approval, exception request / renew / revoke, exception register). The campaign, decision, approval, exception and verification views (`src/gadget-ui/src/governance/*`) are reachable in the gadget; every key is `ADMIN_LICENSED` and the production `manifest.yml` has no `licensing` block, so the workflow is DEFAULT OFF in the production configuration. Not hosted: harness proof only (LOCALLY_REACHABLE).

Note: Policy requires a human to decide; FirstTry cannot remove that work, only relocate where it is recorded. Expected savings are small or negative.

**W6 usability note (modelled, from the same data; not a measurement).** The model gives net 1920 s per year on a manual baseline of 11520 s, i.e. 16.7 percent (about 17 percent), every second of it an author estimate. FirstTry W6 effort is 9600 s: 155 s to record plus 45 s to mention the decision in the Jira ticket, per decision, 12 per quarter. Counted actions per decision (`w6-f-001` 4, `w6-f-002` 2 = 6; 6 x 48 decisions = the 288 per year above), checked against `src/gadget-ui/src/governance/decisionsView.ts` and `common.ts`:
| Action (per decision) | In the 4 + 2 count | Required control? |
|---|---|---|
| Choose the outcome (select) | yes | Required: the decision itself. |
| Enter the justification (at least 10 characters) | yes | Required control (`decision-with-justification` is listed in the workflow's controls before and after). |
| Press "Record decision" (opens the review) | yes | Part of the two-step write; the submit validates input before anything is shown. |
| Press the confirm button in the alert dialog (focus starts on Cancel so Enter never confirms by accident; shows what is recorded and who is recorded as reviewer) | yes | Required control: review-then-confirm for every material governance write; it is also the only duplicate-submission and wrong-record guard the person sees. Not to be removed or pre-confirmed. |
| Mention or link the decision in the Jira ticket (2 actions, 45 s) | yes (`w6-f-002`) | NOT a control: an assumed duplicate entry because FirstTry does not replace the ticket workflow. It is 2160 of the 9600 FirstTry seconds (22.5 percent), the only non-control time in W6 and the one place a usability change could be considered (for example a stored link instead of a second typed note); no such change exists and no saving from it is claimed. |
| Accepted-until date (only when the outcome is ACCEPT_RISK) | no (extra action on that outcome) | Required: an accepted risk must expire. |
| Approval by a DIFFERENT person (outcome, reason if rejecting, submit, confirm) | NO, not modelled on either side | Required independent-review control, enforced by the server (an approval of a decision the same person prepared is refused). It adds a second person's effort that neither the manual baseline nor the FirstTry procedure counts, so the modelled net of W6 is overstated by an unknown amount and could be zero or negative. Do not weaken it to improve the figure. |

Conclusion for W6: the arithmetic is small and fragile, the controls that cost the most clicks (justification, confirmation, independent approval) are the ones the product exists to enforce, and no usability claim follows. Real active time per action must be measured under the protocol in section 9 before any statement about effort.

### W7 Management reporting

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P07.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w7-m-001: Quarterly: compile an access/configuration status summary for management | MANAGEMENT | 1800 | QUARTER | 1 | EVIDENCE_ASSEMBLY |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w7-a-001: Pump step B generates and stores a briefing | W | ADMINISTRATOR | 0 | ONCE | 0 | 0 | STATIC_SOURCE |
| w7-f-001: Open the stored briefing to read it | A | MANAGEMENT | 30 | QUARTER | 1 | 1 | STATIC_SOURCE |

**W7: complete, DEFAULT OFF.** The stored briefing is readable from the gadget (governance-views reachability slice). R76 final closure: the W7 anchor is now the briefing reader itself (`resolver:ft_getBriefing_v1`, it was the unrelated review report), the step requires the gadget to INVOKE `ft_getBriefing_v1` and the reachability check is no longer a word search for "briefing" in the UI text: it requires main.ts to mount the governance sections that invoke the resolver and render it with the briefing panel. Its end-to-end behaviour (view, verified download, licence lapse, non-administrator refusal) is proven in `tests/runtime/acceptance/32_governance_views_reach.test.ts` (harness only: the action count of w7-f-001 stays STATIC_SOURCE, it is not DOM-driven in the workload harness); pump step B (briefing generation) is PAID and `ft_setCollectionFlags_v1` is ADMIN_LICENSED, and the production manifest has no `licensing` block, so the workflow is off in production. SYNTHETIC_ONLY: no hosted or customer evidence.

### W8 Evidence-pack preparation

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P07, P04.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w8-m-001: Export user list and group memberships for the period | AUDITOR | 300 | QUARTER | 1 | EVIDENCE_ASSEMBLY |
| w8-m-002: Screenshot or copy each permission scheme | AUDITOR | 900 | QUARTER | 1 | EVIDENCE_ASSEMBLY |
| w8-m-003: Hash, organise and index the files | AUDITOR | 600 | QUARTER | 1 | EVIDENCE_ASSEMBLY |
| w8-m-004: Write the period summary document | AUDITOR | 600 | QUARTER | 1 | EVIDENCE_ASSEMBLY |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w8-f-001: Select Download pack for the snapshot of the period | A | ADMINISTRATOR | 5 | QUARTER | 1 | 1 | DOM_DRIVEN |
| w8-f-002: Run the offline verifier on the downloaded pack (outside Jira, ASSUMED to include locating the file) | A | AUDITOR | 60 | QUARTER | 1 | 1 | VERIFIER_DRIVEN |

### W9 Troubleshooting and recovery

Documented pain (qualitative, `COMPETITOR_COVERAGE_R76.md`): P03, P06.

Manual baseline (no FirstTry), all AUTHOR_ESTIMATE:

| Task | Role | Active s | Per | Occurrences | Class |
|---|---|---|---|---|---|
| w9-m-001: Per incident: diff the current configuration against the last known state by hand (2 per year, ASSUMED) | ADMINISTRATOR | 2400 | YEAR | 2 | TROUBLESHOOTING_RECOVERY |

FirstTry procedure:

| Step | A/W | Role | Active s | Per | Occurrences | Real user actions | Evidence of the action count |
|---|---|---|---|---|---|---|---|
| w9-f-001: Per incident: open the change-between-collections view (select view, show) (2 per year, ASSUMED) | A | ADMINISTRATOR | 30 | YEAR | 2 | 2 | STATIC_SOURCE |
| w9-f-002: Per incident: download support details when asking for help (1 per year, ASSUMED) | A | ADMINISTRATOR | 15 | YEAR | 1 | 1 | STATIC_SOURCE |
| w9-f-003: ADDED WORK: identity erasure when a person requests it (list, target, preview, type ERASE, confirm; 1 per year, ASSUMED) | A | ADMINISTRATOR | 90 | YEAR | 1 | 5 | DOM_PRESENT |

Note: FirstTry is read-only: it never restores Jira configuration, so the human restore step stays. Identity erasure is added administrator work that has no manual counterpart.

## 4. Reachability: workflows that cannot be completed through the shipped gadget
Derived by the test from the shipped source (a step needs a resolver key referenced by the gadget UI, a pump step plus the manifest trigger, a DOM control, or a read surface), at the commit above. Agent REACH adds entry points concurrently: the test re-derives this on every run and the document must be refreshed when the result changes.

The rule stays in force: a workflow with a step whose resolver key no gadget UI source references is reported as `not reachable: workflow incomplete`, has no FirstTry procedure and no ledger entry. No workflow is blocked by a missing gadget caller at this commit. W3-W6 were blocked by `ft_campCreateCampaign_v1` and `ft_recordDecision_v1` having no gadget caller; R76f added the callers (campaign, decision, approval, exception and verification views), so the test now derives them as reachable.

Complete but DEFAULT OFF in the production configuration: W1 (opt-in switch `ft_setCollectionFlags_v1`), W2 (same switch; paid steps), W3, W4, W5, W6 (every campaign, decision, remediation-discovery and verification key is `ADMIN_LICENSED`; W5 also pump step V), W7 (paid pump step B; same switch) because the production `manifest.yml` has no `licensing` block, so every `ADMIN_LICENSED` key and every PAID pump step is off. W2 and W5 additionally depend on the administrator opting in. W8 and W9 use free-floor / unlicensed keys.

## 5. The ledger gate, reported as it is
`workloadGateV2` over the REAL derived inventory (182 customer-facing features at this commit, as computed by tests/enterprise_acceptance/workload_measurement_r76.test.ts on the merged GOVA + GOVB + AUDITOR + IDENT tree; the governance administration, workflow, auditor and consent panels now invoke more resolver keys from the gadget) with the entries above: **pass = false**. 173 of 182 customer features have no entry (FEATURE_OMITTED); the 9 entered features (anchors of W1 to W9) are NOT_RELEASE_ELIGIBLE. `claimable` is empty. Nothing was weakened and no inventory item was reclassified.
Why each entered workflow fails:
- W1: STEADY_STATE_NET_NOT_POSITIVE (onboarding is a one-time task: year one only, so steady-state net is 0 by construction of the ledger) and CONTROL_COVERAGE_DEGRADED.
- W2, W8: CONTROL_COVERAGE_DEGRADED. The gate compares control SETS: the manual baseline covers `customer-account-affiliation` (and, for W2, `drift-against-baseline`), which the shipped evidence summary itself lists as not evaluated ("Customer accounts cannot be tied to an organisation from this data"; "Baseline and drift analysis are not part of this release"). FirstTry evaluates 5 of the 7 catalogue checks in the driven run (account types, administrator groups, public project access, permission schemes, group-to-project access). A manual reviewer can look at customer-account affiliation, so FirstTry does not preserve equivalent assurance for that check: the entry is rightly rejected, not adjusted. (The drift item conflicts with the continuous drift row XP03 in the traceability matrix; this document reports what the shipped summary says.)
- W7, W9: SYNTHETIC_ONLY. Evidence class is the only blocker (no hosted or customer evidence).
- Every entry: `NO_HOSTED_OR_CUSTOMER_EVIDENCE` is the permanent reason a SYNTHETIC entry cannot pass: the gate requires at least HOSTED_PROVEN for release and CUSTOMER evidence to claim.
- The control-set derivation: `before` = union of the controls the manual steps perform (per step, in the data file); `after` = the checks marked evaluated in the driven DOM (W1, W2, W8) or declared in the data (W9; UNVERIFIED, nothing but the declaration supports it). W2 assumes the scheduled collection evaluates the same checks as the on-demand one (the pump shares the collection code; UNVERIFIED end to end here).

## 6. First year versus steady state, and where FirstTry ADDS work
- First year includes ONCE tasks (W1 onboarding both sides; W3 campaign creation). Steady state excludes them. W1 is the only workflow whose benefit is entirely first-year; its steady-state net is 0.
- Added human work (not offset by any manual counterpart): W2 monthly check of the monitoring panel (30 s x 12 = 360 s per year; failures are shown only there, no notification channel exists); W9 identity-erasure administration (90 s per request, ASSUMED 1 per year; 5 actions: list, target, preview, type ERASE, confirm; the manual world stores no attribution so it has no such task); W1 opt-in switch (10 s once); W8 offline verification (60 s per period, a new step the manual process does not have, performed by the auditor role).
- W6 (decisions) would have been the clearest case where FirstTry adds work: a policy requires a human decision, and FirstTry records it in a second place (the Jira ticket workflow is not replaced). Its data models 200 s per decision (155 s to record plus 45 s to mention it in the ticket) against 240 s manual: a computed net of only 1920 s per year (about 17 percent of the manual baseline) on assumed figures, the weakest case in the set, and the only one where a small change to an estimate turns the net negative. It is reachable now.
- Negative or zero net must be reported as such. Today the only computed zero is W1 steady state (0). No negative net is computed, but only because the FirstTry-side estimates for W2/W8/W9 are small author estimates; they are not evidence that no workflow adds work.
- Not counted anywhere (UNKNOWN, never zero): time spent understanding results, handling findings, false positives, support contact, upgrades, and re-collection after a failure.

## 7. Claim rules (hard)
1. **No savings claim** may be made, internally or publicly, from any SYNTHETIC_ONLY entry, from this document, or from harness performance. The ledger enforces it: SYNTHETIC evidence cannot reach ELIGIBLE or HOSTED_PROVEN, so `claimable` is empty by construction.
2. Hosted evidence gives HOSTED_PROVEN (vendor-measured, release-eligible), not customer benefit. Only CUSTOMER evidence collected under the protocol below gives a claimable statement, and then only for the measured workflow, site profile and period.
3. The sentence permitted publicly today: **none**. If the owner approves a modelled-figure disclosure, the only wording this document supports is: "In a synthetic model with assumed manual timings, not measured at any customer, FirstTry's evidence-pack step required one click; no time saving is claimed." Needs exact owner approval before use; it carries no figure for seconds saved. No comparative statement against any competitor or any manual process is permitted (no COMPARATIVE evidence exists).
4. The 1-click first collection and 1-click pack download are facts about the shipped UI in a jsdom harness, not statements about customer effort.
5. Customers never maintain a ledger (kind CUSTOMER_MAINTAINED_LEDGER blocks). Ledger entries and artefacts are written by the vendor-side collector only.

## 8. What the harness proves and cannot prove
Proves (SYNTHETIC): the gadget's first collection needs exactly one click and the evidence-pack download one click (3 identical runs); the downloaded pack passes the shipped offline verifier; which resolver keys, pump steps and controls the gadget can reach; the ledger arithmetic and gate behave as documented on these entries; routine monitoring has no human action in the code path after opt-in: the pump entry is the scheduled trigger (`manifest.yml` `ft-collection-pump`, hourly) and the shipped-path tests `tests/runtime/acceptance/30_pump_shipped_path.test.ts` and `31_monitoring_switches.test.ts` call its real handler with no user context (human actions after opt-in = 0 in that path). Those two tests are cited, not re-driven here.
Cannot prove: any time a human really spends; that the monitoring panel switch works end to end in a DOM (in a probe with the doubled platform the enterprise panel's first-run guide, monitoring switch and corrective-task list did not render: `ft_getFirstRunGuide_v1` failed there, so the switch, the corrective-task list and the verification buttons are SOURCE-derived, not DOM-driven); behaviour on Forge (hosted), real Jira data volumes, real permission-scheme complexity, real licence state, or whether anyone reads the results; the correctness of any manual estimate; that the scheduled collection and the on-demand one cover identical checks on a real site.

## 9. Hosted and customer measurement protocol (to be run by the owner side; nothing here was run)
1. Authorisation first: written owner approval for the exact test, and for customer evidence an explicit, revocable, written consent from the customer organisation. No customer data is collected without it, none is collected covertly, and no unconsented telemetry is added to the product.
2. Method: time-and-motion on a screen-recorded or observer-timed session, active seconds measured as time the participant is acting on the task (not waiting for the system); baseline arm = the participant's own current procedure on a real site; FirstTry arm = the same participant, same site, same period, after onboarding; at least 3 repetitions per task (the ledger requires `runs >= 3`); both arms record the controls evaluated so the control-set gate is applied to real data.
3. Collect per task: task id from the data file, role, start/stop, interruptions excluded, human actions, outcome and defects found, site profile (projects, schemes, accounts), version and commit tested. Store only what the protocol needs: pseudonymous participant id, no Jira content, no account names.
4. Hosted (vendor-run) arm first on a vendor test site: gives HOSTED_PROVEN at best. Genuine customer arm second: gives ELIGIBLE only if the artefact is written by the trusted collector with class CUSTOMER and the commit matches.
5. First-year and steady-state figures are measured separately (onboarding on day 1; recurring tasks over at least one full period of each cadence). Recurring cadences (12 findings, 4 periods) must come from the customer's actual volume, not from this document's assumptions.
6. Ethics: participants may withdraw at any time; results are reported even if FirstTry adds work; unknown stays UNKNOWN; no selective solicitation or selective reporting of favourable sites.

## 10. Residual limitations
UNVERIFIED: every manual estimate; the seconds per action; platform steps; DOM behaviour of the enterprise panel; hosted behaviour. The reference site is an assumption. The workflow-to-feature mapping uses one anchor feature per workflow because the ledger is keyed by derived feature id; a workflow spans several features, so the 129 omitted features are a real gap in the ledger and not a bookkeeping artefact. W3 and W4 share one resolver family and must never be summed.
