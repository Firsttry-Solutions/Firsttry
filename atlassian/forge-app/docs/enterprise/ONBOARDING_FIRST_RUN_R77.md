# First-run onboarding and preflight (R77 D1, XP18 / P01)

Status: implemented on branch `dev/r77-onboarding`; harness-proven only (jsdom plus the real registry). Not hosted, not a real Jira iframe, not measured with real customers. No manifest, scope or guard change.

## What a new administrator now sees (before the first click)
On the new-installation screen (no evidence yet), above the "Refresh now" button, the server-built preflight shows:
1. Checks computed on the server from facts it already has (administrator verified by the central guard, collection switch, licence class, running jobs, rate-limit wait, prior evidence). No Jira call.
2. "What FirstTry reads, saves and never does": scopes `read:jira-user`, `read:jira-work`, `storage:app`; evidence is saved in the app's own storage; no Jira write permission is requested; the only thing it writes is its own saved evidence and settings. Source of truth: `src/domain/enterprise/collection/firstRunDisclosure.ts`; a test compares the named scopes with `manifest.yml`.
3. "What the last collection could read, by kind of data" for the five kinds a collection reads (accounts, projects, which permission scheme each project uses, project roles, permission schemes): Could be read / Partly read / Could not be read / Not known. Before any collection every kind is **Not known**. It is never inferred from the viewer's permissions, and never shown as readable without a collection that read it.
4. Limits: "It does not verify that every project on a site was read" and that Jira shows the app only what Jira allows.

Explicit states: loading (polite status), unauthorised (non-administrator; no checks, no licence detail), unavailable or malformed answer (assertive alert, "Nothing was assumed", keyboard "Try again"), stale or carried-over result (warning in the row), partial.

## Defects fixed on the way
- A lapsed or absent licence was shown as ACTION_REQUIRED and blocked the first-run collect step, although `ft_startCollectionJob_v1` is FREE_FLOOR and the server accepts the start. Now READY with the real consequence stated (paid work refused, collection and saved evidence still work). Test: `39_first_run_preflight_r77`.
- The status view reads only the scheduled-run ledger, so after a manual collection the kinds still looked "not collected". The preflight now reads the newest committed run of any context from storage (no Jira call).

## Measured (MEASURED_LOCAL, harness; test `tests/enterprise_acceptance/r77_first_run_preflight.dom.test.ts`)
| Measure | Value | Class |
|---|---|---|
| Clicks from opening the new-installation screen to starting the first evidence collection | 1 ("Refresh now"); the preflight and disclosure need 0 clicks to read | MEASURED_LOCAL |
| Jira calls made by the preflight | 0 (world meter before/after, also after a full collection) | MEASURED_LOCAL |
| Resolver calls, install to first reviewed result (existing test `13_first_run`) | <= 12, bounded in the test | MEASURED_LOCAL |
| Time to first evidence on a real site | UNKNOWN | ASSUMPTION / not measured |
| Customer comprehension or fewer support questions | UNKNOWN | ASSUMPTION |

The click count does not include reading the page, the collection's own duration (pauses while it continues by itself) or the reload after it completes. After the collection completes, the dashboard reloads and the guide offers "Show administrator reviews" (one more click to open the first review; counted in `13_first_run`, not in the DOM test above).

## Limits (stated, not hidden)
- Readability is the result of the LAST collection (as the administrator, or the app for scheduled runs). It is not a live permission test, does not use `/mypermissions` and does not cover the ten broader read-only datasets of backlog B1 (workflows, screens, notification schemes and others); those need scopes the app does not request. Hosted check C11 is still open.
- The new-installation screen starts the legacy access review ("Refresh now"); the full collection job is started from the guide on the evidence screen. The checks shown are the full-collection checks.
- "Never writes" would be untrue (the app writes its own evidence to `storage:app`), so the wording is "does not create, change or delete anything in Jira".

## Tests
`tests/domain/enterprise/collection/{preflight,firstRunDisclosure,plainLanguage}.test.ts`, `tests/runtime/acceptance/39_first_run_preflight_r77.test.ts`, `tests/enterprise_acceptance/r77_first_run_preflight.dom.test.ts` (real `main.ts`, real `safeInvoke`, real registry; non-administrator, licence lapse, loading, unavailable, malformed, hostile text).

## Phase 2: first value and failure recovery (R77 owner directive; `tests/runtime/acceptance/40_first_value_recovery_r77.test.ts`)
All numbers are harness results. Time is VIRTUAL (simulated clock, no real waiting); it is not a hosted stopwatch. Real-site time is UNKNOWN.

| Site (synthetic) | User presses | Resolver calls | Virtual time | Notes |
|---|---|---|---|---|
| small: 40 users, 6 projects, 3 schemes | 2 (Start full collection; Show administrator reviews) | 5 | 12 s | no rate-limit pause |
| medium: 400 users, 60 projects, 12 schemes | 3 (start, one more press after the rate-limit pause, open reviews) | 9 | about 4,484 s (about 75 min), one rate-limit pause | MODEL of the point budget; real Jira limits UNKNOWN |

The pause on the medium site is a finding, not a fix: the collection waits for Jira rate-limit capacity and the guide says so with a next step; the wait is not removed because that would mean exceeding the point budget.

First screen after collection answers: who can reach what and with what coverage (pain point PP-B effective access, r77/pain_points_validated_r77.md) and what needs attention first (health queue; PP-H hygiene candidates). It does not answer who changed what (PP-C WHO) or inactive-user cost (PP-E): not built or UNKNOWN.

Failure recovery (each state returns a different, specific next action; test asserts all five are distinct and non-empty):
| State | What the user sees | Next action |
|---|---|---|
| Not a Jira administrator | refusal, no data | ask a Jira administrator |
| Permission check unavailable (Jira 429/transient) | retryable refusal | try again shortly |
| Collection switched off | guide step Blocked, later steps Later | turn collection on in settings |
| Collection running / rate-limit pause | guide step In progress; pause guidance | check status, do not start another; press again after the pause |
| Licence lapsed | collection and saved evidence still work; paid change refused (LICENSE_REQUIRED) | check licence in Manage apps |
Partial coverage is labelled per kind (Partly read) and never shown as complete. Security and consent controls are unchanged.
