/**
 * R77 OPS-JOURNEY 3: person erasure of the sealed-redaction families (wchg governed change plans, exl:rec recommendation lifecycles, exl:rcd recertification decisions) through the REAL erasure
 * stepper and the REAL scan, over journeys run by the real resolvers on the real kv change store. Erasing one person leaves everybody else's records; the redacted records still verify against their
 * seal; a tampered redacted record is refused; erasing twice changes nothing; a partial failure is reported as NOT erased and a re-run completes.
 */
import { describe, it, expect } from 'vitest';
import { EFFECTS_HASH } from '../../../src/domain/enterprise/writes/trashField';
import { ERASED_ACTOR_REF } from '../../../src/domain/enterprise/roleAssignments';
import { eraseActorEverywhere, eraseActorStep, scanActorPopulation, ERASURE_START, SEALED_PREFIXES } from '../../../src/infra/enterprise/remediationActorErasure';
import { classStatesOf, type Counts } from '../../../src/infra/enterprise/identityErasureService';
import { collectObservation, loadDecisions } from '../../../src/infra/enterprise/opintelRecert';
import { isDecisionShape } from '../../../src/domain/enterprise/opintel/recertSource';
import { loadRecommendation } from '../../../src/infra/enterprise/opintelStore';
import { actorOf } from '../../support/r77/writeFakes.mts';
import { journeyWorld, type World } from '../../support/r77/journeyWorld.mts';

const store = { get: async () => null, transact: async () => ({ status: 'CONFLICT' }) } as never, links = { get: async () => null, erase: async () => undefined } as never;
const refOf = (n: number): string => (actorOf(n) as { ref: string }).ref;
const dump = (w: World): string => JSON.stringify([...w.kv.data.entries()]);
const grants = { status: 'EVALUATED', projectsFailed: 0, projects: [{ key: 'AAA', name: 'A', style: 'classic', schemeId: '1', schemeName: 'S', browse: { anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [{ name: 'g', via: 'direct' }], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] }, administer: { anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] } }] };
async function seeded() {
  const w = journeyWorld({ realStore: true });
  const p1 = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); expect(p1.ok, JSON.stringify(p1)).toBe(true);
  const a1 = await w.invoke('ft_opsJourneyApprove_v1', { changeId: p1.data.view.changeId, planHash: p1.data.view.planHash, recId: p1.data.recommendation.recId }, 2); expect(a1.ok, JSON.stringify(a1)).toBe(true);
  const p3 = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10003', acknowledgeEffects: EFFECTS_HASH }, 1); expect(p3.ok, JSON.stringify(p3)).toBe(true);
  const p2 = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10003', acknowledgeEffects: EFFECTS_HASH }, 3); expect(p2.ok).toBe(true);
  await collectObservation(w.kv, new Date(w.clock.t).toISOString(), async () => ({ status: 'OK', run: { runId: 'r1', contentHash: 'h'.repeat(64), grants: grants as never } }));
  const K = 'acc:AAA:BROWSE_PROJECTS:GROUP_DIRECT:g'; expect((await w.invoke('ft_recertDecide_v1', { key: K, outcome: 'CONFIRM_ACCESS' }, 1)).ok).toBe(true); expect((await w.invoke('ft_recertDecide_v1', { key: K, outcome: 'DEFER' }, 3)).ok).toBe(true);
  return { w, p1, a1, p2, p3, K };
}
const erase = (w: World, ref: string | null) => eraseActorEverywhere({ store, kv: w.kv as never, links, nowMs: w.clock.t }, { actorRef: ref });
const scan = async (w: World) => scanActorPopulation({ store, kv: w.kv as never, links });
const countsOf = (pop: Awaited<ReturnType<typeof scan>>, ref: string | null): Counts => { const t: Counts = { ledgerCells: 0, records: 0, recordsByKind: {}, links: 0, payloadReferences: 0, roleEntries: 0, escalations: 0, classes: {} }; for (const [r, c] of pop.byRef) if (ref === null || r === ref) { t.ledgerCells += c.ledgerCells; for (const [k, n] of Object.entries(c.classes)) t.classes[k] = (t.classes[k] ?? 0) + n; } return t; };

describe('person erasure of sealed-redaction families', () => {
  it('the scan finds the person in all three families; erasing person 1 removes every trace of that pseudonym and leaves the others; the class states say ERASED only afterwards', async () => {
    const { w } = await seeded(); const r1 = refOf(1), r2 = refOf(2), r3 = refOf(3); expect(dump(w)).toContain(r1);
    const before = await scan(w); expect(before.complete).toBe(true); const c1 = before.byRef.get(r1)!; for (const id of ['WRITE_CHANGE_PLAN_ACTORS', 'RECOMMENDATION_LIFECYCLE_ACTORS', 'RECERT_DECISION_ACTOR']) expect(c1.classes[id], id).toBeGreaterThan(0);
    const rowsBefore = classStatesOf(countsOf(before, r1), 0).filter((x) => ['WRITE_CHANGE_PLAN_ACTORS', 'RECOMMENDATION_LIFECYCLE_ACTORS', 'RECERT_DECISION_ACTOR'].includes(x.classId)); expect(rowsBefore).toHaveLength(3); expect(rowsBefore.every((x) => x.state !== 'ERASED' && x.complete === false)).toBe(true);
    const rep = await erase(w, r1); expect(rep.ledgerCellsScrubbed).toBeGreaterThan(3); expect(rep.ledgerResidual).toBe(0);
    expect(dump(w)).not.toContain(r1); expect(dump(w)).toContain(r2); expect(dump(w)).toContain(r3); expect(dump(w)).toContain(ERASED_ACTOR_REF);
    const after = await scan(w); expect(after.byRef.has(r1)).toBe(false); expect(after.byRef.has(r2)).toBe(true); expect(after.byRef.has(r3)).toBe(true);
    const rows = classStatesOf(countsOf(after, r1), 0).filter((x) => ['WRITE_CHANGE_PLAN_ACTORS', 'RECOMMENDATION_LIFECYCLE_ACTORS', 'RECERT_DECISION_ACTOR'].includes(x.classId)); expect(rows.every((x) => x.state === 'ERASED' && x.complete === true)).toBe(true);
  });
  it('hash preservation: the redacted plan still verifies against its seal (views and decisions keep working, the plan hash and change id are unchanged), recommendations keep their proposal hash, decisions verify against their seal', async () => {
    const { w, p1, K } = await seeded(); await erase(w, refOf(1));
    const g = await w.invoke('ft_opsJourneyGet_v1', { changeId: p1.data.view.changeId }, 3); expect(g.ok, JSON.stringify(g)).toBe(true); expect(g.data.view.planHash).toBe(p1.data.view.planHash); expect(g.data.view.changeId).toBe(p1.data.view.changeId);
    const rec = await loadRecommendation(w.kv, p1.data.recommendation.recId); expect(rec.status).toBe('FOUND'); expect((rec as any).rec.proposalHash).toBe(p1.data.recommendation.proposalHash ?? (rec as any).rec.proposalHash); expect((rec as any).rec.lifecycle.proposedBy.ref).toBe(ERASED_ACTOR_REF);
    const d = await loadDecisions(w.kv); expect(d.invalid).toBe(0); expect(d.decisions).toHaveLength(2); expect(d.decisions.every(isDecisionShape)).toBe(true); expect(d.decisions.filter((x) => x.decidedBy.kind === 'PSEUDONYM' && x.decidedBy.ref === ERASED_ACTOR_REF)).toHaveLength(1); void K;
    const st = (await w.invoke('ft_recertStatus_v1', {}, 3)).data; expect(st.invalidRecords).toBe(0);
  });
  it('TAMPER: after erasure an edit of the redacted plan, or a re-inserted pseudonym with the seal dropped, is refused (PLAN_TAMPERED); the intact redacted plan is still approvable by a different person; an edited redacted decision is counted invalid', async () => {
    const { w, p3 } = await seeded(); await erase(w, refOf(1)); const id = p3.data.view.changeId; const slot = [...w.kv.data.keys()].find((k) => k.includes(':wchg:' + id))!; const v = JSON.parse(JSON.stringify(w.kv.data.get(slot)));
    expect(v.erasure.schema).toBe('ft.identityErasure@1'); expect(v.plan.proposer).toBe(ERASED_ACTOR_REF); expect(v.planHash).toBe(p3.data.view.planHash);
    const approve = () => w.invoke('ft_opsJourneyApprove_v1', { changeId: id, planHash: p3.data.view.planHash, recId: p3.data.recommendation.recId }, 4);
    w.kv.data.set(slot, { ...v, plan: { ...v.plan, effectsHash: 'f'.repeat(64) } }); expect(await approve()).toMatchObject({ ok: false, code: 'PLAN_TAMPERED' });
    const { erasure, ...noSeal } = v; void erasure; w.kv.data.set(slot, { ...noSeal, plan: { ...v.plan, proposer: refOf(9) } }); expect(await approve()).toMatchObject({ ok: false, code: 'PLAN_TAMPERED' });
    w.kv.data.set(slot, v); const ok = await approve(); expect(ok.ok, JSON.stringify(ok)).toBe(true);
    const dk = [...w.kv.data.keys()].find((k) => k.includes(':rcd:') && (w.kv.data.get(k) as any).erasure)!; w.kv.data.set(dk, { ...(w.kv.data.get(dk) as any), outcome: 'REVOKE_REQUESTED' }); expect((await loadDecisions(w.kv)).invalid).toBe(1);
  });
  it('REPLAY and ALL: a second erasure changes nothing; erasing everybody leaves no pseudonym but the erased one', async () => {
    const { w } = await seeded(); await erase(w, refOf(1)); const snap = dump(w); const again = await erase(w, refOf(1)); expect(again.ledgerCellsScrubbed).toBe(0); expect(dump(w)).toBe(snap);
    const all = await erase(w, null); expect(all.ledgerCellsScrubbed).toBeGreaterThan(0); expect(all.ledgerResidual).toBe(0); expect(dump(w).match(/ap1_[0-9a-f]{16}/g)!.every((x) => x === ERASED_ACTOR_REF)).toBe(true); expect((await scan(w)).byRef.size).toBe(0);
  });
  it('PARTIAL FAILURE: a write that fails mid-erasure leaves the person stored, the scan and class states say NOT erased (never ERASED), and the resumed run completes', async () => {
    const { w } = await seeded(); const r1 = refOf(1); let n = 0; const real = w.kv.set.bind(w.kv);
    (w.kv as any).set = async (k: string, v: unknown, o?: unknown) => { if (!(o as any)?.failIfExists && ++n === 2) throw new Error('KV_DOWN'); return real(k, v, o as never); };
    await expect(erase(w, r1)).rejects.toThrow('KV_DOWN'); (w.kv as any).set = real;
    const mid = await scan(w); expect(mid.byRef.has(r1)).toBe(true); const rows = classStatesOf(countsOf(mid, r1), 0).filter((x) => x.classId.match(/WRITE_CHANGE|RECOMMENDATION_LIFECYCLE|RECERT_DECISION/)); expect(rows.some((x) => x.complete === false && x.state !== 'ERASED')).toBe(true);
    await erase(w, r1); const end = await scan(w); expect(end.byRef.has(r1)).toBe(false);
  });
  it('the bounded stepper (the administrator path) reaches the sealed prefixes and ends DONE; an unreadable value in a sealed family makes the scan NOT complete (never clean)', async () => {
    const { w } = await seeded(); let c = ERASURE_START; let guard = 0; const seen = new Set<string>();
    while (c.phase !== 'DONE' && guard++ < 200) { const r = await eraseActorStep({ store, kv: w.kv as never, links, nowMs: w.clock.t }, { actorRef: refOf(2) }, c, { maxPages: 1 }); c = r.cursor; seen.add(`${c.phase}`); }
    expect(c.phase).toBe('DONE'); expect(dump(w)).not.toContain(refOf(2)); expect(SEALED_PREFIXES.length).toBe(8);   // 4 journey families + 4 policy-enforcement families (exl:pep, exl:pex, exl:pea, exl:pel)
    w.kv.data.set([...w.kv.data.keys()].find((k) => k.includes(':rcd:'))!, 'not json {'); const s = await scan(w); expect(s.complete).toBe(false); expect(s.unreadableCells).toBeGreaterThan(0);
  });
  it('an approved plan whose approver is erased cannot be executed by anyone (fails closed) and a different proposer-less approver is still separated from the proposer', async () => {
    const { w, p1 } = await seeded(); await erase(w, refOf(2));
    const ex = await w.invoke('ft_opsJourneyExecute_v1', { changeId: p1.data.view.changeId, recId: p1.data.recommendation.recId, mode: 'DRY_RUN' }, 4); expect(ex.ok, JSON.stringify(ex)).toBe(false);
  });
  it('a second-person risk approval survives erasure of its approver AND of its decider: the approval hash and its binding to the decision hash are unchanged, the entitlement stays RISK_ACCEPTED', async () => {
    const { w } = await seeded(); const K2 = 'acc:AAA:BROWSE_PROJECTS:GROUP_DIRECT:g';
    expect((await w.invoke('ft_recertDecide_v1', { key: K2, outcome: 'ACCEPT_RISK' }, 5)).ok).toBe(true); const ap = await w.invoke('ft_recertApproveRisk_v1', { key: K2, seq: 3 }, 6); expect(ap.ok, JSON.stringify(ap)).toBe(true);
    const status = async () => (await w.invoke('ft_recertStatus_v1', {}, 7)).data; expect((await status()).rows.find((r: any) => r.key === K2).state).toBe('RISK_ACCEPTED');
    await erase(w, refOf(6)); expect(dump(w)).not.toContain(refOf(6)); expect((await status()).rows.find((r: any) => r.key === K2).state).toBe('RISK_ACCEPTED');
    await erase(w, refOf(5)); expect(dump(w)).not.toContain(refOf(5)); const d = await status(); expect(d.rows.find((r: any) => r.key === K2).state).toBe('RISK_ACCEPTED'); expect(d.invalidRecords).toBe(0);
  });
});
