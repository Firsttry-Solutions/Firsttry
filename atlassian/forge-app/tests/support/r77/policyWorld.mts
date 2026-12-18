/** World for the policy-enforcement tests (R77 item 14): the journey world (synthetic Jira, real resolver modules, in-memory stores) PLUS the policy module and the real pump step over the SAME KV. */
import { journeyWorld } from './journeyWorld.mts';
import { policyEnforceModule } from '../../../src/resolvers/enterprise/modules/policyEnforce';
import { evaluatePolicyEnforcementStep } from '../../../src/infra/enterprise/policyEnforceStep';
import { fe, snap } from './policySnap.mts';
import type { FieldEntry } from '../../../src/domain/enterprise/inventory/inventory';

export function policyWorld(over: Parameters<typeof journeyWorld>[0] = {}) {
  const w = journeyWorld(over); const counter = { sets: 0 }; const rawSet = w.kv.set.bind(w.kv); (w.kv as any).set = async (k: string, v: unknown, o?: unknown) => { counter.sets++; return rawSet(k, v, o as never); };
  const pe = async (key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { w.clock.t += 1000; return policyEnforceModule.resolvers[key]({ payload }, w.call(who)); };
  /** the UI's invoke: policy keys go to the policy module, the journey keys to the journey module (the SAME KV) */
  const invoke = (key: string, payload: Record<string, unknown>, who = 1): Promise<any> => (key.startsWith('ft_policyEnforce') ? pe(key, payload, who) : w.invoke(key, payload, who));
  /** stores an inventory snapshot that mirrors the synthetic Jira (custom fields, screens count from its screens) with optional overrides per field id */
  const seed = (id: string, at: string, over2: Record<string, Partial<FieldEntry>> = {}, extra: Parameters<typeof snap>[4] = {}) => snap(w.kv, id, at,
    [...w.jira.fields.entries()].filter(([, f]) => f.state === 'ACTIVE').map(([fid, f]) => fe(fid, f.name, { t: f.type, s: f.screens.length, x: f.contexts.length, ...(over2[fid] ?? {}) })), extra);
  const step = () => evaluatePolicyEnforcementStep({ kv: w.kv, clock: { nowMs: () => w.clock.t } as never });
  return { ...w, pe, invoke, seed, step, counter };
}
export type PolicyWorld = ReturnType<typeof policyWorld>;
