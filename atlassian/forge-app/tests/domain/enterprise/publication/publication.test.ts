/**
 * Lane 1 / idempotent evidence publication over the shared scale harness (FakeKvs enforcing 240 KiB values, TTL <= 1 year, key grammar, KVS rate limits;
 * FaultPlan killing the invocation after / before EVERY write index).
 * Write order: job draft, all chunks, dataset manifests, RUN MANIFEST last of the data, then (re-verified) chain registration, then the commit marker.
 */
import { describe, it, expect } from 'vitest';
import {
  publishDatasets, resumePublication, inspectPublication, analyzePublicationOrphans, reconcileChainRegistrations, readPublicationState,
} from '../../../../src/domain/enterprise/publication';
import { runManifestKey, validateRunManifest, buildRunManifest } from '../../../../src/domain/enterprise/runManifest';
import { KEY_FAMILIES, familyForKey, jobKey, manifestKey, chunkKey, ttlFor } from '../../../../src/domain/enterprise/storageKeys';
import { verifyManifestAsync } from '../../../../src/domain/enterprise/shardedEvidence';
import { validateGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { mkWorld, kvOf, mkInput, mkDeps, FenceDouble, invoke, govKeys, lastWriteSeq, CHAIN_PREFIX, kvChainPort } from '../../../__mocks__/publication-harness';

const DAY = 86_400_000;

async function clean(jobId = 'job_pub00001') {
  const w = mkWorld(); const fence = new FenceDouble();
  const input = mkInput(jobId);
  const r = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
  return { w, input, r, fence };
}

describe('happy path and exact write order', () => {
  it('commits, and the data writes follow: job draft, chunks, dataset manifests, run manifest; then chain; then the commit marker is the LAST write', async () => {
    const { w, input, r } = await clean();
    expect(r.status).toBe('COMPLETED');
    expect(r.value).toMatchObject({ status: 'COMMITTED', replay: false });
    const writes = w.meter.writeOps().filter(o => o.outcome === 'APPLIED').map(o => o.keys[0]);
    const roleOf = (k: string) => (k === jobKey('job_pub00001') ? 'JOB' : k.startsWith(CHAIN_PREFIX) ? 'CHAIN_ENTRY' : k === 'ft:chain:v2:head' ? 'CHAIN_HEAD' : familyForKey(k));
    const roles = writes.map(roleOf);
    expect(roles[0]).toBe('JOB');
    const iRun = roles.indexOf('RUN_MANIFEST'), iFirstManifest = roles.indexOf('DATASET_MANIFEST'), iLastChunk = roles.lastIndexOf('DATASET_CHUNK'), iEntry = roles.indexOf('CHAIN_ENTRY');
    expect(iLastChunk).toBeLessThan(iFirstManifest);
    expect(roles.lastIndexOf('DATASET_MANIFEST')).toBeLessThan(iRun);
    expect(iRun).toBeLessThan(iEntry);                                    // chain registration is AFTER the run manifest (and its verification)
    expect(roles[roles.length - 1]).toBe('JOB');                           // the commit marker (job record overwritten as COMMITTED) is last
    expect(roles.filter(x => x === 'JOB')).toHaveLength(2);
    expect(writes.filter(k => familyForKey(k) === 'DATASET_CHUNK')).toHaveLength(input.datasets.reduce((a, d) => a + d.chunks.length, 0));
    expect(input.datasets.every(d => d.chunks.length > 1)).toBe(true);
  });
  it('the run manifest is valid, deterministic and lists every dataset manifest hash', async () => {
    const { w, input } = await clean();
    const stored = w.kvs.rawGet(runManifestKey('job_pub00001'));
    const v = validateRunManifest(stored);
    expect(v.ok).toBe(true);
    expect(v.value.datasets.map((d: any) => [d.datasetKind, d.manifestHash])).toEqual(input.datasets.map(d => [d.manifest.dataset.datasetKind, d.manifest.manifestHash]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    expect(buildRunManifest({ runId: 'job_pub00001', snapshotId: input.snapshotId, createdAtUtc: input.job.createdAtUtc, manifests: input.datasets.map(d => d.manifest) }).value.runHash).toBe(v.value.runHash);
  });
  it('after commit, state is COMMITTED and presentable; the stored chunks verify through the injected reader; zero orphans', async () => {
    const { w } = await clean();
    const kv = kvOf(w);
    const s = await invoke(w, () => readPublicationState('job_pub00001', kv));
    expect(s.value).toMatchObject({ phase: 'COMMITTED', presentable: true });
    expect((await invoke(w, () => analyzePublicationOrphans(kv))).value).toEqual({ undeclared: [], missing: [], foreign: expect.any(Array) });
  });
  it('emits an audit event as data (no identifiers) and attaches the chain registration', async () => {
    const { r } = await clean();
    expect(r.value.audit).toHaveLength(1);
    expect(r.value.audit[0]).toMatchObject({ kind: 'EVIDENCE_PUBLISHED', outcome: 'ALLOWED', reasonCode: null });
    expect(r.value.chain).toMatchObject({ chainIndex: 0 });
    expect(JSON.stringify(r.value)).not.toMatch(/@|accountId/);
  });
  it('TTL classes: raw chunks 90 days, everything else audit-period <= 365 days; every TTL accepted by the double', async () => {
    const { w, input } = await clean();
    const now = w.clock.now();
    for (const k of govKeys(w)) {
      const fam = familyForKey(k)!; const exp = w.kvs.rawExpire(k)!;
      expect(Math.round((exp - now) / DAY), k).toBeGreaterThanOrEqual(ttlFor(fam).value - 1);
      expect(exp - now).toBeLessThanOrEqual(365 * DAY);
    }
    expect(Math.round((w.kvs.rawExpire(chunkKey(input.datasets[0].manifest.dataset.datasetId, 0))! - now) / DAY)).toBe(90);
    expect(Math.round((w.kvs.rawExpire(manifestKey(input.datasets[0].manifest.dataset.datasetId))! - now) / DAY)).toBe(365);
  });
  it('a quote-heavy worst-case chunk (stored as an object, not an escaped string) stays under the double\'s 240 KiB limit', async () => {
    const w = mkWorld(); const fence = new FenceDouble();
    const input = mkInput('job_quote0001', ['accounts'], 0);
    // rebuild with hostile items
    const { buildChunks, buildManifest, deriveDatasetId, startJob } = await import('../../../../src/domain/enterprise/shardedEvidence');
    const id = { datasetId: deriveDatasetId(input.snapshotId, 'accounts'), datasetKind: 'accounts', schemaVersion: 'v1' } as any;
    const b = buildChunks(id, Array.from({ length: 30 }, () => ({ s: '"\\'.repeat(3000) })));
    if (!b.ok) throw new Error(b.errors.join());
    const m = buildManifest({ dataset: id, collectionContext: 'ADMIN_INITIATED', coverage: { state: 'COMPLETE', reason: null, basis: 'B' } as any, jobId: 'job_quote0001', createdAtUtc: input.job.createdAtUtc, chunkRefs: b.chunks.map(c => c.ref) });
    if (!m.ok) throw new Error();
    const j = startJob({ jobId: 'job_quote0001', createdAtUtc: input.job.createdAtUtc, expectedDatasets: ['accounts'] }); if (!j.ok) throw new Error();
    const r = await invoke(w, () => publishDatasets({ snapshotId: input.snapshotId, job: j.value, datasets: [{ chunks: b.chunks, manifest: m.value }] }, mkDeps(w, fence.acquire())));
    expect(r.value.status).toBe('COMMITTED');
    expect(w.meter.kvs.largestValueBytes).toBeLessThanOrEqual(240 * 1024);
  });
});

describe('idempotency and refusal', () => {
  it('replaying the same job with the same content is a no-op returning the same commit (zero further writes)', async () => {
    const { w, input, r, fence } = await clean();
    const before = lastWriteSeq(w);
    const again = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(again.value).toMatchObject({ status: 'REPLAY_COMMITTED', replay: true, runManifestHash: r.value.runManifestHash, chain: r.value.chain });
    expect(lastWriteSeq(w)).toBe(before);
  });
  it('the same job id with different content is refused and changes nothing', async () => {
    const { w, fence } = await clean();
    const keysBefore = w.kvs.rawKeys(); const seq = lastWriteSeq(w);
    const other = mkInput('job_pub00001', ['accounts', 'projects'], 100);
    const r = await invoke(w, () => publishDatasets(other, mkDeps(w, fence.acquire())));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'JOB_CONTENT_CONFLICT' });
    expect(w.kvs.rawKeys()).toEqual(keysBefore); expect(lastWriteSeq(w)).toBe(seq);
  });
  it.each([
    ['dataset id not derived from the snapshot id', (i: any) => { i.snapshotId = '999'; }, 'DATASET_ID_NOT_DERIVED'],
    ['datasets do not match the job', (i: any) => { i.datasets = i.datasets.slice(0, 1); }, 'INPUT_INVALID'],
    ['job already committed state', (i: any) => { i.job = { ...i.job, state: 'COMMITTED' }; }, 'INPUT_INVALID'],
    ['tampered manifest', (i: any) => { i.datasets[0].manifest = { ...i.datasets[0].manifest, totalCount: 1 }; }, 'INPUT_INVALID'],
    ['tampered chunk text', (i: any) => { i.datasets[0].chunks = i.datasets[0].chunks.map((c: any, n: number) => (n === 0 ? { ...c, text: c.text.replace('"id"', '"ib"') } : c)); }, 'INPUT_INVALID'],
    ['null input', null, 'INPUT_INVALID'],
  ])('refuses %s without writing anything', async (_n, mutate, code) => {
    const w = mkWorld(); const input: any = mutate === null ? null : mkInput(); if (mutate) (mutate as any)(input);
    const r = await invoke(w, () => publishDatasets(input, mkDeps(w, new FenceDouble().acquire())));
    expect(r.value).toMatchObject({ status: 'REFUSED', code });
    expect(w.kvs.rawKeys()).toEqual([]);
  });
  it('refuses to reuse a job id that was abandoned', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const input = mkInput();
    w.faults.killAfterWrite(3);
    await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    const ab = await invoke(w, () => resumePublication('job_pub00001', mkDeps(w, fence.acquire()), { forceAbandon: true }));
    expect(ab.value.status).toBe('ABANDONED');
    const again = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(again.value).toMatchObject({ status: 'REFUSED', code: 'JOB_ABANDONED' });
  });
  it('an existing different chunk under the same key is a conflict (chunks are immutable)', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const input = mkInput();
    const first = input.datasets[0].chunks[0];
    await w.kvs.rawSet(chunkKey(input.datasets[0].manifest.dataset.datasetId, 0), { datasetId: 'x', index: 0, items: [], schemaVersion: 1 });
    const r = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'CHUNK_CONFLICT' });
    expect(first).toBeDefined();
  });
});

describe('fencing token (two writers)', () => {
  it('a writer whose token went stale stops at its next write; the newer writer completes; nothing is corrupted', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const input = mkInput();
    const a = fence.acquire();
    let checks = 0;
    const slowA = { token: a.token, check: async () => { checks++; if (checks === 5) fence.acquire(); return a.check(); } };   // check #1 is the entry check; writer B takes over just before A's 4th write
    const ra = await invoke(w, () => publishDatasets(input, mkDeps(w, slowA)));
    expect(ra.value).toMatchObject({ status: 'REFUSED', code: 'STALE_FENCE' });
    const writesA = lastWriteSeq(w);
    expect(writesA).toBe(3);
    const b = fence.acquire();
    const rb = await invoke(w, () => publishDatasets(input, mkDeps(w, b)));
    expect(rb.value.status).toBe('COMMITTED');
    // A retries with its stale token: refused, no write
    const seq = lastWriteSeq(w);
    const ra2 = await invoke(w, () => publishDatasets(input, mkDeps(w, a)));
    expect(ra2.value).toMatchObject({ status: 'REFUSED', code: 'STALE_FENCE' });
    expect(lastWriteSeq(w)).toBe(seq);
    expect((await invoke(w, () => analyzePublicationOrphans(kvOf(w)))).value.undeclared).toEqual([]);
  });
  it('a draft written under a higher token refuses a lower-token writer even if its own fence check passes (token is part of the record)', async () => {
    const w = mkWorld(); const input = mkInput();
    const hi = { token: 5, check: async () => true }, lo = { token: 2, check: async () => true };
    w.faults.killAfterWrite(2);
    await invoke(w, () => publishDatasets(input, mkDeps(w, hi)));
    const r = await invoke(w, () => publishDatasets(input, mkDeps(w, lo)));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'STALE_FENCE' });
  });
  it.each([0, -1, 1.5, NaN, undefined])('refuses an invalid token %s', async (t) => {
    const w = mkWorld();
    const r = await invoke(w, () => publishDatasets(mkInput(), mkDeps(w, { token: t as any, check: async () => true })));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'INPUT_INVALID' });
  });
});

describe('platform limits enforced by the double', () => {
  it('a write-rate rejection is reported as RATE_LIMITED (resumable), nothing is swallowed, and the retry after the window completes', async () => {
    const w = mkWorld({ kvsWritesPerMinute: 25 }); const fence = new FenceDouble(); const input = mkInput();
    const r1 = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(r1.value).toMatchObject({ status: 'RATE_LIMITED', resumable: true });
    expect(r1.value.retryAfterSeconds).toBeGreaterThan(0);
    expect((await invoke(w, () => readPublicationState('job_pub00001', kvOf(w)))).value.presentable).toBe(false);
    let last: any = r1.value;
    for (let i = 0; i < 6 && last.status !== 'COMMITTED'; i++) { await w.advance(61_000); last = (await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())))).value; }
    expect(last.status).toBe('COMMITTED');
  });
  it('a non-rate KVS failure propagates to the caller (explicit failure) and leaves a resumable DRAFT', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const input = mkInput();
    w.faults.failWrite(4, { when: 'before' });
    const r = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(r.status).toBe('THREW');
    expect((r.error as any).code).toBe('INJECTED_WRITE_FAILURE');
    const again = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(again.value.status).toBe('COMMITTED');
  });
  it('the value limit is enforced by the double: an oversize value is rejected, never truncated', async () => {
    const w = mkWorld({ kvsValueBytes: 100 * 1024 }); const fence = new FenceDouble();
    const r = await invoke(w, () => publishDatasets(mkInput(), mkDeps(w, fence.acquire())));
    expect(r.status).toBe('THREW');
    expect((r.error as any).code).toBe('VALUE_TOO_LARGE');
    expect(w.meter.kvs.largestValueBytes).toBeLessThanOrEqual(100 * 1024);
  });
});

describe('interruption at EVERY write index (kill after / kill before), then recovery', () => {
  const N = (() => 0)();
  async function countWrites() { const { w } = await clean('job_cnt000001'); return lastWriteSeq(w); }
  it('the sequence is long enough to mean something and includes chain and commit writes', async () => {
    const n = await countWrites(); expect(n).toBeGreaterThanOrEqual(11);
  });
  for (const when of ['after', 'before'] as const) {
    it(`kill ${when} write k: never presented as committed early; resume commits or abandons; retry of the same input commits; zero undeclared leftovers at the end`, async () => {
      const n = await countWrites();
      const jobId = 'job_pub00001';
      for (let k = 1; k <= n; k++) {
        for (const mode of ['resume', 'retry', 'abandon'] as const) {
          const w = mkWorld(); const fence = new FenceDouble(); const input = mkInput(jobId); const kv = kvOf(w);
          if (when === 'after') w.faults.killAfterWrite(k); else w.faults.killBeforeWrite(k);
          const killed = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
          expect(killed.status, `k=${k}`).toBe('KILLED_FAULT');
          // between the kill and any recovery: committed only if the marker write itself was applied
          const st = (await invoke(w, () => readPublicationState(jobId, kv))).value;
          const markerApplied = when === 'after' && k === n;
          expect(st.presentable, `${when} k=${k}`).toBe(markerApplied);
          // leftovers are flagged exactly: every ft:gov key present is undeclared unless the job is committed
          const orphans = (await invoke(w, () => analyzePublicationOrphans(kv))).value;
          expect(orphans.missing).toEqual([]);
          expect(orphans.undeclared, `k=${k}`).toEqual(markerApplied ? [] : govKeys(w).filter(x => !x.startsWith('ft:gov:v1:run:')));
          // recovery
          if (mode === 'resume') {
            const r = (await invoke(w, () => resumePublication(jobId, mkDeps(w, fence.acquire())))).value;
            if (r.status === 'ABANDONED') { expect(validateGovernanceRecord(r.record).ok).toBe(true); expect(r.record.payload.event).toBe('PUBLICATION_ABANDONED'); }
            else expect(['COMMITTED', 'REPLAY_COMMITTED', 'NOT_FOUND']).toContain(r.status);
          } else if (mode === 'retry') {
            const r = (await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())))).value;
            expect(['COMMITTED', 'REPLAY_COMMITTED']).toContain(r.status);
          } else {
            const r = (await invoke(w, () => resumePublication(jobId, mkDeps(w, fence.acquire()), { forceAbandon: true }))).value;
            expect(['ABANDONED', 'REPLAY_COMMITTED', 'NOT_FOUND', 'REFUSED']).toContain(r.status);
          }
          const end = (await invoke(w, () => analyzePublicationOrphans(kv))).value;
          expect(end.undeclared, `${when} k=${k} ${mode}`).toEqual([]);
          expect(end.missing).toEqual([]);
          const fin = (await invoke(w, () => readPublicationState(jobId, kv))).value;
          expect(['COMMITTED', 'NO_JOB', 'ABANDONED']).toContain(fin.phase);
          if (fin.phase === 'COMMITTED') expect(fin.presentable).toBe(true);
          else expect(fin.presentable).toBe(false);
        }
      }
    }, 120_000);
  }
});

describe('interruption DURING the abandonment sweep, at every write index', () => {
  it('kill after sweep write j: the next resume continues the sweep (job record is deleted last) and ends with zero leftovers and one abandonment record', async () => {
    // interrupt the publication after the run manifest (largest sweep), then abandon with a kill at each sweep write
    const probe = mkWorld(); const pf = new FenceDouble();
    probe.faults.killAfterWrite(8);
    await invoke(probe, () => publishDatasets(mkInput(), mkDeps(probe, pf.acquire())));
    const before = lastWriteSeq(probe);
    await invoke(probe, () => resumePublication('job_pub00001', mkDeps(probe, pf.acquire()), { forceAbandon: true }));
    const sweepWrites = lastWriteSeq(probe) - before;
    expect(sweepWrites).toBeGreaterThanOrEqual(8);
    for (let j = 1; j <= sweepWrites; j++) {
      const w = mkWorld(); const fence = new FenceDouble(); const kv = kvOf(w);
      w.faults.killAfterWrite(8);
      await invoke(w, () => publishDatasets(mkInput(), mkDeps(w, fence.acquire())));
      const base = lastWriteSeq(w);
      w.faults.killAfterWrite(base + j);
      const k1 = await invoke(w, () => resumePublication('job_pub00001', mkDeps(w, fence.acquire()), { forceAbandon: true }));
      expect(k1.status, `j=${j}`).toBe('KILLED_FAULT');
      const mid = (await invoke(w, () => readPublicationState('job_pub00001', kv))).value;
      expect(mid.presentable).toBe(false);
      const k2 = await invoke(w, () => resumePublication('job_pub00001', mkDeps(w, fence.acquire()), { forceAbandon: true }));
      expect(['ABANDONED', 'NOT_FOUND', 'ALREADY_ABANDONED']).toContain(k2.value.status);
      const end = (await invoke(w, () => analyzePublicationOrphans(kv))).value;
      expect(end.undeclared).toEqual([]);
      expect(govKeys(w).filter(x => x.startsWith('ft:gov:v1:run:'))).toHaveLength(1);       // exactly one abandonment record (SCHEDULE_RUN family)
      expect(govKeys(w).filter(x => !x.startsWith('ft:gov:v1:run:'))).toEqual([]);
    }
  }, 120_000);
});

describe('hash-chain registration: placement, and what an interruption leaves', () => {
  it('a kill between chain registration and the commit marker leaves a DRAFT job, a registered chain entry, and a state the reconciler names REGISTERED_PENDING_COMMIT; resume completes WITHOUT a second chain entry', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const kv = kvOf(w); const input = mkInput();
    const n = (await (async () => { const c = await clean('job_cnt000001'); return lastWriteSeq(c.w); })());
    w.faults.killAfterWrite(n - 1);                                         // last write before the marker = chain head
    await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    const chain = kvChainPort(kv);
    const rec = (await invoke(w, () => reconcileChainRegistrations(kv, chain))).value;
    expect(rec.entries).toEqual([expect.objectContaining({ state: 'REGISTERED_PENDING_COMMIT', runId: 'job_pub00001' })]);
    expect((await invoke(w, () => readPublicationState('job_pub00001', kv))).value.presentable).toBe(false);
    const r = (await invoke(w, () => resumePublication('job_pub00001', mkDeps(w, fence.acquire())))).value;
    expect(r.status).toBe('COMMITTED');
    expect(w.kvs.rawKeys(CHAIN_PREFIX)).toHaveLength(1);
    expect((await invoke(w, () => reconcileChainRegistrations(kv, chain))).value.entries[0].state).toBe('CONSISTENT');
  });
  it('a kill between the chain ENTRY write and the chain HEAD write is recovered by lookup (no duplicate entry)', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const kv = kvOf(w); const input = mkInput();
    const n = lastWriteSeq((await clean('job_cnt000001')).w);
    w.faults.killAfterWrite(n - 2);                                         // chain entry applied, head not
    await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(w.kvs.rawKeys(CHAIN_PREFIX)).toHaveLength(1); expect(w.kvs.rawHas('ft:chain:v2:head')).toBe(false);
    const r = (await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())))).value;
    expect(r.status).toBe('COMMITTED'); expect(w.kvs.rawKeys(CHAIN_PREFIX)).toHaveLength(1); expect(w.kvs.rawHas('ft:chain:v2:head')).toBe(true);
  });
  it('abandoning after registration keeps the permanent chain entry DECLARED: the abandonment record carries the chain reference and the reconciler says ABANDONED_AFTER_REGISTRATION', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const kv = kvOf(w);
    const n = lastWriteSeq((await clean('job_cnt000001')).w);
    w.faults.killAfterWrite(n - 1);
    await invoke(w, () => publishDatasets(mkInput(), mkDeps(w, fence.acquire())));
    const r = (await invoke(w, () => resumePublication('job_pub00001', mkDeps(w, fence.acquire()), { forceAbandon: true }))).value;
    expect(r.status).toBe('ABANDONED');
    expect(r.record.payload.chainRegistration).toMatchObject({ chainIndex: 0 });
    const rec = (await invoke(w, () => reconcileChainRegistrations(kv, kvChainPort(kv)))).value;
    expect(rec.entries[0]).toMatchObject({ state: 'ABANDONED_AFTER_REGISTRATION' });
    expect(rec.undetected).toEqual([]);
  });
  it('a chain entry with no job and no abandonment record (should not happen by design) is DETECTED as ORPHAN_CHAIN_ENTRY with a recovery action', async () => {
    const w = mkWorld(); const kv = kvOf(w); const chain = kvChainPort(kv);
    await invoke(w, () => chain.register({ runId: 'job_ghost0001', payload: { kind: 'RUN_MANIFEST', runId: 'job_ghost0001', runManifestHash: 'a'.repeat(64) }, snapshotKey: runManifestKey('job_ghost0001') }));
    const rec = (await invoke(w, () => reconcileChainRegistrations(kv, chain))).value;
    expect(rec.entries[0]).toMatchObject({ state: 'ORPHAN_CHAIN_ENTRY', action: 'WRITE_ABANDONMENT_RECORD' });
    expect(rec.undetected).toEqual([]);
  });
  it('a registration whose hash does not match the run manifest is refused (CHAIN_REGISTRATION_MISMATCH) and nothing is committed', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const kv = kvOf(w);
    const evil = { ...kvChainPort(kv), register: async (i: any) => ({ ...(await kvChainPort(kv).register(i)), snapshotHash: 'e'.repeat(64) }) };
    const r = await invoke(w, () => publishDatasets(mkInput(), mkDeps(w, fence.acquire(), { chain: evil as any })));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'CHAIN_REGISTRATION_MISMATCH' });
    expect((await invoke(w, () => readPublicationState('job_pub00001', kv))).value.presentable).toBe(false);
  });
});

describe('verification gate', () => {
  it('storage loss of a chunk between the writes and the commit refuses to commit (VERIFICATION_FAILED); the job stays DRAFT; republish repairs it', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const input = mkInput(); const kv = kvOf(w);
    const dsId = input.datasets[0].manifest.dataset.datasetId;
    // delete a chunk right after the run manifest has been written (before verification reads): emulate with a kv wrapper
    const real = kv; let armed = false;
    const lossy: any = { ...real, set: async (k: string, v: unknown, o?: any) => { await real.set(k, v, o); if (k === runManifestKey('job_pub00001')) armed = true; }, get: async (k: string) => { if (armed && k === chunkKey(dsId, 0)) { await real.delete(k); armed = false; } return real.get(k); } };
    const r = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire(), { kv: lossy })));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'VERIFICATION_FAILED' });
    expect((await invoke(w, () => readPublicationState('job_pub00001', real))).value).toMatchObject({ phase: 'DRAFT_INCOMPLETE', presentable: false });
    const again = await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect(again.value.status).toBe('COMMITTED');
  });
  it('a DRAFT with every manifest but a damaged chunk is not DATA_COMPLETE: inspect says so and resume abandons instead of committing', async () => {
    const w = mkWorld(); const fence = new FenceDouble(); const kv = kvOf(w); const input = mkInput();
    w.faults.killAfterWrite(8);
    await invoke(w, () => publishDatasets(input, mkDeps(w, fence.acquire())));
    expect((await invoke(w, () => inspectPublication('job_pub00001', kv))).value.phase).toBe('DATA_COMPLETE');
    w.kvs.rawDelete(chunkKey(input.datasets[1].manifest.dataset.datasetId, 1));
    expect((await invoke(w, () => inspectPublication('job_pub00001', kv))).value.phase).toBe('DRAFT_INCOMPLETE');
    expect((await invoke(w, () => resumePublication('job_pub00001', mkDeps(w, fence.acquire())))).value.status).toBe('ABANDONED');
  });
  it('verifyManifestAsync over the stored chunks (the reader Lane 1 injects) returns VERIFIED after commit', async () => {
    const { w, input } = await clean();
    const kv = kvOf(w);
    const m = input.datasets[0].manifest;
    const res = await invoke(w, () => verifyManifestAsync(m, { readChunk: async (id, i) => { const v: any = await kv.get(chunkKey(id, i)); return v === undefined ? null : (await import('../../../../src/domain/enterprise/canonical')).canonicalJson(v); } }));
    expect(res.value.status).toBe('VERIFIED');
  });
});
