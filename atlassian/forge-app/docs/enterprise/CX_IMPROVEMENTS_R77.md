# CX improvements R77 (lane D: D4, D5, state quality) - branch dev/r77-cx

Scope: customer-experience items that need no new permission, no hosted dependency, no new storage key and no manifest change. Nothing here is published; copy edits are repo drafts.

## Reuse audit
| Need | Existing component reused | Change |
|---|---|---|
| State words in review panels | `ReviewPanel.ts` (render-only, 4 states) | State table moved to `components/stateExplain.ts`; adds PARTIAL and NOT_PERMITTED; unknown state still rejected |
| First-run preflight, D1 | `CollectionPreflightPanel`, `FirstRunPanel`, dev/r77-onboarding | Not touched (not duplicated, not merged) |
| Time to value, flags | dev/r77-ttv | Not touched |
| In-app support details | `ft_getSupportDetails_v1` (XP19), toolbar `onSupport` | Not touched; D5 adds scripts only |
| Silent empty review area | `main.ts` `_showKeys` | Now shows `renderUnavailable` (UNKNOWN or NOT_PERMITTED, reason, next step, focus) |

## Acceptance criteria and evidence (tests/runtime/acceptance/42_cx_states_r77.test.ts)
1. Every state has a text label, a distinct symbol and a one-sentence meaning that states a limit; an unrecognised, empty or prototype-key state shows as UNKNOWN. 
2. Review rows lead with symbol + word; a legend lists exactly the states present (native details/summary, keyboard operable); each list is named by its heading; the region is labelled and focusable (`tabindex=-1`) so focus can move to a new result.
3. Empty section text does not say "none exist". Server text is set as text.
4. A review that cannot be shown is an explicit UNKNOWN or NOT_PERMITTED panel (polite status, next step, focus), not an empty area. NOT_PERMITTED only for `NOT_ADMINISTRATOR`; every other refusal is UNKNOWN.
5. No overclaim: `integrityMeaning(false)` says "not tamper-evident" for an app-computed, unanchored digest; `DELETION_LIMIT` names what deletion does not cover; no sentence says complete deletion, compliant, certified or guaranteed.
6. D4 parity: manifest declares exactly `ft-collection-pump:hour`; LIMITATIONS, README and SECURITY no longer describe a daily drift function (`FT_DRIFT_COLLECTION_NOT_IMPLEMENTED`) or two declared triggers.

## D4 truthfulness edits made (repo docs)
- `docs/LIMITATIONS.md`, `README.md`, `SECURITY.md`: scheduled-function statements now match `manifest.yml` (one hourly pump trigger, no-op unless an administrator enabled scheduled collection and the install is licensed). "No drift detection" became "No continuous drift alerting" (before/after of two stored inventory snapshots exists).
- NOT changed, needs owner decision (published or generated text): `site/raw/procurement/ENTERPRISE_SECURITY_PACK_INDEX.md` line "does not detect configuration drift" and `site/raw/trust/CUSTOMER_RESPONSIBILITIES.md` ("does not detect configuration drift"). Site HTML is generated (Pages drift gate); edit source and regenerate only with publication approval. `docs/SECURITY_AND_PRIVACY.md`, `docs/ops/10_known_limits.md`, `docs/EXTERNAL_APIS.md` already carry a not-reconciled banner.
- README still describes the older single-scan product in other bullets (not reconciled here: out of this slice).

## D5 support test scripts T1-T6 (drafts; no SLA is published or implied)
Source: `firsttry-private/r77/proc2_support_coverage_plan.md`, `proc2_ir_exercise_kit.md`. All need the owner's authorised mailbox and DNS; none can be run from this repository. Record timestamps in UTC; a script passes only with the evidence named.
| ID | Procedure | Evidence required |
|---|---|---|
| T1 | From an external mailbox send a message to the published support address | Receipt time, time a human first looked (target stated by owner), mailbox headers |
| T2 | Not defined in the source documents; proposed: repeat T1 from a second provider outside business hours | Same as T1; owner to confirm or replace this definition |
| T3 | Reply from the support address to the T1 sender | SPF, DKIM and DMARC all pass in received headers; DNS records captured |
| T4 | Disable one cycle of the daily heartbeat | The independent checker alerts within its window; alert timestamp |
| T5 | Acknowledge a push notification in hours and out of hours | Delivery and acknowledgement timestamps |
| T6 | Run IR exercise Scenario 1 in real time with a real mailbox ping at T0 | First-look time against the owner's stated target; scenario scored |
The in-app path for customers is the toolbar "support details" download (no Jira content or personal data); a customer-facing hours or response-time promise stays unpublished until T1-T6 pass and the owner approves.

## Residual limitations
No hosted run; usability measured only as DOM state/attribute assertions (no screen-reader or contrast measurement). `renderUnavailable` is wired in the review area only; the preflight and first-run guide still render nothing on a failed call (next candidate). `integrityMeaning` and `DELETION_LIMIT` are vocabulary with tests, not yet shown in a panel (needs the server to expose whether a digest is anchored). D2/D3 (workload, coverage degradation) not started: they touch domain/workload gates. D7 needs the A-lane panels.
