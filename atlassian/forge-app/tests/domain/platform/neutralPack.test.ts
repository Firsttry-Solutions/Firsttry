/** R77 NEUTRAL evidence pack: versioned, additive; Jira DC and Confluence move onto it; formats 2-6 and shipped output unchanged; dispatch and relabel/downgrade negative controls. */
import { describe, it, expect } from 'vitest';
import { createHmac, createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildNeutralPack, NEUTRAL_PACK_FILES, neutralSummaryCsv } from '../../../src/domain/platform/neutralPack';
import { PLATFORM_IDS } from '../../../src/domain/platform';
import { JiraDataCenterAdapter } from '../../../src/domain/platform/adapters/jiraDataCenter';
import { ConfluenceAdapter } from '../../../src/domain/platform/adapters/confluence';
import { makeDeterministicZip } from '../../../src/zip/deterministicZip';
import { canonicalJson } from '../../../src/domain/enterprise/canonical';
import { SITE, fakeJiraDc } from '../../support/platform/jiraDcFixtures.mts';
import { SITE as CSITE, fakeConfluence } from '../../support/platform/confluenceFixtures.mts';
import { CONFLUENCE_BRIDGE_OPTS, JIRA_DC_BRIDGE_OPTS, packFromResult } from '../../support/platform/packFromBridge.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
const root = join(__dirname, '../../..'); const NOW = '2026-12-09T12:00:00.000Z';
const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'np-test').update(m).digest('hex') };
const sha = (b: string | Uint8Array) => createHash('sha256').update(b).digest('hex');
const SRC_DISPATCH = readFileSync(join(root, 'tools/verify_neutral_pack.mjs'), 'utf8'); const SRC_CORE = readFileSync(join(root, 'tools/verify_evidence_pack.mjs'), 'utf8');
const V = async () => (await import('../../../tools/verify_neutral_pack.mjs')) as any;
const dc = async () => new JiraDataCenterAdapter().collect({ transport: fakeJiraDc(), hmac, scope: SITE, nowUtc: NOW });
const cf = async () => new ConfluenceAdapter().collect({ transport: fakeConfluence(), hmac, scope: CSITE, nowUtc: NOW });
const build = (r: any, attributes?: any) => { const b = buildNeutralPack(r, { generatedAtUtc: NOW, verifierSource: SRC_DISPATCH, coreVerifierSource: SRC_CORE, attributes, makeZip: makeDeterministicZip }); if (!b.ok) throw new Error(b.errors.join()); return b.value; };
/** Re-forges a pack the way an attacker who can recompute every hash would: mutate neutral.json (and/or files), then re-derive the neutral hash and the manifest file list. */
function forge(files: Record<string, Buffer>, mut: (n: any, m: any, f: Record<string, Buffer>) => void): Buffer {
  const f = { ...files }; const n = JSON.parse(f['neutral.json'].toString()); const m = JSON.parse(f['manifest.json'].toString()); mut(n, m, f);
  if (!('keepNeutral' in f)) f['neutral.json'] = Buffer.from(canonicalJson(n)); m.neutralCanonicalSha256 = sha(f['neutral.json']); m.neutralCanonicalSha256 = sha(canonicalJson(JSON.parse(f['neutral.json'].toString())));
  m.files = Object.keys(f).filter(p => p !== 'manifest.json').sort().map(p => ({ path: p, bytes: f[p].length, sha256: sha(f[p]) })); f['manifest.json'] = Buffer.from(canonicalJson(m));
  return Buffer.from(makeDeterministicZip(Object.keys(f).sort().map(path => ({ path, bytes: f[path] }))));
}
const codes = (r: any) => r.failures.map((x: string) => x.split(':')[0]);

describe('neutral pack: build and verify', () => {
  it('Jira Data Center and Confluence packs verify through the dispatcher; the file set is the documented one; same inputs give identical bytes', async () => {
    const { verifyAnyPack } = await V();
    for (const [r, plat] of [[await dc(), 'JIRA_DATA_CENTER'], [await cf(), 'CONFLUENCE_CLOUD']] as const) {
      const p = build(r, { collectedWith: 'fixture', containerCount: r.resources.length }); expect(Object.keys(p.files).sort()).toEqual([...NEUTRAL_PACK_FILES].sort());
      const v = verifyAnyPack(p.zip); expect(v, JSON.stringify(v.failures)).toMatchObject({ ok: true, failures: [], platform: plat, formatVersion: 1 }); expect(v.dimensions.AUTHENTICITY.status).toBe('NOT_SIGNED'); expect(v.dimensions.SEMANTIC_FIDELITY.status).toBe('NOT_CLAIMED');
      expect(v.fields.notVerified.some((f: any) => f.code === 'NO_SEMANTIC_FIDELITY_CLAIM')).toBe(true); expect(build(r, { collectedWith: 'fixture', containerCount: r.resources.length }).zip.equals(p.zip)).toBe(true);
      const n = JSON.parse(p.files['neutral.json'].toString()); expect(n.coverage.overall).toBe('UNKNOWN'); expect(n.limitations.map((l: any) => l.code)).toEqual(['NO_SEMANTIC_FIDELITY_CLAIM', 'COVERAGE_NOT_COMPLETE']); expect(n.extension.platform).toBe(plat); expect(n.extension.attributes.collectedWith).toBe('fixture');
      expect(p.files['summary.csv'].toString()).toBe(neutralSummaryCsv(r.facts)); expect(JSON.stringify(n)).not.toMatch(/Casey|casey\.|JIRAUSER|avatar/);
    }
  });
  it('the pack is self-contained: the embedded dispatcher and verifier verify it with plain node (exit 0), and reject a one-byte tamper (exit 1)', async () => {
    const p = build(await dc()); const d = mkdtempSync(join(tmpdir(), 'np-')); for (const f of ['verify.mjs', 'verify_evidence_pack.mjs']) writeFileSync(join(d, f), p.files[f]); writeFileSync(join(d, 'p.zip'), p.zip);
    const env = { ...process.env }; delete (env as any).FT_VERIFY_NO_MAIN;
    const ok = spawnSync('node', [join(d, 'verify.mjs'), join(d, 'p.zip')], { env }); expect(ok.status, ok.stdout.toString() + ok.stderr.toString()).toBe(0); expect(ok.stdout.toString()).toMatch(/INTEGRITY_VERIFIED/);
    const z = Buffer.from(p.zip); z[Math.floor(z.length / 2)] ^= 0x01; writeFileSync(join(d, 't.zip'), z); expect(spawnSync('node', [join(d, 'verify.mjs'), join(d, 't.zip')], { env }).status).toBe(1);
    expect(sha(p.files['verify_evidence_pack.mjs'])).toBe(sha(SRC_CORE));
  });
  it('the platform list of the verifier equals the contracts (no drift)', async () => { const { NEUTRAL_PLATFORMS } = await V(); expect([...NEUTRAL_PLATFORMS].sort()).toEqual([...PLATFORM_IDS].sort()); });
  it('the builder refuses a result with a bad platform label, a bad record hash, a foreign evidence record or an attribute that is not a primitive', async () => {
    const r: any = await dc(); const bad = (x: any, a?: any) => buildNeutralPack(x, { generatedAtUtc: NOW, verifierSource: 'x', coreVerifierSource: 'y', attributes: a, makeZip: makeDeterministicZip });
    expect(bad({ ...r, platform: 'NOPE' }).ok).toBe(false); expect(bad({ ...r, evidence: [{ ...r.evidence[0], count: 99 }] }).ok).toBe(false); expect(bad({ ...r, scope: 'a b' }).ok).toBe(false);
    const cfr: any = await cf(); expect(bad({ ...r, evidence: cfr.evidence }).ok).toBe(false); expect(bad(r, { nested: { a: 1 } }).ok).toBe(false); expect(bad(r, { 'Bad Key': 1 }).ok).toBe(false);
  });
});

describe('existing packs are unaffected (backward compatibility)', () => {
  it('Jira-shaped format 5 packs (Azure-style bridge outputs for Data Center and Confluence) verify through the dispatcher with a result IDENTICAL to the shipped verifier', async () => {
    const { verifyAnyPack } = await V(); const core: any = await import('../../../tools/verify_evidence_pack.mjs');
    for (const [r, o, j] of [[await dc(), JIRA_DC_BRIDGE_OPTS(SITE), 'job_np_0001'], [await cf(), CONFLUENCE_BRIDGE_OPTS(CSITE), 'job_np_0002']] as const) {
      const b = packFromResult(r, j, o); if (!b.pack.ok) throw new Error(b.pack.errors.join()); const a = verifyAnyPack(b.pack.value.zip); expect(a.ok).toBe(true); expect(JSON.stringify(a)).toBe(JSON.stringify(core.verifyPack(b.pack.value.zip)));
    }
  });
  it('shipped files are byte-identical: the unchanged verifier source, the shipped builders, and a pinned format 5 pack digest for an existing (Confluence) fixture', async () => {
    const b = packFromResult(await cf(), 'job_pin_0001', CONFLUENCE_BRIDGE_OPTS(CSITE)); if (!b.pack.ok) throw new Error(b.pack.errors.join());
    expect(sha(SRC_CORE)).toBe(PINNED.coreVerifier); expect(sha(b.pack.value.zip)).toBe(PINNED.format5Pack);
    for (const [f, h] of Object.entries(PINNED.shipped)) expect(sha(readFileSync(join(root, f))), f).toBe(h);
  });
  it('a neutral pack is not a Jira-shaped pack and the reverse (relabelled in either direction, even with every hash recomputed)', async () => {
    const { verifyAnyPack } = await V(); const p = build(await dc());
    // neutral relabelled as a shipped format 5 pack
    const down = forge(p.files, (_n, m) => { m.format = 'firsttry-evidence-pack'; m.formatVersion = 5; }); const d = verifyAnyPack(down); expect(d.ok).toBe(false); expect(codes(d)).toEqual(expect.arrayContaining(['MISSING_FILE', 'UNEXPECTED_FILE']));
    // a shipped pack relabelled as neutral
    const b = packFromResult(await dc(), 'job_np_0003', JIRA_DC_BRIDGE_OPTS(SITE)); if (!b.pack.ok) throw new Error(b.pack.errors.join());
    const mm = JSON.parse(b.pack.value.files['manifest.json'].toString()); mm.format = 'firsttry-neutral-evidence-pack'; mm.formatVersion = 1; const f2 = { ...b.pack.value.files, 'manifest.json': Buffer.from(JSON.stringify(mm)) };
    const up = Buffer.from(makeDeterministicZip(Object.keys(f2).sort().map(path => ({ path, bytes: f2[path] })))); const u = verifyAnyPack(up); expect(u.ok).toBe(false);
    // a neutral.json smuggled into a shipped pack
    const f3 = { ...b.pack.value.files, 'neutral.json': p.files['neutral.json'] }; const sm = verifyAnyPack(Buffer.from(makeDeterministicZip(Object.keys(f3).sort().map(path => ({ path, bytes: f3[path] }))))); expect(sm.ok).toBe(false); expect(codes(sm)).toContain('UNEXPECTED_FILE');
  });
});

describe('negative controls (an attacker who recomputes hashes is still refused where the content disagrees with itself)', () => {
  const att = async () => { const { verifyAnyPack } = await V(); const p = build(await dc()); return { verifyAnyPack, p }; };
  it('unknown or relabelled schema version, unknown format, unreadable manifest', async () => {
    const { verifyAnyPack, p } = await att();
    expect(codes(verifyAnyPack(forge(p.files, (_n, m) => { m.formatVersion = 2; m.neutralSchema = 'firsttry-neutral-evidence/2'; })))).toContain('UNSUPPORTED_FORMAT');
    expect(codes(verifyAnyPack(forge(p.files, (_n, m) => { m.formatVersion = 99; })))).toContain('UNSUPPORTED_FORMAT');
    expect(codes(verifyAnyPack(forge(p.files, (n, m) => { n.schema = 'firsttry-neutral-evidence/2'; })))).toEqual(expect.arrayContaining(['UNSUPPORTED_SCHEMA']));
    expect(codes(verifyAnyPack(forge(p.files, (_n, m) => { m.neutralSchema = 'firsttry-neutral-evidence/9'; })))).toContain('SCHEMA_VERSION_MISMATCH');
    expect(verifyAnyPack(forge(p.files, (_n, m) => { m.format = 'something-else'; })).ok).toBe(false);
    const f = { ...p.files, 'manifest.json': Buffer.from('{not json') }; expect(verifyAnyPack(Buffer.from(makeDeterministicZip(Object.keys(f).sort().map(path => ({ path, bytes: f[path] }))))).ok).toBe(false);
    expect(verifyAnyPack(Buffer.from('not a zip')).ok).toBe(false);
  });
  it('platform and scope mismatches: manifest, document, any record, any evidence record, the extension block, an unknown platform', async () => {
    const { verifyAnyPack, p } = await att();
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.platform = 'CONFLUENCE_CLOUD'; })))).toContain('PLATFORM_MISMATCH');
    expect(codes(verifyAnyPack(forge(p.files, (n, m) => { m.platform = 'CONFLUENCE_CLOUD'; })))).toContain('PLATFORM_MISMATCH');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.facts[0].resource.platform = 'GITHUB'; })))).toContain('PLATFORM_MISMATCH');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.principals[0].actor.platform = 'JIRA_CLOUD'; })))).toContain('PLATFORM_MISMATCH');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.resources[0].scope = 'another-tenant'; })))).toContain('PLATFORM_MISMATCH');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.evidence[0].platform = 'GITHUB'; })))).toEqual(expect.arrayContaining(['PLATFORM_MISMATCH', 'EVIDENCE_RECORD_HASH_MISMATCH']));
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.extension.platform = 'GITHUB'; })))).toEqual(expect.arrayContaining(['PLATFORM_MISMATCH', 'EXTENSION_INVALID']));
    expect(codes(verifyAnyPack(forge(p.files, (n, m) => { n.platform = 'MARS'; m.platform = 'MARS'; })))).toContain('PLATFORM_UNKNOWN');
  });
  it('content disagreeing with itself: evidence record hash, summary table, coverage state, missing limitations, extension block, malformed facts', async () => {
    const { verifyAnyPack, p } = await att();
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.evidence[0].payload = []; n.evidence[0].count = 0; })))).toContain('EVIDENCE_RECORD_HASH_MISMATCH');
    expect(codes(verifyAnyPack(forge(p.files, (_n, _m, f) => { f['summary.csv'] = Buffer.from(f['summary.csv'].toString().replace('BROWSE_PROJECTS', 'XROWSE_PROJECTS')); })))).toContain('CSV_EVIDENCE_MISMATCH');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.coverage.overall = 'COMPLETE'; })))).toContain('INVALID_COVERAGE');
    expect(codes(verifyAnyPack(forge(p.files, (n, m) => { n.coverage.byDataset.projects = 'WRONG'; })))).toContain('INVALID_COVERAGE');
    expect(codes(verifyAnyPack(forge(p.files, (n, m) => { n.limitations = n.limitations.filter((l: any) => l.code !== 'COVERAGE_NOT_COMPLETE'); })))).toContain('REQUIRED_LIMITATION_MISSING');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.limitations = n.limitations.filter((l: any) => l.code !== 'NO_SEMANTIC_FIDELITY_CLAIM'); })))).toContain('REQUIRED_LIMITATION_MISSING');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.extension.attributes.x = { nested: 1 }; })))).toContain('EXTENSION_INVALID');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.extension.nativeKinds = ['other']; })))).toContain('EXTENSION_INVALID');
    expect(codes(verifyAnyPack(forge(p.files, (n) => { n.facts[0].grantKind = 'MAGIC'; })))).toContain('FACT_INVALID');
    expect(codes(verifyAnyPack(forge(p.files, (_n, m) => { m.coverageOverall = 'COMPLETE'; })))).toContain('INVALID_COVERAGE');
  });
  it('file-level tampering: one byte in any file, a re-hashed edit of a non-evidence file is only caught where the content is checked, an extra or missing file, a stale neutral hash', async () => {
    const { verifyAnyPack, p } = await att(); expect(verifyAnyPack(p.zip).ok).toBe(true);
    for (const name of Object.keys(p.files)) { const z = Buffer.from(p.zip); const i = z.indexOf(p.files[name]); const j = i + Math.floor(p.files[name].length / 2); z[j] ^= 0x01; expect(verifyAnyPack(z).ok, name).toBe(false); }
    expect(codes(verifyAnyPack(forge(p.files, (_n, _m, f) => { f['extra.txt'] = Buffer.from('x'); })))).toEqual(expect.arrayContaining(['UNEXPECTED_FILE']));
    const noSummary = forge(p.files, (_n, _m, f) => { delete f['summary.csv']; }); expect(codes(verifyAnyPack(noSummary))).toContain('MISSING_FILE');
    const f = JSON.parse(p.files['manifest.json'].toString()); f.neutralCanonicalSha256 = '0'.repeat(64); const z2 = { ...p.files, 'manifest.json': Buffer.from(canonicalJson(f)) };
    expect(codes(verifyAnyPack(Buffer.from(makeDeterministicZip(Object.keys(z2).sort().map(path => ({ path, bytes: z2[path] }))))))).toContain('NEUTRAL_HASH_MISMATCH');
    expect(verifyAnyPack(p.zip, { requireSigned: true }).ok).toBe(false);
  });
});
/** Digests measured on origin/dev/r77-write-caps (eacb9fec) with the same fixture: the neutral work must not change any of them. */
/** R77 P08/P12 (2026-12-16): the SOURCE digest of src/domain/enterprise/reporting/packFormat5.ts was re-pinned for two ADDITIVE, opt-in changes (optional periodCoverage section; opt-in decisions/sign-offs report listing). Re-pinned again for ONE more additive, opt-in change: when the comparison with the previous run was chosen but left out as too large, the README and report say so in words. The pack OUTPUT digest below (format5Pack) is deliberately NOT changed: existing packs stay byte-identical. */
/** R77 D05 (2026-12-16): coreVerifier re-pinned for ONE additive change: drift recomputation (recomputeDrift, driftEvidence status) added to the verifier; parity with the engine is pinned by tests/tools/driftRecomputeParityR77.test.ts. Packs without driftEvidence verify exactly as before. R77 D05 also re-pinned the SOURCE digest of packFormat5.ts for one additive, opt-in change (optional driftEvidence section; absent: output bytes identical). The format 5 pack digest changes only because the pack embeds the verifier file (verify.mjs). */
// PackFormat5.ts pin updated for the chunk reader receives the chunk sha256 (content-addressed keys); the pinned pack digest and the core verifier digest are UNCHANGED (existing packs are byte-identical)
const PINNED = { coreVerifier: '32b2b497e276615de3bc35e438cb4968677a7fd2f1a82cae43961e71efc45c34', format5Pack: '0e8ddad013f989702143124e15fdb9aa67137ece68082992ef5c8bc623635faf', shipped: {"src/export/evidencePack.ts": "942d575dbe5deffff0d492f340920e9dd80524b70c661683da75da273c4f306d", "src/domain/enterprise/reporting/packFormat5.ts": "951a657c5c06d54ad19625eed35e1e2bc0780d650e091ee4846caaf7d5cd94f3", "src/export/verifierSource.generated.ts": "56e69237777c386a9f557dcd31a81a507b4d89ca3440dffe692983b49d150945", "src/zip/deterministicZip.ts": "cca723dcfa6cfc2df590de7426496c38a2ce9adf4d19ac303b4e3601487076ab"} as Record<string, string> };
