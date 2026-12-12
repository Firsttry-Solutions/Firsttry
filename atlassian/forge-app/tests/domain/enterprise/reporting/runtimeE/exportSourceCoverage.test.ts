/** R76 PACKINTEG C6.5: the signed coverage manifest describes exactly the delivered bytes, also under concurrent change during export. SIMULATED stores; real source, protocol, assembler and verifier. */
import { describe, it, expect, beforeAll } from 'vitest';
import { webcrypto } from 'node:crypto';
import { createExportSource, type EvidenceDocumentPort, type PackCoverageDeps } from '../../../../../src/infra/enterprise/exportSource';
import { exportOpen, exportPage, type ExportDeps } from '../../../../../src/domain/enterprise/reporting/exportProtocol';
import { assembleExport, type Hasher, type PageFetcher } from '../../../../../src/domain/enterprise/reporting/exportAssembler';
import type { ExportPlan } from '../../../../../src/domain/enterprise/reporting/exportPlan';
import type { AuthDecision } from '../../../../../src/domain/enterprise/sharedContracts';
import type { GovernanceExportReader } from '../../../../../src/domain/enterprise/reporting/readerPorts';
import { contentHashOf } from '../../../../../src/domain/enterprise/canonical';
import { signingKeyInfo } from '../../../../../src/domain/enterprise/receiptSignature';
import { mkWorldE, kvOfWorld, publishRun, clockAt, NOW_MS, TENANT, COVERAGE_DATASETS } from '../../../../support/runtimeE/seed.mts';
import { buildEvidenceDocument } from '../../../../../src/export/evidencePack';
import { coverageObject, syntheticSnapshot, governanceInputs } from '../../../../support/reporting/fixtures.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer, o?: any) => any;
beforeAll(async () => { verify = ((await import('../../../../../tools/verify_evidence_pack.mjs')) as any).verifyPack; });
const ALLOW: AuthDecision = { allow: true, capability: 'EXPORT_EVIDENCE' };
const hasher: Hasher = { sha256Hex: async (b) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const JOB = 'job_runtime_e_cov1'; const SEED = 'ab'.repeat(32);
const D = (c: string) => c.repeat(64);

async function rig(o: { mutateAfterReads?: number; always?: boolean; key?: boolean | 'throws'; historyThrows?: boolean } = {}) {
  const w = mkWorldE(); await publishRun(w, { jobId: JOB, kinds: [...COVERAGE_DATASETS], items: 10, withProjectIds: true });
  const st = { decisions: 3, reads: 0 };
  const gov: GovernanceExportReader = { enterpriseInputs: async () => { const g = governanceInputs({ decisions: st.decisions }); st.reads++; if (o.always || st.reads === (o.mutateAfterReads ?? 0)) st.decisions++; return g; } };
  const evidence: EvidenceDocumentPort = { evidenceDocument: async (_r, ctx) => buildEvidenceDocument(syntheticSnapshot(TENANT, coverageObject({})), ctx) };
  const used: string[] = [];
  const coverage: PackCoverageDeps = {
    installationDigest: D('a'), scope: { classes: ['ALL'], projectIds: 'ALL', campaignIds: 'ALL', viewerRestricted: false, delegationRef: null },
    signingMaterial: o.key === 'throws' ? async () => { throw new Error('SECRET_STORE_DOWN'); } : o.key === false ? async () => null : async () => ({ seedHex: SEED, generation: 1 }),
    heads: async () => ({ pinnedHeads: [{ ledger: 'GOVERNANCE', head: contentHashOf({ n: st.decisions }), count: st.decisions }], pending: { auditPending: 1, migrationPending: 0 } }),
    onKeyUse: async (i) => { if (o.historyThrows) throw new Error('HISTORY_DOWN'); used.push(i.keyId); },
  };
  const source = createExportSource({ kv: kvOfWorld(w), clock: clockAt(NOW_MS), evidence, governance: gov, build: { appVersion: '3.1.0', buildSha: 'abc1234' }, coverage });
  const deps: ExportDeps = { source, clock: clockAt(NOW_MS), auth: ALLOW };
  const fetcher = (runRef = JOB): PageFetcher => async (req) => { const r = await exportPage(deps, { runRef, ...req }); return r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code, message: r.message }; };
  return { st, deps, used, fetcher, source };
}
const deliver = async (r: Awaited<ReturnType<typeof rig>>) => { const plan = ((await exportOpen(r.deps, { runRef: JOB })) as any).data as ExportPlan; const out: any = await assembleExport({ plan, fetchPage: r.fetcher(), hasher }); return { plan, out }; };

describe('format 6 through the real export protocol', () => {
  it('delivers a signed format 6 pack: manifest counts/digests equal the delivered bytes; pending counts and pinned heads declared; key use recorded (public info only)', async () => {
    const r = await rig(); const { out } = await deliver(r); expect(out.status).toBe('COMPLETE');
    const v = verify(Buffer.from(out.zip)); expect(v.failures).toEqual([]); expect(v.formatVersion).toBe(6);
    expect(v.dimensions.AUTHENTICITY).toMatchObject({ status: 'UNVERIFIED_KEY_PROVENANCE', fingerprint: signingKeyInfo(SEED, 1).fingerprint });
    expect(v.dimensions.DECLARED_COVERAGE.pending).toEqual({ auditPending: 1, migrationPending: 0 });
    expect([...new Set(r.used)]).toEqual([signingKeyInfo(SEED, 1).keyId]); expect(Buffer.from(out.zip).includes(Buffer.from(SEED))).toBe(false);
  }, 60000);
  it('a change DURING the read of the build set is detected (heads differ) and the export retries on a consistent set: manifest == delivered content', async () => {
    const r = await rig({ mutateAfterReads: 1 }); const { out } = await deliver(r);
    expect(out.status).toBe('COMPLETE'); expect(r.st.reads).toBeGreaterThanOrEqual(2);
    const v = verify(Buffer.from(out.zip)); expect(v.failures).toEqual([]);
    expect(v.dimensions.DECLARED_COVERAGE.status).toBe('VERIFIED');
  }, 60000);
  it('continuous concurrent change => the export fails (CONCURRENT_CHANGE_DURING_EXPORT), never a mismatching pack', async () => {
    const r = await rig({ always: true }); const opened: any = await exportOpen(r.deps, { runRef: JOB });
    expect(opened.ok).toBe(false); expect(JSON.stringify(opened)).toContain('CONCURRENT_CHANGE_DURING_EXPORT');
  }, 60000);
  it('a change between open and page makes the plan stale (EXPORT_PLAN_CHANGED): pages of two different snapshots are never mixed', async () => {
    const r = await rig(); const plan = ((await exportOpen(r.deps, { runRef: JOB })) as any).data as ExportPlan;
    r.st.decisions++;
    const p: any = await exportPage(r.deps, { runRef: JOB, planHash: plan.planHash, pageIndex: 0 });
    expect(p.ok).toBe(false); expect(p.code).toBe('EXPORT_PLAN_CHANGED');
  }, 60000);
  it('no signing key: the pack is delivered UNSIGNED with the reason, never silently signed with nothing; a pin demand then fails', async () => {
    const r = await rig({ key: false }); const { out } = await deliver(r);
    const v = verify(Buffer.from(out.zip)); expect(v.ok).toBe(true); expect(v.dimensions.AUTHENTICITY).toMatchObject({ status: 'NOT_SIGNED', reason: 'SIGNING_KEY_UNAVAILABLE' });
    expect(verify(Buffer.from(out.zip), { trustedFingerprints: [signingKeyInfo(SEED, 1).fingerprint] }).ok).toBe(false);
  }, 60000);
  it('a signing key that cannot be READ is declared SIGNING_KEY_READ_FAILED in the pack (not the generic no-key reason); SF-P1', async () => {
    const r = await rig({ key: 'throws' }); const { out } = await deliver(r);
    const v = verify(Buffer.from(out.zip)); expect(v.dimensions.AUTHENTICITY).toMatchObject({ status: 'NOT_SIGNED', reason: 'SIGNING_KEY_READ_FAILED' });
  }, 60000);
  it('a key-history write failure keeps the pack signed but is reported by the source load (KEY_HISTORY_NOT_RECORDED); SF-P1', async () => {
    const r = await rig({ historyThrows: true });
    const loaded: any = await r.source.load(JOB);
    expect(loaded.ok).toBe(true); expect(loaded.diagnostics).toEqual(['KEY_HISTORY_NOT_RECORDED']);
    expect((await rig().then((x) => x.source.load(JOB)) as any).diagnostics).toBeUndefined();
  }, 60000);
});
