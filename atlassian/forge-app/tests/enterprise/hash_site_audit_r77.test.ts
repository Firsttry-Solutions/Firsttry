/**
 * R77 hash-site audit (docs/enterprise/HASH_SITE_AUDIT_R77.md): one executable row per audited site.
 * Each row drives the REAL code with two inputs that differ only in a nested field. Legacy vectors are computed independently with node crypto from literal text,
 * so a change to the legacy helper cannot silently re-define "already recorded hashes still verify".
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { canonicalJsonV2, sha256HexV2, legacySha256HexV1, legacyCanonicalJsonV1, checkVersionedHash, LEGACY_HASH_LABEL } from '../../src/shared/canonicalV2';
import { computeStateHash as arStateHash, checkStateHash } from '../../src/access-review/immutability';
import { computeDataChecksum } from '../../src/access-review/migration';
import { permissionSchemeHash } from '../../src/continuous-drift/detector';
import { computeProcurementPacketHash, generateProcurementPacket } from '../../src/phase9/procurement_packet';
import { canonicalJson as packCanonicalJson, sha256 as packSha256 } from '../../src/export/evidencePack';
import { computeSnapshotIntegrityHash, verifySnapshotIntegrity } from '../../src/shared/snapshotIntegrity';
import { computeStateHash as p3StateHash } from '../../src/access-review/phase3Workflow';
import { ReviewWorkflowEngine } from '../../src/access-review/workflow';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

describe('hash-site audit: nested-only difference must change the hash (current code)', () => {
  it('access-review chain state hash (immutability.computeStateHash, hv:2)', () => {
    const a: any = { hashVersion: 'hv:2', reviewId: 'r', decisions: { k: [{ by: 'u', verdict: 'KEEP' }] } };
    const b = clone(a); b.decisions.k[0].verdict = 'REVOKE';
    expect(arStateHash(a)).not.toBe(arStateHash(b));
  });
  it('access-review migration checksum', () => {
    expect(computeDataChecksum({ id: 1, perms: { admin: ['a'] } })).not.toBe(computeDataChecksum({ id: 1, perms: { admin: ['b'] } }));
  });
  it('drift detector permission-scheme hash', () => {
    const a = { id: 's', permissions: [{ permission: 'ADMIN', holder: { type: 'user', parameter: 'u1' } }] };
    const b = clone(a); b.permissions[0].holder.parameter = 'u2';
    expect(permissionSchemeHash(a)).not.toBe(permissionSchemeHash(b));
  });
  it('procurement packet hash', () => {
    const a: any = generateProcurementPacket('t', 'c'); const b = clone(a); b.data_handling.storage_location = 'elsewhere';
    expect(computeProcurementPacketHash(a)).not.toBe(computeProcurementPacketHash(b));
  });
  it('access-pack evidence hash (export/evidencePack canonicalJson)', () => {
    expect(packSha256(packCanonicalJson({ a: 1, n: { x: { y: 1 } } }))).not.toBe(packSha256(packCanonicalJson({ a: 1, n: { x: { y: 2 } } })));
  });
  it('dashboard snapshot integrity hash (shared/snapshotIntegrity)', () => {
    const s = (v: number) => ({ snapshotId: 'x', createdAtUtc: 't', schemaVersion: 'v1', data: { totals: { users: v } } });
    expect(computeSnapshotIntegrityHash(s(1))).not.toBe(computeSnapshotIntegrityHash(s(2)));
  });
  it('phase3 review state hash covers nested decisions (recursive, untagged, unchanged)', () => {
    const a: any = { reviewId: 'r', decisions: { k: [{ v: 'KEEP' }] } }; const b = clone(a); b.decisions.k[0].v = 'REVOKE';
    expect(p3StateHash(a)).not.toBe(p3StateHash(b));
  });
  it('access-review workflow hash covers nested decisions/items', () => {
    const base: any = { reviewId: 'r', snapshotHash: 'h', createdAt: 't', status: 'OPEN', reviewers: ['a'], items: { i: { k: 1 } }, decisions: { i: [{ d: 'KEEP' }] }, exceptions: [], progress: 0, complianceScore: 0 };
    const b = clone(base); b.decisions.i[0].d = 'REVOKE';
    expect(ReviewWorkflowEngine.hashWorkflow(base)).not.toBe(ReviewWorkflowEngine.hashWorkflow(b));
  });
});

describe('hash-site audit: the legacy v1 defect is real and already-recorded hashes still verify', () => {
  it('v1 replacer form is blind to nested fields (reproduction: what the fixed sites used to do)', () => {
    const a = { id: 1, n: { x: 1 } }; const b = { id: 1, n: { x: 2 } };
    expect(legacySha256HexV1(a)).toBe(legacySha256HexV1(b));       // nested change invisible
    expect(sha256HexV2(a)).not.toBe(sha256HexV2(b));                // hv:2 sees it
  });
  it('independent vector: v1 text for a flat record is byte-identical to v2 (flat records keep their stored hashes)', () => {
    const flat = { z: 1, a: 'x', m: true };
    expect(legacyCanonicalJsonV1(flat)).toBe('{"a":"x","m":true,"z":1}');
    expect(canonicalJsonV2(flat)).toBe('{"a":"x","m":true,"z":1}');
    expect(legacySha256HexV1(flat)).toBe(sha('{"a":"x","m":true,"z":1}'));
  });
  it('independent vector: a stored legacy nested hash (only top-level scalar keys hashed) verifies as hv:1-legacy with the weaker label', () => {
    const rec = { reviewId: 'r', n: { x: 1 } };
    // v1 allow-list = {n, reviewId}; the nested member "x" is not allow-listed, so v1 text is {"n":{},"reviewId":"r"}
    expect(legacyCanonicalJsonV1(rec)).toBe('{"n":{},"reviewId":"r"}');
    const storedLegacy = sha('{"n":{},"reviewId":"r"}');
    const r = checkStateHash(rec, storedLegacy);
    expect(r).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL, coverage: 'TOP_LEVEL_SCALARS_ONLY' });
  });
  it('legacy snapshot integrity value (untagged) verifies as hv:1-legacy; a v2 value never falls back', () => {
    const snap = { snapshotId: 'x', createdAtUtc: 't', schemaVersion: 'v1', data: { totals: { users: 1 } } };
    const legacy = legacySha256HexV1({ snapshotId: snap.snapshotId, createdAtUtc: snap.createdAtUtc, schemaVersion: snap.schemaVersion, data: snap.data });
    expect(verifySnapshotIntegrity(snap, { value: legacy })).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL });
    const v2 = computeSnapshotIntegrityHash(snap)!;
    expect(verifySnapshotIntegrity(snap, { value: v2, hashVersion: 'hv:2' })).toMatchObject({ ok: true, version: 'hv:2' });
    expect(verifySnapshotIntegrity(snap, { value: v2 }).ok).toBe(false);   // v2 value presented without its tag: downgrade refused
  });
  it('checkVersionedHash refuses an unknown tag', () => {
    expect(checkVersionedHash('hv:9', 'x', () => 'x', () => 'x')).toMatchObject({ ok: false, reason: 'UNKNOWN_VERSION' });
  });
});

describe('hash-site audit: repository scan ratchet', () => {
  const root = join(__dirname, '..', '..');
  const skip = new Set(['node_modules', 'dist', '.git', 'coverage', 'tests', '__tests__']);
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of readdirSync(dir)) {
      if (skip.has(e)) continue;
      const p = join(dir, e); const st = statSync(p);
      if (st.isDirectory()) walk(p, out); else if (/\.(ts|mjs|js|cjs|sh)$/.test(e) && !/\.test\.|\.spec\./.test(e)) out.push(p);
    }
    return out;
  };
  // an ARRAY replacer built from the object's own top-level keys: the property allow-list that hides nested fields
  const RX = /JSON\.stringify\([^;\n]*,\s*Object\.keys\([^)]*\)\.sort\(\)/;
  it('no product source (src, tools, scripts) hashes through an array replacer, except the named legacy verifier and two flat evidence writers', () => {
    const hits = ['src', 'tools', 'scripts'].flatMap((d) => walk(join(root, d)))
      .filter((f) => RX.test(readFileSync(f, 'utf8')))
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => ({ f: relative(root, f).split(sep).join('/'), i: i + 1, l })).filter((x) => RX.test(x.l) && !/^\s*(\*|\/\/)/.test(x.l)))
      .map((x) => x.f);
    expect(hits.sort()).toEqual([
      'scripts/proof/bootstrap_auth_state_headed.sh',   // flat 4-field evidence JSON written to disk, not hashed (see audit doc)
      'scripts/proof/install_state_from_env.sh',        // flat evidence JSON, not hashed
      'src/shared/canonicalV2.ts',                      // legacyCanonicalJsonV1: verification of already-recorded hv:1 hashes only
    ]);
  });
  it('the frozen legacy mirror still carries the defect at exactly the two reported sites (report only; not modified)', () => {
    const f = join(root, '..', '..', 'FirstTry---Audit-Evidence-for-Jira', 'src', 'gadget-resolver.ts');
    const lines = readFileSync(f, 'utf8').split('\n').map((l, i) => ({ l, n: i + 1 })).filter((x) => RX.test(x.l));
    expect(lines.map((x) => x.n)).toEqual([287, 443]);
    // reproduction with the mirror's exact expression: data is the only nested member, and its sub-keys are not allow-listed
    const mirrorHash = (s: any) => { const i = { snapshotId: s.snapshotId, createdAtUtc: s.createdAtUtc, schemaVersion: s.schemaVersion, data: s.data }; return sha(JSON.stringify(i, Object.keys(i).sort())); };
    const base = { snapshotId: 's', createdAtUtc: 't', schemaVersion: 'v1' };
    expect(mirrorHash({ ...base, data: { users: 1 } })).toBe(mirrorHash({ ...base, data: { users: 999 } }));
  });
});
