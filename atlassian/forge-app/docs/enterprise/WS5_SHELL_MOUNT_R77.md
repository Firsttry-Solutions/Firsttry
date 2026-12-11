# WS5 shell mount: review attestation ledger (R77)

Scope: make an already-built, already-registered capability reachable from the shipped gadget shell. No resolver, storage family, scope, manifest entry, flag or licence rule was added or changed.

## What is mounted

`src/gadget-ui/src/governance/attestationPanel.ts`, mounted by `src/gadget-ui/src/governance/index.ts` in its own host (`ft-attestation-mount`, after the configuration comparison panel). It calls four existing keys of `src/resolvers/enterprise/modules/attestation.ts`:

| Key | Use in the panel | Server gate (unchanged) |
|---|---|---|
| `ft_getAttestationLedger_v1` | show the ledger and its seals | administrator, VIEW_EVIDENCE |
| `ft_exportAttestationLedger_v1` | download the companion document | administrator, EXPORT_EVIDENCE, free floor in every licence state |
| `ft_sealReview_v1` | seal a stored run (explicit confirmation) | administrator, REVIEW, active subscription, identity persistence approved |
| `ft_attestSeal_v1` | attest or reject an open seal (explicit confirmation) | administrator, APPROVE, active subscription, identity persistence approved, a different person than the sealer |

## Default state

There is no feature flag for these keys, so the panel is present in every build for administrators. Reading and downloading are the free floor. Writing is refused by the server while identity persistence is not approved (the default) or the subscription is not active; the panel shows the server's refusal and states that nothing was written. Nothing is requested until the administrator presses a button.

## Copy and accessibility

The panel states that the ledger is not a certification, not an audit opinion and not signed, that nothing is read from or changed in Jira, and that an empty ledger says nothing about whether a review took place. Every state is a word (IDLE, LOADING, READY, EMPTY, LEDGER_INVALID, LICENCE, UNAUTHORISED, ERROR; writes: WORKING, APPLIED, REPLAY, LICENCE, IDENTITY, STALE, REFUSED, ERROR), never colour alone. Landmarks: a section labelled by its heading, labelled inputs with described help, live status regions, per-seal button labels, confirmation dialogs that move focus to Cancel. Tests: `tests/domain/enterprise/attestation/attestationPanel.dom.test.ts` and, for the install-to-first-result path through the real registry, `tests/runtime/acceptance/ws5_shell_attestation_path.test.ts`.

## Campaign detail panel (R77 WS5, G08)

Scope: make the already-built campaign reads and the two campaign writes that had no gadget caller reachable. No resolver, storage family, scope, manifest entry, flag or licence rule was added or changed. Creating a campaign, changing its state, listing and assigning items stay in the existing campaigns section (`campaignsView.ts`), which is not duplicated.

`src/gadget-ui/src/governance/campaignDetailPanel.ts`, mounted by `src/gadget-ui/src/governance/index.ts` in its own host (`ft-campaign-detail-mount`). It calls six existing keys of `src/resolvers/enterprise/modules/campaigns.ts`:

| Key | Use in the panel | Reach | Server gate (unchanged) |
|---|---|---|---|
| `ft_campList_v1` | choose a campaign (paged, 25 at a time) | read, default for administrators | administrator, VIEW_EVIDENCE, free floor after lapse |
| `ft_campGet_v1` | summary: state, template, period, items, evidence, series | read, default for administrators | administrator, VIEW_EVIDENCE, free floor after lapse |
| `ft_campProgress_v1` | items by state, overdue, per-assignee table (administrators and approvers) | read, default for administrators | administrator, VIEW_EVIDENCE, free floor after lapse |
| `ft_campCompletion_v1` | whether the template's completion criteria are met, and what is not | read, default for administrators | administrator, VIEW_EVIDENCE, free floor after lapse |
| `ft_campVerifyIntegrity_v1` | re-check that the stored versions and items agree (optional expected evidence hash); runs only on a button press | read, default for administrators | administrator, VIEW_EVIDENCE |
| `ft_campRevise_v1` | create revision n+1 on the latest stored evidence and cancel revision n (confirmation first) | conditional write | administrator, MANAGE_CAMPAIGNS, active subscription; people named in the campaign need identity persistence approved |
| `ft_campAdvanceRecurrence_v1` | prepare the next draft instance of a recurring series (confirmation first) | conditional write | administrator, MANAGE_CAMPAIGNS, active subscription |

There is no campaign export key, so the panel offers no download. A campaign is not exported by this panel.

### Default state

No feature flag exists for these keys, so the panel is present in every build for administrators. Reading is the free floor. Both writes are refused by the server without an active subscription; the panel shows the server's sentence and states that nothing was recorded. Nothing is requested until the administrator presses a button.

### Copy and accessibility

The panel states that the reads are not a certification, an audit opinion or a signature, that a met completion criterion does not complete the campaign, and that the record check compares stored links and hashes and cannot show who changed storage. Every state is a word: list IDLE, LOADING, READY, EMPTY, PARTIAL, LICENCE, UNAUTHORISED, ERROR; detail parts LOADING, READY, NOT_FOUND, LICENCE, UNAUTHORISED, ERROR; record check IDLE, WORKING, CONSISTENT, PROBLEMS, LICENCE, UNAUTHORISED, NOT_FOUND, ERROR; writes IDLE, WORKING, APPLIED, REPLAY, NO_CHANGE, LICENCE, IDENTITY, STALE, REFUSED, ERROR. Landmarks: a section labelled by its heading, a focusable labelled detail region that receives focus on open, tables with captions and row and column headers, a labelled input with described help and `aria-invalid`, live status regions, per-campaign button labels, confirmation dialogs that move focus to Cancel and return it afterwards. A late answer for a campaign that is no longer open is ignored. Every request carries one idempotency key per distinct request, so a retry after a lost answer is a replay. Tests: `tests/domain/enterprise/campaigns/campaignDetailPanel.dom.test.ts` and, for the install-to-first-result path through the real registry, `tests/runtime/acceptance/ws5_shell_campaign_path.test.ts`.

## Not covered

Hosted behaviour is not verified for either panel. No key of the attestation or campaign families remains without a gadget caller from this slice; The scheduler path (`advanceDueRecurrences`) is unchanged.
