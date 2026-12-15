/**
 * Hostile suite for the verified snapshot and restoration architecture (R77, owner directive A and the settled owner decisions). Domain layer, fake store only, SYNTHETIC non-production keys only: BRANCH_PROVEN, nothing here proves a Jira restore.
 *  1. the provenance verifier on its own (every refusal, boundaries, the positive baseline): a restore needs a VALID signature from a trusted, in-standing key of this environment
 *  2. C9 wired to it: a restore plan fails closed at proposal AND at execution, including payload verification
 *  3. mutation checks: every verifier check is removed in turn and the hostile corpus must notice; the wiring is removed and the suite must notice
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ctxOf } from '../../../support/r77/writeFakes.mts';
import { FIXTURES, C9_CONTEXT, C9_POLICY, C9_SNAPSHOT, C9_SNAPSHOT_ID, C9_COLLECTED_AT, C9_SEED, C9_OTHER_SEED, C9_KEY, C9_OTHER_KEY, c9HistoryEntry, FakeSnapshotStore, buildC9Snapshot, buildC9Parts, contextOfSnapshot } from '../../../support/r77/governedFixtures.mts';
import { approved, makeRig, run } from '../../../support/r77/governedHarness.mts';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { signWithPurpose } from '../../../../src/domain/enterprise/signingPurpose';
import { RETENTION_POLICY } from '../../../../src/domain/enterprise/retention';
import { configRestoreEngine, configRestoreSpec } from '../../../../src/domain/enterprise/writes/configRestore';
import { createGovernedEngine } from '../../../../src/domain/enterprise/writes/governedWriteEngine';
import {
  DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS, RESTORE_HARD_AGE_CAP_MS, SNAPSHOT_CHECKS, SNAPSHOT_MAX_AGE_CEILING_MS, buildSnapshotVerifier, loadAndVerifySnapshot, sealSnapshot, snapshotDigestOf, validateSnapshotPolicy, verifySnapshotProvenance,
  type ProvenanceVerdict, type SnapshotRecord, type VerifyInput,
} from '../../../../src/domain/enterprise/writes/snapshotProvenance';

const A = 1, B = 2;
const fx = FIXTURES[4]; const E = configRestoreEngine;
const NOW = Date.parse('2026-12-10T10:00:00Z'); const DAY = 86_400_000; const HOUR = 3_600_000;
const SCOPE_A = scopeDigestOf('tenant-A');
const FP = C9_KEY.fingerprint; const OTHER_FP = C9_OTHER_KEY.fingerprint;
const iso = (ms: number): string => new Date(ms).toISOString();
const reqsOf = (s: SnapshotRecord) => s.datasets.map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
const base = (over: Partial<VerifyInput> = {}): VerifyInput => ({ record: C9_SNAPSHOT, tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: C9_SNAPSHOT.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqsOf(C9_SNAPSHOT), ...over });
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
/** A record whose content was changed AND whose digest was recomputed AND which was re-signed by the trusted synthetic key: only the intended defect is present. */
const redigest = (rec: SnapshotRecord, mut: (b: any) => void, sign: { seedHex: string; generation: number } | null = { seedHex: C9_SEED, generation: 1 }): SnapshotRecord => {
  const { digest, signature, ...body } = clone(rec) as any; void digest; void signature; mut(body); const d = snapshotDigestOf(body);
  return { ...body, digest: d, ...(sign ? { signature: signWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: body.tenantScope, contentDigest: d }, sign.seedHex, sign.generation) } : {}) };
};
const refusal = (v: ProvenanceVerdict) => (v.ok ? null : { code: v.code, detail: v.detail });
const policyWith = (entry: Partial<ReturnType<typeof c9HistoryEntry>>, extra: object = {}) => ({ ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, entry)], ...extra });

describe('snapshot provenance verifier: the positive baseline and the reuse of existing primitives', () => {
  it('a fresh, complete, tenant/application/environment-bound, SIGNED snapshot from a trusted in-standing key verifies and the evidence states exactly what was proven', () => {
    const v = verifySnapshotProvenance(base()); expect(v.ok).toBe(true);
    expect(v.ok && v.evidence).toMatchObject({ snapshotId: C9_SNAPSHOT_ID, digest: C9_SNAPSHOT.digest, collectedAtUtc: C9_COLLECTED_AT, provenance: 'SIGNED_TRUSTED', signature: 'VALID_TRUSTED_KEY', signerKeyId: C9_KEY.keyId, keyStanding: 'KEY_NOT_REVOKED', environment: 'staging', application: 'firsttry-evidence-for-jira', objectsMatched: 3, coverage: { fields: 'COMPLETE', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' } });
    expect(C9_SNAPSHOT.application).toBe('firsttry-evidence-for-jira'); expect(C9_SNAPSHOT.environment).toBe('staging');
  });
  it('digest, scope and canonicalisation are the repository primitives; the signature purpose is the existing closed-set model; the age ceiling is the raw-evidence retention class; defaults are 24 hours and a 7-day hard cap', () => {
    expect(SNAPSHOT_MAX_AGE_CEILING_MS).toBe(RETENTION_POLICY.RAW_EVIDENCE_CHUNKS.maxDays! * DAY); expect(C9_SNAPSHOT.tenantScope).toBe(SCOPE_A);
    expect(DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS).toBe(DAY); expect(RESTORE_HARD_AGE_CAP_MS).toBe(7 * DAY);
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/snapshotProvenance.ts'), 'utf8');
    expect(src).toMatch(/from '\.\.\/canonical'/); expect(src).toMatch(/from '\.\.\/signingPurpose'/); expect(src).toMatch(/from '\.\.\/reporting\/packCoverage'/); expect(src).not.toMatch(/createHash|createSign|createHmac|Date\.now|new Date\(|from '@forge|requireSignature/);
  });
  it('the sealing function refuses person data and malformed input; a sealed signed record verifies only against a trusted fingerprint; an unsigned sealed record never verifies for restore', () => {
    const ds = [{ datasetId: 'fields', coverage: 'COMPLETE' as const, objectCount: 1, objects: [{ ref: 'C2_FIELD:field:customfield_10001', descriptorDigest: 'a'.repeat(64), dependsOn: [] }] }];
    const mk = (datasets: any, sign?: any) => sealSnapshot({ tenantId: 'tenant-A', environment: 'staging', snapshotId: C9_SNAPSHOT_ID, collectedAtUtc: C9_COLLECTED_AT, runId: 'run_1', datasets }, sign);
    expect(mk([{ ...ds[0], objects: [{ ref: 'C2_FIELD:field:557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', descriptorDigest: 'a'.repeat(64), dependsOn: [] }] }])).toMatchObject({ ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA' });
    expect(mk([{ ...ds[0], accountId: 'x' }])).toMatchObject({ ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA' });
    expect(mk([{ ...ds[0], objectCount: 5 }])).toMatchObject({ ok: false, code: 'SNAPSHOT_MALFORMED' });
    const signed = mk(ds, { seedHex: C9_SEED, generation: 1 }) as { ok: true; record: SnapshotRecord }; expect(signed.ok).toBe(true);
    const inp = { record: signed.record, tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: signed.record.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqsOf(signed.record) };
    expect(verifySnapshotProvenance(inp)).toMatchObject({ ok: true, evidence: { signature: 'VALID_TRUSTED_KEY' } });
    expect(verifySnapshotProvenance({ ...inp, policy: { ...C9_POLICY, trustedFingerprints: [OTHER_FP] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNER_UNTRUSTED' });
    const unsigned = mk(ds) as { ok: true; record: SnapshotRecord }; expect(verifySnapshotProvenance({ ...inp, record: unsigned.record, snapshotDigest: unsigned.record.digest })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_REQUIRED' });
  });
});

/** The hostile corpus: for every verifier check, inputs that ONLY that check can stop (the record is otherwise self-consistent and validly signed). The mutation suite below removes each check and demands the verdict change. */
const OLD_STALE = redigest(C9_SNAPSHOT, (b) => { b.collectedAtUtc = iso(NOW - 8 * DAY); });
const flipHex = (h: string): string => (h[0] === '0' ? '1' : '0') + h.slice(1);
const aged = (ms: number) => { const r = redigest(C9_SNAPSHOT, (b) => { b.collectedAtUtc = iso(NOW - ms); }); return base({ record: r, snapshotDigest: r.digest }); };
const ROOT_REF = 'C5_PERMISSION:scheme:10000'; const FIRST_REF = reqsOf(C9_SNAPSHOT)[0].objects[0].ref;
type Case = { name: string; input: () => VerifyInput; code: string; detail?: string | RegExp };
const CORPUS: Record<string, Case[]> = {
  PERSON_DATA: [
    { name: 'an account-id-shaped string inside an object ref (digest recomputed and re-signed, so nothing else is wrong)', code: 'SNAPSHOT_CONTAINS_PERSON_DATA', input: () => base({ record: redigest(C9_SNAPSHOT, (b) => { b.datasets[0].objects.push({ ref: 'C6_ROLE_ACTOR:557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', descriptorDigest: 'c'.repeat(64), dependsOn: [] }); b.datasets[0].objectCount += 1; }) }) },
    { name: 'the record declares that it contains person data', code: 'SNAPSHOT_CONTAINS_PERSON_DATA', input: () => { const r = redigest(C9_SNAPSHOT, (b) => { b.containsPersonData = true; }); return base({ record: r, snapshotDigest: r.digest }); } },
    { name: 'a person-named key (accountId) anywhere in the record', code: 'SNAPSHOT_CONTAINS_PERSON_DATA', input: () => base({ record: { ...clone(C9_SNAPSHOT), accountId: 'x' } as any }) },
  ],
  TENANT_BINDING: [{ name: 'a snapshot sealed for tenant-B served for tenant-A (a store that ignores the scope), digest as planned', code: 'SNAPSHOT_CROSS_TENANT', input: () => { const b = buildC9Snapshot({ tenantId: 'tenant-B' }); return base({ record: b, snapshotDigest: b.digest, requirements: reqsOf(b) }); } }],
  ENVIRONMENT_BINDING: [
    { name: 'a production snapshot (signed by a production-labelled trusted key) offered to a staging restore', code: 'SNAPSHOT_ENVIRONMENT_MISMATCH', input: () => { const r = buildC9Snapshot({ environment: 'production' }); return base({ record: r, snapshotDigest: r.digest, policy: policyWith({ environment: 'production' }) }); } },
    { name: 'a staging snapshot offered to a production restore (the key is also staging-labelled, so only the binding can stop it)', code: 'SNAPSHOT_ENVIRONMENT_MISMATCH', input: () => base({ policy: { ...C9_POLICY, environment: 'production' } }) },
  ],
  DIGEST_CONTENT: [{ name: 'stored content edited after sealing (an 8-day-old snapshot re-dated to one hour ago to evade the age limit), digest and signature fields untouched', code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'STORED_CONTENT', input: () => base({ record: { ...clone(OLD_STALE), collectedAtUtc: iso(NOW - HOUR) } as any, snapshotDigest: OLD_STALE.digest }) }],
  DIGEST_AS_PLANNED: [{ name: 'a self-consistent, validly signed replacement record under the same id; the plan names the old digest', code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'NOT_THE_PLANNED_DIGEST', input: () => base({ record: buildC9Snapshot({ collectedAtUtc: '2026-12-10T07:00:00Z' }) }) }],
  SNAPSHOT_ID: [{ name: 'the stored record carries another snapshot id than the one requested', code: 'SNAPSHOT_ID_MISMATCH', input: () => { const o = buildC9Snapshot({ snapshotId: 'snap_fedcba9876543210' }); return base({ record: o, snapshotDigest: o.digest }); } }],
  SIGNATURE: [
    { name: 'signature present but one bit of the value flipped', code: 'SNAPSHOT_SIGNATURE_INVALID', input: () => base({ record: { ...clone(C9_SNAPSHOT), signature: { ...C9_SNAPSHOT.signature!, value: flipHex(C9_SNAPSHOT.signature!.value) } } as any }) },
    { name: 'a signature of another purpose over the same digest', code: 'SNAPSHOT_SIGNATURE_INVALID', input: () => base({ record: { ...clone(C9_SNAPSHOT), signature: signWithPurpose('pack-coverage-v1', { formatVersion: 1, scopeDigest: C9_SNAPSHOT.tenantScope, contentDigest: C9_SNAPSHOT.digest }, C9_SEED, 1) } as any }) },
    { name: 'a signature made for another tenant scope copied onto this record', code: 'SNAPSHOT_SIGNATURE_INVALID', input: () => base({ record: { ...clone(C9_SNAPSHOT), signature: signWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: scopeDigestOf('tenant-B'), contentDigest: C9_SNAPSHOT.digest }, C9_SEED, 1) } as any }) },
    { name: 'UNSIGNED: a snapshot with no signature is never restorable (comparison only)', code: 'SNAPSHOT_SIGNATURE_REQUIRED', input: () => { const r = buildC9Snapshot({ sign: null }); return base({ record: r, snapshotDigest: r.digest }); } },
    { name: 'validly signed, but by a key outside the trusted fingerprint set', code: 'SNAPSHOT_SIGNER_UNTRUSTED', input: () => { const r = buildC9Snapshot({ sign: { seedHex: C9_OTHER_SEED, generation: 1 } }); return base({ record: r, snapshotDigest: r.digest }); } },
  ],
  KEY_STANDING: [
    { name: 'the signer fingerprint is trusted but the key is not in the key history', code: 'SNAPSHOT_KEY_UNKNOWN', input: () => base({ policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_OTHER_KEY)] } }) },
    { name: 'the key was revoked BEFORE the snapshot time', code: 'SNAPSHOT_KEY_REVOKED', input: () => base({ policy: policyWith({ revokedAtUtc: '2026-12-10T05:00:00Z', revocationReason: 'compromise' }) }) },
    { name: 'a strict (compromise) revocation after the snapshot time still refuses', code: 'SNAPSHOT_KEY_REVOKED', input: () => base({ policy: policyWith({ revokedAtUtc: '2026-12-10T08:00:00Z', revocationReason: 'compromise', revocationStrict: true }) }) },
    { name: 'the key is labelled production but the snapshot is staging', code: 'SNAPSHOT_KEY_ENVIRONMENT_MISMATCH', input: () => base({ policy: policyWith({ environment: 'production' }) }) },
    { name: 'the key was revoked AFTER the snapshot time (non-strict): restore fails closed, only historical recovery may use it', code: 'SNAPSHOT_KEY_LATER_REVOKED', input: () => base({ policy: policyWith({ revokedAtUtc: '2026-12-10T09:00:00Z', revocationReason: 'rotation' }) }) },
    { name: 'the key was activated after the snapshot was collected (back-dated snapshot)', code: 'SNAPSHOT_KEY_NOT_YET_ACTIVE', input: () => base({ policy: policyWith({ activatedAtUtc: '2026-12-10T07:00:00Z' }) }) },
    { name: 'the key was retired (rotated out) before the snapshot time', code: 'SNAPSHOT_KEY_RETIRED_BEFORE_SNAPSHOT', input: () => base({ policy: policyWith({ retiredAtUtc: '2026-12-10T05:00:00Z' }) }) },
  ],
  MAX_AGE: [
    { name: 'older than the 24 hour default by one millisecond', code: 'SNAPSHOT_TOO_OLD', input: () => aged(DAY + 1) },
    { name: 'a policy of 2 hours and a 3 hour old snapshot', code: 'SNAPSHOT_TOO_OLD', input: () => ({ ...aged(3 * HOUR), policy: { ...C9_POLICY, maxAgeMs: 2 * HOUR } }) },
    { name: 'eight days old: only the historical-recovery workflow may use it, even under the 90-day ceiling policy', code: 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY', input: () => ({ ...base({ record: OLD_STALE, snapshotDigest: OLD_STALE.digest }), policy: { ...C9_POLICY, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS } }) },
    { name: 'seven days and one millisecond old under a 90-day policy: still not the normal path', code: 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY', input: () => ({ ...aged(7 * DAY + 1), policy: { ...C9_POLICY, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS } }) },
  ],
  NOT_FUTURE: [{ name: 'collected one hour in the future', code: 'SNAPSHOT_FROM_FUTURE', input: () => { const r = redigest(C9_SNAPSHOT, (b) => { b.collectedAtUtc = iso(NOW + HOUR); }); return base({ record: r, snapshotDigest: r.digest }); } }],
  COVERAGE_COMPLETE: [
    ...(['PARTIAL', 'NOT_PERMITTED', 'UNKNOWN', 'DISABLED'] as const).map((st) => ({ name: `a required dataset is ${st}`, code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: `fields:${st}`, input: () => { const r = buildC9Snapshot({ coverage: { fields: st } }); return base({ record: r, snapshotDigest: r.digest, requirements: reqsOf(C9_SNAPSHOT) }); } })),
    { name: 'a required dataset is not listed at all (absence is not completeness)', code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: 'nope:NOT_LISTED', input: () => base({ requirements: [{ datasetId: 'nope', objects: [] }] }) },
  ],
  OBJECT_RECORDED: [{ name: 'the object to re-create was never recorded in the snapshot', code: 'SNAPSHOT_OBJECT_NOT_RECORDED', input: () => { const r = buildC9Snapshot({ dropRef: FIRST_REF }); return base({ record: r, snapshotDigest: r.digest, requirements: reqsOf(C9_SNAPSHOT) }); } }],
  DESCRIPTOR_MATCH: [{ name: 'the descriptor in the plan differs from the one recorded', code: 'SNAPSHOT_DESCRIPTOR_MISMATCH', input: () => { const r = buildC9Snapshot({ mutateDescriptor: FIRST_REF }); return base({ record: r, snapshotDigest: r.digest, requirements: reqsOf(C9_SNAPSHOT) }); } }],
  DEPENDENCIES_RECORDED: [
    { name: 'an object depends on a ref the snapshot never recorded', code: 'SNAPSHOT_DEPENDENCY_MISSING', input: () => { const r = buildC9Snapshot({ dependsOn: { [FIRST_REF]: ['C5_PERMISSION:scheme:99999'] } }); return base({ record: r, snapshotDigest: r.digest }); } },
    { name: 'an object depends on a ref recorded only in a PARTIAL dataset', code: 'SNAPSHOT_DEPENDENCY_MISSING', input: () => { const r = buildC9Snapshot({ dependsOn: { [FIRST_REF]: [ROOT_REF] }, extraDatasets: [{ datasetId: 'schemes', coverage: 'PARTIAL', objectCount: 3, objects: [{ ref: ROOT_REF, descriptorDigest: 'e'.repeat(64), dependsOn: [] }] }] }); return base({ record: r, snapshotDigest: r.digest }); } },
  ],
};
const matches = (c: Case, v: ProvenanceVerdict): boolean => !v.ok && v.code === c.code && (c.detail === undefined || (typeof c.detail === 'string' ? v.detail === c.detail : c.detail.test(v.detail ?? '')));

describe('snapshot provenance verifier: hostile corpus (each case is stopped by exactly the check it targets)', () => {
  for (const [check, cases] of Object.entries(CORPUS)) for (const c of cases) it(`${check}: ${c.name}`, () => { const v = verifySnapshotProvenance(c.input()); expect(matches(c, v), JSON.stringify(refusal(v))).toBe(true); });
  it('boundaries: exactly the maximum age passes (24 h default, a configured 5 min, 7 days under a larger policy); a dataset the restore does not depend on may be PARTIAL; a dependency in a COMPLETE dataset passes', () => {
    expect(verifySnapshotProvenance(aged(DAY)).ok).toBe(true); expect(verifySnapshotProvenance({ ...aged(300_000), policy: { ...C9_POLICY, maxAgeMs: 300_000 } }).ok).toBe(true);
    expect(verifySnapshotProvenance({ ...aged(7 * DAY), policy: { ...C9_POLICY, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS } }).ok).toBe(true);
    const extra = buildC9Snapshot({ extraDatasets: [{ datasetId: 'workflows', coverage: 'PARTIAL', objectCount: 9, objects: [] }] }); expect(verifySnapshotProvenance(base({ record: extra, snapshotDigest: extra.digest })).ok).toBe(true);
    const dep = buildC9Snapshot({ dependsOn: { [FIRST_REF]: [reqsOf(C9_SNAPSHOT)[1].objects[0].ref] } }); expect(verifySnapshotProvenance(base({ record: dep, snapshotDigest: dep.digest })).ok).toBe(true);
  });
  it('key rotation: a snapshot signed by the OLD key before its retirement stays valid while its fingerprint is trusted; a later-revoked (non-strict) key is REFUSED for restore (SNAPSHOT_KEY_LATER_REVOKED); the new key signs new snapshots', () => {
    const rotated = { ...C9_POLICY, trustedFingerprints: [FP, OTHER_FP], keyHistory: [c9HistoryEntry(C9_KEY, { retiredAtUtc: '2026-12-10T09:00:00Z' }), c9HistoryEntry(C9_OTHER_KEY, { activatedAtUtc: '2026-12-10T09:00:00Z' })] };
    expect(verifySnapshotProvenance({ ...base(), policy: rotated })).toMatchObject({ ok: true, evidence: { signerKeyId: C9_KEY.keyId } });
    const fresh = buildC9Snapshot({ collectedAtUtc: '2026-12-10T09:30:00Z', sign: { seedHex: C9_OTHER_SEED, generation: 1 } }); expect(verifySnapshotProvenance({ ...base({ record: fresh, snapshotDigest: fresh.digest }), policy: rotated })).toMatchObject({ ok: true, evidence: { signerKeyId: C9_OTHER_KEY.keyId } });
    const afterRetire = buildC9Snapshot({ collectedAtUtc: '2026-12-10T09:30:00Z' }); expect(verifySnapshotProvenance({ ...base({ record: afterRetire, snapshotDigest: afterRetire.digest }), policy: rotated })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_RETIRED_BEFORE_SNAPSHOT' });   // the retired key cannot sign new snapshots
    expect(verifySnapshotProvenance({ ...base(), policy: policyWith({ revokedAtUtc: '2026-12-10T09:00:00Z', revocationReason: 'rotation' }) })).toMatchObject({ ok: false, code: 'SNAPSHOT_KEY_LATER_REVOKED' });
  });
  it('structurally malformed records are refused whatever else holds (not a mutation target: parsing always runs)', () => {
    const mut = (f: (r: any) => void) => { const r = clone(C9_SNAPSHOT) as any; f(r); return base({ record: r }); };
    for (const f of [(r: any) => { r.schema = 'x'; }, (r: any) => { delete r.digest; }, (r: any) => { r.extra = 1; }, (r: any) => { r.collectedAtUtc = '2026-12-09'; }, (r: any) => { r.collector.kind = 'USER'; }, (r: any) => { r.collector.runId = 'bad id'; },
      (r: any) => { r.datasets = []; }, (r: any) => { r.datasets[1].datasetId = r.datasets[0].datasetId; }, (r: any) => { r.datasets[0].coverage = 'FULL'; }, (r: any) => { r.datasets[0].objectCount = 99; }, (r: any) => { r.datasets[0].objects[0].descriptorDigest = 'zz'; },
      (r: any) => { r.datasets[0].objects.push(r.datasets[0].objects[0]); }, (r: any) => { r.tenantScope = 'tenant-A'; }, (r: any) => { r.snapshotId = 'snap_ZZ'; }, (r: any) => { r.signature = 'sig'; }, (r: any) => { r.application = 'other-app'; }, (r: any) => { r.environment = 'dev'; }, (r: any) => { delete r.environment; },
      (r: any) => { delete r.datasets[0].objects[0].dependsOn; }, (r: any) => { r.datasets[0].objects[0].dependsOn = [7]; }]) expect(verifySnapshotProvenance(mut(f))).toMatchObject({ ok: false, code: 'SNAPSHOT_MALFORMED' });
    for (const r of [[], 'x', 7, true]) expect(verifySnapshotProvenance(base({ record: r as any }))).toMatchObject({ ok: false, code: 'SNAPSHOT_MALFORMED' });
    expect(verifySnapshotProvenance(base({ record: null }))).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(verifySnapshotProvenance(base({ record: undefined }))).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    const proto = JSON.parse(JSON.stringify(C9_SNAPSHOT).replace('"schema"', '"__proto__":{"x":1},"schema"')); expect(verifySnapshotProvenance(base({ record: proto }))).toMatchObject({ ok: false });
  });
  it('the policy must be fully configured and sane: no signature requirement setting exists; a trusted fingerprint set, a valid key history and an environment are mandatory; the age is 1 minute to 90 days, default 24 h', () => {
    const ok = { trustedFingerprints: [FP], keyHistory: [c9HistoryEntry(C9_KEY)], environment: 'staging' };
    for (const policy of [undefined, null, {}, { ...ok, trustedFingerprints: [] }, { ...ok, trustedFingerprints: undefined }, { ...ok, trustedFingerprints: [5] }, { ...ok, keyHistory: [] }, { ...ok, keyHistory: undefined }, { ...ok, keyHistory: [{ keyId: 'x' }] }, { ...ok, environment: 'dev' }, { ...ok, environment: undefined },
      { ...ok, maxAgeMs: 0 }, { ...ok, maxAgeMs: 59_999 }, { ...ok, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS + 1 }, { ...ok, maxAgeMs: 1.5 * DAY + 0.5 }, { ...ok, maxAgeMs: Infinity }, { ...ok, maxAgeMs: '1000' }]) {
      expect(validateSnapshotPolicy(policy)).toBeNull(); expect(verifySnapshotProvenance(base({ policy: policy as any }))).toMatchObject({ ok: false, code: 'SNAPSHOT_POLICY_INVALID' });
    }
    expect(validateSnapshotPolicy(ok)).toMatchObject({ maxAgeMs: DAY }); expect(validateSnapshotPolicy({ ...ok, maxAgeMs: 60_000 })).not.toBeNull(); expect(validateSnapshotPolicy({ ...ok, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS })).not.toBeNull();
    expect(validateSnapshotPolicy({ ...ok, requireSignature: false })).not.toBeNull();   // an unknown legacy key cannot weaken anything: it is simply ignored, the signature is required regardless
    expect(verifySnapshotProvenance(base({ record: buildC9Snapshot({ sign: null }), policy: { ...C9_POLICY, requireSignature: false } as any, snapshotDigest: buildC9Snapshot({ sign: null }).digest }))).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_REQUIRED' });
  });
  it('the store port: not found, errors, forbidden and a throwing adapter are refusals (never "assume fine"); the lookup is by the tenant scope; an invalid policy never reaches the store', async () => {
    const store = new FakeSnapshotStore(); const args = { tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: C9_SNAPSHOT.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqsOf(C9_SNAPSHOT) };
    expect(await loadAndVerifySnapshot(store, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(store.gets).toEqual([{ scope: SCOPE_A, id: C9_SNAPSHOT_ID }]);
    store.putParts(SCOPE_A, buildC9Parts()); expect((await loadAndVerifySnapshot(store, args)).ok).toBe(true);
    for (const f of ['ERROR', 'FORBIDDEN', 'THROW'] as const) { store.failWith = f; expect(await loadAndVerifySnapshot(store, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' }); }
    store.failWith = null; const n = store.gets.length; expect(await loadAndVerifySnapshot(store, { ...args, policy: undefined as any })).toMatchObject({ code: 'SNAPSHOT_POLICY_INVALID' }); expect(store.gets).toHaveLength(n);
  });
  it('PAYLOADS: a digest-only record is not a backup. A missing, malformed, altered, person-data or foreign payload refuses; every required payload is fetched and re-hashed against the sealed per-object digest', async () => {
    const args = { tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: C9_SNAPSHOT.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqsOf(C9_SNAPSHOT) };
    const mk = () => { const s = new FakeSnapshotStore(); s.putParts(SCOPE_A, buildC9Parts()); return s; }; const key = `${SCOPE_A}|${C9_SNAPSHOT_ID}|${FIRST_REF}`;
    const good = mk(); expect((await loadAndVerifySnapshot(good, args)).ok).toBe(true); expect(good.payloadGets.sort()).toEqual(reqsOf(C9_SNAPSHOT).flatMap((d) => d.objects.map((o) => o.ref)).sort());
    const missing = mk(); missing.payloads.delete(key); expect(await loadAndVerifySnapshot(missing, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MISSING', detail: FIRST_REF });
    const digestOnly = mk(); digestOnly.payloads.clear(); expect(await loadAndVerifySnapshot(digestOnly, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MISSING' });
    const altered = mk(); altered.payloads.set(key, { ref: FIRST_REF, descriptor: { fieldId: 'customfield_99999' } }); expect(await loadAndVerifySnapshot(altered, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_DIGEST_MISMATCH', detail: FIRST_REF });
    const person = mk(); person.payloads.set(key, { ref: FIRST_REF, descriptor: { fieldId: 'customfield_10001', note: 'someone@example.com' } }); expect(await loadAndVerifySnapshot(person, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA', detail: 'PAYLOAD' });
    for (const bad of [{ ref: 'other', descriptor: {} }, { ref: FIRST_REF }, { ref: FIRST_REF, descriptor: {}, extra: 1 }, 'x', [1]]) { const m = mk(); m.payloads.set(key, bad); expect(await loadAndVerifySnapshot(m, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MALFORMED' }); }
    for (const f of ['ERROR', 'THROW'] as const) { const m = mk(); m.failPayloadWith = f; expect(await loadAndVerifySnapshot(m, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' }); }
    const swapped = mk(); swapped.payloads.set(key, { ref: FIRST_REF, descriptor: { fieldId: 'customfield_10001' } }); expect((await loadAndVerifySnapshot(swapped, args)).ok).toBe(true);   // control: the genuine descriptor
  });
});

describe('C9 wired to the verifier: the restore plan FAILS CLOSED without verified snapshot provenance', () => {
  const propose = (r: ReturnType<typeof makeRig>, context: unknown = C9_CONTEXT, who = A) => E.propose(r.deps, ctxOf(who), { items: fx.items, context, acknowledgeEffects: E.effectsHash });
  const refusedClean = (r: ReturnType<typeof makeRig>) => { expect(r.world.calls).toHaveLength(0); expect(r.store.rows.size).toBe(0); expect(r.audit.events).toHaveLength(0); };   // nothing read from Jira, nothing stored, nothing audited as a change
  const DEFAULT_PAYLOADS = buildC9Parts().payloads;
  const swap = (r: ReturnType<typeof makeRig>, x: unknown, payloads: Map<string, unknown> = DEFAULT_PAYLOADS) => { r.world.snapshots!.rows.clear(); const rec = (x as { record?: unknown }).record ?? x; r.world.snapshots!.put(SCOPE_A, C9_SNAPSHOT_ID, rec, payloads); };

  it('(a) missing snapshot: refused before any Jira read; so are an empty store, a store error and a throwing store', async () => {
    const r = makeRig(fx); r.world.snapshots!.rows.clear(); expect(await propose(r)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); refusedClean(r);
    for (const f of ['ERROR', 'FORBIDDEN', 'THROW'] as const) { const q = makeRig(fx); q.world.snapshots!.failWith = f; expect(await propose(q)).toMatchObject({ code: 'SNAPSHOT_STORE_UNAVAILABLE' }); refusedClean(q); }
    const unknownId = makeRig(fx); expect(await propose(unknownId, { snapshotId: 'snap_00000000deadbeef', snapshotDigest: C9_SNAPSHOT.digest })).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' }); refusedClean(unknownId);
  });
  it('(b) digest mismatch: the plan names another digest; the stored content was edited; a self-consistent replacement; every one refused before any Jira read', async () => {
    const r1 = makeRig(fx); expect(await propose(r1, { ...C9_CONTEXT, snapshotDigest: 'b'.repeat(64) })).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'NOT_THE_PLANNED_DIGEST' }); refusedClean(r1);
    const r2 = makeRig(fx); const t = clone(C9_SNAPSHOT) as any; t.datasets[0].objects[0].descriptorDigest = 'd'.repeat(64); swap(r2, t); expect(await propose(r2)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'STORED_CONTENT' }); refusedClean(r2);
    const r3 = makeRig(fx); swap(r3, buildC9Snapshot({ collectedAtUtc: '2026-12-10T07:00:00Z' })); expect(await propose(r3)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'NOT_THE_PLANNED_DIGEST' }); refusedClean(r3);
  });
  it('(c) cross-tenant: another installation\'s snapshot is invisible by scope, and a store that ignores the scope still cannot hand it over (payloads included)', async () => {
    const b = buildC9Parts({ tenantId: 'tenant-B' }); const r = makeRig(fx); r.world.snapshots!.rows.clear(); r.world.snapshots!.payloads.clear(); r.world.snapshots!.putParts(scopeDigestOf('tenant-B'), b);
    expect(await propose(r, contextOfSnapshot(b.record))).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' }); refusedClean(r);
    const leaky = makeRig(fx); leaky.world.snapshots!.rows.clear(); leaky.world.snapshots!.putParts(scopeDigestOf('tenant-B'), b); leaky.world.snapshots!.ignoreScope = true;
    expect(await propose(leaky, contextOfSnapshot(b.record))).toMatchObject({ code: 'SNAPSHOT_CROSS_TENANT' }); refusedClean(leaky);
    const sameId = makeRig(fx); swap(sameId, b.record); expect(await propose(sameId, C9_CONTEXT)).toMatchObject({ code: 'SNAPSHOT_CROSS_TENANT' });   // a tenant-B record placed under tenant-A's key
  });
  it('(d) PARTIAL, NOT_PERMITTED, UNKNOWN, DISABLED or unlisted coverage of a dataset the restore depends on is never treated as complete; an unrelated partial dataset does not block', async () => {
    for (const st of ['PARTIAL', 'NOT_PERMITTED', 'UNKNOWN', 'DISABLED'] as const) for (const ds of ['fields', 'permissionSchemes', 'projectRoleActors']) {
      const r = makeRig(fx); const s = buildC9Snapshot({ coverage: { [ds]: st } }); swap(r, s); expect(await propose(r, contextOfSnapshot(s))).toMatchObject({ code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: `${ds}:${st}` }); refusedClean(r);
    }
    const r = makeRig(fx); const s = redigest(C9_SNAPSHOT, (b) => { b.datasets = b.datasets.filter((d: any) => d.datasetId !== 'permissionSchemes'); }); swap(r, s); expect(await propose(r, contextOfSnapshot(s))).toMatchObject({ code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: 'permissionSchemes:NOT_LISTED' });
    const ok = makeRig(fx); const x = buildC9Snapshot({ extraDatasets: [{ datasetId: 'workflows', coverage: 'PARTIAL', objectCount: 4, objects: [] }] }); swap(ok, x); expect((await propose(ok, contextOfSnapshot(x))).ok).toBe(true);
    const lie = makeRig(fx); const l = redigest(C9_SNAPSHOT, (b) => { b.datasets[0].objectCount += 1; }); swap(lie, l); expect(await propose(lie, contextOfSnapshot(l))).toMatchObject({ code: 'SNAPSHOT_MALFORMED' });   // COMPLETE that counts more than it lists
  });
  it('(e) age: 24 h default, a snapshot beyond it refused, the limit is the installation\'s policy, older than 7 days requires the historical-recovery workflow whatever the policy, a future-dated one is refused, and a missing policy refuses everything', async () => {
    const old = buildC9Snapshot({ collectedAtUtc: iso(NOW - 8 * DAY) }); const r = makeRig(fx); swap(r, old); expect(await propose(r, contextOfSnapshot(old))).toMatchObject({ code: 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY' }); refusedClean(r);
    const big = makeRig(fx); big.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS }; swap(big, old); expect(await propose(big, contextOfSnapshot(old))).toMatchObject({ code: 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY' });   // raising the maximum age does not open the older-backup path
    const day = buildC9Snapshot({ collectedAtUtc: iso(NOW - 25 * HOUR) }); const d = makeRig(fx); swap(d, day); expect(await propose(d, contextOfSnapshot(day))).toMatchObject({ code: 'SNAPSHOT_TOO_OLD' });
    const d2 = makeRig(fx); d2.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: 2 * DAY }; swap(d2, day); expect((await propose(d2, contextOfSnapshot(day))).ok).toBe(true);
    const tight = makeRig(fx); tight.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: 3 * HOUR }; expect(await propose(tight)).toMatchObject({ code: 'SNAPSHOT_TOO_OLD' });   // the 4-hour-old fixture exceeds a 3-hour policy
    const fut = buildC9Snapshot({ collectedAtUtc: iso(NOW + HOUR) }); const f = makeRig(fx); swap(f, fut); expect(await propose(f, contextOfSnapshot(fut))).toMatchObject({ code: 'SNAPSHOT_FROM_FUTURE' });
    for (const bad of [undefined, {}, { maxAgeMs: Infinity, trustedFingerprints: [] }, { ...C9_POLICY, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS + 1 }, { maxAgeMs: DAY }]) { const p = makeRig(fx); p.world.port.snapshotPolicy = bad; expect(await propose(p)).toMatchObject({ code: 'SNAPSHOT_POLICY_INVALID' }); refusedClean(p); }
  });
  it('(f) a snapshot containing person data (an account id in a ref, the person-data flag, a person-named key) is refused and nothing is stored', async () => {
    for (const mutate of [(b: any) => { b.datasets[0].objects.push({ ref: 'C5_PERMISSION:grant:557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', descriptorDigest: 'c'.repeat(64), dependsOn: [] }); b.datasets[0].objectCount += 1; }, (b: any) => { b.containsPersonData = true; }]) {
      const r = makeRig(fx); const s = redigest(C9_SNAPSHOT, mutate); swap(r, s); expect(await propose(r, contextOfSnapshot(s))).toMatchObject({ code: 'SNAPSHOT_CONTAINS_PERSON_DATA' }); refusedClean(r);
    }
    const r = makeRig(fx); swap(r, { ...clone(C9_SNAPSHOT), emailAddress: 'x' }); expect(await propose(r)).toMatchObject({ code: 'SNAPSHOT_CONTAINS_PERSON_DATA' });
  });
  it('the plan binds the verified provenance (signer, standing, environment, coverage, collection time) and the restore items to the recorded descriptors: an unrecorded object or a changed descriptor is refused', async () => {
    const r = makeRig(fx); const p = await propose(r); expect(p.ok && p.view.context).toMatchObject({ digestVerifiedAgainstStore: true, snapshot: { objectsMatched: 3, provenance: 'SIGNED_TRUSTED', signature: 'VALID_TRUSTED_KEY', signerKeyId: C9_KEY.keyId, keyStanding: 'KEY_NOT_REVOKED', environment: 'staging', application: 'firsttry-evidence-for-jira', coverage: { fields: 'COMPLETE', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' } } });
    const noField = makeRig(fx); const dropped = buildC9Snapshot({ dropRef: 'C2_FIELD:field:customfield_10001' }); swap(noField, dropped); expect(await propose(noField, contextOfSnapshot(dropped))).toMatchObject({ code: 'SNAPSHOT_OBJECT_NOT_RECORDED', detail: 'C2_FIELD:field:customfield_10001' });
    const changed = makeRig(fx); const permRef = (p.ok ? p.view.items : []).find((i) => i.ref.startsWith('C5_PERMISSION:'))!.ref; const m = buildC9Snapshot({ mutateDescriptor: permRef }); swap(changed, m);
    expect(await propose(changed, contextOfSnapshot(m))).toMatchObject({ code: 'SNAPSHOT_DESCRIPTOR_MISMATCH', detail: permRef });
  });
  it('signature policy end to end: UNSIGNED is refused (no setting can allow it); a snapshot signed by the trusted key proceeds; an untrusted signer, a revoked key, a wrong-environment snapshot and a key outside the history are refused', async () => {
    const un = buildC9Snapshot({ sign: null }); const r = makeRig(fx); swap(r, un); expect(await propose(r, contextOfSnapshot(un))).toMatchObject({ code: 'SNAPSHOT_SIGNATURE_REQUIRED' }); refusedClean(r);
    const evil = buildC9Snapshot({ sign: { seedHex: C9_OTHER_SEED, generation: 1 } }); const bad = makeRig(fx); swap(bad, evil); expect(await propose(bad, contextOfSnapshot(evil))).toMatchObject({ code: 'SNAPSHOT_SIGNER_UNTRUSTED' });
    const rev = makeRig(fx); rev.world.port.snapshotPolicy = policyWith({ revokedAtUtc: '2026-12-10T05:00:00Z', revocationReason: 'compromise' }); expect(await propose(rev)).toMatchObject({ code: 'SNAPSHOT_KEY_REVOKED' }); refusedClean(rev);
    const env = makeRig(fx); env.world.port.snapshotPolicy = { ...C9_POLICY, environment: 'production' }; expect(await propose(env)).toMatchObject({ code: 'SNAPSHOT_ENVIRONMENT_MISMATCH' });
    const unk = makeRig(fx); unk.world.port.snapshotPolicy = { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_OTHER_KEY)] }; expect(await propose(unk)).toMatchObject({ code: 'SNAPSHOT_KEY_UNKNOWN' });
  });
  it('payloads end to end: a digest-only snapshot, a missing payload, an altered payload and an unreadable payload store each refuse at proposal before any Jira read', async () => {
    const dOnly = makeRig(fx); dOnly.world.snapshots!.payloads.clear(); expect(await propose(dOnly)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MISSING' }); refusedClean(dOnly);
    const alt = makeRig(fx); const k = `${SCOPE_A}|${C9_SNAPSHOT_ID}|${FIRST_REF}`; alt.world.snapshots!.payloads.set(k, { ref: FIRST_REF, descriptor: { fieldId: 'customfield_99999' } }); expect(await propose(alt)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_DIGEST_MISMATCH' }); refusedClean(alt);
    const dead = makeRig(fx); dead.world.snapshots!.failPayloadWith = 'THROW'; expect(await propose(dead)).toMatchObject({ code: 'SNAPSHOT_STORE_UNAVAILABLE' }); refusedClean(dead);
  });

  describe('verification is repeated at execution (dry run included): the snapshot may have been deleted, replaced, expired, re-attributed or lost its payload since approval', () => {
    it('deleted after approval: refused, nothing read from Jira or written, the dry run refuses too', async () => {
      const { r, view } = await approved(fx); r.world.snapshots!.rows.clear(); const before = r.world.calls.length;
      expect(await run(fx, r, view)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(await E.execute(r.deps, ctxOf(B), { changeId: view.changeId })).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' });
      expect(r.world.calls).toHaveLength(before); expect(r.world.writes()).toHaveLength(0); expect(r.audit.events.some((e) => e.outcome === 'DENIED')).toBe(true);
    });
    it('a payload deleted or altered after approval: refused before any Jira read or write', async () => {
      const a = await approved(fx); a.r.world.snapshots!.payloads.clear(); const n = a.r.world.calls.length; expect(await run(fx, a.r, a.view)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_MISSING' }); expect(a.r.world.calls).toHaveLength(n); expect(a.r.world.writes()).toHaveLength(0);
      const b = await approved(fx); b.r.world.snapshots!.payloads.set(`${SCOPE_A}|${C9_SNAPSHOT_ID}|${FIRST_REF}`, { ref: FIRST_REF, descriptor: { fieldId: 'customfield_00001' } }); expect(await run(fx, b.r, b.view)).toMatchObject({ code: 'SNAPSHOT_PAYLOAD_DIGEST_MISMATCH' }); expect(b.r.world.writes()).toHaveLength(0);
    });
    it('replaced by a self-consistent record or edited in place after approval: refused', async () => {
      const a = await approved(fx); swap(a.r, buildC9Snapshot({ collectedAtUtc: '2026-12-10T07:00:00Z' })); expect(await run(fx, a.r, a.view)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH' }); expect(a.r.world.writes()).toHaveLength(0);
      const b = await approved(fx); const t = clone(C9_SNAPSHOT) as any; t.datasets[2].objects[0].descriptorDigest = 'e'.repeat(64); swap(b.r, t); expect(await run(fx, b.r, b.view)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'STORED_CONTENT' }); expect(b.r.world.writes()).toHaveLength(0);
    });
    it('aged past the maximum between approval and execution: refused (the age is measured at execution, not only at proposal)', async () => {
      const { r, view } = await approved(fx); r.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: 5 * HOUR };   // the fixture is 4 h old at approval
      r.clock.t += 2 * HOUR;   // approval (4 h) still valid, snapshot now 6 h old
      expect(await run(fx, r, view)).toMatchObject({ code: 'SNAPSHOT_TOO_OLD' }); expect(r.world.writes()).toHaveLength(0);
    });
    it('the key is revoked (or leaves the trusted set) between approval and execution: refused; a different trusted signer of the same content changes the recorded provenance (CONTEXT_CHANGED); an unchanged snapshot still executes to COMPLETED', async () => {
      const a = await approved(fx); a.r.world.port.snapshotPolicy = policyWith({ revokedAtUtc: '2026-12-10T05:00:00Z', revocationReason: 'compromise' }); expect(await run(fx, a.r, a.view)).toMatchObject({ code: 'SNAPSHOT_KEY_REVOKED' }); expect(a.r.world.writes()).toHaveLength(0);
      const t = await approved(fx); t.r.world.port.snapshotPolicy = { ...C9_POLICY, trustedFingerprints: [OTHER_FP] }; expect(await run(fx, t.r, t.view)).toMatchObject({ code: 'SNAPSHOT_SIGNER_UNTRUSTED' }); expect(t.r.world.writes()).toHaveLength(0);
      const c = await approved(fx); const resigned = { ...clone(C9_SNAPSHOT), signature: signWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: SCOPE_A, contentDigest: C9_SNAPSHOT.digest }, C9_OTHER_SEED, 1) };
      swap(c.r, resigned); c.r.world.port.snapshotPolicy = { ...C9_POLICY, trustedFingerprints: [FP, OTHER_FP], keyHistory: [c9HistoryEntry(C9_KEY), c9HistoryEntry(C9_OTHER_KEY)] }; expect(await run(fx, c.r, c.view)).toMatchObject({ code: 'CONTEXT_CHANGED' }); expect(c.r.world.writes()).toHaveLength(0);
      const b = await approved(fx); const fin = (await run(fx, b.r, b.view)) as any; expect(fin.view.state).toBe('COMPLETED'); expect(b.r.world.writes()).toHaveLength(3);
    });
  });
});

describe('mutation checks: remove a verifier check or the wiring and the hostile suite must notice', () => {
  it('every check has hostile corpus cases and every corpus entry names a real check (no untested check, no stale case)', () => {
    expect(Object.keys(CORPUS).sort()).toEqual(SNAPSHOT_CHECKS.map((c) => c.id).sort()); expect(SNAPSHOT_CHECKS.map((c) => c.id)).toEqual(['PERSON_DATA', 'TENANT_BINDING', 'ENVIRONMENT_BINDING', 'DIGEST_CONTENT', 'DIGEST_AS_PLANNED', 'SNAPSHOT_ID', 'SIGNATURE', 'KEY_STANDING', 'MAX_AGE', 'NOT_FUTURE', 'COVERAGE_COMPLETE', 'OBJECT_RECORDED', 'DESCRIPTOR_MATCH', 'DEPENDENCIES_RECORDED']);
  });
  it('the unmutated verifier refuses every corpus case with its code (control)', () => { for (const cases of Object.values(CORPUS)) for (const c of cases) expect(matches(c, verifySnapshotProvenance(c.input()))).toBe(true); });
  for (const [check, cases] of Object.entries(CORPUS)) {
    it(`MUTANT without ${check}: the corpus is no longer refused as before (the mutant is killed), and for at least one case it is ACCEPTED`, () => {
      const mutant = buildSnapshotVerifier(SNAPSHOT_CHECKS.filter((c) => c.id !== check)); let accepted = 0;
      for (const c of cases) { const v = mutant(c.input()); expect(matches(c, v), `${check} / ${c.name} is still refused as before: the check is redundant or untested`).toBe(false); if (v.ok) accepted += 1; }
      // OBJECT_RECORDED is shadowed by DESCRIPTOR_MATCH (an unrecorded object also fails the descriptor lookup) and SIGNATURE by KEY_STANDING (an unverified signer has no standing): those mutants are refused with another code, never accepted (defence in depth); every other mutant must let a hostile snapshot through.
      if (check !== 'OBJECT_RECORDED' && check !== 'SIGNATURE') expect(accepted).toBeGreaterThan(0);
    });
  }
  it('MUTANT of the wiring: the same engine without the snapshot hook accepts a restore with no snapshot at all (so the hook, not luck, is what refuses)', async () => {
    const mutantEngine = createGovernedEngine({ ...configRestoreSpec, verifyContext: undefined }); const r = makeRig(fx); r.world.snapshots!.rows.clear();
    const m = await mutantEngine.propose(r.deps, ctxOf(A), { items: fx.items, context: C9_CONTEXT, acknowledgeEffects: mutantEngine.effectsHash }); expect(m.ok).toBe(true);   // the mutant is accepted ...
    const r2 = makeRig(fx); r2.world.snapshots!.rows.clear(); expect(await E.propose(r2.deps, ctxOf(A), { items: fx.items, context: C9_CONTEXT, acknowledgeEffects: E.effectsHash })).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' });   // ... the real one refuses
    expect(typeof configRestoreSpec.verifyContext).toBe('function');
  });
  it('MUTANT of the payload step: a loader that skips payload verification accepts a digest-only snapshot (so payload verification, not luck, is what refuses)', async () => {
    const store = new FakeSnapshotStore(); store.put(SCOPE_A, C9_SNAPSHOT_ID, C9_SNAPSHOT); const args = { tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: C9_SNAPSHOT.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqsOf(C9_SNAPSHOT) };
    const h = await store.get(SCOPE_A, C9_SNAPSHOT_ID); expect(verifySnapshotProvenance({ ...args, record: (h as { value: unknown }).value }).ok).toBe(true);   // header alone verifies ...
    expect(await loadAndVerifySnapshot(store, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_PAYLOAD_MISSING' });   // ... the loader still refuses
  });
  it('MUTANT of the policy: a port without snapshotPolicy cannot be made to pass by omission (fail closed), and the verifier used by C9 is the production one', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/configRestore.ts'), 'utf8');
    expect(src).toMatch(/loadAndVerifySnapshot/); expect(src).not.toMatch(/buildSnapshotVerifier|SNAPSHOT_CHECKS/);
    const snap = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/snapshotProvenance.ts'), 'utf8'); expect(snap).toMatch(/export const verifySnapshotProvenance = buildSnapshotVerifier\(SNAPSHOT_CHECKS\)/); expect(snap).toMatch(/loadAndVerifySnapshot[\s\S]*verifySnapshotProvenance\(/); expect(snap).toMatch(/verifyPayloads\(store/);
  });
});

describe('reachability and scope: domain layer only, default OFF, no scope change', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it('only the writes folder, the (flag-gated) durable-store adapter and the single flag-gated config-snapshots resolver module reference the snapshot module; the manifest keeps its three scopes; C9 scopes stay BLOCKED_BY_PERMISSION_DECISION; flag default OFF', () => {
    const root = join(__dirname, '../../../../src'); const offenders = walk(root).filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && !p.includes('/domain/enterprise/writes/') && !p.endsWith('/infra/enterprise/configSnapshotStore.ts') && !p.endsWith('/infra/enterprise/importedSourceStore.ts') && !p.endsWith('/resolvers/enterprise/modules/configSnapshots.ts') && !p.endsWith('/resolvers/enterprise/modules/opsBackup.ts') && !p.endsWith('/infra/enterprise/snapshotSignerProvider.ts') && /snapshotProvenance/.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
    const manifest = readFileSync(join(__dirname, '../../../../manifest.yml'), 'utf8'); const scopes = manifest.slice(manifest.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim());
    expect(scopes).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']); expect(configRestoreSpec.scopes.status).toBe('BLOCKED_BY_PERMISSION_DECISION'); expect(configRestoreSpec.flag).toBe('ENTERPRISE_WRITE_CONFIG_RESTORE');
  });
});
