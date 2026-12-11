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

## Not covered

Hosted behaviour is not verified. The campaign read keys (`ft_campGet_v1`, `ft_campProgress_v1`, `ft_campCompletion_v1`, `ft_campVerifyIntegrity_v1`) and the campaign write keys remain without a gadget caller and stay classified in `tools/resolver_caller_classification_r76.json`.
