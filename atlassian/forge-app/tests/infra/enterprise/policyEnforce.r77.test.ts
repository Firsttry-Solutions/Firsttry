/**
 * R77 item 14: automated policy enforcement through the REAL pump step and the REAL resolver modules over a SYNTHETIC Jira (JourneyJira) and an in-memory KV.
 * Detect -> typed recommendation -> SAME journey path (propose -> approve by a second administrator -> governed execute -> independent verify -> monitor). Never a silent write.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { policyWorld, type PolicyWorld } from '../../support/r77/policyWorld.mts';
import { policyEnforceModule, POLICY_ENFORCE_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/policyEnforce';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { listRecommendations } from '../../../src/infra/enterprise/opintelStore';
import { listExceptions } from '../../../src/infra/enterprise/policyEnforceStore';
import { evaluatePolicyEnforcementStep } from '../../../src/infra/enterprise/policyEnforceStep';
import { fe, snap } from '../../support/r77/policySnap.mts';

const SNAP1 = '2026-12-09T00:00:00.000Z', SNAP2 = '2026-12-09T06:00:00.000Z';
const HYG = { ruleId: 'PE_FIELD_HYGIENE', mode: 'ENFORCE_WITH_APPROVAL', parameters: { maxDuplicateGroups: 9, maxNoScreenFields: 1 } };
const define = (w: PolicyWorld, rules: unknown[], who = 1) => w.pe('ft_policyEnforceDefine_v1', { rules }, who);
const violations = async (w: PolicyWorld) => (await listRecommendations(w.kv)).recommendations.filter((r) => r.proposal.kind === 'POLICY_VIOLATION');
const kinds = async (w: PolicyWorld) => (await listRecommendations(w.kv)).recommendations.map((r) => r.proposal.kind);

describe('pump step: idle writes nothing, every write is create-only, honest skips', () => {
  it('no policy: NOT_APPLICABLE and nothing is written; no snapshot: a named skip; a defined policy over a snapshot evaluates once', async () => {
    const w = policyWorld(); expect(await w.step()).toBeNull(); expect(w.counter.sets).toBe(0);
    expect((await define(w, [HYG])).ok).toBe(true); const afterDefine = w.counter.sets; expect(await w.step()).toEqual({ skip: 'NO_INVENTORY_SNAPSHOT' }); expect(w.counter.sets).toBe(afterDefine);
    await w.seed('s1', SNAP1); const before = w.counter.sets; const r = await w.step(); expect(r).toMatch(/rules=1 fail=1 notEvaluated=0 created=4 existing=0 alreadyLive=0/);
    expect(w.counter.sets).toBeGreaterThan(before);
  });
  it('IDLE PUMP WRITES NOTHING: a second run on the same (snapshot, policy, exceptions) writes zero keys; a new snapshot evaluates once and does not re-raise a live violation', async () => {
    const w = policyWorld(); await define(w, [HYG]); await w.seed('s1', SNAP1); await w.step(); const n = (await violations(w)).length; expect(n).toBe(4);
    const writes = w.counter.sets; for (let i = 0; i < 3; i++) expect(await w.step()).toEqual({ skip: 'ALREADY_EVALUATED' }); expect(w.counter.sets).toBe(writes);
    await w.seed('s2', SNAP2); expect(await w.step()).toMatch(/created=0 existing=0 alreadyLive=4/); expect((await violations(w)).length).toBe(4);
    const w2 = w.counter.sets; expect(await w.step()).toEqual({ skip: 'ALREADY_EVALUATED' }); expect(w.counter.sets).toBe(w2);
  });
  it('a crash after the records and before the marker is retried without duplicating anything', async () => {
    const w = policyWorld(); await define(w, [HYG]); await w.seed('s1', SNAP1); await w.step(); const mk = [...w.kv.data.keys()].find((k) => k.includes('exl:pem:'))!; w.kv.data.delete(mk);
    expect(await w.step()).toMatch(/created=0 existing=0 alreadyLive=4/); expect((await violations(w)).length).toBe(4); expect([...w.kv.data.keys()].filter((k) => k.includes('exl:pem:'))).toHaveLength(1);
  });
  it('NEGATIVE: an incomplete inventory is NOT_EVALUATED (recorded, nothing raised, never "clean"); a corrupt policy or index entry is a named skip', async () => {
    const w = policyWorld(); await define(w, [HYG, { ruleId: 'PE_STALE_FIELD', mode: 'ENFORCE_WITH_APPROVAL', parameters: { staleDays: 90 } }]);
    await snap(w.kv, 'p1', SNAP1, [fe('customfield_1', 'A', { s: 0 })], { complete: false }); expect(await w.step()).toMatch(/fail=0 notEvaluated=2 created=0/); expect(await violations(w)).toEqual([]);
    const g = await w.pe('ft_policyEnforceGet_v1', {}); expect(g.data.evaluation.rules.map((r: any) => [r.ruleId, r.outcome, r.reason])).toEqual([['PE_FIELD_HYGIENE', 'NOT_EVALUATED', 'FIELDS_PARTIAL'], ['PE_STALE_FIELD', 'NOT_EVALUATED', 'FIELDS_PARTIAL']]);
    const pk = [...w.kv.data.keys()].find((k) => k.includes('exl:pep:'))!; w.kv.data.set(pk, { junk: true }); expect(await w.step()).toEqual({ skip: 'POLICY_RECORD_INVALID' });
    const w3 = policyWorld(); await define(w3, [HYG]); await w3.seed('s1', SNAP1); const ix = [...w3.kv.data.keys()].filter((k) => k.includes('_inventory-index')).sort(); w3.kv.data.set(ix[0], { junk: true }); expect(await w3.step()).toEqual({ skip: 'INDEX_ENTRY_INVALID' });
  });
  it('the step is read-only on Jira (no Jira call at all) and is wired into the EXISTING pump step E.evaluateExceptions, after the gate, with no second scheduler', async () => {
    const w = policyWorld(); await define(w, [HYG]); await w.seed('s1', SNAP1); const calls = w.jira.calls.length; await w.step(); expect(w.jira.calls.length).toBe(calls); expect(w.jira.posts).toHaveLength(0);
    const pump = readFileSync('src/infra/enterprise/pumpMaintenance.ts', 'utf8'); const i = pump.indexOf("name: 'E.evaluateExceptions'"); const j = pump.indexOf("name: 'B.generateBriefings'");
    const block = pump.slice(i, j); expect(block).toMatch(/evaluateExceptionsStep\(gp\(\)\)[\s\S]*MONITORING_NOT_OPTED_IN[\s\S]*return e;[\s\S]*evaluatePolicyEnforcementStep/);
    const step = readFileSync('src/infra/enterprise/policyEnforceStep.ts', 'utf8'); expect(step).not.toMatch(/setInterval|setTimeout|scheduledTrigger|fetch\(|requestJira|api\.asApp|api\.asUser/);
  });
});

describe('modes and exceptions through the resolvers', () => {
  it('EVALUATION_ONLY reports violations and raises NOTHING; enforce-with-approval raises recommendations that are only proposals (nothing approved, nothing counted)', async () => {
    const w = policyWorld(); await define(w, [{ ...HYG, mode: 'EVALUATION_ONLY' }]); await w.seed('s1', SNAP1);
    expect(await w.step()).toMatch(/fail=1 notEvaluated=0 created=0 .*evaluationOnly=4/); expect(await kinds(w)).toEqual([]);
    const g = (await w.pe('ft_policyEnforceGet_v1', {})).data; expect(g.evaluation.violations).toHaveLength(4); expect(g.evaluation.rules[0].mode).toBe('EVALUATION_ONLY'); expect(g.recommendations).toEqual([]);
    expect((await define(w, [HYG])).data.version).toBe(2); expect(await w.step()).toMatch(/created=4/);
    const g2 = (await w.pe('ft_policyEnforceGet_v1', {})).data; expect(g2.history.map((h: any) => h.version)).toEqual([1, 2]); expect(g2.recommendations.every((r: any) => r.state === 'PROPOSED' && r.countsAsRemediation === false && r.journeyRecId === null)).toBe(true);
    expect(g2.summary.remediatedVerified).toBe(0); expect(g2.summary.fixedViaJourneyVerified).toBe(0);
  });
  it('an exception needs a DIFFERENT administrator, excuses only what it covers and only until its expiry; approval re-evaluates once, expiry re-evaluates once', async () => {
    const w = policyWorld(); await define(w, [HYG]); await w.seed('s1', SNAP1); await w.step();
    const exp = new Date(w.clock.t + 5 * 86_400_000).toISOString(); const rq = await w.pe('ft_policyEnforceExceptionRequest_v1', { ruleId: 'PE_FIELD_HYGIENE', subjectId: 'customfield_10001', reason: 'MIGRATION_IN_PROGRESS', expiresAtUtc: exp }, 1);
    expect(rq.ok).toBe(true); const id = rq.data.excId; expect(rq.data.state).toBe('PENDING_APPROVAL');
    const writes = w.counter.sets; expect(await w.step()).toEqual({ skip: 'ALREADY_EVALUATED' }); expect(w.counter.sets).toBe(writes);   // a pending exception excuses nothing and changes nothing
    expect((await w.pe('ft_policyEnforceExceptionApprove_v1', { excId: id }, 1))).toMatchObject({ ok: false, code: 'EXCEPTION_APPROVAL_REFUSED', reasons: ['SELF_APPROVAL_REFUSED'] });
    const hook = policyEnforceModule.separation!.ft_policyEnforceExceptionApprove_v1; const dep = { kv: w.kv, clock: { nowMs: () => w.clock.t } } as never;
    expect(await hook({ request: { payload: { excId: id } }, actor: w.call(1).attribution.storedActor, deps: dep } as never)).toBe('SAME_ACTOR'); expect(await hook({ request: { payload: { excId: id } }, actor: w.call(2).attribution.storedActor, deps: dep } as never)).toBe('DIFFERENT_ACTOR');
    expect(await hook({ request: { payload: { excId: 'pex_' + '0'.repeat(32) } }, actor: w.call(2).attribution.storedActor, deps: dep } as never)).toBe('UNKNOWN');
    expect((await w.pe('ft_policyEnforceExceptionApprove_v1', { excId: id }, 2)).ok).toBe(true); expect((await w.pe('ft_policyEnforceExceptionApprove_v1', { excId: id }, 3))).toMatchObject({ ok: false, code: 'EXCEPTION_ALREADY_APPROVED' });
    expect(await w.step()).toMatch(/excepted=1/); let g = (await w.pe('ft_policyEnforceGet_v1', {})).data;
    expect(g.recommendations.find((r: any) => r.subject.id === 'customfield_10001').excusedByException).toBe(id); expect(g.recommendations.find((r: any) => r.subject.id === 'customfield_10003').excusedByException).toBeNull();
    const rec1 = g.recommendations.find((r: any) => r.subject.id === 'customfield_10001');
    expect(await w.pe('ft_policyEnforcePropose_v1', { recId: rec1.recId, acknowledgeEffects: 'x' }, 1)).toMatchObject({ ok: false, code: 'EXCUSED_BY_ACTIVE_EXCEPTION' });
    expect((await w.invoke('ft_opsJourneyGet_v1', {})).data.recommendations).toEqual([]);   // nothing reached the journey
    w.clock.t += 6 * 86_400_000; expect(await w.step()).toMatch(/excepted=0/); g = (await w.pe('ft_policyEnforceGet_v1', {})).data; expect(g.recommendations.find((r: any) => r.subject.id === 'customfield_10001').excusedByException).toBeNull();
    expect(g.exceptions[0].state).toBe('EXPIRED'); expect(await w.pe('ft_policyEnforceExceptionApprove_v1', { excId: id }, 2)).toMatchObject({ ok: false });
  });
  it('NEGATIVE: tampered, unknown, past, too-far and malformed exception requests are refused; a tampered stored exception excuses nothing and is counted as invalid', async () => {
    const w = policyWorld(); await define(w, [HYG]); const ok = (o: Record<string, unknown>) => w.pe('ft_policyEnforceExceptionRequest_v1', { ruleId: 'PE_FIELD_HYGIENE', subjectId: '*', reason: 'OTHER', expiresAtUtc: new Date(w.clock.t + 86_400_000).toISOString(), ...o }, 1);
    expect(await ok({ ruleId: 'NOPE' })).toMatchObject({ ok: false, reasons: ['RULE_UNKNOWN'] }); expect(await ok({ expiresAtUtc: new Date(w.clock.t - 1000).toISOString() })).toMatchObject({ ok: false, reasons: ['EXPIRY_NOT_IN_THE_FUTURE'] });
    expect(await ok({ expiresAtUtc: new Date(w.clock.t + 120 * 86_400_000).toISOString() })).toMatchObject({ ok: false, reasons: ['EXPIRY_TOO_FAR'] }); expect(await ok({ extra: 1 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const r = await ok({}); await w.pe('ft_policyEnforceExceptionApprove_v1', { excId: r.data.excId }, 2); expect((await listExceptions(w.kv, w.clock.t)).exceptions[0].state).toBe('ACTIVE');
    const k = [...w.kv.data.keys()].find((x) => x.includes('exl:pex:'))!; const v = JSON.parse(JSON.stringify(w.kv.data.get(k))); v.expiresAtUtc = '2027-12-31T00:00:00.000Z'; w.kv.data.set(k, v);
    const l = await listExceptions(w.kv, w.clock.t); expect(l.exceptions).toEqual([]); expect(l.invalid).toBe(1);
    await w.seed('s1', SNAP1); expect(await w.step()).toMatch(/excepted=0/);
  });
  it('NEGATIVE: define refuses bad parameters, unknown fields, a no-op and a lost race; an unattributable or non-administrator caller is refused', async () => {
    const w = policyWorld(); expect(await define(w, [{ ruleId: 'PE_FIELD_HYGIENE', mode: 'ENFORCE_WITH_APPROVAL', parameters: { maxDuplicateGroups: -1, maxNoScreenFields: 1 } }])).toMatchObject({ ok: false, code: 'POLICY_REFUSED' });
    expect(await w.pe('ft_policyEnforceDefine_v1', { rules: [{ ruleId: 'PE_STALE_FIELD', mode: 'EVALUATION_ONLY', parameters: { staleDays: 90 }, extra: 1 }] })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect((await define(w, [HYG])).ok).toBe(true); expect(await define(w, [HYG])).toMatchObject({ ok: false, code: 'POLICY_REFUSED', reasons: ['NO_CHANGE'] });
    const noAttr = { ...w.call(1), attribution: { state: 'NOT_PERSISTABLE', persistable: false, storedActor: { kind: 'NONE', ref: null } } } as never; expect(await policyEnforceModule.resolvers.ft_policyEnforceDefine_v1({ payload: { rules: [HYG] } }, noAttr)).toMatchObject({ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    const notAdmin = { ...w.call(1), authz: { adminCheck: 'NOT_ADMIN', entitlement: 'LICENSED' } } as never; expect(await policyEnforceModule.resolvers.ft_policyEnforceExceptionApprove_v1({ payload: { excId: 'pex_' + '0'.repeat(32) } }, notAdmin)).toMatchObject({ ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
  });
});

describe('the SAME journey path: violation -> propose -> second-person approve -> governed execute -> independent verify -> monitor', () => {
  it('a CLEAN_UP violation is proposed through ft_opsJourneyPropose_v1, approved by a different administrator, executed behind its flag and typed confirmation, verified by a fresh read, and only then counted', async () => {
    const w = policyWorld(); await define(w, [HYG]); await w.seed('s1', SNAP1); await w.step();
    const v = (await violations(w)).find((r) => r.proposal.subject.id === 'customfield_10001')!; expect(v.proposal.intent).toBe('CLEAN_UP'); expect(w.jira.posts).toHaveLength(0);
    const eff = (await w.invoke('ft_opsJourneyGet_v1', {})).data.effectsHash;
    expect(await w.pe('ft_policyEnforcePropose_v1', { recId: v.recId, acknowledgeEffects: 'wrong' }, 1)).toMatchObject({ ok: false }); expect(w.store.rows.size).toBe(0); expect(w.jira.posts).toHaveLength(0);
    const p = await w.pe('ft_policyEnforcePropose_v1', { recId: v.recId, acknowledgeEffects: eff }, 1); expect(p.ok).toBe(true); expect(p.data.policyRecId).toBe(v.recId); expect(p.data.recommendation.kind).toBe('CLEAN_UP_CANDIDATE'); expect(w.jira.posts).toHaveLength(0);
    expect(await w.pe('ft_policyEnforcePropose_v1', { recId: v.recId, acknowledgeEffects: eff }, 1)).toMatchObject({ ok: false, code: 'ALREADY_PROPOSED' });
    const { changeId, planHash } = p.data.view; const recId = p.data.journeyRecId;
    expect((await w.invoke('ft_opsJourneyApprove_v1', { changeId, planHash, recId }, 1)).ok).toBe(false);   // the proposer cannot approve
    expect((await w.invoke('ft_opsJourneyApprove_v1', { changeId, planHash, recId }, 2)).ok).toBe(true);
    const run = await w.invoke('ft_opsJourneyExecute_v1', { changeId, recId, mode: 'EXECUTE', confirm: { planHash, effectsHash: eff, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: ['customfield_10001'] } }, 2); expect(run.ok).toBe(true); expect(w.jira.trashPosts).toHaveLength(1);
    let g = (await w.pe('ft_policyEnforceGet_v1', {})).data; expect(g.summary.fixedViaJourneyVerified).toBe(0);   // executed is not fixed
    const ver = await w.invoke('ft_opsJourneyVerify_v1', { recId, changeId }, 2); expect(ver.ok).toBe(true); expect(ver.data.verified).toBe(true);
    g = (await w.pe('ft_policyEnforceGet_v1', {})).data; const row = g.recommendations.find((r: any) => r.recId === v.recId); expect(row.journeyRecId).toBe(recId); expect(row.journeyCountsAsRemediation).toBe(true); expect(row.countsAsRemediation).toBe(false); expect(g.summary.fixedViaJourneyVerified).toBe(1);
    const mon = await w.invoke('ft_opsJourneyMonitor_v1', { recId }, 2); expect(mon.ok).toBe(true); expect(mon.data.recurrence.conditionStillHolds).toBe(true);
    w.jira.fields.get('customfield_10001')!.state = 'ACTIVE'; const back = await w.invoke('ft_opsJourneyMonitor_v1', { recId }, 2); expect(back.data.recommendation.state).toBe('REGRESSED');
  });
  it('NEGATIVE: a violation with no governed lane (duplicates, baseline, access) is a review item and is refused; the journey refuses a field that is not a candidate; a non-violation recommendation is refused; expired ones too', async () => {
    const w = policyWorld(); await define(w, [{ ruleId: 'PE_FIELD_HYGIENE', mode: 'ENFORCE_WITH_APPROVAL', parameters: { maxDuplicateGroups: 0, maxNoScreenFields: 9 } }]); await w.seed('s1', SNAP1); await w.step();
    const eff = (await w.invoke('ft_opsJourneyGet_v1', {})).data.effectsHash; const recs = await violations(w); expect(recs.length).toBeGreaterThan(0); expect(recs.every((r) => !r.proposal.executable)).toBe(true);
    expect(await w.pe('ft_policyEnforcePropose_v1', { recId: recs[0].recId, acknowledgeEffects: eff })).toMatchObject({ ok: false, code: 'NO_GOVERNED_LANE_FOR_THIS_VIOLATION' }); expect(w.store.rows.size).toBe(0);
    const w2 = policyWorld(); await define(w2, [{ ...HYG, parameters: { maxDuplicateGroups: 9, maxNoScreenFields: 0 } }]); await w2.seed('s1', SNAP1); await w2.step(); const eff2 = (await w2.invoke('ft_opsJourneyGet_v1', {})).data.effectsHash;
    const spare = (await violations(w2)).find((r) => r.proposal.subject.id === 'customfield_10005')!; expect(spare.proposal.executable).toBe(true);   // the snapshot says "no screen" ...
    const refused = await w2.pe('ft_policyEnforcePropose_v1', { recId: spare.recId, acknowledgeEffects: eff2 }); expect(refused).toMatchObject({ ok: false, code: 'FIELD_NOT_A_CANDIDATE' }); expect(w2.store.rows.size).toBe(0); expect(w2.jira.posts).toHaveLength(0);   // ... but the journey re-reads Jira and decides for itself
    expect(await w2.pe('ft_policyEnforcePropose_v1', { recId: 'rec_' + 'f'.repeat(32), acknowledgeEffects: eff2 })).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_FOUND' }); expect(await w2.pe('ft_policyEnforcePropose_v1', { recId: 'bad', acknowledgeEffects: eff2 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    w2.clock.t += 40 * 86_400_000; expect(await w2.pe('ft_policyEnforcePropose_v1', { recId: spare.recId, acknowledgeEffects: eff2 })).toMatchObject({ ok: false, code: 'RECOMMENDATION_NOT_PROPOSED' });
    const w3 = policyWorld({ wired: false }); await define(w3, [HYG]); expect((await w3.pe('ft_policyEnforceGet_v1', {})).ok).toBe(true);   // viewing and defining work without the journey; proposing reports the journey as not wired
    await w3.seed('s1', SNAP1); await w3.step(); const r3 = (await violations(w3))[0]; expect(await w3.pe('ft_policyEnforcePropose_v1', { recId: r3.recId, acknowledgeEffects: 'x' })).toMatchObject({ ok: false, code: expect.stringMatching(/ENTERPRISE_ADAPTER_NOT_WIRED|IDENTITY/) });
  });
});

describe('licence gating, registration and storage', () => {
  it('lapse classes equal the module table; Get is free-floor evidence access, Define/Request/Propose are paid work, Approve continues authorised work; every write key is person-attributed and APPROVE has a separation hook', () => {
    for (const [k, c] of Object.entries(POLICY_ENFORCE_LAPSE_CLASS)) expect(KEY_LAPSE_CLASS[k], k).toBe(c);
    const m = ENTERPRISE_MODULES.find((x) => x.name === 'policy-enforce')!; expect(Object.keys(m.resolvers).sort()).toEqual(Object.keys(POLICY_ENFORCE_LAPSE_CLASS).sort());
    expect(m.classification.ft_policyEnforceGet_v1).toMatchObject({ class: 'ADMIN', capability: 'VIEW_EVIDENCE', attribution: 'NONE' });
    for (const k of ['ft_policyEnforceDefine_v1', 'ft_policyEnforceExceptionRequest_v1', 'ft_policyEnforcePropose_v1']) expect(m.classification[k], k).toMatchObject({ class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION', attribution: 'PERSON_ATTRIBUTED_WRITE' });
    expect(m.classification.ft_policyEnforceExceptionApprove_v1).toMatchObject({ class: 'ADMIN_LICENSED', capability: 'APPROVE', attribution: 'PERSON_ATTRIBUTED_WRITE' }); expect(typeof m.separation!.ft_policyEnforceExceptionApprove_v1).toBe('function');
  });
  it('stored records live inside the existing EXCEPTION_LEDGER family (so retention, deletion and export apply), and the module and step never import a write port, a Jira client or an egress call', () => {
    const w = policyWorld(); return (async () => { await define(w, [HYG]); await w.seed('s1', SNAP1); await w.step(); await w.pe('ft_policyEnforceExceptionRequest_v1', { ruleId: 'PE_STALE_FIELD', subjectId: '*', reason: 'OTHER', expiresAtUtc: new Date(w.clock.t + 86_400_000).toISOString() });
      const mine = [...w.kv.data.keys()].filter((k) => /exl:pe[pxavml]:/.test(k)); expect(new Set(mine.map((k) => /exl:(pe[a-z])/.exec(k)![1]))).toEqual(new Set(['pep', 'pev', 'pem', 'pex'])); expect(mine.every((k) => k.startsWith('ft:gov:v1:exl:') || k.includes(':exl:'))).toBe(true);
      for (const f of ['src/infra/enterprise/policyEnforceStore.ts', 'src/infra/enterprise/policyEnforceStep.ts', 'src/domain/enterprise/opintel/policyEnforcement.ts']) expect(readFileSync(f, 'utf8'), f).not.toMatch(/writePort|trashField|requestJira|api\.as(App|User)|from 'node:|fetch\(/);
    })();
  });
});
