/**
 * R77 chunked snapshot payload contract (pure): build, read-back verification and the negative controls of every layer (chunk, manifest, item, header seal). SYNTHETIC data only.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, sha256Hex } from '../../../../src/domain/enterprise/canonical';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { buildPayloadChunks, verifyPayloadChunks, parsePayloadManifest, descriptorFits, SNAPSHOT_MAX_DESCRIPTOR_BYTES, SNAPSHOT_MAX_PAYLOAD_CHUNKS } from '../../../../src/domain/enterprise/writes/snapshotPayloadChunks';
import { descriptorDigestOf, sealSnapshot, type SnapshotRecord } from '../../../../src/domain/enterprise/writes/snapshotProvenance';
import { C9_SEED } from '../../../support/r77/governedFixtures.mts';

const T = 'tenant-A'; const SCOPE = scopeDigestOf(T); const ID = 'snap_00000000000000a1';
const objs = (n: number, pad = 0) => Array.from({ length: n }, (_, i) => ({ ref: `C2_FIELD:field:customfield_${10000 + i}`, descriptor: { fieldId: `customfield_${10000 + i}`, ...(pad ? { pad: 'p'.repeat(pad) } : {}) } }));
function make(payloads = objs(3)) {
  const b = buildPayloadChunks(SCOPE, ID, payloads); if ('code' in b) throw new Error(b.code);
  const sealed = sealSnapshot({ tenantId: T, environment: 'staging', snapshotId: ID, collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_1', payloadManifest: b.built.ref,
    datasets: [{ datasetId: 'fields', coverage: 'COMPLETE', objectCount: payloads.length, objects: payloads.map((p) => ({ ref: p.ref, descriptorDigest: descriptorDigestOf(SCOPE, p.ref, p.descriptor), dependsOn: [] })) }] }, { seedHex: C9_SEED, generation: 1 });
  if (!sealed.ok) throw new Error(sealed.code);
  return { header: sealed.record as SnapshotRecord, manifest: b.built.manifest, texts: b.built.chunks.map((c) => c.text) };
}
const flipAt = (t: string, i: number) => t.slice(0, i) + (t[i] === 'a' ? 'b' : 'a') + t.slice(i + 1);

describe('build and read-back', () => {
  it('round trip: every object comes back byte-identical; the manifest digest is sealed in the signed header digest (changing it changes the digest)', () => {
    const m = make(); const v = verifyPayloadChunks(m.header, m.manifest, m.texts); expect(v.ok).toBe(true); if ('code' in v) throw new Error(v.code);
    expect(v.payloads.objectCount).toBe(3); expect(v.payloads.byRef.get('C2_FIELD:field:customfield_10001')).toEqual({ fieldId: 'customfield_10001' });
    expect(m.header.payloadManifest).toEqual({ digest: m.manifest.digest, objectCount: 3, chunkCount: 1, totalBytes: m.manifest.totalBytes });
    const other = sealSnapshot({ tenantId: T, environment: 'staging', snapshotId: ID, collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_1', datasets: m.header.datasets }, undefined); if (!other.ok) throw new Error('x'); expect(other.record.digest).not.toBe(m.header.digest);
  });
  it('deterministic: the same payloads give the same chunks, manifest and digest', () => { const a = make(objs(40, 20000)); const b = make(objs(40, 20000)); expect(a.manifest).toEqual(b.manifest); expect(a.texts).toEqual(b.texts); expect(a.manifest.chunkCount).toBeGreaterThan(1); });
  it('empty payload set (nothing recorded) round-trips with zero chunks', () => { const b = buildPayloadChunks(SCOPE, ID, []); expect('code' in b).toBe(false); if ('code' in b) return; expect(b.built.manifest.chunkCount).toBe(0); expect(parsePayloadManifest(b.built.manifest)).toMatchObject({ ok: true }); });
  it('size limits: a descriptor over the limit is refused, a set over the chunk limit is refused (never shortened), person data is refused on write', () => {
    expect(descriptorFits('r', { pad: 'x'.repeat(SNAPSHOT_MAX_DESCRIPTOR_BYTES) })).toBe(false); expect(buildPayloadChunks(SCOPE, ID, [{ ref: 'C2_FIELD:x', descriptor: { pad: 'x'.repeat(SNAPSHOT_MAX_DESCRIPTOR_BYTES) } }])).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_DESCRIPTOR_TOO_LARGE' });
    expect(buildPayloadChunks(SCOPE, ID, objs((SNAPSHOT_MAX_PAYLOAD_CHUNKS + 2) * 7, 30_000))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_TOO_LARGE' });
    expect(buildPayloadChunks(SCOPE, ID, [{ ref: 'C2_FIELD:x', descriptor: { note: 'someone@example.com' } }])).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_NOT_STORABLE' }); expect(buildPayloadChunks(SCOPE, ID, [{ ref: 'C2_FIELD:x', descriptor: undefined }])).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_NOT_STORABLE' });
  });
});

describe('NEGATIVE CONTROLS (pure)', () => {
  it('one flipped byte, a truncated chunk, a missing chunk, an empty chunk', () => {
    const m = make(objs(40, 20000)); expect(m.texts.length).toBeGreaterThan(1);
    expect(verifyPayloadChunks(m.header, m.manifest, m.texts.map((t, i) => (i === 1 ? flipAt(t, 200) : t)))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', detail: '1' });
    expect(verifyPayloadChunks(m.header, m.manifest, m.texts.map((t, i) => (i === 0 ? t.slice(0, -1) : t)))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED', detail: '0' });
    expect(verifyPayloadChunks(m.header, m.manifest, m.texts.map((t, i) => (i === 1 ? null : t)))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING', detail: '1' }); expect(verifyPayloadChunks(m.header, m.manifest, m.texts.map((t, i) => (i === 0 ? '' : t)))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED' });
    expect(verifyPayloadChunks(m.header, m.manifest, m.texts.slice(0, -1))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_CHUNK_MISSING' });
  });
  it('chunks re-ordered or swapped between positions are refused', () => { const m = make(objs(40, 20000)); const t = [...m.texts]; [t[0], t[1]] = [t[1], t[0]]; expect(verifyPayloadChunks(m.header, m.manifest, t)).toMatchObject({ ok: false }); });
  it('manifest: edited count, edited chunk hash, edited dataset hash, a manifest of another snapshot or tenant, a missing manifest, a header with no manifest reference', () => {
    const m = make();
    expect(verifyPayloadChunks(m.header, { ...m.manifest, objectCount: 4 }, m.texts)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MANIFEST_MALFORMED' });
    expect(verifyPayloadChunks(m.header, { ...m.manifest, chunks: [{ ...m.manifest.chunks[0], sha256: 'f'.repeat(64) }] }, m.texts)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH' });
    expect(verifyPayloadChunks(m.header, { ...m.manifest, datasetHash: 'e'.repeat(64) }, m.texts)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH' });
    expect(verifyPayloadChunks(m.header, null, m.texts)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' }); const { payloadManifest, ...digestOnly } = m.header; void payloadManifest; expect(verifyPayloadChunks(digestOnly as SnapshotRecord, m.manifest, m.texts)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MANIFEST_MISSING' });
    const other = make(objs(3, 1)); expect(verifyPayloadChunks(m.header, other.manifest, other.texts)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH', detail: 'NOT_THE_SEALED_MANIFEST' });
  });
  it('an item swapped together with its own digest AND a fresh manifest is refused by the per-object digest SEALED in the header (SNAPSHOT_PAYLOAD_DIGEST_MISMATCH); an object missing from or extra in the payload set is refused', () => {
    const m = make(); const orig = objs(3); const evilSet = [{ ref: orig[0].ref, descriptor: { fieldId: 'customfield_99999' } }, orig[1], orig[2]];
    const forged = buildPayloadChunks(SCOPE, ID, evilSet); if ('code' in forged) throw new Error(forged.code);
    const hdr = sealSnapshot({ tenantId: T, environment: 'staging', snapshotId: ID, collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_1', payloadManifest: forged.built.ref, datasets: m.header.datasets }, { seedHex: C9_SEED, generation: 1 }); if (!hdr.ok) throw new Error(hdr.code);
    expect(verifyPayloadChunks(hdr.record, forged.built.manifest, forged.built.chunks.map((c) => c.text))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_DIGEST_MISMATCH', detail: orig[0].ref });
    const fewer = buildPayloadChunks(SCOPE, ID, orig.slice(0, 2)); if ('code' in fewer) throw new Error(fewer.code); const h2 = sealSnapshot({ tenantId: T, environment: 'staging', snapshotId: ID, collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_1', payloadManifest: fewer.built.ref, datasets: m.header.datasets }, undefined); if (!h2.ok) throw new Error(h2.code);
    expect(verifyPayloadChunks(h2.record, fewer.built.manifest, fewer.built.chunks.map((c) => c.text))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MISSING' });
    const more = buildPayloadChunks(SCOPE, ID, [...orig, ...objs(4).slice(3)]); if ('code' in more) throw new Error(more.code); const h3 = sealSnapshot({ tenantId: T, environment: 'staging', snapshotId: ID, collectedAtUtc: '2026-12-10T08:00:00Z', runId: 'run_1', payloadManifest: more.built.ref, datasets: m.header.datasets }, undefined); if (!h3.ok) throw new Error(h3.code);
    expect(verifyPayloadChunks(h3.record, more.built.manifest, more.built.chunks.map((c) => c.text))).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MISSING' });
  });
  it('person data found in a stored chunk on read is refused (same detector as the header)', () => {
    const m = make(); const env = JSON.parse(m.texts[0]); env.items[0].descriptor = { fieldId: 'customfield_10000', note: 'someone@example.com' }; const text = canonicalJson(env);
    expect(verifyPayloadChunks(m.header, { ...m.manifest, chunks: [{ ...m.manifest.chunks[0], byteLength: Buffer.byteLength(text), sha256: sha256Hex(text) }] }, [text])).toMatchObject({ ok: false });
  });
});

describe('static: the preview and the chunk contract cannot write or execute anything', () => {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const read = (p: string) => strip(readFileSync(join(__dirname, '../../../..', p), 'utf8'));
  it('no write port, engine, Forge import, clock or network in either module; the preview result type has executable:false only', () => {
    for (const p of ['src/domain/enterprise/writes/snapshotRestorePreview.ts', 'src/domain/enterprise/writes/snapshotPayloadChunks.ts']) { const s = read(p); expect(s, p).not.toMatch(/@forge|Date\.now|new Date\(\)|governedWriteEngine|configRestoreEngine|WritePort|restoreField\b|fetch\(|process\.env|requestJira/); }
    const pv = read('src/domain/enterprise/writes/snapshotRestorePreview.ts'); expect(pv).not.toMatch(/executable: true|executable:\s*true/); expect(pv).toMatch(/BLOCKED_BY_PERMISSION_DECISION/);
  });
});
