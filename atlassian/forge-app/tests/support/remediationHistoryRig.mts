/** Shared test rig for the R75 durable-history tests: service over an in-memory entity store, injectable faults, real actor-link attestor over a tiny KvStore. Synthetic data only. */
import { InMemoryGovernanceStore, type GovernanceStore } from '../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, type IssueDiscoveryPort, type IssueView, type LinkLedger } from '../../src/domain/enterprise/remediationDiscovery';
import type { Attestor } from '../../src/domain/enterprise/remediationHistory';
import { buildActorLink } from '../../src/domain/enterprise/actorLink';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import type { KvStore } from '../../src/domain/enterprise/kvPort';
import { sha256Hex } from '../../src/domain/enterprise/canonical';
import { remediationLinkKey } from '../../src/domain/enterprise/storageKeys';
import { ctx, item, resolvedObs, ACTOR_A, VERIFIER, ITEM_1, ITEM_2, T0, DAY } from '../__mocks__/decisions-fixtures';

export const FINDING = 'ANYONE_BROWSE';
export const mk = (id: string, over: Partial<IssueView> = {}): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary: 'fix', statusCategory: 'TODO', resolved: false, markers: [], ...over });
export const scopeId = (scope: string) => `fsc_${sha256Hex(`${FINDING}|10001|${scope}`).slice(0, 32)}`;
export const scopeKeyOf = (scope: string) => remediationLinkKey(scopeId(scope));

/** Fault injection around the store: throw before applying (nothing written) or after applying (acknowledgement lost). */
export class FaultStore implements GovernanceStore {
  failBefore = 0; failAfter = 0; writes = 0;
  constructor(readonly inner = new InMemoryGovernanceStore()) {}
  get(k: string) { return this.inner.get(k); }
  async transact(w: Parameters<GovernanceStore['transact']>[0]) {
    if (this.failBefore > 0) { this.failBefore--; throw new Error('KILLED_BEFORE_COMMIT'); }
    const r = await this.inner.transact(w); if (r.status === 'COMMITTED') this.writes++;
    if (this.failAfter > 0) { this.failAfter--; throw new Error('KILLED_AFTER_COMMIT'); }
    return r;
  }
}
export function memKv(): KvStore & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return { map, async get(k) { return map.get(k); }, async set(k, v, o) { if (o?.failIfExists && map.has(k)) throw new Error('EXISTS'); map.set(k, structuredClone(v)); }, async delete(k) { map.delete(k); },
    async list(p, c, n) { const ks = [...map.keys()].filter(k => k.startsWith(p)).sort(); const from = c ? Number(c) : 0; return { keys: ks.slice(from, from + n), nextCursor: from + n < ks.length ? String(from + n) : null }; } };
}
/** The production attestor's contract (resolvers/enterprise/modules/remediation.ts actorAttestor) over a memKv; the nonce differs per call (the production sealer key is per invocation). */
export function attestorOver(kv: KvStore): Attestor {
  let n = 0;
  return { async bind(recordId, actor) {
    const links = createActorLinkStore(kv); const l = buildActorLink(recordId, actor, sha256Hex(`nonce-${++n}-${recordId}`).slice(0, 32)); if (!l) return null;
    if ((await links.put(l)) === 'CREATED') return l.nonce; const cur = await links.get(recordId); return cur && cur.actorRef === actor.ref ? cur.nonce : null;
  } };
}

export interface RigOpts { scopeOf?: (id: string) => string | null; store?: GovernanceStore; issueCount?: number; attest?: Attestor | null; identityPersisted?: () => boolean }
export function rig(o: RigOpts = {}) {
  const store = o.store ?? new InMemoryGovernanceStore(); const clock = { now: T0, nowMs() { return this.now; } };
  const issues = Array.from({ length: o.issueCount ?? 2 }, (_, i) => mk(String(11 + i)));
  const hook: { onRead?: (id: string) => Promise<void> } = {};
  const port: IssueDiscoveryPort = {
    async search() { return { outcome: 'OK', issues: [], nextCursor: null }; },
    async getIssue(id) { await hook.onRead?.(id); const i = issues.find(x => x.issueId === id); return i ? { outcome: 'VISIBLE', issue: { ...i } } : { outcome: 'NOT_VISIBLE_OR_GONE' }; },
  };
  const items = new Map([[ITEM_1, item({ reviewItemId: ITEM_1, findingId: FINDING, campaignId: 'cmp_1' } as never)], [ITEM_2, item({ reviewItemId: ITEM_2, findingId: FINDING, campaignId: 'cmp_2' } as never)]]);
  const kv = memKv(); const attest = o.attest === undefined ? attestorOver(kv) : o.attest ?? undefined;
  const svc = () => new RemediationDiscoveryService({
    store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async (id) => items.get(id) ?? null }, evidence: { observe: async () => resolvedObs() as never },
    issues: port, findingTitle: (id) => id.toLowerCase(), verificationMaxAgeMs: 14 * DAY, findingScope: async (it) => (o.scopeOf ? o.scopeOf(it.reviewItemId) : 'res'),
    ...(attest ? { attest } : {}), ...(o.identityPersisted ? { identityPersisted: o.identityPersisted } : {}),
  } as never);
  const who = (a = ACTOR_A) => ctx(a, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
  const state = async (scope = 'res'): Promise<LinkLedger> => JSON.parse((await store.get(scopeKeyOf(scope)))!.value);
  return { store, clock, svc, who, hook, state, kv, items, issues };
}
