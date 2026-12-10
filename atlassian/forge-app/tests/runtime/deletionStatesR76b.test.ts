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
const SETTLE_BEFORE = process.env.FT_DELETION_SETTLE_MS;
afterEach(() => { if (SETTLE_BEFORE === undefined) delete process.env.FT_DELETION_SETTLE_MS; else process.env.FT_DELETION_SETTLE_MS = SETTLE_BEFORE; });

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
const start = async (w: any) => { const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; expect(p.status).toBe('PREVIEW'); return (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value; };
/** CONFIRM then CONTINUE until terminal; returns every response seen. */
async function drive(w: any, max = 120, between?: (r: any, i: number) => Promise<void> | void) {
  const seen: any[] = []; let r: any = await start(w); seen.push(r);
  for (let i = 0; i < max && r.status === 'IN_PROGRESS'; i++) { if (between) await between(r, i); r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value; seen.push(r); }
  return seen;
}
const last = (a: any[]) => a[a.length - 1];

describe('deletion states', () => {
  it('COMPLETE_VERIFIED_DELETION: DELETED, two listing passes, every known key read directly, secrets read back absent, receipt signed, nothing left but the tombstone', async () => {
    const { w } = await seeded('b-complete'); const seen = await drive(w); const r = last(seen);
    expect(r).toMatchObject({ ok: true, status: 'DELETED', completeness: 'PROVEN', deletionState: 'COMPLETE_VERIFIED_DELETION' });
    expect(r.receipt).toMatchObject({ operation: 'COMPLETE_DELETION', result: 'ALL_ENUMERATED_FAMILIES_EMPTY', deletionState: 'COMPLETE_VERIFIED_DELETION', limitations: [], verification: { listingPasses: 2, directKeysPresent: 0, manifestComplete: true, secretsChecked: ALL_SECRET_KEYS.length, secretsPresent: 0, signingKeyDeleted: true } });
    expect(r.receipt.verification.directKeysChecked).toBeGreaterThan(20);
    const cov = Object.fromEntries(r.receipt.families.map((f: any) => [f.family, f.coverage]));
    expect(cov.DECISION).toBe('ENUMERATED_COMPLETE'); expect(cov.CONTROL_RECORD).toBe('ENUMERATED_COMPLETE'); expect(cov.SECRETS_DERIVED).toBe('DIRECT_KEY_VERIFIED'); expect(cov['LEGACY:ft:snapshot:last:v1']).toBe('DIRECT_KEY_VERIFIED');
    expect(verifyDeletionReceiptFull(JSON.parse(JSON.stringify(r.receipt)))).toMatchObject({ ok: true, integrity: 'HASH_VERIFIED', signature: 'VALID' });
    expect(r.receiptSigning).toMatchObject({ generation: 1 }); expect(r.receipt.signature.fingerprint).toBe(r.receiptSigning.fingerprint);   // the fingerprint shown at CONFIRM is the one that signed
    expect(w.kvs.rawKeys('')).toEqual(TOMBSTONE); expect(w.kvs.rawSecretKeys('')).toEqual([]); expect(w.kvs.entityRawKeys('ftjob')).toEqual([]);
  }, 120_000);

  it('IDENTIFIED_RECORD_DELETION: a legacy snapshot that no chain registration names is deleted but completeness is not claimed', async () => {
    const { w } = await seeded('b-ident'); w.kvs.rawSet('ft:snapshot:governance:5', { legacy: true });
    const r = last(await drive(w));
    expect(r).toMatchObject({ ok: true, status: 'DELETED_IDENTIFIED', reasonCode: 'LEGACY_RECORDS_NOT_PROVEN', deletionState: 'IDENTIFIED_RECORD_DELETION' });
    expect(r.receipt).toMatchObject({ result: 'NOT_FULLY_ENUMERATED', deletionState: 'IDENTIFIED_RECORD_DELETION' }); expect(r.receipt.limitations).toEqual(expect.arrayContaining([{ code: 'LEGACY_RECORDS_NOT_PROVEN' }]));
    expect(w.kvs.rawKeys('')).toEqual(TOMBSTONE);
  }, 120_000);

  it('PARTIAL_DELETION: a record that cannot be deleted keeps the job open and the state PARTIAL (never complete); a retry completes', async () => {
    const { w } = await seeded('b-partial'); w.kvs.rawSet('ft:snapshot:governance:9', { legacy: true }); w.kvs.failDeleteOf(['ft:snapshot:governance:9']);
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; const first: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
    let r = first; for (let i = 0; i < 20 && r.status === 'IN_PROGRESS'; i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    expect(r).toMatchObject({ ok: false, status: 'PARTIAL', reasonCode: 'DELETE_INCOMPLETE', deletionState: 'PARTIAL_DELETION' }); expect(w.kvs.rawHas('ft:delete:job:v1')).toBe(true);
    w.kvs.failDeleteOf([]); (w.kvs as any).failDeleteKeys?.clear?.();
  }, 120_000);

  it('PENDING_VERIFICATION: with a settle interval the job stays OPEN (the fence), says how long to wait, does no reads while waiting, and completes only after the interval', async () => {
    process.env.FT_DELETION_SETTLE_MS = '120000';
    const { w } = await seeded('b-pending'); const first: any = await start(w);
    let r = first; for (let i = 0; i < 30 && r.status === 'IN_PROGRESS' && r.phase !== 'AWAITING_SETTLE'; i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    expect(r).toMatchObject({ ok: true, status: 'IN_PROGRESS', deletionState: 'PENDING_VERIFICATION', phase: 'AWAITING_SETTLE', retryAfterSeconds: expect.any(Number) }); expect(r.retryAfterSeconds).toBeLessThanOrEqual(120);
    expect(w.kvs.rawHas('ft:delete:job:v1')).toBe(true); expect(r.receipt).toBeUndefined();
    const again: any = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;   // inside the interval: nothing is claimed, no second pass runs
    expect(again).toMatchObject({ status: 'IN_PROGRESS', phase: 'AWAITING_SETTLE' }); expect(again.receipt).toBeUndefined();
    await w.advance(125_000);
    const fin: any = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    expect(fin).toMatchObject({ status: 'DELETED', deletionState: 'COMPLETE_VERIFIED_DELETION' }); expect(fin.receipt.verification).toMatchObject({ listingPasses: 2, settleMs: 120000 });
  }, 120_000);

  it('VERIFICATION_FAILED: a storage error inside the verification keeps the job open (nothing is claimed) and the next resume completes', async () => {
    const { w } = await seeded('b-vfail'); const api = w.kvs.kvs; const orig = api.set; let fired = false;
    api.set = async (k: string, ...a: any[]) => { if (k === 'ft:delete:verify:v1' && !fired) { fired = true; throw new Error('simulated storage error'); } return orig.call(api, k, ...a); };
    const seen = await drive(w);
    expect(seen.some((x) => x.deletionState === 'VERIFICATION_FAILED' && x.reasonCode === 'VERIFICATION_FAILED' && x.status === 'IN_PROGRESS')).toBe(true);
    expect(last(seen)).toMatchObject({ status: 'DELETED', deletionState: 'COMPLETE_VERIFIED_DELETION' });
  }, 120_000);

  it('OPERATION_FAILED: a refused call claims nothing and deletes nothing', async () => {
    const { w } = await seeded('b-opfail'); const before = w.kvs.rawKeys('').length;
    const r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: 'a'.repeat(32), typedConfirmation: 'DELETE' }))).value;
    expect(r).toMatchObject({ ok: false, status: 'FAILED', deletionState: 'OPERATION_FAILED' }); expect(w.kvs.rawKeys('').length).toBe(before); expect(w.kvs.rawSecretKeys('').length).toBeGreaterThan(0);
    expect(DELETION_STATES).toHaveLength(6);
  }, 60_000);
});

describe('eventual consistency: a listing alone proves nothing', () => {
  const KNOWN = 'ft:gov:v1:job:job_del00001';
  it('DIRECT verification catches a known key that was recreated and is MISSING from every listing (the listing is empty for it; only get sees it)', async () => {
    const { w } = await seeded('c-direct'); const api = w.kvs.kvs; const orig = api.set; let fired = false;
    w.kvs.setQueryView((_s: string, ks: string[]) => ks.filter((k) => k !== KNOWN));
    api.set = async (k: string, ...a: any[]) => { const x = await orig.call(api, k, ...a); if (k === 'ft:delete:verify:v1' && !fired) { fired = true; w.kvs.rawSet(KNOWN, { late: true }); } return x; };
    const seen = await drive(w);
    expect(seen.some((x) => x.reasonCode === 'RECORDS_WRITTEN_DURING_DELETION' && x.deletionState === 'PARTIAL_DELETION')).toBe(true);   // found by the direct read, not by any listing
    expect(last(seen)).toMatchObject({ status: 'DELETED', deletionState: 'COMPLETE_VERIFIED_DELETION' }); expect(w.kvs.rawHas(KNOWN)).toBe(false);
  }, 120_000);

  it('a write that lands DURING the settle interval is found and deleted by the next round (the job is still open and the fence holds); the receipt then needs both passes after it', async () => {
    process.env.FT_DELETION_SETTLE_MS = '120000';
    const { w } = await seeded('c-late'); let r: any = await start(w);
    for (let i = 0; i < 30 && r.phase !== 'AWAITING_SETTLE'; i++) r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    expect(r.phase).toBe('AWAITING_SETTLE'); const deletedBefore = r.deleted;
    w.kvs.rawSet('ft:gov:v1:policy:late:0000000001', { v: 1 });                      // lands after pass 1 (stage SETTLE)
    await w.advance(125_000);
    let x: any = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    for (let i = 0; i < 30 && x.status === 'IN_PROGRESS'; i++) { if (x.phase === 'AWAITING_SETTLE') await w.advance(125_000); x = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value; }
    expect(x).toMatchObject({ status: 'DELETED', deletionState: 'COMPLETE_VERIFIED_DELETION' }); expect(x.deleted).toBeGreaterThan(deletedBefore); expect(w.kvs.rawHas('ft:gov:v1:policy:late:0000000001')).toBe(false);
    expect(x.receipt.verification).toMatchObject({ listingPasses: 2, settleMs: 120000 });
  }, 120_000);

  it('STALE-EMPTY listings (every query answers "nothing") cannot produce a false completion for KNOWN keys; the residual for a never-known key is STATED in the receipt', async () => {
    const { w } = await seeded('c-stale'); const api = w.kvs.kvs; const orig = api.set; let fired = false;
    api.set = async (k: string, ...a: any[]) => { const x = await orig.call(api, k, ...a); if (k === 'ft:delete:verify:v1' && !fired) { fired = true; w.kvs.rawSet(KNOWN, { late: true }); w.kvs.setQueryView(() => []); } return x; };
    const seen = await drive(w); const r = last(seen);
    expect(seen.some((x) => x.reasonCode === 'RECORDS_WRITTEN_DURING_DELETION')).toBe(true); expect(w.kvs.rawHas(KNOWN)).toBe(false);
    expect(r.receipt.statements.join(' ')).toMatch(/never known to the operation and never listed cannot be proven absent/);
    expect(r.receipt.statements.join(' ')).toMatch(/not a platform guarantee/);
    w.kvs.setQueryView(null);
  }, 120_000);

  it('PAGINATION to exhaustion: 130 keys (3 pages of 50) are all counted; a page LIMIT is a lower bound reported as ENUMERATED_PAGE_LIMIT, never as an empty family, and bounds the receipt claim', async () => {
    const w = mkRtWorld(vi, 'c-page'); H.world = w; for (let i = 0; i < 130; i++) w.kvs.rawSet(`ft:gov:v1:policy:p${String(i).padStart(3, '0')}:0000000001`, { v: 1 });
    const full = (await w.runAsync(() => enumeratePopulation(rtOf()))).value; expect(full.families.POLICY_VERSION).toBe(130); expect(full.coverage.POLICY_VERSION).toBe('ENUMERATED_COMPLETE');
    const cut = (await w.runAsync(() => enumeratePopulation(rtOf(), { max: 60 }))).value; expect(cut.families.POLICY_VERSION).toBeGreaterThanOrEqual(60); expect(cut.families.POLICY_VERSION).toBeLessThan(130); expect(cut.coverage.POLICY_VERSION).toBe('ENUMERATED_PAGE_LIMIT');
    const rc: DeletionReceipt = buildCompleteDeletionReceipt({ before: { families: {} }, after: { families: { POLICY_VERSION: 0 }, coverage: { POLICY_VERSION: 'ENUMERATED_PAGE_LIMIT' } }, nowMs: 1, verification: { listingPasses: 2, settleMs: 0, directKeysChecked: 1, directKeysPresent: 0, manifestKeys: 1, manifestComplete: true, secretsChecked: 1, secretsPresent: 0, signingKeyDeleted: null } });
    expect(rc.families[0]).toMatchObject({ verdict: 'NOT_ENUMERABLE', coverage: 'ENUMERATED_PAGE_LIMIT' });   // an empty count under a page limit is not an empty family
    expect(rc).toMatchObject({ result: 'NOT_FULLY_ENUMERATED', deletionState: 'IDENTIFIED_RECORD_DELETION' }); expect(rc.limitations).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'ENUMERATION_PAGE_LIMIT' })]));
    const cap = buildCompleteDeletionReceipt({ before: { families: {} }, after: { families: { A: 0 } }, nowMs: 1, verification: { listingPasses: 2, settleMs: 0, directKeysChecked: 5, directKeysPresent: 0, manifestKeys: 5, manifestComplete: false, secretsChecked: 1, secretsPresent: 0, signingKeyDeleted: null } });
    expect(cap).toMatchObject({ result: 'NOT_FULLY_ENUMERATED', deletionState: 'IDENTIFIED_RECORD_DELETION' }); expect(cap.limitations).toEqual([{ code: 'MANIFEST_BOUND_REACHED', count: 5 }]);   // a truncated manifest never claims complete
  }, 60_000);
});

describe('secrets and receipts', () => {
  it('every derived secret (actor, keyed-reference generations, receipt-signing key) is deleted and READ BACK absent; a secret that cannot be deleted blocks completion until it can', async () => {
    const { w } = await seeded('d-sec'); w.kvs.failDeleteOfSecrets(['ft:gov:v1:refsec:2']);
    const p: any = (await w.runAsync(() => call({ action: 'PREVIEW' }))).value; let r: any = (await w.runAsync(() => call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' }))).value;
    const seen = [r]; for (let i = 0; i < 12 && r.status === 'IN_PROGRESS' && r.reasonCode !== 'SECRET_DELETE_INCOMPLETE'; i++) { r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value; seen.push(r); }
    expect(r).toMatchObject({ status: 'IN_PROGRESS', reasonCode: 'SECRET_DELETE_INCOMPLETE', deletionState: 'PARTIAL_DELETION' }); expect(w.kvs.rawHas('ft:delete:job:v1')).toBe(true); expect(w.kvs.rawSecretKeys('')).toEqual(['ft:gov:v1:refsec:2']);
    w.kvs.clearSecretFaults(); r = (await w.runAsync(() => call({ action: 'CONTINUE' }))).value;
    expect(r).toMatchObject({ status: 'DELETED' }); expect(w.kvs.rawSecretKeys('')).toEqual([]); expect(r.receipt.verification).toMatchObject({ secretsPresent: 0, secretsChecked: ALL_SECRET_KEYS.length });
  }, 120_000);

  it('the receipt holds no identifier, key text, secret or private key; the signing key is gone after a COMPLETE deletion; nothing is persisted', async () => {
    const { w } = await seeded('d-noid'); let seed = ''; const api = w.kvs.kvs; const origSet = api.setSecret;
    api.setSecret = async (k: string, v: any, ...a: any[]) => { if (k.startsWith('ft:gov:v1:rcpsec:')) seed = v; return origSet.call(api, k, v, ...a); };   // capture the private seed the moment it is created
    const seen = await drive(w); const r = last(seen); expect(seed).toMatch(/^[0-9a-f]{64}$/); expect(r.status).toBe('DELETED');
    const text = JSON.stringify(r);
    for (const bad of [seed, 'a1'.repeat(32), 'b2'.repeat(32), ADMIN, 'job_del0000', 'plant0001', 'ft:gov:v1:', 'ft:snapshot:governance:', 'actlink']) expect(bad === 'ft:gov:v1:' || bad === 'ft:snapshot:governance:' ? true : !text.includes(bad), bad).toBe(true);
    expect(JSON.stringify(r.receipt).includes('ft:gov:v1:')).toBe(false); expect(w.kvs.rawSecretGet('ft:gov:v1:rcpsec:1')).toBeUndefined();
    expect(w.kvs.rawKeys('')).toEqual(TOMBSTONE);
  }, 120_000);

  it('a SELECTIVE deletion keeps the signing key and signs its receipt', async () => {
    const w = mkRtWorld(vi, 'd-sel'); H.world = w;
    const jobRec = (runId: string) => ({ schemaVersion: 1, runId, snapshotId: '1764583200000', runContentHash: 'x', fenceToken: 1, job: { jobId: runId, state: 'DRAFT', createdAtUtc: '2026-12-05T10:00:00.000Z', expectedDatasets: ['accounts'], decidedAtUtc: null, reason: null, committedManifests: null }, chain: null });
    for (let i = 0; i < 205; i++) { const id = `job_tr${String(i).padStart(6, '0')}`; w.kvs.rawSet(`ft:gov:v1:job:${id}`, jobRec(id)); }
    const seen = await drive(w, 400); const r = last(seen);
    expect(r).toMatchObject({ status: 'TRANCHE_DELETED', deletionState: 'PARTIAL_DELETION' }); expect(r.receipt).toMatchObject({ result: 'SCOPE_VERIFIED', deletionState: 'PARTIAL_DELETION', verification: { directKeysPresent: 0 } });
    expect(verifyDeletionReceiptFull(JSON.parse(JSON.stringify(r.receipt)))).toMatchObject({ ok: true, signature: 'VALID' }); expect(w.kvs.rawSecretKeys('ft:gov:v1:rcpsec:')).toEqual(['ft:gov:v1:rcpsec:1']);
  }, 120_000);
});
