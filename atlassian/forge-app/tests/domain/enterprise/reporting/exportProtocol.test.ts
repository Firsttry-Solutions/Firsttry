/**
 * Lane 4 (B): paged export protocol and client-side verified assembly, at MEDIUM, LARGE and XL harness sizes, under the harness 5 MB response limit.
 * Everything is a deterministic local test (MODEL / REPRODUCED), never HOSTED: it proves the protocol logic, not that a hosted Custom UI iframe honours a
 * Blob download or has crypto.subtle (those remain UNVERIFIED, see the lane evidence).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { webcrypto } from 'node:crypto';
import { exportOpen, exportPage, packPages, type ExportDeps, type ExportSource } from '../../../../src/domain/enterprise/reporting/exportProtocol';
import { assembleExport, type Hasher, type PageFetcher, type PageFetchResult } from '../../../../src/domain/enterprise/reporting/exportAssembler';
import { EXPORT_PAGE_RAW_BYTES_MAX, EXPORT_RESPONSE_LIMIT_BYTES, checkPlanStructure, type ExportPlan } from '../../../../src/domain/enterprise/reporting/exportPlan';
import { buildPackV5, type PackV5Input } from '../../../../src/domain/enterprise/reporting/packFormat5';
import type { AuthDecision } from '../../../../src/domain/enterprise/sharedContracts';
import { createWorld, generateTenant, type SyntheticTenant } from '../../../support/scale/index.mts';
import { packInput, T_NOW } from '../../../support/reporting/fixtures.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
beforeAll(async () => { verify = ((await import('../../../../tools/verify_evidence_pack.mjs')) as any).verifyPack; });

// The assembler's hasher is crypto.subtle, exactly what a browser provides.
const hasher: Hasher = { sha256Hex: async (b) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const ALLOW: AuthDecision = { allow: true, capability: 'EXPORT_EVIDENCE' };
const clock = { nowMs: () => Date.parse(T_NOW) };

interface Rig { deps: ExportDeps; src: { loads: number; chunkReads: number; input: PackV5Input; mode: 'ok' | 'unavailable' | 'notcommitted'; expireChunksFrom: number | null; corruptChunk: boolean }; run: ReturnType<typeof packInput>['run'] }
function rig(t: SyntheticTenant, o: { pageMax?: number; coverage?: any } = {}): Rig {
  const { input, run } = packInput(t, { coverage: o.coverage });
  const src = { loads: 0, chunkReads: 0, input, mode: 'ok' as 'ok' | 'unavailable' | 'notcommitted', expireChunksFrom: null as number | null, corruptChunk: false };
  const source: ExportSource = {
    load: async () => { src.loads++; return src.mode === 'unavailable' ? { ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE' } : src.mode === 'notcommitted' ? { ok: false, code: 'EXPORT_NOT_COMMITTED' } : { ok: true, input: src.input }; },
    chunks: { readChunk: async (id, i) => { src.chunkReads++; if (src.expireChunksFrom !== null && src.chunkReads > src.expireChunksFrom) return null; const t = run.reader.readChunk(id, i); return t && src.corruptChunk ? t.replace('"n":', '"m":') : t; } },
  };
  return { deps: { source, clock, auth: ALLOW, pageMaxRawBytes: o.pageMax }, src, run };
}
const fetcherOf = (r: Rig, runRef = 'run_lane4_001'): PageFetcher => async (req) => {
  const res = await exportPage(r.deps, { runRef, ...req });
  return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code, message: res.message };
};
const openPlan = async (r: Rig, runRef = 'run_lane4_001'): Promise<ExportPlan> => { const o = await exportOpen(r.deps, { runRef }); if (!o.ok) throw new Error(o.code); return o.data; };
const REF = 'run_lane4_001';

describe('plan: page sizes, determinism, structure', () => {
  it.each(['small', 'medium', 'large', 'xl'] as const)('%s: every page is at most 3.4 MB raw, the plan is structurally sound and deterministic', async (cls) => {
    const r = rig(generateTenant(cls)); const plan = await openPlan(r); const again = await openPlan(r);
    expect(JSON.stringify(plan)).toBe(JSON.stringify(again));
    expect(checkPlanStructure(plan)).toEqual([]);
    expect(plan.pageMaxRawBytes).toBe(EXPORT_PAGE_RAW_BYTES_MAX); expect(EXPORT_PAGE_RAW_BYTES_MAX).toBe(3_400_000);
    for (const p of plan.pages) expect(p.rawBytes).toBeLessThanOrEqual(3_400_000);
    expect(plan.totalBytes).toBe(plan.files.reduce((a, f) => a + f.bytes, 0));
    expect(plan.files.map(f => f.path)).toContain('manifest.json'); expect((plan.manifest as any).formatVersion).toBe(5);
    if (cls === 'small' || cls === 'medium') expect(plan.pages.length).toBe(1);
    if (cls === 'large') expect(plan.pages.length).toBeGreaterThanOrEqual(3);
    if (cls === 'xl') expect(plan.pages.length).toBeGreaterThanOrEqual(9);
    process.stderr.write(`[export-plan] ${cls}: ${plan.files.length} files, ${plan.totalBytes} bytes, ${plan.pages.length} pages\n`);
  }, 60000);
  it('packs greedily without splitting a file that fits, and splits a file larger than a page into page-sized segments', () => {
    const files = [{ path: 'a', bytes: 60, sha256: 'a'.repeat(64) }, { path: 'b', bytes: 60, sha256: 'b'.repeat(64) }, { path: 'c', bytes: 250, sha256: 'c'.repeat(64) }, { path: 'd', bytes: 10, sha256: 'd'.repeat(64) }];
    const pages = packPages(files, (p, o, l) => `${p}${o}${l}`.padEnd(64, '0'), 100);
    expect(pages.map(p => p.segments.map(s => `${s.path}@${s.offset}+${s.length}`))).toEqual([['a@0+60'], ['b@0+60'], ['c@0+100'], ['c@100+100'], ['c@200+50', 'd@0+10']]);
    expect(pages.every(p => p.rawBytes <= 100)).toBe(true);
  });
  it('splits oversized base files across pages and reassembles them byte-identically', async () => {
    const r = rig(generateTenant('small'), { pageMax: 20_000 }); const plan = await openPlan(r);
    expect(plan.pages.length).toBeGreaterThan(5);
    expect(plan.pages.some(p => p.segments.some(s => s.offset > 0))).toBe(true);
    const out = await assembleExport({ plan, fetchPage: fetcherOf(r), hasher });
    expect(out.status).toBe('COMPLETE');
    const direct = buildPackV5(r.src.input, r.run.reader); if (!direct.ok) throw new Error('x');
    expect(Buffer.from((out as any).zip).equals(direct.value.zip)).toBe(true);
  });
});

describe.each(['medium', 'large', 'xl'] as const)('verified assembly under the platform response limit (%s)', (cls) => {
  it('every page is served inside a 25 s / 5 MB invocation of the harness, the assembled zip is byte-identical to the one-shot build and verifies offline', async () => {
    const t = generateTenant(cls); const r = rig(t);
    const world = createWorld({ tenant: t, autoDrive: true });
    const opened = await world.runUi(() => exportOpen(r.deps, { runRef: REF }));
    expect(opened.status).toBe('COMPLETED'); const plan = (opened.value as any).data as ExportPlan;
    let maxResponse = 0;
    const viaInvocation: PageFetcher = async (req) => {
      const inv = await world.runUi(() => exportPage(r.deps, { runRef: REF, ...req }));
      expect(inv.status, `page ${req.pageIndex}`).toBe('COMPLETED');
      maxResponse = Math.max(maxResponse, inv.responseBytes as number);
      const res = inv.value as any; return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code };
    };
    const t0 = Date.now();
    const out = await assembleExport({ plan, fetchPage: viaInvocation, hasher });
    expect(out.status).toBe('COMPLETE');
    expect(maxResponse).toBeLessThan(EXPORT_RESPONSE_LIMIT_BYTES);
    const direct = buildPackV5(r.src.input, r.run.reader); if (!direct.ok) throw new Error(direct.errors.join());
    const zip = Buffer.from((out as any).zip);
    expect(zip.equals(direct.value.zip)).toBe(true);
    expect(plan.pages.length * 1).toBe((out as any).fetchCalls);
    const v0 = Date.now(); const v = verify(zip); const vMs = Date.now() - v0;
    expect(v).toMatchObject({ ok: true, failures: [] });
    process.stderr.write(`[export-assemble] ${cls}: ${plan.pages.length} pages, zip ${zip.length} bytes, largest response ${maxResponse} bytes, assemble ${Date.now() - t0 - vMs} ms, verifier ${vMs} ms\n`);
  }, 180000);
});

describe('the 5 MB response limit double', () => {
  it('a page larger than the limit is refused by the server (never sent) and the harness invocation would have been killed by its own limit', async () => {
    const t = generateTenant('large');
    const r = rig(t, { pageMax: 3_900_000 });                       // 3.9 MB raw is 5.2 MB as base64: over the limit
    const plan = await openPlan(r);
    const big = plan.pages.findIndex(p => p.rawBytes > 3_700_000);
    expect(big).toBeGreaterThanOrEqual(0);
    const res = await exportPage(r.deps, { runRef: REF, planHash: plan.planHash, pageIndex: big });
    expect(res).toMatchObject({ ok: false, code: 'EXPORT_RESPONSE_TOO_LARGE' });
    const world = createWorld({ tenant: t, autoDrive: true });
    const unchecked = await world.runUi(() => exportPage({ ...r.deps, responseLimitBytes: Number.POSITIVE_INFINITY }, { runRef: REF, planHash: plan.planHash, pageIndex: big }));
    expect(unchecked.status).toBe('RESPONSE_TOO_LARGE');
    const normal = rig(t); const np = await openPlan(normal);
    const ok = await world.runUi(() => exportPage(normal.deps, { runRef: REF, planHash: np.planHash, pageIndex: 0 }));
    expect(ok.status).toBe('COMPLETED');
  }, 120000);
});

describe('assembler refuses anything it cannot verify, and is resumable', () => {
  const t = generateTenant('large');
  let r: Rig; let plan: ExportPlan;
  beforeAll(async () => { r = rig(t); plan = await openPlan(r); }, 60000);
  const wrap = (mut: (res: PageFetchResult, req: { pageIndex: number }) => PageFetchResult | Promise<PageFetchResult>): PageFetcher => async (req) => mut(await fetcherOf(r)(req), req);
  const flip = (res: PageFetchResult, partIdx = 0): PageFetchResult => { if (!res.ok) return res; const parts = res.data.parts.map((p, i) => { if (i !== partIdx) return p; const raw = Buffer.from(p.dataBase64, 'base64'); raw[Math.floor(raw.length / 2)] ^= 1; return { ...p, dataBase64: raw.toString('base64') }; }); return { ok: true, data: { ...res.data, parts } }; };

  it('a page whose bytes were changed in transit is never accepted: a transient corruption is fetched again, a persistent one yields INCOMPLETE and no zip', async () => {
    let n = 0;
    const transient = await assembleExport({ plan, hasher, fetchPage: wrap((res, q) => (q.pageIndex === 1 && n++ === 0 ? flip(res) : res)) });
    expect(transient.status).toBe('COMPLETE'); expect((transient as any).fetchCalls).toBe(plan.pages.length + 1);
    const persistent = await assembleExport({ plan, hasher, maxAttemptsPerPage: 2, fetchPage: wrap((res, q) => (q.pageIndex === 2 ? flip(res) : res)) });
    expect(persistent).toMatchObject({ status: 'INCOMPLETE', failedPage: 2, code: 'PAGE_HASH_MISMATCH', retryable: true });
    expect(Object.keys((persistent as any).state.pages).map(Number)).toEqual([0, 1]);
    expect((persistent as any).zip).toBeUndefined();
  });
  it('rejects a page with a swapped, missing, extra, relabelled or re-hashed part, and a page of another plan', async () => {
    const bad: Array<[string, (res: any) => any, string]> = [
      ['missing part', res => ({ ...res, data: { ...res.data, parts: res.data.parts.slice(1) } }), 'PAGE_SEGMENTS_DIFFER'],
      ['extra part', res => ({ ...res, data: { ...res.data, parts: [...res.data.parts, res.data.parts[0]] } }), 'PAGE_SEGMENTS_DIFFER'],
      ['relabelled path', res => ({ ...res, data: { ...res.data, parts: res.data.parts.map((p: any, i: number) => (i ? p : { ...p, path: 'evil.txt' })) } }), 'PAGE_SEGMENTS_DIFFER'],
      ['other plan', res => ({ ...res, data: { ...res.data, planHash: '0'.repeat(64) } }), 'PAGE_NOT_FOR_THIS_PLAN'],
      ['other page', res => ({ ...res, data: { ...res.data, pageIndex: 9 } }), 'PAGE_NOT_FOR_THIS_PLAN'],
      ['bad base64', res => ({ ...res, data: { ...res.data, parts: res.data.parts.map((p: any) => ({ ...p, dataBase64: '***' })) } }), 'PAGE_ENCODING_INVALID'],
      ['short data', res => ({ ...res, data: { ...res.data, parts: res.data.parts.map((p: any) => ({ ...p, dataBase64: p.dataBase64.slice(0, 40) })) } }), 'PAGE_SEGMENT_LENGTH_MISMATCH'],
      ['re-hashed part (hash lies to match the altered bytes)', res => { const parts = flip(res).ok ? (flip(res) as any).data.parts.map((p: any, i: number) => (i ? p : { ...p, sha256: 'f'.repeat(64) })) : []; return { ...res, data: { ...res.data, parts } }; }, 'PAGE_SEGMENTS_DIFFER'],
    ];
    for (const [name, m, code] of bad) {
      const out = await assembleExport({ plan, hasher, maxAttemptsPerPage: 1, fetchPage: wrap((res, q) => (q.pageIndex === 0 ? m(res) : res)) });
      expect(out, name).toMatchObject({ status: 'INCOMPLETE', failedPage: 0, code });
    }
  });
  it('refuses a tampered plan (file hash, page hash, plan hash, segment offsets, oversized page) before fetching anything', async () => {
    const never: PageFetcher = async () => { throw new Error('must not fetch'); };
    const variants: Array<[string, (p: any) => any, string]> = [
      ['file sha', p => ({ ...p, files: p.files.map((f: any, i: number) => (i ? f : { ...f, sha256: 'a'.repeat(64) })) }), 'PLAN_PACK_HASH'],
      ['page hash', p => ({ ...p, pages: p.pages.map((g: any, i: number) => (i ? g : { ...g, pageHash: 'b'.repeat(64) })) }), 'PLAN_PAGE_HASH'],
      ['plan hash', p => ({ ...p, planHash: 'c'.repeat(64) }), 'PLAN_HASH'],
      ['page size above the protocol maximum', p => ({ ...p, pageMaxRawBytes: 9_000_000 }), 'PLAN_PAGE_SIZE'],
      ['segment gap', p => ({ ...p, pages: p.pages.map((g: any, i: number) => (i ? g : { ...g, segments: g.segments.map((s: any, j: number) => (j ? s : { ...s, offset: 5 })) })) }), 'PLAN_SEGMENT_NOT_CONTIGUOUS'],
      ['page over the page size', p => ({ ...p, pageMaxRawBytes: 1000 }), 'PLAN_PAGE_TOO_LARGE'],
    ];
    for (const [name, m, code] of variants) {
      const out = await assembleExport({ plan: m(plan), hasher, fetchPage: never });
      expect(out, name).toMatchObject({ status: 'REFUSED', code: 'PLAN_INVALID' }); expect((out as any).errors.join(), name).toContain(code);
    }
  });
  it('is resumable: after an interruption only the missing pages are fetched, and a state from another plan is discarded', async () => {
    let calls = 0;
    const interrupted = await assembleExport({ plan, hasher, maxAttemptsPerPage: 1, fetchPage: async (req) => { calls++; if (req.pageIndex === 2) throw new Error('network down'); return fetcherOf(r)(req); } });
    expect(interrupted).toMatchObject({ status: 'INCOMPLETE', failedPage: 2, code: 'FETCH_THREW', detail: 'Error', retryable: true });
    const state = (interrupted as any).state; expect(Object.keys(state.pages).map(Number)).toEqual([0, 1]);
    const asked: number[] = [];
    const done = await assembleExport({ plan, hasher, state, fetchPage: async (req) => { asked.push(req.pageIndex); return fetcherOf(r)(req); } });
    expect(done.status).toBe('COMPLETE'); expect(asked).toEqual(plan.pages.map(p => p.pageIndex).filter(i => i >= 2));
    const direct = buildPackV5(r.src.input, r.run.reader); if (!direct.ok) throw new Error('x');
    expect(Buffer.from((done as any).zip).equals(direct.value.zip)).toBe(true);
    const foreign = await assembleExport({ plan, hasher, state: { planHash: 'e'.repeat(64), pages: { 0: [{ path: 'x', offset: 0, bytes: new Uint8Array(1) }] } }, fetchPage: fetcherOf(r) });
    expect(foreign).toMatchObject({ status: 'COMPLETE', stateDiscarded: true, fetchCalls: plan.pages.length });
  });
  it('stops at once on a server refusal that cannot succeed on retry and reports its code (no zip)', async () => {
    for (const code of ['NOT_AUTHORISED', 'EXPORT_SOURCE_UNAVAILABLE', 'EXPORT_PLAN_CHANGED', 'EXPORT_INTEGRITY_FAILURE']) {
      let calls = 0;
      const out = await assembleExport({ plan, hasher, maxAttemptsPerPage: 5, fetchPage: async () => { calls++; return { ok: false, code }; } });
      expect(out).toMatchObject({ status: 'INCOMPLETE', failedPage: 0, code, retryable: false }); expect(calls).toBe(1);
    }
  });
});

describe('server: authorisation, committed-only, integrity, expiry', () => {
  it('requires EXPORT_EVIDENCE on every call and reads nothing from the source before an allow', async () => {
    const r = rig(generateTenant('small'));
    const plan = await openPlan(r); const loadsBefore = r.src.loads;
    for (const auth of [{ allow: false, capability: 'EXPORT_EVIDENCE', reason: 'NOT_ADMINISTRATOR' }, { allow: true, capability: 'VIEW_EVIDENCE' }, { allow: false, capability: 'EXPORT_EVIDENCE', reason: 'LICENSE_REQUIRED' }, undefined, null, { allow: 'yes', capability: 'EXPORT_EVIDENCE' }] as any[]) {
      const d = { ...r.deps, auth };
      expect(await exportOpen(d, { runRef: REF })).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' });
      expect(await exportPage(d, { runRef: REF, planHash: plan.planHash, pageIndex: 0 })).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' });
    }
    expect(r.src.loads).toBe(loadsBefore);
  });
  it('validates requests (run reference, plan hash, page index)', async () => {
    const r = rig(generateTenant('small')); const plan = await openPlan(r);
    for (const runRef of ['', 'x', '../etc', 'a'.repeat(200), 42 as any, undefined as any]) expect(await exportOpen(r.deps, { runRef }), String(runRef)).toMatchObject({ ok: false, code: 'EXPORT_REQUEST_INVALID' });
    for (const pageIndex of [-1, 1.5, NaN, '0' as any, undefined as any]) expect(await exportPage(r.deps, { runRef: REF, planHash: plan.planHash, pageIndex })).toMatchObject({ ok: false, code: 'EXPORT_REQUEST_INVALID' });
    expect(await exportPage(r.deps, { runRef: REF, planHash: 'nothex', pageIndex: 0 })).toMatchObject({ ok: false, code: 'EXPORT_REQUEST_INVALID' });
    expect(await exportPage(r.deps, { runRef: REF, planHash: plan.planHash, pageIndex: plan.pages.length })).toMatchObject({ ok: false, code: 'EXPORT_PAGE_OUT_OF_RANGE' });
  });
  it('an expired or uncommitted run is unavailable and no partial pack is offered', async () => {
    const r = rig(generateTenant('medium')); const plan = await openPlan(r);
    r.src.mode = 'unavailable'; expect(await exportOpen(r.deps, { runRef: REF })).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE' });
    r.src.mode = 'notcommitted'; expect(await exportOpen(r.deps, { runRef: REF })).toMatchObject({ ok: false, code: 'EXPORT_NOT_COMMITTED' });
    r.src.mode = 'ok';
    r.src.input = { ...r.src.input, job: { ...r.src.input.job, state: 'DRAFT', committedManifests: null } as any };
    expect(await exportOpen(r.deps, { runRef: REF })).toMatchObject({ ok: false, code: 'EXPORT_NOT_COMMITTED' });
    expect(await exportPage(r.deps, { runRef: REF, planHash: plan.planHash, pageIndex: 0 })).toMatchObject({ ok: false, code: 'EXPORT_NOT_COMMITTED' });
  });
  it('chunks that expire between pages make the page unavailable (assembly stops, nothing is assembled); a chunk that no longer matches its hash is an integrity failure', async () => {
    const r = rig(generateTenant('large')); const plan = await openPlan(r);
    r.src.expireChunksFrom = 3;
    const out = await assembleExport({ plan, hasher, fetchPage: fetcherOf(r) });
    expect(out).toMatchObject({ status: 'INCOMPLETE', code: 'EXPORT_SOURCE_UNAVAILABLE', retryable: false }); expect((out as any).zip).toBeUndefined();
    const r2 = rig(generateTenant('large')); const plan2 = await openPlan(r2); r2.src.corruptChunk = true;
    expect(await assembleExport({ plan: plan2, hasher, fetchPage: fetcherOf(r2) })).toMatchObject({ status: 'INCOMPLETE', code: 'EXPORT_INTEGRITY_FAILURE' });
  }, 60000);
  it('a plan derived from different content (context or evidence changed after open) is EXPORT_PLAN_CHANGED', async () => {
    const r = rig(generateTenant('small')); const plan = await openPlan(r);
    r.src.input = { ...r.src.input, ctx: { ...r.src.input.ctx, generatedAtUtc: '2026-12-06T00:00:00.000Z' } };
    expect(await exportPage(r.deps, { runRef: REF, planHash: plan.planHash, pageIndex: 0 })).toMatchObject({ ok: false, code: 'EXPORT_PLAN_CHANGED' });
  });
  it('refuses incomplete evidence: a coverage state that disagrees with the manifests is EXPORT_INPUT_REFUSED', async () => {
    const r = rig(generateTenant('small'));
    const lying = packInput(generateTenant('small'), { coverage: { projects: 'PARTIAL' } }).input.evidence;
    r.src.input = { ...r.src.input, evidence: lying };
    expect(await exportOpen(r.deps, { runRef: REF })).toMatchObject({ ok: false, code: 'EXPORT_INPUT_REFUSED', detail: expect.arrayContaining(['COVERAGE_MISMATCH:projects']) });
  });
  it('error envelopes carry fixed messages only (no identifier, path or value is echoed)', async () => {
    const r = rig(generateTenant('small'));
    const res: any = await exportOpen({ ...r.deps, auth: { allow: false, capability: 'EXPORT_EVIDENCE', reason: 'NOT_ADMINISTRATOR' } }, { runRef: 'secret-run-ref-1234' });
    expect(JSON.stringify(res)).not.toContain('secret-run-ref-1234'); expect(res.message).toBe('The export is not permitted.');
  });
});
