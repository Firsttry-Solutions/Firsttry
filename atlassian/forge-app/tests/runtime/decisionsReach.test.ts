import { toLegacyItem } from '../support/legacyV1';
import { describe, it, expect } from 'vitest';
import { newDecisionsWorld, baseKey, candKey, snapshot, BOTH, actorOf, DAY } from '../support/runtime/decisionsWorld.mts';
import { enterpriseClassificationRows } from '../../src/resolvers/enterprise/registry';
import { decisionsModule } from '../../src/resolvers/enterprise/modules/decisions';

describe('reachability through registerEnterpriseModules', () => {
  it('defines the 14 keys, each classified; ADMIN_LICENSED for writes, ADMIN/VIEW_EVIDENCE for reads', async () => {
    const w = await newDecisionsWorld();
    expect(w.defined.sort()).toEqual(['ft_assignRole_v1', 'ft_createException_v1', 'ft_getExceptionRegister_v1', 'ft_getItemStatus_v1', 'ft_getOutcomeEvidenceRow_v1', 'ft_listRemediation_v1', 'ft_queryHistory_v1', 'ft_recordApproval_v1', 'ft_recordDecision_v1', 'ft_renewException_v1', 'ft_revokeException_v1', 'ft_revokeRole_v1', 'ft_saveRemediation_v1', 'ft_submitVerification_v1']);
    const rows = enterpriseClassificationRows([decisionsModule]);
    expect(rows.filter((r) => r.classification === 'ADMIN_LICENSED').map((r) => r.capability).sort()).toEqual(['APPROVE', 'CONFIGURE', 'CONFIGURE', 'MANAGE_EXCEPTIONS', 'MANAGE_EXCEPTIONS', 'MANAGE_EXCEPTIONS', 'MANAGE_REMEDIATION', 'MANAGE_REMEDIATION', 'REVIEW']);
    expect(rows.filter((r) => r.classification === 'ADMIN').every((r) => r.capability === 'VIEW_EVIDENCE')).toBe(true);
  });
  it('full flow: decision -> approval by another actor -> exception -> status, history, evidence row, register', async () => {
    const w = await newDecisionsWorld();
    const id = w.itemId('FINDING_ON_PROJECT', '10001');
    await w.cw.svc.assignItem((await import('../__mocks__/campaign-fixtures')).adminCtx(), w.seeded.id, id, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: actorOf('alice').ref as string }, expectedSeq: 1 });
    toLegacyItem(w.cw.kv, id, [actorOf('alice').ref as string]);   // R77: the decision ports read the stored assignee; seed the stored legacy plain-ACTOR form (see FPRINT report: v2 ACTOR_COMMITTED is not read by decisionPorts)
    const d: any = await w.decide('alice', id); expect(d.ok).toBe(true); d.__id = id;
    expect(d.data.records[0].kind).toBe('DECISION'); expect(d.data.reevaluationTriggers).toEqual(['DECISION_ACCEPT_RISK']);
    const a: any = await w.approve('bob', d); expect(a.ok).toBe(true);
    const e: any = await w.call('ft_createException_v1', 'carol', { reviewItemId: id, decisionRecordId: d.data.primaryRecordId, approvalRecordId: a.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: new Date(w.t.now + 60 * DAY).toISOString(), reviewByUtc: new Date(w.t.now + 20 * DAY).toISOString() });
    expect(e.ok).toBe(true);
    const st = await w.call('ft_getItemStatus_v1', 'alice', { reviewItemId: id });
    expect(st.data).toMatchObject({ riskStatus: 'RISK_ACCEPTED_ACTIVE', exception: { lifecycle: 'ACTIVE' }, decision: { state: 'APPROVED' } });
    const h = await w.call('ft_queryHistory_v1', 'alice', { reviewItemId: id, limit: 2 });
    expect(h.data.items).toHaveLength(2); expect(h.data.nextCursor).toBe('c2'); expect(h.data.total).toBe(3);
    const row = await w.call('ft_getOutcomeEvidenceRow_v1', 'alice', { reviewItemId: id });
    expect(row.data.approval).toMatchObject({ separation: 'SEPARATED', separationVerified: true }); expect(row.data.justificationIncluded).toBe(false);
    const reg = await w.call('ft_getExceptionRegister_v1', 'alice', {});
    expect(reg.data.page.items.find((r: any) => r.reviewItemId === id)).toMatchObject({ state: 'ACTIVE', approverRole: 'APPROVER', scope: 'FINDING_IN_PROJECT', renewalCount: 0 });
    expect(reg.data.scan.complete).toBe(true);
    expect(w.audits.map((x) => x.kind)).toEqual(expect.arrayContaining(['DECISION_RECORD', 'APPROVAL_RECORD', 'EXCEPTION_CREATE']));
    expect(JSON.stringify([d, a, e, st, h, row, reg])).not.toMatch(/Documented business need|SYN_|ap1_/);
  });
});
void baseKey; void candKey; void snapshot; void BOTH;

import { combinedClassification, classificationFor } from '../../src/domain/enterprise/assurance/resolverClassification';
describe('Lane 5 classification gate', () => {
  it('every decisions key is classified by the combined table, with the wrapper the registry uses', () => {
    const rows = enterpriseClassificationRows([decisionsModule]);
    const all = combinedClassification(rows);
    expect(rows).toHaveLength(14);
    for (const r of rows) expect(all.find((x) => x.key === r.key)).toMatchObject({ classification: r.classification, wrapper: r.wrapper });
    expect(classificationFor).toBeTypeOf('function');
  });
  it('the module has no module-level mutable state and no Forge or Jira call (static scan of its sources)', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['src/resolvers/enterprise/modules/decisions.ts', 'src/infra/enterprise/decisionPorts.ts', 'src/infra/enterprise/decisionMaintenance.ts', 'src/infra/enterprise/governanceStore.ts']) {
      const src = readFileSync(f, 'utf8');
      expect(src).not.toMatch(/@forge\/|requestJira|fetch\(|^(let|var) /m);
      expect(src).not.toMatch(/\.delete\(|batchDelete|kvs\.delete/);
    }
  });
});
