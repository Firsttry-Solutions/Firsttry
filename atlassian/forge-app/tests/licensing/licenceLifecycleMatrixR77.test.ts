/**
 * R77 licence-lifecycle validation matrix (LOCAL_PROVEN on the SIMULATED platform; no hosted evidence). Adds only what the existing suites do not execute together:
 * the states (active, trial, inactive, expired, absent, stale) against (1) real evidence DELETION and the retention read (REDUCTION per state: licensingFixesR77 R77-L3), (2) the scheduled pump (see licenceLifecyclePumpR77),
 * (3) the live sharing inventory (new paid work). Evidence access/verification/export per state is in paidLicensingReadinessR77 (D); stale x every key is in hardenR76g/licenceMatrixR76g.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
const fresh = () => makeAcceptance({ identity: 'ON', consent: true, evidenceRetention: true, tenant: customSpec('small', { name: 'lifecycle', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never });
// state -> [raw context licence, evidence override, paid work allowed]
const STATES: Array<[string, unknown, 'STALE' | undefined, boolean]> = [
  ['active', LICENSE.active, undefined, true],
  ['trial', LICENSE.trial, undefined, true],
  ['inactive', LICENSE.inactive, undefined, false],
  ['expired', LICENSE.expired, undefined, false],
  ['absent', undefined, undefined, false],
  ['stale (cached active, old observation)', LICENSE.active, 'STALE', false],
];

describe.each(STATES.filter((s) => s[2] === undefined))('licence state: %s (resolver level)', (_name, raw, _s, paid) => {
  it('evidence DELETION (privacy erasure, executed to COMPLETED) and retention read are never refused for the licence in any non-stale state; the live sharing inventory is refused for the licence when not entitled', async () => {
    const a = fresh(); const lic = { ...who, license: raw };
    let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'lifecycle-0001', collectionKind: 'FULL' }, { ...who, license: LICENSE.active }); if (r.data.job.terminal) break; await a.rt.world.advance(30_000); }
    expect(r.data.job.state).toBe('COMMITTED'); 
    const inv: any = await a.call('ft_getSharingInventory_v1', {}, lic);
    if (paid) expect(inv.status).not.toBe('LICENSE_REQUIRED'); else expect(inv).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    a.transport.script = 'ADMIN';
    const ret: any = await a.call('ft_evidenceRetention_v1', { action: 'GET' }, lic); expect(ret.status).not.toBe('LICENSE_REQUIRED');
    const pv: any = await a.call('ft_privacyErasePreview_v1', { target: 'ALL' }, lic); expect(pv.status).not.toBe('LICENSE_REQUIRED'); expect(pv.ok, JSON.stringify(pv).slice(0, 300)).toBe(true);
    let del: any = await a.call('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' }, lic);
    for (let i = 0; i < 80 && del?.ok && del.data.status === 'IN_PROGRESS'; i++) del = await a.call('ft_privacyEraseContinue_v1', {}, lic);
    expect(del.status).not.toBe('LICENSE_REQUIRED'); expect(del, JSON.stringify(del).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'COMPLETED' } });
  }, 120_000);
});
