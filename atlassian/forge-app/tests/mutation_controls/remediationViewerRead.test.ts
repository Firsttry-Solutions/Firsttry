/** R76 mutation controls (survivors M02, M05, M06 of tools/mutation): viewer-read verification of auto-links, recomputation after a permission race, and viewer authority of the batched list search. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, ledgerKey, type IssueDiscoveryPort, type IssueView, type IssueRead, type ListedFinding } from '../../src/domain/enterprise/remediationDiscovery';
import { ctx, item, resolvedObs, ACTOR_A, VERIFIER, ITEM_1, T0, DAY } from '../__mocks__/decisions-fixtures';

const mk = (id: string, summary: string, over: Partial<IssueView> = {}): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary, statusCategory: 'TODO', resolved: false, markers: [{ source: 'PROPERTY', findingId: 'ANYONE_BROWSE', evidenceHash: null }], ...over });
const who = () => ctx(ACTOR_A, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
const clock = { now: T0, nowMs() { return this.now; } };
const svcOf = (store: InMemoryGovernanceStore, port: IssueDiscoveryPort) => new RemediationDiscoveryService({
  store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => resolvedObs() as never }, issues: port, findingTitle: () => 'Anyone logged in can browse project', verificationMaxAgeMs: 14 * DAY });

describe('auto-link needs a viewer-verified candidate (M02)', () => {
  it('a candidate whose direct viewer read is UNAVAILABLE (transient) is never auto-linked', async () => {
    const store = new InMemoryGovernanceStore();
    const port: IssueDiscoveryPort = { async search() { return { outcome: 'OK', issues: [mk('1', 'x')], nextCursor: null }; }, async getIssue(): Promise<IssueRead> { return { outcome: 'UNAVAILABLE', code: 'HTTP_503' }; } };
    const out = await svcOf(store, port).discover(who(), { reviewItemId: ITEM_1 });
    expect(out.reevaluationTriggers).toEqual([]);
    expect(await store.get(ledgerKey(ITEM_1))).toBeNull();
    expect(out.data!.candidates).toEqual([]);
  });
});

describe('permission race recomputes the correlation over what the viewer can read now (M05)', () => {
  it('two explicit claimants, one hidden from the viewer: the visible one is linked (not left AMBIGUOUS) and the hidden one is never shown', async () => {
    const store = new InMemoryGovernanceStore();
    const port: IssueDiscoveryPort = {
      async search() { return { outcome: 'OK', issues: [mk('1', 'secret'), mk('2', 'visible')], nextCursor: null }; },
      async getIssue(id): Promise<IssueRead> { return id === '1' ? { outcome: 'NOT_VISIBLE_OR_GONE' } : { outcome: 'VISIBLE', issue: mk('2', 'visible') }; },
    };
    const out = await svcOf(store, port).discover(who(), { reviewItemId: ITEM_1 });
    expect(out.reevaluationTriggers).toContain('REMEDIATION_TASK_LINKED_EXPLICIT');
    expect(out.data!.task!.issueKey).toBe('SEC-2');
    expect(JSON.stringify(out)).not.toMatch(/SEC-1|secret/);
  });
});

describe('batched list search is viewer-authority only (M06)', () => {
  it('an issue stamped with another authority in the batched search is refused loudly', async () => {
    const rid = (n: number) => `rvw_${n.toString(16).padStart(32, '0')}`;
    const lf = (n: number): ListedFinding => ({ item: item({ reviewItemId: rid(n), findingId: `FND_${n}`, campaignId: 'cmp_1' } as never), severity: 'MEDIUM', exposure: 1, decided: false });
    const fs = [1, 2, 3, 4].map(lf);
    const port: IssueDiscoveryPort = {
      async search(q) { return q.findingIds ? { outcome: 'OK', issues: [{ ...mk('9', 'x', { markers: [] }), authority: 'APP' } as never], nextCursor: null } : { outcome: 'OK', issues: [], nextCursor: null }; },
      async getIssue(): Promise<IssueRead> { return { outcome: 'NOT_VISIBLE_OR_GONE' }; },
    };
    const store = new InMemoryGovernanceStore();
    const svc = new RemediationDiscoveryService({ store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async (id) => fs.find(f => f.item.reviewItemId === id)?.item ?? null }, evidence: { observe: async () => resolvedObs() as never },
      issues: port, findingTitle: (id) => id.toLowerCase(), verificationMaxAgeMs: 14 * DAY, findingScope: async () => 'res', findingList: { findings: async () => ({ campaignId: 'cmp_1', findings: fs, truncated: false }) } });
    await expect(svc.list(who(), {})).rejects.toThrow('DISCOVERY_AUTHORITY_NOT_PROVEN');
  });
});
