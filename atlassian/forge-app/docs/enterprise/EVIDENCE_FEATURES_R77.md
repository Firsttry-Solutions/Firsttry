# Evidence features R77: signing-key lifecycle (B17 / C5), scoped-extract verifier, remediation lists (B11)

Branch `dev/r77-feat-evidence` from `prep/candidate8`. Evidence class for everything below: IMPLEMENTED and locally tested (simulated stores, real export bytes, real verifier process). Not hosted, not production, not customer. No manifest, scope, permission, egress or spend change. `ENTERPRISE_SIGNED_EXPORT` stays default OFF.

## Reuse audit (what already existed)
| Need | Existing | Action |
|---|---|---|
| Public key view and history | `ft_getSigningKeys_v1`, `governance/signingKeys.ts`, `keyHistory.ts` (append-only revocation) | Reused unchanged |
| Rotation primitive | `ReceiptKeyStore.rotate()` | Reused |
| Scoped-extract CLI verifier | `tools/verify_scoped_extract.mjs` (purpose, key list, history, tamper, installation) | Reused; one wording line added; hostile tests and a README added |
| Admin resolver for rotate / revoke | none (R76H listed it as owner procedure) | NEW `ft_manageSigningKey_v1` |
| Remediation / human verification list UI | present and wired (`verificationView.ts`, `RemediationSection.ts`; resolvers UI_CALLED) | No wiring gap: the rows are DEFAULT_OFF only by licence and identity gates |

## Acceptance criteria
1. `ft_manageSigningKey_v1` is registered, class ADMIN, MANDATORY audit kind `SIGNING_KEY_CHANGED` (applied changes only, no key material and no free text in the event), lapse class FREE_FLOOR. A non-administrator is refused in every licence state.
2. Request shapes `{action:'ROTATE', confirmFingerprint}` and `{action:'REVOKE', keyId, reason (1..200), strict?, confirmFingerprint}`; any other field or shape is refused before state is read.
3. Typed confirmation: 16+ leading hex characters of the fingerprint of the key being changed (the active key for ROTATE); a mismatch changes nothing.
4. STAGING only: ROTATE needs flag ON and environment label `staging`; REVOKE needs the target history entry to be labelled staging. A production key is refused (`ENVIRONMENT_NOT_STAGING`, `KEY_NOT_STAGING`): production changes stay an owner action.
5. ROTATE works only for an app-generated key; an owner-provisioned key is refused (`OWNER_PROVISIONED_KEY_NOT_ROTATABLE`). After rotation the new key signs, the old key is in the history as retired.
6. REVOKE of the key that still signs is refused (`ACTIVE_KEY_ROTATE_FIRST`). Revocation is append-only: a repeat keeps the earliest instant and reason; `strict` can be added later.
7. No response, event or UI text contains a seed or private material. Refusals use stable codes with fixed messages (no storage error text).
8. Gadget card: states OFF / environment unset / no key / unreadable / ready / production are shown explicitly; controls appear only for a READY staging key, rotate is disabled for an owner-provisioned key, only retired unrevoked staging keys can be selected for revocation; all values are set as text; a thrown call asks the administrator to reload before retrying.
9. Verifier tests: one-byte changes in every stored file, re-hashed edits, substituted or too-short pins, revocation list verdicts, signature purpose, and wording (internal consistency never described as authentication or as tamper-evident when the key is not pinned).

## Limits and decisions left open
- Production key rotation/revocation remains an owner action; the fingerprint publication channel (backlog B5) is still an owner decision. Staging fingerprints published for tests are not a production trust root.
- Rotating deletes the previous seed from Forge secret storage (existing `rotate()` behaviour); packs signed earlier stay verifiable from their public fingerprint.
- Not hosted-tested: Forge secret storage semantics, concurrent administrators across invocations (compare-and-set and create-only are covered in simulation).
- Generated docs regenerated because tests require them: `AUDIT_COVERAGE_POLICY_R76.md`, `RESOLVER_CALLER_RECONCILIATION_R76.md`, traceability matrix / JSON / competitor / reachability documents (generator run with the existing header SHA so only the new key changes).

## B11: remediation discovery and human-verification lists (R76-12/13/14): hosted plan
Finding: the screens exist and are called (`ft_remDiscover_v1` UI_CALLED from `verificationView.ts` and `main.ts`; `ft_submitVerification_v1`, `ft_remConfirmLink_v1`, `ft_remRejectLink_v1`). The rows are DEFAULT_OFF because every key is PAID (licensing disabled in the manifest) and confirm / reject / submit are person-attributed (identity persistence OFF). Wiring more UI would change nothing a customer sees, so no code slice is made.
Hosted plan (staging only, owner approval needed before each step): (1) deploy the candidate to a staging site with licensing enabled and `ENTERPRISE_IDENTITY_PERSISTENCE=ON`; (2) run collection, open the remediation section, record that discovery lists existing Jira tasks read-only and that no Jira write occurs (check the request log); (3) confirm and reject one link, submit one human verification, confirm the audit events and that an erased identity does not resurrect; (4) time-box a usability check with two administrators; (5) record results against R76-12/13 and keep R76-14 (pump step) unchecked until a scheduled run has executed. Pass criteria: no error envelope, p95 resolver time within the 25 s budget, no write scope used. Until then the rows stay DEFAULT_OFF with hosted evidence NONE.
