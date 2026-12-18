/** Lane 3B: concurrent decisions, ledger integrity and the in-memory store's atomicity. The loser of a race writes nothing. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { VERIFIER, ACTOR_A, ACTOR_B, ACTOR_C, ITEM_1, ctx, harness, DAY } from '../../../__mocks__/decisions-fixtures';

const decisionReq = (h: ReturnType<typeof harness>, over: Record<string, unknown>) => ({
  reviewItemId: ITEM_1, findingId: 'ANYONE_BROWSE', projectId: '10001', outcome: 'DEFER', justification: 'Waiting for the vendor reply this week.', expectedEvidenceContentHash: 'a'.repeat(64), expectedHeadVersion: 0, ...over,
});

describe('concurrent conflicting decisions', () => {
  it('two reviewers deciding at once: exactly one wins, the other gets CONFLICT and writes nothing', async () => {
    const h = harness();
    const [x, y] = await Promise.all([
      h.svc.recordDecision(ctx(ACTOR_A), decisionReq(h, { outcome: 'CONFIRM_ACCESS', idempotencyKey: 'concurrent-key-a1' })),
      h.svc.recordDecision(ctx(ACTOR_B), decisionReq(h, { outcome: 'REVOKE_REQUESTED', idempotencyKey: 'concurrent-key-b1' })),
    ]);
    expect([x.status, y.status].sort()).toEqual(['APPLIED', 'CONFLICT']);
    const loser = x.status === 'CONFLICT' ? x : y;
    expect(loser).toMatchObject({ code: 'VERSION_CONFLICT', primary: null, records: [], headVersion: 1 });
    expect(loser.audit[0]).toMatchObject({ outcome: 'FAILED', reasonCode: 'VERSION_CONFLICT' });
    expect(h.store.keys().filter(k => k.includes(':dec:'))).toHaveLength(1);       // one decision record, not two
    expect(h.store.stats.committed).toBe(1);
    // the loser's idempotency key was never consumed: after refreshing the version it can be retried
    const retry = await h.svc.recordDecision(ctx(x.status === 'CONFLICT' ? ACTOR_A : ACTOR_B), decisionReq(h, { outcome: x.status === 'CONFLICT' ? 'CONFIRM_ACCESS' : 'REVOKE_REQUESTED', idempotencyKey: x.status === 'CONFLICT' ? 'concurrent-key-a1' : 'concurrent-key-b1', expectedHeadVersion: 1 }));
    expect(retry.status).toBe('APPLIED');
    expect(retry.primary!.supersedes).not.toBeNull();
  });
  it('the same request submitted twice at once: one APPLIED, the duplicate is a REPLAY of the stored record (never two records)', async () => {
    const h = harness();
    const req = decisionReq(h, { idempotencyKey: 'duplicate-key-0001' });
    const [x, y] = await Promise.all([h.svc.recordDecision(ctx(ACTOR_A), req), h.svc.recordDecision(ctx(ACTOR_A), { ...req })]);
    expect([x.status, y.status].sort()).toEqual(['APPLIED', 'REPLAY']);
    expect((x.status === 'APPLIED' ? x : y).primary).toEqual((x.status === 'REPLAY' ? x : y).primary);
    expect(h.store.keys().filter(k => k.includes(':dec:'))).toHaveLength(1);
  });
  it('an approval racing a superseding decision: one wins; an approval is never recorded against a superseded decision', async () => {
    const h = harness();
    const d1 = await h.decide();
    const [ap, nd] = await Promise.all([
      h.svc.recordApproval(ctx(ACTOR_B), { subjectKind: 'ITEM', subjectId: ITEM_1, targetRecordId: d1.primary!.recordId, targetContentHash: d1.primary!.contentHash, outcome: 'APPROVED', expectedHeadVersion: 1, idempotencyKey: 'race-approval-001' }),
      h.svc.recordDecision(ctx(ACTOR_C), decisionReq(h, { idempotencyKey: 'race-decision-002', expectedHeadVersion: 1 })),
    ]);
    expect([ap.status, nd.status].sort()).toEqual(['APPLIED', 'CONFLICT']);
    expect(h.store.keys().filter(k => k.includes(':apr:')).length + h.store.keys().filter(k => k.includes(':dec:')).length).toBe(2);
  });
  it('two approvers approving the same decision at once: one APPROVED record', async () => {
    const h = harness();
    const d = await h.decide();
    const mk = (a: any, key: string) => h.svc.recordApproval(ctx(a), { subjectKind: 'ITEM', subjectId: ITEM_1, targetRecordId: d.primary!.recordId, targetContentHash: d.primary!.contentHash, outcome: 'APPROVED', expectedHeadVersion: 1, idempotencyKey: key });
    const [x, y] = await Promise.all([mk(ACTOR_B, 'approver-key-b0001'), mk(ACTOR_C, 'approver-key-c0001')]);
    expect([x.status, y.status].sort()).toEqual(['APPLIED', 'CONFLICT']);
    expect(h.store.keys().filter(k => k.includes(':apr:'))).toHaveLength(1);
  });
  it('a failed transaction leaves no partial state (record without head, or head without record)', async () => {
    const h = harness();
    await h.decide();
    const before = h.store.snapshot();
    const r = await h.decide({ expectedHeadVersion: 5 });
    expect(r.status).toBe('CONFLICT');
    expect(h.store.snapshot()).toEqual(before);
  });
});

describe('ledger integrity fails closed', () => {
  it('a missing record, an altered head, a dangling head entry and invalid JSON all refuse reads and writes', async () => {
    const h = harness();
    await h.decide();
    const keys = h.store.keys();
    const headKey = keys.find(k => k.includes(':head:'))!, recKey = keys.find(k => k.includes(':dec:'))!;
    const headCell = h.store.snapshot()[headKey], recCell = h.store.snapshot()[recKey];

    const bad = async (key: string, value: string, code: string) => {
      const s = new InMemoryGovernanceStore();
      await s.transact(keys.map(k => ({ key: k, expectVersion: null, value: h.store.snapshot()[k].value })));
      await s.transact([{ key, expectVersion: 1, value }]);
      // re-point a fresh service at the damaged store
      const svc = new (h.svc.constructor as any)({ store: s, clock: h.clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => h.items.get(ITEM_1) }, campaigns: { getCampaignSignoff: async () => null }, evidence: { observe: async () => ({ availability: 'MISSING' }) }, config: { sod: { mode: 'SEPARATION_REQUIRED' }, exceptionMaxDurationDays: 90, exceptionMaxReviewIntervalDays: 30, remediationMaxDays: 90, remediationDeadlineDaysBySeverity: {}, verificationMaxAgeMs: 14 * DAY } });
      expect(await svc.getItemStatus(ctx(), ITEM_1)).toMatchObject({ status: 'REFUSED', code });
    };
    const head = JSON.parse(headCell.value);
    await bad(headKey, '{not json', 'LEDGER_HEAD_INVALID');
    await bad(headKey, JSON.stringify({ ...head, version: 9 }), 'LEDGER_HEAD_INVALID');   // headHash no longer matches
    await bad(recKey, '{broken', 'LEDGER_RECORD_INVALID');
    await bad(recKey, JSON.stringify({ ...JSON.parse(recCell.value), payload: { ...JSON.parse(recCell.value).payload, outcome: 'CONFIRM_ACCESS' } }), 'LEDGER_RECORD_INVALID');
  });
  it('a head entry whose record was removed is LEDGER_RECORD_MISSING', async () => {
    const h = harness();
    await h.decide();
    const rec = h.store.keys().find(k => k.includes(':dec:'))!;
    const copy = new InMemoryGovernanceStore();
    const snap = h.store.snapshot();
    await copy.transact(Object.keys(snap).filter(k => k !== rec).map(k => ({ key: k, expectVersion: null, value: snap[k].value })));
    const svc = new (h.svc.constructor as any)({ store: copy, clock: h.clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => h.items.get(ITEM_1) }, campaigns: { getCampaignSignoff: async () => null }, evidence: { observe: async () => ({ availability: 'MISSING' }) }, config: { sod: { mode: 'SEPARATION_REQUIRED' }, exceptionMaxDurationDays: 90, exceptionMaxReviewIntervalDays: 30, remediationMaxDays: 90, remediationDeadlineDaysBySeverity: {}, verificationMaxAgeMs: 14 * DAY } });
    expect(await svc.getItemStatus(ctx(), ITEM_1)).toMatchObject({ status: 'REFUSED', code: 'LEDGER_RECORD_MISSING' });
  });
});

describe('InMemoryGovernanceStore', () => {
  it('is all-or-nothing, create-only on null preconditions, and rejects duplicate keys and oversize values', async () => {
    const s = new InMemoryGovernanceStore();
    expect(await s.transact([{ key: 'a', expectVersion: null, value: '1' }, { key: 'b', expectVersion: null, value: '2' }])).toEqual({ status: 'COMMITTED' });
    expect(await s.transact([{ key: 'c', expectVersion: null, value: '3' }, { key: 'a', expectVersion: null, value: 'x' }])).toEqual({ status: 'CONFLICT', key: 'a' });
    expect(s.keys()).toEqual(['a', 'b']);
    expect(await s.transact([{ key: 'a', expectVersion: 2, value: 'x' }])).toMatchObject({ status: 'CONFLICT' });
    expect(await s.transact([{ key: 'a', expectVersion: 1, value: 'x' }])).toEqual({ status: 'COMMITTED' });
    expect((await s.get('a'))!.version).toBe(2);
    await expect(s.transact([{ key: 'z', expectVersion: null, value: 'a' }, { key: 'z', expectVersion: null, value: 'b' }])).rejects.toThrow('STORE_TRANSACTION_DUPLICATE_KEY');
    await expect(s.transact([{ key: 'z', expectVersion: null, value: 'x'.repeat(240 * 1024 + 1) }])).rejects.toThrow('STORE_VALUE_TOO_LARGE');
    await expect(s.transact([])).rejects.toThrow('STORE_TRANSACTION_SIZE_INVALID');
  });
});
