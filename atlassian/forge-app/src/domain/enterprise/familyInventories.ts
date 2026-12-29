/**
 * Per-family inventories (R76 C6.8). Each is a TOTAL Record over KeyFamilyId: adding a storage family to storageKeys without a row here does not compile, and the single cross-inventory
 * test (tests/domain/enterprise/familyInventoriesR76.test.ts) fails if any family is missing from ANY inventory (delete-all registry, per-installation planner, retention, erasure, export, cost).
 * Whoever adds a family adds its rows here. Figures are never invented: `null` means NOT MEASURED, with the basis stated.
 */
import type { KeyFamilyId } from './storageKeys';

/** What the identity-erasure path does to the family. */
export type ErasureDisposition = 'ACTOR_UNATTRIBUTED' | 'LEDGER_SCRUBBED' | 'LINK_DELETED' | 'ATTRIBUTION_TOMBSTONED' | 'CONTROL_CELL_REWRITTEN' | 'SEALED_REDACTION' | 'NO_PERSON_DATA_BY_DESIGN' | 'NOT_REACHED_DELETE_ALL_AND_TTL_ONLY';
const U: ErasureDisposition = 'ACTOR_UNATTRIBUTED', N: ErasureDisposition = 'NO_PERSON_DATA_BY_DESIGN', R: ErasureDisposition = 'NOT_REACHED_DELETE_ALL_AND_TTL_ONLY';
export const ERASURE_INVENTORY: Readonly<Record<KeyFamilyId, ErasureDisposition>> = Object.freeze({
  SCHEDULE_RUN: U, POLICY_EVAL: U, CAMPAIGN: U, REVIEW_ITEM: U, DECISION: U, APPROVAL: U, EXCEPTION: U, REMEDIATION: U, VERIFICATION: U, TEMPLATE: U,
  POLICY_VERSION: R, EVIDENCE_REF: N, LINEAGE_HEAD: N, RUN_CHECKPOINT: N, DATASET_CHUNK: N, DATASET_MANIFEST: N, RUN_MANIFEST: N, JOB_STATE: N, HISTORY_PAGE: R, HISTORY_INDEX: N,
  ENTITLEMENT_OBSERVATION: N, JOB_ENTITY: N, CAMPAIGN_PRIORITY_INDEX: N, LICENCE_CACHE: N, READ_BUDGET: N, EXCEPTION_LEDGER: 'SEALED_REDACTION', TRANSFORM_CERT: N,
  CONTROL_RECORD: 'LEDGER_SCRUBBED', REMEDIATION_LINK: 'LEDGER_SCRUBBED', ACTOR_LINK: 'LINK_DELETED', ERASURE_JOB: 'CONTROL_CELL_REWRITTEN', AUDIT_EVENT: 'ATTRIBUTION_TOMBSTONED',
  /** R77: holds author PSEUDONYMS inside shard values; the erasure path does not reach it (stated), only TTL and delete-all remove it. */
  AUDIT_RECORD: R,
  /** R77 WRITE C2 / OPS-JOURNEY 3: pseudonymous proposer/approver refs inside change records: SEALED_REDACTION (erased pseudonym, original plan hash retained, seal over the redacted plan; identitySeal.ts). */
  WRITE_CHANGE: 'SEALED_REDACTION',
  EXTENDED_DATASET: N,
  /** R77 snapshots: configuration descriptors and opaque digests only; person data is refused at write and at read, so there is nothing to erase by identity. */
  CONFIG_SNAPSHOT: N, IMPORTED_SOURCE: N,
  ALERTING: N,   // LMR-03: counts and opaque ids only; no personal data by design (delete-all and TTL remove it)
});

/** How the family reaches an exported evidence pack / auditor export. */
export type ExportDisposition = 'EXPORTED' | 'REFERENCED_ONLY' | 'NEVER_EXPORTED';
const E: ExportDisposition = 'EXPORTED', X: ExportDisposition = 'NEVER_EXPORTED', F: ExportDisposition = 'REFERENCED_ONLY';
export const EXPORT_INVENTORY: Readonly<Record<KeyFamilyId, ExportDisposition>> = Object.freeze({
  SCHEDULE_RUN: X, POLICY_EVAL: X, CAMPAIGN: F, REVIEW_ITEM: F, DECISION: E, APPROVAL: E, EXCEPTION: E, REMEDIATION: E, VERIFICATION: E, TEMPLATE: X,
  POLICY_VERSION: E, EVIDENCE_REF: F, LINEAGE_HEAD: X, RUN_CHECKPOINT: X, DATASET_CHUNK: E, DATASET_MANIFEST: E, RUN_MANIFEST: E, JOB_STATE: X, HISTORY_PAGE: E, HISTORY_INDEX: F,
  ENTITLEMENT_OBSERVATION: X, JOB_ENTITY: X, CAMPAIGN_PRIORITY_INDEX: X, LICENCE_CACHE: X, READ_BUDGET: X, EXCEPTION_LEDGER: X, TRANSFORM_CERT: X,
  CONTROL_RECORD: X, REMEDIATION_LINK: X, ACTOR_LINK: X, ERASURE_JOB: X,
  /** The persisted events (not links, intents or markers) are exported as the audit excerpt WITH the coverage statement. */
  AUDIT_EVENT: E,
  /** R77: Jira audit records are not part of any export in this release. */
  AUDIT_RECORD: X,
  /** R77 WRITE C2: change records are not part of any export in this release (stated). */
  WRITE_CHANGE: X,
  EXTENDED_DATASET: X,
  /** R77 snapshots are not part of any export in this release (stated). */
  CONFIG_SNAPSHOT: X, IMPORTED_SOURCE: X,
  ALERTING: X,
});

/** Write amplification per mutation. `null` = NOT MEASURED in this slice (see docs/enterprise/OPERATING_COST_MEASUREMENTS_R76.md); never an estimate. */
export interface CostRow { readonly cellWritesPerMutation: number | null; readonly basis: string }
const NM: CostRow = Object.freeze({ cellWritesPerMutation: null, basis: 'NOT_MEASURED_BY_AUDITLOG_SLICE' });
export const OPERATING_COST_INVENTORY: Readonly<Record<KeyFamilyId, CostRow>> = Object.freeze({
  SCHEDULE_RUN: NM, POLICY_EVAL: NM, CAMPAIGN: NM, REVIEW_ITEM: NM, DECISION: NM, APPROVAL: NM, EXCEPTION: NM, REMEDIATION: NM, VERIFICATION: NM, TEMPLATE: NM,
  POLICY_VERSION: NM, EVIDENCE_REF: NM, LINEAGE_HEAD: NM, RUN_CHECKPOINT: NM, DATASET_CHUNK: NM, DATASET_MANIFEST: NM, RUN_MANIFEST: NM, JOB_STATE: NM, HISTORY_PAGE: NM, HISTORY_INDEX: NM,
  ENTITLEMENT_OBSERVATION: NM, JOB_ENTITY: NM, CAMPAIGN_PRIORITY_INDEX: NM, LICENCE_CACHE: NM, READ_BUDGET: NM, EXCEPTION_LEDGER: NM, CONTROL_RECORD: NM, REMEDIATION_LINK: NM, ACTOR_LINK: NM, ERASURE_JOB: NM, TRANSFORM_CERT: NM,
  /** Measured by tests/runtime/auditPersistenceR76.test.ts (counts cell writes of one append): event + idempotency marker + head = 3; +1 attribution link; MANDATORY adds 1 intent write (and 1 delete). */
  AUDIT_RECORD: NM,
  WRITE_CHANGE: NM,
  EXTENDED_DATASET: NM,
  CONFIG_SNAPSHOT: NM, IMPORTED_SOURCE: NM,
  ALERTING: NM,
  AUDIT_EVENT: Object.freeze({ cellWritesPerMutation: 3, basis: 'MEASURED_LOCAL_HARNESS: 3 cells per event, 4 with attribution link, MANDATORY +1 intent write and +1 delete' }),
});
