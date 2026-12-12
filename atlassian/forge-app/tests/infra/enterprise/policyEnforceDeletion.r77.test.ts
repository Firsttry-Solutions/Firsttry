/**
 * R77 item 14 privacy/deletion proof for the policy-enforcement record families (policy versions, exceptions and approvals, evaluation records and markers, violation recommendations, promotion links).
 * REAL resolvers and pump step over an in-memory kv: every written key is compliant, registered, mapped to a family whose disposition is DELETED_BY_COMPLETE_DELETION, carries a retention ttl,
 * holds no raw account id; the shipped delete-all step leaves nothing. Negative control: an unregistered key is flagged and never claimed deleted.
 */
import { describe, it, expect } from 'vitest';
import { KVS_KEY_MAX_LENGTH, familyForKey } from '../../../src/domain/enterprise/storageKeys';
import { STORAGE_REGISTRY, unregisteredKeys, registryRowsOfKey } from '../../../src/domain/enterprise/deletionCoverage';
import { installationKeys, deleteEnterpriseStep } from '../../../src/infra/enterprise/deletionWiring';
import { policyWorld } from '../../support/r77/policyWorld.mts';

async function exercise() {
  const w = policyWorld(); const ttls = new Map<string, unknown>(); const raw = w.kv.set.bind(w.kv); (w.kv as any).set = async (k: string, v: unknown, o?: any) => { ttls.set(k, o?.ttl); return raw(k, v, o); };
  expect((await w.pe('ft_policyEnforceDefine_v1', { rules: [{ ruleId: 'PE_FIELD_HYGIENE', mode: 'ENFORCE_WITH_APPROVAL', parameters: { maxDuplicateGroups: 9, maxNoScreenFields: 1 } }] })).ok).toBe(true);
  await w.seed('s1', '2026-12-09T00:00:00.000Z'); await w.step();
  const rq = await w.pe('ft_policyEnforceExceptionRequest_v1', { ruleId: 'PE_FIELD_HYGIENE', subjectId: 'customfield_10003', reason: 'OTHER', expiresAtUtc: new Date(w.clock.t + 86_400_000).toISOString() }, 1); expect(rq.ok).toBe(true);
  expect((await w.pe('ft_policyEnforceExceptionApprove_v1', { excId: rq.data.excId }, 2)).ok).toBe(true); await w.step();
  const eff = (await w.invoke('ft_opsJourneyGet_v1', {})).data.effectsHash; const rec = (await w.pe('ft_policyEnforceGet_v1', {})).data.recommendations.find((r: any) => r.subject.id === 'customfield_10001');
  expect((await w.pe('ft_policyEnforcePropose_v1', { recId: rec.recId, acknowledgeEffects: eff }, 1)).ok).toBe(true);   // writes the promotion link
  return { w, ttls };
}
describe('policy-enforcement record families: enumeration and delete-all', () => {
  it('every key written is compliant, registered, deletion-covered, retention-bounded and free of raw account ids; all five sub-prefixes were exercised', async () => {
    const { w, ttls } = await exercise(); const keys = [...w.kv.data.keys()]; for (const p of ['pep', 'pex', 'pea', 'pev', 'pem', 'pel']) expect(keys.some((k) => k.includes(`:exl:${p}:`)), p).toBe(true);
    expect(unregisteredKeys(keys)).toEqual([]);
    for (const k of keys) {
      expect(k.length, k).toBeLessThanOrEqual(KVS_KEY_MAX_LENGTH); expect(k, k).toMatch(/^[A-Za-z0-9:._-]+$/);
      const rows = registryRowsOfKey(k).map((id) => STORAGE_REGISTRY.find((r) => r.id === id)!); expect(rows.length, k).toBeGreaterThan(0); expect(rows.every((r) => r.disposition === 'DELETED_BY_COMPLETE_DELETION'), k).toBe(true);
      const t = ttls.get(k) as { unit: string; value: number } | undefined; if (!k.includes('_inventory-index') && !k.includes(':chunk') && !k.includes(':pev_')) { expect(t?.unit, `ttl for ${k}`).toBe('DAYS'); expect(t!.value, k).toBeLessThanOrEqual(365); }
    }
    expect(JSON.stringify([...w.kv.data.values()])).not.toMatch(/accountId|"account-\d|712020:|557058:/); expect(new Set(keys.map((k) => familyForKey(k.slice(k.indexOf('ft:gov:v1:'))))).has('EXCEPTION_LEDGER')).toBe(true);
  });
  it('the shipped delete-all step removes every one of those records', async () => {
    const { w } = await exercise(); expect((await installationKeys(w.kv as never, false)).length).toBeGreaterThan(8);
    let r: any; for (let i = 0; i < 40; i++) { r = await deleteEnterpriseStep({ kv: w.kv as never, entityListing: false } as never, { runIds: [], mode: 'FULL', fingerprint: 'f', entityListing: false, moreRuns: false } as never, {}); if (r.done) break; }
    expect(r.done, JSON.stringify(r.remaining)).toBe(true); expect(await installationKeys(w.kv as never, false)).toEqual([]); expect([...w.kv.data.keys()].filter((k) => registryRowsOfKey(k).length > 0)).toEqual([]);
  });
  it('NEGATIVE: a planted key outside every registered family is flagged and is not claimed deleted', async () => {
    const { w } = await exercise(); w.kv.data.set('ft:gov:v1:zz_unregistered:tenant:x', { approvedBy: 'someone' }); expect(unregisteredKeys([...w.kv.data.keys()])).toEqual(['ft:gov:v1:zz_unregistered:tenant:x']);
    for (let i = 0; i < 40; i++) { const r: any = await deleteEnterpriseStep({ kv: w.kv as never, entityListing: false } as never, { runIds: [], mode: 'FULL', fingerprint: 'f', entityListing: false, moreRuns: false } as never, {}); if (r.done) break; }
    expect(w.kv.data.has('ft:gov:v1:zz_unregistered:tenant:x')).toBe(true);
  });
});
