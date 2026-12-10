import { createWorld, customSpec, WhereConditions, type World } from '../../../support/scale/index.mts';
import { forgeKvsAdapter, type KvStore } from '../../../../src/domain/enterprise/kvPort';
import { evaluateAndPersist, type LedgerDeps, type PersistResult } from '../../../../src/domain/enterprise/exceptions/ledgerStore';
import type { Observation, ObservedFinding } from '../../../../src/domain/enterprise/exceptions';
import { findingIdentityOf } from '../../../../src/resolvers/findingLifecycle';
import { CTX, T, obs } from './hardeningFixtures.mts';

export const mkWorld = (): World => createWorld({ tenant: customSpec('small', { name: 'exl', users: 5, projects: 1, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never, startMs: Date.parse('2026-11-01T00:00:00.000Z'), autoDrive: false });
export const kvOf = (w: World): KvStore => forgeKvsAdapter(w.kvs.kvs, WhereConditions.beginsWith);
export const PREFIX = 'ft:gov:v1:exl:';
/** n findings with distinct projects; severity by modulo so a known number are critical-class. */
export const gen = (n: number, offset = 0, over: (i: number) => Partial<ObservedFinding> = () => ({})): ObservedFinding[] =>
  Array.from({ length: n }, (_, i) => ({ findingId: 'ANYONE_BROWSE', projectId: `P${offset + i}`, severity: (offset + i) % 1000 === 0 ? 'HIGH' : 'LOW', exposure: 1 + ((offset + i) % 5), facts: { grants: [`g${(offset + i) % 7}`, 'a'] }, ...over(offset + i) }) as ObservedFinding);
export const observation = (runId: string, day: number, findings: ObservedFinding[], over: Partial<Observation> = {}): Observation => obs(runId, day, findings, over);
export const keyOf = (f: ObservedFinding): string => findingIdentityOf(f.findingId, f.projectId);
/** Runs evaluateAndPersist inside a simulated async invocation, repeating until it is no longer IN_PROGRESS. Returns every result. */
export async function drive(w: World, deps: LedgerDeps, o: Observation, max = 40): Promise<{ results: PersistResult[]; last: PersistResult }> {
  const results: PersistResult[] = [];
  for (let i = 0; i < max; i++) {
    const out = await w.runAsync(() => evaluateAndPersist(deps, o), { limitMs: 600_000 });
    if (out.status !== 'COMPLETED') throw new Error(`invocation ${out.status}: ${String((out.error as Error | undefined)?.message ?? out.killedReason)}`);
    results.push(out.value as PersistResult);
    if ((out.value as PersistResult).status === 'RATE_LIMITED') { await w.advance(61_000); continue; }   // the pump runs at most hourly: let the per-minute KVS window pass
    if ((out.value as PersistResult).status !== 'IN_PROGRESS') break;
  }
  return { results, last: results[results.length - 1] };
}
export const depsOf = (w: World, extra: Partial<LedgerDeps> = {}): LedgerDeps => ({ kv: kvOf(w), ctx: CTX({ severities: ['CRITICAL'] }), ...extra });
export { T };
