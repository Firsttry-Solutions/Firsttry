/**
 * Lane 5 / capacity acceptance scenarios T1 to T10 (r64_capacity_economics_model.md section 3.1) run over the scale harness against the REAL shipped
 * collection, dashboard and export paths. SMALL and MEDIUM always; LARGE and XL only with FT_SCALE_FULL=1 so CI stays fast.
 *
 * EVIDENCE CLASS: REPRODUCED_IN_HARNESS. Virtual time, doubles that enforce documented limits (limits.mts says which are DOC and which ASSUMPTION), a
 * latency profile calibrated on ONE hosted staging collection. Nothing here is a hosted measurement. MODEL values (the capacity model's targets) and
 * MEASURED values (what the harness counted) are kept in separate fields of the JSON artifact.
 *
 * A target that the CURRENT architecture cannot meet is recorded as BLOCKED with its dependency; the target is never weakened (capacityTargets.mts).
 * The artifact is tests/support/scale/results/capacity_targets.json: with FT_WRITE_RESULTS=1 this file rewrites the entries for the classes it ran;
 * otherwise it asserts that the committed entries equal the fresh measurement (the harness is deterministic, so any difference is a real change).
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorld, generateTenant, JiraQuotaPool, KIB, limitProvenance, type World } from '../../../support/scale/index.mts';
import { resolverMock, runReview, review, exportPack, latestSnapshot, snapshotKeys, stateOf, warmUp, deleteEverything, dashboard } from '../../../support/scale/product.mts';
import {
  MODEL_TARGETS, timeFreeContentHash, artifactMismatches, adjustForVerifier, evaluateT1, evaluateT2, evaluateT3, evaluateT4, evaluateT5, evaluateT6, evaluateT7, evaluateT8, evaluateT9, evaluateT10,
  type ClassName, type CollectionMeasured, type Evaluation, type ExportMeasured, type RecoveryCell, type DuplicateMeasured, type LicenseMeasured,
} from '../../../support/assurance/capacityTargets.mts';
import { authorize, type AuthorizationInputs } from '../../../../src/domain/enterprise/assurance/authorize';
import { scheduledRunGate, chunkBoundaryGate, skippedUnlicensedLedgerEntry, type LicensingConfig } from '../../../../src/domain/enterprise/assurance/licensing';
import { RESOLVER_CLASSIFICATION } from '../../../../src/domain/enterprise/assurance/resolverClassification';
import { createGovernanceRecord, deriveRecordId } from '../../../../src/domain/enterprise/governanceRecord';
import { recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { NO_ACTOR, derivePseudonym } from '../../../../src/domain/enterprise/actorRef';
import { testHmac } from '../../../__mocks__/enterprise-fixtures';
import { buildPack } from '../../../../src/export/evidencePack';

const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../../../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/resolver', () => resolverMock());
process.env.FT_VERIFY_NO_MAIN = '1';
vi.setConfig({ testTimeout: 600_000, hookTimeout: 600_000 });

const APP = join(__dirname, '..', '..', '..', '..');
const RESULTS_FILE = join(APP, 'tests/support/scale/results/capacity_targets.json');
const FULL = process.env.FT_SCALE_FULL === '1';
const WRITE = process.env.FT_WRITE_RESULTS === '1';
const CLASSES: ClassName[] = FULL ? ['small', 'medium', 'large', 'xl'] : ['small', 'medium'];
const START = Date.UTC(2026, 11, 5, 10, 0, 0);
const DAY = 86_400_000;

const unlimitedPool = () => new JiraQuotaPool(1e12, 'global');
function newWorld(tenant: any, o: { startMs?: number; pool?: JiraQuotaPool } = {}): World {
  H.world = createWorld({ tenant, onTick: (ms) => vi.setSystemTime(ms), startMs: o.startMs ?? START, pool: o.pool ?? unlimitedPool() });
  return H.world;
}
const envOf = (r: { status: string; value?: any }) => (r.status === 'COMPLETED' ? r.value : null);
const round1 = (n: number) => Math.round(n * 10) / 10;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });

// ---- measurement ----------------------------------------------------------------------------------------------------------------------------------------
interface ClassMeasure {
  collection: CollectionMeasured & { snapshotId: string | null; calls: { meterTotal: number; recordedInSnapshot: number | null }; points: number; rejected429: number; writes: number; grantsStatus: string | null; grantsReason: string | null; asyncInvocationS: number; uiInvocationS: number; uiStatus: string };
  export: ExportMeasured;
  queue: { queueUsed: boolean; pushes: number };
  recovery: RecoveryCell[];
  duplicates: DuplicateMeasured[];
  license: LicenseMeasured;
  determinism: { fixtureDigestEqual: boolean; expectedFindingsEqual: boolean; canonicalHashEqualSameStart: boolean; canonicalHashEqualOtherStart: boolean; shippedCanonicalHashTimeIndependent: boolean };
}

async function measureCollection(cls: ClassName): Promise<{ m: ClassMeasure['collection']; clean: World }> {
  const ui = newWorld(cls);
  const rUi = await runReview(ui, 'ui');
  const w = newWorld(cls);
  const r = await runReview(w, 'async');
  const env = envOf(r);
  const snap = latestSnapshot(w);
  const keys = snapshotKeys(w);
  const m = {
    completed: env?.ok === true && snap !== null,
    coverageOverall: (snap?.collection?.coverage?.overall ?? null) as string | null,
    invocationStatus: r.status,
    longestInvocationS: round1(r.elapsedMs / 1000),
    jiraCalls: w.meter.jira.calls,
    largestValueBytes: w.meter.kvs.largestValueBytes,
    rejectedWrites: w.meter.kvs.rejected,
    // Each rejected write is named (operation, key as stored, error code), never just counted
    rejectedWriteDetail: w.meter.writeOps().filter((o) => o.outcome === 'REJECTED').map((o) => ({ op: o.op, keys: o.keys.slice(0, 3), bytes: o.bytes, code: o.error ?? null })),
    storedBytesPerCollection: keys.length > 0 ? (w.kvs.rawBytes(keys[0]) ?? 0) : 0,
    snapshotId: snap?.snapshotId ?? null,
    calls: { meterTotal: w.meter.jira.calls, recordedInSnapshot: snap?.collection?.jiraCalls ?? null },
    points: w.meter.jira.points,
    rejected429: w.meter.jira.rejected429,
    writes: w.meter.kvs.writes,
    grantsStatus: snap?.accessGrants?.status ?? null,
    grantsReason: snap?.accessGrants?.reason ?? null,
    asyncInvocationS: round1(r.elapsedMs / 1000),
    uiInvocationS: round1(rUi.elapsedMs / 1000),
    uiStatus: rUi.status,
  };
  return { m, clean: w };
}

async function measureExport(w: World, snapshotId: string | null): Promise<ExportMeasured> {
  if (!snapshotId) return { status: 'NO_SNAPSHOT', elapsedS: 0, responseBytes: null, packBytes: null, verifierBytes: 0, oneByteChangeFails: false, verifierFormats: { '2': 'NOT_EXERCISED', '3': 'NOT_EXERCISED', '4': 'NOT_EXERCISED', '5': 'NOT_AVAILABLE' } };
  const x = await w.runUi(() => exportPack(snapshotId));
  const snap = latestSnapshot(w);
  const mod: any = await import('../../../../tools/verify_evidence_pack.mjs');
  const pack = buildPack(snap, { generatedAtUtc: '2026-12-05T00:00:00.000Z', appVersion: 'capacity-test', buildSha: 'capacity' });
  const fx = (n: string) => readFileSync(join(APP, 'tests/fixtures/legacy_compat', n));
  const flipped = Buffer.from(pack.zip);
  flipped[Math.floor(flipped.length / 2)] ^= 0x01;
  return {
    status: x.status, elapsedS: round1(x.elapsedMs / 1000), responseBytes: x.responseBytes, packBytes: pack.zip.length, verifierBytes: readFileSync(join(APP, 'tools/verify_evidence_pack.mjs')).length,
    oneByteChangeFails: mod.verifyPack(flipped).ok === false,
    verifierFormats: {
      '2': mod.verifyPack(fx('legacy_pack_v2_e6136424.zip')).ok ? 'VERIFIED' : 'NOT_EXERCISED',
      '3': mod.verifyPack(fx('legacy_pack_v3_4628a279.zip')).ok ? 'VERIFIED' : 'NOT_EXERCISED',
      '4': mod.verifyPack(pack.zip).ok ? 'VERIFIED' : 'NOT_EXERCISED',
      '5': 'NOT_AVAILABLE',
    },
  };
}

async function measureRecovery(cls: ClassName, cleanHash: string | null): Promise<RecoveryCell[]> {
  const cells: RecoveryCell[] = [];
  for (let k = 1; k <= 5; k++) {
    const w = newWorld(cls);
    w.faults.killAfterWrite(k);
    await runReview(w, 'async');
    await w.advance(125_000);                                   // past the 120 s lease
    const second = await runReview(w, 'async');
    const st = stateOf(w);
    const snap = latestSnapshot(w);
    cells.push({
      writeIndex: k, mode: 'kill-after-write', snapshotsAfterRecovery: st.snapshots.length, orphanChainEntries: st.chain.filter((c) => c.snapshotExists === false).length,
      canonicalHashEqualsClean: snap !== null && cleanHash !== null && timeFreeContentHash(snap) === cleanHash, recovered: envOf(second)?.ok === true,
    });
  }
  return cells;
}

async function measureDuplicates(cls: ClassName, cleanCalls: number): Promise<DuplicateMeasured[]> {
  const rows: DuplicateMeasured[] = [];
  for (const n of [2, 5, 20]) {
    const w = newWorld(cls);
    await warmUp();
    await w.clock.run(() => Promise.all(Array.from({ length: n }, () => w.runAsync(() => review()))));
    const adminChecks = n - 1;                                  // every refused duplicate still makes its administrator check
    rows.push({
      deliveries: n, snapshots: snapshotKeys(w).length, jiraCallsAboveOneRun: Math.max(0, w.meter.jira.calls - cleanCalls - adminChecks),
      duplicateLedgerEntries: w.kvs.rawKeys('').filter((k) => /skipped_duplicate/i.test(k) || /SKIPPED_DUPLICATE/.test(JSON.stringify(w.kvs.rawGet(k) ?? ''))).length,
    });
  }
  return rows;
}

async function measureLicense(): Promise<LicenseMeasured> {
  const w = newWorld('small', { startMs: Date.UTC(2026, 11, 6, 0, 0, 0) });          // midnight UTC: 72 hourly pumps are exactly three UTC days
  const cfg: LicensingConfig = { lapseGraceMs: 0, transitionNoticeMs: 0 };
  const SITE = '11111111-2222-3333-4444-555555555555';
  // 1. three days of hourly pumps on an unlicensed install: zero Jira calls, one ledger write per day
  let ledgerBytes = 0;
  const writesBefore = w.meter.kvs.writes;
  for (let h = 0; h < 72; h++) {
    const now = w.clock.now();
    const g = scheduledRunGate({ serverContext: { license: undefined }, nowMs: now, observation: null, config: cfg, freshness: 'FRESH' });
    if (!g.run) {
      const entry = skippedUnlicensedLedgerEntry(now);
      const rec = createGovernanceRecord({ kind: entry.kind, idempotencyKey: entry.idempotencyKey, createdAtUtc: new Date(now).toISOString(), actor: NO_ACTOR, payload: entry.payload });
      if (!rec.ok) throw new Error('ledger record invalid');
      const key = recordKey('SCHEDULE_RUN', rec.value.recordId);
      ledgerBytes = Math.max(ledgerBytes, Buffer.byteLength(JSON.stringify(rec.value), 'utf8'));
      await w.clock.run(async () => { if ((await w.kvs.kvs.get(key)) === undefined) await w.kvs.kvs.set(key, rec.value); });
    }
    await w.advance(3_600_000);
  }
  const writesPerDay = (w.meter.kvs.writes - writesBefore) / 3;
  // 2. a license that flips inactive after chunk 3 of a 10-chunk run
  let licensed = true;
  let chunksRun = 0; let chunksAfterFlip = 0; let state = 'CONTINUE';
  for (let c = 0; c < 10; c++) {
    const g = chunkBoundaryGate({ serverContext: { license: licensed ? { active: true } : { active: false } }, nowMs: w.clock.now(), observation: null, config: cfg, freshness: 'FRESH' });
    if (!g.continue) { state = g.runState; break; }
    chunksRun++; if (!licensed) chunksAfterFlip++;
    if (c === 2) licensed = false;
  }
  // 3. decisions
  const admin = (license: unknown, dec: 'GRANTED' | 'DENIED'): AuthorizationInputs => ({ actor: derivePseudonym('admin-account-1', testHmac()), installation: { contextInstallation: SITE, resourceInstallation: null }, permissions: { administrator: async () => dec }, roleSlots: [], license, nowMs: w.clock.now(), policy: { roleDelegationEnabled: false }, separation: null });
  const paid = await authorize('REVIEW', admin(undefined, 'GRANTED'));
  const free = await Promise.all((['VIEW_EVIDENCE', 'COLLECT', 'EXPORT_EVIDENCE', 'DELETE_EVIDENCE'] as const).map((c) => authorize(c, admin(undefined, 'GRANTED'))));
  const nonAdmin = await authorize('REVIEW', admin(undefined, 'DENIED'));
  return {
    unlicensedJiraCalls: w.meter.jira.calls, unlicensedKvsWritesPerDay: writesPerDay, ledgerEntryBytes: ledgerBytes,
    paidResolverResult: paid.allow ? 'ALLOWED' : paid.reason, freeFloorWorksWhenUnlicensed: free.every((d) => d.allow),
    midRunExtraChunks: chunksAfterFlip, midRunState: state, nonAdminForbiddenBeforeLicense: !nonAdmin.allow && nonAdmin.reason === 'NOT_ADMINISTRATOR',
  };
}

async function measureDeterminism(cls: ClassName, cleanHash: string | null): Promise<ClassMeasure['determinism']> {
  const a = generateTenant(cls), b = generateTenant(cls);
  const same = newWorld(cls, { startMs: START });
  await runReview(same, 'async');
  const other = newWorld(cls, { startMs: START + 7 * DAY });
  await runReview(other, 'async');
  const h = (w: World) => { const s = latestSnapshot(w); return s ? timeFreeContentHash(s) : null; };
  const shipped = (w: World) => latestSnapshot(w)?.canonicalHash ?? null;
  return {
    fixtureDigestEqual: a.fixtureDigest() === b.fixtureDigest(), expectedFindingsEqual: JSON.stringify(a.expected) === JSON.stringify(b.expected),
    canonicalHashEqualSameStart: cleanHash !== null && h(same) === cleanHash, canonicalHashEqualOtherStart: cleanHash !== null && h(other) === cleanHash,
    shippedCanonicalHashTimeIndependent: shipped(same) !== null && shipped(same) === shipped(other),
  };
}

const MEASURES: Partial<Record<ClassName, ClassMeasure>> = {};
const EVALS: Partial<Record<ClassName, Record<string, Evaluation>>> = {};

async function runClass(cls: ClassName): Promise<void> {
  await warmUp();
  const { m, clean } = await measureCollection(cls);
  const cleanSnap = latestSnapshot(clean);
  const cleanHash = cleanSnap ? timeFreeContentHash(cleanSnap) : null;
  const exp = await measureExport(clean, m.snapshotId);
  const queue = { queueUsed: clean.meter.queue.pushes > 0, pushes: clean.meter.queue.pushes };
  const small = cls === 'small' || cls === 'medium' || FULL;                // recovery and duplicate cells are collections too: kept to the fast classes by default
  const recovery = small ? await measureRecovery(cls, cleanHash) : [];
  const duplicates = small ? await measureDuplicates(cls, m.calls.meterTotal) : [];
  const license = await measureLicense();
  const determinism = await measureDeterminism(cls, cleanHash);
  MEASURES[cls] = { collection: m, export: exp, queue, recovery, duplicates, license, determinism };
  const wired = RESOLVER_CLASSIFICATION.some((r) => r.classification === 'ADMIN_LICENSED') && /scheduledTrigger/.test(readFileSync(join(APP, 'manifest.yml'), 'utf8'));
  EVALS[cls] = {
    T1: evaluateT1(cls, m), T2: evaluateT2(cls, m), T3: evaluateT3(cls, m), T4: evaluateT4(cls, exp), T5: evaluateT5(cls, { queueUsed: queue.queueUsed, eventsPerCollection: queue.queueUsed ? queue.pushes : null }),
    T6: evaluateT6(recovery), T7: evaluateT7(duplicates), T8: evaluateT8(license, wired), T9: evaluateT9(),
    T10: evaluateT10({ fixtureDigestEqual: determinism.fixtureDigestEqual, expectedFindingsEqual: determinism.expectedFindingsEqual, canonicalHashEqual: determinism.canonicalHashEqualSameStart && determinism.canonicalHashEqualOtherStart }),
  };
}

const artifactEntry = (cls: ClassName) => ({
  class: cls,
  evidenceClass: 'REPRODUCED_IN_HARNESS',
  model: MODEL_TARGETS[cls],
  measured: MEASURES[cls],
  evaluation: Object.fromEntries(Object.entries(EVALS[cls]!).map(([t, e]) => [t, { status: e.status, blockedBy: e.blockedBy, failingChecks: e.checks.filter((c) => !c.ok).map((c) => ({ name: c.name, limit: c.limit, measured: c.measured })), passingChecks: e.checks.filter((c) => c.ok).length }])),
});

afterAll(() => {
  if (!WRITE) return;
  const prev = existsSync(RESULTS_FILE) ? JSON.parse(readFileSync(RESULTS_FILE, 'utf8')) : { classes: {} };
  const classes = { ...prev.classes };
  for (const c of CLASSES) if (EVALS[c]) classes[c] = artifactEntry(c);
  const limits = limitProvenance().filter((l) => ['uiInvocationMs', 'asyncInvocationMs', 'kvsValueBytes', 'frontendResponseBytes', 'jiraPointsPerHourGlobal', 'kvsLatencyMs'].includes(l.name)).map((l) => ({ name: l.name, value: l.value, source: l.source }));
  writeFileSync(RESULTS_FILE, JSON.stringify({
    schema: 'ft.capacity-targets-results@1',
    evidenceClass: 'REPRODUCED_IN_HARNESS (deterministic simulation of documented platform limits; NOT a hosted measurement)',
    source: 'tests/domain/enterprise/assurance/capacityTargets.test.ts over tests/support/scale (the real shipped collection, dashboard and export code paths)',
    model: 'r64_capacity_economics_model.md section 3.1 (targets are MODEL values; "model" fields below are copied from it, "measured" fields are harness counts)',
    byteFigures: 'stored and transferred byte figures depend on the length of the generated build identity (src/build/backend_build.ts); the comparison test allows max(64 bytes, 0.2%) on byte figures only',
    pool: 'unlimited Jira points pool: isolates the platform limits from the shared-pool question (r64 safety assessment F06P)',
    limits,
    classes,
  }, null, 2) + '\n');
});

// ---- scenarios -----------------------------------------------------------------------------------------------------------------------------------------
describe.each(CLASSES)('capacity targets T1 to T10: %s', (cls) => {
  beforeEach(async () => { if (!MEASURES[cls]) await runClass(cls); });

  it('T1 collection duration', () => {
    const e = EVALS[cls]!.T1, m = MEASURES[cls]!.collection;
    if (cls === 'small') { expect(e.status).toBe('PASS'); expect(m.completed).toBe(true); }
    else expect(e.status).toBe('BLOCKED');
    if (e.status === 'BLOCKED') expect(e.blockedBy).toMatch(/^BLOCKED\(depends on Lane 1\/2/);
    expect(m.longestInvocationS).toBeLessThanOrEqual(900);                           // never above the async limit: a run beyond it is killed and recorded as such
  });
  it('T2 API calls', () => {
    const e = EVALS[cls]!.T2, m = MEASURES[cls]!.collection;
    expect(e.status === 'PASS' || e.blockedBy !== null).toBe(true);
    expect(m.jiraCalls).toBeGreaterThan(0);
    if (e.status === 'PASS') expect(m.jiraCalls).toBe(MODEL_TARGETS[cls].jiraCalls);
  });
  it('T3 storage', () => {
    const e = EVALS[cls]!.T3, m = MEASURES[cls]!.collection;
    expect(e.status === 'PASS' || e.blockedBy !== null).toBe(true);
    expect(m.largestValueBytes).toBeLessThanOrEqual(240 * KIB);                       // the double would have rejected anything larger (rejectedWrites counts it)
  });
  it('T4 export', () => {
    const e = EVALS[cls]!.T4, x = MEASURES[cls]!.export;
    expect(['PASS', 'BLOCKED']).toContain(e.status);
    expect(x.verifierFormats['5']).toBe('NOT_AVAILABLE');                             // pack format 5 does not exist yet: the target cannot pass today
    expect(e.status).toBe('BLOCKED');
    if (cls === 'small') { expect(x.verifierFormats['4']).toBe('VERIFIED'); expect(x.verifierFormats['2']).toBe('VERIFIED'); expect(x.verifierFormats['3']).toBe('VERIFIED'); expect(x.oneByteChangeFails).toBe(true); }
  });
  it('T5 queue processing', () => {
    const e = EVALS[cls]!.T5;
    expect(MEASURES[cls]!.queue.queueUsed).toBe(false);                               // the shipped collector pushes no queue event
    expect(e.status).toBe('BLOCKED');
    expect(e.blockedBy).toMatch(/Lane 2/);
  });
  it('T6 failure recovery at every write boundary', () => {
    const e = EVALS[cls]!.T6, cells = MEASURES[cls]!.recovery;
    expect(cells.map((c) => c.writeIndex)).toEqual([1, 2, 3, 4, 5]);
    expect(e.status).toBe('BLOCKED');                                                 // orphan chain entries and a second snapshot at some boundary (F07, F08)
    expect(cells.every((c) => c.recovered)).toBe(MEASURES[cls]!.collection.completed);   // the product recovers after the lease whenever the class can be collected at all (LARGE and XL cannot: F01b, F04)
  });
  it('T7 duplicate execution', () => {
    const e = EVALS[cls]!.T7, rows = MEASURES[cls]!.duplicates;
    expect(rows.map((r) => r.deliveries)).toEqual([2, 5, 20]);
    const expectSnapshots = MEASURES[cls]!.collection.completed ? 1 : 0;              // a class that cannot be collected stores nothing, once or 20 times
    for (const r of rows) { expect(r.snapshots).toBe(expectSnapshots); expect(r.jiraCallsAboveOneRun).toBe(0); }   // the lock makes concurrent duplicates safe: measured
    expect(e.status).toBe('BLOCKED');                                                 // no SKIPPED_DUPLICATE ledger entries exist
    expect(rows.every((r) => r.duplicateLedgerEntries === 0)).toBe(true);
  });
  it('T8 licence enforcement: the pure gates behave; the product does not yet use them', () => {
    const l = MEASURES[cls]!.license, e = EVALS[cls]!.T8;
    expect(l.unlicensedJiraCalls).toBe(0);
    expect(l.unlicensedKvsWritesPerDay).toBe(1);
    expect(l.paidResolverResult).toBe('LICENSE_REQUIRED');
    expect(l.freeFloorWorksWhenUnlicensed).toBe(true);
    expect(l.midRunState).toBe('ABORTED_LICENSE');
    expect(l.midRunExtraChunks).toBe(0);
    expect(l.nonAdminForbiddenBeforeLicense).toBe(true);
    expect(e.status).toBe('BLOCKED');
  });
  it('T9 memory is UNVERIFIED (no memory meter in the harness)', () => { expect(EVALS[cls]!.T9.status).toBe('UNVERIFIED'); });
  it('T10 determinism', () => {
    const d = MEASURES[cls]!.determinism;
    expect(d.fixtureDigestEqual).toBe(true);
    expect(d.expectedFindingsEqual).toBe(true);
    const collectable = MEASURES[cls]!.collection.completed;
    expect(d.canonicalHashEqualSameStart).toBe(collectable);
    expect(d.canonicalHashEqualOtherStart).toBe(collectable);                        // with every collection-time field removed the content is identical a week later
    expect(d.shippedCanonicalHashTimeIndependent).toBe(false);                       // FINDING: the shipped canonicalHash covers buildUtc and collectedAtUtc (false also when nothing is stored)
    expect(EVALS[cls]!.T10.status).toBe(collectable ? 'PASS' : 'BLOCKED');
  });
  it('the committed artifact equals the fresh measurement for this class (or is being rewritten)', () => {
    if (WRITE) return;
    expect(existsSync(RESULTS_FILE)).toBe(true);
    const committed = JSON.parse(readFileSync(RESULTS_FILE, 'utf8'));
    const fresh = JSON.parse(JSON.stringify(artifactEntry(cls)));
    const cv = committed.classes[cls].measured.export.verifierBytes, fv = fresh.measured.export.verifierBytes;
    expect(artifactMismatches(cv > 0 ? adjustForVerifier(committed.classes[cls], cv, fv) : committed.classes[cls], fresh)).toEqual([]);
  });
});

describe('artifact comparison tolerates only build-identity byte noise', () => {
  const base = { measured: { collection: { jiraCalls: 202, storedBytesPerCollection: 49159, longestInvocationS: 5.6 } }, evaluation: { T3: { failingChecks: [{ name: 'stored bytes per collection within the target', limit: 32000, measured: 49159 }] , status: 'BLOCKED' } } };
  const clone = () => JSON.parse(JSON.stringify(base));
  it('a few bytes of difference in a byte figure (the build SHA length) is accepted', () => {
    const f = clone(); f.measured.collection.storedBytesPerCollection = 49162; f.evaluation.T3.failingChecks[0].measured = 49162;
    expect(artifactMismatches(base, f)).toEqual([]);
  });
  it('a real change is not: calls, seconds, status, a check name, a byte figure beyond the tolerance', () => {
    for (const mutate of [
      (f: any) => { f.measured.collection.jiraCalls = 203; }, (f: any) => { f.measured.collection.longestInvocationS = 5.7; }, (f: any) => { f.evaluation.T3.status = 'PASS'; },
      (f: any) => { f.evaluation.T3.failingChecks[0].name = 'other'; }, (f: any) => { f.measured.collection.storedBytesPerCollection = 49159 + 200; }, (f: any) => { f.evaluation.T3.failingChecks.pop(); },
      (f: any) => { f.measured.extra = 1; },
    ]) { const f = clone(); mutate(f); expect(artifactMismatches(base, f).length).toBeGreaterThan(0); }
  });
});

describe('verifier-size adjustment', () => {
  const e = { measured: { export: { packBytes: 151_320, responseBytes: 202_709, verifierBytes: 17_331 } }, evaluation: { T4: { failingChecks: [{ name: 'single pack within the target', limit: 75_400, measured: 151_320 }] } } };
  it('moves only the pack and response figures, by the verifier delta', () => {
    const a: any = adjustForVerifier(e, 17_331, 34_869);
    expect(a.measured.export).toEqual({ packBytes: 168_858, responseBytes: 226_093, verifierBytes: 34_869 });   // measured at integration: 168,852 and 226,082 (the bundled source differs from the tool file by a few bytes: inside the byte tolerance)
    expect(a.evaluation.T4.failingChecks[0].measured).toBe(168_858);
    expect(artifactMismatches(a, { ...a, measured: { export: { ...a.measured.export, packBytes: 168_858 + 500 } } }).length).toBeGreaterThan(0);
  });
});

describe('evaluators never weaken a target', () => {
  const good: CollectionMeasured = { completed: true, coverageOverall: 'PARTIAL', invocationStatus: 'COMPLETED', longestInvocationS: 5, jiraCalls: 206, largestValueBytes: 10_000, rejectedWrites: 0, storedBytesPerCollection: 20_000 };
  it('the model targets are the r64 table values', () => {
    expect(MODEL_TARGETS.small).toMatchObject({ jiraCalls: 206, wallP95S: 39, longestInvocationS: 20 });
    expect(MODEL_TARGETS.medium).toMatchObject({ jiraCalls: 2_835, wallP95S: 128 });
    expect(MODEL_TARGETS.large.jiraCalls).toBe(31_323);
    expect(MODEL_TARGETS.xl.jiraCalls).toBe(131_403);
  });
  it('a class that stores nothing does not pass the storage target', () => {
    expect(evaluateT3('xl', { ...good, storedBytesPerCollection: 0, largestValueBytes: 0 }).status).toBe('BLOCKED');
  });
  it('a measurement that meets every check passes', () => {
    expect(evaluateT1('small', good).status).toBe('PASS');
    expect(evaluateT2('small', good).status).toBe('PASS');
    expect(evaluateT3('small', good).status).toBe('PASS');
  });
  it('one failing check is BLOCKED, never PASS, and names the failing check', () => {
    for (const [patch, fn] of [
      [{ longestInvocationS: 20.1 }, evaluateT1], [{ coverageOverall: 'FAILED' }, evaluateT1], [{ coverageOverall: 'UNKNOWN' }, evaluateT1], [{ completed: false }, evaluateT1], [{ invocationStatus: 'KILLED_TIMEOUT' }, evaluateT1],
      [{ jiraCalls: 207 }, evaluateT2], [{ jiraCalls: 205 }, evaluateT2],
      [{ largestValueBytes: 200 * KIB + 1 }, evaluateT3], [{ rejectedWrites: 1 }, evaluateT3], [{ storedBytesPerCollection: 32_001 }, evaluateT3],
    ] as const) {
      const e = (fn as any)('small', { ...good, ...patch }) as Evaluation;
      expect(e.status).toBe('BLOCKED');
      expect(e.checks.some((c) => !c.ok)).toBe(true);
      expect(e.blockedBy).toMatch(/^BLOCKED\(/);
    }
  });
  it('no evaluator returns PASS with an empty check list, and T9 is never PASS', () => {
    expect(evaluateT6([]).status).toBe('BLOCKED');
    expect(evaluateT7([]).status).toBe('BLOCKED');
    expect(evaluateT9().status).toBe('UNVERIFIED');
  });
  it('T6 and T7 fail on any single bad cell', () => {
    const ok: RecoveryCell = { writeIndex: 1, mode: 'kill-after-write', snapshotsAfterRecovery: 1, orphanChainEntries: 0, canonicalHashEqualsClean: true, recovered: true };
    expect(evaluateT6([ok]).status).toBe('PASS');
    for (const bad of [{ orphanChainEntries: 1 }, { snapshotsAfterRecovery: 2 }, { canonicalHashEqualsClean: false }, { recovered: false }]) expect(evaluateT6([ok, { ...ok, writeIndex: 2, ...bad }]).status).toBe('BLOCKED');
    const row: DuplicateMeasured = { deliveries: 5, snapshots: 1, jiraCallsAboveOneRun: 0, duplicateLedgerEntries: 4 };
    expect(evaluateT7([row]).status).toBe('PASS');
    for (const bad of [{ snapshots: 2 }, { jiraCallsAboveOneRun: 1 }, { duplicateLedgerEntries: 0 }]) expect(evaluateT7([{ ...row, ...bad }]).status).toBe('BLOCKED');
  });
  it('T8 is BLOCKED while the gates are not wired into the product, even when every behaviour passes', () => {
    const l: LicenseMeasured = { unlicensedJiraCalls: 0, unlicensedKvsWritesPerDay: 1, ledgerEntryBytes: 250, paidResolverResult: 'LICENSE_REQUIRED', freeFloorWorksWhenUnlicensed: true, midRunExtraChunks: 0, midRunState: 'ABORTED_LICENSE', nonAdminForbiddenBeforeLicense: true };
    expect(evaluateT8(l, false).status).toBe('BLOCKED');
    expect(evaluateT8(l, true).status).toBe('PASS');
    expect(evaluateT8({ ...l, ledgerEntryBytes: 301 }, true).status).toBe('BLOCKED');
  });
});

describe('the data-lifecycle cleanup still works after a measured run (deletion is part of the free floor)', () => {
  it('small: collect, then delete everything: DELETED with no evidence key left', async () => {
    const w = newWorld('small');
    await warmUp();
    expect(envOf(await runReview(w, 'ui'))?.ok).toBe(true);
    const del = await deleteEverything(w);
    expect(del.finalStatus).toBe('DELETED');
    expect(del.leftover).toEqual([]);
    expect(await w.runUi(() => dashboard())).toBeTruthy();
  });
});
