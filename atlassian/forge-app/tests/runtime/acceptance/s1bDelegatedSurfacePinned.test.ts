/**
 * S1b R1 disposition, pinned through the real registry with a POPULATED governed flow (campaign, assignment, decision, independent approval, exception).
 * Classes: A operational workflow records the delegate is entitled to (campaign names/state/progress, exception subject and dates, record counts); B privileged source observations
 * (grants, groups, members, scheme/level names, run ids, hashes, collection times); C derived summaries; D assurance claims. A delegate sees A only. The set of keys a delegate can read is
 * pinned: adding a delegable read key fails this test until it has been reviewed. Qualification text is not the control: the reader class decides, before any read.
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const SLOTS: Record<string, string> = { AUDITOR: 'auditor', REVIEWER: 'reviewer', APPROVER: 'approver', EXCEPTION_MANAGER: 'excmgr', REMEDIATION_MANAGER: 'remmgr' };
const READABLE_BY_AUDITOR = ['ft_getControlEvidenceMap_v1', 'ft_getSharingInventory_v1', 'ft_listGovernanceAudit_v1', 'ft_listGovernanceCampaigns_v1', 'ft_listGovernanceDecisions_v1', 'ft_listGovernanceExceptions_v1', 'ft_listGovernanceRemediation_v1'];
const SKIP = /^ft_(assignRole|revokeRole|campCreate|campTransition|delete|purge|reset|abandon|start|import|accept|record|create|renew|revoke|save|submit|camp(Assign|Add|Update|Remove|Close))/;
// class B / D markers: none may appear in any delegated response
const RESTRICTED: Record<string, RegExp> = { account: /SYN_|ap1_/, hash: /[0-9a-f]{64}/, snapshot: /ft:snapshot|"runId"|snapshotId/, freeText: /Documented business|Time-boxed/, observation: /collectedAtUtc|permissionScheme|groupMembers|"members"|levelNames|grantee|holder/i, assurance: /VERIFIED|verification/ };

async function populated() {
  const w: any = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a; const now = a.rt.ports.clock.nowMs();
  a.transport.script = 'ADMIN';
  for (const [s, n] of Object.entries(SLOTS)) expect((await a.call('ft_assignRole_v1', { requestId: `g-${s}-request-001`, accountId: `SYN_${n}`, slot: s }, { accountId: 'SYN_admin' })).ok).toBe(true);
  await a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-0001', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
  a.transport.script = 'NOT_ADMIN';
  const d = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(now + 60 * DAY) });
  const ap = await w.gcall('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' });
  const ex = await w.gcall('ft_createException_v1', 'excmgr', { reviewItemId: w.itemId, decisionRecordId: d.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(now + 30 * DAY), reviewByUtc: iso(now + 10 * DAY) });
  expect([d.ok, ap.ok, ex.ok]).toEqual([true, true, true]);
  return { w, a };
}
const PAYLOADS = (w: any) => [{}, { campaignId: w.campaignId, limit: 100 }, { reviewItemId: w.itemId }, { subjectId: w.itemId, subjectKind: 'ITEM' }];

describe('delegated reader surface (AUDITOR role slot and the four write slots)', () => {
  it('only the AUDITOR slot reaches read keys, exactly the pinned seven; the four write slots reach none', async () => {
    const { w, a } = await populated(); const reach: Record<string, Set<string>> = {};
    for (const k of a.keys as string[]) { if (SKIP.test(k)) continue;
      for (const p of PAYLOADS(w)) for (const [s, n] of Object.entries(SLOTS)) { a.transport.script = 'NOT_ADMIN'; let r: any; try { r = await a.call(k, p, { accountId: `SYN_${n}` }); } catch { continue; } if (r?.ok === true) (reach[s] ??= new Set()).add(k); } }
    a.transport.script = 'ADMIN';
    expect([...(reach.AUDITOR ?? [])].sort()).toEqual(READABLE_BY_AUDITOR);
    for (const s of ['REVIEWER', 'APPROVER', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER']) expect([...(reach[s] ?? [])], s).toEqual([]);
  }, 900000);
  it('the AUDITOR receives operational rows (class A) and nothing of class B or D; administrator-only evidence keys stay closed', async () => {
    const { w, a } = await populated(); a.transport.script = 'NOT_ADMIN';
    for (const k of READABLE_BY_AUDITOR) for (const p of PAYLOADS(w)) {
      const r: any = await a.call(k, p, { accountId: 'SYN_auditor' }); if (r?.ok !== true) continue; const t = JSON.stringify(r);
      for (const [m, re] of Object.entries(RESTRICTED)) expect(t, `${k} ${m}`).not.toMatch(re);
    }
    const ex: any = await a.call('ft_listGovernanceExceptions_v1', {}, { accountId: 'SYN_auditor' });   // legitimately authorised operational record: subject and dates
    expect(JSON.stringify(ex.data)).toMatch(/PUBLIC_PROJECT_ACCESS/); expect(ex.data.rowCount).toBe(1);
    const c: any = await a.call('ft_listGovernanceCampaigns_v1', {}, { accountId: 'SYN_auditor' }); expect(JSON.stringify(c.data)).toMatch(/Quarterly access review/);
    expect((await a.call('ft_listGovernanceAudit_v1', {}, { accountId: 'SYN_auditor' })).data.rowCount).toBeGreaterThan(0);
    for (const k of ['ft_getItemStatus_v1', 'ft_queryHistory_v1', 'ft_getOutcomeEvidenceRow_v1', 'ft_getExceptionRegister_v1', 'ft_listRemediation_v1', 'ft_listGovernanceRisks_v1']) {
      const r: any = await a.call(k, { reviewItemId: w.itemId }, { accountId: 'SYN_auditor' }); expect(r.ok, k).toBe(false); expect(JSON.stringify(r), k).not.toMatch(/PUBLIC_PROJECT_ACCESS|10001|rvw_/);
    }
    a.transport.script = 'ADMIN';
  }, 900000);
  it('revocation: after the AUDITOR role is revoked every pinned key is refused on the next call', async () => {
    const { a } = await populated(); a.transport.script = 'ADMIN';
    expect((await a.call('ft_revokeRole_v1', { requestId: 'rv-request-0001', accountId: 'SYN_auditor', slot: 'AUDITOR' }, { accountId: 'SYN_admin' })).ok).toBe(true);
    a.transport.script = 'NOT_ADMIN';
    for (const k of READABLE_BY_AUDITOR) { const r: any = await a.call(k, {}, { accountId: 'SYN_auditor' }); expect(r.ok, k).toBe(false); expect(JSON.stringify(r)).not.toMatch(/PUBLIC_PROJECT_ACCESS|Quarterly/); }
    a.transport.script = 'ADMIN';
  }, 600000);
});
