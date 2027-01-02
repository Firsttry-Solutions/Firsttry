// REL-24 point 9: a person's erasure cannot finish by key alone. With a stored record this version cannot read (a field a later version added), the erasure is never VERIFIED: it says it is not complete, with the NUMBER of unreadable records. LOCAL, SIMULATED.
import { describe, expect, it } from 'vitest';
import { world } from '../support/runtime/governanceWorld.mts';
const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
async function setup(plantUnreadable: boolean) {
  const w = await world({ identity: 'OFF', consent: 'ENABLED' }); const a = w.a;
  const as = (key: string, payload: Record<string, unknown>, name = 'admin') => { a.transport.script = 'ADMIN'; return a.call(key, payload, w.who(name)); };
  const asg = await as('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-0099', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_admin2' }, expectedSeq: 1 }] }); if (!asg.ok) throw new Error('assign ' + JSON.stringify(asg));
  const d = await as('ft_recordDecision_v1', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY), expectedHeadVersion: 0, idempotencyKey: 'idem-fixed-0001' }, 'admin2'); if (!d.ok) throw new Error('decision ' + JSON.stringify(d));
  let planted = 0;
  if (plantUnreadable) { const kvs = a.rt.world.kvs; for (const k of kvs.rawKeys()) if (/^ft:gov:v1:cmp:/.test(k) && planted === 0) { const raw0 = kvs.rawGet(k); const raw = typeof raw0 === 'string' ? JSON.parse(raw0) : raw0; if (raw && typeof raw === 'object') { kvs.rawSet(k, typeof raw0 === 'string' ? JSON.stringify({ ...raw, someLaterField: 1 }) : { ...raw, someLaterField: 1 }); planted++; } } }
  return { a, as, planted };
}
const run = async (as: any) => { const pv = await as('ft_privacyErasePreview_v1', { target: 'ALL' }); let r = await as('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' }); for (let i = 0; i < 60 && r?.ok && r.data.status === 'IN_PROGRESS'; i++) r = await as('ft_privacyEraseContinue_v1', {}); return { pv, r }; };
describe('REL-24 erasure with an unreadable stored record', () => {
  it('control: nothing unreadable: the count is 0 and the outcome is not NOT_FULLY_ENUMERATED', async () => {
    const { as } = await setup(false); const { pv, r } = await run(as);
    expect(pv.data.unreadableRecords).toBe(0); expect(r.data.unreadableRecords).toBe(0); expect(r.data.outcome).not.toBe('NOT_FULLY_ENUMERATED');
  }, 240_000);
  it('one unreadable record: preview says the scan is not complete with the number, and the erasure ends NOT_FULLY_ENUMERATED with the number, never VERIFIED', async () => {
    const { as, planted } = await setup(true); expect(planted, 'a record was really changed').toBe(1);
    const { pv, r } = await run(as);
    expect(pv.data.populationComplete).toBe(false); expect(pv.data.unreadableRecords).toBeGreaterThanOrEqual(1);
    expect(r.data.status).toBe('COMPLETED'); expect(r.data.outcome).toBe('NOT_FULLY_ENUMERATED'); expect(r.data.unreadableRecords).toBeGreaterThanOrEqual(1);
    expect(r.data.outcome).not.toBe('VERIFIED');
  }, 240_000);
});
