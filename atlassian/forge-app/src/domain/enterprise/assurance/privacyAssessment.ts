/**
 * Lane 5 / privacy assessment of the NEW enterprise data elements (versioned DATA). docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md is rendered from this
 * table and compared with the committed file by a test. Method: r64_enterprise_assurance_matrix.md section 3 (every element classified afresh; the
 * corrective release's NON_BLOCKING classification is NOT inherited).
 *
 * This is an engineering classification. It is not legal advice, not a DPIA, and it does not settle any question that belongs to Atlassian or counsel.
 *   - NO new identity or personal-data persistence is approved. Only the opaque, synthetic ActorRef pseudonym exists, behind an interface.
 *   - The personal-data reporting question (does a pseudonym derived from an accountId, or a stable reviewer reference, fall under the Forge personal data
 *     reporting duty, and must `storesPersonalData` be true?) stays DEFERRED_OWNER_CONNECTIVITY. Nothing here resolves it or assumes an answer.
 */
import type { KeyFamilyId } from '../storageKeys';

export const PRIVACY_ASSESSMENT_VERSION = '1.0.0';
export const PRIVACY_ASSESSMENT_DATE = '2026-12-06';
/** No identity persistence is approved by this assessment or by any lane. */
export const IDENTITY_PERSISTENCE_APPROVED = false as const;
/** The open question stays with the owner (r53 request not submitted; ECOHELP-193625 pending). */
export const PERSONAL_DATA_REPORTING_QUESTION = 'DEFERRED_OWNER_CONNECTIVITY' as const;

export type PersonalDataStatus = 'NOT_PERSONAL' | 'POSSIBLY_PERSONAL_CUSTOMER_TEXT' | 'UNRESOLVED_PSEUDONYM' | 'SECRET_ENABLES_REIDENTIFICATION' | 'NOT_STORED';
/** MCB = MANDATORY_COMPLIANCE_BLOCKER for release or claim of the feature until the stated condition is met. */
export type Classification = 'NON_BLOCKING' | 'MCB' | 'NOT_ADOPTED';
export type Visibility = 'INTERNAL_ONLY' | 'ADMINISTRATOR' | 'CLIENT_VISIBLE_IN_PACK';

export interface DataElement {
  readonly id: string;
  readonly element: string;
  readonly description: string;
  readonly personalData: PersonalDataStatus;
  readonly classification: Classification;
  readonly condition: string;
  /** Where it is stored: enterprise key families (checked against the storage key registry), or [] when not stored by this branch. */
  readonly keyFamilies: readonly KeyFamilyId[];
  readonly storedWhere: string;
  readonly retention: string;
  readonly deletion: string;
  readonly export: string;
  readonly whoCanRead: string;
  readonly visibility: Visibility;
  readonly leavesForge: string;
}

const el = (e: DataElement): DataElement => Object.freeze({ ...e, keyFamilies: Object.freeze([...e.keyFamilies]) });
const AUDIT = 'Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.';
const DELETE_ALL = 'Covered by "delete all stored evidence" once the family is wired into the deletion tool (DELETION_COVERAGE marks each family not wired yet); until then the statement "all stored evidence is deleted" must not be made for these families.';

export const DATA_ELEMENTS: readonly DataElement[] = Object.freeze([
  el({ id: 'DE-01', element: 'Actor pseudonym (ActorRef, format ap1_<16 hex>)', description: 'Opaque per-installation reference to the person who recorded a decision, approval, exception or remediation step. Derived through an injected HMAC; the secret never enters the domain layer. No raw accountId, name or e-mail field exists in the type.',
    personalData: 'UNRESOLVED_PSEUDONYM', classification: 'MCB', condition: 'Written Atlassian answer to the personal-data reporting question (ECOHELP-193625, r53 Q1-Q4) and re-filed Privacy and security form. Until then no pseudonym is persisted by any shipped code path.',
    keyFamilies: ['DECISION', 'APPROVAL', 'EXCEPTION', 'REMEDIATION', 'VERIFICATION'], storedWhere: 'Inside the actor field of append-only governance records (Lane 1); NOT stored by this branch (the type and the derivation exist behind interfaces only).',
    retention: AUDIT, deletion: `${DELETE_ALL} Erasure of a single person is not possible without the reporting flow and an identity to recompute from; only whole-installation deletion or TTL expiry removes it (r64 section 3.2).`,
    export: 'Pack-local labels (Reviewer 1, Approver 1) plus a boolean separationVerified are recommended; the install-stable pseudonym is not exported (not linkable across packs). Not built.', whoCanRead: 'Jira administrators of the installation (and a delegated role holder only if the owner enables role delegation).', visibility: 'ADMINISTRATOR', leavesForge: 'Only as pack-local labels if the recommendation is adopted; never as the stable pseudonym.' }),
  el({ id: 'DE-02', element: 'Decision justification (free text or reason code)', description: 'Why a finding was accepted, deferred or marked a false positive. Free text may contain names or e-mail addresses typed by the administrator; the app cannot detect them.',
    personalData: 'POSSIBLY_PERSONAL_CUSTOMER_TEXT', classification: 'MCB', condition: 'Prefer reason codes; if free text is allowed: length cap, on-screen warning, never logged, redaction rule for append-only records (open owner decision), Privacy Policy and DPA updated.',
    keyFamilies: ['DECISION'], storedWhere: 'Payload of a DECISION record. No justification field exists in this branch.', retention: AUDIT, deletion: `${DELETE_ALL} A record cannot be edited in place; correction is a new record, so erasure of one text needs a defined redaction rule (OPEN).`,
    export: 'In the pack only if included; opt-in recommended.', whoCanRead: 'Jira administrators of the installation.', visibility: 'ADMINISTRATOR', leavesForge: 'Only inside a pack the administrator downloads.' }),
  el({ id: 'DE-03', element: 'Exception justification and expiry', description: 'Accepted-risk exception: justification text (same risk as DE-02) and an expiry date (not personal).',
    personalData: 'POSSIBLY_PERSONAL_CUSTOMER_TEXT', classification: 'MCB', condition: 'Same as DE-02 for the text; the expiry date alone is NON_BLOCKING.',
    keyFamilies: ['EXCEPTION'], storedWhere: 'Payload of an EXCEPTION record; renewal is a new record that supersedes. Not stored by this branch.', retention: AUDIT, deletion: DELETE_ALL,
    export: 'In the pack only if included.', whoCanRead: 'Jira administrators of the installation.', visibility: 'ADMINISTRATOR', leavesForge: 'Only inside a pack the administrator downloads.' }),
  el({ id: 'DE-04', element: 'Campaign assignees (reviewer and approver assignment)', description: 'Who is asked to review or approve a campaign item. Customer-entered NAMES are NOT ADOPTED (prohibited by design); an assignee is a role label or an ActorRef pseudonym.',
    personalData: 'UNRESOLVED_PSEUDONYM', classification: 'MCB', condition: 'As DE-01 when a pseudonym is used; role labels alone are NON_BLOCKING.',
    keyFamilies: ['CAMPAIGN', 'REVIEW_ITEM'], storedWhere: 'Payload of CAMPAIGN and REVIEW_ITEM records. Not stored by this branch.', retention: AUDIT, deletion: DELETE_ALL,
    export: 'Role labels in the pack; no pseudonym.', whoCanRead: 'Jira administrators of the installation.', visibility: 'ADMINISTRATOR', leavesForge: 'Only as role labels inside a pack.' }),
  el({ id: 'DE-05', element: 'Audit events (AuditEvent)', description: 'One value per meaningful mutation or authorisation decision: event id, UTC time, kind, ActorRef, capability, outcome, subject reference, evidence content hash, reason code. No raw identifier.',
    personalData: 'UNRESOLVED_PSEUDONYM', classification: 'MCB', condition: 'As DE-01 (it carries the pseudonym). The log-scrape test over every write path does not exist yet (r63 criterion 16).',
    keyFamilies: [], storedWhere: 'Carried as governance record payloads (Lane 1). The authorisation module returns the event as a value; nothing in this branch persists it.', retention: AUDIT,
    deletion: `${DELETE_ALL} The deletion itself cannot append to the history it deletes (TM-R03).`, export: 'Subset in the pack (period history) if the owner decides; not built.', whoCanRead: 'Jira administrators of the installation.', visibility: 'ADMINISTRATOR', leavesForge: 'Only inside a pack.' }),
  el({ id: 'DE-06', element: 'Project IDs and keys (and customer-defined project, group and scheme names)', description: 'Identity of the resource a finding or review item concerns. IDs are numeric strings; keys and names are customer-defined text and may be person-named (the app cannot detect that).',
    personalData: 'POSSIBLY_PERSONAL_CUSTOMER_TEXT', classification: 'NON_BLOCKING', condition: 'Existing customer-text caveat applies (names are customer text, not account data); IDs are not personal.',
    keyFamilies: ['EVIDENCE_REF', 'LINEAGE_HEAD', 'DATASET_CHUNK', 'DATASET_MANIFEST', 'HISTORY_PAGE', 'HISTORY_INDEX', 'JOB_STATE', 'RUN_CHECKPOINT'], storedWhere: 'Existing snapshots (project inventory, up to 200 keys) and the enterprise evidence families.',
    retention: 'Raw evidence class (90 days) for chunks and checkpoints; audit-period class for references, manifests, history and job records.', deletion: DELETE_ALL, export: 'In the pack (project inventory, findings).', whoCanRead: 'Jira administrators of the installation; the stored payload is admin-only.', visibility: 'CLIENT_VISIBLE_IN_PACK', leavesForge: 'Only inside a pack.' }),
  el({ id: 'DE-07', element: 'Evidence pack (downloaded zip)', description: 'Contains the exported subset of the elements above. The app cannot delete a pack once downloaded.',
    personalData: 'POSSIBLY_PERSONAL_CUSTOMER_TEXT', classification: 'MCB', condition: 'As to contents (DE-01 to DE-04); the customer controls onward sharing (DPA s12 already says so). Whether an administrator-initiated download counts as egress for Atlassian is UNVERIFIED.',
    keyFamilies: [], storedWhere: 'Not stored by the app: built on request and returned to the administrator; the customer keeps the file.', retention: 'Outside the app after download.', deletion: 'Not deletable by the app after download; the statement must say so.',
    export: 'It IS the export.', whoCanRead: 'Whoever the administrator gives the file to.', visibility: 'CLIENT_VISIBLE_IN_PACK', leavesForge: 'Yes, by administrator action (a download, not application egress: UNVERIFIED Atlassian treatment).' }),
  el({ id: 'DE-08', element: 'Run ledger entries (scheduled run outcomes, skipped-unlicensed, circuit and cap trips)', description: 'Outcome codes and UTC day or time of a run slot; no identifier. The skipped-unlicensed entry is one per UTC day.',
    personalData: 'NOT_PERSONAL', classification: 'NON_BLOCKING', condition: 'Scheduled collection by the app identity contradicts the current DPA and privacy wording that says no scheduled triggers exist (r58 C1-C3, C6): a documentation blocker, not a data blocker.',
    keyFamilies: ['SCHEDULE_RUN'], storedWhere: 'SCHEDULE_RUN governance records (Lane 1). Not stored by this branch.', retention: AUDIT, deletion: DELETE_ALL, export: 'Run ledger in the pack.', whoCanRead: 'Jira administrators of the installation.', visibility: 'ADMINISTRATOR', leavesForge: 'Only inside a pack.' }),
  el({ id: 'DE-09', element: 'Policy versions', description: 'Immutable policy definitions and versions (rule set, thresholds). Customer-authored descriptions may contain free text.',
    personalData: 'POSSIBLY_PERSONAL_CUSTOMER_TEXT', classification: 'NON_BLOCKING', condition: 'Owner role labels instead of named owners in policies (X01).',
    keyFamilies: ['POLICY_VERSION', 'POLICY_EVAL'], storedWhere: 'POLICY_VERSION keys and POLICY_EVAL records (evaluation of one version against one assessment). Not stored by this branch.', retention: AUDIT, deletion: DELETE_ALL, export: 'In the pack with the evaluations that cite them.', whoCanRead: 'Jira administrators of the installation.', visibility: 'CLIENT_VISIBLE_IN_PACK', leavesForge: 'Only inside a pack.' }),
  el({ id: 'DE-10', element: 'Per-install HMAC secret (identity option B only)', description: 'Secret used to derive ActorRef pseudonyms. Not personal data itself, but it enables re-identification of a pseudonym by anyone who has it.',
    personalData: 'SECRET_ENABLES_REIDENTIFICATION', classification: 'MCB', condition: 'Only with option B after the Atlassian answer; Forge secret storage only, never logged, never in source, deleted with the data and on uninstall.',
    keyFamilies: [], storedWhere: 'NOT stored: no secret provider exists in this branch (ActorHmac is an interface).', retention: 'Life of the installation, if ever adopted.', deletion: 'With the data and on uninstall.', export: 'Never.', whoCanRead: 'Nobody: it is inside the secret provider.', visibility: 'INTERNAL_ONLY', leavesForge: 'Never.' }),
  el({ id: 'DE-11', element: 'License value (context.license)', description: 'Read per request from the server-side resolver context; the fields used are active, isEvaluation and the end dates. Nothing is persisted.',
    personalData: 'NOT_STORED', classification: 'NON_BLOCKING', condition: 'None: no storage, no key, no log line carries it.', keyFamilies: [], storedWhere: 'Not stored.', retention: 'Request scope.', deletion: 'Not applicable.', export: 'Not exported.', whoCanRead: 'Administrators see the entitlement state in the UI (server-provided); non-administrators see nothing.', visibility: 'ADMINISTRATOR', leavesForge: 'Never.' }),
  el({ id: 'DE-12', element: 'Entitlement observation record (first observed, last state, lapse time)', description: 'Optional record a caller may keep to prove the start of a lapse for the grace period. Timestamps and a state only; no identifier.',
    personalData: 'NOT_PERSONAL', classification: 'NON_BLOCKING', condition: 'None. With a grace length of 0 (the default, an owner decision) no record is needed. R66 decision: PERSISTED ONLY IF a grace period above zero is set; the key family ENTITLEMENT_OBSERVATION is reserved so delete-all covers it from the first write; nothing writes it in this release.', keyFamilies: ['ENTITLEMENT_OBSERVATION' as KeyFamilyId], storedWhere: 'Reserved key ft:gov:v1:entl:state (audit-period class). Not written by any code in this release (pure value returned to the caller).', retention: AUDIT, deletion: DELETE_ALL, export: 'Not exported.', whoCanRead: 'Administrators (server-provided state text).', visibility: 'ADMINISTRATOR', leavesForge: 'Never.' }),
  el({ id: 'DE-13', element: 'Consumption guard state and kill-switch configuration', description: 'Manual-run timestamp, export timestamps, breaker mode and counters, operator configuration. No identifier.',
    personalData: 'NOT_PERSONAL', classification: 'NON_BLOCKING', condition: 'None. R66 decision: the consumption guard state is INJECTED ONLY and has no key family; the hourly quota window that must survive invocations is part of the installation control record (DE-15).', keyFamilies: [], storedWhere: 'Not stored (pure values returned to the caller); kill-switch flags are stored in the control record (DE-15).', retention: 'Short-lived operational state.', deletion: 'Not applicable (not stored).', export: 'Not exported.', whoCanRead: 'Administrators (banners).', visibility: 'ADMINISTRATOR', leavesForge: 'Never.' }),
  el({ id: 'DE-14', element: 'Run manifest (inventory of the dataset manifests of one publication job)', description: 'Run id, snapshot id, UTC time, collection context and, per dataset, the dataset kind and id, manifest hash, dataset hash, coverage state and counts. Hashes and identifiers of datasets only; no evidence content and no account identifier by design, but it is not asserted free of customer-defined text because dataset ids and counts derive from customer-configured resources.',
    personalData: 'NOT_PERSONAL', classification: 'NON_BLOCKING', condition: 'None for identity. The existing customer-text caveat applies to anything derived from project, group or scheme names; this element carries none of those names.',
    keyFamilies: ['RUN_MANIFEST' as KeyFamilyId], storedWhere: 'RUN_MANIFEST keys (Lane 1 publication). Written last of the data of a publication, immutable once written; the job commit marker follows it. Not written by this branch.', retention: AUDIT, deletion: DELETE_ALL,
    export: 'Run inventory and hashes in the pack so a verifier can recompute the chain of manifests.', whoCanRead: 'Jira administrators of the installation.', visibility: 'CLIENT_VISIBLE_IN_PACK', leavesForge: 'Only inside a pack.' }),
  el({ id: 'DE-17', element: 'Actor link (erasable): {recordId, actorRef, nonce} (R68, ID-1 controlled identity pilot)', description: 'One record per person-made governance record: the record id, the per-install pseudonym (HMAC-SHA256 under a per-install secret in Forge secret storage, first 16 hex) and a random nonce. No raw account id, name, e-mail or avatar is stored anywhere. Written only when ENTERPRISE_IDENTITY_PERSISTENCE is ON (default OFF; hosted use only on owner-controlled staging accounts).',
    personalData: 'UNRESOLVED_PSEUDONYM', classification: 'MCB', condition: 'Treated as personal data (the app holds the key and can re-identify). Real use stays blocked until the owner approves a staging candidate at an exact SHA; no production persistence, no customer data, no public claim. Limit: governance records still carry the pseudonym in their actor field, so erasing a link does not yet unattribute a record.',
    keyFamilies: ['ACTOR_LINK' as KeyFamilyId], storedWhere: 'KVS family ACTOR_LINK (ft:gov:v1:actlink:); the secret in Forge secret storage key ft:gov:v1:actsec:1 (never a KVS value).',
    retention: 'Audit-period class (365 days at most); the secret is kept while any link or record depends on it and is deleted by the FULL delete-all.', deletion: DELETE_ALL, export: 'Never exported as a stable value.', whoCanRead: 'Server code only (separation of duties); no resolver returns it.', visibility: 'ADMINISTRATOR', leavesForge: 'Never.' }),
  el({ id: 'DE-15', element: 'Collection control data (job records, installation control record, kill-switch flags) and campaign template versions', description: 'Job records (state, sequence number, lease, counters, cursors, hashes, codes), the installation control record (active-job slots, execution lease, quota window) and the kill-switch flags (booleans and one integer); campaign template versions (an immutable CAMPAIGN record with payload type TEMPLATE: scope rules, recurrence, role labels). No evidence content and no account identifier by design; template text and role labels are customer-entered and carry the existing customer-text caveat.',
    personalData: 'POSSIBLY_PERSONAL_CUSTOMER_TEXT', classification: 'NON_BLOCKING', condition: 'None for identity (no pseudonym is stored in job or control records). Template names, descriptions and role labels are customer text: the existing caveat applies and customer-entered personal names remain NOT ADOPTED (DE-04).',
    keyFamilies: ['JOB_ENTITY' as KeyFamilyId, 'CONTROL_RECORD' as KeyFamilyId, 'TEMPLATE' as KeyFamilyId], storedWhere: 'The ftjob Custom Entity (job records and the control records, reached through the logical key families JOB_ENTITY and CONTROL_RECORD) and TEMPLATE keys. Not written by this branch.',
    retention: 'Job records: raw class (90 days). Template versions: audit-period class. Control records and flags: never expire (an expiry would re-enable what an administrator disabled); removed only by delete-all.', deletion: DELETE_ALL, export: 'Not exported (run history appears in the pack as the run ledger, DE-08).', whoCanRead: 'Jira administrators of the installation.', visibility: 'ADMINISTRATOR', leavesForge: 'Never.' }),
  el({ id: 'DE-18', element: 'Remediation link ledger (R72): Jira issue ids linked to a finding, bounded status-category snapshots, resolution events', description: 'One versioned record per review item: the ids of the Jira issues linked to the finding (explicit marker, automatic strong match, or human confirmation), the signal CODES of an automatic link, rejected issue ids, bounded status-category and resolved-flag snapshots, resolution events with an evidence hash, and for a human confirmation the per-install actor pseudonym. It never stores an issue key, summary, status name, description or any Jira text.',
    personalData: 'UNRESOLVED_PSEUDONYM', classification: 'MCB', condition: 'The pseudonym is written only for a human confirmation, which needs identity persistence (default OFF, owner approval required, as DE-17). Issue ids are not personal data. Residual disclosure: the existence of a link is shown to a viewer who cannot read the issue as "a corrective task may exist that you cannot see"; nothing else is shown to them.',
    keyFamilies: ['REMEDIATION_LINK' as KeyFamilyId], storedWhere: 'KVS family REMEDIATION_LINK (ft:gov:v1:rdl:<review item id>), versioned compare-and-set in the governance entity.',
    retention: 'Audit-period class (365 days at most), removed by delete-all.', deletion: DELETE_ALL, export: 'Never exported: no export, briefing or other view reads it. Every display re-reads the issue with the viewing user\'s own Jira authority in the same request.', whoCanRead: 'Server code only; a person sees task content solely from a fresh read made as that person.', visibility: 'ADMINISTRATOR', leavesForge: 'Never.' }),
]);

export const dataElementById = (id: string): DataElement | null => DATA_ELEMENTS.find((e) => e.id === id) ?? null;
