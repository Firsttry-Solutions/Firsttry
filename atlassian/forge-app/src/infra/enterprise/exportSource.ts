/**
 * ExportSource over the stored, COMMITTED sharded run (R66 integration E1). Read-only; no storage write exists in this module.
 *
 * load(runRef)
 *   - a LEGACY key (`ft:snapshot:governance:<ms>`) is REFUSED (EXPORT_LEGACY_RUN) before any storage read: the shipped format 4 export serves those and stays untouched;
 *   - the job record must be COMMITTED with its run manifest, every dataset manifest and the chain registration (the publication presentability rule, no chunk read);
 *   - every chunk the manifests list must be PRESENT (a key listing, no value read). A missing chunk is classified by retention.classifyRetention: past the 90-day
 *     raw class => RAW_EXPIRED_UNDER_POLICY (wording is RETENTION_STATE_TEXT exactly, never "reconstructable"); within the window => EXPORT_SOURCE_UNAVAILABLE with
 *     UNEXPECTED_MISSING_EVIDENCE (a fault, not an expiry). No plan is ever offered for a run that cannot be completed: no partial pack;
 *   - the format 4 evidence document of a sharded run CANNOT be derived from chunks: it comes from the injected EvidenceDocumentPort (null => unavailable, never
 *     fabricated). The pack gate (packFormat5.planPackV5) then refuses a document that disagrees with the committed manifests;
 *   - governance records come from the injected GovernanceExportReader (Integration C/D). With none the pack says so explicitly (empty lists and a statement);
 *   - the pack context is derived from the committed job (commit time, injected build identity), so the plan hash is stable across requests.
 * The chunk values are read LAZILY, one at a time, by the protocol's page handler through `chunks` (hash-checked against the manifest before they leave the server);
 * a chunk that expires between open and page is classified by `whyMissing`.
 */
import type { Clock } from '../../domain/enterprise/sharedContracts';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { manifestKey } from '../../domain/enterprise/storageKeys';
import { validateChunkManifest, type ChunkManifest } from '../../domain/enterprise/shardedEvidence';
import { chunkReaderOver } from '../../domain/enterprise/publication';
import { classifyRetention, resolveRetentionPolicy } from '../../domain/enterprise/retention';
import type { ExportSource, MissingWhy, SourceLoad } from '../../domain/enterprise/reporting/exportProtocol';
import type { EnterpriseInputs } from '../../domain/enterprise/reporting/packFormat5';
import type { GovernanceExportReader } from '../../domain/enterprise/reporting/readerPorts';
import type { RemediationHistoryInput } from '../../domain/enterprise/reporting/remediationHistoryExport';
import { presentChunkIndexes, probeCommittedRun } from './reportingReaders';

const LEGACY_RUN = /^ft:snapshot:governance:\d+$/;
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;

export const NO_GOVERNANCE_STATEMENT = 'No governance records were collected for this run. The empty sections below mean nothing was recorded, not that nothing was found.';

/**
 * Supplies the format 4 evidence document of a committed sharded run (the collector's evidence document; it cannot be rebuilt from chunks). null = not available.
 * `ctx` is the pack context of this export: the document must be built with the SAME generatedAtUtc / appVersion / buildSha (the pack gate and the offline verifier
 * check that evidence.json and manifest.json agree), which is why the port receives it instead of choosing its own.
 */
export interface EvidenceDocumentPort {
  evidenceDocument(run: { runId: string; snapshotId: string; manifests: readonly ChunkManifest[]; collectedAtUtc: string }, ctx: { generatedAtUtc: string; appVersion: string; buildSha: string }): Promise<unknown | null>;
}
export interface ExportSourceDeps {
  readonly kv: KvStore;
  readonly clock: Clock;
  readonly evidence: EvidenceDocumentPort;
  readonly governance: GovernanceExportReader;
  readonly build: { readonly appVersion: string; readonly buildSha: string };
  /** R75: the authorised remediation-history subset. Built per call from the exporter's CURRENT authority (the module constructs this source per request); absent: the pack has no remediationHistory section. */
  readonly history?: { assemble(runId: string): Promise<RemediationHistoryInput> };
  /** R76 AUDITLOG: the persisted audit trail of the period with its coverage statement (stored events only; free floor). Absent: the excerpt stays empty AND is declared not complete by the pack coverage. */
  readonly auditExcerpt?: (period: { startUtc: string; endUtc: string }) => Promise<import('../../domain/enterprise/auditEvent').AuditExcerptWithCoverage>;
}

const unavailable = (...detail: string[]): SourceLoad => ({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE', detail });

/** Retention classification of ONE missing chunk of a manifest (hash verification of the present chunks is not needed for this decision: presence only). */
function whyChunkMissing(manifest: ChunkManifest, missingIndexes: readonly number[], nowMs: number): MissingWhy {
  const policy = resolveRetentionPolicy();
  if (!policy.ok) throw new Error('RETENTION_POLICY_INVALID');
  const miss = new Set(missingIndexes);
  const a = classifyRetention({
    manifest, chunkPresence: manifest.chunks.map((c) => (miss.has(c.index) ? 'MISSING' : 'PRESENT')), hashVerification: 'MATCH', nowMs, policy: policy.value,
    retainedMetadataPresent: false, evidenceCreatedAtUtc: manifest.createdAtUtc,
  });
  if (!a.ok) throw new Error(`RETENTION_CLASSIFICATION_FAILED:${a.errors[0]}`);
  return a.value.state === 'RAW_EXPIRED_UNDER_POLICY' ? 'RAW_EXPIRED_UNDER_POLICY' : 'UNEXPECTED_MISSING_EVIDENCE';
}

export function createExportSource(deps: ExportSourceDeps): ExportSource {
  if (!deps || !deps.kv || !deps.clock || !deps.evidence || !deps.governance || !deps.build || typeof deps.build.appVersion !== 'string' || typeof deps.build.buildSha !== 'string') throw new Error('EXPORT_SOURCE_DEPS_INVALID');
  const reader = chunkReaderOver(deps.kv);
  return {
    chunks: reader,

    async whyMissing(runRef: string, datasetId: string, index: number): Promise<MissingWhy> {
      const raw = await deps.kv.get(manifestKey(datasetId));
      const v = raw === undefined ? null : validateChunkManifest(raw);
      if (!v || !v.ok) return 'UNEXPECTED_MISSING_EVIDENCE';     // the manifest itself is gone or invalid: an expiry of raw chunks cannot be shown
      return whyChunkMissing(v.value, [index], deps.clock.nowMs());
    },

    async load(runRef: string): Promise<SourceLoad> {
      if (typeof runRef === 'string' && LEGACY_RUN.test(runRef)) return { ok: false, code: 'EXPORT_LEGACY_RUN' };
      if (typeof runRef !== 'string' || !RUN_ID.test(runRef)) return unavailable('RUN_NOT_FOUND');
      const p = await probeCommittedRun(deps.kv, runRef);
      if (p.status === 'NO_JOB') return unavailable('RUN_NOT_FOUND');
      if (p.status === 'NOT_COMMITTED') return { ok: false, code: 'EXPORT_NOT_COMMITTED' };
      if (p.status === 'MANIFESTS_MISSING') return unavailable('DATASET_MANIFEST_MISSING');
      if (p.status === 'RUN_MANIFEST_INVALID') return unavailable('RUN_MANIFEST_INVALID');
      // Every listed chunk must still be stored: otherwise no plan is offered (no partial pack).
      let expired = false; let missingWithinWindow = false;
      for (const m of p.manifests) {
        const present = await presentChunkIndexes(deps.kv, m.dataset.datasetId);
        const missing = m.chunks.map((c) => c.index).filter((i) => !present.has(i));
        if (missing.length === 0) continue;
        if (whyChunkMissing(m, missing, deps.clock.nowMs()) === 'RAW_EXPIRED_UNDER_POLICY') expired = true; else missingWithinWindow = true;
      }
      if (missingWithinWindow) return unavailable('UNEXPECTED_MISSING_EVIDENCE');
      if (expired) return { ok: false, code: 'RAW_EXPIRED_UNDER_POLICY' };
      const decidedAtUtc = p.rec.job.decidedAtUtc ?? p.run.createdAtUtc;
      const ctx = { generatedAtUtc: decidedAtUtc, appVersion: deps.build.appVersion, buildSha: deps.build.buildSha };
      const evidence = await deps.evidence.evidenceDocument({ runId: p.rec.runId, snapshotId: p.rec.snapshotId, manifests: p.manifests, collectedAtUtc: p.run.createdAtUtc }, ctx);
      if (evidence === null || evidence === undefined) return unavailable('EVIDENCE_DOCUMENT_UNAVAILABLE');
      const supplied = await deps.governance.enterpriseInputs(p.rec.runId);
      const empty: EnterpriseInputs = {
        reviewScope: { periodStartUtc: p.run.createdAtUtc, periodEndUtc: decidedAtUtc, campaignRecordIds: [], statement: NO_GOVERNANCE_STATEMENT },
        policies: [], decisions: [], approvals: [], exceptions: [], remediation: [], verifications: [],
        audit: { events: [], totalInPeriod: null, truncated: false, periodStartUtc: p.run.createdAtUtc, periodEndUtc: decidedAtUtc },
        chainLink: null,
      };
      const base = supplied ?? empty;
      // The chain registration of the run manifest is a stored fact of the committed job: it is the pack's chain link unless the governance reader supplied one.
      const withAudit: EnterpriseInputs = deps.auditExcerpt ? { ...base, audit: await deps.auditExcerpt({ startUtc: base.audit.periodStartUtc, endUtc: base.audit.periodEndUtc }) } : base;   // R76 AUDITLOG: persisted events + coverage statement replace the hard-coded empty excerpt
      const withHistory: EnterpriseInputs = deps.history ? { ...withAudit, remediationHistory: await deps.history.assemble(p.rec.runId) } : withAudit;
      const enterprise: EnterpriseInputs = withHistory.chainLink !== null ? withHistory : { ...withHistory, chainLink: { chainIndex: (p.rec.chain as { chainIndex: number }).chainIndex, entryHash: (p.rec.chain as { chainHash: string }).chainHash } };
      return { ok: true, input: { ctx, evidence, job: p.rec.job, manifests: p.manifests, enterprise } };
    },
  };
}
