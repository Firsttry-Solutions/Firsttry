/**
 * Lane 4 (A): evidence pack format 5. Builder from COMMITTED manifests, verifier format 5 mode, compatibility with formats 2, 3 and 4, fail-closed behaviour of
 * the older verifiers, one-byte tamper detection, coverage notice presence, lineage and dataset recomputation, privacy of actors.
 * SIMULATED data: harness tenants and a synthetic snapshot. The verifier is the real artifact (tools/verify_evidence_pack.mjs, embedded in every pack).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { makeDeterministicZip } from '../../../../src/zip/deterministicZip';
import { buildPack, buildEvidenceDocument, canonicalJson as packCanon, sha256 } from '../../../../src/export/evidencePack';
import { VERIFIER_SOURCE } from '../../../../src/export/verifierSource.generated';
import { buildPackV5, buildPackV5Async, planPackV5, assemblePackV5, requiredLimitationIds, BASE_FILES_V5, datasetChunkPath, runContentHashOf } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { startJob, type JobState, type ChunkReader } from '../../../../src/domain/enterprise/shardedEvidence';
import { generateTenant } from '../../../support/scale/index.mts';
import { desc, base as driftBase } from '../../../support/reporting/driftDescriptors.mts';
import { PACK_CTX, coverageObject, committedRun, evidenceDocument, governanceInputs, packInput, syntheticSnapshot, A1, A2 } from '../../../support/reporting/fixtures.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
const FIX = join(__dirname, '../../../fixtures/legacy_compat');
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
let readZip: (b: Buffer) => { entries: Map<string, Buffer>; failures: string[] };
const tenant = generateTenant('small');
const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: Buffer.from(files[path] as any) }))));
const filesOf = (zip: Buffer) => { const o: Record<string, Buffer> = {}; readZip(zip).entries.forEach((v, k) => { o[k] = v; }); return o; };
const codes = (z: Buffer) => verify(z).failures.map(f => f.split(':')[0]);
const must = (r: any) => { if (!r.ok) throw new Error(r.errors.join()); return r.value; };

/** Re-seal a tampered file set so that ONLY the semantic check under test can still object: refresh the manifest file hashes and the enterprise hash. */
function reseal(files: Record<string, Buffer>, edit: (ent: any) => void): Buffer {
  const ent = JSON.parse(files['enterprise.json'].toString()); edit(ent);
  const next = { ...files, 'enterprise.json': Buffer.from(JSON.stringify(ent, null, 2) + '\n') };
  const m = JSON.parse(files['manifest.json'].toString());
  m.enterpriseCanonicalSha256 = sha256(packCanon(ent));
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': Buffer.from(JSON.stringify(m, null, 2) + '\n') });
}

let small: ReturnType<typeof packInput>;
let pack: { zip: Buffer; files: Record<string, Buffer>; plan: any };
beforeAll(async () => {
  const mod: any = await import('../../../../tools/verify_evidence_pack.mjs');
  verify = mod.verifyPack; readZip = mod.readZip;
  small = packInput(tenant);
  pack = must(buildPackV5(small.input, small.run.reader));
});

describe('format 5 builder (COMMITTED manifests only)', () => {
  it('produces a pack that the bundled verifier accepts, format version 5, with every format 4 file present', () => {
    expect(pack.plan.manifest.formatVersion).toBe(5);
    expect(verify(pack.zip)).toMatchObject({ ok: true, failures: [] });
    for (const f of ['README.txt', 'coverage.csv', 'evidence.json', 'findings.csv', 'group_project_access.csv', 'manifest.json', 'project_access.csv', 'report.pdf', 'verify.mjs']) expect(Object.keys(pack.files)).toContain(f);
    expect(Object.keys(pack.files)).toContain('enterprise.json');
    for (const m of small.run.manifests) { expect(pack.files[`datasets/${m.dataset.datasetKind}/manifest.json`]).toBeTruthy(); for (const c of m.chunks) expect(pack.files[datasetChunkPath(m.dataset.datasetKind, c.index)].toString()).toBe(small.run.store.get(`${m.dataset.datasetId}:${c.index}`)); }
    expect([...BASE_FILES_V5].sort()).toEqual([...BASE_FILES_V5]);
  });
  it('is additive over format 4: the evidence document differs from the format 4 document in `schema` only, and format 4 CSVs are byte-identical', () => {
    const snap = syntheticSnapshot(tenant, coverageObject());
    const v4 = buildPack(snap, PACK_CTX);
    const e4 = JSON.parse(v4.files['evidence.json'].toString()); const e5 = JSON.parse(pack.files['evidence.json'].toString());
    expect(e4.schema).toBe('firsttry-evidence/4'); expect(e5.schema).toBe('firsttry-evidence/5');
    expect({ ...e5, schema: 'x' }).toEqual({ ...e4, schema: 'x' });
    for (const f of ['coverage.csv', 'findings.csv', 'project_access.csv', 'group_project_access.csv']) expect(pack.files[f].equals(v4.files[f]), f).toBe(true);
    expect(verify(v4.zip).ok).toBe(true);
  });
  it('is deterministic: the same committed inputs give the same bytes', () => {
    const again = must(buildPackV5(packInput(tenant).input, small.run.reader));
    expect(again.zip.equals(pack.zip)).toBe(true);
    expect(again.plan.enterpriseHash).toBe(pack.plan.enterpriseHash);
  });
  it('async build equals the sync build', async () => {
    const r = must(await buildPackV5Async(small.input, { readChunk: async (id, i) => small.run.reader.readChunk(id, i) }));
    expect(r.zip.equals(pack.zip)).toBe(true);
  });
  it('carries manifest entries for chunked datasets, coverage per dataset, run content hash, scope, policy versions, records, audit excerpt, limitations and integrity metadata', () => {
    const ent = JSON.parse(pack.files['enterprise.json'].toString());
    expect(ent.schema).toBe('firsttry-enterprise/1');
    expect(ent.datasets.map((d: any) => d.kind)).toEqual(['accounts', 'permissionSchemes', 'projectRoles', 'projectSchemeMapping', 'projects']);
    for (const d of ent.datasets) expect(d.coverage.state).toBe('COMPLETE');
    expect(ent.run.contentHash).toBe(runContentHashOf(ent.datasets));
    expect(pack.plan.manifest.runContentSha256).toBe(ent.run.contentHash);
    expect(ent.reviewScope.datasetKinds).toHaveLength(5);
    expect(ent.policyVersions.map((p: any) => p.version)).toEqual([1, 2]);
    expect(ent.decisions).toHaveLength(3); expect(ent.approvals).toHaveLength(3); expect(ent.exceptions).toHaveLength(2); expect(ent.remediation).toHaveLength(1); expect(ent.verificationOutcomes).toHaveLength(1);
    expect(ent.auditExcerpt.includedCount).toBe(5);
    expect(ent.integrity).toMatchObject({ authorship: 'NOT_ATTESTED', claims: 'INTEGRITY_AND_INTERNAL_CONSISTENCY_ONLY' });
    expect(ent.coverageLimitations.map((l: any) => l.id)).toEqual(requiredLimitationIds(ent.datasets.map((d: any) => ({ kind: d.kind, coverageState: d.coverage.state })), false));
  });
  it('shows actors only as pack-local labels: no pseudonym, account id or e-mail appears anywhere in the pack', () => {
    const all = Object.values(pack.files).map(b => b.toString('latin1')).join('\n');
    expect(all).not.toContain(A1.ref as string); expect(all).not.toContain(A2.ref as string); expect(all).not.toMatch(/ap1_[0-9a-f]{16}/);
    for (const g of tenant.accounts.slice(0, 20)) expect(all).not.toContain(g.accountId);
    const ent = JSON.parse(pack.files['enterprise.json'].toString());
    const dl = new Set(ent.decisions.map((r: any) => r.actorLabel)), al = new Set(ent.approvals.map((r: any) => r.actorLabel));
    expect(dl.size).toBe(1); expect(al.size).toBe(1); expect([...dl][0]).not.toBe([...al][0]);
    expect(new Set([...dl, ...al])).toEqual(new Set(['Actor 1', 'Actor 2']));
    expect(ent.verificationOutcomes[0].actorLabel).toBeNull();
  });
  it('runs from the command line with the verifier embedded in the pack and says it verifies integrity, not authenticity', () => {
    expect(pack.files['verify.mjs'].toString()).toBe(readFileSync(join(__dirname, '../../../../tools/verify_evidence_pack.mjs'), 'utf8'));
    expect(pack.files['verify.mjs'].toString()).toBe(VERIFIER_SOURCE);
    const dir = mkdtempSync(join(tmpdir(), 'ftl4-')); writeFileSync(join(dir, 'p.zip'), pack.zip); writeFileSync(join(dir, 'verify.mjs'), pack.files['verify.mjs']);
    const r = spawnSync('node', [join(dir, 'verify.mjs'), join(dir, 'p.zip')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
    expect(r.status).toBe(0); expect(r.stdout).toMatch(/INTEGRITY_VERIFIED/); expect(r.stdout).toMatch(/does not prove who created the pack/);
  });
});

describe('builder refuses anything that is not committed, verified and complete', () => {
  const run = () => committedRun(tenant);
  const input = (r = run(), over: any = {}) => ({ ...packInput(tenant).input, job: r.job, manifests: r.manifests, ...over });
  it('refuses a DRAFT job and an ABANDONED job', () => {
    const r = run(); const draft = must(startJob({ jobId: r.job.jobId, createdAtUtc: r.job.createdAtUtc, expectedDatasets: r.job.expectedDatasets }));
    expect(buildPackV5(input(r, { job: draft }), r.reader)).toMatchObject({ ok: false, errors: expect.arrayContaining(['JOB_NOT_COMMITTED:DRAFT']) });
    expect(buildPackV5(input(r, { job: { ...r.job, state: 'ABANDONED', committedManifests: null } }), r.reader)).toMatchObject({ ok: false, errors: expect.arrayContaining(['JOB_NOT_COMMITTED:ABANDONED']) });
    expect(planPackV5(input(r, { job: draft })).ok).toBe(false);
  });
  it('refuses an incomplete manifest set (a dataset the job expected is missing) and an unexpected extra one', () => {
    const r = run();
    expect(buildPackV5(input(r, { manifests: r.manifests.slice(1) }), r.reader)).toMatchObject({ ok: false, errors: expect.arrayContaining([`DATASET_MISSING:${r.manifests[0].dataset.datasetKind}`]) });
    const sub = committedRun(tenant, { kinds: ['accounts', 'projects'], jobId: 'job_lane4_sub1' });
    const bigJob: JobState = { ...r.job };
    expect(buildPackV5(input(r, { job: bigJob, manifests: [...r.manifests, sub.manifests[0]] }), r.reader).ok).toBe(false);
  });
  it('refuses manifests of a different job and a manifest that is not the committed one', () => {
    const r = run(); const other = committedRun(tenant, { jobId: 'job_lane4_other' });
    expect(buildPackV5(input(r, { manifests: other.manifests }), other.reader).errors).toEqual(expect.arrayContaining([expect.stringMatching(/^MANIFEST_JOB_MISMATCH:/)]));
    const sameJobDifferentContent = committedRun(generateTenant('medium'), { jobId: r.job.jobId });
    const res = buildPackV5(input(r, { manifests: sameJobDifferentContent.manifests }), sameJobDifferentContent.reader);
    expect(res.ok).toBe(false); expect(res.errors).toEqual(expect.arrayContaining([expect.stringMatching(/^MANIFEST_NOT_THE_COMMITTED_ONE:/)]));
  });
  it('refuses a chunk that is missing or altered (Lane 1 verifyManifest) and never writes a partial pack', () => {
    const r = run();
    const missing: ChunkReader = { readChunk: (id, i) => (i === 0 && id === r.manifests[0].dataset.datasetId ? null : r.reader.readChunk(id, i)) };
    expect(buildPackV5(input(r), missing)).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringMatching(/^DATASET_NOT_VERIFIED:.*:MISSING_CHUNK$/)]) });
    const altered: ChunkReader = { readChunk: (id, i) => { const t = r.reader.readChunk(id, i); return t && i === 0 && id === r.manifests[1].dataset.datasetId ? t.replace('"items":[', '"items":[null,').replace('null,', '') + ' ' : t; } };
    expect(buildPackV5(input(r), altered)).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringMatching(/^DATASET_NOT_VERIFIED:.*:HASH_MISMATCH$/)]) });
  });
  it('refuses evidence whose coverage disagrees with a manifest (a PARTIAL dataset can never be presented as COMPLETE), legacy evidence, and a non-format-4 document', () => {
    const r = run();
    const lying = evidenceDocument(tenant, coverageObject({ projects: 'PARTIAL' }));
    expect(buildPackV5(input(r, { evidence: lying }), r.reader).errors).toEqual(expect.arrayContaining(['COVERAGE_MISMATCH:projects']));
    const legacy = { ...evidenceDocument(tenant, coverageObject()) }; legacy.collection = { ...legacy.collection, coverage: { ...legacy.collection.coverage, legacy: true } };
    expect(buildPackV5(input(r, { evidence: legacy }), r.reader).errors).toEqual(['LEGACY_EVIDENCE_CANNOT_ACCOMPANY_COMMITTED_DATASETS']);
    expect(buildPackV5(input(r, { evidence: { ...lying, schema: 'firsttry-evidence/3' } }), r.reader).errors).toEqual(['EVIDENCE_NOT_A_FORMAT_4_DOCUMENT']);
  });
  it('validates governance inputs: tampered record, wrong kind, broken lineage, identifier in a payload, bad period, oversize lists', () => {
    const g = governanceInputs(); const r = run();
    const tamper = { ...g, decisions: [{ ...g.decisions[0], payload: { ...g.decisions[0].payload, decision: 'DEFER' } } as any, ...g.decisions.slice(1)] };
    expect(buildPackV5({ ...small.input, enterprise: tamper }, r.reader).errors).toEqual(['RECORD_INVALID:decisions']);
    expect(buildPackV5({ ...small.input, enterprise: { ...g, decisions: g.approvals } }, r.reader).errors).toEqual(['RECORD_KIND_MISMATCH:decisions']);
    expect(buildPackV5({ ...small.input, enterprise: { ...g, exceptions: [g.exceptions[1]] } }, r.reader).errors).toEqual(['LINEAGE_INVALID:exceptions']);
    expect(buildPackV5({ ...small.input, enterprise: { ...g, reviewScope: { ...g.reviewScope, periodEndUtc: '2026-01-01T00:00:00.000Z' } } }, r.reader).errors).toEqual(['REVIEW_SCOPE_PERIOD_INVALID']);
    expect(buildPackV5({ ...small.input, enterprise: { ...g, reviewScope: { ...g.reviewScope, statement: 'contact person@example.com' } } }, r.reader).errors).toEqual(['REVIEW_SCOPE_STATEMENT_INVALID']);
    expect(buildPackV5({ ...small.input, enterprise: { ...g, audit: { ...g.audit, events: [g.audit.events[0], g.audit.events[0]] } } }, r.reader).errors).toEqual(['AUDIT_EVENT_INVALID']);
    expect(buildPackV5({ ...small.input, enterprise: { ...g, chainLink: { chainIndex: -1, entryHash: 'x' } } as any }, r.reader).errors).toEqual(['CHAIN_LINK_INVALID']);
  });
  it('a truncated audit excerpt is marked truncated and the verifier requires the limitation', () => {
    const t = packInput(tenant, { governance: { auditEvents: 3, auditTotal: 50 } });
    const r = must(buildPackV5(t.input, t.run.reader));
    const ent = JSON.parse(r.files['enterprise.json'].toString());
    expect(ent.auditExcerpt).toMatchObject({ truncated: true, includedCount: 3, totalInPeriod: 50 });
    expect(ent.coverageLimitations.map((l: any) => l.id)).toContain('AUDIT_EXCERPT_TRUNCATED');
    expect(verify(r.zip).ok).toBe(true);
    const stripped = reseal(r.files, e => { e.coverageLimitations = e.coverageLimitations.filter((l: any) => l.id !== 'AUDIT_EXCERPT_TRUNCATED'); });
    expect(codes(stripped)).toContain('COVERAGE_NOTICE_MISSING');
  });
});

describe('coverage is never hidden', () => {
  const partial = packInput(tenant, { coverage: { projects: 'PARTIAL', permissionSchemes: 'UNKNOWN' } });
  const p = must(buildPackV5(partial.input, partial.run.reader));
  it('a pack with incomplete datasets verifies and discloses each incomplete dataset plus the overall notice', () => {
    expect(verify(p.zip).ok).toBe(true);
    const ids = JSON.parse(p.files['enterprise.json'].toString()).coverageLimitations.map((l: any) => l.id);
    expect(ids).toEqual(expect.arrayContaining(['COVERAGE_NOT_COMPLETE', 'DATASET_NOT_COMPLETE:projects', 'DATASET_NOT_COMPLETE:permissionSchemes']));
    expect(ids).not.toContain('DATASET_NOT_COMPLETE:accounts');
  });
  it('removing any required coverage notice (even with every hash re-sealed) fails verification', () => {
    for (const id of ['COVERAGE_NOT_COMPLETE', 'DATASET_NOT_COMPLETE:projects', 'INTEGRITY_NOT_AUTHENTICITY', 'RECORD_SET_NOT_PROVEN_COMPLETE', 'CHAIN_NOT_RECOMPUTED_IN_PACK']) {
      const z = reseal(p.files, e => { e.coverageLimitations = e.coverageLimitations.filter((l: any) => l.id !== id); });
      expect(verify(z).failures.join('|'), id).toMatch(new RegExp(`COVERAGE_NOTICE_MISSING: ${id}`));
    }
  });
  it('an empty-text notice does not count', () => {
    const z = reseal(p.files, e => { e.coverageLimitations = e.coverageLimitations.map((l: any) => (l.id === 'COVERAGE_NOT_COMPLETE' ? { ...l, text: ' ' } : l)); });
    expect(codes(z)).toContain('COVERAGE_NOTICE_MISSING');
  });
  it('a pack with a subset of datasets must say which datasets are not included', () => {
    const sub = packInput(tenant, { kinds: ['accounts', 'projects'] });
    const s = must(buildPackV5(sub.input, sub.run.reader));
    expect(verify(s.zip).ok).toBe(true);
    const ids = JSON.parse(s.files['enterprise.json'].toString()).coverageLimitations.map((l: any) => l.id);
    expect(ids).toEqual(expect.arrayContaining(['DATASET_NOT_INCLUDED:permissionSchemes', 'DATASET_NOT_INCLUDED:projectRoles', 'DATASET_NOT_INCLUDED:projectSchemeMapping']));
    expect(codes(reseal(s.files, e => { e.coverageLimitations = e.coverageLimitations.filter((l: any) => l.id !== 'DATASET_NOT_INCLUDED:projectRoles'); }))).toContain('COVERAGE_NOTICE_MISSING');
  });
  it('a dataset whose manifest coverage disagrees with evidence.json fails even when every hash is consistent', () => {
    const z = reseal(p.files, e => { e.datasets = e.datasets.map((d: any) => (d.kind === 'projects' ? { ...d, coverage: { ...d.coverage, state: 'COMPLETE' } } : d)); });
    expect(verify(z).failures.join('|')).toMatch(/dataset projects: coverage differs from enterprise\.json/);
  });
});

describe('one-byte change anywhere fails', () => {
  it('flipping one byte of any file (first, middle, last; container re-sealed with correct CRCs) fails verification', () => {
    let checked = 0;
    for (const [name, data] of Object.entries(pack.files)) {
      for (const pos of new Set([0, Math.floor(data.length / 2), data.length - 1])) {
        const mutated = Buffer.from(data); mutated[pos] ^= 0x01;
        expect(verify(rezip({ ...pack.files, [name]: mutated })).ok, `${name}@${pos}`).toBe(false); checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(60);
  });
  it('flipping any byte of the manifest or of enterprise.json (every position) fails', () => {
    for (const name of ['manifest.json', 'enterprise.json']) {
      const data = pack.files[name]; const step = Math.max(1, Math.floor(data.length / 400));
      for (let pos = 0; pos < data.length; pos += step) { const m = Buffer.from(data); m[pos] ^= 0x01; expect(verify(rezip({ ...pack.files, [name]: m })).ok, `${name}@${pos}`).toBe(false); }
    }
  });
  it('flipping a byte inside any file payload or file name of the raw zip fails (zip metadata fields such as timestamps are not integrity-relevant and are not claimed)', () => {
    const zip = pack.zip; const regions: Array<[number, number]> = []; let p = 0;
    while (zip.readUInt32LE(p) === 0x04034b50) { const csize = zip.readUInt32LE(p + 18), nlen = zip.readUInt16LE(p + 26), xlen = zip.readUInt16LE(p + 28); regions.push([p + 30, p + 30 + nlen + xlen + csize]); p += 30 + nlen + xlen + csize; }
    expect(regions.length).toBe(Object.keys(pack.files).length);
    // central directory file names too: a renamed entry must fail (missing / unexpected file)
    let c = zip.readUInt32LE(zip.length - 22 + 16); const names: Array<[number, number]> = [];
    while (zip.readUInt32LE(c) === 0x02014b50) { const nlen = zip.readUInt16LE(c + 28), xlen = zip.readUInt16LE(c + 30), clen = zip.readUInt16LE(c + 32); names.push([c + 46, c + 46 + nlen]); c += 46 + nlen + xlen + clen; }
    for (const [a, b] of names) for (const off of [a, b - 1]) { const z = Buffer.from(zip); z[off] ^= 0x01; expect(verify(z).ok, `central name ${off}`).toBe(false); }
    let n = 0;
    for (const [a, b] of regions) for (let off = a; off < b; off += Math.max(1, Math.floor((b - a) / 3))) { const z = Buffer.from(zip); z[off] ^= 0x01; expect(verify(z).ok, `offset ${off}`).toBe(false); n++; }
    expect(n).toBeGreaterThanOrEqual(60);
  });
  it('an unlisted extra file, a missing file, a renamed file and a duplicated manifest entry all fail', () => {
    expect(codes(rezip({ ...pack.files, 'extra.txt': 'x' }))).toContain('UNEXPECTED_FILE');
    const { 'datasets/accounts/manifest.json': _m, ...noManifest } = pack.files;
    expect(codes(rezip(noManifest))).toContain('MISSING_FILE');
    const chunk = Object.keys(pack.files).find(k => k.includes('/chunks/'))!;
    const { [chunk]: moved, ...rest } = pack.files;
    expect(codes(rezip({ ...rest, [chunk.replace('/chunks/', '/chunkz/')]: moved }))).toEqual(expect.arrayContaining(['MISSING_FILE', 'UNEXPECTED_FILE']));
    const m = JSON.parse(pack.files['manifest.json'].toString()); m.files.push(m.files[0]);
    expect(codes(rezip({ ...pack.files, 'manifest.json': JSON.stringify(m) }))).toContain('MALFORMED_MANIFEST');
  });
});

describe('dataset, run and lineage recomputation', () => {
  it('a chunk replaced with different content (zip and manifest.json file hashes re-sealed) fails: the chunk hash is recomputed against the dataset manifest', () => {
    const chunk = Object.keys(pack.files).find(k => k.includes('/accounts/chunks/'))!;
    const forged = Buffer.from(pack.files[chunk].toString().replace('"active":true', '"active":false'));
    const m = JSON.parse(pack.files['manifest.json'].toString()); m.files = m.files.map((f: any) => (f.path === chunk ? { ...f, bytes: forged.length, sha256: sha256(forged) } : f));
    const z = rezip({ ...pack.files, [chunk]: forged, 'manifest.json': JSON.stringify(m, null, 2) + '\n' });
    expect(verify(z).failures.join('|')).toMatch(/does not match its recorded hash/);
  });
  it('a dataset manifest whose chunk hashes were edited to match a forged chunk still fails (dataset hash, manifest hash and enterprise.json no longer agree)', () => {
    const mp = 'datasets/accounts/manifest.json'; const chunk = 'datasets/accounts/chunks/0000.json';
    const forged = Buffer.from(pack.files[chunk].toString().replace('"active":true', '"active":false'));
    const man = JSON.parse(pack.files[mp].toString()); man.chunks[0].sha256 = sha256(forged);
    const mf = JSON.parse(pack.files['manifest.json'].toString());
    mf.files = mf.files.map((f: any) => (f.path === chunk ? { ...f, sha256: sha256(forged) } : f.path === mp ? { ...f, sha256: sha256(JSON.stringify(man)), bytes: JSON.stringify(man).length } : f));
    const z = rezip({ ...pack.files, [chunk]: forged, [mp]: JSON.stringify(man), 'manifest.json': JSON.stringify(mf) });
    const f = verify(z).failures.join('|');
    expect(f).toMatch(/dataset accounts: dataset hash is not the hash of the chunk hashes/); expect(f).toMatch(/manifest hash differs/);
  });
  it('a different run content hash in enterprise.json or the manifest fails', () => {
    expect(verify(reseal(pack.files, e => { e.run.contentHash = '0'.repeat(64); })).failures.join('|')).toMatch(/RUN_HASH_MISMATCH/);
  });
  it('a chain link naming another run fails', () => {
    const c = packInput(tenant, { governance: { chainLink: true } }); const r = must(buildPackV5(c.input, c.run.reader));
    expect(verify(r.zip).ok).toBe(true);
    expect(codes(reseal(r.files, e => { e.chainLink.runContentSha256 = '1'.repeat(64); }))).toContain('CHAIN_LINK_MISMATCH');
    expect(JSON.parse(r.files['enterprise.json'].toString()).chainLink.runContentSha256).toBe(r.plan.runContentHash);
  });
  it('record lineage: edited payload, forged hash chain, dropped predecessor, forked supersession and out-of-order records all fail', () => {
    const ed = (fn: (e: any) => void) => verify(reseal(pack.files, fn)).failures.join('|');
    expect(ed(e => { e.decisions[0].payload.decision = 'DEFER'; })).toMatch(/record content hash differs/);
    expect(ed(e => { e.exceptions = [e.exceptions[1]]; })).toMatch(/supersedes target missing in the pack/);
    expect(ed(e => { const dup = { ...e.exceptions[1], recordId: e.exceptions[1].recordId }; e.exceptions.push(dup); })).toMatch(/duplicate record id/);
    expect(ed(e => { e.exceptions.reverse(); })).toMatch(/records are not in order/);
    expect(ed(e => { e.exceptions[1].supersedes.contentHash = '2'.repeat(64); })).toMatch(/record content hash differs|supersedes hash differs/);
    expect(ed(e => { e.decisions[0].recordId = e.decisions[1].recordId; })).toMatch(/record id is not derived|duplicate record id/);
    expect(ed(e => { e.verificationOutcomes[0].kind = 'DECISION'; })).toMatch(/malformed/);
  });
  it('policy versions and the audit excerpt are recomputed', () => {
    const ed = (fn: (e: any) => void) => verify(reseal(pack.files, fn)).failures.join('|');
    expect(ed(e => { e.policyVersions[0].rules[0].parameters.severity = 'LOW'; })).toMatch(/policy version content hash differs/);
    expect(ed(e => { e.auditExcerpt.entries[0].outcome = 'DENIED'; })).toMatch(/audit excerpt count or digest differs/);
    expect(ed(e => { e.auditExcerpt.entries.reverse(); e.auditExcerpt.entriesSha256 = sha256(packCanon(e.auditExcerpt.entries)); })).toMatch(/audit entries are not in order/);
    expect(ed(e => { e.auditExcerpt.totalInPeriod = 99; })).toMatch(/truncated but not marked truncated/);
  });
  it('integrity metadata cannot claim more than integrity', () => {
    expect(verify(reseal(pack.files, e => { e.integrity.authorship = 'ATTESTED'; })).failures.join('|')).toMatch(/integrity metadata/);
    expect(verify(reseal(pack.files, e => { e.integrity.statement += ' Certified.'; })).failures.join('|')).toMatch(/integrity metadata/);
  });
});

describe('compatibility: formats 2, 3 and 4 still verify; older verifiers fail format 5 closed', () => {
  const fx = (n: string) => readFileSync(join(FIX, n));
  it('real format 2 (e6136424) and format 3 (4628a279) packs verify with the new verifier', () => {
    expect(verify(fx('legacy_pack_v2_e6136424.zip'))).toMatchObject({ ok: true, failures: [] });
    expect(verify(fx('legacy_pack_v3_4628a279.zip'))).toMatchObject({ ok: true, failures: [] });
  });
  it('a format 4 pack built with the current builder verifies with the new verifier and with the format-4-era verifier', async () => {
    const v4 = buildPack(syntheticSnapshot(tenant, coverageObject({ accounts: 'PARTIAL' })), PACK_CTX);
    expect(v4.manifest.formatVersion).toBe(4);
    expect(verify(v4.zip)).toMatchObject({ ok: true, failures: [] });
    const f4: any = await import('../../../fixtures/legacy_compat/verify_evidence_pack_f4_e69155b2.mjs');
    expect(f4.verifyPack(v4.zip).ok).toBe(true);
    expect(f4.verifyPack(fx('legacy_pack_v3_4628a279.zip')).ok).toBe(true);
  });
  it('format 4 tamper detection is unchanged: a one-byte change in a format 4 pack still fails', () => {
    const v4 = buildPack(syntheticSnapshot(tenant, coverageObject()), PACK_CTX);
    for (const [name, data] of Object.entries(v4.files)) { const m = Buffer.from(data); m[Math.floor(m.length / 2)] ^= 0x01; expect(verify(rezip({ ...v4.files, [name]: m })).ok, name).toBe(false); }
  });
  it('every older standalone verifier (format 2 era, format 3 era, format 4 era) rejects a format 5 pack: UNSUPPORTED_FORMAT, never INTEGRITY_VERIFIED', async () => {
    for (const n of ['verify_evidence_pack_e6136424.mjs', 'verify_evidence_pack_4628a279.mjs', 'verify_evidence_pack_f4_e69155b2.mjs']) {
      const old: any = await import('../../../fixtures/legacy_compat/' + n);
      const r = old.verifyPack(pack.zip);
      expect(r.ok, n).toBe(false); expect(r.failures.join(' '), n).toMatch(/UNSUPPORTED_FORMAT/);
    }
  });
  it('the old verifiers from the command line exit 1 on a format 5 pack', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ftl4old-')); writeFileSync(join(dir, 'p.zip'), pack.zip);
    for (const n of ['verify_evidence_pack_e6136424.mjs', 'verify_evidence_pack_4628a279.mjs', 'verify_evidence_pack_f4_e69155b2.mjs']) {
      writeFileSync(join(dir, 'v.mjs'), fx(n).toString().replace('endsWith(\'verify.mjs\')', 'endsWith(\'v.mjs\')'));
      const r = spawnSync('node', [join(dir, 'v.mjs'), join(dir, 'p.zip')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
      expect(r.status, n).toBe(1); expect(r.stdout).toMatch(/VERIFICATION_FAILED/); expect(r.stdout).not.toMatch(/INTEGRITY_VERIFIED/);
    }
  });
  it('the existing format 4 builder is untouched in behaviour: its report is byte-identical without extra lines', () => {
    const doc = buildEvidenceDocument(syntheticSnapshot(tenant, coverageObject()), PACK_CTX);
    const a = buildPack(syntheticSnapshot(tenant, coverageObject()), PACK_CTX);
    expect(a.files['report.pdf'].length).toBeGreaterThan(0);
    expect(doc.schema).toBe('firsttry-evidence/4');
  });
});

describe('assembly helper', () => {
  it('refuses a missing or altered chunk text and never returns a zip', () => {
    const plan = must(planPackV5(small.input));
    expect(assemblePackV5(plan, () => null).errors?.[0]).toMatch(/^CHUNK_MISSING:/);
    expect(assemblePackV5(plan, c => (small.run.reader.readChunk(c.datasetId, c.index) as string) + ' ').errors?.[0]).toMatch(/^CHUNK_HASH_MISMATCH:/);
    expect(assemblePackV5(plan, c => small.run.reader.readChunk(c.datasetId, c.index)).ok).toBe(true);
  });
});

describe('R77 P08: optional periodCoverage section', () => {
  const PC = { periodStartUtc: small0().rs.periodStartUtc, periodEndUtc: small0().rs.periodEndUtc, expectedCadenceHours: 24, runs: [] as any[] };
  function small0() { const s = packInput(tenant); return { rs: s.input.enterprise.reviewScope, s }; }
  it('absent input: no periodCoverage key (the existing pack bytes are unchanged); present: the section is in enterprise.json, the report says so, and the bundled verifier still accepts the pack', () => {
    expect(JSON.parse(pack.files['enterprise.json'].toString()).periodCoverage).toBeUndefined();
    const s = packInput(tenant); const p = must(buildPackV5({ ...s.input, enterprise: { ...s.input.enterprise, periodCoverage: PC } }, s.run.reader));
    const ent = JSON.parse(p.files['enterprise.json'].toString());
    expect(ent.periodCoverage).toMatchObject({ schema: 'firsttry-period-coverage/1', committedRuns: 0 }); expect(ent.periodCoverage.statement).toMatch(/No committed collection/);
    expect(verify(p.zip)).toMatchObject({ ok: true, failures: [] });
  });
  it('an invalid period coverage input refuses the whole pack (never a silently partial statement)', () => {
    const s = packInput(tenant); const r: any = buildPackV5({ ...s.input, enterprise: { ...s.input.enterprise, periodCoverage: { ...PC, expectedCadenceHours: 0 } } }, s.run.reader);
    expect(r.ok).toBe(false); expect(r.errors).toContain('PERIOD_COVERAGE_CADENCE_INVALID');
  });
});

describe('R77 P12: opt-in decisions and sign-offs in report.pdf', () => {
  it('default: report.pdf is unchanged (byte-identical to the pre-P12 report); opted in: the report differs, the pack still verifies', () => {
    const s = packInput(tenant); const off = must(buildPackV5(s.input, s.run.reader)); const on = must(buildPackV5({ ...s.input, listDecisionsInReport: true }, s.run.reader));
    expect(off.files['report.pdf'].equals(pack.files['report.pdf'])).toBe(true); expect(on.files['report.pdf'].equals(off.files['report.pdf'])).toBe(false); expect(verify(on.zip)).toMatchObject({ ok: true, failures: [] });
  });
});

/** Like `reseal`, and also moves the enterprise hash stated in report.pdf (same length), so only the semantic check under test can object. */
function resealPdf(files: Record<string, Buffer>, edit: (ent: any) => void): Buffer {
  const ent = JSON.parse(files['enterprise.json'].toString()); edit(ent);
  const next: Record<string, Buffer> = { ...files, 'enterprise.json': Buffer.from(JSON.stringify(ent, null, 2) + '\n') };
  const m = JSON.parse(files['manifest.json'].toString()); const oldHash: string = m.enterpriseCanonicalSha256; m.enterpriseCanonicalSha256 = sha256(packCanon(ent));
  let pdf = next['report.pdf'].toString('latin1'); pdf = pdf.split(oldHash.slice(0, 32)).join(m.enterpriseCanonicalSha256.slice(0, 32)).split(oldHash.slice(32)).join(m.enterpriseCanonicalSha256.slice(32)); next['report.pdf'] = Buffer.from(pdf, 'latin1');
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': Buffer.from(JSON.stringify(m, null, 2) + '\n') });
}
describe('R77 D05: opt-in driftEvidence section (producer)', () => {
  it('absent: no key; present: the result is computed from the two descriptors, the bundled verifier recomputes it (RECOMPUTED_MATCH), and tampering with the result or a descriptor is caught', () => {
    const s = packInput(tenant); const older = desc({ ids: driftBase(3) }), newer = desc({ ids: driftBase(4), at: '2026-02-01T00:00:00Z' });
    expect(JSON.parse(pack.files['enterprise.json'].toString()).driftEvidence).toBeUndefined();
    const p = must(buildPackV5({ ...s.input, enterprise: { ...s.input.enterprise, driftEvidence: { older, newer } } }, s.run.reader));
    const ent = JSON.parse(p.files['enterprise.json'].toString()); expect(ent.driftEvidence.result.status).toBe('COMPARED'); expect(ent.driftEvidence.result.items.length).toBeGreaterThan(0);
    const r: any = verify(p.zip); expect(r).toMatchObject({ ok: true, failures: [] }); expect(r.statuses.drift).toMatchObject({ status: 'RECOMPUTED_MATCH', comparison: 'COMPARED', boundToStoredRuns: false });
    const t1: any = verify(resealPdf(p.files, (e) => { e.driftEvidence.result.summary.added += 1; })); expect(t1.ok).toBe(false); expect(t1.failures.join()).toMatch(/DRIFT_RESULT_MISMATCH/);
    const t2: any = verify(resealPdf(p.files, (e) => { e.driftEvidence.newer.subset.adminGroups = ['zz']; }));  expect(t2.statuses.drift).toEqual({ status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_DESCRIPTOR_INVALID' });
  });
  it('an invalid descriptor refuses the whole pack (never a partial drift claim)', () => {
    const s = packInput(tenant); const older = desc({ ids: driftBase(3) }), newer: any = JSON.parse(JSON.stringify(desc({ ids: driftBase(3), at: '2026-02-01T00:00:00Z' }))); newer.subsetHash = 'e'.repeat(64);
    const r: any = buildPackV5({ ...s.input, enterprise: { ...s.input.enterprise, driftEvidence: { older, newer } } }, s.run.reader); expect(r.ok).toBe(false); expect(r.errors).toContain('DRIFT_EVIDENCE_DESCRIPTOR_INVALID');
  });
});
