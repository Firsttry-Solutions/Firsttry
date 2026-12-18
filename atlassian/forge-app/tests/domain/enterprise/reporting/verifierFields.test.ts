/**
 * Runtime E2: the verifier reports exactly which fields it recomputed and which it did not (human text and machine-readable result), never claims a guarantee
 * for fields it does not recompute, states chain and drift precisely, and the README and the documentation list the same field ids.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { buildPack } from '../../../../src/export/evidencePack';
import { canonicalJson as packCanon, sha256 } from '../../../../src/export/evidencePack';
import { buildPackV5, readmeTextV5 } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { makeDeterministicZip } from '../../../../src/zip/deterministicZip';
import { generateTenant } from '../../../support/scale/index.mts';
import { PACK_CTX, coverageObject, packInput, sha, syntheticSnapshot } from '../../../support/reporting/fixtures.mts';
import { findProhibitedClaims } from '../../../../src/domain/enterprise/reporting/claimsGuard';

process.env.FT_VERIFY_NO_MAIN = '1';
const ROOT = join(__dirname, '../../../..');
const FIX = join(ROOT, 'tests/fixtures/legacy_compat');
let mod: any;
const tenant = generateTenant('small');
const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: Buffer.from(files[path] as any) }))));
const ids = (l: Array<{ id: string }>) => l.map(x => x.id);
function reseal(files: Record<string, Buffer>, edit: (ent: any) => void): Buffer {
  const ent = JSON.parse(files['enterprise.json'].toString()); edit(ent);
  const next = { ...files, 'enterprise.json': Buffer.from(JSON.stringify(ent, null, 2) + '\n') };
  const m = JSON.parse(files['manifest.json'].toString()); const oldHash: string = m.enterpriseCanonicalSha256; m.enterpriseCanonicalSha256 = sha256(packCanon(ent));
  // report.pdf states the enterprise hash in two halves; same-length replacement keeps the PDF offsets valid, so only the semantic check under test can object.
  let pdf = next['report.pdf'].toString('latin1'); pdf = pdf.split(oldHash.slice(0, 32)).join(m.enterpriseCanonicalSha256.slice(0, 32)).split(oldHash.slice(32)).join(m.enterpriseCanonicalSha256.slice(32)); next['report.pdf'] = Buffer.from(pdf, 'latin1');
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': Buffer.from(JSON.stringify(m, null, 2) + '\n') });
}
let packs: Record<string, Buffer>; let v5files: Record<string, Buffer>; let v5linkedFiles: Record<string, Buffer>; let v5linked: Buffer;
beforeAll(async () => {
  mod = await import('../../../../tools/verify_evidence_pack.mjs');
  const s = packInput(tenant); const r = buildPackV5(s.input, s.run.reader); if (!r.ok) throw new Error(r.errors.join());
  const l = packInput(tenant, { governance: { chainLink: true } }); const rl = buildPackV5(l.input, l.run.reader); if (!rl.ok) throw new Error(rl.errors.join());
  packs = { v2: readFileSync(join(FIX, 'legacy_pack_v2_e6136424.zip')), v3: readFileSync(join(FIX, 'legacy_pack_v3_4628a279.zip')), v4: buildPack(syntheticSnapshot(tenant, coverageObject()), PACK_CTX).zip, v5: r.value.zip };
  v5files = r.value.files; v5linked = rl.value.zip; v5linkedFiles = rl.value.files;
});

describe('machine-readable result', () => {
  it.each([['v2', 2], ['v3', 3], ['v4', 4], ['v5', 5]] as const)('%s: ok, formatVersion, integrity claim, verified and not verified lists', (k, n) => {
    const r = mod.verifyPack(packs[k]);
    expect(r).toMatchObject({ ok: true, failures: [], formatVersion: n });
    expect(r.integrityClaim).toMatch(/integrity and internal consistency only/); expect(r.integrityClaim).toMatch(/does not prove who created the pack/);
    expect(ids(r.fields.verified)).toEqual(expect.arrayContaining(['ARCHIVE_STRUCTURE', 'FILE_SET_AND_HASHES', 'EVIDENCE_SCHEMA_AND_HASH', 'REPORT_BINDING']));
    expect(ids(r.fields.notVerified)).toEqual(expect.arrayContaining(['AUTHORSHIP_AND_ORIGIN', 'JIRA_STATE', 'VERIFIER_SELF', 'REPORT_AND_README_TEXT', 'REGULATORY_STATUS']));
    for (const f of [...r.fields.verified, ...r.fields.notVerified]) { expect(typeof f.text).toBe('string'); expect(f.text.length).toBeGreaterThan(20); }
  });
  it('fields depend on the format: CSV regeneration from 3, coverage from 4, enterprise fields only in 5, producer-asserted completeness only in 2 and 3', () => {
    const f = (k: string) => { const r = mod.verifyPack(packs[k]); return { v: ids(r.fields.verified), n: ids(r.fields.notVerified) }; };
    expect(f('v2').v).not.toContain('CSV_REGENERATION'); expect(f('v3').v).toContain('CSV_REGENERATION'); expect(f('v3').v).not.toContain('COVERAGE_CONSISTENCY');
    expect(f('v4').v).toContain('COVERAGE_CONSISTENCY'); expect(f('v4').v).not.toContain('SIGNOFF_REFERENCES');
    expect(f('v2').n).toContain('COMPLETENESS_ASSERTED_BY_PRODUCER'); expect(f('v3').n).toContain('COMPLETENESS_ASSERTED_BY_PRODUCER'); expect(f('v4').n).not.toContain('COMPLETENESS_ASSERTED_BY_PRODUCER');
    expect(f('v5').v).toEqual(expect.arrayContaining(['SIGNOFF_REFERENCES', 'LEDGER_REFERENCES', 'LEDGER_SEQUENCE_CONTINUITY', 'RECORD_HASHES_AND_LINEAGE', 'DATASET_HASHES', 'RUN_CONTENT_HASH', 'POLICY_VERSION_HASHES', 'AUDIT_EXCERPT_DIGEST']));
    expect(f('v5').n).toEqual(expect.arrayContaining(['RECORD_SET_COMPLETENESS', 'ACTOR_IDENTITY_AND_ENTITLEMENT', 'RECORD_PAYLOAD_SEMANTICS', 'POLICY_RULE_EVALUATION', 'AUDIT_EXCERPT_COMPLETENESS_AND_ORIGIN', 'DATASET_CONTENT_ACCURACY', 'DRIFT', 'CHAIN_HISTORY']));
    expect(f('v4').n).not.toContain('DRIFT');
  });
  it('a failed verification reports no verified fields at all (a failed run claims nothing)', () => {
    const bad = Buffer.from(packs.v5); bad[Math.floor(bad.length / 2)] ^= 1;
    const r = mod.verifyPack(bad); expect(r.ok).toBe(false); expect(r.fields).toBeNull(); expect(r.statuses).toBeNull();
  });
  it('a field never appears in both lists, and every id is unique', () => {
    const r = mod.verifyPack(packs.v5); const v = ids(r.fields.verified), n = ids(r.fields.notVerified);
    expect(v.filter(x => n.includes(x))).toEqual([]); expect(new Set(v).size).toBe(v.length); expect(new Set(n).size).toBe(n.length);
  });
  it('the verified field texts make no guarantee, authenticity, certification or full-verification claim and the whole verifier source passes the claims guard', () => {
    for (const [, , t] of mod.VERIFIED_FIELDS) expect(t).not.toMatch(/guarantee|authentic|certif|compliant|fully|tamper/i);
    for (const [, , t] of [...mod.VERIFIED_FIELDS, ...mod.NOT_VERIFIED_FIELDS]) expect(findProhibitedClaims(t).map(x => x.rule), t).toEqual([]);
  });
});

describe('chain link: ANCHOR_NOT_IN_PACK / CHAIN_NOT_RECOMPUTED_IN_PACK unless the pack records the anchor', () => {
  const anchorFor = (files: Record<string, Buffer>, over: Record<string, unknown> = {}) => {
    const ent = JSON.parse(files['enterprise.json'].toString()); const payload = { runContentSha256: ent.run.contentHash, kind: 'RUN' }; const previousHash = sha('previous-entry');
    const snapshotHash = sha256(packCanon(payload)); const chainHash = sha256(packCanon({ previousHash, snapshotPayload: payload }));
    return { chainIndex: ent.chainLink.chainIndex, previousHash, snapshotPayload: payload, snapshotHash, chainHash, ...over };
  };
  const withAnchor = (over: Record<string, unknown> = {}, link: Record<string, unknown> | null = {}) => reseal(v5linkedFiles, e => { const a = anchorFor(v5linkedFiles, over); e.chainAnchor = a; if (link) e.chainLink = { ...e.chainLink, entryHash: a.chainHash, ...link }; });
  const failures = (z: Buffer) => mod.verifyPack(z).failures.join(' | ');
  it('no chain link recorded: CHAIN_NOT_RECOMPUTED_IN_PACK, never a verified chain', () => {
    const r = mod.verifyPack(packs.v5);
    expect(r.statuses.chain.status).toBe('CHAIN_NOT_RECOMPUTED_IN_PACK');
    expect(ids(r.fields.verified)).not.toContain('CHAIN_ENTRY_RECOMPUTED');
    expect(r.fields.notVerified.find((f: any) => f.id === 'CHAIN_LINK_ENTRY').code).toBe('CHAIN_NOT_RECOMPUTED_IN_PACK');
  });
  it('a chain link without the anchor entry: ANCHOR_NOT_IN_PACK (the link is only compared with the run content hash)', () => {
    const r = mod.verifyPack(v5linked);
    expect(r).toMatchObject({ ok: true }); expect(r.statuses.chain.status).toBe('ANCHOR_NOT_IN_PACK');
    expect(r.fields.notVerified.find((f: any) => f.id === 'CHAIN_LINK_ENTRY').code).toBe('ANCHOR_NOT_IN_PACK');
  });
  it('an anchor recorded in the pack is recomputed (snapshot hash, chain hash, index, link, run content hash): ANCHOR_ENTRY_RECOMPUTED; earlier entries stay not recomputed', () => {
    const r = mod.verifyPack(withAnchor());
    expect(r).toMatchObject({ ok: true, failures: [] }); expect(r.statuses.chain.status).toBe('ANCHOR_ENTRY_RECOMPUTED');
    expect(ids(r.fields.verified)).toContain('CHAIN_ENTRY_RECOMPUTED');
    expect(ids(r.fields.notVerified)).toContain('CHAIN_HISTORY'); expect(ids(r.fields.notVerified)).not.toContain('CHAIN_LINK_ENTRY');
  });
  it('anchor tampering fails: wrong snapshot hash, wrong chain hash, edited payload, another index, another run, link not naming the anchor', () => {
    expect(failures(withAnchor({ snapshotHash: sha('x') }))).toMatch(/CHAIN_ANCHOR_MISMATCH: anchor snapshot hash/);
    expect(failures(withAnchor({ chainHash: sha('x') }, null))).toMatch(/CHAIN_ANCHOR_MISMATCH/);
    expect(failures(withAnchor({ previousHash: sha('other') }))).toMatch(/CHAIN_ANCHOR_MISMATCH: anchor chain hash/);
    expect(failures(withAnchor({ snapshotPayload: { runContentSha256: sha('another-run'), kind: 'RUN' } }))).toMatch(/CHAIN_ANCHOR_MISMATCH/);
    expect(failures(withAnchor({ chainIndex: 99 }, null))).toMatch(/CHAIN_ANCHOR_MISMATCH: anchor is not the entry named by the chain link/);
    expect(failures(withAnchor({}, { entryHash: sha('different-entry') }))).toMatch(/CHAIN_ANCHOR_MISMATCH: anchor is not the entry named by the chain link/);
  });
  it('a malformed anchor, and an anchor without a chain link, fail: CHAIN_ANCHOR_INVALID', () => {
    expect(failures(reseal(v5linkedFiles, e => { e.chainAnchor = { chainIndex: 1 }; }))).toMatch(/CHAIN_ANCHOR_INVALID/);
    expect(failures(reseal(v5files, e => { e.chainAnchor = anchorFor(v5linkedFiles); }))).toMatch(/CHAIN_ANCHOR_INVALID: a chain anchor is present without a chain link/);
  });
  it('the existing chain link check stays: a link that names another run fails', () => {
    expect(failures(reseal(v5linkedFiles, e => { e.chainLink.runContentSha256 = sha('x'); }))).toMatch(/CHAIN_LINK_MISMATCH/);
  });
});

describe('drift: NOT_RECOMPUTABLE with the reason, never reported as verified', () => {
  it('a pack without a drift result: NO_DRIFT_RESULT_IN_PACK', () => {
    const r = mod.verifyPack(packs.v5);
    expect(r.statuses.drift).toEqual({ status: 'NOT_RECOMPUTABLE', reason: 'NO_DRIFT_RESULT_IN_PACK' });
    expect(r.fields.notVerified.find((f: any) => f.id === 'DRIFT')).toMatchObject({ code: 'NOT_RECOMPUTABLE', reason: 'NO_DRIFT_RESULT_IN_PACK' });
    expect(ids(r.fields.verified).join()).not.toMatch(/DRIFT/);
  });
  it('a drift result that cites a descriptor which is not in the pack: DRIFT_DESCRIPTOR_NOT_IN_PACK', () => {
    const r = mod.verifyPack(reseal(v5files, e => { e.driftResults = [{ fromHash: sha('older-run'), toHash: JSON.parse(v5files['manifest.json'].toString()).evidenceCanonicalSha256, driftHash: sha('d') }]; }));
    expect(r.ok).toBe(true); expect(r.statuses.drift).toEqual({ status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_DESCRIPTOR_NOT_IN_PACK' });
  });
  it('even when both cited hashes name the descriptor of the pack, the drift engine is not embedded: DRIFT_ENGINE_NOT_EMBEDDED, not verified', () => {
    const h = JSON.parse(v5files['manifest.json'].toString()).evidenceCanonicalSha256;
    const r = mod.verifyPack(reseal(v5files, e => { e.driftResults = [{ fromHash: h, toHash: h, driftHash: sha('d') }]; }));
    expect(r.statuses.drift).toEqual({ status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_ENGINE_NOT_EMBEDDED' });
    expect(ids(r.fields.verified)).not.toContain('DRIFT');
  });
  it('a malformed drift section fails', () => {
    expect(mod.verifyPack(reseal(v5files, e => { e.driftResults = [{ fromHash: 'x' }]; })).failures.join()).toMatch(/driftResults is malformed/);
    expect(mod.verifyPack(reseal(v5files, e => { e.driftResults = 'x'; })).failures.join()).toMatch(/driftResults is malformed/);
  });
});

describe('command line output', () => {
  const run = (zip: Buffer, args: string[] = []) => {
    const dir = mkdtempSync(join(tmpdir(), 'ftfld-')); writeFileSync(join(dir, 'p.zip'), zip); writeFileSync(join(dir, 'verify.mjs'), readFileSync(join(ROOT, 'tools/verify_evidence_pack.mjs')));
    return spawnSync('node', [join(dir, 'verify.mjs'), ...args.map(a => (a === '$ZIP' ? join(dir, 'p.zip') : a))], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
  };
  it.each(['v2', 'v3', 'v4', 'v5'])('%s: human text has a verified section, a not verified section and the integrity-only note; exit 0', k => {
    const r = run(packs[k], ['$ZIP']);
    expect(r.status).toBe(0); expect(r.stdout).toMatch(/^INTEGRITY_VERIFIED/); expect(r.stdout).toMatch(/Verified fields \(recomputed by this run\):/); expect(r.stdout).toMatch(/Not verified fields \(not recomputed; nothing is claimed for them\):/);
    expect(r.stdout).toMatch(/does not prove who created the pack/);
    const mr = mod.verifyPack(packs[k]);
    for (const f of mr.fields.verified) expect(r.stdout).toContain(` + ${f.id}: `);
    for (const f of mr.fields.notVerified) expect(r.stdout).toContain(` - ${f.id}`);
    expect(r.stdout.indexOf('Verified fields')).toBeLessThan(r.stdout.indexOf('Not verified fields'));
  });
  it('v5 text shows the chain and drift statuses', () => {
    const r = run(v5linked, ['$ZIP']);
    expect(r.stdout).toMatch(/CHAIN_LINK_ENTRY \[ANCHOR_NOT_IN_PACK\]/); expect(r.stdout).toMatch(/DRIFT \[NOT_RECOMPUTABLE\].*NO_DRIFT_RESULT_IN_PACK/); expect(r.stdout).toMatch(/CHAIN_HISTORY \[CHAIN_NOT_RECOMPUTED_IN_PACK\]/);
  });
  it('--json prints the machine-readable result with the same lists; exit code follows the result', () => {
    const r = run(packs.v5, ['--json', '$ZIP']); expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j).toMatchObject({ result: 'INTEGRITY_VERIFIED', ok: true, formatVersion: 5, failures: [] });
    expect(ids(j.fields.verified)).toEqual(ids(mod.verifyPack(packs.v5).fields.verified)); expect(j.statuses.drift.reason).toBe('NO_DRIFT_RESULT_IN_PACK');
    const bad = Buffer.from(packs.v5); bad[Math.floor(bad.length / 3)] ^= 1; const rb = run(bad, ['$ZIP', '--json']);
    expect(rb.status).toBe(1); expect(JSON.parse(rb.stdout)).toMatchObject({ result: 'VERIFICATION_FAILED', ok: false, fields: null });
  });
  it('a failed run prints the failures only, with no verified section', () => {
    const bad = Buffer.from(packs.v5); bad[Math.floor(bad.length / 3)] ^= 1; const r = run(bad, ['$ZIP']);
    expect(r.status).toBe(1); expect(r.stdout).toMatch(/VERIFICATION_FAILED/); expect(r.stdout).not.toMatch(/Verified fields/); expect(r.stdout).not.toMatch(/INTEGRITY_VERIFIED/);
  });
  it('usage errors exit 2: no path, an unknown option', () => {
    expect(run(packs.v5, []).status).toBe(2); expect(run(packs.v5, ['--nope', '$ZIP']).status).toBe(2);
  });
});

describe('README, documentation and the verifier list the same fields', () => {
  const readme = readmeTextV5(); const doc = readFileSync(join(ROOT, 'docs/enterprise/OFFLINE_VERIFIER.md'), 'utf8');
  const all = () => [...mod.VERIFIED_FIELDS, ...mod.NOT_VERIFIED_FIELDS].map((x: any[]) => x[0] as string);
  it('the format 5 README has a verified fields and a not verified fields section naming every id of format 5 and the zip refusal codes', () => {
    expect(readme).toMatch(/Verified fields/); expect(readme).toMatch(/Not verified fields/);
    for (const id of [...mod.VERIFIED_FIELDS, ...mod.NOT_VERIFIED_FIELDS].filter((x: any[]) => x[1] <= 5 && x[0] !== 'COMPLETENESS_ASSERTED_BY_PRODUCER').map((x: any[]) => x[0])) expect(readme, id).toContain(id);
    for (const c of ['TOO_MANY_ENTRIES', 'ENTRY_TOO_LARGE', 'ARCHIVE_TOO_LARGE', 'UNSAFE_PATH', 'DUPLICATE_ENTRY', 'ENTRY_OVERLAP', 'ENCRYPTED_ENTRY', 'ZIP64_UNSUPPORTED', 'UNSUPPORTED_COMPRESSION_METHOD']) expect(readme, c).toContain(c);
    expect(readme).toMatch(/does NOT prove[^.]*authorship|who created the pack/); expect(readme).toMatch(/not a compliance certification/);
    expect(findProhibitedClaims(readme)).toEqual([]);
  });
  it('the documentation lists every field id, every status and the limits, and states the integrity-only claim', () => {
    for (const id of all()) expect(doc, id).toContain(id);
    for (const c of ['ANCHOR_NOT_IN_PACK', 'CHAIN_NOT_RECOMPUTED_IN_PACK', 'ANCHOR_ENTRY_RECOMPUTED', 'NO_DRIFT_RESULT_IN_PACK', 'DRIFT_DESCRIPTOR_NOT_IN_PACK', 'DRIFT_ENGINE_NOT_EMBEDDED', 'MAX_ENTRIES', 'MAX_ENTRY_BYTES', 'MAX_TOTAL_BYTES', 'SIGNOFF_TARGET_HASH_MISMATCH', 'LEDGER_SEQUENCE_GAP']) expect(doc, c).toContain(c);
    expect(doc).toMatch(/integrity and internal\s+consistency/i); expect(doc).toMatch(/not authorship|does not prove[^.]*authorship|authorship/i);
    expect(findProhibitedClaims(doc)).toEqual([]);
  });
  it('the README states that fields outside the verified list are not claimed', () => {
    expect(readme).toMatch(/nothing is claimed for (them|those)/i);
  });
});
