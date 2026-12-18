# Access intelligence workflows (R77, branch dev/r77-access)

Status vocabulary: IMPLEMENTED / LOCALLY_REACHABLE only until CI and hosted proof exist. Nothing here is HOSTED, PRODUCTION or CUSTOMER evidence.
Demand statement: JRACLOUD-71967 (effective access) and JRACLOUD-68267 (past access state) document PAIN. They do not show that anyone will pay for FirstTry; no demand is claimed.
Rules kept: scopes stay `read:jira-user`, `read:jira-work`, `storage:app`; no write to Jira; no new collection (every capability reads ALREADY STORED, verified committed evidence); no account identifier is stored or returned.
All five capabilities reuse: committed sharded runs (`materializeShardedSnapshot`, `newestCommittedRuns`), the pure grant builders (`grantAnalysis.ts`), the drift engine (`computeDrift` over `deepDescriptor`), the hygiene/account section, and the generic server-built `ReviewDisplay` the gadget already renders (`renderReview`).

## What the stored evidence can and cannot establish (applies to every capability)
| Layer | Stored? | Consequence |
| --- | --- | --- |
| Permission schemes (BROWSE_PROJECTS, ADMINISTER_PROJECTS holders) | yes (deep run) | grant path "scheme grant" |
| Project to scheme mapping | yes | which scheme applies |
| Project roles: role name, group actors, USER ACTOR COUNT | yes (counts only) | path "role actor: group G in role R"; individual users in a role are a COUNT, never names |
| Group MEMBERSHIP (who is in group G) | NO | per-user effective access is NOT KNOWABLE; the by-user lens answers only for groups the administrator names |
| Nested groups | NO | UNKNOWN |
| Issue-level security, app-based permissions, Marketplace-app granted access, dynamic holders resolution | NO | listed as NOT EVALUATED on every view |
| Projects the collecting administrator cannot see | counted as not evaluated | disclosed, never silently omitted |
| Account identity, last-active/login | NO (account type + active flag only, counts) | by-user and per-account inactivity are UNKNOWN |
| Licence seats / product access / price | NO | needs scopes (PERMS agent); no savings figure anywhere |
| WHO changed configuration | NO (needs audit-log API, `read:audit-log:jira`, PERMS agent) | attribution slot = `UNKNOWN_NO_AUDIT_SOURCE` |

## AI-1 Effective access by project, group and principal set
- Resolver key: `ft_getEffectiveAccess_v1` (ADMIN, VIEW_EVIDENCE, EVIDENCE_ACCESS).
- Persona: Jira security lead / compliance admin ("who has access to our critical projects, and why").
- Entry point: gadget, Administrator reviews, "Access intelligence" panel: lens selector (Project / Group / Groups I name), name field, Show.
- Steps: (1) choose lens and enter project key, group name, or up to 20 group names; (2) server reads the newest committed deep run; (3) panel shows rows, each with permission, holder kind, and path (`scheme "X" grants BROWSE to group G`, `role R (project) holds group G`, `anyone`, `any logged-in user`), a "Not evaluated" section and a coverage section; (4) page through (cursor) and download the text/JSON export.
- Outputs: bounded, deterministically ordered rows (project key, permission, holder, path); coverage (projects evaluated / not evaluated by reason, run id, collected time, content hash); fixed NOT_EVALUATED list; export document with content hash.
- Pack v6: the export document is hash-bound and verifiable stand-alone; inclusion as a section of evidence pack v6 needs a pack-format change (owner decision); today the stored run it derives from is already in pack v5 (`runContentHash` is quoted).
- Entitlement: free-floor reads of stored evidence (EVIDENCE_ACCESS: available in every licence state). Paid/free split of deep history is an OWNER packaging decision (CR-03); not gated here.
- Acceptance (testable): seeded direct grant, role actor, group-in-role, anyone, any-logged-in, user grant count, dynamic holder each appear with the correct path; unevaluated project is counted and listed, never absent; empty result never reads as "no access" (carries coverage and NOT_AVAILABLE when no deep run); by-user lens states group membership is not stored and answers only for supplied groups; no account identifier in any response; second page continues exactly where the first ended and the full set equals an unpaged run; identical input gives byte-identical output; unknown fields, oversized lists and non-admins are refused; one installation never sees another's data.
- Benefit (LOCAL_HARNESS, labelled): percent of seeded grants resolved with a correct path (target 100%); calls per review. ASSUMPTION: admin time saved vs a manual script (not measurable here).
- Matrix mapping: F03, F04 (counts), G17 (partial: nested groups, issue security and per-user stay UNKNOWN), XP07, C01-C03 (never-all-clear), A14 (hidden-project disclosure), B7; CR-03; pain PP-B.
- Data/scope: current scopes. Group member expansion needs a new read scope (owner decision).

## AI-2 Point-in-time access ("who had access to project X on date D")
- Resolver key: `ft_getAccessAsOf_v1` (ADMIN, VIEW_EVIDENCE, EVIDENCE_ACCESS).
- Persona: compliance admin answering an auditor.
- Entry: same panel, "Access on a date" (project key + date).
- Steps: server lists retained committed deep runs, finds the nearest run at or before D and the nearest after D, reads the project's access from each, and states one of: `OBSERVED_ON_DATE` (a run was collected that day), `BRACKETED_UNCHANGED` (runs before and after D hold identical access facts for the project: no change was OBSERVED between them; a change that was made and reverted between runs is not detectable), `BRACKETED_CHANGED` (facts differ: the state on D is UNKNOWN between the two collection times), `LAST_OBSERVED_BEFORE` (no later run: state after that run is unknown), `FIRST_OBSERVED_AFTER` (no earlier run: nothing proves D), `NO_SNAPSHOT_IN_RETENTION`.
- Outputs: both snapshots' times, the gap in days before/after D, the verdict above in plain words, the access rows of each side, retention disclosure (default 90 days, so a date older than the oldest retained run cannot be answered), and a truncation disclosure when older runs could not be read.
- Never claims certainty: the answer is always "as last observed at T1" or "bracketed by T1 and T2", never "had access on D" without an observation on D.
- Entitlement: EVIDENCE_ACCESS (reads stored runs only). Longer retention is the owner decision A6/CR-02.
- Acceptance: seeded runs at day 1/10/20: D=day 10 observed; D=day 5 bracketed (unchanged when equal, changed when not); D before first run FIRST_OBSERVED_AFTER; D after last run LAST_OBSERVED_BEFORE; no runs NO_SNAPSHOT; expired/unreadable older run is disclosed, never skipped silently; future D refused; malformed date refused; unevaluated project in a run is reported NOT_EVALUATED for that side, not "no access"; result does not depend on clock reads other than the supplied date.
- Benefit (harness): one call and a stated gap replaces a per-project script run; measured as call count. ASSUMPTION for manual baseline.
- Matrix mapping: XP02, XP15 (read side), D09, B2; CR-01; pain PP-A (JRACLOUD-68267).

## AI-3 Access configuration before/after
- Resolver key: `ft_compareAccessConfig_v1` (ADMIN, VIEW_EVIDENCE, EVIDENCE_ACCESS). `{}` lists retained deep runs (bounded, newest first) and compares the two newest of one context; `{fromRunId,toRunId}` compares a chosen pair; `{cursor}` pages the changes.
- Persona: admin after an incident ("what changed between these two collections").
- Steps: pick two runs (list in the panel) and Compare; rows show change (ADDED/REMOVED/CHANGED), entity (grant, scheme assignment, role, project), direction (WIDENED/NARROWED/NEUTRAL/UNDETERMINED) from the existing drift engine, both collection times (so the window is explicit), and the attribution slot.
- Outputs: summary counts, deterministically ordered items, pages of 50, NOT_COMPARABLE with reason when the pair differs in context or either side is incomplete (never a partial diff presented as complete).
- Reuse: `computeDrift` over `deepDescriptor`; no second diff engine.
- Entitlement: EVIDENCE_ACCESS.
- Acceptance: widened grant shows WIDENED, removal NARROWED; identical runs give zero items and an unchanged hash; same-pair repeat is byte-identical; page boundaries lose and duplicate nothing; unknown run id, from newer than to, equal ids, or a run that fails verification give a named refusal; hostile cursor refused.
- Matrix mapping: D09, XP02, XP03, A3; CR-06(a); pain PP-C.

## AI-4 Change attribution slot (honest unknown)
- No new resolver: every change item of AI-3 and every BRACKETED_CHANGED of AI-2 carries `attribution: { status, source, actor, note }`.
- `UNKNOWN_NO_AUDIT_SOURCE` (the only value producible today): `actor` null, note "FirstTry cannot say who made this change: the Jira audit log is not read (needs read:audit-log:jira, not granted). The change was observed between the two collection times only."
- `ATTRIBUTED_BY_AUDIT_RECORD` is part of the DTO model and its validator but is producible ONLY from an evidence reference (audit record id + hash + observed-at) that the future isolated audit-log integration supplies; a pure builder REFUSES this status without that reference and refuses a time outside the comparison window. No UI text claims attribution unless that status is present.
- Acceptance: all current items are UNKNOWN_NO_AUDIT_SOURCE; the builder rejects ATTRIBUTED without reference, with reference outside window, or with an actor not shaped as a pseudonymous account reference; UI shows the "who is unknown" sentence on every change.
- Matrix mapping: D10/A15 (PLANNED, owner scope decision), CR-06(b).

## AI-5 Inactive-account and licence-utilisation analysis
- Resolver key: `ft_getUtilisationReview_v1` (ADMIN, VIEW_EVIDENCE, EVIDENCE_ACCESS).
- Persona: admin preparing a licence review or SOC 2 dormant-account review.
- Steps: open "Accounts and licence utilisation": latest breakdown by account type x active/inactive, a series over retained runs (bounded to 12) showing totals and inactive counts, and a data-availability table.
- Outputs: counts only; "inactive" defined as the account state reported by Jira; explicit UNKNOWN for last-active/login, product access, seat count, price; no savings figure and no currency anywhere; reconciliation line (total = active + inactive = sum of types).
- Entitlement: EVIDENCE_ACCESS. Licence cost and last-active need scopes or the Admin API (PERMS agent / owner decision); not simulated.
- Acceptance: counts equal the seeded accounts; reconciliation holds; series is ordered oldest first and bounded; an account section that is not COMPLETE is labelled PARTIAL and never presented as exact; response contains no savings/price/currency token and no account identifier (test scans the serialised response).
- Matrix mapping: F04, G18, XP08 (partial), B8; CR-05; pain PP-E.

## Cross-cutting
- Registry/classification: each key is registered in `inventoryModule`, classified EVIDENCE_ACCESS in `licenceLapsePolicy`, listed read-only in `auditCoveragePolicy` (routine read, not audited as a mutation), called by the gadget panel (UI_CALLED), inside the single existing Forge function (no manifest change).
- Lapse matrix: all five answer in active, expired, inactive, stale and unknown licence states because they read stored evidence only and start no collection.
- Security: administrator-only server-side, installation-scoped KV (no cross-installation read path), strict payload validation, bounded response sizes.
- Open owner decisions: paid/free split of deep history; retention beyond 90 days; group-member expansion scope; audit-log scope (PERMS agent); pack v6 section.
