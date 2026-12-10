# Financial and licence optimisation: licence and seat review (R77 FEAT-FIN, branch dev/r77-feat-finance)

Status vocabulary: IMPLEMENTED / BRANCH_PROVEN only. The tests named below run in a synthetic harness (virtual clock, fake Jira transport, in-memory storage). There is NO hosted proof, NO customer proof and NO production proof. No Atlassian Marketplace, billing or contract data was read. Nothing here was deployed, activated or merged.

## What it is
A read-only, administrator-only review of licence and seat data FirstTry has ALREADY stored, with an optional cost model that uses a price the administrator types in for that one request.
- `ft_getLicenceReview_v1` (ADMIN, VIEW_EVIDENCE, licence class EVIDENCE_ACCESS): account counts from the newest committed collection, seats by application role, group member counts, review candidates and, only when a price was entered, a range.
- `ft_exportLicenceReview_v1` (ADMIN, EXPORT_EVIDENCE, licence class FREE_FLOOR): the same view as a JSON document or CSV. Each successful export writes one audit event `LICENCE_REVIEW_EXPORTED` (subject = first 16 hex of the content hash). Refused, empty (`NOTHING_TO_EXPORT`) and non-administrator calls write none.
- Gadget panel `src/gadget-ui/src/licenceReview.ts`: renders the server-built display only (no figure is computed in the browser).

## Reuse audit (nothing new was built where something existed)
| Need | Reused | New |
| --- | --- | --- |
| Account counts, reconciliation | `utilisationReview`, `reconcile` (access intelligence) | none |
| Seats by application role, group member counts | stored `licence` and `groupMemberCounts` datasets of the existing flag-gated collection (`ENTERPRISE_EXTENDED_DATASETS`, default OFF) | none |
| Display vocabulary, text rendering | `ReviewDisplay`, `displayToText`, gadget `renderReview` | RowState widened with PARTIAL / NOT_PERMITTED (type only) |
| Coverage states | COMPLETE / PARTIAL / NOT_PERMITTED / UNKNOWN / DISABLED / NOT_COLLECTED (existing extended-dataset states) | none |
| Hashing, canonical JSON, audit emit | `canonicalJson`, `sha256Hex`, `[FT_ENTERPRISE_AUDIT]` marker (as `ft_exportAccessIntelligence`) | audit kind `LICENCE_REVIEW_EXPORTED` |
| Authorisation, lapse, audit-coverage registration | enterprise registry, `licenceLapsePolicy`, `auditCoveragePolicy`, `auditedKeys` | two keys registered |
| Pure model, strict price parse, range, CSV | none existed | `domain/enterprise/finance/licenceReview.ts` |
Not added: no Forge scope, no manifest change, no storage key, no new collection, no Jira call, no write to Jira. Resolver pins 135 to 137 (`resolverEnumeration`, `shippedBundleUnchanged`).

## Three data classes (kept apart in the panel, the JSON and the CSV)
- OWNER_ENTERED: price per seat, currency, period and the held-seat assumption, typed by the administrator for the request. Panel section "Your input [OWNER_ENTERED]"; CSV rows `REQUEST` (class column OWNER_ENTERED); JSON `request` and `result.ownerEntered`.
- OBSERVED: counts read from Jira in a stored collection (accounts, seats per application role, group member counts, candidate counts). Panel sections marked `[OBSERVED]`; CSV classes OBSERVED. They never contain a price or a saving.
- POTENTIAL_UNVERIFIED: the range and its assumptions, arithmetic on the two classes above. Panel section "Cost model [POTENTIAL_UNVERIFIED]"; CSV `COST_MODEL` and `ASSUMPTION` rows. The CSV has a trailing `data_class` column; definitions are in `result.dataClasses`.
No price and no saving exists without OWNER_ENTERED input; with none, no REQUEST or COST_MODEL row is written.

## Behaviour
- Price: decimal STRING `{amount, currency, period}`; 1 to 7 integer digits, at most 2 decimals, greater than 0 and at most 1,000,000.00 per seat per period; currency three capitals; period MONTH or YEAR. Floats, signs, exponents, spaces, separators, non-ASCII digits and unknown fields are refused with a named reason. The price is never built in, never stored and never logged; it appears only in the response and in an export the administrator requested.
- Range: lower figure is always `0.00` (nothing is verified); upper figure is price x included candidates, and only when every contributing source is COMPLETE and EXACT. Otherwise the upper figure is UNKNOWN with the reason. Label on every figure: `POTENTIAL, UNVERIFIED`. Arithmetic is exact (BigInt product; any stored count above 10,000,000 is treated as UNKNOWN, never summed).
- Candidates: unassigned seats (seats minus users counted per role; an unlimited role contributes none; an over-assigned role contributes 0) and inactive-state Atlassian accounts, included in the range only when the administrator states the assumption that such accounts hold seats. Counts that do not reconcile, or that would be negative, are UNKNOWN.
- Always listed as not read: last-active/login, group membership of any single account, whether a deactivated account is billed, plan tier, discounts and contract terms.
- Export: UNSIGNED. The SHA-256 is computed over the document body by the app, is not anchored and checks internal consistency only; the document and CSV say it is not tamper-evident. CSV is RFC 4180; cells starting with `= + - @ TAB CR`, and lines starting that way inside a quoted cell, are prefixed with `'`.

## Acceptance criteria and evidence (all BRANCH_PROVEN, synthetic harness)
| Criterion | Test |
| --- | --- |
| Without a price there is no figure and no currency | `tests/domain/enterprise/finance/licenceReview.test.ts` (model), `tests/runtime/acceptance/43_licence_review_r77.test.ts` (tests 1, 2) |
| Range uses only the entered price; labelled POTENTIAL, UNVERIFIED; assumptions listed; nothing stored | 43 (test 3), unit "COMPLETE" |
| PARTIAL / UNKNOWN / NOT_PERMITTED / DISABLED / NOT_COLLECTED never give an upper figure | unit `it.each`, 43 (tests 4, 9) |
| Strict price parsing: overflow, negative, exponent, locale, whitespace, NUL, full-width and Arabic digits, extras | unit "request parsing" and "hostile review", 43 (test 6) |
| Huge counts do not overflow; hostile stored counts (negative, fractional, string, infinity) are UNKNOWN | unit "hostile review", 43 (test 9) |
| Non-reconciling accounts give no negative or invented figure | unit "hostile review" |
| Administrator only, both keys; no installation refused; installation isolation (other installation sees nothing) | 43 (test 8) |
| Every licence state answers (stored-evidence read) | 43 (test 8) |
| Export: hash verifies, audited once per export, none on refusal, honest unsigned wording, no prohibited claim | 43 (tests 7, 9) |
| CSV formula injection (leading characters, control characters, embedded lines, numeric column) | unit "CSV" and "hostile review", 43 (test 7) |
| Gadget panel: labelled, validates before calling, sends only what was typed, renders PARTIAL / NOT_PERMITTED and every error state, unsigned wording on download | `tests/domain/enterprise/finance/licenceReviewPanel.dom.test.ts` |
| Three data classes separate in display, CSV and JSON | unit "three data classes" |
| Output bounded (50 roles, cut disclosed) | 43 (test 5) |
| No account identifier or group name returned | unit test on returned identifiers (`licenceReview.test.ts`), 43 (test 2) |

## Matrix mapping (from `TRACEABILITY_MATRIX_R76.md` and `REQUIREMENTS_EXTENSION_X01_X23.md`; no ID invented)
- XP08 User + licence optimisation: advanced within PARTIAL (seat counts per application role and inactive-state candidates, owner-priced, when the flag-gated datasets exist). Last activity and product access stay UNKNOWN.
- XP09 Financial value / realised savings measurement: PARTIAL. FEAT-FIN gave a potential-cost model from an owner-entered price; R77 WS4 adds the observed before/after change of two committed collections (see the XP09 section below). A VERIFIED or billed saving is still NOT implemented and NOT claimed.
- Pain/competitor row P09 (licence cost from inactive users): addressed as a candidate list with stated limits. No competitor comparison is made.
- Related read-only prerequisites already in the matrix: F04, G18 (counts). The generated traceability matrix status text was NOT edited by this change; the owner decides when XP08/XP09 status text changes.

## Limitations (stated, not hidden)
- Prices are owner-entered. FirstTry has no price list, no billing read and no way to check the number typed.
- The range is POTENTIAL and UNVERIFIED: tier steps, minimum purchases, discounts, bundles and whether a seat can be released are unknown and ignored; candidate classes are assumed not to overlap.
- Seat counts need the default-OFF `ENTERPRISE_EXTENDED_DATASETS` collection and a Jira permission the app does not hold today (the licence dataset is otherwise DISABLED, NOT_COLLECTED or NOT_PERMITTED). Nothing was activated or deployed by this slice.
- Licence data can be older than the account counts; the collection time is shown.
- "Inactive" is the state Jira reports, not non-use. No claim of realised or verified saving is made anywhere.
- No hosted, customer or production evidence exists. Hosted proof would be needed for real Jira application-role responses and real permission behaviour.

## XP09 realised change between two committed collections (R77 WS4, additive)
Status: IMPLEMENTED / BRANCH_PROVEN in the same synthetic harness. No hosted, customer or production proof. No new resolver key, scope, storage key or manifest change: it is an optional `compare` argument of `ft_getLicenceReview_v1` and `ft_exportLicenceReview_v1`.
- Request: `compare: {beforeRunId, afterRunId}` (two different run ids from the `collections` list the review already returns: the newest committed, readable collections, at most 12) and, for a figure, `price` plus `assumeActiveHoldSeats: true`. Nothing is stored.
- Measure: the change in ACTIVE Atlassian-type accounts as Jira reports them, `after - before`, from the stored account counts of the two runs (class OBSERVED_DELTA). It is not a count of billed seats; last activity is not read, so "inactive" is never "unused".
- UNKNOWN (no delta, no figure, reasons named) when either end is not among the committed window, is not COMPLETE, does not reconcile, has a count outside the safe range, or when the second collection is not strictly later. Two unchanged collections are a measured 0, not UNKNOWN.
- Figure: only with an owner-typed price AND the owner-stated assumption that each such account holds one billed seat; exact BigInt `reduction x price`, labelled `OBSERVED CHANGE, OWNER-PRICED, UNVERIFIED` (class OWNER_PRICED_DELTA_UNVERIFIED). An increase in accounts gives `0.00` and says so; a negative figure never exists. No price is built in.
- Not claimed: attribution to any action, a verified or billed saving, offsetting joiners (only the net change is visible), cumulative savings over time, comparison with Atlassian billing.
- Evidence: `tests/domain/enterprise/finance/realisedSavings.test.ts` (model, parsing, hostile counts, CSV), `tests/domain/enterprise/finance/licenceReviewCompare.dom.test.ts` (panel), `tests/runtime/acceptance/44_realised_savings_ws4.test.ts` (two real collections through the registry, accounts deactivated in the fake Jira between them, export hash and audit), `tests/ci/customer_visible_claims.test.ts` (financial wording).
