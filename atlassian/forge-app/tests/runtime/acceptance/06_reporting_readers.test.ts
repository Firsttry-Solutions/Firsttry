/** R68 B3: the governance lists answer from the stored campaign records and decision ledgers (no NOT AVAILABLE once data exists), through the registered keys. */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
describe('governance reporting readers', () => {
  it('campaign, decision, exception, remediation and audit lists carry the real records; rows hold ids, states, dates and hashes only', async () => {
    const w = await world();
    await w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-9001', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
    const d = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(w.a.rt.ports.clock.nowMs() + 60 * DAY) });
    const ap = await w.gcall('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' });
    await w.gcall('ft_createException_v1', 'excmgr', { reviewItemId: w.itemId, decisionRecordId: d.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(w.a.rt.ports.clock.nowMs() + 30 * DAY), reviewByUtc: iso(w.a.rt.ports.clock.nowMs() + 10 * DAY) });
    const rows = async (key: string) => { const r = await w.a.call(key, {}, w.who('admin')); expect(r, key + JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true }); return r; };
    const camp = await rows('ft_listGovernanceCampaigns_v1'), dec = await rows('ft_listGovernanceDecisions_v1'), exc = await rows('ft_listGovernanceExceptions_v1'), rem = await rows('ft_listGovernanceRemediation_v1'), aud = await rows('ft_listGovernanceAudit_v1');
    const text = JSON.stringify([camp, dec, exc, rem, aud]);
    expect(text).not.toMatch(/READER_NOT_WIRED|NOT AVAILABLE: no governance data collected/);
    expect(JSON.stringify(camp)).toContain('1 campaign active, 0 overdue');
    expect(dec.data).toMatchObject({ rowCount: 1, total: 1 });
    expect(JSON.stringify(exc)).toContain('1 active, 0 expiring within 14 days, 0 expired');
    expect(JSON.stringify(rem)).toContain('No remediation records exist');   // data exists elsewhere: an honest empty list, not NOT AVAILABLE
    expect(aud.data).toMatchObject({ rowCount: 3, total: 3 });               // decision, approval, exception records
    expect(text).not.toMatch(/SYN_|ap1_|Documented business need|Time-boxed exception/);   // no account id, pseudonym or free text
  }, 120000);
});
