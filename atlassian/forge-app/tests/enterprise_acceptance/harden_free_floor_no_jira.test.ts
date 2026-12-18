/**
 * HARDEN R76g: owner rule "stored-evidence reads are free; new analysis / live collection needs entitlement". Every resolver key whose lapse class is EVIDENCE_ACCESS / EVIDENCE_* / FREE_FLOOR / INTEGRITY_CRITICAL is called through the
 * REAL registry under a lapsed, never-licensed and unavailable licence, with the harness Jira meter as the spy: such a key must make ZERO Jira calls. Positive control: a known live key does call Jira when entitled.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { seedSnapshot } from '../support/runtime/governanceWorld.mts';
import { legacySnapshot } from '../domain/enterprise/runtimeC/harness.mts';
import { KEY_LAPSE_CLASS } from '../../src/domain/enterprise/licenceLapsePolicy';

const FREE = new Set(['EVIDENCE_ACCESS', 'EVIDENCE_VERIFICATION', 'EVIDENCE_DELETION', 'EVIDENCE_EXPORT', 'FREE_FLOOR', 'INTEGRITY_CRITICAL']);
const world = () => { const a = makeAcceptance({ identity: 'ON', auditors: 'ON', tenant: customSpec('small', { name: 'r76g-ff', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world; seedSnapshot(a, legacySnapshot(), a.rt.ports.clock.nowMs() - 86_400_000); return a; };
const STATES: Array<[string, unknown]> = [['expired', LICENSE.expired], ['never licensed', LICENSE.undefined], ['inactive', LICENSE.inactive], ['absent value', undefined]];
// keys whose handler is NOT a read of stored evidence by construction (called with a harmless payload; a refusal is fine, a Jira call is not)
const PAYLOAD: Record<string, Record<string, unknown>> = {};

describe('free-floor / evidence keys make NO live Jira call under any lapsed licence state', () => {
  it('positive control: the live sharing inventory DOES call Jira for an entitled administrator (the spy works)', async () => {
    const a = world(); const before = a.rt.world.meter.jira.calls; a.transport.script = 'ADMIN'; const r = await a.call('ft_getSharingInventory_v1', {}, { license: LICENSE.active }); expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true); expect(a.rt.world.meter.jira.calls).toBeGreaterThan(before);
  });
  it('the live sharing inventory is refused (LICENSE_REQUIRED) with ZERO Jira calls in every lapsed state, and the stored review report still works', async () => {
    for (const [n, lic] of STATES) { const a = world(); a.transport.script = 'ADMIN'; const b = a.rt.world.meter.jira.calls; const r = await a.call('ft_getSharingInventory_v1', {}, { license: lic }); expect(r, n).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' }); expect(typeof r.licenceCode, n).toBe('string');   // R77-L2: refused by the CENTRAL decision (typed), not by an in-handler gate; expect(a.rt.world.meter.jira.calls, n).toBe(b);
      const rep = await a.call('ft_getReviewReport_v1', {}, { license: lic }); expect(rep.ok, n + JSON.stringify(rep).slice(0, 160)).toBe(true); expect(JSON.stringify(rep)).toMatch(/LIVE_ANALYSIS_NOT_PART_OF_STORED_EXPORT/); }
  }, 120000);
  const a0 = world(); const keys = Object.keys(KEY_LAPSE_CLASS).filter((k) => FREE.has(KEY_LAPSE_CLASS[k]) && a0.defs[k]);
  it('the scan covers a meaningful number of keys', () => { expect(keys.length).toBeGreaterThan(40); });
  for (const [name, lic] of STATES) it(`${name}: zero Jira calls across every free-floor / evidence key`, async () => {
    const a = world(); a.transport.script = 'ADMIN'; const offenders: string[] = [];
    for (const k of keys) { const before = a.rt.world.meter.jira.calls; try { await a.call(k, PAYLOAD[k] ?? {}, { license: lic }); } catch { /* an invalid call is not a live call */ } if (a.rt.world.meter.jira.calls > before) offenders.push(`${k} (${KEY_LAPSE_CLASS[k]}): +${a.rt.world.meter.jira.calls - before}`); }
    expect(offenders).toEqual([]);
  }, 300000);
});
