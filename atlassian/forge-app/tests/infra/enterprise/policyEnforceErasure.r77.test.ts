/**
 * R77 item 14: person erasure of the policy-enforcement record families (exl:pep policy definition, exl:pex exception request, exl:pea exception approval, exl:pel promotion link) through the REAL
 * erasure stepper and the REAL scan, over records written by the real resolvers. HOSTILE: a tampered redacted exception is refused (INVALID, excuses nothing), a forged seal is refused, erasing
 * twice changes nothing, other people keep their records, the exception keeps its ACTIVE state after the requester is erased, and a planted foreign value under a sealed prefix is never reported clean.
 */
import { describe, it, expect } from 'vitest';
import { ERASED_ACTOR_REF } from '../../../src/domain/enterprise/roleAssignments';
import { eraseActorEverywhere, scanActorPopulation, SEALED_PREFIXES } from '../../../src/infra/enterprise/remediationActorErasure';
import { classById } from '../../../src/domain/enterprise/identityRecordClasses';
import { listExceptions, currentPolicy, loadLink } from '../../../src/infra/enterprise/policyEnforceStore';
import { actorOf } from '../../support/r77/writeFakes.mts';
import { policyWorld } from '../../support/r77/policyWorld.mts';

const store = { get: async () => null, transact: async () => ({ status: 'CONFLICT' }) } as never, links = { get: async () => null, erase: async () => undefined } as never;
const refOf = (n: number): string => (actorOf(n) as { ref: string }).ref;
const CLASSES = ['POLICY_DEFINITION_ACTOR', 'POLICY_EXCEPTION_ACTOR', 'POLICY_EXCEPTION_APPROVAL_ACTOR', 'POLICY_PROMOTION_LINK_ACTOR'];

async function seeded() {
  const w = policyWorld();
  expect((await w.pe('ft_policyEnforceDefine_v1', { rules: [{ ruleId: 'PE_FIELD_HYGIENE', mode: 'ENFORCE_WITH_APPROVAL', parameters: { maxDuplicateGroups: 9, maxNoScreenFields: 1 } }] }, 1)).ok).toBe(true);
  await w.seed('s1', '2026-12-09T00:00:00.000Z'); await w.step();
  const rq = await w.pe('ft_policyEnforceExceptionRequest_v1', { ruleId: 'PE_FIELD_HYGIENE', subjectId: 'customfield_10003', reason: 'OTHER', expiresAtUtc: new Date(w.clock.t + 86_400_000).toISOString() }, 1);
  expect(rq.ok, JSON.stringify(rq)).toBe(true);
  expect((await w.pe('ft_policyEnforceExceptionApprove_v1', { excId: rq.data.excId }, 2)).ok).toBe(true); await w.step();
  const eff = (await w.invoke('ft_opsJourneyGet_v1', {})).data.effectsHash;
  const target = (await w.pe('ft_policyEnforceGet_v1', {})).data.recommendations.find((r: any) => r.subject.id === 'customfield_10001');
  const pr = await w.pe('ft_policyEnforcePropose_v1', { recId: target.recId, acknowledgeEffects: eff }, 1);
  return { w, excId: rq.data.excId as string, promoted: pr.ok === true, recId: target.recId as string };
}
const dump = (w: { kv: { data: Map<string, unknown> } }): string => JSON.stringify([...w.kv.data.entries()]);
const erase = (w: any, ref: string | null) => eraseActorEverywhere({ store, kv: w.kv as never, links, nowMs: w.clock.t }, { actorRef: ref });

describe('policy-enforcement families: sealed prefixes and identity classes', () => {
  it('every family is a sealed prefix of EXCEPTION_LEDGER with a registered, SEALED_REDACTION identity class', () => {
    for (const id of CLASSES) { const c = classById(id); expect(c, id).toBeDefined(); expect(c!.erasure).toBe('SEALED_REDACTION'); expect(SEALED_PREFIXES.some((x) => x.classId === id && x.family === 'EXCEPTION_LEDGER'), id).toBe(true); }
    for (const p of ['exl:pep:', 'exl:pex:', 'exl:pea:', 'exl:pel:']) expect(SEALED_PREFIXES.some((x) => x.prefix.endsWith(p)), p).toBe(true);
  });
});
describe('person erasure of the policy-enforcement families', () => {
  it('the scan finds the person in all four families; erasing person 1 removes every trace of that pseudonym, keeps the others, and the exception stays ACTIVE', async () => {
    const { w, excId, promoted } = await seeded(); expect(promoted).toBe(true); const r1 = refOf(1), r2 = refOf(2); expect(dump(w)).toContain(r1);
    const before = await scanActorPopulation({ store, kv: w.kv as never, links }); expect(before.complete).toBe(true);
    const c1 = before.byRef.get(r1)!; for (const id of ['POLICY_DEFINITION_ACTOR', 'POLICY_EXCEPTION_ACTOR'].concat(promoted ? ['POLICY_PROMOTION_LINK_ACTOR'] : [])) expect(c1.classes[id], id).toBeGreaterThan(0);
    expect(before.byRef.get(r2)!.classes.POLICY_EXCEPTION_APPROVAL_ACTOR).toBeGreaterThan(0);
    const rep = await erase(w, r1); expect(rep.ledgerResidual).toBe(0);
    expect(dump(w)).not.toContain(r1); expect(dump(w)).toContain(r2); expect(dump(w)).toContain(ERASED_ACTOR_REF);
    const after = await scanActorPopulation({ store, kv: w.kv as never, links }); expect(after.byRef.has(r1)).toBe(false); expect(after.byRef.has(r2)).toBe(true);
    const l = await listExceptions(w.kv as never, w.clock.t); expect(l.invalid).toBe(0); const x = l.exceptions.find((e) => e.exception.excId === excId)!; expect(x.state).toBe('ACTIVE');
    expect(x.exception.requestHash.length).toBe(64); expect((await currentPolicy(w.kv as never)).status).toBe('OK');
    if (promoted) { const link = await loadLink(w.kv as never, [...w.kv.data.keys()].find((k) => k.includes(':exl:pel:'))!.split(':exl:pel:')[1]); expect(link).not.toBeNull(); }
  });
  it('erasing twice changes nothing; erasing everybody (null ref) leaves no ap1_ reference other than the erased pseudonym', async () => {
    const { w } = await seeded(); await erase(w, refOf(1)); const once = dump(w); await erase(w, refOf(1)); expect(dump(w)).toBe(once);
    await erase(w, null); const refs = dump(w).match(/ap1_[0-9a-f]{16}/g) ?? []; expect(refs.every((r) => r === ERASED_ACTOR_REF)).toBe(true);
  });
  it('HOSTILE: editing a redacted exception after erasure, or forging its seal, makes it INVALID (it excuses nothing)', async () => {
    for (const tamper of ['EDIT', 'FORGE'] as const) {
      const { w, excId } = await seeded(); await erase(w, refOf(1));
      const key = [...w.kv.data.keys()].find((k) => k.includes(':exl:pex:'))!; const v = w.kv.data.get(key) as any; const o = typeof v === 'string' ? JSON.parse(v) : v;
      expect(o.erasure?.schema).toBe('ft.identityErasure@1');
      const bad = tamper === 'EDIT' ? { ...o, subjectId: '*' } : { ...o, erasure: { ...o.erasure, redactedSha256: 'f'.repeat(64) } };
      w.kv.data.set(key, typeof v === 'string' ? JSON.stringify(bad) : bad);
      const l = await listExceptions(w.kv as never, w.clock.t); expect(l.exceptions.some((e) => e.exception.excId === excId && e.state === 'ACTIVE'), tamper).toBe(false); expect(l.invalid, tamper).toBeGreaterThan(0);
    }
  });
  it('HOSTILE: an unsealed exception whose requester was swapped for the erased pseudonym (no seal) is INVALID', async () => {
    const { w, excId } = await seeded(); const key = [...w.kv.data.keys()].find((k) => k.includes(':exl:pex:'))!; const v = w.kv.data.get(key) as any; const o = typeof v === 'string' ? JSON.parse(v) : v;
    const bad = { ...o, requestedBy: { kind: 'PSEUDONYM', ref: ERASED_ACTOR_REF } }; w.kv.data.set(key, typeof v === 'string' ? JSON.stringify(bad) : bad);
    const l = await listExceptions(w.kv as never, w.clock.t); expect(l.exceptions.some((e) => e.exception.excId === excId && e.state === 'ACTIVE')).toBe(false);
  });
  it('NEGATIVE CONTROL: a planted non-record value under a sealed policy prefix is reported unreadable, never clean', async () => {
    const { w } = await seeded(); const k = [...w.kv.data.keys()].find((x) => x.includes(':exl:pep:'))!; w.kv.data.set(k.replace(/:pep:.*$/, ':pep:99'), 'not-a-record');
    const scan = await scanActorPopulation({ store, kv: w.kv as never, links }); expect(scan.complete).toBe(false); expect(scan.unreadableCells).toBeGreaterThan(0);
  });
});
