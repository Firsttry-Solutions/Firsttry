/**
 * R75 list harness: a REAL campaign (created and materialised through the campaign service, N finding items with chosen severities) read through the REAL remediation resolver module
 * (ft_remDiscover_v1 list mode) with counting storage and a counting fake Jira. Synthetic data only. Counts EVERYTHING the invocation does, not only the visible rows.
 */
import { newWorld, seedCampaign, adminCtx, mkDescriptor, mkProject } from '../../__mocks__/campaign-fixtures';
import { InMemoryGovernanceStore } from '../../../src/domain/enterprise/decisions';
import { createRemediationModule } from '../../../src/resolvers/enterprise/modules/remediation';
import { loadCampaignRecord, loadItemRecord, findingIdOfItem } from '../../../src/infra/enterprise/decisionPorts';
import { campaignPayloadOf, itemPayloadOf } from '../../../src/domain/enterprise/campaigns/payloads';
import { familyForKey } from '../../../src/domain/enterprise/storageKeys';
import type { IssueView } from '../../../src/domain/enterprise/remediationDiscovery';
import { ctx, ACTOR_A, VERIFIER, T0 } from '../../__mocks__/decisions-fixtures';

export interface Counts { storageBytesRead: number; storageReads: number; storageWrites: number; storageListCalls: number; readsByFamily: Record<string, number>; historyReads: number; jiraSearch: number; jiraBatchedSearch: number; jiraGet: number; jiraProjectKey: number }
export const zero = (): Counts => ({ storageBytesRead: 0, storageReads: 0, storageWrites: 0, storageListCalls: 0, readsByFamily: {}, historyReads: 0, jiraSearch: 0, jiraBatchedSearch: 0, jiraGet: 0, jiraProjectKey: 0 });

export interface ListWorld {
  call(page?: string | null): Promise<{ result: any; counts: Counts; bytes: number; ms: number }>;
  /** Per-finding discovery (links the unique marker task as the invoking viewer). */
  discover(reviewItemId: string): Promise<any>;
  kv: { tamper(key: string, value: string): void; kv: { listByPrefix(p: string): string[]; get(k: string): string | null } }; campaignItems: number; campaignId: string; itemOrder: Array<{ reviewItemId: string; findingId: string }>; issues: IssueView[]; jira: { unavailable: boolean; hidden: Set<string> };
  governance: InMemoryGovernanceStore; counts: Counts; reset(): void;
}

/**
 * A campaign of exactly n FINDING items: min(n,500) findings (the descriptor schema allows 500) FND_0000.., the first n-500 of them on two projects. severityOf(findingId): HIGH|MEDIUM|LOW|INFO
 * (the evidence schema's severities). Campaign payloads hold at most 1000 items, so n <= 1000 is the largest real campaign.
 */
export async function listWorld(n: number, severityOf: (findingId: string) => string = () => 'MEDIUM'): Promise<ListWorld> {
  const w = newWorld(); const f = Math.min(n, 500);
  const descriptor = mkDescriptor({
    projects: [mkProject('10001'), mkProject('10002')],
    findings: Array.from({ length: f }, (_, i) => { const id = `FND_${String(i).padStart(4, '0')}`; return { findingId: id, type: 'PUBLIC_PROJECT_ACCESS', severity: severityOf(id), projectIds: i < n - f ? ['10001', '10002'] : ['10001'] }; }),
    siteAdministrators: null,
  } as never);
  const { id } = await seedCampaign(w, { descriptor, scope: { projectIds: null, grantKinds: ['PUBLIC'], findingTypes: ['PUBLIC_PROJECT_ACCESS'] } });
  const tr = await w.svc.transitionCampaign(adminCtx(), id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 } as never); if (!tr.ok) throw new Error('activate ' + JSON.stringify(tr));
  const counts = zero();
  const bytesOf = (v: unknown): number => (v === undefined || v === null ? 0 : Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v), 'utf8'));
  const note = (key: string, value?: unknown): void => { counts.storageReads++; counts.storageBytesRead += bytesOf(value); const f = familyForKey(key) ?? 'OTHER'; counts.readsByFamily[f] = (counts.readsByFamily[f] ?? 0) + 1; if (/hist|remediation:/.test(key) || f === 'REMEDIATION' || f === 'LINEAGE_HEAD' && /remediation/.test(key)) counts.historyReads++; };
  const inner = new InMemoryGovernanceStore();
  const governance = new Proxy(inner, { get(t, p, r) {
    if (p === 'get') return async (k: string) => { const v = await t.get(k); note(k, v); return v; };
    if (p === 'transact') return async (ws: readonly { key: string }[]) => { counts.storageWrites += ws.length; return t.transact(ws as never); };
    return Reflect.get(t, p, r);
  } }) as InMemoryGovernanceStore;
  const campaigns = { get: async (k: string) => { const v = await w.kv.get(k); note(k, v); return v; }, listKeys: async (p: string, c: string | null, l: number) => { counts.storageListCalls++; return w.kv.listKeys(p, c, l); } };
  const kv = { get: async (k: string) => { note(k); return undefined; }, set: async () => { counts.storageWrites++; }, delete: async () => { counts.storageWrites++; }, list: async () => ({ items: [], next: null }) };
  const issues: IssueView[] = []; const jira = { unavailable: false, hidden: new Set<string>() };
  const reader = {
    async projectKey() { counts.jiraProjectKey++; return 'K10001'; },
    async search(q: { findingIds?: readonly string[]; findingId: string; source?: string }) {
      counts.jiraSearch++; if (q.findingIds) counts.jiraBatchedSearch++;
      if (jira.unavailable) return { outcome: 'UNAVAILABLE' as const, code: 'WAIT_QUOTA_TENANT_QUOTA' };
      const ids = q.findingIds ?? [q.findingId];
      return { outcome: 'OK' as const, issues: q.source === 'CONTEXT' || q.source === 'RELATED' ? [] : issues.filter((i) => !jira.hidden.has(i.issueId) && i.markers.some((m) => ids.includes(m.findingId))), nextCursor: null };
    },
    async getIssue(issueId: string) {
      counts.jiraGet++; if (jira.unavailable) return { outcome: 'UNAVAILABLE' as const, code: 'WAIT_QUOTA_TENANT_QUOTA' };
      const i = issues.find((x) => x.issueId === issueId); return i && !jira.hidden.has(issueId) ? { outcome: 'VISIBLE' as const, issue: { ...i } } : { outcome: 'NOT_VISIBLE_OR_GONE' as const };
    },
  };
  const mod = createRemediationModule((() => reader) as never, { emitAudit: () => undefined });
  const clock = { nowMs: () => T0 };
  const deps = { kv, clock, governance, campaigns } as never;
  const rec = await loadCampaignRecord(campaigns, id); const ids = [...campaignPayloadOf(rec!).itemRecordIds];
  const itemOrder: Array<{ reviewItemId: string; findingId: string }> = [];
  for (const rid of ids) { const ir = itemPayloadOf((await loadItemRecord(w.kv, rid))!); itemOrder.push({ reviewItemId: rid, findingId: findingIdOfItem(ir.itemKey, ir.itemType, ir.evidenceSupport) }); }
  return {
    kv: w.kv as never, campaignItems: ids.length, campaignId: id, itemOrder, issues, jira, governance: inner, counts,
    reset() { Object.assign(counts, zero()); },
    async discover(reviewItemId: string) {
      const call = { deps, key: 'ft_remDiscover_v1', capability: 'VIEW_CAMPAIGNS', auth: ctx(ACTOR_A, ['AUDITOR'], { capabilities: ['VIEW_CAMPAIGNS'] }), verifier: VERIFIER, attribution: null } as never;
      return mod.resolvers.ft_remDiscover_v1({ payload: { reviewItemId } }, call);
    },
    async call(page: string | null = null) {
      const request = { payload: page ? { list: true, page } : { list: true } };
      const call = { deps, key: 'ft_remDiscover_v1', capability: 'VIEW_CAMPAIGNS', auth: ctx(ACTOR_A, ['AUDITOR'], { capabilities: ['VIEW_CAMPAIGNS'] }), verifier: VERIFIER, attribution: null } as never;
      const t0 = performance.now(); const result = await mod.resolvers.ft_remDiscover_v1(request, call) as any; const ms = performance.now() - t0;
      return { result, counts: JSON.parse(JSON.stringify(counts)) as Counts, bytes: Buffer.byteLength(JSON.stringify(result)), ms };
    },
  };
}
