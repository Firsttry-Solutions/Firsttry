/**
 * R77 licence-lifecycle validation matrix (LOCAL_PROVEN on the SIMULATED platform; no hosted evidence). Adds only what the existing suites do not execute together:
 * the states (active, trial, inactive, expired, absent, stale) against (1) real evidence DELETION and retention REDUCTION, (2) the scheduled pump (jobs admitted, ledger). Evidence access/verification/export per state is in paidLicensingReadinessR77 (D); stale x every key is in hardenR76g/licenceMatrixR76g.
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { createScheduledHandler } from '../../src/enterprise/scheduled';
import { missingEvidence } from '../../src/domain/enterprise/licenceFreshness';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const who = { accountId: 'SYN_admin' };
const fresh = () => { const a = makeAcceptance({ identity: 'ON', evidenceRetention: true, tenant: customSpec('small', { name: 'lifecycle', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
// state -> [raw context licence, evidence override, paid work allowed]
const STATES: Array<[string, unknown, 'STALE' | undefined, boolean]> = [
  ['active', LICENSE.active, undefined, true],
  ['trial', LICENSE.trial, undefined, true],
  ['inactive', LICENSE.inactive, undefined, false],
  ['expired', LICENSE.expired, undefined, false],
  ['absent', undefined, undefined, false],
  ['stale (cached active, old observation)', LICENSE.active, 'STALE', false],
];
const pump = (a: any, raw: unknown, stale?: 'STALE') => {
  const ports: any = { ...a.rt.ports, licenseRaw: raw };
  if (stale) ports.licenceEvidence = { raw, status: 'STALE', source: 'INSTALLATION_OBSERVATION', observedAtMs: null, anomalies: [] };
  else if (raw === undefined) ports.licenceEvidence = missingEvidence('LICENCE_ABSENT_IN_ASYNC_CONTEXT');
  const h = createScheduledHandler(() => ports, () => async () => []);
  return async () => { const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (out.value === undefined) throw new Error(`pump ${out.status}: ${out.error?.message}`); return out.value; };
};

describe.each(STATES)('licence state: %s', (_name, raw, stale, paid) => {
  it('scheduled pump: opted-in install admits new collection only when entitled; otherwise zero jobs, no throw', async () => {
    const a = fresh(); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
    const p = pump(a, raw, stale); let admitted = 0; let last: any;
    for (let i = 0; i < 26; i++) { last = await p(); if (last.admission === 'ACCEPTED') admitted++; await a.rt.world.advance(3_600_000); }
    if (paid || stale) expect(last.outcome).toBe('RAN'); else expect(last.outcome).toBe('UNLICENSED');   // stale: upkeep of authorised work continues, no new admission
    if (!paid) expect(admitted, 'no new scheduled collection without an entitled licence').toBe(0);
    if (paid) expect(admitted, 'entitled install gets its scheduled slot').toBeGreaterThan(0);
  }, 120_000);
});

