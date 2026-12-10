/**
 * R77 C4: the PRODUCTION export path (registered keys -> pages -> real ZIP bytes -> offline verifier) ALWAYS emits pack format 6 with the declared-coverage manifest. With ENTERPRISE_SIGNED_EXPORT OFF (default)
 * the signature file is an explicit UNSIGNED with reason NOT_SIGNED_SIGNING_DISABLED. What an UNSIGNED pack can and cannot prove is tested precisely (no overclaim):
 *   detects: any edit inconsistent with manifest.json / coverage-manifest.json / the file digest (accidental or partial tampering, section removal WITHOUT resealing);
 *   does NOT detect: a deliberate rewrite that recomputes every digest and rewrites the (unsigned) coverage manifest consistently: only a signature with an out-of-band key fingerprint can prove origin.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { seedExportWorld, exportBytes, rezip } from '../support/runtime/signedExportRig.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer, o?: any) => any; let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
const entriesOf = (zip: Buffer): Record<string, Buffer> => Object.fromEntries([...readZip(zip).entries.entries()]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
let pack: Buffer;
beforeAll(async () => {
  const m: any = await import('../../tools/verify_evidence_pack.mjs'); verify = m.verifyPack; readZip = m.readZip;
  const w = await seedExportWorld('c4off', 'installation-c4-off'); const r = await exportBytes(w); expect(r.zip, JSON.stringify(r.open).slice(0, 300)).not.toBeNull(); pack = r.zip!;
}, 600_000);

describe('owner pack, flag OFF: format 6 unsigned', () => {
  it('declares coverage and verifies FILE_INTEGRITY / CHAIN / DECLARED_COVERAGE; AUTHENTICITY is NOT_SIGNED with the disclosed reason', () => {
    const v = verify(pack); expect(v.failures).toEqual([]); expect(v.ok).toBe(true); expect(v.formatVersion).toBe(6);
    expect(v.dimensions.DECLARED_COVERAGE.status).toBe('VERIFIED');
    expect(v.dimensions.AUTHENTICITY).toMatchObject({ status: 'NOT_SIGNED', reason: 'NOT_SIGNED_SIGNING_DISABLED' });
    const f = entriesOf(pack);
    expect(JSON.parse(f['coverage-signature.json'].toString())).toMatchObject({ status: 'UNSIGNED', reason: 'NOT_SIGNED_SIGNING_DISABLED' });
    const cm = JSON.parse(f['coverage-manifest.json'].toString());
    expect(cm.sections.length).toBeGreaterThan(5); expect(cm.sections.every((s: any) => ['PRESENT', 'ABSENT', 'UNKNOWN'].includes(s.status) && typeof s.reason === 'string')).toBe(true);
    expect(cm.scope.declaration.classes.length).toBeGreaterThan(0); expect(cm.pending).toBeDefined(); expect(cm.sourceCompleteness).toBe('NOT_ESTABLISHED_BY_SIGNATURE');
    expect(cm.pinnedHeads.some((h: any) => h.ledger === 'AUDIT')).toBe(true);
  });
  it('--require-signed and a pinned fingerprint are both rejected (AUTH_REQUIRED_BUT_UNSIGNED): no silent upgrade of an unsigned pack', () => {
    expect(verify(pack, { requireSigned: true }).ok).toBe(false);
    expect(verify(pack, { trustedFingerprints: ['0'.repeat(64)] }).ok).toBe(false);
  });
  it('no key material is created or exposed with the flag OFF', () => { const t = [...Object.values(entriesOf(pack))].map((b) => b.toString('latin1')).join(''); expect(t).not.toMatch(/"seed"|seedHex|privateKey/i); });
});

describe('what an unsigned pack detects (hostile)', () => {
  const rejected = (zip: Buffer) => { try { const v = verify(zip); return v.ok === false || v.dimensions?.DECLARED_COVERAGE?.status !== 'VERIFIED'; } catch { return true; } };
  it('file edit without resealing', () => { const f = entriesOf(pack); f['enterprise.json'] = Buffer.from(f['enterprise.json'].toString().replace('"decisions"', '"decisionz"')); expect(rejected(rezip(f))).toBe(true); });
  it('section removal with the file list resealed in manifest.json but the coverage manifest left alone (lost declared coverage)', () => {
    const f = entriesOf(pack); const ent = JSON.parse(f['enterprise.json'].toString()); delete ent.decisions; f['enterprise.json'] = Buffer.from(JSON.stringify(ent, null, 2) + '\n');
    const m = JSON.parse(f['manifest.json'].toString()); m.files = m.files.map((x: any) => (x.path === 'enterprise.json' ? { ...x, bytes: f['enterprise.json'].length, sha256: sha(f['enterprise.json']) } : x)); f['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n');
    expect(rejected(rezip(f))).toBe(true);
  });
  it('coverage-manifest edit, coverage-signature removal, truncation', () => {
    const f = entriesOf(pack); const cm = JSON.parse(f['coverage-manifest.json'].toString()); cm.pending.auditPending = 99; f['coverage-manifest.json'] = Buffer.from(JSON.stringify(cm, null, 2) + '\n'); expect(rejected(rezip(f))).toBe(true);
    const g = entriesOf(pack); delete g['coverage-signature.json']; expect(rejected(rezip(g))).toBe(true);
    expect(() => { const v = verify(pack.subarray(0, pack.length - 40)); if (v.ok) throw new Error('accepted'); }).not.toThrow();
  });
  it('downgrade to format 5 (coverage files removed, version lowered) is a weaker-guarantee pack and --require-signed rejects it', () => {
    const f = entriesOf(pack); delete f['coverage-manifest.json']; delete f['coverage-signature.json']; const m = JSON.parse(f['manifest.json'].toString()); m.formatVersion = 5; m.files = m.files.filter((x: any) => !x.path.startsWith('coverage-')); f['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n');
    expect(verify(rezip(f), { requireSigned: true }).ok).toBe(false);
  });
  it('LIMIT (documented, not detectable unsigned): a source-less in-place rewrite that is not covered by a signature can be made self-consistent; the verifier reports NOT_SIGNED so no origin is claimed', () => {
    expect(verify(pack).dimensions.AUTHENTICITY.status).toBe('NOT_SIGNED');
  });
});

describe('delegated scoped extract, flag OFF: explicit UNSIGNED, never silent', () => {
  it('the extract carries coverage-manifest + UNSIGNED signature (NOT_SIGNED_SIGNING_DISABLED); verifies integrity; requireSigned rejects; an edit is rejected', async () => {
    const { verifyScopedExtract, SCOPED_SIGNATURE_PATH } = await import('../../src/domain/enterprise/reporting/scopedExtractSigning');
    const w = await seedExportWorld('c4del', 'installation-c4-delegated', { auditors: 'ON' });
    w.a.transport.script = 'ADMIN'; const now = w.a.rt.ports.clock.nowMs();
    expect(await w.a.call('ft_auditorGrant_v1', { requestId: 'grant-request-c4-001', accountId: 'SYN_auditor', classes: ['SNAPSHOTS', 'PACKS'], exportAllowed: true, expiresAtUtc: new Date(now + 86_400_000).toISOString() }, { accountId: 'SYN_admin_0001' })).toMatchObject({ ok: true });
    w.a.transport.script = 'NOT_ADMIN'; const r = await exportBytes(w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] }); expect(r.zip, JSON.stringify(r.open).slice(0, 300)).not.toBeNull();
    const f = entriesOf(r.zip!);
    expect(JSON.parse(f[SCOPED_SIGNATURE_PATH].toString())).toMatchObject({ status: 'UNSIGNED', reason: 'NOT_SIGNED_SIGNING_DISABLED' });
    const v = verifyScopedExtract(f); expect(v.failures).toEqual([]); expect(v.authenticity).toBe('NOT_SIGNED');
    expect(verifyScopedExtract(f, { requireSigned: true }).ok).toBe(false);
    const edit = { ...f, 'scoped-extract.json': Buffer.from(f['scoped-extract.json'].toString().replace('"sections"', '"sectionz"')) }; expect(verifyScopedExtract(edit).ok).toBe(false);
  }, 600_000);
});
