/**
 * Verifier-first attestation (manifest schema @2), OFFLINE. Disposable synthetic key provider only; the production provider is null (D2 OFF). Nothing here activates a writer.
 * Real-authority semantics: no simulation opt-in in this file.
 */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildChunks, buildManifest, deriveDatasetId, validateChunkManifest, type ChunkManifest } from '../../../src/domain/enterprise/shardedEvidence';
import { verifyAttestationV2, authorityBasisOfRunWithAttestation, type AttestationKeyProvider, type AttestationContext, type AttestationInput } from '../../../src/domain/enterprise/collection/attestationV2';
import { buildAttestedManifestV2 } from '../../../src/domain/enterprise/collection/attestationWriterV2';
import { authorityBasisOfLoaded } from '../../../src/infra/enterprise/evidenceAuthorityBasis';
import { DEPENDENT_DATASETS } from '../../../src/domain/enterprise/evidenceRef';
import { COVERAGE_DATASETS } from '../../../src/resolvers/coverage';

const provider = (secret: string, install: string | null = 'a'.repeat(64), keyId = 'test-key-1'): AttestationKeyProvider => ({ keyId, mac: (t) => createHmac('sha256', secret).update(t).digest('hex'), installationBinding: () => install });
const P = provider('synthetic-secret-1');
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const REQ = DEPENDENT_DATASETS.VERIFY_REMEDIATION;
const ctx = (over: Partial<AttestationContext> = {}): AttestationContext => ({ provider: P, nowMs: NOW, maxAgeMs: 86_400_000, required: REQ, ...over });
const att = (over: Partial<AttestationInput> = {}): AttestationInput => ({ principal: 'USER', fallback: false, read: { outcome: 'COMPLETE', pagesRead: 3, totalKnown: true }, gate: { verified: true, invocationDigest: 'b'.repeat(64) }, sealedAtUtc: '2026-12-23T11:00:00.000Z', ...over });
function input(kind: string, over: Record<string, unknown> = {}, context = 'ADMIN_INITIATED', state = 'COMPLETE') {
  const id = { datasetId: deriveDatasetId('snap_att_1', kind as never), datasetKind: kind as never, schemaVersion: 'ft.test@1' };
  const c = buildChunks(id, [{ n: 1 }, { n: 2 }]); if (!c.ok) throw new Error('chunks');
  return { chunks: c.chunks, i: { dataset: id, jobId: 'job_att_00001', collectionContext: context as never, coverage: { state: state as never, reason: null, basis: 'test' }, createdAtUtc: '2026-12-23T11:00:00.000Z', chunkRefs: c.chunks.map((x) => x.ref), ...over } };
}
const v2 = (kind = 'permissionSchemes', a = att(), prov: AttestationKeyProvider | null = P, context = 'ADMIN_INITIATED', state = 'COMPLETE'): ChunkManifest => {
  const r = buildAttestedManifestV2(input(kind, {}, context, state).i, a, { enabled: true, provider: prov }); if (!r.ok) throw new Error(JSON.stringify(r)); return r.value;
};
const v1 = (kind: string, context = 'ADMIN_INITIATED') => { const r = buildManifest(input(kind, {}, context).i); if (!r.ok) throw new Error('v1'); return r.value; };
const reasons = (m: unknown, c: AttestationContext = ctx()) => verifyAttestationV2(m, c).reasons;

describe('version 1 is unchanged and gains no authority', () => {
  it('a version 1 manifest is exactly the legacy body (schemaVersion 1, no attestation member) and still validates', () => {
    const m = v1('permissionSchemes'); expect(m.schemaVersion).toBe(1); expect('attestation' in m).toBe(false);
    expect(validateChunkManifest(JSON.parse(JSON.stringify(m))).ok).toBe(true);
  });
  it('a version 1 manifest cannot smuggle an attestation member (strict schema)', () => {
    const m: any = { ...v1('permissionSchemes'), attestation: v2().attestation }; expect(validateChunkManifest(m).ok).toBe(false);
  });
  it('a version 1 manifest is never established, even with a valid provider', () => { expect(reasons(v1('permissionSchemes'))).toEqual(['NO_ATTESTATION']); });
  it('basis: administrator-initiated asUser datasets stay gaps for version 1 evidence under a full attestation context', () => {
    const ms = COVERAGE_DATASETS.map((k) => v1(k)); const b = authorityBasisOfRunWithAttestation(ms, REQ, ctx());
    expect(b.established).toBe(false); expect(b.gaps).toEqual(['permissionSchemes', 'projectRoles', 'projectSchemeMapping']);
  });
});

describe('version 2 positive path (synthetic provider)', () => {
  it('validates, carries the attestation in its hash, and is established', () => {
    const m = v2(); expect(m.schemaVersion).toBe(2); expect(validateChunkManifest(JSON.parse(JSON.stringify(m))).ok).toBe(true);
    expect(verifyAttestationV2(m, ctx())).toEqual({ established: true, reasons: [] });
  });
  it('a complete run (app datasets as version 1, asUser datasets attested) establishes the remediation authority basis', () => {
    const user = new Set(['permissionSchemes', 'projectRoles', 'projectSchemeMapping']);
    const ms = COVERAGE_DATASETS.map((k) => (user.has(k) ? v2(k) : v1(k)));
    expect(authorityBasisOfRunWithAttestation(ms, REQ, ctx())).toEqual({ established: true, gaps: [] });
  });
  it('production default (no attestation context / null provider): even a valid-looking version 2 manifest establishes nothing', () => {
    const user = new Set(['permissionSchemes', 'projectRoles', 'projectSchemeMapping']);
    const ms: any[] = COVERAGE_DATASETS.map((k) => (user.has(k) ? v2(k) : v1(k)));
    expect(authorityBasisOfLoaded(true, ms).established).toBe(false);
    expect(authorityBasisOfLoaded(true, ms, { provider: null, nowMs: NOW, maxAgeMs: 86_400_000 }).established).toBe(false);
  });
});

describe('version 2 negatives: every element must hold', () => {
  const clone = (m: ChunkManifest) => JSON.parse(JSON.stringify(m));
  it('tampered seal / edited attestation / moved block', () => {
    const m = clone(v2()); m.attestation.seal = (m.attestation.seal[0] === '0' ? '1' : '0') + m.attestation.seal.slice(1); expect(reasons(m)).toContain('SEAL_MISMATCH');
    const e = clone(v2()); e.attestation.read.pagesRead = 99; expect(reasons(e)).toContain('SEAL_MISMATCH');
    expect(validateChunkManifest(e).ok).toBe(false);   // the manifest hash covers the attestation
    const other = clone(v2('projectRoles')); const moved = clone(v2('permissionSchemes')); moved.attestation = other.attestation; expect(reasons(moved)).toContain('SEAL_MISMATCH');
  });
  it('the principal is what actually read: app principal, fallback, non-matching kind', () => {
    expect(reasons(v2('permissionSchemes', att({ principal: 'APP' })))).toContain('PRINCIPAL_NOT_USER');
    expect(reasons(v2('permissionSchemes', att({ fallback: true })))).toContain('PRINCIPAL_FALLBACK');
    expect(reasons(v2('accounts', att()))).toContain('PRINCIPAL_KIND_MISMATCH');   // an app-read dataset cannot be claimed as an administrator read
  });
  it('gate, read completeness, coverage agreement', () => {
    expect(reasons(v2('permissionSchemes', att({ gate: { verified: false, invocationDigest: 'b'.repeat(64) } })))).toContain('GATE_NOT_VERIFIED');
    expect(reasons(v2('permissionSchemes', att({ read: { outcome: 'PARTIAL', pagesRead: 1, totalKnown: false } }), P, 'ADMIN_INITIATED', 'PARTIAL'))).toContain('READ_NOT_COMPLETE');
    expect(reasons(v2('permissionSchemes', att({ read: { outcome: 'COMPLETE', pagesRead: 1, totalKnown: true } }), P, 'ADMIN_INITIATED', 'PARTIAL'))).toContain('COVERAGE_MISMATCH');
  });
  it('context: a scheduled or continuation-style context never establishes an administrator read', () => {
    expect(reasons(v2('permissionSchemes', att(), P, 'SCHEDULED_APP'))).toContain('CONTEXT_NOT_ADMIN_INITIATED');
  });
  it('installation binding, key and provider absence', () => {
    expect(reasons(v2(), ctx({ provider: provider('synthetic-secret-1', 'c'.repeat(64)) }))).toContain('INSTALLATION_MISMATCH');
    expect(reasons(v2(), ctx({ provider: provider('synthetic-secret-1', null) }))).toContain('INSTALLATION_NOT_BOUND');
    expect(reasons(v2(), ctx({ provider: provider('another-secret') }))).toContain('SEAL_MISMATCH');
    expect(reasons(v2(), ctx({ provider: provider('synthetic-secret-1', undefined as never, 'other-key') }))).toContain('KEY_ID_MISMATCH');
    expect(reasons(v2(), ctx({ provider: null }))).toContain('NO_KEY_PROVIDER');
  });
  it('freshness and relevance', () => {
    expect(reasons(v2(), ctx({ nowMs: NOW + 10 * 86_400_000 }))).toContain('STALE');
    expect(reasons(v2(), ctx({ nowMs: NOW - 3_600_000 * 3 }))).toContain('FUTURE_DATED');
    expect(reasons(v2(), ctx({ required: ['accounts'] }))).toContain('NOT_RELEVANT');
  });
  it('unknown version, truncated or malformed attestation', () => {
    const m = clone(v2()); m.schemaVersion = 3; expect(validateChunkManifest(m).ok).toBe(false); expect(reasons(m)).toEqual(['NO_ATTESTATION']);
    const t = clone(v2()); delete t.attestation.bind; expect(reasons(t)).toEqual(['ATTESTATION_MALFORMED']); expect(validateChunkManifest(t).ok).toBe(false);
    expect(reasons(null)).toEqual(['NO_ATTESTATION']);
  });
  it('one verified dataset does not stand in for the others (per-dataset basis)', () => {
    const ms = COVERAGE_DATASETS.map((k) => (k === 'permissionSchemes' ? v2(k) : v1(k))); const b = authorityBasisOfRunWithAttestation(ms, REQ, ctx());
    expect(b.established).toBe(false); expect(b.gaps).toEqual(['projectRoles', 'projectSchemeMapping']);
  });
});

describe('the writer is disabled and unreachable', () => {
  it('refuses unless explicitly enabled AND a provider with an installation binding exists', () => {
    const base = input('permissionSchemes').i;
    expect(buildAttestedManifestV2(base, att(), { enabled: false, provider: P })).toMatchObject({ ok: false });
    expect(buildAttestedManifestV2(base, att(), { enabled: true, provider: null })).toMatchObject({ ok: false });
    expect(buildAttestedManifestV2(base, att(), { enabled: true, provider: provider('s', null) })).toMatchObject({ ok: false });
    expect(buildAttestedManifestV2(base, att(), undefined as never)).toMatchObject({ ok: false });
  });
  it('the executor is the ONLY production importer of the writer, and no production source supplies the executor attestation dependency', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });
    const src = walk(join(__dirname, '../../../src'));
    const importers = src.filter((f) => !f.endsWith('attestationWriterV2.ts') && /attestationWriterV2/.test(readFileSync(f, 'utf8'))).map((f) => f.split('/').pop());
    expect(importers).toEqual(['collectionExecutor.ts']);
    // nothing in production constructs the executor with an attestation dependency, nor imports the recorder
    const suppliers = src.filter((f) => !f.endsWith('collectionExecutor.ts') && !f.endsWith('transportPrincipalRecorder.ts') && (/\battestation\s*:/.test(readFileSync(f, 'utf8')) && /ExecutorDeps|new CollectionExecutor/.test(readFileSync(f, 'utf8')) || /transportPrincipalRecorder/.test(readFileSync(f, 'utf8'))));
    expect(suppliers.map((f) => f.split('/').pop())).toEqual([]);
  });
});

describe('offline verifier compatibility (tools/verify_evidence_pack.mjs)', () => {
  process.env.FT_VERIFY_NO_MAIN = '1';
  const run = async (m: ChunkManifest, chunks: Array<{ text: string }>, mutate?: (o: any) => void) => {
    const V: any = await import('../../../tools/verify_evidence_pack.mjs');
    const kind = m.dataset.datasetKind; const entries = new Map<string, Buffer>();
    const mj = JSON.parse(JSON.stringify(m)); if (mutate) mutate(mj);
    entries.set(V.manifestPath(kind), Buffer.from(JSON.stringify(mj))); chunks.forEach((c, i) => entries.set(V.chunkPath(kind, i), Buffer.from(c.text)));
    const d = { kind, datasetId: m.dataset.datasetId, chunkCount: m.chunkCount, totalCount: m.totalCount, totalBytes: m.totalBytes, datasetHash: m.datasetHash, manifestHash: m.manifestHash, coverage: m.coverage };
    const ev = { collection: { coverage: { [kind]: { state: m.coverage.state } } } }; const bad: string[] = [];
    V.verifyDataset(entries, ev, d, (s: string) => bad.push(s)); return bad;
  };
  it('accepts a version 1 manifest (byte-identical contract) and a version 2 manifest, with identical hashes to the server', async () => {
    const i1 = input('permissionSchemes'); const r1 = buildManifest(i1.i); if (!r1.ok) throw new Error('x'); expect(await run(r1.value, i1.chunks)).toEqual([]);
    const i2 = input('permissionSchemes'); const m2 = (() => { const r = buildAttestedManifestV2(i2.i, att(), { enabled: true, provider: P }); if (!r.ok) throw new Error('y'); return r.value; })();
    expect(await run(m2, i2.chunks)).toEqual([]);
  });
  it('rejects an edited, stripped or malformed attestation, and an unknown version', async () => {
    const i2 = input('permissionSchemes'); const r = buildAttestedManifestV2(i2.i, att(), { enabled: true, provider: P }); if (!r.ok) throw new Error('y'); const m = r.value;
    expect((await run(m, i2.chunks, (o) => { o.attestation.read.pagesRead = 9; })).some((s) => /manifest hash differs/.test(s))).toBe(true);
    expect((await run(m, i2.chunks, (o) => { delete o.attestation; })).length).toBeGreaterThan(0);
    expect((await run(m, i2.chunks, (o) => { delete o.attestation.bind; })).some((s) => /attestation is malformed/.test(s))).toBe(true);
    expect((await run(m, i2.chunks, (o) => { o.schemaVersion = 3; })).length).toBeGreaterThan(0);
  });
});
