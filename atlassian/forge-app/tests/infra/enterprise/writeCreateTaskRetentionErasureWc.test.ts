/**
 * WC-C1 persistent state: the create-task change records live in the WRITE_CHANGE family (audit-period TTL on every slot, enumerated and deleted with the installation) and a person's pseudonym is erased from them
 * by the real erasure stepper while the sealed plan still verifies (view, plan hash and change id unchanged). Stored text is bounded and identifier-shaped text is replaced.
 */
import { describe, it, expect } from 'vitest';
import { createWriteCreateTaskModule } from '../../../src/resolvers/enterprise/modules/writeCreateTask';
import { createKvSchemaChangeStore } from '../../../variants/common/kvChangeStore';
import { KEY_FAMILIES, familyForKey, ttlFor } from '../../../src/domain/enterprise/storageKeys';
import { ERASED_ACTOR_REF } from '../../../src/domain/enterprise/roleAssignments';
import { eraseActorEverywhere, scanActorPopulation } from '../../../src/infra/enterprise/remediationActorErasure';
import { WRITE_FLAG_CREATE_TASK, type TaskRecord } from '../../../src/domain/enterprise/writes/createTask';
import { actorOf, AuditSink, FakeTaskPort } from '../../support/r77/writeFakes.mts';
import { memoryKv } from '../../support/r77/journeyWorld.mts';

const nullStore = { get: async () => null, transact: async () => ({ status: 'CONFLICT' }) } as never, links = { get: async () => null, erase: async () => undefined } as never;
const refOf = (n: number): string => (actorOf(n) as { ref: string }).ref;
const FINDING = `rvw_${'b'.repeat(32)}`;
function world() {
  const kv = memoryKv(); const store = createKvSchemaChangeStore<TaskRecord>(kv, 'ft.writeChange.createTask@1'); const port = new FakeTaskPort(); const audit = new AuditSink(); const clock = { t: Date.parse('2026-12-09T10:00:00Z') };
  const MOD = createWriteCreateTaskModule(async () => ({ ok: true, data: {} }));
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => ({ [WRITE_FLAG_CREATE_TASK]: 'true' }), audit: { append: (i: any) => audit.append(i) }, writeCreateTask: { store, port: () => port, killSwitchAllows: async () => true, setSwitch: async (on: boolean) => on, proposerOf: async (id: string) => (await store.get('', id))?.record.proposer ?? null } } }) as any;
  const invoke = async (key: string, payload: object, who: number): Promise<any> => { clock.t += 1000; return MOD.resolvers[key]({ payload }, call(who)); };
  return { kv, invoke, port };
}
async function seeded() {
  const w = world(); const p = await w.invoke('ft_writeCreateTaskPropose_v1', { projectKey: 'OPS', issueTypeId: '10002', summary: 'Fix the unused field', description: 'ask jane.doe@example.com', findingRef: FINDING }, 1); expect(p.ok, JSON.stringify(p)).toBe(true); const v = p.data.view;
  expect((await w.invoke('ft_writeCreateTaskApprove_v1', { changeId: v.changeId, planHash: v.planHash }, 2)).ok).toBe(true);
  const e = await w.invoke('ft_writeCreateTaskExecute_v1', { changeId: v.changeId, mode: 'EXECUTE', confirm: { planHash: v.planHash, actions: ['CREATE_TASK'], itemCount: 1 } }, 2); expect(e.data.view.state).toBe('COMPLETED');
  return { w, v };
}

describe('create-task change records: retention and deletion', () => {
  it('every slot is in the WRITE_CHANGE family with the audit-period TTL, so the installation enumeration, delete-all and the TTL reach them; identifier-shaped text is replaced and no account id is stored', async () => {
    const { w } = await seeded(); const keys = [...w.kv.data.keys()]; expect(keys.length).toBeGreaterThan(3);
    expect(keys.every((k) => familyForKey(k) === 'WRITE_CHANGE' && k.startsWith(KEY_FAMILIES.WRITE_CHANGE.prefix))).toBe(true);
    expect(KEY_FAMILIES.WRITE_CHANGE.ttlClass).toBe('AUDIT_PERIOD_MAX_365D'); for (const k of keys) expect(JSON.stringify(w.kv.ttls.get(k)), k).toBe(JSON.stringify(ttlFor('WRITE_CHANGE')));
    const dump = JSON.stringify([...w.kv.data.values()]); expect(dump).not.toContain('jane.doe@example.com'); expect(dump).not.toMatch(/accountId/);
  });
});

describe('create-task change records: person erasure', () => {
  it('the scan finds the proposer; erasing it removes the pseudonym everywhere, keeps the other administrator, and the redacted record still verifies with the same plan hash and change id', async () => {
    const { w, v } = await seeded(); const r1 = refOf(1), r2 = refOf(2); const dump = () => JSON.stringify([...w.kv.data.entries()]); expect(dump()).toContain(r1);
    const before = await scanActorPopulation({ store: nullStore, kv: w.kv as never, links }); expect(before.complete).toBe(true); expect(before.byRef.get(r1)!.classes.WRITE_CHANGE_PLAN_ACTORS).toBeGreaterThan(0);
    const rep = await eraseActorEverywhere({ store: nullStore, kv: w.kv as never, links, nowMs: Date.now() }, { actorRef: r1 }); expect(rep.ledgerResidual).toBe(0);
    expect(dump()).not.toContain(r1); expect(dump()).toContain(r2); expect(dump()).toContain(ERASED_ACTOR_REF);
    const g = await w.invoke('ft_writeCreateTaskGet_v1', { changeId: v.changeId }, 3); expect(g.ok, JSON.stringify(g)).toBe(true); expect(g.data.view.planHash).toBe(v.planHash); expect(g.data.view.changeId).toBe(v.changeId); expect(g.data.view.state).toBe('COMPLETED');
    expect((await scanActorPopulation({ store: nullStore, kv: w.kv as never, links })).byRef.has(r1)).toBe(false);
  });
});
