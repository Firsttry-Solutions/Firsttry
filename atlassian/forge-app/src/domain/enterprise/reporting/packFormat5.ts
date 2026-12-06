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
import { PACK_FORMAT, buildCsvFiles, canonicalJson as packCanonicalJson, renderReport, sha256, type PackContext } from '../../../export/evidencePack';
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
}
export interface PackV5Input {
  ctx: PackContext;
  /** Format 4 evidence document (buildEvidenceDocument output). Only `schema` is changed; coverage must agree with every dataset manifest. */
  evidence: any;
  job: JobState;
  manifests: readonly unknown[];
  enterprise: EnterpriseInputs;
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
export function requiredLimitationIds(datasets: ReadonlyArray<{ kind: string; coverageState: string }>, auditTruncated: boolean): string[] {
  const ids: string[] = [LIMITATION_IDS.INTEGRITY_NOT_AUTHENTICITY, LIMITATION_IDS.RECORD_SET_NOT_PROVEN_COMPLETE, LIMITATION_IDS.CHAIN_NOT_RECOMPUTED_IN_PACK];
  const included = new Set(datasets.map(d => d.kind));
  for (const d of datasets) if (d.coverageState !== 'COMPLETE') ids.push(LIMITATION_IDS.datasetNotComplete(d.kind));
  if (datasets.some(d => d.coverageState !== 'COMPLETE')) ids.push(LIMITATION_IDS.COVERAGE_NOT_COMPLETE);
  for (const k of COVERAGE_DATASETS) if (!included.has(k)) ids.push(LIMITATION_IDS.datasetNotIncluded(k));
  if (auditTruncated) ids.push(LIMITATION_IDS.AUDIT_EXCERPT_TRUNCATED);
  return [...new Set(ids)].sort();
}

function limitationText(id: string, ms: ChunkManifest[]): string {
  if (id === LIMITATION_IDS.INTEGRITY_NOT_AUTHENTICITY) return INTEGRITY_STATEMENT;
  if (id === LIMITATION_IDS.RECORD_SET_NOT_PROVEN_COMPLETE) return 'Decisions, approvals, exceptions, remediation and verification records are the records the app supplied at export time. The pack does not prove that no other records exist.';
  if (id === LIMITATION_IDS.CHAIN_NOT_RECOMPUTED_IN_PACK) return 'Hash-chain links are not recomputed from this pack. A chain link, when present, is compared with the run content hash only.';
  if (id === LIMITATION_IDS.COVERAGE_NOT_COMPLETE) return 'Coverage is not complete for at least one dataset. Absence of findings or records says nothing about the parts that were not read.';
  if (id === LIMITATION_IDS.AUDIT_EXCERPT_TRUNCATED) return 'The audit history in this pack is an excerpt: more events exist in the period than are included.';
  if (id.startsWith('DATASET_NOT_COMPLETE:')) { const m = ms.find(x => x.dataset.datasetKind === id.split(':')[1]); return `Dataset ${id.split(':')[1]} has coverage state ${m?.coverage.state ?? 'UNKNOWN'}${m?.coverage.reason ? ` (${m.coverage.reason})` : ''}: parts of it were not read or could not be confirmed as read.`; }
  if (id.startsWith('DATASET_NOT_INCLUDED:')) return `Dataset ${id.split(':')[1]} is not part of this pack. Nothing is stated about it.`;
  return id;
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
  if (errors.length > 0) return fail(...[...new Set(errors)].sort());

  const datasets = manifests.map(m => ({
    kind: m.dataset.datasetKind, datasetId: m.dataset.datasetId, schemaVersion: m.dataset.schemaVersion, manifestPath: datasetManifestPath(m.dataset.datasetKind), manifestHash: m.manifestHash, datasetHash: m.datasetHash,
    chunkCount: m.chunkCount, totalCount: m.totalCount, totalBytes: m.totalBytes, coverage: cloneJson(m.coverage),
  })).sort((a, b) => (a.kind < b.kind ? -1 : 1));
  const ids = requiredLimitationIds(datasets.map(d => ({ kind: d.kind, coverageState: d.coverage.state })), !!audit?.truncated);
  const first = manifests[0];
  const section = {
    schema: ENTERPRISE_SCHEMA,
    run: { jobId: input.job.jobId, collectionContext: first.collectionContext, snapshotId: String(input.evidence?.collection?.snapshotId ?? ''), committedAtUtc: input.job.decidedAtUtc, contentHash: runContentHashOf(datasets) },
    evidenceCanonicalSha256: packCanonicalHashOf(input.evidence),
    datasets,
    reviewScope: { periodStartUtc: rs.periodStartUtc, periodEndUtc: rs.periodEndUtc, datasetKinds: kinds, campaignRecordIds: [...rs.campaignRecordIds].sort(), statement: rs.statement },
    policyVersions: policies,
    decisions: exported.decisions, approvals: exported.approvals, exceptions: exported.exceptions, remediation: exported.remediation, verificationOutcomes: exported.verificationOutcomes,
    auditExcerpt: audit,
    coverageLimitations: ids.map(id => ({ id, text: limitationText(id, manifests) })),
    chainLink: e.chainLink === null ? null : { chainIndex: e.chainLink.chainIndex, entryHash: e.chainLink.entryHash, runContentSha256: runContentHashOf(datasets) },
    actorLabelCount: count(),
    integrity: { authorship: 'NOT_ATTESTED', claims: 'INTEGRITY_AND_INTERNAL_CONSISTENCY_ONLY', hashAlgorithm: 'SHA-256', canonicalisation: 'JSON, object keys sorted, no whitespace', statement: INTEGRITY_STATEMENT },
  };
  if (!isJsonSafe(section)) return fail('ENTERPRISE_SECTION_NOT_JSON_SAFE');
  return { ok: true, value: section };
}

/** The evidence document hash exactly as format 4 computes it, for the document as it will be stored (schema 5). */
const packCanonicalHashOf = (evidenceV5: any): string => sha256(packCanonicalJson({ ...evidenceV5, schema: EVIDENCE_SCHEMA_V5 }));

// ---- README and report ------------------------------------------------------------------------------------------------------------------------------------

export function readmeTextV5(): string {
  return [
    'FirstTry Evidence Pack (format firsttry-evidence-pack/5)',
    '',
    'Format 5 adds to format 4: enterprise.json, datasets/<dataset>/manifest.json and datasets/<dataset>/chunks/<index>.json. Every format 4 file keeps its name and meaning.',
    'Read coverage.csv and the coverage limitations in enterprise.json together with the findings: an empty findings file says nothing about datasets whose coverage is not COMPLETE.',
    'To verify offline (Node 18 or newer, no installation): node verify.mjs <path-to-this-zip>',
    'Expected result: INTEGRITY_VERIFIED (exit code 0). Any other result means the pack is damaged, incomplete or modified.',
    '',
    'What verification proves: every listed file is present with the recorded size and SHA-256, no unlisted file is present, each dataset hash is recomputed from its chunk hashes, the run content hash and the manifest hashes agree, record lineages are consistent, and the coverage limitations that the evidence requires are present.',
    'What it does NOT prove: who created the pack (it is unsigned), that FirstTry produced it, that the Jira data was unchanged after collection, that the record set is complete, or any regulatory or compliance status. This pack is not a compliance certification.',
    'Actors are shown as pack-local labels (Actor 1, Actor 2). No account names, e-mail addresses or account identifiers are included.',
    '',
  ].join('\n');
}

function reportExtra(section: any, enterpriseHash: string): PdfLine[] {
  const L: PdfLine[] = [];
  L.push({ text: 'Enterprise section (format 5)', bold: true, size: 12, gap: 12 });
  L.push({ text: `Enterprise section hash (SHA-256 of enterprise.json canonical form): ${enterpriseHash}` });
  L.push({ text: `Run content hash: ${section.run.contentHash}` });
  L.push({ text: `Review scope: ${section.reviewScope.periodStartUtc} to ${section.reviewScope.periodEndUtc}. ${section.reviewScope.statement}` });
  for (const d of section.datasets) L.push({ text: `Dataset ${d.kind}: coverage ${d.coverage.state}, ${d.totalCount} records in ${d.chunkCount} chunk(s)` });
  L.push({ text: `Records included: ${section.decisions.length} decisions, ${section.approvals.length} approvals, ${section.exceptions.length} exceptions, ${section.remediation.length} remediation records, ${section.verificationOutcomes.length} verification outcomes, ${section.policyVersions.length} policy versions, ${section.auditExcerpt.includedCount} audit events.` });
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
  const body: Record<string, Buffer> = {
    'README.txt': Buffer.from(readmeTextV5(), 'utf8'),
    'evidence.json': Buffer.from(JSON.stringify(evidence, null, 2) + '\n', 'utf8'),
    'report.pdf': renderReport(evidence, evidenceHash, reportExtra(section, enterpriseHash)),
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
  const listed = [...Object.keys(body).map(path => ({ path, bytes: body[path].length, sha256: sha256(body[path]) })), ...chunkFiles.map(c => ({ path: c.path, bytes: c.bytes, sha256: c.sha256 }))].sort((a, b) => (a.path < b.path ? -1 : 1));
  const manifest = {
    format: PACK_FORMAT,
    formatVersion: PACK_FORMAT_VERSION_5,
    generatedAtUtc: input.ctx.generatedAtUtc,
    evidenceSchema: EVIDENCE_SCHEMA_V5,
    coverageOverall: evidence.collection.coverage.overall,
    evidenceCanonicalSha256: evidenceHash,
    enterpriseSchema: ENTERPRISE_SCHEMA,
    enterpriseCanonicalSha256: enterpriseHash,
    runContentSha256: section.run.contentHash,
    datasets: section.datasets.map((d: any) => ({ kind: d.kind, datasetId: d.datasetId, datasetHash: d.datasetHash, manifestHash: d.manifestHash })),
    files: listed,
    integrityNote: MANIFEST_INTEGRITY_NOTE,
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
  const asm = assemblePackV5(plan.value, c => reader.readChunk(c.datasetId, c.index));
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
  for (const c of plan.value.chunkFiles) texts.set(c.path, await reader.readChunk(c.datasetId, c.index));
  const asm = assemblePackV5(plan.value, c => texts.get(c.path) ?? null);
  if (!asm.ok) return fail(...asm.errors);
  return { ok: true, value: { ...asm.value, plan: plan.value } };
}
