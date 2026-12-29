/**
 * R77 TTV: time to FIRST USEFUL evidence of an administrator FULL collection, measured in the virtual-time harness (MEASURED_LOCAL, not hosted), flag ENTERPRISE_FIRST_SLICE off (current behaviour) and on.
 * "First useful evidence" = the first COMMITTED, hash-verified, coverage-labelled run that the product can read (latest committed run exists). "Deep evidence" = the full run that the effective-access review needs
 * (schemes + scheme mapping + roles); it is NOT claimed earlier. The administrator presses again exactly when the reported pause ends (best case: real people are slower). Synthetic tenants only.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { latestCommittedRun } from '../../../src/infra/enterprise/pumpMaintenance';
import { buildCollectionRuntime } from '../../../src/infra/enterprise/collectionRuntime';
import { manifestKey } from '../../../src/domain/enterprise/storageKeys';
import { deriveDatasetId } from '../../../src/domain/enterprise/shardedEvidence';

const who = { accountId: 'SYN_admin' };
const BASE = Date.UTC(2026, 11, 5, 10, 0, 0);
const FULL = process.env.FT_SCALE_FULL === '1';
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

async function measure(tier: 'small' | 'medium' | 'large' | 'xl', offsetMin: number, firstSlice: boolean) {
  const a = makeAcceptance({ identity: 'ON', tenant: tier, sizeClass: tier, firstSlice, startMs: BASE + offsetMin * 60_000 } as never);
  const t0 = a.rt.world.clock.now(); let tAny: number | null = null; let calls = 0; let last: any;
  while (calls++ < 3000) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `ttv-${tier}-${offsetMin}-0001`, collectionKind: 'FULL' }, who);
    if (tAny === null && (await latestCommittedRun(a.rt.kv)) !== null) tAny = a.rt.world.clock.now() - t0;
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);   // no pause reported: the page repeats the call at once (2 s)
  }
  const tCommit = a.rt.world.clock.now() - t0;
  const interim = a.rt.audit.filter((e) => e.kind === 'FIRST_SLICE_PUBLISHED').length;
  return { tAnyMin: Math.round(((tAny ?? tCommit) / 60_000) * 10) / 10, tDeepMin: Math.round((tCommit / 60_000) * 10) / 10, state: last?.data?.job?.state as string, interim, calls, points: a.rt.world.meter.jira.points };
}

describe('time to first useful evidence by tier (virtual time; median over three start phases inside the UTC hour)', () => {
  const tiers: Array<'small' | 'medium' | 'large' | 'xl'> = FULL ? ['small', 'medium', 'large', 'xl'] : ['small', 'medium', 'large'];
  const offsets = [0, 20, 40];
  it.each(tiers)('%s: first committed evidence is never later with the flag, never claims deep evidence earlier, and the flag-off path is unchanged', async (tier) => {
    const off = [] as Awaited<ReturnType<typeof measure>>[]; const on = [] as Awaited<ReturnType<typeof measure>>[];
    for (const o of tier === 'xl' ? [0, 30] : offsets) { off.push(await measure(tier, o, false)); on.push(await measure(tier, o, true)); }
    const row = { tier, offsetsMin: tier === 'xl' ? [0, 30] : offsets, flagOff: { firstUsefulMedianMin: median(off.map((r) => r.tAnyMin)), deepMedianMin: median(off.map((r) => r.tDeepMin)) }, flagOn: { firstUsefulMedianMin: median(on.map((r) => r.tAnyMin)), deepMedianMin: median(on.map((r) => r.tDeepMin)), interimRuns: on.map((r) => r.interim) }, finalStates: [...off, ...on].map((r) => r.state) };
    process.stdout.write(`\n[R77_TTV] ${JSON.stringify(row)}\n`);
    for (const r of off) { expect(r.interim, 'flag off publishes no interim run').toBe(0); expect(r.tAnyMin, 'flag off: the first committed run is the final run').toBe(r.tDeepMin); }
    on.forEach((r, i) => { expect(r.tAnyMin, "no worse than 0.5 min (one extra yield from the new order) when no quota wait happens").toBeLessThanOrEqual(off[i].tAnyMin + 0.5); expect(r.tDeepMin, 'deep evidence is the final run: reported when it commits, never earlier').toBeGreaterThanOrEqual(r.tAnyMin); expect(r.tDeepMin, 'the shorter local-cap jitter and the new order never make the final run later').toBeLessThanOrEqual(off[i].tDeepMin + 1); });
    if (tier !== 'small') expect(row.flagOn.firstUsefulMedianMin, 'a quota wait happened before the final commit, so a verified interim run exists earlier').toBeLessThan(row.flagOff.firstUsefulMedianMin);
  }, 1_800_000);
});

describe('truthfulness and hostile cases (flag on)', () => {
  const spec = () => customSpec('small', { name: 'r77ttv', users: 400, projects: 60, hiddenFromApp: 0, schemes: 12, shortPageRate: 0 }) as never;
  const drive = async (a: ReturnType<typeof makeAcceptance>, id: string, onWait?: (j: any) => Promise<void>) => {
    let last: any; for (let i = 0; i < 60; i++) { last = await a.call('ft_startCollectionJob_v1', { clientRequestId: id, collectionKind: 'FULL' }, who); const j = last.data.job; if (j.terminal) break; if (j.state === 'WAITING_QUOTA' && onWait) await onWait(j); await a.rt.world.advance(Math.max(30_000, (j.resumeAfterMs ?? 0) - a.rt.world.clock.now() + 1000)); }
    return last.data.job;
  };
  const kindsOf = async (a: ReturnType<typeof makeAcceptance>, runId: string) => { const out: Record<string, any> = {}; for (const k of ['accounts', 'projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'] as const) { const m: any = await a.rt.kv.get(manifestKey(deriveDatasetId(runId, k))); if (m) out[k] = m.coverage; } return out; };

  it('the interim run holds only SEALED datasets with unchanged coverage, the access review is not claimed from it, and the final run is the newest', async () => {
    const a = makeAcceptance({ identity: 'ON', firstSlice: true, startMs: BASE, tenant: spec() } as never);
    let interimRun: string | null = null; let accessDuringWait: any = null; let during: any = null;
    const job = await drive(a, 'ttv-truth-0001', async () => { interimRun = (await latestCommittedRun(a.rt.kv))?.runId ?? null; accessDuringWait = (await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data; during = await a.call('ft_getFirstRunGuide_v1', {}, who); });
    expect(job.state).toBe('COMMITTED');
    expect(interimRun, 'an interim run was readable during the wait').not.toBeNull(); expect(interimRun).not.toBe(job.jobId);
    expect(accessDuringWait.status).toBe('NOT_AVAILABLE');   // schemes, mapping and roles are not all present: never EVALUATED/PARTIAL from the interim run
    expect(during.data.steps.find((s: any) => s.id === 'COLLECT').state, 'the guide does not show the full collection as done').not.toBe('DONE');
    const interimKinds = await kindsOf(a, interimRun as unknown as string); const finalKinds = await kindsOf(a, job.jobId);
    expect(Object.keys(interimKinds).sort()).toEqual(['permissionSchemes', 'projectRoles', 'projectSchemeMapping', 'projects']);   // accounts were not finished: absent, not guessed. (projectRoles is sealed by now since project reads run six at a time; the access review is still not claimed from the interim run, as asserted above)
    expect(interimKinds.accounts, 'an unfinished dataset is never in the interim run').toBeUndefined();
    for (const k of Object.keys(interimKinds)) expect(interimKinds[k]).toEqual(finalKinds[k]);
    expect((await latestCommittedRun(a.rt.kv))?.runId).toBe(job.jobId);
    expect((await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data.status).toMatch(/EVALUATED|PARTIAL/);
    const events = a.rt.audit.filter((e) => e.kind === 'FIRST_SLICE_PUBLISHED'); expect(events.length).toBeGreaterThanOrEqual(1);
    expect(new Set(events.map((e) => e.subjectRef)).size, 'one run per sealed set (idempotent)').toBe(events.length);
  }, 300_000);

  it('flag off: no interim run, no audit event, the original order (accounts first)', async () => {
    const a = makeAcceptance({ identity: 'ON', startMs: BASE, tenant: spec() } as never);
    const first: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'ttv-off-0001', collectionKind: 'FULL' }, who);
    expect(first.data.job.progress.find((p: any) => p.dataset === 'accounts').status).toBe('SEALED');
    await drive(a, 'ttv-off-0001');
    expect(a.rt.audit.filter((e) => e.kind.startsWith('FIRST_SLICE'))).toEqual([]);
  }, 300_000);

  it('a Jira quota 429 (tenant based) keeps the full Retry-After and jitter; the interim run is still verified and labelled', async () => {
    const a = makeAcceptance({ identity: 'ON', firstSlice: true, startMs: BASE, tenant: spec() } as never);
    a.rt.world.faults.jiraFault('quota-on-roles', { path: /\/role\//, nth: 3, times: 1 }, { kind: '429', retryAfterSec: 2400, reason: 'jira-quota-tenant-based' } as never);
    const waits: number[] = []; const t0 = a.rt.world.clock.now();
    const job = await drive(a, 'ttv-429-0001', async (j) => { waits.push(j.resumeAfterMs - a.rt.world.clock.now()); });
    expect(waits.length).toBeGreaterThanOrEqual(1); expect(waits[0], 'at least Retry-After').toBeGreaterThanOrEqual(2400 * 1000);
    expect(job.state).toBe('COMMITTED'); expect(a.rt.audit.some((e) => e.kind === 'FIRST_SLICE_PUBLISHED')).toBe(true);
    expect(a.rt.world.clock.now() - t0).toBeGreaterThan(2400 * 1000);
  }, 300_000);

  it('partial failure: an interim publication that fails is reported (audit FIRST_SLICE_FAILED), never hidden, and does not stop or corrupt the job', async () => {
    const a = makeAcceptance({ identity: 'ON', firstSlice: true, startMs: BASE, tenant: spec() } as never);
    const chain = a.rt.ports.chain; let failed = 0; const real = chain.register.bind(chain);
    (chain as any).register = async (r: any) => { if (failed === 0) { failed++; throw Object.assign(new Error('chain down'), { code: 'CHAIN_DOWN' }); } return real(r); };
    const job = await drive(a, 'ttv-fail-0001');
    expect(failed).toBe(1); expect(job.state).toBe('COMMITTED');
    const bad = a.rt.audit.filter((e) => e.kind === 'FIRST_SLICE_FAILED'); expect(bad.length).toBe(1); expect(bad[0].outcome).toBe('FAILED'); expect(bad[0].reasonCode).toBe('CHAIN_DOWN');
    expect((await latestCommittedRun(a.rt.kv))?.runId).toBe(job.jobId);
    expect((await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data.status).toMatch(/EVALUATED|PARTIAL/);
  }, 300_000);

  it('the scheduled (app) path never publishes an interim run and ignores the flag', async () => {
    const a = makeAcceptance({ identity: 'ON', firstSlice: true, startMs: BASE, tenant: spec() } as never);
    const rt = buildCollectionRuntime(a.rt.ports, { budgetKind: 'PUMP', contextKind: 'SCHEDULED_APP' });
    const r = await rt.executor.commitInterim({ job: { contextKind: 'SCHEDULED_APP' } as never, checkpoint: { datasets: {} } as never, holder: { holderId: 'h', generation: 1 }, budget: { remainingHardMs: () => 99_000 } });
    expect(r).toEqual({ kind: 'SKIPPED', code: 'DISABLED' });
  });
});
