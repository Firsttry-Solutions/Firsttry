/**
 * R76G hostile CROSS-FEATURE tests, through the real registry / guard / handlers, the fake KVS and the real export protocol, with the real offline verifiers.
 * Features combined: licence lapse x delegated export x identity erasure x historical transformation x audit persistence x signed export verification x concurrency x interrupted-operation recovery.
 * Synthetic actors only. Evidence class: CI_PROVEN locally (simulated storage); not hosted.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedExportWorld, exportBytes, who, type RigWorld } from '../support/runtime/signedExportRig.mts';
import { LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { CLOUD_A } from '../support/enterprise/runtime.mts';
import { createReceiptKeyStore } from '../../src/infra/enterprise/receiptSigningKey';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';
import { verifyScopedExtract } from '../../src/domain/enterprise/reporting/scopedExtractSigning';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer, o?: any) => any; let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
const DAY = 86_400_000;
const secrets = () => { const m = new Map<string, unknown>(); return { m, port: { async get(k: string) { return m.get(k); }, async createOnly(k: string, v: string) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k: string) { m.delete(k); } } }; };
const entries = (zip: Buffer): Record<string, Buffer> => Object.fromEntries([...readZip(zip).entries.entries()]);
const textOf = (f: Record<string, Buffer>): string => Object.entries(f).filter(([p]) => !/\.pdf$/.test(p)).map(([, b]) => b.toString('utf8')).join('\n');
const rand = { bytes: (n: number) => new Uint8Array(n) };

async function xworld(tag: string, extra: Record<string, unknown> = {}) {
  const sec = secrets(); const hist = createInMemoryKeyHistoryStore();
  const w = await seedExportWorld(tag, `installation-${tag}`, { signedExport: 'ON', auditors: 'ON', signing: { secrets: sec.port, keyHistory: hist }, extra: { consent: true, ...extra } as never });
  const a = w.a; const admin = (k: string, p: Record<string, unknown> = {}, name = 'admin_0001') => { a.transport.script = 'ADMIN'; return a.call(k, p, who(name)); };
  const aud = async (k: string, p: Record<string, unknown> = {}) => { a.transport.script = 'NOT_ADMIN'; try { return await a.call(k, p, who('auditor')); } finally { a.transport.script = 'ADMIN'; } };
  const fp = async () => (await createReceiptKeyStore(sec.port, rand).info())?.fingerprint ?? (await exportBytes(w), (await createReceiptKeyStore(sec.port, rand).info())!.fingerprint);
  const grant = (over: Record<string, unknown> = {}) => admin('ft_auditorGrant_v1', { requestId: `grant-request-${tag}-${Math.random().toString(36).slice(2, 8)}`, accountId: 'SYN_auditor', classes: ['SNAPSHOTS', 'PACKS'], exportAllowed: true, expiresAtUtc: new Date(a.rt.ports.clock.nowMs() + 10 * DAY).toISOString(), ...over });
  const extractOf = async () => { a.transport.script = 'NOT_ADMIN'; try { return await exportBytes(w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] }); } finally { a.transport.script = 'ADMIN'; } };
  const erase = async (target = 'ALL') => { const pv = await admin('ft_privacyErasePreview_v1', { target }); expect(pv.ok, JSON.stringify(pv).slice(0, 300)).toBe(true); let r: any = await admin('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' }); for (let i = 0; i < 80 && r?.ok && r.data.status === 'IN_PROGRESS'; i++) r = await admin('ft_privacyEraseContinue_v1', {}); return { pv, r }; };
  return { w, a, sec, hist, admin, aud, fp, grant, extractOf, erase };
}
beforeAll(async () => { const m: any = await import('../../tools/verify_evidence_pack.mjs'); verify = m.verifyPack; readZip = m.readZip; });

describe('X1: identity erasure, then delegated and owner exports', () => {
  it('no identity in any file of either export, the audit chain still verifies, the receipt reports per-class states (never a bare success), and both signatures verify over the FINAL redacted content', async () => {
    const x = await xworld('x1'); expect(await x.grant()).toMatchObject({ ok: true });
    const before = await x.erase(); expect(before.r?.ok, JSON.stringify(before.r).slice(0, 400)).toBe(true);
    expect(['COMPLETED']).toContain(before.r.data.status);
    expect(before.r.data.receipt.result).toBe('ERASURE_INCOMPLETE');   // never a bare success: the hashed v1 assignee reference is an explicit EXPORT_REDACTION class state
    expect(before.r.data.receipt.classStates).toContainEqual(expect.objectContaining({ classId: 'REVIEW_ITEM_ASSIGNEE_V1', state: 'EXPORT_REDACTION', complete: false }));
    expect(before.r.data.receipt.classStates).toContainEqual(expect.objectContaining({ classId: 'AUDITOR_GRANT_LEDGER', state: 'ERASED', complete: true }));
    const owner = await exportBytes(x.w); expect(owner.zip, JSON.stringify(owner.open).slice(0, 300)).not.toBeNull();
    // erasing every identity also erases the auditor's pseudonym in the grant ledger: an erased grant grants NOTHING (no resurrection through a stale grant)
    const refused = await x.extractOf(); expect(refused.zip).toBeNull(); expect(refused.open.ok).toBe(false);
    expect(await x.grant({ requestId: 'grant-request-regrant-1' })).toMatchObject({ ok: true });   // an explicit new grant is a new act of an administrator
    const ext = await x.extractOf(); const fp = await x.fp(); expect(ext.zip, JSON.stringify(ext.open).slice(0, 300)).not.toBeNull();
    const of = entries(owner.zip!), ef = entries(ext.zip!);
    for (const t of [textOf(of), textOf(ef)]) { expect(t).not.toMatch(/SYN_[a-z_0-9]+/i); expect(t).not.toMatch(/\bap1_[0-9a-f]{16}\b/); }
    const v = verify(owner.zip!, { trustedFingerprints: [fp] }); expect(v.failures).toEqual([]); expect(v.dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect(verifyScopedExtract(ef, { trustedFingerprints: [fp] })).toMatchObject({ ok: true, authenticity: 'VERIFIED' });
    const pg: any = await (x.a.deps.audit as any).page({ tenantId: (await import('../../src/domain/enterprise/assurance/authorize')).normalizeInstallation(CLOUD_A) as string });
    expect('status' in pg).toBe(false);
    expect(pg.chain).toMatchObject({ verified: true, problems: [] }); expect(pg.coverage.historicalGap).toBe(true);
  }, 600_000);
});

const NOT_LICENSED: Array<[string, unknown]> = [['expired', LICENSE.expired], ['inactive', LICENSE.inactive], ['never licensed (absent)', undefined], ['malformed', LICENSE.malformed]];
describe('X5: licence lapse x delegated export x signing', () => {
  it.each(NOT_LICENSED)('%s: the owner pack and the delegated extract are delivered, signed and verify; new premium work is refused', async (name, lic) => {
    const x = await xworld(`x5${name.slice(0, 3)}`); expect(await x.grant()).toMatchObject({ ok: true });
    const owner = await exportBytes(x.w, { license: lic }); expect(owner.zip, `${name} ${JSON.stringify(owner.open).slice(0, 200)}`).not.toBeNull();
    x.a.transport.script = 'NOT_ADMIN'; const ext = await exportBytes(x.w, { accountId: 'SYN_auditor', license: lic, key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] }); x.a.transport.script = 'ADMIN';
    expect(ext.zip, `${name} ${JSON.stringify(ext.open).slice(0, 200)}`).not.toBeNull();
    const fp = await x.fp();
    expect(verify(owner.zip!, { trustedFingerprints: [fp] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect(verifyScopedExtract(entries(ext.zip!), { trustedFingerprints: [fp] }).authenticity).toBe('VERIFIED');
    expect(await x.a.call('ft_campCreateTemplate_v1', { template: {} }, { ...who('admin_0001'), license: lic })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });   // NEW premium work stays refused
  }, 600_000);
});

describe('X2: operation interrupted between mutation and audit, then export', () => {
  it('the pack declares the pending audit count inside the signed manifest; after reconciliation the interrupted operation appears as an INTERRUPTED event and the count is 0', async () => {
    const x = await xworld('x2'); const audit: any = x.a.deps.audit; const tenant = (await import('../../src/domain/enterprise/assurance/authorize')).normalizeInstallation(CLOUD_A) as string;
    const i = { tenantId: tenant, class: 'MANDATORY' as const, kind: 'CROSS_FEATURE_MUTATION', outcome: 'ALLOWED' as const, subjectRef: null, operationId: 'op-cross-0000001', occurredAtUtc: new Date(x.a.rt.ports.clock.nowMs()).toISOString() };
    expect(await audit.beginIntent(i)).toMatchObject({ ok: true });   // the mutation ran, the process died before the event append
    const fp = await x.fp(); const p1 = await exportBytes(x.w); const cm1 = JSON.parse(readZip(p1.zip!).entries.get('coverage-manifest.json')!.toString());
    expect(cm1.pending.auditPending).toBe(1); const v1 = verify(p1.zip!, { trustedFingerprints: [fp] }); expect(v1.failures).toEqual([]); expect(v1.dimensions.DECLARED_COVERAGE.pending.auditPending).toBe(1);
    await x.a.rt.world.advance(16 * 60_000);
    expect(await audit.reconcile(tenant)).toMatchObject({ appended: 1, pending: 0 });
    const p2 = await exportBytes(x.w); const cm2 = JSON.parse(readZip(p2.zip!).entries.get('coverage-manifest.json')!.toString());
    expect(cm2.pending.auditPending).toBe(0);
    const pg: any = await audit.page({ tenantId: tenant }); expect(pg.records.some((e: any) => e.kind === 'CROSS_FEATURE_MUTATION' && e.outcome === 'INTERRUPTED' && e.reasonCode === 'COMPLETION_UNKNOWN')).toBe(true);   // the excerpt period is the run period, so the late event is proven in the store and by the moved pinned head
    expect(cm2.pinnedHeads.find((h: any) => h.ledger === 'AUDIT').head).toBe(cm1.pinnedHeads.find((h: any) => h.ledger === 'AUDIT').head);   // the audit ledger is pinned as of the END OF THE EVIDENCE PERIOD (an immutable prefix): later events, including the export's own, cannot change the plan between open and page
  }, 600_000);
});

describe('X3: grant revoked or scope-reduced during a delegated export', () => {
  it('revocation between open and the first page ends the session; no partial or mixed archive is delivered', async () => {
    const x = await xworld('x3a'); expect(await x.grant()).toMatchObject({ ok: true });
    x.a.transport.script = 'NOT_ADMIN';
    const r = await exportBytes(x.w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'], onPage: async (i) => { if (i === 0) { x.a.transport.script = 'ADMIN'; expect(await x.admin('ft_auditorRevoke_v1', { requestId: 'revoke-request-x3a-1', grantId: 'ag_1' })).toMatchObject({ ok: true }); x.a.transport.script = 'NOT_ADMIN'; } } });
    x.a.transport.script = 'ADMIN'; expect(r.open.ok).toBe(true); expect(r.zip).toBeNull(); expect(r.out.status).not.toBe('COMPLETE');
  }, 600_000);
  it('a scope reduction (new grant revision) during the export ends the session', async () => {
    const x = await xworld('x3b'); expect(await x.grant({ classes: ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY'] })).toMatchObject({ ok: true });
    x.a.transport.script = 'NOT_ADMIN';
    const r = await exportBytes(x.w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'], onPage: async (i) => { if (i === 0) { x.a.transport.script = 'ADMIN'; const red = await x.admin('ft_auditorScopeReduce_v1', { requestId: 'reduce-request-x3b-1', grantId: 'ag_1', classes: ['PACKS'] }); expect(red, JSON.stringify(red).slice(0, 200)).toMatchObject({ ok: true }); x.a.transport.script = 'NOT_ADMIN'; } } });
    x.a.transport.script = 'ADMIN'; expect(r.open.ok).toBe(true); expect(r.zip).toBeNull();
  }, 600_000);
});

describe('X4: identity erasure running concurrently with an export', () => {
  it('the delivered archive is either absent (CONCURRENT_CHANGE / session ended) or a consistent signed pack whose manifest equals the delivered bytes; never a mixed set', async () => {
    const x = await xworld('x4'); const fp = await x.fp();
    const r = await exportBytes(x.w, { onPage: async (i) => { if (i === 0) await x.erase(); } });
    if (r.zip) { const v = verify(r.zip, { trustedFingerprints: [fp] }); expect(v.failures).toEqual([]); expect(v.dimensions.DECLARED_COVERAGE.status).toBe('VERIFIED'); } else expect(r.out?.status ?? 'NO_OPEN').not.toBe('COMPLETE');
    const again = await exportBytes(x.w); expect(again.zip).not.toBeNull(); expect(verify(again.zip!, { trustedFingerprints: [fp] }).failures).toEqual([]);   // a fresh export after the erasure is consistent
  }, 600_000);
});

describe('X6: cross-installation replay', () => {
  it("another installation's signature file, manifest, extract signature and grant are rejected; installation digests differ", async () => {
    const A = await xworld('x6a'); const B = await xworld('x6b', {});
    expect(await A.grant()).toMatchObject({ ok: true });
    const pa = await exportBytes(A.w), pb = await exportBytes(B.w); const fpA = await A.fp(), fpB = await B.fp();
    void fpB;   // (the test harness uses a deterministic random source, so both installations may hold the same key: the binding is the installation/scope digest inside the signed manifest)
    const fa = entries(pa.zip!), fb = entries(pb.zip!);
    const swapped = { ...fb, 'coverage-signature.json': fa['coverage-signature.json'] }; const { rezip } = await import('../support/runtime/signedExportRig.mts');
    expect(verify(rezip(swapped), { trustedFingerprints: [fpB] }).dimensions.AUTHENTICITY.status).not.toBe('VERIFIED');
    const dA = JSON.parse(fa['coverage-manifest.json'].toString()).scope.installationDigest; const dOther = 'c'.repeat(64);
    expect(verify(pa.zip!, { trustedFingerprints: [fpA], expectInstallation: dOther }).ok).toBe(false);
    // storage is isolated per installation by the platform (a request cannot select another installation's storage); what is checked here is that nothing signed or granted in A verifies or authorises in B
    A.a.transport.script = 'NOT_ADMIN'; const ea = await exportBytes(A.w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] }); A.a.transport.script = 'ADMIN';
    B.a.transport.script = 'ADMIN'; expect(await B.grant()).toMatchObject({ ok: true }); B.a.transport.script = 'NOT_ADMIN'; const eb0 = await exportBytes(B.w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] }); B.a.transport.script = 'ADMIN';
    const exA = entries(ea.zip!); expect(verifyScopedExtract({ ...exA, 'coverage-signature.json': entries(eb0.zip!)['coverage-signature.json'] }, { trustedFingerprints: [fpA] }).ok).toBe(false);
    expect(verifyScopedExtract(exA, { trustedFingerprints: [fpA], expectInstallation: dOther }).failures).toContain('WRONG_INSTALLATION'); void dA;
    expect(eb0.zip).not.toBeNull();   // (B's own grant works in B only; A's grant ledger is separate)
  }, 900_000);
});

describe('X7: a pending migration is never reported as success', () => {
  it('a PENDING transformation certificate is declared in the signed manifest (migrationPending) and the erasure receipt is never IDENTITY_ERASURE_VERIFIED', async () => {
    const x = await xworld('x7'); const { transformCertKey } = await import('../../src/domain/enterprise/storageKeys');
    await (x.a.deps.kv as any).set(transformCertKey('cmp_' + 'a'.repeat(32)), JSON.stringify({ state: 'PENDING', targetDigest: 'b'.repeat(64) }));
    const fp = await x.fp(); const p = await exportBytes(x.w); const cm = JSON.parse(readZip(p.zip!).entries.get('coverage-manifest.json')!.toString());
    expect(cm.pending.migrationPending).toBe(1); expect(verify(p.zip!, { trustedFingerprints: [fp] }).dimensions.DECLARED_COVERAGE.pending.migrationPending).toBe(1);
    const e = await x.erase(); expect(e.r.data.receipt.result).not.toBe('IDENTITY_ERASURE_VERIFIED');
    expect(e.r.data.receipt.classStates.find((c: any) => c.classId === 'REVIEW_ITEM_ASSIGNEE_V1').complete).toBe(false);
  }, 600_000);
});

describe('X8: key rotation, then verification of a historical pack', () => {
  it('a pack signed before the rotation still verifies with its pinned fingerprint; the new pack needs the new pin; the key history lists both generations', async () => {
    const x = await xworld('x8'); const fp1 = await x.fp(); const p1 = await exportBytes(x.w); expect(p1.zip).not.toBeNull();
    const rot = await createReceiptKeyStore(x.sec.port, rand).rotate(); expect(rot.fingerprint).not.toBe(fp1);
    const p2 = await exportBytes(x.w); const fp2 = await x.fp(); expect(fp2).toBe(rot.fingerprint);
    expect(verify(p1.zip!, { trustedFingerprints: [fp1] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect(verify(p2.zip!, { trustedFingerprints: [fp2] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect(verify(p2.zip!, { trustedFingerprints: [fp1] }).dimensions.AUTHENTICITY.status).not.toBe('VERIFIED');
    expect(verify(p1.zip!, { trustedFingerprints: [fp1, fp2] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED'); expect(verify(p2.zip!, { trustedFingerprints: [fp1, fp2] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect((await x.hist.read()).keys.map((k) => k.fingerprint).sort()).toEqual([fp1, fp2].sort());
  }, 600_000);
});

describe('X9: resurrection through a retried (queued) request after erasure', () => {
  it('after the erasure the only location still carrying a pseudonym is the documented hashed v1 review-item assignee (REVIEW_ITEM_ASSIGNEE_V1, redacted in every export); replaying the original decision request creates no new location and no new link', async () => {
    const x = await xworld('x9'); const gs: any = x.a.governance; const kvs: any = x.a.rt.world.kvs;
    const state = async () => { const o: Record<string, string> = {}; for (const k of gs.keys()) o[`gov:${k}`] = (await gs.get(k)).value; for (const k of kvs.rawKeys()) o[`kv:${k}`] = JSON.stringify(kvs.rawGet(k)); return o; };
    const REF = /\bap1_[0-9a-f]{16}\b/;
    const holders = (st: Record<string, string>) => Object.keys(st).filter((k) => REF.test(st[k]) || REF.test(k)).sort();
    const before = await state(); expect(holders(before).length).toBeGreaterThan(5);
    const e = await x.erase(); expect(e.r.ok).toBe(true);
    const mid = await state(); const residual = holders(mid); expect(residual.length).toBeGreaterThan(0);
    for (const k of residual) expect(k, 'only review-item cells may keep a hashed reference').toMatch(/:rvw:/);
    const replay: any = await x.a.call('ft_recordDecision_v1', x.w.decisionBody, who('reviewer')); void replay;   // retried event of the (now erased) person
    const after = await state(); for (const k of holders(after)) expect(residual, `new holder ${k}`).toContain(k);
    expect(Object.keys(after).filter((k) => /:alnk:|actor.?link/i.test(k) && !(k in mid))).toEqual([]);   // no actor link re-created by the retry
    const pack = await exportBytes(x.w); expect(textOf(entries(pack.zip!))).not.toMatch(REF);   // and no export carries a pseudonym
  }, 600_000);
});
