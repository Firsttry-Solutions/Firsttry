/** R76 PACKINTEG: format 6 (signed coverage manifest), chain segment, authenticity/key lifecycle, verifier dimensions. SIMULATED data; the verifier is the real artifact. */
import { describe, it, expect, beforeAll } from 'vitest';
import { writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { makeDeterministicZip } from '../../../../src/zip/deterministicZip';
import { canonicalJson as packCanon, sha256 } from '../../../../src/export/evidencePack';
import { buildPackV5 } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { contentHashOf } from '../../../../src/domain/enterprise/canonical';
import { signPackCoverage, signWithPurpose, signRedaction } from '../../../../src/domain/enterprise/signingPurpose';
import { signingKeyInfo } from '../../../../src/domain/enterprise/receiptSignature';
import { entryHashOf, GENESIS_PREVIOUS_HASH, keyStanding, type PackCoverageInput } from '../../../../src/domain/enterprise/reporting/packCoverage';
import { generateTenant } from '../../../support/scale/index.mts';
import { packInput } from '../../../support/reporting/fixtures.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
const S1 = 'ab'.repeat(32), S2 = 'cd'.repeat(32); const FP1 = signingKeyInfo(S1, 1).fingerprint, FP2 = signingKeyInfo(S2, 1).fingerprint;
const D = (c: string) => c.repeat(64);
const tenant = generateTenant('small');
let verify: (b: Buffer, o?: any) => any; let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map((path) => ({ path, bytes: Buffer.from(files[path] as any) }))));
const filesOf = (zip: Buffer) => { const o: Record<string, Buffer> = {}; readZip(zip).entries.forEach((v, k) => { o[k] = v; }); return o; };
const must = (r: any) => { if (!r.ok) throw new Error(r.errors.join()); return r.value; };
const json = (b: Buffer) => JSON.parse(b.toString());
const put = (o: any) => Buffer.from(JSON.stringify(o, null, 2) + '\n');
const codes = (r: any) => r.failures.map((f: string) => f.split(':')[0]);
/** Attacker with write access to the zip: edits enterprise.json and re-seals manifest.json (hashes) but cannot re-sign. */
function reseal(files: Record<string, Buffer>, edit: (ent: any) => void): Buffer {
  const ent = json(files['enterprise.json']); edit(ent);
  const next = { ...files, 'enterprise.json': put(ent) }; const m = json(files['manifest.json']);
  m.enterpriseCanonicalSha256 = sha256(packCanon(ent));
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': put(m) });
}
function resealFile(files: Record<string, Buffer>, name: string, buf: Buffer): Buffer {
  const next = { ...files, [name]: buf }; const m = json(files['manifest.json']);
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': put(m) });
}
const mkEntry = (i: number, prev: string, payload: unknown) => ({ chainIndex: i, previousHash: prev, snapshotHash: contentHashOf(payload), chainHash: entryHashOf(prev, payload), snapshotPayload: payload });
const chain = (() => { const e: any[] = []; let prev = GENESIS_PREVIOUS_HASH; for (let i = 0; i < 4; i++) { const x = mkEntry(i, prev, { kind: 'RUN_MANIFEST', runId: 'run_' + i, runManifestHash: D(String(i + 1)) }); e.push(x); prev = x.chainHash; } return e; })();
const segmentOf = (entries: any[], o: any = {}) => ({ entries, declaredHeadIndex: 3, declaredHeadHash: chain[3].chainHash, declaredCount: entries.length, startsAtGenesis: true, ...o });
const strip = (e: any[]) => e.map((x, i) => (i === 2 ? x : { chainIndex: x.chainIndex, previousHash: x.previousHash, snapshotHash: x.snapshotHash, chainHash: x.chainHash }));

const cov = (o: Partial<PackCoverageInput> & { seed?: string } = {}): PackCoverageInput => ({
  installationDigest: D('a'), scope: { classes: ['ALL'], projectIds: 'ALL', campaignIds: 'ALL', viewerRestricted: false, delegationRef: null },
  snapshot: { pinnedHeads: [{ ledger: 'CHAIN', head: chain[3].chainHash, count: 4 }, { ledger: 'GOVERNANCE', head: D('7'), count: 12 }], pending: { auditPending: 0, migrationPending: 0 } },
  sign: (md, sd) => signPackCoverage(md, sd, o.seed ?? S1, 1), ...o,
});
let small: ReturnType<typeof packInput>;
const build = (c: PackCoverageInput | undefined, ent: any = {}) => must(buildPackV5({ ...small.input, enterprise: { ...small.input.enterprise, chainLink: { chainIndex: 2, entryHash: chain[2].chainHash }, chainSegment: segmentOf(strip(chain)), ...ent }, ...(c ? { coverage: c } : {}) }, small.run.reader));
let v6: { zip: Buffer; files: Record<string, Buffer>; plan: any };
beforeAll(async () => {
  const mod: any = await import('../../../../tools/verify_evidence_pack.mjs'); verify = mod.verifyPack; readZip = mod.readZip;
  small = packInput(tenant); v6 = build(cov());
});

describe('canonical entry hash contract', () => {
  it('entryHashOf is the production formula sha256(canonical({previousHash, snapshotPayload})) and the verifier recomputes it identically', () => {
    expect(entryHashOf(D('1'), { b: 1, a: 2 })).toBe(sha256(packCanon({ previousHash: D('1'), snapshotPayload: { a: 2, b: 1 } })));
    const r = verify(v6.zip); expect(r.failures).toEqual([]);
    expect(r.dimensions.CHAIN_INTEGRITY).toMatchObject({ status: 'SEGMENT_LINKS_VERIFIED', segment: { entries: 4, entryHashesRecomputed: 1, entriesLinkOnly: 3, boundary: 'FROM_GENESIS' } });
  });
});

describe('format 6 valid pack: dimensions reported separately', () => {
  it('format 6, signed, UNVERIFIED_KEY_PROVENANCE without a pin; SOURCE_COMPLETENESS never established', () => {
    const r = verify(v6.zip);
    expect(r).toMatchObject({ ok: true, formatVersion: 6 });
    expect(Object.keys(r.dimensions)).toEqual(expect.arrayContaining(['FILE_INTEGRITY', 'CHAIN_INTEGRITY', 'AUTHENTICITY', 'DECLARED_COVERAGE', 'SOURCE_COMPLETENESS', 'ATTRIBUTION', 'FRESHNESS']));
    expect(r.dimensions.AUTHENTICITY).toMatchObject({ status: 'UNVERIFIED_KEY_PROVENANCE', fingerprint: FP1 });
    expect(r.dimensions.DECLARED_COVERAGE.status).toBe('VERIFIED');
    expect(r.dimensions.SOURCE_COMPLETENESS.status).toBe('NOT_ESTABLISHED_BY_SIGNATURE');
    expect(r.dimensions.ATTRIBUTION.status).toBe('NOT_ESTABLISHED');
    expect(JSON.stringify(v6.files).includes(S1)).toBe(false);
  });
  it('pinned fingerprint => VERIFIED; pinned to another key => KEY_NOT_TRUSTED (fails); spaced/upper-case display form accepted', () => {
    expect(verify(v6.zip, { trustedFingerprints: [FP1] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect(verify(v6.zip, { trustedFingerprints: [FP1.slice(0, 32).toUpperCase().replace(/(.{8})/g, '$1 ')] }).ok).toBe(true);
    const r = verify(v6.zip, { trustedFingerprints: [FP2] }); expect(r.ok).toBe(false); expect(codes(r)).toContain('AUTH_KEY_NOT_TRUSTED'); expect(r.dimensions.AUTHENTICITY.status).toBe('KEY_NOT_TRUSTED');
  });
  it('pending counts and the scope declaration are declared in the manifest', () => {
    const p = build(cov({ snapshot: { pinnedHeads: [{ ledger: 'CHAIN', head: chain[3].chainHash, count: 4 }], pending: { auditPending: 3, migrationPending: null } }, scope: { classes: ['DECISION'], projectIds: ['P1'], campaignIds: 'ALL', viewerRestricted: true, delegationRef: 'dlg_1' } }));
    const r = verify(p.zip); expect(r.ok).toBe(true);
    expect(r.dimensions.DECLARED_COVERAGE).toMatchObject({ pending: { auditPending: 3, migrationPending: null }, scope: { viewerRestricted: true, projectIds: ['P1'], delegationRef: 'dlg_1' } });
  });
  it('the manifest declares every section with a status, count and digest that equal the delivered bytes', () => {
    const cm = json(v6.files['coverage-manifest.json']); const ent = json(v6.files['enterprise.json']);
    const byId = Object.fromEntries(cm.sections.map((s: any) => [s.id, s]));
    expect(byId.remediationHistory).toMatchObject({ status: 'ABSENT', count: 0, digest: null });
    expect(byId.decisions).toMatchObject({ status: 'PRESENT', count: ent.decisions.length, digest: contentHashOf(ent.decisions) });
    expect(Object.keys(byId)).toEqual(expect.arrayContaining(['evidence', 'chainSegment', 'auditExcerpt', ...ent.datasets.map((d: any) => 'datasets.' + d.kind)]));
  });
});

describe('hostile: coverage manifest and signature', () => {
  it('section removal/modification + reseal of manifest.json is detected as lost declared coverage', () => {
    const f = v6.files;
    for (const edit of [(e: any) => { e.decisions = []; }, (e: any) => { delete e.approvals; }, (e: any) => { e.auditExcerpt.entries = e.auditExcerpt.entries.slice(1); }, (e: any) => { e.exceptions = []; }]) {
      const r = verify(reseal(f, edit)); expect(r.ok).toBe(false);
      expect(codes(r).some((c: string) => c === 'DECLCOV_SECTION_LOST' || c === 'DECLCOV_SECTION_MODIFIED' || c === 'DECLCOV_BINDING')).toBe(true);
      expect(r.dimensions.DECLARED_COVERAGE.status).toBe('FAILED');
    }
  });
  it('unauthorised redaction (a field of a signed section is altered) is detected', () => {
    const r = verify(reseal(v6.files, (e) => { e.auditExcerpt.entries[0] = { ...e.auditExcerpt.entries[0], outcome: 'REDACTED' }; }));
    expect(r.ok).toBe(false); expect(codes(r)).toContain('DECLCOV_SECTION_MODIFIED');
  });
  it('manifest replacement: a rewritten manifest (declares the removed section ABSENT) fails AUTH; re-signed with the attacker key it verifies only as UNVERIFIED_KEY_PROVENANCE and fails once the vendor fingerprint is pinned', () => {
    const f = { ...v6.files }; const cm = json(f['coverage-manifest.json']);
    const rewritten = reseal(f, (e) => { e.decisions = []; });
    const ff = filesOf(rewritten); const cm2 = { ...cm, sections: cm.sections.map((s: any) => (s.id === 'decisions' ? { ...s, count: 0, digest: contentHashOf([]) } : s)) };
    cm2.bindings = { ...cm.bindings, enterpriseCanonicalSha256: json(ff['manifest.json']).enterpriseCanonicalSha256 };
    const replaced = resealFile(ff, 'coverage-manifest.json', put(cm2));
    // filesDigest covers every non-coverage file: re-derive it as the attacker would
    const r1 = verify(replaced); expect(r1.ok).toBe(false); expect(codes(r1)).toContain('AUTH_SIGNATURE_INVALID');
    // attacker re-signs everything with their own key
    const m = json(ff['manifest.json']); const files2 = m.files.filter((x: any) => !x.path.startsWith('coverage-') && x.path !== 'manifest.json');
    cm2.bindings.filesDigest = contentHashOf({ kind: 'ft.pack-files/1', files: files2.map((x: any) => ({ path: x.path, bytes: x.bytes, sha256: x.sha256 })).sort((a: any, b: any) => (a.path < b.path ? -1 : 1)) });
    const md = contentHashOf(cm2);
    const sigFile = { ...json(ff['coverage-signature.json']), manifestDigest: md, signature: signPackCoverage(md, cm2.scopeDigest, S2, 1) };
    const forged = resealFile(filesOf(resealFile(ff, 'coverage-manifest.json', put(cm2))), 'coverage-signature.json', put(sigFile));
    const r2 = verify(forged); expect(r2.dimensions.AUTHENTICITY).toMatchObject({ status: 'UNVERIFIED_KEY_PROVENANCE', fingerprint: FP2 });   // proves why pinning is required
    const r3 = verify(forged, { trustedFingerprints: [FP1] }); expect(r3.ok).toBe(false); expect(codes(r3)).toContain('AUTH_KEY_NOT_TRUSTED');
  });
  it('signature substitution: a valid signature of another pack/installation, or a swapped public key, fails', () => {
    const other = build(cov({ installationDigest: D('b') }));
    const swapped = resealFile(v6.files, 'coverage-signature.json', other.files['coverage-signature.json']);
    expect(codes(verify(swapped))).toContain('AUTH_SIGNATURE_INVALID');
    const sf = json(v6.files['coverage-signature.json']); const k2 = signingKeyInfo(S2, 1);
    const keyswap = resealFile(v6.files, 'coverage-signature.json', put({ ...sf, signature: { ...sf.signature, publicKey: k2.publicKey, fingerprint: k2.fingerprint, keyId: k2.keyId } }));
    expect(codes(verify(keyswap))).toContain('AUTH_SIGNATURE_INVALID');
  });
  it('cross-purpose reuse: a redaction-v1 or receipt-v1 signature over the same digests never authenticates a pack', () => {
    const cm = json(v6.files['coverage-manifest.json']); const md = contentHashOf(cm);
    for (const sig of [signRedaction(md, cm.scopeDigest, S1, 1, 6), signWithPurpose('receipt-v1', { formatVersion: 6, scopeDigest: cm.scopeDigest, contentDigest: md }, S1, 1)]) {
      const sf = json(v6.files['coverage-signature.json']);
      for (const relabel of [false, true]) {
        const z = resealFile(v6.files, 'coverage-signature.json', put({ ...sf, signature: relabel ? { ...sig, purpose: 'pack-coverage-v1' } : sig }));
        const r = verify(z); expect(r.ok).toBe(false); expect(codes(r)).toContain('AUTH_SIGNATURE_INVALID');
      }
    }
  });
  it('wrong installation: --expect-installation mismatch fails; match passes', () => {
    expect(codes(verify(v6.zip, { expectInstallation: D('c') }))).toContain('DECLCOV_WRONG_INSTALLATION');
    expect(verify(v6.zip, { expectInstallation: D('a') }).ok).toBe(true);
  });
  it('a replaced file (any non-coverage file) breaks the signed files digest even after manifest.json is re-sealed', () => {
    const r = verify(resealFile(v6.files, 'README.txt', Buffer.from('edited'))); expect(codes(r)).toContain('DECLCOV_BINDING');
    const r2 = verify(resealFile(v6.files, 'verify.mjs', Buffer.from('// replaced verifier'))); expect(codes(r2)).toContain('DECLCOV_BINDING');
  });
  it('tampering the scope declaration or removing a required section declaration is detected', () => {
    const cm = json(v6.files['coverage-manifest.json']);
    const widened = resealFile(v6.files, 'coverage-manifest.json', put({ ...cm, scope: { ...cm.scope, declaration: { ...cm.scope.declaration, projectIds: ['P9'] } } }));
    const r = verify(widened); expect(codes(r)).toEqual(expect.arrayContaining(['DECLCOV_SCOPE', 'AUTH_SIGNATURE_INVALID']));
    const dropped = verify(resealFile(v6.files, 'coverage-manifest.json', put({ ...cm, sections: cm.sections.filter((s: any) => s.id !== 'remediationHistory') })));
    expect(codes(dropped)).toContain('DECLCOV_SECTION_UNDECLARED');
  });
  it('downgrade: stripping to an unsigned form is visible: NOT_SIGNED fails whenever a signature or pin is demanded; v5 packs verify with an explicit weaker-guarantee disclosure', () => {
    const unsigned = build(cov({ sign: null, unsignedReason: 'SIGNING_KEY_UNAVAILABLE' }));
    const r = verify(unsigned.zip); expect(r.ok).toBe(true); expect(r.dimensions.AUTHENTICITY).toMatchObject({ status: 'NOT_SIGNED', reason: 'SIGNING_KEY_UNAVAILABLE' });
    expect(codes(verify(unsigned.zip, { trustedFingerprints: [FP1] }))).toContain('AUTH_REQUIRED_BUT_UNSIGNED');
    const v5 = build(undefined); const r5 = verify(v5.zip);
    expect(r5).toMatchObject({ ok: true, formatVersion: 5 }); expect(r5.dimensions.WEAKER_GUARANTEE).toMatch(/Format 5 pack: no signed coverage manifest/);
    expect(r5.dimensions.DECLARED_COVERAGE.status).toBe('NOT_DECLARED'); expect(codes(verify(v5.zip, { requireSigned: true }))).toContain('AUTH_REQUIRED_BUT_UNSIGNED');
  });
  it('freshness is reported and an age limit fails a stale pack', () => {
    const gen = json(v6.files['manifest.json']).generatedAtUtc; const later = new Date(Date.parse(gen) + 40 * 86400000).toISOString();
    expect(verify(v6.zip, { now: later }).dimensions.FRESHNESS).toMatchObject({ status: 'AGE_REPORTED', generatedAtUtc: gen });
    const r = verify(v6.zip, { now: later, maxAgeDays: 30 }); expect(codes(r)).toContain('STALE_PACK'); expect(r.dimensions.FRESHNESS.status).toBe('STALE'); expect(r.dimensions.FILE_INTEGRITY.status).toBe('VERIFIED');
  });
});

describe('hostile: chain segment', () => {
  const seg = (entries: any[], o: any = {}, ent: any = {}) => reseal(build(cov(), { chainSegment: segmentOf(strip(chain)) }).files, (e) => { e.chainSegment = { ...e.chainSegment, ...segmentOf(entries, o), genesisPreviousHash: GENESIS_PREVIOUS_HASH }; Object.assign(e, ent); });
  it('modified entry hash, substituted entry, reordered, omitted, duplicated, truncated tail and truncated root are each detected', () => {
    const E = strip(chain);
    expect(codes(verify(seg(E.map((x, i) => (i === 2 ? { ...x, snapshotPayload: { kind: 'RUN_MANIFEST', runId: 'evil', runManifestHash: D('9') } } : x)))))).toContain('CHAIN_ENTRY_HASH_MISMATCH');
    expect(codes(verify(seg(E.map((x, i) => (i === 1 ? { ...x, previousHash: D('5') } : x)))))).toContain('CHAIN_SEGMENT_LINK_BROKEN');
    expect(codes(verify(seg([E[0], E[2], E[1], E[3]])))).toEqual(expect.arrayContaining(['CHAIN_SEGMENT_SEQUENCE']));
    expect(codes(verify(seg([E[0], E[2], E[3]])))).toEqual(expect.arrayContaining(['CHAIN_SEGMENT_SEQUENCE', 'CHAIN_SEGMENT_LINK_BROKEN']));
    expect(codes(verify(seg([E[0], E[1], E[1], E[2], E[3]])))).toContain('CHAIN_SEGMENT_DUPLICATE');
    expect(codes(verify(seg([E[0], E[1], E[2]])))).toContain('CHAIN_SEGMENT_HEAD_MISMATCH');                          // truncated tail
    expect(codes(verify(seg([E[1], E[2], E[3]])))).toContain('CHAIN_SEGMENT_ROOT_MISMATCH');                          // truncated root while declaring genesis
    expect(codes(verify(seg(E, { declaredCount: 9 })))).toContain('CHAIN_SEGMENT_COUNT_MISMATCH');
    expect(codes(verify(seg(E, {}, { chainLink: { chainIndex: 2, entryHash: D('e'), runContentSha256: json(v6.files['enterprise.json']).chainLink.runContentSha256 } })))).toContain('CHAIN_LINK_NOT_IN_SEGMENT');
  });
  it('a segment that honestly starts later is reported TRUNCATED_BEFORE_FIRST_ENTRY (retention), not as tampering', () => {
    const p = build(cov({ snapshot: { pinnedHeads: [{ ledger: 'CHAIN', head: chain[3].chainHash, count: 4 }], pending: { auditPending: 0, migrationPending: 0 } } }), { chainSegment: segmentOf(strip(chain).slice(1), { startsAtGenesis: false }) });
    const r = verify(p.zip); expect(r.failures).toEqual([]); expect(r.dimensions.CHAIN_INTEGRITY.segment.boundary).toBe('TRUNCATED_BEFORE_FIRST_ENTRY');
  });
  it('a segment cut at the tail and resealed contradicts the signed pinned head', () => {
    const E = strip(chain).slice(0, 3);
    const r = verify(reseal(v6.files, (e) => { e.chainSegment = { ...segmentOf(E, { declaredHeadIndex: 2, declaredHeadHash: chain[2].chainHash }), genesisPreviousHash: GENESIS_PREVIOUS_HASH }; }));
    expect(codes(r)).toEqual(expect.arrayContaining(['DECLCOV_HEAD_MISMATCH']));
  });
});

describe('key lifecycle', () => {
  const hist = (o: any) => [{ keyId: signingKeyInfo(S1, 1).keyId, fingerprint: FP1, generation: 1, activatedAtUtc: '2026-01-01T00:00:00.000Z', retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false, ...o }];
  const gen = () => json(v6.files['manifest.json']).generatedAtUtc as string;
  it('revoked AFTER signing => VERIFIED_BUT_KEY_LATER_REVOKED with the instant; revoked at/before signing or strict => KEY_REVOKED fails; unknown key => standing reported', () => {
    const after = new Date(Date.parse(gen()) + 1000).toISOString(), before = new Date(Date.parse(gen()) - 1000).toISOString();
    expect(verify(v6.zip, { trustedFingerprints: [FP1], keyHistory: hist({ revokedAtUtc: after }) }).dimensions.AUTHENTICITY).toMatchObject({ status: 'VERIFIED_BUT_KEY_LATER_REVOKED', revokedAtUtc: after });
    const r = verify(v6.zip, { trustedFingerprints: [FP1], keyHistory: hist({ revokedAtUtc: before }) }); expect(r.ok).toBe(false); expect(codes(r)).toContain('AUTH_KEY_REVOKED');
    expect(codes(verify(v6.zip, { keyHistory: hist({ revokedAtUtc: after, revocationStrict: true }) }))).toContain('AUTH_KEY_REVOKED');
    expect(verify(v6.zip, { keyHistory: [] }).dimensions.AUTHENTICITY.keyStanding).toBe('KEY_UNKNOWN_IN_HISTORY');
    expect(keyStanding('rk_x', gen(), null).standing).toBe('KEY_NOT_REVOKED');
  });
  it('rotation: packs of old and new key both verify against the trusted SET; pinning only the new key refuses the old pack', () => {
    const p2 = build(cov({ seed: S2 }));
    for (const z of [v6.zip, p2.zip]) expect(verify(z, { trustedFingerprints: [FP1, FP2] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect(verify(p2.zip, { trustedFingerprints: [FP2] }).ok).toBe(true);
    expect(codes(verify(v6.zip, { trustedFingerprints: [FP2] }))).toContain('AUTH_KEY_NOT_TRUSTED');
  });
});

describe('CLI', () => {
  const run = (args: string[]) => spawnSync('node', [join(process.cwd(), 'tools/verify_evidence_pack.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
  it('prints the dimensions; --trusted-key-fingerprint pins; --require-authentic fails when unpinned; unknown option is a usage error', () => {
    const p = join(mkdtempSync(join(tmpdir(), 'ftpk-')), 'p.zip'); writeFileSync(p, v6.zip);
    const a = run([p]); expect(a.stderr).toBe(''); expect(a.status).toBe(0); expect(a.stdout).toContain('AUTHENTICITY: UNVERIFIED_KEY_PROVENANCE'); expect(a.stdout).toContain('SOURCE_COMPLETENESS: NOT_ESTABLISHED_BY_SIGNATURE');
    const b = run(['--json', '--trusted-key-fingerprint', FP1, p]); expect(b.status).toBe(0); expect(JSON.parse(b.stdout).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect(run(['--require-authentic', p]).status).toBe(1); expect(run(['--require-authentic', '--trusted-key-fingerprint', FP1, p]).status).toBe(0);
    expect(run(['--bogus', p]).status).toBe(2);
  });
});
