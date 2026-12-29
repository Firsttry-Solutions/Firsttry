/**
 * R66 runtime E1 step 2 (tests written FIRST): the real ExportSource over the committed job record, run manifest, dataset manifests and the stored chunks.
 * Lazy per-page chunk hash checks, legacy keys REFUSED (EXPORT_LEGACY_RUN, nothing read), expired raw => RAW_EXPIRED_UNDER_POLICY with the exact retention
 * wording, unexpected missing, integrity failure, no partial pack ever offered, audit event in every response, nothing read before an ALLOW.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { webcrypto } from 'node:crypto';
import { createExportSource, NO_GOVERNANCE_STATEMENT, type EvidenceDocumentPort } from '../../../../../src/infra/enterprise/exportSource';
import { exportOpen, exportPage, type ExportDeps } from '../../../../../src/domain/enterprise/reporting/exportProtocol';
import { assembleExport, type Hasher, type PageFetcher } from '../../../../../src/domain/enterprise/reporting/exportAssembler';
import { checkPlanStructure, type ExportPlan } from '../../../../../src/domain/enterprise/reporting/exportPlan';
import { RETENTION_STATE_TEXT } from '../../../../../src/domain/enterprise/retention';
import type { AuthDecision } from '../../../../../src/domain/enterprise/sharedContracts';
import type { KvStore } from '../../../../../src/domain/enterprise/kvPort';
import { NO_GOVERNANCE_EXPORT, type GovernanceExportReader } from '../../../../../src/domain/enterprise/reporting/readerPorts';
import { mkWorldE, kvOfWorld, publishRun, chunkKeysOf, seedLegacy, seedIndex, clockAt, NOW_MS, TENANT, COVERAGE_DATASETS, shardedInput } from '../../../../support/runtimeE/seed.mts';
import { buildEvidenceDocument } from '../../../../../src/export/evidencePack';
import { coverageObject, syntheticSnapshot, governanceInputs } from '../../../../support/reporting/fixtures.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
beforeAll(async () => { verify = ((await import('../../../../../tools/verify_evidence_pack.mjs')) as any).verifyPack; });

const DAY = 86_400_000;
const ALLOW: AuthDecision = { allow: true, capability: 'EXPORT_EVIDENCE' };
const hasher: Hasher = { sha256Hex: async (b) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const JOB = 'job_runtime_e_exp1';
const ALL_KINDS = [...COVERAGE_DATASETS];

/** KvStore proxy that counts reads by key family so laziness is measurable. */
function counting(kv: KvStore) {
  const c = { gets: [] as string[], lists: [] as string[] };
  const s: KvStore = { get: async (k) => { c.gets.push(k); return kv.get(k); }, set: (k, v, o) => kv.set(k, v, o), delete: (k) => kv.delete(k), list: async (p, cur, l) => { c.lists.push(p); return kv.list(p, cur, l); } };
  return { s, c, chunkGets: () => c.gets.filter(k => /^ft:gov:v1:chunk:.*:\d{10}$/.test(k)).length, addrProbes: () => c.gets.filter(k => /^ft:gov:v1:chunk:.*:\d{10}:[0-9a-f]{8}$/.test(k)).length };  // index-form reads; the content-addressed probe that precedes a legacy-form read is counted separately
}
const docOf = (cov: Parameters<typeof coverageObject>[0], ctx: { generatedAtUtc: string; appVersion: string; buildSha: string }) => buildEvidenceDocument(syntheticSnapshot(TENANT, coverageObject(cov)), ctx);
const evidencePort = (over: { returns?: unknown; coverage?: Parameters<typeof coverageObject>[0] } = {}): EvidenceDocumentPort & { calls: number } => {
  const p = { calls: 0, evidenceDocument: async (_run: unknown, ctx: { generatedAtUtc: string; appVersion: string; buildSha: string }) => { p.calls++; return over.returns !== undefined ? over.returns : docOf(over.coverage ?? {}, ctx); } };
  return p as never;
};

async function rig(o: { now?: number; governance?: GovernanceExportReader; evidence?: ReturnType<typeof evidencePort>; auth?: AuthDecision; pageMax?: number; items?: number; periodCoverage?: { expectedCadenceHours: number } } = {}) {
  const w = mkWorldE();
  const input = await publishRun(w, { jobId: JOB, kinds: ALL_KINDS, items: o.items ?? 30, withProjectIds: true });
  const k = counting(kvOfWorld(w)); const evidence = o.evidence ?? evidencePort();
  const source = createExportSource({ kv: k.s, clock: clockAt(o.now ?? NOW_MS), evidence, governance: o.governance ?? NO_GOVERNANCE_EXPORT, build: { appVersion: '3.1.0', buildSha: 'abc1234' }, ...(o.periodCoverage ? { periodCoverage: o.periodCoverage } : {}) });
  const deps: ExportDeps = { source, clock: clockAt(o.now ?? NOW_MS), auth: o.auth ?? ALLOW, pageMaxRawBytes: o.pageMax };
  return { w, input, k, evidence, source, deps };
}
const fetcher = (deps: ExportDeps, runRef = JOB): PageFetcher => async (req) => { const r = await exportPage(deps, { runRef, ...req }); return r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code, message: r.message }; };

/** The bytes of one pack file, read through the protocol pages (small files are never split in these rigs). */
async function fileOf(deps: ExportDeps, plan: ExportPlan, path: string): Promise<any> {
  const pi = plan.pages.findIndex(pg => pg.segments.some(sg => sg.path === path));
  const pg = (await exportPage(deps, { runRef: JOB, planHash: plan.planHash, pageIndex: pi })) as any;
  return JSON.parse(Buffer.from(pg.data.parts.find((x: any) => x.path === path).dataBase64, 'base64').toString('utf8'));
}

describe('committed sharded run: open, lazy pages, verified assembly', () => {
  it('opens a structurally sound plan reading every stored piece exactly once and listing none; each page reads only the chunks of its own segments; the assembled pack verifies offline', async () => {
    const r = await rig({ pageMax: 250_000 });
    const opened = await exportOpen(r.deps, { runRef: JOB });
    expect(opened.ok).toBe(true); const plan = (opened as { ok: true; data: ExportPlan }).data;
    expect(checkPlanStructure(plan)).toEqual([]); expect(plan.pages.length).toBeGreaterThan(2);
    // Open proves every stored piece present AND intact by reading it once (checked against its manifest on that read); no key listing stands in for a read.
    expect(r.k.chunkGets()).toBe(chunkKeysOf(r.w, r.input).length); expect(r.k.c.lists.some(p => p.startsWith('ft:gov:v1:chunk:'))).toBe(false);
    const before = r.k.chunkGets();
    const p0 = await exportPage(r.deps, { runRef: JOB, planHash: plan.planHash, pageIndex: 0 });
    expect(p0.ok).toBe(true);
    const chunkPaths0 = plan.pages[0].segments.filter(s => s.path.includes('/chunks/')).length;
    expect(r.k.chunkGets() - before).toBe(chunkPaths0);
    const out = await assembleExport({ plan, fetchPage: fetcher(r.deps), hasher });
    expect(out.status).toBe('COMPLETE');
    const v = verify(Buffer.from((out as { zip: Uint8Array }).zip)); expect(v.failures).toEqual([]); expect(v.ok).toBe(true);
  }, 60000);
  it('is deterministic: two opens give the same plan hash (the pack context derives from the committed job, not from the request time)', async () => {
    const r = await rig(); const a = await exportOpen(r.deps, { runRef: JOB });
    const r2 = createExportSource({ kv: r.k.s, clock: clockAt(NOW_MS + 5 * DAY), evidence: r.evidence, governance: NO_GOVERNANCE_EXPORT, build: { appVersion: '3.1.0', buildSha: 'abc1234' } });
    const b = await exportOpen({ ...r.deps, source: r2 }, { runRef: JOB });
    expect((a as any).data.planHash).toBe((b as any).data.planHash);
  });
  it('governance records supplied by the reader are in the pack; with none, the pack states that nothing was collected (never an invented record)', async () => {
    const gov: GovernanceExportReader = { enterpriseInputs: async () => governanceInputs({ decisions: 3 }) };
    const withGov = await rig({ governance: gov }); const plan = ((await exportOpen(withGov.deps, { runRef: JOB })) as any).data as ExportPlan;
    const out = await assembleExport({ plan, fetchPage: fetcher(withGov.deps), hasher }); expect(out.status).toBe('COMPLETE');
    const none = await rig(); const plan2 = ((await exportOpen(none.deps, { runRef: JOB })) as any).data as ExportPlan;
    const out2 = await assembleExport({ plan: plan2, fetchPage: fetcher(none.deps), hasher }); expect(out2.status).toBe('COMPLETE');
    const v2 = verify(Buffer.from((out2 as { zip: Uint8Array }).zip)); expect(v2.failures).toEqual([]); expect(v2.ok).toBe(true);
    const ent = await fileOf(none.deps, plan2, 'enterprise.json'); const entGov = await fileOf(withGov.deps, plan, 'enterprise.json');
    expect(ent.reviewScope.statement).toBe(NO_GOVERNANCE_STATEMENT); expect(ent.decisions).toEqual([]); expect(ent.chainLink).toMatchObject({ chainIndex: 0 });
    expect(entGov.decisions).toHaveLength(3); expect(entGov.reviewScope.statement).not.toBe(NO_GOVERNANCE_STATEMENT);
  }, 60000);
});

describe('refusals: legacy, not committed, unavailable', () => {
  it('a legacy snapshot key is REFUSED with EXPORT_LEGACY_RUN before anything is read (the shipped format 4 export stays untouched)', async () => {
    const r = await rig(); seedIndex(r.w, [seedLegacy(r.w, { ms: NOW_MS - DAY })]); const reads = r.k.c.gets.length;
    const key = `ft:snapshot:governance:${NOW_MS - DAY}`;
    const res = await exportOpen(r.deps, { runRef: key });
    expect(res).toMatchObject({ ok: false, code: 'EXPORT_LEGACY_RUN' });
    expect(r.k.c.gets.length).toBe(reads); expect(r.evidence.calls).toBe(0);
    const pg = await exportPage(r.deps, { runRef: key, planHash: 'a'.repeat(64), pageIndex: 0 });
    expect(pg).toMatchObject({ ok: false, code: 'EXPORT_LEGACY_RUN' });
  });
  it('an unknown run, a malformed run reference and a DRAFT job are explicit refusals', async () => {
    const r = await rig();
    expect(await exportOpen(r.deps, { runRef: 'job_does_not_exist_1' })).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE' });
    expect(await exportOpen(r.deps, { runRef: 'no' })).toMatchObject({ ok: false, code: 'EXPORT_REQUEST_INVALID' });
    const w = mkWorldE(); const draft = shardedInput({ jobId: 'job_runtime_e_draft' });
    w.kvs.rawSet('ft:gov:v1:job:job_runtime_e_draft', { schemaVersion: 1, runId: 'job_runtime_e_draft', snapshotId: draft.snapshotId, runContentHash: 'a'.repeat(64), fenceToken: 1, job: draft.job, chain: null });
    const src = createExportSource({ kv: kvOfWorld(w), clock: clockAt(NOW_MS), evidence: evidencePort(), governance: NO_GOVERNANCE_EXPORT, build: { appVersion: '3.1.0', buildSha: 'abc1234' } });
    expect(await exportOpen({ source: src, clock: clockAt(NOW_MS), auth: ALLOW }, { runRef: 'job_runtime_e_draft' })).toMatchObject({ ok: false, code: 'EXPORT_NOT_COMMITTED' });
  });
  it('a run whose run manifest or dataset manifest is gone is unavailable (no partial pack); a missing format 4 evidence document is unavailable', async () => {
    const r = await rig(); r.w.kvs.rawDelete(`ft:gov:v1:rman:${JOB}`);
    expect(await exportOpen(r.deps, { runRef: JOB })).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE' });
    const r2 = await rig({ evidence: evidencePort({ returns: null }) });
    expect(await exportOpen(r2.deps, { runRef: JOB })).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE', detail: ['EVIDENCE_DOCUMENT_UNAVAILABLE'] });
    const r3 = await rig(); r3.w.kvs.rawDelete(`ft:gov:v1:manifest:${r3.input.datasets[0].manifest.dataset.datasetId}`);
    expect(await exportOpen(r3.deps, { runRef: JOB })).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE' });
  });
  it('an evidence document that disagrees with the committed manifests is refused by the pack gate (EXPORT_INPUT_REFUSED), not repaired', async () => {
    const r = await rig({ evidence: evidencePort({ coverage: { accounts: 'PARTIAL' } }) });
    expect(await exportOpen(r.deps, { runRef: JOB })).toMatchObject({ ok: false, code: 'EXPORT_INPUT_REFUSED' });
  });
});

describe('retention: expired raw evidence is never offered as a partial pack', () => {
  it('chunks gone after the 90-day class => RAW_EXPIRED_UNDER_POLICY with exactly RETENTION_STATE_TEXT at OPEN; no plan, no page', async () => {
    const r = await rig({ now: Date.parse('2026-12-05T10:00:00Z') + 100 * DAY }); for (const k of chunkKeysOf(r.w, r.input)) r.w.kvs.rawDelete(k);
    const res = await exportOpen(r.deps, { runRef: JOB });
    expect(res).toMatchObject({ ok: false, code: 'RAW_EXPIRED_UNDER_POLICY', message: RETENTION_STATE_TEXT.RAW_EXPIRED_UNDER_POLICY });
    // A page of such a run is never served: with a plan that cannot exist any more it answers EXPORT_PLAN_CHANGED; with a plan opened before the expiry it stops with the expiry state (next test).
    expect(await exportPage(r.deps, { runRef: JOB, planHash: 'a'.repeat(64), pageIndex: 0 })).toMatchObject({ ok: false, code: 'EXPORT_PLAN_CHANGED' });
  });
  it('a chunk missing WITHIN the retention window is a fault, not an expiry: EXPORT_SOURCE_UNAVAILABLE with UNEXPECTED_MISSING_EVIDENCE', async () => {
    const r = await rig(); r.w.kvs.rawDelete(chunkKeysOf(r.w, r.input)[2]);
    expect(await exportOpen(r.deps, { runRef: JOB })).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE', detail: ['UNEXPECTED_MISSING_EVIDENCE'] });
  });
  it('a chunk that expires BETWEEN open and its page (lazy read) stops that page with the same states; the assembler reports INCOMPLETE and builds nothing', async () => {
    const r = await rig({ now: Date.parse('2026-12-05T10:00:00Z') + 100 * DAY, pageMax: 250_000 });
    const plan = ((await exportOpen(r.deps, { runRef: JOB })) as any).data as ExportPlan;
    r.w.kvs.rawDelete(chunkKeysOf(r.w, r.input)[3]);
    const out = await assembleExport({ plan, fetchPage: fetcher(r.deps), hasher });
    expect(out.status).toBe('INCOMPLETE'); expect(out).toMatchObject({ code: 'RAW_EXPIRED_UNDER_POLICY', retryable: false });
    expect((out as any).zip).toBeUndefined();
  }, 60000);
  it('integrity: a stored chunk that no longer matches its manifest hash is EXPORT_INTEGRITY_FAILURE, never served', async () => {
    const r = await rig({ pageMax: 250_000 }); const plan = ((await exportOpen(r.deps, { runRef: JOB })) as any).data as ExportPlan;
    const k = chunkKeysOf(r.w, r.input)[1]; const v = r.w.kvs.rawGet<any>(k); r.w.kvs.rawSet(k, { ...v, items: v.items.slice(1) });
    const out = await assembleExport({ plan, fetchPage: fetcher(r.deps), hasher });
    expect(out).toMatchObject({ status: 'INCOMPLETE', code: 'EXPORT_INTEGRITY_FAILURE', retryable: false });
  }, 60000);
});

describe('page size', () => {
  it('a chunk file larger than a page is refused explicitly (EXPORT_INPUT_REFUSED), not a crash', async () => {
    const r = await rig({ pageMax: 60_000 });
    expect(await exportOpen(r.deps, { runRef: JOB })).toMatchObject({ ok: false, code: 'EXPORT_INPUT_REFUSED', detail: ['CHUNK_LARGER_THAN_PAGE'] });
  });
});

describe('authorisation and audit', () => {
  it('nothing is read before an ALLOW: no key read, no evidence port call; the response is a denial with an audit event', async () => {
    const r = await rig({ auth: { allow: false, capability: 'EXPORT_EVIDENCE', reason: 'NOT_ADMINISTRATOR' } }); const reads = r.k.c.gets.length + r.k.c.lists.length;
    const res = await exportOpen(r.deps, { runRef: JOB });
    expect(res).toMatchObject({ ok: false, code: 'NOT_AUTHORISED', audit: { kind: 'EXPORT_OPENED', outcome: 'DENIED', capability: 'EXPORT_EVIDENCE', reasonCode: 'NOT_AUTHORISED' } });
    expect(r.k.c.gets.length + r.k.c.lists.length).toBe(reads); expect(r.evidence.calls).toBe(0);
    expect(await exportPage(r.deps, { runRef: JOB, planHash: 'a'.repeat(64), pageIndex: 0 })).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' });
  });
  it('an allow for another capability is not an allow for the export', async () => {
    const r = await rig({ auth: { allow: true, capability: 'VIEW_EVIDENCE' } });
    expect(await exportOpen(r.deps, { runRef: JOB })).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' });
  });
  it('every response carries a deterministic audit event naming the run, the outcome and no actor identifier', async () => {
    const r = await rig(); const a = (await exportOpen(r.deps, { runRef: JOB })) as any; const b = (await exportOpen(r.deps, { runRef: JOB })) as any;
    expect(a.audit).toMatchObject({ kind: 'EXPORT_OPENED', outcome: 'ALLOWED', capability: 'EXPORT_EVIDENCE', subjectRef: JOB, reasonCode: null, actor: { kind: 'NONE' } });
    expect(a.audit.evidenceContentHash).toBe(a.data.runContentSha256); expect(a.audit.eventId).toBe(b.audit.eventId);
    const pg = (await exportPage(r.deps, { runRef: JOB, planHash: a.data.planHash, pageIndex: 0 })) as any;
    expect(pg.audit).toMatchObject({ kind: 'EXPORT_PAGE_SERVED', outcome: 'ALLOWED', subjectRef: JOB });
    const lg = (await exportOpen(r.deps, { runRef: 'ft:snapshot:governance:1796494736356' })) as any;
    expect(lg.audit).toMatchObject({ outcome: 'FAILED', reasonCode: 'EXPORT_LEGACY_RUN' });
    expect(JSON.stringify([a.audit, pg.audit, lg.audit])).not.toMatch(/accountId|@|displayName/);
  });
  it('the assembler treats the two new codes as non-retryable (one call, no retry loop)', async () => {
    let calls = 0; const r = await rig(); const plan = ((await exportOpen(r.deps, { runRef: JOB })) as any).data as ExportPlan;
    for (const code of ['RAW_EXPIRED_UNDER_POLICY', 'EXPORT_LEGACY_RUN']) {
      calls = 0; const out = await assembleExport({ plan, hasher, fetchPage: async () => { calls++; return { ok: false, code }; } });
      expect(out).toMatchObject({ status: 'INCOMPLETE', retryable: false }); expect(calls).toBe(1);
    }
  });
});

describe('R77 P08: period coverage in a real committed-run export', () => {
  it('off by default (no section); on: the section is built from the stored committed runs, failures are NOT recorded (null, never zero), and the pack still verifies offline', async () => {
    const off = await rig(); const planOff = ((await exportOpen(off.deps, { runRef: JOB })) as any).data as ExportPlan; expect((await fileOf(off.deps, planOff, 'enterprise.json')).periodCoverage).toBeUndefined();
    const on = await rig({ periodCoverage: { expectedCadenceHours: 24 } }); const plan = ((await exportOpen(on.deps, { runRef: JOB })) as any).data as ExportPlan;
    const ent = await fileOf(on.deps, plan, 'enterprise.json');
    expect(ent.periodCoverage).toMatchObject({ schema: 'firsttry-period-coverage/1', failedRuns: null, otherRuns: null, expectedCadenceHours: 24 }); expect(ent.periodCoverage.committedRuns).toBeGreaterThanOrEqual(0);
    const out = await assembleExport({ plan, fetchPage: fetcher(on.deps), hasher }); expect(out.status).toBe('COMPLETE');
    expect(verify(Buffer.from((out as { zip: Uint8Array }).zip))).toMatchObject({ ok: true, failures: [] });
  }, 60000);
});
