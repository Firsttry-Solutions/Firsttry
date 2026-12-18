/**
 * R75 measurement HARNESS (counting storage + counting fake Jira + serialized response bytes + wall time in the harness). Counts EVERYTHING one list invocation does, not only the visible rows.
 * Results are HARNESS numbers: in-memory storage and a fake Jira have no latency, so wall time here is CPU only. Hosted Forge resource use / invocation duration is UNVERIFIED (see docs/enterprise/REMEDIATION_LIST_MEASUREMENTS.md).
 * Output lines start with "MEASURE " (JSON). The assertions are sanity bounds, not performance claims.
 */
import { describe, it, expect } from 'vitest';
import { LIMITS, RemediationDiscoveryService, type IssueView } from '../../../../src/domain/enterprise/remediationDiscovery';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { ctx, item, resolvedObs, ACTOR_A, VERIFIER, T0, DAY } from '../../../__mocks__/decisions-fixtures';
import { listWorld } from '../../../support/enterprise/remediationListWorld.mts';

const marker = (id: string, findingId: string): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary: 'task', statusCategory: 'TODO', resolved: false, markers: [{ source: 'LABEL', findingId, evidenceHash: null }] });
const emit = (row: Record<string, unknown>): void => { console.log('MEASURE ' + JSON.stringify(row)); };
const slim = (c: any) => ({ storageReads: c.storageReads, storageWrites: c.storageWrites, listCalls: c.storageListCalls, historyReads: c.historyReads, jiraSearch: c.jiraSearch, jiraBatched: c.jiraBatchedSearch, jiraDirectReads: c.jiraGet, jiraProjectKey: c.jiraProjectKey });

describe('R75 measurement harness (real campaign + real resolver module)', () => {
  for (const n of [20, 300, 990]) {
    it(`${n}-item campaign: page 1 cold (nothing linked), page 2, and page 1 with all 8 rows linked`, async () => {
      const w = await listWorld(n); w.reset();
      const p1 = await w.call(); expect(p1.result.ok).toBe(true);
      emit({ campaignItems: w.campaignItems, scenario: 'page1-unlinked', visibleRows: p1.result.data.rows.length, ...slim(p1.counts), responseBytes: p1.bytes, wallMs: Math.round(p1.ms), truncated: p1.result.data.truncated });
      if (p1.result.data.nextCursor) { w.reset(); const p2 = await w.call(p1.result.data.nextCursor); emit({ campaignItems: w.campaignItems, scenario: 'page2-unlinked', visibleRows: p2.result.data.rows.length, ...slim(p2.counts), responseBytes: p2.bytes, wallMs: Math.round(p2.ms), truncated: p2.result.data.truncated }); }
      const ids = p1.result.data.rows.map((r: { reviewItemId: string; findingId: string }) => ({ id: r.reviewItemId, f: r.findingId }));
      [...new Set(ids.map((x: { f: string }) => x.f))].forEach((f, i) => w.issues.push(marker(String(100 + i), f as string)));   // one marker task per DISTINCT finding id (two markers would be ambiguous)
      for (const x of ids) await w.discover(x.id);
      w.reset(); const p1l = await w.call(); expect(p1l.result.ok).toBe(true);
      emit({ campaignItems: w.campaignItems, scenario: 'page1-8-linked', visibleRows: p1l.result.data.rows.length, linkedRows: p1l.result.data.rows.filter((r: { checked: string }) => r.checked === 'LINKED').length, ...slim(p1l.counts), responseBytes: p1l.bytes, wallMs: Math.round(p1l.ms), truncated: p1l.result.data.truncated });
      expect(p1.counts.jiraSearch + p1.counts.jiraGet).toBeLessThanOrEqual(LIMITS.LIST_VIEW_REQUESTS);
    }, 60_000);
  }
  it('5000-finding campaign: NOT constructible as a real campaign (campaign payload maxItems 1000, descriptor findings maxItems 500); service-level run over a stubbed index shows the cap, truncation and Jira cost', async () => {
    const calls = { search: 0, batched: 0, get: 0 }; const store = new InMemoryGovernanceStore();
    const sev = ['HIGH', 'MEDIUM', 'LOW', 'INFO'];
    const entries = Array.from({ length: 5000 }, (_, i) => ({ reviewItemId: `rvw_${i.toString(16).padStart(32, '0')}`, findingId: `FND_${i}`, projectId: '10001', severity: sev[i % 4], exposure: i % 3, reviewable: true, notReviewableReasons: [] as string[] }));
    const kept = entries.slice(0, LIMITS.LIST_MAX_SCAN);
    const svc = new RemediationDiscoveryService({
      store, clock: { nowMs: () => T0 }, auth: VERIFIER, reviewItems: { getReviewItem: async () => null }, evidence: { observe: async () => resolvedObs() as never }, verificationMaxAgeMs: 14 * DAY, findingTitle: (id) => id.toLowerCase(),
      issues: { async search(q) { calls.search++; if (q.findingIds) calls.batched++; return { outcome: 'OK', issues: [], nextCursor: null }; }, async getIssue() { calls.get++; return { outcome: 'NOT_VISIBLE_OR_GONE' }; } },
      findingList: { index: async () => ({ campaignId: 'cmp_x', entries: kept, campaignItems: 5000, unreadable: 0, truncated: true }), hydrate: async (ids) => new Map(ids.map((id) => { const e = entries.find((x) => x.reviewItemId === id)!; return [id, { item: item({ reviewItemId: id, findingId: e.findingId, campaignId: 'cmp_x' } as never), severity: e.severity, exposure: e.exposure, decided: false }]; })) },
    });
    const t0 = performance.now(); const o = await svc.list(ctx(ACTOR_A, ['AUDITOR'], { capabilities: ['VIEW_CAMPAIGNS'] }), {}); const ms = performance.now() - t0;
    emit({ campaignItems: 5000, scenario: 'page1-stubbed-index', visibleRows: o.data!.rows.length, total: o.data!.total, truncated: o.data!.truncated, coverageComplete: o.data!.coverage.complete, jiraSearch: calls.search, jiraBatched: calls.batched, jiraDirectReads: calls.get, responseBytes: Buffer.byteLength(JSON.stringify(o.data)), wallMs: Math.round(ms), storageReads: 'n/a (port stubbed)' });
    expect(o.data!.truncated).toBe(true); expect(o.data!.total).toBe(LIMITS.LIST_MAX_SCAN); expect(o.data!.coverage.complete).toBe(false);
  });
});
