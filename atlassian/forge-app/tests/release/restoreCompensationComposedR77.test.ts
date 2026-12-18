/**
 * Compensation link through the COMPOSED variant wiring (R77): the REAL composeOpsWiring (real schema-bound KV change stores, one KV, separate kill switches), the REAL restore-field workflow that creates the restoration record, the REAL
 * read-only restore-record reader, and the REAL ops-journey cleanup. No shared fake store. Flags are set only in this test world; production wiring is untouched. LOCAL_PROVEN, synthetic Jira.
 */
import { describe, it, expect } from 'vitest';
import { composeOpsWiring, SWITCH_SCOPES } from '../../variants/ops-composed/compose';
import { writeRestoreFieldModule } from '../../src/resolvers/enterprise/modules/writeRestoreField';
import { opsJourneyModule } from '../../src/resolvers/enterprise/modules/opsJourney';
import { createInventoryModule } from '../../src/resolvers/enterprise/modules/inventory';
import { createKvSchemaChangeStore } from '../../variants/common/kvChangeStore';
import { EFFECTS_HASH as RESTORE_HASH } from '../../src/domain/enterprise/writes/restoreField';
import { EFFECTS_HASH as TRASH_HASH } from '../../src/domain/enterprise/writes/trashField';
import { WRITE_CAPABILITY_RESTORE_FIELD } from '../../src/domain/enterprise/writes/writePort';
import { JourneyJira } from '../support/r77/journeyJira.mts';
import { inventoryPort, memoryKv, type InvOpts } from '../support/r77/journeyWorld.mts';
import { AuditSink, actorOf } from '../support/r77/writeFakes.mts';

function world(flags: string[] = ['ENTERPRISE_WRITE_RESTORE_FIELD', 'ENTERPRISE_WRITE_TRASH_FIELD']) {
  const jira = new JourneyJira().add(10001, 'Legacy budget', 'text').add(10010, 'Revived', 'text', {}, 'TRASHED').add(10011, 'Revived used', 'select', { contexts: ['7'], projects: ['10000'], screens: ['5'] }, 'TRASHED');
  const clock = { t: Date.parse('2026-12-10T10:00:00Z') }; const kv = memoryKv(); const audit = new AuditSink(); const env: Record<string, string | undefined> = {}; for (const f of flags) env[f] = 'true';
  const wired = composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t });
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: 'tenant-A' }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any);
  const mods: Record<string, any> = { ...writeRestoreFieldModule.resolvers, ...opsJourneyModule.resolvers };
  const invoke = async (key: string, payload: Record<string, unknown>, who = 1): Promise<any> => { clock.t += 1000; return mods[key]({ payload }, call(who)); };
  const inv: InvOpts = { lastUsed: new Map(), locked: new Set(), calls: [], fault: null }; const invMod = createInventoryModule(() => inventoryPort(jira, inv));
  const collect = async () => { for (let i = 0; i < 40; i++) { clock.t += 1000; const r: any = await invMod.resolvers.ft_collectInventory_v1({ payload: { clientRequestId: 'comp-inv-0001' } }, call(1) as never); if (r.ok && !['IN_PROGRESS', 'WAITING_QUOTA'].includes(r.data?.status)) return r; } throw new Error('COLLECT_NOT_DONE'); };
  const enable = async () => { expect((await invoke('ft_writeRestoreFieldEnable_v1', {})).ok).toBe(true); expect((await invoke('ft_opsJourneyEnable_v1', {})).ok).toBe(true); };   // each capability has its own installation switch, default OFF
  return { jira, kv, wired, invoke, collect, enable };
}
type W = ReturnType<typeof world>;
async function restored(w: W, id: string) {
  const p = await w.invoke('ft_writeRestoreFieldPropose_v1', { fieldIds: [id], acknowledgeEffects: RESTORE_HASH }, 1); expect(p.ok, JSON.stringify(p)).toBe(true); const v = p.data.view;
  expect((await w.invoke('ft_writeRestoreFieldApprove_v1', { changeId: v.changeId, planHash: v.planHash }, 2)).ok).toBe(true);
  const x = await w.invoke('ft_writeRestoreFieldExecute_v1', { changeId: v.changeId, mode: 'EXECUTE', confirm: { planHash: v.planHash, effectsHash: RESTORE_HASH, actions: [WRITE_CAPABILITY_RESTORE_FIELD], itemCount: 1 } }, 2); expect(x.ok, JSON.stringify(x)).toBe(true); expect(x.data.view.state).toBe('COMPLETED');
  return { restoreChangeId: v.changeId as string, restorePlanHash: v.planHash as string };
}
const propose = (w: W, id: string, compensates: unknown) => w.invoke('ft_opsJourneyPropose_v1', { fieldId: id, acknowledgeEffects: TRASH_HASH, compensates }, 1);

describe('restore -> compensating clean-up through the composed wiring', () => {
  it('the composed variant wires the restore-field workflow and a READ-ONLY restore reader; the clean-up store still rejects another schema', async () => {
    const w = world(); const sw = await w.invoke('ft_writeRestoreFieldGet_v1', {}); expect(sw.data.status).toBe('SWITCHED_OFF'); await w.enable(); expect(w.wired.writeRestore).toBeDefined(); expect(Object.keys((w.wired.opsJourney as any).restoreRecords)).toEqual(['get']); expect(SWITCH_SCOPES.restoreField).toBe('RESTORE_FIELD');
    const cleanup = createKvSchemaChangeStore<any>(w.kv, 'ft.writeChange.trashField@1'); const c = await restored(w, 'customfield_10010');
    await expect(cleanup.get('x', c.restoreChangeId)).rejects.toThrow('STORED_CHANGE_CORRUPT');   // the narrow reader is the only cross-schema read
  });
  it('a real restoration record (real workflow, real KV store) is read by the compensation link; the proposal carries the hash; the full journey ends with the field in the trash', async () => {
    const w = world(); await w.enable(); const c = await restored(w, 'customfield_10010'); expect(w.jira.stateOf('customfield_10010')).toBe('ACTIVE'); await w.collect();
    const p = await propose(w, 'customfield_10010', c); expect(p.ok, JSON.stringify(p)).toBe(true); expect(p.data.recommendation.change).toMatchObject({ compensatesRestoreChange: c.restoreChangeId, restorePlanHash: c.restorePlanHash }); expect(w.jira.trashPosts).toHaveLength(0);
    const ids = { changeId: p.data.view.changeId, recId: p.data.recommendation.recId };
    const a = await w.invoke('ft_opsJourneyApprove_v1', { ...ids, planHash: p.data.view.planHash }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
    const x = await w.invoke('ft_opsJourneyExecute_v1', { ...ids, mode: 'EXECUTE', confirm: { planHash: a.data.view.planHash, effectsHash: TRASH_HASH, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: ['customfield_10010'] } }, 2); expect(x.ok, JSON.stringify(x)).toBe(true);
    const v = await w.invoke('ft_opsJourneyVerify_v1', ids, 1); expect(v.data.verified).toBe(true); expect(w.jira.stateOf('customfield_10010')).toBe('TRASHED');
  });
  it('refusals through the real stores: wrong hash, unknown restore, a clean-up record posing as a restore (schema-bound), a field now in use, a field changed since the restore', async () => {
    const w = world(); await w.enable(); const c = await restored(w, 'customfield_10010'); await w.collect();
    const no = async (comp: unknown, code: string, id = 'customfield_10010') => { const r = await propose(w, id, comp); expect(r.ok, JSON.stringify(r)).toBe(false); expect(r.code).toBe(code); expect(w.jira.trashPosts).toHaveLength(0); };
    await no({ ...c, restorePlanHash: 'f'.repeat(64) }, 'COMPENSATION_PLAN_HASH_MISMATCH'); await no({ restoreChangeId: 'wc_' + '0'.repeat(32), restorePlanHash: c.restorePlanHash }, 'COMPENSATION_RESTORE_NOT_FOUND');
    const t = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: TRASH_HASH }, 1); expect(t.ok, JSON.stringify(t)).toBe(true);
    await no({ restoreChangeId: t.data.view.changeId, restorePlanHash: t.data.view.planHash }, 'COMPENSATION_RESTORE_UNREADABLE');   // a trash record is not readable as a restore: the schema-bound reader refuses it
    const u = await restored(w, 'customfield_10011'); await no(u, 'COMPENSATION_FIELD_NOW_IN_USE', 'customfield_10011');
    w.jira.fields.get('customfield_10010')!.screens.push('9'); await no(c, 'COMPENSATION_FIELD_CHANGED_SINCE_RESTORE');
  });
  it('without the restore-field flag nothing is restored (default OFF)', async () => {
    const off = world(['ENTERPRISE_WRITE_TRASH_FIELD']); const p = await off.invoke('ft_writeRestoreFieldPropose_v1', { fieldIds: ['customfield_10010'], acknowledgeEffects: RESTORE_HASH }, 1); expect(p.ok).toBe(false); expect(p.code).toBe('WRITE_DISABLED'); expect(off.jira.posts).toHaveLength(0);
  });
});
