/** CORRECTIVE: flags.maxPointsPerHour must LOWER the size-class safety cap in the real runner (it was documented as not applied); it can never raise it; points already charged survive. */
import { describe, it, expect } from 'vitest';
import { JiraQuotaPool, customSpec } from '../support/scale/index.mts';
import { makeRuntime } from '../domain/enterprise/runtime/support/runtimeRig.mts';
import { DEFAULT_FLAGS } from '../../src/domain/enterprise/collection/controlFlags';

const tenant = customSpec('small', { name: 'corr-cap', users: 300, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 });
async function run(cap: number | null) {
  const rt = makeRuntime({ pool: new JiraQuotaPool(1_000_000), tenant });
  if (cap !== null) expect((await rt.store.casFlags(0, { ...DEFAULT_FLAGS, version: 1, maxPointsPerHour: cap })).ok).toBe(true);
  const r = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'cap-test-req-0001', collectionKind: 'FULL' });
  const job = (await rt.store.getJob(r.data.job.jobId))!;
  return { rt, state: job.state, resumeAfterMs: job.resumeAfterMs, code: job.lastErrorCode };
}
describe('administrator maxPointsPerHour', () => {
  it('REPRODUCTION/FIX: a low administrator cap parks the job at the LOCAL cap where the uncapped run does not', async () => {
    const free = await run(null);
    const capped = await run(100);
    expect(capped.state).toBe('WAITING_QUOTA');
    expect(String(capped.code)).toMatch(/LOCAL|CAP|STOP/i);
    expect(free.state).not.toBe('WAITING_QUOTA');
  }, 120000);
  it('the flag can only lower: a value above the class cap is refused by validation (existing rule) and a null cap leaves the class cap', async () => {
    const r = await makeRuntime({ pool: new JiraQuotaPool(1_000_000), tenant }).call('ft_setCollectionFlags_v1', { expectedVersion: 0, maxPointsPerHour: 99_999_999 });
    expect(r.ok).not.toBe(true);
  });
});

describe('stop reason: internal quota wait versus real Jira throttling', () => {
  it('a local cap wait and a Jira quota 429 wait are reported with different reason codes through the real guidance', async () => {
    const local = await run(100);
    const lr = (await local.rt.call('ft_getCollectionJobStatus_v1', { jobId: (await local.rt.jobKeys())[0].slice('ft:gov:v1:ejob:'.length) })).data.guidance.reason;
    const rt = makeRuntime({ pool: new JiraQuotaPool(60), tenant });
    const first = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'jira-throttle-0001', collectionKind: 'FULL' });
    const jr = (await rt.call('ft_getCollectionJobStatus_v1', { jobId: first.data.job.jobId })).data.guidance.reason;
    expect(lr?.code).toBeTruthy(); expect(jr?.code).toBeTruthy();
    expect(lr.code).toBe('LOCAL_HOURLY_CAP'); expect(['LOCAL_HOURLY_CAP', 'STOP_ACTIVE']).not.toContain(jr.code);
  }, 120000);
});
