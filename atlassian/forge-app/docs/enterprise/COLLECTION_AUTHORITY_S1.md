# Authority-labelled collection contract (S1)

Source: `src/domain/enterprise/collection/authority.ts` (pure). Wired in `collectionEvaluation.coverageRecordsOfRun` (the one place that previously hard-coded `identity: 'asApp'` for every sealed dataset, including administrator-read deep datasets).

## Semantics
- A label says which principal a stored observation was collected under. It is evidence metadata and NEVER an authorisation: `disclosureDecision` needs, independently, the central authoriser's verified-administrator verdict for the READER and an identical installation slot; unknown authority fails closed for SENSITIVE disclosure.
- Labels: `APP_SCHEDULED` (no invoking user), `APP_IN_ADMIN_RUN` (app identity inside an administrator-initiated run), `ADMIN_INITIATED_USER` (invoking administrator, only when the admin gate was verified), `INVOKING_USER_UNVERIFIED`, `LEGACY_UNKNOWN`.
- Derivation inputs are server facts only: the stored job/run `contextKind` and the dataset identity fixed by the planner (pinned by a test that compares `identityOfSealedDataset` with `planCollection`). No caller-supplied label exists; `parseAuthority` maps anything outside the enumeration to `LEGACY_UNKNOWN`. Labels are derived at read time and NOT stored: the sealed manifests, run manifests and hashes are unchanged (verifier and hash compatibility preserved; no migration).
- Outcomes: `VERIFIED | PARTIAL | INACCESSIBLE | UNSUPPORTED | INDETERMINATE`. HTTP success is VERIFIED only with an ended listing AND COMPLETE coverage. 401/403 and authentication exceptions are INACCESSIBLE, 412/429/5xx/other are INDETERMINATE. A permission is DENIED only from a VERIFIED structured response in which the entry is absent; everything else is NOT_EVALUABLE. Complete-access assurance needs VERIFIED and a known authority.

## Derivation basis and limits
- ADMIN_INITIATED runs are created only through admission with an allow decision from the central authoriser (admin gate); `adminGateVerified` for stored runs is therefore derived from the validated run manifest's context. Evidence outside validated run manifests (numeric legacy snapshots, unvalidated records) is `LEGACY_UNKNOWN` by construction (no record is produced for it here).
- Not changed: manifests, hashes, storage keys, scopes, the scheduled path (still `asApp` only; static test), `LEGACY_FINGERPRINT_POLICY_DEFAULT = REFUSE`, COMPARE_ONCE (disabled), identity persistence (disabled). No raw account id is stored or labelled.

## Downstream consumers (enforcement of `disclosureDecision` is a later authorised slice, S1b; nothing is activated)
`collection.ts` status resolver (receives the derived `authority` on coverage records; display only), `reportingReaders`, `exportSource`, `campaignEvidence`, `decisionPorts`, `accessIntelService`, `deepAccessService`, `changesService`, `inventoryService`, `packFormat5`, `riskRules`/`driftEngine` (compare same-context only already). Each already requires the central authoriser at its resolver; S1b must call `disclosureDecision` with the reader verdict and installation slot before returning privileged observations.

## Not verified here
Hosted behaviour (S0 showed app-principal breadth depended on platform-provisioned membership), exact-SHA CI, scheduled unattended acceptance, customer validation.
