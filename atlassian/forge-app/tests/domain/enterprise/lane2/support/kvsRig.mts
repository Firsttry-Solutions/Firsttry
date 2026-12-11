/**
 * Forge-KVS-backed adapters for the Lane 2 plane, running on the harness FakeKvs (the double that ENFORCES the documented KVS and Custom Entity limits, numbers
 * every WRITE and lets the harness fault plan fail or KILL the invocation at write N, before or after it is applied).
 *
 * `FtlockJobStore` implements the JobStore contract with Custom Entity records changed ONLY by conditional transactions on the integer attribute `generation`
 * (= the job `seq` or the control `version`), which is exactly how infra/kvlock.ts does compare-and-set today. The entity declared in manifest.yml that the harness
 * knows is `ftlock`; the production adapter will use a dedicated `ftjob` entity (requested change: the integration owner adds it). The job JSON travels in the
 * string attribute `purpose`: a TEST-ONLY stand-in so that no manifest change is needed to prove the contract.
 * `KvsEvidence` implements the evidence double's methods on plain keys with FAIL_IF_EXISTS (equal content = idempotent success) and a fenced commit through an entity
 * conditional transaction.
 * Limitation (stated, not hidden): the harness entity API has no query, so `listActiveJobs` serves the ids this adapter instance has seen. The pump scan over a real
 * entity query is HOSTED_UNVERIFIED.
 */
import { Filter, FilterConditions } from '../../../../support/scale/index.mts';
import { canonicalJson, sha256Hex } from '../../../../../src/domain/enterprise/canonical';
import { validateJobRecord, type JobRecord } from '../../../../../src/domain/enterprise/collection/jobModel';
import { initialControl, validateControl, type InstallationControl } from '../../../../../src/domain/enterprise/collection/installationControl';
import type { CasControlResult, CasJobResult, CreateResult, InspectResult, JobStore } from '../../../../../src/domain/enterprise/collection/jobStore';
import { COLLECTION_POLICY, isTerminalForList } from './kvsHelpers.mts';
import type { SealRecord, EvidenceLike } from './rig.mts';
import { EvidenceIntegrityError } from './rig.mts';

const ENTITY = 'ftlock';
const isExists = (e: any): boolean => e?.code === 'KEY_ALREADY_EXISTS' || e?.responseDetails?.status === 409;
const isConditionFailed = (e: any): boolean => e?.code === 'TRANSACTION_CONDITION_FAILED';
const cond = (n: number) => new Filter<any>().and('generation', FilterConditions.equalTo(n));
const wrap = (kind: string, generation: number, json: string) => ({ owner: kind, generation, acquiredAt: 0, expiresAt: 0, purpose: json });

export class FtlockJobStore implements JobStore {
  private readonly known = new Set<string>();
  constructor(private readonly kvs: any) {}
  private entity() { return this.kvs.entity(ENTITY); }

  async createJob(job: JobRecord): Promise<CreateResult> {
    const v = validateJobRecord(job); if (!v.ok) throw new Error(`JOB_RECORD_REJECTED:${(v.errors ?? [])[0]}`);
    try { await this.entity().set(`job:${v.value.jobId}`, wrap('ftjob', v.value.seq, JSON.stringify(v.value)), { keyPolicy: 'FAIL_IF_EXISTS' }); this.known.add(v.value.jobId); return { created: true }; }
    catch (e) { if (!isExists(e)) throw e; }
    const ex = await this.inspectJob(v.value.jobId);
    if (ex.status !== 'OK') throw new Error('STORED_JOB_CORRUPT');
    return { created: false, existing: ex.job as JobRecord };
  }
  async inspectJob(jobId: string): Promise<InspectResult> {
    const raw = await this.entity().get(`job:${jobId}`);
    if (raw === undefined) return { status: 'MISSING' };
    this.known.add(jobId);
    const v = validateJobRecord(JSON.parse(raw.purpose));
    return v.ok ? { status: 'OK', job: v.value } : { status: 'CORRUPT', errors: (v.errors ?? []).slice(0, 5) };
  }
  async getJob(jobId: string): Promise<JobRecord | null> {
    const i = await this.inspectJob(jobId);
    if (i.status === 'CORRUPT') throw new Error(`STORED_JOB_CORRUPT:${i.errors?.[0]}`);
    return i.status === 'OK' ? (i.job as JobRecord) : null;
  }
  async listCorruptJobIds(limit: number): Promise<string[]> {
    const out: string[] = [];
    for (const id of [...this.known].sort()) { if ((await this.inspectJob(id)).status === 'CORRUPT') out.push(id); }
    return out.slice(0, limit);
  }
  async casJob(expectedSeq: number, next: JobRecord): Promise<CasJobResult> {
    const v = validateJobRecord(next); if (!v.ok) throw new Error(`JOB_RECORD_REJECTED:${(v.errors ?? [])[0]}`);
    if (v.value.seq !== expectedSeq + 1) return { ok: false, current: (await this.getJob(v.value.jobId)) };
    try { await this.kvs.transact().set(`job:${v.value.jobId}`, wrap('ftjob', v.value.seq, JSON.stringify(v.value)), { entityName: ENTITY, conditions: cond(expectedSeq) }).execute(); return { ok: true }; }
    catch (e) { if (!isConditionFailed(e)) throw e; }
    return { ok: false, current: await this.getJob(v.value.jobId) };
  }
  async listActiveJobs(limit: number): Promise<JobRecord[]> {
    const out: JobRecord[] = [];
    for (const id of [...this.known]) { const i = await this.inspectJob(id); if (i.status === 'OK' && !isTerminalForList((i.job as JobRecord).state)) out.push(i.job as JobRecord); }
    return out.sort((a, b) => a.createdAtMs - b.createdAtMs || (a.jobId < b.jobId ? -1 : 1)).slice(0, limit);
  }
  async getControl(): Promise<InstallationControl> {
    const raw = await this.entity().get('control');
    if (raw === undefined) return initialControl(COLLECTION_POLICY.defaultConcurrency);
    const v = validateControl(JSON.parse(raw.purpose)); if (!v.ok) throw new Error(`STORED_CONTROL_CORRUPT:${(v.errors ?? [])[0]}`);
    return v.value;
  }
  async casControl(expectedVersion: number, next: InstallationControl): Promise<CasControlResult> {
    const v = validateControl(next); if (!v.ok) throw new Error(`CONTROL_REJECTED:${(v.errors ?? [])[0]}`);
    if (v.value.version !== expectedVersion + 1) return { ok: false, current: await this.getControl() };
    const value = wrap('ftctl', v.value.version, JSON.stringify(v.value));
    if (expectedVersion === 0) {
      try { await this.entity().set('control', value, { keyPolicy: 'FAIL_IF_EXISTS' }); return { ok: true }; } catch (e) { if (!isExists(e)) throw e; }
      return { ok: false, current: await this.getControl() };
    }
    try { await this.kvs.transact().set('control', value, { entityName: ENTITY, conditions: cond(expectedVersion) }).execute(); return { ok: true }; }
    catch (e) { if (!isConditionFailed(e)) throw e; }
    return { ok: false, current: await this.getControl() };
  }
}

export class KvsEvidence implements EvidenceLike {
  constructor(private readonly kvs: any) {}
  async readChunk(jobId: string, kind: string, index: number): Promise<string | null> { const v = await this.kvs.get(`ev:c:${jobId}:${kind}:${index}`); return v === undefined ? null : (v as string); }
  async chunkTexts(jobId: string, kind: string): Promise<string[]> { const out: string[] = []; for (let i = 0; ; i++) { const t = await this.readChunk(jobId, kind, i); if (t === null) return out; out.push(t); } }
  async writeChunk(jobId: string, kind: string, index: number, text: string): Promise<'WRITTEN' | 'IDEMPOTENT'> {
    const key = `ev:c:${jobId}:${kind}:${index}`;
    try { await this.kvs.set(key, text, { keyPolicy: 'FAIL_IF_EXISTS' }); return 'WRITTEN'; } catch (e) { if (!isExists(e)) throw e; }
    const cur = await this.kvs.get(key);
    if (cur !== text) throw new EvidenceIntegrityError(`chunk ${key} exists with a different hash`);
    return 'IDEMPOTENT';
  }
  async seal(jobId: string, kind: string, rec: SealRecord): Promise<void> {
    const key = `ev:s:${jobId}:${kind}`;
    try { await this.kvs.set(key, rec, { keyPolicy: 'FAIL_IF_EXISTS' }); return; } catch (e) { if (!isExists(e)) throw e; }
    const cur = await this.kvs.get(key);
    if (JSON.stringify(cur) !== JSON.stringify(rec)) throw new EvidenceIntegrityError(`dataset ${key} sealed differently`);
  }
  async commit(jobId: string, generation: number, kinds: readonly string[]): Promise<'COMMITTED' | 'ALREADY_COMMITTED' | 'FENCED' | 'NOT_SEALED'> {
    const datasets: Record<string, string> = {};
    for (const k of kinds) { const s = await this.kvs.get(`ev:s:${jobId}:${k}`); if (!s) return 'NOT_SEALED'; datasets[k] = (s as SealRecord).manifestHash; }
    const runHash = sha256Hex(canonicalJson(datasets));
    const key = `commit:${jobId}`;
    for (let i = 0; i < 4; i++) {
      const cur = await this.kvs.entity(ENTITY).get(key);
      if (cur === undefined) {
        try { await this.kvs.entity(ENTITY).set(key, wrap('ftcommit', generation, JSON.stringify({ runHash, datasets })), { keyPolicy: 'FAIL_IF_EXISTS' }); return 'COMMITTED'; } catch (e) { if (!isExists(e)) throw e; continue; }
      }
      if (generation < cur.generation) return 'FENCED';
      if (JSON.parse(cur.purpose).runHash !== runHash) throw new EvidenceIntegrityError('run committed with different content');
      if (generation === cur.generation) return 'ALREADY_COMMITTED';
      try { await this.kvs.transact().set(key, wrap('ftcommit', generation, cur.purpose), { entityName: ENTITY, conditions: cond(cur.generation) }).execute(); return 'ALREADY_COMMITTED'; } catch (e) { if (!isConditionFailed(e)) throw e; }
    }
    throw new Error('COMMIT_CONTENTION');
  }
  /** Everything that proves two runs produced identical evidence (read through the raw inspection API: no limits, no faults). */
  digest(raw: { rawKeys(prefix?: string): string[]; rawGet<T = any>(key: string): T | undefined; entityRaw<T = any>(name: string, key: string): T | undefined }, jobId: string): string {
    const chunks = raw.rawKeys(`ev:c:${jobId}:`).map(k => [k, raw.rawGet<string>(k)] as [string, string]);
    const seals = raw.rawKeys(`ev:s:${jobId}:`).map(k => [k, raw.rawGet(k)]);
    const c = raw.entityRaw(ENTITY, `commit:${jobId}`);
    return sha256Hex(canonicalJson({ chunks, seals, run: c ? JSON.parse(c.purpose) : null }));
  }
}

// ---- rig on the harness FakeKvs -----------------------------------------------------------------------------------------------------------------------

import { makeRig, SMALL_TENANT, type RigOptions } from './rig.mts';
import { WriteFaultGate } from '../../../../../src/domain/enterprise/collection/jobStore';
import type { World } from '../../../../support/scale/index.mts';
import { createWorld } from '../../../../support/scale/index.mts';

export function makeKvsRig(o: RigOptions = {}) {
  const world: World = createWorld({ tenant: o.tenant ?? SMALL_TENANT, pool: o.pool, startMs: o.startMs, autoDrive: true, jira: { burst: o.burst ?? true } });   // autoDrive: tests call the KVS-backed store directly (admission, inspection) outside an invocation
  const store = new FtlockJobStore(world.kvs.kvs);
  const evidence = new KvsEvidence(world.kvs.kvs);
  const rig = makeRig({ ...o, shared: { world, gate: new WriteFaultGate(), store: store as any, evidence } });
  const readJob = (jobId: string): JobRecord => { const raw = world.kvs.entityRaw<any>(ENTITY, `job:${jobId}`); if (!raw) throw new Error('no such job'); return JSON.parse(raw.purpose) as JobRecord; };
  const digest = (jobId: string) => evidence.digest(world.kvs, jobId);
  /** KVS write operations performed so far (every set, delete, transact and entity write). */
  const writesSoFar = () => world.meter.writeOps().length;
  return { ...rig, world, store, evidence, readJob, digest, writesSoFar };
}
export type KvsRig = ReturnType<typeof makeKvsRig>;
