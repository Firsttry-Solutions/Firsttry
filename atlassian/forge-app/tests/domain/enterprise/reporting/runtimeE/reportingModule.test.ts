/**
 * R66 runtime E1 step 3 (tests written FIRST): the reporting resolvers are REACHABLE through `registerEnterpriseModules` (recording resolver double, the real guard, the
 * real Lane 5 central decision over a server-side context, the harness FakeKvs behind a counting KvStore). Hostile paths: unauthorised, forged payload hints, stale or
 * cross-tenant context (including a shared SEALED AuthContext), licence failure with ZERO reads of licensed sections, malformed paging, pagination bounds, reader
 * failure, nothing read before ALLOW, replay.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { webcrypto } from 'node:crypto';
import { createReportingModule, reportingModule, REPORTING_KEYS, type ReportingModulePorts } from '../../../../../src/resolvers/enterprise/modules/reporting';
import { enterpriseClassificationRows, validateEnterpriseModules, type EnterpriseDeps } from '../../../../../src/resolvers/enterprise/registry';
import { createEvidenceReader, createCollectionStatusReader } from '../../../../../src/infra/enterprise/reportingReaders';
import { createExportSource, type EvidenceDocumentPort } from '../../../../../src/infra/enterprise/exportSource';
import { NO_GOVERNANCE_EXPORT } from '../../../../../src/domain/enterprise/reporting/readerPorts';
import { assembleExport, type Hasher, type PageFetcher } from '../../../../../src/domain/enterprise/reporting/exportAssembler';
import { interpretDashboardResponse, interpretPageResponse, GOVERNANCE_RESOLVERS, RESOLVER_OF_PAGE_KIND } from '../../../../../src/domain/enterprise/reporting/wire';
import { RETENTION_STATE_TEXT } from '../../../../../src/domain/enterprise/retention';
import { authorizeFeature } from '../../../../../src/domain/enterprise/assurance/authorize';
import { RESOLVER_CLASSIFICATION } from '../../../../../src/domain/enterprise/assurance/resolverClassification';
import { cadenceHoursOf } from '../../../../../src/domain/enterprise/reporting/periodCoverage';
import { buildEvidenceDocument } from '../../../../../src/export/evidencePack';
import { NO_ACTOR } from '../../../../../src/domain/enterprise/actorRef';
import { makeRig, request, issueSealed, CLOUD_A, CLOUD_B, testSealer } from '../../../../support/runtimeE/rig.mts';
import { memoryReaders, manyCampaigns } from '../../../../support/runtimeE/memoryReaders.mts';
import { seedLegacy, seedIndex, publishRun, seedFlags, NOW_MS, TENANT, COVERAGE_DATASETS } from '../../../../support/runtimeE/seed.mts';
import { coverageObject, syntheticSnapshot } from '../../../../support/reporting/fixtures.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
beforeAll(async () => { verify = ((await import('../../../../../tools/verify_evidence_pack.mjs')) as any).verifyPack; });

const DAY = 86_400_000;
const hasher: Hasher = { sha256Hex: async (b) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const JOB = 'job_runtime_e_mod1';
const evidencePort: EvidenceDocumentPort = { evidenceDocument: async (_r, ctx) => buildEvidenceDocument(syntheticSnapshot(TENANT, coverageObject()), ctx) };

type Mem = ReturnType<typeof memoryReaders>;
interface Opt { mem?: Mem; feature?: boolean; evidence?: EvidenceDocumentPort | null; audits?: unknown[]; style?: 'central' | 'sealed'; probe?: Parameters<typeof makeRig>[1] extends infer X ? X extends { probe?: infer P } ? P : never : never; now?: number; listDecisions?: boolean; period?: { expectedCadenceHours: number } | ((c: unknown, r: unknown) => { expectedCadenceHours: number } | undefined) }
function build(o: Opt = {}) {
  const mem = o.mem ?? memoryReaders();
  const audits: any[] = o.audits as any[] ?? [];
  let gate: ((f: any, r: unknown) => Promise<any>) | undefined;
  const rig = makeRig((deps) => [createReportingModule((d: EnterpriseDeps): ReportingModulePorts => ({
    evidence: createEvidenceReader({ kv: d.kv, clock: d.clock }), collection: createCollectionStatusReader({ kv: d.kv, clock: d.clock }),
    campaigns: mem.campaigns, decisions: mem.decisions, governanceExport: NO_GOVERNANCE_EXPORT,
    evidenceDocuments: o.evidence === null ? { evidenceDocument: async () => null } : (o.evidence ?? evidencePort), build: { appVersion: '3.1.0', buildSha: 'abc1234' },
    authorizeFeature: o.feature === false ? undefined : ((f, r) => gate!(f, r)), onAudit: (e) => { audits.push(e); }, ...(o.period ? { periodCoverage: o.period as never } : {}), ...(o.listDecisions ? { listDecisionsInReport: true } : {}),
  }))], { style: o.style, probe: o.probe as never, now: o.now });
  gate = rig.featureGate;
  return { ...rig, mem, audits };
}
const seedEvidence = (w: ReturnType<typeof build>['world']) => { seedIndex(w, [seedLegacy(w, { ms: NOW_MS - 3 * DAY })]); };

describe('registration inventory: every key classified, consistent with the capability tier table', () => {
  it('registers the nine keys with the documented class and capability; validation reports no problem and no shipped key collides', () => {
    const rig = build();
    expect(validateEnterpriseModules(rig.modules)).toEqual([]);
    const rows = enterpriseClassificationRows(rig.modules).map(r => [r.key, r.classification, r.capability, r.wrapper]);
    expect(rows).toEqual([
      ['ft_exportOpen_v1', 'ADMIN', 'EXPORT_EVIDENCE', 'adminOnly'], ['ft_exportPage_v1', 'ADMIN', 'EXPORT_EVIDENCE', 'adminOnly'],
      ['ft_getGovernanceDashboard_v1', 'ADMIN', 'VIEW_EVIDENCE', 'adminOnly'],
      ['ft_listGovernanceAudit_v1', 'ADMIN_LICENSED', 'VIEW_AUDIT_HISTORY', 'licensedAdminOnly'],
      ['ft_listGovernanceCampaigns_v1', 'ADMIN_LICENSED', 'VIEW_CAMPAIGNS', 'licensedAdminOnly'], ['ft_listGovernanceDecisions_v1', 'ADMIN_LICENSED', 'VIEW_CAMPAIGNS', 'licensedAdminOnly'],
      ['ft_listGovernanceExceptions_v1', 'ADMIN_LICENSED', 'VIEW_CAMPAIGNS', 'licensedAdminOnly'], ['ft_listGovernanceRemediation_v1', 'ADMIN_LICENSED', 'VIEW_CAMPAIGNS', 'licensedAdminOnly'],
      ['ft_listGovernanceRisks_v1', 'ADMIN', 'VIEW_EVIDENCE', 'adminOnly'],
    ]);
    expect(rig.defined).toEqual(Object.keys(rig.defs).sort());
    for (const k of rig.defined) expect(RESOLVER_CLASSIFICATION.some(r => r.key === k)).toBe(false);
  });
  it('the keys are exactly the wire contract the UI uses (wire.ts), and the default module is a valid module too', () => {
    expect(Object.values(GOVERNANCE_RESOLVERS).sort()).toEqual([...REPORTING_KEYS].sort());
    expect(Object.values(RESOLVER_OF_PAGE_KIND).every(k => REPORTING_KEYS.includes(k))).toBe(true);
    expect(validateEnterpriseModules([reportingModule])).toEqual([]);
  });
});

describe('dashboard: administrator + licence', () => {
  it('an administrator with an active licence receives the dashboard built from the real readers; nothing is written', async () => {
    const r = build(); seedEvidence(r.world); seedFlags(r.world, true);
    await publishRun(r.world, { jobId: JOB, kinds: [...COVERAGE_DATASETS], withProjectIds: true, items: 5, pad: 200 });
    const writesBefore = r.world.meter.workWriteOps().length;
    const res = await r.call(GOVERNANCE_RESOLVERS.dashboard, request({ payload: { uiReqId: 'u1', correlationId: 'c1' } }));
    expect(res).toMatchObject({ ok: true, status: 'OK', data: { provenance: { evidence: 'STORED_EVIDENCE', governanceRecords: 'READER_WIRED' }, exportAvailability: { available: true, runRef: JOB } } });
    expect(res.data.viewModel.tiles.map((t: any) => t.id)).toEqual(['DATASET_COVERAGE', 'RISKS', 'CAMPAIGNS', 'REVIEW_PROGRESS', 'EXCEPTIONS', 'REMEDIATION', 'COLLECTION_HEALTH', 'AUDIT_EVIDENCE']);
    expect(res.data.retention).toMatchObject({ runId: JOB, state: 'COMPLETE_EVIDENCE_AVAILABLE', text: RETENTION_STATE_TEXT.COMPLETE_EVIDENCE_AVAILABLE });
    expect(interpretDashboardResponse(res).kind).toBe('READY');
    expect(r.log.kvWrites).toBe(0); expect(r.world.meter.workWriteOps().length).toBe(writesBefore);
    expect(r.log.authorizeCalls.map(c => c.capability)).toEqual(['VIEW_EVIDENCE', 'VIEW_CAMPAIGNS', 'VIEW_AUDIT_HISTORY']);
  });
  it('with no governance reader wired every governed section is NOT_AVAILABLE (never zero) and the provenance says so', async () => {
    const r = makeRig((deps) => [reportingModule], {}); seedIndex(r.world, [seedLegacy(r.world, { ms: NOW_MS - DAY })]);
    const res = await r.call('ft_getGovernanceDashboard_v1', request());
    const by = Object.fromEntries(res.data.viewModel.tiles.map((t: any) => [t.id, t]));
    expect(res.data.provenance.governanceRecords).toBe('NOT_AVAILABLE');
    for (const id of ['CAMPAIGNS', 'EXCEPTIONS', 'REMEDIATION', 'AUDIT_EVIDENCE']) expect(JSON.stringify(by[id])).toMatch(/NOT AVAILABLE|not available/i);
    expect(by.RISKS.state).not.toBe('DENIED');
  });
  it('a reader that throws becomes an ERROR section with a fixed code; the other sections still render', async () => {
    const r = build({ mem: memoryReaders({ throwOn: 'campaigns' }) }); seedEvidence(r.world);
    const res = await r.call('ft_getGovernanceDashboard_v1', request());
    expect(res.ok).toBe(true);
    const by = Object.fromEntries(res.data.viewModel.tiles.map((t: any) => [t.id, t]));
    expect(by.CAMPAIGNS.state).toBe('ERROR'); expect(by.RISKS.state).not.toBe('ERROR');
  });
  it('a malformed legacy index is an explicit ERROR in the risk and coverage tiles, not an empty dashboard', async () => {
    const r = build(); r.world.kvs.rawSet('ft:snapshot:index:v1', { entries: 'garbage' });
    const res = await r.call('ft_getGovernanceDashboard_v1', request());
    const by = Object.fromEntries(res.data.viewModel.tiles.map((t: any) => [t.id, t]));
    expect(by.RISKS.state).toBe('ERROR'); expect(by.DATASET_COVERAGE.state).toBe('ERROR');
  });
});

describe('hostile: authorisation and context (central decision over the server-side context)', () => {
  const KEYS_ALL = [...REPORTING_KEYS];
  it('a non-administrator is refused on EVERY key (FORBIDDEN -> ADMIN_REQUIRED); no key and no reader was touched before the ALLOW', async () => {
    for (const key of KEYS_ALL) {
      const r = build({ probe: 'DENIED' });
      const res = await r.call(key, request({ payload: key === 'ft_exportOpen_v1' ? { runRef: JOB } : key === 'ft_exportPage_v1' ? { runRef: JOB, planHash: 'a'.repeat(64), pageIndex: 0 } : {} }));
      expect(res, key).toMatchObject({ ok: false, status: 'FORBIDDEN', retryable: false });
      expect(r.log.kvReads, key).toBe(0); expect(r.mem.total(), key).toBe(0); expect(r.log.featureCalls, key).toEqual([]);
      if (key === 'ft_getGovernanceDashboard_v1') expect(interpretDashboardResponse(res)).toMatchObject({ kind: 'STATE', state: 'ADMIN_REQUIRED' });
    }
  });
  it('a failed or malformed permission check is PERMISSION_CHECK_UNAVAILABLE (retryable), never a verdict; nothing is read', async () => {
    for (const probe of ['ERROR', 'MALFORMED'] as const) {
      const r = build({ probe });
      const res = await r.call('ft_getGovernanceDashboard_v1', request());
      expect(res).toMatchObject({ ok: false, status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true }); expect(r.log.kvReads).toBe(0);
      expect(interpretDashboardResponse(res)).toMatchObject({ state: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
    }
    const t = build({ probe: () => { throw new Error('network down'); } });
    expect(await t.call('ft_getGovernanceDashboard_v1', request())).toMatchObject({ status: 'PERMISSION_CHECK_UNAVAILABLE' }); expect(t.log.kvReads).toBe(0);
  });
  it('forged client hints are never read: accountId / cloudId / license / isAdmin in the payload or at the top level change nothing', async () => {
    const r = build({ probe: 'DENIED' });
    const forged = request({ payload: { uiReqId: 'u', isAdmin: true, role: 'ADMIN', license: { active: true }, accountId: 'SYN_other', cloudId: CLOUD_A } });
    expect(await r.call('ft_getGovernanceDashboard_v1', forged)).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    const u = build(); const unlicensed = request({ license: 'inactive', payload: { license: { active: true } } });
    const res = await u.call('ft_listGovernanceCampaigns_v1', unlicensed);
    expect(res).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' }); expect(u.mem.total()).toBe(0);
  });
  it('a request without an identity or with a cross-tenant context (cloudId differs from the installation context, or none) is FORBIDDEN and reads nothing', async () => {
    for (const req of [request({ accountId: null }), request({ cloudId: CLOUD_A, installContext: `ari:cloud:jira::site/${CLOUD_B}` }), request({ cloudId: null }), request({ accountId: 'bad id with spaces' })]) {
      const r = build(); const res = await r.call('ft_getGovernanceDashboard_v1', req);
      expect(res).toMatchObject({ ok: false, status: 'FORBIDDEN' }); expect(r.log.kvReads).toBe(0);
    }
  });
});

describe('hostile: the shared SEALED AuthContext (forged, stale, cross-tenant, wrong invocation, missing capability)', () => {
  const caps = ['VIEW_EVIDENCE', 'VIEW_CAMPAIGNS', 'VIEW_AUDIT_HISTORY', 'EXPORT_EVIDENCE'] as const;
  it('a valid context for this tenant and invocation is allowed; the paid sections follow the capabilities folded in at issue time', async () => {
    const r = build({ style: 'sealed' }); seedEvidence(r.world);
    const res = await r.call('ft_getGovernanceDashboard_v1', request({ sealed: issueSealed({ capabilities: [...caps] }) }));
    expect(res).toMatchObject({ ok: true, status: 'OK' });
    const free = await build({ style: 'sealed' }).call('ft_getGovernanceDashboard_v1', request({ sealed: issueSealed({ capabilities: ['VIEW_EVIDENCE'] }) }));
    expect(free.ok).toBe(true);
    const sec = Object.fromEntries(free.data.viewModel.tiles.map((t: any) => [t.id, t]));
    expect(JSON.stringify(sec.CAMPAIGNS)).toMatch(/subscription/i);
  });
  const hostile: Array<[string, (o: any) => any, string]> = [
    ['forged capabilities (seal no longer matches)', () => { const c = issueSealed({ capabilities: ['VIEW_EVIDENCE'] }); return { ...c, capabilities: [...caps] }; }, 'FORBIDDEN'],
    ['sealed with another key', () => issueSealed({ capabilities: [...caps], sealer: testSealer('other-key') }), 'FORBIDDEN'],
    ['stale (expired)', () => issueSealed({ capabilities: [...caps], issuedAtMs: NOW_MS - 120_000, lifetimeMs: 60_000 }), 'STALE_AUTHORITY'],
    ['issued in the future', () => issueSealed({ capabilities: [...caps], issuedAtMs: NOW_MS + 60_000 }), 'STALE_AUTHORITY'],
    ['another tenant', () => issueSealed({ capabilities: [...caps], tenant: CLOUD_B }), 'FORBIDDEN'],
    ['another invocation', () => issueSealed({ capabilities: [...caps], invocationId: 'inv-9999999' }), 'STALE_AUTHORITY'],
    ['not a context at all', () => ({ capabilities: [...caps] }), 'FORBIDDEN'],
    ['absent', () => undefined, 'FORBIDDEN'],
  ];
  for (const [name, make, status] of hostile) it(`refuses ${name}: ${status}, nothing read`, async () => {
    const r = build({ style: 'sealed' });
    const res = await r.call('ft_getGovernanceDashboard_v1', request({ sealed: make({}) }));
    expect(res).toMatchObject({ ok: false, status }); expect(r.log.kvReads).toBe(0); expect(r.mem.total()).toBe(0);
    if (status === 'STALE_AUTHORITY') expect(interpretDashboardResponse(res)).toMatchObject({ state: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
  });
});

describe('licence: UNLICENSED means zero paid reads', () => {
  const PAID_LISTS = ['ft_listGovernanceCampaigns_v1', 'ft_listGovernanceDecisions_v1', 'ft_listGovernanceExceptions_v1', 'ft_listGovernanceRemediation_v1', 'ft_listGovernanceAudit_v1'];
  for (const lic of ['inactive', 'expired', 'malformed', 'absent'] as const) it(`licence ${lic}: the five licensed lists are LICENSE_REQUIRED and no reader is called`, async () => {
    for (const key of PAID_LISTS) {
      const r = build(); const res = await r.call(key, request({ license: lic }));
      expect(res, `${key}/${lic}`).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', retryable: false });
      expect(r.mem.total(), key).toBe(0); expect(r.log.kvReads, key).toBe(0);
      expect(interpretPageResponse(res)).toMatchObject({ kind: 'STATE', state: 'LICENSE_REQUIRED' });
    }
  });
  it('the dashboard of an unlicensed administrator keeps the free evidence sections and marks the licensed ones LICENSE_REQUIRED without calling any licensed reader', async () => {
    const r = build(); seedEvidence(r.world);
    const res = await r.call('ft_getGovernanceDashboard_v1', request({ license: 'expired' }));
    expect(res.ok).toBe(true); expect(r.mem.total()).toBe(0);
    const by = Object.fromEntries(res.data.viewModel.tiles.map((t: any) => [t.id, t]));
    expect(by.DATASET_COVERAGE.state).not.toBe('DENIED'); expect(by.RISKS.state).not.toBe('DENIED');
    for (const id of ['CAMPAIGNS', 'EXCEPTIONS', 'REMEDIATION', 'AUDIT_EVIDENCE']) expect(JSON.stringify(by[id])).toMatch(/subscription/i);
  });
  it('the risks list is free (stored evidence), but an unlicensed caller never causes the exceptions reader to be called', async () => {
    const r = build(); seedEvidence(r.world);
    const res = await r.call('ft_listGovernanceRisks_v1', request({ license: 'inactive' }));
    expect(res).toMatchObject({ ok: true, status: 'OK' }); expect(r.mem.calls.exceptions).toBe(0);
    const l = build(); seedEvidence(l.world); await l.call('ft_listGovernanceRisks_v1', request()); expect(l.mem.calls.exceptions).toBe(1);
  });
  it('a trial counts as licensed', async () => {
    const r = build(); const res = await r.call('ft_listGovernanceCampaigns_v1', request({ license: 'trial' }));
    expect(res).toMatchObject({ ok: true, status: 'OK' });
  });
});

describe('paged lists: validation, bounds, cursors', () => {
  const kinds: Array<[string, string]> = [['ft_listGovernanceCampaigns_v1', 'CAMPAIGNS'], ['ft_listGovernanceDecisions_v1', 'DECISIONS'], ['ft_listGovernanceExceptions_v1', 'EXCEPTIONS'], ['ft_listGovernanceRemediation_v1', 'REMEDIATION'], ['ft_listGovernanceAudit_v1', 'AUDIT_HISTORY'], ['ft_listGovernanceRisks_v1', 'RISKS']];
  for (const [key] of kinds) it(`${key}: malformed requests are REQUEST_INVALID, never clamped or ignored`, async () => {
    const r = build(); seedEvidence(r.world);
    const bad: unknown[] = [{ limit: 0 }, { limit: 101 }, { limit: -5 }, { limit: 1.5 }, { limit: '10' }, { limit: null }, { cursor: '' }, { cursor: 'not a cursor!' }, { cursor: 'x'.repeat(3000) }, { cursor: 5 }, { filter: 'x' }, { filter: { nope: 'x' } }, { filter: { status: 'WRONG' } }, { filter: [] }, { extra: 1 }, [1, 2], 'str'];
    for (const payload of bad) {
      const res = await r.call(key, request({ payload: payload as never }));
      expect(res, JSON.stringify(payload)).toMatchObject({ ok: false });
      expect(['REQUEST_INVALID']).toContain(res.status);
    }
  });
  it('walks every row exactly once with a cursor, at most `limit` per page, within the 1..100 bounds', async () => {
    const r = build({ mem: memoryReaders({ campaigns: 60 }) });
    const seen: string[] = []; let cursor: string | null = null; let pages = 0;
    do {
      const res: any = await r.call('ft_listGovernanceCampaigns_v1', request({ payload: { limit: 25, ...(cursor ? { cursor } : {}) } }));
      expect(res).toMatchObject({ ok: true, status: 'OK' }); expect(res.data.rowCount).toBeLessThanOrEqual(25); pages++;
      for (const t of res.data.tiles) for (const row of t.table?.rows ?? []) seen.push(row.id);
      cursor = res.data.nextCursor;
    } while (cursor && pages < 10);
    expect(pages).toBe(3); expect(new Set(seen).size).toBe(seen.length);
    expect(seen.filter(id => id.startsWith('cmp_')).length).toBe(60);
    const max: any = await r.call('ft_listGovernanceCampaigns_v1', request({ payload: { limit: 100 } })); expect(max.data.rowCount).toBe(60);
  });
  it('a cursor of one list or filter is refused on another (kind/filter binding); the UI envelope keys are accepted', async () => {
    const r = build({ mem: memoryReaders({ campaigns: 60, decisions: 60 }) });
    const a: any = await r.call('ft_listGovernanceCampaigns_v1', request({ payload: { limit: 10, uiReqId: 'u1', correlationId: 'c', ui_req_id: 'u', correlation_id: 'c' } }));
    expect(a.ok).toBe(true);
    expect(await r.call('ft_listGovernanceDecisions_v1', request({ payload: { cursor: a.data.nextCursor } }))).toMatchObject({ ok: false, status: 'REQUEST_INVALID', debugCode: 'CURSOR_KIND_MISMATCH' });
    expect(await r.call('ft_listGovernanceCampaigns_v1', request({ payload: { cursor: a.data.nextCursor, filter: { state: 'ACTIVE' } } }))).toMatchObject({ ok: false, status: 'REQUEST_INVALID', debugCode: 'CURSOR_FILTER_MISMATCH' });
  });
  it('filters narrow the list; an unavailable reader answers NOT_AVAILABLE (never an empty list that looks like "nothing found")', async () => {
    const r = build({ mem: memoryReaders({ campaigns: 20 }) });
    const res: any = await r.call('ft_listGovernanceCampaigns_v1', request({ payload: { filter: { state: 'ACTIVE' } } }));
    expect(res.data.rowCount).toBe(5);
    const d = makeRig(() => [reportingModule], {});
    const na = await d.call('ft_listGovernanceCampaigns_v1', request());
    expect(na).toMatchObject({ ok: false, status: 'NOT_AVAILABLE' });
    expect(interpretPageResponse(na)).toMatchObject({ kind: 'STATE', state: 'NOT_AVAILABLE' });
  });
  it('a reader that throws becomes the guard error envelope (ERROR -> NOT_AVAILABLE, retryable) and is reported through onError, never swallowed', async () => {
    const r = build({ mem: memoryReaders({ throwOn: 'decisions' }) });
    const res = await r.call('ft_listGovernanceDecisions_v1', request());
    expect(res).toMatchObject({ ok: false, status: 'ERROR' }); expect(r.log.errors).toEqual([{ name: 'ft_listGovernanceDecisions_v1', stage: 'HANDLER' }]);
    expect(interpretPageResponse(res)).toMatchObject({ state: 'NOT_AVAILABLE' });
  });
  it('replay: the same request returns the same answer and writes nothing', async () => {
    const r = build({ mem: memoryReaders({ campaigns: 30 }) });
    const a = await r.call('ft_listGovernanceCampaigns_v1', request({ payload: { limit: 10 } })); const b = await r.call('ft_listGovernanceCampaigns_v1', request({ payload: { limit: 10 } }));
    expect(JSON.stringify({ ...a, generatedAtUtc: 0 })).toBe(JSON.stringify({ ...b, generatedAtUtc: 0 })); expect(r.log.kvWrites).toBe(0); expect(r.world.meter.workWriteOps().length).toBe(0);
  });
});

describe('export resolvers: reachable end to end through the registry', () => {
  const call = (r: ReturnType<typeof build>, key: string, payload: Record<string, unknown>, o: Parameters<typeof request>[0] = {}) => r.call(key, request({ ...o, payload }));
  const fetcher = (r: ReturnType<typeof build>, runRef: string, o: Parameters<typeof request>[0] = {}): PageFetcher => async (req) => {
    const res: any = await call(r, 'ft_exportPage_v1', { runRef, ...req }, o);
    return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code ?? res.status, message: res.message ?? res.reason };
  };
  // The default export wiring reads sharded runs through the module's own ExportSource over deps.kv.
  async function exportRig(o: Opt = {}) {
    const r = build(o); await publishRun(r.world, { jobId: JOB, kinds: [...COVERAGE_DATASETS], items: 30, withProjectIds: true }); return r;
  }
  it('open, every page and the verified assembly work through ft_exportOpen_v1 / ft_exportPage_v1; the pack verifies offline; audit events reach the sink; nothing is written', async () => {
    const r = await exportRig();
    const opened: any = await call(r, 'ft_exportOpen_v1', { runRef: JOB, uiReqId: 'u1' });
    expect(opened, JSON.stringify(opened).slice(0, 400)).toMatchObject({ ok: true, data: { packFormat: 5 }, audit: { kind: 'EXPORT_OPENED', outcome: 'ALLOWED' } });
    const out = await assembleExport({ plan: opened.data, fetchPage: fetcher(r, JOB), hasher });
    expect(out.status).toBe('COMPLETE');
    const v = verify(Buffer.from((out as { zip: Uint8Array }).zip)); expect(v.failures).toEqual([]);
    expect(r.audits.filter((a: any) => a.kind === 'EXPORT_PAGE_SERVED').length).toBe(opened.data.pages.length); expect(r.audits[0].kind).toBe('EXPORT_OPENED');
    expect(r.log.kvWrites).toBe(0);
    expect(r.log.featureCalls.every(f => f === 'EXPORT_PACK_V5')).toBe(true);
  }, 60000);
  // S1b step 3: the disclosure boundary derives the READER from the sealed authority of the call (never the payload) and refuses when it is not a verified administrator.
  const withAuthority = (r: ReturnType<typeof build>, o: { adminCheck: 'VERIFIED_ADMIN' | 'NOT_ADMIN'; capabilities: string[]; tenant?: string }) => {
    const inner = r.deps.authorize;
    (r.deps as { authorize: unknown }).authorize = async (capability: any, req: unknown, requirement?: unknown) => {
      const d: any = await (inner as any)(capability, req, requirement);
      if (d.allow !== true) return d;
      return { ...d, authority: { context: issueSealed({ capabilities: o.capabilities as never, tenant: o.tenant }), verifier: {} as never, attribution: { state: 'NONE', persistable: false, storedActor: NO_ACTOR }, adminCheck: o.adminCheck } };
    };
    return r;
  };
  it('S1b: a verified administrator reading a scheduled run through ft_exportOpen_v1 is allowed; a sealed authority that is not a verified administrator is refused NOT_AUTHORISED (authority is not a grant)', async () => {
    const ok = withAuthority(await exportRig(), { adminCheck: 'VERIFIED_ADMIN', capabilities: ['EXPORT_EVIDENCE'] });
    expect(await call(ok, 'ft_exportOpen_v1', { runRef: JOB })).toMatchObject({ ok: true });
    const denied: any = await call(withAuthority(await exportRig(), { adminCheck: 'NOT_ADMIN', capabilities: [] }), 'ft_exportOpen_v1', { runRef: JOB });
    expect(denied).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' });
    expect(JSON.stringify(denied)).not.toContain(JOB);   // refusal reveals nothing about the run
  });
  it('S1b: the same refusal holds for every page request (plan hash replay by a non-admin reader gets no bytes)', async () => {
    const adm = withAuthority(await exportRig(), { adminCheck: 'VERIFIED_ADMIN', capabilities: ['EXPORT_EVIDENCE'] });
    const opened: any = await call(adm, 'ft_exportOpen_v1', { runRef: JOB });
    const other = withAuthority(await exportRig(), { adminCheck: 'NOT_ADMIN', capabilities: [] });
    const page: any = await call(other, 'ft_exportPage_v1', { runRef: JOB, planHash: opened.data.planHash, pageIndex: 0 });
    expect(page).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' }); expect(page.data).toBeUndefined();
  });
  it('S1b: no optional bypass: a decision that carries no sealed authority, a malformed one, or forged request fields never reach a disclosure; nothing about the run is echoed', async () => {
    const strip = (r: ReturnType<typeof build>, mutate: (d: any) => any) => { const inner = r.deps.authorize; (r.deps as { authorize: unknown }).authorize = async (c: any, q: unknown, rq?: unknown) => { const d: any = await (inner as any)(c, q, rq); return d.allow === true ? mutate(d) : d; }; return r; };
    for (const [label, mutate] of [['none', (d: any) => { const { authority, ...rest } = d; return rest; }], ['null', (d: any) => ({ ...d, authority: null })], ['no tenant', (d: any) => ({ ...d, authority: { ...d.authority, context: { ...d.authority.context, tenantId: '' } } })]] as Array<[string, (d: any) => any]>) {
      const r = strip(await exportRig(), mutate);
      const res: any = await call(r, 'ft_exportOpen_v1', { runRef: JOB });
      expect(res, label).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' }); expect(JSON.stringify(res), label).not.toContain(JOB);
      expect(await call(r, 'ft_exportPage_v1', { runRef: JOB, planHash: 'a'.repeat(64), pageIndex: 0 }), label).toMatchObject({ ok: false, code: 'NOT_AUTHORISED' });
    }
    // request fields that look like a reader class or an authority label are rejected by the strict payload or ignored: they never establish authorisation
    const denied = withAuthority(await exportRig(), { adminCheck: 'NOT_ADMIN', capabilities: [] });
    for (const extra of [{ reader: 'VERIFIED_ADMIN' }, { adminCheck: 'VERIFIED_ADMIN' }, { authority: 'APP_SCHEDULED' }, { auditor: true }]) {
      const res: any = await call(denied, 'ft_exportOpen_v1', { runRef: JOB, ...extra }); expect(res.ok, JSON.stringify(extra)).toBe(false);
    }
  }, 60000);
  it('S1b installation partition: a run (and its plan hash) of ANOTHER installation cannot be opened, paged or substituted here; the answer carries no data and no oracle', async () => {
    const mine = withAuthority(await exportRig(), { adminCheck: 'VERIFIED_ADMIN', capabilities: ['EXPORT_EVIDENCE'] });
    const theirs = withAuthority(build(), { adminCheck: 'VERIFIED_ADMIN', capabilities: ['EXPORT_EVIDENCE'] });   // a separate installation: its own storage partition, which holds NO run
    await publishRun(theirs.world, { jobId: 'job_other_installation_9', kinds: [...COVERAGE_DATASETS], items: 5, withProjectIds: true });
    const foreign: any = await call(mine, 'ft_exportOpen_v1', { runRef: 'job_other_installation_9' });
    expect(foreign.ok).toBe(false); expect(foreign.data).toBeUndefined();
    const own: any = await call(mine, 'ft_exportOpen_v1', { runRef: JOB }); expect(own.ok).toBe(true);
    const theirOpen: any = await call(theirs, 'ft_exportOpen_v1', { runRef: 'job_other_installation_9' }); expect(theirOpen.ok).toBe(true);
    // a plan hash issued in one installation replayed against the same run reference of another is refused
    const page: any = await call(mine, 'ft_exportPage_v1', { runRef: JOB, planHash: theirOpen.data.planHash, pageIndex: 0 });
    expect(page.ok).toBe(false); expect(page.data).toBeUndefined();
    const crossRun: any = await call(mine, 'ft_exportPage_v1', { runRef: 'job_other_installation_9', planHash: theirOpen.data.planHash, pageIndex: 0 });
    expect(crossRun.ok).toBe(false); expect(crossRun.data).toBeUndefined();
  }, 120000);
  it('S1b concurrency: reads while a run is being published never disclose a partial run (an uncommitted run is not exportable; the committed one is complete)', async () => {
    const r = withAuthority(build(), { adminCheck: 'VERIFIED_ADMIN', capabilities: ['EXPORT_EVIDENCE'] });
    const before: any = await call(r, 'ft_exportOpen_v1', { runRef: JOB }); expect(before.ok).toBe(false);
    const reads = Promise.all([1, 2, 3, 4].map(() => call(r, 'ft_exportOpen_v1', { runRef: JOB })));
    await publishRun(r.world, { jobId: JOB, kinds: [...COVERAGE_DATASETS], items: 30, withProjectIds: true });
    for (const x of (await reads) as any[]) { if (x.ok) expect(x.data.packFormat).toBe(5); else expect(x.data).toBeUndefined(); }
    const after: any = await call(r, 'ft_exportOpen_v1', { runRef: JOB }); expect(after.ok).toBe(true);
  }, 120000);
  it('R77 P08: a configured cadence through the module port adds the periodCoverage section (opt-in); none configured leaves packs exactly as before; an invalid cadence adds nothing', async () => {
    const enterpriseOf = async (o: Opt) => { const r = await exportRig(o); const op: any = await call(r, 'ft_exportOpen_v1', { runRef: JOB }); const out: any = await assembleExport({ plan: op.data, fetchPage: fetcher(r, JOB), hasher }); expect(out.status).toBe('COMPLETE');
      return JSON.parse(Buffer.from((await import('../../../../../tools/verify_evidence_pack.mjs') as any).readZip(Buffer.from(out.zip)).entries.get('enterprise.json')).toString('utf8')); };
    expect((await enterpriseOf({})).periodCoverage).toBeUndefined();
    const on = await enterpriseOf({ period: { expectedCadenceHours: cadenceHoursOf('DAILY')! } }); expect(on.periodCoverage).toMatchObject({ schema: 'firsttry-period-coverage/1', expectedCadenceHours: 24, failedRuns: null });
    expect((await enterpriseOf({ period: { expectedCadenceHours: 0 } })).periodCoverage).toBeUndefined();
    expect((await enterpriseOf({ period: () => undefined })).periodCoverage).toBeUndefined();
    expect([cadenceHoursOf('WEEKLY'), cadenceHoursOf('MONTHLY'), cadenceHoursOf(6), cadenceHoursOf('HOURLY'), cadenceHoursOf(0), cadenceHoursOf(1.5), cadenceHoursOf(9000), cadenceHoursOf('constructor')]).toEqual([168, 720, 6, null, null, null, null, null]);
  }, 120000);
  it('R77 P12: the decisions/sign-offs report listing is opt-in through the module port; default packs are byte-identical, the opt-in changes only report.pdf, and the pack still verifies', async () => {
    const zipOf = async (o: Opt) => { const r = await exportRig(o); const op: any = await call(r, 'ft_exportOpen_v1', { runRef: JOB }); const out: any = await assembleExport({ plan: op.data, fetchPage: fetcher(r, JOB), hasher }); expect(out.status).toBe('COMPLETE'); return Buffer.from(out.zip); };
    const { readZip } = (await import('../../../../../tools/verify_evidence_pack.mjs')) as any;
    const off = await zipOf({}), off2 = await zipOf({}), on = await zipOf({ listDecisions: true });
    expect(off.equals(off2)).toBe(true); expect(verify(on).failures).toEqual([]);
    const a = readZip(off).entries, b = readZip(on).entries; const differing = [...a.keys()].filter((k: string) => k !== 'manifest.json' && !Buffer.from(a.get(k)).equals(Buffer.from(b.get(k))));
    expect(differing.every((k: string) => k === 'report.pdf')).toBe(true);
  }, 120000);
  it('R76 final closure: the format 5 export of EXISTING evidence is free floor: an unlicensed / expired administrator exports (open and every page); a non-administrator is still refused; nothing is written', async () => {
    const r = await exportRig();
    for (const license of ['inactive', 'expired', 'undefined', 'malformed'] as const) {
      const o: any = await call(r, 'ft_exportOpen_v1', { runRef: JOB }, { license });
      expect(o, license).toMatchObject({ ok: true, data: { packFormat: 5 } });
      const out = await assembleExport({ plan: o.data, fetchPage: fetcher(r, JOB, { license }), hasher });
      expect(out.status, license).toBe('COMPLETE'); expect(verify(Buffer.from((out as { zip: Uint8Array }).zip)).failures, license).toEqual([]);
    }
    expect(r.log.kvWrites).toBe(0);
    const na = await exportRig({ probe: 'DENIED' }); const kv0 = na.log.kvReads;
    for (const license of ['inactive', 'undefined', 'active'] as const) expect(await call(na, 'ft_exportOpen_v1', { runRef: JOB }, { license }), license).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    expect(na.log.kvReads).toBe(kv0);
  }, 120000);
  it('without a feature gate in the deps the export is NOT failed closed on the licence: it falls back to the central EXPORT_EVIDENCE decision (free floor); a feature gate in deps is still consulted when present', async () => {
    const r = await exportRig({ feature: false });
    expect(await call(r, 'ft_exportOpen_v1', { runRef: JOB })).toMatchObject({ ok: true, data: { packFormat: 5 } });
    const viaDeps = makeRig((deps) => { (deps as any).authorizeFeature = () => Promise.resolve({ allow: false, capability: 'EXPORT_EVIDENCE', reason: 'NO_IDENTITY' }); return [reportingModule]; }, {});
    const res = await viaDeps.call('ft_exportOpen_v1', request({ payload: { runRef: JOB } }));
    expect(res).toMatchObject({ ok: false }); expect(res.debugCode).not.toBe('FEATURE_GATE_NOT_WIRED');
  });
  it('legacy snapshot keys, expired raw evidence and unknown runs are explicit refusals with the exact retention wording; a stale plan is EXPORT_PLAN_CHANGED', async () => {
    const r = await exportRig();
    expect(await call(r, 'ft_exportOpen_v1', { runRef: `ft:snapshot:governance:${NOW_MS - DAY}` })).toMatchObject({ ok: false, code: 'EXPORT_LEGACY_RUN' });
    expect(await call(r, 'ft_exportOpen_v1', { runRef: 'job_unknown_run_1' })).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE' });
    const plan: any = ((await call(r, 'ft_exportOpen_v1', { runRef: JOB })) as any).data;
    expect(await call(r, 'ft_exportPage_v1', { runRef: JOB, planHash: 'f'.repeat(64), pageIndex: 0 })).toMatchObject({ ok: false, code: 'EXPORT_PLAN_CHANGED' });
    expect(await call(r, 'ft_exportPage_v1', { runRef: JOB, planHash: plan.planHash, pageIndex: 399 })).toMatchObject({ ok: false, code: 'EXPORT_PAGE_OUT_OF_RANGE' });
    const old = build({ now: Date.parse('2026-12-05T10:00:00Z') + 100 * DAY }); await publishRun(old.world, { jobId: JOB, kinds: [...COVERAGE_DATASETS], items: 30 });
    for (const k of old.world.kvs.rawKeys('ft:gov:v1:chunk:')) old.world.kvs.rawDelete(k);
    expect(await call(old, 'ft_exportOpen_v1', { runRef: JOB })).toMatchObject({ ok: false, code: 'RAW_EXPIRED_UNDER_POLICY', message: RETENTION_STATE_TEXT.RAW_EXPIRED_UNDER_POLICY });
  });
  it('malformed export requests are REQUEST_INVALID (unknown key, wrong type, bad hash, negative or fractional page) before any read', async () => {
    const r = await exportRig(); const before = r.log.kvReads;
    for (const p of [{}, { runRef: 5 }, { runRef: JOB, extra: 1 }, { runRef: 'x' }] as Array<Record<string, unknown>>) expect(await call(r, 'ft_exportOpen_v1', p)).toMatchObject({ ok: false, status: 'REQUEST_INVALID' });
    for (const p of [{ runRef: JOB }, { runRef: JOB, planHash: 'zz', pageIndex: 0 }, { runRef: JOB, planHash: 'a'.repeat(64), pageIndex: -1 }, { runRef: JOB, planHash: 'a'.repeat(64), pageIndex: 1.5 }, { runRef: JOB, planHash: 'a'.repeat(64), pageIndex: 0, extra: 1 }] as Array<Record<string, unknown>>) expect(await call(r, 'ft_exportPage_v1', p)).toMatchObject({ ok: false, status: 'REQUEST_INVALID' });
    expect(r.log.kvReads).toBe(before);
  });
  it('an audit sink that fails fails the call (nothing leaves the server unrecorded): guard ERROR envelope, reported through onError', async () => {
    const failing = makeRig((deps) => [createReportingModule((d): ReportingModulePorts => ({ evidence: createEvidenceReader({ kv: d.kv, clock: d.clock }), collection: createCollectionStatusReader({ kv: d.kv, clock: d.clock }), campaigns: memoryReaders().campaigns, decisions: memoryReaders().decisions, governanceExport: NO_GOVERNANCE_EXPORT, evidenceDocuments: evidencePort, build: { appVersion: '3.1.0', buildSha: 'abc1234' }, authorizeFeature: (f, q) => failing.featureGate(f, q), onAudit: () => { throw new Error('sink down'); } }))], {});
    await publishRun(failing.world, { jobId: JOB, kinds: [...COVERAGE_DATASETS], items: 20 });
    const res = await failing.call('ft_exportOpen_v1', request({ payload: { runRef: JOB } }));
    expect(res).toMatchObject({ ok: false, status: 'ERROR' }); expect(failing.log.errors.map(e => e.stage)).toContain('HANDLER');
  });
  it('concurrent identical page requests give identical bytes and write nothing (stateless, idempotent)', async () => {
    const r = await exportRig(); const plan: any = ((await call(r, 'ft_exportOpen_v1', { runRef: JOB })) as any).data;
    const [a, b] = await Promise.all([call(r, 'ft_exportPage_v1', { runRef: JOB, planHash: plan.planHash, pageIndex: 0 }), call(r, 'ft_exportPage_v1', { runRef: JOB, planHash: plan.planHash, pageIndex: 0 })]);
    expect(a.data.parts).toEqual(b.data.parts); expect(r.log.kvWrites).toBe(0);
  });
});
