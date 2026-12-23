/** R66 retention contracts: policy data per class, the five-state classifier over (manifest, chunk presence, hash verification, age, policy), and the wording rules. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  RETENTION_STATES, RETENTION_CLASSES, RETENTION_POLICY, RETENTION_CLASS_OF_FAMILY, RETENTION_STATE_TEXT, resolveRetentionPolicy, classifyRetention, retentionInputsFromVerify,
  type RetentionInput, type RetentionState,
} from '../../../../src/domain/enterprise/retention';
import { buildChunks, buildManifest, deriveDatasetId, verifyManifest, type ChunkManifest } from '../../../../src/domain/enterprise/shardedEvidence';
import { KEY_FAMILIES, TTL_CLASSES, type KeyFamilyId } from '../../../../src/domain/enterprise/storageKeys';

const DAY = 86_400_000;
const T0 = '2026-01-01T00:00:00.000Z', T0MS = Date.parse(T0);
const POLICY = (() => { const r = resolveRetentionPolicy(); if (!r.ok) throw new Error('policy'); return r.value; })();

function dataset(n = 12) {
  const identity = { datasetId: deriveDatasetId('1764583200000', 'projects'), datasetKind: 'projects' as const, schemaVersion: 'ecl.dataset@1' };
  const b = buildChunks(identity, Array.from({ length: n }, (_, i) => ({ projectId: String(10000 + i), key: `P${i}`, note: 'x'.repeat(40000) })));
  if (!b.ok) throw new Error(b.errors.join());
  const m = buildManifest({ dataset: identity, collectionContext: 'ADMIN_INITIATED', coverage: { state: 'COMPLETE', reason: null, basis: 'BASIS_X' } as never, jobId: 'job_ret00001', createdAtUtc: T0, chunkRefs: b.chunks.map((c) => c.ref) });
  if (!m.ok) throw new Error(m.errors.join());
  return { manifest: m.value, chunks: b.chunks };
}
const D = dataset();
const base = (over: Partial<RetentionInput> = {}, ageDays = 10): RetentionInput => ({
  manifest: D.manifest, chunkPresence: D.manifest.chunks.map(() => 'PRESENT' as const), hashVerification: 'MATCH', nowMs: T0MS + ageDays * DAY, policy: POLICY, retainedMetadataPresent: true, evidenceCreatedAtUtc: null, ...over,
});
const st = (i: RetentionInput): RetentionState => { const r = classifyRetention(i); if (!r.ok) throw new Error(r.errors.join()); return r.value.state; };
const allMissing = D.manifest.chunks.map(() => 'MISSING' as const);

describe('retention policy data (each class separately)', () => {
  it('raw evidence chunks 90 days fixed; manifests, governance records and audit events default to the audit period and never exceed the 365-day KVS TTL ceiling', () => {
    expect(RETENTION_POLICY.RAW_EVIDENCE_CHUNKS).toMatchObject({ defaultDays: 90, maxDays: 90, configurableWithinAuditPeriod: false });
    for (const c of ['MANIFESTS', 'GOVERNANCE_RECORDS', 'AUDIT_EVENTS'] as const) expect(RETENTION_POLICY[c]).toMatchObject({ defaultDays: 365, maxDays: 365, configurableWithinAuditPeriod: true });
    expect(TTL_CLASSES.AUDIT_PERIOD_MAX_365D.value).toBe(365);
    expect(RETENTION_POLICY.CONTROL_DATA.defaultDays).toBeNull();
  });
  it('actor references have no retention of their own, extend no personal-data retention and are deleted with the installation data on request', () => {
    expect(RETENTION_POLICY.ACTOR_REFERENCES.keyFamilies).toEqual(['ACTOR_LINK']); expect(RETENTION_POLICY.ACTOR_REFERENCES.maxDays).toBe(365);   // R68 ID-1: the erasable link is the one family of its own, inside the audit ceiling
    expect(RETENTION_POLICY.ACTOR_REFERENCES.deletion).toMatch(/installation data on request/);
    for (const c of RETENTION_CLASSES) expect(RETENTION_POLICY[c].extendsPersonalDataRetention).toBe(false);
    for (const c of RETENTION_CLASSES) if (RETENTION_POLICY[c].personalData !== 'NONE') expect(RETENTION_POLICY[c].maxDays === null || RETENTION_POLICY[c].maxDays! <= 365).toBe(true);
  });
  it('every key family has exactly one class, listed by that class, and the class days equal the TTL class the family is written with', () => {
    for (const id of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) {
      const c = RETENTION_POLICY[RETENTION_CLASS_OF_FAMILY[id]];
      expect(c.keyFamilies, id).toContain(id);
      const ttl = KEY_FAMILIES[id].ttlClass;
      if (ttl === 'RAW_90D') expect(c.maxDays).toBe(90); else if (ttl === 'AUDIT_PERIOD_MAX_365D') expect(c.maxDays).toBe(365); else if (ttl === 'SHORT_1D') expect(c.maxDays).toBe(1); else expect(c.maxDays).toBeNull();
    }
    const listed = RETENTION_CLASSES.flatMap((c) => RETENTION_POLICY[c].keyFamilies);
    expect(new Set(listed).size).toBe(listed.length); expect([...listed].sort()).toEqual(Object.keys(KEY_FAMILIES).sort());
  });
  it('the audit period setting is bounded: above 365 days and below the raw window are refused; 365 and 90 are accepted', () => {
    expect(resolveRetentionPolicy(366)).toMatchObject({ ok: false }); expect(resolveRetentionPolicy(89)).toMatchObject({ ok: false });
    expect(resolveRetentionPolicy(1.5)).toMatchObject({ ok: false }); expect(resolveRetentionPolicy('x' as never)).toMatchObject({ ok: false });
    expect(resolveRetentionPolicy(365)).toMatchObject({ ok: true, value: { rawDays: 90, manifestDays: 365 } }); expect(resolveRetentionPolicy(90)).toMatchObject({ ok: true });
  });
});

describe('classification: the five states', () => {
  it('COMPLETE_EVIDENCE_AVAILABLE: manifest valid, every chunk present, every hash matches (also past 90 days while the chunks still physically exist)', () => {
    expect(st(base())).toBe('COMPLETE_EVIDENCE_AVAILABLE'); expect(st(base({}, 200))).toBe('COMPLETE_EVIDENCE_AVAILABLE');
  });
  it('RAW_EXPIRED_UNDER_POLICY: chunks missing at or past 90 days (boundary: day 89 is an incident, day 90 is an expiry); one missing chunk is enough', () => {
    expect(st(base({ chunkPresence: allMissing }, 89))).toBe('UNEXPECTED_MISSING_EVIDENCE');
    expect(st(base({ chunkPresence: allMissing }, 90))).toBe('RAW_EXPIRED_UNDER_POLICY');
    const one = D.manifest.chunks.map((_, i) => (i === 1 ? 'MISSING' : 'PRESENT')) as RetentionInput['chunkPresence'];
    expect(st(base({ chunkPresence: one }, 120))).toBe('RAW_EXPIRED_UNDER_POLICY'); expect(st(base({ chunkPresence: one }, 5))).toBe('UNEXPECTED_MISSING_EVIDENCE');
    const r = classifyRetention(base({ chunkPresence: one }, 120)); expect(r.ok && r.value.missingChunkIndexes).toEqual([1]);
  });
  it('UNEXPECTED_MISSING_EVIDENCE: manifest absent inside its retention, or absent with an unknown age (an expiry cannot be proven)', () => {
    expect(st(base({ manifest: null, chunkPresence: [], evidenceCreatedAtUtc: T0 }, 100))).toBe('UNEXPECTED_MISSING_EVIDENCE');
    expect(st(base({ manifest: null, chunkPresence: [], evidenceCreatedAtUtc: null }, 400))).toBe('UNEXPECTED_MISSING_EVIDENCE');
    expect(st(base({ manifest: null, chunkPresence: [], evidenceCreatedAtUtc: 'not a date' }, 400))).toBe('UNEXPECTED_MISSING_EVIDENCE');
  });
  it('HISTORICAL_METADATA_RETAINED: manifest gone past its class while records remain; with no records left the absence is the policy expiry', () => {
    expect(st(base({ manifest: null, chunkPresence: [], evidenceCreatedAtUtc: T0, retainedMetadataPresent: true }, 365))).toBe('HISTORICAL_METADATA_RETAINED');
    expect(st(base({ manifest: null, chunkPresence: [], evidenceCreatedAtUtc: T0, retainedMetadataPresent: false }, 400))).toBe('RAW_EXPIRED_UNDER_POLICY');
    expect(st(base({ manifest: null, chunkPresence: [], evidenceCreatedAtUtc: T0, retainedMetadataPresent: true }, 364))).toBe('UNEXPECTED_MISSING_EVIDENCE');
  });
  it('INTEGRITY_VERIFICATION_FAILED: a hash mismatch or an invalid manifest, at ANY age, takes precedence over expiry and over missing chunks', () => {
    for (const age of [1, 89, 91, 400]) expect(st(base({ hashVerification: 'MISMATCH' }, age))).toBe('INTEGRITY_VERIFICATION_FAILED');
    expect(st(base({ hashVerification: 'MISMATCH', chunkPresence: allMissing }, 400))).toBe('INTEGRITY_VERIFICATION_FAILED');
    const tampered = { ...D.manifest, totalCount: D.manifest.totalCount + 1 } as ChunkManifest;
    expect(st(base({ manifest: tampered }, 400))).toBe('INTEGRITY_VERIFICATION_FAILED');
    const rehashed = { ...D.manifest, manifestHash: 'a'.repeat(64) } as ChunkManifest;
    expect(st(base({ manifest: rehashed, chunkPresence: allMissing }, 400))).toBe('INTEGRITY_VERIFICATION_FAILED');
    expect(st(base({ manifest: 'garbage' }))).toBe('INTEGRITY_VERIFICATION_FAILED');
  });
  it('is deterministic, never reads the wall clock, and a clock that moved backwards gives age 0 (not an expiry)', () => {
    const a = JSON.stringify(classifyRetention(base({}, 100))); expect(JSON.stringify(classifyRetention(base({}, 100)))).toBe(a);
    const r = classifyRetention(base({ chunkPresence: allMissing, nowMs: T0MS - 5 * DAY })); expect(r.ok && r.value.ageDays).toBe(0); expect(r.ok && r.value.state).toBe('UNEXPECTED_MISSING_EVIDENCE');
  });
  it('invalid input is refused with errors, never guessed', () => {
    for (const [i, e] of [
      [base({ hashVerification: 'NOT_PERFORMED' }), 'HASH_VERIFICATION_NOT_PERFORMED'], [base({ nowMs: NaN }), 'NOW_INVALID'], [base({ policy: { rawDays: 0, manifestDays: 365 } }), 'POLICY_INVALID'],
      [base({ policy: { rawDays: 90, manifestDays: 400 } }), 'POLICY_INVALID'], [base({ policy: { rawDays: 90, manifestDays: 30 } }), 'POLICY_INVALID'], [base({ chunkPresence: ['PRESENT'] }), 'CHUNK_PRESENCE_LENGTH_MISMATCH'],
      [base({ chunkPresence: ['x' as never] }), 'CHUNK_PRESENCE_INVALID'], [base({ retainedMetadataPresent: 1 as never }), 'RETAINED_METADATA_FLAG_INVALID'], [undefined as never, 'INPUT_INVALID'],
    ] as Array<[RetentionInput, string]>) { const r = classifyRetention(i); expect(r.ok).toBe(false); if (!r.ok) expect(r.errors).toContain(e); }
  });
});

describe('what each state may claim', () => {
  const samples: Array<[RetentionState, RetentionInput]> = [
    ['COMPLETE_EVIDENCE_AVAILABLE', base()], ['RAW_EXPIRED_UNDER_POLICY', base({ chunkPresence: allMissing }, 100)],
    ['HISTORICAL_METADATA_RETAINED', base({ manifest: null, chunkPresence: [], evidenceCreatedAtUtc: T0 }, 400)], ['UNEXPECTED_MISSING_EVIDENCE', base({ chunkPresence: allMissing }, 5)],
    ['INTEGRITY_VERIFICATION_FAILED', base({ hashVerification: 'MISMATCH' })],
  ];
  it('covers all five states', () => { expect(samples.map((s) => s[0]).sort()).toEqual([...RETENTION_STATES].sort()); for (const [s, i] of samples) expect(st(i)).toBe(s); });
  it('no state represents CURRENT permissions; only complete evidence is reconstructable, independently re-verifiable or exportable as a complete pack; downloaded packs stay verifiable everywhere', () => {
    for (const [s, i] of samples) {
      const r = classifyRetention(i); if (!r.ok) throw new Error('x');
      expect(r.value.claims.representsCurrentPermissions, s).toBe(false);
      const full = s === 'COMPLETE_EVIDENCE_AVAILABLE';
      expect(r.value.claims).toMatchObject({ independentlyReverifiable: full, reconstructable: full, completePackExportable: full, downloadedPacksRemainVerifiable: true });
      expect(r.value.claims.historicalMetadataOnly).toBe(s === 'RAW_EXPIRED_UNDER_POLICY' || s === 'HISTORICAL_METADATA_RETAINED');
    }
  });
  it('the wording of a non-complete state never asserts reconstruction, independent re-verification or currency; the complete state does not claim today', () => {
    for (const s of RETENTION_STATES) {
      const t = RETENTION_STATE_TEXT[s];
      expect(t.length).toBeGreaterThan(30);
      if (s !== 'COMPLETE_EVIDENCE_AVAILABLE') expect(t).not.toMatch(/reconstruct|independently|re-?verified|up to date|currently|as of today(?! )/i);
    }
    expect(RETENTION_STATE_TEXT.COMPLETE_EVIDENCE_AVAILABLE).toMatch(/not as of today/);
    expect(RETENTION_STATE_TEXT.HISTORICAL_METADATA_RETAINED).toMatch(/not evidence of current access/);
    expect(RETENTION_STATE_TEXT.RAW_EXPIRED_UNDER_POLICY).toMatch(/cannot be shown or checked again/);
  });
  it('retained decisions are history: the assessment of an expired run is never complete', () => {
    const r = classifyRetention(base({ chunkPresence: allMissing }, 100)); expect(r.ok && r.value.claims.reconstructable).toBe(false); expect(r.ok && r.value.rawExpired).toBe(true);
  });
});

describe('verifyManifest results map onto the classifier inputs', () => {
  it('a reader that lost a chunk gives MISSING for that index and MATCH for the rest; a corrupted chunk gives MISMATCH', () => {
    const store = new Map(D.chunks.map((c) => [c.ref.index, c.text])); store.delete(1);
    const lost = verifyManifest(D.manifest, { readChunk: (_d, i) => store.get(i) ?? null });
    const a = retentionInputsFromVerify(lost, D.manifest.chunkCount);
    expect(a.chunkPresence.map((p) => p)).toEqual(D.manifest.chunks.map((_, i) => (i === 1 ? 'MISSING' : 'PRESENT'))); expect(a.hashVerification).toBe('MATCH');
    expect(st(base({ chunkPresence: a.chunkPresence, hashVerification: a.hashVerification }, 120))).toBe('RAW_EXPIRED_UNDER_POLICY');
    const bad = verifyManifest(D.manifest, { readChunk: (_d, i) => (i === 0 ? '{"tampered":true}' : D.chunks[i].text) });
    const b = retentionInputsFromVerify(bad, D.manifest.chunkCount); expect(b.hashVerification).toBe('MISMATCH');
    expect(st(base({ chunkPresence: b.chunkPresence, hashVerification: b.hashVerification }, 400))).toBe('INTEGRITY_VERIFICATION_FAILED');
  });
});

describe('already downloaded complete packs stay verifiable: the offline verifier does not depend on R66 storage or retention', () => {
  // Re-pinned by S1b verifier-first attestation (manifest @2 accepted structurally; the keyed seal is never verified offline). Earlier: runtime E2 (verifier ZIP hardening, sign-off references, verified/not verified fields) by R75 (optional remediationHistory subset checks) and by R76 (delegated-subset shape checks; PACKINTEG format 6 coverage, chain segment, authenticity) and by R77 (authenticity statement per state) and by R76H (trusted key list, signing-environment checks, exported helpers) and by R77 attribution (production export always format 6, coverage signature checks): the verifier file is pinned so that any further change is deliberate. Re-pinned by R77 D05 (drift recomputation, opt-in driftEvidence).
  it('the verifier file is the pinned revision (SHA-256) and does not import the storage or retention modules', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', '..', 'tools', 'verify_evidence_pack.mjs'));
    expect(createHash('sha256').update(src).digest('hex')).toBe('32b2b497e276615de3bc35e438cb4968677a7fd2f1a82cae43961e71efc45c34');
    expect(src.toString('utf8')).not.toMatch(/retention|storageKeys|@forge/);
  });
});
