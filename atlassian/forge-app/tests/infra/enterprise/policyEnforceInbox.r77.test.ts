/** R77 item 14 x OPS-JOURNEY 2: policy violations are listed in the recommendation inbox (KIND_OK) and a CLEAN_UP item names the key it is proposed through. */
import { describe, it, expect } from 'vitest';
import { policyWorld } from '../../support/r77/policyWorld.mts';

describe('the inbox lists policy violations and routes them to the policy propose key', () => {
  it('a POLICY_VIOLATION recommendation is an inbox item; CLEAN_UP ones are proposed via ft_policyEnforcePropose_v1, drift/field clean-ups via the journey key; reject works on it', async () => {
    const w = policyWorld();
    expect((await w.pe('ft_policyEnforceDefine_v1', { rules: [{ ruleId: 'PE_FIELD_HYGIENE', mode: 'ENFORCE_WITH_APPROVAL', parameters: { maxDuplicateGroups: 9, maxNoScreenFields: 1 } }] }, 1)).ok).toBe(true);
    await w.seed('s1', '2026-12-09T00:00:00.000Z'); await w.step();
    const l = await w.invoke('ft_opsInboxList_v1', {}); expect(l.ok, JSON.stringify(l)).toBe(true);
    const pv = (l.data.items as any[]).filter((i) => i.kind === 'POLICY_VIOLATION'); expect(pv.length).toBeGreaterThan(0);
    for (const i of pv) expect(i.proposeVia).toBe(i.intent === 'CLEAN_UP' ? 'ft_policyEnforcePropose_v1' : null);
    expect(pv.some((i) => i.proposeVia === 'ft_policyEnforcePropose_v1')).toBe(true);
    const target = pv[0]; const rj = await w.invoke('ft_opsInboxReject_v1', { recId: target.recId }, 1); expect(rj.ok, JSON.stringify(rj)).toBe(true);
  });
});
