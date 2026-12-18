/**
 * EvidenceRef: an immutable reference to a stored evidence snapshot, plus the purpose-based decision "is this evidence SUFFICIENT?".
 *
 * Corrective invariants applied (r61 corrective candidate, coverage.ts / findingLifecycle.ts):
 *  - every dataset the purpose depends on is COMPLETE (a mere successful pagination, a legacy flag or a partial read never counts);
 *  - not legacy ("completeness asserted by the earlier version, not verified");
 *  - the history index was not truncated (a capped key list is a summary, not evidence);
 *  - every project carries a Jira project ID (identity is the ID, the key is a label);
 *  - SCHEDULED_APP evidence is never sufficient for a baseline or a verification unless every dependent dataset is COMPLETE in that context
 *    (the app-only project listing cannot establish completeness: r64 scheduled-execution feasibility 4.2).
 * The reference holds a hash and summary, not the evidence itself, and no personal data.
 */
import {
  HEX64, UTC_ISO_PATTERN, cloneJson, compileStrict, deepFreeze, fail, parseUtcIso, type Validation,
} from './canonical';
import { COVERAGE_DATASETS, overallState, type Coverage, type CoverageState } from '../../resolvers/coverage';

export type CollectionContext = 'ADMIN_INITIATED' | 'SCHEDULED_APP';
export type DatasetName = typeof COVERAGE_DATASETS[number];
export type EvidencePurpose = 'BASELINE_FOR_DECISION' | 'VERIFY_REMEDIATION' | 'DRIFT_COMPARE';
export const EVIDENCE_PURPOSES: readonly EvidencePurpose[] = ['BASELINE_FOR_DECISION', 'VERIFY_REMEDIATION', 'DRIFT_COMPARE'];
export const COLLECTION_CONTEXTS: readonly CollectionContext[] = ['ADMIN_INITIATED', 'SCHEDULED_APP'];
export const APP_LISTING_ONLY_BASIS = 'APP_LISTING_ONLY';

/** Datasets each purpose depends on. All five today: a decision, a verification and a drift comparison each read projects AND grants. Narrow only by a reviewed change. */
export const DEPENDENT_DATASETS: Readonly<Record<EvidencePurpose, readonly DatasetName[]>> = Object.freeze({
  BASELINE_FOR_DECISION: COVERAGE_DATASETS,
  VERIFY_REMEDIATION: COVERAGE_DATASETS,
  DRIFT_COMPARE: COVERAGE_DATASETS,
});

export interface EvidenceCoverageSummary {
  readonly legacy: boolean;
  readonly overall: CoverageState;
  readonly datasets: Readonly<Record<DatasetName, CoverageState>>;
  /** `coverage.projects.basis` of the evidence; APP_LISTING_ONLY marks a listing taken by the app identity alone. */
  readonly projectsBasis: string;
  /** The history index that was used to reach this evidence was capped (findingKeysTruncated). */
  readonly historyTruncated: boolean;
  /** Every listed project carried a Jira project ID. */
  readonly projectIdentityPresent: boolean;
}

export interface EvidenceRef {
  readonly snapshotId: string;
  readonly contentHash: string;
  /** Which hash `contentHash` is: the chain's canonicalHash of the stored snapshot, or the comparable-subset content hash (D01). */
  readonly hashKind: 'CANONICAL_HASH' | 'CONTENT_HASH';
  readonly evidenceSchemaVersion: string;
  readonly collectionContext: CollectionContext;
  readonly collectedAtUtc: string;
  readonly coverage: EvidenceCoverageSummary;
}

const STATE = { enum: ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'] };
const schema = {
  type: 'object', additionalProperties: false,
  required: ['snapshotId', 'contentHash', 'hashKind', 'evidenceSchemaVersion', 'collectionContext', 'collectedAtUtc', 'coverage'],
  properties: {
    snapshotId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' },
    contentHash: { type: 'string', pattern: HEX64.source },
    hashKind: { enum: ['CANONICAL_HASH', 'CONTENT_HASH'] },
    evidenceSchemaVersion: { type: 'string', pattern: '^[A-Za-z0-9._@-]{1,64}$' },
    collectionContext: { enum: [...COLLECTION_CONTEXTS] },
    collectedAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    coverage: {
      type: 'object', additionalProperties: false,
      required: ['legacy', 'overall', 'datasets', 'projectsBasis', 'historyTruncated', 'projectIdentityPresent'],
      properties: {
        legacy: { type: 'boolean' }, overall: STATE,
        datasets: { type: 'object', additionalProperties: false, required: [...COVERAGE_DATASETS], properties: Object.fromEntries(COVERAGE_DATASETS.map(d => [d, STATE])) },
        projectsBasis: { type: 'string', pattern: '^[A-Z0-9_]{1,100}$' },
        historyTruncated: { type: 'boolean' }, projectIdentityPresent: { type: 'boolean' },
      },
    },
  },
};
const checkSchema = compileStrict(schema);

/** Validate an untrusted value and return a deeply frozen copy. Consistency is checked beyond shape: a claim can never be more favourable than its datasets. */
export function validateEvidenceRef(input: unknown): Validation<EvidenceRef> {
  const errors = checkSchema(input);
  if (errors.length > 0) return fail(...errors);
  const v = cloneJson(input) as EvidenceRef;
  const bad: string[] = [];
  if (parseUtcIso(v.collectedAtUtc) === null) bad.push('COLLECTED_AT_NOT_A_UTC_TIMESTAMP');
  if (!overallMatches(v)) bad.push('OVERALL_NOT_LEAST_FAVOURABLE');
  if (v.coverage.legacy && COVERAGE_DATASETS.some(d => v.coverage.datasets[d] === 'COMPLETE')) bad.push('LEGACY_CLAIMS_COMPLETE');
  if (v.coverage.projectsBasis === APP_LISTING_ONLY_BASIS && v.coverage.datasets.projects === 'COMPLETE') bad.push('PROJECTS_COMPLETE_ON_APP_LISTING_ONLY');
  return bad.length > 0 ? fail(...bad) : { ok: true, value: deepFreeze(v) };
}
export const createEvidenceRef = validateEvidenceRef;

/** The claimed overall state must equal the least favourable dataset, computed by the collector's own rule (coverage.ts overallState). */
function overallMatches(v: EvidenceRef): boolean {
  return overallState(Object.fromEntries(COVERAGE_DATASETS.map(d => [d, { state: v.coverage.datasets[d] }]))) === v.coverage.overall;
}

/** Summarise the coverage object the collector produces (coverage.ts) for an EvidenceRef. */
export function summarizeCoverage(c: Coverage | (Record<string, any> & { legacy?: boolean }), facts: { historyTruncated: boolean; projectIdentityPresent: boolean }): EvidenceCoverageSummary {
  const datasets = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, (c as any)[d].state])) as Record<DatasetName, CoverageState>;
  return {
    legacy: (c as any).legacy === true,
    overall: (c as any).overall as CoverageState,
    datasets,
    projectsBasis: String((c as any).projects?.basis ?? 'UNSPECIFIED').replace(/[^A-Z0-9_]/g, '_').toUpperCase().slice(0, 100) || 'UNSPECIFIED',
    historyTruncated: facts.historyTruncated,
    projectIdentityPresent: facts.projectIdentityPresent,
  };
}

export type InsufficiencyCode =
  | 'INVALID_EVIDENCE_REF' | 'UNKNOWN_PURPOSE' | 'LEGACY_EVIDENCE' | 'HISTORY_TRUNCATED' | 'PROJECT_IDENTITY_MISSING'
  | 'DATASET_NOT_COMPLETE' | 'SCHEDULED_APP_INCOMPLETE_FOR_PURPOSE';
export interface Insufficiency { code: InsufficiencyCode; dataset: DatasetName | null }
export interface SufficiencyResult { sufficient: boolean; reasons: Insufficiency[] }

/** Is the reference sufficient for the purpose? Fails closed on anything malformed; every unmet condition is reported, not only the first. */
export function isEvidenceSufficient(ref: unknown, purpose: EvidencePurpose): SufficiencyResult {
  if (!EVIDENCE_PURPOSES.includes(purpose)) return { sufficient: false, reasons: [{ code: 'UNKNOWN_PURPOSE', dataset: null }] };
  const v = validateEvidenceRef(ref);
  if (!v.ok) return { sufficient: false, reasons: [{ code: 'INVALID_EVIDENCE_REF', dataset: null }] };
  const c = v.value.coverage;
  const reasons: Insufficiency[] = [];
  if (c.legacy) reasons.push({ code: 'LEGACY_EVIDENCE', dataset: null });
  if (c.historyTruncated) reasons.push({ code: 'HISTORY_TRUNCATED', dataset: null });
  if (!c.projectIdentityPresent) reasons.push({ code: 'PROJECT_IDENTITY_MISSING', dataset: null });
  const incomplete = DEPENDENT_DATASETS[purpose].filter(d => c.datasets[d] !== 'COMPLETE');
  for (const d of incomplete) reasons.push({ code: 'DATASET_NOT_COMPLETE', dataset: d });
  if (v.value.collectionContext === 'SCHEDULED_APP' && purpose !== 'DRIFT_COMPARE' && incomplete.length > 0) reasons.push({ code: 'SCHEDULED_APP_INCOMPLETE_FOR_PURPOSE', dataset: null });
  return { sufficient: reasons.length === 0, reasons };
}

export type PairReasonCode = 'OLDER_INSUFFICIENT' | 'NEWER_INSUFFICIENT' | 'CONTEXT_MISMATCH' | 'SCHEMA_VERSION_MISMATCH' | 'HASH_KIND_MISMATCH' | 'NOT_CHRONOLOGICAL' | 'SAME_SNAPSHOT';

/**
 * Drift compares like with like: both sides sufficient for DRIFT_COMPARE, same collection context, same schema version, same hash kind, older before newer.
 * A SCHEDULED_APP against ADMIN_INITIATED pair is a difference of coverage, not drift.
 */
export function isEvidencePairComparable(older: unknown, newer: unknown): { comparable: boolean; reasons: Array<{ code: PairReasonCode }> } {
  const reasons: Array<{ code: PairReasonCode }> = [];
  const o = validateEvidenceRef(older), n = validateEvidenceRef(newer);
  if (!isEvidenceSufficient(older, 'DRIFT_COMPARE').sufficient) reasons.push({ code: 'OLDER_INSUFFICIENT' });
  if (!isEvidenceSufficient(newer, 'DRIFT_COMPARE').sufficient) reasons.push({ code: 'NEWER_INSUFFICIENT' });
  if (o.ok && n.ok) {
    if (o.value.collectionContext !== n.value.collectionContext) reasons.push({ code: 'CONTEXT_MISMATCH' });
    if (o.value.evidenceSchemaVersion !== n.value.evidenceSchemaVersion) reasons.push({ code: 'SCHEMA_VERSION_MISMATCH' });
    if (o.value.hashKind !== n.value.hashKind) reasons.push({ code: 'HASH_KIND_MISMATCH' });
    if (o.value.snapshotId === n.value.snapshotId) reasons.push({ code: 'SAME_SNAPSHOT' });
    const to = parseUtcIso(o.value.collectedAtUtc), tn = parseUtcIso(n.value.collectedAtUtc);
    if (to === null || tn === null || tn <= to) reasons.push({ code: 'NOT_CHRONOLOGICAL' });
  }
  return { comparable: reasons.length === 0, reasons };
}
