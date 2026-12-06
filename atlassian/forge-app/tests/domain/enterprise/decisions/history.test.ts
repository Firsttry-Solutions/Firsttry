/** Lane 3B: paged history DTOs and the outcome evidence row for Lane 4 packs (no identifiers, no free text). */
import { describe, it, expect } from 'vitest';
import { pageHistory, actorLabels, OUTCOME_EVIDENCE_ROW_VERSION } from '../../../../src/domain/enterprise/decisions';
import { ACTOR_A, DAY, ITEM_1, ctx, harness, resolvedObs, type Harness } from '../../../__mocks__/decisions-fixtures';

const JUSTIFICATION = 'Documented business need until the migration finishes.';
async function fullFlow(h: Harness) {
  const d = await h.decide({ justification: JUSTIFICATION });
  const a = await h.approve(d);
  const e = await h.grant(d, a);
  return { d, a, e };
}

describe('queryHistory', () => {
  it('pages in append order with an opaque cursor, a bounded limit and a total', async () => {
    const h = harness(); await fullFlow(h);
    const p1 = await h.svc.queryHistory(ctx(), ITEM_1, { cursor: null, limit: 2 });
    expect(p1.status).toBe('OK');
    expect(p1.data!.items.map(i => [i.sequence, i.kind])).toEqual([[1, 'DECISION'], [2, 'APPROVAL']]);
    expect(p1.data).toMatchObject({ total: 3, truncated: false, nextCursor: 'c2' });
    const p2 = await h.svc.queryHistory(ctx(), ITEM_1, { cursor: p1.data!.nextCursor, limit: 2 });
    expect(p2.data!.items.map(i => [i.sequence, i.kind])).toEqual([[3, 'EXCEPTION']]);
    expect(p2.data!.nextCursor).toBeNull();
  });
  it('refuses a malformed cursor, an out-of-range cursor and an invalid limit', async () => {
    const h = harness(); await fullFlow(h);
    for (const [cursor, limit, code] of [['x1', 5, 'PAGE_CURSOR_INVALID'], ['c99', 5, 'PAGE_CURSOR_OUT_OF_RANGE'], [null, 0, 'PAGE_LIMIT_INVALID'], [null, 101, 'PAGE_LIMIT_INVALID'], [null, 1.5, 'PAGE_LIMIT_INVALID']] as const) {
      const r = await h.svc.queryHistory(ctx(), ITEM_1, { cursor, limit } as any);
      expect(r).toMatchObject({ status: 'REFUSED', code: 'PAGE_REQUEST_INVALID', reasons: [code] });
    }
    expect((await h.svc.queryHistory(ctx(), ITEM_1, null as any)).status).toBe('REFUSED');
  });
  it('needs an issued role context; a forged one reads nothing', async () => {
    const h = harness(); await fullFlow(h);
    const gets = h.store.stats.gets;
    expect(await h.svc.queryHistory({ actor: ACTOR_A, roles: ['REVIEWER'] }, ITEM_1, { cursor: null, limit: 5 })).toMatchObject({ status: 'REFUSED', code: 'AUTH_DENIED' });
    expect(h.store.stats.gets).toBe(gets);
    expect(await h.svc.queryHistory(ctx(), 'rvw_bad', { cursor: null, limit: 5 })).toMatchObject({ code: 'REVIEW_ITEM_ID_INVALID' });
  });
  it('an item with no history is an empty page', async () => {
    const h = harness();
    expect((await h.svc.queryHistory(ctx(), ITEM_1, { cursor: null, limit: 5 })).data).toMatchObject({ items: [], total: 0, nextCursor: null });
  });
  it('contains no pseudonym, account id or justification text; actors are pack-local labels', async () => {
    const h = harness(); await fullFlow(h);
    const r = await h.svc.queryHistory(ctx(), ITEM_1, { cursor: null, limit: 10 });
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/ap1_[0-9a-f]{16}/);
    expect(text).not.toContain(JUSTIFICATION);
    expect(r.data!.items.map(i => i.actorLabel)).toEqual(['Actor 1', 'Actor 2', 'Actor 3']);
    expect(r.data!.items[1].summary).toMatchObject({ outcome: 'APPROVED', separation: 'SEPARATED' });
  });
  it('labels are stable across pages and unattributed records are never merged with an actor', async () => {
    const h = harness();
    const d1 = await h.decide({ outcome: 'DEFER', proposedExpiresAtUtc: null }, ctx(ACTOR_A));
    h.clock.t += 1000;
    const d2 = await h.decide({ outcome: 'CONFIRM_ACCESS', proposedExpiresAtUtc: null }, ctx(ACTOR_A));
    const labels = actorLabels([d2.primary!]);
    expect([...labels.values()]).toEqual(['Actor 1']);
    const erased = { ...d1.primary!, actor: { kind: 'NONE', ref: null } } as any;
    expect([...actorLabels([erased, d2.primary!]).values()]).toEqual(['Unattributed', 'Actor 1']);
  });
});

describe('getOutcomeEvidenceRow', () => {
  it('summarises the outcome with hashes and labels, no identifiers, no free text, with the record chain it derives from', async () => {
    const h = harness();
    const { d, a, e } = await fullFlow(h);
    const r = await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1);
    const row = r.data!;
    expect(row).toMatchObject({
      rowVersion: OUTCOME_EVIDENCE_ROW_VERSION, findingId: 'ANYONE_BROWSE', projectId: '10001', riskStatus: 'RISK_ACCEPTED_ACTIVE', justificationIncluded: false,
      baselineEvidence: { snapshotId: '100' }, policyVersion: { policyId: 'pol-access', version: 3 },
      decision: { recordId: d.primary!.recordId, outcome: 'ACCEPT_RISK', state: 'APPROVED', reviewerLabel: 'Reviewer 1' },
      approval: { recordId: a.primary!.recordId, approverLabel: 'Approver 1', separation: 'SEPARATED', separationVerified: true },
      exception: { recordId: e.primary!.recordId, lifecycle: 'ACTIVE', separation: 'SEPARATED' }, remediation: null, verification: null,
    });
    expect(row.records.map(x => x.kind)).toEqual(['DECISION', 'APPROVAL', 'EXCEPTION']);
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/ap1_[0-9a-f]{16}/); expect(text).not.toContain(JUSTIFICATION); expect(text).not.toMatch(/@|accountId|displayName/);
  });
  it('carries remediation state (derived OVERDUE) and the verification evidence reference', async () => {
    const h = harness();
    await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null }); h.clock.t += 1000;
    await h.plan(); h.clock.t += 1000;
    await h.plan({ status: 'PENDING_VERIFICATION' }); h.clock.t += 1000;
    await h.verify(resolvedObs());
    const row = (await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!;
    expect(row.riskStatus).toBe('RESOLVED_VERIFIED');
    expect(row.remediation).toMatchObject({ state: 'VERIFIED', priority: 'HIGH' });
    expect(row.verification).toMatchObject({ outcome: 'VERIFIED', evidenceSnapshotId: '200', evidenceContentHash: 'b'.repeat(64), reasonCodes: [] });
    h.clock.t += 40 * DAY;
    const later = (await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!;
    expect(later.riskStatus).toBe('NOT_VERIFIABLE');        // stale verified evidence is not an all-clear
  });
  it('an item without records yields an open-risk row, not an all-clear', async () => {
    const h = harness();
    const row = (await h.svc.getOutcomeEvidenceRow(ctx(), ITEM_1)).data!;
    expect(row).toMatchObject({ riskStatus: 'RISK_OPEN', decision: null, approval: null, exception: null, remediation: null, verification: null, records: [] });
  });
  it('pageHistory is pure and bounded', () => {
    expect(pageHistory([], { cursor: null, limit: 100 }).ok).toBe(true);
    expect(pageHistory([], { cursor: 'c1', limit: 10 }).errors).toEqual(['PAGE_CURSOR_OUT_OF_RANGE']);
  });
});
