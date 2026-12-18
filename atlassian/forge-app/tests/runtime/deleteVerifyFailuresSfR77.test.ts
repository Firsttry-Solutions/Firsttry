/**
 * R76 continuation A: accurate deletion STATES, direct verification of known keys, two listing passes a settle interval apart, eventual-consistency fault injection, secret deletion and AUTHENTICATED
 * receipts. The SHIPPED deletion tool (ft_deleteSnapshots_v1) over the real KvStore adapter, the fake KVS / entity / secret stores and the harness fault injection (queryView = what a QUERY lists; a `get`
 * stays strongly consistent). SOURCE-level proof; the hosted consistency behaviour is UNVERIFIED (docs/enterprise/DELETION_STATES_AND_SIGNED_RECEIPTS.md).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => {
  const m = (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world);
  const { withEntityQuery } = await import('../support/runtimeA/entityQuery.mts');
  const kvs = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  return { ...m, kvs, default: kvs };
});
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as forge from '@forge/kvs';
import { mkRtWorld, realDeps, realKv } from '../support/runtimeA/rig.mts';
import { mkInput, FenceDouble } from '../__mocks__/publication-harness';
import { publishRun } from '../../src/services/enterprise/publicationService';
import { handler } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { KEY_FAMILIES, jobEntityKey, controlRecordKey, type KeyFamilyId } from '../../src/domain/enterprise/storageKeys';
import { RECORD_ID_PREFIX, RECORD_KINDS } from '../../src/domain/enterprise/governanceRecord';
import { buildEnterpriseRuntime } from '../../src/infra/enterprise/deletionWiring';
import { enumeratePopulation } from '../../src/infra/enterprise/deletionVerification';
import { buildCompleteDeletionReceipt, verifyDeletionReceiptFull, type DeletionReceipt } from '../../src/domain/enterprise/deletionReceipt';
import { ALL_SECRET_KEYS, DELETION_STATES } from '../../src/domain/enterprise/deletionCoverage';

const FX = JSON.parse(readFileSync(join(__dirname, '../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
const ADMIN = 'admin-r76b-account-id';
const call = (payload: any) => handler({ payload, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: ADMIN } });
const TOMBSTONE = ['ft:delete:token:v1'];
const rtOf = () => buildEnterpriseRuntime({ kvs: (forge as any).kvs, WhereConditions: (forge as any).WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: (forge as any).Filter, FilterConditions: (forge as any).FilterConditions } as never);
async function seeded(name: string) {
  const w = mkRtWorld(vi, name); H.world = w; const f = new FenceDouble();
  for (const [id, snap] of [['job_del00001', '1764583200001'], ['job_del00002', '1764583200002']]) expect(((await w.runAsync(() => publishRun(mkInput(id, ['accounts'], 60, 3000, snap), realDeps(w, f.acquire())))).value as any).status).toBe('COMMITTED');
  for (const [k, v] of Object.entries(FX)) w.kvs.rawSet(k, v);
  for (const fam of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) {
    const prefix = KEY_FAMILIES[fam].prefix;
    if (fam === 'JOB_ENTITY' || fam === 'CONTROL_RECORD' || ['DATASET_CHUNK', 'DATASET_MANIFEST', 'RUN_MANIFEST', 'JOB_STATE'].includes(fam)) continue;
    if ((RECORD_KINDS as readonly string[]).includes(fam)) w.kvs.rawSet(`${prefix}${RECORD_ID_PREFIX[fam as keyof typeof RECORD_ID_PREFIX]}_plant0001`, { createdAtUtc: '2026-12-01T00:00:00.000Z', payload: { runId: 'job_del00001' } });
    else w.kvs.rawSet(`${prefix}plant00001`, { v: 1 });
  }
  const { entities } = realKv(w);
  await w.runAsync(async () => { await entities.createIfAbsent('job:job_ent00001', { phase: 'ACTIVE', seq: 0 }); await entities.createIfAbsent('control', { seq: 0 }); });
  w.kvs.rawSecretSet('ft:gov:v1:actsec:1', 'a1'.repeat(32)); w.kvs.rawSecretSet('ft:gov:v1:refsec:1', 'b2'.repeat(32)); w.kvs.rawSecretSet('ft:gov:v1:refsec:2', 'c3'.repeat(32));
  return { w };
}
const start = async (w: any) => { const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; expect(p.status).toBe('PREVIEW'); const cr: any = await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' })); if (cr.value === undefined) console.log('CR', JSON.stringify(cr).slice(0, 600)); return cr.value; };
/** CONFIRM then CONTINUE until terminal. */
async function drive(w: any, max = 120) {
  const seen: any[] = []; let r: any = await start(w); seen.push(r);
  for (let i = 0; i < max && r?.status === 'IN_PROGRESS'; i++) { const cr: any = await w.runAsync(() => call({ action: 'CONTINUE' })); if (cr.value === undefined) console.log('CC', JSON.stringify(cr).slice(0, 500)); r = cr.value; seen.push(r); }
  return seen;
}

const FX_KEY = 'ft:gov:v1:job:job_del00001';
async function untilResponse(w: any, pred: (r: any) => boolean, max = 80): Promise<any[]> {
  const seen: any[] = []; let r: any = await start(w); seen.push(r);
  for (let i = 0; i < max && !pred(r) && r.status === 'IN_PROGRESS'; i++) { r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value; seen.push(r); }
  return seen;
}

describe('deletion verification failures are carried in the response (SF-P1 dedicated tests)', () => {
  it('pass: a late write whose delete fails reports lateDeleteFailed', async () => {
    const { w } = await seeded('sf-pass'); const api = w.kvs.kvs; const orig = api.set; let fired = false;
    api.set = async (k: string, ...a: any[]) => { const x = await orig.call(api, k, ...a); if (k === 'ft:delete:verify:v1' && !fired) { fired = true; w.kvs.rawSet(FX_KEY, { late: true }); w.kvs.failDeleteOf([FX_KEY]); } return x; };
    const seen = await untilResponse(w, (r) => r.reasonCode === 'RECORDS_WRITTEN_DURING_DELETION');
    expect(seen.some((x) => x.reasonCode === 'RECORDS_WRITTEN_DURING_DELETION' && x.lateDeleteFailed >= 1)).toBe(true);
    (w.kvs as any).failDeleteKeys?.clear?.();
  }, 120_000);

  it('verifyStage (generic error): a verification-state save that also fails reports stateSaved:false with a code', async () => {
    const { w } = await seeded('sf-vs2'); const api = w.kvs.kvs; const orig = api.set; let n = 0;
    api.set = async (k: string, ...a: any[]) => { if (k === 'ft:delete:verify:v1' && n < 2) { n++; throw new Error('simulated storage error'); } return orig.call(api, k, ...a); };
    const seen = await drive(w);
    expect(seen.some((x) => x.reasonCode === 'VERIFICATION_FAILED' && x.stateSaved === false && typeof x.stateSaveCode === 'string')).toBe(true);
    api.set = orig;
  }, 120_000);

  it('verifyStage (rate limited): a verification-state save that also fails reports stateSaved:false', async () => {
    const { w } = await seeded('sf-vs1'); const api = w.kvs.kvs; const orig = api.set; let n = 0;
    api.set = async (k: string, ...a: any[]) => { if (k === 'ft:delete:verify:v1' && n < 2) { n++; throw Object.assign(new Error('quota'), { code: 'RATE_LIMITED' }); } return orig.call(api, k, ...a); };
    const seen = await drive(w);
    expect(seen.some((x) => x.retryAfterSeconds === 60 && x.stateSaved === false)).toBe(true);
    api.set = orig;
  }, 120_000);

  it('directLite: a record that reappears after a tranche delete and cannot be re-deleted reports redeleteFailed', async () => {
    const w = mkRtWorld(vi, 'sf-dl'); H.world = w;
    const jobRec = (runId: string) => ({ schemaVersion: 1, runId, snapshotId: '1764583200000', runContentHash: 'x', fenceToken: 1, job: { jobId: runId, state: 'DRAFT', createdAtUtc: '2026-12-05T10:00:00.000Z', expectedDatasets: ['accounts'], decidedAtUtc: null, reason: null, committedManifests: null }, chain: null });
    for (let i = 0; i < 205; i++) { const id = `job_tr${String(i).padStart(6, '0')}`; w.kvs.rawSet(`ft:gov:v1:job:${id}`, jobRec(id)); }
    const api = w.kvs.kvs; const origDel = api.delete; const origGet = api.get; const target = 'ft:gov:v1:job:job_tr000000'; let resurrected = false;
    // the record reappears just before the final direct-read pass (eventually-consistent delete), and the direct re-delete is refused
    api.get = async (k: string, ...a: any[]) => { if (k === target && !resurrected && new Error().stack?.includes('directVerifyKeys')) { resurrected = true; w.kvs.rawSet(target, jobRec('job_tr000000')); } return origGet.call(api, k, ...a); };
    api.delete = async (k: string, ...a: any[]) => { if (k === target && new Error().stack?.includes('directLite')) throw new Error('DELETE_DOWN'); return origDel.call(api, k, ...a); };
    const seen = await drive(w, 400);
    expect(seen.some((x) => x.status === 'TRANCHE_DELETED' && x.redeleteFailed >= 1)).toBe(true);
    api.delete = origDel; api.get = origGet;
    expect(resurrected).toBe(true);
  }, 300_000);
});
