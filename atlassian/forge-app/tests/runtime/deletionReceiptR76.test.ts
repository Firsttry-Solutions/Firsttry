import { toLegacyItem } from '../support/legacyV1';
/** R76: privacy-safe deletion receipt. Uses the SHIPPED deletion tool (ft_deleteSnapshots_v1) on the real KvStore adapter over the fake KVS + fake entities; no mock of the tool. */
import { describe, it, expect, vi } from 'vitest';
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
import { buildCompleteDeletionReceipt, buildIdentityErasureReceipt, verifyDeletionReceipt, type DeletionReceipt } from '../../src/domain/enterprise/deletionReceipt';

const FX = JSON.parse(readFileSync(join(__dirname, '../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
const ADMIN = 'admin-r76-account-id';
const call = (payload: any) => handler({ payload, context: { accountId: ADMIN } });
const rtOf = () => buildEnterpriseRuntime({ kvs: (forge as any).kvs, WhereConditions: (forge as any).WhereConditions, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, Filter: (forge as any).Filter, FilterConditions: (forge as any).FilterConditions } as never);
const TOMBSTONE = ['ft:delete:token:v1'];
const jobRec = (runId: string) => ({ schemaVersion: 1, runId, snapshotId: '1764583200000', runContentHash: 'x', fenceToken: 1, job: { jobId: runId, state: 'DRAFT', createdAtUtc: '2026-12-05T10:00:00.000Z', expectedDatasets: ['accounts'], decidedAtUtc: null, reason: null, committedManifests: null }, chain: null });

async function seeded(name: string) {
  const w = mkRtWorld(vi, name); H.world = w; const f = new FenceDouble(); const ids: string[] = ['job_del00001', 'job_del00002', 'job_ent00001', 'plant00001'];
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
  return { w, ids: [...ids, jobEntityKey('job_ent00001'), controlRecordKey('installation'), ...w.kvs.rawKeys('ft:gov:v1:')] };
}
async function runToEnd(w: any, max = 120) {
  let r: any = { status: 'IN_PROGRESS' }; let p: any;
  for (let i = 0; i < max && !/^(DELETED|DELETED_IDENTIFIED|TRANCHE_DELETED)$/.test(r.status); i++) {
    if (w.kvs.rawHas('ft:delete:job:v1')) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    else { p = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; if (p.status !== 'PREVIEW') return p; r = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value; }
  }
  return r;
}
const noIdentifiers = (receipt: DeletionReceipt, ids: string[]) => { const text = JSON.stringify(receipt); for (const id of [...ids, ADMIN, 'ft:gov', 'ft:snapshot:governance:', 'actlink']) expect(text.includes(id) && id !== 'ft:snapshot:governance:' && id !== 'ft:gov', id).toBe(false); };

describe('complete deletion receipt', () => {
  it('returns a verified, hashed, counts-only receipt; nothing is persisted; no seeded identifier appears', async () => {
    const { w, ids } = await seeded('r76-full');
    const r: any = await runToEnd(w);
    expect(r).toMatchObject({ ok: true, status: 'DELETED', completeness: 'PROVEN' });
    const rc: DeletionReceipt = r.receipt;
    expect(rc).toMatchObject({ operation: 'COMPLETE_DELETION', result: 'ALL_ENUMERATED_FAMILIES_EMPTY', limitations: [] });
    expect(rc.families.every((f) => f.verdict === 'EMPTY' && f.after === 0)).toBe(true);
    expect(rc.families.filter((f) => (f.before ?? 0) > 0).length).toBeGreaterThan(15);            // before-counts were captured at preview
    expect(rc.families.map((f) => f.family)).toEqual(expect.arrayContaining(['JOB_ENTITY', 'CONTROL_RECORD', 'DECISION', 'FTGOV_CELLS:DECISION', 'FTGOV_CELLS:REMEDIATION_LINK']));
    expect(verifyDeletionReceipt(JSON.parse(JSON.stringify(rc)))).toEqual({ ok: true });
    noIdentifiers(rc, ids);
    expect(w.kvs.rawKeys('')).toEqual(TOMBSTONE);                                                  // the receipt is not stored anywhere (only the pre-existing used-confirmation tombstone remains)
  });
  it('tampering with any field is detected', async () => {
    const { w } = await seeded('r76-tamper'); const rc = ((await runToEnd(w)) as any).receipt as DeletionReceipt;
    const t1 = JSON.parse(JSON.stringify(rc)); t1.families[0].after = 7; expect(verifyDeletionReceipt(t1)).toEqual({ ok: false, code: 'RECEIPT_HASH_MISMATCH' });
    const t2 = JSON.parse(JSON.stringify(rc)); t2.result = 'SCOPE_VERIFIED'; expect(verifyDeletionReceipt(t2)).toEqual({ ok: false, code: 'RECEIPT_HASH_MISMATCH' });
    const t3 = JSON.parse(JSON.stringify(rc)); t3.limitations.push({ code: 'X' }); expect(verifyDeletionReceipt(t3).ok).toBe(false);
    expect(verifyDeletionReceipt({ ...rc, contentHash: 'zz' })).toEqual({ ok: false, code: 'RECEIPT_MALFORMED' }); expect(verifyDeletionReceipt(null)).toEqual({ ok: false, code: 'RECEIPT_MALFORMED' });
  });
  it('CONCURRENT write DURING verification (R76 continuation A; replaces the earlier after-close injection, which can no longer happen before the job closes): detected by the second pass, deleted, the stage restarts, and the result converges to a clean COMPLETE receipt', async () => {
    const { w } = await seeded('r76-late'); const api = w.kvs.kvs; const orig = api.set; let fired = false;
    api.set = async (k: string, ...a: any[]) => { const x = await orig.call(api, k, ...a); if (k === 'ft:delete:verify:v1' && !fired) { fired = true; w.kvs.rawSet('ft:gov:v1:policy:late:0000000001', { v: 1 }); } return x; };
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
    let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
    const seen: any[] = [];
    for (let i = 0; i < 80 && r.status === 'IN_PROGRESS'; i++) { seen.push(r); r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value; }
    expect(seen.some((x) => x.reasonCode === 'RECORDS_WRITTEN_DURING_DELETION' && x.deletionState === 'PARTIAL_DELETION')).toBe(true);   // the late write was DETECTED and reported, not claimed away
    expect(r).toMatchObject({ ok: true, status: 'DELETED', deletionState: 'COMPLETE_VERIFIED_DELETION' });
    expect(r.receipt).toMatchObject({ result: 'ALL_ENUMERATED_FAMILIES_EMPTY', deletionState: 'COMPLETE_VERIFIED_DELETION', verification: { listingPasses: 2 } });
    expect(w.kvs.rawHas('ft:gov:v1:policy:late:0000000001')).toBe(false); expect(w.kvs.rawKeys('')).toEqual(TOMBSTONE);
  });
  it('INTERRUPTION after each sampled write: resume converges to DELETED with a clean receipt that still carries the preview before-counts; the mid-state receipt is honest', async () => {
    const probe = await seeded('r76-kp'); const b = probe.w.meter.writeOps().length; await runToEnd(probe.w); const n = probe.w.meter.writeOps().length - b; expect(n).toBeGreaterThan(20);
    for (const k of [1, 3, Math.floor(n / 4), Math.floor(n / 2), n - 2]) {
      const { w } = await seeded(`r76-k${k}`);
      const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value;
      w.faults.killAfterWrite(w.meter.writeOps().length + k);
      await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }));
      w.faults.clear();
      const mid = await w.runAsync(async () => buildCompleteDeletionReceipt({ before: { families: {} }, after: await enumeratePopulation(rtOf()), nowMs: 1 }));
      expect(verifyDeletionReceipt(mid.value)).toEqual({ ok: true });
      if (k <= 3) expect(mid.value.result, `k=${k}`).toBe('RECORDS_REMAIN_RERUN_REQUIRED');       // a partial state is never reported as complete
      await w.advance(130_000);
      const resumed = w.kvs.rawHas('ft:delete:job:v1');   // job record survived: CONTINUE resumes it; otherwise the killed run had already closed (its response, and receipt, was lost: documented)
      const r: any = await runToEnd(w);
      expect(r.status, `k=${k}`).toBe('DELETED'); expect(r.receipt.result, `k=${k}`).toBe('ALL_ENUMERATED_FAMILIES_EMPTY'); expect(w.kvs.rawKeys(''), `k=${k}`).toEqual(TOMBSTONE);
      if (resumed) expect(r.receipt.families.filter((f: any) => (f.before ?? 0) > 0).length, `k=${k}`).toBeGreaterThan(5);
    }
  }, 300_000);
});

describe('selective deletion receipt', () => {
  it('tranche: scope verified, out-of-scope runs listed as a limitation, retained families are RETAINED not deleted, no run id in the receipt', async () => {
    const w = mkRtWorld(vi, 'r76-tr'); H.world = w;
    for (let i = 0; i < 205; i++) { const id = `job_tr${String(i).padStart(6, '0')}`; w.kvs.rawSet(`ft:gov:v1:job:${id}`, jobRec(id)); }
    w.kvs.rawSet('ft:gov:v1:policy:keep:0000000001', { v: 1 });
    const r: any = await runToEnd(w, 400);
    expect(r).toMatchObject({ ok: true, status: 'TRANCHE_DELETED', moreCollections: 5 });
    expect(r.receipt).toMatchObject({ operation: 'SELECTIVE_DELETION', result: 'SCOPE_VERIFIED', scope: { authorisedRunCount: 200, runsStillToDelete: 5 } });
    expect(r.receipt.limitations).toEqual(expect.arrayContaining([{ code: 'FURTHER_RUNS_NOT_IN_SCOPE', count: 5 }]));
    expect(r.receipt.families.find((f: any) => f.family === 'POLICY_VERSION')).toMatchObject({ before: 1, after: 1, verdict: 'RETAINED_OUT_OF_SCOPE' });
    expect(JSON.stringify(r.receipt)).not.toMatch(/job_tr\d|keep:/);
    expect(verifyDeletionReceipt(r.receipt)).toEqual({ ok: true });
  }, 120_000);
});

describe('enumeration failure and isolation', () => {
  it('a family whose listing fails, or an entity family without entity listing, is NOT_ENUMERABLE and the receipt never says complete', async () => {
    const { w } = await seeded('r76-enum'); await runToEnd(w);
    const rt = rtOf(); const real = rt.kv.list.bind(rt.kv);
    const broken = { ...rt, kv: { ...rt.kv, list: async (p: string, c: string | null, n: number) => { if (p.startsWith('ft:gov:v1:dec:')) throw new Error('boom'); return real(p, c, n); } } as any };
    const after = (await w.runAsync(() => enumeratePopulation(broken))).value;
    expect(after.families.DECISION).toBeNull();
    const rc = buildCompleteDeletionReceipt({ before: { families: { DECISION: 3 } }, after, nowMs: 1 });
    expect(rc.result).toBe('NOT_FULLY_ENUMERATED'); expect(rc.limitations).toContainEqual({ code: 'FAMILY_NOT_ENUMERABLE', family: 'DECISION' }); expect(rc.families.find((f) => f.family === 'DECISION')!.verdict).toBe('NOT_ENUMERABLE');
    const noEnt = (await w.runAsync(() => enumeratePopulation({ ...rt, entityListing: false }))).value;
    expect(noEnt.families.JOB_ENTITY).toBeNull(); expect(noEnt.families.CONTROL_RECORD).toBeNull(); expect(noEnt.families.FTGOV_CELLS ?? noEnt.families['FTGOV_CELLS:DECISION']).toBeNull();
  });
  it('two installations: deleting one leaves the other untouched and the receipt counts only the deleted installation', async () => {
    const a = await seeded('r76-isoA'); const b = await seeded('r76-isoB');
    H.world = b.w; const beforeB = (await b.w.runAsync(() => enumeratePopulation(rtOf()))).value;
    H.world = a.w; const r: any = await runToEnd(a.w);
    expect(r.receipt.result).toBe('ALL_ENUMERATED_FAMILIES_EMPTY');
    H.world = b.w; const afterB = (await b.w.runAsync(() => enumeratePopulation(rtOf()))).value;
    expect(afterB).toEqual(beforeB); expect(b.w.kvs.rawKeys('ft:gov:v1:').length).toBeGreaterThan(5);
  });
});

describe('identity erasure receipt', () => {
  it('counts only; verified when links and attributed records are re-enumerated empty; a partial erasure is ERASURE_INCOMPLETE', async () => {
    const { newDecisionsWorld, actorOf, DAY } = await import('../support/runtime/decisionsWorld.mts');
    const { adminCtx } = await import('../__mocks__/campaign-fixtures');
    const { loadLedger } = await import('../../src/domain/enterprise/decisions');
    const { createActorLinkStore } = await import('../../src/infra/enterprise/actorLinkStore');
    const { eraseActorAttribution } = await import('../../src/infra/enterprise/actorErasure');
    const { listAllKeys } = await import('../../src/domain/enterprise/kvPort');
    const w = await newDecisionsWorld(); const id = w.itemId('FINDING_ON_PROJECT', '10001');
    await w.cw.svc.assignItem(adminCtx(), w.seeded.id, id, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: actorOf('alice').ref as string }, expectedSeq: 1 });
    toLegacyItem(w.cw.kv, id, [actorOf('alice').ref as string]);   // R77: the decision ports read the stored assignee; seed the stored legacy plain-ACTOR form (see FPRINT report: v2 ACTOR_COMMITTED is not read by decisionPorts)
    const d: any = await w.decide('alice', id, { proposedExpiresAtUtc: new Date(w.t.now + 60 * DAY).toISOString() }); d.__id = id; await w.approve('bob', d);
    const store = w.store as any; const links = createActorLinkStore(w.kv);
    const led = await loadLedger(store, { kind: 'ITEM', id }); if (led.status !== 'OK') throw new Error(led.code);
    const mine = led.ledger.records.filter((r: any) => r.actor.kind === 'PSEUDONYM'); expect(mine.length).toBeGreaterThanOrEqual(2);
    const refs = mine.map((r: any) => r.actor.ref as string); const rids = mine.map((r: any) => r.recordId as string);
    const linkCount = async () => (await listAllKeys(w.kv, KEY_FAMILIES.ACTOR_LINK.prefix)).length;
    const attributed = async () => { const l = await loadLedger(store, { kind: 'ITEM', id }); if (l.status !== 'OK') return null; return l.ledger.records.filter((r: any) => r.actor.kind === 'PSEUDONYM').length; };
    const before = await linkCount(); expect(before).toBeGreaterThanOrEqual(2);
    const partial = [await eraseActorAttribution({ store, links, nowMs: w.t.now }, rids[0])];
    const rcP = buildIdentityErasureReceipt({ results: partial, linksBefore: before, linksAfter: await linkCount(), recordsStillAttributedAfter: await attributed(), nowMs: w.t.now });
    expect(rcP.result).toBe('ERASURE_INCOMPLETE');
    const all = [...partial]; for (const rid of rids.slice(1)) all.push(await eraseActorAttribution({ store, links, nowMs: w.t.now }, rid));
    const rc = buildIdentityErasureReceipt({ results: all, linksBefore: before, linksAfter: await linkCount(), recordsStillAttributedAfter: await attributed(), nowMs: w.t.now });
    expect(rc).toMatchObject({ operation: 'IDENTITY_ERASURE', result: 'IDENTITY_ERASURE_VERIFIED', limitations: [] });
    expect(rc.families.find((f) => f.family === 'ACTOR_LINK')).toMatchObject({ before, after: 0, verdict: 'EMPTY' });
    const text = JSON.stringify(rc); for (const s of [...refs, ...rids, id, 'alice', 'bob']) expect(text.includes(s), s).toBe(false);
    expect(verifyDeletionReceipt(rc)).toEqual({ ok: true });
    expect(buildIdentityErasureReceipt({ results: all, linksBefore: before, linksAfter: null, recordsStillAttributedAfter: 0, nowMs: 1 }).result).toBe('NOT_FULLY_ENUMERATED');
  });
});
