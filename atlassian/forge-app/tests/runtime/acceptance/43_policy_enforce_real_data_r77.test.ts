/**
 * R77 item 14 follow-up: PE_NO_PUBLIC_GRANTS on REAL stored data. The production descriptor is the existing deepDescriptor (committed deep run -> per-project browse/administer facts), through
 * the full collection pipeline over a synthetic tenant with planted public projects; no new Jira call or scope. Incomplete data stays NOT_EVALUATED.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { buildEnforcementPolicy } from '../../../src/domain/enterprise/opintel/policyEnforcement';
import { savePolicy, latestEvaluation } from '../../../src/infra/enterprise/policyEnforceStore';
import { evaluatePolicyEnforcementStep } from '../../../src/infra/enterprise/policyEnforceStep';
import { NO_ACTOR } from '../../../src/domain/enterprise/actorRef';
import { listRecommendations } from '../../../src/infra/enterprise/opintelStore';

const who = { accountId: 'SYN_admin' };
const spec = (over: Record<string, unknown> = {}) => customSpec('small', { name: 'pe-real', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0, ...over } as never);
async function full(a: any, req: string) { for (let i = 0; i < 60; i++) { const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return; await a.rt.world.advance(30_000); } }
async function setup(over: Record<string, unknown>) {
  const a = makeAcceptance({ identity: 'ON', tenant: spec(over) as never }) as any; await full(a, 'pe-real-00001');
  const inv = await a.call('ft_collectInventory_v1', { clientRequestId: 'pe-inv-0001' }, who); expect(inv.ok, JSON.stringify(inv).slice(0, 300)).toBe(true);
  const p = buildEnforcementPolicy([{ ruleId: 'PE_NO_PUBLIC_GRANTS', mode: 'ENFORCE_WITH_APPROVAL' }], new Date(a.rt.ports.clock.nowMs()).toISOString(), null); if (!p.ok) throw new Error(p.errors.join());
  await savePolicy(a.rt.kv, { schema: 'ft.pe.policy@1', policy: p.value, definedBy: NO_ACTOR });
  return a;
}
const run = (a: any) => evaluatePolicyEnforcementStep({ kv: a.rt.kv, clock: a.rt.ports.clock });

describe('PE_NO_PUBLIC_GRANTS over a real committed deep run', () => {
  it('planted public / any-logged-in projects are found by the EXISTING risk rules as review violations; project keys only, no person data; nothing is executed here', async () => {
    const a = await setup({ planted: { publicProjects: 3, anyLoggedIn: 2, directUser: 1 } }); const r = await run(a); expect(r).toMatch(/fail=1 notEvaluated=0/);
    const ev = (await latestEvaluation(a.rt.kv))!.record as any; const rule = ev.rules[0]; expect(rule).toMatchObject({ ruleId: 'PE_NO_PUBLIC_GRANTS', outcome: 'FAIL' }); expect(rule.violationTotal).toBeGreaterThanOrEqual(5);
    expect(ev.violations.some((v: any) => /^PUBLIC_PROJECT_ACCESS:/.test(v.subjectId))).toBe(true); expect(ev.violations.some((v: any) => /^ANY_LOGGED_IN_BROWSE:/.test(v.subjectId))).toBe(true);
    expect(ev.violations.every((v: any) => v.remediation === 'NARROW_ACCESS' && v.executable === false)).toBe(true);
    const recs = (await listRecommendations(a.rt.kv)).recommendations.filter((x) => x.proposal.kind === 'POLICY_VIOLATION'); expect(recs.length).toBeGreaterThanOrEqual(5); expect(recs.every((x) => x.lifecycle.state === 'PROPOSED')).toBe(true);
    // R76-03: the grant is identified from the SAME run (scheme id from the stored grant analysis): each finding is a PROPOSED removal of one exact public grant for the access journey (never executed here); a finding whose scheme is unknown stays a review item
    const removals = recs.filter((x) => x.proposal.intent === 'NARROW_ACCESS'); expect(removals.length).toBeGreaterThanOrEqual(5);
    expect(removals.every((x) => x.proposal.change?.op === 'REMOVE_GRANT' && /^[0-9]{1,10}$/.test(String(x.proposal.change?.schemeId)) && ['anyone', 'anyLoggedIn'].includes(String(x.proposal.change?.holderType)) && x.proposal.change?.holderParameter === '-')).toBe(true);
    expect(recs.filter((x) => x.proposal.intent !== 'NARROW_ACCESS').every((x) => x.proposal.intent === 'REVIEW_ONLY')).toBe(true);
    expect(JSON.stringify([ev, recs])).not.toMatch(/SYN_|accountId/); expect(await run(a)).toEqual({ skip: 'ALREADY_EVALUATED' });
  }, 300000);
  it('a tenant with no public grants is a PASS only because the data was complete; withdrawing a dataset the rule needs makes it NOT_EVALUATED, never a PASS', async () => {
    const a = await setup({ planted: { publicProjects: 0, anyLoggedIn: 0, directUser: 0 } }); await run(a); let ev = (await latestEvaluation(a.rt.kv))!.record as any;
    expect(ev.rules[0].outcome).toBe('PASS');
    const b = await setup({ planted: { publicProjects: 2, anyLoggedIn: 0, directUser: 0 } }); const mk = b.rt.world.kvs.rawKeys('ft:gov:v1:manifest:'); expect(mk.length).toBeGreaterThan(0);
    for (const k of mk) b.rt.world.kvs.rawSet(k, { garbage: true });   // the run's dataset manifests no longer verify
    const out = await run(b); expect(out).toMatch(/notEvaluated=1/); ev = (await latestEvaluation(b.rt.kv))!.record as any; expect(ev.rules[0].outcome).toBe('NOT_EVALUATED'); expect(ev.violations).toEqual([]);
    expect((await listRecommendations(b.rt.kv)).recommendations.filter((x) => x.proposal.kind === 'POLICY_VIOLATION')).toEqual([]);
  }, 300000);
});
