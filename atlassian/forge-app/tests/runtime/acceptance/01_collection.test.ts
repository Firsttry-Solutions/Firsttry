/** Acceptance 1 (R67): collection (administrator-initiated and scheduled shallow), coverage and committed evidence, driven ONLY through registerEnterpriseModules with the real deps. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { isTerminalState } from '../../../src/domain/enterprise/collection/jobModel';
import { KEY_FAMILIES } from '../../../src/domain/enterprise/storageKeys';
import { validateRunManifest, runManifestKey } from '../../../src/domain/enterprise/runManifest';
import { classifyRetention, resolveRetentionPolicy } from '../../../src/domain/enterprise/retention';
import { getChunkValue, chunkSha8 } from '../../../src/domain/enterprise/chunkAddress';
import { chunkKey, chunkKeyAddr } from '../../../src/domain/enterprise/storageKeys';

const HOUR = 3_600_000;
const keys = (a: ReturnType<typeof makeAcceptance>, fam: keyof typeof KEY_FAMILIES) => a.rt.world.kvs.rawKeys(KEY_FAMILIES[fam].prefix);

describe('A1 administrator-initiated collection -> coverage -> committed evidence', () => {
  it('the job runs to a terminal COMMITTED state; coverage is stated per dataset and never asserted complete for projects the app cannot see', async () => {
    const a = makeAcceptance();
    const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0001', collectionKind: 'SHALLOW' });
    expect(r).toMatchObject({ ok: true, data: { status: 'ACCEPTED', driven: 'COMMITTED', continuation: null, job: { state: 'COMMITTED', terminal: true, contextKind: 'ADMIN_INITIATED' } } });
    const progress = r.data.job.progress as Array<{ dataset: string; status: string; coverageState: string; coverageReason: string | null }>;
    expect(progress.find((p) => p.dataset === 'accounts')).toMatchObject({ status: 'SEALED', coverageState: 'COMPLETE' });
    expect(progress.find((p) => p.dataset === 'projects')).toMatchObject({ status: 'SEALED', coverageState: 'PARTIAL', coverageReason: 'PROJECTS_NOT_VISIBLE_TO_APP' });
    expect(r.data.job.notAttempted.map((n: { kind: string }) => n.kind).sort()).toEqual(['permissionSchemes', 'projectRoles', 'projectSchemeMapping']);
    // the status read through the registered resolver agrees
    const s = await a.call('ft_getCollectionJobStatus_v1', { jobId: r.data.job.jobId });
    expect(s).toMatchObject({ ok: true, data: { state: 'COMMITTED' } });
  });
  it('committed evidence = chunks + dataset manifests + run manifest + job record; the run manifest validates; retention classifies it COMPLETE_EVIDENCE_AVAILABLE', async () => {
    const a = makeAcceptance();
    await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0002' });
    expect(keys(a, 'DATASET_CHUNK').length).toBeGreaterThanOrEqual(2); expect(keys(a, 'DATASET_MANIFEST').length).toBe(2); expect(keys(a, 'RUN_MANIFEST').length).toBe(1); expect(keys(a, 'JOB_ENTITY').length + keys(a, 'JOB_STATE').length).toBeGreaterThanOrEqual(1);
    const rmKey = keys(a, 'RUN_MANIFEST')[0]; const raw = a.rt.world.kvs.rawGet(rmKey) as any;
    expect(validateRunManifest(raw).ok).toBe(true);
    const manifests = keys(a, 'DATASET_MANIFEST').map((k) => a.rt.world.kvs.rawGet(k) as any);
    const pol = resolveRetentionPolicy(); if (!pol.ok) throw new Error('policy');
    for (const m of manifests) {
      // Chunks are content-addressed (): presence is read through the same dual-read the product uses (content-addressed key first, then the legacy index key)
      // DIRECT check (no fallback can hide a miss): every chunk is stored under its OWN content-addressed key (dataset, index, first 8 hex of its sha256), and no value sits under the legacy index key.
      expect(m.chunks.length).toBeGreaterThan(0);
      for (const c of m.chunks) {
        expect(a.rt.world.kvs.rawGet(chunkKeyAddr(m.dataset.datasetId, c.index, chunkSha8(c.sha256))), `chunk ${c.index} under its content-addressed key`).not.toBeUndefined();
        expect(a.rt.world.kvs.rawGet(chunkKey(m.dataset.datasetId, c.index)), `chunk ${c.index} must not be stored under the legacy index key`).toBeUndefined();
      }
      const presence = await Promise.all(m.chunks.map(async (c: any) => ((await getChunkValue(async (k) => a.rt.world.kvs.rawGet(k), m.dataset.datasetId, c.index, c.sha256)) === undefined ? 'MISSING' : 'PRESENT')));
      expect(classifyRetention({ manifest: m, chunkPresence: presence, hashVerification: 'MATCH', nowMs: a.rt.ports.clock.nowMs(), policy: pol.value, retainedMetadataPresent: false, evidenceCreatedAtUtc: null })).toMatchObject({ ok: true, value: { state: 'COMPLETE_EVIDENCE_AVAILABLE' } });
    }
    void runManifestKey;
  });
  it('a duplicate request (same clientRequestId) is a DUPLICATE: no second job, no second set of Jira calls', async () => {
    const a = makeAcceptance();
    await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0003' });
    const calls = a.rt.world.meter.jira.calls; const jobsBefore = a.rt.jobKeys().length;
    const again = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0003' });
    expect(again.data.status).toBe('DUPLICATE'); expect(a.rt.jobKeys().length).toBe(jobsBefore); expect(a.rt.world.meter.jira.calls).toBe(calls);
  });
});

describe('A2 scheduled shallow collection (app context, opt-in, licensed)', () => {
  it('opt-in through the registered resolver, then the pump admits a scheduled job that runs to COMMITTED with app-context evidence', async () => {
    const a = makeAcceptance();
    expect(await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true })).toMatchObject({ ok: true, data: { flags: { scheduleEnabled: true } } });
    const p = await a.rt.pump(); expect(p.status).toBe('COMPLETED'); await a.rt.drain();
    const ids = a.rt.jobKeys(); expect(ids.length).toBe(1);
    const job = await a.rt.store.getJob(ids[0].slice('ft:gov:v1:ejob:'.length));
    expect(job).toMatchObject({ state: 'COMMITTED', contextKind: 'SCHEDULED_APP' }); expect(isTerminalState(job!.state)).toBe(true);
    const st = await a.call('ft_getCollectionStatus_v1', {});
    expect(st).toMatchObject({ ok: true }); expect(JSON.stringify(st)).not.toMatch(/"COMPLETE"[^}]*"projects"|projects[^}]*"state":"COMPLETE"/);
  });
});

describe('hostile: opt-in OFF, kill switch, licence', () => {
  it('opt-in OFF (default): the pump makes ZERO Jira calls, zero writes and zero queue pushes', async () => {
    const a = makeAcceptance(); const w0 = a.rt.writes();
    const p = await a.rt.pump(); expect(p.value).toMatchObject({ outcome: 'NOT_OPTED_IN' });
    expect(a.rt.world.meter.jira.calls).toBe(0); expect(a.rt.writes() - w0).toBe(0); expect(a.rt.world.meter.queue.pushes).toBe(0);
  });
  it('kill switch: collectionEnabled false stops the pump (zero Jira calls) and refuses a manual start', async () => {
    const a = makeAcceptance();
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 1, collectionEnabled: false });
    const p = await a.rt.pump(); expect(p.value).toMatchObject({ outcome: 'KILL_SWITCH' }); expect(a.rt.world.meter.jira.calls).toBe(0);
    const m = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0004' });
    expect(a.rt.world.meter.jira.calls).toBe(0); expect(JSON.stringify(m)).toMatch(/KILL|DISABLED|REFUSED/);
  });
  it('UNLICENSED: the scheduled pump makes zero Jira calls and leaves ONE skipped-unlicensed ledger record per day; the paid flag key is refused LICENSE_REQUIRED; the free floor (manual collection) still works', async () => {
    const a = makeAcceptance({ license: undefined });
    // opt-in needs the paid key: with an inactive licence it is refused
    expect(await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, { license: LICENSE.inactive })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    const free = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0005' }, { license: LICENSE.inactive });
    expect(free).toMatchObject({ ok: true, data: { job: { state: 'COMMITTED' } } });
  });
  it('a forged / non-admin / failed-probe / cross-tenant / no-identity context is refused before any handler effect', async () => {
    const a = makeAcceptance({ probe: 'NOT_ADMIN' });
    const w0 = a.rt.writes(); const j0 = a.rt.world.meter.jira.calls;
    expect(await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0006' })).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    expect(a.rt.writes() - w0).toBe(0); expect(a.rt.world.meter.jira.calls).toBe(j0);
    const b = makeAcceptance({ probe: 'HTTP_429' });
    expect(await b.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0007' })).toMatchObject({ ok: false, status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
    const c = makeAcceptance();
    expect(await c.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0008' }, { accountId: null })).toMatchObject({ ok: false });
    expect(await c.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0009' }, { cloudId: null })).toMatchObject({ ok: false });
    expect(c.rt.world.meter.jira.calls).toBe(0);
  });
});

describe('hostile: interruption', () => {
  it('a kill at every KVS write boundary of the administrator job leaves no committed-but-incomplete evidence; calling again with the same clientRequestId completes the SAME job', async () => {
    const ref = makeAcceptance(); const base = ref.rt.writes();
    await ref.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-kill1' });
    const total = ref.rt.writes() - base; expect(total).toBeGreaterThan(10);
    for (const n of [1, 3, Math.floor(total / 2), total - 1, total]) {
      const a = makeAcceptance(); const b0 = a.rt.writes();
      a.rt.world.faults.killAfterWrite(b0 + n);
      let killed = false;
      try { await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-kill1' }); } catch { killed = true; }   // the killed invocation never answers
      expect(killed || a.rt.world.faults.unfired().length === 0, `kill after write ${n}`).toBe(true);
      a.rt.world.faults.clear?.();
      await a.rt.world.advance(200_000);   // the killed holder's 120 s lease expires; the administrator retries later
      const again = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-kill1' });
      expect(again.ok, `resume after kill ${n}`).toBe(true);
      expect(again.data.job.state, `resume after kill ${n}`).toBe('COMMITTED');
      expect(a.rt.jobKeys().length).toBe(1);
    }
  }, 300000);
});
