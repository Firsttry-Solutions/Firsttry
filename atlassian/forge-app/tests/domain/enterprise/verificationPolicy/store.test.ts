/** R76b: the installation-scoped, versioned customer verification policy store over the existing POLICY_VERSION family. Synthetic data; in-memory KvStore with create-only semantics. */
import { describe, it, expect } from 'vitest';
import { memKv } from '../exceptions/memKv.mts';
import { changeAttributionOf, changeRecordId, decisionConfigOf, proposeVerificationPolicy, resolveVerificationPolicy, VERIFICATION_RULE_ID } from '../../../../src/infra/enterprise/customerVerificationPolicy';
import { currentVerificationPolicy } from '../../../../src/infra/enterprise/verificationPolicy';
import { PRODUCT_DEFAULT_POLICY, VERIFICATION_POLICY_ID, STRICTEST_POLICY } from '../../../../src/domain/enterprise/verificationPolicy';
import { attestationRequirementOf, validateDecisionConfig } from '../../../../src/domain/enterprise/decisions';
import { createPolicyVersion } from '../../../../src/domain/enterprise/policyVersion';
import { policyVersionKey } from '../../../../src/domain/enterprise/storageKeys';
import { NO_ACTOR, SYSTEM_JOB_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { ACTOR_A, ACTOR_B } from '../../../__mocks__/decisions-fixtures';
import { createActorLinkStore } from '../../../../src/infra/enterprise/actorLinkStore';

const NONCE = 'a'.repeat(32); const T = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();
const strictMedium = { ...PRODUCT_DEFAULT_POLICY, humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'], independentPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'] };
const propose = (kv: ReturnType<typeof memKv>, params: unknown, expectedVersion: number, o: { actor?: unknown; t?: number; nonce?: string } = {}) =>
  proposeVerificationPolicy(kv, { params, expectedVersion, actor: (o.actor ?? ACTOR_A) as never, nowIso: T(o.t ?? 1), linkNonce: o.nonce ?? NONCE });
const versionKeys = (kv: ReturnType<typeof memKv>) => [...kv.map.keys()].filter((k) => k.includes(`:${VERIFICATION_POLICY_ID}:`));

describe('default and fallback', () => {
  it('no stored version: the product default, disclosed as DEFAULT (no version); the config carries the provenance and validates', async () => {
    const kv = memKv(); const e = await resolveVerificationPolicy(kv);
    expect(e).toMatchObject({ source: 'DEFAULT', version: null, contentHash: null, fallbackReason: null, params: PRODUCT_DEFAULT_POLICY });
    const cfg = decisionConfigOf(e); expect(validateDecisionConfig(cfg).ok).toBe(true); expect(cfg.verificationAttestation).toMatchObject({ humanRequiredPriorities: ['CRITICAL', 'HIGH'], policyRef: { source: 'DEFAULT', version: null } });
    expect(await changeAttributionOf(kv, e)).toBe('NOT_APPLICABLE');
  });
  it('an unreadable store yields the STRICTEST policy (never null, never weaker), with the reason', async () => {
    const kv = memKv(); const broken = { ...kv, list: async () => { throw new Error('KVS down'); } };
    const e = await resolveVerificationPolicy(broken as never); expect(e).toMatchObject({ source: 'FALLBACK_STRICTEST', fallbackReason: 'POLICY_STORE_UNREADABLE', params: STRICTEST_POLICY });
    const cfg = (await currentVerificationPolicy(broken as never))!; for (const p of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const) expect(attestationRequirementOf(cfg, p, 'DIRECT_USER_GRANTS')).toBe('HUMAN_REQUIRED');
  });
});

describe('propose / activate: immutable, hash-linked, compare-and-set, attributed', () => {
  it('version 1 then 2: each a NEW record linked to the previous hash; the effective policy is the highest valid version; the accountable person is bound by an erasable link, never stored in the version', async () => {
    const kv = memKv(); const r1 = await propose(kv, strictMedium, 0); expect(r1).toMatchObject({ status: 'APPLIED', version: 1, previousVersion: null });
    const e1 = await resolveVerificationPolicy(kv); expect(e1).toMatchObject({ source: 'CUSTOMER', version: 1, contentHash: (r1 as { contentHash: string }).contentHash, params: { humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'] } });
    expect(await changeAttributionOf(kv, e1)).toBe('RECORDED');
    expect(JSON.stringify([...kv.map.entries()].filter(([k]) => k.includes(VERIFICATION_POLICY_ID)))).not.toContain(ACTOR_A.ref as string);   // no identity in the policy version
    const before = JSON.stringify(kv.map.get(versionKeys(kv)[0]));
    const r2 = await propose(kv, PRODUCT_DEFAULT_POLICY, 1, { actor: ACTOR_B, t: 5, nonce: 'b'.repeat(32) }); expect(r2).toMatchObject({ status: 'APPLIED', version: 2, previousVersion: 1 });
    expect(JSON.stringify(kv.map.get(versionKeys(kv)[0])), 'version 1 is never mutated').toBe(before);
    const e2 = await resolveVerificationPolicy(kv); expect(e2).toMatchObject({ source: 'CUSTOMER', version: 2, params: PRODUCT_DEFAULT_POLICY });
    const stored = kv.map.get(policyVersionKey(VERIFICATION_POLICY_ID, 2)) as { previous: { version: number; contentHash: string }; rules: Array<{ ruleId: string }> };
    expect(stored.previous).toEqual({ version: 1, contentHash: (r1 as { contentHash: string }).contentHash }); expect(stored.rules.map((r) => r.ruleId)).toEqual([VERIFICATION_RULE_ID]);
    expect(await createActorLinkStore(kv).get(changeRecordId(e2.contentHash!))).toMatchObject({ actorRef: ACTOR_B.ref });
  });
  it('REPLAY of the same request; NO_CHANGE for an identical policy at the current version; a STALE (superseded) expectedVersion is POLICY_CHANGED and writes nothing', async () => {
    const kv = memKv(); await propose(kv, strictMedium, 0);
    expect(await propose(kv, strictMedium, 0, { t: 9 })).toMatchObject({ status: 'REPLAY', version: 1 });
    expect(await propose(kv, strictMedium, 1)).toMatchObject({ status: 'REFUSED', code: 'NO_CHANGE' });
    await propose(kv, PRODUCT_DEFAULT_POLICY, 1);
    const keys = [...kv.map.keys()].length;
    expect(await propose(kv, { ...strictMedium, independentFindingIds: ['X'] }, 1)).toMatchObject({ status: 'REFUSED', code: 'POLICY_CHANGED', reasons: ['CURRENT_VERSION:2'] });
    expect([...kv.map.keys()].length, 'a refused stale change writes nothing').toBe(keys);
  });
  it('CONCURRENT activation of the same N+1: exactly one wins (create-only compare-and-set), the other is POLICY_CHANGED and leaves no attribution link behind', async () => {
    const kv = memKv(); await propose(kv, strictMedium, 0);
    const a = { ...PRODUCT_DEFAULT_POLICY, independentFindingIds: ['A'] }, b = { ...PRODUCT_DEFAULT_POLICY, independentFindingIds: ['B'] };
    const [x, y] = await Promise.all([propose(kv, a, 1, { actor: ACTOR_A, nonce: 'c'.repeat(32) }), propose(kv, b, 1, { actor: ACTOR_B, nonce: 'd'.repeat(32) })]);
    expect([x.status, y.status].sort()).toEqual(['APPLIED', 'REFUSED']); const loser = x.status === 'REFUSED' ? x : y; expect(loser).toMatchObject({ code: 'POLICY_CHANGED' });
    const e = await resolveVerificationPolicy(kv); expect(e.version).toBe(2); expect(await changeAttributionOf(kv, e)).toBe('RECORDED');
    expect([...kv.map.keys()].filter((k) => k.includes(':actlink:') || k.includes('actor')).length, 'exactly one change link for version 2 (+ version 1)').toBeLessThanOrEqual(2 + 0);
  });
  it('a policy that weakens a floor or a mandatory class is REFUSED with its reason and NOTHING is written (no version, no link)', async () => {
    const kv = memKv(); const n0 = kv.map.size;
    expect(await propose(kv, { ...PRODUCT_DEFAULT_POLICY, humanRequiredPriorities: ['HIGH'], independentPriorities: ['HIGH'] }, 0)).toMatchObject({ status: 'REFUSED', code: 'POLICY_INVALID', reasons: expect.arrayContaining(['MANDATORY_FLOOR_CRITICAL_HUMAN']) });
    expect(await propose(kv, { ...PRODUCT_DEFAULT_POLICY, machineAllowedControlClasses: ['SECURITY_EXPOSURE'] }, 0)).toMatchObject({ status: 'REFUSED', code: 'POLICY_INVALID', reasons: ['MANDATORY_CLASS_CANNOT_BE_WEAKENED:SECURITY_EXPOSURE'] });
    expect(kv.map.size).toBe(n0);
  });
  it('only an identifiable person can change the policy: SYSTEM_JOB and NONE are refused before anything is written; a bad expectedVersion is refused', async () => {
    const kv = memKv();
    for (const actor of [SYSTEM_JOB_ACTOR, NO_ACTOR, { kind: 'PSEUDONYM', ref: 'not-a-ref' }]) expect(await propose(kv, strictMedium, 0, { actor }), JSON.stringify(actor)).toMatchObject({ status: 'REFUSED', code: 'ACTOR_NOT_ATTRIBUTABLE' });
    expect(await propose(kv, strictMedium, -1)).toMatchObject({ status: 'REFUSED', code: 'EXPECTED_VERSION_INVALID' }); expect(kv.map.size).toBe(0);
  });
  it('KILL after the attribution write but before the version write: the policy is NOT active (still DEFAULT), the retry applies, and an applied version is never without its link', async () => {
    const kv = memKv(); const kill = { ...kv, set: async (k: string, v: unknown, o?: { failIfExists?: boolean }) => { if (k.includes(`:${VERIFICATION_POLICY_ID}:`)) throw new Error('KILLED'); return kv.set(k, v, o as never); } };
    await expect(proposeVerificationPolicy(kill as never, { params: strictMedium, expectedVersion: 0, actor: ACTOR_A, nowIso: T(1), linkNonce: NONCE })).rejects.toThrow('KILLED');
    expect((await resolveVerificationPolicy(kv)).source).toBe('DEFAULT');
    expect(await propose(kv, strictMedium, 0, { t: 3 })).toMatchObject({ status: 'APPLIED', version: 1 });
    const e = await resolveVerificationPolicy(kv); expect(await changeAttributionOf(kv, e)).toBe('RECORDED');
    await createActorLinkStore(kv).erase(changeRecordId(e.contentHash!)); expect(await changeAttributionOf(kv, await resolveVerificationPolicy(kv)), 'an erased link is disclosed, not hidden').toBe('ERASED_OR_MISSING');
    expect((await resolveVerificationPolicy(kv)).source, 'erasing the person does not change the policy').toBe('CUSTOMER');
  });
});

describe('hostile stored state falls back to the STRICTEST policy and refuses to build on it', () => {
  it('a tampered (hash mismatch), a mis-keyed and a floor-violating hand-crafted version are all invalid: FALLBACK_STRICTEST with the reason; proposing on top is refused', async () => {
    const tamper = async (mutate: (kv: ReturnType<typeof memKv>) => void, reason: string) => {
      const kv = memKv(); await propose(kv, strictMedium, 0); mutate(kv);
      expect(await resolveVerificationPolicy(kv)).toMatchObject({ source: 'FALLBACK_STRICTEST', fallbackReason: reason, params: STRICTEST_POLICY });
      expect(await propose(kv, PRODUCT_DEFAULT_POLICY, 1)).toMatchObject({ status: 'REFUSED', code: 'POLICY_STORE_INVALID' });
    };
    const k1 = policyVersionKey(VERIFICATION_POLICY_ID, 1);
    await tamper((kv) => { const v = JSON.parse(JSON.stringify(kv.map.get(k1))); v.rules[0].parameters.humanRequiredPriorities = ['CRITICAL']; kv.map.set(k1, v); }, 'ACTIVE_VERSION_INVALID');
    await tamper((kv) => { kv.map.set(policyVersionKey(VERIFICATION_POLICY_ID, 7), kv.map.get(k1)); }, 'ACTIVE_VERSION_KEY_MISMATCH');
    const weak = createPolicyVersion({ policyId: VERIFICATION_POLICY_ID, createdAtUtc: T(2), rules: [{ ruleId: VERIFICATION_RULE_ID, ruleVersion: 1, parameters: { humanRequiredPriorities: [], independentPriorities: [], independentFindingIds: [], machineAllowedControlClasses: ['PRIVILEGED_ACCESS'] } }] }, null);
    expect(weak.ok).toBe(true);   // a valid PolicyVersion record whose PARAMETERS violate the floors (a record crafted outside the resolver)
    await tamper((kv) => { kv.map.set(k1, (weak as { value: unknown }).value); }, 'ACTIVE_VERSION_PARAMETERS_INVALID');
  });
});

describe('tenant (installation) isolation', () => {
  it('a second installation never sees the first one\'s policy; each resolves and changes only its own store', async () => {
    const a = memKv(), b = memKv(); await propose(a, strictMedium, 0);
    expect((await resolveVerificationPolicy(a)).source).toBe('CUSTOMER'); expect((await resolveVerificationPolicy(b)).source).toBe('DEFAULT');
    expect(await propose(b, PRODUCT_DEFAULT_POLICY, 1)).toMatchObject({ status: 'REFUSED', code: 'POLICY_CHANGED' });   // b has no version 1: the expectation about installation a does not carry over
    expect(await propose(b, { ...PRODUCT_DEFAULT_POLICY, independentFindingIds: ['ONLY_B'] }, 0)).toMatchObject({ status: 'APPLIED', version: 1 });
    expect((await resolveVerificationPolicy(a)).params.independentFindingIds).toEqual([]);
  });
});

describe('the seam consumed by the pump, the list and the decision service', () => {
  it('currentVerificationPolicy(kv) returns the installation\'s version as a DecisionConfig (policyRef = version + hash); a stricter customer policy changes the requirement', async () => {
    const kv = memKv(); expect(attestationRequirementOf((await currentVerificationPolicy(kv))!, 'MEDIUM', 'DIRECT_USER_GRANTS')).toBe('MACHINE_OBSERVED_ALLOWED');
    const r = await propose(kv, strictMedium, 0) as { contentHash: string }; const cfg = (await currentVerificationPolicy(kv))!;
    expect(cfg.verificationAttestation?.policyRef).toEqual({ source: 'CUSTOMER', policyId: VERIFICATION_POLICY_ID, version: 1, contentHash: r.contentHash });
    expect(attestationRequirementOf(cfg, 'MEDIUM', 'DIRECT_USER_GRANTS')).toBe('HUMAN_REQUIRED'); expect(validateDecisionConfig(cfg).ok).toBe(true);
  });
});
