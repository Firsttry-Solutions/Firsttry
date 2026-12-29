/**
 * Policy and drift evaluation after a COMMITTED run (R66 integration B, requirement wiring of E04/E05).
 *
 * Input: the committed run's stored manifests and chunks only (never a live Jira read). Output, written as bounded POLICY_EVAL governance records (create-only, idempotent per run):
 *   - the risk-policy evaluation of the run: every rule whose datasets are not COMPLETE is NOT_EVALUATED (never PASS, never a finding). A scheduled app-context run has projects
 *     at best PARTIAL/UNKNOWN and no grant datasets, so ALL rules are NOT_EVALUATED: that is the honest result, recorded as such;
 *   - the drift result against the previous COMPARABLE COMMITTED run of the SAME context (like with like; a different context is never compared, a scheduled run is never a baseline
 *     for an administrator run). `computeDrift` returns NOT_COMPARABLE with notices (INCOMPLETE_EVIDENCE, LOST_VISIBILITY) when either side is not COMPLETE and FRESH for every
 *     dataset: the record says so and carries NO drift claim.
 * A dataset the run did not collect is UNKNOWN/UNAVAILABLE in the descriptor. Personal data: counts and project IDs/key labels only.
 */
import { authorityOfRef, deriveAuthority, identityOfSealedDataset } from '../../domain/enterprise/collection/authority';
import { type JsonValue } from '../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { createGovernanceRecord, deriveIdempotencyKey, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { firstReadOfBasis } from '../../domain/enterprise/collection/planner';
import { unitsOfBytes } from '../../domain/enterprise/chunkAddress';
import { assertFitsOneMinute, StorageReadBudgetWait, StorageReadTooLarge, unitClaimingReads } from './readBudgetLedger';
import { COLLECTION_POLICY } from '../../domain/enterprise/collection/policy';
import { recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { validateRunManifest, runManifestKey, type RunManifest } from '../../domain/enterprise/runManifest';
import { validateChunkManifest, deriveDatasetId, readVerifiedItems, ChunkIntegrityError, type ChunkManifest } from '../../domain/enterprise/shardedEvidence';
import { validateEvidenceRef } from '../../domain/enterprise/evidenceRef';
import { COVERAGE_DATASETS, overallState, type CoverageState } from '../../resolvers/coverage';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { comparableSubsetHash, validateComparableSubset, type CommittedEvidenceDescriptor, type ComparableSubset, type DescriptorDataset } from '../../domain/enterprise/drift/comparableSubset';
import { computeDrift, type DriftResult } from '../../domain/enterprise/drift/driftEngine';
import { resolveEvaluationPolicy, DEFAULT_EVALUATION_POLICY_ID } from './evaluationPolicy';
import { assessRisks, assessmentOf } from '../../domain/enterprise/policy/riskRules';
import { isAlreadyExists } from '../kvlock';

export const EVALUATION_POLICY_ID = DEFAULT_EVALUATION_POLICY_ID;
export const MAX_DRIFT_ITEMS_RECORDED = 40;

const unitsOfManifest = (m: ChunkManifest | undefined): number => (m ? m.chunks.reduce((n, c) => n + unitsOfBytes(c.byteLength), 0) : 0);

async function readChunks(kv: KvStore, m: ChunkManifest): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let i = 0; i < m.chunkCount; i++) items.push(...(await readVerifiedItems((k) => kv.get(k), m, i)));   // Every piece is compared with its manifest before any of it is used
  return items;
}

/** The committed descriptor of a run, or null when the run is not committed/readable (a truncated or foreign run is never evaluated). */
export async function descriptorOfRun(kv: KvStore, runId: string, nowIso: string): Promise<CommittedEvidenceDescriptor | null> {
  const rm = validateRunManifest(await kv.get(runManifestKey(runId)));
  if (!rm.ok) return null;
  const run: RunManifest = rm.value;
  const manifests = new Map<string, ChunkManifest>();
  for (const d of run.datasets) {
    const m = validateChunkManifest(await kv.get(`ft:gov:v1:manifest:${d.datasetId}`));
    if (!m.ok || m.value.manifestHash !== d.manifestHash || d.datasetId !== deriveDatasetId(runId, d.datasetKind)) return null;
    manifests.set(d.datasetKind, m.value);
  }
  const projectsM = manifests.get('projects'), accountsM = manifests.get('accounts');
  // The evaluation reads the whole projects and accounts datasets; more units than one minute allows are refused BEFORE the first piece is read (named), never half read
  assertFitsOneMinute(unitsOfManifest(projectsM) + unitsOfManifest(accountsM), COLLECTION_POLICY.kvReadBudgetPerMinute, 'EVALUATION_READ_TOO_LARGE');
  const projects = projectsM ? (await readChunks(kv, projectsM)) as Array<{ projectId: string; key: string | null; name: string | null; style: string | null }> : [];
  const accounts = accountsM ? (await readChunks(kv, accountsM)) as Array<{ accountType: string }> : null;
  const byType: { [t: string]: number } = {};
  for (const a of accounts ?? []) byType[a.accountType] = (byType[a.accountType] ?? 0) + 1;
  const subset = validateComparableSubset({
    schemaVersion: 1,
    projects: projects.map((p) => ({ projectId: p.projectId, keyLabel: p.key, name: p.name, style: p.style, isPrivate: null, schemeId: null })).sort((a, b) => (a.projectId < b.projectId ? -1 : 1)),
    projectAccess: [], adminGroups: [], totals: { accounts: accounts ? accounts.length : null, globalAdmins: null, accountsByType: byType },
  });
  if (!subset.ok) return null;
  const states = Object.fromEntries(COVERAGE_DATASETS.map((k) => [k, (manifests.get(k)?.coverage.state ?? 'UNKNOWN') as CoverageState])) as Record<string, CoverageState>;
  const datasets = Object.fromEntries(COVERAGE_DATASETS.map((k): [string, DescriptorDataset] => { const m = manifests.get(k); return [k, m ? { state: states[k], freshness: 'FRESH', readAtUtc: m.createdAtUtc } : { state: 'UNKNOWN', freshness: 'UNAVAILABLE', readAtUtc: null }]; })) as CommittedEvidenceDescriptor['datasets'];
  const basis = (projectsM?.coverage.basis ?? 'UNSPECIFIED').replace(/[^A-Z0-9_]/g, '_').toUpperCase().slice(0, 100) || 'UNSPECIFIED';
  const subsetHash = comparableSubsetHash(subset.value);
  const ref = validateEvidenceRef({
    snapshotId: runId, contentHash: subsetHash, hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ft.evidence@1', collectionContext: run.collectionContext, collectedAtUtc: run.createdAtUtc,
    coverage: { legacy: false, overall: overallState(Object.fromEntries(COVERAGE_DATASETS.map((k) => [k, { state: states[k] }]))), datasets: states, projectsBasis: basis, historyTruncated: false, projectIdentityPresent: true },
  });
  if (!ref.ok) return null;
  return { ref: ref.value, commitState: 'COMMITTED', datasets, subset: subset.value as ComparableSubset, subsetHash };
}

function boundedDrift(d: DriftResult): { [k: string]: JsonValue } {
  return {
    status: d.status, driftHash: d.driftHash, fromSnapshotId: d.fromSnapshotId, toSnapshotId: d.toSnapshotId, summary: { ...d.summary }, itemsTruncated: d.itemsTruncated || d.items.length > MAX_DRIFT_ITEMS_RECORDED,
    items: d.items.slice(0, MAX_DRIFT_ITEMS_RECORDED).map((i) => ({ id: i.id, change: i.change, entity: i.entity, direction: i.direction, projectId: i.projectId })),
    notices: d.notices.slice(0, MAX_DRIFT_ITEMS_RECORDED).map((n) => ({ category: n.category, code: n.code, projectId: n.projectId, dataset: n.dataset })),
    visibility: d.visibility ? { ...d.visibility } : null,
  } as { [k: string]: JsonValue };
}

async function putOnce(kv: KvStore, rec: GovernanceRecord): Promise<'WRITTEN' | 'REPLAY'> {
  try { await kv.set(recordKey('POLICY_EVAL', rec.recordId), rec, { ttl: ttlFor('POLICY_EVAL'), failIfExists: true }); return 'WRITTEN'; } catch (e) { if (!isAlreadyExists(e)) throw e; return 'REPLAY'; }
}

export interface EvaluationResult {
  /** NOT_EVALUATED_READ_TOO_LARGE / NOT_EVALUATED_READ_BUDGET: the evaluation's own reads did not fit into the installation's storage budget; nothing was written, the run itself is unaffected. */
  readonly status: 'EVALUATED' | 'RUN_NOT_COMMITTED' | 'NOT_EVALUATED_READ_TOO_LARGE' | 'NOT_EVALUATED_READ_BUDGET' | 'NOT_EVALUATED_INTEGRITY';
  readonly policyRecord: 'WRITTEN' | 'REPLAY' | null;
  readonly driftRecord: 'WRITTEN' | 'REPLAY' | null;
  readonly drift: 'COMPARED' | 'NOT_COMPARABLE' | 'NO_PREVIOUS_RUN' | null;
  readonly rulesNotEvaluated: number;
  readonly findings: number;
}

/** Evaluate policy and drift for a committed run. `previousRunId` is the previous COMMITTED run of the SAME context (the caller picks it from its own history; a different context is refused here). */
export async function evaluateCommittedRun(i: { kv: KvStore; clock: Clock; runId: string; previousRunId: string | null }): Promise<EvaluationResult> {
  try { return await evaluateCommittedRunCore({ ...i, kv: unitClaimingReads(i.kv, { nowMs: () => i.clock.nowMs(), budget: COLLECTION_POLICY.kvReadBudgetPerMinute, tag: 'evaluation' }) }); }
  catch (e) {
    const none = { policyRecord: null, driftRecord: null, drift: null, rulesNotEvaluated: 0, findings: 0 } as const;
    if (e instanceof StorageReadTooLarge) return { status: 'NOT_EVALUATED_READ_TOO_LARGE', ...none };
    if (e instanceof StorageReadBudgetWait) return { status: 'NOT_EVALUATED_READ_BUDGET', ...none };
    if (e instanceof ChunkIntegrityError) return { status: 'NOT_EVALUATED_INTEGRITY', ...none };   // a piece differs from its manifest: nothing is evaluated or written
    throw e;
  }
}
async function evaluateCommittedRunCore(i: { kv: KvStore; clock: Clock; runId: string; previousRunId: string | null }): Promise<EvaluationResult> {
  const nowIso = new Date(i.clock.nowMs()).toISOString();
  const cur = await descriptorOfRun(i.kv, i.runId, nowIso);
  if (!cur) return { status: 'RUN_NOT_COMMITTED', policyRecord: null, driftRecord: null, drift: null, rulesNotEvaluated: 0, findings: 0 };
  const resolved = await resolveEvaluationPolicy(i.kv);   // R68 E06: the authored policy selected for scheduled evaluation, else the default (reason recorded)
  const risk = assessRisks(resolved.policy, assessmentOf(cur));
  const pol = createGovernanceRecord({
    kind: 'POLICY_EVAL', idempotencyKey: deriveIdempotencyKey('POLICY_EVAL', ['run', i.runId]), createdAtUtc: nowIso, actor: NO_ACTOR,
    payload: { event: 'POLICY_EVALUATION', runId: i.runId, context: cur.ref.collectionContext, policyId: risk.evaluation.policyId, policyVersion: risk.evaluation.policyVersion, policyHash: risk.evaluation.policyHash, policySource: resolved.source, policySelectionSeq: resolved.selectionSeq, policySelectionHash: resolved.selectionHash, policyFallbackReason: resolved.fallbackReason, evaluationHash: risk.evaluation.evaluationHash,
      ruleStatuses: risk.evaluation.results.map((r) => ({ ruleId: r.ruleId, outcome: r.outcome, reason: r.reason })), findings: risk.findings.length, notEvaluated: risk.notEvaluated.length, projectsNotEvaluated: risk.projectsNotEvaluated.length } as never,
  });
  if (!pol.ok) throw new Error(`EVALUATION_RECORD_INVALID:${pol.errors[0]}`);
  const policyRecord = await putOnce(i.kv, pol.value);

  let drift: EvaluationResult['drift'] = 'NO_PREVIOUS_RUN'; let driftRecord: EvaluationResult['driftRecord'] = null;
  if (i.previousRunId !== null && i.previousRunId !== i.runId) {
    const prev = await descriptorOfRun(i.kv, i.previousRunId, nowIso);
    if (prev && prev.ref.collectionContext === cur.ref.collectionContext && authorityOfRef(prev.ref) === authorityOfRef(cur.ref)) {
      const d = computeDrift(prev, cur);
      drift = d.status;
      const rec = createGovernanceRecord({ kind: 'POLICY_EVAL', idempotencyKey: deriveIdempotencyKey('POLICY_EVAL', ['drift', i.runId]), createdAtUtc: nowIso, actor: NO_ACTOR, payload: { event: 'DRIFT', runId: i.runId, previousRunId: i.previousRunId, context: cur.ref.collectionContext, ...boundedDrift(d) } as never });
      if (!rec.ok) throw new Error(`EVALUATION_RECORD_INVALID:${rec.errors[0]}`);
      driftRecord = await putOnce(i.kv, rec.value);
    }
  }
  return { status: 'EVALUATED', policyRecord, driftRecord, drift, rulesNotEvaluated: risk.notEvaluated.length, findings: risk.findings.length };
}

/** Per-dataset coverage records of a committed run, in the shape `collectionStatusView` consumes (state, freshness FRESH as of the read time; the view re-assesses staleness at `nowMs`). */
export async function coverageRecordsOfRun(kv: KvStore, runId: string): Promise<import('../../domain/enterprise/collection/planner').DatasetCoverageRecord[]> {
  const rm = validateRunManifest(await kv.get(runManifestKey(runId)));
  if (!rm.ok) return [];
  const out: import('../../domain/enterprise/collection/planner').DatasetCoverageRecord[] = [];
  for (const d of rm.value.datasets) {
    const m = validateChunkManifest(await kv.get(`ft:gov:v1:manifest:${d.datasetId}`));
    if (!m.ok) continue;
    out.push({ kind: d.datasetKind, state: m.value.coverage.state, freshness: 'FRESH', readAtMs: Date.parse(m.value.createdAtUtc), identity: identityOfSealedDataset(rm.value.collectionContext, d.datasetKind), authority: deriveAuthority({ contextKind: rm.value.collectionContext, identity: identityOfSealedDataset(rm.value.collectionContext, d.datasetKind), adminGateVerified: false })   /* a stored context is not an attestation of the executing principal: deep datasets stay INVOKING_USER_UNVERIFIED until a later slice records one */, firstReadAtMs: firstReadOfBasis(m.value.coverage.basis), basis: m.value.coverage.basis, reason: m.value.coverage.reason, contextKind: rm.value.collectionContext, carriedFromRunId: null, derivedFrom: null });
  }
  return out;
}
