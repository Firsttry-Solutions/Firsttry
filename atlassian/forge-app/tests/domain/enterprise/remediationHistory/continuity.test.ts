/** R75 D: one authoritative remediation state per stable finding+resource identity; a stale campaign review item must never overwrite newer shared decisions. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, type IssueDiscoveryPort, type IssueView, type LinkLedger } from '../../../../src/domain/enterprise/remediationDiscovery';
import { sha256Hex } from '../../../../src/domain/enterprise/canonical';
import { remediationLinkKey } from '../../../../src/domain/enterprise/storageKeys';
import { ctx, item, resolvedObs, ACTOR_A, ACTOR_B, VERIFIER, ITEM_1, ITEM_2, T0, DAY } from '../../../__mocks__/decisions-fixtures';

const FINDING = 'ANYONE_BROWSE';
const mk = (id: string, over: Partial<IssueView> = {}): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary: 'fix', statusCategory: 'TODO', resolved: false, markers: [], ...over });
const scopeKeyOf = (scope: string) => remediationLinkKey(`fsc_${sha256Hex(`${FINDING}|10001|${scope}`).slice(0, 32)}`);

export function rig(o: { scopeOf?: (id: string) => string | null; hook?: { onRead?: (id: string) => Promise<void> } } = {}) {
  const store = new InMemoryGovernanceStore(); const clock = { now: T0, nowMs() { return this.now; } };
  const issues = [mk('11'), mk('12')]; const hook = o.hook ?? {};
  const port: IssueDiscoveryPort = {
    async search() { return { outcome: 'OK', issues: [], nextCursor: null }; },
    async getIssue(id) { await hook.onRead?.(id); const i = issues.find(x => x.issueId === id); return i ? { outcome: 'VISIBLE', issue: { ...i } } : { outcome: 'NOT_VISIBLE_OR_GONE' }; },
  };
  const items = new Map([[ITEM_1, item({ reviewItemId: ITEM_1, findingId: FINDING, campaignId: 'cmp_1' } as never)], [ITEM_2, item({ reviewItemId: ITEM_2, findingId: FINDING, campaignId: 'cmp_2' } as never)]]);
  const svc = (extra: Record<string, unknown> = {}) => new RemediationDiscoveryService({
    store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async (id) => items.get(id) ?? null }, evidence: { observe: async () => resolvedObs() as never },
    issues: port, findingTitle: (id) => id.toLowerCase(), verificationMaxAgeMs: 14 * DAY, findingScope: async (it) => (o.scopeOf ? o.scopeOf(it.reviewItemId) : 'res'), ...extra,
  } as never);
  const who = (a = ACTOR_A) => ctx(a, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
  const state = async (scope = 'res'): Promise<LinkLedger> => JSON.parse((await store.get(scopeKeyOf(scope)))!.value);
  return { store, clock, svc, who, hook, state };
}

describe('D: stale review item vs shared finding-scope state', () => {
  it('REPRODUCTION: a stale campaign-1 confirm must not overwrite the newer campaign-2 confirm+reject of the same finding (compare-and-set on the authoritative state)', async () => {
    const r = rig();
    // campaign 1 starts confirming issue 11: it has loaded an EMPTY state and is waiting on the viewer read of the issue
    r.hook.onRead = async () => {
      r.hook.onRead = undefined;
      // meanwhile campaign 2 (same finding + resource) confirms and then rejects the association
      expect((await r.svc().confirmLink(r.who(ACTOR_B), { reviewItemId: ITEM_2, issueId: '11', idempotencyKey: 'confirm-key-0009' })).status).toBe('OK');
      expect((await r.svc().rejectLink(r.who(ACTOR_B), { reviewItemId: ITEM_2, idempotencyKey: 'reject-key-0001' })).status).toBe('OK');
    };
    const stale = await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' });
    const s = await r.state();
    expect(s.rejected).toContain('11');                                   // the newer rejection survives
    expect(s.links.filter(l => !l.retired)).toHaveLength(0);              // no stale link resurrected
    expect(['CONFLICT', 'REFUSED']).toContain(stale.status);              // the stale writer is refused, never silently wins
  });
  it('different resource scope = different identity: no cross-talk', async () => {
    const r = rig({ scopeOf: (id) => (id === ITEM_1 ? 'group-a' : 'group-b') });
    await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' });
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_2 });
    expect(d.data!.task).toBeNull(); expect(d.data!.state).toBe('NO_LINK');
  });
});
