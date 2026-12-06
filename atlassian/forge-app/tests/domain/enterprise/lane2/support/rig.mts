/**
 * Harness-backed rig for the Lane 2 collection-plane tests: the shared scale harness (virtual clock, fake Jira with the shared points pool, fake queue) +
 * the Lane 2 runner, store, governor and a SIMULATED collector that pages the harness fake Jira and writes content-hashed chunks to an evidence double.
 *
 * The simulated collector is a TEST DOUBLE of the Lane 2 collectors that will sit on top of the Lane 1 writer. It exists so the plane's guarantees can be
 * proven with real paging, real 429s and real interruptions: every chunk write is idempotent (equal hash = success, different hash = integrity failure),
 * every dataset seal and the run commit are idempotent and fenced, and ALL writes (job store, control, chunks, seals, commit) go through ONE fault gate, so a
 * kill can be placed before or after ANY write of the whole system.
 * It never stores an account id: account items carry the account type and activity only.
 */
import { createWorld, customSpec, generateTenant, FakeJira, JiraQuotaPool, rngFor, FakeQueue, type World, type TenantSpec, type PlatformLimits } from '../../../../support/scale/index.mts';
import { canonicalJson, sha256Hex } from '../../../../../src/domain/enterprise/canonical';
import { deriveDatasetId, datasetHashOf } from '../../../../../src/domain/enterprise/shardedEvidence';
import { projectPageVerdict, type CoverageState } from '../../../../../src/resolvers/coverage';
import { InMemoryJobStore, WriteFaultGate, SimulatedKill, type JobStore } from '../../../../../src/domain/enterprise/collection/jobStore';
import { QuotaGovernor } from '../../../../../src/domain/enterprise/collection/quotaGovernor';
import { CollectionRunner, type BatchContext, type BatchExecutor, type BatchOutcome, type RunnerDeps } from '../../../../../src/domain/enterprise/collection/runner';
import { requestCollection, type AdmissionDeps, type AdmissionRequest } from '../../../../../src/domain/enterprise/collection/admission';
import { buildCheckpoint, nextPendingKey, COLLECTION_ORDER, type Checkpoint, type DatasetProgress, type ProgressKey } from '../../../../../src/domain/enterprise/collection/checkpoint';
import { planCollection, finalizeDatasetCoverage, type DatasetFacts } from '../../../../../src/domain/enterprise/collection/planner';
import { COLLECTION_PLATFORM_LIMITS, COLLECTION_POLICY } from '../../../../../src/domain/enterprise/collection/policy';
import { wakeFor, type QueueAdapter, type WakeEvent } from '../../../../../src/domain/enterprise/collection/queueAdapter';
import type { JobRecord } from '../../../../../src/domain/enterprise/collection/jobModel';
import { NO_ACTOR } from '../../../../../src/domain/enterprise/actorRef';

export { SimulatedKill };

// ---- evidence double ------------------------------------------------------------------------------------------------------------------------------

export class EvidenceIntegrityError extends Error { readonly code = 'INTEGRITY_FAILURE'; constructor(m: string) { super(m); this.name = 'EvidenceIntegrityError'; } }
export interface SealRecord { manifestHash: string; coverageState: CoverageState; reason: string | null }
export interface CommitRecord { generation: number; datasets: Record<string, string>; runHash: string }

export class EvidenceDouble {
  readonly chunks = new Map<string, string>();
  readonly sealed = new Map<string, SealRecord>();
  readonly committed = new Map<string, CommitRecord>();
  private readonly fence = new Map<string, number>();
  readonly counters = { chunkWrites: 0, idempotentChunkWrites: 0, sealWrites: 0, commits: 0, noopCommits: 0 };
  constructor(private readonly gate: WriteFaultGate) {}
  readChunk(jobId: string, kind: string, index: number): string | null { this.gate.assertAlive(); return this.chunks.get(`${jobId}:${kind}:${index}`) ?? null; }
  chunkTexts(jobId: string, kind: string): string[] { const out: string[] = []; for (let i = 0; ; i++) { const t = this.chunks.get(`${jobId}:${kind}:${i}`); if (t === undefined) return out; out.push(t); } }
  writeChunk(jobId: string, kind: string, index: number, text: string): 'WRITTEN' | 'IDEMPOTENT' {
    return this.gate.write<'WRITTEN' | 'IDEMPOTENT'>(`chunk:${kind}:${index}`, () => {
      const key = `${jobId}:${kind}:${index}`;
      const cur = this.chunks.get(key);
      if (cur === undefined) { this.chunks.set(key, text); this.counters.chunkWrites++; return { value: 'WRITTEN', applied: true }; }
      if (cur !== text) throw new EvidenceIntegrityError(`chunk ${key} exists with a different hash`);
      this.counters.idempotentChunkWrites++;
      return { value: 'IDEMPOTENT', applied: false };
    });
  }
  seal(jobId: string, kind: string, rec: SealRecord): void {
    this.gate.write<void>(`seal:${kind}`, () => {
      const key = `${jobId}:${kind}`;
      const cur = this.sealed.get(key);
      if (cur && JSON.stringify(cur) !== JSON.stringify(rec)) throw new EvidenceIntegrityError(`dataset ${key} sealed differently`);
      if (!cur) { this.sealed.set(key, rec); this.counters.sealWrites++; }
      return { value: undefined, applied: !cur };
    });
  }
  /** Fenced, idempotent commit. A lower generation than one already seen is refused (a zombie); an equal commit is a no-op. */
  commit(jobId: string, generation: number, kinds: readonly string[]): 'COMMITTED' | 'ALREADY_COMMITTED' | 'FENCED' | 'NOT_SEALED' {
    return this.gate.write<'COMMITTED' | 'ALREADY_COMMITTED' | 'FENCED' | 'NOT_SEALED'>('commit', () => {
      const seen = this.fence.get(jobId) ?? 0;
      if (generation < seen) return { value: 'FENCED', applied: false };
      this.fence.set(jobId, generation);
      const datasets: Record<string, string> = {};
      for (const k of kinds) { const s = this.sealed.get(`${jobId}:${k}`); if (!s) return { value: 'NOT_SEALED', applied: false }; datasets[k] = s.manifestHash; }
      const run: CommitRecord = { generation, datasets, runHash: sha256Hex(canonicalJson(datasets)) };
      const cur = this.committed.get(jobId);
      if (cur) { if (cur.runHash !== run.runHash) throw new EvidenceIntegrityError('run committed with different content'); this.counters.noopCommits++; return { value: 'ALREADY_COMMITTED', applied: false }; }
      this.committed.set(jobId, run); this.counters.commits++;
      return { value: 'COMMITTED', applied: true };
    });
  }
  /** Everything that proves two runs produced identical evidence. */
  digest(jobId: string): string {
    const c = this.committed.get(jobId);
    const chunks = [...this.chunks.entries()].filter(([k]) => k.startsWith(`${jobId}:`)).sort(([a], [b]) => (a < b ? -1 : 1));
    return sha256Hex(canonicalJson({ datasets: c?.datasets ?? null, runHash: c?.runHash ?? null, chunks }));
  }
  chunkCountOf(jobId: string): number { return [...this.chunks.keys()].filter(k => k.startsWith(`${jobId}:`)).length; }
}

// ---- simulated collector (BatchExecutor) ----------------------------------------------------------------------------------------------------------

type MaybeP<T> = T | Promise<T>;
/** What the simulated collector needs from an evidence store: the in-memory double (synchronous) or the KVS-backed one (asynchronous). */
export interface EvidenceLike {
  readChunk(jobId: string, kind: string, index: number): MaybeP<string | null>;
  chunkTexts(jobId: string, kind: string): MaybeP<string[]>;
  writeChunk(jobId: string, kind: string, index: number, text: string): MaybeP<'WRITTEN' | 'IDEMPOTENT'>;
  seal(jobId: string, kind: string, rec: SealRecord): MaybeP<void>;
  commit(jobId: string, generation: number, kinds: readonly string[]): MaybeP<'COMMITTED' | 'ALREADY_COMMITTED' | 'FENCED' | 'NOT_SEALED'>;
}
export interface SimExecutorOptions { world: World; evidence: EvidenceLike; contextKind: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; onBatchStart?: (n: number, ctx: BatchContext) => Promise<void> | void; pageSize?: number; mappingBatch?: number }

export class SimExecutor implements BatchExecutor {
  batches = 0;
  private readonly planItems: Map<string, ReturnType<typeof planCollection>['items'][number]>;
  constructor(private readonly o: SimExecutorOptions) {
    this.planItems = new Map(planCollection({ contextKind: o.contextKind, collectionKind: 'FULL', appReadability: { permissionSchemes: 'SUPPORTED', projectSchemeMapping: 'SUPPORTED', projectRoles: 'SUPPORTED' } }).items.map(i => [i.kind, i]));
  }
  private get page(): number { return this.o.pageSize ?? 50; }

  private next(cp: Checkpoint, key: ProgressKey, patch: Partial<DatasetProgress>, ctx: BatchContext, before: { calls: number; points: number; r429: number; retries: number }): Checkpoint {
    const s = ctx.governor.stats;
    const r = buildCheckpoint({
      jobId: cp.jobId, planHash: cp.planHash, batchIndex: cp.batchIndex + 1, datasets: { ...cp.datasets, [key]: { ...cp.datasets[key], ...patch } },
      counters: { jiraCalls: cp.counters.jiraCalls + (s.requests - before.calls), pointsEstimated: cp.counters.pointsEstimated + (s.pointsCharged - before.points), retries: cp.counters.retries + (s.retries - before.retries), http429: cp.counters.http429 + (s.burst429 + s.quota429 - before.r429), batches: cp.counters.batches + 1 },
      bufferHash: null,
    });
    if (!r.ok) throw new Error(`sim checkpoint invalid: ${(r.errors ?? []).join(',')}`);
    return r.value;
  }

  private chunkText(jobId: string, kind: ProgressKey, index: number, items: unknown[]): string { return canonicalJson({ datasetId: deriveDatasetId(jobId, kind as any), index, items }); }

  private async seal(job: JobRecord, key: ProgressKey, facts: DatasetFacts, cp: Checkpoint): Promise<Partial<DatasetProgress>> {
    const item = this.planItems.get(key as any)!;
    const rec = finalizeDatasetCoverage(item, facts, { nowMs: this.o.world.clock.now(), readAtMs: this.o.world.clock.now() }, this.o.contextKind);
    const texts = await this.o.evidence.chunkTexts(job.jobId, key);
    const manifestHash = datasetHashOf(texts.map((t, i) => ({ index: i, byteLength: t.length, sha256: sha256Hex(t), count: 1 })) as any);
    await this.o.evidence.seal(job.jobId, key, { manifestHash, coverageState: rec.state, reason: rec.reason });
    return { status: 'SEALED', sealedManifestHash: manifestHash, coverageState: rec.state, coverageReason: rec.reason };
  }

  async runBatch(ctx: BatchContext): Promise<BatchOutcome> {
    this.batches++;
    if (this.o.onBatchStart) await this.o.onBatchStart(this.batches, ctx);
    const { job, checkpoint: cp, governor: gov } = ctx;
    const key = nextPendingKey(cp, COLLECTION_ORDER.filter(k => job.plan.datasets.includes(k)));
    if (key === null) throw new Error('runBatch called on a finished checkpoint');
    const p = cp.datasets[key];
    const jira = this.o.world.jira;
    const before = { calls: gov.stats.requests, points: gov.stats.pointsCharged, r429: gov.stats.burst429 + gov.stats.quota429, retries: gov.stats.retries };
    const startAt = p.cursor && p.cursor.kind === 'OFFSET' ? p.cursor.startAt : 0;
    const park = (out: Awaited<ReturnType<QuotaGovernor['execute']>>): BatchOutcome | null => {
      if (out.kind === 'WAIT_QUOTA') return { kind: 'WAIT_QUOTA', checkpoint: cp, resumeAfterMs: out.resumeAfterMs, reason: out.reason };
      if (out.kind === 'RETRY_LATER') return { kind: 'RETRY', checkpoint: cp, delayMs: out.delayMs, code: out.code };
      return null;
    };
    const fail = (code: string): BatchOutcome => ({ kind: 'PROGRESS', checkpoint: this.next(cp, key, { status: 'FAILED', failureCode: code }, ctx, before) });

    if (key === 'accounts') {
      const out = await gov.execute({ endpoint: 'users/search', call: () => jira.asApp().requestJira(`/rest/api/3/users/search?startAt=${startAt}&maxResults=${this.page}`) as any });
      const parked = park(out); if (parked) return parked;
      if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`);
      const arr = (out as { body: unknown }).body as Array<{ accountId: string; accountType: string; active: boolean }>;
      if (arr.length === 0) {
        const sealed = await this.seal(job, key, { kind: 'accounts', endedOnEmptyPage: true, anomaly: p.anomaly, failureCode: null, interrupted: false }, cp);
        return { kind: 'PROGRESS', checkpoint: this.next(cp, key, sealed, ctx, before) };
      }
      const fingerprint = sha256Hex(canonicalJson(arr.map(a => a.accountId)));      // page identity only (never stored); compared with the previous page
      const repeated = p.lastChunkSha256 === fingerprint;
      await this.o.evidence.writeChunk(job.jobId, key, p.chunksWritten, this.chunkText(job.jobId, key, p.chunksWritten, arr.map(a => ({ accountType: a.accountType, active: a.active }))));
      const patch: Partial<DatasetProgress> = { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt: startAt + arr.length }, chunksWritten: p.chunksWritten + 1, recordsCollected: p.recordsCollected + arr.length, lastChunkSha256: fingerprint, anomaly: repeated ? 'REPEATED_PAGE' : p.anomaly };
      if (repeated) Object.assign(patch, await this.seal(job, key, { kind: 'accounts', endedOnEmptyPage: false, anomaly: 'REPEATED_PAGE', failureCode: null, interrupted: false }, cp));
      return { kind: 'PROGRESS', checkpoint: this.next(cp, key, patch, ctx, before) };
    }

    if (key === 'projects') {
      const out = await gov.execute({ endpoint: 'project/search', call: () => jira.asApp().requestJira(`/rest/api/3/project/search?startAt=${startAt}&maxResults=${this.page}`) as any });
      const parked = park(out); if (parked) return parked;
      if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`);
      const body = (out as { body: any }).body;
      const values: any[] = Array.isArray(body?.values) ? body.values : [];
      const collected = p.recordsCollected + values.length;
      const verdict = projectPageVerdict(collected, values.length, body?.isLast, body?.total);
      if (values.length > 0) await this.o.evidence.writeChunk(job.jobId, key, p.chunksWritten, this.chunkText(job.jobId, key, p.chunksWritten, values.map(v => ({ projectId: String(v.id), key: v.key, name: v.name, style: v.style }))));
      const patch: Partial<DatasetProgress> = { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt: startAt + values.length }, chunksWritten: p.chunksWritten + (values.length > 0 ? 1 : 0), recordsCollected: collected, anomaly: verdict.anomaly };
      if (verdict.next === 'END' || verdict.anomaly) {
        let comparison: Extract<DatasetFacts, { kind: 'projects' }>['adminComparison'] = null;
        if (this.o.contextKind === 'ADMIN_INITIATED' && !verdict.anomaly) {
          const ids = new Set<string>((await this.o.evidence.chunkTexts(job.jobId, key)).flatMap(t => (JSON.parse(t).items as any[]).map(i => i.projectId)));
          const adminIds = new Set<string>(); let at = 0; let failure: string | null = null; let anomaly: string | null = null;
          for (let guard = 0; guard < 1000; guard++) {
            const r = await gov.execute({ endpoint: 'project/search', call: () => jira.asUser().requestJira(`/rest/api/3/project/search?startAt=${at}&maxResults=${this.page}`) as any });
            const pk = park(r); if (pk) return pk;
            if (r.kind === 'HTTP_FAILURE') { failure = `HTTP_${r.status}`; break; }
            const b = (r as { body: any }).body; const vs: any[] = Array.isArray(b?.values) ? b.values : [];
            vs.forEach(v => adminIds.add(String(v.id))); at += vs.length;
            const v2 = projectPageVerdict(adminIds.size, vs.length, b?.isLast, b?.total);
            if (v2.anomaly) { anomaly = v2.anomaly; break; }
            if (v2.next === 'END') break;
          }
          const notVisible = [...adminIds].filter(i => !ids.has(i)).length, appOnly = [...ids].filter(i => !adminIds.has(i)).length;
          comparison = { attempted: true, failureCode: failure, anomaly, sameProjectIds: notVisible === 0 && appOnly === 0, notVisibleToAppCount: notVisible, appOnlyCount: appOnly };
        }
        Object.assign(patch, await this.seal(job, key, { kind: 'projects', paginationEnded: true, anomaly: verdict.anomaly, failureCode: null, interrupted: false, adminComparison: comparison }, cp));
      }
      return { kind: 'PROGRESS', checkpoint: this.next(cp, key, patch, ctx, before) };
    }

    if (key === 'permissionSchemes') {
      const out = await gov.execute({ endpoint: 'permissionscheme', call: () => jira.asUser().requestJira('/rest/api/3/permissionscheme?expand=all') as any });
      const parked = park(out); if (parked) return parked;
      if (out.kind === 'HTTP_FAILURE') return fail(`HTTP_${out.status}`);
      const schemes: any[] = (out as { body: any }).body?.permissionSchemes ?? [];
      await this.o.evidence.writeChunk(job.jobId, key, 0, this.chunkText(job.jobId, key, 0, schemes.map(s => ({ id: s.id, name: s.name, grants: (s.permissions ?? []).length }))));
      const sealed = await this.seal(job, key, { kind: 'permissionSchemes', schemesRead: schemes.length, failureCode: null }, cp);
      return { kind: 'PROGRESS', checkpoint: this.next(cp, key, { ...sealed, cursor: { kind: 'OFFSET', startAt: schemes.length }, chunksWritten: 1, recordsCollected: schemes.length }, ctx, before) };
    }

    if (key === 'projectSchemeMapping') {
      const projects = (await this.o.evidence.chunkTexts(job.jobId, 'projects')).flatMap(t => (JSON.parse(t).items as any[]));
      const size = this.o.mappingBatch ?? 10;
      const slice = projects.slice(startAt, startAt + size);
      // the projects of one batch are read CONCURRENTLY through the governor (concurrency 6 by default, stepped down on near-limit and burst signals)
      const results = await Promise.all(slice.map(pr => gov.execute({ endpoint: 'project/{key}/permissionscheme', call: () => jira.asUser().requestJira(`/rest/api/3/project/${pr.key}/permissionscheme`) as any })));
      for (const r of results) { const pk = park(r); if (pk) return pk; }
      const items: any[] = slice.map((pr, i) => { const r = results[i]; return r.kind === 'OK' ? { projectId: pr.projectId, schemeId: String((r.body as any).id) } : { projectId: pr.projectId, error: r.kind === 'HTTP_FAILURE' ? r.code : r.kind }; });
      if (items.length > 0) await this.o.evidence.writeChunk(job.jobId, key, p.chunksWritten, this.chunkText(job.jobId, key, p.chunksWritten, items));
      const done = startAt + slice.length >= projects.length;
      const patch: Partial<DatasetProgress> = { status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt: startAt + slice.length }, chunksWritten: p.chunksWritten + (items.length > 0 ? 1 : 0), recordsCollected: p.recordsCollected + items.length };
      if (done) {
        const all = (await this.o.evidence.chunkTexts(job.jobId, key)).flatMap(t => JSON.parse(t).items as any[]);
        const failed = all.filter(i => i.error).length;
        Object.assign(patch, await this.seal(job, key, { kind: 'projectSchemeMapping', attempted: all.length, read: all.length - failed, failed, interrupted: false, failureCode: null }, cp));
      }
      return { kind: 'PROGRESS', checkpoint: this.next(cp, key, patch, ctx, before) };
    }
    throw new Error(`sim executor has no step for ${key}`);
  }

  async commitRun(ctx: { job: JobRecord; holder: { holderId: string; generation: number } }) {
    const r = await this.o.evidence.commit(ctx.job.jobId, ctx.holder.generation, ctx.job.plan.datasets);
    if (r === 'COMMITTED' || r === 'ALREADY_COMMITTED') return { kind: 'COMMITTED' as const };
    return { kind: 'FAIL' as const, code: r === 'FENCED' ? 'COMMIT_FENCED' : 'COMMIT_NOT_SEALED' };
  }
}

// ---- queue adapter over the harness FakeQueue -----------------------------------------------------------------------------------------------------

/** QueueAdapter implemented on the harness FakeQueue (at-least-once, duplicate delivery, no ordering, delay <= 900 s, cyclic-push limit, event size limits). */
export class HarnessQueueAdapter implements QueueAdapter {
  readonly pushed: Array<{ events: WakeEvent[]; delayInSeconds: number }> = [];
  constructor(readonly queue: FakeQueue) {}
  async push(events: readonly WakeEvent[], opts: { delayInSeconds?: number } = {}): Promise<{ eventIds: string[] }> {
    this.pushed.push({ events: [...events], delayInSeconds: opts.delayInSeconds ?? 0 });
    return { eventIds: this.queue.push([...events], opts) };
  }
}

// ---- the rig ----------------------------------------------------------------------------------------------------------------------------------------

export interface RigOptions {
  tenant?: TenantSpec; pool?: JiraQuotaPool; contextKind?: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; hourlyCap?: number; startMs?: number; installationKey?: string; holderId?: string;
  datasets?: ProgressKey[]; onBatchStart?: SimExecutorOptions['onBatchStart']; pageSize?: number; mappingBatch?: number; burst?: boolean;
  governorConfig?: ConstructorParameters<typeof QuotaGovernor>[0]['config']; limits?: Partial<PlatformLimits>;
  /** Share an existing store, evidence and gate (a second runner on the same installation). */
  shared?: { store: JobStore; evidence: EvidenceLike; gate: WriteFaultGate; world: World };
}

export const SMALL_TENANT = customSpec('small', { name: 'lane2-small', users: 120, projects: 25, hiddenFromApp: 0, schemes: 3, shortPageRate: 0.1 });
export const FOUR: ProgressKey[] = ['accounts', 'projects', 'permissionSchemes', 'projectSchemeMapping'];

export function makeRig(o: RigOptions = {}) {
  const world = o.shared?.world ?? createWorld({ tenant: o.tenant ?? SMALL_TENANT, pool: o.pool, startMs: o.startMs, limits: o.limits, jira: { burst: o.burst ?? true } });
  const gate = o.shared?.gate ?? new WriteFaultGate();
  const store = o.shared?.store ?? new InMemoryJobStore(gate);
  const evidence = (o.shared?.evidence ?? new EvidenceDouble(gate)) as EvidenceDouble;
  const contextKind = o.contextKind ?? 'ADMIN_INITIATED';
  const clock = { nowMs: () => world.clock.now() };
  const key = o.installationKey ?? 'inst-slot-A';
  const rng = rngFor('lane2-governor', key, o.holderId ?? 'h');
  const flags = { collectionEnabled: true, scheduleEnabled: true };
  const state = { deletion: false };
  const cap = o.hourlyCap ?? 1_000_000_000;   // the installation's own hourly cap; default: effectively unlimited (tests opt in)
  const governors: QuotaGovernor[] = [];
  const makeGovernor = (initial: any, _classCap: number) => { const g = new QuotaGovernor({ clock, sleep: ms => world.clock.sleep(ms), random: () => rng.next(), installationKey: key, hourlyPointCap: cap, initialState: initial, config: o.governorConfig }); governors.push(g); return g; };
  const executor = new SimExecutor({ world, evidence, contextKind, onBatchStart: o.onBatchStart, pageSize: o.pageSize, mappingBatch: o.mappingBatch });
  const harnessQueue = world.queue(async () => undefined, { consumerTimeoutMs: 300_000 });
  const adapter = new HarnessQueueAdapter(harnessQueue);
  const runnerDeps: RunnerDeps = {
    store, clock, queue: adapter, executor, holderId: o.holderId ?? 'holder-A', limits: COLLECTION_PLATFORM_LIMITS, sizeClass: () => 'small',
    flags: async () => flags, deletionInProgress: async () => state.deletion, makeGovernor,
  };
  const runner = new CollectionRunner(runnerDeps);
  harnessQueue.setConsumer(async ({ body }) => { await runner.handleWake(body); });
  const datasets = o.datasets ?? FOUR;
  const admission: AdmissionDeps = { store, clock, tenantSlot: key, flags: async () => flags, deletionInProgress: async () => state.deletion, planFor: () => ({ datasets, notAttempted: [] }), sizeClass: () => 'small' };
  const admit = async (id = 'req-0000001', kind: 'SHALLOW' | 'FULL' = 'FULL', req?: AdmissionRequest) => requestCollection(admission, req ?? { source: 'MANUAL', clientRequestId: id, collectionKind: kind, auth: { allow: true, capability: 'COLLECT' }, actor: NO_ACTOR });
  const wake = (job: JobRecord, hop = 0): WakeEvent => ({ ...wakeFor(job), hop });
  const handle = (ev: unknown) => world.clock.run(() => runner.handleWake(ev));
  const stored = (jobId: string): JobRecord => { const j = (store as InMemoryJobStore).rawJob(jobId); if (!j) throw new Error('no such job'); return j; };
  return { world, gate, store, evidence, executor, runner, runnerDeps, adapter, harnessQueue, flags, state, admit, wake, handle, stored, makeGovernor, clock, admission, key, governors };
}
export type Rig = ReturnType<typeof makeRig>;
export { COLLECTION_POLICY };


/** Many installations on ONE virtual clock and ONE shared points pool (the documented default: 65,000 points per hour for all tenants of the app). */
export function makeFleet(o: { count: number; spec: TenantSpec; specs?: TenantSpec[]; hourlyCaps?: number[]; pool: JiraQuotaPool; startMs?: number; hourlyCap?: number; datasets?: ProgressKey[]; limits?: Partial<PlatformLimits>; contextKind?: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; governorConfig?: RigOptions['governorConfig'] }) {
  const base = createWorld({ tenant: o.spec, pool: o.pool, startMs: o.startMs, limits: o.limits });
  const rigs: Rig[] = [];
  for (let i = 0; i < o.count; i++) {
    const tenant = generateTenant(o.specs ? o.specs[i] : o.spec, { seed: `fleet-${i}` });
    const jira = new FakeJira(base, tenant, { pool: o.pool, name: `t${i}` });
    const world = { ...base, jira } as unknown as World;
    const gate = new WriteFaultGate();
    rigs.push(makeRig({ shared: { world, gate, store: new InMemoryJobStore(gate), evidence: new EvidenceDouble(gate) }, installationKey: `inst-${i}`, holderId: `h-${i}`, hourlyCap: o.hourlyCaps ? o.hourlyCaps[i] : o.hourlyCap, datasets: o.datasets, contextKind: o.contextKind, governorConfig: o.governorConfig }));
  }
  return { base, rigs, pool: o.pool };
}
