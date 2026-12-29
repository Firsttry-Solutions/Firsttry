/**
 * Evidence pack format 5 (pure; additive over format 4; no I/O, no clock: every timestamp is supplied).
 *
 * Format 4 is kept as it is: every format 4 file keeps its name and meaning (evidence.json with the same fields, the three findings CSVs, coverage.csv,
 * report.pdf, README.txt, verify.mjs, manifest.json). Format 5 ADDS
 *   enterprise.json                       schema firsttry-enterprise/1: run identity, dataset inventory, review scope, policy versions, decisions, approvals,
 *                                         exceptions, remediation, verification outcomes, audit-history excerpt, coverage limitations, integrity metadata
 *   datasets/<kind>/manifest.json         the Lane 1 ChunkManifest of every included dataset, verbatim
 *   datasets/<kind>/chunks/<index4>.json  the chunk texts, verbatim (their SHA-256 is the chunk hash in the manifest)
 * and manifest.json gains enterpriseSchema, enterpriseCanonicalSha256, runContentSha256 and datasets[]. evidence.json differs from format 4 in `schema` only.
 *
 * Source of truth: COMMITTED manifests only. The builder refuses a job that is not COMMITTED (DRAFT, ABANDONED), a manifest set that is not the committed
 * one, an unverified dataset or a missing dataset (Lane 1 verifyManifest + commitJob), and evidence whose per-dataset coverage disagrees with the manifest.
 *
 * Privacy: governance records and audit events carry NO actor in the pack. Actors become pack-local labels ("Actor 1"), assigned in order of first appearance,
 * so a pack cannot be linked to another pack by an install-stable pseudonym (assurance matrix 3.2).
 *
 * What the verifier states: integrity and internal consistency. NOT authorship, NOT authenticity, NOT a regulatory or compliance certification.
 */
import { contentHashOf, canonicalJson, cloneJson, fail, isJsonSafe, parseUtcIso, HEX64, type Validation } from '../canonical';
import { parseActorRef, containsDirectIdentifier, type ActorRef } from '../actorRef';
import { validateGovernanceRecord, verifyLineage, type GovernanceRecord, type RecordKind } from '../governanceRecord';
import { validatePolicyVersion, type PolicyVersion } from '../policyVersion';
import {
  validateChunkManifest, verifyManifest, verifyManifestAsync, commitJob, isPresentableAsCommittedEvidence,
  type AsyncChunkReader, type ChunkManifest, type ChunkReader, type DatasetKind, type JobState, type VerifyResult,
} from '../shardedEvidence';
import type { AuditEvent } from '../sharedContracts';
import { COVERAGE_DATASETS } from '../../../resolvers/coverage';
import { buildPeriodCoverage, type PeriodCoverageInput } from './periodCoverage';
import { computeDrift } from '../drift/driftEngine';
import { HISTORY_LIMITATION_ID, buildHistorySection, type PackRecordRef, type RemediationHistoryInput } from './remediationHistoryExport';
import { PACK_FORMAT, buildCsvFiles, canonicalJson as packCanonicalJson, renderReport, sha256, type PackContext } from '../../../export/evidencePack';
import { buildCoverageManifest, buildCoverageSignatureFile, PACK_FORMAT_VERSION_6, COVERAGE_MANIFEST_PATH, COVERAGE_SIGNATURE_PATH, GENESIS_PREVIOUS_HASH, COMPARISON_NOT_INCLUDED, type PackCoverageInput, type ChainSegmentInput } from './packCoverage';
import { makeDeterministicZip } from '../../../zip/deterministicZip';
import { VERIFIER_SOURCE } from '../../../export/verifierSource.generated';
import type { PdfLine } from '../../../export/simplePdf';

export const PACK_FORMAT_VERSION_5 = 5 as const;
export const EVIDENCE_SCHEMA_V4 = 'firsttry-evidence/4';
export const EVIDENCE_SCHEMA_V5 = 'firsttry-evidence/5';
export const ENTERPRISE_SCHEMA = 'firsttry-enterprise/1';
export const RUN_CONTENT_DOMAIN = 'ft.run-content@1';
export const MAX_RECORDS_PER_LIST = 10_000;
export const MAX_AUDIT_ENTRIES = 10_000;
export const MAX_POLICIES = 500;

/** Files that exist in every format 5 pack (the dataset files are added per included dataset). */
export const BASE_FILES_V5 = Object.freeze(['README.txt', 'coverage.csv', 'enterprise.json', 'evidence.json', 'findings.csv', 'group_project_access.csv', 'manifest.json', 'project_access.csv', 'report.pdf', 'verify.mjs']);
export const datasetManifestPath = (kind: DatasetKind): string => `datasets/${kind}/manifest.json`;
export const datasetChunkPath = (kind: DatasetKind, index: number): string => `datasets/${kind}/chunks/${String(index).padStart(4, '0')}.json`;

export const INTEGRITY_STATEMENT_V6 = 'Integrity and internal consistency, plus a signed coverage manifest whose authenticity depends on an independently obtained key fingerprint. A signature does not prove source completeness, Jira data accuracy, or any regulatory or compliance status.';
export const MANIFEST_NOTE_V6 = 'Signed coverage manifest (see coverage-signature.json). Authenticity requires an independently trusted key fingerprint; completeness of the source collection is not established by the signature.';
export const INTEGRITY_STATEMENT_V6_UNSIGNED = 'Integrity and internal consistency, with a declared-coverage manifest. This pack is unsigned (coverage-signature.json states the reason): it does not prove who produced it, that FirstTry produced it, source completeness, Jira data accuracy, or any regulatory or compliance status.';
export const MANIFEST_NOTE_V6_UNSIGNED = 'Declared-coverage manifest, UNSIGNED (see coverage-signature.json). Verifies integrity and internal consistency only; does not prove origin or source completeness.';
export const INTEGRITY_STATEMENT = 'Integrity and internal consistency only. This pack is unsigned. It does not prove who produced it, that FirstTry produced it, that Jira data is unchanged since collection, or any regulatory or compliance status.';
export const MANIFEST_INTEGRITY_NOTE = 'Unsigned. Verifies integrity and internal consistency only; does not prove origin.';
export const LIMITATION_IDS = Object.freeze({
  INTEGRITY_NOT_AUTHENTICITY: 'INTEGRITY_NOT_AUTHENTICITY',
  RECORD_SET_NOT_PROVEN_COMPLETE: 'RECORD_SET_NOT_PROVEN_COMPLETE',
  CHAIN_NOT_RECOMPUTED_IN_PACK: 'CHAIN_NOT_RECOMPUTED_IN_PACK',
  COVERAGE_NOT_COMPLETE: 'COVERAGE_NOT_COMPLETE',
  AUDIT_EXCERPT_TRUNCATED: 'AUDIT_EXCERPT_TRUNCATED',
  datasetNotComplete: (k: string) => `DATASET_NOT_COMPLETE:${k}`,
  datasetNotIncluded: (k: string) => `DATASET_NOT_INCLUDED:${k}`,
});

export interface ReviewScopeInput { periodStartUtc: string; periodEndUtc: string; campaignRecordIds: readonly string[]; statement: string }
export interface AuditExcerptInput { events: readonly AuditEvent[]; totalInPeriod: number | null; truncated: boolean; periodStartUtc: string; periodEndUtc: string }
export interface ChainLinkInput { chainIndex: number; entryHash: string }
export interface EnterpriseInputs {
  reviewScope: ReviewScopeInput;
  policies: readonly PolicyVersion[];
  decisions: readonly GovernanceRecord[];
  approvals: readonly GovernanceRecord[];
  exceptions: readonly GovernanceRecord[];
  remediation: readonly GovernanceRecord[];
  verifications: readonly GovernanceRecord[];
  audit: AuditExcerptInput;
  chainLink: ChainLinkInput | null;
  /** R76: hash-only chain segment (entries up to the pinned head) so the offline verifier can check predecessor links, sequence, head and count. Optional. */
  chainSegment?: ChainSegmentInput | null;
  /** R75: the authorised remediation-history subset (already reduced to what the CURRENT exporter may see). Absent: the pack carries no remediationHistory section. */
  remediationHistory?: RemediationHistoryInput;
  /** R77 P08: the run history of the review period. Absent: the pack carries no periodCoverage section (and says nothing about cadence). */
  periodCoverage?: PeriodCoverageInput;
  /** R77 D05: the two committed evidence descriptors (older, newer) whose drift the pack carries WITH its result, so the offline verifier can recompute it. Absent: no driftEvidence section (bytes as before). */
  driftEvidence?: { readonly older: unknown; readonly newer: unknown };
}
export interface PackV5Input {
  ctx: PackContext;
  /** Format 4 evidence document (buildEvidenceDocument output). Only `schema` is changed; coverage must agree with every dataset manifest. */
  evidence: any;
  job: JobState;
  manifests: readonly unknown[];
  enterprise: EnterpriseInputs;
  /** R76 format 6: when present the pack carries the signed coverage manifest (built from THIS final, filtered content). Absent: a format 5 (unsigned) pack. */
  coverage?: PackCoverageInput;
  /** R77 P12: list the decisions and sign-offs in report.pdf. Default false (existing packs stay byte-identical). */
  listDecisionsInReport?: boolean;
}

export interface ChunkFilePlan { path: string; datasetId: string; kind: DatasetKind; index: number; bytes: number; sha256: string }
export interface PackV5Plan {
  /** Every file except the chunk files (those are read, verified and added at assembly). Includes manifest.json and verify.mjs. */
  files: Record<string, Buffer>;
  chunkFiles: ChunkFilePlan[];
  manifest: any;
  evidenceHash: string;
  enterpriseHash: string;
  runContentHash: string;
  datasetManifests: ChunkManifest[];
}

const RECORD_LISTS: ReadonlyArray<{ field: 'decisions' | 'approvals' | 'exceptions' | 'remediation' | 'verifications'; out: string; kind: RecordKind }> = [
  { field: 'decisions', out: 'decisions', kind: 'DECISION' },
  { field: 'approvals', out: 'approvals', kind: 'APPROVAL' },
  { field: 'exceptions', out: 'exceptions', kind: 'EXCEPTION' },
  { field: 'remediation', out: 'remediation', kind: 'REMEDIATION' },
  { field: 'verifications', out: 'verificationOutcomes', kind: 'VERIFICATION' },
];

/** The hash of a run's content: the ordered dataset hashes only (no timestamps, no job id), so equal content gives an equal hash. */
export const runContentHashOf = (datasets: ReadonlyArray<{ kind: string; datasetHash: string }>): string =>
  contentHashOf({ kind: RUN_CONTENT_DOMAIN, datasets: [...datasets].map(d => ({ kind: d.kind, datasetHash: d.datasetHash })).sort((a, b) => (a.kind < b.kind ? -1 : 1)) });

// ---- gate: only COMMITTED, verified manifest sets that hold every expected dataset -------------------------------------------------------------------------------------------

function structuralGate(input: PackV5Input): { errors: string[]; manifests: ChunkManifest[] } {
  const errors: string[] = []; const manifests: ChunkManifest[] = [];
  const job = input.job;
  if (!job || typeof job !== 'object') return { errors: ['JOB_MISSING'], manifests };
  if (job.state !== 'COMMITTED') errors.push(`JOB_NOT_COMMITTED:${String(job.state)}`);
  else if (!isPresentableAsCommittedEvidence(job)) errors.push('JOB_NOT_PRESENTABLE_AS_COMMITTED_EVIDENCE');
  if (!Array.isArray(input.manifests)) errors.push('MANIFESTS_MISSING');
  const byKind = new Map<DatasetKind, ChunkManifest>();
  for (const raw of Array.isArray(input.manifests) ? input.manifests : []) {
    const v = validateChunkManifest(raw);
    if (!v.ok) { errors.push('MANIFEST_INVALID'); continue; }
    const m = v.value;
    if (m.jobId !== job.jobId) errors.push(`MANIFEST_JOB_MISMATCH:${m.dataset.datasetKind}`);
    if (byKind.has(m.dataset.datasetKind)) { errors.push(`DUPLICATE_DATASET_MANIFEST:${m.dataset.datasetKind}`); continue; }
    byKind.set(m.dataset.datasetKind, m); manifests.push(m);
  }
  for (const k of job.expectedDatasets ?? []) if (!byKind.has(k)) errors.push(`DATASET_MISSING:${k}`);
  for (const k of byKind.keys()) if (!(job.expectedDatasets ?? []).includes(k)) errors.push(`DATASET_NOT_EXPECTED:${k}`);
  for (const c of job.committedManifests ?? []) if (byKind.get(c.datasetKind)?.manifestHash !== c.manifestHash) errors.push(`MANIFEST_NOT_THE_COMMITTED_ONE:${c.datasetKind}`);
  if (manifests.length === 0) errors.push('NO_DATASETS');
  // Evidence: format 4 document whose coverage agrees with the committed manifests.
  const ev = input.evidence;
  const cov = ev?.collection?.coverage;
  if (!ev || ev.schema !== EVIDENCE_SCHEMA_V4) errors.push('EVIDENCE_NOT_A_FORMAT_4_DOCUMENT');
  else if (!cov || typeof cov !== 'object') errors.push('EVIDENCE_COVERAGE_MISSING');
  else if (cov.legacy === true) errors.push('LEGACY_EVIDENCE_CANNOT_ACCOMPANY_COMMITTED_DATASETS');
  else for (const m of manifests) if (cov[m.dataset.datasetKind]?.state !== m.coverage.state) errors.push(`COVERAGE_MISMATCH:${m.dataset.datasetKind}`);
  return { errors: [...new Set(errors)].sort(), manifests };
}

/** Full gate with chunk verification results (one per manifest, same order as the validated manifests). Also re-runs the Lane 1 commit decision. */
function verifiedGate(input: PackV5Input, manifests: ChunkManifest[], results: VerifyResult[]): string[] {
  const errors: string[] = [];
  manifests.forEach((m, i) => { const r = results[i]; if (!r || r.manifestHash !== m.manifestHash || r.status !== 'VERIFIED') errors.push(`DATASET_NOT_VERIFIED:${m.dataset.datasetKind}:${r?.status ?? 'NO_RESULT'}`); });
  if (errors.length === 0) {
    const redo = commitJob({ ...input.job, state: 'DRAFT' } as JobState, manifests, results, input.job.decidedAtUtc as string);
    if (!redo.ok) errors.push(...redo.errors);
  }
  return [...new Set(errors)].sort();
}

// ---- enterprise section ------------------------------------------------------------------------------------------------------------------------------

type LabelOf = (actor: ActorRef) => string | null;
function makeLabeler(): { labelOf: LabelOf; count: () => number } {
  const map = new Map<string, string>();
  return {
    labelOf: (a) => { if (a.kind !== 'PSEUDONYM') return null; if (!map.has(a.ref)) map.set(a.ref, `Actor ${map.size + 1}`); return map.get(a.ref) as string; },
    count: () => map.size,
  };
}
const byTime = <T>(time: (x: T) => string, id: (x: T) => string) => (a: T, b: T) => (time(a) < time(b) ? -1 : time(a) > time(b) ? 1 : id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0);

function exportRecords(list: readonly GovernanceRecord[], kind: RecordKind, name: string, labelOf: LabelOf, errors: string[]): unknown[] {
  if (!Array.isArray(list)) { errors.push(`RECORD_LIST_INVALID:${name}`); return []; }
  if (list.length > MAX_RECORDS_PER_LIST) { errors.push(`TOO_MANY_RECORDS:${name}`); return []; }
  const valid: GovernanceRecord[] = [];
  for (const r of list) {
    const v = validateGovernanceRecord(r);
    if (!v.ok) { errors.push(`RECORD_INVALID:${name}`); continue; }
    if (v.value.kind !== kind) { errors.push(`RECORD_KIND_MISMATCH:${name}`); continue; }
    valid.push(v.value);
  }
  const lineage = verifyLineage(valid);
  if (!lineage.ok) errors.push(`LINEAGE_INVALID:${name}`);
  return [...valid].sort(byTime(r => r.createdAtUtc, r => r.recordId)).map(r => ({
    schemaVersion: r.schemaVersion, kind: r.kind, recordId: r.recordId, idempotencyKey: r.idempotencyKey, createdAtUtc: r.createdAtUtc, supersedes: r.supersedes,
    payload: cloneJson(r.payload), contentHash: r.contentHash, actorLabel: labelOf(r.actor),
  }));
}

const AUDIT_OUTCOMES = ['ALLOWED', 'DENIED', 'FAILED'];
function exportAudit(a: AuditExcerptInput, labelOf: LabelOf, errors: string[]): unknown {
  if (!a || !Array.isArray(a.events)) { errors.push('AUDIT_EXCERPT_INVALID'); return null; }
  if (a.events.length > MAX_AUDIT_ENTRIES) { errors.push('TOO_MANY_AUDIT_ENTRIES'); return null; }
  if (parseUtcIso(a.periodStartUtc) === null || parseUtcIso(a.periodEndUtc) === null || (parseUtcIso(a.periodStartUtc) as number) > (parseUtcIso(a.periodEndUtc) as number)) errors.push('AUDIT_PERIOD_INVALID');
  if (a.totalInPeriod !== null && (!Number.isInteger(a.totalInPeriod) || a.totalInPeriod < a.events.length)) errors.push('AUDIT_TOTAL_INVALID');
  const ids = new Set<string>(); const entries: Array<Record<string, unknown>> = [];
  const sorted = [...a.events].sort(byTime(e => String(e?.occurredAtUtc), e => String(e?.eventId)));
  for (const e of sorted) {
    const actor = parseActorRef(e?.actor);
    const text = JSON.stringify([e?.eventId, e?.kind, e?.subjectRef, e?.reasonCode]);
    if (!e || typeof e.eventId !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(e.eventId) || ids.has(e.eventId) || parseUtcIso(e.occurredAtUtc) === null || typeof e.kind !== 'string' || !/^[A-Z0-9_.:-]{1,64}$/.test(e.kind)
      || !actor.ok || !AUDIT_OUTCOMES.includes(e.outcome) || containsDirectIdentifier(text) || (e.evidenceContentHash !== null && !HEX64.test(String(e.evidenceContentHash)))
      || (e.capability !== null && typeof e.capability !== 'string') || (e.subjectRef !== null && typeof e.subjectRef !== 'string') || (e.reasonCode !== null && typeof e.reasonCode !== 'string')) { errors.push('AUDIT_EVENT_INVALID'); continue; }
    ids.add(e.eventId);
    entries.push({ eventId: e.eventId, occurredAtUtc: e.occurredAtUtc, kind: e.kind, actorLabel: labelOf((actor as { ok: true; value: ActorRef }).value), capability: e.capability, outcome: e.outcome, subjectRef: e.subjectRef, evidenceContentHash: e.evidenceContentHash, reasonCode: e.reasonCode });
  }
  const truncated = a.truncated === true || (a.totalInPeriod !== null && a.totalInPeriod > entries.length);
  return { periodStartUtc: a.periodStartUtc, periodEndUtc: a.periodEndUtc, includedCount: entries.length, totalInPeriod: a.totalInPeriod, truncated, entries, entriesSha256: contentHashOf(entries) };
}

function exportPolicies(list: readonly PolicyVersion[], errors: string[]): unknown[] {
  if (!Array.isArray(list) || list.length > MAX_POLICIES) { errors.push('POLICY_LIST_INVALID'); return []; }
  const seen = new Set<string>(); const out: PolicyVersion[] = [];
  for (const p of list) {
    const v = validatePolicyVersion(p);
    if (!v.ok) { errors.push('POLICY_INVALID'); continue; }
    const k = `${v.value.policyId}@${v.value.version}`;
    if (seen.has(k)) { errors.push('POLICY_DUPLICATE_VERSION'); continue; }
    seen.add(k); out.push(v.value);
  }
  for (const p of out) if (p.previous) { const prev = out.find(q => q.policyId === p.policyId && q.version === (p.previous as { version: number }).version); if (prev && prev.contentHash !== (p.previous as { contentHash: string }).contentHash) errors.push('POLICY_PREVIOUS_HASH_MISMATCH'); }
  return out.sort((a, b) => (a.policyId < b.policyId ? -1 : a.policyId > b.policyId ? 1 : a.version - b.version)).map(p => cloneJson(p));
}

/** Limitations that MUST be present, derived from the evidence itself. The verifier recomputes this set; a pack that omits one fails verification. */
export function requiredLimitationIds(datasets: ReadonlyArray<{ kind: string; coverageState: string }>, auditTruncated: boolean, historyIncluded = false): string[] {
  const ids: string[] = [LIMITATION_IDS.INTEGRITY_NOT_AUTHENTICITY, LIMITATION_IDS.RECORD_SET_NOT_PROVEN_COMPLETE, LIMITATION_IDS.CHAIN_NOT_RECOMPUTED_IN_PACK];
  const included = new Set(datasets.map(d => d.kind));
  for (const d of datasets) if (d.coverageState !== 'COMPLETE') ids.push(LIMITATION_IDS.datasetNotComplete(d.kind));
  if (datasets.some(d => d.coverageState !== 'COMPLETE')) ids.push(LIMITATION_IDS.COVERAGE_NOT_COMPLETE);
  for (const k of COVERAGE_DATASETS) if (!included.has(k)) ids.push(LIMITATION_IDS.datasetNotIncluded(k));
  if (auditTruncated) ids.push(LIMITATION_IDS.AUDIT_EXCERPT_TRUNCATED);
  if (historyIncluded) ids.push(HISTORY_LIMITATION_ID);
  return [...new Set(ids)].sort();
}

function limitationText(id: string, ms: ChunkManifest[]): string {
  if (id === LIMITATION_IDS.INTEGRITY_NOT_AUTHENTICITY) return INTEGRITY_STATEMENT;
  if (id === LIMITATION_IDS.RECORD_SET_NOT_PROVEN_COMPLETE) return 'Decisions, approvals, exceptions, remediation and verification records are the records the app supplied at export time. The pack does not prove that no other records exist.';
  if (id === LIMITATION_IDS.CHAIN_NOT_RECOMPUTED_IN_PACK) return 'Hash-chain links are not recomputed from this pack. A chain link, when present, is compared with the run content hash only.';
  if (id === LIMITATION_IDS.COVERAGE_NOT_COMPLETE) return 'Coverage is not complete for at least one dataset. Absence of findings or records says nothing about the parts that were not read.';
  if (id === HISTORY_LIMITATION_ID) return 'The remediation history in this pack is a REDACTED_SUBSET limited to what the exporter was authorised to see at export time. Omitted, expired, deleted, unavailable and pending records are counted by type, not shown. Jira issue identifiers are pseudonymous references unless the exporter was individually authorised to read the issue.';
  if (id === LIMITATION_IDS.AUDIT_EXCERPT_TRUNCATED) return 'The audit history in this pack is an excerpt: more events exist in the period than are included.';
  if (id.startsWith('DATASET_NOT_COMPLETE:')) { const m = ms.find(x => x.dataset.datasetKind === id.split(':')[1]); return `Dataset ${id.split(':')[1]} has coverage state ${m?.coverage.state ?? 'UNKNOWN'}${m?.coverage.reason ? ` (${m.coverage.reason})` : ''}: parts of it were not read or could not be confirmed as read.`; }
  if (id.startsWith('DATASET_NOT_INCLUDED:')) return `Dataset ${id.split(':')[1]} is not part of this pack. Nothing is stated about it.`;
  return id;
}

/** Records of the pack's own decision / remediation / verification lists that belong to one review item (the corrective decisions and verified corrections the history section points to). */
function packRefsOf(exported: Record<string, unknown[]>, reviewItemId: string): PackRecordRef[] {
  const out: PackRecordRef[] = [];
  for (const list of ['decisions', 'remediation', 'verificationOutcomes'] as const) for (const r of exported[list] as any[]) if (r?.payload?.reviewItemId === reviewItemId) out.push({ list, recordId: r.recordId, contentHash: r.contentHash });
  return out;
}

export function buildEnterpriseSection(input: PackV5Input, manifests: ChunkManifest[]): Validation<any> {
  const errors: string[] = [];
  const e = input.enterprise;
  if (!e || typeof e !== 'object') return fail('ENTERPRISE_INPUT_MISSING');
  const { labelOf, count } = makeLabeler();
  // Actor labels are assigned over the union of all records and events in time order so the numbering does not depend on list order.
  const lists = RECORD_LISTS.map(l => ({ l, items: Array.isArray(e[l.field]) ? (e[l.field] as readonly GovernanceRecord[]) : [] }));
  const exported: Record<string, unknown[]> = {};
  const preOrder: Array<{ t: string; id: string; actor: ActorRef | null }> = [];
  for (const { items } of lists) for (const r of items) { const v = validateGovernanceRecord(r); if (v.ok) preOrder.push({ t: v.value.createdAtUtc, id: v.value.recordId, actor: v.value.actor }); }
  for (const it of e.remediationHistory?.items ?? []) for (const ev of it.events) preOrder.push({ t: ev.atUtc, id: `${it.reviewItemId}:${ev.sequence}`, actor: ev.actor });
  for (const ev of Array.isArray(e.audit?.events) ? e.audit.events : []) { const a = parseActorRef(ev?.actor); if (a.ok) preOrder.push({ t: String(ev.occurredAtUtc), id: String(ev.eventId), actor: a.value }); }
  for (const p of preOrder.sort(byTime(x => x.t, x => x.id))) if (p.actor) labelOf(p.actor);
  for (const { l, items } of lists) exported[l.out] = exportRecords(items, l.kind, l.out, labelOf, errors);
  const policies = exportPolicies(e.policies, errors);
  const audit = exportAudit(e.audit, labelOf, errors) as { truncated: boolean } | null;
  const rs = e.reviewScope;
  const kinds = manifests.map(m => m.dataset.datasetKind).sort();
  if (!rs || parseUtcIso(rs.periodStartUtc) === null || parseUtcIso(rs.periodEndUtc) === null || (parseUtcIso(rs.periodStartUtc) as number) > (parseUtcIso(rs.periodEndUtc) as number)) errors.push('REVIEW_SCOPE_PERIOD_INVALID');
  if (!rs || typeof rs.statement !== 'string' || rs.statement.trim() === '' || rs.statement.length > 500 || containsDirectIdentifier(rs.statement)) errors.push('REVIEW_SCOPE_STATEMENT_INVALID');
  if (!rs || !Array.isArray(rs.campaignRecordIds) || rs.campaignRecordIds.length > 1000 || !rs.campaignRecordIds.every(x => /^cmp_[0-9a-f]{32}$/.test(x))) errors.push('REVIEW_SCOPE_CAMPAIGNS_INVALID');
  if (e.chainLink !== null && (!e.chainLink || !Number.isInteger(e.chainLink.chainIndex) || e.chainLink.chainIndex < 0 || !HEX64.test(String(e.chainLink.entryHash)))) errors.push('CHAIN_LINK_INVALID');
  const seg = e.chainSegment ?? null;
  if (seg !== null) {
    const ok = !!seg && Array.isArray(seg.entries) && seg.entries.length >= 1 && seg.entries.length <= 1000 && Number.isInteger(seg.declaredHeadIndex) && HEX64.test(String(seg.declaredHeadHash)) && Number.isInteger(seg.declaredCount) && typeof seg.startsAtGenesis === 'boolean'
      && seg.entries.every((x) => x && Number.isInteger(x.chainIndex) && x.chainIndex >= 0 && HEX64.test(String(x.previousHash)) && HEX64.test(String(x.snapshotHash)) && HEX64.test(String(x.chainHash)));
    if (!ok) errors.push('CHAIN_SEGMENT_INVALID');
  }
  if (errors.length > 0) return fail(...[...new Set(errors)].sort());

  const datasets = manifests.map(m => ({
    kind: m.dataset.datasetKind, datasetId: m.dataset.datasetId, schemaVersion: m.dataset.schemaVersion, manifestPath: datasetManifestPath(m.dataset.datasetKind), manifestHash: m.manifestHash, datasetHash: m.datasetHash,
    chunkCount: m.chunkCount, totalCount: m.totalCount, totalBytes: m.totalBytes, coverage: cloneJson(m.coverage),
  })).sort((a, b) => (a.kind < b.kind ? -1 : 1));
  const ids = requiredLimitationIds(datasets.map(d => ({ kind: d.kind, coverageState: d.coverage.state })), !!audit?.truncated, !!e.remediationHistory);
  const history = e.remediationHistory ? buildHistorySection(e.remediationHistory, labelOf, (itemId) => packRefsOf(exported, itemId)) : null;
  const pcov = e.periodCoverage ? buildPeriodCoverage(e.periodCoverage) : null;
  if (pcov && !pcov.ok) return fail(...pcov.errors);
  // D05: the result is computed here from the two descriptors (never supplied), and an invalid descriptor is refused rather than carried as a claim.
  let driftEvidence: { older: unknown; newer: unknown; result: unknown } | null = null;
  if (e.driftEvidence) {
    const r = computeDrift(e.driftEvidence.older, e.driftEvidence.newer);
    if (r.notices.some((n) => /_DESCRIPTOR_INVALID/.test(n.code))) return fail('DRIFT_EVIDENCE_DESCRIPTOR_INVALID');
    driftEvidence = { older: cloneJson(e.driftEvidence.older), newer: cloneJson(e.driftEvidence.newer), result: cloneJson(r) };
  }
  const first = manifests[0];
  const section = {
    schema: ENTERPRISE_SCHEMA,
    run: { jobId: input.job.jobId, collectionContext: first.collectionContext, snapshotId: String(input.evidence?.collection?.snapshotId ?? ''), committedAtUtc: input.job.decidedAtUtc, contentHash: runContentHashOf(datasets) },
    evidenceCanonicalSha256: packCanonicalHashOf(input.evidence),
    datasets,
    reviewScope: { periodStartUtc: rs.periodStartUtc, periodEndUtc: rs.periodEndUtc, datasetKinds: kinds, campaignRecordIds: [...rs.campaignRecordIds].sort(), statement: rs.statement },
    policyVersions: policies,
    decisions: exported.decisions, approvals: exported.approvals, exceptions: exported.exceptions, remediation: exported.remediation, verificationOutcomes: exported.verificationOutcomes,
    ...(history ? { remediationHistory: history } : {}),
    ...(pcov && pcov.ok ? { periodCoverage: pcov.value } : {}),
    ...(driftEvidence ? { driftEvidence } : {}),
    auditExcerpt: audit,
    coverageLimitations: ids.map(id => ({ id, text: limitationText(id, manifests) })),
    chainLink: e.chainLink === null ? null : { chainIndex: e.chainLink.chainIndex, entryHash: e.chainLink.entryHash, runContentSha256: runContentHashOf(datasets) },
    ...(e.chainSegment ? { chainSegment: { entries: e.chainSegment.entries.map((x) => ({ chainIndex: x.chainIndex, previousHash: x.previousHash, snapshotHash: x.snapshotHash, chainHash: x.chainHash, ...(x.snapshotPayload !== undefined ? { snapshotPayload: cloneJson(x.snapshotPayload) } : {}) })), declaredHeadIndex: e.chainSegment.declaredHeadIndex, declaredHeadHash: e.chainSegment.declaredHeadHash, declaredCount: e.chainSegment.declaredCount, startsAtGenesis: e.chainSegment.startsAtGenesis, genesisPreviousHash: GENESIS_PREVIOUS_HASH } } : {}),
    actorLabelCount: count(),
    integrity: { authorship: 'NOT_ATTESTED', claims: 'INTEGRITY_AND_INTERNAL_CONSISTENCY_ONLY', hashAlgorithm: 'SHA-256', canonicalisation: 'JSON, object keys sorted, no whitespace', statement: input.coverage ? (input.coverage.sign ? INTEGRITY_STATEMENT_V6 : INTEGRITY_STATEMENT_V6_UNSIGNED) : INTEGRITY_STATEMENT },
  };
  if (!isJsonSafe(section)) return fail('ENTERPRISE_SECTION_NOT_JSON_SAFE');
  return { ok: true, value: section };
}

/** The evidence document hash exactly as format 4 computes it, for the document as it will be stored (schema 5). */
const packCanonicalHashOf = (evidenceV5: any): string => sha256(packCanonicalJson({ ...evidenceV5, schema: EVIDENCE_SCHEMA_V5 }));

// ---- README and report ------------------------------------------------------------------------------------------------------------------------------------

export const READMEV6_ADDENDUM = [
  'Format 6 adds coverage-manifest.json (every declared section PRESENT/ABSENT/UNKNOWN with count and digest, scope, pinned ledger heads, pending counts) and coverage-signature.json (Ed25519, purpose pack-coverage-v1).',
  'The verifier reports separately: FILE_INTEGRITY, CHAIN_INTEGRITY, AUTHENTICITY, DECLARED_COVERAGE, SOURCE_COMPLETENESS (always NOT_ESTABLISHED_BY_SIGNATURE), ATTRIBUTION, FRESHNESS.',
  'AUTHENTICITY is UNVERIFIED_KEY_PROVENANCE unless you supply a key fingerprint you obtained independently of this pack (--trusted-key-fingerprint). The key embedded in this pack proves nothing about who issued it.',
  'A signature does not prove that every source record was collected.',
  ''].join('\n');

/** Format 6 WITHOUT a signature (signing off or unavailable): says plainly that nothing is signed and what the declared coverage is (and is not). */
export const READMEV6_ADDENDUM_UNSIGNED = [
  'Format 6 adds coverage-manifest.json (every declared section PRESENT/ABSENT/UNKNOWN with count and digest, scope, pinned ledger heads, pending counts) and coverage-signature.json, which for THIS pack states UNSIGNED and the reason.',
  'This pack carries no signature. The verifier reports AUTHENTICITY as NOT_SIGNED: nothing here proves who produced the pack. Integrity and internal consistency are checked; a file edit that contradicts the manifests is detected, but a deliberate rewrite that recomputes every digest and rewrites the manifests consistently is not.',
  'DECLARED_COVERAGE checks that the pack matches what it declares; SOURCE_COMPLETENESS is always NOT_ESTABLISHED_BY_SIGNATURE (there is no signature, and a signature would not establish it either).',
  ''].join('\n');

export function readmeTextV5(): string {
  return [
    'FirstTry Evidence Pack (format firsttry-evidence-pack/5)',
    '',
    'Format 5 adds to format 4: enterprise.json, datasets/<dataset>/manifest.json and datasets/<dataset>/chunks/<index>.json. Every format 4 file keeps its name and meaning.',
    'Read coverage.csv and the coverage limitations in enterprise.json together with the findings: an empty findings file says nothing about datasets whose coverage is not COMPLETE.',
    'To verify offline (Node 18 or newer, no installation): node verify.mjs <path-to-this-zip>      (add --json for the machine-readable result)',
    'Expected result: INTEGRITY_VERIFIED (exit code 0), followed by the list of verified fields and the list of not verified fields. Any other result means the pack is damaged, incomplete or modified.',
    'Use a copy of verify.mjs that you obtained independently of the pack when the pack itself is not trusted: the copy inside the pack is hash-listed like any other file and cannot vouch for itself.',
    '',
    'What verification proves: integrity and internal consistency of the verified fields below. It does NOT prove who created the pack (authorship), that FirstTry produced it, or that the Jira data was unchanged after collection. It is not a compliance certification and says nothing about any regulatory status. This pack is unsigned.',
    '',
    'Verified fields (each is recomputed from the files in the pack by node verify.mjs):',
    '  ARCHIVE_STRUCTURE              ZIP container, entry names and limits, CRC-32 and sizes, no overlapping, encrypted, zip64 or unsupported-method entries',
    '  FILE_SET_AND_HASHES            exact file set; size and SHA-256 of every file listed in manifest.json',
    '  EVIDENCE_SCHEMA_AND_HASH       evidence.json shape, totals and canonical hash',
    '  REPORT_BINDING                 report.pdf states the evidence hash and the account and project figures (only those statements)',
    '  CSV_REGENERATION               the three findings CSV files regenerated from evidence.json, byte for byte',
    '  COVERAGE_CONSISTENCY           coverage.csv regenerated; overall state is the least favourable dataset state; incomplete coverage is disclosed',
    '  ENTERPRISE_SECTION_HASH        enterprise.json hash; integrity metadata claims integrity only',
    '  DATASET_HASHES                 every chunk hash, dataset hash and dataset manifest hash, counts and sizes',
    '  RUN_CONTENT_HASH               run content hash from the dataset hashes',
    '  RECORD_HASHES_AND_LINEAGE      record ids, content hashes, ordering and supersedes pointers (no forks, duplicates or time regression)',
    '  SIGNOFF_REFERENCES             every approval target {kind, recordId, contentHash} exists in the pack decisions with the same content hash',
    '  LEDGER_REFERENCES              exception, remediation and verification references resolve to records in the pack with matching hashes',
    '  LEDGER_SEQUENCE_CONTINUITY     per review item: sequence numbers 1..k without gaps or duplicates, one root, no loops, no pointer into another item',
    '  POLICY_VERSION_HASHES          policy version hashes and previous-version links',
    '  AUDIT_EXCERPT_DIGEST           audit excerpt count, digest and order; truncation is marked',
    '  REQUIRED_LIMITATIONS_PRESENT   the coverage limitations the evidence requires are present',
    '  REMEDIATION_HISTORY_SUBSET     only when the pack carries remediationHistory: it declares itself a redacted subset; its digest, typed gap counts, counts, order and pack references are recomputed; no restricted field or undeclared issue id',
    '  CHAIN_ENTRY_RECOMPUTED         only when the pack records the chain anchor entry; reported otherwise as ANCHOR_NOT_IN_PACK or CHAIN_NOT_RECOMPUTED_IN_PACK',
    '',
    'Not verified fields (not recomputed; nothing is claimed for them):',
    '  AUTHORSHIP_AND_ORIGIN          who created the pack; nobody is attested; for format 6 packs the AUTHENTICITY line of the verifier output states exactly what the coverage signature establishes',
    '  JIRA_STATE                     that the evidence matches the Jira site, including the coverage states as recorded by the producer',
    '  VERIFIER_SELF                  the verify.mjs inside the pack',
    '  REPORT_AND_README_TEXT         report.pdf beyond the bound statements, and this README, are hash-listed only',
    '  REGULATORY_STATUS              any regulatory, compliance or audit status',
    '  RECORD_SET_COMPLETENESS        that every record that exists is in the pack (a sequence gap or a dangling pointer shows some omissions, not all)',
    '  ACTOR_IDENTITY_AND_ENTITLEMENT actors are pack-local labels; separation flags are product flags checked only for consistency with the labels',
    '  RECORD_PAYLOAD_SEMANTICS       payload fields beyond the references and sequences above (fingerprints, evidence references, justification text)',
    '  POLICY_RULE_EVALUATION         only policy version hashes and links are recomputed',
    '  AUDIT_EXCERPT_COMPLETENESS_AND_ORIGIN  that the excerpt holds every audit event, or matches the application audit log',
    '  REMEDIATION_HISTORY_COMPLETENESS  only when the pack carries remediationHistory: that it shows every remediation event that exists (it is a subset limited by the exporter authority; omissions are only counted)',
    '  DATASET_CONTENT_ACCURACY       that dataset items are what Jira held; only hashes, counts and sizes are recomputed',
    '  CHAIN_LINK_ENTRY, CHAIN_HISTORY  the chain link is compared with the run content hash; entries before the linked one are never in the pack',
    '  DRIFT                          NOT_RECOMPUTABLE (NO_DRIFT_RESULT_IN_PACK, DRIFT_DESCRIPTOR_NOT_IN_PACK or DRIFT_ENGINE_NOT_EMBEDDED); never reported as verified',
    '  CAMPAIGN_SIGNOFF_TARGET_CONTENT  listed when a campaign sign-off is present: the campaign record is not in the pack',
    '',
    'The verifier refuses, with these named codes, archives that are damaged or hostile: TOO_MANY_ENTRIES (more than 5100 entries), ENTRY_TOO_LARGE (an entry above 256 MiB), ARCHIVE_TOO_LARGE (declared sizes above 1.5 GiB), ENTRY_EXPANDS_BEYOND_DECLARED_SIZE, UNSAFE_PATH (absolute path, drive letter, backslash, NUL or control character, "." or ".." segment, empty segment, directory entry, invalid UTF-8, name over 255 bytes), DUPLICATE_ENTRY and DUPLICATE_ENTRY_CASE_INSENSITIVE, ENTRY_OVERLAP, ENTRY_OUT_OF_RANGE, ENCRYPTED_ENTRY, ZIP64_UNSUPPORTED, ZIP_MULTIDISK_UNSUPPORTED, UNSUPPORTED_COMPRESSION_METHOD, ZIP_CORRUPT, ZIP_CRC_MISMATCH, ZIP_UNREADABLE.',
    'Actors are shown as pack-local labels (Actor 1, Actor 2). No account names, e-mail addresses or account identifiers are included.',
    '',
  ].join('\n');
}

export const REPORT_LISTED_RECORDS_MAX = 25;
/** R77 P12: decisions and sign-offs in the human-readable report: identifiers, times and pack-local actor labels only (no free text, no account identifiers), capped; the full records are in enterprise.json. */
export function decisionSignoffLines(section: { decisions: any[]; approvals: any[] }): PdfLine[] {
  const L: PdfLine[] = [{ text: 'Decisions and sign-offs', bold: true, size: 12, gap: 10 }];
  const one = (title: string, list: any[]): void => {
    L.push({ text: `${title}: ${list.length} in this pack${list.length > REPORT_LISTED_RECORDS_MAX ? ` (first ${REPORT_LISTED_RECORDS_MAX} listed; all are in enterprise.json)` : ''}`, bold: true, gap: 4 });
    if (list.length === 0) L.push({ text: '- none in this pack. Absence here does not show that none exist: the record set is not verified as complete.' });
    for (const r of list.slice(0, REPORT_LISTED_RECORDS_MAX)) L.push({ text: `- ${r.recordId} at ${r.createdAtUtc} by ${r.actorLabel}, content hash ${String(r.contentHash).slice(0, 12)}${r.supersedes ? ', supersedes an earlier record' : ''}` });
  };
  one('Decisions', section.decisions); one('Sign-offs (approvals)', section.approvals);
  L.push({ text: 'A sign-off here is a recorded approval of a decision in this pack. It is not a regulatory or compliance certification, and the pack does not show who the actors are beyond pack-local labels.' });
  return L;
}

function reportExtra(section: any, enterpriseHash: string, listDecisions: boolean, comparisonNotIncluded: boolean): PdfLine[] {
  const L: PdfLine[] = [];
  L.push({ text: 'Enterprise section (format 5)', bold: true, size: 12, gap: 12 });
  L.push({ text: `Enterprise section hash (SHA-256 of enterprise.json canonical form): ${enterpriseHash}` });
  L.push({ text: `Run content hash: ${section.run.contentHash}` });
  L.push({ text: `Review scope: ${section.reviewScope.periodStartUtc} to ${section.reviewScope.periodEndUtc}. ${section.reviewScope.statement}` });
  for (const d of section.datasets) L.push({ text: `Dataset ${d.kind}: coverage ${d.coverage.state}, ${d.totalCount} records in ${d.chunkCount} chunk(s)` });
  L.push({ text: `Records included: ${section.decisions.length} decisions, ${section.approvals.length} approvals, ${section.exceptions.length} exceptions, ${section.remediation.length} remediation records, ${section.verificationOutcomes.length} verification outcomes, ${section.policyVersions.length} policy versions, ${section.auditExcerpt.includedCount} audit events.` });
  if (section.periodCoverage) L.push({ text: `Period coverage: ${section.periodCoverage.statement}` });
  if (listDecisions) L.push(...decisionSignoffLines(section));   // opt-in: the default report stays byte-identical to existing format 5 packs (pinned)
  if (comparisonNotIncluded) L.push({ text: COMPARISON_NOT_INCLUDED, bold: true, gap: 6 });   // only when the comparison was chosen and left out: every other report stays byte-identical
  L.push({ text: 'Coverage limitations', bold: true, gap: 6 });
  for (const l of section.coverageLimitations) L.push({ text: `- ${l.text}` });
  return L;
}

// ---- plan, assemble, build ---------------------------------------------------------------------------------------------------------------------------

function planFromGate(input: PackV5Input, manifests: ChunkManifest[]): Validation<PackV5Plan> {
  const sec = buildEnterpriseSection(input, manifests);
  if (!sec.ok) return fail(...sec.errors);
  const evidence = { ...input.evidence, schema: EVIDENCE_SCHEMA_V5 };
  const evidenceHash = sha256(packCanonicalJson(evidence));
  const section = sec.value;
  const enterpriseHash = sha256(packCanonicalJson(section));
  const notIncluded = input.coverage?.overrides?.driftEvidence?.reason === COMPARISON_NOT_INCLUDED;
  const body: Record<string, Buffer> = {
    'README.txt': Buffer.from((input.coverage ? (input.coverage.sign ? readmeTextV5().replace('This pack is unsigned.', 'See the format 6 addendum at the end for signing.') + '\n' + READMEV6_ADDENDUM : readmeTextV5() + '\n' + READMEV6_ADDENDUM_UNSIGNED) : readmeTextV5()) + (notIncluded ? `\n${COMPARISON_NOT_INCLUDED}\n` : ''), 'utf8'),
    'evidence.json': Buffer.from(JSON.stringify(evidence, null, 2) + '\n', 'utf8'),
    'report.pdf': renderReport(evidence, evidenceHash, reportExtra(section, enterpriseHash, input.listDecisionsInReport === true, notIncluded)),
    'enterprise.json': Buffer.from(JSON.stringify(section, null, 2) + '\n', 'utf8'),
    ...Object.fromEntries(Object.entries(buildCsvFiles(evidence)).map(([k, v]) => [k, Buffer.from(v, 'utf8')])),
    'verify.mjs': Buffer.from(VERIFIER_SOURCE, 'utf8'),
  };
  const chunkFiles: ChunkFilePlan[] = [];
  for (const m of manifests) {
    const kind = m.dataset.datasetKind;
    body[datasetManifestPath(kind)] = Buffer.from(canonicalJson(m) + '\n', 'utf8');
    for (const c of m.chunks) chunkFiles.push({ path: datasetChunkPath(kind, c.index), datasetId: m.dataset.datasetId, kind, index: c.index, bytes: c.byteLength, sha256: c.sha256 });
  }
  const listed: Array<{ path: string; bytes: number; sha256: string }> = [...Object.keys(body).map(path => ({ path, bytes: body[path].length, sha256: sha256(body[path]) })), ...chunkFiles.map(c => ({ path: c.path, bytes: c.bytes, sha256: c.sha256 }))].sort((a, b) => (a.path < b.path ? -1 : 1));
  const cov = input.coverage;
  if (cov) {
    const cm = buildCoverageManifest({ input: cov, section, evidenceHash, enterpriseHash, runContentHash: section.run.contentHash, generatedAtUtc: input.ctx.generatedAtUtc, files: listed });
    body[COVERAGE_MANIFEST_PATH] = Buffer.from(JSON.stringify(cm, null, 2) + '\n', 'utf8');
    body[COVERAGE_SIGNATURE_PATH] = Buffer.from(JSON.stringify(buildCoverageSignatureFile(cm, cov), null, 2) + '\n', 'utf8');
    listed.length = 0; listed.push(...Object.keys(body).map(path => ({ path, bytes: body[path].length, sha256: sha256(body[path]) })), ...chunkFiles.map(c => ({ path: c.path, bytes: c.bytes, sha256: c.sha256 })));
    listed.sort((a, b) => (a.path < b.path ? -1 : 1));
  }
  const manifest = {
    format: PACK_FORMAT,
    formatVersion: cov ? PACK_FORMAT_VERSION_6 : PACK_FORMAT_VERSION_5,
    generatedAtUtc: input.ctx.generatedAtUtc,
    evidenceSchema: EVIDENCE_SCHEMA_V5,
    coverageOverall: evidence.collection.coverage.overall,
    evidenceCanonicalSha256: evidenceHash,
    enterpriseSchema: ENTERPRISE_SCHEMA,
    enterpriseCanonicalSha256: enterpriseHash,
    runContentSha256: section.run.contentHash,
    datasets: section.datasets.map((d: any) => ({ kind: d.kind, datasetId: d.datasetId, datasetHash: d.datasetHash, manifestHash: d.manifestHash })),
    files: listed,
    integrityNote: cov ? (cov.sign ? MANIFEST_NOTE_V6 : MANIFEST_NOTE_V6_UNSIGNED) : MANIFEST_INTEGRITY_NOTE,
  };
  const files: Record<string, Buffer> = { ...body, 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') };
  return { ok: true, value: { files, chunkFiles, manifest, evidenceHash, enterpriseHash, runContentHash: section.run.contentHash, datasetManifests: manifests } };
}

/** Plan without reading any chunk: structural gate (COMMITTED job, committed manifest set, coverage agreement) and every non-chunk file. Chunk texts are verified when read. */
export function planPackV5(input: PackV5Input): Validation<PackV5Plan> {
  const g = structuralGate(input);
  if (g.errors.length > 0) return fail(...g.errors);
  return planFromGate(input, g.manifests);
}

/** Zip of the plan with chunk texts supplied by `textOf`. Every chunk text is checked against the manifest hash and length here as well: nothing unverified is written. */
export function assemblePackV5(plan: PackV5Plan, textOf: (c: ChunkFilePlan) => string | null): Validation<{ zip: Buffer; files: Record<string, Buffer> }> {
  const files: Record<string, Buffer> = { ...plan.files };
  for (const c of plan.chunkFiles) {
    const text = textOf(c);
    if (text === null || text === undefined) return fail(`CHUNK_MISSING:${c.path}`);
    const b = Buffer.from(text, 'utf8');
    if (b.length !== c.bytes || sha256(b) !== c.sha256) return fail(`CHUNK_HASH_MISMATCH:${c.path}`);
    files[c.path] = b;
  }
  const zip = Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: files[path] }))));
  return { ok: true, value: { zip, files } };
}

/** One-shot build for packs that fit in memory: verifies every manifest against its chunks (Lane 1), re-runs the commit decision, then assembles. */
export function buildPackV5(input: PackV5Input, reader: ChunkReader): Validation<{ zip: Buffer; files: Record<string, Buffer>; plan: PackV5Plan }> {
  const g = structuralGate(input);
  if (g.errors.length > 0) return fail(...g.errors);
  const results = g.manifests.map(m => verifyManifest(m, reader));
  const bad = verifiedGate(input, g.manifests, results);
  if (bad.length > 0) return fail(...bad);
  const plan = planFromGate(input, g.manifests);
  if (!plan.ok) return fail(...plan.errors);
  const asm = assemblePackV5(plan.value, c => reader.readChunk(c.datasetId, c.index, c.sha256));
  if (!asm.ok) return fail(...asm.errors);
  return { ok: true, value: { ...asm.value, plan: plan.value } };
}

export async function buildPackV5Async(input: PackV5Input, reader: AsyncChunkReader): Promise<Validation<{ zip: Buffer; files: Record<string, Buffer>; plan: PackV5Plan }>> {
  const g = structuralGate(input);
  if (g.errors.length > 0) return fail(...g.errors);
  const results: VerifyResult[] = [];
  for (const m of g.manifests) results.push(await verifyManifestAsync(m, reader));
  const bad = verifiedGate(input, g.manifests, results);
  if (bad.length > 0) return fail(...bad);
  const plan = planFromGate(input, g.manifests);
  if (!plan.ok) return fail(...plan.errors);
  const texts = new Map<string, string | null>();
  for (const c of plan.value.chunkFiles) texts.set(c.path, await reader.readChunk(c.datasetId, c.index, c.sha256));
  const asm = assemblePackV5(plan.value, c => texts.get(c.path) ?? null);
  if (!asm.ok) return fail(...asm.errors);
  return { ok: true, value: { ...asm.value, plan: plan.value } };
}
