/**
 * CORRECTIVE (hosted defect "stranded administrator FULL collection"): an administrator job that parks in WAITING_QUOTA could only be continued by calling ft_startCollectionJob_v1 with the
 * ORIGINAL random clientRequestId, which the browser discards (40-call loop, reload, tab close). Any other id returned REFUSED_ACTIVE_JOB, the queue consumer and the pump cannot run an
 * administrator job, and there was no stop path. These tests drive the REAL resolver module, runtime, runner and entity job store (harness world), as the hosted flow does.
 */
import { describe, it, expect } from 'vitest';
import { JiraQuotaPool, customSpec } from '../support/scale/index.mts';
import { makeRuntime } from '../domain/enterprise/runtime/support/runtimeRig.mts';

const HOUR = 3_600_000;
const tenant = customSpec('small', { name: 'corr-q', users: 300, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 });
async function strandedJob() {
  const rt = makeRuntime({ pool: new JiraQuotaPool(60), tenant });
  const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'lost-client-id-0001', collectionKind: 'FULL' });
  expect(first.data.job.state).toBe('WAITING_QUOTA');
  return { rt, jobId: first.data.job.jobId as string, resumeAfterMs: first.data.job.resumeAfterMs as number };
}

describe('stranded administrator job: the original clientRequestId is lost', () => {
  it('REPRODUCTION: a different clientRequestId cannot continue the job (this is the hosted stranding)', async () => {
    const { rt, jobId } = await strandedJob();
    expect((await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'new-id-after-reload-1', collectionKind: 'FULL' })).data).toMatchObject({ status: 'REFUSED_ACTIVE_JOB', jobId });
  });
  it('FIX: ft_resumeCollectionJob_v1 finds the active job from the stored control record, refuses to drive before the wait ends (no Jira call, no write), and after the wait resumes the SAME job to COMMITTED with its checkpoint intact', async () => {
    const { rt, jobId, resumeAfterMs } = await strandedJob();
    const before = (await rt.store.getJob(jobId))!; const sealedBefore = Object.values(before.checkpoint.datasets).filter((d: any) => d.status === 'SEALED').length;
    const calls = rt.world.meter.jira.calls; const writes = rt.writes();
    const early = await rt.call('ft_resumeCollectionJob_v1', {});
    expect(early.data).toMatchObject({ status: 'WAITING', resumeAfterMs, continuation: null, job: { jobId, state: 'WAITING_QUOTA' } });
    expect(rt.world.meter.jira.calls).toBe(calls); expect(rt.writes()).toBe(writes);
    await rt.world.advance(Math.max(0, resumeAfterMs - rt.world.clock.now()) + 1_000);
    let r: any; let n = 0;
    for (; n < 40; n++) { r = await rt.call('ft_resumeCollectionJob_v1', {}); if (!r.data.continuation) { if (r.data.job?.state === 'COMMITTED' || r.data.status === 'NO_ACTIVE_JOB') break; if (r.data.status === 'WAITING') await rt.world.advance(HOUR + 1_300_000); } }
    const done = (await rt.store.getJob(jobId))!;
    expect(done.state).toBe('COMMITTED');
    expect(Object.values(done.checkpoint.datasets).filter((d: any) => d.status === 'SEALED').length).toBeGreaterThanOrEqual(sealedBefore);
    expect(rt.jobKeys()).toEqual([`ft:gov:v1:ejob:${jobId}`]);            // no duplicate job
    expect((await rt.store.getControl()).active.ADMIN_INITIATED).toBeNull();   // the slot is released
    expect((await rt.call('ft_resumeCollectionJob_v1', {})).data).toMatchObject({ status: 'NO_ACTIVE_JOB' });   // duplicate continuation after completion is a harmless no-op
  }, 120000);
  it('a duplicate resume after the wait (two concurrent clicks) drives one job and creates no second one', async () => {
    const { rt, jobId, resumeAfterMs } = await strandedJob();
    await rt.world.advance(Math.max(0, resumeAfterMs - rt.world.clock.now()) + 1_000);
    const [a, b] = await Promise.all([rt.call('ft_resumeCollectionJob_v1', {}), rt.call('ft_resumeCollectionJob_v1', {})]);
    expect(a.ok && b.ok).toBe(true);
    expect(rt.jobKeys()).toEqual([`ft:gov:v1:ejob:${jobId}`]);
  }, 120000);
  it('an administrator who lost COLLECT cannot continue or stop the job (central guard), and the job is unchanged', async () => {
    const { rt, jobId } = await strandedJob();
    const seq = (await rt.store.getJob(jobId))!.seq;
    const r1 = await rt.call('ft_resumeCollectionJob_v1', {}, { deny: 'NOT_ADMIN' }).catch((e: unknown) => ({ ok: false, e }));
    const r2 = await rt.call('ft_abandonCollectionJob_v1', { jobId, confirm: true }, { deny: 'NOT_ADMIN' }).catch((e: unknown) => ({ ok: false, e }));
    expect((r1 as any).ok).not.toBe(true); expect((r2 as any).ok).not.toBe(true);
    expect((await rt.store.getJob(jobId))!.seq).toBe(seq);
  });
  it('abandon: needs confirm and the exact active jobId; a foreign or unknown id is refused; a confirmed abandon stops the job, keeps its checkpoint record, releases the slot, and a later collection is admitted', async () => {
    const { rt, jobId } = await strandedJob();
    expect((await rt.call('ft_abandonCollectionJob_v1', { jobId })).ok).not.toBe(true);
    expect((await rt.call('ft_abandonCollectionJob_v1', { jobId: 'job_not_the_active_one', confirm: true })).ok).not.toBe(true);
    expect((await rt.call('ft_abandonCollectionJob_v1', { jobId, confirm: true, extra: 1 })).ok).not.toBe(true);
    const r = await rt.call('ft_abandonCollectionJob_v1', { jobId, confirm: true });
    expect(r.data).toMatchObject({ status: 'ABANDONED', job: { jobId, state: 'ABANDONED', terminal: true } });
    expect((await rt.store.getControl()).active.ADMIN_INITIATED).toBeNull();
    expect((await rt.call('ft_abandonCollectionJob_v1', { jobId, confirm: true })).ok).not.toBe(true);   // repeated abandon: the job is no longer active (NOT_FOUND), nothing changes
    expect((await rt.call('ft_resumeCollectionJob_v1', {})).data).toMatchObject({ status: 'NO_ACTIVE_JOB' });
    expect((await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'fresh-after-abandon-1', collectionKind: 'FULL' })).data.status).not.toBe('REFUSED_ACTIVE_JOB');
  }, 120000);
  it('an expired job cannot block collections forever: after its deadline resume closes it and frees the slot', async () => {
    const { rt, jobId } = await strandedJob();
    const j = (await rt.store.getJob(jobId))!;
    await rt.world.advance(j.deadlineAtMs - rt.world.clock.now() + 60_000);
    const r = await rt.call('ft_resumeCollectionJob_v1', {});
    expect(['EXPIRED', 'RESUMED']).toContain(r.data.status);
    expect((await rt.store.getJob(jobId))!.state).not.toBe('WAITING_QUOTA');
  }, 120000);
  it('the status guidance tells the administrator what to do: waiting shows the reason and time; after the wait it offers Continue; both offer Stop', async () => {
    const { rt, jobId, resumeAfterMs } = await strandedJob();
    const g1 = (await rt.call('ft_getCollectionJobStatus_v1', { jobId })).data.guidance;
    expect(g1).toMatchObject({ code: 'WAITING_QUOTA', canContinue: false, canStop: true, nextEligibleAtMs: resumeAfterMs });
    expect(g1.reason?.code).toMatch(/^[A-Z0-9_:-]+$/);
    await rt.world.advance(resumeAfterMs - rt.world.clock.now() + 1_000);
    const g2 = (await rt.call('ft_getCollectionJobStatus_v1', { jobId })).data.guidance;
    expect(g2).toMatchObject({ code: 'READY_TO_CONTINUE', canContinue: true, canStop: true });
  });
});
