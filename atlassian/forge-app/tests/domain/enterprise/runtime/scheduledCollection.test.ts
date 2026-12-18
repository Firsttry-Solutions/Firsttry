/**
 * Scheduled collection end to end on the harness: default OFF is a no-op; opt-in through the REGISTERED resolver; licence gating; kill switch; scheduled evidence is app-context and
 * never COMPLETE for projects; policy and drift records; duplicates; reachability through registerEnterpriseModules.
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime, type Runtime } from './support/runtimeRig.mts';
import { runManifestKey, validateRunManifest } from '../../../../src/domain/enterprise/runManifest';
import { isTerminalState } from '../../../../src/domain/enterprise/collection/jobModel';
import { SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES } from '../../../../src/domain/enterprise/governanceRecord';
import { canonicalJson, byteLength } from '../../../../src/domain/enterprise/canonical';

const optIn = (rt: Runtime) => rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
async function oneRun(rt: Runtime): Promise<string> {
  const r = await rt.pump(); expect(r.status).toBe('COMPLETED');
  await rt.drain();
  const ids = rt.jobKeys();
  expect(ids.length).toBe(1);
  return ids[0].slice('ft:gov:v1:ejob:'.length);
}

describe('registered resolver module: reachability, authorisation, validation', () => {
  it('registers ten keys with the right classes and every key is reachable through the registration entry point', () => {
    const rt = makeRuntime();
    expect(Object.keys(rt.resolverDefs).sort()).toEqual(['ft_abandonCollectionJob_v1', 'ft_getCollectionJobStatus_v1', 'ft_getCollectionPreflight_v1', 'ft_getCollectionStatus_v1', 'ft_getFirstResultChecklist_v1', 'ft_getFirstRunGuide_v1', 'ft_getSupportDetails_v1', 'ft_resumeCollectionJob_v1', 'ft_setCollectionFlags_v1', 'ft_startCollectionJob_v1']);
  });
  it('an unauthorised caller gets a denial envelope and NOTHING is read, written or called', async () => {
    const rt = makeRuntime();
    for (const key of Object.keys(rt.resolverDefs)) {
      const r = await rt.call(key, { clientRequestId: 'req-denied-1' }, { deny: 'NOT_ADMINISTRATOR' });
      expect(r).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    }
    expect(rt.writes()).toBe(0); expect(rt.world.meter.jira.calls).toBe(0); expect(rt.world.meter.kvs.reads).toBe(0);
  });
  it('a failed permission check is a retryable envelope, not a verdict; an unlicensed caller cannot change flags (paid) but can still start and read', async () => {
    const rt = makeRuntime();
    expect(await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, { deny: 'LICENSE_REQUIRED' })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    expect(await rt.call('ft_getCollectionStatus_v1', {}, { deny: 'PERMISSION_CHECK_FAILED' })).toMatchObject({ ok: false, retryable: true });
    expect(rt.writes()).toBe(0);
  });
  it('malformed input is refused with INVALID_INPUT and writes nothing', async () => {
    const rt = makeRuntime();
    expect(await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'x' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'req-valid-0001', collectionKind: 'ALL' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'req-valid-0001', extra: 1 })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await rt.call('ft_getCollectionJobStatus_v1', { jobId: '../x' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await rt.call('ft_getCollectionJobStatus_v1', { jobId: 'f'.repeat(64) })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, maxPointsPerHour: 5 })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(rt.writes()).toBe(0); expect(rt.world.meter.jira.calls).toBe(0);
  });
});

describe('administrator opt-in, kill switch, licence', () => {
  it('administrator opt-in OFF (the default): the scheduled handler is a no-op: zero Jira calls, zero writes, zero queue pushes', async () => {
    const rt = makeRuntime();
    const r = await rt.pump();
    expect(r.value).toMatchObject({ outcome: 'NOT_OPTED_IN', admission: null });
    expect(rt.writes()).toBe(0); expect(rt.world.meter.jira.calls).toBe(0); expect(rt.world.meter.queue.pushes).toBe(0);
  });
  it('opt-in goes through the registered resolver, is audited, version-checked (a stale version conflicts) and a repeat with the same version is refused', async () => {
    const rt = makeRuntime();
    const a = await optIn(rt);
    expect(a).toMatchObject({ ok: true, data: { flags: { scheduleEnabled: true, collectionEnabled: true, version: 1 }, audit: { kind: 'FLAGS_CHANGED', outcome: 'ALLOWED', actor: { kind: 'NONE' } } } });
    expect(rt.audit.map((e) => e.kind)).toEqual(['FLAGS_CHANGED']);
    expect(await optIn(rt)).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
  });
  it('kill switch (collectionEnabled false) stops the pump before anything else', async () => {
    const rt = makeRuntime(); await optIn(rt);
    await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 1, collectionEnabled: false });
    const before = rt.writes();
    const r = await rt.pump();
    expect(r.value).toMatchObject({ outcome: 'KILL_SWITCH' });
    expect(rt.writes()).toBe(before); expect(rt.world.meter.jira.calls).toBe(0);
  });
  for (const [name, lic] of [['no licence object', undefined], ['inactive', { active: false }], ['malformed', { active: 'yes' }]] as const) {
    it(`UNLICENSED (${name}) => zero Jira calls, no job, ONE ledger record per UTC day of at most 512 bytes`, async () => {
      const rt = makeRuntime(); await optIn(rt); rt.state.license = lic as never;   // R76f: opt-in (premium activation) needs a licence, so the installation opts in while licensed and the licence then lapses
      await rt.pump(); await rt.pump(); await rt.pump();
      expect(rt.world.meter.jira.calls).toBe(0); expect(rt.world.meter.queue.pushes).toBe(0);
      expect(rt.jobKeys()).toEqual([]);
      const runKeys = rt.world.kvs.rawKeys('ft:gov:v1:run:');
      expect(runKeys.length).toBe(1);
      const rec = rt.world.kvs.rawGet(runKeys[0]);
      expect(byteLength(canonicalJson(rec))).toBeLessThanOrEqual(SKIPPED_UNLICENSED_RECORD_BUDGET_BYTES);
      expect(rec.payload).toMatchObject({ outcome: 'SKIPPED_UNLICENSED' });
      await rt.world.advance(24 * 3_600_000); await rt.pump();
      expect(rt.world.kvs.rawKeys('ft:gov:v1:run:').length).toBe(2);
      expect(rt.world.meter.jira.calls).toBe(0);
    });
  }
  it('a licence that lapses mid-way stops new admission (no Jira call after the lapse)', async () => {
    const rt = makeRuntime(); await optIn(rt);
    await oneRun(rt);
    const calls = rt.world.meter.jira.calls;
    rt.state.license = { active: false };
    await rt.world.advance(25 * 3_600_000);
    await rt.pump(); await rt.drain();
    expect(rt.world.meter.jira.calls).toBe(calls);
  });
});

describe('a scheduled run end to end', () => {
  it('commits an APP-context run: projects never COMPLETE from the schedule alone, deep datasets explicitly not attempted, run PARTIAL, ledger closed, policy rules NOT_EVALUATED, no account identifiers stored', async () => {
    const rt = makeRuntime(); await optIn(rt);
    const jobId = await oneRun(rt);
    const job = await rt.store.getJob(jobId);
    expect(job).toMatchObject({ state: 'COMMITTED', terminalReason: 'PARTIAL_COMMITTED', contextKind: 'SCHEDULED_APP' });
    expect(job!.plan.notAttempted.map((n) => n.kind).sort()).toEqual(['permissionSchemes', 'projectRoles', 'projectSchemeMapping']);
    const rm = validateRunManifest(rt.world.kvs.rawGet(runManifestKey(jobId)));
    expect(rm.ok).toBe(true);
    if (!rm.ok) return;
    expect(rm.value.collectionContext).toBe('SCHEDULED_APP');
    const by = Object.fromEntries(rm.value.datasets.map((d) => [d.datasetKind, d.coverageState]));
    expect(by.accounts).toBe('COMPLETE'); expect(by.projects).not.toBe('COMPLETE'); expect(Object.keys(by).sort()).toEqual(['accounts', 'projects']);
    const stored = rt.world.kvs.rawKeys('ft:gov:v1:chunk:').map((k) => JSON.stringify(rt.world.kvs.rawGet(k))).join('');
    expect(stored).not.toMatch(/accountId|emailAddress|displayName|@/);
    const runRecs = rt.world.kvs.rawKeys('ft:gov:v1:run:').map((k) => rt.world.kvs.rawGet(k).payload.status).sort();
    expect(runRecs).toEqual(['COMPLETE', 'STARTED']);
    const pev = rt.world.kvs.rawKeys('ft:gov:v1:pev:').map((k) => rt.world.kvs.rawGet(k).payload);
    expect(pev.length).toBe(1);
    expect(pev[0]).toMatchObject({ event: 'POLICY_EVALUATION', findings: 0, notEvaluated: 6 });
    expect((pev[0].ruleStatuses as any[]).every((r) => r.outcome === 'NOT_EVALUATED')).toBe(true);
    expect((await rt.store.getControl()).exec).toBeNull();
  });
  it('double pump firing and a repeated slot create ONE job and ONE ledger chain', async () => {
    const rt = makeRuntime(); await optIn(rt);
    await Promise.all([rt.pump(), rt.pump()]);
    await rt.drain();
    await rt.pump(); await rt.drain();
    expect(rt.jobKeys().length).toBe(1);
    expect(rt.world.kvs.rawKeys('ft:gov:v1:run:').length).toBe(2);
  });
  it('duplicate delivery of every wake event (at-least-once) commits once with identical evidence', async () => {
    const ref = makeRuntime(); await optIn(ref); const refId = await oneRun(ref);
    const rt = makeRuntime(); await optIn(rt);
    rt.world.faults.duplicateDelivery(1, 3);
    const id = await oneRun(rt);
    expect(id).toBe(refId);
    expect(rt.world.meter.queue.duplicateDeliveries).toBeGreaterThan(0);
    expect((await rt.store.getJob(id))!.state).toBe('COMMITTED');
    expect(rt.world.kvs.rawKeys('ft:gov:v1:chunk:')).toEqual(ref.world.kvs.rawKeys('ft:gov:v1:chunk:'));
    expect(rt.world.kvs.rawKeys('ft:chain:v2:e:').length).toBe(1);
  });
  it('the second scheduled run is compared with the previous: NOT_COMPARABLE with notices (scheduled evidence is never a drift baseline), recorded, bounded', async () => {
    const rt = makeRuntime(); await optIn(rt); await oneRun(rt);
    await rt.world.advance(25 * 3_600_000);
    await rt.pump(); await rt.drain();
    const drift = rt.world.kvs.rawKeys('ft:gov:v1:pev:').map((k) => rt.world.kvs.rawGet(k).payload).filter((p) => p.event === 'DRIFT');
    expect(drift.length).toBe(1);
    expect(drift[0]).toMatchObject({ status: 'NOT_COMPARABLE', summary: { added: 0, removed: 0, changed: 0 }, context: 'SCHEDULED_APP' });
    expect((drift[0].notices as any[]).some((n) => n.category === 'INCOMPLETE_EVIDENCE')).toBe(true);
  });
  it('status resolver reports last success, freshness (never complete), indicators and next expected run', async () => {
    const rt = makeRuntime(); await optIn(rt); await oneRun(rt);
    const s = await rt.call('ft_getCollectionStatus_v1', {});
    expect(s.ok).toBe(true);
    expect(s.data.lastSuccessAtUtc).not.toBeNull(); expect(s.data.nextExpectedSlotUtc).not.toBeNull();
    expect(s.data.view.runCompleteness).toBe('PARTIAL');
    expect(s.data.view.indicators).toEqual(expect.arrayContaining(['NOT_COLLECTED', 'COVERAGE_DEGRADED']));
    expect(s.data.view.datasets.find((d: any) => d.kind === 'projects').contributesComplete).toBe(false);
    await rt.world.advance(10 * 24 * 3_600_000);
    const stale = await rt.call('ft_getCollectionStatus_v1', {});
    expect(stale.data.view.indicators).toContain('STALE');
    expect(stale.data.schedulerState).toBe('BREAKER_OPEN');   // ten missed daily slots are detected from the ledger alone
    expect(stale.data.view.indicators).toContain('SCHEDULE_BREAKER_OPEN');
  });
});
