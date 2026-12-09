/**
 * Shared JobStore contract: the SAME assertions run against the Lane 2 InMemoryJobStore and against the ftjob entity adapter (EntityJobStore) over the harness FakeKvs.
 * Hostile paths: create-only duplicates, exactly-one-winner CAS, bad seq, invalid records, corruption reported as a value, control CAS, flags default OFF, TTLs, pump scan.
 */
import { describe, it, expect } from 'vitest';
import { InMemoryJobStore, type JobStore } from '../../../../src/domain/enterprise/collection/jobStore';
import { transitionJob } from '../../../../src/domain/enterprise/collection/jobStateMachine';
import { setQuota } from '../../../../src/domain/enterprise/collection/installationControl';
import { DEFAULT_FLAGS } from '../../../../src/domain/enterprise/collection/controlFlags';
import { newJob, T0 } from '../lane2/support/fixtures.mts';
import { makeEntityWorld } from './support/entityHarness.mts';
import { jobEntityKey, controlRecordKey } from '../../../../src/domain/enterprise/storageKeys';

type Factory = () => { store: JobStore & { getFlags?: () => Promise<any>; casFlags?: (v: number, n: any) => Promise<any> }; corrupt: (id: string) => void; run: <T>(f: () => Promise<T>) => Promise<T> };
const inMemory: Factory = () => { const store = new InMemoryJobStore(); return { store: store as any, corrupt: (id) => store.rawPutJob(id, { nonsense: true }), run: (f) => f() }; };
const entity: Factory = () => {
  const { world, store } = makeEntityWorld(T0);
  return { store, corrupt: (id) => { const raw: any = world.kvs.entityRaw('ftjob', jobEntityKey(id)); world.kvs.kvs.entity('ftjob').set(jobEntityKey(id), { ...raw, record: { nonsense: true } }); }, run: (f) => f() };
};

for (const [name, make] of [['InMemoryJobStore', inMemory], ['EntityJobStore on the harness FakeKvs', entity]] as const) {
  describe(`JobStore contract: ${name}`, () => {
    it('createJob is create-only: a duplicate returns the stored record and never overwrites', async () => {
      const { store } = make(); const j = newJob();
      expect(await store.createJob(j)).toEqual({ created: true });
      const r = await store.createJob(j);
      expect(r.created).toBe(false); expect(r.existing?.jobId).toBe(j.jobId);
      expect((await store.getJob(j.jobId))?.seq).toBe(0);
    });
    it('exactly one of several concurrent writers wins a compare-and-set on seq; losers see the winner', async () => {
      const { store } = make(); const j = newJob(); await store.createJob(j);
      const mk = (h: string) => (transitionJob(j, { type: 'ACQUIRE', holderId: h, nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
      const res = await Promise.all(['h1', 'h2', 'h3', 'h4'].map((h) => store.casJob(0, mk(h))));
      expect(res.filter((r) => r.ok).length).toBe(1);
      expect((await store.getJob(j.jobId))?.seq).toBe(1);
      for (const r of res.filter((x) => !x.ok)) expect((r as any).current?.seq).toBe(1);
    });
    it('refuses bad seq, unknown job and invalid records', async () => {
      const { store } = make(); const j = newJob(); await store.createJob(j);
      const applied = (transitionJob(j, { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
      expect((await store.casJob(5, applied)).ok).toBe(false);
      expect((await store.casJob(0, { ...applied, seq: 7 })).ok).toBe(false);
      expect((await store.casJob(0, newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000009' } }))).ok).toBe(false);
      await expect(store.casJob(0, { ...applied, state: 'COMMITTED' } as any)).rejects.toThrow('JOB_RECORD_REJECTED');
      await expect(store.createJob({ nonsense: 1 } as any)).rejects.toThrow('JOB_RECORD_REJECTED');
    });
    it('a corrupted stored record is a value (inspect), a throw (strict get), skipped by the scan and listed as corrupt', async () => {
      const { store, corrupt } = make(); const j = newJob(); await store.createJob(j);
      corrupt(j.jobId);
      await expect(store.getJob(j.jobId)).rejects.toThrow('STORED_JOB_CORRUPT');
      expect((await store.inspectJob(j.jobId)).status).toBe('CORRUPT');
      expect(await store.listActiveJobs(10)).toEqual([]);
      expect(await store.listCorruptJobIds(10)).toEqual([j.jobId]);
      expect((await store.inspectJob('f'.repeat(64))).status).toBe('MISSING');
    });
    it('control record: initial version 0, CAS on version, loser sees current, invalid refused', async () => {
      const { store } = make();
      const c = await store.getControl(); expect(c.version).toBe(0);
      const n1 = setQuota(c, { ...c.quota, pointsSpent: 5 }).control as any;
      const both = await Promise.all([store.casControl(0, n1), store.casControl(0, n1)]);
      expect(both.filter((r) => r.ok).length).toBe(1);
      expect((await store.getControl()).quota.pointsSpent).toBe(5);
      const n2 = setQuota(await store.getControl(), { ...c.quota, pointsSpent: 9 }).control as any;
      expect((await store.casControl(0, n2)).ok).toBe(false);
      expect((await store.casControl(1, n2)).ok).toBe(true);
      await expect(store.casControl(2, { ...n2, version: 9 } as any)).resolves.toMatchObject({ ok: false });
      await expect(store.casControl(2, { nonsense: 1 } as any)).rejects.toThrow('CONTROL_REJECTED');
    });
    it('the pump scan lists only non-terminal jobs, oldest first, bounded', async () => {
      const { store } = make();
      const a = newJob({ nowMs: T0 }); const b = newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000002' }, nowMs: T0 + 5 });
      await store.createJob(b); await store.createJob(a);
      expect((await store.listActiveJobs(10)).map((j) => j.jobId)).toEqual([a.jobId, b.jobId]);
      expect((await store.listActiveJobs(1)).length).toBe(1);
      const acq = (transitionJob(a, { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
      const abr: any = transitionJob(acq, { type: 'ABANDON', reason: 'KILL_SWITCH', nowMs: T0 + 2, expectedSeq: 1 }); const ab = abr.job;
      await store.casJob(0, acq); await store.casJob(1, ab);
      expect((await store.listActiveJobs(10)).map((j) => j.jobId)).toEqual([b.jobId]);
    });
  });
}

describe('EntityJobStore specifics (flags, TTL, lost response)', () => {
  it('flags default to collection ON and scheduled collection OFF; CAS is version-checked and first write is create-only', async () => {
    const { store } = makeEntityWorld(T0);
    expect(await store.getFlags()).toEqual(DEFAULT_FLAGS);
    const n = { ...DEFAULT_FLAGS, version: 1, scheduleEnabled: true };
    const both = await Promise.all([store.casFlags(0, n), store.casFlags(0, n)]);
    expect(both.filter((r) => r.ok).length).toBe(1);
    expect((await store.getFlags()).scheduleEnabled).toBe(true);
    expect((await store.casFlags(0, { ...n, version: 1 })).ok).toBe(false);
    await expect(store.casFlags(1, { ...n, version: 2, maxPointsPerHour: 5 } as any)).rejects.toThrow('FLAGS_REJECTED');
  });
  it('job rows expire after 90 days; control and flags rows never expire', async () => {
    const { world, store } = makeEntityWorld(T0);
    const j = newJob(); await store.createJob(j);
    const c = await store.getControl(); await store.casControl(0, setQuota(c, { ...c.quota, pointsSpent: 1 }).control as any);
    await store.casFlags(0, { ...DEFAULT_FLAGS, version: 1 });
    const ent: Map<string, { expireAtMs: number | null }> = (world.kvs as any).entities.get('ftjob');
    expect(ent.get(jobEntityKey(j.jobId))!.expireAtMs).toBe(T0 + 90 * 86_400_000);
    expect(ent.get(controlRecordKey('installation'))!.expireAtMs).toBeNull();
    expect(ent.get(controlRecordKey('flags'))!.expireAtMs).toBeNull();
  });
  it('a lost response (write applied, error returned) is recognised as success from the stored row, not reported as a lost race', async () => {
    const { world, store } = makeEntityWorld(T0);
    const j = newJob(); await store.createJob(j);
    const acq = (transitionJob(j, { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
    world.faults.failWrite(world.meter.writeOps().length + 1, { when: 'after' });
    expect((await store.casJob(0, acq)).ok).toBe(true);
    expect(world.faults.unfired()).toEqual([]);
  });
});
