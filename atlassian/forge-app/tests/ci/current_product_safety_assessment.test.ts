/**
 * Current-product safety at scale (Lane 5 assessment, r64): the REAL shipped collection, dashboard, export and deletion code paths, run against the
 * scale-harness doubles (tests/support/scale), under the documented platform limits.
 *
 * These tests assert the CURRENT behaviour. Where that behaviour is a defect, the test is named KNOWN DEFECT and is green because it pins what the code
 * does today; the day a safeguard lands, that test fails on purpose and must be rewritten to the corrected expectation (KNOWN_LIMITATIONS lists each).
 *
 * One file, two trees. The same file runs unchanged against the production release (4628a279, no coverage.ts) and the successor (8aa38b55, coverage
 * semantics): TREE is detected from the source, and `byTree(successor, production)` selects the expectation for the tree under test. CI runs the
 * successor; the production column was produced by running this file in a detached checkout of 4628a279 (not run in CI).
 *
 * Limits and latencies are modelled, not measured on a hosted site: see tests/support/scale/limits.mts (every limit is DOC or ASSUMPTION) and
 * /home/user/firsttry-private/r64_current_product_safety_assessment.md for how each result is classified.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import {
  createWorld, customSpec, scaleLatency, STAGING_LATENCY, STAGING_REFERENCE_SPEC, JiraQuotaPool, MIB, KIB,
  type World, type TenantSpec, type WorldOptions,
} from '../support/scale/index.mts';
import { generateTenant } from '../support/scale/index.mts';
import {
  resolverMock, runReview, review, dashboard, exportPack, latestSnapshot, snapshotKeys, chainEntries, stateOf, evidenceKeys, deleteEverything, warmUp,
} from '../support/scale/product.mts';

const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/resolver', () => resolverMock());
process.env.FT_VERIFY_NO_MAIN = '1';
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

const APP = join(__dirname, '..', '..');
const TREE: 'successor' | 'production' = existsSync(join(APP, 'src/resolvers/coverage.ts')) ? 'successor' : 'production';
const byTree = <T>(successor: T, production: T): T => (TREE === 'successor' ? successor : production);

// ---- helpers ------------------------------------------------------------------------------------------------------------------------------------
const fastJira = { burst: false, latency: scaleLatency(STAGING_LATENCY, 0.02) };          // grants finish inside the 18 s deadline: isolates the storage limits
const unlimitedPool = () => new JiraQuotaPool(1e12, 'global');
const spec = (name: string, over: Partial<TenantSpec> = {}) => customSpec('medium', { name, users: 50, customerAccounts: 4, appAccounts: 1, inactiveAccounts: 3, globalAdmins: 1, hiddenFromApp: 0, ...over });
function newWorld(tenant: WorldOptions['tenant'], o: Partial<WorldOptions> = {}): World {
  H.world = createWorld({ tenant, onTick: (ms) => vi.setSystemTime(ms), startMs: Date.UTC(2026, 11, 5, 10, 0, 0), ...o });
  return H.world;
}
const envOf = (r: { status: string; value?: any }) => (r.status === 'COMPLETED' ? r.value : null);
const errCode = (r: any) => envOf(r)?.error?.code ?? null;
async function collect(world: World, kind: 'ui' | 'async' = 'async') { const r = await runReview(world, kind); return { r, env: envOf(r), ok: envOf(r)?.ok === true }; }
/** Largest n in [lo, hi) for which pred holds, assuming pred is monotone (true then false). pred(lo) must be true and pred(hi) false. */
async function boundary(lo: number, hi: number, pred: (n: number) => Promise<boolean>): Promise<number> {
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (await pred(mid)) lo = mid; else hi = mid; }
  return lo;
}

// ---- measurements and the table of known limitations ---------------------------------------------------------------------------------------------
const MEASURE: Record<string, unknown> = {};
const seen = new Set<string>();
const note = (id: string, key: string, value: unknown) => { seen.add(id); (MEASURE[id] ??= {} as any); (MEASURE[id] as any)[`${TREE}.${key}`] = value; };

export type Label = 'DOCUMENTED_CONSTRAINT' | 'MODEL_PROJECTION' | 'REPRODUCED_DEFECT' | 'HOSTED_OBSERVATION';
export interface KnownLimitation { id: string; component: string; scenario: string; label: Label; unsafe: boolean; test: string }
/**
 * `unsafe` = the owner's second kind: confirmed defect producing incorrect evidence, unsafe deletion, corrupted state or misleading completion.
 * `unsafe: false` = fails safely and documents a limitation (preserve the implementation).
 */
export const KNOWN_LIMITATIONS: KnownLimitation[] = [
  { id: 'F01', component: 'collection commit (snapshot value)', scenario: 'snapshot value above 240 KiB: write rejected after hash-chain registration', label: 'REPRODUCED_DEFECT', unsafe: true, test: 'F01 KNOWN DEFECT' },
  { id: 'F02', component: 'history index value', scenario: 'index above 240 KiB: every later collection fails permanently', label: 'REPRODUCED_DEFECT', unsafe: true, test: 'F02 KNOWN DEFECT' },
  { id: 'F03', component: 'collection time budget', scenario: '25 s kill and 18 s grants deadline', label: 'DOCUMENTED_CONSTRAINT', unsafe: false, test: 'F03' },
  { id: 'F03P', component: 'completeness flags (production only)', scenario: 'grants stopped by the deadline, flags still say complete', label: 'REPRODUCED_DEFECT', unsafe: true, test: 'F03P KNOWN DEFECT' },
  { id: 'F04', component: '500-project and 400-page ceilings', scenario: 'permission analysis refused above 500 projects; user listing refused at the 400th page', label: 'DOCUMENTED_CONSTRAINT', unsafe: false, test: 'F04' },
  { id: 'F05', component: 'export response', scenario: 'pack versus the 5 MB response limit', label: 'MODEL_PROJECTION', unsafe: false, test: 'F05' },
  { id: 'F06', component: 'Jira rate limiting', scenario: '429 with Retry-After, repeated, pool exhausted', label: 'DOCUMENTED_CONSTRAINT', unsafe: false, test: 'F06' },
  { id: 'F06G', component: 'administrator gate', scenario: 'a 429 on the permission check is reported as "administrator permission required"', label: 'REPRODUCED_DEFECT', unsafe: false, test: 'F06G KNOWN DEFECT' },
  { id: 'F06P', component: 'shared Jira points pool', scenario: 'one large tenant exhausts the pool every tenant shares', label: 'MODEL_PROJECTION', unsafe: false, test: 'F06P' },
  { id: 'F07', component: 'hash chain versus commit', scenario: 'orphan chain entries after a failed commit, by write index', label: 'REPRODUCED_DEFECT', unsafe: true, test: 'F07 KNOWN DEFECT' },
  { id: 'F07R', component: 'write response lost', scenario: 'commit applied but reported as failed (and release failure reported as success)', label: 'REPRODUCED_DEFECT', unsafe: false, test: 'F07R KNOWN DEFECT' },
  { id: 'F08', component: 'interrupted collection and recovery', scenario: 'kill between writes, lock lease, retry, deletion enumeration', label: 'DOCUMENTED_CONSTRAINT', unsafe: false, test: 'F08' },
  { id: 'F09', component: 'lock lease versus a 900 s invocation', scenario: 'a long invocation outlives the 120 s lease and a second collection runs', label: 'MODEL_PROJECTION', unsafe: false, test: 'F09' },
  { id: 'F10', component: 'snapshot retention scan', scenario: 'every collection reads every stored snapshot payload', label: 'MODEL_PROJECTION', unsafe: false, test: 'F10' },
];

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterAll(() => {
  const f = process.env.FT_SCALE_REPORT_FILE;
  if (f) writeFileSync(f, JSON.stringify({ tree: TREE, limitations: KNOWN_LIMITATIONS, measurements: MEASURE }, null, 2));
});

// ======================================================================================================================================================
describe('reference: the generator plus the unmodified collector reproduce the measured staging site', () => {
  it('R0: 216 accounts, 25 projects, R = 3.76 -> 368 Jira calls on the production code (370 on the successor), about 9.3 s, snapshot within 5% of the measured document', async () => {
    const w = newWorld(STAGING_REFERENCE_SPEC);
    const t0 = performance.now();
    const { r, ok } = await collect(w, 'ui');
    expect(ok).toBe(true);
    const snap = latestSnapshot(w);
    note('R0', 'collectionJiraCalls', snap.collection.jiraCalls);
    note('R0', 'meterJiraCalls', w.meter.jira.calls);
    note('R0', 'virtualSeconds', r.elapsedMs / 1000);
    note('R0', 'storedSnapshotBytes', w.kvs.rawBytes(snapshotKeys(w)[0]));
    note('R0', 'realMs', Math.round(performance.now() - t0));
    expect(snap.collection.jiraCalls).toBe(byTree(370, 368));                       // 368 is the logged value on the hosted staging run (r53)
    expect(r.elapsedMs / 1000).toBeGreaterThan(9.3 * 0.9);
    expect(r.elapsedMs / 1000).toBeLessThan(9.3 * 1.1);
    const { buildEvidenceDocument } = await import('../../src/export/evidencePack');
    const doc = buildEvidenceDocument(snap, { generatedAtUtc: '2026-12-05T00:00:00.000Z', appVersion: 'x', buildSha: 'x' });
    const compact = JSON.stringify(doc).length;
    const grantsSection = JSON.stringify(doc.accessGrants).length;
    note('R0', 'evidenceDocumentCompactBytes', compact);
    note('R0', 'accessGrantsSectionBytes', grantsSection);
    // The measured hosted document (production build, 42,837 bytes compact) holds a 35,618-byte accessGrants section. The successor adds coverage text to the
    // document (collection, limitations, observations: about 5 KB), so the documents are compared on the section both builds share, and on the whole
    // document only for the production tree.
    expect(Math.abs(grantsSection - 35_618) / 35_618).toBeLessThan(0.05);
    if (TREE === 'production') expect(Math.abs(compact - 42_837) / 42_837).toBeLessThan(0.05);
  });
});

// ======================================================================================================================================================
describe('F01 snapshot value above 240 KiB', () => {
  it('F01a: the largest storable project count for the medium-class shape (R = 4, 3.5 group rows per project), and what happens one project later', async () => {
    const probe = async (p: number) => { const w = newWorld(spec(`f01-${p}`, { projects: p, planted: { publicProjects: Math.round(p * 0.1), anyLoggedIn: Math.round(p * 0.3), directUser: Math.round(p * 0.2) } }), { pool: unlimitedPool(), jira: fastJira }); return (await collect(w)).ok; };
    const maxP = await boundary(100, 200, probe);
    const w = newWorld(spec(`f01-${maxP}`, { projects: maxP, planted: { publicProjects: Math.round(maxP * 0.1), anyLoggedIn: Math.round(maxP * 0.3), directUser: Math.round(maxP * 0.2) } }), { pool: unlimitedPool(), jira: fastJira });
    await collect(w);
    const bytes = w.meter.kvs.largestValueBytes;
    note('F01', 'maxStorableProjects', maxP);
    note('F01', 'valueBytesAtMax', bytes);
    note('F01', 'bytesPerProject', Math.round(bytes / maxP));
    expect(bytes).toBeLessThanOrEqual(240 * KIB);
    expect(bytes).toBeGreaterThan(240 * KIB - 3 * 1700);                             // within three projects of the limit
  });

  it('F01 KNOWN DEFECT: one project too many fails after the chain entry was written: no snapshot, an orphan chain entry, a generic error, the previous snapshot stays', async () => {
    const small = spec('f01-prev', { projects: 40, planted: { publicProjects: 4, anyLoggedIn: 12, directUser: 8 } });
    const big = spec('f01-big', { projects: 200, planted: { publicProjects: 20, anyLoggedIn: 60, directUser: 40 } });
    const w = newWorld(small, { pool: unlimitedPool(), jira: fastJira });
    expect((await collect(w)).ok).toBe(true);
    const prev = stateOf(w);
    await w.advance(61_000);
    w.jira.setTenant(generateTenant(big));
    const { env } = await collect(w);
    const st = stateOf(w);
    note('F01', 'envelope', { ok: env.ok, code: env.error?.code, reason: env.reason, message: env.error?.message });
    note('F01', 'chainEntriesAfter', st.chain.length);
    note('F01', 'snapshotsAfter', st.snapshots.length);
    expect(env.ok).toBe(false);
    expect(env.reason).toBe('UNSPECIFIED_FAILURE');                                  // the administrator is told nothing about the cause
    expect(env.error.message).not.toMatch(/240|too large|size/i);
    expect(st.snapshots).toEqual(prev.snapshots);                                    // fails closed: nothing partial is stored
    expect(st.pointers).toEqual(prev.pointers);                                      // and the previous snapshot is still the latest
    expect(st.chain.length).toBe(prev.chain.length + 1);                             // KNOWN DEFECT: the chain was extended before the failed commit
    const orphan = st.chain[st.chain.length - 1];
    expect(orphan.snapshotExists).toBe(false);                                       // the chain entry names a snapshot that was never stored
    expect(w.meter.writeOps().some((o) => o.op === 'transact' && o.outcome === 'REJECTED')).toBe(true);
    expect(w.kvs.entityRaw('ftlock', 'scan')).toBeUndefined();                       // the lock was released: the failure is clean apart from the orphan
  });

  it('F01c: the 240 KiB failure is latency-dependent: at the measured latency (and 0.9x) the 18 s grants deadline stops the analysis first (PARTIAL, stored); at 0.8x and faster the same tenant cannot be collected at all', async () => {
    const t = (n: string) => spec(n, { projects: 200, planted: { publicProjects: 20, anyLoggedIn: 60, directUser: 40 } });
    const run = async (factor: number) => { const w = newWorld(t(`f01c-${factor}`), { pool: unlimitedPool(), jira: { burst: false, latency: scaleLatency(STAGING_LATENCY, factor) } }); const { ok, r } = await collect(w, 'ui'); return { ok, w, r, snap: latestSnapshot(w) }; };
    const x1 = await run(1.0), x09 = await run(0.9), x08 = await run(0.8), x05 = await run(0.5);
    note('F01', 'latencySweepP200', { x1: { ok: x1.ok, evaluated: x1.snap?.accessGrants?.projectsEvaluated, bytes: x1.w.meter.kvs.largestValueBytes }, x09: { ok: x09.ok, evaluated: x09.snap?.accessGrants?.projectsEvaluated, bytes: x09.w.meter.kvs.largestValueBytes }, x08: { ok: x08.ok }, x05: { ok: x05.ok } });
    expect(x1.ok).toBe(true);
    expect(x09.ok).toBe(true);
    expect(x1.snap.accessGrants.status).toBe('PARTIAL');
    expect(x09.snap.accessGrants.projectsEvaluated).toBeGreaterThan(x1.snap.accessGrants.projectsEvaluated);
    expect(x08.ok).toBe(false);                                                       // KNOWN DEFECT again: a Jira 20% faster than the calibration site cannot be collected
    expect(x05.ok).toBe(false);
    expect(stateOf(x08.w).chain.filter((c) => c.snapshotExists === false).length).toBe(1);
  });

  it('F01b: above 500 app-visible projects the grants layer is skipped and the inventory alone reaches 240 KiB at about 1,800 projects (non-monotonic: 160-500 fail, 501-1,800 store)', async () => {
    const probe = async (p: number) => (await collect(newWorld(spec(`f01i-${p}`, { projects: p, planted: { publicProjects: 0, anyLoggedIn: 0, directUser: 0 } }), { pool: unlimitedPool(), jira: fastJira }))).ok;
    expect(await probe(1_000)).toBe(true);
    const maxInv = await boundary(1_000, 3_000, probe);
    note('F01', 'maxStorableProjectsInventoryOnly', maxInv);
    expect(maxInv).toBeGreaterThan(1_500);
    expect(maxInv).toBeLessThan(2_200);
    const mid = await collect(newWorld(spec('f01-300', { projects: 300 }), { pool: unlimitedPool(), jira: fastJira }));
    expect(mid.ok).toBe(false);                                                      // 300 projects with fast Jira: refused
    const over = await collect(newWorld(spec('f01-501', { projects: 501 }), { pool: unlimitedPool(), jira: fastJira }));
    expect(over.ok).toBe(true);                                                      // 501 projects: stored, permission analysis not evaluated
  });
});

// ======================================================================================================================================================
describe('F02 history index above 240 KiB', () => {
  it('F02 KNOWN DEFECT: with 300 finding keys per collection the index reaches 240 KiB after about 23 entries and every later collection fails, one orphan chain entry each', async () => {
    const t = spec('f02', { projects: 100, planted: { publicProjects: 0, anyLoggedIn: 0, directUser: 0, combined: 100 } });
    const w = newWorld(t, { pool: unlimitedPool(), jira: fastJira });
    let firstFail = -1, entriesAtFail = 0, indexBytesAtFail = 0;
    for (let i = 1; i <= 40; i++) {
      await w.advance(61_000);
      const { ok } = await collect(w, 'ui');
      if (!ok && firstFail < 0) { firstFail = i; entriesAtFail = w.kvs.rawGet('ft:snapshot:index:v1').entries.length; indexBytesAtFail = w.kvs.rawBytes('ft:snapshot:index:v1')!; }
      if (firstFail > 0 && i >= firstFail + 4) break;
    }
    const st = stateOf(w);
    note('F02', 'firstFailingRun', firstFail);
    note('F02', 'indexEntriesAtFailure', entriesAtFail);
    note('F02', 'indexBytesAtFailure', indexBytesAtFail);
    note('F02', 'snapshotsStored', st.snapshots.length);
    note('F02', 'chainEntries', st.chain.length);
    note('F02', 'indexBytesPerEntry', Math.round(indexBytesAtFail / entriesAtFail));
    expect(firstFail).toBeGreaterThan(5);
    expect(indexBytesAtFail).toBeLessThanOrEqual(240 * KIB);
    expect(indexBytesAtFail + indexBytesAtFail / entriesAtFail).toBeGreaterThan(240 * KIB);    // the next entry would not fit
    expect(st.snapshots.length).toBe(entriesAtFail);                                 // no new snapshot after the first failure
    expect(st.chain.length).toBe(st.snapshots.length + (5));                         // KNOWN DEFECT: one orphan chain entry per failed retry (5 retries)
    expect(st.chain.filter((c) => c.snapshotExists === false).length).toBe(5);
    // the only way out is deletion of the stored evidence (or waiting out the 90-day TTL): after it, collection works again
    const del = await deleteEverything(w);
    expect(del.finalStatus).toBe('DELETED');
    expect(del.leftover).toEqual([]);
    await w.advance(61_000);
    expect((await collect(w, 'ui')).ok).toBe(true);
  });
});

// ======================================================================================================================================================
describe('F03 time limits: 25 s kill and the 18 s grants deadline', () => {
  it('F03: a LARGE tenant is killed at 25 s with nothing stored; the lock stays held for the 120 s lease; the retry is refused, then runs (and is killed again)', async () => {
    const w = newWorld('large', { pool: unlimitedPool() });
    const r1 = await runReview(w, 'ui');
    const st1 = stateOf(w);
    note('F03', 'largeUiStatus', r1.status);
    note('F03', 'largeUiElapsedS', r1.elapsedMs / 1000);
    note('F03', 'largeUiJiraCalls', w.meter.jira.calls);
    expect(r1.status).toBe('KILLED_TIMEOUT');
    expect(r1.elapsedMs).toBe(25_000);
    expect(st1.snapshots).toEqual([]);                                               // nothing partial is stored
    expect(st1.chain).toEqual([]);                                                   // and no chain entry: the chain is only touched after collection
    expect(st1.lock).not.toBeNull();                                                 // a killed function cannot release its lock
    const calls = w.meter.jira.calls;
    const r2 = await runReview(w, 'ui');                                             // 25 s later: inside the 120 s lease
    expect(envOf(r2).data.reasonCode).toBe('SCAN_IN_PROGRESS');
    expect(w.meter.jira.calls - calls).toBe(1);                                      // only the administrator check: no collection call
    await w.advance(100_000);                                                        // lease (120 s) is over
    const r3 = await runReview(w, 'ui');
    expect(r3.status).toBe('KILLED_TIMEOUT');                                        // the lock was taken over and the collection tried again
    note('F03', 'retryRefusedWithinLease', true);
  });

  it('F03: MEDIUM at the measured latency finishes 2-4 s under the 25 s kill with the permission analysis NOT evaluated; at 1.2x latency it is killed and nothing is stored', async () => {
    const w = newWorld('medium', { pool: unlimitedPool() });
    const { r, ok } = await collect(w, 'ui');
    const snap = latestSnapshot(w);
    note('F03', 'mediumElapsedS', r.elapsedMs / 1000);
    note('F03', 'mediumJiraCalls', snap.collection.jiraCalls);
    note('F03', 'mediumGrants', { status: snap.accessGrants.status, reason: snap.accessGrants.reason, projectsEvaluated: snap.accessGrants.projectsEvaluated, projectsFailed: snap.accessGrants.projectsFailed });
    expect(ok).toBe(true);
    expect(r.elapsedMs).toBeGreaterThan(byTree(22_000, 21_000));                      // 23.2 s successor (administrator project listing adds pages), 21.7 s production
    expect(r.elapsedMs).toBeLessThan(25_000);
    expect(snap.accessGrants.status).toBe('NOT_EVALUATED');
    expect(snap.accessGrants.reason).toBe('TIME_BUDGET_EXCEEDED');
    expect(snap.evaluation.publicProjects).toBe('NOT_EVALUATED');                    // both trees say so in `evaluation`
    const slow = newWorld('medium', { pool: unlimitedPool(), jira: { latency: scaleLatency(STAGING_LATENCY, 1.2) } });
    const r2 = await runReview(slow, 'ui');
    expect(r2.status).toBe('KILLED_TIMEOUT');
    expect(stateOf(slow).snapshots).toEqual([]);
  });

  it('F03: 200 projects at the measured latency: the 18 s deadline leaves the analysis PARTIAL; the successor records it as coverage, never complete', async () => {
    const w = newWorld(spec('f03-200', { projects: 200, planted: { publicProjects: 10, anyLoggedIn: 30, directUser: 20 } }), { pool: unlimitedPool() });
    const { ok, r } = await collect(w, 'ui');
    const snap = latestSnapshot(w);
    note('F03', 'p200Grants', { status: snap.accessGrants.status, evaluated: snap.accessGrants.projectsEvaluated, failed: snap.accessGrants.projectsFailed, failedByCode: snap.accessGrants.failedByCode ?? null, elapsedS: r.elapsedMs / 1000 });
    expect(ok).toBe(true);
    expect(snap.accessGrants.status).toBe('PARTIAL');
    expect(snap.accessGrants.projectsEvaluated).toBeGreaterThan(50);
    expect(snap.accessGrants.projectsEvaluated).toBeLessThan(200);
    if (TREE === 'successor') {
      expect(snap.collection.coverage.overall).not.toBe('COMPLETE');
      expect(snap.collection.coverage.projectSchemeMapping.state).toBe('PARTIAL');
      expect(snap.collection.coverage.overall).toBe('PARTIAL');
    }
    expect(snap.collection.projectsComplete).toBe(true);                             // the flag describes the project LISTING only (complete); the analysis state is in accessGrants / coverage
    expect(snap.evaluation.publicProjects).toBe('PARTIAL');
  });

  it('F03P KNOWN DEFECT (production only, fixed in the successor): after the grants deadline the report states "Complete: users true, projects true" with no coverage statement; the successor states NOT an all-clear', async () => {
    const w = newWorld(spec('f03p', { users: 1_000, projects: 300, groups: 60, schemes: 10, groupsPerUser: 5, planted: { publicProjects: 3, anyLoggedIn: 30, directUser: 24 } }), { pool: unlimitedPool() });
    await collect(w, 'ui');
    const snap = latestSnapshot(w);
    const { buildPack } = await import('../../src/export/evidencePack');
    const pack = buildPack(snap, { generatedAtUtc: '2026-12-05T00:00:00.000Z', appVersion: 'x', buildSha: 'x' });
    const pdf = pack.files['report.pdf'].toString('latin1');
    note('F03P', 'usersComplete', snap.collection.usersComplete);
    note('F03P', 'projectsComplete', snap.collection.projectsComplete);
    note('F03P', 'pdfStatesComplete', pdf.includes('Complete: users true, projects true'));
    note('F03P', 'pdfStatesNotAnAllClear', pdf.includes('NOT an all-clear'));
    expect(snap.accessGrants.status).toBe('NOT_EVALUATED');                          // 300 projects were never analysed
    expect(snap.collection.usersComplete).toBe(true);
    expect(snap.collection.projectsComplete).toBe(true);                             // true in both trees: the project LISTING was complete
    expect(pdf.includes('Complete: users true, projects true')).toBe(byTree(false, true));   // production prints it as the completeness statement of the whole report
    expect(pdf.includes('NOT an all-clear')).toBe(byTree(true, false));
    if (TREE === 'successor') expect(snap.collection.coverage.overall).toBe('FAILED');
  });
});

// ======================================================================================================================================================
describe('F04 ceilings: 500 projects and 400 user pages', () => {
  it('F04: more than 500 app-visible projects: the permission analysis is skipped with a reason; the successor records coverage UNKNOWN, production only the grants status', async () => {
    const w = newWorld(spec('f04-501', { projects: 501 }), { pool: unlimitedPool(), jira: fastJira });
    expect((await collect(w)).ok).toBe(true);
    const snap = latestSnapshot(w);
    note('F04', 'p501Grants', { status: snap.accessGrants.status, reason: snap.accessGrants.reason });
    note('F04', 'p501ProjectsComplete', snap.collection.projectsComplete);
    note('F04', 'p501Coverage', snap.collection.coverage?.overall ?? null);
    expect(snap.accessGrants.status).toBe('NOT_EVALUATED');
    expect(snap.accessGrants.reason).toBe('PROJECT_LIMIT_EXCEEDED');
    expect(snap.collection.projectsComplete).toBe(byTree(true, true));              // inventory listing was complete; permission analysis is a separate dataset
    if (TREE === 'successor') { expect(snap.collection.coverage.overall).toBe('UNKNOWN'); expect(snap.collection.coverage.projectSchemeMapping.reason).toBe('PROJECT_LIMIT_EXCEEDED'); }
    const w2 = newWorld(spec('f04-500', { projects: 500 }), { pool: unlimitedPool(), jira: { ...fastJira } });
    const r500 = await collect(w2);
    note('F04', 'p500Ok', r500.ok);
    expect(r500.ok).toBe(false);                                                     // 500 is evaluated, and its snapshot no longer fits (F01)
  });

  it('F04: the 400-page user ceiling: fails closed with a generic message and nothing stored; with Jira\'s short pages the ceiling is below 20,000 accounts', async () => {
    const run = async (users: number, shortPageRate: number) => { const w = newWorld(spec(`f04-u${users}`, { users, projects: 5, groupsPerUser: 1, shortPageRate, customerAccounts: 0, appAccounts: 0, inactiveAccounts: 0, globalAdmins: 1 }), { pool: unlimitedPool(), jira: fastJira }); const c = await collect(w); return { ...c, w }; };
    const noShort = await boundary(19_000, 20_001, async (u) => (await run(u, 0)).ok);
    const shortPages = await boundary(15_000, 20_001, async (u) => (await run(u, 0.05)).ok);
    note('F04', 'maxAccountsNoShortPages', noShort);
    note('F04', 'maxAccountsFivePercentShortPages', shortPages);
    expect(noShort).toBe(19_950);
    expect(shortPages).toBeLessThan(19_950);
    const refused = await run(noShort + 1, 0);
    expect(refused.ok).toBe(false);
    expect(refused.env.reason).toBe('UNSPECIFIED_FAILURE');                          // the limit is not named to the administrator
    expect(stateOf(refused.w).snapshots).toEqual([]);
    expect(stateOf(refused.w).chain).toEqual([]);                                    // fails before the chain is touched: no orphan
    expect(refused.w.meter.jira.byEndpoint['users/search'].calls).toBe(400);         // stops at the page limit, no loop
  });
});

// ======================================================================================================================================================
describe('F05 export against the 5 MB response limit', () => {
  const sizes: Array<[string, number]> = [];
  it('F05a: the largest snapshot the store accepts exports to a pack far below 5 MB (the 240 KiB value limit binds first)', async () => {
    const t = spec('f05a', { projects: 150, planted: { publicProjects: 15, anyLoggedIn: 45, directUser: 30 } });
    const w = newWorld(t, { pool: unlimitedPool(), jira: fastJira });
    expect((await collect(w)).ok).toBe(true);
    const x = await w.runUi(() => exportPack(latestSnapshot(w).snapshotId));
    const env = envOf(x);
    note('F05', 'storableMaxPackZipBytes', env?.data?.size ?? env?.size);
    note('F05', 'storableMaxResponseBytes', x.responseBytes);
    note('F05', 'storableMaxSnapshotBytes', w.meter.kvs.largestValueBytes);
    expect(x.status).toBe('COMPLETED');
    expect(x.responseBytes!).toBeLessThan(2 * MIB);
  });

  it('F05b MODEL PROJECTION: with the value limit lifted, the pack for 495 evaluated projects and for 3,000 / 10,000 listed projects, and the response against 5 MB', async () => {
    const big = { kvsValueBytes: 64 * MIB, kvsTxMaxBytes: 128 * MIB };
    const rows: Array<Record<string, unknown>> = [];
    for (const p of [300, 495, 3_000, 10_000]) {
      const w = newWorld(spec(`f05b-${p}`, { projects: p, planted: { publicProjects: Math.round(p * 0.05), anyLoggedIn: Math.round(p * 0.1), directUser: Math.round(p * 0.08) } }), { pool: unlimitedPool(), jira: fastJira, limits: big });
      const c = await collect(w);
      expect(c.ok).toBe(true);
      const x = await w.runUi(() => exportPack(latestSnapshot(w).snapshotId));
      const env = envOf(x);
      rows.push({ projects: p, evaluated: latestSnapshot(w).accessGrants.projectsEvaluated, snapshotBytes: w.meter.kvs.largestValueBytes, exportStatus: x.status, responseBytes: x.responseBytes, zipBytes: env?.data?.size ?? env?.size ?? null });
      sizes.push([String(p), x.responseBytes ?? 0]);
    }
    note('F05', 'projectionRows', rows);
    expect(rows.length).toBe(4);
  });
});

// ======================================================================================================================================================
describe('F06 Jira rate limiting', () => {
  const sc = () => newWorld(spec('f06', { projects: 40, planted: { publicProjects: 4, anyLoggedIn: 12, directUser: 8 } }), { pool: unlimitedPool(), jira: fastJira });

  it('F06: a 429 with Retry-After on the second users page stops the collection at once: no retry, nothing stored, no lock left, the wait time is not shown', async () => {
    const w = sc();
    w.faults.jiraFault('429', { path: /users\/search/, nth: 2 }, { kind: '429', retryAfterSec: 17 });
    const { env } = await collect(w);
    note('F06', 'users429', { ok: env.ok, reason: env.reason, usersCalls: w.meter.jira.byEndpoint['users/search'].calls, totalCalls: w.meter.jira.calls });
    expect(env.ok).toBe(false);
    expect(env.reason).toBe('UNSPECIFIED_FAILURE');
    expect(w.meter.jira.byEndpoint['users/search'].calls).toBe(2);
    expect(w.meter.jira.byEndpoint['user/groups']).toBeUndefined();
    expect(stateOf(w).snapshots).toEqual([]);
    expect(stateOf(w).lock).toBeNull();
    expect(w.faults.unfired()).toEqual([]);
  });

  it('F06: 429 on every group lookup from the fifth call: the batch in flight finishes (at most ten calls), the scan fails closed, no retry', async () => {
    const w = sc();
    w.faults.jiraFault('429', { path: /user\/groups/, nth: 5, times: Infinity }, { kind: '429', retryAfterSec: 600 });
    const { env } = await collect(w);
    note('F06', 'groups429', { ok: env.ok, groupCalls: w.meter.jira.byEndpoint['user/groups'].calls, rejected: w.meter.jira.rejected429 });
    expect(env.ok).toBe(false);
    expect(w.meter.jira.byEndpoint['user/groups'].calls).toBe(10);
    expect(stateOf(w).snapshots).toEqual([]);
  });

  it('F06: the pool runs dry during the permission analysis: each remaining project is tried once and fails with HTTP 429, the snapshot is stored PARTIAL; no retry storm', async () => {
    const t = spec('f06-grants', { projects: 60, planted: { publicProjects: 6, anyLoggedIn: 18, directUser: 12 } });
    const pool = new JiraQuotaPool(2_400, 'global');                                 // exhausted part-way through the project analysis
    const w = newWorld(t, { pool, jira: fastJira });
    const { ok } = await collect(w);
    const snap = latestSnapshot(w);
    note('F06', 'poolDryInGrants', { ok, grants: snap?.accessGrants?.status, evaluated: snap?.accessGrants?.projectsEvaluated, failed: snap?.accessGrants?.projectsFailed, failedByCode: snap?.accessGrants?.failedByCode ?? null, rejected429: w.meter.jira.rejected429, totalCalls: w.meter.jira.calls });
    expect(ok).toBe(true);
    expect(snap.accessGrants.status).toBe('PARTIAL');
    expect(snap.accessGrants.projectsFailed).toBeGreaterThan(0);
    expect(w.meter.jira.rejected429).toBeLessThanOrEqual(snap.accessGrants.projectsFailed + 10);   // one rejected call per project that could not be read, never more
    if (TREE === 'successor') expect(snap.collection.coverage.projectSchemeMapping.state).toBe('PARTIAL');
    expect(snap.collection.projectsComplete).toBe(true);                              // the flag covers the project listing; the analysis gap is only in accessGrants (both trees) and coverage (successor)
  });

  it('F06 (successor): a 429 on the administrator project listing is recorded as coverage FAILED with the Retry-After value', async () => {
    if (TREE !== 'successor') return;
    const w = sc();
    w.faults.jiraFault('429', { path: /project\/search/, identity: 'user', nth: 1 }, { kind: '429', retryAfterSec: 41 });
    const { ok } = await collect(w);
    const snap = latestSnapshot(w);
    note('F06', 'adminListing429', { projects: snap.collection.coverage.projects.state, reason: snap.collection.coverage.projects.reason, retryAfterSeconds: snap.collection.coverage.projects.retryAfterSeconds });
    expect(ok).toBe(true);
    expect(snap.collection.coverage.projects.state).toBe('FAILED');
    expect(snap.collection.coverage.projects.reason).toBe('ADMIN_LISTING_RATE_LIMITED');
    expect(snap.collection.coverage.projects.retryAfterSeconds).toBe(41);
  });

  it('F06G KNOWN DEFECT: when the pool is exhausted the administrator check itself gets the 429, and the user is told administrator permission is required', async () => {
    const pool = new JiraQuotaPool(100, 'global');
    const w = newWorld(spec('f06g', { projects: 10 }), { pool, jira: fastJira });
    pool.preload(100, w.clock.now());
    const r = await runReview(w, 'ui');
    const env = envOf(r);
    note('F06G', 'envelope', { code: env.error?.code, reason: env.reason, jiraCalls: w.meter.jira.calls, status429: w.meter.jira.rejected429 });
    expect(env.ok).toBe(false);
    expect(env.error.code).toBe('FORBIDDEN');
    expect(env.reason).toMatch(/administrator permission is required/i);            // wrong: the administrator was rate limited
    expect(w.meter.jira.rejected429).toBe(1);
    expect(w.meter.jira.calls).toBe(1);
  });

  it('F06P MODEL PROJECTION: one LARGE tenant run exhausts the hourly pool that all tenants share, and a SMALL tenant then cannot collect', async () => {
    const pool = new JiraQuotaPool(65_000, 'global');
    const large = newWorld('large', { pool });
    const a = await collect(large, 'async');
    note('F06P', 'largeRun', { ok: a.ok, status: a.r.status, elapsedS: Math.round(a.r.elapsedMs / 1000), points: large.meter.jira.points, calls: large.meter.jira.calls, reason: a.env?.reason ?? null });
    expect(a.ok).toBe(false);
    expect(large.meter.jira.points).toBeGreaterThanOrEqual(65_000);
    const small = newWorld('small', { pool, startMs: large.clock.now() + 1_000 });
    const b = await collect(small, 'ui');
    note('F06P', 'smallAfter', { ok: b.ok, code: b.env?.error?.code ?? null, jiraCalls: small.meter.jira.calls });
    expect(b.ok).toBe(false);
    expect(small.meter.jira.rejected429).toBeGreaterThan(0);
    expect(stateOf(small).snapshots).toEqual([]);
    await small.advance(3_600_000);                                                  // the next UTC hour: the pool is fresh
    expect((await collect(small, 'ui')).ok).toBe(true);
  });
});

// ======================================================================================================================================================
describe('F07 failure or kill at each write of one collection (small tenant, a healthy snapshot already stored)', () => {
  const modes = ['before', 'after', 'kill'] as const;
  type Mode = (typeof modes)[number];
  // Write order of one collection (observed, see the write log): 1 lock create, 2 chain entry, 3 chain head, 4 atomic commit, 5 lock release.
  const WRITE = { lock: 1, chainEntry: 2, chainHead: 3, commit: 4, release: 5 } as const;

  async function cell(idx: number, mode: Mode) {
    const w = newWorld('small', { pool: unlimitedPool() });
    expect((await collect(w, 'ui')).ok).toBe(true);
    const base = w.meter.writeOps().length;
    const prev = stateOf(w);
    if (mode === 'kill') w.faults.killAfterWrite(base + idx); else w.faults.failWrite(base + idx, { when: mode });
    await w.advance(60_000);
    const r = await runReview(w, 'ui');
    expect(w.faults.unfired()).toEqual([]);
    const st = stateOf(w);
    const dash = await w.runUi(() => dashboard());
    const chainVerified = (envOf(dash) as any)?.data?.chainVerified ?? (envOf(dash) as any)?.chainVerified;
    w.faults.clear();
    await w.advance(125_000);                                                       // past the 120 s lease
    const again = await collect(w, 'ui');
    const del = await deleteEverything(w);
    return { w, r, env: envOf(r), prev, st, chainVerified, again, after: stateOf(w), del };
  }
  const orphans = (s: ReturnType<typeof stateOf>) => s.chain.filter((c) => c.snapshotExists === false).length;
  const table: Record<string, unknown> = {};

  it.each([
    [WRITE.lock, 'before', { orphan: 0, committed: false }], [WRITE.lock, 'after', { orphan: 0, committed: false }], [WRITE.lock, 'kill', { orphan: 0, committed: false }],
    [WRITE.chainEntry, 'before', { orphan: 0, committed: false }], [WRITE.chainEntry, 'after', { orphan: 1, committed: false }], [WRITE.chainEntry, 'kill', { orphan: 1, committed: false }],
    [WRITE.chainHead, 'before', { orphan: 1, committed: false }], [WRITE.chainHead, 'after', { orphan: 1, committed: false }], [WRITE.chainHead, 'kill', { orphan: 1, committed: false }],
    [WRITE.commit, 'before', { orphan: 1, committed: false }], [WRITE.commit, 'after', { orphan: 0, committed: true }], [WRITE.commit, 'kill', { orphan: 0, committed: true }],
    [WRITE.release, 'before', { orphan: 0, committed: true }], [WRITE.release, 'after', { orphan: 0, committed: true }], [WRITE.release, 'kill', { orphan: 0, committed: true }],
  ] as Array<[number, Mode, { orphan: number; committed: boolean }]>)('F07 KNOWN DEFECT: write #%i (%s): orphans=%j', async (idx, mode, expected) => {
    const c = await cell(idx, mode);
    table[`${idx}/${mode}`] = { invocation: c.r.status, ok: c.env?.ok ?? null, snapshots: c.st.snapshots.length, chain: c.st.chain.length, orphans: orphans(c.st), head: c.st.head?.lastIndex ?? null, lockHeld: c.st.lock !== null, chainVerified: c.chainVerified, recovered: c.again.ok, deletion: c.del.finalStatus, deletionCompleteness: c.del.steps[0] && c.del.steps.find((s) => s.completeness)?.completeness, leftover: c.del.leftover.length };
    note('F07', 'matrix', table);
    expect(orphans(c.st)).toBe(expected.orphan);                                     // orphan chain entry: registered snapshot key that was never stored
    expect(c.st.snapshots.length).toBe(c.prev.snapshots.length + (expected.committed ? 1 : 0));
    // a snapshot WITHOUT a chain entry never happens: every stored snapshot is registered
    for (const k of c.st.snapshots) expect(c.st.chain.some((e) => e.snapshotKey === k)).toBe(true);
    // the integrity verdict shown to the user does not notice orphans: links verify
    expect(c.chainVerified).toBe(true);
    // the next collection after the lease succeeds, chain stays linked and the head is repaired
    expect(c.again.ok).toBe(true);
    // deletion finds and proves the removal of everything, orphans included
    expect(c.del.finalStatus).toBe('DELETED');
    expect(c.del.leftover).toEqual([]);
    expect(c.del.steps.find((s) => s.completeness)?.completeness).toBe('PROVEN');
  });

  it('F07R KNOWN DEFECT: a commit whose response is lost is reported as a failed collection although the snapshot is stored; a failed lock release is reported as success', async () => {
    const a = await cell(WRITE.commit, 'after');
    expect(a.env.ok).toBe(false);
    expect(a.st.snapshots.length).toBe(a.prev.snapshots.length + 1);                // stored, yet the administrator was told it failed
    const b = await cell(WRITE.release, 'before');
    expect(b.env.ok).toBe(true);
    expect(b.st.lock).not.toBeNull();                                                // success reported, lock still held until the lease ends
    note('F07R', 'commitResponseLost', { ok: a.env.ok, snapshotStored: true });
    note('F07R', 'releaseFailed', { ok: b.env.ok, lockHeld: true });
  });

  it('F07: the orphan grows with every retry (deterministic commit failure): n retries leave n orphan chain entries and the verifier still reports the links valid', async () => {
    const w = newWorld(spec('f07-grow', { projects: 200, planted: { publicProjects: 20, anyLoggedIn: 60, directUser: 40 } }), { pool: unlimitedPool(), jira: fastJira });
    for (let i = 0; i < 6; i++) { await w.advance(61_000); expect((await collect(w, 'ui')).ok).toBe(false); }
    const st = stateOf(w);
    const { readChain, verifyChainLinks } = await import('../../src/governance/hashChain');
    const linkRun = await w.runUi(async () => verifyChainLinks(await readChain()));
    const links = linkRun.value as ReturnType<typeof verifyChainLinks>;
    note('F07', 'sixFailedRetries', { chainEntries: st.chain.length, orphans: orphans(st), snapshots: st.snapshots.length, linkVerdict: links });
    expect(st.chain.length).toBe(6);
    expect(orphans(st)).toBe(6);
    expect(st.snapshots.length).toBe(0);
    expect(links).toEqual({ verified: true, length: 6, failure: null });             // six chain entries for zero snapshots, and the verifier says VERIFIED
  });
});

// ======================================================================================================================================================
describe('F08 interrupted collection, recovery, duplicates', () => {
  it('F08: two simultaneous collections: exactly one runs, the other is refused as in progress, exactly one snapshot and one chain entry', async () => {
    const w = newWorld('small', { pool: unlimitedPool() });
    await warmUp();
    const [a, b] = await w.clock.run(() => Promise.all([w.runUi(() => review()), w.runUi(() => review())]));
    const outcomes = [envOf(a), envOf(b)].map((e: any) => (e.ok ? 'OK' : e.data?.reasonCode ?? e.error?.code));
    note('F08', 'simultaneous', { outcomes, snapshots: snapshotKeys(w).length, chain: chainEntries(w).length });
    expect(outcomes.sort()).toEqual(['OK', 'SCAN_IN_PROGRESS']);
    expect(snapshotKeys(w).length).toBe(1);
    expect(chainEntries(w).length).toBe(1);
  });

  it('F08: a collection killed after its commit (lock still held) is not repeated as a duplicate: the retry after the lease writes the next snapshot; no snapshot is lost or duplicated', async () => {
    const w = newWorld('small', { pool: unlimitedPool() });
    w.faults.killAfterWrite(4);
    const r = await runReview(w, 'ui');
    expect(r.status).toBe('KILLED_FAULT');
    expect(snapshotKeys(w).length).toBe(1);
    await w.advance(30_000);
    expect(envOf(await runReview(w, 'ui')).data.reasonCode).toBe('SCAN_IN_PROGRESS');
    await w.advance(100_000);
    expect((await collect(w, 'ui')).ok).toBe(true);
    const st = stateOf(w);
    expect(st.snapshots.length).toBe(2);
    expect(st.chain.map((c) => c.index)).toEqual([0, 1]);
    expect(st.chain.every((c) => c.snapshotExists)).toBe(true);
    note('F08', 'killAfterCommit', { snapshots: st.snapshots.length, chain: st.chain.length });
  });

  it('F08: deletion enumeration after a 25 s kill, orphan chain entries and an interrupted append: DELETED with completeness PROVEN, nothing left', async () => {
    const w = newWorld(spec('f08-del', { projects: 200, planted: { publicProjects: 20, anyLoggedIn: 60, directUser: 40 } }), { pool: unlimitedPool(), jira: fastJira });
    w.jira.setTenant(generateTenant(spec('f08-small', { projects: 30 })));
    expect((await collect(w, 'ui')).ok).toBe(true);
    w.jira.setTenant(generateTenant(spec('f08-big', { projects: 200, planted: { publicProjects: 20, anyLoggedIn: 60, directUser: 40 } })));
    for (let i = 0; i < 3; i++) { await w.advance(61_000); await collect(w, 'ui'); }          // three orphans
    w.faults.killAfterWrite(w.meter.writeOps().length + 3);                          // an append interrupted before its head is written
    await w.advance(61_000);
    await runReview(w, 'ui');
    const before = stateOf(w);
    await w.advance(125_000);                                                        // the killed run left its lock: wait out the lease
    const del = await deleteEverything(w);
    note('F08', 'deletion', { chainBefore: before.chain.length, orphans: before.chain.filter((c) => c.snapshotExists === false).length, snapshotsBefore: before.snapshots.length, steps: del.steps, leftover: del.leftover.length });
    expect(before.chain.filter((c) => c.snapshotExists === false).length).toBeGreaterThanOrEqual(3);
    expect(del.finalStatus).toBe('DELETED');
    expect(del.leftover).toEqual([]);
    expect(evidenceKeys(w)).toEqual([]);
  });
});

// ======================================================================================================================================================
describe('F09 lock lease (120 s) versus an invocation allowed 900 s (the planned scheduled or queue-driven design, not the shipped UI path)', () => {
  it('F09 MODEL PROJECTION: a collection that runs longer than the lease is joined by a second one; both commit, two snapshots for one intent', async () => {
    const w = newWorld('small', { pool: unlimitedPool(), jira: { latency: scaleLatency(STAGING_LATENCY, 100) } });   // one collection takes well over 120 virtual seconds
    await warmUp();
    const [a, b] = await w.clock.run(() => Promise.all([
      w.runAsync(() => review()),
      (async () => { await w.clock.sleep(125_000); return w.runAsync(() => review()); })(),
    ]));
    const st = stateOf(w);
    note('F09', 'overlap', { a: envOf(a)?.ok, b: envOf(b)?.ok, aElapsedS: Math.round(a.elapsedMs / 1000), snapshots: st.snapshots.length, chainIndexes: st.chain.map((c) => c.index) });
    expect(a.elapsedMs).toBeGreaterThan(120_000);
    expect(envOf(a).ok).toBe(true);
    expect(envOf(b).ok).toBe(true);
    expect(st.snapshots.length).toBe(2);                                             // duplicate collection: the lock did not exclude the second run
    expect(st.chain.map((c) => c.index)).toEqual([0, 1]);                            // the chain itself stays consistent (create-only index claims)
    expect(st.lock).toBeNull();                                                      // the first holder's release did not remove the second holder's lease
  });
});

// ======================================================================================================================================================
describe('F10 retention scan cost and the per-class matrix', () => {
  it('F10 MODEL PROJECTION: every successful collection reads every stored snapshot payload (purgeExpiredSnapshots queries the prefix with values): read volume grows with history x snapshot size', async () => {
    const w = newWorld(spec('f10', { projects: 100, planted: { publicProjects: 10, anyLoggedIn: 30, directUser: 20 } }), { pool: unlimitedPool(), jira: fastJira });
    const rows: Array<[number, number, number]> = [];
    for (let i = 1; i <= 20; i++) {
      await w.advance(61_000);
      const u0 = w.meter.kvs.readUnits, b0 = w.meter.kvs.bytesRead;
      expect((await collect(w, 'ui')).ok).toBe(true);
      if (i === 1 || i === 10 || i === 20) rows.push([i, w.meter.kvs.readUnits - u0, w.meter.kvs.bytesRead - b0]);
    }
    note('F10', 'readsPerCollection(runs, units, bytes)', rows);
    expect(rows[2][2]).toBeGreaterThan(rows[1][2] * 1.8);                            // reads grow with the number of stored snapshots
    expect(rows[2][2]).toBeGreaterThan(20 * 100_000);
    const perSnapshotUnits = (rows[2][1] - rows[0][1]) / 19;
    const at100 = Math.round(rows[0][1] + 99 * perSnapshotUnits);
    note('F10', 'projectedUnitsAt100StoredSnapshots', at100);
    expect(at100).toBeGreaterThan(1_000);                                            // out of 4,000 read units per minute per installation
  });

  it('MATRIX: each size class, three ways: UI 25 s with the real pool, async 900 s with the real pool, async 900 s with an unlimited pool', async () => {
    const rows: Array<Record<string, unknown>> = [];
    for (const cls of ['small', 'medium', 'large', 'xl'] as const) {
      for (const mode of [{ n: 'ui/realPool', kind: 'ui' as const, pool: () => new JiraQuotaPool(65_000) }, { n: 'async/realPool', kind: 'async' as const, pool: () => new JiraQuotaPool(65_000) }, { n: 'async/unlimitedPool', kind: 'async' as const, pool: unlimitedPool }]) {
        const w = newWorld(cls, { pool: mode.pool() });
        const t0 = performance.now();
        const { r, env, ok } = await collect(w, mode.kind);
        const snap = latestSnapshot(w);
        const exp = snap ? await w.runUi(() => exportPack(snap.snapshotId)) : null;
        rows.push({
          exportResponseBytes: exp ? exp.responseBytes : null,
          class: cls, mode: mode.n, invocation: r.status, virtualSeconds: Math.round(r.elapsedMs / 100) / 10, ok, errorCode: env?.error?.code ?? null, jiraCalls: w.meter.jira.calls, points: w.meter.jira.points, rejected429: w.meter.jira.rejected429,
          snapshots: snapshotKeys(w).length, chainEntries: chainEntries(w).length, orphanChain: stateOf(w).chain.filter((c) => c.snapshotExists === false).length, lockHeld: stateOf(w).lock !== null,
          largestStoredValueBytes: snap ? w.kvs.rawBytes(snap.snapshotId) : null, largestRejectedWriteBytes: w.meter.kvs.rejected > 0 ? (w.meter.writeOps().filter((o) => o.outcome === 'REJECTED').map((o) => o.bytes).sort((x, y) => y - x)[0] ?? null) : null,
          grants: snap?.accessGrants ? { status: snap.accessGrants.status, reason: snap.accessGrants.reason, evaluated: snap.accessGrants.projectsEvaluated } : null, coverage: snap?.collection?.coverage?.overall ?? null,
          usersComplete: snap?.collection?.usersComplete ?? null, projectsComplete: snap?.collection?.projectsComplete ?? null, realMs: Math.round(performance.now() - t0),
        });
      }
    }
    note('MATRIX', 'rows', rows);
    expect(rows.length).toBe(12);
    const get = (c: string, m: string) => rows.find((x) => x.class === c && x.mode === m) as any;
    expect(get('small', 'ui/realPool').ok).toBe(true);
    expect(get('medium', 'ui/realPool').ok).toBe(true);                              // within 25 s, but with the permission analysis not evaluated (F03)
    expect(get('large', 'ui/realPool').invocation).toBe('KILLED_TIMEOUT');
    expect(get('xl', 'ui/realPool').invocation).toBe('KILLED_TIMEOUT');
    expect(get('xl', 'async/unlimitedPool').ok).toBe(false);                          // refused at the 400th user page
    expect(get('large', 'async/unlimitedPool').ok).toBe(false);                       // inventory of ~2,940 projects does not fit one value (F01b)
    expect(get('large', 'async/unlimitedPool').orphanChain).toBe(1);
    expect(get('large', 'async/realPool').rejected429).toBeGreaterThan(0);
  });
});

// ======================================================================================================================================================
describe('the table of known limitations is complete', () => {
  it('every row of KNOWN_LIMITATIONS was observed by a test in this run', () => {
    const missing = KNOWN_LIMITATIONS.filter((k) => !seen.has(k.id)).map((k) => k.id);
    expect(missing).toEqual([]);
    expect(KNOWN_LIMITATIONS.filter((k) => k.label === 'HOSTED_OBSERVATION')).toEqual([]);   // no hosted observation exists for any of these (r43-r47 observed none of them)
  });
});
