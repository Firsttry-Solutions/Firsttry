/** Rig for Integration A tests: a harness world with the REAL adapters (createForgeKvStore with entity routing, createChainPort over hashChain on the same FakeKvs). */
import { createWorld, generateTenant, WhereConditions, Filter, FilterConditions } from '../scale/index.mts';
import { createForgeKvStore } from '../../../src/infra/enterprise/forgeKvs';
import { EntityStore } from '../../../src/infra/enterprise/entityStore';
import { createChainPort } from '../../../src/infra/enterprise/chainAdapter';
import { withEntityQuery } from './entityQuery.mts';
import { NO_ACTOR } from '../../../src/domain/enterprise/actorRef';
import type { PublicationDeps, Fence } from '../../../src/domain/enterprise/kvPort';

export function mkRtWorld(vi: any, seed = 'rtA', startIso = '2026-12-05T10:05:00.000Z') {
  vi.useFakeTimers({ toFake: ['Date'] });
  const w: any = createWorld({ tenant: generateTenant('small', { seed }), startMs: Date.parse(startIso), onTick: (ms: number) => vi.setSystemTime(ms), autoDrive: true });
  vi.setSystemTime(w.clock.now());
  return w;
}
export function realKv(w: any) {
  const api = withEntityQuery(w.kvs);
  const entities = new EntityStore({ kvs: api, Filter: Filter as any, FilterConditions: FilterConditions as any });
  return { kv: createForgeKvStore(api, WhereConditions.beginsWith, { entities, metadataExpire: 'EXPIRE_TIME' }), entities, api };
}
export function realDeps(w: any, fence: Fence, extra: Partial<PublicationDeps> = {}): PublicationDeps {
  const clock = { nowMs: () => w.clock.now() };
  return { kv: realKv(w).kv, fence, chain: createChainPort({ clock }), clock, actor: NO_ACTOR, ...extra };
}
