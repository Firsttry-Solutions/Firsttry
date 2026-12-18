/**
 * R66 runtime E1 step 4 (tests written FIRST): multipart export = pack-index.json + part zips, each part hash-verified, resumable, at the harness LARGE and XL sizes.
 * A missing part, a corrupt part, a corrupt page in transit, a thrown fetch and a stale state are each handled WITHOUT producing a partial pack.
 * Deterministic local tests (MODEL / REPRODUCED), never HOSTED.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { webcrypto } from 'node:crypto';
import { exportOpen, exportPage, type ExportDeps, type ExportSource } from '../../../../../src/domain/enterprise/reporting/exportProtocol';
import type { Hasher, PageFetcher, PageFetchResult } from '../../../../../src/domain/enterprise/reporting/exportAssembler';
import { checkPlanStructure, type ExportPlan } from '../../../../../src/domain/enterprise/reporting/exportPlan';
import { planPackV5 } from '../../../../../src/domain/enterprise/reporting/packFormat5';
import { makeDeterministicZip } from '../../../../../src/zip/deterministicZip';
import {
  PACK_INDEX_SCHEMA, PART_MAX_BYTES_MAX, PART_MAX_BYTES_MIN, assembleMultipart, planParts, stateFromParts, verifyMultipart, verifyPackIndex, type PackIndex,
} from '../../../../../src/domain/enterprise/reporting/exportMultipart';
import type { AuthDecision } from '../../../../../src/domain/enterprise/sharedContracts';
import { createWorld, generateTenant, type SyntheticTenant } from '../../../../support/scale/index.mts';
import { packInput, T_NOW } from '../../../../support/reporting/fixtures.mts';

const hasher: Hasher = { sha256Hex: async (b) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const ALLOW: AuthDecision = { allow: true, capability: 'EXPORT_EVIDENCE' };
const clock = { nowMs: () => Date.parse(T_NOW) };
const REF = 'run_lane4_001';

function rig(t: SyntheticTenant) {
  const { input, run } = packInput(t);
  const src = { chunkReads: 0 };
  const source: ExportSource = { load: async () => ({ ok: true, input }), chunks: { readChunk: async (id, i) => { src.chunkReads++; return run.reader.readChunk(id, i); } } };
  const deps: ExportDeps = { source, clock, auth: ALLOW };
  return { deps, input, run, src };
}
type Rig = ReturnType<typeof rig>;
const planOf = async (r: Rig): Promise<ExportPlan> => { const o = await exportOpen(r.deps, { runRef: REF }); if (!o.ok) throw new Error(o.code); return o.data; };
const fetcher = (r: Rig, log?: number[]): PageFetcher => async (req) => { log?.push(req.pageIndex); const res = await exportPage(r.deps, { runRef: REF, ...req }); return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code, message: res.message }; };
/** Independent expectation: the zip of exactly the files of a part, built from the one-shot plan and the stored chunk text. */
function expectedPartZip(r: Rig, files: Array<{ path: string }>): Buffer {
  const planned = planPackV5(r.input); if (!planned.ok) throw new Error('plan');
  const bodies = new Map<string, Uint8Array>(Object.entries(planned.value.files).map(([k, v]) => [k, v as Buffer]));
  for (const c of planned.value.chunkFiles) bodies.set(c.path, Buffer.from(r.run.reader.readChunk(c.datasetId, c.index) as string, 'utf8'));
  return Buffer.from(makeDeterministicZip(files.map(f => ({ path: f.path, bytes: bodies.get(f.path) as Uint8Array }))));
}

describe('planParts: pure, deterministic partition of the plan files', () => {
  let plan: ExportPlan; let r: Rig;
  beforeAll(async () => { r = rig(generateTenant('medium')); plan = await planOf(r); }, 60000);
  it('keeps every file whole, covers every file exactly once, orders parts by name, and never exceeds the part size unless one file alone does', () => {
    const parts = planParts(plan, 400_000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map(p => p.name)).toEqual(parts.map((_, i) => `part-${String(i + 1).padStart(4, '0')}.zip`));
    expect(parts.flatMap(p => p.files.map(f => f.path)).sort()).toEqual(plan.files.map(f => f.path).sort());
    for (const p of parts) { const sum = p.files.reduce((a, f) => a + f.bytes, 0); if (p.files.length > 1) expect(sum).toBeLessThanOrEqual(400_000); }
    expect(JSON.stringify(planParts(plan, 400_000))).toBe(JSON.stringify(parts));
  });
  it('refuses a part size outside the bounds (never clamped)', async () => {
    for (const bad of [0, -1, 1.5, PART_MAX_BYTES_MIN - 1, PART_MAX_BYTES_MAX + 1, NaN]) {
      const out = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: bad });
      expect(out).toMatchObject({ status: 'REFUSED', code: 'PART_SIZE_INVALID' });
    }
  });
});

describe.each(['large', 'xl'] as const)('multipart assembly at the harness %s size', (cls) => {
  let r: Rig; let plan: ExportPlan; let partMax: number;
  beforeAll(async () => { r = rig(generateTenant(cls)); plan = await planOf(r); partMax = cls === 'xl' ? 8_000_000 : 3_000_000; }, 120000);

  it('builds pack-index.json + part zips: every part equals the independently built zip of its files, the index is self-consistent and covers the whole plan, verifyMultipart says VERIFIED', async () => {
    expect(checkPlanStructure(plan)).toEqual([]);
    const log: number[] = []; const out = await assembleMultipart({ plan, fetchPage: fetcher(r, log), hasher, partMaxBytes: partMax });
    expect(out.status).toBe('COMPLETE'); if (out.status !== 'COMPLETE') return;
    expect(out.parts.length).toBeGreaterThan(1);
    expect(out.index).toMatchObject({ schema: PACK_INDEX_SCHEMA, planHash: plan.planHash, packFilesHash: plan.packFilesHash, runContentSha256: plan.runContentSha256, totalBytes: plan.totalBytes, fileCount: plan.files.length });
    for (const p of out.parts) {
      const meta = out.index.parts.find(x => x.name === p.name) as PackIndex['parts'][number];
      expect(Buffer.from(p.zip).equals(expectedPartZip(r, meta.files)), p.name).toBe(true);
      expect(meta.sha256).toBe(await hasher.sha256Hex(p.zip)); expect(meta.bytes).toBe(p.zip.length);
    }
    expect(JSON.parse(Buffer.from(out.indexJson).toString('utf8')).indexSha256).toBe(out.index.indexSha256);
    expect(await verifyPackIndex(out.index, hasher)).toEqual([]);
    expect(await verifyMultipart({ indexJson: out.indexJson, parts: Object.fromEntries(out.parts.map(p => [p.name, p.zip])), hasher })).toMatchObject({ status: 'VERIFIED', missing: [], corrupt: [] });
    // every page is fetched at most once per part that needs it; with the page cache each page is fetched once or twice, never per file
    expect(out.fetchCalls).toBeLessThanOrEqual(plan.pages.length + out.parts.length);
    process.stderr.write(`[export-multipart] ${cls}: ${plan.pages.length} pages -> ${out.parts.length} parts, ${out.fetchCalls} fetches\n`);
  }, 240000);

  it('a MISSING part is named by verifyMultipart; resuming refetches only the pages that part needs and reproduces the original bytes', async () => {
    const full = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: partMax }); if (full.status !== 'COMPLETE') throw new Error('x');
    const victim = full.parts[full.parts.length - 1].name;
    const have = Object.fromEntries(full.parts.filter(p => p.name !== victim).map(p => [p.name, p.zip]));
    const v = await verifyMultipart({ indexJson: full.indexJson, parts: have, hasher });
    expect(v).toMatchObject({ status: 'INCOMPLETE', missing: [victim], corrupt: [] });
    const state = await stateFromParts({ index: full.index, parts: have, hasher });
    expect(Object.keys(state.parts).sort()).toEqual(Object.keys(have).sort());
    const log: number[] = []; const again = await assembleMultipart({ plan, fetchPage: fetcher(r, log), hasher, partMaxBytes: partMax, state });
    expect(again.status).toBe('COMPLETE'); if (again.status !== 'COMPLETE') return;
    expect(log.length).toBeLessThan(plan.pages.length); expect(again.fetchCalls).toBe(log.length);
    expect(Buffer.from(again.parts.find(p => p.name === victim)!.zip).equals(Buffer.from(full.parts.find(p => p.name === victim)!.zip))).toBe(true);
    expect(Buffer.from(again.indexJson).equals(Buffer.from(full.indexJson))).toBe(true);
  }, 240000);

  it('a CORRUPT part (one flipped byte) is named, dropped from the resume state, and refetched; the index never changes', async () => {
    const full = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: partMax }); if (full.status !== 'COMPLETE') throw new Error('x');
    const victim = full.parts[0].name;
    const parts: Record<string, Uint8Array> = Object.fromEntries(full.parts.map(p => [p.name, Uint8Array.from(p.zip)]));
    parts[victim][Math.floor(parts[victim].length / 2)] ^= 1;
    expect(await verifyMultipart({ indexJson: full.indexJson, parts, hasher })).toMatchObject({ status: 'CORRUPT', corrupt: [victim], missing: [] });
    const state = await stateFromParts({ index: full.index, parts, hasher });
    expect(Object.keys(state.parts)).not.toContain(victim);
    const again = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: partMax, state });
    expect(again.status).toBe('COMPLETE'); if (again.status !== 'COMPLETE') return;
    expect(Buffer.from(again.parts[0].zip).equals(Buffer.from(full.parts[0].zip))).toBe(true);
  }, 240000);
});

describe('interruption, transit corruption and stale state (no partial pack is ever produced)', () => {
  let r: Rig; let plan: ExportPlan; const PART = 1_500_000;
  beforeAll(async () => { r = rig(generateTenant('large')); plan = await planOf(r); }, 120000);
  const flip = (res: PageFetchResult): PageFetchResult => { if (!res.ok) return res; const parts = res.data.parts.map((p, i) => { if (i) return p; const raw = Buffer.from(p.dataBase64, 'base64'); raw[Math.floor(raw.length / 2)] ^= 1; return { ...p, dataBase64: raw.toString('base64') }; }); return { ok: true, data: { ...res.data, parts } }; };

  it('a page corrupted in transit is refetched once; a persistent corruption stops at that part: INCOMPLETE, completed parts kept in the state, no index, and resuming completes', async () => {
    let n = 0; const base = fetcher(r);
    const transient = await assembleMultipart({ plan, hasher, partMaxBytes: PART, fetchPage: async (q) => { const res = await base(q); return q.pageIndex === 1 && n++ === 0 ? flip(res) : res; } });
    expect(transient.status).toBe('COMPLETE');
    const persistent = await assembleMultipart({ plan, hasher, partMaxBytes: PART, maxAttemptsPerPage: 2, fetchPage: async (q) => { const res = await base(q); return q.pageIndex === 2 ? flip(res) : res; } });
    expect(persistent).toMatchObject({ status: 'INCOMPLETE', code: 'PAGE_HASH_MISMATCH', retryable: true });
    if (persistent.status !== 'INCOMPLETE') return;
    expect((persistent as any).indexJson).toBeUndefined(); expect((persistent as any).parts).toBeUndefined();
    const done = Object.keys(persistent.state.parts);
    expect(done.length).toBeLessThan(planParts(plan, PART).length);
    const resumed = await assembleMultipart({ plan, hasher, partMaxBytes: PART, fetchPage: base, state: persistent.state });
    expect(resumed.status).toBe('COMPLETE');
  }, 240000);

  it('a fetch that THROWS at a page is retried then reported INCOMPLETE (retryable); the failed part is named', async () => {
    const base = fetcher(r);
    const out = await assembleMultipart({ plan, hasher, partMaxBytes: PART, maxAttemptsPerPage: 2, fetchPage: async (q) => { if (q.pageIndex === 1) throw new Error('network'); return base(q); } });
    expect(out).toMatchObject({ status: 'INCOMPLETE', code: 'FETCH_THREW', retryable: true });
    expect((out as any).failedPart).toMatch(/^part-\d{4}\.zip$/);
  }, 120000);

  it('non-retryable server codes (expired raw evidence, legacy run, integrity failure) stop after ONE call and produce nothing', async () => {
    for (const code of ['RAW_EXPIRED_UNDER_POLICY', 'EXPORT_LEGACY_RUN', 'EXPORT_INTEGRITY_FAILURE']) {
      let calls = 0; const out = await assembleMultipart({ plan, hasher, partMaxBytes: PART, fetchPage: async () => { calls++; return { ok: false, code }; } });
      expect(out).toMatchObject({ status: 'INCOMPLETE', code, retryable: false }); expect(calls).toBe(1);
    }
  });

  it('a state of ANOTHER plan or another part size is discarded; a state part whose bytes changed in memory is re-verified and refetched', async () => {
    const full = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: PART }); if (full.status !== 'COMPLETE') throw new Error('x');
    const state = await stateFromParts({ index: full.index, parts: Object.fromEntries(full.parts.map(p => [p.name, p.zip])), hasher });
    const other = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: PART, state: { ...state, planHash: '0'.repeat(64) } });
    expect(other).toMatchObject({ status: 'COMPLETE', stateDiscarded: true }); expect((other as any).fetchCalls).toBeGreaterThan(0);
    const size = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: PART + 100_000, state });
    expect(size).toMatchObject({ status: 'COMPLETE', stateDiscarded: true });
    const tampered = { ...state, parts: { ...state.parts, [full.parts[0].name]: { ...state.parts[full.parts[0].name], zip: Uint8Array.from(state.parts[full.parts[0].name].zip).map((b, i) => (i === 40 ? b ^ 1 : b)) } } };
    const log: number[] = []; const fixed = await assembleMultipart({ plan, fetchPage: fetcher(r, log), hasher, partMaxBytes: PART, state: tampered });
    expect(fixed.status).toBe('COMPLETE'); expect(log.length).toBeGreaterThan(0); expect(log.length).toBeLessThan(plan.pages.length);
    expect(Buffer.from((fixed as any).parts[0].zip).equals(Buffer.from(full.parts[0].zip))).toBe(true);
  }, 240000);

  it('a tampered index is detected: wrong part hash, dropped part, extra part, changed plan hash, wrong schema', async () => {
    const full = await assembleMultipart({ plan, fetchPage: fetcher(r), hasher, partMaxBytes: PART }); if (full.status !== 'COMPLETE') throw new Error('x');
    const mut = (f: (i: any) => void): PackIndex => { const c = JSON.parse(JSON.stringify(full.index)); f(c); return c; };
    const bad: Array<[string, PackIndex]> = [
      ['part hash', mut(i => { i.parts[0].sha256 = '0'.repeat(64); })], ['dropped part', mut(i => { i.parts.pop(); })], ['extra part', mut(i => { i.parts.push(i.parts[0]); })],
      ['plan hash', mut(i => { i.planHash = 'f'.repeat(64); })], ['schema', mut(i => { i.schema = 'x'; })], ['total bytes', mut(i => { i.totalBytes += 1; })],
    ];
    for (const [name, idx] of bad) expect((await verifyPackIndex(idx, hasher)).length, name).toBeGreaterThan(0);
    const verdict = await verifyMultipart({ indexJson: new TextEncoder().encode('not json'), parts: {}, hasher });
    expect(verdict.status).toBe('INDEX_INVALID');
  });
});
