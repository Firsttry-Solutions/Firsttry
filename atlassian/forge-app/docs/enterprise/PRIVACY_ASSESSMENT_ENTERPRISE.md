# FirstTry Evidence: privacy assessment of the enterprise data elements (internal)

Version 1.0.0, 2026-12-06. Generated from `src/domain/enterprise/assurance/privacyAssessment.ts`; a test compares this file with the rendering, so edit the data, not this file.

Method: every enterprise data element is classified anew (r64 enterprise assurance matrix, section 3). The classification of the corrective release (NON_BLOCKING because it stored no scope, no personal data and only project IDs) is not inherited. MCB = MANDATORY_COMPLIANCE_BLOCKER for release or claim of the feature until the stated condition is met.

This is an engineering classification. It is not legal advice and not a data protection impact assessment.

## Decisions recorded here

- Identity persistence approved: NO. No lane may store a raw account identifier, a display name or an e-mail address. The only identity value that exists is the opaque ActorRef pseudonym behind an interface, and no shipped code path persists it.
- Personal-data reporting question: DEFERRED_OWNER_CONNECTIVITY. Whether a pseudonym derived from an account identifier, or a stable reviewer reference, falls under Atlassian's personal data reporting duty (and whether `storesPersonalData` must become true) is NOT resolved here and no answer is assumed. It waits for the owner to submit the prepared request and for Atlassian's written answer (ECOHELP-193625).
- Customer-entered reviewer or approver names: not adopted.
- Nothing in this document changes a Marketplace form, a contract text or a public statement.

<!-- claims-not-made:start -->
## Claims this document does not make

- No certification or attestation of any kind is claimed: no SOC 2, no ISO 27001, no Atlassian Enterprise Certified status, no Cloud Fortified status.
- No penetration test has been performed and none is implied.
- No independent review has been performed of anything described here.
- Nothing here was verified on a hosted Jira or Forge installation: results are LOCAL_PROVEN or REPRODUCED_IN_HARNESS only, and no Atlassian or Jira call was made.
<!-- claims-not-made:end -->

## Summary

29 elements. Classification: MCB 18, NON_BLOCKING 11.

| ID | Element | Personal data | Classification | Visibility |
|---|---|---|---|---|
| DE-01 | Actor pseudonym (ActorRef, format ap1_<16 hex>) | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-02 | Decision justification (free text or reason code) | POSSIBLY_PERSONAL_CUSTOMER_TEXT | MCB | ADMINISTRATOR |
| DE-03 | Exception justification and expiry | POSSIBLY_PERSONAL_CUSTOMER_TEXT | MCB | ADMINISTRATOR |
| DE-04 | Campaign assignees (reviewer and approver assignment) | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-05 | Audit events (AuditEvent) | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-06 | Project IDs and keys (and customer-defined project, group and scheme names) | POSSIBLY_PERSONAL_CUSTOMER_TEXT | NON_BLOCKING | CLIENT_VISIBLE_IN_PACK |
| DE-07 | Evidence pack (downloaded zip) | POSSIBLY_PERSONAL_CUSTOMER_TEXT | MCB | CLIENT_VISIBLE_IN_PACK |
| DE-08 | Run ledger entries (scheduled run outcomes, skipped-unlicensed, circuit and cap trips) | NOT_PERSONAL | NON_BLOCKING | ADMINISTRATOR |
| DE-09 | Policy versions | POSSIBLY_PERSONAL_CUSTOMER_TEXT | NON_BLOCKING | CLIENT_VISIBLE_IN_PACK |
| DE-10 | Per-install HMAC secret (identity option B only) | SECRET_ENABLES_REIDENTIFICATION | MCB | INTERNAL_ONLY |
| DE-11 | License value (context.license) | NOT_STORED | NON_BLOCKING | ADMINISTRATOR |
| DE-12 | Entitlement observation record (first observed, last state, lapse time) | NOT_PERSONAL | NON_BLOCKING | ADMINISTRATOR |
| DE-13 | Consumption guard state and kill-switch configuration | NOT_PERSONAL | NON_BLOCKING | ADMINISTRATOR |
| DE-14 | Run manifest (inventory of the dataset manifests of one publication job) | NOT_PERSONAL | NON_BLOCKING | CLIENT_VISIBLE_IN_PACK |
| DE-16 | Licence fallback cache and refresh reservation (R76; non-production build only) | NOT_PERSONAL | NON_BLOCKING | ADMINISTRATOR |
| DE-17 | Actor link (erasable): {recordId, actorRef, nonce} (R68, ID-1 controlled identity pilot) | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-15 | Collection control data (job records, installation control record, kill-switch flags) and campaign template versions | POSSIBLY_PERSONAL_CUSTOMER_TEXT | NON_BLOCKING | ADMINISTRATOR |
| DE-18 | Governance-by-exception ledger (R72): finding ledger buckets, run manifests, latest-run outputs, human escalation records | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-19 | Remediation link ledger (R72): Jira issue ids linked to a finding, bounded status-category snapshots, resolution events | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-20 | Deletion receipt (R76): counts-only, content-hashed record of what a deletion or erasure did | NOT_STORED | NON_BLOCKING | ADMINISTRATOR |
| DE-21 | Identity-erasure control cell (R76 B): pending confirmation, open erasure job, last-job tombstone | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-22 | Persisted audit trail (R76): installation-wide hash-chained events of material operations, with an erasable attribution link | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-23 | Jira audit-record attribution (R77; flag ENTERPRISE_AUDIT_RECORD_SOURCE, default OFF; nothing is written while off) | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-26 | Verified configuration snapshots (R77 restoration; flag ENTERPRISE_SNAPSHOT_COLLECTOR, default OFF; nothing is written while off or unwired) | NOT_PERSONAL | MCB | ADMINISTRATOR |
| DE-28 | Imported source snapshots (R77 OPS-DEPLOY; flag ENTERPRISE_WRITE_TARGET_CHANGE, default OFF; nothing is written while off, unwired or without an owner-configured source tenant and trust policy) | NOT_PERSONAL | MCB | ADMINISTRATOR |
| DE-29 | Installation-wide storage-read budget claims (audit round 6) | NOT_PERSONAL | NON_BLOCKING | INTERNAL_ONLY |
| DE-25 | Governed change records of the field restore (R77 WRITE C2; flag ENTERPRISE_WRITE_RESTORE_FIELD, default OFF; nothing is written while off or unwired) | UNRESOLVED_PSEUDONYM | MCB | ADMINISTRATOR |
| DE-24 | Extended inventory datasets (R77; flag ENTERPRISE_EXTENDED_DATASETS, default OFF; nothing is written while off) | NOT_PERSONAL | MCB | ADMINISTRATOR |
| DE-27 | In-product alert inbox and optional external alert destination (LMR-03; the destination is OFF by default: nothing leaves Forge while the flag ENTERPRISE_ALERT_EGRESS is off or no delivery adapter is wired, which the shipped build does not do) | NOT_PERSONAL | MCB | ADMINISTRATOR |

## DE-01 Actor pseudonym (ActorRef, format ap1_<16 hex>)

- What it is: Opaque per-installation reference to the person who recorded a decision, approval, exception or remediation step. Derived through an injected HMAC; the secret never enters the domain layer. No raw accountId, name or e-mail field exists in the type.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: Written Atlassian answer to the personal-data reporting question (ECOHELP-193625, r53 Q1-Q4) and re-filed Privacy and security form. Until then no pseudonym is persisted by any shipped code path.
- Key families: DECISION, APPROVAL, EXCEPTION, REMEDIATION, VERIFICATION
- Where stored: Inside the actor field of append-only governance records (Lane 1); NOT stored by this branch (the type and the derivation exist behind interfaces only).
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. Erasure of a single person is not possible without the reporting flow and an identity to recompute from; only whole-installation deletion or TTL expiry removes it (r64 section 3.2).
- Export: Pack-local labels (Reviewer 1, Approver 1) plus a boolean separationVerified are recommended; the install-stable pseudonym is not exported (not linkable across packs). Not built.
- Who can read: Jira administrators of the installation (and a delegated role holder only if the owner enables role delegation).
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only as pack-local labels if the recommendation is adopted; never as the stable pseudonym.

## DE-02 Decision justification (free text or reason code)

- What it is: Why a finding was accepted, deferred or marked a false positive. Free text may contain names or e-mail addresses typed by the administrator; the app cannot detect them.
- Personal data: POSSIBLY_PERSONAL_CUSTOMER_TEXT
- Classification: MCB. Condition: Prefer reason codes; if free text is allowed: length cap, on-screen warning, never logged, redaction rule for append-only records (open owner decision), Privacy Policy and DPA updated.
- Key families: DECISION
- Where stored: Payload of a DECISION record. No justification field exists in this branch.
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. A record cannot be edited in place; correction is a new record, so erasure of one text needs a defined redaction rule (OPEN).
- Export: In the pack only if included; opt-in recommended.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only inside a pack the administrator downloads.

## DE-03 Exception justification and expiry

- What it is: Accepted-risk exception: justification text (same risk as DE-02) and an expiry date (not personal).
- Personal data: POSSIBLY_PERSONAL_CUSTOMER_TEXT
- Classification: MCB. Condition: Same as DE-02 for the text; the expiry date alone is NON_BLOCKING.
- Key families: EXCEPTION
- Where stored: Payload of an EXCEPTION record; renewal is a new record that supersedes. Not stored by this branch.
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: In the pack only if included.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only inside a pack the administrator downloads.

## DE-04 Campaign assignees (reviewer and approver assignment)

- What it is: Who is asked to review or approve a campaign item. Customer-entered NAMES are NOT ADOPTED (prohibited by design); an assignee is a role label or an ActorRef pseudonym.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: As DE-01 when a pseudonym is used; role labels alone are NON_BLOCKING.
- Key families: CAMPAIGN, REVIEW_ITEM
- Where stored: Payload of CAMPAIGN and REVIEW_ITEM records. Not stored by this branch.
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: Role labels in the pack; no pseudonym.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only as role labels inside a pack.

## DE-05 Audit events (AuditEvent)

- What it is: One value per meaningful mutation or authorisation decision: event id, UTC time, kind, ActorRef, capability, outcome, subject reference, evidence content hash, reason code. No raw identifier.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: As DE-01 (it carries the pseudonym). The log-scrape test over every write path does not exist yet (r63 criterion 16).
- Key families: none (not stored under an enterprise key family by this branch)
- Where stored: Carried as governance record payloads (Lane 1). The authorisation module returns the event as a value; nothing in this branch persists it.
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. The deletion itself cannot append to the history it deletes (TM-R03).
- Export: Subset in the pack (period history) if the owner decides; not built.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only inside a pack.

## DE-06 Project IDs and keys (and customer-defined project, group and scheme names)

- What it is: Identity of the resource a finding or review item concerns. IDs are numeric strings; keys and names are customer-defined text and may be person-named (the app cannot detect that).
- Personal data: POSSIBLY_PERSONAL_CUSTOMER_TEXT
- Classification: NON_BLOCKING. Condition: Existing customer-text caveat applies (names are customer text, not account data); IDs are not personal.
- Key families: EVIDENCE_REF, LINEAGE_HEAD, DATASET_CHUNK, DATASET_MANIFEST, HISTORY_PAGE, HISTORY_INDEX, JOB_STATE, RUN_CHECKPOINT, CAMPAIGN_PRIORITY_INDEX, TRANSFORM_CERT
- Where stored: Existing snapshots (project inventory, up to 200 keys) and the enterprise evidence families.
- Retention: Raw evidence class (90 days) for chunks and checkpoints; audit-period class for references, manifests, history and job records.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: In the pack (project inventory, findings).
- Who can read: Jira administrators of the installation; the stored payload is admin-only.
- Internal-only versus client-visible: CLIENT_VISIBLE_IN_PACK
- Leaves Forge: Only inside a pack.

## DE-07 Evidence pack (downloaded zip)

- What it is: Contains the exported subset of the elements above. The app cannot delete a pack once downloaded.
- Personal data: POSSIBLY_PERSONAL_CUSTOMER_TEXT
- Classification: MCB. Condition: As to contents (DE-01 to DE-04); the customer controls onward sharing (DPA s12 already says so). Whether an administrator-initiated download counts as egress for Atlassian is UNVERIFIED.
- Key families: none (not stored under an enterprise key family by this branch)
- Where stored: Not stored by the app: built on request and returned to the administrator; the customer keeps the file.
- Retention: Outside the app after download.
- Deletion: Not deletable by the app after download; the statement must say so.
- Export: It IS the export.
- Who can read: Whoever the administrator gives the file to.
- Internal-only versus client-visible: CLIENT_VISIBLE_IN_PACK
- Leaves Forge: Yes, by administrator action (a download, not application egress: UNVERIFIED Atlassian treatment).

## DE-08 Run ledger entries (scheduled run outcomes, skipped-unlicensed, circuit and cap trips)

- What it is: Outcome codes and UTC day or time of a run slot; no identifier. The skipped-unlicensed entry is one per UTC day.
- Personal data: NOT_PERSONAL
- Classification: NON_BLOCKING. Condition: Scheduled collection by the app identity contradicts the current DPA and privacy wording that says no scheduled triggers exist (r58 C1-C3, C6): a documentation blocker, not a data blocker.
- Key families: SCHEDULE_RUN
- Where stored: SCHEDULE_RUN governance records (Lane 1). Not stored by this branch.
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: Run ledger in the pack.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only inside a pack.

## DE-09 Policy versions

- What it is: Immutable policy definitions and versions (rule set, thresholds). Customer-authored descriptions may contain free text.
- Personal data: POSSIBLY_PERSONAL_CUSTOMER_TEXT
- Classification: NON_BLOCKING. Condition: Owner role labels instead of named owners in policies (X01).
- Key families: POLICY_VERSION, POLICY_EVAL
- Where stored: POLICY_VERSION keys and POLICY_EVAL records (evaluation of one version against one assessment). Not stored by this branch.
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: In the pack with the evaluations that cite them.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: CLIENT_VISIBLE_IN_PACK
- Leaves Forge: Only inside a pack.

## DE-10 Per-install HMAC secret (identity option B only)

- What it is: Secret used to derive ActorRef pseudonyms. Not personal data itself, but it enables re-identification of a pseudonym by anyone who has it.
- Personal data: SECRET_ENABLES_REIDENTIFICATION
- Classification: MCB. Condition: Only with option B after the Atlassian answer; Forge secret storage only, never logged, never in source, deleted with the data and on uninstall.
- Key families: none (not stored under an enterprise key family by this branch)
- Where stored: NOT stored: no secret provider exists in this branch (ActorHmac is an interface).
- Retention: Life of the installation, if ever adopted.
- Deletion: With the data and on uninstall.
- Export: Never.
- Who can read: Nobody: it is inside the secret provider.
- Internal-only versus client-visible: INTERNAL_ONLY
- Leaves Forge: Never.

## DE-11 License value (context.license)

- What it is: Read per request from the server-side resolver context; the fields used are active, isEvaluation and the end dates. Nothing is persisted.
- Personal data: NOT_STORED
- Classification: NON_BLOCKING. Condition: None: no storage, no key, no log line carries it.
- Key families: none (not stored under an enterprise key family by this branch)
- Where stored: Not stored.
- Retention: Request scope.
- Deletion: Not applicable.
- Export: Not exported.
- Who can read: Administrators see the entitlement state in the UI (server-provided); non-administrators see nothing.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-12 Entitlement observation record (first observed, last state, lapse time)

- What it is: Optional record a caller may keep to prove the start of a lapse for the grace period. Timestamps and a state only; no identifier.
- Personal data: NOT_PERSONAL
- Classification: NON_BLOCKING. Condition: None. With a grace length of 0 (the default, an owner decision) no record is needed. R66 decision: PERSISTED ONLY IF a grace period above zero is set; the key family ENTITLEMENT_OBSERVATION is reserved so delete-all covers it from the first write; nothing writes it in this release.
- Key families: ENTITLEMENT_OBSERVATION
- Where stored: Reserved key ft:gov:v1:entl:state (audit-period class). Not written by any code in this release (pure value returned to the caller).
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: Not exported.
- Who can read: Administrators (server-provided state text).
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-13 Consumption guard state and kill-switch configuration

- What it is: Manual-run timestamp, export timestamps, breaker mode and counters, operator configuration. No identifier.
- Personal data: NOT_PERSONAL
- Classification: NON_BLOCKING. Condition: None. R66 decision: the consumption guard state is INJECTED ONLY and has no key family; the hourly quota window that must survive invocations is part of the installation control record (DE-15).
- Key families: none (not stored under an enterprise key family by this branch)
- Where stored: Not stored (pure values returned to the caller); kill-switch flags are stored in the control record (DE-15).
- Retention: Short-lived operational state.
- Deletion: Not applicable (not stored).
- Export: Not exported.
- Who can read: Administrators (banners).
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-14 Run manifest (inventory of the dataset manifests of one publication job)

- What it is: Run id, snapshot id, UTC time, collection context and, per dataset, the dataset kind and id, manifest hash, dataset hash, coverage state and counts. Hashes and identifiers of datasets only; no evidence content and no account identifier by design, but it is not asserted free of customer-defined text because dataset ids and counts derive from customer-configured resources.
- Personal data: NOT_PERSONAL
- Classification: NON_BLOCKING. Condition: None for identity. The existing customer-text caveat applies to anything derived from project, group or scheme names; this element carries none of those names.
- Key families: RUN_MANIFEST
- Where stored: RUN_MANIFEST keys (Lane 1 publication). Written last of the data of a publication, immutable once written; the job commit marker follows it. Not written by this branch.
- Retention: Audit-period class: Forge KVS TTL is capped at 365 days (storageKeys.TTL_CLASSES); the configured period is an owner decision and must stay at or below that ceiling. No numeric default is invented here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: Run inventory and hashes in the pack so a verifier can recompute the chain of manifests.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: CLIENT_VISIBLE_IN_PACK
- Leaves Forge: Only inside a pack.

## DE-16 Licence fallback cache and refresh reservation (R76; non-production build only)

- What it is: When the Forge License API fallback is switched on (a non-production build; OFF in every production build), the answer is cached: a fetch time, an outcome (OK or NOT_FOUND) and exactly the four licence fields the entitlement engine reads (active, isEvaluation, trialEndDate, subscriptionEndDate). A separate lease record (random owner token, generation, two timestamps, a purpose label) reserves the one refresh slot and holds the shared cooldown. No entitlement id, support entitlement number, edition, billing period or type is stored.
- Personal data: NOT_PERSONAL
- Classification: NON_BLOCKING. Condition: None while the switch is off: nothing is written in production. With the switch on, the cache is an installation-level licence state, not data about a person.
- Key families: LICENCE_CACHE
- Where stored: KVS family LICENCE_CACHE (ft:gov:v1:lic:cache, plain KVS, 1-day storage TTL); the reservation is the record `licrefresh` in the existing ftlock lease entity.
- Retention: Short: 1-day storage TTL and a 90-minute logical expiry in the adapter (1 h TTL + 30 min stale window; an older entry is never served). The lease record has no TTL (entity record); it is overwritten in place and removed on uninstall.
- Deletion: The cache key is in KEY_FAMILIES and DELETION_COVERAGE (deleted by the delete-all tool by prefix, like every family). The ftlock lease record holds no licence or personal data and is not enumerated by delete-all (stated limitation; not proven on a hosted installation).
- Export: Never exported.
- Who can read: Server code only; administrators see only the entitlement state text.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-17 Actor link (erasable): {recordId, actorRef, nonce} (R68, ID-1 controlled identity pilot)

- What it is: One record per person-made governance record: the record id, the per-install pseudonym (HMAC-SHA256 under a per-install secret in Forge secret storage, first 16 hex) and a random nonce. No raw account id, name, e-mail or avatar is stored anywhere. Written only when ENTERPRISE_IDENTITY_PERSISTENCE is ON (default OFF; hosted use only on owner-controlled staging accounts).
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: Treated as personal data (the app holds the key and can re-identify). Real use stays blocked until the owner approves a staging candidate at an exact SHA; no production persistence, no customer data, no public claim. R76 erasure (src/infra/enterprise/remediationActorErasure.ts, tests/domain/enterprise/remediationHistory/erasure.test.ts) removes one pseudonym, or all, from the links, from the actor field of every governance record (the actor is outside the content hash, so hashes and chains stay valid) and from the remediation ledger. Limits: the pseudonym inside a hashed payload (campaign assignee and approver refs) is NOT erased by it; audit events already emitted, platform logs and backups are outside the app; proven on in-memory doubles only, not on a hosted installation.
- Key families: ACTOR_LINK
- Where stored: KVS family ACTOR_LINK (ft:gov:v1:actlink:); the secret in Forge secret storage key ft:gov:v1:actsec:1 (never a KVS value).
- Retention: Audit-period class (365 days at most); the secret is kept while any link or record depends on it and is deleted by the FULL delete-all.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: Never exported as a stable value.
- Who can read: Server code only (separation of duties); no resolver returns it.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-15 Collection control data (job records, installation control record, kill-switch flags) and campaign template versions

- What it is: Job records (state, sequence number, lease, counters, cursors, hashes, codes), the installation control record (active-job slots, execution lease, quota window) and the kill-switch flags (booleans and one integer); campaign template versions (an immutable CAMPAIGN record with payload type TEMPLATE: scope rules, recurrence, role labels). No evidence content and no account identifier by design; template text and role labels are customer-entered and carry the existing customer-text caveat.
- Personal data: POSSIBLY_PERSONAL_CUSTOMER_TEXT
- Classification: NON_BLOCKING. Condition: None for identity (no pseudonym is stored in job or control records). Template names, descriptions and role labels are customer text: the existing caveat applies and customer-entered personal names remain NOT ADOPTED (DE-04).
- Key families: JOB_ENTITY, CONTROL_RECORD, TEMPLATE
- Where stored: The ftjob Custom Entity (job records and the control records, reached through the logical key families JOB_ENTITY and CONTROL_RECORD) and TEMPLATE keys. Not written by this branch.
- Retention: Job records: raw class (90 days). Template versions: audit-period class. Control records and flags: never expire (an expiry would re-enable what an administrator disabled); removed only by delete-all.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: Not exported (run history appears in the pack as the run ledger, DE-08).
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-18 Governance-by-exception ledger (R72): finding ledger buckets, run manifests, latest-run outputs, human escalation records

- What it is: Per finding: finding class id, project id, severity, exposure number, state, fingerprint and facts hash, UTC times, counters; per run: coverage state and counts; candidate delivery states; human escalation records carry the ActorRef pseudonym of the escalating administrator and a reason code. No raw account id, name or e-mail; facts are a hash.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: Human escalation records carry an ActorRef: the DE-01 condition applies (no pseudonym is persisted until the owner decision). The ledger itself holds no personal data.
- Key families: EXCEPTION_LEDGER
- Where stored: Plain KVS family EXCEPTION_LEDGER (ft:gov:v1:exl:). The ledger store has no caller in the shipped runtime (not wired to the pump): the shipped app persists nothing in this family today.
- Retention: Audit-period class (365 days at most); every commit rewrites the touched buckets, and resolved findings are pruned after a policy parameter (default 90 days).
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. Nothing is persisted today because the store has no runtime writer.
- Export: Not exported by this change.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-19 Remediation link ledger (R72): Jira issue ids linked to a finding, bounded status-category snapshots, resolution events

- What it is: One versioned record per review item: the ids of the Jira issues linked to the finding (explicit marker, automatic strong match, or human confirmation), the signal CODES of an automatic link, rejected issue ids, bounded status-category and resolved-flag snapshots, resolution events with an evidence hash, and for a human confirmation the per-install actor pseudonym. It never stores an issue key, summary, status name, description or any Jira text.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: The pseudonym is written only for a human confirmation, which needs identity persistence (default OFF, owner approval required, as DE-17). Issue ids are not personal data. R76: the pseudonym of the confirming person is erased from every ledger cell (per-item, shared finding-scope, seed and pending cells) by the erasure tool, so it cannot be re-seeded or re-anchored; the history events keep only an irreversible commitment once the link is gone. Residual disclosure: the existence of a link is shown to a viewer who cannot read the issue as "a corrective task may exist that you cannot see"; nothing else is shown to them.
- Key families: REMEDIATION_LINK, REMEDIATION, LINEAGE_HEAD
- Where stored: KVS family REMEDIATION_LINK (ft:gov:v1:rdl:<review item id>), versioned compare-and-set in the governance entity; R74 history: REMEDIATION records and the remediation LINEAGE_HEAD in the governance entity, written in one conditional transaction.
- Retention: Audit-period class (365 days at most) through the TTL of the entity cell. Removed by delete-all (see Deletion). History records are bounded to 200 events per review item; beyond that new events are refused, never truncated.
- Deletion: Covered by delete-all: the cells live in the ftgov entity and REMEDIATION_LINK is in GOVERNANCE_ENTITY_PREFIXES, so the deletion tool enumerates and removes them (proven with test doubles in tests/runtime/governanceDeletionR74.test.ts; NOT yet proven on a hosted installation, so no hosted-deletion claim may be made).
- Export: Never exported: no export, briefing or other view reads it. Every display re-reads the issue with the viewing user's own Jira authority in the same request.
- Who can read: Server code only; a person sees task content solely from a fresh read made as that person.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-20 Deletion receipt (R76): counts-only, content-hashed record of what a deletion or erasure did

- What it is: Operation kind, scope (authorised run count), per-family record COUNTS before and after, a verdict per family, unresolved limitations, fixed statements, a UTC time and a SHA-256 content hash of the body. No key, record id, run id, value, actor reference or account id.
- Personal data: NOT_STORED
- Classification: NON_BLOCKING. Condition: None: it is built from counts and static family names only (tests/runtime/deletionReceiptR76.test.ts scans the serialised receipt for every seeded identifier). Decision: for COMPLETE deletion the receipt is RETURNED to the authorised administrator as a downloadable document and is NOT persisted, because a stored receipt after complete deletion would itself be a new stored record. Only the before-counts (a small map of family name to integer) travel inside the existing confirmation record (10 minutes) and deletion job record (deleted when the job closes); no new key family exists.
- Key families: none (not stored under an enterprise key family by this branch)
- Where stored: Not stored by the app. Held by the administrator who downloads it. The before-counts sit only in the existing temporary confirmation and job records.
- Retention: Outside the app after download; the app cannot reissue a lost receipt (a repeated deletion run yields a fresh receipt whose before-counts reflect the then-current, possibly empty, storage).
- Deletion: Not applicable inside the app (nothing stored). The administrator controls the downloaded file.
- Export: Returned in the deletion response; not part of the evidence pack.
- Who can read: The authorised administrator who ran the deletion.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only as the file the administrator downloads. The content hash detects later alteration; it is not a signature and does not prove platform-level deletion.

## DE-21 Identity-erasure control cell (R76 B): pending confirmation, open erasure job, last-job tombstone

- What it is: ONE compare-and-set cell: (a) a pending confirmation: a hash that binds the single-use token to the administrator (no account id), an absolute expiry and the target kind (SELF, LISTED with an opaque selector, ALL); (b) while a job is open: the target pseudonym (needed to resume), the phase, a list cursor, round and counters, a lease time; (c) the last completed job as a count-only tombstone (hash of the token, time, outcome, counters). When a job closes the cell is rewritten WITHOUT the pseudonym.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: The pseudonym exists in this cell only between the administrator's confirmation and the verified end of that erasure (minutes, normally one invocation; an interrupted job keeps it until resumed or the 90-day TTL expires). It is the same pseudonym DE-17 stores; no account id, name or e-mail is stored. The administrator never types an identity: SELF is derived from the trusted server context, LISTED is an opaque selector, ALL needs none.
- Key families: ERASURE_JOB
- Where stored: KVS family ERASURE_JOB (ft:gov:v1:erj:current), one cell in the governance entity written by compare-and-set.
- Retention: Raw class (90 days) through the TTL of the entity cell; a completed job leaves only the count-only tombstone, replaced by the next job. Removed by delete-all.
- Deletion: Covered by delete-all: ERASURE_JOB is in GOVERNANCE_ENTITY_PREFIXES, so the deletion tool enumerates and deleted it with the rest (proven with test doubles; not yet proven on a hosted installation).
- Export: Never exported. The erasure receipt (DE-20) is returned to the administrator and carries counts only.
- Who can read: Server code only; the administrator sees counts, labels ("Actor N") and opaque selectors, never a pseudonym.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-22 Persisted audit trail (R76): installation-wide hash-chained events of material operations, with an erasable attribution link

- What it is: Per event: sequence, event id derived from the operation id, UTC time, class, kind code, outcome, a non-identifying subject reference, a reason code and the chain hashes. The hashed event never contains an actor. Who acted is held ONLY in a separate attribution link {event id, per-install pseudonym, nonce, keyed binding} that is bound to the event hash while it exists and is replaced by a non-identifying tombstone on erasure; a pending-intent record of a mandatory operation may carry the pseudonym until the event is appended.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: The pseudonym is written only when identity persistence is enabled (flag OFF by default; customer consent, DE-01 condition). With persistence off every event is unattributed and the family holds no personal data.
- Key families: AUDIT_EVENT
- Where stored: ftgov entity family AUDIT_EVENT (ft:gov:v1:aud:): events e:, idempotency markers o:, head h, attribution links l:, pending intents p:.
- Retention: Storage TTL 365 days (audit-period class) AND a hard cap of 5000 events: older events, their markers and links are trimmed by maintenance and the head records the truncation (coverage truncatedByRetention). Events written before the feature was enabled do not exist (declared historical gap).
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. Identity erasure tombstones the attribution links and clears the pseudonym of pending intents; the events and the chain stay valid. One non-identifying AUDIT_ATTRIBUTION_ERASED event is recorded.
- Export: The events (never the links, markers or intents) are exported as the audit excerpt with the coverage statement; actors are not exported.
- Who can read: Jira administrators of the installation and an explicitly delegated auditor within the delegated scope.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Only inside a pack the administrator or an authorised delegate downloads.

## DE-23 Jira audit-record attribution (R77; flag ENTERPRISE_AUDIT_RECORD_SOURCE, default OFF; nothing is written while off)

- What it is: Per Jira audit record read through the audit-record API: Jira record id, UTC time, category, event source, a bounded summary (identifier-shaped text replaced), object type and the AUTHOR AS A PER-INSTALL PSEUDONYM. The author account id, authorKey, remote address, object and associated item names, changed values and description are dropped at normalisation and never stored.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: Written only when the owner has approved the extended read scopes AND the administrator enabled the source; the scope is checked at runtime and a missing scope stores nothing. The pseudonym is the same derivation as DE-17.
- Key families: AUDIT_RECORD
- Where stored: KVS family AUDIT_RECORD (ft:gov:v1:arec:): day shards d:<date> and one coverage watermark w.
- Retention: Storage TTL equal to the customer audit retention setting (at most 365 days, audit-period class); at most 5000 entries per day shard. Jira own retention of the audit log is not verified here.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. Identity erasure does NOT reach this family in this release (stated): only the TTL and delete-all remove the pseudonyms.
- Export: Not exported in this release.
- Who can read: Jira administrators of the installation, through the change attribution view.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-26 Verified configuration snapshots (R77 restoration; flag ENTERPRISE_SNAPSHOT_COLLECTOR, default OFF; nothing is written while off or unwired)

- What it is: Per snapshot: a header (installation scope digest, application and environment labels, collection time, opaque collection run id, per-dataset coverage state and count, per-object reference and descriptor digest, signature) and one payload per recorded object holding the authorised configuration DESCRIPTOR (a custom field id; a permission scheme id, permission key and group holder key; a project key, role id and group id). Group and role identifiers are configuration ids. Membership is never read or stored. A snapshot or descriptor carrying an account-id or e-mail shape, or a person-named key, is refused at collection and at read.
- Personal data: NOT_PERSONAL
- Classification: MCB. Condition: Written only when the owner has approved the write capability and the read scopes, the flag is ON and an administrator runs a collection. Group names that look like an account id or e-mail address are refused.
- Key families: CONFIG_SNAPSHOT
- Where stored: KVS family CONFIG_SNAPSHOT (ft:gov:v1:csnp:<scope16>:<snapshot id>:h and :p:<ref digest>), create-only.
- Retention: Raw evidence class: storage TTL 90 days on every record; a restore refuses a snapshot older than its configured maximum age (default 24 hours).
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. There is no person data to erase by identity.
- Export: Not exported in this release.
- Who can read: The restore workflow for the administrators of the installation (no resolver or screen exists yet).
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-28 Imported source snapshots (R77 OPS-DEPLOY; flag ENTERPRISE_WRITE_TARGET_CHANGE, default OFF; nothing is written while off, unwired or without an owner-configured source tenant and trust policy)

- What it is: Per imported snapshot: the signed header of ANOTHER site (its scope digest, labels, collection time, per-object reference and descriptor digest, signature), the configuration descriptors of its recorded objects (ids and group, role and permission keys only), the verified provenance (signer key id, signature format, key standing), the import and expiry times and a revocation tombstone (snapshot id only). A document that holds an account id, e-mail address or person-named key is refused before anything is stored.
- Personal data: NOT_PERSONAL
- Classification: MCB. Condition: Written only when the owner has configured the source tenant and trust policy, the flag is ON and an administrator imports a document whose signature, tenant, environment, digest, age and descriptors all verify. Without a policy every import is refused.
- Key families: IMPORTED_SOURCE
- Where stored: KVS family IMPORTED_SOURCE (ft:gov:v1:isrc:<source scope16>:<snapshot id> and :x:<snapshot id>), create-only.
- Retention: Raw evidence class: storage TTL 90 days; an import is also unusable after its own expiry (the source snapshot maximum age, at most 7 days) and an administrator can revoke it at any time. Removed by delete-all.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. There is no person data to erase by identity.
- Export: Not exported in this release.
- Who can read: The deployment workflow for the administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-29 Installation-wide storage-read budget claims (audit round 6)

- What it is: One tiny create-only key per (UTC minute, block of reads) holding a fixed marker and an executor label. It records how many storage reads the whole installation has already been granted in that minute, so concurrent executors, restarted invocations and stale workers cannot together exceed the per-minute budget. It contains no account, project, site or customer value.
- Personal data: NOT_PERSONAL
- Classification: NON_BLOCKING. Condition: Written by the scheduled and admin-initiated collection while it reads stored chunks; at most budget/blockSize keys exist per minute.
- Key families: READ_BUDGET
- Where stored: KVS family READ_BUDGET (ft:gov:v1:rbud:<minute>:<block>), create-only, 1-day storage TTL.
- Retention: Short: 1-day storage TTL. Removed by delete-all.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. There is no person data to erase by identity.
- Export: Never exported.
- Who can read: Server code only.
- Internal-only versus client-visible: INTERNAL_ONLY
- Leaves Forge: Never.

## DE-25 Governed change records of the field restore (R77 WRITE C2; flag ENTERPRISE_WRITE_RESTORE_FIELD, default OFF; nothing is written while off or unwired)

- What it is: Per change: custom field ids, a bounded field name (identifier-shaped text replaced by [REDACTED]) and its salted digest, the ids of contexts, projects and screens the field is tied to, the plan hash, state and per-item outcome, a rollback plan, and the PROPOSER and APPROVER as per-installation pseudonyms. No account id, name or e-mail address.
- Personal data: UNRESOLVED_PSEUDONYM
- Classification: MCB. Condition: Written only when the owner has approved the write capability, the flag is ON and an administrator proposes a change; the pseudonym is the same derivation as DE-17 and requires the identity-persistence consent.
- Key families: WRITE_CHANGE
- Where stored: KVS family WRITE_CHANGE (ft:gov:v1:wchg:): append-only version slots per change and per-day item counters.
- Retention: Storage TTL 365 days (audit-period class); every slot carries the TTL.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. Identity erasure does NOT reach this family in this release (stated): only the TTL and delete-all remove the pseudonyms.
- Export: Not exported in this release.
- Who can read: Jira administrators of the installation, through the restore workflow screens.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-24 Extended inventory datasets (R77; flag ENTERPRISE_EXTENDED_DATASETS, default OFF; nothing is written while off)

- What it is: One result per dataset (workflows, workflow schemes, issue type schemes, screens, screen schemes, field contexts, notification schemes, licence and application-role counts, group member counts, audit-log counts per day and category): object ids, names, small counts, coverage state and reason. Person data in the Jira responses (last-modified user, notification recipients, group members, audit authors) is dropped at normalisation and never stored.
- Personal data: NOT_PERSONAL
- Classification: MCB. Condition: Written only when the owner has approved the extended read scopes AND the administrator enabled the flag; a missing scope stores a NOT_PERMITTED state and no data. Object names that look like an account id or e-mail address are refused.
- Key families: EXTENDED_DATASET
- Where stored: KVS family EXTENDED_DATASET (ft:gov:v1:xds:<dataset id>), one record per dataset.
- Retention: Raw class (90 days) through the storage TTL; replaced by the next collection. Removed by delete-all.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released.
- Export: Not exported in this release.
- Who can read: Jira administrators of the installation.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never.

## DE-27 In-product alert inbox and optional external alert destination (LMR-03; the destination is OFF by default: nothing leaves Forge while the flag ENTERPRISE_ALERT_EGRESS is off or no delivery adapter is wired, which the shipped build does not do)

- What it is: Inbox: one record per alert with a kind, a severity, a count, opaque hashed source and alert ids, UTC times and an acknowledged flag (no actor is stored). Optional destination: a configuration record (kind, host, enabled, minimum severity, a masked fingerprint) and the webhook URL in Forge secret storage; an outbox and dead-letter records hold only the alert id, attempt counters and fixed error codes; a rate window and counters. Payloads carry counts and ids only (never an account id, e-mail, name, project key or issue text).
- Personal data: NOT_PERSONAL
- Classification: MCB. Condition: The inbox is in-product only and stores no personal data. External delivery needs the owner decisions listed in docs/enterprise/ALERTING_LMR03_R77.md (permissions.external activation with a major version and administrator consent, a privacy review, the DPA and sub-processor disclosure change); until then the shipped manifest declares no egress and no request is possible.
- Key families: ALERTING
- Where stored: KVS family ALERTING (ft:gov:v1:alr:); the webhook URL in Forge secret storage key ft:gov:v1:alsec:1 (never a KVS value, never returned: only a masked fingerprint is shown).
- Retention: Inbox 500 records at most (oldest trimmed); outbox 7 days; dead letters 30 days; every record also carries the 90-day storage TTL. The destination secret is kept until an administrator clears it.
- Deletion: An administrator-started deletion (the "delete all stored evidence" tool, R66 integration A) enumerates this family by prefix and deletes it on this development tree; proven with planted keys in tests/domain/enterprise/runtimeA/deletionTool.test.ts, not yet proven on a real hosted installation. Released version 3.0.0 did not enumerate 13 legacy plain-KVS families (see legacyStorageFamilies.ts); the corrected tool is not released. Clearing the destination (always allowed) removes the secret, the configuration, the outbox and the dead letters; the secret is read back to confirm it is gone.
- Export: Not exported.
- Who can read: Jira administrators of the installation (the inbox); nobody can read the secret value.
- Internal-only versus client-visible: ADMINISTRATOR
- Leaves Forge: Never in the shipped build; with the owner-approved variant only a counts-and-ids payload to a fixed https host (Slack or Teams incoming webhook).

