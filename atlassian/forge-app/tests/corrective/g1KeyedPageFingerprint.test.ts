/** G1 (privacy-control hardening of PERSONAL_DATA_INVENTORY_R76 row 12): the accounts repeated-page fingerprint is a KEYED, job-scoped HMAC over the SORTED id list; no unkeyed account-id or page digest is persisted by new code. */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createWorld, customSpec } from '../support/scale/index.mts';
import { kvOf } from '../__mocks__/publication-harness';
import { CollectionExecutor } from '../../src/infra/enterprise/collectionExecutor';
import { createKeyedRefProvider, type KeyedRefProvider } from '../../src/infra/enterprise/keyedRefProvider';
import { forgeSecretPort } from '../../src/infra/enterprise/installSecret';
import { initialCheckpoint, KEYED_FP, type Checkpoint } from '../../src/domain/enterprise/collection/checkpoint';
import { canonicalJson } from '../../src/domain/enterprise/canonical';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const ids = (...n: number[]) => n.map((i) => `acct-G1-${String(i).padStart(4, '0')}`);
const rnd = { bytes: (n: number) => Uint8Array.from({ length: n }, () => Math.floor(Math.random() * 256)) };
const PLAN_HASH = 'a'.repeat(64);
const mkJob = (jobId: string) => ({ jobId, contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL', plan: { datasets: ['accounts'], notAttempted: [] } }) as any;

function rig(opts: { pages: Array<Array<string | null>>; installation?: string | null; legacy?: 'REFUSE' | 'COMPARE_ONCE'; world?: ReturnType<typeof createWorld> }) {
  const world = opts.world ?? createWorld({ tenant: customSpec('small', { name: 'g1', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }), autoDrive: true, jira: { burst: false } });
  const kv = kvOf(world);
  const port = forgeSecretPort((world.kvs as any).kvs);
  const providerFor = (inst: string): KeyedRefProvider => createKeyedRefProvider(port, rnd, inst);
  const calls = { n: 0 };
  const pages = opts.pages; const flat = pages.flat();
  const jira = { usersSearch: async (startAt: number, max: number) => { calls.n++; const page = flat.slice(startAt, startAt + max)   /* A listing served by position, as Jira does: reads one record earlier than the next page */; return { ok: true, status: 200, headers: new Map(), json: async () => page.map((id) => (id === null ? { accountType: 'atlassian', active: true } : { accountId: id, accountType: 'atlassian', active: true })), text: async () => JSON.stringify(page.map((id) => (id === null ? { accountType: 'atlassian', active: true } : { accountId: id, accountType: 'atlassian', active: true }))) } as any; }, projectSearch: async () => ({}) as any, permissionSchemes: async () => ({}) as any };
  const stats = { requests: 0, pointsCharged: 0, burst429: 0, quota429: 0, retries: 0 };
  const governor: any = { stats, execute: async (r: { call: () => Promise<any> }) => { const resp = await r.call(); stats.requests++; return { kind: 'OK', status: 200, body: await resp.json(), points: 1 }; } };
  const exec = (refKeys: KeyedRefProvider | undefined) => new CollectionExecutor({ kv, store: {} as any, clock: { nowMs: () => world.clock.now() } as any, chain: {} as any, jira: jira as any, pageSize: 2, pagesPerBatch: 1, ...(refKeys ? { refKeys } : {}), ...(opts.legacy ? { legacyFingerprintPolicy: opts.legacy } : {}) });
  const first = (jobId: string): Checkpoint => { const r = initialCheckpoint(jobId, PLAN_HASH, { collect: ['accounts'], notAttempted: [] }); if (!r.ok) throw new Error('cp'); return r.value; };
  const run = async (e: CollectionExecutor, jobId: string, cp: Checkpoint) => { const out: any = await e.runBatch({ job: mkJob(jobId), checkpoint: cp, holder: {} as any, budget: { softExceeded: () => false } as any, governor }); return { out, cp: out.checkpoint as Checkpoint, ds: (out.checkpoint as Checkpoint).datasets.accounts }; };
  const everything = () => JSON.stringify([...(world.kvs as any).rawKeys('').map((k: string) => (world.kvs as any).rawGet(k)), (world.kvs as any).rawSecretKeys('').filter((k: string) => !k.includes('refsec'))]);
  return { world, kv, port, providerFor, calls, exec, first, run, everything, secretKeys: () => (world.kvs as any).rawSecretKeys('') as string[] };
}

describe('G1 keyed page fingerprint', () => {
  it('stores only a keyed value: no raw account id, no unkeyed individual digest, no unkeyed page digest (received or sorted order), and no key material', async () => {
    const page = ids(3, 1); const r = rig({ pages: [page, ids(5, 6)] });
    const p = r.providerFor('install-A'); const e = r.exec(p);
    const a = await r.run(e, 'job-g1-aaaa0001', r.first('job-g1-aaaa0001'));
    expect(a.ds.lastChunkSha256).toMatch(KEYED_FP);
    expect(a.ds.anomaly).toBeNull();
    const blob = JSON.stringify(a.cp) + r.everything();
    for (const id of page) { expect(blob).not.toContain(id); expect(blob).not.toContain(sha(id)); }
    expect(blob).not.toContain(sha(canonicalJson(page))); expect(blob).not.toContain(sha(canonicalJson([...page].sort())));
    const keyHex = String(((r.world.kvs as any).rawSecretGet('ft:gov:v1:refsec:1')));
    expect(keyHex).toMatch(/^[0-9a-f]{64}$/); expect(blob).not.toContain(keyHex);
    expect(r.secretKeys().some((k) => k.startsWith('ft:gov:v1:refsec:'))).toBe(true);          // the key lives in secret storage only
    expect(((r.world.kvs as any).rawKeys('') as string[]).some((k) => k.includes('refsec'))).toBe(false);   // never a KVS value (storage guard keyspace untouched)
  });

  it('differs across installations and across independent jobs, is stable for the same job and installation', async () => {
    const page = ids(1, 2);
    const fpOf = async (inst: string, job: string) => { const r = rig({ pages: [page, ids(7, 8)] }); const x = await r.run(r.exec(r.providerFor(inst)), job, r.first(job)); return x.ds.lastChunkSha256 as string; };
    const a1 = await fpOf('install-A', 'job-g1-aaaa0002'); const a1b = await (async () => { const r = rig({ pages: [page, ids(7, 8)] }); const e = r.exec(r.providerFor('install-A')); await r.run(e, 'job-g1-aaaa0002', r.first('job-g1-aaaa0002')); const e2 = r.exec(r.providerFor('install-A')); const y = await r.run(e2, 'job-g1-aaaa0002', r.first('job-g1-aaaa0002')); return y.ds.lastChunkSha256 as string; })();
    const b1 = await fpOf('install-B', 'job-g1-aaaa0002'); const a2 = await fpOf('install-A', 'job-g1-aaaa0003');
    expect(a1).not.toBe(b1); expect(a1).not.toBe(a2); expect(a1b).toMatch(KEYED_FP);
    // same installation (same secret store) + same job + same page => same fingerprint, via two separate executor/provider instances (separate invocations)
    const r = rig({ pages: [page, ids(7, 8)] });
    const f1 = (await r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0002', r.first('job-g1-aaaa0002'))).ds.lastChunkSha256;
    const f2 = (await r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0002', r.first('job-g1-aaaa0002'))).ds.lastChunkSha256;
    expect(f1).toBe(f2);
  });

  it('detects a repeated page across interrupted invocations (separate executors), a re-ordered repeat, and passes a distinct page', async () => {
    const same = rig({ pages: [ids(1, 2), ids(1, 2), ids(3, 4)] });
    const a = await same.run(same.exec(same.providerFor('install-A')), 'job-g1-aaaa0004', same.first('job-g1-aaaa0004'));
    const b = await same.run(same.exec(same.providerFor('install-A')), 'job-g1-aaaa0004', a.cp);   // a NEW invocation continues from the stored checkpoint
    expect(b.ds.anomaly).toBe('REPEATED_PAGE');
    const reordered = rig({ pages: [ids(1, 2), ids(2, 1)] });
    const c = await reordered.run(reordered.exec(reordered.providerFor('i')), 'job-g1-aaaa0005', reordered.first('job-g1-aaaa0005'));
    const d = await reordered.run(reordered.exec(reordered.providerFor('i')), 'job-g1-aaaa0005', c.cp);
    expect(d.ds.anomaly).toBe('REPEATED_PAGE');   // documented semantics: order-insensitive
    const distinct = rig({ pages: [ids(1, 2), ids(3, 4), []] });
    const e1 = await distinct.run(distinct.exec(distinct.providerFor('i')), 'job-g1-aaaa0006', distinct.first('job-g1-aaaa0006'));
    const e2 = await distinct.run(distinct.exec(distinct.providerFor('i')), 'job-g1-aaaa0006', e1.cp);
    expect(e2.ds.anomaly).toBeNull(); expect(e2.ds.recordsCollected).toBe(4);
  });

  it('keeps duplicate-record and missing-identity detection', async () => {
    const dup = rig({ pages: [ids(1, 1)] });
    expect((await dup.run(dup.exec(dup.providerFor('i')), 'job-g1-aaaa0007', dup.first('job-g1-aaaa0007'))).ds.anomaly).toBe('DUPLICATE_RECORDS');
    const miss = rig({ pages: [[...ids(1), null]] });
    expect((await miss.run(miss.exec(miss.providerFor('i')), 'job-g1-aaaa0008', miss.first('job-g1-aaaa0008'))).ds.anomaly).toBe('MISSING_IDENTITY');
  });

  it('fails closed without a key: no provider, no Jira call, dataset FAILED; an erased key refuses continuation and a fresh key is never created silently', async () => {
    const none = rig({ pages: [ids(1, 2)] });
    const x = await none.run(none.exec(undefined), 'job-g1-aaaa0009', none.first('job-g1-aaaa0009'));
    expect(x.ds.status).toBe('FAILED'); expect(x.ds.failureCode).toBe('FINGERPRINT_KEY_UNAVAILABLE'); expect(none.calls.n).toBe(0);
    const r = rig({ pages: [ids(1, 2), ids(3, 4)] });
    const a = await r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0010', r.first('job-g1-aaaa0010'));
    const eraser = r.providerFor('install-A'); await eraser.prepareExisting(); await eraser.erase();
    expect(r.secretKeys().filter((k) => k.startsWith('ft:gov:v1:refsec:'))).toEqual([]);   // erasure removed the key
    const callsBefore = r.calls.n;
    const b = await r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0010', a.cp);
    expect(b.ds.status).toBe('FAILED'); expect(b.ds.failureCode).toBe('FINGERPRINT_KEY_UNAVAILABLE'); expect(r.calls.n).toBe(callsBefore);
    expect(r.secretKeys().filter((k) => k.startsWith('ft:gov:v1:refsec:'))).toEqual([]);   // continuation did NOT mint a new key
  });

  it('refuses continuation after rotation or after the key was replaced (same generation, different key)', async () => {
    const r = rig({ pages: [ids(1, 2), ids(3, 4)] });
    const p = r.providerFor('install-A');
    const a = await r.run(r.exec(p), 'job-g1-aaaa0011', r.first('job-g1-aaaa0011'));
    await p.rotate();
    const b = await r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0011', a.cp);
    expect(b.ds.failureCode).toBe('FINGERPRINT_KEY_MISMATCH');
    const r2 = rig({ pages: [ids(1, 2), ids(3, 4)] });
    const a2 = await r2.run(r2.exec(r2.providerFor('install-A')), 'job-g1-aaaa0012', r2.first('job-g1-aaaa0012'));
    const q = r2.providerFor('install-A'); await q.prepareExisting(); await q.erase(); await q.prepare();   // another consumer re-creates generation 1
    const b2 = await r2.run(r2.exec(r2.providerFor('install-A')), 'job-g1-aaaa0012', a2.cp);
    expect(b2.ds.failureCode).toBe('FINGERPRINT_KEY_MISMATCH');
  });

  it('legacy checkpoints: default REFUSE (no Jira call, nothing rewritten); COMPARE_ONCE compares transiently and persists only a keyed value', async () => {
    const page = ids(1, 2); const legacy = sha(canonicalJson(page));
    const mkLegacy = (r: ReturnType<typeof rig>, job: string): Checkpoint => { const c = r.first(job); return { ...c, datasets: { ...c.datasets, accounts: { ...c.datasets.accounts, status: 'IN_PROGRESS', cursor: { kind: 'OFFSET', startAt: 2 }, recordsCollected: 2, lastChunkSha256: legacy } } } as Checkpoint; };
    const refuse = rig({ pages: [page, page] });
    const lc = mkLegacy(refuse, 'job-g1-aaaa0013'); const snapshot = JSON.stringify(lc);
    const x = await refuse.run(refuse.exec(refuse.providerFor('i')), 'job-g1-aaaa0013', lc);
    expect(x.ds.failureCode).toBe('LEGACY_FINGERPRINT_UNSUPPORTED'); expect(refuse.calls.n).toBe(0); expect(JSON.stringify(lc)).toBe(snapshot);
    const once = rig({ pages: [page, page], legacy: 'COMPARE_ONCE' });
    const y = await once.run(once.exec(once.providerFor('i')), 'job-g1-aaaa0014', mkLegacy(once, 'job-g1-aaaa0014'));
    expect(y.ds.anomaly).toBe('REPEATED_PAGE'); expect(y.ds.lastChunkSha256).toMatch(KEYED_FP);
    const fresh = rig({ pages: [page, ids(8, 9)], legacy: 'COMPARE_ONCE' });
    const z = await fresh.run(fresh.exec(fresh.providerFor('i')), 'job-g1-aaaa0015', mkLegacy(fresh, 'job-g1-aaaa0015'));
    // page index 1 (startAt 2, size 2) is ids(8,9): not a repeat of the legacy page
    expect(z.ds.anomaly).toBeNull(); expect(z.ds.lastChunkSha256).toMatch(KEYED_FP); expect(JSON.stringify(z.cp)).not.toContain(legacy);
  });

  it('concurrent first use: two invocations race to create the key and both converge on ONE key (same fingerprint)', async () => {
    const r = rig({ pages: [ids(1, 2)] });
    const [a, b] = await Promise.all([r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0016', r.first('job-g1-aaaa0016')), r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0016', r.first('job-g1-aaaa0016'))]);
    expect(a.ds.lastChunkSha256).toBe(b.ds.lastChunkSha256);
    expect(r.secretKeys().filter((k) => k.startsWith('ft:gov:v1:refsec:'))).toEqual(['ft:gov:v1:refsec:1']);
  });

  it('failure codes are static, and no fingerprint or key appears in a failed dataset record', async () => {
    const r = rig({ pages: [ids(1, 2), ids(3, 4)] });
    const a = await r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0017', r.first('job-g1-aaaa0017'));
    const p = r.providerFor('install-A'); await p.prepareExisting(); await p.rotate();
    const b = await r.run(r.exec(r.providerFor('install-A')), 'job-g1-aaaa0017', a.cp);
    expect(b.ds.failureCode).toMatch(/^[A-Z_]+$/);
    const keyHex = String((r.world.kvs as any).rawSecretGet('ft:gov:v1:refsec:2'));
    const rec = JSON.stringify({ code: b.ds.failureCode, anomaly: b.ds.anomaly });
    expect(rec).not.toContain(keyHex); expect(rec).not.toMatch(/fp1\./);
  });

  it('production wiring cannot select the legacy COMPARE_ONCE policy: no production source sets it', () => {
    for (const f of ['src/infra/enterprise/collectionForge.ts', 'src/resolvers/enterprise/modules/collection.ts', 'src/enterprise/scheduled.ts', 'src/enterprise/consumer.ts']) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/legacyFingerprintPolicy|COMPARE_ONCE/);
    }
    expect(readFileSync('src/infra/enterprise/collectionExecutor.ts', 'utf8')).toMatch(/LEGACY_FINGERPRINT_POLICY_DEFAULT: 'REFUSE' \| 'COMPARE_ONCE' = 'REFUSE'/);
  });
});
