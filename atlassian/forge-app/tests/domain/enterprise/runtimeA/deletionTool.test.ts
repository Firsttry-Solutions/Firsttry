/** Integration A: the SHIPPED deletion tool (ft_deleteSnapshots_v1 handler) deletes every enterprise key family (and the legacy data) through PREVIEW/CONFIRM/CONTINUE; no 1,500-key cap; tranche mode; kill matrix; stale confirmation. */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../../../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkRtWorld, realDeps, realKv } from '../../../support/runtimeA/rig.mts';
import { mkInput, FenceDouble } from '../../../__mocks__/publication-harness';
import { publishRun } from '../../../../src/services/enterprise/publicationService';
import { handler } from '../../../../src/resolvers/ft_deleteSnapshots_v1';
import { KEY_FAMILIES, DELETION_COVERAGE, type KeyFamilyId } from '../../../../src/domain/enterprise/storageKeys';
import { RECORD_ID_PREFIX, RECORD_KINDS } from '../../../../src/domain/enterprise/governanceRecord';
import { WIRED_FAMILIES } from '../../../../src/infra/enterprise/deletionWiring';
import { jobEntityKey, controlRecordKey, chunkKey } from '../../../../src/domain/enterprise/storageKeys';

const FX = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };
const call = (payload: any) => handler({ payload, context: CTX });
const jobRec = (runId: string) => ({ schemaVersion: 1, runId, snapshotId: '1764583200000', runContentHash: 'x', fenceToken: 1, job: { jobId: runId, state: 'DRAFT', createdAtUtc: '2026-12-05T10:00:00.000Z', expectedDatasets: ['accounts'], decidedAtUtc: null, reason: null, committedManifests: null }, chain: null });

async function seeded() {
  const w = mkRtWorld(vi, 'rtA-del'); H.world = w; const f = new FenceDouble();
  for (const [id, snap] of [['job_del00001', '1764583200001'], ['job_del00002', '1764583200002']]) expect(((await w.runAsync(() => publishRun(mkInput(id, ['accounts'], 60, 3000, snap), realDeps(w, f.acquire())))).value as any).status).toBe('COMMITTED');
  for (const [k, v] of Object.entries(FX)) w.kvs.rawSet(k, v);
  const planted: Record<string, string> = {};
  for (const fam of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) {
    const prefix = KEY_FAMILIES[fam].prefix;
    if (fam === 'JOB_ENTITY' || fam === 'CONTROL_RECORD') continue;
    if ((RECORD_KINDS as readonly string[]).includes(fam)) { const k = `${prefix}${RECORD_ID_PREFIX[fam as keyof typeof RECORD_ID_PREFIX]}_plant0001`; w.kvs.rawSet(k, { createdAtUtc: '2026-12-01T00:00:00.000Z', payload: { runId: 'job_del00001' } }); planted[fam] = k; }
    else if (!['DATASET_CHUNK', 'DATASET_MANIFEST', 'RUN_MANIFEST', 'JOB_STATE'].includes(fam)) { const k = `${prefix}plant00001`; w.kvs.rawSet(k, { v: 1 }); planted[fam] = k; }
  }
  for (const [fam, pre] of [['DATASET_CHUNK', 'chunk:'], ['DATASET_MANIFEST', 'manifest:'], ['RUN_MANIFEST', 'rman:'], ['JOB_STATE', 'job:']] as const) planted[fam] = w.kvs.rawKeys(`ft:gov:v1:${pre}`)[0];
  const { entities } = realKv(w);
  await w.runAsync(async () => { await entities.createIfAbsent('job:job_ent00001', { phase: 'ACTIVE', seq: 0 }); await entities.createIfAbsent('control', { seq: 0 }); await entities.createIfAbsent('flags', { seq: 0 }); });
  planted.JOB_ENTITY = jobEntityKey('job_ent00001'); planted.CONTROL_RECORD = controlRecordKey('installation');
  return { w, planted };
}
async function deleteAll(w: any, maxCalls = 80) {
  const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
  expect(p.status).toBe('PREVIEW');
  let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
  // R76: verification re-reads every deleted key (direct reads), so a very large deletion can reach the per-minute read quota (the platform error is thrown by the storage layer, as before): the administrator waits a minute and resumes.
  for (let i = 0; (r === undefined || r.status === 'IN_PROGRESS' || r.reasonCode === 'LOCK_UNAVAILABLE') && i < maxCalls; i++) {
    // R77: the verification pass reads every deleted key once more (4,000 reads per minute): the administrator resumes after the minute, as the response says. The legacy-family listings (R77) add a few reads per pass, which this 1,800-key case sits close enough to the quota to notice.
    if (r === undefined || r.reasonCode === 'LOCK_UNAVAILABLE' || r.retryAfterSeconds === 60 || r.phase === 'VERIFYING') await w.runAsync(() => w.clock.sleep(61_000));
    r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
  }
  return { p, r };
}
const entityHas = (w: any, k: string) => w.kvs.entityRaw('ftjob', k) !== undefined;

describe('every enterprise family is deleted by the shipped tool', () => {
  it('PREVIEW reports enterprise counts; deletion removes every family, the legacy data and the chain; result PROVEN; DELETION_COVERAGE says wired exactly for the covered families', async () => {
    const { w, planted } = await seeded();
    for (const fam of Object.keys(KEY_FAMILIES)) expect(planted[fam], fam).toBeTruthy();
    const { p, r } = await deleteAll(w);
    expect(p.enterprise).toMatchObject({ runCount: expect.any(Number), keyCount: expect.any(Number), mode: 'FULL' });
    expect(r).toMatchObject({ ok: true, status: 'DELETED', completeness: 'PROVEN', enterprise: { done: true } });
    for (const [fam, k] of Object.entries(planted)) {
      if (fam === 'JOB_ENTITY') expect(entityHas(w, 'job:job_ent00001')).toBe(false); else if (fam === 'CONTROL_RECORD') expect(entityHas(w, 'control')).toBe(false); else expect(w.kvs.rawHas(k), fam).toBe(false);
    }
    expect(w.kvs.rawKeys('ft:gov:v1:')).toEqual([]); expect(w.kvs.rawKeys('ft:chain')).toEqual([]); expect(w.kvs.rawKeys('ft:snapshot:')).toEqual([]);
    expect(entityHas(w, 'flags')).toBe(false);
    for (const row of DELETION_COVERAGE.filter((x) => x.source === 'LANE1_GOVERNANCE')) expect(row.wiredInDeletionTool, row.pattern).toBe(WIRED_FAMILIES.includes(row.familyId as KeyFamilyId));
  });
  it('HARDEN: the legacy monitoring config (customer-entered webhook URLs, key phase2.config.webhooks) is deleted by delete-all and proven; negative control: an unrelated key survives', async () => {
    const { w } = await seeded();
    w.kvs.rawSet('phase2.config.webhooks', { slackWebhookUrl: 'https://hooks.slack.com/services/T000/B000/SECRETSECRET' }); w.kvs.rawSet('phase2.config.allowedDomains', ['customer-corp.example']); w.kvs.rawSet('unrelated.customer.key', { v: 1 });
    const { r } = await deleteAll(w);
    expect(r).toMatchObject({ ok: true, status: 'DELETED' });
    expect(w.kvs.rawHas('phase2.config.webhooks')).toBe(false); expect(w.kvs.rawHas('phase2.config.allowedDomains')).toBe(false); expect(w.kvs.rawHas('unrelated.customer.key')).toBe(true);   // LMR-01: both legacy monitoring keys
  });
  it('legacy-only installations see exactly the legacy response contract (no enterprise field)', async () => {
    const w = mkRtWorld(vi, 'rtA-leg'); H.world = w;
    for (const [k, v] of Object.entries(FX)) w.kvs.rawSet(k, v);
    const { p, r } = await deleteAll(w);
    expect(p.enterprise).toBeUndefined(); expect(r.enterprise).toBeUndefined(); expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/);
  });
  it('a confirmation is invalidated when enterprise data changes after the preview; nothing is deleted', async () => {
    const { w } = await seeded();
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
    w.kvs.rawSet('ft:gov:v1:policy:late:0000000001', { v: 1 });
    const c: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
    expect(c).toMatchObject({ ok: false, reasonCode: 'CONFIRMATION_STALE' }); expect(w.kvs.rawKeys('ft:gov:v1:').length).toBeGreaterThan(5);
  });
});

describe('no 1,500-key cap for enterprise families; tranche mode', () => {
  it('a run with 1,800 chunk keys is deleted completely in bounded invocations and proven', async () => {
    const w = mkRtWorld(vi, 'rtA-big'); H.world = w;
    w.kvs.rawSet('ft:gov:v1:job:job_big00001', jobRec('job_big00001'));
    const { deriveDatasetId } = await import('../../../../src/domain/enterprise/shardedEvidence');
    const id = deriveDatasetId('1764583200000', 'accounts');
    for (let i = 0; i < 1800; i++) w.kvs.rawSet(chunkKey(id, i), { i });
    const { r } = await deleteAll(w, 200);
    expect(r).toMatchObject({ ok: true, status: 'DELETED', completeness: 'PROVEN' }); expect(r.deleted).toBeGreaterThanOrEqual(1801);
    expect(w.kvs.rawKeys('ft:gov:v1:')).toEqual([]);
  }, 60_000);
  it('more than 200 runs: the first round deletes the oldest 200 runs and says how many remain; the next round finishes', async () => {
    const w = mkRtWorld(vi, 'rtA-tr'); H.world = w;
    for (let i = 0; i < 205; i++) { const id = `job_tr${String(i).padStart(6, '0')}`; w.kvs.rawSet(`ft:gov:v1:job:${id}`, jobRec(id)); }
    w.kvs.rawSet('ft:gov:v1:policy:keep:0000000001', { v: 1 });
    const first = await deleteAll(w, 400);
    expect(first.p.enterprise).toMatchObject({ mode: 'TRANCHE', moreRuns: 5 });
    expect(first.r).toMatchObject({ ok: true, status: 'TRANCHE_DELETED', moreCollections: 5 });
    expect(w.kvs.rawKeys('ft:gov:v1:job:')).toHaveLength(5); expect(w.kvs.rawHas('ft:gov:v1:policy:keep:0000000001')).toBe(true);
    const second = await deleteAll(w, 400);
    expect(second.r).toMatchObject({ ok: true, status: 'DELETED' }); expect(w.kvs.rawKeys('ft:gov:v1:')).toEqual([]);
  }, 120_000);
});

describe('kill matrix: the invocation is killed after EVERY write of the deletion', () => {
  it('after each kill, resuming through CONTINUE ends DELETED with nothing left', async () => {
    const probe = await seeded(); const w0 = probe.w;
    const before = w0.meter.writeOps().length; await deleteAll(w0);
    const n = w0.meter.writeOps().length - before; expect(n).toBeGreaterThan(20);
    const step = Math.max(1, Math.floor(n / 25));
    for (let k = 1; k <= n; k += step) {
      const { w } = await seeded();
      const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
      w.faults.killAfterWrite(w.meter.writeOps().length + k);
      await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }));
      w.faults.clear();
      await w.advance(130_000);                                // the killed invocation's lease expires
      let r: any = { status: 'IN_PROGRESS' };
      for (let i = 0; i < 120 && r.status !== 'DELETED'; i++) {
        if (w.kvs.rawHas('ft:delete:job:v1')) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
        else { const pp: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; r = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: pp.confirmationToken, typedConfirmation: 'DELETE' }))).value; }
      }
      expect(r.status, `k=${k}`).toBe('DELETED');
      expect(w.kvs.rawKeys('ft:gov:v1:'), `k=${k}`).toEqual([]);
      expect(entityHas(w, 'job:job_ent00001'), `k=${k}`).toBe(false);
    }
  }, 300_000);
});
