# Authority-labelled collection contract (S1)

Source: `src/domain/enterprise/collection/authority.ts` (pure). Wired in `collectionEvaluation.coverageRecordsOfRun` (the one place that previously hard-coded `identity: 'asApp'` for every sealed dataset, including administrator-read deep datasets).

## Semantics
- A label says which principal a stored observation was collected under. It is evidence metadata and NEVER an authorisation: `disclosureDecision` needs, independently, the central authoriser's verified-administrator verdict for the READER and an identical installation slot; unknown authority fails closed for SENSITIVE disclosure.
- Labels: `APP_SCHEDULED` (no invoking user), `APP_IN_ADMIN_RUN` (app identity inside an administrator-initiated run), `ADMIN_INITIATED_USER` (invoking administrator, only when the admin gate was verified), `INVOKING_USER_UNVERIFIED`, `LEGACY_UNKNOWN`.
- Derivation inputs are server facts only: the stored job/run `contextKind` and the dataset identity fixed by the planner (pinned by a test that compares `identityOfSealedDataset` with `planCollection`). No caller-supplied label exists; `parseAuthority` maps anything outside the enumeration to `LEGACY_UNKNOWN`. Labels are derived at read time and NOT stored: the sealed manifests, run manifests and hashes are unchanged (verifier and hash compatibility preserved; no migration).
- Outcomes: `VERIFIED | PARTIAL | INACCESSIBLE | UNSUPPORTED | INDETERMINATE`. HTTP success is VERIFIED only with an ended listing AND COMPLETE coverage. 401/403 and authentication exceptions are INACCESSIBLE, 412/429/5xx/other are INDETERMINATE. A permission is DENIED only from a VERIFIED structured response in which the entry is absent; everything else is NOT_EVALUABLE. Complete-access assurance needs VERIFIED and a known authority.

## Derivation basis and limits
- A stored run manifest records only the collection CONTEXT, not the executing principal, so a stored context plus the planned identity is not an attestation. `coverageRecordsOfRun` therefore never assigns `ADMIN_INITIATED_USER` to stored evidence: administrator-initiated deep datasets (planned `asUser`) are `INVOKING_USER_UNVERIFIED`; `ADMIN_INITIATED_USER` is reachable only through `deriveAuthority` with an execution-time verified-gate fact, which no stored record currently supplies (dependency: a later slice must record an attested principal, which changes manifests and is out of scope here).
- `APP_SCHEDULED` is supported by the execution contract: scheduled and queue entries bind only the app port (static test: no `asUser` in `collectionForge.ts`). `APP_IN_ADMIN_RUN` covers `accounts` and `projects`, which the executor reads through the app port (the administrator listing is a comparison only and is not stored as evidence data).
- Source correction in this slice: `collectionExecutor` read the administrator-run `permissionSchemes` through the APP port when the administrator port was absent while the planner declares that dataset `asUser`; it now fails closed (`GRANTS_PORT_ABSENT`), as the per-project grant datasets already did.
- Evidence outside validated run manifests (numeric legacy snapshots, unvalidated records) produces no record here (`LEGACY_UNKNOWN` by construction). Historical administrator runs sealed before this correction may have read schemes as the app; they are never promoted.
- The status resolver does not surface `identity` or `authority` (the view builds explicit fields; pinned by a test), so S1 adds no information to the administrator UI.
- Not changed: manifests, hashes, storage keys, scopes, `LEGACY_FINGERPRINT_POLICY_DEFAULT = REFUSE`, COMPARE_ONCE (disabled), identity persistence (disabled). No raw account id is stored or labelled.

## Downstream consumers (enforcement of `disclosureDecision` is a later authorised slice, S1b; nothing is activated)
`collection.ts` status/preflight resolvers (call `coverageRecordsOfRun`; the view drops identity and authority), `reportingReaders`, `exportSource`, `campaignEvidence`, `decisionPorts`, `accessIntelService`, `deepAccessService`, `changesService`, `inventoryService`, `packFormat5`, `riskRules`/`driftEngine` (compare same-context only already). Each already requires the central authoriser at its resolver; S1b must call `disclosureDecision` with the reader verdict and installation slot before returning privileged observations.

## Not verified here
Hosted behaviour (S0 showed app-principal breadth depended on platform-provisioned membership), exact-SHA CI, scheduled unattended acceptance, customer validation.
