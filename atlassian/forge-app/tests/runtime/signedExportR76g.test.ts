/**
 * R76G integration: the PRODUCTION export path (registered export keys -> real pages -> real ZIP bytes) delivers pack format 6, SIGNED, behind the default-OFF flag ENTERPRISE_SIGNED_EXPORT,
 * and the offline verifier (with a fingerprint pinned out of band) reports VERIFIED. Hostile tamper cases are rejected. No silent downgrade.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedExportWorld, exportBytes, rezip, type RigWorld } from '../support/runtime/signedExportRig.mts';
import { createReceiptKeyStore } from '../../src/infra/enterprise/receiptSigningKey';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer, o?: any) => any; let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
const secretsOf = () => { const m = new Map<string, unknown>(); return { m, port: { async get(k: string) { return m.get(k); }, async createOnly(k: string, v: string) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k: string) { m.delete(k); } } }; };
const entriesOf = (zip: Buffer): Record<string, Buffer> => Object.fromEntries([...readZip(zip).entries.entries()]);

let on: RigWorld; let off: RigWorld; let sec = secretsOf(); const history = createInMemoryKeyHistoryStore(); let signed: Buffer; let fingerprint: string;
beforeAll(async () => {
  const m: any = await import('../../tools/verify_evidence_pack.mjs'); verify = m.verifyPack; readZip = m.readZip;
  on = await seedExportWorld('sgn', 'installation-signed', { signedExport: 'ON', signing: { secrets: sec.port, keyHistory: history } });
  off = await seedExportWorld('uns', 'installation-flag-off');
  const r = await exportBytes(on); expect(r.zip, JSON.stringify(r.open).slice(0, 300)).not.toBeNull(); signed = r.zip!;
  fingerprint = (await createReceiptKeyStore(sec.port, { bytes: (n: number) => new Uint8Array(n) }).info())!.fingerprint;
}, 600_000);

describe('flag ON: signed format 6 through the registered export keys', () => {
  it('the delivered archive verifies offline with the PINNED fingerprint: VERIFIED authenticity, coverage declared, pending counts and the audit heads pinned; audit historical gap disclosed in the signed manifest', () => {
    const v = verify(signed, { trustedFingerprints: [fingerprint] });
    expect(v.failures).toEqual([]); expect(v.ok).toBe(true); expect(v.formatVersion).toBe(6);
    expect(v.dimensions.AUTHENTICITY.status).toBe('VERIFIED'); expect(v.dimensions.DECLARED_COVERAGE.status).toBe('VERIFIED');
    const cm = JSON.parse(readZip(signed).entries.get('coverage-manifest.json')!.toString());
    const audit = cm.sections.find((s: any) => s.id === 'auditExcerpt');
    expect(audit.reason).toBe('AUDIT_PERSISTED_FROM_FEATURE_ENABLE_HISTORICAL_GAP');
    expect(cm.pending).toEqual({ auditPending: expect.any(Number), migrationPending: 0 });
    expect(cm.pinnedHeads.some((h: any) => h.ledger === 'AUDIT')).toBe(true);
    const ent = JSON.parse(readZip(signed).entries.get('enterprise.json')!.toString());
    expect(ent.auditExcerpt.totalInPeriod).toBeNull();   // a persisted-event count is never presented as the period total while earlier operations were not persisted
  });
  it('without the pinned fingerprint the authenticity is NOT claimed (UNVERIFIED_KEY_PROVENANCE) and --require-authentic semantics fail with a wrong fingerprint', () => {
    expect(verify(signed).dimensions.AUTHENTICITY.status).toBe('UNVERIFIED_KEY_PROVENANCE');
    const wrong = verify(signed, { trustedFingerprints: ['0'.repeat(64)] }); expect(wrong.dimensions.AUTHENTICITY.status).not.toBe('VERIFIED');
  });
  it('the key use is recorded in the key history (public info only) and the private seed is not in the archive', async () => {
    const h = await history.read(); expect(h.keys.length).toBe(1); expect(h.keys[0].fingerprint).toBe(fingerprint);
    const seed = [...sec.m.values()][0] as string; expect(signed.includes(Buffer.from(seed))).toBe(false);
  });
});

describe('hostile tampering of the delivered archive is rejected', () => {
  const pinned = () => ({ trustedFingerprints: [fingerprint] });
  const bad = (zip: Buffer) => { const v = verify(zip, pinned()); return v.ok === false || v.dimensions?.AUTHENTICITY?.status !== 'VERIFIED' || v.dimensions?.DECLARED_COVERAGE?.status !== 'VERIFIED'; };
  it('file edit (enterprise.json) without resealing', () => { const f = entriesOf(signed); f['enterprise.json'] = Buffer.from(f['enterprise.json'].toString().replace('"decisions"', '"decisionz"')); expect(bad(rezip(f))).toBe(true); });
  it('file edit with the manifest hashes resealed (the signature over the file digest no longer matches)', () => {
    const f = entriesOf(signed); f['README.txt'] = Buffer.from(f['README.txt'].toString() + '\nextra'); const m = JSON.parse(f['manifest.json'].toString());
    m.files = m.files.map((x: any) => (x.path === 'README.txt' ? { ...x, bytes: f['README.txt'].length, sha256: require('node:crypto').createHash('sha256').update(f['README.txt']).digest('hex') } : x)); f['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n');
    expect(bad(rezip(f))).toBe(true);
  });
  it('section removal plus manifest reseal', () => {
    const f = entriesOf(signed); const ent = JSON.parse(f['enterprise.json'].toString()); delete ent.decisions; f['enterprise.json'] = Buffer.from(JSON.stringify(ent, null, 2) + '\n');
    expect(bad(rezip(f))).toBe(true);
  });
  it('coverage-manifest swap (manifest of another pack) and coverage-signature removal', () => {
    const other = entriesOf(signed); const f = entriesOf(signed); const cm = JSON.parse(f['coverage-manifest.json'].toString()); cm.pending.auditPending = 99; f['coverage-manifest.json'] = Buffer.from(JSON.stringify(cm, null, 2) + '\n');
    expect(bad(rezip(f))).toBe(true); delete other['coverage-signature.json']; expect(bad(rezip(other))).toBe(true);
  });
  it('key substitution: a re-signature by another key is not VERIFIED against the pinned fingerprint', async () => {
    const f = entriesOf(signed); const sig = JSON.parse(f['coverage-signature.json'].toString());
    const { signPackCoverage } = await import('../../src/domain/enterprise/reporting/packCoverage');
    sig.signature = signPackCoverage(sig.manifestDigest, sig.scopeDigest, 'cd'.repeat(32), 1); f['coverage-signature.json'] = Buffer.from(JSON.stringify(sig, null, 2) + '\n');
    const v = verify(rezip(f), pinned()); expect(v.dimensions.AUTHENTICITY.status).not.toBe('VERIFIED');
  });
  it('truncation and reorder of the archive', () => { expect(() => { const v = verify(signed.subarray(0, signed.length - 40), pinned()); if (v.ok) throw new Error('accepted'); }).not.toThrow(); const f = entriesOf(signed); const keys = Object.keys(f).reverse(); const re = rezip(Object.fromEntries(keys.map((k) => [k, f[k]]))); const v = verify(re, pinned()); expect(v.dimensions.AUTHENTICITY.status === 'VERIFIED' ? v.ok : true).toBeTruthy(); });
  it('downgrade to format 5 (coverage files removed, manifest version lowered) is rejected where a signed pack is required (--require-signed)', () => {
    const f = entriesOf(signed); delete f['coverage-manifest.json']; delete f['coverage-signature.json']; const m = JSON.parse(f['manifest.json'].toString()); m.formatVersion = 5; m.files = m.files.filter((x: any) => !x.path.startsWith('coverage-')); f['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n');
    const v = verify(rezip(f), { ...pinned(), requireSigned: true }); expect(v.ok).toBe(false);
  });
});

describe('no silent downgrade', () => {
  it('flag OFF (the default; R77 C4): the pack is the explicit UNSIGNED format 6 and --require-signed rejects it', async () => {
    const r = await exportBytes(off); expect(r.zip).not.toBeNull();
    const v = verify(r.zip!, { requireSigned: true }); expect(v.ok).toBe(false); expect(v.formatVersion).toBe(6);
  });
  it('flag ON but no usable signing key: explicit UNSIGNED format 6 with the reason in the signature file; the verifier reports NOT_SIGNED and --require-signed rejects', async () => {
    const w = await seedExportWorld('nokey', 'installation-nokey', { signedExport: 'ON', signing: { secrets: { async get() { throw new Error('storage down'); }, async createOnly() { throw new Error('storage down'); }, async delete() { /* none */ } } as any } });
    const r = await exportBytes(w); expect(r.zip).not.toBeNull();
    const sf = JSON.parse(readZip(r.zip!).entries.get('coverage-signature.json')!.toString()); expect(sf).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_KEY_READ_FAILED' });
    expect(verify(r.zip!).dimensions.AUTHENTICITY).toMatchObject({ status: 'NOT_SIGNED', reason: 'SIGNING_KEY_READ_FAILED' });
    const v = verify(r.zip!, { requireSigned: true }); expect(v.ok).toBe(false);
  });
});

describe('delegated scoped extract: signed over the FINAL filtered content, verified offline, tamper rejected', () => {
  const CLASSES = ['SNAPSHOTS', 'PACKS'];
  let w: RigWorld; let fp: string; let extract: Buffer; let h: ReturnType<typeof secretsOf>;
  const asAdmin = (k: string, p: Record<string, unknown> = {}) => { w.a.transport.script = 'ADMIN'; return w.a.call(k, p, { accountId: 'SYN_admin_0001' }); };
  beforeAll(async () => {
    h = secretsOf();
    w = await seedExportWorld('del', 'installation-delegated', { signedExport: 'ON', auditors: 'ON', signing: { secrets: h.port, keyHistory: createInMemoryKeyHistoryStore() } });
    const now = w.a.rt.ports.clock.nowMs();
    const g = await asAdmin('ft_auditorGrant_v1', { requestId: 'grant-request-90001', accountId: 'SYN_auditor', classes: CLASSES, exportAllowed: true, expiresAtUtc: new Date(now + 10 * 86_400_000).toISOString() });
    expect(g, JSON.stringify(g).slice(0, 300)).toMatchObject({ ok: true });
    w.a.transport.script = 'NOT_ADMIN';
    const r = await exportBytes(w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] });
    w.a.transport.script = 'ADMIN';
    expect(r.zip, JSON.stringify(r.open).slice(0, 300)).not.toBeNull(); extract = r.zip!;
    fp = (await createReceiptKeyStore(h.port, { bytes: (n: number) => new Uint8Array(n) }).info())!.fingerprint;
  }, 600_000);
  const files = () => Object.fromEntries([...readZip(extract).entries.entries()]) as Record<string, Buffer>;
  it('the scoped extract verifies with the pinned fingerprint; only the in-scope sections are delivered (no remediation history, no decisions outside the grant classes)', async () => {
    const { verifyScopedExtract } = await import('../../src/domain/enterprise/reporting/scopedExtractSigning');
    const v = verifyScopedExtract(files(), { trustedFingerprints: [fp] }); expect(v.failures).toEqual([]); expect(v.authenticity).toBe('VERIFIED');
    const body = JSON.parse(files()['scoped-extract.json'].toString()); expect(Object.keys(body.sections)).not.toContain('remediation');
    expect(verifyScopedExtract(files()).authenticity).toBe('UNVERIFIED_KEY_PROVENANCE');
  });
  it('tamper: edit, section removal, manifest swap, signature removal, key substitution and a pack signature replayed as an extract signature are all rejected', async () => {
    const { verifyScopedExtract, SCOPED_SIGNATURE_PATH } = await import('../../src/domain/enterprise/reporting/scopedExtractSigning');
    const { signScopedExtract, signPackCoverage } = await import('../../src/domain/enterprise/signingPurpose');
    const pin = { trustedFingerprints: [fp] };
    const edit = files(); edit['scoped-extract.json'] = Buffer.from(edit['scoped-extract.json'].toString().replace('"sections"', '"sectionz"')); expect(verifyScopedExtract(edit, pin).ok).toBe(false);
    const rem = files(); const m = JSON.parse(rem['scoped-extract.json'].toString()); delete m.sections.snapshotEvidence; rem['scoped-extract.json'] = Buffer.from(JSON.stringify(m)); expect(verifyScopedExtract(rem, pin).ok).toBe(false);
    const swap = files(); const cm = JSON.parse(swap['coverage-manifest.json'].toString()); cm.scopeDigest = 'a'.repeat(64); swap['coverage-manifest.json'] = Buffer.from(JSON.stringify(cm)); expect(verifyScopedExtract(swap, pin).ok).toBe(false);
    const nosig = files(); delete nosig[SCOPED_SIGNATURE_PATH]; expect(verifyScopedExtract(nosig, pin).ok).toBe(false);
    const sub = files(); const sf = JSON.parse(sub[SCOPED_SIGNATURE_PATH].toString()); sf.signature = signScopedExtract(sf.filesDigest, sf.scopeDigest, 'cd'.repeat(32), 1); sub[SCOPED_SIGNATURE_PATH] = Buffer.from(JSON.stringify(sf)); expect(verifyScopedExtract(sub, pin).ok).toBe(false);
    const replay = files(); const rf = JSON.parse(replay[SCOPED_SIGNATURE_PATH].toString()); const seed = [...h.m.values()][0] as string; rf.signature = signPackCoverage(rf.filesDigest, rf.scopeDigest, seed, 1); replay[SCOPED_SIGNATURE_PATH] = Buffer.from(JSON.stringify(rf)); expect(verifyScopedExtract(replay, pin).ok).toBe(false);
    expect(verifyScopedExtract(files(), { ...pin, expectInstallation: 'b'.repeat(64) }).failures).toContain('WRONG_INSTALLATION');
  });
  it('flag ON without a usable key: the delegated extract is explicitly UNSIGNED with the reason, and requireSigned rejects it', async () => {
    const { verifyScopedExtract } = await import('../../src/domain/enterprise/reporting/scopedExtractSigning');
    const bro = { async get() { throw new Error('down'); }, async createOnly() { throw new Error('down'); }, async delete() { /* none */ } } as any;
    const w2 = await seedExportWorld('del2', 'installation-delegated-nokey', { signedExport: 'ON', auditors: 'ON', signing: { secrets: bro } });
    w2.a.transport.script = 'ADMIN'; const now = w2.a.rt.ports.clock.nowMs();
    expect(await w2.a.call('ft_auditorGrant_v1', { requestId: 'grant-request-90002', accountId: 'SYN_auditor', classes: CLASSES, exportAllowed: true, expiresAtUtc: new Date(now + 86_400_000).toISOString() }, { accountId: 'SYN_admin_0001' })).toMatchObject({ ok: true });
    w2.a.transport.script = 'NOT_ADMIN'; const r = await exportBytes(w2, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] }); expect(r.zip).not.toBeNull();
    const f = Object.fromEntries([...readZip(r.zip!).entries.entries()]) as Record<string, Buffer>;
    expect(JSON.parse(f['coverage-signature.json'].toString())).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_KEY_READ_FAILED' });
    expect(verifyScopedExtract(f).authenticity).toBe('NOT_SIGNED'); expect(verifyScopedExtract(f, { requireSigned: true }).ok).toBe(false);
  }, 600_000);
});
