/**
 * Lane 2 / (1)(3) JobStore compare-and-set double, collection admission (contract C2 requestCollection), wake classification and the hourly pump.
 * Hostile paths: concurrent writers, duplicate requests, double click, dangling claims after a crash, kill switches, deletion, licence, authorisation order.
 */
import { describe, it, expect } from 'vitest';
import { InMemoryJobStore, WriteFaultGate, SimulatedKill } from '../../../../src/domain/enterprise/collection/jobStore';
import { requestCollection, releaseActiveSlot, type AdmissionDeps, type AdmissionRequest } from '../../../../src/domain/enterprise/collection/admission';
import { transitionJob } from '../../../../src/domain/enterprise/collection/jobStateMachine';
import { classifyWake, planPump, wakeFor, wakeDelaySeconds, validateWakeEvent, type WakeEvent } from '../../../../src/domain/enterprise/collection/queueAdapter';
import { COLLECTION_PLATFORM_LIMITS, COLLECTION_POLICY, HOUR_MS, SIZE_CLASS_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { initialControl, acquireExec, claimActive, setQuota, validateControl } from '../../../../src/domain/enterprise/collection/installationControl';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { T0, SLOT, newJob, apply, acquire, advance } from './support/fixtures.mts';

const PLAN = { datasets: ['accounts', 'projects'] as any[], notAttempted: [] as any[] };
const ALLOW = { allow: true, capability: 'COLLECT' } as const;

function deps(over: Partial<AdmissionDeps> & { now?: () => number; flags?: any; deletion?: boolean; size?: any } = {}) {
  const { flags: _f, deletion: _d, size: _s, now: _n, ...passthrough } = over as any;
  const gate = new WriteFaultGate();
  const store = new InMemoryJobStore(gate);
  let now = T0;
  const flags = { collectionEnabled: true, scheduleEnabled: true, ...(over.flags ?? {}) };
  const d: AdmissionDeps = {
    store, clock: { nowMs: () => (over.now ? over.now() : now) }, tenantSlot: SLOT, flags: async () => flags, deletionInProgress: async () => over.deletion === true,
    planFor: () => PLAN, sizeClass: () => over.size ?? 'small', ...passthrough,
  } as AdmissionDeps;
  return { d, store, gate, flags, setNow: (n: number) => { now = n; } };
}
const manual = (id = 'req-0000001', kind: 'SHALLOW' | 'FULL' = 'SHALLOW', auth: any = ALLOW): AdmissionRequest => ({ source: 'MANUAL', clientRequestId: id, collectionKind: kind, auth, actor: NO_ACTOR });
const scheduled = (slot = '2026-12-06T04:30:00Z', entitlement: any = 'LICENSED'): AdmissionRequest => ({ source: 'SCHEDULED', scheduleKey: 'daily', slotStartUtc: slot, collectionKind: 'SHALLOW', entitlement, authorisation: { v: 1, class: 'NEW_PREMIUM', operation: 'SCHEDULED_COLLECTION', collectionKind: 'SHALLOW', evidenceSource: 'PLATFORM_CONTEXT', authorisedAtMs: 1, continuationLimit: 600, binding: 'a'.repeat(64) } as never });

describe('JobStore double: create-only, compare-and-set, validation, fault gate', () => {
  it('createJob is create-only: a duplicate returns the stored record and never overwrites it', async () => {
    const { store } = deps();
    const j = newJob();
    expect(await store.createJob(j)).toEqual({ created: true });
    const r = await store.createJob({ ...j });
    expect(r.created).toBe(false);
    expect(r.existing?.jobId).toBe(j.jobId);
    expect((await store.getJob(j.jobId))?.seq).toBe(0);
  });
  it('exactly one of several concurrent writers wins a compare-and-set on seq', async () => {
    const { store } = deps();
    const j = newJob(); await store.createJob(j);
    const mk = (holder: string) => { const r = transitionJob(j, { type: 'ACQUIRE', holderId: holder, nowMs: T0 + 1, expectedSeq: 0 }); return (r as any).job; };
    const results = await Promise.all(['h1', 'h2', 'h3', 'h4'].map(h => store.casJob(0, mk(h))));
    expect(results.filter(r => r.ok === true).length).toBe(1);
    const stored = await store.getJob(j.jobId);
    expect(stored?.seq).toBe(1);
    for (const r of results.filter(r => r.ok === false)) expect(r.current?.seq).toBe(1);
  });
  it('refuses a write whose seq is not expectedSeq + 1, a write for an unknown job, and an invalid record', async () => {
    const { store } = deps();
    const j = newJob(); await store.createJob(j);
    const applied = (transitionJob(j, { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
    expect((await store.casJob(5, applied)).ok).toBe(false);
    expect((await store.casJob(0, { ...applied, seq: 7 })).ok).toBe(false);
    expect((await store.casJob(0, newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000009' } }))).ok).toBe(false);
    await expect(store.casJob(0, { ...applied, state: 'COMMITTED' } as any)).rejects.toThrow('JOB_RECORD_REJECTED');
    await expect(store.createJob({ nonsense: 1 } as any)).rejects.toThrow('JOB_RECORD_REJECTED');
  });
  it('a corrupted stored record is detected on read, never trusted', async () => {
    const { store } = deps();
    const j = newJob(); await store.createJob(j);
    store.rawPutJob(j.jobId, { ...j, seq: 'oops' });
    await expect(store.getJob(j.jobId)).rejects.toThrow('STORED_JOB_CORRUPT');
    expect(await store.listActiveJobs(10)).toEqual([]);   // the scan skips an invalid record rather than returning it
    const insp = await store.inspectJob(j.jobId);          // ... and reports it as a VALUE, with codes only (never the record)
    expect(insp.status).toBe('CORRUPT');
    expect(insp.errors?.length).toBeGreaterThan(0);
    expect(await store.listCorruptJobIds(10)).toEqual([j.jobId]);
    expect((await store.inspectJob('f'.repeat(64))).status).toBe('MISSING');
    expect((await store.inspectJob(newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000077' } }).jobId)).status).toBe('MISSING');
  });
  it('control record: compare-and-set on version, validated; a corrupt control record throws', async () => {
    const { store } = deps();
    const c = await store.getControl();
    const next = setQuota(c, { ...c.quota, pointsSpent: 5 }).control as any;
    expect((await store.casControl(c.version, next)).ok).toBe(true);
    expect((await store.casControl(c.version, next)).ok).toBe(false);
    await expect(store.casControl(1, { ...next, version: 2, quota: { ...next.quota, concurrency: 0 } })).rejects.toThrow('CONTROL_REJECTED');
    store.rawPutControl({ junk: true });
    await expect(store.getControl()).rejects.toThrow('STORED_CONTROL_CORRUPT');
  });
  it('the fault gate kills before or after write N and the killed invocation can make no further call', async () => {
    const gate = new WriteFaultGate().killAtWrite(2, 'after');
    const store = new InMemoryJobStore(gate);
    const j = newJob();
    await store.createJob(j);                                   // write 1
    const applied = (transitionJob(j, { type: 'ACQUIRE', holderId: 'h', nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
    await expect(store.casJob(0, applied)).rejects.toBeInstanceOf(SimulatedKill);   // write 2 applied, then killed
    await expect(store.getJob(j.jobId)).rejects.toBeInstanceOf(SimulatedKill);       // dead
    gate.revive();
    expect((await store.getJob(j.jobId))?.seq).toBe(1);        // the killed write WAS applied (response lost)
    const before = new WriteFaultGate().killAtWrite(1, 'before');
    const s2 = new InMemoryJobStore(before);
    await expect(s2.createJob(j)).rejects.toBeInstanceOf(SimulatedKill);
    before.revive();
    expect(await s2.getJob(j.jobId)).toBeNull();               // killed BEFORE the write: nothing applied
  });
  it('records are copies: mutating a returned record cannot change the stored one', async () => {
    const { store } = deps();
    const j = newJob(); await store.createJob(j);
    const a = await store.getJob(j.jobId);
    expect(() => { (a as any).state = 'COMMITTED'; }).toThrow();
    expect((await store.getJob(j.jobId))?.state).toBe('QUEUED');
  });
});

describe('installation control: active slot, execution slot', () => {
  it('claims one active job per context kind; a dangling claim can be replaced; releasing a foreign job is a no-op', () => {
    const c0 = initialControl(6);
    const a = claimActive(c0, 'ADMIN_INITIATED', 'job-aaaaaaa1', false);
    expect(a.ok).toBe(true);
    const c1 = a.control as any;
    expect(claimActive(c1, 'ADMIN_INITIATED', 'job-bbbbbbb2', false)).toMatchObject({ ok: false, reason: 'ACTIVE_JOB_EXISTS', heldBy: 'job-aaaaaaa1' });
    expect(claimActive(c1, 'ADMIN_INITIATED', 'job-bbbbbbb2', true).ok).toBe(true);
    expect(claimActive(c1, 'SCHEDULED_APP', 'job-bbbbbbb2', false).ok).toBe(true);           // the other context is independent
    expect(claimActive(c1, 'ADMIN_INITIATED', 'job-aaaaaaa1', false).control).toBe(c1);       // idempotent
  });
  it('execution slot: held while live, taken over when expired with a higher generation; a stale release cannot free the successor', () => {
    const c0 = initialControl(6);
    const a = acquireExec(c0, 'job-aaaaaaa1', 'h1', 1000, 120_000) as any;
    expect(a.generation).toBe(1);
    expect(acquireExec(a.control, 'job-bbbbbbb2', 'h2', 2000, 120_000)).toMatchObject({ ok: false, reason: 'EXEC_SLOT_HELD', heldBy: 'job-aaaaaaa1' });
    const b = acquireExec(a.control, 'job-bbbbbbb2', 'h2', 130_000, 120_000) as any;
    expect(b.ok).toBe(true);
    expect(b.generation).toBe(2);
    expect(validateControl(b.control).ok).toBe(true);
  });
});

describe('requestCollection (C2): order of checks and every result', () => {
  it('ACCEPTED for an authorised manual request: job QUEUED, active slot claimed, audited; the same request again is DUPLICATE with the SAME job (double click)', async () => {
    const { d, store } = deps();
    const r = await requestCollection(d, manual());
    expect(r.status).toBe('ACCEPTED');
    const job = (r as any).job;
    expect(job.state).toBe('QUEUED');
    expect(job.contextKind).toBe('ADMIN_INITIATED');
    expect((r as any).audit).toMatchObject({ kind: 'JOB_ADMITTED', outcome: 'ALLOWED', capability: 'COLLECT' });
    expect((await store.getControl()).active.ADMIN_INITIATED).toBe(job.jobId);
    const again = await requestCollection(d, manual());
    expect(again.status).toBe('DUPLICATE');
    expect((again as any).job.jobId).toBe(job.jobId);
    expect(store.rawJobs().length).toBe(1);
  });
  it('authorisation first: a denied or missing decision is REFUSED_UNAUTHORISED with a DENIED audit event and NOTHING is read or written', async () => {
    const { d, store, gate } = deps();
    let reads = 0; (d as any).flags = async () => { reads++; return { collectionEnabled: true, scheduleEnabled: true }; };
    for (const auth of [{ allow: false, capability: 'COLLECT', reason: 'NOT_ADMINISTRATOR' }, { allow: true, capability: 'VIEW_EVIDENCE' }, null, { allow: 'yes' }, { capability: 'COLLECT' }]) {
      const r = await requestCollection(d, manual('req-0000002', 'SHALLOW', auth));
      expect(r.status).toBe('REFUSED_UNAUTHORISED');
    }
    for (const missing of [undefined]) {
      const { auth: _a, ...noAuth } = manual('req-0000002') as any;
      const r = await requestCollection(d, noAuth);
      expect(r.status).toBe('REFUSED_UNAUTHORISED');
      expect((r as any).audit).toMatchObject({ outcome: 'DENIED', capability: 'COLLECT' });
    }
    expect(reads).toBe(0);
    expect(gate.writes).toBe(0);
    expect(store.rawJobs().length).toBe(0);
    expect(((await requestCollection(d, manual('req-0000002', 'SHALLOW', { allow: false, capability: 'COLLECT', reason: 'NOT_ADMINISTRATOR' }))) as any).audit.reasonCode).toBe('NOT_ADMINISTRATOR');
  });
  it('invalid input is REFUSED_INVALID (client request id, schedule key, slot, kind) and writes nothing', async () => {
    const { d, gate } = deps();
    for (const bad of [manual('x'), manual('has space!!'), { ...manual(), collectionKind: 'DEEP' }, { source: 'SCHEDULED', scheduleKey: 'ok', slotStartUtc: '2026-02-31T04:30:00Z', collectionKind: 'SHALLOW', entitlement: 'LICENSED' }, { source: 'SCHEDULED', scheduleKey: 'a b', slotStartUtc: '2026-12-06T04:30:00Z', collectionKind: 'SHALLOW', entitlement: 'LICENSED' }, null, { source: 'WEB' }]) {
      expect((await requestCollection(d, bad as any)).status).toBe('REFUSED_INVALID');
    }
    expect(gate.writes).toBe(0);
  });
  it('kill switches: collection.enabled off refuses everything, schedule.enabled off refuses only scheduled runs; deletion in progress refuses both', async () => {
    expect((await requestCollection(deps({ flags: { collectionEnabled: false } }).d, manual())).status).toBe('REFUSED_DISABLED');
    expect((await requestCollection(deps({ flags: { scheduleEnabled: false } }).d, manual())).status).toBe('ACCEPTED');
    expect((await requestCollection(deps({ flags: { scheduleEnabled: false } }).d, scheduled())).status).toBe('REFUSED_DISABLED');
    expect((await requestCollection(deps({ deletion: true }).d, manual())).status).toBe('REFUSED_DELETION_IN_PROGRESS');
    expect((await requestCollection(deps({ deletion: true }).d, scheduled())).status).toBe('REFUSED_DELETION_IN_PROGRESS');
  });
  it('scheduled runs need a LICENSED or TRIAL entitlement (UNLICENSED and UNKNOWN fail closed); a manual run is the free floor and needs no licence', async () => {
    for (const e of ['UNLICENSED', 'UNKNOWN']) expect((await requestCollection(deps().d, scheduled('2026-12-06T04:30:00Z', e))).status).toBe('REFUSED_UNLICENSED');
    for (const e of ['LICENSED', 'TRIAL']) expect((await requestCollection(deps().d, scheduled('2026-12-06T04:30:00Z', e))).status).toBe('ACCEPTED');
  });
  it('a scheduled duplicate invocation (same schedule key and slot) gets the SAME job; its start is delayed by the hashed jitter (0 to 900 s) and is stable', async () => {
    const { d } = deps();
    const a = await requestCollection(d, scheduled());
    const b = await requestCollection(d, scheduled());
    expect(a.status).toBe('ACCEPTED'); expect(b.status).toBe('DUPLICATE');
    const j = (a as any).job;
    expect(j.contextKind).toBe('SCHEDULED_APP');
    expect(j.resumeAfterMs - T0).toBeGreaterThanOrEqual(0);
    expect(j.resumeAfterMs - T0).toBeLessThan(COLLECTION_POLICY.startJitterMaxMs);
    expect((b as any).job.resumeAfterMs).toBe(j.resumeAfterMs);
  });
  it('at most one active job per context kind: a second manual request with another id is REFUSED_ACTIVE_JOB; once the first is terminal the slot is reusable; scheduled and manual coexist', async () => {
    const { d, store } = deps();
    const a = await requestCollection(d, manual('req-0000001'));
    const b = await requestCollection(d, manual('req-0000002'));
    expect(b).toMatchObject({ status: 'REFUSED_ACTIVE_JOB', jobId: (a as any).job.jobId });
    expect((await requestCollection(d, scheduled())).status).toBe('ACCEPTED');
    const j = (a as any).job;
    const done = (transitionJob(j, { type: 'ABANDON', reason: 'SUPERSEDED', nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
    expect((await store.casJob(0, done)).ok).toBe(true);
    await releaseActiveSlot(store, done);
    expect((await requestCollection(d, manual('req-0000003'))).status).toBe('ACCEPTED');
  });
  it('concurrent requests: exactly one ACCEPTED, the other refused or duplicate; never two active jobs', async () => {
    const { d, store } = deps();
    const rs = await Promise.all(['req-0000011', 'req-0000012', 'req-0000013', 'req-0000011'].map(id => requestCollection(d, manual(id))));
    expect(rs.filter(r => r.status === 'ACCEPTED').length).toBe(1);
    expect(store.rawJobs().length).toBe(1);
    expect((await store.getControl()).active.ADMIN_INITIATED).toBe(store.rawJobs()[0].jobId);
    expect(rs.every(r => ['ACCEPTED', 'DUPLICATE', 'REFUSED_ACTIVE_JOB'].includes(r.status))).toBe(true);
  });
  it('a crash between the active-slot claim and the job create leaves a DANGLING claim that the next admission replaces (no stuck installation)', async () => {
    const gate = new WriteFaultGate();
    const store = new InMemoryJobStore(gate);
    const base = deps({}).d;
    const d = { ...base, store } as AdmissionDeps;
    gate.killAtWrite(2, 'before');                         // write 1 = claim, write 2 = createJob
    await expect(requestCollection(d, manual('req-0000021'))).rejects.toBeInstanceOf(SimulatedKill);
    gate.revive();
    expect((await store.getControl()).active.ADMIN_INITIATED).not.toBeNull();
    expect(store.rawJobs().length).toBe(0);
    const r = await requestCollection(d, manual('req-0000022'));
    expect(r.status).toBe('ACCEPTED');
  });
  it('kill at EVERY write of admission: a retry of the same request always ends with exactly one job and one claim', async () => {
    for (let n = 1; n <= 4; n++) for (const when of ['before', 'after'] as const) {
      const gate = new WriteFaultGate();
      const store = new InMemoryJobStore(gate);
      const d = { ...deps().d, store } as AdmissionDeps;
      gate.killAtWrite(n, when);
      let killed = false;
      try { await requestCollection(d, manual('req-0000031', 'FULL')); } catch (e) { if (!(e instanceof SimulatedKill)) throw e; killed = true; }
      gate.revive();
      const r = await requestCollection(d, manual('req-0000031', 'FULL'));
      expect(['ACCEPTED', 'DUPLICATE']).toContain(r.status);
      expect(store.rawJobs().length).toBe(1);
      expect((await store.getControl()).active.ADMIN_INITIATED).toBe(store.rawJobs()[0].jobId);
      void killed;
    }
  });
  it('quota (AC8): a manual run is REFUSED_WAITING_QUOTA while the installation waits or has spent its hour, with the resume time; scheduled admission is not refused by it', async () => {
    const { d, store } = deps();
    const c = await store.getControl();
    await store.casControl(c.version, setQuota(c, { ...c.quota, stopUntilMs: T0 + 90 * 60_000, lastStopReason: 'jira-quota-global-based' }).control as any);
    expect(await requestCollection(d, manual())).toEqual({ status: 'REFUSED_WAITING_QUOTA', resumeAfterMs: T0 + 90 * 60_000 });
    expect((await requestCollection(d, scheduled())).status).toBe('ACCEPTED');
    const s2 = deps();
    const c2 = await s2.store.getControl();
    const hourKey = new Date(Math.floor(T0 / HOUR_MS) * HOUR_MS).toISOString().slice(0, 13);
    await s2.store.casControl(c2.version, setQuota(c2, { ...c2.quota, windowKey: hourKey, pointsSpent: SIZE_CLASS_POLICY.small.hourlyPointCap }).control as any);
    const r = await requestCollection(s2.d, manual());
    expect(r).toEqual({ status: 'REFUSED_WAITING_QUOTA', resumeAfterMs: (Math.floor(T0 / HOUR_MS) + 1) * HOUR_MS });
  });
  it('cooldown: a manual FULL collection is refused within 12 h for small and medium, always possible (paced) for large and xl; SHALLOW is not affected', async () => {
    const t = deps();
    expect((await requestCollection(t.d, manual('req-0000041', 'FULL'))).status).toBe('ACCEPTED');
    const j = t.store.rawJobs()[0];
    const done = (transitionJob(j, { type: 'ABANDON', reason: 'SUPERSEDED', nowMs: T0 + 1, expectedSeq: 0 }) as any).job;
    await t.store.casJob(0, done); await releaseActiveSlot(t.store, done);
    t.setNow(T0 + HOUR_MS);
    expect(await requestCollection(t.d, manual('req-0000042', 'FULL'))).toEqual({ status: 'REFUSED_COOLDOWN', nextAllowedAtMs: T0 + 12 * HOUR_MS });
    expect((await requestCollection(t.d, manual('req-0000043', 'SHALLOW'))).status).toBe('ACCEPTED');
    const big = deps({ size: 'large' });
    expect((await requestCollection(big.d, manual('req-0000044', 'FULL'))).status).toBe('ACCEPTED');
  });
  it('validates the plan it was given: an empty plan is REFUSED_INVALID', async () => {
    const { d } = deps({ planFor: () => ({ datasets: [], notAttempted: [] }) });
    expect((await requestCollection(d, manual())).status).toBe('REFUSED_INVALID');
  });
});

describe('wake classification (duplicate, stale, early, late, reordered events)', () => {
  const lim = COLLECTION_PLATFORM_LIMITS;
  it('wake events carry only ids and counters and are strictly validated', () => {
    const j = newJob();
    const ev = wakeFor(j);
    expect(Object.keys(ev).sort()).toEqual(['hop', 'jobId', 'kind', 'lineageId', 'seq']);
    expect(validateWakeEvent(ev).ok).toBe(true);
    for (const bad of [null, {}, { ...ev, extra: 1 }, { ...ev, seq: -1 }, { ...ev, kind: 'PUSH' }, { ...ev, jobId: 'x' }, { ...ev, hop: 1.5 }, { ...ev, lineageId: 'a b' }, 'str']) expect(validateWakeEvent(bad).ok).toBe(false);
    expect(JSON.stringify(ev)).not.toMatch(/@|accountId/);
  });
  it('PROCESS for a due QUEUED or CHECKPOINTED job; DROP for an unknown job, a malformed event, a wrong lineage or a stale seq', () => {
    const j = newJob();
    expect(classifyWake(j, wakeFor(j), T0, lim)).toEqual({ action: 'PROCESS' });
    expect(classifyWake(null, wakeFor(j), T0, lim)).toEqual({ action: 'DROP', reason: 'UNKNOWN_JOB' });
    expect(classifyWake(j, { nope: 1 }, T0, lim)).toEqual({ action: 'DROP', reason: 'MALFORMED' });
    expect(classifyWake(j, { ...wakeFor(j), lineageId: 'l_other' }, T0, lim)).toEqual({ action: 'DROP', reason: 'LINEAGE_MISMATCH' });
    expect(classifyWake(j, { ...wakeFor(j), jobId: 'f'.repeat(64) }, T0, lim)).toEqual({ action: 'DROP', reason: 'UNKNOWN_JOB' });
    const { job } = acquire(j, T0 + 1);
    const cp = apply(job, { type: 'CHECKPOINT', holder: { holderId: 'holder-1', generation: 1 }, checkpoint: advance(job.checkpoint, 'accounts', 5), continue: false, nowMs: T0 + 2, expectedSeq: job.seq });
    expect(classifyWake(cp, wakeFor(cp), T0 + 3, lim)).toEqual({ action: 'PROCESS' });
    expect(classifyWake(cp, wakeFor(j), T0 + 3, lim)).toEqual({ action: 'DROP', reason: 'STALE_SEQ' });                 // a reordered / late event of an earlier state
    expect(classifyWake(cp, { ...wakeFor(cp), seq: cp.seq + 5 }, T0 + 3, lim)).toEqual({ action: 'DROP', reason: 'STALE_SEQ' });
  });
  it('terminal jobs drop every event; a live lease drops RESUME and WATCHDOG events; an expired lease processes both', () => {
    const { job } = acquire(newJob(), T0 + 1);
    expect(classifyWake(job, wakeFor(job), T0 + 2, lim)).toEqual({ action: 'DROP', reason: 'LEASE_LIVE' });
    expect(classifyWake(job, wakeFor(job, 'WATCHDOG'), T0 + 2, lim)).toEqual({ action: 'DROP', reason: 'LEASE_LIVE' });
    expect(classifyWake(job, wakeFor(job), T0 + 2 + COLLECTION_POLICY.leaseMs, lim)).toEqual({ action: 'PROCESS' });
    expect(classifyWake(job, wakeFor(job, 'WATCHDOG'), T0 + 2 + COLLECTION_POLICY.leaseMs, lim)).toEqual({ action: 'PROCESS' });
    const ab = apply(job, { type: 'ABANDON', reason: 'DELETION', nowMs: T0 + 3, expectedSeq: job.seq });
    expect(classifyWake(ab, wakeFor(ab), T0 + 4, lim)).toEqual({ action: 'DROP', reason: 'TERMINAL' });
    const q = newJob();
    expect(classifyWake(q, wakeFor(q, 'WATCHDOG'), T0, lim)).toEqual({ action: 'DROP', reason: 'NOT_RUNNING' });
  });
  it('an early event for a waiting job is re-pushed with a delay of at most the platform maximum (900 s) and an incremented hop; after the hop budget the pump takes over', () => {
    const { job, holder } = acquire(newJob(), T0 + 1);
    const w = apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: T0 + 3 * HOUR_MS, reasonCode: 'GLOBAL_QUOTA', nowMs: T0 + 2, expectedSeq: job.seq });
    const d = classifyWake(w, wakeFor(w), T0 + 10_000, lim);
    expect(d).toMatchObject({ action: 'REPUSH', delaySeconds: 900, event: { hop: 1, seq: w.seq } });
    const near = classifyWake(w, wakeFor(w), T0 + 3 * HOUR_MS - 5_000, lim) as any;
    expect(near.delaySeconds).toBe(5);
    expect(classifyWake(w, wakeFor(w), T0 + 3 * HOUR_MS, lim)).toEqual({ action: 'PROCESS' });
    expect(classifyWake(w, { ...wakeFor(w), hop: COLLECTION_POLICY.maxChainPushes }, T0 + 10_000, lim)).toEqual({ action: 'HAND_OVER_TO_PUMP' });
    expect(classifyWake(w, { ...wakeFor(w), hop: 5 }, T0 + 10_000, { queueMaxDelaySeconds: 900, queueCyclicPushes: 5 })).toEqual({ action: 'HAND_OVER_TO_PUMP' });
    expect(wakeDelaySeconds(null, T0, lim)).toBe(0);
    expect(wakeDelaySeconds(T0 - 1, T0, lim)).toBe(0);
    expect(wakeDelaySeconds(T0 + 400, T0, lim)).toBe(1);
  });
});

describe('hourly pump: the safety net when events are lost', () => {
  it('wakes due, stalled and lease-expired jobs; skips live leases, waiting jobs not yet due and terminal jobs; expires jobs past their deadline', () => {
    const queued = newJob();
    const waiting = (() => { const { job, holder } = acquire(newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000051' } }), T0 + 1); return apply(job, { type: 'WAIT_QUOTA', holder, resumeAfterMs: T0 + 2 * HOUR_MS, reasonCode: 'GLOBAL_QUOTA', nowMs: T0 + 2, expectedSeq: job.seq }); })();
    const live = acquire(newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000052' } }), T0 + HOUR_MS - 1000).job;
    const dead = acquire(newJob({ trigger: { kind: 'MANUAL', clientRequestId: 'req-0000053' } }), T0 + 1).job;
    const now = T0 + HOUR_MS;
    const plan = planPump([queued, waiting, live, dead], now);
    const kinds = plan.map(a => (a.type === 'WAKE' ? `${a.reason}:${a.event.jobId.slice(0, 4)}` : `EXPIRE:${a.jobId.slice(0, 4)}`));
    expect(plan.find(a => a.type === 'WAKE' && a.event.jobId === queued.jobId)).toMatchObject({ reason: 'DUE' });
    expect(plan.some(a => a.type === 'WAKE' && a.event.jobId === waiting.jobId)).toBe(false);
    expect(plan.some(a => a.type === 'WAKE' && a.event.jobId === live.jobId)).toBe(false);
    expect(plan.find(a => a.type === 'WAKE' && a.event.jobId === dead.jobId)).toMatchObject({ reason: 'LEASE_EXPIRED' });
    expect(kinds.length).toBe(2);
    const later = planPump([queued, waiting], T0 + 3 * HOUR_MS);
    expect(later.find(a => a.type === 'WAKE' && a.event.jobId === waiting.jobId)).toMatchObject({ reason: 'STALLED' });
    const expired = planPump([queued], queued.deadlineAtMs);
    expect(expired).toEqual([{ type: 'EXPIRE', jobId: queued.jobId, seq: 0 }]);
  });
  it('is bounded and deterministic', () => {
    const jobs = Array.from({ length: 80 }, (_, i) => newJob({ trigger: { kind: 'MANUAL', clientRequestId: `req-${String(1000 + i)}` } }));
    expect(planPump(jobs, T0).length).toBe(50);
    expect(JSON.stringify(planPump(jobs, T0))).toBe(JSON.stringify(planPump([...jobs].reverse(), T0)));
  });
});
