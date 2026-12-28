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
import { unitsOfBytes, isStorageReadStop } from '../../domain/enterprise/chunkAddress';
import { COLLECTION_POLICY } from '../../domain/enterprise/collection/policy';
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
import { presentChunkIndexes, probeCommittedRun, newestCommittedRuns } from './reportingReaders';
import { deepDescriptor } from './inventoryService';
import { StorageReadBudgetWait, StorageReadTooLarge } from './readBudgetLedger';
import { signPackCoverage } from '../../domain/enterprise/signingPurpose';
import { signingKeyInfo, type SigningKeyInfo } from '../../domain/enterprise/receiptSignature';
import { canonicalJson } from '../../domain/enterprise/canonical';
import type { SigningEnvironment } from '../../domain/enterprise/signingEnvironment';
import type { ChainSegmentInput, PackCoverageInput, PendingCounts, PinnedHead, ScopeDeclaration, SectionOverride } from '../../domain/enterprise/reporting/packCoverage';

const LEGACY_RUN = /^ft:snapshot:governance:\d+$/;
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;


/** When the minute ran out and this reader itself had used at least this share of it, a retry in the next minute reads the same again and runs out at the same place: the section is declared too large instead of waiting for ever. */
const OWN_SHARE_THAT_REPEATS = 0.8;
/** Real storage-read units per counted stored unit for the drift section (measured in tests/runtime/acceptance/exportDriftLargeRuns.test.ts: 8.5 at 1 MB per run; rounded up). */
const DRIFT_MEASURED_READ_FACTOR = 10;
const DRIFT_SHARE_OF_MINUTE = 0.5;

export const NO_GOVERNANCE_STATEMENT = 'No governance records were collected for this run. The empty sections below mean nothing was recorded, not that nothing was found.';

/**
 * Supplies the format 4 evidence document of a committed sharded run (the collector's evidence document; it cannot be rebuilt from chunks). null = not available.
 * `ctx` is the pack context of this export: the document must be built with the SAME generatedAtUtc / appVersion / buildSha (the pack gate and the offline verifier
 * check that evidence.json and manifest.json agree), which is why the port receives it instead of choosing its own.
 */
export interface EvidenceDocumentPort {
  evidenceDocument(run: { runId: string; snapshotId: string; manifests: readonly ChunkManifest[]; collectedAtUtc: string }, ctx: { generatedAtUtc: string; appVersion: string; buildSha: string }): Promise<unknown | null>;
}
/**
 * Format 6 (signed coverage manifest) dependencies. All optional parts degrade EXPLICITLY (never silently): no key => the pack declares itself UNSIGNED with a reason; no chain reader => the chainSegment
 * section is declared ABSENT with a reason. The build set is read ONCE; the pinned ledger heads are read before AND after it and the export is retried (max 3) or fails with
 * CONCURRENT_CHANGE_DURING_EXPORT when they differ, so the manifest always describes exactly the delivered bytes (C6.5). No key material is ever returned: only the closure `sign` holds it.
 */
export interface PackCoverageDeps {
  readonly installationDigest: string;
  readonly scope: ScopeDeclaration;
  readonly signingMaterial?: () => Promise<{ seedHex: string; generation: number } | null>;
  /** R76H: environment label of the signing key (inside the signed scope). Absent: unlabelled (packs made before R76H). */
  readonly signingEnvironment?: SigningEnvironment;
  /** R76H: reason stated in the UNSIGNED signature file when no material is returned (default SIGNING_KEY_UNAVAILABLE; SIGNING_ENVIRONMENT_UNSET when the deployment carries no valid environment label). */
  readonly unsignedReason?: string;
  /** Pinned ledger heads and pending counts. `periodEndUtc` (the end of the evidence period of the run): ledgers that only grow are pinned as of that instant so later appends (including the export's own audit event) cannot change the plan between open and page. */
  readonly heads?: (ctx?: { periodEndUtc: string }) => Promise<{ pinnedHeads: readonly PinnedHead[]; pending: PendingCounts; /** Codes of ledgers / counters that could not be read (diagnostic; the declared values are then null / absent). */ unknown?: readonly string[] }>;
  readonly chainSegment?: (link: { chainIndex: number; entryHash: string }) => Promise<ChainSegmentInput | null | { unavailable: string }>;
  readonly overrides?: Readonly<Record<string, SectionOverride>>;
  /** Called with PUBLIC key info when a key signs (feeds the key-history record). Failures are ignored. */
  readonly onKeyUse?: (info: SigningKeyInfo) => Promise<void>;
}
export interface ExportSourceDeps {
  readonly coverage?: PackCoverageDeps;
  readonly kv: KvStore;
  readonly clock: Clock;
  readonly evidence: EvidenceDocumentPort;
  readonly governance: GovernanceExportReader;
  readonly build: { readonly appVersion: string; readonly buildSha: string };
  /** R75: the authorised remediation-history subset. Built per call from the exporter's CURRENT authority (the module constructs this source per request); absent: the pack has no remediationHistory section. */
  readonly history?: { assemble(runId: string): Promise<RemediationHistoryInput> };
  /** R76 AUDITLOG: the persisted audit trail of the period with its coverage statement (stored events only; free floor). Absent: the excerpt stays empty AND is declared not complete by the pack coverage. */
  /** R77 P08: when set, the pack states the period coverage (committed runs, cadence gaps) over the review period from the stored committed runs. Failed runs are not recorded by this source (reported as null). Absent: no periodCoverage section. */
  readonly periodCoverage?: { readonly expectedCadenceHours: number; /** R77 P08: the scheduled-run ledger reader (slots and outcomes). Absent or null: no `scheduled` section; a throwing reader also omits it (never a guess). */ readonly scheduled?: () => Promise<{ readonly observedFromUtc: string | null; readonly slots: ReadonlyArray<{ readonly slotStartUtc: string; readonly status: string }> } | null> };
  /** R77 P12: opt-in. The report (PDF) also lists decisions and sign-offs by pack-local label (no identity beyond what the pack already states). Absent/false: the report bytes are exactly as before. */
  readonly listDecisionsInReport?: boolean;
  /** R77 D05: opt-in. The pack carries the descriptors of this run and of the committed run before it (same collection context) with the drift result, so the offline verifier recomputes it. Absent or false: no driftEvidence section. When either run cannot be read as a descriptor, NO section is written (never a partial claim). */
  readonly driftEvidence?: boolean;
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
  const source = createExportSourceCore(deps);
  return { ...source, load: async (runRef: string) => {
    // A pause that this load's OWN reads caused repeats exactly in every following minute (the whole load starts again): it is refused by name, once, instead of 40 pauses.
    try { return await source.load(runRef); }
    catch (e) { if (e instanceof StorageReadBudgetWait && e.ownUnits >= COLLECTION_POLICY.kvReadBudgetPerMinute * OWN_SHARE_THAT_REPEATS) throw new StorageReadTooLarge('EXPORT_READ_TOO_LARGE', e.ownUnits, COLLECTION_POLICY.kvReadBudgetPerMinute); throw e; }
  } };
}
function createExportSourceCore(deps: ExportSourceDeps): ExportSource {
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
      let auditGap = false;
      // P08: the committed runs of the review period. A truncated listing could show gaps that do not exist, so then NO statement is made (the section is omitted), never a partial one.
      // A section the owner CHOSE that cannot be built is never silently left out: it is declared ABSENT with a reason in the signed manifest (or the export is refused by name when there is no manifest)
      let lost: Record<string, SectionOverride> = {};
      const withPeriodCoverage = async (e: EnterpriseInputs): Promise<EnterpriseInputs> => {
        if (!deps.periodCoverage) return e;
        const { probes, truncated } = await newestCommittedRuns(deps.kv, 500, { exhaustive: true });
        if (truncated) { lost.periodCoverage = { status: 'ABSENT', reason: 'PERIOD_RUN_LISTING_TRUNCATED' }; return e; }
        let scheduled: { readFailure?: string; observedFromUtc: string | null; slots: Array<{ slotStartUtc: string; status: string }> } | undefined;
        if (deps.periodCoverage.scheduled) { try { const sc = await deps.periodCoverage.scheduled(); if (sc) scheduled = { observedFromUtc: sc.observedFromUtc, slots: [...sc.slots] }; } catch (err) { scheduled = { readFailure: err instanceof Error && err.name ? `READ_${err.name.toUpperCase()}` : 'READ_ERROR', observedFromUtc: null, slots: [] }; } }
        return { ...e, periodCoverage: { periodStartUtc: e.reviewScope.periodStartUtc, periodEndUtc: e.reviewScope.periodEndUtc, expectedCadenceHours: deps.periodCoverage.expectedCadenceHours, failuresRecorded: false, ...(scheduled ? { scheduled } : {}), runs: probes.map((q) => ({ atUtc: q.run.createdAtUtc, state: 'COMMITTED' as const })) } };
      };
      const withDriftEvidence = async (e: EnterpriseInputs): Promise<EnterpriseInputs> => {
        if (deps.driftEvidence !== true) return e;
        const absent = (reason: string): EnterpriseInputs => { lost.driftEvidence = { status: 'ABSENT', reason }; return e; };
        try {
          const { probes } = await newestCommittedRuns(deps.kv, 50);
          const ctxOf = (q: { manifests: ReadonlyArray<{ collectionContext: string }> }): string => q.manifests[0]?.collectionContext ?? '';
          const prev = probes.filter((q) => q.rec.runId !== p.rec.runId && q.run.createdAtUtc < p.run.createdAtUtc && ctxOf(q) === ctxOf(p))[0];
          if (!prev) return absent('DRIFT_NO_EARLIER_RUN_OF_SAME_CONTEXT');
          // both runs' pieces are read for the descriptors: more units than one minute allows can never be read here, so it is named BEFORE any read
          const units = [prev, p].reduce((n, q) => n + q.manifests.reduce((a, m) => a + m.chunks.reduce((b, c) => b + unitsOfBytes(c.byteLength), 0), 0), 0);
          // The pieces counted above are read many times over by the descriptor (MEASURED: 8.5 times for a pair of 1 MB runs through the export's own calls, 13 times at 2 MB, the key listings of each dataset also read the stored values),
          // and the rest of the export needs the remainder of the same minute: the real need is counted with the measured factor, and a section that cannot fit half of one minute is named, never retried.
          if (units * DRIFT_MEASURED_READ_FACTOR > COLLECTION_POLICY.kvReadBudgetPerMinute * DRIFT_SHARE_OF_MINUTE) return absent('EXPORT_READ_TOO_LARGE');
          const nowIso = new Date(deps.clock.nowMs()).toISOString();
          // The estimate above counts each stored piece once; the descriptor reads (and the rest of the export in the same minute) use more. A pause caused by this call's OWN reads would repeat for ever, so it is named instead (EXPORT_READ_TOO_LARGE).
          const [older, newer] = [await deepDescriptor(deps.kv, prev.rec.runId, nowIso), await deepDescriptor(deps.kv, p.rec.runId, nowIso)];
          if (!older || !newer) return absent('DRIFT_DESCRIPTOR_NOT_READABLE');
          return { ...e, driftEvidence: { older, newer } };
        } catch (err) {
          if (err instanceof StorageReadBudgetWait && err.ownUnits >= COLLECTION_POLICY.kvReadBudgetPerMinute * OWN_SHARE_THAT_REPEATS) return absent('EXPORT_READ_TOO_LARGE');
          if (isStorageReadStop(err)) throw err;   // a pause is retried by the caller (named), it is not a missing section
          return absent(`DRIFT_READ_${err instanceof Error && err.name ? err.name.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 40) : 'ERROR'}`);
        }
      };
      const readSet = async (): Promise<EnterpriseInputs> => {
        lost = {};
        const supplied = await deps.governance.enterpriseInputs(p.rec.runId);
        const empty: EnterpriseInputs = {
        reviewScope: { periodStartUtc: p.run.createdAtUtc, periodEndUtc: decidedAtUtc, campaignRecordIds: [], statement: NO_GOVERNANCE_STATEMENT },
        policies: [], decisions: [], approvals: [], exceptions: [], remediation: [], verifications: [],
        audit: { events: [], totalInPeriod: null, truncated: false, periodStartUtc: p.run.createdAtUtc, periodEndUtc: decidedAtUtc },
        chainLink: null,
      };
        const base0 = supplied ?? empty;
        let base: EnterpriseInputs = base0;
        if (deps.auditExcerpt) {
          const ex = await deps.auditExcerpt({ startUtc: base0.audit.periodStartUtc, endUtc: base0.audit.periodEndUtc });
          auditGap = ex.coverage.historicalGap === true || ex.coverage.complete !== true;
          // The total of persisted events is never presented as the total of the period while earlier operations were not persisted (historical gap): it is UNKNOWN (null) and the signed manifest says why.
          base = { ...base0, audit: { ...ex, totalInPeriod: auditGap ? null : ex.totalInPeriod } };
        }   // R76 AUDITLOG: persisted events + coverage statement replace the hard-coded empty excerpt
        // The chain registration of the run manifest is a stored fact of the committed job: it is the pack's chain link unless the governance reader supplied one.
        const withHistory: EnterpriseInputs = deps.history ? { ...base, remediationHistory: await deps.history.assemble(p.rec.runId) } : base;
        const withCoverage: EnterpriseInputs = await withDriftEvidence(await withPeriodCoverage(withHistory));
        const enterprise: EnterpriseInputs = withCoverage.chainLink !== null ? withCoverage : { ...withCoverage, chainLink: { chainIndex: (p.rec.chain as { chainIndex: number }).chainIndex, entryHash: (p.rec.chain as { chainHash: string }).chainHash } };
        return enterprise;
      };
      const cov = deps.coverage;
      if (!cov) { const ent = await readSet(); const first = Object.entries(lost)[0]; if (first) return unavailable(`SECTION_NOT_BUILT:${first[0]}:${first[1].reason}`.slice(0, 120)); return { ok: true, input: { ctx, evidence, job: p.rec.job, manifests: p.manifests, enterprise: ent, ...(deps.listDecisionsInReport === true ? { listDecisionsInReport: true } : {}) } }; }
      if (typeof cov.installationDigest !== 'string' || !/^[0-9a-f]{64}$/.test(cov.installationDigest) || !cov.scope) return unavailable('COVERAGE_DEPS_INVALID');
      // Pinned heads before and after the single read of the build set: equal => nothing changed while it was read.
      let enterprise: EnterpriseInputs | null = null; let snapshot: { pinnedHeads: readonly PinnedHead[]; pending: PendingCounts; unknown?: readonly string[] } = { pinnedHeads: [], pending: { auditPending: null, migrationPending: null } };
      for (let attempt = 0; attempt < 3 && enterprise === null; attempt++) {
        const pre = cov.heads ? await cov.heads({ periodEndUtc: decidedAtUtc }) : snapshot;
        const set = await readSet();
        const post = cov.heads ? await cov.heads({ periodEndUtc: decidedAtUtc }) : pre;
        if (canonicalJson(pre) === canonicalJson(post)) { enterprise = set; snapshot = pre; }
      }
      if (enterprise === null) return unavailable('CONCURRENT_CHANGE_DURING_EXPORT');
      const overrides: Record<string, SectionOverride> = { ...lost, ...(cov.overrides ?? {}) };
      let withSeg = enterprise;
      if (enterprise.chainLink && cov.chainSegment && !overrides.chainSegment) { const seg = await cov.chainSegment(enterprise.chainLink); if (seg && 'unavailable' in seg) overrides.chainSegment = { status: 'ABSENT', reason: (seg as { unavailable: string }).unavailable }; else if (seg) withSeg = { ...enterprise, chainSegment: seg as ChainSegmentInput }; else overrides.chainSegment = { status: 'ABSENT', reason: 'CHAIN_SEGMENT_NOT_AVAILABLE' }; }
      else if (!withSeg.chainSegment && !overrides.chainSegment) overrides.chainSegment = { status: 'ABSENT', reason: 'CHAIN_SEGMENT_NOT_AVAILABLE' };
      // R76H: the chain head of the segment is pinned in the signed manifest (the segment ends at the entry the run is linked to: entries up to it are immutable, so it cannot change between open and page).
      if (withSeg.chainSegment && !snapshot.pinnedHeads.some((h) => h.ledger === 'CHAIN')) snapshot = { ...snapshot, pinnedHeads: [...snapshot.pinnedHeads, { ledger: 'CHAIN', head: withSeg.chainSegment.declaredHeadHash, count: withSeg.chainSegment.declaredHeadIndex + 1 }] };
      let material: { seedHex: string; generation: number } | null = null;
      let signingReadFailed = false; let keyHistoryFailed = false;
      try { material = cov.signingMaterial ? await cov.signingMaterial() : null; } catch { material = null; signingReadFailed = true; }   // a key that could not be READ is declared as such in the pack, never confused with 'no key'
      if (material && cov.onKeyUse) { try { await cov.onKeyUse(signingKeyInfo(material.seedHex, material.generation)); } catch { keyHistoryFailed = true; /* history is best effort; the signature itself stays valid, and the load reports KEY_HISTORY_NOT_RECORDED */ } }
      const m = material;
      const coverage: PackCoverageInput = { installationDigest: cov.installationDigest, scope: cov.signingEnvironment ? { ...cov.scope, signingEnvironment: cov.signingEnvironment } : cov.scope, snapshot: { pinnedHeads: snapshot.pinnedHeads, pending: snapshot.pending }, overrides, sign: m ? (md, sd) => signPackCoverage(md, sd, m.seedHex, m.generation) : null, unsignedReason: cov.unsignedReason ?? (signingReadFailed ? 'SIGNING_KEY_READ_FAILED' : 'SIGNING_KEY_UNAVAILABLE'), reasons: { auditExcerpt: !deps.auditExcerpt ? 'AUDIT_EXCERPT_NOT_SOURCED_NOT_COMPLETE' : auditGap ? 'AUDIT_PERSISTED_FROM_FEATURE_ENABLE_HISTORICAL_GAP' : 'PRESENT' } };
      return { ok: true, input: { ctx, evidence, job: p.rec.job, manifests: p.manifests, enterprise: withSeg, coverage, ...(deps.listDecisionsInReport === true ? { listDecisionsInReport: true } : {}) }, ...(keyHistoryFailed || (snapshot.unknown && snapshot.unknown.length > 0) ? { diagnostics: [...(snapshot.unknown ?? []), ...(keyHistoryFailed ? ['KEY_HISTORY_NOT_RECORDED'] : [])] } : {}) };
    },
  };
}
