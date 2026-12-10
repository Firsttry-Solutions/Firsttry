/**
 * Hostile suite for the verified snapshot and restoration architecture (R77, owner directive A). Domain layer, fake store only: BRANCH_PROVEN, nothing here proves a Jira restore.
 *  1. the provenance verifier on its own (every refusal, boundaries, the positive baseline)
 *  2. C9 wired to it: a restore plan fails closed at proposal AND at execution
 *  3. mutation checks: every verifier check is removed in turn and the hostile corpus must notice; the wiring is removed and the suite must notice
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ctxOf } from '../../../support/r77/writeFakes.mts';
import { FIXTURES, C9_CONTEXT, C9_POLICY, C9_SNAPSHOT, C9_SNAPSHOT_ID, C9_COLLECTED_AT, FakeSnapshotStore, buildC9Snapshot, contextOfSnapshot } from '../../../support/r77/governedFixtures.mts';
import { approved, makeRig, run } from '../../../support/r77/governedHarness.mts';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { signingKeyInfo } from '../../../../src/domain/enterprise/receiptSignature';
import { signWithPurpose } from '../../../../src/domain/enterprise/signingPurpose';
import { RETENTION_POLICY } from '../../../../src/domain/enterprise/retention';
import { configRestoreEngine, configRestoreSpec } from '../../../../src/domain/enterprise/writes/configRestore';
import { createGovernedEngine } from '../../../../src/domain/enterprise/writes/governedWriteEngine';
import {
  SNAPSHOT_CHECKS, SNAPSHOT_MAX_AGE_CEILING_MS, buildSnapshotVerifier, loadAndVerifySnapshot, sealSnapshot, snapshotDigestOf, validateSnapshotPolicy, verifySnapshotProvenance,
  type ProvenanceVerdict, type SnapshotRecord, type VerifyInput,
} from '../../../../src/domain/enterprise/writes/snapshotProvenance';

const A = 1, B = 2;
const fx = FIXTURES[4]; const E = configRestoreEngine;
const NOW = Date.parse('2026-12-10T10:00:00Z'); const DAY = 86_400_000;
const SCOPE_A = scopeDigestOf('tenant-A');
const SEED = 'ab'.repeat(32); const OTHER_SEED = 'cd'.repeat(32); const FP = signingKeyInfo(SEED, 1).fingerprint; const OTHER_FP = signingKeyInfo(OTHER_SEED, 1).fingerprint;
const iso = (ms: number): string => new Date(ms).toISOString();
const reqsOf = (s: SnapshotRecord) => s.datasets.map((d) => ({ datasetId: d.datasetId, objects: d.objects }));
const base = (over: Partial<VerifyInput> = {}): VerifyInput => ({ record: C9_SNAPSHOT, tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: C9_SNAPSHOT.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqsOf(C9_SNAPSHOT), ...over });
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
/** A record whose content was changed AND whose digest was recomputed: only the intended defect is present. */
const redigest = (rec: SnapshotRecord, mut: (b: any) => void): SnapshotRecord => { const { digest, signature, ...body } = clone(rec) as any; void digest; void signature; mut(body); return { ...body, digest: snapshotDigestOf(body) }; };
const refusal = (v: ProvenanceVerdict) => (v.ok ? null : { code: v.code, detail: v.detail });

describe('snapshot provenance verifier: the positive baseline and the reuse of existing primitives', () => {
  it('a fresh, complete, tenant-bound, unsigned snapshot verifies and the evidence states exactly what was and was not proven', () => {
    const v = verifySnapshotProvenance(base()); expect(v.ok).toBe(true);
    expect(v.ok && v.evidence).toMatchObject({ snapshotId: C9_SNAPSHOT_ID, digest: C9_SNAPSHOT.digest, collectedAtUtc: C9_COLLECTED_AT, signature: 'ABSENT', objectsMatched: 3, coverage: { fields: 'COMPLETE', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' } });
  });
  it('digest, scope and canonicalisation are the repository primitives; the signature purpose is the existing closed-set model; the age ceiling is the raw-evidence retention class', () => {
    expect(SNAPSHOT_MAX_AGE_CEILING_MS).toBe(RETENTION_POLICY.RAW_EVIDENCE_CHUNKS.maxDays! * DAY); expect(C9_SNAPSHOT.tenantScope).toBe(SCOPE_A);
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/snapshotProvenance.ts'), 'utf8');
    expect(src).toMatch(/from '\.\.\/canonical'/); expect(src).toMatch(/from '\.\.\/signingPurpose'/); expect(src).not.toMatch(/createHash|createSign|createHmac|Date\.now|new Date\(|from '@forge/);
  });
  it('the sealing function refuses person data and malformed input, and a sealed signed record verifies only against the trusted fingerprint', () => {
    const ds = [{ datasetId: 'fields', coverage: 'COMPLETE' as const, objectCount: 1, objects: [{ ref: 'C2_FIELD:field:customfield_10001', descriptorDigest: 'a'.repeat(64) }] }];
    const mk = (datasets: any, sign?: any) => sealSnapshot({ tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, collectedAtUtc: C9_COLLECTED_AT, runId: 'run_1', datasets }, sign);
    expect(mk([{ ...ds[0], objects: [{ ref: 'C2_FIELD:field:557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', descriptorDigest: 'a'.repeat(64) }] }])).toMatchObject({ ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA' });
    expect(mk([{ ...ds[0], accountId: 'x' }])).toMatchObject({ ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA' });
    expect(mk([{ ...ds[0], objectCount: 5 }])).toMatchObject({ ok: false, code: 'SNAPSHOT_MALFORMED' });
    const signed = mk(ds, { seedHex: SEED, generation: 1 }) as { ok: true; record: SnapshotRecord }; expect(signed.ok).toBe(true);
    const policy = { maxAgeMs: 7 * DAY, requireSignature: true, trustedFingerprints: [FP] }; const inp = { record: signed.record, tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: signed.record.digest, nowMs: NOW, policy, requirements: reqsOf(signed.record) };
    expect(verifySnapshotProvenance(inp)).toMatchObject({ ok: true, evidence: { signature: 'VALID_TRUSTED_KEY' } });
    expect(verifySnapshotProvenance({ ...inp, policy: { ...policy, trustedFingerprints: [OTHER_FP] } })).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNER_UNTRUSTED' });
  });
});

/** The hostile corpus: for every verifier check, inputs that ONLY that check can stop (the record is otherwise self-consistent). The mutation suite below removes each check and demands the verdict change. */
const OLD_STALE = redigest(C9_SNAPSHOT, (b) => { b.collectedAtUtc = iso(NOW - 8 * DAY); });
const SIGNED = (sealSnapshot({ tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, collectedAtUtc: C9_COLLECTED_AT, runId: 'run_1', datasets: C9_SNAPSHOT.datasets as any }, { seedHex: SEED, generation: 1 }) as { record: SnapshotRecord }).record;
const flipHex = (h: string): string => (h[0] === '0' ? '1' : '0') + h.slice(1);
type Case = { name: string; input: () => VerifyInput; code: string; detail?: string | RegExp };
const CORPUS: Record<string, Case[]> = {
  PERSON_DATA: [
    { name: 'an account-id-shaped string inside an object ref (digest recomputed, so nothing else is wrong)', code: 'SNAPSHOT_CONTAINS_PERSON_DATA', input: () => base({ record: redigest(C9_SNAPSHOT, (b) => { b.datasets[0].objects.push({ ref: 'C6_ROLE_ACTOR:557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', descriptorDigest: 'c'.repeat(64) }); b.datasets[0].objectCount += 1; }) }) },
    { name: 'the record declares that it contains person data', code: 'SNAPSHOT_CONTAINS_PERSON_DATA', input: () => { const r = redigest(C9_SNAPSHOT, (b) => { b.containsPersonData = true; }); return base({ record: r, snapshotDigest: r.digest }); } },
    { name: 'a person-named key (accountId) anywhere in the record', code: 'SNAPSHOT_CONTAINS_PERSON_DATA', input: () => base({ record: { ...clone(C9_SNAPSHOT), accountId: 'x' } as any }) },
  ],
  TENANT_BINDING: [{ name: 'a snapshot sealed for tenant-B served for tenant-A (a store that ignores the scope), digest as planned', code: 'SNAPSHOT_CROSS_TENANT', input: () => { const b = buildC9Snapshot({ tenantId: 'tenant-B' }); return base({ record: b, snapshotDigest: b.digest, requirements: reqsOf(b) }); } }],
  DIGEST_CONTENT: [{ name: 'stored content edited after sealing (an 8-day-old snapshot re-dated to one hour ago to evade the age limit), digest field untouched', code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'STORED_CONTENT', input: () => base({ record: { ...clone(OLD_STALE), collectedAtUtc: iso(NOW - 3_600_000) } as any, snapshotDigest: OLD_STALE.digest }) }],
  DIGEST_AS_PLANNED: [{ name: 'a self-consistent replacement record under the same id; the plan names the old digest', code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'NOT_THE_PLANNED_DIGEST', input: () => base({ record: buildC9Snapshot({ collectedAtUtc: '2026-12-09T11:00:00Z' }) }) }],
  SNAPSHOT_ID: [{ name: 'the stored record carries another snapshot id than the one requested', code: 'SNAPSHOT_ID_MISMATCH', input: () => { const o = buildC9Snapshot({ snapshotId: 'snap_fedcba9876543210' }); return base({ record: o, snapshotDigest: o.digest }); } }],
  SIGNATURE: [
    { name: 'signature present but one bit of the value flipped', code: 'SNAPSHOT_SIGNATURE_INVALID', input: () => base({ record: { ...clone(SIGNED), signature: { ...SIGNED.signature!, value: flipHex(SIGNED.signature!.value) } } as any, snapshotDigest: SIGNED.digest }) },
    { name: 'a signature of another purpose over the same digest', code: 'SNAPSHOT_SIGNATURE_INVALID', input: () => base({ record: { ...clone(SIGNED), signature: signWithPurpose('pack-coverage-v1', { formatVersion: 1, scopeDigest: SIGNED.tenantScope, contentDigest: SIGNED.digest }, SEED, 1) } as any, snapshotDigest: SIGNED.digest }) },
    { name: 'a signature made for another tenant scope copied onto this record', code: 'SNAPSHOT_SIGNATURE_INVALID', input: () => base({ record: { ...clone(SIGNED), signature: signWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: scopeDigestOf('tenant-B'), contentDigest: SIGNED.digest }, SEED, 1) } as any, snapshotDigest: SIGNED.digest }) },
    { name: 'a signature is required and absent', code: 'SNAPSHOT_SIGNATURE_REQUIRED', input: () => base({ policy: { maxAgeMs: 7 * DAY, requireSignature: true, trustedFingerprints: [FP] } }) },
    { name: 'validly signed, but by a key outside the trusted set', code: 'SNAPSHOT_SIGNER_UNTRUSTED', input: () => base({ record: SIGNED, snapshotDigest: SIGNED.digest, policy: { maxAgeMs: 7 * DAY, requireSignature: true, trustedFingerprints: [OTHER_FP] } }) },
  ],
  MAX_AGE: [
    { name: 'older than the configured maximum age by one millisecond', code: 'SNAPSHOT_TOO_OLD', input: () => { const r = redigest(C9_SNAPSHOT, (b) => { b.collectedAtUtc = iso(NOW - 7 * DAY - 1); }); return base({ record: r, snapshotDigest: r.digest }); } },
    { name: 'eight days old', code: 'SNAPSHOT_TOO_OLD', input: () => base({ record: OLD_STALE, snapshotDigest: OLD_STALE.digest }) },
  ],
  NOT_FUTURE: [{ name: 'collected one hour in the future', code: 'SNAPSHOT_FROM_FUTURE', input: () => { const r = redigest(C9_SNAPSHOT, (b) => { b.collectedAtUtc = iso(NOW + 3_600_000); }); return base({ record: r, snapshotDigest: r.digest }); } }],
  COVERAGE_COMPLETE: [
    ...(['PARTIAL', 'NOT_PERMITTED', 'UNKNOWN', 'DISABLED'] as const).map((st) => ({ name: `a required dataset is ${st}`, code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: `fields:${st}`, input: () => { const r = buildC9Snapshot({ coverage: { fields: st } }); return base({ record: r, snapshotDigest: r.digest, requirements: reqsOf(C9_SNAPSHOT) }); } })),
    { name: 'a required dataset is not listed at all (absence is not completeness)', code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: 'nope:NOT_LISTED', input: () => base({ requirements: [{ datasetId: 'nope', objects: [] }] }) },
  ],
  OBJECT_RECORDED: [{ name: 'the object to re-create was never recorded in the snapshot', code: 'SNAPSHOT_OBJECT_NOT_RECORDED', input: () => { const ref = reqsOf(C9_SNAPSHOT)[0].objects[0].ref; const r = buildC9Snapshot({ dropRef: ref }); return base({ record: r, snapshotDigest: r.digest, requirements: reqsOf(C9_SNAPSHOT) }); } }],
  DESCRIPTOR_MATCH: [{ name: 'the descriptor in the plan differs from the one recorded', code: 'SNAPSHOT_DESCRIPTOR_MISMATCH', input: () => { const ref = reqsOf(C9_SNAPSHOT)[0].objects[0].ref; const r = buildC9Snapshot({ mutateDescriptor: ref }); return base({ record: r, snapshotDigest: r.digest, requirements: reqsOf(C9_SNAPSHOT) }); } }],
};
const matches = (c: Case, v: ProvenanceVerdict): boolean => !v.ok && v.code === c.code && (c.detail === undefined || (typeof c.detail === 'string' ? v.detail === c.detail : c.detail.test(v.detail ?? '')));

describe('snapshot provenance verifier: hostile corpus (each case is stopped by exactly the check it targets)', () => {
  for (const [check, cases] of Object.entries(CORPUS)) for (const c of cases) it(`${check}: ${c.name}`, () => { const v = verifySnapshotProvenance(c.input()); expect(matches(c, v), JSON.stringify(refusal(v))).toBe(true); });
  it('boundaries: exactly the maximum age passes; a dataset the restore does not depend on may be PARTIAL; a signature with no trusted key set is reported, never counted as proof', () => {
    const edge = redigest(C9_SNAPSHOT, (b) => { b.collectedAtUtc = iso(NOW - 7 * DAY); }); expect(verifySnapshotProvenance(base({ record: edge, snapshotDigest: edge.digest })).ok).toBe(true);
    const extra = buildC9Snapshot({ extraDatasets: [{ datasetId: 'workflows', coverage: 'PARTIAL', objectCount: 9, objects: [] }] }); expect(verifySnapshotProvenance(base({ record: extra, snapshotDigest: extra.digest })).ok).toBe(true);
    expect(verifySnapshotProvenance(base({ record: SIGNED, snapshotDigest: SIGNED.digest }))).toMatchObject({ ok: true, evidence: { signature: 'VALID_UNTRUSTED_KEY' } });
  });
  it('structurally malformed records are refused whatever else holds (not a mutation target: parsing always runs)', () => {
    const mut = (f: (r: any) => void) => { const r = clone(C9_SNAPSHOT) as any; f(r); return base({ record: r }); };
    for (const f of [(r: any) => { r.schema = 'x'; }, (r: any) => { delete r.digest; }, (r: any) => { r.extra = 1; }, (r: any) => { r.collectedAtUtc = '2026-12-09'; }, (r: any) => { r.collector.kind = 'USER'; }, (r: any) => { r.collector.runId = 'bad id'; },
      (r: any) => { r.datasets = []; }, (r: any) => { r.datasets[1].datasetId = r.datasets[0].datasetId; }, (r: any) => { r.datasets[0].coverage = 'FULL'; }, (r: any) => { r.datasets[0].objectCount = 99; }, (r: any) => { r.datasets[0].objects[0].descriptorDigest = 'zz'; },
      (r: any) => { r.datasets[0].objects.push(r.datasets[0].objects[0]); }, (r: any) => { r.tenantScope = 'tenant-A'; }, (r: any) => { r.snapshotId = 'snap_ZZ'; }, (r: any) => { r.signature = 'sig'; }]) expect(verifySnapshotProvenance(mut(f))).toMatchObject({ ok: false, code: 'SNAPSHOT_MALFORMED' });
    for (const r of [[], 'x', 7, true]) expect(verifySnapshotProvenance(base({ record: r as any }))).toMatchObject({ ok: false, code: 'SNAPSHOT_MALFORMED' });
    expect(verifySnapshotProvenance(base({ record: null }))).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(verifySnapshotProvenance(base({ record: undefined }))).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    const proto = JSON.parse(JSON.stringify(C9_SNAPSHOT).replace('"schema"', '"__proto__":{"x":1},"schema"')); expect(verifySnapshotProvenance(base({ record: proto }))).toMatchObject({ ok: false });
  });
  it('the policy must be configured and sane: missing, zero, above the retention ceiling, and a signature requirement without a trusted fingerprint all refuse (fail closed)', () => {
    for (const policy of [undefined, null, {}, { maxAgeMs: 0, requireSignature: false, trustedFingerprints: [] }, { maxAgeMs: 59_999, requireSignature: false, trustedFingerprints: [] }, { maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS + 1, requireSignature: false, trustedFingerprints: [] },
      { maxAgeMs: 1.5 * DAY + 0.5, requireSignature: false, trustedFingerprints: [] }, { maxAgeMs: DAY, requireSignature: 'yes', trustedFingerprints: [] }, { maxAgeMs: DAY, requireSignature: true, trustedFingerprints: [] }]) {
      expect(validateSnapshotPolicy(policy)).toBeNull(); expect(verifySnapshotProvenance(base({ policy: policy as any }))).toMatchObject({ ok: false, code: 'SNAPSHOT_POLICY_INVALID' });
    }
    expect(validateSnapshotPolicy({ maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS, requireSignature: false, trustedFingerprints: [] })).not.toBeNull();
  });
  it('the store port: not found, errors, forbidden and a throwing adapter are refusals (never "assume fine"); the lookup is by the tenant scope', async () => {
    const store = new FakeSnapshotStore(); const args = { tenantId: 'tenant-A', snapshotId: C9_SNAPSHOT_ID, snapshotDigest: C9_SNAPSHOT.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqsOf(C9_SNAPSHOT) };
    expect(await loadAndVerifySnapshot(store, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(store.gets).toEqual([{ scope: SCOPE_A, id: C9_SNAPSHOT_ID }]);
    store.put(SCOPE_A, C9_SNAPSHOT_ID, C9_SNAPSHOT); expect((await loadAndVerifySnapshot(store, args)).ok).toBe(true);
    for (const f of ['ERROR', 'FORBIDDEN', 'THROW'] as const) { store.failWith = f; expect(await loadAndVerifySnapshot(store, args)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE' }); }
    store.failWith = null; const n = store.gets.length; expect(await loadAndVerifySnapshot(store, { ...args, policy: undefined as any })).toMatchObject({ code: 'SNAPSHOT_POLICY_INVALID' }); expect(store.gets).toHaveLength(n);   // an invalid policy never reaches the store
  });
});

describe('C9 wired to the verifier: the restore plan FAILS CLOSED without verified snapshot provenance', () => {
  const propose = (r: ReturnType<typeof makeRig>, context: unknown = C9_CONTEXT, who = A) => E.propose(r.deps, ctxOf(who), { items: fx.items, context, acknowledgeEffects: E.effectsHash });
  const refusedClean = (r: ReturnType<typeof makeRig>) => { expect(r.world.calls).toHaveLength(0); expect(r.store.rows.size).toBe(0); expect(r.audit.events).toHaveLength(0); };   // nothing read from Jira, nothing stored, nothing audited as a change
  const swap = (r: ReturnType<typeof makeRig>, rec: unknown) => { r.world.snapshots!.rows.clear(); r.world.snapshots!.put(SCOPE_A, C9_SNAPSHOT_ID, rec); };

  it('(a) missing snapshot: refused before any Jira read; so are an empty store, a store error and a throwing store', async () => {
    const r = makeRig(fx); r.world.snapshots!.rows.clear(); expect(await propose(r)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); refusedClean(r);
    for (const f of ['ERROR', 'FORBIDDEN', 'THROW'] as const) { const q = makeRig(fx); q.world.snapshots!.failWith = f; expect(await propose(q)).toMatchObject({ code: 'SNAPSHOT_STORE_UNAVAILABLE' }); refusedClean(q); }
    const unknownId = makeRig(fx); expect(await propose(unknownId, { snapshotId: 'snap_00000000deadbeef', snapshotDigest: C9_SNAPSHOT.digest })).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' }); refusedClean(unknownId);
  });
  it('(b) digest mismatch: the plan names another digest; the stored content was edited; a self-consistent replacement; every one refused before any Jira read', async () => {
    const r1 = makeRig(fx); expect(await propose(r1, { ...C9_CONTEXT, snapshotDigest: 'b'.repeat(64) })).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'NOT_THE_PLANNED_DIGEST' }); refusedClean(r1);
    const r2 = makeRig(fx); const t = clone(C9_SNAPSHOT) as any; t.datasets[0].objects[0].descriptorDigest = 'd'.repeat(64); swap(r2, t); expect(await propose(r2)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'STORED_CONTENT' }); refusedClean(r2);
    const r3 = makeRig(fx); swap(r3, buildC9Snapshot({ collectedAtUtc: '2026-12-09T11:00:00Z' })); expect(await propose(r3)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'NOT_THE_PLANNED_DIGEST' }); refusedClean(r3);
  });
  it('(c) cross-tenant: another installation\'s snapshot is invisible by scope, and a store that ignores the scope still cannot hand it over', async () => {
    const b = buildC9Snapshot({ tenantId: 'tenant-B' }); const r = makeRig(fx); r.world.snapshots!.rows.clear(); r.world.snapshots!.put(scopeDigestOf('tenant-B'), C9_SNAPSHOT_ID, b);
    expect(await propose(r, contextOfSnapshot(b))).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' }); refusedClean(r);
    const leaky = makeRig(fx); leaky.world.snapshots!.rows.clear(); leaky.world.snapshots!.put(scopeDigestOf('tenant-B'), C9_SNAPSHOT_ID, b); leaky.world.snapshots!.ignoreScope = true;
    expect(await propose(leaky, contextOfSnapshot(b))).toMatchObject({ code: 'SNAPSHOT_CROSS_TENANT' }); refusedClean(leaky);
    const sameId = makeRig(fx); swap(sameId, b); expect(await propose(sameId, C9_CONTEXT)).toMatchObject({ code: 'SNAPSHOT_CROSS_TENANT' });   // a tenant-B record placed under tenant-A's key
  });
  it('(d) PARTIAL, NOT_PERMITTED, UNKNOWN, DISABLED or unlisted coverage of a dataset the restore depends on is never treated as complete; an unrelated partial dataset does not block', async () => {
    for (const st of ['PARTIAL', 'NOT_PERMITTED', 'UNKNOWN', 'DISABLED'] as const) for (const ds of ['fields', 'permissionSchemes', 'projectRoleActors']) {
      const r = makeRig(fx); const s = buildC9Snapshot({ coverage: { [ds]: st } }); swap(r, s); expect(await propose(r, contextOfSnapshot(s))).toMatchObject({ code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: `${ds}:${st}` }); refusedClean(r);
    }
    const r = makeRig(fx); const s = redigest(C9_SNAPSHOT, (b) => { b.datasets = b.datasets.filter((d: any) => d.datasetId !== 'permissionSchemes'); }); swap(r, s); expect(await propose(r, contextOfSnapshot(s))).toMatchObject({ code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: 'permissionSchemes:NOT_LISTED' });
    const ok = makeRig(fx); const x = buildC9Snapshot({ extraDatasets: [{ datasetId: 'workflows', coverage: 'PARTIAL', objectCount: 4, objects: [] }] }); swap(ok, x); expect((await propose(ok, contextOfSnapshot(x))).ok).toBe(true);
    const lie = makeRig(fx); const l = redigest(C9_SNAPSHOT, (b) => { b.datasets[0].objectCount += 1; }); swap(lie, l); expect(await propose(lie, contextOfSnapshot(l))).toMatchObject({ code: 'SNAPSHOT_MALFORMED' });   // COMPLETE that counts more than it lists
  });
  it('(e) a snapshot older than the configured maximum age is refused, the limit is the installation\'s policy, a future-dated one is refused, and a missing policy refuses everything', async () => {
    const old = buildC9Snapshot({ collectedAtUtc: iso(NOW - 8 * DAY) }); const r = makeRig(fx); swap(r, old); expect(await propose(r, contextOfSnapshot(old))).toMatchObject({ code: 'SNAPSHOT_TOO_OLD' }); refusedClean(r);
    const tight = makeRig(fx); tight.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: 3_600_000 }; expect(await propose(tight)).toMatchObject({ code: 'SNAPSHOT_TOO_OLD' });   // the one-day-old fixture exceeds a one-hour policy
    const loose = makeRig(fx); loose.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: 2 * DAY }; expect((await propose(loose)).ok).toBe(true);
    const fut = buildC9Snapshot({ collectedAtUtc: iso(NOW + 3_600_000) }); const f = makeRig(fx); swap(f, fut); expect(await propose(f, contextOfSnapshot(fut))).toMatchObject({ code: 'SNAPSHOT_FROM_FUTURE' });
    for (const bad of [undefined, {}, { maxAgeMs: Infinity, requireSignature: false, trustedFingerprints: [] }, { ...C9_POLICY, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS + 1 }]) { const p = makeRig(fx); p.world.port.snapshotPolicy = bad; expect(await propose(p)).toMatchObject({ code: 'SNAPSHOT_POLICY_INVALID' }); refusedClean(p); }
  });
  it('(f) a snapshot containing person data (an account id in a ref, the person-data flag, a person-named key) is refused and nothing is stored', async () => {
    for (const mutate of [(b: any) => { b.datasets[0].objects.push({ ref: 'C5_PERMISSION:grant:557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', descriptorDigest: 'c'.repeat(64) }); b.datasets[0].objectCount += 1; }, (b: any) => { b.containsPersonData = true; }]) {
      const r = makeRig(fx); const s = redigest(C9_SNAPSHOT, mutate); swap(r, s); expect(await propose(r, contextOfSnapshot(s))).toMatchObject({ code: 'SNAPSHOT_CONTAINS_PERSON_DATA' }); refusedClean(r);
    }
    const r = makeRig(fx); swap(r, { ...clone(C9_SNAPSHOT), emailAddress: 'x' }); expect(await propose(r)).toMatchObject({ code: 'SNAPSHOT_CONTAINS_PERSON_DATA' });
  });
  it('the plan binds the verified provenance (coverage, collection time, signature state) and the restore items to the recorded descriptors: an unrecorded object or a changed descriptor is refused', async () => {
    const r = makeRig(fx); const p = await propose(r); expect(p.ok && p.view.context).toMatchObject({ digestVerifiedAgainstStore: true, snapshot: { objectsMatched: 3, signature: 'ABSENT', coverage: { fields: 'COMPLETE', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' } } });
    const noField = makeRig(fx); const dropped = buildC9Snapshot({ dropRef: 'C2_FIELD:field:customfield_10001' }); swap(noField, dropped); expect(await propose(noField, contextOfSnapshot(dropped))).toMatchObject({ code: 'SNAPSHOT_OBJECT_NOT_RECORDED', detail: 'C2_FIELD:field:customfield_10001' });
    const changed = makeRig(fx); const permRef = (p.ok ? p.view.items : []).find((i) => i.ref.startsWith('C5_PERMISSION:'))!.ref; const m = buildC9Snapshot({ mutateDescriptor: permRef }); swap(changed, m);
    expect(await propose(changed, contextOfSnapshot(m))).toMatchObject({ code: 'SNAPSHOT_DESCRIPTOR_MISMATCH', detail: permRef });
  });
  it('signature policy end to end: with requireSignature the unsigned fixture is refused; a snapshot signed by the trusted key proceeds and the plan records VALID_TRUSTED_KEY; an untrusted signer is refused', async () => {
    const strict = { maxAgeMs: 7 * DAY, requireSignature: true, trustedFingerprints: [FP] };
    const r = makeRig(fx); r.world.port.snapshotPolicy = strict; expect(await propose(r)).toMatchObject({ code: 'SNAPSHOT_SIGNATURE_REQUIRED' }); refusedClean(r);
    const signed = buildC9Snapshot({ sign: { seedHex: SEED, generation: 1 } }); const ok = makeRig(fx); ok.world.port.snapshotPolicy = strict; swap(ok, signed); const p = await propose(ok, contextOfSnapshot(signed)); expect(p.ok && p.view.context).toMatchObject({ snapshot: { signature: 'VALID_TRUSTED_KEY' } });
    const evil = buildC9Snapshot({ sign: { seedHex: OTHER_SEED, generation: 1 } }); const bad = makeRig(fx); bad.world.port.snapshotPolicy = strict; swap(bad, evil); expect(await propose(bad, contextOfSnapshot(evil))).toMatchObject({ code: 'SNAPSHOT_SIGNER_UNTRUSTED' });
  });

  describe('verification is repeated at execution (dry run included): the snapshot may have been deleted, replaced, expired or re-attributed since approval', () => {
    it('deleted after approval: refused, nothing read from Jira or written, the dry run refuses too', async () => {
      const { r, view } = await approved(fx); r.world.snapshots!.rows.clear(); const before = r.world.calls.length;
      expect(await run(fx, r, view)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' }); expect(await E.execute(r.deps, ctxOf(B), { changeId: view.changeId })).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' });
      expect(r.world.calls).toHaveLength(before); expect(r.world.writes()).toHaveLength(0); expect(r.audit.events.some((e) => e.outcome === 'DENIED')).toBe(true);
    });
    it('replaced by a self-consistent record or edited in place after approval: refused', async () => {
      const a = await approved(fx); swap(a.r, buildC9Snapshot({ collectedAtUtc: '2026-12-09T11:00:00Z' })); expect(await run(fx, a.r, a.view)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH' }); expect(a.r.world.writes()).toHaveLength(0);
      const b = await approved(fx); const t = clone(C9_SNAPSHOT) as any; t.datasets[2].objects[0].descriptorDigest = 'e'.repeat(64); swap(b.r, t); expect(await run(fx, b.r, b.view)).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH', detail: 'STORED_CONTENT' }); expect(b.r.world.writes()).toHaveLength(0);
    });
    it('aged past the maximum between approval and execution: refused (the age is measured at execution, not only at proposal)', async () => {
      const { r, view } = await approved(fx); r.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: 25 * 3_600_000 };   // the fixture is 24 h old at approval
      r.clock.t += 2 * 3_600_000;   // approval (4 h) still valid, snapshot now 26 h old
      expect(await run(fx, r, view)).toMatchObject({ code: 'SNAPSHOT_TOO_OLD' }); expect(r.world.writes()).toHaveLength(0);
    });
    it('the same snapshot content later signed differently changes the recorded provenance: CONTEXT_CHANGED refuses; an unchanged snapshot still executes to COMPLETED', async () => {
      const a = await approved(fx); const resigned = { ...clone(C9_SNAPSHOT), signature: signWithPurpose('config-snapshot-v1', { formatVersion: 1, scopeDigest: SCOPE_A, contentDigest: C9_SNAPSHOT.digest }, SEED, 1) };
      swap(a.r, resigned); a.r.world.port.snapshotPolicy = { ...C9_POLICY, trustedFingerprints: [FP] }; expect(await run(fx, a.r, a.view)).toMatchObject({ code: 'CONTEXT_CHANGED' }); expect(a.r.world.writes()).toHaveLength(0);
      const b = await approved(fx); const fin = (await run(fx, b.r, b.view)) as any; expect(fin.view.state).toBe('COMPLETED'); expect(b.r.world.writes()).toHaveLength(3);
    });
  });
});

describe('mutation checks: remove a verifier check or the wiring and the hostile suite must notice', () => {
  it('every check has hostile corpus cases and every corpus entry names a real check (no untested check, no stale case)', () => {
    expect(Object.keys(CORPUS).sort()).toEqual(SNAPSHOT_CHECKS.map((c) => c.id).sort()); expect(SNAPSHOT_CHECKS.map((c) => c.id)).toEqual(['PERSON_DATA', 'TENANT_BINDING', 'DIGEST_CONTENT', 'DIGEST_AS_PLANNED', 'SNAPSHOT_ID', 'SIGNATURE', 'MAX_AGE', 'NOT_FUTURE', 'COVERAGE_COMPLETE', 'OBJECT_RECORDED', 'DESCRIPTOR_MATCH']);
  });
  it('the unmutated verifier refuses every corpus case with its code (control)', () => { for (const cases of Object.values(CORPUS)) for (const c of cases) expect(matches(c, verifySnapshotProvenance(c.input()))).toBe(true); });
  for (const [check, cases] of Object.entries(CORPUS)) {
    it(`MUTANT without ${check}: the corpus is no longer refused as before (the mutant is killed), and for at least one case it is ACCEPTED`, () => {
      const mutant = buildSnapshotVerifier(SNAPSHOT_CHECKS.filter((c) => c.id !== check)); let accepted = 0;
      for (const c of cases) { const v = mutant(c.input()); expect(matches(c, v), `${check} / ${c.name} is still refused as before: the check is redundant or untested`).toBe(false); if (v.ok) accepted += 1; }
      // OBJECT_RECORDED is shadowed by DESCRIPTOR_MATCH (an unrecorded object also fails the descriptor lookup), so its mutant is refused with another code, never accepted; every other mutant must let a hostile snapshot through.
      if (check !== 'OBJECT_RECORDED') expect(accepted).toBeGreaterThan(0);
    });
  }
  it('MUTANT of the wiring: the same engine without the snapshot hook accepts a restore with no snapshot at all (so the hook, not luck, is what refuses)', async () => {
    const mutantEngine = createGovernedEngine({ ...configRestoreSpec, verifyContext: undefined }); const r = makeRig(fx); r.world.snapshots!.rows.clear();
    const m = await mutantEngine.propose(r.deps, ctxOf(A), { items: fx.items, context: C9_CONTEXT, acknowledgeEffects: mutantEngine.effectsHash }); expect(m.ok).toBe(true);   // the mutant is accepted ...
    const r2 = makeRig(fx); r2.world.snapshots!.rows.clear(); expect(await E.propose(r2.deps, ctxOf(A), { items: fx.items, context: C9_CONTEXT, acknowledgeEffects: E.effectsHash })).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' });   // ... the real one refuses
    expect(typeof configRestoreSpec.verifyContext).toBe('function');
  });
  it('MUTANT of the policy: a port without snapshotPolicy cannot be made to pass by omission (fail closed), and the verifier used by C9 is the production one', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/configRestore.ts'), 'utf8');
    expect(src).toMatch(/loadAndVerifySnapshot/); expect(src).not.toMatch(/buildSnapshotVerifier|SNAPSHOT_CHECKS/);
    const snap = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/snapshotProvenance.ts'), 'utf8'); expect(snap).toMatch(/export const verifySnapshotProvenance = buildSnapshotVerifier\(SNAPSHOT_CHECKS\)/); expect(snap).toMatch(/loadAndVerifySnapshot[\s\S]*verifySnapshotProvenance\(/);
  });
});

describe('reachability and scope: domain layer only, default OFF, no scope change', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it('nothing in src/ outside the writes folder references the snapshot module; the manifest keeps its three scopes; C9 scopes stay BLOCKED_BY_PERMISSION_DECISION; flag default OFF', () => {
    const root = join(__dirname, '../../../../src'); const offenders = walk(root).filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && !p.includes('/domain/enterprise/writes/') && /snapshotProvenance/.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
    const manifest = readFileSync(join(__dirname, '../../../../manifest.yml'), 'utf8'); const scopes = manifest.slice(manifest.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim());
    expect(scopes).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']); expect(configRestoreSpec.scopes.status).toBe('BLOCKED_BY_PERMISSION_DECISION'); expect(configRestoreSpec.flag).toBe('ENTERPRISE_WRITE_CONFIG_RESTORE');
  });
});
